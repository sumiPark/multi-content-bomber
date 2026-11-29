"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import QRCode from "qrcode";
import { Copy, Download, Plus, QrCode, Trash2 } from "lucide-react";
import { createCampaign, deleteCampaign } from "@/app/(dashboard)/moa/actions";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";
import { formatRate, rate, type PageTotals } from "@/lib/moa/stats";
import { cn } from "@/lib/utils";
import { Modal } from "./modal";

// 캠페인 링크 · QR (0064) — 같은 페이지 주소 끝에 ?c=값 을 붙여 나눠 둔다.
// 스토리 · 광고 · 오프라인 전단 QR처럼 어디서 들어온 방문인지 따로 집계된다. 페이지 내용은 같다.

export interface MoaCampaignView {
  id: string;
  code: string;
  name: string;
}

export interface MoaCampaignsData {
  days: number;
  campaigns: MoaCampaignView[];
  /** 캠페인 값별 기간 합계 (목록에 없는 값도 포함) */
  stats: (PageTotals & { campaign: string })[];
  /** 같은 기간 페이지 전체 방문 (비중 비교용) */
  pageVisits: number;
}

const RANGES = [
  { days: 7, label: "7일" },
  { days: 30, label: "30일" },
  { days: 90, label: "90일" },
];

function withCampaign(base: string, code: string | null): string {
  return code ? `${base}?c=${encodeURIComponent(code)}` : base;
}

export function MoaCampaigns({
  pageId,
  slug,
  baseUrl,
  data,
  canManage,
}: {
  pageId: string;
  slug: string;
  baseUrl: string;
  data: MoaCampaignsData;
  canManage: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [adding, setAdding] = useState(false);
  const [qr, setQr] = useState<{ label: string; code: string | null } | null>(null);
  const [removing, setRemoving] = useState<MoaCampaignView | null>(null);

  const statOf = new Map(data.stats.map((s) => [s.campaign, s]));
  const known = new Set(data.campaigns.map((c) => c.code));
  const rows = [
    ...data.campaigns.map((c) => ({ id: c.id as string | null, code: c.code, name: c.name, registered: true })),
    // 목록에 없지만 ?c= 로 들어온 값 (직접 붙인 주소 · 지운 캠페인)
    ...data.stats.filter((s) => !known.has(s.campaign)).map((s) => ({ id: null, code: s.campaign, name: "", registered: false })),
  ].map((r) => {
    const s = statOf.get(r.code) ?? { views: 0, visits: 0, clicks: 0, clickVisits: 0 };
    return { ...r, ...s };
  });

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast("주소를 복사했어요.");
    } catch {
      toast("복사하지 못했어요.", "risk");
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted-foreground">
          같은 페이지 주소 끝에 캠페인 값(?c=)을 붙여 스토리 · 광고 · 전단 QR처럼 들어온 곳별로 방문 · 클릭을 나눠 집계해요. 페이지 내용은 같고, 몰로 넘어갈 때 utm_content에도 같은 값이 붙어요.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setQr({ label: "기본 주소", code: null })}>
            <QrCode /> 기본 주소 QR
          </Button>
          {canManage && (
            <Button onClick={() => setAdding(true)}>
              <Plus /> 캠페인 링크 만들기
            </Button>
          )}
        </div>
      </div>

      <nav className="inline-flex items-center rounded-md border bg-surface-2 p-[2px]" aria-label="기간">
        {RANGES.map((r) => (
          <Link
            key={r.days}
            href={`/moa/${pageId}?tab=campaigns&days=${r.days}`}
            aria-current={r.days === data.days ? "page" : undefined}
            className={cn(
              "inline-flex h-[30px] items-center rounded-[6px] px-3 text-xs font-medium text-muted-foreground hover:text-foreground",
              r.days === data.days && "bg-card font-semibold text-foreground shadow-[0_1px_2px_rgb(16_24_40/0.12)]",
            )}
          >
            {r.label}
          </Link>
        ))}
      </nav>

      <section className="overflow-x-auto rounded-lg border bg-card">
        <table className="w-full min-w-[760px] text-sm">
          <thead className="bg-surface-2 text-left text-xs text-muted-foreground">
            <tr>
              <th className="h-11 px-3.5 font-medium">캠페인</th>
              <th className="px-3.5 font-medium">주소</th>
              <th className="px-3.5 text-right font-medium">방문</th>
              <th className="px-3.5 text-right font-medium">클릭</th>
              <th className="px-3.5 text-right font-medium">클릭 전환율</th>
              <th className="px-3.5 text-right font-medium">전체 방문 중</th>
              <th className="w-[120px] px-3.5" />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={7} className="px-3.5 py-8 text-center text-muted-foreground">
                  아직 캠페인 링크가 없어요.
                </td>
              </tr>
            )}
            {rows.map((r) => {
              const url = withCampaign(baseUrl, r.code);
              return (
                <tr key={r.code} className="h-[52px] border-t">
                  <td className="px-3.5">
                    <span className="font-medium">{r.name || r.code}</span>
                    {!r.registered && (
                      <Badge variant="secondary" className="ml-1.5">
                        목록에 없는 값
                      </Badge>
                    )}
                  </td>
                  <td className="max-w-[260px] truncate px-3.5 text-xs text-ink-2">
                    moa.cuma.co.kr/{slug}?c={r.code}
                  </td>
                  <td className="px-3.5 text-right tabular-nums">{r.visits.toLocaleString("ko-KR")}</td>
                  <td className="px-3.5 text-right tabular-nums">{r.clicks.toLocaleString("ko-KR")}</td>
                  <td className="px-3.5 text-right tabular-nums">{formatRate(rate(r.clickVisits, r.visits))}</td>
                  <td className="px-3.5 text-right tabular-nums">{formatRate(rate(r.visits, data.pageVisits))}</td>
                  <td className="px-3.5">
                    <div className="flex justify-end">
                      <Button variant="ghost" size="icon-sm" aria-label="주소 복사" title="주소 복사" onClick={() => copy(url)}>
                        <Copy />
                      </Button>
                      <Button variant="ghost" size="icon-sm" aria-label="QR" title="QR" onClick={() => setQr({ label: r.name || r.code, code: r.code })}>
                        <QrCode />
                      </Button>
                      {canManage && r.id && (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label="지우기"
                          title="지우기"
                          onClick={() => setRemoving({ id: r.id!, code: r.code, name: r.name })}
                        >
                          <Trash2 />
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
      <p className="text-xs text-muted-foreground">
        한국 날짜 기준 · 이 탭을 열 때 오늘 것을 다시 집계해요. 같은 방문 안에서 캠페인 주소로 다시 들어오면 그 값으로 다시 집계돼요.
      </p>

      {adding && (
        <CampaignForm
          pageId={pageId}
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            router.refresh();
          }}
        />
      )}
      {qr && <QrModal label={qr.label} url={withCampaign(baseUrl, qr.code)} fileName={`moa-${slug}${qr.code ? `-${qr.code}` : ""}`} onClose={() => setQr(null)} />}

      <ConfirmDialog
        open={!!removing}
        title="캠페인 링크를 목록에서 뺄까요?"
        confirmLabel="빼기"
        danger
        pending={pending}
        onConfirm={() => {
          const c = removing;
          if (!c) return;
          start(async () => {
            const res = await deleteCampaign({ campaignId: c.id });
            if (!res.ok) return toast(res.error, "risk");
            toast("목록에서 뺐어요.");
            setRemoving(null);
            router.refresh();
          });
        }}
        onClose={() => setRemoving(null)}
      >
        <p className="text-sm text-ink-2">
          이름만 목록에서 빠져요. 이미 나간 주소 · QR은 계속 열리고, 그 방문은 “목록에 없는 값”으로 계속 집계돼요.
        </p>
      </ConfirmDialog>
    </div>
  );
}

function CampaignForm({ pageId, onClose, onDone }: { pageId: string; onClose: () => void; onDone: () => void }) {
  const [pending, start] = useTransition();
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);

  const save = () => {
    setError(null);
    start(async () => {
      const res = await createCampaign({ pageId, code, name });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      toast("캠페인 링크를 만들었어요.");
      onDone();
    });
  };

  return (
    <Modal
      open
      title="캠페인 링크 만들기"
      onClose={onClose}
      footer={
        <>
          {error && <p className="mr-auto self-center text-xs text-risk">{error}</p>}
          <Button variant="outline" onClick={onClose} disabled={pending}>
            취소
          </Button>
          <Button onClick={save} disabled={pending || !code.trim()}>
            {pending ? "만드는 중…" : "만들기"}
          </Button>
        </>
      }
    >
      <div className="space-y-1.5">
        <Label>이름 (관리용)</Label>
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="예시: 12월 스토리 공구" className="placeholder:text-faint" />
      </div>
      <div className="space-y-1.5">
        <Label>캠페인 값 (주소 끝 ?c=)</Label>
        <Input
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 40))}
          placeholder="예시: story-1201"
          className="placeholder:text-faint"
        />
        <p className="text-xs text-muted-foreground">영어 · 숫자 · 점(.) · 밑줄(_) · 하이픈(-)만, 40자까지. 몰 분석에도 이 값이 그대로 보여요.</p>
      </div>
    </Modal>
  );
}

function QrModal({ label, url, fileName, onClose }: { label: string; url: string; fileName: string; onClose: () => void }) {
  const [png, setPng] = useState<string | null>(null);
  const [svg, setSvg] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    Promise.all([
      QRCode.toDataURL(url, { width: 1024, margin: 2, errorCorrectionLevel: "M" }),
      QRCode.toString(url, { type: "svg", margin: 2, errorCorrectionLevel: "M" }),
    ])
      .then(([p, s]) => {
        if (!alive) return;
        setPng(p);
        setSvg(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(s)}`);
      })
      .catch(() => toast("QR을 만들지 못했어요.", "risk"));
    return () => {
      alive = false;
    };
  }, [url]);

  return (
    <Modal
      open
      title={`QR — ${label}`}
      onClose={onClose}
      footer={
        <>
          {svg && (
            <a href={svg} download={`${fileName}.svg`} className={buttonVariants({ variant: "outline" })}>
              <Download /> SVG (인쇄용)
            </a>
          )}
          {png && (
            <a href={png} download={`${fileName}.png`} className={buttonVariants()}>
              <Download /> PNG 받기
            </a>
          )}
        </>
      }
    >
      <div className="flex flex-col items-center gap-3">
        {png ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={png} alt={`${label} QR`} className="size-64 rounded-md border bg-white" />
        ) : (
          <div className="size-64 animate-pulse rounded-md bg-surface-2" />
        )}
        <p className="break-all text-center text-xs text-ink-2">{url}</p>
        <p className="text-center text-xs text-muted-foreground">인쇄 · 배포 전에 휴대폰 카메라로 찍어 페이지가 열리는지 확인해 주세요.</p>
      </div>
    </Modal>
  );
}
