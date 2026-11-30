-- 0066 모아링크 — 블록 그룹 · 동영상 · 구분선 블록 · 한줄공지
--
-- 그룹: 편집 화면에서 여러 블록을 묶어 한 번에 켜고 끄고 공개 기간을 정한다. 그룹 자체를 블록 한 종류(GROUP)로 두고
--   안에 든 블록은 group_id로 그룹을 가리킨다. 그룹이 꺼졌거나 공개 기간 밖이면 안의 블록이 모두 숨는다
--   (안의 블록 각자의 켜기 값은 그대로 남는다). 방문자 화면은 블록이 그대로 보이고, 그룹 제목은 고르면 보인다(data.showTitle).
--   지우기는 표시만 하므로(deleted_at) 참조는 늘 살아 있다 — 변경 이력 되돌리기도 그대로 된다.
-- 동영상(VIDEO): 유튜브 · 쇼츠 주소(url). 구분선(DIVIDER): 선 모양은 data.line.
-- 스티커(NEW · SALE 등)는 블록 data.stickers라 스키마 변경 없음.
-- 한줄공지: 페이지 맨 위에 흐르는 공지. 문구를 비우면 꺼진다.

alter table public.moa_blocks drop constraint if exists moa_blocks_kind_check;
alter table public.moa_blocks add constraint moa_blocks_kind_check
  check (kind in ('PRODUCT', 'LINK', 'BANNER', 'HEADING', 'SOCIAL', 'AUTO_SECTION', 'GROUP', 'VIDEO', 'DIVIDER'));

alter table public.moa_blocks
  add column if not exists group_id uuid references public.moa_blocks (id) on delete set null;

-- 그룹 안에는 그룹 · 최근 소개한 상품 구역 · 그 구역의 카드를 넣지 않는다
alter table public.moa_blocks drop constraint if exists moa_blocks_group_member_check;
alter table public.moa_blocks add constraint moa_blocks_group_member_check
  check (group_id is null or (kind not in ('GROUP', 'AUTO_SECTION') and not in_auto_section and group_id <> id));

create index if not exists moa_blocks_group_idx
  on public.moa_blocks (group_id, position) where group_id is not null and deleted_at is null;

alter table public.moa_pages
  add column if not exists notice_text text not null default '',
  add column if not exists notice_url text;

alter table public.moa_pages drop constraint if exists moa_pages_notice_check;
alter table public.moa_pages add constraint moa_pages_notice_check
  check (char_length(notice_text) <= 100 and (notice_url is null or char_length(notice_url) <= 500));
