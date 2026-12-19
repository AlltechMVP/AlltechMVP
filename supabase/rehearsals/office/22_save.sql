create function public.office_save(category text,entity bigint,record_id text,seen int,payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.profiles; company bigint; prev office_private.events; receipt jsonb;
 closed boolean; needs_action boolean;
begin
 actor:=office_private.actor(category);
 if actor.id is null then raise exception 'Forbidden'; end if;
 if entity is null or seen is null or seen<0 or nullif(btrim(record_id),'') is null
   or jsonb_typeof(payload) is distinct from 'object' then raise exception 'Invalid input'; end if;
 perform from public.profiles p where p.id=actor.id and p.role=actor.role and p.tenant_id=actor.tenant_id for share;
 if not found then raise exception 'Forbidden'; end if;
 if exists(select from jsonb_each(payload) f where
   not (f.key = any(case category
    when 'account' then array['owner','priority','summary','contact']
    when 'deal' then array['title','owner','stage','contact','weekly','next','due','outcome']
    else array['person','job','direction','channel','note','next','due','owner','done'] end))
   or case f.key when 'job' then jsonb_typeof(f.value) not in ('number','string')
    when 'done' then jsonb_typeof(f.value)<>'boolean'
    when 'weekly' then jsonb_typeof(f.value) not in ('number','null')
    else jsonb_typeof(f.value)<>'string' end
 ) then raise exception 'Invalid field'; end if;
 company:=entity;
 if category='outreach' then
   select j.client_id into company from public.applications a
    join public.jobs j on j.id=a.job_id and j.tenant_id=a.tenant_id
    where a.id=entity and a.tenant_id=actor.tenant_id and a.job_id=(payload->>'job')::bigint
      and a.candidate_id=(payload->>'person')::uuid for share of a,j;
 end if;
 perform from public.clients c join office_private.access g on g.tenant_id=c.tenant_id and g.client_id=c.id
   where c.id=company and c.tenant_id=actor.tenant_id and g.staff=actor.id and g.category=office_save.category
    and g.can_edit for share of c,g;
 if not found then raise exception 'Forbidden'; end if;

 if category='outreach' then
   if coalesce(payload->>'channel','') not in ('Phone','Text','Email','In person')
    or coalesce(payload->>'direction','') not in ('Inbound','Outbound')
    or nullif(btrim(payload->>'note'),'') is null
    or jsonb_typeof(payload->'done') is distinct from 'boolean'
    or (seen=0 and payload->>'done'='true') then raise exception 'Invalid interaction'; end if;
   needs_action:=coalesce(btrim(payload->>'next'),'')<>'' or coalesce(payload->>'due','')<>'' or payload->>'done'='true';
 else
   if nullif(payload->>'contact','') is not null then
     perform from public.contacts c where c.tenant_id=actor.tenant_id and c.client_id=company
       and c.id=(payload->>'contact')::bigint for share;
     if not found then raise exception 'Contact mismatch'; end if;
   end if;
   if category='account' then
     if record_id<>'account-'||entity or coalesce(payload->>'priority','') not in ('Standard','High','Watch')
       then raise exception 'Invalid account'; end if;
   else
     closed:=payload->>'stage' in ('Won','Lost');
     needs_action:=not closed;
     if coalesce(payload->>'stage','') not in ('Discovery','Qualified','Proposal','Negotiation','Won','Lost')
       or nullif(btrim(payload->>'title'),'') is null
       or (closed and nullif(btrim(payload->>'outcome'),'') is null)
       or (payload->>'weekly' is not null and
         (jsonb_typeof(payload->'weekly')<>'number' or payload->>'weekly' !~ '^[0-9]{1,12}$'))
       then raise exception 'Invalid deal'; end if;
   end if;
 end if;
 if (category<>'outreach' or needs_action) and coalesce(payload->>'owner','') !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
   then raise exception 'Missing owner'; end if;
 if needs_action and (nullif(btrim(payload->>'next'),'') is null or coalesce(payload->>'due','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     or (payload->>'due')::date is null) then raise exception 'Missing next action'; end if;

 insert into office_private.records values(actor.tenant_id,record_id,category,entity,company) on conflict do nothing;
 perform from office_private.records r where r.tenant_id=actor.tenant_id and r.id=record_id
  and r.kind=category and r.scope=entity and r.client_id=company for update;
 if not found then raise exception 'Scope mismatch'; end if;
 select * into prev from office_private.events e where e.tenant_id=actor.tenant_id and e.id=record_id
  order by version desc limit 1;
 if coalesce(prev.version,0)=seen then
   if category='outreach' and seen>0 and prev.body-'done' is distinct from payload-'done'
     then raise exception 'Original interaction retained'; end if;
   insert into office_private.events(tenant_id,id,version,actor,body)
     values(actor.tenant_id,record_id,seen+1,actor.id,payload);
 elsif prev.version<>seen+1 or prev.actor<>actor.id or prev.body<>payload or prev.version is null then
   raise exception 'Stale';
 end if;
 select (to_jsonb(v)-'tenant_id'-'client_id'-'latest')||v.latest into strict receipt from office_private.visible v
  where v.tenant_id=actor.tenant_id and v.id=record_id;
 return receipt;
end $$;
revoke all on function public.office_save(text,bigint,text,int,jsonb) from public;
grant execute on function public.office_save(text,bigint,text,int,jsonb) to authenticated;
