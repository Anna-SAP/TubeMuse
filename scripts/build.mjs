// @ts-check
// 构建可直接"加载已解压的扩展程序"的目录。
//   npm run build              → dist/                （正式版：真实 API 地址，manifest 含固定 key，代码里注入 OAuth Client ID）
//   npm run build:e2e          → dist-e2e/            （测试版：所有外部服务与 Google 授权页都指向本机 mock）
//   npm run build:firefox      → dist-firefox/ + release/tubemuse-<版本>-firefox.xpi（Firefox 版，DECISIONS §69）
//   npm run build:firefox-e2e  → dist-firefox-e2e/    （Firefox 测试版，同样指向本机 mock）
//   --version=0.1.0.42         manifest 与安装包文件名用这个版本号，不用 package.json 的（发布用，DECISIONS §70）
// 同一份源码，两个浏览器只差 manifest 与少数几处由 __BROWSER__ 区分的地方（src/platform.ts）。
// manifest 的 host_permissions、CSP connect-src 与豆瓣图片的 img-src 都由 src/config/endpoints*.ts 生成，保证网络出口只有一个来源。
import * as esbuild from 'esbuild';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extensionIdFromPublicKey } from './gen-key.mjs';
import { FIREFOX_ADDON_ID, FIREFOX_DATA_COLLECTION, FIREFOX_E2E_ADDON_ID, FIREFOX_MIN_VERSION, firefoxRedirectUrl } from './firefox.mjs';
import { SECRET_PATTERNS } from './secret-patterns.mjs';
import { isManifestVersion } from './version.mjs';
import { zipDirectory } from './zip.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const e2e = process.argv.includes('--e2e');
const firefox = process.argv.includes('--firefox');
const outdir = join(root, `${firefox ? 'dist-firefox' : 'dist'}${e2e ? '-e2e' : ''}`);
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const versionArg = process.argv.find((a) => a.startsWith('--version='))?.slice('--version='.length);
/** manifest 的版本号：Chrome 与 Firefox 都要求 1–4 段、每段 0–65535 的整数、不带前导 0 */
const version = versionArg ?? String(pkg.version);

/** @param {string} msg @returns {never} */
function fail(msg) {
  console.error(`\n构建失败：${msg}\n`);
  process.exit(1);
}

if (!isManifestVersion(version)) fail(`版本号 ${version} 不能用作扩展版本：要 1–4 段用点隔开的整数，每段 0–65535，不带前导 0（例如 0.1.0.42）。`);

// ── 本地私有配置 ──
// Chrome 用 manifest 的 key 固定扩展 ID；Firefox 用 gecko.id，不需要它
const keyPath = join(root, 'local', 'manifest-key.txt');
if (!firefox && !existsSync(keyPath)) fail('缺少 local/manifest-key.txt。先运行 npm run setup 生成扩展密钥（用于固定扩展 ID）。');
const manifestKey = firefox ? '' : readFileSync(keyPath, 'utf8').trim();
const extensionId = firefox ? '' : extensionIdFromPublicKey(manifestKey);
const geckoId = e2e ? FIREFOX_E2E_ADDON_ID : FIREFOX_ADDON_ID;
const firefoxRedirect = firefoxRedirectUrl(geckoId);
// OAuth Client ID（Google Cloud 里"Web 应用"类型的客户端）不是密钥，构建时注入代码；e2e 用假 ID。
// Firefox 测试版故意不注入：走"在设置页填 Client ID"那条路（别处打好、没带 Client ID 的安装包就是这样用的）
let oauthClientId = e2e && !firefox ? 'e2e-test-client.apps.googleusercontent.com' : '';
const configPath = join(root, 'local', 'config.json');
if (!e2e && existsSync(configPath)) {
  oauthClientId = String(JSON.parse(readFileSync(configPath, 'utf8')).oauthClientId ?? '').trim();
  if (oauthClientId && !/^[\w.-]+\.apps\.googleusercontent\.com$/.test(oauthClientId)) {
    fail(`local/config.json 里的 oauthClientId 看起来不对：${oauthClientId}（应形如 xxxx.apps.googleusercontent.com）`);
  }
}

// ── 读取网络出口（把 endpoints.ts 临时编译成 JS 再导入）──
const endpointsFile = join(root, 'src', 'config', e2e ? 'endpoints.e2e.ts' : 'endpoints.ts');
const compiled = await esbuild.build({ entryPoints: [endpointsFile], bundle: true, write: false, format: 'esm', platform: 'neutral' });
const { ENDPOINTS, TRACKED_SITES, DOUBAN_IMAGE_ORIGINS, XYZ_IMAGE_ORIGINS, SUNO_IMAGE_ORIGINS, XHS_PAGES, EMAIL_PAGES, HN_PAGES, X_PAGES, KUBB_PAGES, IG_PAGES, DOUYIN_PAGES, BILI_PAGES, YOUKU_PAGES, QQ_PAGES, IQIYI_PAGES, MGTV_PAGES, DEDAO_PAGES, XYZ_PAGES, SUNO_PAGES, QQ_MUSIC_PAGES, MUSE_PAGES } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);
/** @type {string[]} */
// 换声的本机伴随服务（127.0.0.1，DECISIONS §103）只在 Chrome 版里：Firefox 版不带这个出口，也不注入换声脚本
const origins = [...new Set(Object.entries(ENDPOINTS).filter(([name]) => !(firefox && name === 'voiceCompanion')).map(([, u]) => new URL(String(u)).origin))];
/**
 * manifest 里的网址匹配规则（host_permissions、内容脚本的 matches）。Firefox 的匹配规则不认端口：
 * 写成 http://127.0.0.1:47321/* 永远匹配不上（161 实测），去掉端口才行。正式版的网址都没有端口，只有测试版的本机 mock 受影响；
 * CSP 的 connect-src 认端口，照常写全。
 * @param {string} pattern
 */
const match = (pattern) => (firefox ? pattern.replace(/^(\w+:\/\/[^/:]+):\d+\//, '$1/') : pattern);
const imgOrigins = [...new Set(['https://i.ytimg.com', ...DOUBAN_IMAGE_ORIGINS, ...XYZ_IMAGE_ORIGINS, ...SUNO_IMAGE_ORIGINS, ...(e2e ? origins.filter((o) => o.startsWith('http://127.0.0.1')) : [])])];

// ── 打包 ──
rmSync(outdir, { recursive: true, force: true });
mkdirSync(outdir, { recursive: true });

/** e2e 构建时整体替换网络出口模块与浏览器语音识别（换成按脚本出字的假识别器）；正式构建不含任何测试代码 */
const swapPlugin = {
  name: 'tubemuse-e2e-swap',
  /** @param {import('esbuild').PluginBuild} build */
  setup(build) {
    if (!e2e) return;
    const swaps = {
      [join(root, 'src', 'config', 'endpoints.ts')]: 'endpoints.e2e.ts',
      [join(root, 'src', 'content', 'speech-engine.ts')]: 'speech-engine.e2e.ts',
      [join(root, 'src', 'content', 'voice-swap-probe.ts')]: 'voice-swap-probe.e2e.ts',
    };
    build.onResolve({ filter: /\/(endpoints|speech-engine|voice-swap-probe)$/ }, (args) => {
      const resolved = join(args.resolveDir, args.path + '.ts');
      const swap = swaps[resolved];
      return swap ? { path: join(dirname(resolved), swap) } : undefined;
    });
  },
};

await esbuild.build({
  entryPoints: {
    background: join(root, 'src', 'background.ts'),
    sidepanel: join(root, 'src', 'ui', 'sidepanel', 'main.tsx'),
    options: join(root, 'src', 'ui', 'options', 'main.tsx'),
    'mic-permission': join(root, 'src', 'ui', 'mic', 'main.ts'),
  },
  outdir,
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'browser',
  target: firefox ? `firefox${parseInt(FIREFOX_MIN_VERSION)}` : 'chrome116',
  jsx: 'automatic',
  jsxImportSource: 'preact',
  // 正式版不带 sourcemap（体积从 8MB 降到约 1.5MB）；e2e 版保留，便于排查测试失败
  sourcemap: e2e ? 'linked' : false,
  minify: false,
  legalComments: 'linked',
  chunkNames: 'chunks/[name]-[hash]',
  define: { 'process.env.NODE_ENV': '"production"', __OAUTH_CLIENT_ID__: JSON.stringify(oauthClientId), __BROWSER__: JSON.stringify(firefox ? 'firefox' : 'chrome') },
  plugins: [swapPlugin],
  logLevel: 'warning',
});

// Capture 的编码 Worker 也在这一批里：它是侧边栏的，不注入任何网页（DECISIONS §159）。
// 内容脚本不能是 ES 模块：单独打成 IIFE（观看追踪、自动字幕、片段录制、多语字幕、小红书及各自的页面内助手各一个文件，互不依赖）
await esbuild.build({
  entryPoints: {
    'content-tracker': join(root, 'src', 'content', 'tracker.ts'),
    'content-subtitles': join(root, 'src', 'content', 'subtitles.ts'),
    'content-clipper': join(root, 'src', 'content', 'clipper.ts'),
    'content-multicc': join(root, 'src', 'content', 'multi-captions.ts'),
    'content-multicc-bridge': join(root, 'src', 'content', 'multi-captions-bridge.ts'),
    'content-xhs': join(root, 'src', 'content', 'xhs.ts'),
    'content-xhs-bridge': join(root, 'src', 'content', 'xhs-bridge.ts'),
    'content-bili': join(root, 'src', 'content', 'bili.ts'),
    'content-email': join(root, 'src', 'content', 'email.ts'),
    'content-hn': join(root, 'src', 'content', 'hn.ts'),
    'content-xyz': join(root, 'src', 'content', 'xyz.ts'),
    'content-dub': join(root, 'src', 'content', 'dub.ts'),
    'content-dub-subs': join(root, 'src', 'content', 'dub-subtitles.ts'),
    'content-suno': join(root, 'src', 'content', 'suno.ts'),
    'content-qqmusic': join(root, 'src', 'content', 'qqmusic.ts'),
    'content-muse': join(root, 'src', 'content', 'muse-chats.ts'),
    'content-muse-pin': join(root, 'src', 'content', 'muse-pin.ts'),
    'content-xcontext': join(root, 'src', 'content', 'x-context.ts'),
    ...(firefox ? {} : { 'content-voice-swap': join(root, 'src', 'content', 'voice-swap.ts'), 'capture-worker': join(root, 'src', 'ui', 'sidepanel', 'capture-worker.ts') }),
  },
  outdir,
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: firefox ? `firefox${parseInt(FIREFOX_MIN_VERSION)}` : 'chrome116',
  sourcemap: e2e ? 'linked' : false,
  minify: false,
  legalComments: 'none',
  define: { __BROWSER__: JSON.stringify(firefox ? 'firefox' : 'chrome') },
  plugins: [swapPlugin],
  logLevel: 'warning',
});

cpSync(join(root, 'static'), outdir, { recursive: true });

// ── manifest ──
const csp = [
  "default-src 'self'",
  "script-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "style-src 'self'",
  `img-src 'self' data: blob: ${imgOrigins.join(' ')}`,
  `connect-src ${origins.join(' ')}`,
  "media-src 'none'",
  "frame-src 'none'",
].join('; ');

const icons = { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png', 48: 'icons/icon-48.png', 128: 'icons/icon-128.png' };
/**
 * 故事（2026-11-18 新增，用户批准，DECISIONS §88）：
 * - scripting：在你点「读这个页面」时把只读的读取函数放进当前标签页跑一次（content/story-reader.ts，下面有构建检查）；
 * - activeTab：你在网页上右键「TubeMuse：讲讲这个故事」或按快捷键时，浏览器对那一个标签页临时放行一次；
 * - contextMenus：那个右键菜单项；
 * - optional_host_permissions：安装时不要任何网站；你点「以后在 xxx 上直接读」时浏览器弹窗、只为那一个网站要权限，随时可以收回。
 * 都不新增网络出口：读取函数不发请求，联网调研走你选的大模型服务方自带的搜索。
 */
const STORY_PERMISSIONS = ['scripting', 'activeTab', 'contextMenus'];
const STORY_OPTIONAL_HOSTS = ['https://*/*', 'http://*/*'];
/**
 * 两个浏览器不同的那几项（DECISIONS §69）：
 * - Chrome：key 固定扩展 ID；后台是 service worker；侧边栏是 side_panel（要 sidePanel 权限）；设置页 options_page。
 * - Firefox：gecko.id 固定扩展 ID（不认 key）；后台是事件页（background.scripts，Firefox 不支持扩展的 service worker）；
 *   侧边栏是 sidebar_action（不需要权限）；设置页 options_ui 在新标签页打开；不认 minimum_chrome_version。
 * @type {Record<string, unknown>}
 */
const browserSpecific = firefox
  ? {
      // data_collection_permissions：Mozilla 签名必填的数据收集声明（DECISIONS §71），Firefox 安装时列给你看
      browser_specific_settings: {
        gecko: { id: geckoId, strict_min_version: FIREFOX_MIN_VERSION, data_collection_permissions: { required: [...FIREFOX_DATA_COLLECTION.required] } },
      },
      permissions: ['storage', 'unlimitedStorage', 'identity', 'alarms', ...STORY_PERMISSIONS],
      optional_host_permissions: STORY_OPTIONAL_HOSTS,
      background: { scripts: ['background.js'], type: 'module' },
      sidebar_action: { default_panel: 'sidepanel.html', default_title: 'TubeMuse', default_icon: icons, open_at_install: false },
      options_ui: { page: 'options.html', open_in_tab: true },
    }
  : {
      // e2e 版不带 key：避免与正式版同 ID 冲突
      ...(e2e ? {} : { key: manifestKey }),
      minimum_chrome_version: '116',
      permissions: ['storage', 'unlimitedStorage', 'sidePanel', 'identity', 'alarms', ...STORY_PERMISSIONS],
      optional_host_permissions: STORY_OPTIONAL_HOSTS,
      background: { service_worker: 'background.js', type: 'module' },
      side_panel: { default_path: 'sidepanel.html' },
      options_page: 'options.html',
    };
const extensionName = e2e ? 'TubeMuse (E2E)' : 'TubeMuse';
/** @type {Record<string, unknown>} */
const manifest = {
  manifest_version: 3,
  name: extensionName,
  // 版本号显示在侧边栏标题栏里（DECISIONS §114）：Chrome 的侧边栏标题栏是浏览器自己的界面，标题取的是 manifest 的 short_name
  //（没有才用 name），扩展运行时改不了——所以把"名字 + 版本号"写在这里，和上面的 version 同一个来源，升级后自己跟着变。
  // 扩展管理页显示的仍是 name 和 version。Firefox 的标题栏由侧边栏页面运行时写（ui/sidepanel/today.tsx），不需要这一项。
  ...(firefox ? {} : { short_name: `${extensionName} ${version}` }),
  version,
  description: '按你的意图在 YouTube 找片：一句话找片、带理由的结果、打分让系统可见地变好。只读、本地优先。',
  ...browserSpecific,
  host_permissions: [...new Set(origins.map((o) => match(`${o}/*`)))],
  // 观看追踪：只读取本地播放器状态。自动字幕：播放时采集该视频音频交给后台转写，并在播放器内叠加只读字幕层。
  // 片段录制：你开始录制后才把这个视频的画面与声音录进内存，保存时交给浏览器存进下载文件夹。
  // 2026-11-04 起也录小红书的视频笔记（DECISIONS §43），2026-11-06 起也录 X 帖子里的视频（DECISIONS §52）：
  // 2026-11-10 起也录酷播播放页的视频（DECISIONS §54）。
  // 这几个站写在同一条里，同一个页面只注入一次。X 是单页应用，从时间线点进帖子不重新加载，所以要匹配整个 x.com；
  // 酷播同理（从首页点进 /play/<ID> 不重新加载），匹配整个 www.kubb.tv，脚本自己只认播放页
  // Instagram 同理（从别的页面回到首页不重新加载），匹配整个 www.instagram.com，脚本自己只认首页信息流
  // 抖音同理（在精选页点开视频、划到下一条都不重新加载），匹配整个 www.douyin.com，脚本自己只认精选页里打开的视频（?modal_id=）
  // B 站同理（换集、换分 P、连播、从列表里点下一个都不重新加载），匹配整个 www.bilibili.com，脚本自己只认页面的主播放器（DECISIONS §64）
  // 优酷同理（换集、放完自动播下一集都不重新加载），匹配整个 v.youku.com，脚本自己只认播放页 /v_show/id_<视频ID>.html（DECISIONS §89）
  // 腾讯视频同理（换集、放完自动播下一集都不重新加载），匹配整个 v.qq.com，脚本自己只认播放页 /x/cover/<专辑ID>/<视频ID>.html 和 /x/page/<视频ID>.html（DECISIONS §95）
  // 爱奇艺同理（换集、放完自动播下一集都不重新加载），匹配整个 www.iqiyi.com，脚本自己只认播放页 /v_<视频ID>.html（DECISIONS §107）；
  // 芒果TV同理（换集、点推荐的短片都不重新加载），匹配整个 www.mgtv.com，脚本自己只认播放页 /b/<专辑ID>/<视频ID>.html 等（DECISIONS §153）；
  // 得到同理（从直播列表、课程目录点进来，换到下一讲都不重新加载），匹配整个 www.dedao.cn，脚本自己只认直播间 /live/detail 和课节页 /course/article（DECISIONS §163）；
  // 换声脚本（下面另一条）不注入爱奇艺、芒果TV和得到：那是另一个功能，这三次都没有要求，也没有在这三个站上验证过
  // 多语字幕：页面内助手（world: MAIN）只读字幕轨列表、开关播放器自己的字幕；另一个脚本复用播放器的字幕请求取你选的语言，叠加显示
  // 小红书（DECISIONS §40）：页面内助手（world: MAIN）只读页面数据里的发布时间；另一个脚本在笔记卡片上显示时间、放收藏按钮。都不发网络请求
  // B 站（DECISIONS §92）：视频页"接下来播放"列表每条视频的播放量那一行后面写上发布时间（由后台向 B 站公开接口查，脚本自己不发请求），
  // 封面左上角放"收藏"按钮和弹窗；侧边栏「B站」页要当前视频时，读页面自己声明的标题、UP 主、发布时间。不点击 B 站的任何按钮
  // 文章（DECISIONS §44、§157）：只在侧边栏「文章」页开着时回答"当前打开的邮件里有哪些文章""这一页 Hacker News 有哪些条目"，不发网络请求，不写页面
  // 小宇宙（DECISIONS §72）：只认单集页；读这一集的信息、看 <audio> 的播放状态，向后台要音频段、送切好的句子，在页面上叠一层只读字幕。不发网络请求
  // 中文配音（DECISIONS §74）：你开启后，把后台从扩展 IndexedDB 交来的本地 .m4a 交给一个不放进页面的 <audio>，跟着视频播放、暂停、拖动；
  // 配音开着时原声降 20%–40%（你选的降幅）。不发网络请求，不往页面插元素
  // Suno（DECISIONS §98）：只读页面底部播放条上的这首歌（歌曲 ID、标题、作者、封面地址）和播放器的时长、在不在放，供侧边栏收藏；
  // 侧边栏点「下载歌词」时读一次歌曲页上的歌名和歌词（DECISIONS §113；歌词折叠着时替你点一下歌词末尾的"… More"，只点这一个）。
  // 点「下载 Style」时读一次 Styles 栏（DECISIONS §160；截断着时替你点一下 Styles 自己末尾的"… More"，只点这一个）。
  // 不发网络请求、不往页面写任何东西、除那两个"… More"外不点击 Suno 的任何按钮、不碰播放器和登录状态
  // 问 muse（DECISIONS §60、§63）：没有新脚本。片段录制脚本在你点「问 muse」时把当前这条视频 / 帖子读一次交给侧边栏；
  // 多语字幕脚本交出位置前后的字幕——已经读到的，或为这一次提问取一种语言（仍是下面检查的那唯一一处同源 /api/timedtext 请求）
  content_scripts: [
    { matches: [...TRACKED_SITES].map((o) => match(`${o}/*`)), js: ['content-tracker.js'], run_at: 'document_idle' },
    { matches: [...TRACKED_SITES].map((o) => match(`${o}/*`)), js: ['content-subtitles.js'], run_at: 'document_idle' },
    { matches: [...new Set([...[...TRACKED_SITES].map((o) => match(`${o}/*`)), ...[...XHS_PAGES, ...X_PAGES, ...KUBB_PAGES, ...IG_PAGES, ...DOUYIN_PAGES, ...BILI_PAGES, ...YOUKU_PAGES, ...QQ_PAGES, ...IQIYI_PAGES, ...MGTV_PAGES, ...DEDAO_PAGES].map((/** @type {string} */ p) => match(`${p}*`))])], js: ['content-clipper.js'], run_at: 'document_idle' },
    { matches: [...TRACKED_SITES].map((o) => match(`${o}/*`)), js: ['content-multicc-bridge.js'], run_at: 'document_idle', world: 'MAIN' },
    { matches: [...TRACKED_SITES].map((o) => match(`${o}/*`)), js: ['content-multicc.js'], run_at: 'document_idle' },
    { matches: XHS_PAGES.map((/** @type {string} */ p) => match(`${p}*`)), js: ['content-xhs-bridge.js'], run_at: 'document_idle', world: 'MAIN' },
    { matches: XHS_PAGES.map((/** @type {string} */ p) => match(`${p}*`)), js: ['content-xhs.js'], run_at: 'document_idle' },
    { matches: BILI_PAGES.map((/** @type {string} */ p) => match(`${p}*`)), js: ['content-bili.js'], run_at: 'document_idle' },
    { matches: EMAIL_PAGES.map((/** @type {string} */ p) => match(`${p}*`)), js: ['content-email.js'], run_at: 'document_idle' },
    { matches: HN_PAGES.map((/** @type {string} */ p) => match(`${p}*`)), js: ['content-hn.js'], run_at: 'document_idle' },
    { matches: XYZ_PAGES.map((/** @type {string} */ p) => match(`${p}*`)), js: ['content-xyz.js'], run_at: 'document_idle' },
    { matches: [...TRACKED_SITES].map((o) => match(`${o}/*`)), js: ['content-dub.js'], run_at: 'document_idle' },
    { matches: [...TRACKED_SITES].map((o) => match(`${o}/*`)), js: ['content-dub-subs.js'], run_at: 'document_idle' },
    { matches: SUNO_PAGES.map((/** @type {string} */ p) => match(`${p}*`)), js: ['content-suno.js'], run_at: 'document_idle' },
    { matches: QQ_MUSIC_PAGES.map((/** @type {string} */ p) => match(`${p}*`)), js: ['content-qqmusic.js'], run_at: 'document_idle' },
    // 「Muse」页（DECISIONS §115）：只读 Muse 左侧栏的聊天列表和当前聊天的最后一条消息，交给后台记在本机；不发网络请求、不写页面、不点击
    { matches: MUSE_PAGES.map((/** @type {string} */ p) => match(`${p}*`)), js: ['content-muse.js'], run_at: 'document_idle' },
    // 固定 Muse 的会话列表（DECISIONS §148）：只在你于「Muse」页选了「固定」时工作——在页面左侧放一列会话、让对话区让开；你点了一行才替你点 Chats 和 Muse 列表里的那一行。不发网络请求
    { matches: MUSE_PAGES.map((/** @type {string} */ p) => match(`${p}*`)), js: ['content-muse-pin.js'], run_at: 'document_idle' },
    // X 上下文解读（DECISIONS §118、§133）：只在首页时间线和帖子页上，给每张帖子卡片贴类型徽章（只看 DOM 结构）、放「解读」按钮；你点某一条时把那一条和
    // 页面上读得到的上下文交给后台调一次大模型。X 是单页应用，所以匹配整个 x.com，脚本自己只认时间线。不发网络请求、不点 X 的任何按钮
    { matches: X_PAGES.map((/** @type {string} */ p) => match(`${p}*`)), js: ['content-xcontext.js'], run_at: 'document_idle' },
    // 换声（DECISIONS §103，只在 Chrome 版）：和片段录制同一批站。你开启后才接入这个视频的声音、叠一张延后画面的画布；不发网络请求
    ...(firefox
      ? []
      : [{ matches: [...new Set([...[...TRACKED_SITES].map((o) => match(`${o}/*`)), ...[...XHS_PAGES, ...X_PAGES, ...KUBB_PAGES, ...IG_PAGES, ...DOUYIN_PAGES, ...BILI_PAGES, ...YOUKU_PAGES, ...QQ_PAGES].map((/** @type {string} */ p) => match(`${p}*`))])], js: ['content-voice-swap.js'], run_at: 'document_idle' }]),
  ],
  commands: {
    'toggle-subtitles': { suggested_key: { default: 'Alt+Shift+S' }, description: '开关当前视频的自动字幕（在小宇宙单集页上开关这一集的字幕）' },
    'toggle-multi-captions': { suggested_key: { default: 'Alt+Shift+C' }, description: '开关当前视频的多语字幕（YouTube 原生字幕叠加显示）' },
    'toggle-clip-recording': { suggested_key: { default: 'Alt+Shift+R' }, description: '开始 / 停止录制当前视频的片段' },
    'story-read': { suggested_key: { default: 'Alt+Shift+G' }, description: '读当前页面的故事（打开侧边栏的「故事」页，读你正在看的新闻或帖子）' },
  },
  action: { default_title: 'TubeMuse', default_icon: icons },
  icons,
  content_security_policy: { extension_pages: csp },
};
writeFileSync(join(outdir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

// ── 产物自检：不得含密钥、令牌；正式版不得含测试地址或测试代码 ──
/** @param {string} dir @returns {string[]} */
function walk(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const forbidden = [
  // 各家 Key / 令牌的格式与仓库自检（tests/unit/secret-hygiene.test.mjs）共用一份（DECISIONS §73）
  ...SECRET_PATTERNS,
  // 给 .crx 签名的私钥（local/extension-key.pem，发布时来自仓库 Secret，DECISIONS §70）只该用来签名，绝不能进安装包
  { re: /-----BEGIN (?:RSA |EC |ENCRYPTED )?PRIVATE KEY-----/, what: '私钥' },
];
if (!e2e) {
  // 只查本项目自己的 mock 地址（SDK 内部有"仅允许 https 或 localhost"之类的无害字符串，不算）
  forbidden.push({ re: /127\.0\.0\.1:47321/, what: '本机测试地址' }, { re: /e2e-fake-token/, what: 'e2e 测试代码' }, { re: /data-fake-speech|FakeSpeechRecognition/, what: 'e2e 假语音识别器' }, { re: /data-voice-probe/, what: 'e2e 的换声测量口' });
}
// 红线：注入 YouTube 的脚本不得发网络请求、不得改动页面
const tracker = readFileSync(join(outdir, 'content-tracker.js'), 'utf8');
for (const bad of [/\bfetch\(/, /XMLHttpRequest/, /\.innerHTML\s*=/, /appendChild\(/, /insertAdjacent/, /\bWebSocket\b/, /sendBeacon/]) {
  if (bad.test(tracker)) fail(`内容脚本里出现了不允许的操作（${bad}）：它只能读取播放器状态。`);
}
// 红线（2026-11-01 变更）：字幕脚本可以采集音频、在播放器里加一层字幕，但不得自己发网络请求（音频经后台发往 OpenAI），
// 不得用 HTML 字符串写入页面（字幕文字只用 textContent），不得读写页面 Cookie，不得触发下载
const subtitles = readFileSync(join(outdir, 'content-subtitles.js'), 'utf8');
for (const bad of [/\bfetch\(/, /XMLHttpRequest/, /\bWebSocket\b/, /sendBeacon/, /\bEventSource\b/, /\.innerHTML\s*=/, /outerHTML\s*=/, /insertAdjacentHTML/, /document\.cookie/, /\.download\s*=/]) {
  if (bad.test(subtitles)) fail(`字幕脚本里出现了不允许的操作（${bad}）：它只能采音频、交给后台、画字幕层。`);
}
// 红线（2026-11-01 变更，DECISIONS §36）：片段录制脚本可以录这个视频的画面与声音、交给浏览器保存，
// 但不得发网络请求、不得往页面里插入任何元素（画布和下载链接都不放进页面）、不得用 HTML 字符串写页面、不得读写 Cookie。
// 2026-11-04 起它也注入小红书（DECISIONS §43），2026-11-06 起也注入 X（DECISIONS §52），2026-11-10 起也注入酷播（DECISIONS §54）、Instagram（DECISIONS §56）和抖音（DECISIONS §57），2026-11-11 起也注入 B 站（DECISIONS §64）：不得模拟事件。
// .click() 只许有两处：它自己不放进页面的下载链接；用户 2026-12-31 批准的例外（DECISIONS §162）——X 上 Capture 前后切 X 播放器自己的 Quality，
// 只经 pressXQuality 一处点，点之前当场再认一遍是不是这个视频的齿轮、齿轮菜单里的 Quality 或其中一档
const clipper = readFileSync(join(outdir, 'content-clipper.js'), 'utf8');
{
  const body = (/** @type {string} */ name) => new RegExp(`function ${name}\\([^)]*\\) \\{\\n([\\s\\S]*?)\\n  \\}`).exec(clipper)?.[1] ?? '';
  const press = body('pressXQuality');
  if ((clipper.match(/\.click\b/g) ?? []).length !== 2 || !/\ba\.click\(\);/.test(body('saveReady')) || !/\btarget\.click\(\);/.test(press)) {
    fail('片段录制脚本只能有两处 .click()：saveReady 里它自己的下载链接，和 pressXQuality 里 X 播放器的清晰度菜单（DECISIONS §162）；不得点击页面上的别的东西。');
  }
  if (!/if \(!ours\)\s*return false;\s*target\.click\(\);/.test(press) || !['xGear(video)', 'openMenu(gear)', 'qualityRadios(menu)', 'isXQualityItem('].every((x) => press.includes(x))) {
    fail('pressXQuality 点之前必须当场认一遍：只能是这个视频的齿轮、齿轮菜单里的 Quality，或 Quality 列表里的一档（DECISIONS §162）。');
  }
  // 只有 X 走得到：captureFrame 里先看站点，别的站的 Capture 不碰播放器的菜单
  if ((clipper.match(/\bwithTopQuality\(/g) ?? []).length !== 2 || !/SITE === "x" && !atKnownTop\(video\)/.test(body('captureFrame'))) fail('切清晰度只许在 X 的 Capture 里用（DECISIONS §162）。');
}
for (const bad of [
  /\bfetch\(/,
  /XMLHttpRequest/,
  /\bWebSocket\b/,
  /sendBeacon/,
  /\bEventSource\b/,
  /\.innerHTML\s*=/,
  /outerHTML\s*=/,
  /insertAdjacent/,
  /appendChild\(/,
  /\.append\(/,
  /\.prepend\(/,
  /insertBefore\(/,
  /replaceChildren\(/,
  /replaceWith\(/,
  /attachShadow\(/,
  /document\.cookie/,
  /getUserMedia|getDisplayMedia/,
  /dispatchEvent\(/,
  /localStorage|sessionStorage|indexedDB/,
]) {
  if (bad.test(clipper)) fail(`片段录制脚本里出现了不允许的操作（${bad}）：它只能录这个视频、交给浏览器保存。`);
}

// 红线（2026-11-02 变更，DECISIONS §37）：多语字幕脚本唯一的网络请求是复用播放器自己的字幕请求（同源 /api/timedtext），
// 只能有一处 fetch；不得用 HTML 字符串写页面、不得读写 Cookie、不得触发下载、不得带上跨站凭据
const multicc = readFileSync(join(outdir, 'content-multicc.js'), 'utf8');
if ((multicc.match(/\bfetch\(/g) ?? []).length !== 1 || !multicc.includes('/api/timedtext')) fail('多语字幕脚本只能有一处 fetch，且只取同源的 /api/timedtext。');
for (const bad of [/XMLHttpRequest/, /\bWebSocket\b/, /sendBeacon/, /\bEventSource\b/, /\.innerHTML\s*=/, /outerHTML\s*=/, /insertAdjacentHTML/, /document\.cookie/, /\.download\s*=/, /credentials:\s*["']include/]) {
  if (bad.test(multicc)) fail(`多语字幕脚本里出现了不允许的操作（${bad}）：它只能取当前视频的字幕、画字幕层。`);
}
// 学习包（DECISIONS §164）：你点章节、句子、词汇时才跳，只有一处改播放位置；不替你播放、暂停，不改倍速和音量
if ((multicc.match(/\.currentTime\s*=[^=]/g) ?? []).length !== 1 || /\.(?:play|pause)\(\)|\.(?:playbackRate|volume|muted)\s*=[^=]/.test(multicc)) fail('多语字幕脚本只能有一处改播放位置（学习包的跳转），不能播放、暂停、改倍速或音量。');
// 页面内助手跑在 YouTube 页面自己的环境里：只读播放器的字幕轨列表、开关播放器自己的字幕；
// 不得发网络请求、不得往页面插元素或写 HTML、不得读页面文字、不得读写 Cookie / 本地存储、不得动态执行代码、不得用扩展接口
const bridge = readFileSync(join(outdir, 'content-multicc-bridge.js'), 'utf8');
for (const bad of [
  /\bfetch\(/,
  /XMLHttpRequest/,
  /\bWebSocket\b/,
  /sendBeacon/,
  /\bEventSource\b/,
  /innerHTML/,
  /outerHTML/,
  /insertAdjacent/,
  /appendChild\(/,
  /\.append\(/,
  /\.prepend\(/,
  /insertBefore\(/,
  /replaceChildren\(/,
  /replaceWith\(/,
  /attachShadow\(/,
  /\.textContent\b/,
  /\.innerText\b/,
  /document\.cookie/,
  /localStorage|sessionStorage|indexedDB/,
  /\beval\(|new Function\(/,
  /\bchrome\./,
]) {
  if (bad.test(bridge)) fail(`多语字幕的页面内助手里出现了不允许的操作（${bad}）：它只能读字幕轨列表、开关播放器的字幕。`);
}

// 小红书（2026-11-03 新增，DECISIONS §40）：页面脚本可以往笔记卡片里加时间与收藏按钮，但不得发任何网络请求、
// 不得用 HTML 字符串写页面、不得读写 Cookie / 页面的本地存储、不得点击或模拟点击小红书自己的按钮（不会替你收藏、点赞、关注）、
// 不得直接写扩展存储（收藏经后台校验后写入）、不得动态执行代码
const xhs = readFileSync(join(outdir, 'content-xhs.js'), 'utf8');
for (const bad of [
  /\bfetch\(/,
  /XMLHttpRequest/,
  /\bWebSocket\b/,
  /sendBeacon/,
  /\bEventSource\b/,
  /innerHTML/,
  /outerHTML/,
  /insertAdjacentHTML/,
  /document\.cookie/,
  /localStorage|sessionStorage|indexedDB/,
  /\.click\(\)/,
  /dispatchEvent\(/,
  /chrome\.storage\.local\.(set|remove|clear)\(/,
  /\beval\(|new Function\(/,
  /window\.open\(/,
  /\.download\s*=/,
]) {
  if (bad.test(xhs)) fail(`小红书脚本里出现了不允许的操作（${bad}）：它只能在卡片上显示时间、放收藏按钮。`);
}
// 小红书的页面内助手跑在小红书页面自己的环境里：只读页面数据里的发布时间；
// 不得发网络请求、不得碰页面元素（连 document 都不用）、不得读写 Cookie / 本地存储、不得动态执行代码、不得用扩展接口
const xhsBridge = readFileSync(join(outdir, 'content-xhs-bridge.js'), 'utf8');
for (const bad of [
  /\bfetch\(/,
  /XMLHttpRequest/,
  /\bWebSocket\b/,
  /sendBeacon/,
  /\bEventSource\b/,
  /\bdocument\./,
  /innerHTML|outerHTML|insertAdjacent/,
  /localStorage|sessionStorage|indexedDB/,
  /\beval\(|new Function\(/,
  /\bchrome\./,
]) {
  if (bad.test(xhsBridge)) fail(`小红书的页面内助手里出现了不允许的操作（${bad}）：它只能读页面数据里的发布时间。`);
}

// B 站（2026-11-25 新增，DECISIONS §92）：页面脚本可以在"接下来播放"列表里加发布时间、放收藏按钮，但不得发任何网络请求
// （发布时间由后台向 B 站公开接口查）、不得用 HTML 字符串写页面、不得读写 Cookie / 页面的本地存储、不得点击或模拟点击 B 站的按钮
// （不会替你收藏、点赞、投币、关注）、不得直接写扩展存储（收藏经后台校验后写入）、不得读页面数据（__INITIAL_STATE__）、不得动态执行代码
const biliScript = readFileSync(join(outdir, 'content-bili.js'), 'utf8');
for (const bad of [
  /\bfetch\(/,
  /XMLHttpRequest/,
  /\bWebSocket\b/,
  /sendBeacon/,
  /\bEventSource\b/,
  /innerHTML/,
  /outerHTML/,
  /insertAdjacentHTML/,
  /document\.cookie/,
  /localStorage|sessionStorage|indexedDB/,
  /\.click\(\)/,
  /dispatchEvent\(/,
  /chrome\.storage\.local\.(set|remove|clear)\(/,
  /__INITIAL_STATE__/,
  /\beval\(|new Function\(/,
  /window\.open\(/,
  /\.download\s*=/,
  /getUserMedia|getDisplayMedia|captureStream/,
]) {
  if (bad.test(biliScript)) fail(`B 站脚本里出现了不允许的操作（${bad}）：它只能在推荐列表里显示发布时间、放收藏按钮。`);
}
// B 站的公开接口是新增的网络出口（DECISIONS §92）：只允许 api.bilibili.com，B 站网站本身和别的 B 站域名都不进 connect-src / host_permissions
if (origins.some((o) => /bilibili\.com/i.test(o) && o !== 'https://api.bilibili.com')) fail('B 站只有 api.bilibili.com 可以出现在网络出口里：网站本身只注入脚本，扩展不向它发请求。');

// Suno（2026-12-05 新增，DECISIONS §98）：注入 suno.com 的脚本只读页面底部播放条上的这首歌和播放器的状态，交给侧边栏收藏；
// 2026-12-18 起（DECISIONS §113）侧边栏点「下载歌词」时，再读一次这个歌曲页主区的歌名和歌词栏，交给侧边栏存成 txt；
// 折叠着、详情栏里又没有这一首的全文时，替你点一下歌词栏末尾的"… More"（用户同意的）；
// 2026-12-31 起（DECISIONS §160）侧边栏点「下载 Style」时，读一次主区的 Styles 栏，截断着时替你点一下 Styles 自己末尾的"… More"（用户要求的）。
// 全脚本只许这两处 .click()，各在各的函数里（见下面的检查）。
// 不得发任何网络请求、不得往页面写任何东西（一个元素都不加、不改文字和属性）、除那两处外不得点击，不得模拟事件（不会替你点赞、收藏、下载）、
// 不得碰播放器（不播放、不暂停、不跳转、不改音量和倍速）、不得录音录屏或采集声音、不得碰 Cookie / 页面存储 / 登录状态、
// 不得读页面数据（Next.js 的 __NEXT_DATA__ / __next_f）、不得直接写扩展存储、不得触发下载、不得动态执行代码
const sunoScript = readFileSync(join(outdir, 'content-suno.js'), 'utf8');
for (const bad of [
  /\bfetch\(/,
  /XMLHttpRequest/,
  /\bWebSocket\b/,
  /sendBeacon/,
  /\bEventSource\b/,
  /\bimport\(/,
  /innerHTML|outerHTML|insertAdjacent/,
  /appendChild\(|\.append\(|\.prepend\(|insertBefore\(|replaceChildren\(|replaceWith\(|removeChild\(/,
  /createElement\(|attachShadow\(/,
  /setAttribute\(|removeAttribute\(|toggleAttribute\(|classList\.(add|remove|toggle)\(/,
  /\.(textContent|innerText|nodeValue|value|src|href)\s*=[^=]/,
  /dispatchEvent\(|new\s+(Mouse|Pointer|Keyboard)?Event\(|\.focus\(\)|\.submit\(\)|requestSubmit\(/,
  /\.play\(\)|\.pause\(\)|\.load\(\)|\.currentTime\s*=[^=]|\.volume\s*=[^=]|\.muted\s*=[^=]|\.playbackRate\s*=[^=]/,
  /getUserMedia|getDisplayMedia|captureStream|createMediaElementSource/,
  /document\.cookie|cookieStore/,
  /localStorage|sessionStorage|indexedDB/,
  /\bClerk\b|getToken|__session|Authorization/,
  /__NEXT_DATA__|__next_f/,
  /chrome\.storage\.local\.(set|remove|clear)\(/,
  /\beval\(|new Function\(/,
  /window\.open\(|location\.(assign|replace|reload)\(|location(\.href)?\s*=[^=]/,
  /\.download\s*=/,
]) {
  if (bad.test(sunoScript)) fail(`Suno 脚本里出现了不允许的操作（${bad}）：它只能读播放条上的这首歌、歌曲页上的歌名、歌词和 Styles，告诉侧边栏（只许点歌词和 Styles 各自的"… More"，不下载）。`);
}
// 两处点击各归各的：一处在 expandMainLyrics（只有 readLyrics 用它，按钮来自 mainLyrics），一处在 expandMainStyles（只有 readStyle 用它，按钮来自 mainStyles）
if ((sunoScript.match(/\.click\b/g) ?? []).length !== 2) fail('Suno 脚本只能有两处 .click()（下载歌词时点歌词末尾的"… More"，DECISIONS §113；下载 Style 时点 Styles 末尾的"… More"，§160），不得点 Suno 页面上的别的东西。');
for (const [expand, read, column] of [
  ['expandMainLyrics', 'readLyrics', 'mainLyrics'],
  ['expandMainStyles', 'readStyle', 'mainStyles'],
]) {
  const body = (/** @type {string | undefined} */ name) => new RegExp(`async function ${name}\\([^)]*\\) \\{\\n([\\s\\S]*?)\\n  \\}`).exec(sunoScript)?.[1] ?? '';
  const other = column === 'mainLyrics' ? 'mainStyles' : 'mainLyrics';
  const uses = (sunoScript.match(new RegExp(`\\b${expand}\\(`, 'g')) ?? []).length;
  if (!/^\s*more\.click\(\);/.test(body(expand)) || uses !== 2 || !body(read).includes(`${expand}(more`) || !body(read).includes(`${column}()`) || (body(read) + body(expand)).includes(`${other}(`)) {
    fail(`Suno 脚本里 ${expand} 应当正好点一下 ${column} 认出来的那个"… More"，而且只在 ${read} 里用；歌词和 Styles 的"… More"不得混用（DECISIONS §113、§160）。`);
  }
}

// 扩展不向 Suno 发任何请求（网站、接口、音频与图片 CDN 都不进 connect-src / host_permissions）；封面图片 CDN 只进 img-src
if (origins.some((o) => /suno\.(com|ai)$/i.test(new URL(o).hostname))) fail('Suno 的域名不应出现在网络出口里：扩展不向 Suno 发请求，封面只作图片加载（img-src）。');
if (SUNO_IMAGE_ORIGINS.some((/** @type {string} */ o) => /suno/i.test(o) && o !== 'https://cdn2.suno.ai')) fail('Suno 只有封面图片 CDN（cdn2.suno.ai）可以进 img-src。');

// QQ 音乐（2026-12-17 新增，DECISIONS §111）：注入 y.qq.com 的脚本只读网址、canonical 链接和单曲页顶上的歌名、歌手、专辑，交给侧边栏收藏。
// 不得发任何网络请求、不得往页面写任何东西（一个元素都不加、不改文字和属性）、不得点击或模拟事件（不会替你播放、收藏、下载）、
// 不得碰播放器或采集声音、不得碰 Cookie / 页面存储 / 登录状态、不得读页面数据（__INITIAL_DATA__）、不得直接写扩展存储、
// 不得触发下载或跳转、不得动态执行代码
const qqMusicScript = readFileSync(join(outdir, 'content-qqmusic.js'), 'utf8');
for (const bad of [
  /\bfetch\(/,
  /XMLHttpRequest/,
  /\bWebSocket\b/,
  /sendBeacon/,
  /\bEventSource\b/,
  /\bimport\(/,
  /innerHTML|outerHTML|insertAdjacent/,
  /appendChild\(|\.append\(|\.prepend\(|insertBefore\(|replaceChildren\(|replaceWith\(|removeChild\(|\.remove\(\)/,
  /createElement\(|attachShadow\(/,
  /setAttribute\(|removeAttribute\(|toggleAttribute\(|classList\.(add|remove|toggle)\(/,
  /\.(textContent|innerText|nodeValue|value|src|href|title)\s*=[^=]/,
  /\.click\(\)|dispatchEvent\(|\.focus\(\)|\.submit\(\)/,
  /\.play\(\)|\.pause\(\)|\.load\(\)|\.currentTime\s*=[^=]|\.volume\s*=[^=]|\.muted\s*=[^=]|\.playbackRate\s*=[^=]/,
  /getUserMedia|getDisplayMedia|captureStream|createMediaElementSource/,
  /document\.cookie|cookieStore/,
  /localStorage|sessionStorage|indexedDB/,
  /__INITIAL_DATA__|__INITIAL_STATE__/,
  /chrome\.storage\.local\.(set|remove|clear)\(/,
  /\beval\(|new Function\(/,
  /window\.open\(|location\.(assign|replace|reload)\(|location(\.href)?\s*=[^=]|history\.(pushState|replaceState|back|forward|go)\(/,
  /\.download\s*=/,
]) {
  if (bad.test(qqMusicScript)) fail(`QQ 音乐脚本里出现了不允许的操作（${bad}）：它只能读单曲页上这首歌的歌名、歌手、专辑，告诉侧边栏。`);
}
// 扩展不向 QQ 音乐发任何请求，也不显示它的图片：y.qq.com 与 QQ 音乐的图片域名都不进 connect-src / host_permissions / img-src
if (origins.some((o) => /(^|\.)y\.qq\.com$|(^|\.)gtimg\.cn$/i.test(new URL(o).hostname))) fail('QQ 音乐的域名不应出现在网络出口里：扩展不向 QQ 音乐发请求（DECISIONS §111）。');
if (imgOrigins.some((o) => /(^|\.)y\.qq\.com$|(^|\.)gtimg\.cn$/i.test(new URL(o).hostname))) fail('QQ 音乐的域名不应出现在 img-src 里：收藏列表不显示封面（DECISIONS §111）。');

// 「Muse」页（2026-12-21 新增，DECISIONS §115）：注入 muse.ai 的脚本只读网址、左侧栏里各个旁聊的链接 / 标题 / 那一行上的日期，
// （旁聊不是带网址的链接时：从"旁聊"分组标题往下认那一组行，会话 ID 只从行的属性或"你点开的 / 选中的那一行 = 网址里的这个会话"来，DECISIONS §116）
// 以及当前打开的这个聊天里最后一条消息的文字，交给扩展后台记在本机。
// 不得发任何网络请求（不调 Muse 的接口）、不得往页面写任何东西（一个元素都不加、不改文字和属性）、不得点击或模拟事件
// （不会替你发消息、新建 / 删除 / 归档聊天、点"显示更多"）、不得碰输入框的内容、不得碰播放器或采集声音、
// 不得碰 Cookie / 页面存储 / 登录状态、不得读页面数据（__NEXT_DATA__ 之类）、不得直接写扩展存储、不得触发下载或跳转、不得动态执行代码
const museScript = readFileSync(join(outdir, 'content-muse.js'), 'utf8');
for (const bad of [
  /\bfetch\(/,
  /XMLHttpRequest/,
  /\bWebSocket\b/,
  /sendBeacon/,
  /\bEventSource\b/,
  /\bimport\(/,
  /innerHTML|outerHTML|insertAdjacent/,
  /appendChild\(|\.append\(|\.prepend\(|insertBefore\(|replaceChildren\(|replaceWith\(|removeChild\(|\.remove\(\)/,
  /createElement\(|attachShadow\(/,
  /setAttribute\(|removeAttribute\(|toggleAttribute\(|classList\.(add|remove|toggle)\(/,
  /\.(textContent|innerText|nodeValue|value|src|href)\s*=[^=]/,
  /\.click\(\)|dispatchEvent\(|\.focus\(\)|\.submit\(\)|\.scrollIntoView\(|\.scrollTo\(/,
  // 它看着你在左侧栏按下了哪一行（DECISIONS §116），但不拦、不改这次点击
  /preventDefault\(|stopPropagation\(|stopImmediatePropagation\(/,
  /\.play\(\)|\.pause\(\)|\.load\(\)|\.currentTime\s*=[^=]|\.volume\s*=[^=]|\.muted\s*=[^=]|\.playbackRate\s*=[^=]/,
  /getUserMedia|getDisplayMedia|captureStream|createMediaElementSource/,
  /document\.cookie|cookieStore/,
  /localStorage|sessionStorage|indexedDB/,
  /__NEXT_DATA__|__next_f|__INITIAL_STATE__|__reactFiber|__reactProps/,
  /chrome\.storage\.local\.(set|remove|clear)\(/,
  /\beval\(|new Function\(/,
  /window\.open\(|location\.(assign|replace|reload)\(|location(\.href)?\s*=[^=]|history\.(pushState|replaceState|back|forward|go)\(/,
  /\.download\s*=/,
]) {
  if (bad.test(museScript)) fail(`Muse 聊天列表脚本里出现了不允许的操作（${bad}）：它只能读 Muse 左侧栏的聊天列表和当前聊天的最后一条消息，交给后台记在本机。`);
}

// 固定 Muse 的会话列表（2026-12-28 新增，用户要求，DECISIONS §148）：上面那个脚本照旧一样都不许写、不许点；要写、要点的只有这一个，而且只许这几样：
// - 往页面里放一个元素（自己那一列，documentElement.append 只许一处；里面是 Shadow DOM，只用 createElement + textContent）；
// - 改 Muse 的元素只许改行内样式（style.setProperty / removeProperty），不许改属性、类名和文字；
// - .click() 只许一处（tap()，只由你在这一列里的点击走到，点的是 Chats 按钮和 Muse 列表里你选的那一行）；
// - 换网址只许一处，而且只许换到你选的那个聊天的网址（Muse 那边点不成时的退路）。
// 不得发任何网络请求、不得模拟别的事件、不得碰焦点和输入框的内容、不得滚动 Muse 的页面、不得碰播放器、Cookie / 页面存储 / 登录状态、页面数据，
// 不得写扩展存储、不得触发下载、不得动态执行代码
const musePinScript = readFileSync(join(outdir, 'content-muse-pin.js'), 'utf8');
for (const bad of [
  /\bfetch\(/,
  /XMLHttpRequest/,
  /\bWebSocket\b/,
  /sendBeacon/,
  /\bEventSource\b/,
  /\bimport\(/,
  /innerHTML|outerHTML|insertAdjacent/,
  /appendChild\(|\.prepend\(|insertBefore\(|replaceWith\(|removeChild\(|\.before\(|\.after\(/,
  /setAttribute\(|removeAttribute\(|toggleAttribute\(/,
  /\.(innerText|nodeValue|value|src|href)\s*=[^=]/,
  /dispatchEvent\(|new\s+(Mouse|Pointer|Keyboard|Touch|Input|Custom)?Event\(|\.focus\(\)|\.blur\(\)|\.submit\(\)|requestSubmit\(/,
  /scrollIntoView|\.scrollTo\(|\.scrollBy\(|scrollTop\s*=[^=]|scrollLeft\s*=[^=]/,
  /\.play\(\)|\.pause\(\)|\.load\(\)|\.currentTime\s*=[^=]|\.volume\s*=[^=]|\.muted\s*=[^=]/,
  /getUserMedia|getDisplayMedia|captureStream|createMediaElementSource/,
  /document\.cookie|cookieStore/,
  /localStorage|sessionStorage|indexedDB/,
  /__NEXT_DATA__|__reactFiber|__reactProps|__INITIAL_STATE__/,
  /chrome\.storage\.(local|sync|session)\.(set|remove|clear)\(/,
  /\beval\(|new Function\(/,
  /window\.open\(|location\.(replace|reload)\(|location(\.href)?\s*=[^=]|history\.(pushState|replaceState|back|forward|go)\(/,
  /\.download\s*=/,
]) {
  if (bad.test(musePinScript)) fail(`固定 Muse 会话列表的脚本里出现了不允许的操作（${bad}）：它只能放自己那一列、让对话区让开、在你点了一行之后替你打开那个聊天。`);
}
for (const { re, what } of [
  { re: /\.click\(\)/g, what: '点击（tap()）' },
  { re: /documentElement\.append\(/g, what: '往页面里放元素' },
  { re: /location\.assign\(/g, what: '换网址' },
]) {
  if ((musePinScript.match(re) ?? []).length !== 1) fail(`固定 Muse 会话列表的脚本里，${what}应该正好一处（${re}）。`);
}
if (!/function tap\(target\) \{\s*target\.click\(\);\s*\}/.test(musePinScript) || !/location\.assign\(museChatUrl\(key\)\)/.test(musePinScript)) fail('固定 Muse 会话列表的脚本：点击只许在 tap() 里，换网址只许换到你选的那个聊天。');

// 扩展不向 Muse 发任何请求，也不加载它的图片：muse.ai / meta.ai 的域名都不进 connect-src / host_permissions / img-src
if (origins.some((o) => /(^|\.)(muse|meta)\.ai$/i.test(new URL(o).hostname))) fail('Muse 的域名不应出现在网络出口里：扩展不向 Muse 发请求（DECISIONS §115）。');
if (imgOrigins.some((o) => /(^|\.)(muse|meta)\.ai$/i.test(new URL(o).hostname))) fail('Muse 的域名不应出现在 img-src 里（DECISIONS §115）。');

// X 上下文解读（2026-12-21 新增，DECISIONS §118）：注入 x.com 的第二个脚本（另一个是片段录制）。只在首页时间线和帖子页（§133）上，给每张帖子卡片贴一个
// 类型徽章、放一个「解读」按钮（Shadow DOM，只用 createElement + textContent）；你点某一条的「解读」时，把那一条和页面上读得到的上下文
// 经扩展消息交给后台调大模型。不得发任何网络请求、不得用 HTML 字符串写页面、不得点击或模拟事件（不点赞、不关注、不发帖、
// 不点"显示更多"、不展开串帖）、不得聚焦或提交任何东西、不得滚动页面（不自己滚去抓更多帖子）、不得碰 Cookie / 页面存储 / 登录状态、
// 不得读页面数据或 React 的内部状态、不得碰播放器或采集声音、不得直接写扩展存储、不得触发下载或跳转、不得动态执行代码；
// 往 X 的页面里放东西只有一处（insertBefore：把自己那一块放到操作栏上方），不得往控制台写东西（抓不到结构时静默，用户定的）
// 2026-12-22（DECISIONS §120）：认不出操作栏时那一块放在卡片内容那一栏的末尾，仍是同一处 insertBefore；设置页点「检查 X 页面」时回一份只有个数和结构的检查结果（经扩展消息，不写控制台、不存）
// 2026-12-22（DECISIONS §121）：真实页面上卡片不带任何 data-testid：认法改成只看结构（链接的网址类别、带 lang 的块、块的位置大小颜色），下面这些检查一条不变
// 2026-12-22（DECISIONS §122）：连接线也到卡片外面那几层包装、两张卡片之间的空块里找，伪元素 / 边线 / 渐变背景画的也认（仍然只读样式和位置）；
// MutationObserver 多看 class / style / href / 文字有没有变（只当"该重看了"的信号）。下面这些检查一条不变
// 2026-12-24（DECISIONS §128，用户要求放宽）：回复徽章的悬停预览要同源取一次帖子页——fetch 只许有一处，而且只许是那一种写法（只取网址的来源 + 路径、不跟跳转）；别的联网办法照旧一律不许
// 2026-12-25（DECISIONS §139，用户要求放宽）：「存为 PNG」把解读画到一张不放进页面的画布上、由浏览器存成文件——.click() 和 .download 各只许一处，都是我们自己那个不放进页面的下载链接；
// 画布上只许画文字和色块：不得把图片、视频、页面画进去（drawImage），也不得用截图类接口。仍然不发请求、不经过后台
const xContextScript = readFileSync(join(outdir, 'content-xcontext.js'), 'utf8');
for (const bad of [
  /XMLHttpRequest/,
  /\bWebSocket\b/,
  /sendBeacon/,
  /\bEventSource\b/,
  /\bimport\(/,
  /innerHTML|outerHTML|insertAdjacent/,
  /appendChild\(|\.prepend\(|replaceWith\(|removeChild\(/,
  /dispatchEvent\(|new\s+(Mouse|Pointer|Keyboard|Touch|Input)?Event\(|\.focus\(\)|\.blur\(\)|\.submit\(\)|requestSubmit\(/,
  /preventDefault\(/,
  /scrollIntoView|\.scrollTo\(|\.scrollBy\(|scrollTop\s*=[^=]|scrollLeft\s*=[^=]/,
  /\.play\(\)|\.pause\(\)|\.load\(\)|\.currentTime\s*=[^=]|\.volume\s*=[^=]|\.muted\s*=[^=]|\.playbackRate\s*=[^=]/,
  /getUserMedia|getDisplayMedia|captureStream|createMediaElementSource/,
  /document\.cookie|cookieStore/,
  /localStorage|sessionStorage|indexedDB/,
  /__INITIAL_STATE__|__reactFiber|__reactProps|__NEXT_DATA__/,
  /chrome\.storage\.local\.(set|remove|clear)\(/,
  /\beval\(|new Function\(/,
  /window\.open\(|location\.(assign|replace|reload)\(|location(\.href)?\s*=[^=]|history\.(pushState|replaceState|back|forward|go)\(/,
  /drawImage\(|createImageBitmap|createPattern\(|captureVisibleTab|foreignObject|chrome\.downloads/,
  /\bconsole\./,
]) {
  if (bad.test(xContextScript)) fail(`X 上下文解读脚本里出现了不允许的操作（${bad}）：它只能在时间线的卡片上贴类型徽章、放「解读」按钮，把你点的那一条交给后台。`);
}
if ((xContextScript.match(/\.click\(\)/g) ?? []).length !== 1 || !/a\.download = fileName;\s*a\.rel = "noopener";\s*a\.click\(\);/.test(xContextScript) || (xContextScript.match(/\.download\s*=[^=]/g) ?? []).length !== 1) {
  fail('X 上下文解读脚本只能有一处 .click() 和一处 .download：「存为 PNG」自己那个不放进页面的下载链接（DECISIONS §139），不得点击页面上的任何东西。');
}
if ((xContextScript.match(/insertBefore\(/g) ?? []).length !== 1) fail('X 上下文解读脚本只能有一处往 X 的页面里放东西（insertBefore：自己那一块放到操作栏上方，认不出操作栏时放在卡片内容的末尾）。');
// 2026-12-24（DECISIONS §131，用户要求放宽）：只有广告卡可以藏，而且只用一种办法——给那一块加行内 display: none（藏的时候一处、X 把它冲掉时补一处），不删、不移动 X 的元素
if ((xContextScript.match(/setProperty\("display", "none", "important"\)/g) ?? []).length !== 2) fail('X 上下文解读脚本里藏 X 元素的写法和约定的不一样：只许藏广告卡，只许用行内 display: none（DECISIONS §131）。');
const xFetches = xContextScript.match(/\bfetch\([^\n]*/g) ?? [];
if (xFetches.length !== 1 || !/^fetch\(url\.origin \+ url\.pathname, \{ method: "GET", credentials: "include", redirect: "error", signal: /.test(xFetches[0] ?? '')) {
  fail(`X 上下文解读脚本只能有一处网络请求（回复徽章的悬停预览：同源 GET 这条回复的帖子页，DECISIONS §128），现在是 ${xFetches.length} 处：${xFetches.join(' | ').slice(0, 300)}`);
}
// 扩展后台和侧边栏不向 X 网站发任何请求（X 的数据只走官方 API：api.x.com；页面脚本里的那一处同源请求见上）：x.com / twitter.com 本身不进 connect-src / host_permissions / img-src
if ([...origins, ...imgOrigins].some((o) => /^(x|twitter)\.com$/i.test(new URL(o).hostname))) fail('x.com 不应出现在网络出口里：扩展只向 X 的官方 API（api.x.com）发请求，网站本身只注入脚本（DECISIONS §118）。');

// 文章（原名 eMails，2026-11-04 新增，DECISIONS §44）：注入 Gmail 的脚本只读打开的这封邮件：不得发网络请求、不得写页面（一个元素都不加）、
// 不得点击或模拟事件（不会替你归档、删除、标记）、不得碰 Cookie / 本地存储 / 扩展存储、不得读收件人与发件人地址、不得自己观察页面
const email = readFileSync(join(outdir, 'content-email.js'), 'utf8');
for (const bad of [
  /\bfetch\(/,
  /XMLHttpRequest/,
  /\bWebSocket\b/,
  /sendBeacon/,
  /\bEventSource\b/,
  /innerHTML|outerHTML|insertAdjacent/,
  /appendChild\(/,
  /\.append\(/,
  /\.prepend\(/,
  /insertBefore\(/,
  /replaceChildren\(/,
  /replaceWith\(/,
  /createElement\(/,
  /attachShadow\(/,
  /setAttribute\(/,
  /\.click\(\)/,
  /dispatchEvent\(/,
  /document\.cookie/,
  /localStorage|sessionStorage|indexedDB/,
  /chrome\.storage/,
  /sendMessage\(/,
  /MutationObserver|setInterval/,
  /getAttribute\(["']email["']\)/,
  /\beval\(|new Function\(/,
  /window\.open\(/,
]) {
  if (bad.test(email)) fail(`邮件脚本里出现了不允许的操作（${bad}）：它只能在被问到时读打开的这封邮件。`);
}

// 文章：Hacker News（2026-12-30 新增，DECISIONS §157）：注入 HN 的脚本只在被问到时读当前条目列表上写着的字：不得发网络请求、
// 不得写页面、不得点击或模拟事件（不会替你投票、隐藏、翻页）、不得碰 Cookie / 本地存储 / 扩展存储、不得自己观察页面、不得跳转
const hnScript = readFileSync(join(outdir, 'content-hn.js'), 'utf8');
for (const bad of [
  /\bfetch\(/,
  /XMLHttpRequest/,
  /\bWebSocket\b/,
  /sendBeacon/,
  /\bEventSource\b/,
  /\bimport\(/,
  /innerHTML|outerHTML|insertAdjacent/,
  /appendChild\(|\.append\(|\.prepend\(|insertBefore\(|replaceChildren\(|replaceWith\(|removeChild\(|\.remove\(\)/,
  /createElement\(|attachShadow\(/,
  /setAttribute\(|removeAttribute\(|toggleAttribute\(|classList\.(add|remove|toggle)\(/,
  /\.(textContent|innerText|nodeValue|value|src|href)\s*=[^=]/,
  /\.click\(\)|dispatchEvent\(|\.focus\(\)|\.submit\(\)/,
  /document\.cookie|cookieStore/,
  /localStorage|sessionStorage|indexedDB/,
  /chrome\.storage/,
  /sendMessage\(/,
  /MutationObserver|setInterval|setTimeout/,
  /\beval\(|new Function\(/,
  /window\.open\(|location\.(assign|replace|reload)\(|location(\.href)?\s*=[^=]|history\.(pushState|replaceState|back|forward|go)\(/,
]) {
  if (bad.test(hnScript)) fail(`Hacker News 脚本里出现了不允许的操作（${bad}）：它只能在被问到时读当前这一页的条目。`);
}
// 扩展不向 Hacker News 发任何请求，也不用它的接口（hacker-news.firebaseio.com、hn.algolia.com）：这些域名都不进 connect-src / host_permissions / img-src
if ([...origins, ...imgOrigins].some((o) => /(^|\.)ycombinator\.com$|hacker-news|(^|\.)algolia\.(com|net)$/i.test(new URL(o).hostname))) fail('Hacker News 的域名不应出现在网络出口里：扩展只读你打开着的那一页（DECISIONS §157）。');

// 故事（2026-11-18 新增，DECISIONS §88）：读取函数在你点「读这个页面」时被放进当前标签页跑一次（executeScript），只读不写。
// 单独打一遍包来查：不得发任何网络请求、不得往页面写任何东西（插元素、写 HTML、改文字、改属性、改样式）、不得点击或模拟事件、
// 不得碰 Cookie / 页面存储、不得用扩展接口、不得跳转或开新窗口、不得动态执行代码
const storyReader = (
  await esbuild.build({ entryPoints: [join(root, 'src', 'content', 'story-reader.ts')], bundle: true, write: false, format: 'esm', platform: 'browser', target: 'chrome116', logLevel: 'warning' })
).outputFiles[0].text;
for (const bad of [
  /\bfetch\(/,
  /XMLHttpRequest/,
  /\bWebSocket\b/,
  /sendBeacon/,
  /\bEventSource\b/,
  /\bimport\(/,
  /innerHTML|outerHTML|insertAdjacent/,
  /appendChild\(|\.append\(|\.prepend\(|insertBefore\(|replaceChildren\(|replaceWith\(|removeChild\(|\.remove\(\)/,
  /createElement\(|attachShadow\(/,
  /setAttribute\(|removeAttribute\(|toggleAttribute\(|classList\.(add|remove|toggle)\(/,
  /\.(textContent|innerText|nodeValue|value|src|href)\s*=[^=]/,
  /\.style\b/,
  /\.click\(\)|dispatchEvent\(|\.focus\(\)|\.submit\(\)/,
  /document\.cookie/,
  /localStorage|sessionStorage|indexedDB/,
  /\bchrome\.|\bbrowser\./,
  /\beval\(|new Function\(/,
  /window\.open\(|location\.(assign|replace|reload)\(|location(\.href)?\s*=[^=]/,
  /\.download\s*=/,
]) {
  if (bad.test(storyReader)) fail(`故事的页面读取函数里出现了不允许的操作（${bad}）：它只能读这一页、把结果交回侧边栏。`);
}
// 全部打包产物里只有一处 executeScript：侧边栏的故事页（ui/sidepanel/story-page.ts），放进去的只是上面查过的读取函数
{
  const calls = walk(outdir)
    .filter((f) => f.endsWith('.js'))
    .reduce((n, f) => n + (readFileSync(f, 'utf8').match(/\.executeScript\(/g) ?? []).length, 0);
  if (calls !== 1) fail(`打包产物里应当只有一处 executeScript（故事读页面），实际有 ${calls} 处。`);
  const sidepanelJs = walk(outdir).filter((f) => f.endsWith('.js')).map((f) => readFileSync(f, 'utf8')).find((t) => t.includes('.executeScript('));
  if (!sidepanelJs || !/executeScript\(\{\s*target:\s*\{\s*tabId:\s*\w+\s*\},\s*func:\s*readStoryPage\d*,/.test(sidepanelJs)) fail('executeScript 只能放进故事的读取函数 readStoryPage。');
}

// 小宇宙（2026-11-13 新增，DECISIONS §72）：注入小宇宙的脚本自己不发任何网络请求（音频由后台只从小宇宙 CDN 读），
// 不得用 HTML 字符串写页面、不得读写 Cookie / 页面的本地存储、不得点击或模拟点击小宇宙的按钮（不会替你订阅、收藏、点赞）、
// 不得触发下载、不得直接写扩展存储、不得动态执行代码、不得开麦克风或录屏
const xyzScript = readFileSync(join(outdir, 'content-xyz.js'), 'utf8');
for (const bad of [
  /\bfetch\(/,
  /XMLHttpRequest/,
  /\bWebSocket\b/,
  /sendBeacon/,
  /\bEventSource\b/,
  /innerHTML|outerHTML|insertAdjacentHTML/,
  /document\.cookie/,
  /localStorage|sessionStorage|indexedDB/,
  /\.click\(\)/,
  /dispatchEvent\(/,
  /chrome\.storage\.local\.(set|remove|clear)\(/,
  /\beval\(|new Function\(/,
  /window\.open\(/,
  /\.download\s*=/,
  /getUserMedia|getDisplayMedia/,
  /captureStream/,
]) {
  if (bad.test(xyzScript)) fail(`小宇宙脚本里出现了不允许的操作（${bad}）：它只能读这一集的信息、看播放状态、叠加字幕层。`);
}
// 小宇宙的网络出口只有两个：音频 CDN（media.xyzcdn.net，DECISIONS §72）和网站的公开节目页（www.xiaoyuzhoufm.com，2026-11-30 用户批准，
// DECISIONS §94：侧边栏读"关注的节目"的最新单集）。图片 CDN 只作图片加载；小宇宙的接口（api.xiaoyuzhoufm.com，要登录）和别的子域名都不许出现
if (origins.some((o) => /image\.xyzcdn\.net/i.test(o) || (/xiaoyuzhoufm\.com/i.test(o) && o !== 'https://www.xiaoyuzhoufm.com'))) {
  fail('小宇宙只有 media.xyzcdn.net（音频）和 www.xiaoyuzhoufm.com（公开节目页）可以出现在网络出口里：图片 CDN 只作图片加载，小宇宙的接口不接。');
}
// 读节目页的请求只由扩展页面（侧边栏）发：后台不带这段逻辑（注入小宇宙的脚本里没有 fetch，上面已经查过）
if (/\/podcast\/\$\{/.test(readFileSync(join(outdir, 'background.js'), 'utf8'))) fail('后台不应带读小宇宙节目页的逻辑：它只在侧边栏「小宇宙」页开着时由侧边栏读。');

// 中文配音（2026-11-13 新增，DECISIONS §74）：注入 YouTube 的配音脚本只播放你为这个视频选的本地音频（由后台从扩展的 IndexedDB 交来）、
// 改 <video> 的音量（原声降你选的 20%–40%）；2026-11-18 起（DECISIONS §85）还在你点侧边栏的视频控制键时对 <video> 调 pause() / play()、改 currentTime
// （不点页面上的按钮、不模拟按键），加快英文、整体变速开着时改 <video> 的 playbackRate（DECISIONS §87，关闭时恢复）。不得发任何网络请求、不得往页面插入元素或写 HTML（<audio> 不放进页面）、不得碰 Cookie / 页面存储、
// 不得点击或模拟事件、不得录音录屏或采集视频的声音、不得触发下载、不得直接写扩展存储、不得动态执行代码
const dubScript = readFileSync(join(outdir, 'content-dub.js'), 'utf8');
for (const bad of [
  /\bfetch\(/,
  /XMLHttpRequest/,
  /\bWebSocket\b/,
  /sendBeacon/,
  /\bEventSource\b/,
  /innerHTML|outerHTML|insertAdjacent/,
  /appendChild\(/,
  /\.append\(/,
  /\.prepend\(/,
  /insertBefore\(/,
  /replaceChildren\(/,
  /replaceWith\(/,
  /attachShadow\(/,
  /createElement\(/,
  /document\.cookie/,
  /localStorage|sessionStorage|indexedDB/,
  /\.click\(\)/,
  /dispatchEvent\(/,
  /getUserMedia|getDisplayMedia|captureStream/,
  /chrome\.storage\.local\.(set|remove|clear)\(/,
  /\beval\(|new Function\(/,
  /window\.open\(/,
  /\.download\s*=/,
]) {
  if (bad.test(dubScript)) fail(`配音脚本里出现了不允许的操作（${bad}）：它只能播放你选的配音、跟随视频、调原声音量。`);
}

// 配音字幕（2026-11-18 新增，DECISIONS §86）：单独一个脚本，只在 YouTube 播放器里叠一层只读字幕（Shadow DOM，只用文字写入），
// 文字是你自己给的、存在本机的配音字幕，位置由配音脚本在同一个隔离环境里交来。不得发任何网络请求、不得用 HTML 字符串写页面、
// 不得碰 Cookie / 页面存储、不得点击或模拟事件、不得录音录屏或采集声音、不得碰播放器（不暂停、不跳转、不改音量）、
// 不得发扩展消息（它只读扩展存储）、不得触发下载、不得直接写扩展存储、不得动态执行代码
const dubSubsScript = readFileSync(join(outdir, 'content-dub-subs.js'), 'utf8');
for (const bad of [
  /\bfetch\(/,
  /XMLHttpRequest/,
  /\bWebSocket\b/,
  /sendBeacon/,
  /\bEventSource\b/,
  /innerHTML|outerHTML|insertAdjacent/,
  /document\.cookie/,
  /localStorage|sessionStorage|indexedDB/,
  /\.click\(\)/,
  /dispatchEvent\(/,
  /getUserMedia|getDisplayMedia|captureStream/,
  /\.play\(\)|\.pause\(\)|\.currentTime\s*=|\.volume\s*=|\.playbackRate\s*=/,
  /sendMessage\(|runtime\.connect\(/,
  /chrome\.storage\.local\.(set|remove|clear)\(/,
  /\beval\(|new Function\(/,
  /window\.open\(/,
  /\.download\s*=/,
]) {
  if (bad.test(dubSubsScript)) fail(`配音字幕脚本里出现了不允许的操作（${bad}）：它只能读本机存着的配音字幕、在播放器里叠一层只读字幕。`);
}

// 换声（2026-12-07 新增，DECISIONS §103，只在 Chrome 版）：注入 YouTube 和片段录制支持的视频站。你开启后把这个 <video> 的声音接进音频图、
// 和画面一起延后几秒（画面靠一张叠在视频后面的画布），把声音一块块经扩展内部连接交给后台（后台只发往 127.0.0.1 的伴随服务）。
// 不得发任何网络请求；往页面里只放那一张画布（只有一处 createElement、一处 insertAdjacentElement），不得用别的办法插元素或写 HTML；
// 不得碰播放器（不暂停、不播放、不跳转、不改音量 / 静音 / 倍速）、不得点击或模拟事件、不得碰 Cookie / 页面存储、
// 不得录屏或开麦克风、不得触发下载、不得直接写扩展存储、不得动态执行代码
if (!firefox) {
  const voiceSwap = readFileSync(join(outdir, 'content-voice-swap.js'), 'utf8');
  if ((voiceSwap.match(/createElement\(/g) ?? []).length !== 1 || !/createElement\(["']canvas["']\)/.test(voiceSwap)) fail('换声脚本只能创建一个元素：延后画面的那张画布。');
  if ((voiceSwap.match(/insertAdjacentElement\(/g) ?? []).length !== 1) fail('换声脚本只能有一处往页面里放元素（那张画布）。');
  if ((voiceSwap.match(/createMediaElementSource\(/g) ?? []).length !== 1) fail('换声脚本只能有一处把视频的声音接进音频图。');
  for (const bad of [
    /\bfetch\(/,
    /XMLHttpRequest/,
    /\bWebSocket\b/,
    /sendBeacon/,
    /\bEventSource\b/,
    /RTCPeerConnection/,
    /innerHTML|outerHTML|insertAdjacentHTML|insertAdjacentText/,
    /appendChild\(/,
    /\.append\(/,
    /\.prepend\(/,
    /insertBefore\(/,
    /replaceChildren\(/,
    /replaceWith\(/,
    /attachShadow\(/,
    /document\.cookie/,
    /localStorage|sessionStorage|indexedDB/,
    /\.click\(\)/,
    /dispatchEvent\(/,
    /getUserMedia|getDisplayMedia|MediaRecorder/,
    /\.play\(\)|\.pause\(\)|\.currentTime\s*=|\.volume\s*=|\.muted\s*=|\.playbackRate\s*=/,
    /chrome\.storage\.local\.(set|remove|clear)\(/,
    /\beval\(|new Function\(/,
    /window\.open\(/,
    /\.download\s*=/,
    // 伴随服务的地址只有后台知道：页面脚本的字符串里不出现任何网址（注释不算）
    /["'`][^"'`\n]*(?:https?:\/\/|127\.0\.0\.1|localhost)/,
  ]) {
    if (bad.test(voiceSwap)) fail(`换声脚本里出现了不允许的操作（${bad}）：它只能接入这个视频的声音、延后画面和声音、把声音交给扩展后台。`);
  }
  // 伴随服务只能是本机回环地址：声音不出这台电脑
  const companion = new URL(ENDPOINTS.voiceCompanion);
  if (companion.hostname !== '127.0.0.1') fail(`换声的伴随服务地址必须是 127.0.0.1（现在是 ${companion.hostname}）：声音不得发往别的机器。`);
  if (!e2e && origins.filter((o) => o.startsWith('http://')).join() !== companion.origin) fail('网络出口里唯一允许的非 https 地址是换声的本机伴随服务（127.0.0.1）。');
} else if (!e2e && origins.some((o) => o.startsWith('http://'))) {
  // 测试版的出口全是本机 mock（http://127.0.0.1:47321），不在此列；正式版里有没有本机测试地址由下面的产物检查把关
  fail('Firefox 版的网络出口里不应有非 https 地址（换声的本机伴随服务只在 Chrome 版）。');
}

// 「问 muse」（2026-11-11 新增，DECISIONS §60）：只生成一段文字，由你自己粘贴到 Muse。muse.ai 只由侧边栏在新标签页里打开：
// 不进网络出口（host_permissions / connect-src），注入网页的脚本里也不出现它的地址（它们不能替你打开或联系它）
if (origins.some((o) => /muse\.ai/i.test(o))) fail('muse.ai 不应出现在网络出口里：「问 muse」只生成文字，扩展不向 Muse 发请求。');
// 例外只有「Muse」页自己的两个页面脚本（content-muse.js，2026-12-21 起，DECISIONS §115；content-muse-pin.js，2026-12-28 起，§148）：它们要认出自己所在的站和聊天页的网址；
// 都不能发请求；只读的那个不能跳转、不能点击，固定列表的那个只许各一处，由上面两段分别检查
for (const file of readdirSync(outdir).filter((f) => /^content-.*\.js$/.test(f) && f !== 'content-muse.js' && f !== 'content-muse-pin.js')) {
  if (/muse\.ai/i.test(readFileSync(join(outdir, file), 'utf8'))) fail(`注入网页的脚本 ${file} 里出现了 muse.ai：只有侧边栏能在新标签页里打开它。`);
}

for (const file of walk(outdir)) {
  if (!/\.(js|json|html|css|map|txt)$/.test(file)) continue;
  const text = readFileSync(file, 'utf8');
  for (const { re, what } of forbidden) {
    if (re.test(text)) fail(`产物 ${relative(root, file)} 中出现了疑似${what}（${re}）。`);
  }
}

// Firefox 版的 manifest：不得带 Chrome 专有的项（Firefox 会报警告或直接拒绝），要带固定的 gecko.id（授权回跳地址靠它）
if (firefox) {
  const m = /** @type {any} */ (manifest);
  const chromeOnly = ['key', 'minimum_chrome_version', 'side_panel', 'options_page'].filter((k) => k in m);
  if (chromeOnly.length || m.permissions.includes('sidePanel') || m.background?.service_worker) fail(`Firefox 版 manifest 里混进了 Chrome 专有的项：${[...chromeOnly, 'sidePanel', 'service_worker'].join('、')}`);
  if (m.browser_specific_settings?.gecko?.id !== geckoId) fail('Firefox 版 manifest 没有固定的 gecko.id：授权回跳地址会每次都变');
  // Mozilla 签名必填；不能写 "none"——TubeMuse 确实会把数据发给你选的服务（DECISIONS §71）
  const dc = m.browser_specific_settings?.gecko?.data_collection_permissions;
  if (!Array.isArray(dc?.required) || !dc.required.length || dc.required.includes('none')) fail('Firefox 版 manifest 缺少如实的 data_collection_permissions：Mozilla 签名会被拒');
}

console.log(`✔ 已构建 ${relative(root, outdir)}/（版本 ${version}）`);
console.log(`  网络出口：${origins.join(', ')}`);
if (firefox) {
  console.log(`  Firefox 扩展 ID：${geckoId}`);
  console.log(`  授权回跳地址：${firefoxRedirect}（加到 Google Cloud"Web 应用"客户端的"已获授权的重定向 URI"）`);
}
if (firefox && !e2e) {
  // 打成 .xpi（就是 zip，manifest.json 在最上层）：about:debugging →「临时载入附加组件」可以直接选它
  const xpi = join(root, 'release', `tubemuse-${version}-firefox.xpi`);
  mkdirSync(dirname(xpi), { recursive: true });
  const { files, bytes } = zipDirectory(outdir, xpi);
  console.log(`  安装包：${relative(root, xpi)}（${files} 个文件，${(bytes / 1024).toFixed(0)} KB）`);
  console.log(
    oauthClientId
      ? `  OAuth Client ID：${oauthClientId}`
      : '  这个安装包没有带 OAuth Client ID：装好后在设置页「2. YouTube 账号」填，或写进 local/config.json 后重新构建。',
  );
}
if (!e2e && !firefox) {
  console.log(`  扩展 ID：${extensionId}`);
  console.log(`  授权回跳地址：https://${extensionId}.chromiumapp.org/（填到 Google Cloud"Web 应用"客户端的"已获授权的重定向 URI"）`);
  console.log(
    oauthClientId
      ? `  OAuth Client ID：${oauthClientId}`
      : '  ⚠ 还没有配置 OAuth Client ID：YouTube 授权暂不可用。按 README「Google Cloud 配置」创建"Web 应用"类型的客户端后写进 local/config.json，再运行 npm run build。',
  );
}
