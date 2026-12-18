-- Only for a disposable fixture with protected profiles. No automatic deployment.
do $$ begin
  if current_setting('alltech.disposable_fixture', true) is distinct from 'yes'
    or has_table_privilege('authenticated','public.profiles','UPDATE')
    or has_table_privilege('authenticated','public.profiles','INSERT')
    or to_regclass('public.role_capabilities') is not null then
    raise exception 'Requires a protected disposable demo fixture';
  end if;
end $$;
create unique index one_active_order_placement on public.assignments(tenant_id,candidate_id,job_id) where status='Active';
create function public.place_hired_application(application bigint,person uuid,job bigint,seen timestamptz,
  starts date,pay numeric,bill numeric) returns jsonb language plpgsql security invoker set search_path='' as $$
declare a public.applications%rowtype; p public.assignments%rowtype; agency text;
  stamp timestamptz; token text := 'placement-'||application;
begin
  select tenant_id into agency from public.profiles where id=auth.uid() and role in
    ('admin','admin_assistant','ceo','cfo','director','branch-manager','sales-rep','sales-manager','recruiter','backoffice');
  if nullif(btrim(agency),'') is null then raise exception 'No placement access'; end if;
  if starts is null or not isfinite(starts) or pay is null or bill is null
    or not (pay>0 and pay<'Infinity'::numeric and bill>0 and bill<'Infinity'::numeric)
    or pay<>round(pay,2) or bill<>round(bill,2) then raise exception 'Invalid terms'; end if;
  select * into a from public.applications where id=application and candidate_id=person and job_id=job
    and tenant_id=agency for update;
  if not found then raise exception 'Application unavailable'; end if;
  select * into p from public.assignments where tenant_id=agency and job_id=job and candidate_id=person and status='Active' for update;
  if found then
    if p.legacy_id is distinct from token or a.status is distinct from 'Active Assignment'
      or (p.start_date,p.pay_rate,p.bill_rate) is distinct from (starts,pay,bill) then raise exception 'Placement conflict'; end if;
  else
    if a.status is distinct from 'Hired' or a.client_decision='Rejected' or seen is null or a.updated_at is distinct from seen
      then raise exception 'Stale or ineligible application'; end if;
    perform 1 from public.jobs where id=job and tenant_id=agency and status='Open' for update;
    if not found then raise exception 'Order unavailable'; end if;
    stamp:=clock_timestamp();
    insert into public.assignments(tenant_id,candidate_id,job_id,start_date,pay_rate,bill_rate,status,legacy_id,updated_at)
      values(agency,person,job,starts,pay,bill,'Active',token,stamp) returning * into p;
    update public.applications set status='Active Assignment',updated_at=stamp,history=coalesce(history,'[]'::jsonb)
      || jsonb_build_array(jsonb_build_object('at',stamp,'by',auth.uid(),'from','Hired','to','Active Assignment','assignmentId',p.id))
      where id=application and tenant_id=agency returning * into a;
    if not found then raise exception 'Placement not recorded'; end if;
  end if;
  return jsonb_build_object('application_id',a.id,'assignment_id',p.id,'updated_at',a.updated_at,'history',a.history);
end $$;
revoke all on function public.place_hired_application(bigint,uuid,bigint,timestamptz,date,numeric,numeric) from public;
grant execute on function public.place_hired_application(bigint,uuid,bigint,timestamptz,date,numeric,numeric) to authenticated;
