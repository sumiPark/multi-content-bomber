"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { NEXT_HASH, escapeSteps, inAppKind } from "@/lib/moa/in-app";

// 모아링크를 틱톡 앱 안 브라우저에서 열면 열자마자 외부 브라우저로 넘긴다.
// 틱톡만 한다(사용자 결정, 2026-12-02) — 인스타 · 카카오톡 등은 앱 안에서도 상품 링크가 열려 넘기면 흐름만 끊긴다.
// 순서 · 판별은 lib/moa/in-app.ts. 시도마다 잠깐 기다려, 페이지가 가려지면(다른 앱이 열림) 멈추고
// 그대로면(그 브라우저가 없음) 다음 순서로 간다. 다 안 되면 아래쪽에 안내를 띄운다
// (위쪽은 틱톡 아이폰이 "타사 페이지" 경고를 띄워 가린다 — 2026-12-02 실측).
// 안내는 안드로이드에서만 띄운다. 아이폰 틱톡은 사파리로 넘기기는 막지만 앱 안에서 상품 링크는 열린다(2026-12-02 실측) —
// 아이폰은 사파리로 못 넘기면 조용히 앱 안에 둔다. (아이폰 분기 문구는 다른 앱에서 막힘이 확인되면 다시 쓰려고 남겨 둔다)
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

interface Banner {
  ios: boolean;
  /** 앱 위쪽에 ··· 메뉴(브라우저에서 열기)가 있는지 — 아이폰 틱톡은 없다 */
  menu: boolean;
  /** 다시 시도할 방법이 있는지 */
  canRetry: boolean;
  /** 복사한 주소를 다른 브라우저에 붙여 넣어도 유입 경로가 이어지게 붙일 앱 이름 */
  via: string;
}

/** 주소 복사 — 앱 안 브라우저가 clipboard API를 막으면 예전 방식으로 */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

export function MoaEscape() {
  const [banner, setBanner] = useState<Banner | null>(null);
  const [copied, setCopied] = useState(false);
  const runRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const ua = navigator.userAgent;
    const standalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
    const kind = inAppKind(ua, standalone);
    if (kind !== "tiktok") {
      settle("none");
      return;
    }
    // 외부 브라우저에서 열릴 주소 — 지금 주소(캠페인 ?c= 유지) + 어느 앱에서 왔는지(?via=)
    const target = new URL(location.href);
    target.hash = "";
    target.searchParams.set("via", kind);
    const steps = escapeSteps(ua, target.toString(), kind);
    const ios = /iphone|ipad|ipod/i.test(ua);
    const info: Banner = { ios, menu: !(ios && kind === "tiktok"), canRetry: steps.length > 0, via: kind };
    const showBanner = () => {
      if (!ios) setBanner(info);
    };

    let active = false;
    let left = false;
    let i = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (r: EscapeResult) => {
      active = false;
      clearTimeout(timer);
      settle(r);
      if (r === "stayed") showBanner();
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
      else if (left) showBanner();
    };
    const onFocus = () => {
      if (left) showBanner();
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
    setBanner(null);
    runRef.current?.();
  }, []);

  const via = banner?.via;
  const copy = useCallback(async () => {
    const u = new URL(location.href);
    u.hash = "";
    if (via) u.searchParams.set("via", via);
    setCopied(await copyText(u.toString()));
  }, [via]);

  if (!banner) return null;
  const browser = banner.ios ? "사파리" : "브라우저";
  const guide = banner.menu
    ? `오른쪽 위 ··· 메뉴에서 '브라우저에서 열기'를 누르거나, 주소를 복사해 ${browser}에 붙여 넣어 주세요.`
    : `주소를 복사해 ${browser}에 붙여 넣어 주세요.`;
  const copyFirst = banner.ios;
  const copyButton = (
    <button
      key="copy"
      type="button"
      onClick={copy}
      className={
        copyFirst
          ? "rounded-md bg-background px-3 py-1.5 text-xs font-bold text-foreground"
          : "rounded-md border border-background/40 px-3 py-1.5 text-xs font-bold"
      }
    >
      {copied ? "복사했어요" : "주소 복사"}
    </button>
  );
  const retryButton = banner.canRetry ? (
    <button
      key="retry"
      type="button"
      onClick={retry}
      className={
        copyFirst
          ? "rounded-md border border-background/40 px-3 py-1.5 text-xs font-bold"
          : "rounded-md bg-background px-3 py-1.5 text-xs font-bold text-foreground"
      }
    >
      {browser}로 열기
    </button>
  ) : null;
  return (
    <div role="status" className="fixed inset-x-0 bottom-0 z-50 bg-foreground/95 px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] text-background shadow-lg">
      <div className="mx-auto flex max-w-md flex-col gap-2">
        <p className="text-sm font-bold">앱 안에서는 상품 페이지가 열리지 않을 수 있어요</p>
        <p className="text-xs opacity-80">{guide}</p>
        <div className="flex gap-2">
          {copyFirst ? [copyButton, retryButton] : [retryButton, copyButton]}
          <button type="button" onClick={() => setBanner(null)} className="ml-auto px-2 py-1.5 text-xs opacity-80">
            닫기
          </button>
        </div>
      </div>
    </div>
  );
}
