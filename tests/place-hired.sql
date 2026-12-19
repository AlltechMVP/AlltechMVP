-- Only for a disposable fixture with protected profiles. No automatic deployment.
do $$ begin
  if current_setting('alltech.disposable_fixture', true) is distinct from 'yes'
    or has_table_privilege('authenticated','public.profiles','UPDATE')
    or has_table_privilege('authenticated','public.profiles','INSERT')
    or to_regclass('public.role_capabilities') is not null then
    raise exception 'Requires a protected disposable demo fixture';
  end if;
end $$;
-- Synthetic fixture only. Production needs protected review writes and existing portal task policies.
alter table public.applications add column reviews jsonb not null default '[]';
create table public.worker_requirements(tenant_id text,person_id uuid,label text,done boolean);
grant select on public.worker_requirements to authenticated;
create function public.placement_review(application bigint,person uuid,job bigint,revision int,packet boolean,site boolean,valid_until date,items jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare a public.applications%rowtype; r jsonb; missing jsonb;
begin
  select x.* into a from public.applications x join public.profiles u on x.tenant_id=u.tenant_id
    where u.id=auth.uid() and u.role in ('admin','admin_assistant','ceo','cfo','director','branch-manager','sales-rep','sales-manager','recruiter','backoffice')
    and x.id=application and x.job_id=job and x.candidate_id=person and x.status in ('Hired','Scheduled','Active Assignment') for update of x;
  if not found then raise exception 'Review unavailable'; end if;
  if revision is not null then
    if revision<>jsonb_array_length(a.reviews) then raise exception 'Stale review'; end if;
    if jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) not between 1 and 30
      or exists(select from jsonb_array_elements(items) d where coalesce(length(trim(d->>'label')),0) not between 1 and 80)
      or (select count(distinct lower(trim(d->>'label'))) from jsonb_array_elements(items) d)<>jsonb_array_length(items)
      or exists(select from jsonb_array_elements(a.reviews->-1->'documents') with ordinality as t(d,n)
        where d->>'label' is distinct from items->(n::int-1)->>'label') then raise exception 'Invalid requirements'; end if;
    select case when count(nullif(d->>'through',''))=count(*) then min(nullif(d->>'through','')::date) end
      into valid_until from jsonb_array_elements(items) d;
    update public.applications set reviews=reviews||jsonb_build_array(jsonb_build_object(
      'documents',items,'through',valid_until,'packet',packet is true,'site',site is true,'by',auth.uid(),'at',clock_timestamp()))
      where id=a.id and tenant_id=a.tenant_id returning * into a;
    if not found then raise exception 'Review unavailable'; end if;
  end if;
  r:=coalesce(a.reviews->-1,'{"packet":false,"site":false}'::jsonb);
  select coalesce(jsonb_agg(label),'[]') into missing from public.worker_requirements
    where tenant_id=a.tenant_id and person_id=person and done is not true;
  return r||jsonb_build_object('application',a.id,'revision',jsonb_array_length(a.reviews),'missing',missing);
end $$;
revoke all on function public.placement_review(bigint,uuid,bigint,int,boolean,boolean,date,jsonb) from public;
grant execute on function public.placement_review(bigint,uuid,bigint,int,boolean,boolean,date,jsonb) to authenticated;
alter table public.assignments add column end_date date;
alter table public.assignments add column replaces_id bigint references public.assignments(id);
create unique index one_replacement on public.assignments(tenant_id,replaces_id)
  where replaces_id is not null and status<>'Cancelled';
create unique index one_active_order_placement on public.assignments(tenant_id,candidate_id,job_id) where status in ('Active','Scheduled');
create function public.place_hired_application(application bigint,person uuid,job bigint,seen timestamptz,
  starts date,pay numeric,bill numeric,instant timestamptz,zone text,cleared boolean,replaces bigint) returns jsonb language plpgsql security invoker set search_path='' as $$
declare a public.applications%rowtype; p public.assignments%rowtype; agency text;
  stamp timestamptz; capacity int; token text := 'placement-'||application||'-'||extract(epoch from seen);
begin
  select tenant_id into agency from public.profiles where id=auth.uid() and role in
    ('admin','admin_assistant','ceo','cfo','director','branch-manager','sales-rep','sales-manager','recruiter','backoffice');
  if nullif(btrim(agency),'') is null then raise exception 'No placement access'; end if;
  if cleared is not true or instant is null or not isfinite(instant) or zone is null
    or zone not in ('America/New_York','America/Chicago','America/Denver','America/Phoenix','America/Los_Angeles','America/Anchorage','Pacific/Honolulu')
    or (instant at time zone zone)::date is distinct from starts then raise exception 'Clearance or time invalid'; end if;
  if starts is null or not isfinite(starts) or pay is null or bill is null
    or not (pay>0 and pay<'Infinity'::numeric and bill>0 and bill<'Infinity'::numeric)
    or pay<>round(pay,2) or bill<>round(bill,2) then raise exception 'Invalid terms'; end if;
  select * into a from public.applications where id=application and candidate_id=person and job_id=job
    and tenant_id=agency for update;
  if not found then raise exception 'Application unavailable'; end if;
  select * into p from public.assignments where tenant_id=agency and job_id=job and candidate_id=person and status in ('Scheduled','Active') for update;
  if found then
    if p.replaces_id is distinct from replaces or p.legacy_id is distinct from token or a.status is distinct from 'Scheduled' or p.status<>'Scheduled'
      or (a.history->-1->>'instant')::timestamptz is distinct from instant or a.history->-1->>'zone' is distinct from zone
      or (p.start_date,p.pay_rate,p.bill_rate) is distinct from (starts,pay,bill) then raise exception 'Placement conflict'; end if;
  else
    if a.status is distinct from 'Hired' or a.client_decision='Rejected' or seen is null or a.updated_at is distinct from seen
      then raise exception 'Stale or ineligible application'; end if;
    select openings into capacity from public.jobs where id=job and tenant_id=agency and status='Open' for update;
    if not found then raise exception 'Order unavailable'; end if;
    if not (public.placement_review(application,person,job,null,null,null,null,null) @> '{"packet":true,"site":true}'::jsonb)
      or coalesce((a.reviews->-1->>'through')::date,'-infinity'::date) < greatest(starts,(clock_timestamp() at time zone zone)::date)
      OR exists(select 1 from public.worker_requirements where tenant_id=agency and person_id=person and done is not true)
      then raise exception 'Incomplete'; end if;
    if replaces is not null and (not exists(select 1 from public.assignments where id=replaces and tenant_id=agency
      and job_id=job and candidate_id<>person and status='No-show') or
      exists(select 1 from public.assignments where tenant_id=agency and replaces_id=replaces and status<>'Cancelled'))
      then raise exception 'Replacement unavailable'; end if;
    if capacity is null or capacity <= (select count(*) from public.assignments where
      tenant_id=agency and job_id=job and status in ('Scheduled','Active')) then raise exception 'Full'; end if;
    stamp:=clock_timestamp();
    insert into public.assignments(tenant_id,candidate_id,job_id,start_date,pay_rate,bill_rate,status,legacy_id,updated_at,replaces_id)
      values(agency,person,job,starts,pay,bill,'Scheduled',token,stamp,replaces) returning * into p;
    update public.applications set status='Scheduled',updated_at=stamp,history=coalesce(history,'[]'::jsonb)
      || jsonb_build_array(jsonb_build_object('at',stamp,'by',auth.uid(),'from','Hired','to','Scheduled','assignmentId',p.id,'replaces',replaces,'instant',instant,'zone',zone,'cleared',true,'seen',seen))
      where id=application and tenant_id=agency returning * into a;
    if not found then raise exception 'Placement not recorded'; end if;
  end if;
  return jsonb_build_object('status',a.status,'application_id',a.id,'assignment_id',p.id,'updated_at',a.updated_at,'history',a.history);
end $$;
revoke all on function public.place_hired_application(bigint,uuid,bigint,timestamptz,date,numeric,numeric,timestamptz,text,boolean,bigint) from public;
grant execute on function public.place_hired_application(bigint,uuid,bigint,timestamptz,date,numeric,numeric,timestamptz,text,boolean,bigint) to authenticated;

create function public.change_scheduled_placement(application bigint,person uuid,job bigint,seen timestamptz,
  reservation bigint,operation text,reason text,cleared boolean) returns jsonb
  language plpgsql security invoker set search_path='' as $$
declare a public.applications%rowtype; p public.assignments%rowtype; agency text;
  stamp timestamptz; last_event jsonb; target text; order_state text;
begin
  select tenant_id into agency from public.profiles where id=auth.uid() and role in
    ('admin','admin_assistant','ceo','cfo','director','branch-manager','sales-rep','sales-manager','recruiter','backoffice');
  if nullif(btrim(agency),'') is null then raise exception 'No placement access'; end if;
  if seen is null or operation is null or operation not in ('Start','CancelSeat','NoShow','End') then raise exception 'Invalid action'; end if;
  if operation in ('CancelSeat','NoShow','End') and nullif(btrim(reason),'') is null then raise exception 'Reason required'; end if;
  target:=case when operation='End' then 'Assignment Ended' when operation='NoShow' then 'No-show' when operation='Start' then 'Active Assignment' else 'Hired' end;
  select * into a from public.applications where id=application and candidate_id=person and job_id=job
    and tenant_id=agency for update;
  if not found then raise exception 'Application unavailable'; end if;
  last_event:=a.history->-1;
  select * into p from public.assignments where tenant_id=agency and id=reservation and candidate_id=person and job_id=job for update;
  if not found or (last_event->>'assignmentId')::bigint is distinct from reservation then raise exception 'Wrong reservation'; end if;
  if a.status=target and (last_event->>'seen')::timestamptz=seen and last_event->>'note' is not distinct from reason
    and (last_event->>'cleared')::boolean is not distinct from cleared then
    return jsonb_build_object('status',a.status,'application_id',a.id,'assignment_id',p.id,'updated_at',a.updated_at,'history',a.history);
  end if;
  if a.status is distinct from (case when operation='End' then 'Active Assignment' else 'Scheduled' end)
    or p.status is distinct from (case when operation='End' then 'Active' else 'Scheduled' end)
    or a.updated_at is distinct from seen
    then raise exception 'Stale reservation'; end if;
  select status into order_state from public.jobs where id=job and tenant_id=agency for update;
  if not found then raise exception 'Order unavailable'; end if;
  stamp:=clock_timestamp();
  if operation='NoShow' and (last_event->>'instant' is null or stamp < (last_event->>'instant')::timestamptz)
    then raise exception 'Too early'; end if;
  if operation='Start' then
    if not (public.placement_review(application,person,job,null,null,null,null,null) @> '{"packet":true,"site":true}'::jsonb)
      or coalesce((a.reviews->-1->>'through')::date,'-infinity'::date) < (stamp at time zone (last_event->>'zone'))::date
      OR exists(select 1 from public.worker_requirements where tenant_id=agency and person_id=person and done is not true)
      then raise exception 'Incomplete'; end if;
    if cleared is not true or (last_event->>'cleared')::boolean is not true or order_state is distinct from 'Open'
      or a.client_decision='Rejected' then raise exception 'Not cleared'; end if;
    if last_event->>'instant' is null or stamp < (last_event->>'instant')::timestamptz then raise exception 'Too early'; end if;
  end if;
  if operation='End' and (last_event->>'zone' is null or (stamp at time zone (last_event->>'zone'))::date<p.start_date)
    then raise exception 'Invalid site date'; end if;
  update public.assignments set end_date=case when operation='End' then (stamp at time zone (last_event->>'zone'))::date else end_date end,
    status=case when operation='End' then 'Ended' when operation='NoShow' then 'No-show' when operation='Start' then 'Active' else 'Cancelled' end,
    updated_at=stamp where id=p.id and tenant_id=agency returning * into p;
  if not found then raise exception 'Reservation unchanged'; end if;
  update public.applications set status=target,updated_at=stamp,history=history ||
    jsonb_build_array(jsonb_build_object('at',stamp,'by',auth.uid(),'zone',last_event->>'zone','endDate',p.end_date,'from',a.status,'to',target,'assignmentId',p.id,
      'note',reason,'seen',seen,'cleared',cleared)) where id=application and tenant_id=agency returning * into a;
  if not found then raise exception 'Application unchanged'; end if;
  return jsonb_build_object('status',a.status,'application_id',a.id,'assignment_id',p.id,'updated_at',a.updated_at,'history',a.history);
end $$;
revoke all on function public.change_scheduled_placement(bigint,uuid,bigint,timestamptz,bigint,text,text,boolean) from public;
grant execute on function public.change_scheduled_placement(bigint,uuid,bigint,timestamptz,bigint,text,text,boolean) to authenticated;
