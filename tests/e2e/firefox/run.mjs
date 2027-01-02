// @ts-check
// Firefox 版的端到端测试（DECISIONS §69）：在真的 Firefox 里以"临时附加组件"装上 dist-firefox-e2e/，
// 用本机 mock 服务把两个浏览器差别所在的地方都真的跑一遍——后台事件页、侧边栏页面、Firefox 的授权回跳、
// 设置页填 Client ID、网站权限、captureStream / MediaRecorder（Firefox 只能录 WebM）、下载、剪贴板、
// 页面环境（MAIN）助手与内容脚本的通话、内容脚本的同源 fetch、语音识别的说法。Chrome 版的完整流程仍由 tests/e2e/run-e2e.mjs 覆盖。
//
//   npm run e2e:firefox        （先构建 dist-firefox-e2e/）
// 要一个 Firefox（149 或更新）：环境变量 FIREFOX_BIN 指定，或按常见安装位置去找（见 findFirefox）。
// 网络：Firefox 的代理指向一个不存在的端口，除本机 mock 以外的请求一律出不去（测试中不发出真实网络请求）。
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { FIREFOX_E2E_ADDON_ID, firefoxRedirectUrl } from '../../../scripts/firefox.mjs';
import { E2E_CLIENT_SECRET, PORT, dubTranscribes, startMockServer } from '../mock-server.mjs';
import { driveFiles, putDriveFile } from '../drive-mock.mjs';
import { STUDY_CHUNKS, STUDY_SENTENCES, STUDY_TEXT, STUDY_VIDEO, studyPackRev, studyPackSample } from '../study-pages.mjs';
import { SUNO_SONGS } from '../suno-pages.mjs';
import { QQ_MUSIC_SONGS, qqMusicSongPath } from '../qqmusic-pages.mjs';
import { X_ADS_HIDE, X_ADS_KEEP, X_ADS_PATH } from '../x-ads-page.mjs';
import { X_BROADCAST, mountXPlayer } from '../x-pages.mjs';
import { X_POST_A, X_POST_PATHS } from '../x-post-pages.mjs';
import { X_TF, X_TF_PATH, X_TG, X_TG_PATH, X_TR, X_TR_PATH, xTipFrame, xTipFrameOk, xTipSpot } from '../x-translate-page.mjs';
import { X_TL, X_TL_ALT, X_TL_ALT_PATH, X_TL_BARE, X_TL_BARE_PATH, X_TL_CONV, X_TL_CONV_PATH, X_TL_PATH } from '../x-timeline-pages.mjs';
import { MGTV_ALBUM, MGTV_EP1 } from '../mgtv-pages.mjs';
import { DEDAO_LIVE } from '../dedao-pages.mjs';
import { MUSE_APP_PATH, MUSE_MAIN_LAST, MUSE_THREADS, MUSE_VISIBLE, museThreadPath } from '../muse-pages.mjs';
import { findFirefox } from './find-firefox.mjs';
import { Browser, Marionette, launchFirefox } from './marionette.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const extDir = join(root, 'dist-firefox-e2e');
const shots = join(root, 'test-results', 'e2e-firefox');
const MOCK = `http://127.0.0.1:${PORT}`;
const UUID = '7e57f1fe-0000-4000-8000-00000000e2e0';
const EXT = `moz-extension://${UUID}`;
const FAKE_KEY = 'e2e-anthropic-test-key-not-real';
const CLIENT_ID = 'e2e-firefox-client.apps.googleusercontent.com';
const MARIONETTE_PORT = 28_291;

let failures = 0;
/** @param {boolean} cond @param {string} msg */
function check(cond, msg) {
  console.log(`${cond ? '  ✔' : '  ✘'} ${msg}`);
  if (!cond) failures++;
}

/** 设成 1 时不管检查过没过都把现场存下来（拿来和失败时的对照）；平时只在检查失败时存 */
const KEEP_SCENES = process.env.TUBEMUSE_E2E_KEEP_SCENES === '1';
/**
 * 把一项检查的现场存进 test-results/e2e-firefox/：一个 <名字>.json（当时各处的状态），外加要一起留下的文件（例如录下的片段）。
 * CI 上这个作业失败时整个 test-results/ 会作为 artifact 上传（留 7 天），所以偶尔才失败、本机又重现不了的检查也能事后看。
 * 存不下来不算测试失败（只说明一声）。返回存下的文件名。
 * @param {string} name @param {unknown} info @param {Record<string, string>} [files] 存成的文件名 → 原文件的路径
 */
function saveScene(name, info, files = {}) {
  /** @type {string[]} */
  const saved = [];
  try {
    mkdirSync(shots, { recursive: true });
    for (const [as, from] of Object.entries(files)) {
      copyFileSync(from, join(shots, as));
      saved.push(as);
    }
    writeFileSync(join(shots, `${name}.json`), `${JSON.stringify(info, null, 2)}\n`);
    saved.push(`${name}.json`);
  } catch (e) {
    console.log(`  （现场没存全：${e instanceof Error ? e.message : String(e)}）`);
  }
  return saved;
}

const binary = findFirefox(root);
if (!binary) {
  console.error('✘ 没找到 Firefox。装一个 Firefox（149 或更新），或用环境变量 FIREFOX_BIN 指向它的可执行文件。');
  process.exit(2);
}
if (!existsSync(join(extDir, 'manifest.json'))) {
  console.error('✘ 没有 dist-firefox-e2e/：先运行 npm run build:firefox-e2e');
  process.exit(2);
}
const version = spawnSync(binary, ['--version'], { encoding: 'utf8' }).stdout.trim();
console.log(`Firefox：${version}（${binary}）`);

rmSync(shots, { recursive: true, force: true });
mkdirSync(shots, { recursive: true });
const work = mkdtempSync(join(tmpdir(), 'tubemuse-ff-'));
const downloads = join(work, 'downloads');
mkdirSync(downloads, { recursive: true });

const { server, requests } = /** @type {{ server: import('node:http').Server; requests: any[] }} */ (await startMockServer());
const { proc, log } = launchFirefox({
  binary,
  profileDir: join(work, 'profile'),
  port: MARIONETTE_PORT,
  prefs: {
    // 扩展页面的地址固定下来（moz-extension://<UUID>/），测试才能直接打开侧边栏页面
    'extensions.webextensions.uuids': JSON.stringify({ [FIREFOX_E2E_ADDON_ID]: UUID }),
    // 网络护栏：除本机（Firefox 从不经代理访问 127.0.0.1）外全部走一个不存在的代理，出不去
    'network.proxy.type': 1,
    'network.proxy.http': '127.0.0.1',
    'network.proxy.http_port': 9,
    'network.proxy.ssl': '127.0.0.1',
    'network.proxy.ssl_port': 9,
    'network.proxy.share_proxy_settings': true,
    'network.proxy.allow_hijacking_localhost': false,
    // Firefox 自己的后台联网：关掉
    'app.update.disabledForTesting': true,
    'app.normandy.enabled': false,
    'browser.shell.checkDefaultBrowser': false,
    'browser.startup.homepage_override.mstone': 'ignore',
    'browser.startup.page': 0,
    'browser.aboutwelcome.enabled': false,
    'datareporting.policy.dataSubmissionEnabled': false,
    'datareporting.healthreport.uploadEnabled': false,
    'toolkit.telemetry.enabled': false,
    'browser.safebrowsing.malware.enabled': false,
    'browser.safebrowsing.phishing.enabled': false,
    'browser.safebrowsing.downloads.enabled': false,
    'network.captive-portal-service.enabled': false,
    'network.connectivity-service.enabled': false,
    'extensions.update.enabled': false,
    'extensions.getAddons.cache.enabled': false,
    'extensions.blocklist.enabled': false,
    // 下载直接存进测试目录，不弹窗
    'browser.download.folderList': 2,
    'browser.download.dir': downloads,
    'browser.download.useDownloadDir': true,
    'browser.download.always_ask_before_handling_new_types': false,
    'browser.download.start_downloads_in_tmp_dir': false,
    'browser.download.alwaysOpenPanel': false,
    // 剪贴板：测试里没有真人点击，跳过"刚被点过才能写 / 读"的检查（真实使用时 Capture 本来就是你点的）
    'dom.events.testing.asyncClipboard': true,
    // 视频自动播放（mock 播放页由测试来点播放）
    'media.autoplay.default': 0,
    'media.autoplay.blocking_policy': 0,
    // 页面与扩展的报错打到标准输出，测试结束时检查
    'devtools.console.stdout.content': true,
    'devtools.console.stdout.chrome': true,
  },
});

const m = /** @type {Marionette} */ (await Marionette.connect(MARIONETTE_PORT));
const b = new Browser(m);
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
/** 下载目录里完整写好的文件（不含 .part） */
const downloaded = () => readdirSync(downloads).filter((f) => !f.endsWith('.part') && statSync(join(downloads, f)).size > 0);
/** 等下载目录里多出一个文件 @param {string[]} before @param {RegExp} re */
async function waitDownload(before, re, timeout = 20_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const f = downloaded().find((x) => !before.includes(x) && re.test(x));
    if (f) {
      // 等它写完（大小不再变）
      let size = -1;
      for (;;) {
        const s = statSync(join(downloads, f)).size;
        if (s === size) return f;
        size = s;
        await sleep(300);
      }
    }
    if (Date.now() > end) throw new Error(`等不到下载：${re}（下载目录：${downloaded().join(', ') || '空'}）`);
    await sleep(250);
  }
}

let handles = { options: '', panel: '' };
/** 在侧边栏页面里点按钮：用页面自己的 click()，不把侧边栏切到前台（否则"当前标签页"就成了它自己） @param {string} css */
const tap = (css) => b.exec(`const el = document.querySelector(arguments[0]); if (!el) throw new Error('找不到 ' + arguments[0]); el.click(); return true;`, [css]);
/** 按文字找按钮再点 @param {string} text */
const tapText = (text, scope = 'button') =>
  b.exec(`const el = [...document.querySelectorAll(arguments[1])].find((e) => e.textContent.trim() === arguments[0] || e.textContent.includes(arguments[0])); if (!el) throw new Error('找不到按钮 ' + arguments[0]); el.click(); return true;`, [text, scope]);
const text = (/** @type {string} */ css) => b.exec(`return document.querySelector(arguments[0])?.textContent ?? null;`, [css]);
/** Preact 的受控输入框：改 value 后发 input 事件 @param {string} css @param {string} value */
const fill = (css, value) =>
  b.exec(
    `const el = document.querySelector(arguments[0]); if (!el) throw new Error('找不到 ' + arguments[0]);
     const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
     Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, arguments[1]);
     el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true;`,
    [css, value],
  );
/**
 * 对 mock 站点拦住 / 放开没点过的页面的声音（Firefox 的"自动播放"网站权限，设成"阻止音频和视频"）：
 * 拦着时，没被真的点过的页面里 AudioContext 一直起不来（实测等 3 秒仍是 suspended），点过之后 30 毫秒内起来。
 * 权限同步到页面所在的进程要一小会儿。
 * @param {boolean} blocked
 */
const setMockAutoplayBlocked = async (blocked) => {
  await b.chrome(
    `const p = Services.scriptSecurityManager.createContentPrincipal(Services.io.newURI(arguments[0]), {});
     if (arguments[1]) Services.perms.addFromPrincipal(p, 'autoplay-media', Ci.nsIAutoplay.BLOCKED_ALL);
     else Services.perms.removeFromPrincipal(p, 'autoplay-media');
     return true;`,
    [MOCK, blocked],
  );
  await new Promise((r) => setTimeout(r, 300));
};
/** 从侧边栏打开一个前台标签页，返回它的句柄（侧边栏跟踪的就是这个"当前标签页"） @param {string} url */
async function openActiveTab(url) {
  await b.switchTo(handles.panel);
  const before = await b.handles();
  await b.run(`await browser.tabs.create({ url: args[0], active: true });`, [url]);
  const end = Date.now() + 10_000;
  for (;;) {
    const h = (await b.handles()).find((x) => !before.includes(x));
    if (h) return h;
    if (Date.now() > end) throw new Error(`新标签页没出现：${url}`);
    await sleep(200);
  }
}
/** 关掉一个标签页（不切换前台） @param {string} handle */
async function closeTab(handle) {
  await b.switchTo(handle);
  await m.send('WebDriver:CloseWindow');
  await b.switchTo(handles.panel);
}

try {
  await b.start();
  console.log('\n[安装：about:debugging 的"临时载入附加组件"同一条路]');
  const id = await b.installTemporary(extDir);
  check(id === FIREFOX_E2E_ADDON_ID, `以临时附加组件装上：${id}`);

  // 首次安装时后台打开设置页（options_ui 在新标签页）
  const end = Date.now() + 15_000;
  while (!handles.options && Date.now() < end) {
    for (const h of await b.handles()) {
      await b.switchTo(h);
      if ((await b.url()).startsWith(`${EXT}/options.html`)) handles.options = h;
    }
    if (!handles.options) await sleep(300);
  }
  check(!!handles.options, '首次安装自动在新标签页打开设置页：后台事件页启动了');
  if (!handles.options) throw new Error('设置页没有打开：后台脚本可能没能运行');
  await b.switchTo(handles.options);
  await b.waitFor(`document.querySelector('#llm')`, { what: '设置页渲染' });

  console.log('\n[manifest 与后台]');
  const manifest = await b.run(`return browser.runtime.getManifest();`);
  check(
    manifest.browser_specific_settings?.gecko?.id === FIREFOX_E2E_ADDON_ID && !manifest.key && !manifest.side_panel && !manifest.minimum_chrome_version,
    'Firefox 版 manifest：固定的 gecko.id，没有 Chrome 专有的 key / side_panel / minimum_chrome_version',
  );
  check(
    String(manifest.sidebar_action?.default_panel).endsWith('/sidepanel.html') &&
      manifest.background?.scripts?.length === 1 &&
      String(manifest.background.scripts[0]).endsWith('/background.js') &&
      manifest.background?.type === 'module' &&
      !manifest.background?.service_worker,
    '侧边栏是 sidebar_action；后台是事件页（ES 模块），不是 service worker',
  );
  check(JSON.stringify([...manifest.permissions].sort()) === JSON.stringify(['activeTab', 'alarms', 'contextMenus', 'identity', 'scripting', 'storage', 'unlimitedStorage']), `权限：${manifest.permissions.join(', ')}（不需要 sidePanel，也没有 downloads / clipboardWrite / tabs；scripting、activeTab、contextMenus 只给「故事」，DECISIONS §88）`);
  const alarms = await b.waitFor(`return browser.alarms.getAll().then((a) => a.length >= 2 ? a.map((x) => x.name).sort() : false)`, { what: '后台建好闹钟' }).catch(() => []);
  check(JSON.stringify(alarms) === JSON.stringify(['tubemuse-daily', 'tubemuse-tick']), `后台建好了例行闹钟与每日总结闹钟（Firefox 不认 persistAcrossSessions，带上会建不起来）：${alarms}`);
  const origins = [...new Set([...manifest.host_permissions, ...manifest.content_scripts.flatMap((/** @type {any} */ c) => c.matches)])];
  const granted = await b.run(`return Promise.all(args[0].map((o) => browser.permissions.contains({ origins: [o] })));`, [origins]);
  check(granted.every(Boolean), `manifest 里要的 ${origins.length} 个网站都已获准（Firefox 127 起安装时默认给）`);
  check((await b.exec(`return document.querySelectorAll('[data-testid=host-access]').length`)) === 0, '网站权限齐全时设置页不显示"缺权限"横幅');

  console.log('\n[网站权限被收回 → 横幅写明缺哪些、会影响什么；授权回来后横幅消失]');
  // Firefox 的匹配规则不认端口：测试版里本机 mock 写成 http://127.0.0.1/*（见 scripts/build.mjs 的 match）
  const MOCK_PATTERN = 'http://127.0.0.1/*';
  await b.run(`await browser.permissions.remove({ origins: [args[0]] });`, [MOCK_PATTERN]).catch(() => undefined);
  const removed = await b.run(`return browser.permissions.contains({ origins: [args[0]] });`, [MOCK_PATTERN]);
  if (!removed) {
    await b.waitFor(`document.querySelector('[data-testid=host-access]')`, { what: '缺权限横幅' });
    const banner = (await text('[data-testid=host-access]')) ?? '';
    check(banner.includes('127.0.0.1') && banner.includes('授权访问这些网站'), `横幅：${banner.slice(0, 80)}…`);
    // 弹窗要真人确认，测试里由浏览器自身把权限加回去
    await b.chrome(
      `const { ExtensionPermissions } = ChromeUtils.importESModule('resource://gre/modules/ExtensionPermissions.sys.mjs');
       const policy = WebExtensionPolicy.getByID(arguments[0]);
       return ExtensionPermissions.add(arguments[0], { permissions: [], origins: [arguments[1]] }, policy.extension).then(() => true);`,
      [FIREFOX_E2E_ADDON_ID, MOCK_PATTERN],
    );
    await b.waitFor(`!document.querySelector('[data-testid=host-access]')`, { what: '权限回来后横幅消失' });
    check(true, '权限加回来后横幅自动消失');
  } else {
    check(false, '没能在测试里收回网站权限（permissions.remove 没生效）');
  }

  console.log('\n[设置：填 Key、Client ID、Client Secret → 连接 YouTube（Firefox 的授权回跳）]');
  await b.type('[data-testid=anthropic-key]', FAKE_KEY);
  await b.exec(`[...document.querySelectorAll('#llm .btn')].find((e) => e.textContent.trim() === '保存').click(); return true;`);
  await b.waitFor(`document.querySelector('[data-testid=anthropic-key]').placeholder === '已保存（出于安全不回显）'`, { what: 'Key 已保存' });
  check(true, '保存 Anthropic Key 后输入框不回显');
  const redirect = await text('[data-testid=redirect-url]');
  const expectedRedirect = firefoxRedirectUrl(FIREFOX_E2E_ADDON_ID);
  check(redirect === expectedRedirect, `设置页显示 Firefox 的授权回跳地址：${redirect}`);
  check(((await text('[data-testid=client-id]')) ?? '').includes('未配置'), '构建时没带 Client ID：设置页写明未配置');
  check((await b.exec(`return !!document.querySelector('[data-testid=google-client-id]')`)) === true, '有填写 Client ID 的输入框');
  await b.type('[data-testid=google-client-id]', 'not-a-client-id');
  check(((await text('#youtube')) ?? '').includes('应形如 xxxx.apps.googleusercontent.com'), '填错格式时当场说明');
  await b.type('[data-testid=google-client-id]', CLIENT_ID);
  await b.exec(`const f = document.querySelector('[data-testid=google-client-id]').closest('.field'); [...f.querySelectorAll('.btn')].find((e) => e.textContent.trim() === '保存').click(); return true;`);
  await b.waitFor(`document.querySelector('[data-testid=client-id]').textContent.includes(arguments[0])`, { args: [CLIENT_ID], what: 'Client ID 已保存' });
  check(true, '保存后显示这个 Client ID，状态不再是"未配置 OAuth 客户端"');
  await b.type('[data-testid=google-client-secret]', E2E_CLIENT_SECRET);
  await b.exec(`const f = document.querySelector('[data-testid=google-client-secret]').closest('.field'); [...f.querySelectorAll('.btn')].find((e) => e.textContent.trim() === '保存').click(); return true;`);
  await b.waitFor(`document.querySelector('[data-testid=google-client-secret]').placeholder === '已保存（出于安全不回显）'`, { what: 'Client Secret 已保存' });
  await tapText('连接 YouTube');
  await b.waitFor(`document.querySelector('[data-testid=auth-status]')?.textContent.includes('自动续期已开启')`, { timeout: 20_000, what: 'YouTube 已连接' });
  const authReq = requests.filter((r) => r.path === '/oauth/authorize');
  check(authReq.length === 1 && authReq[0].query.redirect_uri === expectedRedirect && authReq[0].query.client_id === CLIENT_ID, `YouTube 已连接：launchWebAuthFlow 带着 Firefox 的回跳地址和设置页填的 Client ID（${authReq[0]?.query.redirect_uri}）`);
  const exchange = requests.filter((r) => r.path === '/oauth/token' && new URLSearchParams(r.body).get('grant_type') === 'authorization_code');
  const ef = new URLSearchParams(exchange[0]?.body ?? '');
  check(exchange.length === 1 && ef.get('client_id') === CLIENT_ID && ef.get('client_secret') === E2E_CLIENT_SECRET && ef.get('redirect_uri') === expectedRedirect && !!ef.get('code_verifier'), '换令牌：Client ID、Client Secret、PKCE verifier 都在请求体里');
  const auth = await b.run(`return (await browser.storage.local.get('youtubeAuth')).youtubeAuth;`);
  check(!!auth?.refreshToken && auth.expiresAt > Date.now() + 30 * 60_000, '存下了访问令牌与刷新令牌');
  const exported = await b.run(`return Object.keys((await browser.storage.local.get('secrets')).secrets ?? {}).sort();`);
  check(JSON.stringify(exported) === JSON.stringify(['anthropicApiKey', 'googleClientId', 'googleClientSecret']), `Client ID 和 Key 一起只存本机：${exported.join(', ')}`);
  await b.screenshot(join(shots, '01-options.png'));

  console.log('\n[侧边栏页面：画像 → 找片 → 回显 → 结果 → 打 3 分和 10 分]');
  handles.panel = await b.newTab();
  await b.goto(`${EXT}/sidepanel.html`);
  await b.waitFor(`document.querySelector('[role=tab]')`, { what: '侧边栏渲染' });
  check((await b.exec(`return document.querySelectorAll('[data-testid=host-access]').length`)) === 0, '侧边栏：权限齐全，不显示"缺权限"横幅');
  await tapText('画像', '[role=tab]');
  await tapText('同步订阅与喜欢的视频');
  await b.waitFor(`document.body.textContent.includes('同步完成')`, { timeout: 20_000, what: '同步完成' });
  await b.exec(`[...document.querySelectorAll('button')].find((e) => /生成兴趣簇/.test(e.textContent)).click(); return true;`);
  await b.waitFor(`document.querySelectorAll('.cluster').length === 2`, { timeout: 20_000, what: '兴趣簇' });
  check(true, '同步订阅与喜欢的视频、生成 2 个兴趣簇（YouTube API、LLM 都由侧边栏发出）');
  await tapText('找片', '[role=tab]');
  const voice = (await text('[data-testid=voice-mode]')) ?? '';
  const voiceNote = (await b.exec(`return document.querySelector('.voice')?.textContent ?? ''`)) ?? '';
  check(!voiceNote.includes('Google'), `语音输入不再声称"音频发往 Google"（Firefox 没有云端识别）：${voice} ${voiceNote.slice(0, 60)}`);
  await fill('textarea.query', '帮我找两天内最新的 AI 技术科普视频');
  await tapText('找片', 'button.btn');
  await b.waitFor(`document.querySelectorAll('.card').length > 0`, { timeout: 30_000, what: '结果卡片' });
  const echoKinds = await b.exec(`return [...document.querySelectorAll('.echo-row')].map((e) => e.dataset.kind)`);
  check(['recency', 'topic'].every((k) => echoKinds.includes(k)), `回显包含约束：${echoKinds.join(', ')}`);
  const cards = await b.exec(`return document.querySelectorAll('.card').length`);
  check(cards >= 5, `拿到 ${cards} 条带理由的结果`);
  if (await b.exec(`return !!document.querySelector('.card[data-video-id=ai03]')`)) {
    await tap('.card[data-video-id=ai03] .rate-btn[data-rate="3"]');
    await b.waitFor(`document.querySelector('.card[data-video-id=ai03] .attrib')`, { what: '低分归因' });
    await tap('.card[data-video-id=ai03] button[data-attr=retrieval]');
    await b.waitFor(`document.querySelector('.card[data-video-id=ai03] [data-testid=adjustment]')`, { what: '3 分的调整' });
    const adj = (await text('.card[data-video-id=ai03] [data-testid=adjustment]')) ?? '';
    check(adj.includes('因为这次打分') && !/训练/.test(adj), `3 分 → 归因"找错/排错" → 展示具体调整：${adj.slice(0, 50)}…`);
  } else check(false, '结果里应包含 ai03（用于 3 分）');
  if (await b.exec(`return !!document.querySelector('.card[data-video-id=ai04]')`)) {
    await tap('.card[data-video-id=ai04] .rate-btn[data-rate="10"]');
    await b.waitFor(`document.querySelector('.card[data-video-id=ai04] [data-testid=adjustment]')`, { what: '10 分的调整' });
    check(((await text('.card[data-video-id=ai04] [data-testid=adjustment]')) ?? '').includes('更靠前'), '10 分 → 说明"之后会更靠前"');
  } else check(false, '结果里应包含 ai04（用于 10 分）');
  await b.screenshot(join(shots, '02-find.png'));

  console.log('\n[侧边栏缩放（DECISIONS §80）：Firefox 里整个侧边栏一样能放大 / 缩小，固定的导航栏照样吸附在头部下沿]');
  {
    const look = () =>
      b.exec(`const h = (s) => document.querySelector(s).getBoundingClientRect().height; const root = document.documentElement;
        return { label: document.querySelector('[data-testid=zoom-reset]').textContent.trim(), css: root.currentCSSZoom, style: root.style.zoom, brand: h('.brand'), tab: h('.tab'), overflowX: root.scrollWidth - innerWidth, pageH: root.scrollHeight };`);
    const waitZoom = (/** @type {number} */ pct) => b.waitFor(`document.querySelector('[data-testid=zoom]')?.dataset.zoom === '${pct}'`, { what: `缩放到 ${pct}%` });
    /** @param {'zoom-in' | 'zoom-out'} btn @param {number} pct */
    const stepTo = async (btn, pct) => {
      for (let i = 0; i < 12 && (await look()).label !== `${pct}%`; i++) await tap(`[data-testid=${btn}]`);
      await waitZoom(pct);
    };
    const storedZoom = () => b.run(`return (await browser.storage.local.get('settings')).settings?.ui?.zoom;`);
    const waitStored = async (/** @type {number} */ pct) => {
      for (const end = Date.now() + 5000; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if ((await storedZoom()) === pct) return true;
      return false;
    };
    const near = (/** @type {number} */ a, /** @type {number} */ b0, /** @type {number} */ want) => Math.abs(a / b0 - want) < 0.03;
    const base = await look();
    check(base.label === '100%' && base.css === 1 && base.style === '', '默认 100%，页面没有加任何缩放');
    await stepTo('zoom-in', 110);
    const up = await look();
    check(Math.abs(up.css - 1.1) < 0.001 && near(up.brand, base.brand, 1.1) && near(up.tab, base.tab, 1.1) && up.overflowX <= 0, `点 + 放大到 110%：头部（${base.brand} → ${up.brand.toFixed(1)}）和导航栏（${base.tab} → ${up.tab.toFixed(1)}）一起变大，没有横向滚动条`);
    check(await waitStored(110), '选的档位存进本机设置（ui.zoom = 110）');
    await stepTo('zoom-out', 75);
    const down = await look();
    check(Math.abs(down.css - 0.75) < 0.001 && near(down.brand, base.brand, 0.75) && down.pageH < base.pageH && down.overflowX <= 0, `点 − 缩小到 75%：整页从 ${base.pageH}px 缩到 ${down.pageH}px`);
    await b.screenshot(join(shots, '02b-zoom-75.png'));

    // 固定导航栏：头部高度是缩放之后量出来的，写回 CSS 时除以了缩放倍数——两个浏览器的 getBoundingClientRect 都含缩放
    await tap('[data-testid=pin-nav]');
    await b.waitFor(`document.querySelector('[data-testid=nav].pinned')`, { what: '导航栏固定' });
    for (const [btn, pct] of /** @type {['zoom-in' | 'zoom-out', number][]} */ ([['zoom-out', 75], ['zoom-in', 150]])) {
      await stepTo(btn, pct);
      await b.exec(`window.scrollTo(0, 600); return true;`);
      await b.waitFor(`document.querySelector('[data-testid=nav].stuck')`, { what: `${pct}% 时导航栏吸附` });
      await new Promise((r) => setTimeout(r, 200));
      const pos = await b.exec(`const head = document.querySelector('header.top').getBoundingClientRect(); const nav = document.querySelector('[data-testid=nav]').getBoundingClientRect();
        return { head: head.bottom, navTop: nav.top, onTop: !!document.elementFromPoint(innerWidth / 2 - 40, (nav.top + nav.bottom) / 2)?.closest('[data-testid=nav]') };`);
      check(Math.abs(pos.navTop - pos.head) < 1 && pos.onTop, `${pct}% 时往下滚：固定的导航栏吸附在头部下沿（头部下沿 ${pos.head.toFixed(1)}，导航栏上沿 ${pos.navTop.toFixed(1)}），盖在正文之上`);
      if (pct === 150) await b.screenshot(join(shots, '02c-zoom-150-pinned.png'));
      await b.exec(`window.scrollTo(0, 0); return true;`);
    }
    await tap('[data-testid=pin-nav]');
    await b.waitFor(`!document.querySelector('[data-testid=nav].pinned')`, { what: '取消固定' });

    // 快捷键：Ctrl+0 恢复（页面自己处理，并拦下浏览器自己的缩放）
    const prevented = await b.exec(`const e = new KeyboardEvent('keydown', { key: '0', ctrlKey: true, bubbles: true, cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented;`);
    await waitZoom(100);
    const end = await look();
    check(prevented === true && end.style === '' && end.css === 1 && end.brand === base.brand && (await waitStored(100)), 'Ctrl+0 恢复 100%：和没缩放时完全一样，并存下');
  }

  console.log('\n[片段录制：YouTube 播放页 → 开始 → 停止 → Firefox 存下 WebM（VP8 + Opus），有声音]');
  await tapText('片段', '[role=tab]');
  const watch = await openActiveTab(`${MOCK}/watch?v=clipFree0001`);
  await b.switchTo(watch);
  await b.waitFor(`(document.querySelector('video')?.readyState ?? 0) >= 2`, { timeout: 30_000, what: '视频可以播放' });
  await b.run(`await document.querySelector('video').play();`);
  await b.switchTo(handles.panel);
  await b.waitFor(`document.querySelector('[data-testid=clip-status]')?.textContent.includes('可以开始录制')`, { what: '可以开始录制' });
  // 页面从没被点过（视频是脚本放起来的）：Firefox 不让它处理声音，录制停下来说明怎么办，不录一段没声音的。
  // 这个测试用的 Firefox 把自动播放整个放开了（media.autoplay.default = 0，脚本才能直接把视频放起来）——那样没点过的页面
  // 其实也能处理声音，看不看得到这句说明只取决于第一次启动声音有没有超过 CLIPS.audioResumeMs（同一流程实测 23 毫秒到 1.6 秒都有，
  // 2026-11-16 在 CI 上就因为启动得快而没看到）。所以这一步对 mock 站点按 Firefox 出厂的方式拦住声音（你没改过设置时的真实情况）：
  // 没点过就一直起不来，真的点一下才起得来；录上之后撤掉，后面各节照旧。
  await setMockAutoplayBlocked(true);
  await tap('[data-testid=clip-start]');
  await b.waitFor(`document.querySelector('#clips, .app')?.textContent.includes('浏览器还没允许这个页面处理声音')`, { what: '没点过页面时的说明' });
  check(true, '页面没被点过时：说明"在视频画面上点一下再录"，不录没声音的片段');
  // 真的在视频上点一下（就像你点播放）
  await b.switchTo(watch);
  await b.click('video');
  await b.switchTo(handles.panel);
  let before = downloaded();
  await tap('[data-testid=clip-start]');
  await b.waitFor(`document.querySelector('[data-testid=clip-status]')?.textContent.includes('正在录制')`, { what: '正在录制' });
  check(true, '在视频上真的点一下之后：声音仍被拦着的设置下也能开始录制');
  await setMockAutoplayBlocked(false);
  const badge = await b.run(`const [t] = (await browser.tabs.query({})).filter((x) => String(x.url).includes('clipFree0001')); return browser.action.getBadgeText({ tabId: t.id });`);
  check(badge === 'REC', `录制中工具栏图标显示 REC（实际："${badge}"）`);
  await sleep(3500);
  await tap('[data-testid=clip-stop]');
  const clipFile = await waitDownload(before, /\.webm$/);
  check(/^mock watch_00m0\ds-00m0\ds\.webm$/.test(clipFile), `停止后由 Firefox 存进下载文件夹：${clipFile}`);
  // 在播放页里解析（侧边栏页面的 CSP 不许播放媒体）
  await b.switchTo(watch);
  const clipInfo = await b.run(
    `const bytes = Uint8Array.from(atob(args[0]), (c) => c.charCodeAt(0));
     const head = Array.from(bytes.slice(0, 4));
     const ac = new AudioContext();
     let rms = 0;
     try { const ch = (await ac.decodeAudioData(bytes.buffer.slice(0))).getChannelData(0); let s = 0; for (let i = 0; i < ch.length; i++) s += ch[i] * ch[i]; rms = Math.sqrt(s / ch.length); } catch (e) { rms = -1; }
     const v = document.createElement('video'); v.muted = true; v.src = URL.createObjectURL(new Blob([bytes], { type: 'video/webm' }));
     await new Promise((res, rej) => { v.onloadedmetadata = res; v.onerror = () => rej(new Error('片段无法播放')); });
     return { head, rms, width: v.videoWidth, height: v.videoHeight };`,
    [readFileSync(join(downloads, clipFile)).toString('base64')],
  );
  await b.switchTo(handles.panel);
  check(clipInfo.head.join(',') === '26,69,223,163', 'WebM 文件头（Firefox 的 MediaRecorder 不出 MP4，自动选了 WebM）');
  check(clipInfo.width === 1280 && clipInfo.height === 720, `有画面轨：${clipInfo.width}×${clipInfo.height}`);
  check(clipInfo.rms > 0.02, `录到了这个视频的声音（响度 ${clipInfo.rms.toFixed(3)}；标准 captureStream()，不是会让视频变哑的 mozCaptureStream）`);
  await b.waitFor(`document.querySelector('[data-testid=clip-log]')`, { what: '最近录过的片段' });
  const clipLog = await b.run(`return (await browser.storage.local.get('clipLog')).clipLog ?? [];`);
  check(clipLog.length === 1 && clipLog[0].fileName === clipFile && clipLog[0].format.includes('WebM'), `"最近录过的片段"记下文件名与格式（${clipLog[0]?.format}）`);
  const playing = await (async () => {
    await b.switchTo(watch);
    const r = await b.exec(`const v = document.querySelector('video'); return { muted: v.muted, volume: v.volume, paused: v.paused };`);
    await b.switchTo(handles.panel);
    return r;
  })();
  check(!playing.muted && playing.volume === 1, '录制没有把视频静音、没有改音量');

  // 2026-12-13 用户要求（DECISIONS §108）：开始录制之后能放弃这一段
  console.log('\n[片段录制：取消 → 录制中、暂停着都能取消；Firefox 不存任何文件，REC 清掉，面板回到开始录制之前]');
  // 从头放起：mock 视频只有 20 秒，别在录的时候放完（放完会自动结束、存下这一段）
  await b.switchTo(watch);
  await b.run(`const v = document.querySelector('video'); v.currentTime = 0; await v.play();`);
  await b.switchTo(handles.panel);
  const ffClipBadge = () => b.run(`const [t] = (await browser.tabs.query({})).filter((x) => String(x.url).includes('clipFree0001')); return browser.action.getBadgeText({ tabId: t.id });`);
  const ffStatusBefore = await text('[data-testid=clip-status]');
  const ffReadyBefore = await text('[data-testid=clip-ready]');
  for (const paused of [false, true]) {
    before = downloaded();
    await tap('[data-testid=clip-start]');
    await b.waitFor(`document.querySelector('[data-testid=clip-status]')?.textContent.includes('正在录制')`, { what: '正在录制' });
    await sleep(2000);
    if (paused) {
      await tapText('暂停', '[data-testid=clip-live] button');
      await b.waitFor(`document.querySelector('[data-testid=clip-status]')?.textContent.includes('已暂停')`, { what: '已暂停' });
    }
    const ffButtons = await b.exec(`return [...document.querySelectorAll('[data-testid=clip-live] .row button')].map((e) => e.textContent.trim());`);
    check(JSON.stringify(ffButtons) === JSON.stringify([paused ? '继续' : '暂停', '■ 停止并保存', 'Capture', '取消']), `${paused ? '暂停着' : '录制中'}：按钮行是 ${ffButtons.join(' | ')}`);
    await tap('[data-testid=clip-cancel]');
    await b.waitFor(`!document.querySelector('[data-testid=clip-live]') && !!document.querySelector('[data-testid=clip-start]')`, { what: '取消后回到开始录制之前' });
    // 停止后直接保存是开着的：给可能冒出来的下载留够时间
    await sleep(2000);
    check(downloaded().length === before.length, `${paused ? '暂停着' : '录制中'}点"取消"：Firefox 没有存下任何文件`);
    check(
      (await text('[data-testid=clip-status]')) === ffStatusBefore && (await text('[data-testid=clip-ready]')) === ffReadyBefore,
      `状态和开始之前一样（"${ffStatusBefore}"），之前录好的那一段原样还在`,
    );
    let ffBadge = await ffClipBadge();
    for (let i = 0; i < 30 && ffBadge !== ''; i++) {
      await sleep(100);
      ffBadge = await ffClipBadge();
    }
    check(ffBadge === '', `工具栏图标上的 REC 清掉了（实际："${ffBadge}"）`);
    const ffLog = await b.run(`return (await browser.storage.local.get('clipLog')).clipLog ?? [];`);
    check(ffLog.length === 1, '"最近录过的片段"没有多记一笔');
  }
  const afterCancelPlaying = await (async () => {
    await b.switchTo(watch);
    const r = await b.exec(`const v = document.querySelector('video'); return { muted: v.muted, volume: v.volume, paused: v.paused };`);
    await b.switchTo(handles.panel);
    return r;
  })();
  check(!afterCancelPlaying.paused && !afterCancelPlaying.muted && afterCancelPlaying.volume === 1, '取消没有动视频：照常播放，没有静音、没有改音量');

  console.log('\n[Capture：按视频真实尺寸存 PNG，同时放进剪贴板]');
  // mock 播放页的片源只有声音：现场录一段左红右蓝的 1920×1080 视频换上，页面上只显示 320×180
  await b.switchTo(watch);
  await b.run(
    `const c = document.createElement('canvas'); c.width = 1920; c.height = 1080; const g = c.getContext('2d'); let n = 0;
     const paint = () => { g.fillStyle = '#e00000'; g.fillRect(0, 0, 960, 1080); g.fillStyle = '#0000e0'; g.fillRect(960, 0, 960, 1080); g.fillStyle = '#e00000'; g.fillRect(960, 0, 2, 2 + (n++ % 8)); };
     paint();
     const rec = new MediaRecorder(c.captureStream(15), { mimeType: 'video/webm;codecs=vp8' }); const chunks = []; rec.ondataavailable = (e) => chunks.push(e.data);
     const stopped = new Promise((r) => (rec.onstop = r)); rec.start(); const timer = setInterval(paint, 50);
     await new Promise((r) => setTimeout(r, 1500)); clearInterval(timer); rec.stop(); await stopped;
     const v = document.querySelector('video'); v.style.cssText = 'width:320px;height:180px'; v.muted = true;
     const loaded = new Promise((r) => (v.onloadeddata = r)); v.src = URL.createObjectURL(new Blob(chunks, { type: 'video/webm' })); await loaded;
     await v.play(); await new Promise((r) => setTimeout(r, 400)); v.pause();`,
  );
  await b.switchTo(handles.panel);
  before = downloaded();
  await b.run(`await navigator.clipboard.writeText('截图之前的剪贴板');`);
  await tap('[data-testid=clip-capture]');
  const png = await waitDownload(before, /\.png$/);
  const pngBytes = readFileSync(join(downloads, png));
  check(pngBytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && pngBytes.readUInt32BE(16) === 1920 && pngBytes.readUInt32BE(20) === 1080, `PNG 按视频真实尺寸存进下载文件夹（页面上只显示 320×180）：${png}（${pngBytes.readUInt32BE(16)}×${pngBytes.readUInt32BE(20)}）`);
  await b.waitFor(`document.querySelector('[data-testid=clip-capture-saved]')?.textContent.includes(arguments[0]) && document.querySelector('[data-testid=clip-capture-saved]').textContent.includes('也已放进剪贴板')`, { args: [png], what: '侧边栏写明存好的截图、放进了剪贴板' });
  const saved = (await text('[data-testid=clip-capture-saved]')) ?? '';
  check(saved.includes('也已放进剪贴板') && (await b.exec(`return document.querySelectorAll('[data-testid=clip-capture-clipboard-error]').length`)) === 0, '侧边栏写明这张图也放进了剪贴板');
  const clip = await b.run(
    `const items = await navigator.clipboard.read();
     const types = items.flatMap((i) => i.types);
     const item = items.find((i) => i.types.includes('image/png'));
     if (!item) return { types };
     const bmp = await createImageBitmap(await item.getType('image/png'));
     return { types, width: bmp.width, height: bmp.height };`,
  );
  check(clip.types.includes('image/png') && clip.width === 1920 && clip.height === 1080, `剪贴板里是这张 PNG（${clip.types.join(', ')}；${clip.width}×${clip.height}）`);
  await closeTab(watch);

  // 2026-12-17 用户要求（DECISIONS §110）：没在录的时候，把当前视频快进 / 后退 1–10 分钟或自定义的间隔
  console.log('\n[片段录制：快进 / 后退 → 1–10 分钟一档或自定义；Firefox 里同样只改播放位置]');
  const jumpTab = await openActiveTab(`${MOCK}/watch?v=clipJump0001`);
  await b.switchTo(jumpTab);
  await b.waitFor(`(document.querySelector('video')?.readyState ?? 0) >= 2 && Number.isFinite(document.querySelector('video').duration)`, { timeout: 30_000, what: '25 分钟的视频可以播放' });
  await b.switchTo(handles.panel);
  await b.waitFor(`document.querySelector('[data-testid=clip-status]')?.textContent.includes('可以开始录制')`, { what: '可以开始录制' });
  /** 等视频跳到 want 秒（跳完、不在 seeking）再回侧边栏 @param {number} want @param {string} what */
  const ffJumpLanded = async (want, what) => {
    await b.switchTo(jumpTab);
    await b.waitFor(`const v = document.querySelector('video'); return Math.abs(v.currentTime - arguments[0]) < 0.01 && !v.seeking;`, { args: [want], what });
    const r = await b.exec(`const v = document.querySelector('video'); return { t: v.currentTime, paused: v.paused };`);
    await b.switchTo(handles.panel);
    return r;
  };
  /** 在下拉里选一档（或 'custom'），和你在下拉里点一样发 change @param {string} value */
  const ffPickStep = (value) =>
    b.exec(`const el = document.querySelector('[data-testid=clip-jump-step]'); el.value = arguments[0]; el.dispatchEvent(new Event('change', { bubbles: true })); return true;`, [value]);
  const ffJumpRow = await b.exec(
    `return [...document.querySelector('[data-testid=clip-start]').parentElement.querySelectorAll('button, select')].map((e) => e instanceof HTMLSelectElement ? '[' + e.selectedOptions[0].textContent + ' ▾]' : e.textContent.trim());`,
  );
  check(JSON.stringify(ffJumpRow) === JSON.stringify(['● 开始录制', 'Capture', '« 后退', '\u25B6\uFE0E 播放', '[1 分钟 ▾]', '前进 »']), `快进 / 后退在 Capture 右边，播放 / 暂停在后退和间隔之间：${ffJumpRow.join(' | ')}`);
  await tap('[data-testid=clip-jump-forward]');
  const ffFirst = await ffJumpLanded(60, '前进 1 分钟');
  check(ffFirst.paused, '默认 1 分钟：前进到 1:00，视频仍停着');
  const ffJumpOptions = await b.exec(`return [...document.querySelectorAll('[data-testid=clip-jump-step] option')].map((o) => o.textContent.trim());`);
  check(
    JSON.stringify(ffJumpOptions) === JSON.stringify(['5 秒', '10 秒', '15 秒', '30 秒', '1 分钟', '2 分钟', '3 分钟', '4 分钟', '5 分钟', '6 分钟', '7 分钟', '8 分钟', '9 分钟', '10 分钟', '自定义…']),
    `间隔：5 / 10 / 15 / 30 秒在前，接着 1 到 10 分钟，外加"自定义…"（${ffJumpOptions.join('、')}）`,
  );
  await ffPickStep('15');
  await tap('[data-testid=clip-jump-forward]');
  await ffJumpLanded(75, '前进 15 秒');
  await tap('[data-testid=clip-jump-back]');
  await ffJumpLanded(60, '后退 15 秒');
  check(true, '选 15 秒：前进到 1:15、后退回 1:00');
  await ffPickStep('300');
  await tap('[data-testid=clip-jump-forward]');
  await ffJumpLanded(360, '前进 5 分钟');
  await tap('[data-testid=clip-jump-back]');
  await ffJumpLanded(60, '后退 5 分钟');
  check(true, '选 5 分钟：前进到 6:00、后退回 1:00');
  await ffPickStep('custom');
  await b.waitFor(`document.querySelector('[data-testid=clip-jump-custom]')?.value === '5'`, { what: '自定义输入框先填着 5' });
  await fill('[data-testid=clip-jump-custom]', '2.5');
  await tap('[data-testid=clip-jump-forward]');
  await ffJumpLanded(210, '自定义前进 2.5 分钟');
  const ffJumpSec = await b.run(`return (await browser.storage.local.get('settings')).settings?.clips?.jumpSec;`);
  check(ffJumpSec === 150, `自定义 2.5 分钟：1:00 → 3:30，间隔记进设置（${ffJumpSec} 秒）`);
  // 单位换成"秒"（DECISIONS §126）：间隔不变、数换成 150；填 45 就是 45 秒；单位记进设置
  const ffUnitBefore = await b.exec(`const el = document.querySelector('[data-testid=clip-jump-unit]'); return { value: el.value, options: [...el.options].map((o) => o.textContent.trim()), placeholder: document.querySelector('[data-testid=clip-jump-custom]').placeholder };`);
  check(ffUnitBefore.value === 'min' && ffUnitBefore.options.join('/') === '秒/分钟' && ffUnitBefore.placeholder === '分钟数，如 2.5', `输入框后面的单位默认"分钟"，可以换成"秒"；灰字"${ffUnitBefore.placeholder}"`);
  await b.exec(`const el = document.querySelector('[data-testid=clip-jump-unit]'); el.value = 'sec'; el.dispatchEvent(new Event('change', { bubbles: true })); return true;`);
  await b.waitFor(`document.querySelector('[data-testid=clip-jump-custom]')?.value === '150'`, { what: '换成秒：输入框里是 150' });
  const ffSecPlaceholder = await b.exec(`return document.querySelector('[data-testid=clip-jump-custom]').placeholder;`);
  await fill('[data-testid=clip-jump-custom]', '45');
  await tap('[data-testid=clip-jump-forward]');
  await ffJumpLanded(255, '按秒填 45：前进 45 秒');
  const ffJumpSaved = await b.run(`return (await browser.storage.local.get('settings')).settings?.clips;`);
  check(ffJumpSaved?.jumpSec === 45 && ffJumpSaved?.jumpUnit === 'sec' && ffSecPlaceholder === '秒数，如 45', `单位换成"秒"填 45：3:30 → 4:15，间隔 ${ffJumpSaved?.jumpSec} 秒和单位"${ffJumpSaved?.jumpUnit}"记进设置；灰字"${ffSecPlaceholder}"`);
  await fill('[data-testid=clip-jump-custom]', '0');
  await b.waitFor(`document.querySelector('[data-testid=clip-jump-problem]')?.textContent.includes('间隔至少 1 秒（填 1）')`, { what: '按秒填 0：写明最短 1 秒' });
  await fill('[data-testid=clip-jump-custom]', '10s');
  await b.waitFor(`!document.querySelector('[data-testid=clip-jump-problem]') && !document.querySelector('[data-testid=clip-jump-forward]').disabled`, { what: '10s 认得出' });
  await tap('[data-testid=clip-jump-back]');
  await ffJumpLanded(245, '写成 10s：后退 10 秒');
  check(true, '按秒填 0 写明最短 1 秒；写成 10s 后退 10 秒（4:15 → 4:05）');
  await ffPickStep('600');
  await tap('[data-testid=clip-jump-back]');
  await ffJumpLanded(0, '后退 10 分钟停在开头');
  await b.waitFor(`document.querySelector('[data-testid=clip-jump-note]')?.textContent.includes('退到了开头')`, { what: '写明退到了开头' });
  check(true, '4:05 后退 10 分钟：停在开头，写明"离开头不到 10 分钟：退到了开头"');
  // 2026-12-24 用户要求（DECISIONS §129）：播放 / 暂停当前视频，按钮跟着视频的真实状态变
  /** 等页面上的视频放 / 停，再等侧边栏的按钮写成对应的字、可以点 @param {boolean} playing @param {string} what */
  const ffPlayShows = async (playing, what) => {
    await b.switchTo(jumpTab);
    await b.waitFor(`document.querySelector('video').paused === ${!playing}`, { what: `${what}：视频${playing ? '在放' : '停着'}` });
    await b.switchTo(handles.panel);
    await b.waitFor(`const e = document.querySelector('[data-testid=clip-play]'); return !!e && !e.disabled && e.textContent.includes('${playing ? '暂停' : '播放'}');`, { what: `${what}：按钮写"${playing ? '暂停' : '播放'}"` });
  };
  await ffPlayShows(false, '一开始停着');
  // 页面没被点过、浏览器拦着自动播放：扩展也叫不动它，照实说
  await setMockAutoplayBlocked(true);
  await tap('[data-testid=clip-play]');
  await b.waitFor(`document.querySelector('.clips [role=alert]')?.textContent.includes('浏览器不让扩展替你开始播放（这个页面还没被点过）')`, { what: '浏览器拦着自动播放时的说明' });
  await ffPlayShows(false, '浏览器拦着自动播放');
  check(true, '页面没被点过、浏览器拦着自动播放：点"播放"写明原因和怎么办，按钮仍是"▶ 播放"');
  await setMockAutoplayBlocked(false);
  await tap('[data-testid=clip-play]');
  await ffPlayShows(true, '点播放');
  await tap('[data-testid=clip-play]');
  await ffPlayShows(false, '点暂停');
  await b.switchTo(jumpTab);
  await b.exec(`void document.querySelector('video').play(); return true;`);
  await ffPlayShows(true, '在播放器上直接播放');
  await b.switchTo(jumpTab);
  await b.exec(`document.querySelector('video').pause(); return true;`);
  await ffPlayShows(false, '在播放器上直接暂停');
  check((await b.exec(`return document.querySelectorAll('.clips [role=alert]').length;`)) === 0, '播放 / 暂停：点按钮控制得了视频，在播放器上直接操作时按钮也跟着变');
  await closeTab(jumpTab);

  // 用户 2026-12-28 要求（DECISIONS §153）：芒果TV；广告是播放器另用一个 <video> 放的
  console.log('\n[片段录制：芒果TV——片头广告时照实说在等；片中广告时自动暂停，放完接着录；Firefox 存下 WebM]');
  const mg = await openActiveTab(`${MOCK}/mgtv/b/${MGTV_ALBUM}/${MGTV_EP1.id}.html${MGTV_EP1.query}`);
  await b.switchTo(mg);
  await b.run(`await window.__ready; return true;`);
  await b.switchTo(handles.panel);
  await b.waitFor(`document.querySelector('[data-testid=clip-status]')?.textContent.includes('正在放片头广告，正片还没出来')`, { what: '芒果TV：片头广告时的说明' });
  check((await text('[data-testid=clip-title]')) === MGTV_EP1.title, `认得出这一集（"${MGTV_EP1.title}"），片头广告时说明在等广告`);
  /** 在芒果TV页面上做一件事，再回侧边栏 @param {string} code */
  const onMg = async (code) => {
    await b.switchTo(mg);
    await b.run(`await window.${code}; return true;`);
    await b.switchTo(handles.panel);
  };
  await onMg('__endPreroll()');
  await b.waitFor(`document.querySelector('[data-testid=clip-status]')?.textContent.includes('可以开始录制')`, { what: '芒果TV：可以开始录制' });
  before = downloaded();
  await tap('[data-testid=clip-start]');
  await b.waitFor(`document.querySelector('[data-testid=clip-status]')?.textContent.includes('正在录制')`, { what: '芒果TV：正在录制' });
  await sleep(2000);
  await onMg('__midroll()');
  await b.waitFor(`document.querySelector('[data-testid=clip-status]')?.textContent.includes('广告中')`, { what: '芒果TV：片中广告时自动暂停' });
  const mgAtAd = await text('[data-testid=clip-recorded]');
  await sleep(2000);
  check((await text('[data-testid=clip-recorded]')) === mgAtAd, `片中广告期间不计时（停在 ${mgAtAd}）`);
  await onMg('__endMidroll()');
  await b.waitFor(`document.querySelector('[data-testid=clip-status]')?.textContent.includes('正在录制')`, { what: '芒果TV：广告放完接着录' });
  await sleep(1500);
  await tap('[data-testid=clip-stop]');
  const mgFile = await waitDownload(before, /\.webm$/);
  await b.waitFor(`document.querySelector('[data-testid=clip-log]')?.textContent.includes(arguments[0])`, { args: [mgFile], what: '芒果TV的片段记进清单' });
  const mgLog = await b.run(`return (await browser.storage.local.get('clipLog')).clipLog[0];`);
  check(
    mgFile.startsWith(`${MGTV_EP1.title}_00m0`) && mgLog.site === 'mgtv' && mgLog.url === `${MOCK}/mgtv/b/${MGTV_ALBUM}/${MGTV_EP1.id}.html` && mgLog.durationSec > 2 && mgLog.durationSec < 6,
    `停止后由 Firefox 存下：${mgFile}（${mgLog.durationSec} 秒，不含广告；链接只留播放页）`,
  );
  await tapText('释放内存');
  await closeTab(mg);

  // 用户 2026-12-31 要求（DECISIONS §163）
  console.log('\n[片段录制：得到——直播间没开播时照实说；开播后（时长未知）能录，直播结束换成回放时自动结束；Firefox 存下 WebM；加密的说明原因]');
  const dd = await openActiveTab(`${MOCK}/dedao/live/detail?id=${DEDAO_LIVE.id}${DEDAO_LIVE.query}`);
  await b.waitFor(`document.querySelector('[data-testid=clip-status]')?.textContent.includes('还没开播')`, { what: '得到：还没开播的说明' });
  check((await text('[data-testid=clip-title]')) === DEDAO_LIVE.title, `认得出是哪一场（"${DEDAO_LIVE.title}"），写明还没开播`);
  /** 在得到页面上做一件事，再回侧边栏 @param {string} code */
  const onDd = async (code) => {
    await b.switchTo(dd);
    const out = await b.run(`return await window.${code};`);
    await b.switchTo(handles.panel);
    return out;
  };
  await b.switchTo(dd);
  await b.click('.live-title');
  await b.switchTo(handles.panel);
  const ddWent = await onDd('__goLive()');
  await b.waitFor(`document.querySelector('[data-testid=clip-status]')?.textContent.includes('可以开始录制')`, { what: '得到：可以开始录制' });
  before = downloaded();
  for (let tries = 0; ; tries++) {
    await tap('[data-testid=clip-start]');
    const said = await b.waitFor(
      `const s = document.querySelector('[data-testid=clip-status]')?.textContent ?? ''; return s.includes('正在录制') ? 'recording' : (document.querySelector('.clips [role=alert]')?.textContent ?? false);`,
      { what: '得到：正在录制' },
    );
    if (said === 'recording') break;
    if (tries || !said.includes('浏览器还没允许这个页面处理声音')) throw new Error(`得到的直播没录起来：${said}`);
  }
  await sleep(2500);
  await onDd('__endLive()');
  const ddFile = await waitDownload(before, /\.webm$/);
  await b.waitFor(`document.querySelector('[data-testid=clip-log]')?.textContent.includes(arguments[0])`, { args: [ddFile], what: '得到的片段记进清单' });
  const ddLog = await b.run(`return (await browser.storage.local.get('clipLog')).clipLog[0];`);
  check(
    ddWent.duration === 'Infinity' && ddLog.site === 'dedao' && ddLog.title === DEDAO_LIVE.title && ddLog.url === `${MOCK}/dedao/live/detail?id=${DEDAO_LIVE.id}` && ddLog.durationSec > 1.5,
    `直播结束、换成回放时自动结束，由 Firefox 存下：${ddFile}（${ddLog.durationSec} 秒；链接只留直播 ID）`,
  );
  await tapText('释放内存');
  await onDd('__protect()');
  await tap('[data-testid=clip-start]');
  await b.waitFor(`document.querySelector('.clips [role=alert]')?.textContent.includes('浏览器不允许录制')`, { what: '得到：加密的回放录不了' });
  check(((await text('.clips [role=alert]')) ?? '').includes('直播回放和视频课'), '加密的回放：不让开始录制，写明原因');
  await closeTab(dd);

  // 用户 2026-12-31 要求（DECISIONS §161）
  console.log('\n[片段录制：X 直播/回放页——认得出这一场，Firefox 存下 WebM；离开时自动结束]');
  const xb = await openActiveTab(`${MOCK}/xpage/i/broadcasts/${X_BROADCAST.id}?s=20`);
  await b.switchTo(xb);
  await b.waitFor(`(document.querySelector('#broadcast video')?.readyState ?? 0) >= 2`, { timeout: 30_000, what: 'X 回放可以播放' });
  await b.run(`await document.querySelector('#broadcast video').play(); return true;`);
  await b.click('#broadcast video');
  await b.switchTo(handles.panel);
  await b.waitFor(`document.querySelector('[data-testid=clip-status]')?.textContent.includes('可以开始录制')`, { what: 'X 回放页：可以开始录制' });
  check((await text('[data-testid=clip-title]')) === X_BROADCAST.title, `X 回放页认得出来，标题是作者 - 标题（"${X_BROADCAST.title}"）`);
  before = downloaded();
  // 声音启动得慢时（同一流程实测 23 毫秒到 1.6 秒，见上面 YouTube 那一节）会请你再点一次：照着再点一次。别的原因没录起来，把界面上的话带出来
  for (let tries = 0; ; tries++) {
    await tap('[data-testid=clip-start]');
    const said = await b
      .waitFor(
        `const s = document.querySelector('[data-testid=clip-status]')?.textContent ?? ''; return s.includes('正在录制') ? 'recording' : (document.querySelector('.clips [role=alert]')?.textContent ?? false);`,
        { what: 'X 回放页：正在录制' },
      )
      .catch(async (e) => {
        throw new Error(`${e.message}；状态栏写着：${await text('[data-testid=clip-status]')}`);
      });
    if (said === 'recording') break;
    console.log(`  （点了开始之后界面上写着：${said}）`);
    if (tries || !said.includes('浏览器还没允许这个页面处理声音')) throw new Error(`X 回放页没录起来：${said}`);
  }
  await sleep(2500);
  await b.switchTo(xb);
  await b.exec(`history.pushState(null, '', '/xpage/explore'); return true;`);
  await b.switchTo(handles.panel);
  const xbFile = await waitDownload(before, /\.webm$/);
  await b.waitFor(`document.querySelector('[data-testid=clip-log]')?.textContent.includes(arguments[0])`, { args: [xbFile], what: 'X 直播的片段记进清单' });
  const xbLog = await b.run(`return (await browser.storage.local.get('clipLog')).clipLog[0];`);
  check(
    xbFile.startsWith('Nimdzi - Live session Vibe Coding for Localization_00m0') && xbLog.site === 'x' && xbLog.videoId === X_BROADCAST.id && xbLog.url === `${MOCK}/xpage/i/broadcasts/${X_BROADCAST.id}` && xbLog.durationSec > 1.5,
    `离开这场直播时自动结束，由 Firefox 存下：${xbFile}（${xbLog.durationSec} 秒）`,
  );

  // 用户 2026-12-31 要求（DECISIONS §162）
  console.log('\n[Capture：X 上先切到播放器的最高档再截，截完恢复；Firefox 里同样只点齿轮、Quality 和那一档]');
  await b.switchTo(xb);
  await b.exec(`history.pushState(null, '', arguments[0]); return true;`, [`/xpage/i/broadcasts/${X_BROADCAST.id}`]);
  await b.run(`return (${mountXPlayer.toString()})({ selector: '#broadcast video', levels: [[320, 180], [1280, 720]], auto: 0 });`);
  await b.run(`const v = document.querySelector('#broadcast video'); const done = new Promise((r) => v.addEventListener('seeked', r, { once: true })); v.currentTime = 1; await done; return true;`);
  const xqBefore = await b.exec(`return window.__xState();`);
  await b.switchTo(handles.panel);
  await b.waitFor(`document.querySelector('[data-testid=clip-status]')?.textContent.includes('已保存') || document.querySelector('[data-testid=clip-status]')?.textContent.includes('可以开始录制')`, { what: 'X 回放页：可以截图' });
  before = downloaded();
  await tap('[data-testid=clip-capture]');
  const xqFile = await waitDownload(before, /\.png$/);
  await b.waitFor(`document.querySelector('[data-testid=clip-capture-saved]')?.textContent.includes(arguments[0])`, { args: [xqFile], what: '侧边栏写明存好的截图' });
  const xqBytes = readFileSync(join(downloads, xqFile));
  const xqNotes = await b.exec(`return document.querySelectorAll('[data-testid=clip-capture-quality]').length;`);
  await sleep(400);
  await b.switchTo(xb);
  const xqAfter = await b.exec(`return window.__xState();`);
  await b.switchTo(handles.panel);
  check(
    xqBefore.width === 320 && xqBytes.readUInt32BE(16) === 1280 && xqBytes.readUInt32BE(20) === 720 && xqNotes === 0,
    `播放器里是 ${xqBefore.width}×${xqBefore.height}，截下来的是最高档 ${xqBytes.readUInt32BE(16)}×${xqBytes.readUInt32BE(20)}`,
  );
  check(
    xqAfter.quality === 'Auto' && xqAfter.paused && Math.abs(xqAfter.time - xqBefore.time) < 0.001 && xqAfter.clicks.join(' > ') === 'Settings > QualityAuto (180p) > 720p > Settings > Quality720p > Auto',
    `截完恢复成 Auto，仍暂停在原处；只点了 ${xqAfter.clicks.join(' > ')}`,
  );
  await closeTab(xb);

  console.log('\n[多语字幕：页面环境（MAIN）助手 ↔ 内容脚本通话；复用播放器的字幕请求（内容脚本的同源 fetch）；叠在播放器里]');
  await tapText('字幕', '[role=tab]');
  const cc = await openActiveTab(`${MOCK}/watch?v=ccMulti0001`);
  await b.switchTo(cc);
  await b.waitFor(`(document.querySelector('video')?.readyState ?? 0) >= 2`, { timeout: 30_000, what: '视频可以播放' });
  await b.switchTo(handles.panel);
  await b.waitFor(`document.querySelector('[data-testid=multicc-status]')?.textContent.includes('未开启')`, { what: '多语字幕未开启' });
  const langs = (await text('[data-testid=multicc-langs]')) ?? '';
  check(['English', 'Chinese (Simplified)'].every((x) => langs.includes(x)), '侧边栏列出这个视频的 YouTube 字幕（页面内助手读到了播放器的字幕轨列表）');
  await tapText('显示多语字幕');
  await b.switchTo(cc);
  await b.exec(`const v = document.querySelector('video'); v.pause(); v.currentTime = 3.0; return true;`);
  const ccText = await b
    .waitFor(
      `const t = [...(document.querySelector('[data-tubemuse="multicc"]')?.shadowRoot?.querySelectorAll('.line:not([hidden]) .tx') ?? [])].map((x) => x.textContent); return t.length === 3 ? t : false;`,
      { timeout: 20_000, what: '三行字幕' },
    )
    .catch(() => []);
  check(JSON.stringify(ccText) === JSON.stringify(['내 이름을 불러줘', 'Lead me', '叫我的名字']), `韩 / 英 / 中三行叠在播放器里：${ccText.join(' / ')}`);
  const tt = requests.filter((r) => r.path === '/api/timedtext' && r.query.v === 'ccMulti0001' && r.headers['x-mock-player'] !== '1');
  check(tt.length === 3 && tt.every((r) => r.query.pot && r.query.signature === 'MOCKSIG'), `复用播放器的带令牌请求、只换语言：${tt.map((r) => r.query.lang).join(', ')}`);
  await b.screenshot(join(shots, '03-multicc.png'));

  console.log('\n[问 muse：冻结播放位置，生成咨询包]');
  await b.switchTo(handles.panel);
  await tap('[data-testid=muse-ask]');
  await b.waitFor(`document.querySelector('[data-testid=muse-panel]')`, { what: '问 muse 面板' });
  // 面板一点开就在，"我的问题"输入框要等冻结做完（读播放位置、取字幕、查作者和简介）才出现：等它出来再填。
  // 只等面板的话，runner 慢的时候冻结还没做完，就报"找不到 muse-question"（main 上 CI #77 就是这样挂的）
  await b.waitFor(`document.querySelector('[data-testid=muse-question]')`, { timeout: 20_000, what: '问 muse 冻结完成、出现"我的问题"' });
  await fill('[data-testid=muse-question]', '这一段讲了什么？');
  await tap('[data-testid=muse-generate]');
  const pkg = await b.waitFor(`return document.querySelector('[data-testid=muse-package]')?.value || document.querySelector('[data-testid=muse-package]')?.textContent || false`, { timeout: 20_000, what: '咨询包' });
  check(String(pkg).includes('ccMulti0001') && /&t=\d+s/.test(String(pkg)) && String(pkg).includes('这一段讲了什么'), '咨询包里有带 &t= 的链接和问题');
  check(!String(pkg).includes(FAKE_KEY) && !String(pkg).includes(E2E_CLIENT_SECRET), '咨询包里没有任何 Key');
  await tap('[data-testid=muse-close]').catch(() => undefined);
  await closeTab(cc);

  console.log('\n[学习包（DECISIONS §164）：点了才取字幕、调大模型；四个视图；点一句跳回原片；词汇确认才存；再打开不再花钱]');
  await tapText('字幕', '[role=tab]');
  await tap('[data-testid=subs-mode-study]');
  const studyLlm = () => requests.filter((r) => r.path === '/anthropic/v1/messages').length;
  const studyAtStart = studyLlm();
  const sp = await openActiveTab(`${MOCK}/watch?v=${STUDY_VIDEO.id}`);
  await b.switchTo(sp);
  await b.waitFor(`(document.querySelector('video')?.readyState ?? 0) >= 2`, { timeout: 30_000, what: '视频可以播放' });
  await b.exec(`document.querySelector('video').pause(); return true;`);
  await b.switchTo(handles.panel);
  await b.waitFor(`document.querySelector('[data-testid=study-source]')?.textContent.includes('人工英文字幕')`, { timeout: 15_000, what: '认出人工英文字幕' });
  check(((await text('[data-testid=study-video]')) ?? '').includes(STUDY_VIDEO.title) && studyLlm() === studyAtStart, '认出视频、字幕来源；没点之前没有调用大模型');
  await tap('[data-testid=study-generate]');
  await b.waitFor(`document.querySelector('[data-testid=study-state]')?.textContent === '已缓存在本机'`, { timeout: 60_000, what: '学习包做完' });
  check(studyLlm() === studyAtStart + 1 + STUDY_CHUNKS, `通读一次、每段一次（${studyLlm() - studyAtStart} 次）`);
  await tap('[data-testid=study-tab-bilingual]');
  await b.waitFor(`document.querySelectorAll('.study-en').length === ${STUDY_SENTENCES}`, { what: '每一句双语' });
  check((await b.exec(`return [...document.querySelectorAll('.study-en')].map((x) => x.textContent).join(' ')`)) === STUDY_TEXT, '英文和字幕一个字符不差');
  await b.exec(`document.querySelectorAll('[data-testid=study-sentence]')[10].querySelector('[data-testid=study-time]').click(); return true;`);
  await b.switchTo(sp);
  await b.waitFor(`Math.abs(document.querySelector('video').currentTime - 16) < 0.05`, { what: '原片跳到第 11 句' });
  check(true, '点一句：原片跳到那里');
  await b.switchTo(handles.panel);
  await b.screenshot(join(shots, '03-study.png'));
  await tap('[data-testid=study-tab-vocab]');
  await b.exec(`[...document.querySelectorAll('[data-testid=study-term]')].find((x) => x.textContent.startsWith('profound')).querySelector('[data-testid=study-save]').click(); return true;`);
  await b.waitFor(`document.querySelector('[data-testid=study-save-form]')`, { what: '存术语的小表单' });
  check(!(await b.run(`return 'zh|profound' in ((await browser.storage.local.get('xGlossary')).xGlossary?.items ?? {});`)), '没确认就没存');
  await tap('[data-testid=study-save-ok]');
  await b.waitFor(`document.querySelector('[data-testid=study-saved]')`, { what: '已在术语表' });
  check(await b.run(`return (await browser.storage.local.get('xGlossary')).xGlossary.items['zh|profound'].target === '深刻的';`), '确认后存进术语表');
  // 后面悬停翻译那几节要数术语表：把这一条拿掉
  await b.run(`const { xGlossary: g } = await browser.storage.local.get('xGlossary'); delete g.items['zh|profound']; await browser.storage.local.set({ xGlossary: { ...g, rev: g.rev + 1 } }); return true;`);
  await closeTab(sp);
  console.log('\n[历史学习包（DECISIONS §167）：不在视频页也列出来，能搜，点一下在新标签页打开那个视频]');
  const ffBlank = await openActiveTab('about:blank');
  await b.switchTo(handles.panel);
  const ffRow = `document.querySelector('[data-testid=study-history-row][data-video-id="${STUDY_VIDEO.id}"]')`;
  await b.waitFor(`document.querySelector('[data-testid=study-nopage]') && ${ffRow}`, { timeout: 15_000, what: '没打开视频，历史里有刚做完的学习包' });
  const ffListed = String(await b.exec(`return ${ffRow}.textContent`));
  check([STUDY_VIDEO.title, STUDY_VIDEO.author, '5:30', '已缓存在本机', '仅在本机'].every((x) => ffListed.includes(x)) && !ffListed.includes('当前视频'), `一条里有标题、频道、时长、状态：${ffListed}`);
  await fill('[data-testid=study-history-search]', '没有这个');
  await b.waitFor(`!${ffRow}`, { what: '搜不到时列表是空的' });
  await fill('[data-testid=study-history-search]', 'MOCK economist');
  await b.waitFor(ffRow, { what: '按频道搜得到' });
  await b.screenshot(join(shots, '03-study-history.png'));
  const ffHistTabs = await b.handles();
  await b.exec(`${ffRow}.querySelector('[data-testid=study-history-open]').click(); return true;`);
  // 这个 Firefox 连不出去：只核对开的是哪个网址
  let ffHistUrl = '';
  let ffHistTab = '';
  for (const end = Date.now() + 15_000; Date.now() < end && !ffHistUrl.includes('youtube.com'); await sleep(200)) {
    ffHistTab = (await b.handles()).find((x) => !ffHistTabs.includes(x)) ?? '';
    if (!ffHistTab) continue;
    await b.switchTo(ffHistTab);
    ffHistUrl = String(await b.url().catch(() => ''));
  }
  check(ffHistUrl === `https://www.youtube.com/watch?v=${STUDY_VIDEO.id}`, `在新标签页打开那个视频：${ffHistUrl}`);
  await closeTab(ffHistTab);
  await closeTab(ffBlank);
  const sp2 = await openActiveTab(`${MOCK}/watch?v=${STUDY_VIDEO.id}`);
  await b.switchTo(handles.panel);
  await b.waitFor(`document.querySelector('[data-testid=study-state]')?.textContent === '已缓存在本机'`, { timeout: 15_000, what: '再打开：直接用本机存的' });
  check(studyLlm() === studyAtStart + 1 + STUDY_CHUNKS, '再打开同一个视频：没有新的大模型调用');
  await tap('[data-testid=study-history-fold]');
  await b.waitFor(`${ffRow}?.querySelector('[data-testid=study-history-current]')`, { what: '历史里标明当前视频' });
  check((await b.exec(`return document.querySelectorAll('[data-testid=study-history-row]').length`)) === 1, '展开历史：正在看的这个标明「当前视频」，只有一条');
  await tap('[data-testid=study-history-fold]');
  // 这个视频带自动配音，阿拉伯语的自动字幕排第一：多语字幕认出的原声是英语（DECISIONS §166）
  await tap('[data-testid=subs-mode-show]');
  const ccOrigin = String(await b.waitFor(`return [...document.querySelectorAll('[data-testid=multicc-langs] li')].map((x) => x.textContent).find((x) => x.includes('原声')) ?? false;`, { timeout: 10_000, what: '多语字幕里标着原声的一行' }));
  check(ccOrigin.includes('English') && !ccOrigin.includes('Arabic'), `多语字幕里标着原声的是英语，不是阿拉伯语：${ccOrigin}`);
  await closeTab(sp2);
  await tap('[data-testid=subs-mode-show]');

  console.log('\n[小红书：页面环境助手读发布时间，卡片上写时间、放收藏按钮]');
  const xhs = await openActiveTab(`${MOCK}/xhs/user/profile/67398f95000000001d02d725?xsec_token=ABprofile%3D&xsec_source=pc_feed`);
  await b.switchTo(xhs);
  const xhsTimes = await b
    .waitFor(`const t = document.querySelectorAll('[data-tubemuse="xhs-time"][data-source="page"]'); return t.length === 2 ? [...t].map((x) => x.textContent) : false;`, { timeout: 15_000, what: '小红书发布时间' })
    .catch(() => []);
  check(xhsTimes.length === 2, `笔记卡片上写着页面数据里的发布时间：${xhsTimes.join('、')}`);
  check((await b.exec(`return document.querySelectorAll('[data-tubemuse="xhs-save"]').length`)) > 0, '卡片上有"收藏"按钮');
  await closeTab(xhs);

  console.log('\n[文章：读当前打开的这封邮件，列出文章]');
  await tapText('文章', '[role=tab]');
  const gmail = await openActiveTab(`${MOCK}/gmail/mail`);
  await b.switchTo(gmail);
  await b.waitFor(`typeof window.openMail === 'function'`, { what: 'mock Gmail' });
  await b.exec(`window.openMail('digest'); window.watchPage?.(); return true;`);
  await b.switchTo(handles.panel);
  await b.waitFor(`document.querySelector('[data-testid=email-found]')?.textContent.includes('找到 5 篇文章')`, { timeout: 15_000, what: '列出 5 篇文章' });
  check(true, '侧边栏列出当前邮件里的 5 篇文章');
  await closeTab(gmail);

  console.log('\n[文章 · Hacker News（DECISIONS §157）：列出条目，点了才翻译、评估，收藏存在本机]');
  const hnLlm = () => requests.filter((r) => r.path === '/anthropic/v1/messages').length;
  const hnLlmAtStart = hnLlm();
  const hn = await openActiveTab(`${MOCK}/hn/news`);
  await b.switchTo(handles.panel);
  await b.waitFor(`document.querySelector('[data-testid=hn-found]')?.textContent.includes('这一页 30 条')`, { timeout: 15_000, what: '列出 30 条' });
  const hnFirst = String(await b.exec(`return document.querySelector('[data-testid=email-item]').textContent`));
  check(['example.org', 'mbrandt', '1,280 点', '668 评论', '6 小时前'].every((s) => hnFirst.includes(s)), `来源、发帖人、点数、评论数、时间都读到：${hnFirst}`);
  await sleep(2000);
  check(hnLlm() === hnLlmAtStart, '只是打开列表页：一次大模型都没调');
  await tap('[data-testid=email-evaluate]');
  await b.waitFor(`!!document.querySelector('[data-testid=email-verdict-advice]')`, { timeout: 20_000, what: '总体结论与精读建议' });
  check(hnLlm() === hnLlmAtStart + 4 && (await b.exec(`return document.querySelectorAll('[data-testid=email-score]').length`)) === 30, '点一次"翻译并评估"：译一次、分两批打分、写一次结论');
  check((await b.exec(`return document.querySelectorAll('[data-testid=email-zh]').length`)) === 29, '原文和译名并列（假大模型故意漏一条）');
  await tap('[data-testid=email-save]');
  await b.waitFor(`!!document.querySelector('[data-testid=email-unsave]')`, { timeout: 10_000, what: '收藏好了' });
  const hnSaved = await b.run(`return (await browser.storage.local.get('emailSaved')).emailSaved.articles['hn-48100001'];`);
  check(hnSaved?.score === 9 && !!hnSaved?.titleZh, '收藏带着译名和分数');
  await b.switchTo(hn);
  check((await b.exec(`return window.__clicks + window.__mutations`)) === 0 && requests.filter((r) => r.path.startsWith('/hn/')).length === 1, 'HN 页面没有被改动、没有被点击，除了你打开它的那一次没有别的请求');
  await b.switchTo(handles.panel);
  await closeTab(hn);

  console.log('\n[Suno（DECISIONS §98）：页面脚本读播放条上的这首 → 侧边栏一键收藏，按歌曲 ID 记]');
  await tapText('Suno', '[role=tab]');
  const sunoSong = SUNO_SONGS[0];
  if (!sunoSong) throw new Error('suno-pages: 少了歌');
  const sunoPage = await openActiveTab(`${MOCK}/suno/create?wid=default`);
  await b.switchTo(sunoPage);
  await b.waitFor(`typeof window.__play === 'function'`, { what: '仿 Suno' });
  await b.run(`await window.__play(args[0]); return true;`, [sunoSong.id]);
  await b.switchTo(handles.panel);
  await b.waitFor(
    `const c = document.querySelector('[data-testid=suno-current]'); return !!c && c.dataset.id === arguments[0] && (c.querySelector('[data-testid=suno-duration]')?.textContent ?? '').includes('0:34');`,
    { args: [sunoSong.id], timeout: 15_000, what: '侧边栏认出播放条上的这首' },
  );
  check(true, '侧边栏认出播放条上的这首：歌曲 ID、时长');
  await tap('[data-testid=suno-save]');
  await b.waitFor(`document.querySelector('[data-testid=suno-item]')?.dataset.id === arguments[0]`, { args: [sunoSong.id], what: '收藏列表里有这首' });
  const sunoSaved = /** @type {any} */ (await b.run(`return (await browser.storage.local.get('suno')).suno?.songs?.[args[0]] ?? null;`, [sunoSong.id]));
  check(sunoSaved?.title === sunoSong.title && sunoSaved?.duration === sunoSong.seconds && sunoSaved?.handle === sunoSong.handle, `一键收好，存在本机：${JSON.stringify(sunoSaved)}`);
  await b.switchTo(sunoPage);
  check((await b.exec(`return window.__nativeClicks === 0 && document.querySelectorAll('[data-tubemuse]').length === 0;`)) === true, 'Suno 页面上没点任何东西、没加任何元素');
  await closeTab(sunoPage);

  console.log('\n[Suno 下载歌词（DECISIONS §113）：歌曲页上歌词折叠着 → 页面脚本替你点歌词末尾的"… More"（Firefox 的内容脚本），展开后存成"歌名 lyrics.txt"]');
  const sunoSongPage = await openActiveTab(`${MOCK}/suno/song/${sunoSong.id}`);
  await b.switchTo(handles.panel);
  await b.waitFor(`document.querySelector('[data-testid=suno-lyrics]')?.dataset.id === arguments[0]`, { args: [sunoSong.id], timeout: 15_000, what: '歌曲页上有「下载歌词」' });
  before = downloaded();
  await tap('[data-testid=suno-lyrics-download]');
  const lyricsFile = await waitDownload(before, / lyrics\.txt$/);
  await b.waitFor(`(document.querySelector('[data-testid=suno-lyrics-done]')?.textContent ?? '').includes('替你点了')`, { what: '侧边栏写明替你展开了歌词' });
  check(
    lyricsFile === `${sunoSong.title} lyrics.txt` && readFileSync(join(downloads, lyricsFile), 'utf8') === `${sunoSong.lyrics}\n`,
    `替你点了"… More"、展开后存成"${lyricsFile}"，内容和原文一致`,
  );
  await b.switchTo(sunoSongPage);
  check(
    (await b.exec(`return window.__moreClicks === 1 && window.__nativeClicks === 1 && document.querySelector('.lyrics button')?.getAttribute('aria-expanded') === 'true' && document.querySelectorAll('[data-tubemuse]').length === 0;`)) === true,
    'Suno 页面上只点了歌词末尾的"… More"这一下，没点别的、没加任何元素',
  );

  console.log('\n[Suno 下载 Style（DECISIONS §160）：旁边另一个按钮 → 替你点 Styles 自己的"… More"，展开后把全文原样存成"歌名 Style.txt"]');
  await b.exec(`window.__setExpanded(false);`);
  await b.switchTo(handles.panel);
  before = downloaded();
  await tap('[data-testid=suno-style-download]');
  const styleFile = await waitDownload(before, / Style\.txt$/);
  await b.waitFor(`(document.querySelector('[data-testid=suno-style-done]')?.textContent ?? '').includes('替你点了')`, { what: '侧边栏写明替你展开了 Styles' });
  check(
    styleFile === `${sunoSong.title} Style.txt` && readFileSync(join(downloads, styleFile), 'utf8') === `${sunoSong.style}\n`,
    `存成"${styleFile}"，和页面上的 Style 全文一字不差`,
  );
  await b.switchTo(sunoSongPage);
  check(
    (await b.exec(`return window.__styleMoreClicks === 1 && window.__moreClicks === 1 && window.__nativeClicks === 2 && document.querySelector('.styles button[aria-expanded]')?.getAttribute('aria-expanded') === 'true' && document.querySelector('.lyrics button')?.getAttribute('aria-expanded') === 'false';`)) === true,
    '只点了 Styles 自己的"… More"这一下；歌词还收着，它的"… More"没点',
  );
  // 点了不展开：照实说，不存
  await b.exec(`window.__setStyleOpen(false); window.__stuckStyle(true);`);
  await b.switchTo(handles.panel);
  before = downloaded();
  await tap('[data-testid=suno-style-download]');
  await b.waitFor(`(document.querySelector('[data-testid=suno-style-error]')?.textContent ?? '').includes('秒内没展开')`, { timeout: 8000, what: '侧边栏说明没展开' });
  check(JSON.stringify(downloaded()) === JSON.stringify(before), 'Styles 点了没展开：照实说，不存半截');
  await b.switchTo(sunoSongPage);
  await closeTab(sunoSongPage);

  console.log('\n[QQ 音乐（DECISIONS §111）：页面脚本认出单曲页上的这首 → 侧边栏一键收藏；站内换歌后认新的一首]');
  await tapText('QQ', '[role=tab]');
  const [qqA, qqB] = QQ_MUSIC_SONGS;
  if (!qqA || !qqB) throw new Error('qqmusic-pages: 少了歌');
  const qqPage = await openActiveTab(`${MOCK}${qqMusicSongPath(qqA.id)}`);
  await b.switchTo(handles.panel);
  await b.waitFor(
    `const c = document.querySelector('[data-testid=qqmusic-current]'); return !!c && c.dataset.id === arguments[0] && (c.querySelector('[data-testid=qqmusic-current-title]')?.textContent ?? '') === arguments[1];`,
    { args: [qqA.id, qqA.title], timeout: 15_000, what: '侧边栏认出单曲页上的这首' },
  );
  check(true, '侧边栏认出单曲页上的这首：歌曲 ID、歌名');
  await tap('[data-testid=qqmusic-save]');
  await b.waitFor(`document.querySelector('[data-testid=qqmusic-item]')?.dataset.id === arguments[0]`, { args: [qqA.id], what: '收藏列表里有这首' });
  const qqSaved = /** @type {any} */ (await b.run(`return (await browser.storage.local.get('qqMusic')).qqMusic?.songs?.[args[0]] ?? null;`, [qqA.id]));
  check(qqSaved?.title === qqA.title && qqSaved?.album === qqA.album.name && JSON.stringify(qqSaved?.singers) === JSON.stringify(qqA.singers.map((x) => x.name)), `一键收好，存在本机：${JSON.stringify(qqSaved)}`);
  check(
    (await b.exec(`return document.querySelector('[data-testid=qqmusic-open]')?.getAttribute('href')`)) === `${MOCK}${qqMusicSongPath(qqA.id)}`,
    '列表里"在 QQ 音乐打开"指向这首歌的单曲页',
  );
  await b.switchTo(qqPage);
  await b.exec(`window.__go(arguments[0], { delay: 1500, keepOld: true }); return true;`, [qqMusicSongPath(qqB.id)]);
  await b.switchTo(handles.panel);
  await b.waitFor(
    `const c = document.querySelector('[data-testid=qqmusic-current]'); return !!c && c.dataset.id === arguments[0] && (c.querySelector('[data-testid=qqmusic-current-title]')?.textContent ?? '') === arguments[1];`,
    { args: [qqB.id, qqB.title], timeout: 15_000, what: '站内换歌后认出新的一首' },
  );
  check(true, '站内换到另一首（网址先换、歌名后到）：认出新的一首');
  await b.switchTo(qqPage);
  check(
    (await b.exec(`return window.__nativeClicks === 0 && document.querySelectorAll('[data-tubemuse]').length === 0 && document.getElementById('main').innerHTML === window.__rendered;`)) === true,
    'QQ 音乐页面上没点任何东西、没加任何元素、页面内容原样未动',
  );
  await closeTab(qqPage);

  console.log('\n[Muse 聊天列表（DECISIONS §115）：页面脚本读左侧栏和当前聊天的最后一条 → 侧边栏按更新时间列出、今天的标蓝；站内换聊天后跟着读]');
  await tapText('Muse', '[role=tab]');
  const musePage = await openActiveTab(`${MOCK}${MUSE_APP_PATH}`);
  await b.switchTo(handles.panel);
  await b.waitFor(
    `const c = document.querySelector('[data-testid=muse-count]'); const line = document.querySelector('[data-testid=muse-chat][data-main=true] [data-testid=muse-last-line]'); return c?.dataset.count === String(arguments[0]) && (line?.textContent ?? '').includes(arguments[1]);`,
    { args: [MUSE_VISIBLE, MUSE_MAIN_LAST[0]], timeout: 20_000, what: '侧边栏列出旁聊、读到主聊天的最后一条' },
  );
  const museYmd = (/** @type {number} */ days) => {
    const d = new Date(Date.now() - days * 86_400_000);
    return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
  };
  const museRows = /** @type {{ id: string; today: boolean; date: string; time: string; color: string }[]} */ (
    await b.exec(
      `return [...document.querySelectorAll('[data-testid=muse-list] > [data-testid=muse-chat]')].map((li) => ({ id: li.dataset.id, today: li.dataset.today === 'true', date: (li.querySelector('[data-testid=muse-date]')?.textContent ?? '').split(' ')[0], time: li.querySelector('[data-testid=muse-time]')?.textContent ?? '', color: getComputedStyle(li.querySelector('[data-testid=muse-title]')).color }));`,
    )
  );
  const museTimed = museRows.find((r) => r.id === MUSE_THREADS.timed.id);
  check(museRows.length === MUSE_VISIBLE + 1 && museRows[0]?.id === 'main' && museRows[0].today && museRows[0].date === museYmd(0), `主聊天和 ${MUSE_VISIBLE} 个旁聊都列出来了；主聊天今天有更新，排在最前（${museRows[0]?.date}）`);
  check(museTimed?.date === museYmd(MUSE_THREADS.timed.days) && !museTimed.today && museTimed.color !== museRows[0]?.color, `日期是 YYYY/MM/DD（${museTimed?.date}）；今天更新的和别的颜色不同（${museRows[0]?.color} / ${museTimed?.color}）`);
  check(/^\d{2}:\d{2}$/.test(museTimed?.time ?? '') && museRows[0]?.time === '', `知道时刻的，日期后面跟着 24 小时制的 HH:MM（${museTimed?.date} ${museTimed?.time}）；只知道是哪一天的（主聊天）只写日期`);
  await b.switchTo(musePage);
  await b.exec(`window.__go(arguments[0], { delay: 800 }); return true;`, [museThreadPath(MUSE_THREADS.two.id)]);
  await b.switchTo(handles.panel);
  await b.waitFor(
    `const li = document.querySelector('[data-testid=muse-chat][data-id="' + arguments[0] + '"]'); return (li?.querySelector('[data-testid=muse-last-line]')?.textContent ?? '') === arguments[1] && !!li?.querySelector('[data-testid=muse-current]');`,
    { args: [MUSE_THREADS.two.id, 'Muse：先做三组，每组十二个。'], timeout: 20_000, what: '站内换到一个旁聊后读到它的最后一条' },
  );
  check(true, '站内换到一个旁聊（网址先换、消息后到）：读到它的最后一条，列表里标着"当前页"');
  await b.switchTo(musePage);
  check(
    (await b.exec(
      `return window.__nativeClicks === 0 && document.querySelectorAll('[data-tubemuse]').length === 0 && document.getElementById('root').innerHTML + '\\u0000' + document.getElementById('layer').innerHTML === window.__rendered;`,
    )) === true,
    'Muse 页面上没点任何东西、没加任何元素、页面内容原样未动',
  );

  console.log('\n[Muse 固定列表（DECISIONS §148）：选"固定" → 会话一直列在 muse.ai 左侧、对话区让开；点一行换过去；改回不固定就还原]');
  await b.exec(`window.__sidebarMode('overlay'); window.__go(arguments[0]); return true;`, [MUSE_APP_PATH]);
  await b.exec(`document.getElementById('chats').click(); return true;`);
  await b.waitFor(`!!document.getElementById('panel')`, { what: 'Muse 自己的列表打开' });
  await new Promise((r) => setTimeout(r, 1500));
  await b.exec(`document.getElementById('messages').dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true })); return true;`);
  check((await b.exec(`return !document.getElementById('panel') && document.querySelectorAll('[data-tubemuse]').length === 0;`)) === true, '默认不固定：点别处，Muse 的列表就收起；页面上什么都没加');
  await b.switchTo(handles.panel);
  await tap('[data-testid=muse-pin-on]');
  await b.waitFor(`document.querySelector('[data-testid=muse-pin-status]')?.dataset.status === 'pinned'`, { timeout: 15_000, what: '「Muse」页上写着已固定' });
  await b.switchTo(musePage);
  const pinLook = `const h = document.querySelector('[data-tubemuse="muse-pin"]'); if (!h || getComputedStyle(h).visibility !== 'visible') return false; const c = h.getBoundingClientRect(); const i = document.querySelector('textarea').getBoundingClientRect(); const rows = [...h.shadowRoot.querySelectorAll('.row')];
    return { rows: rows.length, room: Math.round(c.left) === 72 && i.left >= c.right && i.right <= innerWidth + 1, current: rows.filter((r) => r.getAttribute('aria-current') === 'true').map((r) => r.textContent).join() };`;
  const pin1 = await b.waitFor(pinLook, { timeout: 15_000, what: '固定的那一列' });
  check(pin1.rows === Object.keys(MUSE_THREADS).length + 1 && pin1.room && pin1.current === 'Main chat', `全部会话都列在左侧（${pin1.rows} 行，含主聊天），对话区让开了`);
  await b.screenshot(join(shots, '05b-muse-pin.png'));
  await b.clickInShadow('[data-tubemuse="muse-pin"]', `.row[data-key="${MUSE_THREADS.two.id}"]`);
  await b.waitFor(`location.pathname === ${JSON.stringify(museThreadPath(MUSE_THREADS.two.id))}`, { timeout: 15_000, what: '点一行换到那个旁聊' });
  await b.waitFor(`const h = document.querySelector('[data-tubemuse="muse-pin"]'); return getComputedStyle(h).visibility === 'visible' && h.shadowRoot.querySelector('.row[aria-current="true"]')?.textContent === ${JSON.stringify(MUSE_THREADS.two.title)};`, { timeout: 15_000, what: '换过去之后列表还在、标着这一个' });
  check((await b.exec(`return window.__scriptClicks.filter((x) => x !== 'chats').length === 1;`)) === true, '点一行：在 Muse 里站内换过去（没有重新加载），列表还在');
  await b.switchTo(handles.panel);
  await tap('[data-testid=muse-pin-off]');
  await b.switchTo(musePage);
  await b.waitFor(`document.querySelectorAll('[data-tubemuse]').length === 0 && !document.getElementById('main').getAttribute('style')`, { timeout: 10_000, what: '改回不固定后页面还原' });
  check(true, '改回不固定：那一列没了，对话区的样式还原');
  await closeTab(musePage);

  console.log('\n[故事（DECISIONS §88）：侧边栏把读取函数放进 X 帖子页跑一次（Firefox 的 scripting）→ 联网调研 → 结果分清已证实 / 说法]');
  await tapText('故事', '[role=tab]');
  const storyX = await openActiveTab(`${MOCK}/xpage/elonmusk/status/2122810772967575759?s=20&t=sharerToken`);
  await b.switchTo(storyX);
  await b.waitFor(`document.querySelector('#story-main') && document.readyState === 'complete'`, { what: '仿 X 帖子页' });
  // 帖子页上现在也有「X 上下文解读」的类型徽章（DECISIONS §133）：等它放好再清零，下面数的才只是读故事时的改动
  await b.waitFor(`return !!document.querySelector('#story-main [data-tubemuse="x-context"]')`, { timeout: 15_000, what: '主帖上的类型徽章' });
  await new Promise((r) => setTimeout(r, 1200));
  await b.exec(`window.__mutations = 0; return true;`);
  await b.switchTo(handles.panel);
  await tap('[data-testid=story-read]');
  const storyPost = await b.waitFor(`return document.querySelector('[data-testid=story-post]')?.textContent || false`, { timeout: 15_000, what: '读到的主帖' });
  const storyQuoted = await b.exec(`return document.querySelector('[data-testid=story-quoted]')?.textContent ?? ''`);
  check(String(storyPost).includes('Elon Musk') && String(storyQuoted).includes('Sean Duffy RESPONDS') && !String(storyQuoted).includes('最新消息'), `Firefox 里读到了主帖和引用的帖子（译文不读）：${String(storyQuoted).slice(0, 60)}`);
  check(!(await b.exec(`return document.querySelector('[data-testid=story-page]')?.textContent ?? ''`)).includes('This reply text'), '回复不读');
  await tap('[data-testid=story-run]');
  const storyLegend = await b.waitFor(`return document.querySelector('[data-testid=story-legend]')?.textContent || false`, { timeout: 20_000, what: '调研结果' });
  check(String(storyLegend).includes('已证实 2') && String(storyLegend).includes('只是说法 1'), `调研结果分清已证实 / 只是说法：${storyLegend}`);
  await b.switchTo(storyX);
  const storyMut = await b.exec(`return { m: window.__mutations, c: window.__clicks }`);
  check(storyMut.m === 0 && storyMut.c === 0, 'X 页面：读的时候没有改动页面、没有点任何东西');
  await closeTab(storyX);

  console.log('\n[X 上下文解读（DECISIONS §118）：首页时间线上每张卡片一个类型徽章 → 点一条的「解读」→ 三行结果显示在那条帖子下面]');
  const xTl = await openActiveTab(`${MOCK}${X_TL_PATH}`);
  await b.switchTo(xTl);
  const xBadges = /** @type {Record<string, string>} */ (
    await b.waitFor(
      `const out = {}; for (const a of document.querySelectorAll('article')) out[a.id] = a.querySelector('[data-tubemuse="x-context"]')?.shadowRoot?.querySelector('.badge')?.textContent ?? ''; return Object.values(out).filter(Boolean).length >= arguments[0] ? out : false;`,
      { args: [Object.keys(X_TL).length - 1], timeout: 15_000, what: '时间线卡片上的类型徽章' },
    )
  );
  check(
    xBadges[X_TL.standalone.el] === '独立帖' && xBadges[X_TL.quote.el] === '引用' && xBadges[X_TL.reply.el] === '回复' && xBadges[X_TL.repost.el] === '转帖' && xBadges[X_TL.t2.el] === '串帖中段',
    `Firefox 里五种类型都认得出（连接线按位置和底色认）：${[X_TL.standalone.el, X_TL.quote.el, X_TL.reply.el, X_TL.repost.el, X_TL.t2.el].map((k) => xBadges[k]).join(' / ')}`,
  );
  check(xBadges[X_TL.ad.el] === '未知' && xBadges[X_TL.noAvatar.el] === '未知' && xBadges[X_TL.broken.el] === '', '抓到了但判定不了的标「未知」；抓取失败的那张没有徽章');
  check(
    (await b.exec(`const r = document.getElementById(arguments[0]).querySelector('[data-tubemuse="x-context"]').shadowRoot; const h = r.querySelector('.hint'); return !h.hidden && h.textContent === '这是串帖中间一条';`, [X_TL.t2.el])) === true,
    '串帖中段的徽章旁写着"这是串帖中间一条"',
  );
  const xLlmBefore = requests.filter((r) => r.path === '/anthropic/v1/messages' && r.body.includes('X 帖子解读员')).length;
  check(xLlmBefore === 0, '只是显示徽章：没有发给大模型任何东西');
  await b.exec(`document.getElementById(arguments[0]).querySelector('[data-tubemuse="x-context"]').shadowRoot.querySelector('.row button').click(); return true;`, [X_TL.t2.el]);
  const xLines = /** @type {string[]} */ (
    await b.waitFor(
      `const r = document.getElementById(arguments[0]).querySelector('[data-tubemuse="x-context"]').shadowRoot; const ps = [...r.querySelectorAll('.panel p[data-line]')].map((p) => p.textContent); return ps.length === 4 && r.querySelector('.panel p[data-author="found"]') ? ps : false;`,
      { args: [X_TL.t2.el], timeout: 20_000, what: '三行解读结果和第四项作者背景' },
    )
  );
  check(
    xLines[0]?.startsWith('在回应什么：') === true && xLines[1]?.startsWith('梗或背景是什么：') === true && xLines[2]?.startsWith('作者立场是什么：') === true && xLines[1].includes('串帖上文 1 条、下文 1 条'),
    `固定三行，串帖里同一作者相邻的两条一并带上了：${xLines[1]}`,
  );
  // 第四项「作者背景」（DECISIONS §124、§125，默认开着）：三项出来之后联网查作者，只发显示名和 @用户名
  const xAuthorReqs = requests.filter((r) => r.path === '/anthropic/v1/messages' && r.body.includes('X 作者背景核查员'));
  const xAuthorBody = JSON.parse(xAuthorReqs[0]?.body ?? '{}');
  check(
    xLines[3]?.startsWith(`作者背景：@${X_TL.t2.user}——${X_TL.t2.name} 是 Example Lab 的研究员`) === true &&
      xAuthorReqs.length === 1 &&
      xAuthorBody.messages?.[0]?.content === `要核查的 X 账号（JSON）：\n${JSON.stringify({ handle: `@${X_TL.t2.user}`, displayName: X_TL.t2.name })}` &&
      xAuthorBody.tools?.[0]?.max_uses === 3 &&
      xAuthorBody.tools?.[0]?.allowed_callers?.[0] === 'direct' &&
      !xAuthorReqs[0]?.body.includes(String(X_TL.t2.text).slice(0, 8)),
    `第四项"作者背景"：联网搜索（最多 3 次，直接调用），发出去的只有显示名和 @用户名：${xLines[3]?.slice(0, 40)}…`,
  );
  const xAuthorUi = /** @type {{ links: number; rel: boolean; foots: string[] }} */ (
    await b.exec(
      `const r = document.getElementById(arguments[0]).querySelector('[data-tubemuse="x-context"]').shadowRoot; const as = [...r.querySelectorAll('.panel p.src a')]; return { links: as.length, rel: as.every((a) => a.target === '_blank' && a.rel === 'noopener noreferrer' && /^https:/.test(a.href)), foots: [...r.querySelectorAll('.panel p.foot')].map((p) => p.textContent) };`,
      [X_TL.t2.el],
    )
  );
  check(
    xAuthorUi.links === 3 && xAuthorUi.rel && xAuthorUi.foots.length === 2 && xAuthorUi.foots[0]?.startsWith('以上三项：') === true && xAuthorUi.foots[0].includes('没有联网核实') && xAuthorUi.foots[1]?.startsWith('作者背景经联网搜索') === true,
    `来源链接 3 条（新标签页打开），两行小字分开标注：${xAuthorUi.foots[1]}`,
  );
  const xLlm = requests.filter((r) => r.path === '/anthropic/v1/messages' && r.body.includes('X 帖子解读员'));
  check(xLlm.length === 1 && !xLlm[0]?.body.includes('/status/') && !xLlm[0]?.body.includes(X_TL.quote.text.slice(0, 20)), '点一次只发一个请求；不带帖子链接，时间线上别的帖子不发');
  const xBody = JSON.parse(xLlm[0]?.body ?? '{}');
  check(xBody.model === 'claude-opus-5-6' && xBody.output_config?.effort === 'medium', `这一项用自己的模型（DECISIONS §123）：${xBody.model}，第一次思考强度 ${xBody.output_config?.effort}`);
  check(
    (await b.exec(`return window.__nativeClicks === 0 && window.__opened === 0 && window.__logs === 0 && document.querySelectorAll('[data-tubemuse]:not([data-tubemuse="x-context"])').length === 0;`)) === true,
    'X 页面上没点任何原生的东西、没有打开帖子、没往控制台写',
  );
  // 存为 PNG（DECISIONS §139）：Firefox 没有本机翻译，没有译文那一格；真的点一下，图存进下载文件夹
  const saveBefore = downloaded();
  check((await b.exec(`return document.getElementById(arguments[0]).querySelector('[data-tubemuse="x-context"]').shadowRoot.querySelectorAll('[data-save-translation]').length;`, [X_TL.t2.el])) === 0, '「存为 PNG」：Firefox 里没有"带上译文"那一格');
  await b.clickInShadow(`#${X_TL.t2.el} [data-tubemuse="x-context"]`, '[data-save]');
  await b.waitFor(`const n = document.getElementById(arguments[0]).querySelector('[data-tubemuse="x-context"]').shadowRoot.querySelector('[data-save-says]'); return n && n.textContent.startsWith('已交给浏览器保存') ? n.textContent : false;`, { args: [X_TL.t2.el], timeout: 15_000, what: '存为 PNG 的结果' });
  const savedPng = await waitDownload(saveBefore, /^X_.*\.png$/);
  const savedHead = readFileSync(join(downloads, savedPng));
  check(new RegExp(`^X_${X_TL.t2.user}_\\d{12}\\.png$`).test(savedPng) && savedHead.readUInt32BE(16) === 1080 && savedHead.readUInt32BE(20) > 1200, `「存为 PNG」存下了 ${savedPng}：${savedHead.readUInt32BE(16)}×${savedHead.readUInt32BE(20)}`);
  await closeTab(xTl);

  console.log('\n[X 上下文解读（DECISIONS §120）：X 改了标记之后备用认法照样贴得上徽章；设置页「检查 X 页面」说得出每一步认出几张]');
  const xAlt = await openActiveTab(`${MOCK}${X_TL_ALT_PATH}`);
  await b.switchTo(xAlt);
  const altBadges = /** @type {Record<string, string>} */ (
    await b.waitFor(
      `const out = {}; for (const a of document.querySelectorAll('article')) out[a.id] = a.querySelector('[data-tubemuse="x-context"]')?.shadowRoot?.querySelector('.badge')?.textContent ?? ''; return Object.values(out).filter(Boolean).length === arguments[0] ? out : false;`,
      { args: [6], timeout: 15_000, what: '改了标记的时间线上的徽章' },
    )
  );
  check(
    altBadges[X_TL_ALT.noMark.el] === '独立帖' && altBadges[X_TL_ALT.altUserName.el] === '回复' && altBadges[X_TL_ALT.noGroup.el] === '独立帖' && altBadges[X_TL_ALT.plainBar.el] === '回复' && altBadges[X_TL_ALT.everything.el] === '引用' && altBadges[X_TL_ALT.splitBar.el] === '独立帖',
    `卡片、作者栏、操作栏换了标记的六张照样认得出：${Object.values(altBadges).filter(Boolean).join(' / ')}`,
  );
  check(altBadges[X_TL_ALT.ghost.el] === '' && altBadges[X_TL_ALT.lost.el] === '', '认不出作者的、找不到地方放的：没有徽章');
  await b.switchTo(handles.options);
  await b.goto(`${EXT}/options.html`);
  await b.waitFor(`document.querySelector('[data-testid=xcontext-diag]')`, { what: '设置页的「检查 X 页面」' });
  await b.exec(`document.querySelector('[data-testid=xcontext-diag]').click(); return true;`);
  const xDiag = /** @type {{ verdict: string; text: string }} */ (
    await b.waitFor(`const v = document.querySelector('[data-testid=xcontext-diag-verdict]'); const t = document.querySelector('[data-testid=xcontext-diag-text]'); return v && t ? { verdict: v.textContent, text: t.value } : false;`, {
      timeout: 15_000,
      what: '检查结果',
    })
  );
  check(xDiag.verdict.includes('这一页有 6 个徽章') && xDiag.verdict.includes('备用办法'), `Firefox 里「检查 X 页面」给得出结论：${xDiag.verdict}`);
  check(
    xDiag.text.includes('X 的作者栏标记 4 张，帖子链接 2 张') && xDiag.text.includes('操作栏上方 2 张，靠按钮认出的操作栏上方 2 张，卡片内容末尾 2 张') && !xDiag.text.includes(X_TL_ALT.ghost.user) && !xDiag.text.includes('/status/'),
    '明细写出每一步各靠哪种办法认出几张；结果里没有用户名和链接',
  );
  await closeTab(xAlt);

  console.log('\n[X 上下文解读（DECISIONS §121）：真实页面的结构（没有任何 data-testid、没有 <time>）——只凭结构认出卡片]');
  const xBare = await openActiveTab(`${MOCK}${X_TL_BARE_PATH}`);
  await b.switchTo(xBare);
  const bareBadges = /** @type {Record<string, string>} */ (
    await b.waitFor(
      `const out = {}; for (const a of document.querySelectorAll('article')) out[a.id] = a.querySelector('[data-tubemuse="x-context"]')?.shadowRoot?.querySelector('.badge')?.textContent ?? ''; return Object.values(out).filter(Boolean).length === arguments[0] ? out : false;`,
      { args: [Object.keys(X_TL_BARE).length - 1], timeout: 15_000, what: '真实结构的时间线上的徽章' },
    )
  );
  const BK = X_TL_BARE;
  check(
    bareBadges[BK.plain.el] === '独立帖' && bareBadges[BK.photo.el] === '独立帖' && bareBadges[BK.repost.el] === '转帖' && bareBadges[BK.selfRepost.el] === '转帖' && bareBadges[BK.reply.el] === '回复' && bareBadges[BK.t2.el] === '串帖中段' && bareBadges[BK.t3.el] === '串帖续帖' && bareBadges[BK.emojiName.el] === '独立帖',
    `Firefox 里不靠 X 的标记也认得出：${[BK.plain.el, BK.repost.el, BK.reply.el, BK.t2.el].map((k) => bareBadges[k]).join(' / ')}`,
  );
  check([BK.quoteAnchor.el, BK.quoteRole.el, BK.quotePlain.el, BK.quoteNoText.el].every((k) => bareBadges[k] === '引用'), '引用卡片的四种写法都认得出');
  check(bareBadges[BK.stray.el] === '未知' && bareBadges[BK.promoted.el] === '', '作者栏上面有认不出的提示行的标「未知」；没有帖子链接的没有徽章');
  await closeTab(xBare);

  console.log('\n[X 上下文解读（DECISIONS §122）：分组对话——父帖在上、回复紧挨在下，连接线只在父帖那一边，回复不标成独立帖]');
  const xConv = await openActiveTab(`${MOCK}${X_TL_CONV_PATH}`);
  await b.switchTo(xConv);
  const convBadges = /** @type {Record<string, string>} */ (
    await b.waitFor(
      `const out = {}; for (const a of document.querySelectorAll('article')) out[a.id] = a.querySelector('[data-tubemuse="x-context"]')?.shadowRoot?.querySelector('.badge')?.textContent ?? ''; return Object.values(out).filter(Boolean).length === arguments[0] ? out : false;`,
      { args: [Object.keys(X_TL_CONV).length], timeout: 15_000, what: '分组对话的时间线上的徽章' },
    )
  );
  const CV = X_TL_CONV;
  check(convBadges[CV.parent.el] === '独立帖' && convBadges[CV.reply.el] === '回复', `截图里的那一对：父帖「${convBadges[CV.parent.el]}」、紧挨着的回复「${convBadges[CV.reply.el]}」（回复自己的卡片里没有线，靠父帖对出来）`);
  check(
    [CV.pseudoReply, CV.flowReply, CV.borderReply, CV.gradientReply, CV.filledReply, CV.wrapperReply, CV.gapReply, CV.upReply].every((c) => convBadges[c.el] === '回复'),
    `Firefox 里连接线的几种画法都认得出（伪元素、边线、渐变背景、不空的细块、画在卡片外面、两张之间）：${[CV.pseudoReply, CV.flowReply, CV.borderReply, CV.gradientReply, CV.filledReply, CV.wrapperReply, CV.gapReply, CV.upReply].map((c) => convBadges[c.el]).join(' / ')}`,
  );
  check(convBadges[CV.thr1.el] === '独立帖' && convBadges[CV.thr2.el] === '串帖中段' && convBadges[CV.thr3.el] === '串帖续帖' && convBadges[CV.mixOwn2.el] === '串帖中段', '同一作者的串帖：中间的是串帖中段，最后一条是串帖续帖');
  const kolChips = /** @type {string[]} */ (await b.exec(`return arguments[0].map((id) => [...document.getElementById(id).querySelector('[data-tubemuse="x-context"]').shadowRoot.querySelectorAll('.badge')].map((x) => x.textContent).join(' + '));`, [[CV.kol1.el, CV.kol2.el, CV.kol3.el]]));
  check(kolChips.join(' / ') === '引用 / 串帖中段 + 引用 / 串帖续帖 + 引用', `同一作者连排三条、每条各引用别人一条（DECISIONS §132）：${kolChips.join(' / ')}`);
  check(
    convBadges[CV.talkRoot.el] === '引用' && convBadges[CV.talkMiddle.el] === '回复' && convBadges[CV.talkLast.el] === '回复' && convBadges[CV.spanMiddle.el] === '回复' && convBadges[CV.mixOwn1.el] === '回复' && convBadges[CV.hidOwn1.el] === '回复',
    '对话组中间别人的回复、上面那条认不出是谁发的（DECISIONS §130）：上下都连着也是「回复」，不是「串帖中段」',
  );
  check(convBadges[CV.soloA.el] === '独立帖' && convBadges[CV.soloB.el] === '独立帖' && convBadges[CV.farReply.el] === '独立帖' && convBadges[CV.tail.el] === '独立帖' && convBadges[CV.ring.el] === '独立帖', '普通的独立帖、隔着"显示更多回复"的那一张、头像外面套着一圈渐变色的边的：仍是独立帖');
  check(convBadges[CV.svgReply.el] === '未知' && convBadges[CV.svgAbove.el] === '未知' && convBadges[CV.noFaceReply.el] === '未知', '看不出有没有连接线的（认不出的画法、上一张没有头像）：标「未知」，不标「独立帖」');
  await b.exec(`window.__drawLate(); return true;`);
  await b.waitFor(`return document.getElementById(arguments[0]).querySelector('[data-tubemuse="x-context"]')?.shadowRoot?.querySelector('.badge')?.textContent === '回复';`, { args: [CV.lateReply.el], timeout: 15_000, what: '连接线后画出来之后改成「回复」' });
  check(true, '连接线后画出来（画在卡片外面）：下面那张从「独立帖」改成「回复」');
  await closeTab(xConv);

  console.log('\n[隐藏广告帖（DECISIONS §131）：两条都满足的广告整张折叠；只满足一条的、名字和正文里写着"广告"的不藏]');
  const xAdsTab = await openActiveTab(`${MOCK}${X_ADS_PATH}`);
  await b.switchTo(xAdsTab);
  await b.waitFor(`return document.getElementById(arguments[0])?.getBoundingClientRect().height === 0;`, { args: [X_ADS_HIDE.zh.el], timeout: 15_000, what: '广告帖折叠' });
  const adHeights = /** @type {Record<string, number>} */ (
    await b.exec(`const out = {}; for (const a of document.querySelectorAll('article[id]')) out[a.id] = Math.round(a.getBoundingClientRect().height); return out;`)
  );
  const adIds = new Set(Object.values(X_ADS_HIDE).map((c) => c.el));
  check(Object.entries(adHeights).every(([id, h]) => (adIds.has(id) ? h === 0 : h > 100)) && (adHeights[X_ADS_KEEP.named.el] ?? 0) > 100, `Firefox 里广告藏了、别的都在：${JSON.stringify(adHeights)}`);
  await closeTab(xAdsTab);

  console.log('\n[X 帖子页（DECISIONS §133）：主帖、直接回复、楼主接着写的、对话组各有徽章；回复区里的广告藏了]');
  const xPostTab = await openActiveTab(`${MOCK}${X_POST_PATHS.a}`);
  await b.switchTo(xPostTab);
  const PA = X_POST_A;
  // 虚拟列表只装眼前的几张：标签页的高度不够时，靠下的几张不在页面上，只核对开头的
  const postBadges = /** @type {Record<string, string>} */ (
    await b.waitFor(
      `const out = {}; for (const a of document.querySelectorAll('article[id]')) out[a.id] = [...(a.querySelector('[data-tubemuse="x-context"]')?.shadowRoot?.querySelectorAll('.badge') ?? [])].map((x) => x.textContent).join('+'); return arguments[0].every((id) => out[id]) && document.getElementById(arguments[1])?.getBoundingClientRect().height === 0 ? out : false;`,
      { args: [[PA.parent.el, PA.main.el, PA.r1.el, PA.g1.el, PA.g2.el], PA.ad.el], timeout: 15_000, what: '帖子页上的徽章，广告折叠' },
    )
  );
  check(
    postBadges[PA.parent.el] === '引用' && postBadges[PA.main.el] === '回复' && postBadges[PA.r1.el] === '回复' && postBadges[PA.g1.el] === '回复' && postBadges[PA.g2.el] === '回复',
    `Firefox 里帖子页的原帖 / 主帖 / 直接回复 / 对话组：${[PA.parent, PA.main, PA.r1, PA.g1, PA.g2].map((c) => postBadges[c.el]).join(' / ')}；广告藏了`,
  );
  await closeTab(xPostTab);

  console.log('\n[X 悬停翻译（DECISIONS §134、§142）：Firefox 没有本机翻译接口——默认不发请求，停上去说明怎么打开「用大模型译」]');
  const xTrAsks = () => requests.filter((r) => r.path === '/anthropic/v1/messages' && r.body.includes('X 帖子翻译员'));
  /** 等某一条卡片上的浮层里出现某样东西，返回浮层的样子 */
  const xTrTipOf = (/** @type {string} */ el, /** @type {string} */ css) =>
    b.waitFor(
      `const t = document.getElementById(arguments[0])?.querySelector('[data-tubemuse="x-context"]')?.shadowRoot?.querySelector('.tip'); if (!t?.querySelector(arguments[1])) return false;
       return { text: t.textContent, body: [...t.querySelectorAll('.body')].map((x) => x.textContent), marks: [...t.querySelectorAll('.body mark')].map((x) => x.textContent), foot: t.querySelector('[data-tip-foot]')?.textContent ?? '', buttons: [...t.querySelectorAll('.terms button')].map((x) => x.textContent), html: t.querySelectorAll('i').length };`,
      { args: [el, css], timeout: 10_000, what: `${el} 的浮层里的 ${css}` },
    );
  /** 绿框（DECISIONS §147）：和 Chrome 版一样 */
  const xTrFramed = async (/** @type {string} */ el, /** @type {string} */ state) => {
    const f = await b.exec(`return (${xTipFrame})(document.getElementById(arguments[0]).querySelector('[data-tubemuse="x-context"]').shadowRoot.querySelector('.tip'));`, [el]);
    check(xTipFrameOk(f), `绿框（${state}）：${JSON.stringify(f)}`);
  };
  const xTrTab = await openActiveTab(`${MOCK}${X_TR_PATH}`);
  await b.switchTo(xTrTab);
  await b.waitFor(`return !!document.getElementById(arguments[0])?.querySelector('[data-tubemuse="x-context"]')?.shadowRoot?.querySelector('.badge')?.textContent;`, { args: [X_TR.en.el], timeout: 15_000, what: '卡片上的徽章' });
  await b.hover(`#${X_TR.en.el} .text`);
  const xTrOff = await xTrTipOf(X_TR.en.el, '[data-tip-problem="llm_off"]');
  check(xTrOff.text.includes('用大模型译') && xTrOff.text.includes('去设置页') && !xTrOff.body.length, `浮层照实说明：${xTrOff.text}`);
  await xTrFramed(X_TR.en.el, '「用大模型译」没打开');
  check(xTrAsks().length === 0, '「用大模型译」没打开：一个请求都没发');
  await closeTab(xTrTab);

  await b.switchTo(handles.options);
  await b.goto(`${EXT}/options.html`);
  await b.waitFor(`document.querySelector('[data-testid=xtranslate-llm]') && document.querySelector('[data-testid=xglossary-row]')`, { what: '设置页的「用大模型译」' });
  const xTrUi = await b.exec(`const q = (id) => document.querySelector('[data-testid=' + id + ']'); return { on: q('xtranslate-llm').checked, note: q('xtranslate-llm-note').textContent, terms: document.querySelectorAll('[data-testid=xglossary-row]').length, sync: q('xglossary-sync').textContent, tier: !!q('tier-xTranslate') };`);
  check(xTrUi.on === false && xTrUi.note.includes('claude-haiku-5-5') && xTrUi.note.includes('$0.000') && !xTrUi.tier, `默认关，写明发给谁、大约多少钱：${xTrUi.note.slice(0, 160)}…`);
  check(xTrUi.terms > 20 && xTrUi.sync.includes('Firefox 版不用浏览器自带的同步') && xTrUi.sync.includes('跨浏览器同步'), `术语表在 Firefox 上也有（${xTrUi.terms} 条），写明怎么和 Chrome 用同一张表`);

  console.log('\n[术语表（DECISIONS §144、§145）：创建和更新时间、总条数、序号，和 Chrome 版一样]');
  const xgSeen = () =>
    b.exec(
      `const all = (s, from = document) => [...from.querySelectorAll('[data-testid=' + s + ']')]; const cells = (line) => [...line.children].map((e) => Math.round(e.getBoundingClientRect().left)).join();
       const rows = all('xglossary-row'); const list = all('xglossary-list')[0]; const day = (w) => { const r = rows.find((x) => x.dataset.source === w); return r ? [...all('xglossary-times', r)[0].children].map((x) => x.textContent).join(' ') : null; };
       return { title: all('xglossary-count')[0].textContent, rows: rows.length, no: rows.map((r) => all('xglossary-no', r)[0].textContent).join(), days: Object.fromEntries(['LLM', 'zeta loop', 'yota loop'].map((w) => [w, day(w)])), today: new Date().toLocaleDateString('sv-SE'), past: new Date(Date.now() - 3 * 86400000).toLocaleDateString('sv-SE'),
         aligned: rows.every((r) => cells(r) === cells(all('xglossary-head')[0])), wide: list.scrollWidth - list.clientWidth, tall: Math.max(...rows.map((r) => r.getBoundingClientRect().height)) };`,
    );
  const xgCounts = (/** @type {any} */ s, /** @type {number} */ want) => s.rows === want && s.title === `共 ${want} 条` && s.no === Array.from({ length: want }, (_, i) => i + 1).join();
  const xgFirst = await xgSeen();
  check(xgCounts(xgFirst, xTrUi.terms) && xgFirst.days.LLM === '', `总条数、序号和表对得上，没动过的预置不写时间：${xgFirst.title}`);
  await b.type('[data-testid=xglossary-source]', 'zeta loop');
  await b.type('[data-testid=xglossary-target]', '泽塔');
  await tap('[data-testid=xglossary-add]');
  await b.waitFor(`document.querySelector('[data-testid=xglossary-row][data-source="zeta loop"]')`, { what: '新加的一条' });
  // 以前的版本存的一条：只有改动时间
  await b.run(`const { xGlossary } = await browser.storage.local.get('xGlossary'); xGlossary.items['zh|yota loop'] = { source: 'yota loop', to: 'zh', state: 'set', target: '约塔', at: Date.now() - 3 * 86400000 }; await browser.storage.local.set({ xGlossary });`);
  await b.waitFor(`document.querySelector('[data-testid=xglossary-row][data-source="yota loop"]')`, { what: '以前存的一条' });
  const xgBoth = await xgSeen();
  check(
    xgCounts(xgBoth, xTrUi.terms + 2) && xgBoth.days['zeta loop'] === `创建 ${xgBoth.today} 更新 ${xgBoth.today}` && xgBoth.days['yota loop'] === `创建 ${xgBoth.past} 更新 ${xgBoth.past}`,
    `加了两条：${xgBoth.title}；新加的 ${xgBoth.days['zeta loop']}，以前的用改动时间补上 ${xgBoth.days['yota loop']}`,
  );
  check(xgBoth.aligned && xgBoth.wide === 0 && xgBoth.tall <= 40, `每一行和列名对齐，不横向溢出：行高 ${xgBoth.tall}`);
  console.log('\n[术语表（DECISIONS §151）：点列名排序，和 Chrome 版一样]');
  const xgOrder = () =>
    b.exec(
      `const dir = (by) => document.querySelector('[data-testid=xglossary-sort-' + by + ']').dataset.dir ?? ''; const rows = [...document.querySelectorAll('[data-testid=xglossary-row]')]; const own = rows.filter((r) => r.dataset.origin !== 'seed').length;
       return { dir: dir('source') + '/' + dir('updated'), own: rows.slice(0, own).map((r) => r.dataset.source).join(), last: rows.slice(own).every((r) => r.dataset.origin === 'seed'), no: rows.map((r) => r.querySelector('[data-testid=xglossary-no]').textContent).join(), at: document.activeElement?.getAttribute('aria-label') };`,
    );
  const xgSorted = async (/** @type {string} */ msg, /** @type {string} */ dir, /** @type {string} */ own) => {
    const got = await xgOrder();
    check(got.dir === dir && got.own === own && got.last && got.no === xgBoth.no, `${msg}：${got.own}，没动过的预置在最后，序号从 1 数起`);
  };
  await xgSorted('打开时：原文词 A–Z', 'asc/', 'yota loop,zeta loop');
  await tap('[data-testid=xglossary-sort-source]');
  await xgSorted('点一下原文词：Z–A', 'desc/', 'zeta loop,yota loop');
  await tap('[data-testid=xglossary-sort-updated]');
  await tap('[data-testid=xglossary-sort-updated]');
  await xgSorted('点两下创建、更新：最早改的在前', '/asc', 'yota loop,zeta loop');
  await tap('[data-testid=xglossary-sort-updated]');
  await xgSorted('再点一下：最近改的在前', '/desc', 'zeta loop,yota loop');
  // 后台标签页里按 Tab 光标不会走，先切到前台。\uE004 就是 Tab：改完一格走到「删除」上，光标还在这一行
  await b.switchTo(handles.options, true);
  await b.type('[data-testid=xglossary-row][data-source="yota loop"] input:nth-of-type(2)', '改\uE004', false);
  await b.waitFor(`document.querySelector('[data-testid=xglossary-row][data-source="yota loop"] [data-testid=xglossary-updated]')?.textContent.includes('${xgBoth.today}')`, { what: '改过的一条存好' });
  await xgSorted('改完一格、光标还在表里：那一行不跑', '/desc', 'zeta loop,yota loop');
  const xgAt = (await xgOrder()).at;
  check(xgAt === '删除 yota loop', `光标没丢：${xgAt}`);
  await b.exec(`document.querySelector('[data-testid=xglossary-source]').focus(); return true;`);
  await b.waitFor(`document.querySelector('[data-testid=xglossary-row]').dataset.source === 'yota loop'`, { what: '光标离开后刚改的排到最前面' });
  check((await b.exec(`return document.querySelector('[data-testid=xglossary-row] input:nth-of-type(2)').value;`)) === '约塔改', '填的字都在');
  await tap('[data-testid=xglossary-sort-source]');

  console.log('\n[术语表（DECISIONS §152）：格子里打到一半的字，表怎么刷新都不丢，和 Chrome 版一样]');
  const xgCell = (/** @type {string} */ word, /** @type {number} */ n) => `[data-testid=xglossary-row][data-source="${word}"] input:nth-of-type(${n})`;
  const xgValue = (/** @type {string} */ css) => b.exec(`return document.querySelector(arguments[0])?.value ?? null;`, [css]);
  const xgElsewhere = (/** @type {string} */ word, /** @type {string} */ code) =>
    b.run(`const { xGlossary } = await browser.storage.local.get('xGlossary'); const r = xGlossary.items['zh|' + args[0]]; r.at = Date.now(); ${code}; xGlossary.rev++; await browser.storage.local.set({ xGlossary }); await new Promise((done) => setTimeout(done, 400));`, [word]);
  await b.type(xgCell('yota loop', 2), '一半', false);
  await xgElsewhere('zeta loop', `r.target = '远端泽塔'`);
  check((await xgValue(xgCell('zeta loop', 2))) === '远端泽塔' && (await xgValue(xgCell('yota loop', 2))) === '约塔改一半', `别的词同步过来、表刷新了：打到一半的字还在：${await xgValue(xgCell('yota loop', 2))}`);
  await xgElsewhere('yota loop', `r.state = 'gone'; delete r.target; delete r.updated`);
  check((await b.exec(`return document.querySelector('[data-testid=xglossary-row][data-source="yota loop"]')?.dataset.origin;`)) === 'gone' && (await xgValue(xgCell('yota loop', 2))) === '约塔改一半', '正在改的这一条在别处删了：那一行先留着');
  await b.type(xgCell('yota loop', 2), '了\uE004', false);
  await b.waitFor(`document.querySelector('[data-testid=xglossary-row][data-source="yota loop"]')?.dataset.origin === 'own'`, { what: '改完照样存下' });
  check((await xgValue(xgCell('yota loop', 2))) === '约塔改一半了', '改完照样存下，字都在');
  // 改了原文词按 Tab：光标到译法那一格，接着打
  await b.type(xgCell('zeta loop', 1), ' two\uE004', false);
  await b.waitFor(`document.querySelector('${xgCell('zeta loop two', 2)}') === document.activeElement`, { what: '改了原文词，光标还在同一行的译法里' });
  await b.type(xgCell('zeta loop two', 2), '二\uE004', false);
  await b.waitFor(`document.querySelector('${xgCell('zeta loop two', 2)}')?.value.endsWith('二')`, { what: '接着打的译法' });
  // Tab 过去时那一格整个选中，打的字换掉原来的译法
  const xgTwo = await b.run(`await new Promise((done) => setTimeout(done, 400)); return (await browser.storage.local.get('xGlossary')).xGlossary.items['zh|zeta loop two']?.target;`);
  check(xgTwo === '二', `改了原文词接着打译法：存下来了：${xgTwo}`);
  await b.run(`await browser.storage.local.remove('xGlossary');`);
  await b.waitFor(`document.querySelectorAll('[data-testid=xglossary-row]').length === ${xTrUi.terms}`, { what: '测试加的两条收走' });

  console.log('\n[跨浏览器同步（DECISIONS §146）：Firefox 里开启 → 收到 Comet 传上去的、自己的也传上去；删除留记号；断开]');
  const cloudVideo = (/** @type {string} */ bvid) => ({ bvid, title: `同步测试 ${bvid}`, url: `https://www.bilibili.com/video/${bvid}`, savedAt: 1_760_000_000_000, tags: [] });
  putDriveFile('anna', 'tubemuse-sync.bili.comet1.json', {
    app: 'TubeMuse', kind: 'cloud-sync', format: 1, collection: 'bili', device: 'comet1', label: 'Comet', nonce: 'n1', at: 1_760_000_000_000,
    doc: { ctx: { comet1: 1 }, cells: { 'video/BV1xx411c7mD': [{ v: cloudVideo('BV1xx411c7mD'), d: ['comet1', 1], t: 1_760_000_000_000 }] } },
  });
  // 「文章」的收藏（DECISIONS §158）：Comet 上收藏的一条 HN
  const cloudHn = { id: 'hn-48100009', hnId: '48100009', title: 'Synced from Comet', titleZh: '从 Comet 同步来的', url: 'https://example.org/synced', site: 'example.org', points: 12, score: 8, reason: '同步测试的理由', savedAt: 1_760_000_000_000, tags: [] };
  putDriveFile('anna', 'tubemuse-sync.articles.comet1.json', {
    app: 'TubeMuse', kind: 'cloud-sync', format: 1, collection: 'articles', device: 'comet1', label: 'Comet', nonce: 'n2', at: 1_760_000_000_000,
    doc: { ctx: { comet1: 1 }, cells: { [`article/${cloudHn.id}`]: [{ v: cloudHn, d: ['comet1', 1], t: 1_760_000_000_000 }] } },
  });
  // 学习包（DECISIONS §165）：Comet 上做好的一份，内容单独一个文件
  const cloudPack = { ...studyPackSample(), videoId: 'cometStudy1' };
  const cloudRev = studyPackRev(cloudPack);
  putDriveFile('anna', `tubemuse-study.cometStudy1.${cloudRev}.json`, { app: 'TubeMuse', kind: 'study-pack', format: 1, pack: cloudPack });
  putDriveFile('anna', 'tubemuse-sync.study.comet1.json', {
    app: 'TubeMuse', kind: 'cloud-sync', format: 1, collection: 'study', device: 'comet1', label: 'Comet', nonce: 'n3', at: 1_760_000_000_000,
    doc: { ctx: { comet1: 1 }, cells: { 'pack/cometStudy1': [{ v: { rev: cloudRev, title: cloudPack.title, channel: cloudPack.channel, createdAt: cloudPack.createdAt, model: cloudPack.model, terms: 1 }, d: ['comet1', 1], t: cloudPack.createdAt }] } },
  });
  const articlesBefore = await b.run(`return (await browser.storage.local.get('emailSaved')).emailSaved ?? null;`);
  const cloudBefore = await b.run(`return (await browser.storage.local.get('bili')).bili ?? null;`);
  await b.run(`await browser.storage.local.set({ bili: { videos: { [args[0].bvid]: args[0] } } });`, [cloudVideo('BV1GJ411x7h7')]);
  check((await b.exec(`return document.querySelectorAll('.options > .top button').length;`)) === 0, '设置页标题栏里没有「立即同步」了（DECISIONS §156）');
  await b.switchTo(handles.panel);
  await b.waitFor(`document.querySelector('[data-testid=today]')`, { what: '侧边栏页面画好' });
  check(!(await b.exec(`return !!document.querySelector('[data-testid=sync-now]');`)), '没开启同步时，侧边栏顶上没有「立即同步」和时间');
  await b.switchTo(handles.options);
  await tap('[data-testid=cloud-enable]');
  await b.waitFor(`document.querySelector('[data-testid=cloud-status]').textContent === '已同步'`, { timeout: 30_000, what: '同步状态变成"已同步"' });
  const cloudHave = () => b.run(`return Object.keys((await browser.storage.local.get('bili')).bili.videos).sort();`);
  const ffPacks = await b.run(`const all = await browser.storage.local.get(null); return { got: all['studyPack:cometStudy1'], ids: Object.entries(all.studyIndex ?? {}).filter(([, e]) => e.rev && e.rev === e.here).map(([id]) => id).sort() };`);
  check(studyPackRev(ffPacks.got) === cloudRev, 'Comet 上做好的学习包收到了，内容一模一样');
  const ffUp = driveFiles('anna').filter((f) => f.name.startsWith(`tubemuse-study.${STUDY_VIDEO.id}.`));
  check(ffUp.length === 1 && studyPackRev(JSON.parse(ffUp[0]?.text ?? '{}').pack) === ffUp[0]?.name.split('.')[2] && ffPacks.ids.join() === [STUDY_VIDEO.id, 'cometStudy1'].sort().join(), `Firefox 里做好的学习包也传上去了，单独一个文件：${ffUp.map((f) => f.name).join()}`);
  const cloudUi = await b.exec(`const q = (id) => document.querySelector('[data-testid=' + id + ']')?.textContent ?? ''; return { account: q('cloud-account'), ok: q('cloud-last-ok'), browsers: q('cloud-browsers') };`);
  check(JSON.stringify(await cloudHave()) === JSON.stringify(['BV1GJ411x7h7', 'BV1xx411c7mD']), 'Comet 传上去的收到了，自己的也在');
  check(cloudUi.account === 'anna@example.com' && !cloudUi.ok.includes('还没有') && cloudUi.browsers.includes('Comet'), `写明账号、最近成功时间、一起同步的浏览器：${JSON.stringify(cloudUi)}`);
  // 侧边栏顶上的「立即同步」和最后同步时间（DECISIONS §156）：点了真的同步一次，时间不用重开就变
  const okAt = () => b.run(`return (await browser.storage.local.get('cloudSync')).cloudSync.lastOkAt;`);
  const okOld = (await okAt()) - 86_400_000;
  await b.run(`const { cloudSync } = await browser.storage.local.get('cloudSync'); await browser.storage.local.set({ cloudSync: { ...cloudSync, lastOkAt: args[0] } });`, [okOld]);
  await b.switchTo(handles.panel);
  const atSide = `const d = new Date(arguments[0]); const two = (n) => String(n).padStart(2, '0'); const want = d.getFullYear() + '/' + two(d.getMonth() + 1) + '/' + two(d.getDate()) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes()); return document.querySelector('[data-testid=sync-now-at]')?.textContent === want && want;`;
  const sideOld = await b.waitFor(atSide, { args: [okOld], what: '侧边栏顶上写着存下的最后同步时间' });
  await tap('[data-testid=sync-now-btn]');
  await b.waitFor(`document.querySelector('[data-testid=sync-now-btn]').textContent === '已同步'`, { timeout: 30_000, what: '侧边栏顶上的按钮写一下"已同步"' });
  const okNew = await okAt();
  const sideNew = await b.waitFor(atSide, { args: [okNew], what: '侧边栏顶上的时间跟着变' });
  check(okNew > okOld && sideNew !== sideOld, `侧边栏顶上的「立即同步」：同步了一次，时间从 ${sideOld} 变成 ${sideNew}，没有重开`);
  await b.waitFor(`document.querySelector('[data-testid=sync-now-btn]').textContent === '立即同步'`, { what: '过一会儿变回"立即同步"' });
  await b.switchTo(handles.options);
  const cloudMine = () => driveFiles('anna').filter((f) => f.name.startsWith('tubemuse-sync.bili.') && !f.name.includes('comet1')).map((f) => JSON.parse(f.text));
  check(cloudMine().length === 1 && cloudMine()[0].label === 'Firefox' && !!cloudMine()[0].doc.cells['video/BV1GJ411x7h7'], '自己的那份传成了单独一个文件，署名 Firefox');
  await b.run(`await browser.storage.local.set({ bili: { videos: { [args[0].bvid]: args[0] } } });`, [cloudVideo('BV1GJ411x7h7')]);
  for (const end = Date.now() + 20_000; Date.now() < end && cloudMine()[0].doc.cells['video/BV1xx411c7mD'][0].v !== null; ) await sleep(200);
  check(cloudMine()[0].doc.cells['video/BV1xx411c7mD'][0].v === null && (await cloudHave()).length === 1, '在 Firefox 里删掉的，几秒后自动传上去、留着"删了"的记号');
  await b.switchTo(handles.panel);
  // 历史学习包（DECISIONS §167）：Comet 上做好的自动出现；在这里删掉，几秒后传上去、云端的内容也收走
  await tapText('字幕', '[role=tab]');
  await b.waitFor(`document.querySelector('[data-testid=subs-mode-study]')`, { what: '「字幕」页画好' });
  await tap('[data-testid=subs-mode-study]');
  const ffCloudRow = `document.querySelector('[data-testid=study-history-row][data-video-id=cometStudy1]')`;
  await b.waitFor(`${ffCloudRow}?.textContent.includes('已同步')`, { timeout: 15_000, what: 'Comet 上做好的学习包出现在历史里，写着已同步' });
  await b.exec(`${ffCloudRow}.querySelector('[data-testid=study-history-delete]').click(); return true;`);
  await b.waitFor(`${ffCloudRow}.querySelector('[data-testid=study-history-ask]')?.textContent.includes('别的浏览器里的也会一起删掉')`, { what: '删除前写明别的浏览器里的也会删' });
  await b.exec(`${ffCloudRow}.querySelector('[data-testid=study-history-delete-ok]').click(); return true;`);
  await b.waitFor(`!${ffCloudRow}`, { what: '删掉后历史里没有了' });
  check(!(await b.run(`const all = await browser.storage.local.get(null); return 'studyPack:cometStudy1' in all || 'cometStudy1' in all.studyIndex;`)), '历史里删掉：内容和目录都没有了');
  const ffCloudFiles = () => driveFiles('anna').filter((f) => f.name.startsWith('tubemuse-study.cometStudy1.'));
  for (const end = Date.now() + 20_000; Date.now() < end && ffCloudFiles().length; ) await sleep(200);
  check(ffCloudFiles().length === 0, '几秒后云端的内容也收走了');
  await tap('[data-testid=subs-mode-show]');
  await tapText('文章', '[role=tab]');
  await b.waitFor(`document.querySelector('[data-testid=email-mode-saved]')`, { what: '「文章」页画好' });
  await tap('[data-testid=email-mode-saved]');
  const cloudRow = `[...document.querySelectorAll('[data-testid=email-saved-item]')].find((e) => e.textContent.includes('Synced from Comet'))`;
  await b.waitFor(`!!(${cloudRow})`, { what: 'Comet 上收藏的文章出现在「文章」的收藏里' });
  const cloudShown = String(await b.exec(`const e = ${cloudRow}; return e.textContent + ' ' + e.querySelector('a.xhs-title').href;`));
  check(['从 Comet 同步来的', '8', '同步测试的理由', 'Hacker News', 'https://example.org/synced'].every((s) => cloudShown.includes(s)), `Comet 上收藏的文章收到了，译名、分数、理由、来源、链接都在：${cloudShown}`);
  await b.exec(`(${cloudRow}).querySelector('[data-testid=email-remove]').click();`);
  const articlesMine = () => driveFiles('anna').filter((f) => f.name.startsWith('tubemuse-sync.articles.') && !f.name.includes('comet1')).map((f) => JSON.parse(f.text));
  for (const end = Date.now() + 20_000; Date.now() < end && articlesMine()[0]?.doc.cells[`article/${cloudHn.id}`]?.[0]?.v !== null; ) await sleep(200);
  check(articlesMine()[0]?.doc.cells[`article/${cloudHn.id}`]?.[0]?.v === null, '在 Firefox 里移出收藏，几秒后自动传上去、留着"删了"的记号');
  await tap('[data-testid=email-mode-mail]');
  await b.switchTo(handles.options);
  await tap('[data-testid=cloud-disable]');
  await b.waitFor(`document.querySelector('[data-testid=cloud-status]').textContent === '没有开启'`, { what: '断开同步' });
  await b.run(`if (args[0]) await browser.storage.local.set({ bili: args[0] }); else await browser.storage.local.remove('bili');`, [cloudBefore]);
  await b.run(`if (args[0]) await browser.storage.local.set({ emailSaved: args[0] }); else await browser.storage.local.remove('emailSaved');`, [articlesBefore]);

  await tap('[data-testid=xtranslate-llm]');
  await b.waitFor(`document.querySelector('[data-testid=xtranslate-llm]').checked && document.querySelector('[data-testid=tier-xTranslate]')`, { what: '打开之后，"1. 大模型"里多了这一项' });
  check((await b.exec(`return !!document.querySelector('[data-testid=xtranslate-llm-key]')`)) === false, '填过 Key：不提示没填');

  console.log('\n[X 悬停翻译：打开「用大模型译」之后——一条帖子一次请求，术语、底色、花费都有；再停不重发]');
  const xTgTab = await openActiveTab(`${MOCK}${X_TG_PATH}`);
  await b.switchTo(xTgTab);
  await b.waitFor(`return !!document.getElementById(arguments[0])?.querySelector('[data-tubemuse="x-context"]')?.shadowRoot?.querySelector('.badge')?.textContent;`, { args: [X_TG.llm.el], timeout: 15_000, what: '卡片上的徽章' });
  await b.hover(`#${X_TG.llm.el} .text`);
  const xTgTip = await xTrTipOf(X_TG.llm.el, '[data-tip-foot]');
  check(xTgTip.body.length === 1 && xTgTip.body[0].startsWith('<i>大模型</i>译的正文') && xTgTip.html === 0, `译文当文字写入：${xTgTip.body[0]}`);
  // 假大模型没有写出任何一个译法：一个词留着标签，一个词丢了标签只剩原词（§143）
  check(xTgTip.marks.join('、') === '大语言模型、智能体' && xTgTip.foot.includes('按术语表：LLM') && !xTgTip.foot.includes('没换成'), `术语由程序换上、有底色：${xTgTip.marks.join('、')}`);
  check(!/<\/?t\d|LLM|agents/.test(xTgTip.body[0]), '译文里没有标签，也没有剩下没换的原词');
  check(xTgTip.foot.includes('大模型 claude-haiku-5-5 译的，$0.0') && !xTgTip.foot.includes('本机'), `写明是谁译的、花了多少：${xTgTip.foot}`);
  check(xTgTip.buttons.join('/') === '加术语/现有术语', `按钮：${xTgTip.buttons.join(' / ')}`);
  await xTrFramed(X_TG.llm.el, '大模型译好了');
  check(xTrAsks().length === 1 && !xTrAsks()[0].body.includes(X_TG.llm.user) && !xTrAsks()[0].body.includes(X_TG.llm.id), '只发了一次；不带作者、帖子 ID');
  // 移到别的卡片上再回来：同一条用存着的
  await b.hover(`#${X_TG.broken.el} .text`);
  await xTrTipOf(X_TG.broken.el, '[data-tip-foot]');
  await b.hover(`#${X_TG.llm.el} .text`);
  await xTrTipOf(X_TG.llm.el, '[data-tip-foot]');
  check(xTrAsks().length === 2, `再停上来不重发：两条帖子一共 ${xTrAsks().length} 次`);
  const xTgBefore = await b.handles();
  await b.clickInShadow(`#${X_TG.llm.el} [data-tubemuse="x-context"]`, '.tip .terms button:nth-child(2)');
  let xTerms = '';
  for (const until = Date.now() + 10_000; !xTerms && Date.now() < until; await sleep(200)) xTerms = (await b.handles()).find((h) => !xTgBefore.includes(h)) ?? '';
  check(!!xTerms, '点「现有术语」开了一个新标签页');
  if (xTerms) {
    await b.switchTo(xTerms);
    const at = await b.waitFor(`const f = document.activeElement?.dataset?.testid; return f === 'xglossary-source' ? { hash: location.hash, focus: f } : false;`, { timeout: 10_000, what: '光标在术语表的"原文词"' });
    check(at.hash === '#x-glossary-open', `停在术语表的添加行：${at.hash}`);
    await closeTab(xTerms);
  }
  await closeTab(xTgTab);

  console.log('\n[X 悬停翻译的浮层（DECISIONS §149）：比屏幕还长的滚动着看；点「加术语」表单直接在眼前，不跳回开头，存好重译也是]');
  await b.switchTo(handles.options);
  const xTfTerms = await b.run(`return (await browser.storage.local.get('xGlossary')).xGlossary;`);
  const xTfTab = await openActiveTab(`${MOCK}${X_TF_PATH}`);
  await b.switchTo(xTfTab);
  const xTfHost = `#${X_TF.huge.el} [data-tubemuse="x-context"]`;
  await b.waitFor(`return !!document.querySelector(arguments[0])?.shadowRoot?.querySelector('.badge')?.textContent;`, { args: [xTfHost], timeout: 15_000, what: '卡片上的徽章' });
  const xTfSpot = () => b.exec(`return (${xTipSpot})(document.querySelector(arguments[0]).shadowRoot.querySelector('.tip'));`, [xTfHost]);
  await b.hover(`#${X_TF.long.el} .text`);
  await xTrTipOf(X_TF.long.el, '[data-tip-foot]');
  const xTfLong = await b.exec(`return (${xTipSpot})(document.getElementById(arguments[0]).querySelector('[data-tubemuse="x-context"]').shadowRoot.querySelector('.tip'));`, [X_TF.long.el]);
  check(xTfLong.hidden === 0 && xTfLong.onScreen && xTfLong.offText, `放得下的：全文露着，不滚动：${JSON.stringify(xTfLong)}`);
  await b.exec(`window.scrollTo(0, document.getElementById(arguments[0]).getBoundingClientRect().top + scrollY - 40);`, [X_TF.huge.el]);
  await sleep(500);
  await b.hover(`#${X_TF.huge.el} .text`);
  await xTrTipOf(X_TF.huge.el, '[data-tip-foot]');
  const xTfHuge = await xTfSpot();
  check(xTfHuge.hidden > 0 && xTfHuge.height === xTfHuge.view - 16 && xTfHuge.onScreen, `比屏幕还长的：高度用满：${JSON.stringify(xTfHuge)}`);
  await b.clickInShadow(xTfHost, '.tip .terms button:nth-child(1)');
  await xTrTipOf(X_TF.huge.el, '[data-tip-term]');
  const xTfForm = await xTfSpot();
  check(xTfForm.form && xTfForm.focus === '例如 LLM' && xTfForm.scrolled > xTfHuge.hidden / 2, `表单整个露着，光标在"原文词"，没跳回开头：${JSON.stringify(xTfForm)}`);
  await b.screenshot(join(shots, '05c-x-tip-form.png'));
  await b.exec(`const [s, t] = document.querySelector(arguments[0]).shadowRoot.querySelectorAll('[data-tip-term] input'); s.value = 'substrate'; t.value = '底座';`, [xTfHost]);
  await b.clickInShadow(xTfHost, '[data-tip-save]');
  await xTrTipOf(X_TF.huge.el, '.body mark');
  const xTfSaved = await xTfSpot();
  check(!xTfSaved.form && xTfSaved.scrolled > xTfSaved.hidden / 2, `存好重译：停在刚才看的地方：${JSON.stringify(xTfSaved)}`);

  console.log('\n[X 悬停翻译「加术语」（DECISIONS §150）：一次填几条——合格的存上、只重译一次；没存上的留着写明原因]');
  await b.exec(`window.scrollTo(0, 0);`);
  await sleep(500);
  await b.hover(`#${X_TF.long.el} .text`);
  await xTrTipOf(X_TF.long.el, '[data-tip-foot]');
  const xTmHost = `#${X_TF.long.el} [data-tubemuse="x-context"]`;
  await b.clickInShadow(xTmHost, '.tip .terms button:nth-child(1)');
  await xTrTipOf(X_TF.long.el, '[data-tip-term]');
  await b.clickInShadow(xTmHost, '[data-tip-more]');
  await b.clickInShadow(xTmHost, '[data-tip-more]');
  const xTmSeen = () => b.exec(`const t = document.querySelector(arguments[0]).shadowRoot.querySelector('.tip'); return { rows: [...t.querySelectorAll('[data-tip-row]')].map((r) => { const [s, d] = r.querySelectorAll('input'); const e = r.querySelector('.err'); return [s.value, d.value, e.hidden ? '' : e.textContent]; }), sum: t.querySelector('[data-tip-sum]')?.textContent ?? '', marks: [...t.querySelectorAll('.body mark')].map((m) => m.textContent), at: [...t.querySelectorAll('input')].indexOf(t.getRootNode().activeElement) };`, [xTmHost]);
  const xTmNew = await xTmSeen();
  check(xTmNew.rows.length === 3 && xTmNew.at === 4, `点两次「再加一条」：三行，光标在新的一行：${JSON.stringify(xTmNew)}`);
  await b.exec(`const put = ['context', '上下文', 'gadget', '小玩意', 'workers', '工作节点']; document.querySelector(arguments[0]).shadowRoot.querySelectorAll('[data-tip-term] input').forEach((i, n) => { i.value = put[n]; });`, [xTmHost]);
  const xTmAsks = xTrAsks().length;
  await b.clickInShadow(xTmHost, '[data-tip-save]');
  await b.waitFor(`return [...document.querySelector(arguments[0]).shadowRoot.querySelectorAll('.tip .body mark')].some((m) => m.textContent === '上下文');`, { args: [xTmHost], what: '按存上的两条重译好' });
  await sleep(600);
  const xTmLeft = await xTmSeen();
  check(xTmLeft.rows.length === 1 && xTmLeft.rows[0][0] === 'gadget' && xTmLeft.rows[0][1] === '小玩意' && xTmLeft.rows[0][2].includes('在帖子里找不到') && xTmLeft.at === 0, `没存上的那条留着、写明原因，光标在它那里：${JSON.stringify(xTmLeft)}`);
  check(xTmLeft.sum === '已存上 2 条：「context」「workers」。还有 1 条没存上，原因写在那一条下面' && xTmLeft.marks.includes('工作节点'), `总账：${xTmLeft.sum}`);
  check(xTrAsks().length === xTmAsks + 1, `存两条只重译一次（只花一次钱）：${xTrAsks().length - xTmAsks}`);
  await b.screenshot(join(shots, '05d-x-tip-partial.png'));
  await b.clickInShadow(xTmHost, '[data-tip-cancel]');
  await b.waitFor(`return !document.querySelector(arguments[0]).shadowRoot.querySelector('[data-tip-term]') && !!document.querySelector(arguments[0]).shadowRoot.querySelector('.tip .terms');`, { args: [xTmHost], what: '点「收起」：表单收起' });
  await closeTab(xTfTab);
  await b.switchTo(handles.options);
  await b.run(`await browser.storage.local.set({ xGlossary: args[0] });`, [xTfTerms]);

  console.log('\n[自动字幕：设置页按 Firefox 写——浏览器识别只在本机、没有云端；本地翻译 Firefox 没有]');
  const OPENAI_KEY = 'e2e-openai-test-key-not-real';
  await b.switchTo(handles.options);
  await b.goto(`${EXT}/options.html`);
  await b.waitFor(`document.querySelector('#subtitles')`, { what: '设置页"自动字幕"一节' });
  const subSection = (await text('#subtitles')) ?? '';
  check(subSection.includes('只在本机识别') && !subSection.includes('没装时用 Chrome 云端识别'), '"浏览器识别"写明 Firefox 只在本机识别，不说"没装时用 Chrome 云端识别"');
  check(subSection.includes('本地语音包') || subSection.includes('本机语音模型'), '显示这个语言的本机语音模型状态');
  check((await b.exec(`return !!document.querySelector('[data-testid=local-translate-missing]')`)) === true && subSection.includes('Firefox 没有给扩展用的本地翻译接口'), '本地翻译：写明 Firefox 没有，第二行不会显示（不假装能翻）');
  check((await b.exec(`return document.querySelector('[data-testid=xtranslate-missing]')?.textContent.includes('Firefox 没有给扩展用的本机翻译接口') ?? false`)) === true, '悬停翻译帖子：写明 Firefox 没有这种接口');
  check(((await text('#voice')) ?? '').includes('只在本机进行') && !((await text('#voice')) ?? '').includes('云端语音服务'), '"语音"一节写明 Firefox 只在本机识别');
  check(((await text('#egress')) ?? '').includes('extensions.allizom.org') && !((await text('#egress')) ?? '').includes('chromiumapp.org'), '网络说明里的授权回跳域名是 extensions.allizom.org');

  console.log('\n[设置页的置顶（DECISIONS §154、§155）：默认两节、挪动时不丢东西、刷新后还在]');
  const pinOrder = () => b.exec(`return [...document.querySelectorAll('.options > section')].map((s) => s.id);`);
  const pinsAre = (/** @type {string[]} */ ids) =>
    b.waitFor(`return [...document.querySelectorAll('.options > section')].slice(0, arguments[0].length).map((s) => s.id).join() === arguments[0].join();`, { args: [ids], timeout: 5000, what: `从上到下先是 ${ids.join('、')}` });
  /** 把一节滚到离顶 300 像素，记下它和下面那一节 */
  const pinSpot = (/** @type {string} */ id) =>
    b.exec(`const el = document.getElementById(arguments[0]); scrollBy(0, el.getBoundingClientRect().top - 300); return { top: el.getBoundingClientRect().top, next: el.nextElementSibling.id };`, [id]);
  const pinTop = (/** @type {string} */ id) => b.exec(`return document.getElementById(arguments[0]).getBoundingClientRect().top;`, [id]);
  const pinStart = /** @type {string[]} */ (await pinOrder());
  check(pinStart.slice(0, 3).join() === 'cloud,xglossary,llm' && new Set(pinStart).size === pinStart.length && pinStart.length >= 27, `没选过：跨浏览器同步、术语表在最上面，每节一份（共 ${pinStart.length} 节）`);
  await b.screenshot(join(shots, 'option-pins.png'));
  await b.exec(`const i = document.querySelector('[data-testid=xglossary-source]'); i.value = '打到一半'; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.xglossary-list').scrollTop = 60; return true;`);
  const pinWas = /** @type {{ top: number; next: string }} */ (await pinSpot('bili'));
  await b.click('[data-testid=pin-bili]');
  await pinsAre(['cloud', 'xglossary', 'bili', 'llm']);
  const pinJump = Math.abs(Number(await pinTop(pinWas.next)) - pinWas.top);
  check(pinJump < 2, `点图钉：排在已经置顶的后面；下一节接在原来的地方，页面不跳（差 ${pinJump.toFixed(1)} 像素）`);
  await pinSpot('xglossary');
  await b.click('[data-testid=pin-xglossary]');
  await pinsAre(['cloud', 'bili', 'llm']);
  const pinKept = /** @type {{ after: string; draft: string; list: number }} */ (
    await b.exec(`return { after: document.querySelector('[data-testid=xglossary]').closest('.options > section').id, draft: document.querySelector('[data-testid=xglossary-source]').value, list: document.querySelector('.xglossary-list').scrollTop };`)
  );
  check(pinKept.after === 'xcontext' && pinKept.draft === '打到一半' && pinKept.list === 60, `取消：术语表回到第 25 节里，没存的字、滚到哪儿都还在（${JSON.stringify(pinKept)}）`);
  // 后台标签页里空格键按不动按钮，先切到前台（和上面术语表里按 Tab 一样）
  await b.switchTo(handles.options, true);
  await pinSpot('suno');
  await b.type('[data-testid=pin-suno]', ' ', false);
  await pinsAre(['cloud', 'bili', 'suno', 'llm']);
  const pinKey = /** @type {{ on: string; seen: boolean }} */ (
    await b.exec(`const a = document.activeElement; const r = a.getBoundingClientRect(); return { on: a.dataset.testid, seen: r.top >= document.querySelector('.options > .top').getBoundingClientRect().bottom && r.bottom <= innerHeight };`)
  );
  check(pinKey.on === 'pin-suno' && pinKey.seen, `键盘按的：光标还在这个图钉上，看得见（${JSON.stringify(pinKey)}）`);
  await b.goto(`${EXT}/options.html`);
  await pinsAre(['cloud', 'bili', 'suno', 'llm']);
  for (const id of ['cloud', 'bili', 'suno']) {
    await pinSpot(id);
    await b.click(`[data-testid=pin-${id}]`);
    await b.waitFor(`document.querySelector('[data-testid=pin-${id}]').getAttribute('aria-pressed') === 'false'`, { what: `取消 ${id}` });
  }
  await b.goto(`${EXT}/options.html`);
  await b.waitFor(`document.querySelector('#egress')`, { what: '设置页' });
  const pinNone = /** @type {string[]} */ (await pinOrder());
  check(pinNone[0] === 'llm' && pinNone.slice(-3).join() === 'xcontext,cloud,egress', '刷新后置顶还在；全部取消再刷新，默认的两节没有自己回来');

  console.log('\n[自动字幕：浏览器识别——本机模型没准备好时停下说明，不假装在听]');
  await b.switchTo(handles.panel);
  await tapText('字幕', '[role=tab]');
  const bsub = await openActiveTab(`${MOCK}/watch?v=subBrowse001`);
  await b.switchTo(bsub);
  await b.waitFor(`(document.querySelector('video')?.readyState ?? 0) >= 2`, { timeout: 30_000, what: '视频可以播放' });
  await b.click('video');
  await b.run(`await document.querySelector('video').play();`);
  await b.switchTo(handles.panel);
  await b.waitFor(`[...document.querySelectorAll('button')].some((e) => e.textContent.includes('为这个视频生成字幕'))`, { what: '"为这个视频生成字幕"按钮' });
  await tapText('为这个视频生成字幕');
  await b.switchTo(bsub);
  // 状态先是"准备中……"，查过本机模型才换成原因：等它换掉再核对
  const chip = await b.waitFor(`const t = document.querySelector('[data-tubemuse="subtitles"]')?.shadowRoot?.querySelector('.status')?.textContent || document.querySelector('[data-tubemuse="subtitles"] .status')?.textContent || ''; return !!t && !t.includes('准备中') && t;`, { timeout: 15_000, what: '字幕层的状态' });
  check(String(chip).includes('本机语音模型') && String(chip).includes('OpenAI'), `播放器里说明原因与办法：${String(chip).slice(0, 70)}…`);
  await closeTab(bsub);

  console.log('\n[自动字幕：OpenAI 转写——采这个视频的声音（captureStream + AudioContext）→ 后台转写 → 大模型翻译 → 叠在播放器里]');
  await b.switchTo(handles.options);
  await fill('[data-testid=openai-key]', OPENAI_KEY);
  await b.exec(`const f = document.querySelector('[data-testid=openai-key]').closest('.field'); [...f.querySelectorAll('.btn')].find((e) => e.textContent.trim() === '保存').click(); return true;`);
  await b.waitFor(`document.querySelector('[data-testid=openai-key]').placeholder === '已保存（出于安全不回显）'`, { what: 'OpenAI Key 已保存' });
  await tap('input[name=asr-engine]:not(:checked)');
  await tap('[data-testid=subtitle-engine-llm]');
  await b.waitFor(`return browser.storage.local.get('settings').then((r) => r.settings?.subtitles?.asrEngine === 'openai' && r.settings?.subtitles?.translationEngine === 'llm')`, { what: '设置已保存' });
  await b.switchTo(handles.panel);
  const sub = await openActiveTab(`${MOCK}/watch?v=subNoCC00001`);
  await b.switchTo(sub);
  await b.waitFor(`(document.querySelector('video')?.readyState ?? 0) >= 2`, { timeout: 30_000, what: '视频可以播放' });
  await b.click('video');
  await b.run(`await document.querySelector('video').play();`);
  await b.switchTo(handles.panel);
  await b.waitFor(`[...document.querySelectorAll('button')].some((e) => e.textContent.includes('为这个视频生成字幕'))`, { what: '"为这个视频生成字幕"按钮' });
  await tapText('为这个视频生成字幕');
  await b.switchTo(sub);
  const lines = await b
    .waitFor(
      `const root = document.querySelector('[data-tubemuse="subtitles"]'); const q = (c) => (root?.shadowRoot ?? root)?.querySelector(c)?.textContent ?? '';
       return q('.tr').includes('Where was I?') ? { src: q('.src'), tr: q('.tr') } : false;`,
      { timeout: 40_000, what: '双语字幕' },
    )
    .catch(() => ({ src: '', tr: '' }));
  check(/第 \d+ 句：我说到哪里了/.test(lines.src) && /Where was I\?/.test(lines.tr), `播放器里出现原文与译文：${lines.src} / ${lines.tr}`);
  const tr = requests.filter((r) => r.path === '/openai/v1/audio/transcriptions');
  check(tr.length >= 1 && tr.every((r) => r.headers.authorization === `Bearer ${OPENAI_KEY}` && r.body.includes('RIFF') && r.body.includes('WAVE')), `音频切成 WAV 发往 OpenAI 转写（${tr.length} 段），Key 只在请求头里`);
  check(tr.every((r) => String(r.headers.origin ?? '').startsWith('moz-extension://')), '转写请求由扩展后台发出（不是注入 YouTube 的脚本自己发的）');
  const playingSub = await b.exec(`const v = document.querySelector('video'); return { muted: v.muted, volume: v.volume };`);
  check(!playingSub.muted && playingSub.volume === 1, '采声音时视频照常播放：没有静音、没有改音量');
  await b.screenshot(join(shots, '04-subtitles.png'));
  await closeTab(sub);

  console.log('\n[小宇宙：单集页 → 开始字幕 → 后台读音频段 → 页面脚本在 Firefox 里解码、切句 → 转写 → 校对 / 翻译 → 叠在播放器上方]');
  await b.switchTo(handles.panel);
  const xyzPage = await openActiveTab(`${MOCK}/xyz/episode/6af02451b4a4e20202f67f19`);
  await b.switchTo(xyzPage);
  await b.click('#pp');
  await b.waitFor(`!document.querySelector('audio').paused`, { timeout: 15_000, what: '小宇宙页面开始播放' });
  await b.switchTo(handles.panel);
  await tapText('小宇宙', 'button[role=tab]');
  await b.waitFor(`document.querySelector('[data-testid=xyz-title]')?.textContent.includes('#817.测试单集') && !!document.querySelector('[data-testid=xyz-toggle]')`, { what: '侧边栏读到这一集' });
  await tap('[data-testid=xyz-toggle]');
  await b.switchTo(xyzPage);
  const xyzLines = await b
    .waitFor(
      `const root = document.querySelector('[data-tubemuse="xyz"]')?.shadowRoot; const q = (c) => root?.querySelector(c)?.textContent ?? '';
       return q('.zh').includes('（校）') ? { zh: q('.zh'), en: q('.en'), t: document.querySelector('audio').currentTime } : false;`,
      { timeout: 40_000, what: '小宇宙的双语字幕' },
    )
    .catch(() => ({ zh: '', en: '', t: 0 }));
  const shownK = Number(/第(\d+)段/.exec(xyzLines.zh)?.[1] ?? NaN);
  check(/第\d+段音频的内容（校）/.test(xyzLines.zh) && /This is segment \d+/.test(xyzLines.en), `播放器上方出现中英字幕：${xyzLines.zh} / ${xyzLines.en}`);
  check(xyzLines.t >= 0.5 + 3 * shownK - 0.35 && xyzLines.t <= 0.5 + 3 * shownK + 2.5, `字幕对得上正在放的那段音（${xyzLines.t.toFixed(1)} 秒显示第 ${shownK} 段）`);
  const xyzMedia = requests.filter((r) => r.path.startsWith('/xyzmedia/') && !r.headers.referer);
  check(xyzMedia.length >= 1 && xyzMedia.every((r) => /^bytes=\d+-\d+$/.test(String(r.headers.range)) && !r.headers.cookie), `音频由扩展后台分段读（${xyzMedia.length} 次），不带 Cookie`);
  const xyzTr = requests.filter((r) => r.path === '/openai/v1/audio/transcriptions' && r.body.includes('测试节目串门儿'));
  check(xyzTr.length >= 1 && xyzTr.every((r) => String(r.headers.origin ?? '').startsWith('moz-extension://')), `切好的句子由扩展后台发往 OpenAI 转写（${xyzTr.length} 句）`);
  await b.screenshot(join(shots, '05-xyz.png'));
  await closeTab(xyzPage);

  console.log('\n[小宇宙：关注的节目——Firefox 的侧边栏读（仿）小宇宙的公开节目页，列出每个节目最新 5 集（DECISIONS §94）]');
  await b.switchTo(handles.panel);
  await b.waitFor(`document.querySelectorAll('[data-testid=xyz-follow-episode]').length === 55`, { timeout: 30_000, what: '11 个节目各列出 5 集' });
  const ffFollows = await b.exec(
    `return [...document.querySelectorAll('[data-testid=xyz-follow]')].map((li) => ({ name: li.querySelector('[data-testid=xyz-follow-name]').textContent, dates: [...li.querySelectorAll('time')].map((t) => t.textContent), first: li.querySelector('[data-testid=xyz-follow-episode] a').textContent }));`,
  );
  check(
    ffFollows.map((/** @type {any} */ f) => f.name).join(' ') === '跨 津 炖 枫 声动 文化 银河 别的 黑水 LinkStart Talk三联' && ffFollows.every((/** @type {any} */ f) => f.dates.length === 5 && f.dates.every((/** @type {string} */ d) => /^\d{4}-\d{2}-\d{2}$/.test(d))),
    `Firefox：名单里 11 个节目按顺序列出，每个 5 集、每集前面是发布日期（${ffFollows[1]?.name}：${ffFollows[1]?.dates.join(' ')}）`,
  );
  check(String(ffFollows[1]?.first).startsWith('第 15 期（5e28）'), `Firefox：是节目页上最新的那几集（${ffFollows[1]?.first}）`);
  const ffPods = requests.filter((r) => /^\/xyz\/podcast\/[0-9a-f]{24}$/.test(r.path));
  check(
    ffPods.length === 11 && ffPods.every((r) => !r.headers.cookie && !r.headers.referer && Object.keys(r.query).length === 0 && (!r.headers.origin || String(r.headers.origin).startsWith('moz-extension://'))),
    `Firefox：每个节目一次请求（${ffPods.length} 次），由扩展页面发出，只带节目 ID，不带 Cookie、Referer`,
  );
  // 今天发布的单集显示为宝蓝色（DECISIONS §109）：把记着的"津"最新一集的发布时间改成此刻，这一行（只有这一行）变成宝蓝色
  await b.run(`const { xyzFollows } = await browser.storage.local.get('xyzFollows'); xyzFollows.feeds['5e285480418a84a046275bf2'].episodes[0].pubAt = Date.now(); await browser.storage.local.set({ xyzFollows });`);
  await b.waitFor(`document.querySelector('[data-testid=xyz-follow-episode][data-today=true]')`, { what: '今天发布的那一集标出来' });
  const ffToday = await b.exec(
    `const pad = (n) => String(n).padStart(2, '0'); const d = new Date();
     return { dark: matchMedia('(prefers-color-scheme: dark)').matches, today: d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()), top: document.querySelector('[data-testid=today]')?.textContent ?? '',
       rows: [...document.querySelectorAll('[data-testid=xyz-follow-episode]')].map((li) => ({ pid: li.closest('[data-testid=xyz-follow]').dataset.pid, date: li.querySelector('time').textContent, today: li.dataset.today === 'true', dateColor: getComputedStyle(li.querySelector('time')).color, titleColor: getComputedStyle(li.querySelector('a')).color })) };`,
  );
  const ffRoyal = ffToday.dark ? 'rgb(138, 164, 255)' : 'rgb(65, 105, 225)';
  const ffBlue = ffToday.rows.filter((/** @type {any} */ r) => r.today);
  const ffRest = ffToday.rows.filter((/** @type {any} */ r) => !r.today);
  check(
    ffBlue.length === 1 && ffBlue[0].pid === '5e285480418a84a046275bf2' && ffBlue[0].date === ffToday.today && ffBlue[0].dateColor === ffRoyal && ffBlue[0].titleColor === ffRoyal,
    `Firefox：发布日期是今天（${ffToday.today}）的那一集，日期和标题都是宝蓝色（${ffBlue[0]?.dateColor}）`,
  );
  check(
    ffRest.length === 54 && ffRest.every((/** @type {any} */ r) => r.date !== ffToday.today && r.dateColor === ffRest[0].dateColor && r.titleColor === ffRest[0].titleColor && r.dateColor !== ffRoyal && r.titleColor !== ffRoyal),
    `Firefox：其他日期的 54 行保持原来的样式（日期 ${ffRest[0]?.dateColor}、标题 ${ffRest[0]?.titleColor}）`,
  );
  await b.screenshot(join(shots, '05-xyz-follows-today.png'));

  console.log('\n[中文配音：侧边栏选 .m4a → 存进扩展的 IndexedDB → 事件页读出来交给页面 → 页面里用 blob 地址播放、跟随、原声降 20%]');
  await b.switchTo(handles.panel);
  await tapText('配音', '[role=tab]');
  const dubPage = await openActiveTab(`${MOCK}/watch?v=dubVideo0001`);
  await b.switchTo(dubPage);
  await b.waitFor(`(document.querySelector('video')?.readyState ?? 0) >= 2`, { timeout: 30_000, what: '视频可以播放' });
  await b.switchTo(handles.panel);
  await b.waitFor(`!!document.querySelector('[data-testid=dub-pick]')`, { what: '可以选文件' });
  // 测试里没有文件对话框：把文件放进文件框（和你在对话框里选中一样触发 change）
  await b.exec(
    `const bytes = Uint8Array.from(atob(arguments[0]), (c) => c.charCodeAt(0));
     const dt = new DataTransfer(); dt.items.add(new File([bytes], 'xyz-tones.m4a', { type: 'audio/mp4' }));
     const input = document.querySelector('[data-testid=dub-file]'); input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true })); return true;`,
    [readFileSync(join(root, 'tests', 'fixtures', 'xyz-tones.m4a')).toString('base64')],
  );
  await b.waitFor(`!!document.querySelector('[data-testid=dub-done]')`, { timeout: 15_000, what: '关联好了' });
  const dubRec = await b.run(`return (await browser.storage.local.get('dubs')).dubs?.dubVideo0001;`);
  const dubIdb = await b.run(
    `return await new Promise((res) => { const r = indexedDB.open('tubemuse-dub'); r.onsuccess = () => { const q = r.result.transaction('audio').objectStore('audio').getAll(); q.onsuccess = () => { res(q.result.map((x) => x.size)); r.result.close(); }; }; });`,
  );
  check(dubRec?.durationSec > 91 && JSON.stringify(dubIdb) === JSON.stringify([readFileSync(join(root, 'tests', 'fixtures', 'xyz-tones.m4a')).length]), `Firefox：音频存进扩展的 IndexedDB、时长读出来了（${dubRec?.durationSec} 秒）`);
  const dubTab = await b.run(`const [t] = (await browser.tabs.query({})).filter((x) => String(x.url).includes('dubVideo0001')); return t.id;`);
  const dubState = () => b.run(`return await browser.tabs.sendMessage(args[0], { type: 'tubemuse:dub:get-state' });`, [dubTab]);
  await tap('[data-testid=dub-toggle]');
  await b.switchTo(dubPage);
  await b.click('video');
  await b.run(`await document.querySelector('video').play();`);
  await b.switchTo(handles.panel);
  let dubS = await dubState();
  for (let i = 0; i < 60 && !(dubS?.playing && dubS.phase === 'ready'); i++) {
    await sleep(250);
    dubS = await dubState();
  }
  check(dubS?.playing === true && dubS.dubDuration > 91, `Firefox：后台（事件页）读 IndexedDB 分块交给页面，页面里的 <audio> 用 blob 地址放起来了：${dubS?.status}`);
  await sleep(1500);
  dubS = await dubState();
  check(Math.abs(dubS.dubTime - dubS.videoTime) < 0.5, `Firefox：跟着视频走（视频 ${Number(dubS.videoTime).toFixed(2)} · 中文 ${Number(dubS.dubTime).toFixed(2)}）`);
  await b.switchTo(dubPage);
  const ffVol = await b.exec(`return document.querySelector('video').volume;`);
  await b.switchTo(handles.panel);
  check(Math.abs(ffVol - 0.8) < 0.005, `Firefox：原声降 20%（${ffVol}）`);
  // 对齐图（DECISIONS §77）与此刻差距（§78）：Firefox 里一样画出来、跟着播放走
  await b.waitFor(`(document.querySelector('[data-testid=dub-gap-note]')?.textContent ?? '').includes('全片时长差')`, { what: '对齐图' });
  const mapNow = () => b.run(`return document.querySelector('[data-testid=dub-gap-value]').textContent + ' · ' + document.querySelector('[data-testid=dub-gap-note]').textContent;`);
  const ffNowA = await mapNow();
  // 读数里的位置按整秒写：等到它真的变了再比，不是固定等 1.5 秒——视频起播慢的时候 1.5 秒里可能还停在同一秒上
  // （2026-12-02 本机 6 遍里碰到一次：两次读到的都是"视频 0:00 ↔ 中文 0:00"）。8 秒还不变才算没跟着走
  let ffNowB = ffNowA;
  for (let i = 0; i < 32 && ffNowB === ffNowA; i++) {
    await sleep(250);
    ffNowB = await mapNow();
  }
  const ffOverall = await b.run(`return document.querySelector('[data-testid=dub-map-overall]')?.textContent ?? '';`);
  const ffShapes = await b.run(`return document.querySelectorAll('[data-testid=dub-map-overview] polygon, [data-testid=dub-map-detail] polygon, [data-testid=dub-map-hold]').length;`);
  check(
    ffNowA !== ffNowB && /中文在视频 1:3[12] 放完/.test(ffOverall) && ffShapes >= 3,
    `Firefox："还差多少没对上"读数和对齐图画出来、跟着播放走（${ffNowA} → ${ffNowB}；${ffOverall.slice(0, 24)}…）`,
  );
  // 快速对齐（DECISIONS §82）：Firefox 里一样——点建议的倍速，中文整段慢放（变速不变调）放满全片，"还差多少"直接是 0
  const ffQuickWant = Number((dubS.dubDuration / dubS.videoDuration).toFixed(6));
  await b.waitFor(`!!document.querySelector('[data-testid=dub-quick-apply]')`, { what: '建议倍速的按钮' });
  const ffQuickBtn = String(await text('[data-testid=dub-quick-apply]')).trim();
  await tap('[data-testid=dub-quick-apply]');
  const ffDubRec = () => b.run(`return (await browser.storage.local.get('dubs')).dubs?.dubVideo0001;`);
  let ffQuickRec = await ffDubRec();
  for (let i = 0; i < 40 && ffQuickRec?.quickRate === undefined; i++) {
    await sleep(150);
    ffQuickRec = await ffDubRec();
  }
  await b.waitFor(`(document.querySelector('[data-testid=dub-gap-value]')?.textContent ?? '').trim() === '0.0 秒'`, { what: '快速对齐后还差 0.0 秒' });
  check(
    ffQuickBtn === `${ffQuickWant.toFixed(2)}×` && ffQuickRec?.quickRate === ffQuickWant && String(await text('[data-testid=dub-gap-note]')).includes('匀到整段，中文和视频同时结束'),
    `Firefox：点建议的倍速 ${ffQuickBtn}（中文 ${Number(dubS.dubDuration).toFixed(1)} 秒 ÷ 视频 ${Number(dubS.videoDuration).toFixed(1)} 秒）→ 存下 ${ffQuickRec?.quickRate}，"还差多少没对上"直接是 0.0 秒`,
  );
  dubS = await dubState();
  for (let i = 0; i < 40 && !(dubS?.quickRate === ffQuickWant && dubS.playing && Math.abs(dubS.dubTime - dubS.videoTime * ffQuickWant) < 0.5); i++) {
    await sleep(150);
    dubS = await dubState();
  }
  await sleep(1200);
  const ffQ1 = await dubState();
  await sleep(2500);
  const ffQ2 = await dubState();
  const ffSpeed = (ffQ2.dubTime - ffQ1.dubTime) / (ffQ2.videoTime - ffQ1.videoTime);
  check(
    Math.abs(ffQ2.dubTime - ffQ2.videoTime * ffQuickWant) < 0.5 && Math.abs(ffSpeed - ffQuickWant) < 0.1 && String(ffQ2.status).includes('快速对齐'),
    `Firefox：中文按倍速慢放、位置 = 视频位置 × 倍速（视频 ${Number(ffQ2.videoTime).toFixed(2)} · 中文 ${Number(ffQ2.dubTime).toFixed(2)}，应在 ${(ffQ2.videoTime * ffQuickWant).toFixed(2)}；这段时间中文走得是视频的 ${ffSpeed.toFixed(2)} 倍）`,
  );
  // 配音开着时录片段（DECISIONS §76）：录下的是双语混音。两个内容脚本在 Firefox 里也共用同一个隔离环境，录制脚本拿得到配音的 <audio>。
  // 这一段是快速对齐开着录的：慢放的中文同样录得进去
  await tapText('片段', '[role=tab]');
  await b.waitFor(`document.querySelector('[data-testid=clip-dub]')?.textContent.includes('双语混音')`, { what: '片段页写明会录双语混音' });
  const dubClipBefore = downloaded();
  /** 录制脚本的状态（和侧边栏"片段"页问的是同一条消息） */
  const clipState = () => b.run(`return await browser.tabs.sendMessage(args[0], { type: 'tubemuse:clips:get-state', precise: true });`, [dubTab]);
  // 开录前把视频拨到 0:06：配音素材每 3 秒里有 1.2 秒是静音，慢放到 0.77 倍就是 1.6 秒；从这里录 3 秒，正好把一整段静音盖在中间。
  // 这是最不利的情形（听得到配音的只有四成左右），每次都在这里录：2026-12-02 CI 上那次失败就是碰巧录在了这里（见下面量响度的地方）
  await b.switchTo(dubPage);
  await b.exec(`document.querySelector('video').currentTime = 6; return true;`);
  await b.switchTo(handles.panel);
  await sleep(600);
  await tap('[data-testid=clip-start]');
  await b.waitFor(`document.querySelector('[data-testid=clip-status]')?.textContent.includes('正在录制')`, { what: '正在录制' });
  // 录 3 秒，其间每半秒记一次录制脚本和配音脚本各自的状态：这项检查没过时和录下的片段一起存下来（saveScene），
  // 分得清是配音当时没在放、录制脚本没接上配音的音轨、接上了但流里是静音，还是只是量法的问题
  /** @type {{ atMs: number; clip: unknown; dub: unknown }[]} */
  const dubMixSamples = [];
  const dubMixStart = Date.now();
  while (Date.now() - dubMixStart < 3000) {
    const clip = await clipState().catch((/** @type {unknown} */ e) => `没问到：${e}`);
    const dub = await dubState().catch((/** @type {unknown} */ e) => `没问到：${e}`);
    dubMixSamples.push({ atMs: Date.now() - dubMixStart, clip, dub });
    await sleep(Math.max(50, 500 - ((Date.now() - dubMixStart) % 500)));
  }
  await tap('[data-testid=clip-stop]');
  const dubClip = await waitDownload(dubClipBefore, /\.webm$/);
  const dubMixAfter = {
    clip: await clipState().catch((/** @type {unknown} */ e) => `没问到：${e}`),
    dub: await dubState().catch((/** @type {unknown} */ e) => `没问到：${e}`),
    record: await b.run(`return ((await browser.storage.local.get('clipLog')).clipLog ?? [])[0] ?? null;`).catch((/** @type {unknown} */ e) => `没读到：${e}`),
  };
  await b.switchTo(dubPage);
  // 原声是 200 Hz、振幅 0.2 的单音：按 0.1 秒一段量它的振幅和其余的响度（= 配音）。
  // 原声是连续的，取中位数。配音不是：素材两句之间有静音，录的这 3 秒里听得到配音的段数可能不到一半——以前这里也取中位数，
  // 2026-12-02 CI 上有一次比平时快了约 1 秒、正好录在一整段静音上，26 段里只有 11 段有声，中位数是 0.000，检查就红了
  // （配音其实录进去了；把视频拨到 0:06 再录每次都能重现）。改取上四分位，和 Chromium 那边同一种量法（parts/dub.mjs，2026-11-18 为同一个原因改的）：
  // 它总落在有声的那些段里；配音真的没录进去时各段都接近 0，上四分位也接近 0
  const dubMixInfo = await b.run(
    `const bytes = Uint8Array.from(atob(args[0]), (c) => c.charCodeAt(0));
     const ac = new AudioContext();
     const buf = await ac.decodeAudioData(bytes.buffer.slice(0));
     const ch = buf.getChannelData(0); const win = Math.round(buf.sampleRate / 10); const w = 2 * Math.PI * 200 / buf.sampleRate;
     const tones = []; const rests = [];
     for (let a = Math.floor(buf.sampleRate * 0.3); a + win <= ch.length - buf.sampleRate * 0.3; a += win) {
       let re = 0, im = 0, sum = 0;
       for (let i = a; i < a + win; i++) { re += ch[i] * Math.cos(w * i); im -= ch[i] * Math.sin(w * i); sum += ch[i] * ch[i]; }
       const amp = 2 * Math.sqrt(re * re + im * im) / win; tones.push(amp); rests.push(Math.sqrt(Math.max(0, sum / win - amp * amp / 2)));
     }
     const at = (xs, q) => [...xs].sort((x, y) => x - y)[Math.floor(xs.length * q)] ?? 0;
     const r3 = (x) => Math.round(x * 1000) / 1000;
     return { tone: at(tones, 0.5), rest: at(rests, 0.75), seconds: buf.duration, sampleRate: buf.sampleRate, channels: buf.numberOfChannels, tones: tones.map(r3), rests: rests.map(r3) };`,
    [readFileSync(join(downloads, dubClip)).toString('base64')],
  );
  await b.exec(`document.querySelector('video').pause(); return true;`);
  await b.switchTo(handles.panel);
  // 原声的振幅按 200 Hz 量：Firefox 以前把录音的 AudioContext 固定成 48 kHz、设备是 44.1 kHz 时声音录慢、音调降到约 184 Hz，这里就量不到（DECISIONS §76）
  const dubMixOk = dubMixInfo.rest > 0.05 && Math.abs(dubMixInfo.tone - 0.16) < 0.03;
  // 没过（或设了 TUBEMUSE_E2E_KEEP_SCENES=1）时存现场：录下的片段，加上录的时候和录完以后两边脚本的状态、逐段量到的响度
  /** @type {string[]} */
  let dubMixScene = [];
  if (!dubMixOk || KEEP_SCENES) {
    const playing = dubMixSamples.filter((x) => /** @type {any} */ (x.dub)?.playing === true).length;
    const mixing = dubMixSamples.filter((x) => /** @type {any} */ (x.clip)?.dub === 'mixing').length;
    const dubbed = /** @type {any} */ (dubMixAfter.record)?.dubbed === true;
    const loud = dubMixInfo.rests.filter((/** @type {number} */ x) => x > 0.05).length;
    const reading = `录制脚本${dubbed ? '接上过' : '没接上'}配音的音轨；录制期间取样 ${dubMixSamples.length} 次，配音在放 ${playing} 次、录制脚本拿着配音的流 ${mixing} 次；片段 ${dubMixInfo.seconds.toFixed(1)} 秒，按 0.1 秒一段有 ${loud}/${dubMixInfo.rests.length} 段听得到配音`;
    dubMixScene = saveScene(
      'dub-mix',
      {
        check: 'Firefox：配音开着（快速对齐，中文慢放）时录下双语混音',
        passed: dubMixOk,
        firefox: version,
        reading,
        howToRead: [
          'afterStop.record.dubbed 不是 true：录制脚本整段都没接上配音的音轨（connectDub 里 captureStream() 没给出活的音轨，或取流失败）',
          'dubbed 是 true 而 perWindow.rests 几乎全是 0：音轨接上了，但流里是静音',
          'duringRecording[].dub.playing 是 false：配音那个 <audio> 当时没在放（看它的 status / reason）',
          'perWindow.rests 中间一整块是 0、两头有声：录的这几秒盖住了配音素材两句之间的静音（正常：素材每 3 秒里有 1.2 秒静音，慢放到 0.77 倍是 1.6 秒）',
          'perWindow.rests 有声和没声的段零零碎碎地交替：配音放了又停，或中途才接上（对照 duringRecording 各次的 atMs）',
        ],
        expected: { tone: '约 0.16（各段的中位数）：原声 200 Hz、振幅 0.2，按 80% 混入', rest: '大于 0.05（各段的上四分位）：去掉 200 Hz 以后剩下的响度，就是配音' },
        measured: { tone: dubMixInfo.tone, rest: dubMixInfo.rest, seconds: dubMixInfo.seconds, sampleRate: dubMixInfo.sampleRate, channels: dubMixInfo.channels },
        perWindow: { note: '录下的片段按 0.1 秒一段量（去掉首尾各 0.3 秒）：tones 是 200 Hz 的振幅，rests 是其余的响度', tones: dubMixInfo.tones, rests: dubMixInfo.rests },
        duringRecording: dubMixSamples,
        afterStop: dubMixAfter,
        firefoxLogTail: log.slice(-40),
      },
      { 'dub-mix.webm': join(downloads, dubClip) },
    );
    if (!dubMixOk) console.log(`  （现场：${reading}）`);
  }
  check(
    dubMixOk,
    `Firefox：配音开着（快速对齐，中文慢放）时录下双语混音——有中文配音（盖着一整段静音录的：${dubMixInfo.rests.length} 段里 ${dubMixInfo.rests.filter((/** @type {number} */ x) => x > 0.05).length} 段听得到，其余响度的上四分位 ${dubMixInfo.rest.toFixed(3)}），原声按 80% 混入、音调没变（200 Hz 振幅 ${dubMixInfo.tone.toFixed(3)}，原本 0.2）${!dubMixOk && dubMixScene.length ? `；现场存在 test-results/e2e-firefox/：${dubMixScene.join('、')}` : ''}`,
  );
  await tapText('配音', '[role=tab]');
  await b.waitFor(`!!document.querySelector('[data-testid=dub-toggle]')`, { what: '回到配音页' });
  for (let i = 0; i < 20 && (await dubState())?.playing; i++) await sleep(150);
  check((await dubState())?.playing === false, 'Firefox：视频暂停，配音跟着停');
  // 切回手动对齐：倍速去掉，中文回到正常速度
  await tap('[data-testid=dub-quick-off]');
  ffQuickRec = await ffDubRec();
  for (let i = 0; i < 40 && ffQuickRec?.quickRate !== undefined; i++) {
    await sleep(150);
    ffQuickRec = await ffDubRec();
  }
  dubS = await dubState();
  for (let i = 0; i < 40 && !(dubS?.quickRate === undefined && Math.abs(dubS.dubTime - dubS.videoTime) < 0.5); i++) {
    await sleep(150);
    dubS = await dubState();
  }
  check(
    ffQuickRec && ffQuickRec.quickRate === undefined && dubS?.quickRate === undefined && Math.abs(dubS.dubTime - dubS.videoTime) < 0.5,
    `Firefox：切回手动对齐，中文位置回到 视频位置 − 偏移（视频 ${Number(dubS?.videoTime).toFixed(2)} · 中文 ${Number(dubS?.dubTime).toFixed(2)}）`,
  );
  // 加快英文（DECISIONS §87）：Firefox 里一样——点建议的英文倍速，页面里视频（英文原声）按它快放、中文原速；整体变速两边一起快；切回手动后视频回到 1 倍
  const ffEngWant = Number((dubS.videoDuration / dubS.dubDuration).toFixed(6));
  await b.waitFor(`!!document.querySelector('[data-testid=dub-english-apply]')`, { what: '加快英文的按钮' });
  await tap('[data-testid=dub-english-apply]');
  let ffEngRec = await ffDubRec();
  for (let i = 0; i < 40 && ffEngRec?.englishRate === undefined; i++) {
    await sleep(150);
    ffEngRec = await ffDubRec();
  }
  await b.waitFor(`(document.querySelector('[data-testid=dub-gap-value]')?.textContent ?? '').trim() === '0.0 秒'`, { what: '加快英文后还差 0.0 秒' });
  await b.switchTo(dubPage);
  await b.exec(`document.querySelector('video').currentTime = 20; document.querySelector('video').play(); return true;`);
  await b.switchTo(handles.panel);
  dubS = await dubState();
  for (let i = 0; i < 40 && !(dubS?.englishRate === ffEngWant && dubS.playing && Math.abs(dubS.dubTime - dubS.videoTime / ffEngWant) < 0.5); i++) {
    await sleep(150);
    dubS = await dubState();
  }
  await sleep(1000);
  const ffE1 = { s: await dubState(), at: Date.now() };
  await sleep(2500);
  const ffE2 = { s: await dubState(), at: Date.now() };
  const ffWall = (ffE2.at - ffE1.at) / 1000;
  await b.switchTo(dubPage);
  const ffEngRate = await b.exec(`return document.querySelector('video').playbackRate;`);
  await b.switchTo(handles.panel);
  check(
    ffEngRec?.englishRate === ffEngWant &&
      Math.abs(ffEngRate - ffEngWant) < 0.002 &&
      Math.abs(ffE2.s.dubTime - ffE2.s.videoTime / ffEngWant) < 0.5 &&
      Math.abs((ffE2.s.videoTime - ffE1.s.videoTime) / ffWall - ffEngWant) < 0.15 &&
      Math.abs((ffE2.s.dubTime - ffE1.s.dubTime) / ffWall - 1) < 0.12 &&
      String(ffE2.s.status).includes('加快英文'),
    `Firefox：加快英文 ${ffEngWant.toFixed(4)}——页面里视频的倍速 ${Number(ffEngRate).toFixed(4)}，中文原速（这 ${ffWall.toFixed(1)} 秒英文走 ${((ffE2.s.videoTime - ffE1.s.videoTime) / ffWall).toFixed(2)} 倍、中文 ${((ffE2.s.dubTime - ffE1.s.dubTime) / ffWall).toFixed(2)} 倍），"还差"是 0`,
  );
  await tap('[data-testid=dub-speed-preset][data-rate="1.5"]');
  let ffOverRate = 0;
  for (let i = 0; i < 40 && Math.abs(ffOverRate - 1.5 * ffEngWant) > 0.002; i++) {
    await sleep(150);
    await b.switchTo(dubPage);
    ffOverRate = await b.exec(`return document.querySelector('video').playbackRate;`);
    await b.switchTo(handles.panel);
  }
  check(Math.abs(ffOverRate - 1.5 * ffEngWant) < 0.002 && (await ffDubRec())?.overallRate === 1.5, `Firefox：整体 1.5 倍——视频 ${Number(ffOverRate).toFixed(3)} 倍（1.5 × ${ffEngWant.toFixed(4)}）`);
  await tap('[data-testid=dub-speed-preset][data-rate="1"]');
  await tap('[data-testid=dub-quick-off]');
  let ffBackRate = 0;
  for (let i = 0; i < 40 && ffBackRate !== 1; i++) {
    await sleep(150);
    await b.switchTo(dubPage);
    ffBackRate = await b.exec(`return document.querySelector('video').playbackRate;`);
    await b.switchTo(handles.panel);
  }
  ffEngRec = await ffDubRec();
  for (let i = 0; i < 40 && (ffEngRec?.englishRate !== undefined || ffEngRec?.overallRate !== undefined); i++) {
    await sleep(150);
    ffEngRec = await ffDubRec();
  }
  check(ffBackRate === 1 && ffEngRec?.englishRate === undefined && ffEngRec?.overallRate === undefined, 'Firefox：整体倍速调回 1×、切回手动对齐后，视频回到 1 倍');
  await b.switchTo(dubPage);
  await b.exec(`document.querySelector('video').pause(); return true;`);
  await b.switchTo(handles.panel);
  for (let i = 0; i < 20 && (await dubState())?.playing; i++) await sleep(150);
  // 视频控制键（DECISIONS §85）：这时视频停着。前进 30 秒 → 视频跳过去、仍停着，配音的位置跟过去；点"播放"接着放
  // 先把视频放到一个确定的地方（0:10，停着）：后面看字幕要落在中文的 92 秒以内
  await b.switchTo(dubPage);
  await b.exec(`document.querySelector('video').currentTime = 10; return true;`);
  await b.switchTo(handles.panel);
  dubS = await dubState();
  for (let i = 0; i < 40 && !(Math.abs(dubS.videoTime - 10) < 0.3 && Math.abs(dubS.dubTime - 10) < 0.5); i++) {
    await sleep(150);
    dubS = await dubState();
  }
  const ffBefore = dubS.videoTime;
  await tap('[data-testid=dub-seek][data-by="30"]');
  dubS = await dubState();
  for (let i = 0; i < 40 && !(Math.abs(dubS.videoTime - (ffBefore + 30)) < 0.3 && Math.abs(dubS.dubTime - dubS.videoTime) < 0.5); i++) {
    await sleep(150);
    dubS = await dubState();
  }
  check(
    Math.abs(dubS.videoTime - (ffBefore + 30)) < 0.3 && Math.abs(dubS.dubTime - dubS.videoTime) < 0.5 && dubS.playing === false,
    `Firefox：视频控制键"30 秒 »"——视频 ${Number(ffBefore).toFixed(2)} → ${Number(dubS.videoTime).toFixed(2)} 秒，仍停着，配音跟到 ${Number(dubS.dubTime).toFixed(2)} 秒`,
  );
  await tap('[data-testid=dub-play]');
  dubS = await dubState();
  for (let i = 0; i < 40 && !dubS?.playing; i++) {
    await sleep(150);
    dubS = await dubState();
  }
  check(dubS?.playing === true && dubS.videoPlaying === true, 'Firefox：视频控制键"播放"——视频接着放，配音跟着放');
  // 配音字幕（DECISIONS §86）：选一个中英双语的字幕文件 → 只留中文那几行 → 画面上显示配音此刻说到的那一句
  await b.exec(
    `const srt = Array.from({ length: 23 }, (_, i) => { const at = (s) => '00:' + String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0') + ',000'; return (i + 1) + '\\n' + at(i * 4) + ' --> ' + at(i * 4 + 4) + '\\n第 ' + i + ' 句中文配音\\nEnglish line ' + i + '\\n'; }).join('\\n');
     const dt = new DataTransfer(); dt.items.add(new File([srt], '配音.zh-en.srt', { type: 'application/x-subrip' }));
     const input = document.querySelector('[data-testid=dub-subs-file]'); input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true })); return true;`,
  );
  let ffSubsRec = await ffDubRec();
  for (let i = 0; i < 40 && !ffSubsRec?.subs; i++) {
    await sleep(150);
    ffSubsRec = await ffDubRec();
  }
  check(ffSubsRec?.subs?.count === 23 && ffSubsRec.subs.lang === 'zh' && ffSubsRec.subs.reduced === true, `Firefox：选中英双语的字幕文件，只留中文那几行：${JSON.stringify(ffSubsRec?.subs)}`);
  const ffOverlay = () =>
    b.exec(
      `const host = document.querySelector('#movie_player [data-tubemuse="dubsubs"]'); const wrap = host?.shadowRoot?.querySelector('.wrap'); const line = host?.shadowRoot?.querySelector('.line');
       return wrap && line && !wrap.hidden ? { text: line.textContent, color: getComputedStyle(line).color } : null;`,
    );
  /** @type {any} */
  let ffSub = null;
  let ffSubOk = false;
  for (let i = 0; i < 60 && !ffSubOk; i++) {
    // 字幕层在视频页里读，配音的位置回侧边栏问（扩展接口只在扩展页面里有）：前后各问一次位置，字幕是这段时间里的某一句就算对
    const st0 = await dubState();
    await b.switchTo(dubPage);
    ffSub = await ffOverlay();
    await b.switchTo(handles.panel);
    const st1 = await dubState();
    const from = Math.floor((st0.dubTime - 0.4) / 4);
    const to = Math.floor((st1.dubTime + 0.4) / 4);
    ffSubOk = !!ffSub && Array.from({ length: to - from + 1 }, (_, k) => `第 ${from + k} 句中文配音`).includes(ffSub.text);
    if (!ffSubOk) await sleep(150);
  }
  check(ffSubOk && ffSub.color === 'rgb(255, 255, 255)', `Firefox：配音字幕层叠在播放器里，显示配音此刻说到的那一句（"${ffSub?.text}"，默认白字）`);
  await tap('[data-testid=dub-subs-show]');
  await b.switchTo(dubPage);
  await b.waitFor(`!document.querySelector('[data-tubemuse="dubsubs"]')`, { what: '去掉"显示"后字幕层拿掉' });
  check(true, 'Firefox：去掉"显示配音字幕"的勾，字幕层从页面上拿掉');
  await b.exec(`document.querySelector('video').pause(); return true;`);
  await b.switchTo(handles.panel);
  await tap('[data-testid=dub-subs-show]');
  await tap('[data-testid=dub-toggle]');
  await b.switchTo(dubPage);
  let ffBack = 0;
  for (let i = 0; i < 20 && Math.abs(ffBack - 1) > 0.005; i++) {
    ffBack = await b.exec(`return document.querySelector('video').volume;`);
    if (Math.abs(ffBack - 1) > 0.005) await sleep(150);
  }
  await b.switchTo(handles.panel);
  check(Math.abs(ffBack - 1) < 0.005, `Firefox：关闭配音，原声恢复（${ffBack}）`);
  // 从配音音频识别字幕（DECISIONS §91）：没有字幕文件时，在 Firefox 的侧边栏页面里把配音的 m4a 解码（AAC → decodeAudioData）、
  // 按停顿切句、一句一句发去转写、校对，存成这个配音的字幕（和字幕文件同一个键）
  await b.run(
    `const { secrets } = await browser.storage.local.get('secrets');
     await browser.storage.local.set({ secrets: { ...(secrets ?? {}), openaiApiKey: secrets?.openaiApiKey ?? 'e2e-openai-test-key-not-real' } });
     return true;`,
  );
  const ffSentBefore = dubTranscribes.length;
  await tap('[data-testid=dub-subs-asr]');
  await b.waitFor(`!!document.querySelector('[data-testid=dub-asr-estimate]')`, { what: '识别前先给预计花费' });
  const ffPlan = String(await b.exec(`return document.querySelector('[data-testid=dub-asr-plan]').textContent;`)).replace(/\s+/g, ' ');
  await tap('[data-testid=dub-asr-start]');
  await b.waitFor(`!!document.querySelector('[data-testid=dub-asr-done]') || !!document.querySelector('[data-testid=dub-asr-error]')`, { what: '从配音音频识别字幕', timeout: 90_000 });
  const ffAsr = await b.run(
    `const all = await browser.storage.local.get(null);
     return { subs: all.dubs?.dubVideo0001?.subs, cues: all['dubSubs:dubVideo0001']?.cues ?? [], left: 'dubAsr:dubVideo0001' in all, error: document.querySelector('[data-testid=dub-asr-error]')?.textContent ?? '' };`,
  );
  // 夹具：第 k 段音从 0.5 + 3k 秒响 1.8 秒；mock 转写从收到的音频里认出是第几段
  const ffKs = /** @type {any[]} */ (ffAsr.cues).map((c) => Number(/第(\d+)段/.exec(c.text)?.[1] ?? -1));
  const ffOff = /** @type {any[]} */ (ffAsr.cues).map((c, i) => c.start - (0.5 + 3 * i));
  check(
    ffPlan.includes('一句一句发往 OpenAI') && /预计约 \$0\.00\d+/.test(ffPlan) && ffAsr.subs?.source === 'asr' && ffAsr.subs.count === 30 && ffKs.every((k, i) => k === i) && ffAsr.cues.every((/** @type {any} */ c) => c.text.endsWith('（校）')) && !ffAsr.left && dubTranscribes.length - ffSentBefore === 30,
    `Firefox：从配音音频识别字幕——先给预计花费，30 句都识别出来、按顺序、校对过，存成这个配音的字幕${ffAsr.error ? `（出错：${ffAsr.error}）` : ''}`,
  );
  check(ffOff.length === 30 && ffOff.every((d) => d > -0.4 && d < 0.15), `Firefox：字幕的时间按配音文件自己的时间，每句的开始对得上那段音（句首留白 ${Math.min(...ffOff).toFixed(2)}～${Math.max(...ffOff).toFixed(2)} 秒）`);
  // 另存成 .srt：识别出的字幕由浏览器存进下载文件夹，文件名跟配音文件走
  const ffSrtBefore = downloaded();
  await tap('[data-testid=dub-subs-save-srt]');
  const ffSrtName = await waitDownload(ffSrtBefore, /\.srt$/);
  const ffSrt = readFileSync(join(downloads, ffSrtName), 'utf8').trim().split(/\n\n+/);
  check(ffSrtName === 'xyz-tones.srt' && ffSrt.length === 30 && /^1\n00:00:00,\d{3} --> 00:00:02,\d{3}\n配音第0段说的话（校）$/.test(ffSrt[0] ?? ''), `Firefox："另存成 .srt"——${ffSrtName}，${ffSrt.length} 句`);
  await tap('[data-testid=dub-remove]');
  await tap('[data-testid=dub-remove-yes]');
  await b.waitFor(`!!document.querySelector('[data-testid=dub-pick]')`, { what: '移除后回到选文件' });
  check(
    JSON.stringify(await b.run(`return (await browser.storage.local.get('dubs')).dubs;`)) === '{}' && (await b.run(`return 'dubSubs:dubVideo0001' in (await browser.storage.local.get(null));`)) === false,
    'Firefox：移除后对应关系清空，这个配音的字幕也删掉',
  );
  await closeTab(dubPage);

  console.log('\n[中文配音：保存完整双语视频（DECISIONS §83）——Firefox 里选原视频文件、离线合成、自动下载，不播放]');
  await tapText('配音', '[role=tab]');
  const fullPage = await openActiveTab(`${MOCK}/watch?v=dubFull00001`);
  await b.switchTo(fullPage);
  await b.waitFor(`(document.querySelector('video')?.readyState ?? 0) >= 2`, { timeout: 30_000, what: '视频可以播放' });
  await b.switchTo(handles.panel);
  await b.waitFor(`!!document.querySelector('[data-testid=dub-pick]')`, { what: '可以选文件' });
  /** 测试里没有文件对话框：把文件放进文件框（和你在对话框里选中一样触发 change） */
  const chooseFile = (/** @type {string} */ testId, /** @type {string} */ path, /** @type {string} */ name, /** @type {string} */ type) =>
    b.exec(
      `const bytes = Uint8Array.from(atob(arguments[0]), (c) => c.charCodeAt(0));
       const dt = new DataTransfer(); dt.items.add(new File([bytes], arguments[2], { type: arguments[3] }));
       const input = document.querySelector('[data-testid=' + arguments[1] + ']'); input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true })); return true;`,
      [readFileSync(path).toString('base64'), testId, name, type],
    );
  await chooseFile('dub-file', join(root, 'tests', 'fixtures', 'xyz-tones.m4a'), 'xyz-tones.m4a', 'audio/mp4');
  await b.waitFor(`!!document.querySelector('[data-testid=dub-done]')`, { timeout: 15_000, what: '关联好了' });
  // 一个对齐点：视频 8 秒 ↔ 中文 30.5 秒（和 Chrome 的测试一样）
  await b.run(`const { dubs } = await browser.storage.local.get('dubs'); dubs.dubFull00001.anchors = [{ video: 8, dub: 30.5 }]; await browser.storage.local.set({ dubs });`);
  await b.waitFor(`(document.querySelector('[data-testid=dub-full-about]')?.textContent ?? '').includes('全部 1 个对齐点') && !document.querySelector('[data-testid=dub-full-pick]').disabled`, { what: '可以选原视频文件' });
  // 带上原声字幕（DECISIONS §84）：默认勾着；这里事先选一个字幕文件（.srt），合成时写成视频里的一条字幕轨
  const FF_SRT = '1\n00:00:00,500 --> 00:00:03,000\nSo in college,\n\n2\n00:00:03,100 --> 00:00:06,000\nI was a government major,\n';
  await b.exec(
    `const dt = new DataTransfer(); dt.items.add(new File([arguments[0]], 'talk.en.srt', { type: 'application/x-subrip' }));
     const input = document.querySelector('[data-testid=dub-full-subs-file]'); input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true })); return true;`,
    [FF_SRT],
  );
  await b.waitFor(`(document.querySelector('[data-testid=dub-full-subs-chosen]')?.textContent ?? '').includes('2 句')`, { what: '字幕文件读出来了' });
  check((await b.exec(`return document.querySelector('[data-testid=dub-full-subs]').checked;`)) === true, 'Firefox："带上原声字幕"默认勾着，选的字幕文件读出 2 句');
  const fullBefore = downloaded();
  const fullStarted = Date.now();
  await chooseFile('dub-full-file', join(root, 'tests', 'fixtures', 'dub-source.mp4'), 'dub-source.mp4', 'video/mp4');
  const fullFile = await waitDownload(fullBefore, /_双语完整版\.mp4$/, 60_000);
  const fullWall = Date.now() - fullStarted;
  await b.waitFor(`document.querySelector('[data-testid=dub-export]')?.getAttribute('data-phase') === 'done'`, { what: '合成好了' });
  const fullDone = ((await text('[data-testid=dub-export-done]')) ?? '').replace(/\s+/g, ' ');
  check(fullWall < 8000 && fullDone.includes('全片 0:16') && fullDone.includes('画面原样照搬'), `Firefox：选好原视频文件后 ${(fullWall / 1000).toFixed(1)} 秒文件就下载好了（视频长 16 秒），没有播放：${fullDone}`);
  const fullBytes = readFileSync(join(downloads, fullFile));
  const sourceBytes = readFileSync(join(root, 'tests', 'fixtures', 'dub-source.mp4'));
  // 画面的数据原样在新文件里：原文件的数据区一开头就是第一帧画面（关键帧，2.5 KB），取它中间的 2000 个字节，在新文件里要能一字不差地找到
  const mdatAt = sourceBytes.indexOf(Buffer.from('mdat'));
  const keyframe = sourceBytes.subarray(mdatAt + 20, mdatAt + 2020);
  check(fullBytes.subarray(4, 8).toString() === 'ftyp' && mdatAt > 0 && fullBytes.includes(keyframe), `Firefox：新文件是 MP4，原文件第一帧画面的数据原样在里面（${fullBytes.length} 字节）`);
  const ffSubsLine = ((await text('[data-testid=dub-export-subs]')) ?? '').replace(/\s+/g, ' ');
  check(
    fullBytes.includes(Buffer.from('tx3g')) && fullBytes.includes(Buffer.from('So in college,')) && fullBytes.includes(Buffer.from('I was a government major,')) && ffSubsLine.includes('原声字幕：2 句') && ffSubsLine.includes('你选的字幕文件（talk.en.srt）'),
    `Firefox：新文件里有一条字幕轨，两句英文都在：${ffSubsLine.slice(0, 50)}…`,
  );
  await b.switchTo(fullPage);
  const fullInfo = await b.run(
    `const bytes = Uint8Array.from(atob(args[0]), (c) => c.charCodeAt(0));
     const ac = new AudioContext();
     const buf = await ac.decodeAudioData(bytes.buffer.slice(0));
     const ch = buf.getChannelData(0); const sr = buf.sampleRate;
     const amp = (hz, from, to) => { const a = Math.floor(from * sr), z = Math.min(ch.length, Math.floor(to * sr)), w = 2 * Math.PI * hz / sr; let re = 0, im = 0;
       for (let i = a; i < z; i++) { re += ch[i] * Math.cos(w * i); im -= ch[i] * Math.sin(w * i); } return z > a ? 2 * Math.sqrt(re * re + im * im) / (z - a) : -1; };
     const tones = []; for (let t = 0.5; t + 0.5 <= buf.duration - 0.5; t += 0.5) tones.push(amp(200, t, t + 0.5));
     let onset = -1; for (let s = 0; s < 4 && onset < 0; s += 0.005) if (amp(300, s, s + 0.02) > 0.15) onset = s;
     return { duration: buf.duration, tone: tones.sort((x, y) => x - y)[Math.floor(tones.length / 2)], first: amp(300, 1.2, 1.6), second: amp(320, 4.2, 4.6), jumped: amp(500, 8.7, 9.1), last: amp(540, 14.7, 15.1), wrong: amp(340, 8.7, 9.1), onset };`,
    [fullBytes.toString('base64')],
  );
  await b.switchTo(handles.panel);
  // 中文第 0、1 段音（300、320 Hz）在开头那一段；视频 8 秒处跳到中文 30.5 秒，之后是第 10、12 段（500、540 Hz）
  check(
    Math.abs(fullInfo.duration - 16) < 0.2 && Math.abs(fullInfo.tone - 0.16) < 0.02 && fullInfo.first > 0.2 && fullInfo.second > 0.2 && fullInfo.jumped > 0.2 && fullInfo.last > 0.2 && fullInfo.wrong < 0.05 && Math.abs(fullInfo.onset - 0.5) < 0.04,
    `Firefox：新文件的声音是整片（${Number(fullInfo.duration).toFixed(2)} 秒），原声按 80%（200 Hz 振幅 ${Number(fullInfo.tone).toFixed(3)}），中文按对齐点落在该在的时间上（1.4 秒 300 Hz ${Number(fullInfo.first).toFixed(2)}、4.4 秒 320 Hz ${Number(fullInfo.second).toFixed(2)}、8.9 秒 500 Hz ${Number(fullInfo.jumped).toFixed(2)}、14.9 秒 540 Hz ${Number(fullInfo.last).toFixed(2)}；第一段音在 ${Number(fullInfo.onset).toFixed(3)} 秒响起）`,
  );
  await tap('[data-testid=dub-remove]');
  await tap('[data-testid=dub-remove-yes]');
  await b.waitFor(`!!document.querySelector('[data-testid=dub-pick]')`, { what: '移除后回到选文件' });
  await closeTab(fullPage);

  console.log('\n[工具栏图标 → 打开 / 关上 Firefox 的侧边栏]');
  // Firefox 新装的扩展按钮收在"扩展"面板里：先固定到工具栏（就像你右键"固定到工具栏"），再真的点一下
  const widgetId = `${FIREFOX_E2E_ADDON_ID.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}-browser-action`;
  const pinned = await b.chrome(
    `const w = Services.wm.getMostRecentWindow('navigator:browser');
     w.CustomizableUI.addWidgetToArea(arguments[0], w.CustomizableUI.AREA_NAVBAR);
     return !!w.document.getElementById(arguments[0]);`,
    [widgetId],
  );
  check(pinned, `工具栏上有 TubeMuse 的按钮（${widgetId}）`);
  const sidebarState = () =>
    b.chrome(`const w = Services.wm.getMostRecentWindow('navigator:browser'); return { open: !!w.SidebarController?.isOpen, id: w.SidebarController?.currentID ?? '' };`);
  /** @param {boolean} open */
  const waitSidebar = async (open) => {
    const until = Date.now() + 8000;
    for (;;) {
      const st = await sidebarState();
      if (st.open === open && (!open || /sidebar-action/.test(st.id))) return st;
      if (Date.now() > until) return st;
      await sleep(250);
    }
  };
  const button = `#${widgetId} .unified-extensions-item-action-button`;
  await b.chromeClick(button);
  const opened = await waitSidebar(true);
  check(opened.open && opened.id.startsWith(widgetId.replace(/-browser-action$/, '')), `点工具栏上的 TubeMuse 图标：Firefox 的侧边栏打开了 TubeMuse（${opened.id || '没打开'}）`);
  const panelUrl = await b.chrome(
    `const w = Services.wm.getMostRecentWindow('navigator:browser'); return w.SidebarController?.browser?.contentDocument?.getElementById('webext-panels-browser')?.currentURI?.spec ?? '';`,
  );
  check(panelUrl === `${EXT}/sidepanel.html`, `侧边栏里装的是 TubeMuse 的侧边栏页面：${panelUrl}`);

  console.log('\n[当日日期：写进 Firefox 侧边栏的标题栏（DECISIONS §102）]');
  // 标题栏是浏览器自己的界面：这里读的是真的那个标题（#sidebar-panel-header 里的 h4）和「查看 → 侧栏」菜单里的那一项
  const titleBar = () =>
    b.chrome(
      `const d = Services.wm.getMostRecentWindow('navigator:browser').document;
       const h = d.getElementById('sidebar-panel-header')?.shadowRoot?.querySelector('.sidebar-panel-title');
       return { title: h?.textContent ?? '', clipped: h ? h.scrollWidth > Math.ceil(h.getBoundingClientRect().width) : null, menu: d.querySelector('menuitem[id*="sidebar-action"]')?.getAttribute('label') ?? '' };`,
    );
  /** @param {(s: { title: string; clipped: boolean | null; menu: string }) => boolean} ok */
  const waitTitleBar = async (ok) => {
    const until = Date.now() + 8000;
    for (;;) {
      const st = await titleBar();
      if (ok(st) || Date.now() > until) return st;
      await sleep(250);
    }
  };
  const DATE_LINE = /^\d{4}年\d{1,2}月\d{1,2}日 · 农历闰?[正二三四五六七八九十冬腊]月(初[一二三四五六七八九十]|[十廿][一二三四五六七八九]|[二三]十) · [甲乙丙丁戊己庚辛壬癸][子丑寅卯辰巳午未申酉戌亥]年 · [鼠牛虎兔龙蛇马羊猴鸡狗猪]年 · (今日|明日|\d+天后)\S{2}$/;
  const todays = () => [new Date(), new Date(Date.now() - 60_000)].map((d) => `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`);
  // 版本号（DECISIONS §114）：标题栏里"TubeMuse"后面先是版本号——就是 manifest 里的那个（about:addons 显示的同一个值），然后才是日期
  const installed = await b.run(`const m = browser.runtime.getManifest(); return { version: m.version, title: m.sidebar_action.default_title };`);
  const TITLE_HEAD = `TubeMuse ${installed.version}　`;
  const dated = await waitTitleBar((st) => st.title.startsWith(TITLE_HEAD));
  check(
    /^\d+(\.\d+){0,3}$/.test(installed.version) && installed.title === 'TubeMuse' && dated.title.startsWith(TITLE_HEAD),
    `打开侧边栏：标题栏里"TubeMuse"右边紧跟着 manifest 里的版本号（${installed.version}）——${dated.title}`,
  );
  const titleLine = dated.title.slice(TITLE_HEAD.length);
  check(dated.title.startsWith(TITLE_HEAD) && DATE_LINE.test(titleLine) && todays().some((d) => titleLine.startsWith(`${d} · `)), `版本号后面是今天的日期——${dated.title}`);
  // 侧边栏页面里（从同一个扩展的标签页看过去）：标题栏放不下、被浏览器截断时，页面顶部补一行完整的；放得下就不重复
  await b.switchTo(handles.panel);
  const inSidebar = () => b.exec(`const v = browser.extension.getViews({ type: 'sidebar' })[0]; return v ? { width: v.innerWidth, line: v.document.querySelector('[data-testid=today]')?.textContent ?? null } : null;`);
  const setSidebarWidth = (/** @type {number} */ px) =>
    b.chrome(`const w = Services.wm.getMostRecentWindow('navigator:browser'); if (w.outerWidth < 1400) w.resizeTo(1500, 900); const box = w.document.getElementById('sidebar-box'); box.style.width = arguments[0] + 'px'; box.setAttribute('width', String(arguments[0])); return true;`, [px]);
  /** @param {(v: { width: number; line: string | null } | null, bar: { clipped: boolean | null }) => boolean} ok */
  const waitInSidebar = async (ok) => {
    const until = Date.now() + 8000;
    for (;;) {
      const [v, bar] = [await inSidebar(), await titleBar()];
      if (ok(v, bar) || Date.now() > until) return { v, bar };
      await sleep(250);
    }
  };
  await setSidebarWidth(320);
  const narrow = await waitInSidebar((v, bar) => !!v && v.width < 400 && bar.clipped === true && v.line !== null);
  check(narrow.bar.clipped === true && narrow.v?.line === titleLine, `侧边栏窄（${narrow.v?.width}px）、标题栏被截断时：页面顶部补一行完整的——${narrow.v?.line}`);
  await setSidebarWidth(760);
  const wide = await waitInSidebar((v, bar) => !!v && v.width > 700 && bar.clipped === false && v.line === null);
  check(wide.bar.clipped === false && wide.v?.line === null, `侧边栏宽（${wide.v?.width}px）、标题栏放得下时：页面里不重复显示`);
  // 真的侧边栏里、日期在标题栏里时：页面第一行只有「立即同步」和时间，靠右（DECISIONS §156）。只改状态，不发请求
  const cloudWas = await b.run(`return (await browser.storage.local.get('cloudSync')).cloudSync ?? null;`);
  await b.run(`await browser.storage.local.set({ cloudSync: { enabled: true, account: { id: 'anna', email: 'anna@example.com', name: '' }, dev: 'sidetest', runningAt: Date.now() } });`);
  const sideRow = () => b.exec(`const v = browser.extension.getViews({ type: 'sidebar' })[0]; const el = v?.document.querySelector('[data-testid=sync-now]'); if (!el) return null; const r = el.getBoundingClientRect(); return { text: el.textContent, top: r.top, right: v.document.documentElement.clientWidth - r.right, day: !!v.document.querySelector('[data-testid=today]'), above: r.bottom <= v.document.querySelector('.brand').getBoundingClientRect().top };`);
  let row = await sideRow();
  for (const end = Date.now() + 8000; !row && Date.now() < end; row = await sideRow()) await sleep(200);
  check(row?.text === '尚未同步正在同步…' && row.top < 12 && row.right < 14 && !row.day && row.above, `真的侧边栏里：标题栏正下方第一行、最右边，还没成功过写"尚未同步"（${JSON.stringify(row)}）`);
  await b.run(`if (args[0]) await browser.storage.local.set({ cloudSync: args[0] }); else await browser.storage.local.remove('cloudSync');`, [cloudWas]);
  check((await text('[data-testid=today]')) === titleLine, '把侧边栏页面当普通标签页打开时（不在侧边栏里）：日期显示在页面顶部');
  // 侧边栏关上后页面改不回标题（Firefox 不处理卸载时发出的调用）：后台在零点的闹钟和例行检查时改回去
  const alarmAt = await b.run(`return (await browser.alarms.get('tubemuse-today-title'))?.scheduledTime ?? 0;`);
  const midnight = new Date();
  midnight.setHours(24, 0, 0, 0);
  check(Math.abs(alarmAt - midnight.getTime()) < 5000, `订了零点的闹钟（${new Date(alarmAt).toString()}）`);
  const ringAlarm = async () => {
    await b.run(`await browser.alarms.create('tubemuse-today-title', { when: Date.now() + 100 });`);
    await sleep(1200);
  };
  await ringAlarm();
  check((await titleBar()).title === dated.title, '侧边栏开着时闹钟响：标题不动（开着的由页面自己按当天的日期写）');
  await b.chromeClick(button);
  const closed = await waitSidebar(false);
  check(!closed.open, '再点一下：侧边栏关上');
  await ringAlarm();
  const tidied = await waitTitleBar((st) => st.menu === 'TubeMuse');
  check(tidied.menu === 'TubeMuse', `侧边栏关着时闹钟响：「查看 → 侧栏」菜单里的标题改回"${tidied.menu}"，不留旧日期（菜单里只是名字，不带版本号）`);
  await b.chromeClick(button);
  await waitSidebar(true);
  const again = await waitTitleBar((st) => st.title.startsWith(TITLE_HEAD));
  check(again.title === dated.title || todays().some((d) => again.title.startsWith(`${TITLE_HEAD}${d} · `)), `再打开：标题栏重新写上版本号和当时的日期——${again.title}`);
  await b.chromeClick(button);
  await waitSidebar(false);
} catch (e) {
  failures++;
  console.error('\n✘ Firefox e2e 异常：', e);
  try {
    for (const h of await b.handles()) {
      await b.switchTo(h);
      await b.screenshot(join(shots, `error-${h.slice(0, 8)}.png`)).catch(() => undefined);
    }
  } catch {
    // 浏览器已经出问题了
  }
} finally {
  // 红线：除本机 mock 以外没有请求能出去（代理是死的）；这里核对 mock 只收到了预期的几类请求
  const paths = [...new Set(requests.map((r) => r.path.split('/').slice(0, 2).join('/')))];
  // /xpage 是故事读的仿 X 帖子页（页面本身，DECISIONS §88）；/suno、/sunoimg 是仿 Suno 页面和它的封面（页面自己和侧边栏的 <img> 载入，DECISIONS §98）；/qqmusic 是仿 QQ 音乐的页面本身（DECISIONS §111）；/mchat 是仿 Muse 的页面本身（DECISIONS §115）；/mgtv、/dedao 是仿芒果TV、仿得到的页面和它们自己取的视频（DECISIONS §153、§163）
  check(paths.every((p) => ['/youtube', '/oauth', '/anthropic', '/openai', '/thumb', '/watch', '/media', '/api', '/mgtv', '/dedao', '/xhs', '/gmail', '/hn', '/xpage', '/xyz', '/xyzimg', '/xyzmedia', '/suno', '/sunoimg', '/qqmusic', '/mchat', '/drive', '/upload', '/favicon.ico'].includes(p)), `mock 只收到预期的请求：${paths.join(' ')}`);
  // 扩展自己的报错（后台、页面、内容脚本）：Firefox 打到标准输出的 JavaScript 错误
  const extErrors = log.filter((l) => /JavaScript error|console\.error|Uncaught/.test(l) && (l.includes(UUID) || /content-[\w-]+\.js|TubeMuse/.test(l)));
  check(extErrors.length === 0, `扩展没有报错${extErrors.length ? `：\n    ${extErrors.slice(0, 10).join('\n    ')}` : ''}`);
  await m.send('Marionette:Quit').catch(() => undefined);
  m.close();
  await sleep(500);
  proc.kill();
  server.close();
  rmSync(work, { recursive: true, force: true });
}

console.log(failures ? `\n✘ Firefox e2e 失败 ${failures} 项（截图在 test-results/e2e-firefox/）` : `\n✔ Firefox e2e 全部通过（截图在 test-results/e2e-firefox/）`);
process.exit(failures ? 1 : 0);
