"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { AccountTabs } from "@/components/shoot/account-tabs";
import { PlatformIcon } from "@/components/ui/platform-icon";
import { cn } from "@/lib/utils";
import { PLATFORM_NAME, accountLabel, type AccountView, type AutomationPlatformView } from "./types";

// 댓글 · DM 자동화의 계정 고르기 — 계정이 많아(2026-12-01 기준 17개) 한 줄 탭에서 찾기 어려워 두 단으로 나눴다.
//   1단: 플랫폼(인스타 · 유튜브 · 틱톡) — 숫자 없음(사용자 결정, 2026-12-01)
//   2단: 고른 플랫폼의 계정 — 숫자는 진행 중인 게시물 수(아래 "진행 중" 탭과 같은 기준). 진행 중인 게시물이 있는 계정 먼저. 다시 연결이 필요한 계정은 탭 줄 옆 "다시 연결 필요 n" 펼침 목록(참고용)으로 뺐다(사용자 요청).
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

  const platforms = PLATFORM_ORDER.map((p) => {
    const list = accounts.filter((a) => a.platform === p);
    const active = orderAccounts(list.filter((a) => a.isActive));
    const inactive = list.filter((a) => !a.isActive);
    return { p, active, inactive, first: active[0] ?? inactive[0] ?? null };
  }).filter((x) => x.first);

  const current = platforms.find((x) => x.p === platform) ?? platforms[0];
  if (!current) return null;

  // 다시 연결이 필요한 계정은 탭에 넣지 않는다 — 고른 상태일 때만 어떤 계정인지 보이게 탭 끝에 붙인다
  const accountTabs = selected && !selected.isActive && selected.platform === current.p ? [...current.active, selected] : current.active;

  return (
    <div className="flex flex-col gap-2">
      <AccountTabs
        label="플랫폼"
        active={current.p}
        icon={(key) => <PlatformIcon platform={key as AutomationPlatformView} size={16} />}
        tabs={platforms.map((x) => ({ key: x.p, label: PLATFORM_NAME[x.p], href: href(x.first!.id) }))}
      />
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 max-w-full">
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
          />
        </div>
        {current.inactive.length > 0 && <InactiveList accounts={current.inactive} selectedAccountId={selectedAccountId} />}
      </div>
      <p className="text-xs text-muted-foreground">계정 옆 숫자는 진행 중인 게시물 수예요.</p>
    </div>
  );
}

// "다시 연결 필요 n" — 참고용 목록. 누르면 아래로 펼쳐지고, 바깥을 누르거나 Esc로 닫힌다.
// 계정을 누르면 그 계정의 기존 설정을 볼 수 있고, 다시 연결은 계정 연동에서 한다.
function InactiveList({ accounts, selectedAccountId }: { accounts: AccountView[]; selectedAccountId: string | null }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="true"
        className="inline-flex h-[46px] items-center gap-1 rounded-lg border bg-card px-3.5 text-sm whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground"
      >
        다시 연결 필요 {accounts.length}
        <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className="absolute top-full left-0 z-30 mt-1 w-64 rounded-lg border bg-card p-1 shadow-[0_8px_24px_rgb(16_24_40/.12),0_2px_6px_rgb(16_24_40/.08)]">
          <p className="px-3 pt-2 pb-1 text-xs text-muted-foreground">토큰이 만료돼 지금은 자동화를 켤 수 없는 계정이에요.</p>
          <ul>
            {accounts.map((a) => (
              <li key={a.id}>
                <Link
                  href={href(a.id)}
                  onClick={() => setOpen(false)}
                  aria-current={a.id === selectedAccountId ? "page" : undefined}
                  className={cn(
                    "flex h-9 items-center justify-between gap-2 rounded-md px-3 text-sm hover:bg-surface-2",
                    a.id === selectedAccountId ? "font-semibold text-foreground" : "text-ink-2",
                  )}
                >
                  <span className="truncate">{accountLabel(a.platform, a.name)}</span>
                  {a.liveCount > 0 && (
                    <span className="text-xs text-muted-foreground tabular-nums" title={`진행 중인 게시물 ${a.liveCount}개`}>
                      {a.liveCount}
                    </span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
          <div className="mt-1 border-t px-3 py-2">
            <Link href="/accounts" className="text-xs font-semibold text-primary hover:underline">
              계정 연동에서 다시 연결하기
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
