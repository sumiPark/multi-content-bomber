import type { Metadata } from "next";
import { headers } from "next/headers";
import { TiktokEscapeTest } from "./tiktok-escape-test";

// 시험용(지울 예정) — 틱톡 앱 브라우저에서 외부 브라우저로 바로 넘기는 방법 중 무엇이 통하는지 폰에서 눌러 본다.
// moa.cuma.co.kr/zz-tiktok-test (proxy가 /m/zz-tiktok-test로 넘김). 정적 경로라 [slug]보다 먼저 잡힌다.

export const metadata: Metadata = { title: "외부 브라우저 열기 시험", robots: { index: false, follow: false } };

interface Props {
  searchParams: Promise<{ opened?: string; auto?: string }>;
}

export default async function TiktokEscapeTestPage({ searchParams }: Props) {
  const sp = await searchParams;
  const h = await headers();
  const ua = h.get("user-agent") ?? "";
  const host = h.get("host") ?? "moa.cuma.co.kr";
  // moa 도메인이면 /zz-tiktok-test, 앱 도메인이면 /m/zz-tiktok-test
  const path = host.split(":")[0] === "moa.cuma.co.kr" ? "/zz-tiktok-test" : "/m/zz-tiktok-test";
  const target = `https://${host}${path}`;
  return (
    <main data-moa-root className="min-h-dvh bg-background">
      <style>{`body:has([data-moa-root]) > footer { display: none; }`}</style>
      <TiktokEscapeTest ua={ua} target={target} opened={sp.opened ?? null} auto={sp.auto ?? null} />
    </main>
  );
}
