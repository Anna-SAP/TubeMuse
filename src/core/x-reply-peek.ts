// 回复徽章的悬停预览（2026-12-24 新增，见 DECISIONS §128）的纯逻辑：不碰页面、不发请求，可以脱离浏览器单独测。
// - 从 X 帖子页的 HTML 里找出"这条回复接的是哪一条"和那一条的作者、正文、第一张图、发布时间（parseXReplyParent）。
//   页面里带着 X 自己渲染用的会话数据（<script> 里的 JSON 字符串）；只从里面取这几样，别的不看。
// - 认不出来就说认不出来：接的是哪一条只认 X 数据里写明的那个 ID，不按页面上的先后去猜。
// HTML 和里面的数据都是不可信输入：全部当文字，长度截断，图片只认 X 的媒体域名。

import { X_CONTEXT } from '../config/defaults';
import { clip, wellFormed } from './text';

/** 预览里显示的一条帖子 */
export interface XPeekPost {
  id: string;
  name: string;
  /** 用户名（不带 @） */
  handle: string;
  /** 正文（截到 X_CONTEXT.peek.maxChars，截断的以"…"结尾）；只有图片 / 视频时是空的 */
  text: string;
  /** 第一张图（或视频封面）的地址；没有是空的 */
  image: string;
  /** 发布时间（毫秒）；算不出来是 0 */
  at: number;
}

/** gone = X 的数据里写明接的那一条看不到（已删除、受保护、账号停用）；unparsed = 没认出会话数据 */
export type XPeekResult = { status: 'found'; post: XPeekPost } | { status: 'gone' } | { status: 'unparsed' };

/** 帖子 ID 里带着发布时间（X 的雪花 ID：高位是从 2010-11-04 起的毫秒数）；不像样的返回 0 */
export function xPostedAt(id: string): number {
  if (!/^\d{5,25}$/.test(id)) return 0;
  const at = Number(BigInt(id) >> 22n) + 1_288_834_974_657;
  // 2010 年之前的短 ID 不带时间；太靠后的不是真的
  return Number(id) > 1e15 && at < 4_102_444_800_000 ? at : 0;
}

/** 图片地址 → 可以放进预览的缩略图地址：只认 X 的媒体域名上的帖子图片和视频封面（头像、表情、卡片图标不算）；别的返回空 */
export function xPeekImage(url: unknown, origins: readonly string[]): string {
  if (typeof url !== 'string') return '';
  try {
    const u = new URL(url);
    if (!origins.includes(u.origin) || !/^\/(?:[a-z]+\/)?(?:media|ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb)\/[\w./-]+$/.test(u.pathname)) return '';
    const format = u.searchParams.get('format');
    return `${u.origin}${u.pathname}?${format && /^[a-z]{3,4}$/.test(format) ? `format=${format}&` : ''}name=small`;
  } catch {
    return '';
  }
}

/** 预览用的正文：去掉首尾空白、连着的空行，截到上限 */
export function xPeekText(text: string): string {
  const t = wellFormed(text)
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
  const chars = [...t];
  return chars.length > X_CONTEXT.peek.maxChars ? `${chars.slice(0, X_CONTEXT.peek.maxChars).join('').trimEnd()}…` : t;
}

const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** 页面里那些 `"{\"data\":…}"` 字符串 → 解析好的 JSON。字符串是脚本里的写法（带 \x3C 这类转义），坏的跳过 */
function* embeddedData(html: string): Generator<unknown> {
  const START = '"{\\"data\\"';
  for (let i = html.indexOf(START); i >= 0; ) {
    let end = i + 1;
    while (end < html.length && html[end] !== '"') end += html[end] === '\\' ? 2 : 1;
    if (end >= html.length) return;
    const literal = html.slice(i, end + 1).replace(/\\(?:x([0-9a-fA-F]{2})|([\s\S]))/g, (m, hex: string | undefined, c: string | undefined) => (hex ? `\\u00${hex}` : c === "'" ? c : m));
    try {
      yield JSON.parse(JSON.parse(literal) as string);
    } catch {
      // 这一段不是完整的 JSON：看下一段
    }
    i = html.indexOf(START, end + 1);
  }
}

/** 把数据里带 rest_id 的对象都过一遍（不递归，免得层数太深时出错） */
function eachPost(root: unknown, visit: (id: string, o: Record<string, unknown>) => void): void {
  const queue: unknown[] = [root];
  for (let n = 0; queue.length && n < X_CONTEXT.peek.maxNodes; n++) {
    const v = queue.pop();
    if (!v || typeof v !== 'object') continue;
    const o = obj(v);
    if (o && typeof o.rest_id === 'string') visit(o.rest_id, o);
    for (const child of Object.values(v)) if (child && typeof child === 'object') queue.push(child);
  }
}

const unescapeHtml = (s: string): string => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** X 数据里的一条帖子 → 预览；缺作者或正文字段（只有个空壳）时返回 undefined */
function peekPost(id: string, o: Record<string, unknown>, origins: readonly string[]): XPeekPost | undefined {
  const details = obj(o.details);
  const user = obj(obj(obj(obj(o.core)?.user_results)?.result)?.core);
  const handle = str(user?.screen_name);
  if (!details || typeof details.full_text !== 'string' || !/^[A-Za-z0-9_]{1,15}$/.test(handle)) return undefined;
  // 露出来的那一段：去掉开头的"@某某"和末尾的媒体短链接（按字符数，不是按 UTF-16）
  const all = [...details.full_text];
  const range = Array.isArray(details.display_text_range) ? details.display_text_range : [];
  const [from, to] = [range[0], range[1]].map((n) => (typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : undefined));
  let text = unescapeHtml((from !== undefined && to !== undefined && from <= to ? all.slice(from, to) : all).join(''));
  // 正文里的短链接换成 X 显示的那种写法（只当文字，不做成链接）
  for (const e of Array.isArray(o.url_entities) ? o.url_entities : []) {
    const link = obj(e);
    if (str(link?.url) && str(link?.display_url)) text = text.replaceAll(str(link?.url), str(link?.display_url));
  }
  const media = (Array.isArray(o.media_entities2) ? o.media_entities2 : []).map((m) => xPeekImage(obj(m)?.media_url_https, origins)).find((u) => !!u) ?? '';
  const at = typeof details.created_at_ms === 'number' && details.created_at_ms > 0 ? details.created_at_ms : xPostedAt(id);
  return { id, name: clip(wellFormed(str(user?.name)).replace(/\s+/g, ' ').trim(), X_CONTEXT.maxNameChars), handle, text: xPeekText(text), image: media, at };
}

/**
 * 回复 replyId 的帖子页 HTML → 它接的那一条。先找 X 写明的"接的是哪一条"（reply_to_results.rest_id），再找那一条的内容：
 * - 数据里没有这条回复 → unparsed；
 * - 有这条回复，但没写接的是哪一条、或那一条只剩个空壳 → gone（X 对已删除、受保护、停用账号的帖子都是这样）。
 */
export function parseXReplyParent(html: string, replyId: string, origins: readonly string[]): XPeekResult {
  let seen = false;
  let parentId = '';
  const found = new Map<string, XPeekPost>();
  for (const data of embeddedData(html)) {
    eachPost(data, (id, o) => {
      if (id === replyId && ('reply_to_results' in o || 'details' in o)) {
        seen = true;
        parentId ||= str(obj(o.reply_to_results)?.rest_id);
      }
      const p = peekPost(id, o, origins);
      if (p && !found.has(id)) found.set(id, p);
    });
  }
  if (!seen) return { status: 'unparsed' };
  const post = parentId && parentId !== replyId ? found.get(parentId) : undefined;
  return post ? { status: 'found', post } : { status: 'gone' };
}
