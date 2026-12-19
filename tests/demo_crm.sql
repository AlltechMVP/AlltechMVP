-- Fresh disposable PostgreSQL only, no hosted grants or real identities.
create role authenticated;
create role anon;
create schema auth;
create table auth.users(id uuid primary key,email text);
create function auth.uid() returns uuid language sql stable as $$select md5(current_setting('pilot.person'))::uuid$$;
create table public.clients(id bigint primary key,tenant_id text,legacy_id text,name text);
create table public.contacts(id bigint primary key,tenant_id text,client_id bigint);
create table public.profiles(id uuid primary key,email text,role text,tenant_id text);
insert into public.clients values(1,'a','client-001','Acme Corp'),(2,'a','client-002','Second');
insert into public.contacts values(2,'a',2),(3,'a',1);
insert into auth.users select md5(x)::uuid,x||'-test@alltech.dev' from unnest(array['admin','recruiter','sales-rep','client','other']) x;
insert into profiles select id,email,case split_part(email,'-test',1) when 'sales-rep' then 'sales-rep'
 when 'client' then 'client' else 'recruiter' end,'a' from auth.users;
