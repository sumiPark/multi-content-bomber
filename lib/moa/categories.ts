import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { parseBlockData } from "./types";
import { SHOPS, type ShopCode } from "@/lib/products/shops";

// 카테고리 그룹 (2026-12-16 사용자 결정) — 그룹마다 "자동으로 넣을 카테고리"(data.autoCategories)를 고르면,
// 콘텐츠 생성으로 공개하는 상품 중 그 카테고리(하위 카테고리 포함) 상품은 "최근 소개한 상품" 대신 그 그룹 맨 위에만 들어간다.
//   카테고리 값  "몰:카테고리 번호" (예: cuma:91 = 오늘과일 과일). 고를 수 있는 건 수집하는 최상위 카테고리만.
//   맞추기      상품의 카테고리(products.category_id)와 그 부모들(shop_categories.parent_id) 중 하나라도 고른 값이면 맞다.
//   여러 그룹   같은 카테고리를 여러 그룹이 고르면 페이지에서 위에 있는 그룹(position 작은 쪽).
//   꺼진 그룹   꺼 둔 · 지운 그룹에는 넣지 않는다(방문자에게 안 보이는 곳에 넣지 않게) — 맞는 그룹이 없으면 기존처럼 "최근 소개한 상품".
// 화면(그룹 고치기 창 · 콘텐츠 생성 미리 보기)과 공개(content-links.ts)가 같은 함수를 쓴다.

// service 클라이언트 · 로그인 사용자 클라이언트(RLS, 콘텐츠 생성 미리 보기) 둘 다 받는다
type Service = SupabaseClient<Database>;

// 브라우저(콘텐츠 생성 미리 보기)에서도 불러서 서버 전용 모듈(stock.ts 등)은 쓰지 않는다
const isShopCode = (v: string): v is ShopCode => v in SHOPS;

export const MAX_AUTO_CATEGORIES = 20;
export const CATEGORY_KEY_RE = /^(cuma|cm|ru):\d+$/;

export function categoryKey(shop: string, categoryId: number): string {
  return `${shop}:${categoryId}`;
}

export interface CategoryOption {
  key: string;
  shop: ShopCode;
  shopName: string;
  name: string;
}

/** 카테고리 그룹 — 공개 대상 계산에 필요한 만큼 */
export interface CategoryGroup {
  id: string;
  title: string;
  categories: string[];
}

/** 상품 카테고리 키(자기 카테고리 + 부모들)로 넣을 그룹을 고른다. groups는 페이지 위에서부터 순서대로. 없으면 null. */
export function pickCategoryGroup<G extends CategoryGroup>(productKeys: readonly string[] | undefined, groups: readonly G[]): G | null {
  if (!productKeys?.length) return null;
  for (const g of groups) if (g.categories.some((c) => productKeys.includes(c))) return g;
  return null;
}

/** 고를 수 있는 카테고리 — 수집하는 최상위 카테고리(부모가 없거나 부모를 수집하지 않는 것), 몰 · 이름 순 */
export async function loadCategoryOptions(service: Service): Promise<CategoryOption[]> {
  const { data, error } = await service.from("shop_categories").select("shop_code, category_id, name, parent_id, collect");
  if (error) throw new Error(`카테고리를 조회하지 못했어요: ${error.message}`);
  const rows = (data ?? []).filter((c) => isShopCode(c.shop_code));
  const collected = new Set(rows.filter((c) => c.collect).map((c) => categoryKey(c.shop_code, c.category_id)));
  const shopOrder = Object.keys(SHOPS);
  return rows
    .filter((c) => c.collect && (c.parent_id == null || !collected.has(categoryKey(c.shop_code, c.parent_id))))
    .map((c) => ({ key: categoryKey(c.shop_code, c.category_id), shop: c.shop_code as ShopCode, shopName: SHOPS[c.shop_code as ShopCode].name, name: c.name }))
    .sort((a, b) => shopOrder.indexOf(a.shop) - shopOrder.indexOf(b.shop) || a.name.localeCompare(b.name, "ko"));
}

/**
 * 상품별 카테고리 키 — "몰:상품 번호" → [자기 카테고리, 부모, 그 부모 …].
 * 수집하지 않은 상품(링크로만 고른 상품 등)이나 카테고리가 없는 상품은 빠진다(→ 그룹 없이 "최근 소개한 상품").
 */
export async function productCategoryKeys(service: Service, refs: { shop: string; id: number }[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const byShop = new Map<string, number[]>();
  for (const r of refs) if (isShopCode(r.shop)) byShop.set(r.shop, [...(byShop.get(r.shop) ?? []), r.id]);
  if (byShop.size === 0) return out;

  const [products, { data: cats }] = await Promise.all([
    Promise.all(
      [...byShop].map(([shop, ids]) =>
        service.from("products").select("shop_code, shop_product_id, category_id").eq("shop_code", shop).in("shop_product_id", [...new Set(ids)]),
      ),
    ),
    service.from("shop_categories").select("shop_code, category_id, parent_id").in("shop_code", [...byShop.keys()]),
  ]);
  const parentOf = new Map((cats ?? []).map((c) => [categoryKey(c.shop_code, c.category_id), c.parent_id]));
  for (const { data } of products) {
    for (const p of data ?? []) {
      if (p.category_id == null) continue;
      const keys: string[] = [];
      let cur: number | null | undefined = p.category_id;
      // 부모를 따라 올라간다(잘못된 순환에 대비해 10단계까지)
      while (cur != null && keys.length < 10) {
        const key = categoryKey(p.shop_code, cur);
        if (keys.includes(key)) break;
        keys.push(key);
        cur = parentOf.get(key);
      }
      out.set(`${p.shop_code}:${p.shop_product_id}`, keys);
    }
  }
  return out;
}

/** 페이지들의 카테고리 그룹 — 페이지 id → 켜져 있고 카테고리를 고른 그룹, 페이지 위에서부터 */
export async function loadCategoryGroups(service: Service, pageIds: string[]): Promise<Map<string, CategoryGroup[]>> {
  const out = new Map<string, CategoryGroup[]>();
  if (pageIds.length === 0) return out;
  const { data, error } = await service
    .from("moa_blocks")
    .select("id, page_id, title, data, position")
    .in("page_id", [...new Set(pageIds)])
    .eq("kind", "GROUP")
    .eq("enabled", true)
    .is("deleted_at", null)
    .order("position", { ascending: true });
  if (error) throw new Error(`그룹을 조회하지 못했어요: ${error.message}`);
  for (const g of data ?? []) {
    const categories = parseBlockData(g.data).autoCategories ?? [];
    if (categories.length === 0) continue;
    out.set(g.page_id, [...(out.get(g.page_id) ?? []), { id: g.id, title: g.title || "이름 없는 그룹", categories }]);
  }
  return out;
}
