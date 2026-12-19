create function office_private.change_staff(org text,op text,args jsonb)
returns void language plpgsql set search_path='' as $$
declare target uuid:=(args->>'person')::uuid; site text:=args->>'branch';
begin
 if target=auth.uid() or exists(select from office_private.staff where tenant_id=org and person=target and manager)
 then raise exception 'Protected administrator'; end if;
 perform from public.profiles where id=target and tenant_id=org and role in ('recruiter','sales-rep','sales-manager','admin') for share;
 if not found then raise exception 'Invalid employee'; end if;
 if op='enable' then
   insert into office_private.staff(tenant_id,person,enabled) values(org,target,true)
   on conflict(tenant_id,person) do update set enabled=true;
 elsif op='disable' then
   update office_private.staff set enabled=false where tenant_id=org and person=target;
   if not found then raise exception 'Unknown employee'; end if;
   delete from office_private.membership where tenant_id=org and person=target;
 else
   perform from office_private.staff where tenant_id=org and person=target and enabled;
   if not found then raise exception 'Inactive employee'; end if;
   if op='transfer' then
     if site=args->>'destination' then raise exception 'Choose a different branch'; end if;
     delete from office_private.membership where tenant_id=org and person=target and branch=site;
     if not found then raise exception 'Unknown membership'; end if;
     perform from office_private.branches where tenant_id=org and code=args->>'destination' and active;
     if not found then raise exception 'Inactive branch'; end if;
     -- Destination membership never inherits source privileges.
     insert into office_private.membership values(org,target,args->>'destination');
   elsif op='join' then
     perform from office_private.branches where tenant_id=org and code=site and active;
     if not found then raise exception 'Inactive branch'; end if;
     insert into office_private.membership values(org,target,site);
   elsif op='leave' then
     delete from office_private.membership where tenant_id=org and person=target and branch=site;
     if not found then raise exception 'Unknown membership'; end if;
   elsif op in ('read','edit','revoke') then
     delete from office_private.permissions where tenant_id=org and person=target and branch=site and category=args->>'category';
     if op<>'revoke' then
       insert into office_private.permissions values(org,target,site,args->>'category',op='edit');
     elsif not found then raise exception 'Unknown permission'; end if;
   else raise exception 'Unknown operation'; end if;
 end if;
end $$;
