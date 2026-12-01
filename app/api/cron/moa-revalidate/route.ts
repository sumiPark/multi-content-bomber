import { revalidateTag } from "next/cache";
import { NextResponse } from "next/server";
import { MOA_CACHE_TAG } from "@/lib/moa/public";
import { createServiceClient } from "@/lib/supabase/service";

// 모아링크 공개 페이지 캐시 비우기 (0072). 발행 워커가 카드를 공개 · 영상 링크를 채운 뒤
// RPC request_moa_cache_refresh로 DB가 이 주소를 부른다(워커는 Next 캐시를 직접 비울 수 없다).
// 인증은 0022 publish-due · moa-stock과 같다(Vault 비밀값을 RPC로 대조). 하는 일은 캐시 비우기뿐이다.

export async function POST(request: Request) {
  const header = request.headers.get("authorization") ?? "";
  const secret = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  if (!secret) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const service = createServiceClient();
  const { data: valid, error } = await service.rpc("verify_episode_replies_cron_secret", { p_secret: secret });
  if (error) {
    console.error("[moa-revalidate] 비밀값 확인 실패:", error.message);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  if (valid !== true) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  revalidateTag(MOA_CACHE_TAG, { expire: 0 });
  return NextResponse.json({ ok: true });
}
