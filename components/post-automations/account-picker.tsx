"use client";

import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { AccountTabs } from "@/components/shoot/account-tabs";
import { PlatformIcon } from "@/components/ui/platform-icon";
import { PLATFORM_NAME, accountLabel, type AccountView, type AutomationPlatformView } from "./types";

// 댓글 · DM 자동화의 계정 고르기 — 계정이 많아(2026-12-01 기준 17개) 한 줄 탭에서 찾기 어려워 두 단으로 나눴다.
//   1단: 플랫폼(인스타 · 유튜브 · 틱톡) — 숫자 없음(사용자 결정, 2026-12-01)
//   2단: 고른 플랫폼의 계정 — 숫자는 진행 중인 게시물 수(아래 "진행 중" 탭과 같은 기준). 진행 중인 게시물이 있는 계정 먼저. 다시 연결이 필요한 계정은 끝의 "다시 연결 필요 n"으로 접는다.
// 주소(?account=)로 계정을 기억하는 방식은 그대로 — 플랫폼 탭은 그 플랫폼의 첫 계정으로 가는 링크다.

const PLATFORM_ORDER: AutomationPlatformView[] = ["INSTAGRAM", "YOUTUBE", "TIKTOK"];

const href = (id: string) => `/post-automations?account=${id}`;

/** accounts는 서버가 정한 순서(기본 계정 먼저)를 유지하고, 그 안에서 진행 중 설정이 있는 계정을 앞으로 */
function orderAccounts(list: AccountView[]): AccountView[] {
  return list
    .map((a, i) => ({ a, i }))
    .sort((x, y) => Number(y.a.liveCount > 0) - Number(x.a.liveCount > 0) || x.i - y.i)
    .map((x) => x.a);
}

export function AccountPicker({ accounts, selectedAccountId }: { accounts: AccountView[]; selectedAccountId: string | null }) {
  const selected = accounts.find((a) => a.id === selectedAccountId) ?? null;
  const platform = selected?.platform ?? accounts[0]?.platform ?? "INSTAGRAM";
  const [showInactive, setShowInactive] = useState(false);

  const platforms = PLATFORM_ORDER.map((p) => {
    const list = accounts.filter((a) => a.platform === p);
    const active = orderAccounts(list.filter((a) => a.isActive));
    const inactive = list.filter((a) => !a.isActive);
    return { p, active, inactive, first: active[0] ?? inactive[0] ?? null };
  }).filter((x) => x.first);

  const current = platforms.find((x) => x.p === platform) ?? platforms[0];
  if (!current) return null;

  // 다시 연결이 필요한 계정을 고른 상태면 펼친 채로
  const inactiveOpen = showInactive || (!!selected && !selected.isActive);
  const accountTabs = [...current.active, ...(inactiveOpen ? current.inactive : [])];

  return (
    <div className="flex flex-col gap-2">
      <AccountTabs
        label="플랫폼"
        active={current.p}
        icon={(key) => <PlatformIcon platform={key as AutomationPlatformView} size={16} />}
        tabs={platforms.map((x) => ({ key: x.p, label: PLATFORM_NAME[x.p], href: href(x.first!.id) }))}
      />
      <AccountTabs
        label="계정"
        active={selectedAccountId ?? ""}
        tabs={accountTabs.map((a) => ({
          key: a.id,
          label: accountLabel(a.platform, a.name),
          count: a.liveCount,
          countLabel: `진행 중인 게시물 ${a.liveCount}개`,
          href: href(a.id),
        }))}
        extra={
          current.inactive.length > 0 && !(selected && !selected.isActive) ? (
            <button
              type="button"
              onClick={() => setShowInactive((v) => !v)}
              aria-expanded={inactiveOpen}
              className="inline-flex h-9 items-center gap-1 rounded-md px-3.5 text-sm whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground"
            >
              {inactiveOpen ? "다시 연결 필요 접기" : `다시 연결 필요 ${current.inactive.length}`}
              {inactiveOpen ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
            </button>
          ) : null
        }
      />
      <p className="text-xs text-muted-foreground">계정 옆 숫자는 진행 중인 게시물 수예요.</p>
    </div>
  );
}
