// 게시물 댓글 · DM 자동화 — 발송 엔진. service_role 클라이언트 전용(웹훅 · cron · 서버 액션 · 발행 워커).
// server-only는 쓰지 않는다 — 발행 워커(tsx + plain Node)에서도 import한다.
//
// 한 댓글의 흐름:
//   handleIncomingComment  조건 확인(키워드 · 제외 · 같은 사람) → 기록(post_automation_events) 만들기
//   processEvent           보내기 직전 다시 확인(켜짐 · 기간 · 7일 · 품절 · 상한) → DM → 성공하면 답글
// DM 결과를 모르면(네트워크 · 인스타 서버 오류) UNKNOWN으로 두고 다시 보내지 않는다 — 사람이 확인.
import { randomBytes } from "node:crypto";
import { decryptToken, encryptToken } from "@/lib/crypto";
import {
  InstagramApiError,
  getInstagramMe,
  getInstagramMedia,
  listAllComments,
  replyToComment,
} from "@/lib/platforms/instagram-comments";
import {
  looksLikeFormatRejected,
  postMediaComment,
  sendDirectMessage,
  sendPrivateReply,
  type OutgoingMessage,
  type SendOutcome,
} from "@/lib/platforms/instagram-messages";
import {
  YouTubeApiError,
  listVideoComments,
  postVideoComment,
  replyToVideoComment,
} from "@/lib/platforms/youtube-comments";
import { youtube } from "@/lib/platforms/youtube";
import { tiktok } from "@/lib/platforms/tiktok";
import {
  TikTokBusinessError,
  createVideoComment as createTikTokComment,
  listVideoComments as listTikTokComments,
  replyToVideoComment as replyToTikTokComment,
} from "@/lib/platforms/tiktok-business";
import { productNumberForAccount } from "@/lib/moa/numbers";
import { isSoldOutNow, newStockChecker, type StockChecker } from "./stock-check";
import { RateLimitedError, TokenExpiredError } from "@/lib/platforms/types";
import type { createServiceClient } from "@/lib/supabase/service";
import type { Database, Json } from "@/types/database";
import {
  PRIVATE_REPLY_WINDOW_DAYS,
  configSchema,
  effectiveReplyWhen,
  MOA_NO_TOKEN,
  renderText,
  shopHomeUrl,
  usesMoaNo,
  withUtm,
  type AutomationConfig,
  type AutomationPlatform,
  type RenderContext,
} from "./config";
import { matchComment } from "./match";

type Service = ReturnType<typeof createServiceClient>;
export type AutomationRow = Database["public"]["Tables"]["post_automations"]["Row"];
export type EventRow = Database["public"]["Tables"]["post_automation_events"]["Row"];

// 계정별 발송 상한 기본값 — 처음엔 낮게, 시범 운영 결과로 올린다(사용자 결정, 2026-11-27).
// 시리즈 댓글 답글과 합쳐서 센다(DM · 답글 각각 한 건).
export const DEFAULT_LIMITS = { hourly: 40, daily: 200 };
// 유튜브는 답글 · 첫 댓글 하나가 50 units — 일일 할당량(10,000, 업로드 1회 1,600)을 프로젝트 전체가 같이 쓰므로 낮게.
export const YOUTUBE_DEFAULT_LIMITS = { hourly: 10, daily: 40 };
// 틱톡은 같은 답글이 몰리면 스팸으로 보일 수 있어 인스타보다 낮게(시범 결과로 조정).
export const TIKTOK_DEFAULT_LIMITS = { hourly: 20, daily: 100 };
// 두 단계: 빠른 답장 payload 앞머리. 뒤에 기록 id가 붙는다.
export const QUICK_PAYLOAD_PREFIX = "MCBPA:";
const MAX_ATTEMPTS = 3;
const DAY_MS = 24 * 60 * 60_000;

export class PostAutomationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PostAutomationError";
  }
}

export function parseConfig(json: Json | unknown): AutomationConfig {
  return configSchema.parse(json);
}

export function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL || "https://mcb.cuma.co.kr").replace(/\/$/, "");
}

const nowIso = () => new Date().toISOString();
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

// ─────────────────────────────────────────────────────────────────────────────
// 계정 · 상품

export interface AccountAuth {
  id: string;
  organizationId: string;
  platform: AutomationPlatform;
  platformAccountId: string;
  username: string | null;
  token: string;
  // 내 댓글을 가려낼 ID들 (/me의 id와 user_id가 다를 수 있다 — instagram-comments.ts 실측 메모)
  ownIds: Set<string>;
}

// 인스타 토큰은 60일짜리라 그대로 두고, 유튜브 토큰(1시간)은 만료 5분 전까지만 쓴다.
const accountCache = new Map<string, { p: Promise<AccountAuth>; until: number }>();
const TOKEN_BUFFER_MS = 5 * 60_000;

export function loadAccount(service: Service, socialAccountId: string): Promise<AccountAuth> {
  const hit = accountCache.get(socialAccountId);
  if (hit && hit.until > Date.now()) return hit.p;
  const entry = { p: null as unknown as Promise<AccountAuth>, until: Number.MAX_SAFE_INTEGER };
  entry.p = (async () => {
    const { data: a } = await service
      .from("social_accounts")
      .select("id, organization_id, platform, platform_account_id, display_name, is_active, disconnected_at, access_token_encrypted, refresh_token_encrypted, token_expires_at")
      .eq("id", socialAccountId)
      .maybeSingle();
    if (!a) throw new PostAutomationError("계정을 찾을 수 없어요.");
    if (a.disconnected_at) throw new PostAutomationError("연결이 해제된 계정이에요. 계정 연동에서 다시 연결해 주세요.");
    if (!a.is_active || !a.access_token_encrypted) throw new PostAutomationError("계정 토큰이 만료됐어요. 계정 연동에서 다시 연결해 주세요.");
    const base = {
      id: a.id,
      organizationId: a.organization_id,
      platformAccountId: a.platform_account_id,
      username: a.display_name?.replace(/^@/, "") ?? null,
    };

    if (a.platform === "YOUTUBE" || a.platform === "TIKTOK") {
      const label = a.platform === "YOUTUBE" ? "유튜브" : "틱톡";
      let token = decryptToken(a.access_token_encrypted);
      let expiresAt = a.token_expires_at ? new Date(a.token_expires_at).getTime() : null;
      if (expiresAt !== null && expiresAt - Date.now() < TOKEN_BUFFER_MS) {
        if (!a.refresh_token_encrypted) throw new PostAutomationError(`${label} 토큰이 만료됐어요. 계정 연동에서 다시 연결해 주세요.`);
        // 발행 워커(ensureFreshToken)와 같은 방식 — 새 토큰을 암호화해 저장한다
        const adapter = a.platform === "YOUTUBE" ? youtube : tiktok;
        const r = await adapter.refreshToken(decryptToken(a.refresh_token_encrypted));
        token = r.accessToken;
        expiresAt = r.expiresAt ? r.expiresAt.getTime() : null;
        await service
          .from("social_accounts")
          .update({
            access_token_encrypted: encryptToken(r.accessToken),
            ...(r.refreshToken ? { refresh_token_encrypted: encryptToken(r.refreshToken) } : {}),
            token_expires_at: r.expiresAt ? r.expiresAt.toISOString() : null,
            updated_at: new Date().toISOString(),
          })
          .eq("id", a.id);
      }
      entry.until = expiresAt !== null ? expiresAt - TOKEN_BUFFER_MS : Date.now() + 30 * 60_000;
      return { ...base, platform: a.platform, token, ownIds: new Set<string>([a.platform_account_id]) } satisfies AccountAuth;
    }

    if (a.platform !== "INSTAGRAM") throw new PostAutomationError("인스타그램 · 유튜브 · 틱톡 계정만 보낼 수 있어요.");
    const token = decryptToken(a.access_token_encrypted);
    const ownIds = new Set<string>([a.platform_account_id]);
    try {
      const me = await getInstagramMe(token);
      ownIds.add(me.id);
      if (me.userId) ownIds.add(me.userId);
    } catch {
      // /me 실패해도 platform_account_id · 이름으로 가린다
    }
    return { ...base, platform: "INSTAGRAM", token, ownIds } satisfies AccountAuth;
  })();
  entry.p.catch(() => accountCache.delete(socialAccountId));
  accountCache.set(socialAccountId, entry);
  return entry.p;
}

export interface ProductInfo {
  id: string;
  name: string;
  url: string;
  soldOut: boolean;
  /** 몰 · 몰 상품 번호 — 모아링크 카드와 같은 상품인지 맞춰 본다(0069) */
  shopCode?: string;
  shopProductId?: number;
}

export async function loadProduct(service: Service, productId: string | null): Promise<ProductInfo | null> {
  if (!productId) return null;
  const { data } = await service.from("products").select("id, name, url, stock_status, shop_code, shop_product_id").eq("id", productId).maybeSingle();
  if (!data) return null;
  return {
    id: data.id,
    name: data.name,
    url: data.url,
    soldOut: data.stock_status !== "available",
    shopCode: data.shop_code,
    shopProductId: data.shop_product_id,
  };
}

/**
 * 모아링크 상품 번호 (0069) — 자동화 상품이 그 계정 공개 모아링크에서 번호로 찾히는 카드일 때만 번호를 준다.
 * 판정은 공개 페이지 번호 검색과 같은 함수(numberedCards)라 댓글의 "#N"과 페이지가 어긋나지 않는다.
 * 조회가 실패하면 번호 없이(지금 문구 그대로) 단다.
 */
async function moaNumberFor(service: Service, socialAccountId: string, product: ProductInfo | null): Promise<number | null> {
  if (!product?.shopCode || product.shopProductId == null) return null;
  try {
    return await productNumberForAccount(service, socialAccountId, product.shopCode, product.shopProductId);
  } catch (e) {
    console.error("[post-automations] 모아링크 번호 조회 실패:", errMsg(e));
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 버튼 링크 — MCB 주소(/r/<code>)를 거쳐 클릭을 센다. 설정을 저장할 때마다 대상 주소를 맞춘다.

function newCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const bytes = randomBytes(10);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

export function buttonTargetUrl(
  b: AutomationConfig["dm"]["buttons"][number],
  product: ProductInfo | null,
  platform: AutomationPlatform,
  campaign: string,
): string | null {
  if (b.link === "custom") return b.url.trim() || null;
  const base = b.link === "product" ? product?.url : shopHomeUrl(product?.url);
  return base ? withUtm(base, platform, "dm", campaign) : null;
}

export async function syncButtonLinks(service: Service, automation: AutomationRow, cfg: AutomationConfig, product: ProductInfo | null) {
  const campaign = `mcb_${automation.id.slice(0, 8)}`;
  const { data: existing } = await service
    .from("post_automation_links")
    .select("code, button_index")
    .eq("automation_id", automation.id);
  const codeByIndex = new Map((existing ?? []).map((l) => [l.button_index, l.code]));
  const rows = cfg.dm.buttons
    .map((b, i) => {
      const target = buttonTargetUrl(b, product, automation.platform as AutomationPlatform, campaign);
      if (!target) return null;
      return {
        code: codeByIndex.get(i) ?? newCode(),
        automation_id: automation.id,
        organization_id: automation.organization_id,
        button_index: i,
        label: b.label.trim(),
        target_url: target,
      };
    })
    .filter((r): r is NonNullable<typeof r> => r !== null);
  if (rows.length) {
    const { error } = await service.from("post_automation_links").upsert(rows, { onConflict: "automation_id,button_index" });
    if (error) throw new Error(`버튼 링크 저장 실패: ${error.message}`);
  }
}

async function buttonUrls(service: Service, automationId: string): Promise<Map<number, string>> {
  const { data } = await service.from("post_automation_links").select("code, button_index").eq("automation_id", automationId);
  return new Map((data ?? []).map((l) => [l.button_index, `${siteUrl()}/r/${l.code}`]));
}

// ─────────────────────────────────────────────────────────────────────────────
// 발송 상한 — 최근 1시간 · 24시간에 이 계정이 보낸 DM · 답글(시리즈 답글 포함)

export async function loadLimits(service: Service, socialAccountId: string, platform: AutomationPlatform = "INSTAGRAM") {
  const { data } = await service
    .from("comment_dm_settings")
    .select("hourly_limit, daily_limit")
    .eq("social_account_id", socialAccountId)
    .maybeSingle();
  const d = platform === "YOUTUBE" ? YOUTUBE_DEFAULT_LIMITS : platform === "TIKTOK" ? TIKTOK_DEFAULT_LIMITS : DEFAULT_LIMITS;
  return { hourly: data?.hourly_limit ?? d.hourly, daily: data?.daily_limit ?? d.daily };
}

async function countSent(service: Service, socialAccountId: string, sinceIso: string): Promise<number> {
  const [dm, reply] = await Promise.all([
    service.from("post_automation_events").select("id", { count: "exact", head: true })
      .eq("social_account_id", socialAccountId).gte("dm_sent_at", sinceIso),
    service.from("post_automation_events").select("id", { count: "exact", head: true })
      .eq("social_account_id", socialAccountId).gte("reply_sent_at", sinceIso),
  ]);
  let series = 0;
  const { data: tasks } = await service.from("episode_alert_tasks").select("id").eq("social_account_id", socialAccountId)
    .gte("updated_at", new Date(Date.now() - 8 * DAY_MS).toISOString());
  const taskIds = (tasks ?? []).map((t) => t.id);
  if (taskIds.length) {
    const { count } = await service.from("episode_alert_replies").select("id", { count: "exact", head: true })
      .in("task_id", taskIds).eq("status", "SENT").gte("sent_at", sinceIso);
    series = count ?? 0;
  }
  return (dm.count ?? 0) + (reply.count ?? 0) + series;
}

/** 지금 보내도 되는지. 넘었으면 다시 시도할 시각을 돌려준다. */
export async function checkSendBudget(
  service: Service,
  socialAccountId: string,
  platform: AutomationPlatform = "INSTAGRAM",
): Promise<{ ok: true } | { ok: false; retryAt: string }> {
  const limits = await loadLimits(service, socialAccountId, platform);
  const hourAgo = new Date(Date.now() - 60 * 60_000).toISOString();
  const dayAgo = new Date(Date.now() - DAY_MS).toISOString();
  const [hour, day] = await Promise.all([countSent(service, socialAccountId, hourAgo), countSent(service, socialAccountId, dayAgo)]);
  if (day >= limits.daily) return { ok: false, retryAt: new Date(Date.now() + 60 * 60_000).toISOString() };
  if (hour >= limits.hourly) return { ok: false, retryAt: new Date(Date.now() + 10 * 60_000).toISOString() };
  return { ok: true };
}

// ─────────────────────────────────────────────────────────────────────────────
// 들어온 댓글 처리

export interface IncomingComment {
  id: string;
  text: string;
  fromId: string | null;
  username: string | null;
  timestamp: string | null;
  parentId: string | null;
  /** 플랫폼이 "우리 계정 댓글"이라고 알려 준 경우 (틱톡 owner) */
  own?: boolean;
}

export type CommentSource = "WEBHOOK" | "POLL" | "BACKFILL";

const isActiveNow = (a: AutomationRow) =>
  !a.deleted_at && a.status === "ACTIVE" && (!a.ends_at || new Date(a.ends_at).getTime() > Date.now());

/**
 * 댓글 하나를 받아 기록을 만든다. 반응할 대상이면 PENDING으로 만들고 id를 돌려준다(보내기는 processEvent).
 * 이미 기록된 댓글(웹훅 중복 · 확인 겹침)이면 null.
 */
export async function handleIncomingComment(
  service: Service,
  automation: AutomationRow,
  comment: IncomingComment,
  source: CommentSource,
): Promise<string | null> {
  // 답글(대댓글)에는 반응하지 않는다 — 우리 자동 답글이 다시 들어와 이어지는 것도 여기서 끊긴다.
  if (comment.parentId) return null;
  if (!isActiveNow(automation)) return null;
  const cfg = parseConfig(automation.config);
  const account = await loadAccount(service, automation.social_account_id);

  const commentedAt = comment.timestamp ? new Date(comment.timestamp) : new Date();
  // 켜기 전에 달린 댓글은 "이미 달린 댓글에도 보내기"일 때만(7일 안)
  const startedAt = automation.starts_at ? new Date(automation.starts_at).getTime() : 0;
  if (commentedAt.getTime() < startedAt) {
    if (!cfg.period.backfill) return null;
    if (Date.now() - commentedAt.getTime() > PRIVATE_REPLY_WINDOW_DAYS * DAY_MS) return null;
  }

  const base = {
    automation_id: automation.id,
    organization_id: automation.organization_id,
    social_account_id: automation.social_account_id,
    comment_id: comment.id,
    commenter_id: comment.fromId,
    commenter_username: comment.username,
    comment_text: comment.text.slice(0, 2000),
    commented_at: commentedAt.toISOString(),
    source,
  };

  const own =
    comment.own === true ||
    (comment.fromId && account.ownIds.has(comment.fromId)) ||
    (!!comment.username && !!account.username && comment.username.replace(/^@/, "") === account.username);
  if (own) {
    await service.from("post_automation_events").upsert({ ...base, skip_reason: "OWN" }, { onConflict: "automation_id,comment_id", ignoreDuplicates: true });
    return null;
  }

  const m = matchComment(cfg, comment.text);
  if (!m.matched) {
    // 제외 단어로 빠진 것만 남긴다 (키워드가 없는 일반 댓글까지 남기면 기록이 너무 많아진다)
    if (m.reason === "EXCLUDED") {
      await service.from("post_automation_events").upsert({ ...base, skip_reason: "EXCLUDED" }, { onConflict: "automation_id,comment_id", ignoreDuplicates: true });
    }
    return null;
  }

  const dmOn = cfg.dm.on && automation.platform === "INSTAGRAM";
  const replyNow = cfg.reply.on && effectiveReplyWhen(cfg) === "all";
  const row = {
    ...base,
    matched_keyword: m.keyword,
    dm_status: dmOn ? "PENDING" : "NONE",
    reply_status: replyNow ? "PENDING" : "NONE",
    next_attempt_at: nowIso(),
  };

  const { data, error } = await service
    .from("post_automation_events")
    .upsert(row, { onConflict: "automation_id,comment_id", ignoreDuplicates: true })
    .select("id");
  if (error) {
    // 23505 = 같은 게시물에서 이 사람에게 이미 DM을 보냈거나 보내는 중 (one_dm_per_person)
    if (error.code === "23505") {
      await service.from("post_automation_events").upsert(
        { ...base, matched_keyword: m.keyword, dm_status: "SKIPPED", skip_reason: "ALREADY_SENT" },
        { onConflict: "automation_id,comment_id", ignoreDuplicates: true },
      );
      return null;
    }
    throw new Error(`댓글 기록 실패: ${error.message}`);
  }
  return data?.[0]?.id ?? null;
}

// ─────────────────────────────────────────────────────────────────────────────
// 보내기

function buildDm(
  cfg: AutomationConfig,
  ctx: RenderContext,
  urls: Map<number, string>,
  eventId: string,
  soldOut: boolean,
): { format: "button" | "twostep" | "text" | "soldout"; message: OutgoingMessage; fallback: OutgoingMessage } {
  const r = (t: string) => renderText(cfg, t, ctx);
  const buttons = cfg.dm.buttons
    .map((b, i) => ({ title: b.label.trim(), url: urls.get(i) ?? "" }))
    .filter((b) => b.title && b.url);
  // 버튼이 거절됐을 때 같은 내용을 글자 + 링크로
  const asText = (head: string) => ({
    kind: "text" as const,
    text: [r(head), ...buttons.map((b) => `${b.title}: ${b.url}`)].join("\n").slice(0, 900),
  });

  if (soldOut && cfg.dm.soldout.trim()) {
    const t = { kind: "text" as const, text: r(cfg.dm.soldout) };
    return { format: "soldout", message: t, fallback: t };
  }
  if (cfg.dm.format === "text") {
    const t = { kind: "text" as const, text: r(cfg.dm.text) };
    return { format: "text", message: t, fallback: t };
  }
  if (cfg.dm.format === "button") {
    return { format: "button", message: { kind: "button", text: r(cfg.dm.btnText), buttons }, fallback: asText(cfg.dm.btnText) };
  }
  return {
    format: "twostep",
    message: { kind: "quick", text: r(cfg.dm.step1), quickReplies: [{ title: cfg.dm.quick.trim().slice(0, 20), payload: `${QUICK_PAYLOAD_PREFIX}${eventId}` }] },
    fallback: asText(cfg.dm.btnText),
  };
}

function pickReplyText(cfg: AutomationConfig, seed: string): string | null {
  const texts = cfg.reply.texts.map((t) => t.trim()).filter(Boolean);
  if (!texts.length) return null;
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return texts[h % texts.length];
}

async function releaseWithRetry(service: Service, ev: EventRow, patch: Partial<EventRow>, retryAt: string) {
  await service.from("post_automation_events").update({ ...patch, next_attempt_at: retryAt, locked_at: null }).eq("id", ev.id);
}

/** 기록 하나를 보낸다. 웹훅(after) · cron · 사람의 "다시 보내기"가 부른다. */
export async function processEvent(
  service: Service,
  eventId: string,
  /** stock: 한 실행(cron 회차) 안에서 몰 상태를 같이 기억 — 몰이 실패하면 그 실행에선 다시 묻지 않는다 */
  opts: { force?: boolean; stock?: StockChecker } = {},
): Promise<string> {
  const { data: ev } = await service.from("post_automation_events").select("*").eq("id", eventId).maybeSingle();
  if (!ev) return "기록 없음";
  const { data: automation } = await service.from("post_automations").select("*").eq("id", ev.automation_id).maybeSingle();
  if (!automation) return "설정 없음";

  // 보내기 직전 다시 확인 — 사람이 끈(멈춤) 설정은 미뤄 두고(다시 켜면 7일 안이면 이어서 보낸다),
  // 끝난 · 지운 설정은 남은 것을 건너뜀으로
  const endedOrDeleted =
    !!automation.deleted_at || automation.status === "ENDED" || (!!automation.ends_at && new Date(automation.ends_at).getTime() <= Date.now());
  if (!endedOrDeleted && automation.status !== "ACTIVE") {
    await releaseWithRetry(service, ev, {}, new Date(Date.now() + 30 * 60_000).toISOString());
    return "멈춘 설정 — 미룸";
  }
  if (!isActiveNow(automation)) {
    await service.from("post_automation_events").update({
      dm_status: ev.dm_status === "PENDING" ? "SKIPPED" : ev.dm_status,
      reply_status: ev.reply_status === "PENDING" ? "SKIPPED" : ev.reply_status,
      skip_reason: ev.skip_reason ?? "PAUSED",
      locked_at: null,
    }).eq("id", ev.id);
    return "꺼진 설정";
  }

  const cfg = parseConfig(automation.config);
  let account: AccountAuth;
  try {
    account = await loadAccount(service, automation.social_account_id);
  } catch (e) {
    await service.from("post_automations").update({ status: "PAUSED", paused_reason: "ACCOUNT" }).eq("id", automation.id);
    await releaseWithRetry(service, ev, {}, new Date(Date.now() + 30 * 60_000).toISOString());
    return `계정 오류: ${errMsg(e)}`;
  }

  const budget = await checkSendBudget(service, automation.social_account_id, automation.platform as AutomationPlatform);
  if (!budget.ok) {
    await releaseWithRetry(service, ev, {}, budget.retryAt);
    return "상한 초과 — 미룸";
  }

  const product = await loadProduct(service, automation.product_id);
  const notes: string[] = [];
  const dmDue = ev.dm_status === "PENDING" || (opts.force && ev.dm_status === "UNKNOWN");
  // DM을 보낼 차례면 저장된 판매 상태 대신 몰에 지금 상태를 묻는다(10분 안에 확인했으면 그 결과, 실패하면 저장된 상태) — 2026-12-03
  if (product && dmDue) product.soldOut = await isSoldOutNow(service, opts.stock ?? newStockChecker(), product);
  // 모아링크 상품 번호 — 문구에 {번호안내}를 넣었을 때만 찾는다
  const moaNo = usesMoaNo(cfg) ? await moaNumberFor(service, automation.social_account_id, product) : null;

  // ── DM ──
  let dmJustSent = false;
  if (dmDue) {
    const expired = ev.commented_at && Date.now() - new Date(ev.commented_at).getTime() > PRIVATE_REPLY_WINDOW_DAYS * DAY_MS;
    if (expired) {
      await service.from("post_automation_events").update({ dm_status: "SKIPPED", skip_reason: "EXPIRED", reply_status: ev.reply_status === "PENDING" ? "SKIPPED" : ev.reply_status, locked_at: null }).eq("id", ev.id);
      return "7일 지남";
    }
    if (product?.soldOut && !cfg.dm.soldout.trim()) {
      await service.from("post_automations").update({ status: "PAUSED", paused_reason: "SOLDOUT" }).eq("id", automation.id);
      await releaseWithRetry(service, ev, {}, new Date(Date.now() + 30 * 60_000).toISOString());
      return "품절 — 멈춤";
    }
    // 보내는 중으로 바꾼다 (다른 실행이 먼저 잡았으면 끝)
    const claim = await service.from("post_automation_events")
      .update({ dm_status: "SENDING", attempts: ev.attempts + 1 })
      .eq("id", ev.id).in("dm_status", opts.force ? ["UNKNOWN", "PENDING"] : ["PENDING"]).select("id");
    if (!claim.data?.length) return "이미 처리 중";

    const urls = await buttonUrls(service, automation.id);
    const ctx = {
      productName: product?.name ?? null,
      productUrl: product ? withUtm(product.url, "INSTAGRAM", "dm", `mcb_${automation.id.slice(0, 8)}`) : null,
      username: ev.commenter_username,
      moaNo,
      platform: "INSTAGRAM" as const,
    };
    const built = buildDm(cfg, ctx, urls, ev.id, !!product?.soldOut);
    let out: SendOutcome = await sendPrivateReply(account.platformAccountId, account.token, ev.comment_id, built.message);
    let format: string = built.format;
    let fallback = false;
    if (!out.ok && !out.unknown && built.message.kind !== "text" && looksLikeFormatRejected(out.apiError)) {
      notes.push(`버튼 형태 거절(${out.error}) → 글자로 다시`);
      out = await sendPrivateReply(account.platformAccountId, account.token, ev.comment_id, built.fallback);
      format = "text";
      fallback = true;
    }

    if (out.ok) {
      dmJustSent = true;
      await service.from("post_automation_events").update({
        dm_status: "SENT",
        dm_format: format,
        dm_fallback: fallback,
        dm_message_id: out.messageId,
        dm_sent_at: nowIso(),
        dm_error: fallback ? notes.join(" · ") : null,
        step2_status: format === "twostep" ? "WAITING" : "NONE",
        // DM이 간 뒤에 답글을 단다. 앞서 DM 실패 · 결과 모름으로 달지 않은 답글(SKIPPED · NONE)도 이때 다시 — 이미 단 답글은 또 달지 않는다
        reply_status: cfg.reply.on && (ev.reply_status === "NONE" || ev.reply_status === "SKIPPED") ? "PENDING" : ev.reply_status,
        locked_at: null,
      }).eq("id", ev.id);
    } else if (out.unknown) {
      await service.from("post_automation_events").update({
        dm_status: "UNKNOWN", dm_format: format, dm_error: `인스타에서 응답이 끊겨 DM이 갔는지 확인되지 않았어요. (${out.error})`, reply_status: ev.reply_status === "PENDING" ? "NONE" : ev.reply_status, locked_at: null,
      }).eq("id", ev.id);
      return "DM 결과 모름";
    } else {
      const e = out.apiError;
      if (e.kind === "RATE_LIMIT" || e.kind === "BLOCKED") {
        const retry = ev.attempts + 1 < MAX_ATTEMPTS;
        await service.from("post_automation_events").update({
          dm_status: retry ? "PENDING" : "FAILED",
          dm_error: e.kind === "BLOCKED" ? "인스타가 활동을 잠시 제한했어요." : "인스타 호출 한도에 걸렸어요.",
          reply_status: !retry && ev.reply_status === "PENDING" ? "SKIPPED" : ev.reply_status,
          next_attempt_at: new Date(Date.now() + (e.kind === "BLOCKED" ? 6 * 60 : 15) * 60_000).toISOString(),
          locked_at: null,
        }).eq("id", ev.id);
        return "한도 — 미룸";
      }
      if (e.kind === "TOKEN") {
        // 연결이 끊겼다 — 설정을 멈추고 이 댓글은 보낼 차례로 남긴다. 다시 연결해 켜면(7일 안이면) 이어서 보낸다.
        await service.from("post_automations").update({ status: "PAUSED", paused_reason: "ACCOUNT" }).eq("id", automation.id);
        await releaseWithRetry(service, ev, { dm_status: "PENDING", dm_error: dmErrorText(e) }, new Date(Date.now() + 30 * 60_000).toISOString());
        return "계정 연결 끊김 — 멈춤";
      }
      await service.from("post_automation_events").update({
        dm_status: "FAILED", dm_format: format, dm_error: dmErrorText(e), reply_status: ev.reply_status === "PENDING" ? "SKIPPED" : ev.reply_status, locked_at: null,
      }).eq("id", ev.id);
      return `DM 실패: ${e.message}`;
    }
  }

  // ── 답글 ──
  const { data: fresh } = await service.from("post_automation_events").select("dm_status, reply_status, attempts").eq("id", ev.id).maybeSingle();
  // DM도 보내는 댓글이면 DM이 간 것을 확인한 뒤에만 답글을 단다 — DM이 실패했는데 "보내 드렸어요" 답글이 달리지 않게(2026-12-11).
  // 답글 대상이 "반응한 댓글 모두에"여도 같다. DM을 보내지 않는 설정(NONE — DM 꺼짐 · 유튜브 · 틱톡)은 해당 없다.
  if (fresh?.reply_status === "PENDING" && fresh.dm_status !== "NONE" && fresh.dm_status !== "SENT") {
    // 다른 실행이 DM을 보내는 중 — 그 결과에 맡긴다
    if (fresh.dm_status === "PENDING" || fresh.dm_status === "SENDING") {
      await releaseWithRetry(service, ev, {}, new Date(Date.now() + 60_000).toISOString());
      return "DM 보내는 중 — 답글 미룸";
    }
    // 결과 모름(UNKNOWN)은 보류(NONE, 사람이 확인하면 단다), 실패 · 건너뜀은 달지 않는다
    await service.from("post_automation_events")
      .update({ reply_status: fresh.dm_status === "UNKNOWN" ? "NONE" : "SKIPPED", locked_at: null })
      .eq("id", ev.id).eq("reply_status", "PENDING");
    return "DM을 보내지 못해 답글을 달지 않음";
  }
  if (fresh?.reply_status === "PENDING") {
    const claim = await service.from("post_automation_events").update({ reply_status: "SENDING" }).eq("id", ev.id).eq("reply_status", "PENDING").select("id");
    if (claim.data?.length) {
      const text = pickReplyText(cfg, ev.comment_id);
      if (!text) {
        await service.from("post_automation_events").update({ reply_status: "SKIPPED", locked_at: null }).eq("id", ev.id);
      } else {
        const rendered = renderText(cfg, text, {
          productName: product?.name ?? null,
          username: ev.commenter_username,
          moaNo,
          platform: account.platform as AutomationPlatform,
        });
        try {
          const res =
            account.platform === "YOUTUBE"
              ? await replyToVideoComment(account.token, ev.comment_id, rendered)
              : account.platform === "TIKTOK"
                ? await replyToTikTokComment(account.token, account.platformAccountId, automation.platform_post_id ?? "", ev.comment_id, rendered)
                : await replyToComment(ev.comment_id, rendered, account.token);
          await service.from("post_automation_events").update({
            reply_status: "SENT", reply_id: res.id, reply_text: rendered, reply_sent_at: nowIso(), reply_error: null, locked_at: null,
          }).eq("id", ev.id);
        } catch (e) {
          const api = e instanceof InstagramApiError || e instanceof YouTubeApiError ? e : tiktokKind(e) ? { kind: tiktokKind(e)! } : null;
          const retry = api && (api.kind === "RATE_LIMIT" || api.kind === "BLOCKED") && (fresh.attempts ?? 0) < MAX_ATTEMPTS;
          // 유튜브 할당량 초과는 자정(태평양 시간)에 풀린다 — 1시간 뒤 다시
          const retryMs = e instanceof YouTubeApiError ? 60 * 60_000 : 15 * 60_000;
          if (api && (api.kind === "TOKEN" || api.kind === "PERMISSION")) {
            // 연결 · 권한 문제 — 설정을 멈추고 이 답글은 달 차례로 남긴다(다시 연결해 켜면 이어서 단다)
            await service.from("post_automations").update({ status: "PAUSED", paused_reason: "ACCOUNT" }).eq("id", automation.id);
            await releaseWithRetry(service, ev, { reply_status: "PENDING", reply_error: replyErrorText(e) }, new Date(Date.now() + 30 * 60_000).toISOString());
            return "계정 연결 끊김 — 멈춤";
          }
          await service.from("post_automation_events").update({
            reply_status: retry ? "PENDING" : api?.kind === "NOT_FOUND" ? "SKIPPED" : "FAILED",
            reply_error: api?.kind === "NOT_FOUND" ? "댓글이 지워져 답글을 달지 못했어요." : replyErrorText(e),
            next_attempt_at: retry ? new Date(Date.now() + retryMs).toISOString() : null,
            locked_at: null,
          }).eq("id", ev.id);
        }
      }
    }
  } else {
    await service.from("post_automation_events").update({ locked_at: null }).eq("id", ev.id);
  }
  return dmJustSent ? "보냄" : "답글 처리";
}

// 틱톡 오류를 인스타 · 유튜브와 같은 갈래로 — 40130 = 권한 없음(다시 연결)
function tiktokKind(e: unknown): "TOKEN" | "PERMISSION" | "RATE_LIMIT" | "OTHER" | null {
  if (e instanceof TokenExpiredError) return "TOKEN";
  if (e instanceof RateLimitedError) return "RATE_LIMIT";
  if (e instanceof TikTokBusinessError) return e.code === 40130 ? "PERMISSION" : "OTHER";
  return null;
}

function replyErrorText(e: unknown): string {
  const tk = tiktokKind(e);
  if (tk === "PERMISSION") return "틱톡 댓글 권한이 없어요. 계정 연동에서 틱톡 계정을 다시 연결해 주세요.";
  if (tk === "TOKEN") return "틱톡 연결이 끊겼어요. 계정 연동에서 다시 연결해 주세요.";
  if (tk === "RATE_LIMIT") return "틱톡 호출 한도를 넘었어요.";
  if (e instanceof YouTubeApiError) {
    if (e.kind === "PERMISSION") return "유튜브 댓글 권한이 없어요. 계정 연동에서 유튜브 채널을 다시 연결해 주세요.";
    if (e.kind === "TOKEN") return "유튜브 연결이 끊겼어요. 계정 연동에서 다시 연결해 주세요.";
    if (e.kind === "DISABLED") return "이 영상은 댓글이 꺼져 있어요.";
    if (e.kind === "RATE_LIMIT") return "유튜브 일일 할당량을 넘었어요.";
  }
  return errMsg(e);
}

function dmErrorText(e: InstagramApiError): string {
  if (e.kind === "TOKEN") return "계정 연결이 끊겨 보내지 못했어요. 계정 연동에서 다시 연결해 주세요.";
  if (e.kind === "NOT_FOUND") return "댓글이 지워졌거나 DM을 보낼 수 없는 댓글이에요.";
  return `보내지 못했어요: ${e.message}`.slice(0, 400);
}

// ─────────────────────────────────────────────────────────────────────────────
// 두 단계 — 고객이 빠른 답장을 누르면 버튼 메시지를 보낸다 (24시간 안)

export async function handleQuickReply(service: Service, args: { igAccountId: string; senderId: string; payload: string }): Promise<string> {
  if (!args.payload.startsWith(QUICK_PAYLOAD_PREFIX)) return "다른 payload";
  const eventId = args.payload.slice(QUICK_PAYLOAD_PREFIX.length);
  if (!/^[0-9a-f-]{36}$/i.test(eventId)) return "잘못된 payload";
  const claim = await service.from("post_automation_events")
    .update({ step2_status: "SENT", step2_sent_at: nowIso() })
    .eq("id", eventId).eq("step2_status", "WAITING").select("*");
  const ev = claim.data?.[0];
  if (!ev) return "이미 보냈거나 대상 아님";
  const { data: automation } = await service.from("post_automations").select("*").eq("id", ev.automation_id).maybeSingle();
  if (!automation) return "설정 없음";
  const cfg = parseConfig(automation.config);
  const account = await loadAccount(service, automation.social_account_id);
  const product = await loadProduct(service, automation.product_id);
  const urls = await buttonUrls(service, automation.id);
  const buttons = cfg.dm.buttons.map((b, i) => ({ title: b.label.trim(), url: urls.get(i) ?? "" })).filter((b) => b.title && b.url);
  const moaNo = cfg.dm.btnText.includes(MOA_NO_TOKEN) ? await moaNumberFor(service, automation.social_account_id, product) : null;
  const text = renderText(cfg, cfg.dm.btnText, { productName: product?.name ?? null, username: ev.commenter_username, moaNo, platform: "INSTAGRAM" });
  let out = await sendDirectMessage(account.platformAccountId, account.token, args.senderId, { kind: "button", text, buttons });
  if (!out.ok && !out.unknown && looksLikeFormatRejected(out.apiError)) {
    out = await sendDirectMessage(account.platformAccountId, account.token, args.senderId, {
      kind: "text",
      text: [text, ...buttons.map((b) => `${b.title}: ${b.url}`)].join("\n"),
    });
  }
  if (!out.ok) {
    await service.from("post_automation_events").update({ step2_status: "FAILED", dm_error: `2번 DM 실패: ${out.error}`.slice(0, 400) }).eq("id", ev.id);
    return "2번 DM 실패";
  }
  return "2번 DM 보냄";
}

// ─────────────────────────────────────────────────────────────────────────────
// 첫 댓글 — 켤 때(이미 올라간 게시물) · 발행 성공 때(콘텐츠 생성)

export async function postFirstComment(service: Service, automationId: string): Promise<string> {
  const claim = await service.from("post_automations")
    .update({ first_comment_status: "SENT", first_comment_at: nowIso() }) // 먼저 잡아 두고, 실패하면 FAILED로
    .eq("id", automationId).eq("first_comment_status", "PENDING").not("platform_post_id", "is", null)
    .select("*");
  const a = claim.data?.[0];
  if (!a) return "대상 아님";
  try {
    const cfg = parseConfig(a.config);
    if (!cfg.first.on || !cfg.first.text.trim()) {
      await service.from("post_automations").update({ first_comment_status: "NONE", first_comment_at: null }).eq("id", a.id);
      return "첫 댓글 꺼짐";
    }
    const account = await loadAccount(service, a.social_account_id);
    const product = await loadProduct(service, a.product_id);
    const text = renderText(cfg, cfg.first.text, {
      productName: product?.name ?? null,
      moaNo: cfg.first.text.includes(MOA_NO_TOKEN) ? await moaNumberFor(service, a.social_account_id, product) : null,
      platform: account.platform as AutomationPlatform,
    });
    const res =
      account.platform === "YOUTUBE"
        ? await postVideoComment(account.token, a.platform_post_id!, text)
        : account.platform === "TIKTOK"
          ? await createTikTokComment(account.token, account.platformAccountId, a.platform_post_id!, text)
          : await postMediaComment(a.platform_post_id!, text, account.token);
    await service.from("post_automations").update({ first_comment_id: res.id, first_comment_error: null }).eq("id", a.id);
    return "첫 댓글 등록";
  } catch (e) {
    const msg = replyErrorText(e);
    await service.from("post_automations").update({ first_comment_status: "FAILED", first_comment_error: msg }).eq("id", a.id);
    return `첫 댓글 실패: ${msg}`;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 놓친 댓글 찾기 — 웹훅이 빠졌을 때 대비 (5분마다) + 켤 때 "이미 달린 댓글에도"

export async function pollAutomation(service: Service, automation: AutomationRow): Promise<{ newEvents: string[] }> {
  const cfg = parseConfig(automation.config);
  const needBackfill = cfg.period.backfill && !automation.backfill_done_at;
  const newEvents: string[] = [];
  if (!automation.platform_post_id || !["INSTAGRAM", "YOUTUBE", "TIKTOK"].includes(automation.platform)) {
    await service.from("post_automations").update({ last_polled_at: nowIso() }).eq("id", automation.id);
    return { newEvents };
  }
  // 성공하면 점검 실패 기록을 비운다(0071)
  const ok = { last_poll_error: null, last_poll_error_at: null };
  let account: AccountAuth;
  try {
    account = await loadAccount(service, automation.social_account_id);
  } catch (e) {
    // 해제 · 토큰 만료 계정 — 보내기(processEvent)와 같이 멈춘다. 다시 연결해 켜면 이어서 확인한다.
    await service.from("post_automations").update({ status: "PAUSED", paused_reason: "ACCOUNT" }).eq("id", automation.id);
    throw e;
  }

  // 틱톡 — 웹훅이 없어 여기가 유일한 입구. 정렬이 안 돼 끝까지 읽고 시각으로 거른다.
  if (automation.platform === "TIKTOK") {
    const since = needBackfill
      ? Date.now() - PRIVATE_REPLY_WINDOW_DAYS * DAY_MS
      : automation.starts_at ? new Date(automation.starts_at).getTime() : 0;
    let comments;
    try {
      comments = await listTikTokComments(account.token, account.platformAccountId, automation.platform_post_id);
    } catch (e) {
      const k = tiktokKind(e);
      if (k === "TOKEN" || k === "PERMISSION") {
        await service.from("post_automations").update({ status: "PAUSED", paused_reason: "ACCOUNT" }).eq("id", automation.id);
      }
      throw new Error(replyErrorText(e));
    }
    for (const c of comments) {
      const at = c.create_time !== undefined ? new Date(Number(c.create_time) * 1000) : null;
      if (c.parent_comment_id || !at || at.getTime() < since) continue;
      const id = await handleIncomingComment(service, automation, {
        id: c.comment_id, text: c.text ?? "", fromId: c.user_id ?? null, username: c.username ?? null,
        timestamp: at.toISOString(), parentId: null, own: c.owner === true,
      }, needBackfill ? "BACKFILL" : "POLL");
      if (id) newEvents.push(id);
    }
    await service.from("post_automations").update({
      ...ok,
      last_polled_at: nowIso(),
      last_comment_count: comments.length,
      ...(needBackfill ? { backfill_done_at: nowIso() } : {}),
    }).eq("id", automation.id);
    return { newEvents };
  }

  // 유튜브 — 웹훅이 없어 여기가 유일한 입구. 최근 순으로 읽다가 켠 시각(또는 7일) 전 댓글이 나오면 멈춘다(1쪽 1 unit).
  if (automation.platform === "YOUTUBE") {
    const since = needBackfill
      ? Date.now() - PRIVATE_REPLY_WINDOW_DAYS * DAY_MS
      : automation.starts_at ? new Date(automation.starts_at).getTime() : 0;
    let comments;
    try {
      comments = await listVideoComments(account.token, automation.platform_post_id, { sinceMs: since, maxPages: needBackfill ? 5 : 2 });
    } catch (e) {
      if (e instanceof YouTubeApiError && (e.kind === "TOKEN" || e.kind === "PERMISSION")) {
        await service.from("post_automations").update({ status: "PAUSED", paused_reason: "ACCOUNT" }).eq("id", automation.id);
      }
      throw new Error(replyErrorText(e));
    }
    for (const c of comments) {
      const id = await handleIncomingComment(service, automation, {
        id: c.id, text: c.text, fromId: c.authorChannelId, username: c.authorName, timestamp: c.publishedAt, parentId: null,
      }, needBackfill ? "BACKFILL" : "POLL");
      if (id) newEvents.push(id);
    }
    await service.from("post_automations").update({
      ...ok,
      last_polled_at: nowIso(),
      last_comment_count: null,
      ...(needBackfill ? { backfill_done_at: nowIso() } : {}),
    }).eq("id", automation.id);
    return { newEvents };
  }

  // 인스타 — 토큰 오류면 멈추고, 게시물이 지워졌으면 알아볼 수 있는 문구로(화면 · 사이드바 알림에 남는다)
  const igCall = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof InstagramApiError) {
        if (e.kind === "TOKEN") {
          await service.from("post_automations").update({ status: "PAUSED", paused_reason: "ACCOUNT" }).eq("id", automation.id);
          throw new Error("인스타 연결이 끊겼어요. 계정 연동에서 다시 연결해 주세요.");
        }
        if (e.kind === "NOT_FOUND") throw new Error("게시물을 찾을 수 없어요. 인스타에서 지워졌는지 확인해 주세요.");
        if (e.kind === "RATE_LIMIT") throw new Error("인스타 호출 한도를 넘었어요. 잠시 뒤 다시 확인해요.");
      }
      throw e;
    }
  };
  const postId = automation.platform_post_id;
  const media = await igCall(() => getInstagramMedia(postId, account.token));
  const count = media.commentsCount ?? null;
  if (needBackfill || count === null || count !== automation.last_comment_count) {
    const comments = await igCall(() => listAllComments(postId, account.token));
    const since = needBackfill
      ? Date.now() - PRIVATE_REPLY_WINDOW_DAYS * DAY_MS
      : automation.starts_at ? new Date(automation.starts_at).getTime() : 0;
    for (const c of comments) {
      if (c.parentId || new Date(c.timestamp).getTime() < since) continue;
      const id = await handleIncomingComment(service, automation, {
        id: c.id, text: c.text, fromId: c.fromId, username: c.username, timestamp: c.timestamp, parentId: c.parentId,
      }, needBackfill ? "BACKFILL" : "POLL");
      if (id) newEvents.push(id);
    }
  }
  await service.from("post_automations").update({
    ...ok,
    last_polled_at: nowIso(),
    last_comment_count: count,
    ...(needBackfill ? { backfill_done_at: nowIso() } : {}),
  }).eq("id", automation.id);
  return { newEvents };
}

// ─────────────────────────────────────────────────────────────────────────────
// 다시 켜기 · 1분 점검의 정리 작업 (0071)

/**
 * 멈춘 설정을 다시 진행한다 — 사람이 켤 때 · 품절이 풀렸을 때.
 * 끈 동안 늘어난 댓글을 다시 훑게 댓글 수 기억을 지우고(7일 안이면 이어서 처리), 미뤄 둔 기록을 바로 보낼 차례로.
 */
export async function resumeAutomation(service: Service, id: string, opts: { fromStatus?: string; fromReason?: string } = {}): Promise<boolean> {
  let q = service
    .from("post_automations")
    .update({ status: "ACTIVE", paused_reason: null, last_comment_count: null, last_polled_at: null, last_poll_error: null, last_poll_error_at: null })
    .eq("id", id);
  if (opts.fromStatus) q = q.eq("status", opts.fromStatus);
  if (opts.fromReason) q = q.eq("paused_reason", opts.fromReason);
  const { data, error } = await q.select("id");
  if (error) throw new Error(error.message);
  if (!data?.length) return false;
  await service
    .from("post_automation_events")
    .update({ next_attempt_at: nowIso() })
    .eq("automation_id", id)
    .or("dm_status.eq.PENDING,reply_status.eq.PENDING");
  return true;
}

// 보내는 도중 실행이 끊겨(60초 제한 등) "보내는 중"으로 남은 기록 — 실제로 갔을 수 있어 다시 보내지 않고 사람이 확인하게 둔다.
const STUCK_SENDING_MS = 5 * 60_000;

export async function recoverStuckSending(service: Service): Promise<number> {
  const before = new Date(Date.now() - STUCK_SENDING_MS).toISOString();
  const [dm, reply] = await Promise.all([
    service
      .from("post_automation_events")
      .update({ dm_status: "UNKNOWN", dm_error: "보내는 도중 처리가 끊겨 DM이 갔는지 확인되지 않았어요.", locked_at: null })
      .eq("dm_status", "SENDING")
      .lt("updated_at", before)
      .select("id"),
    service
      .from("post_automation_events")
      .update({ reply_status: "FAILED", reply_error: "답글을 다는 도중 처리가 끊겨 달렸는지 확인되지 않았어요. 게시물 댓글에서 먼저 확인해 주세요.", locked_at: null })
      .eq("reply_status", "SENDING")
      .lt("updated_at", before)
      .select("id"),
  ]);
  return (dm.data?.length ?? 0) + (reply.data?.length ?? 0);
}

/** 품절로 멈춘 설정 중 상품이 다시 판매 중인 것을 다시 진행한다. */
export async function resumeRestockedAutomations(service: Service): Promise<number> {
  // 멈춘 설정(최대 1000개)을 보고, 상품이 다시 판매 중인 것만 켠다. 예전엔 순서 없이 50개만 봐서, 품절이 계속인 50개에 가려
  // 나머지는 재입고돼도 다시 켜지지 않을 수 있었다(2026-12-03).
  const { data: rows } = await service
    .from("post_automations")
    .select("id, product_id, ends_at")
    .eq("status", "PAUSED")
    .eq("paused_reason", "SOLDOUT")
    .is("deleted_at", null)
    .not("product_id", "is", null)
    .limit(1000); // PostgREST가 한 번에 주는 최대 줄 수 — 품절 멈춤이 1000개를 넘으면 앞의 1000개만 본다(지금 규모에선 충분)
  const live = (rows ?? []).filter((r) => !r.ends_at || new Date(r.ends_at).getTime() > Date.now());
  if (!live.length) return 0;
  const ids = [...new Set(live.map((r) => r.product_id!))];
  const available = new Set<string>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data: products } = await service.from("products").select("id").in("id", ids.slice(i, i + 100)).eq("stock_status", "available");
    for (const p of products ?? []) available.add(p.id);
  }
  let n = 0;
  // 한 번에 50개까지 켠다(남은 것은 1분 뒤 다음 점검에)
  for (const r of live.filter((x) => available.has(x.product_id!)).slice(0, 50)) {
    if (await resumeAutomation(service, r.id, { fromStatus: "PAUSED", fromReason: "SOLDOUT" })) n++;
  }
  return n;
}

// ─────────────────────────────────────────────────────────────────────────────
// 웹훅 — 게시물 ID로 켜진 설정 찾기

export async function findActiveAutomation(service: Service, igAccountId: string, mediaId: string): Promise<AutomationRow | null> {
  const { data: rows } = await service
    .from("post_automations")
    .select("*")
    .eq("platform_post_id", mediaId)
    .eq("status", "ACTIVE")
    .is("deleted_at", null)
    .limit(5);
  if (!rows?.length) return null;
  if (rows.length === 1) return rows[0];
  // 같은 게시물 ID는 한 계정에만 있다. 계정 ID가 맞는 것을 고르되, ID 체계가 달라 안 맞으면 첫 행.
  const { data: accounts } = await service
    .from("social_accounts")
    .select("id, platform_account_id")
    .in("id", rows.map((r) => r.social_account_id));
  const accountId = accounts?.find((a) => a.platform_account_id === igAccountId)?.id;
  return rows.find((r) => r.social_account_id === accountId) ?? rows[0];
}
