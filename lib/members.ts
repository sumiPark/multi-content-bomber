// 가입 승인제(0073) 공용 값. DB 함수 public.default_admin_email()과 같은 주소여야 한다.
export const DEFAULT_ADMIN_EMAIL = "master@cuma.co.kr";

export type MemberRole = "ADMIN" | "MANAGER" | "STAFF";
// REMOVED = 승인됐다가 관리자가 내보낸 사람(0074)
export type MemberStatus = "PENDING" | "APPROVED" | "REJECTED" | "REMOVED";

export interface MemberRow {
  id: string;
  email: string | null;
  name: string | null;
  role: MemberRole;
  status: MemberStatus;
  createdAt: string;
  approvedAt: string | null;
  isDefaultAdmin: boolean;
  isMe: boolean;
}

export const ROLE_LABEL: Record<MemberRole, string> = { ADMIN: "관리자", MANAGER: "매니저", STAFF: "멤버" };
