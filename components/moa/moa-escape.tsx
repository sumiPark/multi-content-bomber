"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { NEXT_HASH, escapeSteps, inAppKind } from "@/lib/moa/in-app";

// 모아링크를 앱 안 브라우저(틱톡 · 인스타 · 카카오톡 등)에서 열면 열자마자 외부 브라우저로 넘긴다.
// 순서 · 판별은 lib/moa/in-app.ts. 시도마다 잠깐 기다려, 페이지가 가려지면(다른 앱이 열림) 멈추고
// 그대로면(그 브라우저가 없음) 다음 순서로 간다. 다 안 되면 위쪽에 "브라우저에서 열기" 안내를 띄운다.
// 방문 기록(moa-tracker)은 결과를 기다렸다가, 외부로 넘어갔으면 앱 안에서는 기록하지 않는다(두 번 세지 않게).

export type EscapeResult = "none" | "left" | "stayed";

let resolveSettled: ((r: EscapeResult) => void) | null = null;
const settled = new Promise<EscapeResult>((r) => {
  resolveSettled = r;
});
function settle(r: EscapeResult) {
  resolveSettled?.(r);
  resolveSettled = null;
}

/** 외부 브라우저 넘기기 결과 — 방문 기록이 기다린다 */
export function whenEscapeSettled(): Promise<EscapeResult> {
  return settled;
}

const WAIT_MS = 1800;

export function MoaEscape() {
  const [banner, setBanner] = useState(false);
  const [copied, setCopied] = useState(false);
  const runRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const ua = navigator.userAgent;
    const standalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
    const kind = inAppKind(ua, standalone);
    if (!kind) {
      settle("none");
      return;
    }
    // 외부 브라우저에서 열릴 주소 — 지금 주소(캠페인 ?c= 유지) + 어느 앱에서 왔는지(?via=)
    const target = new URL(location.href);
    target.hash = "";
    target.searchParams.set("via", kind);
    const steps = escapeSteps(ua, target.toString(), kind);

    let active = false;
    let left = false;
    let i = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (r: EscapeResult) => {
      active = false;
      clearTimeout(timer);
      settle(r);
      if (r === "stayed") setBanner(true);
    };
    const next = () => {
      if (!active) return;
      if (i >= steps.length) return finish("stayed");
      const href = steps[i++];
      timer = setTimeout(next, WAIT_MS);
      window.location.href = href;
    };
    const run = () => {
      i = 0;
      active = true;
      left = false;
      next();
    };
    // 다른 앱이 열려 페이지가 가려지면 성공으로 보고 멈춘다(이어서 다른 브라우저가 또 열리지 않게)
    const onLeave = () => {
      if (!active) return;
      left = true;
      finish("left");
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") onLeave();
      // 외부로 넘어갔다가 앱으로 돌아오면 안내를 보여 준다(앱 안에서는 다시 막힐 수 있어서)
      else if (left) setBanner(true);
    };
    const onFocus = () => {
      if (left) setBanner(true);
    };
    // 없는 브라우저 — 앱이 S.browser_fallback_url(같은 페이지 + #moa-next)을 열어 주면 바로 다음으로
    const onHash = () => {
      if (location.hash !== NEXT_HASH) return;
      history.replaceState(null, "", location.pathname + location.search);
      if (!active) return;
      clearTimeout(timer);
      next();
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onLeave);
    window.addEventListener("blur", onLeave);
    window.addEventListener("focus", onFocus);
    window.addEventListener("hashchange", onHash);
    runRef.current = run;
    // 그리기가 끝난 뒤 시작한다(안내 띠가 필요하면 바로 보이게)
    const start = setTimeout(run, 0);

    return () => {
      clearTimeout(start);
      clearTimeout(timer);
      active = false;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onLeave);
      window.removeEventListener("blur", onLeave);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("hashchange", onHash);
      runRef.current = null;
    };
  }, []);

  const retry = useCallback(() => {
    setBanner(false);
    runRef.current?.();
  }, []);

  const copy = useCallback(async () => {
    const u = new URL(location.href);
    u.hash = "";
    try {
      await navigator.clipboard.writeText(u.toString());
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }, []);

  if (!banner) return null;
  return (
    <div role="status" className="fixed inset-x-0 top-0 z-50 bg-foreground/95 px-4 py-3 text-background shadow-lg">
      <div className="mx-auto flex max-w-md flex-col gap-2">
        <p className="text-sm font-bold">앱 안에서는 상품 페이지가 열리지 않을 수 있어요</p>
        <p className="text-xs opacity-80">오른쪽 위 ··· 메뉴에서 &lsquo;브라우저에서 열기&rsquo;를 누르거나, 주소를 복사해 브라우저에 붙여 넣어 주세요.</p>
        <div className="flex gap-2">
          <button type="button" onClick={retry} className="rounded-md bg-background px-3 py-1.5 text-xs font-bold text-foreground">
            브라우저로 열기
          </button>
          <button type="button" onClick={copy} className="rounded-md border border-background/40 px-3 py-1.5 text-xs font-bold">
            {copied ? "복사했어요" : "주소 복사"}
          </button>
          <button type="button" onClick={() => setBanner(false)} className="ml-auto px-2 py-1.5 text-xs opacity-80">
            닫기
          </button>
        </div>
      </div>
    </div>
  );
}
