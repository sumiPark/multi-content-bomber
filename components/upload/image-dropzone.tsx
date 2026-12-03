"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useDropzone, type FileRejection } from "react-dropzone";
import { Reorder } from "framer-motion";
import { Film, GripVertical, ImageUp, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { isVideoFile } from "@/lib/upload/media-kind";
import { previewUrlOf, releasePreviewUrl } from "@/lib/upload/preview-url";

const IMAGE_ACCEPT = {
  "image/jpeg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "image/webp": [".webp"],
};
// 인스타 캐러셀은 사진 · 영상을 섞을 수 있다(2026-11-10) — allowVideo일 때만 영상도 받는다.
const VIDEO_ACCEPT = {
  "video/mp4": [".mp4"],
  "video/quicktime": [".mov"],
};
const MAX_FILES = 10;
const MAX_SIZE = 25 * 1024 * 1024;
// 캐러셀 안 영상은 60초까지라 300MB(인스타가 안정적으로 받는 크기)면 충분하다.
const MAX_VIDEO_SIZE = 300 * 1024 * 1024;

const REJECT_MESSAGES: Record<string, string> = {
  "file-invalid-type": "지원하지 않는 형식이에요. JPG, PNG, WEBP만 올릴 수 있어요.",
  "file-too-large": "파일이 너무 커요. 25MB까지 올릴 수 있어요.",
  "too-many-files": `${MAX_FILES}장까지 올릴 수 있어요.`,
};
const VIDEO_REJECT_MESSAGES: Record<string, string> = {
  "file-invalid-type": "지원하지 않는 형식이에요. JPG, PNG, WEBP, MP4, MOV만 올릴 수 있어요.",
  "file-too-large": "파일이 너무 커요. 사진은 25MB, 영상은 300MB까지 올릴 수 있어요.",
};

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

interface SelectedImage {
  id: string;
  file: File;
  previewUrl: string;
}

interface ImageDropzoneProps {
  onChange?: (files: File[]) => void;
  // 이미 고른 파일 — 단계를 오가며 다시 그려져도 고른 사진이 사라지지 않게(2026-11-04).
  // 처음 그릴 때만 읽는다.
  initialFiles?: File[];
  // 영상(MP4 · MOV)도 받는다 — 인스타 캐러셀 전용(사진 · 영상 섞기).
  allowVideo?: boolean;
}

export function ImageDropzone({ onChange, initialFiles, allowVideo = false }: ImageDropzoneProps) {
  const [files, setFiles] = useState<SelectedImage[]>(() =>
    (initialFiles ?? []).map((file) => ({ id: crypto.randomUUID(), file, previewUrl: previewUrlOf(file) })),
  );
  const [error, setError] = useState<string | null>(null);
  // 영상 장의 길이(초) — 미리보기 영상이 메타데이터를 읽으면 채운다.
  const [durations, setDurations] = useState<Record<string, number>>({});
  const filesRef = useRef(files);
  filesRef.current = files;

  // Notify parent on every change (drop / remove / clear / reorder).
  // Intentional dep-list: parent passes a stable setter, re-running on
  // its identity would cause noisy re-emits.
  useEffect(() => {
    onChange?.(files.map((f) => f.file));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files]);

  const onDrop = useCallback(
    (accepted: File[], rejected: FileRejection[]) => {
      setError(null);
      const messages: string[] = [];

      // 거절된 파일만 빼고 나머지는 넣는다 — 예전엔 하나만 거절돼도 같이 고른 파일을 모두 버렸다(2026-12-03)
      if (rejected.length > 0) {
        const reason = rejected[0].errors[0];
        const why =
          (allowVideo ? VIDEO_REJECT_MESSAGES[reason.code] : undefined) ??
          REJECT_MESSAGES[reason.code] ??
          reason.message;
        messages.push(accepted.length > 0 ? `${rejected.length}개 파일은 넣지 않았어요. ${why}` : why);
      }

      const remaining = MAX_FILES - filesRef.current.length;
      if (accepted.length > remaining) {
        messages.push(`${MAX_FILES}장까지 올릴 수 있어서 ${accepted.length - remaining}개는 넣지 않았어요.`);
        accepted = accepted.slice(0, remaining);
      }
      if (messages.length > 0) setError(messages.join(" "));
      if (accepted.length === 0) return;

      const additions: SelectedImage[] = accepted.map((file) => ({
        id: crypto.randomUUID(),
        file,
        previewUrl: previewUrlOf(file),
      }));

      setFiles((prev) => [...prev, ...additions]);
    },
    [allowVideo],
  );

  const removeFile = (id: string) => {
    const target = filesRef.current.find((f) => f.id === id);
    if (target) releasePreviewUrl(target.file);
    setFiles((prev) => prev.filter((f) => f.id !== id));
  };

  const clearAll = () => {
    filesRef.current.forEach((f) => releasePreviewUrl(f.file));
    setFiles([]);
  };

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: allowVideo ? { ...IMAGE_ACCEPT, ...VIDEO_ACCEPT } : IMAGE_ACCEPT,
    // 영상을 받을 땐 크기를 종류별로 따로 본다(사진 25MB · 영상 300MB).
    maxSize: allowVideo ? MAX_VIDEO_SIZE : MAX_SIZE,
    validator: allowVideo
      ? (file) =>
          !isVideoFile(file) && file.size > MAX_SIZE
            ? { code: "file-too-large", message: VIDEO_REJECT_MESSAGES["file-too-large"] }
            : null
      : undefined,
    multiple: true,
    disabled: files.length >= MAX_FILES,
  });

  return (
    <div className="space-y-4">
      <div
        {...getRootProps()}
        className={cn(
          "flex flex-col items-center justify-center rounded-lg border-2 border-dashed px-6 py-12 text-center transition",
          files.length >= MAX_FILES
            ? "cursor-not-allowed border-muted-foreground/15 bg-muted/30"
            : "cursor-pointer",
          isDragActive
            ? "border-primary bg-primary/5"
            : "border-muted-foreground/25 hover:border-muted-foreground/50",
        )}
      >
        <input {...getInputProps()} />
        <ImageUp className="size-10 text-muted-foreground" />
        <p className="mt-3 text-sm font-medium">
          {files.length >= MAX_FILES
            ? `${MAX_FILES}장을 모두 채웠어요`
            : isDragActive
              ? "여기에 놓아 주세요"
              : allowVideo
                ? "사진 · 영상을 끌어다 놓거나 눌러서 고르기"
                : "사진을 끌어다 놓거나 눌러서 고르기"}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {allowVideo
            ? `JPG / PNG / WEBP / MP4 / MOV · 최대 ${MAX_FILES}개 · 사진 25MB · 영상 300MB 이하`
            : `JPG / PNG / WEBP · 최대 ${MAX_FILES}장 · 파일당 25MB 이하`}
        </p>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive" aria-live="polite">
          {error}
        </p>
      )}

      {files.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium">
              {allowVideo ? "고른 사진 · 영상" : "고른 사진"} ({files.length}/{MAX_FILES}) ·{" "}
              <span className="text-muted-foreground">
                끌어서 순서 바꾸기
              </span>
            </p>
            <Button variant="ghost" size="sm" onClick={clearAll}>
              모두 지우기
            </Button>
          </div>
          <Reorder.Group
            as="ul"
            axis="y"
            values={files}
            onReorder={setFiles}
            className="grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-5"
          >
            {files.map((item, index) => (
              <Reorder.Item
                key={item.id}
                value={item}
                as="li"
                whileDrag={{ scale: 1.05, zIndex: 10 }}
                className="group relative aspect-square cursor-grab overflow-hidden rounded-md border bg-muted active:cursor-grabbing"
              >
                {isVideoFile(item.file) ? (
                  <>
                    {/* 첫 프레임을 보여 주려고 #t=0.1 — 재생은 하지 않는다 */}
                    <video
                      src={`${item.previewUrl}#t=0.1`}
                      muted
                      playsInline
                      preload="metadata"
                      aria-label={item.file.name}
                      onLoadedMetadata={(e) => {
                        const d = e.currentTarget.duration;
                        if (Number.isFinite(d)) {
                          setDurations((prev) => ({ ...prev, [item.id]: d }));
                        }
                      }}
                      className="size-full object-cover pointer-events-none"
                    />
                    <span className="absolute right-1 bottom-1 inline-flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-xs font-medium text-white tabular-nums">
                      <Film className="size-3" />
                      {durations[item.id] !== undefined ? formatDuration(durations[item.id]) : "영상"}
                    </span>
                  </>
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={item.previewUrl}
                    alt={item.file.name}
                    className="size-full object-cover pointer-events-none"
                  />
                )}
                <span className="absolute left-1 top-1 rounded bg-black/60 px-1.5 py-0.5 text-xs font-medium text-white">
                  {index + 1}
                </span>
                <GripVertical className="absolute bottom-1 left-1 size-4 text-white opacity-0 drop-shadow transition group-hover:opacity-80" />
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    removeFile(item.id);
                  }}
                  onPointerDown={(e) => e.stopPropagation()}
                  aria-label={`${item.file.name} 제거`}
                  // 터치 화면엔 hover가 없어 늘 보이게 한다(pointer-coarse, 2026-12-03)
                  className="absolute right-1 top-1 rounded bg-black/60 p-1 text-white opacity-0 transition group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                >
                  <XIcon className="size-3" />
                </button>
              </Reorder.Item>
            ))}
          </Reorder.Group>
        </div>
      )}
    </div>
  );
}
