// 「Muse」页（2026-12-21 新增，见 DECISIONS §115）：Muse 网页版（muse.ai）的聊天列表——主聊天和各个旁聊，各自的更新日期与最后一条消息。
// 纯逻辑，页面脚本、扩展后台与侧边栏共用。数据全部来自页面脚本在你开着 muse.ai 时从页面上读到的东西（左侧栏的列表、
// 鼠标停上去时显示的日期、当前打开的这个聊天里最后一条消息），当不可信输入逐项校验后记在本机；不调 Muse 的接口。
// 和「问 muse」（core/muse.ts：把正在看的视频整理成咨询包，由你自己粘贴）是两回事。

import { MUSE_CHATS } from '../config/defaults';
import { MUSE_APP_BASE, MUSE_PAGES } from '../config/endpoints';
import { cleanText } from './collection';
import { wellFormed } from './text';
import { dayKey } from './time';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const MUSE_CHATS_MSG = {
  /** 侧边栏 → 页面脚本：这一页现在读到了什么 */
  getState: 'tubemuse:muse-chats:get-state',
  /** 页面脚本 → 侧边栏：读到的东西变了 */
  state: 'tubemuse:muse-chats:state',
  /** 页面脚本 → 扩展后台：这一页上读到的聊天列表 / 当前聊天的最后一条（后台校验后记在本机） */
  snapshot: 'tubemuse:muse-chats:snapshot',
  /** 侧边栏 → 页面脚本：要一份页面结构的摘要（只有标签和属性名，不含聊天内容），读不到东西时用来排查 */
  diag: 'tubemuse:muse-chats:diag',
} as const;

/** 主聊天在本机的键（它的网址是站点首页或 /thread/main，没有会话 ID） */
export const MUSE_MAIN_ID = 'main';
export const MUSE_MAIN_TITLE = '主聊天';

// ── 会话 ID 与链接 ──

/** 会话 ID：网址 /thread/<ID> 里的那一段（实际是 UUID；这里只要求是一段不含斜杠的字母数字，Muse 换写法时不至于全认不出） */
const CHAT_ID = /^[0-9A-Za-z][0-9A-Za-z_-]{5,79}$/;
/** /thread/ 后面这几个词不是会话：new 是还没发出第一条消息的新旁聊 */
const NOT_CHAT = new Set(['new', 'draft']);

export function isMuseChatId(x: unknown): x is string {
  return typeof x === 'string' && (x === MUSE_MAIN_ID || (CHAT_ID.test(x) && !NOT_CHAT.has(x)));
}

/** 网址在 Muse 网页版站内时，去掉站点那一段剩下的路径（不在站内时 undefined） */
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
  const page = MUSE_PAGES.find((p) => plain.startsWith(p));
  return page === undefined ? undefined : plain.slice(page.length);
}

export const isMuseSite = (url: string): boolean => sitePath(url) !== undefined;

/** 聊天页的网址 → 会话 ID：站点首页和 /thread/main 是主聊天，/thread/<ID> 是旁聊；别的页面（资源库、设置、新旁聊的草稿）undefined */
export function museChatIdFromUrl(url: string): string | undefined {
  const path = sitePath(url)?.replace(/\/+$/, '');
  if (path === undefined) return undefined;
  if (path === '' || path === `thread/${MUSE_MAIN_ID}`) return MUSE_MAIN_ID;
  const id = /^thread\/([^/]+)$/.exec(path)?.[1];
  return id !== undefined && id !== MUSE_MAIN_ID && isMuseChatId(id) ? id : undefined;
}

/** 这个聊天的网址（在「Muse」页点一下打开它） */
export const museChatUrl = (id: string): string => (id === MUSE_MAIN_ID ? MUSE_APP_BASE : `${MUSE_APP_BASE}thread/${id}`);

// ── 页面上的日期 ──

export interface MuseDate {
  /** 本机日期 YYYY-MM-DD */
  day: string;
  /** 知道大致时刻时（"5 分钟前"、带时间戳的 <time>） */
  at?: number;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');
const keyOf = (y: number, m: number, d: number): string => `${y}-${pad2(m)}-${pad2(d)}`;
/** 公历上真有这一天 */
function validDay(y: number, m: number, d: number): boolean {
  if (!(y >= 2000 && y <= 2200 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return false;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}
/** 日期键往前 / 往后挪几天（按公历算，不经过时区） */
function shiftDay(key: string, delta: number): string {
  const [y, m, d] = key.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}
const weekdayOf = (key: string): number => new Date(`${key}T00:00:00Z`).getUTCDay();

const EN_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const EN_WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const ZH_WEEKDAYS = '日一二三四五六';
/** 一天里的时刻："14:05"、"下午 2:05"、"2:05 PM" */
const CLOCK = String.raw`(?:(?:上午|下午|凌晨|早上|中午|晚上|午前|午後)\s?)?\d{1,2}[:：]\d{2}(?:\s?[ap]\.?m\.?)?`;
const CLOCK_ONLY = new RegExp(`^${CLOCK}$`, 'i');
const WITH_CLOCK = new RegExp(`^(.+?)[\\s,，]*(?:at\\s)?${CLOCK}$`, 'i');

/** 没写年份的"12月14日"：取不晚于今天的最近那一次 */
function recentMonthDay(m: number, d: number, today: string): string | undefined {
  const y = Number(today.slice(0, 4));
  for (let back = 0; back <= 8; back++) {
    if (!validDay(y - back, m, d)) continue;
    const key = keyOf(y - back, m, d);
    if (key <= today) return key;
  }
  return undefined;
}

/** 写了年份的日期：不该在将来（留一天给时区差） */
function pastDay(y: number, m: number, d: number, today: string): string | undefined {
  if (!validDay(y, m, d)) return undefined;
  const key = keyOf(y, m, d);
  return key <= shiftDay(today, 1) ? key : undefined;
}

/**
 * Muse 左侧栏一行上显示的日期 / 时间（鼠标停上去时出现的"12月14日"那一类；今天的可能是"14:05""今天""刚刚"，更早的可能带年份）→ 本机日期。
 * 整段文字就是一个日期才认（标题里碰巧带日期的不算）；认不出来就是 undefined，不猜。
 */
export function parseMuseDate(text: unknown, now: number, timeZone: string): MuseDate | undefined {
  if (typeof text !== 'string') return undefined;
  const s = text.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!s || s.length > 40) return undefined;
  const today = dayKey(now, timeZone);
  const ago = (ms: number): MuseDate => ({ day: dayKey(now - ms, timeZone), at: now - ms });
  let m: RegExpExecArray | null;

  if (/^(刚刚|刚才|剛剛|剛才|just now|now|たった今)$/.test(s)) return { day: today, at: now };
  if ((m = /^(\d{1,3}) ?(秒|分钟|分鐘|分|小时|小時|个小时|個小時|時間)前$/.exec(s)) || (m = /^(\d{1,3}) ?(s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?)(?: ago)?$/.exec(s))) {
    const n = Number(m[1]);
    const unit = m[2] ?? '';
    const ms = /^(秒|s)/.test(unit) ? 1000 : /^(分|m)/.test(unit) ? MINUTE : HOUR;
    return ago(n * ms);
  }
  if ((m = /^(\d{1,3}) ?(?:天前|日前|d(?: ago)?|days?(?: ago)?)$/.exec(s))) return { day: shiftDay(today, -Number(m[1])) };
  if ((m = /^(\d{1,2}) ?(?:周前|週前|星期前|个星期前|個星期前|w(?: ago)?|wks?(?: ago)?|weeks?(?: ago)?)$/.exec(s))) return { day: shiftDay(today, -7 * Number(m[1])) };
  if (CLOCK_ONLY.test(s)) return { day: today };

  // "今天 14:05""昨天下午 2:05""12月14日 14:05"：后面跟着的时刻不影响是哪一天
  const head = WITH_CLOCK.exec(s)?.[1]?.trim() ?? s;
  if (/^(今天|今日|本日|today)$/.test(head)) return { day: today };
  if (/^(昨天|昨日|yesterday)$/.test(head)) return { day: shiftDay(today, -1) };
  if (/^(前天|一昨日)$/.test(head)) return { day: shiftDay(today, -2) };

  // 星期几：不晚于昨天的最近那一个（今天的会写成时刻或"今天"）
  let wd = -1;
  if ((m = /^(?:周|週|星期|礼拜|禮拜)([日天一二三四五六])$/.exec(head))) wd = ZH_WEEKDAYS.indexOf(m[1] === '天' ? '日' : (m[1] ?? ''));
  else if ((m = /^(sun|mon|tue|wed|thu|fri|sat)(?:day|sday|nesday|rsday|urday|s|r|rs)?\.?$/.exec(head))) wd = EN_WEEKDAYS.indexOf(m[1] ?? '');
  if (wd >= 0) return { day: shiftDay(today, -(((weekdayOf(today) - wd + 6) % 7) + 1)) };

  let day: string | undefined;
  if ((m = /^(\d{4})年(\d{1,2})月(\d{1,2})日?$/.exec(head))) day = pastDay(Number(m[1]), Number(m[2]), Number(m[3]), today);
  else if ((m = /^(\d{1,2})月(\d{1,2})日?$/.exec(head))) day = recentMonthDay(Number(m[1]), Number(m[2]), today);
  else if ((m = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/.exec(head))) day = pastDay(Number(m[1]), Number(m[2]), Number(m[3]), today);
  else if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(head))) day = pastDay(Number(m[3]), Number(m[1]), Number(m[2]), today);
  else if ((m = /^(\d{1,2})[/-](\d{1,2})$/.exec(head))) day = recentMonthDay(Number(m[1]), Number(m[2]), today);
  else if ((m = /^([a-z]{3})[a-z]*\.? (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?$/.exec(head)) && EN_MONTHS.includes(m[1] ?? '')) {
    const mon = EN_MONTHS.indexOf(m[1] ?? '') + 1;
    day = m[3] ? pastDay(Number(m[3]), mon, Number(m[2]), today) : recentMonthDay(mon, Number(m[2]), today);
  } else if ((m = /^(\d{1,2})(?:st|nd|rd|th)? ([a-z]{3})[a-z]*\.?(?:,? (\d{4}))?$/.exec(head)) && EN_MONTHS.includes(m[2] ?? '')) {
    const mon = EN_MONTHS.indexOf(m[2] ?? '') + 1;
    day = m[3] ? pastDay(Number(m[3]), mon, Number(m[1]), today) : recentMonthDay(mon, Number(m[1]), today);
  }
  return day ? { day } : undefined;
}

/** <time datetime="…"> 里的时间戳：是个像样的时刻（不早于 2015 年、不在将来）才认 */
export function parseMuseTime(iso: unknown, now: number): number | undefined {
  if (typeof iso !== 'string' || iso.length > 40 || !/^\d{4}-\d{2}-\d{2}T/.test(iso)) return undefined;
  const t = Date.parse(iso);
  return Number.isFinite(t) && t >= Date.UTC(2015, 0, 1) && t <= now + 5 * MINUTE ? t : undefined;
}

// ── 消息 ──

export type MuseRole = 'user' | 'assistant' | 'system' | 'peer';
/** 最后一条消息是怎么认出来的：label 消息上给读屏软件的标注；attr 消息元素上的属性；layout 按页面布局找输入框上面的最后一块 */
export type MuseHow = 'label' | 'attr' | 'layout';
const ROLES: readonly MuseRole[] = ['user', 'assistant', 'system', 'peer'];
const HOWS: readonly MuseHow[] = ['label', 'attr', 'layout'];

/**
 * Muse 给每条消息写的读屏标注的开头（2026-12-21 从 muse.ai 公开的界面文案里查到的："用户消息：{消息}""助手消息：{消息}"等；
 * 简体、繁体、英文、日文几种界面语言都列上）
 */
const MESSAGE_LABELS: readonly [MuseRole, RegExp][] = [
  ['user', /^(?:用户消息|用戶訊息|user message|ユーザーメッセージ)\s*[:：]\s*/i],
  ['assistant', /^(?:助手消息|助理訊息|assistant 訊息|assistant message|アシスタントメッセージ)\s*[:：]\s*/i],
  ['system', /^(?:系统消息|系統訊息|system message|システムメッセージ)\s*[:：]\s*/i],
  ['peer', /^(?:来自 ?ta ?muse ?的消息|來自對方 ?muse ?的訊息|message from their muse|museからのメッセージ)\s*[:：]\s*/i],
];

/** 一段读屏标注是不是"某某消息：……"：是的话给出是谁说的、冒号后面的文字（可能为空：标注和正文分开写时） */
export function museMessageLabel(label: unknown): { role: MuseRole; text: string } | undefined {
  if (typeof label !== 'string') return undefined;
  const s = label.trimStart();
  for (const [role, re] of MESSAGE_LABELS) {
    const m = re.exec(s);
    if (m) return { role, text: s.slice(m[0].length).trim() };
  }
  return undefined;
}

/** 列表里那一行前面写谁说的 */
export const MUSE_ROLE_TEXT: Record<MuseRole, string> = { user: '你', assistant: 'Muse', system: '系统', peer: '对方的 Muse' };

/** 消息文字：保留换行（悬停时看全文要分段），去掉控制字符和多余的空白；超过上限时截断并标记 */
export function cleanMuseText(x: unknown, max: number = MUSE_CHATS.lastMaxChars): { text: string; cut: boolean } {
  if (typeof x !== 'string') return { text: '', cut: false };
  const s = wellFormed(x.slice(0, max * 4 + 1000))
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (s.length <= max && x.length <= max * 4 + 1000) return { text: s, cut: false };
  return { text: wellFormed(s.slice(0, max)).trimEnd(), cut: true };
}

/** 一行里显示的样子：换行并成空格 */
export const museOneLine = (text: string): string => text.replace(/\s*\n\s*/g, ' ').trim();

// ── 页面脚本交来的东西（不可信，逐项校验）──

/** 左侧栏里一个聊天那一行的原料 */
export interface MuseRowRaw {
  id: string;
  /** 链接里的几段文字（第一段是标题） */
  link: string[];
  /** 这一行里、链接外面的几段文字（日期可能在这里） */
  extra: string[];
  /** 这一行里 <time datetime> 的值 */
  time?: string;
  /** 链接的 aria-label / title */
  label?: string;
}

export interface MuseConversationRaw {
  id: string;
  text: string;
  cut?: boolean;
  role?: MuseRole;
  /** 最后一条消息上 <time datetime> 的值 */
  time?: string;
  /** 聊天里夹在消息之间的最后一个日期标记（"今天 14:05""12月14日"这种分隔行的文字，或它的 <time datetime>） */
  mark?: string;
  how: MuseHow;
}

export interface MuseSnapshot {
  /** 左侧栏里的旁聊，从上到下（左侧栏没显示出来时没有这一项） */
  rows?: MuseRowRaw[];
  /** 左侧栏的列表下面还有"显示更多" */
  more?: boolean;
  /** 当前打开的这个聊天、读稳了的最后一条消息 */
  conversation?: MuseConversationRaw;
  /** 亲眼看到这个聊天里刚多出一条新消息 */
  live?: string;
}

const strList = (x: unknown, maxItems: number, maxChars: number): string[] =>
  Array.isArray(x)
    ? x
        .slice(0, maxItems)
        .map((t) => cleanText(t, maxChars))
        .filter(Boolean)
    : [];

function parseRow(x: unknown): MuseRowRaw | undefined {
  const r = x as Partial<MuseRowRaw> | undefined;
  if (!r || typeof r !== 'object' || !isMuseChatId(r.id) || r.id === MUSE_MAIN_ID) return undefined;
  const label = cleanText(r.label, MUSE_CHATS.titleMaxChars);
  const time = typeof r.time === 'string' && r.time.length <= 40 ? r.time : undefined;
  return {
    id: r.id,
    link: strList(r.link, MUSE_CHATS.maxRowTexts, MUSE_CHATS.rowTextMaxChars),
    extra: strList(r.extra, MUSE_CHATS.maxRowTexts, MUSE_CHATS.rowTextMaxChars),
    ...(time ? { time } : {}),
    ...(label ? { label } : {}),
  };
}

function parseConversation(x: unknown): MuseConversationRaw | undefined {
  const c = x as Partial<MuseConversationRaw> | undefined;
  if (!c || typeof c !== 'object' || !isMuseChatId(c.id) || !HOWS.includes(c.how as MuseHow)) return undefined;
  const { text, cut } = cleanMuseText(c.text);
  if (!text) return undefined;
  const time = typeof c.time === 'string' && c.time.length <= 40 ? c.time : undefined;
  const mark = typeof c.mark === 'string' && c.mark.length <= 40 ? c.mark : undefined;
  return {
    id: c.id,
    text,
    how: c.how as MuseHow,
    ...(cut || c.cut === true ? { cut: true } : {}),
    ...(ROLES.includes(c.role as MuseRole) ? { role: c.role as MuseRole } : {}),
    ...(time ? { time } : {}),
    ...(mark ? { mark } : {}),
  };
}

/** 页面脚本交来的一份快照：认不出来的整份不要；里面认不出来的行、消息丢掉 */
export function parseMuseSnapshot(raw: unknown): MuseSnapshot | undefined {
  const s = raw as Partial<MuseSnapshot> | undefined;
  if (!s || typeof s !== 'object') return undefined;
  const out: MuseSnapshot = {};
  if (Array.isArray(s.rows)) {
    const seen = new Set<string>();
    const rows: MuseRowRaw[] = [];
    for (const x of s.rows.slice(0, MUSE_CHATS.maxRows)) {
      const row = parseRow(x);
      if (!row || seen.has(row.id)) continue;
      seen.add(row.id);
      rows.push(row);
    }
    if (rows.length) {
      out.rows = rows;
      if (s.more === true) out.more = true;
    }
  }
  const conversation = parseConversation(s.conversation);
  if (conversation) out.conversation = conversation;
  if (isMuseChatId(s.live)) out.live = s.live;
  return out.rows || out.conversation || out.live ? out : undefined;
}

/** 左侧栏一行 → 标题和日期：<time> 的时间戳最准；否则找整段就是一个日期的那段文字（第一段是标题，不当日期） */
export function readMuseRow(row: MuseRowRaw, now: number, timeZone: string): { title: string; date?: MuseDate } {
  let date: MuseDate | undefined;
  let dateIndex = -1;
  const texts = [...row.link, ...row.extra];
  for (let i = 1; i < texts.length && !date; i++) {
    date = parseMuseDate(texts[i], now, timeZone);
    if (date) dateIndex = i;
  }
  const at = parseMuseTime(row.time, now);
  if (at !== undefined) date = { day: dayKey(at, timeZone), at };
  const title = cleanText(row.link.filter((_, i) => i !== dateIndex).join(' '), MUSE_CHATS.titleMaxChars) || (row.label && !parseMuseDate(row.label, now, timeZone) ? row.label : '');
  return { title, ...(date ? { date } : {}) };
}

// ── 记在本机的聊天列表 ──

export interface MuseLast {
  text: string;
  role?: MuseRole;
  /** 读到这条的时刻 */
  readAt: number;
  /** 太长，截断了 */
  cut?: boolean;
  how: MuseHow;
}

export interface MuseChat {
  id: string;
  title: string;
  /** 上一次读左侧栏时它排第几（0 起；Muse 把最近聊过的排在上面）。主聊天、左侧栏里已经不见的没有 */
  order?: number;
  firstSeenAt: number;
  /** 上一次读左侧栏时它不在里面了（删了、归档了，或列表没展开完）：从什么时候起 */
  goneSince?: number;
  /** 左侧栏那一行上的日期（最近一次读到的） */
  sideDay?: string;
  sideAt?: number;
  /** 打开这个聊天时，消息之间最后一个日期标记写的那一天（最后一条消息是哪天的；只往后挪） */
  markDay?: string;
  /** 知道确切时刻的更新：message 最后一条消息上带的时间；live 在页面上亲眼看到多出一条新消息的那一刻 */
  seenAt?: number;
  seenFrom?: 'message' | 'live';
  last?: MuseLast;
}

export interface MuseChatsState {
  chats: Record<string, MuseChat>;
  /** 最近一次读到左侧栏列表的时刻 */
  sidebarAt?: number;
  /** 那一次左侧栏的列表下面还有"显示更多"（总数可能不全） */
  more?: boolean;
}

export const emptyMuseChatsState = (): MuseChatsState => ({ chats: {} });

const stamp = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : undefined);
const dayStr = (x: unknown): string | undefined => {
  if (typeof x !== 'string') return undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(x);
  return m && validDay(Number(m[1]), Number(m[2]), Number(m[3])) ? x : undefined;
};

function sanitizeChat(x: unknown): MuseChat | undefined {
  const c = x as Partial<MuseChat> | undefined;
  if (!c || typeof c !== 'object' || !isMuseChatId(c.id)) return undefined;
  const out: MuseChat = { id: c.id, title: cleanText(c.title, MUSE_CHATS.titleMaxChars), firstSeenAt: stamp(c.firstSeenAt) ?? 0 };
  if (typeof c.order === 'number' && Number.isInteger(c.order) && c.order >= 0) out.order = c.order;
  const gone = stamp(c.goneSince);
  if (gone !== undefined) out.goneSince = gone;
  const sideDay = dayStr(c.sideDay);
  if (sideDay) {
    out.sideDay = sideDay;
    const sideAt = stamp(c.sideAt);
    if (sideAt !== undefined) out.sideAt = sideAt;
  }
  const markDay = dayStr(c.markDay);
  if (markDay) out.markDay = markDay;
  const seenAt = stamp(c.seenAt);
  if (seenAt !== undefined) {
    out.seenAt = seenAt;
    out.seenFrom = c.seenFrom === 'message' ? 'message' : 'live';
  }
  const l = c.last as Partial<MuseLast> | undefined;
  const readAt = stamp(l?.readAt);
  if (l && typeof l === 'object' && readAt !== undefined && HOWS.includes(l.how as MuseHow)) {
    const { text, cut } = cleanMuseText(l.text);
    if (text) out.last = { text, readAt, how: l.how as MuseHow, ...(cut || l.cut === true ? { cut: true } : {}), ...(ROLES.includes(l.role as MuseRole) ? { role: l.role as MuseRole } : {}) };
  }
  return out;
}

export function sanitizeMuseChatsState(stored: unknown): MuseChatsState {
  const s = stored as Partial<MuseChatsState> | undefined;
  const state = emptyMuseChatsState();
  if (!s || typeof s !== 'object' || !s.chats || typeof s.chats !== 'object') return state;
  for (const x of Object.values(s.chats).slice(0, MUSE_CHATS.maxChats * 2)) {
    const chat = sanitizeChat(x);
    if (chat) state.chats[chat.id] = chat;
  }
  const at = stamp(s.sidebarAt);
  if (at !== undefined) {
    state.sidebarAt = at;
    if (s.more === true) state.more = true;
  }
  return state;
}

export type MuseUpdated = MuseDate & { from: 'sidebar' | 'message' | 'live' | 'mark' };

/**
 * 这个聊天的更新时间：确切看到的时刻、左侧栏那一行上的日期、聊天里最后一个日期标记，取日子最晚的那个
 * （同一天时按这个顺序取，前面的更准）；哪个都没有就不知道
 */
export function museUpdated(chat: MuseChat, timeZone: string): MuseUpdated | undefined {
  const known: MuseUpdated[] = [];
  if (chat.seenAt !== undefined) known.push({ day: dayKey(chat.seenAt, timeZone), at: chat.seenAt, from: chat.seenFrom ?? 'live' });
  if (chat.sideDay) known.push({ day: chat.sideDay, ...(chat.sideAt !== undefined ? { at: chat.sideAt } : {}), from: 'sidebar' });
  if (chat.markDay) known.push({ day: chat.markDay, from: 'mark' });
  let best: MuseUpdated | undefined;
  for (const x of known) if (!best || x.day > best.day) best = x;
  return best;
}

const newChat = (id: string, now: number): MuseChat => ({ id, title: id === MUSE_MAIN_ID ? MUSE_MAIN_TITLE : '', firstSeenAt: now });

/** 把页面脚本交来的一份快照并进本机的列表（纯函数；什么都没变时返回原来那个对象） */
export function mergeMuseSnapshot(state: MuseChatsState, snap: MuseSnapshot, now: number, timeZone: string): MuseChatsState {
  const chats: Record<string, MuseChat> = { ...state.chats };
  const next: MuseChatsState = { ...state, chats };
  const edit = (id: string): MuseChat => (chats[id] = { ...(chats[id] ?? newChat(id, now)) });
  // 主聊天一直都在：左侧栏里没有它的日期，更新时间只能靠打开它时看到的
  if (!chats[MUSE_MAIN_ID]) edit(MUSE_MAIN_ID);

  if (snap.rows) {
    const present = new Set<string>();
    snap.rows.forEach((row, i) => {
      present.add(row.id);
      const chat = edit(row.id);
      const { title, date } = readMuseRow(row, now, timeZone);
      if (title) chat.title = title;
      chat.order = i;
      delete chat.goneSince;
      if (date) {
        // "5 分钟前"每次读都会算出略有不同的时刻：同一天里只在更晚时才更新，免得为这个反复写存储
        if (chat.sideDay !== date.day) {
          chat.sideDay = date.day;
          delete chat.sideAt;
        }
        if (date.at !== undefined && (chat.sideAt === undefined || date.at > chat.sideAt + MINUTE)) chat.sideAt = date.at;
      }
    });
    // 列表下面还有"显示更多"没展开时，没显示出来的不等于不在了（刷新页面后列表会收起来）：这时不动它们，排在显示出来的后面
    let tail = snap.rows.length;
    const absent = Object.values(chats)
      .filter((c) => c.id !== MUSE_MAIN_ID && !present.has(c.id))
      .sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) || (a.id < b.id ? -1 : 1));
    for (const chat of absent) {
      if (chat.goneSince !== undefined) {
        if (chat.order !== undefined) delete edit(chat.id).order;
      } else if (snap.more) {
        if (chat.order !== tail) edit(chat.id).order = tail;
        tail++;
      } else {
        const gone = edit(chat.id);
        delete gone.order;
        gone.goneSince = now;
      }
    }
    next.sidebarAt = now;
    if (snap.more) next.more = true;
    else delete next.more;
  }

  const seen = (id: string, at: number, from: 'message' | 'live'): void => {
    const chat = edit(id);
    if (chat.seenAt === undefined || at > chat.seenAt) {
      chat.seenAt = at;
      chat.seenFrom = from;
    }
  };
  const conv = snap.conversation;
  if (conv) {
    const chat = edit(conv.id);
    const same = chat.last && chat.last.text === conv.text && chat.last.role === conv.role && !!chat.last.cut === !!conv.cut && chat.last.how === conv.how;
    // 内容没变时也把"读到的时刻"往后挪（它用来判断这条是不是在最近一次更新之后读的），但一天里只挪一次，免得一直写存储
    if (!same || !chat.last || dayKey(chat.last.readAt, timeZone) !== dayKey(now, timeZone)) {
      chat.last = { text: conv.text, readAt: now, how: conv.how, ...(conv.cut ? { cut: true } : {}), ...(conv.role ? { role: conv.role } : {}) };
    }
    const at = parseMuseTime(conv.time, now);
    if (at !== undefined) seen(conv.id, at, 'message');
    const markAt = parseMuseTime(conv.mark, now);
    const markDay = markAt !== undefined ? dayKey(markAt, timeZone) : parseMuseDate(conv.mark, now, timeZone)?.day;
    if (markDay && (!chat.markDay || markDay > chat.markDay)) chat.markDay = markDay;
  }
  if (snap.live) seen(snap.live, now, 'live');

  // 太多时丢掉左侧栏里已经不见、最久没更新的
  const ids = Object.keys(chats);
  if (ids.length > MUSE_CHATS.maxChats) {
    const rank = (c: MuseChat): string => museUpdated(c, timeZone)?.day ?? '';
    const victims = ids
      .map((id) => chats[id] as MuseChat)
      .filter((c) => c.id !== MUSE_MAIN_ID)
      .sort((a, b) => Number(b.goneSince !== undefined) - Number(a.goneSince !== undefined) || rank(a).localeCompare(rank(b)) || (b.order ?? -1) - (a.order ?? -1));
    for (const c of victims.slice(0, ids.length - MUSE_CHATS.maxChats)) delete chats[c.id];
  }
  return JSON.stringify(next) === JSON.stringify(state) ? state : next;
}

/** 从本机的列表里拿掉几个聊天（只是 TubeMuse 不再记着；Muse 上的聊天不受影响，下次在左侧栏里读到还会回来） */
export function forgetMuseChats(state: MuseChatsState, which: readonly string[] | 'gone' | 'all'): MuseChatsState {
  if (which === 'all') return emptyMuseChatsState();
  const chats: Record<string, MuseChat> = {};
  for (const c of Object.values(state.chats)) {
    if (which === 'gone' ? c.goneSince !== undefined : which.includes(c.id)) continue;
    chats[c.id] = c;
  }
  return { ...state, chats };
}

// ── 列表 ──

export interface MuseChatRow {
  chat: MuseChat;
  main: boolean;
  /** 显示的标题（没读到标题的旁聊用会话 ID 的前几位） */
  title: string;
  /** 更新日期 YYYY/MM/DD；不知道时没有 */
  date?: string;
  updated?: MuseUpdated;
  /** 更新日期就是今天 */
  today: boolean;
  /** 最后一条消息是在最近一次更新之前读的（可能已经不是最后一条了） */
  stale: boolean;
}

export interface MuseChatList {
  /** 主聊天和现在还在的旁聊，按更新时间从新到旧 */
  rows: MuseChatRow[];
  /** 上一次读左侧栏时已经不在里面的旁聊 */
  gone: MuseChatRow[];
  /** 旁聊总数（不含主聊天、不含已经不在左侧栏里的） */
  sideCount: number;
}

/** YYYY-MM-DD → YYYY/MM/DD */
export const museDateText = (day: string): string => day.replaceAll('-', '/');

export const museChatTitle = (chat: MuseChat): string => chat.title || (chat.id === MUSE_MAIN_ID ? MUSE_MAIN_TITLE : `旁聊 ${chat.id.slice(0, MUSE_CHATS.shortIdChars)}…`);

function compareRows(a: MuseChatRow, b: MuseChatRow): number {
  const da = a.updated?.day ?? '';
  const db = b.updated?.day ?? '';
  // 日期新的在前；不知道日期的排在最后
  if (da !== db) return da < db ? 1 : -1;
  // 同一天：两边都知道时刻就按时刻；否则按左侧栏里的顺序（Muse 自己把最近聊过的排在上面）；主聊天不在左侧栏的顺序里，排在同一天的最前
  if (a.updated?.at !== undefined && b.updated?.at !== undefined && a.updated.at !== b.updated.at) return b.updated.at - a.updated.at;
  if (a.main !== b.main) return a.main ? -1 : 1;
  const oa = a.chat.order ?? Number.MAX_SAFE_INTEGER;
  const ob = b.chat.order ?? Number.MAX_SAFE_INTEGER;
  if (oa !== ob) return oa - ob;
  return a.chat.id < b.chat.id ? -1 : a.chat.id > b.chat.id ? 1 : 0;
}

/** 「Muse」页的列表：全部聊天（含主聊天）按更新时间从新到旧，带上日期、是不是今天更新的 */
export function museChatList(state: MuseChatsState, timeZone: string, todayKey: string): MuseChatList {
  const rows: MuseChatRow[] = [];
  const gone: MuseChatRow[] = [];
  for (const chat of Object.values(state.chats)) {
    const updated = museUpdated(chat, timeZone);
    const row: MuseChatRow = {
      chat,
      main: chat.id === MUSE_MAIN_ID,
      title: museChatTitle(chat),
      today: updated?.day === todayKey,
      stale: !!chat.last && !!updated && dayKey(chat.last.readAt, timeZone) < updated.day,
      ...(updated ? { updated, date: museDateText(updated.day) } : {}),
    };
    (chat.goneSince !== undefined && !row.main ? gone : rows).push(row);
  }
  rows.sort(compareRows);
  gone.sort(compareRows);
  return { rows, gone, sideCount: rows.filter((r) => !r.main).length };
}

/** 「逐个读一遍」要读哪些：最后一条还没读到的，和读过之后又有更新的（按列表的顺序） */
export function museChatsToRead(list: MuseChatList): string[] {
  return list.rows.filter((r) => !r.chat.last || r.stale).map((r) => r.chat.id);
}

// ── "亲眼看到有新消息" ──

/**
 * 页面脚本用：看着当前这个聊天的末尾，分辨"刚刚多出一条新消息"和"页面还在加载 / 重排"。
 * 末尾先连着 armMs 没变（加载完了），之后末尾的文字变长（回复正在出字）或消息多了一条、末尾换了，才算新消息；
 * 往上翻加载出更早的消息（末尾没变）不算；页面刚回到前台、电脑刚睡醒后的一段时间里的变化不算（多半是补收的旧消息）。
 */
export class MuseTailWatch {
  private id: string | undefined;
  private text = '';
  private count = 0;
  private stableSince = 0;
  private armed = false;
  private holdUntil = 0;
  private lastLook = 0;

  /** 页面刚回到前台：接下来一段时间里的变化不算新消息 */
  hold(now: number): void {
    this.armed = false;
    this.holdUntil = now + MUSE_CHATS.wakeHoldMs;
    this.stableSince = now;
  }

  /** 看一眼；返回是不是亲眼看到了新消息 */
  observe(id: string | undefined, tail: { count: number; text: string } | undefined, now: number): boolean {
    if (this.lastLook && now - this.lastLook > MUSE_CHATS.wakeGapMs) this.hold(now);
    this.lastLook = now;
    if (id !== this.id || !id || !tail) {
      this.id = tail ? id : undefined;
      this.text = tail?.text ?? '';
      this.count = tail?.count ?? 0;
      this.armed = false;
      this.stableSince = now;
      return false;
    }
    if (tail.text === this.text && tail.count === this.count) {
      if (!this.armed && now >= this.holdUntil && now - this.stableSince >= MUSE_CHATS.armMs) this.armed = true;
      return false;
    }
    const grew = tail.text !== this.text && ((this.text !== '' && tail.text.startsWith(this.text)) || tail.count > this.count);
    const live = this.armed && grew;
    this.text = tail.text;
    this.count = tail.count;
    if (!live) {
      this.armed = false;
      this.stableSince = now;
    }
    return live;
  }
}

// ── 页面脚本告诉侧边栏的（这一页读到了什么）──

export interface MuseTabState {
  enabled: boolean;
  /** 这一页是哪个聊天（不是聊天页时没有） */
  current?: string;
  /** 左侧栏里读到几个旁聊 */
  rows: number;
  more: boolean;
  /** 当前聊天的最后一条消息：认出来了没有、怎么认的、读稳了没有 */
  conversation?: { how: MuseHow; settled: boolean };
}

export function sanitizeMuseTabState(raw: unknown): MuseTabState | undefined {
  const s = raw as Partial<MuseTabState> | undefined;
  if (!s || typeof s !== 'object' || typeof s.enabled !== 'boolean') return undefined;
  const c = s.conversation;
  return {
    enabled: s.enabled,
    rows: typeof s.rows === 'number' && Number.isInteger(s.rows) && s.rows >= 0 ? Math.min(s.rows, MUSE_CHATS.maxRows) : 0,
    more: s.more === true,
    ...(isMuseChatId(s.current) ? { current: s.current } : {}),
    ...(c && typeof c === 'object' && HOWS.includes(c.how) ? { conversation: { how: c.how, settled: c.settled === true } } : {}),
  };
}
