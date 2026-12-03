// 콘텐츠 생성 '임시 저장' — 이어서 하기용 마법사 상태 (contents.draft_state, 0033).
// 화면 전용 값이라 서버 로직은 읽지 않는다. 저장된 JSON은 예전 버전일 수 있어 parseDraftState로
// 하나씩 확인해 읽고, 모르는 값은 기본값으로 둔다.

import type { Captions } from "@/lib/ai/caption-generator";
import type { ValidationResult } from "@/lib/upload/validation";

export type DraftCaptionMode = "ai" | "manual";
export type DraftScheduleMode = "now" | "scheduled";

export interface WizardDraftState {
  /** 저장할 때 있던 단계 — 이어서 하면 이 단계로 연다(3~5). */
  step: number;
  accountIds: string[];
  captionMode: DraftCaptionMode;
  presetId: string;
  description: string;
  scheduleMode: DraftScheduleMode;
  scheduledAt: string;
  seriesChoice: Record<string, string>;
  replyChoice: Record<string, boolean>;
  /** 캡션 분석에 쓴 경로(영상이면 첫 프레임 썸네일). 다시 쓰기 · 다른 스타일에 필요. */
  analyzePaths: string[];
  /** 저장할 때의 미디어 검증 결과 — 이어서 할 땐 원본 파일이 없어 다시 검증할 수 없다. */
  validation: ValidationResult | null;
  /** 인스타 비율 밖 사진을 발행 때 잘라 올리는 데 동의했는지(2026-11-20). 예전 임시 저장엔 없다. */
  igAutoFit?: boolean;
  /**
   * 상품 · 댓글 단계에서 고른 상품 · 모아링크 카드 공개 · 댓글 자동화 설정(2026-12-03부터 저장).
   * 모양은 마법사 쪽(moa-link-box.tsx parseMoaLink · automation-box.tsx parseAutomations)이 확인해 읽는다.
   */
  moaLink?: unknown;
  automations?: unknown;
}

/** 이어서 하기로 마법사를 열 때 넘기는 값 (upload/page.tsx가 만든다). */
export interface WizardDraft {
  contentId: string;
  /** TEXT = 사진 · 영상 없는 스레드 글(0058). */
  mediaType: "IMAGE" | "VIDEO" | "TEXT";
  mediaPaths: string[];
  metadata: Record<string, unknown>;
  captions: Captions;
  savedAt: string;
  draftSavedAt: string;
  thumbnailUrls: string[];
  /** 영상의 표지 미리 보기 — 따로 올린 표지 이미지, 없으면 고른 장면(cover_path). 둘 다 없으면 null */
  coverUrl: string | null;
  internalTitle: string;
  state: WizardDraftState;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const strArray = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

function strRecord(v: unknown): Record<string, string> {
  if (!isRecord(v)) return {};
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v)) if (typeof x === "string") out[k] = x;
  return out;
}

function boolRecord(v: unknown): Record<string, boolean> {
  if (!isRecord(v)) return {};
  const out: Record<string, boolean> = {};
  for (const [k, x] of Object.entries(v)) if (typeof x === "boolean") out[k] = x;
  return out;
}

function parseValidation(v: unknown): ValidationResult | null {
  if (!isRecord(v) || typeof v.ok !== "boolean" || !Array.isArray(v.perPlatform)) {
    return null;
  }
  return v as unknown as ValidationResult;
}

export function parseDraftState(raw: unknown): WizardDraftState | null {
  if (!isRecord(raw)) return null;
  const step = typeof raw.step === "number" ? Math.round(raw.step) : 3;
  return {
    // 마법사 5단계: 계정 → 사진 · 영상 → 캡션 → 상품 · 댓글 → 확인 · 올리기(2026-12-03).
    // 예전 4단계 저장분(확인 · 올리기)은 모아링크 · 자동화가 없어 상품 · 댓글부터 다시 연다
    step: Math.min(5, Math.max(3, step)),
    accountIds: strArray(raw.accountIds),
    captionMode: raw.captionMode === "manual" ? "manual" : "ai",
    presetId: typeof raw.presetId === "string" ? raw.presetId : "",
    description: typeof raw.description === "string" ? raw.description : "",
    scheduleMode: raw.scheduleMode === "scheduled" ? "scheduled" : "now",
    scheduledAt: typeof raw.scheduledAt === "string" ? raw.scheduledAt : "",
    seriesChoice: strRecord(raw.seriesChoice),
    replyChoice: boolRecord(raw.replyChoice),
    analyzePaths: strArray(raw.analyzePaths),
    validation: parseValidation(raw.validation),
    // 예전엔 이 값을 읽지 않아 이어서 하면 잘라 올리기 동의가 빠졌다(2026-12-03)
    ...(typeof raw.igAutoFit === "boolean" ? { igAutoFit: raw.igAutoFit } : {}),
    moaLink: raw.moaLink,
    automations: raw.automations,
  };
}
