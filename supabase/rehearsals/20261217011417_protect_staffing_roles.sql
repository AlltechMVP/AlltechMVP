-- Disposable demo clone only. Intentionally outside automatic migrations.
-- Apply inside a transaction. These policies narrow existing grants, never add them.
do $$
begin
  if current_setting('alltech.disposable_fixture',true) is distinct from 'yes'
     or to_regclass('public.role_capabilities') is not null then
    raise exception 'Requires disposable demo fixture without custom capabilities';
  end if;
end $$;

alter table public.profiles enable row level security;
alter table public.invoices enable row level security;
alter table public.payments enable row level security;
alter table public.timesheets enable row level security;
revoke all on public.profiles, public.invoices, public.payments, public.timesheets from public, anon;
revoke insert, update, delete, truncate, references, trigger on public.profiles from authenticated;
revoke truncate, references, trigger on public.invoices, public.payments, public.timesheets from authenticated;
revoke update, delete on public.payments from authenticated;

create policy own_identity on public.profiles as restrictive for select
  using (id = (select auth.uid()));
create policy no_profile_insert on public.profiles as restrictive for insert with check (false);
create policy no_profile_update on public.profiles as restrictive for update using (false);
create policy no_profile_delete on public.profiles as restrictive for delete using (false);

create policy invoice_scope on public.invoices as restrictive for select using (
  exists (select 1 from public.profiles p where p.id = (select auth.uid())
    and p.tenant_id = invoices.tenant_id and btrim(p.tenant_id) <> ''
    and (p.role in ('admin','ceo','cfo','backoffice')
      or (p.role = 'client' and p.client_id = invoices.client_id))));
create policy invoice_create on public.invoices as restrictive for insert with check (
  status = 'Draft' and amount_paid = 0 and exists (
    select 1 from public.profiles p join public.clients c on c.tenant_id = p.tenant_id
    where p.id = (select auth.uid()) and p.tenant_id = invoices.tenant_id
      and btrim(p.tenant_id) <> '' and c.id = invoices.client_id and p.role in ('admin','backoffice')));
create policy invoice_edit on public.invoices as restrictive for update using (
  exists (select 1 from public.profiles p where p.id = (select auth.uid())
    and p.tenant_id = invoices.tenant_id and btrim(p.tenant_id) <> ''
    and p.role in ('admin','backoffice')))
  with check (exists (
    select 1 from public.profiles p join public.clients c on c.tenant_id = p.tenant_id
    where p.id = (select auth.uid()) and p.tenant_id = invoices.tenant_id
      and btrim(p.tenant_id) <> '' and c.id = invoices.client_id and p.role in ('admin','backoffice')));
create policy invoice_remove on public.invoices as restrictive for delete using (
  status = 'Draft' and exists (select 1 from public.profiles p where p.id = (select auth.uid())
    and p.tenant_id = invoices.tenant_id and btrim(p.tenant_id) <> '' and p.role = 'admin'));

create policy payment_read on public.payments as restrictive for select using (
  exists (select 1 from public.profiles p where p.id = (select auth.uid())
    and p.tenant_id = payments.tenant_id and btrim(p.tenant_id) <> ''
    and p.role in ('admin','backoffice','cfo','ceo')));
create policy payment_post on public.payments as restrictive for insert with check (
  exists (select 1 from public.profiles p join public.invoices i on i.tenant_id = p.tenant_id
    where p.id = (select auth.uid()) and p.role = 'backoffice' and btrim(p.tenant_id) <> ''
      and p.tenant_id = payments.tenant_id and i.id = payments.invoice_id and i.client_id = payments.client_id));
create policy no_payment_edit on public.payments as restrictive for update using (false);
create policy no_payment_delete on public.payments as restrictive for delete using (false);

-- Tenant ceiling only. Worker ownership and client approvals need a second pass.
create policy time_tenant on public.timesheets as restrictive for all using (
  exists (select 1 from public.profiles p where p.id = (select auth.uid())
    and p.tenant_id = timesheets.tenant_id and btrim(p.tenant_id) <> ''));
create policy time_remove on public.timesheets as restrictive for delete using (
  exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.role = 'admin'));

create function public.guard_billing_fields() returns trigger language plpgsql
security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.invoice_id is not null or new.payroll_status = 'Paid' then
      raise exception 'Create unbilled time first' using errcode = '42501';
    end if;
  elsif old.invoice_id is distinct from new.invoice_id or old.payroll_status is distinct from new.payroll_status
     or old.invoice_id is not null or old.payroll_status = 'Paid' then
    if not exists (select 1 from public.profiles p where p.id = auth.uid()
      and p.tenant_id = new.tenant_id and p.role in ('admin','backoffice')) then
      raise exception 'Billing role required' using errcode = '42501';
    end if;
    if new.invoice_id is not null and not exists (select 1 from public.invoices i
      where i.tenant_id = new.tenant_id and i.id = new.invoice_id) then
      raise exception 'Invalid invoice scope' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
create trigger guard_billing_fields before insert or update on public.timesheets
  for each row execute function public.guard_billing_fields();
