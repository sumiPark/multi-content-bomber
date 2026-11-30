-- =====================================================================
-- 0065 — 모아링크 콘텐츠 연동 + 재입고되면 다시 켜기 (2026-11-29)
--
--   1. moa_content_links — 콘텐츠 생성 마지막 단계에서 고른 "이 콘텐츠의 상품을 이 계정 모아링크에 올리기" 예약.
--      공개 시점(reveal): POSTED 게시되면(기본) · NOW 지금 바로 · AT 정한 시각(그때까지 게시가 안 끝났으면 게시된 뒤).
--      공개되면 그 페이지 "최근 소개한 상품" 구역에 카드를 만들거나(있으면 다시 켜고 맨 위로) DONE으로 바꾼다.
--      게시 작업이 취소 · 삭제되면 CANCELLED. 발행 · 계정 연결 · 댓글 자동화 데이터는 바꾸지 않는다.
--   2. moa_blocks.reenable_on_restock — 판매 중이 아닌 상품 카드를 관리자가 끌 때 "재입고되면 다시 켜기"를 고르면
--      판매 상태 점검이 판매 중을 확인하는 순간 카드를 다시 켠다.
--
-- 쓰기는 0063 · 0064와 같이 service_role(서버 액션 · cron · 발행 워커)만. authenticated는 같은 조직 SELECT만.
-- =====================================================================

alter table public.moa_blocks
  add column if not exists reenable_on_restock boolean not null default false;

create table if not exists public.moa_content_links (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations (id) on delete cascade,
  content_id        uuid not null references public.contents (id) on delete cascade,
  social_account_id uuid not null references public.social_accounts (id) on delete cascade,
  page_id           uuid not null references public.moa_pages (id) on delete cascade,
  shop_code         text not null references public.shops (code),
  shop_product_id   bigint not null,
  -- 카드의 한 줄 소개(비우면 기존 카드 소개를 그대로 둠)
  intro             text not null default '',
  -- 마법사에서 정한 순서(0이 맨 위)
  sort              int not null default 0,
  reveal            text not null default 'POSTED' check (reveal in ('POSTED', 'NOW', 'AT')),
  reveal_at         timestamptz,
  status            text not null default 'PENDING' check (status in ('PENDING', 'DONE', 'CANCELLED')),
  -- 이 계정 게시가 성공한 시각(발행 워커 · 점검이 채움)
  posted_at         timestamptz,
  block_id          uuid references public.moa_blocks (id) on delete set null,
  done_at           timestamptz,
  attempts          int not null default 0,
  last_error        text,
  created_by        uuid references auth.users (id) on delete set null,
  created_at        timestamptz not null default now(),
  check (reveal <> 'AT' or reveal_at is not null),
  unique (content_id, page_id, shop_code, shop_product_id)
);

create index if not exists moa_content_links_pending_idx
  on public.moa_content_links (content_id, social_account_id) where status = 'PENDING';
create index if not exists moa_content_links_page_idx
  on public.moa_content_links (page_id, created_at desc);

alter table public.moa_content_links enable row level security;

drop policy if exists "moa_content_links_select_org" on public.moa_content_links;
create policy "moa_content_links_select_org" on public.moa_content_links
  for select to authenticated using (organization_id = public.current_org_id());

-- ---------------------------------------------------------------------
-- pg_cron moa-stock — 공개 대기 카드가 있을 때도 부른다(정한 시각 공개 · 놓친 공개 다시 시도 · 취소 정리)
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
  or exists (select 1 from public.moa_content_links l where l.status = 'PENDING');
  $cron$
);
