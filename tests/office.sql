-- Test only. Does not run in the product or the browser preview.
do $$ begin
 if current_setting('alltech.disposable_fixture',true) is distinct from 'yes'
    or to_regclass('public.role_capabilities') is not null then raise exception 'Disposable fixture only'; end if;
end $$;
create table public.fixture_clients(id bigint primary key,tenant_id text not null);
create table public.fixture_contacts(id bigint primary key,client_id bigint references public.fixture_clients);
create table public.office_entries(tenant_id text not null,id text not null,kind text not null,scope bigint not null,
 version int not null, history jsonb not null,primary key(tenant_id,id));
revoke all on public.office_entries from public,authenticated;
create function public.office_actor(category text) returns public.profiles language sql stable
security definer set search_path='' as $$
 select p from public.profiles p where p.id=auth.uid() and nullif(trim(p.tenant_id),'') is not null
 and (p.role in ('admin','recruiter') or (p.role in ('sales-manager','sales-rep') and category in ('account','deal')))
$$;
create function public.office_list(category text,entity bigint) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.profiles; answer jsonb;
begin
 actor:=public.office_actor(category);
 if actor.id is null then raise exception 'Forbidden'; end if;
 select coalesce(jsonb_agg((to_jsonb(e)-'tenant_id')||(e.history->-1) order by e.history->-1->>'at' desc),'[]') into answer
 from public.office_entries e where e.tenant_id=actor.tenant_id and e.kind=category and (entity is null or e.scope=entity);
 return answer;
end $$;
create function public.office_save(category text,entity bigint,record_id text,seen int,payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.profiles; prior public.office_entries; event jsonb;
begin
 actor:=public.office_actor(category);
 if actor.id is null then raise exception 'Forbidden'; end if;
 if category not in ('account','deal','outreach') or seen is null or seen<0 or coalesce(length(record_id),0) not between 1 and 100
    or jsonb_typeof(payload) is distinct from 'object' or length(payload::text)>6000 then raise exception 'Invalid input'; end if;
 if category='outreach' then
   perform 1 from public.applications a where a.tenant_id=actor.tenant_id and a.id=entity and a.job_id=(payload->>'job')::bigint
     and a.candidate_id=(payload->>'person')::uuid for share;
   if not found or nullif(trim(payload->>'note'),'') is null then raise exception 'Application mismatch'; end if;
 else
   perform 1 from public.fixture_clients c where c.tenant_id=actor.tenant_id and c.id=entity for share;
   if not found then raise exception 'Account mismatch'; end if;
   if nullif(payload->>'contact','') is not null and not exists(select from public.fixture_contacts
     where client_id=entity and id=(payload->>'contact')::bigint) then raise exception 'Contact mismatch'; end if;
   if nullif(trim(payload->>'owner'),'') is null or (category='account' and record_id<>'account-'||entity)
     then raise exception 'Owner or account missing'; end if;
   if category='deal' and (coalesce(payload->>'stage','') not in ('Discovery','Qualified','Proposal','Negotiation','Won','Lost')
     or case when payload->>'stage' in ('Won','Lost') then nullif(trim(payload->>'outcome'),'') is null
       else nullif(trim(payload->>'next'),'') is null or (payload->>'due')::date is null end)
     then raise exception 'Missing next action or outcome'; end if;
 end if;
 insert into public.office_entries values(actor.tenant_id,record_id,category,entity,0,'[]') on conflict do nothing;
 select * into strict prior from public.office_entries where tenant_id=actor.tenant_id and id=record_id for update;
 if prior.scope<>entity or prior.kind<>category then raise exception 'Scope mismatch'; end if;
 if prior.version=seen+1 and prior.history->-1->'body'=payload and prior.history->-1->>'by'=actor.id::text then
   return (to_jsonb(prior)-'tenant_id')||(prior.history->-1);
 end if;
 if prior.version<>seen then raise exception 'Stale'; end if;
 if category='outreach' and seen>0 and (prior.history->-1->'body')-'done' is distinct from payload-'done'
   then raise exception 'Original interaction retained'; end if;
 event:=jsonb_build_object('body',payload,'version',seen+1,'at',clock_timestamp(),'by',actor.id);
 update public.office_entries set version=seen+1,history=history||jsonb_build_array(event)
 where tenant_id=actor.tenant_id and id=record_id returning * into prior;
 return (to_jsonb(prior)-'tenant_id')||event;
end $$;
revoke all on function public.office_actor(text),public.office_list(text,bigint),public.office_save(text,bigint,text,int,jsonb) from public;
grant execute on function public.office_list(text,bigint),public.office_save(text,bigint,text,int,jsonb) to authenticated;
