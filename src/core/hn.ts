// 「文章」页的 Hacker News 支持（2026-12-30 新增，见 DECISIONS §157）：把列表页上一条一条的文字变成文章、认出当前是哪种列表、标题译名的缓存。
// 纯逻辑，HN 脚本、侧边栏、服务层共用。只认页面上已经有的东西：标题、来源域名、点数、评论数、作者、时间；不打开任何链接。
// 标题是陌生人写的，一律当不可信输入：文字限长，链接只认 http(s)，发给大模型时只当数据。

import { EMAIL, HN } from '../config/defaults';
import { cleanText } from './collection';
import type { EmailArticle } from './email';
import { hashString } from './text';

const HN_SITE = 'news.ycombinator.com';
const HN_ITEM = `https://${HN_SITE}/item?id=`;

/** HN 脚本从一行条目上读到的原文（都是页面上写着的字，还没有认） */
export interface HnRow {
  /** 条目编号（<tr class="athing" id="…">） */
  id: string;
  title: string;
  href: string;
  /** 标题后面括号里的来源："github.com/simeronai"；站内帖没有 */
  site?: string;
  /** "1280 points" */
  points?: string;
  author?: string;
  /** "6 hours ago" */
  age?: string;
  /** 时间上的悬停提示："2026-04-16T04:06:39 1776312399" */
  ageTitle?: string;
  /** "668 comments"、"1 comment"、"discuss" */
  comments?: string;
}

/** 侧边栏问到 HN 页面时的回答（和邮件脚本回答同一种消息，靠 page 区分） */
export interface HnTabState {
  page: 'hn';
  /** list：条目列表；other：评论页、个人页之类，不是列表；unreadable：本该是列表，却一条都没认出来（HN 临时出错或改版） */
  kind: 'list' | 'other' | 'unreadable';
  /** "首页""new · 第 2 页" */
  list: string;
  articles: EmailArticle[];
}

/** 只用来跟踪来路的参数。别的都留着：HN 上的链接是公开的，source、ref、id 这些可能是地址的一部分，去掉会打不开 */
const TRACKING = /^(?:utm_[a-z_]+|fbclid|gclid|igshid|mc_cid|mc_eid)$/i;

/** 条目的链接：只认 http(s)，去掉跟踪参数和账号密码。和邮件不同，站点首页、X 上的帖子也算——HN 上的每一条都是有人特意投的 */
function hnUrl(href: unknown): string | undefined {
  if (typeof href !== 'string') return undefined;
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return undefined;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined;
  const drop: string[] = [];
  // 不展开 keys() 的迭代器，原因见 core/email.ts 的 canonicalArticleUrl（DECISIONS §69）
  u.searchParams.forEach((_v, k) => TRACKING.test(k) && drop.push(k));
  for (const k of drop) u.searchParams.delete(k);
  u.username = '';
  u.password = '';
  return u.toString();
}

const firstNumber = (s: string | undefined): number | undefined => {
  const m = /^([\d,]+)\b/.exec(s?.trim() ?? '');
  return m ? Number(m[1]!.replace(/,/g, '')) : undefined;
};

/** 悬停提示里的时刻：后面的 Unix 秒数优先，没有就认前面的 UTC 时间 */
function postedAt(title: string | undefined): number | undefined {
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)Z?(?:\s+(\d{9,11}))?$/.exec(title?.trim() ?? '');
  if (!m) return undefined;
  const at = m[2] ? Number(m[2]) * 1000 : Date.parse(`${m[1]}Z`);
  return Number.isFinite(at) ? at : undefined;
}

/** 一行条目 → 文章。编号、标题、链接缺一样就不要；招聘帖没有点数、作者和评论，照样列 */
export function hnArticle(row: HnRow): EmailArticle | undefined {
  // Ask HN 这类站内帖：链接是"item?id=…"，没有来源域名
  const self = !row.site && /(?:^|\/)item\?id=(\d{1,12})$/.exec(row.href);
  const comments = /^discuss$/i.test(row.comments?.trim() ?? '') ? 0 : /comment/i.test(row.comments ?? '') ? firstNumber(row.comments) : undefined;
  return sanitizeHnArticle({
    hnId: row.id,
    title: row.title,
    url: self ? `${HN_ITEM}${self[1]}` : row.href,
    site: row.site,
    points: /point/i.test(row.points ?? '') ? firstNumber(row.points) : undefined,
    author: row.author,
    responses: comments,
    age: row.age,
    postedAt: postedAt(row.ageTitle),
  });
}

const isCount = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;

/** 校验一条 HN 条目（来自页面或存储）。ID 用条目编号，不用链接的哈希：和邮件里的文章各记各的分数，互不影响 */
export function sanitizeHnArticle(raw: unknown): EmailArticle | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const url = hnUrl(r.url);
  const title = cleanText(r.title, EMAIL.titleMaxChars);
  if (typeof r.hnId !== 'string' || !/^\d{1,12}$/.test(r.hnId) || !url || !title) return undefined;
  const author = cleanText(r.author, EMAIL.nameMaxChars);
  const age = cleanText(r.age, 40);
  const titleZh = cleanText(r.titleZh, HN.titleZhMaxChars);
  return {
    id: `hn-${r.hnId}`,
    hnId: r.hnId,
    title,
    url,
    site: cleanText(r.site, EMAIL.nameMaxChars) || new URL(url).hostname.replace(/^www\./, ''),
    ...(author ? { author } : {}),
    ...(isCount(r.points) ? { points: r.points } : {}),
    ...(isCount(r.responses) ? { responses: r.responses } : {}),
    ...(age ? { age } : {}),
    ...(isCount(r.postedAt) ? { postedAt: r.postedAt } : {}),
    ...(titleZh ? { titleZh } : {}),
  };
}

const UNITS: Record<string, string> = { second: '秒', minute: '分钟', hour: '小时', day: '天', month: '个月', year: '年' };

/** "6 hours ago" → "6 小时前"。认不出的写法（"on Dec 3, 2025"）原样给 */
export function hnAge(age: string): string {
  const m = /^(\d+) (second|minute|hour|day|month|year)s? ago$/i.exec(age);
  return m ? `${m[1]} ${UNITS[m[2]!.toLowerCase()]}前` : age;
}

/** 条目列表的路径 → 界面上怎么叫（照 HN 顶栏的写法） */
const LISTS: Record<string, string> = {
  '': '首页',
  news: '首页',
  newest: 'new',
  front: 'past',
  best: 'best',
  active: 'active',
  show: 'show',
  shownew: 'show · new',
  ask: 'ask',
  jobs: 'jobs',
  launches: 'launches',
  classic: 'classic',
  pool: 'pool',
  invited: 'invited',
  noobstories: 'noobstories',
};

/**
 * 这一页是什么。rows 是页面上认出来的条目数：别的列表（某个网站的、某个人投的）路径很多，认得出条目就算列表；
 * 条目自己的评论页最上面也有一条标题，按路径排除。
 */
export function hnPage(pathname: string, search: string, rows: number): Pick<HnTabState, 'kind' | 'list'> {
  const seg = pathname.split('/').pop() ?? '';
  const known = Object.hasOwn(LISTS, seg) ? LISTS[seg]! : undefined;
  if (seg === 'item' || (known === undefined && !rows)) return { kind: 'other', list: '' };
  const q = new URLSearchParams(search);
  const p = Number(q.get('p'));
  const n = Number(q.get('n'));
  const where = p > 1 ? ` · 第 ${p} 页` : n > 1 ? ` · 第 ${n} 条起` : '';
  return { kind: rows ? 'list' : 'unreadable', list: `${known ?? seg}${where}` };
}

// ── 标题译名 ──

export interface TitleZh {
  zh: string;
  at: number;
  model: string;
}

/** 键是标题原文的哈希：同一条在别的列表里再出现不用再译；HN 管理员改了标题，旧译名自然对不上 */
export type TitleZhs = Record<string, TitleZh>;

export const titleKey = (title: string): string => hashString(title);

/** 给条目配上译过的名字（存着的译名在前，收藏时一起存下的那份兜底） */
export function withTitles<T extends EmailArticle>(articles: readonly T[], titles: TitleZhs): T[] {
  return articles.map((a) => {
    const zh = a.hnId ? titles[titleKey(a.title)]?.zh : undefined;
    return zh ? { ...a, titleZh: zh } : a;
  });
}

/** 大模型的回答：逐条校验。没发过去的编号、空的译名不要（由调用方报告"没译出来"，不拿原文充数） */
export function parseTitles(value: unknown, refs: ReadonlyMap<string, string>): Map<string, string> {
  const out = new Map<string, string>();
  const items = (value as { items?: unknown } | undefined)?.items;
  if (!Array.isArray(items)) return out;
  for (const raw of items) {
    const r = (raw ?? {}) as Record<string, unknown>;
    const title = typeof r.id === 'string' ? refs.get(r.id) : undefined;
    const zh = cleanText(r.zh, HN.titleZhMaxChars);
    if (title && zh) out.set(title, zh);
  }
  return out;
}
