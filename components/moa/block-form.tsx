"use client";

import { useEffect, useState, useTransition } from "react";
import { Plus, Search, Trash2 } from "lucide-react";
import { addBlock, listMoaCategoryOptions, searchMoaProducts, updateBlock, type BlockFieldsInput, type ProductHit } from "@/app/(dashboard)/moa/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Segmented } from "@/components/ui/segmented";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import type { CategoryOption } from "@/lib/moa/categories";
import { SHOPS } from "@/lib/products/shops";
import {
  BLOCK_KIND_LABEL,
  DIVIDER_LINE_LABEL,
  DIVIDER_LINES,
  groupable,
  LINK_STYLE_LABEL,
  LINK_STYLES,
  linkStyleOf,
  parseVideoLink,
  parseYoutube,
  PRODUCT_LAYOUT_LABEL,
  PRODUCT_LAYOUTS,
  SOCIAL_LABEL,
  SOCIAL_TYPES,
  STICKER_COLOR,
  STICKER_KINDS,
  STICKERS,
  type DividerLine,
  type LinkStyle,
  type ProductLayout,
  type Sticker,
  type MoaBlockKind,
  type MoaBlockView,
  type SocialItem,
} from "@/lib/moa/types";
import { cn } from "@/lib/utils";
import { ImageField } from "./image-field";
import { Modal } from "./modal";

// 블록 추가 · 고치기 창. 종류마다 필요한 칸만 보여 준다.
//   상품: 이름 검색(수집한 상품) 또는 몰 상품 주소 붙여 넣기(광고 전용 상품도 됨)
//   공개 기간: 시작 · 종료 시각(비우면 항상). 행사 배너를 사람 손 없이 켜고 끈다.
//   품절 시 대체 상품 · 다른 페이지에도 넣기(공통 블록) — 0064
//   그룹 · 동영상 · 구분선 · 스티커 — 0066

export type BlockFormTarget =
  | { mode: "add"; kind: Exclude<MoaBlockKind, "AUTO_SECTION">; inAutoSection?: boolean; groupId?: string | null }
  | { mode: "edit"; block: MoaBlockView };

interface Picked {
  shop: keyof typeof SHOPS;
  productId: number;
  name: string;
  image: string | null;
  statusLabel?: string;
}

function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromLocalInput(v: string): string | null {
  return v ? new Date(v).toISOString() : null;
}

export function BlockForm({
  pageId,
  organizationId,
  target,
  otherPages,
  sharedWith,
  groups,
  onClose,
}: {
  pageId: string;
  organizationId: string;
  target: BlockFormTarget;
  /** 같은 블록을 같이 넣을 수 있는 다른 페이지 */
  otherPages: { id: string; label: string }[];
  /** 고치는 블록이 공통 블록이면 같이 들어 있는 다른 페이지 이름 */
  sharedWith: string[];
  /** 이 페이지의 그룹 (0066) */
  groups: { id: string; label: string }[];
  onClose: () => void;
}) {
  const [pending, start] = useTransition();
  const edit = target.mode === "edit" ? target.block : null;
  const kind: MoaBlockKind = edit ? edit.kind : target.mode === "add" ? target.kind : "LINK";
  const inAuto = edit ? edit.inAutoSection : target.mode === "add" && !!target.inAutoSection;

  const [title, setTitle] = useState(edit?.title ?? "");
  const [subtitle, setSubtitle] = useState(edit?.subtitle ?? "");
  const [url, setUrl] = useState(edit?.url ?? "");
  const [imageUrl, setImageUrl] = useState<string | null>(edit?.imageUrl ?? null);
  const [startsAt, setStartsAt] = useState(toLocalInput(edit?.startsAt ?? null));
  const [endsAt, setEndsAt] = useState(toLocalInput(edit?.endsAt ?? null));
  const [buttonLabel, setButtonLabel] = useState(edit?.data.buttonLabel ?? "");
  const [videoUrl, setVideoUrl] = useState(edit?.data.videoUrl ?? "");
  const [layout, setLayout] = useState<ProductLayout>(edit?.data.layout ?? "list");
  const [linkStyle, setLinkStyle] = useState<LinkStyle>(edit ? linkStyleOf(edit) : "simple");
  const [groupId, setGroupId] = useState<string>((edit ? edit.groupId : target.mode === "add" ? target.groupId : null) ?? "");
  const [showTitle, setShowTitle] = useState(edit?.data.showTitle ?? false);
  const [autoCategories, setAutoCategories] = useState<string[]>(edit?.data.autoCategories ?? []);
  const [line, setLine] = useState<DividerLine>(edit?.data.line ?? "solid");
  const [stickers, setStickers] = useState<Sticker[]>(edit?.data.stickers ?? []);
  const [items, setItems] = useState<SocialItem[]>(edit?.data.items ?? [{ type: "instagram", url: "" }]);
  const [picked, setPicked] = useState<Picked | null>(
    edit?.shopCode && edit.shopProductId
      ? { shop: edit.shopCode, productId: edit.shopProductId, name: edit.product?.name ?? `상품 ${edit.shopProductId}`, image: edit.product?.imageUrl ?? null }
      : null,
  );
  const [alt, setAlt] = useState<Picked | null>(
    edit?.alt
      ? { shop: edit.alt.shopCode, productId: edit.alt.productId, name: edit.alt.product?.name ?? `상품 ${edit.alt.productId}`, image: edit.alt.product?.imageUrl ?? null }
      : null,
  );
  const [useAlt, setUseAlt] = useState(!!edit?.alt);
  const [alsoIds, setAlsoIds] = useState<string[]>([]);
  const [onlyThis, setOnlyThis] = useState(false);
  // 배너는 주소 대신 상품과 연결할 수 있다(품절 규칙 적용)
  const [bannerTarget, setBannerTarget] = useState<"url" | "product">(kind === "BANNER" && edit?.shopCode ? "product" : "url");
  const [error, setError] = useState<string | null>(null);

  const titleText = edit ? `${BLOCK_KIND_LABEL[kind]} 고치기` : inAuto ? "최근 소개한 상품에 상품 추가" : `${BLOCK_KIND_LABEL[kind]} 추가`;

  const save = () => {
    setError(null);
    const fields: BlockFieldsInput = {
      title,
      subtitle,
      url: kind === "BANNER" && bannerTarget === "product" ? null : url || null,
      imageUrl,
      shop: (kind === "PRODUCT" || (kind === "BANNER" && bannerTarget === "product")) && picked ? picked.shop : null,
      productId: (kind === "PRODUCT" || (kind === "BANNER" && bannerTarget === "product")) && picked ? picked.productId : null,
      startsAt: fromLocalInput(startsAt),
      endsAt: fromLocalInput(endsAt),
      enabled: edit?.enabled ?? true,
      inAutoSection: inAuto,
      pinned: edit?.pinned ?? false,
      altShop: kind === "PRODUCT" && useAlt && alt ? alt.shop : null,
      altProductId: kind === "PRODUCT" && useAlt && alt ? alt.productId : null,
      data: {
        ...(edit?.data ?? {}),
        ...(kind === "PRODUCT" || kind === "LINK" ? { buttonLabel: buttonLabel || undefined } : {}),
        // 콘텐츠 연동이 채운 링크를 그대로 두면 자동 표시를 남기고, 사람이 바꾸면 사람 값으로 본다
        ...(kind === "PRODUCT"
          ? { videoUrl: videoUrl.trim() || undefined, videoAuto: videoUrl.trim() && videoUrl.trim() === edit?.data.videoUrl ? edit?.data.videoAuto : undefined }
          : {}),
        ...(kind === "LINK" ? { style: linkStyle } : {}),
        ...(kind === "GROUP" ? { showTitle, autoCategories: autoCategories.length > 0 ? autoCategories : undefined } : {}),
        ...(kind === "DIVIDER" ? { line } : {}),
        ...(STICKER_KINDS.includes(kind) ? { stickers: stickers.length > 0 ? stickers : undefined } : {}),
        ...(kind === "AUTO_SECTION" || kind === "GROUP" ? { layout } : {}),
        ...(kind === "SOCIAL" ? { items: items.filter((i) => i.url.trim()) } : {}),
      },
    };
    start(async () => {
      if (kind === "VIDEO" && !parseYoutube(url)) {
        setError("유튜브 영상 · 쇼츠 주소를 넣어 주세요.");
        return;
      }
      if (kind === "LINK" && (linkStyle === "card" || linkStyle === "background") && !imageUrl) {
        setError("카드 · 배경 스타일은 이미지를 올려 주세요.");
        return;
      }
      if (kind === "PRODUCT" && useAlt && !alt) {
        setError("대체 상품을 골라 주세요. 쓰지 않으려면 체크를 풀어 주세요.");
        return;
      }
      if (kind === "PRODUCT" && videoUrl.trim() && !parseVideoLink(videoUrl)) {
        setError("영상 링크는 유튜브 · 인스타그램 · 틱톡 게시물 주소만 넣을 수 있어요.");
        return;
      }
      const canGroup = groupable(kind) && !inAuto;
      const res = edit
        ? await updateBlock({ blockId: edit.id, fields, scope: onlyThis ? "this" : "all", groupId: canGroup ? groupId || null : undefined })
        : await addBlock({
            pageId,
            kind: kind as Exclude<MoaBlockKind, "AUTO_SECTION">,
            fields,
            alsoPageIds: inAuto || kind === "GROUP" ? [] : alsoIds,
            groupId: canGroup ? groupId || null : null,
          });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      toast(
        edit
          ? res.pages > 1
            ? `저장했어요. 공통 블록이라 ${res.pages}개 페이지에 같이 적용했어요.`
            : "저장했어요."
          : res.pages > 1
            ? `${res.pages}개 페이지에 추가했어요. 공통 블록으로 묶여서 고치기 · 켜기 · 끄기가 같이 적용돼요.`
            : "추가했어요.",
      );
      onClose();
    });
  };

  return (
    <Modal
      open
      title={titleText}
      onClose={onClose}
      footer={
        <>
          {error && <p className="mr-auto self-center text-xs text-risk">{error}</p>}
          <Button variant="outline" onClick={onClose} disabled={pending}>
            취소
          </Button>
          <Button onClick={save} disabled={pending}>
            {pending ? "저장 중…" : edit ? "저장" : "추가"}
          </Button>
        </>
      }
    >
      {(kind === "PRODUCT" || (kind === "BANNER" && bannerTarget === "product")) && (
        <ProductPicker picked={picked} onPick={setPicked} />
      )}

      {kind === "BANNER" && (
        <>
          <ImageField label="배너 이미지" value={imageUrl} onChange={setImageUrl} organizationId={organizationId} hint="가로로 긴 이미지를 권장해요(예: 1200×600). 5MB까지." />
          <div className="space-y-1.5">
            <p className="text-sm font-medium">누르면 갈 곳</p>
            <Segmented
              ariaLabel="배너 연결"
              value={bannerTarget}
              onChange={setBannerTarget}
              options={[
                { value: "url", label: "주소" },
                { value: "product", label: "몰 상품(품절 규칙 적용)" },
              ]}
            />
          </div>
          {bannerTarget === "url" && <Field label="주소" value={url} onChange={setUrl} placeholder="https://" />}
        </>
      )}

      {kind === "LINK" && (
        <>
          <LinkStylePicker value={linkStyle} onChange={setLinkStyle} />
          <Field label="버튼 이름" value={title} onChange={setTitle} placeholder="예시: 카카오톡 채널 문의" />
          <Field label="주소" value={url} onChange={setUrl} placeholder="https://" />
          <Field label="작은 설명 (선택)" value={subtitle} onChange={setSubtitle} />
          {linkStyle === "thumb" && (
            <ImageField label="작은 이미지 (선택)" value={imageUrl} onChange={setImageUrl} organizationId={organizationId} hint="버튼 왼쪽에 작은 정사각형으로 보여요." />
          )}
          {linkStyle === "card" && (
            <ImageField label="카드 이미지" value={imageUrl} onChange={setImageUrl} organizationId={organizationId} hint="가로 2:1 이미지를 권장해요(예: 1200×600). 위에 이미지, 아래에 버튼 이름이 보여요." />
          )}
          {linkStyle === "background" && (
            <ImageField label="배경 이미지" value={imageUrl} onChange={setImageUrl} organizationId={organizationId} hint="버튼 전체에 깔리고 글자가 보이도록 어둡게 덮어요. 가로로 긴 이미지를 권장해요." />
          )}
        </>
      )}

      {kind === "PRODUCT" && (
        <>
          <Field label="보일 이름 (비우면 몰 상품 이름)" value={title} onChange={setTitle} />
          <Field label="한 줄 소개 (선택)" value={subtitle} onChange={setSubtitle} placeholder="예시: 릴스에서 소개한 그 상품" />
          <Field label="버튼 문구 (비우면 “구매하기”)" value={buttonLabel} onChange={setButtonLabel} />
          <div className="space-y-1">
            <Field label="영상 링크 (선택)" value={videoUrl} onChange={setVideoUrl} placeholder="릴스 · 쇼츠 · 틱톡 주소" />
            {videoUrl.trim() && !parseVideoLink(videoUrl) ? (
              <p className="text-xs text-risk">유튜브 · 인스타그램 · 틱톡 게시물 주소가 아니에요.</p>
            ) : (
              <p className="text-xs text-muted-foreground">
                {edit?.data.videoAuto && videoUrl === edit.data.videoUrl
                  ? "콘텐츠 생성으로 올린 게시물 주소가 자동으로 들어갔어요. 바꾸면 이후 게시가 덮지 않아요."
                  : "넣으면 카드 아래에 영상 보기 버튼이 생겨요. 콘텐츠 생성으로 올린 상품은 게시 주소가 자동으로 들어가요."}
              </p>
            )}
          </div>
        </>
      )}

      {kind === "BANNER" && (
        <>
          <Field label="제목 (선택)" value={title} onChange={setTitle} />
          <Field label="설명 (선택)" value={subtitle} onChange={setSubtitle} />
        </>
      )}

      {kind === "HEADING" && (
        <>
          <Field label="제목" value={title} onChange={setTitle} placeholder="예시: 진행 중인 이벤트" />
          <div className="space-y-1.5">
            <Label>설명 (선택)</Label>
            <Textarea value={subtitle} onChange={(e) => setSubtitle(e.target.value)} rows={3} />
          </div>
        </>
      )}

      {kind === "AUTO_SECTION" && (
        <>
          <Field label="구역 제목" value={title} onChange={setTitle} placeholder="최근 소개한 상품" />
          <LayoutPicker value={layout} onChange={setLayout} />
        </>
      )}

      {kind === "SOCIAL" && <SocialItems items={items} onChange={setItems} />}

      {kind === "GROUP" && (
        <>
          <Field label="그룹 이름" value={title} onChange={setTitle} placeholder="예시: 12월 공동구매" />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={showTitle} onChange={(e) => setShowTitle(e.target.checked)} />
            <span>
              방문자 화면에 그룹 이름 보이기
              <span className="block text-xs text-muted-foreground">끄면 편집 화면에서만 묶음으로 보이고, 방문자에게는 안의 블록만 보여요.</span>
            </span>
          </label>
          <LayoutPicker value={layout} onChange={setLayout} hint="2칸 · 3칸이면 상품 카드만 나란히 놓이고, 링크 · 배너 같은 다른 블록은 한 줄을 다 써요." />
          <CategoryPicker value={autoCategories} onChange={setAutoCategories} />
          <p className="text-xs text-muted-foreground">그룹을 끄거나 공개 기간 밖이면 안에 든 블록이 모두 안 보여요. 블록마다 켜고 끈 값은 그대로 남아요.</p>
        </>
      )}

      {kind === "VIDEO" && (
        <>
          <Field label="유튜브 주소" value={url} onChange={setUrl} placeholder="https://www.youtube.com/watch?v=… 또는 /shorts/…" />
          {url && !parseYoutube(url) && <p className="-mt-2 text-xs text-risk">유튜브 영상 · 쇼츠 주소가 아니에요.</p>}
          <Field label="제목 (선택)" value={title} onChange={setTitle} />
          <Field label="설명 (선택)" value={subtitle} onChange={setSubtitle} />
          <ImageField
            label="썸네일 (선택)"
            value={imageUrl}
            onChange={setImageUrl}
            organizationId={organizationId}
            hint="비우면 유튜브 썸네일을 자동으로 보여 줘요. 누르면 유튜브로 이동해요."
          />
        </>
      )}

      {kind === "DIVIDER" && (
        <div className="space-y-1.5">
          <p className="text-sm font-medium">선 모양</p>
          <Segmented ariaLabel="선 모양" value={line} onChange={setLine} options={DIVIDER_LINES.map((v) => ({ value: v, label: DIVIDER_LINE_LABEL[v] }))} />
        </div>
      )}

      {STICKER_KINDS.includes(kind) && <StickerPicker value={stickers} onChange={setStickers} />}

      {groupable(kind) && !inAuto && groups.length > 0 && (
        <div className="space-y-1.5">
          <Label htmlFor="moa-block-group">그룹</Label>
          <select
            id="moa-block-group"
            value={groupId}
            onChange={(e) => setGroupId(e.target.value)}
            className="h-9 w-full rounded-md border border-input bg-card px-2 text-sm"
          >
            <option value="">그룹 밖</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.label}
              </option>
            ))}
          </select>
          {edit && (edit.groupId ?? "") !== groupId && <p className="text-xs text-muted-foreground">저장하면 옮긴 곳의 맨 아래로 가요.</p>}
        </div>
      )}

      {kind === "PRODUCT" && (
        <div className="space-y-2 rounded-md border p-3">
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" className="size-4 accent-primary" checked={useAlt} onChange={(e) => setUseAlt(e.target.checked)} />
            품절 · 판매 종료일 때 대신 보여 줄 상품
          </label>
          <p className="text-xs text-muted-foreground">
            원래 상품을 살 수 없으면 회색 카드 아래에 이 상품을 붙여요(“품절 상품 숨기기”를 켰으면 그 자리에 이 상품만 보여요). 대체 상품도 판매 상태를 같이 확인해서, 판매 중일 때만 보여요.
          </p>
          {useAlt && <ProductPicker label="대체 상품" picked={alt} onPick={setAlt} />}
        </div>
      )}

      {!edit && !inAuto && kind !== "GROUP" && otherPages.length > 0 && (
        <div className="space-y-2 rounded-md border p-3">
          <p className="text-sm font-medium">다른 페이지에도 넣기 (선택)</p>
          <p className="text-xs text-muted-foreground">고르면 같은 블록이 그 페이지 맨 아래에도 들어가고 공통 블록으로 묶여요. 나중에 고치기 · 켜기 · 끄기를 한 번에 할 수 있어요.</p>
          <div className="flex flex-wrap gap-x-4 gap-y-1.5">
            {otherPages.map((o) => (
              <label key={o.id} className="flex items-center gap-1.5 text-sm">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={alsoIds.includes(o.id)}
                  onChange={(e) => setAlsoIds((ids) => (e.target.checked ? [...ids, o.id] : ids.filter((id) => id !== o.id)))}
                />
                {o.label}
              </label>
            ))}
          </div>
        </div>
      )}

      {edit && sharedWith.length > 0 && (
        <div className="space-y-2 rounded-md bg-brand-soft p-3 text-sm text-ink-2">
          <p>공통 블록이에요. 저장하면 {sharedWith.join(", ")} 페이지에도 같이 적용돼요.</p>
          <label className="flex items-center gap-2">
            <input type="checkbox" className="size-4 accent-primary" checked={onlyThis} onChange={(e) => setOnlyThis(e.target.checked)} />
            이 페이지만 고치기 (공통 묶음에서 빼요)
          </label>
        </div>
      )}

      {kind !== "AUTO_SECTION" && kind !== "SOCIAL" && kind !== "HEADING" && kind !== "DIVIDER" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>공개 시작 (선택)</Label>
            <Input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label>공개 종료 (선택)</Label>
            <Input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} />
          </div>
          <p className="text-xs text-muted-foreground sm:col-span-2">비우면 항상 보여요. 정한 시각이 되면 자동으로 켜지고 꺼져요.</p>
        </div>
      )}
    </Modal>
  );
}

function Field({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="placeholder:text-faint" />
    </div>
  );
}

// 스티커 고르기 — 3개까지 (0066)
function StickerPicker({ value, onChange }: { value: Sticker[]; onChange: (v: Sticker[]) => void }) {
  const toggle = (s: Sticker) => onChange(value.includes(s) ? value.filter((v) => v !== s) : value.length >= 3 ? value : [...value, s]);
  return (
    <div className="space-y-1.5">
      <p className="text-sm font-medium">스티커 (선택, 3개까지)</p>
      <div className="flex flex-wrap gap-1.5">
        {STICKERS.map((s) => {
          const on = value.includes(s);
          return (
            <button
              key={s}
              type="button"
              aria-pressed={on}
              disabled={!on && value.length >= 3}
              onClick={() => toggle(s)}
              className={cn(
                "rounded-md border px-2.5 py-1 text-xs font-bold disabled:opacity-40",
                on ? "border-transparent text-white" : "bg-card text-muted-foreground hover:bg-muted",
              )}
              style={on ? { backgroundColor: STICKER_COLOR[s] } : undefined}
            >
              {s}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// 링크 스타일 고르기 — 칸마다 생김새를 작게 그려 보여 준다
function LinkStylePicker({ value, onChange }: { value: LinkStyle; onChange: (v: LinkStyle) => void }) {
  return (
    <div className="space-y-1.5">
      <p className="text-sm font-medium">스타일</p>
      <div className="grid grid-cols-4 gap-2" role="radiogroup" aria-label="링크 스타일">
        {LINK_STYLES.map((s) => {
          const on = s === value;
          return (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => onChange(s)}
              className={cn("flex flex-col items-center gap-1.5 rounded-md border bg-card p-2 hover:bg-muted", on && "border-primary ring-1 ring-primary")}
            >
              <span className="grid h-10 w-full place-items-center rounded bg-surface-2">
                <StyleSketch style={s} />
              </span>
              <span className={cn("text-xs", on ? "font-semibold text-foreground" : "text-muted-foreground")}>{LINK_STYLE_LABEL[s]}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function StyleSketch({ style }: { style: LinkStyle }) {
  const line = "h-1 rounded-full bg-muted-foreground/50";
  if (style === "thumb") {
    return (
      <span className="flex w-14 items-center gap-1 rounded bg-surface-3 p-1">
        <span className="size-3.5 shrink-0 rounded-sm bg-muted-foreground/40" />
        <span className="flex flex-1 flex-col gap-0.5">
          <span className={line} />
          <span className={cn(line, "w-2/3")} />
        </span>
      </span>
    );
  }
  if (style === "simple") {
    return (
      <span className="flex w-14 flex-col items-center gap-0.5 rounded bg-surface-3 px-1 py-1.5">
        <span className={cn(line, "w-3/4")} />
        <span className={cn(line, "w-1/2")} />
      </span>
    );
  }
  if (style === "card") {
    return (
      <span className="flex w-12 flex-col overflow-hidden rounded bg-surface-3">
        <span className="h-4 bg-muted-foreground/40" />
        <span className="flex justify-center py-1">
          <span className={cn(line, "w-3/4")} />
        </span>
      </span>
    );
  }
  return (
    <span className="flex h-6 w-14 flex-col items-center justify-center gap-0.5 rounded bg-[repeating-linear-gradient(135deg,var(--color-muted-foreground)_0_2px,transparent_2px_5px)] opacity-60">
      <span className="h-1 w-3/4 rounded-full bg-foreground/70" />
      <span className="h-1 w-1/2 rounded-full bg-foreground/70" />
    </span>
  );
}

function SocialItems({ items, onChange }: { items: SocialItem[]; onChange: (items: SocialItem[]) => void }) {
  const set = (i: number, patch: Partial<SocialItem>) => onChange(items.map((it, j) => (j === i ? { ...it, ...patch } : it)));
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">버튼</p>
      {items.map((it, i) => (
        <div key={i} className="flex gap-2">
          <select
            value={it.type}
            onChange={(e) => set(i, { type: e.target.value as SocialItem["type"] })}
            className="h-9 rounded-md border border-input bg-card px-2 text-sm"
            aria-label="종류"
          >
            {SOCIAL_TYPES.map((t) => (
              <option key={t} value={t}>
                {SOCIAL_LABEL[t]}
              </option>
            ))}
          </select>
          <Input
            value={it.url}
            onChange={(e) => set(i, { url: e.target.value })}
            placeholder={it.type === "email" ? "help@example.com" : it.type === "phone" ? "010-0000-0000" : "https://"}
            className="placeholder:text-faint"
          />
          <Button variant="ghost" size="icon" aria-label="버튼 빼기" onClick={() => onChange(items.filter((_, j) => j !== i))}>
            <Trash2 />
          </Button>
        </div>
      ))}
      {items.length < 12 && (
        <Button variant="outline" size="sm" onClick={() => onChange([...items, { type: "link", url: "" }])}>
          <Plus /> 버튼 추가
        </Button>
      )}
    </div>
  );
}

function ProductPicker({ label = "상품", picked, onPick }: { label?: string; picked: Picked | null; onPick: (p: Picked) => void }) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<ProductHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const search = () => {
    setError(null);
    start(async () => {
      const res = await searchMoaProducts({ query });
      if (!res.ok) {
        setError(res.error);
        setHits(null);
        return;
      }
      setHits(res.hits);
    });
  };

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{label}</p>
      {picked && (
        <div className="flex items-center gap-3 rounded-md border bg-surface-2 p-2.5">
          {picked.image ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={picked.image} alt="" className="size-12 rounded-md object-cover" />
          ) : (
            <div className="size-12 rounded-md bg-surface-3" />
          )}
          <div className="min-w-0 text-sm">
            <p className="truncate font-medium">{picked.name}</p>
            <p className="text-xs text-muted-foreground">
              {SHOPS[picked.shop].name} · {picked.productId}
              {picked.statusLabel ? ` · ${picked.statusLabel}` : ""}
            </p>
          </div>
        </div>
      )}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          search();
        }}
      >
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="상품 이름 또는 몰 상품 주소" className="placeholder:text-faint" />
        <Button type="submit" variant="outline" disabled={pending || !query.trim()}>
          <Search /> {pending ? "찾는 중…" : "찾기"}
        </Button>
      </form>
      <p className="text-xs text-muted-foreground">광고 · 공구 전용 상품처럼 목록에 없는 상품은 몰 상품 주소(…/product/번호)를 붙여 넣어 주세요.</p>
      {error && <p className="text-xs text-risk">{error}</p>}
      {hits && hits.length === 0 && <p className="text-xs text-muted-foreground">찾은 상품이 없어요.</p>}
      {hits && hits.length > 0 && (
        <ul className="max-h-64 divide-y overflow-y-auto rounded-md border">
          {hits.map((h) => (
            <li key={`${h.shop}:${h.productId}`}>
              <button
                type="button"
                className="flex w-full items-center gap-3 px-2.5 py-2 text-left hover:bg-muted"
                onClick={() => {
                  onPick({ shop: h.shop, productId: h.productId, name: h.name, image: h.image, statusLabel: h.statusLabel });
                  setHits(null);
                }}
              >
                {h.image ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={h.image} alt="" className="size-10 rounded object-cover" />
                ) : (
                  <div className="size-10 rounded bg-surface-3" />
                )}
                <div className="min-w-0 flex-1 text-sm">
                  <p className="truncate">{h.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {h.shopName}
                    {h.price != null ? ` · ${h.price.toLocaleString("ko-KR")}원` : ""}
                  </p>
                </div>
                <span className={`text-xs ${h.onSale ? "text-ok" : "text-warn"}`}>{h.statusLabel}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * 자동으로 넣을 카테고리 (2026-12-16, lib/moa/categories.ts) — 콘텐츠 생성으로 공개하는 상품 중
 * 고른 카테고리(하위 카테고리 포함) 상품은 "최근 소개한 상품" 대신 이 그룹 맨 위에 들어간다.
 */
function CategoryPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [options, setOptions] = useState<CategoryOption[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void listMoaCategoryOptions().then((res) => {
      if (!alive) return;
      if (res.ok) setOptions(res.options);
      else setError(res.error);
    });
    return () => {
      alive = false;
    };
  }, []);
  const shops = [...new Set((options ?? []).map((o) => o.shopName))];
  // 몰에서 없어진 카테고리를 골라 둔 경우 — 목록에 없어도 값은 남기고 알린다
  const missing = options ? value.filter((v) => !options.some((o) => o.key === v)) : [];
  const toggle = (key: string, on: boolean) => onChange(on ? [...value, key] : value.filter((v) => v !== key));

  return (
    <div className="space-y-1.5">
      <p className="text-sm font-medium">자동으로 넣을 카테고리 (선택)</p>
      <p className="text-xs text-muted-foreground">
        콘텐츠 생성으로 올린 상품 중 고른 카테고리(하위 카테고리 포함) 상품은 최근 소개한 상품 대신 이 그룹 맨 위에 들어가요. 여러 그룹이 같은 카테고리를 고르면 페이지에서 위에 있는 그룹에 들어가요.
      </p>
      {error ? (
        <p className="text-xs text-risk">{error}</p>
      ) : !options ? (
        <p className="text-xs text-muted-foreground">카테고리를 불러오는 중…</p>
      ) : (
        <div className="space-y-2 rounded-md border p-3">
          {shops.map((shop) => (
            <div key={shop} className="space-y-1">
              <p className="text-xs font-semibold text-ink-2">{shop}</p>
              <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                {options
                  .filter((o) => o.shopName === shop)
                  .map((o) => (
                    <label key={o.key} className="flex items-center gap-1.5 text-sm">
                      <input
                        type="checkbox"
                        className="size-4 accent-primary"
                        checked={value.includes(o.key)}
                        onChange={(e) => toggle(o.key, e.target.checked)}
                      />
                      {o.name}
                    </label>
                  ))}
              </div>
            </div>
          ))}
          {missing.length > 0 && (
            <p className="text-xs text-muted-foreground">
              지금은 몰에 없는 카테고리 {missing.length}개가 골라져 있어요.{" "}
              <button type="button" className="font-medium text-primary hover:underline" onClick={() => onChange(value.filter((v) => !missing.includes(v)))}>
                빼기
              </button>
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** 상품 진열 고르기 — 그룹 · "최근 소개한 상품" 구역 */
function LayoutPicker({ value, onChange, hint }: { value: ProductLayout; onChange: (v: ProductLayout) => void; hint?: string }) {
  return (
    <div className="space-y-1.5">
      <p className="text-sm font-medium">상품 진열</p>
      <Segmented
        ariaLabel="상품 진열"
        value={value}
        onChange={onChange}
        options={PRODUCT_LAYOUTS.map((l) => ({ value: l, label: PRODUCT_LAYOUT_LABEL[l] }))}
      />
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
