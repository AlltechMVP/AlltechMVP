-- Apply 20–22 together in a single transaction on an isolated QA database only.
do $$ begin
 if current_setting('alltech.disposable_fixture',true) is distinct from 'yes'
    or to_regclass('public.role_capabilities') is not null then raise exception 'Disposable fixture only'; end if;
end $$;
create schema office_private;
revoke all on schema office_private from public, authenticated;
create table office_private.records(
 tenant_id text not null, id text not null check(length(id) between 1 and 100),
 kind text not null check(kind in ('account','deal','outreach')),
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
revoke all on all tables in schema office_private from public,authenticated;
revoke all on all functions in schema office_private from public,authenticated;
