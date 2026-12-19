-- After enrollment, only admin RPCs maintain the derived access table.
create or replace function office_private.actor(category text) returns public.profiles
language sql stable set search_path='' as $$
 select p from public.profiles p join office_private.staff s on p.id=s.person and p.tenant_id=s.tenant_id
 join office_private.revisions v on v.tenant_id=p.tenant_id and v.revision>0
 where p.id=auth.uid() and s.enabled and btrim(p.tenant_id)<>'' and category in ('account','deal','outreach')
 and (p.role in ('admin','recruiter') or
      (p.role in ('sales-manager','sales-rep') and category in ('account','deal')))
$$;
create function public.branch_apply(expected bigint,request_id uuid,operation text,args jsonb,reason text)
returns bigint language plpgsql security definer set search_path='' as $$
declare org text:=office_private.manager(); rev bigint; prior office_private.changes;
begin
 if expected is null or request_id is null or operation is null or jsonb_typeof(args) is distinct from 'object'
    or length(args::text)>1000 or coalesce(length(btrim(reason)),0) not between 3 and 300
    or args-array['person','branch','client','category','label','destination']::text[] <> '{}'::jsonb
 then raise exception 'Invalid request'; end if;
 insert into office_private.revisions(tenant_id) values(org) on conflict do nothing;
 select revision into rev from office_private.revisions where tenant_id=org for update;
 select * into prior from office_private.changes c where c.tenant_id=org and c.request_id=branch_apply.request_id;
 if found then
   if prior.actor=auth.uid() and prior.operation=operation and prior.args=args and prior.reason=reason
      and prior.revision=expected+1 then return prior.revision; end if;
   raise exception 'Request mismatch';
 end if;
 if rev<>expected then raise exception 'Stale administration'; end if;
 if operation in ('create','rename','archive','cover','uncover') then
   perform office_private.change_branch(org,operation,args);
 else
   perform office_private.change_staff(org,operation,args);
 end if;
 -- Rebuild only this synthetic agency. Optimize to a delta before a large rollout.
 delete from office_private.access where tenant_id=org;
 insert into office_private.access
 select e.tenant_id,e.client_id,e.staff,e.category,bool_or(e.can_edit)
 from office_private.eligible e where e.tenant_id=org group by 1,2,3,4;
 update office_private.revisions set revision=rev+1 where tenant_id=org;
 insert into office_private.changes(tenant_id,revision,request_id,actor,operation,args,reason)
 values(org,rev+1,request_id,auth.uid(),operation,args,reason);
 return rev+1;
end $$;
revoke all on all tables in schema office_private from public,authenticated;
revoke all on all functions in schema office_private from public,authenticated;
revoke all on function public.branch_apply(bigint,uuid,text,jsonb,text) from public;
grant execute on function public.branch_apply(bigint,uuid,text,jsonb,text) to authenticated;
