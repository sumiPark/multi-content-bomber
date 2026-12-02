"use client";

import { useEffect } from "react";

// 시험용(지울 예정) — 틱톡 앱 브라우저에서 외부 브라우저로 넘기는 방법을 하나씩 눌러 본다.
// 링크를 직접 누르는 것과 스크립트로 넘기는 것을 틱톡이 다르게 막을 수 있어 둘 다 둔다.

const TIKTOK_RE = /musical_ly|trill|bytedancewebview|tiktok/i;

interface Way {
  id: string;
  label: string;
  url: (target: string) => string;
}

function hostPath(target: string): string {
  return target.replace(/^https?:\/\//, "");
}

const ANDROID: Way[] = [
  { id: "a1", label: "크롬으로 열기", url: (t) => `intent://${hostPath(t)}#Intent;scheme=https;package=com.android.chrome;end` },
  { id: "a2", label: "삼성 인터넷으로 열기", url: (t) => `intent://${hostPath(t)}#Intent;scheme=https;package=com.sec.android.app.sbrowser;end` },
  {
    id: "a3",
    label: "기본 브라우저로 열기",
    url: (t) => `intent://${hostPath(t)}#Intent;scheme=https;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;end`,
  },
];

const IOS: Way[] = [
  { id: "i1", label: "사파리로 열기", url: (t) => `x-safari-${t}` },
  { id: "i2", label: "크롬으로 열기", url: (t) => t.replace(/^https:\/\//, "googlechromes://") },
];

const ALL = [...ANDROID, ...IOS];

export function TiktokEscapeTest({ ua, target, opened, auto }: { ua: string; target: string; opened: string | null; auto: string | null }) {
  const low = ua.toLowerCase();
  const os = /iphone|ipad|ipod/.test(low) ? "ios" : low.includes("android") ? "android" : "other";
  const inTiktok = TIKTOK_RE.test(ua);
  const ways = os === "ios" ? IOS : os === "android" ? ANDROID : ALL;
  const autoWay = inTiktok ? ALL.find((w) => w.id === auto) : undefined;
  const openedWay = opened ? ALL.find((w) => opened.startsWith(w.id)) : undefined;

  // ?auto=a1 처럼 열면 페이지를 열자마자 그 방법으로 넘겨 본다(틱톡 안에서만)
  useEffect(() => {
    if (autoWay) window.location.href = autoWay.url(`${target}?opened=${autoWay.id}-auto`);
  }, [autoWay, target]);

  return (
    <div className="mx-auto max-w-md space-y-5 px-5 py-8">
      <div>
        <h1 className="text-lg font-bold">외부 브라우저 열기 시험</h1>
        <p className="mt-1 text-sm text-muted-foreground">시험용 페이지예요. 결과 확인 뒤 지워요.</p>
      </div>

      <div className="rounded-lg border p-4 text-sm">
        <p>
          지금 위치: <b>{inTiktok ? "틱톡 앱 안" : "틱톡 밖(외부 브라우저 등)"}</b>
        </p>
        {opened && (
          <p className="mt-2 font-bold text-primary">
            성공 — 「{openedWay?.label ?? opened}」{opened.endsWith("-auto") ? "(열자마자 자동)" : opened.endsWith("-js") ? "(스크립트)" : "(링크)"}로 열렸어요.
          </p>
        )}
        {autoWay && <p className="mt-2 text-destructive">열자마자 「{autoWay.label}」로 넘기는 중이에요. 2초 뒤에도 이 화면이면 막힌 거예요.</p>}
      </div>

      <section className="space-y-2">
        <h2 className="text-sm font-bold">① 링크를 직접 눌러 보기</h2>
        {ways.map((w) => (
          <a key={w.id} href={w.url(`${target}?opened=${w.id}`)} className="block rounded-lg border px-4 py-3 text-sm font-medium active:bg-muted">
            {w.label} <span className="text-xs text-muted-foreground">({w.id})</span>
          </a>
        ))}
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-bold">② 스크립트로 넘겨 보기</h2>
        {ways.map((w) => (
          <button
            key={w.id}
            type="button"
            onClick={() => {
              window.location.href = w.url(`${target}?opened=${w.id}-js`);
            }}
            className="block w-full rounded-lg border px-4 py-3 text-left text-sm font-medium active:bg-muted"
          >
            {w.label} <span className="text-xs text-muted-foreground">({w.id}-js)</span>
          </button>
        ))}
      </section>

      <section className="space-y-1 text-xs text-muted-foreground">
        <h2 className="text-sm font-bold text-foreground">③ 열자마자 자동으로 넘기기</h2>
        <p>아래 주소를 틱톡에서 새로 열어 보세요. 이 페이지 안에서 누르면 틱톡이 막으니 따로 열어야 해요.</p>
        {ways.map((w) => (
          <p key={w.id} className="break-all">
            {target}?auto={w.id} — {w.label}
          </p>
        ))}
      </section>

      <p className="break-all text-xs text-muted-foreground">{ua}</p>
    </div>
  );
}
