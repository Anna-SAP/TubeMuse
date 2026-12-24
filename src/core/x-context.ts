// X 时间线「上下文解读」（2026-12-21 新增，见 DECISIONS §118）的纯逻辑：不碰页面、不碰扩展接口，可以脱离浏览器单独测。
// - 类型徽章：页面脚本（content/x-context.ts）只负责从 DOM 里抓"结构信号"（有没有转发提示行、回复对象行、内嵌引用卡片、
//   头像上下有没有串帖连接线、有没有帖子链接），判定在这里（classifyXCard）。只看结构，不看正文。
//   连接线是两张卡片之间的事：一张卡片自己没测到、紧挨着的那一张测到了，也算数（reconcileXConnectors，DECISIONS §122）。
//   连接线只说明"连着"，不说明是谁发的：串帖是作者自己连发，上下都连着时还要看上面那条是不是同一个人发的（xAboveAuthor，DECISIONS §130）。
// - 解读：页面交来的帖子内容当不可信输入校验（sanitizeXInterpretInput），算出页面上缺了哪些上下文（xContextGaps），
//   大模型的回答整理成固定的三行（parseXInterpretation）。

import { X_CONTEXT } from '../config/defaults';
import { clip, wellFormed } from './text';
import { xAdLine, type XAdCounts } from './x-ads';

export const X_CONTEXT_MSG = {
  /** 页面脚本 → 后台：你点了某一条的「解读」 */
  interpret: 'tubemuse:xcontext:interpret',
  /** 设置页 → 页面脚本：你点了「检查 X 页面」（见 DECISIONS §120）；页面脚本只回一份不含帖子内容的检查结果 */
  diag: 'tubemuse:xcontext:diag',
} as const;

// ── 类型判定 ──

/** 帖子自己是什么（转帖卡片说的是里面那一条；外层是不是转帖另记在 XCardVerdict.repost，DECISIONS §127） */
export type XCardKind = 'standalone' | 'reply' | 'quote' | 'thread-middle' | 'thread-tail' | 'unknown';

export const X_KIND_LABEL: Record<XCardKind, string> = {
  standalone: '独立帖',
  reply: '回复',
  quote: '引用',
  'thread-middle': '串帖中段',
  'thread-tail': '串帖续帖',
  unknown: '未知',
};

const KINDS = Object.keys(X_KIND_LABEL) as XCardKind[];

/** 外层是转帖时的徽章：和里面那一条自己的类型徽章并排（DECISIONS §127） */
export const X_REPOST_LABEL = '转帖';

/** 判定为串帖中段时，徽章旁边的提示 */
export const X_THREAD_MIDDLE_HINT = '这是串帖中间一条';

/**
 * 一张卡片的结构信号（页面脚本抓到了卡片骨架——作者栏和操作栏——才会有这一份；抓不到就没有徽章）。
 * 都是"DOM 里有没有某个结构"，没有一项来自正文。
 */
export interface XCardSignals {
  /** 转发提示行：卡片顶上"某某 已转帖"那一行 */
  repostContext: boolean;
  /** 回复对象行：作者栏和正文之间"回复 @某某"那一行（正文、引用卡片之外的 @用户名 链接） */
  replyRow: boolean;
  /** 内嵌引用卡片：卡片里另一个带作者栏的可点块 */
  quoteCard: boolean;
  /** 头像上方有串帖连接线（自己测到的，或从紧挨着的上一张对出来的）；null = 看不出来（原因见 connectorDoubt） */
  connectorAbove: boolean | null;
  /** 头像下方有串帖连接线（自己测到的，或从紧挨着的下一张对出来的）；null = 看不出来 */
  connectorBelow: boolean | null;
  /** 上方那一段是从紧挨着的上一张卡片对出来的：上一张头像下方有连接线，这一张自己的头像上方没测到 */
  borrowedAbove: boolean;
  /** 下方那一段是从紧挨着的下一张卡片对出来的 */
  borrowedBelow: boolean;
  /** 上面用连接线连着的那一条是谁发的（和这一条的作者比）；没有连着的、或认不出时是 null */
  aboveAuthor: XAboveAuthor | null;
  /** connectorAbove 为 null 时：为什么看不出来 */
  connectorDoubt: XConnectorDoubt | '';
  /** 有带发布时间的帖子链接（广告没有） */
  permalink: boolean;
  /** 作者栏上方有一行认不出的提示（有文字，但不是带转发者主页链接的转发提示行）：可能是没认出来的转发提示，不敢说是独立帖 */
  strayContext: boolean;
  /**
   * 在帖子页上的位置（DECISIONS §133）：focal = 这一页的主帖；reply = 主帖下面的回复区里；
   * lost = 在帖子页上，但还没认出主帖，说不出在哪儿。空 = 首页时间线、主帖上面的原帖链、回复区后面推荐的帖子——和时间线上一样判
   */
  place: '' | 'focal' | 'reply' | 'lost';
  /** 主帖：下面的回复区里有同一作者直接接着写的（X 在主帖下面放回复框，不画连接线） */
  continued: boolean;
  /** 主帖：紧挨着的上面有一块带文字、又不是帖子卡片的东西（多半是"这个帖子看不到了"），自己又没测到连接线 */
  maskedAbove: boolean;
}

/** 帖子页的回复区里，头像上方没有连接线的那些：X 不画线，但位置说明它回复的就是主帖（DECISIONS §133） */
export const xRepliesToFocal = (s: Pick<XCardSignals, 'place' | 'connectorAbove'>): boolean => s.place === 'reply' && s.connectorAbove === false;

/** 上面连着的那一条的作者和这一条的：same = 同一个人（作者自己接着发）；other = 别人 */
export type XAboveAuthor = 'same' | 'other';

/**
 * 头像上方有没有连接线看不出来的原因：
 * avatar = 没找到头像；suspect = 那个位置上有画出来的东西，但认不出是不是连接线；
 * neighbor = 这一张自己没测到，可紧挨着的上一张看不出有没有往下连的线。
 */
export type XConnectorDoubt = 'avatar' | 'suspect' | 'neighbor';

const DOUBT_TEXT: Record<XConnectorDoubt, string> = {
  avatar: '没找到头像，看不出有没有串帖连接线',
  suspect: '头像上方有画出来的东西，认不出是不是连接线',
  neighbor: '这一张自己的头像上方没测到连接线，但紧挨着的上一张卡片看不出有没有往下连的线',
};

/** 上下都连着时，依据里写上面那一条是谁发的（只说是不是同一个人，不写名字） */
const ABOVE_TEXT: Record<XAboveAuthor | 'unknown', string> = {
  same: '上面连着的那一条是同一作者发的',
  other: '上面连着的那一条是别人发的，这一条是对它的回复',
  unknown: '认不出上面连着的那一条是谁发的，不当成串帖',
};

/** 帖子页上直接回复主帖的（没有连接线）：依据里写主帖是谁发的 */
const FOCAL_TEXT: Record<XAboveAuthor | 'unknown', string> = {
  same: '主帖是同一作者发的：作者自己接着写',
  other: '主帖是别人发的，这一条是对它的回复',
  unknown: '认不出主帖是谁发的，不当成串帖',
};

export interface XCardVerdict {
  /** 帖子自己的类型（转帖卡片：里面那一条的） */
  kind: XCardKind;
  /** 外层是转帖 */
  repost: boolean;
  /** 里面嵌着引用卡片：不管 kind 是什么都记着（DECISIONS §132） */
  quote: boolean;
  /** 判定依据（人话，写在徽章的悬停提示里） */
  basis: string[];
}

/**
 * 按结构信号判定卡片类型。两层分开判（DECISIONS §127）：外层有转发提示行 → repost；里面那一条自己是什么（kind）照下面的先后顺序，
 * 不受外层影响：
 * 1. 头像上方有连接线，而且上面连着的那一条是同一个作者发的 → 作者接着自己写的：下方也有连接线是串帖中段，没有（或看不出来）是
 *    串帖续帖（DECISIONS §130、§132：上面是别人发的是回复；认不出上面那条是谁发的，也不当成串帖）；
 * 2. 有回复对象行，或头像上方有连接线（接在上一条下面）→ 回复；
 * 3. 有内嵌引用卡片 → 引用；
 * 4. 一个信号都没有：每一项都确实查过（头像上方有没有连接线看得出来、有帖子链接、作者栏上方没有认不出的提示行）→ 独立帖；有哪一项没法查 → 未知。
 * 帖子页（DECISIONS §133）用的是同一套规则，只多两样"X 不画线、但位置说明连着"的：回复区里头像上方没有连接线的，就是直接接在主帖下面；
 * 主帖下面的回复区里有同一作者直接接着写的，就算主帖下面还连着。
 * 引用卡片另记一样（quote）：它和串帖、回复不互相排斥，徽章并排（DECISIONS §132）。
 * 有信号就算数（看到了就是看到了）；"没有"只有在查得了的时候才算数。
 * 连接线从相邻卡片对出来的（borrowedAbove / borrowedBelow）和自己测到的一样算数，只是依据里写明。
 * 头像下方看不出来不影响"是不是独立帖"（下方的线只用来分回复和串帖中段）。
 */
export function classifyXCard(s: XCardSignals): XCardVerdict {
  const basis: string[] = [];
  if (s.repostContext) basis.push('卡片顶上有转发提示行');
  if (s.connectorAbove && s.connectorBelow) {
    const how = s.borrowedAbove && s.borrowedBelow ? '（都是从紧挨着的卡片的连接线对出来的）' : s.borrowedAbove ? '（上方那一段是从上一张卡片的连接线对出来的）' : s.borrowedBelow ? '（下方那一段是从下一张卡片的连接线对出来的）' : '';
    basis.push(`头像上下都有连接线${how}`);
  } else if (s.connectorAbove) basis.push(s.borrowedAbove ? '紧挨着的上一张卡片头像下方有连接线，连到这一张（这一张自己的头像上方没测到）' : '头像上方有连接线（接在上一条下面）');
  else if (s.connectorBelow) basis.push(s.borrowedBelow ? '紧挨着的下一张卡片头像上方有连接线，连着这一张（这一张自己的头像下方没测到）' : '头像下方有连接线（下面还连着帖子）');
  if (s.connectorAbove) basis.push(ABOVE_TEXT[s.aboveAuthor ?? 'unknown']);
  // 帖子页的回复区：没有连接线的直接回复主帖；看不出有没有线的，也一定在回复某一条，只是不知道是哪一条
  const inReplies = s.place === 'reply' && s.connectorAbove !== true;
  if (inReplies) basis.push(...(xRepliesToFocal(s) ? ['在这一页主帖下面的回复区里，头像上方没有连接线：直接回复主帖', FOCAL_TEXT[s.aboveAuthor ?? 'unknown']] : ['在这一页主帖下面的回复区里（看不出头像上方有没有连接线，不知道回复的是哪一条）']));
  if (s.connectorAbove && s.connectorBelow === null && !s.continued) basis.push('看不出头像下方有没有连接线');
  if (s.continued) basis.push('这一页的主帖，下面的回复区里有同一作者自己接着写的');
  if (s.replyRow) basis.push('有回复对象行');
  if (s.quoteCard) basis.push('有内嵌的引用卡片');

  const layers = { repost: s.repostContext, quote: s.quoteCard };
  const above = s.connectorAbove || inReplies;
  if (above && s.aboveAuthor === 'same') return { kind: s.connectorBelow || s.continued ? 'thread-middle' : 'thread-tail', ...layers, basis };
  if (s.replyRow || above) return { kind: 'reply', ...layers, basis };
  if (s.quoteCard) return { kind: 'quote', ...layers, basis };

  const unsure: string[] = [];
  if (s.connectorAbove === null) unsure.push(DOUBT_TEXT[s.connectorDoubt || 'avatar']);
  if (!s.permalink) unsure.push('没有带发布时间的帖子链接（多半是广告）');
  if (s.strayContext) unsure.push('作者栏上方有一行认不出的提示（可能是转发提示）');
  if (s.place === 'lost') unsure.push('没认出这一页的主帖，不知道这一条是不是对它的回复');
  if (s.maskedAbove) unsure.push('这一页的主帖上面有一块不是帖子的东西（可能是看不到了的原帖）');
  if (unsure.length) return { kind: 'unknown', ...layers, basis: [...basis, ...unsure] };
  return { kind: 'standalone', ...layers, basis: [...basis, `没有${s.repostContext ? '' : '转发提示行、'}回复对象行、引用卡片，头像上方也没有连接线`] };
}

export interface XBadge {
  kind: XCardKind | 'repost';
  label: string;
}

/** 徽章和发给大模型的类型只看这三样 */
export type XCardLayers = Pick<XCardVerdict, 'kind' | 'repost' | 'quote'>;

/**
 * 卡片上并排显示哪几个徽章（DECISIONS §127、§132），按这个顺序：外层是转帖就有「转帖」；里面那一条自己的类型（转帖里面是独立帖时不放）；
 * 它是回复或串帖、又嵌着引用卡片时，再加一个「引用」。所以最多三个：「转帖」「串帖续帖」「引用」。
 */
export function xBadges(v: XCardLayers): XBadge[] {
  const badge = (kind: XBadge['kind']): XBadge => ({ kind, label: kind === 'repost' ? X_REPOST_LABEL : X_KIND_LABEL[kind] });
  return [...(v.repost ? [badge('repost')] : []), ...(v.repost && v.kind === 'standalone' ? [] : [badge(v.kind)]), ...(v.quote && v.kind !== 'quote' ? [badge('quote')] : [])];
}

/** 几个徽章连成一句，例如"转帖 + 串帖续帖 + 引用" */
export const xBadgeText = (v: XCardLayers): string =>
  xBadges(v)
    .map((b) => b.label)
    .join(' + ');

/** "某某 已转帖"这种提示的说法（X 界面的简体 / 繁体中文、英文、日文）：行里没有主页链接时靠它认；也用来从那一行里拆出转发者的名字 */
const REPOST_NOTICE = /(?:已(?:转帖|转发|轉發|轉貼)|(?:转帖|转发|轉發|轉貼)了|さんがリポスト(?:しました)?|\b(?:reposted|retweeted))$/i;

/** 提示行的文字 → 是不是转发提示、转发者的名字（没写名字，或整行就是提示语时是空字符串） */
export function xRepostNotice(text: string): { repost: boolean; name: string } {
  const t = text.replace(/\s+/g, ' ').trim();
  return REPOST_NOTICE.test(t) ? { repost: true, name: t.replace(REPOST_NOTICE, '').trim() } : { repost: false, name: t };
}

/** 徽章的悬停提示：类型 + 判定依据 */
export function xBadgeTitle(v: XCardVerdict): string {
  const head = v.kind === 'unknown' ? `TubeMuse：${v.repost ? '转帖，里面' : ''}这条帖子的类型判定不了` : `TubeMuse：${xBadgeText(v)}`;
  return `${head}。只看页面结构，不看正文——${v.basis.join('；')}`;
}

export interface XBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** 竖着的、够细的一条，水平位置落在头像的范围里 */
function inColumn(line: XBox, avatar: XBox, maxWidthPx: number): boolean {
  const width = line.right - line.left;
  const height = line.bottom - line.top;
  if (!(width > 0 && width <= maxWidthPx) || !(height >= X_CONTEXT.connector.minHeightPx) || !(avatar.right > avatar.left) || !(avatar.bottom > avatar.top)) return false;
  const x = (line.left + line.right) / 2;
  return x >= avatar.left && x <= avatar.right;
}

/**
 * 一条细线是不是串帖连接线、在头像的哪一边：竖着的细线（宽不超过几像素），水平位置落在头像的范围里，
 * 整条在头像上面或下面。都不是返回 undefined。
 */
export function connectorSide(line: XBox, avatar: XBox): 'above' | 'below' | undefined {
  const c = X_CONTEXT.connector;
  if (!inColumn(line, avatar, c.maxWidthPx)) return undefined;
  if (line.bottom <= avatar.top + c.slackPx) return 'above';
  if (line.top >= avatar.bottom - c.slackPx) return 'below';
  return undefined;
}

/**
 * 一条细线在头像的上面、下面各有没有一段（DECISIONS §122）。和 connectorSide 的区别：线可以从头像后面穿过去
 * （用伪元素、边线、背景画的连接线常常是整条的）——露在头像上面 / 下面的那一段够长（spanMinPx）才算那一边有：
 * 头像外面套的一圈边框只比头像大出一点，不算。
 * maxWidthPx 默认是连接线的宽度上限；看"那个位置上有没有认不出的东西"时传宽一些的。
 */
export function connectorParts(line: XBox, avatar: XBox, maxWidthPx: number = X_CONTEXT.connector.maxWidthPx): { above: boolean; below: boolean } {
  const c = X_CONTEXT.connector;
  if (!inColumn(line, avatar, maxWidthPx)) return { above: false, below: false };
  if (line.bottom <= avatar.top + c.slackPx) return { above: true, below: false };
  if (line.top >= avatar.bottom - c.slackPx) return { above: false, below: true };
  return { above: avatar.top - line.top >= c.spanMinPx, below: line.bottom - avatar.bottom >= c.spanMinPx };
}

// ── 相邻卡片的连接线互相补足（DECISIONS §122）──

/** 页面脚本对一张卡片量出来的：自己的头像上方 / 下方有没有连接线（卡片里面、那一格的包装层、和相邻卡片之间的空当都看过） */
export interface XConnectorProbe {
  /** true = 测到了；false = 看得出来，没有；null = 看不出来 */
  above: boolean | null;
  below: boolean | null;
  /** above 为 null 的原因 */
  aboveDoubt: XConnectorDoubt | '';
  /** 和上一张卡片在时间线上紧挨着（中间没有别的卡片、"显示更多"之类） */
  adjacentToPrev: boolean;
}

export interface XConnectorView {
  above: boolean | null;
  below: boolean | null;
  borrowedAbove: boolean;
  borrowedBelow: boolean;
  doubt: XConnectorDoubt | '';
}

/**
 * 连接线连着两张卡片：一头测到了，另一头就也算有。按页面顺序给出每张卡片量出来的结果，返回对过账的。
 * - 上一张紧挨着、它的头像下方有连接线 → 这一张的上方算有（borrowedAbove）；反过来，这一张上方有线 → 上一张的下方算有（borrowedBelow）。
 *   只拿"量出来的"去补，不拿补出来的再去补别人（不会一路传下去）。
 * - 这一张自己没测到，紧挨着的上一张又看不出下方有没有线 → 这一张的上方算"看不出来"，不算"没有"。
 * - 不紧挨着（中间隔着别的东西，或上一张没渲染）→ 只凭自己量的。
 */
export function reconcileXConnectors(cards: readonly XConnectorProbe[]): XConnectorView[] {
  return cards.map((c, i) => {
    const prev = c.adjacentToPrev ? cards[i - 1] : undefined;
    const next = cards[i + 1]?.adjacentToPrev ? cards[i + 1] : undefined;
    const v: XConnectorView = { above: c.above, below: c.below, borrowedAbove: false, borrowedBelow: false, doubt: c.above === null ? c.aboveDoubt || 'avatar' : '' };
    if (v.above !== true && prev) {
      if (prev.below === true) {
        v.above = true;
        v.borrowedAbove = true;
        v.doubt = '';
      } else if (prev.below === null && v.above === false) {
        v.above = null;
        v.doubt = 'neighbor';
      }
    }
    if (v.below !== true && next) {
      if (next.above === true) {
        v.below = true;
        v.borrowedBelow = true;
      } else if (next.above === null && v.below === false) v.below = null;
    }
    return v;
  });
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

/** 这一页是不是首页时间线（见 X_CONTEXT.timelinePaths） */
export function isXTimelineUrl(href: string, prefixes: readonly string[]): boolean {
  const path = xPath(href, prefixes);
  return path !== undefined && (X_CONTEXT.timelinePaths as readonly string[]).includes(path);
}

/** 徽章、解读、预览、藏广告工作的页面（DECISIONS §133）：首页时间线，或一条帖子自己的页面 */
export type XPage =
  | { kind: 'home' }
  /** id = 网址里的那条帖子；viewer = 点开图片 / 视频的看图层（…/photo/1）：右边那一栏就是这条帖子的帖子页，底下还盖着原来那一页 */
  | { kind: 'post'; id: string; viewer: boolean };

/** 网址 → 是哪一种页面；别的页面（搜索、个人主页、书签、帖子的"查看引用"列表）返回 undefined */
export function xPageOf(href: string, prefixes: readonly string[]): XPage | undefined {
  if (isXTimelineUrl(href, prefixes)) return { kind: 'home' };
  const path = xPath(href, prefixes);
  const m = path === undefined ? null : /^[A-Za-z0-9_]{1,15}\/status\/(\d{5,25})(\/(?:photo|video)\/\d{1,2})?$/.exec(path);
  return m?.[1] ? { kind: 'post', id: m[1], viewer: !!m[2] } : undefined;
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

/** 帖子链接 → 发帖人的用户名（不带 @）。作者栏认不出来时，靠它知道这条是谁发的；别的链接返回 undefined */
export function xStatusHandleFromHref(href: string, prefixes: readonly string[]): string | undefined {
  const path = xPath(href, prefixes);
  const handle = path === undefined ? undefined : /^([A-Za-z0-9_]{1,15})\/status\/\d{5,25}$/.exec(path)?.[1];
  return handle !== undefined && !NOT_A_HANDLE.has(handle.toLowerCase()) ? handle : undefined;
}

/** 帖子链接或它的子页（<用户>/status/<ID>/photo/1 之类）→ 帖子 ID：用来看卡片里的链接是不是指向另一条帖子（引用的原帖） */
export function xStatusIdFromAnyHref(href: string, prefixes: readonly string[]): string | undefined {
  const path = xPath(href, prefixes);
  return path === undefined ? undefined : /^[A-Za-z0-9_]{1,15}\/status\/(\d{5,25})(?:\/|$)/.exec(path)?.[1];
}

/** 检查结果里写链接用：只说是哪一类，不带用户名和帖子 ID */
export function xLinkKind(href: string, prefixes: readonly string[]): '主页' | '帖子' | '帖子的子页' | 'X 的其他页' | '站外' {
  const path = xPath(href, prefixes);
  if (path === undefined) return '站外';
  if (xStatusIdFromHref(href, prefixes)) return '帖子';
  if (/^[A-Za-z0-9_]{1,15}\/status\/\d/.test(path)) return '帖子的子页';
  return xHandleFromHref(href, prefixes) ? '主页' : 'X 的其他页';
}

// ── 帖子页上一张卡片在哪儿（DECISIONS §133）──

/** 主帖在列表里的位置（相对列表顶端，像素）；end = 回复区到哪儿为止（后面那一段有自己的标题，不是回复），没有就是没见到 */
export interface XFocalSpot {
  top: number;
  end?: number;
}

/**
 * 一张卡片在主帖下面的回复区里吗：在主帖之下、又在回复区结束之前。top = 这张卡片相对同一个列表顶端的位置。
 * 主帖滚出去、被 X 拿掉之后靠记下来的位置认，所以比的是位置，不是页面上还剩哪几张。
 */
export const xInReplies = (top: number, spot: XFocalSpot | undefined): boolean => !!spot && top > spot.top && (spot.end === undefined || top < spot.end);

// ── 串帖里带上哪几条 ──

/** 时间线上按页面顺序排的一张卡片（只有判定相邻要用的几样） */
export interface XThreadCard {
  /** 作者的用户名（不带 @）；没读到是空字符串 */
  handle: string;
  connectorAbove: boolean;
  connectorBelow: boolean;
  /** 和上一张卡片在时间线上紧挨着（中间没有"显示更多"之类别的东西） */
  adjacentToPrev: boolean;
  /** 帖子页上直接回复主帖的（X 不画线）：主帖是第几张；主帖现在不在页面上时是 null */
  focal?: number | null;
}

/** 第 index 张接在哪一张下面：直接回复主帖的是主帖，别的是上面用连接线连着的那一张；没有、或不在页面上返回 undefined */
export function xParentOf(cards: readonly XThreadCard[], index: number): number | undefined {
  const me = cards[index];
  if (me?.focal !== undefined) return me.focal ?? undefined;
  return xLinked(cards[index - 1], me) ? index - 1 : undefined;
}

/** 两张卡片是不是用连接线连着：紧挨着，而且上面那张的头像下方有线、或下面那张的头像上方有线（一头测到就算，DECISIONS §122） */
export function xLinked(upper: XThreadCard | undefined, lower: XThreadCard | undefined): boolean {
  return !!upper && !!lower && lower.adjacentToPrev && (upper.connectorBelow || lower.connectorAbove);
}

/**
 * 上面连着的那一条是谁发的（DECISIONS §130）：和这一条同一个作者（用户名不分大小写）/ 别人。
 * 两张没有连着（没渲染、隔着"显示更多"、没有连接线），或有一边没读到用户名 → null，不猜。
 */
export function xAboveAuthor(prev: XThreadCard | undefined, me: XThreadCard): XAboveAuthor | null {
  if (!prev?.handle || !me.handle || !xLinked(prev, me)) return null;
  return prev.handle.toLowerCase() === me.handle.toLowerCase() ? 'same' : 'other';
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
  const same = (i: number): boolean => !!me.handle && cards[i]?.handle.toLowerCase() === me.handle.toLowerCase();
  if (me.connectorAbove || me.focal !== undefined) {
    const parent = xParentOf(cards, index);
    if (parent === undefined) pick.parentMissing = true;
    else {
      pick.parent = parent;
      // 再往上：上一条也是同一作者时才接着找（"同一作者相邻的"）
      for (let i = same(parent) ? xParentOf(cards, parent) : undefined; i !== undefined && same(i) && pick.before.length < X_CONTEXT.maxThreadEachSide; i = xParentOf(cards, i)) pick.before.unshift(i);
    }
  }
  // 往下：接在这一条、或接在已经带上的某一条下面的，同一作者的（时间线上就是一条接一条连着的；主帖下面还有不画线、直接接着写的几条）
  if (me.connectorBelow) {
    const chain = new Set([index]);
    pick.nextMissing = true;
    for (let i = index + 1; i < cards.length; i++) {
      const parent = xParentOf(cards, i);
      if (parent === index) pick.nextMissing = false;
      if (parent === undefined || !chain.has(parent) || !same(i) || pick.after.length >= X_CONTEXT.maxThreadEachSide) continue;
      chain.add(i);
      pick.after.push(i);
    }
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
  /** 帖子自己的类型（转帖卡片：里面那一条的） */
  kind: XCardKind;
  post: XPostText;
  /** 外层是转帖（DECISIONS §127） */
  repost: boolean;
  /** 转发者（转发提示行里的那个人）；不是转帖、或没读到名字和用户名就没有 */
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
    repost: r.repost === true,
    ...(r.repost === true && reposter && (reposter.name || reposter.handle) ? { reposter } : {}),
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
  if (input.repost && !input.reposter) gaps.push('这是一条转帖，但没读到是谁转发的');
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

/** 后台给页面脚本的回答。deep = 这一次是「重新解读」（深挖：同一个模型，思考强度更高） */
export type XInterpretReply =
  | { ok: true; lines: XInterpretation; gaps: string[]; model: string; deep: boolean; usd: number; estimatedPrice: boolean }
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
        deep: r.deep === true,
        usd: typeof r.usd === 'number' && Number.isFinite(r.usd) && r.usd >= 0 ? r.usd : 0,
        estimatedPrice: r.estimatedPrice === true,
      };
    }
  }
  const message = oneLine(r.message, 300) || '后台没有应答';
  const hint = oneLine(r.hint, 300);
  return { ok: false, message, ...(hint ? { hint } : {}) };
}

/** 解读结果下面那行小字：用的模型（深挖的注明）、花费、没有联网核实 */
export function xCostNote(r: { model: string; usd: number; estimatedPrice: boolean; deep?: boolean }): string {
  const usd = r.usd < 0.01 ? `$${r.usd.toFixed(4)}` : `$${r.usd.toFixed(3)}`;
  return `${r.model || '大模型'}${r.deep ? ' · 深挖（思考强度 high）' : ''} · ${r.estimatedPrice ? '约 ' : ''}${usd}${r.estimatedPrice ? '（模型不在价格表里，按最贵一档估）' : ''} · 只凭上面读到的文字，没有联网核实`;
}

// ── 检查 X 页面（2026-12-22 新增，见 DECISIONS §120）──
// 徽章不出现时按用户定的规则是静默的，登录后的 X 页面开发时又打不开：设置页的「检查 X 页面」让页面脚本数一遍
// "找到几张卡片、每一步认出了几张、卡在哪一步"，外加几张卡片的结构摘要（只有标签、属性名和几样结构标记，文字只写字数）。
// 2026-12-22 用户发回的检查结果（DECISIONS §121）：真实页面上卡片不带任何 data-testid、也没有 <time>——认法改成只看结构之后，
// 转发 / 回复 / 引用 / 串帖在这一版页面上长什么样还没见过，所以检查结果里多数几样结构信号，并给出几张"长得不一样"的卡片的摘要。

/** 转帖卡片里面那一条自己的徽章可能是哪几种 */
export type XDualKind = Exclude<XCardKind, 'standalone'>;
export const X_DUAL_KINDS: readonly XDualKind[] = ['reply', 'quote', 'thread-middle', 'thread-tail', 'unknown'];

/** 「引用」可以叠加在哪几种上 */
export type XQuotedKind = 'reply' | 'thread-middle' | 'thread-tail';
export const X_QUOTED_KINDS: readonly XQuotedKind[] = ['reply', 'thread-middle', 'thread-tail'];

/** 页面脚本数出来的东西：全是个数，没有帖子内容 */
export interface XDiagReport {
  /** 设置里开着 */
  enabled: boolean;
  /** 这一页是首页时间线，或一条帖子自己的页面（DECISIONS §133） */
  timeline: boolean;
  /** 帖子页上的明细；首页时间线上是 null。focal = 认出了主帖；replies = 主帖下面回复区里的几张；direct = 其中没有连接线、按位置算直接回复主帖的几张 */
  post: { focal: boolean; replies: number; direct: XAboveCounts } | null;
  /** 页面上的帖子卡片一共多少张（最外层的 <article>） */
  articles: number;
  /** 其中里面还套着一层 <article> 的（真实页面上的转帖和引用，DECISIONS §127） */
  nested: number;
  /** 其中带着 X 的卡片标记（data-testid="tweet"）的 */
  marked: number;
  /** 读出了骨架（知道作者、找到了放徽章的位置）的 */
  read: number;
  /** 页面上现在有多少个 TubeMuse 的徽章块 */
  badges: number;
  /** 读不出骨架的原因 */
  missing: { author: number; anchor: number; error: number };
  /** 作者是怎么认出来的：X 的作者栏标记 / 退到帖子链接 */
  author: { mark: number; link: number };
  /** 徽章放在哪儿：操作栏（role=group）上方 / 靠回复、转帖、喜欢按钮认出的操作栏上方 / 认不出操作栏，放在卡片内容的末尾 */
  anchor: { group: number; buttons: number; column: number };
  /** 各种类型各几张（转帖卡片按里面那一条算） */
  kinds: Record<XCardKind, number>;
  /** 转帖卡片里带着不止一个徽章的：里面那一条各是什么（DECISIONS §127） */
  dual: Record<XDualKind, number>;
  /** 「引用」叠加在回复 / 串帖旁边的各几张（DECISIONS §132） */
  quoted: Record<XQuotedKind, number>;
  /** 头像上方有没有连接线看不出来的张数（没找到头像、那个位置上有认不出的东西、上一张看不出来） */
  noAvatar: number;
  /** 没找到正文块的张数（只发图的帖子本来就没有；多数卡片都没有就是正文认不出来了） */
  noText: number;
  /** 读出骨架的卡片里，各样结构信号各出现在几张上 */
  signals: { repost: number; reply: number; quote: number; above: number; below: number; stray: number };
  /**
   * 连接线的明细（DECISIONS §122）：和上一张卡片紧挨着的几张；上方 / 下方的连接是靠相邻卡片对出来的各几张；
   * 看不出来的原因各几张；连接线是怎么画的各几张（卡片里的细块 / 边线 / 渐变背景 / 伪元素 / 画在卡片外面）；
   * both = 上下都连着的、up = 只有上面连着的（下面没有或看不出来），各按上面那一条是谁发的分（DECISIONS §130、§132）
   */
  connectors: { adjacent: number; borrowedAbove: number; borrowedBelow: number; both: XAboveCounts; up: XAboveCounts; doubt: Record<XConnectorDoubt, number>; drawn: Record<XConnectorDrawn, number> };
  /** 隐藏广告帖（DECISIONS §131）：藏了几张、只满足一条没藏的几张 */
  ads: XAdCounts;
  /** 这个标签页里往页面上放徽章时出过几次错，最近一次的错误（浏览器给的错误名和说明，不含页面内容） */
  placeErrors: number;
  lastError: string;
  /** 几张卡片的结构摘要（读不出来的、结构不一样的优先）；不含帖子的文字、用户名、链接 */
  sample: string;
}

/** 按上面连着的那一条是谁发的数 */
export type XAboveCounts = Record<XAboveAuthor | 'unknown', number>;

/** 连接线的画法：细的块（空的或不空的）/ 一个块的左右边线 / 头像栏那么宽的块上的渐变背景 / 伪元素 / 画在卡片外面（那一格的包装层、两张卡片之间） */
export type XConnectorDrawn = 'block' | 'border' | 'gradient' | 'pseudo' | 'outside';
const DRAWN: readonly XConnectorDrawn[] = ['block', 'border', 'gradient', 'pseudo', 'outside'];
const DOUBTS: readonly XConnectorDoubt[] = ['avatar', 'suspect', 'neighbor'];

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(Math.floor(v), 9999) : 0);

/** 页面脚本交来的检查结果当不可信输入校验；不像样的返回 undefined */
export function sanitizeXDiagReport(raw: unknown): XDiagReport | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.enabled !== 'boolean' || typeof r.timeline !== 'boolean') return undefined;
  const group = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
  const missing = group(r.missing);
  const author = group(r.author);
  const anchor = group(r.anchor);
  const kinds = group(r.kinds);
  const dual = group(r.dual);
  const signals = group(r.signals);
  const connectors = group(r.connectors);
  const quoted = group(r.quoted);
  const above = (v: unknown): XAboveCounts => {
    const g = group(v);
    return { same: count(g.same), other: count(g.other), unknown: count(g.unknown) };
  };
  const doubt = group(connectors.doubt);
  const drawn = group(connectors.drawn);
  const ads = group(r.ads);
  const post = group(r.post);
  return {
    enabled: r.enabled,
    timeline: r.timeline,
    post: r.post && typeof r.post === 'object' ? { focal: post.focal === true, replies: count(post.replies), direct: above(post.direct) } : null,
    articles: count(r.articles),
    nested: count(r.nested),
    marked: count(r.marked),
    read: count(r.read),
    badges: count(r.badges),
    missing: { author: count(missing.author), anchor: count(missing.anchor), error: count(missing.error) },
    author: { mark: count(author.mark), link: count(author.link) },
    anchor: { group: count(anchor.group), buttons: count(anchor.buttons), column: count(anchor.column) },
    kinds: Object.fromEntries(KINDS.map((k) => [k, count(kinds[k])])) as Record<XCardKind, number>,
    dual: Object.fromEntries(X_DUAL_KINDS.map((k) => [k, count(dual[k])])) as Record<XDualKind, number>,
    quoted: Object.fromEntries(X_QUOTED_KINDS.map((k) => [k, count(quoted[k])])) as Record<XQuotedKind, number>,
    noAvatar: count(r.noAvatar),
    noText: count(r.noText),
    signals: { repost: count(signals.repost), reply: count(signals.reply), quote: count(signals.quote), above: count(signals.above), below: count(signals.below), stray: count(signals.stray) },
    connectors: {
      adjacent: count(connectors.adjacent),
      borrowedAbove: count(connectors.borrowedAbove),
      borrowedBelow: count(connectors.borrowedBelow),
      both: above(connectors.both),
      up: above(connectors.up),
      doubt: Object.fromEntries(DOUBTS.map((k) => [k, count(doubt[k])])) as Record<XConnectorDoubt, number>,
      drawn: Object.fromEntries(DRAWN.map((k) => [k, count(drawn[k])])) as Record<XConnectorDrawn, number>,
    },
    ads: { on: ads.on === true, hidden: count(ads.hidden), total: count(ads.total), shown: count(ads.shown), linkless: count(ads.linkless), labelled: count(ads.labelled) },
    placeErrors: count(r.placeErrors),
    lastError: typeof r.lastError === 'string' ? wellFormed(clip(r.lastError.replace(/\s+/g, ' '), 200)) : '',
    sample: typeof r.sample === 'string' ? wellFormed(clip(r.sample, X_CONTEXT.diagSampleChars)) : '',
  };
}

/** 检查结果 → 一句结论（卡在哪一步、该怎么办）和几行明细 */
export function xDiagSummary(d: XDiagReport): { ok: boolean; verdict: string; lines: string[] } {
  const lines: string[] = [];
  if (!d.enabled) return { ok: false, verdict: 'X 上下文解读在设置里关着（上面的勾没打）：页面脚本什么都不读，所以没有徽章。', lines };
  if (!d.timeline) return { ok: false, verdict: '那个标签页现在不在首页时间线（x.com/home）上，也不在某一条帖子的页面上：徽章只加在这两种页面。', lines };
  const failed = d.missing.author + d.missing.anchor + d.missing.error;
  if (d.post) {
    const n = d.post.direct;
    lines.push(
      `这一页是帖子页：${d.post.focal ? '认出了主帖' : '现在页面上没有认出主帖（可能滚出去了）'}；主帖下面回复区里的 ${d.post.replies} 张，其中没有连接线、按位置算直接回复主帖的 ${n.same + n.other + n.unknown} 张` +
        `（主帖作者自己接着写的 ${n.same} 张，算串帖；别人的 ${n.other} 张、认不出主帖是谁发的 ${n.unknown} 张，都算回复）`,
    );
  }
  lines.push(`页面上的帖子卡片（<article>）：${d.articles} 张，其中带 X 的卡片标记的 ${d.marked} 张、里面还套着一层 <article> 的 ${d.nested} 张`);
  lines.push(`读出骨架的：${d.read} 张；读不出的：${failed} 张（认不出作者 ${d.missing.author}、找不到放徽章的位置 ${d.missing.anchor}、读的时候出错 ${d.missing.error}）`);
  lines.push(`作者怎么认的：X 的作者栏标记 ${d.author.mark} 张，帖子链接 ${d.author.link} 张`);
  lines.push(`徽章放在哪儿：操作栏上方 ${d.anchor.group} 张，靠按钮认出的操作栏上方 ${d.anchor.buttons} 张，卡片内容末尾 ${d.anchor.column} 张`);
  lines.push(`类型（转帖按里面那一条算）：${KINDS.map((k) => `${X_KIND_LABEL[k]} ${d.kinds[k]}`).join('、')}；看不出头像上方有没有连接线的 ${d.noAvatar} 张，没找到正文的 ${d.noText} 张`);
  const dual = X_DUAL_KINDS.reduce((n, k) => n + d.dual[k], 0);
  lines.push(`转帖：${d.signals.repost} 张，其中带两个或三个徽章的 ${dual} 张（${X_DUAL_KINDS.map((k) => `${X_REPOST_LABEL} + ${X_KIND_LABEL[k]} ${d.dual[k]}`).join('、')}），只有「${X_REPOST_LABEL}」的 ${Math.max(0, d.signals.repost - dual)} 张`);
  const quoted = X_QUOTED_KINDS.reduce((n, k) => n + d.quoted[k], 0);
  lines.push(`「${X_KIND_LABEL.quote}」和别的徽章并排的 ${quoted} 张（${X_QUOTED_KINDS.map((k) => `${X_KIND_LABEL[k]} + ${X_KIND_LABEL.quote} ${d.quoted[k]}`).join('、')}）`);
  lines.push(`结构信号：转发提示行 ${d.signals.repost} 张、回复对象行 ${d.signals.reply} 张、引用卡片 ${d.signals.quote} 张、头像上方连接线 ${d.signals.above} 张、下方连接线 ${d.signals.below} 张、认不出的提示行 ${d.signals.stray} 张`);
  const k = d.connectors;
  lines.push(
    `连接线：和上一张卡片紧挨着的 ${k.adjacent} 张；上方的连接靠上一张卡片对出来的 ${k.borrowedAbove} 张，下方的连接靠下一张对出来的 ${k.borrowedBelow} 张；` +
      `看不出来的原因：没找到头像 ${k.doubt.avatar} 张、那个位置上有认不出的东西 ${k.doubt.suspect} 张、上一张看不出来 ${k.doubt.neighbor} 张`,
  );
  lines.push(`上下都连着的 ${k.both.same + k.both.other + k.both.unknown} 张：上面那一条是同一作者的 ${k.both.same} 张（算串帖中段），是别人的 ${k.both.other} 张、认不出是谁的 ${k.both.unknown} 张（都算回复）`);
  lines.push(`只有上面连着的 ${k.up.same + k.up.other + k.up.unknown} 张：上面那一条是同一作者的 ${k.up.same} 张（算串帖续帖），是别人的 ${k.up.other} 张、认不出是谁的 ${k.up.unknown} 张（都算回复）`);
  lines.push(`连接线怎么画的：卡片里的细块 ${k.drawn.block} 张、块的边线 ${k.drawn.border} 张、渐变背景 ${k.drawn.gradient} 张、伪元素 ${k.drawn.pseudo} 张、画在卡片外面 ${k.drawn.outside} 张`);
  lines.push(xAdLine(d.ads));
  lines.push(`页面上现有的徽章：${d.badges} 个；放徽章时出错 ${d.placeErrors} 次${d.lastError ? `（最近一次：${d.lastError}）` : ''}`);
  if (d.articles === 0) return { ok: false, verdict: '页面上一张帖子卡片都没找到：时间线还没加载出来（等它出来再点一次），或者 X 不再用 <article> 包帖子了。', lines };
  const hid = d.ads.hidden ? `；藏了 ${d.ads.hidden} 张广告帖` : '';
  if (d.ads.hidden === d.articles) return { ok: true, verdict: `这一页现在只有广告：${d.articles} 张卡片都是广告帖，都藏了。往下滚出别的帖子后再点一次。`, lines };
  if (d.read === 0) {
    const why = d.missing.error ? '读卡片的时候出错了' : d.missing.author >= d.missing.anchor ? '认不出作者（作者栏的标记和帖子链接都没找到）' : '找不到放徽章的位置（操作栏和头像都没认出来）';
    return { ok: false, verdict: `找到了 ${d.articles} 张卡片，但一张都读不出骨架——${why}。X 的页面结构和 TubeMuse 认的对不上，把下面这份结果发给开发者。`, lines };
  }
  if (d.badges === 0) {
    const why = d.placeErrors ? '往页面上放的时候出错了' : '多半是放上去之后被 X 的页面拿掉了';
    return { ok: false, verdict: `读出了 ${d.read} 张卡片，但页面上一个徽章都没留住：${why}。把下面这份结果发给开发者。`, lines };
  }
  const tail = `${failed ? `；另有 ${failed} 张读不出骨架（广告之外还有的话，把下面这份结果发给开发者）` : ''}${hid}`;
  // 多数卡片判定不了：结构信号认不全，徽章有了但没用
  if (d.kinds.unknown * 2 > d.read) return { ok: false, verdict: `这一页有 ${d.badges} 个徽章，但 ${d.read} 张里有 ${d.kinds.unknown} 张判定不了（未知）${tail}：X 的页面结构和 TubeMuse 认的对不全，把下面这份结果发给开发者。`, lines };
  const fallback = d.anchor.buttons + d.anchor.column;
  if (fallback) return { ok: true, verdict: `这一页有 ${d.badges} 个徽章，其中 ${fallback} 张的操作栏是靠备用办法认出来的（X 的标记和原先认的不一样了）${tail}。能用，但最好把下面这份结果发给开发者对一下。`, lines };
  return { ok: true, verdict: `正常：这一页有 ${d.badges} 个徽章${tail}。徽章的类型和你看到的对不上时（比如转帖的标成了独立帖），把下面这份结果发给开发者。`, lines };
}

/** 整份检查结果的文字（给你复制） */
export function xDiagText(d: XDiagReport, version: string): string {
  const s = xDiagSummary(d);
  return [`TubeMuse ${version}「X 上下文解读」检查结果（不含帖子的文字、用户名和链接）`, s.verdict, ...s.lines, ...(d.sample ? ['', '卡片的结构摘要：', d.sample] : [])].join('\n');
}
