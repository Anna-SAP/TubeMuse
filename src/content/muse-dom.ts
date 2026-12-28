// Muse 网页版的两个页面脚本（只读的 muse-chats.ts、固定会话列表的 muse-pin.ts）共用的认法：几种界面文案、元素自己的文字、页面结构摘要。
// 这里只读页面，不写、不点、不发请求——它会被打进两个脚本，只读的那个照旧过它自己那一套构建时检查。

import { MUSE_MAIN_ID, museChatIdFromUrl, museIsPlayerClock, museMessageLabel, parseMuseDate } from '../core/muse-chats';

/**
 * 两个脚本在页面里怎么互相知会：同一个扩展的页面脚本共用一个隔离环境（页面自己的脚本看不到），各自把对方要用的函数放在这里。
 * 每次用时再取，不管谁先载入；对方没载入（或停了）就是没有。
 */
export interface MuseShared {
  /** 只读脚本：现在就看一眼页面、把读到的交出去（Muse 自己的列表刚打开、马上要关时用） */
  look?: () => void;
  /** 只读脚本：你在固定列表里点了一个聊天，接下来要点的是 Muse 列表里的这一行——和你亲手点它一样记下来，好和网址里的会话对上 */
  press?: (row: Element) => void;
  /** 固定脚本：页面结构摘要里关于"固定会话列表"的那一段 */
  pinReport?: () => string;
}

export const museShared: MuseShared = ((globalThis as { __tubemuseMuse?: MuseShared }).__tubemuseMuse ??= {});

export const squash = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();
export const NAV = 'nav, aside, [role="navigation"], [role="complementary"]';
/** 左侧栏里"旁聊"这个分组标题（几种界面语言） */
export const SIDE_HEADING = /^(旁聊|副聊天室|side chats?|サイドチャット)$/i;
export const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
export const CLICKABLE = 'a, button, [role="button"], [role="link"], [role="option"], [role="treeitem"], [role="menuitem"], [role="tab"], [role="listitem"], li, [tabindex]';
/** 这个元素自己直接带着的文字（不算子元素里的） */
export function ownText(el: Element): string {
  let t = '';
  for (const n of el.childNodes) if (n.nodeType === Node.TEXT_NODE) t += n.nodeValue ?? '';
  return squash(t);
}

export const COMPOSER = 'textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"]';

// ── 页面结构摘要用的（排查用；只有标签名、属性名和少数无关内容的属性值，聊天的标题和文字一律换成字数）──

export const SAFE_ATTRS = new Set(['role', 'data-testid', 'data-state', 'data-active', 'data-selected', 'data-current', 'aria-hidden', 'aria-current', 'aria-expanded', 'aria-selected', 'aria-haspopup', 'tabindex', 'datetime', 'type', 'dir', 'class']);

export function describeText(t: string, now: number, tz: string): string {
  const s = squash(t);
  if (!s) return '';
  if (parseMuseDate(s, now, tz) || museIsPlayerClock(s)) return `"${s}"`;
  const label = museMessageLabel(s);
  return label ? `«标注:${label.role}+${label.text.length}字»` : `«${s.length}字»`;
}

export function skeleton(el: Element, depth: number, budget: { n: number }, indent: string, now: number, tz: string, star?: Element): string {
  if (budget.n-- <= 0) return `${indent}…\n`;
  const attrs = [...el.attributes].map((a) => {
    if (SAFE_ATTRS.has(a.name)) return `${a.name}="${a.value.slice(0, 80).replace(UUID, '«UUID»')}"`;
    if (a.name === 'href') {
      const id = museChatIdFromUrl((el as HTMLAnchorElement).href ?? '');
      return `href=${id === undefined ? '其他' : id === MUSE_MAIN_ID ? '主聊天' : '旁聊'}`;
    }
    if (a.name === 'aria-label' || a.name === 'title' || a.name === 'placeholder') return `${a.name}=${describeText(a.value, now, tz)}`;
    return a.name;
  });
  let out = `${indent}${el === star ? '★ ' : ''}<${el.tagName.toLowerCase()}${attrs.length ? ` ${attrs.join(' ')}` : ''}>\n`;
  for (const n of el.childNodes) {
    if (n.nodeType === Node.TEXT_NODE) {
      const t = describeText(n.nodeValue ?? '', now, tz);
      if (t) out += `${indent}  ${t}\n`;
    } else if (n.nodeType === Node.ELEMENT_NODE) {
      out += depth > 0 ? skeleton(n as Element, depth - 1, budget, `${indent}  `, now, tz, star) : `${indent}  <${(n as Element).tagName.toLowerCase()} …>\n`;
    }
  }
  return out;
}

export const chain = (el: Element | null | undefined): string => {
  const parts: string[] = [];
  for (let e = el?.parentElement, i = 0; e && i < 8; e = e.parentElement, i++) parts.push(`${e.tagName.toLowerCase()}${e.getAttribute('role') ? `[role=${e.getAttribute('role')}]` : ''}(${e.childElementCount})`);
  return parts.join(' < ');
};

