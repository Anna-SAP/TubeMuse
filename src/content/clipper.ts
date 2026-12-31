// 注入 YouTube 播放页的视频片段录制脚本（用户 2026-11-01 批准的红线变更，见 DECISIONS §36）；
// 2026-11-04 起也注入小红书网页版，录笔记详情里的视频（用户要求，见 DECISIONS §43）；
// 2026-11-06 起也注入 X 网页版，录帖子里的视频（用户要求，见 DECISIONS §52）；2026-11-10 起首页信息流（x.com/home）上
// 也能录正在播放、开着声音的那个视频，为此只读它所在那一条帖子的链接、作者名和正文（用户批准的红线变更，见 DECISIONS §55）；
// 2026-11-10 起也注入酷播（www.kubb.tv），录播放页 /play/<ID> 里的视频（用户要求，见 DECISIONS §54）；
// 2026-11-10 起也注入 Instagram 网页版，只录首页信息流里正在播放、开着声音的那个视频，逻辑与 X 首页信息流相同（用户要求，见 DECISIONS §56）；
// 2026-11-10 起也注入抖音网页版，录精选页（/jingxuan 及其类目）里打开的那条视频（网址带 ?modal_id=，用户要求，见 DECISIONS §57）；
// 2026-11-11 起搜索结果页（/search/<搜索词>，或 /jingxuan/search/<搜索词> 这种前面带着发起搜索时所在路径的）里点开的视频也录
// （用户要求，页面结构相同，见 DECISIONS §58、§59）；
// 2026-11-11 起也注入 B 站网页版（www.bilibili.com），录页面主播放器里正在看的这个视频：普通视频、番剧影视、课程、播放列表、活动页
// 用的是同一个播放器（用户要求"所有视频"，见 DECISIONS §64）；
// 2026-11-11 起 YouTube Shorts（/shorts/<ID>）也录，录的是 Shorts 播放器（#shorts-player）里的视频，放完一遍就结束（用户要求，见 DECISIONS §66）；
// 2026-11-18 起也注入优酷（v.youku.com），录播放页 /v_show/id_<视频ID>.html 播放器里的视频（用户要求，见 DECISIONS §89）；
// 2026-12-02 起也注入腾讯视频（v.qq.com），录播放页 /x/cover/<专辑ID>/<视频ID>.html、/x/page/<视频ID>.html 播放器里的视频（用户要求，见 DECISIONS §95）；
// 2026-12-12 起也注入爱奇艺（www.iqiyi.com），录播放页 /v_<视频ID>.html 播放器里的视频（用户要求，见 DECISIONS §107）；
// 2026-12-28 起也注入芒果TV（www.mgtv.com），录播放页 /b/<专辑ID>/<视频ID>.html 播放器里的视频（用户要求，见 DECISIONS §153）；
// 2026-12-31 起也注入得到网页版（www.dedao.cn），录网页直播间 /live/detail 里正在直播的画面；直播回放和视频课认得出，但带版权保护，录不了（用户要求，见 DECISIONS §163）：
// 1. 只在你从侧边栏"片段"页或快捷键开始录制后工作：把正在播放的这个视频逐帧画到一块不放进页面的画布上
//    （开启字幕烧录时再叠加播放器里当时显示的字幕，只限 YouTube），声音经 video.captureStream() 取这个视频的音轨，
//    交给浏览器自带的 MediaRecorder 编码。不是麦克风、不是整个标签页；不抓取、不下载这些网站的音视频流。
// 2. 广告（YouTube 认得出；酷播只认得出"不是正片的流、又很短"的片头广告；X 认不出；Instagram 的广告帖子没有帖子链接，不让录；抖音没有片头广告；
//    B 站实测时没碰到片头广告，有的话认不出；优酷认得出片头的贴片广告和正片开头的品牌头条，别的认不出；
//    腾讯视频认得出另用 <video> 放的广告（片头广告是这种），别的认不出；
//    爱奇艺认得出右上角带倒计时的贴片广告（片头广告是这种，和正片用同一个 <video> 放），别的认不出；
//    芒果TV认得出播放器广告层里另用 <video> 放的片头、片中贴片广告，别的认不出；得到实测没碰到广告，有的话认不出）、
//    暂停、缓冲、标签页在后台时自动暂停录制；切到别的视频（小红书：关掉这篇笔记；X：离开这条帖子；酷播：换一部或换一集；
//    Instagram：离开首页；抖音：划到下一条或关掉这条视频；B 站：换一集、换一 P 或连播到下一个视频；优酷、腾讯视频、爱奇艺、芒果TV：换一集或自动播下一集；得到：离开这个直播间，或直播结束、播放器换成回放）时这一段自动结束。
// 3. 录好的片段只在这个页面的内存里；你点"保存"（或开着"停止后直接保存"）时由浏览器存进下载文件夹，
//    之后只把文件名、时间段、大小交给扩展后台记一笔。录制中（或暂停着）点"取消"时这一段直接丢掉：不保存、不下载、不记一笔（见 cancelRecording）。
//    本脚本不发任何网络请求、不改动页面
//    （画布和下载链接都不放进页面），除了自己的下载链接和下面第 5 点里 X 播放器的清晰度菜单，不点击任何东西，构建时自动检查。
// 4. 读取的页面信息只有：播放器状态、页面标题（只用来显示和起文件名）、开启字幕烧录时播放器里当时显示的字幕文字；
//    X、Instagram 首页信息流上另读锁定的视频所在那一条帖子的链接、作者名和正文（显示、起文件名、记下回到帖子的链接），别的帖子不读；
//    抖音另读当前这条视频上的作者昵称和描述（页面标题在划到下一条时不更新，不能用），别的视频不读。
//    B 站只读播放器状态、页面标题和网址：UP 主、简介、评论、弹幕、推荐列表都不读。
//    优酷也只读播放器状态、页面标题和网址，外加播放器广告层里"有没有广告在放"（只看在不在，不读广告内容）：简介、评论、弹幕都不读。
//    腾讯视频同样：播放器状态（含正片的两个 <video> 哪个看得见）、页面标题和网址，外加播放器广告层里"有没有广告的 <video> 在放"（只看在不在）：简介、评论、弹幕都不读。
//    爱奇艺：播放器状态、页面标题和网址，外加页面自己声明的关键词（<meta name="keywords">，只用来给标题补上这一集的名字：
//    电视剧的页面标题只有剧名）和播放器广告层里"有没有广告的倒计时"（只看在不在）：简介、评论、弹幕都不读。
//    芒果TV：播放器状态、页面标题和网址，外加播放器广告层里"有没有广告的 <video> 在放"（只看在不在）：简介、评论、弹幕都不读。
//    得到：播放器状态和网址；直播间另读页面上这场直播自己的标题行（那里的页面标题是全站通用的一句），课节页读页面标题：
//    聊天区、主讲人介绍、直播大纲、课程目录、文稿、留言都不读。
// 5. Capture 截图（用户 2026-11-06 要求，见 DECISIONS §50、§52）：只在你点按钮时，把这一帧按视频的真实尺寸
//    画到不放进页面的画布上，送回侧边栏，在本机编成 PNG 交给浏览器保存（见 DECISIONS §159；这里不保存：从这个页面连续下载，
//    第二次起会被 Chrome 拦下）。不录声音、不带字幕和播放器控件，广告时不截。
//    只在 X 上：截之前把播放器自己的 Quality 切到菜单里最高的一档，截完切回原来那一档（用户 2026-12-31 批准的红线变更，见 DECISIONS §162）。
//    为此只点这个视频的齿轮、Quality 和其中一档，全部在 x-quality.ts 的一处；页面上别的东西一律不点。
// 6. 「问 muse」（用户 2026-11-11 要求，见 DECISIONS §60）：只在你点侧边栏顶部的「问 muse」时，把当前这条视频 / 帖子的
//    链接、标题、作者、正文（或描述）和这一刻的播放位置读一次，交给侧边栏拼成一段文字（咨询包），由你自己粘贴到 Muse。
//    不暂停视频、不改页面、不发网络请求；读的都是当前这一条：第 4 点里已经在读的那些，外加小红书这篇笔记的作者名和正文；
//    X 帖子页的作者和正文来自页面标题。别的帖子、评论、弹幕不读。
// 7. 中文配音（用户 2026-11-13 要求，见 DECISIONS §76）：YouTube 上配音开着时，录下的片段是双语混音——原声按你选的降幅（默认 80%，和你听到的一样）
//    加中文配音。配音的 <audio> 由同一个隔离环境里的配音脚本交过来（core/dub-mix.ts），这里对它调 captureStream()，
//    和对视频做的一样；混音后过一道限幅，免得两路声音叠在一起削波。配音关着时录音和以前完全一样。
// 8. 快进 / 后退（用户 2026-12-17 要求，见 DECISIONS §110）：只在你点「录制片段」卡片里的快进 / 后退、又没在录的时候，
//    把正在看的这个视频的播放位置往前 / 往后改这么多秒（只改 currentTime，和你拖进度条一样）。不暂停、不播放、不点击、不模拟按键；
//    广告期间（认得出的那些）不跳，不替你跳过广告。
// 9. 播放 / 暂停（用户 2026-12-24 要求，见 DECISIONS §129）：只在你点「录制片段」卡片里的「⏸ 暂停 / ▶ 播放」时，
//    对正在看的这个视频调 pause() / play()。不点击、不模拟按键；播放器另外放的广告（优酷的贴片广告、腾讯视频、芒果TV）不碰，那时也不叫正片播放。
//    平时只读它放没放着，告诉侧边栏按钮该写什么。
// 受版权保护（DRM）的视频浏览器不允许录制或截图，本脚本不绕过。

import { CLIPS, DEFAULT_SETTINGS, DUB, MUSE } from '../config/defaults';
import { dubMix, originalMixGain, softLimitCurve } from '../core/dub-mix';
import { MULTICC_LINE_COLORS } from '../core/multi-captions';
import { MUSE_MSG, museItem, museUnavailable, type MuseSnapshot } from '../core/muse';
import { parseXhsUrl, xhsPath } from '../core/xhs';
import {
  CLIP_CAPTURE_PORT,
  CLIP_MSG,
  CLIP_STOP_LABELS,
  CLIP_WAIT_LABELS,
  atVideoEnd,
  captureLateMs,
  captureParts,
  checkCapture,
  checkClipStart,
  dropAlpha,
  checkJump,
  checkPlayback,
  clipJumpTarget,
  clipFileName,
  clipUnavailable,
  decideClip,
  formatTimecode,
  feedPostTitle,
  igProfileName,
  iqiyiFreshSource,
  iqiyiTitle,
  isBiliPage,
  isDedaoPage,
  isDouyinPage,
  isIgHomeUrl,
  isIgPage,
  isIqiyiPage,
  isKubbAd,
  isKubbPage,
  isMgtvPage,
  isQqPage,
  isVideoPlaying,
  isXHomeUrl,
  isXProfileUrl,
  isXPage,
  isYoukuPage,
  layoutBurnIn,
  loopedToStart,
  mgtvAdStage,
  mp4TrackKinds,
  outputSize,
  parseBiliUrl,
  parseDedaoUrl,
  parseDouyinUrl,
  parseIgPostUrl,
  parseClipJump,
  parseIqiyiUrl,
  parseKubbPlayUrl,
  parseMgtvUrl,
  parseQqUrl,
  parseXBroadcastUrl,
  parseXItemUrl,
  parseXStatusUrl,
  parseYoukuUrl,
  pickClipFormat,
  pickFeedVideo,
  pickQqVideo,
  pickXVideo,
  setVideoPlayback,
  titleFromDocumentTitle,
  videoBitrate,
  visibleArea,
  xBroadcastReplaced,
  xBroadcastTitle,
  xPostParts,
  youtubePlayerId,
  type BurnBox,
  type BurnLine,
  type ClipCaptureCaught,
  type ClipCaptureReply,
  type ClipCaptureRequest,
  type ClipFormat,
  type ClipJumpReply,
  type ClipMode,
  type ClipPlaybackReply,
  type ClipRecord,
  type ClipSite,
  type ClipStartRequest,
  type ClipStopReason,
  type ClipTabState,
  type ClipWaitReason,
  type ReadyClipInfo,
} from '../core/clips';
import { videoIdFromUrl } from '../core/watch';
import { IS_FIREFOX } from '../platform';
import { CAPTURE_UNSUPPORTED, captureVideoStream, ownBytes } from './capture-stream';
import { atKnownTop, withTopQuality } from './x-quality';

type ClipSettings = typeof DEFAULT_SETTINGS.clips;

const FONT = '"YouTube Noto", Roboto, "Noto Sans SC", "PingFang SC", "Microsoft YaHei", "Noto Sans JP", sans-serif';

/** 这个页面是哪个站：小红书网页版（xiaohongshu.com / rednote.com）、X 网页版、酷播（www.kubb.tv）、Instagram 网页版、抖音网页版、B 站网页版、优酷（v.youku.com）、腾讯视频（v.qq.com）、爱奇艺（www.iqiyi.com）、芒果TV（www.mgtv.com）、得到（www.dedao.cn）或 YouTube */
const SITE: ClipSite = xhsPath(location.href)
  ? 'xhs'
  : isXPage(location.href)
    ? 'x'
    : isKubbPage(location.href)
      ? 'kubb'
      : isIgPage(location.href)
        ? 'ig'
        : isDouyinPage(location.href)
          ? 'douyin'
          : isBiliPage(location.href)
            ? 'bilibili'
            : isYoukuPage(location.href)
              ? 'youku'
              : isQqPage(location.href)
                ? 'qq'
                : isIqiyiPage(location.href)
                  ? 'iqiyi'
                  : isMgtvPage(location.href)
                    ? 'mgtv'
                    : isDedaoPage(location.href)
                      ? 'dedao'
                      : 'youtube';
/** X 和 Instagram：一页有好几个视频，录的是哪个、属于哪条帖子要从页面上认（见 feedSiteNow） */
const FEED_SITE = SITE === 'x' || SITE === 'ig';

let settings: ClipSettings = { ...DEFAULT_SETTINGS.clips };
let fontScale = DEFAULT_SETTINGS.subtitles.fontScale;

interface Recording {
  id: string;
  mode: ClipMode;
  videoId: string;
  /** 开始录制时的网址（小红书、X、酷播：记下原处的链接，离开之后再保存也对得上）；X、Instagram 首页信息流上是这条帖子的链接 */
  pageUrl: string;
  /** 在首页信息流（X、Instagram）里开录的：网址里没有帖子 ID，换没换视频只看这个元素还在不在、人还在不在首页（见 feedRecordingId） */
  feed: boolean;
  /** 放到结尾会自己从头再放（Instagram、YouTube Shorts）：从结尾跳回开头就算放完了一遍（见 loopedToStart） */
  loops: boolean;
  title?: string;
  start?: number;
  end?: number;
  video: HTMLVideoElement;
  canvas: HTMLCanvasElement;
  g: CanvasRenderingContext2D;
  width: number;
  height: number;
  burn: boolean;
  format: ClipFormat;
  maxSec: number;
  /** 这个视频的音视频流（只取音轨；YouTube 换片源、插广告时会换新音轨，见 connectAudio） */
  source: MediaStream;
  ac: AudioContext;
  dest: MediaStreamAudioDestinationNode;
  audioNodes: Map<string, MediaStreamAudioSourceNode>;
  /** 原声进录音前的音量倍数（配音开着时是你选的降幅对应的倍数，默认 0.8，和你听到的一样；否则 1） */
  origGain: GainNode;
  /** 混进来的中文配音（YouTube 上配音开着时，DECISIONS §76） */
  dub?: { el: HTMLAudioElement; stream: MediaStream; gain: GainNode; node?: MediaStreamAudioSourceNode; trackId?: string };
  /** 第一次混入配音时接上的软限幅（先乘 1/headroom 再过曲线；见 DUB.mixLimiter） */
  limiter?: GainNode;
  /** 这一段里混进过配音 */
  dubbed: boolean;
  canvasTrack: MediaStreamTrack;
  recorder: MediaRecorder;
  /** 录音机等到第一次真正要录时才 start()，见 startRecorder */
  started: boolean;
  /** MP4 文件头已查过（或正在查）有没有声音轨，见 checkMp4Header */
  headerChecked: boolean;
  /** X 的直播/回放页、得到的直播间：第一次真正录到画面时的片源，之后换了就到此为止（见 xBroadcastReplaced） */
  recordedSrc?: string;
  chunks: Blob[];
  bytes: number;
  recordedSec: number;
  lastTick: number;
  userPaused: boolean;
  waiting?: ClipWaitReason;
  /** 录到的第一刻与最后一刻（视频时间），用来给文件起名 */
  mediaFirst?: number;
  mediaLast?: number;
  /** 上一次看到播放进度变化：进度在播放中久不动算卡住（见 CLIPS.stallMs） */
  seenTime: number;
  seenAt: number;
  lastDrawAt: number;
  frameHandle?: number;
  fallbackTimer?: ReturnType<typeof setInterval>;
  burnLines: BurnLine[];
  burnKey: string;
  burnBoxes: BurnBox[];
  stopping?: ClipStopReason;
  errorText?: string;
  errorHint?: string;
  /** 这一段不产出文件（例如注定没有声音） */
  discard?: boolean;
}

interface ReadyClip extends ReadyClipInfo {
  blob: Blob;
  url?: string;
  videoId: string;
  pageUrl: string;
  title?: string;
  mode: ClipMode;
}

let rec: Recording | undefined;
let ready: ReadyClip | undefined;
let lastError: { message: string; hint?: string } | undefined;
let lastState = '';
let timer: ReturnType<typeof setInterval> | undefined;

function alive(): boolean {
  try {
    return !!chrome.runtime?.id;
  } catch {
    return false;
  }
}

/** YouTube 正在看的视频所在的播放器：播放页是 #movie_player，Shorts 是 #shorts-player（Shorts 页面上藏着的 #movie_player 不算，见 youtubePlayerId） */
function playerEl(): HTMLElement | null {
  const id = SITE === 'youtube' ? youtubePlayerId(location.href) : undefined;
  return id ? document.getElementById(id) : null;
}

/** 几个视频里画面最大的那个（藏起来的面积是 0）；一样大时取前面的 */
function largestVideo(all: ArrayLike<HTMLVideoElement>): HTMLVideoElement | null {
  if (all.length <= 1) return all[0] ?? null;
  let best = all[0]!;
  let bestArea = -1;
  for (const v of Array.from(all)) {
    const r = v.getBoundingClientRect();
    if (r.width * r.height > bestArea) {
      bestArea = r.width * r.height;
      best = v;
    }
  }
  return best;
}

/**
 * YouTube 播放器里的视频。播放页沿用第一个 <video>；Shorts 播放器里万一不止一个（播放器换下一条时可能先备好下一个元素，
 * 没有实测到），取画面最大的那个：备着的那个不显示，面积是 0。
 */
function youtubeVideoEl(): HTMLVideoElement | null {
  const player = playerEl();
  if (!player) return null;
  return player.id === 'shorts-player' ? largestVideo(player.querySelectorAll('video')) : player.querySelector('video');
}

/** 小红书笔记详情（单独的页面或弹出的浮层）里播放器的视频；找不到播放器时退而求其次，取笔记里的视频 */
const XHS_PLAYER_VIDEO = '#noteContainer .player-container video, #noteContainer .xgplayer video, .note-container .xgplayer video';
const XHS_ANY_VIDEO = '#noteContainer video, .note-container video';

/** X 帖子页、直播/回放页上你正在看的视频（判断见 pickXVideo） */
function xStatusVideoEl(): HTMLVideoElement | null {
  const all = [...document.querySelectorAll('video')];
  const pick = pickXVideo(
    all.map((v) => ({
      visibleArea: visibleArea(v.getBoundingClientRect(), innerWidth, innerHeight),
      inDialog: !!v.closest('[role="dialog"]'),
      playing: !v.paused && !v.ended,
      started: v.currentTime > 0,
    })),
  );
  return all[pick] ?? null;
}

/** 首页信息流（X、Instagram）里一条帖子的链接、ID 和"作者 - 正文"；作者、正文另外各留一份（「问 muse」分开用） */
interface FeedPost {
  id: string;
  url: string;
  title?: string;
  author?: string;
  text?: string;
}

/** 帖子的链接、作者、正文 → FeedPost（标题是"作者 - 正文"，见 feedPostTitle） */
function feedPost(page: { id: string; url: string }, author: string, text: string): FeedPost {
  const title = feedPostTitle(author, text);
  const [a, t] = [author.replace(/\s+/g, ' ').trim(), text.trim()];
  return { ...page, ...(title ? { title } : {}), ...(a ? { author: a } : {}), ...(t ? { text: t } : {}) };
}

/** 这个页面上现在该录的视频、帖子 ID、帖子链接和标题（X、Instagram）；feed：现在是不是在首页信息流上 */
interface FeedSiteNow {
  feed: boolean;
  video: HTMLVideoElement | null;
  videoId: string | null;
  url?: string;
  title?: string;
  /** 首页信息流上锁定的视频所在的那条帖子 */
  post?: FeedPost;
}

/** 首页信息流里锁定的视频和它所在的帖子（判断见 pickFeedVideo）；离开首页就清掉 */
let feedLock: { video: HTMLVideoElement; post?: FeedPost } | undefined;

/** 帖子上的一段文字：表情是图片时取它的替代文字，换行照算；t.co 短链（X 把媒体和外链都写成这种）和按钮（抖音描述后面的"展开"）不要 */
function postText(el: Element | null | undefined): string {
  let out = '';
  const walk = (n: Node): void => {
    if (n.nodeType === Node.TEXT_NODE) out += n.nodeValue ?? '';
    else if (n instanceof HTMLImageElement) out += n.alt;
    else if (n instanceof HTMLBRElement) out += '\n';
    else if (!(n instanceof HTMLButtonElement) && !(n instanceof HTMLAnchorElement && /^https?:\/\/t\.co\//.test(n.href))) n.childNodes.forEach(walk);
  };
  if (el) walk(el);
  return out;
}

/**
 * 这个视频属于哪条帖子（2026-11-10 实测 x.com/home）：信息流里每条帖子是一个 <article>；帖子自己的链接是包着发布时间
 * <time> 的那个 <a href="/用户/status/ID">。引用的帖子嵌在同一个 <article> 里（一个 role="link" 的块），它的时间不带链接，
 * 所以取到的总是外层这条——视频在被引用的帖子里时，记的也是你在信息流里看到的这一条。广告没有带时间的链接，认不出来。
 * 只读这一条帖子的链接、作者名和正文，别的帖子不读；只用来显示、起文件名、记下回到帖子的链接。
 */
function readXFeedPost(video: HTMLVideoElement): FeedPost | undefined {
  const article = video.closest('article');
  const link = article?.querySelector('a[href*="/status/"] time')?.closest('a');
  const page = link ? parseXStatusUrl(link.href) : undefined;
  if (!article || !page) return undefined;
  // 作者名：第一个 User-Name 里的第一个链接（后面是 @用户名 和时间；引用的帖子另有一个 User-Name，排在后面）
  const author = postText(article.querySelector('[data-testid="User-Name"] a'));
  // 正文：不在引用块里的那一段（外层帖子没有文字时，不拿被引用帖子的文字顶替）
  const body = [...article.querySelectorAll('[data-testid="tweetText"]')].find((t) => {
    const quote = t.closest('[role="link"]');
    return !quote || !article.contains(quote);
  });
  return feedPost(page, author, postText(body));
}

/**
 * Instagram 首页信息流里这个视频属于哪条帖子（2026-11-10 实测 www.instagram.com）：每条帖子是一个 <article>；帖子自己的链接是
 * 包着发布时间 <time> 的那个 <a href="/p/短码/">，广告没有 <time>，认不出来。作者取帖子里第一个指向个人主页的链接（/用户名/）里的用户名。
 * 正文在视频下面：一个 span[dir="auto"] 里套着的 span[dir="auto"]，同一个块里有这位作者的链接（所以别人的评论不算）；
 * 折叠起来的部分（"... 更多"）在另一个元素里，不去点它，只取露出来的这一段。
 * 只读这一条帖子的链接、作者用户名和正文，别的帖子不读；只用来显示、起文件名、记下回到帖子的链接。
 */
function readIgFeedPost(video: HTMLVideoElement): FeedPost | undefined {
  const article = video.closest('article');
  const link = article?.querySelector('a[href] time')?.closest('a');
  const page = link ? parseIgPostUrl(link.href) : undefined;
  if (!article || !page) return undefined;
  const profileOf = (box: Element) => [...box.querySelectorAll<HTMLAnchorElement>('a[href]')].map((a) => igProfileName(a.href)).filter(Boolean);
  const author = profileOf(article)[0] ?? '';
  const body = [...article.querySelectorAll('span[dir="auto"] span[dir="auto"]')].find((s) => {
    if (!(video.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING)) return false;
    // 链接里的（话题、@提及）和按钮里的（"更多"）不是正文本身
    const wrapper = s.closest('a, [role="button"]');
    if (wrapper && article.contains(wrapper)) return false;
    const box = s.parentElement?.closest('span[dir="auto"]')?.parentElement;
    return !!author && !!box && article.contains(box) && profileOf(box).includes(author);
  });
  return feedPost(page, author, postText(body));
}

/**
 * X 直播/回放页上这一场的标题和作者 →"作者 - 标题"（2026-12-31 实测真实的回放页）。只在页面标题认不出来时用（别的界面语言、刚跳进来）。
 * 播放器、标题（<h2>）、作者那一块是同一个盒子里前后挨着的几块，没有任何 X 的标记；聊天在另一栏（<aside>）里，它的标题也是 <h2>。
 * 所以从视频往上走，到第一个"播放器那一块后面还有标题"的盒子为止：标题取第一个 <h2>，作者取第一个有字的主页链接（它前面是头像，图片的替代文字是 @用户名，不算；它后面是 @用户名）。
 * 作者排在标题前面时，那个 <h2> 是别的栏目的，不用。只读这两处；聊天、观看数和别的内容不读。
 */
function readXBroadcast(): string {
  let part: HTMLElement | null = xStatusVideoEl();
  for (; part?.parentElement && part !== document.body; part = part.parentElement) {
    const after: Element[] = [];
    for (let el = part.nextElementSibling; el; el = el.nextElementSibling) after.push(el);
    const all = <T extends Element>(selector: string) => after.flatMap((el) => [...(el.matches(selector) ? [el] : []), ...el.querySelectorAll(selector)] as T[]).filter((el) => !el.closest('aside, [role="complementary"]'));
    const heading = all<HTMLHeadingElement>('h1, h2')[0];
    if (!heading) continue;
    const author = all<HTMLAnchorElement>('a[href]').find((a) => isXProfileUrl(a.href) && !!a.textContent?.trim());
    const own = !author || !!(heading.compareDocumentPosition(author) & Node.DOCUMENT_POSITION_FOLLOWING);
    return feedPostTitle(postText(author), own ? postText(heading) : '');
  }
  return '';
}

/** 首页信息流上现在该录的视频和它的帖子；没有"在播且有声音"的视频（也没有还算数的上一个）时返回 undefined */
function feedTarget(readPost: (video: HTMLVideoElement) => FeedPost | undefined): { video: HTMLVideoElement; post?: FeedPost } | undefined {
  const all = [...document.querySelectorAll('video')];
  const held = feedLock ? all.indexOf(feedLock.video) : -1;
  const video =
    all[
      pickFeedVideo(
        all.map((v, i) => {
          const playing = !v.paused && !v.ended;
          const muted = v.muted || v.volume === 0;
          // 量位置会让页面重新排版：只量用得着的（在播且有声音的、上次锁定的），信息流上平时一个都不用量
          return { playing, muted, visibleArea: (playing && !muted) || i === held ? visibleArea(v.getBoundingClientRect(), innerWidth, innerHeight) : 0 };
        }),
        held,
      )
    ];
  if (!video) {
    feedLock = undefined;
    return undefined;
  }
  if (feedLock?.video !== video) feedLock = { video };
  // 帖子只在锁定时读一次；没读出来（例如帖子还没渲染完）下一轮再读
  if (!feedLock.post) {
    const post = readPost(video);
    if (post) feedLock.post = post;
  }
  return feedLock;
}

/** 首页信息流上：锁定的视频和它所在的帖子 */
function feedNow(readPost: (video: HTMLVideoElement) => FeedPost | undefined): FeedSiteNow {
  const t = feedTarget(readPost);
  return { feed: true, video: t?.video ?? null, videoId: t?.post?.id ?? null, ...(t?.post ? { url: t.post.url, post: t.post } : {}), ...(t?.post?.title ? { title: t.post.title } : {}) };
}

/**
 * X、Instagram 页面上现在该录什么。X：帖子页、直播/回放页看网址和页面标题，首页信息流看锁定的视频所在的帖子，别的页面不找；
 * Instagram：只有首页信息流，别的页面不找。别的站返回 undefined。
 */
function feedSiteNow(): FeedSiteNow | undefined {
  if (SITE === 'x') {
    const page = parseXItemUrl(location.href);
    if (!page && isXHomeUrl(location.href)) return feedNow(readXFeedPost);
    feedLock = undefined;
    return { feed: false, video: page ? xStatusVideoEl() : null, videoId: page?.id ?? null };
  }
  if (SITE === 'ig') {
    if (isIgHomeUrl(location.href)) return feedNow(readIgFeedPost);
    feedLock = undefined;
    return { feed: false, video: null, videoId: null };
  }
  return undefined;
}

/**
 * X、Instagram 录制中：录的这个视频还在页面上、页面还是这条帖子或这场直播（在信息流里开录的：还在首页）时，是它的帖子 ID（直播 ID）；
 * 否则 null，这一段结束
 */
function feedRecordingId(r: Recording): string | null {
  if (!r.video.isConnected) return null;
  if (SITE === 'ig') return isIgHomeUrl(location.href) ? r.videoId : null;
  const page = parseXItemUrl(location.href);
  if (page) return page.id;
  return r.feed && isXHomeUrl(location.href) ? r.videoId : null;
}

/** 现在这个页面是不是 X 的直播/回放页 */
function onXBroadcast(): { id: string; url: string } | undefined {
  return SITE === 'x' ? parseXBroadcastUrl(location.href) : undefined;
}

/**
 * 抖音精选页、搜索结果页里打开的这条视频在页面上的那一块（精选页 2026-11-10 实测，搜索页 2026-11-11 实测，结构相同）：网址带 ?modal_id=<视频ID>；页面上"当前这一条"是
 * [data-e2e="feed-active-video"]，它的 data-e2e-vid 就是这个 ID，里面的 <video> 是正在放的那个。
 * 旁边预先加载着上一条、下一条的 <video>（划走以后也还留在页面上），页面角落另有一个空的，都不在"当前这一条"里。
 * 划到下一条的一瞬间网址和页面可能对不上：对不上时当作还没准备好。不是这种网址时不找。
 */
function douyinItem(): Element | null {
  const page = parseDouyinUrl(location.href);
  const item = page ? document.querySelector('[data-e2e="feed-active-video"]') : null;
  const vid = item?.getAttribute('data-e2e-vid');
  return item && (!vid || vid === page!.id) ? item : null;
}

/**
 * 抖音这条视频的标题：作者昵称（去掉开头的 @）和描述拼成"作者 - 描述"。页面标题不能用：划到下一条时它不更新（2026-11-10 实测）。
 * 只读当前这一条的昵称和描述，别的视频不读；只用来显示和起文件名。
 */
function douyinTitle(): string | undefined {
  const post = douyinPost();
  return post ? feedPostTitle(post.author, post.text) || undefined : undefined;
}

/** 抖音当前这一条视频上的作者昵称（去掉开头的 @）和描述；没有点开的视频时 undefined */
function douyinPost(): { author: string; text: string } | undefined {
  const item = douyinItem();
  if (!item) return undefined;
  return { author: postText(item.querySelector('[data-e2e="feed-video-nickname"]')).trim().replace(/^@/, ''), text: postText(item.querySelector('[data-e2e="video-desc"]')) };
}

/**
 * 酷播播放页上播放器的视频（2026-11-10 实测：<vg-player> 的直接子元素，换片、换集都用同一个）。
 * 页面上另有两个不相干的 <video>：投屏按钮里一个空的、页面角落一个 1×1 的，都不是 <vg-player> 的直接子元素。
 * 不是播放页时不找。
 */
function kubbVideoEl(): HTMLVideoElement | null {
  return parseKubbPlayUrl(location.href) ? document.querySelector<HTMLVideoElement>('vg-player > video') : null;
}

/**
 * B 站页面主播放器里的视频（2026-11-11 实测）：普通视频、番剧影视、播放列表、活动页的播放器都装在 #bilibili-player 里，
 * 课程的装在 #edu-player 里；里面的结构一样，<video> 是 .bpx-player-video-wrap 的直接子元素，换集、换 P、连播都用同一个元素。
 * 鼠标停在推荐列表或首页的封面上时，封面里会多出一个同样结构的小播放器（静音的预览，.v-inline-player /
 * .v-recommend-inline-player）：它不在这两个容器里，所以不会被认成正在看的视频。
 */
const BILI_PLAYER_VIDEO = '#bilibili-player .bpx-player-video-wrap > video, #edu-player .bpx-player-video-wrap > video';

function biliVideoEl(): HTMLVideoElement | null {
  return document.querySelector<HTMLVideoElement>(BILI_PLAYER_VIDEO);
}

/**
 * B 站这个页面上现在这一条的 ID 和种类（见 parseBiliUrl）。视频页、番剧页、课程页看网址；
 * 别的页面（活动页等）网址里认不出是哪个视频，只有找到主播放器时才算数——首页、热门、专栏这些没有播放器的页面不算。
 */
function biliPage(): { id: string; url: string } | undefined {
  const page = parseBiliUrl(location.href);
  return page && (page.kind !== 'page' || biliVideoEl()) ? page : undefined;
}

/**
 * 优酷播放页上播放器的视频（2026-11-18 实测）：#ykPlayer 里 .video-layer 的直接子元素，正片是同源的 blob: 流；
 * 换集、放完自动播下一集都用同一个元素，只换片源。贴片广告另用 .advertise-layer 里的 <video> 放（见 youkuAdShowing），不是它。
 * 不是播放页时不找。
 */
const YOUKU_PLAYER_VIDEO = '#ykPlayer .video-layer > video';

function youkuVideoEl(): HTMLVideoElement | null {
  return parseYoukuUrl(location.href) ? document.querySelector<HTMLVideoElement>(YOUKU_PLAYER_VIDEO) : null;
}

/**
 * 优酷的广告（2026-11-18 实测，两种都认）：
 * - 贴片广告（免费剧集开头一组，每条 15 秒左右，两次实测一共放了约 1 分钟和 2 分钟）：在 #ykPlayer .advertise-layer 里另用 <video> 放（直接给地址的短片），
 *   正片的 <video> 停在开头等着；放完这些 <video> 就从页面上撤掉。预先加载着的下一条是藏着的（不占地方），不算。
 * - 品牌头条（正片开头十来秒处插进来的 15 秒左右的品牌广告，会员剧集试看时也有）：做在正片的流里，和正片是同一个 <video>、
 *   同一条时间线，优酷自己的进度也照走；放的时候播放器在 #youku-advertise 里放一块可点的区域（点了打开广告主的页面），放完就撤掉。
 * 只看这两样在不在，不读广告的内容。暂停时弹出的图片广告在别的层里，不算：暂停下来照样能截图。
 */
function youkuAdShowing(): boolean {
  return !!document.querySelector('#ykPlayer #youku-advertise > *') || youkuPrerollShowing();
}

/** 其中的贴片广告：另用一个 <video> 放，正片停着等 */
function youkuPrerollShowing(): boolean {
  return [...document.querySelectorAll<HTMLVideoElement>('#ykPlayer .advertise-layer video')].some((v) => {
    const r = v.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
}

/**
 * 腾讯视频播放页上放正片的视频（2026-12-02 实测）：播放器是 #player-component，正片的 <video> 是它下面 .txp_videos_container 的直接子元素，
 * 同源的 blob: 流。这样的 <video> 备着两个、轮换着用：在放的那个看得见，另一个藏着（visibility: hidden），换一集就换到另一个上
 * （见 pickQqVideo）。片头广告放的时候正片的 <video> 可能还没放进页面。
 * 页面上别的 <video> 都不是它：广告的在播放器的广告层里（见 qqAdShowing）；页面右下角推荐短片的小播放器、首页和频道页顶上自动播放的预览
 * 不在 #player-component 里。不是播放页时不找。
 */
const QQ_PLAYER_VIDEO = '#player-component > .txp_videos_container > video';

function qqVideoEl(): HTMLVideoElement | null {
  if (!parseQqUrl(location.href)) return null;
  const all = [...document.querySelectorAll<HTMLVideoElement>(QQ_PLAYER_VIDEO)];
  const pick = pickQqVideo(
    all.map((v) => {
      const cs = getComputedStyle(v);
      return { hidden: cs.visibility === 'hidden' || cs.display === 'none', loaded: v.readyState > 0 };
    }),
  );
  return all[pick] ?? null;
}

/**
 * 腾讯视频的广告（2026-12-02 实测，未登录）：片头广告（一条十几到四十几秒）在播放器的广告层 .txp_ad 里另用 <video> 放，
 * 正片的 <video> 停着等（或者还没放进页面）；放完广告层就从页面上撤掉，或者带上 txp_none 藏起来。广告层里的 <video> 也是备着两个，
 * 藏着的那个不算。只看"广告层里有没有看得见的 <video>"，不读广告的内容。
 * 暂停几秒后弹出的"全屏暂停广告"（.txp_full_screen_pause-active，里面也有一个在放的广告 <video>，正片被缩到一边）不在 .txp_ad 里，
 * 不算：暂停下来照样能截图，截的是正片这一帧。所以这里没有写成"播放器里除正片以外还有 <video> 在放就算广告"。
 * 认不出的：新版播放器界面（#player-component 带着 up-host）里广告有时不在 .txp_ad 里、页面上找不到它的 <video>——这时正片停着，
 * 录制等着，广告录不进去；做在正片的流里的广告（实测没碰到）会被当成正片录进去。见 DECISIONS §95。
 */
const QQ_AD_VIDEO = '#player-component .txp_ad:not(.txp_none) video';

function qqAdShowing(): boolean {
  return [...document.querySelectorAll<HTMLVideoElement>(QQ_AD_VIDEO)].some((v) => {
    const r = v.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(v).visibility !== 'hidden';
  });
}

/**
 * 爱奇艺播放页上播放器的视频（2026-12-12 实测，未登录）：播放器是 .iqp-player，<video> 在它的画面层 .iqp-player-videolayer 里，
 * 同源的 blob: 流；换集、放完自动播下一集都用同一个元素，只换片源（网址用 History API 换成那一集的，页面不重新加载）。
 * 片头的贴片广告也是这个 <video> 放的（见 iqiyiAdShowing）。
 * 页面上别的 <video> 都不是它：暂停时弹出的"全屏暂停广告"自己的 <video> 在 .flash-max1 里（也在 .iqp-player 里，但不在画面层里）；
 * <body> 下面另有一个空的（.player_outer_video）；首页、频道页顶上自动播放的预览用的是另一种播放器（.iq-mini-player）。不是播放页时不找。
 */
const IQIYI_PLAYER_VIDEO = '.iqp-player .iqp-player-videolayer video';

function iqiyiVideoEl(): HTMLVideoElement | null {
  return parseIqiyiUrl(location.href) ? document.querySelector<HTMLVideoElement>(IQIYI_PLAYER_VIDEO) : null;
}

/**
 * 爱奇艺的广告（2026-12-12 实测，未登录）：片头的贴片广告一组好几条（实测 30 + 15 + 15 + 30 秒），和正片用同一个 <video> 放，
 * 一条一个片源，两条之间这个 <video> 短暂清空；整组广告期间播放器在广告层 .adUIBox 里放着右上角的倒计时（.countdown-topright，
 * 两条之间也不撤），放完就撤掉、换成正片。只看这个倒计时在不在，不读广告的内容、也不读倒计时的数字。
 * 不拿"广告层里有没有东西"来判断：按播放器脚本的写法，暂停时的普通暂停广告、正片上的角标广告也画在这一层里，那时放的是正片——
 * 暂停下来照样能截图。暂停时弹出的"全屏暂停广告"在 .flash-max1 里，同样不算。
 * 广告的第一帧出来到倒计时出现之间有 0.1 秒左右的空当：片源刚换上来、又是从头放起的那零点几秒先按广告对待（见 iqiyiFreshSource）。
 * 认不出的：不带倒计时的广告（按播放器脚本的写法，有几种贴片广告不显示倒计时）；
 * 做在正片的流里的广告。片中、片尾的贴片广告实测没碰到，按播放器脚本的写法和片头的是同一套倒计时。见 DECISIONS §107。
 */
const IQIYI_AD_COUNTDOWN = '.iqp-player .adUIBox .countdown-topright';
/** 上一次看到这个 <video> 放的是哪个片源、是什么时候看到它换上来的（只用来补上倒计时出来之前的那一小段，见 iqiyiFreshSource） */
let iqiyiSeenSrc: string | undefined;
let iqiyiSrcSince = Number.NEGATIVE_INFINITY;

function iqiyiAdShowing(): boolean {
  const v = iqiyiVideoEl();
  const src = v?.currentSrc ?? '';
  if (src !== iqiyiSeenSrc) {
    // 第一次看到（不知道它已经放了多久）不算"刚换上来"
    iqiyiSrcSince = iqiyiSeenSrc === undefined ? Number.NEGATIVE_INFINITY : performance.now();
    iqiyiSeenSrc = src;
  }
  if (document.querySelector(IQIYI_AD_COUNTDOWN)) return true;
  return !!v && iqiyiFreshSource({ hasSrc: src !== '', sinceMs: performance.now() - iqiyiSrcSince, currentTime: v.currentTime, duration: v.duration });
}

/**
 * 芒果TV播放页上放正片的视频（2026-12-28 实测）：播放器在 #mgtv-player-wrap 里分好几层，正片的 <video> 在内核层 .mango-kernel-layer 里，
 * 同源的 blob: 流；换集、点推荐的短片时网址用 History API 换过去，页面不重新加载。
 * 广告在播放器的广告层里另用自己的 <video> 放（见 mgtvAdShowing）；片头广告放完之前正片可能还没放进页面。不是播放页时不找。
 */
const MGTV_PLAYER_VIDEO = '#mgtv-player-wrap .mango-kernel-layer video';

function mgtvVideoEl(): HTMLVideoElement | null {
  return parseMgtvUrl(location.href) ? document.querySelector<HTMLVideoElement>(MGTV_PLAYER_VIDEO) : null;
}

/**
 * 芒果TV的广告：播放器的广告层分好几类，片头、片中的贴片广告都在"视频类"的那一块（.as_stage-item--video）里另用 <video> 放，
 * 正片停着等，放完这一块就撤掉。暂停时弹出的广告、角标、浮层在别的类里，不算：那时放的（或停着的）是正片，照样能截图。
 * 片中广告前几秒的倒计时（.as_mid-player_timer）也在"视频类"里，但正片还在放，不算（判断见 mgtvAdStage）。只看在不在，不读广告的内容。
 * 2026-12-28 实测时没有等到放起来的广告，这条规则是照播放器自己公开的广告脚本的写法定的，没有对着真的广告核对过。
 * 认不出的：由正片的播放器自己放的广告（脚本里也有这种写法）、做在正片的流里的广告。见 DECISIONS §153。
 */
const MGTV_AD_STAGE = '#mgtv-player-wrap .as_stage-item--video';

function mgtvAdShowing(): boolean {
  return [...document.querySelectorAll(MGTV_AD_STAGE)].some((s) =>
    mgtvAdStage({ shown: s.getClientRects().length > 0, hasVideo: !!s.querySelector('video'), empty: s.childElementCount === 0, countdown: !!s.querySelector('.as_mid-player_timer') }),
  );
}

/** 芒果TV：片头广告放着、正片还没放进页面（不能录的原因照实说是在等广告） */
function prerollOnly(video: HTMLVideoElement | null): boolean {
  return SITE === 'mgtv' && !video && mgtvAdShowing();
}

/**
 * 得到的主播放器里的视频（2026-12-31 实测，直播是当晚跨年演讲正在播时看的）。直播间、课节页各有一个装播放器的容器，里面是同一种播放器
 * （xgplayer，<video> 是 .xgplayer 的直接子元素；直播的那一个带 .xgplayer-is-live，回放和课节的不带），整页只有这一个 <video>：
 * 直播间在 .live-player-wrapper 里，课节页在正文上方的 .article-body-wrap > .common-video 里。
 * 光看 .xgplayer 不行：活动页上的宣传短片用的也是同一种播放器、同样的类名。所以先按网址认出是哪种页面，再只在那个容器里找；
 * 直播间里没开播时容器里只有封面图，没有 <video>；到点后页面不刷新，自己换成播放器。切清晰度还是同一个 <video>、同一个片源，不打断录制。
 * 不是这两种页面时不找。
 */
const DEDAO_PLAYER_VIDEO = { live: '.live-player-wrapper .xgplayer > video', lesson: '.article-body-wrap > .common-video .xgplayer > video' } as const;

function dedaoVideoEl(): HTMLVideoElement | null {
  const page = parseDedaoUrl(location.href);
  return page ? document.querySelector<HTMLVideoElement>(DEDAO_PLAYER_VIDEO[page.kind]) : null;
}

/** 得到的直播间里这场直播自己的标题行（页面标题是全站通用的一句，用不了）；只读这一个元素，聊天区、主讲人、大纲都不读 */
const DEDAO_LIVE_TITLE = '.live-header-module .live-title';

function dedaoLiveTitle(): string {
  return (document.querySelector(DEDAO_LIVE_TITLE)?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** 现在这个页面是不是同一个网址下视频会被换掉的那种（X 的直播/回放页，得到的直播间：直播结束后换成回放），是的话给出这一场的 ID */
function liveRoomId(): string | undefined {
  const dedao = SITE === 'dedao' ? parseDedaoUrl(location.href) : undefined;
  return dedao?.kind === 'live' ? dedao.id : onXBroadcast()?.id;
}

function videoEl(): HTMLVideoElement | null {
  if (SITE === 'youtube') return youtubeVideoEl();
  const now = feedSiteNow();
  if (now) return now.video;
  if (SITE === 'kubb') return kubbVideoEl();
  if (SITE === 'bilibili') return biliVideoEl();
  if (SITE === 'youku') return youkuVideoEl();
  if (SITE === 'qq') return qqVideoEl();
  if (SITE === 'iqiyi') return iqiyiVideoEl();
  if (SITE === 'mgtv') return mgtvVideoEl();
  if (SITE === 'dedao') return dedaoVideoEl();
  if (SITE === 'douyin') return douyinItem()?.querySelector('video') ?? null;
  let all = document.querySelectorAll<HTMLVideoElement>(XHS_PLAYER_VIDEO);
  if (!all.length) all = document.querySelectorAll<HTMLVideoElement>(XHS_ANY_VIDEO);
  // 不止一个：取画面最大的那个
  return largestVideo(all);
}

/**
 * 录的这个 <video> 还是不是播放器现在用的那个：换了一个元素算换了视频。
 * 腾讯视频例外一种情况：正片的两个 <video> 一时都藏着（没有哪个看得见）不算换了——录的这个还在页面上、也没有换到另一个上，
 * 这一段不该就此结束；换到另一个 <video> 上（换集时是这样，网址也跟着变）才算。
 */
function stillThisVideo(v: HTMLVideoElement): boolean {
  const now = videoEl();
  return now === v || (SITE === 'qq' && !now && v.isConnected);
}

function adShowing(): boolean {
  if (SITE === 'youku') return youkuAdShowing();
  if (SITE === 'qq') return qqAdShowing();
  if (SITE === 'iqiyi') return iqiyiAdShowing();
  if (SITE === 'mgtv') return mgtvAdShowing();
  if (SITE === 'kubb') {
    // 广告和正片用同一个 <video> 放，看它现在放的是什么（判断见 isKubbAd）
    const v = rec?.video ?? kubbVideoEl();
    return !!v && isKubbAd(v.currentSrc, v.duration);
  }
  const p = playerEl();
  return !!p && (p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting'));
}

/** 正在放的广告是播放器另用一个 <video> 放的、正片停着等（优酷的贴片广告、腾讯视频、芒果TV）；别的站的广告和正片是同一个 <video> */
function adInOtherVideo(): boolean {
  if (SITE === 'mgtv') return mgtvAdShowing();
  return SITE === 'youku' ? youkuPrerollShowing() : SITE === 'qq' && qqAdShowing();
}

/**
 * YouTube 的视频 ID（Shorts 的也是，shorts 为 true）；小红书的笔记 ID（网址是笔记详情时）；X 的帖子 ID（网址是帖子页时）或直播 ID（网址是直播/回放页时；首页信息流上是锁定的视频所在的帖子）；
 * 酷播的影片 ID（网址是播放页时，剧集带分集 ID）；Instagram 的帖子短码（首页信息流上锁定的视频所在的帖子）；
 * 抖音的视频 ID（网址里的 modal_id）；B 站的 BV 号（分 P 带第几 P）、番剧或课程的 ep / ss 号，别的带播放器的页面用路径（见 biliPage）；
 * 优酷的视频 ID（网址是播放页时，见 parseYoukuUrl）；腾讯视频的视频 ID（网址是播放页时，见 parseQqUrl）；
 * 爱奇艺的视频 ID（网址是播放页时，见 parseIqiyiUrl）；芒果TV的视频 ID（网址是播放页时，见 parseMgtvUrl）；
 * 得到的直播 ID 或课节 ID（网址是直播间、课节页时，见 parseDedaoUrl）
 */
function currentIds(): { videoId: string | null; shorts: boolean } {
  if (SITE === 'youtube') return videoIdFromUrl(location.href);
  const now = feedSiteNow();
  if (now) return { videoId: now.videoId, shorts: false };
  if (SITE === 'kubb') return { videoId: parseKubbPlayUrl(location.href)?.id ?? null, shorts: false };
  if (SITE === 'douyin') return { videoId: parseDouyinUrl(location.href)?.id ?? null, shorts: false };
  if (SITE === 'bilibili') return { videoId: biliPage()?.id ?? null, shorts: false };
  if (SITE === 'youku') return { videoId: parseYoukuUrl(location.href)?.id ?? null, shorts: false };
  if (SITE === 'qq') return { videoId: parseQqUrl(location.href)?.id ?? null, shorts: false };
  if (SITE === 'iqiyi') return { videoId: parseIqiyiUrl(location.href)?.id ?? null, shorts: false };
  if (SITE === 'mgtv') return { videoId: parseMgtvUrl(location.href)?.id ?? null, shorts: false };
  if (SITE === 'dedao') return { videoId: parseDedaoUrl(location.href)?.id ?? null, shorts: false };
  const link = parseXhsUrl(location.href);
  return { videoId: link?.kind === 'note' ? link.noteId : null, shorts: false };
}

function pageTitle(): string | undefined {
  // 首页信息流（X、Instagram）：页面标题只是"主页 / X""Instagram"，标题来自锁定的视频所在的帖子
  const now = feedSiteNow();
  if (now?.feed) return now.title;
  // X 的直播/回放页：页面标题认不出来（别的界面语言、刚从别的页面跳进来）时读页面上这一场自己的标题和作者；再没有就用直播 ID 起名
  if (onXBroadcast()) return xBroadcastTitle(document.title || '') || readXBroadcast() || undefined;
  if (SITE === 'douyin') return douyinTitle();
  if (SITE === 'dedao' && liveRoomId()) return dedaoLiveTitle() || undefined;
  // 爱奇艺：电视剧的页面标题只有剧名，这一集的名字在页面自己声明的关键词里（见 iqiyiTitle）；只读这一个 <meta>
  if (SITE === 'iqiyi') return iqiyiTitle(document.title || '', document.querySelector('meta[name="keywords"]')?.getAttribute('content') ?? '') || undefined;
  const t = titleFromDocumentTitle(document.title || '', SITE);
  return t && !/^(?:YouTube|小红书|rednote|酷播|bilibili|哔哩哔哩|优酷|腾讯视频)$/i.test(t) ? t : undefined;
}

/** 回到原处的链接：首页信息流（X、Instagram）上是这条帖子的链接（网址只是首页），别处就是网址 */
function sourceUrl(): string {
  return feedSiteNow()?.url ?? location.href;
}

/** 现在是不是在 X 或 Instagram 的首页信息流上（不能录时的说法不同，见 clipUnavailable） */
function onFeed(): boolean {
  return (SITE === 'x' && isXHomeUrl(location.href)) || (SITE === 'ig' && isIgHomeUrl(location.href));
}

/** 受版权保护的视频：录制和截图都不做，不绕过 */
function drmProtected(v: HTMLVideoElement): boolean {
  return !!(v as HTMLVideoElement & { mediaKeys?: unknown }).mediaKeys;
}

/**
 * 画面读得到吗：来自别的网站、又没有放行的视频，画到画布上会被浏览器标为"不可读"，录不了。
 * YouTube、小红书、X、酷播、B 站、优酷、腾讯视频、爱奇艺、芒果TV、得到的视频现在都是同源的 blob: 流；X 的动图（GIF）例外，直接从 video.twimg.com 加载。
 */
function framesReadable(v: HTMLVideoElement): boolean {
  try {
    const c = document.createElement('canvas');
    c.width = 1;
    c.height = 1;
    const g = c.getContext('2d');
    g?.drawImage(v, 0, 0, 1, 1);
    g?.getImageData(0, 0, 1, 1);
    return true;
  } catch {
    return false;
  }
}

const DRM_BLOCKED = '这个视频受版权保护（DRM），浏览器不允许录制';
const DRM_HINT = '付费电影、部分音乐视频等受保护的内容录不了；TubeMuse 不会绕过这项保护';
const DEDAO_DRM_HINT = '实测的得到直播回放和视频课（免费课也是）都带这项保护，录不了、也截不了图；TubeMuse 不会绕过。没有加密的直播，正在播的时候可以录';
const drmHint = () => (SITE === 'dedao' ? DEDAO_DRM_HINT : DRM_HINT);
const UNREADABLE = '浏览器不允许读取这个视频的画面：视频来自别的网站，没有放行';
const X_GIF_NOTE = 'X 的动图（GIF）是这样，普通视频不受影响';

function fail(message: string, hint?: string): void {
  lastError = { message, ...(hint ? { hint } : {}) };
}

// ── 画面 ──

/** 播放器里当时显示的字幕：YouTube 原生字幕在上，其次 TubeMuse 的配音字幕、多语字幕，TubeMuse 自动字幕（原文、译文）在下 */
function readBurnLines(): BurnLine[] {
  const player = playerEl();
  if (!player) return [];
  const out: BurnLine[] = [];
  for (const win of player.querySelectorAll<HTMLElement>('.caption-window')) {
    if (win.offsetParent === null) continue;
    const lines = [...win.querySelectorAll('.caption-visual-line')].map((l) => l.textContent?.trim() ?? '').filter(Boolean);
    if (!lines.length) {
      const t = win.textContent?.trim();
      if (t) lines.push(t);
    }
    for (const text of lines) out.push({ text, tone: 'source' });
  }
  // 配音字幕（DECISIONS §86；同一扩展，shadow root 是 open）：配音此刻说到的那一句，文字颜色与播放器里一致；它叠在另两层上面
  const dubLine = player.querySelector('[data-tubemuse="dubsubs"]')?.shadowRoot?.querySelector<HTMLElement>('.wrap:not([hidden]) .line');
  if (dubLine) {
    const color = dubLine.style.color;
    for (const text of (dubLine.textContent ?? '').split('\n')) if (text.trim()) out.push({ text: text.trim(), tone: 'source', ...(color ? { color } : {}) });
  }
  // 多语字幕（同一扩展，shadow root 是 open）：一种语言一行，颜色与播放器里一致；它叠在自动字幕层上面
  const cc = player.querySelector('[data-tubemuse="multicc"]')?.shadowRoot?.querySelector<HTMLElement>('.wrap');
  if (cc && !cc.hidden) {
    for (const l of cc.querySelectorAll<HTMLElement>('.line')) {
      const text = l.hidden ? '' : (l.querySelector('.tx')?.textContent?.trim() ?? '');
      const i = Number(/\bl(\d)\b/.exec(l.className)?.[1] ?? 0);
      if (text) out.push({ text, tone: i ? 'translation' : 'source', color: MULTICC_LINE_COLORS[i] ?? MULTICC_LINE_COLORS[0] });
    }
  }
  const root = player.querySelector('[data-tubemuse="subtitles"]')?.shadowRoot;
  const wrap = root?.querySelector<HTMLElement>('.wrap');
  if (wrap && !wrap.hidden) {
    const src = root!.querySelector('.src')?.textContent?.trim();
    const tr = root!.querySelector('.tr')?.textContent?.trim();
    if (src) out.push({ text: src, tone: 'source' });
    if (tr) out.push({ text: tr, tone: 'translation' });
  }
  return out;
}

function measureWith(g: CanvasRenderingContext2D) {
  return (text: string, fontPx: number) => {
    g.font = `500 ${fontPx}px ${FONT}`;
    return g.measureText(text).width;
  };
}

function updateBurn(r: Recording): void {
  if (!r.burn) return;
  const lines = readBurnLines();
  const key = JSON.stringify(lines);
  if (key === r.burnKey) return;
  r.burnKey = key;
  r.burnLines = lines;
  r.burnBoxes = layoutBurnIn(lines, { width: r.width, height: r.height, fontScale, measure: measureWith(r.g) });
}

function drawCaptions(r: Recording): void {
  const g = r.g;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  for (const b of r.burnBoxes) {
    g.fillStyle = 'rgba(8, 8, 8, 0.72)';
    g.beginPath();
    g.roundRect(b.x, b.y, b.w, b.h, b.fontPx * 0.2);
    g.fill();
    g.font = `500 ${b.fontPx}px ${FONT}`;
    g.fillStyle = b.color ?? (b.tone === 'translation' ? '#ffe7a3' : '#ffffff');
    g.fillText(b.text, b.cx, b.cy);
  }
}

function drawFrame(r: Recording): void {
  const v = r.video;
  const g = r.g;
  // 广告期间录制是暂停的，也不画广告画面：画布停在广告前的最后一帧
  if (adShowing()) return;
  if (v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
    const scale = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
    const w = v.videoWidth * scale;
    const h = v.videoHeight * scale;
    if (w < r.width - 0.5 || h < r.height - 0.5) {
      g.fillStyle = '#000';
      g.fillRect(0, 0, r.width, r.height);
    }
    g.drawImage(v, (r.width - w) / 2, (r.height - h) / 2, w, h);
  } else {
    g.fillStyle = '#000';
    g.fillRect(0, 0, r.width, r.height);
  }
  if (r.burn) drawCaptions(r);
  r.lastDrawAt = performance.now();
}

/** 跟着视频的每一帧画；浏览器不回调时（例如窗口被遮住但仍算可见）由定时器补画 */
function startFrames(r: Recording): void {
  const interval = 1000 / CLIPS.fps;
  const onFrame = (_now: number, meta: VideoFrameCallbackMetadata) => {
    if (rec !== r || r.stopping) return;
    // 画布按 30fps 输出：60fps 的视频隔一帧画一次就够；留出余量，30fps 的视频每帧都画
    if (performance.now() - r.lastDrawAt >= interval * 0.75) drawFrame(r);
    // 时间段：按帧判断终点，比每 100 毫秒一次的检查更准
    if (r.mode === 'range' && r.end !== undefined && r.recordedSec > 0 && meta.mediaTime >= r.end && !adShowing()) return stopRecording('range-end');
    r.frameHandle = r.video.requestVideoFrameCallback(onFrame);
  };
  r.frameHandle = r.video.requestVideoFrameCallback(onFrame);
  r.fallbackTimer = setInterval(() => {
    if (rec === r && !r.stopping && performance.now() - r.lastDrawAt > interval * 2.5) drawFrame(r);
  }, interval);
}

// ── 声音 ──

/** 把这个视频当前的音轨接进录音；YouTube 换片源（例如广告前后）时音轨会换新的，再接一次 */
function connectAudio(r: Recording): void {
  for (const track of r.source.getAudioTracks()) {
    if (r.audioNodes.has(track.id) || track.readyState === 'ended') continue;
    const node = r.ac.createMediaStreamSource(new MediaStream([track]));
    node.connect(r.origGain);
    r.audioNodes.set(track.id, node);
  }
  for (const [id, node] of r.audioNodes) {
    if (r.source.getAudioTracks().some((t) => t.id === id && t.readyState !== 'ended')) continue;
    node.disconnect();
    r.audioNodes.delete(id);
  }
  // 画面另外从画布取：这个流里的画面轨用不到，停掉不占资源
  for (const t of r.source.getVideoTracks()) t.stop();
}

/**
 * 中文配音（DECISIONS §76）：YouTube 上配音开着、已载入时，把配音的声音接进录音，原声按配音脚本此刻的倍数（降着时是你选的降幅，默认 0.8）。
 * 每一轮都看一次：录制中途开 / 关配音、换文件、配音换了音轨都跟着变。配音关着时什么也不接，录音和以前一样
 */
function connectDub(r: Recording): void {
  const mix = SITE === 'youtube' ? dubMix() : undefined;
  const el = mix?.audio();
  if (r.dub && r.dub.el !== el) dropDub(r);
  if (el && !r.dub) {
    const got = captureVideoStream(el);
    if (got.ok) {
      const gain = r.ac.createGain();
      if (!r.limiter) {
        // 第一次混入配音：原声和配音一起过软限幅再进录音（满幅以下原样不动，只压住叠出来的峰值）
        const p = DUB.mixLimiter;
        const pre = r.ac.createGain();
        pre.gain.value = 1 / p.headroom;
        const shaper = r.ac.createWaveShaper();
        shaper.curve = softLimitCurve(p.points, p.knee, p.headroom);
        r.origGain.disconnect();
        r.origGain.connect(pre);
        pre.connect(shaper);
        shaper.connect(r.dest);
        r.limiter = pre;
      }
      gain.connect(r.limiter);
      r.dub = { el, stream: got.stream, gain };
    }
  }
  if (r.dub) {
    // 配音的音轨：刚开始取时可能还没有；配音换了片源时旧的会结束，换成新的
    const track = r.dub.stream.getAudioTracks().find((t) => t.readyState !== 'ended');
    if (track && track.id !== r.dub.trackId) {
      r.dub.node?.disconnect();
      r.dub.node = r.ac.createMediaStreamSource(new MediaStream([track]));
      r.dub.node.connect(r.dub.gain);
      r.dub.trackId = track.id;
      r.dubbed = true;
    }
  }
  const g = el ? originalMixGain(mix?.originalGain()) : 1;
  if (Math.abs(r.origGain.gain.value - g) > 1e-3) r.origGain.gain.setTargetAtTime(g, r.ac.currentTime, DUB.mixRampSec);
}

function dropDub(r: Recording): void {
  if (!r.dub) return;
  r.dub.node?.disconnect();
  r.dub.gain.disconnect();
  r.dub.stream.getTracks().forEach((t) => t.stop());
  r.dub = undefined;
}

// ── 开始 / 结束 ──

function randomId(): string {
  const a = crypto.getRandomValues(new Uint32Array(2));
  return `clip_${Date.now().toString(36)}${a[0]!.toString(36)}${a[1]!.toString(36)}`.slice(0, 32);
}

async function startRecording(req: ClipStartRequest): Promise<void> {
  lastError = undefined;
  const video = videoEl();
  const { videoId, shorts } = currentIds();
  const maxSec = Math.round(Math.max(1, settings.maxMinutes) * 60);
  // Instagram 和 YouTube Shorts 的视频放到结尾会自己从头再放
  const loops = SITE === 'ig' || shorts;
  const ad = adShowing();
  const problem = checkClipStart(req, {
    site: SITE,
    feed: onFeed(),
    enabled: settings.enabled,
    videoId,
    hasVideo: !!video,
    prerollOnly: prerollOnly(video),
    busy: !!rec,
    // 广告和正片用同一个 <video> 放的站（YouTube、酷播、爱奇艺）：广告时读到的时长、"播完"都是广告的，不拿它们去量你填的时间段、
    // 也不说"视频已经播完了"（时长未知时不限制起点）；按时间段截取由下面那句说"正在播广告"，自由录制等广告放完
    duration: ad ? Number.NaN : (video?.duration ?? 0),
    currentTime: video?.currentTime ?? 0,
    // 停在最后一帧也算播完（小红书的播放器不报"播完"）；循环播放的不算：X 的动图只有一两秒，一多半时间都离结尾很近；
    // Instagram、YouTube Shorts 的视频放到结尾自己跳回开头接着放，也不算
    ended: !!video && !ad && !video.loop && !loops && (video.ended || atVideoEnd(video.currentTime, video.duration)),
    maxSec,
  });
  if (problem || !video || !videoId) return fail(problem ?? '没找到播放器里的视频');
  // 跳到起点会改动广告的播放进度：等广告结束再截取
  if (req.mode === 'range' && ad) return fail('正在播广告：广告结束后再开始截取');
  if (drmProtected(video)) return fail(DRM_BLOCKED, drmHint());
  if (!framesReadable(video)) {
    return fail(UNREADABLE, `${SITE === 'x' ? `${X_GIF_NOTE}。` : ''}这种视频录不了；TubeMuse 不会绕过这项限制`);
  }
  const format = pickClipFormat((m) => MediaRecorder.isTypeSupported(m));
  if (!format) return fail('这个浏览器不支持录制视频（MediaRecorder 不支持 MP4 或 WebM）', '请用最新版 Google Chrome 或 Firefox');

  const got = captureVideoStream(video);
  if (!got.ok) return got.reason === 'unsupported' ? fail(`${CAPTURE_UNSUPPORTED}，没法录`, '升级浏览器后刷新页面') : fail('浏览器不允许录制这个视频（可能受版权保护）');
  const source = got.stream;
  let ac: AudioContext;
  try {
    // Chrome：采样率固定 48 kHz，不跟着输出设备走：蓝牙耳机通话模式的 16 kHz，AAC 编码器不接受（见 CLIPS.audioSampleRate）。
    // Firefox：用默认采样率（跟着它的音频图走）。Firefox 不会把视频的音轨重采样进另一个采样率的 AudioContext——
    // 设备是 44.1 kHz 时固定 48 kHz，录下的声音慢约 9%、音调偏低，越录越和画面对不上（2026-11-13 Firefox 161 实测，DECISIONS §76）。
    // Firefox 只录 WebM（Opus），编码器自己接受各种采样率，没有 Chrome 那个 AAC 的限制
    ac = IS_FIREFOX ? new AudioContext() : new AudioContext({ sampleRate: CLIPS.audioSampleRate });
  } catch (e) {
    source.getTracks().forEach((t) => t.stop());
    return fail(`浏览器没能准备录音：${e instanceof Error ? e.message : String(e)}`);
  }
  // 页面还没被点过时 resume() 不报错也不返回：等一小会儿就往下走，由下面的判断告诉你怎么办
  if (ac.state === 'suspended') await Promise.race([ac.resume().catch(() => undefined), new Promise((done) => setTimeout(done, CLIPS.audioResumeMs))]);
  if (ac.state === 'suspended') {
    source.getTracks().forEach((t) => t.stop());
    void ac.close();
    return fail('浏览器还没允许这个页面处理声音', '在视频画面上点一下（暂停再播放也行），再开始录制');
  }
  const size = outputSize(video.videoWidth, video.videoHeight);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const g = canvas.getContext('2d', { alpha: false });
  if (!g) {
    source.getTracks().forEach((t) => t.stop());
    void ac.close();
    return fail('浏览器没能创建画布，无法录制');
  }
  const dest = ac.createMediaStreamDestination();
  const origGain = ac.createGain();
  origGain.connect(dest);
  const canvasTrack = canvas.captureStream(CLIPS.fps).getVideoTracks()[0];
  const audioTrack = dest.stream.getAudioTracks()[0];
  if (!canvasTrack || !audioTrack) {
    source.getTracks().forEach((t) => t.stop());
    void ac.close();
    return fail('浏览器没能准备录制用的画面或声音');
  }
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(new MediaStream([canvasTrack, audioTrack]), {
      mimeType: format.mimeType,
      videoBitsPerSecond: videoBitrate(size.height),
      audioBitsPerSecond: CLIPS.audioBitrate,
    });
  } catch (e) {
    canvasTrack.stop();
    source.getTracks().forEach((t) => t.stop());
    void ac.close();
    return fail(`浏览器没能开始录制：${e instanceof Error ? e.message : String(e)}`);
  }
  const title = pageTitle();
  const r: Recording = {
    id: randomId(),
    mode: req.mode,
    videoId,
    pageUrl: sourceUrl(),
    feed: onFeed(),
    loops,
    ...(title ? { title } : {}),
    ...(req.mode === 'range' ? { start: req.start!, end: req.end! } : {}),
    video,
    canvas,
    g,
    width: size.width,
    height: size.height,
    // 小红书的视频没有单独的字幕层（字幕若有，是做在画面里的，会原样录下）；X、酷播、B 站、优酷、腾讯视频、爱奇艺、芒果TV、得到播放器里的字幕不读。
    // YouTube Shorts 上读的是 Shorts 播放器里的原生字幕和 TubeMuse 多语字幕（自动字幕不在 Shorts 上显示）
    burn: SITE === 'youtube' && settings.burnSubtitles,
    format,
    maxSec,
    source,
    ac,
    dest,
    audioNodes: new Map(),
    origGain,
    dubbed: false,
    canvasTrack,
    recorder,
    started: false,
    headerChecked: false,
    chunks: [],
    bytes: 0,
    recordedSec: 0,
    lastTick: performance.now(),
    userPaused: false,
    seenTime: video.currentTime,
    seenAt: performance.now(),
    lastDrawAt: 0,
    burnLines: [],
    burnKey: '',
    burnBoxes: [],
  };
  connectAudio(r);
  connectDub(r);
  source.addEventListener('addtrack', () => rec === r && connectAudio(r));
  source.addEventListener('removetrack', () => rec === r && connectAudio(r));
  recorder.ondataavailable = (e) => {
    if (!e.data.size) return;
    r.chunks.push(e.data);
    r.bytes += e.data.size;
    if (r.format.ext === 'mp4' && !r.headerChecked) void checkMp4Header(r);
  };
  recorder.onerror = (e) => {
    const err = (e as Event & { error?: DOMException }).error;
    r.errorText = err?.message || err?.name || '未知错误';
    if (!r.stopping) r.stopping = 'error';
  };
  recorder.onstop = () => finish(r);
  rec = r;
  updateBurn(r);
  drawFrame(r);
  startFrames(r);
  if (req.mode === 'range') {
    video.currentTime = req.start!;
    if (video.paused) void video.play().catch(() => undefined);
  }
  // 录音机先不开始，由下一轮判断该不该录（例如广告中、正在跳到起点），第一次该录时才 start()
  r.waiting = 'seeking';
  tick();
}

/**
 * 第一次真正要录时才开始录音机。不能先 start() 再暂停着等：Chrome 的 MP4 封装按时间戳排队，开头暂停多久，
 * 声音就排在画面后面多久；文件头随第一个分片（约 101 帧）写出，开头的暂停长过一个分片时，那时还没有声音，
 * 文件头里就没有声音轨——声音数据虽在文件里，播放器却读不到（2026-11-02 实测 Chrome 156，见 DECISIONS §39）。
 * 开始之后的暂停（广告、你按暂停）没有这个问题：文件头已经带着两条轨写出了。
 */
/**
 * 真正开始录之前（一帧都还没录），把画布改成现在这个视频的尺寸：点开始的时候放的可能是广告（YouTube、酷播、爱奇艺的广告和正片
 * 用同一个 <video>，广告多半是 16:9），或者视频还没载入（读不到尺寸，先用的是默认尺寸）——等正片出来才知道它多大。
 * 不改的话正片会被缩进开始那一刻的画布里，四周带黑边。开始录以后就不再改（画面尺寸中途变了的文件有的播放器放不了）。
 * 返回这一次改没改：改了的话这一轮先不开始，等画布把新尺寸的画面送到录制器——马上开始的话，文件的第一帧还是旧尺寸的
 * （2026-12-12 在真实的爱奇艺页面上实测：第一帧 1280×720，后面才是 1280×544）。
 */
function fitCanvasToVideo(r: Recording): boolean {
  const v = r.video;
  if (!(v.videoWidth > 0) || !(v.videoHeight > 0)) return false;
  const size = outputSize(v.videoWidth, v.videoHeight);
  if (size.width === r.width && size.height === r.height) return false;
  r.canvas.width = size.width;
  r.canvas.height = size.height;
  r.width = size.width;
  r.height = size.height;
  // 改尺寸会清空画布：马上画上这一帧
  drawFrame(r);
  return true;
}

function startRecorder(r: Recording): void {
  r.started = true;
  try {
    r.recorder.start(CLIPS.timesliceMs);
  } catch (e) {
    r.errorText = e instanceof Error ? e.message : String(e);
    stopRecording('error');
  }
}

/** MP4 文件头一写出就查有没有声音轨：没有的话这一段注定没声音，立刻停下告诉你，不产出静默的无声文件 */
async function checkMp4Header(r: Recording): Promise<void> {
  r.headerChecked = true;
  let kinds: string[] | undefined;
  try {
    kinds = mp4TrackKinds(ownBytes(await new Blob(r.chunks).slice(0, CLIPS.headerScanBytes).arrayBuffer()));
  } catch {
    return;
  }
  // 文件头还没写全：下一块数据到了再查
  if (!kinds) {
    if (r.bytes < CLIPS.headerScanBytes) r.headerChecked = false;
    return;
  }
  if (kinds.includes('soun') || rec !== r || r.stopping) return;
  r.errorText = '浏览器写出的文件里没有声音轨，这一段录下来会没有声音';
  r.errorHint = '已停止，没有保存这一段；重新开始录制一次试试';
  r.discard = true;
  stopRecording('error');
}

function stopRecording(reason: ClipStopReason): void {
  const r = rec;
  if (!r || (r.stopping && reason !== 'error')) return;
  r.stopping ??= reason;
  if (r.recorder.state !== 'inactive') {
    try {
      r.recorder.stop();
    } catch {
      finish(r);
    }
  } else finish(r);
  broadcast();
}

/**
 * 取消这一段（用户 2026-12-13 要求，见 DECISIONS §108）：录制中、暂停着（你按的暂停、广告、缓冲等自动暂停）都能取消。
 * 录到的内容直接丢掉——不生成片段、不保存、不下载、不记一笔；录音机、画布、取来的音视频流、声音处理（含混进来的配音）
 * 和录到的数据全部释放，状态回到开始录制之前（工具栏的 REC 随下面这次推送清掉）。
 * 开始之前就有的东西不动：上一段录好、还没释放的片段，视频本身（按时间段截取时跳到的起点不跳回去）。
 */
function cancelRecording(): void {
  const r = rec;
  if (!r) return;
  rec = undefined;
  // 先摘掉回调：录音机停下时还会交来最后一块数据、触发 onstop（finish 会把这一段做成片段，开着"停止后直接保存"时还会存下）
  r.recorder.ondataavailable = null;
  r.recorder.onerror = null;
  r.recorder.onstop = null;
  if (r.recorder.state !== 'inactive') {
    try {
      r.recorder.stop();
    } catch {
      // 已经停了
    }
  }
  cleanup(r);
  r.chunks = [];
  r.bytes = 0;
  lastError = undefined;
  broadcast();
}

function cleanup(r: Recording): void {
  if (r.frameHandle !== undefined) r.video.cancelVideoFrameCallback(r.frameHandle);
  if (r.fallbackTimer) clearInterval(r.fallbackTimer);
  r.canvasTrack.stop();
  for (const node of r.audioNodes.values()) node.disconnect();
  r.audioNodes.clear();
  dropDub(r);
  r.source.getTracks().forEach((t) => t.stop());
  void r.ac.close().catch(() => undefined);
}

function releaseReady(): void {
  if (ready?.url) URL.revokeObjectURL(ready.url);
  ready = undefined;
}

function finish(r: Recording): void {
  if (rec !== r) return;
  cleanup(r);
  rec = undefined;
  const reason = r.stopping ?? 'user';
  if (reason === 'error') fail(`录制出错：${r.errorText ?? '未知错误'}`, r.errorHint ?? '已录到的部分（如果有）仍可保存');
  if (r.discard || !r.bytes || r.recordedSec < 0.3 || r.mediaFirst === undefined) {
    if (reason !== 'error') fail('这一段没有录到内容，没有生成文件', '例如一直在广告、暂停或缓冲中；视频播放时再录');
    broadcast();
    return;
  }
  releaseReady();
  const start = r.mode === 'range' ? r.start! : r.mediaFirst;
  const end = r.mode === 'free' ? (r.mediaLast ?? r.mediaFirst) : reason === 'range-end' ? r.end! : Math.min(r.end!, Math.max(r.mediaLast ?? r.end!, r.start!));
  ready = {
    id: r.id,
    blob: new Blob(r.chunks, { type: r.format.mimeType.split(';')[0] }),
    fileName: clipFileName(r.title, r.videoId, start, end, r.format.ext, SITE),
    bytes: r.bytes,
    durationSec: Math.round(r.recordedSec * 10) / 10,
    start,
    end,
    format: r.format.label,
    burned: r.burn,
    ...(r.dubbed ? { dubbed: true } : {}),
    endedBy: reason,
    videoId: r.videoId,
    pageUrl: r.pageUrl,
    ...(r.title ? { title: r.title } : {}),
    mode: r.mode,
  };
  r.chunks = [];
  if (settings.autoSave) saveReady();
  broadcast();
}

/** 交给浏览器存进下载文件夹（不经过网络；文件地址只在这个页面里有效），再请后台记一笔 */
function saveReady(): void {
  const c = ready;
  if (!c) return;
  c.url ??= URL.createObjectURL(c.blob);
  const a = document.createElement('a');
  a.href = c.url;
  a.download = c.fileName;
  a.rel = 'noopener';
  a.click();
  c.savedAt = Date.now();
  const record: ClipRecord = {
    id: c.id,
    // YouTube 以外的站：带上原处的链接，"最近录过的片段"里点标题能回去（后台核对链接与 ID）
    ...(SITE !== 'youtube' ? { site: SITE, url: c.pageUrl } : {}),
    videoId: c.videoId,
    ...(c.title ? { title: c.title } : {}),
    mode: c.mode,
    start: c.start,
    end: c.end,
    durationSec: c.durationSec,
    bytes: c.bytes,
    format: c.format,
    fileName: c.fileName,
    burned: c.burned,
    ...(c.dubbed ? { dubbed: true } : {}),
    savedAt: c.savedAt,
  };
  try {
    void chrome.runtime.sendMessage({ type: CLIP_MSG.saved, record }).catch(() => undefined);
  } catch {
    // 扩展被重新加载：文件已经交给浏览器保存，只是这次没记上
  }
}

// ── Capture 截图 ──

const PNG_DATA_URL = 'data:image/png;base64,';

interface CapturedFrame {
  caught: ClipCaptureCaught;
  canvas: HTMLCanvasElement;
  /** 没压缩的像素（Chrome）；Firefox 上图还在画布里 */
  pixels?: Uint8Array;
}

/** 画下这个视频现在的这一帧；画不成时返回原因 */
function drawFrameNow(video: HTMLVideoElement, videoId: string, at: unknown): CapturedFrame | { problem: string } {
  const width = video.videoWidth;
  const height = video.videoHeight;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext('2d', { alpha: false });
  if (!g) return { problem: '浏览器没能创建画布，无法截图' };
  // 同一拍里读时间、取画面：文件名里的时间就是这一帧
  const time = video.currentTime;
  const lateMs = captureLateMs(at, Date.now(), !video.paused && !video.ended);
  g.drawImage(video, 0, 0, width, height);
  let pixels: Uint8Array | undefined;
  try {
    // 来自别的网站、又没放行的视频：画得上去，读不出来（浏览器在这里抛错）。Firefox 用不着整张，只读一个点
    const { data } = g.getImageData(0, 0, IS_FIREFOX ? 1 : width, IS_FIREFOX ? 1 : height);
    if (!IS_FIREFOX) pixels = dropAlpha(data);
  } catch (e) {
    return { problem: (e as { name?: string } | undefined)?.name === 'SecurityError' ? (SITE === 'x' ? `${UNREADABLE}（${X_GIF_NOTE}）` : UNREADABLE) : `浏览器没能读出 ${width}×${height} 的画面` };
  }
  // 画布占的内存（显存）马上还回去，不等垃圾回收：可能正在连点
  if (pixels) canvas.width = canvas.height = 0;
  const title = pageTitle();
  return { caught: { type: 'caught', videoId, ...(title ? { title } : {}), time, width, height, lateMs }, canvas, ...(pixels ? { pixels } : {}) };
}

const pictureReady = (v: HTMLVideoElement) => v.readyState >= 2 && !v.seeking && v.videoWidth > 0 && v.videoHeight > 0;

/**
 * 截下当前这一帧，经侧边栏连上来的那条连接送回去（DECISIONS §159）：按视频的真实尺寸（不是播放器在页面上显示的尺寸）画到不放进页面的画布上。
 *
 * Chrome 上不能用 canvas.toBlob()：它在页面主线程上编 PNG，而且只用"空闲"的时间一行一行地编。页面忙（刚打开、正在加载评论）就一直轮不到，
 * 要等 1 秒没开始才强制开始、开始了 5.7 秒没编完才强制编完，这就是"截图中"卡很久的原因。所以这里只取像素，由侧边栏在它自己的 Worker 里编。
 * 从画下这一帧到把像素送出去都在同一次处理里做完，中间不让页面的别的任务插进来。
 * Firefox 的 toBlob() 在后台线程编，本来就不慢，只是编完要等页面主线程有空才拿得到。不超过 1080p 上下、没在录时用 toDataURL() 当场编好，
 * 省掉这一等；更大的画面和录制中照旧用 toBlob()，不让页面和正在录的片段卡那一下。
 */
async function captureFrame(port: chrome.runtime.Port, at: unknown): Promise<void> {
  const post = (m: ClipCaptureReply) => port.postMessage(m);
  const video = videoEl();
  const { videoId } = currentIds();
  const problem = checkCapture({
    site: SITE,
    feed: onFeed(),
    enabled: settings.enabled,
    videoId,
    hasVideo: !!video,
    prerollOnly: prerollOnly(video),
    ad: adShowing(),
    drm: !!video && drmProtected(video),
    ready: !!video && pictureReady(video),
  });
  if (problem || !video || !videoId) return post({ type: 'failed', message: problem ?? '没找到播放器里的视频' });
  let frame = drawFrameNow(video, videoId, at);
  if ('problem' in frame) return post({ type: 'failed', message: frame.problem });
  if (SITE === 'x' && !atKnownTop(video)) {
    // X（DECISIONS §162）：先切到最高档，再截一张换掉上面这一张。上面这一张只在它本来就是最高档、或者没能切时才用，并且照实写明
    let wanted = true;
    port.onDisconnect.addListener(() => (wanted = false));
    const src = video.currentSrc;
    const { shot, top, missed, stuck } = await withTopQuality(video, frame.caught.width, frame.caught.height, () => wanted, () => {
      if (!pictureReady(video) || video.currentSrc !== src || drmProtected(video)) return undefined;
      const next = drawFrameNow(video, videoId, at);
      return 'problem' in next ? undefined : next;
    });
    if (!wanted) return;
    // 标题用按下去那一刻读的：信息流上等的这一会儿，"正在放的那条帖子"可能已经是别的了
    if (shot) frame = { ...shot, caught: { ...frame.caught, time: shot.caught.time, width: shot.caught.width, height: shot.caught.height, lateMs: shot.caught.lateMs } };
    if (shot || missed || stuck) frame.caught.quality = { ...(shot ? { switched: true as const } : {}), ...(missed ? { missed } : {}), ...(top ? { top } : {}), ...(stuck ? { stuck } : {}) };
  }
  const { caught, canvas, pixels } = frame;
  const { width, height } = caught;
  // 先说截到了，再送图：侧边栏马上就能显示，你马上就能点下一张
  post(caught);
  if (pixels) {
    for (const part of captureParts(pixels, 'rgb')) post(part);
    return;
  }
  if (!rec && width * height <= CLIPS.captureInPageMaxPixels) {
    const url = canvas.toDataURL('image/png');
    if (url.startsWith(PNG_DATA_URL)) return post({ type: 'part', format: 'png', index: 0, parts: 1, data: url.slice(PNG_DATA_URL.length) });
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) return post({ type: 'failed', message: `浏览器没能把 ${width}×${height} 的画面编成 PNG` });
  for (const part of captureParts(ownBytes(await blob.arrayBuffer()), 'png')) post(part);
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== CLIP_CAPTURE_PORT || port.sender?.id !== chrome.runtime.id) return;
  port.onMessage.addListener((raw: unknown) => {
    const msg = raw as Partial<ClipCaptureRequest> | undefined;
    if (msg?.type !== 'grab') return;
    captureFrame(port, msg.at).catch((e: unknown) => {
      try {
        port.postMessage({ type: 'failed', message: `没能截图：${e instanceof Error ? e.message : String(e)}` } satisfies ClipCaptureReply);
      } catch {
        // 侧边栏已经断开（关掉了，或者这一张不要了）：没有人在等，图跟着释放
      }
    });
  });
});

// ── 快进 / 后退（用户 2026-12-17 要求，见 DECISIONS §110）──

/** 这个视频能跳到的范围：<video>.seekable 的头尾（直播是可回看的那一段）；还读不到时用 0 到时长 */
function seekableRange(v: HTMLVideoElement): { start: number; end: number } {
  const r = v.seekable;
  if (r && r.length > 0) return { start: r.start(0), end: r.end(r.length - 1) };
  return { start: 0, end: v.duration };
}

/**
 * 你在「录制片段」卡片里点了快进 / 后退：把正在看的这个 <video> 往前 / 往后跳 by 秒。
 * 只改 currentTime——和你自己拖进度条一样：不暂停、不播放，不点击或模拟点击播放器的按钮、不模拟按键。
 * 跳的是片段录制认出的那一个视频（首页信息流上是正在播放、开着声音的那个）。录制中、广告期间不跳；做不成时说原因，不假装跳了
 */
function jump(by: number | undefined): ClipJumpReply {
  if (by === undefined) return { ok: false, message: '没认出要跳多少' };
  const video = videoEl();
  const { videoId } = currentIds();
  const problem = checkJump({
    site: SITE,
    feed: onFeed(),
    enabled: settings.enabled,
    videoId,
    hasVideo: !!video,
    prerollOnly: prerollOnly(video),
    recording: !!rec,
    ad: adShowing(),
    loaded: !!video && video.readyState >= 1 && Number.isFinite(video.currentTime),
  });
  if (problem || !video) return { ok: false, message: problem ?? '没找到播放器里的视频' };
  const target = clipJumpTarget(video.currentTime, by, seekableRange(video));
  if ('problem' in target) return { ok: false, message: target.problem };
  const from = video.currentTime;
  video.currentTime = target.to;
  return { ok: true, from, to: target.to, ...(target.clamped ? { clamped: target.clamped } : {}) };
}

// ── 播放 / 暂停（用户 2026-12-24 要求，见 DECISIONS §129）──

/**
 * 你在「录制片段」卡片里点了「⏸ 暂停 / ▶ 播放」：对正在看的这个 <video>（录制中是正在录的那个）调 pause() / play()，和你自己在播放器上点一样。
 * 不动录制的暂停（userPaused）：录制中视频停了，下一轮由 decideClip 判成"视频已暂停"等着，继续放时接着录。做不成时说原因，不假装做了
 */
async function playback(play: unknown): Promise<ClipPlaybackReply> {
  if (typeof play !== 'boolean') return { ok: false, message: '没认出要播放还是暂停' };
  const video = rec?.video ?? videoEl();
  const problem = checkPlayback(play, {
    site: SITE,
    feed: onFeed(),
    enabled: settings.enabled,
    videoId: currentIds().videoId,
    hasVideo: !!video,
    prerollOnly: prerollOnly(video),
    recording: !!rec,
    adElsewhere: adInOtherVideo(),
    hasSource: !!video && video.networkState !== HTMLMediaElement.NETWORK_EMPTY && video.networkState !== HTMLMediaElement.NETWORK_NO_SOURCE,
  });
  if (problem || !video) return { ok: false, message: problem ?? '没找到播放器里的视频' };
  return setVideoPlayback(video, play, (ms) => new Promise((done) => setTimeout(done, ms)));
}

// ── 「问 muse」──

/**
 * 小红书笔记详情里这篇笔记的作者名和正文（2026-11-11 新增，见 DECISIONS §60）。
 * 作者栏有两份（视频笔记顶上那份是藏起来的，看得见的在右侧互动区，见 content/xhs.ts 的 detailAuthorRow），名字一样，取第一份有字的；
 * 评论区每条评论也有 .author-wrapper，但里面没有 .info，不会认错。正文是 #detail-desc（标题在它上面的 #detail-title，来自页面标题，不重复取）。
 * 只读这一篇笔记的这两处：评论和别的笔记不读。
 */
function xhsNote(): { author: string; text: string } {
  const box = document.querySelector('#noteContainer, .note-container');
  const names = [...(box?.querySelectorAll('.author-wrapper:has(> .info) a.name, .author-container .info a.name') ?? [])].map((a) => postText(a).replace(/\s+/g, ' ').trim());
  return { author: names.find(Boolean) ?? '', text: postText(box?.querySelector('#detail-desc')) };
}

/** 当前这一条的标题、作者、正文（或描述）。X、Instagram、抖音的帖子 / 视频没有单独的标题，不拿"作者 - 正文"顶替 */
function museTexts(now: FeedSiteNow | undefined): { title?: string; author?: string; body?: string } {
  if (SITE === 'xhs') {
    const note = xhsNote();
    return { title: pageTitle(), author: note.author, body: note.text };
  }
  if (SITE === 'douyin') {
    const post = douyinPost();
    return { author: post?.author, body: post?.text };
  }
  if (now?.feed) return { author: now.post?.author, body: now.post?.text };
  // X 帖子页：作者和正文都在页面标题里
  if (SITE === 'x') {
    const post = xPostParts(document.title || '');
    return { author: post?.author, body: post?.text };
  }
  return { title: pageTitle() };
}

/**
 * 你点「问 muse」的这一刻：当前这条视频 / 帖子是什么、播到哪了。只读一次，不暂停视频、不改页面。
 * 认的是和片段录制同一条（首页信息流上是正在播放、开着声音的那个视频所在的帖子），但不看"片段录制"的开关；
 * 没有视频的笔记、帖子也能问，播放位置不给。广告期间读到的是广告的进度，也不给。
 * Shorts 读的是 Shorts 播放器（#shorts-player，2026-11-11 起，见 DECISIONS §68）：页面上藏着的播放页播放器里是上一个视频，不读它。
 */
function museSnapshot(): MuseSnapshot {
  const now = feedSiteNow();
  const { videoId, shorts } = currentIds();
  const video = videoEl();
  const unavailable = museUnavailable(SITE, { videoId, feed: onFeed(), hasVideo: !!video });
  if (unavailable || !videoId) return { site: SITE, unavailable: unavailable ?? '没认出当前这条视频' };
  const item = SITE === 'youtube' ? undefined : museItem(SITE, sourceUrl());
  if (SITE !== 'youtube' && item?.id !== videoId) return { site: SITE, unavailable: '没认出当前这条视频的链接：等页面加载完再点「问 muse」' };
  const ad = adShowing();
  const readable = !!video && !ad && Number.isFinite(video.currentTime);
  const { title, author, body } = museTexts(now);
  const text = body?.trim() ?? '';
  const total = [...text].length;
  return {
    site: SITE,
    videoId,
    ...(item ? { url: item.url } : {}),
    ...(shorts ? { shorts: true } : {}),
    ...(title ? { title } : {}),
    ...(author ? { author } : {}),
    ...(text ? { body: total > MUSE.bodyReadMaxChars ? [...text].slice(0, MUSE.bodyReadMaxChars).join('') : text } : {}),
    ...(total > MUSE.bodyReadMaxChars ? { bodyTotal: total } : {}),
    ...(readable ? { position: video.currentTime } : {}),
    ...(readable && Number.isFinite(video.duration) && video.duration > 0 ? { duration: video.duration } : {}),
    ...(readable ? {} : { gap: !video && !prerollOnly(video) ? ('no-video' as const) : ('ad' as const) }),
  };
}

// ── 每一轮 ──

function tick(): void {
  if (!alive()) return teardown();
  const r = rec;
  if (r && !r.stopping) {
    const now = performance.now();
    if (r.recorder.state === 'recording') r.recordedSec += (now - r.lastTick) / 1000;
    r.lastTick = now;
    const v = r.video;
    // 开始之后这个 <video> 才带上版权保护（爱奇艺的广告和正片用同一个 <video>：广告时开始录，受保护的正片换上来）：
    // 画上去是黑的，停下来说明，不产出黑屏的文件，也不绕过
    if (drmProtected(v)) {
      r.errorText = DRM_BLOCKED;
      r.errorHint = `${drmHint()}；已录到的部分（如果有）仍可保存`;
      return stopRecording('error');
    }
    const { videoId } = currentIds();
    // 开始时页面还没写出这个视频的标题（爱奇艺：页面刚打开的两三秒里标题和关键词都是全站通用的，这时多半在放片头广告）：
    // 还是这个视频的话，等它写出来再记下，文件名和记录里才有标题，不至于退成"站点-ID"。信息流上标题跟着锁定的帖子走，不在这里补
    if (r.title === undefined && (!FEED_SITE || !!onXBroadcast()) && videoId === r.videoId) {
      const late = pageTitle();
      if (late) r.title = late;
    }
    // X 的直播/回放页、得到的直播间：网址没变，录的视频却被换掉了（直播结束、转成回放）。后面放的是另一段内容，不接着录，照实说
    if (xBroadcastReplaced({ sameBroadcast: liveRoomId() === r.videoId, connected: v.isConnected, src: v.currentSrc, ...(r.recordedSrc ? { recordedSrc: r.recordedSrc } : {}) })) return stopRecording('video-replaced');
    // Instagram、YouTube Shorts：进度从结尾跳回了开头，算放完了一遍（要在记下这一轮的进度之前比）
    const looped = r.loops && loopedToStart(r.seenTime, v.currentTime, v.duration);
    if (v.currentTime !== r.seenTime || v.paused || v.seeking) {
      r.seenTime = v.currentTime;
      r.seenAt = now;
    }
    const d = decideClip(
      { mode: r.mode, videoId: r.videoId, ...(r.mode === 'range' ? { start: r.start!, end: r.end! } : {}), recordedSec: r.recordedSec, bytes: r.bytes, maxSec: r.maxSec, maxBytes: CLIPS.maxBytes, userPaused: r.userPaused },
      {
        // 播放器里换了一个视频元素也算换了视频。X 一页有好几个视频，滚动时"最该录的"会变，只看录的这个还在不在页面上：
        // 滚开时 X 自己会暂停它，录制跟着暂停，滚回来接着录（信息流里滚远了，X 把这条帖子从页面上撤掉，这一段就结束）。Instagram 同理
        videoId: FEED_SITE ? feedRecordingId(r) : stillThisVideo(v) ? videoId : null,
        currentTime: v.currentTime,
        paused: v.paused,
        ended: v.ended || looped,
        seeking: v.seeking,
        ready: v.readyState >= 2,
        ad: adShowing(),
        visible: document.visibilityState === 'visible',
        stalled: now - r.seenAt > CLIPS.stallMs,
        duration: v.duration,
      },
    );
    if (d.kind === 'stop') stopRecording(d.reason);
    else if (d.kind === 'record') {
      // 还没真正开始、画布刚按现在的视频改了尺寸：下一轮（约 0.1 秒后）再开始，见 fitCanvasToVideo
      const refit = !r.started && fitCanvasToVideo(r);
      if (!refit) {
        if (!r.started) startRecorder(r);
        else if (r.recorder.state === 'paused') r.recorder.resume();
        if (!r.stopping) {
          r.waiting = undefined;
          r.recordedSrc ??= v.currentSrc;
          r.mediaFirst ??= v.currentTime;
          r.mediaLast = v.currentTime;
        }
      }
    } else {
      if (r.recorder.state === 'recording') r.recorder.pause();
      r.waiting = d.why;
    }
    if (!r.stopping) connectDub(r);
    updateBurn(r);
  }
  broadcast();
}

// ── 状态 ──

function tabState(precise = false): ClipTabState {
  const now = currentIds();
  const r = rec;
  const { shorts } = now;
  // 录制中报告的是录的这个视频和它的帖子（X 上滚动时"最该录的"会变；信息流里它暂停着滚出屏幕时，已经不算"锁定的"了）
  const videoId = (r && FEED_SITE ? feedRecordingId(r) : null) ?? now.videoId;
  const video = r?.video ?? videoEl();
  const maxSec = Math.round(Math.max(1, settings.maxMinutes) * 60);
  // YouTube 播放页上视频元素几乎立刻就有，沿用原来的判断（不因"还没有视频"挡住）；小红书的图文笔记、X 的文字帖子没有视频。
  // Shorts 看的是 Shorts 播放器里有没有视频：页面上另有一个藏着的 #movie_player，不能拿它算"有视频"
  const unavailable = clipUnavailable(SITE, { feed: onFeed(), enabled: settings.enabled, videoId, hasVideo: (SITE === 'youtube' && !shorts) || !!video, prerollOnly: prerollOnly(video) });
  const t = video?.currentTime ?? 0;
  let status: string;
  if (r?.stopping) status = '正在收尾…';
  else if (r) status = r.waiting ? CLIP_WAIT_LABELS[r.waiting] : r.mode === 'range' ? `正在截取 ${formatTimecode(r.start!)} – ${formatTimecode(r.end!)}` : '正在录制';
  else if (unavailable) status = unavailable;
  else if (ready) status = ready.savedAt ? `已保存：${ready.fileName}` : `录好了（${CLIP_STOP_LABELS[ready.endedBy]}），还没保存`;
  else status = '可以开始录制';
  const title = r?.title ?? (videoId ? pageTitle() : undefined);
  const { blob: _b, url: _u, videoId: _v, pageUrl: _p, title: _t, mode: _m, ...readyInfo } = ready ?? ({} as ReadyClip);
  return {
    site: SITE,
    videoId,
    ...(title ? { title } : {}),
    ...(unavailable ? { unavailable } : {}),
    ...(shorts ? { shorts: true } : {}),
    position: precise ? Math.round(t * 10) / 10 : Math.floor(t),
    // 爱奇艺的广告和正片用同一个 <video>：广告时读到的时长是广告的，不报给侧边栏（它会拿去量你填的时间段，说"起点超出了视频时长"）
    duration: video && Number.isFinite(video.duration) && !(SITE === 'iqiyi' && adShowing()) ? Math.floor(video.duration) : 0,
    ...(video && (r || !unavailable) ? { playing: isVideoPlaying(video) } : {}),
    phase: r ? (r.stopping ? 'finishing' : 'recording') : 'idle',
    ...(r ? { mode: r.mode } : {}),
    ...(r?.mode === 'range' ? { range: { start: r.start!, end: r.end! } } : {}),
    recordedSec: r ? Math.floor(r.recordedSec) : 0,
    // 大小按 0.1 MB 取整：录制中每秒左右才推送一次
    bytes: r ? Math.floor(r.bytes / 100_000) * 100_000 : 0,
    ...(r?.waiting ? { waiting: r.waiting } : {}),
    status,
    burn: r ? r.burn : SITE === 'youtube' && settings.burnSubtitles,
    // 中文配音（DECISIONS §76）：录制中混着配音 / 配音开着、开始录就会混进去
    ...(SITE === 'youtube' && (r ? r.dub : dubMix()?.audio()) ? { dub: r ? ('mixing' as const) : ('ready' as const) } : {}),
    autoSave: settings.autoSave,
    maxSec,
    ...(r ? { format: r.format.label } : {}),
    ...(ready ? { ready: readyInfo as ReadyClipInfo } : {}),
    ...(lastError ? { error: lastError } : {}),
  };
}

/** 状态有变化时推送；播放位置不算变化（侧边栏打开时自己每秒问一次），免得边看边每秒发消息 */
function broadcast(): void {
  const s = tabState();
  const key = JSON.stringify({ ...s, position: 0 });
  if (key === lastState) return;
  lastState = key;
  try {
    void chrome.runtime.sendMessage({ type: CLIP_MSG.state, state: s }).catch(() => undefined);
  } catch {
    teardown();
  }
}

function teardown(): void {
  if (timer) clearInterval(timer);
  timer = undefined;
  if (rec) {
    try {
      cleanup(rec);
    } catch {
      // 忽略
    }
    rec = undefined;
  }
}

function applySettings(raw: unknown): void {
  const s = raw as { clips?: Partial<ClipSettings>; subtitles?: { fontScale?: number } } | undefined;
  settings = { ...DEFAULT_SETTINGS.clips, ...(s?.clips ?? {}) };
  fontScale = typeof s?.subtitles?.fontScale === 'number' ? s.subtitles.fontScale : DEFAULT_SETTINGS.subtitles.fontScale;
  // 设置里关掉了录制：正在录的这一段照常结束、可以保存
  if (!settings.enabled && rec) stopRecording('user');
}

void chrome.storage.local
  .get('settings')
  .then((r) => applySettings(r.settings))
  .catch(() => undefined);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) applySettings(changes.settings.newValue);
});

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  const msg = raw as { type?: string; mode?: unknown; start?: unknown; end?: unknown; precise?: unknown; by?: unknown; play?: unknown } | undefined;
  const reply = () => sendResponse(tabState(msg?.precise === true));
  switch (msg?.type) {
    case CLIP_MSG.getState:
      reply();
      return false;
    case CLIP_MSG.start: {
      const mode: ClipMode = msg.mode === 'range' ? 'range' : 'free';
      const start = num(msg.start);
      const end = num(msg.end);
      void startRecording({ mode, ...(start !== undefined ? { start } : {}), ...(end !== undefined ? { end } : {}) }).then(reply, (e: unknown) => {
        fail(`没能开始录制：${e instanceof Error ? e.message : String(e)}`);
        reply();
      });
      return true;
    }
    case CLIP_MSG.toggle:
      if (rec) stopRecording('user');
      else void startRecording({ mode: 'free' }).finally(broadcast);
      return false;
    case CLIP_MSG.pause:
      if (rec) rec.userPaused = true;
      tick();
      reply();
      return false;
    case CLIP_MSG.resume:
      if (rec) rec.userPaused = false;
      tick();
      reply();
      return false;
    case CLIP_MSG.stop:
      stopRecording('user');
      reply();
      return false;
    case CLIP_MSG.cancel:
      cancelRecording();
      reply();
      return false;
    case CLIP_MSG.save:
      lastError = undefined;
      saveReady();
      broadcast();
      reply();
      return false;
    case CLIP_MSG.discard:
      lastError = undefined;
      releaseReady();
      broadcast();
      reply();
      return false;
    case CLIP_MSG.jump:
      sendResponse(jump(parseClipJump(msg.by)));
      return false;
    case CLIP_MSG.playback:
      void playback(msg.play).then(sendResponse, (e: unknown) => sendResponse({ ok: false, message: `没能控制这个视频：${e instanceof Error ? e.message : String(e)}` } satisfies ClipPlaybackReply));
      return true;
    case MUSE_MSG.snapshot:
      sendResponse(museSnapshot());
      return false;
    default:
      return false;
  }
});

timer = setInterval(tick, CLIPS.tickMs);
tick();
