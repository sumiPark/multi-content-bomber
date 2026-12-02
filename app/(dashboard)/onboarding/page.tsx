import { redirect } from "next/navigation";
import { signOut } from "@/app/(auth)/actions";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getCurrentProfile, getSessionUser } from "@/lib/auth";

/**
 * 승인 대기 화면 (가입 승인제, 0073).
 *
 * 새 가입자는 관리자가 승인하기 전까지 조직이 없다. 모든 보호 화면이 조직 없는 사용자를 여기로 보낸다.
 * 예전에는 여기서 service_role로 공유 조직에 바로 합류시켰는데(자가치유), 그러면 승인 없이 들어오게 돼서 없앴다.
 * 승인되면 대시보드로 보낸다. 레이아웃은 승인 전 사용자에게 사이드바를 그리지 않는다.
 */
export default async function OnboardingPage() {
  const user = await getSessionUser();
  if (!user) redirect("/login");

  const profile = await getCurrentProfile();
  if (profile?.organization_id) redirect("/");

  const text =
    profile?.status === "REJECTED"
      ? { title: "가입이 승인되지 않았어요", body: "관리자가 가입 신청을 승인하지 않았어요. 필요하면 관리자에게 문의해 주세요." }
      : profile?.status === "REMOVED"
        ? { title: "사용 권한이 없어요", body: "관리자가 이 계정의 사용을 중지했어요. 필요하면 관리자에게 문의해 주세요." }
        : { title: "가입 승인을 기다리고 있어요", body: "관리자가 승인하면 바로 쓸 수 있어요. 승인된 뒤 이 화면을 새로 고치거나 다시 로그인해 주세요." };

  return (
    <main className="flex min-h-svh items-center justify-center px-4 py-12">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>{text.title}</CardTitle>
          <CardDescription>{text.body}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            가입한 이메일 <b className="text-foreground">{user.email ?? "(알 수 없음)"}</b>
          </p>
          <form action={signOut}>
            <Button type="submit" variant="outline" className="w-full">
              로그아웃
            </Button>
          </form>
        </CardContent>
      </Card>
    </main>
  );
}
