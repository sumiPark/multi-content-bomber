-- =====================================================================
-- 0075 — 게시물 댓글 · DM 자동화: 일시 품절로 멈춘 자동화가 있으면 점검을 깨운다 (2026-12-04)
--
-- 빈틈: 품절로 멈춘 자동화의 상품은 점검(/api/cron/post-automations)이 몰에 다시 묻는데(lib/post-automations/stock-check.ts
--       recheckSoldOutPaused), 0071의 깨우는 조건에는 "저장된 판매 상태가 이미 판매 중"인 경우만 있다. 저장된 판매 상태는
--       매일 상품 수집이 맞추므로, 다른 할 일(진행 중 자동화의 5분 점검 등)이 없으면 재입고를 하루 가까이 늦게 알아챘다.
--
-- 바꾸는 것: post-automations-sweep의 조건에 하나만 더한다. 나머지 조건 · 주기(1분) · 호출 내용은 0071 그대로다.
--   더하는 조건 — 끝나지 않은 "멈춤 · 품절" 자동화의 상품이 일시 품절(stock_status = 'temporarily_out')이고,
--   그 상품을 마지막으로 몰에 물은 지 10분이 지났으면 앱을 부른다 → 상품마다 약 10분에 한 번 확인.
--     · 판매 종료(discontinued) · 판매 안 함(unavailable)은 넣지 않는다(10분마다 계속 묻지 않게) — 매일 수집이 맞춘다
--     · 앱의 기준과 같다: 10분 안에 물은 상품은 다시 묻지 않고, 3번 연속 실패한 상품은 6시간 쉰다
--       (시계 기준 "10분마다"로 깨우면 앱의 10분 기준과 몇 초 차이로 엇갈려 20분에 한 번이 될 수 있어 마지막 확인 시각으로 본다)
--     · 몰 상품(cuma · cm · ru, 몰 상품 번호 있음)만 — 앱도 몰 상품만 묻는다(lib/moa/stock.ts isShopCode)
--
-- 영향 없음: 앱 코드 · 상품 수집(products.yml) · 다른 예약 실행(예약 발행 · 시리즈 댓글 · 모아링크 점검 등)은 그대로다.
--   깨운 회차의 앱 처리도 그대로다(한 번에 최대 20개, 오래전에 확인한 것부터, 발송 장부는 한 번에 한 실행).
--
-- 적용: npx supabase db push. 앱 배포는 필요 없다.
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
