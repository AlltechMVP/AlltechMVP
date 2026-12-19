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
