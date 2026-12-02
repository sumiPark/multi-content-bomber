import { SidebarShell } from "@/components/layout/sidebar-shell";
import { getCurrentProfile, getServerSupabase, getSessionUser } from "@/lib/auth";
import { isConfirmDue } from "@/lib/automation/deadline";
import { kstDate } from "@/lib/automation/time";
import { AUTO_CONTENT_PAUSED } from "@/lib/paused";
import { createServiceClient } from "@/lib/supabase/service";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await getSessionUser();

  // No user yet (e.g. mid-redirect from a protected page) — render bare.
  if (!user) return <>{children}</>;

  // 승인 전 · 거절된 사람(0073)은 메뉴 없이 승인 대기 화면만 본다
  const profile = await getCurrentProfile();
  if (!profile?.organization_id) return <>{children}</>;

  const [failedJobCount, confirmDueCount, org, profileScoredAt, automationAlertCount, pendingMemberCount] = await Promise.all([
    loadFailedJobCount(),
    loadConfirmDueCount(),
    loadOrganization(),
    loadProfileScoredAt(),
    loadAutomationAlertCount(),
    profile.role === "ADMIN" ? loadPendingMemberCount() : Promise.resolve(0),
  ]);

  return (
    <SidebarShell
      userEmail={user.email ?? null}
      failedJobCount={failedJobCount}
      confirmDueCount={confirmDueCount}
      orgName={org?.name ?? null}
      role={org?.role ?? null}
      analyticsUpdatedAt={profileScoredAt}
      automationAlertCount={automationAlertCount}
      pendingMemberCount={pendingMemberCount}
    >
      {children}
    </SidebarShell>
  );
}

// 사이드바 "AI 자동 업로드" 뱃지 — 올리기 2시간 안인데 아직 상품 확인을 안 한 칸. 읽다 실패해도 화면은 그대로.
async function loadConfirmDueCount(): Promise<number> {
  // 일시 중지(lib/paused.ts) 중엔 메뉴가 숨어 있어 셀 필요가 없다
  if (AUTO_CONTENT_PAUSED) return 0;
  const profile = await getCurrentProfile();
  if (!profile?.organization_id) return 0;
  const supabase = await getServerSupabase();
  const { data } = await supabase
    .from("content_plans")
    .select("slot_date, slot_time")
    .eq("track", "B")
    .eq("status", "PROPOSED")
    .in("slot_date", [kstDate(0), kstDate(1)]);
  return (data ?? []).filter((p) => isConfirmDue(p.slot_date as string, p.slot_time as string)).length;
}

// 사이드바 "배포 관리" 빨간 뱃지에 표시할 미처리 실패 건수.
// RLS가 organization scope를 강제하므로 조직 외 데이터는 자동 제외된다.
async function loadFailedJobCount(): Promise<number> {
  const profile = await getCurrentProfile();
  if (!profile?.organization_id) return 0;

  const supabase = await getServerSupabase();
  // 대시보드 · 배포 관리와 같은 기준(최근 90일) — 전체를 세면 눌러 들어가도 안 보이는 옛 실패까지 셌다
  const { count } = await supabase
    .from("publish_jobs")
    .select("id", { count: "exact", head: true })
    .eq("status", "FAILED")
    .is("deleted_at", null)
    .gte("created_at", new Date(Date.now() - 90 * 86_400_000).toISOString());

  return count ?? 0;
}

// 사이드바 "댓글 · DM 자동화" 뱃지 — 사람이 볼 일: DM이 갔는지 확인 필요 · 품절 · 연결 · 발행 실패 · 게시물 확인 안 됨으로 멈춤 ·
// 첫 댓글 실패 · 15분 넘게 새 댓글을 못 읽음(0071). 사람이 끈 것 · 발행을 직접 취소한 것은 세지 않는다.
// 연결 해제한 계정은 화면에 안 나와서 뺀다. 읽다 실패하면 뱃지 없음.
async function loadAutomationAlertCount(): Promise<number> {
  const profile = await getCurrentProfile();
  if (!profile?.organization_id) return 0;
  const supabase = await getServerSupabase();
  const since = new Date(Date.now() - 15 * 60_000).toISOString();
  const [autos, unknown] = await Promise.all([
    supabase
      .from("post_automations")
      .select("id, social_accounts!inner(disconnected_at)", { count: "exact", head: true })
      .is("deleted_at", null)
      .is("social_accounts.disconnected_at", null)
      .neq("status", "ENDED")
      .or(
        `and(status.eq.PAUSED,paused_reason.in.(SOLDOUT,ACCOUNT,PUBLISH_FAILED,POST_UNKNOWN)),first_comment_status.eq.FAILED,and(status.eq.ACTIVE,last_poll_error_at.lt.${since})`,
      ),
    supabase
      .from("post_automation_events")
      .select("id, social_accounts!inner(disconnected_at)", { count: "exact", head: true })
      .eq("dm_status", "UNKNOWN")
      .is("social_accounts.disconnected_at", null),
  ]);
  return (autos.count ?? 0) + (unknown.count ?? 0);
}

// 사이드바 "분석" 새 결과 점 — 가장 최근 프로필 채점이 끝난 시각(0034). 못 읽으면 점 없음.
async function loadProfileScoredAt(): Promise<string | null> {
  const profile = await getCurrentProfile();
  if (!profile?.organization_id) return null;
  const supabase = await getServerSupabase();
  const { data } = await supabase
    .from("profile_reviews")
    .select("finished_at")
    .eq("status", "DONE")
    .not("finished_at", "is", null)
    .order("finished_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data?.finished_at ?? null;
}

// 사이드바 "사용자 관리" 뱃지 — 승인을 기다리는 가입 신청 수(관리자에게만). 대기 중인 사람은 조직이 없어
// RLS로는 안 보여서 service_role로 센다(호출 전에 관리자인지 확인했다). 못 읽으면 뱃지 없음.
async function loadPendingMemberCount(): Promise<number> {
  const { count } = await createServiceClient()
    .from("profiles")
    .select("id", { count: "exact", head: true })
    .eq("status", "PENDING");
  return count ?? 0;
}

// 사이드바 조직 카드(조직 이름 + 내 역할). 못 읽어도 화면은 그대로 뜬다.
async function loadOrganization(): Promise<{ name: string | null; role: string } | null> {
  const profile = await getCurrentProfile();
  if (!profile) return null;
  if (!profile.organization_id) return { name: null, role: profile.role };
  const supabase = await getServerSupabase();
  const { data } = await supabase.from("organizations").select("name").eq("id", profile.organization_id).maybeSingle();
  return { name: data?.name ?? null, role: profile.role };
}
