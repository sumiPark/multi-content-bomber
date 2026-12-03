"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

// 진행 중인 일(수집 · 편집 · 후보 만들기)이 있는 화면을 일정 간격으로 새로 고친다 — 직접 새로 고치지 않아도 결과가 뜨게.
// active가 false면 아무것도 하지 않는다. 다른 탭을 보고 있을 때(화면이 가려졌을 때)는 건너뛴다(2026-12-01 —
// 새로 고칠 때마다 레이아웃까지 서버에서 다시 그려서).
// stopAfterSeconds — 진행 상태를 화면이 모르는 일(수집 요청 등)은 정한 시간만 새로 고치고 멈춘다(2026-12-03).
export function AutoRefresh({
  active,
  seconds = 30,
  stopAfterSeconds,
}: {
  active: boolean;
  seconds?: number;
  stopAfterSeconds?: number;
}) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const started = Date.now();
    const t = setInterval(() => {
      if (stopAfterSeconds && Date.now() - started > stopAfterSeconds * 1000) {
        clearInterval(t);
        return;
      }
      if (!document.hidden) router.refresh();
    }, seconds * 1000);
    return () => clearInterval(t);
  }, [active, seconds, stopAfterSeconds, router]);
  return null;
}
