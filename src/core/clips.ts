// 视频片段录制的纯逻辑：时间码、文件名、编码格式与尺寸、录 / 等 / 停的判定、开录前检查、字幕烧录排版、录制记录，
// 以及 Capture 截图的文件名、截图前检查和跨进程传输时的编解码。
// 录制本身（画布、MediaRecorder、保存）在 content/clipper.ts；侧边栏"片段"页只经消息控制它。

import { CLIPS, DEFAULT_SETTINGS } from '../config/defaults';
import { BILI_PAGES, DEDAO_PAGES, DOUYIN_PAGES, IG_PAGES, IQIYI_PAGES, KUBB_PAGES, MGTV_PAGES, QQ_PAGES, XHS_PAGES, X_PAGES, YOUKU_PAGES } from '../config/endpoints';
import { videoIdFromUrl } from './watch';
import type { XQualityNote } from './x-quality';
import { canonicalXhsUrl, isXhsId } from './xhs';

export type ClipMode = 'free' | 'range';

/**
 * 录的是哪个站的视频：YouTube 播放页、小红书网页版的视频笔记（2026-11-04 新增，见 DECISIONS §43）、
 * X 网页版的帖子（2026-11-06 新增，见 DECISIONS §52）、酷播（kubb.tv）的播放页（2026-11-10 新增，见 DECISIONS §54）、
 * Instagram 网页版的首页信息流（2026-11-10 新增，见 DECISIONS §56）、抖音网页版精选页里打开的视频（2026-11-10 新增，见 DECISIONS §57）、
 * B 站网页版主播放器里的视频（2026-11-11 新增，见 DECISIONS §64）、优酷播放页里的视频（2026-11-18 新增，见 DECISIONS §89）、
 * 腾讯视频（v.qq.com）播放页里的视频（2026-12-02 新增，见 DECISIONS §95；站点写作 'qq'）、
 * 爱奇艺（www.iqiyi.com）播放页里的视频（2026-12-12 新增，见 DECISIONS §107）、
 * 芒果TV（www.mgtv.com）播放页里的视频（2026-12-28 新增，见 DECISIONS §153）；
 * 得到（www.dedao.cn）网页直播间里的直播（2026-12-31 新增，见 DECISIONS §163；直播回放和视频课带版权保护，认得出、录不了）
 */
export type ClipSite = 'youtube' | 'xhs' | 'x' | 'kubb' | 'ig' | 'douyin' | 'bilibili' | 'youku' | 'qq' | 'iqiyi' | 'mgtv' | 'dedao';

/** 侧边栏 → 内容脚本、内容脚本 → 侧边栏 / 后台 的消息类型 */
export const CLIP_MSG = {
  getState: 'tubemuse:clips:get-state',
  start: 'tubemuse:clips:start',
  pause: 'tubemuse:clips:pause',
  resume: 'tubemuse:clips:resume',
  stop: 'tubemuse:clips:stop',
  /** 取消这一段（录制中、暂停着都行）：丢掉录到的内容，不生成片段、不保存、不下载（DECISIONS §108） */
  cancel: 'tubemuse:clips:cancel',
  save: 'tubemuse:clips:save',
  discard: 'tubemuse:clips:discard',
  /** 快捷键：没在录就开始自由录制，在录就停止 */
  toggle: 'tubemuse:clips:toggle',
  /** 内容脚本主动推送的状态变化 */
  state: 'tubemuse:clips:state',
  /** 内容脚本 → 后台：存好了一个片段，记一笔 */
  saved: 'tubemuse:clips:saved',
  /** 侧边栏 → 内容脚本：把正在看的视频前进（by 为正）或后退（by 为负）by 秒，回复 ClipJumpReply（DECISIONS §110） */
  jump: 'tubemuse:clips:jump',
  /** 侧边栏 → 内容脚本：让正在看的视频播放（play 为 true）或暂停（false），回复 ClipPlaybackReply（DECISIONS §129）。和上面的 pause / resume 无关：那两个暂停的是录制 */
  playback: 'tubemuse:clips:playback',
} as const;

// ── 时间码 ──

/** 解析你输入的时间："1:02:03"、"12:03"、"75"、"12:03.5"、"1h2m3s"、"2m"；全角冒号也行。认不出返回 null */
export function parseTimecode(input: string): number | null {
  const s = input.trim().replace(/：/g, ':').toLowerCase();
  if (!s) return null;
  const units = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/.exec(s);
  if (units && (units[1] || units[2] || units[3])) return Number(units[1] ?? 0) * 3600 + Number(units[2] ?? 0) * 60 + Number(units[3] ?? 0);
  const parts = s.split(':');
  if (parts.length > 3 || parts.some((p) => p === '')) return null;
  const last = parts.pop()!;
  if (!/^\d+(?:\.\d+)?$/.test(last) || parts.some((p) => !/^\d+$/.test(p))) return null;
  const sec = Number(last);
  const nums = parts.map(Number);
  // 有更高一级时，分、秒不能超过 59
  if (nums.length && sec >= 60) return null;
  if (nums.length === 2 && nums[1]! >= 60) return null;
  return nums.reduce((acc, n) => acc * 60 + n, 0) * 60 ** (nums.length ? 1 : 0) + sec;
}

/** 显示用时间码："m:ss" 或 "h:mm:ss"；有小数时保留一位（"0:12.3"） */
export function formatTimecode(sec: number): string {
  const t = Math.max(0, Math.round(sec * 10) / 10);
  const whole = Math.floor(t);
  const tenth = Math.round((t - whole) * 10);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = `${String(whole % 60).padStart(2, '0')}${tenth ? `.${tenth}` : ''}`;
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** 文件名里的时间（不能用冒号）："12m03s"、"1h02m03s" */
function fileStamp(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}h${String(m).padStart(2, '0')}m${ss}s` : `${String(m).padStart(2, '0')}m${ss}s`;
}

/** 大小显示：12.3 MB */
export function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(0, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

// ── 文件名 ──

/** 帖子正文里的 t.co 短链：X 把媒体也写成一条短链，留在标题里只是噪音 */
const TCO_LINK = /\s*https?:\/\/t\.co\/\S+/g;

/**
 * X 帖子页的页面标题里的作者和正文："X 上的 作者：“正文 https://t.co/…” / X"（英文界面：作者 on X: "正文" / X）。
 * 开头的通知数"(12) "和正文里的 t.co 短链去掉；帖子只有视频、没有文字时只有作者；认不出这种写法时整段当正文。
 * 还在加载或不是帖子时（"帖子 / X"、"X"）返回 undefined。
 */
export function xPostParts(docTitle: string): { author?: string; text?: string } | undefined {
  const body = docTitle
    .replace(/^\(\d+\+?\)\s*/, '')
    .replace(/\s*\/\s*X\s*$/, '')
    .trim();
  if (!body || /^(?:X|Post|帖子)$/.test(body)) return undefined;
  const post = /^(?:X 上的\s*(.+?)|(.+?) on X)\s*[：:]\s*[“"]([\s\S]*)[”"]$/.exec(body);
  const text = (post ? post[3]! : body).replace(TCO_LINK, '').trim();
  if (!post) return text ? { text } : undefined;
  return { author: (post[1] ?? post[2])!.trim(), ...(text ? { text } : {}) };
}

/** X 帖子页的标题 →"作者 - 正文"；帖子没有文字时只留作者。还在加载或不是帖子时返回空 */
function xPostTitle(title: string): string {
  const p = xPostParts(title);
  return p?.author && p.text ? `${p.author} - ${p.text}` : (p?.author ?? p?.text ?? '');
}

/**
 * X 直播/回放页的页面标题 →"作者 - 标题"（2026-12-31 在真实的回放页上看到的两种界面语言）：
 * 英文"<标题> - Live Broadcast by <作者> / X"，中文"<标题> - <作者> 的直播 / X"。
 * 只认这两种写法，认不出一律返回空、改从页面上读（见录制脚本的 readXBroadcast）：站内跳转时网址先变、标题过零点几秒才换，
 * 那一刻的标题还是上一页的（例如"Nimdzi (@Nimdzi_Insights) / X"），整段拿来用会张冠李戴。
 */
export function xBroadcastTitle(docTitle: string): string {
  const body = docTitle
    .replace(/^\(\d+\+?\)\s*/, '')
    .replace(/\s*\/\s*X\s*$/, '')
    .trim();
  const m = /^([\s\S]+) - Live Broadcast by ([\s\S]+)$/.exec(body) ?? /^([\s\S]+) - ([\s\S]+?)\s*的直播$/.exec(body);
  return m ? feedPostTitle(m[2]!, m[1]!) : '';
}

/**
 * 首页信息流（X、Instagram）里的帖子没有自己的页面标题：用帖子上的作者名和正文拼成"作者 - 正文"，和 X 帖子页的写法一样
 * （去掉 t.co 短链，换行压成空格）；只有视频没有文字时只留作者，两样都没有返回空。
 */
export function feedPostTitle(author: string, text: string): string {
  const clean = (s: string) => s.replace(TCO_LINK, '').replace(/\s+/g, ' ').trim();
  const [a, t] = [clean(author), clean(text)];
  return a && t ? `${a} - ${t}` : a || t;
}

/**
 * 酷播播放页的标题："片名-免费在线观看-酷播"，剧集是"剧名-集数-免费在线观看-酷播"（2026-11-10 实测）→"片名"或"剧名-集数"。
 * 首页等别的页面（"酷播-海量高清视频免费在线观看"）返回空；认不出的写法原样用。
 */
function kubbTitle(title: string): string {
  const play = /^(.*?)\s*-\s*免费在线观看\s*-\s*酷播\s*$/.exec(title);
  if (play) return play[1]!.trim();
  return /^酷播\s*(?:-|$)/.test(title.trim()) ? '' : title.trim();
}

/** 番剧影视页标题里夹在片名和"bilibili-哔哩哔哩"之间的类型名 */
const BILI_SHOW_KINDS = '番剧|国创|电影|电视剧|纪录片|综艺';
const BILI_SHOW_TITLE = new RegExp(`^(.+?)-(?:${BILI_SHOW_KINDS})(?:-[^-]+){1,2}-bilibili-哔哩哔哩$`);

/**
 * B 站各种播放页的标题（2026-11-11 实测）→ 视频标题：
 * - 普通视频、课程："标题_哔哩哔哩_bilibili"（分 P 的视频这里是当前这一 P 的名字）；
 * - 番剧影视："片名-国创-高清独家在线观看-bilibili-哔哩哔哩"，也见到"片名-番剧-全集-高清独家在线观看-…""片名-电影-…"；
 *   网址是 ep 号时片名后面带集数（"凡人修仙传第2集"），是 ss 号时不带；
 * - 播放列表（/list/…）："标题-创建者-列表名-哔哩哔哩视频"：去掉最后两段（创建者或列表名里自己带连字符时会留下一截，不影响别的）；
 * - 出错页（"出错啦! - bilibili.com"）返回空；活动页的标题是活动名（"2022拜年纪"），认不出的写法都原样用。
 */
function biliTitle(title: string): string {
  const t = title.trim();
  if (/^出错啦/.test(t)) return '';
  const video = /^(.*)_哔哩哔哩_bilibili$/.exec(t);
  if (video) return video[1]!.trim();
  const show = BILI_SHOW_TITLE.exec(t) ?? /^(.*)-bilibili-哔哩哔哩$/.exec(t);
  if (show) return show[1]!.trim();
  const list = /^(.*)-哔哩哔哩视频$/.exec(t);
  if (!list) return t;
  const parts = list[1]!.split('-');
  return (parts.length >= 3 ? parts.slice(0, -2) : parts).join('-').trim();
}

/**
 * 优酷播放页的标题（2026-11-18 实测，电视剧、电影、综艺、动漫、少儿、纪录片、文化各取了几页）："<标题>-<频道>-高清完整正版视频在线观看-优酷"，
 * 例如"谷雨 第1集 假发票猖獗警税联合抓人-电视剧-高清完整正版视频在线观看-优酷"→"谷雨 第1集 假发票猖獗警税联合抓人"。
 * 标题里自己带连字符的不受影响（只去掉最后的"-频道-…-优酷"）；标题里常见的两个连着的空格压成一个。
 * 首页、频道页（"优酷-…"开头）返回空；认不出的写法只去掉结尾的"-优酷"，再认不出原样用。
 */
function youkuTitle(title: string): string {
  const t = title.replace(/\s+/g, ' ').trim();
  const play = /^(.*)-[^-]{1,10}-高清完整正版视频在线观看-优酷$/.exec(t);
  if (play) return play[1]!.trim();
  if (/^优酷(?:-|$)/.test(t)) return '';
  return t.replace(/\s*-\s*优酷$/, '').trim();
}

/** 腾讯视频页面标题里夹在标题和结尾那句宣传语之间的频道名：两到四个汉字（电视剧、电影、综艺、动漫、少儿、纪录片……） */
const QQ_TITLE_CHANNEL = /_[\u4e00-\u9fff]{2,4}$/;
/** 结尾的宣传语：带频道的是"高清完整版视频在线观看"（少儿是"动画片大全"），不属于哪个专辑的单个视频是"高清1080P在线观看平台"，前面没有频道 */
const QQ_TITLE_TAIL = /_(?:(高清完整版视频在线观看|动画片大全)|[^_]*在线观看[^_]*)$/;

/**
 * 腾讯视频播放页的标题（2026-12-02 实测，电视剧、电影、综艺、动漫、少儿和单个视频各取了几页）：
 * - 剧集、动漫："《明珠奇谭》_16_电视剧_高清完整版视频在线观看_腾讯视频""灵境行者_01_动漫_高清完整版视频在线观看_腾讯视频"→"《明珠奇谭》 16""灵境行者 01"；
 * - 电影、综艺："去你的岛_电影_高清完整版视频在线观看_腾讯视频""第3期下：明牌抢人！…_综艺_高清完整版视频在线观看_腾讯视频"→ 片名、这一期的标题；
 * - 少儿："出现了吸尘器怪物上_01_少儿_动画片大全_腾讯视频"→"出现了吸尘器怪物上 01"；
 * - 单个视频（/x/page/…）："<标题>_高清1080P在线观看平台_腾讯视频"→ 标题（没有频道那一段，标题里自己带的下划线不动它后面的字）；
 * - 页面刚打开、换集的一两秒里是"腾讯视频""明珠奇谭_电视剧_高清完整版视频在线观看_腾讯视频""<标题>_腾讯视频"这些还没写全的。
 * 去掉结尾的"_腾讯视频"、宣传语和它前面的频道，剩下的下划线换成空格。首页、频道页（"腾讯视频-…"开头）和只有"腾讯视频"的返回空；
 * 认不出的写法只去掉结尾的"_腾讯视频"。
 */
function qqTitle(title: string): string {
  const t = title.replace(/\s+/g, ' ').trim();
  if (/^腾讯视频(?:\s*-|$)/.test(t)) return '';
  let body = t.replace(/\s*_\s*腾讯视频$/, '');
  const tail = QQ_TITLE_TAIL.exec(body);
  if (tail) {
    body = body.slice(0, tail.index);
    // 带频道的写法：频道前面还得有标题（"电影_高清完整版…"这种只有一段的，那一段就是标题）
    const channel = tail[1] ? QQ_TITLE_CHANNEL.exec(body) : null;
    if (channel && channel.index > 0) body = body.slice(0, channel.index);
  }
  return body.replace(/\s*_\s*/g, ' ').trim();
}

/** 爱奇艺页面标题结尾的宣传语前面那一段频道名：电视剧全集、综艺节目、电影、动漫、纪录片……（一到八个字，不含连字符） */
const IQIYI_TITLE_PLAY = /^(.*)-[^-]{1,8}-[^-]*在线观看[^-]*-爱奇艺$/;

/**
 * 爱奇艺播放页的页面标题（2026-12-12 实测，电视剧、综艺、电影、动漫、纪录片各取了几页）："<标题>-<频道>-<宣传语>-爱奇艺"，各频道的写法不一样：
 * - 电视剧："拔刺-电视剧全集-完整版视频在线观看-爱奇艺"——**只有剧名，没有第几集**，换集时标题不变；
 * - 综艺："《打歌2026·X舞台》第13期-综艺节目-完整版视频在线观看-爱奇艺"；动漫："择日飞升第1集-动漫-全集视频在线观看-爱奇艺"；
 * - 电影："疍家风云-电影-完整版视频在线观看-爱奇艺"；纪录片："第1集 1个女人和32个男人-纪录片-完整版视频在线观看-爱奇艺"（只有这一集的名字，没有节目名）。
 * 去掉结尾的"-频道-宣传语-爱奇艺"；标题里自己带连字符的不受影响。页面刚打开时的"爱奇艺-在线视频网站-…"、首页和频道页（"爱奇艺-…""爱奇艺 iQIYI-…"开头）返回空；
 * 认不出的写法只去掉结尾的"-爱奇艺"。电视剧缺的那个"第几集"页面标题里没有，见 iqiyiTitle。
 */
function iqiyiDocTitle(title: string): string {
  const t = title.replace(/\s+/g, ' ').trim();
  if (/^爱奇艺(?:\s|-|$)/.test(t)) return '';
  const play = IQIYI_TITLE_PLAY.exec(t);
  return (play ? play[1]! : t.replace(/\s*-\s*爱奇艺$/, '')).trim();
}

/**
 * 爱奇艺播放页自己声明的关键词（<meta name="keywords">，2026-12-12 实测）→ 节目名和这一集的名字：
 * "爱奇艺, <节目名>, <这一集的名字>, <频道>, 在线观看, 高清, 完整, 免费, 视频播放"，例如
 * "爱奇艺, 终极笔记, 第1集 吴邪收到神秘录像带, 电视剧, 在线观看, …"→"终极笔记 第1集 吴邪收到神秘录像带"；
 * 电影没有"这一集的名字"那一项（"爱奇艺, 疍家风云, 电影, 在线观看, …"→"疍家风云"）；换集时跟着更新。
 * 认的是这个形状：第一项是"爱奇艺"，"在线观看"前面至少还有节目名和频道两项；节目名和"在线观看"前面那一项（频道）之间的都算这一集的名字。
 * 这一集的名字自己以节目名开头时不重复写节目名。页面刚打开时的那一串（"爱奇艺, 在线观看, 高清视频, 热门电影, …"）、
 * 专辑介绍页的（"<节目名>,<节目名>高清视频,…"）和别的写法都返回空。
 */
function iqiyiKeywordsTitle(keywords: string): string {
  const items = keywords
    .replace(/\s+/g, ' ')
    .split(/[,，]/)
    .map((k) => k.trim());
  const tail = items.indexOf('在线观看');
  if (items[0] !== '爱奇艺' || tail < 3) return '';
  const show = items[1]!;
  const episode = items.slice(2, tail - 1).filter(Boolean).join(' ');
  if (!show) return '';
  return !episode ? show : episode.startsWith(show) ? episode : `${show} ${episode}`;
}

/**
 * 爱奇艺这个视频的标题：电视剧的页面标题里没有第几集（见 iqiyiDocTitle），所以先用页面自己声明的关键词拼"节目名 这一集的名字"
 * （见 iqiyiKeywordsTitle）；关键词不是播放页的那种写法时退回页面标题。两样都认不出（页面刚打开、首页）返回空。
 */
export function iqiyiTitle(docTitle: string, keywords: string): string {
  return iqiyiKeywordsTitle(keywords) || iqiyiDocTitle(docTitle.replace(/^\(\d+\+?\)\s*/, ''));
}

/**
 * 芒果TV的页面标题 → 视频标题（2026-12-28 实测，片名和集数都在页面标题里）：
 * 剧集是"<剧名> 第N集 - 芒果TV-天生青春"，综艺是"<这一期的名字> - <节目名> - 芒果TV-天生青春"，花絮短片是"<短片名> - <剧名> - 芒果TV-天生青春"。
 * 只去掉结尾的站名；首页（"芒果TV-天生青春"）和页面刚打开时只有站名的标题返回空。
 */
function mgtvTitle(title: string): string {
  const t = title.trim();
  if (/^芒果TV(?:\s|-|$)/.test(t)) return '';
  return t.replace(/\s*-\s*芒果TV(?:\s*-.*)?$/, '').trim();
}

/**
 * 得到的页面标题 → 标题（2026-12-31 实测）：课节页是"<这一讲的名字> - 得到APP"；直播间、首页和刚换页的那几秒是全站通用的
 * "得到APP - 知识就是力量，知识就在得到"，说明不了是哪一场，返回空——直播间的标题由录制脚本读页面上这场直播自己的标题行。
 */
function dedaoTitle(title: string): string {
  const t = title.trim();
  if (/^得到(?:APP)?(?:\s|-|$)/i.test(t)) return '';
  return t.replace(/\s*-\s*得到APP$/i, '').trim();
}

/**
 * 页面标题 → 视频标题：去掉开头的通知数"(12) "与结尾的" - YouTube"（小红书：" - 小红书" / " - rednote"；X 见 xPostTitle；酷播见 kubbTitle；B 站见 biliTitle；优酷见 youkuTitle；腾讯视频见 qqTitle；
 * 爱奇艺见 iqiyiDocTitle——它的电视剧页面标题里没有第几集，录制脚本用的是 iqiyiTitle；芒果TV见 mgtvTitle；得到见 dedaoTitle）。
 * Instagram 首页的页面标题只是"Instagram"，说明不了是哪条帖子：不用（标题来自帖子本身，见 feedPostTitle）。
 * 抖音的页面标题在划到下一条视频时不更新（2026-11-10 实测），会张冠李戴：也不用，标题来自当前这条视频上的作者和描述。
 */
export function titleFromDocumentTitle(docTitle: string, site: ClipSite = 'youtube'): string {
  const title = docTitle.replace(/^\(\d+\+?\)\s*/, '');
  if (site === 'ig' || site === 'douyin') return '';
  if (site === 'x') return xPostTitle(title);
  if (site === 'kubb') return kubbTitle(title);
  if (site === 'bilibili') return biliTitle(title);
  if (site === 'youku') return youkuTitle(title);
  if (site === 'qq') return qqTitle(title);
  if (site === 'iqiyi') return iqiyiDocTitle(title);
  if (site === 'mgtv') return mgtvTitle(title);
  if (site === 'dedao') return dedaoTitle(title);
  return title.replace(site === 'xhs' ? /\s*[-–—]\s*(?:小红书|rednote)\s*$/i : /\s*[-–—]\s*YouTube\s*$/i, '').trim();
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** 能放进文件名的标题：去掉 Windows / macOS 不允许的字符，压缩空白，最多 80 个字 */
export function safeFileTitle(title: string): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const cut = [...cleaned].slice(0, 80).join('').replace(/[\s.]+$/, '').replace(/^[\s.]+/, '');
  return WINDOWS_RESERVED.test(cut) ? `_${cut}` : cut;
}

/** 文件名开头：清洗过的标题；没有标题时用视频（笔记、帖子）ID */
function fileBase(title: string | undefined, videoId: string, site: ClipSite): string {
  return safeFileTitle(title ?? '') || `${site}-${videoId}`;
}

/** 片段文件名：标题_起点-终点.扩展名；没有标题时用视频（笔记、帖子）ID */
export function clipFileName(title: string | undefined, videoId: string, start: number, end: number, ext: string, site: ClipSite = 'youtube'): string {
  return `${fileBase(title, videoId, site)}_${fileStamp(start)}-${fileStamp(end)}.${ext}`;
}

/** 文件名里的播放位置，精确到毫秒："00-00-30-804"（时-分-秒-毫秒） */
export function frameTimestamp(sec: number): string {
  const ms = Number.isFinite(sec) ? Math.max(0, Math.round(sec * 1000)) : 0;
  const pad = (n: number) => String(n).padStart(2, '0');
  const totalSec = Math.floor(ms / 1000);
  return `${pad(Math.floor(totalSec / 3600))}-${pad(Math.floor((totalSec % 3600) / 60))}-${pad(totalSec % 60)}-${String(ms % 1000).padStart(3, '0')}`;
}

/** Capture 截图文件名：标题_时-分-秒-毫秒_original_序号.png（序号 5 位补零，全局递增）；没有标题时用视频（帖子）ID */
export function captureFileName(title: string | undefined, videoId: string, time: number, seq: number, site: ClipSite = 'youtube'): string {
  return `${fileBase(title, videoId, site)}_${frameTimestamp(time)}_original_${String(seq).padStart(5, '0')}.png`;
}

// ── 编码格式与尺寸 ──

export type ClipFormat = (typeof CLIPS.formats)[number];

/** 按优先级选第一个浏览器支持的格式；一个都不支持返回 undefined */
export function pickClipFormat(isSupported: (mimeType: string) => boolean): ClipFormat | undefined {
  return CLIPS.formats.find((f) => {
    try {
      return isSupported(f.mimeType);
    } catch {
      return false;
    }
  });
}

/** 输出画面尺寸：按视频原尺寸，短边高于上限时等比缩小（横屏的短边就是高度）；宽高取偶数（H.264 要求）。读不到尺寸时用默认尺寸 */
export function outputSize(videoWidth: number, videoHeight: number, maxShortSide: number = CLIPS.maxShortSide, fallback: { width: number; height: number } = CLIPS.fallbackSize): { width: number; height: number } {
  if (!(videoWidth > 0) || !(videoHeight > 0)) return { ...fallback };
  const scale = Math.min(1, maxShortSide / Math.min(videoWidth, videoHeight));
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  return { width: even(videoWidth * scale), height: even(videoHeight * scale) };
}

export function videoBitrate(height: number): number {
  return (CLIPS.videoBitrates.find((b) => height >= b.minHeight) ?? CLIPS.videoBitrates[CLIPS.videoBitrates.length - 1]!).bps;
}

// ── MP4 文件头 ──

interface Mp4Box {
  type: string;
  body: number;
  /** 盒子在声明里的结尾；可能超出手里这段字节（还没写完） */
  end: number;
}

function readMp4Boxes(b: Uint8Array, start: number, end: number): Mp4Box[] {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out: Mp4Box[] = [];
  let p = start;
  while (p + 8 <= end) {
    const size32 = v.getUint32(p);
    const header = size32 === 1 ? 16 : 8;
    if (p + header > end) break;
    const size = size32 === 1 ? Number(v.getBigUint64(p + 8)) : size32 === 0 ? Infinity : size32;
    if (size < header) break;
    out.push({ type: String.fromCharCode(b[p + 4]!, b[p + 5]!, b[p + 6]!, b[p + 7]!), body: p + header, end: p + size });
    p += size;
  }
  return out;
}

/**
 * MP4 文件头（moov）里声明了哪些轨：'vide' 画面、'soun' 声音。bytes 是文件开头的一段。
 * 文件头还没完整出现在这段里时返回 undefined（多给些字节再查）；文件头之前就出现了分片或数据，返回 []。
 * 录制用的是分片 MP4，文件头写出后不再改：里面没有 'soun' 的话，后面录到的声音播放器一概读不到。
 */
export function mp4TrackKinds(bytes: Uint8Array): string[] | undefined {
  for (const box of readMp4Boxes(bytes, 0, bytes.length)) {
    if (box.end > bytes.length) return undefined;
    if (box.type === 'moof' || box.type === 'mdat') return [];
    if (box.type !== 'moov') continue;
    return readMp4Boxes(bytes, box.body, box.end)
      .filter((t) => t.type === 'trak')
      .map((trak) => {
        const mdia = readMp4Boxes(bytes, trak.body, trak.end).find((m) => m.type === 'mdia');
        const hdlr = mdia && readMp4Boxes(bytes, mdia.body, mdia.end).find((h) => h.type === 'hdlr');
        // hdlr：版本与标志 4 字节、pre_defined 4 字节，之后是轨的类型
        return hdlr && hdlr.body + 12 <= hdlr.end ? String.fromCharCode(...bytes.subarray(hdlr.body + 8, hdlr.body + 12)) : '';
      });
  }
  return undefined;
}

// ── X 的帖子页、直播/回放页 ──

/** /用户名/status/ID（可带 /video/1、/photo/1 等），或没有用户名的 /i/status/ID、/i/web/status/ID */
const X_STATUS_PATH = /^\/(?:i(?:\/web)?|([A-Za-z0-9_]{1,15}))\/status\/(\d{1,25})(?:\/|$)/;
/** 直播 ID：字母和数字混着的一串（2026-12-31 见到的是 13、14 位）。帖子 ID 是纯数字，两种不会混 */
const X_BROADCAST_ID = /^(?=\d*[A-Za-z])[A-Za-z0-9]{6,32}$/;

/** 这个网址是不是 X 网页版（录制脚本靠它判断自己在哪个站） */
export function isXPage(url: string): boolean {
  return X_PAGES.some((p) => url.startsWith(p));
}

/**
 * X 帖子页的网址 → 帖子 ID 与规范链接。链接去掉 /video/1 和查询参数（分享链接里的 ?s=…&t=… 会标记分享人）。
 * 不是帖子页返回 undefined。
 */
export function parseXStatusUrl(url: string): { id: string; url: string } | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  const full = u.origin + u.pathname;
  const prefix = X_PAGES.find((p) => full.startsWith(p));
  const m = prefix ? X_STATUS_PATH.exec(`/${full.slice(prefix.length)}`) : null;
  return m ? { id: m[2]!, url: `${prefix}${m[1] ?? 'i'}/status/${m[2]}` } : undefined;
}

/** 这个 ID 是不是 X 的直播 ID（不是帖子 ID）：说法、链接按它分 */
export function isXBroadcastId(id: string): boolean {
  return X_BROADCAST_ID.test(id);
}

/** 网址去掉查询参数后，在 X 站内的路径（不带开头的斜杠）；不是 X 返回 undefined */
function xPath(url: string): { prefix: string; path: string } | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  const full = u.origin + u.pathname;
  const prefix = X_PAGES.find((p) => full.startsWith(p));
  return prefix ? { prefix, path: full.slice(prefix.length) } : undefined;
}

/**
 * X 直播/回放页的网址（/i/broadcasts/<ID>，直播中和结束后的回放是同一个网址）→ 直播 ID 与去掉查询参数的规范链接。
 * 不是这种页面返回 undefined；Spaces（/i/spaces/…）等别的 /i/ 页面不算。
 */
export function parseXBroadcastUrl(url: string): { id: string; url: string } | undefined {
  const p = xPath(url);
  const id = p ? /^i\/broadcasts\/([^/]+)(?:\/|$)/.exec(p.path)?.[1] : undefined;
  return p && id && isXBroadcastId(id) ? { id, url: `${p.prefix}i/broadcasts/${id}` } : undefined;
}

/** X 上网址里就写着"看的是哪一条"的页面：帖子页，或直播/回放页 */
export function parseXItemUrl(url: string): { id: string; url: string } | undefined {
  return parseXStatusUrl(url) ?? parseXBroadcastUrl(url);
}

/** 这个链接是不是某个人的 X 主页（/用户名）：直播页上靠它认出作者名 */
export function isXProfileUrl(url: string): boolean {
  return /^[A-Za-z0-9_]{1,15}\/?$/.test(xPath(url)?.path ?? '');
}

/**
 * X 直播/回放页、得到直播间里，正在录的视频是不是被播放器换掉了：网址还是这一场，但录的 <video> 已经不在页面上，或者它换了片源
 * （开录之后片源的地址变了：例如直播结束、同一个 <video> 改放回放）。接着录下去就是另一段内容，所以到此为止、照实说。
 * recordedSrc：第一次真正录到画面时的片源；还没录到时不比（点开始时片源可能还没装上）。
 */
export function xBroadcastReplaced(c: { sameBroadcast: boolean; connected: boolean; src: string; recordedSrc?: string }): boolean {
  return c.sameBroadcast && (!c.connected || (!!c.recordedSrc && c.src !== c.recordedSrc));
}

/**
 * 这个网址是不是 X 的首页信息流（x.com/home：为你推荐 / 正在关注 / 置顶的列表都在这个网址下）。
 * 2026-11-10 起这里也能录（用户要求，见 DECISIONS §55）；个人主页、搜索、书签等别的信息流不算。
 */
export function isXHomeUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const full = u.origin + u.pathname;
  const prefix = X_PAGES.find((p) => full.startsWith(p));
  return !!prefix && /^home\/?$/.test(full.slice(prefix.length));
}

/** 一个视频现在的样子：录制脚本从页面量出来，判断逻辑是纯函数 */
export interface XVideoView {
  /** 正在屏幕里的面积（平方像素），滚到屏幕外是 0 */
  visibleArea: number;
  /** 在全屏视图（/video/1）的弹层里：弹层底下的帖子页还留着一个被盖住的 <video> */
  inDialog: boolean;
  /** 正在播放 */
  playing: boolean;
  /** 播过（位置不在开头） */
  started: boolean;
}

/** 元素的矩形落在视口里的面积 */
export function visibleArea(r: { left: number; top: number; right: number; bottom: number }, viewWidth: number, viewHeight: number): number {
  const w = Math.min(r.right, viewWidth) - Math.max(r.left, 0);
  const h = Math.min(r.bottom, viewHeight) - Math.max(r.top, 0);
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * X 一页有好几个 <video>：回复里的视频常常比主帖的还大（2026-11-06 实测 518×518 对 286×508），所以不能只比大小。
 * 依次看：在屏幕上、在全屏弹层里、正在播、播过、屏幕里的面积；都一样时取页面上靠前的（主帖在前）。
 * 返回下标，一个视频都没有时返回 -1。
 */
export function pickXVideo(videos: readonly XVideoView[]): number {
  const flags = (v: XVideoView) => [v.visibleArea > 0, v.inDialog, v.playing, v.started];
  const better = (a: XVideoView, b: XVideoView) => {
    const [fa, fb] = [flags(a), flags(b)];
    const i = fa.findIndex((f, n) => f !== fb[n]);
    return i >= 0 ? fa[i]! : a.visibleArea > b.visibleArea;
  };
  let best = -1;
  videos.forEach((v, i) => {
    if (best < 0 || better(v, videos[best]!)) best = i;
  });
  return best;
}

/** 首页信息流（X、Instagram）里一个视频现在的样子 */
export interface FeedVideoView {
  /** 正在播放 */
  playing: boolean;
  /** 没有声音：静音，或音量拉到了 0 */
  muted: boolean;
  /** 正在屏幕里的面积（平方像素）。录制脚本只给"在播且有声音"的和上次锁定的那个量，别的给 0 */
  visibleArea: number;
}

/**
 * 首页信息流里录哪个视频（2026-11-10 实测 X 与 Instagram）：信息流里的视频滚到眼前时静音自动播放（muted=true）。
 * X 上还没播过的那些反而是 muted=false、暂停着，所以"没静音"单独说明不了什么；你打开声音的那个才是"在播且有声音"。
 * Instagram 上没播过的也是静音的；打开声音是 muted=false、音量大于 0，静音时音量是 0。
 * 只认正在播放且有声音的（不止一个时取屏幕里更大的，再一样取靠前的）。
 * 一个都没有时，上次锁定的那个（held 是它的下标，没有给 -1）只要还有声音、还在屏幕里就继续算数：
 * 你把它暂停下来截图、或它播完了要按时间段重截时不丢目标；滚出屏幕（X、Instagram 都会暂停它）或被静音就放开。
 * 返回下标，没有可录的返回 -1。
 */
export function pickFeedVideo(videos: readonly FeedVideoView[], held = -1): number {
  let best = -1;
  videos.forEach((v, i) => {
    if (v.playing && !v.muted && (best < 0 || v.visibleArea > videos[best]!.visibleArea)) best = i;
  });
  if (best >= 0) return best;
  const h = videos[held];
  return h && !h.muted && h.visibleArea > 0 ? held : -1;
}

// ── Instagram 的首页信息流 ──

/** 帖子短码：/p/<短码>/ 里的那一段（2026-11-10 实测 11 位，字母、数字、- 和 _） */
const IG_POST_PATH = /^(?:[A-Za-z0-9._]{1,30}\/)?(?:p|reels?|tv)\/([A-Za-z0-9_-]{5,40})\/?$/;
/** 只有一段的路径里不是用户名的那些（站内的功能页） */
const IG_RESERVED = /^(?:p|reels?|tv|explore|stories|direct|accounts|about|legal|developer|web|challenge|emails?)$/i;

/** 这个网址是不是 Instagram 网页版（录制脚本靠它判断自己在哪个站） */
export function isIgPage(url: string): boolean {
  return IG_PAGES.some((p) => url.startsWith(p));
}

/** 网址去掉查询参数后，在 Instagram 站内的路径（不带开头的斜杠）；不是 Instagram 返回 undefined */
function igPath(url: string): { prefix: string; path: string } | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  const full = u.origin + u.pathname;
  const prefix = IG_PAGES.find((p) => full.startsWith(p));
  return prefix ? { prefix, path: full.slice(prefix.length) } : undefined;
}

/**
 * 这个网址是不是 Instagram 的首页信息流（www.instagram.com/，带不带 ?variant=following 都算）。
 * 只有这里能录（用户 2026-11-10 要求，见 DECISIONS §56）；帖子页、Reels、探索、个人主页都不算。
 */
export function isIgHomeUrl(url: string): boolean {
  return igPath(url)?.path === '';
}

/**
 * Instagram 帖子的链接 → 短码与规范链接。信息流里包着发布时间的链接是 /p/<短码>/（视频帖子也是），
 * 另有 /reel/<短码>/、/reels/<短码>/ 和带用户名的写法；规范链接一律写成 /p/<短码>/，查询参数（分享来源等）去掉。
 * 不是帖子链接返回 undefined。
 */
export function parseIgPostUrl(url: string): { id: string; url: string } | undefined {
  const at = igPath(url);
  const code = at ? IG_POST_PATH.exec(at.path)?.[1] : undefined;
  return at && code ? { id: code, url: `${at.prefix}p/${code}/` } : undefined;
}

/** Instagram 个人主页的链接（/用户名/）→ 用户名；帖子、Reels、探索等功能页和别的网站返回 undefined */
export function igProfileName(url: string): string | undefined {
  const name = /^([A-Za-z0-9._]{1,30})\/?$/.exec(igPath(url)?.path ?? '')?.[1];
  return name && !IG_RESERVED.test(name) ? name : undefined;
}

/**
 * Instagram 的视频放到结尾会自己跳回开头接着放（2026-11-10 实测：没有 loop 属性，也看不到"播完"，只看到进度从结尾跳回 0）。
 * YouTube Shorts 也是放完从头再放（2026-11-11 起录 Shorts，见 DECISIONS §66）：不管播放器是靠 loop 属性还是自己跳回开头，看到的都是这样。
 * 上一轮还在结尾附近、这一轮回到了开头，就算放完了一遍：这一段在这里结束，不把第二遍接着录进去。
 */
export function loopedToStart(previousTime: number, currentTime: number, duration: number): boolean {
  return atVideoEnd(previousTime, duration) && currentTime < CLIPS.endSlackSec && currentTime < previousTime;
}

// ── 抖音：精选页、搜索结果页里点开的视频 ──

/** 精选页的路径：jingxuan，或 jingxuan/<类目>（如 travel、beauty） */
const DOUYIN_FEED_PATH = /^jingxuan(?:\/(?!search$)[A-Za-z0-9_-]{1,40})?$/;
/**
 * 搜索结果页的路径：search/<搜索词>，前面可以带着发起搜索时所在页面的路径（2026-11-11 实测：在站内的搜索框里搜，网址是
 * /jingxuan/search/<词>、/follow/search/<词>、/jingxuan/travel/search/<词>、/user/self/search/<词>；直接输网址才是 /search/<词>）。
 * 搜索词在网址里是转了码的一段，不含斜杠；综合、视频等标签只差 type 参数。
 */
const DOUYIN_SEARCH_PATH = /^(?:[^/]+\/){0,3}search\/[^/]{1,600}$/;
/** 视频 ID：一串数字（2026-11-10 实测 19 位） */
const DOUYIN_VIDEO_ID = /^\d{6,25}$/;

/** 这个网址是不是抖音网页版（录制脚本靠它判断自己在哪个站） */
export function isDouyinPage(url: string): boolean {
  return DOUYIN_PAGES.some((p) => url.startsWith(p));
}

/**
 * 抖音精选页里打开了一条视频时的网址 → 视频 ID 与规范链接（2026-11-10 实测）：/jingxuan?modal_id=<视频ID>，
 * 带类目时是 /jingxuan/<类目>?modal_id=<视频ID>。划到下一条视频时 modal_id 跟着变，所以换一条就算换了视频。
 * 链接只留路径和 modal_id，别的查询参数去掉。
 * 搜索结果页里点开的视频（2026-11-11 实测）：/search/<搜索词>?modal_id=<视频ID>&type=general，在站内搜索框里搜出来的前面还带着
 * 当时所在页面的路径（如 /jingxuan/search/<搜索词>?aid=…&modal_id=…，见 DOUYIN_SEARCH_PATH）；页面结构和精选页里点开的一样。
 * 但这种网址从外面直接打开时抖音会把 modal_id 丢掉、只剩搜索结果，回不到这条视频；/jingxuan?modal_id=<同一个ID> 打得开。
 * 所以搜索页上的规范链接写成精选页的那种，搜索词不进链接（也就不进记录）。
 * 没打开视频的页面、/video/<ID>、推荐、个人主页等别的页面返回 undefined。
 */
export function parseDouyinUrl(url: string): { id: string; url: string } | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  const full = u.origin + u.pathname;
  const prefix = DOUYIN_PAGES.find((p) => full.startsWith(p));
  if (!prefix) return undefined;
  const path = full.slice(prefix.length).replace(/\/$/, '');
  const id = u.searchParams.get('modal_id');
  if (!id || !DOUYIN_VIDEO_ID.test(id)) return undefined;
  if (DOUYIN_FEED_PATH.test(path)) return { id, url: `${prefix}${path}?modal_id=${id}` };
  return DOUYIN_SEARCH_PATH.test(path) ? { id, url: `${prefix}jingxuan?modal_id=${id}` } : undefined;
}

// ── B 站：页面主播放器里的视频 ──

/**
 * 海外网络下 B 站把网址改写成带语言的：/zh-Hans/video/…（2026-11-11 实测）；浏览器语言是英文时是 /en/video/…、/en/list/…
 * （2026-11-25 在英文的 Firefox 上实测，DECISIONS §92）。"两个字母-地区或文字"这种带连字符的写法一律去掉；只有两个字母的一段
 * 可能是真的路径（/tv/ 是电视剧频道），只在后面紧跟着视频页、播放列表、番剧、课程、活动页这几种路径时才当语言去掉
 */
const BILI_LOCALE = /^(?:[a-z]{2}-[A-Za-z]{2,4}|[a-z]{2}(?=\/(?:video|list|bangumi|cheese|festival|medialist)\/[^/]))(?:\/|$)/;
/** 普通视频：/video/<BV号>（BV 加 10 位字母数字），老链接是 /video/av<数字> */
const BILI_VIDEO_PATH = /^video\/(BV[0-9A-Za-z]{10}|av\d{1,12})$/;
const BILI_BVID = /^BV[0-9A-Za-z]{10}$/;
/** 番剧影视、课程：/bangumi/play/<ep 或 ss 号>、/cheese/play/<ep 或 ss 号>（ep 是一集，ss 是整季） */
const BILI_EPISODE_PATH = /^(bangumi|cheese)\/play\/((?:ep|ss)\d{1,12})$/;

/** B 站的页面是哪一种：普通视频、番剧影视、课程，或别的带播放器的页面（活动页等，网址里认不出是哪个视频） */
export type BiliPageKind = 'video' | 'bangumi' | 'cheese' | 'page';

/** 这个网址是不是 B 站网页版（录制脚本靠它判断自己在哪个站） */
export function isBiliPage(url: string): boolean {
  return BILI_PAGES.some((p) => url.startsWith(p));
}

/**
 * B 站的网址 → 这一条的 ID 与规范链接（2026-11-11 实测；网址开头带语言的那一段去掉，见 BILI_LOCALE）：
 * - 普通视频 /video/<BV号>：ID 是 BV 号（老链接 /video/av<数字> 就用 av 号）；分 P 的视频换一 P 网址带上 ?p=<第几P>，
 *   ID 写成"BV号.p3"（第 1 P 不带），所以换一 P 就算换了视频。自动连播到下一个视频时网址换成新的 BV 号。
 * - 番剧影视 /bangumi/play/ep<数字>：ID 是 ep 号；从整季的链接 /bangumi/play/ss<数字> 进来时网址不变，ID 是 ss 号
 *   （放的是哪一集由 B 站定），换集、放完自动播下一集时网址换成那一集的 ep 号。
 * - 课程 /cheese/play/<ep 或 ss 号>：ID 前面加 cheese-（课程和番剧的 ep 号是两套）。
 * - 别的页面，网址带 ?bvid=<BV号> 的（播放列表 /list/…、活动页里选了某个视频）：ID 是这个 BV 号，
 *   规范链接写成视频页 /video/<BV号>/——列表的编号（稍后再看、收藏夹）不进链接，也就不进记录。
 * - 再别的页面（kind 是 'page'，例如刚打开的活动页 /festival/<活动名>）：网址里认不出是哪个视频，ID 用路径拼
 *   （festival-2022bnj），链接就是这个页面。这种页面上有没有视频要看页面（录制脚本只在找到主播放器时才认）。
 * 链接只留认得出这一条的部分，别的查询参数（spm_id_from、trackid 等来源标记）去掉。不是 B 站返回 undefined。
 */
export function parseBiliUrl(url: string): { id: string; url: string; kind: BiliPageKind } | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  const full = u.origin + u.pathname;
  const prefix = BILI_PAGES.find((p) => full.startsWith(p));
  if (!prefix) return undefined;
  const path = full.slice(prefix.length).replace(BILI_LOCALE, '').replace(/\/+$/, '');
  const episode = BILI_EPISODE_PATH.exec(path);
  if (episode) return { id: episode[1] === 'cheese' ? `cheese-${episode[2]}` : episode[2]!, url: `${prefix}${episode[1]}/play/${episode[2]}`, kind: episode[1] as 'bangumi' | 'cheese' };
  const bvid = u.searchParams.get('bvid');
  const video = BILI_VIDEO_PATH.exec(path)?.[1] ?? (bvid && BILI_BVID.test(bvid) ? bvid : undefined);
  if (video) {
    const p = u.searchParams.get('p');
    const part = p && /^\d{1,4}$/.test(p) && Number(p) > 1 ? Number(p) : undefined;
    return { id: part ? `${video}.p${part}` : video, url: `${prefix}video/${video}/${part ? `?p=${part}` : ''}`, kind: 'video' };
  }
  const slug = path
    .split('/')
    .map((seg) => seg.replace(/[^A-Za-z0-9_.-]+/g, '_'))
    .filter(Boolean)
    .join('-')
    .slice(0, 60);
  return { id: slug || 'home', url: `${prefix}${path}`, kind: 'page' };
}

// ── 优酷的播放页 ──

/**
 * 优酷的视频 ID（vid）：X 开头，后面是 base64 那样的一串字母数字，结尾最多两个 =（2026-11-18 实测：XNjU4MjM4NjQxNg==、XOTEwODkzODA=）
 */
const YOUKU_VID = /^X[A-Za-z0-9]{6,40}={0,2}$/;
const YOUKU_SHOW_PATH = /^v_show\/id_([^/]+?)(?:\.html)?$/;

/** 这个网址是不是优酷网页版的播放站（v.youku.com；录制脚本靠它判断自己在哪个站） */
export function isYoukuPage(url: string): boolean {
  return YOUKU_PAGES.some((p) => url.startsWith(p));
}

/**
 * 优酷播放页的网址 → 视频 ID 与规范链接（2026-11-18 实测）：
 * - /v_show/id_<视频ID>.html：播放页本身；换集、放完自动播下一集时网址换成那一集的（不重新加载页面）；
 * - /video?vid=<视频ID>：站内列表、推荐里的链接是这种，打开后跳到 /v_show/id_<视频ID>.html（查询参数里的 = 常写成 %3D）；
 * - /video?s=<节目ID>：整部剧、整个节目的链接，打开后跳到某一集的 /v_show/…：网址里没有视频 ID，不认（跳过去以后就认得了）。
 * 规范链接是 /v_show/id_<视频ID>.html：节目 ID（s）、来源标记（spm、scm）都去掉——打开它优酷自己会补上节目 ID。
 * 不是播放页返回 undefined。
 */
export function parseYoukuUrl(url: string): { id: string; url: string } | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  const full = u.origin + u.pathname;
  const prefix = YOUKU_PAGES.find((p) => full.startsWith(p));
  if (!prefix) return undefined;
  const path = full.slice(prefix.length);
  const show = YOUKU_SHOW_PATH.exec(path)?.[1];
  let raw: string | undefined;
  if (show) {
    try {
      raw = decodeURIComponent(show);
    } catch {
      return undefined;
    }
  } else if (/^video\/?$/.test(path)) raw = u.searchParams.get('vid') ?? undefined;
  return raw && YOUKU_VID.test(raw) ? { id: raw, url: `${prefix}v_show/id_${raw}.html` } : undefined;
}

// ── 腾讯视频的播放页 ──

/**
 * 腾讯视频的 ID 都是一串小写字母和数字（2026-12-02 实测）：专辑 ID（cid，一部剧、一档节目、一部电影）15 位（mzc002008uqklqb），
 * 视频 ID（vid，一集、一期、一个视频）11 位（f4101lkpffa）。长度放宽一些，免得腾讯改了位数就认不出。
 */
const QQ_ID = '[A-Za-z0-9]{6,20}';
const QQ_COVER_PATH = new RegExp(`^x/cover/(${QQ_ID})/(${QQ_ID})(?:\\.html)?$`);
const QQ_PAGE_PATH = new RegExp(`^x/page/(${QQ_ID})(?:\\.html)?$`);

/** 这个网址是不是腾讯视频网页版（v.qq.com；录制脚本靠它判断自己在哪个站） */
export function isQqPage(url: string): boolean {
  return QQ_PAGES.some((p) => url.startsWith(p));
}

/**
 * 腾讯视频播放页的网址 → 视频 ID 与规范链接（2026-12-02 实测）：
 * - /x/cover/<专辑ID>/<视频ID>.html：剧集、电影、综艺、动漫等的播放页；换集、放完自动播下一集时网址换成那一集的（不重新加载页面）；
 * - /x/page/<视频ID>.html：不属于哪个专辑的单个视频；属于某个专辑的视频用这种网址打开，腾讯会把网址换成上面那种；
 * - /x/cover/<专辑ID>.html：整部剧、整档节目的链接，打开后网址换成某一集的：网址里没有视频 ID，不认（换过去以后就认得了）。
 * ID 是视频 ID（专辑 ID 不算在里面：同一个视频两种网址是同一条）。规范链接只留路径：来源标记（ptag、vfm、spm 等）、
 * 起始时间（start）这些查询参数都去掉。首页、频道页、搜索等别的页面返回 undefined。
 */
export function parseQqUrl(url: string): { id: string; url: string } | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  const full = u.origin + u.pathname;
  const prefix = QQ_PAGES.find((p) => full.startsWith(p));
  if (!prefix) return undefined;
  const path = full.slice(prefix.length);
  const cover = QQ_COVER_PATH.exec(path);
  if (cover) return { id: cover[2]!, url: `${prefix}x/cover/${cover[1]}/${cover[2]}.html` };
  const page = QQ_PAGE_PATH.exec(path)?.[1];
  return page ? { id: page, url: `${prefix}x/page/${page}.html` } : undefined;
}

/** 腾讯视频播放器里放正片用的一个 <video> 现在的样子：录制脚本从页面量出来，判断逻辑是纯函数 */
export interface QqVideoView {
  /** 藏着：visibility 是 hidden，或 display 是 none */
  hidden: boolean;
  /** 已经载入了片源（readyState 大于 0） */
  loaded: boolean;
}

/**
 * 腾讯视频的播放器备着两个 <video> 轮换着放正片（2026-12-02 实测）：在放的那个看得见，另一个藏着（visibility: hidden）、没有片源；
 * 换一集时换到另一个上，原来那个藏起来。取看得见的那个；万一两个都看得见（换集的一瞬间），取已经载入片源的，再一样取前面的。
 * 都藏着时不拿藏着的顶替。返回下标，没有返回 -1。
 */
export function pickQqVideo(videos: readonly QqVideoView[]): number {
  let best = -1;
  videos.forEach((v, i) => {
    if (!v.hidden && (best < 0 || (v.loaded && !videos[best]!.loaded))) best = i;
  });
  return best;
}

// ── 爱奇艺的播放页 ──

/**
 * 爱奇艺的视频 ID：播放页网址里 v_ 后面那一串小写字母和数字（2026-12-12 实测 10、11 位：1hgyraojqjc、ghn8y6x05s）。
 * 长度放宽一些，免得爱奇艺改了位数就认不出。
 */
const IQIYI_PLAY_PATH = /^v_([A-Za-z0-9]{6,20})\.html$/;

/** 这个网址是不是爱奇艺网页版（www.iqiyi.com；录制脚本靠它判断自己在哪个站） */
export function isIqiyiPage(url: string): boolean {
  return IQIYI_PAGES.some((p) => url.startsWith(p));
}

/**
 * 爱奇艺播放页的网址 → 视频 ID 与规范链接（2026-12-12 实测）：/v_<视频ID>.html——剧集的一集、综艺的一期、一部电影各有自己的 ID；
 * 换集、放完自动播下一集时网址换成那一集的（不重新加载页面），所以换一集就算换了视频。
 * 规范链接只留路径：来源标记（e2、qyTrace、cschn、cxid、posterid、rpage、vfrm 等）这些查询参数都去掉。结尾的 .html 不能省（省了是 404，当天实测）。
 * 专辑介绍页（/a_<专辑ID>.html，上面没有播放器）、站内的跳转链接（/tvg/to_page_url?…，服务器跳到播放页）、首页、频道页等别的页面返回 undefined。
 */
export function parseIqiyiUrl(url: string): { id: string; url: string } | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  const full = u.origin + u.pathname;
  const prefix = IQIYI_PAGES.find((p) => full.startsWith(p));
  const id = prefix ? IQIYI_PLAY_PATH.exec(full.slice(prefix.length))?.[1] : undefined;
  return prefix && id ? { id, url: `${prefix}v_${id}.html` } : undefined;
}

// ── 芒果TV的播放页 ──

/**
 * 芒果TV播放页的路径（2026-12-28 实测）：b/<专辑ID>/<视频ID>.html 是一般的播放页；l/<播单ID>/<视频ID>.html 是频道页上一场晚会的链接；
 * s/<视频ID>.html 只在页面脚本的路由表里见过，没有打开核实。ID 都是数字（实测专辑 6 位、播单 9 位、视频 8 位，长度放宽一些）。
 */
const MGTV_PLAY_PATH = /^(?:([bl])\/(\d{1,12})|s)\/(\d{4,12})\.html$/;

/** 这个网址是不是芒果TV网页版（www.mgtv.com；录制脚本靠它判断自己在哪个站） */
export function isMgtvPage(url: string): boolean {
  return MGTV_PAGES.some((p) => url.startsWith(p));
}

/**
 * 芒果TV播放页的网址 → 视频 ID 与规范链接（见 MGTV_PLAY_PATH）：剧集的一集、综艺的一期、一条短片各有自己的视频 ID；
 * 换集、点推荐的短片时网址换成那一个的（不重新加载页面），所以换一集就算换了视频。
 * 规范链接只留路径：来源标记（fpa、fpos、lastp 等）这些查询参数都去掉。首页、频道页、片库列表等别的页面返回 undefined。
 */
export function parseMgtvUrl(url: string): { id: string; url: string } | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  const full = u.origin + u.pathname;
  const prefix = MGTV_PAGES.find((p) => full.startsWith(p));
  const m = prefix ? MGTV_PLAY_PATH.exec(full.slice(prefix.length)) : null;
  return prefix && m ? { id: m[3]!, url: `${prefix}${m[1] ? `${m[1]}/${m[2]}` : 's'}/${m[3]}.html` } : undefined;
}

/** 芒果TV播放器的广告层里一块"视频类"内容（.as_stage-item--video）现在的样子：录制脚本从页面量出来，判断逻辑是纯函数 */
export interface MgtvAdStageView {
  /** 显示着（没有被 display: none 藏起来） */
  shown: boolean;
  /** 里面有 <video>：广告自己的视频已经放进来了 */
  hasVideo: boolean;
  /** 里面有没有东西 */
  empty: boolean;
  /** 里面是片中广告前的倒计时（"即将进入广告"），这时正片还在放 */
  countdown: boolean;
}

/**
 * 芒果TV：广告层里的这一块算不算"正在放广告"（2026-12-28 读播放器自己公开的广告脚本得出，见 DECISIONS §153）。
 * 片头、片中的贴片广告各自另用一个 <video>，装在"视频类"的一块里；有广告的 <video> 就算。<video> 还没放进来、
 * 里面已经有别的东西（广告刚要开始）也算；只有片中广告前的倒计时不算——那几秒放的还是正片。
 */
export function mgtvAdStage(s: MgtvAdStageView): boolean {
  return s.shown && (s.hasVideo || (!s.empty && !s.countdown));
}

// ── 得到的直播间和课节页 ──

/**
 * 得到网页版里带播放器的页面（2026-12-31 实测），都是一般的路径，不是活动页那种 #/ 路由：
 * - live：直播间 /live/detail?id=<直播ID>。预告、直播中、回放是同一个网址，ID 实测 64 位字母数字；
 * - lesson：课节页 /course/article?id=<课节ID>（视频课的一讲；音频、文稿的也是这个网址），ID 实测 30 位。换到下一讲时网址换成那一讲的，页面不重新加载。
 */
export type DedaoPageKind = 'live' | 'lesson';
const DEDAO_PATHS: Record<string, DedaoPageKind> = { 'live/detail': 'live', 'course/article': 'lesson' };
const DEDAO_ID = /^[A-Za-z0-9]{16,100}$/;

/** 这个网址是不是得到网页版（www.dedao.cn；录制脚本靠它判断自己在哪个站） */
export function isDedaoPage(url: string): boolean {
  return DEDAO_PAGES.some((p) => url.startsWith(p));
}

/**
 * 得到的直播间、课节页网址 → ID 与规范链接（见 DedaoPageKind）。规范链接只留 id，来源标记等别的参数都去掉。
 * 首页、课程目录（/course/detail）、活动页（/activity#/…）、分享页（/share/…）、电子书等别的页面返回 undefined。
 */
export function parseDedaoUrl(url: string): { id: string; url: string; kind: DedaoPageKind } | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  const full = u.origin + u.pathname;
  const prefix = DEDAO_PAGES.find((p) => full.startsWith(p));
  if (!prefix) return undefined;
  const path = full.slice(prefix.length).replace(/\/$/, '');
  const kind = Object.hasOwn(DEDAO_PATHS, path) ? DEDAO_PATHS[path] : undefined;
  const id = u.searchParams.get('id');
  return kind && id && DEDAO_ID.test(id) ? { id, url: `${prefix}${path}?id=${id}`, kind } : undefined;
}

// ── 酷播的播放页 ──

const KUBB_ID = /^[A-Za-z0-9_-]{6,24}$/;
const KUBB_PLAY_PATH = /^play\/([A-Za-z0-9_-]{6,24})\/?$/;

/** 这个网址是不是酷播网页版（录制脚本靠它判断自己在哪个站） */
export function isKubbPage(url: string): boolean {
  return KUBB_PAGES.some((p) => url.startsWith(p));
}

/**
 * 酷播播放页的网址 → 这一条的 ID 与规范链接（2026-11-10 实测）：/play/<影片ID>；剧集换集（你点的或自动播下一集）时网址带上
 * ?id=<分集ID>，不带时是站点替你接着看的那一集。ID 是"影片ID"或"影片ID.分集ID"，所以换一集就算换了视频。
 * 链接只留这两项，别的查询参数去掉。不是播放页返回 undefined。
 */
export function parseKubbPlayUrl(url: string): { id: string; url: string } | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  const full = u.origin + u.pathname;
  const prefix = KUBB_PAGES.find((p) => full.startsWith(p));
  const show = prefix ? KUBB_PLAY_PATH.exec(full.slice(prefix.length))?.[1] : undefined;
  if (!prefix || !show) return undefined;
  const raw = u.searchParams.get('id');
  const episode = raw && KUBB_ID.test(raw) ? raw : undefined;
  return { id: episode ? `${show}.${episode}` : show, url: `${prefix}play/${show}${episode ? `?id=${episode}` : ''}` };
}

/**
 * 酷播的片头广告和正片用同一个 <video> 放（2026-11-10 实测）：正片是 blob: 流，广告是直接给地址的短片（实测 20 秒）。
 * 地址不是 blob:、时长又不超过 CLIPS.kubbAdMaxSec 的算广告。时长还不知道时不算：宁可漏判，也不把正片当成广告一直不录。
 */
export function isKubbAd(currentSrc: string, duration: number): boolean {
  return !!currentSrc && !currentSrc.startsWith('blob:') && Number.isFinite(duration) && duration > 0 && duration <= CLIPS.kubbAdMaxSec;
}

/**
 * 爱奇艺：这个 <video> 是不是"刚换上一个从头放起的片源、还说不准是不是广告"。
 * 广告和正片用同一个 <video> 放，认广告靠广告层里的倒计时，而倒计时比广告的第一帧晚出来 0.1 秒左右（2026-12-12 实测）——
 * 这零点几秒里先按广告对待（不录、不截），倒计时出来就接着当广告，没出来就照常录。条件都满足才算：
 * 片源换上来不到 CLIPS.iqiyiFreshSourceMs 毫秒（sinceMs：录制脚本看到它换了以后过了多久）、播放位置还在开头（广告总是从头放；
 * 广告放完回到正片中间、你拖过进度的都不算）、时长还不知道或短于 CLIPS.iqiyiAdMaxSec（长视频的时长一出来就放行，开头一帧不少）。
 */
export function iqiyiFreshSource(s: { hasSrc: boolean; sinceMs: number; currentTime: number; duration: number }): boolean {
  if (!s.hasSrc || !(s.sinceMs < CLIPS.iqiyiFreshSourceMs)) return false;
  if (!(s.currentTime < 0.5)) return false;
  return !(Number.isFinite(s.duration) && s.duration >= CLIPS.iqiyiAdMaxSec);
}

// ── YouTube：播放页与 Shorts ──

/**
 * YouTube 这个网址上正在看的视频装在哪个播放器里（播放器根元素的 ID）。2026-11-11 核实真实页面里的播放器配置：
 * 播放页（/watch、直播 /live/…）是 #movie_player；Shorts（/shorts/<ID>）是 #shorts-player
 * （WEB_PLAYER_CONTEXT_CONFIG_ID_KEVLAR_SHORTS 的 rootElementId）。
 * Shorts 页面上还留着一个藏起来的 #movie_player（直接打开 Shorts 时也有；从播放页站内跳过来时里面还是上一个视频），
 * 所以 Shorts 上只认 #shorts-player，找不到也不退回去找 #movie_player。不是视频页返回 undefined。
 */
export function youtubePlayerId(href: string): 'movie_player' | 'shorts-player' | undefined {
  const { videoId, shorts } = videoIdFromUrl(href);
  if (!videoId) return undefined;
  return shorts ? 'shorts-player' : 'movie_player';
}

// ── 开录前检查 ──

export interface ClipStartRequest {
  mode: ClipMode;
  start?: number;
  end?: number;
}

export interface ClipStartContext {
  /** 不给时是 YouTube */
  site?: ClipSite;
  /** X 的首页信息流（不是帖子页）：视频和帖子都是从信息流里认出来的，不能录时的说法不同 */
  feed?: boolean;
  enabled: boolean;
  videoId: string | null;
  hasVideo: boolean;
  /** 已经在录（同一时间只录一段） */
  busy: boolean;
  duration: number;
  currentTime: number;
  ended: boolean;
  maxSec: number;
  /** 芒果TV：正在放片头广告，正片的 <video> 还没放进页面（不能录时照实说是在等广告） */
  prerollOnly?: boolean;
}

/** 时间段是否可录：返回问题说明，没问题返回 undefined */
export function checkRange(start: number | null | undefined, end: number | null | undefined, duration: number, maxSec: number): string | undefined {
  if (start == null || !Number.isFinite(start)) return '起点格式不对：写成 12:03、1:02:03 或秒数';
  if (end == null || !Number.isFinite(end)) return '终点格式不对：写成 12:03、1:02:03 或秒数';
  if (start < 0) return '起点不能早于 0:00';
  if (end <= start) return '终点要晚于起点';
  if (end - start < CLIPS.minRangeSec) return `片段至少 ${CLIPS.minRangeSec} 秒`;
  if (Number.isFinite(duration) && duration > 0 && start >= duration) return `起点超出了视频时长（${formatTimecode(duration)}）`;
  if (end - start > maxSec) return `片段超过了单段时长上限（${formatTimecode(maxSec)}，设置页可改）`;
  return undefined;
}

const CLIP_UNAVAILABLE_TEXT: Record<ClipSite, { noPage: string; noVideo: string }> = {
  youtube: { noPage: '这个页面不是视频播放页', noVideo: '没找到播放器里的视频，等视频开始播放后再试' },
  xhs: { noPage: '这个页面不是笔记详情：打开一篇视频笔记再录', noVideo: '这篇笔记里没有视频（图文笔记录不了）；视频笔记等画面出来后再试' },
  x: { noPage: '这个页面不是帖子详情或直播/回放页，也不是首页信息流：点开一条带视频的帖子或一场直播再录', noVideo: '这条帖子里没有视频；有视频的话等画面出来后再试' },
  kubb: { noPage: '这个页面不是播放页：点开一部影片再录', noVideo: '没找到播放器里的视频，等画面出来后再试' },
  // Instagram 只在首页信息流上录，"没有视频"的说法在 FEED_TEXT 里；这里的 noVideo 用不到，留着是为了每个站都有一句
  ig: { noPage: '这个页面不是 Instagram 的首页信息流：回到首页（www.instagram.com）再录', noVideo: '没找到正在播放的视频，等画面出来后再试' },
  douyin: { noPage: '这个页面上没有点开的抖音视频：在精选页（www.douyin.com/jingxuan）或搜索结果里点开一条视频再录', noVideo: '没找到这条视频的画面，等它开始播放后再试' },
  bilibili: { noPage: '这个页面上没有 B 站的播放器：打开一个视频、番剧、课程或活动的播放页再录（封面上悬停时的小预览不算）', noVideo: '没找到播放器里的视频，等画面出来后再试' },
  youku: { noPage: '这个页面不是优酷的播放页：点开一集或一部影片再录', noVideo: '没找到播放器里的视频，等画面出来后再试' },
  qq: { noPage: '这个页面不是腾讯视频的播放页：点开一集、一部影片或一个视频再录', noVideo: '没找到播放器里的视频，等正片的画面出来后再试' },
  iqiyi: { noPage: '这个页面不是爱奇艺的播放页：点开一集、一期节目或一部影片再录', noVideo: '没找到播放器里的视频，等画面出来后再试' },
  mgtv: { noPage: '这个页面不是芒果TV的播放页：点开一集、一期节目或一部影片再录', noVideo: '没找到播放器里的视频，等正片的画面出来后再试' },
  dedao: {
    noPage: '这个页面不是得到的直播间：从得到首页的"精彩直播"点"查看直播"，进到网页直播间再录（活动页、课程目录上没有能录的播放器）',
    noVideo: '没找到播放器里的视频：还没开播的等开播，页面上写着"请刷新试试"的先刷新一下页面；只有音频或文稿的课没有画面，录不了',
  },
};

/** X 的直播/回放页上还没有视频（刚打开、还没载入，或这一场看不了） */
const X_BROADCAST_NO_VIDEO = '这场直播的画面还没出来：等它载入，或在播放器上点一次播放再试（还没开播的、看不了回放的录不了）';

/** 芒果TV的片头广告放着时正片还没放进页面：不是"没有视频"，照实说 */
const PREROLL_ONLY = '正在放片头广告，正片还没出来：等广告放完再试';

/** 首页信息流（X、Instagram）上不能录的原因：没有锁定的视频；锁定了视频但认不出它属于哪条帖子（广告没有帖子链接） */
const FEED_TEXT = {
  noVideo: '信息流里没有正在播放、开着声音的视频：把想录的那个视频的声音打开再录（静音自动播放的不算）',
  // X 上还能点开帖子去帖子页录；Instagram 只有首页能录
  noPost: { x: '认不出这个视频属于哪条帖子（广告没有帖子链接）：点开帖子再录', ig: '认不出这个视频属于哪条帖子（广告没有帖子链接）：这个视频录不了' },
};

/** 这个页面现在为什么录不了（侧边栏显示、开录前检查共用）；能录返回 undefined */
export function clipUnavailable(site: ClipSite, c: Pick<ClipStartContext, 'enabled' | 'videoId' | 'hasVideo' | 'feed' | 'prerollOnly'>): string | undefined {
  if (!c.enabled) return '片段录制已在设置中关闭';
  if ((site === 'x' || site === 'ig') && c.feed) return !c.hasVideo ? FEED_TEXT.noVideo : !c.videoId ? FEED_TEXT.noPost[site] : undefined;
  if (!c.videoId) return CLIP_UNAVAILABLE_TEXT[site].noPage;
  if (!c.hasVideo) {
    if (site === 'x' && isXBroadcastId(c.videoId)) return X_BROADCAST_NO_VIDEO;
    return c.prerollOnly ? PREROLL_ONLY : CLIP_UNAVAILABLE_TEXT[site].noVideo;
  }
  return undefined;
}

/** 播放位置已到视频结尾（离结尾不到 CLIPS.endSlackSec）；时长未知时不算 */
export function atVideoEnd(currentTime: number, duration: number): boolean {
  return Number.isFinite(duration) && duration > 0 && currentTime >= duration - CLIPS.endSlackSec;
}

/** 开始录制前的检查：返回问题说明（用人话），没问题返回 undefined */
export function checkClipStart(req: ClipStartRequest, c: ClipStartContext): string | undefined {
  const unavailable = clipUnavailable(c.site ?? 'youtube', c);
  if (unavailable) return unavailable;
  if (c.busy) return '已经在录一段了：先停止这一段';
  if (req.mode === 'range') {
    // 时长未知（直播等）时不限制起点
    const duration = Number.isFinite(c.duration) ? c.duration : 0;
    return checkRange(req.start, req.end, duration, c.maxSec);
  }
  if (c.ended) return '视频已经播完了：拖回想录的位置再开始';
  return undefined;
}

// ── Capture 截图 ──

export interface ClipCaptureContext extends Pick<ClipStartContext, 'site' | 'feed' | 'enabled' | 'videoId' | 'hasVideo' | 'prerollOnly'> {
  ad: boolean;
  /** 受版权保护：画上去是黑的，不绕过 */
  drm: boolean;
  /** 有可显示的画面、不在跳转中（跳转时画面还是旧的，时间却是新的，文件名会对不上） */
  ready: boolean;
}

/** 截图前的检查：返回问题说明（用人话），没问题返回 undefined。录制中也能截，所以这里不看 busy */
export function checkCapture(c: ClipCaptureContext): string | undefined {
  const unavailable = clipUnavailable(c.site ?? 'youtube', c);
  if (unavailable) return unavailable;
  if (c.ad) return '正在播广告：广告结束后再截图';
  if (c.drm) return '这个视频受版权保护（DRM），浏览器不允许截图';
  if (!c.ready) return '画面还没准备好（缓冲或跳转中）：等画面出来再截图';
  return undefined;
}

/**
 * Capture 走一条专用的连接（DECISIONS §159）：侧边栏连上来（按下鼠标的那一刻）→ 发 ClipCaptureRequest →
 * 内容脚本在同一次处理里截下这一帧，先回 caught（截没截到、是哪一帧），紧跟着把图一块块送过去。中间不用再来回问，
 * 页面忙的时候每多一个来回就要多等一轮。任何一头断开就是不要了，没送出去的跟着释放。
 */
export const CLIP_CAPTURE_PORT = 'tubemuse:clips:capture';

export interface ClipCaptureRequest {
  type: 'grab';
  /** 你按下去的时刻（Date.now()）：页面忙得晚了才处理到时，用它算出这一帧比你点的晚了多少 */
  at: number;
}

export interface ClipCaptureCaught {
  type: 'caught';
  videoId: string;
  title?: string;
  /** 这一帧的播放位置（秒） */
  time: number;
  width: number;
  height: number;
  /** 视频在放、而这一帧比你按下去晚了多少毫秒（页面当时在忙，或者 X 在切清晰度）；暂停着时画面没动，是 0 */
  lateMs: number;
  /** 只有 X：为这一帧切清晰度的情况（DECISIONS §162）。没有这一项 = 不用切，截到的就是最高档 */
  quality?: XQualityNote;
}

/** 图的一块（base64）。rgb：没压缩的像素（Chrome），由侧边栏编成 PNG；png：已经在页面里编好的 PNG（Firefox） */
export interface ClipCapturePart {
  type: 'part';
  format: 'rgb' | 'png';
  index: number;
  parts: number;
  data: string;
}

export type ClipCaptureReply = ClipCaptureCaught | ClipCapturePart | { type: 'failed'; message: string };

/** 这一帧比按下去晚了多少。暂停着时晚多久都是同一个画面；两边是同一台电脑的时钟，被人调过时可能是负的 */
export function captureLateMs(at: unknown, now: number, playing: boolean): number {
  if (!playing || typeof at !== 'number' || !Number.isFinite(at)) return 0;
  return Math.max(0, Math.round(now - at));
}

/** 视频画面没有透明的地方：RGBA 去掉 A，要传的少四分之一 */
export function dropAlpha(rgba: Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array((rgba.length / 4) * 3);
  for (let i = 0, o = 0; i < rgba.length; i += 4) {
    out[o++] = rgba[i]!;
    out[o++] = rgba[i + 1]!;
    out[o++] = rgba[i + 2]!;
  }
  return out;
}

/** 字节切成几块（runtime 消息只能传 JSON，单条上限 64 MB），每块转成 base64 时才占内存 */
export function* captureParts(bytes: Uint8Array, format: ClipCapturePart['format'], size: number = CLIPS.captureChunkBytes): Generator<ClipCapturePart> {
  const parts = Math.max(1, Math.ceil(bytes.length / size));
  for (let index = 0; index < parts; index++) yield { type: 'part', format, index, parts, data: bytesToBase64(bytes.subarray(index * size, (index + 1) * size)) };
}

/** 浏览器自带的 base64 转换（Chrome 140、Firefox 133 起有）：未压缩的 1080p 一帧 8 MB，用它是几毫秒，自己拼要上百毫秒 */
type NativeBase64 = { toBase64?: () => string };
type NativeBase64Ctor = { fromBase64?: (text: string) => Uint8Array<ArrayBuffer> };

export function bytesToBase64(bytes: Uint8Array): string {
  const native = (bytes as NativeBase64).toBase64;
  if (typeof native === 'function') return native.call(bytes);
  let bin = '';
  // String.fromCharCode 的参数个数有上限：分段转
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const native = (Uint8Array as NativeBase64Ctor).fromBase64;
  if (typeof native === 'function') return native.call(Uint8Array, b64);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ── 快进 / 后退（用户 2026-12-17 要求，见 DECISIONS §110；秒级间隔是 2026-12-23 用户要求，见 §126）──
// 「录制片段」卡片里一组：« 后退 [间隔 ▾] 前进 »。间隔是下拉里的一档（5 / 10 / 15 / 30 秒，1–10 分钟）或自定义；跳只改这个 <video> 的播放位置，
// 和你拖进度条一样，不暂停、不播放。没在录的时候才能跳（录制中跳会把这一段剪开，按时间段截取时还会出了时间段）。

/** 下拉里的档位（秒）：5 / 10 / 15 / 30 秒，接着 1–10 分钟每分钟一档 */
export const CLIP_JUMP_PRESETS: readonly number[] = [...CLIPS.jump.presetSeconds, ...CLIPS.jump.presetMinutes.map((m) => m * 60)];

/** 这个间隔是不是下拉里的一档 */
export const isJumpPreset = (sec: number): boolean => CLIP_JUMP_PRESETS.includes(sec);

/** 自定义输入框里光写一个数时按什么单位算 */
export type ClipJumpUnit = typeof DEFAULT_SETTINGS.clips.jumpUnit;

/** 单位在界面上怎么写；顺序就是单位下拉里的顺序 */
export const CLIP_JUMP_UNITS: readonly { unit: ClipJumpUnit; label: string }[] = [
  { unit: 'sec', label: '秒' },
  { unit: 'min', label: '分钟' },
];

/** 设置里存的间隔（clips.jumpSec，导入的数据也走这里）：取整到秒、夹到自定义允许的范围里；不是数时回到默认 */
export function sanitizeJumpSec(x: unknown): number {
  if (typeof x !== 'number' || !Number.isFinite(x)) return DEFAULT_SETTINGS.clips.jumpSec;
  return Math.min(CLIPS.jump.customMaxSec, Math.max(CLIPS.jump.customMinSec, Math.round(x)));
}

/** 设置里存的单位（clips.jumpUnit，导入的数据也走这里）：不是"秒 / 分钟"时回到默认 */
export function sanitizeJumpUnit(x: unknown): ClipJumpUnit {
  return x === 'sec' || x === 'min' ? x : DEFAULT_SETTINGS.clips.jumpUnit;
}

/** 间隔怎么说："1 分钟""2.5 分钟""2 分 20 秒""45 秒"（半分钟写小数，别的写几分几秒） */
export function jumpLabel(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} 秒`;
  if (s % 60 === 0) return `${s / 60} 分钟`;
  if (s % 30 === 0) return `${(s / 60).toFixed(1)} 分钟`;
  return `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
}

/**
 * 自定义输入框里先填什么（切到"自定义"、换单位时）：按秒填时就是秒数（"45""150"）；
 * 按分钟填时，整分钟、0.1 分钟写分钟数（"15""2.5"），别的写成 m:ss（"2:20""0:45"）。填回去还是同一个间隔
 */
export function jumpInputText(sec: number, unit: ClipJumpUnit = 'min'): string {
  const s = Math.max(0, Math.round(sec));
  if (unit === 'sec') return String(s);
  if (s % 6 === 0) return (s / 60).toFixed(1).replace(/\.0$/, '');
  return formatTimecode(s);
}

/** 全角的数字、字母、小数点、冒号换成半角：中文输入法下直接打也认 */
const halfWidth = (s: string) => s.replace(/[０-９Ａ-Ｚａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[．。]/g, '.').replace(/：/g, ':');

const JUMP_NUM = String.raw`\d+(?:\.\d+)?`;
/** 自己带着单位的写法："45s""45秒""2分钟""1分30秒""1m30s""1.5h"；最后一个数可以不带单位（"2分30"= 2 分 30 秒，"1小时30"= 1 小时 30 分） */
const JUMP_WITH_UNITS = new RegExp(`^(?:(${JUMP_NUM})(?:个?小时|hours?|hrs?|h))?(?:(${JUMP_NUM})(?:分钟|分|minutes?|mins?|m))?(?:(${JUMP_NUM})(秒钟|秒|seconds?|secs?|s)?)?$`);

/** 带单位的写法是多少秒；不是这种写法（或一个单位都没带）时 null */
function parseJumpWithUnits(s: string): number | null {
  const m = JUMP_WITH_UNITS.exec(s);
  if (!m) return null;
  const [, h, min, last, lastUnit] = m;
  // 一个单位都没带的（光一个数）不归这里管：那是按输入框旁边选的单位算的
  if (h === undefined && min === undefined && !lastUnit) return null;
  // 最后一个数没带单位：跟在"小时"后面的是分钟，跟在"分"后面的是秒
  const tailIsMinutes = last !== undefined && !lastUnit && h !== undefined && min === undefined;
  return Number(h ?? 0) * 3600 + Number(min ?? 0) * 60 + Number(last ?? 0) * (tailIsMinutes ? 60 : 1);
}

/** 现在这个单位下怎么填（提示和报错里用） */
const JUMP_HOW: Record<ClipJumpUnit, string> = {
  sec: '现在按秒填，如 45 就是 45 秒；也可以写 2分30秒、2:30',
  min: '现在按分钟填，如 15、2.5（2 分 30 秒）；也可以写 45s、45秒、0:45',
};

/** 输入框空着时里面的灰字：当前单位下填什么 */
export function jumpPlaceholder(unit: ClipJumpUnit): string {
  return unit === 'sec' ? '秒数，如 45' : '分钟数，如 2.5';
}

/** 鼠标停在输入框上时的说明：当前单位下怎么填、还认哪些写法 */
export function jumpInputHint(unit: ClipJumpUnit): string {
  return `${JUMP_HOW[unit]}。最短 ${jumpLabel(CLIPS.jump.customMinSec)}，最长 ${jumpLabel(CLIPS.jump.customMaxSec)}`;
}

/**
 * 你在"自定义"里填的间隔。光写一个数（可带小数）按 unit 算：按秒填时 "45" 就是 45 秒，按分钟填时 "2.5" 是 2 分 30 秒。
 * 自己带着单位的不管 unit："45s""45秒""2分钟""1分30秒"，以及 m:ss / h:mm:ss（"0:45""2:30"）。
 * 认得出、又在范围里时给出秒数（取整到秒）；不然给出用人话说的原因，写明当前单位下怎么填
 */
export function checkJumpInput(input: string, unit: ClipJumpUnit = 'min'): { sec: number } | { problem: string } {
  const shown = input.trim();
  const half = halfWidth(shown).toLowerCase();
  // 数和单位之间的空格不算（"45 秒""1 分 30 秒"）；两个数之间隔着空格的不拼成一个数（"5 5"不是 55）
  const s = /\d\s+\d/.test(half) ? null : half.replace(/\s+/g, '');
  if (s === '') return { problem: `填上间隔：${JUMP_HOW[unit]}` };
  let sec: number | null = null;
  if (s === null) sec = null;
  else if (/^\d+(?:\.\d+)?$/.test(s)) sec = Number(s) * (unit === 'sec' ? 1 : 60);
  else if (s.includes(':')) sec = parseTimecode(s);
  else sec = parseJumpWithUnits(s);
  if (sec === null || !Number.isFinite(sec)) return { problem: `认不出"${shown}"：${JUMP_HOW[unit]}` };
  sec = Math.round(sec);
  const min = CLIPS.jump.customMinSec;
  const max = CLIPS.jump.customMaxSec;
  if (sec < min) return { problem: unit === 'sec' ? `间隔至少 ${jumpLabel(min)}（填 ${min}）` : `间隔至少 ${jumpLabel(min)}：把后面的单位换成"秒"填 ${min}，或直接写 ${min}s` };
  if (sec > max) return { problem: unit === 'sec' ? `间隔最长 ${max} 秒（${jumpLabel(max)}）` : `间隔最长 ${jumpLabel(max)}` };
  return { sec };
}

/** 侧边栏发来的跳转秒数：有限、不为 0、一次不超过自定义允许的最长间隔；别的不认 */
export function parseClipJump(by: unknown): number | undefined {
  return typeof by === 'number' && Number.isFinite(by) && by !== 0 && Math.abs(by) <= CLIPS.jump.customMaxSec ? by : undefined;
}

export interface ClipJumpContext extends Pick<ClipStartContext, 'site' | 'feed' | 'enabled' | 'videoId' | 'hasVideo' | 'prerollOnly'> {
  /** 正在录一段（含暂停着、正在收尾） */
  recording: boolean;
  /** 正在放广告（认得出的那些，见各站的 adShowing） */
  ad: boolean;
  /** 视频已经载入到能跳的程度（知道时长、读得到位置） */
  loaded: boolean;
}

/** 跳之前的检查：返回问题说明（用人话），没问题返回 undefined */
export function checkJump(c: ClipJumpContext): string | undefined {
  const unavailable = clipUnavailable(c.site ?? 'youtube', c);
  if (unavailable) return unavailable;
  if (c.recording) return '正在录这一段：先停止或取消，再前进 / 后退';
  // 广告和正片在同一个播放器里：广告期间改播放位置等于替你跳过广告，不做
  if (c.ad) return '正在放广告：等广告放完再前进 / 后退';
  if (!c.loaded) return '视频还没载入好：等它能播放了再前进 / 后退';
  return undefined;
}

/**
 * 从 currentTime 前进 / 后退 by 秒落在哪里。seekable 是能跳到的范围（<video>.seekable；直播是可回看的那一段，读不到时传 0 到时长）。
 * 越过开头 / 结尾时停在开头 / 结尾，并标明（界面上照实说"不够 N 分钟"）；已经在开头还要后退、已经在结尾还要前进时不跳，说明原因
 */
export function clipJumpTarget(currentTime: number, by: number, seekable: { start: number; end: number }): { to: number; clamped?: 'start' | 'end' } | { problem: string } {
  const lo = Number.isFinite(seekable.start) ? Math.max(0, seekable.start) : 0;
  const hi = Number.isFinite(seekable.end) && seekable.end > lo ? seekable.end : Number.POSITIVE_INFINITY;
  const at = Number.isFinite(currentTime) ? currentTime : lo;
  if (by < 0 && at <= lo + CLIPS.jump.edgeSlackSec) return { problem: '已经在开头了，没法再后退' };
  if (by > 0 && at >= hi - CLIPS.jump.edgeSlackSec) return { problem: '已经到结尾了，没法再前进' };
  const want = at + by;
  if (want < lo) return { to: lo, clamped: 'start' };
  if (want > hi) return { to: hi, clamped: 'end' };
  return { to: want };
}

/** 内容脚本对 CLIP_MSG.jump 的回复：跳了的话从哪到哪（秒）、有没有停在开头 / 结尾 */
export type ClipJumpReply = { ok: true; from: number; to: number; clamped?: 'start' | 'end' } | { ok: false; message: string };

/** 跳到了开头 / 结尾、没跳满时界面上的那句话 */
export function clipJumpClampText(by: number, to: number, clamped: 'start' | 'end'): string {
  return clamped === 'start' ? `离开头不到 ${jumpLabel(-by)}：退到了开头（${formatTimecode(to)}）` : `离结尾不到 ${jumpLabel(by)}：跳到了结尾（${formatTimecode(to)}）`;
}

// ── 播放 / 暂停（用户 2026-12-24 要求，见 DECISIONS §129）──
// 「录制片段」卡片里的「⏸ 暂停 / ▶ 播放」：只对正在看的这个 <video> 调 play() / pause()。
// 录制的暂停是另一回事（CLIP_MSG.pause / resume）；录制中视频停了，由 decideClip 按 'paused' 等着，继续放时接着录。

/** 用得到的那几样：<video> 本身就满足，测试里用假的 */
export interface PlayableVideo {
  readonly paused: boolean;
  readonly ended: boolean;
  play(): Promise<void>;
  pause(): void;
}

/** 视频此刻是不是放着：没暂停、也没播完（缓冲着、还没出画面的也算放着，和播放器上显示的按钮一致） */
export function isVideoPlaying(v: Pick<PlayableVideo, 'paused' | 'ended'>): boolean {
  return !v.paused && !v.ended;
}

/** 内容脚本对 CLIP_MSG.playback 的回复：做成了的话视频此刻放没放着、是不是还在缓冲；没做成时说原因 */
export type ClipPlaybackReply = { ok: true; playing: boolean; buffering?: boolean } | { ok: false; message: string };

export interface ClipPlaybackContext extends Pick<ClipStartContext, 'site' | 'feed' | 'enabled' | 'videoId' | 'hasVideo' | 'prerollOnly'> {
  /** 正在录一段：录的那个视频一定在，不用再查这个页面能不能录 */
  recording: boolean;
  /** 正在放广告，而且广告是播放器另用一个 <video> 放的（优酷的贴片广告、腾讯视频、芒果TV）：正片停着等，这时叫它播放等于绕过广告 */
  adElsewhere: boolean;
  /** 播放器已经给这个 <video> 装上片源（没装上时 play() 只会一直等着，什么也放不出来） */
  hasSource: boolean;
}

/** 播放 / 暂停之前的检查：返回问题说明（用人话），没问题返回 undefined。暂停不受广告限制：停下来不会跳过广告 */
export function checkPlayback(play: boolean, c: ClipPlaybackContext): string | undefined {
  const unavailable = c.recording ? undefined : clipUnavailable(c.site ?? 'youtube', c);
  if (unavailable) return unavailable;
  if (!c.hasVideo) return '没找到播放器里的视频';
  if (!play) return undefined;
  if (c.adElsewhere) return '正在放广告（播放器另外放的，这里控制不了）：等广告放完再点';
  if (!c.hasSource) return '视频还没载入：先在页面的播放器上点一次播放';
  return undefined;
}

const PLAYBACK_UNDONE = {
  play: '没放起来：网站的播放器马上又把它停下了（例如视频滚出了画面，或要先登录、付费）。在页面的播放器上点播放试试',
  pause: '没停住：网站的播放器马上又接着放了。在页面的播放器上点暂停试试',
} as const;

/** play() 被拒绝的原因，用人话说 */
function playRefusedText(e: unknown): string {
  const { name, message } = (e ?? {}) as { name?: string; message?: string };
  if (name === 'NotAllowedError') return '浏览器不让扩展替你开始播放（这个页面还没被点过）：在页面的播放器上点一下播放，之后这里就能用了';
  if (name === 'AbortError') return PLAYBACK_UNDONE.play;
  if (name === 'NotSupportedError') return '没能播放：浏览器放不了这个视频现在的片源，刷新页面再试';
  return `没能播放：${message || name || '原因不明'}`;
}

/**
 * 让这个视频播放或暂停，然后看它是不是真的变了，照实回复。已经是要的样子时什么都不做。
 * 播完了再点播放：浏览器从头放（和在播放器上点重播一样）
 */
export async function setVideoPlayback(v: PlayableVideo, play: boolean, wait: (ms: number) => Promise<void>, t: { confirmMs: number; settleMs: number } = CLIPS.playback): Promise<ClipPlaybackReply> {
  if (isVideoPlaying(v) === play) return { ok: true, playing: play };
  if (!play) {
    v.pause();
    await wait(t.settleMs);
    return isVideoPlaying(v) ? { ok: false, message: PLAYBACK_UNDONE.pause } : { ok: true, playing: false };
  }
  // 缓冲着的时候 play() 不报错也不返回：等一小会儿就往下走
  const started = await Promise.race([
    v.play().then(
      () => ({ kind: 'started' as const }),
      (error: unknown) => ({ kind: 'refused' as const, error }),
    ),
    wait(t.confirmMs).then(() => ({ kind: 'slow' as const })),
  ]);
  if (started.kind === 'refused') return { ok: false, message: playRefusedText(started.error) };
  if (started.kind === 'started') await wait(t.settleMs);
  if (isVideoPlaying(v)) return { ok: true, playing: true, ...(started.kind === 'slow' ? { buffering: true } : {}) };
  // 离结尾只剩一点点：放完了，不是被停下的
  return v.ended ? { ok: true, playing: false } : { ok: false, message: PLAYBACK_UNDONE.play };
}

// ── 录 / 等 / 停 ──

export interface ClipControl {
  mode: ClipMode;
  videoId: string;
  start?: number;
  end?: number;
  /** 已录时长（秒，不含暂停） */
  recordedSec: number;
  bytes: number;
  maxSec: number;
  maxBytes: number;
  /** 你按了"暂停" */
  userPaused: boolean;
}

export interface ClipSample {
  videoId: string | null;
  currentTime: number;
  paused: boolean;
  ended: boolean;
  seeking: boolean;
  /** 有可显示的画面（readyState ≥ 2） */
  ready: boolean;
  ad: boolean;
  /** 标签页在前台（后台时浏览器不再刷新画面） */
  visible: boolean;
  /** 在播放（没暂停、没在跳转）但进度超过 CLIPS.stallMs 没动：卡住了 */
  stalled?: boolean;
  /** 视频总时长（秒）；未知时不给 */
  duration?: number;
}

/** video-replaced：X 的直播/回放页、得到的直播间里，网址没变、播放器换掉了正在录的视频（见 xBroadcastReplaced） */
export type ClipStopReason = 'user' | 'video-changed' | 'video-replaced' | 'max-duration' | 'max-bytes' | 'range-end' | 'ended' | 'error';
export type ClipWaitReason = 'user' | 'ad' | 'hidden' | 'seeking' | 'paused' | 'before-range' | 'outside-range';
export type ClipDecision = { kind: 'record' } | { kind: 'wait'; why: ClipWaitReason } | { kind: 'stop'; reason: ClipStopReason };

export const CLIP_WAIT_LABELS: Record<ClipWaitReason, string> = {
  user: '已暂停：点"继续"接着录',
  ad: '广告中，已自动暂停；广告结束后接着录',
  hidden: '标签页在后台，已自动暂停；切回这个标签页后接着录',
  seeking: '缓冲中…',
  paused: '视频已暂停；继续播放时接着录',
  'before-range': '等视频播到起点…',
  'outside-range': '当前位置不在截取范围内：拖回范围里接着录',
};

export const CLIP_STOP_LABELS: Record<ClipStopReason, string> = {
  user: '你停止了录制',
  'video-changed': '切到了别的视频（或关掉了这篇笔记、离开了这条帖子、这场直播），这一段已结束',
  'video-replaced': '播放器换掉了正在录的视频（例如直播结束、转成回放），这一段只录到那里',
  'max-duration': '到了单段时长上限（设置页可改）',
  'max-bytes': '片段太大了，已自动结束（保存前都在内存里）',
  'range-end': '已录到终点',
  ended: '视频播完了',
  error: '录制出错，已结束',
};

/** 每一轮（约 100 毫秒）决定：继续录、暂停等待（并说明为什么），还是结束这一段 */
export function decideClip(c: ClipControl, s: ClipSample, tolerance: number = CLIPS.rangeToleranceSec): ClipDecision {
  if (s.videoId !== c.videoId) return { kind: 'stop', reason: 'video-changed' };
  if (c.recordedSec >= c.maxSec) return { kind: 'stop', reason: 'max-duration' };
  if (c.bytes >= c.maxBytes) return { kind: 'stop', reason: 'max-bytes' };
  const range = c.mode === 'range' && c.start !== undefined && c.end !== undefined;
  // 卡在结尾也算播完：小红书的播放器放到最后一帧就停在那里，既不暂停也不报"播完"（2026-11-04 实测）
  // 广告放完不算视频播完：酷播的片头广告和正片用同一个播放器放，广告放到头时也报"播完"，接着才换成正片（2026-11-10）
  const finished = !s.ad && (s.ended || (!!s.stalled && atVideoEnd(s.currentTime, s.duration ?? 0)));
  // 时间段：已经录到东西、又到了终点（含拖过终点、播完）就结束
  if (range && c.recordedSec > 0 && (s.currentTime >= c.end! || finished)) return { kind: 'stop', reason: 'range-end' };
  if (!range && finished) return { kind: 'stop', reason: 'ended' };
  if (c.userPaused) return { kind: 'wait', why: 'user' };
  if (s.ad) return { kind: 'wait', why: 'ad' };
  if (!s.visible) return { kind: 'wait', why: 'hidden' };
  // 卡住（缓冲）时画面停在一帧上：不录这段静止画面
  if (s.seeking || !s.ready || s.stalled) return { kind: 'wait', why: 'seeking' };
  if (s.paused) return { kind: 'wait', why: 'paused' };
  if (range) {
    if (s.currentTime < c.start! - tolerance) return { kind: 'wait', why: c.recordedSec > 0 ? 'outside-range' : 'before-range' };
    if (s.currentTime >= c.end!) return { kind: 'wait', why: 'outside-range' };
  }
  return { kind: 'record' };
}

// ── 字幕烧录排版 ──

export interface BurnLine {
  text: string;
  /** 原文（白色）或译文（浅黄、略小），与播放器里的字幕层一致 */
  tone: 'source' | 'translation';
  /** 文字颜色（多语字幕每种语言一种颜色）；不给时按 tone */
  color?: string;
}

export interface BurnBox {
  text: string;
  tone: BurnLine['tone'];
  color?: string;
  fontPx: number;
  /** 底框左上角与宽高 */
  x: number;
  y: number;
  w: number;
  h: number;
  /** 文字中心 */
  cx: number;
  cy: number;
}

/** 量文字宽度（像素）：内容脚本里用画布的 measureText，单测里用假的 */
export type MeasureText = (text: string, fontPx: number) => number;

/** 中日韩文字与全角标点：逐字可断行 */
const CJK_RANGES = '\\u2e80-\\u9fff\\uac00-\\ud7af\\uf900-\\ufaff\\uff00-\\uffef\\u3000-\\u303f';
/** 一个中日韩字、一个词（连同后面的空白）或一段空白 */
const WRAP_TOKEN = new RegExp(`[${CJK_RANGES}]|[^\\s${CJK_RANGES}]+\\s*|\\s+`, 'g');

/** 按宽度折行：中日韩文字逐字可断，其他语言按词断；超长的词硬切 */
export function wrapText(text: string, maxWidth: number, fontPx: number, measure: MeasureText): string[] {
  const out: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    const tokens = para.match(WRAP_TOKEN) ?? [];
    let line = '';
    const push = () => {
      const t = line.trim();
      if (t) out.push(t);
      line = '';
    };
    for (const tok of tokens) {
      if (measure((line + tok).trimEnd(), fontPx) <= maxWidth) {
        line += tok;
        continue;
      }
      push();
      if (measure(tok.trimEnd(), fontPx) <= maxWidth) {
        line = tok.trimStart();
        continue;
      }
      // 一个词就比整行还宽：逐字切开
      for (const ch of tok.trimEnd()) {
        if (measure(line + ch, fontPx) > maxWidth && line) push();
        line += ch;
      }
    }
    push();
  }
  return out;
}

/** 把要烧录的字幕排在画面底部居中：每行一个半透明底框，从下往上堆，最下面是最后一行 */
export function layoutBurnIn(lines: BurnLine[], opts: { width: number; height: number; fontScale?: number; measure: MeasureText }): BurnBox[] {
  const { width, height, measure } = opts;
  const base = Math.min(48, Math.max(14, height * 0.045)) * (opts.fontScale || 1);
  const padX = base * 0.45;
  const maxText = width * 0.9 - padX * 2;
  const rows: { text: string; tone: BurnLine['tone']; color?: string; fontPx: number }[] = [];
  for (const l of lines) {
    const fontPx = l.tone === 'translation' ? base * 0.88 : base;
    for (const t of wrapText(l.text, maxText, fontPx, measure)) rows.push({ text: t, tone: l.tone, ...(l.color ? { color: l.color } : {}), fontPx });
  }
  const boxes: BurnBox[] = [];
  let bottom = height - Math.max(12, height * 0.06);
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!;
    const h = r.fontPx * 1.4;
    const w = Math.min(width * 0.94, measure(r.text, r.fontPx) + padX * 2);
    const y = bottom - h;
    if (y < 0) break; // 画面放不下的更早的行不画
    boxes.unshift({ text: r.text, tone: r.tone, ...(r.color ? { color: r.color } : {}), fontPx: r.fontPx, x: (width - w) / 2, y, w, h, cx: width / 2, cy: y + h / 2 });
    bottom = y - base * 0.18;
  }
  return boxes;
}

// ── 状态（内容脚本 → 侧边栏）──

export interface ReadyClipInfo {
  id: string;
  fileName: string;
  bytes: number;
  durationSec: number;
  start: number;
  end: number;
  format: string;
  burned: boolean;
  /** 混进了中文配音（双语混音，DECISIONS §76） */
  dubbed?: boolean;
  /** 这一段为什么结束 */
  endedBy: ClipStopReason;
  savedAt?: number;
}

export interface ClipTabState {
  site: ClipSite;
  /** YouTube 的视频 ID、小红书的笔记 ID、X 的帖子 ID、酷播的影片 ID（剧集带分集 ID）、Instagram 的帖子短码、抖音的视频 ID、B 站的 BV 号 / ep 号（见 parseBiliUrl）、优酷的视频 ID（见 parseYoukuUrl）、腾讯视频的视频 ID（见 parseQqUrl）、爱奇艺的视频 ID（见 parseIqiyiUrl）、芒果TV的视频 ID（见 parseMgtvUrl），或得到的直播 ID / 课节 ID（见 parseDedaoUrl） */
  videoId: string | null;
  /** 视频标题（来自页面标题；X、Instagram 首页信息流上来自这条帖子的作者名和正文；爱奇艺来自页面声明的关键词，见 iqiyiTitle），只用来显示和起文件名 */
  title?: string;
  /** 不能录的原因（不是视频页、设置里关了、图文笔记、帖子里没有视频） */
  unavailable?: string;
  /** YouTube Shorts（/shorts/<ID>）：放到结尾会自己从头再放，这一段录到结尾就结束（侧边栏据此说明） */
  shorts?: boolean;
  /** 当前播放位置与总时长（秒） */
  position: number;
  duration: number;
  /** 视频此刻放没放着（DECISIONS §129）；这里没有能控制的视频时没有这一项。变了就推送，所以你在播放器上直接操作时侧边栏也跟着变 */
  playing?: boolean;
  phase: 'idle' | 'recording' | 'finishing';
  mode?: ClipMode;
  range?: { start: number; end: number };
  recordedSec: number;
  bytes: number;
  /** 正在录但暂停着：为什么 */
  waiting?: ClipWaitReason;
  /** 一句话说明现在的状态 */
  status: string;
  burn: boolean;
  /** 中文配音（YouTube，DECISIONS §76）：ready = 配音开着，开始录就会混进去；mixing = 正在录、混着配音 */
  dub?: 'ready' | 'mixing';
  autoSave: boolean;
  maxSec: number;
  format?: string;
  ready?: ReadyClipInfo;
  error?: { message: string; hint?: string };
}

// ── 录制记录（后台存，侧边栏显示；只有元数据，没有视频本身）──

export interface ClipRecord {
  id: string;
  /** 小红书的记录带 'xhs'，X 的带 'x'，酷播的带 'kubb'，Instagram 的带 'ig'，抖音的带 'douyin'，B 站的带 'bilibili'，优酷的带 'youku'，腾讯视频的带 'qq'，爱奇艺的带 'iqiyi'，芒果TV的带 'mgtv'，得到的带 'dedao'；没有这一项的是 YouTube（2026-11-04 之前的记录都是） */
  site?: ClipSite;
  /** YouTube 的视频 ID、小红书的笔记 ID、X 的帖子 ID 或直播 ID、酷播的影片 ID（剧集是"影片ID.分集ID"）、Instagram 的帖子短码、抖音的视频 ID、B 站的 BV 号 / ep 号（见 parseBiliUrl）、优酷的视频 ID（见 parseYoukuUrl）、腾讯视频的视频 ID（见 parseQqUrl）、爱奇艺的视频 ID（见 parseIqiyiUrl）、芒果TV的视频 ID（见 parseMgtvUrl），或得到的直播 ID / 课节 ID（见 parseDedaoUrl） */
  videoId: string;
  /**
   * 小红书：笔记链接（只留站点、路径与 xsec_token / xsec_source，从外面打开笔记要带 xsec_token）；
   * X：帖子链接或直播/回放页链接（parseXItemUrl 的规范链接）；酷播：播放页链接（parseKubbPlayUrl 的规范链接）；
   * Instagram：帖子链接（parseIgPostUrl 的规范链接）；抖音：精选页里这条视频的链接（parseDouyinUrl 的规范链接；在搜索结果里录的也记成精选页的链接）；
   * B 站：视频页、番剧页或课程页的链接（parseBiliUrl 的规范链接；在播放列表里录的记成视频页的链接）；
   * 优酷：播放页链接（parseYoukuUrl 的规范链接，不带节目 ID 和来源标记）；
   * 腾讯视频：播放页链接（parseQqUrl 的规范链接，不带查询参数）；
   * 爱奇艺：播放页链接（parseIqiyiUrl 的规范链接，不带查询参数）；
   * 芒果TV：播放页链接（parseMgtvUrl 的规范链接，不带查询参数）；
   * 得到：直播间或课节页的链接（parseDedaoUrl 的规范链接，只留 id）
   */
  url?: string;
  title?: string;
  mode: ClipMode;
  start: number;
  end: number;
  durationSec: number;
  bytes: number;
  format: string;
  fileName: string;
  burned: boolean;
  /** 混进了中文配音（双语混音，DECISIONS §76）；没有这一项的是没混 */
  dubbed?: boolean;
  savedAt: number;
}

const VIDEO_ID = /^[A-Za-z0-9_-]{6,20}$/;

/** 除 YouTube 以外的站（小红书、X、酷播、Instagram、抖音、B 站、优酷、腾讯视频、爱奇艺、芒果TV、得到）的记录要带回到原处的链接：规范化后的链接；与这条记录的 ID 对不上时 null。YouTube 不带（undefined） */
function clipSourceUrl(site: ClipSite, raw: unknown, id: string | null): string | null | undefined {
  if (site === 'youtube') return undefined;
  if (typeof raw !== 'string') return null;
  if (site !== 'xhs') {
    const page = { x: parseXItemUrl, kubb: parseKubbPlayUrl, ig: parseIgPostUrl, douyin: parseDouyinUrl, bilibili: parseBiliUrl, youku: parseYoukuUrl, qq: parseQqUrl, iqiyi: parseIqiyiUrl, mgtv: parseMgtvUrl, dedao: parseDedaoUrl }[site](raw);
    return page?.id === id ? page.url : null;
  }
  const note = canonicalXhsUrl(raw);
  return note?.link.kind === 'note' && note.link.noteId === id ? note.url : null;
}

/**
 * 校验内容脚本送来的记录（来自网页环境，字段逐一检查、截断）。
 * site 由后台按发消息的页面决定（不信记录里自己写的）：小红书、X、酷播的 ID 与链接必须对得上。
 */
export function sanitizeClipRecord(raw: unknown, site: ClipSite = 'youtube'): ClipRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown, max: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : null);
  const str = (v: unknown, max: number) => (typeof v === 'string' && v.length > 0 ? v.slice(0, max) : null);
  const id = str(r.id, 64);
  // X 的帖子 ID、酷播的影片 ID、Instagram 的帖子短码、抖音的视频 ID、B 站的 BV 号 / ep 号、优酷的视频 ID、腾讯视频的视频 ID、爱奇艺的视频 ID、芒果TV的视频 ID、得到的直播 ID / 课节 ID 由下面的链接核对（只能是从链接里解析出来的那个）
  const idFromUrl = site !== 'youtube' && site !== 'xhs';
  const videoId = typeof r.videoId === 'string' && (site === 'xhs' ? isXhsId(r.videoId) : idFromUrl || VIDEO_ID.test(r.videoId)) ? r.videoId : null;
  const sourceUrl = clipSourceUrl(site, r.url, videoId);
  if (sourceUrl === null) return null;
  const mode = r.mode === 'free' || r.mode === 'range' ? r.mode : null;
  const start = num(r.start, 1e6);
  const end = num(r.end, 1e6);
  const durationSec = num(r.durationSec, 1e5);
  const bytes = num(r.bytes, 1e11);
  const savedAt = num(r.savedAt, 1e14);
  const fileName = str(r.fileName, 200);
  const format = str(r.format, 60);
  if (!id || !videoId || !mode || start === null || end === null || durationSec === null || bytes === null || savedAt === null || !fileName || !format) return null;
  const title = str(r.title, 200);
  return {
    id,
    ...(sourceUrl ? { site, url: sourceUrl } : {}),
    videoId,
    ...(title ? { title } : {}),
    mode,
    start,
    end,
    durationSec,
    bytes,
    format,
    fileName,
    burned: r.burned === true,
    // 中文配音只在 YouTube 上（DECISIONS §76）
    ...(r.dubbed === true && site === 'youtube' ? { dubbed: true } : {}),
    savedAt,
  };
}

/** 新记录放最前；同一个片段再存一次只更新时间；最多保留 max 条 */
export function addClipRecord(log: ClipRecord[], rec: ClipRecord, max: number = CLIPS.logMax): ClipRecord[] {
  return [rec, ...log.filter((r) => r.id !== rec.id)].slice(0, max);
}

/** 回到视频里这一段的地址；小红书、X、酷播、Instagram、抖音、B 站、优酷、腾讯视频、爱奇艺、芒果TV、得到的记录不带时间，回到这篇笔记、这条帖子、这部影片（这一集）、这场直播（这节课）或这个视频 */
export function clipWatchUrl(r: Pick<ClipRecord, 'videoId' | 'start' | 'site' | 'url'>): string {
  if (r.site === 'xhs') return r.url ?? `${XHS_PAGES[0]}explore/${encodeURIComponent(r.videoId)}`;
  if (r.site === 'x') return r.url ?? `${X_PAGES[0]}i/${isXBroadcastId(r.videoId) ? 'broadcasts' : 'status'}/${encodeURIComponent(r.videoId)}`;
  if (r.site === 'ig') return r.url ?? `${IG_PAGES[0]}p/${encodeURIComponent(r.videoId)}/`;
  if (r.site === 'douyin') return r.url ?? `${DOUYIN_PAGES[0]}jingxuan?modal_id=${encodeURIComponent(r.videoId)}`;
  // B 站的记录都带着链接（没有链接的记录过不了校验）；万一没有，回到 B 站首页，不按 ID 猜是哪一种页面
  if (r.site === 'bilibili') return r.url ?? BILI_PAGES[0]!;
  // 优酷的视频 ID 结尾的 = 原样留着（网址里本来就是这样写的）
  if (r.site === 'youku') return r.url ?? `${YOUKU_PAGES[0]}v_show/id_${encodeURIComponent(r.videoId).replace(/%3D/g, '=')}.html`;
  // 腾讯视频的记录都带着链接；万一没有，用单个视频的那种网址（属于某个专辑的视频，腾讯自己会换成专辑里的网址）
  if (r.site === 'qq') return r.url ?? `${QQ_PAGES[0]}x/page/${encodeURIComponent(r.videoId)}.html`;
  if (r.site === 'iqiyi') return r.url ?? `${IQIYI_PAGES[0]}v_${encodeURIComponent(r.videoId)}.html`;
  // 芒果TV的网址里另有专辑 ID，光凭视频 ID 拼不出来；记录都带着链接，万一没有，回到芒果TV首页
  if (r.site === 'mgtv') return r.url ?? MGTV_PAGES[0]!;
  // 得到的直播间和课节页是两种网址，光凭 ID 分不出是哪种；记录都带着链接，万一没有，回到得到首页
  if (r.site === 'dedao') return r.url ?? DEDAO_PAGES[0]!;
  if (r.site === 'kubb') {
    const [show = '', episode] = r.videoId.split('.');
    return r.url ?? `${KUBB_PAGES[0]}play/${encodeURIComponent(show)}${episode ? `?id=${encodeURIComponent(episode)}` : ''}`;
  }
  return `https://www.youtube.com/watch?v=${encodeURIComponent(r.videoId)}&t=${Math.floor(r.start)}s`;
}
