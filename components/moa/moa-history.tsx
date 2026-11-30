"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { RotateCcw } from "lucide-react";
import { restoreHistory } from "@/app/(dashboard)/moa/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { RelativeTime } from "@/components/ui/relative-time";
import { toast } from "@/components/ui/toast";

// 변경 이력 (0064) — 바꾸기 직전 상태를 90일 동안 남긴다. 한 건을 골라 그 변경 직전으로 되돌린다.

export interface MoaHistoryEntry {
  id: number;
  action: string;
  summary: string;
  createdAt: string;
  actorName: string | null;
}

const ACTION_LABEL: Record<string, string> = {
  SETTINGS: "설정",
  THEME: "디자인",
  AVATAR: "프로필 사진",
  BLOCK_ADD: "블록 추가",
  BLOCK_EDIT: "블록 고침",
  BLOCK_TOGGLE: "켜기 · 끄기",
  BLOCK_PIN: "고정",
  BLOCK_DELETE: "블록 지움",
  REORDER: "순서",
  RESTORE: "되돌리기",
  CONTENT_LINK: "콘텐츠 연동",
};

export function MoaHistory({ entries, canManage }: { entries: MoaHistoryEntry[]; canManage: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [target, setTarget] = useState<MoaHistoryEntry | null>(null);

  const restore = () => {
    const e = target;
    if (!e) return;
    start(async () => {
      const res = await restoreHistory({ historyId: e.id });
      if (!res.ok) return toast(res.error, "risk");
      toast("되돌렸어요. 되돌린 것도 이력에 남아서 다시 되돌릴 수 있어요.");
      setTarget(null);
      router.refresh();
    });
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        바꾸기 직전 상태를 90일 동안 남겨요. 되돌리면 그 변경 직전의 블록 · 디자인 · 프로필 · 설정으로 돌아가요. 주소와 공개 상태, 판매 상태 · 통계는 그대로예요.
      </p>
      <div className="divide-y rounded-lg border bg-card">
        {entries.length === 0 && <p className="px-4 py-8 text-center text-sm text-muted-foreground">아직 남은 변경 이력이 없어요.</p>}
        {entries.map((e) => (
          <div key={e.id} className="flex items-center gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant={e.action === "RESTORE" ? "warn" : "secondary"}>{ACTION_LABEL[e.action] ?? e.action}</Badge>
                <span className="truncate text-sm font-medium">{e.summary || "변경"}</span>
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                <RelativeTime iso={e.createdAt} />
                {e.actorName ? ` · ${e.actorName}` : ""}
              </p>
            </div>
            {canManage && (
              <Button variant="outline" size="sm" onClick={() => setTarget(e)} disabled={pending}>
                <RotateCcw /> 이 변경 전으로
              </Button>
            )}
          </div>
        ))}
      </div>

      <ConfirmDialog
        open={!!target}
        title="이 변경 직전으로 되돌릴까요?"
        confirmLabel="되돌리기"
        pending={pending}
        onConfirm={restore}
        onClose={() => setTarget(null)}
      >
        <div className="space-y-2 text-sm text-ink-2">
          <p>“{target?.summary}” 하기 직전의 블록 · 디자인 · 프로필 · 설정으로 바꿔요. 그 뒤에 한 변경은 모두 그 전으로 돌아가요.</p>
          <p className="text-xs text-muted-foreground">
            여러 페이지에 같이 넣은 공통 블록은 이 페이지 것만 되돌아가요. 지금 상태도 이력에 남으니 잘못 되돌렸으면 다시 되돌릴 수 있어요.
          </p>
        </div>
      </ConfirmDialog>
    </div>
  );
}
