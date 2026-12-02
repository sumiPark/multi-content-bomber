import type { NextConfig } from "next";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "");

const nextConfig: NextConfig = {
  // 모아링크 사진을 우리 주소에서 줄여 보낸다(lib/moa/image.ts). 원본은 Supabase moa 버킷만 허용.
  // 올린 파일은 이름이 매번 새 UUID라 내용이 바뀌지 않아 캐시를 길게(31일) 둔다 — 줄이기 횟수도 줄어든다.
  images: {
    remotePatterns: supabaseUrl ? [new URL(`${supabaseUrl}/storage/v1/object/public/moa/**`)] : [],
    qualities: [75],
    minimumCacheTTL: 2678400,
  },
  async rewrites() {
    if (!supabaseUrl) return [];
    return [
      // TikTok 게시용 영상 주소(lib/platforms/tiktok-business.ts의 tiktokMediaUrl).
      // TikTok은 소유 인증한 도메인의 주소만 가져가서, Supabase 서명 주소를 우리 도메인으로 받아 그대로 전달한다
      // (리다이렉트가 아니라 대신 받아 넘김). 서명 token이 있어야만 맞으므로 열리는 범위는 서명 주소와 같다.
      {
        source: "/tiktok-media/:path*",
        has: [{ type: "query", key: "token", value: "(?<token>.+)" }],
        destination: `${supabaseUrl}/storage/v1/object/sign/:path*?token=:token`,
      },
    ];
  },
};

export default nextConfig;
