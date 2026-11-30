import "./server-guard";

// YouTube 댓글 — 게시물 댓글 자동화(0062)의 유튜브 쪽 호출 모음.
//   · 첫 댓글: commentThreads.insert (50 units)
//   · 답글:   comments.insert parentId (50 units)
//   · 읽기:   commentThreads.list order=time (1 unit) · 최근 영상: channels.list + playlistItems.list (1 unit씩)
// 유튜브에는 DM이 없고, 새 댓글 웹훅도 없어 1분 점검(5분마다 게시물별)으로 읽는다.
// 쓰기에는 youtube.force-ssl 권한이 필요하다 — 이 권한 없이 연결한 채널은 다시 연결해야 한다.
// 일일 할당량(10,000 units)은 Google Cloud 프로젝트 전체가 같이 쓴다(업로드 한 번 1,600 units).

const API = "https://www.googleapis.com/youtube/v3";
export const YOUTUBE_COMMENT_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";

export type YouTubeErrorKind = "TOKEN" | "PERMISSION" | "RATE_LIMIT" | "NOT_FOUND" | "DISABLED" | "OTHER";

export class YouTubeApiError extends Error {
  constructor(
    message: string,
    readonly kind: YouTubeErrorKind,
    readonly status: number,
  ) {
    super(message);
    this.name = "YouTubeApiError";
  }
}

async function call<T>(method: "GET" | "POST", path: string, token: string, params: Record<string, string>, body?: unknown): Promise<T> {
  const url = new URL(`${API}${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (res.ok) return (text ? JSON.parse(text) : {}) as T;

  let reason = "";
  let message = text.slice(0, 300);
  try {
    const j = JSON.parse(text) as { error?: { message?: string; errors?: Array<{ reason?: string }> } };
    reason = j.error?.errors?.[0]?.reason ?? "";
    message = j.error?.message ?? message;
  } catch {
    // 본문이 JSON이 아니면 그대로
  }
  let kind: YouTubeErrorKind = "OTHER";
  if (res.status === 401) kind = "TOKEN";
  else if (reason === "quotaExceeded" || reason === "rateLimitExceeded" || reason === "userRateLimitExceeded" || res.status === 429) kind = "RATE_LIMIT";
  else if (reason === "insufficientPermissions" || reason === "ACCESS_TOKEN_SCOPE_INSUFFICIENT" || /insufficient.*scope/i.test(message)) kind = "PERMISSION";
  else if (reason === "commentsDisabled") kind = "DISABLED";
  else if (res.status === 404) kind = "NOT_FOUND";
  throw new YouTubeApiError(`YouTube ${res.status}${reason ? ` ${reason}` : ""}: ${message}`, kind, res.status);
}

export interface YouTubeComment {
  /** 댓글 스레드 id = 맨 위 댓글 id (답글의 parentId로 쓴다) */
  id: string;
  text: string;
  authorChannelId: string | null;
  authorName: string | null;
  publishedAt: string;
}

interface ThreadList {
  nextPageToken?: string;
  items?: Array<{
    id: string;
    snippet?: {
      topLevelComment?: {
        id?: string;
        snippet?: {
          textOriginal?: string;
          textDisplay?: string;
          authorDisplayName?: string;
          authorChannelId?: { value?: string };
          publishedAt?: string;
        };
      };
    };
  }>;
}

/** 영상의 맨 위 댓글을 최근 순으로. sinceMs보다 오래된 댓글이 나오면 그만 읽는다(최대 maxPages쪽). */
export async function listVideoComments(token: string, videoId: string, opts: { sinceMs?: number; maxPages?: number } = {}): Promise<YouTubeComment[]> {
  const out: YouTubeComment[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < (opts.maxPages ?? 3); page++) {
    const r = await call<ThreadList>("GET", "/commentThreads", token, {
      part: "snippet",
      videoId,
      order: "time",
      maxResults: "100",
      textFormat: "plainText",
      ...(pageToken ? { pageToken } : {}),
    });
    let reachedOld = false;
    for (const t of r.items ?? []) {
      const s = t.snippet?.topLevelComment?.snippet;
      if (!s?.publishedAt) continue;
      if (opts.sinceMs && new Date(s.publishedAt).getTime() < opts.sinceMs) {
        reachedOld = true;
        continue;
      }
      out.push({
        id: t.id,
        text: s.textOriginal ?? s.textDisplay ?? "",
        authorChannelId: s.authorChannelId?.value ?? null,
        authorName: s.authorDisplayName ?? null,
        publishedAt: s.publishedAt,
      });
    }
    pageToken = r.nextPageToken;
    if (!pageToken || reachedOld) break;
  }
  return out;
}

/** 영상에 맨 위 댓글을 단다 (첫 댓글). 고정은 API로 할 수 없다. */
export async function postVideoComment(token: string, videoId: string, text: string): Promise<{ id: string }> {
  const r = await call<{ id?: string }>("POST", "/commentThreads", token, { part: "snippet" }, {
    snippet: { videoId, topLevelComment: { snippet: { textOriginal: text } } },
  });
  if (!r.id) throw new YouTubeApiError("YouTube 응답에 댓글 id가 없어요", "OTHER", 200);
  return { id: r.id };
}

/** 댓글에 답글을 단다. parentId = 댓글 스레드 id */
export async function replyToVideoComment(token: string, parentId: string, text: string): Promise<{ id: string }> {
  const r = await call<{ id?: string }>("POST", "/comments", token, { part: "snippet" }, {
    snippet: { parentId, textOriginal: text },
  });
  if (!r.id) throw new YouTubeApiError("YouTube 응답에 답글 id가 없어요", "OTHER", 200);
  return { id: r.id };
}

export interface YouTubeVideo {
  id: string;
  title: string;
  publishedAt: string;
  thumbnailUrl: string | null;
}

/** 채널의 최근 업로드 영상 (search는 100 units라 업로드 재생목록으로 읽는다) */
export async function listRecentVideos(token: string, limit = 30): Promise<YouTubeVideo[]> {
  const ch = await call<{ items?: Array<{ contentDetails?: { relatedPlaylists?: { uploads?: string } } }> }>("GET", "/channels", token, {
    part: "contentDetails",
    mine: "true",
  });
  const uploads = ch.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!uploads) return [];
  const pl = await call<{
    items?: Array<{
      snippet?: {
        title?: string;
        publishedAt?: string;
        resourceId?: { videoId?: string };
        thumbnails?: { medium?: { url?: string }; default?: { url?: string } };
      };
      contentDetails?: { videoId?: string; videoPublishedAt?: string };
    }>;
  }>("GET", "/playlistItems", token, { part: "snippet,contentDetails", playlistId: uploads, maxResults: String(Math.min(50, limit)) });
  return (pl.items ?? [])
    .map((it) => ({
      id: it.contentDetails?.videoId ?? it.snippet?.resourceId?.videoId ?? "",
      title: it.snippet?.title ?? "",
      publishedAt: it.contentDetails?.videoPublishedAt ?? it.snippet?.publishedAt ?? "",
      thumbnailUrl: it.snippet?.thumbnails?.medium?.url ?? it.snippet?.thumbnails?.default?.url ?? null,
    }))
    .filter((v) => v.id);
}
