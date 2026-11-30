-- =====================================================================
-- 0067 — 게시물 댓글 자동화(0062)에 틱톡 추가
--   틱톡 계정 댓글 권한(comment.list · comment.list.manage)이 2026-11-30 심사를 통과해
--   틱톡 영상에도 첫 댓글 · 키워드 답글을 켤 수 있게 한다. 틱톡은 DM이 없다(앱 코드에서 끈다).
--   바꾸는 것은 platform 검사 하나뿐 — 기존 행 · 다른 테이블은 그대로.
-- =====================================================================

alter table public.post_automations drop constraint if exists post_automations_platform_check;
alter table public.post_automations
  add constraint post_automations_platform_check check (platform in ('INSTAGRAM', 'YOUTUBE', 'TIKTOK'));
