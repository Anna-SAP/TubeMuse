// MV3 service worker（Firefox 版是事件页，见 DECISIONS §69）：点图标开侧边栏；接收观看上报；自动字幕（转写、翻译、记账）；定时任务（每日总结、周报、补元数据、导师提醒）。
// service worker 会休眠、浏览器可能在到点时没开：闹钟设为跨会话保留，并且每次醒来都检查闹钟是否还在、按"应该已完成但还没有"补算。

import { CLOUD_SYNC, GOOGLE_OAUTH, STORY, SUMMARY, X_GLOSSARY } from './config/defaults';
import { TRACKED_SITES } from './config/endpoints';
import { nextDailyRun } from './core/schedule';
import { AUTH_CONNECT_MESSAGE, connectYouTube, toAuthReply, type AuthConnectReply } from './services/auth-service';
import { createBrowserContext } from './services/context';
import { stores, type CloudSyncState } from './services/repo';
import { CLOUD_KEYS } from './core/cloud-records';
import { CLOUD_MESSAGE, handleCloudOp, noteLocalChanges, runCloudSync, type CloudReply } from './services/cloud-sync-service';
import { runScheduledJobs } from './services/summary-service';
import { checkReminder } from './services/reminder-service';
import { ingestSession } from './services/watch-service';
import { SUBTITLE_PORT, subtitleSession } from './services/subtitle-service';
import { CLIP_MSG, type ClipTabState } from './core/clips';
import { recordSavedClip } from './services/clip-service';
import { MULTICC_MSG } from './core/multi-captions';
import { multiCcVideoLanguage } from './services/multi-captions-service';
import { BILI_PAGES, DEDAO_PAGES, DOUYIN_PAGES, IG_PAGES, IQIYI_PAGES, KUBB_PAGES, MGTV_PAGES, MUSE_PAGES, QQ_PAGES, XHS_PAGES, XYZ_PAGES, X_PAGES, YOUKU_PAGES } from './config/endpoints';
import { XYZ_MSG, XYZ_PORT, isXyzMediaUrl } from './core/xyz';
import { ingestXyzListen, readAudioWindow, xyzSession, type XyzWindowReply } from './services/xyz-service';
import { toAppError } from './services/errors';
import { XHS_MSG } from './core/xhs';
import { applyXhsFromPage, type XhsReply } from './services/xhs-service';
import { BILI_MSG, type BiliPartsReply, type BiliPubdateReply } from './core/bili';
import { applyBiliFromPage, lookupBiliParts, lookupBiliPubdates, type BiliReply } from './services/bili-service';
import { MUSE_CHATS_MSG } from './core/muse-chats';
import { X_CONTEXT_MSG, type XInterpretReply } from './core/x-context';
import { X_TRANSLATE_MSG, xSourceCode, type XTranslateReply } from './core/x-translate';
import { interpretXPost } from './services/x-context-service';
import { translateXPost } from './services/x-translate-service';
import { X_GLOSSARY_MSG, type XTermsReply } from './core/x-glossary';
import { addTermsFromTip, syncGlossary } from './services/x-glossary-service';
import { X_SLANG_MSG, xSlangUrl, type XSlangReply } from './core/x-slang';
import { explainXSlang } from './services/x-slang-service';
import { X_AUTHOR_MSG } from './core/x-author';
import { lookupXAuthor } from './services/x-author-service';
import { ingestMuseSnapshot } from './services/muse-chats-service';
import { browserLabel, IS_FIREFOX } from './platform';
import { resetClosedSidebarTitles, TODAY_TITLE_ALARM } from './services/today-title';
import { DUB_MSG, DUB_PORT, type DubPortReply, type DubTabState } from './core/dub';
import { VOICE_SWAP_PORT, type VoicePortReply } from './core/voice-swap';
import { VoiceSwapSession } from './services/voice-swap-service';
import { streamDubAudio } from './services/dub-service';

const ctx = createBrowserContext();
const TICK = 'tubemuse-tick';
const DAILY = 'tubemuse-daily';
const CLOUD = 'tubemuse-cloud';

// 点工具栏图标打开侧边栏：Chrome 是 side_panel；Firefox 是 sidebar_action，点图标时开 / 关它（必须在点击的那一刻调用，DECISIONS §69）
if (IS_FIREFOX) {
  const sidebar = (chrome as unknown as { sidebarAction?: { toggle(): Promise<void> } }).sidebarAction;
  chrome.action.onClicked.addListener(() => void sidebar?.toggle().catch((e: unknown) => console.warn('[TubeMuse] 没能打开侧边栏', e instanceof Error ? e.message : e)));
} else {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);
}

/** 长任务期间每 20 秒调一次扩展 API，避免 service worker 在等待 LLM 响应时被回收；给了 maxMs 就最多保活这么久 */
async function keepAlive<T>(fn: () => Promise<T>, maxMs?: number): Promise<T> {
  const t = setInterval(() => void chrome.runtime.getPlatformInfo(), 20_000);
  const cap = maxMs === undefined ? undefined : setTimeout(() => clearInterval(t), maxMs);
  try {
    return await fn();
  } finally {
    clearInterval(t);
    if (cap !== undefined) clearTimeout(cap);
  }
}

/**
 * Chrome 的闹钟可以设成跨浏览器会话保留；Firefox 不认这个参数，带上会直接报错、闹钟建不起来（161 实测），
 * 它的闹钟本来也不跨会话——浏览器启动时 onStartup 会重建，"到点时浏览器没开"由补算兜住。
 */
const PERSIST: { persistAcrossSessions?: boolean } = IS_FIREFOX ? {} : { persistAcrossSessions: true };

async function ensureAlarms(force = false): Promise<void> {
  const settings = await stores.settings.read(ctx.kv);
  if (force || !(await chrome.alarms.get(TICK))) {
    await chrome.alarms.create(TICK, { delayInMinutes: 1, periodInMinutes: SUMMARY.tickMinutes, ...PERSIST });
  }
  if (force || !(await chrome.alarms.get(DAILY))) {
    // 一次性闹钟，到点后重新计算下一次（这样能正确跨过夏令时切换）
    await chrome.alarms.create(DAILY, { when: nextDailyRun(Date.now(), settings.summary.time, ctx.timeZone), ...PERSIST });
  }
  // 跨浏览器同步没开着就没有这个闹钟
  const { enabled } = await stores.cloudSync.read(ctx.kv);
  if (!enabled) await chrome.alarms.clear(CLOUD);
  else if (force || !(await chrome.alarms.get(CLOUD))) await chrome.alarms.create(CLOUD, { delayInMinutes: 1, periodInMinutes: CLOUD_SYNC.pullMinutes, ...PERSIST });
}

/** 跨浏览器同步（DECISIONS §146）。正在同步时又来的，等它完了再来一次；自动的失败后隔一阵才再试（在 runCloudSync 里） */
let cloudRunning: Promise<unknown> | undefined;
let cloudAgain = false;
function syncCloud(opts: { auto?: boolean } = { auto: true }): void {
  if (cloudRunning) {
    cloudAgain = true;
    return;
  }
  cloudRunning = keepAlive(() => runCloudSync(ctx, opts))
    .catch((e) => console.warn('[TubeMuse] 跨浏览器同步出了意外错误', e instanceof Error ? e.message : e))
    .finally(() => {
      cloudRunning = undefined;
      if (!cloudAgain) return;
      cloudAgain = false;
      syncCloud();
    });
}
/** 要同步的记录变了：停手几秒后记下改动，有要传的再联网。同步自己写回来的也会走到这里，记下来发现没有新东西就停了 */
let cloudTimer: ReturnType<typeof setTimeout> | undefined;
const cloudChanged = new Set<string>();
const CLOUD_STORE_KEYS = new Set<string>(CLOUD_KEYS.map((k) => stores[k].key));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  const touched = Object.keys(changes).filter((k) => CLOUD_STORE_KEYS.has(k));
  if (touched.length) {
    for (const k of touched) cloudChanged.add(k);
    if (cloudTimer) clearTimeout(cloudTimer);
    cloudTimer = setTimeout(() => {
      cloudTimer = undefined;
      const keys = new Set(cloudChanged);
      cloudChanged.clear();
      void keepAlive(() => noteLocalChanges(ctx, keys)).then(
        (any) => any && syncCloud(),
        (e: unknown) => console.warn('[TubeMuse] 没能记下要同步的改动', e instanceof Error ? e.message : e),
      );
    }, CLOUD_SYNC.pushDelayMs);
  }
  const cloud = changes[stores.cloudSync.key] as { oldValue?: CloudSyncState; newValue?: CloudSyncState } | undefined;
  if (cloud && !!cloud.oldValue?.enabled !== !!cloud.newValue?.enabled) void ensureAlarms();
});
// 重新联网：不等下一个闹钟（后台醒着时才收得到，收不到也有闹钟兜着）
self.addEventListener('online', () => syncCloud({}));

let running: Promise<unknown> | undefined;
function runJobs(): Promise<unknown> {
  running ??= keepAlive(() => runScheduledJobs(ctx))
    .catch((e) => console.warn('[TubeMuse] 例行任务失败', e instanceof Error ? e.message : e))
    .finally(() => (running = undefined));
  return running;
}

/** 当日日期（DECISIONS §102）：Firefox 上侧边栏关着的窗口，标题栏的标题改回"TubeMuse"（不留着带旧日期的） */
const tidySidebarTitles = () => void resetClosedSidebarTitles().catch((e: unknown) => console.warn('[TubeMuse] 没能把侧边栏标题改回去', e instanceof Error ? e.message : e));

/** 悬停翻译的术语表（DECISIONS §135）：本机和浏览器的同步存储对一遍。对的时候又变了就再对一遍；上次没写进去的，例行检查时再试 */
let glossarySync: Promise<unknown> | undefined;
let glossaryAgain = false;
function matchGlossary(): void {
  if (glossarySync) {
    glossaryAgain = true;
    return;
  }
  glossarySync = keepAlive(() => syncGlossary(ctx))
    .catch((e) => console.warn('[TubeMuse] 术语表没同步上', e instanceof Error ? e.message : e))
    .finally(() => {
      glossarySync = undefined;
      if (!glossaryAgain) return;
      glossaryAgain = false;
      matchGlossary();
    });
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' ? stores.xGlossary.key in changes : area === 'sync' && Object.keys(changes).some((k) => k.startsWith(X_GLOSSARY.syncPrefix))) matchGlossary();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === DAILY) void chrome.alarms.clear(DAILY).then(() => ensureAlarms()).then(runJobs);
  else if (alarm.name === TICK) {
    tidySidebarTitles();
    matchGlossary();
    void runJobs();
  } else if (alarm.name === CLOUD) syncCloud();
  else if (alarm.name === TODAY_TITLE_ALARM) tidySidebarTitles();
});

chrome.runtime.onStartup.addListener(() => {
  matchGlossary();
  syncCloud({});
  void ensureAlarms().then(runJobs);
});
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') void chrome.runtime.openOptionsPage();
  matchGlossary();
  syncCloud({});
  void ensureAlarms(true).then(runJobs);
});

// 设置里改了总结时间：重排闹钟
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  const before = (changes.settings.oldValue as { summary?: { time?: string } } | undefined)?.summary?.time;
  const after = (changes.settings.newValue as { summary?: { time?: string } } | undefined)?.summary?.time;
  if (before !== after) void chrome.alarms.clear(DAILY).then(() => ensureAlarms());
});

function fromTrackedSite(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id !== chrome.runtime.id || !sender.tab || !sender.url) return false;
  try {
    const origin = new URL(sender.url).origin;
    return (TRACKED_SITES as readonly string[]).includes(origin);
  } catch {
    return false;
  }
}

/** 注入小红书网页版的脚本（只认 manifest 里注入它的那些网址） */
function fromXhsPage(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && !!sender.tab && !!sender.url && XHS_PAGES.some((p) => sender.url!.startsWith(p));
}

/** 注入 X 网页版的脚本：片段录制、上下文解读（只认 manifest 里注入它们的那些网址） */
function fromXPage(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && !!sender.tab && !!sender.url && X_PAGES.some((p) => sender.url!.startsWith(p));
}

/** 注入酷播网页版的录制脚本（只认 manifest 里注入它的那些网址） */
function fromKubbPage(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && !!sender.tab && !!sender.url && KUBB_PAGES.some((p) => sender.url!.startsWith(p));
}

/** 注入 Instagram 网页版的录制脚本（只认 manifest 里注入它的那些网址） */
function fromIgPage(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && !!sender.tab && !!sender.url && IG_PAGES.some((p) => sender.url!.startsWith(p));
}

/** 注入抖音网页版的录制脚本（只认 manifest 里注入它的那些网址） */
function fromDouyinPage(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && !!sender.tab && !!sender.url && DOUYIN_PAGES.some((p) => sender.url!.startsWith(p));
}

/** 注入 B 站网页版的录制脚本（只认 manifest 里注入它的那些网址） */
function fromBiliPage(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && !!sender.tab && !!sender.url && BILI_PAGES.some((p) => sender.url!.startsWith(p));
}

/** 注入优酷网页版的录制脚本（只认 manifest 里注入它的那些网址） */
function fromYoukuPage(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && !!sender.tab && !!sender.url && YOUKU_PAGES.some((p) => sender.url!.startsWith(p));
}

/** 注入腾讯视频网页版的录制脚本（只认 manifest 里注入它的那些网址） */
function fromQqPage(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && !!sender.tab && !!sender.url && QQ_PAGES.some((p) => sender.url!.startsWith(p));
}

/** 注入爱奇艺网页版的录制脚本（只认 manifest 里注入它的那些网址） */
function fromIqiyiPage(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && !!sender.tab && !!sender.url && IQIYI_PAGES.some((p) => sender.url!.startsWith(p));
}

/** 注入芒果TV网页版的录制脚本（只认 manifest 里注入它的那些网址） */
function fromMgtvPage(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && !!sender.tab && !!sender.url && MGTV_PAGES.some((p) => sender.url!.startsWith(p));
}

/** 注入得到网页版的录制脚本（只认 manifest 里注入它的那些网址） */
function fromDedaoPage(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && !!sender.tab && !!sender.url && DEDAO_PAGES.some((p) => sender.url!.startsWith(p));
}

/** 注入小宇宙网页版的脚本（只认 manifest 里注入它的那些网址） */
function fromXyzPage(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && !!sender.tab && !!sender.url && XYZ_PAGES.some((p) => sender.url!.startsWith(p));
}

/** 注入了换声脚本的页面：片段录制支持的那些站（YouTube 与各视频站；爱奇艺、芒果TV、得到除外，换声脚本没有注入它们，见 DECISIONS §107、§153、§163） */
function fromVoiceSwapPage(sender: chrome.runtime.MessageSender): boolean {
  return fromTrackedSite(sender) || fromXhsPage(sender) || fromXPage(sender) || fromKubbPage(sender) || fromIgPage(sender) || fromDouyinPage(sender) || fromBiliPage(sender) || fromYoukuPage(sender) || fromQqPage(sender);
}

/** 来自 Muse 网页版的页面脚本（「Muse」页的聊天列表，DECISIONS §115） */
function fromMusePage(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && !!sender.tab && !!sender.url && MUSE_PAGES.some((p) => sender.url!.startsWith(p));
}

/** 本扩展自己的页面（设置页、侧边栏），不是注入网页的脚本 */
function fromExtensionPage(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && !!sender.url && sender.url.startsWith(chrome.runtime.getURL(''));
}

// 连接 / 重新授权：授权窗口由后台打开、令牌由后台保存，发起的页面中途被关掉也不丢结果（见 auth-service.ts）
let connecting: Promise<void> | undefined;

let reminderTimer: ReturnType<typeof setTimeout> | undefined;
type XyzWindowResponse = ({ ok: true } & XyzWindowReply) | { ok: false; message: string; hint?: string; wait?: boolean };

/** X 悬停翻译：各标签页要到第几条了（只译最新的那一条） */
const xTranslateTurns = new Map<number, number>();

chrome.runtime.onMessage.addListener((msg: unknown, sender, sendResponse: (r: AuthConnectReply | CloudReply | XhsReply | BiliReply | BiliPubdateReply | BiliPartsReply | { lang?: string; note?: string } | XyzWindowResponse | XInterpretReply | XTranslateReply | XTermsReply | XSlangReply) => void) => {
  const m = msg as { type?: string; session?: unknown } | undefined;
  if (m?.type === AUTH_CONNECT_MESSAGE) {
    if (!fromExtensionPage(sender)) return false;
    // 在窗口里登录、选账号可能要几分钟：期间保活，免得 service worker 被回收、结果没人接
    connecting ??= keepAlive(() => connectYouTube(ctx), GOOGLE_OAUTH.interactiveMaxMs).finally(() => (connecting = undefined));
    connecting.then(
      () => {
        sendResponse({ ok: true });
        // 可能是为了接着同步才重新授权的（也可能换了账号：那样它会停下来问你）
        syncCloud({});
      },
      (e: unknown) => sendResponse(toAuthReply(e)),
    );
    return true;
  }
  if (m?.type === CLOUD_MESSAGE) {
    if (!fromExtensionPage(sender)) return false;
    // 开启时可能要在授权窗口里登录、选账号
    keepAlive(() => handleCloudOp(ctx, msg, browserLabel()), GOOGLE_OAUTH.interactiveMaxMs).then(sendResponse, () => sendResponse({ ok: false, error: { kind: 'internal', message: '后台出了意外错误' } }));
    return true;
  }
  if (m?.type === 'tubemuse:watch') {
    if (!fromTrackedSite(sender)) return false;
    void ingestSession(ctx, m.session).then(() => {
      // 观看数据变化后稍后评估一次提醒（合并频繁上报）
      if (reminderTimer) clearTimeout(reminderTimer);
      reminderTimer = setTimeout(() => void checkReminder(ctx).catch(() => undefined), 5_000);
    });
    return false;
  }
  // 多语字幕：视频原声的语言（官方 videos.list，1 unit，有缓存）；字幕文字本身不经过后台
  if (m?.type === MULTICC_MSG.videoLang) {
    if (!fromTrackedSite(sender)) return false;
    multiCcVideoLanguage(ctx, (m as { videoId?: unknown }).videoId).then(sendResponse, () => sendResponse({}));
    return true;
  }
  // 片段录制：录制脚本存好了一个片段，记一笔（只有元数据；视频文件由浏览器存进下载文件夹，不经过这里）。
  // 是哪个站的片段按发消息的页面定（YouTube 播放页、小红书网页版、X 网页版、酷播、Instagram 网页版、抖音网页版、B 站网页版、优酷网页版、腾讯视频网页版、爱奇艺网页版、芒果TV网页版或得到网页版），不信记录里自己写的
  if (m?.type === CLIP_MSG.saved) {
    const site = fromXhsPage(sender) ? 'xhs' : fromXPage(sender) ? 'x' : fromKubbPage(sender) ? 'kubb' : fromIgPage(sender) ? 'ig' : fromDouyinPage(sender) ? 'douyin' : fromBiliPage(sender) ? 'bilibili' : fromYoukuPage(sender) ? 'youku' : fromQqPage(sender) ? 'qq' : fromIqiyiPage(sender) ? 'iqiyi' : fromMgtvPage(sender) ? 'mgtv' : fromDedaoPage(sender) ? 'dedao' : fromTrackedSite(sender) ? 'youtube' : undefined;
    if (!site) return false;
    void recordSavedClip(ctx, (m as { record?: unknown }).record, site).catch(() => undefined);
    return false;
  }
  // 小红书：页面上点了收藏 / 移出 / 加减标签，或收藏的博主的主页上读到了 TA 最新的几条笔记（DECISIONS §97）。
  // 页面内容不可信，校验后写入本机；不向小红书发任何请求
  if (m?.type === XHS_MSG.op) {
    if (!fromXhsPage(sender)) return false;
    applyXhsFromPage(ctx, (m as { op?: unknown }).op).then(sendResponse, () => sendResponse({ ok: false, error: '没有保存：本机存储出错，稍后再试' }));
    return true;
  }
  // B 站（DECISIONS §92）：页面上点了收藏 / 移出 / 加减标签。页面内容不可信，校验后写入本机；不向 B 站发任何请求
  if (m?.type === BILI_MSG.op) {
    if (!fromBiliPage(sender)) return false;
    applyBiliFromPage(ctx, (m as { op?: unknown }).op).then(sendResponse, () => sendResponse({ ok: false, error: '没有保存：本机存储出错，稍后再试' }));
    return true;
  }
  // B 站："接下来播放"列表里视频的发布时间。只在勾选了"显示发布时间"时查：本机记着的直接给，缺的向 B 站公开接口查（只发 BV 号）
  if (m?.type === BILI_MSG.pubdates) {
    if (!fromBiliPage(sender)) return false;
    keepAlive(() => lookupBiliPubdates(ctx, (m as { ids?: unknown }).ids)).then(sendResponse, () => sendResponse({ ok: false, times: {}, error: '查发布时间时出了意外错误' }));
    return true;
  }
  // B 站：视频页右侧分 P 列表里每一 P 的上传时间（x/player/pagelist，只发 BV 号）
  if (m?.type === BILI_MSG.parts) {
    if (!fromBiliPage(sender)) return false;
    keepAlive(() => lookupBiliParts(ctx, (m as { bvid?: unknown }).bvid)).then(sendResponse, () => sendResponse({ ok: false, error: '查分 P 的上传时间时出了意外错误' }));
    return true;
  }
  // 「Muse」页（DECISIONS §115）：Muse 页面上读到的聊天列表、当前聊天的最后一条。页面内容不可信，校验后只记在本机；不向 Muse 发任何请求
  if (m?.type === MUSE_CHATS_MSG.snapshot) {
    if (!fromMusePage(sender)) return false;
    void ingestMuseSnapshot(ctx, (m as { snapshot?: unknown }).snapshot).catch(() => undefined);
    return false;
  }
  // X 上下文解读（DECISIONS §118）：你在 X 时间线上点了某一条帖子的「解读」。页面内容不可信，校验后调一次大模型，三行解读交回那个页面；
  // 只认注入 X 网页版的脚本发来的；不向 X 发任何请求
  if (m?.type === X_CONTEXT_MSG.interpret) {
    if (!fromXPage(sender)) return false;
    keepAlive(() => interpretXPost(ctx, (m as { input?: unknown }).input, { deep: (m as { deep?: unknown }).deep === true })).then(sendResponse, () => sendResponse({ ok: false, message: '解读时出了意外错误', hint: '再点一次试试' }));
    return true;
  }
  // X 作者背景（DECISIONS §124）：解读的第四项。页面脚本只交来这条帖子作者的显示名和 @用户名（帖子内容不经过这里）；本机 7 天内查过就直接用，
  // 没查过才让大模型用服务方自带的联网搜索去查（fresh = 你点了"重查作者背景"，不看本机存着的）。只认注入 X 网页版的脚本发来的；不向 X 发任何请求
  if (m?.type === X_AUTHOR_MSG.lookup) {
    if (!fromXPage(sender)) return false;
    keepAlive(() => lookupXAuthor(ctx, (m as { author?: unknown }).author, (m as { fresh?: unknown }).fresh === true)).then(sendResponse, () => sendResponse({ ok: false, message: '查作者背景时出了意外错误', hint: '再点一次试试' }));
    return true;
  }
  // X 帖子悬停翻译（DECISIONS §134）：用 Chrome 自带的本机翻译，文字不离开这台电脑。Firefox 没有本机翻译，你打开「用大模型译」后
  // 才由后台发给你选的大模型（§142），等回答时要保活。每个标签页只译最新要的那一条，前一条没译完就停下
  if (m?.type === X_TRANSLATE_MSG.translate) {
    const tabId = sender.tab?.id;
    if (!fromXPage(sender) || tabId === undefined) return false;
    const mine = (xTranslateTurns.get(tabId) ?? 0) + 1;
    xTranslateTurns.set(tabId, mine);
    const goOn = () => xTranslateTurns.get(tabId) === mine;
    const work = () => translateXPost(ctx, m as { segments?: unknown; to?: unknown }, goOn);
    (ctx.noLocalTranslator ? keepAlive(work) : work()).then(sendResponse, () => sendResponse({ parts: [] }));
    return true;
  }
  // 浮层里点了"加术语"、填好一条或几条存下（DECISIONS §135、§150）：只存进术语表（本机，随浏览器同步）。只认注入 X 网页版的脚本发来的
  if (m?.type === X_GLOSSARY_MSG.add) {
    if (!fromXPage(sender)) return false;
    addTermsFromTip(ctx, m as { terms?: unknown; to?: unknown }).then(sendResponse, () => sendResponse({ problem: '没存成，再点一次试试' }));
    return true;
  }
  // 浮层里点了「现有术语」（DECISIONS §141）：打开设置页，停在术语表的添加行。和下面的"去设置页"是两个落点
  if (m?.type === X_GLOSSARY_MSG.open) {
    if (!fromXPage(sender)) return false;
    void chrome.tabs.create({ url: chrome.runtime.getURL(`options.html#${X_GLOSSARY_MSG.open}`) });
    sendResponse({ ok: true });
    return false;
  }
  // 疑似俚语（DECISIONS §138）：你点了某个词的「解释」——调一次解读用的大模型。只认注入 X 网页版的脚本发来的
  if (m?.type === X_SLANG_MSG.explain) {
    if (!fromXPage(sender)) return false;
    keepAlive(() => explainXSlang(ctx, m as { word?: unknown; translation?: unknown; to?: unknown; input?: unknown })).then(sendResponse, () => sendResponse({ ok: false, message: '解释时出了意外错误', hint: '再点一次试试' }));
    return true;
  }
  // 你点了「查 UD」：浏览器在旁边开一个标签页看这个词条。网址由后台拼，页面脚本只给词；扩展自己不向那个网站发请求
  if (m?.type === X_SLANG_MSG.lookup) {
    if (!fromXPage(sender)) return false;
    const url = xSlangUrl((m as { word?: unknown }).word);
    if (url) void chrome.tabs.create({ url, ...(sender.tab ? { index: sender.tab.index + 1, windowId: sender.tab.windowId } : {}) });
    return false;
  }
  // 浮层里点了"去设置页"：打开设置页的悬停翻译那一块，带上缺的是哪种语言
  if (m?.type === X_TRANSLATE_MSG.settings) {
    if (!fromXPage(sender)) return false;
    void chrome.tabs.create({ url: chrome.runtime.getURL(`options.html#${X_TRANSLATE_MSG.settings}=${xSourceCode((m as { source?: unknown }).source) ?? ''}`) });
    return false;
  }
  // 小宇宙：收听记录（累计值，可重复上报）
  if (m?.type === XYZ_MSG.listen) {
    if (!fromXyzPage(sender)) return false;
    void ingestXyzListen(ctx, msg).catch(() => undefined);
    return false;
  }
  // 小宇宙：侧边栏要一段音频（快照的波形、导出音频片段）。只读小宇宙 CDN 上的音频
  if (m?.type === XYZ_MSG.window) {
    if (!fromExtensionPage(sender)) return false;
    const r = msg as { audioUrl?: unknown; from?: unknown; to?: unknown };
    if (!isXyzMediaUrl(r.audioUrl, ctx.endpoints.xyzMedia)) {
      sendResponse({ ok: false, message: '这一集的音频不在小宇宙的公开 CDN 上，读不了' });
      return false;
    }
    keepAlive(() => readAudioWindow(ctx, r.audioUrl as string, Number(r.from), Number(r.to))).then(
      (w) => sendResponse({ ok: true, ...w }),
      (e: unknown) => {
        const err = toAppError(e);
        sendResponse({ ok: false, message: err.message, ...(err.hint ? { hint: err.hint } : {}), ...(err.kind === 'xyz_scan' ? { wait: true } : {}) });
      },
    );
    return true;
  }
  // 片段录制状态：在工具栏图标上标出正在录（用快捷键录制时不打开侧边栏也看得见）
  if (m?.type === CLIP_MSG.state) {
    if (!(fromTrackedSite(sender) || fromXhsPage(sender) || fromXPage(sender) || fromKubbPage(sender) || fromIgPage(sender) || fromDouyinPage(sender) || fromBiliPage(sender) || fromYoukuPage(sender) || fromQqPage(sender) || fromIqiyiPage(sender) || fromMgtvPage(sender) || fromDedaoPage(sender)) || sender.tab?.id === undefined) return false;
    showClipBadge(sender.tab.id, (m as { state?: ClipTabState }).state);
    return false;
  }
  // 中文配音（DECISIONS §74）：这个视频有配音时在工具栏图标上标"中"（提示有中文版；开启后变绿）
  if (m?.type === DUB_MSG.badge) {
    if (!fromTrackedSite(sender) || sender.tab?.id === undefined) return false;
    const d = m as { available?: unknown; active?: unknown };
    dubBadges.set(sender.tab.id, { available: d.available === true, active: d.active === true });
    renderBadge(sender.tab.id);
    return false;
  }
  return false;
});

/** 各标签页的片段录制徽标（REC / !）与中文配音徽标（中）：录制的优先，录完再显示"中" */
const clipBadges = new Map<number, { text: string; color: string; title: string }>();
const dubBadges = new Map<number, { available: boolean; active: boolean }>();

/** 正在录：红色 REC；自动暂停中：灰色 REC；录制失败（例如快捷键在不是视频页的页面上按下）：橙色 !；其余不显示 */
function showClipBadge(tabId: number, state: ClipTabState | undefined): void {
  const recording = state?.phase === 'recording';
  const text = recording ? 'REC' : state?.error && state.phase === 'idle' ? '!' : '';
  const color = recording ? (state?.waiting ? '#6d6862' : '#c8364a') : '#c77700';
  const title = recording ? `TubeMuse · 正在录制片段（${state?.status ?? ''}）` : state?.error && state.phase === 'idle' ? `TubeMuse · ${state.error.message}` : 'TubeMuse';
  if (text) clipBadges.set(tabId, { text, color, title });
  else clipBadges.delete(tabId);
  // 后台休眠过、不知道这个标签页有没有配音：问一下那个页面里的配音脚本
  if (!text && !dubBadges.has(tabId)) {
    void chrome.tabs
      .sendMessage(tabId, { type: DUB_MSG.getState })
      .then((s: DubTabState | undefined) => {
        if (s && !dubBadges.has(tabId)) dubBadges.set(tabId, { available: s.available, active: s.active });
      })
      .catch(() => undefined)
      .finally(() => renderBadge(tabId));
    return;
  }
  renderBadge(tabId);
}

function renderBadge(tabId: number): void {
  const clip = clipBadges.get(tabId);
  const dub = dubBadges.get(tabId);
  const shown =
    clip ??
    (dub?.active
      ? { text: '中', color: '#2e7d32', title: 'TubeMuse · 中文配音已开启（在侧边栏「配音」页关闭或调偏移）' }
      : dub?.available
        ? { text: '中', color: '#6d6862', title: 'TubeMuse · 这个视频有中文配音（在侧边栏「配音」页开启）' }
        : { text: '', color: '', title: 'TubeMuse' });
  void chrome.action.setBadgeText({ tabId, text: shown.text }).catch(() => undefined);
  if (shown.text) void chrome.action.setBadgeBackgroundColor({ tabId, color: shown.color }).catch(() => undefined);
  void chrome.action.setTitle({ tabId, title: shown.title }).catch(() => undefined);
}

chrome.tabs.onRemoved.addListener((tabId) => {
  clipBadges.delete(tabId);
  dubBadges.delete(tabId);
  xTranslateTurns.delete(tabId);
});

// 自动字幕：YouTube 播放页里的字幕脚本经长连接送来切好的音频片段，这里转写、翻译后回传。
// 小宇宙：单集页的脚本经另一条长连接要音频、送切好的句子，这里读音频、转写、校对 / 翻译后回传（DECISIONS §72）
chrome.runtime.onConnect.addListener((port) => {
  // 中文配音（DECISIONS §74）：YouTube 页面里的配音脚本要音频，从扩展自己的 IndexedDB 分块读出来交过去（不出本机）
  if (port.name === DUB_PORT) {
    if (!port.sender || !fromTrackedSite(port.sender)) return port.disconnect();
    let open = true;
    port.onDisconnect.addListener(() => (open = false));
    const post = (m: DubPortReply): boolean => {
      if (!open) return false;
      try {
        port.postMessage(m);
        return true;
      } catch {
        open = false;
        return false;
      }
    };
    port.onMessage.addListener((m) => void keepAlive(() => streamDubAudio(ctx, m, post)).catch((e) => post({ type: 'error', message: '读配音文件出错', hint: e instanceof Error ? e.message : String(e) })));
    return;
  }
  // 换声（DECISIONS §103）：页面里的换声脚本一块块送来声音，这里交给这台电脑上的伴随服务认人、换声后回传（声音不出本机）
  if (port.name === VOICE_SWAP_PORT) {
    if (!port.sender || !fromVoiceSwapPage(port.sender)) return port.disconnect();
    let open = true;
    const session = new VoiceSwapSession(ctx, (m: VoicePortReply) => {
      if (!open) return;
      try {
        port.postMessage(m);
      } catch {
        open = false;
      }
    });
    port.onDisconnect.addListener(() => {
      open = false;
      session.close();
    });
    port.onMessage.addListener((m) => session.handle(m));
    return;
  }
  if (port.name === XYZ_PORT) {
    if (!port.sender || !fromXyzPage(port.sender)) return port.disconnect();
    let alive = true;
    port.onDisconnect.addListener(() => (alive = false));
    const handle = xyzSession(ctx, (m) => {
      if (!alive) return;
      try {
        port.postMessage(m);
      } catch {
        alive = false;
      }
    });
    port.onMessage.addListener((m) => void keepAlive(() => handle(m)).catch((e) => console.warn('[TubeMuse] 小宇宙字幕处理失败', e instanceof Error ? e.message : e)));
    return;
  }
  if (port.name !== SUBTITLE_PORT) return;
  if (!port.sender || !fromTrackedSite(port.sender)) return port.disconnect();
  let open = true;
  port.onDisconnect.addListener(() => (open = false));
  const handle = subtitleSession(ctx, (m) => {
    if (!open) return;
    try {
      port.postMessage(m);
    } catch {
      open = false;
    }
  });
  port.onMessage.addListener((m) => void keepAlive(() => handle(m)).catch((e) => console.warn('[TubeMuse] 字幕处理失败', e instanceof Error ? e.message : e)));
});

// ── 故事（DECISIONS §88）：网页右键菜单「TubeMuse：讲讲这个故事」与快捷键 ──
// 两者都是浏览器认可的"你主动调用了扩展"：对你右键 / 按键的那个标签页临时放行一次（activeTab），侧边栏才能读它。
// 先打开侧边栏（必须在用户操作的这一刻调用，前面不能 await），再在 chrome.storage.session 里留话：读哪个标签页。侧边栏读了就删。
// 故事在设置里关掉时，右键菜单项也拿掉。

const STORY_REQUEST_KEY = 'storyRequest';

async function syncStoryMenu(): Promise<void> {
  const enabled = (await stores.settings.read(ctx.kv)).story.enabled;
  await chrome.contextMenus.removeAll();
  if (!enabled) return;
  chrome.contextMenus.create({ id: STORY.menuId, title: 'TubeMuse：讲讲这个故事', contexts: ['page', 'selection', 'link', 'image', 'video'] }, () => void chrome.runtime.lastError);
}

function openStory(tab: chrome.tabs.Tab | undefined): void {
  if (tab?.id === undefined) return;
  if (IS_FIREFOX) {
    const sidebar = (chrome as unknown as { sidebarAction?: { open(): Promise<void> } }).sidebarAction;
    void sidebar?.open().catch((e: unknown) => console.warn('[TubeMuse] 没能打开侧边栏', e instanceof Error ? e.message : e));
  } else {
    void chrome.sidePanel.open({ windowId: tab.windowId }).catch((e: unknown) => console.warn('[TubeMuse] 没能打开侧边栏', e instanceof Error ? e.message : e));
  }
  void chrome.storage.session.set({ [STORY_REQUEST_KEY]: { tabId: tab.id, at: Date.now() } });
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === STORY.menuId) openStory(tab);
});
chrome.runtime.onInstalled.addListener(() => void syncStoryMenu().catch(() => undefined));
chrome.runtime.onStartup.addListener(() => void syncStoryMenu().catch(() => undefined));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  const before = (changes.settings.oldValue as { story?: { enabled?: boolean } } | undefined)?.story?.enabled;
  const after = (changes.settings.newValue as { story?: { enabled?: boolean } } | undefined)?.story?.enabled;
  if (before !== after) void syncStoryMenu().catch(() => undefined);
});

// 快捷键：开关当前标签页这个视频的自动字幕 / 多语字幕 / 开始或停止录制片段（只发给本扩展的内容脚本；
// 不是 YouTube 页面时什么也不做；录制也认小红书、X、酷播、Instagram、抖音和 B 站；Alt+Shift+S 在小宇宙单集页上开关这一集的字幕）
chrome.commands.onCommand.addListener((command, tab) => {
  if (tab?.id === undefined) return;
  if (command === 'toggle-subtitles') void chrome.tabs.sendMessage(tab.id, { type: 'tubemuse:subtitles:toggle' }).catch(() => undefined);
  else if (command === 'toggle-multi-captions') void chrome.tabs.sendMessage(tab.id, { type: MULTICC_MSG.toggle }).catch(() => undefined);
  else if (command === 'toggle-clip-recording') void chrome.tabs.sendMessage(tab.id, { type: CLIP_MSG.toggle }).catch(() => undefined);
  else if (command === 'story-read') openStory(tab);
});

void ensureAlarms();
