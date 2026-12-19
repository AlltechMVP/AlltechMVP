-- Demo only. Additive pilot for one synthetic company. No changes to source rows.
do $$ begin
 if not exists(select from public.clients where id=1 and legacy_id='client-001' and lower(name)='acme corp')
 then raise exception 'Missing demo company'; end if;
end $$;
create schema office_private;
revoke all on schema office_private from public, anon, authenticated;
create table office_private.records(
 tenant_id text not null, id text not null check(length(id) between 1 and 100),
 kind text not null check(kind in ('account','deal')),
 scope bigint not null, client_id bigint not null, primary key(tenant_id,id)
);
create index office_scope on office_private.records(tenant_id,kind,scope);
create table office_private.events(
 tenant_id text not null, id text not null, version integer not null check(version>0),
 actor uuid not null, recorded_at timestamptz not null default clock_timestamp(),
 body jsonb not null check(jsonb_typeof(body)='object' and length(body::text)<=6000),
 primary key(tenant_id,id,version),
 foreign key(tenant_id,id) references office_private.records
);
create function office_private.immutable() returns trigger language plpgsql set search_path='' as $$
begin raise exception 'Append only'; end $$;
create trigger protect_events before update or delete or truncate on office_private.events
 for each statement execute function office_private.immutable();
create trigger protect_identity before update or delete or truncate on office_private.records
 for each statement execute function office_private.immutable();
alter table office_private.records enable row level security;
alter table office_private.events enable row level security;
revoke all on all tables in schema office_private from public,anon,authenticated;
revoke all on all functions in schema office_private from public,anon,authenticated;
-- Allow-list scoped to one organization, account, staff identity and operation.
create table office_private.access(
 tenant_id text not null, client_id bigint not null, staff uuid not null,
 category text not null check(category in ('account','deal')),
 can_edit boolean not null default false, primary key(tenant_id,staff,category,client_id)
);
alter table office_private.access enable row level security;
revoke all on office_private.access from public,anon,authenticated;

create function office_private.actor(category text) returns public.profiles
language sql stable set search_path='' as $$
 select p from public.profiles p join office_private.access g on g.staff=p.id and g.tenant_id=p.tenant_id and g.category=$1
 join public.clients c on c.id=g.client_id and c.tenant_id=g.tenant_id and c.legacy_id='client-001' and lower(c.name)='acme corp'
 where p.id=auth.uid() and btrim(p.tenant_id)<>''
 and $1 in ('account','deal')
 and (p.role in ('admin','recruiter') or
      (p.role in ('sales-manager','sales-rep') and $1 in ('account','deal')))
$$;

-- Only emit records for the explicitly enrolled account.
create view office_private.visible as
 select r.*,h.history,h.history->-1 as latest
 from office_private.records r
 join public.clients c on c.id=r.client_id and c.tenant_id=r.tenant_id
 join office_private.access g on g.tenant_id=r.tenant_id and g.staff=auth.uid()
   and g.client_id=r.client_id and g.category=r.kind
 cross join lateral (
   select jsonb_agg(jsonb_build_object('version',e.version,'by',e.actor,'at',e.recorded_at,'body',e.body)
     order by e.version) history from office_private.events e where e.tenant_id=r.tenant_id and e.id=r.id
 ) h
 where h.history is not null;
create function public.office_list(category text,entity bigint) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.profiles;
begin
 actor:=office_private.actor(category);
 if actor.id is null then raise exception 'Forbidden'; end if;
 return (select coalesce(jsonb_agg((to_jsonb(v)-'tenant_id'-'client_id'-'latest')||v.latest
    order by (v.latest->>'at')::timestamptz desc,v.id),'[]')
   from office_private.visible v where v.tenant_id=actor.tenant_id and v.kind=category
    and (entity is null or v.scope=entity));
end $$;
revoke all on office_private.visible from public,anon,authenticated;
revoke all on function office_private.actor(text),public.office_list(text,bigint) from public,anon,authenticated;
grant execute on function public.office_list(text,bigint) to authenticated;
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
    end))
   or case f.key when 'weekly' then jsonb_typeof(f.value) not in ('number','null')
    else jsonb_typeof(f.value)<>'string' end
 ) then raise exception 'Invalid field'; end if;
 company:=entity;
 perform from public.clients c join office_private.access g on g.tenant_id=c.tenant_id and g.client_id=c.id
   where c.id=company and c.tenant_id=actor.tenant_id and g.staff=actor.id and g.category=office_save.category
    and g.can_edit for share of c,g;
 if not found then raise exception 'Forbidden'; end if;

   if nullif(payload->>'contact','') is not null then
     perform from public.contacts c where c.tenant_id=actor.tenant_id and c.client_id=company
       and c.id=(payload->>'contact')::bigint for share;
     if not found then raise exception 'Contact mismatch'; end if;
   end if;
   if category='account' then
     if not (payload ?& array['owner','priority','summary','contact']) or record_id<>'account-'||entity or coalesce(payload->>'priority','') not in ('Standard','High','Watch')
       then raise exception 'Invalid account'; end if;
   else
     closed:=payload->>'stage' in ('Won','Lost');
     needs_action:=not closed;
     if not (payload ?& array['title','owner','stage','contact','weekly','next','due','outcome']) or coalesce(payload->>'stage','') not in ('Discovery','Qualified','Proposal','Negotiation','Won','Lost')
       or nullif(btrim(payload->>'title'),'') is null
       or (closed and nullif(btrim(payload->>'outcome'),'') is null)
       or (payload->>'weekly' is not null and
         (jsonb_typeof(payload->'weekly')<>'number' or payload->>'weekly' !~ '^[0-9]{1,12}$'))
       then raise exception 'Invalid deal'; end if;
   end if;
 if coalesce(payload->>'owner','') !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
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
   insert into office_private.events(tenant_id,id,version,actor,body)
     values(actor.tenant_id,record_id,seen+1,actor.id,payload);
 elsif prev.version<>seen+1 or prev.actor<>actor.id or prev.body<>payload or prev.version is null then
   raise exception 'Stale';
 end if;
 select (to_jsonb(v)-'tenant_id'-'client_id'-'latest')||v.latest into strict receipt from office_private.visible v
  where v.tenant_id=actor.tenant_id and v.id=record_id;
 return receipt;
end $$;
revoke all on function public.office_save(text,bigint,text,int,jsonb) from public,anon,authenticated;
grant execute on function public.office_save(text,bigint,text,int,jsonb) to authenticated;

-- Resolve immutable synthetic account IDs once. Profile edits cannot add members.
insert into office_private.access(tenant_id,client_id,staff,category,can_edit)
 select c.tenant_id,c.id,p.id,k,true from public.clients c
 join public.profiles p on p.tenant_id=c.tenant_id
 join auth.users u on u.id=p.id and u.email=p.email
 cross join unnest(array['account','deal']) k
 where c.id=1 and c.legacy_id='client-001' and lower(c.name)='acme corp'
 and ((u.email in ('admin-test@alltech.dev','recruiter-test@alltech.dev') and p.role in ('admin','recruiter'))
   or (u.email='sales-rep-test@alltech.dev' and p.role='sales-rep'));
do $$ begin
 if (select count(*) from office_private.access)<>6 then raise exception 'Verify demo identities'; end if;
end $$;
revoke all on all tables in schema office_private from public,anon,authenticated;
revoke all on all functions in schema office_private from public,anon,authenticated;
