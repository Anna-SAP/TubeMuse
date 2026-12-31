// @ts-check
// 正式构建（dist/）冒烟测试：manifest / CSP 能被 Chromium 接受，侧边栏与设置页能渲染，
// 打开页面时不发出任何网络请求（所有外部请求都被拦截并记为失败）。
import { chromium } from 'playwright';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const extDir = join(root, 'dist');
let failures = 0;
/** @param {boolean} cond @param {string} msg */
function check(cond, msg) {
  console.log(`${cond ? '  ✔' : '  ✘'} ${msg}`);
  if (!cond) failures++;
}

const userDataDir = mkdtempSync(join(tmpdir(), 'tubemuse-smoke-'));
const context = await chromium.launchPersistentContext(userDataDir, {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`, '--disable-background-networking', '--disable-component-update', '--no-first-run'],
});
/** @type {string[]} */
const external = [];
await context.route('**/*', (route) => {
  const url = route.request().url();
  if (url.startsWith('chrome-extension://')) return route.continue();
  external.push(url);
  return route.abort();
});
/** @type {string[]} */
const errors = [];
try {
  let [sw] = context.serviceWorkers();
  sw ??= await context.waitForEvent('serviceworker');
  const extId = new URL(sw.url()).host;
  check(/^[a-p]{32}$/.test(extId), `正式版加载成功，扩展 ID：${extId}`);
  const manifest = await sw.evaluate(() => /** @type {any} */ (globalThis).chrome.runtime.getManifest());
  check(!!manifest.content_security_policy, 'CSP 已生效');
  // 版本号显示在侧边栏标题栏里（DECISIONS §114）：Chrome 的标题栏取 manifest 的 short_name——必须是"名字 + 这一版的版本号"，名字本身不带版本号
  const builtVersion = JSON.parse(readFileSync(join(extDir, 'manifest.json'), 'utf8')).version;
  check(
    manifest.name === 'TubeMuse' && /^\d+(\.\d+){0,3}$/.test(manifest.version) && manifest.version === builtVersion && manifest.short_name === `TubeMuse ${manifest.version}`,
    `侧边栏标题栏的文字（short_name）是"名字 + 版本号"，和扩展管理页显示的版本一致：${manifest.short_name}（name：${manifest.name}，version：${manifest.version}）`,
  );
  const scripts = (manifest.content_scripts ?? []).map((/** @type {any} */ c) => ({ js: c.js.join(','), matches: c.matches.join(','), world: c.world ?? 'ISOLATED' }));
  check(
    JSON.stringify(scripts) ===
      JSON.stringify([
        { js: 'content-tracker.js', matches: 'https://www.youtube.com/*', world: 'ISOLATED' },
        { js: 'content-subtitles.js', matches: 'https://www.youtube.com/*', world: 'ISOLATED' },
        { js: 'content-clipper.js', matches: 'https://www.youtube.com/*,https://www.xiaohongshu.com/*,https://www.rednote.com/*,https://x.com/*,https://www.kubb.tv/*,https://www.instagram.com/*,https://www.douyin.com/*,https://www.bilibili.com/*,https://v.youku.com/*,https://v.qq.com/*,https://www.iqiyi.com/*,https://www.mgtv.com/*,https://www.dedao.cn/*', world: 'ISOLATED' },
        { js: 'content-multicc-bridge.js', matches: 'https://www.youtube.com/*', world: 'MAIN' },
        { js: 'content-multicc.js', matches: 'https://www.youtube.com/*', world: 'ISOLATED' },
        { js: 'content-xhs-bridge.js', matches: 'https://www.xiaohongshu.com/*,https://www.rednote.com/*', world: 'MAIN' },
        { js: 'content-xhs.js', matches: 'https://www.xiaohongshu.com/*,https://www.rednote.com/*', world: 'ISOLATED' },
        { js: 'content-bili.js', matches: 'https://www.bilibili.com/*', world: 'ISOLATED' },
        { js: 'content-email.js', matches: 'https://mail.google.com/*', world: 'ISOLATED' },
        { js: 'content-hn.js', matches: 'https://news.ycombinator.com/*', world: 'ISOLATED' },
        { js: 'content-xyz.js', matches: 'https://www.xiaoyuzhoufm.com/*', world: 'ISOLATED' },
        { js: 'content-dub.js', matches: 'https://www.youtube.com/*', world: 'ISOLATED' },
        { js: 'content-dub-subs.js', matches: 'https://www.youtube.com/*', world: 'ISOLATED' },
        { js: 'content-suno.js', matches: 'https://suno.com/*', world: 'ISOLATED' },
        { js: 'content-qqmusic.js', matches: 'https://y.qq.com/*', world: 'ISOLATED' },
        { js: 'content-muse.js', matches: 'https://muse.ai/*', world: 'ISOLATED' },
        { js: 'content-muse-pin.js', matches: 'https://muse.ai/*', world: 'ISOLATED' },
        { js: 'content-xcontext.js', matches: 'https://x.com/*', world: 'ISOLATED' },
        { js: 'content-voice-swap.js', matches: 'https://www.youtube.com/*,https://www.xiaohongshu.com/*,https://www.rednote.com/*,https://x.com/*,https://www.kubb.tv/*,https://www.instagram.com/*,https://www.douyin.com/*,https://www.bilibili.com/*,https://v.youku.com/*,https://v.qq.com/*', world: 'ISOLATED' },
      ]),
    `观看追踪、自动字幕、多语字幕脚本只注入 www.youtube.com，小红书脚本只注入小红书网页版，邮件脚本只注入 mail.google.com，Hacker News 脚本只注入 news.ycombinator.com（DECISIONS §157），小宇宙脚本只注入小宇宙网页版，中文配音脚本和配音字幕脚本只注入 www.youtube.com，B 站的发布时间与收藏脚本只注入 www.bilibili.com，Suno 的播放条脚本只注入 suno.com，QQ 音乐的单曲页脚本只注入 y.qq.com（DECISIONS §111），Muse 的聊天列表脚本只注入 muse.ai（DECISIONS §115），片段录制脚本注入 YouTube、小红书、X、酷播、Instagram、抖音、B 站、优酷、腾讯视频、爱奇艺（同一条、只注入一次），换声脚本注入除爱奇艺以外的这些视频站（DECISIONS §103、§107），只有两个页面内助手在页面环境（${scripts.map((/** @type {{ js: string; matches: string; world: string }} */ s) => `${s.js} → ${s.matches} ${s.world}`).join('；')}）`,
  );
  check(
    JSON.stringify([...manifest.permissions].sort()) === JSON.stringify(['activeTab', 'alarms', 'contextMenus', 'identity', 'scripting', 'sidePanel', 'storage', 'unlimitedStorage']) &&
      !['tabs', 'tabCapture', 'offscreen', 'downloads', 'desktopCapture', 'webRequest', 'declarativeNetRequest'].some((p) => manifest.permissions.includes(p)),
    `权限最小化（自动字幕与片段录制没有新增权限：不用 tabCapture / downloads；scripting、activeTab、contextMenus 只给「故事」读页面，DECISIONS §88）：${manifest.permissions.join(', ')}`,
  );
  check(!manifest.web_accessible_resources, '没有向网页暴露任何扩展文件');
  check(manifest.commands?.['toggle-subtitles']?.suggested_key?.default === 'Alt+Shift+S', '快捷键 Alt+Shift+S 开关字幕');
  check(manifest.commands?.['toggle-clip-recording']?.suggested_key?.default === 'Alt+Shift+R', '快捷键 Alt+Shift+R 开始 / 停止录制片段');
  check(manifest.commands?.['toggle-multi-captions']?.suggested_key?.default === 'Alt+Shift+C', '快捷键 Alt+Shift+C 开关多语字幕');
  // 授权走 launchWebAuthFlow：不再需要 manifest 的 oauth2（那是 getAuthToken 专用，依赖浏览器级 Google 登录）
  check(!manifest.oauth2 && manifest.permissions.includes('identity'), 'manifest 不含 oauth2，授权走 launchWebAuthFlow');
  check(
    JSON.stringify(manifest.optional_host_permissions) === JSON.stringify(['https://*/*', 'http://*/*']) && !manifest.host_permissions.some((/** @type {string} */ h) => /^\w+:\/\/\*\//.test(h) || h === '<all_urls>'),
    '「故事」要的网站权限是可选的：安装时不要任何网站，你同意了才为那一个网站要（DECISIONS §88）',
  );
  check(manifest.commands?.['story-read']?.suggested_key?.default === 'Alt+Shift+G', '快捷键 Alt+Shift+G 读当前页面的故事');
  const connect = /connect-src ([^;]+)/.exec(manifest.content_security_policy.extension_pages)?.[1]?.trim().split(/\s+/) ?? [];
  const expected = ['https://www.googleapis.com', 'https://oauth2.googleapis.com', 'https://api.anthropic.com', 'https://api.openai.com', 'https://api.x.com', 'https://www.douban.com', 'https://media.xyzcdn.net', 'https://api.bilibili.com', 'https://www.xiaoyuzhoufm.com', 'http://127.0.0.1:47800'];
  check(JSON.stringify([...connect].sort()) === JSON.stringify([...expected].sort()), `网络出口白名单只有官方 API、豆瓣 RSS、小宇宙的音频 CDN 与公开节目页（只读关注的节目的最新单集，DECISIONS §94）、B 站的公开接口（只查发布时间，DECISIONS §92），外加这台电脑自己的换声伴随服务（127.0.0.1，声音不出本机，DECISIONS §103）：${connect.join(' ')}`);
  check(connect.filter((o) => o.startsWith('http://')).join() === 'http://127.0.0.1:47800', '白名单里唯一不是 https 的地址是本机回环地址上的换声伴随服务：没有别的明文地址，也没有局域网或通配地址');
  check(JSON.stringify([...manifest.host_permissions].sort()) === JSON.stringify(expected.map((o) => `${o}/*`).sort()), 'host_permissions 与 connect-src 一致');
  const img = /img-src ([^;]+)/.exec(manifest.content_security_policy.extension_pages)?.[1]?.trim().split(/\s+/) ?? [];
  const doubanImg = img.filter((o) => o.endsWith('.doubanio.com'));
  check(doubanImg.length === 9 && doubanImg.every((o) => /^https:\/\/img[1-9]\.doubanio\.com$/.test(o)), `豆瓣图片域名只出现在 img-src：${doubanImg.length} 个`);
  check(img.includes('https://image.xyzcdn.net') && !connect.includes('https://image.xyzcdn.net'), '小宇宙的封面域名只出现在 img-src（只作图片加载）');
  check(img.includes('https://cdn2.suno.ai') && !connect.some((o) => /suno\.(?:com|ai)$/.test(o)) && !img.some((o) => /suno\.(?:com|ai)$/.test(o) && o !== 'https://cdn2.suno.ai'), 'Suno 只有封面的图片 CDN 出现在 img-src（只作图片加载），没有任何 Suno 的地址在网络出口里（DECISIONS §98）');
  check(![...connect, ...img].some((o) => /(?:^|\.)(?:y\.qq\.com|gtimg\.cn)$/.test(o)), 'QQ 音乐没有任何地址在网络出口或 img-src 里：收藏只读页面上已有的，不向 QQ 音乐发请求、不加载它的封面（DECISIONS §111）');
  check(
    ![...connect, ...img, ...manifest.host_permissions].some((o) => /(?:^|[/.])(?:muse|meta)\.ai(?:$|\/)/.test(o)),
    'Muse 没有任何地址在网络出口、img-src 或 host_permissions 里：聊天列表只读页面上已有的，扩展不向 Muse 发请求（DECISIONS §115）',
  );
  for (const page of ['sidepanel.html', 'options.html', 'mic-permission.html']) {
    const p = await context.newPage();
    p.on('console', (m) => m.type() === 'error' && errors.push(`${page}: ${m.text()}`));
    p.on('pageerror', (e) => errors.push(`${page}: ${e.message}`));
    await p.goto(`chrome-extension://${extId}/${page}`);
    await p.waitForTimeout(800);
    // 这句提示要等设置和授权状态从存储里读出来才画：机器慢时 800 毫秒不够，等到它出来（最多 10 秒）再看
    if (page === 'sidepanel.html') await p.waitForFunction(() => /配置 Google OAuth 客户端|连接 YouTube/.test(document.body.textContent ?? ''), null, { timeout: 10_000 }).catch(() => undefined);
    const text = (await p.locator('body').textContent()) ?? '';
    check(text.trim().length > 20, `${page} 正常渲染`);
    if (page === 'sidepanel.html') check(text.includes('配置 Google OAuth 客户端') || text.includes('连接 YouTube'), '未配置时侧边栏提示下一步该做什么');
    if (page === 'sidepanel.html') {
      // 「问 muse」：当前标签页（就是这个扩展页面）不是视频页，点了只说明原因；不向 muse.ai 或任何地方发请求（下面统一检查）
      // 按钮是一张图：正式版的产物里带着这张图，页面的 CSP 也放它过
      check(
        await p.getByTestId('muse-ask').evaluate((el) => {
          const img = el.querySelector('img');
          return !!img && img.complete && img.naturalWidth > 0;
        }),
        '「问 muse」按钮上的图加载出来了',
      );
      await p.getByTestId('muse-ask').click();
      await p.getByTestId('muse-error').waitFor({ timeout: 5000 });
      check((await p.getByTestId('muse-package').count()) === 0, '侧边栏顶部有「问 muse」；当前标签页不是视频页时只说明原因，不生成咨询包');
    }
    await p.close();
  }
} catch (e) {
  failures++;
  console.error('✘ 冒烟测试异常：', e);
} finally {
  await context.close();
  rmSync(userDataDir, { recursive: true, force: true });
}
check(external.length === 0, `打开页面时没有任何网络请求${external.length ? `：${external.join(', ')}` : ''}`);
check(errors.length === 0, `没有控制台错误${errors.length ? `：\n    ${errors.join('\n    ')}` : ''}`);
console.log(failures ? `\n✘ 正式版冒烟测试失败 ${failures} 项` : '\n✔ 正式版冒烟测试通过');
process.exit(failures ? 1 : 0);
