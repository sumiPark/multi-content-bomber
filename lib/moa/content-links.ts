import type { createServiceClient } from "@/lib/supabase/service";
import type { Database } from "@/types/database";
import type { Json } from "@/types/database";
import { loadCategoryGroups, pickCategoryGroup, productCategoryKeys } from "./categories";
import { recordHistory } from "./history";
import { isShopCode, refreshProductStatuses, type ProductRef } from "./stock";
import { parseVideoLink } from "./types";

// 모아링크 콘텐츠 연동 (0065) — 콘텐츠 생성에서 고른 상품을 계정 모아링크 "최근 소개한 상품" 구역에 공개한다.
//
//   공개 시점  POSTED 게시되면(기본) · NOW 지금 바로 · AT 정한 시각(그때까지 게시가 안 끝났으면 게시된 뒤)
//   공개       같은 상품 카드가 구역에 있으면 다시 켜고(관리자가 꺼 둔 카드도) 맨 위로, 없으면 새로 만든다
//   카테고리   상품 카테고리를 고른 켜진 그룹이 있으면 "최근 소개한 상품" 대신 그 그룹 맨 위에만 넣는다(2026-12-16,
//              categories.ts). 같은 상품 카드가 그 그룹에 있으면 다시 켜고 맨 위로.
//   취소       그 계정 게시 작업이 취소 · 삭제되면 공개하지 않는다
//   영상 링크  게시가 끝나면 그 게시 주소를 카드 영상 링크(data.videoUrl)로 채운다(0068, attachVideos)
//
// 부르는 곳: 마법사 완료(NOW, 서버 액션) · 발행 성공 직후(lib/post-publish.ts, 발행 워커) · 3분 점검(/api/cron/moa-stock).
// 발행 워커에서 공개한 카드는 DB가 앱을 불러 공개 페이지 캐시를 바로 비운다(0072, 실패하면 5분 뒤 보인다).
// 여기서는 발행 결과를 절대 바꾸지 않는다.

type Service = ReturnType<typeof createServiceClient>;
export type LinkRow = Database["public"]["Tables"]["moa_content_links"]["Row"];

const MAX_ATTEMPTS = 10;
// 게시 작업이 없는 공개 대기를 정리하기까지 기다리는 시간(마법사가 작업을 만든 직후의 경합 방지)
const ORPHAN_GRACE_MS = 10 * 60_000;
// 게시가 끝내 실패한 공개 대기를 정리하는 기간 · 공개된 카드가 영상 링크를 기다리는 기간
const STALE_MS = 30 * 24 * 3_600_000;

/** 지금 공개할 차례인지 */
export function isDue(l: Pick<LinkRow, "reveal" | "reveal_at" | "posted_at">, now = Date.now()): boolean {
  if (l.reveal === "NOW") return true;
  if (!l.posted_at) return false;
  if (l.reveal === "AT") return !!l.reveal_at && Date.parse(l.reveal_at) <= now;
  return true;
}

/**
 * 공개 대기 카드를 공개한다. 페이지마다 변경 이력을 한 번 남기고, 마법사 순서(sort 0이 맨 위)대로 surfaced_at을 준다.
 * 바뀐 페이지 수를 돌려준다.
 */
export async function applyLinks(service: Service, links: LinkRow[], deadline = Date.now() + 30_000): Promise<{ applied: number; failed: number; pageIds: string[] }> {
  const result = { applied: 0, failed: 0, pageIds: [] as string[] };
  const byPage = new Map<string, LinkRow[]>();
  for (const l of links) byPage.set(l.page_id, [...(byPage.get(l.page_id) ?? []), l]);

  for (const [pageId, list] of byPage) {
    if (Date.now() > deadline) break;
    list.sort((a, b) => a.sort - b.sort);
    const first = list[0];
    await recordHistory(
      service,
      { organizationId: first.organization_id, userId: first.created_by },
      [pageId],
      "CONTENT_LINK",
      `콘텐츠 연동으로 상품 ${list.length}개 공개`,
    );
    const base = Date.now();
    let changed = false;
    // 카테고리 그룹 (2026-12-16) — 맞는 그룹이 있는 상품은 그 그룹 맨 위에만. 못 읽으면 기존처럼 "최근 소개한 상품".
    const groups = await loadCategoryGroups(service, [pageId])
      .then((m) => m.get(pageId) ?? [])
      .catch((err) => {
        console.error(`[moa] 카테고리 그룹을 조회하지 못해 최근 소개한 상품에 공개 (page=${pageId}):`, err instanceof Error ? err.message : err);
        return [];
      });
    const categoryKeys =
      groups.length > 0
        ? await productCategoryKeys(service, list.map((l) => ({ shop: l.shop_code, id: l.shop_product_id }))).catch(() => new Map<string, string[]>())
        : new Map<string, string[]>();
    // 그룹 맨 위로 넣을 때는 하나씩 위에 쌓이므로 마법사 순서의 뒤에서부터 넣어야 sort 0이 맨 위에 온다
    const order = [...list.entries()].reverse();
    for (const [i, l] of order) {
      try {
        const surfacedAt = new Date(base - i * 1000).toISOString();
        const group = pickCategoryGroup(categoryKeys.get(`${l.shop_code}:${l.shop_product_id}`), groups);
        const blockId = group ? await placeInGroup(service, l, group.id, surfacedAt) : await placeInAutoSection(service, l, surfacedAt);
        await service
          .from("moa_content_links")
          .update({ status: "DONE", block_id: blockId, done_at: new Date().toISOString(), attempts: l.attempts + 1, last_error: null })
          .eq("id", l.id);
        result.applied++;
        changed = true;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[moa] 콘텐츠 연동 카드 공개 실패 (link=${l.id}):`, message);
        await service
          .from("moa_content_links")
          .update({
            attempts: l.attempts + 1,
            last_error: message.slice(0, 300),
            ...(l.attempts + 1 >= MAX_ATTEMPTS ? { status: "CANCELLED" as const } : {}),
          })
          .eq("id", l.id);
        result.failed++;
      }
    }
    if (changed) result.pageIds.push(pageId);
  }

  // 새 카드가 바로 이름 · 사진 · 판매 상태를 갖게 한 번 조회(실패해도 3분 점검이 다시 한다)
  const refs: ProductRef[] = [];
  for (const l of links) if (isShopCode(l.shop_code)) refs.push({ shop: l.shop_code, id: l.shop_product_id });
  if (refs.length > 0 && Date.now() < deadline) {
    await refreshProductStatuses(service, refs, Math.min(deadline, Date.now() + 10_000)).catch(() => null);
  }
  return result;
}

/** "최근 소개한 상품" 구역에 공개 — 같은 상품 카드가 있으면 다시 켜고 맨 위로, 없으면 새로 만든다. 카드 id를 돌려준다. */
async function placeInAutoSection(service: Service, l: LinkRow, surfacedAt: string): Promise<string> {
  const { data: existing } = await service
    .from("moa_blocks")
    .select("id")
    .eq("page_id", l.page_id)
    .eq("kind", "PRODUCT")
    .eq("in_auto_section", true)
    .eq("shop_code", l.shop_code)
    .eq("shop_product_id", l.shop_product_id)
    .is("deleted_at", null)
    .order("surfaced_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (existing) {
    // 관리자가 꺼 둔 카드도 사람이 다시 연결했으니 켠다(2026-11-29 사용자 결정)
    const { error } = await service
      .from("moa_blocks")
      .update({
        enabled: true,
        reenable_on_restock: false,
        surfaced_at: surfacedAt,
        source: "CONTENT",
        ...(l.intro ? { subtitle: l.intro } : {}),
      })
      .eq("id", existing.id);
    if (error) throw new Error(error.message);
    return existing.id;
  }
  const { data: created, error } = await service
    .from("moa_blocks")
    .insert({
      page_id: l.page_id,
      organization_id: l.organization_id,
      kind: "PRODUCT",
      in_auto_section: true,
      source: "CONTENT",
      shop_code: l.shop_code,
      shop_product_id: l.shop_product_id,
      subtitle: l.intro,
      surfaced_at: surfacedAt,
    })
    .select("id")
    .single();
  if (error || !created) throw new Error(error?.message ?? "카드를 만들지 못했어요");
  return created.id;
}

/**
 * 카테고리 그룹에 공개 (2026-12-16) — 그룹 맨 위(안의 블록 중 가장 작은 순서값보다 앞)에 넣는다.
 * 같은 상품 카드가 그 그룹에 있으면 새로 만들지 않고 다시 켜서 맨 위로 올린다("최근 소개한 상품"과 같은 규칙).
 * 다른 곳(최근 소개한 상품 · 다른 그룹 · 메인 목록)에 있는 같은 상품 카드는 건드리지 않는다.
 */
async function placeInGroup(service: Service, l: LinkRow, groupId: string, surfacedAt: string): Promise<string> {
  const [{ data: existing }, { data: first }] = await Promise.all([
    service
      .from("moa_blocks")
      .select("id")
      .eq("page_id", l.page_id)
      .eq("group_id", groupId)
      .eq("kind", "PRODUCT")
      .eq("in_auto_section", false)
      .eq("shop_code", l.shop_code)
      .eq("shop_product_id", l.shop_product_id)
      .is("deleted_at", null)
      .order("position", { ascending: true })
      .limit(1)
      .maybeSingle(),
    service
      .from("moa_blocks")
      .select("position")
      .eq("page_id", l.page_id)
      .eq("group_id", groupId)
      .is("deleted_at", null)
      .order("position", { ascending: true })
      .limit(1)
      .maybeSingle(),
  ]);
  // 그룹 안 순서는 그룹 안 블록끼리만 비교한다(byPosition) — 맨 위 블록보다 작으면 된다
  const top = (first?.position ?? 20) - 10;
  if (existing) {
    const { error } = await service
      .from("moa_blocks")
      .update({
        enabled: true,
        reenable_on_restock: false,
        position: top,
        surfaced_at: surfacedAt,
        source: "CONTENT",
        ...(l.intro ? { subtitle: l.intro } : {}),
      })
      .eq("id", existing.id);
    if (error) throw new Error(error.message);
    return existing.id;
  }
  const { data: created, error } = await service
    .from("moa_blocks")
    .insert({
      page_id: l.page_id,
      organization_id: l.organization_id,
      kind: "PRODUCT",
      in_auto_section: false,
      group_id: groupId,
      position: top,
      source: "CONTENT",
      shop_code: l.shop_code,
      shop_product_id: l.shop_product_id,
      subtitle: l.intro,
      surfaced_at: surfacedAt,
    })
    .select("id")
    .single();
  if (error || !created) throw new Error(error?.message ?? "카드를 만들지 못했어요");
  return created.id;
}

/** 발행 성공 직후 — 이 계정 게시가 끝났음을 기록하고 공개할 차례인 카드를 공개한다(발행 워커). */
export async function revealForPublishedJob(service: Service, publishJobId: string): Promise<number> {
  const { data: job } = await service
    .from("publish_jobs")
    .select("content_id, social_account_id, completed_at")
    .eq("id", publishJobId)
    .maybeSingle();
  if (!job) return 0;
  const postedAt = job.completed_at ?? new Date().toISOString();
  await service
    .from("moa_content_links")
    .update({ posted_at: postedAt })
    .eq("content_id", job.content_id)
    .eq("social_account_id", job.social_account_id)
    .eq("status", "PENDING")
    .is("posted_at", null);
  const { data: pending } = await service
    .from("moa_content_links")
    .select("*")
    .eq("content_id", job.content_id)
    .eq("social_account_id", job.social_account_id)
    .eq("status", "PENDING");
  const due = (pending ?? []).filter((l) => isDue(l));
  const applied = due.length > 0 ? (await applyLinks(service, due)).applied : 0;
  // 이번 게시 주소를 카드 영상 링크로 — 방금 공개한 카드와 "지금 바로"로 먼저 공개된 카드(0068)
  const { data: done } = await service
    .from("moa_content_links")
    .select("id, content_id, social_account_id, block_id, created_at")
    .eq("content_id", job.content_id)
    .eq("social_account_id", job.social_account_id)
    .eq("status", "DONE")
    .is("video_checked_at", null);
  const filled = done?.length ? await attachVideos(service, done) : 0;
  // 워커는 공개 페이지 캐시를 직접 비울 수 없다 — DB가 앱을 불러 비운다(0072). 첫 댓글의 "#N 검색"이 바로 찾히게.
  if (applied > 0 || filled > 0) await requestCacheRefresh(service);
  return applied;
}

/** 공개 페이지 캐시(5분)를 바로 비워 달라고 요청한다 (0072). 실패해도 5분 뒤에는 보이므로 기록만 남긴다. */
async function requestCacheRefresh(service: Service): Promise<void> {
  const { error } = await service.rpc("request_moa_cache_refresh");
  if (error) console.error("[moa] 공개 페이지 캐시 새로 고침 요청 실패 — 5분 안에 반영:", error.message);
}

type VideoLinkRow = Pick<LinkRow, "id" | "content_id" | "social_account_id" | "block_id" | "created_at">;

/**
 * 공개된 콘텐츠 연동 카드에 그 계정 게시 주소를 영상 링크로 채운다 (0068). 채운 카드 수를 돌려준다.
 *   - 사람이 넣은 영상 링크(videoAuto 아님)는 덮지 않는다
 *   - 같은 카드를 여러 콘텐츠가 공개했으면 가장 나중에 공개한 콘텐츠의 게시물만 쓴다
 *   - 게시 주소가 영상 링크로 쓸 수 없는 형식(스레드 등)이면 확인만 하고 넘어간다
 * 게시가 아직 안 끝난 카드는 그대로 두어 다음 확인(발행 성공 직후 · 3분 점검)에서 채운다.
 */
export async function attachVideos(service: Service, links: VideoLinkRow[]): Promise<number> {
  const withBlock = links.filter((l): l is VideoLinkRow & { block_id: string } => !!l.block_id);
  const checked: string[] = links.filter((l) => !l.block_id).map((l) => l.id);
  let filled = 0;
  if (withBlock.length > 0) {
    const contentIds = [...new Set(withBlock.map((l) => l.content_id))];
    const blockIds = [...new Set(withBlock.map((l) => l.block_id))];
    const [{ data: jobs }, { data: latest }, { data: blocks }] = await Promise.all([
      service
        .from("publish_jobs")
        .select("content_id, social_account_id, platform_post_url, post_type, completed_at")
        .in("content_id", contentIds)
        .eq("status", "SUCCESS")
        .is("deleted_at", null),
      service.from("moa_content_links").select("id, block_id, done_at").in("block_id", blockIds).eq("status", "DONE"),
      service.from("moa_blocks").select("id, data, deleted_at").in("id", blockIds),
    ]);
    // 카드마다 가장 나중에 공개한 연동
    const newest = new Map<string, { id: string; at: string }>();
    for (const r of latest ?? []) {
      if (!r.block_id) continue;
      const cur = newest.get(r.block_id);
      if (!cur || (r.done_at ?? "") > cur.at) newest.set(r.block_id, { id: r.id, at: r.done_at ?? "" });
    }
    const blockOf = new Map((blocks ?? []).map((b) => [b.id, b]));
    const now = Date.now();
    for (const l of withBlock) {
      const block = blockOf.get(l.block_id);
      if (!block || block.deleted_at || newest.get(l.block_id)?.id !== l.id) {
        checked.push(l.id);
        continue;
      }
      const job = (jobs ?? [])
        .filter((j) => j.content_id === l.content_id && j.social_account_id === l.social_account_id)
        .sort((a, b) => (b.completed_at ?? "").localeCompare(a.completed_at ?? ""))[0];
      if (!job) {
        // 게시가 아직 안 끝났다 — 기다린다(오래되면 그만 본다)
        if (now - Date.parse(l.created_at) > STALE_MS) checked.push(l.id);
        continue;
      }
      checked.push(l.id);
      const video = parseVideoLink(job.platform_post_url, { shorts: job.post_type === "SHORTS" });
      if (!video) continue;
      const raw = block.data && typeof block.data === "object" && !Array.isArray(block.data) ? (block.data as Record<string, Json | undefined>) : {};
      if (typeof raw.videoUrl === "string" && raw.videoUrl && raw.videoAuto !== true) continue;
      if (raw.videoUrl === video.url) continue;
      const { error } = await service
        .from("moa_blocks")
        .update({ data: { ...raw, videoUrl: video.url, videoAuto: true } })
        .eq("id", l.block_id);
      if (error) {
        // 다음 확인에서 다시 시도
        checked.pop();
        console.error(`[moa] 영상 링크 채우기 실패 (link=${l.id}):`, error.message);
        continue;
      }
      filled++;
    }
  }
  if (checked.length > 0) {
    await service.from("moa_content_links").update({ video_checked_at: new Date().toISOString() }).in("id", checked);
  }
  return filled;
}

/**
 * 3분 점검 — 게시 결과를 다시 확인해 공개할 차례인 카드를 공개하고(정한 시각 · 워커에서 놓친 것),
 * 게시가 취소 · 삭제된 공개 대기는 정리한다.
 */
export async function sweepPendingLinks(service: Service, deadline: number): Promise<{ applied: number; cancelled: number; videos: number; pageIds: string[] }> {
  const out = { applied: 0, cancelled: 0, videos: 0, pageIds: [] as string[] };
  const { data: pending, error } = await service
    .from("moa_content_links")
    .select("*")
    .eq("status", "PENDING")
    .order("created_at", { ascending: true })
    .limit(200);
  if (error) throw new Error(`공개 대기 조회 실패: ${error.message}`);
  if (!pending?.length) {
    out.videos = await videoSweepSafe(service);
    return out;
  }

  const contentIds = [...new Set(pending.map((l) => l.content_id))];
  const { data: jobs } = await service
    .from("publish_jobs")
    .select("content_id, social_account_id, status, completed_at, deleted_at")
    .in("content_id", contentIds);
  const jobsOf = (l: LinkRow) => (jobs ?? []).filter((j) => j.content_id === l.content_id && j.social_account_id === l.social_account_id && !j.deleted_at);

  const now = Date.now();
  const due: LinkRow[] = [];
  const cancel: string[] = [];
  for (const l of pending) {
    const js = jobsOf(l);
    const success = js.find((j) => j.status === "SUCCESS");
    if (success && !l.posted_at) {
      l.posted_at = success.completed_at ?? new Date().toISOString();
      await service.from("moa_content_links").update({ posted_at: l.posted_at }).eq("id", l.id);
    }
    if (l.reveal !== "NOW" && !success) {
      const live = js.some((j) => j.status !== "CANCELLED");
      const age = now - Date.parse(l.created_at);
      const onlyFailed = js.length > 0 && js.every((j) => j.status === "FAILED" || j.status === "CANCELLED");
      if ((!live && age > ORPHAN_GRACE_MS) || (onlyFailed && age > STALE_MS)) {
        cancel.push(l.id);
        continue;
      }
    }
    if (isDue(l, now)) due.push(l);
  }
  if (cancel.length > 0) {
    await service.from("moa_content_links").update({ status: "CANCELLED", last_error: "게시 작업이 취소 · 삭제됐어요" }).in("id", cancel);
    out.cancelled = cancel.length;
  }
  if (due.length > 0 && Date.now() < deadline) {
    const r = await applyLinks(service, due, deadline);
    out.applied = r.applied;
    out.pageIds = r.pageIds;
  }
  // 방금 공개한 카드까지 영상 링크 확인
  out.videos = await videoSweepSafe(service);
  return out;
}

function videoSweepSafe(service: Service): Promise<number> {
  return sweepVideos(service).catch((err) => {
    console.error("[moa] 영상 링크 점검 실패:", err instanceof Error ? err.message : err);
    return 0;
  });
}

/** 3분 점검 — 공개된 뒤 영상 링크를 아직 확인하지 않은 카드(발행 워커에서 놓친 것 · 게시 대기 중이던 것) (0068) */
async function sweepVideos(service: Service): Promise<number> {
  const { data, error } = await service
    .from("moa_content_links")
    .select("id, content_id, social_account_id, block_id, created_at")
    .eq("status", "DONE")
    .is("video_checked_at", null)
    .gte("created_at", new Date(Date.now() - STALE_MS - 24 * 3_600_000).toISOString())
    .order("created_at", { ascending: true })
    .limit(200);
  if (error) throw new Error(error.message);
  return data?.length ? attachVideos(service, data) : 0;
}
