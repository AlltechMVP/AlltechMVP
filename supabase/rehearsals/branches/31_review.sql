-- Manager-only snapshot. Never return contact details, outreach or deal bodies.
create function public.branch_review() returns jsonb language plpgsql security definer set search_path='' as $$
declare org text:=office_private.manager();
begin
 return jsonb_build_object(
  'revision',coalesce((select revision from office_private.revisions where tenant_id=org),0),
  'branches',coalesce((select jsonb_agg(to_jsonb(b)-'tenant_id' order by code) from office_private.branches b where tenant_id=org),'[]'),
  'employees',coalesce((select jsonb_agg(to_jsonb(s)-'tenant_id' order by person) from office_private.staff s where tenant_id=org),'[]'),
  'memberships',coalesce((select jsonb_agg(to_jsonb(m)-'tenant_id') from office_private.membership m where tenant_id=org),'[]'),
  'coverage',coalesce((select jsonb_agg(to_jsonb(f)-'tenant_id') from office_private.portfolio f where tenant_id=org),'[]'),
  'permissions',coalesce((select jsonb_agg(to_jsonb(p)-'tenant_id') from office_private.permissions p where tenant_id=org),'[]'),
  'effective',coalesce((select jsonb_agg(to_jsonb(a)-'tenant_id') from office_private.access a where tenant_id=org and exists(
   select from office_private.revisions where tenant_id=org and revision>0)),'[]'),
  'history',coalesce((select jsonb_agg(to_jsonb(h)-'tenant_id' order by revision desc)
    from (select * from office_private.changes where tenant_id=org order by revision desc limit 50) h),'[]'));
end $$;
revoke all on function public.branch_review() from public;
grant execute on function public.branch_review() to authenticated;
