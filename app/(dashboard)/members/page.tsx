import { redirect } from "next/navigation";
import { MembersPage } from "@/components/members/members-page";
import { getCurrentProfile, getSessionUser } from "@/lib/auth";
import { DEFAULT_ADMIN_EMAIL, type MemberRole, type MemberRow, type MemberStatus } from "@/lib/members";
import { createServiceClient } from "@/lib/supabase/service";

// 사용자 관리(0073) — 가입 승인 · 거절, 관리자 지정. 관리자만 연다.
// 승인 대기 중인 사람은 조직이 없어 RLS로는 안 보이므로, 관리자인지 확인한 뒤 service_role로 읽는다.
export default async function MembersRoute() {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const profile = await getCurrentProfile();
  if (!profile?.organization_id) redirect("/onboarding");
  if (profile.role !== "ADMIN") redirect("/");

  const { data } = await createServiceClient()
    .from("profiles")
    .select("id, email, full_name, role, status, created_at, approved_at, organization_id")
    .order("created_at", { ascending: false });

  const rows: MemberRow[] = (data ?? [])
    // 다른 조직에 남은 승인 사용자는 없지만(단일 공유 워크스페이스), 혹시 있으면 보여 주지 않는다
    .filter((p) => p.status !== "APPROVED" || p.organization_id === profile.organization_id)
    .map((p) => ({
      id: p.id,
      email: p.email,
      name: p.full_name,
      role: p.role as MemberRole,
      status: p.status as MemberStatus,
      createdAt: p.created_at,
      approvedAt: p.approved_at,
      isDefaultAdmin: (p.email ?? "").toLowerCase() === DEFAULT_ADMIN_EMAIL,
      isMe: p.id === user.id,
    }));

  return (
    <main className="space-y-6 p-4 sm:p-6">
      <header>
        <h1 className="text-xl font-bold tracking-[-0.01em]">사용자 관리</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          가입한 사람은 관리자가 승인해야 쓸 수 있어요. 승인하면 매니저로 들어오고, 관리자로 지정하면 가입 승인과 관리자 지정도 할 수 있어요.
        </p>
      </header>
      <MembersPage rows={rows} defaultAdminEmail={DEFAULT_ADMIN_EMAIL} />
    </main>
  );
}
