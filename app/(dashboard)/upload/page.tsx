import { redirect } from "next/navigation";
import type { TemplateView } from "@/components/post-automations/types";
import { UploadWizard } from "@/components/upload/wizard/upload-wizard";
import { captionsSchema } from "@/lib/ai/caption-generator";
import { configSchema } from "@/lib/post-automations/config";
import { getCurrentProfile, getServerSupabase, getSessionUser } from "@/lib/auth";
import { loadMoaWizardPages } from "@/lib/moa/wizard-pages";
import { parseDraftState, type WizardDraft } from "@/lib/upload/draft";
import { itemThumbs } from "@/lib/upload/media-kind";

const DRAFT_THUMB_TTL_SECONDS = 600;

// 보관함 '이어서 하기' (0033) — 임시 저장했고 아직 발행을 등록하지 않은 콘텐츠만 연다.
async function loadDraft(
  supabase: Awaited<ReturnType<typeof getServerSupabase>>,
  contentId: string,
): Promise<WizardDraft | null> {
  type DraftRow = {
    id: string;
    media_type: "IMAGE" | "VIDEO" | "TEXT";
    media_urls: string[];
    metadata: unknown;
    ai_captions: unknown;
    updated_at: string;
    internal_title: string | null;
    draft_saved_at: string | null;
    draft_state: unknown;
    publish_jobs: { id: string }[];
  };
  const { data } = (await supabase
    .from("contents")
    .select(
      "id, media_type, media_urls, metadata, ai_captions, updated_at, internal_title, draft_saved_at, draft_state, publish_jobs!left(id)",
    )
    .eq("id", contentId)
    .not("draft_saved_at", "is", null)
    .maybeSingle()) as unknown as { data: DraftRow | null };
  if (!data || !data.draft_saved_at || data.publish_jobs.length > 0) return null;

  const captions = captionsSchema.safeParse(data.ai_captions);
  const state = parseDraftState(data.draft_state);
  if (!captions.success || !state) return null;

  const metadata =
    data.metadata && typeof data.metadata === "object" && !Array.isArray(data.metadata)
      ? (data.metadata as Record<string, unknown>)
      : {};
  // 캡션 분석 경로 — 저장된 값이 없으면 업로드 때 규칙대로(영상은 첫 프레임, 사진은 그대로). 글만이면 없다.
  if (state.analyzePaths.length === 0 && data.media_type !== "TEXT") {
    const thumb = metadata.thumbnail_path;
    state.analyzePaths =
      data.media_type === "VIDEO"
        ? typeof thumb === "string"
          ? [thumb]
          : []
        : // 사진 게시물에 섞인 영상 장은 첫 프레임(item_thumbs)으로 분석한다
          data.media_urls.map((p) => itemThumbs(metadata)[p] ?? p);
  }

  // 영상 표지 — 실제 게시와 같은 순서(표지 이미지 → 고른 장면). 미리 보기가 첫 장면만 보여 주던 문제(2026-12-03)
  const coverPath =
    data.media_type === "VIDEO"
      ? [metadata.cover_image_path, metadata.cover_path].find((x): x is string => typeof x === "string" && !!x)
      : undefined;
  const [{ data: signed }, { data: coverSigned }] = await Promise.all([
    state.analyzePaths.length > 0
      ? supabase.storage.from("media").createSignedUrls(state.analyzePaths, DRAFT_THUMB_TTL_SECONDS)
      : Promise.resolve({ data: [] as { signedUrl: string }[] }),
    coverPath
      ? supabase.storage.from("media").createSignedUrl(coverPath, DRAFT_THUMB_TTL_SECONDS)
      : Promise.resolve({ data: null }),
  ]);

  return {
    contentId: data.id,
    mediaType: data.media_type,
    mediaPaths: data.media_urls,
    metadata,
    captions: captions.data,
    savedAt: data.updated_at,
    draftSavedAt: data.draft_saved_at,
    thumbnailUrls: (signed ?? [])
      .map((x) => x.signedUrl)
      .filter((u): u is string => Boolean(u)),
    coverUrl: coverSigned?.signedUrl ?? null,
    internalTitle: data.internal_title ?? "",
    state,
  };
}

type Supabase = Awaited<ReturnType<typeof getServerSupabase>>;

// 댓글 · DM 자동화(0062) — 관리자 · 매니저만. 설정 창의 템플릿 목록.
async function loadAutomationTemplates(supabase: Supabase): Promise<TemplateView[]> {
  const { data: tpl } = await supabase
    .from("post_automation_templates")
    .select("id, name, config")
    .is("deleted_at", null)
    .order("created_at", { ascending: true });
  return (tpl ?? []).flatMap((t) => {
    const c = configSchema.safeParse(t.config);
    return c.success ? [{ id: t.id, name: t.name, config: c.data }] : [];
  });
}

export default async function UploadPage({
  searchParams,
}: {
  searchParams: Promise<{ draft?: string }>;
}) {
  const { draft: draftId } = await searchParams;
  const user = await getSessionUser();
  if (!user) redirect("/login");

  const profile = await getCurrentProfile();
  if (!profile?.organization_id) redirect("/onboarding");

  const supabase = await getServerSupabase();

  // group_id / account_groups는 0009 마이그레이션 이후. 타입 재생성 전이라 cast.
  type AccountRow = {
    id: string;
    platform: "YOUTUBE" | "INSTAGRAM" | "TIKTOK" | "THREADS";
    display_name: string | null;
    is_active: boolean;
    token_expires_at: string | null;
    group_id: string | null;
  };
  type GroupRow = {
    id: string;
    name: string;
    color: string;
  };

  const untypedSupabase = supabase as unknown as {
    from: (t: string) => {
      select: (cols: string) => {
        order: (
          col: string,
          opts: { ascending: boolean },
        ) => Promise<{ data: GroupRow[] | null }>;
      };
    };
  };

  // 임시 저장 · 모아링크 · 템플릿은 아래 목록과 서로 무관해 먼저 시작해 두고 함께 기다린다
  // (2026-12-01 속도 개선 — 예전엔 목록 → 임시 저장 → 모아링크 페이지 → 블록 → 템플릿을 차례로 기다렸다).
  const canManage = profile.role === "ADMIN" || profile.role === "MANAGER";
  const extras = Promise.all([
    draftId ? loadDraft(supabase, draftId) : null,
    // 모아링크 콘텐츠 연동(0065) — 관리자 · 매니저만. 계정마다 페이지와, 그 페이지에서 꺼 둔 상품 카드.
    canManage ? loadMoaWizardPages(supabase) : null,
    canManage ? loadAutomationTemplates(supabase) : null,
  ]).then(([initialDraft, moaPages, automationTemplates]) => ({ initialDraft, moaPages, automationTemplates }));

  // 토큰 만료(is_active=false) 계정도 목록에 남겨 마법사가 "비활성"으로 회색 표시한다
  // (선택은 불가). 연결 해제(0016)한 계정만 뺀다.
  const [accountsRes, presetsRes, groupsRes, seriesRes, seriesJobsRes] = await Promise.all([
    supabase
      .from("social_accounts")
      .select(
        "id, platform, display_name, is_active, token_expires_at, group_id",
      )
      .is("disconnected_at", null) as unknown as Promise<{
      data: AccountRow[] | null;
    }>,
    supabase
      .from("caption_presets")
      .select("id, name, description")
      .order("created_at", { ascending: false }),
    untypedSupabase
      .from("account_groups")
      .select("id, name, color")
      .order("created_at", { ascending: true }),
    // 시리즈 댓글 자동화(0017) — 마지막 단계의 "다음 화로 올리기" 선택지. 인스타 계정별 시리즈.
    supabase
      .from("series")
      .select("id, name, social_account_id, series_episodes(episode_no)")
      .is("deleted_at", null)
      .order("created_at", { ascending: true }),
    // 회차 번호는 올라갈 때 정해진다 — 아직 안 올라간 예약이 앞에 있으면 그만큼 뒤 번호가 된다
    supabase
      .from("publish_jobs")
      .select("series_id")
      .not("series_id", "is", null)
      .in("status", ["PENDING", "PROCESSING", "RETRYING"])
      .is("deleted_at", null),
  ]);

  const pendingBySeries = new Map<string, number>();
  for (const j of seriesJobsRes.data ?? []) {
    if (j.series_id) pendingBySeries.set(j.series_id, (pendingBySeries.get(j.series_id) ?? 0) + 1);
  }
  const seriesOptions = (seriesRes.data ?? []).map((s) => ({
    id: s.id,
    name: s.name,
    socialAccountId: s.social_account_id,
    pendingCount: pendingBySeries.get(s.id) ?? 0,
    nextEpisodeNo:
      Math.max(0, ...s.series_episodes.map((e) => e.episode_no)) + 1 + (pendingBySeries.get(s.id) ?? 0),
  }));

  // 스레드 계정도 다른 플랫폼처럼 1단계에서 고른다(0058).
  const contentAccounts = accountsRes.data ?? [];

  const { initialDraft, moaPages, automationTemplates } = await extras;

  return (
    <main className="p-4 sm:p-6 space-y-6">
      <header>
        <h1 className="text-xl font-bold tracking-[-0.01em]">콘텐츠 생성</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          사진이나 영상을 한 번 올리고, 계정마다 캡션을 맞춰 동시에 올려요.
        </p>
      </header>
      {draftId && !initialDraft && (
        <p className="rounded-lg bg-warn-soft px-3.5 py-3 text-sm text-ink-2">
          이어서 할 임시 저장을 찾을 수 없어요. 이미 발행을 등록했거나 지워졌을 수 있어요. 새로
          만들어 주세요.
        </p>
      )}
      <UploadWizard
        key={initialDraft?.contentId ?? "new"}
        initialDraft={initialDraft}
        organizationId={profile.organization_id}
        userId={user.id}
        socialAccounts={contentAccounts}
        accountGroups={groupsRes.data ?? []}
        presets={presetsRes.data ?? []}
        seriesOptions={seriesOptions}
        moaPages={moaPages}
        automationTemplates={automationTemplates}
      />
    </main>
  );
}
