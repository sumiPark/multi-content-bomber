import { Check, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";

interface StepIndicatorProps {
  current: number;
  steps: { key: number; label: string }[];
  /**
   * 한 번이라도 들어간 가장 뒤 단계. 거기까지는 앞으로도 건너뛸 수 있다(2026-12-03) —
   * 사이 단계를 넘길 때 하는 일(업로드 · 캡션 저장)은 onJump 쪽에서 거친다.
   */
  furthest?: number;
  onJump?: (step: number) => void;
  /** 업로드 · 생성 · 등록 중에는 이동을 막는다. */
  disabled?: boolean;
  /** 지나온 단계라도 다시 봐야 하는 단계(예: 계정을 더해 캡션 칸이 빈 3단계) — 완료 체크 대신 주황 "확인 필요"(2026-12-03) */
  warnSteps?: number[];
}

// DESIGN.md — 설정 화면의 왼쪽 단계 목록. 1280px 미만에서는 가로로 스크롤되는 한 줄.
export function StepIndicator({
  current,
  steps,
  furthest = current,
  onJump,
  disabled,
  warnSteps = [],
}: StepIndicatorProps) {
  return (
    <nav aria-label="단계" className="min-w-0 lg:sticky lg:top-[76px]">
      <ol className="flex gap-1 overflow-x-auto lg:flex-col">
        {steps.map((s, i) => {
          // 지금 단계 뒤라도 들어갔던 단계면 끝낸 단계처럼 보이고 누를 수 있다
          const status =
            s.key === current
              ? "active"
              : s.key < current || s.key <= furthest
                ? "done"
                : "pending";
          const clickable = status === "done" && !!onJump && !disabled;
          const warn = status === "done" && warnSteps.includes(s.key);
          return (
            <li key={s.key} className="shrink-0">
              <button
                type="button"
                onClick={clickable ? () => onJump?.(s.key) : undefined}
                disabled={!clickable && status !== "active"}
                aria-current={status === "active" ? "step" : undefined}
                className={cn(
                  "flex h-10 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-sm font-medium whitespace-nowrap transition-colors",
                  status === "active" && "bg-brand-soft font-semibold text-primary",
                  status === "done" && (warn ? "text-warn" : "text-ink-2"),
                  status === "pending" && "text-muted-foreground",
                  clickable && "hover:bg-surface-2",
                  !clickable && status !== "active" && "cursor-default",
                )}
              >
                <span
                  className={cn(
                    "grid size-[22px] shrink-0 place-items-center rounded-full border text-xs tabular-nums",
                    status === "active" && "border-primary bg-primary text-primary-foreground",
                    status === "done" && (warn ? "border-warn bg-warn-soft text-warn" : "border-ok bg-ok-soft text-ok"),
                    status === "pending" && "border-line-strong",
                  )}
                >
                  {/* 건너뛰는 단계가 있어도 보이는 번호는 1부터 이어진다(key는 내부 번호) */}
                  {warn ? <TriangleAlert className="size-3" /> : status === "done" ? <Check className="size-3" /> : i + 1}
                </span>
                {s.label}
                {warn && <span className="text-xs font-normal">확인 필요</span>}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
