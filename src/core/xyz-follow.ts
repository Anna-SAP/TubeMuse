// 小宇宙"关注的节目"（2026-11-30 新增，见 DECISIONS §94）的纯逻辑：认节目页链接、从公开节目页里取出最新的几集、名单的增删、
// 哪些该读哪些不用读。节目页是小宇宙的服务器回的 HTML：当不可信输入处理——只取 ID、标题和发布时间，逐项校验、限长，不渲染其中的任何 HTML。

import { XYZ, XYZ_FOLLOW } from '../config/defaults';
import { cleanText } from './collection';
import { isXyzId, xyzPath } from './xyz';

/** 名单里的一个节目：节目 ID + 你给它起的显示名（没起就用节目本名） */
export interface XyzFollow {
  pid: string;
  name: string;
  addedAt: number;
}

export interface XyzFollowEpisode {
  /** 单集 ID；页面数据读不出来、退到页面的结构化摘要（JSON-LD）时没有 */
  eid?: string;
  title: string;
  /** 发布时间（毫秒） */
  pubAt: number;
}

/** 某个节目最近一次读到的结果 */
export interface XyzFollowFeed {
  fetchedAt: number;
  /** 节目本名 */
  title: string;
  /** 最新的几集，新的在前 */
  episodes: XyzFollowEpisode[];
}

/** 某个节目最近一次读失败（读成功后删掉） */
export interface XyzFollowFailure {
  at: number;
  message: string;
  hint?: string;
}

export interface XyzFollowState {
  podcasts: XyzFollow[];
  feeds: Record<string, XyzFollowFeed>;
  failures: Record<string, XyzFollowFailure>;
}

export const defaultXyzFollows = (): XyzFollowState => ({
  podcasts: XYZ_FOLLOW.defaults.map((d) => ({ ...d, addedAt: 0 })),
  feeds: {},
  failures: {},
});

const finiteTime = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);

function sanitizeEpisode(raw: unknown): XyzFollowEpisode | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const pubAt = finiteTime(r.pubAt);
  const title = cleanText(r.title, XYZ.titleMaxChars);
  if (pubAt === undefined || !title) return undefined;
  return { ...(isXyzId(r.eid) ? { eid: r.eid } : {}), title, pubAt };
}

/** 读本机存的名单：坏掉的条目丢掉，不认识的字段不留（导入的文件、旧版本存的都过这一遍） */
export function sanitizeXyzFollows(raw: unknown): XyzFollowState {
  if (!raw || typeof raw !== 'object') return defaultXyzFollows();
  const r = raw as Record<string, unknown>;
  const podcasts: XyzFollow[] = [];
  const seen = new Set<string>();
  for (const x of Array.isArray(r.podcasts) ? r.podcasts : []) {
    if (!x || typeof x !== 'object') continue;
    const p = x as Record<string, unknown>;
    if (!isXyzId(p.pid) || seen.has(p.pid) || podcasts.length >= XYZ_FOLLOW.maxPodcasts) continue;
    seen.add(p.pid);
    podcasts.push({ pid: p.pid, name: cleanText(p.name, XYZ_FOLLOW.nameMaxChars), addedAt: finiteTime(p.addedAt) ?? 0 });
  }
  const feeds: Record<string, XyzFollowFeed> = {};
  const failures: Record<string, XyzFollowFailure> = {};
  for (const [pid, v] of Object.entries(r.feeds && typeof r.feeds === 'object' ? (r.feeds as Record<string, unknown>) : {})) {
    if (!seen.has(pid) || !v || typeof v !== 'object') continue;
    const f = v as Record<string, unknown>;
    const fetchedAt = finiteTime(f.fetchedAt);
    if (fetchedAt === undefined) continue;
    const episodes = (Array.isArray(f.episodes) ? f.episodes : []).map(sanitizeEpisode).filter((e): e is XyzFollowEpisode => !!e);
    feeds[pid] = { fetchedAt, title: cleanText(f.title, XYZ.nameMaxChars), episodes: episodes.slice(0, XYZ_FOLLOW.episodesShown) };
  }
  for (const [pid, v] of Object.entries(r.failures && typeof r.failures === 'object' ? (r.failures as Record<string, unknown>) : {})) {
    if (!seen.has(pid) || !v || typeof v !== 'object') continue;
    const f = v as Record<string, unknown>;
    const at = finiteTime(f.at);
    const message = cleanText(f.message, 300);
    if (at === undefined || !message) continue;
    const hint = cleanText(f.hint, 300);
    failures[pid] = { at, message, ...(hint ? { hint } : {}) };
  }
  return { podcasts, feeds, failures };
}

// ── 链接 ──

/**
 * 从你粘贴的内容里认出节目 ID：节目页链接（www.xiaoyuzhoufm.com/podcast/<ID>，带不带 https:// 都行）或 24 位的节目 ID。
 * 链接里的参数一概不要——分享出来的链接带 ?s=…，解开是分享者的小宇宙用户 ID。
 */
export function parsePodcastInput(input: string): { pid: string } | { problem: string } {
  const text = input.trim();
  if (!text) return { problem: '还没有填节目页链接' };
  if (isXyzId(text)) return { pid: text };
  const path = xyzPath(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  if (path === undefined) return { problem: '这不是小宇宙网页版（www.xiaoyuzhoufm.com）的链接' };
  const m = /^\/podcast\/([0-9a-f]{24})\/?$/.exec(path);
  if (m) return { pid: m[1]! };
  if (/^\/episode\//.test(path)) return { problem: '这是单集的链接：要的是节目页的链接（在单集页上点节目名进去，网址形如 …/podcast/…）' };
  return { problem: '没认出节目 ID：节目页的链接形如 https://www.xiaoyuzhoufm.com/podcast/5e285480418a84a046275bf2' };
}

/** 名单上显示的名称：你起的名字，没起就用节目本名，都没有就写"未命名的节目" */
export function followLabel(p: XyzFollow, feed: XyzFollowFeed | undefined): string {
  return p.name || feed?.title || '未命名的节目';
}

// ── 名单的增删 ──

export function addFollow(state: XyzFollowState, pid: string, name: string, now: number): { state: XyzFollowState; problem?: string } {
  if (state.podcasts.some((p) => p.pid === pid)) return { state, problem: '这个节目已经在名单里了' };
  if (state.podcasts.length >= XYZ_FOLLOW.maxPodcasts) return { state, problem: `最多关注 ${XYZ_FOLLOW.maxPodcasts} 个节目：先移除不再看的` };
  return { state: { ...state, podcasts: [...state.podcasts, { pid, name: cleanText(name, XYZ_FOLLOW.nameMaxChars), addedAt: now }] } };
}

/** 移出名单，连同它读到的内容和失败记录 */
export function removeFollow(state: XyzFollowState, pid: string): XyzFollowState {
  const { [pid]: _feed, ...feeds } = state.feeds;
  const { [pid]: _failure, ...failures } = state.failures;
  return { podcasts: state.podcasts.filter((p) => p.pid !== pid), feeds, failures };
}

export function withFeed(state: XyzFollowState, pid: string, feed: XyzFollowFeed): XyzFollowState {
  if (!state.podcasts.some((p) => p.pid === pid)) return state;
  const { [pid]: _failure, ...failures } = state.failures;
  return { ...state, feeds: { ...state.feeds, [pid]: feed }, failures };
}

export function withFailure(state: XyzFollowState, pid: string, failure: XyzFollowFailure): XyzFollowState {
  if (!state.podcasts.some((p) => p.pid === pid)) return state;
  return { ...state, failures: { ...state.failures, [pid]: failure } };
}

// ── 该不该读 ──

/**
 * 自动更新（打开「小宇宙」页）时这个节目要不要读：读到的还新鲜就不读；刚失败过的过一会儿再读（免得每次打开都撞一次）。
 * 手动"刷新"不看这个，全部重读。
 */
export function followDue(state: XyzFollowState, pid: string, now: number): boolean {
  const feed = state.feeds[pid];
  const failure = state.failures[pid];
  if (failure && now - failure.at < XYZ_FOLLOW.retryMinutes * 60_000 && failure.at <= now) return false;
  if (feed && now - feed.fetchedAt < XYZ_FOLLOW.cacheMinutes * 60_000 && feed.fetchedAt <= now && !failure) return false;
  return true;
}

/** 名单里最近一次读成功是什么时候（界面上的"更新于…"）；一个都没读到时 undefined */
export function latestFetchedAt(state: XyzFollowState): number | undefined {
  const times = state.podcasts.map((p) => state.feeds[p.pid]?.fetchedAt).filter((t): t is number => t !== undefined);
  return times.length ? Math.max(...times) : undefined;
}

// ── 解析节目页 ──

/** 节目页读不懂（不是网络问题）：改版了、回的不是节目页、不是这个节目 */
export class XyzFollowPageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'XyzFollowPageError';
  }
}

function scriptBodies(html: string, attr: RegExp): string[] {
  const out: string[] = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) if (attr.test(m[1] ?? '')) out.push(m[2] ?? '');
  return out;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);

function pubTime(v: unknown): number | undefined {
  if (typeof v !== 'string' || v.length > 40) return undefined;
  const t = Date.parse(v);
  return Number.isFinite(t) && t > 0 ? t : undefined;
}

/** 新的在前、同一集只留一条、只要前 limit 集 */
function newest(episodes: XyzFollowEpisode[], limit: number): XyzFollowEpisode[] {
  const seen = new Set<string>();
  const out: XyzFollowEpisode[] = [];
  for (const e of [...episodes].sort((a, b) => b.pubAt - a.pubAt)) {
    const key = e.eid ?? `${e.pubAt}|${e.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
    if (out.length >= limit) break;
  }
  return out;
}

/** 页面自带的数据（Next.js 的 __NEXT_DATA__）：props.pageProps.podcast = { pid, title, episodes: [{ eid, title, pubDate }] } */
function fromNextData(html: string, pid: string): { title: string; episodes: XyzFollowEpisode[] } | 'other-podcast' | undefined {
  for (const body of scriptBodies(html, /\bid\s*=\s*["']__NEXT_DATA__["']/i)) {
    const podcast = obj(obj(obj(obj(parseJson(body))?.props)?.pageProps)?.podcast);
    if (!podcast || !Array.isArray(podcast.episodes)) continue;
    if (podcast.pid !== pid) return 'other-podcast';
    const episodes: XyzFollowEpisode[] = [];
    for (const raw of podcast.episodes) {
      const e = obj(raw);
      const pubAt = pubTime(e?.pubDate);
      const title = cleanText(e?.title, XYZ.titleMaxChars);
      if (!e || !isXyzId(e.eid) || pubAt === undefined || !title) continue;
      episodes.push({ eid: e.eid, title, pubAt });
    }
    return { title: cleanText(podcast.title, XYZ.nameMaxChars), episodes };
  }
  return undefined;
}

/** 退路：页面给搜索引擎看的结构化摘要（JSON-LD）：{ name, workExample: [{ name, datePublished }] }——有标题和日期，没有单集 ID */
function fromJsonLd(html: string): { title: string; episodes: XyzFollowEpisode[] } | undefined {
  for (const body of scriptBodies(html, /\btype\s*=\s*["']application\/ld\+json["']/i)) {
    const data = obj(parseJson(body));
    if (!data || !Array.isArray(data.workExample)) continue;
    const episodes: XyzFollowEpisode[] = [];
    for (const raw of data.workExample) {
      const e = obj(raw);
      const pubAt = pubTime(e?.datePublished);
      const title = cleanText(e?.name, XYZ.titleMaxChars);
      if (pubAt === undefined || !title) continue;
      episodes.push({ title, pubAt });
    }
    return { title: cleanText(data.name, XYZ.nameMaxChars), episodes };
  }
  return undefined;
}

/**
 * 从节目页的 HTML 里取出节目本名和最新的几集。先读页面自带的数据；读不出来（小宇宙改版）再退到结构化摘要（没有单集 ID，
 * 界面上这几集就只能链到节目页）；都没有就照实报错，不猜。
 */
export function parsePodcastPage(html: string, pid: string, now: number, limit: number = XYZ_FOLLOW.episodesShown): XyzFollowFeed {
  if (html.length > XYZ_FOLLOW.maxPageChars) throw new XyzFollowPageError('小宇宙回的节目页大得不正常，没有解析');
  const next = fromNextData(html, pid);
  if (next === 'other-podcast') throw new XyzFollowPageError('小宇宙回的不是这个节目的页面');
  const found = next ?? fromJsonLd(html);
  if (!found) throw new XyzFollowPageError('在小宇宙的节目页里没找到单集列表（页面结构可能变了，或回的是验证页）');
  return { fetchedAt: now, title: found.title, episodes: newest(found.episodes, limit) };
}
