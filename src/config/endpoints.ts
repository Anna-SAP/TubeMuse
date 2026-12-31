// 网络出口白名单的唯一来源。manifest 的 host_permissions 与 CSP connect-src 由构建脚本从这里生成。
// e2e 构建会用 endpoints.e2e.ts 整体替换本文件（指向本机 mock 服务），正式构建不含任何测试地址。

export const ENDPOINTS = {
  youtubeApi: 'https://www.googleapis.com/youtube/v3',
  /** Google 令牌端点：用授权码换令牌、用刷新令牌续期（Client Secret 与刷新令牌只发往这里，放在请求体里） */
  googleOAuthToken: 'https://oauth2.googleapis.com/token',
  googleOAuthRevoke: 'https://oauth2.googleapis.com/revoke',
  /**
   * Google Drive API（2026-12-26 新增，用户要求，见 DECISIONS §146）：只在你开启跨浏览器同步后，读写 TubeMuse 自己的应用数据文件夹
   * （appDataFolder），外加问一次"现在连的是哪个 Google 账号"（/about）。和 YouTube 的官方接口是同一个域名，出口清单没有多出新地址。
   */
  drive: 'https://www.googleapis.com/drive/v3',
  driveUpload: 'https://www.googleapis.com/upload/drive/v3',
  anthropic: 'https://api.anthropic.com',
  /** X 官方 API v2（Phase 3：热点） */
  x: 'https://api.x.com/2',
  openai: 'https://api.openai.com/v1',
  /** 豆瓣：只读条目评论的公开 RSS（/feed/subject/<ID>/reviews），不带 Cookie、不带 Referer */
  douban: 'https://www.douban.com',
  /**
   * 小宇宙的音频 CDN（2026-11-13 新增，用户批准，见 DECISIONS §72）：只读你打开的那一集的公开音频文件（分段读，不存文件），
   * 用来出字幕、画快照波形、导出快照的音频片段。不带 Cookie、不带 Referer；页面上的 <audio> 是跨站的，浏览器不让扩展从播放器取声音。
   */
  xyzMedia: 'https://media.xyzcdn.net',
  /**
   * 小宇宙网站的公开节目页（2026-11-30 新增，用户要求并当天批准，见 DECISIONS §94）：只在侧边栏「小宇宙」页列"关注的节目"的最新单集时，
   * 读 GET /podcast/<节目 ID> 这一种页面（页面自带最近 15 集的标题和发布时间）。只发节目 ID，不带 Cookie、不带 Referer、不跟随跳转；
   * 读到的记在本机，XYZ_FOLLOW.cacheMinutes 之内不再读。小宇宙的接口（api.xiaoyuzhoufm.com）要登录，不接。
   * 注入小宇宙页面的脚本仍然不发任何请求——这个请求由侧边栏发。
   */
  xyzWeb: 'https://www.xiaoyuzhoufm.com',
  /**
   * B 站的公开接口（2026-11-25 新增，用户要求，见 DECISIONS §92）：只在你勾选「B站」页的"显示发布时间"后，查"接下来播放"列表里
   * 那些视频的发布时间（GET /x/article/cards?ids=<BV 号>,…），以及视频页分 P 列表里每一 P 的上传时间（GET /x/player/pagelist?bvid=<BV 号>）。
   * 只发 BV 号，不带 Cookie、不带 Referer；查过的记在本机，不再查。
   * 页面上没有这个信息，B 站页面数据里的推荐列表也没有（当天实测），所以只能问接口。
   */
  biliApi: 'https://api.bilibili.com',
  /**
   * 换声的本机伴随服务（2026-12-07 新增，用户要求并划定的例外，见 DECISIONS §103）：只在这台电脑上（127.0.0.1）运行的小服务，
   * 做说话人识别和换声（没有放在浏览器里做的理由见 §103：按判断达不到验收，不是实测后放弃的）。扩展只在你登记说话人、开着换声时向它发声音片段；它不联网、不存声音。
   * 这是唯一一个不是 https 的出口，也是唯一一个不出这台电脑的。Firefox 版不带（换声只在 Chrome 版提供）。
   */
  voiceCompanion: 'http://127.0.0.1:47800',
} as const;

export type Endpoints = { [K in keyof typeof ENDPOINTS]: string };

/**
 * Google 授权页：由 chrome.identity.launchWebAuthFlow 在浏览器的授权窗口里打开，扩展自身不对它发请求，
 * 所以不在 ENDPOINTS（connect-src / host_permissions）里。
 */
export const GOOGLE_OAUTH_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';

/**
 * 豆瓣条目海报的图片域名（img1–img9）：只进 CSP img-src，由页面用 <img> 加载，不进 connect-src / host_permissions。
 * 豆瓣对外站加载图片有防盗链；被拒时界面说明原因并改用本地生成的封面，不伪装来源绕过。
 */
export const DOUBAN_IMAGE_ORIGINS: readonly string[] = Array.from({ length: 9 }, (_, i) => `https://img${i + 1}.doubanio.com`);

/**
 * 小宇宙的图片 CDN（2026-11-13 新增，用户批准，见 DECISIONS §72）：只进 CSP img-src，侧边栏用 <img> 加载单集 / 节目封面、画进快照卡片
 * （它对所有来源返回 Access-Control-Allow-Origin: *，画进画布后照样能导出 PNG）。不进 connect-src / host_permissions。
 */
export const XYZ_IMAGE_ORIGINS: readonly string[] = ['https://image.xyzcdn.net'];

/** 内容脚本注入、并接受其观看上报的站点（只读本地播放器状态，不抓取页面内容） */
export const TRACKED_SITES = ['https://www.youtube.com'] as const;

/**
 * 小红书网页版（2026-11-03 新增，见 DECISIONS §40）：注入笔记发布时间与收藏按钮的页面。
 * www.rednote.com 是同一个网页版的国际域名（从海外网络打开 xiaohongshu.com 会被转到这里）。
 * 只用于内容脚本的 matches 与核对消息来源：扩展不向这两个站点发任何请求，所以不在 ENDPOINTS（connect-src / host_permissions）里。
 */
export const XHS_PAGES: readonly string[] = ['https://www.xiaohongshu.com/', 'https://www.rednote.com/'];

/**
 * Gmail 网页版（2026-11-04 新增，见 DECISIONS §44）：侧边栏「文章」页读当前打开的邮件。
 * 只用于内容脚本的 matches：扩展不向这个站点发任何请求，所以不在 ENDPOINTS（connect-src / host_permissions）里；
 * 也不用 Gmail API（OAuth 只申请 youtube.readonly）。
 */
export const EMAIL_PAGES: readonly string[] = ['https://mail.google.com/'];

/**
 * Hacker News（2026-12-30 新增，见 DECISIONS §157）：侧边栏「文章」页读当前打开的条目列表。
 * 只用于内容脚本的 matches：扩展不向这个站点发任何请求，也不用它的接口，所以不在 ENDPOINTS（connect-src / host_permissions）里。
 */
export const HN_PAGES: readonly string[] = ['https://news.ycombinator.com/'];

/**
 * X 网页版（2026-11-06 新增，见 DECISIONS §52）：片段录制脚本注入的页面。twitter.com 已全部跳到 x.com（当天实测），不用单独匹配。
 * 只用于内容脚本的 matches 与核对消息来源：扩展后台不向这个站点发任何请求，所以不在 ENDPOINTS（connect-src / host_permissions）里；
 * 唯一的例外在页面脚本里：回复徽章的悬停预览，由页面脚本同源取一次帖子页（DECISIONS §128）。官方 API 是另一个域名 api.x.com（ENDPOINTS.x）。
 */
export const X_PAGES: readonly string[] = ['https://x.com/'];

/**
 * 回复徽章的悬停预览里，原帖第一张图从哪儿加载（2026-12-24 新增，用户要求，见 DECISIONS §128）：只认 X 自己放帖子图片的域名。
 * 图片由页面里的 <img> 加载（X 的页面本来就从这里加载图片），不进扩展的 CSP / connect-src / host_permissions。
 */
export const X_MEDIA_ORIGINS: readonly string[] = ['https://pbs.twimg.com'];

/**
 * 酷播网页版（2026-11-10 新增，见 DECISIONS §54）：片段录制脚本注入的页面，只录播放页 /play/<ID>。
 * 酷播是单页应用，从首页点进播放页不重新加载（当天实测），所以注入范围是整个站，脚本自己只认播放页。
 * 只用于内容脚本的 matches 与核对消息来源：扩展不向这个站点发任何请求，所以不在 ENDPOINTS（connect-src / host_permissions）里。
 */
export const KUBB_PAGES: readonly string[] = ['https://www.kubb.tv/'];

/**
 * Instagram 网页版（2026-11-10 新增，见 DECISIONS §56）：片段录制脚本注入的页面，只录首页信息流里正在播放、开着声音的那个视频。
 * Instagram 是单页应用，从别的页面回到首页不重新加载，所以注入范围是整个站，脚本自己只认首页。
 * 只用于内容脚本的 matches 与核对消息来源：扩展不向这个站点发任何请求，所以不在 ENDPOINTS（connect-src / host_permissions）里。
 */
export const IG_PAGES: readonly string[] = ['https://www.instagram.com/'];

/**
 * 抖音网页版（2026-11-10 新增，见 DECISIONS §57）：片段录制脚本注入的页面，只录精选页（/jingxuan 及其类目）和搜索结果页
 * （/search/<搜索词>，前面可以带着发起搜索时所在页面的路径，如 /jingxuan/search/<搜索词>；2026-11-11 放开，见 DECISIONS §58、§59）里打开的那条视频（网址带 ?modal_id=<视频ID>）。抖音是单页应用，点开视频、划到下一条都不重新加载，所以注入范围是整个站，脚本自己只认这种网址。
 * 只用于内容脚本的 matches 与核对消息来源：扩展不向这个站点发任何请求，所以不在 ENDPOINTS（connect-src / host_permissions）里。
 */
export const DOUYIN_PAGES: readonly string[] = ['https://www.douyin.com/'];

/**
 * B 站网页版（2026-11-11 新增，见 DECISIONS §64）：片段录制脚本注入的页面，录页面主播放器里正在看的这个视频——
 * 普通视频（/video/<BV号>）、番剧影视（/bangumi/play/<ep 或 ss 号>）、课程（/cheese/play/…）、播放列表（/list/…）、活动页（/festival/…）
 * 用的都是同一个播放器（当天实测）。B 站是单页应用，换集、换分 P、自动连播都不重新加载，所以注入范围是整个站，脚本自己只认主播放器。
 * 2026-11-25 起另注入「B站」页的脚本（DECISIONS §92）：视频页"接下来播放"列表的发布时间与收藏按钮。
 * 只用于内容脚本的 matches 与核对消息来源：扩展不向这个站点发任何请求，所以不在 ENDPOINTS（connect-src / host_permissions）里
 * （发布时间问的是另一个域名 api.bilibili.com，见 ENDPOINTS.biliApi）。
 * 直播（live.bilibili.com）、搜索（search.bilibili.com）、个人空间（space.bilibili.com）是别的域名，不在范围里。
 */
export const BILI_PAGES: readonly string[] = ['https://www.bilibili.com/'];

/**
 * 优酷网页版（2026-11-18 新增，见 DECISIONS §89）：片段录制脚本注入的页面，录播放页（/v_show/id_<视频ID>.html）播放器里正在看的这个视频。
 * 站内列表、推荐里的 /video?vid=<视频ID>、整部剧的 /video?s=<节目ID> 打开后都跳到 /v_show/…（当天实测）；换集、放完自动播下一集
 * 都不重新加载页面，所以注入范围是整个 v.youku.com，脚本自己只认播放页。首页、频道页在 www.youku.com，是另一个域名，换到播放页时整页重新加载，不用注入。
 * 只用于内容脚本的 matches 与核对消息来源：扩展不向这个站点发任何请求，所以不在 ENDPOINTS（connect-src / host_permissions）里。
 */
export const YOUKU_PAGES: readonly string[] = ['https://v.youku.com/'];

/**
 * 腾讯视频网页版（2026-12-02 新增，见 DECISIONS §95）：片段录制脚本注入的页面，录播放页播放器里正在看的这个视频——
 * /x/cover/<专辑ID>/<视频ID>.html（剧集、电影、综艺、动漫等）和 /x/page/<视频ID>.html（不属于哪个专辑的单个视频）。
 * 整部剧的链接 /x/cover/<专辑ID>.html 打开后网址换成某一集的；换集、放完自动播下一集都不重新加载页面（当天实测），
 * 所以注入范围是整个 v.qq.com，脚本自己只认播放页。首页、频道页（/channel/…）上自动播放的预览不录。
 * 只用于内容脚本的 matches 与核对消息来源：扩展不向这个站点发任何请求，所以不在 ENDPOINTS（connect-src / host_permissions）里。
 */
export const QQ_PAGES: readonly string[] = ['https://v.qq.com/'];

/**
 * 爱奇艺网页版（2026-12-12 新增，见 DECISIONS §107）：片段录制脚本注入的页面，录播放页（/v_<视频ID>.html，剧集、电影、综艺、动漫、纪录片等）
 * 播放器里正在看的这个视频。站内的 /tvg/to_page_url?… 是服务器跳转到播放页；换集、放完自动播下一集都不重新加载页面（当天实测，
 * 网址用 History API 换成那一集的），所以注入范围是整个 www.iqiyi.com，脚本自己只认播放页。首页、频道页顶上自动播放的预览不录；
 * 专辑介绍页（/a_<专辑ID>.html）上没有播放器。
 * 只用于内容脚本的 matches 与核对消息来源：扩展不向这个站点发任何请求，所以不在 ENDPOINTS（connect-src / host_permissions）里。
 */
export const IQIYI_PAGES: readonly string[] = ['https://www.iqiyi.com/'];

/**
 * 芒果TV网页版（2026-12-28 新增，见 DECISIONS §153）：片段录制脚本注入的页面，录播放页播放器里正在看的这个视频——
 * /b/<专辑ID>/<视频ID>.html（剧集、综艺、电影、短片等），也认同一个播放器的 /l/<播单ID>/<视频ID>.html 和 /s/<视频ID>.html。
 * 在播放页里换一集、点推荐的短片都不重新加载页面（当天实测，网址用 History API 换成那一个的），所以注入范围是整个 www.mgtv.com，
 * 脚本自己只认播放页；首页、频道页、片库列表上不启用。
 * 只用于内容脚本的 matches 与核对消息来源：扩展不向这个站点发任何请求，所以不在 ENDPOINTS（connect-src / host_permissions）里。
 */
export const MGTV_PAGES: readonly string[] = ['https://www.mgtv.com/'];

/**
 * 得到网页版（2026-12-31 新增，见 DECISIONS §163）：片段录制脚本注入的页面，录网页直播间 /live/detail?id=<直播ID> 里正在直播的那一路画面；
 * 直播回放和视频课 /course/article?id=<课节ID> 用的是同一个播放器，认得出，但实测都带版权保护（DRM），录不了、照实说。
 * 站内从直播列表、课程目录点进来，换到下一讲都不重新加载页面（当天实测），所以注入范围是整个 www.dedao.cn，脚本自己只认这几种页面。
 * 只用于内容脚本的 matches 与核对消息来源：扩展不向这个站点发任何请求，所以不在 ENDPOINTS（connect-src / host_permissions）里。
 */
export const DEDAO_PAGES: readonly string[] = ['https://www.dedao.cn/'];

/**
 * Suno（2026-12-05 新增，见 DECISIONS §98）：「Suno」页的页面脚本注入的站点。脚本只读页面底部播放条上的这首歌（歌曲 ID、标题、
 * 作者、封面地址）和 Suno 播放器 <audio> 的时长、播放 / 暂停，供侧边栏一键收藏。Suno 是单页应用，在站内换页不重新加载，
 * 播放条一直在，所以注入范围是整个站，脚本自己只看播放条。
 * 只用于内容脚本的 matches 与拼歌曲页的链接（「在 Suno 打开」在新标签页里打开 /song/<歌曲 ID>）：扩展不向这个站点发任何请求，
 * 所以不在 ENDPOINTS（connect-src / host_permissions）里。
 */
export const SUNO_PAGES: readonly string[] = ['https://suno.com/'];
/** Suno 的歌曲页：/song/<歌曲 ID> */
export const SUNO_SONG_BASE = 'https://suno.com/song/';

/**
 * Suno 的封面图片 CDN（2026-12-05 新增，见 DECISIONS §98）：只进 CSP img-src，侧边栏用 <img> 显示收藏的歌的封面
 * （同名的几个版本封面不一样，一眼分得开）。不进 connect-src / host_permissions。
 */
export const SUNO_IMAGE_ORIGINS: readonly string[] = ['https://cdn2.suno.ai'];

/**
 * QQ 音乐网页版（2026-12-17 新增，见 DECISIONS §111）：「QQ」页的页面脚本注入的站点。脚本只认单曲页
 * （/n/ryqq_v2/songDetail/<歌曲 ID>；旧的 /n/ryqq/songDetail/… 打开后服务器跳到 ryqq_v2，2026-12-17 实测），
 * 只读这一页上这首歌的歌名、歌手、专辑，供侧边栏一键收藏。QQ 音乐是单页应用，从排行榜、歌单、搜索点进单曲页不重新加载，
 * 所以注入范围是整个站，脚本自己只认单曲页。
 * 只用于内容脚本的 matches 与拼单曲页的链接（收藏列表里点一首，在新标签页打开它的单曲页）：扩展不向这个站点发任何请求，
 * 所以不在 ENDPOINTS（connect-src / host_permissions）里；封面也不显示（要另放图片域名进 img-src，见 DECISIONS §111）。
 * 和腾讯视频的 QQ_PAGES（v.qq.com）是两个站、两个脚本。
 */
export const QQ_MUSIC_PAGES: readonly string[] = ['https://y.qq.com/'];
/** QQ 音乐的单曲页：/n/ryqq_v2/songDetail/<歌曲 ID> */
export const QQ_MUSIC_SONG_BASE = 'https://y.qq.com/n/ryqq_v2/songDetail/';

/**
 * Muse 网页版（2026-12-21 新增，见 DECISIONS §115）：「Muse」页的页面脚本注入的站点。脚本只读左侧栏里的聊天列表
 * （主聊天和各个旁聊的链接、标题、鼠标停上去时显示的日期）和当前打开的这个聊天里最后一条消息的文字，交给扩展后台记在本机，
 * 供侧边栏「Muse」页按更新时间列出来。聊天页是 /thread/<会话 ID>，主聊天是站点首页（或 /thread/main）。
 * 只用于内容脚本的 matches 与拼聊天页的链接：扩展不向这个站点发任何请求（不调 Muse 的接口、不带 Cookie 去取任何东西），
 * 所以不在 ENDPOINTS（connect-src / host_permissions）里。
 */
export const MUSE_PAGES: readonly string[] = ['https://muse.ai/'];
/** Muse 的站点首页（主聊天）；旁聊的聊天页是它后面接 thread/<会话 ID> */
export const MUSE_APP_BASE = 'https://muse.ai/';

/**
 * 小宇宙网页版（2026-11-13 新增，见 DECISIONS §72）：小宇宙脚本注入的页面。脚本只认单集页 /episode/<ID>：
 * 读单集的标题、节目名、封面、音频地址、时长和节目简介，看 <audio> 的播放状态，在页面上叠加一层只读字幕（可关闭）。
 * 小宇宙是单页应用，从节目页点进单集不重新加载，所以注入范围是整个站。注入的脚本不向这个站点发任何请求；
 * 2026-11-30 起侧边栏读这个站的公开节目页（关注的节目的最新单集，见 ENDPOINTS.xyzWeb、DECISIONS §94）。
 */
export const XYZ_PAGES: readonly string[] = ['https://www.xiaoyuzhoufm.com/'];

/**
 * 故事（2026-11-18 新增，见 DECISIONS §88）：这些站各有自己的约定（YouTube 只走官方接口；小红书、Gmail、Instagram、抖音、B 站、
 * 小宇宙、酷播、优酷（2026-11-18 起，DECISIONS §89）、腾讯视频（2026-12-02 起，DECISIONS §95）、Suno（2026-12-05 起，DECISIONS §98）、爱奇艺（2026-12-12 起，DECISIONS §107）、QQ 音乐（2026-12-17 起，DECISIONS §111）、Muse（2026-12-21 起，DECISIONS §115）、芒果TV（2026-12-28 起，DECISIONS §153）的脚本各读什么都写死了），故事的页面读取函数在这些网址上一个字都不读，直接说"这个站不读"。X 帖子页单独处理（只读那一条帖子）。
 */
// 写成一次标了"无副作用"的调用：只有侧边栏用得到这份名单，打包注入网页的脚本时整份丢掉——
// 别的站的页面脚本里不该出现 muse.ai 的地址（构建时检查，见 scripts/build.mjs 里「问 muse」那一段）
export const STORY_SKIP_PAGES: readonly string[] = /* @__PURE__ */ storySkipPages();
function storySkipPages(): string[] {
  return [
    'https://www.youtube.com/',
    'https://m.youtube.com/',
    'https://music.youtube.com/',
    ...XHS_PAGES,
    ...EMAIL_PAGES,
    ...KUBB_PAGES,
    ...IG_PAGES,
    ...DOUYIN_PAGES,
    ...BILI_PAGES,
    ...YOUKU_PAGES,
    ...QQ_PAGES,
    ...IQIYI_PAGES,
    ...MGTV_PAGES,
    ...XYZ_PAGES,
    ...SUNO_PAGES,
    ...QQ_MUSIC_PAGES,
    ...MUSE_PAGES,
  ];
}

/**
 * Muse 聊天（2026-11-11 新增，见 DECISIONS §60）：「问 muse」面板里的"打开 muse.ai"只是在新标签页里打开它，
 * 咨询包由你自己粘贴进去。「问 muse」不向它发任何请求、不读它的页面，所以不在 ENDPOINTS（connect-src / host_permissions）里。
 * 2026-12-21 起「Muse」页的页面脚本注入这个站（MUSE_PAGES，见上面和 DECISIONS §115），与「问 muse」无关：咨询包照旧由你自己粘贴。
 */
export const MUSE_CHAT_URL = 'https://muse.ai/';
