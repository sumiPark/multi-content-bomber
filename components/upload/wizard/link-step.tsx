"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ChevronRight, LoaderCircle, Plus, Search, Settings2, X } from "lucide-react";
import { findAutomationProductByShop } from "@/app/(dashboard)/post-automations/actions";
import { SettingsModal } from "@/components/post-automations/settings-modal";
import { Switch, templateSummary } from "@/components/post-automations/shared";
import type { ProductView, TemplateView } from "@/components/post-automations/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PlatformIcon } from "@/components/ui/platform-icon";
import { Segmented } from "@/components/ui/segmented";
import { defaultConfig, validateConfig, type AutomationConfig, type AutomationPlatform } from "@/lib/post-automations/config";
import { cn } from "@/lib/utils";
import type { WizardAutomation, WizardAutomations } from "./automation-box";
import { moaPlacement, ProductPickModal, type MoaLinkState, type MoaWizardPage } from "./moa-link-box";

// 콘텐츠 생성 "상품 · 댓글" 단계 (DESIGN.md 7장 2026-12-03, 시안 local/design-mockups-v2/14-upload-last-step.html A안).
// ① 소개하는 상품 — 한 번만 고르고 모아링크 카드와 DM 링크에 같이 쓴다(맨 위 상품 = DM 링크)
// ② 계정마다 할 일 — 한 줄 = 한 계정, 칸 = 모아링크 · 댓글 · DM · 시리즈
// 저장되는 값(moaLink · automations · 시리즈 선택)과 완료 때 하는 일은 예전 마지막 단계와 같다.

export interface LinkAccount {
  id: string;
  platform: "YOUTUBE" | "INSTAGRAM" | "TIKTOK" | "THREADS";
  display_name: string | null;
}

export interface LinkSeriesOption {
  id: string;
  name: string;
  nextEpisodeNo: number;
  pendingCount: number;
}

const canAutomate = (a: LinkAccount) => a.platform === "INSTAGRAM" || a.platform === "YOUTUBE" || a.platform === "TIKTOK";
const nameOf = (a: LinkAccount) =>
  a.platform === "INSTAGRAM" || a.platform === "THREADS" ? `@${(a.display_name ?? "이름 없음").replace(/^@/, "")}` : (a.display_name ?? "이름 없음");
const keyOf = (p: { shop?: string; productId?: number; shopProductId?: number }) => `${p.shop}:${p.productId ?? p.shopProductId}`;

/** 채울 칸이 남은 자동화(키워드 없음 · 상품이 필요한데 없음 등) — 다음 단계로 못 넘어가게 막는다 */
export function unfinishedAutomations(automations: WizardAutomations, accounts: LinkAccount[]): LinkAccount[] {
  return accounts.filter((a) => {
    const v = automations[a.id];
    if (!v || !canAutomate(a)) return false;
    const p = v.product;
    return Object.keys(validateConfig(v.config, { platform: a.platform as AutomationPlatform, product: p ? { name: p.name, url: p.url, soldOut: p.soldOut } : null })).length > 0;
  });
}

export function LinkStep({
  accounts,
  moaPages,
  moa,
  onChangeMoa,
  templates,
  automations,
  onChangeAutomations,
  seriesRows,
  seriesChoice,
  onChangeSeries,
  replyChoice,
  onChangeReply,
  onReloadMoaPages,
  previewUrl,
  revealPast,
  disabled,
}: {
  /** 카드 공개 시각이 이미 지났는지(이어서 하기로 연 예전 값 등) */
  revealPast?: boolean;
  /** 새 탭에서 모아링크 페이지를 만든 뒤 목록만 다시 읽는다 */
  onReloadMoaPages?: () => Promise<void>;
  /** 댓글 · DM 설정 창 미리 보기에 쓸 이 게시물 썸네일 */
  previewUrl?: string | null;
  /** 1단계에서 고른 계정 */
  accounts: LinkAccount[];
  /** 관리자 · 매니저가 아니면 null — 상품 · 모아링크 칸을 숨긴다 */
  moaPages: Record<string, MoaWizardPage> | null;
  moa: MoaLinkState;
  onChangeMoa: (s: MoaLinkState) => void;
  /** 관리자 · 매니저가 아니면 null — 댓글 · DM 칸을 숨긴다 */
  templates: TemplateView[] | null;
  automations: WizardAutomations;
  onChangeAutomations: (s: WizardAutomations) => void;
  seriesRows: { accountId: string; options: LinkSeriesOption[] }[];
  seriesChoice: Record<string, string>;
  onChangeSeries: (accountId: string, seriesId: string) => void;
  replyChoice: Record<string, boolean>;
  onChangeReply: (accountId: string, on: boolean) => void;
  disabled?: boolean;
}) {
  const [picking, setPicking] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{
    account: LinkAccount;
    config: AutomationConfig | null;
    product: ProductView | null;
    choices: ProductView[];
    /** 스위치를 켰는데 채울 칸이 있어 연 창 */
    turningOn?: boolean;
  } | null>(null);
  const setMoa = (patch: Partial<MoaLinkState>) => onChangeMoa({ ...moa, ...patch });

  const showProducts = !!moaPages || !!templates;
  const showMoa = !!moaPages;
  const showAuto = !!templates && accounts.some(canAutomate);
  const showSeries = seriesRows.length > 0;
  const first = moa.products[0] ?? null;
  const firstKey = first ? keyOf(first) : null;

  // 고른 상품을 몰 상품(자동화 상품 칸)으로 찾는다 — 고른 순서대로. 목록 밖 상품은 빠진다.
  async function lookupChosen(): Promise<{ choices: ProductView[]; firstView: ProductView | null }> {
    if (!moa.products.length) return { choices: [], firstView: null };
    const r = await findAutomationProductByShop(moa.products.map((p) => ({ shop: p.shop, productId: p.productId }))).catch(() => null);
    const choices = r?.ok ? r.products : [];
    const firstView = first ? (choices.find((c) => c.shop === first.shop && c.shopProductId === first.productId) ?? null) : null;
    return { choices, firstView };
  }

  // 맨 위 상품이 바뀌면, 상품을 따로 고르지 않은 자동화의 상품도 따라 바꾼다
  const latest = useRef({ automations, onChangeAutomations });
  useEffect(() => {
    latest.current = { automations, onChangeAutomations };
  });
  useEffect(() => {
    const follow = Object.entries(latest.current.automations).filter(([, v]) => v.productAuto);
    if (!follow.length) return;
    let cancelled = false;
    void (async () => {
      const { firstView: product } = await lookupChosen();
      if (cancelled) return;
      const next = { ...latest.current.automations };
      for (const [id] of follow) if (next[id]) next[id] = { ...next[id], product };
      latest.current.onChangeAutomations(next);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstKey]);

  async function turnOn(a: LinkAccount) {
    setBusyId(a.id);
    const { choices, firstView: product } = await lookupChosen();
    setBusyId(null);
    const platform = a.platform as AutomationPlatform;
    const config = defaultConfig(platform, { hasProduct: !!product });
    const errs = validateConfig(config, { platform, product: product ? { name: product.name, url: product.url, soldOut: product.soldOut } : null });
    // 키워드처럼 채울 칸이 있으면 설정 창에서 마저 정한다
    if (Object.keys(errs).length) {
      setEditing({ account: a, config, product, choices, turningOn: true });
      return;
    }
    onChangeAutomations({ ...automations, [a.id]: { config, product, productAuto: true } });
  }

  function turnOff(a: LinkAccount) {
    const next = { ...automations };
    delete next[a.id];
    onChangeAutomations(next);
  }

  async function openSettings(a: LinkAccount, auto: WizardAutomation) {
    setBusyId(a.id);
    const { choices } = await lookupChosen();
    setBusyId(null);
    setEditing({ account: a, config: auto.config, product: auto.product, choices });
  }

  function move(i: number, d: -1 | 1) {
    const list = [...moa.products];
    const j = i + d;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    setMoa({ products: list });
  }

  const moaOn = (a: LinkAccount) => !!moaPages?.[a.id] && !moa.offAccounts.includes(a.id);
  const hasMoaTargets = showMoa && moa.products.length > 0 && accounts.some(moaOn);

  // 댓글 · DM에 쓸 수 없는 상품 — 상품 목록(products)에 없으면 findAutomationProductByShop이 몰에서 읽어 넣는다.
  // 그래도 못 넣은 상품(몰에서 못 읽음)만 여기서 알린다(2026-12-03).
  const productKeys = moa.products.map(keyOf).join(",");
  const [unusable, setUnusable] = useState<string[]>([]);
  useEffect(() => {
    if (!showAuto || !productKeys) return;
    let cancelled = false;
    void (async () => {
      const r = await findAutomationProductByShop(moa.products.map((p) => ({ shop: p.shop, productId: p.productId }))).catch(() => null);
      if (cancelled || !r?.ok) return;
      const found = new Set(r.products.map((p) => keyOf(p)));
      setUnusable(moa.products.map(keyOf).filter((k) => !found.has(k)));
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showAuto, productKeys]);

  const [reloading, setReloading] = useState(false);
  async function reloadPages() {
    if (!onReloadMoaPages || reloading) return;
    setReloading(true);
    await onReloadMoaPages().finally(() => setReloading(false));
  }

  // 표 위 안내 — 언제 시작하는지. 모아링크 카드 공개 시점은 표 아래에서 따로 정한다.
  const startsWhenPosted = [showAuto && "댓글 · DM", showSeries && "시리즈"].filter(Boolean) as string[];
  const tableHint = startsWhenPosted.length
    ? `${startsWhenPosted.join(" · ")}${showSeries ? "는" : "은"} 게시되면 시작해요${hasMoaTargets ? " · 모아링크 카드는 아래에서 정한 때 공개해요" : ""}`
    : "고른 상품을 계정 모아링크에 카드로 올려요";

  return (
    <>
      {showProducts && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-ink-2">
                소개하는 상품 <span className="text-xs font-normal text-faint">선택</span>
              </h3>
              <p className="text-xs text-muted-foreground">
                {showMoa && showAuto
                  ? "모아링크 카드로 올리고, 맨 위 상품은 DM 링크로 써요"
                  : showAuto
                    ? "맨 위 상품을 DM 링크로 써요"
                    : "모아링크 카드로 올려요"}
              </p>
            </div>
            {moa.products.length > 0 && (
              <Button variant="outline" size="sm" onClick={() => setPicking(true)} disabled={disabled || moa.products.length >= 10}>
                <Plus /> 상품 추가
              </Button>
            )}
          </div>

          {moa.products.length === 0 ? (
            <Button variant="outline" onClick={() => setPicking(true)} disabled={disabled}>
              <Search /> 상품 고르기
            </Button>
          ) : (
            <ul className="space-y-2">
              {moa.products.map((p, i) => (
                <li key={keyOf(p)} className="space-y-2 rounded-lg border p-2.5">
                  <div className="flex items-center gap-3">
                    {p.image ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={p.image} alt="" className="size-11 shrink-0 rounded-md object-cover" />
                    ) : (
                      <div className="size-11 shrink-0 rounded-md bg-surface-3" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-sm font-semibold">{p.name}</span>
                        {/* 맨 위 상품이 댓글 · DM 자동화의 상품(DM 링크)이 된다 — 1개일 때도 알린다(2026-12-03) */}
                        {i === 0 && showAuto && <Badge>DM 링크</Badge>}
                      </p>
                      <p className="text-xs text-muted-foreground tabular-nums">{p.price != null ? `${p.price.toLocaleString("ko-KR")}원` : "가격 확인 전"}</p>
                      {showAuto && unusable.includes(keyOf(p)) && (
                        <p className="text-xs text-warn">몰에서 상품 정보를 조회하지 못해 댓글 · DM에는 쓸 수 없어요</p>
                      )}
                    </div>
                    <Badge variant={p.onSale ? "ok" : "warn"}>{p.statusLabel}</Badge>
                    <div className="flex shrink-0 items-center">
                      {moa.products.length > 1 && (
                        <>
                          <Button variant="ghost" size="icon-sm" aria-label={`${p.name} 위로`} title="위로" disabled={disabled || i === 0} onClick={() => move(i, -1)}>
                            <ArrowUp />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`${p.name} 아래로`}
                            title="아래로"
                            disabled={disabled || i === moa.products.length - 1}
                            onClick={() => move(i, 1)}
                          >
                            <ArrowDown />
                          </Button>
                        </>
                      )}
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`${p.name} 빼기`}
                        title="빼기"
                        disabled={disabled}
                        onClick={() => setMoa({ products: moa.products.filter((_, j) => j !== i) })}
                      >
                        <X />
                      </Button>
                    </div>
                  </div>
                  {showMoa && (
                    <Input
                      value={p.intro}
                      maxLength={300}
                      disabled={disabled}
                      onChange={(e) => setMoa({ products: moa.products.map((x, j) => (j === i ? { ...x, intro: e.target.value } : x)) })}
                      placeholder="모아링크 한 줄 소개 (선택)"
                      className="placeholder:text-faint"
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {(showMoa || showAuto || showSeries) && (
        <section className={cn("space-y-3", showProducts && "border-t pt-5")}>
          <div>
            <h3 className="text-sm font-semibold text-ink-2">계정별 설정</h3>
            <p className="text-xs text-muted-foreground">{tableHint}</p>
          </div>
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="bg-surface-2 text-left text-xs text-muted-foreground">
                  <th className="h-11 px-3.5 font-semibold">계정</th>
                  {showMoa && <th className="px-3.5 font-semibold">모아링크</th>}
                  {showAuto && <th className="px-3.5 font-semibold">댓글 · DM</th>}
                  {showSeries && <th className="px-3.5 font-semibold">시리즈</th>}
                </tr>
              </thead>
              <tbody className="divide-y">
                {accounts.map((a) => {
                  const page = moaPages?.[a.id];
                  const auto = automations[a.id];
                  const series = seriesRows.find((r) => r.accountId === a.id);
                  return (
                    <tr key={a.id} className="align-top">
                      <td className="px-3.5 py-3 whitespace-nowrap">
                        <span className="flex items-center gap-2 font-semibold">
                          <PlatformIcon platform={a.platform} size={16} />
                          {nameOf(a)}
                        </span>
                      </td>
                      {showMoa && (
                        <td className="px-3.5 py-3">
                          <MoaCell
                            account={a}
                            page={page}
                            on={moaOn(a)}
                            hasProducts={moa.products.length > 0}
                            placement={page ? moaPlacement(moa.products, page) : null}
                            disabled={disabled}
                            onToggle={(on) =>
                              setMoa({ offAccounts: on ? moa.offAccounts.filter((id) => id !== a.id) : [...moa.offAccounts, a.id] })
                            }
                            onReload={onReloadMoaPages ? () => void reloadPages() : undefined}
                            reloading={reloading}
                          />
                        </td>
                      )}
                      {showAuto && (
                        <td className="px-3.5 py-3">
                          {!canAutomate(a) ? (
                            <NotApplicable label="댓글 자동화를 지원하지 않는 플랫폼이에요" />
                          ) : (
                            <AutoCell
                              account={a}
                              auto={auto}
                              busy={busyId === a.id}
                              disabled={disabled}
                              onToggle={(on) => (on ? void turnOn(a) : turnOff(a))}
                              onEdit={() => auto && void openSettings(a, auto)}
                            />
                          )}
                        </td>
                      )}
                      {showSeries && (
                        <td className="px-3.5 py-3">
                          {series ? (
                            <SeriesCell
                              account={a}
                              options={series.options}
                              value={seriesChoice[a.id] ?? ""}
                              reply={replyChoice[a.id] === true}
                              disabled={disabled}
                              onChange={(id) => onChangeSeries(a.id, id)}
                              onChangeReply={(on) => onChangeReply(a.id, on)}
                            />
                          ) : (
                            <NotApplicable label="이 계정에는 시리즈가 없어요" />
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {accounts.some((a) => a.platform === "INSTAGRAM" && automations[a.id]?.config.dm.on) && (
            <p className="text-xs text-muted-foreground">다른 자동 DM 서비스와 같이 켜면 DM이 두 번 갈 수 있어요</p>
          )}

          {hasMoaTargets && (
            <details className="group rounded-lg border px-3.5" open={moa.reveal !== "POSTED"}>
              <summary className="flex h-10 cursor-pointer list-none items-center gap-1.5 text-sm text-ink-2 [&::-webkit-details-marker]:hidden">
                <ChevronRight className="size-4 text-muted-foreground transition-transform group-open:rotate-90" />
                모아링크 카드 공개
                <span className="text-muted-foreground">
                  · {moa.reveal === "POSTED" ? "게시되면" : moa.reveal === "NOW" ? "지금 바로" : "정한 시각"}
                </span>
              </summary>
              <div className="space-y-2 pb-3.5">
                <Segmented<MoaLinkState["reveal"]>
                  ariaLabel="모아링크 카드 공개"
                  value={moa.reveal}
                  onChange={(v) => setMoa({ reveal: v })}
                  disabled={disabled}
                  options={[
                    { value: "POSTED", label: "게시되면" },
                    { value: "NOW", label: "지금 바로" },
                    { value: "AT", label: "시각 정하기" },
                  ]}
                />
                {moa.reveal === "NOW" && <p className="text-xs text-muted-foreground">올리기 · 예약을 누르면 바로 보여요 · 게시에 실패해도 카드는 남아요</p>}
                {moa.reveal === "AT" && (
                  <div className="max-w-xs space-y-1">
                    <input
                      type="datetime-local"
                      aria-label="카드 공개 시각"
                      value={moa.revealAt}
                      disabled={disabled}
                      onChange={(e) => setMoa({ revealAt: e.target.value })}
                      className="h-9 w-full rounded-md border border-input bg-card px-3 text-base sm:text-sm"
                    />
                    {!moa.revealAt && <p className="text-xs text-risk">공개 시각을 골라 주세요.</p>}
                    {moa.revealAt && revealPast && <p className="text-xs text-risk">이미 지난 시각이에요. 다시 골라 주세요.</p>}
                  </div>
                )}
              </div>
            </details>
          )}
        </section>
      )}

      {picking && (
        <ProductPickModal
          picked={moa.products}
          onClose={() => setPicking(false)}
          onDone={(list) => {
            setPicking(false);
            setMoa({ products: list });
          }}
        />
      )}

      {editing && templates && (
        <SettingsModal
          key={editing.account.id}
          target={{
            mode: "wizard",
            config: editing.config,
            product: editing.product,
            choices: editing.choices,
            mediaUrl: previewUrl ?? null,
            turningOn: editing.turningOn,
            onConfirm: (config, product) => {
              const productAuto = !product ? !first : !!first && product.shop === first.shop && product.shopProductId === first.productId;
              const v: WizardAutomation = { config, product, productAuto };
              onChangeAutomations({ ...automations, [editing.account.id]: v });
            },
          }}
          accountId={editing.account.id}
          accountName={editing.account.display_name}
          platform={editing.account.platform === "THREADS" ? "INSTAGRAM" : editing.account.platform}
          templates={templates}
          onClose={() => setEditing(null)}
          onSaved={() => setEditing(null)}
        />
      )}
    </>
  );
}

function MoaCell({
  account,
  page,
  on,
  hasProducts,
  placement,
  disabled,
  onToggle,
  onReload,
  reloading,
}: {
  account: LinkAccount;
  page: MoaWizardPage | undefined;
  on: boolean;
  hasProducts: boolean;
  /** 고른 상품이 들어갈 곳 (2026-12-16 카테고리 그룹) */
  placement: ReturnType<typeof moaPlacement> | null;
  disabled?: boolean;
  onToggle: (on: boolean) => void;
  /** 새 탭에서 페이지를 만든 뒤 목록 다시 읽기 */
  onReload?: () => void;
  reloading?: boolean;
}) {
  if (!page) {
    return (
      <span className="text-xs text-muted-foreground">
        페이지 없음 ·{" "}
        <a href="/moa" target="_blank" rel="noreferrer" className="font-medium text-primary hover:underline">
          만들기
        </a>
        {onReload && (
          <>
            {" "}·{" "}
            <button
              type="button"
              onClick={onReload}
              disabled={disabled || reloading}
              title="새 탭에서 페이지를 만든 뒤 눌러 주세요"
              className="font-medium text-primary hover:underline disabled:text-muted-foreground disabled:no-underline"
            >
              {reloading ? "확인하는 중…" : "다시 확인"}
            </button>
          </>
        )}
      </span>
    );
  }
  return (
    <div className="flex min-w-[180px] flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <Switch checked={on && hasProducts} onChange={onToggle} disabled={disabled || !hasProducts} label={`${nameOf(account)} 모아링크에 카드 올리기`} />
        {page.status !== "PUBLISHED" && <Badge variant="secondary">{page.status === "PAUSED" ? "일시 중지" : "비공개"}</Badge>}
      </div>
      <span className="text-xs break-all text-muted-foreground">
        {hasProducts ? `moa.cuma.co.kr/${page.slug}` : "상품 없음"}
      </span>
      {on && hasProducts && placement && placement.groups.length > 0 && (
        <span className="text-xs text-muted-foreground">
          {[
            ...placement.groups.map((g) => `‘${g.title}’ 그룹 ${g.count}개`),
            ...(placement.recent > 0 ? [`최근 소개한 상품 ${placement.recent}개`] : []),
            ...(placement.unknown > 0 ? [`카테고리 확인 전 ${placement.unknown}개`] : []),
          ].join(" · ")}
        </span>
      )}
      {on && hasProducts && (placement?.off ?? 0) > 0 && <span className="text-xs text-primary">꺼 둔 카드 다시 켜기</span>}
    </div>
  );
}

// 이 계정에는 해당하지 않는 칸 — 글로 채우면 표가 어수선해 줄표만 둔다(이유는 마우스를 올리거나 읽기 프로그램으로)
function NotApplicable({ label }: { label: string }) {
  return (
    <span className="text-xs text-faint" title={label}>
      <span aria-hidden>—</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

function AutoCell({
  account,
  auto,
  busy,
  disabled,
  onToggle,
  onEdit,
}: {
  account: LinkAccount;
  auto: WizardAutomation | undefined;
  busy: boolean;
  disabled?: boolean;
  onToggle: (on: boolean) => void;
  onEdit: () => void;
}) {
  const p = auto?.product;
  const unfinished =
    !!auto &&
    Object.keys(
      validateConfig(auto.config, { platform: account.platform as AutomationPlatform, product: p ? { name: p.name, url: p.url, soldOut: p.soldOut } : null }),
    ).length > 0;
  return (
    <div className="flex min-w-[200px] flex-col gap-1.5">
      <div className="flex items-center gap-2">
        {busy ? (
          <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
        ) : (
          <Switch checked={!!auto} onChange={onToggle} disabled={disabled} label={`${nameOf(account)} 댓글 자동화`} />
        )}
        {auto && (
          <Button variant="ghost" size="sm" onClick={onEdit} disabled={disabled}>
            <Settings2 /> 설정
          </Button>
        )}
      </div>
      <span className="text-xs text-muted-foreground">
        {auto
          ? `${templateSummary(auto.config)}${p ? ` · ${p.name}` : ""}`
          : account.platform === "INSTAGRAM"
            ? "첫 댓글 · 답글 · DM"
            : "첫 댓글 · 답글"}
      </span>
      {unfinished && <span className="text-xs text-warn">설정 필요</span>}
    </div>
  );
}

function SeriesCell({
  account,
  options,
  value,
  reply,
  disabled,
  onChange,
  onChangeReply,
}: {
  account: LinkAccount;
  options: LinkSeriesOption[];
  value: string;
  reply: boolean;
  disabled?: boolean;
  onChange: (seriesId: string) => void;
  onChangeReply: (on: boolean) => void;
}) {
  const chosen = options.find((o) => o.id === value);
  return (
    <div className="flex min-w-[180px] flex-col gap-1.5">
      <select
        aria-label={`${nameOf(account)} 시리즈`}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="h-9 w-full rounded-md border border-input bg-card px-2.5 text-base sm:text-sm"
      >
        <option value="">시리즈 아님</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name} · {o.nextEpisodeNo}화{o.pendingCount > 0 ? ` (예약 ${o.pendingCount}개 다음)` : ""}
          </option>
        ))}
      </select>
      {chosen && chosen.nextEpisodeNo > 1 && (
        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-ink-2">
          <input type="checkbox" checked={reply} disabled={disabled} onChange={(e) => onChangeReply(e.target.checked)} className="size-4 accent-primary" />
          {chosen.nextEpisodeNo - 1}화 댓글에 답글 달기
        </label>
      )}
    </div>
  );
}
