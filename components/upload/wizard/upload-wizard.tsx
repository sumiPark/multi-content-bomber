"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  CalendarCheck,
  Check,
  CircleAlert,
  CircleCheck,
  Film,
  ImageIcon,
  Info,
  OctagonAlert,
  Pencil,
  RefreshCw,
  Save,
  Send,
  Sparkles,
} from "lucide-react";
import {
  CaptionResult,
  type CaptionResultHandle,
} from "@/components/ai/caption-result";
import { ImageDropzone } from "@/components/upload/image-dropzone";
import { VideoDropzone } from "@/components/upload/video-dropzone";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Label } from "@/components/ui/label";
import { PlatformIcon } from "@/components/ui/platform-icon";
import { RelativeTime } from "@/components/ui/relative-time";
import { Segmented } from "@/components/ui/segmented";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  clearDraftAction,
  createBlankContentAction,
  createPublishJobsAction,
  generateCaptionsAction,
  regenerateCaptionsAction,
  saveDraftAction,
  updateCaptionsAction,
  type CreateBlankContentResult,
  type GenerateCaptionsResult,
  type RegenerateCaptionsResult,
} from "@/app/(dashboard)/actions";
import type { Captions } from "@/lib/ai/caption-generator";
import type { ContentPlatform as Platform } from "@/lib/platforms";
import {
  describeRatio,
  igAutoFitAllowed,
  igFeedCrop,
  type CropRect,
} from "@/lib/platforms/instagram-aspect";
import { TEXT_ONLY_PLATFORMS } from "@/lib/platforms/types";
import type { WizardDraft, WizardDraftState } from "@/lib/upload/draft";
import { uploadMedia, uploadOne } from "@/lib/storage/upload";
import { isVideoFile } from "@/lib/upload/media-kind";
import { previewUrlOf } from "@/lib/upload/preview-url";
import {
  extractImageMeta,
  extractVideoMeta,
} from "@/lib/upload/extract-meta";
import {
  validateMedia,
  type MediaItem,
  type PlatformVerdict,
  type ValidationResult,
} from "@/lib/upload/validation";
import { extractFirstFrame } from "@/lib/video/extract-frame";
import { linkContentToMoa, reloadMoaWizardPages } from "@/app/(dashboard)/moa/actions";
import { toast } from "@/components/ui/toast";
import type { TemplateView } from "@/components/post-automations/types";
import { automationTargets, hasAutomatable, parseAutomations, type WizardAutomations } from "./automation-box";
import { LinkStep, unfinishedAutomations } from "./link-step";
import {
  moaTargetAccounts,
  parseMoaLink,
  type MoaLinkState,
  type MoaWizardPage,
} from "./moa-link-box";
import { StepIndicator } from "./step-indicator";

const STEPS = [
  { key: 1, label: "계정 고르기", description: "올릴 계정을 고르세요. 그룹마다 한 번에 고를 수 있어요." },
  { key: 2, label: "사진 · 영상", description: "계정마다 올릴 수 있는 형식인지 바로 확인해요." },
  { key: 3, label: "캡션 쓰기", description: "플랫폼마다 글자 수 · 해시태그 규칙에 맞춰 따로 써요." },
  // 상품 · 모아링크 · 댓글 자동화 · 시리즈는 마지막 단계에 섞여 헷갈려 따로 뺐다(사용자 결정, 2026-12-03, DESIGN.md 7장).
  // 모아링크 · 자동화를 못 쓰는 역할이고 시리즈도 없으면 이 단계를 건너뛴다.
  { key: 4, label: "상품 · 댓글", description: "모아링크 카드 · 댓글 자동화 · 시리즈를 정해요." },
  // 미리 보기는 입력이 없는 단계라 올릴 시각과 합쳤다 — 클릭 한 번 줄임(사용자 요청, 2026-12-03)
  { key: 5, label: "확인 · 올리기", description: "계정마다 어떻게 보일지 확인하고, 바로 올리거나 시각을 정하세요." },
];
const LINK_STEP = 4;
const LAST_STEP = STEPS.length;

const PLATFORM_LABEL: Record<Platform, string> = {
  INSTAGRAM: "인스타그램",
  YOUTUBE: "유튜브",
  TIKTOK: "틱톡",
  THREADS: "스레드",
};

interface SocialAccountSummary {
  id: string;
  platform: Platform;
  display_name: string | null;
  is_active: boolean;
  token_expires_at: string | null;
  group_id: string | null;
}

interface AccountGroupSummary {
  id: string;
  name: string;
  color: string;
}

interface PresetSummary {
  id: string;
  name: string;
  description: string | null;
}

// 시리즈 댓글 자동화(0017) — 인스타 계정의 시리즈. 고르면 발행 성공 시 다음 회차로 기록된다.
interface SeriesOption {
  id: string;
  name: string;
  socialAccountId: string;
  nextEpisodeNo: number;
  // 이 시리즈에 아직 안 올라간 예약 수 — 다음 화 번호에 이미 더해져 있다
  pendingCount: number;
}

interface UploadWizardProps {
  organizationId: string;
  userId: string;
  socialAccounts: SocialAccountSummary[];
  accountGroups: AccountGroupSummary[];
  presets: PresetSummary[];
  seriesOptions?: SeriesOption[];
  /** 보관함에서 '이어서 하기'로 열었을 때 임시 저장한 상태 (0033). */
  initialDraft?: WizardDraft | null;
  /** 모아링크 콘텐츠 연동(0065) — 계정 id → 그 계정 모아링크 페이지. 관리자 · 매니저가 아니면 null(칸을 숨김). */
  moaPages?: Record<string, MoaWizardPage> | null;
  /** 댓글 · DM 자동화(0062) 템플릿. 관리자 · 매니저가 아니면 null(칸을 숨김). */
  automationTemplates?: TemplateView[] | null;
}

// 이어서 할 땐 원본 파일이 없어 다시 검증할 수 없다 — 저장할 때의 검증 결과를 지금 고른 플랫폼만큼
// 다시 쓴다. 저장 뒤 새로 고른 플랫폼이 있으면 결과가 없으니 null(사진 · 영상을 다시 올려야 한다).
function restoredValidationFor(
  snapshot: ValidationResult | null,
  platforms: Platform[],
): ValidationResult | null {
  if (!snapshot || platforms.length === 0) return null;
  const perPlatform = platforms.map((p) =>
    snapshot.perPlatform.find((v) => v.platform === p),
  );
  if (perPlatform.some((v) => !v)) return null;
  const list = perPlatform as PlatformVerdict[];
  const blockedPlatforms = list
    .filter((v) => v.status === "blocked")
    .map((v) => v.platform);
  return {
    ok: blockedPlatforms.length === 0,
    blockedPlatforms,
    perPlatform: list,
    issues: list.flatMap((v) => v.issues),
  };
}

// TEXT = 사진 · 영상 없이 글만(0058). 고른 플랫폼이 모두 스레드일 때만 고를 수 있다.
type MediaType = "IMAGE" | "VIDEO" | "TEXT";
type ScheduleMode = "now" | "scheduled";
type CaptionMode = "ai" | "manual";

export function UploadWizard({
  organizationId,
  userId,
  socialAccounts = [],
  accountGroups = [],
  presets = [],
  seriesOptions = [],
  initialDraft = null,
  moaPages: initialMoaPages = null,
  automationTemplates = null,
}: UploadWizardProps) {
  // 새 탭에서 모아링크 페이지를 만든 뒤 "다시 확인"으로 바꿀 수 있게 상태로 둔다
  const [moaPages, setMoaPages] = useState(initialMoaPages);
  const router = useRouter();
  const draft = initialDraft;
  // 이어서 하기: 지금도 고를 수 있는 계정만 되살린다(그 사이 연결이 끊긴 계정은 뺀다).
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>(() => {
    if (draft) {
      return draft.state.accountIds.filter((id) =>
        socialAccounts.some((a) => a.id === id && a.is_active),
      );
    }
    // 고를 수 있는 계정이 하나뿐이면 미리 골라 둔다(2026-12-03)
    const active = socialAccounts.filter((a) => a.is_active);
    return active.length === 1 ? [active[0].id] : [];
  });
  // 열 때 연결이 끊겨 뺀 계정이 있었는지 — 지금 고른 수와 비교하면 사용자가 직접 뺀 것까지 그렇게 알렸다
  const [droppedOnResume] = useState(() => !!draft && selectedAccountIds.length < draft.state.accountIds.length);
  const [step, setStep] = useState(() =>
    draft ? (selectedAccountIds.length > 0 ? Math.min(draft.state.step, LAST_STEP) : 1) : 1,
  );
  // 한 번이라도 들어간 가장 뒤 단계 — 왼쪽 단계 목록에서 거기까지는 앞으로도 바로 건너뛸 수 있다
  const [furthestStep, setFurthestStep] = useState(step);
  function moveTo(next: number) {
    setStep(next);
    setFurthestStep((f) => Math.max(f, next));
    // 다른 단계에서 난 오류가 따라다니지 않게 단계를 옮기면 지운다(2026-12-03)
    setError(null);
  }
  const [mediaType, setMediaType] = useState<MediaType>(
    draft?.mediaType ?? "IMAGE",
  );
  const [files, setFiles] = useState<File[]>([]);
  const [videoFile, setVideoFile] = useState<File | null>(null);
  // 사용자가 고른 커버 프레임 시점(초). null이면 미지정. 영상 모드에서만 사용.
  const [coverSeconds, setCoverSeconds] = useState<number | null>(null);
  // 고른 프레임을 캡처한 JPEG. YouTube 썸네일 업로드용 (TikTok/IG는 시점 ms만 사용).
  const [coverBlob, setCoverBlob] = useState<Blob | null>(null);
  // 따로 올린 표지 이미지(JPEG). 있으면 세 플랫폼 모두 이 이미지를 표지로 쓴다(metadata.cover_image_path).
  const [coverImage, setCoverImage] = useState<Blob | null>(null);
  const [mediaPaths, setMediaPaths] = useState<string[]>(
    draft?.mediaPaths ?? [],
  );
  const [analyzePaths, setAnalyzePaths] = useState<string[]>(
    draft?.state.analyzePaths ?? [],
  );
  const [mediaMetadata, setMediaMetadata] = useState<Record<string, unknown>>(
    draft?.metadata ?? {},
  );
  // 이어서 하기로 열어 임시 저장한 사진 · 영상을 그대로 쓰는 중인지. 새 파일을 고르면 false.
  const [resumedMedia, setResumedMedia] = useState(!!draft);
  const [validation, setValidation] = useState<ValidationResult | null>(() =>
    draft
      ? restoredValidationFor(
          draft.state.validation,
          Array.from(
            new Set(
              socialAccounts
                .filter((a) => selectedAccountIds.includes(a.id))
                .map((a) => a.platform),
            ),
          ),
        )
      : null,
  );
  // 인스타 비율(4:5~1.91:1) 밖 사진을 발행 때 가운데 기준으로 잘라 올려도 되는지 — 2단계에서 잘릴 모양을
  // 보고 동의한다. 동의 전엔 인스타 계정이 막혀 다음으로 못 넘어간다(contents.metadata.ig_auto_fit).
  const [igAutoFit, setIgAutoFit] = useState<boolean>(
    () => draft?.state.igAutoFit ?? igAutoFitAllowed(draft?.metadata),
  );
  // 고른 사진의 크기 — 인스타 비율 밖 사진의 잘릴 모양 미리 보기에 쓴다.
  const [imageItems, setImageItems] = useState<MediaItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const [internalTitle, setInternalTitle] = useState(draft?.internalTitle ?? "");
  const [presetId, setPresetId] = useState<string>(draft?.state.presetId ?? "");
  const [description, setDescription] = useState(draft?.state.description ?? "");
  const [generating, setGenerating] = useState(false);
  const [captions, setCaptions] = useState<Captions | null>(
    draft?.captions ?? null,
  );
  const [contentId, setContentId] = useState<string | null>(
    draft?.contentId ?? null,
  );
  const [savedAt, setSavedAt] = useState<string | null>(draft?.savedAt ?? null);
  const [thumbnailUrls, setThumbnailUrls] = useState<string[]>(
    draft?.thumbnailUrls ?? [],
  );
  const [captionMode, setCaptionMode] = useState<CaptionMode>(
    // 새로 만들 때는 직접 쓰기가 기본(사용자 요청, 2026-12-03). 임시 저장분은 저장된 방식 그대로
    draft?.state.captionMode ?? "manual",
  );
  // AI가 다시 써도 인스타 캡션에 남은, 사람이 확인할 표현
  const [captionReviewNotes, setCaptionReviewNotes] = useState<string[]>([]);
  const [scheduleMode, setScheduleMode] = useState<ScheduleMode>(
    draft?.state.scheduleMode ?? "now",
  );
  const [scheduledAt, setScheduledAt] = useState(draft?.state.scheduledAt ?? "");
  // 계정 id → "다음 화로 올리기"로 고른 시리즈 id. 빈 문자열이면 시리즈 아님.
  const [seriesChoice, setSeriesChoice] = useState<Record<string, string>>(
    draft?.state.seriesChoice ?? {},
  );
  // 계정 id → 올라가면 바로 이전 화 댓글에 답글을 달지. 기본 꺼짐.
  const [replyChoice, setReplyChoice] = useState<Record<string, boolean>>(
    draft?.state.replyChoice ?? {},
  );
  // 임시 저장 — 누른 시각(보관함에 들어간 시각). 이어서 하기면 예전 저장 시각부터.
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(
    draft?.draftSavedAt ?? null,
  );
  const [savingDraft, setSavingDraft] = useState(false);
  // 상품 연결 · 모아링크(0065). 임시 저장에도 넣는다(2026-12-03 — 예전엔 이어서 하면 말없이 사라졌다).
  const [moaLink, setMoaLink] = useState<MoaLinkState>(() => parseMoaLink(draft?.state.moaLink));
  // 댓글 · DM 자동화(0062) — 계정 id → 설정. 임시 저장에도 넣는다.
  const [automations, setAutomations] = useState<WizardAutomations>(() => parseAutomations(draft?.state.automations));
  const [completing, setCompleting] = useState(false);
  // '완료' 재진입 잠금 — state 반영(다음 렌더)보다 먼저 걸린다. 성공하면 페이지를
  // 벗어날 때까지 잠긴 채로 둔다(실패 시에만 해제).
  const completingRef = useRef(false);
  const manualStartingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  // 오류는 패널 맨 위에 뜬다 — 아래 버튼을 누르고 실패하면 안 보여서, 생기면 그 자리로 화면을 옮긴다(2026-12-03).
  // 마지막 단계는 화면이 길어 위로 옮기지 않고 올리기 버튼 옆에 보여 준다.
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error && step !== LAST_STEP) errorRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [error, step]);
  // 직접 작성 모드 등에서 카드 안의 "저장"을 누르지 않고 "다음 단계"로 넘어가도
  // 미저장 초안이 확정 저장되도록 CaptionResult에 imperative 접근한다.
  const captionRef = useRef<CaptionResultHandle>(null);
  // 써 둔 캡션이 있을 때 방법을 바꾸려 하면 확인 창을 띄운다 — 고른 방법을 여기 둔다
  const [pendingCaptionMode, setPendingCaptionMode] = useState<CaptionMode | null>(null);
  // 캡션을 쓴 뒤 계정을 더해 새로 생긴 캡션 칸 — 비어 있으면 캡션 단계에서 알리고, AI로 쓰기면 그 칸만 채울 수 있다(2026-12-03)
  const [addedCaptionKeys, setAddedCaptionKeys] = useState<Array<keyof Captions>>([]);
  const [fillingCaptions, setFillingCaptions] = useState(false);

  const selectedPreset = useMemo(
    () => presets.find((p) => p.id === presetId),
    [presets, presetId],
  );

  const selectedAccounts = useMemo(
    () => socialAccounts.filter((a) => selectedAccountIds.includes(a.id)),
    [socialAccounts, selectedAccountIds],
  );

  const selectedPlatforms = useMemo<Platform[]>(() => {
    const set = new Set<Platform>();
    for (const acc of selectedAccounts) set.add(acc.platform);
    return Array.from(set);
  }, [selectedAccounts]);

  const includesTiktok = selectedPlatforms.includes("TIKTOK");

  const seriesRows = useMemo(
    () =>
      selectedAccounts
        .filter((a) => a.platform === "INSTAGRAM")
        .map((account) => ({
          account,
          options: seriesOptions.filter((o) => o.socialAccountId === account.id),
        }))
        .filter((row) => row.options.length > 0),
    [selectedAccounts, seriesOptions],
  );

  // 상품 · 댓글 단계를 쓰는지 — 모아링크 · 자동화를 쓸 수 있거나(관리자 · 매니저) 고른 계정에 시리즈가 있을 때
  const hasLinkStep =
    !!moaPages || (!!automationTemplates && hasAutomatable(selectedAccounts)) || seriesRows.length > 0;
  const visibleSteps = hasLinkStep ? STEPS : STEPS.filter((s) => s.key !== LINK_STEP);
  const afterCaptionStep = hasLinkStep ? LINK_STEP : LAST_STEP;
  const stepNo = (key: number) => visibleSteps.findIndex((s) => s.key === key) + 1;

  // 글만 올리기(0058) — 고른 플랫폼이 모두 스레드일 때만.
  const textAllowed =
    selectedPlatforms.length > 0 &&
    selectedPlatforms.every((p) => TEXT_ONLY_PLATFORMS.includes(p));

  // TikTok이 포함되면 영상 모드 강제 (TikTok Content Posting API는 영상만 지원).
  // 글만 올리기를 고른 뒤 스레드 아닌 계정을 더하면 사진 · 영상으로 돌린다.
  useEffect(() => {
    const next =
      includesTiktok && mediaType !== "VIDEO"
        ? "VIDEO"
        : mediaType === "TEXT" && !textAllowed && selectedPlatforms.length > 0
          ? "IMAGE"
          : null;
    if (next) {
      setMediaType(next);
      setResumedMedia(false);
      setFiles([]);
      setMediaPaths([]);
      setAnalyzePaths([]);
      setMediaMetadata({});
    }
  }, [includesTiktok, mediaType, textAllowed, selectedPlatforms.length]);

  // 메타데이터(해상도/길이) 추출 후 정확한 검증.
  // 드롭 직후와 "다음" 직후의 검증 결과가 달라지지 않도록 처음부터 메타를 뽑는다.
  useEffect(() => {
    if (selectedPlatforms.length === 0) {
      setValidation(null);
      return;
    }
    let cancelled = false;

    async function run() {
      if (mediaType === "TEXT") {
        setValidation(validateMedia("TEXT", [], selectedPlatforms));
        return;
      }
      if (mediaType === "IMAGE") {
        if (files.length === 0) {
          setImageItems([]);
          setValidation(
            resumedMedia
              ? restoredValidationFor(draft?.state.validation ?? null, selectedPlatforms)
              : null,
          );
          return;
        }
        const items: MediaItem[] = await Promise.all(
          files.map(async (f) => {
            try {
              // 사진 칸에 섞인 영상(인스타 캐러셀)은 길이까지 읽어 3~60초를 검사한다
              if (isVideoFile(f)) {
                const meta = await extractVideoMeta(f);
                return {
                  file: f,
                  width: meta.width,
                  height: meta.height,
                  durationSeconds: meta.durationSeconds,
                };
              }
              const meta = await extractImageMeta(f);
              return { file: f, width: meta.width, height: meta.height };
            } catch {
              return { file: f };
            }
          }),
        );
        if (cancelled) return;
        setImageItems(items);
        setValidation(validateMedia("IMAGE", items, selectedPlatforms, { igAutoFit }));
      } else {
        if (!videoFile) {
          setValidation(
            resumedMedia
              ? restoredValidationFor(draft?.state.validation ?? null, selectedPlatforms)
              : null,
          );
          return;
        }
        try {
          const meta = await extractVideoMeta(videoFile);
          if (cancelled) return;
          setValidation(
            validateMedia(
              "VIDEO",
              [
                {
                  file: videoFile,
                  width: meta.width,
                  height: meta.height,
                  durationSeconds: meta.durationSeconds,
                },
              ],
              selectedPlatforms,
            ),
          );
        } catch {
          if (cancelled) return;
          setValidation(
            validateMedia("VIDEO", [{ file: videoFile }], selectedPlatforms),
          );
        }
      }
    }

    run();
    return () => {
      cancelled = true;
    };
  }, [files, videoFile, mediaType, selectedPlatforms, resumedMedia, draft, igAutoFit]);

  // 인스타 계정에 사진을 올릴 때, 비율 밖이라 잘릴 사진과 남길 영역.
  const igCropItems = useMemo(() => {
    if (mediaType !== "IMAGE" || !selectedPlatforms.includes("INSTAGRAM")) return [];
    const out: IgCropItem[] = [];
    for (const item of imageItems) {
      if (isVideoFile(item.file) || !item.width || !item.height) continue;
      const crop = igFeedCrop(item.width, item.height);
      if (crop) out.push({ file: item.file, width: item.width, height: item.height, crop });
    }
    return out;
  }, [imageItems, mediaType, selectedPlatforms]);

  const canAdvanceStep1 = selectedAccountIds.length > 0;

  // 이어서 하기: 새 파일을 안 골랐으면 임시 저장한 사진 · 영상을 그대로 쓴다.
  const usingResumedMedia =
    resumedMedia &&
    mediaPaths.length > 0 &&
    (mediaType === "IMAGE" ? files.length === 0 : !videoFile);
  // 미리 보기에 쓸 사진 — 영상은 실제 게시 표지와 같은 순서(표지 이미지 → 고른 장면 → 첫 장면, 2026-12-03).
  // 캡션 카드 썸네일은 AI가 분석한 사진(첫 장면)이라 thumbnailUrls를 그대로 쓴다.
  const localCover = coverImage ?? (coverSeconds !== null ? coverBlob : null);
  const previewImageUrl =
    mediaType === "TEXT"
      ? null
      : mediaType === "VIDEO"
        ? (localCover ? previewUrlOf(localCover) : usingResumedMedia ? draft?.coverUrl : null) ?? thumbnailUrls[0] ?? null
        : (thumbnailUrls[0] ?? null);

  const canAdvanceStep2 = useMemo(() => {
    if (mediaType === "TEXT") return validation?.ok ?? false;
    if (usingResumedMedia) return validation?.ok ?? false;
    if (mediaType === "IMAGE" && files.length === 0) return false;
    if (mediaType === "VIDEO" && !videoFile) return false;
    return validation?.ok ?? false;
  }, [mediaType, files, videoFile, validation, usingResumedMedia]);

  const canAdvanceStep3 = !!captions;

  // 지금 올릴 사진 · 영상 수 — 이어서 하기로 연 임시 저장분도 센다(새로 고른 파일이 없을 때). 요약 · 미리 보기에 쓴다.
  const mediaCount =
    mediaType === "IMAGE"
      ? files.length || (usingResumedMedia ? mediaPaths.length : 0)
      : mediaType === "VIDEO"
        ? videoFile || usingResumedMedia
          ? 1
          : 0
        : 0;

  // 다음 버튼이 막힌 이유 — 버튼 옆에 한 줄로 보여 준다(2026-12-03)
  const step2Reason = uploading
    ? null
    : mediaType !== "TEXT" && mediaCount === 0
      ? mediaType === "IMAGE"
        ? "사진을 골라 주세요"
        : "영상을 골라 주세요"
      : !validation
        ? usingResumedMedia
          ? "새로 고른 계정은 사진 · 영상을 다시 골라야 확인할 수 있어요"
          : "올릴 수 있는지 확인하는 중…"
        : !validation.ok
          ? igCropItems.length > 0 && !igAutoFit && validation.blockedPlatforms.every((p) => p === "INSTAGRAM")
            ? "인스타그램에 잘라 올릴지 골라 주세요"
            : "올릴 수 없는 계정이 있어요 · 위 표를 확인해 주세요"
          : null;
  const step3Reason = !captions && captionMode === "ai" && !generating ? "캡션을 만든 뒤 넘어갈 수 있어요" : null;

  // 상품 · 댓글에서 마저 정할 칸 — 키워드 등이 빈 자동화, 시각을 안 고른 "시각 정하기" 카드 공개
  const unfinishedAuto = automationTemplates ? unfinishedAutomations(automations, selectedAccounts) : [];
  // 다음 화로 올리기로 고른 시리즈 — 마지막 단계 목록과 오른쪽 요약이 같이 쓴다
  const seriesPicked = seriesRows.flatMap(({ account, options }) => {
    const o = options.find((x) => x.id === seriesChoice[account.id]);
    return o
      ? [{ account: accountLabel(account), name: o.name, no: o.nextEpisodeNo, reply: replyChoice[account.id] === true }]
      : [];
  });
  const moaRevealAt =
    !!moaPages &&
    moaLink.products.length > 0 &&
    moaLink.reveal === "AT" &&
    moaTargetAccounts(moaLink, selectedAccounts, moaPages).length > 0;
  const moaRevealMissing = moaRevealAt && !moaLink.revealAt;
  // 지난 공개 시각(이어서 하기로 연 예전 값 등)이면 게시 전에 카드가 바로 공개된다 — 다시 고르게 한다(2026-12-03)
  const nowMs = useNowMinute();
  const moaRevealPast = moaRevealAt && isPastLocal(moaLink.revealAt, nowMs);
  const linkStepBlocked = unfinishedAuto.length > 0 || moaRevealMissing || moaRevealPast;

  // 상품 · 댓글 단계가 없는 경우(권한 없음 · 시리즈 없음) 그 단계에 있지 않게 한다(임시 저장분을 이어서 열 때).
  // 렌더 중에 바로 고친다 — 다음 렌더에서는 조건이 풀려 다시 돌지 않는다.
  if (step === LINK_STEP && !hasLinkStep) moveTo(LAST_STEP);

  // 마지막 단계에서 올리기를 누를 수 있는지 — 캡션 · 계정이 있고 미디어 규격에 맞고 필수 캡션 칸이 찼을 때
  const missingCaptions = missingCaptionFields(captions, selectedPlatforms);
  const canComplete =
    !!captions &&
    missingCaptions.length === 0 &&
    selectedAccountIds.length > 0 &&
    (validation?.ok ?? false);

  function switchMediaType(next: MediaType) {
    if (mediaType === next) return;
    setMediaType(next);
    setResumedMedia(false);
    setFiles([]);
    setVideoFile(null);
    setCoverSeconds(null);
    setCoverBlob(null);
    setCoverImage(null);
    setMediaPaths([]);
    setAnalyzePaths([]);
    setMediaMetadata({});
    setError(null);
  }

  // 영상 파일이 바뀌면 이전에 고른 커버는 무의미해지므로 초기화.
  function handleChangeVideo(file: File | null) {
    // 드롭존이 다시 그려지며 같은 영상을 알려 오면(단계를 오갈 때) 아무것도 바꾸지 않는다 — 고른 커버 유지
    if (file === videoFile) return;
    // 드롭존은 처음 그려질 때 null을 한 번 알린다 — 실제로 고른 때만 임시 저장 미디어를 버린다.
    if (file) setResumedMedia(false);
    setVideoFile(file);
    setCoverSeconds(null);
    setCoverBlob(null);
    setCoverImage(null);
  }

  function handleChangeFiles(next: File[]) {
    // 드롭존이 다시 그려지며 같은 파일을 같은 순서로 알려 오면(단계를 오갈 때) 아무것도 바꾸지 않는다
    if (next.length === files.length && next.every((f, i) => f === files[i])) return;
    // 드롭존은 처음 그려질 때 빈 배열을 한 번 알린다 — 실제로 고른 때만 임시 저장 미디어를 버린다.
    if (next.length > 0) setResumedMedia(false);
    setFiles(next);
    // 동의는 그때 본 잘릴 모양에 대한 것 — 새 사진이 들어오면 다시 확인받는다(순서만 바꾸거나 빼면 유지).
    if (next.some((f) => !files.includes(f))) setIgAutoFit(false);
  }

  // 미리보기에서 캡처한 커버 프레임 — 시점(초)과 JPEG blob을 함께 받는다.
  function handleCoverChange(seconds: number, blob: Blob | null) {
    setCoverSeconds(seconds);
    setCoverBlob(blob);
  }

  // 계정을 바꿔도 써 둔 캡션은 지킨다(2026-12-03 — 예전엔 계정 하나만 바꿔도 다 지웠다).
  // 남은 플랫폼 캡션은 그대로, 새 플랫폼은 빈 칸으로 더하고, 뺀 플랫폼 캡션은 다시 고를 때 되살리려고 잠깐 둔다.
  // DB 반영은 다음 단계로 넘어갈 때(syncAdjustedCaptions) 한 번만 한다.
  const captionsAdjustedRef = useRef(false);
  const platformAddedRef = useRef(false);
  const removedCaptionsRef = useRef<Captions>({});
  function changeAccounts(nextIds: string[]) {
    setSelectedAccountIds(nextIds);
    if (!captions) return;
    const platforms = new Set(
      socialAccounts.filter((a) => nextIds.includes(a.id)).map((a) => a.platform),
    );
    const fitted = fitCaptionsToPlatforms(captions, platforms, removedCaptionsRef.current);
    if (!fitted.changed) return;
    removedCaptionsRef.current = fitted.removed;
    if (fitted.added) {
      platformAddedRef.current = true;
      const newKeys = (Object.keys(fitted.captions) as Array<keyof Captions>).filter((k) => !captions[k]);
      setAddedCaptionKeys((prev) => [...new Set([...prev, ...newKeys])]);
    }
    captionsAdjustedRef.current = true;
    setCaptions(fitted.captions);
  }

  function toggleAccount(id: string, checked: boolean) {
    changeAccounts(
      checked
        ? [...selectedAccountIds, id]
        : selectedAccountIds.filter((x) => x !== id),
    );
  }

  // 계정을 바꿔 고친 캡션을 콘텐츠에 저장한다. 실패하면 다음 단계로 넘어가지 않는다.
  async function syncAdjustedCaptions(): Promise<boolean> {
    if (!captionsAdjustedRef.current || !contentId || !captions) return true;
    const result = await updateCaptionsAction({ contentId, captions });
    if (!result.ok) {
      setError(result.error);
      return false;
    }
    captionsAdjustedRef.current = false;
    setSavedAt(result.savedAt);
    return true;
  }

  // 올린 사진 · 영상의 지문 — 같은 파일 · 순서 · 커버 · 표지 이미지면 다시 올리지 않는다
  const uploadedKeyRef = useRef<string | null>(null);
  // 표지 이미지는 고를 때마다 새 Blob이라 객체마다 번호를 매겨 바뀐 것을 알아챈다
  const blobIdsRef = useRef({ ids: new WeakMap<Blob, number>(), next: 1 });
  function blobId(b: Blob | null): string {
    if (!b) return "";
    const reg = blobIdsRef.current;
    if (!reg.ids.has(b)) reg.ids.set(b, reg.next++);
    return String(reg.ids.get(b));
  }
  function mediaKey(): string {
    const sig = (f: File) => `${f.name}:${f.size}:${f.lastModified}`;
    if (mediaType === "TEXT") return "T";
    return mediaType === "IMAGE"
      ? `I|${files.map(sig).join("|")}`
      : `V|${videoFile ? sig(videoFile) : ""}|${coverSeconds ?? ""}|${blobId(coverImage)}`;
  }

  // target: 2단계를 넘긴 뒤 갈 단계. 왼쪽 단계 목록에서 앞으로 건너뛸 때 3보다 크다.
  async function advanceFromStep2(target = 3) {
    setError(null);
    if (!canAdvanceStep2) {
      // 1단계에서 건너뛰려 했는데 사진 · 영상이 맞지 않으면 2단계에서 멈춰 이유를 보여 준다
      if (step !== 2) moveTo(2);
      return;
    }
    // 캡션이 지워졌거나(미디어가 바뀜) 새 플랫폼 칸이 생겼으면 캡션 단계에 멈춘다
    const finish = async (captionsReset: boolean) => {
      if (captionsReset) {
        captionsAdjustedRef.current = false;
        platformAddedRef.current = false;
        removedCaptionsRef.current = {};
      } else if (!(await syncAdjustedCaptions())) {
        return;
      }
      const stopAtCaption =
        captionsReset || !captions || platformAddedRef.current || missingCaptionFields(captions, selectedPlatforms).length > 0;
      if (stopAtCaption || target <= 3) {
        platformAddedRef.current = false;
        moveTo(3);
      } else if (target === LAST_STEP && hasLinkStep && linkStepBlocked) {
        moveTo(LINK_STEP); // 마저 정할 칸이 있으면 상품 · 댓글에서 멈춘다(3단계에서 건너뛸 때와 같게)
      } else {
        moveTo(target);
      }
    };
    // 글만 올리기 — 올릴 파일이 없다. 사진 · 영상으로 캡션을 만들어 둔 콘텐츠였다면 캡션을 다시 쓰게 한다.
    if (mediaType === "TEXT") {
      const reset =
        !!contentId && uploadedKeyRef.current !== "T" && !(resumedMedia && mediaPaths.length === 0);
      if (reset) {
        setCaptions(null);
        setAddedCaptionKeys([]);
        setContentId(null);
        setSavedAt(null);
        setThumbnailUrls([]);
      }
      uploadedKeyRef.current = "T";
      setMediaPaths([]);
      setAnalyzePaths([]);
      setMediaMetadata({});
      await finish(reset);
      return;
    }
    if (usingResumedMedia) {
      await finish(false);
      return;
    }
    // 이미 올린 것과 같은 사진 · 영상(커버 포함)이면 다시 올리지 않는다 — 다시 올리면 써 둔 캡션이 지워졌다(2026-11-04)
    if (mediaPaths.length > 0 && uploadedKeyRef.current === mediaKey()) {
      await finish(false);
      return;
    }
    setUploading(true);
    try {
      if (mediaType === "IMAGE") {
        const uploaded = await uploadMedia({ files, organizationId, userId });
        const paths = uploaded.map((u) => u.path);
        // 섞인 영상 장은 첫 프레임을 따로 올려 AI 분석 · 썸네일에 쓴다(이미지 분석은 영상을 못 읽는다).
        // 영상 경로 → 첫 프레임 경로는 metadata.item_thumbs(lib/upload/media-kind.ts)에 남긴다.
        const itemThumbs: Record<string, string> = {};
        await Promise.all(
          files.map(async (f, i) => {
            if (!isVideoFile(f)) return;
            const frame = await extractFirstFrame(f);
            const thumb = await uploadOne({
              file: frame.blob,
              contentType: "image/jpeg",
              organizationId,
              userId,
            });
            itemThumbs[paths[i]] = thumb.path;
          }),
        );
        setMediaPaths(paths);
        setAnalyzePaths(paths.map((p) => itemThumbs[p] ?? p));
        setMediaMetadata(Object.keys(itemThumbs).length > 0 ? { item_thumbs: itemThumbs } : {});
      } else if (videoFile) {
        // 검증은 이미 useEffect에서 정확한 메타데이터로 끝남.
        // 여기서는 thumbnail 추출 + 업로드만.
        const frame = await extractFirstFrame(videoFile);
        const [videoUpload, thumbUpload] = await Promise.all([
          uploadOne({
            file: videoFile,
            contentType: videoFile.type,
            organizationId,
            userId,
          }),
          uploadOne({
            file: frame.blob,
            contentType: "image/jpeg",
            organizationId,
            userId,
          }),
        ]);
        setMediaPaths([videoUpload.path]);
        setAnalyzePaths([thumbUpload.path]);

        // 커버 프레임: 사용자가 미리보기에서 캡처한 시점이 있으면 metadata에 ms로 기록.
        //  - TikTok/Instagram은 이 ms(cover_ms)만 있으면 됨(워커가 그대로 전달).
        //  - YouTube는 프레임 타임스탬프 API가 없어, 캡처해둔 그 프레임 이미지(coverBlob)를
        //    업로드(cover_path)하고 워커가 thumbnails.set으로 올린다.
        //    고른 계정과 상관없이 늘 올린다 — 표지를 고른 뒤 1단계로 돌아가 유튜브를 더하면 영상을
        //    다시 올리지 않아 cover_path가 빠지고 유튜브가 아무 장면이나 썸네일로 골랐다(2026-11-16).
        const coverMeta: Record<string, unknown> = {};
        if (coverSeconds !== null) {
          coverMeta.cover_ms = Math.round(coverSeconds * 1000);
          if (coverBlob) {
            const coverUpload = await uploadOne({
              file: coverBlob,
              contentType: "image/jpeg",
              organizationId,
              userId,
            });
            coverMeta.cover_path = coverUpload.path;
          }
        }
        // 따로 올린 표지 이미지 — 워커가 유튜브(thumbnails.set) · 인스타(cover_url) · 틱톡(custom_thumbnail_url)
        // 모두에 이 이미지를 넘긴다. 고른 장면(cover_ms)은 표지 이미지가 거절될 때의 대체로 남는다.
        if (coverImage) {
          const coverImageUpload = await uploadOne({
            file: coverImage,
            contentType: "image/jpeg",
            organizationId,
            userId,
          });
          coverMeta.cover_image_path = coverImageUpload.path;
        }

        setMediaMetadata({
          thumbnail_path: thumbUpload.path,
          duration_seconds: frame.durationSeconds,
          width: frame.width,
          height: frame.height,
          original_size_bytes: videoFile.size,
          original_mime: videoFile.type,
          ...coverMeta,
        });
      }
      uploadedKeyRef.current = mediaKey();
      // 캡션을 만든 뒤 사진 · 영상을 새로 올렸으면 그 캡션 · 콘텐츠는 옛 미디어 것이다.
      // 그대로 두면 옛 미디어로 발행되므로 캡션을 다시 쓰게 한다.
      if (contentId) {
        setCaptions(null);
        setAddedCaptionKeys([]);
        setContentId(null);
        setSavedAt(null);
        setThumbnailUrls([]);
      }
      await finish(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "업로드 실패");
    } finally {
      setUploading(false);
    }
  }

  async function handleGenerate() {
    setError(null);
    setGenerating(true);
    try {
      const result: GenerateCaptionsResult = await generateCaptionsAction({
        mediaType,
        mediaPaths,
        analyzePaths,
        metadata: mediaMetadata,
        description: description.trim() || undefined,
        presetId: presetId || undefined,
        accountIds: selectedAccountIds,
        platforms: selectedPlatforms,
        internalTitle: internalTitle.trim() || undefined,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setCaptions(result.captions);
      setCaptionReviewNotes(result.reviewNotes);
      setContentId(result.contentId);
      setSavedAt(result.savedAt);
      setThumbnailUrls(result.thumbnailUrls);
    } finally {
      setGenerating(false);
    }
  }

  async function handleRegenerate() {
    if (!contentId || !captions) return;
    setError(null);
    setGenerating(true);
    try {
      const result: RegenerateCaptionsResult = await regenerateCaptionsAction({
        contentId,
        mediaType,
        analyzePaths,
        description: description.trim() || undefined,
        presetId: presetId || undefined,
        accountIds: selectedAccountIds,
        platforms: selectedPlatforms,
        previousCaptions: captions,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setCaptions(result.captions);
      setCaptionReviewNotes(result.reviewNotes);
      setSavedAt(result.savedAt);
      setThumbnailUrls(result.thumbnailUrls);
    } finally {
      setGenerating(false);
    }
  }

  // 새로 생긴 빈 칸만 AI로 쓴다 — 다른 플랫폼 글(저장 전 고친 것 포함)은 그대로 두고 합쳐 저장한다
  async function handleFillCaptions(keys: Array<keyof Captions>) {
    if (!contentId || !captions || keys.length === 0) return;
    setError(null);
    setFillingCaptions(true);
    try {
      const current = captionRef.current?.draft() ?? captions;
      const platforms = (Object.keys(CAPTION_KEY) as Platform[]).filter((p) => keys.includes(CAPTION_KEY[p]));
      const result: RegenerateCaptionsResult = await regenerateCaptionsAction({
        contentId,
        mediaType,
        analyzePaths,
        description: description.trim() || undefined,
        presetId: presetId || undefined,
        accountIds: selectedAccountIds,
        platforms: selectedPlatforms,
        previousCaptions: current,
        fillOnly: platforms,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setCaptions(result.captions);
      // 인스타 점검 메모는 인스타 칸을 새로 썼을 때만 바꾼다
      if (keys.includes("instagram")) setCaptionReviewNotes(result.reviewNotes);
      setSavedAt(result.savedAt);
      captionsAdjustedRef.current = false;
    } finally {
      setFillingCaptions(false);
    }
  }

  async function handleStartManual() {
    // 자동 시작 효과와 다시 시도 버튼이 겹쳐도 빈 콘텐츠를 두 번 만들지 않는다
    if (manualStartingRef.current) return;
    manualStartingRef.current = true;
    setError(null);
    setGenerating(true);
    try {
      const result: CreateBlankContentResult = await createBlankContentAction({
        mediaType,
        mediaPaths,
        analyzePaths,
        metadata: mediaMetadata,
        platforms: selectedPlatforms,
        internalTitle: internalTitle.trim() || undefined,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setCaptions(result.captions);
      setContentId(result.contentId);
      setSavedAt(result.savedAt);
      setThumbnailUrls(result.thumbnailUrls);
    } finally {
      manualStartingRef.current = false;
      setGenerating(false);
    }
  }

  // 직접 쓰기는 3단계에 들어오면 바로 빈 캡션을 연다 — '직접 쓰기 시작'을 한 번 더 누르게 하지 않는다(2026-12-03).
  // 실패하면 다시 돌지 않고 다시 시도 버튼을 보여 준다(의존 값이 그대로라 효과가 반복되지 않는다).
  useEffect(() => {
    if (step === 3 && captionMode === "manual" && !captions) {
      void handleStartManual();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, captionMode, captions]);

  // 3단계(캡션) → 다음 단계로 넘어가기 전, 미저장 편집을 먼저 확정 저장한다.
  async function advanceFromStep3(target = afterCaptionStep) {
    if (captionRef.current) {
      const ok = await captionRef.current.commit();
      if (!ok) return; // 저장 실패 시 CaptionResult가 에러를 표시하므로 멈춘다.
    }
    // 비어 있으면 발행이 실패하는 칸(유튜브 제목 · 스레드 글)이 있으면 넘어가지 않는다 — 부모 상태는 아직 안 바뀌었으니 편집기에서 읽는다
    const missing = missingCaptionFields(captionRef.current?.draft() ?? captions, selectedPlatforms);
    if (missing.length) {
      setError(`${missing.join(" · ")}을 써 주세요. 비어 있으면 올리지 못해요.`);
      return;
    }
    if (target === LAST_STEP && hasLinkStep && linkStepBlocked) {
      moveTo(LINK_STEP); // 마저 정할 칸이 있으면 상품 · 댓글에서 멈춘다
      return;
    }
    moveTo(target);
  }

  // 왼쪽 단계 목록에서 고른 단계로 간다. 뒤로는 바로, 앞으로는 한 번 들어갔던 단계까지만 —
  // 그 사이 단계를 넘길 때 하는 일(사진 · 영상 업로드 확인, 캡션 저장)은 그대로 거친다(2026-12-03).
  async function jumpTo(target: number) {
    if (target === step) return;
    if (target < step) {
      moveTo(target);
      return;
    }
    if (target > furthestStep) return;
    if (step === 1) {
      if (!canAdvanceStep1) return;
      if (target === 2) moveTo(2);
      else await advanceFromStep2(target);
      return;
    }
    if (step === 2) {
      await advanceFromStep2(target);
      return;
    }
    if (step === 3) {
      await advanceFromStep3(target);
      return;
    }
    if (step === LINK_STEP && !linkStepBlocked) moveTo(target);
  }

  function handleSwitchCaptionMode(next: CaptionMode) {
    if (next === captionMode) return;
    if (captions) {
      // 직접 쓰기로 자동으로 열린 빈 캡션은 지워도 잃을 게 없어 묻지 않는다(2026-12-03).
      // AI가 쓴 캡션은 다시 만들면 비용이 들어 늘 묻는다. 편집기가 없으면 안전하게 묻는다.
      const hasContent =
        captionMode === "ai" || (captionRef.current?.hasText() ?? true);
      // 브라우저 기본 확인 창 대신 공용 확인 창(DESIGN.md 7장 2026-11-04)
      if (hasContent) {
        setPendingCaptionMode(next);
        return;
      }
    }
    applyCaptionMode(next);
  }

  function applyCaptionMode(next: CaptionMode) {
    setPendingCaptionMode(null);
    if (captions) {
      captionsAdjustedRef.current = false;
      platformAddedRef.current = false;
      removedCaptionsRef.current = {};
      setCaptions(null);
      setAddedCaptionKeys([]);
      setCaptionReviewNotes([]);
      setContentId(null);
      setSavedAt(null);
      setThumbnailUrls([]);
    }
    setCaptionMode(next);
  }

  async function handleComplete() {
    setError(null);
    if (!contentId || selectedAccountIds.length === 0) return;
    // completingRef는 state보다 먼저 잠긴다 — setCompleting은 다음 렌더에야 버튼에
    // 반영되므로, 같은 tick에 두 번 눌리는 경우는 ref로 막는다.
    if (completingRef.current) return;
    completingRef.current = true;
    setCompleting(true);
    const scheduledFor =
      scheduleMode === "scheduled" && scheduledAt
        ? new Date(scheduledAt).toISOString()
        : null;
    // 지난 시각으로 예약하면 바로 올라가 버린다 — 완료 전에 막는다(서버도 같은 검사)
    if (scheduledFor && Date.parse(scheduledFor) < Date.now()) {
      completingRef.current = false;
      setCompleting(false);
      setError("이미 지난 시각이에요. 예약 시각을 다시 고르거나 '바로 올리기'를 골라 주세요.");
      return;
    }
    const moaTargets = moaPages && moaLink.products.length > 0 ? moaTargetAccounts(moaLink, selectedAccounts, moaPages) : [];
    if (moaTargets.length > 0 && moaLink.reveal === "AT" && !moaLink.revealAt) {
      completingRef.current = false;
      setCompleting(false);
      setError("모아링크 카드 공개 시각을 골라 주세요.");
      return;
    }
    if (moaTargets.length > 0 && moaLink.reveal === "AT" && Date.parse(moaLink.revealAt) < Date.now()) {
      completingRef.current = false;
      setCompleting(false);
      setError("모아링크 카드 공개 시각이 이미 지났어요. 상품 · 댓글 단계에서 다시 골라 주세요.");
      return;
    }
    if (unfinishedAuto.length > 0) {
      completingRef.current = false;
      setCompleting(false);
      setError("댓글 자동화 설정이 남은 계정이 있어요. 상품 · 댓글 단계에서 마저 정해 주세요.");
      return;
    }
    const seriesByAccount: Record<string, { seriesId: string; reply: boolean }> = {};
    for (const row of seriesRows) {
      const chosen = seriesChoice[row.account.id];
      if (chosen) {
        seriesByAccount[row.account.id] = {
          seriesId: chosen,
          reply: replyChoice[row.account.id] === true,
        };
      }
    }
    const automationsByAccount = automationTemplates
      ? Object.fromEntries(
          automationTargets(automations, selectedAccounts).map(([a, v]) => [a.id, { config: v.config, productId: v.product?.id ?? null }]),
        )
      : {};
    // 모아링크 연결 — 실패해도 발행 등록은 그대로 하고 알려 준다(모아링크 화면에서 직접 추가할 수 있다).
    const linkMoa = () =>
      linkContentToMoa({
        contentId,
        accountIds: moaTargets.map((a) => a.id),
        products: moaLink.products.map((p) => ({ shop: p.shop, productId: p.productId, intro: p.intro })),
        reveal: moaLink.reveal,
        revealAt: moaLink.reveal === "AT" ? new Date(moaLink.revealAt).toISOString() : null,
      }).catch((err: unknown) => ({ ok: false as const, error: err instanceof Error ? err.message : String(err) }));
    // "게시되면 · 정한 시각에 공개"는 발행 등록보다 먼저 연결한다 — 워커가 아주 빨리 끝나면 게시 처리가 연결을 못 보고
    // 카드 공개 · 첫 댓글 "#번호" 줄이 빠졌다. 발행 등록이 실패하면 공개 대기 카드는 모아링크 점검이 정리하고,
    // 다시 완료하면 그대로 이어진다(upsert). "지금 공개"는 게시와 상관없어 발행 등록 뒤 그대로.
    const moaEarly = moaTargets.length > 0 && moaLink.reveal !== "NOW" ? await linkMoa() : null;
    const result = await createPublishJobsAction({
      contentId,
      accountIds: selectedAccountIds,
      scheduledFor,
      seriesByAccount,
      ...(Object.keys(automationsByAccount).length ? { automationsByAccount } : {}),
      // 인스타에 사진을 올릴 때만 동의 여부를 콘텐츠에 남긴다 — 워커가 이 값을 보고 자르거나 멈춘다.
      ...(mediaType === "IMAGE" && selectedPlatforms.includes("INSTAGRAM")
        ? { igAutoFit }
        : {}),
    });
    if (!result.ok) {
      completingRef.current = false;
      setCompleting(false);
      setError(result.error);
      return;
    }
    // 결과 알림(DESIGN.md 1장 — 결과는 과거형 토스트). 예전엔 모아링크를 안 쓰면 아무 알림 없이 배포 관리로 넘어갔다(2026-12-03)
    toast(
      scheduledFor
        ? `${selectedAccountIds.length}개 계정에 ${formatLocalInput(scheduledAt)} 예약했어요.`
        : `${selectedAccountIds.length}개 계정에 올리기를 시작했어요.`,
    );
    // 등록은 됐지만 알릴 것(자동화를 못 켬 · 즉시 실행 트리거 실패 등)
    if (result.note) toast(result.note, "risk");
    if (moaTargets.length > 0) {
      const moa = moaEarly ?? (await linkMoa());
      // 공개하지 않은 페이지의 카드는 아무도 볼 수 없어 "공개했어요"로 알리지 않는다
      const hidden = moaPages ? hiddenMoaPages(moaTargets, moaPages) : 0;
      const hiddenNote = hidden > 0 ? ` 공개하지 않은 페이지 ${hidden}곳은 페이지를 공개해야 보여요.` : "";
      if (!moa.ok) toast(`게시는 등록했어요. 모아링크 연결은 하지 못했어요: ${moa.error}`, "risk");
      else
        toast(
          (moa.applied > 0
            ? `모아링크 ${moa.pages}곳에 상품 카드를 ${hidden > 0 ? "올렸어요" : "공개했어요"}.`
            : `모아링크 ${moa.pages}곳에 상품 카드를 준비했어요. ${moaLink.reveal === "AT" ? "정한 시각에" : "게시되면"} 보여요.`) + hiddenNote,
        );
    }
    // 성공 시엔 잠금을 풀지 않는다. router.push는 즉시 화면이 바뀌지 않아서,
    // 여기서 completing을 false로 되돌리면 이동 대기 중에 '완료' 버튼이 되살아나고
    // 한 번 더 눌려 같은 배치가 두 번 등록됐다(계정당 릴스 2개 발행의 원인).
    // 이어서 하다가 콘텐츠가 새로 만들어졌으면(계정 · 미디어 변경) 예전 임시 저장은 보관함에서 뺀다.
    if (draft && draft.contentId !== contentId) {
      await clearDraftAction({ contentId: draft.contentId }).catch(() => null);
    }
    // 발행 진행 상태를 바로 볼 수 있게 배포 관리로 보낸다(최신 등록 순이라 방금 건이 맨 위).
    router.push("/postings");
    router.refresh();
  }

  // 임시 저장 — 누르면 보관함에 들어간다(0033). 캡션을 만든 뒤(콘텐츠가 생긴 뒤)부터 쓸 수 있다.
  async function handleSaveDraft() {
    if (!contentId || savingDraft || completingRef.current) return;
    setError(null);
    // 캡션 단계의 저장 안 한 수정을 먼저 저장한다.
    if (step === 3 && captionRef.current) {
      const ok = await captionRef.current.commit();
      if (!ok) return;
    }
    // 계정을 바꿔 맞춘 캡션도 먼저 저장한다(이어서 할 때 칸이 맞게)
    if (!(await syncAdjustedCaptions())) return;
    setSavingDraft(true);
    const state: WizardDraftState = {
      step: Math.max(3, step),
      accountIds: selectedAccountIds,
      captionMode,
      presetId,
      description,
      scheduleMode,
      scheduledAt,
      seriesChoice,
      replyChoice,
      analyzePaths,
      validation,
      igAutoFit,
      moaLink,
      automations,
    };
    const result = await saveDraftAction({
      contentId,
      internalTitle,
      state: state as unknown as Record<string, unknown>,
      replacesContentId:
        draft && draft.contentId !== contentId ? draft.contentId : undefined,
    });
    setSavingDraft(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setDraftSavedAt(result.draftSavedAt);
  }

  // 끝낸 단계로만 되돌아간다. 업로드 · 캡션 생성 · 등록 중에는 막는다.
  const busy = uploading || generating || completing || savingDraft;
  const currentStep = STEPS.find((s) => s.key === step) ?? STEPS[0];

  // 3 · 4단계 아래 줄의 '임시 저장' — 캡션을 만든 뒤(콘텐츠가 생긴 뒤)부터 누를 수 있다.
  const draftButton = (
    <Button
      variant="ghost"
      onClick={handleSaveDraft}
      disabled={!contentId || busy}
      title={!contentId ? "캡션을 만든 뒤 임시 저장할 수 있어요" : undefined}
    >
      <Save />
      {savingDraft ? "저장 중…" : "임시 저장"}
    </Button>
  );

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[188px_minmax(0,1fr)] xl:grid-cols-[188px_minmax(0,1fr)_300px]">
      {draft && (
        <div className="flex gap-2.5 rounded-lg bg-brand-soft px-3.5 py-3 text-sm text-ink-2 lg:col-span-2 xl:col-span-3">
          <Info className="mt-0.5 size-4 shrink-0 text-primary" />
          <p>
            임시 저장한 콘텐츠를 이어서 하고 있어요. 고른 계정 · 캡션 · 상품 · 댓글 설정 · 시각이 그대로예요.
            {droppedOnResume && " 그 사이 연결이 끊긴 계정은 제외했어요."}
          </p>
        </div>
      )}
      <StepIndicator
        current={step}
        steps={visibleSteps}
        furthest={furthestStep}
        onJump={(s) => void jumpTo(s)}
        disabled={busy}
        warnSteps={addedCaptionKeys.some((k) => captionKeyEmpty(captions, k)) ? [3] : []}
      />

      <section className="min-w-0 rounded-lg border bg-card">
        <header className="flex flex-wrap items-start justify-between gap-2 border-b px-4 py-3.5">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold">
              {stepNo(step)}. {currentStep.label}
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {currentStep.description}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {draftSavedAt && (
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <Badge variant="ok">
                  <CircleCheck />
                  임시 저장됨
                </Badge>
                <span className="tabular-nums">
                  <RelativeTime iso={draftSavedAt} />
                </span>
                <Link href="/contents" className="font-medium text-primary hover:underline">
                  보관함
                </Link>
              </span>
            )}
            {step === 1 && selectedAccountIds.length > 0 && (
              <Badge className="tabular-nums">
                {selectedAccountIds.length}개 고름
              </Badge>
            )}
          </div>
        </header>

        {error && step !== LAST_STEP && (
          <div
            ref={errorRef}
            role="alert"
            className="mx-4 mt-4 flex scroll-mt-24 gap-2.5 rounded-lg bg-risk-soft px-3.5 py-3 text-sm text-ink-2"
          >
            <CircleAlert className="mt-0.5 size-4 shrink-0 text-risk" />
            <p>{error}</p>
          </div>
        )}

        {step === 1 && (
          <Step1Accounts
            socialAccounts={socialAccounts}
            accountGroups={accountGroups}
            selectedAccountIds={selectedAccountIds}
            internalTitle={internalTitle}
            onChangeInternalTitle={setInternalTitle}
            onToggle={toggleAccount}
            onSetSelection={changeAccounts}
            onNext={() => moveTo(2)}
            canAdvance={canAdvanceStep1}
          />
        )}

        {step === 2 && (
          <Step2Media
            mediaType={mediaType}
            files={files}
            videoFile={videoFile}
            uploading={uploading}
            validation={validation}
            selectedPlatforms={selectedPlatforms}
            includesTiktok={includesTiktok}
            coverSeconds={coverSeconds}
            onChangeCover={handleCoverChange}
            coverImage={coverImage}
            onChangeCoverImage={setCoverImage}
            onSwitchType={switchMediaType}
            onChangeFiles={handleChangeFiles}
            onChangeVideo={handleChangeVideo}
            onPrev={() => moveTo(1)}
            onNext={() => void advanceFromStep2()}
            canAdvance={canAdvanceStep2}
            blockReason={canAdvanceStep2 ? null : step2Reason}
            usingResumedMedia={usingResumedMedia}
            resumedItems={
              mediaType === "VIDEO"
                ? previewImageUrl
                  ? [{ url: previewImageUrl, video: true }]
                  : []
                : thumbnailUrls.map((url, i) => ({ url, video: analyzePaths[i] !== mediaPaths[i] }))
            }
            textAllowed={textAllowed}
            igCropItems={igCropItems}
            igAutoFit={igAutoFit}
            onChangeIgAutoFit={setIgAutoFit}
          />
        )}

        {step === 3 && (
          <Step3Caption
            captions={captions}
            contentId={contentId}
            savedAt={savedAt}
            thumbnailUrls={thumbnailUrls}
            description={description}
            presetId={presetId}
            presets={presets}
            selectedPreset={selectedPreset}
            generating={generating}
            captionMode={captionMode}
            captionReviewNotes={captionReviewNotes}
            onSwitchMode={handleSwitchCaptionMode}
            onChangeDescription={setDescription}
            onChangePreset={setPresetId}
            onGenerate={handleGenerate}
            onStartManual={handleStartManual}
            onRegenerate={handleRegenerate}
            addedEmpty={{
              keys: addedCaptionKeys,
              onFill: captionMode === "ai" ? (keys) => void handleFillCaptions(keys) : undefined,
              filling: fillingCaptions,
            }}
            onCaptionsSaved={setCaptions}
            onSavedAtChange={setSavedAt}
            captionRef={captionRef}
            onPrev={() => moveTo(2)}
            onNext={() => void advanceFromStep3()}
            nextLabel={STEPS.find((s) => s.key === afterCaptionStep)?.label ?? ""}
            canAdvance={canAdvanceStep3}
            blockReason={step3Reason}
            draftButton={draftButton}
            textOnly={mediaType === "TEXT"}
          />
        )}

        {step === LINK_STEP && hasLinkStep && (
          <>
            <StepBody>
              <LinkStep
                accounts={selectedAccounts}
                moaPages={moaPages}
                moa={moaLink}
                onChangeMoa={setMoaLink}
                templates={automationTemplates}
                automations={automations}
                onChangeAutomations={setAutomations}
                seriesRows={seriesRows.map((r) => ({ accountId: r.account.id, options: r.options }))}
                seriesChoice={seriesChoice}
                onChangeSeries={(accountId, seriesId) => {
                  setSeriesChoice((prev) => ({ ...prev, [accountId]: seriesId }));
                  // 시리즈를 바꾸면 답글 켜기는 다시 꺼진 상태에서 시작.
                  setReplyChoice((prev) => ({ ...prev, [accountId]: false }));
                }}
                replyChoice={replyChoice}
                onChangeReply={(accountId, on) => setReplyChoice((prev) => ({ ...prev, [accountId]: on }))}
                onReloadMoaPages={
                  moaPages
                    ? async () => {
                        const r = await reloadMoaWizardPages().catch((err: unknown) => ({
                          ok: false as const,
                          error: err instanceof Error ? err.message : String(err),
                        }));
                        if (r.ok) setMoaPages(r.pages);
                        else toast(`모아링크 페이지를 다시 조회하지 못했어요: ${r.error}`, "risk");
                      }
                    : undefined
                }
                previewUrl={previewImageUrl}
                revealPast={moaRevealPast}
              />
            </StepBody>
            <StepFooter>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={() => moveTo(3)}>
                  이전
                </Button>
                {draftButton}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {linkStepBlocked && (
                  <span className="text-xs text-warn">
                    {unfinishedAuto.length > 0
                      ? "설정이 남은 계정이 있어요"
                      : moaRevealPast
                        ? "카드 공개 시각이 지났어요"
                        : "카드 공개 시각을 골라 주세요"}
                  </span>
                )}
                <Button onClick={() => moveTo(LAST_STEP)} disabled={linkStepBlocked}>
                  다음: {STEPS[LAST_STEP - 1].label}
                </Button>
              </div>
            </StepFooter>
          </>
        )}

        {step === LAST_STEP && (
          <Step5Schedule
            reviewSection={
              <ReviewSection
                selectedAccounts={selectedAccounts}
                selectedPlatforms={selectedPlatforms}
                captions={captions}
                validation={validation}
                mediaType={mediaType}
                mediaCount={mediaCount}
                thumbnailUrl={previewImageUrl}
                onJump={moveTo}
                canComplete={canComplete}
                missingCaptions={missingCaptions}
              />
            }
            canComplete={canComplete}
            scheduleMode={scheduleMode}
            scheduledAt={scheduledAt}
            selectedAccountCount={selectedAccountIds.length}
            hasTikTok={selectedPlatforms.includes("TIKTOK")}
            completing={completing}
            onChangeMode={setScheduleMode}
            onChangeScheduledAt={setScheduledAt}
            onPrev={() => moveTo(afterCaptionStep === LINK_STEP ? LINK_STEP : 3)}
            onComplete={handleComplete}
            error={error}
            draftButton={draftButton}
            afterSection={
              hasLinkStep ? (
                <AfterComplete
                  scheduleMode={scheduleMode}
                  scheduledAt={scheduledAt}
                  moa={
                    moaPages && moaLink.products.length > 0
                      ? {
                          pages: moaTargetAccounts(moaLink, selectedAccounts, moaPages).length,
                          hidden: hiddenMoaPages(moaTargetAccounts(moaLink, selectedAccounts, moaPages), moaPages),
                          reveal: moaLink.reveal,
                          revealAt: moaLink.revealAt,
                        }
                      : null
                  }
                  automations={automationTargets(automations, selectedAccounts).map(([a]) => accountLabel(a))}
                  series={seriesPicked}
                  onEdit={() => moveTo(LINK_STEP)}
                  disabled={completing}
                />
              ) : null
            }
          />
        )}
      </section>

      <WizardSummary
        className="lg:col-span-2 xl:col-span-1"
        stepNo={stepNo(step)}
        stepTotal={visibleSteps.length}
        internalTitle={internalTitle}
        selectedAccounts={selectedAccounts}
        mediaType={mediaType}
        mediaCount={mediaCount}
        videoName={videoFile?.name ?? null}
        resumedMedia={usingResumedMedia}
        captions={captions}
        captionMode={captionMode}
        scheduleMode={scheduleMode}
        scheduledAt={scheduledAt}
        moaSummary={
          moaPages
            ? moaLink.products.length === 0
              ? null
              : {
                  products: moaLink.products.length,
                  pages: moaTargetAccounts(moaLink, selectedAccounts, moaPages).map(
                    (a) =>
                      `${a.display_name ?? "(이름 없음)"}${
                        moaPages[a.id]?.status === "PAUSED" ? "(일시 중지)" : moaPages[a.id]?.status === "DRAFT" ? "(비공개)" : ""
                      }`,
                  ),
                  reveal: moaLink.reveal,
                  revealAt: moaLink.revealAt,
                }
            : undefined
        }
        automationSummary={
          automationTemplates && hasAutomatable(selectedAccounts)
            ? automationTargets(automations, selectedAccounts).map(([a]) =>
                accountLabel(a),
              )
            : undefined
        }
        automationUnfinished={unfinishedAuto.length}
        seriesSummary={
          seriesRows.length > 0
            ? seriesPicked.map((x) => `${x.account} ${x.name} ${x.no}화`)
            : undefined
        }
      />

      <ConfirmDialog
        open={pendingCaptionMode !== null}
        title="캡션 쓰는 방법을 바꿀까요?"
        confirmLabel="바꾸기"
        danger
        onConfirm={() => pendingCaptionMode && applyCaptionMode(pendingCaptionMode)}
        onClose={() => setPendingCaptionMode(null)}
      >
        <p>
          써 둔 캡션이 있어요. {pendingCaptionMode === "manual" ? "직접 쓰기" : "AI로 쓰기"}로 바꾸면 지금 캡션이 지워지고 처음부터 다시 써요.
        </p>
      </ConfirmDialog>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 패널 본문 · 아래 버튼 줄 (DESIGN.md 6장 카드 = 패널)
// ─────────────────────────────────────────────────────────────────────────────

function StepBody({ children }: { children: React.ReactNode }) {
  return <div className="space-y-5 p-4">{children}</div>;
}

function StepFooter({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3">
      {children}
    </div>
  );
}

function FieldLabel({
  htmlFor,
  children,
  optional,
}: {
  htmlFor?: string;
  children: React.ReactNode;
  optional?: boolean;
}) {
  return (
    <Label htmlFor={htmlFor} className="text-sm font-semibold text-ink-2">
      {children}
      {optional && (
        <span className="text-xs font-normal text-faint">선택</span>
      )}
    </Label>
  );
}

const SELECT_CLASS =
  "h-9 w-full rounded-md border border-input bg-card px-2.5 text-base sm:text-sm";

// ─────────────────────────────────────────────────────────────────────────────
// 오른쪽 요약 — 어느 단계에서든 고른 것을 확인한다
// ─────────────────────────────────────────────────────────────────────────────

// "2026-11-04T12:00" → "11월 4일 12:00". Date를 거치지 않아 시간대 · 하이드레이션 영향이 없다.
function formatLocalInput(v: string): string {
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return v;
  return `${Number(m[2])}월 ${Number(m[3])}일 ${m[4]}:${m[5]}`;
}

const CAPTION_KEY: Record<Platform, keyof Captions> = {
  YOUTUBE: "youtube",
  INSTAGRAM: "instagram",
  TIKTOK: "tiktok",
  THREADS: "threads",
};

// 고른 플랫폼에 맞춰 캡션 칸을 맞춘다 — 남은 칸은 그대로, 빠진 칸은 removed에 두고, 새 칸은 예전에 뺀 글이 있으면
// 되살리고 없으면 빈 칸(직접 쓰기 빈 캡션과 같은 모양, app/(dashboard)/actions.ts buildBlankCaptions).
function fitCaptionsToPlatforms(
  captions: Captions,
  platforms: Set<Platform>,
  removedBefore: Captions,
): { captions: Captions; removed: Captions; added: boolean; changed: boolean } {
  const next: Captions = {};
  const removed: Captions = { ...removedBefore };
  let added = false;
  let changed = false;
  for (const platform of Object.keys(CAPTION_KEY) as Platform[]) {
    const key = CAPTION_KEY[platform];
    const current = captions[key];
    if (platforms.has(platform)) {
      if (current) {
        Object.assign(next, { [key]: current });
      } else {
        const restored =
          removed[key] ??
          (key === "youtube"
            ? { title: "", description: "", hashtags: [], category: "" }
            : { caption: "", hashtags: [] });
        Object.assign(next, { [key]: restored });
        delete removed[key];
        added = true;
        changed = true;
      }
    } else if (current) {
      Object.assign(removed, { [key]: current });
      changed = true;
    }
  }
  return { captions: next, removed, added, changed };
}

// 글을 실제로 적은 플랫폼 수 — 직접 쓰기 빈 캡션은 칸만 있고 비어 있어 칸 수로 세면 "썼어요"로 잘못 보였다(2026-12-03)
function captionPlatformCount(captions: Captions | null): number {
  if (!captions) return 0;
  return [
    captions.youtube?.title.trim() || captions.youtube?.description.trim(),
    captions.instagram?.caption.trim(),
    captions.tiktok?.caption.trim(),
    captions.threads?.caption.trim(),
  ].filter(Boolean).length;
}

// 그 플랫폼 캡션 칸이 있는데 글이 없는지 — 계정을 더해 새로 생긴 칸을 왼쪽 단계 목록에 "확인 필요"로 보이는 데 쓴다
function captionKeyEmpty(captions: Captions | null, key: keyof Captions): boolean {
  if (!captions) return false;
  if (key === "youtube") return !!captions.youtube && !(captions.youtube.title.trim() || captions.youtube.description.trim());
  const c = captions[key];
  return !!c && !c.caption.trim();
}

// 비어 있으면 발행이 실패하는 칸 — 유튜브 제목(필수) · 스레드 글(글이 본문). 인스타 · 틱톡은 캡션 없이도 올라간다.
function missingCaptionFields(captions: Captions | null, platforms: Platform[]): string[] {
  const out: string[] = [];
  if (platforms.includes("YOUTUBE") && !captions?.youtube?.title.trim()) out.push("유튜브 제목");
  if (platforms.includes("THREADS") && !captions?.threads?.caption.trim()) out.push("스레드 글");
  return out;
}

function WizardSummary({
  className,
  stepNo,
  stepTotal,
  internalTitle,
  selectedAccounts,
  mediaType,
  mediaCount,
  videoName,
  resumedMedia,
  captions,
  captionMode,
  scheduleMode,
  scheduledAt,
  moaSummary,
  automationSummary,
  automationUnfinished = 0,
  seriesSummary,
}: {
  className?: string;
  stepNo: number;
  stepTotal: number;
  internalTitle: string;
  selectedAccounts: SocialAccountSummary[];
  mediaType: MediaType;
  /** 올릴 사진 · 영상 수 — 이어서 하기로 연 임시 저장분 포함 */
  mediaCount: number;
  videoName: string | null;
  /** 임시 저장한 사진 · 영상을 그대로 쓰는 중 */
  resumedMedia: boolean;
  captions: Captions | null;
  captionMode: CaptionMode;
  scheduleMode: ScheduleMode;
  scheduledAt: string;
  /** undefined면 줄을 숨김(모아링크를 못 쓰는 역할), null이면 상품 연결 안 함 */
  moaSummary?: { products: number; pages: string[]; reveal: "POSTED" | "NOW" | "AT"; revealAt: string } | null;
  /** undefined면 줄을 숨김(권한 없음 · 인스타 계정 없음). 켠 계정 이름 목록 */
  automationSummary?: string[];
  /** 켠 자동화 중 채울 칸이 남은 계정 수 — "시작"으로 세지 않는다(2026-12-03) */
  automationUnfinished?: number;
  /** undefined면 줄을 숨김(고른 계정에 시리즈 없음). 다음 화로 올릴 시리즈 목록 */
  seriesSummary?: string[];
}) {
  const captionPlatforms = captionPlatformCount(captions);
  const rows: Array<{ label: string; value: React.ReactNode }> = [
    {
      label: "이름",
      value: internalTitle.trim() || <span className="text-faint">없음</span>,
    },
    {
      label: "계정",
      value:
        selectedAccounts.length > 0 ? (
          <ul className="space-y-1">
            {selectedAccounts.map((a) => (
              <li key={a.id} className="flex min-w-0 items-center gap-1.5">
                <PlatformIcon platform={a.platform} size={16} />
                <span className="truncate">{a.display_name ?? "(이름 없음)"}</span>
              </li>
            ))}
          </ul>
        ) : (
          <span className="text-faint">고르지 않았어요</span>
        ),
    },
    {
      label: "올릴 것",
      value:
        mediaType === "TEXT" ? (
          "글만 (사진 · 영상 없음)"
        ) : mediaType === "IMAGE" ? (
          mediaCount > 0 ? (
            <>
              사진 {mediaCount}장
              {resumedMedia && <span className="block text-xs text-muted-foreground">임시 저장한 사진</span>}
            </>
          ) : (
            <span className="text-faint">사진 · 아직 없어요</span>
          )
        ) : mediaCount > 0 ? (
          <>
            영상 1개
            <span className="block truncate text-xs text-muted-foreground">
              {videoName ?? (resumedMedia ? "임시 저장한 영상" : "")}
            </span>
          </>
        ) : (
          <span className="text-faint">영상 · 아직 없어요</span>
        ),
    },
    {
      label: "캡션",
      value: captions ? (
        `${captionMode === "ai" ? "AI가 썼어요" : "직접 써요"} · ${captionPlatforms > 0 ? `플랫폼 ${captionPlatforms}개` : "아직 비어 있어요"}`
      ) : (
        <span className="text-faint">아직 안 썼어요</span>
      ),
    },
    {
      label: "올릴 때",
      value:
        scheduleMode === "now" ? (
          "바로 올리기"
        ) : scheduledAt ? (
          `${formatLocalInput(scheduledAt)} 예약`
        ) : (
          <span className="text-faint">시각을 골라 주세요</span>
        ),
    },
    ...(moaSummary === undefined
      ? []
      : [
          {
            label: "모아링크",
            value: !moaSummary ? (
              <span className="text-faint">상품 연결 안 함</span>
            ) : (
              <>
                상품 {moaSummary.products}개 · 페이지 {moaSummary.pages.length}곳
                <span className="block text-xs text-muted-foreground">
                  {moaSummary.pages.length > 0 ? moaSummary.pages.join(", ") : "올릴 페이지 없음"} ·{" "}
                  {moaSummary.reveal === "POSTED"
                    ? "게시되면 공개"
                    : moaSummary.reveal === "NOW"
                      ? "지금 바로 공개"
                      : moaSummary.revealAt
                        ? `${formatLocalInput(moaSummary.revealAt)} 공개`
                        : "공개 시각을 골라 주세요"}
                </span>
              </>
            ),
          },
        ]),
    ...(automationSummary === undefined
      ? []
      : [
          {
            label: "댓글 · DM",
            value:
              automationSummary.length === 0 ? (
                <span className="text-faint">자동화 안 함</span>
              ) : (
                <>
                  계정 {automationSummary.length}곳 ·{" "}
                  {automationUnfinished > 0 ? (
                    <span className="text-warn">{automationUnfinished}곳 설정 필요</span>
                  ) : (
                    "게시되면 시작"
                  )}
                  <span className="block text-xs text-muted-foreground">{automationSummary.join(", ")}</span>
                </>
              ),
          },
        ]),
    ...(seriesSummary === undefined
      ? []
      : [
          {
            label: "시리즈",
            value:
              seriesSummary.length === 0 ? (
                <span className="text-faint">시리즈 아님</span>
              ) : (
                <ul className="space-y-1">
                  {seriesSummary.map((line) => (
                    <li key={line} className="truncate">
                      {line}
                    </li>
                  ))}
                </ul>
              ),
          },
        ]),
  ];
  return (
    <aside
      aria-label="올릴 내용"
      className={cn(
        "min-w-0 rounded-lg border bg-card xl:sticky xl:top-[76px]",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b px-4 py-3.5">
        <h3 className="text-[15px] font-semibold">올릴 내용</h3>
        <span className="text-xs text-muted-foreground tabular-nums">
          {stepNo}/{stepTotal}단계
        </span>
      </div>
      <div className="p-4">
        <dl className="grid grid-cols-[84px_minmax(0,1fr)] overflow-hidden rounded-lg border text-sm">
          {rows.map((r, i) => (
            <div key={r.label} className="contents">
              <dt
                className={cn(
                  "bg-surface-2 px-3 py-2.5 text-muted-foreground",
                  i < rows.length - 1 && "border-b",
                )}
              >
                {r.label}
              </dt>
              <dd
                className={cn(
                  "min-w-0 px-3 py-2.5",
                  i < rows.length - 1 && "border-b",
                )}
              >
                {r.value}
              </dd>
            </div>
          ))}
        </dl>
      </div>
      <p className="border-t px-4 py-3 text-xs text-muted-foreground">
        올린 뒤에는 배포 관리에서 계정마다 진행을 볼 수 있어요.
      </p>
    </aside>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 1 — 계정 선택
// ─────────────────────────────────────────────────────────────────────────────

// 계정 그룹 색 — 사용자가 고른 팔레트 값이라 토큰으로 바꾸지 않는다(DESIGN.md 2장 예외).
const GROUP_DOT_COLOR: Record<string, string> = {
  zinc: "bg-zinc-400",
  red: "bg-red-500",
  amber: "bg-amber-500",
  green: "bg-green-500",
  blue: "bg-blue-500",
  pink: "bg-pink-500",
  purple: "bg-purple-500",
};

function Step1Accounts({
  socialAccounts,
  accountGroups,
  selectedAccountIds,
  internalTitle,
  onChangeInternalTitle,
  onToggle,
  onSetSelection,
  onNext,
  canAdvance,
}: {
  socialAccounts: {
    id: string;
    platform: Platform;
    display_name: string | null;
    is_active: boolean;
    group_id: string | null;
  }[];
  accountGroups: { id: string; name: string; color: string }[];
  selectedAccountIds: string[];
  internalTitle: string;
  onChangeInternalTitle: (v: string) => void;
  onToggle: (id: string, checked: boolean) => void;
  onSetSelection: (ids: string[]) => void;
  onNext: () => void;
  canAdvance: boolean;
}) {
  // 그룹별로 묶기 (활성 계정만 선택 가능, 비활성도 회색 표시).
  const accountsByGroup = useMemo(() => {
    const m = new Map<string | null, typeof socialAccounts>();
    for (const acc of socialAccounts) {
      const list = m.get(acc.group_id) ?? [];
      list.push(acc);
      m.set(acc.group_id, list);
    }
    return m;
  }, [socialAccounts]);

  if (socialAccounts.length === 0) {
    return (
      <>
        <StepBody>
          <div className="rounded-lg border border-dashed bg-surface-2 p-8 text-center">
            <p className="text-sm font-medium">아직 연결한 계정이 없어요.</p>
            <p className="mt-1 text-xs text-muted-foreground">
              먼저 올릴 플랫폼 계정을 연결해 주세요.
            </p>
            <Link
              href="/accounts"
              className={cn(buttonVariants({ size: "sm" }), "mt-4")}
            >
              계정 연동으로 가기
            </Link>
          </div>
        </StepBody>
        <StepFooter>
          <span />
          <Button onClick={onNext} disabled>
            다음: {STEPS[1].label}
          </Button>
        </StepFooter>
      </>
    );
  }

  function toggleGroup(accounts: typeof socialAccounts) {
    const eligible = accounts.filter((a) => a.is_active);
    if (eligible.length === 0) return;
    const accIds = eligible.map((a) => a.id);
    const allSelected = accIds.every((id) => selectedAccountIds.includes(id));
    if (allSelected) {
      onSetSelection(selectedAccountIds.filter((id) => !accIds.includes(id)));
    } else {
      const next = new Set(selectedAccountIds);
      for (const id of accIds) next.add(id);
      onSetSelection(Array.from(next));
    }
  }

  // 표시 순서: 그룹들 먼저(생성순) → 미지정.
  const sections: Array<{
    key: string;
    title: string;
    color: string;
    list: typeof socialAccounts;
    isUnassigned: boolean;
  }> = [
    ...accountGroups
      .map((g) => ({
        key: g.id,
        title: g.name,
        color: g.color,
        list: accountsByGroup.get(g.id) ?? [],
        isUnassigned: false,
      }))
      .filter((s) => s.list.length > 0),
  ];
  const unassigned = accountsByGroup.get(null) ?? [];
  if (unassigned.length > 0) {
    sections.push({
      key: "_unassigned",
      title: "그룹 미지정",
      color: "zinc",
      list: unassigned,
      isUnassigned: true,
    });
  }

  return (
    <>
      <StepBody>
        {/* 아주 넓은 화면에선 그룹을 두 줄로 나란히 (시안 8 — 계정 고르기 카드) */}
        <div className="grid items-start gap-3 2xl:grid-cols-2">
          {sections.map((section) => {
            const eligible = section.list.filter((a) => a.is_active);
            const selectedInGroup = eligible.filter((a) =>
              selectedAccountIds.includes(a.id),
            );
            const allSelected =
              eligible.length > 0 && selectedInGroup.length === eligible.length;
            const partial = selectedInGroup.length > 0 && !allSelected;
            const dot = GROUP_DOT_COLOR[section.color] ?? GROUP_DOT_COLOR.zinc;
            return (
              <div
                key={section.key}
                className={cn(
                  "overflow-hidden rounded-lg border bg-card",
                  section.isUnassigned && "border-dashed",
                )}
              >
                {/* 그룹 머리 — 누르면 이 그룹 전체 선택/해제 */}
                <button
                  type="button"
                  onClick={() => toggleGroup(section.list)}
                  disabled={eligible.length === 0}
                  className={cn(
                    "flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left transition-colors",
                    eligible.length === 0
                      ? "cursor-not-allowed opacity-60"
                      : "hover:bg-surface-2",
                  )}
                >
                  <input
                    type="checkbox"
                    checked={allSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = partial;
                    }}
                    readOnly
                    tabIndex={-1}
                    aria-hidden
                    disabled={eligible.length === 0}
                    className="pointer-events-none size-4 accent-primary"
                  />
                  <span className={cn("size-2.5 shrink-0 rounded-[3px]", dot)} />
                  <span className="flex-1 text-sm font-semibold">
                    {section.title}
                    <span className="ml-1.5 text-xs font-medium text-muted-foreground tabular-nums">
                      {selectedInGroup.length}/{eligible.length}
                    </span>
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {allSelected ? "모두 빼기" : "모두 고르기"}
                  </span>
                </button>

                {/* 계정 카드 — 누르면 선택, 고른 카드는 파란 테두리 + ✓ */}
                <ul className="grid gap-2 border-t p-3 sm:grid-cols-2">
                  {section.list.map((acc) => {
                    const checked = selectedAccountIds.includes(acc.id);
                    const disabled = !acc.is_active;
                    return (
                      <li key={acc.id} className="min-w-0">
                        <label
                          className={cn(
                            "relative flex min-w-0 items-center gap-2.5 rounded-md border px-3 py-2.5 transition focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary",
                            checked
                              ? "border-primary bg-brand-soft pr-10 ring-1 ring-inset ring-primary"
                              : "border-input bg-card",
                            disabled
                              ? "cursor-not-allowed opacity-55"
                              : "cursor-pointer hover:bg-surface-2",
                            checked && !disabled && "hover:bg-brand-soft",
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={disabled}
                            onChange={(e) => onToggle(acc.id, e.target.checked)}
                            className="sr-only"
                          />
                          <PlatformIcon platform={acc.platform} size={20} />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-semibold leading-tight">
                              {acc.display_name ?? "(이름 없음)"}
                            </p>
                            <p
                              className={cn(
                                "mt-0.5 text-xs leading-tight",
                                disabled ? "text-risk" : "text-muted-foreground",
                              )}
                            >
                              {disabled
                                ? "연결이 끊겼어요 · 계정 연동에서 다시 연결"
                                : PLATFORM_LABEL[acc.platform]}
                            </p>
                          </div>
                          {checked && (
                            <span
                              aria-hidden
                              className="absolute right-3 top-1/2 grid size-5 -translate-y-1/2 place-items-center rounded-full bg-primary text-primary-foreground"
                            >
                              <Check className="size-3" />
                            </span>
                          )}
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </div>

        {/* 선택 칸이라 계정 목록 아래에 둔다 — 단계의 할 일(계정 고르기)이 먼저 보이게(2026-12-03) */}
        <div className="max-w-xl space-y-1.5 border-t pt-5">
          <FieldLabel htmlFor="internal-title" optional>
            구분용 이름
          </FieldLabel>
          <input
            id="internal-title"
            type="text"
            value={internalTitle}
            onChange={(e) => onChangeInternalTitle(e.target.value)}
            maxLength={200}
            placeholder="예) 한강 카페 1편"
            className="h-9 w-full rounded-md border border-input bg-card px-3 text-base sm:text-sm"
          />
          <p className="text-xs text-muted-foreground">
            보관함 · 배포 관리에서 찾을 때 쓰는 이름이에요. 게시물에는 보이지 않아요.
          </p>
        </div>
      </StepBody>
      <StepFooter>
        <span className="text-xs text-muted-foreground">
          {socialAccounts.some((a) => !a.is_active) ? "연결이 끊긴 계정은 고를 수 없어요." : ""}
        </span>
        <div className="flex flex-wrap items-center gap-3">
          {!canAdvance && <span className="text-xs text-warn">올릴 계정을 골라 주세요</span>}
          <Button onClick={onNext} disabled={!canAdvance}>
            다음: {STEPS[1].label}
          </Button>
        </div>
      </StepFooter>
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 2 — 미디어 업로드 + 검증
// ─────────────────────────────────────────────────────────────────────────────

function Step2Media({
  mediaType,
  files,
  videoFile,
  uploading,
  validation,
  selectedPlatforms,
  includesTiktok,
  coverSeconds,
  onChangeCover,
  coverImage,
  onChangeCoverImage,
  onSwitchType,
  onChangeFiles,
  onChangeVideo,
  onPrev,
  onNext,
  canAdvance,
  blockReason,
  usingResumedMedia,
  resumedItems,
  textAllowed,
  igCropItems,
  igAutoFit,
  onChangeIgAutoFit,
}: {
  /** 다음 버튼이 막힌 이유 */
  blockReason: string | null;
  mediaType: MediaType;
  /** 고른 계정이 모두 스레드라 글만 올릴 수 있는지. */
  textAllowed: boolean;
  /** 인스타 비율(4:5~1.91:1) 밖이라 잘릴 사진들. */
  igCropItems: IgCropItem[];
  igAutoFit: boolean;
  onChangeIgAutoFit: (on: boolean) => void;
  files: File[];
  videoFile: File | null;
  uploading: boolean;
  validation: ValidationResult | null;
  selectedPlatforms: Platform[];
  includesTiktok: boolean;
  coverSeconds: number | null;
  onChangeCover: (seconds: number, blob: Blob | null) => void;
  coverImage: Blob | null;
  onChangeCoverImage: (blob: Blob | null) => void;
  onSwitchType: (t: MediaType) => void;
  onChangeFiles: (f: File[]) => void;
  onChangeVideo: (f: File | null) => void;
  onPrev: () => void;
  onNext: () => void;
  canAdvance: boolean;
  usingResumedMedia: boolean;
  /** 이어서 하기로 연 임시 저장분의 사진(영상은 표지) — 무엇이 저장돼 있는지 보여 준다(2026-12-03) */
  resumedItems: { url: string; video: boolean }[];
}) {
  // 임시 저장분을 쓰는 동안은 업로드 칸을 숨기고 저장한 사진을 보여 준다. "새로 고르기"를 눌러야 업로드 칸이 열린다
  // — 예전엔 빈 업로드 칸에 한 장만 놓아도 저장분 전체가 바뀌고 캡션이 지워졌다.
  const [pickNew, setPickNew] = useState(false);
  const [confirmPickNew, setConfirmPickNew] = useState(false);
  const mediaWord = mediaType === "IMAGE" ? "사진" : "영상";
  const showResumed = usingResumedMedia && !pickNew && mediaType !== "TEXT";
  return (
    <>
      <StepBody>
        {usingResumedMedia && (
          <div className="flex flex-wrap items-center gap-2.5 rounded-lg bg-brand-soft px-3.5 py-3 text-sm text-ink-2">
            <Info className="size-4 shrink-0 text-primary" />
            <p className="min-w-0 flex-1">
              {pickNew
                ? `새 ${mediaWord}을 고르기 전까지는 임시 저장한 ${mediaWord}이 그대로예요.`
                : `임시 저장한 ${mediaWord}이 이미 올라가 있어요. 그대로 쓰려면 다음으로 넘어가세요.`}
            </p>
            {pickNew && (
              <Button variant="outline" size="sm" onClick={() => setPickNew(false)}>
                저장한 {mediaWord} 그대로 쓰기
              </Button>
            )}
          </div>
        )}
        <ConfirmDialog
          open={confirmPickNew}
          title={`${mediaWord}을 새로 고를까요?`}
          confirmLabel="새로 고르기"
          onConfirm={() => {
            setConfirmPickNew(false);
            setPickNew(true);
          }}
          onClose={() => setConfirmPickNew(false)}
        >
          <p>
            새로 고른 {mediaWord}으로 다음 단계에 넘어가면 써 둔 캡션이 지워지고 다시 써야 해요. 임시 저장한{" "}
            {mediaWord}에 더하거나 순서를 바꿀 수는 없어요.
          </p>
        </ConfirmDialog>
        <div className="flex flex-wrap items-center gap-3">
          <Segmented<MediaType>
            ariaLabel="올릴 것"
            value={mediaType}
            onChange={onSwitchType}
            disabled={uploading}
            options={[
              { value: "IMAGE", label: "사진 1~10장", disabled: includesTiktok },
              { value: "VIDEO", label: "영상 1개" },
              // 글만 올리기는 스레드만 골랐을 때만 보여 준다(0058)
              ...(textAllowed ? [{ value: "TEXT" as const, label: "글만" }] : []),
            ]}
          />
          {includesTiktok && (
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <Info className="size-3.5 shrink-0" />
              틱톡 계정이 있어서 영상만 올릴 수 있어요 (틱톡은 사진 게시를 지원하지 않아요)
            </span>
          )}
        </div>
        {mediaType === "TEXT" ? (
          <div className="flex gap-2.5 rounded-lg bg-brand-soft px-3.5 py-3 text-sm text-ink-2">
            <Info className="mt-0.5 size-4 shrink-0 text-primary" />
            <p>사진 · 영상 없이 글만 올려요. 다음 단계에서 글을 써요.</p>
          </div>
        ) : showResumed ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-medium">
                임시 저장한 {mediaWord}
                {mediaType === "IMAGE" && <span className="text-muted-foreground tabular-nums"> ({resumedItems.length}장)</span>}
              </p>
              <Button variant="outline" size="sm" onClick={() => setConfirmPickNew(true)} disabled={uploading}>
                새로 고르기
              </Button>
            </div>
            {resumedItems.length > 0 ? (
              <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-5">
                {resumedItems.map((item, i) => (
                  <li key={item.url} className="relative aspect-square overflow-hidden rounded-md border bg-muted">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={item.url} alt={`임시 저장한 ${mediaWord} ${i + 1}`} className="size-full object-cover" />
                    {mediaType === "IMAGE" && (
                      <span className="absolute left-1 top-1 rounded bg-black/60 px-1.5 py-0.5 text-xs font-medium text-white tabular-nums">
                        {i + 1}
                      </span>
                    )}
                    {item.video && (
                      <span className="absolute right-1 bottom-1 inline-flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-xs font-medium text-white">
                        <Film className="size-3" />
                        {mediaType === "VIDEO" ? "표지" : "영상"}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">미리 보기를 불러오지 못했어요. 다음으로 넘어가면 저장한 {mediaWord}으로 올려요.</p>
            )}
          </div>
        ) : mediaType === "IMAGE" ? (
          <ImageDropzone onChange={onChangeFiles} initialFiles={files} allowVideo />
        ) : (
          <VideoDropzone
            onChange={onChangeVideo}
            initialFile={videoFile}
            coverSeconds={coverSeconds}
            onCoverChange={onChangeCover}
            coverImage={coverImage}
            onCoverImageChange={onChangeCoverImage}
          />
        )}
        {mediaType === "IMAGE" && igCropItems.length > 0 && (
          <IgAspectFit
            items={igCropItems}
            checked={igAutoFit}
            onChange={onChangeIgAutoFit}
            disabled={uploading}
          />
        )}
        {validation && (
          <ValidationPanel
            validation={validation}
            selectedPlatforms={selectedPlatforms}
          />
        )}
      </StepBody>
      <StepFooter>
        <Button variant="outline" onClick={onPrev} disabled={uploading}>
          이전
        </Button>
        <div className="flex flex-wrap items-center gap-3">
          {blockReason && <span className="text-xs text-warn">{blockReason}</span>}
          <Button onClick={onNext} disabled={!canAdvance || uploading}>
            {uploading
              ? mediaType === "VIDEO"
                ? "영상 올리는 중…"
                : `사진 올리는 중… (${files.length}장)`
              : `다음: ${STEPS[2].label}`}
          </Button>
        </div>
      </StepFooter>
    </>
  );
}

interface IgCropItem {
  file: File;
  width: number;
  height: number;
  crop: CropRect;
}

// 인스타 비율 밖 사진 — 잘릴 모양을 먼저 보여 주고, 동의하면 발행 때 그 모양대로 잘라 올린다.
// 밝은 칸이 남는 부분, 어두운 곳이 잘리는 부분. 다른 플랫폼에는 원본이 그대로 올라간다.
function IgAspectFit({
  items,
  checked,
  onChange,
  disabled,
}: {
  items: IgCropItem[];
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled: boolean;
}) {
  const urls = useMemo(() => items.map((i) => URL.createObjectURL(i.file)), [items]);
  useEffect(() => () => urls.forEach((u) => URL.revokeObjectURL(u)), [urls]);

  return (
    <div
      className={cn(
        "space-y-3 rounded-lg px-3.5 py-3",
        checked ? "bg-surface-2" : "bg-warn-soft",
      )}
    >
      <div className="flex gap-2.5 text-sm text-ink-2">
        <PlatformIcon platform="INSTAGRAM" size={16} />
        <p className="min-w-0">
          인스타그램은 4:5~1.91:1 비율의 사진만 받아요. 아래 {items.length}장은 비율이 맞지 않아
          그대로 올리면 발행이 실패해요. 가운데를 기준으로 어두운 부분을 잘라서 올릴 수 있어요.
        </p>
      </div>
      <ul className="flex flex-wrap gap-3">
        {items.map((item, i) => {
          const { crop } = item;
          return (
            <li key={`${item.file.name}-${i}`} className="space-y-1">
              <div
                className="relative h-32 overflow-hidden rounded-md bg-muted"
                style={{ aspectRatio: `${item.width} / ${item.height}` }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- 로컬 파일 미리 보기(blob URL) */}
                <img src={urls[i]} alt="" className="size-full object-fill" />
                <div
                  className="absolute rounded-[2px] shadow-[0_0_0_9999px_rgb(0_0_0/0.55)] ring-2 ring-white"
                  style={{
                    left: `${(crop.left / item.width) * 100}%`,
                    top: `${(crop.top / item.height) * 100}%`,
                    width: `${(crop.width / item.width) * 100}%`,
                    height: `${(crop.height / item.height) * 100}%`,
                  }}
                />
              </div>
              <p className="max-w-40 truncate text-xs text-muted-foreground tabular-nums">
                {describeRatio(item.width, item.height)} →{" "}
                {describeRatio(crop.width, crop.height)}
              </p>
            </li>
          );
        })}
      </ul>
      <label className="flex cursor-pointer items-start gap-2.5">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
          className="mt-0.5 size-4 accent-primary"
        />
        <span className="min-w-0 text-sm">
          인스타그램에는 이렇게 잘라서 올려도 괜찮아요
          <span className="block text-xs text-muted-foreground">
            다른 플랫폼에는 원본 그대로 올라가요. 잘리면 안 되는 사진이면 직접 잘라서 다시 골라 주세요.
          </span>
        </span>
      </label>
    </div>
  );
}

const VERDICT_BADGE: Record<
  PlatformVerdict["status"],
  { variant: "ok" | "warn" | "destructive"; label: string }
> = {
  ok: { variant: "ok", label: "올릴 수 있어요" },
  warning: { variant: "warn", label: "확인 필요" },
  blocked: { variant: "destructive", label: "올릴 수 없어요" },
};

function VerdictBadge({ status }: { status: PlatformVerdict["status"] }) {
  const b = VERDICT_BADGE[status];
  return (
    <Badge variant={b.variant}>
      {status === "ok" ? (
        <CircleCheck />
      ) : status === "warning" ? (
        <AlertTriangle />
      ) : (
        <OctagonAlert />
      )}
      {b.label}
    </Badge>
  );
}

function ValidationPanel({
  validation,
  selectedPlatforms,
}: {
  validation: ValidationResult;
  selectedPlatforms: Platform[];
}) {
  return (
    <div className="space-y-1.5">
      <p className="text-sm font-semibold text-ink-2">
        계정마다 올릴 수 있는지
      </p>
      <ul className="overflow-hidden rounded-lg border">
        {selectedPlatforms.map((p) => {
          const v = validation.perPlatform.find((x) => x.platform === p);
          if (!v) return null;
          return <PlatformVerdictRow key={p} verdict={v} />;
        })}
      </ul>
    </div>
  );
}

function PlatformVerdictRow({ verdict }: { verdict: PlatformVerdict }) {
  return (
    <li
      className={cn(
        "flex flex-col gap-2 border-b px-3.5 py-2.5 last:border-b-0 sm:flex-row sm:items-start sm:gap-3",
        verdict.status === "blocked" && "bg-risk-soft",
      )}
    >
      <div className="flex shrink-0 items-center gap-2 sm:w-40 sm:pt-0.5">
        <PlatformIcon platform={verdict.platform} size={20} />
        <span className="text-sm font-semibold">
          {PLATFORM_LABEL[verdict.platform]}
        </span>
      </div>
      <VerdictBadge status={verdict.status} />
      {verdict.issues.length > 0 && (
        <ul className="min-w-0 flex-1 space-y-0.5 text-xs sm:pt-1">
          {verdict.issues.map((iss, i) => (
            <li
              key={i}
              className={iss.severity === "error" ? "text-risk" : "text-ink-2"}
            >
              {iss.message}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 3 — 캡션 작성
// ─────────────────────────────────────────────────────────────────────────────

function Step3Caption({
  captions,
  contentId,
  savedAt,
  thumbnailUrls,
  description,
  presetId,
  presets,
  selectedPreset,
  generating,
  captionMode,
  captionReviewNotes,
  onSwitchMode,
  onChangeDescription,
  onChangePreset,
  onGenerate,
  onStartManual,
  onRegenerate,
  addedEmpty,
  onCaptionsSaved,
  onSavedAtChange,
  captionRef,
  onPrev,
  onNext,
  canAdvance,
  blockReason,
  draftButton,
  textOnly,
  nextLabel,
}: {
  /** 다음 버튼이 막힌 이유 */
  blockReason: string | null;
  captions: Captions | null;
  contentId: string | null;
  savedAt: string | null;
  thumbnailUrls: string[];
  /** 사진 · 영상 없이 글만(스레드). AI로 쓰려면 설명이 꼭 있어야 한다. */
  textOnly: boolean;
  /** 다음 단계 이름 (상품 · 댓글을 건너뛰면 확인 · 올리기) */
  nextLabel: string;
  description: string;
  presetId: string;
  presets: PresetSummary[];
  selectedPreset: PresetSummary | undefined;
  generating: boolean;
  captionMode: CaptionMode;
  captionReviewNotes: string[];
  onSwitchMode: (m: CaptionMode) => void;
  onChangeDescription: (v: string) => void;
  onChangePreset: (v: string) => void;
  onGenerate: () => void;
  onStartManual: () => void;
  onRegenerate: () => void;
  /** 계정을 더해 새로 생긴 캡션 칸 — CaptionResult가 빈 칸을 알리고, AI로 쓰기면 채우기 버튼을 보여 준다 */
  addedEmpty: React.ComponentProps<typeof CaptionResult>["addedEmpty"];
  onCaptionsSaved: (captions: Captions) => void;
  onSavedAtChange: (savedAt: string) => void;
  captionRef: React.RefObject<CaptionResultHandle | null>;
  onPrev: () => void;
  onNext: () => void;
  canAdvance: boolean;
  draftButton: React.ReactNode;
}) {
  return (
    <>
      <StepBody>
        <div className="flex flex-wrap items-center gap-3">
          <Segmented<CaptionMode>
            ariaLabel="캡션 쓰는 방법"
            value={captionMode}
            onChange={onSwitchMode}
            disabled={generating}
            options={[
              {
                value: "ai",
                label: (
                  <>
                    <Sparkles /> AI로 쓰기
                  </>
                ),
              },
              {
                value: "manual",
                label: (
                  <>
                    <Pencil /> 직접 쓰기
                  </>
                ),
              },
            ]}
          />
          {/* 직접 쓰기 빈 캡션은 묻지 않고 바뀌어서, 지워질 글이 확실한 AI 캡션일 때만 알린다(직접 쓴 글은 바꿀 때 묻는다) */}
          {captions && captionMode === "ai" && (
            <span className="text-xs text-muted-foreground">
              방법을 바꾸면 AI가 쓴 캡션이 지워져요
            </span>
          )}
        </div>

        {!captions ? (
          captionMode === "ai" ? (
            <div className="space-y-4 rounded-lg border bg-surface-2 p-4">
              <div
                className={cn(
                  "grid gap-4",
                  presets.length > 0 && "md:grid-cols-2",
                )}
              >
                {presets.length > 0 && (
                  <div className="space-y-1.5">
                    <FieldLabel htmlFor="preset" optional>
                      AI 프리셋
                    </FieldLabel>
                    <select
                      id="preset"
                      value={presetId}
                      onChange={(e) => onChangePreset(e.target.value)}
                      disabled={generating}
                      className={SELECT_CLASS}
                    >
                      <option value="">사용 안 함</option>
                      {presets.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                    {selectedPreset?.description && (
                      <p className="text-xs text-muted-foreground">
                        {selectedPreset.description}
                      </p>
                    )}
                  </div>
                )}
                <div className="space-y-1.5">
                  <FieldLabel htmlFor="description" optional={!textOnly}>
                    어떤 내용인지
                  </FieldLabel>
                  <Textarea
                    id="description"
                    value={description}
                    onChange={(e) => onChangeDescription(e.target.value)}
                    placeholder={
                      textOnly
                        ? "예) 이번 주 들어온 샤인머스캣 당도 측정 결과, 고르는 법 세 가지"
                        : "예) 홍대 브런치 카페 후기, 따뜻하고 일상적인 말투로"
                    }
                    rows={textOnly ? 4 : 2}
                    disabled={generating}
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">
                  {textOnly
                    ? "사진 · 영상이 없어서 적은 설명만 참고해 써요. 설명에 없는 내용은 쓰지 않아요."
                    : "사진 · 영상과 설명을 보고 플랫폼마다 따로 써요."}
                </p>
                <Button
                  onClick={onGenerate}
                  disabled={generating || (textOnly && !description.trim())}
                >
                  <Sparkles className="size-4" />
                  {generating ? "캡션 쓰는 중…" : "캡션 만들기"}
                </Button>
              </div>
            </div>
          ) : (
            // 직접 쓰기는 3단계에 들어오면 자동으로 빈 캡션을 연다. 여기는 준비 중이거나 실패했을 때만 보인다
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-brand-soft px-3.5 py-3">
              <p className="flex gap-2.5 text-sm text-ink-2">
                <Info className="mt-0.5 size-4 shrink-0 text-primary" />
                {generating
                  ? "빈 캡션을 준비하고 있어요."
                  : "빈 캡션을 열지 못했어요. 다시 시도해 주세요."}
              </p>
              {!generating && (
                <Button onClick={onStartManual}>
                  <Pencil className="size-4" />
                  다시 시도
                </Button>
              )}
            </div>
          )
        ) : (
          contentId &&
          savedAt && (
            <div className="space-y-3">
              {captionMode === "ai" && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Badge>
                    <Sparkles />
                    AI가 썼어요
                  </Badge>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={onRegenerate}
                    disabled={generating}
                  >
                    <RefreshCw className={cn(generating && "animate-spin")} />
                    {generating ? "다시 쓰는 중…" : "다른 스타일로 다시 쓰기"}
                  </Button>
                </div>
              )}
              {captionMode === "ai" && captionReviewNotes.length > 0 && (
                <div className="flex gap-2.5 rounded-lg border border-warn/40 bg-warn-soft px-3.5 py-3 text-sm text-ink-2">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warn" />
                  <div>
                    <p className="font-semibold">인스타 캡션을 올리기 전에 확인해 주세요</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4">
                      {captionReviewNotes.map((note) => (
                        <li key={note}>{note}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
              <CaptionResult
                ref={captionRef}
                contentId={contentId}
                captions={captions}
                savedAt={savedAt}
                thumbnails={thumbnailUrls}
                alwaysEditing
                title={captionMode === "ai" ? "AI 캡션" : "캡션"}
                addedEmpty={addedEmpty}
                onSaved={(c, at) => {
                  onCaptionsSaved(c);
                  onSavedAtChange(at);
                }}
              />
            </div>
          )
        )}
      </StepBody>
      <StepFooter>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={onPrev} disabled={generating}>
            이전
          </Button>
          {draftButton}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {blockReason && <span className="text-xs text-warn">{blockReason}</span>}
          <Button onClick={onNext} disabled={!canAdvance}>
            다음: {nextLabel}
          </Button>
        </div>
      </StepFooter>
    </>
  );
}

interface PresetSummary {
  id: string;
  name: string;
  description: string | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// 마지막 단계 위쪽 — 미리 보기 (예전 4단계, 2026-12-03 올릴 시각과 합침)
// ─────────────────────────────────────────────────────────────────────────────

function ReviewSection({
  selectedAccounts,
  selectedPlatforms,
  captions,
  validation,
  mediaType,
  mediaCount,
  thumbnailUrl,
  onJump,
  canComplete,
  missingCaptions,
}: {
  /** 비어 있으면 올리지 못하는 캡션 칸 */
  missingCaptions: string[];
  selectedAccounts: {
    id: string;
    platform: Platform;
    display_name: string | null;
  }[];
  selectedPlatforms: Platform[];
  captions: Captions | null;
  validation: ValidationResult | null;
  mediaType: MediaType;
  mediaCount: number;
  thumbnailUrl: string | null;
  onJump: (step: number) => void;
  canComplete: boolean;
}) {
  const verdicts = validation?.perPlatform ?? [];
  const blocked = verdicts.filter((v) => v.status === "blocked").length;
  const warned = verdicts.filter((v) => v.status === "warning").length;
  const captionCount = captionPlatformCount(captions);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {blocked > 0 ? (
          <Badge variant="destructive">
            <OctagonAlert />
            올릴 수 없는 플랫폼 {blocked}개
          </Badge>
        ) : warned > 0 ? (
          <Badge variant="warn">
            <AlertTriangle />
            확인 필요 {warned}개
          </Badge>
        ) : (
          <Badge variant="ok">
            <CircleCheck />
            미디어 규격 맞아요
          </Badge>
        )}
        {captions && missingCaptions.length > 0 ? (
          <Badge variant="destructive">
            <OctagonAlert />
            {missingCaptions.join(" · ")}이 비어 있어요
          </Badge>
        ) : captions && captionCount > 0 ? (
          <Badge variant="ok">
            <CircleCheck />
            캡션 {captionCount}개 플랫폼 썼어요
          </Badge>
        ) : captions ? (
          <Badge variant="secondary">캡션 없이 올려요</Badge>
        ) : (
          <Badge variant="destructive">
            <OctagonAlert />
            캡션을 아직 안 썼어요
          </Badge>
        )}
        <span className="ml-auto flex gap-1">
          <Button variant="ghost" size="sm" onClick={() => onJump(1)}>
            계정 바꾸기
          </Button>
          <Button variant="ghost" size="sm" onClick={() => onJump(2)}>
            {mediaType === "IMAGE" ? "사진" : mediaType === "VIDEO" ? "영상" : "올릴 것"} 바꾸기
          </Button>
        </span>
      </div>

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-[repeat(auto-fill,200px)]">
        {selectedPlatforms.map((p) => (
          <PreviewCard
            key={p}
            platform={p}
            accounts={selectedAccounts.filter((a) => a.platform === p)}
            captions={captions}
            verdict={verdicts.find((v) => v.platform === p)}
            mediaType={mediaType}
            mediaCount={mediaCount}
            thumbnailUrl={thumbnailUrl}
            onEdit={() => onJump(3)}
          />
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        실제 앱 화면과 줄바꿈 · 잘리는 위치가 조금 다를 수 있어요.
      </p>

      {!canComplete && (
        <div className="flex gap-2.5 rounded-lg bg-warn-soft px-3.5 py-3 text-sm text-ink-2">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warn" />
          <p>
            올릴 수 없는 항목이 있어요. 위 버튼으로 해당 단계로 돌아가 고쳐
            주세요.
          </p>
        </div>
      )}
    </div>
  );
}

function PreviewCard({
  platform,
  accounts,
  captions,
  verdict,
  mediaType,
  mediaCount,
  thumbnailUrl,
  onEdit,
}: {
  platform: Platform;
  accounts: { id: string; display_name: string | null }[];
  captions: Captions | null;
  verdict: PlatformVerdict | undefined;
  mediaType: MediaType;
  mediaCount: number;
  thumbnailUrl: string | null;
  onEdit: () => void;
}) {
  const text =
    platform === "YOUTUBE"
      ? captions?.youtube?.title
      : platform === "INSTAGRAM"
        ? captions?.instagram?.caption
        : platform === "THREADS"
          ? captions?.threads?.caption
          : captions?.tiktok?.caption;
  const firstLine = (text ?? "").split("\n")[0];
  const who = accounts[0]?.display_name ?? "";
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div
        className={cn(
          "relative overflow-hidden rounded-lg border bg-surface-2",
          mediaType === "VIDEO" ? "aspect-[9/16]" : "aspect-[4/5]",
        )}
      >
        {mediaType === "TEXT" ? (
          // 글만 올리는 스레드 게시물 — 글 카드로 보여 준다
          <div className="size-full space-y-1.5 overflow-hidden bg-card p-3 text-xs">
            <p className="truncate font-semibold">
              {who}
              {accounts.length > 1 && ` 외 ${accounts.length - 1}개`}
            </p>
            <p className="line-clamp-[12] whitespace-pre-line text-ink-2">
              {text || <span className="text-faint">글을 아직 안 썼어요</span>}
            </p>
          </div>
        ) : thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={thumbnailUrl} alt="" className="size-full object-cover" />
        ) : (
          <div className="grid size-full place-items-center text-faint">
            <ImageIcon className="size-8" />
          </div>
        )}
        {mediaType === "IMAGE" && mediaCount > 1 && (
          <span className="absolute top-2 right-2 rounded-md bg-card px-1.5 text-xs font-semibold tabular-nums">
            1 / {mediaCount}
          </span>
        )}
        {/* 캡션 미리보기: 어두운 미리보기 위 흰 글자 (DESIGN.md 2장 예외) */}
        {mediaType !== "TEXT" && (
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent p-3 pt-10 text-xs text-white">
            <p className="truncate font-semibold">
              {who}
              {accounts.length > 1 && ` 외 ${accounts.length - 1}개`}
            </p>
            {firstLine && (
              <p
                className={cn(
                  "mt-0.5 line-clamp-3",
                  platform === "YOUTUBE" && "font-semibold",
                )}
              >
                {firstLine}
              </p>
            )}
          </div>
        )}
      </div>
      <div className="flex items-center justify-between gap-1">
        <span className="flex min-w-0 items-center gap-1.5 text-xs">
          <PlatformIcon platform={platform} size={16} />
          <b className="truncate">{PLATFORM_LABEL[platform]}</b>
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {accounts.length}개 계정
          </span>
        </span>
        <Button variant="ghost" size="sm" onClick={onEdit} className="shrink-0 px-2">
          <Pencil />
          고치기
        </Button>
      </div>
      {verdict && verdict.status !== "ok" && (
        <VerdictBadge status={verdict.status} />
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 마지막 단계 — 미리 보기 + 올릴 시각 + 완료하면
// ─────────────────────────────────────────────────────────────────────────────

/** 카드를 올릴 페이지 중 공개하지 않은(비공개 · 일시 중지) 페이지 수 */
function hiddenMoaPages(targets: { id: string }[], pages: Record<string, MoaWizardPage>): number {
  return targets.filter((a) => pages[a.id]?.status !== "PUBLISHED").length;
}

function accountLabel(a: { platform: Platform; display_name: string | null }): string {
  const n = (a.display_name ?? "이름 없음").replace(/^@/, "");
  return a.platform === "INSTAGRAM" || a.platform === "THREADS" ? `@${n}` : `${PLATFORM_LABEL[a.platform]} ${n}`;
}

// 완료하면 일어나는 일 — 상품 · 댓글 단계에서 정한 것을 순서대로 한 줄씩(DESIGN.md 7장 2026-12-03)
function AfterComplete({
  scheduleMode,
  scheduledAt,
  moa,
  automations,
  series,
  onEdit,
  disabled,
}: {
  scheduleMode: ScheduleMode;
  scheduledAt: string;
  /** 모아링크에 올릴 상품이 없으면 null. hidden = 그중 공개하지 않은(비공개 · 일시 중지) 페이지 수 */
  moa: { pages: number; hidden: number; reveal: "POSTED" | "NOW" | "AT"; revealAt: string } | null;
  /** 자동화를 켠 계정 */
  automations: string[];
  series: { account: string; name: string; no: number; reply: boolean }[];
  onEdit: () => void;
  disabled?: boolean;
}) {
  const when = scheduleMode === "scheduled" ? (scheduledAt ? `${formatLocalInput(scheduledAt)} 게시` : "예약 시각에 게시") : "바로 게시";
  const lines: string[] = [when];
  if (moa && moa.pages > 0) {
    const at =
      moa.reveal === "NOW" ? "지금 바로" : moa.reveal === "AT" ? (moa.revealAt ? formatLocalInput(moa.revealAt) : "정한 시각에") : "게시되면";
    // 공개하지 않은 페이지의 카드는 아무도 볼 수 없다 — "공개"로 세지 않고 따로 알린다(2026-12-03)
    if (moa.pages > moa.hidden) lines.push(`${at} 모아링크 ${moa.pages - moa.hidden}곳에 카드 공개`);
    if (moa.hidden > 0) lines.push(`공개하지 않은 모아링크 ${moa.hidden}곳에 카드 추가 · 페이지를 공개해야 보여요`);
  }
  if (automations.length > 0) lines.push(`게시되면 댓글 자동화 시작 · ${automations.join(", ")}`);
  for (const s of series) lines.push(`${s.account} ${s.name} ${s.no}화로 기록${s.reply ? ` · ${s.no - 1}화 댓글에 답글` : ""}`);
  return (
    <div className="space-y-2 border-t pt-5">
      <div className="flex items-center justify-between gap-2">
        {/* 버튼 이름(바로 올리기 · 예약하기)에 맞춘다 — 예전엔 없는 "완료" 버튼을 가리켰다(2026-12-03) */}
        <p className="text-sm font-semibold text-ink-2">{scheduleMode === "scheduled" ? "예약하면" : "올리면"}</p>
        <Button variant="ghost" size="sm" onClick={onEdit} disabled={disabled}>
          <Pencil />
          상품 · 댓글 바꾸기
        </Button>
      </div>
      {lines.length === 1 ? (
        <p className="text-sm text-muted-foreground">게시만 해요</p>
      ) : (
        <ol className="space-y-1.5">
          {lines.map((l, i) => (
            <li key={`${i}:${l}`} className="flex items-start gap-2.5 text-sm">
              <span className="grid size-5 shrink-0 place-items-center rounded-full bg-surface-2 text-xs text-muted-foreground tabular-nums">
                {i + 1}
              </span>
              <span className="min-w-0">{l}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

// 자주 쓰는 시각 — 편성 칸(08 · 12 · 18 · 21시)과 같은 시각. 오늘은 30분 넘게 남은 시각만, 내일은 모두(2026-12-03).
const QUICK_TIMES = [8, 12, 18, 21] as const;
const QUICK_TODAY_MARGIN_MIN = 30;

function dayAt(dayOffset: 0 | 1, hour: number): string {
  const d = new Date();
  d.setDate(d.getDate() + dayOffset);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(hour)}:00`;
}

// 지금 시각(분 단위로 자른 ms) — 오늘 버튼 고르기 · 지난 시각 확인에 쓴다. 서버 · 첫 화면 그리기에선 null이라
// 브라우저에서 그린 뒤에 계산된다(시간대 · 하이드레이션 차이 없음). 같은 분 안에서는 같은 값이라 다시 그리지 않는다.
function subscribeMinute(onChange: () => void) {
  const t = setInterval(onChange, 30_000);
  return () => clearInterval(t);
}
function minuteNowMs(): number {
  return Math.floor(Date.now() / 60_000) * 60_000;
}
function useNowMinute(): number | null {
  return useSyncExternalStore(subscribeMinute, minuteNowMs, () => null);
}
/** datetime-local 값이 지금(분 단위)보다 앞인지 — 지금 시각을 아직 모르면 false */
function isPastLocal(v: string, nowMs: number | null): boolean {
  return !!v && nowMs !== null && Date.parse(v) < nowMs;
}

function Step5Schedule({
  reviewSection,
  canComplete,
  scheduleMode,
  scheduledAt,
  selectedAccountCount,
  hasTikTok,
  completing,
  onChangeMode,
  onChangeScheduledAt,
  onPrev,
  onComplete,
  error,
  draftButton,
  afterSection,
}: {
  /** 올리기 · 예약이 실패한 이유 — 마지막 단계는 버튼 옆에 보여 준다 */
  error: string | null;
  /** 계정마다 어떻게 보일지 — 맨 위에 보인다 */
  reviewSection: React.ReactNode;
  /** 막힌 항목(미디어 규격 · 캡션 없음)이 있으면 false — 올리기 버튼을 막는다 */
  canComplete: boolean;
  scheduleMode: ScheduleMode;
  scheduledAt: string;
  selectedAccountCount: number;
  // 틱톡은 비즈니스 API로 전체 공개로만 올라간다(lib/platforms/tiktok.ts — 비공개 옵션 없음)
  hasTikTok: boolean;
  completing: boolean;
  onChangeMode: (m: ScheduleMode) => void;
  onChangeScheduledAt: (v: string) => void;
  onPrev: () => void;
  onComplete: () => void;
  draftButton: React.ReactNode;
  /** 완료하면 일어나는 일 — 상품 · 댓글 단계에서 정한 것 */
  afterSection?: React.ReactNode;
}) {
  // 누른 빠른 시각("오늘 18" · "내일 8") — 날짜를 직접 바꾸면 해제한다. (값 비교에 현재 시각이 필요 없게 따로 기억)
  const [quickKey, setQuickKey] = useState<string | null>(null);
  const nowMs = useNowMinute();
  const nowMinute = nowMs === null ? null : new Date(nowMs).getHours() * 60 + new Date(nowMs).getMinutes();
  const quickTimes = [
    ...(nowMinute === null
      ? []
      : QUICK_TIMES.filter((h) => h * 60 - nowMinute > QUICK_TODAY_MARGIN_MIN).map((h) => ({ day: 0 as const, h, label: "오늘" }))),
    ...QUICK_TIMES.map((h) => ({ day: 1 as const, h, label: "내일" })),
  ];
  // 고른 시각이 이미 지났는지 — 그릴 때마다 지금과 비교한다(이어서 하기로 연 예전 예약 시각도 바로 알린다, 2026-12-03)
  const pastPicked = isPastLocal(scheduledAt, nowMs);
  // 예약을 골랐는데 시각이 비어 있으면 완료를 막는다 — 비어 있으면 바로 올라가 버린다.
  const missingTime = scheduleMode === "scheduled" && !scheduledAt;
  return (
    <>
      <StepBody>
        {reviewSection}

        <div className="space-y-1.5 border-t pt-5">
          <p className="text-sm font-semibold text-ink-2">올릴 때</p>
          <Segmented<ScheduleMode>
            ariaLabel="올릴 때"
            value={scheduleMode}
            onChange={onChangeMode}
            disabled={completing}
            options={[
              { value: "now", label: "바로 올리기" },
              { value: "scheduled", label: "시각 정해서 올리기" },
            ]}
          />
        </div>

        {scheduleMode === "scheduled" ? (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <p className="text-sm font-semibold text-ink-2">
                자주 쓰는 시각
              </p>
              <div className="flex flex-wrap gap-1.5">
                {quickTimes.map(({ day, h, label }) => {
                  const key = `${day}-${h}`;
                  const on = quickKey === key && !!scheduledAt;
                  return (
                    <Button
                      key={key}
                      variant="outline"
                      size="sm"
                      aria-pressed={on}
                      disabled={completing}
                      onClick={() => {
                        setQuickKey(key);
                        onChangeScheduledAt(dayAt(day, h));
                      }}
                      className={cn(
                        "tabular-nums",
                        on &&
                          "border-primary bg-brand-soft font-semibold text-primary hover:bg-brand-soft",
                      )}
                    >
                      {label} {String(h).padStart(2, "0")}:00
                    </Button>
                  );
                })}
              </div>
            </div>
            <div className="max-w-xs space-y-1.5">
              <FieldLabel htmlFor="scheduled-at">날짜 · 시각</FieldLabel>
              <input
                id="scheduled-at"
                type="datetime-local"
                value={scheduledAt}
                onChange={(e) => {
                  setQuickKey(null);
                  onChangeScheduledAt(e.target.value);
                }}
                disabled={completing}
                className="h-9 w-full rounded-md border border-input bg-card px-3 text-base sm:text-sm"
              />
              {missingTime && (
                <p className="text-xs text-risk">
                  날짜와 시각을 골라 주세요. 바로 올리려면 &lsquo;바로 올리기&rsquo;를 고르세요.
                </p>
              )}
              {!missingTime && pastPicked && (
                <p className="text-xs text-risk">이미 지난 시각이에요. 앞으로의 시각을 골라 주세요.</p>
              )}
            </div>
          </div>
        ) : (
          <div className="flex gap-2.5 rounded-lg bg-brand-soft px-3.5 py-3 text-sm text-ink-2">
            <Send className="mt-0.5 size-4 shrink-0 text-primary" />
            <p>&lsquo;바로 올리기&rsquo;를 누르면 곧 올라가기 시작해요. 진행은 배포 관리에서 볼 수 있어요.</p>
          </div>
        )}

        {hasTikTok && (
          <div className="flex gap-2.5 rounded-lg bg-brand-soft px-3.5 py-3 text-sm text-ink-2">
            <Info className="mt-0.5 size-4 shrink-0 text-primary" />
            <p>
              {/* 예약 모드에서 "바로 올라가요"는 틀린 말이라 시각을 맞춰 쓴다(2026-12-03) */}
              틱톡은 {scheduleMode === "scheduled" ? "예약한 시각에 " : ""}<b>전체 공개</b>로 올라가요. 비공개로 올리는 선택지는 없어요.
            </p>
          </div>
        )}

        {afterSection}
      </StepBody>
      <StepFooter>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={onPrev} disabled={completing}>
            이전
          </Button>
          {draftButton}
        </div>
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-3">
          {error && (
            <p role="alert" className="flex min-w-0 items-start gap-1.5 text-xs text-risk">
              <CircleAlert className="mt-px size-3.5 shrink-0" />
              {error}
            </p>
          )}
          <Button onClick={onComplete} disabled={!canComplete || completing || missingTime || (scheduleMode === "scheduled" && pastPicked)}>
            {scheduleMode === "scheduled" ? <CalendarCheck /> : <Send />}
            {completing
              ? "등록 중…"
              : scheduleMode === "scheduled"
                ? `${selectedAccountCount}개 계정에 예약하기`
                : `${selectedAccountCount}개 계정에 바로 올리기`}
          </Button>
        </div>
      </StepFooter>
    </>
  );
}
