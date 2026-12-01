import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import type { Database } from "@/types/database";

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  // Touch the session so refresh tokens get rotated; do not put logic between
  // createServerClient and getUser — that breaks SSR session sync.
  // getClaims: 토큰이 끝났으면 갱신(쿠키 다시 씀)하고, 서명은 공개 키로 여기서 확인한다.
  // 예전 getUser는 모든 요청(화면 이동 · 액션 · 새로고침)마다 Auth 서버에 한 번 더 물었다(2026-12-01).
  await supabase.auth.getClaims();

  return supabaseResponse;
}
