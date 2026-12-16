// 콘텐츠 생성 "상품 · 댓글" 단계의 모아링크 페이지 목록 (0065).
// 처음 열 때(upload/page.tsx)와, 새 탭에서 페이지를 만든 뒤 "다시 확인"을 누를 때(moa/actions.ts) 같은 함수를 쓴다.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { loadCategoryGroups, type CategoryGroup } from "./categories";

export interface MoaWizardPage {
  pageId: string;
  slug: string;
  status: "DRAFT" | "PUBLISHED" | "PAUSED";
  /** 이 페이지에서 관리자가 꺼 둔 상품 카드 — "최근 소개한 상품"은 "shop:id", 그룹 안은 "그룹 id/shop:id" */
  offProducts: string[];
  /** 카테고리를 고른 켜진 그룹, 페이지 위에서부터 (2026-12-16) — 상품이 들어갈 곳 미리 보기 */
  categoryGroups: CategoryGroup[];
}

/** 계정 id → 그 계정 모아링크 페이지와, 그 페이지에서 꺼 둔 상품 카드. 로그인한 사용자 권한(RLS)으로 읽는다. */
export async function loadMoaWizardPages(supabase: SupabaseClient<Database>): Promise<Record<string, MoaWizardPage>> {
  const { data: pages } = await supabase.from("moa_pages").select("id, social_account_id, slug, status");
  const pageIds = (pages ?? []).map((p) => p.id);
  const { data: offBlocks } = pageIds.length
    ? await supabase
        .from("moa_blocks")
        .select("page_id, shop_code, shop_product_id, in_auto_section, group_id")
        .in("page_id", pageIds)
        .eq("kind", "PRODUCT")
        .eq("enabled", false)
        .is("deleted_at", null)
    : { data: [] };
  const groups = await loadCategoryGroups(supabase, pageIds).catch(() => new Map<string, CategoryGroup[]>());
  const moaPages: Record<string, MoaWizardPage> = {};
  for (const p of pages ?? []) {
    if (!p.social_account_id) continue;
    moaPages[p.social_account_id] = {
      pageId: p.id,
      slug: p.slug,
      status: p.status,
      offProducts: (offBlocks ?? [])
        .filter((b) => b.page_id === p.id && (b.in_auto_section || b.group_id))
        .map((b) => `${b.in_auto_section ? "" : `${b.group_id}/`}${b.shop_code}:${b.shop_product_id}`),
      categoryGroups: groups.get(p.id) ?? [],
    };
  }
  return moaPages;
}
