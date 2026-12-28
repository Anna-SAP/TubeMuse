// 「Muse」页（2026-12-21 新增，见 DECISIONS §115）：Muse 网页版（muse.ai）的聊天列表——主聊天和各个旁聊，各自的更新日期与最后一条消息。
// 纯逻辑，页面脚本、扩展后台与侧边栏共用。数据全部来自页面脚本在你开着 muse.ai 时从页面上读到的东西（左侧栏的列表、
// 鼠标停上去时显示的日期、当前打开的这个聊天里最后一条消息），当不可信输入逐项校验后记在本机；不调 Muse 的接口。
// 和「问 muse」（core/muse.ts：把正在看的视频整理成咨询包，由你自己粘贴）是两回事。

import { MUSE_CHATS, MUSE_PIN } from '../config/defaults';
import { MUSE_APP_BASE, MUSE_PAGES } from '../config/endpoints';
import { cleanText } from './collection';
import { wellFormed } from './text';
import { dayKey, formatClockIn, zonedTime } from './time';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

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

/**
 * 左侧栏里读到了、但还不知道会话 ID 的旁聊在本机的键（2026-12-21 实测后新增：真实的 muse.ai 左侧栏里旁聊那几行不带会话网址）：
 * "~" 加标题的散列（同名的第二个起再加序号）。"~" 不会出现在会话 ID 里，两种键不会撞。
 * 你在 Muse 里打开这个旁聊时，页面脚本把左侧栏里选中的那一行和网址里的会话 ID 对上，这一条就并进以会话 ID 为键的那一条。
 */
const UNLINKED_ID = /^~[0-9a-z]{1,13}(?:-\d{1,3})?$/;
export const isMuseUnlinkedId = (x: unknown): x is string => typeof x === 'string' && UNLINKED_ID.test(x);

/** 标题 → 还没对上会话 ID 时用的键（FNV-1a；nth 是同名的第几个，0 起） */
export function museUnlinkedId(title: string, nth = 0): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < title.length; i++) {
    h ^= title.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `~${h.toString(36)}${nth > 0 ? `-${Math.min(nth, 999)}` : ''}`;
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
  /** 知道时刻时（"5 分钟前"、"今天 14:05"、带时间戳的 <time>）。只知道落在一段时间里时，这是那一段的末尾（最晚可能的时刻） */
  at?: number;
  /**
   * 只知道落在一段时间里时，这一段有多长：实际的时刻在 (at − span, at] 里。
   * "1h" 是 1 小时前到 2 小时前之间（span = 1 小时），"1d" 是一整天；没有就是 at 本身（准到分钟）
   */
  span?: number;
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
const CLOCK_PARTS = /(?:(上午|下午|凌晨|早上|中午|晚上|午前|午後)\s?)?(\d{1,2})[:：](\d{2})(?:\s?([ap])\.?m\.?)?$/i;

/** 一段以钟点结尾的文字里的钟点 → 24 小时制的时、分；不像样的（"25:70"）、说不准的（"晚上 12:05"是哪一天的零点）不认 */
function clockOf(s: string): { h: number; min: number } | undefined {
  const m = CLOCK_PARTS.exec(s);
  if (!m) return undefined;
  let h = Number(m[2]);
  const min = Number(m[3]);
  const word = m[1] ?? '';
  const ap = (m[4] ?? '').toLowerCase();
  if (ap) {
    if (h < 1 || h > 12) return undefined;
    h = (h % 12) + (ap === 'p' ? 12 : 0);
  } else if (/^(下午|晚上|午後)$/.test(word)) {
    if (h === 12 && word === '晚上') return undefined;
    if (h < 12) h += 12;
  } else if (word === '中午') {
    if (h < 11) h += 12;
  } else if (word && h === 12) h = 0;
  return h <= 23 && min <= 59 ? { h, min } : undefined;
}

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
  let m: RegExpExecArray | null;

  if (/^(刚刚|刚才|剛剛|剛才|just now|now|たった今)$/.test(s)) return { day: today, at: now, span: MINUTE };
  // "5 分钟前""1h"：Muse 只给了个整数，实际的时刻在"N 个单位前"到"N+1 个单位前"之间
  // （中文里不带"前"的"1 小时""5 分钟"也认：Muse 的英文写法就是不带 ago 的"1h"；光一个"分"字太含糊，要带"前"）
  if (
    (m = /^(\d{1,3}) ?(秒|分钟|分鐘|分|小时|小時|个小时|個小時|時間)前$/.exec(s)) ||
    (m = /^(\d{1,3}) ?(秒|分钟|分鐘|小时|小時|个小时|個小時|時間)$/.exec(s)) ||
    (m = /^(\d{1,3}) ?(s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?)(?: ago)?$/.exec(s))
  ) {
    const unit = m[2] ?? '';
    const ms = /^(秒|s)/.test(unit) ? 1000 : /^(分|m)/.test(unit) ? MINUTE : HOUR;
    const at = now - Number(m[1]) * ms;
    return { day: dayKey(at, timeZone), at, span: ms };
  }
  // "3 天前""2w"：日子取最晚可能的那一天；时刻太粗，只在和以前记下的对照时用（见 noteSideDate），不显示
  if ((m = /^(\d{1,3}) ?(?:天前|日前|d(?: ago)?|days?(?: ago)?)$/.exec(s))) return { day: shiftDay(today, -Number(m[1])), at: now - Number(m[1]) * DAY, span: DAY };
  if ((m = /^(\d{1,2}) ?(?:周前|週前|星期前|个星期前|個星期前|w(?: ago)?|wks?(?: ago)?|weeks?(?: ago)?)$/.exec(s))) {
    return { day: shiftDay(today, -7 * Number(m[1])), at: now - 7 * Number(m[1]) * DAY, span: 7 * DAY };
  }

  // "14:05""今天 14:05""昨天下午 2:05""12月14日 14:05"：前面是哪一天，后面跟着的钟点是那一天的几点
  const clock = CLOCK_ONLY.test(s) || WITH_CLOCK.test(s) ? clockOf(s) : undefined;
  const head = CLOCK_ONLY.test(s) ? 'today' : (WITH_CLOCK.exec(s)?.[1]?.trim() ?? s);
  const day = museDayOf(head, today);
  if (!day) return undefined;
  const at = clock ? zonedTime(day, clock.h, clock.min, timeZone) : undefined;
  // 钟点比现在还晚：对不上（时区、别的写法），只认日子
  return at !== undefined && at <= now + MUSE_CHATS.clockFutureMs ? { day, at } : { day };
}

/** "今天""昨天""周三""12月14日""2026/12/14""Dec 14" → 日期键；认不出来就是 undefined */
function museDayOf(head: string, today: string): string | undefined {
  let m: RegExpExecArray | null;
  if (/^(今天|今日|本日|today)$/.test(head)) return today;
  if (/^(昨天|昨日|yesterday)$/.test(head)) return shiftDay(today, -1);
  if (/^(前天|一昨日)$/.test(head)) return shiftDay(today, -2);

  // 星期几：不晚于昨天的最近那一个（今天的会写成时刻或"今天"）
  let wd = -1;
  if ((m = /^(?:周|週|星期|礼拜|禮拜)([日天一二三四五六])$/.exec(head))) wd = ZH_WEEKDAYS.indexOf(m[1] === '天' ? '日' : (m[1] ?? ''));
  else if ((m = /^(sun|mon|tue|wed|thu|fri|sat)(?:day|sday|nesday|rsday|urday|s|r|rs)?\.?$/.exec(head))) wd = EN_WEEKDAYS.indexOf(m[1] ?? '');
  if (wd >= 0) return shiftDay(today, -(((weekdayOf(today) - wd + 6) % 7) + 1));

  if ((m = /^(\d{4})年(\d{1,2})月(\d{1,2})日?$/.exec(head))) return pastDay(Number(m[1]), Number(m[2]), Number(m[3]), today);
  if ((m = /^(\d{1,2})月(\d{1,2})日?$/.exec(head))) return recentMonthDay(Number(m[1]), Number(m[2]), today);
  if ((m = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/.exec(head))) return pastDay(Number(m[1]), Number(m[2]), Number(m[3]), today);
  if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(head))) return pastDay(Number(m[3]), Number(m[1]), Number(m[2]), today);
  if ((m = /^(\d{1,2})[/-](\d{1,2})$/.exec(head))) return recentMonthDay(Number(m[1]), Number(m[2]), today);
  if ((m = /^([a-z]{3})[a-z]*\.? (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?$/.exec(head)) && EN_MONTHS.includes(m[1] ?? '')) {
    const mon = EN_MONTHS.indexOf(m[1] ?? '') + 1;
    return m[3] ? pastDay(Number(m[3]), mon, Number(m[2]), today) : recentMonthDay(mon, Number(m[2]), today);
  }
  if ((m = /^(\d{1,2})(?:st|nd|rd|th)? ([a-z]{3})[a-z]*\.?(?:,? (\d{4}))?$/.exec(head)) && EN_MONTHS.includes(m[2] ?? '')) {
    const mon = EN_MONTHS.indexOf(m[2] ?? '') + 1;
    return m[3] ? pastDay(Number(m[3]), mon, Number(m[1]), today) : recentMonthDay(mon, Number(m[1]), today);
  }
  return undefined;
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

// 播放器上的时间（"0:00""0:00 / 3:21""-1:05"；两个挨着写的"0:003:21"也算）。2026-12-21 手测：真实页面上最后一条读成了"Muse：0:00"（DECISIONS §119）
const CLOCK_SRC = String.raw`[-\u2212\u2013]?\d{1,2}:\d{2}(?::\d{2})?`;
const PLAYER_CLOCK = new RegExp(String.raw`^(?:${CLOCK_SRC}\s*[/\uFF0F|\uFF5C]?\s*){1,3}$`);

/**
 * 整段文字只是一个播放器上的时间：它不是消息的内容（语音 / 朗读 / 音视频附件的播放器写在消息里的）。
 * 一条消息整条就写了个"9:30"时也会被当成它——分不出来，宁可说"没读到文字"，不把播放器上的时间当成最后一条。
 */
export function museIsPlayerClock(text: unknown): boolean {
  if (typeof text !== 'string' || text.length > 40) return false;
  const s = text.normalize('NFKC').trim();
  return !!s && PLAYER_CLOCK.test(s);
}

/**
 * 消息元素上看得见的文字 → 消息的内容：
 * - 开头那段只给读屏软件看的标注（"助手消息："）去掉；
 * - times：消息里 <time> 写着的时间（"12月14日""14:05"），在开头或末尾时去掉；
 * - clocks：消息里独占一个小元素、又不在正文段落里的时间（播放器上的"0:00"）：整行只是它（们）的那一行去掉，一个元素最多抵一行
 *   （正文里自己占一行的"9:30"不在 clocks 里，留着）；
 * - 剩下的每一行都只是播放器样子的时间（这个元素里除了"0:00"什么都没有）：不是消息的内容，给空串——调用的地方再去别处找这条消息的文字。
 */
export function museMessageBody(visible: unknown, opts: { times?: readonly string[]; clocks?: readonly string[] } = {}): string {
  if (typeof visible !== 'string') return '';
  let t = visible.trim();
  const lead = museMessageLabel(t);
  if (lead) t = lead.text;
  for (const raw of opts.times ?? []) {
    const s = raw.trim();
    if (!s || s.length > 40) continue;
    if (t.endsWith(s)) t = t.slice(0, -s.length).trimEnd();
    else if (t.startsWith(s)) t = t.slice(s.length).trimStart();
  }
  if (!/\d:\d\d/.test(t)) return t;
  let lines = t.split('\n');
  const pool = (opts.clocks ?? []).map((c) => c.normalize('NFKC').trim()).filter(museIsPlayerClock);
  if (pool.length) {
    // 从后往前：播放器多半在消息的末尾，正文里碰巧一样的那一行在前面
    const keep: string[] = [];
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i] ?? '';
      const x = line.normalize('NFKC').trim();
      const used = museIsPlayerClock(x) ? pool.filter((c, k) => x.includes(c) && pool.indexOf(c) === k) : [];
      if (!used.length) {
        keep.unshift(line);
        continue;
      }
      for (const c of used) pool.splice(pool.indexOf(c), 1);
    }
    lines = keep;
  }
  const rest = lines.join('\n').trim();
  return lines.every((l) => !l.trim() || museIsPlayerClock(l)) ? '' : rest;
}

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
  /** 会话 ID：链接上的；那一行不是链接时，是页面脚本从这一行的属性里、或从"选中的这一行 = 网址里的会话"对上的；对不上时没有 */
  id?: string;
  /** 链接里的几段文字（第一段是标题）；那一行不是链接时是整行的几段文字 */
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
  /** 最后一条消息的文字；blank 时是空的 */
  text: string;
  /** 认出了最后一条消息，但它没有读得到的文字（语音、图片、文件之类；只有播放器上的时间不算文字） */
  blank?: boolean;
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
  /** 列表点了就收起来、没法再拿行来对时：网址里的会话就是刚才按下的那一行（标题、它在列表里排第几） */
  linked?: { id: string; title: string; index: number };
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
  if (!r || typeof r !== 'object') return undefined;
  if (r.id !== undefined && (!isMuseChatId(r.id) || r.id === MUSE_MAIN_ID)) return undefined;
  const label = cleanText(r.label, MUSE_CHATS.titleMaxChars);
  const time = typeof r.time === 'string' && r.time.length <= 40 ? r.time : undefined;
  const link = strList(r.link, MUSE_CHATS.maxRowTexts, MUSE_CHATS.rowTextMaxChars);
  // 没有会话 ID 的行只能靠标题认：连标题都没有的不要
  if (r.id === undefined && !link.length && !label) return undefined;
  return {
    ...(r.id !== undefined ? { id: r.id } : {}),
    link,
    extra: strList(r.extra, MUSE_CHATS.maxRowTexts, MUSE_CHATS.rowTextMaxChars),
    ...(time ? { time } : {}),
    ...(label ? { label } : {}),
  };
}

function parseConversation(x: unknown): MuseConversationRaw | undefined {
  const c = x as Partial<MuseConversationRaw> | undefined;
  if (!c || typeof c !== 'object' || !isMuseChatId(c.id) || !HOWS.includes(c.how as MuseHow)) return undefined;
  const cleaned = cleanMuseText(c.text);
  // 整段只是播放器上的时间：不是消息的内容（页面脚本本该已经拿掉；这里再挡一次）
  const text = museIsPlayerClock(cleaned.text) ? '' : cleaned.text;
  const cut = !!text && cleaned.cut;
  // 没有文字的只在页面脚本明说"认出了这一条、但没读到文字"时收；按布局猜的不算
  if (!text && (c.blank !== true || c.how === 'layout')) return undefined;
  const time = typeof c.time === 'string' && c.time.length <= 40 ? c.time : undefined;
  const mark = typeof c.mark === 'string' && c.mark.length <= 40 ? c.mark : undefined;
  return {
    id: c.id,
    text,
    how: c.how as MuseHow,
    ...(!text ? { blank: true } : {}),
    ...(text && (cut || c.cut === true) ? { cut: true } : {}),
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
      if (!row || (row.id !== undefined && seen.has(row.id))) continue;
      if (row.id !== undefined) seen.add(row.id);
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
  const l = s.linked as Partial<NonNullable<MuseSnapshot['linked']>> | undefined;
  if (l && typeof l === 'object' && isMuseChatId(l.id) && l.id !== MUSE_MAIN_ID) {
    const title = cleanText(l.title, MUSE_CHATS.titleMaxChars);
    if (title) out.linked = { id: l.id, title, index: typeof l.index === 'number' && Number.isInteger(l.index) && l.index >= 0 ? l.index : 0 };
  }
  return out.rows || out.conversation || out.live || out.linked ? out : undefined;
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
  // 日期写在标题前面的排法：后面几段都不是日期、而第一段是，并且除了它还有别的字可以当标题，才把第一段当日期
  if (!date && row.link.length >= 2 && (date = parseMuseDate(texts[0], now, timeZone))) dateIndex = 0;
  const at = parseMuseTime(row.time, now);
  if (at !== undefined) date = { day: dayKey(at, timeZone), at };
  const title = cleanText(row.link.filter((_, i) => i !== dateIndex).join(' '), MUSE_CHATS.titleMaxChars) || (row.label && !parseMuseDate(row.label, now, timeZone) ? row.label : '');
  return { title, ...(date ? { date } : {}) };
}

// ── 记在本机的聊天列表 ──

export interface MuseLast {
  /** 最后一条消息的文字；blank 时是空的 */
  text: string;
  /** 认出了最后一条消息，但它没有读得到的文字（语音、图片、文件之类）：面板照实写，不把别的东西当成它 */
  blank?: boolean;
  role?: MuseRole;
  /** 读到这条的时刻 */
  readAt: number;
  /** 太长，截断了 */
  cut?: boolean;
  how: MuseHow;
}

export interface MuseChat {
  /** 会话 ID；还没对上会话 ID 的旁聊是 "~" 开头的键（isMuseUnlinkedId） */
  id: string;
  title: string;
  /** 上一次读左侧栏时它排第几（0 起；Muse 把最近聊过的排在上面）。主聊天、左侧栏里已经不见的没有 */
  order?: number;
  firstSeenAt: number;
  /** 上一次读左侧栏时它不在里面了（删了、归档了，或列表没展开完）：从什么时候起 */
  goneSince?: number;
  /** 左侧栏那一行上的日期（最近一次读到的）；那一行上写着时刻时还有 sideAt，只知道落在一段时间里时再加 sideSpan（含义同 MuseDate 的 at / span） */
  sideDay?: string;
  sideAt?: number;
  sideSpan?: number;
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
  /**
   * 那一次左侧栏里有几个旁聊——只在那一次有的行没对上会话 ID 时记：这时本机可能同时记着同一个旁聊的两条
   * （左侧栏里只有标题的一条、以前打开时按会话 ID 记下的一条），总数以左侧栏为准
   */
  sideCount?: number;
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
  if (!c || typeof c !== 'object' || !(isMuseChatId(c.id) || isMuseUnlinkedId(c.id))) return undefined;
  const out: MuseChat = { id: c.id, title: cleanText(c.title, MUSE_CHATS.titleMaxChars), firstSeenAt: stamp(c.firstSeenAt) ?? 0 };
  // 只有标题的那种，没有标题就什么都不是
  if (isMuseUnlinkedId(c.id) && !out.title) return undefined;
  if (typeof c.order === 'number' && Number.isInteger(c.order) && c.order >= 0) out.order = c.order;
  const gone = stamp(c.goneSince);
  if (gone !== undefined) out.goneSince = gone;
  const sideDay = dayStr(c.sideDay);
  if (sideDay) {
    out.sideDay = sideDay;
    const sideAt = stamp(c.sideAt);
    if (sideAt !== undefined) {
      out.sideAt = sideAt;
      const sideSpan = stamp(c.sideSpan);
      if (sideSpan !== undefined && sideSpan <= 366 * DAY) out.sideSpan = sideSpan;
    }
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
    const role = ROLES.includes(l.role as MuseRole) ? { role: l.role as MuseRole } : {};
    // 以前记下的"0:00"（播放器上的时间被当成了最后一条，DECISIONS §119）：不要了，等下一次重新读
    if (text && !museIsPlayerClock(text)) out.last = { text, readAt, how: l.how as MuseHow, ...(cut || l.cut === true ? { cut: true } : {}), ...role };
    else if (l.blank === true) out.last = { text: '', blank: true, readAt, how: l.how as MuseHow, ...role };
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
    if (typeof s.sideCount === 'number' && Number.isInteger(s.sideCount) && s.sideCount >= 0 && s.sideCount <= MUSE_CHATS.maxRows) state.sideCount = s.sideCount;
  }
  return state;
}

export type MuseUpdated = MuseDate & { from: 'sidebar' | 'message' | 'live' | 'mark' };

/**
 * 这个聊天的更新时间：确切看到的时刻、左侧栏那一行上的日期、聊天里最后一个日期标记，取日子最晚的那个
 * （同一天时按这个顺序取，前面的更准——除非左侧栏那一行上的时刻明明白白比确切看到的那一次还晚：那是之后又有了更新）；
 * 哪个都没有就不知道
 */
export function museUpdated(chat: MuseChat, timeZone: string): MuseUpdated | undefined {
  const known: MuseUpdated[] = [];
  const seen: MuseUpdated | undefined = chat.seenAt !== undefined ? { day: dayKey(chat.seenAt, timeZone), at: chat.seenAt, from: chat.seenFrom ?? 'live' } : undefined;
  const side: MuseUpdated | undefined = chat.sideDay
    ? { day: chat.sideDay, ...(chat.sideAt !== undefined ? { at: chat.sideAt, ...(chat.sideSpan ? { span: chat.sideSpan } : {}) } : {}), from: 'sidebar' }
    : undefined;
  if (seen && side?.at !== undefined && side.day === seen.day && side.at - (side.span ?? 0) >= (seen.at ?? 0)) known.push(side, seen);
  else {
    if (seen) known.push(seen);
    if (side) known.push(side);
  }
  if (chat.markDay) known.push({ day: chat.markDay, from: 'mark' });
  let best: MuseUpdated | undefined;
  for (const x of known) if (!best || x.day > best.day) best = x;
  return best;
}

/** 更新时间里的钟点 HH:MM（24 小时制）：知道时刻、并且不比"哪一个小时"更粗时才有 */
export function museClockText(u: MuseDate | undefined, timeZone: string): string | undefined {
  return u?.at !== undefined && (u.span ?? 0) <= MUSE_CHATS.clockMaxSpanMs ? formatClockIn(u.at, timeZone) : undefined;
}

/**
 * 把左侧栏那一行上新读到的日期并进这个聊天记着的那一份。
 * "1h"这类相对时间每次读都会算出不同的时刻（过 40 分钟再读还是"1h"）：新读到的这一段和记着的那一段有重叠，就是同一次更新，
 * 取两段的交集（只会越收越窄，记下的时刻不跟着读的时间往后漂）；新的一段整个在记着的之后，才是又有了更新。
 */
function noteSideDate(chat: MuseChat, date: MuseDate, timeZone: string): void {
  const set = (): void => {
    chat.sideDay = date.day;
    delete chat.sideAt;
    delete chat.sideSpan;
    if (date.at !== undefined) {
      chat.sideAt = date.at;
      if (date.span) chat.sideSpan = date.span;
    }
  };
  if (!chat.sideDay) return set();
  if (date.at === undefined) {
    // 这一次只有日子（"12月14日"）：还是那一天，就留着以前记下的时刻
    if (chat.sideDay !== date.day) set();
    return;
  }
  const lo2 = date.at - (date.span ?? 0);
  if (chat.sideAt === undefined) {
    // 以前只知道日子：这一次是"1d"这类一整天的，而记着的日子就在它可能的范围里，就不动（记着的更准）
    if ((date.span ?? 0) >= DAY && chat.sideDay <= date.day && chat.sideDay >= dayKey(lo2, timeZone)) return;
    return set();
  }
  const hi = chat.sideAt;
  const lo = hi - (chat.sideSpan ?? 0);
  // 整个在记着的之后：又有了更新（晚不到一分钟的不算：显示只到分钟，不为这个反复写存储）
  if (lo2 >= hi) {
    if (date.at - hi >= MINUTE) set();
    return;
  }
  // 整个在记着的之前：对不上（Muse 换了写法、电脑的钟改过），信刚读到的
  if (date.at < lo || (date.at === lo && hi > lo)) return set();
  const nhi = Math.min(hi, date.at);
  const nlo = Math.max(lo, lo2);
  // 收窄不到一分钟的不记（显示只到分钟），免得为这个反复写存储
  if (hi - nhi < MINUTE && nlo - lo < MINUTE) return;
  if (nhi !== hi) chat.sideDay = date.day;
  chat.sideAt = nhi;
  if (nhi - nlo > 0) chat.sideSpan = nhi - nlo;
  else delete chat.sideSpan;
}

/** 刚对上会话 ID 的旁聊：之前只按标题记着的那一条知道的日期并过来 */
function absorb(chat: MuseChat, old: MuseChat): void {
  if (old.firstSeenAt && (!chat.firstSeenAt || old.firstSeenAt < chat.firstSeenAt)) chat.firstSeenAt = old.firstSeenAt;
  if (old.sideDay && (!chat.sideDay || old.sideDay > chat.sideDay || (old.sideDay === chat.sideDay && old.sideAt !== undefined && chat.sideAt === undefined))) {
    chat.sideDay = old.sideDay;
    delete chat.sideAt;
    delete chat.sideSpan;
    if (old.sideAt !== undefined) {
      chat.sideAt = old.sideAt;
      if (old.sideSpan) chat.sideSpan = old.sideSpan;
    }
  }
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
    const withId = new Set(snap.rows.map((r) => r.id).filter((x): x is string => x !== undefined));
    const nth = new Map<string, number>();
    /** 这一次按会话 ID 读到的行各自的标题：同名、只有标题的旧条目并进来 */
    const linkedTitles: [string, string][] = [];
    let unlinkedRows = 0;
    let order = 0;
    for (const row of snap.rows) {
      const { title, date } = readMuseRow(row, now, timeZone);
      let key = row.id;
      if (key === undefined) {
        if (!title) continue;
        // 这一行没带会话 ID：以前对上过会话 ID 的同名旁聊（这一次还没被别的行认领）就是它；否则先按标题记
        const known = Object.values(chats)
          .filter((c) => c.id !== MUSE_MAIN_ID && !isMuseUnlinkedId(c.id) && c.title === title && !present.has(c.id) && !withId.has(c.id))
          .sort((a, b) => Number(a.goneSince !== undefined) - Number(b.goneSince !== undefined) || (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) || (a.id < b.id ? -1 : 1))[0];
        if (known) key = known.id;
        else {
          const n = nth.get(title) ?? 0;
          nth.set(title, n + 1);
          key = museUnlinkedId(title, n);
          unlinkedRows++;
        }
      } else if (title) linkedTitles.push([key, title]);
      present.add(key);
      const chat = edit(key);
      if (title) chat.title = title;
      chat.order = order++;
      delete chat.goneSince;
      if (date) noteSideDate(chat, date, timeZone);
    }
    // 刚对上会话 ID 的：之前只按标题记着的那一条（这一次没有别的同名行认领它）并进来，免得同一个旁聊出现两次
    for (const [id, title] of linkedTitles) {
      const old = Object.values(chats).find((c) => isMuseUnlinkedId(c.id) && c.title === title && !present.has(c.id));
      if (!old) continue;
      absorb(edit(id), old);
      delete chats[old.id];
    }
    // 列表下面还有"显示更多"没展开时，没显示出来的不等于不在了（刷新页面后列表会收起来）：这时不动它们，排在显示出来的后面。
    // 有的行没对上会话 ID 时也一样：以前按会话 ID 记下的旁聊可能就是其中哪一行，只是还没对上，不能当成不在了
    const keep = snap.more === true || unlinkedRows > 0;
    let tail = order;
    const absent = Object.values(chats)
      .filter((c) => c.id !== MUSE_MAIN_ID && !present.has(c.id))
      .sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) || (a.id < b.id ? -1 : 1));
    for (const chat of absent) {
      if (isMuseUnlinkedId(chat.id)) {
        // 只按标题记着的：列表读全了而它不在（改了名、删了、对上了会话 ID），就不留了
        if (snap.more) {
          if (chat.order !== tail) edit(chat.id).order = tail;
          tail++;
        } else delete chats[chat.id];
      } else if (chat.goneSince !== undefined) {
        if (chat.order !== undefined) delete edit(chat.id).order;
      } else if (keep) {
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
    if (unlinkedRows > 0) next.sideCount = order;
    else delete next.sideCount;
  }

  // 列表收起来之后才对上的（DECISIONS §148）：只按标题记着的那一条换成会话 ID，位置照旧
  const linked = snap.linked;
  if (linked) {
    const twins = Object.values(chats).filter((c) => isMuseUnlinkedId(c.id) && c.title === linked.title);
    const old = twins.find((c) => c.order === linked.index) ?? twins[0];
    const chat = edit(linked.id);
    chat.title = linked.title;
    if (old) {
      absorb(chat, old);
      if (old.order !== undefined) chat.order = old.order;
      delete chat.goneSince;
      delete chats[old.id];
    }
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
    const same = chat.last && chat.last.text === conv.text && !!chat.last.blank === !!conv.blank && chat.last.role === conv.role && !!chat.last.cut === !!conv.cut && chat.last.how === conv.how;
    // 内容没变时也把"读到的时刻"往后挪（它用来判断这条是不是在最近一次更新之后读的），但一天里只挪一次，免得一直写存储
    if (!same || !chat.last || dayKey(chat.last.readAt, timeZone) !== dayKey(now, timeZone)) {
      chat.last = { text: conv.text, readAt: now, how: conv.how, ...(conv.blank ? { blank: true } : {}), ...(conv.cut ? { cut: true } : {}), ...(conv.role ? { role: conv.role } : {}) };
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
  /** 更新的钟点 HH:MM（24 小时制，本机时区）；只知道是哪一天时没有 */
  time?: string;
  /** 这个钟点是按 Muse 左侧栏上的相对时间（"1h"）推算的，实际可能更早：最早到什么时候 */
  timeFrom?: number;
  updated?: MuseUpdated;
  /** 更新日期就是今天 */
  today: boolean;
  /** 左侧栏里读到了标题、但还不知道它的会话 ID（没法从这里打开，最后一条也读不到；在 Muse 里打开它一次就对上） */
  unlinked: boolean;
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
  /** 其中还没对上会话 ID 的有几个 */
  unlinked: number;
}

/** YYYY-MM-DD → YYYY/MM/DD */
export const museDateText = (day: string): string => day.replaceAll('-', '/');

export const museChatTitle = (chat: MuseChat): string => chat.title || (chat.id === MUSE_MAIN_ID ? MUSE_MAIN_TITLE : `旁聊 ${chat.id.slice(0, MUSE_CHATS.shortIdChars)}…`);

/** 排序用的日子：知道更新日期的就是那一天；不知道的借左侧栏里排在它上面、离它最近的那个知道日期的（见 museChatList） */
type Sortable = MuseChatRow & { sortDay: string };

function compareRows(a: Sortable, b: Sortable): number {
  // 日期新的在前；连借都借不到的排在最后
  if (a.sortDay !== b.sortDay) return a.sortDay < b.sortDay ? 1 : -1;
  // 同一天：主聊天不在左侧栏的顺序里，先排在最前（知道它的钟点时再按钟点挪到该在的位置，见 museChatList）；
  // 然后按左侧栏里的顺序（Muse 自己把最近聊过的排在上面，比这边记下的时刻可靠）；不在左侧栏顺序里的按时刻；再不行，知道日期的在前
  if (a.main !== b.main) return a.main ? -1 : 1;
  const oa = a.chat.order ?? Number.MAX_SAFE_INTEGER;
  const ob = b.chat.order ?? Number.MAX_SAFE_INTEGER;
  if (oa !== ob) return oa - ob;
  const ta = a.updated?.at ?? 0;
  const tb = b.updated?.at ?? 0;
  if (ta !== tb) return tb - ta;
  if (!!a.updated !== !!b.updated) return a.updated ? -1 : 1;
  return a.chat.id < b.chat.id ? -1 : a.chat.id > b.chat.id ? 1 : 0;
}

/**
 * 「Muse」页的列表：全部聊天（含主聊天）按更新时间从新到旧，带上日期、是不是今天更新的。
 * Muse 只在鼠标停在某一行上时显示日期，所以不少旁聊的日期是不知道的：它们不显示日期，排序时跟着左侧栏里的顺序走——
 * 排在"左侧栏里在它上面、离它最近、知道日期的那一个"后面（Muse 把最近聊过的排在上面，它不会比那一个更新）；
 * 上面一个知道日期的都没有时，排在下面离它最近的那一个前面。
 */
export function museChatList(state: MuseChatsState, timeZone: string, todayKey: string): MuseChatList {
  const all: Sortable[] = [];
  for (const chat of Object.values(state.chats)) {
    const updated = museUpdated(chat, timeZone);
    const main = chat.id === MUSE_MAIN_ID;
    const time = museClockText(updated, timeZone);
    const approx = time !== undefined && (updated?.span ?? 0) > MUSE_CHATS.clockApproxSpanMs;
    all.push({
      chat,
      main,
      title: museChatTitle(chat),
      today: updated?.day === todayKey,
      unlinked: isMuseUnlinkedId(chat.id),
      stale: !!chat.last && !!updated && dayKey(chat.last.readAt, timeZone) < updated.day,
      ...(updated ? { updated, date: museDateText(updated.day) } : {}),
      ...(time !== undefined ? { time } : {}),
      ...(approx ? { timeFrom: (updated?.at ?? 0) - (updated?.span ?? 0) } : {}),
      sortDay: updated?.day ?? '',
    });
  }
  const side = all.filter((r) => !r.main && r.chat.goneSince === undefined && r.chat.order !== undefined).sort((a, b) => (a.chat.order ?? 0) - (b.chat.order ?? 0));
  let above = '';
  for (const r of side) {
    if (r.updated) above = r.updated.day;
    else r.sortDay = above;
  }
  let below = '';
  for (const r of [...side].reverse()) {
    if (r.updated) below = r.updated.day;
    else if (!r.sortDay) r.sortDay = below;
  }
  const strip = ({ sortDay: _sortDay, ...row }: Sortable): MuseChatRow => row;
  const rows = all.filter((r) => r.main || r.chat.goneSince === undefined).sort(compareRows);
  // 主聊天不在左侧栏的顺序里，上面先排在它那一天的最前。知道它的钟点时，挪到同一天里"钟点比它晚的最后一个旁聊"后面：
  // 那个旁聊和左侧栏里排在它上面的，都比主聊天更新
  const mainAt = rows.findIndex((r) => r.main);
  const mainRow = rows[mainAt];
  if (mainRow?.time !== undefined) {
    let after = mainAt;
    for (let i = mainAt + 1; i < rows.length && rows[i]?.sortDay === mainRow.sortDay; i++) {
      const r = rows[i];
      if (r?.time !== undefined && r.updated?.day === mainRow.updated?.day && (r.updated?.at ?? 0) > (mainRow.updated?.at ?? 0)) after = i;
    }
    // 先把主聊天拿出来，后面的都往前挪了一位：原来排第 after 个的现在是第 after − 1 个，主聊天插在它后面
    if (after > mainAt) rows.splice(after, 0, ...rows.splice(mainAt, 1));
  }
  const gone = all.filter((r) => !r.main && r.chat.goneSince !== undefined).sort(compareRows);
  const sideRows = rows.filter((r) => !r.main);
  return { rows: rows.map(strip), gone: gone.map(strip), sideCount: state.sideCount ?? sideRows.length, unlinked: sideRows.filter((r) => r.unlinked).length };
}

/** 「逐个读一遍」要读哪些：最后一条还没读到的，和读过之后又有更新的（按列表的顺序）。还没对上会话 ID 的没有网址可开，不在内 */
export function museChatsToRead(list: MuseChatList): string[] {
  return list.rows.filter((r) => !r.unlinked && (!r.chat.last || r.stale)).map((r) => r.chat.id);
}

// ── 固定在 muse.ai 左侧的会话列表（2026-12-28，DECISIONS §148）──

export const MUSE_PIN_MSG = {
  /** 侧边栏 → 固定脚本：现在固定住了没有 */
  getState: 'tubemuse:muse-pin:get-state',
  /** 固定脚本 → 侧边栏：情况变了 */
  state: 'tubemuse:muse-pin:state',
} as const;

/** 固定列表里的一行。key 是本机的键：会话 ID，或只读到标题时的 "~…" */
export interface MusePinRow {
  key: string;
  title: string;
  /** 同名的第几个（0 起）：在 Muse 自己的列表里找它时用 */
  nth: number;
  /** 没有会话 ID：不能按网址打开，只能在 Muse 自己的列表里点它 */
  unlinked: boolean;
}

/**
 * 固定列表里的旁聊：和 Muse 自己的列表一样的顺序（不按日期重排）；已经不在 Muse 列表里的不列。
 * 没读到标题的也不列：那是只从网址知道的，多半就是列表里某个还没对上的，列出来会重复。
 */
export function musePinRows(state: MuseChatsState): MusePinRow[] {
  const nth = new Map<string, number>();
  // 上一次读到的列表里就这么多行：以前按会话 ID 记下、这一次没在列表里对上的排在它们后面（可能已经改名或删了），不列；列表没展开完时照列
  const shown = state.more ? Number.POSITIVE_INFINITY : (state.sideCount ?? Number.POSITIVE_INFINITY);
  return Object.values(state.chats)
    .filter((c) => c.id !== MUSE_MAIN_ID && c.goneSince === undefined && c.order !== undefined && c.order < shown && !!c.title)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.id < b.id ? -1 : 1))
    .map((c) => {
      const n = nth.get(c.title) ?? 0;
      nth.set(c.title, n + 1);
      return { key: c.id, title: c.title, nth: n, unlinked: isMuseUnlinkedId(c.id) };
    });
}

/** 固定的那一列多宽：窗口宽时 maxWidth，窄时按比例收，给对话区留地方 */
export function musePinWidth(available: number): number {
  return Math.round(Math.min(MUSE_PIN.maxWidth, Math.max(MUSE_PIN.minWidth, available * MUSE_PIN.share)));
}

/**
 * off 没选固定（或 Muse 聊天列表在设置里关着）；pinned 固定住了，对话区让开了；cover 列表显示着，但没能让对话区让开，盖住了它左边一部分；
 * empty 固定住了，但还没读到过会话；native Muse 自己的列表就常驻在页面上，不用再放一份
 */
export type MusePinStatus = 'off' | 'pinned' | 'cover' | 'empty' | 'native';

export interface MusePinState {
  status: MusePinStatus;
  /** 列出了几个旁聊 */
  count: number;
}

const PIN_STATUS: readonly MusePinStatus[] = ['off', 'pinned', 'cover', 'empty', 'native'];

export function sanitizeMusePinState(raw: unknown): MusePinState | undefined {
  const s = raw as Partial<MusePinState> | undefined;
  if (!s || typeof s !== 'object' || !PIN_STATUS.includes(s.status as MusePinStatus)) return undefined;
  return { status: s.status as MusePinStatus, count: typeof s.count === 'number' && Number.isInteger(s.count) && s.count >= 0 ? Math.min(s.count, MUSE_CHATS.maxRows) : 0 };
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
  /** 其中几个没读到会话 ID（那几行不是链接、也没对上当前打开的这个聊天） */
  unlinked?: number;
  more: boolean;
  /** 页面脚本读这一页时出了错（照实说，不装作没事） */
  error?: string;
  /** 当前聊天的最后一条消息：认出来了没有、怎么认的、读稳了没有 */
  conversation?: { how: MuseHow; settled: boolean; blank?: boolean };
}

export function sanitizeMuseTabState(raw: unknown): MuseTabState | undefined {
  const s = raw as Partial<MuseTabState> | undefined;
  if (!s || typeof s !== 'object' || typeof s.enabled !== 'boolean') return undefined;
  const c = s.conversation;
  return {
    enabled: s.enabled,
    rows: typeof s.rows === 'number' && Number.isInteger(s.rows) && s.rows >= 0 ? Math.min(s.rows, MUSE_CHATS.maxRows) : 0,
    more: s.more === true,
    ...(typeof s.unlinked === 'number' && Number.isInteger(s.unlinked) && s.unlinked > 0 ? { unlinked: Math.min(s.unlinked, MUSE_CHATS.maxRows) } : {}),
    ...(typeof s.error === 'string' && s.error ? { error: cleanText(s.error, 200) } : {}),
    ...(isMuseChatId(s.current) ? { current: s.current } : {}),
    ...(c && typeof c === 'object' && HOWS.includes(c.how) ? { conversation: { how: c.how, settled: c.settled === true, ...(c.blank === true ? { blank: true } : {}) } } : {}),
  };
}
