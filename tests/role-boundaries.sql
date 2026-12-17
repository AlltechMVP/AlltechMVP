-- psql -X -v ON_ERROR_STOP=1 -f tests/role-boundaries.sql
-- Requires an empty, disposable PostgreSQL database with role creation.
begin;
create role authenticated nologin;
create role anon nologin;
create schema auth;
create function auth.uid() returns uuid language sql stable as
  $$ select current_setting('fixture.uid')::uuid $$;
grant usage on schema auth to authenticated;
create table public.profiles(id uuid primary key, role text, tenant_id text, client_id bigint);
create table public.clients(id bigint primary key, tenant_id text);
create table public.invoices(id bigint primary key, tenant_id text, client_id bigint, status text, amount_paid numeric);
create table public.payments(tenant_id text, client_id bigint, invoice_id bigint);
create table public.timesheets(id bigint primary key, tenant_id text, invoice_id bigint, payroll_status text);
grant all on public.profiles, public.invoices, public.timesheets, public.payments to authenticated, anon;
grant select on public.clients to authenticated;
do $$ declare t text;
begin
  foreach t in array array['profiles','invoices','payments','timesheets'] loop
    execute format('create policy legacy on public.%I for all to authenticated using (true) with check (true)',t);
  end loop;
end $$;
insert into public.profiles values
 ('00000000-0000-0000-0000-000000000001','recruiter','A',null),
 ('00000000-0000-0000-0000-000000000002','client','A',10),
 ('00000000-0000-0000-0000-000000000003','backoffice','A',null),
 ('00000000-0000-0000-0000-000000000004','cfo','A',null);
insert into public.clients values (10,'A'),(20,'A'),(30,'B');
insert into public.invoices values (1,'A',10,'Sent',0),(2,'A',20,'Draft',0),(3,'B',30,'Sent',0);
insert into public.timesheets values (1,'A',null,'Paid'),(2,'B',null,'Paid');
set local alltech.disposable_fixture = 'yes';
\ir ../supabase/rehearsals/20261217011417_protect_staffing_roles.sql
set local role authenticated;
set local fixture.uid = '00000000-0000-0000-0000-000000000001';
do $$ begin
  if (select count(*) from public.profiles) <> 1 or exists(select from public.invoices)
     or (select count(*) from public.timesheets) <> 1 then raise exception 'recruiter scope'; end if;
  begin
    update public.profiles set role='admin';
    raise exception 'role edit accepted';
  exception when insufficient_privilege then null; end;
  begin
    update public.timesheets set invoice_id=1 where id=1;
    raise exception 'recruiter linked invoice';
  exception when insufficient_privilege then null; end;
end $$;
set local fixture.uid = '00000000-0000-0000-0000-000000000002';
do $$ begin
  if (select array_agg(id) from public.invoices) is distinct from array[1]::bigint[] then
    raise exception 'client scope'; end if;
end $$;
set local fixture.uid = '00000000-0000-0000-0000-000000000003';
insert into public.invoices values (4,'A',10,'Draft',0);
insert into public.payments values ('A',10,1);
do $$ begin
  update public.timesheets set invoice_id=4 where id=1;
  if not found then raise exception 'link silently skipped'; end if;
  begin
    insert into public.payments values ('A',10,3);
    raise exception 'payment crossed tenant';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.invoices values (5,'A',30,'Draft',0);
    raise exception 'client crossed tenant';
  exception when insufficient_privilege then null; end;
end $$;
set local fixture.uid = '00000000-0000-0000-0000-000000000004';
do $$ begin
  if (select count(*) from public.invoices) <> 3 then raise exception 'finance visibility'; end if;
  update public.invoices set status='Sent' where id=4;
  if found then raise exception 'CFO write'; end if;
end $$;
set local fixture.uid = '00000000-0000-0000-0000-000000000099';
do $$ begin
  if exists(select from public.timesheets) or exists(select from public.invoices)
    or exists(select from public.payments) then raise exception 'unknown account'; end if;
end $$;
rollback;
