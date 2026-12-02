"use client";

import { useId, useState, type ReactNode } from "react";
import { Search, X } from "lucide-react";

// 모아링크 공개 페이지 상품 번호 검색 (0069). 릴스 댓글의 "프로필 링크에서 #12 검색"을 보고 온 손님이 번호로 상품을 찾는다.
// 카드 모양은 페이지 본문(MoaPageView)이 미리 그려 넘긴다 — 목록과 같은 카드 · 같은 클릭 기록 주소.
// 숫자(앞의 # 허용)는 번호가 같은 상품, 글자는 이름에 들어간 상품을 찾는다.
// 검색하는 동안은 페이지 목록(children)을 숨기고 결과만 보인다 — 같은 카드가 결과와 목록에 두 번 보이지 않게.

export interface NumberSearchItem {
  no: number;
  name: string;
  node: ReactNode;
}

export function MoaNumberSearch({ items, children }: { items: NumberSearchItem[]; children?: ReactNode }) {
  const [q, setQ] = useState("");
  const inputId = useId();
  const query = q.trim();
  const digits = /^#?\s*(\d{1,6})$/.exec(query);
  const results = !query
    ? []
    : digits
      ? items.filter((i) => i.no === Number(digits[1]))
      : items.filter((i) => i.name.toLowerCase().includes(query.toLowerCase()));

  return (
    <>
    <div className="flex flex-col gap-2.5">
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
      {query && (
        <div aria-live="polite" className="flex flex-col gap-2.5">
          {results.length > 0 ? (
            results.map((r) => <div key={r.no}>{r.node}</div>)
          ) : (
            <p className="rounded-[var(--moa-card-r)] border border-[var(--moa-line)] bg-[var(--moa-card)] px-4 py-5 text-center text-sm text-[var(--moa-muted)]">
              {digits ? `#${Number(digits[1])} 상품을 찾지 못했어요. 번호를 다시 확인해 주세요.` : "찾는 상품이 없어요."}
            </p>
          )}
        </div>
      )}
    </div>
    {!query && children}
    </>
  );
}
