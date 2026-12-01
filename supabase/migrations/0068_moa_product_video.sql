-- =====================================================================
-- 0068 — 모아링크 상품 카드 영상 링크 (2026-11-30)
--
--   상품 카드에 그 상품을 소개한 영상(유튜브 · 인스타 · 틱톡) 링크를 붙인다. 링크는 블록 data.videoUrl이라 블록 스키마는 그대로.
--   1. 영상 클릭을 따로 집계 — moa_events.target('' 카드 · 'video' 영상 줄), moa_daily_block_stats.video_clicks.
--      페이지 · 블록 클릭(clicks)은 지금처럼 둘을 합친 수다.
--   2. 콘텐츠 연동(0065) 카드에 게시 주소 자동 채우기 — moa_content_links.video_checked_at.
--      게시가 끝난 카드를 한 번 확인하면 시각을 남긴다(채웠든 사람이 넣은 링크라 그대로 뒀든).
--      "지금 바로" 공개처럼 게시보다 먼저 공개된 카드는 3분 점검이 게시 완료를 기다렸다가 채운다(30일까지).
--
-- 덧붙이기만 한다. 발행 · 계정 연결 · 댓글 자동화 데이터는 바꾸지 않는다.
-- =====================================================================

alter table public.moa_events
  add column if not exists target text not null default '';
alter table public.moa_events drop constraint if exists moa_events_target_check;
alter table public.moa_events add constraint moa_events_target_check check (target in ('', 'video'));

alter table public.moa_daily_block_stats
  add column if not exists video_clicks int not null default 0;  -- 그중 영상 줄을 누른 횟수

alter table public.moa_content_links
  add column if not exists video_checked_at timestamptz;

-- 이미 공개된 옛 카드 중 오래된 것은 확인한 것으로 둔다(최근 30일 것만 3분 점검이 채운다)
update public.moa_content_links
   set video_checked_at = now()
 where status <> 'PENDING' and video_checked_at is null and created_at < now() - interval '30 days';

create index if not exists moa_content_links_video_idx
  on public.moa_content_links (created_at) where status = 'DONE' and video_checked_at is null;

-- ---------------------------------------------------------------------
-- 기록 넣기 — 0063 내용 + target
-- ---------------------------------------------------------------------
create or replace function public.moa_record_events(p_rows jsonb)
returns int
language plpgsql
set search_path = public
as $$
declare
  v_count int;
begin
  insert into public.moa_events (page_id, block_id, kind, session_id, visitor_hash, source, campaign, target)
  select (r->>'page_id')::uuid,
         nullif(r->>'block_id', '')::uuid,
         r->>'kind',
         nullif(r->>'session_id', ''),
         nullif(r->>'visitor_hash', ''),
         coalesce(nullif(r->>'source', ''), 'other'),
         coalesce(r->>'campaign', ''),
         case when r->>'target' = 'video' then 'video' else '' end
    from jsonb_array_elements(p_rows) r
  on conflict do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.moa_record_events(jsonb) from public, anon, authenticated;
grant execute on function public.moa_record_events(jsonb) to service_role;

-- ---------------------------------------------------------------------
-- 하루치 합계 다시 계산 — 0064 내용 + 블록 영상 클릭
-- ---------------------------------------------------------------------
create or replace function public.moa_rollup_day(p_day date)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_from timestamptz := (p_day::timestamp at time zone 'Asia/Seoul');
  v_to   timestamptz := ((p_day + 1)::timestamp at time zone 'Asia/Seoul');
begin
  delete from public.moa_daily_page_stats where day = p_day;
  insert into public.moa_daily_page_stats (day, page_id, source, views, visits, visitors, clicks, click_visits)
  select p_day, e.page_id, e.source,
         count(*) filter (where e.kind = 'VIEW'),
         count(distinct coalesce(e.session_id, 'v:' || e.visitor_hash)) filter (where e.kind = 'VIEW'),
         count(distinct e.visitor_hash) filter (where e.kind = 'VIEW'),
         count(*) filter (where e.kind = 'CLICK'),
         count(distinct coalesce(e.session_id, 'v:' || e.visitor_hash)) filter (where e.kind = 'CLICK')
    from public.moa_events e
   where e.created_at >= v_from and e.created_at < v_to
   group by e.page_id, e.source;

  delete from public.moa_daily_block_stats where day = p_day;
  insert into public.moa_daily_block_stats (day, page_id, block_id, impressions, clicks, click_visits, video_clicks)
  select p_day, e.page_id, e.block_id,
         count(distinct coalesce(e.session_id, 'v:' || e.visitor_hash)) filter (where e.kind = 'IMPRESSION'),
         count(*) filter (where e.kind = 'CLICK'),
         count(distinct coalesce(e.session_id, 'v:' || e.visitor_hash)) filter (where e.kind = 'CLICK'),
         count(*) filter (where e.kind = 'CLICK' and e.target = 'video')
    from public.moa_events e
   where e.created_at >= v_from and e.created_at < v_to
     and e.block_id is not null
   group by e.page_id, e.block_id;

  delete from public.moa_daily_campaign_stats where day = p_day;
  insert into public.moa_daily_campaign_stats (day, page_id, campaign, views, visits, clicks, click_visits)
  select p_day, e.page_id, e.campaign,
         count(*) filter (where e.kind = 'VIEW'),
         count(distinct coalesce(e.session_id, 'v:' || e.visitor_hash)) filter (where e.kind = 'VIEW'),
         count(*) filter (where e.kind = 'CLICK'),
         count(distinct coalesce(e.session_id, 'v:' || e.visitor_hash)) filter (where e.kind = 'CLICK')
    from public.moa_events e
   where e.created_at >= v_from and e.created_at < v_to
     and e.campaign <> ''
   group by e.page_id, e.campaign;
end;
$$;

revoke all on function public.moa_rollup_day(date) from public, anon, authenticated;
grant execute on function public.moa_rollup_day(date) to service_role;

-- ---------------------------------------------------------------------
-- pg_cron moa-stock — 0065 조건 + 영상 링크를 기다리는 카드가 있을 때
-- ---------------------------------------------------------------------
do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'moa-stock';
end $$;

select cron.schedule(
  'moa-stock',
  '*/3 * * * *',
  $cron$
  select net.http_post(
    url := 'https://mcb.cuma.co.kr/api/cron/moa-stock',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (
        select decrypted_secret
          from vault.decrypted_secrets
         where name = 'episode_replies_cron_secret'
      )
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  )
  where exists (
    select 1
      from public.moa_blocks b
     where b.deleted_at is null
       and (
         b.shop_code is not null
         or b.alt_shop_code is not null
         or (b.kind in ('LINK', 'BANNER', 'SOCIAL')
             and (b.link_checked_at is null or b.link_checked_at < now() - interval '1 day'))
       )
  )
  or exists (select 1 from public.moa_content_links l where l.status = 'PENDING')
  or exists (
    select 1 from public.moa_content_links l
     where l.status = 'DONE' and l.video_checked_at is null and l.created_at > now() - interval '30 days'
  );
  $cron$
);
