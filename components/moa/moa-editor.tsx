"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { ArrowLeft, Copy, ExternalLink, Link2Off, Pause, Play, RefreshCw } from "lucide-react";
import { recheckPageLinks, refreshPageProducts, setPageStatus } from "@/app/(dashboard)/moa/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toast";
import type { BlockTotals, DayPoint, PageTotals } from "@/lib/moa/stats";
import type { MoaTheme } from "@/lib/moa/theme";
import { displayUrl, publicUrl } from "@/lib/moa/slug";
import { PAGE_STATUS_LABEL, type MoaBlockKind, type MoaPageView as PageData } from "@/lib/moa/types";
import { cn } from "@/lib/utils";
import { BlockList, type MoaPendingLink } from "./block-list";
import { MoaCampaigns, type MoaCampaignsData } from "./moa-campaigns";
import { DesignForm } from "./design-form";
import { MoaHistory, type MoaHistoryEntry } from "./moa-history";
import { MoaPageView } from "./moa-page-view";
import { MoaStats } from "./moa-stats";
import { SettingsForm } from "./settings-form";

export interface MoaStatsView {
  /** 기간(일) */
  days: number;
  totals: PageTotals;
  daily: DayPoint[];
  sources: (PageTotals & { source: string })[];
  blocks: BlockTotals[];
  blockMeta: { id: string; kind: MoaBlockKind; name: string; inAutoSection: boolean; deleted: boolean }[];
}

type Tab = "blocks" | "design" | "settings" | "stats" | "campaigns" | "history";

const TAB_LABEL: Record<Tab, string> = {
  blocks: "블록",
  design: "꾸미기",
  settings: "설정",
  stats: "통계",
  campaigns: "캠페인 링크 · QR",
  history: "변경 이력",
};

export function MoaEditor({
  page,
  tab,
  url,
  profileUrl,
  accountName,
  organizationId,
  canManage,
  otherPages,
  stats,
  sharedPages,
  pendingLinks,
  blockContent,
  history,
  campaigns,
}: {
  page: PageData;
  tab: Tab;
  url: string;
  /** 프로필에 넣을 주소(틱톡 계정이면 ?via=tiktok) — 주소 복사 · 안내에 쓴다 */
  profileUrl: string;
  accountName: string | null;
  organizationId: string;
  canManage: boolean;
  otherPages: { id: string; label: string }[];
  stats: MoaStatsView | null;
  /** 공통 블록 묶음 → 같은 블록이 들어 있는 다른 페이지 이름 */
  sharedPages: Record<string, string[]>;
  /** 콘텐츠 생성에서 연결해 공개를 기다리는 카드 (0065) */
  pendingLinks: MoaPendingLink[];
  /** 블록 id → 그 카드를 연결한 콘텐츠 이름 */
  blockContent: Record<string, string>;
  history: MoaHistoryEntry[] | null;
  campaigns: MoaCampaignsData | null;
}) {
  const [pending, start] = useTransition();
  const [draftTheme, setDraftTheme] = useState<MoaTheme | null>(null);
  const [confirmPause, setConfirmPause] = useState(false);
  const [confirmPublish, setConfirmPublish] = useState(false);
  // 미리보기 기준 시각 (공개 기간 판정)
  const [now] = useState(() => Date.now());

  const preview: PageData = draftTheme ? { ...page, theme: draftTheme } : page;

  const changeStatus = (status: "PUBLISHED" | "PAUSED") => {
    start(async () => {
      const res = await setPageStatus({ pageId: page.id, status });
      if (!res.ok) return toast(res.error, "risk");
      toast(status === "PUBLISHED" ? "페이지를 공개했어요." : "페이지를 일시 중지했어요.");
      setConfirmPause(false);
      setConfirmPublish(false);
    });
  };

  const checkNow = () => {
    start(async () => {
      const res = await refreshPageProducts({ pageId: page.id });
      if (!res.ok) return toast(res.error, "risk");
      toast(res.failed > 0 ? `상품 ${res.checked}개를 확인했어요. ${res.failed}개는 몰 응답이 없어 마지막 상태를 유지했어요.` : `상품 ${res.checked}개의 판매 상태를 확인했어요.`);
    });
  };

  const brokenLinks = page.blocks.filter((b) => b.linkStatus === "broken").length;
  const checkLinks = () => {
    start(async () => {
      const res = await recheckPageLinks({ pageId: page.id });
      if (!res.ok) return toast(res.error, "risk");
      toast(res.broken > 0 ? `링크 ${res.checked}개를 확인했어요. ${res.broken}개가 열리지 않아요.` : `링크 ${res.checked}개를 확인했어요. 모두 열려요.`);
    });
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(profileUrl);
      toast("주소를 복사했어요.");
    } catch {
      toast("복사하지 못했어요.", "risk");
    }
  };

  return (
    <main className="space-y-5 p-4 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <Link href="/moa" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
            <ArrowLeft className="size-3.5" /> 모아링크 목록
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold tracking-[-0.01em]">{page.title || `@${page.slug}`}</h1>
            <Badge variant={page.status === "PUBLISHED" ? "ok" : page.status === "PAUSED" ? "warn" : "secondary"}>{PAGE_STATUS_LABEL[page.status]}</Badge>
          </div>
          <div className="flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
            {accountName && <span>{accountName} 계정 · </span>}
            <span className="text-ink-2">{displayUrl(profileUrl)}</span>
            <Button variant="ghost" size="icon-sm" aria-label="주소 복사" onClick={copy}>
              <Copy />
            </Button>
            <a
              href={publicUrl(page.slug)}
              target="_blank"
              rel="noreferrer"
              aria-label="새 탭에서 열기"
              className="inline-flex size-8 items-center justify-center rounded-md hover:bg-muted"
            >
              <ExternalLink className="size-4" />
            </a>
          </div>
        </div>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={checkNow} disabled={pending}>
              <RefreshCw /> 판매 상태 지금 확인
            </Button>
            <Button variant="outline" onClick={checkLinks} disabled={pending}>
              <Link2Off /> 링크 지금 확인
            </Button>
            {page.status === "PUBLISHED" ? (
              <Button variant="outline" onClick={() => setConfirmPause(true)} disabled={pending}>
                <Pause /> 일시 중지
              </Button>
            ) : (
              <Button onClick={() => setConfirmPublish(true)} disabled={pending}>
                <Play /> {page.status === "PAUSED" ? "다시 공개하기" : "공개하기"}
              </Button>
            )}
          </div>
        )}
      </header>

      {page.status === "DRAFT" && (
        <p className="rounded-lg bg-brand-soft px-4 py-3 text-sm text-ink-2">
          아직 비공개예요. 블록과 디자인을 정리한 뒤 “공개하기”를 누르면 moa.cuma.co.kr/{page.slug}에서 열리고 방문 · 클릭이 집계돼요.
          공개한 날 {accountName ? `${accountName} 계정` : "이 계정"} 프로필 링크도 {displayUrl(profileUrl)}로 바꿔 주세요.
        </p>
      )}

      {brokenLinks > 0 && (
        <p className="rounded-lg bg-risk-soft px-4 py-3 text-sm text-risk">
          열리지 않는 링크가 {brokenLinks}개 있어요. 블록 목록에서 “링크 열리지 않음” 표시를 확인해 주세요(하루 한 번 자동 확인).
        </p>
      )}

      <nav className="inline-flex w-fit max-w-full items-center overflow-x-auto rounded-md border bg-surface-2 p-[2px]" aria-label="편집 메뉴">
        {(Object.keys(TAB_LABEL) as Tab[]).map((t) => (
          <Link
            key={t}
            href={`/moa/${page.id}${t === "blocks" ? "" : `?tab=${t}`}`}
            aria-current={t === tab ? "page" : undefined}
            className={cn(
              "inline-flex h-[30px] items-center rounded-[6px] px-4 text-xs font-medium whitespace-nowrap text-muted-foreground hover:text-foreground",
              t === tab && "bg-card font-semibold text-foreground shadow-[0_1px_2px_rgb(16_24_40/0.12)]",
            )}
          >
            {TAB_LABEL[t]}
          </Link>
        ))}
      </nav>

      {tab === "stats" && stats ? (
        <MoaStats pageId={page.id} stats={stats} />
      ) : tab === "campaigns" && campaigns ? (
        <MoaCampaigns pageId={page.id} slug={page.slug} baseUrl={url} data={campaigns} canManage={canManage} />
      ) : tab === "history" && history ? (
        <MoaHistory entries={history} canManage={canManage} />
      ) : (
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_400px]">
          <div className="min-w-0">
            {tab === "blocks" && (
              <BlockList
                page={page}
                organizationId={organizationId}
                canManage={canManage}
                otherPages={otherPages}
                sharedPages={sharedPages}
                pendingLinks={pendingLinks}
                blockContent={blockContent}
              />
            )}
            {tab === "design" && (
              <DesignForm page={page} organizationId={organizationId} canManage={canManage} otherPages={otherPages} onDraft={setDraftTheme} />
            )}
            {tab === "settings" && <SettingsForm page={page} organizationId={organizationId} canManage={canManage} />}
          </div>
          <aside className="lg:sticky lg:top-20" aria-label="휴대폰 미리보기">
            <p className="mb-2 text-xs text-muted-foreground">미리보기 — 방문자에게 보이는 모습(지금 시각 기준). 미리보기는 집계하지 않아요.</p>
            <div className="mx-auto h-[720px] w-full max-w-[390px] overflow-y-auto rounded-[28px] border-[6px] border-foreground/85 bg-card">
              <MoaPageView page={preview} now={now} linkBase={null} viewportHeight="708px" emptyHint="보이는 블록이 없어요. 왼쪽에서 블록을 추가해 주세요." />
            </div>
          </aside>
        </div>
      )}

      <ConfirmDialog
        open={confirmPause}
        title="페이지를 일시 중지할까요?"
        confirmLabel="일시 중지"
        pending={pending}
        onConfirm={() => changeStatus("PAUSED")}
        onClose={() => setConfirmPause(false)}
      >
        <p className="text-sm text-ink-2">
          방문자에게는 “페이지를 잠시 정리하고 있어요” 안내만 보여요. 프로필에 이 주소가 걸려 있다면 그동안 상품 링크를 누를 수 없어요.
        </p>
      </ConfirmDialog>
      <ConfirmDialog
        open={confirmPublish}
        title={page.status === "PAUSED" ? "페이지를 다시 공개할까요?" : "페이지를 공개할까요?"}
        confirmLabel={page.status === "PAUSED" ? "다시 공개하기" : "공개하기"}
        pending={pending}
        onConfirm={() => changeStatus("PUBLISHED")}
        onClose={() => setConfirmPublish(false)}
      >
        <div className="space-y-2 text-sm text-ink-2">
          <p>moa.cuma.co.kr/{page.slug}에서 누구나 열 수 있어요.</p>
          <p>
            공개하면 이 계정 댓글 자동화가 첫 댓글 · 답글에 “프로필 링크에서 #번호 검색하면 바로 찾을 수 있어요.” 줄을 붙여요.
            {accountName ? ` ${accountName} 계정` : " 이 계정"} 프로필 링크가 아직 다른 주소면 손님이 번호를 찾을 수 없으니, 지금 프로필 링크도 {displayUrl(profileUrl)}로 바꿔 주세요.
          </p>
        </div>
      </ConfirmDialog>
    </main>
  );
}
