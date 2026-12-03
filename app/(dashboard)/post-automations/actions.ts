"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { getCurrentProfile, getSessionUser } from "@/lib/auth";
import { decryptToken } from "@/lib/crypto";
import { InstagramApiError, listInstagramMedia } from "@/lib/platforms/instagram-comments";
import { subscribeAccountWebhooks } from "@/lib/platforms/instagram-messages";
import { YouTubeApiError, listRecentVideos } from "@/lib/platforms/youtube-comments";
import { TikTokBusinessError, listVideos as listTikTokVideos } from "@/lib/platforms/tiktok-business";
import { TokenExpiredError } from "@/lib/platforms/types";
import {
  configSchema,
  normalizeForPlatform,
  periodEnd,
  validateConfig,
  type AutomationConfig,
  type AutomationPlatform,
  type ConfigErrors,
} from "@/lib/post-automations/config";
import {
  loadAccount,
  loadProduct,
  parseConfig,
  postFirstComment,
  processEvent,
  resumeAutomation,
  syncButtonLinks,
  type AutomationRow,
} from "@/lib/post-automations/server";
import { syncStockNow } from "@/lib/post-automations/stock-check";
import { fetchProduct, type ShopProduct } from "@/lib/products/shop-api";
import { SHOP_CODES, type ShopCode } from "@/lib/products/shops";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import type { Json } from "@/types/database";

// 게시물 댓글 · DM 자동화 서버 액션 (0062). 테이블은 authenticated에 쓰기 정책이 없어 쓰기는 service_role로 하고,
// 권한(ADMIN/MANAGER)과 조직 범위는 여기서 직접 확인한다.

export type ActionResult<T = object> = ({ ok: true } & T) | { ok: false; error: string; fieldErrors?: ConfigErrors };

type Service = ReturnType<typeof createServiceClient>;
const DAY_MS = 24 * 60 * 60_000;
const PATH = "/post-automations";

interface Auth {
  userId: string;
  organizationId: string;
}

async function authorize(): Promise<Auth | { error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "로그인이 필요해요." };
  const { data: profile } = await supabase.from("profiles").select("organization_id, role").eq("id", user.id).maybeSingle();
  if (!profile?.organization_id) return { error: "소속된 조직이 없어요." };
  if (profile.role !== "ADMIN" && profile.role !== "MANAGER") {
    return { error: "댓글 · DM 자동화 설정은 관리자 · 매니저만 바꿀 수 있어요." };
  }
  return { userId: user.id, organizationId: profile.organization_id };
}

// 상품 찾기처럼 글자를 칠 때마다 부르는 읽기 전용 액션용 — 로그인 확인을 getSessionUser(토큰 안의 값 확인)로 해
// Auth 서버 왕복을 줄인다. 저장 · 켜기 · 끄기 같은 쓰기는 위 authorize(Auth 서버 확인)를 그대로 쓴다.
async function authorizeRead(): Promise<Auth | { error: string }> {
  const user = await getSessionUser();
  if (!user) return { error: "로그인이 필요해요." };
  const profile = await getCurrentProfile();
  if (!profile?.organization_id) return { error: "소속된 조직이 없어요." };
  if (profile.role !== "ADMIN" && profile.role !== "MANAGER") {
    return { error: "댓글 · DM 자동화 설정은 관리자 · 매니저만 바꿀 수 있어요." };
  }
  return { userId: user.id, organizationId: profile.organization_id };
}

function toMessage(err: unknown): string {
  if (err instanceof TikTokBusinessError && err.code === 40130) return "틱톡 댓글 권한이 없어요. 계정 연동에서 틱톡 계정을 다시 연결해 주세요.";
  if (err instanceof TokenExpiredError) return "계정 연결이 끊겼어요. 계정 연동에서 다시 연결해 주세요.";
  if (err instanceof YouTubeApiError) {
    if (err.kind === "TOKEN") return "유튜브 연결이 끊겼어요. 계정 연동에서 다시 연결해 주세요.";
    if (err.kind === "PERMISSION") return "유튜브 댓글 권한이 없어요. 계정 연동에서 유튜브 채널을 다시 연결해 주세요.";
    if (err.kind === "RATE_LIMIT") return "유튜브 일일 할당량을 넘었어요. 내일 다시 시도해 주세요.";
    return `유튜브 오류: ${err.message}`;
  }
  if (err instanceof InstagramApiError) {
    if (err.kind === "TOKEN") return "계정 토큰이 만료됐어요. 계정 연동에서 다시 연결해 주세요.";
    if (err.kind === "RATE_LIMIT") return "인스타 호출 한도를 넘었어요. 잠시 뒤 다시 시도해 주세요.";
    if (err.kind === "NOT_FOUND") return "인스타 게시물을 찾을 수 없어요. 지워졌는지 확인해 주세요.";
    return `인스타 오류: ${err.message}`;
  }
  return err instanceof Error ? err.message : String(err);
}

async function loadOwnAccount(service: Service, auth: Auth, socialAccountId: string) {
  const { data } = await service
    .from("social_accounts")
    .select("id, organization_id, platform, platform_account_id, display_name, is_active, disconnected_at, access_token_encrypted")
    .eq("id", socialAccountId)
    .maybeSingle();
  if (!data || data.organization_id !== auth.organizationId) return null;
  return data;
}

async function loadOwnAutomation(service: Service, auth: Auth, id: string): Promise<AutomationRow | null> {
  const { data } = await service.from("post_automations").select("*").eq("id", id).maybeSingle();
  if (!data || data.organization_id !== auth.organizationId || data.deleted_at) return null;
  return data;
}

// ─────────────────────────────────────────────────────────────────────────────
// 게시물 고르기 — 계정의 최근 게시물 (인스타 조회)

export interface RecentPost {
  id: string;
  caption: string | null;
  permalink: string | null;
  previewUrl: string | null;
  timestamp: string;
  commentsCount: number | null;
  mediaType: string;
  /** 이미 켜진(지우지 않은) 설정 — 고르면 수정으로 연다 */
  automationId: string | null;
  /** 그 설정의 상태 — 기간이 끝난 것은 "기간 끝남"으로 보여 준다 */
  automationStatus: string | null;
  /** MCB에서 올린 게시물이면 연결된 상품 (미리 골라 둔다) */
  productId: string | null;
}

// 한 번에 30개. 인스타는 "더 보기"로 다음 쪽(cursor)을 읽고, 유튜브 · 틱톡은 처음부터 50개를 읽는다(쪽 나눔 없음).
export async function listRecentPosts(
  socialAccountId: string,
  cursor: string | null = null,
): Promise<ActionResult<{ posts: RecentPost[]; nextCursor: string | null }>> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  const service = createServiceClient();
  const account = await loadOwnAccount(service, auth, socialAccountId);
  if (!account) return { ok: false, error: "계정을 찾을 수 없어요." };
  if (!["INSTAGRAM", "YOUTUBE", "TIKTOK"].includes(account.platform)) return { ok: false, error: "인스타그램 · 유튜브 · 틱톡 계정만 켤 수 있어요." };
  if (account.disconnected_at || !account.is_active || !account.access_token_encrypted) {
    return { ok: false, error: "계정 연결이 끊겼어요. 계정 연동에서 다시 연결해 주세요." };
  }
  try {
    let items: Array<Omit<RecentPost, "automationId" | "automationStatus" | "productId">>;
    let nextCursor: string | null = null;
    if (account.platform === "YOUTUBE") {
      // 유튜브 토큰은 1시간짜리 — 엔진과 같은 방식으로 갱신해서 쓴다
      const auth2 = await loadAccount(service, account.id);
      const videos = await listRecentVideos(auth2.token, 50);
      items = videos.map((v) => ({
        id: v.id,
        caption: v.title,
        permalink: `https://www.youtube.com/watch?v=${v.id}`,
        previewUrl: v.thumbnailUrl,
        timestamp: v.publishedAt,
        commentsCount: null,
        mediaType: "VIDEO",
      }));
    } else if (account.platform === "TIKTOK") {
      // 틱톡 토큰은 하루짜리 — 엔진과 같은 방식으로 갱신해서 쓴다
      const auth2 = await loadAccount(service, account.id);
      const videos = await listTikTokVideos(auth2.token, account.platform_account_id, ["item_id", "create_time", "thumbnail_url", "share_url", "caption", "comments"], 50);
      items = videos.map((v) => ({
        id: String(v.item_id),
        caption: v.caption ?? null,
        permalink: v.share_url ?? null,
        previewUrl: v.thumbnail_url ?? null,
        timestamp: v.create_time ? new Date(v.create_time * 1000).toISOString() : new Date(0).toISOString(),
        commentsCount: typeof v.comments === "number" ? v.comments : null,
        mediaType: "VIDEO",
      }));
    } else {
      const token = decryptToken(account.access_token_encrypted);
      const page = await listInstagramMedia(token, { limit: 30, after: cursor });
      items = page.items;
      nextCursor = page.nextCursor;
    }
    const ids = items.map((m) => m.id);
    const [{ data: autos }, { data: jobs }] = await Promise.all([
      service.from("post_automations").select("id, status, platform_post_id").eq("social_account_id", account.id).is("deleted_at", null).in("platform_post_id", ids),
      service.from("publish_jobs").select("platform_post_id, content_id").eq("social_account_id", account.id).in("platform_post_id", ids),
    ]);
    const contentIds = [...new Set((jobs ?? []).map((j) => j.content_id).filter((x): x is string => !!x))];
    const productByContent = new Map<string, string>();
    if (contentIds.length) {
      const { data: plans } = await service.from("content_plans").select("content_id, product_id").in("content_id", contentIds);
      for (const p of plans ?? []) if (p.content_id && p.product_id) productByContent.set(p.content_id, p.product_id);
    }
    const autoByPost = new Map((autos ?? []).map((a) => [a.platform_post_id, a]));
    const contentByPost = new Map((jobs ?? []).map((j) => [j.platform_post_id, j.content_id]));
    return {
      ok: true,
      nextCursor,
      posts: items.map((m) => {
        const contentId = contentByPost.get(m.id) ?? null;
        return {
          id: m.id,
          caption: m.caption,
          permalink: m.permalink,
          previewUrl: m.previewUrl,
          timestamp: m.timestamp,
          commentsCount: m.commentsCount,
          mediaType: m.mediaType,
          automationId: autoByPost.get(m.id)?.id ?? null,
          automationStatus: autoByPost.get(m.id)?.status ?? null,
          productId: contentId ? (productByContent.get(contentId) ?? null) : null,
        };
      }),
    };
  } catch (err) {
    return { ok: false, error: toMessage(err) };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 상품 찾기 (설정 창의 상품 칸)

export interface ProductOption {
  id: string;
  name: string;
  url: string;
  soldOut: boolean;
  image: string | null;
  /** 몰 · 몰 상품 번호 — 콘텐츠 생성에서 모아링크 상품과 같은지 맞춰 본다 */
  shop?: string;
  shopProductId?: number;
}

const PRODUCT_COLS = "id, name, url, stock_status, represent_image_url, shop_code, shop_product_id";
const toOption = (p: {
  id: string;
  name: string;
  url: string;
  stock_status: string;
  represent_image_url: string | null;
  shop_code: string;
  shop_product_id: number;
}): ProductOption => ({
  id: p.id,
  name: p.name,
  url: p.url,
  soldOut: p.stock_status !== "available",
  image: p.represent_image_url,
  shop: p.shop_code,
  shopProductId: p.shop_product_id,
});

export async function searchProductsForAutomation(query: string): Promise<ActionResult<{ products: ProductOption[] }>> {
  const auth = await authorizeRead();
  if ("error" in auth) return { ok: false, error: auth.error };
  const q = query.trim().replace(/[%_,()]/g, " ").trim();
  if (q.length < 1) return { ok: true, products: [] };
  const service = createServiceClient();
  const { data, error } = await service
    .from("products")
    .select(PRODUCT_COLS)
    .eq("excluded", false)
    .ilike("name", `%${q}%`)
    .order("last_seen_at", { ascending: false })
    .limit(20);
  if (error) return { ok: false, error: error.message };
  return { ok: true, products: (data ?? []).map(toOption) };
}

// 게시물 고르기에서 MCB로 올린 게시물이면 연결된 상품을 미리 골라 둔다 — id로 읽기 (화면 추가분)
export async function getProductsForAutomation(ids: string[]): Promise<ActionResult<{ products: ProductOption[] }>> {
  const auth = await authorizeRead();
  if ("error" in auth) return { ok: false, error: auth.error };
  const list = [...new Set(ids)].filter((id) => z.string().uuid().safeParse(id).success).slice(0, 50);
  if (!list.length) return { ok: true, products: [] };
  const service = createServiceClient();
  const { data, error } = await service.from("products").select(PRODUCT_COLS).in("id", list);
  if (error) return { ok: false, error: error.message };
  return { ok: true, products: (data ?? []).map(toOption) };
}

// 콘텐츠 생성 — 모아링크 칸에 고른 상품(몰 · 몰 상품 번호)을 자동화 설정의 상품으로 미리 채운다
export async function findAutomationProductByShop(
  items: Array<{ shop: string; productId: number }>,
): Promise<ActionResult<{ products: ProductOption[] }>> {
  const auth = await authorizeRead();
  if ("error" in auth) return { ok: false, error: auth.error };
  const list = items.filter((i) => /^[a-z]{1,10}$/.test(i.shop) && Number.isInteger(i.productId)).slice(0, 10);
  if (!list.length) return { ok: true, products: [] };
  const service = createServiceClient();
  const { data, error } = await service
    .from("products")
    .select(PRODUCT_COLS)
    .in("shop_product_id", [...new Set(list.map((i) => i.productId))]);
  if (error) return { ok: false, error: error.message };
  const rows = (data ?? []).filter((p) => list.some((i) => i.shop === p.shop_code && i.productId === p.shop_product_id));
  // 몰 주소로 찾아 고른 상품이 상품 목록에 없으면(수집 카테고리 밖 · 목록에 한 번도 안 보인 링크 전용 상품) 몰에서 조회해 넣는다.
  // 그래야 자동화 상품으로 고를 수 있다. 판매 상태는 매일 수집이 몰에서 다시 조회해 맞춘다(목록 노출은 보지 않음, 2026-12-03).
  const missing = list.filter((i) => !rows.some((p) => p.shop_code === i.shop && p.shop_product_id === i.productId));
  if (missing.length) rows.push(...(await addMissingProducts(service, missing)));
  // 고른 상품의 판매 상태를 지금 확인한다(10분 안 확인 결과는 재사용) — 저장된 값이 늦어 판매 중인 상품이 "품절"로 막히지 않게
  const fresh = await syncStockNow(
    service,
    rows.map((r) => ({ id: r.id, shop: r.shop_code, shopProductId: r.shop_product_id, stock: r.stock_status })),
  );
  for (const r of rows) r.stock_status = fresh.get(r.id) ?? r.stock_status;
  // 모아링크 칸에 고른 순서대로
  const order = (p: { shop_code: string; shop_product_id: number }) => list.findIndex((i) => i.shop === p.shop_code && i.productId === p.shop_product_id);
  return { ok: true, products: rows.sort((a, b) => order(a) - order(b)).map(toOption) };
}

// 상품 목록에 없는 몰 상품을 넣는다 — 수집(worker/collect-products.ts)과 같은 모양. 사람이 끈 카테고리의 상품은
// 콘텐츠 후보에 나오지 않게 excluded로 넣는다(자동화 상품으로는 쓸 수 있고, 매일 수집이 판매 상태를 몰에서 다시 조회한다).
// 몰에서 조회하지 못한 상품은 빠지고(화면이 "댓글 · DM에는 쓸 수 없어요"로 알린다) 이유는 서버 로그에 남긴다.
async function addMissingProducts(service: Service, items: Array<{ shop: string; productId: number }>) {
  const fetched = (
    await Promise.all(
      items
        .filter((i): i is { shop: ShopCode; productId: number } => (SHOP_CODES as string[]).includes(i.shop))
        .map((i) =>
          fetchProduct(i.shop, i.productId).catch((err: unknown) => {
            console.error(`[post-automations] 상품 ${i.shop}:${i.productId} 조회 실패:`, err instanceof Error ? err.message : err);
            return null;
          }),
        ),
    )
  ).filter((p): p is ShopProduct => !!p);
  if (!fetched.length) return [];
  const { data: cats } = await service
    .from("shop_categories")
    .select("shop_code, category_id, parent_id, collect, kind")
    .in("shop_code", [...new Set(fetched.map((p) => p.shop))]);
  const catOf = (shop: string, id: number) => (cats ?? []).find((c) => c.shop_code === shop && c.category_id === id);
  const depth = (shop: string, id: number) => {
    let n = 0;
    for (let c = catOf(shop, id); c?.parent_id != null && n < 20; c = catOf(shop, c.parent_id)) n++;
    return n;
  };
  const now = new Date().toISOString();
  const insertRows = fetched.map((p) => {
    // 수집과 같이 가장 깊은 카테고리를 쓴다
    const cat = p.categoryIds
      .map((id) => catOf(p.shop, id))
      .filter((c): c is NonNullable<typeof c> => !!c)
      .sort((a, b) => depth(p.shop, b.category_id) - depth(p.shop, a.category_id))[0];
    const kind = cat?.kind ?? "OTHER";
    return {
      shop_code: p.shop,
      shop_product_id: p.id,
      name: p.name,
      summary_title: p.summaryTitle,
      category_id: cat?.category_id ?? p.categoryId,
      category_name: p.categoryName,
      kind,
      price: p.price,
      stock_status: p.stockStatus,
      product_status: p.productStatus,
      url: p.url,
      represent_image_url: p.representImageUrl,
      detail_image_urls: p.detailImageUrls,
      source_updated_at: p.sourceUpdatedAt,
      source_hash: p.sourceHash,
      raw: p.raw as Json,
      last_seen_at: now,
      excluded: cat?.collect === false,
      analysis_state: kind === "OTHER" ? "skipped" : "pending",
      analysis_next_at: now,
    };
  });
  // 그 사이 수집이 먼저 넣었으면 그 행을 그대로 둔다
  const { error: upsertError } = await service
    .from("products")
    .upsert(insertRows, { onConflict: "shop_code,shop_product_id", ignoreDuplicates: true });
  if (upsertError) console.error("[post-automations] 상품 추가 실패:", upsertError.message);
  const { data } = await service
    .from("products")
    .select(PRODUCT_COLS)
    .in("shop_product_id", fetched.map((p) => p.id));
  return (data ?? []).filter((r) => fetched.some((p) => p.shop === r.shop_code && p.id === r.shop_product_id));
}

// ─────────────────────────────────────────────────────────────────────────────
// 저장 (켜기 · 수정)

const saveSchema = z.object({
  id: z.string().uuid().nullable(),
  socialAccountId: z.string().uuid(),
  platformPostId: z.string().min(1).nullable(),
  postPermalink: z.string().nullable(),
  postCaption: z.string().nullable(),
  postPostedAt: z.string().nullable(),
  productId: z.string().uuid().nullable(),
  source: z.enum(["MENU", "WIZARD", "SHOOT"]),
  publishJobId: z.string().uuid().nullable(),
  contentId: z.string().uuid().nullable(),
  config: configSchema,
});
export type SaveAutomationInput = z.infer<typeof saveSchema>;

export async function saveAutomation(input: SaveAutomationInput): Promise<ActionResult<{ id: string; firstComment: string | null }>> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  const parsed = saveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "설정 형식이 맞지 않아요. 창을 닫고 다시 열어 주세요." };
  const v = parsed.data;
  const service = createServiceClient();

  const account = await loadOwnAccount(service, auth, v.socialAccountId);
  if (!account) return { ok: false, error: "계정을 찾을 수 없어요." };
  const platform = account.platform as AutomationPlatform;
  if (!["INSTAGRAM", "YOUTUBE", "TIKTOK"].includes(platform)) return { ok: false, error: "인스타그램 · 유튜브 · 틱톡 계정만 켤 수 있어요." };
  if (!v.platformPostId && !v.publishJobId) return { ok: false, error: "게시물을 골라 주세요." };

  const config: AutomationConfig = normalizeForPlatform(v.config, platform);
  const product = await loadProduct(service, v.productId);
  if (v.productId && !product) return { ok: false, error: "상품을 찾을 수 없어요. 다시 골라 주세요." };
  const fieldErrors = validateConfig(config, { platform, product });
  if (Object.keys(fieldErrors).length) {
    return { ok: false, error: Object.values(fieldErrors)[0] ?? "설정을 확인해 주세요.", fieldErrors };
  }

  const now = new Date();
  let row: AutomationRow;
  if (v.id) {
    const existing = await loadOwnAutomation(service, auth, v.id);
    if (!existing) return { ok: false, error: "설정을 찾을 수 없어요." };
    const start = existing.starts_at ? new Date(existing.starts_at) : now;
    const firstPending = existing.first_comment_status === "NONE" && config.first.on && !!config.first.text.trim() && !!existing.platform_post_id;
    const { data, error } = await service
      .from("post_automations")
      .update({
        config: config as unknown as AutomationRow["config"],
        product_id: v.productId,
        // 게시물이 아직 없으면(발행 기다림 · 발행 실패 · 취소) 기간은 게시된 때부터 센다
        // 기간 제한 없음이면 끝나는 때 없음
        ends_at: !existing.platform_post_id ? null : (periodEnd(config, start)?.toISOString() ?? null),
        // 기간을 늘려(또는 제한 없음으로 바꿔) 끝난 설정이 다시 살아나면 진행 중으로
        ...(existing.status === "ENDED" && (periodEnd(config, start)?.getTime() ?? Infinity) > Date.now() ? { status: "ACTIVE", paused_reason: null } : {}),
        // 품절로 멈췄는데 안내 문구를 넣었거나 상품을 바꿨으면 다시 진행
        ...(existing.status === "PAUSED" && existing.paused_reason === "SOLDOUT" && (!product?.soldOut || config.dm.soldout.trim())
          ? { status: "ACTIVE", paused_reason: null }
          : {}),
        ...(firstPending ? { first_comment_status: "PENDING" } : {}),
        // "이미 달린 댓글에도"를 새로 켰으면 다시 훑는다
        ...(config.period.backfill && !parseConfig(existing.config).period.backfill ? { backfill_done_at: null } : {}),
      })
      .eq("id", existing.id)
      .select("*")
      .single();
    if (error) return { ok: false, error: `저장하지 못했어요: ${error.message}` };
    row = data;
  } else {
    const waiting = !v.platformPostId;
    const { data, error } = await service
      .from("post_automations")
      .insert({
        organization_id: auth.organizationId,
        social_account_id: account.id,
        platform,
        platform_post_id: v.platformPostId,
        post_permalink: v.postPermalink,
        post_caption: v.postCaption?.slice(0, 500) ?? null,
        post_posted_at: v.postPostedAt,
        publish_job_id: v.publishJobId,
        content_id: v.contentId,
        product_id: v.productId,
        source: v.source,
        config: config as unknown as AutomationRow["config"],
        status: waiting ? "WAITING" : "ACTIVE",
        starts_at: waiting ? null : now.toISOString(),
        ends_at: waiting ? null : (periodEnd(config, now)?.toISOString() ?? null),
        first_comment_status: !waiting && config.first.on && config.first.text.trim() ? "PENDING" : "NONE",
        created_by: auth.userId,
      })
      .select("*")
      .single();
    if (error) {
      if (error.code === "23505") return { ok: false, error: "이 게시물에는 이미 켜진 설정이 있어요. 목록에서 수정해 주세요." };
      return { ok: false, error: `저장하지 못했어요: ${error.message}` };
    }
    row = data;
  }

  try {
    await syncButtonLinks(service, row, config, product);
  } catch (err) {
    return { ok: false, error: toMessage(err) };
  }

  // 첫 댓글은 바로 단다(켤 때). 실패해도 설정은 저장된 상태 — 화면에서 다시 시도.
  let firstComment: string | null = null;
  if (row.first_comment_status === "PENDING") firstComment = await postFirstComment(service, row.id);

  // 계정 웹훅 구독(계정마다 한 번이면 되지만, 이미 돼 있어도 성공한다) — 응답 뒤에. 유튜브는 웹훅이 없다.
  if (platform === "INSTAGRAM" && account.access_token_encrypted) {
    const enc = account.access_token_encrypted;
    after(async () => {
      try {
        await subscribeAccountWebhooks(decryptToken(enc));
      } catch (err) {
        console.warn("[post-automations] 웹훅 구독 실패:", toMessage(err));
      }
    });
  }

  revalidatePath(PATH);
  return { ok: true, id: row.id, firstComment };
}

// ─────────────────────────────────────────────────────────────────────────────
// 켜기 · 끄기 · 지우기

export async function setAutomationActive(id: string, on: boolean): Promise<ActionResult> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  const service = createServiceClient();
  const a = await loadOwnAutomation(service, auth, id);
  if (!a) return { ok: false, error: "설정을 찾을 수 없어요." };
  if (a.status === "ENDED") return { ok: false, error: "기간이 끝난 설정이에요. 설정에서 기간을 늘려 주세요." };
  if (a.status === "WAITING") return { ok: false, error: "게시를 기다리는 설정이에요. 게시되면 시작해요." };

  if (on) {
    // 게시물이 없는 설정(발행 실패 · 취소 · 틱톡 번호 없음)은 켜도 할 일이 없다 — 다시 발행하거나 게시물을 골라 새로 켠다
    if (!a.platform_post_id) {
      return {
        ok: false,
        error:
          a.paused_reason === "POST_UNKNOWN"
            ? "틱톡에서 게시물 번호를 받지 못했어요. 게시물에 켜기에서 이 영상을 골라 새로 켜 주세요."
            : "아직 게시되지 않은 설정이에요. 배포 관리에서 다시 시도하면 게시된 뒤 시작해요.",
      };
    }
    if (a.ends_at && new Date(a.ends_at).getTime() <= Date.now()) {
      return { ok: false, error: "기간이 끝났어요. 설정에서 기간을 늘려 주세요." };
    }
    const cfg = parseConfig(a.config);
    const product = await loadProduct(service, a.product_id);
    if (cfg.dm.on && product?.soldOut && !cfg.dm.soldout.trim()) {
      return { ok: false, error: "상품이 품절이라 켤 수 없어요. 품절 안내 문구를 넣거나 상품을 바꿔 주세요." };
    }
    try {
      await resumeAutomation(service, a.id);
    } catch (err) {
      return { ok: false, error: toMessage(err) };
    }
  } else {
    const { error } = await service.from("post_automations").update({ status: "PAUSED", paused_reason: "MANUAL" }).eq("id", a.id);
    if (error) return { ok: false, error: error.message };
  }
  revalidatePath(PATH);
  return { ok: true };
}

export async function deleteAutomation(id: string): Promise<ActionResult> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  const service = createServiceClient();
  const a = await loadOwnAutomation(service, auth, id);
  if (!a) return { ok: false, error: "설정을 찾을 수 없어요." };
  // 기록은 남긴다(소프트 삭제). 대기 중인 발송은 processEvent가 건너뜀으로 바꾼다.
  const { error } = await service.from("post_automations").update({ deleted_at: new Date().toISOString() }).eq("id", a.id);
  if (error) return { ok: false, error: error.message };
  revalidatePath(PATH);
  return { ok: true };
}

export async function retryFirstComment(id: string): Promise<ActionResult<{ result: string }>> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  const service = createServiceClient();
  const a = await loadOwnAutomation(service, auth, id);
  if (!a) return { ok: false, error: "설정을 찾을 수 없어요." };
  if (a.first_comment_status !== "FAILED") return { ok: false, error: "다시 달 첫 댓글이 없어요." };
  await service.from("post_automations").update({ first_comment_status: "PENDING", first_comment_error: null }).eq("id", a.id);
  const result = await postFirstComment(service, a.id);
  revalidatePath(PATH);
  return result === "첫 댓글 등록" ? { ok: true, result } : { ok: false, error: result };
}

// ─────────────────────────────────────────────────────────────────────────────
// 확인 필요(DM 결과 모름) 처리

export async function resolveUnknownEvent(eventId: string, how: "MARKED_SENT" | "RESENT"): Promise<ActionResult<{ result: string }>> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  const service = createServiceClient();
  const { data: ev } = await service.from("post_automation_events").select("*").eq("id", eventId).maybeSingle();
  if (!ev || ev.organization_id !== auth.organizationId) return { ok: false, error: "기록을 찾을 수 없어요." };
  if (ev.dm_status !== "UNKNOWN") return { ok: false, error: "이미 처리된 기록이에요." };
  const resolved = { resolved_by: auth.userId, resolved_at: new Date().toISOString(), resolution: how };

  let result: string;
  if (how === "MARKED_SENT") {
    const { data: a } = await service.from("post_automations").select("config").eq("id", ev.automation_id).maybeSingle();
    const cfg = a ? parseConfig(a.config) : null;
    const replyAfterDm = !!cfg && cfg.reply.on && cfg.dm.on && cfg.reply.when === "dm" && ev.reply_status === "NONE";
    await service
      .from("post_automation_events")
      .update({
        ...resolved,
        dm_status: "SENT",
        dm_sent_at: new Date().toISOString(),
        dm_error: null,
        ...(replyAfterDm ? { reply_status: "PENDING", next_attempt_at: new Date().toISOString() } : {}),
      })
      .eq("id", ev.id)
      .eq("dm_status", "UNKNOWN");
    result = replyAfterDm ? await processEvent(service, ev.id) : "보낸 것으로 처리";
  } else {
    await service.from("post_automation_events").update(resolved).eq("id", ev.id);
    result = await processEvent(service, ev.id, { force: true });
  }
  revalidatePath(PATH);
  return { ok: true, result };
}

// 실패한 DM · 답글 다시 보내기 — 실패는 보내지 못한 것이 확인된 건이라 두 번 갈 걱정이 없다.
// (보내는 도중 끊긴 답글만 달렸는지 모르는 채로 실패가 된다 — 화면이 먼저 확인하라고 안내한다.)
// 두 단계의 버튼 DM 실패는 고객이 버튼을 다시 눌러야 보낼 수 있어 여기서 다루지 않는다.
export async function retryFailedEvent(eventId: string): Promise<ActionResult<{ result: string }>> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  const service = createServiceClient();
  const { data: ev } = await service.from("post_automation_events").select("*").eq("id", eventId).maybeSingle();
  if (!ev || ev.organization_id !== auth.organizationId) return { ok: false, error: "기록을 찾을 수 없어요." };
  const dmFailed = ev.dm_status === "FAILED";
  const replyFailed = ev.reply_status === "FAILED";
  if (!dmFailed && !replyFailed) return { ok: false, error: "다시 보낼 실패 건이 없어요." };
  if (dmFailed && ev.commented_at && Date.now() - new Date(ev.commented_at).getTime() > 7 * DAY_MS) {
    return { ok: false, error: "댓글이 달리고 7일이 지나 DM을 다시 보낼 수 없어요." };
  }
  const { data: a } = await service.from("post_automations").select("status, deleted_at, ends_at").eq("id", ev.automation_id).maybeSingle();
  if (!a || a.deleted_at) return { ok: false, error: "지운 설정의 기록이에요." };
  if (a.status === "ENDED" || (a.ends_at && new Date(a.ends_at).getTime() <= Date.now())) {
    return { ok: false, error: "기간이 끝난 설정이에요. 설정에서 기간을 늘린 뒤 다시 보내 주세요." };
  }

  const { error } = await service
    .from("post_automation_events")
    .update({
      ...(dmFailed ? { dm_status: "PENDING", dm_error: null, attempts: 0 } : {}),
      // DM을 다시 보내면 답글은 DM 성공 뒤에 정해진다 — DM 실패로 건너뛴 답글도 그때 다시
      ...(replyFailed ? { reply_status: "PENDING", reply_error: null } : {}),
      next_attempt_at: new Date().toISOString(),
      locked_at: null,
    })
    .eq("id", ev.id);
  if (error) {
    // 같은 게시물에서 이 사람이 이미 DM을 받았거나 받는 중 (one_dm_per_person)
    if (error.code === "23505") return { ok: false, error: "이 사람은 이 게시물에서 이미 DM을 받았어요." };
    return { ok: false, error: error.message };
  }
  if (a.status !== "ACTIVE") {
    revalidatePath(PATH);
    return { ok: true, result: "자동화가 꺼져 있어요. 다시 켜면 보내요." };
  }
  const result = await processEvent(service, ev.id);
  revalidatePath(PATH);
  return { ok: true, result };
}

// ─────────────────────────────────────────────────────────────────────────────
// 템플릿

export async function saveAutomationTemplate(name: string, config: AutomationConfig): Promise<ActionResult<{ id: string }>> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  const n = name.trim();
  if (!n || n.length > 40) return { ok: false, error: "템플릿 이름은 1~40자로 넣어 주세요." };
  const parsed = configSchema.safeParse(config);
  if (!parsed.success) return { ok: false, error: "설정 형식이 맞지 않아요." };
  const service = createServiceClient();
  const { data, error } = await service
    .from("post_automation_templates")
    .insert({ organization_id: auth.organizationId, name: n, config: parsed.data as unknown as AutomationRow["config"], created_by: auth.userId })
    .select("id")
    .single();
  if (error) return { ok: false, error: error.message };
  revalidatePath(PATH);
  return { ok: true, id: data.id };
}

export async function deleteAutomationTemplate(id: string): Promise<ActionResult> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  const service = createServiceClient();
  const { error } = await service
    .from("post_automation_templates")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", id)
    .eq("organization_id", auth.organizationId);
  if (error) return { ok: false, error: error.message };
  revalidatePath(PATH);
  return { ok: true };
}

// ─────────────────────────────────────────────────────────────────────────────
// 서랍 — 활동 기록 (최근 순)

export interface EventView {
  id: string;
  username: string | null;
  text: string | null;
  commentedAt: string | null;
  source: string;
  keyword: string | null;
  skipReason: string | null;
  dmStatus: string;
  dmFormat: string | null;
  dmFallback: boolean;
  dmError: string | null;
  dmSentAt: string | null;
  step2Status: string;
  replyStatus: string;
  replyText: string | null;
  replyError: string | null;
  resolution: string | null;
}

// 한 번에 읽는 기록 수 — 게시물마다 댓글이 몇백 개씩 쌓여도 서랍이 바로 열리게 나눠 읽는다("더 보기")
const EVENT_PAGE_SIZE = 50;
const EVENT_SELECT =
  "id, commenter_username, comment_text, commented_at, source, matched_keyword, skip_reason, dm_status, dm_format, dm_fallback, dm_error, dm_sent_at, step2_status, reply_status, reply_text, reply_error, resolution, created_at";

export type EventListFilter = "all" | "check" | "fail" | "skip";
export interface EventCursor {
  createdAt: string;
  id: string;
}

/** 활동 기록 한 쪽(최근 순). 거르기는 DB에서 — 화면 숫자(0070 post_automation_stats)와 같은 기준. cursor는 앞 쪽 마지막 기록. */
export async function listAutomationEvents(
  automationId: string,
  opts: { filter?: EventListFilter; cursor?: EventCursor | null } = {},
): Promise<ActionResult<{ events: EventView[]; nextCursor: EventCursor | null }>> {
  const supabase = await createClient();
  // RLS(같은 조직 SELECT)로 읽는다
  let q = supabase
    .from("post_automation_events")
    .select(EVENT_SELECT)
    .eq("automation_id", automationId);
  const filter = opts.filter ?? "all";
  if (filter === "check") q = q.eq("dm_status", "UNKNOWN");
  else if (filter === "fail") q = q.or("dm_status.eq.FAILED,reply_status.eq.FAILED,step2_status.eq.FAILED");
  else if (filter === "skip") q = q.or("skip_reason.not.is.null,dm_status.eq.SKIPPED");
  const c = opts.cursor;
  // 같은 시각이 겹쳐도 빠지지 않게 (시각, id) 순으로 이어 읽는다
  if (c) q = q.or(`created_at.lt."${c.createdAt}",and(created_at.eq."${c.createdAt}",id.lt.${c.id})`);
  const { data, error } = await q
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(EVENT_PAGE_SIZE + 1);
  if (error) return { ok: false, error: error.message };
  const rows = data ?? [];
  const more = rows.length > EVENT_PAGE_SIZE;
  const page = more ? rows.slice(0, EVENT_PAGE_SIZE) : rows;
  const last = page[page.length - 1];
  return {
    ok: true,
    nextCursor: more && last ? { createdAt: last.created_at, id: last.id } : null,
    events: page.map((e) => ({
      id: e.id,
      username: e.commenter_username,
      text: e.comment_text,
      commentedAt: e.commented_at,
      source: e.source,
      keyword: e.matched_keyword,
      skipReason: e.skip_reason,
      dmStatus: e.dm_status,
      dmFormat: e.dm_format,
      dmFallback: e.dm_fallback,
      dmError: e.dm_error,
      dmSentAt: e.dm_sent_at,
      step2Status: e.step2_status,
      replyStatus: e.reply_status,
      replyText: e.reply_text,
      replyError: e.reply_error,
      resolution: e.resolution,
    })),
  };
}
