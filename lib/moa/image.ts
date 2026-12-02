// 모아링크 사진을 우리 주소(/_next/image)에서 줄여 보낸다 (클라이언트 · 서버 공용).
// 원본은 Supabase 저장소 moa 버킷 — 커버가 수 MB짜리 PNG라 휴대폰에서 무겁고, 아이폰 틱톡 앱 안에서는
// 저장소 주소의 사진이 안 뜨는 일이 있었다(2026-12-02). 우리 도메인에서 webp로 줄여 보내면 둘 다 줄어든다.
// moa 버킷 주소가 아니면(유튜브 썸네일 · 몰 상품 사진 등) 그대로 돌려준다.
// 허용 주소 · 화질 · 캐시는 next.config.ts images.

const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
const MOA_PREFIX = SUPABASE_URL ? `${SUPABASE_URL}/storage/v1/object/public/moa/` : null;

/** 작게 쓰는 사진(프로필 · 썸네일)과 화면 폭을 채우는 사진(커버 · 배경 · 카드). next.config 기본 폭 목록 안의 값이어야 한다 */
export const MOA_IMAGE_SMALL = 256;
export const MOA_IMAGE_LARGE = 1080;

export function moaImage(url: string, width: typeof MOA_IMAGE_SMALL | typeof MOA_IMAGE_LARGE): string {
  if (!MOA_PREFIX || !url.startsWith(MOA_PREFIX) || /\.svg($|\?)/i.test(url)) return url;
  return `/_next/image?url=${encodeURIComponent(url)}&w=${width}&q=75`;
}
