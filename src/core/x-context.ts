// X 时间线「上下文解读」（2026-12-21 新增，见 DECISIONS §118）的纯逻辑：不碰页面、不碰扩展接口，可以脱离浏览器单独测。
// - 类型徽章：页面脚本（content/x-context.ts）只负责从 DOM 里抓"结构信号"（有没有转发提示行、回复对象行、内嵌引用卡片、
//   头像上下有没有串帖连接线、有没有帖子链接），判定在这里（classifyXCard）。只看结构，不看正文。
// - 解读：页面交来的帖子内容当不可信输入校验（sanitizeXInterpretInput），算出页面上缺了哪些上下文（xContextGaps），
//   大模型的回答整理成固定的三行（parseXInterpretation）。

import { X_CONTEXT } from '../config/defaults';
import { clip, wellFormed } from './text';

export const X_CONTEXT_MSG = {
  /** 页面脚本 → 后台：你点了某一条的「解读」 */
  interpret: 'tubemuse:xcontext:interpret',
} as const;

// ── 类型判定 ──

export type XCardKind = 'standalone' | 'reply' | 'quote' | 'repost' | 'thread-middle' | 'unknown';

export const X_KIND_LABEL: Record<XCardKind, string> = {
  standalone: '独立帖',
  reply: '回复',
  quote: '引用',
  repost: '转发',
  'thread-middle': '串帖中段',
  unknown: '未知',
};

const KINDS = Object.keys(X_KIND_LABEL) as XCardKind[];

/** 判定为串帖中段时，徽章旁边的提示 */
export const X_THREAD_MIDDLE_HINT = '这是串帖中间一条';

/**
 * 一张卡片的结构信号（页面脚本抓到了卡片骨架——作者栏和操作栏——才会有这一份；抓不到就没有徽章）。
 * 都是"DOM 里有没有某个结构"，没有一项来自正文。
 */
export interface XCardSignals {
  /** 转发提示行：卡片顶上"某某 已转帖"那一行（带转发者主页链接的 socialContext） */
  repostContext: boolean;
  /** 回复对象行：作者栏和正文之间"回复 @某某"那一行（正文、引用卡片之外的 @用户名 链接） */
  replyRow: boolean;
  /** 内嵌引用卡片：卡片里另一个带作者栏的可点块 */
  quoteCard: boolean;
  /** 头像上方有串帖连接线；null = 没找到头像，看不出来 */
  connectorAbove: boolean | null;
  /** 头像下方有串帖连接线；null = 没找到头像，看不出来 */
  connectorBelow: boolean | null;
  /** 有带发布时间的帖子链接（广告没有） */
  permalink: boolean;
}

export interface XCardVerdict {
  kind: XCardKind;
  /** 判定依据（人话，写在徽章的悬停提示里） */
  basis: string[];
}

/**
 * 按结构信号判定卡片类型。先后顺序：
 * 1. 有转发提示行 → 转发（被转发的那条自己是引用还是回复，写在依据里）；
 * 2. 头像上下都有连接线 → 串帖中段；
 * 3. 有回复对象行，或头像上方有连接线（接在上一条下面）→ 回复；
 * 4. 有内嵌引用卡片 → 引用；
 * 5. 一个信号都没有：每一项都确实查过（找到了头像、有帖子链接）→ 独立帖；有哪一项没法查 → 未知。
 * 有信号就算数（看到了就是看到了）；"没有"只有在查得了的时候才算数。
 */
export function classifyXCard(s: XCardSignals): XCardVerdict {
  const basis: string[] = [];
  if (s.repostContext) basis.push('卡片顶上有转发提示行');
  if (s.connectorAbove && s.connectorBelow) basis.push('头像上下都有串帖连接线');
  else if (s.connectorAbove) basis.push('头像上方有连接线（接在上一条下面）');
  else if (s.connectorBelow) basis.push('头像下方有连接线（下面还连着帖子）');
  if (s.replyRow) basis.push('有回复对象行');
  if (s.quoteCard) basis.push('有内嵌的引用卡片');

  if (s.repostContext) return { kind: 'repost', basis };
  if (s.connectorAbove && s.connectorBelow) return { kind: 'thread-middle', basis };
  if (s.replyRow || s.connectorAbove) return { kind: 'reply', basis };
  if (s.quoteCard) return { kind: 'quote', basis };

  const unsure: string[] = [];
  if (s.connectorAbove === null || s.connectorBelow === null) unsure.push('没找到头像，看不出有没有串帖连接线');
  if (!s.permalink) unsure.push('没有带发布时间的帖子链接（多半是广告）');
  if (unsure.length) return { kind: 'unknown', basis: [...basis, ...unsure] };
  return { kind: 'standalone', basis: [...basis, '没有转发提示行、回复对象行、引用卡片，头像上方也没有连接线'] };
}

/** 徽章的悬停提示：类型 + 判定依据 */
export function xBadgeTitle(v: XCardVerdict): string {
  const head = v.kind === 'unknown' ? 'TubeMuse：这条帖子的类型判定不了' : `TubeMuse：${X_KIND_LABEL[v.kind]}`;
  return `${head}。只看页面结构，不看正文——${v.basis.join('；')}`;
}

export interface XBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * 一条细线是不是串帖连接线、在头像的哪一边：竖着的细线（宽不超过几像素），水平位置落在头像的范围里，
 * 整条在头像上面或下面。都不是返回 undefined。
 */
export function connectorSide(line: XBox, avatar: XBox): 'above' | 'below' | undefined {
  const c = X_CONTEXT.connector;
  const width = line.right - line.left;
  const height = line.bottom - line.top;
  if (!(width > 0 && width <= c.maxWidthPx) || !(height >= c.minHeightPx) || !(avatar.right > avatar.left) || !(avatar.bottom > avatar.top)) return undefined;
  const x = (line.left + line.right) / 2;
  if (x < avatar.left || x > avatar.right) return undefined;
  if (line.bottom <= avatar.top + c.slackPx) return 'above';
  if (line.top >= avatar.bottom - c.slackPx) return 'below';
  return undefined;
}

// ── 网址 ──

/** 不是用户主页的一级路径 */
const NOT_A_HANDLE = new Set(['home', 'explore', 'notifications', 'messages', 'search', 'settings', 'compose', 'i', 'login', 'logout', 'signup', 'tos', 'privacy', 'jobs', 'hashtag']);

/** 网址里 X 站点前缀后面的路径（不带查询参数和末尾的斜杠）；不是 X 的网址返回 undefined */
function xPath(href: string, prefixes: readonly string[]): string | undefined {
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return undefined;
  }
  const full = u.origin + u.pathname;
  const prefix = prefixes.find((p) => full.startsWith(p));
  return prefix === undefined ? undefined : full.slice(prefix.length).replace(/\/+$/, '');
}

/** 这一页是不是时间线（只认首页时间线，见 X_CONTEXT.timelinePaths） */
export function isXTimelineUrl(href: string, prefixes: readonly string[]): boolean {
  const path = xPath(href, prefixes);
  return path !== undefined && (X_CONTEXT.timelinePaths as readonly string[]).includes(path);
}

/** 用户主页的链接 → 用户名（不带 @）；别的链接返回 undefined */
export function xHandleFromHref(href: string, prefixes: readonly string[]): string | undefined {
  const path = xPath(href, prefixes);
  return path !== undefined && /^[A-Za-z0-9_]{1,15}$/.test(path) && !NOT_A_HANDLE.has(path.toLowerCase()) ? path : undefined;
}

/** 帖子链接（<用户>/status/<ID>，后面不再有 /analytics、/photo/1 之类）→ 帖子 ID；别的链接返回 undefined */
export function xStatusIdFromHref(href: string, prefixes: readonly string[]): string | undefined {
  const path = xPath(href, prefixes);
  return path === undefined ? undefined : /^[A-Za-z0-9_]{1,15}\/status\/(\d{5,25})$/.exec(path)?.[1];
}

// ── 串帖里带上哪几条 ──

/** 时间线上按页面顺序排的一张卡片（只有判定相邻要用的几样） */
export interface XThreadCard {
  /** 作者的用户名（不带 @）；没读到是空字符串 */
  handle: string;
  connectorAbove: boolean;
  connectorBelow: boolean;
  /** 和上一张卡片在时间线上紧挨着（中间没有"显示更多"之类别的东西） */
  adjacentToPrev: boolean;
}

export interface XThreadPick {
  /** 上面用连接线连着、紧挨着的那一条（它回复的对象）；不论作者是谁 */
  parent?: number;
  /** 再往上、同一作者、一条接一条连着的（按页面顺序） */
  before: number[];
  /** 往下、同一作者、一条接一条连着的（按页面顺序） */
  after: number[];
  /** 头像上方有连接线，但上一条没有渲染在页面上 */
  parentMissing: boolean;
  /** 头像下方有连接线，但下一条没有渲染在页面上 */
  nextMissing: boolean;
}

/**
 * 解读第 index 张卡片时带上哪几条：只取已经渲染在页面上、用连接线一条接一条连着的。
 * 上面紧挨着的那一条是它回复的对象（不论作者）；再往上、以及往下，只带同一作者的，每边最多 X_CONTEXT.maxThreadEachSide 条。
 */
export function pickThreadContext(cards: readonly XThreadCard[], index: number): XThreadPick {
  const me = cards[index];
  const pick: XThreadPick = { before: [], after: [], parentMissing: false, nextMissing: false };
  if (!me) return pick;
  const linked = (upper: number): boolean => {
    const a = cards[upper];
    const b = cards[upper + 1];
    return !!a && !!b && b.adjacentToPrev && a.connectorBelow && b.connectorAbove;
  };
  const same = (i: number): boolean => !!me.handle && cards[i]?.handle.toLowerCase() === me.handle.toLowerCase();
  if (me.connectorAbove) {
    if (linked(index - 1)) {
      pick.parent = index - 1;
      // 再往上：上一条也是同一作者时才接着找（"同一作者相邻的"）
      for (let i = index - 2; same(index - 1) && i >= 0 && same(i) && linked(i) && pick.before.length < X_CONTEXT.maxThreadEachSide; i--) pick.before.unshift(i);
    } else pick.parentMissing = true;
  }
  if (me.connectorBelow) {
    if (!linked(index)) pick.nextMissing = true;
    for (let i = index + 1; i < cards.length && same(i) && linked(i - 1) && pick.after.length < X_CONTEXT.maxThreadEachSide; i++) pick.after.push(i);
  }
  return pick;
}

// ── 解读的输入（页面交来的，不可信）──

export interface XAuthor {
  /** 显示的名字；没读到是空字符串 */
  name: string;
  /** 用户名（不带 @）；没读到是空字符串 */
  handle: string;
}

export interface XPostText {
  author: XAuthor;
  text: string;
  /** 正文在页面上折叠着（有"显示更多"），只读到露出来的部分 */
  truncated: boolean;
  /** 带图片 / 视频（只知道有，不读内容） */
  media: boolean;
}

export interface XInterpretInput {
  kind: XCardKind;
  post: XPostText;
  /** 转发者（转发提示行里的那个人）；不是转发就没有 */
  reposter?: XAuthor;
  /** 它引用的原帖；DOM 里没有内嵌引用卡片就没有这一项 */
  quote?: XPostText;
  /** 回复对象行里的用户名（不带 @）；DOM 里没有这一行就是空的 */
  replyHandles: string[];
  /** 它回复的那一条（上面用连接线连着、已经渲染在页面上的）；没有就没有这一项 */
  parent?: XPostText;
  parentMissing: boolean;
  nextMissing: boolean;
  /** 同一作者相邻的、已经渲染在页面上的帖子（串帖）：上面的 / 下面的，按页面顺序 */
  threadBefore: XPostText[];
  threadAfter: XPostText[];
}

const oneLine = (v: unknown, max: number): string => (typeof v === 'string' ? clip(wellFormed(v).replace(/\s+/g, ' ').trim(), max) : '');

/** 正文：保留换行（最多连着两个），去掉首尾空白，截到上限 */
function body(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  const t = wellFormed(v)
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return clip(t, max);
}

function author(v: unknown): XAuthor {
  const a = (v && typeof v === 'object' ? v : {}) as { name?: unknown; handle?: unknown };
  const handle = typeof a.handle === 'string' && /^[A-Za-z0-9_]{1,15}$/.test(a.handle) ? a.handle : '';
  return { name: oneLine(a.name, X_CONTEXT.maxNameChars), handle };
}

function post(v: unknown, max: number): XPostText | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const p = v as { author?: unknown; text?: unknown; truncated?: unknown; media?: unknown };
  const text = body(p.text, max);
  // 页面上超过上限的正文被截短了：也算"只读到一部分"
  const cut = typeof p.text === 'string' && p.text.trim().length > max;
  return { author: author(p.author), text, truncated: p.truncated === true || cut, media: p.media === true };
}

/** 串帖里带上的帖子：不成形的、没有文字的去掉，再限长（上文留离这一条最近的几条，下文留最前面的几条） */
function posts(v: unknown, keep: 'last' | 'first'): XPostText[] {
  const all = (Array.isArray(v) ? v.slice(0, 50) : []).flatMap((x) => post(x, X_CONTEXT.contextTextChars) ?? []).filter((p) => !!p.text);
  return keep === 'last' ? all.slice(-X_CONTEXT.maxThreadEachSide) : all.slice(0, X_CONTEXT.maxThreadEachSide);
}

/** 校验页面交来的解读请求；不成形返回 undefined。字符串一律截到上限，数组限长 */
export function sanitizeXInterpretInput(raw: unknown): XInterpretInput | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const kind = KINDS.find((k) => k === r.kind);
  const main = post(r.post, X_CONTEXT.maxTextChars);
  if (!kind || !main) return undefined;
  const reposter = r.reposter ? author(r.reposter) : undefined;
  const quote = post(r.quote, X_CONTEXT.contextTextChars);
  const parent = post(r.parent, X_CONTEXT.contextTextChars);
  const replyHandles = [...new Set((Array.isArray(r.replyHandles) ? r.replyHandles : []).filter((h): h is string => typeof h === 'string' && /^[A-Za-z0-9_]{1,15}$/.test(h)))].slice(0, X_CONTEXT.maxReplyHandles);
  return {
    kind,
    post: main,
    ...(reposter && (reposter.name || reposter.handle) ? { reposter } : {}),
    ...(quote ? { quote } : {}),
    replyHandles,
    ...(parent && (parent.text || parent.author.handle || parent.author.name) ? { parent } : {}),
    parentMissing: r.parentMissing === true,
    nextMissing: r.nextMissing === true,
    threadBefore: posts(r.threadBefore, 'last'),
    threadAfter: posts(r.threadAfter, 'first'),
  };
}

/** 有没有可以解读的文字：这一条自己的正文，或它引用的原帖的正文 */
export function xInterpretable(input: XInterpretInput): boolean {
  return !!input.post.text || !!input.quote?.text;
}

/**
 * 页面上缺了哪些上下文（人话，一条一句）。写进发给大模型的输入里，也原样注在解读结果下面。
 * 空数组 = 该有的上下文都读到了。
 */
export function xContextGaps(input: XInterpretInput): string[] {
  const gaps: string[] = [];
  if (input.kind === 'unknown') gaps.push('这条帖子的类型判定不了（页面结构信号不够），只按这一条的文字解读');
  if (!input.post.text) gaps.push(input.post.media ? '这一条自己没有文字，只有图片 / 视频（不读图）' : '这一条自己没有文字');
  else if (input.post.truncated) gaps.push('正文在页面上折叠着（"显示更多"），只读到露出来的部分');
  else if (input.post.media) gaps.push('这一条带着图片 / 视频，没有读（不读图）');
  if (input.quote) {
    if (!input.quote.text) gaps.push('引用的原帖没有读到文字（可能只有图片 / 视频）');
    else if (input.quote.truncated) gaps.push('引用的原帖在页面上只显示了一部分');
  }
  const handles = input.replyHandles.map((h) => `@${h}`).join('、');
  if (!input.parent) {
    if (input.replyHandles.length) gaps.push(`页面上只有回复对象（${handles}），没有它回复的那条帖子的内容`);
    else if (input.parentMissing) gaps.push('它上面连着的那一条没有渲染在页面上，读不到它回复的内容');
  } else if (!input.parent.text) gaps.push('它回复的那一条没有读到文字');
  if (input.kind === 'thread-middle' && input.nextMissing) gaps.push('串帖里下面那一条没有渲染在页面上');
  return gaps;
}

// ── 解读的结果 ──

export interface XInterpretation {
  /** 在回应什么 */
  respondingTo: string;
  /** 梗或背景是什么 */
  background: string;
  /** 作者立场是什么 */
  stance: string;
}

/** 固定的三行，顺序和文字都不变 */
export const X_INTERPRET_LINES: readonly { key: keyof XInterpretation; label: string }[] = [
  { key: 'respondingTo', label: '在回应什么' },
  { key: 'background', label: '梗或背景是什么' },
  { key: 'stance', label: '作者立场是什么' },
];

/** 大模型的回答 → 三行（每行压成一行、截到上限）；哪一行是空的就整个不算数 */
export function parseXInterpretation(value: unknown): XInterpretation | undefined {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const respondingTo = oneLine(v.respondingTo, X_CONTEXT.lineMaxChars);
  const background = oneLine(v.background, X_CONTEXT.lineMaxChars);
  const stance = oneLine(v.stance, X_CONTEXT.lineMaxChars);
  return respondingTo && background && stance ? { respondingTo, background, stance } : undefined;
}

/** 后台给页面脚本的回答 */
export type XInterpretReply =
  | { ok: true; lines: XInterpretation; gaps: string[]; model: string; usd: number; estimatedPrice: boolean }
  | { ok: false; message: string; hint?: string };

/** 校验后台的回答（页面脚本用：扩展刚更新时可能收到别的形状） */
export function sanitizeXInterpretReply(raw: unknown): XInterpretReply {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (r.ok === true) {
    const lines = parseXInterpretation(r.lines);
    if (lines) {
      return {
        ok: true,
        lines,
        gaps: (Array.isArray(r.gaps) ? r.gaps : []).filter((g): g is string => typeof g === 'string').slice(0, 12),
        model: oneLine(r.model, 80),
        usd: typeof r.usd === 'number' && Number.isFinite(r.usd) && r.usd >= 0 ? r.usd : 0,
        estimatedPrice: r.estimatedPrice === true,
      };
    }
  }
  const message = oneLine(r.message, 300) || '后台没有应答';
  const hint = oneLine(r.hint, 300);
  return { ok: false, message, ...(hint ? { hint } : {}) };
}

/** 解读结果下面那行小字：用的模型和花费 */
export function xCostNote(r: { model: string; usd: number; estimatedPrice: boolean }): string {
  const usd = r.usd < 0.01 ? `$${r.usd.toFixed(4)}` : `$${r.usd.toFixed(3)}`;
  return `${r.model || '大模型'} · ${r.estimatedPrice ? '约 ' : ''}${usd}${r.estimatedPrice ? '（模型不在价格表里，按最贵一档估）' : ''} · 只凭上面读到的文字，没有联网核实`;
}
