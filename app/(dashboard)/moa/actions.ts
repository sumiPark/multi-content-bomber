"use server";

import { revalidatePath, updateTag } from "next/cache";
import { z } from "zod";
import { MOA_CACHE_TAG } from "@/lib/moa/public";
import { normalizeSlug, slugProblem } from "@/lib/moa/slug";
import { loadCategoryOptions, productCategoryKeys, type CategoryOption } from "@/lib/moa/categories";
import { applyLinks } from "@/lib/moa/content-links";
import { PAGE_RESTORE_FIELDS, recordHistory, type Snapshot } from "@/lib/moa/history";
import { checkLinksOfPage } from "@/lib/moa/link-check";
import { isShopCode, refreshProductStatuses, type ProductRef } from "@/lib/moa/stock";
import { DEFAULT_THEME, themeSchema } from "@/lib/moa/theme";
import { loadMoaWizardPages, type MoaWizardPage } from "@/lib/moa/wizard-pages";
import { BLOCK_KIND_LABEL, blockDataSchema, groupable, parseVideoLink, parseYoutube, socialItemSchema, STICKER_KINDS, type MoaBlockKind } from "@/lib/moa/types";
import { parseProductUrl } from "@/lib/products/landing-check";
import { fetchLandingProduct, ShopApiError } from "@/lib/products/shop-api";
import { SHOPS, SHOP_CODES, type ShopCode } from "@/lib/products/shops";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import type { Database, Json } from "@/types/database";

// 모아링크 서버 액션 (0063). 새 테이블은 authenticated에 쓰기 정책이 없어 모든 쓰기는 service_role로 하고,
// 권한(ADMIN · MANAGER)과 조직 범위는 여기서 직접 확인한다. 바꾼 뒤에는 공개 페이지 캐시를 바로 비운다.

export type ActionResult<T = object> = ({ ok: true } & T) | { ok: false; error: string };

type Service = ReturnType<typeof createServiceClient>;
type BlockInsert = Database["public"]["Tables"]["moa_blocks"]["Insert"];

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
  if (profile.role !== "ADMIN" && profile.role !== "MANAGER") return { error: "모아링크는 관리자 · 매니저만 바꿀 수 있어요." };
  return { userId: user.id, organizationId: profile.organization_id };
}

function fail(err: unknown): { ok: false; error: string } {
  return { ok: false, error: err instanceof Error ? err.message : String(err) };
}

/** 바뀐 내용을 공개 페이지 · 관리 화면에 바로 반영 */
function refreshViews(...pageIds: string[]) {
  updateTag(MOA_CACHE_TAG);
  revalidatePath("/moa");
  for (const id of new Set(pageIds)) revalidatePath(`/moa/${id}`);
}

// ---------------------------------------------------------------------
// 변경 이력 (0064) — 바꾸기 직전 상태를 남긴다. 되돌리기는 그 상태로 돌아간다.
// 주소(slug)와 공개 상태는 되돌리지 않는다(옛 주소 연결 · 공개 여부는 따로 정하는 일이라).
// ---------------------------------------------------------------------

/** 공통 블록이면 같은 묶음의 모든 블록(지우지 않은 것), 아니면 그 블록 하나 */
async function sharedGroup(service: Service, block: Database["public"]["Tables"]["moa_blocks"]["Row"]) {
  if (!block.shared_key) return [block];
  const { data } = await service
    .from("moa_blocks")
    .select("*")
    .eq("shared_key", block.shared_key)
    .eq("organization_id", block.organization_id)
    .is("deleted_at", null);
  return data && data.length > 0 ? data : [block];
}

function blockLabel(b: { kind: string; title: string; shop_product_id: number | null }): string {
  return b.title || (b.shop_product_id ? `상품 ${b.shop_product_id}` : BLOCK_KIND_LABEL[b.kind as MoaBlockKind]);
}

async function ownPage(service: Service, auth: Auth, pageId: string) {
  const { data } = await service.from("moa_pages").select("*").eq("id", pageId).maybeSingle();
  if (!data || data.organization_id !== auth.organizationId) throw new Error("페이지를 찾을 수 없어요.");
  return data;
}

async function ownBlock(service: Service, auth: Auth, blockId: string) {
  const { data } = await service.from("moa_blocks").select("*").eq("id", blockId).maybeSingle();
  if (!data || data.organization_id !== auth.organizationId || data.deleted_at) throw new Error("블록을 찾을 수 없어요.");
  return data;
}

const uuid = z.string().uuid();
const httpUrl = z
  .string()
  .trim()
  .max(1000)
  .refine((v) => /^https?:\/\/[^\s]+$/i.test(v), "주소는 http:// 또는 https://로 시작해야 해요.");

// ---------------------------------------------------------------------
// 페이지
// ---------------------------------------------------------------------

async function slugTaken(service: Service, slug: string, exceptPageId?: string): Promise<boolean> {
  const { data: page } = await service.from("moa_pages").select("id").eq("slug", slug).maybeSingle();
  if (page && page.id !== exceptPageId) return true;
  const { data: moved } = await service.from("moa_slug_redirects").select("page_id").eq("old_slug", slug).maybeSingle();
  return !!moved && moved.page_id !== exceptPageId;
}

async function freeSlug(service: Service, base: string): Promise<string> {
  let root = normalizeSlug(base);
  if (slugProblem(root)) root = `page-${crypto.randomUUID().slice(0, 6)}`;
  for (let i = 0; i < 50; i++) {
    const candidate = i === 0 ? root : `${root.slice(0, 36)}-${i + 1}`;
    if (!slugProblem(candidate) && !(await slugTaken(service, candidate))) return candidate;
  }
  return `page-${crypto.randomUUID().slice(0, 8)}`;
}

/** 인스타 프로필 사진 주소는 시간이 지나면 막힌다 — 처음 만들 때 모아링크 저장소로 복사해 둔다 */
async function copyAvatar(service: Service, organizationId: string, src: string | null): Promise<string | null> {
  if (!src) return null;
  try {
    const res = await fetch(src, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) return null;
    const type = res.headers.get("content-type")?.split(";")[0] ?? "image/jpeg";
    const ext = type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg";
    const path = `${organizationId}/${crypto.randomUUID()}.${ext}`;
    const { error } = await service.storage
      .from("moa")
      .upload(path, Buffer.from(await res.arrayBuffer()), { contentType: ext === "jpg" ? "image/jpeg" : type });
    if (error) return null;
    return service.storage.from("moa").getPublicUrl(path).data.publicUrl;
  } catch {
    return null;
  }
}

export async function createPage(input: { socialAccountId: string }): Promise<ActionResult<{ pageId: string }>> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  const parsed = z.object({ socialAccountId: uuid }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "계정을 다시 골라 주세요." };
  try {
    const service = createServiceClient();
    const { data: account } = await service
      .from("social_accounts")
      .select("id, organization_id, platform, display_name, avatar_url")
      .eq("id", parsed.data.socialAccountId)
      .maybeSingle();
    if (!account || account.organization_id !== auth.organizationId) return { ok: false, error: "계정을 찾을 수 없어요." };
    const { data: existing } = await service.from("moa_pages").select("id").eq("social_account_id", account.id).maybeSingle();
    if (existing) return { ok: true, pageId: existing.id };

    const name = account.display_name ?? "";
    const slug = await freeSlug(service, name);
    const avatar = await copyAvatar(service, auth.organizationId, account.avatar_url);
    const { data: page, error } = await service
      .from("moa_pages")
      .insert({
        organization_id: auth.organizationId,
        social_account_id: account.id,
        slug,
        title: name,
        avatar_url: avatar,
        theme: DEFAULT_THEME as unknown as Json,
        created_by: auth.userId,
      })
      .select("id")
      .single();
    if (error || !page) return { ok: false, error: `페이지를 만들지 못했어요: ${error?.message ?? ""}` };

    // 기본 구성: 최근 소개한 상품 구역 + (인스타 계정이면) 인스타 버튼
    const blocks: BlockInsert[] = [
      { page_id: page.id, organization_id: auth.organizationId, kind: "AUTO_SECTION", position: 10, title: "최근 소개한 상품", data: { layout: "list" } },
    ];
    if (account.platform === "INSTAGRAM" && name) {
      blocks.push({
        page_id: page.id,
        organization_id: auth.organizationId,
        kind: "SOCIAL",
        position: 20,
        data: { items: [{ type: "instagram", url: `https://www.instagram.com/${name}/` }] },
      });
    }
    const { error: blockError } = await service.from("moa_blocks").insert(blocks, { defaultToNull: false });
    if (blockError) console.error("[moa] 기본 블록 실패:", blockError.message);

    refreshViews(page.id);
    return { ok: true, pageId: page.id };
  } catch (err) {
    return fail(err);
  }
}

const pageSettingsSchema = z.object({
  pageId: uuid,
  slug: z.string().trim().max(60),
  title: z.string().trim().max(60),
  bio: z.string().trim().max(300),
  hideSoldOut: z.boolean(),
  // 한줄공지 (0066) — 문구를 비우면 꺼진다
  noticeText: z.string().trim().max(100, "한줄공지는 100자까지 쓸 수 있어요.").default(""),
  noticeUrl: z.union([z.string().trim().url("공지 링크 주소를 확인해 주세요.").max(500).refine((u) => /^https?:\/\//i.test(u), "공지 링크는 http:// 또는 https://로 시작해야 해요."), z.literal(""), z.null()]).default(null),
});

export async function updatePageSettings(input: z.input<typeof pageSettingsSchema>): Promise<ActionResult<{ slug: string }>> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  const parsed = pageSettingsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "입력을 확인해 주세요." };
  try {
    const service = createServiceClient();
    const page = await ownPage(service, auth, parsed.data.pageId);
    const slug = normalizeSlug(parsed.data.slug);
    if (slug !== page.slug) {
      const problem = slugProblem(slug);
      if (problem) return { ok: false, error: problem };
      if (await slugTaken(service, slug, page.id)) return { ok: false, error: "이미 쓰고 있는 주소예요." };
    }
    await recordHistory(service, auth, [page.id], "SETTINGS", "프로필 · 설정 저장");
    const { error } = await service
      .from("moa_pages")
      .update({
        slug,
        title: parsed.data.title,
        bio: parsed.data.bio,
        hide_sold_out: parsed.data.hideSoldOut,
        notice_text: parsed.data.noticeText,
        notice_url: parsed.data.noticeText && parsed.data.noticeUrl ? parsed.data.noticeUrl : null,
      })
      .eq("id", page.id);
    if (error) return { ok: false, error: `저장하지 못했어요: ${error.message}` };
    if (slug !== page.slug) {
      // 옛 주소 → 이 페이지. 새 주소가 예전 이 페이지의 옛 주소였다면 그 연결은 지운다.
      await service.from("moa_slug_redirects").delete().eq("old_slug", slug);
      await service.from("moa_slug_redirects").upsert({ old_slug: page.slug, page_id: page.id }, { onConflict: "old_slug" });
    }
    refreshViews(page.id);
    return { ok: true, slug };
  } catch (err) {
    return fail(err);
  }
}

export async function updateTheme(input: { pageId: string; theme: unknown }): Promise<ActionResult> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  const theme = themeSchema.safeParse(input.theme);
  if (!uuid.safeParse(input.pageId).success || !theme.success) return { ok: false, error: "디자인 값을 확인해 주세요." };
  try {
    const service = createServiceClient();
    const page = await ownPage(service, auth, input.pageId);
    await recordHistory(service, auth, [page.id], "THEME", "디자인 저장");
    const { error } = await service.from("moa_pages").update({ theme: theme.data as unknown as Json }).eq("id", page.id);
    if (error) return { ok: false, error: `저장하지 못했어요: ${error.message}` };
    refreshViews(page.id);
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

/** 프로필 사진 — 화면이 moa 저장소에 올린 뒤 주소를 넘긴다(null이면 지움) */
export async function updateAvatar(input: { pageId: string; url: string | null }): Promise<ActionResult> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  if (input.url !== null && !isOwnStorageUrl(input.url, auth.organizationId)) return { ok: false, error: "사진 주소가 올바르지 않아요." };
  try {
    const service = createServiceClient();
    const page = await ownPage(service, auth, input.pageId);
    await recordHistory(service, auth, [page.id], "AVATAR", input.url ? "프로필 사진 바꿈" : "프로필 사진 지움");
    const { error } = await service.from("moa_pages").update({ avatar_url: input.url }).eq("id", page.id);
    if (error) return { ok: false, error: `저장하지 못했어요: ${error.message}` };
    refreshViews(page.id);
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

function isOwnStorageUrl(url: string, organizationId: string): boolean {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "");
  return !!base && url.startsWith(`${base}/storage/v1/object/public/moa/${organizationId}/`);
}

export async function setPageStatus(input: { pageId: string; status: "PUBLISHED" | "PAUSED" | "DRAFT" }): Promise<ActionResult> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  if (!["PUBLISHED", "PAUSED", "DRAFT"].includes(input.status)) return { ok: false, error: "상태 값이 올바르지 않아요." };
  try {
    const service = createServiceClient();
    const page = await ownPage(service, auth, input.pageId);
    const { error } = await service
      .from("moa_pages")
      .update({
        status: input.status,
        ...(input.status === "PUBLISHED" && !page.published_at ? { published_at: new Date().toISOString() } : {}),
      })
      .eq("id", page.id);
    if (error) return { ok: false, error: `바꾸지 못했어요: ${error.message}` };
    refreshViews(page.id);
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

// ---------------------------------------------------------------------
// 블록
// ---------------------------------------------------------------------

const isoOrNull = z
  .string()
  .nullable()
  .refine((v) => v === null || !Number.isNaN(Date.parse(v)), "날짜를 확인해 주세요.");

const blockFieldsSchema = z.object({
  title: z.string().trim().max(80).default(""),
  subtitle: z.string().trim().max(300).default(""),
  url: z.union([httpUrl, z.literal(""), z.null()]).default(null),
  imageUrl: z.union([httpUrl, z.literal(""), z.null()]).default(null),
  shop: z.enum(SHOP_CODES as [ShopCode, ...ShopCode[]]).nullable().default(null),
  productId: z.number().int().positive().nullable().default(null),
  startsAt: isoOrNull.default(null),
  endsAt: isoOrNull.default(null),
  enabled: z.boolean().default(true),
  inAutoSection: z.boolean().default(false),
  pinned: z.boolean().default(false),
  data: blockDataSchema.default({}),
  // 품절일 때 대신 보여 줄 상품 (상품 카드만, 0064)
  altShop: z.enum(SHOP_CODES as [ShopCode, ...ShopCode[]]).nullable().default(null),
  altProductId: z.number().int().positive().nullable().default(null),
});
export type BlockFieldsInput = z.input<typeof blockFieldsSchema>;

/** 종류별 필수 값 확인 → DB 값 */
function blockColumns(kind: MoaBlockKind, f: z.output<typeof blockFieldsSchema>): { error: string } | Partial<BlockInsert> {
  const url = f.url || null;
  const imageUrl = f.imageUrl || null;
  if (f.startsAt && f.endsAt && Date.parse(f.startsAt) >= Date.parse(f.endsAt)) return { error: "종료 시각은 시작 시각보다 뒤여야 해요." };
  const product = f.shop && f.productId ? { shop_code: f.shop, shop_product_id: f.productId } : { shop_code: null, shop_product_id: null };
  let data = f.data;
  switch (kind) {
    case "PRODUCT":
      if (!f.shop || !f.productId) return { error: "상품을 골라 주세요." };
      if (f.altShop === f.shop && f.altProductId === f.productId) return { error: "대체 상품은 원래 상품과 달라야 해요." };
      if (f.data.videoUrl) {
        const video = parseVideoLink(f.data.videoUrl);
        if (!video) return { error: "영상 링크는 유튜브 · 인스타그램 · 틱톡 게시물 주소만 넣을 수 있어요." };
        data = { ...f.data, videoUrl: video.url };
      } else {
        data = { ...f.data, videoUrl: undefined, videoAuto: undefined };
      }
      break;
    case "LINK":
      if (!url) return { error: "링크 주소를 넣어 주세요." };
      if (!f.title) return { error: "버튼에 보일 이름을 넣어 주세요." };
      if ((f.data.style === "card" || f.data.style === "background") && !imageUrl) return { error: "카드 · 배경 스타일은 이미지를 올려 주세요." };
      break;
    case "BANNER":
      if (!imageUrl) return { error: "배너 이미지를 올려 주세요." };
      if (!url && !f.productId) return { error: "배너를 누르면 갈 주소나 상품을 넣어 주세요." };
      break;
    case "HEADING":
      if (!f.title && !f.subtitle) return { error: "제목이나 설명을 넣어 주세요." };
      break;
    case "SOCIAL": {
      const items = (f.data.items ?? []).filter((i) => i.url);
      if (items.length === 0) return { error: "버튼을 하나 이상 넣어 주세요." };
      for (const item of items) {
        const ok = socialItemSchema.safeParse(item).success && (item.type === "email" || item.type === "phone" || /^https?:\/\//i.test(item.url));
        if (!ok) return { error: "SNS 버튼 주소는 http:// 또는 https://로 시작해야 해요(이메일 · 전화 제외)." };
      }
      data = { ...f.data, items };
      break;
    }
    case "AUTO_SECTION":
      break;
    case "GROUP":
      if (!f.title) return { error: "그룹 이름을 넣어 주세요." };
      data = {
        showTitle: !!f.data.showTitle,
        layout: f.data.layout ?? "list",
        ...(f.data.autoCategories?.length ? { autoCategories: [...new Set(f.data.autoCategories)] } : {}),
      };
      break;
    case "VIDEO":
      if (!parseYoutube(url)) return { error: "유튜브 영상 · 쇼츠 주소를 넣어 주세요." };
      break;
    case "DIVIDER":
      data = { line: f.data.line ?? "solid" };
      break;
  }
  // 스티커는 링크 · 상품 · 배너만, 같은 스티커는 한 번
  if (STICKER_KINDS.includes(kind) && data.stickers) data = { ...data, stickers: [...new Set(data.stickers)].slice(0, 3) };
  else if (data.stickers) data = { ...data, stickers: undefined };
  return {
    title: f.title,
    subtitle: f.subtitle,
    url: kind === "PRODUCT" ? null : url,
    image_url: imageUrl,
    ...(kind === "PRODUCT" || kind === "BANNER" ? product : { shop_code: null, shop_product_id: null }),
    starts_at: f.startsAt,
    ends_at: f.endsAt,
    enabled: f.enabled,
    in_auto_section: kind === "PRODUCT" ? f.inAutoSection : false,
    pinned: kind === "PRODUCT" && f.inAutoSection ? f.pinned : false,
    data: data as Json,
    alt_shop_code: kind === "PRODUCT" && f.altShop && f.altProductId ? f.altShop : null,
    alt_shop_product_id: kind === "PRODUCT" && f.altShop && f.altProductId ? f.altProductId : null,
    // 주소가 바뀌면 깨진 링크 점검을 다시 받게 비운다
    link_status: null,
    link_error: null,
    link_checked_at: null,
  };
}

/** 상품 · 대체 상품을 바로 조회해 미리보기에 이름 · 사진이 보이게 한다 */
async function checkProductSoon(service: Service, refs: { shop: string | null | undefined; id: number | null | undefined }[]) {
  const ok: ProductRef[] = [];
  for (const r of refs) if (isShopCode(r.shop) && r.id) ok.push({ shop: r.shop, id: r.id });
  if (ok.length === 0) return;
  await refreshProductStatuses(service, ok, Date.now() + 10_000).catch((err) => console.error("[moa] 상품 조회 실패:", err));
}

/** 블록을 넣을 그룹 확인 (0066) — 같은 페이지의 살아 있는 그룹이고, 넣을 수 있는 블록이어야 한다 */
async function checkGroup(
  service: Service,
  pageId: string,
  groupId: string | null | undefined,
  kind: MoaBlockKind,
  inAutoSection: boolean | undefined,
): Promise<{ error: string } | { groupId: string | null }> {
  if (!groupId) return { groupId: null };
  if (!uuid.safeParse(groupId).success) return { error: "그룹을 다시 골라 주세요." };
  if (!groupable(kind) || inAutoSection) return { error: "이 블록은 그룹에 넣을 수 없어요." };
  const { data: g } = await service.from("moa_blocks").select("id, page_id, kind, deleted_at").eq("id", groupId).maybeSingle();
  if (!g || g.page_id !== pageId || g.kind !== "GROUP" || g.deleted_at) return { error: "그룹을 찾을 수 없어요. 다시 골라 주세요." };
  return { groupId: g.id };
}

async function nextPosition(service: Service, pageId: string): Promise<number> {
  const { data: last } = await service
    .from("moa_blocks")
    .select("position")
    .eq("page_id", pageId)
    .is("deleted_at", null)
    .order("position", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (last?.position ?? 0) + 10;
}

/**
 * 블록 추가. alsoPageIds를 주면 다른 페이지에도 같은 블록을 넣고 공통 블록으로 묶는다(0064) —
 * 이후 고치기 · 켜기/끄기가 묶음 전체에 적용된다. 최근 소개한 상품 구역 카드는 페이지마다 따로라 묶지 않는다.
 */
export async function addBlock(input: {
  pageId: string;
  kind: MoaBlockKind;
  fields: BlockFieldsInput;
  alsoPageIds?: string[];
  /** 넣을 그룹 (0066) — 이 페이지에만 적용, 다른 페이지에 같이 넣은 블록은 그룹 밖에 둔다 */
  groupId?: string | null;
}): Promise<ActionResult<{ blockId: string; pages: number }>> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  if (!uuid.safeParse(input.pageId).success || input.kind === "AUTO_SECTION") return { ok: false, error: "블록 종류를 확인해 주세요." };
  const fields = blockFieldsSchema.safeParse(input.fields);
  if (!fields.success) return { ok: false, error: fields.error.issues[0]?.message ?? "입력을 확인해 주세요." };
  const cols = blockColumns(input.kind, fields.data);
  if ("error" in cols) return { ok: false, error: cols.error as string };
  const also = z.array(uuid).max(50).safeParse(input.alsoPageIds ?? []);
  if (!also.success) return { ok: false, error: "같이 넣을 페이지를 다시 골라 주세요." };
  try {
    const service = createServiceClient();
    const page = await ownPage(service, auth, input.pageId);
    const grouped = await checkGroup(service, page.id, input.groupId, input.kind, cols.in_auto_section);
    if ("error" in grouped) return { ok: false, error: grouped.error };
    const others = cols.in_auto_section || input.kind === "GROUP" ? [] : [...new Set(also.data)].filter((id) => id !== page.id);
    if (others.length > 0) {
      const targets = [page, ...(await Promise.all(others.map((id) => ownPage(service, auth, id))))];
      await recordHistory(service, auth, targets.map((t) => t.id), "BLOCK_ADD", `${BLOCK_KIND_LABEL[input.kind]} 추가(공통 블록)`);
      const sharedKey = crypto.randomUUID();
      let firstId = "";
      for (const t of targets) {
        const { data: block, error } = await service
          .from("moa_blocks")
          .insert({
            page_id: t.id,
            organization_id: auth.organizationId,
            kind: input.kind,
            position: await nextPosition(service, t.id),
            shared_key: sharedKey,
            group_id: t.id === page.id ? grouped.groupId : null,
            ...cols,
          })
          .select("id")
          .single();
        if (error || !block) return { ok: false, error: `${t.title || t.slug} 페이지에 추가하지 못했어요: ${error?.message ?? ""}` };
        if (t.id === page.id) firstId = block.id;
      }
      await checkProductSoon(service, [
        { shop: cols.shop_code, id: cols.shop_product_id },
        { shop: cols.alt_shop_code, id: cols.alt_shop_product_id },
      ]);
      refreshViews(...targets.map((t) => t.id));
      return { ok: true, blockId: firstId, pages: targets.length };
    }

    // 자동 구역의 같은 상품은 하나만 — 이미 있으면 맨 위로 올리고 켠다
    if (input.kind === "PRODUCT" && cols.in_auto_section) {
      const { data: dup } = await service
        .from("moa_blocks")
        .select("id")
        .eq("page_id", page.id)
        .eq("in_auto_section", true)
        .eq("shop_code", cols.shop_code!)
        .eq("shop_product_id", cols.shop_product_id!)
        .is("deleted_at", null)
        .maybeSingle();
      if (dup) {
        await recordHistory(service, auth, [page.id], "BLOCK_ADD", "최근 소개한 상품 맨 위로");
        await service.from("moa_blocks").update({ surfaced_at: new Date().toISOString(), enabled: true }).eq("id", dup.id);
        refreshViews(page.id);
        return { ok: true, blockId: dup.id, pages: 1 };
      }
    }

    await recordHistory(service, auth, [page.id], "BLOCK_ADD", `${BLOCK_KIND_LABEL[input.kind]} 추가`);
    const { data: block, error } = await service
      .from("moa_blocks")
      .insert({
        page_id: page.id,
        organization_id: auth.organizationId,
        kind: input.kind,
        position: await nextPosition(service, page.id),
        group_id: grouped.groupId,
        ...cols,
      })
      .select("id")
      .single();
    if (error || !block) return { ok: false, error: `추가하지 못했어요: ${error?.message ?? ""}` };
    await checkProductSoon(service, [
      { shop: cols.shop_code, id: cols.shop_product_id },
      { shop: cols.alt_shop_code, id: cols.alt_shop_product_id },
    ]);
    refreshViews(page.id);
    return { ok: true, blockId: block.id, pages: 1 };
  } catch (err) {
    return fail(err);
  }
}

/** 공통 묶음에 블록이 하나만 남으면 묶음 표시를 지운다 */
async function tidyShared(service: Service, sharedKey: string | null) {
  if (!sharedKey) return;
  const { data } = await service.from("moa_blocks").select("id").eq("shared_key", sharedKey).is("deleted_at", null);
  if (data && data.length === 1) await service.from("moa_blocks").update({ shared_key: null }).eq("id", data[0].id);
}

/**
 * 블록 고치기. 공통 블록이면 scope "all"(기본)은 묶음 전체에, "this"는 이 페이지 블록만 고치고 묶음에서 뺀다.
 */
export async function updateBlock(input: {
  blockId: string;
  fields: BlockFieldsInput;
  scope?: "all" | "this";
  /** 옮길 그룹 (0066). undefined면 그대로, null이면 그룹 밖으로. 이 블록에만 적용한다. */
  groupId?: string | null;
}): Promise<ActionResult<{ pages: number }>> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  const fields = blockFieldsSchema.safeParse(input.fields);
  if (!uuid.safeParse(input.blockId).success || !fields.success) {
    return { ok: false, error: fields.success ? "블록을 다시 골라 주세요." : (fields.error.issues[0]?.message ?? "입력을 확인해 주세요.") };
  }
  try {
    const service = createServiceClient();
    const block = await ownBlock(service, auth, input.blockId);
    const cols = blockColumns(block.kind, fields.data);
    if ("error" in cols) return { ok: false, error: cols.error as string };
    // 주소가 그대로면 깨진 링크 점검 결과를 유지한다
    if (cols.url === block.url && JSON.stringify(cols.data) === JSON.stringify(block.data)) {
      delete cols.link_status;
      delete cols.link_error;
      delete cols.link_checked_at;
    }
    // 자동 구역의 같은 상품은 하나만
    if (block.kind === "PRODUCT" && cols.in_auto_section) {
      const { data: dup } = await service
        .from("moa_blocks")
        .select("id")
        .eq("page_id", block.page_id)
        .eq("in_auto_section", true)
        .eq("shop_code", cols.shop_code!)
        .eq("shop_product_id", cols.shop_product_id!)
        .is("deleted_at", null)
        .neq("id", block.id)
        .maybeSingle();
      if (dup) return { ok: false, error: "이 상품은 이미 최근 소개한 상품 구역에 있어요." };
    }

    const detach = input.scope === "this" && !!block.shared_key;
    const group = detach ? [block] : await sharedGroup(service, block);
    await recordHistory(service, auth, group.map((b) => b.page_id), "BLOCK_EDIT", `${blockLabel(block)} 고침${group.length > 1 ? "(공통 블록)" : ""}`);
    const { error } = await service
      .from("moa_blocks")
      .update({ ...cols, ...(detach ? { shared_key: null } : {}) })
      .in("id", group.map((b) => b.id));
    if (error) return { ok: false, error: `저장하지 못했어요: ${error.message}` };
    if (detach) await tidyShared(service, block.shared_key);
    // 그룹 옮기기 — 옮긴 곳의 맨 아래로
    if (input.groupId !== undefined && (input.groupId ?? null) !== block.group_id) {
      const grouped = await checkGroup(service, block.page_id, input.groupId, block.kind, cols.in_auto_section);
      if ("error" in grouped) return { ok: false, error: grouped.error };
      const { error: moveError } = await service
        .from("moa_blocks")
        .update({ group_id: grouped.groupId, position: await nextPosition(service, block.page_id) })
        .eq("id", block.id);
      if (moveError) return { ok: false, error: `그룹을 옮기지 못했어요: ${moveError.message}` };
    }
    if (
      cols.shop_code !== block.shop_code ||
      cols.shop_product_id !== block.shop_product_id ||
      cols.alt_shop_code !== block.alt_shop_code ||
      cols.alt_shop_product_id !== block.alt_shop_product_id
    ) {
      await checkProductSoon(service, [
        { shop: cols.shop_code, id: cols.shop_product_id },
        { shop: cols.alt_shop_code, id: cols.alt_shop_product_id },
      ]);
    }
    refreshViews(...group.map((b) => b.page_id));
    return { ok: true, pages: new Set(group.map((b) => b.page_id)).size };
  } catch (err) {
    return fail(err);
  }
}

/**
 * 켜기 · 끄기 · 고정 (관리자 값 — 판매 상태와 따로 저장). 켜기 · 끄기는 공통 블록 묶음 전체에 적용한다.
 * reenableOnRestock: 판매 중이 아닌 상품 카드를 끌 때 "재입고되면 다시 켜기"(0065). 판매 중인 상품이면 무시한다.
 */
export async function toggleBlock(input: {
  blockId: string;
  enabled?: boolean;
  pinned?: boolean;
  reenableOnRestock?: boolean;
}): Promise<ActionResult<{ pages: number; reenable: boolean }>> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  try {
    const service = createServiceClient();
    const block = await ownBlock(service, auth, input.blockId);
    if (typeof input.pinned === "boolean" && block.in_auto_section) {
      await recordHistory(service, auth, [block.page_id], "BLOCK_PIN", `${blockLabel(block)} ${input.pinned ? "고정" : "고정 풂"}`);
      const { error } = await service.from("moa_blocks").update({ pinned: input.pinned }).eq("id", block.id);
      if (error) return { ok: false, error: `바꾸지 못했어요: ${error.message}` };
      refreshViews(block.page_id);
      return { ok: true, pages: 1, reenable: false };
    }
    if (typeof input.enabled !== "boolean") return { ok: true, pages: 1, reenable: false };
    // 재입고되면 다시 켜기 — 상품 카드이고 지금 판매 중이 아닐 때만
    let reenable = false;
    if (!input.enabled && input.reenableOnRestock && block.kind === "PRODUCT" && isShopCode(block.shop_code) && block.shop_product_id != null) {
      const { data: st } = await service
        .from("moa_product_status")
        .select("landing_status")
        .eq("shop_code", block.shop_code)
        .eq("shop_product_id", block.shop_product_id)
        .maybeSingle();
      reenable = st?.landing_status !== "on_sale";
    }
    const group = await sharedGroup(service, block);
    await recordHistory(
      service,
      auth,
      group.map((b) => b.page_id),
      "BLOCK_TOGGLE",
      `${blockLabel(block)} ${input.enabled ? "켬" : reenable ? "끔(재입고되면 켬)" : "끔"}`,
    );
    const { error } = await service
      .from("moa_blocks")
      .update({ enabled: input.enabled, reenable_on_restock: reenable })
      .in("id", group.map((b) => b.id));
    if (error) return { ok: false, error: `바꾸지 못했어요: ${error.message}` };
    refreshViews(...group.map((b) => b.page_id));
    return { ok: true, pages: new Set(group.map((b) => b.page_id)).size, reenable };
  } catch (err) {
    return fail(err);
  }
}

/** 지우기 — 지난 통계를 남기려고 표시만 한다. 공통 블록은 scope "all"이면 모든 페이지에서, "this"(기본)면 이 페이지에서만. */
export async function deleteBlock(input: { blockId: string; scope?: "all" | "this" }): Promise<ActionResult<{ pages: number }>> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  try {
    const service = createServiceClient();
    const block = await ownBlock(service, auth, input.blockId);
    if (block.kind === "AUTO_SECTION") return { ok: false, error: "최근 소개한 상품 구역은 지울 수 없어요. 끄기로 숨겨 주세요." };
    const group = input.scope === "all" ? await sharedGroup(service, block) : [block];
    await recordHistory(service, auth, group.map((b) => b.page_id), "BLOCK_DELETE", `${blockLabel(block)} 지움`);
    if (block.kind === "GROUP") {
      // 그룹만 지우고 안의 블록은 그룹이 있던 자리에 그대로 꺼내 둔다
      const { data: members } = await service
        .from("moa_blocks")
        .select("id")
        .eq("group_id", block.id)
        .is("deleted_at", null)
        .order("position", { ascending: true });
      const moved = await Promise.all(
        (members ?? []).map((m, i) => service.from("moa_blocks").update({ group_id: null, position: block.position + i + 1 }).eq("id", m.id)),
      );
      const moveFailed = moved.find((r) => r.error);
      if (moveFailed?.error) return { ok: false, error: `그룹 안 블록을 꺼내지 못했어요: ${moveFailed.error.message}` };
    }
    const { error } = await service
      .from("moa_blocks")
      .update({ deleted_at: new Date().toISOString() })
      .in("id", group.map((b) => b.id));
    if (error) return { ok: false, error: `지우지 못했어요: ${error.message}` };
    await tidyShared(service, block.shared_key);
    refreshViews(...group.map((b) => b.page_id));
    return { ok: true, pages: new Set(group.map((b) => b.page_id)).size };
  } catch (err) {
    return fail(err);
  }
}

/** 메인 목록 순서 저장 (자동 구역 안의 카드는 최근 소개 순이라 제외) */
export async function reorderBlocks(input: { pageId: string; blockIds: string[] }): Promise<ActionResult> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  const parsed = z.object({ pageId: uuid, blockIds: z.array(uuid).max(200) }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "순서를 다시 정해 주세요." };
  try {
    const service = createServiceClient();
    const page = await ownPage(service, auth, parsed.data.pageId);
    const { data: blocks } = await service.from("moa_blocks").select("id").eq("page_id", page.id).is("deleted_at", null);
    const mine = new Set((blocks ?? []).map((b) => b.id));
    const ids = parsed.data.blockIds.filter((id) => mine.has(id));
    await recordHistory(service, auth, [page.id], "REORDER", "블록 순서 바꿈");
    const results = await Promise.all(
      ids.map((id, i) => service.from("moa_blocks").update({ position: (i + 1) * 10 }).eq("id", id)),
    );
    const failed = results.find((r) => r.error);
    if (failed?.error) return { ok: false, error: `순서를 저장하지 못했어요: ${failed.error.message}` };
    refreshViews(page.id);
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

/**
 * 끌어서 옮기기 (0066, 2026-12-02) — 그룹을 바꾸고 옮긴 곳의 순서까지 한 번에 저장한다.
 *   groupId가 null이면 그룹 밖(메인 목록). 이 블록에만 적용한다(공통 블록 묶음의 다른 페이지는 그대로 — 고치기 창의 그룹 옮기기와 같다).
 *   toAuto: "최근 소개한 상품" 구역으로 넣기 — 상품 카드만, 구역 맨 아래(가장 오래된 카드보다 1초 앞 소개 시각, 사용자 결정).
 *   구역 안 카드를 메인 · 그룹으로 옮기면 보통 카드가 된다(고정은 풀린다).
 */
export async function moveBlock(input: {
  blockId: string;
  groupId: string | null;
  toAuto?: boolean;
  orderIds: string[];
}): Promise<ActionResult> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  const parsed = z
    .object({ blockId: uuid, groupId: uuid.nullable(), toAuto: z.boolean().default(false), orderIds: z.array(uuid).max(200) })
    .safeParse(input);
  if (!parsed.success) return { ok: false, error: "옮길 곳을 다시 정해 주세요." };
  try {
    const service = createServiceClient();
    const block = await ownBlock(service, auth, parsed.data.blockId);

    if (parsed.data.toAuto) {
      if (block.kind !== "PRODUCT") return { ok: false, error: "최근 소개한 상품 구역에는 상품 카드만 넣을 수 있어요." };
      if (block.in_auto_section) return { ok: true };
      // 자동 구역의 같은 상품은 하나만 (updateBlock과 같은 규칙)
      const { data: dup } = await service
        .from("moa_blocks")
        .select("id")
        .eq("page_id", block.page_id)
        .eq("in_auto_section", true)
        .eq("shop_code", block.shop_code!)
        .eq("shop_product_id", block.shop_product_id!)
        .is("deleted_at", null)
        .neq("id", block.id)
        .maybeSingle();
      if (dup) return { ok: false, error: "이 상품은 이미 최근 소개한 상품 구역에 있어요." };
      const { data: oldest } = await service
        .from("moa_blocks")
        .select("surfaced_at")
        .eq("page_id", block.page_id)
        .eq("in_auto_section", true)
        .is("deleted_at", null)
        .order("surfaced_at", { ascending: true })
        .limit(1)
        .maybeSingle();
      const surfacedAt = oldest ? new Date(Date.parse(oldest.surfaced_at) - 1000).toISOString() : new Date().toISOString();
      await recordHistory(service, auth, [block.page_id], "REORDER", `${blockLabel(block)} 최근 소개한 상품 구역으로 옮김`);
      const { error } = await service
        .from("moa_blocks")
        .update({ in_auto_section: true, group_id: null, pinned: false, surfaced_at: surfacedAt })
        .eq("id", block.id);
      if (error) return { ok: false, error: `옮기지 못했어요: ${error.message}` };
      refreshViews(block.page_id);
      return { ok: true };
    }

    const grouped = await checkGroup(service, block.page_id, parsed.data.groupId, block.kind, false);
    if ("error" in grouped) return { ok: false, error: grouped.error };

    // 순서는 같은 페이지의 살아 있는 블록만(자동 구역 카드 · 그룹 자신 제외), 옮기는 블록은 꼭 들어가게
    const { data: blocks } = await service
      .from("moa_blocks")
      .select("id, in_auto_section")
      .eq("page_id", block.page_id)
      .is("deleted_at", null);
    const mine = new Set((blocks ?? []).filter((b) => !b.in_auto_section && b.id !== grouped.groupId).map((b) => b.id));
    const ids = [...new Set(parsed.data.orderIds)].filter((id) => mine.has(id));
    if (!ids.includes(block.id)) ids.push(block.id);

    await recordHistory(
      service,
      auth,
      [block.page_id],
      "REORDER",
      `${blockLabel(block)} ${grouped.groupId ? "그룹 안으로" : block.in_auto_section ? "최근 소개한 상품 구역 밖으로" : "그룹 밖으로"} 옮김`,
    );
    if ((block.group_id ?? null) !== grouped.groupId || block.in_auto_section) {
      const { error } = await service
        .from("moa_blocks")
        .update({ group_id: grouped.groupId, ...(block.in_auto_section ? { in_auto_section: false, pinned: false } : {}) })
        .eq("id", block.id);
      if (error) return { ok: false, error: `옮기지 못했어요: ${error.message}` };
    }
    const results = await Promise.all(ids.map((id, i) => service.from("moa_blocks").update({ position: (i + 1) * 10 }).eq("id", id)));
    const failed = results.find((r) => r.error);
    if (failed?.error) return { ok: false, error: `순서를 저장하지 못했어요: ${failed.error.message}` };
    refreshViews(block.page_id);
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

/** 판매 상태 지금 확인 (페이지의 상품 · 대체 상품 전부) */
export async function refreshPageProducts(input: { pageId: string }): Promise<ActionResult<{ checked: number; failed: number }>> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  try {
    const service = createServiceClient();
    const page = await ownPage(service, auth, input.pageId);
    const { data: blocks } = await service
      .from("moa_blocks")
      .select("shop_code, shop_product_id, alt_shop_code, alt_shop_product_id")
      .eq("page_id", page.id)
      .is("deleted_at", null)
      .or("shop_code.not.is.null,alt_shop_code.not.is.null");
    const refs: ProductRef[] = [];
    for (const b of blocks ?? []) {
      if (isShopCode(b.shop_code) && b.shop_product_id != null) refs.push({ shop: b.shop_code, id: b.shop_product_id });
      if (isShopCode(b.alt_shop_code) && b.alt_shop_product_id != null) refs.push({ shop: b.alt_shop_code, id: b.alt_shop_product_id });
    }
    const result = await refreshProductStatuses(service, refs, Date.now() + 40_000);
    refreshViews(page.id);
    return { ok: true, checked: result.checked, failed: result.failed };
  } catch (err) {
    return fail(err);
  }
}

/** 깨진 링크 지금 다시 확인 (이 페이지의 링크 · 배너 · SNS 버튼) */
export async function recheckPageLinks(input: { pageId: string }): Promise<ActionResult<{ checked: number; broken: number }>> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  try {
    const service = createServiceClient();
    const page = await ownPage(service, auth, input.pageId);
    const result = await checkLinksOfPage(service, page.id, Date.now() + 40_000);
    refreshViews(page.id);
    return { ok: true, ...result };
  } catch (err) {
    return fail(err);
  }
}

// ---------------------------------------------------------------------
// 콘텐츠 연동 (0065) — 콘텐츠 생성 마지막 단계에서 고른 상품을 계정 모아링크에 올린다
// ---------------------------------------------------------------------

const contentLinkSchema = z.object({
  contentId: uuid,
  /** 모아링크에 올릴 계정(마법사 1단계에서 고른 계정 중 스위치를 켠 것) */
  accountIds: z.array(uuid).min(1).max(20),
  products: z
    .array(
      z.object({
        shop: z.enum(SHOP_CODES as [ShopCode, ...ShopCode[]]),
        productId: z.number().int().positive(),
        intro: z.string().trim().max(300).default(""),
      }),
    )
    .min(1, "상품을 골라 주세요.")
    .max(10, "상품은 10개까지 고를 수 있어요."),
  reveal: z.enum(["POSTED", "NOW", "AT"]),
  revealAt: z.string().nullable().default(null),
});

export async function linkContentToMoa(
  input: z.input<typeof contentLinkSchema>,
): Promise<ActionResult<{ pages: number; applied: number }>> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  const parsed = contentLinkSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "입력을 확인해 주세요." };
  const { contentId, accountIds, products, reveal } = parsed.data;
  const revealAt = reveal === "AT" ? parsed.data.revealAt : null;
  if (reveal === "AT" && (!revealAt || Number.isNaN(Date.parse(revealAt)))) return { ok: false, error: "카드 공개 시각을 골라 주세요." };
  try {
    const service = createServiceClient();
    const { data: content } = await service.from("contents").select("id, organization_id").eq("id", contentId).maybeSingle();
    if (!content || content.organization_id !== auth.organizationId) return { ok: false, error: "콘텐츠를 찾을 수 없어요." };
    const { data: pages } = await service
      .from("moa_pages")
      .select("id, social_account_id")
      .eq("organization_id", auth.organizationId)
      .in("social_account_id", accountIds);
    if (!pages?.length) return { ok: false, error: "고른 계정에 모아링크 페이지가 없어요." };

    const rows: Database["public"]["Tables"]["moa_content_links"]["Insert"][] = [];
    for (const page of pages) {
      for (const [i, p] of products.entries()) {
        rows.push({
          organization_id: auth.organizationId,
          content_id: contentId,
          social_account_id: page.social_account_id!,
          page_id: page.id,
          shop_code: p.shop,
          shop_product_id: p.productId,
          intro: p.intro,
          sort: i,
          reveal,
          reveal_at: revealAt ? new Date(revealAt).toISOString() : null,
          status: "PENDING",
          created_by: auth.userId,
        });
      }
    }
    const { data: saved, error } = await service
      .from("moa_content_links")
      .upsert(rows, { onConflict: "content_id,page_id,shop_code,shop_product_id" })
      .select("*");
    if (error) return { ok: false, error: `모아링크 연결을 저장하지 못했어요: ${error.message}` };

    // 공개 대기 카드에도 이름 · 사진이 보이게 상품을 한 번 조회한다
    await checkProductSoon(service, products.map((p) => ({ shop: p.shop, id: p.productId })));

    let applied = 0;
    if (reveal === "NOW" && saved?.length) {
      const r = await applyLinks(service, saved);
      applied = r.applied;
      refreshViews(...r.pageIds);
    } else {
      // 게시되면 · 정한 시각 공개는 발행 워커(lib/post-publish.ts)와 3분 점검이 한다
      revalidatePath("/moa");
    }
    return { ok: true, pages: pages.length, applied };
  } catch (err) {
    return fail(err);
  }
}

/** 공개 대기 카드 하나를 공개하지 않기로 (게시 · 다른 카드는 그대로) */
export async function cancelContentLink(input: { linkId: string }): Promise<ActionResult> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  if (!uuid.safeParse(input.linkId).success) return { ok: false, error: "카드를 다시 골라 주세요." };
  try {
    const service = createServiceClient();
    const { data: link } = await service.from("moa_content_links").select("id, page_id, organization_id, status").eq("id", input.linkId).maybeSingle();
    if (!link || link.organization_id !== auth.organizationId) return { ok: false, error: "카드를 찾을 수 없어요." };
    if (link.status !== "PENDING") return { ok: false, error: "이미 공개됐거나 취소된 카드예요." };
    const { error } = await service
      .from("moa_content_links")
      .update({ status: "CANCELLED", last_error: "관리자가 공개하지 않기로 함" })
      .eq("id", link.id)
      .eq("status", "PENDING");
    if (error) return { ok: false, error: `바꾸지 못했어요: ${error.message}` };
    revalidatePath(`/moa/${link.page_id}`);
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

// ---------------------------------------------------------------------
// 되돌리기 (0064)
// ---------------------------------------------------------------------

/** 이력 한 건의 "바꾸기 직전" 상태로 페이지를 되돌린다. 되돌리기 자체도 이력에 남아 다시 되돌릴 수 있다. */
export async function restoreHistory(input: { historyId: number }): Promise<ActionResult> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  if (!Number.isSafeInteger(input.historyId) || input.historyId <= 0) return { ok: false, error: "이력을 다시 골라 주세요." };
  try {
    const service = createServiceClient();
    const { data: entry } = await service.from("moa_history").select("*").eq("id", input.historyId).maybeSingle();
    if (!entry || entry.organization_id !== auth.organizationId) return { ok: false, error: "이력을 찾을 수 없어요." };
    const page = await ownPage(service, auth, entry.page_id);
    const snap = entry.snapshot as unknown as Snapshot;
    if (!snap || typeof snap !== "object" || !Array.isArray(snap.blocks)) return { ok: false, error: "이 이력은 되돌릴 수 없는 형식이에요." };

    const when = new Date(entry.created_at).toLocaleString("ko-KR", {
      timeZone: "Asia/Seoul",
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
    await recordHistory(service, auth, [page.id], "RESTORE", `${when} “${entry.summary}” 직전 상태로 되돌림`);

    // 1) 페이지 — 프로필 · 디자인 · 설정 (주소 · 공개 상태는 그대로)
    const pagePatch: Record<string, unknown> = {};
    for (const k of PAGE_RESTORE_FIELDS) if (snap.page && k in snap.page) pagePatch[k] = snap.page[k];
    const pageUpdate = pagePatch as Database["public"]["Tables"]["moa_pages"]["Update"];
    if (Object.keys(pagePatch).length > 0) {
      const { error } = await service.from("moa_pages").update(pageUpdate).eq("id", page.id);
      if (error) return { ok: false, error: `되돌리지 못했어요: ${error.message}` };
    }

    // 2) 블록 — 그때 없던 블록은 지움 표시, 그때 있던 블록은 그때 값으로(지웠던 블록은 다시 살림)
    const keep = snap.blocks.filter((b) => b.page_id === page.id && b.organization_id === auth.organizationId);
    const keepIds = new Set(keep.map((b) => b.id));
    const { data: current } = await service.from("moa_blocks").select("id").eq("page_id", page.id).is("deleted_at", null);
    const drop = (current ?? []).map((b) => b.id).filter((id) => !keepIds.has(id));
    if (drop.length > 0) {
      const { error } = await service.from("moa_blocks").update({ deleted_at: new Date().toISOString() }).in("id", drop);
      if (error) return { ok: false, error: `되돌리지 못했어요: ${error.message}` };
    }
    if (keep.length > 0) {
      // 깨진 링크 점검 결과 · 수정 시각은 지금 값을 둔다
      const rows: BlockInsert[] = keep.map((b) => {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { link_status, link_error, link_checked_at, updated_at, ...rest } = b;
        // 그룹(0066) 전 이력에는 group_id가 없다 — 그때는 그룹 밖이었다
        return { ...rest, group_id: rest.group_id ?? null, deleted_at: null };
      });
      const { error } = await service.from("moa_blocks").upsert(rows, { onConflict: "id" });
      if (error) return { ok: false, error: `되돌리지 못했어요: ${error.message}` };
    }
    refreshViews(page.id);
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

// ---------------------------------------------------------------------
// 캠페인 링크 (0064) — 주소 끝 ?c=값 으로 어디서 온 방문인지 나눠 센다
// ---------------------------------------------------------------------

const campaignSchema = z.object({
  pageId: uuid,
  code: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9._-]{1,40}$/, "캠페인 값은 영어 · 숫자 · 점(.) · 밑줄(_) · 하이픈(-)으로 40자까지 쓸 수 있어요."),
  name: z.string().trim().max(60).default(""),
});

export async function createCampaign(input: z.input<typeof campaignSchema>): Promise<ActionResult<{ code: string }>> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  const parsed = campaignSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "입력을 확인해 주세요." };
  try {
    const service = createServiceClient();
    const page = await ownPage(service, auth, parsed.data.pageId);
    const { error } = await service.from("moa_campaigns").insert({
      page_id: page.id,
      organization_id: auth.organizationId,
      code: parsed.data.code,
      name: parsed.data.name,
      created_by: auth.userId,
    });
    if (error) {
      if (error.code === "23505") return { ok: false, error: "이 페이지에 이미 있는 캠페인 값이에요." };
      return { ok: false, error: `만들지 못했어요: ${error.message}` };
    }
    revalidatePath(`/moa/${page.id}`);
    return { ok: true, code: parsed.data.code };
  } catch (err) {
    return fail(err);
  }
}

/** 캠페인 지우기 — 목록에서만 빠지고, 이미 집계된 숫자와 이미 나간 주소는 그대로 동작한다 */
export async function deleteCampaign(input: { campaignId: string }): Promise<ActionResult> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  if (!uuid.safeParse(input.campaignId).success) return { ok: false, error: "캠페인을 다시 골라 주세요." };
  try {
    const service = createServiceClient();
    const { data: c } = await service.from("moa_campaigns").select("id, page_id, organization_id").eq("id", input.campaignId).maybeSingle();
    if (!c || c.organization_id !== auth.organizationId) return { ok: false, error: "캠페인을 찾을 수 없어요." };
    const { error } = await service.from("moa_campaigns").delete().eq("id", c.id);
    if (error) return { ok: false, error: `지우지 못했어요: ${error.message}` };
    revalidatePath(`/moa/${c.page_id}`);
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

/** 다른 페이지 디자인 복사 */
export async function copyTheme(input: { pageId: string; fromPageId: string }): Promise<ActionResult> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  try {
    const service = createServiceClient();
    const page = await ownPage(service, auth, input.pageId);
    const from = await ownPage(service, auth, input.fromPageId);
    await recordHistory(service, auth, [page.id], "THEME", `${from.title || from.slug} 디자인 가져옴`);
    const { error } = await service.from("moa_pages").update({ theme: from.theme }).eq("id", page.id);
    if (error) return { ok: false, error: `복사하지 못했어요: ${error.message}` };
    refreshViews(page.id);
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

// ---------------------------------------------------------------------
// 상품 찾기 — 이름 검색(수집한 상품) 또는 몰 상품 주소(광고 전용 상품 포함)
// ---------------------------------------------------------------------

export interface ProductHit {
  shop: ShopCode;
  shopName: string;
  productId: number;
  name: string;
  price: number | null;
  image: string | null;
  /** 판매 중 · 품절 등 (관리 화면 표시용) */
  statusLabel: string;
  onSale: boolean;
  /** 카테고리 키(자기 + 부모들, 2026-12-16) — 콘텐츠 생성에서 들어갈 그룹 미리 보기. 수집하지 않은 상품은 빈 배열 */
  categoryKeys: string[];
}

/** 검색 결과에 카테고리 키를 채운다 — 못 읽으면 빈 배열(미리 보기만 빠지고 공개는 공개할 때 다시 계산) */
async function withCategories(service: ReturnType<typeof createServiceClient>, hits: Omit<ProductHit, "categoryKeys">[]): Promise<ProductHit[]> {
  const keys = await productCategoryKeys(service, hits.map((h) => ({ shop: h.shop, id: h.productId }))).catch(() => new Map<string, string[]>());
  return hits.map((h) => ({ ...h, categoryKeys: keys.get(`${h.shop}:${h.productId}`) ?? [] }));
}

const STOCK_LABEL: Record<string, string> = {
  available: "판매 중",
  temporarily_out: "일시 품절",
  discontinued: "판매 중지",
  unavailable: "판매 안 함",
};

/** 콘텐츠 생성 "상품 · 댓글" 단계 — 새 탭에서 모아링크 페이지를 만든 뒤 "다시 확인"으로 목록만 다시 읽는다(마법사 상태는 그대로). */
export async function reloadMoaWizardPages(): Promise<ActionResult<{ pages: Record<string, MoaWizardPage> }>> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  try {
    return { ok: true, pages: await loadMoaWizardPages(await createClient()) };
  } catch (err) {
    return fail(err);
  }
}

/** 그룹 고치기 창의 "자동으로 넣을 카테고리" 고르기 칸 (2026-12-16) */
export async function listMoaCategoryOptions(): Promise<ActionResult<{ options: CategoryOption[] }>> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  try {
    return { ok: true, options: await loadCategoryOptions(createServiceClient()) };
  } catch (err) {
    return fail(err);
  }
}

export async function searchMoaProducts(input: { query: string }): Promise<ActionResult<{ hits: ProductHit[] }>> {
  const auth = await authorize();
  if ("error" in auth) return { ok: false, error: auth.error };
  const query = (input.query ?? "").trim().slice(0, 300);
  if (query.length < 1) return { ok: true, hits: [] };
  try {
    const byUrl = parseProductUrl(query);
    if (byUrl) {
      try {
        const p = await fetchLandingProduct(byUrl.shop, byUrl.productId);
        const onSale = p.landingStatus === "on_sale";
        return {
          ok: true,
          hits: await withCategories(createServiceClient(), [
            {
              shop: byUrl.shop,
              shopName: SHOPS[byUrl.shop].name,
              productId: byUrl.productId,
              name: p.name,
              price: p.price,
              image: p.representImageUrl,
              statusLabel: onSale ? (p.hiddenInList ? "판매 중 · 목록 비노출" : "판매 중") : landingLabel(p.landingStatus),
              onSale,
            },
          ]),
        };
      } catch (err) {
        if (err instanceof ShopApiError && (err.status === 400 || err.status === 404)) return { ok: false, error: "몰에 없는 상품 주소예요." };
        throw err;
      }
    }
    if (/^https?:\/\//i.test(query)) return { ok: false, error: "오늘과일 · 쿠마마켓 · 리유코스메틱 상품 주소(…/product/번호)만 넣을 수 있어요." };

    const service = createServiceClient();
    const words = query.split(/\s+/).filter(Boolean).slice(0, 4);
    // 목록 비노출(unavailable)도 찾는다(2026-12-03) — 인플루언서 이름이 붙은 광고 전용 상품은 목록에 안 보여 수집에선
    // unavailable이지만 링크로는 살 수 있다. "오성민" 13개 중 10개가 판매 중인데 1개만 떴다.
    let q = service
      .from("products")
      .select("shop_code, shop_product_id, name, price, represent_image_url, stock_status")
      .limit(30);
    for (const w of words) q = q.ilike("name", `%${w.replace(/[%_]/g, "")}%`);
    const { data, error } = await q.order("stock_status", { ascending: true }).order("name", { ascending: true });
    if (error) return { ok: false, error: `상품을 찾지 못했어요: ${error.message}` };
    const rows = (data ?? []).filter((p) => isShopCode(p.shop_code));

    // 목록 비노출 상품은 수집 값만으론 팔리는지 모른다 — 몰에서 지금 상태를 읽어(링크로 살 수 있는지) 표시하고,
    // 삭제 · 판매 기간이 끝난 상품은 뺀다. 못 읽으면 수집 값 그대로 둔다.
    const live = new Map<string, Awaited<ReturnType<typeof fetchLandingProduct>> | "gone">();
    const hidden = rows.filter((p) => p.stock_status === "unavailable");
    for (let i = 0; i < hidden.length; i += 6) {
      await Promise.all(
        hidden.slice(i, i + 6).map(async (p) => {
          const key = `${p.shop_code}:${p.shop_product_id}`;
          try {
            live.set(key, await fetchLandingProduct(p.shop_code as ShopCode, Number(p.shop_product_id)));
          } catch (err) {
            if (err instanceof ShopApiError && (err.status === 400 || err.status === 404)) live.set(key, "gone");
          }
        }),
      );
    }

    const hits: Omit<ProductHit, "categoryKeys">[] = [];
    for (const p of rows) {
      const base = {
        shop: p.shop_code as ShopCode,
        shopName: SHOPS[p.shop_code as ShopCode].name,
        productId: Number(p.shop_product_id),
        name: p.name,
        price: p.price,
        image: p.represent_image_url,
      };
      const l = live.get(`${p.shop_code}:${p.shop_product_id}`);
      if (l === "gone") continue;
      if (l) {
        if (l.landingStatus === "deleted" || l.landingStatus === "sale_ended") continue;
        const onSale = l.landingStatus === "on_sale";
        hits.push({
          ...base,
          price: l.price ?? base.price,
          image: l.representImageUrl ?? base.image,
          statusLabel: onSale ? "판매 중 · 목록 비노출" : landingLabel(l.landingStatus),
          onSale,
        });
        continue;
      }
      hits.push({ ...base, statusLabel: STOCK_LABEL[p.stock_status] ?? p.stock_status, onSale: p.stock_status === "available" });
    }
    // 판매 중을 먼저
    hits.sort((a, b) => Number(b.onSale) - Number(a.onSale));
    return { ok: true, hits: await withCategories(service, hits) };
  } catch (err) {
    return fail(err);
  }
}

function landingLabel(s: string): string {
  return (
    { sold_out: "품절", suspended: "판매 중지", deleted: "삭제됨", not_open: "오픈 전", sale_ended: "판매 기간 끝", restricted: "등급 · 선물 전용", unknown: "확인 필요" } as Record<string, string>
  )[s] ?? s;
}
