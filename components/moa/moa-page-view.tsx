import type { CSSProperties, ReactNode } from "react";
import { AtSign, BookOpen, Globe, Mail, MessageCircle, Music2, Phone, Play, Store } from "lucide-react";
import { formatPrice, numberedCards, visibleBlocks, type VisibleBlock } from "@/lib/moa/status";
import { MOA_IMAGE_LARGE, MOA_IMAGE_SMALL, moaImage } from "@/lib/moa/image";
import { FONT_STACK, radiusPx, themeColors } from "@/lib/moa/theme";
import {
  linkStyleOf,
  parseVideoLink,
  parseYoutube,
  sectionDomId,
  SOCIAL_LABEL,
  STICKER_COLOR,
  type MoaPageView,
  type ProductLayout,
  type SectionNavItem,
  type SocialType,
  type Sticker,
} from "@/lib/moa/types";
import { MoaPageBody } from "./moa-page-body";

// 모아링크 공개 페이지 본문. 공개 주소(app/m/[slug])와 편집 화면 미리보기가 같이 쓴다.
// 훅을 쓰지 않는 컴포넌트라 서버 · 클라이언트 어디서나 그린다. 방문 · 노출 · 클릭 기록은 MoaTracker가 따로 붙인다.
//   linkBase: 블록을 누르면 가는 기록용 주소 앞부분("/r" 또는 "/api/moa/r"). null이면 링크를 걸지 않는다(미리보기).

const SOCIAL_ICON: Record<SocialType, typeof Globe> = {
  instagram: AtSign,
  youtube: Play,
  threads: AtSign,
  tiktok: Music2,
  kakao: MessageCircle,
  blog: BookOpen,
  email: Mail,
  phone: Phone,
  link: Globe,
};

export function MoaPageView({
  page,
  now,
  linkBase,
  emptyHint,
  viewportHeight = "100svh",
}: {
  page: MoaPageView;
  now: number;
  linkBase: string | null;
  /** 미리보기에서 보이는 블록이 없을 때 띄울 안내 */
  emptyHint?: string;
  /** 배경 이미지를 붙여 둘 화면 높이. 공개 페이지는 화면 높이, 편집 미리보기는 틀 높이를 넘긴다. */
  viewportHeight?: string;
}) {
  const t = page.theme;
  const c = themeColors(t);
  const r = radiusPx(t.radius);
  const { main, auto } = visibleBlocks(page, now);
  const hasImage = Boolean(t.backgroundImage);
  // 커버형은 커버 이미지가 있을 때만. 없으면 가운데형으로 그린다.
  const cover = t.header === "cover" && t.coverImage ? t.coverImage : null;
  const showAvatar = !cover || t.showAvatar;
  // 배경 이미지 위에 바로 놓이는 글자(프로필 · 제목 블록 · 섹션 제목)는 배경색 판을 깔아 읽히게 한다.
  // 웹(@5xl)에서는 배경 이미지를 깔지 않아서 판도 걷는다.
  const plate = hasImage
    ? "rounded-[var(--moa-card-r)] bg-[color-mix(in_srgb,var(--moa-bg)_72%,transparent)] backdrop-blur-sm @5xl:bg-transparent @5xl:backdrop-blur-none"
    : "";

  const style = {
    "--moa-bg": t.background,
    "--moa-text": c.text,
    "--moa-muted": c.muted,
    "--moa-card": c.card,
    "--moa-line": c.line,
    "--moa-accent": t.accent,
    "--moa-on-accent": c.onAccent,
    "--moa-btn-r": r.button,
    "--moa-card-r": r.card,
    "--moa-vh": viewportHeight,
    fontFamily: FONT_STACK[t.font],
    backgroundColor: t.background,
    color: c.text,
  } as CSSProperties;

  const href = (blockId: string) => (linkBase ? `${linkBase}/${blockId}` : undefined);
  // 상품 번호 (0069) — 카드 배지와 번호 검색
  const numberOf = (b: VisibleBlock) => (b.shopCode && b.shopProductId != null ? page.productNumbers?.[`${b.shopCode}:${b.shopProductId}`] : undefined);

  const buttonClass =
    t.buttonStyle === "fill"
      ? "bg-[var(--moa-accent)] text-[var(--moa-on-accent)]"
      : t.buttonStyle === "soft"
        ? "bg-[color-mix(in_srgb,var(--moa-accent)_14%,var(--moa-card))] text-[var(--moa-text)]"
        : "border-2 border-[var(--moa-accent)] bg-transparent text-[var(--moa-text)]";

  // 배경 이미지 위에서도 보이는 선 색
  const lineColor = "border-[color-mix(in_srgb,var(--moa-text)_22%,transparent)]";

  // 그룹 선택란에 넣을 구역 — 이름이 보이는 그룹 · "최근 소개한 상품" 구역 (renderBlock이 그리면서 모은다)
  const sections: (SectionNavItem & { group: boolean })[] = [];

  const renderBlock = (b: VisibleBlock): ReactNode => {
    switch (b.kind) {
      case "GROUP": {
        // 그룹(0066) — 편집용 묶음. 방문자 화면은 안의 블록을 그대로 그리고, 고르면 그룹 이름을 위에 보인다.
        const layout = b.data.layout ?? "list";
        const tiles = layout !== "list";
        const children = (b.children ?? [])
          .map((c) => {
            if (!tiles) return renderBlock(c);
            if (c.kind === "PRODUCT") return <ProductCard key={c.id} b={c} no={numberOf(c)} href={href(c.id)} buttonClass={buttonClass} layout={layout} />;
            const node = renderBlock(c);
            return node ? (
              <div key={c.id} className="col-span-full">
                {node}
              </div>
            ) : null;
          })
          .filter(Boolean);
        if (children.length === 0) return null;
        if (b.data.showTitle && b.title) {
          sections.push({ id: b.id, title: b.title, count: (b.children ?? []).filter((c) => c.kind === "PRODUCT").length, group: true });
        }
        return (
          <div key={b.id} id={sectionDomId(b.id)} className="flex flex-col gap-3">
            {b.data.showTitle && b.title && (
              <h2 className={hasImage ? `mt-2 self-start px-3 py-1 text-base font-bold ${plate}` : "mt-2 px-1 text-base font-bold"}>{b.title}</h2>
            )}
            {tiles ? <div className={GRID_CLASS[layout]}>{children}</div> : children}
          </div>
        );
      }
      case "VIDEO": {
        const yt = parseYoutube(b.url);
        if (!yt) return null;
        const thumb = b.imageUrl ? moaImage(b.imageUrl, MOA_IMAGE_LARGE) : `https://i.ytimg.com/vi/${yt.id}/hqdefault.jpg`;
        return (
          <Tap key={b.id} id={b.id} href={href(b.id)} className="block overflow-hidden rounded-[var(--moa-card-r)] border border-[var(--moa-line)] bg-[var(--moa-card)]">
            {/* 쇼츠는 세로 화면을 가운데에, 일반 영상은 16:9로 */}
            <span className="block bg-black">
              <span className={`relative mx-auto block ${yt.shorts ? "aspect-[9/16] w-3/5" : "aspect-video w-full"}`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={thumb} alt="" className="size-full object-cover" />
                <span className="absolute inset-0 grid place-items-center">
                  <span className="grid size-14 place-items-center rounded-full bg-black/60">
                    <Play className="ml-0.5 size-6 fill-white text-white" aria-hidden />
                  </span>
                </span>
              </span>
            </span>
            {(b.title || b.subtitle) && (
              <span className="block px-4 py-3 text-center">
                {b.title && <span className="block text-sm font-semibold">{b.title}</span>}
                {b.subtitle && <span className="mt-0.5 block text-xs text-[var(--moa-muted)]">{b.subtitle}</span>}
              </span>
            )}
          </Tap>
        );
      }
      case "DIVIDER": {
        const line = b.data.line ?? "solid";
        if (line === "space") return <div key={b.id} className="h-6" aria-hidden />;
        if (line === "point") {
          return (
            <div key={b.id} className="flex justify-center gap-2 py-2" aria-hidden>
              {[0, 1, 2].map((i) => (
                <span key={i} className="size-1.5 rounded-full bg-[var(--moa-accent)]" />
              ))}
            </div>
          );
        }
        if (line === "zigzag") {
          return (
            <svg key={b.id} className="my-1 h-3 w-full text-[color-mix(in_srgb,var(--moa-text)_30%,transparent)]" aria-hidden>
              <defs>
                <pattern id={`zz-${b.id}`} width="12" height="12" patternUnits="userSpaceOnUse">
                  <path d="M0 9 L6 3 L12 9" fill="none" stroke="currentColor" strokeWidth="1.5" />
                </pattern>
              </defs>
              <rect width="100%" height="100%" fill={`url(#zz-${b.id})`} />
            </svg>
          );
        }
        return <hr key={b.id} className={`my-2 border-0 ${line === "dotted" ? "border-t-2 border-dotted" : "border-t"} ${lineColor}`} />;
      }
      case "HEADING":
        return (
          <div key={b.id} className={hasImage ? `mt-4 px-4 py-3 text-center ${plate}` : "px-1 pt-4 text-center"}>
            {b.title && <h2 className="text-lg font-bold">{b.title}</h2>}
            {b.subtitle && <p className="mt-1 text-sm whitespace-pre-line text-[var(--moa-muted)]">{b.subtitle}</p>}
          </div>
        );
      case "LINK": {
        const linkStyle = linkStyleOf(b);
        // 카드 — 위에 가로 이미지(2:1), 아래에 이름 · 설명
        if (linkStyle === "card" && b.imageUrl) {
          return (
            <Tap key={b.id} id={b.id} href={href(b.id)} className="block overflow-hidden rounded-[var(--moa-card-r)] border border-[var(--moa-line)] bg-[var(--moa-card)]">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={moaImage(b.imageUrl, MOA_IMAGE_LARGE)} alt="" className="block aspect-[2/1] w-full object-cover" />
              <span className="block px-4 py-3 text-center">
                <Stickers list={b.data.stickers} center />
                <span className="block text-base font-semibold">{b.title || "링크"}</span>
                {b.subtitle && <span className="mt-0.5 block text-xs text-[var(--moa-muted)]">{b.subtitle}</span>}
              </span>
            </Tap>
          );
        }
        // 배경 — 이미지를 버튼 배경으로 깔고 어둡게 덮은 뒤 흰 글자
        if (linkStyle === "background" && b.imageUrl) {
          return (
            <Tap
              key={b.id}
              id={b.id}
              href={href(b.id)}
              className="relative flex min-h-20 items-center justify-center overflow-hidden rounded-[var(--moa-btn-r)] px-5 py-4 text-center text-white"
            >
              <span aria-hidden className="absolute inset-0 bg-cover bg-center" style={{ backgroundImage: `url("${moaImage(b.imageUrl, MOA_IMAGE_LARGE)}")` }} />
              <span aria-hidden className="absolute inset-0 bg-black/45" />
              <span className="relative">
                <Stickers list={b.data.stickers} center />
                <span className="block text-base font-semibold">{b.title || "링크"}</span>
                {b.subtitle && <span className="block text-xs opacity-85">{b.subtitle}</span>}
              </span>
            </Tap>
          );
        }
        // 썸네일 · 심플 — 심플은 이미지를 올렸어도 보이지 않는다
        const thumb = linkStyle === "thumb" && b.imageUrl ? moaImage(b.imageUrl, MOA_IMAGE_SMALL) : null;
        return (
          <Tap key={b.id} id={b.id} href={href(b.id)} className={`flex min-h-14 items-center gap-3 rounded-[var(--moa-btn-r)] px-4 py-3 ${buttonClass}`}>
            {thumb && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={thumb} alt="" className="size-10 shrink-0 rounded-[calc(var(--moa-btn-r)/2)] object-cover" />
            )}
            <span className="min-w-0 flex-1 text-center">
              <Stickers list={b.data.stickers} center />
              <span className="block text-base font-semibold">{b.title || "링크"}</span>
              {b.subtitle && <span className="block text-xs opacity-75">{b.subtitle}</span>}
            </span>
            {thumb && <span className="size-10 shrink-0" aria-hidden />}
          </Tap>
        );
      }
      case "BANNER": {
        const gray = b.sale.kind === "gray";
        return (
          <Tap
            key={b.id}
            id={b.id}
            href={gray ? undefined : href(b.id)}
            className="relative block overflow-hidden rounded-[var(--moa-card-r)] border border-[var(--moa-line)] bg-[var(--moa-card)]"
          >
            {b.imageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={b.imageUrl} alt={b.title} className={`block w-full ${gray ? "opacity-50 grayscale" : ""}`} />
            ) : (
              <div className="grid h-28 place-items-center text-sm text-[var(--moa-muted)]">배너 이미지</div>
            )}
            {b.sale.kind === "gray" && <SaleBadge label={b.sale.label} />}
            {b.data.stickers && b.data.stickers.length > 0 && (
              <span className="absolute top-2 right-2">
                <Stickers list={b.data.stickers} />
              </span>
            )}
            {(b.title || b.subtitle) && (
              <div className="px-4 py-3">
                {b.title && <p className="text-sm font-semibold">{b.title}</p>}
                {b.subtitle && <p className="text-xs text-[var(--moa-muted)]">{b.subtitle}</p>}
              </div>
            )}
          </Tap>
        );
      }
      case "PRODUCT":
        return <ProductCard key={b.id} b={b} no={numberOf(b)} href={href(b.id)} buttonClass={buttonClass} layout="list" />;
      case "SOCIAL": {
        const items = b.data.items ?? [];
        if (items.length === 0) return null;
        return (
          <div key={b.id} className="flex flex-wrap justify-center gap-2 py-1">
            {items.map((item, i) => {
              const Icon = SOCIAL_ICON[item.type];
              const label = item.label || SOCIAL_LABEL[item.type];
              return linkBase ? (
                <a
                  key={i}
                  href={`${linkBase}/${b.id}?i=${i}`}
                  data-moa-block={b.id}
                  data-moa-click
                  className="inline-flex h-10 items-center gap-1.5 rounded-full border border-[var(--moa-line)] bg-[var(--moa-card)] px-3.5 text-sm font-medium"
                >
                  <Icon className="size-4" aria-hidden />
                  {label}
                </a>
              ) : (
                <span key={i} className="inline-flex h-10 items-center gap-1.5 rounded-full border border-[var(--moa-line)] bg-[var(--moa-card)] px-3.5 text-sm font-medium">
                  <Icon className="size-4" aria-hidden />
                  {label}
                </span>
              );
            })}
          </div>
        );
      }
      case "AUTO_SECTION": {
        if (auto.length === 0) return null;
        const layout = b.data.layout ?? "list";
        sections.push({ id: b.id, title: b.title || "최근 소개한 상품", count: auto.length, group: false });
        return (
          <section key={b.id} id={sectionDomId(b.id)} data-moa-block={b.id} className="pt-2">
            <h2 className={hasImage ? `mb-2 inline-block px-3 py-1 text-base font-bold ${plate}` : "mb-2 px-1 text-base font-bold"}>
              {b.title || "최근 소개한 상품"}
            </h2>
            <div className={layout === "list" ? "grid gap-2.5" : GRID_CLASS[layout]}>
              {auto.map((p) => (
                <ProductCard key={p.id} b={p} no={numberOf(p)} href={href(p.id)} buttonClass={buttonClass} layout={layout} />
              ))}
            </div>
          </section>
        );
      }
    }
  };

  const rendered = main.map(renderBlock).filter(Boolean);
  // 그룹 선택란 — 이름 보이는 그룹이 하나라도 있고, 고를 구역이 둘 이상일 때만(하나뿐이면 누를 일이 없다)
  const nav: SectionNavItem[] =
    sections.length >= 2 && sections.some((x) => x.group) ? sections.map(({ id, title, count }) => ({ id, title, count })) : [];
  // 번호 검색 (0069) — 번호가 붙은 상품이 있을 때만. 결과 카드는 목록과 같은 모양 · 같은 클릭 기록 주소.
  const searchItems = numberedCards(page, now).map(({ no, block }) => ({
    no,
    name: block.title || block.product?.name || "",
    node: <ProductCard b={block} no={no} href={href(block.id)} buttonClass={buttonClass} layout="list" />,
  }));

  const header = cover ? (
    // 커버형 — 커버 이미지를 칸 폭 끝까지 채우고, 프로필 사진은 작게 아래 가장자리에 걸친다.
    // 이름 · 소개는 커버 아래(배경색이나 배경 이미지 위)에 놓여, 배경 이미지가 있으면 판을 깐다.
    // 웹(@5xl)은 왼쪽 칸 안에 둥근 커버로 두고 왼쪽 정렬.
    <header className="mb-2 flex flex-col items-center text-center @5xl:items-start @5xl:text-left">
      <div
        role="img"
        aria-label={`${page.title || page.slug} 커버 이미지`}
        className="-mx-4 aspect-[3/2] self-stretch bg-[var(--moa-line)] bg-cover bg-center @5xl:mx-0 @5xl:rounded-[var(--moa-card-r)]"
        style={{ backgroundImage: `url("${moaImage(cover, MOA_IMAGE_LARGE)}")` }}
      />
      {showAvatar && <Avatar page={page} className="relative -mt-[38px] size-[76px] border-4 border-[var(--moa-bg)] text-xl @5xl:ml-4" />}
      <div className={`flex flex-col items-center @5xl:items-start ${showAvatar ? "mt-2" : "mt-4"} ${hasImage ? `px-4 py-3 ${plate} @5xl:px-0` : ""}`}>
        <h1 className="text-xl font-bold">{page.title || `@${page.slug}`}</h1>
        {page.bio && <p className="mt-1.5 max-w-[360px] text-sm whitespace-pre-line text-[var(--moa-muted)]">{page.bio}</p>}
      </div>
    </header>
  ) : (
    <header className={`mb-2 flex flex-col items-center text-center @5xl:items-start @5xl:text-left ${hasImage ? `px-4 py-5 ${plate} @5xl:px-0 @5xl:py-0` : ""}`}>
      {/* 가운데형은 예전 그대로 — 사진에만 얇은 테두리. 웹은 왼쪽 칸 위에 왼쪽 정렬. */}
      <Avatar page={page} className="size-24 text-2xl" imgClassName="border border-[var(--moa-line)]" />
      <h1 className="mt-3 text-xl font-bold">{page.title || `@${page.slug}`}</h1>
      {page.bio && <p className="mt-1.5 max-w-[360px] text-sm whitespace-pre-line text-[var(--moa-muted)]">{page.bio}</p>}
    </header>
  );

  return (
    // @container — 휴대폰 · 웹 배치를 화면 폭이 아니라 이 칸의 폭으로 나눈다(편집 미리보기 틀에서는 늘 휴대폰 모양).
    <div style={style} className="@container min-h-[var(--moa-vh)]">
      {/* 배경 이미지는 페이지 길이가 아니라 화면 높이에 맞춰 붙여 둔다 — 스크롤해도 그대로라 9:16 한 장으로 만들 수 있다.
          배경색을 살짝 덮어 글자 대비를 지킨다. 웹(@5xl)에서는 세로 이미지가 크게 늘어나 흐려져서 배경색만 쓴다. */}
      {hasImage && (
        <div aria-hidden className="pointer-events-none sticky top-0 -mb-[var(--moa-vh)] h-[var(--moa-vh)] overflow-hidden @5xl:hidden">
          <div className="absolute inset-0 bg-cover bg-center" style={{ backgroundImage: `url("${moaImage(t.backgroundImage ?? "", MOA_IMAGE_LARGE)}")` }} />
          <div className="absolute inset-0 bg-[var(--moa-bg)] opacity-25" />
        </div>
      )}
      {page.noticeText && <NoticeBar text={page.noticeText} url={linkBase ? page.noticeUrl : null} />}
      {/* 휴대폰: 480px 한 줄. 웹(@5xl, 1024px 이상): 왼쪽 고정 칸 300px + 오른쪽 목록 640px, 가운데로 모음. */}
      <div
        className={`relative mx-auto flex w-full max-w-[480px] flex-col gap-3 px-4 pb-12 ${cover ? "" : "pt-10"} @5xl:grid @5xl:max-w-[1040px] @5xl:grid-cols-[300px_minmax(0,640px)] @5xl:items-start @5xl:justify-center @5xl:gap-x-12 @5xl:px-10 @5xl:pt-12`}
      >
        <MoaPageBody header={header} items={searchItems} nav={nav}>
          {rendered}
          {rendered.length === 0 && emptyHint ? <p className="py-10 text-center text-sm text-[var(--moa-muted)]">{emptyHint}</p> : null}
        </MoaPageBody>
      </div>
    </div>
  );
}

function Avatar({ page, className, imgClassName = "" }: { page: MoaPageView; className: string; imgClassName?: string }) {
  if (page.avatarUrl) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={moaImage(page.avatarUrl, MOA_IMAGE_SMALL)} alt="" className={`shrink-0 rounded-full bg-[var(--moa-card)] object-cover ${className} ${imgClassName}`} />;
  }
  return (
    <div className={`grid shrink-0 place-items-center rounded-full bg-[var(--moa-card)] font-bold ${className}`}>
      {(page.title || page.slug).slice(0, 1)}
    </div>
  );
}

// 상품 카드 아래 영상 보기 줄 (0068). 누른 수는 같은 블록의 영상 클릭으로 따로 집계한다(/r/블록?v=1).
// 노출은 카드 쪽(data-moa-block)에서 한 번만 센다.
function VideoBar({ href, label, compact }: { href: string | undefined; label: string; compact: boolean }) {
  const inner = (
    <>
      <Play className="size-3.5 fill-current" aria-hidden />
      {compact ? label.replace(" 보기", "") : label}
    </>
  );
  const cls = "flex items-center justify-center gap-1.5 border-t border-[var(--moa-line)] py-2 text-xs font-semibold";
  if (!href) return <span className={cls}>{inner}</span>;
  return (
    <a href={href} data-moa-click className={`${cls} transition-colors active:bg-[var(--moa-line)]`}>
      {inner}
    </a>
  );
}

function Tap({ id, href, className, children }: { id: string; href: string | undefined; className: string; children: ReactNode }) {
  if (!href) {
    return (
      <div data-moa-block={id} className={className}>
        {children}
      </div>
    );
  }
  return (
    <a href={href} data-moa-block={id} data-moa-click className={`${className} transition-transform active:scale-[0.99]`}>
      {children}
    </a>
  );
}

// 한줄공지(0066) — 페이지 맨 위에 흐르는 띠. 움직임 줄이기 설정이면 멈춰서 한 줄로 보인다.
// 같은 문구를 두 번 이어 붙여 -50%까지 옮기면 끊김 없이 돈다.
function NoticeBar({ text, url }: { text: string; url: string | null }) {
  const item = (hidden?: boolean) => (
    // 한 벌이 띠 폭(최대 480px)보다 짧으면 빈칸이 보여서 최소 폭을 띠 폭만큼 둔다
    <span aria-hidden={hidden} className="min-w-[480px] shrink-0 px-6 text-sm font-semibold whitespace-nowrap motion-reduce:min-w-0 motion-reduce:truncate">
      {text}
    </span>
  );
  const body = (
    <span className="flex w-max animate-[moa-marquee_16s_linear_infinite] motion-reduce:w-full motion-reduce:animate-none motion-reduce:justify-center">
      {item()}
      <span className="contents motion-reduce:hidden">{item(true)}</span>
    </span>
  );
  const cls = "relative mx-auto block max-w-[480px] overflow-hidden bg-[var(--moa-accent)] py-2 text-[var(--moa-on-accent)] @5xl:max-w-none";
  return url ? (
    <a href={url} rel="noopener" className={cls}>
      {body}
    </a>
  ) : (
    <div className={cls}>{body}</div>
  );
}

// 스티커(0066) — NEW · SALE 등 작은 표시, 3개까지
function Stickers({ list, center }: { list: Sticker[] | undefined; center?: boolean }) {
  if (!list || list.length === 0) return null;
  return (
    <span className={`mb-1 flex flex-wrap gap-1 ${center ? "justify-center" : ""}`}>
      {list.map((s) => (
        <span key={s} className="rounded px-1.5 py-0.5 text-xs leading-none font-bold text-white" style={{ backgroundColor: STICKER_COLOR[s] }}>
          {s}
        </span>
      ))}
    </span>
  );
}

function SaleBadge({ label }: { label: string }) {
  return (
    <span className="absolute top-2 left-2 rounded-full bg-black/70 px-2.5 py-1 text-xs font-semibold text-white">{label}</span>
  );
}

// 상품 카드 + 품절일 때 대체 상품 (0064). 원래 상품이 회색이면 아래에 대체 상품을 붙이고,
// "품절 상품 숨기기"로 원래 상품이 숨는 경우엔 그 자리에 대체 상품만 보여 준다. 누르면 같은 블록 기록(?alt=1).
// 2칸 · 3칸 진열 칸 (그룹 · 최근 소개한 상품 구역)
const GRID_CLASS: Record<Exclude<ProductLayout, "list">, string> = {
  grid: "grid grid-cols-2 gap-2.5",
  grid3: "grid grid-cols-3 gap-2",
};

function ProductCard(props: { b: VisibleBlock; no?: number; href: string | undefined; buttonClass: string; layout: ProductLayout }) {
  const { b, href } = props;
  if (!b.showAlt || !b.alt) return <ProductCardInner {...props} />;
  const altBlock: VisibleBlock = {
    ...b,
    title: "",
    subtitle: b.sale.kind === "hidden" ? "" : "품절 대신 이 상품은 어때요",
    imageUrl: null,
    data: { ...b.data, stickers: undefined, videoUrl: undefined },
    product: b.alt.product,
    sale: { kind: "normal" },
    showAlt: false,
  };
  const altHref = href ? `${href}${href.includes("?") ? "&" : "?"}alt=1` : undefined;
  // 대체 상품 카드에는 번호를 붙이지 않는다(번호는 원래 상품의 것)
  if (b.sale.kind === "hidden") return <ProductCardInner {...props} no={undefined} b={altBlock} href={altHref} />;
  return (
    <>
      <ProductCardInner {...props} />
      <ProductCardInner {...props} no={undefined} b={altBlock} href={altHref} />
    </>
  );
}

// 상품 번호 배지 (0069) — 이름 앞에 작게
function NoBadge({ no }: { no: number | undefined }) {
  if (!no) return null;
  return <span className="mr-1 font-bold text-[var(--moa-muted)] tabular-nums">#{no}</span>;
}

function ProductCardInner({
  b,
  no,
  href,
  buttonClass,
  layout,
}: {
  b: VisibleBlock;
  no?: number;
  href: string | undefined;
  buttonClass: string;
  layout: ProductLayout;
}) {
  const gray = b.sale.kind === "gray";
  const name = b.title || b.product?.name || "상품";
  const image = b.imageUrl || b.product?.imageUrl;
  const price = formatPrice(b.product?.price ?? null);
  const button = b.sale.kind === "gray" ? b.sale.label : b.data.buttonLabel || "구매하기";
  // 영상 링크(0068) — 판매 중인 카드만. 카드 아래 따로 누르는 줄로 붙인다(카드 링크 안에 링크를 넣을 수 없어서).
  const video = gray ? null : parseVideoLink(b.data.videoUrl);
  const frame = "overflow-hidden rounded-[var(--moa-card-r)] border border-[var(--moa-line)] bg-[var(--moa-card)]";
  const withVideo = (card: ReactNode) =>
    video ? (
      <div className={`flex flex-col ${frame}`}>
        {card}
        <VideoBar href={href ? `${href}${href.includes("?") ? "&" : "?"}v=1` : undefined} label={video.label} compact={layout !== "list"} />
      </div>
    ) : (
      card
    );
  // 영상 줄이 붙으면 테두리 · 모서리는 바깥 틀이 맡는다
  const cardFrame = video ? "" : frame;

  if (layout !== "list") {
    // 2칸 · 3칸 — 사진 위, 이름 · 가격 아래. 3칸은 칸이 좁아 여백 · 이름 글자를 줄인다.
    const three = layout === "grid3";
    return withVideo(
      <Tap id={b.id} href={gray ? undefined : href} className={`relative flex flex-1 flex-col ${cardFrame || "overflow-hidden"}`}>
        <div className="relative aspect-square bg-[var(--moa-line)]">
          {image ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={image} alt="" className={`size-full object-cover ${gray ? "opacity-50 grayscale" : ""}`} />
          ) : (
            <Store className={`absolute inset-0 m-auto opacity-40 ${three ? "size-6" : "size-8"}`} aria-hidden />
          )}
          {b.sale.kind === "gray" && <SaleBadge label={b.sale.label} />}
        </div>
        <div className={`flex flex-1 flex-col gap-0.5 ${three ? "p-2" : "p-2.5"} ${gray ? "opacity-60" : ""}`}>
          <Stickers list={b.data.stickers} />
          <p className={`line-clamp-2 font-semibold ${three ? "text-xs" : "text-sm"}`}>
            <NoBadge no={no} />
            {name}
          </p>
          {price && <p className="text-sm font-bold tabular-nums">{price}</p>}
        </div>
      </Tap>,
    );
  }

  return withVideo(
    // 360px 미만(아이폰 SE 등)에서는 사진 · 간격 · 버튼 여백을 줄여 상품 이름 자리를 넓힌다
    <Tap id={b.id} href={gray ? undefined : href} className={`relative flex items-center gap-2.5 p-2.5 min-[360px]:gap-3 ${cardFrame}`}>
      <div className="relative size-16 shrink-0 overflow-hidden rounded-[calc(var(--moa-card-r)*0.6)] bg-[var(--moa-line)] min-[360px]:size-20">
        {image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={image} alt="" className={`size-full object-cover ${gray ? "opacity-50 grayscale" : ""}`} />
        ) : (
          <Store className="absolute inset-0 m-auto size-7 opacity-40" aria-hidden />
        )}
      </div>
      <div className={`min-w-0 flex-1 ${gray ? "opacity-60" : ""}`}>
        <Stickers list={b.data.stickers} />
        <p className="line-clamp-2 text-sm font-semibold">
          <NoBadge no={no} />
          {name}
        </p>
        {b.subtitle && <p className="mt-0.5 line-clamp-1 text-xs text-[var(--moa-muted)]">{b.subtitle}</p>}
        {price && <p className="mt-1 text-sm font-bold tabular-nums">{price}</p>}
      </div>
      <span
        className={`shrink-0 rounded-[var(--moa-btn-r)] px-2.5 py-2 text-xs font-semibold min-[360px]:px-3 ${gray ? "bg-[var(--moa-line)] text-[var(--moa-muted)]" : buttonClass}`}
      >
        {button}
      </span>
    </Tap>,
  );
}
