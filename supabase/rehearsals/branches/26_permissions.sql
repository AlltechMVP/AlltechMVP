-- The same client can engage multiple branches. Each category is independent.
create table office_private.portfolio(
 tenant_id text not null, branch text not null, client_id bigint not null references public.clients,
 category text not null check(category in ('account','deal','outreach')),
 primary key(tenant_id,branch,client_id,category),
 foreign key(tenant_id,branch) references office_private.branches
);
create table office_private.permissions(
 tenant_id text not null, person uuid not null, branch text not null,
 category text not null check(category in ('account','deal','outreach')),
 can_edit boolean not null default false,
 primary key(tenant_id,person,branch,category),
 foreign key(tenant_id,person,branch) references office_private.membership on delete cascade
);
alter table office_private.portfolio enable row level security;
alter table office_private.permissions enable row level security;
create view office_private.eligible as
 select s.tenant_id,c.id as client_id,s.person as staff,p.category,p.can_edit,p.branch
 from office_private.staff s join public.profiles u on s.person=u.id and s.tenant_id=u.tenant_id
 join office_private.permissions p on p.tenant_id=s.tenant_id and p.person=s.person
 join office_private.branches b on b.tenant_id=p.tenant_id and b.code=p.branch
 join office_private.portfolio f on f.tenant_id=b.tenant_id and f.branch=b.code and f.category=p.category
 join public.clients c on c.id=f.client_id and c.tenant_id=f.tenant_id
 where s.enabled and b.active and (u.role in ('admin','recruiter')
 or (u.role in ('sales-manager','sales-rep') and p.category in ('account','deal')));
