import type { createServiceClient } from "@/lib/supabase/service";
import { parseBlockData } from "./types";

// 깨진 링크 점검 (0064) — 링크 · 배너 · SNS 버튼 주소를 하루 한 번 열어 본다.
// 3분 판매 상태 점검(/api/cron/moa-stock)이 남는 시간에 조금씩 처리한다.
//   깨짐: 404 · 410 · 5xx · 주소를 찾을 수 없음 · 연결 실패 · 시간 초과
//   정상: 그 밖(로봇을 막는 401 · 403 · 429도 사람은 열 수 있어 정상으로 본다)
// 이메일 · 전화 버튼, 몰 상품 블록은 점검하지 않는다(상품은 판매 상태 점검이 따로 한다).

type Service = ReturnType<typeof createServiceClient>;

const RECHECK_MS = 24 * 3_600_000;
const TIMEOUT_MS = 8_000;
const CONCURRENCY = 4;
const UA = "Mozilla/5.0 (compatible; MCB-moa-linkcheck/1.0; +https://mcb.cuma.co.kr)";

async function probe(url: string): Promise<string | null> {
  const attempt = async (method: "HEAD" | "GET") => {
    const res = await fetch(url, { method, redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS), headers: { "User-Agent": UA } });
    // 본문은 읽지 않는다
    await res.body?.cancel().catch(() => {});
    return res.status;
  };
  try {
    let status = await attempt("HEAD");
    // HEAD를 받지 않는 서버가 많다 — 4xx · 5xx면 GET으로 한 번 더
    if (status >= 400) status = await attempt("GET");
    if (status === 404 || status === 410) return `페이지 없음(${status})`;
    if (status >= 500) return `서버 오류(${status})`;
    return null;
  } catch (err) {
    // Node fetch는 "fetch failed"만 주고 진짜 원인(ENOTFOUND 등)은 cause에 담는다
    const cause = err instanceof Error && err.cause instanceof Error ? `${err.cause.name} ${err.cause.message} ${(err.cause as { code?: string }).code ?? ""}` : "";
    const msg = err instanceof Error ? `${err.name} ${err.message} ${cause}` : String(err);
    if (/timeout|abort/i.test(msg)) return "응답 없음(시간 초과)";
    if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(msg)) return "주소를 찾을 수 없음";
    return "연결 실패";
  }
}

function urlsOf(b: { kind: string; url: string | null; data: unknown }): string[] {
  if (b.kind === "SOCIAL") {
    return (parseBlockData(b.data).items ?? []).map((i) => i.url).filter((u) => /^https?:\/\//i.test(u));
  }
  return b.url && /^https?:\/\//i.test(b.url) ? [b.url] : [];
}

type Row = { id: string; kind: string; url: string | null; data: unknown };

/** 점검할 때가 된 블록을 deadline까지 확인한다. 바뀐 블록 수를 돌려준다. */
export async function checkDueLinks(service: Service, deadline: number, limit = 20): Promise<{ checked: number; broken: number }> {
  const cutoff = new Date(Date.now() - RECHECK_MS).toISOString();
  const { data: due, error } = await service
    .from("moa_blocks")
    .select("id, kind, url, data")
    .is("deleted_at", null)
    .in("kind", ["LINK", "BANNER", "SOCIAL"])
    .or(`link_checked_at.is.null,link_checked_at.lt.${cutoff}`)
    .order("link_checked_at", { ascending: true, nullsFirst: true })
    .limit(limit);
  if (error) throw new Error(`링크 점검 대상 조회 실패: ${error.message}`);
  return checkRows(service, due ?? [], deadline);
}

/** 한 페이지의 링크를 지금 다시 확인 (편집 화면의 "링크 지금 확인") */
export async function checkLinksOfPage(service: Service, pageId: string, deadline: number): Promise<{ checked: number; broken: number }> {
  const { data, error } = await service
    .from("moa_blocks")
    .select("id, kind, url, data")
    .eq("page_id", pageId)
    .is("deleted_at", null)
    .in("kind", ["LINK", "BANNER", "SOCIAL"])
    .limit(100);
  if (error) throw new Error(`링크 점검 대상 조회 실패: ${error.message}`);
  return checkRows(service, data ?? [], deadline);
}

async function checkRows(service: Service, rows: Row[], deadline: number): Promise<{ checked: number; broken: number }> {
  const result = { checked: 0, broken: 0 };
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, rows.length) }, async () => {
      while (next < rows.length && Date.now() < deadline) {
        const b = rows[next++];
        const urls = urlsOf(b);
        const problems: string[] = [];
        for (const [i, u] of urls.entries()) {
          const p = await probe(u);
          if (p) problems.push(urls.length > 1 ? `${i + 1}번 버튼: ${p}` : p);
        }
        const now = new Date().toISOString();
        await service
          .from("moa_blocks")
          .update({
            link_status: urls.length === 0 ? null : problems.length > 0 ? "broken" : "ok",
            link_error: problems.length > 0 ? problems.join(" · ").slice(0, 300) : null,
            link_checked_at: now,
          })
          .eq("id", b.id);
        result.checked++;
        if (problems.length > 0) result.broken++;
      }
    }),
  );
  return result;
}
