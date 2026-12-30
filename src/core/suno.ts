// Suno（2026-12-05 新增，见 DECISIONS §98）：播放条上这首歌的收藏与标签。纯逻辑，页面脚本与侧边栏共用。
// 同一个标题常有好几个版本（Suno 一次生成两首、再改再生成），标题、风格都一样——只有歌曲 ID 不同，所以收藏按歌曲 ID 记，
// 列表里同时显示时长、封面和 ID 的前几位，同名的几个版本一眼分得开。
// 只记歌曲的信息，不存音频：Suno 自 2026-08 起不再公开 mp3，网页播放器放的是加密的音频（DECISIONS §98 实测），
// 下载只能走 Suno 自己的"Download"（计入你的下载次数）——TubeMuse 不代为下载，也不绕过。

import { SUNO, TAGS } from '../config/defaults';
import { SUNO_IMAGE_ORIGINS, SUNO_PAGES, SUNO_SONG_BASE } from '../config/endpoints';
import { cleanText, countTags, mergeTags, normalizeTag, retag, tagKey, tagList, withTags, type TagCount } from './collection';

export { normalizeTag, splitTags, tagKey } from './collection';

export const SUNO_MSG = {
  /** 侧边栏 → 页面脚本：现在播放条上是哪首 */
  getState: 'tubemuse:suno:get-state',
  /** 页面脚本 → 侧边栏：播放条上的歌换了、播放 / 暂停了 */
  state: 'tubemuse:suno:state',
  /** 侧边栏 → 页面脚本：读一次这个歌曲页的歌名和歌词（只在点「下载歌词」时；2026-12-18 新增，见 DECISIONS §113） */
  getLyrics: 'tubemuse:suno:get-lyrics',
  /** 侧边栏 → 页面脚本：读一次这个歌曲页的歌名和 Styles 栏全文（只在点「下载 Style」时；2026-12-31 新增，见 DECISIONS §160） */
  getStyle: 'tubemuse:suno:get-style',
} as const;

// ── 歌曲 ID 与链接 ──

const SONG_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Suno 的歌曲 ID：UUID（小写；2026-12-05 实测歌曲页是 /song/<UUID>） */
export function isSunoId(x: unknown): x is string {
  return typeof x === 'string' && SONG_ID.test(x);
}

/** 网址在 Suno 站内时，去掉站点那一段剩下的路径（不在站内时 undefined） */
function sitePath(url: string): string | undefined {
  if (typeof url !== 'string' || url.length > 2000) return undefined;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  if (u.username || u.password) return undefined;
  const plain = `${u.origin}${u.pathname}`;
  const page = SUNO_PAGES.find((p) => plain.startsWith(p));
  return page === undefined ? undefined : plain.slice(page.length);
}

/** 歌曲页的链接（/song/<歌曲 ID>，后面的 ?show_comments=true 之类不管）→ 歌曲 ID；别的链接 undefined */
export function sunoIdFromUrl(url: string): string | undefined {
  const m = /^song\/([0-9a-fA-F-]{36})\/?$/.exec(sitePath(url) ?? '');
  const id = m?.[1]?.toLowerCase();
  return isSunoId(id) ? id : undefined;
}

const HANDLE = /^[A-Za-z0-9._-]{1,64}$/;

/** 作者主页的链接（/@<用户名>）→ 用户名（不带 @）；别的链接 undefined */
export function sunoHandleFromUrl(url: string): string | undefined {
  const m = /^@([^/]+)\/?$/.exec(sitePath(url) ?? '');
  return m?.[1] && HANDLE.test(m[1]) ? m[1] : undefined;
}

/** 这首歌在 Suno 上的页面（「在 Suno 打开」，在新标签页里打开） */
export const sunoSongUrl = (id: string): string => `${SUNO_SONG_BASE}${id}`;

/** 作者在 Suno 上的主页 */
export const sunoHandleUrl = (handle: string): string => `${SUNO_SONG_BASE.replace(/song\/$/, '')}@${handle}`;

/** 列表里显示的 ID 前几位 */
export const shortSunoId = (id: string): string => id.slice(0, SUNO.shortIdChars);

/**
 * 封面只认 Suno 的图片 CDN（CSP 的 img-src 只放了它）；去掉 ?width=100 之类的参数（显示时再按需要的大小加）。
 * 不是的 undefined
 */
export function sunoCoverUrl(url: unknown): string | undefined {
  if (typeof url !== 'string' || url.length > 400) return undefined;
  try {
    const u = new URL(url);
    if (!SUNO_IMAGE_ORIGINS.includes(u.origin) || u.username || u.password || !/^\/[\w./-]+\.(?:jpe?g|png|webp)$/i.test(u.pathname)) return undefined;
    return `${u.origin}${u.pathname}`;
  } catch {
    return undefined;
  }
}

/** 侧边栏里的小封面：Suno 的图片 CDN 认 ?width=（页面上自己就用 100、360、720） */
export const sunoCoverThumb = (cover: string): string => `${cover}?width=100`;

/** 时长（秒）：只认合理的，保留一位小数 */
export function sanitizeSunoDuration(x: unknown): number | undefined {
  if (typeof x !== 'number' || !Number.isFinite(x) || x <= 0 || x > SUNO.maxDurationSec) return undefined;
  return Math.round(x * 10) / 10;
}

// ── 歌曲 ──

export interface SunoSongInput {
  /** 歌曲 ID（UUID）：同名的几个版本靠它分开 */
  id: string;
  title: string;
  /** 作者显示的名字与用户名（播放条上读到的；读不到就没有） */
  author?: string;
  handle?: string;
  /** 时长（秒，播放器读到的） */
  duration?: number;
  /** 封面（Suno 图片 CDN 上的地址，不带参数） */
  cover?: string;
}

export interface SunoSavedSong extends SunoSongInput {
  savedAt: number;
  tags: string[];
}

export interface SunoState {
  songs: Record<string, SunoSavedSong>;
}

export const emptySunoState = (): SunoState => ({ songs: {} });

/** 页面脚本交来的歌（页面内容不可信）：逐项校验，ID 不对就整条不要 */
export function sanitizeSunoSong(raw: unknown): SunoSongInput | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id.toLowerCase() : undefined;
  if (!isSunoId(id)) return undefined;
  const song: SunoSongInput = { id, title: cleanText(r.title, SUNO.titleMaxChars) };
  const author = cleanText(r.author, SUNO.nameMaxChars);
  if (author) song.author = author;
  if (typeof r.handle === 'string' && HANDLE.test(r.handle)) song.handle = r.handle;
  const duration = sanitizeSunoDuration(r.duration);
  if (duration !== undefined) song.duration = duration;
  const cover = sunoCoverUrl(r.cover);
  if (cover) song.cover = cover;
  return song;
}

function sanitizeSaved(raw: unknown): SunoSavedSong | undefined {
  const base = sanitizeSunoSong(raw);
  const r = raw as Record<string, unknown> | undefined;
  if (!base || !r || typeof r.savedAt !== 'number' || !Number.isFinite(r.savedAt)) return undefined;
  return { ...base, savedAt: r.savedAt, tags: mergeTags([], tagList(r.tags)).slice(0, TAGS.maxPerItem) };
}

export type SunoOp =
  | { op: 'save'; song: SunoSongInput; tags: string[] }
  | { op: 'remove'; id: string }
  | { op: 'tags'; id: string; add: string[]; remove: string[] }
  | { op: 'renameTag'; from: string; to: string }
  | { op: 'deleteTag'; tag: string }
  | { op: 'restore'; item: SunoSavedSong };

/** 校验一条操作（歌的信息来自 Suno 页面，不可信）；不合格时 undefined */
export function parseSunoOp(raw: unknown): SunoOp | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  switch (r.op) {
    case 'save': {
      const song = sanitizeSunoSong(r.song);
      return song && { op: 'save', song, tags: tagList(r.tags) };
    }
    case 'remove':
      return isSunoId(r.id) ? { op: 'remove', id: r.id } : undefined;
    case 'tags':
      return isSunoId(r.id) ? { op: 'tags', id: r.id, add: tagList(r.add), remove: tagList(r.remove) } : undefined;
    case 'renameTag': {
      const from = normalizeTag(r.from);
      const to = normalizeTag(r.to);
      return from && to ? { op: 'renameTag', from, to } : undefined;
    }
    case 'deleteTag': {
      const tag = normalizeTag(r.tag);
      return tag ? { op: 'deleteTag', tag } : undefined;
    }
    case 'restore': {
      const item = sanitizeSaved(r.item);
      return item && { op: 'restore', item };
    }
    default:
      return undefined;
  }
}

/** 执行一条操作；超出上限等情况返回原状态与人话原因 */
export function applySunoOp(state: SunoState, op: SunoOp, now: number): { state: SunoState; error?: string } {
  switch (op.op) {
    case 'save': {
      const prev = state.songs[op.song.id];
      if (!prev && Object.keys(state.songs).length >= SUNO.maxItems) return { state, error: `收藏的歌已满 ${SUNO.maxItems} 首：先移出一些` };
      // 再次收藏同一首：用新读到的标题、作者等更新（改过名的歌标题会变），新的没读到的项保留旧的；收藏时间与标签不变
      const merged: SunoSavedSong = {
        ...prev,
        ...op.song,
        title: op.song.title || prev?.title || '',
        ...(op.song.author ? {} : prev?.author ? { author: prev.author } : {}),
        ...(op.song.handle ? {} : prev?.handle ? { handle: prev.handle } : {}),
        ...(op.song.duration !== undefined ? {} : prev?.duration !== undefined ? { duration: prev.duration } : {}),
        ...(op.song.cover ? {} : prev?.cover ? { cover: prev.cover } : {}),
        savedAt: prev?.savedAt ?? now,
        tags: prev?.tags ?? [],
      };
      const r = withTags(merged, op.tags);
      return r.error ? { state, error: r.error } : { state: { songs: { ...state.songs, [op.song.id]: r.item } } };
    }
    case 'remove': {
      const { [op.id]: _gone, ...songs } = state.songs;
      return { state: { songs } };
    }
    case 'tags': {
      const item = state.songs[op.id];
      if (!item) return { state, error: '这首歌已经不在收藏里了：先收藏再加标签' };
      const r = withTags(item, op.add, op.remove);
      return r.error ? { state, error: r.error } : { state: { songs: { ...state.songs, [op.id]: r.item } } };
    }
    case 'renameTag':
      return { state: { songs: retag(state.songs, op.from, [op.to]) } };
    case 'deleteTag':
      return { state: { songs: retag(state.songs, op.tag, []) } };
    case 'restore':
      return { state: { songs: { ...state.songs, [op.item.id]: op.item } } };
  }
}

/** 存储里读出来的数据：逐条校验，坏的丢掉 */
export function sanitizeSunoState(raw: unknown): SunoState {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const songs: Record<string, SunoSavedSong> = {};
  for (const v of Object.values(r.songs && typeof r.songs === 'object' ? r.songs : {})) {
    const item = sanitizeSaved(v);
    if (item) songs[item.id] = item;
  }
  return { songs };
}

/** 所有标签与用了几次：多的在前，一样多按名字 */
export function sunoTagCounts(state: SunoState): TagCount[] {
  return countTags(Object.values(state.songs));
}

/** 侧边栏的列表：按标签、关键词（标题、作者、标签、歌曲 ID）筛选，最近收藏的在前 */
export function filterSuno(state: SunoState, f: { tag?: string; q?: string }): SunoSavedSong[] {
  const q = f.q?.trim().toLocaleLowerCase() ?? '';
  const tag = f.tag ? tagKey(f.tag) : undefined;
  return Object.values(state.songs)
    .filter((s) => !tag || s.tags.some((t) => tagKey(t) === tag))
    .filter((s) => !q || [s.title, s.author ?? '', s.handle ?? '', s.id, ...s.tags].some((x) => x.toLocaleLowerCase().includes(q)))
    .sort((a, b) => b.savedAt - a.savedAt);
}

const titleKey = (title: string): string => title.trim().toLocaleLowerCase();

/** 收藏里同一个标题有几首（同名的不同版本）：标题 → 首数；空标题不算 */
export function sunoTitleCounts(state: SunoState): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of Object.values(state.songs)) {
    const k = titleKey(s.title);
    if (k) out.set(k, (out.get(k) ?? 0) + 1);
  }
  return out;
}

/** 这首在收藏里有几个同名的版本（含它自己）；空标题 1 */
export const sunoVersions = (counts: Map<string, number>, title: string): number => counts.get(titleKey(title)) ?? 1;

/**
 * 收藏过的这首又出现在播放条上、而收藏里缺的信息这次读到了（收藏时音频还没载入、没有时长；封面、作者当时没读到）：
 * 侧边栏据此补上（只补缺的，不改标题、标签和收藏时间）
 */
export function sunoMissingInfo(saved: SunoSavedSong, now: SunoSongInput): boolean {
  if (saved.id !== now.id) return false;
  return (now.duration !== undefined && saved.duration === undefined) || (!!now.cover && !saved.cover) || (!!now.author && !saved.author) || (!!now.handle && !saved.handle);
}

// ── 当前标签页 ──

/** 播放条上的这首（页面脚本读到的）：在播还是停着 */
export interface SunoNowPlaying extends SunoSongInput {
  playing: boolean;
}

/** 当前标签页的 Suno 脚本报给侧边栏的状态（"不静默"：没有歌、认不出播放条都看得见） */
export interface SunoTabState {
  enabled: boolean;
  /** 播放条上的这首；页面上还没放过歌时没有 */
  current?: SunoNowPlaying;
  /** 播放器在放、却认不出播放条上是哪首（Suno 改版了）：人话原因 */
  problem?: string;
  /** 当前标签页是一首歌自己的页面（/song/<ID>）时，这首的 ID（「下载歌词」只在歌曲页上能用；可能和播放条上的不是同一首） */
  songPage?: string;
}

/** 页面脚本报来的状态（不可信）：歌逐项校验，认不出的当没有 */
export function sanitizeSunoTabState(raw: unknown): SunoTabState | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const state: SunoTabState = { enabled: r.enabled === true };
  const song = sanitizeSunoSong(r.current);
  if (song) state.current = { ...song, playing: (r.current as Record<string, unknown>).playing === true };
  if (typeof r.problem === 'string' && r.problem) state.problem = cleanText(r.problem, 200);
  if (isSunoId(r.songPage)) state.songPage = r.songPage;
  return state;
}
