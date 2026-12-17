do $$ begin
  if current_setting('alltech.disposable_fixture',true) is distinct from 'yes'
    or to_regclass('public.role_capabilities') is not null then raise exception 'Disposable demo fixture only'; end if;
end $$;
-- Second stage of the disposable rehearsal. Requires the atomic draft function.
-- Provision explicitly. A matching name, email or client alone grants nothing.
create schema staffing_scope;
revoke all on schema staffing_scope from public, anon, authenticated;
grant usage on schema staffing_scope to authenticated;
create table staffing_scope.assignment_access (
  tenant_id text not null, assignment_id bigint not null, job_id bigint not null,
  candidate_id uuid not null, client_id bigint not null, account_id uuid not null,
  kind text not null check (kind in ('candidate','client')),
  primary key (account_id, tenant_id, assignment_id)
);
create unique index one_worker_per_assignment on staffing_scope.assignment_access
  (tenant_id,assignment_id) where kind='candidate';
alter table staffing_scope.assignment_access enable row level security;
revoke all on staffing_scope.assignment_access from public, anon, authenticated;
grant select on staffing_scope.assignment_access to authenticated;
create policy own_binding on staffing_scope.assignment_access for select to authenticated
  using (account_id=(select auth.uid()));

-- Prevent portal updates to the relationships used in policy checks.
do $$
declare rel text; action text; predicate text;
begin
  foreach rel in array array['assignments','jobs','timecards'] loop
    execute format('alter table public.%I enable row level security',rel);
    execute format('revoke all on public.%I from public, anon',rel);
    execute format('revoke truncate, references, trigger on public.%I from authenticated',rel);
    predicate := format('exists (select 1 from public.profiles p where p.id=(select auth.uid())
      and p.tenant_id=%I.tenant_id and p.role in
      (''admin'',''admin_assistant'',''backoffice'',''recruiter'',''sales-rep'',''sales-manager'',''branch-manager'',''director'',''ceo'',''cfo''))',rel);
    if rel='timecards' then
      execute format('create policy mirror_read on public.timecards as restrictive for select using (%s)',predicate);
    end if;
    foreach action in array array['insert','update','delete'] loop
      execute format('create policy %I on public.%I as restrictive for %s to authenticated %s (%s)',
        'staff_'||action,rel,action,case when action='insert' then 'with check' else 'using' end,predicate);
    end loop;
  end loop;
end $$;

create policy assigned_time on public.timesheets as restrictive for all to authenticated using (
  exists (select 1 from public.profiles p where p.id=(select auth.uid())
    and p.tenant_id=timesheets.tenant_id and (
      p.role in ('admin','admin_assistant','backoffice','recruiter','sales-rep','sales-manager','branch-manager','director','ceo','cfo')
      or exists (
        select 1 from staffing_scope.assignment_access g
        join public.assignments a on a.id=g.assignment_id and a.tenant_id=g.tenant_id
          and a.candidate_id=g.candidate_id and a.job_id=g.job_id
        join public.jobs j on j.id=g.job_id and j.tenant_id=g.tenant_id and j.client_id=g.client_id
        where g.tenant_id=p.tenant_id and g.account_id=p.id and g.kind=p.role
          and g.assignment_id=timesheets.assignment_id and g.candidate_id=timesheets.candidate_id
          and (p.role='candidate' or (p.role='client' and p.is_client_approver and p.client_id=g.client_id
            and timesheets.client_approval_status in ('Submitted','Approved','Rejected')))
      )
    )
  )
);
create policy unbilled_delete on public.timesheets as restrictive for delete
  using (invoice_id is null and payroll_status is distinct from 'Paid');

create function staffing_scope.check_time() returns trigger language plpgsql
security invoker set search_path='' as $$
declare actor text;
begin
  if current_user <> 'authenticated' then return new; end if;
  select role into actor from public.profiles where id=auth.uid() and tenant_id=new.tenant_id;
  if actor is null or actor not in ('admin','admin_assistant','recruiter','backoffice','candidate','client') then
    raise exception 'Read-only account' using errcode='42501';
  end if;
  if tg_op='UPDATE' and (old.invoice_id is distinct from new.invoice_id or old.invoice_id is not null
      or old.payroll_status='Paid') then
    raise exception 'Protected billing record' using errcode='42501';
  end if;
  if actor='client' then
    if tg_op<>'UPDATE' or old.status is distinct from 'Submitted'
      or old.client_approval_status is distinct from 'Submitted'
      or new.status is null or new.status not in ('Approved','Rejected')
      or new.client_approval_status is distinct from new.status
      or (new.status='Rejected' and nullif(btrim(new.approver_note),'') is null)
      or (to_jsonb(new)-array['status','client_approval_status','approver_note','updated_at','approved_at','client_decided_at'])
       is distinct from (to_jsonb(old)-array['status','client_approval_status','approver_note','updated_at','approved_at','client_decided_at']) then
      raise exception 'Only a pending time decision is allowed' using errcode='42501';
    end if;
    new.client_decided_at:=clock_timestamp();
    new.approved_at:=case when new.status='Approved' then new.client_decided_at end;
  elsif actor='candidate' then
    if new.status is null or new.status not in ('Draft','Submitted')
      or coalesce(new.payroll_status,'Not Ready') <> 'Not Ready'
      or new.approved_at is not null or new.client_decided_at is not null or new.payroll_ready_at is not null
      or new.invoice_id is not null or new.approver_note is not null and new.approver_note <> ''
      or new.client_approval_status is distinct from (case when new.status='Submitted' then 'Submitted' else 'Not Submitted' end)
      or (tg_op='UPDATE' and (old.status is null or old.status not in ('Draft','Rejected')
        or (old.id,old.tenant_id,old.assignment_id,old.candidate_id,old.week_ending,old.legacy_id)
        is distinct from (new.id,new.tenant_id,new.assignment_id,new.candidate_id,new.week_ending,new.legacy_id))) then
      raise exception 'Only own unapproved time may be submitted' using errcode='42501';
    end if;
    new.submitted_at:=case when new.status='Submitted' then clock_timestamp() end;
  end if;
  return new;
end $$;
create trigger check_time before insert or update on public.timesheets
  for each row execute function staffing_scope.check_time();

-- Isolate the existing fixed-search-path function. No login or role membership.
-- No general-purpose invoice editor is enabled in this rehearsal.
create role staffing_draft_writer nologin noinherit nobypassrls;
grant usage on schema public,auth to staffing_draft_writer;
grant execute on function auth.uid() to staffing_draft_writer;
grant select on public.profiles,public.clients,public.jobs,public.assignments,public.timesheets,public.invoices to staffing_draft_writer;
grant update(id) on public.jobs,public.assignments,public.invoices to staffing_draft_writer;
grant insert on public.invoices to staffing_draft_writer;
grant update(invoice_id,updated_at) on public.timesheets to staffing_draft_writer;
do $$ declare seq_name text; rel text;
begin
  seq_name:=pg_get_serial_sequence('public.invoices','id');
  if seq_name is not null then execute format('grant usage on sequence %s to staffing_draft_writer',seq_name); end if;
  foreach rel in array array['profiles','clients','jobs','assignments','timesheets','invoices'] loop
    execute format('create policy draft_read on public.%I for select to staffing_draft_writer using (true)',rel);
  end loop;
  foreach rel in array array['jobs','assignments','timesheets','invoices'] loop
    execute format('create policy draft_lock on public.%I for update to staffing_draft_writer using (true)',rel);
  end loop;
end $$;
create policy draft_insert on public.invoices for insert to staffing_draft_writer with check (true);
alter function public.save_paid_draft(jsonb) security definer;
alter function public.save_paid_draft(jsonb) owner to staffing_draft_writer;
revoke all on function public.save_paid_draft(jsonb) from public,anon;
grant execute on function public.save_paid_draft(jsonb) to authenticated;
revoke insert,update,delete on public.invoices from authenticated;

-- Narrow portal reads. Same policies apply to a direct query and to these functions.
create function public.client_time_queue() returns table (
  id text, version text, "candidateName" text, "jobTitle" text, "weekEnding" date,
  "totalHours" numeric, "clientStatus" text, "clientDecidedAt" timestamptz,
  "clientDecisionNote" text, "_sortDate" timestamptz
) language sql stable security invoker set search_path='' as $$
  select t.id::text,t.xmin::text,c.name::text,j.title::text,t.week_ending,
    (coalesce(t.hours_mon,0)+coalesce(t.hours_tue,0)+coalesce(t.hours_wed,0)+coalesce(t.hours_thu,0)
    +coalesce(t.hours_fri,0)+coalesce(t.hours_sat,0)+coalesce(t.hours_sun,0))::numeric,
    t.client_approval_status::text,t.client_decided_at,t.approver_note::text,coalesce(t.client_decided_at,t.submitted_at)
  from public.timesheets t
  join public.profiles p on p.id=auth.uid() and p.role='client' and p.is_client_approver and p.tenant_id=t.tenant_id
  join public.assignments a on a.id=t.assignment_id and a.tenant_id=t.tenant_id and a.candidate_id=t.candidate_id
  join public.jobs j on j.id=a.job_id and j.client_id=p.client_id and j.tenant_id=t.tenant_id
  join public.candidates c on c.id=t.candidate_id
  order by t.id
$$;
create function public.decide_client_time(sheet bigint, seen text, decision text, note text)
returns text language sql security invoker set search_path='' as $$
  update public.timesheets t set status=decision,client_approval_status=decision,
    approver_note=case when decision='Rejected' then btrim(note) else '' end,updated_at=clock_timestamp()
  where t.id=sheet and t.xmin::text=seen and t.status='Submitted' and t.client_approval_status='Submitted'
    and exists(select 1 from public.profiles p where p.id=auth.uid() and p.role='client' and p.is_client_approver)
  returning t.id::text
$$;
revoke all on function public.client_time_queue(),public.decide_client_time(bigint,text,text,text) from public,anon;
grant execute on function public.client_time_queue(),public.decide_client_time(bigint,text,text,text) to authenticated;

create table staffing_scope.time_history (
  actor uuid not null, tenant_id text not null, sheet bigint not null, changed_at timestamptz default clock_timestamp(),
  previous_status text, new_status text, invoice_id bigint
);
revoke all on staffing_scope.time_history from public,anon,authenticated;
create function staffing_scope.record_time_change() returns trigger language plpgsql security definer set search_path='' as $$
begin
  insert into staffing_scope.time_history(actor,tenant_id,sheet,previous_status,new_status,invoice_id)
  values(auth.uid(),new.tenant_id,new.id,old.status,new.status,new.invoice_id);
  return new;
end $$;
revoke all on function staffing_scope.record_time_change() from public,anon,authenticated;
create trigger time_history after insert or update on public.timesheets
  for each row execute function staffing_scope.record_time_change();
