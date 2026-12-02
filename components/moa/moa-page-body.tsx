"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { Search, X } from "lucide-react";
import { sectionDomId, type SectionNavItem } from "@/lib/moa/types";

// 모아링크 공개 페이지 본문 배치 · 번호 검색 · 그룹 선택란 (2026-12-02 시안 13번 B안).
//   휴대폰(칸 폭 1024px 미만): 프로필 → 검색창 → 그룹 선택란(내려가면 위에 붙음) → 목록. 지금 리스트 모양 그대로.
//   웹(칸 폭 1024px 이상): 왼쪽 고정 칸(프로필 · 검색 · 그룹 목록) + 오른쪽 목록(640px, 한 줄씩).
// 폭은 화면이 아니라 페이지가 놓인 칸 기준(@container) — 편집 화면 미리보기 틀(390px)에서는 늘 휴대폰 모양이다.
// 카드 · 목록 모양은 페이지 본문(MoaPageView)이 미리 그려 넘긴다 — 목록과 같은 카드 · 같은 클릭 기록 주소.
// 검색: 숫자(앞의 # 허용)는 번호가 같은 상품, 글자는 이름에 들어간 상품. 검색하는 동안은 그룹 선택란 · 목록을 숨기고 결과만 보인다.

export interface NumberSearchItem {
  no: number;
  name: string;
  node: ReactNode;
}

export function MoaPageBody({
  header,
  items,
  nav,
  children,
}: {
  header: ReactNode;
  items: NumberSearchItem[];
  /** 비어 있으면 그룹 선택란을 그리지 않는다(보일지는 MoaPageView가 정한다) */
  nav: SectionNavItem[];
  children: ReactNode;
}) {
  const [q, setQ] = useState("");
  const inputId = useId();
  const query = q.trim();
  const digits = /^#?\s*(\d{1,6})$/.exec(query);
  const results = !query
    ? []
    : digits
      ? items.filter((i) => i.no === Number(digits[1]))
      : items.filter((i) => i.name.toLowerCase().includes(query.toLowerCase()));

  const listRef = useRef<HTMLDivElement>(null);
  const chipsRef = useRef<HTMLDivElement>(null);
  const showNav = nav.length > 0 && !query;
  const { active, go } = useSections(nav, listRef, chipsRef, showNav);

  // 검색을 시작하면 목록이 결과만큼 짧아진다 — 아래로 내린 채 검색하면(웹은 검색창이 늘 보인다) 결과가 화면 위로 지나가
  // 빈 화면이 되므로, 결과 맨 위가 보이게 올린다.
  const searching = query.length > 0;
  useEffect(() => {
    if (!searching) return;
    const el = listRef.current;
    if (!el) return;
    const parent = scrollParentOf(el);
    const top = parent ? parent.getBoundingClientRect().top : 0;
    const delta = el.getBoundingClientRect().top - (top + 24);
    if (delta < 0) (parent ?? window).scrollBy({ top: delta });
  }, [searching]);

  const pick = (id: string) => {
    if (query) setQ("");
    go(id);
  };

  return (
    <>
      <div className="flex flex-col gap-3 @5xl:sticky @5xl:top-8 @5xl:self-start">
        {header}
        {items.length > 0 && (
          <div>
            <label htmlFor={inputId} className="sr-only">
              상품 번호나 이름으로 찾기
            </label>
            <div className="flex h-11 items-center gap-2 rounded-[var(--moa-btn-r)] border border-[var(--moa-line)] bg-[var(--moa-card)] px-3.5">
              <Search className="size-4 shrink-0 text-[var(--moa-muted)]" aria-hidden />
              <input
                id={inputId}
                type="search"
                enterKeyHint="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="상품 번호나 이름으로 찾기"
                className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-[var(--moa-muted)] [&::-webkit-search-cancel-button]:hidden"
              />
              {q && (
                <button type="button" onClick={() => setQ("")} aria-label="검색어 지우기" className="grid size-7 place-items-center rounded-full text-[var(--moa-muted)]">
                  <X className="size-4" aria-hidden />
                </button>
              )}
            </div>
          </div>
        )}
        {/* 웹 — 왼쪽 칸 그룹 목록 */}
        {showNav && (
          <nav aria-label="상품 구역" className="hidden flex-col gap-0.5 @5xl:flex">
            {nav.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => pick(n.id)}
                aria-current={active === n.id ? "true" : undefined}
                className={`relative flex items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left text-base font-semibold transition-colors ${
                  active === n.id
                    ? "bg-[var(--moa-card)] shadow-[0_1px_3px_rgb(0_0_0/.06)] before:absolute before:inset-y-2.5 before:left-0 before:w-[3px] before:rounded-full before:bg-[var(--moa-accent)]"
                    : "hover:bg-[color-mix(in_srgb,var(--moa-card)_60%,transparent)]"
                }`}
              >
                <span className="min-w-0 truncate">{n.title}</span>
                {n.count > 0 && <span className="shrink-0 text-xs font-semibold text-[var(--moa-muted)] tabular-nums">{n.count}</span>}
              </button>
            ))}
          </nav>
        )}
      </div>

      <div ref={listRef} className="flex min-w-0 flex-col gap-3">
        {/* 휴대폰 — 검색창 아래 그룹 선택란. 내려가면 화면 위에 붙는다. */}
        {showNav && (
          <div
            ref={chipsRef}
            className="sticky top-0 z-10 -mx-4 bg-[color-mix(in_srgb,var(--moa-bg)_90%,transparent)] backdrop-blur-sm @5xl:hidden"
          >
            <nav aria-label="상품 구역" className="flex gap-1.5 overflow-x-auto px-4 py-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {nav.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  data-sec={n.id}
                  onClick={() => pick(n.id)}
                  aria-current={active === n.id ? "true" : undefined}
                  className={`h-9 shrink-0 rounded-full border px-3.5 text-sm font-semibold whitespace-nowrap transition-colors ${
                    active === n.id
                      ? "border-[var(--moa-accent)] bg-[var(--moa-accent)] text-[var(--moa-on-accent)]"
                      : "border-[var(--moa-line)] bg-[var(--moa-card)]"
                  }`}
                >
                  {n.title}
                </button>
              ))}
            </nav>
          </div>
        )}
        {query ? (
          <div aria-live="polite" className="flex flex-col gap-2.5">
            {results.length > 0 ? (
              results.map((r) => <div key={r.no}>{r.node}</div>)
            ) : (
              <p className="rounded-[var(--moa-card-r)] border border-[var(--moa-line)] bg-[var(--moa-card)] px-4 py-5 text-center text-sm text-[var(--moa-muted)]">
                {digits ? `#${Number(digits[1])} 상품을 찾지 못했어요. 번호를 다시 확인해 주세요.` : "찾는 상품이 없어요."}
              </p>
            )}
          </div>
        ) : (
          children
        )}
      </div>
    </>
  );
}

/** 공개 페이지는 창 전체가, 편집 미리보기는 틀이 스크롤된다 — 가장 가까운 스크롤 칸을 찾는다. */
function scrollParentOf(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === "auto" || oy === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

/** 휴대폰 그룹 선택란이 지금 보이는지(웹에서는 숨김) */
function visible(el: HTMLElement | null): el is HTMLElement {
  return Boolean(el && el.offsetParent !== null && el.getClientRects().length > 0);
}

/** 그룹 선택란 — 누르면 그 구역으로 스크롤, 스크롤하면 지금 보고 있는 구역을 표시한다. */
function useSections(
  nav: SectionNavItem[],
  listRef: RefObject<HTMLDivElement | null>,
  chipsRef: RefObject<HTMLDivElement | null>,
  enabled: boolean,
) {
  const [active, setActive] = useState<string | null>(nav[0]?.id ?? null);
  const ids = nav.map((n) => n.id).join(",");

  // 구역 맨 위가 닿을 기준선 — 휴대폰은 붙어 있는 선택란 바로 아래, 웹은 스크롤 칸 위에서 조금 아래
  const baseline = useCallback(() => {
    const parent = scrollParentOf(listRef.current);
    const top = parent ? parent.getBoundingClientRect().top : 0;
    const chips = chipsRef.current;
    return visible(chips) ? Math.max(top, 0) + chips.offsetHeight + 8 : top + 32;
  }, [listRef, chipsRef]);

  useEffect(() => {
    if (!enabled || !ids) return;
    const list = ids.split(",");
    const parent = scrollParentOf(listRef.current);
    const target: HTMLElement | Window = parent ?? window;
    let frame = 0;
    const update = () => {
      frame = 0;
      const line = baseline();
      let cur = list[0];
      for (const id of list) {
        const el = document.getElementById(sectionDomId(id));
        if (el && el.getBoundingClientRect().top <= line + 12) cur = id;
      }
      // 맨 아래까지 내렸으면 마지막 구역(짧은 마지막 구역이 기준선에 못 닿는 경우)
      const atEnd = parent
        ? parent.scrollTop + parent.clientHeight >= parent.scrollHeight - 4
        : window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4;
      if (atEnd && (parent ? parent.scrollTop : window.scrollY) > 0) cur = list[list.length - 1];
      setActive(cur);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    onScroll();
    target.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      target.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [enabled, ids, baseline, listRef]);

  // 표시된 칸이 선택란 밖에 있으면 옆으로 밀어 보이게
  useEffect(() => {
    const row = chipsRef.current?.querySelector("nav");
    const chip = active ? row?.querySelector<HTMLElement>(`[data-sec="${CSS.escape(active)}"]`) : null;
    if (!row || !chip) return;
    const left = chip.offsetLeft - 16;
    const right = chip.offsetLeft + chip.offsetWidth + 16 - row.clientWidth;
    if (row.scrollLeft > left) row.scrollTo({ left, behavior: "smooth" });
    else if (row.scrollLeft < right) row.scrollTo({ left: right, behavior: "smooth" });
  }, [active, chipsRef]);

  const go = useCallback(
    (id: string) => {
      // 검색을 지운 직후에는 목록이 다시 그려진 뒤에 옮긴다
      requestAnimationFrame(() => {
        const el = document.getElementById(sectionDomId(id));
        if (!el) return;
        const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const parent = scrollParentOf(listRef.current);
        const delta = el.getBoundingClientRect().top - baseline();
        if (parent) parent.scrollTo({ top: parent.scrollTop + delta, behavior: smooth ? "smooth" : "auto" });
        else window.scrollTo({ top: window.scrollY + delta, behavior: smooth ? "smooth" : "auto" });
        setActive(id);
      });
    },
    [baseline, listRef],
  );

  return { active, go };
}
