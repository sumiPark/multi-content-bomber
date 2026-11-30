import type { createServiceClient } from "@/lib/supabase/service";
import type { Database } from "@/types/database";
import { recordHistory } from "./history";
import { isShopCode, refreshProductStatuses, type ProductRef } from "./stock";

// 모아링크 콘텐츠 연동 (0065) — 콘텐츠 생성에서 고른 상품을 계정 모아링크 "최근 소개한 상품" 구역에 공개한다.
//
//   공개 시점  POSTED 게시되면(기본) · NOW 지금 바로 · AT 정한 시각(그때까지 게시가 안 끝났으면 게시된 뒤)
//   공개       같은 상품 카드가 구역에 있으면 다시 켜고(관리자가 꺼 둔 카드도) 맨 위로, 없으면 새로 만든다
//   취소       그 계정 게시 작업이 취소 · 삭제되면 공개하지 않는다
//
// 부르는 곳: 마법사 완료(NOW, 서버 액션) · 발행 성공 직후(lib/post-publish.ts, 발행 워커) · 3분 점검(/api/cron/moa-stock).
// 발행 워커에서 공개한 카드는 공개 페이지 캐시(5분)가 지나면 보인다. 여기서는 발행 결과를 절대 바꾸지 않는다.

type Service = ReturnType<typeof createServiceClient>;
export type LinkRow = Database["public"]["Tables"]["moa_content_links"]["Row"];

const MAX_ATTEMPTS = 10;
// 게시 작업이 없는 공개 대기를 정리하기까지 기다리는 시간(마법사가 작업을 만든 직후의 경합 방지)
const ORPHAN_GRACE_MS = 10 * 60_000;
// 게시가 끝내 실패한 공개 대기를 정리하는 기간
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
    for (const [i, l] of list.entries()) {
      try {
        const surfacedAt = new Date(base - i * 1000).toISOString();
        const { data: existing } = await service
          .from("moa_blocks")
          .select("id")
          .eq("page_id", pageId)
          .eq("kind", "PRODUCT")
          .eq("in_auto_section", true)
          .eq("shop_code", l.shop_code)
          .eq("shop_product_id", l.shop_product_id)
          .is("deleted_at", null)
          .order("surfaced_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        let blockId: string;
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
          blockId = existing.id;
        } else {
          const { data: created, error } = await service
            .from("moa_blocks")
            .insert({
              page_id: pageId,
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
          blockId = created.id;
        }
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
  if (due.length === 0) return 0;
  const r = await applyLinks(service, due);
  return r.applied;
}

/**
 * 3분 점검 — 게시 결과를 다시 확인해 공개할 차례인 카드를 공개하고(정한 시각 · 워커에서 놓친 것),
 * 게시가 취소 · 삭제된 공개 대기는 정리한다.
 */
export async function sweepPendingLinks(service: Service, deadline: number): Promise<{ applied: number; cancelled: number; pageIds: string[] }> {
  const out = { applied: 0, cancelled: 0, pageIds: [] as string[] };
  const { data: pending, error } = await service
    .from("moa_content_links")
    .select("*")
    .eq("status", "PENDING")
    .order("created_at", { ascending: true })
    .limit(200);
  if (error) throw new Error(`공개 대기 조회 실패: ${error.message}`);
  if (!pending?.length) return out;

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
  return out;
}
