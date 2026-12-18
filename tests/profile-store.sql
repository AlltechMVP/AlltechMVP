-- Disposable fixture only. Apply after Batch 3 protects profiles from self-edit.
-- A trusted administrator provisions an empty row for each verified person/agency.
do $$ begin
  if current_setting('alltech.disposable_fixture',true) is distinct from 'yes'
     or has_table_privilege('authenticated','public.profiles','UPDATE')
     or has_table_privilege('authenticated','public.profiles','INSERT')
     or to_regclass('public.role_capabilities') is not null then
    raise exception 'Requires disposable demo fixture with protected profiles';
  end if;
end $$;

create table public.candidate_matching_profiles (
  candidate_id uuid references public.candidates(id) on delete restrict,
  tenant_id text check (btrim(tenant_id)<>''),
  skills text[] not null default '{}' check (cardinality(skills)<=40 and array_position(skills,null) is null),
  shifts text[] not null default '{}' check (shifts <@ array['Day','Evening','Night','Weekend']),
  work_area text not null default '' check (length(work_area)<=100),
  available_from date,
  version integer not null default 0,
  updated_at timestamptz,
  primary key (tenant_id,candidate_id)
);
alter table public.candidate_matching_profiles enable row level security;
revoke all on public.candidate_matching_profiles from public, anon, authenticated;
grant select,update(skills,shifts,work_area,available_from) on public.candidate_matching_profiles to authenticated;
create policy agency_profile_read on public.candidate_matching_profiles for select to authenticated using (
  exists(select 1 from public.profiles p where p.id=(select auth.uid())
    and p.tenant_id=candidate_matching_profiles.tenant_id and p.role in ('admin','recruiter')));
create policy agency_profile_edit on public.candidate_matching_profiles for update to authenticated using (
  exists(select 1 from public.profiles p where p.id=(select auth.uid())
    and p.tenant_id=candidate_matching_profiles.tenant_id and p.role in ('admin','recruiter')));

create schema profile_audit;
revoke all on schema profile_audit from public,anon,authenticated;
create table profile_audit.revisions (
  tenant_id text, candidate_id uuid, version integer, actor uuid not null,
  changed_at timestamptz not null, fields text[] not null,
  primary key (tenant_id,candidate_id,version)
);
create function profile_audit.stamp() returns trigger language plpgsql security definer set search_path='' as $$
declare fields text[];
begin
  if exists(select from unnest(new.skills) s where length(s)>60 or btrim(s)='') then
    raise exception 'Invalid skill';
  end if;
  select array_agg(key order by key) into fields from jsonb_each(to_jsonb(new))
    where value is distinct from (to_jsonb(old)->key);
  if fields is null then fields:=array[]::text[]; end if;
  new.version:=old.version+1;
  new.updated_at:=clock_timestamp();
  insert into profile_audit.revisions values
    (new.tenant_id,new.candidate_id,new.version,auth.uid(),new.updated_at,fields);
  return new;
end $$;
revoke all on function profile_audit.stamp() from public,anon,authenticated;
create trigger profile_revision before update on public.candidate_matching_profiles
  for each row execute function profile_audit.stamp();
