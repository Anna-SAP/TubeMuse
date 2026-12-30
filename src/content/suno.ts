// Suno 网页版（suno.com）的页面脚本（2026-12-05 新增，见 DECISIONS §98）：只回答侧边栏「Suno」页"现在播放条上是哪首"。
// 读的只有页面底部播放条：标题链接（/song/<歌曲 ID>，同名的几个版本靠它分开）、作者链接（/@<用户名>）、封面图的地址，
// 以及 Suno 播放器 <audio id="active-audio-play"> 的时长和在不在放（2026-12-05 实测的结构）。
// 「下载歌词」（2026-12-18 新增，见 DECISIONS §113）：只在侧边栏要的时候（用户点了「下载歌词」）读一次这个歌曲页主区的歌名和歌词栏；
// 歌词栏折叠着（Suno 只放了前几行，"… More" 没展开）时，先看右边的歌曲详情栏——它显示的正是这一首时取那里的全文、什么都不点；
// 否则替用户点一下歌词栏末尾那个"… More"（2026-12-18 用户同意的：只点这一个，不点"Less"收回去），展开了再读；
// 认不出那个按钮、点了没展开就照实说，不存半截。不读页面数据（2026-12-18 实测的结构）。
// 「下载 Style」（2026-12-31 新增，见 DECISIONS §160）：只在侧边栏要的时候（用户点了「下载 Style」）读一次主区"Styles"那一栏的全文；
// 截断着时替用户点一下 Styles 自己末尾的"… More"（用户要求的：只点这一个，不点"Less"），展开了再读，读不全照实说。
// 歌词和 Styles 各认各的那一栏、各点各的"… More"，互不相干。平时（侧边栏不问时）只多看一眼网址：是不是歌曲页、是哪首。
// 红线：不发任何网络请求、不往页面写任何东西（一个元素都不加）、不点击或模拟点击 Suno 的任何按钮（不会替你点赞、收藏、下载；
// 例外只有两个：歌词的"… More"，只在用户点了「下载歌词」、又非点不可时点一下；Styles 的"… More"，只在用户点了「下载 Style」、
// 又非点不可时点一下）、
// 不碰播放器（不播放、不暂停、不跳转）、不碰 Cookie / 本地存储 / 登录状态、不读页面数据和列表里别的歌（构建时检查）。
// 收藏由侧边栏写进本机存储；这里只交出读到的东西（侧边栏还会逐项校验）。

import { DEFAULT_SETTINGS, SUNO } from '../config/defaults';
import { SUNO_MSG, sanitizeSunoDuration, sunoCoverUrl, sunoHandleFromUrl, sunoIdFromUrl, type SunoNowPlaying, type SunoTabState } from '../core/suno';
import type { SunoLyricsRaw } from '../core/suno-lyrics';
import type { SunoStyleRaw } from '../core/suno-style';

let enabled: boolean = DEFAULT_SETTINGS.suno.enabled;
let dead = false;
let lastJson = '';
/**
 * 播放器上一次载入音频时播放条上是哪首：时长只算在这首头上。换歌时播放条先换、音频解密好了才到（2026-12-05 实测），
 * 这之间 <audio> 的时长还是上一首的，不能张冠李戴到这一首上
 */
let durationOwner: string | undefined;

function alive(): boolean {
  try {
    return !!chrome.runtime?.id;
  } catch {
    return false;
  }
}

const text = (el: Element | null | undefined): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

/** Suno 的播放器（播放条放的就是它；另一个 #silent-audio 是 Suno 自己用来解锁自动播放的静音片段） */
const player = (): HTMLAudioElement | null => document.querySelector<HTMLAudioElement>('audio#active-audio-play');

/** 播放条：从它的按钮（aria-label 是"Playbar: …"）往上，到第一个含歌曲链接的那一层 */
function playbar(): Element | undefined {
  let el = document.querySelector('button[aria-label^="Playbar:"]')?.parentElement;
  for (let i = 0; el && el !== document.body && i < 16; i++, el = el.parentElement) {
    if (el.querySelector('a[href*="/song/"]')) return el;
  }
  return undefined;
}

const songLinks = (root: ParentNode, sel: string): HTMLAnchorElement[] => [...root.querySelectorAll<HTMLAnchorElement>(sel)].filter((a) => sunoIdFromUrl(a.href));

/** 播放条上的标题链接（封面那个链接也指向同一首，但没有文字） */
function titleLinks(): HTMLAnchorElement[] {
  const labelled = songLinks(document, 'a[aria-label^="Playbar: Title"][href]');
  if (labelled.length) return labelled;
  // aria-label 换了写法时：退到播放条那一层里的歌曲链接
  const bar = playbar();
  return bar ? songLinks(bar, 'a[href]') : [];
}

function authorLink(): HTMLAnchorElement | undefined {
  const labelled = [...document.querySelectorAll<HTMLAnchorElement>('a[aria-label^="Playbar: Artist"][href]')].find((a) => sunoHandleFromUrl(a.href));
  if (labelled) return labelled;
  const bar = playbar();
  return bar ? [...bar.querySelectorAll<HTMLAnchorElement>('a[href]')].find((a) => sunoHandleFromUrl(a.href)) : undefined;
}

/** 系统媒体控制里的这首（Suno 自己设的标题、作者、封面）：只在标题和播放条对得上时拿来补缺 */
function mediaSessionInfo(): { title: string; artist: string; art?: string } | undefined {
  try {
    const m = navigator.mediaSession?.metadata;
    if (!m) return undefined;
    const art = [...(m.artwork ?? [])].map((a) => a.src).find((src) => sunoCoverUrl(src));
    return { title: (m.title ?? '').trim(), artist: (m.artist ?? '').trim(), ...(art ? { art } : {}) };
  } catch {
    return undefined;
  }
}

function nowPlaying(): SunoNowPlaying | undefined {
  const links = titleLinks();
  const first = links[0];
  const id = first ? sunoIdFromUrl(first.href) : undefined;
  if (!id) return undefined;
  const mine = links.filter((a) => sunoIdFromUrl(a.href) === id);
  const label = mine.map((a) => a.getAttribute('aria-label') ?? '').find((l) => l.startsWith('Playbar: Title for '));
  const ms = mediaSessionInfo();
  const title = mine.map(text).find(Boolean) || label?.slice('Playbar: Title for '.length).trim() || ms?.title || '';
  const sameSong = !!ms && !!title && ms.title === title;
  const song: SunoNowPlaying = { id, title, playing: false };
  const author = authorLink();
  const handle = author ? sunoHandleFromUrl(author.href) : undefined;
  const name = text(author) || (sameSong ? ms.artist : '');
  if (name) song.author = name;
  if (handle) song.handle = handle;
  const img = mine.map((a) => a.querySelector('img')).find((i) => i && sunoCoverUrl(i.currentSrc || i.src));
  const cover = sunoCoverUrl(img ? img.currentSrc || img.src : undefined) ?? (sameSong ? sunoCoverUrl(ms.art) : undefined);
  if (cover) song.cover = cover;
  const a = player();
  if (a) {
    song.playing = !a.paused && !a.ended;
    const d = sanitizeSunoDuration(a.duration);
    if (d !== undefined && durationOwner === id) song.duration = d;
  }
  return song;
}

function status(): SunoTabState {
  if (!enabled) return { enabled: false };
  const songPage = sunoIdFromUrl(location.href);
  const page = songPage ? { songPage } : {};
  const current = nowPlaying();
  if (current) return { enabled: true, current, ...page };
  const a = player();
  if (a && !a.paused) return { enabled: true, problem: '播放器在放歌，但认不出播放条上是哪一首（Suno 可能改版了）', ...page };
  return { enabled: true, ...page };
}

// ── 下载歌词：歌曲页主区的歌名和歌词（DECISIONS §113） ──

/** 不在右边的歌曲详情栏里（那里可能是另一首歌） */
const inMain = (el: Element): boolean => !el.closest('aside');

/** 歌词栏的标题（中文界面下 Suno 的这几个字仍是英文，2026-12-18 实测；中文写法备着） */
const LYRICS_HEADING = /^(lyrics|歌词|歌詞)$/i;

/** 读出来时自己占一行的元素 */
const BLOCK = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'UL', 'OL', 'BLOCKQUOTE', 'PRE', 'HEADER', 'FOOTER']);

/**
 * 一块里的文字，保留原来的换行：歌词栏是一段 white-space: pre-wrap 的文字，详情栏里段落标记是单独的标题元素，换行都在文字里；
 * 另外 <br> 和块元素之间也算换行。按钮里的字（"… More"、"Less"、复制按钮）不要
 */
function linesOf(root: Element): string {
  let out = '';
  let pending = false;
  const put = (s: string): void => {
    if (!s) return;
    if (pending && out && !out.endsWith('\n') && !s.startsWith('\n')) out += '\n';
    pending = false;
    out += s;
  };
  const walk = (node: Node): void => {
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === Node.TEXT_NODE) put(c.nodeValue ?? '');
      else if (c instanceof Element) {
        if (/^(BUTTON|SCRIPT|STYLE|TEMPLATE|TEXTAREA|INPUT|SVG)$/i.test(c.tagName) || c.getAttribute('role') === 'button') continue;
        if (c.tagName === 'BR') {
          out += '\n';
          pending = false;
          continue;
        }
        const block = BLOCK.has(c.tagName);
        if (block) pending = true;
        walk(c);
        if (block) pending = true;
      }
    }
  };
  walk(root);
  return out;
}

/** 收起来了：Suno 在歌词末尾放了一个没展开的"… More"按钮（aria-expanded="false"） */
const COLLAPSED = 'button[aria-expanded="false"]';

/** 歌词栏末尾展开全文的那个按钮上的字（2026-12-18 实测是"... More"，三个英文句点；省略号写法、"Show more"、中文写法备着） */
const MORE_LABEL = /^(…|\.{3})?\s*(show\s+)?(more|更多|展开(全部|全文)?)$/i;

/**
 * 主区的歌词栏：标题是"Lyrics"的那一栏里，标题下面那一块（2026-12-18 实测：<section><div><h3>Lyrics</h3></div><p>歌词…<button>... More</button></p></section>）。
 * 折叠着时一并交出末尾那个"… More"按钮（只在它确实在歌词这一栏里、字也对得上时；"Styles"一栏自己的"More"不算）
 */
function mainLyrics(): { text: string; collapsed: boolean; more?: HTMLElement } | 'unrecognized' | undefined {
  const heading = [...document.querySelectorAll('h1, h2, h3, h4')].find((h) => inMain(h) && LYRICS_HEADING.test(text(h)));
  if (!heading) return undefined;
  const section = heading.closest('section') ?? heading.parentElement?.parentElement;
  let wrap: Element | null = heading;
  while (wrap && wrap.parentElement !== section) wrap = wrap.parentElement;
  const body = wrap?.nextElementSibling;
  if (!body || body.matches('button')) return 'unrecognized';
  const next = body.nextElementSibling;
  const button = body.querySelector<HTMLElement>(COLLAPSED) ?? (next?.matches(COLLAPSED) ? (next as HTMLElement) : null);
  if (!button) return { text: linesOf(body), collapsed: false };
  return { text: linesOf(body), collapsed: true, ...(MORE_LABEL.test(text(button)) ? { more: button } : {}) };
}

/**
 * 右边的歌曲详情栏（<aside aria-label="Song details">，播放条右边的 ⓘ 打开）里这一首的歌词——那里是全文、不折叠。
 * 只在详情栏显示的正是这一首时用：栏里的歌曲链接全都指向这个 ID（显示另一首歌时一个字都不取）
 */
function detailsLyrics(id: string): string | undefined {
  for (const aside of document.querySelectorAll('aside')) {
    const ids = new Set([...aside.querySelectorAll<HTMLAnchorElement>('a[href]')].map((a) => sunoIdFromUrl(a.href)).filter((x) => x !== undefined));
    if (ids.size !== 1 || !ids.has(id)) continue;
    const body = aside.querySelector('button[aria-label^="Copy lyrics"]')?.previousElementSibling;
    if (!body || body.querySelector(COLLAPSED)) continue;
    const lyrics = linesOf(body);
    if (lyrics.trim()) return lyrics;
  }
  return undefined;
}

/** 主区顶上的歌名（<h1>）；没有时用播放条上的（播放条上是同一首时） */
function pageTitle(id: string): string {
  const h1 = text([...document.querySelectorAll('h1')].find(inMain));
  if (h1) return h1;
  const now = nowPlaying();
  return now?.id === id ? now.title : '';
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * 替用户点一下主区歌词末尾的"… More"（2026-12-18 用户同意的；全脚本只有这一处点击），等它展开：展开了 true，过了时限还没展开 false
 */
async function expandMainLyrics(more: HTMLElement): Promise<boolean> {
  more.click();
  for (let waited = 0; waited < SUNO.lyricsExpandTimeoutMs; waited += SUNO.lyricsExpandPollMs) {
    await sleep(SUNO.lyricsExpandPollMs);
    const main = mainLyrics();
    if (main && main !== 'unrecognized' && !main.collapsed) return true;
  }
  return false;
}

/**
 * 侧边栏点「下载歌词」：读一次；主区的歌词折叠着、详情栏里也没有这一首的全文时，先替用户点"… More"展开再读。
 * 站内换歌时网址、歌名、歌词一起换（2026-12-18 实测，一百多毫秒内换好）；为了不把换到一半的页面存下来，隔一会儿再读一遍，
 * 两遍一样才交出去，不一样就说"页面还在变"（不按页面标题核对：主人在页面上改了歌名后页面标题未必跟着变，会一直卡住）
 */
async function readLyrics(): Promise<SunoLyricsRaw> {
  let first = lyrics();
  if (first.problem === 'disabled' || first.problem === 'not-song-page') return first;
  let expanded = false;
  if (first.problem === 'collapsed') {
    const main = mainLyrics();
    const more = main && main !== 'unrecognized' ? main.more : undefined;
    // 认不出"… More"按钮：不点，照实说
    if (!more) return first;
    if (!(await expandMainLyrics(more))) return { ...first, problem: 'expand-failed' };
    expanded = true;
    first = lyrics();
  }
  const json = JSON.stringify(first);
  await sleep(SUNO.lyricsSettleMs);
  const again = lyrics();
  if (JSON.stringify(again) !== json) return { ...(again.id ? { id: again.id } : {}), problem: 'loading' };
  return expanded && again.source === 'page' ? { ...again, expanded: true } : again;
}

/** 读一次（不点任何东西）；读不全就照实说为什么（侧边栏还会逐项校验） */
function lyrics(): SunoLyricsRaw {
  if (!enabled) return { problem: 'disabled' };
  const id = sunoIdFromUrl(location.href);
  if (!id) return { problem: 'not-song-page' };
  const title = pageTitle(id);
  const main = mainLyrics();
  if (main && main !== 'unrecognized' && !main.collapsed) return { id, title, text: main.text, source: 'page' };
  const details = detailsLyrics(id);
  if (details) return { id, title, text: details, source: 'details' };
  if (main === 'unrecognized') return { id, title, problem: 'unrecognized' };
  if (main) return { id, title, text: main.text, problem: 'collapsed' };
  return { id, title, problem: 'no-lyrics' };
}

// ── 下载 Style：歌曲页主区的歌名和 Styles 栏（DECISIONS §160）。和上面的歌词各走各的，不共用认栏、点击的代码 ──

/** Styles 栏的标题（中文界面下 Suno 的这几个字仍是英文；中文写法备着） */
const STYLES_HEADING = /^(styles?|风格|曲风)$/i;

const HEADINGS = 'h1, h2, h3, h4';

/** 截断着、旁边却没有展开按钮时，正文末尾留着的省略号 */
const ELLIPSIS_END = /(…|\.{3})\s*$/;

/**
 * 主区的 Styles 栏。从标题往上一层层找，直到标题后面有一块有字的内容，那就是正文；往上走到装着别的栏标题（"Lyrics"、"Comments"……）
 * 的那一层就停下，认不出——所以既不会把别的栏当成 Styles，也不会碰到歌词的"… More"。
 * 收起来了 = 这一栏里有没展开的按钮，或有写着"More"的按钮，或正文以省略号结尾、又没有"Less"。能替用户点的只有一种：
 * 这一栏里唯一的、字对得上"… More"、标着没展开（aria-expanded="false"）的那个按钮
 */
function mainStyles(): { text: string; collapsed: boolean; more?: HTMLElement } | 'unrecognized' | undefined {
  const heading = [...document.querySelectorAll(HEADINGS)].find((h) => inMain(h) && STYLES_HEADING.test(text(h)));
  if (!heading) return undefined;
  for (let el: Element = heading; el.parentElement; el = el.parentElement) {
    const column = el.parentElement;
    if ([...column.querySelectorAll(HEADINGS)].some((h) => h !== heading)) return 'unrecognized';
    let body = el.nextElementSibling;
    while (body && !(body.matches('button, [role="button"]') ? '' : linesOf(body)).trim()) body = body.nextElementSibling;
    if (!body) continue;
    const raw = linesOf(body);
    const buttons = [...column.querySelectorAll<HTMLElement>('button, [role="button"]')];
    const folded = buttons.filter((b) => b.getAttribute('aria-expanded') === 'false' || MORE_LABEL.test(text(b)));
    const unfolded = buttons.some((b) => b.getAttribute('aria-expanded') === 'true');
    if (!folded.length) return { text: raw, collapsed: !unfolded && ELLIPSIS_END.test(raw) };
    const more = folded.length === 1 ? folded[0] : undefined;
    const sure = more && more.getAttribute('aria-expanded') === 'false' && MORE_LABEL.test(text(more)) && !more.hasAttribute('aria-haspopup');
    return { text: raw, collapsed: true, ...(sure ? { more } : {}) };
  }
  return 'unrecognized';
}

/**
 * 替用户点一下主区 Styles 末尾的"… More"（用户要求的；和歌词那一处各点各的），等它展开：展开了 'expanded'；过了时限还没展开
 * 'stuck'；等的时候换了歌 'changed'
 */
async function expandMainStyles(more: HTMLElement, id: string): Promise<'expanded' | 'stuck' | 'changed'> {
  more.click();
  for (let waited = 0; waited < SUNO.styleExpandTimeoutMs; waited += SUNO.styleExpandPollMs) {
    await sleep(SUNO.styleExpandPollMs);
    if (sunoIdFromUrl(location.href) !== id) return 'changed';
    const main = mainStyles();
    if (main && main !== 'unrecognized' && !main.collapsed) return 'expanded';
  }
  return 'stuck';
}

/** 页面还在变：连同现在这一页是哪首一起交出去（读到一半换了歌时，侧边栏换到新的那首后还能把这句话说完） */
function moved(): SunoStyleRaw {
  const id = sunoIdFromUrl(location.href);
  return { ...(id ? { id } : {}), problem: 'loading' };
}

/** 侧边栏点「下载 Style」：读一次；截断着时先展开再读。隔一会儿再读一遍，还是同一首、两遍一样才交出去 */
async function readStyle(): Promise<SunoStyleRaw> {
  let first = style();
  const id = first.id;
  if (!id) return first;
  let expanded = false;
  if (first.problem === 'collapsed') {
    const main = mainStyles();
    const more = main && main !== 'unrecognized' ? main.more : undefined;
    // 认不出 Styles 的"… More"按钮：不点，照实说
    if (!more) return first;
    const outcome = await expandMainStyles(more, id);
    if (outcome === 'changed') return moved();
    if (outcome === 'stuck') return { ...first, problem: 'expand-failed' };
    expanded = true;
    first = style();
  }
  const json = JSON.stringify(first);
  await sleep(SUNO.styleSettleMs);
  const again = style();
  if (again.id !== id || JSON.stringify(again) !== json) return moved();
  return expanded ? { ...again, expanded: true } : again;
}

/** 读一次（不点任何东西）；读不全就照实说为什么，截断的半截不交出去 */
function style(): SunoStyleRaw {
  if (!enabled) return { problem: 'disabled' };
  const id = sunoIdFromUrl(location.href);
  if (!id) return { problem: 'not-song-page' };
  const title = pageTitle(id);
  const main = mainStyles();
  if (!main) return { id, title, problem: 'no-styles' };
  if (main === 'unrecognized') return { id, title, problem: 'unrecognized' };
  if (main.collapsed) return { id, title, problem: 'collapsed' };
  return { id, title, text: main.text };
}

/** 状态变了就告诉侧边栏（侧边栏没开着时没人收，不要紧） */
function check(): void {
  if (!alive()) return teardown();
  const s = status();
  const json = JSON.stringify(s);
  if (json === lastJson) return;
  lastJson = json;
  try {
    void chrome.runtime.sendMessage({ type: SUNO_MSG.state, state: s }).catch(() => undefined);
  } catch {
    teardown();
  }
}

/** 播放器载入了新的音频（换歌）、在放 / 停了：等播放条也换好再看 */
let soon: ReturnType<typeof setTimeout> | undefined;
function onMedia(e: Event): void {
  const a = e.target;
  if (!(a instanceof HTMLAudioElement) || a !== player()) return;
  if (e.type === 'loadedmetadata' || e.type === 'durationchange') {
    const id = titleLinks()[0];
    durationOwner = id ? sunoIdFromUrl(id.href) : undefined;
  } else if (e.type === 'emptied') durationOwner = undefined;
  if (soon) clearTimeout(soon);
  soon = setTimeout(() => {
    soon = undefined;
    check();
  }, 60);
}

const MEDIA_EVENTS = ['loadedmetadata', 'durationchange', 'emptied', 'play', 'pause', 'ended'] as const;

/** 标签页在前台时隔一会儿看一眼（播放条上的歌换了、标题改了都看得到）；在后台时侧边栏看的不是它，不看 */
const poll = setInterval(() => {
  if (document.visibilityState === 'visible') check();
}, SUNO.pollMs);

function teardown(): void {
  if (dead) return;
  dead = true;
  clearInterval(poll);
  for (const t of MEDIA_EVENTS) document.removeEventListener(t, onMedia, true);
}

function applySettings(raw: unknown): void {
  const x = (raw as { suno?: { enabled?: unknown } } | undefined)?.suno;
  enabled = typeof x?.enabled === 'boolean' ? x.enabled : DEFAULT_SETTINGS.suno.enabled;
  check();
}

// 媒体事件不冒泡：在捕获阶段听整页（Suno 的 <audio> 不在页面某个固定位置）
for (const t of MEDIA_EVENTS) document.addEventListener(t, onMedia, true);

chrome.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse: (s: SunoTabState | SunoLyricsRaw | SunoStyleRaw) => void) => {
  const type = (msg as { type?: string } | undefined)?.type;
  if (type === SUNO_MSG.getState) sendResponse(status());
  else if (type === SUNO_MSG.getLyrics) {
    void readLyrics().then(sendResponse, () => sendResponse({ problem: 'unrecognized' }));
    return true;
  } else if (type === SUNO_MSG.getStyle) {
    void readStyle().then(sendResponse, () => sendResponse({ problem: 'unrecognized' }));
    return true;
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

// 脚本注入时播放器可能已经载入了这一首（页面打开一会儿后才注入）：时长就是它的
{
  const a = player();
  const id = titleLinks()[0];
  if (a && sanitizeSunoDuration(a.duration) !== undefined && id) durationOwner = sunoIdFromUrl(id.href);
}
check();
