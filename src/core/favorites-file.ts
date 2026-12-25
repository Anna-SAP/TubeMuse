// 收藏的导出 / 导入（2026-12-06 新增，用户要求，见 DECISIONS §99；2026-12-17 起 QQ 音乐也有，见 DECISIONS §112）：
// 小红书、小宇宙、Suno、QQ 音乐的收藏只存在这个浏览器里，
// 换浏览器时在旧浏览器导出成一个 JSON 文件，在新浏览器导入，和那边已有的收藏合并去重。纯逻辑，单测直接覆盖。
//
// 文件里每一块数据用的是存储里同一个键名（xhs、xyzSaved、xyzFollows、suno、qqMusic）、同一种结构，所以设置页"导出全部数据"的文件也能拿来导入
// （只取这一页的那一块）。导入的文件当不可信输入：逐条过存储读取时用的同一套校验，坏的条目丢掉并照实说跳过了几条。
//
// 合并规则（"与本机已有收藏合并去重"）：按 ID 去重，同一条只留一条，什么都不删——
//   标签：两边的并在一起（不分大小写去重，本机的在前）；超过每条的上限时多出的不加，并说明有几条这样。
//   收藏时间：取最早的那个（第一次收藏的时间）。
//   其余信息（标题、作者、封面、时长…）：以本机的为准，本机缺的用文件里的补上（QQ 音乐的歌手名单是列表：本机的是空的才用文件里的）。
//   小红书笔记的发布时间：页面数据里的比由笔记 ID 推算的准，本机只有推算的、文件里有页面数据的就换上；打开笔记的链接本机没带
//   xsec_token、文件里带了就换上（不带令牌从外面打开会显示"暂时无法浏览"）。博主卡片下的最新笔记：取记下得晚的那一份。
//   小宇宙"关注的节目"：本机名单在前、文件里多出的接在后面；你起的名称以本机为准（本机没起的用文件里的）；各节目最近读到的几集取读得晚的。
//   例外：这个浏览器里的名单还是没动过的预置名单（文件里的名单又不是空的）时，换成文件里的名单——预置名单不是你攒下的，
//   合并进去会把你在旧浏览器里删掉的节目又加回来。
//   收藏条数到上限时，多出的不导入，并说明有几条。

import { FAVORITES, QQ_MUSIC, SUNO, TAGS, XHS, XYZ, XYZ_FOLLOW } from '../config/defaults';
import { mergeTags } from './collection';
import { sanitizeQqMusicState, type QqMusicState, type QqSavedSong } from './qqmusic';
import { sanitizeSunoState, type SunoSavedSong, type SunoState } from './suno';
import { formatDateTime } from './time';
import { sanitizeXhsState, type XhsSavedNote, type XhsSavedUser, type XhsState } from './xhs';
import { sanitizeXyzSaved, type XyzSaved, type XyzSavedEpisode, type XyzSavedPodcast } from './xyz';
import { sanitizeXyzFollows, type XyzFollow, type XyzFollowFeed, type XyzFollowState } from './xyz-follow';

export type FavoritesPlatform = 'xhs' | 'xyz' | 'suno' | 'qqMusic';

export const FAVORITES_PLATFORM_LABELS: Record<FavoritesPlatform, string> = { xhs: '小红书', xyz: '小宇宙', suno: 'Suno', qqMusic: 'QQ 音乐' };

/** 侧边栏里那一页的标签名（"到「…」页导入"用）：QQ 音乐那一页叫「QQ」，别的和平台名一样 */
export const FAVORITES_PLATFORM_TABS: Record<FavoritesPlatform, string> = { xhs: '小红书', xyz: '小宇宙', suno: 'Suno', qqMusic: 'QQ' };

/** 文件里的各块数据：键名与存储里的一样 */
export interface FavoritesStates {
  xhs: XhsState;
  xyzSaved: XyzSaved;
  xyzFollows: XyzFollowState;
  suno: SunoState;
  qqMusic: QqMusicState;
}

export type FavoritesKey = keyof FavoritesStates;
export type FavoritesPayload = Partial<FavoritesStates>;

/** 每一页导出 / 导入哪几块 */
export const PLATFORM_KEYS: Record<FavoritesPlatform, readonly FavoritesKey[]> = {
  xhs: ['xhs'],
  xyz: ['xyzSaved', 'xyzFollows'],
  suno: ['suno'],
  qqMusic: ['qqMusic'],
};

/** 导出的文件 */
export interface FavoritesFile {
  app: 'TubeMuse';
  kind: 'favorites';
  platform: FavoritesPlatform;
  formatVersion: number;
  exportedAt: string;
  /** 给打开文件的人看的：里面有什么、怎么用 */
  note: string;
  /** 给人看的条数（导入时不用） */
  summary: string;
  data: FavoritesPayload;
}

// ── 条数 ──

interface PartSpec {
  label: string;
  unit: string;
}

const PARTS = {
  notes: { label: '笔记', unit: '条' },
  users: { label: '博主', unit: '位' },
  episodes: { label: '收藏的单集', unit: '集' },
  podcasts: { label: '收藏的节目', unit: '个' },
  follows: { label: '关注的节目', unit: '个' },
  songs: { label: '歌', unit: '首' },
  qqSongs: { label: '单曲', unit: '首' },
} as const satisfies Record<string, PartSpec>;

/** 各块数据里有几条（按界面上的说法分开数） */
export function favoritesCounts(platform: FavoritesPlatform, data: FavoritesPayload): { label: string; unit: string; count: number }[] {
  const n = (x: object | undefined) => (x ? Object.keys(x).length : 0);
  switch (platform) {
    case 'xhs':
      return [
        { ...PARTS.notes, count: n(data.xhs?.notes) },
        { ...PARTS.users, count: n(data.xhs?.users) },
      ];
    case 'xyz':
      return [
        { ...PARTS.episodes, count: n(data.xyzSaved?.episodes) },
        { ...PARTS.podcasts, count: n(data.xyzSaved?.podcasts) },
        { ...PARTS.follows, count: data.xyzFollows?.podcasts.length ?? 0 },
      ];
    case 'suno':
      return [{ ...PARTS.songs, count: n(data.suno?.songs) }];
    case 'qqMusic':
      return [{ ...PARTS.qqSongs, count: n(data.qqMusic?.songs) }];
  }
}

/** "笔记 4 条、博主 3 位" */
export function favoritesCountText(platform: FavoritesPlatform, data: FavoritesPayload): string {
  return favoritesCounts(platform, data)
    .map((c) => `${c.label} ${c.count} ${c.unit}`)
    .join('、');
}

/** 一共几条（"导出"按钮上的数字；小宇宙算上关注的节目） */
export function favoritesTotal(platform: FavoritesPlatform, data: FavoritesPayload): number {
  return favoritesCounts(platform, data).reduce((s, c) => s + c.count, 0);
}

// ── 导出 ──

const FILE_SLUG: Record<FavoritesPlatform, string> = { xhs: 'xiaohongshu', xyz: 'xiaoyuzhou', suno: 'suno', qqMusic: 'qqmusic' };

const NOTES: Record<FavoritesPlatform, string> = {
  xhs: '收藏的笔记与博主：标题、链接、作者、发布时间、标签、收藏时间，以及博主卡片下记下的最新笔记。',
  xyz: '「收藏」里的单集与节目（标签、收藏时间），以及「关注的节目」名单（你起的名称、各节目最近读到的几集）。',
  suno: '收藏的歌：歌曲 ID、标题、作者、时长、封面地址、标签、收藏时间；没有音频。',
  qqMusic: '收藏的单曲：歌曲 ID、歌名、歌手、专辑、标签、收藏时间；没有音频。',
};

/** 这一页的收藏文件；day 是本地日期（YYYY-MM-DD），起文件名用 */
export function buildFavoritesFile(platform: FavoritesPlatform, states: FavoritesPayload, now: number, day: string): { file: FavoritesFile; filename: string } {
  const data: FavoritesPayload = {};
  for (const key of PLATFORM_KEYS[platform]) {
    const v = states[key];
    if (v === undefined) continue;
    // "关注的节目"读失败的记录只是这台机器上一时的情况，不带走
    if (key === 'xyzFollows') data.xyzFollows = { ...(v as XyzFollowState), failures: {} };
    else (data as Record<string, unknown>)[key] = v;
  }
  const label = FAVORITES_PLATFORM_LABELS[platform];
  const tab = FAVORITES_PLATFORM_TABS[platform];
  const file: FavoritesFile = {
    app: 'TubeMuse',
    kind: 'favorites',
    platform,
    formatVersion: FAVORITES.formatVersion,
    exportedAt: new Date(now).toISOString(),
    note: `TubeMuse 的${label}收藏：${NOTES[platform]}在另一个浏览器的 TubeMuse 侧边栏「${tab}」页点"导入收藏"选这个文件，和那边已有的收藏合并去重（同一条只留一条，标签合在一起、收藏时间取最早的，什么都不删）。`,
    summary: favoritesCountText(platform, data),
    data,
  };
  return { file, filename: `tubemuse-${FILE_SLUG[platform]}-favorites-${day}.json` };
}

// ── 读文件 ──

export interface ParsedFavorites {
  platform: FavoritesPlatform;
  /** favorites = 这一页导出的收藏文件；full = 设置页"导出全部数据"的文件 */
  source: 'favorites' | 'full';
  exportedAt?: number;
  payload: FavoritesPayload;
  /** 文件里读不出来（数据不完整或坏了）、跳过的条数 */
  invalid: number;
}

const entries = (x: unknown): number => (Array.isArray(x) ? x.length : x && typeof x === 'object' ? Object.keys(x).length : 0);
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

/** 一块数据：逐条校验；结构不对的整块不要（返回 undefined） */
function readKey(key: FavoritesKey, raw: unknown, now: number): { state: FavoritesStates[FavoritesKey]; invalid: number } | undefined {
  if (!isObj(raw)) return undefined;
  switch (key) {
    case 'xhs': {
      if (!isObj(raw.notes) && !isObj(raw.users)) return undefined;
      const state = sanitizeXhsState(raw, now);
      return { state, invalid: entries(raw.notes) + entries(raw.users) - entries(state.notes) - entries(state.users) };
    }
    case 'xyzSaved': {
      if (!isObj(raw.episodes) && !isObj(raw.podcasts)) return undefined;
      const state = sanitizeXyzSaved(raw, now);
      return { state, invalid: entries(raw.episodes) + entries(raw.podcasts) - entries(state.episodes) - entries(state.podcasts) };
    }
    case 'xyzFollows': {
      // 没有名单（或名单不是列表）的不算：不然会被当成"空名单"
      if (!Array.isArray(raw.podcasts)) return undefined;
      const state = sanitizeXyzFollows(raw);
      return { state, invalid: Math.max(0, raw.podcasts.length - state.podcasts.length) };
    }
    case 'suno': {
      if (!isObj(raw.songs)) return undefined;
      const state = sanitizeSunoState(raw);
      return { state, invalid: entries(raw.songs) - entries(state.songs) };
    }
    case 'qqMusic': {
      if (!isObj(raw.songs)) return undefined;
      const state = sanitizeQqMusicState(raw);
      return { state, invalid: entries(raw.songs) - entries(state.songs) };
    }
  }
}

/** 读你选的文件（不可信输入）：认不出来时给一句人话原因 */
export function parseFavoritesFile(text: string, platform: FavoritesPlatform, now: number): ParsedFavorites | { problem: string } {
  const label = FAVORITES_PLATFORM_LABELS[platform];
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    return { problem: '这个文件不是 TubeMuse 导出的收藏文件（读不出 JSON）' };
  }
  if (!isObj(raw) || raw.app !== 'TubeMuse') return { problem: '这个文件不是 TubeMuse 导出的文件' };
  if (typeof raw.formatVersion === 'number' && raw.formatVersion > FAVORITES.formatVersion) {
    return { problem: `这个文件来自更新版本的 TubeMuse（文件格式第 ${raw.formatVersion} 版，这里只认到第 ${FAVORITES.formatVersion} 版）：先把这个浏览器里的 TubeMuse 更新到最新，再导入` };
  }
  if (raw.formatVersion !== 1 || !isObj(raw.data)) return { problem: '这个文件的格式认不出来（不是 TubeMuse 导出的收藏文件，或者文件坏了）' };
  let source: ParsedFavorites['source'];
  if (raw.kind === 'favorites') {
    const other = (Object.keys(FAVORITES_PLATFORM_LABELS) as FavoritesPlatform[]).find((p) => p === raw.platform && p !== platform);
    if (other) return { problem: `这是${FAVORITES_PLATFORM_LABELS[other]}的收藏文件：请到侧边栏「${FAVORITES_PLATFORM_TABS[other]}」页导入` };
    if (raw.platform !== platform) return { problem: '这个文件的格式认不出来（不是 TubeMuse 导出的收藏文件，或者文件坏了）' };
    source = 'favorites';
  } else if (raw.kind === undefined) {
    source = 'full';
  } else {
    return { problem: '这个文件的格式认不出来（不是 TubeMuse 导出的收藏文件，或者文件坏了）' };
  }
  const payload: FavoritesPayload = {};
  let invalid = 0;
  let found = false;
  for (const key of PLATFORM_KEYS[platform]) {
    const r = readKey(key, raw.data[key], now);
    if (!r) continue;
    found = true;
    (payload as Record<string, unknown>)[key] = r.state;
    invalid += Math.max(0, r.invalid);
  }
  if (!found) return { problem: source === 'full' ? `这个"导出全部数据"的文件里没有${label}的收藏` : `这个文件里没有${label}的收藏（文件可能坏了）` };
  const exportedAt = typeof raw.exportedAt === 'string' ? Date.parse(raw.exportedAt) : NaN;
  return { platform, source, ...(Number.isFinite(exportedAt) ? { exportedAt } : {}), payload, invalid };
}

// ── 合并 ──

/** 一类收藏合并的结果 */
export interface PartReport {
  label: string;
  unit: string;
  /** 文件里（校验过的）有几条 */
  incoming: number;
  /** 本机没有、新加进来的 */
  added: number;
  /** 本机已有的（按 ID 去重，只留一条） */
  existing: number;
  /** 本机已有的里面，补上了标签或信息的 */
  updated: number;
  /** 到了收藏上限、没导入的 */
  skipped: number;
}

export interface KeyMerge<S> {
  state: S;
  parts: PartReport[];
  /** 合并后标签超过上限、多出的没加上的条数 */
  tagsTrimmed: number;
  /** 本机的"关注的节目"还是预置名单，换成了文件里的名单；dropped = 预置里不在文件名单中、去掉了的个数 */
  presetReplaced?: { dropped: number };
}

const empty = (v: unknown): boolean => v === undefined || v === null || v === '';

/** 本机的为准，本机缺的（没有或空字符串）用文件里的补上；skip 里的字段另行处理 */
export function fillMissing<T extends object>(local: T, incoming: T, skip: readonly string[]): T {
  const out = { ...local } as Record<string, unknown>;
  for (const [k, v] of Object.entries(incoming)) {
    if (skip.includes(k) || empty(v) || !empty(out[k])) continue;
    out[k] = v;
  }
  return out as T;
}

interface Collected {
  savedAt: number;
  tags: string[];
}

/** 同一条收藏两边都有：标签并在一起、收藏时间取最早，其余按 combine */
function combineCollected<T extends Collected>(local: T, incoming: T, maxTags: number, combine: (local: T, incoming: T) => T): { item: T; trimmed: boolean } {
  const all = mergeTags(local.tags, incoming.tags);
  const tags = all.length > maxTags ? all.slice(0, maxTags) : all;
  const base = combine(local, incoming);
  return { item: { ...base, tags, savedAt: Math.min(local.savedAt, incoming.savedAt) }, trimmed: all.length > tags.length };
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** 一类收藏（按 ID 的记录）合并：本机的都留着；文件里新的加进来（到上限为止，最近收藏的优先） */
function mergeCollection<T extends Collected>(
  local: Record<string, T>,
  incoming: Record<string, T>,
  spec: PartSpec,
  opts: { cap: number; maxTags: number; combine: (local: T, incoming: T) => T },
): { items: Record<string, T>; part: PartReport; tagsTrimmed: number } {
  const items: Record<string, T> = { ...local };
  const part: PartReport = { ...spec, incoming: Object.keys(incoming).length, added: 0, existing: 0, updated: 0, skipped: 0 };
  let tagsTrimmed = 0;
  let count = Object.keys(local).length;
  const fresh: [string, T][] = [];
  for (const [id, item] of Object.entries(incoming)) {
    const mine = local[id];
    if (!mine) {
      fresh.push([id, item]);
      continue;
    }
    part.existing++;
    const r = combineCollected(mine, item, opts.maxTags, opts.combine);
    if (r.trimmed) tagsTrimmed++;
    if (!same(r.item, mine)) part.updated++;
    items[id] = r.item;
  }
  for (const [id, item] of fresh.sort((a, b) => b[1].savedAt - a[1].savedAt)) {
    if (count >= opts.cap) {
      part.skipped++;
      continue;
    }
    items[id] = item;
    count++;
    part.added++;
  }
  return { items, part, tagsTrimmed };
}

const hasXsec = (url: string): boolean => /[?&]xsec_token=/.test(url);

export function combineXhsNote(local: XhsSavedNote, incoming: XhsSavedNote): XhsSavedNote {
  const out = fillMissing(local, incoming, ['publishedAt', 'timeSource', 'url']);
  // 发布时间只升级：本机没有、或只有由笔记 ID 推算的（≈），文件里有页面数据里的
  const upgrade = incoming.publishedAt !== undefined && incoming.timeSource !== undefined && (local.publishedAt === undefined || (local.timeSource !== 'page' && incoming.timeSource === 'page'));
  if (upgrade) Object.assign(out, { publishedAt: incoming.publishedAt, timeSource: incoming.timeSource });
  if (!hasXsec(local.url) && hasXsec(incoming.url)) out.url = incoming.url;
  return out;
}

function combineXhsUser(local: XhsSavedUser, incoming: XhsSavedUser): XhsSavedUser {
  const out = fillMissing(local, incoming, ['latest']);
  // 博主卡片下的最新笔记：取记下得晚的那一份（都是打开 TA 主页时整份记下的，不拼）
  if (incoming.latest && (!local.latest || incoming.latest.at > local.latest.at)) out.latest = incoming.latest;
  return out;
}

export function mergeXhsFavorites(local: XhsState, incoming: XhsState): KeyMerge<XhsState> {
  const notes = mergeCollection(local.notes, incoming.notes, PARTS.notes, { cap: XHS.maxItems, maxTags: XHS.maxTagsPerItem, combine: combineXhsNote });
  const users = mergeCollection(local.users, incoming.users, PARTS.users, { cap: XHS.maxItems, maxTags: XHS.maxTagsPerItem, combine: combineXhsUser });
  return { state: { notes: notes.items, users: users.items }, parts: [notes.part, users.part], tagsTrimmed: notes.tagsTrimmed + users.tagsTrimmed };
}

export function mergeXyzSavedFavorites(local: XyzSaved, incoming: XyzSaved): KeyMerge<XyzSaved> {
  const fill = <T extends object>(a: T, b: T) => fillMissing(a, b, []);
  const eps = mergeCollection<XyzSavedEpisode>(local.episodes, incoming.episodes, PARTS.episodes, { cap: XYZ.maxSaved, maxTags: XYZ.maxTags, combine: fill });
  const pods = mergeCollection<XyzSavedPodcast>(local.podcasts, incoming.podcasts, PARTS.podcasts, { cap: XYZ.maxSaved, maxTags: XYZ.maxTags, combine: fill });
  return { state: { episodes: eps.items, podcasts: pods.items }, parts: [eps.part, pods.part], tagsTrimmed: eps.tagsTrimmed + pods.tagsTrimmed };
}

export function mergeSunoFavorites(local: SunoState, incoming: SunoState): KeyMerge<SunoState> {
  const songs = mergeCollection<SunoSavedSong>(local.songs, incoming.songs, PARTS.songs, { cap: SUNO.maxItems, maxTags: TAGS.maxPerItem, combine: (a, b) => fillMissing(a, b, []) });
  return { state: { songs: songs.items }, parts: [songs.part], tagsTrimmed: songs.tagsTrimmed };
}

/** 同一首两边都有：本机的为准、缺的补上；歌手名单是列表，本机的是空的（收藏时歌名还没读到）才用文件里的 */
export function combineQqSong(local: QqSavedSong, incoming: QqSavedSong): QqSavedSong {
  const out = fillMissing(local, incoming, ['singers']);
  if (!local.singers.length && incoming.singers.length) out.singers = incoming.singers;
  return out;
}

export function mergeQqMusicFavorites(local: QqMusicState, incoming: QqMusicState): KeyMerge<QqMusicState> {
  const songs = mergeCollection<QqSavedSong>(local.songs, incoming.songs, PARTS.qqSongs, { cap: QQ_MUSIC.maxItems, maxTags: TAGS.maxPerItem, combine: combineQqSong });
  return { state: { songs: songs.items }, parts: [songs.part], tagsTrimmed: songs.tagsTrimmed };
}

/** 这个浏览器里的"关注的节目"还是没动过的预置名单（节目、顺序、名称都和预置的一样，也没有自己加过的） */
export function isPresetFollows(state: XyzFollowState): boolean {
  const d = XYZ_FOLLOW.defaults;
  return state.podcasts.length === d.length && state.podcasts.every((p, i) => p.pid === d[i]?.pid && p.name === d[i]?.name && p.addedAt === 0);
}

/** 加进名单的时间：取最早的；0 表示预置的（没有加入时间） */
function earliestAdded(a: number, b: number): number {
  if (!a) return b;
  if (!b) return a;
  return Math.min(a, b);
}

export function mergeXyzFollowFavorites(local: XyzFollowState, incoming: XyzFollowState): KeyMerge<XyzFollowState> {
  const part: PartReport = { ...PARTS.follows, incoming: incoming.podcasts.length, added: 0, existing: 0, updated: 0, skipped: 0 };
  // 文件里的名单是空的时不换（把预置的全清掉多半不是你想要的；名单里的节目可以随时自己移除）
  const preset = isPresetFollows(local) && incoming.podcasts.length > 0;
  const mine = new Map(local.podcasts.map((p) => [p.pid, p]));
  const theirs = new Map(incoming.podcasts.map((p) => [p.pid, p]));
  const podcasts: XyzFollow[] = [];
  const combine = (a: XyzFollow, b: XyzFollow): XyzFollow => ({ ...a, name: a.name || b.name, addedAt: earliestAdded(a.addedAt, b.addedAt) });
  if (!preset) {
    for (const p of local.podcasts) {
      const other = theirs.get(p.pid);
      if (!other) {
        podcasts.push(p);
        continue;
      }
      part.existing++;
      const next = combine(p, other);
      if (!same(next, p)) part.updated++;
      podcasts.push(next);
    }
  }
  for (const p of incoming.podcasts) {
    const m = mine.get(p.pid);
    if (preset && m) {
      // 预置名单换成文件里的：两边都有的节目算"本机已有"，名称以文件里的为准（那是你在旧浏览器里用的）
      part.existing++;
      const next = { ...p, name: p.name || m.name };
      if (!same(next, m)) part.updated++;
      podcasts.push(next);
      continue;
    }
    if (m) continue;
    if (podcasts.length >= XYZ_FOLLOW.maxPodcasts) {
      part.skipped++;
      continue;
    }
    podcasts.push(p);
    part.added++;
  }
  // 各节目最近读到的几集：取读得晚的那一份；本机记着的失败比用上的这份新才留着
  const feeds: Record<string, XyzFollowFeed> = {};
  const failures: XyzFollowState['failures'] = {};
  for (const { pid } of podcasts) {
    const a = local.feeds[pid];
    const b = incoming.feeds[pid];
    const feed = a && b ? (b.fetchedAt > a.fetchedAt ? b : a) : (a ?? b);
    if (feed) feeds[pid] = feed;
    const failure = local.failures[pid];
    if (failure && (!feed || failure.at > feed.fetchedAt)) failures[pid] = failure;
  }
  const state: XyzFollowState = { podcasts, feeds, failures };
  if (!preset) return { state, parts: [part], tagsTrimmed: 0 };
  const dropped = local.podcasts.filter((p) => !theirs.has(p.pid)).length;
  return { state, parts: [part], tagsTrimmed: 0, presetReplaced: { dropped } };
}

const MERGERS: { [K in FavoritesKey]: (local: FavoritesStates[K], incoming: FavoritesStates[K]) => KeyMerge<FavoritesStates[K]> } = {
  xhs: mergeXhsFavorites,
  xyzSaved: mergeXyzSavedFavorites,
  xyzFollows: mergeXyzFollowFavorites,
  suno: mergeSunoFavorites,
  qqMusic: mergeQqMusicFavorites,
};

/** 一块数据和本机的合并 */
export function mergeFavoritesKey<K extends FavoritesKey>(key: K, local: FavoritesStates[K], incoming: FavoritesStates[K]): KeyMerge<FavoritesStates[K]> {
  return MERGERS[key](local, incoming);
}

// ── 告诉你会怎样 / 做了什么 ──

/** 这一次导入的整体结果 */
export interface FavoritesImportReport {
  parts: PartReport[];
  invalid: number;
  tagsTrimmed: number;
  presetReplaced?: { dropped: number };
}

export function combineReports(merges: readonly KeyMerge<unknown>[], invalid: number): FavoritesImportReport {
  const preset = merges.find((m) => m.presetReplaced)?.presetReplaced;
  return {
    parts: merges.flatMap((m) => m.parts),
    invalid,
    tagsTrimmed: merges.reduce((s, m) => s + m.tagsTrimmed, 0),
    ...(preset ? { presetReplaced: preset } : {}),
  };
}

/** 选了文件、还没导入时的那句："文件导出于 …，里面有 …" */
export function describeFile(parsed: ParsedFavorites, timeZone: string): string {
  const when = parsed.exportedAt !== undefined ? `导出于 ${formatDateTime(parsed.exportedAt, timeZone)}` : '没写导出时间';
  const kind = parsed.source === 'full' ? '"导出全部数据"的文件，只取其中的这一部分' : `${FAVORITES_PLATFORM_LABELS[parsed.platform]}收藏文件`;
  return `这是${kind}，${when}，里面有 ${favoritesCountText(parsed.platform, parsed.payload)}。`;
}

/**
 * 合并的结果写成几句人话。preview：还没导入，说"会怎样"；否则说"做了什么"。
 * 什么都不会变时也照实说。
 */
export function describeReport(report: FavoritesImportReport, preview: boolean): string[] {
  const lines: string[] = [];
  for (const p of report.parts) {
    if (!p.incoming) continue;
    const bits: string[] = [];
    if (p.added) bits.push(`${preview ? '新增' : '新增了'} ${p.added} ${p.unit}`);
    if (p.existing) {
      const upd = p.updated ? `，其中 ${p.updated} ${p.unit}${preview ? '会补上' : '补上了'}标签或信息` : '，没有要补的';
      bits.push(`${p.existing} ${p.unit}本机已有、${preview ? '合并成一条' : '已合并'}${upd}`);
    }
    if (p.skipped) bits.push(`${p.skipped} ${p.unit}超出收藏上限${preview ? '、不会导入' : '、没有导入'}`);
    lines.push(`${p.label}：${bits.join('；')}`);
  }
  if (!lines.length) lines.push('文件里没有收藏，导入不会改变什么。');
  if (report.presetReplaced) {
    const dropped = report.presetReplaced.dropped ? `；预置的节目里有 ${report.presetReplaced.dropped} 个不在文件的名单中，${preview ? '会去掉' : '已去掉'}` : '';
    lines.push(`这个浏览器里的「关注的节目」还是没改过的预置名单：${preview ? '会换成' : '已换成'}文件里的名单${dropped}。`);
  }
  if (report.tagsTrimmed) lines.push(`${report.tagsTrimmed} 条合并后标签超过上限（每条最多 ${TAGS.maxPerItem} 个），多出的标签${preview ? '不会' : '没有'}加上。`);
  if (report.invalid) lines.push(`文件里有 ${report.invalid} 条数据不完整或已损坏，读不出来，${preview ? '会跳过' : '跳过了'}。`);
  return lines;
}
