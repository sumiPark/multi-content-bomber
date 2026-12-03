// 세 몰 설정 — 오늘과일(cuma) · 쿠마마켓(cm) · 리유코스메틱(ru).
// 세 몰은 같은 백엔드(fshop)의 공개 상품 API를 쓰고 몰 코드만 다르다. 주소는 shops 테이블(0025)에도
// 있지만, 워커가 DB 없이 --dry-run으로도 돌 수 있게 코드에 같은 값을 둔다.

export type ShopCode = "cuma" | "cm" | "ru";
// FOOD(식품) = 오늘과일의 채소 · 수산 · 축산 · 식품 (2026-11-10 — 오늘과일 전체 카테고리 수집)
export type ProductKind = "FRUIT" | "FOOD" | "COSMETIC" | "HEALTH_FOOD" | "CLOTHING" | "OTHER";

export interface ShopConfig {
  code: ShopCode;
  name: string;
  apiBase: string;
  siteBase: string;
}

export const SHOPS: Record<ShopCode, ShopConfig> = {
  cuma: {
    code: "cuma",
    name: "오늘과일",
    apiBase: "https://service.cuma.co.kr",
    siteBase: "https://www.cuma.co.kr",
  },
  cm: {
    code: "cm",
    name: "쿠마마켓",
    apiBase: "https://service.cumamarket.co.kr",
    siteBase: "https://www.cumamarket.co.kr",
  },
  ru: {
    code: "ru",
    name: "리유코스메틱",
    apiBase: "https://prod.service.reucosmetic.com",
    siteBase: "https://www.reucosmetic.com",
  },
};

export const SHOP_CODES = Object.keys(SHOPS) as ShopCode[];

export const KIND_LABEL: Record<ProductKind, string> = {
  FRUIT: "과일",
  FOOD: "식품",
  COSMETIC: "화장품",
  HEALTH_FOOD: "건기식",
  CLOTHING: "의류",
  OTHER: "기타",
};

// 카테고리를 처음 발견했을 때의 기본값 (2026-11-03 사용자 확정). 이후엔 상품 화면에서 바꾼 값을 유지한다.
//   @fruit_cuma  → 오늘과일 전체 (2026-11-10: 과일만이 아니라 채소 · 수산 · 축산 · 식품까지)
//   @joongdi     → 리유 화장품 + 건기식(쿠마마켓 식품 · 리유 건강식품)
//   @jjoonb      → 리유 화장품
//   @jior_joong  → 리유 의류 (라이프스타일 > 의류)
// 오늘과일은 몰 전체를 모으되(새 최상위 카테고리도 자동 수집), 과일 외는 식품 종류로 분석한다.
// 쿠마마켓 "식품"은 하위 분류가 없어 일반 식품이 섞인다 — 건기식인지는 분석이 판정한다.
// 이름으로 맞추는 이유: 카테고리 id는 몰마다 따로 매겨져 의미를 알기 어렵고, 이름이 사람이 확인한 기준이다.
const DEFAULT_RULES: Record<ShopCode, { name: string; kind: ProductKind }[]> = {
  cuma: [
    { name: "과일", kind: "FRUIT" },
    { name: "채소", kind: "FOOD" },
    { name: "수산", kind: "FOOD" },
    { name: "축산", kind: "FOOD" },
    { name: "식품", kind: "FOOD" },
    // 식품 > 건강식품 — 건기식 표기가 있는지는 분석이 판정한다(없으면 일반 식품으로 쓴다)
    { name: "건강식품", kind: "HEALTH_FOOD" },
  ],
  cm: [{ name: "식품", kind: "HEALTH_FOOD" }],
  ru: [
    { name: "클렌저", kind: "COSMETIC" },
    { name: "토너/미스트", kind: "COSMETIC" },
    { name: "세럼/앰플", kind: "COSMETIC" },
    { name: "크림", kind: "COSMETIC" },
    { name: "아이케어", kind: "COSMETIC" },
    { name: "메이크업", kind: "COSMETIC" },
    { name: "스페셜라인", kind: "COSMETIC" },
    { name: "베이비/키즈", kind: "COSMETIC" },
    { name: "건강식품", kind: "HEALTH_FOOD" },
    { name: "의류", kind: "CLOTHING" },
  ],
};

/**
 * 새로 발견한 카테고리의 기본 수집 여부 · 종류. 자기 규칙이 없으면 부모 값을 물려받는다.
 * (부모 값은 호출 쪽에서 트리 위에서부터 계산해 넘긴다.)
 */
export function defaultCategoryRule(
  shop: ShopCode,
  name: string,
  parent: { collect: boolean; kind: ProductKind | null } | null,
): { collect: boolean; kind: ProductKind | null } {
  const rule = DEFAULT_RULES[shop].find((r) => r.name === name.trim());
  if (rule) return { collect: true, kind: rule.kind };
  if (parent) return parent;
  // 오늘과일은 몰 전체를 쓴다 — 나중에 생긴 최상위 카테고리도 식품으로 모은다
  return shop === "cuma" ? { collect: true, kind: "FOOD" } : { collect: false, kind: null };
}

// 상세 이미지가 이 몰의 이 상품 자산인지 — 엉뚱한 외부 URL을 내려받아 AI에 보내지 않게.
const ASSET_PREFIXES = [
  "https://s3.ap-northeast-2.amazonaws.com/cumamarket.co.kr/resources/",
  "https://d35hpmlkzr3qpx.cloudfront.net/",
  "https://dsvf2lcz6s8aj.cloudfront.net/",
];

// 예전 상품은 몰 코드 없이 올라가 있다 (2026-11-03 확인):
//   오늘과일 .../cuma.co.kr/resources/products/{id}/productImages/...
//   쿠마마켓 .../cumamarket.co.kr/resources/products/{id}/{detailImage|productImages}/...
// 리유는 예전 경로가 없다(판매 · 품절 상품 284개 모두 ru/products/).
const LEGACY_PREFIXES: Partial<Record<ShopCode, string>> = {
  cuma: "https://s3.ap-northeast-2.amazonaws.com/cuma.co.kr/resources/products/",
  cm: "https://s3.ap-northeast-2.amazonaws.com/cumamarket.co.kr/resources/products/",
};

export function isShopAsset(url: string, shop: ShopCode, productId?: number): boolean {
  const legacy = LEGACY_PREFIXES[shop];
  if (legacy && url.startsWith(legacy)) {
    return productId == null || url.slice(legacy.length).startsWith(`${productId}/`);
  }
  const prefix = ASSET_PREFIXES.find((p) => url.startsWith(p));
  if (!prefix) return false;
  const rest = url.slice(prefix.length);
  if (!rest.startsWith(`${shop}/products/`)) return false;
  return productId == null || rest.startsWith(`${shop}/products/${productId}/`);
}

// 예전 오늘과일 상품의 대표 이미지는 몰 코드 없이 다른 CDN에 있다 (2026-12-03 확인, 22242 미니글로우 파인애플):
//   https://d2jwv92sbda1pe.cloudfront.net/products/{id}/represent/...
// 대표 이미지에만 쓴다 — 상세 이미지 판정(isShopAsset)에 넣으면 상세 이미지 목록이 바뀌어 상품 분석이 다시 돌 수 있다.
const LEGACY_REPRESENT_PREFIXES: Partial<Record<ShopCode, string>> = {
  cuma: "https://d2jwv92sbda1pe.cloudfront.net/products/",
};

/** 몰 API가 준 대표 이미지가 이 몰 자산인지 (모아링크 카드 · 상품 목록 썸네일) */
export function isShopRepresentImage(url: string, shop: ShopCode): boolean {
  const legacy = LEGACY_REPRESENT_PREFIXES[shop];
  if (legacy && url.startsWith(legacy)) return /^\d+\/represent\//.test(url.slice(legacy.length));
  return isShopAsset(url, shop);
}

export function productUrl(shop: ShopCode, productId: number): string {
  return `${SHOPS[shop].siteBase}/product/${productId}`;
}
