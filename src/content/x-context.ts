// X 网页版时间线的「上下文解读」（2026-12-21 新增，见 DECISIONS §118）。只在首页时间线上工作。
// 1. 类型徽章：每张帖子卡片的操作栏上方贴一个小标签——独立帖 / 回复 / 引用 / 转发 / 串帖中段 / 未知。
//    这个脚本只抓 DOM 结构信号（转发提示行、回复对象行、内嵌引用卡片、头像上下的串帖连接线、帖子链接），
//    判定是 core/x-context.ts 里的纯函数（classifyXCard），不看正文。
// 2. 手动解读：徽章旁边一个「解读」按钮。只有你点某一条时，才读那一条的作者和正文，以及页面上已经有的引用原帖、回复对象、
//    同一作者相邻的帖子，交给扩展后台调一次大模型；三行结果显示在那条帖子下面（操作栏上方）。不随滚动自动解读，不批量解读。
// 3. 串帖提示：判定为串帖中段时，徽章旁写"这是串帖中间一条"；解读时带上同一作者相邻的、已经渲染在页面上的帖子。
// 红线（构建时检查）：不发任何网络请求、不读写 Cookie / 页面存储、不点击或模拟点击 X 的任何按钮（不展开串帖、不点"显示更多"）、
// 不滚动页面、不写扩展存储；写页面只用 createElement + textContent，自己的东西放在 Shadow DOM 里。
// X 的页面结构会变：所有选择器集中在下面的 SEL；抓不到卡片骨架（作者栏、操作栏）或读的时候出错，就不显示徽章，
// 不报错、不往控制台写任何东西（用户 2026-12-21 定的）。抓到了骨架但信号不够判定的，显示「未知」。

import { DEFAULT_SETTINGS, X_CONTEXT } from '../config/defaults';
import { X_PAGES } from '../config/endpoints';
import {
  X_CONTEXT_MSG,
  X_INTERPRET_LINES,
  X_KIND_LABEL,
  X_THREAD_MIDDLE_HINT,
  classifyXCard,
  connectorSide,
  isXTimelineUrl,
  pickThreadContext,
  sanitizeXInterpretReply,
  xBadgeTitle,
  xCostNote,
  xHandleFromHref,
  xStatusIdFromHref,
  type XAuthor,
  type XCardSignals,
  type XCardVerdict,
  type XInterpretInput,
  type XInterpretReply,
  type XPostText,
} from '../core/x-context';

// ── 选择器：X 改版时只改这里 ──

const SEL = {
  /** 时间线上的一张帖子卡片 */
  card: 'article[data-testid="tweet"]',
  /** 时间线的一格（一张卡片、一个"显示更多"都各占一格）：用来看两张卡片是不是紧挨着 */
  cell: '[data-testid="cellInnerDiv"]',
  /** 作者栏：名字、@用户名、发布时间 */
  userName: '[data-testid="User-Name"]',
  /** 正文 */
  text: '[data-testid="tweetText"]',
  /** 正文折叠着时的"显示更多"（只看在不在，不点） */
  showMore: '[data-testid="tweet-text-show-more-link"]',
  /** 操作栏（回复、转帖、喜欢那一排）：徽章放在它上面 */
  actions: '[role="group"]',
  /** 卡片顶上的提示行（"某某 已转帖"） */
  socialContext: '[data-testid="socialContext"]',
  /** 头像：串帖连接线在它的正上方 / 正下方 */
  avatar: '[data-testid="Tweet-User-Avatar"]',
  /** 内嵌的引用卡片：一个可点的块，里面另有一个作者栏 */
  quoteBox: 'div[role="link"]',
  /** 带发布时间的帖子链接 */
  timeLink: 'a[href*="/status/"]',
  /** 图片、视频、链接卡片（只看在不在） */
  media: '[data-testid="tweetPhoto"], [data-testid="videoPlayer"], [data-testid="card.wrapper"]',
  link: 'a[href]',
  /** 连接线是一个空的块 */
  thinLine: 'div:empty',
} as const;

const ATTR = 'data-tubemuse';
const HOST = 'x-context';

type XContextSettings = typeof DEFAULT_SETTINGS.xContext;
let settings: XContextSettings = { ...DEFAULT_SETTINGS.xContext };
let dead = false;

function alive(): boolean {
  try {
    return !!chrome.runtime?.id;
  } catch {
    return false;
  }
}

// ── 读一张卡片（只读；读不出骨架就返回 undefined）──

interface CardRead {
  article: HTMLElement;
  /** 操作栏 */
  actions: Element;
  quote: Element | undefined;
  signals: XCardSignals;
  verdict: XCardVerdict;
  /** 帖子 ID（来自带发布时间的帖子链接）；广告没有 */
  id: string | undefined;
  author: XAuthor;
  reposter: XAuthor | undefined;
  replyHandles: string[];
}

/** 一段文字：表情是图片时取它的替代文字，换行照算 */
function readText(el: Element | null | undefined): string {
  let out = '';
  const walk = (n: Node): void => {
    if (n.nodeType === Node.TEXT_NODE) out += n.nodeValue ?? '';
    else if (n instanceof HTMLImageElement) out += n.alt;
    else if (n instanceof HTMLBRElement) out += '\n';
    else if (!(n instanceof HTMLButtonElement)) n.childNodes.forEach(walk);
  };
  if (el) walk(el);
  return out;
}

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** 作者栏 → 名字和用户名。信息流里名字、@用户名都是主页链接；引用卡片里是纯文字 */
function readAuthor(box: Element): XAuthor {
  let name = '';
  let handle = '';
  for (const a of box.querySelectorAll<HTMLAnchorElement>(SEL.link)) {
    const h = xHandleFromHref(a.href, X_PAGES);
    if (!h) continue;
    handle ||= h;
    const t = squash(readText(a));
    if (t && !t.startsWith('@')) name ||= t;
  }
  if (!handle || !name) {
    // 没有链接（引用卡片）：按文字找，"@xxx"是用户名，它前面的第一段是名字
    const parts = [...box.querySelectorAll('span')].filter((s) => !s.querySelector('span')).map((s) => squash(readText(s)));
    for (const t of parts) {
      const m = /^@([A-Za-z0-9_]{1,15})$/.exec(t);
      if (m) handle ||= m[1]!;
      else if (t && !handle && !/^[·•]$/.test(t)) name ||= t;
    }
  }
  return { name, handle };
}

const transparent = (color: string): boolean => color === 'transparent' || /^rgba\(.*,\s*0\)$/.test(color);

function readCard(article: HTMLElement): CardRead | undefined {
  const quote = [...article.querySelectorAll(SEL.quoteBox)].find((d) => d.querySelector(SEL.userName));
  const own = (el: Element): boolean => !(quote?.contains(el) ?? false) && !el.closest(`[${ATTR}]`);
  // 卡片骨架：自己的作者栏和操作栏。少一样就当没抓到（不显示徽章）
  const userName = [...article.querySelectorAll(SEL.userName)].find(own);
  const actions = [...article.querySelectorAll(SEL.actions)].filter(own).pop();
  if (!userName || !actions) return undefined;
  const author = readAuthor(userName);

  const timeLink = [...article.querySelectorAll<HTMLAnchorElement>(SEL.timeLink)].find((a) => own(a) && !!a.querySelector('time'));
  const id = timeLink ? xStatusIdFromHref(timeLink.href, X_PAGES) : undefined;

  // 转发提示行：提示行本身是（或包着）一个指向转发者主页的链接。"已置顶"之类没有链接的不算
  let reposter: XAuthor | undefined;
  const social = [...article.querySelectorAll(SEL.socialContext)].find(own);
  const socialLink = social ? (social.closest<HTMLAnchorElement>(SEL.link) ?? social.querySelector<HTMLAnchorElement>(SEL.link)) : null;
  const reposterHandle = socialLink ? xHandleFromHref(socialLink.href, X_PAGES) : undefined;
  if (social && reposterHandle) reposter = { name: squash(readText(social.querySelector('span span') ?? null)), handle: reposterHandle };

  // 回复对象行：作者栏之后、操作栏之前，不在正文、引用卡片、提示行、媒体里的"@用户名"主页链接
  const text = [...article.querySelectorAll(SEL.text)].find(own);
  const replyHandles: string[] = [];
  for (const a of article.querySelectorAll<HTMLAnchorElement>(SEL.link)) {
    if (!own(a) || userName.contains(a) || text?.contains(a) || actions.contains(a) || social?.contains(a) || a === socialLink || a.closest(SEL.media)) continue;
    if (!(userName.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING) || !(a.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
    const h = xHandleFromHref(a.href, X_PAGES);
    if (h && squash(readText(a)).startsWith('@') && !replyHandles.includes(h)) replyHandles.push(h);
  }

  // 串帖连接线：头像正上方 / 正下方的一条有颜色的竖细线
  let connectorAbove: boolean | null = null;
  let connectorBelow: boolean | null = null;
  const avatar = [...article.querySelectorAll(SEL.avatar)].find(own);
  const box = avatar?.getBoundingClientRect();
  if (box && box.width > 0 && box.height > 0) {
    connectorAbove = false;
    connectorBelow = false;
    for (const line of article.querySelectorAll(SEL.thinLine)) {
      if (!own(line)) continue;
      const side = connectorSide(line.getBoundingClientRect(), box);
      if (!side || transparent(getComputedStyle(line).backgroundColor)) continue;
      if (side === 'above') connectorAbove = true;
      else connectorBelow = true;
    }
  }

  const signals: XCardSignals = { repostContext: !!reposter, replyRow: replyHandles.length > 0, quoteCard: !!quote, connectorAbove, connectorBelow, permalink: !!id };
  return { article, actions, quote, signals, verdict: classifyXCard(signals), id, author, reposter, replyHandles };
}

/** 读正文（只在你点「解读」时读）：这一条自己的，或它引用的那一条的 */
function readPost(c: CardRead, which: 'own' | 'quote'): XPostText | undefined {
  const inQuote = (el: Element): boolean => c.quote?.contains(el) ?? false;
  const mine = (el: Element): boolean => (which === 'quote' ? inQuote(el) : !inQuote(el)) && !el.closest(`[${ATTR}]`);
  if (which === 'quote' && !c.quote) return undefined;
  const text = [...c.article.querySelectorAll(SEL.text)].find(mine);
  const quoteName = which === 'quote' ? c.quote?.querySelector(SEL.userName) : undefined;
  return {
    author: which === 'own' ? c.author : quoteName ? readAuthor(quoteName) : { name: '', handle: '' },
    // 多读一个字：超过上限时后台据此注明"只读到一部分"
    text: readText(text).slice(0, (which === 'own' ? X_CONTEXT.maxTextChars : X_CONTEXT.contextTextChars) + 1),
    truncated: [...c.article.querySelectorAll(SEL.showMore)].some(mine),
    media: [...c.article.querySelectorAll(SEL.media)].some(mine),
  };
}

/** 页面上按顺序读得出来的全部卡片（读一张出错不影响别的） */
function readCards(): CardRead[] {
  const out: CardRead[] = [];
  for (const article of document.querySelectorAll<HTMLElement>(SEL.card)) {
    try {
      const c = readCard(article);
      if (c) out.push(c);
    } catch {
      // 这一张读不出来：不显示徽章
    }
  }
  return out;
}

/** 两张卡片在时间线上是不是紧挨着：各自那一格是相邻的兄弟；认不出"格"时，按读到的顺序相邻算 */
function adjacent(prev: CardRead | undefined, cur: CardRead): boolean {
  if (!prev) return false;
  const a = prev.article.closest(SEL.cell);
  const b = cur.article.closest(SEL.cell);
  return a && b ? b.previousElementSibling === a : !a && !b;
}

/** 你点了这一条的「解读」：这一条 + 页面上已经有的上下文 */
function buildInput(cards: readonly CardRead[], index: number): XInterpretInput | undefined {
  const c = cards[index];
  const post = c ? readPost(c, 'own') : undefined;
  if (!c || !post) return undefined;
  const pick = pickThreadContext(
    cards.map((x, i) => ({ handle: x.author.handle, connectorAbove: x.signals.connectorAbove === true, connectorBelow: x.signals.connectorBelow === true, adjacentToPrev: adjacent(cards[i - 1], x) })),
    index,
  );
  const at = (i: number): XPostText[] => {
    const p = cards[i] ? readPost(cards[i], 'own') : undefined;
    return p ? [p] : [];
  };
  const quote = readPost(c, 'quote');
  const parent = pick.parent !== undefined ? at(pick.parent)[0] : undefined;
  return {
    kind: c.verdict.kind,
    post,
    ...(c.reposter ? { reposter: c.reposter } : {}),
    ...(quote ? { quote } : {}),
    replyHandles: c.replyHandles,
    ...(parent ? { parent } : {}),
    parentMissing: pick.parentMissing,
    nextMissing: pick.nextMissing,
    threadBefore: pick.before.flatMap(at),
    threadAfter: pick.after.flatMap(at),
  };
}

// ── 解读的状态（只在这个标签页的内存里；刷新页面就没了）──

type RunState = { status: 'pending' } | { status: 'done'; reply: Extract<XInterpretReply, { ok: true }>; open: boolean } | { status: 'failed'; message: string; hint?: string };

/** 帖子 ID → 状态。时间线往回滚、卡片重新出现时接着显示，不用再花钱 */
const runs = new Map<string, RunState>();

function remember(id: string, state: RunState): void {
  runs.delete(id);
  runs.set(id, state);
  for (const key of runs.keys()) {
    if (runs.size <= X_CONTEXT.maxCachedResults) break;
    if (runs.get(key)?.status !== 'pending') runs.delete(key);
  }
}

// ── 页面上我们加的东西：每张卡片一个 Shadow DOM 宿主（徽章、提示、按钮、结果）──

const CSS = `
:host { all: initial; display: block; margin: 8px 0 2px; }
.row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font: 500 12px/1.4 system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; color: #536471; }
:host([data-theme="dark"]) .row { color: #8b98a5; }
.badge { box-sizing: border-box; padding: 0 8px; border: 1px solid currentColor; border-radius: 999px; white-space: nowrap; cursor: default; }
.badge[data-kind="reply"] { color: #1d9bf0; }
.badge[data-kind="quote"] { color: #7856ff; }
:host([data-theme="dark"]) .badge[data-kind="quote"] { color: #a08bff; }
.badge[data-kind="repost"] { color: #00a36c; }
.badge[data-kind="thread-middle"] { color: #c2710c; }
:host([data-theme="dark"]) .badge[data-kind="thread-middle"] { color: #e8a13a; }
.badge[data-kind="unknown"] { border-style: dashed; }
.hint { white-space: nowrap; }
button { all: unset; box-sizing: border-box; cursor: pointer; padding: 1px 10px; border-radius: 999px; background: rgba(120, 134, 148, .16); color: inherit; font: inherit; white-space: nowrap; }
button:hover { background: rgba(120, 134, 148, .3); }
button:focus-visible { outline: 2px solid #1d9bf0; outline-offset: 1px; }
button[disabled] { cursor: default; opacity: .6; }
.panel { margin-top: 6px; padding: 8px 12px; border-radius: 12px; background: rgba(120, 134, 148, .12); font: 400 13px/1.55 system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; color: #0f1419; cursor: auto; }
:host([data-theme="dark"]) .panel { color: #e7e9ea; }
.panel p { margin: 0 0 4px; overflow-wrap: anywhere; }
.panel b { font-weight: 600; }
.panel .gap, .panel .foot { font-size: 12px; color: #536471; }
:host([data-theme="dark"]) .panel .gap, :host([data-theme="dark"]) .panel .foot { color: #8b98a5; }
.panel .err { color: #c0392b; }
:host([data-theme="dark"]) .panel .err { color: #ff7b72; }
.panel .tools { display: flex; gap: 8px; margin-top: 6px; font-size: 12px; color: #536471; }
:host([data-theme="dark"]) .panel .tools { color: #8b98a5; }
[hidden] { display: none !important; }
`;

interface Ui {
  host: HTMLElement;
  badge: HTMLSpanElement;
  hint: HTMLSpanElement;
  go: HTMLButtonElement;
  panel: HTMLDivElement;
  /** 这个宿主现在属于哪条帖子（X 会复用元素） */
  id: string | undefined;
  /** 上一次画的内容：一样就不动页面 */
  painted: string;
}

const uis = new WeakMap<HTMLElement, Ui>();

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** 我们这一块里的点击、按键不往外传：不让 X 当成"点了这条帖子"去打开它，也不触发 X 的键盘快捷键 */
const ISOLATED = ['click', 'dblclick', 'auxclick', 'contextmenu', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'keydown', 'keyup', 'keypress'];

function makeUi(): Ui {
  const host = el('div');
  host.setAttribute(ATTR, HOST);
  const root = host.attachShadow({ mode: 'open' });
  const style = el('style');
  style.textContent = CSS;
  const row = el('div', 'row');
  const badge = el('span', 'badge');
  const hint = el('span', 'hint', X_THREAD_MIDDLE_HINT);
  const go = el('button');
  go.type = 'button';
  const panel = el('div', 'panel');
  row.append(badge, hint, go);
  root.append(style, row, panel);
  const ui: Ui = { host, badge, hint, go, panel, id: undefined, painted: '' };
  go.addEventListener('click', () => onGo(ui));
  for (const type of ISOLATED) host.addEventListener(type, (e) => e.stopPropagation());
  uis.set(host, ui);
  return ui;
}

function toolButton(label: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', undefined, label);
  b.type = 'button';
  b.title = title;
  b.addEventListener('click', onClick);
  return b;
}

function paintPanel(ui: Ui, state: RunState | undefined): void {
  const parts: HTMLElement[] = [];
  if (state?.status === 'pending') parts.push(el('p', 'foot', '正在解读这一条…（只发了这一条和页面上读得到的上下文）'));
  else if (state?.status === 'failed') {
    const err = el('p', 'err', `没解读成：${state.message}${state.hint ? `。${state.hint}` : ''}`);
    err.setAttribute('role', 'alert');
    parts.push(err);
  } else if (state?.status === 'done' && state.open) {
    for (const { key, label } of X_INTERPRET_LINES) {
      const p = el('p');
      p.dataset.line = key;
      p.append(el('b', undefined, `${label}：`), document.createTextNode(state.reply.lines[key]));
      parts.push(p);
    }
    for (const gap of state.reply.gaps) parts.push(el('p', 'gap', `注：缺少上下文——${gap}`));
    parts.push(el('p', 'foot', xCostNote(state.reply)));
    const tools = el('div', 'tools');
    tools.append(toolButton('重新解读', '再问一次大模型（会再花一次钱）', () => run(ui, true)));
    parts.push(tools);
  }
  ui.panel.replaceChildren(...parts);
  ui.panel.hidden = !parts.length;
}

/** 把这张卡片现在该显示的东西画上去；和上次一样就不碰页面 */
function paint(ui: Ui, c: CardRead, theme: string): void {
  const state = c.id ? runs.get(c.id) : undefined;
  const key = JSON.stringify([c.id, c.verdict, theme, state]);
  ui.id = c.id;
  if (ui.painted === key) return;
  ui.painted = key;
  ui.host.dataset.theme = theme;
  ui.host.dataset.kind = c.verdict.kind;
  ui.badge.dataset.kind = c.verdict.kind;
  ui.badge.textContent = X_KIND_LABEL[c.verdict.kind];
  ui.badge.title = xBadgeTitle(c.verdict);
  ui.hint.hidden = c.verdict.kind !== 'thread-middle';
  // 没有帖子链接的（广告）不解读
  ui.go.hidden = !c.id;
  ui.go.disabled = state?.status === 'pending';
  ui.go.textContent = state?.status === 'pending' ? '解读中…' : state?.status === 'done' ? (state.open ? '收起解读' : '展开解读') : state?.status === 'failed' ? '重试解读' : '解读';
  ui.go.title =
    state?.status === 'done'
      ? '解读结果留在这个标签页里，收起 / 展开不再花钱'
      : '把这一条的正文、作者，和页面上读得到的引用原帖、回复对象、同一作者相邻的帖子发给你选的大模型，解读它在回应什么、梗或背景、作者立场（会花一点钱；只在你点的时候）';
  if (state) ui.host.dataset.state = state.status;
  else delete ui.host.dataset.state;
  paintPanel(ui, state);
}

function onGo(ui: Ui): void {
  const state = ui.id ? runs.get(ui.id) : undefined;
  if (state?.status === 'pending') return;
  if (state?.status === 'done' && ui.id) {
    remember(ui.id, { ...state, open: !state.open });
    return schedule(0);
  }
  run(ui, false);
}

/** 解读 ui 所在的那一条：只这一条，只这一次 */
function run(ui: Ui, again: boolean): void {
  if (dead || !alive()) return teardown();
  const id = ui.id;
  if (!id || runs.get(id)?.status === 'pending' || (!again && runs.get(id)?.status === 'done')) return;
  let input: XInterpretInput | undefined;
  try {
    const cards = readCards();
    input = buildInput(
      cards,
      cards.findIndex((c) => c.article.contains(ui.host)),
    );
  } catch {
    input = undefined;
  }
  if (!input) {
    remember(id, { status: 'failed', message: '没读到这条帖子的内容', hint: '刷新 X 页面后再点一次' });
    return schedule(0);
  }
  remember(id, { status: 'pending' });
  schedule(0);
  chrome.runtime
    .sendMessage({ type: X_CONTEXT_MSG.interpret, input })
    .then(
      (raw: unknown) => sanitizeXInterpretReply(raw),
      (): XInterpretReply => ({ ok: false, message: 'TubeMuse 刚更新或重新加载过', hint: '刷新这个页面后再点' }),
    )
    .then((reply) => {
      remember(id, reply.ok ? { status: 'done', reply, open: true } : { status: 'failed', message: reply.message, ...(reply.hint ? { hint: reply.hint } : {}) });
      schedule(0);
    });
}

/** 徽章那一块放在操作栏的正上方：占自己的一行，不盖住正文，也不占 X 原有的可点区域 */
function ensureUi(c: CardRead, theme: string): void {
  const parent = c.actions.parentElement;
  if (!parent) return;
  let ui: Ui | undefined;
  for (const host of c.article.querySelectorAll<HTMLElement>(`[${ATTR}="${HOST}"]`)) {
    const known = uis.get(host);
    if (known && !ui && host.parentElement === parent) ui = known;
    else host.remove();
  }
  if (!ui) {
    ui = makeUi();
    parent.insertBefore(ui.host, c.actions);
  }
  paint(ui, c, theme);
}

function removeAll(): void {
  for (const host of document.querySelectorAll(`[${ATTR}="${HOST}"]`)) host.remove();
}

/** X 现在是深色还是浅色（看页面底色；我们的东西在 Shadow DOM 里，继承不到 X 的颜色） */
function theme(): string {
  const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(getComputedStyle(document.body).backgroundColor);
  if (m && !transparent(getComputedStyle(document.body).backgroundColor)) return 0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3]) < 128 ? 'dark' : 'light';
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

// ── 扫描 ──

/** 读过、之后没变过的卡片不重读（时间线上别处一直在变） */
const cache = new WeakMap<HTMLElement, CardRead>();
let dirty = new Set<HTMLElement>();

let timer: ReturnType<typeof setTimeout> | undefined;
function schedule(delay: number = X_CONTEXT.scanDelayMs): void {
  if (dead || timer) return;
  timer = setTimeout(() => {
    timer = undefined;
    try {
      scan();
    } catch {
      // 页面结构对不上：这一轮什么都不显示，不报错
    }
  }, delay);
}

function scan(): void {
  if (!alive()) return teardown();
  if (!settings.enabled || !isXTimelineUrl(location.href, X_PAGES)) return removeAll();
  const changed = dirty;
  dirty = new Set();
  // 先全部读完（量位置），再动页面：不来回触发排版
  const jobs: { article: HTMLElement; card: CardRead | undefined }[] = [];
  for (const article of document.querySelectorAll<HTMLElement>(SEL.card)) {
    let card = changed.has(article) ? undefined : cache.get(article);
    if (!card || !card.actions.isConnected) {
      try {
        card = readCard(article);
      } catch {
        card = undefined;
      }
      // 头像还没排好版（看不出连接线）的先不记：下一轮再读
      if (card && card.signals.connectorAbove !== null) cache.set(article, card);
      else cache.delete(article);
    }
    jobs.push({ article, card });
  }
  const now = theme();
  for (const { article, card } of jobs) {
    try {
      if (card) ensureUi(card, now);
      // 抓不到卡片骨架：不显示徽章（原来有的拿掉）
      else for (const host of article.querySelectorAll(`[${ATTR}="${HOST}"]`)) host.remove();
    } catch {
      // 这一张放不上去：跳过
    }
  }
}

// ── 生命周期 ──

const ours = (n: Node): boolean => {
  const e = n instanceof Element ? n : n.parentElement;
  return !!e && (e.hasAttribute(ATTR) || !!e.closest(`[${ATTR}]`));
};

const observer = new MutationObserver((records) => {
  let relevant = false;
  for (const r of records) {
    if (ours(r.target) || (r.type === 'childList' && [...r.addedNodes, ...r.removedNodes].every(ours))) continue;
    relevant = true;
    const article = (r.target instanceof Element ? r.target : r.target.parentElement)?.closest<HTMLElement>(SEL.card);
    if (article) dirty.add(article);
  }
  if (relevant) schedule();
});

function teardown(): void {
  if (dead) return;
  dead = true;
  observer.disconnect();
  try {
    removeAll();
  } catch {
    // 页面正在卸载
  }
}

function applySettings(raw: unknown): void {
  const x = (raw as { xContext?: Partial<XContextSettings> } | undefined)?.xContext;
  settings = { ...DEFAULT_SETTINGS.xContext, ...(x && typeof x === 'object' ? x : {}) };
  schedule(0);
}

void chrome.storage.local
  .get('settings')
  .then((r) => applySettings(r.settings))
  .catch(() => undefined);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && !dead && changes.settings) applySettings(changes.settings.newValue);
});
// 时间线往下滚出新卡片、切换"为你推荐 / 正在关注"、站内跳转（X 不重新加载页面）：都重新看一遍
observer.observe(document.documentElement, { childList: true, subtree: true });
window.addEventListener('popstate', () => schedule());
schedule();
