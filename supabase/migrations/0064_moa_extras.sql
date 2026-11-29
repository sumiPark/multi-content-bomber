-- =====================================================================
-- 0064 — 모아링크 운영 도구 (5단계, 2026-11-28)
--
--   1. 품절 시 대체 상품    moa_blocks.alt_shop_code · alt_shop_product_id
--   2. 공통 블록            moa_blocks.shared_key — 여러 페이지에 같이 넣은 블록 묶음(고치기 · 끄기 · 지우기를 같이)
--   3. 깨진 링크 점검        moa_blocks.link_status · link_checked_at · link_error — 하루 한 번 주소를 열어 본다
--   4. 캠페인 링크 · QR      moa_campaigns(이름 붙인 ?c= 값) + moa_daily_campaign_stats(캠페인별 일별 합계)
--   5. 변경 이력 · 되돌리기  moa_history — 바꾸기 직전 페이지 · 블록 상태를 남겨 그 상태로 되돌린다(90일 보관)
--
-- 쓰기는 0063과 같이 service_role(서버 액션 · cron)만. authenticated는 같은 조직 SELECT만.
-- 적용: npx supabase db push. 기존 데이터는 바뀌지 않는다(새 컬럼은 모두 null 허용).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1~3. moa_blocks 새 컬럼
-- ---------------------------------------------------------------------
alter table public.moa_blocks
  add column if not exists alt_shop_code       text references public.shops (code),
  add column if not exists alt_shop_product_id bigint,
  add column if not exists shared_key          uuid,
  -- ok · broken (null = 아직 안 봄 / 점검 대상 아님)
  add column if not exists link_status         text check (link_status in ('ok', 'broken')),
  add column if not exists link_checked_at     timestamptz,
  add column if not exists link_error          text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'moa_blocks_alt_pair_check') then
    alter table public.moa_blocks
      add constraint moa_blocks_alt_pair_check check ((alt_shop_code is null) = (alt_shop_product_id is null));
  end if;
end $$;

create index if not exists moa_blocks_shared_idx
  on public.moa_blocks (shared_key) where shared_key is not null and deleted_at is null;
create index if not exists moa_blocks_alt_product_idx
  on public.moa_blocks (alt_shop_code, alt_shop_product_id) where deleted_at is null and alt_shop_code is not null;
create index if not exists moa_blocks_link_check_idx
  on public.moa_blocks (link_checked_at nulls first) where deleted_at is null and kind in ('LINK', 'BANNER', 'SOCIAL');

-- ---------------------------------------------------------------------
-- 4. 캠페인 링크
-- ---------------------------------------------------------------------
create table if not exists public.moa_campaigns (
  id              uuid primary key default gen_random_uuid(),
  page_id         uuid not null references public.moa_pages (id) on delete cascade,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  -- 주소 끝 ?c= 값 (lib/moa/track.ts cleanCampaign과 같은 글자만)
  code            text not null check (code ~ '^[a-zA-Z0-9._-]{1,40}$'),
  name            text not null default '',
  created_by      uuid references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  unique (page_id, code)
);

create table if not exists public.moa_daily_campaign_stats (
  day          date not null,
  page_id      uuid not null references public.moa_pages (id) on delete cascade,
  campaign     text not null,
  views        int not null default 0,
  visits       int not null default 0,
  clicks       int not null default 0,
  click_visits int not null default 0,
  primary key (day, page_id, campaign)
);

-- 하루치 합계 다시 계산 — 0063 내용 + 캠페인별 합계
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
  insert into public.moa_daily_block_stats (day, page_id, block_id, impressions, clicks, click_visits)
  select p_day, e.page_id, e.block_id,
         count(distinct coalesce(e.session_id, 'v:' || e.visitor_hash)) filter (where e.kind = 'IMPRESSION'),
         count(*) filter (where e.kind = 'CLICK'),
         count(distinct coalesce(e.session_id, 'v:' || e.visitor_hash)) filter (where e.kind = 'CLICK')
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
-- 5. 변경 이력 — snapshot = 바꾸기 직전 상태 { page: {...}, blocks: [...] }
-- ---------------------------------------------------------------------
create table if not exists public.moa_history (
  id              bigint generated always as identity primary key,
  page_id         uuid not null references public.moa_pages (id) on delete cascade,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  actor           uuid references auth.users (id) on delete set null,
  action          text not null,
  summary         text not null default '',
  snapshot        jsonb not null,
  created_at      timestamptz not null default now()
);
create index if not exists moa_history_page_idx on public.moa_history (page_id, created_at desc);

-- ---------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------
alter table public.moa_campaigns            enable row level security;
alter table public.moa_daily_campaign_stats enable row level security;
alter table public.moa_history              enable row level security;

drop policy if exists "moa_campaigns_select_org" on public.moa_campaigns;
create policy "moa_campaigns_select_org" on public.moa_campaigns
  for select to authenticated using (organization_id = public.current_org_id());

drop policy if exists "moa_daily_campaign_stats_select_org" on public.moa_daily_campaign_stats;
create policy "moa_daily_campaign_stats_select_org" on public.moa_daily_campaign_stats
  for select to authenticated using (
    exists (select 1 from public.moa_pages p where p.id = page_id and p.organization_id = public.current_org_id())
  );

drop policy if exists "moa_history_select_org" on public.moa_history;
create policy "moa_history_select_org" on public.moa_history
  for select to authenticated using (organization_id = public.current_org_id());

-- ---------------------------------------------------------------------
-- pg_cron — 매일 정리에 변경 이력 90일 지난 것 삭제를 더한다.
--   moa-stock(3분)은 그대로 두고, 앱이 같은 회차에 깨진 링크 점검도 조금씩 한다.
--   링크 블록만 있고 상품이 없는 페이지도 점검되게 호출 조건에 링크 블록을 더한다.
-- ---------------------------------------------------------------------
do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname in ('moa-stock', 'moa-purge');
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
  );
  $cron$
);

select cron.schedule(
  'moa-purge',
  '20 19 * * *',
  $cron$
  delete from public.moa_events where created_at < now() - interval '90 days';
  delete from public.moa_history where created_at < now() - interval '90 days';
  $cron$
);
