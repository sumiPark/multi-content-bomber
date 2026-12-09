import { TIKTOK_COMMENT_SCOPE } from "@/lib/platforms/tiktok-business";
import { YOUTUBE_COMMENT_SCOPE } from "@/lib/platforms/youtube-comments";
import { redirect } from "next/navigation";
import { PostAutomationsPage } from "@/components/post-automations/post-automations-page";
import type {
  AccountView,
  AutomationSource,
  AutomationStats,
  AutomationStatus,
  AutomationView,
  FirstCommentStatus,
  PausedReason,
  ProductView,
  TemplateView,
} from "@/components/post-automations/types";
import { pollErrorAlert } from "@/components/post-automations/types";
import { getCurrentProfile, getServerSupabase, getSessionUser } from "@/lib/auth";
import { configSchema, defaultConfig, postedCaption, type AutomationConfig } from "@/lib/post-automations/config";
import { createServiceClient } from "@/lib/supabase/service";
import { contentThumbPath } from "@/lib/upload/media-kind";

export const metadata = {
  title: "댓글 · DM 자동화 | MCB",
};

// 처음 열면 보여 줄 계정 — 게시물 댓글 · DM 자동화는 fruit_cuma부터 쓴다(2026-11-27 기획).
// display_name으로 찾고, 없으면 첫 번째 쓸 수 있는 계정.
const DEFAULT_ACCOUNT_NAME = "fruit_cuma";
const isDefaultAccount = (name: string | null) => name?.replace(/^@/, "").toLowerCase() === DEFAULT_ACCOUNT_NAME;

const LIVE: AutomationStatus[] = ["ACTIVE", "PAUSED", "WAITING"];

/** 게시물 표지 서명 주소의 유효 시간(초) — 화면을 오래 열어 두어도 사진이 깨지지 않게 1시간 */
const THUMB_URL_TTL = 3600;

function parseConfigSafe(json: unknown): AutomationConfig {
  const r = configSchema.safeParse(json);
  return r.success ? r.data : defaultConfig("INSTAGRAM");
}

const emptyStats = (): AutomationStats => ({ total: 0, target: 0, dmSent: 0, replySent: 0, unknown: 0, failed: 0, skipped: 0, clicks: 0 });

interface PageProps {
  searchParams: Promise<{ account?: string }>;
}

export default async function Page({ searchParams }: PageProps) {
  const user = await getSessionUser();
  if (!user) redirect("/login");

  const params = await searchParams;
  const supabase = await getServerSupabase();

  // RLS가 조직 범위를 건다(같은 조직 SELECT). 계정 · 설정 · 템플릿을 한 번에 읽고 고른 계정 것만 거른다.
  const [profile, { data: accountRows }, { data: automationRows }, { data: templateRows }] = await Promise.all([
    getCurrentProfile(),
    supabase
      .from("social_accounts")
      .select("id, display_name, is_active, platform, granted_scopes")
      .in("platform", ["INSTAGRAM", "YOUTUBE", "TIKTOK"])
      .is("disconnected_at", null)
      .order("created_at", { ascending: true }),
    supabase
      .from("post_automations")
      .select(
        "id, social_account_id, status, paused_reason, platform_post_id, post_permalink, post_caption, post_posted_at, starts_at, ends_at, created_at, product_id, publish_job_id, content_id, source, config, first_comment_status, first_comment_at, first_comment_error, last_poll_error, last_poll_error_at",
      )
      .is("deleted_at", null)
      .order("created_at", { ascending: false }),
    supabase
      .from("post_automation_templates")
      .select("id, name, config, created_at")
      .is("deleted_at", null)
      .order("created_at", { ascending: true }),
  ]);

  if (!profile?.organization_id) redirect("/onboarding");
  const canManage = profile.role === "ADMIN" || profile.role === "MANAGER";

  const liveCountByAccount = new Map<string, number>();
  for (const a of automationRows ?? []) {
    if (LIVE.includes(a.status as AutomationStatus)) {
      liveCountByAccount.set(a.social_account_id, (liveCountByAccount.get(a.social_account_id) ?? 0) + 1);
    }
  }

  // 인스타 먼저, 그 안에서 기본 계정을 맨 앞, 그다음 쓸 수 있는 계정, 다시 연결이 필요한 계정은 뒤로.
  const accounts: AccountView[] = (accountRows ?? [])
    .map((a) => ({
      id: a.id,
      name: a.display_name,
      platform: a.platform as AccountView["platform"],
      isActive: a.is_active,
      needsCommentScope:
        (a.platform === "YOUTUBE" && !(a.granted_scopes ?? []).includes(YOUTUBE_COMMENT_SCOPE)) ||
        (a.platform === "TIKTOK" && !(a.granted_scopes ?? []).includes(TIKTOK_COMMENT_SCOPE)),
      liveCount: liveCountByAccount.get(a.id) ?? 0,
    }))
    .sort(
      (x, y) =>
        Number(y.platform === "INSTAGRAM") - Number(x.platform === "INSTAGRAM") ||
        Number(isDefaultAccount(y.name)) - Number(isDefaultAccount(x.name)) ||
        Number(y.isActive) - Number(x.isActive),
    );

  const selected =
    accounts.find((a) => a.id === params.account) ??
    accounts.find((a) => isDefaultAccount(a.name)) ??
    accounts.find((a) => a.isActive) ??
    accounts[0] ??
    null;

  const templates: TemplateView[] = (templateRows ?? []).map((t) => ({ id: t.id, name: t.name, config: parseConfigSafe(t.config) }));

  if (!selected) {
    return <PostAutomationsPage accounts={[]} selectedAccountId={null} canManage={canManage} automations={[]} templates={templates} products={{}} />;
  }

  const rows = (automationRows ?? []).filter((a) => a.social_account_id === selected.id);
  const ids = rows.map((a) => a.id);
  const stats = new Map<string, AutomationStats>(ids.map((id) => [id, emptyStats()]));

  if (ids.length) {
    // 기록 집계 — 설정별 전체 · 반응 · DM · 답글 · 확인 필요 · 실패 · 건너뜀. DB가 합계만 돌려준다(0070) —
    // 게시물마다 댓글이 몇백 개씩 쌓여도 줄을 받아 세지 않는다.
    // 버튼 클릭 합계도 같이 읽는다
    const [{ data: sums, error: sumError }, { data: links }] = await Promise.all([
      supabase.rpc("post_automation_stats", { p_ids: ids }),
      supabase.from("post_automation_links").select("automation_id, clicks").in("automation_id", ids),
    ]);
    if (sumError) console.error("[post-automations] 기록 집계 실패:", sumError.message);
    for (const r of sums ?? []) {
      const s = stats.get(r.automation_id);
      if (!s) continue;
      Object.assign(s, {
        total: r.total,
        target: r.target,
        dmSent: r.dm_sent,
        replySent: r.reply_sent,
        unknown: r.unknown,
        failed: r.failed,
        skipped: r.skipped,
      });
    }

    for (const l of links ?? []) {
      const s = stats.get(l.automation_id);
      if (s) s.clicks += l.clicks;
    }
  }

  // 연결 상품 — products는 로그인한 조직 사용자에게 열려 있다(0025). 그래도 안 읽히면 service로(읽기 전용).
  const productIds = [...new Set(rows.map((a) => a.product_id).filter((x): x is string => !!x))];
  const products: Record<string, ProductView> = {};
  if (productIds.length) {
    const select = "id, name, url, stock_status, represent_image_url";
    let { data: productRows } = await supabase.from("products").select(select).in("id", productIds);
    if (!productRows?.length) {
      ({ data: productRows } = await createServiceClient().from("products").select(select).in("id", productIds));
    }
    for (const p of productRows ?? []) {
      products[p.id] = { id: p.id, name: p.name, url: p.url, soldOut: p.stock_status !== "available", image: p.represent_image_url };
    }
  }

  // 콘텐츠 생성에서 켠 자동화 — 게시물 표지 · 캡션은 콘텐츠에서 읽는다(2026-12-09).
  // 캡션은 예전에 저장하지 않은 것(post_caption 비어 있음)만 대신 쓰고, 표지는 배포 관리와 같은 경로(contentThumbPath)를 쓴다.
  const contentIds = [...new Set(rows.map((a) => a.content_id).filter((x): x is string => !!x))];
  const contentById = new Map<string, { aiCaptions: unknown; thumbPath: string | undefined }>();
  const thumbByPath = new Map<string, string>();
  if (contentIds.length) {
    const { data: contentRows } = await supabase
      .from("contents")
      .select("id, media_type, media_urls, metadata, ai_captions")
      .in("id", contentIds);
    for (const c of contentRows ?? []) {
      contentById.set(c.id, { aiCaptions: c.ai_captions, thumbPath: contentThumbPath(c) });
    }
    const paths = [...new Set([...contentById.values()].map((c) => c.thumbPath).filter((p): p is string => !!p))];
    if (paths.length) {
      const { data: signed } = await supabase.storage.from("media").createSignedUrls(paths, THUMB_URL_TTL);
      for (const s of signed ?? []) {
        if (s.path && s.signedUrl) thumbByPath.set(s.path, s.signedUrl);
      }
    }
  }

  const automations: AutomationView[] = rows.map((a) => {
    const content = a.content_id ? contentById.get(a.content_id) : undefined;
    return {
    id: a.id,
    status: a.status as AutomationStatus,
    pausedReason: (a.paused_reason as PausedReason | null) ?? null,
    platformPostId: a.platform_post_id,
    permalink: a.post_permalink,
    caption: a.post_caption ?? (content ? postedCaption(content.aiCaptions, selected.platform) : null),
    thumbUrl: content?.thumbPath ? (thumbByPath.get(content.thumbPath) ?? null) : null,
    postedAt: a.post_posted_at,
    startsAt: a.starts_at,
    endsAt: a.ends_at,
    createdAt: a.created_at,
    productId: a.product_id,
    publishJobId: a.publish_job_id,
    contentId: a.content_id,
    source: a.source as AutomationSource,
    config: parseConfigSafe(a.config),
    firstStatus: a.first_comment_status as FirstCommentStatus,
    firstAt: a.first_comment_at,
    firstError: a.first_comment_error,
    pollError: a.last_poll_error,
    pollErrorAt: a.last_poll_error_at,
    pollAlert: pollErrorAlert({ status: a.status as AutomationStatus, pollError: a.last_poll_error, pollErrorAt: a.last_poll_error_at }),
    stats: stats.get(a.id) ?? emptyStats(),
    };
  });

  return (
    <PostAutomationsPage
      accounts={accounts}
      selectedAccountId={selected.id}
      canManage={canManage}
      automations={automations}
      templates={templates}
      products={products}
    />
  );
}
