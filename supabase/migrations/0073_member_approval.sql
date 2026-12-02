-- =====================================================================
-- 0073 — 가입 승인제 (2026-12-02)
-- 누구나 가입할 수 있지만, 관리자가 승인하기 전에는 아무것도 볼 수 없다.
--   - 새 가입자: 조직 없음(organization_id NULL) · STAFF · 승인 대기(PENDING)
--     → current_org_id()가 NULL이라 RLS가 모든 조직 데이터를 막고, 앱은 /onboarding(승인 대기 화면)으로 보낸다.
--   - 승인: 공유 조직에 매니저(또는 관리자)로 넣는다. 거절: 조직 없이 REJECTED로 남긴다.
--   - 기본 관리자: master@cuma.co.kr — 가입하면 바로 승인된 관리자가 되고, 관리자 권한을 뺄 수 없다.
--   - 기존 사용자: 그대로 승인 상태, master 말고는 매니저로 바꾼다(사용자 결정).
-- 승인 · 거절 · 관리자 지정은 아래 RPC로만(호출한 사람이 승인된 관리자인지 DB에서 확인).
-- =====================================================================

-- 1. 승인 상태 컬럼 — 기존 행은 승인됨으로 채운 뒤 기본값을 대기로 바꾼다
alter table public.profiles
  add column if not exists status text not null default 'APPROVED'
    check (status in ('PENDING', 'APPROVED', 'REJECTED')),
  add column if not exists approved_at timestamptz,
  add column if not exists approved_by uuid references public.profiles (id) on delete set null;

alter table public.profiles alter column status set default 'PENDING';

update public.profiles set approved_at = coalesce(approved_at, created_at) where status = 'APPROVED';

-- 사용자가 자기 승인 상태를 바꾸지 못하게(profile_update_self 정책 우회 차단)
revoke update (status, approved_at, approved_by) on public.profiles from authenticated, anon;

-- 2. 기본 관리자 주소 — 한 곳에 둔다
create or replace function public.default_admin_email()
returns text
language sql immutable
as $$ select 'master@cuma.co.kr'::text $$;

-- 3. 기존 사용자 정리: master는 관리자, 나머지 관리자는 매니저로.
--    조직이 비어 있는 승인 사용자(옛 계정)는 공유 조직에 넣는다(예전 /onboarding 자가치유를 여기서 끝낸다).
do $$
declare
  v_org uuid;
begin
  select id into v_org from public.organizations order by created_at asc limit 1;

  update public.profiles p
     set organization_id = v_org
   where p.status = 'APPROVED' and p.organization_id is null and v_org is not null;

  update public.profiles p
     set role = 'ADMIN'
    from auth.users u
   where u.id = p.id and lower(u.email) = public.default_admin_email();

  update public.profiles p
     set role = 'MANAGER'
    from auth.users u
   where u.id = p.id and p.role = 'ADMIN' and lower(coalesce(u.email, '')) <> public.default_admin_email();
end $$;

-- 승인되지 않은 사람은 조직 · 권한을 가질 수 없다(DB 규칙). 앱 곳곳이 profiles.organization_id · role을
-- 직접 읽어 권한을 확인하므로, 이 규칙이 있으면 그 확인들이 그대로 승인 확인이 된다.
alter table public.profiles
  add constraint profiles_unapproved_no_access
  check (status = 'APPROVED' or (organization_id is null and role = 'STAFF'));

-- 4. 새 가입자 — 기본 관리자만 바로 승인, 나머지는 승인 대기
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid;
  v_master boolean := lower(coalesce(new.email, '')) = public.default_admin_email();
begin
  if v_master then
    select id into v_org from public.organizations order by created_at asc limit 1;
  end if;

  insert into public.profiles (id, organization_id, role, status, approved_at, email, full_name, avatar_url)
  values (
    new.id,
    v_org,                                         -- 승인 전에는 NULL(아무 데이터도 안 보인다)
    case when v_master then 'ADMIN' else 'STAFF' end::public.user_role,
    case when v_master then 'APPROVED' else 'PENDING' end,
    case when v_master then now() end,
    new.email,
    new.raw_user_meta_data ->> 'full_name',
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

-- 5. RLS 기준 — 승인된 사용자만 조직을 가진 것으로 본다(조직이 남아 있어도 승인 상태가 아니면 막는다)
create or replace function public.current_org_id()
returns uuid
language sql stable
security definer
set search_path = public, pg_temp
as $$
  select organization_id from public.profiles where id = auth.uid() and status = 'APPROVED';
$$;

-- 6. 예전 초대 합류 경로 막기 — 초대 토큰으로 승인 없이 조직에 들어오지 못하게
revoke execute on function public.accept_invitation(text) from authenticated;

-- 7. 승인 · 거절 · 관리자 지정 RPC
--    호출한 사람이 승인된 관리자인지 확인하고, 대상이 기본 관리자면 권한을 낮추거나 거절할 수 없다.
create or replace function public.assert_member_admin()
returns uuid
language plpgsql stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid;
begin
  select organization_id into v_org
    from public.profiles
   where id = auth.uid() and status = 'APPROVED' and role = 'ADMIN';
  if v_org is null then
    raise exception '관리자만 할 수 있어요' using errcode = '42501';
  end if;
  return v_org;
end;
$$;

create or replace function public.is_default_admin(p_user uuid)
returns boolean
language sql stable
security definer
set search_path = public, pg_temp
as $$
  select exists (select 1 from auth.users where id = p_user and lower(email) = public.default_admin_email());
$$;

-- 승인(대기 · 거절된 사람 모두) — 공유 조직에 p_role로 넣는다
create or replace function public.approve_member(p_user uuid, p_role public.user_role default 'MANAGER')
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.assert_member_admin();
begin
  if p_role not in ('ADMIN', 'MANAGER') then
    raise exception '관리자 또는 매니저로만 승인할 수 있어요';
  end if;
  update public.profiles
     set organization_id = v_org, role = p_role, status = 'APPROVED',
         approved_at = now(), approved_by = auth.uid(), updated_at = now()
   where id = p_user and status <> 'APPROVED';
  if not found then
    raise exception '승인할 가입 신청이 없어요';
  end if;
end;
$$;

-- 거절(대기 중인 사람만) — 조직 없이 남긴다. 나중에 다시 승인할 수 있다.
create or replace function public.reject_member(p_user uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.assert_member_admin();
  if public.is_default_admin(p_user) then
    raise exception '기본 관리자는 거절할 수 없어요';
  end if;
  update public.profiles
     set organization_id = null, role = 'STAFF', status = 'REJECTED', updated_at = now()
   where id = p_user and status = 'PENDING';
  if not found then
    raise exception '거절할 가입 신청이 없어요';
  end if;
end;
$$;

-- 승인된 사람의 권한 바꾸기(관리자 ↔ 매니저)
create or replace function public.set_member_role(p_user uuid, p_role public.user_role)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.assert_member_admin();
begin
  if p_role not in ('ADMIN', 'MANAGER') then
    raise exception '관리자 또는 매니저로만 바꿀 수 있어요';
  end if;
  if p_role <> 'ADMIN' and public.is_default_admin(p_user) then
    raise exception '기본 관리자(%)의 관리자 권한은 뺄 수 없어요', public.default_admin_email();
  end if;
  update public.profiles
     set role = p_role, updated_at = now()
   where id = p_user and organization_id = v_org and status = 'APPROVED';
  if not found then
    raise exception '승인된 사용자가 아니에요';
  end if;
end;
$$;

revoke execute on function public.assert_member_admin() from public, anon;
revoke execute on function public.is_default_admin(uuid) from public, anon;
revoke execute on function public.approve_member(uuid, public.user_role) from public, anon;
revoke execute on function public.reject_member(uuid) from public, anon;
revoke execute on function public.set_member_role(uuid, public.user_role) from public, anon;
grant execute on function public.approve_member(uuid, public.user_role) to authenticated;
grant execute on function public.reject_member(uuid) to authenticated;
grant execute on function public.set_member_role(uuid, public.user_role) to authenticated;
