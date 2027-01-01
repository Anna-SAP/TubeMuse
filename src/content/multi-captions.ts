// 多语字幕（用户 2026-11-02 批准的红线变更，见 DECISIONS §37）：在播放器里同时叠加几种 YouTube 字幕（CC），一种语言一行。
// 1. 字幕轨列表与原生字幕开关来自页面内助手（multi-captions-bridge.ts，跑在页面环境里），经 window.postMessage 通话。
// 2. 字幕文字：复用播放器自己的字幕请求（带 YouTube 的 pot 令牌；地址经 PerformanceObserver 看到），只换语言参数，
//    向同源的 /api/timedtext 取——与你在字幕菜单里换语言时播放器发的请求相同。只存在这个标签页的内存里，换视频即丢。
//    播放器还没取过字幕时，请助手让播放器选一条轨，它就会自己发出这个请求。
//    YouTube 的字幕接口出错（5xx、限流）、太久不回或连不上时隔一会儿重试（最多 3 次），等待期间在状态里说明在等什么（DECISIONS §42）。
// 3. 显示期间关掉 YouTube 原生字幕（避免两层），关闭多语字幕时恢复；你自己按 C 打开原生字幕时，多语字幕先让开。
// 4. 在播放器里叠加一层只读字幕（Shadow DOM，只用 textContent 写字），不改动 YouTube 自己的元素；
//    TubeMuse 自动字幕层也在时，叠在它上面。
// 5. 「问 muse」（用户 2026-11-11 要求，见 DECISIONS §60、§63）：你在侧边栏点「问 muse」时，把这个视频的字幕里、那一刻前后 30 秒的
//    几句交给侧边栏（拼进你自己粘贴到 Muse 的那段文字）。已经读到的直接用；还没读到时为这一次提问取一种语言
//    （按你排的语言顺序，这个视频自带的第一种；不用自动翻译）——取法和第 2 点完全一样，原生字幕关着时同样要请播放器
//    短暂打开一次字幕，拿到请求后立刻关回去。不显示字幕层；侧边栏里可以关掉这个自动取。
// 6. YouTube Shorts（2026-11-11 起，用户要求，见 DECISIONS §67）：一样的做法，播放器换成 Shorts 的 #shorts-player
//    （页面上藏着的播放页播放器 #movie_player 不碰）；字号按竖屏的短边算，字幕层放在 Shorts 叠在画面底部的标题、频道名上面。
// 7. 保存完整双语视频带上原声字幕（用户 2026-11-16 要求，见 DECISIONS §84）：你在侧边栏「配音」页勾了"带上原声字幕"、
//    选好原视频文件开始合成时，把这个视频原声语言的那一种字幕整条交给侧边栏，由它写进你导出的视频文件。
//    取法和第 5 点一样（必要时请播放器短暂打开一次字幕再关回去）；这里仍然只放在内存里，不保存。
// 8. 英文视频学习包（用户 2026-12-31 要求，见 DECISIONS §164）：侧边栏「学习包」开着时，把这个视频的标题、时长、有哪些字幕、
//    放到第几秒告诉它；你点了「生成学习包」，才把英文那一种字幕整条交给它（取法和第 7 点一样，也只放在内存里）；
//    你点了包里的章节、句子或词汇，把播放位置挪过去。
// 本脚本唯一的网络请求是第 2 点（构建时检查只有一处 fetch；地址先经 trackUrl 校验：同源、/api/timedtext、当前视频）。

import { DEFAULT_SETTINGS, DUB, MULTI_CC, MUSE, STUDY } from '../config/defaults';
import { MUSE_MSG, cuesAround, type MuseCaptionReply } from '../core/muse';
import {
  AutoCaptionWindow,
  BRIDGE_TAG,
  MULTICC_LINE_COLORS,
  MULTICC_MSG,
  ORIGINAL,
  ccFetchRetry,
  ccOptions,
  ccWaitStatus,
  fitLine,
  joinCueLines,
  langMatchKey,
  bestTrack,
  originalLangOf,
  parseJson3,
  primeTrack,
  resolveSources,
  sameCcLangs,
  sanitizeCcLangs,
  sanitizeTrackList,
  playerRootId,
  textAt,
  timedtextVideoId,
  trackKey,
  trackUrl,
  type BridgeOp,
  type CcCue,
  type CcFetchFailure,
  type CcLoad,
  type CcResolution,
  type CcSource,
  type CcTrack,
  type CcTrackList,
  type MultiCcPhase,
  type MultiCcTabState,
} from '../core/multi-captions';
import { studyTrack, type StudyCaptionReply, type StudyPage } from '../core/study';
import { pickOriginalTrack, type ExportCaptionReply } from '../core/subtitle-track';
import { videoIdFromUrl } from '../core/watch';

type CcSettings = typeof DEFAULT_SETTINGS.multiCaptions;

const TICK_MS = 250;
const NOTICE_MS = 6_000;

let settings: CcSettings = { ...DEFAULT_SETTINGS.multiCaptions };
let settingsLoaded = false;
let videoId: string | null = null;
/**
 * 你对每个视频的手动开关与语言选择（语言和顺序；只在这个标签页里记住，刷新即回到默认）。
 * override 里只放和默认不同的列表：调回和默认一样就等于没有单独选过，之后改默认也跟着走。
 */
const manual = new Map<string, 'on' | 'off'>();
const override = new Map<string, string[]>();

// ── 当前视频 ──
let list: CcTrackList | undefined;
let listAt = 0;
let listBusy = false;
/** 每次我们改动原生字幕就加一：改动之前发出的"读状态"请求作废（那时的原生字幕状态已经过时） */
let nativeEpoch = 0;
/** list 是在第几次改动之后读到的：与 nativeEpoch 相等时，list.native 才反映我们最近一次改动后的样子 */
let listEpoch = -1;
let videoLang: { lang?: string; note?: string } | undefined;
let videoLangAsked = false;
/** 播放器自己的字幕请求地址（带 pot 令牌），只认当前视频的 */
let template: string | undefined;
/** 取回空字幕的令牌（失效了）：再看到带它的地址也不用 */
const staleTokens = new Set<string>();
/** 至少成功取到过一次字幕的令牌：用它取回空字幕说明是那条轨本身是空的 */
const goodTokens = new Set<string>();
const primed = new Set<string>();
let primeAttempts = 0;
let nextPrimeAt = 0;
/** 正在等播放器（被我们要求选了一条轨后）发出字幕请求：这期间原生字幕是我们打开的 */
let primeOwnedSince = 0;
const loaded = new Map<string, CcLoad>();
let fetching = 0;
/** 在途的字幕请求：换视频时取消（YouTube 的字幕接口慢起来一次要等几十秒，不能让上一个视频的请求占着名额） */
const inflight = new Set<AbortController>();

// ── 开关 ──
let active = false;
/** 这次开启后是否已经处理过原生字幕（关掉你原来开着的） */
let nativeChecked = false;
/** 我们关掉了你的原生字幕并记住了原来的选择：不再显示多语字幕时恢复 */
let nativeHidden = false;
/** 你在多语字幕显示期间自己打开了原生字幕：多语字幕先让开 */
let yielded = false;
let fatal: { message: string; hint?: string } | undefined;
let notice: { text: string; until: number } | undefined;
let lastState = '';
/** 正片刚开始的那一下，播放器会按你保存的偏好自动打开原生字幕：这期间的打开不算你按了 C */
const autoWindow = new AutoCaptionWindow(Date.now());

function alive(): boolean {
  try {
    return !!chrome.runtime?.id;
  } catch {
    return false;
  }
}

/** 正在看的视频所在的播放器：播放页是 #movie_player，Shorts 是 #shorts-player（页面上藏着的 #movie_player 不算） */
function playerEl(): HTMLElement | null {
  return document.getElementById(playerRootId(location.pathname));
}

function videoEl(): HTMLVideoElement | null {
  return playerEl()?.querySelector('video') ?? null;
}

function adShowing(): boolean {
  const p = playerEl();
  return !!p && (p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting'));
}

const tokenOf = (url: string | undefined): string => (url ? (new URL(url).searchParams.get('pot') ?? '') : '');

// ── 页面内助手 ──

let reqId = 0;
const waiting = new Map<number, (r: { ok: boolean; data?: unknown } | undefined) => void>();

function call(op: BridgeOp, args?: unknown): Promise<{ ok: boolean; data?: unknown } | undefined> {
  const id = ++reqId;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    setTimeout(() => {
      if (waiting.delete(id)) resolve(undefined); // 助手还没加载或页面没有播放器
    }, MULTI_CC.bridgeTimeoutMs);
    window.postMessage({ tag: BRIDGE_TAG, dir: 'req', id, op, ...(args === undefined ? {} : { args }) }, location.origin);
  });
}

window.addEventListener('message', (e) => {
  if (e.source !== window) return;
  const m = e.data as { tag?: unknown; dir?: unknown; id?: unknown; ok?: unknown; data?: unknown } | null;
  if (!m || m.tag !== BRIDGE_TAG || m.dir !== 'res' || typeof m.id !== 'number') return;
  const resolve = waiting.get(m.id);
  if (!resolve) return;
  waiting.delete(m.id);
  resolve({ ok: m.ok === true, data: m.data });
});

/** 改动原生字幕（关、恢复、让播放器选轨）：之后立刻重读一次状态 */
async function nativeOp(op: BridgeOp, args?: unknown): Promise<{ ok: boolean; data?: unknown } | undefined> {
  nativeEpoch++;
  const r = await call(op, args);
  nativeEpoch++;
  listAt = 0;
  return r;
}

async function refreshList(): Promise<void> {
  if (listBusy) return;
  listBusy = true;
  listAt = Date.now();
  const epoch = nativeEpoch;
  const vid = videoId;
  try {
    const r = await call('state');
    if (epoch !== nativeEpoch || vid !== videoId) {
      listAt = 0;
      return;
    }
    const l = r?.ok ? sanitizeTrackList(r.data) : undefined;
    // 站内跳转时播放器可能还是上一个视频：等它换过来
    if (l && l.videoId === videoId) {
      list = l;
      listEpoch = epoch;
    }
  } finally {
    listBusy = false;
  }
}

// ── 播放器自己的字幕请求 ──

function noteUrl(url: string): void {
  if (!videoId || timedtextVideoId(url, location.origin) !== videoId) return;
  if (staleTokens.has(tokenOf(url))) return;
  template = url;
}

function scanResources(): void {
  try {
    for (const e of performance.getEntriesByType('resource')) noteUrl(e.name);
  } catch {
    // 忽略
  }
}

let observer: PerformanceObserver | undefined;
try {
  observer = new PerformanceObserver((l) => {
    for (const e of l.getEntries()) noteUrl(e.name);
  });
  observer.observe({ type: 'resource', buffered: true });
} catch {
  observer = undefined;
}

// ── 选轨与读取 ──

function effectiveLangs(): string[] {
  return (videoId ? override.get(videoId) : undefined) ?? settings.langs;
}

function resolution(): CcResolution | undefined {
  if (!list || list.videoId !== videoId) return undefined;
  return resolveSources(list, effectiveLangs(), { autoTranslate: settings.autoTranslate, ...(videoLang?.lang ? { videoLang: videoLang.lang } : {}) });
}

/** 偏好里有"原声语言"、而字幕轨里看不出来（没有自动生成的字幕，或者有好几种、又没标原声音轨）：问后台（官方 videos.list，与自动字幕共用缓存） */
function askVideoLang(): void {
  if (videoLangAsked || !videoId) return;
  videoLangAsked = true;
  const vid = videoId;
  const done = (r: unknown) => {
    if (vid !== videoId) return;
    const x = r as { lang?: unknown; note?: unknown } | undefined;
    videoLang = { ...(typeof x?.lang === 'string' ? { lang: x.lang } : {}), ...(typeof x?.note === 'string' ? { note: x.note } : {}) };
  };
  try {
    chrome.runtime.sendMessage({ type: MULTICC_MSG.videoLang, videoId: vid }).then(done, () => done(undefined));
  } catch {
    done(undefined);
  }
}

/** attempt：第几次请求这种语言（YouTube 服务器出错、超时、连不上时会隔一会儿重试，见 ccFetchRetry） */
async function load(s: CcSource, attempt: number): Promise<void> {
  const vid = videoId;
  const tpl = template;
  const url = vid && tpl ? trackUrl(tpl, location.origin, vid, s) : undefined;
  if (!url || !tpl) return;
  const token = tokenOf(tpl);
  loaded.set(s.key, { state: 'loading', since: Date.now(), attempt });
  fetching++;
  const ctl = new AbortController();
  inflight.add(ctl);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctl.abort();
  }, MULTI_CC.fetchTimeoutMs);
  let result: CcLoad | undefined;
  let failure: CcFetchFailure | undefined;
  try {
    const res = await fetch(url, { credentials: 'same-origin', signal: ctl.signal });
    const body = res.ok ? await res.text() : '';
    if (!res.ok) failure = { http: res.status };
    else if (body.length > MULTI_CC.maxResponseBytes) result = { state: 'error', message: '字幕文件太大，没有读取' };
    else if (!body.trim()) {
      if (goodTokens.has(token)) result = { state: 'error', message: 'YouTube 返回了空字幕' };
      else {
        // 这个令牌一句都没取到过：多半失效了，换一个（让播放器再取一次）
        staleTokens.add(token);
        if (template === tpl) template = undefined;
      }
    } else {
      let json: unknown;
      try {
        json = JSON.parse(body);
      } catch {
        json = undefined;
      }
      const cues = json === undefined ? [] : parseJson3(json, { asr: s.track.kind === 'asr' });
      if (json === undefined) result = { state: 'error', message: '字幕文件的格式看不懂' };
      else {
        goodTokens.add(token);
        result = cues.length ? { state: 'ok', cues } : { state: 'error', message: '这条字幕是空的' };
      }
    }
  } catch {
    // 换视频时我们取消的请求：不算失败（下面 vid !== videoId 直接丢掉）
    failure = timedOut ? { timeout: true } : { network: true };
  } finally {
    clearTimeout(timer);
    inflight.delete(ctl);
    fetching--;
  }
  if (vid !== videoId) return;
  if (failure) {
    const r = ccFetchRetry(failure, attempt);
    result =
      r.retryInMs !== undefined
        ? { state: 'retry', message: r.message, at: Date.now() + r.retryInMs, attempt: attempt + 1 }
        : { state: 'error', message: r.message, ...(r.hint ? { hint: r.hint } : {}) };
  }
  if (result) loaded.set(s.key, result);
  else loaded.delete(s.key);
  tick();
}

/** 已经停下的语言（出错、重试用完）重新取：你关掉再打开多语字幕时 */
function retryFailed(): void {
  for (const [k, v] of loaded) if (v.state === 'error' || v.state === 'retry') loaded.delete(k);
}

// ── 开启后的每一步 ──

/** 让播放器取字幕没有结果（等不到它的请求）：把我们打开的原生字幕关掉，过一会儿换一条轨再试 */
function primeFailed(): void {
  primeOwnedSince = 0;
  void nativeOp('hide-native', { save: false });
  nextPrimeAt = Date.now() + MULTI_CC.primeRetryMs;
}

/** 试了几次（或每条轨都试过）仍拿不到能用的字幕请求：停下并说明，不无限重试 */
function giveUp(): void {
  fatal = { message: 'YouTube 播放器没有给出字幕（它的字幕令牌可能已失效）', hint: '刷新这个页面后再试；仍不行时用 YouTube 自己的字幕菜单' };
}

function step(res: CcResolution): void {
  // 刚改动过原生字幕：等读到改动后的状态再判断（否则会把我们自己的改动当成你按了 C）
  if (!list || adShowing() || fatal || listEpoch !== nativeEpoch) return;
  // 1. 你原来开着原生字幕：关掉并记住，不再显示多语字幕时恢复
  if (!nativeChecked) {
    nativeChecked = true;
    if (list.native) {
      const save = !nativeHidden;
      nativeHidden = true;
      void nativeOp('hide-native', { save });
    }
    return;
  }
  const ours = primeOwnedSince > 0;
  if (list.native && !ours && !yielded) {
    // 正片刚开始：这是播放器按你保存的偏好自动打开的（不是你按了 C）——照常关掉并记住，关闭多语字幕时恢复
    if (autoWindow.absorb(Date.now())) {
      const save = !nativeHidden;
      nativeHidden = true;
      void nativeOp('hide-native', { save });
      return;
    }
  }
  // 你自己又打开了原生字幕：先让开，不和你抢；也不再替你恢复
  if (list.native && !ours) {
    if (!yielded) {
      yielded = true;
      notice = { text: '你打开了 YouTube 原生字幕，多语字幕先让开（按 C 关掉原生字幕即恢复）', until: Date.now() + NOTICE_MS };
      if (nativeHidden) {
        nativeHidden = false;
        void call('forget-native');
      }
    }
    return;
  }
  if (yielded) yielded = false;
  // 没有字幕轨、或你选的语言这个视频都给不出：没什么可取的（状态里已说明）
  if (!list.tracks.length || !res.sources.length) return;
  // 2. 还没有带令牌的字幕请求：让播放器自己取一次
  if (!template) {
    if (ours) {
      if (Date.now() - primeOwnedSince > MULTI_CC.primeTimeoutMs) primeFailed();
      return;
    }
    if (primeAttempts >= MULTI_CC.primeMaxAttempts) return giveUp();
    // 正片刚开始：播放器可能马上按你的偏好自动打开字幕（顺带发出带令牌的请求）。先等这一下，
    // 免得我们让它选的轨盖掉你的偏好、又把它随后的自动打开当成你按了 C
    if (autoWindow.isOpen(Date.now())) return;
    if (Date.now() < nextPrimeAt) return;
    const track = primeTrack(list, res.sources, primed);
    if (!track) return giveUp();
    primed.add(trackKey(track));
    primeAttempts++;
    primeOwnedSince = Date.now();
    void nativeOp('prime', { lang: track.lang, kind: track.kind });
    return;
  }
  // 3. 拿到了：把我们为此打开的原生字幕关掉
  if (ours) {
    primeOwnedSince = 0;
    void nativeOp('hide-native', { save: false });
  }
  // 4. 取每种语言（各取一次，存在内存里；YouTube 那边暂时出错的，到点重试）
  const now = Date.now();
  for (const s of res.sources) {
    if (fetching >= MULTI_CC.fetchConcurrency) break;
    const ld = loaded.get(s.key);
    if (!ld) void load(s, 1);
    else if (ld.state === 'retry' && now >= ld.at) void load(s, ld.attempt);
  }
}

// ── 字幕层 ──

const CSS = `
:host { all: initial; position: absolute; inset: 0; pointer-events: none; z-index: 39; }
.wrap { position: absolute; left: 0; right: 0; bottom: var(--bottom, 48px); display: flex; flex-direction: column; align-items: center; gap: 0.12em; padding: 0 ${((1 - MULTI_CC.lineMaxWidthRatio) * 50).toFixed(2)}%; transition: bottom 0.2s ease; font-size: var(--fs, 20px); }
.wrap[hidden], .line[hidden] { display: none; }
.line { max-width: 100%; box-sizing: border-box; text-align: center; white-space: nowrap; overflow: hidden; line-height: 1.25; padding: 0.05em 0.45em; border-radius: 0.2em; background: rgba(8, 8, 8, 0.72); color: #fff; font-family: "YouTube Noto", Roboto, "Noto Sans SC", "PingFang SC", "Microsoft YaHei", "Noto Sans JP", "Noto Sans KR", "Malgun Gothic", sans-serif; text-shadow: 0 0 2px rgba(0, 0, 0, 0.6); }
.line.multi { white-space: normal; overflow-wrap: anywhere; }
${MULTICC_LINE_COLORS.map((c, i) => `.l${i} { color: ${c}; }`).join('\n')}
.mt { display: inline-block; font-size: 0.6em; line-height: 1.3; vertical-align: 0.3em; margin-right: 0.45em; padding: 0 0.32em; border: 1px solid currentColor; border-radius: 0.25em; opacity: 0.75; }
.mt[hidden] { display: none; }
.status { position: absolute; top: 10px; right: 10px; max-width: min(60%, 420px); font: 12px/1.45 Roboto, "Noto Sans SC", "Microsoft YaHei", sans-serif; color: #fff; background: rgba(0, 0, 0, 0.66); padding: 4px 8px; border-radius: 4px; }
.status[hidden] { display: none; }
.status .hint { opacity: 0.8; }
`;

/** 第一行之后的语言略小一点 */
const SECONDARY_LINE_SIZE = 0.92;

interface Line {
  key: string;
  index: number;
  el: HTMLElement;
  mt: HTMLElement;
  tx: HTMLElement;
  text: string;
}

let overlay: { host: HTMLElement; wrap: HTMLElement; lines: Line[]; status: HTMLElement; statusMain: HTMLElement; statusHint: HTMLElement } | undefined;
let shown: CcSource[] = [];
/** 当前字号（第一行）与一行最多能占的宽度；变了（全屏、剧场模式、改字号）就重新排每一行 */
let geom: { fs: number; avail: number } | undefined;

function ensureOverlay(player: HTMLElement): NonNullable<typeof overlay> {
  if (overlay && overlay.host.parentElement === player) return overlay;
  overlay?.host.remove();
  const host = document.createElement('div');
  host.setAttribute('data-tubemuse', 'multicc');
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = CSS;
  const wrap = document.createElement('div');
  wrap.className = 'wrap';
  const status = document.createElement('div');
  status.className = 'status';
  const statusMain = document.createElement('div');
  const statusHint = document.createElement('div');
  statusHint.className = 'hint';
  status.append(statusMain, statusHint);
  shadow.append(style, wrap, status);
  player.append(host);
  overlay = { host, wrap, lines: [], status, statusMain, statusHint };
  return overlay;
}

function removeOverlay(): void {
  overlay?.host.remove();
  overlay = undefined;
  geom = undefined;
}

/** 行与要显示的语言一一对应（语言或顺序变了才重建） */
function syncLines(o: NonNullable<typeof overlay>, sources: CcSource[]): void {
  if (o.lines.length === sources.length && o.lines.every((l, i) => l.key === sources[i]!.key)) return;
  o.wrap.replaceChildren();
  o.lines = sources.map((s, i) => {
    const el = document.createElement('div');
    el.className = `line l${i}`;
    el.setAttribute('data-lang', s.want);
    const mt = document.createElement('span');
    mt.className = 'mt';
    mt.textContent = '机翻';
    mt.hidden = !s.autoTranslated;
    const tx = document.createElement('span');
    tx.className = 'tx';
    el.append(mt, tx);
    el.hidden = true;
    o.wrap.append(el);
    return { key: s.key, index: i, el, mt, tx, text: '' };
  });
}

const baseSize = (l: Line, fs: number) => fs * (l.index ? SECONDARY_LINE_SIZE : 1);

/**
 * 每种语言尽量只占一行：先按原字号、不折行排一次，量出宽度；放不下就等比缩小这一行的字号（最多到 fitMinScale），
 * 还放不下才允许折行。一批行先全部写、再一起量、再一起改，每批只触发一次排版。
 */
function fitLines(lines: Line[]): void {
  const g = geom;
  const todo = lines.filter((l) => l.text && !l.el.hidden);
  if (!g || !todo.length) return;
  for (const l of todo) {
    l.el.classList.remove('multi');
    l.el.style.fontSize = `${baseSize(l, g.fs).toFixed(1)}px`;
  }
  const natural = todo.map((l) => l.el.scrollWidth);
  todo.forEach((l, i) => {
    const { scale, wrap } = fitLine(natural[i]!, g.avail);
    if (scale < 1) l.el.style.fontSize = `${(baseSize(l, g.fs) * scale).toFixed(1)}px`;
    l.el.classList.toggle('multi', wrap);
  });
}

/** 只更新文字（每帧调用）：按当前播放进度在每种语言自己的时间轴上找这一句，接成一行 */
function renderText(): void {
  const o = overlay;
  const v = videoEl();
  if (!o || !v) return;
  const t = v.currentTime;
  let any = false;
  const changed: Line[] = [];
  for (const l of o.lines) {
    const ld = loaded.get(l.key);
    const text = ld?.state === 'ok' ? joinCueLines(textAt(ld.cues, t)) : '';
    if (text !== l.text) {
      l.tx.textContent = text;
      l.text = text;
      l.el.hidden = !text;
      changed.push(l);
    }
    any ||= !!text;
  }
  o.wrap.hidden = !any;
  fitLines(changed);
}

/**
 * 字号随播放器高度变（全屏、剧场模式自动变大）；竖屏的 Shorts 按短边（宽度）算，不然一行放不下几个字。
 * 控制栏出现时上移；自动字幕层也在时叠在它上面。Shorts 的标题、频道名、进度条叠在画面底部（在播放器外面），字幕放在它们上面。
 */
function layout(o: NonNullable<typeof overlay>, player: HTMLElement): void {
  const h = player.clientHeight || 360;
  const w = player.clientWidth || 640;
  const shorts = player.id === 'shorts-player';
  const fs = Math.min(38, Math.max(13, (shorts ? Math.min(h, w) : h) * 0.042)) * (settings.fontScale || 1);
  const controls = shorts || player.classList.contains('ytp-autohide') ? 0 : ((player.querySelector('.ytp-chrome-bottom') as HTMLElement | null)?.offsetHeight ?? 48);
  let bottom = shorts ? Math.max(12, h * MULTI_CC.shortsBottomRatio) : controls ? controls + 12 : Math.max(12, h * 0.05);
  const asr = player.querySelector('[data-tubemuse="subtitles"]')?.shadowRoot?.querySelector<HTMLElement>('.wrap');
  if (asr && !asr.hidden && asr.offsetHeight > 0) bottom = Math.max(bottom, player.getBoundingClientRect().bottom - asr.getBoundingClientRect().top + 6);
  o.host.style.setProperty('--fs', `${fs.toFixed(1)}px`);
  o.host.style.setProperty('--bottom', `${Math.round(bottom)}px`);
  const next = { fs: Math.round(fs * 10) / 10, avail: Math.floor(w * MULTI_CC.lineMaxWidthRatio) - 2 };
  if (!geom || geom.fs !== next.fs || geom.avail !== next.avail) {
    geom = next;
    fitLines(o.lines);
  }
}

let raf = 0;
function frame(): void {
  raf = 0;
  if (!overlay) return;
  renderText();
  const v = videoEl();
  if (v && !v.paused && !document.hidden) raf = requestAnimationFrame(frame);
}

function statusLine(res: CcResolution | undefined): { text: string; hint?: string } | undefined {
  if (!active) return undefined;
  if (fatal) return { text: `TubeMuse 多语字幕已停止：${fatal.message}`, ...(fatal.hint ? { hint: fatal.hint } : {}) };
  if (notice && Date.now() < notice.until) return { text: `TubeMuse 多语字幕：${notice.text}` };
  if (yielded || adShowing() || !res) return undefined;
  if (!list?.tracks.length) return { text: 'TubeMuse 多语字幕：这个视频没有 YouTube 字幕', hint: '可以在侧边栏"字幕"页用自动字幕（语音识别）' };
  if (!res.sources.length) return { text: 'TubeMuse 多语字幕：你选的语言这个视频都没有', hint: res.missing.map((m) => m.reason).join('；') };
  const states = res.sources.map((s) => loaded.get(s.key));
  const failed = allFailed(states);
  if (failed) return { text: `TubeMuse 多语字幕：没能读到字幕——${failed.message}`, ...(failed.hint ? { hint: failed.hint } : {}) };
  if (!states.some((x) => x?.state === 'ok')) return { text: `TubeMuse 多语字幕：${ccWaitStatus(states, Date.now())}` };
  return undefined;
}

/** 每种语言都停下了（出错且不再重试）：返回第一种的原因 */
function allFailed(states: (CcLoad | undefined)[]): Extract<CcLoad, { state: 'error' }> | undefined {
  const first = states[0];
  return first?.state === 'error' && states.every((x) => x?.state === 'error') ? first : undefined;
}

/** 侧边栏每一行的说明：读到几句，或为什么还没有 */
function lineNote(ld: CcLoad | undefined): { cues?: number; error?: string } {
  if (ld?.state === 'ok') return { cues: ld.cues.length };
  if (ld?.state === 'error') return { error: ld.message };
  if (ld?.state === 'retry') return { error: `${ld.message}，稍后重试` };
  return {};
}

function render(): void {
  const player = playerEl();
  const video = videoEl();
  const res = active ? resolution() : undefined;
  const status = statusLine(res);
  const showing = active && !yielded && !fatal && !adShowing() && !!res;
  shown = showing ? res.sources : [];
  if (!player || !video || (!shown.length && !status)) return removeOverlay();
  const o = ensureOverlay(player);
  syncLines(o, shown);
  layout(o, player);
  renderText();
  o.status.hidden = !status;
  o.statusMain.textContent = status?.text ?? '';
  o.statusHint.textContent = status?.hint ?? '';
  if (!raf && shown.length && !video.paused && !document.hidden) raf = requestAnimationFrame(frame);
}

// ── 状态 ──

function phaseAndStatus(res: CcResolution | undefined): { phase: MultiCcPhase; status: string } {
  const m = videoId ? manual.get(videoId) : undefined;
  if (!videoId) return { phase: 'off', status: '这个页面不是视频播放页' };
  if (!settings.enabled) return { phase: 'off', status: '多语字幕已在设置中关闭' };
  const noTracks = list?.videoId === videoId && !list.tracks.length;
  if (!active) {
    if (m === 'off') return { phase: 'off', status: '你已关闭这个视频的多语字幕' };
    if (noTracks) return { phase: 'no-tracks', status: '这个视频没有 YouTube 字幕' };
    return { phase: 'off', status: '未开启：点"显示多语字幕"或按 Alt+Shift+C' };
  }
  if (fatal) return { phase: 'error', status: `已停止：${fatal.message}` };
  if (adShowing()) return { phase: 'waiting', status: '正在播广告，广告结束后显示' };
  if (!res) return { phase: 'waiting', status: '正在读取播放器的字幕列表…' };
  if (noTracks) return { phase: 'no-tracks', status: '这个视频没有 YouTube 字幕' };
  if (yielded) return { phase: 'yielded', status: '你打开了 YouTube 原生字幕，多语字幕先让开；按 C 关掉原生字幕即恢复' };
  if (!res.sources.length) return { phase: 'error', status: '你选的语言这个视频都没有' };
  const states = res.sources.map((s) => loaded.get(s.key));
  const failed = allFailed(states);
  if (failed) return { phase: 'error', status: `没能读到字幕：${failed.message}` };
  const ok = states.filter((x) => x?.state === 'ok').length;
  if (!ok) return { phase: 'loading', status: template ? ccWaitStatus(states, Date.now()) : '正在等播放器准备字幕…' };
  const pending = states.filter((x) => x?.state !== 'ok' && x?.state !== 'error').length;
  return { phase: 'showing', status: `正在显示 ${ok} 种语言${pending ? `，还有 ${pending} 种在读取` : ''}` };
}

function tabState(): MultiCcTabState {
  const res = active || (list && list.videoId === videoId) ? resolution() : undefined;
  const { phase, status } = phaseAndStatus(active ? res : undefined);
  const m = videoId ? manual.get(videoId) : undefined;
  const options = (list && res ? ccOptions(list, res, effectiveLangs()) : []).map((o) => {
    const s = o.checked ? res?.sources.find((x) => x.pref === o.code) : undefined;
    return { ...o, ...lineNote(s ? loaded.get(s.key) : undefined) };
  });
  // 每种语言都停下了：侧边栏同样给出下一步怎么办（例如 YouTube 那边出错时"过几分钟关掉再打开即重试"）
  const failed = active && !fatal && res?.sources.length ? allFailed(res.sources.map((s) => loaded.get(s.key))) : undefined;
  return {
    videoId,
    enabled: settings.enabled,
    active,
    ...(m ? { manual: m } : {}),
    phase,
    status,
    options,
    lines: (res?.sources ?? []).map((s) => ({ key: s.key, label: s.label, autoTranslated: s.autoTranslated, ...lineNote(loaded.get(s.key)) })),
    langs: effectiveLangs(),
    overridden: !!videoId && override.has(videoId),
    nativeHidden,
    ...(fatal ? { error: fatal } : failed?.hint ? { error: { message: failed.message, hint: failed.hint } } : {}),
  };
}

function broadcast(): void {
  const s = tabState();
  const key = JSON.stringify(s);
  if (key === lastState) return;
  lastState = key;
  try {
    void chrome.runtime.sendMessage({ type: MULTICC_MSG.state, state: s }).catch(() => undefined);
  } catch {
    teardown();
  }
}

// ── 主循环 ──

function want(): boolean {
  if (!settingsLoaded || !settings.enabled || !videoId) return false;
  const m = manual.get(videoId);
  if (m) return m === 'on';
  return settings.autoShow && list?.videoId === videoId && list.tracks.length > 0;
}

/** 关掉多语字幕（不恢复原生字幕：由主循环在知道新状态后决定） */
function deactivate(): void {
  active = false;
  nativeChecked = false;
  yielded = false;
  notice = undefined;
  if (primeOwnedSince) {
    primeOwnedSince = 0;
    void nativeOp('hide-native', { save: false });
  }
  removeOverlay();
}

function switchVideo(next: string | null): void {
  if (active) deactivate();
  videoId = next;
  list = undefined;
  listAt = 0;
  listEpoch = -1;
  videoLang = undefined;
  videoLangAsked = false;
  template = undefined;
  primed.clear();
  primeAttempts = 0;
  nextPrimeAt = 0;
  for (const c of inflight) c.abort();
  loaded.clear();
  fatal = undefined;
  autoWindow.restart(Date.now());
  scanResources();
}

function tick(): void {
  if (!alive()) return teardown();
  // Shorts 也算（2026-11-11 起）：网址里的 ID 就是这条 Short
  const { videoId: next } = videoIdFromUrl(location.href);
  if (next !== videoId) switchVideo(next);
  const v = videoEl();
  autoWindow.sample({ now: Date.now(), ad: adShowing(), playing: !!v && !v.paused && !v.seeking && v.readyState >= 3 });
  const listed = list?.videoId === videoId;
  const wanted = want();
  if (active && !wanted) deactivate();
  if (wanted) active = true;
  // 自动开启要先知道有没有字幕轨；关掉后要知道原生字幕的现状才能恢复。
  // 正片刚开始时每轮都读：播放器按你的偏好自动打开字幕要尽快看到，才能在那段时间内认出它
  const refreshEvery = active && autoWindow.isOpen(Date.now()) ? TICK_MS : MULTI_CC.stateRefreshMs;
  if (videoId && settings.enabled && (active || settings.autoShow || nativeHidden || !listed) && Date.now() - listAt >= refreshEvery) void refreshList();
  // 不再显示多语字幕：把我们关掉的原生字幕恢复（你在这期间自己动过原生字幕时不恢复）
  if (!active && nativeHidden && listed && listEpoch === nativeEpoch && !primeOwnedSince) {
    nativeHidden = false;
    if (!list!.native) void nativeOp('restore-native');
    else void call('forget-native');
  }
  if (active) {
    const res = resolution();
    if (res && effectiveLangs().includes(ORIGINAL) && !res.originalLang) askVideoLang();
    if (res) step(res);
  }
  render();
  broadcast();
}

let timer: ReturnType<typeof setInterval> | undefined;

function teardown(): void {
  if (timer) clearInterval(timer);
  timer = undefined;
  observer?.disconnect();
  removeOverlay();
}

function applySettings(raw: unknown): void {
  const s = (raw as { multiCaptions?: Partial<CcSettings> } | undefined)?.multiCaptions;
  settings = { ...DEFAULT_SETTINGS.multiCaptions, ...(s ?? {}), langs: sanitizeCcLangs(s?.langs) ?? [...DEFAULT_SETTINGS.multiCaptions.langs] };
  // 默认改成了和某个视频单独选的一样（例如你刚把它设为默认）：那个视频不算单独选过了
  for (const [vid, langs] of override) if (sameCcLangs(langs, settings.langs)) override.delete(vid);
  fatal = undefined;
  primeAttempts = 0;
}

void chrome.storage.local
  .get('settings')
  .then((r) => applySettings(r.settings))
  .catch(() => undefined)
  .finally(() => {
    settingsLoaded = true;
    tick();
  });
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) applySettings(changes.settings.newValue);
});

// ── 「问 muse」──

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 等到 done() 成立；到了 deadline 还没成立返回 false */
async function waitUntil(done: () => boolean, deadline: number): Promise<boolean> {
  while (!done()) {
    if (Date.now() >= deadline) return false;
    await wait(100);
  }
  return true;
}

/**
 * 「问 muse」取哪一种字幕：按你排的语言顺序，这个视频自带的第一种（不用 YouTube 自动翻译：译文不是原话）；
 * 你选的语言它都没有时，用原声那种语言的；看不出原声就用第一条字幕轨。
 */
function museSource(l: CcTrackList): CcSource | undefined {
  const res = resolveSources(l, effectiveLangs(), { autoTranslate: false, maxLines: 1, ...(videoLang?.lang ? { videoLang: videoLang.lang } : {}) });
  if (res.sources[0]) return res.sources[0];
  const track = (res.originalLang ? bestTrack(l.tracks, res.originalLang) : undefined) ?? l.tracks.find((x) => !x.name) ?? l.tracks[0];
  return track ? { key: trackKey(track), want: track.lang, pref: track.lang, label: track.label, track, autoTranslated: false } : undefined;
}

/** 这个视频已经读到的字幕里的第一种：先按多语字幕的显示顺序，再是「问 muse」自己取的那一种 */
function museLoaded(): { source: CcSource; cues: CcCue[] } | undefined {
  const mine = list && list.videoId === videoId ? museSource(list) : undefined;
  for (const s of [...(resolution()?.sources ?? []), ...(mine ? [mine] : [])]) {
    const ld = loaded.get(s.key);
    if (ld?.state === 'ok') return { source: s, cues: ld.cues };
  }
  return undefined;
}

/**
 * 「问 muse」：这个视频的字幕里，位置 t 前后的那几句。
 * 已经读到的（多语字幕开着读到的，关掉后这个视频读过的仍然算）直接用；还没读到、又允许取（fetchAllowed）时，
 * 为这一次提问取一种语言：读字幕轨列表 → 拿到播放器带令牌的字幕请求（原生字幕关着时请播放器选一条轨、拿到后立刻关回去）
 * → 复用那一处请求取字幕。最多等 MUSE.captionFetchMs。没取到时 cues 是空的，problem 说明原因。
 */
async function museCaptions(t: unknown, fetchAllowed: boolean): Promise<MuseCaptionReply | undefined> {
  const vid = videoId;
  if (!vid || typeof t !== 'number' || !Number.isFinite(t)) return undefined;
  const none = (problem: string): MuseCaptionReply => ({ videoId: vid, cues: [], problem });
  const gone = () => vid !== videoId;
  const answer = (): MuseCaptionReply | undefined => {
    const have = museLoaded();
    if (!have) return undefined;
    const cues = cuesAround(have.cues, t)
      .slice(0, MUSE.maxCues)
      .map((c) => ({ start: c.start, text: joinCueLines(c.text) }));
    return { videoId: vid, label: have.source.label, autoTranslated: have.source.autoTranslated, cues, ...(cues.length ? {} : { problem: `这个位置前后 ${MUSE.windowSec} 秒没有字幕（可能是音乐或没人说话）` }) };
  };
  const have = answer();
  if (have) return have;
  if (!fetchAllowed) return none('你关掉了"自动取 YouTube 字幕"，这个视频也没有已经读到的字幕');
  if (adShowing()) return none('正在播广告，广告结束后才取得到字幕');
  const deadline = Date.now() + MUSE.captionFetchMs;
  // 1. 字幕轨列表
  // 页面里没有播放器（或它还没准备好）时读不到：等一小会儿就算了，不把整个时限耗在这一步
  const listDeadline = Math.min(deadline, Date.now() + 2500);
  while (!(list && list.videoId === vid) && Date.now() < listDeadline && !gone()) {
    await refreshList();
    if (!(list && list.videoId === vid)) await wait(150);
  }
  if (gone()) return undefined;
  const l = list;
  if (!l || l.videoId !== vid) return none('没读到播放器的字幕列表（播放器还没准备好）');
  const source = museSource(l);
  if (!source) return none('这个视频没有 YouTube 字幕');
  // 2. 播放器带令牌的字幕请求：还没有时请它取一次。多语字幕开着（或正在为它取）时不插手，等它
  scanResources();
  if (!template && !active && !primeOwnedSince) {
    // 原生字幕开着却没看到请求：再选轨会换掉你正在看的字幕，不做
    if (l.native) return none('没拿到播放器的字幕请求（它的字幕令牌可能已失效）：刷新这个页面后再试');
    primeOwnedSince = Date.now();
    await nativeOp('prime', { lang: source.track.lang, kind: source.track.kind });
    await waitUntil(() => !!template || gone() || active, Math.min(deadline, Date.now() + MULTI_CC.primeTimeoutMs));
    // 为了拿这个请求打开的原生字幕，立刻关回去（这期间你开了多语字幕的话，由它接手）
    if (!active) {
      primeOwnedSince = 0;
      await nativeOp('hide-native', { save: false });
    }
  }
  if (gone()) return undefined;
  // 3. 取这一种语言（多语字幕开着时它自己在取：等它）
  if (!active) {
    if (!template) return none('YouTube 播放器没有给出字幕请求（它的字幕令牌可能已失效）：刷新这个页面后再试');
    const ld = loaded.get(source.key);
    if (!ld || ld.state === 'error' || ld.state === 'retry') await Promise.race([load(source, 1), wait(Math.max(0, deadline - Date.now()))]);
  } else {
    await waitUntil(() => !!museLoaded() || gone() || !!fatal, deadline);
  }
  if (gone()) return undefined;
  const got = answer();
  if (got) return got;
  const ld = loaded.get(source.key);
  if (ld?.state === 'error' || ld?.state === 'retry') return none(`没能读到 YouTube 的字幕：${ld.message}`);
  if (fatal) return none(fatal.message);
  return none(`${MUSE.captionFetchMs / 1000} 秒内没有取到 YouTube 的字幕`);
}

// ── "保存完整双语视频"带上原声字幕（DECISIONS §84）──

/** 等播放器给出这个视频的字幕轨列表：页面里没有播放器（或它还没准备好）时最多等 2.5 秒 */
async function trackListOf(vid: string, deadline: number): Promise<CcTrackList | undefined> {
  const until = Math.min(deadline, Date.now() + 2500);
  const ready = () => (list && list.videoId === vid ? list : undefined);
  while (!ready() && Date.now() < until && vid === videoId) {
    await refreshList();
    if (!ready()) await wait(150);
  }
  return ready();
}

/** 字幕轨看不出原声是哪种语言、字幕又不止一种语言：要问一下后台（官方 videos.list） */
const needsVideoLang = (l: CcTrackList): boolean => !originalLangOf(l, videoLang?.lang) && new Set(l.tracks.map((t) => langMatchKey(t.lang))).size > 1;

/**
 * 把一条字幕轨整条取回来：已经读到的直接用；没读到时拿到播放器带令牌的字幕请求
 * （原生字幕关着时请播放器选一条轨、拿到后立刻关回去）→ 复用那一处请求取。换了视频返回 undefined。
 */
async function wholeTrack(vid: string, l: CcTrackList, track: CcTrack, deadline: number, maxMs: number): Promise<{ cues: CcCue[] } | { problem: string } | undefined> {
  const gone = () => vid !== videoId;
  const source: CcSource = { key: trackKey(track), want: track.lang, pref: track.lang, label: track.label, track, autoTranslated: false };
  const have = () => {
    const ld = loaded.get(source.key);
    return ld?.state === 'ok' ? ld.cues : undefined;
  };
  if (!have()) {
    scanResources();
    if (!template && !active && !primeOwnedSince) {
      // 原生字幕开着却没看到请求：再选轨会换掉你正在看的字幕，不做
      if (l.native) return { problem: '没拿到播放器的字幕请求（它的字幕令牌可能已失效）：刷新这个页面后再试' };
      primeOwnedSince = Date.now();
      await nativeOp('prime', { lang: source.track.lang, kind: source.track.kind });
      await waitUntil(() => !!template || gone() || active, Math.min(deadline, Date.now() + MULTI_CC.primeTimeoutMs));
      // 为了拿这个请求打开的原生字幕，立刻关回去（这期间你开了多语字幕的话，由它接手）
      if (!active) {
        primeOwnedSince = 0;
        await nativeOp('hide-native', { save: false });
      }
    }
    if (gone()) return undefined;
    if (!template) return { problem: 'YouTube 播放器没有给出字幕请求（它的字幕令牌可能已失效）：刷新这个页面后再试' };
    // 这一种正在取（多语字幕开着时）就等它；否则自己取，出错、超时各重试一次
    for (let attempt = 1; attempt <= 2 && !have() && Date.now() < deadline && !gone(); attempt++) {
      const ld = loaded.get(source.key);
      if (ld?.state === 'loading') await waitUntil(() => loaded.get(source.key)?.state !== 'loading' || gone(), deadline);
      else await Promise.race([load(source, attempt), wait(Math.max(0, deadline - Date.now()))]);
    }
    if (gone()) return undefined;
  }
  const cues = have();
  if (cues) return { cues };
  const ld = loaded.get(source.key);
  if (ld?.state === 'error' || ld?.state === 'retry') return { problem: `没能读到 YouTube 的字幕：${ld.message}` };
  return { problem: `${maxMs / 1000} 秒内没有取到 YouTube 的字幕` };
}

/**
 * 取这个视频原声语言的那一种字幕，整条交给侧边栏（它写进你导出的视频文件）。只在你勾了"带上原声字幕"、点了合成时来问。
 * 取法和「问 muse」一样（wholeTrack）。不用 YouTube 的自动翻译（那不是原话）。
 */
async function exportCaptions(): Promise<ExportCaptionReply | undefined> {
  const vid = videoId;
  if (!vid) return undefined;
  const none = (problem: string): ExportCaptionReply => ({ videoId: vid, ok: false, problem });
  const gone = () => vid !== videoId;
  if (adShowing()) return none('正在播广告，广告结束后才取得到字幕');
  const deadline = Date.now() + DUB.export.captionFetchMs;
  const l = await trackListOf(vid, deadline);
  if (gone()) return undefined;
  if (!l) return none('没读到播放器的字幕列表（播放器还没准备好，或者这个页面是扩展更新之前打开的：刷新一下）');
  if (!l.tracks.length) return none('这个视频在 YouTube 上没有字幕');
  // 原声是什么语言：多半从音轨、自动生成的字幕就看得出来；看不出来、字幕又不止一种语言时问一下后台（官方 videos.list）
  if (needsVideoLang(l)) {
    askVideoLang();
    await waitUntil(() => videoLang !== undefined || gone(), Math.min(deadline, Date.now() + 2000));
    if (gone()) return undefined;
  }
  const track = pickOriginalTrack(l, videoLang?.lang);
  if (!track) return none(`看不出这个视频的原声是哪种语言（它有 ${l.tracks.map((t) => t.label).join('、')} 的字幕）：自己选一个字幕文件`);
  const got = await wholeTrack(vid, l, track, deadline, DUB.export.captionFetchMs);
  if (!got) return undefined;
  if ('problem' in got) return none(got.problem);
  return { videoId: vid, ok: true, lang: track.lang, label: track.label, auto: track.kind === 'asr', cues: got.cues.map((c) => ({ start: c.start, end: c.end, text: c.text })) };
}

// ── 英文视频学习包（DECISIONS §164）──

/** 侧边栏「学习包」开着时隔一会儿来问一次：只报这个视频的情况，不取字幕文字 */
function studyPage(): StudyPage {
  const v = videoEl();
  const l = list && list.videoId === videoId ? list : undefined;
  // 多语字幕关着时主循环不读字幕轨列表：这里自己读（读不到时每隔一会儿再试）
  if (videoId && !l && Date.now() - listAt >= 1000) void refreshList();
  const asking = !!l && !originalLangOf(l) && new Set(l.tracks.map((t) => langMatchKey(t.lang))).size > 1 && videoLang === undefined;
  if (asking) askVideoLang();
  const { track, original } = l ? studyTrack(l, videoLang?.lang) : {};
  const labels = new Map<string, string>();
  for (const t of l?.tracks ?? []) if (!labels.has(langMatchKey(t.lang))) labels.set(langMatchKey(t.lang), t.label);
  const ad = adShowing();
  return {
    videoId,
    title: l?.details?.title ?? '',
    channel: l?.details?.author ?? '',
    durationSec: Math.round(l?.details?.lengthSec || (!ad && v && Number.isFinite(v.duration) ? v.duration : 0)),
    live: l?.details?.live === true,
    ready: !!l && !asking,
    ...(original ? { original } : {}),
    ...(track ? { track: { kind: track.kind === 'asr' ? ('auto' as const) : ('manual' as const), label: track.label } } : {}),
    labels: [...labels.values()],
    t: v && !ad ? v.currentTime : 0,
    playing: !!v && !v.paused && !ad,
    ad,
  };
}

/** 你点了「生成学习包」：把英文字幕整条交给侧边栏（自动生成的带逐词时间） */
async function studyCaptions(vid: unknown): Promise<StudyCaptionReply | undefined> {
  if (!videoId || vid !== videoId) return undefined;
  const mine = videoId;
  const none = (problem: string): StudyCaptionReply => ({ videoId: mine, ok: false, problem });
  if (adShowing()) return none('正在播广告，广告结束后才取得到字幕');
  const deadline = Date.now() + STUDY.captionFetchMs;
  const l = await trackListOf(mine, deadline);
  if (mine !== videoId) return undefined;
  if (!l) return none('没读到播放器的字幕列表（播放器还没准备好，或者这个页面是扩展更新之前打开的：刷新一下）');
  const { track } = studyTrack(l, videoLang?.lang);
  if (!track) return none('这个视频在 YouTube 上没有英文字幕');
  const got = await wholeTrack(mine, l, track, deadline, STUDY.captionFetchMs);
  if (!got) return undefined;
  if ('problem' in got) return none(got.problem);
  return { videoId: mine, ok: true, kind: track.kind === 'asr' ? 'auto' : 'manual', label: track.label, cues: got.cues };
}

/** 跳到第 t 秒：播着就接着播，停着就停在那 */
function studySeek(vid: unknown, t: unknown): { ok: boolean; problem?: string } {
  const v = videoEl();
  if (!v || !videoId || vid !== videoId) return { ok: false, problem: '这个标签页已经不是这个视频了' };
  if (adShowing()) return { ok: false, problem: '正在播广告，广告结束后才能跳' };
  if (typeof t !== 'number' || !Number.isFinite(t) || t < 0) return { ok: false, problem: '位置不对' };
  v.currentTime = t;
  return { ok: true };
}

/** 上一次「问 muse」还在取字幕时又来一次：排在它后面（那时字幕多半已经读到，直接用） */
let museQueue: Promise<unknown> = Promise.resolve();

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  const msg = raw as { type?: string; on?: unknown; langs?: unknown; t?: unknown; fetch?: unknown; videoId?: unknown } | undefined;
  if (msg?.type === MULTICC_MSG.getState) {
    sendResponse(tabState());
    return false;
  }
  if (msg?.type === MULTICC_MSG.exportCaptions) {
    // 和「问 muse」排同一个队：两边都可能要请播放器打开一次字幕，不能同时来
    const run = museQueue.then(() => exportCaptions());
    museQueue = run.catch(() => undefined);
    run.then(sendResponse, () => sendResponse(undefined));
    return true;
  }
  if (msg?.type === MULTICC_MSG.studyState) {
    sendResponse(studyPage());
    return false;
  }
  if (msg?.type === MULTICC_MSG.studySeek) {
    sendResponse(studySeek(msg.videoId, msg.t));
    return false;
  }
  if (msg?.type === MULTICC_MSG.studyCaptions) {
    const run = museQueue.then(() => studyCaptions(msg.videoId));
    museQueue = run.catch(() => undefined);
    run.then(sendResponse, () => sendResponse(undefined));
    return true;
  }
  if (msg?.type === MUSE_MSG.captions) {
    const run = museQueue.then(() => museCaptions(msg.t, msg.fetch === true));
    museQueue = run.catch(() => undefined);
    run.then(sendResponse, () => sendResponse(undefined));
    return true;
  }
  if (msg?.type === MULTICC_MSG.toggle && videoId) {
    const on = typeof msg.on === 'boolean' ? msg.on : !active;
    manual.set(videoId, on ? 'on' : 'off');
    if (on) retryFailed();
    fatal = undefined;
    primeAttempts = 0;
    nextPrimeAt = 0;
    tick();
    sendResponse(tabState());
    return false;
  }
  if (msg?.type === MULTICC_MSG.setLangs && videoId) {
    const langs = msg.langs === null ? undefined : sanitizeCcLangs(msg.langs);
    if (langs && !sameCcLangs(langs, settings.langs)) override.set(videoId, langs);
    else override.delete(videoId);
    tick();
    sendResponse(tabState());
    return false;
  }
  return false;
});

timer = setInterval(tick, TICK_MS);
tick();
