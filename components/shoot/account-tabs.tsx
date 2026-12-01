import type { ReactNode } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";

// 직접 촬영 화면의 계정 탭 — 주소(?account=)로 구분해 새로 고침 · 링크 공유해도 그 계정. 계정이 많으면 탭 줄만 가로로 넘긴다.

export interface AccountTab {
  key: string;
  label: string;
  /** 없으면 숫자를 붙이지 않는다 */
  count?: number;
  /** 숫자의 뜻(마우스를 올리면 · 화면 읽기) — 예: "진행 중인 게시물 3개" */
  countLabel?: string;
  href: string;
}

export function AccountTabs({
  tabs,
  active,
  label,
  icon,
  extra,
}: {
  tabs: AccountTab[];
  active: string;
  label: string;
  /** 탭 이름 앞 아이콘(키별) — 댓글 · DM 자동화의 플랫폼 탭 */
  icon?: (key: string) => ReactNode;
  /** 탭 줄 끝에 붙는 칸 — 댓글 · DM 자동화의 "다시 연결 필요" 펼치기 */
  extra?: ReactNode;
}) {
  return (
    <nav className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0" aria-label={label}>
      <div className="inline-flex rounded-lg border bg-surface-2 p-1">
        {tabs.map((t) => (
          <Link
            key={t.key}
            href={t.href}
            aria-current={active === t.key ? "page" : undefined}
            className={cn(
              "inline-flex h-9 items-center gap-1.5 rounded-md px-3.5 text-sm whitespace-nowrap transition-colors",
              active === t.key ? "bg-card font-semibold text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {icon?.(t.key)}
            {t.label}
            {t.count !== undefined && (
              <span
                title={t.countLabel}
                aria-label={t.countLabel}
                className={cn("text-xs font-medium tabular-nums", active === t.key ? "text-primary" : "text-muted-foreground")}
              >
                {t.count}
              </span>
            )}
          </Link>
        ))}
        {extra}
      </div>
    </nav>
  );
}
