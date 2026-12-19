-- Allow-list scoped to one organization, account, staff identity and operation.
create table office_private.access(
 tenant_id text not null, client_id bigint not null, staff uuid not null,
 category text not null check(category in ('account','deal','outreach')),
 can_edit boolean not null default false, primary key(tenant_id,staff,category,client_id)
);
alter table office_private.access enable row level security;
revoke all on office_private.access from public,authenticated;

create function office_private.actor(category text) returns public.profiles
language sql stable set search_path='' as $$
 select p from public.profiles p where p.id=auth.uid() and btrim(p.tenant_id)<>''
 and category in ('account','deal','outreach')
 and (p.role in ('admin','recruiter') or
      (p.role in ('sales-manager','sales-rep') and category in ('account','deal')))
$$;

-- Only emit records whose source still belongs to the original account and person.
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
 where h.history is not null and (r.kind<>'outreach' or exists(
   select from public.applications a join public.jobs j on j.tenant_id=a.tenant_id and j.id=a.job_id
   where a.id=r.scope and a.tenant_id=r.tenant_id and j.client_id=r.client_id
     and a.candidate_id=(h.history->0->'body'->>'person')::uuid
     and a.job_id=(h.history->0->'body'->>'job')::bigint));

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
revoke all on office_private.visible from public,authenticated;
revoke all on function office_private.actor(text),public.office_list(text,bigint) from public,authenticated;
grant execute on function public.office_list(text,bigint) to authenticated;
