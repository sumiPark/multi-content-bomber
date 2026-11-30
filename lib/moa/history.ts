import type { createServiceClient } from "@/lib/supabase/service";
import type { Database, Json } from "@/types/database";

// 모아링크 변경 이력 (0064) — 바꾸기 직전 페이지 · 블록 상태를 남긴다. 되돌리기는 그 상태로 돌아간다.
// 서버 액션(사람)과 콘텐츠 연동(발행 워커 · cron, actor 없음)이 같이 쓴다.

type Service = ReturnType<typeof createServiceClient>;

export const PAGE_RESTORE_FIELDS = ["title", "bio", "avatar_url", "theme", "hide_sold_out", "auto_limit", "notice_text", "notice_url"] as const;

export interface Snapshot {
  page: Partial<Database["public"]["Tables"]["moa_pages"]["Row"]>;
  blocks: Database["public"]["Tables"]["moa_blocks"]["Row"][];
}

export async function takeSnapshot(service: Service, pageId: string): Promise<Snapshot> {
  const [{ data: page }, { data: blocks }] = await Promise.all([
    service.from("moa_pages").select(PAGE_RESTORE_FIELDS.join(", ")).eq("id", pageId).single(),
    service.from("moa_blocks").select("*").eq("page_id", pageId).is("deleted_at", null),
  ]);
  return { page: (page ?? {}) as Snapshot["page"], blocks: blocks ?? [] };
}

/** 바꾸기 전에 부른다. 이력 저장이 실패해도 원래 작업은 막지 않는다. */
export async function recordHistory(
  service: Service,
  who: { organizationId: string; userId: string | null },
  pageIds: string[],
  action: string,
  summary: string,
) {
  for (const pageId of new Set(pageIds)) {
    try {
      const snapshot = await takeSnapshot(service, pageId);
      const { error } = await service.from("moa_history").insert({
        page_id: pageId,
        organization_id: who.organizationId,
        actor: who.userId,
        action,
        summary: summary.slice(0, 200),
        snapshot: snapshot as unknown as Json,
      });
      if (error) console.error("[moa] 변경 이력 저장 실패:", error.message);
    } catch (err) {
      console.error("[moa] 변경 이력 저장 실패:", err);
    }
  }
}
