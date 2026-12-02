-- =====================================================================
-- 0074 — 사용자 내보내기 (2026-12-02)
-- 승인된 사용자를 내보내면 조직 · 권한을 잃고(REMOVED) 승인 대기 화면처럼 아무것도 못 본다.
-- 그 사람이 만든 콘텐츠 · 발행 이력 · 연결한 계정은 조직에 그대로 남는다(지우지 않는다).
-- 기본 관리자와 자기 자신은 내보낼 수 없다. 내보낸 사람은 다시 승인할 수 있다(approve_member).
-- =====================================================================

alter table public.profiles drop constraint if exists profiles_status_check;
alter table public.profiles
  add constraint profiles_status_check check (status in ('PENDING', 'APPROVED', 'REJECTED', 'REMOVED'));

create or replace function public.remove_member(p_user uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.assert_member_admin();
begin
  if p_user = auth.uid() then
    raise exception '자기 자신은 내보낼 수 없어요';
  end if;
  if public.is_default_admin(p_user) then
    raise exception '기본 관리자는 내보낼 수 없어요';
  end if;
  update public.profiles
     set organization_id = null, role = 'STAFF', status = 'REMOVED', updated_at = now()
   where id = p_user and organization_id = v_org and status = 'APPROVED';
  if not found then
    raise exception '내보낼 사용자가 아니에요';
  end if;
end;
$$;

revoke execute on function public.remove_member(uuid) from public, anon;
grant execute on function public.remove_member(uuid) to authenticated;
