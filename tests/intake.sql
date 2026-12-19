-- Rehearsal only. Requires the isolated placement fixture.
do $$ begin
 if current_setting('alltech.disposable_fixture',true) is distinct from 'yes'
 or to_regclass('public.role_capabilities') is not null then raise exception 'Disposable fixture only'; end if;
end $$;
create table public.intake_attempts(
 id uuid primary key default gen_random_uuid(),tenant_id text not null,actor uuid not null,
 request_id uuid not null,job bigint not null references public.jobs(id),answers jsonb not null,
 at timestamptz default clock_timestamp(),unique(tenant_id,actor,request_id));
revoke all on public.intake_attempts from public,authenticated;
create function public.receive_application(job bigint,request_id uuid,answers jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare u public.profiles; saved public.intake_attempts;
begin
 select * into u from public.profiles where id=auth.uid() and role in ('candidate','admin','recruiter');
 if not found or nullif(trim(u.tenant_id),'') is null then raise exception 'No access'; end if;
 if answers is null or jsonb_typeof(answers)<>'object' or answers-array['name','email','phone','answer']<>'{}'::jsonb
  or coalesce(length(trim(answers->>'name')),0) not between 1 and 120
  or coalesce(length(trim(answers->>'email')),0) not between 1 and 254
  or length(answers->>'phone')>40 or length(answers->>'answer')>500
  or exists(select from jsonb_each(answers) v where jsonb_typeof(v.value)<>'string')
  then raise exception 'Invalid answers'; end if;
 select * into saved from public.intake_attempts t where t.tenant_id=u.tenant_id and t.actor=u.id and t.request_id=$2;
 if not found then
  perform 1 from public.jobs j where j.id=$1 and j.tenant_id=u.tenant_id and j.status='Open' for share;
  if not found then raise exception 'Unavailable'; end if;
  insert into public.intake_attempts(tenant_id,actor,request_id,job,answers)
    values(u.tenant_id,u.id,$2,$1,$3) on conflict do nothing returning * into saved;
  if not found then
    select * into strict saved from public.intake_attempts t where t.tenant_id=u.tenant_id and t.actor=u.id and t.request_id=$2;
  end if;
 end if;
 if saved.job is distinct from $1 or saved.answers is distinct from $3 then raise exception 'Retry conflict'; end if;
 return jsonb_build_object('id',saved.id,'request_id',saved.request_id,'job',saved.job);
end $$;
revoke all on function public.receive_application(bigint,uuid,jsonb) from public;
grant execute on function public.receive_application(bigint,uuid,jsonb) to authenticated;

create table public.intake_people(id uuid primary key default gen_random_uuid(),tenant_id text not null,
 name text not null,email text not null,phone text);
create unique index intake_email on public.intake_people(tenant_id,lower(trim(email)));
create table public.intake_events(attempt_id uuid references public.intake_attempts,revision int,entry jsonb not null,
 primary key(attempt_id,revision));
revoke all on public.intake_people,public.intake_events from authenticated,public;

create function public.intake_signal(a jsonb,e text,p text) returns text language sql immutable set search_path='' as $$
 select case when lower(trim(a->>'email'))=lower(trim(e)) then 'Email'
  when length(regexp_replace(p,'[^0-9]','','g'))>=10 and
    regexp_replace(regexp_replace(p,'[^0-9]','','g'),'^1([0-9]{10})$','\1')=
    regexp_replace(regexp_replace(a->>'phone','[^0-9]','','g'),'^1([0-9]{10})$','\1')
    then 'Phone only' end
$$;
create function public.intake_queue() returns jsonb language sql security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'answers',t.answers,'job',t.job,'title','Order '||t.job,'at',t.at,
   'matches',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'email',p.email,
       'signal',public.intake_signal(t.answers,p.email,p.phone),'stage',a.status))
     from public.intake_people p left join public.applications a on a.candidate_id=p.id and a.tenant_id=t.tenant_id and a.job_id=t.job
     where p.tenant_id=t.tenant_id and public.intake_signal(t.answers,p.email,p.phone) is not null),'[]'),
   'events',coalesce((select jsonb_agg(entry order by revision) from public.intake_events where attempt_id=t.id),'[]')
 ) order by t.at desc),'[]') from public.intake_attempts t join public.profiles u on t.tenant_id=u.tenant_id
 where u.id=auth.uid() and u.role in ('recruiter','admin')
$$;
revoke all on function public.intake_queue() from public;
grant execute on function public.intake_queue() to authenticated;

create sequence public.intake_application_ids start with 100000;
create unique index intake_person_job on public.applications(tenant_id,candidate_id,job_id);
create function public.decide_intake(attempt uuid,revision int,operation text,person uuid,reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare t public.intake_attempts; p public.intake_people; prev jsonb; n int; event jsonb; a public.applications; made boolean:=false;
begin
 select x.* into t from public.intake_attempts x join public.profiles u on u.tenant_id=x.tenant_id
  where x.id=$1 and u.id=auth.uid() and u.role in ('recruiter','admin') for update of x;
 if not found then raise exception 'Unavailable'; end if;
 select count(*) into n from public.intake_events v where v.attempt_id=t.id;
 if n is distinct from $2 or coalesce(length(trim(reason)),0) not between 1 and 240 then raise exception 'Stale'; end if;
 select entry into prev from public.intake_events v where v.attempt_id=t.id and v.revision=n;
 event:=jsonb_build_object('operation',operation,'reason',reason,'at',clock_timestamp(),'by',auth.uid());
 if (n=0 or prev->>'operation'='Reopen') and operation in ('Link','Create') then
   if operation='Link' then
     select * into p from public.intake_people x where x.id=person and x.tenant_id=t.tenant_id
       and public.intake_signal(t.answers,x.email,x.phone) is not null;
     if not found then raise exception 'No match'; end if;
   elsif person is not null or exists(select from public.intake_people x where x.tenant_id=t.tenant_id
       and public.intake_signal(t.answers,x.email,x.phone)='Email') then raise exception 'Duplicate email';
   end if;
   event:=event||jsonb_build_object('person',person,'name',p.name);
 elsif operation='Reopen' and prev->>'operation' in ('Create','Link','Publish') then
   event:=event||jsonb_build_object('person',prev->'person','name',prev->'name');
 elsif operation='Publish' and prev->>'operation' in ('Create','Link') then
   perform 1 from public.jobs j where j.id=t.job and j.tenant_id=t.tenant_id and j.status='Open' for update;
   if not found then raise exception 'Closed'; end if;
   if prev->>'operation'='Create' then
     insert into public.intake_people(tenant_id,name,email,phone) values(t.tenant_id,trim(t.answers->>'name'),
       lower(trim(t.answers->>'email')),t.answers->>'phone') returning * into p;
   else
     select * into p from public.intake_people x where x.id=(prev->>'person')::uuid and x.tenant_id=t.tenant_id
       and public.intake_signal(t.answers,x.email,x.phone) is not null for share;
     if not found then raise exception 'Match changed'; end if;
   end if;
   select * into a from public.applications x where x.tenant_id=t.tenant_id and x.job_id=t.job and x.candidate_id=p.id;
   if not found then
     insert into public.applications(id,tenant_id,candidate_id,job_id,status,updated_at,history)
       values(nextval('public.intake_application_ids'),t.tenant_id,p.id,t.job,'Applied',clock_timestamp(),
         jsonb_build_array(jsonb_build_object('from','New','to','Applied','at',clock_timestamp(),'by',auth.uid(),'receipt',t.id)))
       returning * into a;
     made:=true;
   end if;
   event:=event||jsonb_build_object('person',p.id,'name',p.name,'application',a.id,'created',made,'stage',a.status);
 else raise exception 'Invalid decision'; end if;
 insert into public.intake_events values(t.id,n+1,event);
 return jsonb_build_object('id',t.id,'revision',n+1,'operation',operation);
end $$;
revoke all on function public.decide_intake(uuid,int,text,uuid,text) from public;
grant execute on function public.decide_intake(uuid,int,text,uuid,text) to authenticated;
create function public.my_intake_receipts() returns jsonb language sql security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'job',t.job,'at',t.at,
 'reviewed',coalesce((select e.entry->>'operation'='Publish' from public.intake_events e
 where e.attempt_id=t.id order by revision desc limit 1),false)) order by t.at desc),'[]')
 from public.intake_attempts t join public.profiles u on u.tenant_id=t.tenant_id and u.id=t.actor
 where u.id=auth.uid() and u.role in ('candidate','admin','recruiter')
$$;
revoke all on function public.my_intake_receipts() from public;
grant execute on function public.my_intake_receipts() to authenticated;
