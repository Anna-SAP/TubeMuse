// QQ 音乐网页版（y.qq.com）的页面脚本（2026-12-17 新增，见 DECISIONS §111）：只回答侧边栏「QQ」页"这一页是不是单曲页、是哪首"。
// 读的只有：网址（单曲页 /n/ryqq_v2/songDetail/<歌曲 ID>）、页面头上的 <link rel="canonical">（认页面是不是服务器按这一首出的），
// 以及单曲页顶上那一块（.mod_data）里的歌名、歌手、专辑名（2026-12-17 实测的结构）。
// 红线：不发任何网络请求、不往页面写任何东西（一个元素都不加）、不点击或模拟点击 QQ 音乐的任何按钮（不会替你播放、收藏、下载、评论）、
// 不碰播放器、不碰 Cookie / 本地存储 / 登录状态、不读页面数据（__INITIAL_DATA__）、歌词、评论和别的歌（构建时检查）。
// 收藏由侧边栏写进本机存储；这里只交出读到的东西（侧边栏还会逐项校验）。

import { DEFAULT_SETTINGS, QQ_MUSIC } from '../config/defaults';
import { QQ_MUSIC_MSG, QqSongWatch, qqMusicIdFromUrl, type QqMusicTabState, type QqSongInfo } from '../core/qqmusic';

let enabled: boolean = DEFAULT_SETTINGS.qqMusic.enabled;
let dead = false;
let lastJson = '';
let current: QqMusicTabState['current'];
const watch = new QqSongWatch();

function alive(): boolean {
  try {
    return !!chrome.runtime?.id;
  } catch {
    return false;
  }
}

const text = (el: Element | null | undefined): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

/** 单曲页顶上那一块：歌名（h1.data__name_txt）、歌手（.data__singer 里的链接，合唱的几位各一个）、专辑（.data__info 里指向专辑页的链接） */
function readInfo(): QqSongInfo | undefined {
  const root = document.querySelector('.mod_data');
  if (!root) return undefined;
  const h1 = root.querySelector('.data__name_txt');
  const title = text(h1) || (h1?.getAttribute('title') ?? '').trim();
  if (!title) return undefined;
  const singers = [...root.querySelectorAll('.data__singer a')].map((a) => text(a) || (a.getAttribute('title') ?? '').trim()).filter(Boolean);
  const album = text(root.querySelector('.data__info a[href*="/albumDetail/"]'));
  return { title, singers, ...(album ? { album } : {}) };
}

/** 页面头上的 canonical 指向的歌曲 ID（服务器出的单曲页上就是这一首；站内跳转后它不跟着换） */
function canonicalId(): string | undefined {
  const link = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  return link ? qqMusicIdFromUrl(link.href) : undefined;
}

/** 看一眼：网址里是哪首、页面上显示的信息算不算它的（规则见 core/qqmusic.ts 的 QqSongWatch） */
function look(): void {
  current = watch.observe(qqMusicIdFromUrl(location.href), readInfo(), canonicalId());
}

function status(): QqMusicTabState {
  if (!enabled) return { enabled: false };
  return current ? { enabled: true, current } : { enabled: true };
}

/** 状态变了就告诉侧边栏（侧边栏没开着时没人收，不要紧） */
function report(): void {
  if (!alive()) return teardown();
  const s = status();
  const json = JSON.stringify(s);
  if (json === lastJson) return;
  lastJson = json;
  try {
    void chrome.runtime.sendMessage({ type: QQ_MUSIC_MSG.state, state: s }).catch(() => undefined);
  } catch {
    teardown();
  }
}

function check(): void {
  if (dead) return;
  look();
  report();
}

// 页面每变一次就看一眼（只读）：站内换歌时网址先换、信息后到，每一步都要看到，才分得清页面上的信息是上一首的还是这一首的
const observer = new MutationObserver(check);
observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });

/** 网址换了、页面上却没变化时（站内跳转刚开始）也看得到：标签页在前台时隔一会儿看一眼；前进 / 后退时马上看 */
const poll = setInterval(() => {
  if (document.visibilityState === 'visible') check();
}, QQ_MUSIC.pollMs);
window.addEventListener('popstate', check);

function teardown(): void {
  if (dead) return;
  dead = true;
  observer.disconnect();
  clearInterval(poll);
  window.removeEventListener('popstate', check);
}

function applySettings(raw: unknown): void {
  const x = (raw as { qqMusic?: { enabled?: unknown } } | undefined)?.qqMusic;
  enabled = typeof x?.enabled === 'boolean' ? x.enabled : DEFAULT_SETTINGS.qqMusic.enabled;
  check();
}

chrome.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse: (s: QqMusicTabState) => void) => {
  if ((msg as { type?: string } | undefined)?.type !== QQ_MUSIC_MSG.getState) return false;
  look();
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

check();
