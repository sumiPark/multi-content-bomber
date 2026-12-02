// 앱 안 브라우저 판별 · 외부 브라우저로 넘기는 주소 (클라이언트 · 서버 공용, 서버 전용 모듈을 넣지 않는다).
// 틱톡 앱 브라우저는 첫 페이지에서 링크를 한 번 더 누르면 "브라우저에서 이 링크 열기" 화면으로 막는다(2026-12-02 실측).
// 그래서 모아링크를 틱톡 앱 안에서 열면 열자마자 외부 브라우저로 넘긴다(components/moa/moa-escape.tsx — 틱톡만, 사용자 결정 2026-12-02).
// 다른 앱 판별은 유입 경로 집계(detectSource)에 쓴다. 순서는 다른 앱에 다시 넓힐 때도 그대로 쓴다.
//   안드로이드: 삼성 인터넷 → 네이버 웨일 → 크롬 → 기본 브라우저 (없으면 다음)
//   아이폰:     사파리 → 기본 브라우저(카카오톡 · 라인이 주는 "외부 브라우저로 열기"). 아이폰 틱톡은 둘 다 막혀 주소 복사 안내만
// 사용자 결정 순서(2026-12-02). 바꾸기 전에 사용자에게 묻는다.

// 유입 경로 값(moa_events.source)과 같은 이름. 앞에 있는 것부터 본다(스레드 브라우저 정보에 Instagram이 섞일 수 있어 스레드 먼저).
const APPS: [string, RegExp][] = [
  ["tiktok", /musical_ly|trill_|bytedancewebview|tiktok/i],
  ["threads", /Barcelona|Threads/i],
  ["instagram", /Instagram/i],
  ["facebook", /FBAN|FBAV|FB_IAB/i],
  ["kakao", /KAKAOTALK/i],
  ["naver", /NAVER\(inapp/i],
  ["line", /\bLine\//],
  ["band", /\bBAND\//],
  ["daum", /DaumApps/i],
  ["everytime", /everytimeApp/i],
  ["x", /Twitter/i],
];

const VIA_VALUES = new Set([...APPS.map(([k]) => k), "app"]);

/** 이름이 알려진 앱 안 브라우저면 그 앱 이름 */
export function inAppSource(ua: string | null): string | null {
  const u = ua ?? "";
  for (const [key, re] of APPS) if (re.test(u)) return key;
  return null;
}

/**
 * 앱 안 브라우저면 앱 이름, 이름을 모르는 앱이면 "app", 일반 브라우저면 null.
 * 안드로이드는 WebView 표시(; wv)), 아이폰은 Safari 표시가 없는 것으로 이름 모를 앱을 가린다
 * (아이폰 크롬 · 파이어폭스 · 엣지 · 웨일도 Safari 표시가 있다). 홈 화면에 추가한 웹앱(standalone)은 제외.
 */
export function inAppKind(ua: string, standalone = false): string | null {
  const named = inAppSource(ua);
  if (named) return named;
  const low = ua.toLowerCase();
  if (low.includes("android")) return /; wv\)/.test(low) ? "app" : null;
  if (/iphone|ipad|ipod/.test(low)) return !standalone && !/safari\//.test(low) ? "app" : null;
  return null;
}

/** 외부 브라우저로 넘긴 뒤 붙는 ?via= 값 정리 — 알려진 이름만 */
export function cleanVia(v: string | null | undefined): string | null {
  return v && VIA_VALUES.has(v) ? v : null;
}

/** 없는 브라우저를 시도했을 때 앱이 대신 열어 주는 주소의 꼬리표 — 이걸 받으면 다음 순서로 넘어간다 */
export const NEXT_HASH = "#moa-next";

/**
 * 외부 브라우저로 넘기는 주소들(시도할 순서대로). url은 #이 없는 https 주소.
 * 안드로이드 intent에는 S.browser_fallback_url로 같은 페이지 + NEXT_HASH를 넣는다 —
 * 그 브라우저가 없을 때 이걸 따르는 앱은 플레이스토어 대신 같은 페이지에 머물러 바로 다음 순서로 넘어간다.
 */
export function escapeSteps(ua: string, url: string, kind: string): string[] {
  const low = ua.toLowerCase();
  const hostPath = url.replace(/^https?:\/\//, "");
  if (low.includes("android")) {
    const fallback = `S.browser_fallback_url=${encodeURIComponent(url + NEXT_HASH)};`;
    const withPackage = (pkg: string) => `intent://${hostPath}#Intent;scheme=https;package=${pkg};${fallback}end`;
    const steps: string[] = [];
    // 삼성 폰이 아니면 삼성 인터넷은 없는 것으로 보고 건너뛴다
    if (/sm-|samsung|galaxy/.test(low)) steps.push(withPackage("com.sec.android.app.sbrowser"));
    steps.push(withPackage("com.naver.whale"));
    steps.push(withPackage("com.android.chrome"));
    steps.push(`intent://${hostPath}#Intent;scheme=https;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;${fallback}end`);
    return steps;
  }
  if (/iphone|ipad|ipod/.test(low)) {
    const steps: string[] = [];
    // 사파리로 바로 여는 주소는 iOS 17부터. 아이폰 틱톡은 자동 · 직접 누르기 모두 막아서(2026-12-02 실측) 시도하지 않고
    // 바로 안내(주소 복사 → 사파리에 붙여 넣기, 실측 성공)를 띄운다.
    const major = Number(/os (\d+)_/.exec(low)?.[1] ?? 0);
    if (major >= 17 && kind !== "tiktok") steps.push(`x-safari-${url}`);
    // 기본 브라우저 — 앱이 주는 "외부 브라우저로 열기"가 있을 때만
    if (kind === "kakao") steps.push(`kakaotalk://web/openExternal?url=${encodeURIComponent(url)}`);
    if (kind === "line") steps.push(`${url}${url.includes("?") ? "&" : "?"}openExternalBrowser=1`);
    return steps;
  }
  return [];
}
