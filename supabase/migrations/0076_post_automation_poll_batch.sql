-- =====================================================================
-- 0076 — 게시물 댓글 · DM 자동화: 정기 댓글 확인을 5분마다 모아서 실행 (2026-12-23)
--
-- 빈틈: 게시물마다 확인 시각이 흩어져 있어 점검(/api/cron/post-automations)이 거의 1~2분마다 호출됐다.
--       Vercel 함수 CPU 사용량에서 가장 큰 몫이었다(월 110분쯤).
--
-- 바꾸는 것: post-automations-sweep의 "정기 댓글 확인" 조건 하나. 5분 단위(분 % 5 = 0)에 4분 넘게 안 본 게시물이 있으면,
--   그 밖의 분에는 6분 넘게 밀린 게시물이 있으면 부른다. 앱 코드(route.ts의 TICK_STALE_MS · OVERDUE_MS)와 같이 바꾼다.
--   DM 재시도 · 첫 댓글 · "이미 달린 댓글에도" · 발행 상태 · 재입고 조건과 주기(1분)는 0075 그대로다.
--
-- 적용: 앱 배포(한 번에 20개만 확인하던 상한을 늘림) 뒤에 npx supabase db push.
-- =====================================================================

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
         -- 정기 댓글 확인 (0076) — 5분 단위 회차에 모아서. 그 밖의 회차는 6분 넘게 밀린 것만
         or (a.platform_post_id is not null and (
              a.last_polled_at is null
              or a.last_polled_at < now() - interval '6 minutes'
              or (extract(minute from now())::int % 5 = 0 and a.last_polled_at < now() - interval '4 minutes')
         ))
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
  )
  -- 일시 품절로 멈춘 자동화의 상품을 몰에 다시 물을 때 (0075)
  or exists (
    select 1 from public.post_automations a
      join public.products p on p.id = a.product_id
      left join public.moa_product_status s
        on s.shop_code = p.shop_code and s.shop_product_id = p.shop_product_id
     where a.deleted_at is null
       and a.status = 'PAUSED'
       and a.paused_reason = 'SOLDOUT'
       and (a.ends_at is null or a.ends_at > now())
       and p.stock_status = 'temporarily_out'
       and p.shop_code in ('cuma', 'cm', 'ru')
       and p.shop_product_id is not null
       and (s.checked_at is null or s.checked_at < now() - interval '10 minutes')
       and not (coalesce(s.fail_count, 0) >= 3 and s.checked_at > now() - interval '6 hours')
  );
  $cron$
);
