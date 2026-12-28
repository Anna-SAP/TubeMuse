// 固定 Muse 网页版（muse.ai）的会话列表（2026-12-28 新增，用户要求，见 DECISIONS §148）：在侧边栏「Muse」页选了「固定」之后才工作。
// Muse 自己的会话列表是个浮层：点 Chats 才出来，点别处就收起，收起时整个从页面上拿掉（2026-12-28 在真实页面上看到的）——没法靠样式把它留住。
// 所以这里不去和它较劲：在图标栏右边放一列自己画的列表（本机记着的那份，读列表的是只读脚本 muse-chats.ts），一直显示，对话区往右让开。
// 对 Muse 的页面只做三件事，都只在选了「固定」时，改回不固定就全部还原：
// - 放一个元素：这一列（Shadow DOM，文字只用 textContent 写）；
// - 给对话区（页面分成几块时是那几块）最外面那一层改几项行内样式，让它让出这一列的宽度；
// - 你点了这一列里的某一行（或「搜索 / 新建」）时，替你点 Muse 的 Chats 按钮和它列表里的同一行。Muse 那边点不成时，按网址打开。
// 你没点就什么都不点：不自己打开 Muse 的列表，不点"+""显示更多""⋯"，不发消息，不新建 / 改名 / 归档 / 删除聊天。
// 不发任何网络请求、不碰输入框和焦点、不碰 Cookie / 页面存储 / 登录状态、不写扩展存储（构建时检查）。

import { DEFAULT_SETTINGS, MUSE_PIN } from '../config/defaults';
import {
  MUSE_MAIN_ID,
  MUSE_PIN_MSG,
  museChatIdFromUrl,
  museChatUrl,
  musePinRows,
  musePinWidth,
  sanitizeMuseChatsState,
  type MusePinRow,
  type MusePinState,
  type MusePinStatus,
} from '../core/muse-chats';
import { chain, CLICKABLE, COMPOSER, museShared, NAV, ownText, SIDE_HEADING, skeleton, squash } from './muse-dom';

/**
 * Muse 左上角打开会话列表的那个按钮（2026-12-28 在真实页面上看到的）：主聊天里写着「聊天」（Chats），旁聊里写着那个旁聊的标题；
 * 两种都另有给读屏软件的「打开聊天和旁聊」（Open chat and side chats）。所以一段一段地看：先认后者，再认前者，再认已知的标题。
 */
const OPENS = /旁聊|副聊天室|side chats?|サイドチャット/i;
const CHATS = /^(chats|聊天|聊天室|對話|チャット)$/i;
/** Muse 列表最上面主聊天那一行 */
const MAIN_ROW = /^(主聊天|主聊天室|main chat|メインチャット)$/i;
const BUTTONS = 'button, [role="button"], a, [aria-haspopup]';
const DIALOGS = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]';
const FLOATING = `${DIALOGS}, [role="menu"], [role="listbox"], [role="tooltip"]`;

let wanted = false;
let dead = false;
let rows: MusePinRow[] = [];
let status: MusePinStatus = 'off';
let lastStateJson = '';
let debounce: ReturnType<typeof setTimeout> | undefined;
let noteTimer: ReturnType<typeof setTimeout> | undefined;
let busy = false;
/** Muse 自己的列表现在开着时的那一块；它是不是常驻在页面上（不盖住对话区） */
let native: Element | undefined;
let nativeStays = false;

/** 排查用：Muse 的列表上一次出现时的结构（文字只写字数），和它是怎么收起来的 */
let seenPanel = '';
let seenGone = '';

function alive(): boolean {
  try {
    return !!chrome.runtime?.id;
  } catch {
    return false;
  }
}

const zh = (): boolean => /^zh/i.test(document.documentElement.lang || navigator.language);

// ── 认页面（只读）──

function visible(el: Element): boolean {
  const r = el.getBoundingClientRect();
  // 中心在窗口里才算：收起来的浮层可能只是平移到了窗口外面
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  if (r.width < 1 || r.height < 1 || x <= 0 || x >= innerWidth || y <= 0 || y >= innerHeight) return false;
  return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
}

/** 输入框（没有时取窗口中间那一处）：对话区就是装着它、又不含图标栏的最外面那一块 */
function anchorEl(rail: Element | undefined): Element | undefined {
  const box = [...document.querySelectorAll(COMPOSER)].filter((el) => !el.closest(NAV) && !el.closest(DIALOGS) && visible(el)).at(-1);
  if (box) return box;
  const x = ((rail?.getBoundingClientRect().right ?? 0) + innerWidth) / 2;
  const mid = document.elementsFromPoint(x, innerHeight / 2).find((el) => el !== host && el !== document.body && el !== document.documentElement && !el.closest(DIALOGS));
  return mid;
}

const isRail = (el: Element): boolean => {
  const r = el.getBoundingClientRect();
  return r.left <= 2 && r.width >= 32 && r.width <= MUSE_PIN.railMax && r.height >= innerHeight * 0.6 && !el.querySelector(COMPOSER);
};
let railEl: Element | undefined;

/** 页面最左边那条窄窄的、从上到下的图标栏（窗口很窄时可能没有） */
function findRail(): Element | undefined {
  // 认出来过、还在那儿就不重新找：Muse 开着模态浮层时整页不接收指针，按位置找不到它
  if (railEl?.isConnected && isRail(railEl)) return railEl;
  railEl = undefined;
  let best: Element | undefined;
  let right = 0;
  for (const y of [0.5, 0.3, 0.75]) {
    for (const el of document.elementsFromPoint(8, innerHeight * y)) {
      if (el === host || el === document.body || el === document.documentElement) continue;
      const r = el.getBoundingClientRect();
      if (r.right > right && isRail(el)) {
        best = el;
        right = r.right;
      }
    }
  }
  railEl = best;
  return best;
}

/** 从 el 往上，直到再往上就把 not 里的哪一个也包进去为止 */
function outermost(el: Element, not: readonly (Element | undefined)[]): Element {
  let best = el;
  for (let e: Element | null = el; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
    if (not.some((x) => x && e?.contains(x))) break;
    // display: contents 的那种没有自己的位置，跳过
    if (e.getBoundingClientRect().width >= 1) best = e;
  }
  return best;
}

/** 文字正好是某个词的元素（整段文字就在它自己身上） */
function withText(re: RegExp): Element[] {
  const out: Element[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const v = n.nodeValue ?? '';
    const p = n.parentElement;
    if (p && v.length <= 40 && re.test(squash(v)) && re.test(ownText(p))) out.push(p);
  }
  return out;
}

/**
 * Muse 自己的会话列表（开着、看得见时）：同时有"主聊天"那一行和"旁聊"标题的那一块。
 * 两样都要有才算：聊天内容里碰巧写着"旁聊"两个字的不算。
 */
function findNative(): Element | undefined {
  const rail = findRail();
  for (const h of withText(SIDE_HEADING)) {
    if (!visible(h)) continue;
    let panel: Element | undefined;
    let width = 0;
    for (let e = h.parentElement, i = 0; e && e !== document.body && i < 20; e = e.parentElement, i++) {
      // 浮层和图标栏装在同一个外壳里：长到浮层自己为止，不把图标栏也算进来
      if ((rail && e.contains(rail)) || e.querySelector(COMPOSER)) break;
      const w = e.getBoundingClientRect().width;
      if (!panel && ![...e.querySelectorAll('*')].some((x) => MAIN_ROW.test(ownText(x)))) continue;
      if (panel && w > Math.max(560, width + 40)) break;
      // display: contents 的那种没有自己的位置，跳过
      if (w < 1) continue;
      panel = e;
      width = w;
    }
    if (panel) return panel;
  }
  return undefined;
}

/** 左上角的 Chats 按钮 */
function chatsButton(): HTMLElement | undefined {
  const rail = findRail();
  const usable = (el: HTMLElement): boolean => {
    if (el.getBoundingClientRect().top >= 120 || rail?.contains(el) || native?.contains(el) || el.closest(FLOATING)) return false;
    return visible(el);
  };
  const all = [...document.querySelectorAll<HTMLElement>(BUTTONS)].filter(usable);
  const says = (el: HTMLElement, ok: (t: string) => boolean): boolean => [el, ...el.querySelectorAll('*')].some((x) => ok(ownText(x))) || ok(squash(el.getAttribute('aria-label')));
  const titles = new Set(rows.map((r) => r.title));
  return all.find((el) => says(el, (t) => t.length <= 60 && OPENS.test(t) && !titles.has(t))) ?? all.find((el) => says(el, (t) => CHATS.test(t))) ?? all.find((el) => says(el, (t) => titles.has(t)));
}

/** Muse 的列表里对应的那一行（标题一样；同名的按第几个；对不准就不点） */
function nativeRow(panel: Element, row: MusePinRow | undefined): HTMLElement | undefined {
  const leaves = [...panel.querySelectorAll('*')].filter((x) => {
    const t = ownText(x);
    return !!t && visible(x) && (row ? t.slice(0, 300) === row.title : MAIN_ROW.test(t));
  });
  const twins = row ? rows.filter((r) => r.title === row.title).length : 1;
  const leaf = leaves.length === 1 && twins === 1 ? leaves[0] : leaves.length === twins ? leaves[row?.nth ?? 0] : undefined;
  if (!leaf) return undefined;
  const hit = leaf.closest(CLICKABLE);
  const el = hit && panel.contains(hit) && hit !== panel ? hit : leaf;
  return el instanceof HTMLElement ? el : undefined;
}

// ── 对话区让开（只改几个元素的行内样式，记着原来的，随时还原）──

type Styles = Readonly<Record<string, string>>;
interface Shifted {
  el: HTMLElement;
  saved: [string, string, string][];
  variant: number;
  /** 让开之后它的左边在哪儿。后来变了，就是 Muse 自己也挪了它：重新量一遍，不让两边各挪一次 */
  at: number;
  /** 让开那一刻窗口有多宽，它的右边本来就超出窗口多少（一般是 0） */
  win: number;
  over: number;
}
let shifted: Shifted[] = [];
let shiftedWidth = 0;
/** 上一次没能全让开时的情形：情形没变就不反复试 */
let gaveUp = '';

function restore(x: Pick<Shifted, 'el' | 'saved'>): void {
  for (const [name, value, priority] of x.saved) {
    if (value) x.el.style.setProperty(name, value, priority);
    else x.el.style.removeProperty(name);
  }
}

function unshift(): void {
  for (const x of shifted) restore(x);
  shifted = [];
}

function apply(el: HTMLElement, styles: Styles, variant: number): Omit<Shifted, 'at' | 'win' | 'over'> {
  const saved: [string, string, string][] = [];
  for (const [name, value] of Object.entries({ transition: 'none', ...styles })) {
    saved.push([name, el.style.getPropertyValue(name), el.style.getPropertyPriority(name)]);
    el.style.setProperty(name, value, 'important');
  }
  return { el, saved, variant };
}

/** 几种让法，从动得最少的试起：试完量一下，真的让开了才算（Muse 换了排版方式也不至于全不管用） */
function variants(pane: Element, width: number): Styles[] {
  const c = getComputedStyle(pane);
  const r = pane.getBoundingClientRect();
  // 它本来可能就带着让出图标栏的边距：在原来的上面加
  const margin = `${(parseFloat(c.marginLeft) || 0) + width}px`;
  const rest = `${Math.max(0, r.width - width)}px`;
  const fixed = { 'margin-left': margin, width: rest, 'min-width': '0', 'max-width': rest, 'box-sizing': 'border-box' };
  const pad = { 'padding-left': `${(parseFloat(c.paddingLeft) || 0) + width}px`, 'box-sizing': 'border-box' };
  return [{ 'margin-left': margin }, fixed, pad, { ...fixed, contain: 'layout' }];
}

const clear = (el: Element, edge: number): boolean => {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.left >= edge - 2 && r.right <= innerWidth + 2;
};

/** 把装着 probe 的那一块（不含图标栏的最外面那一层）往右让。左边真的让开了、右边没比原来更靠外，才留着 */
function makeRoom(probe: Element, rail: Element | undefined, edge: number, width: number): boolean {
  const pane = outermost(probe, [rail]);
  if (!(pane instanceof HTMLElement) || (rail && pane.contains(rail)) || shifted.some((x) => x.el === pane)) return false;
  // 已经在右边了（Muse 自己跟着挪过来的）
  if (pane.getBoundingClientRect().left >= edge - 2) return true;
  const right = Math.max(pane.getBoundingClientRect().right, probe.getBoundingClientRect().right);
  for (const [i, styles] of variants(pane, width).entries()) {
    const x = apply(pane, styles, i);
    const p = pane.getBoundingClientRect();
    if (clear(probe, edge) && (p.left >= edge - 2 || 'padding-left' in styles) && Math.max(p.right, probe.getBoundingClientRect().right) <= right + 2) {
      shifted.push({ ...x, at: p.left, win: innerWidth, over: Math.max(0, right - innerWidth) });
      return true;
    }
    restore(x);
  }
  return false;
}

/** 这一列底下还压着的 Muse 的东西（有字的、能点的）。Muse 自己的列表、对话框、菜单不算：它们开着时是这一列给它们让位 */
function underneath(rail: Element | undefined, left: number, width: number): Element[] {
  const out: Element[] = [];
  for (const x of [left + width * 0.2, left + width * 0.8]) {
    for (const y of [24, innerHeight * 0.25, innerHeight * 0.5, innerHeight * 0.75, innerHeight - 40]) {
      for (const e of document.elementsFromPoint(x, y)) {
        if (e === host || e === document.body || e === document.documentElement || out.includes(e)) continue;
        if ((rail && e.contains(rail)) || shifted.some((s) => e.contains(s.el)) || (native && (native.contains(e) || e.contains(native))) || e.closest(FLOATING)) continue;
        if (squash(e.textContent) || e.matches('img, svg, video, canvas, input, button')) out.push(e);
      }
    }
  }
  return out;
}

/** 让开的那一块还好好的：没被 Muse 自己挪走，没挤出窗口右边；宽度写成了定数的，窗口也没变过大小 */
function stays(x: Shifted): boolean {
  const r = x.el.getBoundingClientRect();
  return x.el.isConnected && Math.abs(r.left - x.at) <= 3 && r.right <= innerWidth + x.over + 2 && (x.win === innerWidth || !x.saved.some(([name]) => name === 'width'));
}

/** 让对话区从这一列右边开始；全让开了返回 true */
function fit(anchor: Element, rail: Element | undefined, left: number, width: number): boolean {
  const key = `${innerWidth}x${innerHeight}/${left}/${anchor.tagName}.${anchor.id}/${outermost(anchor, [rail]).childElementCount}`;
  const edge = left + width;
  const holds = shifted.length > 0 && shiftedWidth === width && shifted.every(stays) && clear(anchor, edge);
  if (holds && !underneath(rail, left, width).length) return true;
  if (key === gaveUp && (holds || !shifted.length)) return false;
  unshift();
  shiftedWidth = width;
  gaveUp = key;
  if (!makeRoom(anchor, rail, edge, width)) return false;
  // 页面可能不止一块（输入框和消息分开放、标题栏单独钉着）：还压着的也让一让
  for (let i = 0; i < 3; i++) {
    const rest = underneath(rail, left, width);
    if (!rest.length) {
      gaveUp = '';
      return true;
    }
    if (!rest.some((x) => makeRoom(x, rail, edge, width))) break;
  }
  return !underneath(rail, left, width).length;
}

// ── 这一列 ──

let host: HTMLElement | undefined;
let box: HTMLElement;
let list: HTMLElement;
let noteEl: HTMLElement;
let openEl: HTMLButtonElement;
let drawn = '';

const CSS = `
:host { all: initial; position: fixed; top: 0; bottom: 0; z-index: 5; }
.box { box-sizing: border-box; height: 100%; display: flex; flex-direction: column; background: var(--bg, #fff); color: var(--fg, #111);
  border-right: 1px solid color-mix(in srgb, currentColor 14%, transparent); font: 14px/1.4 var(--font, system-ui), sans-serif; }
header { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 12px 8px 6px 14px; font-size: 12px; opacity: .75; }
button { all: unset; box-sizing: border-box; cursor: pointer; }
button:focus-visible { outline: 2px solid #2563eb; outline-offset: -2px; }
.name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.open { flex: none; padding: 2px 6px; border-radius: 6px; }
.open:hover, .row:hover { background: color-mix(in srgb, currentColor 7%, transparent); }
.note { flex: none; margin: 0 8px 6px; padding: 6px 8px; border-radius: 8px; font-size: 12px; background: color-mix(in srgb, currentColor 8%, transparent); }
.list { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 0 6px 12px; scrollbar-width: thin; }
.row { display: block; width: 100%; padding: 8px; border-radius: 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.row[aria-current="true"] { background: color-mix(in srgb, currentColor 11%, transparent); font-weight: 600; }
.group { padding: 10px 8px 4px; font-size: 12px; opacity: .65; }
.busy .row { cursor: progress; }
[hidden] { display: none; }
`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = ''): HTMLElementTagNameMap[K] {
  const x = document.createElement(tag);
  if (cls) x.className = cls;
  if (text) x.textContent = text;
  return x;
}

function ensureHost(): HTMLElement {
  if (!host) {
    host = document.createElement('div');
    host.dataset.tubemuse = 'muse-pin';
    const root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = CSS;
    box = el('section', 'box');
    box.ariaLabel = '固定的会话列表（TubeMuse）';
    const head = el('header', '');
    head.append(el('span', 'name', '已固定的会话'));
    openEl = el('button', 'open', '搜索 / 新建');
    openEl.title = '打开 Muse 自己的会话列表：搜索、新建、改名在那里做';
    openEl.addEventListener('click', (ev) => later(ev, openNative));
    head.append(openEl);
    noteEl = el('div', 'note');
    noteEl.hidden = true;
    noteEl.role = 'status';
    list = el('div', 'list');
    box.append(head, noteEl, list);
    // 点这一列时不抢走输入框的光标：正在打的字接着打
    box.addEventListener('mousedown', (ev) => ev.preventDefault());
    root.append(style, box);
  }
  if (!host.isConnected) document.documentElement.append(host);
  return host;
}

/** 点了这一列里的什么：等这一次点击彻底过去再动手，免得 Muse 刚打开的列表把它当成"点了别处"又收起来 */
function later(ev: Event, act: () => void): void {
  ev.stopPropagation();
  setTimeout(act, 30);
}

function draw(): void {
  const sig = JSON.stringify([zh(), rows]);
  if (sig !== drawn) {
    drawn = sig;
    const row = (title: string, key: string, r: MusePinRow | undefined): HTMLElement => {
      const b = el('button', 'row', title);
      b.type = 'button';
      b.title = title;
      b.dataset.key = key;
      b.addEventListener('click', (ev) => later(ev, () => void open(r)));
      return b;
    };
    const kids: HTMLElement[] = [row(zh() ? '主聊天' : 'Main chat', MUSE_MAIN_ID, undefined), el('div', 'group', `${zh() ? '旁聊' : 'Side chats'}${rows.length ? ` ${rows.length}` : ''}`)];
    for (const r of rows) kids.push(row(r.title, r.key, r));
    if (!rows.length) kids.push(el('div', 'group', '还没读到会话：点一下 Chats 打开 Muse 的列表，读到后会一直列在这里。'));
    list.replaceChildren(...kids);
  }
  const current = museChatIdFromUrl(location.href);
  for (const b of list.querySelectorAll<HTMLElement>('.row')) b.ariaCurrent = b.dataset.key === current ? 'true' : null;
}

/** 颜色和字体跟着 Muse 的页面走（深色、浅色都一样） */
function paint(pane: Element): void {
  let bg = '';
  for (let e: Element | null = pane; e && !bg; e = e.parentElement) {
    const c = getComputedStyle(e).backgroundColor;
    if (c && c !== 'transparent' && !/,\s*0\)$|\/\s*0\)$/.test(c)) bg = c;
  }
  const dark = matchMedia('(prefers-color-scheme: dark)').matches && /dark/.test(getComputedStyle(document.documentElement).colorScheme);
  box.style.setProperty('--bg', bg || (dark ? '#111' : '#fff'));
  box.style.setProperty('--fg', getComputedStyle(pane).color);
  box.style.setProperty('--font', getComputedStyle(document.body).fontFamily);
}

function note(text: string): void {
  clearTimeout(noteTimer);
  noteEl.textContent = text;
  noteEl.hidden = !text;
  if (text) noteTimer = setTimeout(() => note(''), MUSE_PIN.noteMs);
}

// ── 你点了一行 ──

/** 这个脚本唯一会点页面的地方：只由你在这一列里的点击走到这里，点的只有 Chats 按钮和 Muse 列表里你选的那一行 */
function tap(target: HTMLElement): void {
  target.click();
}

async function until<T>(get: () => T | undefined, ms: number): Promise<T | undefined> {
  const end = Date.now() + ms;
  for (;;) {
    const x = get();
    if (x !== undefined || Date.now() >= end || dead || !wanted) return x;
    await new Promise((r) => setTimeout(r, MUSE_PIN.stepMs));
  }
}

async function openPanel(): Promise<Element | undefined> {
  const now = findNative();
  if (now) return now;
  const button = chatsButton();
  if (!button) return undefined;
  tap(button);
  return until(findNative, MUSE_PIN.openMs);
}

function openNative(): void {
  if (busy || dead || !wanted) return;
  note('');
  void openPanel().then((p) => {
    if (!p) note('没找到 Muse 的 Chats 按钮，或点了没打开：在页面左上角自己点一下。');
    refresh();
  });
}

/** 在 Muse 自己的列表里点同一行（站内换过去，不重新加载页面）。换过去了返回 true */
async function viaMuse(row: MusePinRow | undefined): Promise<boolean> {
  const before = museChatIdFromUrl(location.href);
  const panel = await openPanel();
  if (!panel) return false;
  // 马上认下它：点完那一行它就收起来了，等页面变化的通知来不及（排查用的结构、给它让位都靠这一下）
  refresh();
  // 列表刚打开，读一眼：标题、顺序、新的旁聊都跟上（点完它多半就收起来了）
  museShared.look?.();
  const target = await until(() => nativeRow(findNative() ?? panel, row), MUSE_PIN.rowMs);
  if (!target) return false;
  museShared.press?.(target);
  tap(target);
  const want = row ? (row.unlinked ? undefined : row.key) : MUSE_MAIN_ID;
  const done = await until(() => {
    const id = museChatIdFromUrl(location.href);
    return id !== undefined && (want === undefined ? id !== before : id === want) ? true : undefined;
  }, MUSE_PIN.navMs);
  return done === true;
}

async function open(row: MusePinRow | undefined): Promise<void> {
  if (busy || dead || !wanted) return;
  const key = row?.key ?? MUSE_MAIN_ID;
  if (museChatIdFromUrl(location.href) === key) return;
  busy = true;
  box.classList.add('busy');
  note('');
  try {
    if (!(await viaMuse(row)) && wanted && !dead) {
      if (row?.unlinked) note(`没能打开「${row.title.slice(0, 30)}」（或它就是现在这个聊天）：点 Chats，在 Muse 自己的列表里点它。`);
      else location.assign(museChatUrl(key));
    }
  } catch {
    note('没能打开：点 Chats，在 Muse 自己的列表里点它。');
  } finally {
    busy = false;
    box.classList.remove('busy');
    refresh();
  }
}

// ── 看一眼，该摆的摆好 ──

function report(next: MusePinStatus): void {
  status = next;
  const state: MusePinState = { status, count: next === 'off' ? 0 : rows.length };
  const json = JSON.stringify(state);
  if (json === lastStateJson) return;
  lastStateJson = json;
  try {
    void chrome.runtime.sendMessage({ type: MUSE_PIN_MSG.state, state }).catch(() => undefined);
  } catch {
    teardown();
  }
}

/** Muse 的列表刚出现 / 刚收起来：记下结构（排查用），分清是浮层还是常驻的 */
function noteNative(now: Element | undefined, anchor: Element | undefined, rail: Element | undefined): void {
  if (now === native) return;
  if (native && !now) {
    seenGone = withText(SIDE_HEADING).length ? '收起时还留在页面里，只是看不见' : '收起时整个从页面上拿掉';
  }
  nativeStays = false;
  native = now;
  if (!now) return;
  try {
    seenPanel = `外层：${chain(now)}\n${skeleton(now, 4, { n: 70 }, '', Date.now(), Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')}`;
  } catch {
    seenPanel = '';
  }
  // 对话区本来就在它右边（没有被盖住）：它是常驻的侧栏。量的时候先把让开的宽度还回去
  unshift();
  nativeStays = !!anchor && outermost(anchor, [rail, now]).getBoundingClientRect().left >= now.getBoundingClientRect().right - 8;
}

/** 变了才写：同一个值重写一遍也会触发页面变化的通知，会没完没了 */
function place(h: HTMLElement, name: string, value: string): void {
  if (h.style.getPropertyValue(name) !== value) h.style.setProperty(name, value);
}

function off(): void {
  unshift();
  gaveUp = '';
  native = undefined;
  nativeStays = false;
  railEl = undefined;
  clearTimeout(noteTimer);
  host?.remove();
  host = undefined;
  drawn = '';
}

function refresh(): void {
  if (dead) return;
  if (!alive()) return teardown();
  if (!wanted) {
    off();
    return report('off');
  }
  const rail = findRail();
  const anchor = anchorEl(rail);
  noteNative(findNative(), anchor, rail);
  if (nativeStays) {
    unshift();
    host?.remove();
    return report('native');
  }
  const left = Math.round(rail?.getBoundingClientRect().right ?? 0);
  // 按对话区有多宽来分（右边可能还开着 Muse 自己的面板），不按整个窗口
  const right = anchor ? outermost(anchor, [rail]).getBoundingClientRect().right : innerWidth;
  const width = musePinWidth(Math.min(innerWidth, right) - left);
  const h = ensureHost();
  place(h, 'left', `${left}px`);
  place(h, 'width', `${width}px`);

  let room = false;
  if (anchor) {
    room = fit(anchor, rail, left, width);
    paint(outermost(anchor, [rail]));
  }
  draw();
  const button = chatsButton();
  openEl.hidden = !!button && clear(button, left + width);
  // Muse 自己的列表、对话框开着，正好在这一列的位置：给它让出来，收起后马上回来
  const me = h.getBoundingClientRect();
  const over = [native, ...document.querySelectorAll(DIALOGS)].some((x) => {
    if (!x || !visible(x)) return false;
    const r = x.getBoundingClientRect();
    return r.left < me.right - 1 && r.right > me.left + 1;
  });
  place(h, 'visibility', over ? 'hidden' : 'visible');
  report(!rows.length ? 'empty' : room ? 'pinned' : 'cover');
}

function soon(ms: number = MUSE_PIN.debounceMs): void {
  if (dead || debounce) return;
  debounce = setTimeout(() => {
    debounce = undefined;
    refresh();
  }, ms);
}

const observer = new MutationObserver((records) => {
  if (!wanted || records.every((r) => r.target === host)) return;
  // Muse 的列表刚收起来：马上补上，不让这一块空着
  if (native && !native.isConnected) return refresh();
  soon();
});
const onResize = (): void => {
  if (!wanted) return;
  // 窗口变了大小：Muse 的列表是浮层还是常驻，重新认一遍
  native = undefined;
  refresh();
};
let poll: ReturnType<typeof setInterval> | undefined;

/** 没选固定时什么都不看；选了才开始看着页面 */
function setWanted(on: boolean): void {
  if (on === wanted) return;
  wanted = on;
  observer.disconnect();
  clearInterval(poll);
  removeEventListener('resize', onResize);
  if (on) {
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open', 'data-state', 'aria-hidden', 'lang'] });
    poll = setInterval(() => {
      if (document.visibilityState === 'visible') refresh();
    }, MUSE_PIN.pollMs);
    addEventListener('resize', onResize);
  }
  refresh();
}

function teardown(): void {
  if (dead) return;
  dead = true;
  observer.disconnect();
  clearInterval(poll);
  clearTimeout(debounce);
  removeEventListener('resize', onResize);
  off();
  delete museShared.pinReport;
}

function applySettings(raw: unknown): void {
  const s = (raw as { museChats?: { enabled?: unknown; pinList?: unknown } } | undefined)?.museChats;
  const enabled = typeof s?.enabled === 'boolean' ? s.enabled : DEFAULT_SETTINGS.museChats.enabled;
  setWanted(enabled && (typeof s?.pinList === 'boolean' ? s.pinList : DEFAULT_SETTINGS.museChats.pinList));
}

function applyChats(raw: unknown): void {
  rows = musePinRows(sanitizeMuseChatsState(raw));
  if (wanted) refresh();
}

const STATUS_TEXT: Record<MusePinStatus, string> = {
  off: '没选固定',
  pinned: '固定住了，对话区让开了',
  cover: '显示着，但没能让对话区让开',
  empty: '固定住了，还没读到过会话',
  native: 'Muse 自己的列表就常驻在页面上，没有另放',
};

museShared.pinReport = () => {
  if (!wanted) return '[固定会话列表] 没选固定\n';
  const rail = findRail();
  const button = chatsButton();
  const anchor = anchorEl(rail);
  const pane = anchor && outermost(anchor, [rail]);
  const r = pane?.getBoundingClientRect();
  return (
    `[固定会话列表] ${STATUS_TEXT[status]}；列出 ${rows.length} 个；窗口 ${innerWidth}×${innerHeight}；图标栏 ${rail ? `宽 ${Math.round(rail.getBoundingClientRect().width)}` : '没认出来'}；` +
    `Chats 按钮${button ? `找到了（${button.tagName.toLowerCase()}）` : '没找到'}；对话区 ${r ? `从 ${Math.round(r.left)} 到 ${Math.round(r.right)}，外层：${chain(pane)}` : '没认出来'}；让开的办法 ${shifted.length ? shifted.map((x) => `第 ${x.variant + 1} 种`).join('、') : '没用上'}\n` +
    (seenPanel ? `Muse 自己的列表：${native ? '现在开着' : seenGone}\n${seenPanel}` : 'Muse 自己的列表：选了固定之后还没见它打开过（打开一次再生成，就有它的结构）\n')
  );
};

chrome.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse: (r: MusePinState) => void) => {
  if ((msg as { type?: string } | undefined)?.type === MUSE_PIN_MSG.getState && !dead) sendResponse({ status, count: status === 'off' ? 0 : rows.length });
  return false;
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || dead) return;
  if (changes.museChats) applyChats(changes.museChats.newValue);
  if (changes.settings) applySettings(changes.settings.newValue);
});

void chrome.storage.local
  .get(['settings', 'museChats'])
  .then((r) => {
    applyChats(r.museChats);
    applySettings(r.settings);
  })
  .catch(() => undefined);
