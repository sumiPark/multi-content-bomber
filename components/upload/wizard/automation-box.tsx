"use client";

import { useState } from "react";
import { MessagesSquare, Settings2 } from "lucide-react";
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
}: {
  state: WizardAutomations;
  onChange: (s: WizardAutomations) => void;
  /** 1단계에서 고른 계정 */
  accounts: BoxAccount[];
  templates: TemplateView[];
  disabled?: boolean;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const ig = accounts.filter(canAutomate);
  if (ig.length === 0) return null;
  const others = accounts.length - ig.length;
  const onCount = ig.filter((a) => state[a.id]).length;
  const editingAccount = ig.find((a) => a.id === editing) ?? null;

  return (
    <div className={cn("space-y-3 rounded-lg border p-4", onCount > 0 && "border-primary/40")}>
      <div>
        <p className="flex items-center gap-1.5 text-sm font-semibold text-ink-2">
          <MessagesSquare className="size-4" /> 댓글 · DM 자동화 <span className="text-xs font-normal text-faint">선택</span>
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          첫 댓글 · 키워드 답글 · DM을 계정마다 정해요. 게시에 성공한 계정에서만 시작하고, 게시에 실패하면 시작하지 않아요.
        </p>
      </div>

      <ul className="divide-y">
        {ig.map((a) => {
          const cfg = state[a.id];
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
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {cfg ? (
                  <>
                    <Button variant="outline" size="sm" disabled={disabled} onClick={() => setEditing(a.id)}>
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
                  <Button variant="outline" size="sm" disabled={disabled} onClick={() => setEditing(a.id)}>
                    <Settings2 /> 설정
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

      {editingAccount && (
        <SettingsModal
          key={editingAccount.id}
          target={{
            mode: "wizard",
            config: state[editingAccount.id]?.config ?? null,
            product: state[editingAccount.id]?.product ?? null,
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
