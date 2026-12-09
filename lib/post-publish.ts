// 발행이 끝난 뒤 이어서 할 일 — 발행 워커(worker/processors/publish-processor.ts)가 한 곳에서 부른다.
// 게시는 이미 끝났으므로 여기서 무엇이 실패해도 발행 결과(SUCCESS)는 그대로 둔다(던지지 않는다).
//
//   runAfterPublish   발행 성공 — 모아링크에 "게시되면" 공개할 상품 카드를 공개하고(0065),
//                     콘텐츠 생성에서 켜 둔 댓글 · DM 자동화(WAITING)를 시작해 첫 댓글을 단다. 단계마다 따로 try/catch
//   runAfterPublishFailed  최종 실패 — 기다리던 자동화를 "발행 실패로 멈춤"으로
//   syncAutomationsWithPublish  1분 점검(/api/cron/post-automations)이 부른다 — 발행 상태와 어긋난 자동화를 맞춘다(0071).
//                     다시 시도로 게시됨 → 시작 · 다시 시도 대기 → 발행 기다림 · 취소 · 숨김 → 멈춤 · 시작 처리 실패 → 다시 시작
//
// 시리즈 회차 기록(recordSeriesEpisode)은 아직 publish-processor 안에 있다. 옮길 때 이 파일로 모은다.
import type { createServiceClient } from "@/lib/supabase/service";
import { revealForPublishedJob } from "@/lib/moa/content-links";
import { periodEnd, postedCaption } from "@/lib/post-automations/config";
import { parseConfig, postFirstComment } from "@/lib/post-automations/server";
import type { Json } from "@/types/database";

type Service = ReturnType<typeof createServiceClient>;

export interface PublishedContext {
  publishJobId: string;
  socialAccountId: string;
  platformPostId: string;
  platformPostUrl: string;
}

/** 발행 때문에 멈춘 이유 — 발행 상태가 바뀌면 다시 기다리거나 시작한다 */
export const PUBLISH_PAUSE_REASONS = ["PUBLISH_FAILED", "PUBLISH_CANCELLED"] as const;

export async function runAfterPublish(service: Service, ctx: PublishedContext): Promise<void> {
  // 모아링크 콘텐츠 연동(0065) — 게시되면 공개할 상품 카드를 공개한다. 실패하면 3분 점검이 다시 시도한다.
  // 첫 댓글보다 먼저 — 카드가 생겨야 상품 번호(0069)가 붙고, 첫 댓글에 "#N 검색" 줄이 들어간다.
  try {
    const applied = await revealForPublishedJob(service, ctx.publishJobId);
    if (applied > 0) console.log(`[post-publish] 모아링크 카드 ${applied}개 공개 (job=${ctx.publishJobId})`);
  } catch (err) {
    console.error(
      `[post-publish] 모아링크 카드 공개 실패 — 발행은 완료, 3분 점검이 다시 시도 (job=${ctx.publishJobId}):`,
      err instanceof Error ? err.message : err,
    );
  }
  try {
    await startWaitingAutomations(service, ctx);
  } catch (err) {
    // 1분 점검(syncAutomationsWithPublish)이 2분 뒤 다시 시작한다
    console.error(
      `[post-publish] 댓글 · DM 자동화 시작 실패 — 발행은 완료, 1분 점검이 다시 시도 (job=${ctx.publishJobId}):`,
      err instanceof Error ? err.message : err,
    );
  }
}

export async function runAfterPublishFailed(service: Service, publishJobId: string): Promise<void> {
  try {
    await service
      .from("post_automations")
      .update({ status: "PAUSED", paused_reason: "PUBLISH_FAILED" })
      .eq("publish_job_id", publishJobId)
      .eq("status", "WAITING");
  } catch (err) {
    console.error(`[post-publish] 자동화 멈춤 기록 실패 (job=${publishJobId}):`, err instanceof Error ? err.message : err);
  }
}

async function startWaitingAutomations(service: Service, ctx: PublishedContext) {
  // 발행 기다림 + 발행 실패 · 취소로 멈춘 것(다시 시도해 게시된 경우)
  const { data: rows, error } = await service
    .from("post_automations")
    .select("id, status, platform, config")
    .eq("publish_job_id", ctx.publishJobId)
    .is("deleted_at", null)
    .or(`status.eq.WAITING,and(status.eq.PAUSED,paused_reason.in.(${PUBLISH_PAUSE_REASONS.join(",")}))`);
  if (error) throw new Error(`자동화 조회 실패: ${error.message}`);
  for (const row of rows ?? []) {
    const r = await startAutomationForPost(service, row, ctx);
    console.log(`[post-publish] 댓글 · DM 자동화 (automation=${row.id}) → ${r}`);
  }
}

interface StartableRow {
  id: string;
  status: string;
  platform: string;
  config: Json;
}

/**
 * 게시된 게시물에 자동화를 시작한다 — 발행 기다림 · 발행 실패 · 취소로 멈춘 설정만(status로 다시 확인해 한 번만).
 * 시작하면 첫 댓글을 바로 단다. 실패하면 FAILED로 남고 화면에서 다시 시도한다.
 */
export async function startAutomationForPost(
  service: Service,
  row: StartableRow,
  post: { platformPostId: string; platformPostUrl: string | null },
): Promise<string> {
  const now = new Date();
  // 틱톡이 게시물 번호를 끝내 주지 않으면 발행 요청 번호뿐이라 댓글을 읽을 수 없다(lib/platforms/tiktok.ts).
  // 멈춰 두고 화면에서 "게시물에 켜기"로 그 영상을 골라 다시 켜게 한다.
  if (row.platform === "TIKTOK" && !/\/video\/\d+/.test(post.platformPostUrl ?? "")) {
    await service.from("post_automations").update({ status: "PAUSED", paused_reason: "POST_UNKNOWN" }).eq("id", row.id).eq("status", row.status);
    return "틱톡 게시물 번호를 받지 못해 멈춤";
  }
  const cfg = parseConfig(row.config);
  // 화면 제목에 쓸 캡션 — 콘텐츠의 그 플랫폼 캡션(2026-12-09). 못 읽어도 시작은 그대로 한다.
  let caption: string | null = null;
  try {
    const { data: a } = await service.from("post_automations").select("content_id").eq("id", row.id).maybeSingle();
    if (a?.content_id) {
      const { data: c } = await service.from("contents").select("ai_captions").eq("id", a.content_id).maybeSingle();
      caption = postedCaption(c?.ai_captions, row.platform)?.slice(0, 500) ?? null;
    }
  } catch {
    caption = null;
  }
  const { data, error } = await service
    .from("post_automations")
    .update({
      status: "ACTIVE",
      paused_reason: null,
      platform_post_id: post.platformPostId,
      post_permalink: post.platformPostUrl || null,
      post_posted_at: now.toISOString(),
      ...(caption ? { post_caption: caption } : {}),
      starts_at: now.toISOString(),
      ends_at: periodEnd(cfg, now)?.toISOString() ?? null, // 기간 제한 없음이면 끝나는 때 없음
      first_comment_status: cfg.first.on && cfg.first.text.trim() ? "PENDING" : "NONE",
    })
    .eq("id", row.id)
    .eq("status", row.status)
    .select("id");
  if (error) {
    // 같은 게시물에 이미 켜진 설정이 있으면(메뉴에서 먼저 켬) 유니크 인덱스에 걸린다 — 그 설정을 남기고 이건 지운다.
    if (error.code === "23505") {
      await service.from("post_automations").update({ deleted_at: now.toISOString() }).eq("id", row.id);
      return "같은 게시물에 이미 켜진 설정이 있어 이 설정은 지움";
    }
    throw new Error(`자동화 시작 실패: ${error.message}`);
  }
  if (!data?.length) return "이미 처리됨";
  return await postFirstComment(service, row.id);
}

/** 1분 점검 — 발행 상태와 어긋난 자동화를 맞춘다. 기준은 DB 함수(0071)와 같다. */
export async function syncAutomationsWithPublish(service: Service, deadline: number): Promise<string[]> {
  const { data: targets, error } = await service.rpc("post_automation_publish_targets", { p_limit: 20 });
  if (error) throw new Error(`발행 상태 확인 실패: ${error.message}`);
  const out: string[] = [];
  for (const t of targets ?? []) {
    if (Date.now() > deadline) break;
    const tag = t.automation_id.slice(0, 8);
    try {
      if (t.job_status === "SUCCESS" && t.platform_post_id) {
        const r = await startAutomationForPost(
          service,
          { id: t.automation_id, status: t.automation_status, platform: t.platform, config: t.config },
          { platformPostId: t.platform_post_id, platformPostUrl: t.platform_post_url },
        );
        out.push(`${tag}: ${r}`);
        continue;
      }
      const live = !t.job_deleted && (t.job_status === "PENDING" || t.job_status === "RETRYING" || t.job_status === "PROCESSING");
      if (live) {
        await service
          .from("post_automations")
          .update({ status: "WAITING", paused_reason: null })
          .eq("id", t.automation_id)
          .eq("status", "PAUSED");
        out.push(`${tag}: 다시 발행 기다림`);
        continue;
      }
      const reason = t.job_status === "FAILED" && !t.job_deleted ? "PUBLISH_FAILED" : "PUBLISH_CANCELLED";
      await service
        .from("post_automations")
        .update({ status: "PAUSED", paused_reason: reason })
        .eq("id", t.automation_id)
        .eq("status", t.automation_status);
      out.push(`${tag}: ${reason === "PUBLISH_FAILED" ? "발행 실패" : "발행 취소"}로 멈춤`);
    } catch (err) {
      out.push(`${tag}: 오류 ${err instanceof Error ? err.message : String(err)}`.slice(0, 200));
    }
  }
  return out;
}
