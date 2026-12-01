"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { appendPublishHistory } from "@/lib/publish-history";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { triggerPublishRun } from "@/lib/github-dispatch";

// publish_jobs UPDATE/DELETE 정책이 authenticated에 없으므로 서버 액션에서
// service_role 키로 처리한다. 권한 검증은 직접 수행: caller의 organization_id와
// 대상 publish_jobs.content.organization_id가 일치하는지 확인.

const idsSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(100),
});

export type PostingActionResult =
  | { ok: true; affected: number }
  | { ok: false; error: string };

interface AuthOk {
  ok: true;
  userId: string;
  organizationId: string;
  role: string;
}

async function authorize(): Promise<
  AuthOk | { ok: false; error: string }
> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "로그인이 필요합니다." };

  const { data: profile } = await supabase
    .from("profiles")
    .select("organization_id, role")
    .eq("id", user.id)
    .maybeSingle();
  if (!profile?.organization_id) {
    return { ok: false, error: "소속된 조직이 없습니다." };
  }
  // 화면은 관리자 · 매니저에게만 버튼을 보여 준다 — 서버에서도 같은 기준(2026-11-04, 전엔 역할을 읽기만 했다).
  // 처리는 service 키라 RLS가 막아 주지 않는다.
  if (profile.role !== "ADMIN" && profile.role !== "MANAGER") {
    return { ok: false, error: "관리자 · 매니저만 할 수 있어요." };
  }
  return {
    ok: true,
    userId: user.id,
    organizationId: profile.organization_id,
    role: profile.role,
  };
}

interface JobOwnership {
  id: string;
  status: string;
  organization_id: string;
  account_disconnected: boolean;
  content_erased: boolean;
}

async function fetchJobsByIds(ids: string[]): Promise<JobOwnership[]> {
  const service = createServiceClient();
  const { data } = await service
    .from("publish_jobs")
    .select(
      "id, status, contents!inner ( organization_id, metadata ), social_accounts!inner ( disconnected_at )",
    )
    .in("id", ids);
  return (data ?? []).map((r) => ({
    id: r.id,
    status: r.status,
    organization_id: (r.contents as { organization_id: string }).organization_id,
    // 파일과 캡션을 지운 콘텐츠 — 다시 올릴 수 없다
    content_erased: !!(r.contents as { metadata: { erased_at?: string } | null }).metadata?.erased_at,
    account_disconnected:
      (r.social_accounts as { disconnected_at: string | null })
        .disconnected_at !== null,
  }));
}

// 발행에 붙은 댓글 · DM 자동화(0062) 상태를 발행과 같이 바꾼다 — 1분 점검(lib/post-publish.ts)도 맞추지만
// 화면에서 바로 보이게 여기서 먼저. 실패해도 발행 처리는 그대로(점검이 다시 맞춘다).
async function syncAutomations(
  service: ReturnType<typeof createServiceClient>,
  jobIds: string[],
  to: "WAITING" | "CANCELLED",
): Promise<void> {
  if (jobIds.length === 0) return;
  const q = service.from("post_automations");
  const { error } =
    to === "WAITING"
      ? await q
          .update({ status: "WAITING", paused_reason: null })
          .in("publish_job_id", jobIds)
          .eq("status", "PAUSED")
          .in("paused_reason", ["PUBLISH_FAILED", "PUBLISH_CANCELLED"])
          .is("deleted_at", null)
      : await q
          .update({ status: "PAUSED", paused_reason: "PUBLISH_CANCELLED" })
          .in("publish_job_id", jobIds)
          .eq("status", "WAITING")
          .is("deleted_at", null);
  if (error) console.error("[postings] 댓글 · DM 자동화 상태 맞추기 실패:", error.message);
  else revalidatePath("/post-automations");
}

function filterByOrg<T extends { organization_id: string }>(
  rows: T[],
  organizationId: string,
): T[] {
  return rows.filter((r) => r.organization_id === organizationId);
}

export async function retryPostingsAction(
  input: z.infer<typeof idsSchema>,
): Promise<PostingActionResult> {
  const parsed = idsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "잘못된 입력" };

  const auth = await authorize();
  if (!auth.ok) return auth;

  const jobs = await fetchJobsByIds(parsed.data.ids);
  const owned = filterByOrg(jobs, auth.organizationId);
  // 실패 상태만 대상.
  const failedAll = owned.filter((j) => j.status === "FAILED");
  const failed = failedAll.filter((j) => !j.content_erased);
  if (failedAll.length > 0 && failed.length === 0) {
    return { ok: false, error: "파일을 지운 콘텐츠라 다시 올릴 수 없어요." };
  }
  // 연결 해제된 계정은 토큰이 없어 재시도해도 바로 실패한다. 재연결하면 같은 계정 행이
  // 되살아나(disconnected_at NULL) 그때부터 재시도 가능.
  const targets = failed.filter((j) => !j.account_disconnected);
  if (targets.length === 0) {
    return {
      ok: false,
      error:
        failed.length > 0
          ? "연결 해제된 계정의 발행 건이에요. 계정을 다시 연결한 뒤 재시도해주세요."
          : "재시도할 수 있는 항목이 없습니다.",
    };
  }

  const ids = targets.map((t) => t.id);
  const service = createServiceClient();
  const { error } = await service
    .from("publish_jobs")
    .update({
      status: "PENDING",
      last_error: null,
      attempts: 0,
      completed_at: null,
    })
    .in("id", ids);
  if (error) return { ok: false, error: error.message };

  await appendPublishHistory(service, ids, {
    status: "PENDING",
    message: "사용자 재시도 요청",
  });
  // 발행 실패로 멈췄던 자동화는 다시 발행을 기다린다 — 게시되면 시작한다
  await syncAutomations(service, ids, "WAITING");

  // DB row를 PENDING으로 되돌렸으니 곧 처리되어야 한다. GitHub Actions를 즉시 깨워
  // (repository_dispatch) 바로 재시도시킨다. 트리거 실패는 비치명적 — 다음 cron
  // sweep이 ≤30분 내 다시 claim하므로, 상태는 이미 PENDING으로 정상 복구된 상태다.
  revalidatePath("/postings");

  try {
    await triggerPublishRun(`retry:${ids.length}`);
  } catch (dispatchError) {
    console.error("[retryPostingsAction] dispatch 실패:", dispatchError);
    // 상태 복구는 성공했으므로 ok. 즉시성만 손해(다음 sweep에서 처리).
  }

  return { ok: true, affected: ids.length };
}

export async function cancelPostingsAction(
  input: z.infer<typeof idsSchema>,
): Promise<PostingActionResult> {
  const parsed = idsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "잘못된 입력" };

  const auth = await authorize();
  if (!auth.ok) return auth;

  const jobs = await fetchJobsByIds(parsed.data.ids);
  const owned = filterByOrg(jobs, auth.organizationId);
  // 워커가 아직 잡지 않은 건만 — 예약/대기(PENDING)와 재시도 대기(RETRYING).
  // PROCESSING은 워커가 처리 중이라 여기서 CANCELLED로 바꿔도 워커의 결과 기록에 덮인다.
  const targets = owned.filter(
    (j) => j.status === "PENDING" || j.status === "RETRYING",
  );
  if (targets.length === 0) {
    return { ok: false, error: "취소할 수 있는 항목이 없습니다." };
  }

  const ids = targets.map((t) => t.id);
  const service = createServiceClient();
  const nowIso = new Date().toISOString();
  const { data: cancelled, error } = await service
    .from("publish_jobs")
    .update({
      status: "CANCELLED",
      cancelled_at: nowIso,
    })
    .in("id", ids)
    // 조회와 업데이트 사이에 워커가 claim(PROCESSING)해 간 건은 건드리지 않는다.
    .in("status", ["PENDING", "RETRYING"])
    .select("id");
  if (error) return { ok: false, error: error.message };
  const cancelledIds = (cancelled ?? []).map((r) => r.id);
  if (cancelledIds.length === 0) {
    return { ok: false, error: "이미 처리가 시작돼 취소할 수 없습니다." };
  }

  await appendPublishHistory(service, cancelledIds, {
    status: "CANCELLED",
    message: "사용자 발행 취소",
  });
  await syncAutomations(service, cancelledIds, "CANCELLED");

  revalidatePath("/postings");
  return { ok: true, affected: cancelledIds.length };
}

export async function deletePostingsAction(
  input: z.infer<typeof idsSchema>,
): Promise<PostingActionResult> {
  const parsed = idsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "잘못된 입력" };

  const auth = await authorize();
  if (!auth.ok) return auth;

  const jobs = await fetchJobsByIds(parsed.data.ids);
  const owned = filterByOrg(jobs, auth.organizationId);
  if (owned.length === 0) {
    return { ok: false, error: "삭제할 항목이 없습니다." };
  }

  const ids = owned.map((t) => t.id);
  const service = createServiceClient();
  const { error } = await service
    .from("publish_jobs")
    .update({
      deleted_at: new Date().toISOString(),
    })
    .in("id", ids);
  if (error) return { ok: false, error: error.message };

  // 숨긴 예약 · 대기 발행은 워커가 올리지 않는다(claim RPC가 deleted_at을 뺀다) — 붙은 자동화도 발행 취소로 멈춘다
  await syncAutomations(
    service,
    owned.filter((j) => j.status === "PENDING" || j.status === "RETRYING").map((j) => j.id),
    "CANCELLED",
  );

  revalidatePath("/postings");
  return { ok: true, affected: ids.length };
}
