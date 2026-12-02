import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import type { MemberStatus } from "@/lib/members";

/**
 * React 요청 단위 메모이즈 헬퍼.
 *
 * 한 RSC 렌더 패스(레이아웃 + 자식 페이지)에서 `auth.getUser()`와 profile
 * 조회는 여러 번 호출되는 경우가 잦다. `react.cache`로 감싸면 같은 render
 * scope 안에서는 한 번만 실제로 실행되고, 이후 호출은 같은 promise를 공유한다.
 *
 * Server Action invocation은 별도 scope라 매번 새로 실행되므로 동작에 영향 없음.
 */

export const getServerSupabase = cache(async () => createClient());

export interface SessionUser {
  id: string;
  email: string | null;
}

// 로그인 확인은 getClaims — 토큰 서명을 공개 키(ES256, 모든 요청이 같이 쓰는 캐시)로 서버 안에서 확인해
// 매 화면마다 Auth 서버에 묻던 왕복을 없앤다(2026-12-01 속도 개선). 화면에서 쓰는 값은 id · email뿐이라
// 토큰 안의 값으로 충분하다. 다른 기기에서 로그아웃한 세션은 토큰이 끝날 때(최대 1시간)까지 통과할 수 있다.
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  const supabase = await getServerSupabase();
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (!claims?.sub) return null;
  return { id: claims.sub, email: typeof claims.email === "string" ? claims.email : null };
});

export interface ProfileSummary {
  organization_id: string | null;
  role: "ADMIN" | "MANAGER" | "STAFF";
  status: MemberStatus;
}

// 가입 승인제(0073) — 승인 전 · 거절된 사람은 조직이 없는 것으로 돌려준다.
// 모든 화면이 조직이 없으면 /onboarding(승인 대기 화면)으로 보내고, 액션은 조직 · 권한 확인에서 막힌다.
// DB의 current_org_id()도 승인된 사람만 조직을 돌려줘 RLS가 같이 막는다.
export const getCurrentProfile = cache(async (): Promise<ProfileSummary | null> => {
  const supabase = await getServerSupabase();
  const user = await getSessionUser();
  if (!user) return null;
  const { data } = await supabase
    .from("profiles")
    .select("organization_id, role, status")
    .eq("id", user.id)
    .maybeSingle();
  if (!data) return null;
  const status = data.status as MemberStatus;
  if (status !== "APPROVED") return { organization_id: null, role: "STAFF", status };
  return { organization_id: data.organization_id, role: data.role, status };
});
