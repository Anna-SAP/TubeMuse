// X 作者背景（2026-12-22 新增，用户要求，见 DECISIONS §124）：X 帖子解读的第四项——这条帖子的作者是谁、什么来头、公开的口碑如何。
// 这里只有纯逻辑：校验页面交来的作者（显示名、@用户名）、从联网搜索的回答里取出结论和来源、"搜到的网页对不对得上这个 @用户名"的底线、
// 本机缓存（按 @用户名：查到的 7 天，资料不足的 1 天）、诊断、后台给页面脚本的回答。DOM 在 content/x-context.ts，调大模型在 services/x-author-service.ts。
//
// 两条底线写在代码里，不只靠提示词：
// 1. 来源只取服务方真的引用过的网页；整次回答里一处引用都没有的，不采用（DECISIONS §125：引用按整次回答算，
//    不再只认"结论"之后那一段——真实的回答里引用常常挂在别的文字段上）。
// 2. 这次搜到 / 引用的网页里，至少有一条对得上这个 @用户名（它在 X 上的主页，或写着这个用户名的网页）；
//    一条都对不上的，就算大模型说"查到了"也不采用——同名的别人的资料宁可不用。
// 不采用时一律写固定的那句"公开资料不足，无法确认其身份与口碑"，并附一行诊断：卡在哪一道、搜了几次、返回几个网页、带了几处引用。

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
 * 为什么是"资料不足"：model = 大模型自己说查不到 / 对不上；no-match = 大模型说查到了，但搜到的、引用的网页里没有一条对得上这个 @用户名；
 * no-sources = 大模型写了内容，但整次回答里没有引用任何网页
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
const START = /作者背景\s*[:：]/g;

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
 * 联网搜索的回答 → 第四项。回答的格式（提示词里定的）："作者背景："后面是正文，最后一行"结论：查到 / 资料不足"。
 * 认的时候放宽（DECISIONS §125）：以最后一处"结论"为准；正文依次试——它前面最近的"作者背景："到它之间、它后面的文字
 * （§124 的旧格式：结论在第一行）、最后一次搜索之后到它之间的文字。找不到"结论"、或"查到"却没有正文：格式不对，返回 undefined（当成一次失败，不存）。
 * "查到"还要过两条底线（见文件头）：过不了的降成"资料不足"，写固定的那一句，并记下原因。
 * 来源：整次回答里服务方给过引用的网页（不限于正文那一段），正文里引用的排前面；只在搜索结果里出现过、没被引用的网页不列。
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
  // "结论"所在的那一轮文字（最后一次搜索之后写的）从哪里开始
  let runStart = 0;
  {
    let offset = 0;
    let turn: number | undefined;
    for (const seg of raw.segments) {
      if (offset > at) break;
      if (seg.turn !== turn) {
        turn = seg.turn;
        runStart = offset;
      }
      offset += seg.text.length;
    }
  }
  let marker = -1;
  for (const m of full.slice(runStart, at).matchAll(START)) marker = runStart + m.index + m[0].length;
  const ranges: [number, number][] = [...(marker >= 0 ? [[marker, at] as [number, number]] : []), [end, full.length], [runStart, at]];
  let from = 0;
  let to = 0;
  let summary = '';
  for (const [a, b] of ranges) {
    summary = cleanSummary(full.slice(a, b));
    if (summary) {
      from = a;
      to = b;
      break;
    }
  }
  if (!summary) return undefined;
  // 来源：整次回答里引用过的网页；正文那一段里引用的在前，按第一次引用的先后
  const titles = new Map(raw.results.map((r) => [sourceKey(cleanStoryUrl(r.url)), r.title]));
  const inBody: { src: XAuthorSource; key: string; match: boolean }[] = [];
  const elsewhere: typeof inBody = [];
  const byKey = new Map<string, (typeof inBody)[number]>();
  let offset = 0;
  for (const seg of raw.segments) {
    const segStart = offset;
    offset += seg.text.length;
    const body = offset > from && segStart < to;
    for (const c of seg.cites) {
      const key = sourceKey(cleanStoryUrl(c.url));
      const match = xHandleMatches(handle, c);
      const known = byKey.get(key);
      if (known) {
        known.match ||= match;
        // 先在别处引用过、正文里又引用了：算正文里的
        if (body && elsewhere.includes(known)) {
          elsewhere.splice(elsewhere.indexOf(known), 1);
          inBody.push(known);
        }
        continue;
      }
      const src = toSource(c.url, c.title ?? titles.get(key));
      if (!src) continue;
      const item = { src, key, match: match || xHandleMatches(handle, { url: src.url, title: src.title }) };
      byKey.set(key, item);
      (body ? inBody : elsewhere).push(item);
    }
  }
  const cited = [...inBody, ...elsewhere];
  if (!cited.length) return insufficient('no-sources');
  if (!xHandleEvidence(handle, raw)) return insufficient('no-match');
  const picked = cited.slice(0, A.maxSources);
  // 引用过的网页里有对得上这个 @用户名 的，却排在三条之外：换进来（核对身份靠它）
  if (!picked.some((i) => i.match)) {
    const anchor = cited.slice(A.maxSources).find((i) => i.match);
    if (anchor) picked[picked.length - 1] = anchor;
  }
  return { status: 'found', summary, sources: picked.map((i) => i.src) };
}

// ── 诊断：这一次搜索到底拿回了什么（DECISIONS §125） ──

/**
 * 这次检索的诊断：只有数目、搜索词（大模型照显示名和 @用户名 拟的）和服务方报的错误码——没有帖子内容，没有搜到的网页文字。
 * "资料不足"时显示在结果下面，用来看卡在哪一道底线
 */
export interface XAuthorDiag {
  /** 搜索返回了多少个不同的网页 */
  pages: number;
  /** 回答里一共带了几处引用、引用了多少个不同的网页 */
  cites: number;
  citedPages: number;
  /** 搜到的和引用的网页里，对得上这个 @用户名 的有几个 */
  matched: number;
  inputTokens: number;
  outputTokens: number;
  queries: string[];
  errors: string[];
}

export function xAuthorDiag(raw: ResearchRaw, handle: string, usage: { inputTokens: number; outputTokens: number }): XAuthorDiag {
  const pages = new Set<string>();
  const citedPages = new Set<string>();
  const matched = new Set<string>();
  let cites = 0;
  for (const r of raw.results) {
    const key = sourceKey(cleanStoryUrl(r.url) || r.url);
    pages.add(key);
    if (xHandleMatches(handle, r)) matched.add(key);
  }
  for (const seg of raw.segments) {
    for (const c of seg.cites) {
      const key = sourceKey(cleanStoryUrl(c.url) || c.url);
      cites++;
      citedPages.add(key);
      if (xHandleMatches(handle, c)) matched.add(key);
    }
  }
  return sanitizeDiag({ pages: pages.size, cites, citedPages: citedPages.size, matched: matched.size, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, queries: raw.queries, errors: raw.errors })!;
}

function sanitizeDiag(v: unknown): XAuthorDiag | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const r = v as Record<string, unknown>;
  const count = (x: unknown): number => Math.min(Math.floor(num(x)), 9_999_999);
  const list = (x: unknown, max: number, each: (s: string) => string): string[] =>
    (Array.isArray(x) ? x : [])
      .filter((q): q is string => typeof q === 'string')
      .map(each)
      .filter(Boolean)
      .slice(0, max);
  return {
    pages: count(r.pages),
    cites: count(r.cites),
    citedPages: count(r.citedPages),
    matched: count(r.matched),
    inputTokens: count(r.inputTokens),
    outputTokens: count(r.outputTokens),
    queries: list(r.queries, A.diagMaxQueries, (q) => oneLine(q, A.diagQueryMaxChars)),
    // 错误码是服务方给的短标识（max_uses_exceeded、too_many_requests…）；不像标识的不留
    errors: list(r.errors, 5, (e) => (/^[a-z0-9_]{1,40}$/i.test(e) ? e : '')),
  };
}

// ── 本机缓存：按 @用户名；查到的 cacheDays 天，资料不足的 insufficientCacheHours 小时 ──

/**
 * 存储的版本。2 = DECISIONS §125：这一版之前存的"资料不足"是旧解析（只认结论之后的引用）判的，升级后一律作废；"查到"的照旧有效
 */
export const X_AUTHOR_SCHEMA = 2;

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
  /** 这次检索的诊断（§125 起才有） */
  diag?: XAuthorDiag;
  /** 存的时候的 X_AUTHOR_SCHEMA（§125 之前存的没有） */
  v?: number;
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
  const ver = typeof r.v === 'number' && Number.isInteger(r.v) && r.v > 0 ? r.v : undefined;
  // 旧版本判的"资料不足"作废（旧解析会把查得到的人误判）：当成没查过，下次点的时候重新查
  if (finding.status === 'insufficient' && (ver ?? 1) < X_AUTHOR_SCHEMA) return undefined;
  const diag = sanitizeDiag(r.diag);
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
    ...(diag ? { diag } : {}),
    ...(ver ? { v: ver } : {}),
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

/** 一条结果在本机算数多久："查到"的 cacheDays 天；"资料不足"的只有 insufficientCacheHours 小时（免得一次误判锁死一周） */
export function xAuthorTtlMs(status: XAuthorStatus): number {
  return status === 'found' ? A.cacheDays * 86_400_000 : A.insufficientCacheHours * 3_600_000;
}

/** 这位作者在有效期内查过：直接给上次的结果（时间在未来的不算，时钟被调过） */
export function cachedXAuthor(state: XAuthorState, handle: string, now: number): XAuthorProfile | undefined {
  const key = xAuthorKey(handle);
  const hit = state.items.find((i) => xAuthorKey(i.handle) === key);
  return hit && hit.checkedAt <= now && now - hit.checkedAt < xAuthorTtlMs(hit.status) ? hit : undefined;
}

// ── 后台给页面脚本的回答 ──

export type XAuthorReply =
  | (XAuthorFinding & {
      ok: true;
      handle: string;
      /** 检索的本地日期（缓存命中时是当初检索的那一天）和时刻（毫秒；页面脚本按它算这条结果还算数多久） */
      date: string;
      checkedAt: number;
      /** 用的是本机存着的结果：这一次没有搜索、没有收费 */
      cached: boolean;
      model: string;
      searches: number;
      /** 当初检索花的钱（缓存命中时这一次是 $0） */
      usd: number;
      estimatedPrice: boolean;
      /** 这次检索的诊断（"资料不足"时显示） */
      diag?: XAuthorDiag;
    })
  | { ok: false; message: string; hint?: string };

export function xAuthorReply(p: XAuthorProfile, cached: boolean): XAuthorReply {
  return {
    ok: true,
    handle: p.handle,
    status: p.status,
    summary: p.summary,
    ...(p.why ? { why: p.why } : {}),
    sources: p.sources,
    date: p.date,
    checkedAt: p.checkedAt,
    cached,
    model: p.model,
    searches: p.searches,
    usd: p.usd,
    estimatedPrice: p.estimatedPrice,
    ...(p.diag ? { diag: p.diag } : {}),
  };
}

/** 校验后台的回答（页面脚本用：来源要变成可以点的链接，只留 http / https 的） */
export function sanitizeXAuthorReply(raw: unknown): XAuthorReply {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (r.ok === true) {
    const finding = sanitizeFinding(r);
    if (finding && typeof r.handle === 'string' && HANDLE.test(r.handle)) {
      const diag = sanitizeDiag(r.diag);
      return {
        ok: true,
        ...finding,
        handle: r.handle,
        date: typeof r.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : '',
        checkedAt: num(r.checkedAt),
        cached: r.cached === true,
        model: oneLine(r.model, 80),
        searches: Math.min(Math.floor(num(r.searches)), 99),
        usd: num(r.usd),
        estimatedPrice: r.estimatedPrice === true,
        ...(diag ? { diag } : {}),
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
  if (r.why === 'no-match') return `注：这次搜到的、引用的网页里没有一条对得上 @${r.handle}（同名的别人的资料不用），大模型写的内容没有采用`;
  if (r.why === 'no-sources') return '注：大模型写了内容，但整次回答里没有一处可以核对的引用，没有采用';
  return undefined;
}

/**
 * "资料不足"时的诊断行：搜了几次（搜索词）、返回几个网页、其中几个对得上、回答带几处引用、用了多少 token、卡在哪一道。
 * 只有数目、搜索词和错误码；§125 之前存的结果没有诊断，返回 undefined
 */
export function xAuthorDiagNote(r: Pick<Done, 'handle' | 'status' | 'why' | 'searches' | 'diag'>): string | undefined {
  const d = r.diag;
  if (!d || r.status !== 'insufficient') return undefined;
  const stuck =
    r.why === 'no-sources'
      ? '卡在第一道底线：回答里没有任何引用'
      : r.why === 'no-match'
        ? `卡在第二道底线：没有一个网页对得上 @${r.handle}`
        : '两道底线都没走到：大模型自己判断资料不足';
  const parts = [
    `搜了 ${r.searches} 次${d.queries.length ? `（搜索词：${d.queries.map((q) => `"${q}"`).join('、')}）` : ''}`,
    `返回 ${d.pages} 个网页，其中 ${d.matched} 个对得上 @${r.handle}`,
    `回答里 ${d.cites} 处引用（${d.citedPages} 个网页）`,
    `输入 ${d.inputTokens} / 输出 ${d.outputTokens} token`,
    ...(d.errors.length ? [`搜索报错：${d.errors.join('、')}`] : []),
    stuck,
  ];
  return `诊断：${parts.join(' · ')}`;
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
