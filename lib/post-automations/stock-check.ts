// 댓글 · DM 자동화의 품절 확인 (2026-12-03).
// 저장된 판매 상태(products.stock_status)는 매일 상품 수집이 맞추는데, GitHub 예약 실행이 밀려 하루 넘게 늦을 수 있다
// (품절된 상품 링크가 DM으로 나가고, 재입고돼도 멈춘 자동화가 늦게 풀렸다). 그래서 자동화에 걸린 상품만, 필요한 순간에만
// 몰에 바로 묻는다. 결과는 모아링크 판매 상태 점검과 같은 표(moa_product_status)에 남겨 같이 쓴다.
//   · DM 직전 — 10분 안에 확인한 결과가 있으면 몰에 다시 묻지 않는다(한 게시물에 댓글이 몰려도 상품당 10분에 한 번)
//   · 품절로 멈춘 자동화의 상품 — 점검 한 번에 최대 20개, 오래전에 확인한 것부터
// 몰이 늦거나 실패하면 그 실행 동안은 다시 묻지 않고 저장된 판매 상태로 판단한다(DM이 막히거나 늦어지지 않게).
// 판매 상태는 목록 노출을 보지 않는다(광고 랜딩 기준 — 링크로 살 수 있으면 판매 중, 사용자 결정 2026-12-03).

import { isShopCode, refreshProductStatuses, type ProductRef } from "@/lib/moa/stock";
import type { ShopCode } from "@/lib/products/shops";
import type { createServiceClient } from "@/lib/supabase/service";

type Service = ReturnType<typeof createServiceClient>;
type StockStatus = "available" | "temporarily_out" | "discontinued" | "unavailable";

/** 이 시간 안에 확인한 결과는 다시 묻지 않는다 */
const FRESH_MS = 10 * 60_000;
/** 몰 조회를 기다리는 한도 — DM 직전 하나 · 멈춘 상품 묶음 */
const SINGLE_TIMEOUT_MS = 3_000;
const BATCH_TIMEOUT_MS = 8_000;
/** 점검 한 번에 다시 확인하는 품절 멈춤 상품 수 */
const PAUSED_BATCH = 20;
/** .in(...) 한 번에 넣는 값 수 — 주소 길이 한도 안으로 */
const IN_CHUNK = 100;

/** 한 번의 실행(cron 한 회차 · 웹훅 한 건) 동안 몰 상태를 기억한다 — 한 번 실패하면 그 실행에선 다시 묻지 않는다. */
export interface StockChecker {
  mallDown: boolean;
}

export function newStockChecker(): StockChecker {
  return { mallDown: false };
}

/** 광고 랜딩 판매 상태 → products.stock_status (lib/products/shop-api.ts stockStatusOf와 같은 판정) */
export function stockFromLanding(landing: string): StockStatus {
  if (landing === "on_sale") return "available";
  if (landing === "sold_out") return "temporarily_out";
  if (landing === "suspended") return "discontinued";
  return "unavailable";
}

const keyOf = (shop: string, id: number) => `${shop}:${id}`;

function chunks<T>(list: T[], size = IN_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

interface StatusRow {
  landing: string | null;
  lastOkAt: number;
  checkedAt: number;
  failCount: number;
}

/** 계속 실패하는 상품은 묶음 확인에서 잠시 뺀다 — 3번 연속 실패면 6시간 뒤에 다시 */
const FAILING_COUNT = 3;
const FAILING_RETRY_MS = 6 * 60 * 60_000;
const isFailing = (s: StatusRow | undefined, now: number) =>
  !!s && s.failCount >= FAILING_COUNT && now - s.checkedAt < FAILING_RETRY_MS;

async function readStatuses(service: Service, refs: ProductRef[]): Promise<Map<string, StatusRow>> {
  const out = new Map<string, StatusRow>();
  for (const shop of new Set(refs.map((r) => r.shop))) {
    for (const ids of chunks(refs.filter((r) => r.shop === shop).map((r) => r.id))) {
      const { data } = await service
        .from("moa_product_status")
        .select("shop_product_id, landing_status, last_ok_at, checked_at, fail_count")
        .eq("shop_code", shop)
        .in("shop_product_id", ids);
      for (const s of data ?? []) {
        out.set(keyOf(shop, s.shop_product_id), {
          landing: s.landing_status,
          lastOkAt: s.last_ok_at ? Date.parse(s.last_ok_at) : 0,
          checkedAt: s.checked_at ? Date.parse(s.checked_at) : 0,
          failCount: s.fail_count ?? 0,
        });
      }
    }
  }
  return out;
}

const isFresh = (s: StatusRow | undefined, now = Date.now()): s is StatusRow & { landing: string } =>
  !!s && !!s.landing && now - s.lastOkAt < FRESH_MS;

/**
 * 몰에 묻는다. 시간 안에 못 끝나거나 모두 실패하면 이 실행에선 더 묻지 않는다.
 * 일부만 실패하면(그 상품만의 문제) 계속 묻는다 — 상품 하나 때문에 회차 전체의 확인이 꺼지지 않게(2026-12-03).
 */
async function askMall(service: Service, checker: StockChecker, refs: ProductRef[], timeoutMs: number): Promise<void> {
  if (checker.mallDown || refs.length === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  try {
    const r = await Promise.race([refreshProductStatuses(service, refs, Date.now() + timeoutMs), timedOut]);
    if (r === "timeout" || (r.checked === 0 && r.failed > 0)) checker.mallDown = true;
  } catch {
    checker.mallDown = true;
  } finally {
    clearTimeout(timer);
  }
}

/** 확인한 판매 상태를 상품에 저장한다(같으면 바꾸지 않음). 다른 기능 · 재입고 다시 켜기가 같은 값을 본다. */
async function saveStock(service: Service, productId: string, stock: StockStatus): Promise<void> {
  await service.from("products").update({ stock_status: stock }).eq("id", productId).neq("stock_status", stock);
}

/**
 * DM 직전 — 이 상품이 지금 품절(판매 중이 아님)인지. 10분 안의 확인 결과가 있으면 그것을, 없으면 몰에 묻는다.
 * 확인하지 못하면 저장된 판매 상태(product.soldOut)로 판단한다.
 */
export async function isSoldOutNow(
  service: Service,
  checker: StockChecker,
  product: { id: string; soldOut: boolean; shopCode?: string; shopProductId?: number },
): Promise<boolean> {
  if (!isShopCode(product.shopCode) || product.shopProductId == null) return product.soldOut;
  const ref: ProductRef = { shop: product.shopCode as ShopCode, id: product.shopProductId };
  const key = keyOf(ref.shop, ref.id);
  try {
    let row = (await readStatuses(service, [ref])).get(key);
    if (!isFresh(row) && !checker.mallDown) {
      await askMall(service, checker, [ref], SINGLE_TIMEOUT_MS);
      row = (await readStatuses(service, [ref])).get(key);
    }
    if (!isFresh(row)) return product.soldOut;
    const stock = stockFromLanding(row.landing);
    await saveStock(service, product.id, stock);
    return stock !== "available";
  } catch {
    return product.soldOut;
  }
}

/**
 * 고른 상품들의 판매 상태를 지금 확인해 상품에 저장한다(10분 안 확인 결과는 재사용). 콘텐츠 생성에서 상품을 고를 때 쓴다 —
 * 저장된 판매 상태가 늦어(예전 기준 · 매일 수집 지연) 판매 중인 상품이 "품절"로 막히지 않게(2026-12-03).
 * 돌려주는 값: 상품 id → 판매 상태. 확인하지 못한 상품은 들어 있지 않다(저장된 값을 그대로 쓴다).
 */
export async function syncStockNow(
  service: Service,
  items: { id: string; shop: string; shopProductId: number; stock: string }[],
  checker: StockChecker = newStockChecker(),
): Promise<Map<string, StockStatus>> {
  const out = new Map<string, StockStatus>();
  const list = items.filter((i): i is typeof i & { shop: ShopCode } => isShopCode(i.shop));
  if (!list.length) return out;
  const refs = list.map((i) => ({ shop: i.shop, id: i.shopProductId }));
  try {
    let statuses = await readStatuses(service, refs);
    const now = Date.now();
    const due = refs.filter((r) => !isFresh(statuses.get(keyOf(r.shop, r.id)), now));
    if (due.length) {
      await askMall(service, checker, due, BATCH_TIMEOUT_MS);
      statuses = await readStatuses(service, refs);
    }
    for (const i of list) {
      const s = statuses.get(keyOf(i.shop, i.shopProductId));
      if (!isFresh(s)) continue;
      const stock = stockFromLanding(s.landing);
      if (stock !== i.stock) await saveStock(service, i.id, stock);
      out.set(i.id, stock);
    }
  } catch {
    // 확인하지 못하면 저장된 값을 그대로 쓴다
  }
  return out;
}

/**
 * 품절로 멈춘 자동화의 상품을 다시 확인한다 — 오래전에 확인한 것부터 최대 20개. 다시 판매 중이면 상품 판매 상태를 바꾸고,
 * 바로 뒤의 resumeRestockedAutomations가 자동화를 다시 켠다. 모아링크 점검이 이미 10분 안에 확인한 상품은 몰에 묻지 않고 그 결과를 쓴다.
 */
export async function recheckSoldOutPaused(service: Service, checker: StockChecker): Promise<{ checked: number; changed: number }> {
  const { data: paused } = await service
    .from("post_automations")
    .select("product_id, ends_at")
    .eq("status", "PAUSED")
    .eq("paused_reason", "SOLDOUT")
    .is("deleted_at", null)
    .not("product_id", "is", null)
    .limit(1000); // PostgREST가 한 번에 주는 최대 줄 수
  const now = Date.now();
  const productIds = [
    ...new Set((paused ?? []).filter((a) => !a.ends_at || Date.parse(a.ends_at) > now).map((a) => a.product_id as string)),
  ];
  if (!productIds.length) return { checked: 0, changed: 0 };

  const products: { id: string; ref: ProductRef; stock: string }[] = [];
  for (const ids of chunks(productIds)) {
    const { data } = await service.from("products").select("id, shop_code, shop_product_id, stock_status").in("id", ids);
    for (const p of data ?? []) {
      if (isShopCode(p.shop_code)) products.push({ id: p.id, ref: { shop: p.shop_code, id: p.shop_product_id }, stock: p.stock_status });
    }
  }
  if (!products.length) return { checked: 0, changed: 0 };

  let statuses = await readStatuses(service, products.map((p) => p.ref));
  const due = products
    .filter((p) => {
      const s = statuses.get(keyOf(p.ref.shop, p.ref.id));
      return !isFresh(s, now) && !isFailing(s, now);
    })
    .sort((a, b) => (statuses.get(keyOf(a.ref.shop, a.ref.id))?.checkedAt ?? 0) - (statuses.get(keyOf(b.ref.shop, b.ref.id))?.checkedAt ?? 0))
    .slice(0, PAUSED_BATCH);
  if (due.length) {
    await askMall(service, checker, due.map((p) => p.ref), BATCH_TIMEOUT_MS);
    statuses = await readStatuses(service, products.map((p) => p.ref));
  }

  let changed = 0;
  for (const p of products) {
    const s = statuses.get(keyOf(p.ref.shop, p.ref.id));
    if (!isFresh(s)) continue;
    const stock = stockFromLanding(s.landing);
    if (stock === p.stock) continue;
    await saveStock(service, p.id, stock);
    changed++;
  }
  return { checked: due.length, changed };
}
