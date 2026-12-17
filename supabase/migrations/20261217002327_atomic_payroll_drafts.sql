-- One draft per RPC. Existing orphans require separate, reviewed reconciliation.
-- Invoker permissions and RLS remain in force. Restrict direct writes before rollout.
create or replace function public.save_paid_draft(p_draft jsonb)
returns bigint
language plpgsql security invoker
set search_path = ''
as $$
declare
  tenant text;
  lines jsonb := p_draft->'line_items';
  request_id text := p_draft->>'legacy_id';
  client bigint := (p_draft->>'client_id')::bigint;
  ids bigint[];
  previous public.invoices%rowtype;
  entry record;
  expected numeric := 0;
  affected int;
  saved bigint;
begin
  select p.tenant_id into tenant from public.profiles p
    where p.id = auth.uid() and p.role in ('admin','backoffice');
  if tenant is null then
    raise exception 'Billing role required' using errcode = '42501';
  end if;
  if nullif(btrim(request_id), '') is null or nullif(btrim(p_draft->>'invoice_number'), '') is null
    or jsonb_typeof(lines) is distinct from 'array' or jsonb_array_length(lines) = 0
    or p_draft->>'status' is distinct from 'Draft'
    or (p_draft->>'amount_paid')::numeric is distinct from 0
    or not exists (select 1 from public.clients c where c.id = client and c.tenant_id = tenant)
    or (select count(distinct nullif(l->>'timesheetId','')) from jsonb_array_elements(lines) l)
       <> jsonb_array_length(lines) then
    raise exception 'Invalid draft request';
  end if;

  -- Always lock in the same order, even if two sessions reverse the selection.
  select array_agg(locked.id) into ids from (
    select t.id from public.timesheets t
    where t.tenant_id = tenant and t.legacy_id in
      (select l->>'timesheetId' from jsonb_array_elements(lines) l)
    order by t.id for update of t
  ) locked;
  if cardinality(ids) is distinct from jsonb_array_length(lines) then
    raise exception 'Missing or inaccessible timecard';
  end if;

  select * into previous from public.invoices i
    where i.tenant_id = tenant and i.legacy_id = request_id for update;
  if found then
    if previous.client_id = client and previous.invoice_number = p_draft->>'invoice_number'
       and previous.line_items = lines and previous.total = (p_draft->>'total')::numeric
       and previous.issued_at is not distinct from (p_draft->>'issued_at')::date
       and previous.due_date is not distinct from (p_draft->>'due_date')::date
       and previous.status = 'Draft'
       and not exists (select 1 from public.timesheets t where t.id = any(ids)
                       and t.invoice_id is distinct from previous.id) then
      return previous.id;
    end if;
    raise exception 'Draft key conflict or incomplete prior draft';
  end if;

  -- Block legacy partial saves, including numeric and text forms of a source ID.
  if exists (select 1 from public.invoices i
    cross join lateral jsonb_array_elements(i.line_items) item
    where i.tenant_id = tenant and item->>'timesheetId' in
      (select l->>'timesheetId' from jsonb_array_elements(lines) l)) then
    raise exception 'Timecard already appears on an invoice';
  end if;

  affected := 0;
  for entry in
    select t.invoice_id, t.payroll_status, t.status, l as line,
      t.hours_mon+t.hours_tue+t.hours_wed+t.hours_thu+t.hours_fri+t.hours_sat+t.hours_sun as hours,
      coalesce(nullif(a.bill_rate,0),j.rate) as rate
    from public.timesheets t
    join public.assignments a on a.id=t.assignment_id and a.tenant_id=tenant and a.candidate_id=t.candidate_id
    join public.jobs j on j.id=a.job_id and j.tenant_id=tenant and j.client_id=client
    join jsonb_array_elements(lines) l on l->>'timesheetId'=t.legacy_id
    where t.id=any(ids) and t.tenant_id=tenant
    order by t.id for share of a,j
  loop
    if jsonb_typeof(entry.line->'hours') is distinct from 'number'
      or jsonb_typeof(entry.line->'rate') is distinct from 'number'
      or jsonb_typeof(entry.line->'amount') is distinct from 'number'
      or entry.invoice_id is not null or entry.payroll_status is distinct from 'Paid'
      or entry.status is distinct from 'Approved' or entry.hours <= 0
      or entry.rate is null or entry.rate <= 0
      or (entry.line->>'hours')::numeric is distinct from entry.hours
      or (entry.line->>'rate')::numeric is distinct from entry.rate
      or (entry.line->>'amount')::numeric is distinct from round(entry.hours*entry.rate,2) then
      raise exception 'Timecard eligibility or amounts changed';
    end if;
    expected := expected + round(entry.hours*entry.rate,2);
    affected := affected+1;
  end loop;
  if affected <> cardinality(ids) or expected is distinct from (p_draft->>'total')::numeric then
    raise exception 'Client or total mismatch';
  end if;

  insert into public.invoices (client_id, invoice_number, issued_at, due_date, total,
    amount_paid, balance_due, status, line_items, legacy_id, tenant_id)
  values (client,p_draft->>'invoice_number',(p_draft->>'issued_at')::date,
    (p_draft->>'due_date')::date,expected,0,expected,'Draft',lines,request_id,tenant)
  returning id into saved;
  update public.timesheets set invoice_id=saved, updated_at=clock_timestamp()
    where tenant_id=tenant and id=any(ids) and invoice_id is null and payroll_status='Paid';
  get diagnostics affected = row_count;
  if affected <> cardinality(ids) then raise exception 'Incomplete timecard claim'; end if;
  return saved;
end;
$$;
revoke all on function public.save_paid_draft(jsonb) from public, anon;
grant execute on function public.save_paid_draft(jsonb) to authenticated;
