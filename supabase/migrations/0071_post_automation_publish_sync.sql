-- =====================================================================
-- 0071 — 게시물 댓글 · DM 자동화(0062): 발행 상태 맞추기 · 점검 실패 기록 · 멈춘 발송 회수 (2026-12-01)
--
-- 흐름 점검에서 찾은 빈틈:
--   1. 발행이 실패한 뒤 배포 관리에서 다시 시도해 게시돼도, 자동화는 "멈춤 · 발행 실패"로 남아 시작하지 않았다
--   2. 예약 발행을 취소하거나 목록에서 숨기면(숨긴 예약은 워커가 올리지 않는다) 자동화가 "발행 기다림"에 계속 남았다
--   3. 게시는 됐는데 시작 처리만 실패하면 "발행 기다림"에 계속 남았다
--   4. DM · 답글을 보내는 도중 실행이 끊기면 "보내는 중"으로 계속 남았다
--   5. 품절로 멈춘 뒤 다시 입고돼도 자동으로 켜지지 않았다
--   6. 5분 점검이 댓글을 못 읽어도(게시물 삭제 · 토큰 오류) 화면에는 "진행 중"으로만 보였다
--
--   paused_reason       PUBLISH_CANCELLED(발행 취소 · 숨김) · POST_UNKNOWN(틱톡이 게시물 번호를 주지 않음) 추가
--   last_poll_error*    5분 점검 실패 내용 · 처음 실패한 시각(성공하면 비운다)
--   post_automation_publish_targets()  발행 상태와 어긋난 자동화 — cron 앱 호출 조건과 앱 처리가 같은 기준을 쓴다
--   post-automations-sweep            위 2~5가 있을 때도 앱을 부르도록 조건을 넓힌다
--
-- 적용: npx supabase db push. 앱 배포 전에 적용해도 된다 — 새 조건으로 앱을 불러도 옛 앱은 할 일만 하고 끝난다.
-- =====================================================================

-- 1. 멈춘 이유 추가
alter table public.post_automations drop constraint if exists post_automations_paused_reason_check;
alter table public.post_automations
  add constraint post_automations_paused_reason_check
  check (paused_reason in ('MANUAL', 'SOLDOUT', 'ACCOUNT', 'PUBLISH_FAILED', 'PUBLISH_CANCELLED', 'POST_UNKNOWN'));

-- 2. 5분 점검 실패 기록
alter table public.post_automations
  add column if not exists last_poll_error    text,
  add column if not exists last_poll_error_at timestamptz;

-- 3. 사이드바 알림 · 멈춘 발송 회수용 인덱스
create index if not exists post_automation_events_unknown_idx
  on public.post_automation_events (organization_id) where dm_status = 'UNKNOWN';
create index if not exists post_automation_events_sending_idx
  on public.post_automation_events (updated_at) where dm_status = 'SENDING' or reply_status = 'SENDING';

-- 4. 발행 상태와 어긋난 자동화
--   발행 기다림인데: 발행 작업이 없음 · 실패 · 취소 · 숨김(게시 전) · 게시 끝(2분 지나도 시작 안 됨 — 워커가 시작하는 중일 수 있어 2분 기다린다)
--   발행 실패 · 취소로 멈췄는데: 다시 시도해 대기 · 처리 중이거나 게시됨
create or replace function public.post_automation_publish_targets(p_limit int default 50)
returns table (
  automation_id     uuid,
  automation_status text,
  paused_reason     text,
  platform          text,
  config            jsonb,
  job_status        text,
  job_deleted       boolean,
  platform_post_id  text,
  platform_post_url text
)
language sql
stable
security definer
set search_path = public
as $$
  select a.id, a.status, a.paused_reason, a.platform, a.config,
         j.status, j.deleted_at is not null, j.platform_post_id, j.platform_post_url
    from public.post_automations a
    left join public.publish_jobs j on j.id = a.publish_job_id
   where a.deleted_at is null
     and (
       (a.status = 'WAITING' and (
          j.id is null
          or j.status in ('FAILED', 'CANCELLED')
          or (j.status = 'SUCCESS' and coalesce(j.completed_at, j.updated_at) < now() - interval '2 minutes')
          or (j.deleted_at is not null and j.status <> 'SUCCESS')
       ))
       or (a.status = 'PAUSED' and a.paused_reason in ('PUBLISH_FAILED', 'PUBLISH_CANCELLED') and j.id is not null and (
          j.status = 'SUCCESS'
          or (j.deleted_at is null and j.status in ('PENDING', 'RETRYING', 'PROCESSING'))
       ))
     )
   order by a.created_at
   limit p_limit
$$;
revoke all on function public.post_automation_publish_targets(int) from public, anon, authenticated;
grant execute on function public.post_automation_publish_targets(int) to service_role;

-- 5. cron — 0062의 조건에 위 빈틈들을 더한다 (할 일이 있을 때만 앱을 부른다)
select cron.unschedule(jobname) from cron.job where jobname = 'post-automations-sweep';

select cron.schedule(
  'post-automations-sweep',
  '* * * * *',
  $cron$
  select net.http_post(
    url := 'https://mcb.cuma.co.kr/api/cron/post-automations',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (
        select decrypted_secret from vault.decrypted_secrets where name = 'episode_replies_cron_secret'
      )
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  )
  where exists (
    select 1 from public.post_automation_events e
     where (e.dm_status = 'PENDING' or e.reply_status = 'PENDING')
       and (e.next_attempt_at is null or e.next_attempt_at <= now())
  )
  or exists (
    select 1 from public.post_automations a
     where a.deleted_at is null
       and a.status = 'ACTIVE'
       and (
         a.first_comment_status = 'PENDING'
         or (a.backfill_done_at is null and (a.config #>> '{period,backfill}') = 'true')
         or a.last_polled_at is null
         or a.last_polled_at < now() - interval '5 minutes'
       )
  )
  -- 보내는 도중 끊긴 발송
  or exists (
    select 1 from public.post_automation_events e
     where (e.dm_status = 'SENDING' or e.reply_status = 'SENDING')
       and e.updated_at < now() - interval '5 minutes'
  )
  -- 발행 상태와 어긋난 자동화
  or exists (select 1 from public.post_automation_publish_targets(1))
  -- 품절로 멈췄는데 다시 입고됨
  or exists (
    select 1 from public.post_automations a
      join public.products p on p.id = a.product_id
     where a.deleted_at is null
       and a.status = 'PAUSED'
       and a.paused_reason = 'SOLDOUT'
       and p.stock_status = 'available'
       and (a.ends_at is null or a.ends_at > now())
  );
  $cron$
);
