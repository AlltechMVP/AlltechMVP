create table office_private.revisions(
 tenant_id text primary key, revision bigint not null default 0
);
create table office_private.changes(
 tenant_id text not null, revision bigint not null, request_id uuid not null,
 actor uuid not null, recorded_at timestamptz not null default clock_timestamp(),
 operation text not null, args jsonb not null, reason text not null,
 primary key(tenant_id,revision), unique(tenant_id,request_id)
);
alter table office_private.revisions enable row level security;
alter table office_private.changes enable row level security;
create trigger protect_changes before update or delete or truncate on office_private.changes
 for each statement execute function office_private.immutable();

-- Initial manager must be provisioned out of band. No self-enrollment.
create function office_private.manager() returns text language plpgsql set search_path='' as $$
declare org text;
begin
 select s.tenant_id into org from office_private.staff s join public.profiles p
   on p.id=s.person and p.tenant_id=s.tenant_id
   where s.person=auth.uid() and p.role='admin' and s.enabled and s.manager and btrim(s.tenant_id)<>''
   for share of s,p;
 if org is null then raise exception 'Manager required'; end if;
 return org;
end $$;
