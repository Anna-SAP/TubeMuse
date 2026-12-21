// Muse 网页版（muse.ai）的页面脚本（2026-12-21 新增，见 DECISIONS §115）：给侧边栏「Muse」页读聊天列表。
// 读的只有：
// - 网址（这一页是主聊天还是哪个旁聊：/thread/<会话 ID>）；
// - 左侧栏里各个旁聊那一行：会话 ID（链接上的；那一行不是链接时看这一行的属性里有没有，再不行就把选中的那一行和网址里的会话对上）、
//   标题，以及那一行上的日期（Muse 只在鼠标停上去时显示它——在页面里就读，不在就等你划过时记下）；
// - 当前打开的这个聊天里最后一条消息的文字（和它上面的时间，如果有）。别的消息、别的页面（资源库、设置等）不读。
// 红线：不发任何网络请求（不调 Muse 的接口）、不往页面写任何东西（一个元素都不加）、不点击或模拟点击 Muse 的任何按钮
// （不会替你发消息、新建 / 删除 / 归档旁聊，也不替你点"显示更多"）、不碰输入框、不碰 Cookie / 页面存储 / 登录状态、
// 不直接写扩展存储（构建时检查）。读到的东西交给扩展后台，校验后只记在本机。
// 注意：登录后的页面结构没法在开发时实测（要用你的账号），下面认列表和消息的办法是照公开的界面文案和网址规则写的、一层一层退着试；
// 认不出来时侧边栏会照实说，并能给出一份不含聊天内容的页面结构摘要供排查。

import { DEFAULT_SETTINGS, MUSE_CHATS } from '../config/defaults';
import {
  MUSE_CHATS_MSG,
  MUSE_MAIN_ID,
  MuseTailWatch,
  museChatIdFromUrl,
  museIsPlayerClock,
  museMessageBody,
  museMessageLabel,
  parseMuseDate,
  type MuseConversationRaw,
  type MuseHow,
  type MuseRole,
  type MuseRowRaw,
  type MuseSnapshot,
  type MuseTabState,
} from '../core/muse-chats';

let enabled: boolean = DEFAULT_SETTINGS.museChats.enabled;
let dead = false;
let lastStateJson = '';
let lastSnapJson = '';
let tab: MuseTabState = { enabled, rows: 0, more: false };
/** 读这一页时出的错（告诉侧边栏，不装作没事） */
let lastError: string | undefined;
/** 当前聊天的最后一条：连着 settleMs 没变才交出去 */
let pending: { sig: string; since: number } | undefined;
let settleTimer: ReturnType<typeof setTimeout> | undefined;
let debounceTimer: ReturnType<typeof setTimeout> | undefined;
/** 左侧栏里选中的那一行和网址里的会话对上了：连着 settleMs 没变才算数（站内换聊天时网址和选中的行不是同时变的） */
let binding: { sig: string; since: number } | undefined;
/** 这一页上确认过：旁聊那一行的属性里带着的 UUID 就是会话 ID（有一行的 UUID 等于网址里的会话 ID） */
let attrIdsOk = false;
/** 上一次找到的"旁聊"分组标题（还在页面上就不重新找） */
let headingCache: Element | undefined;
/** 上一眼按"旁聊"分组标题找到的各行和它们的标题（左侧栏不带网址的那种写法；别的写法时是空的） */
let lastItems: { els: Element[]; titles: string[] } = { els: [], titles: [] };
/** 上一眼的聊天内容所在的那一块（找左侧栏时跳过它） */
let lastSkip: Element | undefined;
/**
 * 你刚在左侧栏里按下的那一行：只记它的标题、是第几行、按下时这一页是哪个聊天。
 * 几秒内网址换成了另一个会话，这一行就是那个会话（比看高亮可靠；脚本只是看着，不拦、不改这次点击）。
 */
let pressed: { title: string; index: number; at: number; from: string | undefined } | undefined;
/** 这样对上的：会话 ID → 那一行的标题和位置。这一页开着期间记着，之后认"选中的是哪一行"时以它为准 */
const pressedIds = new Map<string, { title: string; index: number }>();
/** 亲眼看到新消息的那个聊天，和上一次为它报告的时刻 */
let liveId: string | undefined;
let liveReported: { id: string; at: number } | undefined;
const watch = new MuseTailWatch();

function alive(): boolean {
  try {
    return !!chrome.runtime?.id;
  } catch {
    return false;
  }
}

const squash = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();
const NAV = 'nav, aside, [role="navigation"], [role="complementary"]';
const inNav = (el: Element): boolean => !!el.closest(NAV);
const hasText = (el: Element): boolean => el.tagName !== 'SCRIPT' && el.tagName !== 'STYLE' && squash(el.textContent).length > 0;

const zone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

// ── 左侧栏 ──

/** 页面上指向旁聊的链接（/thread/<会话 ID>），每个会话只取第一个。有导航栏时只看导航栏里的；没有时排除掉消息里的 */
function sideLinks(skip: Element | undefined): HTMLAnchorElement[] {
  const all = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')].filter((a) => {
    const id = museChatIdFromUrl(a.href);
    return id !== undefined && id !== MUSE_MAIN_ID;
  });
  const nav = all.filter(inNav);
  const pool = nav.length ? nav : all.filter((a) => !skip?.contains(a));
  const seen = new Set<string>();
  return pool.filter((a) => {
    const id = museChatIdFromUrl(a.href) ?? '';
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** 这个链接所在的那一行：往上找到只含这一个链接的最大那一层（日期、"更多选项"按钮可能在链接外面） */
function rowOf(a: Element): Element {
  let row = a;
  for (let i = 0; i < 4; i++) {
    const p = row.parentElement;
    if (!p || p === document.body || p.querySelectorAll('a[href]').length !== 1) break;
    row = p;
  }
  return row;
}

/** 一行里的文字，按元素一段一段取：链接里的（第一段是标题）和链接外面的分开 */
function rowTexts(row: Element, a: Element): { link: string[]; extra: string[] } {
  const link: string[] = [];
  const extra: string[] = [];
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  let parent: Element | null = null;
  let buf = '';
  const flush = (): void => {
    const t = squash(buf).slice(0, MUSE_CHATS.rowTextMaxChars);
    const into = parent && a.contains(parent) ? link : extra;
    if (t && into.length < MUSE_CHATS.maxRowTexts) into.push(t);
    buf = '';
  };
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const p = n.parentElement;
    if (!p || p.tagName === 'SCRIPT' || p.tagName === 'STYLE') continue;
    if (p !== parent) {
      flush();
      parent = p;
    }
    buf += n.nodeValue ?? '';
  }
  flush();
  return { link, extra };
}

function readRow(a: HTMLAnchorElement): MuseRowRaw {
  const row = rowOf(a);
  const time = row.querySelector('time[datetime]')?.getAttribute('datetime') ?? undefined;
  const label = squash(a.getAttribute('aria-label') ?? a.getAttribute('title')).slice(0, MUSE_CHATS.titleMaxChars);
  return { id: museChatIdFromUrl(a.href) ?? '', ...rowTexts(row, a), ...(time ? { time } : {}), ...(label ? { label } : {}) };
}

/**
 * Muse 也可能把悬停时的日期放在浮层里（挂在 body 下面，或标着 role="tooltip"，不在那一行里面）：
 * 只有一行正被鼠标指着时，把浮层里整段就是日期的那段文字（或 <time datetime>）算给这一行。
 */
function floatingDate(rowEls: readonly Element[], now: number, tz: string): { index: number; text?: string; time?: string } | undefined {
  const hovered = rowEls.map((row, index) => ({ row, index })).filter((x) => x.row.matches(':hover'));
  const hit = hovered[0];
  if (hovered.length !== 1 || !hit) return undefined;
  const { row, index } = hit;
  let top: Element = row;
  while (top.parentElement && top.parentElement !== document.body) top = top.parentElement;
  const layers = [...document.body.children].filter((x) => x !== top && x.tagName !== 'SCRIPT' && x.tagName !== 'STYLE');
  for (const tip of document.querySelectorAll('[role="tooltip"]')) if (!row.contains(tip) && !layers.some((l) => l.contains(tip))) layers.push(tip);
  for (const layer of layers) {
    for (const x of [layer, ...layer.querySelectorAll('time, span, div, p, small')]) {
      if (x.childElementCount !== 0) continue;
      const iso = x.getAttribute('datetime');
      if (iso && iso.length <= 40 && /^\d{4}-\d{2}-\d{2}T/.test(iso)) return { index, time: iso };
      const t = x.textContent ?? '';
      if (t.length > 40) continue;
      const s = squash(t);
      if (s && parseMuseDate(s, now, tz)) return { index, text: s };
    }
  }
  return undefined;
}

const MORE = /^(显示更多|顯示更多|show more|さらに表示)$/i;

/** 列表下面是不是还有"显示更多"（有的话读到的旁聊不全；脚本不替你点） */
function hasMore(rowEls: readonly Element[], skip: Element | undefined): boolean {
  const first = rowEls[0];
  const last = rowEls.at(-1);
  if (!first || !last) return false;
  let scope: Element | null = first.parentElement;
  while (scope && !scope.contains(last)) scope = scope.parentElement;
  scope = scope?.parentElement ?? scope;
  if (!scope || scope === document.documentElement) return false;
  // 不只看按钮：Muse 的"显示更多"也可能是个没标 role 的元素
  return [...scope.querySelectorAll('button, [role="button"], a, span, div, p')].some((el) => !skip?.contains(el) && (el.childElementCount === 0 || el.matches('button, [role="button"], a')) && MORE.test(squash(el.textContent)));
}

// ── 左侧栏里旁聊那几行不是链接时（2026-12-21 实测：真实的 muse.ai 上找不到带会话网址的链接）──
// 从"旁聊"这个分组标题往下找那一组行：每行读标题和日期；会话 ID 看这一行的属性里有没有，
// 没有就只把"选中的那一行"和网址里的会话 ID 对上（你打开哪个旁聊，哪个就对上）。

/** 左侧栏里"旁聊"这个分组标题（几种界面语言） */
const SIDE_HEADING = /^(旁聊|副聊天室|side chats?|サイドチャット)$/i;
/** 行里不是标题的文字：分组标题、"显示更多"、"旁聊选项"、"新旁聊"这些按钮上给读屏软件看的字 */
const NOT_TITLE = /^(旁聊|副聊天室|side chats?|サイドチャット|旁聊选项|副聊天室選項|side chat options|サイドチャットオプション|新旁聊|新副聊天室|new side chat|新しいサイドチャット)$/i;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** 这些属性里的 UUID 不看：是图片、样式、给人看的字，不是这一行的会话 */
const NOT_ID_ATTRS = new Set(['class', 'style', 'src', 'srcset', 'alt', 'title', 'aria-label', 'd', 'points', 'placeholder']);
const CLICKABLE = 'a, button, [role="button"], [role="link"], [role="option"], [role="treeitem"], [role="menuitem"], [role="tab"], [role="listitem"], li, [tabindex]';
const SELECTED =
  '[aria-current]:not([aria-current="false"]), [aria-selected="true"], [data-active="true"], [data-active=""], [data-selected="true"], [data-selected=""], [data-current="true"], [data-state="active"], [data-state="selected"], [data-state="checked"], [data-state="on"]';

/** 这个元素自己直接带着的文字（不算子元素里的） */
function ownText(el: Element): string {
  let t = '';
  for (const n of el.childNodes) if (n.nodeType === Node.TEXT_NODE) t += n.nodeValue ?? '';
  return squash(t);
}

/** el 里面像"标题"的那些元素：自己直接带着文字，而且不是日期、不是"显示更多"之类 */
function titleLeaves(el: Element, now: number, tz: string): Element[] {
  const out: Element[] = [];
  for (const x of [el, ...el.querySelectorAll('*')]) {
    if (x.tagName === 'SCRIPT' || x.tagName === 'STYLE' || x.tagName === 'TIME') continue;
    const t = ownText(x);
    // 只有符号的（"+""⋯"这种按钮上的字）不是标题
    if (!t || !/[\p{L}\p{N}]/u.test(t) || NOT_TITLE.test(t) || MORE.test(t) || parseMuseDate(t, now, tz)) continue;
    out.push(x);
    if (out.length >= MUSE_CHATS.maxRows * 3) break;
  }
  return out;
}

/** 页面上"旁聊"分组标题所在的元素：导航栏里的优先；消息里碰巧写着"旁聊"两个字的不算 */
function sideHeadings(skip: Element | undefined): Element[] {
  if (headingCache?.isConnected && SIDE_HEADING.test(ownText(headingCache))) return [headingCache];
  headingCache = undefined;
  const found: Element[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const v = n.nodeValue ?? '';
    if (v.length > 40 || !SIDE_HEADING.test(squash(v))) continue;
    const p = n.parentElement;
    if (p && !skip?.contains(p) && p.tagName !== 'SCRIPT' && p.tagName !== 'STYLE' && SIDE_HEADING.test(ownText(p))) found.push(p);
  }
  const nav = found.filter(inNav);
  return nav.length ? nav : found;
}

/** 一组挨着的元素（region，都是 top 的子元素）里的行：leaves 是里面像标题的那些元素 */
function rowsIn(region: readonly Element[], leaves: readonly Element[], top: Element): Element[] {
  const inRegion = (e: Element | null): e is Element => !!e && region.some((r) => r.contains(e));
  // 每行一个"锚"：标题所在的可以点的那个元素；行不是可以点的元素时，用全部标题的最近公共祖先下面的各个子元素
  const clickable = leaves.map((l) => l.closest(CLICKABLE));
  let anchors: Element[] = [];
  if (clickable.every(inRegion)) anchors = [...new Set(clickable as Element[])];
  if (anchors.length < 2 && leaves.length > 2) {
    let lca: Element | null = leaves[0] ?? null;
    while (lca && !leaves.every((l) => (lca as Element).contains(l))) lca = lca.parentElement;
    if (!lca) return [];
    anchors = lca === top ? [...region] : [...lca.children].filter((c) => leaves.some((l) => c.contains(l)));
  }
  if (!anchors.length) anchors = [...region];
  // 锚往上长到"只含这一行"的最大那一层（日期、"更多选项"按钮可能在锚外面）
  return anchors.slice(0, MUSE_CHATS.maxRows).map((anchor) => {
    let row = anchor;
    for (let i = 0; i < 6; i++) {
      const p: Element | null = row.parentElement;
      if (!p || p === top || !inRegion(p) || anchors.some((o) => o !== anchor && p.contains(o))) break;
      row = p;
    }
    return row;
  });
}

const COMPOSER = 'textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"]';

/**
 * 从一个分组标题往下找那一组行（每个旁聊一个元素，从上到下）。
 * 一层一层往上看"标题这一支后面跟着什么"：标题自己那一小块里只有"+"按钮，往上一层才是列表；
 * 取最先出现两行以上的那一层（只有一个旁聊时取最先出现一行的）。聊天内容、输入框所在的那一块不算。
 */
function rowsUnder(heading: Element, skip: Element | undefined, now: number, tz: string): Element[] {
  let single: Element[] = [];
  const limit = heading.closest(NAV);
  for (let node: Element | null = heading, depth = 0; node && node !== document.body && node !== limit && depth < 8; node = node.parentElement, depth++) {
    const top: Element | null = node.parentElement;
    if (!top) break;
    const sibs: Element[] = [];
    for (let x = node.nextElementSibling; x; x = x.nextElementSibling) {
      if ((skip && (x.contains(skip) || skip.contains(x))) || x.matches(COMPOSER) || x.querySelector(COMPOSER)) continue;
      sibs.push(x);
    }
    const withTitles = sibs.map((x) => ({ x, found: titleLeaves(x, now, tz) })).filter((y) => y.found.length);
    if (!withTitles.length) continue;
    const rows = rowsIn(
      withTitles.map((y) => y.x),
      withTitles.flatMap((y) => y.found),
      top,
    );
    if (rows.length >= 2) return rows;
    if (rows.length === 1 && !single.length) single = rows;
  }
  return single;
}

/** 左侧栏里的旁聊各一行（不靠链接找）：几个"旁聊"标题里取找到的行最多的那个 */
function sideItems(skip: Element | undefined, now: number, tz: string): Element[] {
  let best: Element[] = [];
  let bestHeading: Element | undefined;
  for (const h of sideHeadings(skip).slice(0, 5)) {
    const rows = rowsUnder(h, skip, now, tz);
    if (rows.length > best.length) {
      best = rows;
      bestHeading = h;
    }
  }
  headingCache = bestHeading;
  return best;
}

/** 这一行的属性里带着的 UUID（正好一个才算：可能就是会话 ID） */
function uuidIn(row: Element): string | undefined {
  const found = new Set<string>();
  let budget = 80;
  for (const x of [row, ...row.querySelectorAll('*')]) {
    if (budget-- <= 0) break;
    for (const a of x.attributes) {
      if (NOT_ID_ATTRS.has(a.name) || a.value.length > 400) continue;
      for (const m of a.value.matchAll(UUID)) found.add(m[0].toLowerCase());
    }
  }
  return found.size === 1 ? [...found][0] : undefined;
}

function readItem(row: Element): MuseRowRaw {
  const { link } = rowTexts(row, row);
  const time = row.querySelector('time[datetime]')?.getAttribute('datetime') ?? undefined;
  const label = squash(row.getAttribute('aria-label') ?? row.getAttribute('title')).slice(0, MUSE_CHATS.titleMaxChars);
  return { link: link.filter((t) => /[\p{L}\p{N}]/u.test(t) && !NOT_TITLE.test(t) && !MORE.test(t)), extra: [], ...(time ? { time } : {}), ...(label && !NOT_TITLE.test(label) ? { label } : {}) };
}

/** 这一行上的背景色（行自己和里面头几层）：选中的那一行通常和别的行不一样 */
function paint(row: Element): string {
  const parts: string[] = [];
  let e: Element | null = row;
  for (let i = 0; e && i < 4; i++, e = e.firstElementChild) parts.push(getComputedStyle(e).backgroundColor);
  return parts.join('|');
}

/**
 * 左侧栏里选中的（当前打开的）是哪一行。几种迹象挨个试，每种都要"正好一行"才算：
 * 1. 行上标着 aria-current / aria-selected 之类；
 * 2. 只有这一行上常驻显示着日期（别的行要鼠标停上去才有；正被鼠标指着的不算，开着菜单时不判断）；
 * 3. 只有这一行的背景色和别的行不一样（同上）；
 * 4. 浏览器标签页的标题里带着这一行的标题。
 */
function activeIndex(rowEls: readonly Element[], rows: readonly MuseRowRaw[], now: number, tz: string): number {
  if (rowEls.length < 1) return -1;
  const only = (hits: number[]): number => (hits.length === 1 && hits[0] !== undefined ? hits[0] : -1);
  const idx = rowEls.map((_, i) => i);
  let k = only(idx.filter((i) => rowEls[i]?.matches(SELECTED) || !!rowEls[i]?.querySelector(SELECTED)));
  if (k >= 0) return k;
  const menuOpen = !!document.querySelector('[role="menu"], [role="dialog"], [role="listbox"]');
  if (!menuOpen && rowEls.length >= 2) {
    const calm = idx.filter((i) => !rowEls[i]?.matches(':hover'));
    k = only(calm.filter((i) => !!rows[i]?.time || (rows[i]?.link ?? []).slice(1).some((t) => parseMuseDate(t, now, tz))));
    if (k >= 0 && calm.length === rowEls.length) return k;
    if (rowEls.length >= 3 && calm.length === rowEls.length) {
      const paints = rowEls.map(paint);
      const counts = new Map<string, number>();
      for (const p of paints) counts.set(p, (counts.get(p) ?? 0) + 1);
      k = only(idx.filter((i) => counts.get(paints[i] ?? '') === 1));
      if (k >= 0 && counts.size === 2) return k;
    }
  }
  const pageTitle = squash(document.title);
  const named = idx.filter((i) => {
    const t = rows[i]?.link[0] ?? '';
    return t.length >= 2 && pageTitle.includes(t);
  });
  const longest = Math.max(0, ...named.map((i) => (rows[i]?.link[0] ?? '').length));
  return only(named.filter((i) => (rows[i]?.link[0] ?? '').length === longest));
}

/** 靠"你点了哪一行"认：刚按下的那一行（网址随后换成了 id），或之前这样对上过 id 的那一行。认不出来 -1 */
function pressedIndex(rows: readonly MuseRowRaw[], id: string, now: number): number {
  const titles = rows.map((r) => r.link[0] ?? '');
  const at = (title: string, hint: number): number => {
    const hits = titles.flatMap((t, i) => (t === title ? [i] : []));
    return hits.length === 1 ? (hits[0] ?? -1) : hits.includes(hint) ? hint : -1;
  };
  if (pressed && now - pressed.at > MUSE_CHATS.pressBindMs) pressed = undefined;
  if (pressed && pressed.from !== id) {
    const k = at(pressed.title, pressed.index);
    if (k >= 0) {
      if (pressedIds.size >= MUSE_CHATS.maxRows) pressedIds.clear();
      pressedIds.set(id, { title: pressed.title, index: k });
    }
    pressed = undefined;
  }
  const known = pressedIds.get(id);
  return known ? at(known.title, known.index) : -1;
}

/** 你在页面上按下了鼠标 / 手指：按在左侧栏某个旁聊那一行上（不是行里的"⋯"之类按钮）就记下是哪一行 */
function onPress(ev: PointerEvent): void {
  pressed = undefined;
  const t = ev.target;
  if (dead || !enabled || !ev.isTrusted || ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey || !(t instanceof Element) || !lastItems.els.length) return;
  try {
    const now = Date.now();
    let els = lastItems.els;
    let i = els.findIndex((r) => r.contains(t));
    let title = lastItems.titles[i] ?? '';
    if (i < 0) {
      // 页面刚重画过（鼠标一停上去就重画的那种）：现找一遍
      els = sideItems(lastSkip?.isConnected ? lastSkip : undefined, now, zone());
      i = els.findIndex((r) => r.contains(t));
      const row = els[i];
      title = row ? (readItem(row).link[0] ?? '') : '';
    }
    const row = els[i];
    if (!row || !title) return;
    const inner = t.closest('button, [role="button"], [aria-haspopup]');
    if (inner && inner !== row && row.contains(inner) && !squash(inner.textContent).includes(title)) return;
    pressed = { title, index: i, at: now, from: museChatIdFromUrl(location.href) };
  } catch {
    pressed = undefined;
  }
}

/** 浏览器的后退 / 前进：网址变了不是因为刚才按的那一下 */
function onPop(): void {
  pressed = undefined;
  soon();
}

// ── 当前聊天的最后一条消息 ──

interface Found {
  el: Element;
  how: MuseHow;
  count: number;
  /** 认出来的全部消息元素（按布局找时没有） */
  all?: readonly Element[];
  role?: MuseRole;
  /** 读屏标注里冒号后面的文字（元素自己没有文字时用它） */
  labelText?: string;
}

const roleFromAttr = (el: Element): MuseRole | undefined => {
  const v = `${el.getAttribute('data-message-author-role') ?? ''} ${el.getAttribute('data-message-role') ?? ''} ${el.getAttribute('data-role') ?? ''}`.toLowerCase();
  return /\buser\b|human/.test(v) ? 'user' : /assistant|agent|\bai\b|bot/.test(v) ? 'assistant' : /system/.test(v) ? 'system' : undefined;
};

/** 办法一：消息上给读屏软件的标注（"助手消息：……"）。标注可能是元素的 aria-label，也可能是消息里一个只给读屏软件看的小元素 */
function byLabel(): Found | undefined {
  const labelled = [...document.querySelectorAll('[aria-label]')].filter((el) => !inNav(el) && museMessageLabel(el.getAttribute('aria-label')));
  const el = labelled.at(-1);
  if (el) {
    const parsed = museMessageLabel(el.getAttribute('aria-label'));
    return { el, how: 'label', count: labelled.length, all: labelled, ...(parsed ? { role: parsed.role, labelText: parsed.text } : {}) };
  }
  const marks = [...document.querySelectorAll('span, div, p, h1, h2, h3, h4, h5, h6')].filter((x) => {
    if (x.childElementCount !== 0 || inNav(x)) return false;
    const t = x.textContent ?? '';
    return t.length < 40 && museMessageLabel(t)?.text === '';
  });
  const mark = marks.at(-1);
  const host = mark?.parentElement;
  if (!mark || !host) return undefined;
  const role = museMessageLabel(mark.textContent)?.role;
  const hosts = marks.map((x) => x.parentElement).filter((x): x is HTMLElement => !!x);
  return { el: host, how: 'label', count: marks.length, all: hosts, ...(role ? { role } : {}) };
}

const MESSAGE_ATTRS = '[data-message-id], [data-message-author-role], [data-message-role], [role="article"]';

/** 办法二：消息元素上常见的属性 */
function byAttr(): Found | undefined {
  const all = [...document.querySelectorAll(MESSAGE_ATTRS)].filter((el) => !inNav(el) && hasText(el));
  // 嵌套着的只算最外面那一层
  const outer = all.filter((el) => !el.parentElement?.closest(MESSAGE_ATTRS));
  const el = outer.at(-1);
  if (!el) return undefined;
  const role = roleFromAttr(el) ?? roleFromAttr(el.querySelector('[data-message-author-role], [data-message-role], [data-role]') ?? el);
  return { el, how: 'attr', count: outer.length, all: outer, ...(role ? { role } : {}) };
}

/** 办法三：按页面布局——输入框上面那一块里的最后一段（认不出消息元素时的退路，可能把最后一问一答算成一条） */
function byLayout(): Found | undefined {
  const boxes = [...document.querySelectorAll('textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"]')].filter((el) => !inNav(el));
  const composer = boxes.at(-1);
  if (!composer) return undefined;
  let container: Element | undefined;
  for (let anc: Element | null = composer, depth = 0; anc && anc !== document.body && depth < 10 && !container; anc = anc.parentElement, depth++) {
    for (let sib = anc.previousElementSibling; sib; sib = sib.previousElementSibling) {
      if (sib.matches(`${NAV}, header`) || sib.querySelector(NAV)) continue;
      if (hasText(sib)) {
        container = sib;
        break;
      }
    }
  }
  if (!container) return undefined;
  let c = container;
  for (let i = 0; i < 12; i++) {
    const kids = [...c.children].filter(hasText);
    const only = kids[0];
    if (kids.length !== 1 || !only) break;
    c = only;
  }
  const kids = [...c.children].filter(hasText);
  const el = kids.at(-1) ?? c;
  return { el, how: 'layout', count: Math.max(kids.length, 1) };
}

const findLast = (): Found | undefined => byLabel() ?? byAttr() ?? byLayout();

/** 正文里的写法（段落、列表、表格、代码）：里面单独一行的"9:30"是消息的内容，不当成播放器上的时间 */
const PROSE = 'p, li, td, th, pre, code, blockquote, h1, h2, h3, h4, h5, h6';

/** 这个元素里独占一个小元素的播放器时间（"0:00"）：语音 / 朗读 / 音视频附件的播放器写的，不是消息的内容 */
function playerClocks(el: Element, raw: string): string[] {
  if (!/\d:\d\d/.test(raw)) return [];
  const out: string[] = [];
  for (const x of [el, ...el.querySelectorAll('*')]) {
    if (out.length >= 12) break;
    if (x.childElementCount !== 0) continue;
    const t = x.textContent ?? '';
    if (t.length > 24 || !museIsPlayerClock(t)) continue;
    // 写在正文段落里的（段落本身在这条消息里面）是消息的内容
    const prose = x.closest(PROSE);
    if (prose && prose !== el && el.contains(prose)) continue;
    out.push(t.trim());
  }
  return out;
}

/** 一个元素里看得见的文字（保留分段），去掉读屏标注、消息上的时间和播放器上的时间；只有这些时是空串 */
function visibleText(el: Element): string {
  const h = el as HTMLElement;
  const raw = typeof h.innerText === 'string' ? h.innerText : (el.textContent ?? '');
  const times = [...el.querySelectorAll('time')].map((x) => x.textContent ?? '');
  return museMessageBody(raw, { times, clocks: playerClocks(el, raw) });
}

/** 再往外就不是这条消息了：整页、导航栏，或者把输入框、页头也包进去了 */
const beyond = (a: Element): boolean => a === document.body || a === document.documentElement || a.matches(`${NAV}, main, header`) || !!a.querySelector(`${NAV}, ${COMPOSER}, h1, header`);

/**
 * 这条消息最外面的那一层：从认出来的那个元素往上，直到再往上就把别的消息（或输入框、页头）也包进去为止。
 * 认出来的元素可能只是消息的一小块（只给读屏软件看的标注旁边的那一块、消息里的播放器）——它自己没有文字时，到这一层里找。
 */
function wideRoot(f: Found): Element {
  if (f.how === 'layout' || !f.all?.length) return f.el;
  const messages = new Set(f.all);
  const inside = (a: Element): number => {
    let n = 0;
    for (const m of f.all ?? []) if (a.contains(m)) n++;
    return n;
  };
  const own = inside(f.el);
  let ups = 0;
  let root = f.el;
  for (let a = f.el.parentElement, depth = 0; a && depth < 12; a = a.parentElement, depth++) {
    if (beyond(a)) break;
    // 嵌套着认出来的（消息里的一块也带着同样的标注）：外面那一层就是这条消息自己
    if (messages.has(a)) ups++;
    if (inside(a) !== own + ups) break;
    root = a;
  }
  return root;
}

/** 最后一条消息读到的文字，和它是从哪儿来的 */
interface Read {
  text: string;
  /** self 认出来的那个元素里看得见的字；label 读屏标注里写的；wide 这条消息最外面那一层里的；none 没有读得到的文字 */
  from: 'self' | 'label' | 'wide' | 'none';
  /** 文字所在的元素（找消息上的时间用） */
  el: Element;
}

/**
 * 这条消息的文字。先看认出来的那个元素里看得见的字（保留分段）；它里面只有播放器上的时间（"0:00"）或什么都没有时，
 * 用读屏标注里写的（"助手消息：……"冒号后面的）；再没有，到这条消息最外面那一层里找。都没有就是没读到文字——
 * 不拿播放器上的时间充数，也不去读上一条、或消息后面别的东西（2026-12-21 手测后修复，DECISIONS §119）。
 */
function readMessage(f: Found): Read {
  const self = visibleText(f.el);
  if (self) return { text: self, from: 'self', el: f.el };
  const label = museMessageBody(f.labelText ?? '');
  if (label) return { text: label, from: 'label', el: f.el };
  const root = wideRoot(f);
  if (root !== f.el) {
    const wide = visibleText(root);
    if (wide) return { text: wide, from: 'wide', el: root };
  }
  return { text: '', from: 'none', el: root };
}

/** x 是不是和恰好一条消息待在同一块里：往上找到第一个包着消息的祖先，它只包着一条（或嵌套着认出来的同一条） */
function inOneMessage(x: Element, all: readonly Element[], scope: Element): boolean {
  for (let a = x.parentElement; a && a !== scope; a = a.parentElement) {
    const held = all.filter((m) => a.contains(m));
    if (!held.length) continue;
    const top = held[0];
    return !!top && held.every((m) => top.contains(m));
  }
  return false;
}

/**
 * 聊天里夹在消息之间的日期标记（"今天 14:05""12月14日"这种分隔行，或消息外面的 <time>）：取最后一个——它说的是最后那几条消息是哪天的。
 * 只在认出了消息元素时找，而且只看消息元素外面的（消息正文里碰巧写着的日期不算）、消息所在那一层里面的（左侧栏、页头的不算）。
 */
function dateMark(f: Found, now: number, tz: string): string | undefined {
  const first = f.all?.[0];
  if (!f.all || !first) return undefined;
  let scope: Element | null = f.el.parentElement;
  while (scope && !scope.contains(first)) scope = scope.parentElement;
  if (!scope || scope === document.documentElement) return undefined;
  const messages = new Set(f.all);
  const inMessage = (x: Element): boolean => {
    for (let e: Element | null = x; e && e !== scope; e = e.parentElement) if (messages.has(e)) return true;
    return false;
  };
  let mark: string | undefined;
  for (const x of scope.querySelectorAll('time, span, div, p, small, li')) {
    if (x.childElementCount !== 0 || inNav(x) || inMessage(x)) continue;
    const iso = x.getAttribute('datetime');
    if (iso && iso.length <= 40 && /^\d{4}-\d{2}-\d{2}T/.test(iso)) {
      mark = iso;
      continue;
    }
    const t = x.textContent ?? '';
    if (t.length > 40) continue;
    const s = squash(t);
    if (!s || !parseMuseDate(s, now, tz)) continue;
    // 光一个"0:00"：消息之间的分隔行才算；它要是和某一条消息待在同一块里（那一块里没有别的消息），就是那条消息的播放器上的时间
    if (museIsPlayerClock(s) && inOneMessage(x, f.all, scope)) continue;
    mark = s;
  }
  return mark;
}

/** 消息所在的那一块（里面的链接、碰巧写着"旁聊"的字都不是左侧栏的东西）：认出了消息元素时是它们的公共祖先 */
function conversationScope(f: Found | undefined): Element | undefined {
  if (!f) return undefined;
  if (f.how === 'layout') return f.el.parentElement ?? f.el;
  const first = f.all?.[0];
  let scope: Element | null = f.el.parentElement;
  while (scope && first && !scope.contains(first)) scope = scope.parentElement;
  // 公共祖先大到把导航栏也包进去了（只认出一条消息、页面又很扁时）：退回只排除最后一条消息
  if (!scope || scope === document.body || scope === document.documentElement || scope.matches(NAV) || scope.querySelector(NAV)) return f.el;
  return scope;
}

// ── 看一眼、交出去 ──

const oops = (where: string, e: unknown): string => `${where}：${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`.slice(0, 200);

interface SideLook {
  rows: MuseRowRaw[];
  more: boolean;
  /** 选中的那一行还要再看这么久才算数（0 = 不用等） */
  bindWait: number;
}

/** 左侧栏：带会话网址的链接；没有时从"旁聊"分组标题往下找那一组行 */
function lookSide(id: string | undefined, skip: Element | undefined, now: number, tz: string): SideLook {
  const links = sideLinks(skip).slice(0, MUSE_CHATS.maxRows);
  let rowEls: Element[] = links.map(rowOf);
  let rows: MuseRowRaw[] = links.map(readRow);
  let bindWait = 0;
  lastSkip = skip;
  lastItems = { els: [], titles: [] };
  // 没有带会话网址的链接（或只在导航栏外面找到零星几个）：从"旁聊"分组标题往下找那一组行，找到的更多就用它
  const items = links.length && links.every(inNav) ? [] : sideItems(skip, now, tz);
  if (items.length > rows.length) {
    rowEls = items;
    rows = rowEls.map(readItem);
    const uuids = rowEls.map(uuidIn);
    if (id && id !== MUSE_MAIN_ID && uuids.includes(id.toLowerCase())) attrIdsOk = true;
    if (attrIdsOk) {
      const seen = new Set<string>();
      rows.forEach((r, i) => {
        const u = uuids[i];
        if (u && !seen.has(u)) r.id = u;
        if (u) seen.add(u);
      });
    }
    lastItems = { els: rowEls, titles: rows.map((r) => r.link[0] ?? '') };
    // 你点的那一行 / 选中的那一行就是网址里的这个会话：连着一会儿没变才算数
    let k = -1;
    if (id && id !== MUSE_MAIN_ID && !rows.some((r) => r.id === id)) {
      k = pressedIndex(rows, id, now);
      if (k < 0) k = activeIndex(rowEls, rows, now, tz);
    }
    const active = rows[k];
    if (id && active && !active.id) {
      const sig = `${id}\n${k}\n${active.link[0] ?? ''}`;
      if (binding?.sig !== sig) binding = { sig, since: now };
      if (now - binding.since >= MUSE_CHATS.settleMs) active.id = id;
      else bindWait = MUSE_CHATS.settleMs - (now - binding.since) + 50;
    } else binding = undefined;
  } else binding = undefined;
  const float = floatingDate(rowEls, now, tz);
  const floated = float ? rows[float.index] : undefined;
  if (float && floated) {
    if (float.time && !floated.time) floated.time = float.time;
    else if (float.text && floated.extra.length < MUSE_CHATS.maxRowTexts) floated.extra.push(float.text);
  }
  return { rows, more: hasMore(rowEls, skip), bindWait };
}

/**
 * 看一眼这一页。左侧栏和当前聊天分开读：一边出了错，另一边照常交，错在哪儿记进 tab.error 告诉侧边栏。
 * 左侧栏读出了错时不交 rows（后台就不会把"没看到"当成"没有了"）。
 */
function look(): MuseSnapshot | undefined {
  const now = Date.now();
  const id = museChatIdFromUrl(location.href);
  const tz = zone();
  const errors: string[] = [];
  const snap: MuseSnapshot = {};
  const wake = (ms: number): void => {
    if (settleTimer) return;
    settleTimer = setTimeout(() => {
      settleTimer = undefined;
      check();
    }, ms);
  };

  let found: Found | undefined;
  try {
    found = id ? findLast() : undefined;
  } catch (e) {
    errors.push(oops('找当前聊天的最后一条时出错', e));
  }

  let side: SideLook = { rows: [], more: false, bindWait: 0 };
  try {
    side = lookSide(id, conversationScope(found), now, tz);
  } catch (e) {
    binding = undefined;
    errors.push(oops('读左侧栏时出错', e));
  }
  if (side.rows.length) {
    snap.rows = side.rows;
    if (side.more) snap.more = true;
  }

  let text = '';
  // 认出了最后一条消息，但它没有读得到的文字（语音、图片、文件）：照实交上去，不拿播放器上的时间充数。按布局猜的那种不算认出来
  let blank = false;
  let settled = false;
  try {
    const read = found ? readMessage(found) : undefined;
    const full = read?.text ?? '';
    text = full.slice(0, MUSE_CHATS.lastMaxChars * 2);
    blank = !!found && !text && found.how !== 'layout';
    if (id && found && read && (text || blank)) {
      const sig = `${id}\n${found.how}\n${blank ? 'blank' : read.from}\n${text}`;
      if (pending?.sig !== sig) pending = { sig, since: now };
      // 没读到文字的多等一会儿再交：回复刚开始出字、页面还在加载时，消息元素也会空一阵
      const need = blank ? MUSE_CHATS.blankSettleMs : MUSE_CHATS.settleMs;
      settled = now - pending.since >= need;
      if (settled) {
        const time = [...read.el.querySelectorAll('time[datetime]')].at(-1)?.getAttribute('datetime') ?? undefined;
        const mark = dateMark(found, now, tz);
        const conversation: MuseConversationRaw = {
          id,
          text,
          how: found.how,
          ...(blank ? { blank: true } : {}),
          ...(full.length > text.length ? { cut: true } : {}),
          ...(found.role ? { role: found.role } : {}),
          ...(time ? { time } : {}),
          ...(mark ? { mark } : {}),
        };
        snap.conversation = conversation;
      } else wake(need - (now - pending.since) + 50);
    } else {
      pending = undefined;
    }
  } catch (e) {
    pending = undefined;
    text = '';
    blank = false;
    delete snap.conversation;
    errors.push(oops('读当前聊天的最后一条时出错', e));
  }
  if (side.bindWait > 0) wake(side.bindWait);

  // 亲眼看到新消息：只在标签页在前台时看（后台标签页里定时器很慢，分不清是刚来的还是补收的）
  if (document.visibilityState === 'visible' && watch.observe(id, id && found && (text || blank) ? { count: found.count, text } : undefined, now)) liveId = id;

  const unlinked = side.rows.filter((r) => !r.id).length;
  tab = {
    enabled: true,
    rows: side.rows.length,
    more: side.more,
    ...(unlinked ? { unlinked } : {}),
    ...(id ? { current: id } : {}),
    ...(found && (text || blank) ? { conversation: { how: found.how, settled, ...(blank ? { blank: true } : {}) } } : {}),
    ...(errors.length ? { error: errors.join('；').slice(0, 200) } : {}),
  };
  return snap;
}

/** 看一眼，出了错不往外抛：记下来告诉侧边栏（"不静默"），这一次什么都不交 */
function safeLook(): MuseSnapshot | undefined {
  try {
    const snap = look();
    lastError = undefined;
    return snap;
  } catch (e) {
    lastError = (e instanceof Error ? `${e.name}: ${e.message}` : String(e)).slice(0, 200);
    return undefined;
  }
}

function status(): MuseTabState {
  if (!enabled) return { enabled: false, rows: 0, more: false };
  return lastError ? { enabled: true, rows: 0, more: false, error: lastError } : tab;
}

function send(message: unknown): void {
  try {
    void chrome.runtime.sendMessage(message).catch(() => undefined);
  } catch {
    teardown();
  }
}

function report(snap: MuseSnapshot | undefined): void {
  if (!alive()) return teardown();
  const s = status();
  const stateJson = JSON.stringify(s);
  if (stateJson !== lastStateJson) {
    lastStateJson = stateJson;
    send({ type: MUSE_CHATS_MSG.state, state: s });
  }
  if (!enabled || !snap) return;
  const now = Date.now();
  const out: MuseSnapshot = { ...snap };
  if (liveId && !(liveReported?.id === liveId && now - liveReported.at < MUSE_CHATS.liveReportMs)) {
    out.live = liveId;
    liveReported = { id: liveId, at: now };
  }
  liveId = undefined;
  const json = JSON.stringify({ rows: out.rows, more: out.more, conversation: out.conversation });
  if (json === lastSnapJson && !out.live) return;
  if (!out.rows && !out.conversation && !out.live) return;
  lastSnapJson = json;
  send({ type: MUSE_CHATS_MSG.snapshot, snapshot: out });
}

function check(): void {
  if (dead) return;
  report(enabled ? safeLook() : undefined);
}

/** 页面有变化（换了聊天、回复在出字、鼠标划过某一行显示出日期）：稍等一下合并着看一眼 */
function soon(): void {
  if (dead || debounceTimer) return;
  debounceTimer = setTimeout(() => {
    debounceTimer = undefined;
    check();
  }, MUSE_CHATS.debounceMs);
}

const observer = new MutationObserver(soon);
observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
const poll = setInterval(() => {
  if (document.visibilityState === 'visible') check();
}, MUSE_CHATS.pollMs);
const onVisible = (): void => {
  if (document.visibilityState === 'visible') watch.hold(Date.now());
  soon();
};
document.addEventListener('visibilitychange', onVisible);
window.addEventListener('popstate', onPop);
document.addEventListener('pointerdown', onPress, { capture: true, passive: true });

function teardown(): void {
  if (dead) return;
  dead = true;
  observer.disconnect();
  clearInterval(poll);
  clearTimeout(settleTimer);
  clearTimeout(debounceTimer);
  document.removeEventListener('visibilitychange', onVisible);
  window.removeEventListener('popstate', onPop);
  document.removeEventListener('pointerdown', onPress, { capture: true });
}

// ── 页面结构摘要（排查用；只有标签名、属性名和少数无关内容的属性值，聊天的标题和文字一律换成字数）──

const SAFE_ATTRS = new Set(['role', 'data-testid', 'data-state', 'data-active', 'data-selected', 'data-current', 'aria-hidden', 'aria-current', 'aria-expanded', 'aria-selected', 'aria-haspopup', 'tabindex', 'datetime', 'type', 'dir', 'class']);

function describeText(t: string, now: number, tz: string): string {
  const s = squash(t);
  if (!s) return '';
  if (parseMuseDate(s, now, tz) || museIsPlayerClock(s)) return `"${s}"`;
  const label = museMessageLabel(s);
  return label ? `«标注:${label.role}+${label.text.length}字»` : `«${s.length}字»`;
}

function skeleton(el: Element, depth: number, budget: { n: number }, indent: string, now: number, tz: string, star?: Element): string {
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

/** 从 el 往上数几层到 top */
function depthBetween(el: Element, top: Element | undefined): number {
  let n = 0;
  for (let e: Element | null = el; e && e !== top; e = e.parentElement) n++;
  return n;
}

const chain = (el: Element | null | undefined): string => {
  const parts: string[] = [];
  for (let e = el?.parentElement, i = 0; e && i < 8; e = e.parentElement, i++) parts.push(`${e.tagName.toLowerCase()}${e.getAttribute('role') ? `[role=${e.getAttribute('role')}]` : ''}(${e.childElementCount})`);
  return parts.join(' < ');
};

function diagnose(): string {
  const now = Date.now();
  const tz = zone();
  const id = museChatIdFromUrl(location.href);
  const found = id ? findLast() : undefined;
  const skip = conversationScope(found);
  let links = sideLinks(skip);
  const items = links.length && links.every(inNav) ? [] : sideItems(skip, now, tz);
  const stray = items.length > links.length ? links.length : 0;
  if (stray || items.length > links.length) links = [];
  const rowEls = links.length ? links.map(rowOf) : items;
  const budget = { n: 320 };
  let out = `TubeMuse「Muse」页的页面结构摘要（不含聊天标题和内容：文字只写字数，日期、时间样式的文字除外）\n`;
  out += `页面：${id === undefined ? '不是聊天页' : id === MUSE_MAIN_ID ? '主聊天' : '旁聊'}；语言 ${document.documentElement.lang || '?'}；全部链接 ${document.querySelectorAll('a[href]').length} 个，其中旁聊链接 ${links.length} 个；导航栏 ${document.querySelectorAll(NAV).length} 个\n`;
  if (!links.length) {
    const heads = sideHeadings(skip);
    const raws = items.map(readItem);
    const uuids = items.map(uuidIn);
    const k = activeIndex(items, raws, now, tz);
    const idAttrs = new Set<string>();
    for (const row of items.slice(0, 20)) for (const x of [row, ...row.querySelectorAll('*')]) for (const a of x.attributes) if (!NOT_ID_ATTRS.has(a.name) && a.value.search(UUID) >= 0) idAttrs.add(`${x.tagName.toLowerCase()}@${a.name}`);
    out += `${stray ? `导航栏外面有 ${stray} 个旁聊链接，不像是列表；` : '没有旁聊链接，'}改按"旁聊"分组标题找：标题 ${heads.length} 处，找到 ${items.length} 行；属性里带 UUID 的 ${uuids.filter(Boolean).length} 行${idAttrs.size ? `（${[...idAttrs].slice(0, 6).join('、')}）` : ''}${
      id && id !== MUSE_MAIN_ID ? `，其中${uuids.includes(id.toLowerCase()) ? '有' : '没有'}一行等于网址里的会话 ID` : ''
    }；选中的行：${k >= 0 ? `第 ${k + 1} 行` : '没认出来'}；靠"你点了哪一行"对上过的会话 ${pressedIds.size} 个；标签页标题 ${squash(document.title).length} 字\n`;
    heads.slice(0, 2).forEach((h, i) => {
      const up = h.parentElement?.parentElement?.parentElement ?? h.parentElement ?? h;
      out += `\n["旁聊"标题第 ${i + 1} 处] 外层：${chain(h)}\n${skeleton(up, items.length ? 2 : 5, { n: items.length ? 30 : 120 }, '', now, tz)}`;
    });
    if (k >= 0 && items[k]) out += `\n[选中的那一行] 外层：${chain(items[k])}\n${skeleton(items[k] as Element, 6, budget, '', now, tz)}`;
  }
  const read = found ? readMessage(found) : undefined;
  const wide = found ? wideRoot(found) : undefined;
  const FROM = { self: '认出来的那个元素里', label: '读屏标注里', wide: '这条消息最外面那一层里', none: '没读到' } as const;
  if (found && read) {
    const raw = (found.el as HTMLElement).innerText ?? found.el.textContent ?? '';
    out += `最后一条消息：${found.how}，共 ${found.count} 条${found.role ? `，${found.role}` : ''}；文字 ${read.text.length} 字（取自：${FROM[read.from]}）；认出来的那个元素里看得见 ${squash(raw).length} 字${
      playerClocks(found.el, raw).length ? `，其中有播放器上的时间 ${playerClocks(found.el, raw).length} 处` : ''
    }，读屏标注里 ${(found.labelText ?? '').length} 字；这条消息最外面那一层${wide === found.el ? '就是它自己' : `在它上面 ${depthBetween(found.el, wide)} 层`}；里面有 audio ${(wide ?? found.el).querySelectorAll('audio').length} 个、video ${
      (wide ?? found.el).querySelectorAll('video').length
    } 个、滑块 / 进度条 ${(wide ?? found.el).querySelectorAll('[role="slider"], [role="progressbar"], [role="timer"], input[type="range"], progress').length} 个\n`;
  } else out += `最后一条消息：没认出来\n`;
  const mark = found ? dateMark(found, now, tz) : undefined;
  out += `聊天里的日期标记：${mark ? `"${mark}"` : '没有'}\n`;
  const sample = [rowEls[0], rowEls[1], rowEls.at(-1)].filter((a, i, arr): a is Element => !!a && arr.indexOf(a) === i);
  sample.forEach((row, i) => {
    out += `\n[左侧栏第 ${i + 1} 个样本] 外层：${chain(row)}\n${skeleton(row, 6, budget, '', now, tz)}`;
  });
  if (!rowEls.length) {
    const nav = document.querySelector(NAV);
    if (nav) out += `\n[导航栏] 外层：${chain(nav)}\n${skeleton(nav, 5, budget, '', now, tz)}`;
  }
  if (found) {
    const top = wide ?? found.el;
    out += `\n[最后一条消息${top === found.el ? '' : '（从它最外面那一层画起；认出来的那个元素标着 ★）'}] 外层：${chain(top)}\n${skeleton(top, 7, { n: 160 }, '', now, tz, found.el)}`;
  }
  const composer = [...document.querySelectorAll('textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"]')].at(-1);
  if (composer) out += `\n[输入框] 外层：${chain(composer)}\n${skeleton(composer, 0, budget, '', now, tz)}`;
  const err = lastError ?? tab.error;
  if (err) out += `\n读这一页时出过错：${err}\n`;
  return out.slice(0, 20_000);
}

/** 摘要本身出错时也照实说 */
function safeDiagnose(): string {
  try {
    return diagnose();
  } catch (e) {
    return `生成页面结构摘要时出错了：${(e instanceof Error ? `${e.name}: ${e.message}` : String(e)).slice(0, 300)}`;
  }
}

function applySettings(raw: unknown): void {
  const x = (raw as { museChats?: { enabled?: unknown } } | undefined)?.museChats;
  enabled = typeof x?.enabled === 'boolean' ? x.enabled : DEFAULT_SETTINGS.museChats.enabled;
  check();
}

chrome.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse: (r: MuseTabState | { text: string }) => void) => {
  const type = (msg as { type?: string } | undefined)?.type;
  if (type === MUSE_CHATS_MSG.getState) {
    if (enabled && !dead) safeLook();
    sendResponse(status());
  } else if (type === MUSE_CHATS_MSG.diag) {
    // 设置里关掉之后一个字都不读：页面结构摘要也一样
    sendResponse({ text: enabled ? safeDiagnose() : 'Muse 聊天列表已在设置里关闭：这一页什么都不读。打开之后再生成。' });
  }
  return false;
});

void chrome.storage.local
  .get('settings')
  .then((r) => applySettings(r.settings))
  .catch(() => undefined);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && !dead && changes.settings) applySettings(changes.settings.newValue);
  // 本机的这份列表被清空了（「Muse」页的"清空这份列表"、设置页的清空全部数据）：这一页读到的下一眼重新交一遍，不用等页面有变化
  if (area === 'local' && !dead && changes.museChats) {
    const chats = (changes.museChats.newValue as { chats?: Record<string, unknown> } | undefined)?.chats;
    if (!chats || Object.keys(chats).length === 0) {
      lastSnapJson = '';
      pending = undefined;
      soon();
    }
  }
});

check();
