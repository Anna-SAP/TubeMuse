// 仅用于 e2e 构建（dist-e2e）：所有外部服务指向本机 mock，测试不发出真实网络请求。
import type { Endpoints } from './endpoints';

const MOCK = 'http://127.0.0.1:47321';

export const ENDPOINTS: Endpoints = {
  youtubeApi: `${MOCK}/youtube/v3`,
  googleOAuthToken: `${MOCK}/oauth/token`,
  googleOAuthRevoke: `${MOCK}/oauth/revoke`,
  drive: `${MOCK}/drive/v3`,
  driveUpload: `${MOCK}/upload/drive/v3`,
  anthropic: `${MOCK}/anthropic`,
  x: `${MOCK}/x/2`,
  openai: `${MOCK}/openai/v1`,
  douban: `${MOCK}/douban`,
  xyzMedia: `${MOCK}/xyzmedia`,
  /** e2e：仿小宇宙的节目页在本机 mock 的 /xyz/podcast/<ID> */
  xyzWeb: `${MOCK}/xyz`,
  biliApi: `${MOCK}/biliapi`,
  /** e2e：仿伴随服务在本机 mock 的 /voice 下（协议相同，"换声"是把声音换成一个单音） */
  voiceCompanion: `${MOCK}/voice`,
};

export type { Endpoints };

/**
 * e2e：mock RSS 里的海报仍是豆瓣图片地址，由 Playwright 在本地应答 418（模拟防盗链），不出网。
 * 不能从 ./endpoints 再导出：e2e 构建会把对 ./endpoints 的导入换成本文件自己。
 */
export const DOUBAN_IMAGE_ORIGINS: readonly string[] = Array.from({ length: 9 }, (_, i) => `https://img${i + 1}.doubanio.com`);

/** e2e：仿小宇宙页面的封面放在本机 mock 的 /xyzimg/ 下（同样带 Access-Control-Allow-Origin: *），测试不出网 */
export const XYZ_IMAGE_ORIGINS: readonly string[] = ['https://image.xyzcdn.net', MOCK];

/** e2e：本机 mock 的 /xyz/ 下是仿小宇宙网页版的页面（单集页 /xyz/episode/<ID>） */
export const XYZ_PAGES: readonly string[] = ['https://www.xiaoyuzhoufm.com/', `${MOCK}/xyz/`];

/** e2e：mock 授权页直接 302 回跳 https://<扩展ID>.chromiumapp.org/?code=…（授权码再到 mock 的 /oauth/token 换令牌） */
export const GOOGLE_OAUTH_AUTHORIZE_URL = `${MOCK}/oauth/authorize`;

/** e2e：在本机 mock 的"播放页"上注入观看追踪脚本 */
export const TRACKED_SITES = ['https://www.youtube.com', MOCK] as const;

/** e2e：本机 mock 的 /xhs/ 下是仿小红书网页版的页面（小红书脚本只注入这里，不碰 mock 的 YouTube 播放页） */
export const XHS_PAGES: readonly string[] = ['https://www.xiaohongshu.com/', 'https://www.rednote.com/', `${MOCK}/xhs/`];

/** e2e：本机 mock 的 /gmail/ 下是仿 Gmail 的页面（邮件脚本只注入这里） */
export const EMAIL_PAGES: readonly string[] = ['https://mail.google.com/', `${MOCK}/gmail/`];

/** e2e：本机 mock 的 /hn/ 下是仿 Hacker News 的页面（/hn/news、/hn/newest、/hn/item 等） */
export const HN_PAGES: readonly string[] = ['https://news.ycombinator.com/', `${MOCK}/hn/`];

/** e2e：本机 mock 的 /xpage/ 下是仿 X 网页版的页面（mock 的 /x/ 是 X 官方 API，不要混用） */
export const X_PAGES: readonly string[] = ['https://x.com/', `${MOCK}/xpage/`];

/** e2e：预览里的原帖图片从本机 mock 加载 */
export const X_MEDIA_ORIGINS: readonly string[] = ['https://pbs.twimg.com', MOCK];

/** e2e：本机 mock 的 /kubb/ 下是仿酷播网页版的页面 */
export const KUBB_PAGES: readonly string[] = ['https://www.kubb.tv/', `${MOCK}/kubb/`];

/** e2e：本机 mock 的 /igpage/ 下是仿 Instagram 网页版的页面（首页信息流就是 /igpage/ 本身） */
export const IG_PAGES: readonly string[] = ['https://www.instagram.com/', `${MOCK}/igpage/`];

/** e2e：本机 mock 的 /douyin/ 下是仿抖音网页版的页面（精选页是 /douyin/jingxuan，搜索结果页是 /douyin/search/<搜索词> 或 /douyin/jingxuan/search/<搜索词>） */
export const DOUYIN_PAGES: readonly string[] = ['https://www.douyin.com/', `${MOCK}/douyin/`];

/** e2e：本机 mock 的 /bili/ 下是仿 B 站网页版的页面（/bili/video/<BV号>、/bili/bangumi/play/<ep 或 ss 号>、/bili/festival/<活动名> 等） */
export const BILI_PAGES: readonly string[] = ['https://www.bilibili.com/', `${MOCK}/bili/`];

/** e2e：本机 mock 的 /youku/ 下是仿优酷网页版的页面（播放页是 /youku/v_show/id_<视频ID>.html） */
export const YOUKU_PAGES: readonly string[] = ['https://v.youku.com/', `${MOCK}/youku/`];

/** e2e：本机 mock 的 /qq/ 下是仿腾讯视频网页版的页面（播放页是 /qq/x/cover/<专辑ID>/<视频ID>.html 和 /qq/x/page/<视频ID>.html） */
export const QQ_PAGES: readonly string[] = ['https://v.qq.com/', `${MOCK}/qq/`];

/** e2e：本机 mock 的 /iqiyi/ 下是仿爱奇艺网页版的页面（播放页是 /iqiyi/v_<视频ID>.html） */
export const IQIYI_PAGES: readonly string[] = ['https://www.iqiyi.com/', `${MOCK}/iqiyi/`];

/** e2e：本机 mock 的 /mgtv/ 下是仿芒果TV网页版的页面（播放页是 /mgtv/b/<专辑ID>/<视频ID>.html） */
export const MGTV_PAGES: readonly string[] = ['https://www.mgtv.com/', `${MOCK}/mgtv/`];

/** e2e：本机 mock 的 /dedao/ 下是仿得到网页版的页面（直播间是 /dedao/live/detail?id=<直播ID>，课节是 /dedao/course/article?id=<课节ID>） */
export const DEDAO_PAGES: readonly string[] = ['https://www.dedao.cn/', `${MOCK}/dedao/`];

/** e2e：本机 mock 的 /suno/ 下是仿 Suno 网页版的页面（底部播放条照 2026-12-05 实测的结构写；歌曲页是 /suno/song/<歌曲 ID>） */
export const SUNO_PAGES: readonly string[] = ['https://suno.com/', `${MOCK}/suno/`];
export const SUNO_SONG_BASE = `${MOCK}/suno/song/`;
/** e2e：仿 Suno 页面的封面放在本机 mock 的 /sunoimg/ 下，测试不出网 */
export const SUNO_IMAGE_ORIGINS: readonly string[] = ['https://cdn2.suno.ai', MOCK];

/** e2e：本机 mock 的 /qqmusic/ 下是仿 QQ 音乐网页版的页面（照 2026-12-17 实测的结构写；单曲页是 /qqmusic/n/ryqq_v2/songDetail/<歌曲 ID>） */
export const QQ_MUSIC_PAGES: readonly string[] = ['https://y.qq.com/', `${MOCK}/qqmusic/`];
export const QQ_MUSIC_SONG_BASE = `${MOCK}/qqmusic/n/ryqq_v2/songDetail/`;

/** e2e：本机 mock 的 /mchat/ 下是仿 Muse 网页版的页面（主聊天是 /mchat/，旁聊是 /mchat/thread/<会话 ID>；结构是推测的，见 tests/e2e/muse-pages.mjs） */
// 写成一次标了"无副作用"的调用：带 ${MOCK} 的模板字符串打包器不敢当成没用的东西摇掉，别的站的页面脚本里就会留下 Muse 的网址（构建时检查不许）
export const MUSE_PAGES: readonly string[] = /* @__PURE__ */ musePages();
function musePages(): string[] {
  return ['https://muse.ai/', `${MOCK}/mchat/`];
}
export const MUSE_APP_BASE = `${MOCK}/mchat/`;

/** e2e：故事不读的站，加上本机 mock 里仿这些站的路径（仿 YouTube 播放页是 /watch 与 /shorts/；仿新闻页在 /news/，不在这里） */
// 写成一次标了"无副作用"的调用：只有侧边栏用得到这份名单，打包注入网页的脚本时整份丢掉——
// 别的站的页面脚本里不该出现 muse.ai 的地址（构建时检查，见 scripts/build.mjs 里「问 muse」那一段）
export const STORY_SKIP_PAGES: readonly string[] = /* @__PURE__ */ storySkipPages();
function storySkipPages(): string[] {
  return [
    'https://www.youtube.com/',
    'https://m.youtube.com/',
    'https://music.youtube.com/',
    `${MOCK}/watch`,
    `${MOCK}/shorts/`,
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

/** e2e："打开 muse.ai"打开的是本机 mock 的一个空页面，测试不出网 */
export const MUSE_CHAT_URL = `${MOCK}/muse/`;
