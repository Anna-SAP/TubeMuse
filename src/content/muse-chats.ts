// Muse 网页版（muse.ai）的页面脚本（2026-12-21 新增，见 DECISIONS §115）：给侧边栏「Muse」页读聊天列表。
// 读的只有：
// - 网址（这一页是主聊天还是哪个旁聊：/thread/<会话 ID>）；
// - 左侧栏里指向各个旁聊的链接：会话 ID、标题，以及那一行上的日期（Muse 只在鼠标停上去时显示它——在页面里就读，不在就等你划过时记下）；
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
/** 当前聊天的最后一条：连着 settleMs 没变才交出去 */
let pending: { sig: string; since: number } | undefined;
let settleTimer: ReturnType<typeof setTimeout> | undefined;
let debounceTimer: ReturnType<typeof setTimeout> | undefined;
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
function floatingDate(links: readonly HTMLAnchorElement[], now: number, tz: string): { id: string; text?: string; time?: string } | undefined {
  const hovered = links.filter((a) => rowOf(a).matches(':hover'));
  const a = hovered[0];
  if (hovered.length !== 1 || !a) return undefined;
  const row = rowOf(a);
  let top: Element = a;
  while (top.parentElement && top.parentElement !== document.body) top = top.parentElement;
  const layers = [...document.body.children].filter((x) => x !== top && x.tagName !== 'SCRIPT' && x.tagName !== 'STYLE');
  for (const tip of document.querySelectorAll('[role="tooltip"]')) if (!row.contains(tip) && !layers.some((l) => l.contains(tip))) layers.push(tip);
  const id = museChatIdFromUrl(a.href) ?? '';
  for (const layer of layers) {
    for (const x of [layer, ...layer.querySelectorAll('time, span, div, p, small')]) {
      if (x.childElementCount !== 0) continue;
      const iso = x.getAttribute('datetime');
      if (iso && iso.length <= 40 && /^\d{4}-\d{2}-\d{2}T/.test(iso)) return { id, time: iso };
      const t = x.textContent ?? '';
      if (t.length > 40) continue;
      const s = squash(t);
      if (s && parseMuseDate(s, now, tz)) return { id, text: s };
    }
  }
  return undefined;
}

const MORE = /^(显示更多|顯示更多|show more|さらに表示)$/i;

/** 列表下面是不是还有"显示更多"（有的话读到的旁聊不全；脚本不替你点） */
function hasMore(links: readonly HTMLAnchorElement[], skip: Element | undefined): boolean {
  const first = links[0];
  const last = links.at(-1);
  if (!first || !last) return false;
  let scope: Element | null = first.parentElement;
  while (scope && !scope.contains(last)) scope = scope.parentElement;
  scope = scope?.parentElement ?? scope;
  if (!scope) return false;
  return [...scope.querySelectorAll('button, [role="button"], a')].some((el) => !skip?.contains(el) && MORE.test(squash(el.textContent)));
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

/** 这条消息的文字：看得见的文字（保留分段）；元素自己没有文字时用读屏标注里的 */
function messageText(f: Found): string {
  const el = f.el as HTMLElement;
  let t = (typeof el.innerText === 'string' ? el.innerText : (el.textContent ?? '')).trim();
  // 只给读屏软件看的那一小段标注也在文字里：去掉开头的"助手消息："
  const lead = museMessageLabel(t);
  if (lead) t = lead.text;
  // 消息元素里带着的时间（"12月14日""14:05"）不是消息的内容：在开头或末尾时去掉
  for (const x of el.querySelectorAll('time')) {
    const s = (x.textContent ?? '').trim();
    if (!s || s.length > 40) continue;
    if (t.endsWith(s)) t = t.slice(0, -s.length).trimEnd();
    else if (t.startsWith(s)) t = t.slice(s.length).trimStart();
  }
  return t || f.labelText || '';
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
    if (s && parseMuseDate(s, now, tz)) mark = s;
  }
  return mark;
}

// ── 看一眼、交出去 ──

function look(): MuseSnapshot | undefined {
  const now = Date.now();
  const id = museChatIdFromUrl(location.href);
  const found = id ? findLast() : undefined;
  const links = sideLinks(found?.how === 'layout' ? (found.el.parentElement ?? found.el) : found?.el);
  const rows = links.slice(0, MUSE_CHATS.maxRows).map(readRow);
  const float = floatingDate(links, now, zone());
  const floated = float ? rows.find((r) => r.id === float.id) : undefined;
  if (float && floated) {
    if (float.time && !floated.time) floated.time = float.time;
    else if (float.text && floated.extra.length < MUSE_CHATS.maxRowTexts) floated.extra.push(float.text);
  }
  const more = hasMore(links, found?.el);
  const snap: MuseSnapshot = {};
  if (rows.length) {
    snap.rows = rows;
    if (more) snap.more = true;
  }

  const full = found ? messageText(found) : '';
  const text = full.slice(0, MUSE_CHATS.lastMaxChars * 2);
  let settled = false;
  if (id && found && text) {
    const sig = `${id}\n${found.how}\n${text}`;
    if (pending?.sig !== sig) pending = { sig, since: now };
    settled = now - pending.since >= MUSE_CHATS.settleMs;
    if (settled) {
      const time = [...found.el.querySelectorAll('time[datetime]')].at(-1)?.getAttribute('datetime') ?? undefined;
      const mark = dateMark(found, now, zone());
      const conversation: MuseConversationRaw = {
        id,
        text,
        how: found.how,
        ...(full.length > text.length ? { cut: true } : {}),
        ...(found.role ? { role: found.role } : {}),
        ...(time ? { time } : {}),
        ...(mark ? { mark } : {}),
      };
      snap.conversation = conversation;
    } else if (!settleTimer) {
      settleTimer = setTimeout(() => {
        settleTimer = undefined;
        check();
      }, MUSE_CHATS.settleMs - (now - pending.since) + 50);
    }
  } else {
    pending = undefined;
  }

  // 亲眼看到新消息：只在标签页在前台时看（后台标签页里定时器很慢，分不清是刚来的还是补收的）
  if (document.visibilityState === 'visible' && watch.observe(id, id && found && text ? { count: found.count, text } : undefined, now)) liveId = id;

  tab = { enabled: true, rows: rows.length, more, ...(id ? { current: id } : {}), ...(found && text ? { conversation: { how: found.how, settled } } : {}) };
  return snap;
}

function status(): MuseTabState {
  return enabled ? tab : { enabled: false, rows: 0, more: false };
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
  report(enabled ? look() : undefined);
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
window.addEventListener('popstate', soon);

function teardown(): void {
  if (dead) return;
  dead = true;
  observer.disconnect();
  clearInterval(poll);
  clearTimeout(settleTimer);
  clearTimeout(debounceTimer);
  document.removeEventListener('visibilitychange', onVisible);
  window.removeEventListener('popstate', soon);
}

// ── 页面结构摘要（排查用；只有标签名、属性名和少数无关内容的属性值，聊天的标题和文字一律换成字数）──

const SAFE_ATTRS = new Set(['role', 'data-testid', 'data-state', 'aria-hidden', 'aria-current', 'aria-expanded', 'aria-selected', 'datetime', 'type', 'dir', 'class']);

function describeText(t: string, now: number, tz: string): string {
  const s = squash(t);
  if (!s) return '';
  if (parseMuseDate(s, now, tz)) return `"${s}"`;
  const label = museMessageLabel(s);
  return label ? `«标注:${label.role}+${label.text.length}字»` : `«${s.length}字»`;
}

function skeleton(el: Element, depth: number, budget: { n: number }, indent: string, now: number, tz: string): string {
  if (budget.n-- <= 0) return `${indent}…\n`;
  const attrs = [...el.attributes].map((a) => {
    if (SAFE_ATTRS.has(a.name)) return `${a.name}="${a.value.slice(0, 80)}"`;
    if (a.name === 'href') {
      const id = museChatIdFromUrl((el as HTMLAnchorElement).href ?? '');
      return `href=${id === undefined ? '其他' : id === MUSE_MAIN_ID ? '主聊天' : '旁聊'}`;
    }
    if (a.name === 'aria-label' || a.name === 'title' || a.name === 'placeholder') return `${a.name}=${describeText(a.value, now, tz)}`;
    return a.name;
  });
  let out = `${indent}<${el.tagName.toLowerCase()}${attrs.length ? ` ${attrs.join(' ')}` : ''}>\n`;
  for (const n of el.childNodes) {
    if (n.nodeType === Node.TEXT_NODE) {
      const t = describeText(n.nodeValue ?? '', now, tz);
      if (t) out += `${indent}  ${t}\n`;
    } else if (n.nodeType === Node.ELEMENT_NODE) {
      out += depth > 0 ? skeleton(n as Element, depth - 1, budget, `${indent}  `, now, tz) : `${indent}  <${(n as Element).tagName.toLowerCase()} …>\n`;
    }
  }
  return out;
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
  const links = sideLinks(found?.el);
  const budget = { n: 260 };
  let out = `TubeMuse「Muse」页的页面结构摘要（不含聊天标题和内容：文字只写字数，日期样式的文字除外）\n`;
  out += `页面：${id === undefined ? '不是聊天页' : id === MUSE_MAIN_ID ? '主聊天' : '旁聊'}；语言 ${document.documentElement.lang || '?'}；全部链接 ${document.querySelectorAll('a[href]').length} 个，其中旁聊链接 ${links.length} 个；导航栏 ${document.querySelectorAll(NAV).length} 个\n`;
  out += `最后一条消息：${found ? `${found.how}，共 ${found.count} 条，文字 ${messageText(found).length} 字` : '没认出来'}\n`;
  const mark = found ? dateMark(found, now, tz) : undefined;
  out += `聊天里的日期标记：${mark ? `"${mark}"` : '没有'}\n`;
  const sample = [links[0], links[1], links.at(-1)].filter((a, i, arr): a is HTMLAnchorElement => !!a && arr.indexOf(a) === i);
  sample.forEach((a, i) => {
    out += `\n[左侧栏第 ${i + 1} 个样本] 外层：${chain(rowOf(a))}\n${skeleton(rowOf(a), 5, budget, '', now, tz)}`;
  });
  if (!links.length) {
    const nav = document.querySelector(NAV);
    if (nav) out += `\n[导航栏] 外层：${chain(nav)}\n${skeleton(nav, 4, budget, '', now, tz)}`;
  }
  if (found) out += `\n[最后一条消息] 外层：${chain(found.el)}\n${skeleton(found.el, 3, budget, '', now, tz)}`;
  const composer = [...document.querySelectorAll('textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"]')].at(-1);
  if (composer) out += `\n[输入框] 外层：${chain(composer)}\n${skeleton(composer, 0, budget, '', now, tz)}`;
  return out.slice(0, 20_000);
}

function applySettings(raw: unknown): void {
  const x = (raw as { museChats?: { enabled?: unknown } } | undefined)?.museChats;
  enabled = typeof x?.enabled === 'boolean' ? x.enabled : DEFAULT_SETTINGS.museChats.enabled;
  check();
}

chrome.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse: (r: MuseTabState | { text: string }) => void) => {
  const type = (msg as { type?: string } | undefined)?.type;
  if (type === MUSE_CHATS_MSG.getState) {
    if (enabled && !dead) look();
    sendResponse(status());
  } else if (type === MUSE_CHATS_MSG.diag) {
    // 设置里关掉之后一个字都不读：页面结构摘要也一样
    sendResponse({ text: enabled ? diagnose() : 'Muse 聊天列表已在设置里关闭：这一页什么都不读。打开之后再生成。' });
  }
  return false;
});

void chrome.storage.local
  .get('settings')
  .then((r) => applySettings(r.settings))
  .catch(() => undefined);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && !dead && changes.settings) applySettings(changes.settings.newValue);
});

check();
