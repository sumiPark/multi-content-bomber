-- 0069 모아링크 상품 번호 — 계정 페이지마다 상품에 번호(#1, #2 …)를 하나씩 준다.
--   · 같은 상품은 언제 다시 올려도 같은 번호(사용자 결정, 2026-12-01: "상품마다 번호 하나")
--   · 카드를 지워도 번호는 남긴다 — 이미 단 댓글의 "#N"이 다른 상품을 가리키지 않게(번호를 다시 쓰지 않음)
--   · 번호는 상품 카드(PRODUCT)가 페이지에 처음 생길 때 붙는다(직접 추가 · 콘텐츠 연동 · 공통 블록 모두, 트리거)
--   · 댓글 자동화 첫 댓글 · 답글의 "프로필 링크에서 #N 검색" 줄과 공개 페이지 번호 검색이 이 표를 같이 쓴다

create table if not exists public.moa_product_numbers (
  page_id          uuid not null references public.moa_pages (id) on delete cascade,
  shop_code        text not null,
  shop_product_id  bigint not null,
  no               int not null check (no > 0),
  created_at       timestamptz not null default now(),
  primary key (page_id, shop_code, shop_product_id),
  unique (page_id, no)
);

alter table public.moa_product_numbers enable row level security;

drop policy if exists "moa_product_numbers_select_org" on public.moa_product_numbers;
create policy "moa_product_numbers_select_org" on public.moa_product_numbers
  for select to authenticated using (
    exists (select 1 from public.moa_pages p where p.id = page_id and p.organization_id = public.current_org_id())
  );

-- ---------------------------------------------------------------------
-- 번호 붙이기 — 상품 카드가 생기거나 상품이 바뀌면
-- ---------------------------------------------------------------------
create or replace function public.moa_assign_product_number()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.kind <> 'PRODUCT' or new.shop_code is null or new.shop_product_id is null then
    return new;
  end if;
  if exists (
    select 1 from public.moa_product_numbers n
     where n.page_id = new.page_id and n.shop_code = new.shop_code and n.shop_product_id = new.shop_product_id
  ) then
    return new;
  end if;
  -- 같은 페이지에 동시에 카드가 생겨도 번호가 겹치지 않게 페이지 단위로 줄 세운다
  perform pg_advisory_xact_lock(hashtextextended('moa_product_numbers:' || new.page_id::text, 0));
  insert into public.moa_product_numbers (page_id, shop_code, shop_product_id, no)
  select new.page_id, new.shop_code, new.shop_product_id, coalesce(max(n.no), 0) + 1
    from public.moa_product_numbers n
   where n.page_id = new.page_id
  on conflict (page_id, shop_code, shop_product_id) do nothing;
  return new;
end;
$$;

drop trigger if exists moa_blocks_product_number on public.moa_blocks;
create trigger moa_blocks_product_number
  after insert or update of kind, shop_code, shop_product_id on public.moa_blocks
  for each row execute function public.moa_assign_product_number();

-- ---------------------------------------------------------------------
-- 이미 있는 상품 카드 — 페이지마다 처음 만든 순서대로 번호를 준다(지운 카드 포함, 상품당 하나)
-- ---------------------------------------------------------------------
insert into public.moa_product_numbers (page_id, shop_code, shop_product_id, no, created_at)
select page_id, shop_code, shop_product_id,
       row_number() over (partition by page_id order by first_at, shop_code, shop_product_id),
       first_at
  from (
    select b.page_id, b.shop_code, b.shop_product_id, min(b.created_at) as first_at
      from public.moa_blocks b
     where b.kind = 'PRODUCT' and b.shop_code is not null and b.shop_product_id is not null
     group by b.page_id, b.shop_code, b.shop_product_id
  ) s
on conflict (page_id, shop_code, shop_product_id) do nothing;
