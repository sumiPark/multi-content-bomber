// 댓글 · DM 자동화 화면이 서버 페이지에서 받는 데이터 형태.
import type { ProductOption } from "@/app/(dashboard)/post-automations/actions";
import type { AutomationConfig } from "@/lib/post-automations/config";

export type AutomationStatus = "WAITING" | "ACTIVE" | "PAUSED" | "ENDED";
// PUBLISH_CANCELLED = 발행 취소 · 숨김, POST_UNKNOWN = 틱톡이 게시물 번호를 주지 않음 (0071)
export type PausedReason = "MANUAL" | "SOLDOUT" | "ACCOUNT" | "PUBLISH_FAILED" | "PUBLISH_CANCELLED" | "POST_UNKNOWN";
export type FirstCommentStatus = "NONE" | "PENDING" | "SENT" | "FAILED";
export type AutomationSource = "MENU" | "WIZARD" | "SHOOT";

/** 설정 하나의 누적 집계 (post_automation_events · post_automation_links) */
export interface AutomationStats {
  /** 활동 기록 전체 (건너뛴 것 포함) */
  total: number;
  /** 반응 대상 — 건너뛴 이유(skip_reason)가 없는 기록 */
  target: number;
  dmSent: number;
  replySent: number;
  /** DM 결과 모름(UNKNOWN) — 사람 확인 필요 */
  unknown: number;
  /** DM · 답글 · 두 번째 DM 중 하나라도 실패 */
  failed: number;
  skipped: number;
  /** DM 버튼 클릭 합계 (MCB 주소로 집계) */
  clicks: number;
}

export type ProductView = ProductOption;

export interface AutomationView {
  id: string;
  status: AutomationStatus;
  pausedReason: PausedReason | null;
  platformPostId: string | null;
  permalink: string | null;
  caption: string | null;
  /** 게시물 표지 — 콘텐츠 생성에서 켠 자동화만(콘텐츠 표지 서명 주소). 없으면 상품 사진을 보여 준다 */
  thumbUrl: string | null;
  postedAt: string | null;
  startsAt: string | null;
  endsAt: string | null;
  createdAt: string;
  productId: string | null;
  publishJobId: string | null;
  contentId: string | null;
  source: AutomationSource;
  config: AutomationConfig;
  firstStatus: FirstCommentStatus;
  firstAt: string | null;
  firstError: string | null;
  /** 5분 점검이 댓글을 못 읽은 이유 · 처음 실패한 시각 (0071, 성공하면 비워진다) */
  pollError: string | null;
  pollErrorAt: string | null;
  /** 점검 실패가 15분 넘게 이어져 알려야 하는지 — 서버 페이지가 정한다(화면이 그릴 때 시각을 읽지 않게) */
  pollAlert: boolean;
  stats: AutomationStats;
}

/** 점검 실패를 알릴 만큼 이어졌는지 — 한두 번 실패(잠깐의 한도 등)는 다음 점검에서 풀리니 15분 넘게 이어질 때만 */
export const POLL_ERROR_ALERT_MS = 15 * 60_000;
export const pollErrorAlert = (a: Pick<AutomationView, "status" | "pollError" | "pollErrorAt">, now = Date.now()) =>
  a.status === "ACTIVE" && !!a.pollError && !!a.pollErrorAt && now - new Date(a.pollErrorAt).getTime() > POLL_ERROR_ALERT_MS;

export interface TemplateView {
  id: string;
  name: string;
  config: AutomationConfig;
}

export type AutomationPlatformView = "INSTAGRAM" | "YOUTUBE" | "TIKTOK";

/** 화면에 보일 계정 이름 — 인스타는 @아이디, 유튜브 · 틱톡은 이름 그대로 */
export function accountLabel(platform: AutomationPlatformView, name: string | null): string {
  if (platform === "INSTAGRAM") return `@${(name ?? "이름 없음").replace(/^@/, "")}`;
  return name ?? "이름 없음";
}

export const PLATFORM_NAME: Record<AutomationPlatformView, string> = { INSTAGRAM: "인스타", YOUTUBE: "유튜브", TIKTOK: "틱톡" };

export interface AccountView {
  id: string;
  name: string | null;
  platform: AutomationPlatformView;
  isActive: boolean;
  /** 유튜브 · 틱톡 — 댓글 권한 없이 연결돼 다시 연결해야 하는지 */
  needsCommentScope: boolean;
  /** 진행 중 탭(ACTIVE · PAUSED · WAITING) 설정 수 */
  liveCount: number;
}
