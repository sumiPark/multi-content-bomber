"use client";

import { useState, useTransition } from "react";
import { ArrowDown, ArrowUp, Clock, Eye, Link2, Package, Plus, Search, X } from "lucide-react";
import { searchMoaProducts, type ProductHit } from "@/app/(dashboard)/moa/actions";
import { Modal } from "@/components/moa/modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PlatformIcon } from "@/components/ui/platform-icon";
import { Segmented } from "@/components/ui/segmented";
import type { ShopCode } from "@/lib/products/shops";
import { cn } from "@/lib/utils";

// 콘텐츠 생성 마지막 단계의 "상품 연결 · 모아링크" 칸 (0065, 시안 local/design-mockups-v2/10-moalink-wizard.html).
// 고른 상품을 1단계에서 고른 계정의 모아링크 "최근 소개한 상품"에 올린다. 공개는 게시되면(기본) · 지금 바로 · 정한 시각.
// 상품을 고르지 않으면 지금과 똑같이 콘텐츠만 올라간다.

export interface MoaWizardPage {
  pageId: string;
  slug: string;
  status: "DRAFT" | "PUBLISHED" | "PAUSED";
  /** 이 페이지에서 관리자가 꺼 둔 상품 카드 ("shop:id") */
  offProducts: string[];
}

export interface MoaLinkProduct {
  shop: ShopCode;
  productId: number;
  name: string;
  image: string | null;
  price: number | null;
  statusLabel: string;
  onSale: boolean;
  intro: string;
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

export interface MoaAccount {
  id: string;
  platform: "YOUTUBE" | "INSTAGRAM" | "TIKTOK" | "THREADS";
  display_name: string | null;
}

/** 모아링크에 올릴 계정 — 고른 계정 중 페이지가 있고 스위치를 켠 것 */
export function moaTargetAccounts(state: MoaLinkState, accounts: MoaAccount[], pages: Record<string, MoaWizardPage>): MoaAccount[] {
  return accounts.filter((a) => pages[a.id] && !state.offAccounts.includes(a.id));
}

function accountName(a: MoaAccount): string {
  const n = a.display_name ?? "(이름 없음)";
  return a.platform === "INSTAGRAM" || a.platform === "THREADS" ? `@${n}` : n;
}

export function MoaLinkBox({
  state,
  onChange,
  accounts,
  pages,
  scheduled,
  disabled,
}: {
  state: MoaLinkState;
  onChange: (s: MoaLinkState) => void;
  /** 1단계에서 고른 계정 */
  accounts: MoaAccount[];
  pages: Record<string, MoaWizardPage>;
  /** 게시를 예약했는지 (지금 바로 공개 안내용) */
  scheduled: boolean;
  disabled?: boolean;
}) {
  const [picking, setPicking] = useState(false);
  const set = (patch: Partial<MoaLinkState>) => onChange({ ...state, ...patch });
  const targets = moaTargetAccounts(state, accounts, pages);

  const move = (i: number, d: -1 | 1) => {
    const list = [...state.products];
    const j = i + d;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    set({ products: list });
  };

  return (
    <div className={cn("space-y-4 rounded-lg border p-4", state.products.length > 0 && "border-primary/40")}>
      <div>
        <p className="text-sm font-semibold text-ink-2">
          상품 연결 · 모아링크 <span className="text-xs font-normal text-faint">선택</span>
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          이 콘텐츠에서 소개하는 상품을 고르면, 계정마다 모아링크 “최근 소개한 상품”에 카드가 올라가요. 이미지 · 이름 · 가격은 몰 상품에서 채워요.
        </p>
      </div>

      {state.products.length === 0 ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" onClick={() => setPicking(true)} disabled={disabled}>
            <Search /> 상품 고르기
          </Button>
          <span className="text-xs text-muted-foreground">고르지 않으면 모아링크는 바뀌지 않아요. 지금처럼 콘텐츠만 올라가요.</span>
        </div>
      ) : (
        <>
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-sm font-semibold text-ink-2">
                <Package className="size-4" /> 연결 상품 {state.products.length}개
                <span className="text-xs font-normal text-muted-foreground">· 위에 있는 상품이 페이지에서도 위에 보여요</span>
              </span>
              <Button variant="outline" size="sm" onClick={() => setPicking(true)} disabled={disabled || state.products.length >= 10}>
                <Plus /> 상품 추가
              </Button>
            </div>
            {state.products.map((p, i) => (
              <div key={`${p.shop}:${p.productId}`} className="space-y-2 rounded-md border p-2.5">
                <div className="flex items-center gap-3">
                  {p.image ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={p.image} alt="" className="size-12 shrink-0 rounded-md object-cover" />
                  ) : (
                    <div className="size-12 shrink-0 rounded-md bg-surface-3" />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{p.name}</p>
                    <p className="text-xs text-muted-foreground tabular-nums">{p.price != null ? `${p.price.toLocaleString("ko-KR")}원` : "가격 확인 전"}</p>
                  </div>
                  <Badge variant={p.onSale ? "ok" : "warn"}>{p.statusLabel}</Badge>
                  <div className="flex shrink-0 items-center">
                    <Button variant="ghost" size="icon-sm" aria-label="위로" title="위로" disabled={disabled || i === 0} onClick={() => move(i, -1)}>
                      <ArrowUp />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="아래로"
                      title="아래로"
                      disabled={disabled || i === state.products.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="빼기"
                      title="빼기"
                      disabled={disabled}
                      onClick={() => set({ products: state.products.filter((_, j) => j !== i) })}
                    >
                      <X />
                    </Button>
                  </div>
                </div>
                <Input
                  value={p.intro}
                  maxLength={300}
                  disabled={disabled}
                  onChange={(e) => set({ products: state.products.map((x, j) => (j === i ? { ...x, intro: e.target.value } : x)) })}
                  placeholder="한 줄 소개 (선택) — 예시: 릴스에서 껍질째 먹은 그 단감"
                  className="placeholder:text-faint"
                />
                {!p.onSale && (
                  <p className="text-xs text-warn">지금 판매 중이 아니라 공개되면 회색 카드로 보여요. 재입고되면 자동으로 다시 살 수 있게 바뀌어요.</p>
                )}
              </div>
            ))}
          </div>

          <div className="space-y-2">
            <span className="flex items-center gap-1.5 text-sm font-semibold text-ink-2">
              <Link2 className="size-4" /> 올릴 모아링크 페이지 <span className="text-xs font-normal text-muted-foreground">· {targets.length}곳</span>
            </span>
            <ul className="divide-y">
              {accounts.map((a) => {
                const page = pages[a.id];
                const on = !!page && !state.offAccounts.includes(a.id);
                const offHere = page
                  ? state.products.filter((p) => page.offProducts.includes(`${p.shop}:${p.productId}`)).map((p) => p.name)
                  : [];
                return (
                  <li key={a.id} className="flex items-start gap-2.5 py-2.5 first:pt-0 last:pb-0">
                    <PlatformIcon platform={a.platform} size={16} />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-semibold">{accountName(a)}</span>
                        {!page && <Badge variant="secondary">페이지 없음</Badge>}
                        {page && page.status !== "PUBLISHED" && <Badge variant="secondary">{page.status === "PAUSED" ? "일시 중지 페이지" : "비공개 페이지"}</Badge>}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {!page ? (
                          <>
                            모아링크 페이지가 없어요.{" "}
                            <a href="/moa" target="_blank" rel="noreferrer" className="font-medium text-primary hover:underline">
                              페이지 만들기
                            </a>
                          </>
                        ) : page.status !== "PUBLISHED" ? (
                          `moa.cuma.co.kr/${page.slug} · 카드는 올려 두고, 페이지를 공개하면 같이 보여요.`
                        ) : (
                          `moa.cuma.co.kr/${page.slug}`
                        )}
                      </p>
                      {on && offHere.length > 0 && (
                        <p className="mt-0.5 flex items-start gap-1 text-xs text-primary">
                          <Eye className="mt-[3px] size-3.5 shrink-0" />
                          이 페이지에서 꺼 둔 상품이 있어요({offHere.join(", ")}). 카드가 공개될 때 다시 켜고 맨 위로 올려요.
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={on}
                      aria-label={`${accountName(a)} 모아링크에 올리기`}
                      disabled={disabled || !page}
                      onClick={() =>
                        set({ offAccounts: on ? [...state.offAccounts, a.id] : state.offAccounts.filter((id) => id !== a.id) })
                      }
                      className={cn(
                        "relative h-6 w-10 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-45",
                        on ? "bg-primary" : "bg-surface-3",
                      )}
                    >
                      <span
                        className={cn(
                          "absolute top-[3px] left-[3px] size-[18px] rounded-full bg-white shadow-[0_1px_2px_rgb(16_24_40/.25)] transition-transform",
                          on && "translate-x-4",
                        )}
                      />
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>

          <div className="space-y-2">
            <span className="flex items-center gap-1.5 text-sm font-semibold text-ink-2">
              <Clock className="size-4" /> 카드 공개 시점
            </span>
            <Segmented<MoaLinkState["reveal"]>
              ariaLabel="카드 공개 시점"
              value={state.reveal}
              onChange={(v) => set({ reveal: v })}
              disabled={disabled}
              options={[
                { value: "POSTED", label: "게시되면 (기본)" },
                { value: "NOW", label: "지금 바로" },
                { value: "AT", label: "시각 정하기" },
              ]}
            />
            {state.reveal === "POSTED" && (
              <p className="text-xs text-muted-foreground">계정마다 게시에 성공하면 그 계정 페이지에 공개해요. 게시에 실패한 계정 페이지에는 공개하지 않아요.</p>
            )}
            {state.reveal === "NOW" && (
              <p className="rounded-lg bg-warn-soft px-3.5 py-2.5 text-xs text-ink-2">
                완료를 누르는 즉시 페이지에 보여요.{scheduled ? " 예약한 게시물이 올라가기 전에도 카드가 먼저 보여요." : ""} 게시에 실패해도 카드는 남아요.
              </p>
            )}
            {state.reveal === "AT" && (
              <div className="max-w-xs space-y-1.5">
                <input
                  type="datetime-local"
                  aria-label="카드 공개 시각"
                  value={state.revealAt}
                  disabled={disabled}
                  onChange={(e) => set({ revealAt: e.target.value })}
                  className="h-9 w-full rounded-md border border-input bg-card px-3 text-base sm:text-sm"
                />
                <p className="text-xs text-muted-foreground">정한 시각에 공개해요. 그 시각까지 게시가 안 끝난 계정은 게시된 뒤에 공개해요.</p>
                {!state.revealAt && <p className="text-xs text-risk">공개 시각을 골라 주세요.</p>}
              </div>
            )}
          </div>
        </>
      )}

      {picking && (
        <ProductPickModal
          picked={state.products}
          onClose={() => setPicking(false)}
          onDone={(list) => {
            setPicking(false);
            set({ products: list });
          }}
        />
      )}
    </div>
  );
}

function ProductPickModal({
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
      { shop: h.shop, productId: h.productId, name: h.name, image: h.image, price: h.price, statusLabel: h.statusLabel, onSale: h.onSale, intro: "" },
    ]);
  };

  return (
    <Modal
      open
      title="연결할 상품 고르기"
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
        광고 · 공구 전용 상품처럼 목록에 없는 상품은 몰 상품 주소(…/product/번호)를 붙여 넣어 주세요. 여러 개 고를 수 있어요.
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
