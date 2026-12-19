-- Apply after office/20-22 as one transaction on a disposable database.
do $$ begin
 if current_setting('alltech.disposable_fixture',true) is distinct from 'yes'
   or to_regclass('public.role_capabilities') is not null then raise exception 'Disposable fixture only'; end if;
end $$;

create table office_private.branches(
 tenant_id text not null, code text not null check(code ~ '^[A-Z0-9_-]{1,24}$'),
 label text not null check(length(btrim(label)) between 1 and 80),
 active boolean not null default true, primary key(tenant_id,code)
);
create table office_private.staff(
 tenant_id text not null, person uuid not null references public.profiles,
 enabled boolean not null default false, manager boolean not null default false,
 primary key(tenant_id,person)
);
create table office_private.membership(
 tenant_id text not null, person uuid not null, branch text not null,
 primary key(tenant_id,person,branch),
 foreign key(tenant_id,person) references office_private.staff,
 foreign key(tenant_id,branch) references office_private.branches
);
alter table office_private.branches enable row level security;
alter table office_private.staff enable row level security;
alter table office_private.membership enable row level security;
