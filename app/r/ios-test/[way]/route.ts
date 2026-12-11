// 임시 시험 페이지(2026-12-11) — 아이폰 인스타 앱 안에서 쇼핑몰을 사파리로 넘길 수 있는지 확인한다.
// 쇼핑몰 상품 페이지가 아이폰 인스타 안에서 "safari에서 이용해주세요" 검은 화면을 띄우는데, 쇼핑몰 코드는 바꿀 수 없어
// DM 버튼 링크(/r/[code])에서 먼저 넘길 수 있는지 본다. 실제 DM 링크는 이 페이지를 쓰지 않는다. 시험이 끝나면 지운다.
//   /r/ios-test/1  인스타의 외부 브라우저 열기 주소(instagram://extbrowser) — 공식 문서에 없음
//   /r/ios-test/2  사파리로 여는 주소(x-safari-https, iOS 17부터)
// 열리면 자동으로 한 번 시도하고, 안 넘어가면 같은 방법을 버튼으로 다시 시도하게 한다.

const TARGET = "https://www.cuma.co.kr/product/27303";
const WAYS: Record<string, string> = {
  "1": `instagram://extbrowser/?url=${encodeURIComponent(TARGET)}`,
  "2": `x-safari-${TARGET}`,
};

function page(way: string, href: string): string {
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>사파리 열기 시험 ${way}</title>
<style>
  body { margin: 0; padding: 40px 20px; font: 17px/1.6 -apple-system, sans-serif; color: #1a1f27; background: #fff; text-align: center; }
  h1 { font-size: 20px; margin: 0 0 24px; }
  #result { font-size: 20px; font-weight: 700; margin: 0 0 24px; word-break: keep-all; }
  a { display: block; padding: 16px; border-radius: 10px; background: #1d6bff; color: #fff; font-weight: 700; text-decoration: none; }
  #env { margin-top: 32px; font-size: 14px; color: #667085; word-break: break-all; }
  [hidden] { display: none; }
</style>
</head>
<body>
<h1>사파리 열기 시험 ${way}</h1>
<p id="result" aria-live="polite">자동으로 넘기는 중이에요…</p>
<a id="open" href="${href}" hidden>버튼으로 열어 보기</a>
<p id="env"></p>
<script>
(function () {
  var ua = navigator.userAgent;
  var result = document.getElementById("result");
  var button = document.getElementById("open");
  var ios = /OS (\\d+[_\\d]*) like Mac/.exec(ua);
  var insta = /Instagram ([\\d.]+)/.exec(ua);
  document.getElementById("env").textContent =
    "iOS " + (ios ? ios[1].replace(/_/g, ".") : "아님") + " · 인스타 " + (insta ? insta[1] : "아님");
  if (!ios || !insta) {
    result.textContent = "아이폰 인스타 앱 안에서 열어 주세요.";
    return;
  }
  var how = "자동";
  var timer = 0;
  function wait() {
    clearTimeout(timer);
    timer = setTimeout(function () {
      if (document.hidden) return;
      result.textContent = how === "자동" ? "자동으로는 넘어가지 않았어요. 아래 버튼을 눌러 주세요." : "버튼으로도 넘어가지 않았어요.";
      button.hidden = false;
    }, 3000);
  }
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) return;
    clearTimeout(timer);
    result.textContent = how + "으로 넘어갔다가 돌아왔어요.";
    button.hidden = false;
  });
  button.addEventListener("click", function () {
    how = "버튼";
    result.textContent = "버튼으로 넘기는 중이에요…";
    wait();
  });
  wait();
  location.href = button.href;
})();
</script>
</body>
</html>`;
}

export async function GET(_request: Request, ctx: { params: Promise<{ way: string }> }) {
  const { way } = await ctx.params;
  const href = Object.hasOwn(WAYS, way) ? WAYS[way] : null;
  if (!href) return new Response("없는 시험 주소예요.", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  return new Response(page(way, href), {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}
