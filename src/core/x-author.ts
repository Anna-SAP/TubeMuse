// X 作者背景（2026-12-22 新增，用户要求，见 DECISIONS §124）：X 帖子解读的第四项——这条帖子的作者是谁、什么来头、公开的口碑如何。
// 这里只有纯逻辑：校验页面交来的作者（显示名、@用户名）、从联网搜索的回答里取出结论和来源、"搜到的网页对不对得上这个 @用户名"的底线、
// 本机缓存（按 @用户名，7 天）、后台给页面脚本的回答。DOM 在 content/x-context.ts，调大模型在 services/x-author-service.ts。
//
// 两条底线写在代码里，不只靠提示词：
// 1. 来源只取服务方真的引用过的网页；大模型写了内容却没有引用任何网页的，不采用。
// 2. 这次搜到 / 引用的网页里，至少有一条对得上这个 @用户名（它在 X 上的主页，或写着这个用户名的网页）；
//    一条都对不上的，就算大模型说"查到了"也不采用——同名的别人的资料宁可不用。
// 不采用时一律写固定的那句"公开资料不足，无法确认其身份与口碑"。

import { X_CONTEXT } from '../config/defaults';
import { cleanStoryUrl, hostOf, type ResearchRaw } from './story';
import { clip, wellFormed } from './text';

export const X_AUTHOR_MSG = {
  /** 页面脚本 → 后台：你点了某一条的「解读」，查这条帖子作者的背景（只带显示名和 @用户名） */
  lookup: 'tubemuse:xcontext:author',
} as const;

/** 查不到可靠的公开资料时，第四项固定写这一句（用户定的原话） */
export const X_AUTHOR_INSUFFICIENT = '公开资料不足，无法确认其身份与口碑';

/** 第四项的标题 */
export const X_AUTHOR_LABEL = '作者背景';

const HANDLE = /^[A-Za-z0-9_]{1,15}$/;
const A = X_CONTEXT.author;

const oneLine = (v: unknown, max: number): string => (typeof v === 'string' ? clip(wellFormed(v).replace(/\s+/g, ' ').trim(), max) : '');

/** 要查的作者：只有这两样，别的（帖子、链接、互动数据）一概不带 */
export interface XAuthorQuery {
  /** 不带 @ */
  handle: string;
  /** 显示名（常常是昵称，可能为空） */
  name: string;
}

/** 校验页面交来的作者；没有像样的 @用户名 就查不了，返回 undefined */
export function sanitizeXAuthorQuery(raw: unknown): XAuthorQuery | undefined {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { handle?: unknown; name?: unknown };
  if (typeof r.handle !== 'string' || !HANDLE.test(r.handle)) return undefined;
  return { handle: r.handle, name: oneLine(r.name, X_CONTEXT.maxNameChars) };
}

/** 缓存用的键：用户名不分大小写 */
export function xAuthorKey(handle: string): string {
  return handle.toLowerCase();
}

export interface XAuthorSource {
  url: string;
  /** 网页标题；没有就是域名 */
  title: string;
  /** 域名（不带 www.） */
  site: string;
}

export type XAuthorStatus = 'found' | 'insufficient';

/**
 * 为什么是"资料不足"：model = 大模型自己说查不到 / 对不上；no-match = 大模型说查到了，但搜到的网页里没有一条对得上这个 @用户名；
 * no-sources = 大模型写了内容，但没有引用任何网页
 */
export type XAuthorWhy = 'model' | 'no-match' | 'no-sources';

export interface XAuthorFinding {
  status: XAuthorStatus;
  /** 查到时是那一段话；资料不足时是固定的那一句 */
  summary: string;
  why?: XAuthorWhy;
  /** 最多 maxSources 条；资料不足时是空的 */
  sources: XAuthorSource[];
}

// ── "对不对得上这个 @用户名" ──

const X_HOSTS = new Set(['x.com', 'twitter.com', 'mobile.x.com', 'mobile.twitter.com']);

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 一条搜索结果 / 引用（网址、标题、被引用的原文）对不对得上这个 @用户名。算对得上的只有三种：
 * 1. 网址就是这个账号在 X 上的页面（x.com / twitter.com 的 /<用户名> 或它下面的帖子）；
 * 2. 标题或被引用的原文里写着 @用户名；
 * 3. 用户名够长（bareHandleMinChars 个字符以上），并且作为完整的词出现在网址、标题或原文里（例如 github.com/<用户名>）。
 */
export function xHandleMatches(handle: string, item: { url?: string; title?: string; quote?: string }): boolean {
  if (!HANDLE.test(handle)) return false;
  const h = escapeRe(handle);
  const url = typeof item.url === 'string' ? item.url : '';
  try {
    const u = new URL(url);
    if (X_HOSTS.has(u.hostname.replace(/^www\./, '').toLowerCase()) && (u.pathname.split('/')[1] ?? '').toLowerCase() === handle.toLowerCase()) return true;
  } catch {
    // 不是网址：只看标题和原文
  }
  const text = `${item.title ?? ''}\n${item.quote ?? ''}`;
  if (new RegExp(`@${h}(?![A-Za-z0-9_])`, 'i').test(text)) return true;
  if (handle.length < A.bareHandleMinChars) return false;
  let decoded = url;
  try {
    decoded = decodeURIComponent(url);
  } catch {
    // 解不开就按原样看
  }
  return new RegExp(`(?<![A-Za-z0-9_])${h}(?![A-Za-z0-9_])`, 'i').test(`${decoded}\n${text}`);
}

/** 这次搜到的、引用的全部网页里，有没有至少一条对得上这个 @用户名 */
export function xHandleEvidence(handle: string, raw: ResearchRaw): boolean {
  return raw.segments.some((s) => s.cites.some((c) => xHandleMatches(handle, c))) || raw.results.some((r) => xHandleMatches(handle, r));
}

// ── 从联网搜索的回答里取结论 ──

const VERDICT = /结论\s*[:：]\s*(查到|资料不足)/g;

/** 回答的正文：压成一段，去掉 Markdown 记号、开头的"作者背景："、正文里的网址（来源另外列） */
function cleanSummary(text: string): string {
  const t = wellFormed(text)
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/^[\s#>*\-·•]+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^作者背景\s*[:：]\s*/, '');
  return clip(t, A.summaryMaxChars);
}

function sourceKey(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname.replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '')}${u.search}`.toLowerCase();
  } catch {
    return url;
  }
}

function toSource(url: string, title: string | undefined): XAuthorSource | undefined {
  const clean = cleanStoryUrl(url);
  const site = clean ? hostOf(clean) : '';
  if (!clean || !site) return undefined;
  return { url: clean, title: oneLine(title, A.titleMaxChars) || site, site };
}

/**
 * 联网搜索的回答 → 第四项。回答的格式（提示词里定的）：最后一处"结论：查到 / 资料不足"之后是正文。
 * 找不到这一行、或"查到"后面没有正文：格式不对，返回 undefined（当成一次失败，不存）。
 * "查到"还要过两条底线（见文件头）：过不了的降成"资料不足"，写固定的那一句，并记下原因。
 */
export function parseXAuthorResearch(raw: ResearchRaw, handle: string): XAuthorFinding | undefined {
  const insufficient = (why: XAuthorWhy): XAuthorFinding => ({ status: 'insufficient', summary: X_AUTHOR_INSUFFICIENT, why, sources: [] });
  const full = raw.segments.map((s) => s.text).join('');
  let at = -1;
  let end = -1;
  let verdict = '';
  // 取最后一处：搜索之间大模型可能先写几句打算，最后的回答才算数
  for (const m of full.matchAll(VERDICT)) {
    at = m.index;
    end = m.index + m[0].length;
    verdict = m[1] ?? '';
  }
  if (at < 0) return undefined;
  if (verdict !== '查到') return insufficient('model');
  const summary = cleanSummary(full.slice(end));
  if (!summary) return undefined;
  // 来源：只取结论之后那一段里引用过的网页，按第一次引用的先后
  const sources: XAuthorSource[] = [];
  const seen = new Set<string>();
  const titles = new Map(raw.results.map((r) => [sourceKey(cleanStoryUrl(r.url)), r.title]));
  let offset = 0;
  for (const seg of raw.segments) {
    const segEnd = offset + seg.text.length;
    offset = segEnd;
    if (segEnd <= at) continue;
    for (const c of seg.cites) {
      const key = sourceKey(cleanStoryUrl(c.url));
      const src = toSource(c.url, c.title ?? titles.get(key));
      if (!src || seen.has(key)) continue;
      seen.add(key);
      if (sources.length < A.maxSources) sources.push(src);
    }
  }
  if (!sources.length) return insufficient('no-sources');
  if (!xHandleEvidence(handle, raw)) return insufficient('no-match');
  return { status: 'found', summary, sources };
}

// ── 本机缓存：按 @用户名，cacheDays 天 ──

/** 存在本机的一位作者：只有背景的摘要、来源和检索信息，没有帖子内容 */
export interface XAuthorProfile extends XAuthorFinding {
  /** 不带 @（按页面上的大小写） */
  handle: string;
  /** 检索的时刻（毫秒）和当天的本地日期（YYYY-MM-DD，界面上写"检索于"） */
  checkedAt: number;
  date: string;
  provider: 'anthropic' | 'openai';
  model: string;
  /** 实际搜了几次、花了多少（美元） */
  searches: number;
  usd: number;
  estimatedPrice: boolean;
}

export interface XAuthorState {
  /** 新查的在前 */
  items: XAuthorProfile[];
}

export const emptyXAuthorState = (): XAuthorState => ({ items: [] });

const WHYS: readonly XAuthorWhy[] = ['model', 'no-match', 'no-sources'];
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

function sanitizeSources(v: unknown): XAuthorSource[] {
  const out: XAuthorSource[] = [];
  for (const s of Array.isArray(v) ? v.slice(0, 20) : []) {
    const r = (s && typeof s === 'object' ? s : {}) as { url?: unknown; title?: unknown };
    const src = typeof r.url === 'string' ? toSource(r.url, typeof r.title === 'string' ? r.title : undefined) : undefined;
    if (src && out.length < A.maxSources) out.push(src);
  }
  return out;
}

/** 一段背景（摘要、结论、来源）当不可信输入校验：本机存的可能是导入的，后台给页面的也过这一道 */
function sanitizeFinding(r: Record<string, unknown>): XAuthorFinding | undefined {
  const status: XAuthorStatus | undefined = r.status === 'found' ? 'found' : r.status === 'insufficient' ? 'insufficient' : undefined;
  if (!status) return undefined;
  const sources = status === 'found' ? sanitizeSources(r.sources) : [];
  const summary = status === 'found' ? oneLine(r.summary, A.summaryMaxChars) : X_AUTHOR_INSUFFICIENT;
  // "查到"必须有正文和来源；没有的不算数
  if (status === 'found' && (!summary || !sources.length)) return undefined;
  const why = status === 'insufficient' ? (WHYS.find((w) => w === r.why) ?? 'model') : undefined;
  return { status, summary, ...(why ? { why } : {}), sources };
}

function sanitizeProfile(v: unknown): XAuthorProfile | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const r = v as Record<string, unknown>;
  const finding = sanitizeFinding(r);
  if (!finding || typeof r.handle !== 'string' || !HANDLE.test(r.handle)) return undefined;
  if (typeof r.checkedAt !== 'number' || !Number.isFinite(r.checkedAt) || r.checkedAt <= 0) return undefined;
  if (typeof r.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.date)) return undefined;
  return {
    ...finding,
    handle: r.handle,
    checkedAt: r.checkedAt,
    date: r.date,
    provider: r.provider === 'openai' ? 'openai' : 'anthropic',
    model: oneLine(r.model, 80),
    searches: Math.min(Math.floor(num(r.searches)), 99),
    usd: num(r.usd),
    estimatedPrice: r.estimatedPrice === true,
  };
}

export function sanitizeXAuthorState(v: unknown): XAuthorState {
  const items = v && typeof v === 'object' && Array.isArray((v as XAuthorState).items) ? (v as XAuthorState).items : [];
  const seen = new Set<string>();
  const out: XAuthorProfile[] = [];
  for (const raw of items) {
    const p = sanitizeProfile(raw);
    if (!p || seen.has(xAuthorKey(p.handle)) || out.length >= A.maxKept) continue;
    seen.add(xAuthorKey(p.handle));
    out.push(p);
  }
  return { items: out };
}

/** 存一位作者：同一个用户名只留最新那次，总数不超过 maxKept */
export function rememberXAuthor(state: XAuthorState, profile: XAuthorProfile): XAuthorState {
  const key = xAuthorKey(profile.handle);
  return { items: [profile, ...state.items.filter((i) => xAuthorKey(i.handle) !== key)].slice(0, A.maxKept) };
}

/** 这位作者在 cacheDays 天内查过：直接给上次的结果（时间在未来的不算，时钟被调过） */
export function cachedXAuthor(state: XAuthorState, handle: string, now: number, cacheDays: number = A.cacheDays): XAuthorProfile | undefined {
  const key = xAuthorKey(handle);
  const hit = state.items.find((i) => xAuthorKey(i.handle) === key);
  return hit && hit.checkedAt <= now && now - hit.checkedAt < cacheDays * 86_400_000 ? hit : undefined;
}

// ── 后台给页面脚本的回答 ──

export type XAuthorReply =
  | (XAuthorFinding & {
      ok: true;
      handle: string;
      /** 检索的本地日期（缓存命中时是当初检索的那一天） */
      date: string;
      /** 用的是本机存着的结果：这一次没有搜索、没有收费 */
      cached: boolean;
      model: string;
      searches: number;
      /** 当初检索花的钱（缓存命中时这一次是 $0） */
      usd: number;
      estimatedPrice: boolean;
    })
  | { ok: false; message: string; hint?: string };

export function xAuthorReply(p: XAuthorProfile, cached: boolean): XAuthorReply {
  return { ok: true, handle: p.handle, status: p.status, summary: p.summary, ...(p.why ? { why: p.why } : {}), sources: p.sources, date: p.date, cached, model: p.model, searches: p.searches, usd: p.usd, estimatedPrice: p.estimatedPrice };
}

/** 校验后台的回答（页面脚本用：来源要变成可以点的链接，只留 http / https 的） */
export function sanitizeXAuthorReply(raw: unknown): XAuthorReply {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (r.ok === true) {
    const finding = sanitizeFinding(r);
    if (finding && typeof r.handle === 'string' && HANDLE.test(r.handle)) {
      return {
        ok: true,
        ...finding,
        handle: r.handle,
        date: typeof r.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : '',
        cached: r.cached === true,
        model: oneLine(r.model, 80),
        searches: Math.min(Math.floor(num(r.searches)), 99),
        usd: num(r.usd),
        estimatedPrice: r.estimatedPrice === true,
      };
    }
  }
  const message = oneLine(r.message, 300) || '后台没有应答';
  const hint = oneLine(r.hint, 300);
  return { ok: false, message, ...(hint ? { hint } : {}) };
}

type Done = Extract<XAuthorReply, { ok: true }>;

/** 为什么没有采用大模型写的内容（只有代码把"查到"降成"资料不足"时才有） */
export function xAuthorWhyNote(r: Pick<Done, 'handle' | 'why'>): string | undefined {
  if (r.why === 'no-match') return `注：这次搜到的网页里没有一条对得上 @${r.handle}（同名的别人的资料不用），大模型写的内容没有采用`;
  if (r.why === 'no-sources') return '注：大模型写了内容，但没有给出可以核对的来源，没有采用';
  return undefined;
}

/**
 * 第四项下面那行小字：经联网搜索、检索日期；用的是缓存时写明是缓存结果和日期、这次没有搜索也没有收费。
 * 和前三项的那一行分开写（前三项只凭页面文字、没有联网）。
 */
export function xAuthorNote(r: Pick<Done, 'date' | 'cached' | 'model' | 'searches' | 'usd' | 'estimatedPrice'>): string {
  const when = r.date || '日期不详';
  if (r.cached) return `作者背景是缓存结果：${when} 联网检索的（${r.model || '大模型'}），这次没有再搜索、没有再收费`;
  const usd = r.usd < 0.01 ? `$${r.usd.toFixed(4)}` : `$${r.usd.toFixed(3)}`;
  return `作者背景经联网搜索（搜了 ${r.searches} 次）· 检索于 ${when} · ${r.model || '大模型'} · ${r.estimatedPrice ? '约 ' : ''}${usd}${r.estimatedPrice ? '（模型不在价格表里，按最贵一档估）' : ''} · 只写搜到的公开资料，可能不全`;
}
