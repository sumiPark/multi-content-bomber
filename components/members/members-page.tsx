"use client";

import { useState, useTransition } from "react";
import { approveMemberAction, rejectMemberAction, setMemberRoleAction, type MemberActionResult } from "@/app/(dashboard)/members/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { RelativeTime } from "@/components/ui/relative-time";
import { toast } from "@/components/ui/toast";
import { ROLE_LABEL, type MemberRow } from "@/lib/members";

// 사용자 관리 화면 — 승인 대기 · 사용자 · 거절됨 세 묶음.
// 승인하면 매니저로 들어오고(사용자 결정, 2026-12-02), 관리자 지정 · 해제는 사용자 묶음에서 한다.

type Pending = { kind: "reject"; row: MemberRow } | { kind: "admin"; row: MemberRow } | { kind: "unadmin"; row: MemberRow };

export function MembersPage({ rows, defaultAdminEmail }: { rows: MemberRow[]; defaultAdminEmail: string }) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [confirm, setConfirm] = useState<Pending | null>(null);

  const waiting = rows.filter((r) => r.status === "PENDING");
  const members = rows
    .filter((r) => r.status === "APPROVED")
    .sort((a, b) => Number(b.isDefaultAdmin) - Number(a.isDefaultAdmin) || Number(b.role === "ADMIN") - Number(a.role === "ADMIN"));
  const rejected = rows.filter((r) => r.status === "REJECTED");

  function run(row: MemberRow, action: () => Promise<MemberActionResult>, okText: string) {
    setBusyId(row.id);
    startTransition(async () => {
      const result = await action();
      setBusyId(null);
      setConfirm(null);
      if (result.ok) toast(okText);
      else toast(result.error, "risk");
    });
  }

  const nameOf = (r: MemberRow) => r.email ?? r.name ?? "(이메일 없음)";

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>
            승인 대기 <span className="text-muted-foreground tabular-nums">{waiting.length}</span>
          </CardTitle>
          <CardDescription>승인하면 매니저로 들어와요. 승인 전에는 아무 화면도 볼 수 없어요.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {waiting.length === 0 && <p className="text-sm text-muted-foreground">기다리는 가입 신청이 없어요.</p>}
          {waiting.map((r) => (
            <Row key={r.id} row={r} label={nameOf(r)} sub={<>가입 <RelativeTime iso={r.createdAt} /></>}>
              <Button variant="outline" size="sm" disabled={isPending} onClick={() => setConfirm({ kind: "reject", row: r })}>
                거절
              </Button>
              <Button size="sm" disabled={isPending} onClick={() => run(r, () => approveMemberAction(r.id), `${nameOf(r)} 님을 승인했어요`)}>
                {busyId === r.id ? "승인 중..." : "승인"}
              </Button>
            </Row>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            사용자 <span className="text-muted-foreground tabular-nums">{members.length}</span>
          </CardTitle>
          <CardDescription>
            관리자는 가입 승인과 관리자 지정도 할 수 있어요. 기본 관리자({defaultAdminEmail})의 관리자 권한은 뺄 수 없어요.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {members.map((r) => (
            <Row
              key={r.id}
              row={r}
              label={nameOf(r)}
              sub={r.approvedAt ? <>승인 <RelativeTime iso={r.approvedAt} format="date" /></> : null}
              badges={
                <>
                  <Badge variant={r.role === "ADMIN" ? "default" : "secondary"}>{ROLE_LABEL[r.role]}</Badge>
                  {r.isDefaultAdmin && <Badge variant="outline">기본 관리자</Badge>}
                  {r.isMe && <Badge variant="outline">나</Badge>}
                </>
              }
            >
              {/* 내 권한은 다른 관리자가 바꾼다 — 스스로 관리자 권한을 빼서 이 화면을 잃지 않게 */}
              {!r.isDefaultAdmin && !r.isMe &&
                (r.role === "ADMIN" ? (
                  <Button variant="outline" size="sm" disabled={isPending} onClick={() => setConfirm({ kind: "unadmin", row: r })}>
                    관리자 해제
                  </Button>
                ) : (
                  <Button variant="outline" size="sm" disabled={isPending} onClick={() => setConfirm({ kind: "admin", row: r })}>
                    관리자로 지정
                  </Button>
                ))}
            </Row>
          ))}
        </CardContent>
      </Card>

      {rejected.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>
              거절됨 <span className="text-muted-foreground tabular-nums">{rejected.length}</span>
            </CardTitle>
            <CardDescription>거절한 사람은 로그인해도 아무 화면도 볼 수 없어요. 필요하면 다시 승인할 수 있어요.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {rejected.map((r) => (
              <Row key={r.id} row={r} label={nameOf(r)} sub={<>가입 <RelativeTime iso={r.createdAt} /></>}>
                <Button variant="outline" size="sm" disabled={isPending} onClick={() => run(r, () => approveMemberAction(r.id), `${nameOf(r)} 님을 승인했어요`)}>
                  {busyId === r.id ? "승인 중..." : "다시 승인"}
                </Button>
              </Row>
            ))}
          </CardContent>
        </Card>
      )}

      <ConfirmDialog
        open={confirm !== null}
        title={
          confirm?.kind === "reject" ? "가입 신청을 거절할까요?" : confirm?.kind === "admin" ? "관리자로 지정할까요?" : "관리자 권한을 뺄까요?"
        }
        confirmLabel={confirm?.kind === "reject" ? "거절" : confirm?.kind === "admin" ? "관리자로 지정" : "관리자 해제"}
        danger={confirm?.kind !== "admin"}
        pending={isPending}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          if (!confirm) return;
          const r = confirm.row;
          if (confirm.kind === "reject") run(r, () => rejectMemberAction(r.id), `${nameOf(r)} 님의 가입 신청을 거절했어요`);
          else if (confirm.kind === "admin") run(r, () => setMemberRoleAction(r.id, "ADMIN"), `${nameOf(r)} 님을 관리자로 지정했어요`);
          else run(r, () => setMemberRoleAction(r.id, "MANAGER"), `${nameOf(r)} 님을 매니저로 바꿨어요`);
        }}
      >
        <p className="text-sm text-ink-2">
          <b>{confirm ? nameOf(confirm.row) : ""}</b>
          {confirm?.kind === "reject"
            ? " 님은 로그인해도 아무 화면도 볼 수 없어요. 나중에 다시 승인할 수 있어요."
            : confirm?.kind === "admin"
              ? " 님이 가입 승인 · 거절과 관리자 지정 · 해제를 할 수 있게 돼요."
              : " 님은 매니저가 돼요. 발행 · 모아링크 · 자동화 작업은 그대로 할 수 있고, 가입 승인과 관리자 지정만 못 해요."}
        </p>
      </ConfirmDialog>
    </div>
  );
}

function Row({
  row,
  label,
  sub,
  badges,
  children,
}: {
  row: MemberRow;
  label: string;
  sub?: React.ReactNode;
  badges?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2" data-member={row.id}>
      <div className="min-w-[12rem] flex-1">
        <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium leading-tight">
          <span className="truncate">{label}</span>
          {badges}
        </p>
        {sub && <p className="mt-0.5 text-xs leading-tight text-muted-foreground">{sub}</p>}
      </div>
      <div className="flex items-center gap-2">{children}</div>
    </div>
  );
}
