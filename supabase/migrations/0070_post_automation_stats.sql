-- =====================================================================
-- 0070 — 게시물 댓글 자동화(0062) 활동 기록 집계 함수
--   화면이 설정별 숫자(반응 · DM · 답글 · 확인 필요 · 실패 · 건너뜀)를 내려고 활동 기록을
--   한 줄씩 전부 받아 세고 있었다. 게시물마다 댓글이 몇백 개씩 쌓이면 1,000줄씩 여러 번 받아야 해서
--   DB가 설정별 합계만 돌려주게 한다. 세는 기준은 화면(automation-drawer.tsx 거르기)과 같다.
--   security invoker — 호출한 사람의 RLS(같은 조직 SELECT)가 그대로 걸린다. 테이블 변경 없음.
-- =====================================================================

create or replace function public.post_automation_stats(p_ids uuid[])
returns table (
  automation_id uuid,
  total         int,
  target        int,
  dm_sent       int,
  reply_sent    int,
  unknown       int,
  failed        int,
  skipped       int
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    e.automation_id,
    count(*)::int,
    count(*) filter (where e.skip_reason is null)::int,
    count(*) filter (where e.dm_status = 'SENT')::int,
    count(*) filter (where e.reply_status = 'SENT')::int,
    count(*) filter (where e.dm_status = 'UNKNOWN')::int,
    count(*) filter (where e.dm_status = 'FAILED' or e.reply_status = 'FAILED' or e.step2_status = 'FAILED')::int,
    count(*) filter (where e.skip_reason is not null or e.dm_status = 'SKIPPED')::int
  from public.post_automation_events e
  where e.automation_id = any(p_ids)
  group by e.automation_id
$$;

revoke all on function public.post_automation_stats(uuid[]) from public, anon;
grant execute on function public.post_automation_stats(uuid[]) to authenticated, service_role;
