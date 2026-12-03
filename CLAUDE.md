@AGENTS.md

# MCB (Multi-Channel Broadcast) - AI 멀티 채널 콘텐츠 배포 시스템

## 프로젝트 개요
YouTube, Instagram, TikTok에 영상/이미지를 동시 업로드하는 AI 기반 콘텐츠 배포 플랫폼.
OpenAI(`gpt-6.1-terra`)로 플랫폼별 캡션을 자동 생성하고, 최적 시간에 예약 업로드한다.

## 기술 스택
- **프레임워크:** Next.js 16 (App Router, Turbopack 기본)
- **언어:** TypeScript (strict mode)
- **인증/DB:** Supabase (Auth + PostgreSQL + Storage)
- **상태관리:** React useState/useReducer 기본 — 글로벌 상태가 필요해지면 Zustand 도입 검토
- **UI:** Tailwind CSS v4 (config-less) + shadcn/ui (base-nova) + framer-motion
- **디자인 규칙:** `DESIGN.md` (Marketing Hub와 같은 토큰 · 컴포넌트 규칙). 화면 작업 전에 읽고, 규칙을 바꾸면 DESIGN.md부터 고친다
- **AI:** OpenAI API (Vision + JSON Schema strict mode). 글 · 분석 모델은 `gpt-6.1-terra`로 통일(`lib/openai.ts`의 `OPENAI_TEXT_MODEL` 한 곳), 음성 받아쓰기만 `whisper-1`. 영상 중간의 AI 이미지만 `gpt-image-2.6-sunburst`(`OPENAI_IMAGE_MODEL`)
- **큐:** Postgres(publish_jobs 테이블) + `claim_due_publish_jobs` RPC(FOR UPDATE SKIP LOCKED) — BullMQ/Redis 제거
- **배포:** Vercel (프론트, 서버리스) + GitHub Actions (워커 — cron 30분 sweep + repository_dispatch 즉시)

## ⚠️ Next.js 16 차이점 (자주 틀리는 지점)
- `middleware.ts` → **`proxy.ts`** (이름 변경, 함수명도 `proxy`)
- `cookies()` / `headers()`가 **async** (`await cookies()` 필요)
- Tailwind v4는 **config-less** — `tailwind.config.js` 없음. `app/globals.css`에 `@theme inline` 블록으로 토큰 정의
- `next build`는 자동 lint 실행 안 함 — `npm run lint` 별도 호출
- 자세한 가이드는 `node_modules/next/dist/docs/01-app/` 정독

## 프로젝트 구조 (실제 현황)

```
multi-content-bomber/
├── CLAUDE.md / AGENTS.md
├── package.json
├── next.config.ts
├── tsconfig.json
├── proxy.ts                            # Next.js 16 proxy (구 middleware)
├── .env.local / .env.example
│
├── app/                                # App Router (src/ 미사용)
│   ├── layout.tsx
│   ├── globals.css                     # Tailwind v4 + shadcn 토큰
│   ├── (auth)/
│   │   ├── layout.tsx
│   │   ├── actions.ts                  # login, signup, signOut
│   │   ├── login/{page,login-form}.tsx
│   │   └── signup/{page,signup-form}.tsx
│   └── (dashboard)/
│       ├── layout.tsx                  # 4-그룹 사이드바: (대시보드/분석) · 콘텐츠 · 자동화 · 설정
│       ├── page.tsx                    # 액션 허브 대시보드 (또는 ?content=<id>로 단건 보기)
│       ├── actions.ts                  # generateCaptions, updateCaptions, createPublishJobs
│       ├── onboarding/{page,onboarding-forms,actions}.ts
│       ├── accounts/page.tsx           # 계정 연동 (OAuth + 그룹)
│       ├── presets/{page,actions}.tsx  # AI 프리셋 (캡션 템플릿)
│       ├── contents/page.tsx           # 보관함
│       ├── upload/page.tsx             # 콘텐츠 생성 (4-step 마법사 진입)
│       ├── postings/page.tsx           # 배포 관리
│       ├── analytics/page.tsx          # 분석 (Phase 1 골격)
│       ├── auto-reply/page.tsx         # DM 자동 응답 (coming soon)
│       ├── schedule/{page,actions}.ts  # 자동 업로드 일정 (AI 자동 칸의 주간 진행) · 설정 액션
│       ├── auto/settings/              # 자동 콘텐츠 설정 (계정 · 칸 · AI 자동 참고 내용) — 촬영 설정과 분리, 쓸 상품만 공유
│       ├── shoot/{plans,uploads,review,settings}  # 직접 촬영: 기획 목록 → 촬영 → 완성본 받기 → 올렸어요 + 릴스 연결
│       ├── schedule-rules/page.tsx     # /schedule 영구 리다이렉트 (구 예약 규칙)
│       ├── style-shorts/               # 스타일 쇼츠(메뉴 없는 시험 페이지, 0059) — 레퍼런스 스타일 폴더 · 카드(worker/analyze-style-refs.ts, earshot 소리 분석)
│       └── uploads/page.tsx            # /postings 영구 리다이렉트 (구 업로드 이력)
│
├── components/
│   ├── ui/                             # shadcn/ui 기본 (kebab-case 파일명)
│   ├── layout/
│   │   ├── sidebar-shell.tsx           # 4-그룹 사이드바 + 모바일 drawer + 뱃지(count/soon)
│   │   └── coming-soon.tsx             # 자동화 그룹 추후 구현 안내 화면
│   ├── dashboard/
│   │   └── dashboard-hub.tsx           # 액션 허브 (헤더/실패바/통계/예정/연동/빠른작업)
│   ├── accounts/accounts-page.tsx      # 계정 그룹 카드 + inline 그룹 이동
│   ├── postings/postings-page.tsx      # 배포 관리 필터·테이블·일괄 작업
│   ├── presets/presets-manager.tsx
│   ├── ai/caption-result.tsx
│   └── upload/
│       ├── image-dropzone.tsx          # framer-motion Reorder
│       └── wizard/
│           ├── upload-wizard.tsx       # 4-step 오케스트레이터 (미리 보기 + 올릴 시각은 마지막 단계 하나)
│           └── step-indicator.tsx
│
├── lib/
│   ├── supabase/
│   │   ├── client.ts                   # createBrowserClient<Database>
│   │   ├── server.ts                   # createServerClient<Database> (async cookies)
│   │   ├── service.ts                  # service_role 클라이언트 (토큰 컬럼/워커용)
│   │   └── proxy.ts                    # 토큰 갱신 헬퍼 (proxy.ts에서 사용)
│   ├── auth.ts                         # 요청 단위 getSessionUser/getCurrentProfile (react.cache)
│   ├── ai/caption-generator.ts         # gpt-6.1-terra + zod schema + 프롬프트 (인스타 점검은 instagram-caption-check.ts)
│   ├── openai.ts                       # OpenAI 싱글톤
│   ├── storage/upload.ts               # 클라이언트 Storage 업로드 헬퍼
│   ├── crypto.ts                       # 토큰 AES-256-GCM 암호화 (Phase 4a 구현)
│   ├── platforms/                      # OAuth 어댑터 (Phase 4a)
│   │   ├── types.ts                    # PlatformAdapter 인터페이스
│   │   ├── instagram.ts                # buildAuthUrl + exchangeCode
│   │   ├── tiktok.ts
│   │   ├── youtube.ts
│   │   └── index.ts
│   └── utils.ts                        # cn()
│
├── types/
│   └── database.ts                     # supabase gen types로 자동 생성
│
├── supabase/
│   └── migrations/                     # 4자리 일련번호
│       ├── 0001_init.sql               # 코어 스키마 + RLS
│       ├── 0002_invitations.sql
│       ├── 0003_storage.sql
│       ├── 0004_caption_presets.sql
│       ├── 0005_storage_video.sql
│       ├── 0006_token_columns_text.sql # bytea → text (base64) 전환
│       ├── 0007_publish_jobs_management.sql # CANCELLED + soft delete + status_history
│       ├── 0008_contents_internal_title.sql
│       ├── 0009_account_groups.sql     # 계정 그룹 (1:N)
│       └── 0010_dashboard_partial_indexes.sql
│
└── worker/                             # Postgres 큐 워커 (process-due.ts — GitHub Actions가 실행)
    ├── load-env.ts                     # dev .env.local 로드 (Actions/prod에선 no-op)
    ├── process-due.ts                  # 엔트리: claim_due_publish_jobs → 처리 → 토큰 sweep → exit
    └── processors/                     # publish / token-refresh 코어 (BullMQ-free)
```

## 코딩 컨벤션

### 일반
- 모든 응답과 주석은 **한국어**
- **영상 생성 방식 · 화면 구성 · 소재 종류는 다른 수정에 묻어 바꾸지 않는다(사용자 요청, 2026-11-05).** 결과가 눈에 띄게 달라지는 변경은 먼저 없어지거나 달라지는 동작을 적어 확인받고, 보고에 요청하지 않았는데 달라진 점을 넣는다.
- **화면 문구 · 글자 크기는 `DESIGN.md` 3장 · 8장을 따른다.** 숫자와 데이터를 설명할 때 구어를 쓰지 않는다: 세요 → 집계, (외부 서비스에서) 읽어요 → 수집 · 조회, (AI가 이미지를) 읽어요 → 분석 · 인식, (AI가 설정을) 읽어요 → 참고, 터졌다 → 성과가 높다, 뺐어요 → 제외, 쌓여요 → 누적, 돌아요 → 실행, 한도 · 규칙에 걸려요 → 넘었어요 · 어긋나요. 해요체와 안내 말투는 유지한다. AI가 쓰는 글의 프롬프트에도 같은 기준을 넣는다. 글자는 `text-xs`(.85rem)가 가장 작고, 크기를 직접 지정하지 않는다
- TypeScript strict mode 준수, `any` 사용 지양
- **파일명: kebab-case** (shadcn 관행)
- 컴포넌트는 함수형 (named export 권장)
- import 순서: react/next → 외부 → 내부 (`@/...`) → 타입

### Next.js 16
- App Router만 (`pages/` 금지)
- 서버 컴포넌트 기본, 인터랙션 필요 시 `'use client'`
- **데이터 변경은 Server Actions 우선** (`actions.ts`에 `"use server"`)
  - REST API Route는 외부 웹훅/콜백 등 꼭 필요할 때만
- 환경변수: `.env.local`, 클라이언트 노출은 `NEXT_PUBLIC_` 접두사

### 데이터베이스 (Supabase)
- 마이그레이션으로 스키마 관리 (`supabase/migrations/0001_*.sql` 4자리 일련번호)
- **RLS 필수** — 모든 테이블에 정책 적용
- 테이블/컬럼명 snake_case
- 직접 INSERT/UPDATE를 차단할 땐 `SECURITY DEFINER` RPC로 우회 (예: `create_organization`, `accept_invitation`)
- 타입은 `npx supabase gen types typescript --project-id <ref> > types/database.ts`로 자동 생성

### Supabase 클라이언트 사용 가이드
- **서버 컴포넌트/액션:** `lib/supabase/server.ts` (async cookies로 세션 동기화)
- **클라이언트 컴포넌트:** `lib/supabase/client.ts` (browser cookies)
- **proxy.ts:** `lib/supabase/proxy.ts` (토큰 갱신 전용)

### 에러 처리
- Server Action: discriminated union 반환 (`{ ok: true, ... } | { ok: false, error: string }`)
- 클라이언트: 인라인 메시지 (`text-destructive`)
- 토큰 관련 에러는 자동 재시도 로직 포함 (Phase 4)

### 시간 표시
- 서버에서 `Intl.DateTimeFormat`으로 ko-KR 포맷팅 시 hydration mismatch 발생 가능 (Node ICU 한정)
- 시각 표시는 `<RelativeTime iso={...} />` (`components/ui/relative-time.tsx`) 사용 — 클라이언트 마운트 후 포맷팅

## 주의사항
- OAuth 토큰은 반드시 AES-256-GCM으로 앱 레이어에서 암호화 후 DB 저장 (`bytea` 컬럼)
- YouTube API 일일 할당량(10,000 units) 고려한 업로드 수 제한
- Instagram API는 비즈니스/크리에이터 계정만 지원
- TikTok API 승인 난이도 높음 — Buffer/Hootsuite 우회 옵션 검토
- **Worker 호스팅 결정 (Phase 4b — 갱신됨):** 원래 BullMQ + Upstash Redis + Railway 상주 워커로 설계했으나, **상주 워커가 Redis를 24/7 폴링해 Upstash 무료 50만 커맨드/월을 며칠 만에 소진**(실제로 한도 초과로 발행 전체가 막힘)하고 Railway($5/월)+Upstash 비용이 이중으로 드는 문제로 **Postgres 큐 + GitHub Actions**로 전환했다.
  - **큐 = `publish_jobs` 테이블.** `claim_due_publish_jobs` RPC가 `FOR UPDATE SKIP LOCKED`로 due job(예약 시각 지난 PENDING/RETRYING + stale PROCESSING 회수)을 원자적으로 선점 → 동시 실행해도 중복 처리 없음. fan-out·동시성은 워커 스크립트(`process-due.ts`)가 `CONCURRENCY`로 제어, rate limit은 플랫폼 어댑터에서.
  - **실행 = GitHub Actions** (`.github/workflows/publish.yml`). `schedule` cron 30분(예약 발행 sweep) + `repository_dispatch`(즉시 발행 — 서버 액션 `lib/github-dispatch.ts`의 `triggerPublishRun()`이 깸, 지연 없음). 상주 프로세스 없음 → **Upstash·Railway 비용 0.** private repo도 ~1,440 run/월로 무료 2,000분 안.
  - **재시도:** BullMQ backoff 대신, 실패 시 row를 RETRYING으로 남기면 다음 sweep이 다시 claim. `attempts < 3` 동안 반복.
  - **예약 발행 트리거 (0022):** GitHub `schedule`은 실측 몇 시간씩 밀려(2026-10-13: 5~6시간 간격) 예약 시각을 못 지켰다. 그래서 **Supabase pg_cron이 1분마다** 예약 시각이 된 발행 건이 있을 때만 `/api/cron/publish-due`를 부르고, 앱이 `triggerPublishRun()`으로 워커를 깨운다 → 예약 시각 후 1~2분 안에 시작. GitHub `schedule`은 백업으로 유지. 호출 인증은 0020이 Vault에 만든 비밀값을 RPC(`verify_episode_replies_cron_secret`)로 대조(시리즈 댓글 자동화의 `/api/cron/episode-replies`도 같은 방식).
  - **⏸ 일시 중지 (사용자 결정, 2026-11-27):** AI 자동 콘텐츠 · 직접 촬영 콘텐츠는 멈춰 있다(OpenAI 비용 차단). 스위치는 `lib/paused.ts` 한 곳 — 메뉴 숨김 · 화면 접근 시 대시보드로 · dispatch 안 보냄 · 워커 즉시 종료. GitHub 워크플로 a-plan · b-plan · auto-video · knowledge · lemo-video · shoot-edit도 `gh workflow disable`로 꺼 두었다. **상품 분석(products.yml)은 계속 실행한다.** 다시 쓸 때는 `lib/paused.ts` 주석의 순서대로(값 false → 배포 → `gh workflow enable`). 데이터는 지우지 않았다.
  - **직접 촬영 편집 키트:** `worker/edit-shoots.ts`가 `lib/shoot/video-kit`을 먼저 돌린다. 편집 에이전트(3, `lib/agents/edit-plan.ts`)가 프레임을 보고 계획을 내고, 코드가 Fish Audio 음성 · HyperFrames 그래픽 · CC0 소리로 만든다. 규칙과 소재는 `.claude/skills/ig-edit-ko`. 실패하면 기본 편집으로 넘어가고 이유를 받기 화면에 남긴다. 러너 점검은 `shoot-edit` workflow_dispatch의 `smoke`.
  - **AI 자동 콘텐츠 영상:** `worker/make-auto-videos.ts`(워크플로 `auto-video`)가 대본까지 끝난 칸(SCRIPTED)을 만든다. **영상 단계 기본은 lemo 코드 애니메이션(사용자 결정, 2026-11-11, `lib/auto-video/lemo.ts` · `lib/lemo/README.md`)** — 제작 방식 선택은 기존 방식을 고르지 않고 구현된 lemo 스타일 중에서만 고른다(설명형 대본도 lemo). 스타일은 캐릭터가 연기하는 것(크레용 · 50년대)과 캐릭터 없이 그림 · 도형 · 글자로 설명하는 것(픽토그램 모션 · 수채 붓, `lib/lemo/explain.ts`)이 있고, 캐릭터 그림이 끝내 불합격하면 캐릭터 없는 스타일로 영상 전체를 다시 만든다(경고 남김). **lemo로 끝내 못 만들면 사진 · 스톡 경로로 넘어가지 않고 그 칸을 영상 없이 "다시 만들기 필요"(BLOCKED, 이유는 `note` · `video.needsRemake`)로 둔다(사용자 결정, 2026-11-13).** 조연 캐릭터 그림이 검수에 끝내 불합격하면 멈추지 않고 저장된 캐릭터로 바꾸거나 화면 속 물건으로 두거나 배역에서 제외하고, 상품 배역이 불합격할 때만 멈춘다(`lib/lemo/README.md` "캐릭터 실패 대응"). 러너 변수 `AUTO_VIDEO_ENGINE=kit`이면 lemo를 건너뛰고 아래 사진 · 스톡 경로로 만든다. 상세페이지에서 사진 구간을 코드로 찾고(`lib/shoot/video-kit/py`), 소재 에이전트(`lib/agents/source-plan.ts`)가 비트마다 사진 · 스톡(Pixabay) · 코드 모션을 고른 뒤 `lib/auto-video`가 컷을 만들어 직접 촬영과 같은 편집 키트에 넣는다. 참고 내용은 자동 콘텐츠 설정(`auto_*`)만 읽는다. 완성본은 RENDERED로 확인 화면(`/auto/confirm`)에 올라가고, 러너 변수 `AUTO_VIDEO_PUBLISH=1`이고 경고가 없을 때만 사람 확인 없이 발행 대기열로 간다(기본 꺼짐). 자사 촬영 아카이브(`worker/archive-shoots.ts`, 0048)는 "올렸어요"를 누른 촬영본에서 얼굴이 안 나오는 제품 컷만(손 · 팔 허용) 소리 없이 `shoot_archive_clips`에 남겨 소재로 다시 쓴다. 원본 삭제 기간은 그대로다. 자막은 구매한 자막 모션 스킬로 얹는다(`lib/shoot/video-kit/caption-skill.ts`). 저장소가 공개라 스킬 파일은 저장소 · 실행 기록에 절대 넣지 않고, 러너는 비공개 저장 공간 `private-tools`(0049)에서 받는다. **사진 배치(사용자 결정, 2026-11-05):** 흐린 복제 배경을 쓰지 않는다. 제품을 오려 띄우거나 제품이 잘리지 않는 만큼 세로로 채우고, 그래도 잘리면 그 사진을 후보에서 빼 장면표를 다시 쓴다. 순서 · 구성 · 비교 · 숫자는 코드 설명 화면(`motionClip`)을 장면표가 고를 수 있다. **글꼴은 고정하지 않는다(사용자 결정, 2026-11-05, `lib/shoot/video-kit/skill-fonts.ts`):** 영상마다 자막 디자인 AI가 내용에 맞게 스킬 글꼴 중에서 강조어 글꼴과 작은 줄 글꼴을 고르고(고딕으로 분류된 글꼴 제외), 후킹 · 끝 화면 · 표지 · 도식도 같은 글꼴을 쓴다. 글꼴 파일은 재배포 금지라 저장소에 넣지 않고 실행할 때 스킬 목록의 주소에서 받는다. 스킬이나 글꼴을 못 구하면 대체 글꼴로 영상을 만들고 경고를 남긴다. 글자 디자인(`look`)은 틀이 아니라 편집 에이전트가 영상마다 설정을 읽어 만든 값이다(`lib/shoot/video-kit/caption-style.ts`).
  - **AI 이미지 컷 (사용자 결정, 2026-11-05):** 직접 촬영 편집과 AI 자동 영상 모두, 성분 · 원료 · 원리를 설명할 실제 화면이 없는 비트에 OpenAI 이미지 + 코드 움직임 컷을 넣는다(`lib/shoot/video-kit/generated-visual.ts`, `py/image_motion.py`). Higgsfield는 쓰지 않는다. 화장품 · 건강식품만, 영상당 2개까지, 첫 · 마지막 · 사람이 말하는 비트 제외. 상품 자료에 있는 근거 문구가 없으면 쓰지 않고, 만든 그림은 글자 · 상품 오인을 점검한다. 통과한 그림은 `generated_visuals`(0050)에 저장해 다시 쓴다. 계획에는 원래 컷을 남겨 두어 실패하면 원래 컷으로 만들고, 넣은 시각을 경고로 남겨 사람이 확인한다(경고가 있으면 자동 발행도 멈춘다).
  - **편집 음성 모델 고정 (사용자 결정):** Fish Audio 음성은 **무료 모델 `s2.1-pro-free`(S2.1 Pro Free)로만** 만든다. `s1` 등 유료 모델로 바꾸거나 넘어가는 코드 · 설정을 사용자 승인 없이 넣지 않는다. 모델 값은 `.claude/skills/ig-edit-ko/kit.json` 한 곳에만 둔다. 음성 생성이 실패하면 내레이션 없이 만들고 경고를 남긴다. 무료 제공은 안내상 2026-11-30까지이고, 7일 전(11-23)부터 대시보드 경고로 알린다(`lib/shoot/voices.ts`). 다음 방법은 그때 사용자에게 묻는다.
  - **⚠️ GitHub Actions 함정:** `schedule` 워크플로는 repo가 **60일 무커밋이면 자동 비활성화**된다. 또 처리 단계는 **Vercel 함수(60초 timeout)에서 절대 돌리면 안 됨** — 긴 영상 업로드(IG 컨테이너 폴링 등)는 timeout 없는 Actions 러너에서만.
