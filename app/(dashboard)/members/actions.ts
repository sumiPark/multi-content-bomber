"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getCurrentProfile, getServerSupabase } from "@/lib/auth";

// 가입 승인 · 거절 · 관리자 지정(0073). 실제 권한 확인은 DB RPC가 한다(호출한 사람이 승인된 관리자인지,
// 기본 관리자의 권한을 낮추지 않는지). 여기서는 화면에 맞는 오류 문구를 먼저 돌려준다.

export type MemberActionResult = { ok: true } | { ok: false; error: string };

const idSchema = z.string().uuid();
const roleSchema = z.enum(["ADMIN", "MANAGER"]);

async function authorize(): Promise<{ ok: true } | { ok: false; error: string }> {
  const profile = await getCurrentProfile();
  if (!profile?.organization_id) return { ok: false, error: "로그인이 필요합니다." };
  if (profile.role !== "ADMIN") return { ok: false, error: "사용자 관리는 관리자만 할 수 있어요." };
  return { ok: true };
}

function done(error: { message: string } | null): MemberActionResult {
  if (error) return { ok: false, error: error.message };
  revalidatePath("/members");
  // 사이드바 승인 대기 뱃지
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function approveMemberAction(userId: string, role: "ADMIN" | "MANAGER" = "MANAGER"): Promise<MemberActionResult> {
  if (!idSchema.safeParse(userId).success || !roleSchema.safeParse(role).success) return { ok: false, error: "잘못된 입력" };
  const auth = await authorize();
  if (!auth.ok) return auth;
  const supabase = await getServerSupabase();
  const { error } = await supabase.rpc("approve_member", { p_user: userId, p_role: role });
  return done(error);
}

export async function rejectMemberAction(userId: string): Promise<MemberActionResult> {
  if (!idSchema.safeParse(userId).success) return { ok: false, error: "잘못된 입력" };
  const auth = await authorize();
  if (!auth.ok) return auth;
  const supabase = await getServerSupabase();
  const { error } = await supabase.rpc("reject_member", { p_user: userId });
  return done(error);
}

// 내보내기(0074) — 조직 · 권한을 잃는다. 만든 콘텐츠 · 발행 이력 · 연결 계정은 그대로 남는다.
export async function removeMemberAction(userId: string): Promise<MemberActionResult> {
  if (!idSchema.safeParse(userId).success) return { ok: false, error: "잘못된 입력" };
  const auth = await authorize();
  if (!auth.ok) return auth;
  const supabase = await getServerSupabase();
  const { error } = await supabase.rpc("remove_member", { p_user: userId });
  return done(error);
}

export async function setMemberRoleAction(userId: string, role: "ADMIN" | "MANAGER"): Promise<MemberActionResult> {
  if (!idSchema.safeParse(userId).success || !roleSchema.safeParse(role).success) return { ok: false, error: "잘못된 입력" };
  const auth = await authorize();
  if (!auth.ok) return auth;
  const supabase = await getServerSupabase();
  const { error } = await supabase.rpc("set_member_role", { p_user: userId, p_role: role });
  return done(error);
}
