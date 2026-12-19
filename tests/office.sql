-- Synthetic source tables for the shared QA implementation.
create table public.clients(id bigint primary key,tenant_id text not null);
create table public.contacts(id bigint primary key,client_id bigint references public.clients,tenant_id text not null);
alter table public.jobs add column client_id bigint references public.clients;
