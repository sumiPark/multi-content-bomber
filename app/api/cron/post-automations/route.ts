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
// 정기 댓글 확인만은 5분 단위 회차(분 % 5 = 0)에 모아서 한다(0076) — 호출 수를 줄여 함수 CPU를 아낀다.
//   0. 정리 (0071) — 발행 상태 맞추기 · 보내는 도중 끊긴 기록을 "확인 필요"로 · 품절 멈춤 상품 몰에 다시 확인 · 재입고된 설정 다시 진행
//   1. 첫 댓글 대기(PENDING) 등록
//   2. 놓친 댓글 찾기 — 5분마다 켜진 게시물 전부 · "이미 달린 댓글에도" 처음 훑기 (틱톡 · 유튜브는 여기가 유일한 입구)
//   3. 미룬 DM · 답글 다시 보내기 (claim_post_automation_events, SKIP LOCKED)
// 인증은 시리즈 댓글 자동화와 같은 Vault 비밀값(verify_episode_replies_cron_secret).

export const maxDuration = 60;

// 60초 제한 안에서 스스로 끝내는 선. 못 한 일은 다음 주기에.
const BUDGET_MS = 45_000;
// 댓글 확인 기준 (0076의 pg_cron 조건과 같이 바꾼다)
//   5분 단위 회차: 4분 넘게 안 본 게시물 전부 — 지난 회차 확인 시각이 몇 초 늦어 5분으로 두면 한 회차를 건너뛴다
//   그 밖의 회차(DM 재시도 등으로 깨움): 6분 넘게 밀린 것만 — 지난 회차에 시간이 모자라 못 본 게시물
const TICK_STALE_MS = 4 * 60_000;
const OVERDUE_MS = 6 * 60_000;
// 확인은 이 선까지만 시작한다 — 남은 시간은 DM · 답글 보내기에 쓴다
const POLL_BUDGET_MS = 35_000;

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
  const onTick = new Date(startedAt).getUTCMinutes() % 5 === 0;
  const staleBefore = new Date(Date.now() - (onTick ? TICK_STALE_MS : OVERDUE_MS)).toISOString();
  const { data: toPoll } = await service
    .from("post_automations")
    .select("*")
    .eq("status", "ACTIVE")
    .is("deleted_at", null)
    .not("platform_post_id", "is", null)
    .or(`last_polled_at.is.null,last_polled_at.lt.${staleBefore},backfill_done_at.is.null`)
    .order("last_polled_at", { ascending: true, nullsFirst: true })
    .limit(200);
  const due = (toPoll ?? []).filter((a) => {
    // backfill_done_at이 비어 있어도 "이미 달린 댓글에도"를 안 골랐고 최근에 확인했으면 건너뛴다
    const recent = a.last_polled_at && a.last_polled_at >= staleBefore;
    const wantsBackfill = (a.config as { period?: { backfill?: boolean } } | null)?.period?.backfill === true && !a.backfill_done_at;
    return !recent || wantsBackfill;
  });
  // 계정끼리는 동시에, 같은 계정의 게시물은 차례로 — 플랫폼 호출 한도는 계정 단위다
  const byAccount = Map.groupBy(due, (a) => a.social_account_id);
  const pollDeadline = startedAt + POLL_BUDGET_MS;
  await Promise.all(
    [...byAccount.values()].map(async (list) => {
      for (const a of list) {
        if (Date.now() > pollDeadline) break;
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
    }),
  );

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
