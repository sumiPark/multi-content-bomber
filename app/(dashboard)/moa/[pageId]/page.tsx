import { notFound, redirect } from "next/navigation";
import type { MoaCampaignsData } from "@/components/moa/moa-campaigns";
import { MoaEditor, type MoaStatsView } from "@/components/moa/moa-editor";
import type { MoaHistoryEntry } from "@/components/moa/moa-history";
import { getCurrentProfile, getServerSupabase, getSessionUser } from "@/lib/auth";
import type { MoaPendingLink } from "@/components/moa/block-list";
import { loadCategoryGroups, pickCategoryGroup, productCategoryKeys } from "@/lib/moa/categories";
import { loadPageView, loadStatusMap, productKey } from "@/lib/moa/load";
import { profileLinkUrl, publicUrl } from "@/lib/moa/slug";
import { pageDetailStats, pageTotals, rangeStart, rollupToday } from "@/lib/moa/stats";
import { createServiceClient } from "@/lib/supabase/service";

export const metadata = { title: "모아링크 꾸미기 | MCB" };

const TABS = ["blocks", "design", "settings", "stats", "campaigns", "history"] as const;
type Tab = (typeof TABS)[number];
const RANGES = [1, 7, 30, 90] as const;

type Supabase = Awaited<ReturnType<typeof getServerSupabase>>;
type Service = ReturnType<typeof createServiceClient>;

interface Props {
  params: Promise<{ pageId: string }>;
  searchParams: Promise<{ tab?: string; days?: string }>;
}

// 콘텐츠 연동(0065) — 공개 대기 카드 + 공개된 카드가 어느 콘텐츠에서 왔는지
async function loadContentLinks(service: Service, pageId: string) {
  const { data: linkRows } = await service
    .from("moa_content_links")
    .select("id, content_id, shop_code, shop_product_id, reveal, reveal_at, status, posted_at, block_id, last_error, created_at")
    .eq("page_id", pageId)
    .in("status", ["PENDING", "DONE"])
    .order("created_at", { ascending: false })
    .limit(200);
  const linkContentIds = [...new Set((linkRows ?? []).map((l) => l.content_id))];
  const pendingRows = (linkRows ?? []).filter((l) => l.status === "PENDING");
  const [{ data: linkContents }, linkStatus, groups] = await Promise.all([
    linkContentIds.length
      ? service.from("contents").select("id, internal_title, created_at").in("id", linkContentIds)
      : Promise.resolve({ data: [] as { id: string; internal_title: string | null; created_at: string }[] }),
    loadStatusMap(service, pendingRows),
    // 카테고리 그룹 (2026-12-16) — 공개 대기 카드가 들어갈 그룹을 미리 보여 준다(공개할 때 다시 계산)
    loadCategoryGroups(service, [pageId]).then((m) => m.get(pageId) ?? []).catch(() => []),
  ]);
  const categoryKeys =
    groups.length > 0 && pendingRows.length > 0
      ? await productCategoryKeys(service, pendingRows.map((l) => ({ shop: l.shop_code, id: l.shop_product_id }))).catch(() => new Map<string, string[]>())
      : new Map<string, string[]>();
  const contentTitle = new Map((linkContents ?? []).map((c) => [c.id, c.internal_title?.trim() || "이름 없는 콘텐츠"]));
  const blockContent: Record<string, string> = {};
  for (const l of linkRows ?? []) {
    if (l.status === "DONE" && l.block_id && !blockContent[l.block_id]) blockContent[l.block_id] = contentTitle.get(l.content_id) ?? "";
  }
  const pendingLinks: MoaPendingLink[] = (linkRows ?? [])
    .filter((l) => l.status === "PENDING")
    .map((l) => {
      const st = linkStatus.get(productKey(l.shop_code, l.shop_product_id));
      return {
        id: l.id,
        productName: st?.name ?? `상품 ${l.shop_product_id}`,
        imageUrl: st?.image_url ?? null,
        price: st?.price ?? null,
        landingStatus: st?.landing_status ?? null,
        contentTitle: contentTitle.get(l.content_id) ?? "",
        reveal: l.reveal,
        revealAt: l.reveal_at,
        posted: !!l.posted_at,
        lastError: l.last_error,
        groupTitle: pickCategoryGroup(categoryKeys.get(productKey(l.shop_code, l.shop_product_id)), groups)?.title ?? null,
      };
    });
  return { blockContent, pendingLinks };
}

async function loadHistory(supabase: Supabase, service: Service, pageId: string): Promise<MoaHistoryEntry[]> {
  const { data: rows } = await supabase
    .from("moa_history")
    .select("id, action, summary, created_at, actor")
    .eq("page_id", pageId)
    .order("created_at", { ascending: false })
    .limit(100);
  const actorIds = [...new Set((rows ?? []).map((r) => r.actor).filter((a): a is string => !!a))];
  const { data: people } = actorIds.length
    ? await service.from("profiles").select("id, full_name, email").in("id", actorIds)
    : { data: [] };
  const nameOf = new Map((people ?? []).map((p) => [p.id, p.full_name || p.email?.split("@")[0] || null]));
  return (rows ?? []).map((r) => ({
    id: r.id,
    action: r.action,
    summary: r.summary,
    createdAt: r.created_at,
    actorName: r.actor ? (nameOf.get(r.actor) ?? null) : null,
  }));
}

async function loadCampaigns(supabase: Supabase, service: Service, pageId: string, days: number): Promise<MoaCampaignsData> {
  await rollupToday(service);
  const from = rangeStart(days);
  const [{ data: list }, { data: statRows }, totals] = await Promise.all([
    supabase.from("moa_campaigns").select("id, code, name").eq("page_id", pageId).order("created_at", { ascending: false }),
    service.from("moa_daily_campaign_stats").select("campaign, views, visits, clicks, click_visits").eq("page_id", pageId).gte("day", from),
    pageTotals(service, [pageId], from),
  ]);
  const byCampaign = new Map<string, { campaign: string; views: number; visits: number; clicks: number; clickVisits: number }>();
  for (const r of statRows ?? []) {
    const t = byCampaign.get(r.campaign) ?? { campaign: r.campaign, views: 0, visits: 0, clicks: 0, clickVisits: 0 };
    t.views += r.views;
    t.visits += r.visits;
    t.clicks += r.clicks;
    t.clickVisits += r.click_visits;
    byCampaign.set(r.campaign, t);
  }
  return {
    days,
    campaigns: list ?? [],
    stats: [...byCampaign.values()].sort((a, b) => b.visits - a.visits),
    pageVisits: totals.get(pageId)?.visits ?? 0,
  };
}

// 통계 탭 — 지운 블록의 지난 성과도 보여 주려고 지운 블록 이름까지 읽는다
async function loadStatsRaw(service: Service, pageId: string, days: number) {
  await rollupToday(service);
  const [detail, { data: allBlocks }] = await Promise.all([
    pageDetailStats(service, pageId, rangeStart(days)),
    service.from("moa_blocks").select("id, kind, title, shop_code, shop_product_id, in_auto_section, deleted_at").eq("page_id", pageId),
  ]);
  return { detail, allBlocks: allBlocks ?? [] };
}

export default async function Page({ params, searchParams }: Props) {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const profile = await getCurrentProfile();
  if (!profile?.organization_id) redirect("/onboarding");
  const canManage = profile.role === "ADMIN" || profile.role === "MANAGER";

  const { pageId } = await params;
  const sp = await searchParams;
  const tab: Tab = (TABS as readonly string[]).includes(sp.tab ?? "") ? (sp.tab as Tab) : "blocks";
  const days = (RANGES as readonly number[]).includes(Number(sp.days)) ? Number(sp.days) : tab === "campaigns" ? 30 : 7;

  if (!/^[0-9a-f-]{36}$/i.test(pageId)) notFound();
  const supabase = await getServerSupabase();
  // RLS로 조직 범위 확인 — 다른 조직 페이지면 못 읽는다
  const { data: row } = await supabase.from("moa_pages").select("*").eq("id", pageId).maybeSingle();
  if (!row) notFound();

  // 페이지 id만 있으면 되는 조회는 한꺼번에 시작한다(2026-12-01 속도 개선 — 예전엔 블록 → 공통 블록 →
  // 콘텐츠 연동 → 기록 · 캠페인을 차례로 기다렸다). 탭마다 읽는 것 · 집계 시점은 그대로.
  const service = createServiceClient();
  const [[page, { data: account }, { data: others }], statsRaw, links, history, campaigns] = await Promise.all([
    Promise.all([
      loadPageView(service, row),
      row.social_account_id
        ? supabase.from("social_accounts").select("platform, display_name").eq("id", row.social_account_id).maybeSingle()
        : Promise.resolve({ data: null }),
      supabase.from("moa_pages").select("id, slug, title").neq("id", row.id).order("created_at", { ascending: true }),
    ]),
    tab === "stats" ? loadStatsRaw(service, row.id, days) : null,
    loadContentLinks(service, row.id),
    tab === "history" ? loadHistory(supabase, service, row.id) : null,
    tab === "campaigns" ? loadCampaigns(supabase, service, row.id, days) : null,
  ]);

  let stats: MoaStatsView | null = null;
  if (statsRaw) {
    const { detail, allBlocks } = statsRaw;
    const nameOf = new Map(page.blocks.map((b) => [b.id, b.title || b.product?.name || ""]));
    stats = {
      days,
      totals: detail.totals,
      daily: detail.days,
      sources: detail.sources,
      blocks: detail.blocks,
      blockMeta: allBlocks.map((b) => ({
        id: b.id,
        kind: b.kind,
        name: nameOf.get(b.id) || b.title || (b.shop_product_id ? `상품 ${b.shop_product_id}` : ""),
        inAutoSection: b.in_auto_section,
        deleted: !!b.deleted_at,
      })),
    };
  }

  // 공통 블록(0064) — 같은 묶음이 들어 있는 다른 페이지 이름
  const pageLabel = new Map([[row.id, row.title || row.slug], ...(others ?? []).map((o) => [o.id, o.title || o.slug] as [string, string])]);
  const sharedKeys = [...new Set(page.blocks.map((b) => b.sharedKey).filter((k): k is string => !!k))];
  const sharedPages: Record<string, string[]> = {};
  if (sharedKeys.length > 0) {
    const { data: shared } = await service
      .from("moa_blocks")
      .select("shared_key, page_id")
      .in("shared_key", sharedKeys)
      .is("deleted_at", null)
      .neq("page_id", row.id);
    for (const s of shared ?? []) {
      if (!s.shared_key) continue;
      (sharedPages[s.shared_key] ??= []).push(pageLabel.get(s.page_id) ?? "다른 페이지");
    }
  }

  return (
    <MoaEditor
      key={`${page.id}:${tab}`}
      page={page}
      tab={tab}
      url={publicUrl(page.slug)}
      profileUrl={profileLinkUrl(page.slug, account?.platform)}
      accountName={account?.display_name ?? null}
      organizationId={profile.organization_id}
      canManage={canManage}
      otherPages={(others ?? []).map((o) => ({ id: o.id, label: o.title || o.slug }))}
      stats={stats}
      sharedPages={sharedPages}
      pendingLinks={links.pendingLinks}
      blockContent={links.blockContent}
      history={history}
      campaigns={campaigns}
    />
  );
}
