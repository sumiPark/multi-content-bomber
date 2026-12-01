import type { MoaBlockView, MoaPageView } from "./types";

// 모아링크 화면 표시 판정 — 관리자 켜짐 + 공개 기간 + 판매 상태 (기획서 2장).
// 판매 상태는 광고 랜딩 기준(landingStatus): 목록에 안 보이는 광고 전용 상품도 링크로 살 수 있으면 판매 중.

export type SaleDisplay =
  | { kind: "normal" }
  | { kind: "gray"; label: string } // 회색 + 문구, 구매 버튼 꺼짐
  | { kind: "hidden"; label: string };

// 판매 상태 → 기본 표시. 조회 전(null) · 알 수 없음(unknown) · 등급 · 앱 제한(restricted)은 품절로 단정하지 않는다.
export function saleDisplay(landingStatus: string | null, hideSoldOut: boolean): SaleDisplay {
  switch (landingStatus) {
    case "sold_out":
      return hideSoldOut ? { kind: "hidden", label: "품절" } : { kind: "gray", label: "품절" };
    case "suspended":
    case "sale_ended":
      return hideSoldOut ? { kind: "hidden", label: "판매 종료" } : { kind: "gray", label: "판매 종료" };
    case "not_open":
      return hideSoldOut ? { kind: "hidden", label: "오픈 예정" } : { kind: "gray", label: "오픈 예정" };
    case "deleted":
      return { kind: "hidden", label: "몰에서 삭제됨" };
    default:
      return { kind: "normal" };
  }
}

/** 관리 화면에 띄울 판매 상태 이름 */
export const LANDING_STATUS_LABEL: Record<string, string> = {
  on_sale: "판매 중",
  sold_out: "품절",
  suspended: "판매 중지",
  sale_ended: "판매 기간 끝",
  not_open: "오픈 전",
  deleted: "몰에서 삭제됨",
  restricted: "등급 · 선물 전용",
  unknown: "확인 필요",
};

/** 조회가 연속으로 이만큼 실패하면 관리 화면에 "확인 실패"로 알린다 */
export const STATUS_FAIL_ALERT = 3;

export function inSchedule(b: Pick<MoaBlockView, "startsAt" | "endsAt">, now: number): boolean {
  if (b.startsAt && Date.parse(b.startsAt) > now) return false;
  if (b.endsAt && Date.parse(b.endsAt) <= now) return false;
  return true;
}

export interface VisibleBlock extends MoaBlockView {
  sale: SaleDisplay;
  /** 원래 상품을 못 사고 대체 상품은 살 수 있을 때 — 대체 상품 카드를 같이(숨김 설정이면 대신) 보여 준다 */
  showAlt: boolean;
  /** 그룹(GROUP)일 때 안에 든 보이는 블록, 순서대로 (0066) */
  children?: VisibleBlock[];
}

/** 대체 상품을 보여 줄지 — 원래 상품이 판매 중이 아니고, 대체 상품은 판매 중일 때만 */
export function altActive(b: Pick<MoaBlockView, "alt" | "product">, hideSoldOut: boolean): boolean {
  if (!b.alt) return false;
  if (saleDisplay(b.product?.landingStatus ?? null, hideSoldOut).kind === "normal") return false;
  // 대체 상품은 판매 중으로 확인된 것만(조회 전이면 보여 주지 않는다)
  return b.alt.product?.landingStatus === "on_sale";
}

/**
 * 공개 페이지에 그릴 블록 — 메인 목록과 자동 구역 카드로 나눈다.
 * 자동 구역 카드: 고정 먼저, 그다음 최근 소개 순, 페이지 상한(autoLimit)까지(고정은 상한과 상관없이).
 */
export function visibleBlocks(page: MoaPageView, now: number) {
  const shown: VisibleBlock[] = [];
  for (const b of page.blocks) {
    if (!b.enabled || !inSchedule(b, now)) continue;
    const sale: SaleDisplay = b.shopCode ? saleDisplay(b.product?.landingStatus ?? null, page.hideSoldOut) : { kind: "normal" };
    const showAlt = b.kind === "PRODUCT" && altActive(b, page.hideSoldOut);
    // 숨김 설정이어도 대체 상품이 있으면 그 자리에 대체 상품을 보여 준다
    if (sale.kind === "hidden" && !showAlt) continue;
    shown.push({ ...b, sale, showAlt });
  }
  // 그룹(0066): 그룹이 꺼졌거나 기간 밖이면 안의 블록도 숨는다. 안의 블록이 하나도 안 보이면 그룹도 그리지 않는다.
  const byPosition = (a: VisibleBlock, b: VisibleBlock) => a.position - b.position;
  // 그룹이 없어진(지운) 블록은 그룹 밖 블록으로 본다
  const groupIds = new Set(page.blocks.filter((b) => b.kind === "GROUP").map((g) => g.id));
  const inGroup = (b: MoaBlockView) => !!b.groupId && groupIds.has(b.groupId);
  const main = shown
    .filter((b) => !b.inAutoSection && !inGroup(b))
    .sort(byPosition)
    .map((b) => (b.kind === "GROUP" ? { ...b, children: shown.filter((c) => c.groupId === b.id && !c.inAutoSection).sort(byPosition) } : b))
    .filter((b) => b.kind !== "GROUP" || (b.children?.length ?? 0) > 0);
  const autoAll = shown
    .filter((b) => b.inAutoSection && b.kind === "PRODUCT")
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || Date.parse(b.surfacedAt) - Date.parse(a.surfacedAt));
  const pinned = autoAll.filter((b) => b.pinned);
  const rest = autoAll.filter((b) => !b.pinned).slice(0, Math.max(0, page.autoLimit - pinned.length));
  return { main, auto: [...pinned, ...rest] };
}

export interface NumberedCard {
  no: number;
  block: VisibleBlock;
}

/**
 * 번호로 찾을 수 있는 상품 카드 (0069) — 공개 페이지 번호 검색과 댓글 자동화 "#N" 줄이 같이 쓴다(둘이 어긋나지 않게).
 *   - 번호가 있는 상품 카드 중 관리자가 켜 둔 것 · 공개 기간 안 · 그룹이 켜진 것 · 몰에서 지우지 않은 것
 *   - "최근 소개한 상품" 개수 상한에 밀려 목록에 안 보이는 카드도 찾는다
 *   - "품절 상품 숨기기"로 숨은 카드도 검색에서는 회색으로 보인다(번호를 찾은 사람에게 품절을 알려 준다)
 * 같은 상품 카드가 둘이면(메인 목록 · 최근 소개 구역) 하나만.
 */
export function numberedCards(page: MoaPageView, now: number): NumberedCard[] {
  const numbers = page.productNumbers ?? {};
  const groups = new Map(page.blocks.filter((b) => b.kind === "GROUP").map((g) => [g.id, g]));
  const out = new Map<number, NumberedCard>();
  for (const b of page.blocks) {
    if (b.kind !== "PRODUCT" || !b.shopCode || b.shopProductId == null) continue;
    const no = numbers[`${b.shopCode}:${b.shopProductId}`];
    if (!no || out.has(no)) continue;
    if (!b.enabled || !inSchedule(b, now)) continue;
    const group = b.groupId ? groups.get(b.groupId) : undefined;
    if (group && (!group.enabled || !inSchedule(group, now))) continue;
    if (b.product?.landingStatus === "deleted") continue;
    const shown = saleDisplay(b.product?.landingStatus ?? null, page.hideSoldOut);
    const showAlt = altActive(b, page.hideSoldOut);
    const sale: SaleDisplay = shown.kind === "hidden" ? { kind: "gray", label: shown.label } : shown;
    out.set(no, { no, block: { ...b, sale, showAlt } });
  }
  return [...out.values()].sort((a, b) => b.no - a.no);
}

export function formatPrice(price: number | null): string | null {
  return price == null ? null : `${price.toLocaleString("ko-KR")}원`;
}
