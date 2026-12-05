// Suno 网页版（suno.com）的页面脚本（2026-12-05 新增，见 DECISIONS §98）：只回答侧边栏「Suno」页"现在播放条上是哪首"。
// 读的只有页面底部播放条：标题链接（/song/<歌曲 ID>，同名的几个版本靠它分开）、作者链接（/@<用户名>）、封面图的地址，
// 以及 Suno 播放器 <audio id="active-audio-play"> 的时长和在不在放（2026-12-05 实测的结构）。
// 红线：不发任何网络请求、不往页面写任何东西（一个元素都不加）、不点击或模拟点击 Suno 的任何按钮（不会替你点赞、收藏、下载）、
// 不碰播放器（不播放、不暂停、不跳转）、不碰 Cookie / 本地存储 / 登录状态、不读页面数据和列表里别的歌（构建时检查）。
// 收藏由侧边栏写进本机存储；这里只交出读到的东西（侧边栏还会逐项校验）。

import { DEFAULT_SETTINGS, SUNO } from '../config/defaults';
import { SUNO_MSG, sanitizeSunoDuration, sunoCoverUrl, sunoHandleFromUrl, sunoIdFromUrl, type SunoNowPlaying, type SunoTabState } from '../core/suno';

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
  const current = nowPlaying();
  if (current) return { enabled: true, current };
  const a = player();
  if (a && !a.paused) return { enabled: true, problem: '播放器在放歌，但认不出播放条上是哪一首（Suno 可能改版了）' };
  return { enabled: true };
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

chrome.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse: (s: SunoTabState) => void) => {
  if ((msg as { type?: string } | undefined)?.type !== SUNO_MSG.getState) return false;
  sendResponse(status());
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
