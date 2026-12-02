"use client";

import { useEffect, useRef, useState, useTransition, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  Clapperboard,
  Clock,
  Eye,
  EyeOff,
  Folder,
  GripVertical,
  Heading,
  Image as ImageIcon,
  Link2,
  MessageCircle,
  Minus,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Sparkles,
  Store,
  Trash2,
  X,
} from "lucide-react";
import { cancelContentLink, deleteBlock, moveBlock, reorderBlocks, toggleBlock } from "@/app/(dashboard)/moa/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toast";
import { LANDING_STATUS_LABEL, STATUS_FAIL_ALERT, formatPrice, inSchedule, saleDisplay } from "@/lib/moa/status";
import {
  BLOCK_KIND_LABEL,
  DIVIDER_LINE_LABEL,
  PRODUCT_LAYOUT_LABEL,
  SOCIAL_LABEL,
  type MoaBlockKind,
  type MoaBlockView,
  type MoaPageView,
} from "@/lib/moa/types";
import { cn } from "@/lib/utils";
import { BlockForm, type BlockFormTarget } from "./block-form";

// 블록 목록 — 손잡이를 끌어 순서 바꾸기 · 그룹 안팎으로 옮기기 · 켜기/끄기 · 고치기 · 지우기.
// "최근 소개한 상품" 구역 안 카드는 최근 소개 순(고정 먼저)이라 끌기 대신 고정으로 위에 둔다.
// 그룹(0066)은 안에 든 블록을 들여 보여 준다. 그룹을 끄면 안의 블록이 모두 숨는다.
// 끌기(2026-12-02): 목록 사이를 오가야 해서 직접 만든다. 끄는 동안 놓일 자리로 블록을 바로 옮겨 보이고,
//   그룹 이름 줄 아래 절반 ~ 그룹 상자 끝에서는 그 그룹 안, 그 밖에서는 메인 목록. 그룹 자체는 메인 목록 안에서만 움직인다.

const KIND_ICON: Record<MoaBlockKind, typeof Store> = {
  PRODUCT: Store,
  LINK: Link2,
  BANNER: ImageIcon,
  HEADING: Heading,
  SOCIAL: MessageCircle,
  AUTO_SECTION: Sparkles,
  GROUP: Folder,
  VIDEO: Clapperboard,
  DIVIDER: Minus,
};

/** 콘텐츠 생성에서 연결해 공개를 기다리는 카드 (0065) */
export interface MoaPendingLink {
  id: string;
  productName: string;
  imageUrl: string | null;
  price: number | null;
  landingStatus: string | null;
  contentTitle: string;
  reveal: "POSTED" | "NOW" | "AT";
  revealAt: string | null;
  /** 이 계정 게시가 끝났는지 */
  posted: boolean;
  lastError: string | null;
}

function shortTime(iso: string): string {
  return new Date(iso).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function pendingLabel(l: MoaPendingLink): string {
  if (l.reveal === "AT" && l.revealAt) return l.posted ? `${shortTime(l.revealAt)}에 공개` : `${shortTime(l.revealAt)} 이후 게시되면 공개`;
  if (l.reveal === "NOW") return "공개 다시 시도 중";
  return l.posted ? "곧 공개" : "게시되면 공개";
}

type Addable = Exclude<MoaBlockKind, "AUTO_SECTION">;
const ADDABLE: Addable[] = ["PRODUCT", "LINK", "BANNER", "VIDEO", "HEADING", "DIVIDER", "SOCIAL", "GROUP"];

function blockName(b: MoaBlockView): string {
  if (b.kind === "SOCIAL") return (b.data.items ?? []).map((i) => i.label || SOCIAL_LABEL[i.type]).join(" · ") || "버튼 없음";
  if (b.kind === "PRODUCT") return b.title || b.product?.name || `상품 ${b.shopProductId}`;
  if (b.kind === "AUTO_SECTION") return b.title || "최근 소개한 상품";
  if (b.kind === "DIVIDER") return `구분선 · ${DIVIDER_LINE_LABEL[b.data.line ?? "solid"]}`;
  return b.title || b.subtitle || b.url || BLOCK_KIND_LABEL[b.kind];
}

function scheduleBadge(b: MoaBlockView, now: number): string | null {
  if (b.startsAt && Date.parse(b.startsAt) > now) return `${shortTime(b.startsAt)} 공개 예정`;
  if (b.endsAt && Date.parse(b.endsAt) <= now) return "공개 기간 끝";
  if (b.endsAt) return `${shortTime(b.endsAt)}까지`;
  return null;
}

/** 끌기 손잡이 — 칸 전체가 아니라 손잡이로만 끈다(그룹 안에 또 블록이 있어서) */
function Grip({ enabled, onStart }: { enabled: boolean; onStart: (e: ReactPointerEvent<HTMLButtonElement>) => void }) {
  if (!enabled) return <span className="w-4 shrink-0" />;
  return (
    <button
      type="button"
      aria-label="끌어서 옮기기"
      title="끌어서 순서를 바꾸거나 그룹 안 · 밖으로 옮겨요"
      className="shrink-0 cursor-grab touch-none text-faint active:cursor-grabbing"
      onPointerDown={onStart}
    >
      <GripVertical className="size-4" />
    </button>
  );
}

type Orders = Record<string, string[]>;

/** id가 들어 있는 목록 — "main"(메인) 또는 그룹 id */
function parentOf(o: Orders, id: string): string {
  if ((o.main ?? []).includes(id)) return "main";
  return Object.keys(o).find((k) => k !== "main" && o[k].includes(id)) ?? "main";
}

/** id를 parent 목록의 index 자리로 옮긴 새 순서 (index는 id를 뺀 목록 기준) */
function moveInOrders(o: Orders, id: string, parent: string, index: number): Orders {
  const next: Orders = {};
  for (const [k, ids] of Object.entries(o)) next[k] = ids.filter((x) => x !== id);
  const list = next[parent] ?? [];
  list.splice(Math.max(0, Math.min(index, list.length)), 0, id);
  next[parent] = list;
  return next;
}

/** 편집 화면이 창 전체로 스크롤되는지, 안쪽 칸이 스크롤되는지 */
function scrollParentOf(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === "auto" || oy === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

export function BlockList({
  page,
  organizationId,
  canManage,
  otherPages,
  sharedPages,
  pendingLinks,
  blockContent,
}: {
  page: MoaPageView;
  organizationId: string;
  canManage: boolean;
  otherPages: { id: string; label: string }[];
  sharedPages: Record<string, string[]>;
  pendingLinks: MoaPendingLink[];
  blockContent: Record<string, string>;
}) {
  const [pending, start] = useTransition();
  const [form, setForm] = useState<BlockFormTarget | null>(null);
  const [removing, setRemoving] = useState<MoaBlockView | null>(null);
  const [removeAll, setRemoveAll] = useState(false);
  // 판매 중이 아닌 상품 카드를 끌 때 — 재입고되면 다시 켤지 묻는다 (0065)
  const [turningOff, setTurningOff] = useState<MoaBlockView | null>(null);
  const [reenable, setReenable] = useState(true);
  const sharedWith = (b: MoaBlockView | null): string[] => (b?.sharedKey ? (sharedPages[b.sharedKey] ?? []) : []);
  // 블록 추가 메뉴 — 맨 위 버튼(그룹 밖) 또는 그룹의 + 버튼(그 그룹)
  const [adding, setAdding] = useState<{ groupId: string | null } | null>(null);
  // 미리보기와 상태 배지가 같은 시각을 쓰게 한 번만 잰다
  const [now] = useState(() => Date.now());

  const groupBlocks = page.blocks.filter((b) => b.kind === "GROUP");
  const groupIds = new Set(groupBlocks.map((g) => g.id));
  const inGroup = (b: MoaBlockView) => !!b.groupId && groupIds.has(b.groupId);
  const byPosition = (a: MoaBlockView, b: MoaBlockView) => a.position - b.position;

  const main = page.blocks.filter((b) => !b.inAutoSection && !inGroup(b)).sort(byPosition);
  const childrenOf = (groupId: string) => page.blocks.filter((b) => b.groupId === groupId && !b.inAutoSection).sort(byPosition);
  // 서버에서 목록이 바뀌면(추가 · 삭제 · 저장 후 새로고침) 끌기 순서를 다시 맞춘다 — 메인과 그룹마다
  // "최근 소개한 상품" 구역 카드 — 고정 먼저, 그다음 최근 소개 순(끌어서 놓은 자리가 아니라 이 순서로 정해진다)
  const auto = page.blocks
    .filter((b) => b.inAutoSection)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || Date.parse(b.surfacedAt) - Date.parse(a.surfacedAt));
  const listKey = [
    main.map((b) => b.id).join(","),
    `auto:${auto.map((b) => b.id).join(",")}`,
    ...groupBlocks.map((g) => `${g.id}:${childrenOf(g.id).map((c) => c.id).join(",")}`),
  ].join("|");
  const freshOrders = () => {
    const o: Record<string, string[]> = { main: main.map((b) => b.id), auto: auto.map((b) => b.id) };
    for (const g of groupBlocks) o[g.id] = childrenOf(g.id).map((c) => c.id);
    return o;
  };
  const [orders, setOrders] = useState<Record<string, string[]>>(freshOrders);
  const [syncedKey, setSyncedKey] = useState(listKey);
  if (syncedKey !== listKey) {
    setSyncedKey(listKey);
    setOrders(freshOrders());
  }
  const byId = new Map(page.blocks.map((b) => [b.id, b]));

  // 상한을 넘어 안 보이는 카드 (고정 제외, 켜져 있고 판매 상태로 숨지 않은 것 기준)
  let shownUnpinned = 0;
  const pinnedCount = auto.filter((b) => b.pinned && b.enabled).length;
  const overLimit = new Set<string>();
  for (const b of auto) {
    if (b.pinned || !b.enabled) continue;
    if (saleDisplay(b.product?.landingStatus ?? null, page.hideSoldOut).kind === "hidden") continue;
    shownUnpinned++;
    if (shownUnpinned > Math.max(0, page.autoLimit - pinnedCount)) overLimit.add(b.id);
  }

  const run = <R extends { ok: true }>(fn: () => Promise<R | { ok: false; error: string }>, done: string | ((res: R) => string)) => {
    start(async () => {
      const res = await fn();
      if (!res.ok) return toast((res as { error: string }).error, "risk");
      toast(typeof done === "string" ? done : done(res as R));
    });
  };
  const withPages = (msg: string) => (res: { pages: number }) => (res.pages > 1 ? `${msg} 공통 블록이라 ${res.pages}개 페이지에 같이 적용했어요.` : msg);

  // ── 끌기 ──
  const listRef = useRef<HTMLDivElement>(null);
  // 끄는 동안 포인터가 움직일 때마다 최신 순서를 읽어야 해서 state와 같이 들고 있는다
  const ordersRef = useRef<Orders>(orders);
  useEffect(() => {
    ordersRef.current = orders;
  }, [orders]);
  const [dragId, setDragId] = useState<string | null>(null);
  // 끄는 동안 글자가 선택되지 않게
  useEffect(() => {
    if (!dragId) return;
    const prev = document.body.style.userSelect;
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.userSelect = prev;
    };
  }, [dragId]);
  const setLive = (next: Orders) => {
    ordersRef.current = next;
    setOrders(next);
  };

  /** 포인터 높이(y)에 놓으면 들어갈 자리 */
  const targetAt = (y: number, id: string, isGroup: boolean): { parent: string; index: number } => {
    const root = listRef.current;
    const o = ordersRef.current;
    if (!root) return { parent: parentOf(o, id), index: 0 };
    const q = (sel: string) => root.querySelector(sel);
    const mid = (el: Element) => {
      const r = el.getBoundingClientRect();
      return (r.top + r.bottom) / 2;
    };
    if (!isGroup) {
      // 그룹 이름 줄 아래 절반부터 그룹 상자 끝까지는 그 그룹 안
      for (const gid of o.main ?? []) {
        if (gid === id || byId.get(gid)?.kind !== "GROUP") continue;
        const head = q(`[data-group-head="${gid}"]`);
        const box = q(`[data-group-box="${gid}"]`);
        if (!head || !box) continue;
        const hr = head.getBoundingClientRect();
        if (y >= (hr.top + hr.bottom) / 2 && y <= box.getBoundingClientRect().bottom) {
          let index = 0;
          for (const k of (o[gid] ?? []).filter((x) => x !== id)) {
            const el = q(`[data-child-row="${k}"]`);
            if (el && mid(el) < y) index++;
          }
          return { parent: gid, index };
        }
      }
    }
    // "최근 소개한 상품" 구역 — 상품 카드만. 순서는 정할 수 없어서 맨 아래(사용자 결정), 원래 구역 카드는 제자리
    if (!isGroup && byId.get(id)?.kind === "PRODUCT") {
      const head = q("[data-auto-head]");
      const box = q("[data-auto-box]");
      if (head && box && y >= mid(head) && y <= box.getBoundingClientRect().bottom) {
        const list = o.auto ?? [];
        return { parent: "auto", index: list.includes(id) ? list.indexOf(id) : list.length };
      }
    }
    let index = 0;
    for (const m of (o.main ?? []).filter((x) => x !== id)) {
      const el = q(`[data-main-item="${m}"]`);
      if (el && mid(el) < y) index++;
    }
    return { parent: "main", index };
  };

  /** 놓았을 때 저장 — 같은 목록이면 순서만, 목록이 바뀌면 그룹 옮기기 + 옮긴 곳 순서 */
  const commitDrag = (id: string, origin: Orders, final: Orders) => {
    const from = parentOf(origin, id);
    const to = parentOf(final, id);
    if (from === to && (to === "auto" || (origin[to] ?? []).join(",") === (final[to] ?? []).join(","))) return;
    // 구역 맨 아래에 넣으면 개수 상한을 넘어 방문자에게 안 보일 수 있다 — 넣을 때 알린다
    const b = byId.get(id);
    const hiddenByLimit =
      to === "auto" &&
      !!b?.enabled &&
      auto.filter((a) => !a.pinned && a.enabled && saleDisplay(a.product?.landingStatus ?? null, page.hideSoldOut).kind !== "hidden").length + 1 >
        Math.max(0, page.autoLimit - pinnedCount);
    start(async () => {
      const res =
        from === to
          ? await reorderBlocks({ pageId: page.id, blockIds: final[to] ?? [] })
          : to === "auto"
            ? await moveBlock({ blockId: id, groupId: null, toAuto: true, orderIds: [] })
            : await moveBlock({ blockId: id, groupId: to === "main" ? null : to, orderIds: final[to] ?? [] });
      if (!res.ok) {
        setLive(origin);
        toast(res.error, "risk");
        return;
      }
      if (to === "auto") {
        return toast(
          hiddenByLimit
            ? `최근 소개한 상품 맨 아래에 넣었어요. 구역 개수 상한(고정 외 ${page.autoLimit}개)을 넘어 방문자에게는 안 보여요. 맨 위 고정을 누르면 보여요.`
            : "최근 소개한 상품 맨 아래에 넣었어요.",
          hiddenByLimit ? "risk" : "ok",
        );
      }
      const group = to === "main" ? null : byId.get(to);
      toast(
        from === to
          ? "순서를 저장했어요."
          : group
            ? `“${blockName(group)}” 그룹에 넣었어요.`
            : from === "auto"
              ? "최근 소개한 상품 구역 밖으로 꺼냈어요."
              : "그룹 밖으로 꺼냈어요.",
      );
    });
  };

  const startDrag = (e: ReactPointerEvent<HTMLButtonElement>, b: MoaBlockView) => {
    if (!canManage || pending || e.button !== 0) return;
    e.preventDefault();
    const id = b.id;
    const isGroup = b.kind === "GROUP";
    const origin = ordersRef.current;
    const scroller = scrollParentOf(listRef.current);
    setDragId(id);
    let lastY = e.clientY;
    let frame = 0;

    const apply = () => {
      const cur = ordersRef.current;
      const t = targetAt(lastY, id, isGroup);
      const curParent = parentOf(cur, id);
      if (t.parent === curParent && t.index === (cur[curParent] ?? []).indexOf(id)) return;
      setLive(moveInOrders(cur, id, t.parent, t.index));
    };
    // 화면 위 · 아래 끝 가까이 끌면 저절로 스크롤
    const tick = () => {
      const edge = 64;
      const box = scroller ? scroller.getBoundingClientRect() : null;
      const top = box ? box.top : 0;
      const bottom = box ? box.bottom : window.innerHeight;
      const dy = lastY < top + edge ? -Math.ceil((top + edge - lastY) / 4) : lastY > bottom - edge ? Math.ceil((lastY - bottom + edge) / 4) : 0;
      if (dy) {
        (scroller ?? window).scrollBy(0, dy);
        apply();
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);

    const onMove = (ev: PointerEvent) => {
      lastY = ev.clientY;
      apply();
    };
    const end = (commit: boolean) => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey);
      setDragId(null);
      if (commit) commitDrag(id, origin, ordersRef.current);
      else setLive(origin);
    };
    const onUp = () => end(true);
    const onCancel = () => end(false);
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") end(false);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey);
  };
  const grip = (b: MoaBlockView) => <Grip enabled={canManage} onStart={(e) => startDrag(e, b)} />;
  // 끌고 있는 블록 표시
  const lifted = (id: string) => dragId === id && "relative z-10 shadow-lg ring-2 ring-primary/40";

  const row = (b: MoaBlockView, grip: ReactNode) => {
    const Icon = KIND_ICON[b.kind];
    const sale = b.shopCode ? saleDisplay(b.product?.landingStatus ?? null, page.hideSoldOut) : null;
    const schedule = scheduleBadge(b, now);
    const price = b.kind === "PRODUCT" ? formatPrice(b.product?.price ?? null) : null;
    const shared = sharedWith(b);
    const memberCount = b.kind === "GROUP" ? childrenOf(b.id).length : 0;
    // 상품 번호 (0069) — 댓글 자동화 "#N 검색" 줄과 공개 페이지 번호 검색에 쓰는 번호
    const no = b.kind === "PRODUCT" && b.shopCode && b.shopProductId != null ? page.productNumbers?.[`${b.shopCode}:${b.shopProductId}`] : undefined;
    return (
      <div className={cn("flex items-center gap-2.5 px-3 py-2.5", !b.enabled && "opacity-60")}>
        {grip}
        {b.kind === "PRODUCT" && b.product?.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={b.imageUrl || b.product.imageUrl} alt="" className="size-9 shrink-0 rounded-md object-cover" />
        ) : (
          <span className="grid size-9 shrink-0 place-items-center rounded-md bg-surface-2 text-ink-2">
            <Icon className="size-4" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">
            {no && <span className="mr-1 text-muted-foreground tabular-nums">#{no}</span>}
            {blockName(b)}
          </p>
          <div className="mt-0.5 flex flex-wrap items-center gap-1">
            <span className="text-xs text-muted-foreground">{BLOCK_KIND_LABEL[b.kind]}</span>
            {b.kind === "GROUP" && <span className="text-xs text-muted-foreground tabular-nums">· 블록 {memberCount}개</span>}
            {b.kind === "GROUP" && b.data.showTitle && <Badge variant="secondary">이름 보임</Badge>}
            {(b.kind === "GROUP" || b.kind === "AUTO_SECTION") && b.data.layout && b.data.layout !== "list" && (
              <Badge variant="secondary">{PRODUCT_LAYOUT_LABEL[b.data.layout]} 진열</Badge>
            )}
            {price && <span className="text-xs text-muted-foreground tabular-nums">· {price}</span>}
            {(b.data.stickers ?? []).map((s) => (
              <Badge key={s} variant="secondary">
                {s}
              </Badge>
            ))}
            {b.source === "CONTENT" && <Badge variant="default">콘텐츠 연동</Badge>}
            {b.pinned && <Badge variant="default">고정</Badge>}
            {!b.enabled && <Badge variant="secondary">꺼짐</Badge>}
            {schedule && <Badge variant="secondary">{schedule}</Badge>}
            {sale && sale.kind !== "normal" && (
              <Badge variant={sale.kind === "hidden" ? "destructive" : "warn"}>
                {sale.label}
                {sale.kind === "hidden" && b.product?.landingStatus !== "deleted" ? " · 숨김" : ""}
              </Badge>
            )}
            {b.product?.landingStatus === "restricted" && <Badge variant="warn">{LANDING_STATUS_LABEL.restricted} · 확인 필요</Badge>}
            {b.product && b.product.failCount >= STATUS_FAIL_ALERT && <Badge variant="destructive">판매 상태 확인 실패</Badge>}
            {b.shopCode && !b.product?.checkedAt && <Badge variant="secondary">판매 상태 확인 전</Badge>}
            {overLimit.has(b.id) && <Badge variant="secondary">개수 상한 넘어 안 보임</Badge>}
            {shared.length > 0 && (
              <Badge variant="default" title={`같이 들어 있는 페이지: ${shared.join(", ")}`}>
                공통 블록 · {shared.length + 1}개 페이지
              </Badge>
            )}
            {b.alt && (
              <Badge variant="secondary" className="max-w-[240px]" title="품절 · 판매 종료일 때 대신 보여 줄 상품">
                <span className="truncate">품절 시 대체: {b.alt.product?.name ?? `상품 ${b.alt.productId}`}</span>
              </Badge>
            )}
            {b.linkStatus === "broken" && <Badge variant="destructive">링크 열리지 않음</Badge>}
            {!b.enabled && b.reenableOnRestock && <Badge variant="default">재입고되면 켜짐</Badge>}
          </div>
          {blockContent[b.id] && <p className="mt-0.5 truncate text-xs text-muted-foreground">“{blockContent[b.id]}” 콘텐츠에서 연결</p>}
          {b.linkStatus === "broken" && b.linkError && <p className="mt-0.5 text-xs text-risk">{b.linkError}</p>}
        </div>
        {canManage && (
          <div className="relative flex shrink-0 items-center">
            {b.kind === "GROUP" && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="이 그룹에 블록 추가"
                title="이 그룹에 블록 추가"
                aria-expanded={adding?.groupId === b.id}
                data-add-trigger
                onClick={() => setAdding((a) => (a?.groupId === b.id ? null : { groupId: b.id }))}
              >
                <Plus />
              </Button>
            )}
            {b.kind === "AUTO_SECTION" && (
              // 이 구역에는 상품 카드만 들어가서 메뉴 없이 바로 상품 추가 창을 연다
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="최근 소개한 상품에 추가"
                title="최근 소개한 상품에 추가"
                onClick={() => {
                  setAdding(null);
                  setForm({ mode: "add", kind: "PRODUCT", inAutoSection: true });
                }}
              >
                <Plus />
              </Button>
            )}
            {b.inAutoSection && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={b.pinned ? "고정 풀기" : "맨 위 고정"}
                title={b.pinned ? "고정 풀기" : "맨 위 고정"}
                disabled={pending}
                onClick={() => run(() => toggleBlock({ blockId: b.id, pinned: !b.pinned }), b.pinned ? "고정을 풀었어요." : "맨 위에 고정했어요.")}
              >
                {b.pinned ? <PinOff /> : <Pin />}
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={b.enabled ? "끄기" : "켜기"}
              title={b.enabled ? (b.kind === "GROUP" ? "그룹 전체 끄기(숨김)" : "끄기(숨김)") : b.kind === "GROUP" ? "그룹 전체 켜기" : "켜기"}
              disabled={pending}
              onClick={() => {
                // 판매 중이 아닌 상품 카드를 끌 때만 "재입고되면 다시 켜기"를 묻는다
                if (b.enabled && b.kind === "PRODUCT" && b.product?.landingStatus !== "on_sale") {
                  setReenable(true);
                  setTurningOff(b);
                  return;
                }
                const msg =
                  b.kind === "GROUP"
                    ? b.enabled
                      ? "그룹을 껐어요. 안의 블록이 모두 방문자에게 안 보여요."
                      : "그룹을 켰어요. 안에서 켜 둔 블록이 다시 보여요."
                    : b.enabled
                      ? "껐어요. 방문자에게 안 보여요."
                      : "켰어요.";
                run(() => toggleBlock({ blockId: b.id, enabled: !b.enabled }), withPages(msg));
              }}
            >
              {b.enabled ? <Eye /> : <EyeOff />}
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label="고치기" title="고치기" onClick={() => setForm({ mode: "edit", block: b })}>
              <Pencil />
            </Button>
            {b.kind !== "AUTO_SECTION" && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="지우기"
                title="지우기"
                onClick={() => {
                  setRemoveAll(false);
                  setRemoving(b);
                }}
              >
                <Trash2 />
              </Button>
            )}
            {b.kind === "GROUP" && adding?.groupId === b.id && (
              <div className="absolute top-full right-0 z-20">
                <AddMenu groupId={b.id} onPick={pick} onClose={() => setAdding(null)} />
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const pick = (kind: Addable, groupId: string | null) => {
    setAdding(null);
    setForm({ mode: "add", kind, groupId });
  };

  const groupBox = (g: MoaBlockView) => {
    const ids = orders[g.id] ?? [];
    const hidden = !g.enabled || !inSchedule(g, now);
    // 끌고 있는 블록이 지금 이 그룹 안 자리에 있으면 상자를 강조한다
    const dropping = !!dragId && dragId !== g.id && ids.includes(dragId);
    return (
      <div
        data-group-box={g.id}
        className={cn(
          "mx-3 mb-3 rounded-md border border-dashed bg-surface-2/60 transition-colors",
          hidden && "opacity-70",
          dropping && "border-primary bg-primary/5 opacity-100",
        )}
      >
        {hidden && ids.length > 0 && (
          <p className="border-b px-3 py-2 text-xs text-muted-foreground">
            {g.enabled ? "그룹 공개 기간 밖이라" : "그룹이 꺼져 있어"} 안의 블록이 모두 방문자에게 안 보여요.
          </p>
        )}
        {ids.length === 0 ? (
          <p className="px-3 py-4 text-center text-xs text-muted-foreground">
            {dragId && dragId !== g.id
              ? "여기에 놓으면 이 그룹에 들어가요."
              : "아직 블록이 없어요. + 버튼으로 추가하거나, 블록 손잡이를 끌어 이 상자에 놓아 주세요."}
          </p>
        ) : (
          <div className="divide-y">
            {ids.map((id) => {
              const c = byId.get(id);
              if (!c) return null;
              return (
                <div key={id} data-child-row={id} className={cn("bg-surface-2/60", lifted(id))}>
                  {row(c, grip(c))}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const mainIds = orders.main ?? [];
  const autoIds = orders.auto ?? [];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          위에서부터 페이지에 보이는 순서예요. 손잡이를 끌어 순서를 바꾸거나 그룹 · 최근 소개한 상품 구역 안 · 밖으로 옮기면 바로 저장돼요.
        </p>
        {canManage && (
          <div className="relative">
            <Button data-add-trigger onClick={() => setAdding((a) => (a && a.groupId === null ? null : { groupId: null }))} aria-expanded={adding?.groupId === null}>
              <Plus /> 블록 추가
            </Button>
            {adding?.groupId === null && (
              <div className="absolute right-0 z-20">
                <AddMenu groupId={null} onPick={pick} onClose={() => setAdding(null)} />
              </div>
            )}
          </div>
        )}
      </div>

      <div ref={listRef} className="divide-y rounded-lg border bg-card">
        {mainIds.map((id) => {
          const b = byId.get(id);
          if (!b) return null;
          return (
            <div key={id} data-main-item={id} className={cn("bg-card first:rounded-t-lg last:rounded-b-lg", lifted(id))}>
              {
                <>
                  {b.kind === "GROUP" ? (
                    <div data-group-head={b.id}>{row(b, grip(b))}</div>
                  ) : b.kind === "AUTO_SECTION" ? (
                    <div data-auto-head>{row(b, grip(b))}</div>
                  ) : (
                    row(b, grip(b))
                  )}
                  {b.kind === "GROUP" && groupBox(b)}
                  {b.kind === "AUTO_SECTION" && (
                    <div
                      data-auto-box
                      className={cn(
                        "mx-3 mb-3 rounded-md border border-dashed bg-surface-2/60 transition-colors",
                        // 다른 곳의 상품 카드를 끌어 이 구역에 놓으려는 중
                        !!dragId && !byId.get(dragId)?.inAutoSection && autoIds.includes(dragId) && "border-primary bg-primary/5",
                      )}
                    >
                      {pendingLinks.length > 0 && (
                        <div className="divide-y border-b">
                          {pendingLinks.map((l) => (
                            <div key={l.id} className="flex items-center gap-2.5 px-3 py-2.5">
                              <span className="w-4 shrink-0" />
                              {l.imageUrl ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img src={l.imageUrl} alt="" className="size-9 shrink-0 rounded-md object-cover opacity-70" />
                              ) : (
                                <span className="grid size-9 shrink-0 place-items-center rounded-md bg-surface-3 text-ink-2">
                                  <Store className="size-4" />
                                </span>
                              )}
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-sm font-medium">{l.productName}</p>
                                <div className="mt-0.5 flex flex-wrap items-center gap-1">
                                  {l.price != null && <span className="text-xs text-muted-foreground tabular-nums">{formatPrice(l.price)}</span>}
                                  <Badge variant="warn">
                                    <Clock />
                                    {pendingLabel(l)}
                                  </Badge>
                                  {l.landingStatus && l.landingStatus !== "on_sale" && (
                                    <Badge variant="secondary">{LANDING_STATUS_LABEL[l.landingStatus] ?? l.landingStatus}</Badge>
                                  )}
                                </div>
                                <p className="mt-0.5 truncate text-xs text-muted-foreground">
                                  {l.contentTitle ? `“${l.contentTitle}” 콘텐츠 · ` : ""}아직 방문자에게 안 보여요
                                  {l.lastError ? ` · 마지막 시도 실패: ${l.lastError}` : ""}
                                </p>
                              </div>
                              {canManage && (
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label="공개하지 않기"
                                  title="공개하지 않기"
                                  disabled={pending}
                                  onClick={() => run(() => cancelContentLink({ linkId: l.id }), "이 카드는 공개하지 않아요. 게시는 그대로예요.")}
                                >
                                  <X />
                                </Button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                      {autoIds.length === 0 && pendingLinks.length > 0 ? null : autoIds.length === 0 ? (
                        <p className="px-3 py-4 text-center text-xs text-muted-foreground">
                          {dragId && byId.get(dragId)?.kind === "PRODUCT"
                            ? "여기에 놓으면 이 구역 맨 아래에 들어가요."
                            : "아직 상품이 없어요. 콘텐츠를 올릴 때 모아링크에 연결하면 여기에 자동으로 들어와요. 위 줄의 + 버튼으로 넣거나 상품 카드를 끌어다 놓을 수도 있어요."}
                        </p>
                      ) : (
                        <div className="divide-y">
                          {autoIds.map((aid) => {
                            const a = byId.get(aid);
                            if (!a) return null;
                            return (
                              <div key={aid} data-auto-row={aid} className={cn("bg-surface-2/60", lifted(aid))}>
                                {row(a, grip(a))}
                              </div>
                            );
                          })}
                        </div>
                      )}
                      <p className="border-t px-3 py-2 text-xs text-muted-foreground">
                        최근 소개 순, 고정한 카드 먼저. 고정 외 최대 {page.autoLimit}개까지 보여요(설정에서 바꿀 수 있어요). 끌어다 넣은 상품은 맨 아래로 들어가요.
                      </p>
                    </div>
                  )}
                </>
              }
            </div>
          );
        })}
        {mainIds.length === 0 && <p className="px-3 py-8 text-center text-sm text-muted-foreground">블록이 없어요.</p>}
      </div>

      {form && (
        <BlockForm
          pageId={page.id}
          organizationId={organizationId}
          target={form}
          otherPages={otherPages}
          sharedWith={form.mode === "edit" ? sharedWith(form.block) : []}
          groups={groupBlocks.map((g) => ({ id: g.id, label: g.title || "이름 없는 그룹" }))}
          onClose={() => setForm(null)}
        />
      )}

      <ConfirmDialog
        open={!!turningOff}
        title="이 카드를 끌까요?"
        confirmLabel="끄기"
        pending={pending}
        onConfirm={() => {
          const b = turningOff;
          if (!b) return;
          setTurningOff(null);
          run(
            () => toggleBlock({ blockId: b.id, enabled: false, reenableOnRestock: reenable }),
            (res) => {
              const base = res.reenable ? "껐어요. 재입고되면 다시 켜요." : "껐어요. 방문자에게 안 보여요.";
              return res.pages > 1 ? `${base} 공통 블록이라 ${res.pages}개 페이지에 같이 적용했어요.` : base;
            },
          );
        }}
        onClose={() => setTurningOff(null)}
      >
        <p className="text-sm text-ink-2">“{turningOff ? blockName(turningOff) : ""}”을(를) 방문자에게 안 보이게 해요.</p>
        <label className="mt-3 flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={reenable} onChange={(e) => setReenable(e.target.checked)} />
          <span>
            재입고되면 다시 켜기
            <span className="block text-xs text-muted-foreground">
              지금 판매 중이 아니라서 물어봐요. 판매 상태 점검(3분마다)에서 판매 중이 확인되면 자동으로 켜요. 다른 이유로 내리는 거라면 체크를 풀어 주세요.
            </span>
          </span>
        </label>
      </ConfirmDialog>

      <ConfirmDialog
        open={!!removing}
        title={removing?.kind === "GROUP" ? "이 그룹을 지울까요?" : "이 블록을 지울까요?"}
        confirmLabel="지우기"
        danger
        pending={pending}
        onConfirm={() => {
          const b = removing;
          if (!b) return;
          setRemoving(null);
          run(
            () => deleteBlock({ blockId: b.id, scope: removeAll ? "all" : "this" }),
            b.kind === "GROUP" ? "그룹을 지웠어요. 안의 블록은 그 자리에 남아 있어요." : withPages("지웠어요. 지난 통계는 남아 있어요."),
          );
        }}
        onClose={() => setRemoving(null)}
      >
        {removing?.kind === "GROUP" ? (
          <p className="text-sm text-ink-2">
            “{blockName(removing)}” 그룹만 지워요. 안에 든 블록 {childrenOf(removing.id).length}개는 지우지 않고 그룹이 있던 자리에 그대로 남아요. 잘못 지웠으면 변경 이력에서 되돌릴 수 있어요.
          </p>
        ) : (
          <p className="text-sm text-ink-2">
            “{removing ? blockName(removing) : ""}”을(를) 페이지에서 지워요. 잠시 숨기려면 지우는 대신 끄기(눈 아이콘)를 써 주세요. 잘못 지웠으면 변경 이력에서 되돌릴 수 있어요.
          </p>
        )}
        {sharedWith(removing).length > 0 && (
          <label className="mt-3 flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={removeAll} onChange={(e) => setRemoveAll(e.target.checked)} />
            <span>
              다른 페이지에서도 같이 지우기
              <span className="block text-xs text-muted-foreground">{sharedWith(removing).join(", ")}</span>
            </span>
          </label>
        )}
      </ConfirmDialog>
    </div>
  );
}

/**
 * 블록 추가 메뉴. 그룹의 + 버튼에서 열면 그룹은 빠진다. 최근 소개한 상품은 그 구역 줄의 + 버튼으로 넣는다.
 * 메뉴 바깥을 누르거나 Esc를 누르면 닫힌다. 여는 버튼(data-add-trigger)은 제외 — 그 버튼은 스스로 열고 닫는다.
 */
function AddMenu({
  groupId,
  onPick,
  onClose,
}: {
  groupId: string | null;
  onPick: (kind: Addable, groupId: string | null) => void;
  onClose: () => void;
}) {
  const kinds = groupId ? ADDABLE.filter((k) => k !== "GROUP") : ADDABLE;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (!target || ref.current?.contains(target) || target.closest("[data-add-trigger]")) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  return (
    <div ref={ref} className="mt-1 w-60 rounded-lg border bg-card p-1 shadow-[0_8px_24px_rgb(16_24_40/.12),0_2px_6px_rgb(16_24_40/.08)]">
      {groupId && <p className="px-2.5 pt-1.5 pb-1 text-xs text-muted-foreground">이 그룹에 추가</p>}
      {kinds.map((k) => {
        const Icon = KIND_ICON[k];
        return (
          <button
            key={k}
            type="button"
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm hover:bg-muted"
            onClick={() => onPick(k, groupId)}
          >
            <Icon className="size-4 text-ink-2" /> {BLOCK_KIND_LABEL[k]}
          </button>
        );
      })}
    </div>
  );
}
