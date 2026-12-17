// QQ 音乐（2026-12-17 新增，见 DECISIONS §111）：单曲页上这首歌的收藏与标签。纯逻辑，页面脚本与侧边栏共用。
// 收藏按网址里的歌曲 ID 记（单曲页 /n/ryqq_v2/songDetail/<歌曲 ID>），只记歌名、歌手、专辑这几样页面上看得到的信息，
// 点一下就在新标签页打开这首歌的单曲页。不存音频、不存封面（封面要另放图片域名进 img-src，见 DECISIONS §111）。

import { QQ_MUSIC, TAGS } from '../config/defaults';
import { QQ_MUSIC_PAGES, QQ_MUSIC_SONG_BASE } from '../config/endpoints';
import { cleanText, countTags, mergeTags, normalizeTag, retag, tagKey, tagList, withTags, type TagCount } from './collection';

export { normalizeTag, splitTags, tagKey } from './collection';

export const QQ_MUSIC_MSG = {
  /** 侧边栏 → 页面脚本：现在这一页是不是单曲页、是哪首 */
  getState: 'tubemuse:qqmusic:get-state',
  /** 页面脚本 → 侧边栏：换了一页（站内跳转不重新加载）、这首歌的信息读到了 */
  state: 'tubemuse:qqmusic:state',
} as const;

// ── 歌曲 ID 与链接 ──

/**
 * 歌曲 ID：站内的链接用 14 位的字母数字编号（songmid，如 000UmAJY2n3GsM，区分大小写）；
 * 单曲页也认纯数字的编号（/songDetail/359984147 打开的是同一首，2026-12-17 实测），一并认下
 */
const SONG_ID = /^(?:[0-9A-Za-z]{14}|[1-9][0-9]{0,11})$/;

export function isQqMusicId(x: unknown): x is string {
  return typeof x === 'string' && SONG_ID.test(x);
}

/** 网址在 QQ 音乐网页版站内时，去掉站点那一段剩下的路径（不在站内时 undefined） */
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
  const page = QQ_MUSIC_PAGES.find((p) => plain.startsWith(p));
  return page === undefined ? undefined : plain.slice(page.length);
}

/** 单曲页的链接（/n/ryqq_v2/songDetail/<歌曲 ID>，旧的 /n/ryqq/… 也认；后面的 ?songtype=0 之类不管）→ 歌曲 ID；别的页面 undefined */
export function qqMusicIdFromUrl(url: string): string | undefined {
  const id = /^n\/ryqq(?:_v2)?\/songDetail\/([^/]+)\/?$/.exec(sitePath(url) ?? '')?.[1];
  return isQqMusicId(id) ? id : undefined;
}

/** 网址是不是 QQ 音乐网页版站内的页面（单曲页之外的也算） */
export const isQqMusicSite = (url: string): boolean => sitePath(url) !== undefined;

/** 这首歌的单曲页（收藏列表里点一下，在新标签页里打开） */
export const qqMusicSongUrl = (id: string): string => `${QQ_MUSIC_SONG_BASE}${id}`;

/** 列表里显示的几位歌手 */
export const qqSingersText = (singers: readonly string[]): string => singers.join(' / ');

// ── 歌曲 ──

/** 单曲页上看得到的这首歌的信息 */
export interface QqSongInfo {
  title: string;
  /** 歌手（合唱的有几位） */
  singers: string[];
  album?: string;
}

export interface QqSongInput extends QqSongInfo {
  /** 歌曲 ID（网址里的那一段） */
  id: string;
}

export interface QqSavedSong extends QqSongInput {
  savedAt: number;
  tags: string[];
}

export interface QqMusicState {
  songs: Record<string, QqSavedSong>;
}

export const emptyQqMusicState = (): QqMusicState => ({ songs: {} });

/** 歌手名单（不可信）：逐个去控制字符、限长，去掉空的和重复的，最多几位 */
function singerList(x: unknown): string[] {
  if (!Array.isArray(x)) return [];
  const out: string[] = [];
  for (const raw of x.slice(0, QQ_MUSIC.maxSingers * 2)) {
    const name = cleanText(raw, QQ_MUSIC.nameMaxChars);
    if (name && !out.includes(name)) out.push(name);
  }
  return out.slice(0, QQ_MUSIC.maxSingers);
}

/** 页面脚本交来的歌（页面内容不可信）：逐项校验，ID 不对就整条不要 */
export function sanitizeQqSong(raw: unknown): QqSongInput | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (!isQqMusicId(r.id)) return undefined;
  const song: QqSongInput = { id: r.id, title: cleanText(r.title, QQ_MUSIC.titleMaxChars), singers: singerList(r.singers) };
  const album = cleanText(r.album, QQ_MUSIC.albumMaxChars);
  if (album) song.album = album;
  return song;
}

function sanitizeSaved(raw: unknown): QqSavedSong | undefined {
  const base = sanitizeQqSong(raw);
  const r = raw as Record<string, unknown> | undefined;
  if (!base || !r || typeof r.savedAt !== 'number' || !Number.isFinite(r.savedAt)) return undefined;
  return { ...base, savedAt: r.savedAt, tags: mergeTags([], tagList(r.tags)).slice(0, TAGS.maxPerItem) };
}

export type QqMusicOp =
  | { op: 'save'; song: QqSongInput; tags: string[] }
  | { op: 'remove'; id: string }
  | { op: 'tags'; id: string; add: string[]; remove: string[] }
  | { op: 'renameTag'; from: string; to: string }
  | { op: 'deleteTag'; tag: string }
  | { op: 'restore'; item: QqSavedSong };

/** 校验一条操作（歌的信息来自 QQ 音乐的页面，不可信）；不合格时 undefined */
export function parseQqMusicOp(raw: unknown): QqMusicOp | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  switch (r.op) {
    case 'save': {
      const song = sanitizeQqSong(r.song);
      return song && { op: 'save', song, tags: tagList(r.tags) };
    }
    case 'remove':
      return isQqMusicId(r.id) ? { op: 'remove', id: r.id } : undefined;
    case 'tags':
      return isQqMusicId(r.id) ? { op: 'tags', id: r.id, add: tagList(r.add), remove: tagList(r.remove) } : undefined;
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
export function applyQqMusicOp(state: QqMusicState, op: QqMusicOp, now: number): { state: QqMusicState; error?: string } {
  switch (op.op) {
    case 'save': {
      const prev = state.songs[op.song.id];
      if (!prev && Object.keys(state.songs).length >= QQ_MUSIC.maxItems) return { state, error: `收藏的歌已满 ${QQ_MUSIC.maxItems} 首：先移出一些` };
      // 再次收藏同一首（或页面上的信息变了时补上）：用新读到的歌名、歌手、专辑，没读到的项保留旧的；收藏时间与标签不变
      const merged: QqSavedSong = {
        id: op.song.id,
        title: op.song.title || prev?.title || '',
        singers: op.song.singers.length ? op.song.singers : (prev?.singers ?? []),
        ...(op.song.album ? { album: op.song.album } : prev?.album ? { album: prev.album } : {}),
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
export function sanitizeQqMusicState(raw: unknown): QqMusicState {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const songs: Record<string, QqSavedSong> = {};
  for (const v of Object.values(r.songs && typeof r.songs === 'object' ? r.songs : {})) {
    const item = sanitizeSaved(v);
    if (item) songs[item.id] = item;
  }
  return { songs };
}

/** 所有标签与用了几次：多的在前，一样多按名字 */
export function qqMusicTagCounts(state: QqMusicState): TagCount[] {
  return countTags(Object.values(state.songs));
}

/** 侧边栏的列表：按标签、关键词（歌名、歌手、专辑、标签、歌曲 ID）筛选，最近收藏的在前 */
export function filterQqMusic(state: QqMusicState, f: { tag?: string; q?: string }): QqSavedSong[] {
  const q = f.q?.trim().toLocaleLowerCase() ?? '';
  const tag = f.tag ? tagKey(f.tag) : undefined;
  return Object.values(state.songs)
    .filter((s) => !tag || s.tags.some((t) => tagKey(t) === tag))
    .filter((s) => !q || [s.title, ...s.singers, s.album ?? '', s.id, ...s.tags].some((x) => x.toLocaleLowerCase().includes(q)))
    .sort((a, b) => b.savedAt - a.savedAt);
}

/**
 * 收藏过的这首此刻开在单曲页上、页面上读到的信息和收藏里的不一样（收藏时页面还没显示歌名；或 QQ 音乐改了歌名、专辑）：
 * 侧边栏据此更新（只更新歌名、歌手、专辑这几样读到的，标签和收藏时间不动）。读到的歌名是空的不算
 */
export function qqMusicInfoChanged(saved: QqSavedSong, now: QqSongInput): boolean {
  if (saved.id !== now.id || !now.title) return false;
  return (
    saved.title !== now.title ||
    (now.singers.length > 0 && qqSingersText(saved.singers) !== qqSingersText(now.singers)) ||
    (!!now.album && saved.album !== now.album)
  );
}

// ── 页面上读到的信息是不是这一首的 ──

/** 信息的"指纹"：歌名空着的当没读到 */
const fingerprint = (info: QqSongInfo | undefined): string => (info?.title ? JSON.stringify([info.title, info.singers, info.album ?? '']) : '');

/**
 * 页面上显示的歌名、歌手、专辑是不是网址里这一首的（2026-12-17 实测，DECISIONS §111）：
 * QQ 音乐是单页应用，在站内点进另一首时网址先换，页面上的信息要等数据回来才换——这之间页面上还是上一首的，
 * 慢的时候上一首的数据甚至晚到、在新的一页上闪一下。歌曲 ID 页面上只有网址里有（服务器出的页面另有 <link rel="canonical">，
 * 站内跳转后它不跟着换），所以这样认：
 * - 页面刚载入、canonical 指的就是网址里这一首：页面是服务器按这一首出的，读到的就是它；
 * - 网址里的歌换了（站内跳转）：换之前页面上显示的那一份不算这一首的，等页面上出现不一样的信息才算；
 * - 页面刚载入、canonical 对不上（不该出现）：当时页面上的那一份也不算，等它换。
 * 认下之后页面上再变（数据又回来一次）照样跟着显示。认不出的不猜：只报网址里的歌曲 ID，信息空着。
 * 页面脚本每次页面有变化、每隔一会儿、侧边栏来问时都调用一次 observe。
 */
export class QqSongWatch {
  private started = false;
  private id: string | undefined;
  private lastFp = '';
  private staleFp = '';
  private fresh = false;

  observe(pathId: string | undefined, info: QqSongInfo | undefined, canonicalId?: string): QqSongInput | undefined {
    const fp = fingerprint(info);
    if (!this.started) {
      this.started = true;
      this.id = pathId;
      this.staleFp = pathId !== undefined && canonicalId === pathId ? '' : fp;
    } else if (pathId !== this.id) {
      this.id = pathId;
      this.staleFp = this.lastFp;
      this.fresh = false;
    }
    if (!this.fresh && fp && fp !== this.staleFp) this.fresh = true;
    this.lastFp = fp;
    if (pathId === undefined) return undefined;
    return this.fresh && fp && info ? { id: pathId, title: info.title, singers: info.singers, ...(info.album ? { album: info.album } : {}) } : { id: pathId, title: '', singers: [] };
  }
}

// ── 当前标签页 ──

/** 当前标签页的 QQ 音乐脚本报给侧边栏的状态（"不静默"：不是单曲页、信息还没读到都看得见） */
export interface QqMusicTabState {
  enabled: boolean;
  /** 单曲页上的这首；不是单曲页时没有。歌名空着 = 页面上还没读到这一首的信息 */
  current?: QqSongInput;
}

/** 页面脚本报来的状态（不可信）：歌逐项校验，认不出的当没有 */
export function sanitizeQqMusicTabState(raw: unknown): QqMusicTabState | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const state: QqMusicTabState = { enabled: r.enabled === true };
  const song = sanitizeQqSong(r.current);
  if (song) state.current = song;
  return state;
}
