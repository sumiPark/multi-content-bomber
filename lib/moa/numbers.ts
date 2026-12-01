import type { createServiceClient } from "@/lib/supabase/service";
import { loadPageView, productKey } from "./load";
import { numberedCards } from "./status";

// 모아링크 상품 번호 (0069) — 댓글 자동화가 첫 댓글 · 답글에 붙일 "#N"을 찾는다.
// 공개 페이지 번호 검색과 같은 판정(numberedCards)을 써서, 댓글의 번호로 페이지에서 그 상품이 꼭 찾히게 한다.
// 발행 워커(tsx + plain Node)에서도 부르므로 캐시(next/cache) 없이 바로 읽는다.

type Service = ReturnType<typeof createServiceClient>;

/** 그 계정 공개 모아링크 페이지에서 이 상품을 번호로 찾을 수 있으면 번호, 아니면 null */
export async function productNumberForAccount(
  service: Service,
  socialAccountId: string,
  shopCode: string,
  shopProductId: number,
): Promise<number | null> {
  const { data: page, error } = await service.from("moa_pages").select("*").eq("social_account_id", socialAccountId).maybeSingle();
  if (error) throw new Error(`모아링크 페이지 조회 실패: ${error.message}`);
  // 공개 중인 페이지만 — 비공개 · 잠시 멈춤이면 손님이 번호를 찾을 수 없다
  if (!page || page.status !== "PUBLISHED") return null;
  const view = await loadPageView(service, page);
  const no = view.productNumbers?.[productKey(shopCode, shopProductId)];
  if (!no) return null;
  return numberedCards(view, Date.now()).some((c) => c.no === no) ? no : null;
}
