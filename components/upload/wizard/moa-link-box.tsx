"use client";

import { useState, useTransition } from "react";
import { Search } from "lucide-react";
import { z } from "zod";
import { searchMoaProducts, type ProductHit } from "@/app/(dashboard)/moa/actions";
import { Modal } from "@/components/moa/modal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { pickCategoryGroup } from "@/lib/moa/categories";
import type { MoaWizardPage } from "@/lib/moa/wizard-pages";
import { SHOP_CODES, type ShopCode } from "@/lib/products/shops";
import { cn } from "@/lib/utils";

// 콘텐츠 생성 모아링크 연동(0065)의 상태 · 계산 · 상품 고르기 창.
// 화면은 "상품 · 댓글" 단계(link-step.tsx, 2026-12-03)가 그린다. 고른 상품을 1단계에서 고른 계정의 모아링크
// "최근 소개한 상품"에 올린다. 공개는 게시되면(기본) · 지금 바로 · 정한 시각. 상품을 고르지 않으면 콘텐츠만 올라간다.

export type { MoaWizardPage };

export interface MoaLinkProduct {
  shop: ShopCode;
  productId: number;
  name: string;
  image: string | null;
  price: number | null;
  statusLabel: string;
  onSale: boolean;
  intro: string;
  /** 카테고리 키 (2026-12-16) — 들어갈 그룹 미리 보기. 예전 임시 저장분에는 없다 */
  categoryKeys?: string[];
}

export interface MoaLinkState {
  products: MoaLinkProduct[];
  /** 스위치를 끈 계정 (페이지가 있는 계정은 기본 켜짐) */
  offAccounts: string[];
  reveal: "POSTED" | "NOW" | "AT";
  /** datetime-local 값 */
  revealAt: string;
}

export const EMPTY_MOA_LINK: MoaLinkState = { products: [], offAccounts: [], reveal: "POSTED", revealAt: "" };

const moaLinkSchema = z.object({
  products: z
    .array(
      z.object({
        shop: z.enum(SHOP_CODES as [ShopCode, ...ShopCode[]]),
        productId: z.number().int(),
        name: z.string(),
        image: z.string().nullable(),
        price: z.number().nullable(),
        statusLabel: z.string(),
        onSale: z.boolean(),
        intro: z.string().max(300),
        categoryKeys: z.array(z.string()).max(10).optional(),
      }),
    )
    .max(10),
  offAccounts: z.array(z.string()),
  reveal: z.enum(["POSTED", "NOW", "AT"]),
  revealAt: z.string(),
});

/** 임시 저장(draft_state.moaLink)에서 되살린다 — 모양이 맞지 않으면(예전 저장분) 빈 값 */
export function parseMoaLink(raw: unknown): MoaLinkState {
  const r = moaLinkSchema.safeParse(raw);
  return r.success ? (r.data as MoaLinkState) : EMPTY_MOA_LINK;
}

export interface MoaAccount {
  id: string;
  platform: "YOUTUBE" | "INSTAGRAM" | "TIKTOK" | "THREADS";
  display_name: string | null;
}

/**
 * 고른 상품이 이 페이지 어디에 들어갈지 (2026-12-16, lib/moa/categories.ts) — 공개할 때와 같은 규칙.
 *   groups: 카테고리가 맞아 들어갈 그룹별 개수(페이지 위에서부터), recent: "최근 소개한 상품"에 들어갈 개수,
 *   unknown: 카테고리를 모르는 상품(예전 임시 저장분) 수, off: 들어갈 곳에 관리자가 꺼 둔 같은 상품 카드 수(다시 켜진다)
 */
export function moaPlacement(products: MoaLinkProduct[], page: MoaWizardPage) {
  const groups = new Map<string, { title: string; count: number }>();
  let recent = 0;
  let unknown = 0;
  let off = 0;
  for (const p of products) {
    const key = `${p.shop}:${p.productId}`;
    if (page.categoryGroups.length > 0 && !p.categoryKeys) {
      unknown++;
      continue;
    }
    const g = pickCategoryGroup(p.categoryKeys, page.categoryGroups);
    if (g) groups.set(g.id, { title: g.title, count: (groups.get(g.id)?.count ?? 0) + 1 });
    else recent++;
    if (page.offProducts.includes(g ? `${g.id}/${key}` : key)) off++;
  }
  return { groups: [...groups.values()], recent, unknown, off };
}

/** 모아링크에 올릴 계정 — 고른 계정 중 페이지가 있고 스위치를 켠 것 */
export function moaTargetAccounts(state: MoaLinkState, accounts: MoaAccount[], pages: Record<string, MoaWizardPage>): MoaAccount[] {
  return accounts.filter((a) => pages[a.id] && !state.offAccounts.includes(a.id));
}

export function ProductPickModal({
  picked,
  onClose,
  onDone,
}: {
  picked: MoaLinkProduct[];
  onClose: () => void;
  onDone: (list: MoaLinkProduct[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<ProductHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<MoaLinkProduct[]>(picked);
  const [pending, start] = useTransition();
  const key = (p: { shop: string; productId: number }) => `${p.shop}:${p.productId}`;
  const chosen = new Set(draft.map(key));

  const search = () => {
    setError(null);
    start(async () => {
      const res = await searchMoaProducts({ query });
      if (!res.ok) {
        setError(res.error);
        setHits(null);
        return;
      }
      setHits(res.hits);
    });
  };

  const toggle = (h: ProductHit) => {
    if (chosen.has(key(h))) {
      setDraft(draft.filter((d) => key(d) !== key(h)));
      return;
    }
    if (draft.length >= 10) return setError("상품은 10개까지 고를 수 있어요.");
    setDraft([
      ...draft,
      { shop: h.shop, productId: h.productId, name: h.name, image: h.image, price: h.price, statusLabel: h.statusLabel, onSale: h.onSale, intro: "", categoryKeys: h.categoryKeys },
    ]);
  };

  return (
    <Modal
      open
      title="상품 고르기"
      onClose={onClose}
      footer={
        <>
          <span className="mr-auto self-center text-xs text-muted-foreground">{draft.length > 0 ? `${draft.length}개 고름` : ""}</span>
          <Button variant="outline" onClick={onClose}>
            취소
          </Button>
          <Button onClick={() => onDone(draft)}>고르기</Button>
        </>
      }
    >
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          search();
        }}
      >
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="상품 이름 또는 몰 상품 주소" className="placeholder:text-faint" autoFocus />
        <Button type="submit" variant="outline" disabled={pending || !query.trim()}>
          <Search /> {pending ? "찾는 중…" : "찾기"}
        </Button>
      </form>
      <p className="text-xs text-muted-foreground">
        목록에 없는 상품은 몰 상품 주소(…/product/번호)로 찾아요.
      </p>
      {error && <p className="text-xs text-risk">{error}</p>}
      {hits && hits.length === 0 && <p className="text-xs text-muted-foreground">찾은 상품이 없어요.</p>}
      {hits && hits.length > 0 && (
        <ul className="max-h-72 divide-y overflow-y-auto rounded-md border">
          {hits.map((h) => {
            const on = chosen.has(key(h));
            return (
              <li key={key(h)}>
                <button
                  type="button"
                  aria-pressed={on}
                  className={cn("flex w-full items-center gap-3 px-2.5 py-2 text-left hover:bg-muted", on && "bg-brand-soft hover:bg-brand-soft")}
                  onClick={() => toggle(h)}
                >
                  <input type="checkbox" readOnly checked={on} tabIndex={-1} className="size-4 shrink-0 accent-primary" />
                  {h.image ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={h.image} alt="" className="size-10 shrink-0 rounded object-cover" />
                  ) : (
                    <div className="size-10 shrink-0 rounded bg-surface-3" />
                  )}
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="truncate">{h.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {h.shopName}
                      {h.price != null ? ` · ${h.price.toLocaleString("ko-KR")}원` : ""}
                    </p>
                  </div>
                  <span className={`shrink-0 text-xs ${h.onSale ? "text-ok" : "text-warn"}`}>{h.statusLabel}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {draft.length > 0 && (
        <p className="text-xs text-muted-foreground">고른 상품: {draft.map((d) => d.name).join(", ")}</p>
      )}
    </Modal>
  );
}
