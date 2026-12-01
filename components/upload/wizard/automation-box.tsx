"use client";

import { useState } from "react";
import { LoaderCircle, MessagesSquare, Plus, Settings2 } from "lucide-react";
import { findAutomationProductByShop } from "@/app/(dashboard)/post-automations/actions";
import { SettingsModal } from "@/components/post-automations/settings-modal";
import { templateSummary } from "@/components/post-automations/shared";
import type { ProductView, TemplateView } from "@/components/post-automations/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PlatformIcon } from "@/components/ui/platform-icon";
import type { AutomationConfig } from "@/lib/post-automations/config";
import { cn } from "@/lib/utils";

// 콘텐츠 생성 마지막 단계의 "댓글 · DM 자동화" 칸 (시안 local/design-mockups-v2/9-comment-dm-automation.html "콘텐츠 생성에서 켜기").
// 인스타 계정마다 따로 정한다. 완료를 누르면 발행 작업과 같이 "발행 기다림"으로 만들고, 발행에 성공한 계정에서만 시작한다.
// 켜지 않으면 지금과 똑같이 콘텐츠만 올라간다.
//
// 모아링크 칸과 이어진다(2026-12-01):
//   - 설정을 처음 열 때 모아링크 칸에 고른 첫 상품을 미리 골라 둔다(바꿀 수 있다)
//   - 고른 상품이 이번 모아링크 상품에 없고 그 계정에 모아링크 페이지가 있으면, 첫 댓글 · 답글에 "#번호" 줄이 붙지 않을 수 있다고 알린다

export interface WizardAutomation {
  config: AutomationConfig;
  product: ProductView | null;
}

/** 계정 id → 설정. 없으면 꺼짐. */
export type WizardAutomations = Record<string, WizardAutomation>;

interface BoxAccount {
  id: string;
  platform: "YOUTUBE" | "INSTAGRAM" | "TIKTOK" | "THREADS";
  display_name: string | null;
}

/** 모아링크 칸에 고른 상품 (몰 · 몰 상품 번호) */
export interface BoxMoaProduct {
  shop: string;
  productId: number;
}

const canAutomate = (a: BoxAccount) => a.platform === "INSTAGRAM" || a.platform === "YOUTUBE" || a.platform === "TIKTOK";
const nameOf = (a: BoxAccount) => (a.platform === "INSTAGRAM" ? `@${(a.display_name ?? "(이름 없음)").replace(/^@/, "")}` : (a.display_name ?? "(이름 없음)"));

/** 완료 때 보낼 설정 — 지금 고른 인스타 · 유튜브 · 틱톡 계정 것만 */
export function automationTargets(state: WizardAutomations, accounts: BoxAccount[]): Array<[BoxAccount, WizardAutomation]> {
  return accounts.filter((a) => canAutomate(a) && state[a.id]).map((a) => [a, state[a.id]]);
}

/** 이 계정들 중 자동화를 켤 수 있는 계정이 있는지 (요약 줄 표시용) */
export function hasAutomatable(accounts: BoxAccount[]): boolean {
  return accounts.some(canAutomate);
}

export function AutomationBox({
  state,
  onChange,
  accounts,
  templates,
  disabled,
  moaProducts = [],
  moaAccountIds = [],
  onAddToMoa,
}: {
  state: WizardAutomations;
  onChange: (s: WizardAutomations) => void;
  /** 1단계에서 고른 계정 */
  accounts: BoxAccount[];
  templates: TemplateView[];
  disabled?: boolean;
  /** 모아링크 칸에 고른 상품 (순서대로) */
  moaProducts?: BoxMoaProduct[];
  /** 모아링크 페이지가 있고 스위치를 켠 계정 */
  moaAccountIds?: string[];
  /** 자동화 상품을 모아링크 상품에 더한다 (모아링크 칸이 있을 때만) */
  onAddToMoa?: (product: ProductView) => void;
}) {
  const [editing, setEditing] = useState<{ accountId: string; product: ProductView | null } | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const ig = accounts.filter(canAutomate);
  if (ig.length === 0) return null;
  const others = accounts.length - ig.length;
  const onCount = ig.filter((a) => state[a.id]).length;
  const editingAccount = editing ? (ig.find((a) => a.id === editing.accountId) ?? null) : null;

  const inMoa = (p: ProductView) => moaProducts.some((m) => m.shop === p.shop && m.productId === p.shopProductId);

  async function open(a: BoxAccount) {
    const cfg = state[a.id];
    if (cfg || moaProducts.length === 0) {
      setEditing({ accountId: a.id, product: cfg?.product ?? null });
      return;
    }
    // 처음 열 때 — 모아링크 칸의 첫 상품을 미리 고른다. 못 찾으면 상품 없이 연다.
    setOpening(a.id);
    const r = await findAutomationProductByShop(moaProducts.slice(0, 1)).catch(() => null);
    setOpening(null);
    setEditing({ accountId: a.id, product: r?.ok ? (r.products[0] ?? null) : null });
  }

  return (
    <div className={cn("space-y-3 rounded-lg border p-4", onCount > 0 && "border-primary/40")}>
      <div>
        <p className="flex items-center gap-1.5 text-sm font-semibold text-ink-2">
          <MessagesSquare className="size-4" /> 댓글 · DM 자동화 <span className="text-xs font-normal text-faint">선택</span>
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          첫 댓글 · 키워드 답글 · DM을 계정마다 정해요. 게시에 성공한 계정에서만 시작하고, 게시에 실패하면 시작하지 않아요.
          {moaProducts.length > 0 && " 처음 열면 모아링크에 고른 첫 상품을 미리 골라 둬요."}
        </p>
      </div>

      <ul className="divide-y">
        {ig.map((a) => {
          const cfg = state[a.id];
          // 이번 모아링크 상품에 없는 상품 — 모아링크 페이지에 이미 있는 상품이 아니면 "#번호" 줄이 붙지 않는다
          const moaMiss = !!cfg?.product && moaAccountIds.includes(a.id) && cfg.product.shop !== undefined && !inMoa(cfg.product);
          return (
            <li key={a.id} className="flex items-start gap-2.5 py-2.5 first:pt-0 last:pb-0">
              <PlatformIcon platform={a.platform} size={16} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-semibold">{nameOf(a)}</span>
                  {cfg ? <Badge variant="ok">켜짐</Badge> : <Badge variant="secondary">꺼짐</Badge>}
                </div>
                <p className={cn("text-xs", cfg ? "text-ink-2" : "text-muted-foreground")}>
                  {cfg
                    ? `${templateSummary(cfg.config)}${cfg.product ? ` · ${cfg.product.name}` : ""}`
                    : a.platform !== "INSTAGRAM"
                      ? `첫 댓글 · 키워드 답글을 달 수 있어요. ${a.platform === "YOUTUBE" ? "유튜브" : "틱톡"}는 DM이 없어요.`
                      : "첫 댓글 · 키워드 답글 · DM을 보낼 수 있어요."}
                </p>
                {moaMiss && cfg?.product && (
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <p className="text-xs text-warn">
                      이 상품은 이번 모아링크 상품에 없어요. 모아링크 페이지에 이미 있는 상품이 아니면 댓글에 #번호 줄이 붙지 않아요.
                    </p>
                    {onAddToMoa && (
                      <Button variant="outline" size="sm" disabled={disabled} onClick={() => onAddToMoa(cfg.product!)}>
                        <Plus /> 모아링크에 추가
                      </Button>
                    )}
                  </div>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {cfg ? (
                  <>
                    <Button variant="outline" size="sm" disabled={disabled} onClick={() => open(a)}>
                      수정
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={disabled}
                      onClick={() => {
                        const next = { ...state };
                        delete next[a.id];
                        onChange(next);
                      }}
                    >
                      끄기
                    </Button>
                  </>
                ) : (
                  <Button variant="outline" size="sm" disabled={disabled || opening === a.id} onClick={() => open(a)}>
                    {opening === a.id ? <LoaderCircle className="animate-spin" /> : <Settings2 />} 설정
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      {others > 0 && <p className="text-xs text-muted-foreground">스레드 계정은 아직 켤 수 없어요.</p>}
      {onCount > 0 && (
        <p className="text-xs text-muted-foreground">
          인포크링크 같은 다른 서비스의 자동 DM도 이 게시물에 켜면 같은 댓글에 두 번 반응해요. 한쪽만 켜 주세요.
        </p>
      )}

      {editingAccount && editing && (
        <SettingsModal
          key={editingAccount.id}
          target={{
            mode: "wizard",
            config: state[editingAccount.id]?.config ?? null,
            product: editing.product,
            onConfirm: (config, product) => onChange({ ...state, [editingAccount.id]: { config, product } }),
          }}
          accountId={editingAccount.id}
          accountName={editingAccount.display_name}
          platform={editingAccount.platform === "THREADS" ? "INSTAGRAM" : editingAccount.platform}
          templates={templates}
          onClose={() => setEditing(null)}
          onSaved={() => setEditing(null)}
        />
      )}
    </div>
  );
}
