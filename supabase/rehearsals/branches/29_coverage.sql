create function office_private.change_branch(org text,op text,args jsonb)
returns void language plpgsql set search_path='' as $$
declare site text:=args->>'branch'; company bigint:=(args->>'client')::bigint;
begin
 if op='create' then
   insert into office_private.branches(tenant_id,code,label) values(org,site,btrim(args->>'label'));
   return;
 end if;
 perform from office_private.branches where tenant_id=org and code=site and active;
 if not found then raise exception 'Inactive branch'; end if;
 if op='archive' then
   delete from office_private.membership where tenant_id=org and branch=site;
   delete from office_private.portfolio where tenant_id=org and branch=site;
   update office_private.branches set active=false where tenant_id=org and code=site;
 elsif op='rename' then
   update office_private.branches set label=btrim(args->>'label') where tenant_id=org and code=site;
 elsif op='cover' then
   perform from public.clients where tenant_id=org and id=company for share;
   if not found then raise exception 'Invalid company'; end if;
   insert into office_private.portfolio values(org,site,company,args->>'category');
 elsif op='uncover' then
   delete from office_private.portfolio where tenant_id=org and branch=site and client_id=company and category=args->>'category';
   if not found then raise exception 'Unknown coverage'; end if;
 else raise exception 'Unknown operation'; end if;
end $$;
