import { NextResponse } from "next/server";
import {
  pollAutomation,
  postFirstComment,
  processEvent,
  recoverStuckSending,
  resumeRestockedAutomations,
} from "@/lib/post-automations/server";
import { newStockChecker, recheckSoldOutPaused } from "@/lib/post-automations/stock-check";
import { syncAutomationsWithPublish } from "@/lib/post-publish";
import { createServiceClient } from "@/lib/supabase/service";

// 게시물 댓글 · DM 자동화 (0062) — pg_cron이 1분마다, 할 일이 있을 때만 POST로 부른다.
//   0. 정리 (0071) — 발행 상태 맞추기 · 보내는 도중 끊긴 기록을 "확인 필요"로 · 품절 멈춤 상품 몰에 다시 확인 · 재입고된 설정 다시 진행
//   1. 첫 댓글 대기(PENDING) 등록
//   2. 놓친 댓글 찾기 — 5분 넘게 확인 안 한 켜진 게시물 · "이미 달린 댓글에도" 처음 훑기
//   3. 미룬 DM · 답글 다시 보내기 (claim_post_automation_events, SKIP LOCKED)
// 인증은 시리즈 댓글 자동화와 같은 Vault 비밀값(verify_episode_replies_cron_secret).

export const maxDuration = 60;

// 60초 제한 안에서 스스로 끝내는 선. 못 한 일은 다음 주기에.
const BUDGET_MS = 45_000;
const POLL_EVERY_MS = 5 * 60_000;

export async function POST(request: Request) {
  const startedAt = Date.now();
  const deadline = startedAt + BUDGET_MS;
  const header = request.headers.get("authorization") ?? "";
  const secret = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  if (!secret) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const service = createServiceClient();
  const { data: valid, error: verifyError } = await service.rpc("verify_episode_replies_cron_secret", { p_secret: secret });
  if (verifyError) {
    console.error("[post-automations] 비밀값 확인 실패:", verifyError.message);
    return NextResponse.json({ error: verifyError.message }, { status: 500 });
  }
  if (valid !== true) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const out = {
    publishSync: [] as string[],
    stuckSending: 0,
    stockRecheck: { checked: 0, changed: 0 },
    restocked: 0,
    firstComments: [] as string[],
    polled: 0,
    pollErrors: [] as string[],
    sent: [] as string[],
    errors: [] as string[],
  };

  // 0. 정리 (0071) — 발행 상태와 어긋난 자동화 맞추기 · 보내는 도중 끊긴 기록 · 품절이 풀린 설정 다시 진행.
  //    단계마다 따로 — 하나가 실패해도 아래 발송은 그대로 한다.
  try {
    out.publishSync = await syncAutomationsWithPublish(service, deadline);
  } catch (err) {
    out.errors.push(`발행 상태: ${err instanceof Error ? err.message : String(err)}`.slice(0, 200));
  }
  try {
    out.stuckSending = await recoverStuckSending(service);
  } catch (err) {
    out.errors.push(`끊긴 발송: ${err instanceof Error ? err.message : String(err)}`.slice(0, 200));
  }
  // 품절로 멈춘 상품은 몰에 지금 상태를 묻고(최대 20개 · 10분에 한 번) 다시 판매 중이면 바로 아래에서 켠다(2026-12-03).
  // 몰이 실패하면 이 회차의 DM도 저장된 판매 상태로 판단한다(같은 stock을 쓴다).
  const stock = newStockChecker();
  try {
    out.stockRecheck = await recheckSoldOutPaused(service, stock);
  } catch (err) {
    out.errors.push(`품절 확인: ${err instanceof Error ? err.message : String(err)}`.slice(0, 200));
  }
  try {
    out.restocked = await resumeRestockedAutomations(service);
  } catch (err) {
    out.errors.push(`재입고: ${err instanceof Error ? err.message : String(err)}`.slice(0, 200));
  }

  // 1. 첫 댓글
  const { data: firsts } = await service
    .from("post_automations")
    .select("id")
    .eq("status", "ACTIVE")
    .eq("first_comment_status", "PENDING")
    .not("platform_post_id", "is", null)
    .is("deleted_at", null)
    .limit(10);
  for (const a of firsts ?? []) {
    if (Date.now() > deadline) break;
    out.firstComments.push(await postFirstComment(service, a.id));
  }

  // 2. 놓친 댓글 찾기
  const staleBefore = new Date(Date.now() - POLL_EVERY_MS).toISOString();
  const { data: toPoll } = await service
    .from("post_automations")
    .select("*")
    .eq("status", "ACTIVE")
    .is("deleted_at", null)
    .not("platform_post_id", "is", null)
    .or(`last_polled_at.is.null,last_polled_at.lt.${staleBefore},backfill_done_at.is.null`)
    .order("last_polled_at", { ascending: true, nullsFirst: true })
    .limit(20);
  for (const a of toPoll ?? []) {
    if (Date.now() > deadline) break;
    // backfill_done_at이 비어 있어도 "이미 달린 댓글에도"를 안 골랐고 최근에 확인했으면 건너뛴다
    const recent = a.last_polled_at && a.last_polled_at >= staleBefore;
    const wantsBackfill = (a.config as { period?: { backfill?: boolean } } | null)?.period?.backfill === true && !a.backfill_done_at;
    if (recent && !wantsBackfill) continue;
    try {
      await pollAutomation(service, a);
      out.polled++;
    } catch (err) {
      const msg = (err instanceof Error ? err.message : String(err)).slice(0, 300);
      out.pollErrors.push(`${a.id.slice(0, 8)}: ${msg}`.slice(0, 200));
      // 실패해도 다음 주기에 같은 게시물만 붙잡지 않게 확인 시각은 남긴다. 실패 내용 · 처음 실패한 시각은 화면 알림용(0071)
      const now = new Date().toISOString();
      await service
        .from("post_automations")
        .update({ last_polled_at: now, last_poll_error: msg, last_poll_error_at: a.last_poll_error_at ?? now })
        .eq("id", a.id);
    }
  }

  // 3. 보내기 (새로 찾은 댓글 · 미룬 건 모두 PENDING이라 여기서 한 번에)
  while (Date.now() < deadline) {
    const { data: claimed, error } = await service.rpc("claim_post_automation_events", { p_limit: 10 });
    if (error) {
      console.error("[post-automations] 기록 선점 실패:", error.message);
      break;
    }
    if (!claimed?.length) break;
    for (const ev of claimed) {
      if (Date.now() > deadline) {
        // 못 보낸 건은 잠금을 풀어 다음 주기에
        await service.from("post_automation_events").update({ locked_at: null }).eq("id", ev.id);
        continue;
      }
      try {
        out.sent.push(await processEvent(service, ev.id, { stock }));
      } catch (err) {
        out.sent.push(`오류: ${err instanceof Error ? err.message : String(err)}`.slice(0, 200));
        await service.from("post_automation_events").update({ locked_at: null }).eq("id", ev.id);
      }
    }
    if (claimed.length < 10) break;
  }

  console.log("[post-automations]", JSON.stringify(out));
  return NextResponse.json(out);
}
