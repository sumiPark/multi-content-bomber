// 대시보드 화면 공통 로딩 뼈대(2026-12-01) — 메뉴를 누르면 서버가 화면을 다 만들 때까지 멈춰 보이던 것을,
// 사이드바 · 상단바는 그대로 두고 본문만 바로 이 뼈대로 바꾼다. 이 파일이 있어야 동적 화면도 미리 불러오기가 된다
// (node_modules/next/dist/docs/01-app/01-getting-started/04-linking-and-navigating.md "Dynamic routes without loading.tsx").
// 모양은 DESIGN.md 5장 본문 구조(여백 p-4 sm:p-6 · 제목 20px · 설명 14px → 숫자 카드 → 표 패널)를 따른다.

function Bar({ className }: { className: string }) {
  return <div className={`rounded-md bg-surface-3 motion-safe:animate-pulse ${className}`} />;
}

export default function DashboardLoading() {
  return (
    <main className="p-4 sm:p-6" aria-busy="true">
      <p role="status" className="sr-only">
        화면을 불러오는 중이에요
      </p>

      {/* 페이지 머리: 제목 + 설명 */}
      <div className="flex flex-col gap-2">
        <Bar className="h-7 w-40" />
        <Bar className="h-5 w-full max-w-md bg-surface-2" />
      </div>

      {/* 숫자 카드 */}
      <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex flex-col gap-2 rounded-lg border bg-card p-4">
            <Bar className="h-5 w-20 bg-surface-2" />
            <Bar className="h-8 w-16" />
          </div>
        ))}
      </div>

      {/* 표 패널 */}
      <div className="mt-6 overflow-hidden rounded-lg border bg-card">
        <div className="flex h-11 items-center gap-6 border-b bg-surface-2 px-3.5">
          <Bar className="h-4 w-24" />
          <Bar className="h-4 w-32" />
          <Bar className="hidden h-4 w-20 sm:block" />
        </div>
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="flex h-[52px] items-center gap-6 border-b px-3.5 last:border-b-0">
            <Bar className="h-4 w-1/4 bg-surface-2" />
            <Bar className="h-4 w-1/3 bg-surface-2" />
            <Bar className="hidden h-4 w-1/6 bg-surface-2 sm:block" />
          </div>
        ))}
      </div>
    </main>
  );
}
