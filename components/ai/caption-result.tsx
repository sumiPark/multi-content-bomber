"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { Check, Pencil, Sparkles, TriangleAlert, XIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { RelativeTime } from "@/components/ui/relative-time";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  updateCaptionsAction,
  type UpdateCaptionsResult,
} from "@/app/(dashboard)/actions";
import type { Captions } from "@/lib/ai/caption-generator";
import {
  cleanTopicTag,
  THREADS_MAX_TAG,
  THREADS_MAX_TEXT,
} from "@/lib/platforms/threads-text";
import {
  InstagramPreview,
  ThreadsPreview,
  TiktokPreview,
  YoutubeShortsPreview,
} from "./caption-previews";

interface CaptionResultProps {
  contentId: string;
  captions: Captions;
  savedAt: string;
  thumbnails: string[];
  initialEditing?: boolean;
  /**
   * 처음부터 칸을 바로 고칠 수 있게 둔다("수정" 버튼 없이). 업로드 마법사용 —
   * 다음 단계로 넘어갈 때 commit()이 저장하고, 중간에 "저장"으로 먼저 저장할 수도 있다.
   */
  alwaysEditing?: boolean;
  /** 저장 성공 시 부모에게 최신 캡션/저장시각을 알린다 (업로드 마법사 상태 동기화용). */
  onSaved?: (captions: Captions, savedAt: string) => void;
  /** 카드 제목 — 마법사에서 직접 쓰기면 "캡션"(직접 쓴 글에 "AI 캡션"이 붙지 않게, 2026-12-03) */
  title?: string;
  /**
   * 캡션을 쓴 뒤 계정을 더해 새로 생긴 플랫폼 칸(마법사, 2026-12-03). 그중 아직 빈 칸을 안내하고 탭에 표시한다.
   * onFill이 있으면(AI로 쓰기 모드) 빈 칸만 AI로 채우는 버튼을 보여 준다.
   */
  addedEmpty?: {
    keys: CaptionKey[];
    onFill?: (keys: CaptionKey[]) => void;
    filling?: boolean;
  };
}

type CaptionKey = "youtube" | "instagram" | "tiktok" | "threads";
const CAPTION_KEY_LABEL: Record<CaptionKey, string> = {
  youtube: "유튜브",
  instagram: "인스타그램",
  tiktok: "틱톡",
  threads: "스레드",
};

export interface CaptionResultHandle {
  /**
   * 미저장 편집이 있으면 저장하고 성공 여부를 반환한다. 변경분이 없으면 true.
   * 마법사가 "다음 단계"로 넘어가기 전에 직접 작성 초안을 확정 저장하는 용도.
   */
  commit: () => Promise<boolean>;
  /** 저장 여부와 상관없이 지금 칸에 적힌 글이 하나라도 있으면 true — 빈 캡션이면 지울 때 묻지 않는 데 쓴다 */
  hasText: () => boolean;
  /** 지금 칸에 적힌 캡션 — commit() 직후 부모 상태가 아직 바뀌기 전에 빈 칸을 확인하는 데 쓴다 */
  draft: () => Captions;
}

// 초안 어딘가에 공백 아닌 글자가 있는지(제목 · 본문 · 해시태그 · 카테고리 전부)
function draftHasText(value: unknown): boolean {
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.some(draftHasText);
  if (value && typeof value === "object") return Object.values(value).some(draftHasText);
  return false;
}

type YoutubeDraft = {
  title: string;
  description: string;
  hashtagsText: string;
  category: string;
};
type InstagramDraft = {
  caption: string;
  hashtagsText: string;
};
type TiktokDraft = {
  caption: string;
};
type ThreadsDraft = {
  caption: string;
  /** 주제 태그 하나(# 없이). 비우면 태그 없이 올라간다. */
  tag: string;
};

function extractHashtags(text: string): string[] {
  const matches = text.match(/#[^\s#]+/g);
  return matches ?? [];
}

function mergeTiktokCaption(caption: string, hashtags: string[]): string {
  if (hashtags.length === 0) return caption;
  const allInCaption = hashtags.every((h) => caption.includes(h));
  if (allInCaption) return caption;
  const trimmed = caption.trim();
  return trimmed + (trimmed ? "\n\n" : "") + hashtags.join(" ");
}

type DraftCaptions = {
  youtube?: YoutubeDraft;
  instagram?: InstagramDraft;
  tiktok?: TiktokDraft;
  threads?: ThreadsDraft;
};

function toDraft(c: Captions): DraftCaptions {
  return {
    youtube: c.youtube
      ? {
          title: c.youtube.title,
          description: c.youtube.description,
          hashtagsText: c.youtube.hashtags.join(" "),
          category: c.youtube.category ?? "",
        }
      : undefined,
    instagram: c.instagram
      ? {
          caption: c.instagram.caption,
          hashtagsText: c.instagram.hashtags.join(" "),
        }
      : undefined,
    tiktok: c.tiktok
      ? {
          caption: mergeTiktokCaption(c.tiktok.caption, c.tiktok.hashtags),
        }
      : undefined,
    threads: c.threads
      ? {
          caption: c.threads.caption,
          tag: (c.threads.hashtags[0] ?? "").replace(/^#+/, ""),
        }
      : undefined,
  };
}

function fromDraft(d: DraftCaptions): Captions {
  const splitHashtags = (s: string) =>
    s.trim().split(/\s+/).filter(Boolean);
  return {
    youtube: d.youtube
      ? {
          title: d.youtube.title.trim(),
          description: d.youtube.description.trim(),
          hashtags: splitHashtags(d.youtube.hashtagsText),
          category: d.youtube.category.trim(),
        }
      : undefined,
    instagram: d.instagram
      ? {
          caption: d.instagram.caption.trim(),
          hashtags: splitHashtags(d.instagram.hashtagsText),
        }
      : undefined,
    tiktok: d.tiktok
      ? {
          caption: d.tiktok.caption.trim(),
          hashtags: extractHashtags(d.tiktok.caption),
        }
      : undefined,
    threads: d.threads
      ? {
          caption: d.threads.caption.trim(),
          hashtags: d.threads.tag.trim() ? [`#${d.threads.tag.trim()}`] : [],
        }
      : undefined,
  };
}

// 스레드 글 · 태그가 올릴 수 있는 모양인지. 문제가 있으면 저장을 막는다(발행 때 잘리거나 태그가 빠지지 않게).
function threadsProblem(d: ThreadsDraft | undefined): string | null {
  if (!d) return null;
  if (d.caption.trim().length > THREADS_MAX_TEXT) {
    return `스레드 글은 ${THREADS_MAX_TEXT}자까지예요.`;
  }
  if (d.tag.trim() && !cleanTopicTag(d.tag)) {
    return `스레드 주제 태그는 띄어쓰기 · 마침표 · & 없이 ${THREADS_MAX_TAG}자까지예요.`;
  }
  return null;
}

export const CaptionResult = forwardRef<
  CaptionResultHandle,
  CaptionResultProps
>(function CaptionResult(
  {
    contentId,
    captions,
    savedAt,
    thumbnails,
    initialEditing = false,
    alwaysEditing = false,
    onSaved,
    title = "AI 캡션",
    addedEmpty,
  },
  ref,
) {
  const [isEditingState, setIsEditing] = useState(initialEditing);
  const isEditing = alwaysEditing || isEditingState;
  const [draft, setDraft] = useState<DraftCaptions>(() => toDraft(captions));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastSaved, setLastSaved] = useState(savedAt);

  // 마지막으로 저장된(또는 외부에서 받은) 초안 스냅샷 — dirty 판정 기준.
  const [baseline, setBaseline] = useState(() =>
    JSON.stringify(toDraft(captions)),
  );

  // 외부에서 captions가 교체되면(재생성 등) 편집 초안을 새 값으로 다시 동기화한다.
  // 마운트 시점 prop은 useState 초기화로 이미 반영됐으므로, 이후 변경분만 따라간다.
  const lastCaptionsRef = useRef(captions);
  useEffect(() => {
    if (captions !== lastCaptionsRef.current) {
      lastCaptionsRef.current = captions;
      const synced = toDraft(captions);
      setBaseline(JSON.stringify(synced));
      setDraft(synced);
    }
  }, [captions]);

  const dirty = useMemo(
    () => JSON.stringify(draft) !== baseline,
    [draft, baseline],
  );

  const activeTabs = useMemo(() => {
    const tabs: Array<"youtube" | "instagram" | "tiktok" | "threads"> = [];
    if (draft.youtube) tabs.push("youtube");
    if (draft.instagram) tabs.push("instagram");
    if (draft.tiktok) tabs.push("tiktok");
    if (draft.threads) tabs.push("threads");
    return tabs;
  }, [draft]);

  const threadsIssue = threadsProblem(draft.threads);
  // 새로 생긴 칸 중 아직 비어 있는 것 — 적는 대로 바로 사라진다
  const emptyAdded = (addedEmpty?.keys ?? []).filter((k) => draft[k] && !draftHasText(draft[k]));
  // 비워 두면 발행이 실패하는 칸(유튜브 제목 · 스레드 글)은 마법사가 따로 빨갛게 알린다. 인스타 · 틱톡은 캡션 없이 올라간다
  const emptyOptional = emptyAdded.filter((k) => k === "instagram" || k === "tiktok");
  const tabMark = (k: CaptionKey) =>
    emptyAdded.includes(k) ? (
      <span aria-label="비어 있음" className="ml-1 inline-block size-1.5 rounded-full bg-warn" />
    ) : null;

  // 실제 저장 로직 — 성공 여부 반환. 버튼/commit() 양쪽에서 재사용.
  const persist = useCallback(async (): Promise<boolean> => {
    const problem = threadsProblem(draft.threads);
    if (problem) {
      setError(problem);
      return false;
    }
    setSaving(true);
    setError(null);
    const next = fromDraft(draft);
    const result: UpdateCaptionsResult = await updateCaptionsAction({
      contentId,
      captions: next,
    });
    setSaving(false);
    if (!result.ok) {
      setError(result.error);
      return false;
    }
    setLastSaved(result.savedAt);
    setIsEditing(false);
    // 저장값으로 초안/기준선을 정규화해 dirty를 해제한다.
    const normalized = toDraft(next);
    lastCaptionsRef.current = next;
    setBaseline(JSON.stringify(normalized));
    setDraft(normalized);
    // 부모가 들고 있는 캡션 상태(예: 업로드 마법사)도 갱신해 검토 단계·단계 재진입 시 수정본이 유지되게 한다.
    onSaved?.(next, result.savedAt);
    return true;
  }, [draft, contentId, onSaved]);

  // 마법사가 단계를 넘기기 전 호출 — 미저장 편집이 있을 때만 저장한다.
  useImperativeHandle(
    ref,
    () => ({
      commit: async () => (dirty ? persist() : true),
      hasText: () => draftHasText(draft),
      draft: () => fromDraft(draft),
    }),
    [dirty, persist, draft],
  );

  function handleSave() {
    void persist();
  }

  function handleCancel() {
    setDraft(toDraft(captions));
    setIsEditing(false);
    setError(null);
  }

  if (activeTabs.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>{title}</CardTitle>
          <CardDescription>저장된 캡션이 없어요.</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div>
            <CardTitle>{title}</CardTitle>
            <CardDescription className="mt-1">
              {alwaysEditing
                ? "칸을 눌러 바로 고칠 수 있어요. 다음 단계로 넘어가면 저장돼요."
                : "플랫폼별 결과를 고칠 수 있어요."}
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            {alwaysEditing ? (
              <>
                {dirty ? (
                  <Badge variant="warn">저장 전</Badge>
                ) : (
                  <Badge variant="secondary">
                    저장됨 · <RelativeTime iso={lastSaved} />
                  </Badge>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={handleSave}
                  disabled={saving || !dirty}
                >
                  <Check className="size-4" />
                  {saving ? "저장 중..." : "저장"}
                </Button>
              </>
            ) : !isEditing ? (
              <Badge variant="secondary">
                저장됨 · <RelativeTime iso={lastSaved} />
              </Badge>
            ) : null}
            {alwaysEditing ? null : isEditing ? (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleCancel}
                  disabled={saving}
                >
                  <XIcon className="size-4" /> 취소
                </Button>
                <Button size="sm" onClick={handleSave} disabled={saving}>
                  <Check className="size-4" />
                  {saving ? "저장 중..." : "저장"}
                </Button>
              </>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setIsEditing(true)}
              >
                <Pencil className="size-4" /> 수정
              </Button>
            )}
          </div>
        </div>
        {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
        {emptyAdded.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2.5 rounded-lg border border-warn/40 bg-warn-soft px-3.5 py-3 text-sm text-ink-2">
            <TriangleAlert className="size-4 shrink-0 text-warn" />
            <p className="min-w-0 flex-1">
              새로 고른 {emptyAdded.map((k) => CAPTION_KEY_LABEL[k]).join(" · ")} 캡션이 비어 있어요.
              {emptyOptional.length > 0 &&
                ` ${emptyOptional.map((k) => CAPTION_KEY_LABEL[k]).join(" · ")}은 비워 두면 캡션 없이 올라가요.`}
            </p>
            {addedEmpty?.onFill && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => addedEmpty.onFill?.(emptyAdded)}
                disabled={addedEmpty.filling || saving}
              >
                <Sparkles className="size-4" />
                {addedEmpty.filling
                  ? "쓰는 중..."
                  : emptyAdded.length === 1
                    ? "이 플랫폼만 AI로 쓰기"
                    : `빈 플랫폼 ${emptyAdded.length}개만 AI로 쓰기`}
              </Button>
            )}
          </div>
        )}
      </CardHeader>
      <CardContent className="space-y-6">
        {thumbnails.length > 0 && (
          <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-5">
            {thumbnails.map((url, i) => (
              <li
                key={i}
                className="relative aspect-square overflow-hidden rounded-md border bg-muted"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={url}
                  alt={`이미지 ${i + 1}`}
                  className="size-full object-cover"
                />
                <span className="absolute left-1 top-1 rounded bg-black/60 px-1.5 py-0.5 text-xs font-medium text-white">
                  {i + 1}
                </span>
              </li>
            ))}
          </ul>
        )}

        <Tabs defaultValue={activeTabs[0]}>
          <TabsList
            className="grid w-full"
            style={{
              gridTemplateColumns: `repeat(${activeTabs.length}, minmax(0, 1fr))`,
            }}
          >
            {activeTabs.includes("youtube") && (
              <TabsTrigger value="youtube">유튜브{tabMark("youtube")}</TabsTrigger>
            )}
            {activeTabs.includes("instagram") && (
              <TabsTrigger value="instagram">인스타그램{tabMark("instagram")}</TabsTrigger>
            )}
            {activeTabs.includes("tiktok") && (
              <TabsTrigger value="tiktok">틱톡{tabMark("tiktok")}</TabsTrigger>
            )}
            {activeTabs.includes("threads") && (
              <TabsTrigger value="threads">스레드{tabMark("threads")}</TabsTrigger>
            )}
          </TabsList>

          {draft.youtube && (
            <TabsContent value="youtube" className="pt-4">
              <div className="grid gap-6 lg:grid-cols-[1fr_240px]">
                <div className="space-y-4">
                  <Field
                    label="제목 (100자 이내)"
                    value={draft.youtube.title}
                    readOnly={!isEditing}
                    rows={1}
                    onChange={(v) =>
                      setDraft({
                        ...draft,
                        youtube: { ...draft.youtube!, title: v },
                      })
                    }
                  />
                  <Field
                    label="설명 (5000자 이내, 타임스탬프/CTA 포함)"
                    value={draft.youtube.description}
                    readOnly={!isEditing}
                    rows={6}
                    onChange={(v) =>
                      setDraft({
                        ...draft,
                        youtube: { ...draft.youtube!, description: v },
                      })
                    }
                  />
                  <Field
                    label="카테고리"
                    value={draft.youtube.category}
                    readOnly={!isEditing}
                    rows={1}
                    onChange={(v) =>
                      setDraft({
                        ...draft,
                        youtube: { ...draft.youtube!, category: v },
                      })
                    }
                  />
                  <Field
                    label="해시태그 (최대 15개)"
                    value={draft.youtube.hashtagsText}
                    readOnly={!isEditing}
                    rows={3}
                    onChange={(v) =>
                      setDraft({
                        ...draft,
                        youtube: { ...draft.youtube!, hashtagsText: v },
                      })
                    }
                  />
                </div>
                <div className="lg:sticky lg:top-4 lg:self-start">
                  <YoutubeShortsPreview
                    title={draft.youtube.title}
                    description={draft.youtube.description}
                    hashtags={draft.youtube.hashtagsText
                      .trim()
                      .split(/\s+/)
                      .filter(Boolean)}
                    thumbnailUrl={thumbnails[0]}
                  />
                </div>
              </div>
            </TabsContent>
          )}

          {draft.instagram && (
            <TabsContent value="instagram" className="pt-4">
              <div className="grid gap-6 lg:grid-cols-[1fr_240px]">
                <div className="space-y-4">
                  <Field
                    label="캡션 (2200자 이내)"
                    value={draft.instagram.caption}
                    readOnly={!isEditing}
                    rows={8}
                    onChange={(v) =>
                      setDraft({
                        ...draft,
                        instagram: { ...draft.instagram!, caption: v },
                      })
                    }
                  />
                  <Field
                    label="해시태그 (3개 권장, 최대 5개)"
                    value={draft.instagram.hashtagsText}
                    readOnly={!isEditing}
                    rows={3}
                    onChange={(v) =>
                      setDraft({
                        ...draft,
                        instagram: { ...draft.instagram!, hashtagsText: v },
                      })
                    }
                  />
                </div>
                <div className="lg:sticky lg:top-4 lg:self-start">
                  <InstagramPreview
                    caption={draft.instagram.caption}
                    hashtags={draft.instagram.hashtagsText
                      .trim()
                      .split(/\s+/)
                      .filter(Boolean)}
                    thumbnailUrl={thumbnails[0]}
                  />
                </div>
              </div>
            </TabsContent>
          )}

          {draft.tiktok && (
            <TabsContent value="tiktok" className="pt-4">
              <div className="grid gap-6 lg:grid-cols-[1fr_240px]">
                <div className="space-y-4">
                  <Field
                    label="본문 (300자 이내, 해시태그 #는 본문 안에 직접 작성)"
                    value={draft.tiktok.caption}
                    readOnly={!isEditing}
                    rows={6}
                    onChange={(v) =>
                      setDraft({
                        ...draft,
                        tiktok: { ...draft.tiktok!, caption: v },
                      })
                    }
                  />
                  <p className="text-xs text-muted-foreground">
                    해시태그는 본문 안에 #으로 써 주세요. 저장하면 자동으로
                    뽑아 검색용 정보에 넣어요.
                  </p>
                </div>
                <div className="lg:sticky lg:top-4 lg:self-start">
                  <TiktokPreview
                    caption={draft.tiktok.caption}
                    thumbnailUrl={thumbnails[0]}
                  />
                </div>
              </div>
            </TabsContent>
          )}

          {draft.threads && (
            <TabsContent value="threads" className="pt-4">
              <div className="grid gap-6 lg:grid-cols-[1fr_240px]">
                <div className="space-y-4">
                  <div className="space-y-2">
                    <Field
                      label={`글 (${THREADS_MAX_TEXT}자 이내)`}
                      value={draft.threads.caption}
                      readOnly={!isEditing}
                      rows={8}
                      onChange={(v) =>
                        setDraft({
                          ...draft,
                          threads: { ...draft.threads!, caption: v },
                        })
                      }
                    />
                    <p
                      className={
                        draft.threads.caption.trim().length > THREADS_MAX_TEXT
                          ? "text-right text-xs tabular-nums text-destructive"
                          : "text-right text-xs tabular-nums text-muted-foreground"
                      }
                    >
                      {draft.threads.caption.trim().length}/{THREADS_MAX_TEXT}자
                    </p>
                  </div>
                  <Field
                    label="주제 태그 (1개, # 없이)"
                    value={draft.threads.tag}
                    readOnly={!isEditing}
                    rows={1}
                    onChange={(v) =>
                      setDraft({
                        ...draft,
                        threads: { ...draft.threads!, tag: v.replace(/^#+/, "") },
                      })
                    }
                  />
                  <p className="text-xs text-muted-foreground">
                    스레드는 태그를 한 개만 붙여요. 글 안에 쓴 #태그는 올릴 때 제외돼요.
                  </p>
                  {threadsIssue && (
                    <p className="text-xs text-destructive">{threadsIssue}</p>
                  )}
                </div>
                <div className="lg:sticky lg:top-4 lg:self-start">
                  <ThreadsPreview
                    caption={draft.threads.caption}
                    topicTag={draft.threads.tag.trim()}
                    thumbnailUrl={thumbnails[0]}
                  />
                </div>
              </div>
            </TabsContent>
          )}
        </Tabs>
      </CardContent>
    </Card>
  );
});

function Field({
  label,
  value,
  readOnly,
  rows,
  onChange,
}: {
  label: string;
  value: string;
  readOnly: boolean;
  rows: number;
  onChange: (v: string) => void;
}) {
  const id = useId();
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Textarea
        id={id}
        value={value}
        readOnly={readOnly}
        rows={rows}
        onChange={(e) => onChange(e.target.value)}
        className={readOnly ? "cursor-default bg-muted/30" : ""}
      />
    </div>
  );
}
