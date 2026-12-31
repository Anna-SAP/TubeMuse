// @ts-check
// 片段录制与 Capture：YouTube，然后是小红书（含发布时间、收藏）、X、Instagram、抖音、酷播、B 站、优酷、腾讯视频、爱奇艺、芒果TV、得到、YouTube Shorts。
// 这几个站放在同一组里按顺序跑：Capture 的序号是跨站连着排的，后面各站的检查接着前面的序号。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, MOCK, shots } from '../harness.mjs';
import { BILI_EPISODE, BILI_FESTIVAL, BILI_PREVIEW_SECONDS, BILI_SEASON, BILI_VIDEO } from '../bili-pages.mjs';
import { DOUYIN_NEXT, DOUYIN_SEARCH_TITLE, DOUYIN_VIDEO } from '../douyin-pages.mjs';
import { IG_FEED_POST, IG_PLAIN_POST } from '../ig-pages.mjs';
import { KUBB_AD_SECONDS, KUBB_EPISODE, KUBB_MOVIE, KUBB_SHOW } from '../kubb-pages.mjs';
import { YOUKU_EP1, YOUKU_EP4, YOUKU_SHOW } from '../youku-pages.mjs';
import { QQ_AD_SECONDS, QQ_COVER, QQ_EP16, QQ_EP2, QQ_PREVIEW_SECONDS } from '../qq-pages.mjs';
import { IQIYI_AD_SECONDS, IQIYI_EP1, IQIYI_EP2, IQIYI_PAUSE_AD_SECONDS, IQIYI_PREVIEW_SECONDS } from '../iqiyi-pages.mjs';
import { MGTV_ALBUM, MGTV_EP1, MGTV_EP2, MGTV_MID_AD_SECONDS, MGTV_PREVIEW_SECONDS } from '../mgtv-pages.mjs';
import { DEDAO_ACTIVITY, DEDAO_AUDIO_LESSON, DEDAO_LESSON1, DEDAO_LESSON2, DEDAO_LIVE, DEDAO_PROMO_SECONDS, DEDAO_REPLAY } from '../dedao-pages.mjs';
import { SHORT_A, SHORT_B, SHORTS_STALE_WATCH_SECONDS } from '../shorts-pages.mjs';
import { X_BROADCAST, X_FEED_POST, X_GIF_POST, X_LIVE, X_POST, X_TEXT_POST, mountXPlayer } from '../x-pages.mjs';
import { XHS_L1, XHS_L2, XHS_L3, XHS_LATEST, XHS_N1, XHS_N2, XHS_N3, XHS_N4, XHS_PINNED, XHS_THEIRS, XHS_UID, XHS_V1 } from '../xhs-pages.mjs';

/** @param {import('../harness.mjs').Harness} t */
export async function clips(t) {
  const { context, sw, options, requests, consoleErrors } = t;
  const panel = await t.openPanel();

  // ───────────────────────── 片段录制 ─────────────────────────
  console.log('\n[片段录制：设置]');
  await options.bringToFront();
  await options.reload();
  await options.locator('#clips').waitFor();
  check(((await options.locator('#clips').textContent()) ?? '').includes('14. 片段录制') && (await options.getByTestId('clips-enabled').isChecked()), '设置页有"片段录制"一节（多语字幕之后顺延为 14），默认启用');
  const xhsSection = (await options.locator('#xhs').textContent()) ?? '';
  check(
    xhsSection.includes('15. 小红书') &&
      (await options.getByTestId('xhs-enabled').isChecked()) &&
      (await options.getByTestId('xhs-show-time').isChecked()) &&
      (await options.getByTestId('xhs-show-save').isChecked()) &&
      (await options.getByTestId('xhs-record-latest').isChecked()),
    '设置页有"小红书"一节（片段录制之后为 15），默认启用、显示时间与收藏按钮、记下收藏的博主的最新笔记',
  );
  check(((await options.locator('#data').textContent()) ?? '').includes('17. 数据'), '"数据"一节顺延为 17');
  check(((await options.locator('#email').textContent()) ?? '').includes('16. 文章') && (await options.getByTestId('email-enabled').isChecked()), '设置页有"文章"一节（小红书之后为 16），默认启用');
  const sw2 = context.serviceWorkers()[0] ?? sw;
  const manifest2 = await sw2.evaluate(() => /** @type {any} */ (globalThis).chrome.runtime.getManifest());
  check(manifest2.commands?.['toggle-clip-recording']?.suggested_key?.default === 'Alt+Shift+R', '快捷键 Alt+Shift+R 开始 / 停止录制');
  check(!['downloads', 'tabCapture', 'offscreen', 'desktopCapture'].some((p) => manifest2.permissions.includes(p)), `片段录制没有新增权限：${manifest2.permissions.join(', ')}`);

  /** 在页面里解析录到的片段：文件头、时长、画面尺寸、声音响度、画面底部（字幕处）与上部的亮像素数 */
  const analyzeClip = async (/** @type {import('playwright').Page} */ page, /** @type {string} */ file) => {
    const b64 = readFileSync(file).toString('base64');
    return page.evaluate(async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const blob = new Blob([bytes]);
      const url = URL.createObjectURL(blob);
      const v = document.createElement('video');
      v.muted = true;
      v.src = url;
      await new Promise((resolve, reject) => {
        v.onloadedmetadata = resolve;
        v.onerror = () => reject(new Error('片段无法播放'));
      });
      // MediaRecorder 录的 WebM 不写总时长：跳到末尾让浏览器算出来
      if (!Number.isFinite(v.duration)) {
        v.currentTime = 1e9;
        await new Promise((r) => (v.onseeked = r));
      }
      const duration = v.duration;
      v.currentTime = Math.min(duration / 2, 1);
      await new Promise((r) => (v.onseeked = r));
      const c = document.createElement('canvas');
      c.width = v.videoWidth;
      c.height = v.videoHeight;
      const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
      g.drawImage(v, 0, 0);
      const bright = (/** @type {number} */ y0, /** @type {number} */ y1) => {
        const d = g.getImageData(0, Math.floor(c.height * y0), c.width, Math.floor(c.height * (y1 - y0))).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 600) n++;
        return n;
      };
      // 文件头里没有声音轨（声音数据可能还在文件里，但播放器读不到）时解不出声音：响度记 0
      const ac = new AudioContext();
      let rms = 0;
      try {
        const ch = (await ac.decodeAudioData(await blob.arrayBuffer())).getChannelData(0);
        let s = 0;
        for (let i = 0; i < ch.length; i++) s += ch[i] * ch[i];
        rms = Math.sqrt(s / ch.length);
      } catch {
        // 没有可解码的声音轨
      }
      URL.revokeObjectURL(url);
      void ac.close();
      return { head: Array.from(bytes.slice(0, 12)), duration, width: v.videoWidth, height: v.videoHeight, rms, bottomBright: bright(0.8, 0.95), topBright: bright(0.05, 0.6) };
    }, b64);
  };
  /** MP4（第 4–8 字节是 ftyp）或 WebM（EBML 头 1A 45 DF A3） */
  const container = (/** @type {number[]} */ head) => (String.fromCharCode(...head.slice(4, 8)) === 'ftyp' ? 'mp4' : head.slice(0, 4).join(',') === '26,69,223,163' ? 'webm' : 'unknown');
  const clipLog = () => panel.evaluate(() => /** @type {any} */ (globalThis).chrome.storage.local.get('clipLog').then((/** @type {any} */ r) => r.clipLog ?? []));
  const clipStatus = panel.getByTestId('clip-status');
  const recordedSec = async () => parseTimecodeText((await panel.getByTestId('clip-recorded').textContent()) ?? '');
  const parseTimecodeText = (/** @type {string} */ t) => t.split(':').reduce((a, x) => a * 60 + Number(x), 0);
  const playButton = panel.getByTestId('clip-play');
  /**
   * 「⏸ 暂停 / ▶ 播放」（DECISIONS §129）在这个站上真的控制得了正在看的那个视频：点两下（先变成另一种，再变回来），
   * 每一下都等页面上的 <video> 变了、按钮上的字也跟着变。做完放回原来的位置，不影响后面的检查。
   * expr：页面里取这个 <video> 的式子
   */
  const playPauseWorks = async (/** @type {import('playwright').Page} */ page, /** @type {string} */ expr, /** @type {string} */ site) => {
    const read = () => /** @type {Promise<{ paused: boolean, t: number }>} */ (page.evaluate(`(() => { const v = ${expr}; return { paused: v.paused, t: v.currentTime }; })()`));
    const before = await read();
    for (const pause of before.paused ? [false, true] : [true, false]) {
      await playButton.filter({ hasText: pause ? '暂停' : '播放' }).click();
      await page.waitForFunction(`(${expr}).paused === ${pause}`, null, { timeout: 5000 });
      await playButton.filter({ hasText: pause ? '播放' : '暂停' }).waitFor({ timeout: 5000 });
    }
    // 等上一下做完（按钮重新可用）再放回原处
    await playReady();
    await page.evaluate(`(() => { (${expr}).currentTime = ${before.t}; })()`);
    check((await read()).paused === before.paused && (await panel.locator('.clips [role=alert]').count()) === 0, `${site}：侧边栏的播放 / 暂停控制得了正在看的这个视频，按钮跟着它变`);
  };
  /** 上一次点击已经有了回话，按钮重新可用 */
  const playReady = () => panel.waitForFunction(() => /** @type {HTMLButtonElement | null} */ (document.querySelector('[data-testid=clip-play]'))?.disabled === false, null, { timeout: 5000 });

  console.log('\n[片段录制：自由录制 → 暂停 / 广告时自动暂停 → 停止并保存 → 浏览器存进下载文件夹 → 记一笔]');
  await panel.bringToFront();
  await panel.getByRole('tab', { name: '片段', exact: true }).click();
  const [clipPage] = await Promise.all([
    context.waitForEvent('page'),
    panel.evaluate((url) => /** @type {any} */ (globalThis).chrome.tabs.create({ url, active: true }), `${MOCK}/watch?v=clipFree0001`),
  ]);
  clipPage.on('pageerror', (e) => consoleErrors.push(`clip watch pageerror: ${e.message}`));
  clipPage.on('console', (m) => m.type() === 'error' && consoleErrors.push(`clip watch: ${m.text()}`));
  await clipPage.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2, null, { timeout: 30000 });
  await clipPage.evaluate(() => /** @type {HTMLVideoElement} */ (document.querySelector('video')).play());
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  const clipPlayerHtml = () => clipPage.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('movie_player')).outerHTML.replace(/ class="[^"]*"/, ''));
  const playerBefore = await clipPlayerHtml();
  const requestsBeforeClip = requests.length;
  const freeStartedAt = Date.now();
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  const badge = await sw2.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const [t] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('clipFree0001'));
    return c.action.getBadgeText({ tabId: t.id });
  });
  check(badge === 'REC', `录制中工具栏图标显示 REC（实际："${badge}"）`);
  await clipPage.waitForTimeout(2500);
  await clipPage.evaluate(() => /** @type {HTMLVideoElement} */ (document.querySelector('video')).pause());
  await clipStatus.filter({ hasText: '视频已暂停' }).waitFor({ timeout: 5000 });
  const atPause = await recordedSec();
  await clipPage.waitForTimeout(1500);
  check((await recordedSec()) === atPause, `视频暂停时录制自动暂停、不计时（停在 ${atPause} 秒）`);
  // 模拟广告：YouTube 播广告时给播放器加 ad-showing
  await clipPage.evaluate(() => {
    /** @type {HTMLElement} */ (document.getElementById('movie_player')).classList.add('ad-showing');
    return /** @type {HTMLVideoElement} */ (document.querySelector('video')).play();
  });
  await clipStatus.filter({ hasText: '广告中' }).waitFor({ timeout: 5000 });
  await clipPage.waitForTimeout(1500);
  check((await recordedSec()) === atPause, '广告期间自动暂停，不录广告');
  await clipPage.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('movie_player')).classList.remove('ad-showing'));
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 5000 });
  await clipPage.waitForTimeout(1500);
  await panel.screenshot({ path: join(shots, '23-clip-recording.png'), fullPage: true });
  const [freeDl] = await Promise.all([clipPage.waitForEvent('download', { timeout: 15000 }), panel.getByTestId('clip-stop').click()]);
  const freeWall = (Date.now() - freeStartedAt) / 1000;
  const freeName = freeDl.suggestedFilename();
  check(/^mock watch_00m0\ds-00m\d\ds\.(mp4|webm)$/.test(freeName), `停止后直接交给浏览器保存，文件名带标题与起止时间：${freeName}`);
  const free = await analyzeClip(clipPage, /** @type {string} */ (await freeDl.path()));
  check(container(free.head) === freeName.split('.').pop(), `文件格式与扩展名一致（${container(free.head)}）`);
  check(free.duration > 2.5 && free.duration < freeWall - 2, `片段 ${free.duration.toFixed(1)} 秒：只含播放的部分，暂停与广告的 ${(freeWall - free.duration).toFixed(1)} 秒没有录进去`);
  check(free.width === 1280 && free.height === 720, `有画面轨（只有声音的视频按默认 1280×720 输出：${free.width}×${free.height}）`);
  check(free.rms > 0.02, `录到了这个视频的声音（响度 ${free.rms.toFixed(3)}）`);
  check(free.bottomBright === 0, '没开字幕烧录：画面里没有多出字幕');
  await panel.getByTestId('clip-saved').waitFor({ timeout: 5000 });
  check(((await panel.getByTestId('clip-ready').textContent()) ?? '').includes(freeName), '侧边栏显示存好的文件名，可以再存一次');
  await panel.getByTestId('clip-log').waitFor({ timeout: 5000 });
  const log1 = await clipLog();
  check(log1.length === 1 && log1[0].fileName === freeName && log1[0].videoId === 'clipFree0001' && log1[0].mode === 'free' && !('blob' in log1[0]), '"最近录过的片段"记下文件名、时间段与大小（不存视频本身）');
  check(JSON.stringify(await clipPlayerHtml()) === JSON.stringify(playerBefore), '录制没有往页面里加任何元素，播放器原样未动');
  check(requests.slice(requestsBeforeClip).every((r) => r.path.startsWith('/media/')), '录制与保存不发任何网络请求（只有播放器自己加载媒体）');

  // 2026-11-02 用户报告：片头广告中开始录，存下的 MP4 没有声音。录音机开始后先暂停了一阵，
  // Chrome 的 MP4 封装把声音排在画面之后，写文件头时还没有声音轨——声音数据在文件里，播放器却读不到。
  // 文件头随第一个分片写出（一片约 101 帧；mock 视频只有声音，画布约 10 帧/秒，一片约 10 秒）：
  // 开头等待的时长超过一片、之后又录满一片才会复现（修复前的构建：等 13 秒、录 12 秒 → 文件头只有画面轨）
  console.log('\n[片段录制：片头广告中开始 → 广告结束才真正开录 → 文件里有声音]');
  await clipPage.goto(`${MOCK}/watch?v=clipPreroll1`);
  await clipPage.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2, null, { timeout: 30000 });
  await clipPage.evaluate(() => {
    /** @type {HTMLElement} */ (document.getElementById('movie_player')).classList.add('ad-showing');
    return /** @type {HTMLVideoElement} */ (document.querySelector('video')).play();
  });
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '广告中' }).waitFor({ timeout: 5000 });
  await clipPage.waitForTimeout(13000);
  await clipPage.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('movie_player')).classList.remove('ad-showing'));
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 5000 });
  await clipPage.waitForTimeout(12000);
  const [prerollDl] = await Promise.all([clipPage.waitForEvent('download', { timeout: 15000 }), panel.getByTestId('clip-stop').click()]);
  const preroll = await analyzeClip(clipPage, /** @type {string} */ (await prerollDl.path()));
  check(preroll.duration > 10.5 && preroll.duration < 16,`只录了广告之后的部分（${preroll.duration.toFixed(1)} 秒）`);
  check(preroll.rms > 0.02, `开始时等了 13 秒广告，文件里仍有声音（响度 ${preroll.rms.toFixed(3)}）`);

  console.log('\n[片段录制：按时间段截取 → 自动跳到起点、到终点自动停；字幕烧进画面]');
  await clipPage.goto(`${MOCK}/watch?v=clipRange001`);
  await clipPage.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2, null, { timeout: 30000 });
  // 播放器里显示着一行原生字幕（YouTube 的字幕结构）
  await clipPage.evaluate(() => {
    const win = document.createElement('div');
    win.className = 'caption-window';
    win.style.cssText = 'position:absolute;left:0;right:0;bottom:60px;text-align:center';
    const line = document.createElement('span');
    line.className = 'caption-visual-line';
    line.textContent = 'WWWW MMMM 字幕烧录测试';
    win.append(line);
    /** @type {HTMLElement} */ (document.getElementById('movie_player')).append(win);
  });
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  /**
   * 开关字幕烧录。不用 check() / uncheck()：它们点完立刻核对，而这个勾选框跟着设置走，设置写进存储之前，
   * 侧边栏每秒一次的状态刷新会把它弹回旧值，两者赛跑（2026-11-06 CI 上失败过）。点完先等设置写进去，再等勾选框到位。
   */
  const setClipBurn = async (/** @type {boolean} */ on) => {
    await panel.getByTestId('clip-burn').click();
    await panel.waitForFunction(
      (want) => /** @type {any} */ (globalThis).chrome.storage.local.get('settings').then((/** @type {any} */ r) => r.settings?.clips?.burnSubtitles === want),
      on,
      { timeout: 5000 },
    );
    await panel.getByTestId('clip-burn').and(panel.locator(on ? ':checked' : ':not(:checked)')).waitFor({ timeout: 5000 });
  };
  await setClipBurn(true);
  await panel.getByTestId('clip-mode-range').click();
  await panel.getByTestId('clip-start-at').fill('0:02');
  await panel.getByTestId('clip-end-at').fill('0:05');
  const [rangeDl] = await Promise.all([clipPage.waitForEvent('download', { timeout: 20000 }), panel.getByTestId('clip-start').click()]);
  const rangeName = rangeDl.suggestedFilename();
  check(/_00m02s-00m05s\.(mp4|webm)$/.test(rangeName), `到终点自动停止并保存：${rangeName}`);
  const range = await analyzeClip(clipPage, /** @type {string} */ (await rangeDl.path()));
  check(range.duration > 2.5 && range.duration < 3.8, `片段 ${range.duration.toFixed(2)} 秒（截取 0:02–0:05）`);
  check(range.rms > 0.02, '时间段片段也有声音');
  check(range.bottomBright > 200 && range.topBright === 0, `字幕烧进了画面底部（亮像素 ${range.bottomBright}），画面其他地方没有多出东西`);
  const log2 = await clipLog();
  check(log2.length === 3 && log2[0].mode === 'range' && log2[0].burned === true && log2[0].start === 2 && log2[0].end === 5, '记录里写明是时间段、带字幕');
  await setClipBurn(false);

  console.log('\n[片段录制：关掉"停止后直接保存" → 先留在内存里，点保存才存；可以丢弃]');
  await panel.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const { settings } = await c.storage.local.get('settings');
    await c.storage.local.set({ settings: { ...settings, clips: { ...settings.clips, autoSave: false } } });
  });
  await clipPage.goto(`${MOCK}/watch?v=clipManual01`);
  await clipPage.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2, null, { timeout: 30000 });
  await clipPage.evaluate(() => /** @type {HTMLVideoElement} */ (document.querySelector('video')).play());
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  await panel.getByRole('radio', { name: '自由录制' }).click();
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await clipPage.waitForTimeout(1500);
  /** @type {import('playwright').Download[]} */
  const stray = [];
  clipPage.on('download', (d) => stray.push(d));
  await panel.getByRole('button', { name: '■ 停止', exact: true }).click();
  await clipStatus.filter({ hasText: '还没保存' }).waitFor({ timeout: 5000 });
  await clipPage.waitForTimeout(1000);
  check(stray.length === 0, '停止后没有自动保存，侧边栏提示"还没保存"');
  const [manualDl] = await Promise.all([clipPage.waitForEvent('download', { timeout: 5000 }), panel.getByTestId('clip-save').click()]);
  check(/^mock watch_.*\.(mp4|webm)$/.test(manualDl.suggestedFilename()), `点"保存到本地"才交给浏览器保存：${manualDl.suggestedFilename()}`);
  await panel.getByRole('button', { name: '释放内存' }).click();
  await panel.getByTestId('clip-ready').waitFor({ state: 'detached', timeout: 5000 });
  check(true, '"释放内存"后片段从内存里清掉');
  await panel.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const { settings } = await c.storage.local.get('settings');
    await c.storage.local.set({ settings: { ...settings, clips: { ...settings.clips, autoSave: true } } });
  });

  console.log('\n[片段录制：站内换视频（YouTube 是单页应用）→ 这一段自动结束并保存]');
  await clipPage.goto(`${MOCK}/watch?v=clipSpa00001`);
  await clipPage.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2, null, { timeout: 30000 });
  await clipPage.evaluate(() => /** @type {HTMLVideoElement} */ (document.querySelector('video')).play());
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await clipPage.waitForTimeout(1500);
  const [spaDl] = await Promise.all([clipPage.waitForEvent('download', { timeout: 10000 }), clipPage.evaluate(() => history.pushState(null, '', '/watch?v=clipOther001'))]);
  check(/^mock watch_.*\.(mp4|webm)$/.test(spaDl.suggestedFilename()), `换到别的视频时自动结束这一段并保存：${spaDl.suggestedFilename()}`);
  await panel.getByTestId('clip-ready').filter({ hasText: '切到了别的视频' }).waitFor({ timeout: 5000 });
  check(true, '侧边栏说明这一段为什么结束');
  await panel.screenshot({ path: join(shots, '24-clip-panel.png'), fullPage: true });

  // 2026-12-13 用户要求（DECISIONS §108）：开始录制之后能放弃这一段
  console.log('\n[片段录制：取消 → 录制中、暂停着都能取消；不保存、不下载、不记一笔，REC 清掉，面板回到开始录制之前；之后照常能录]');
  await clipPage.goto(`${MOCK}/watch?v=clipCancel01`);
  await clipPage.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2, null, { timeout: 30000 });
  await clipPage.evaluate(() => /** @type {HTMLVideoElement} */ (document.querySelector('video')).play());
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  /** @type {import('playwright').Download[]} */
  const cancelDownloads = [];
  clipPage.on('download', (d) => cancelDownloads.push(d));
  const cancelBadge = () =>
    sw2.evaluate(async () => {
      const c = /** @type {any} */ (globalThis).chrome;
      const [t] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('clipCancel01'));
      return c.action.getBadgeText({ tabId: t.id });
    });
  /** 图标上的标记推送过来要一点时间：等它变成 want（最多 5 秒），返回最后看到的 */
  const waitCancelBadge = async (/** @type {string} */ want) => {
    let seen = await cancelBadge();
    for (let i = 0; i < 50 && seen !== want; i++) {
      await clipPage.waitForTimeout(100);
      seen = await cancelBadge();
    }
    return seen;
  };
  const liveButtons = async () => (await panel.getByTestId('clip-live').locator('.row button').allTextContents()).map((s) => s.trim());
  const cancelPlayerBefore = await clipPlayerHtml();
  const cancelRequestsBefore = requests.length;
  const cancelLogBefore = await clipLog();
  const idleStatus = (await clipStatus.textContent()) ?? '';

  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await clipPage.waitForTimeout(3000);
  const recordingButtons = await liveButtons();
  check(JSON.stringify(recordingButtons) === JSON.stringify(['暂停', '■ 停止并保存', 'Capture', '取消']), `"取消"在按钮行 Capture 的右侧：${recordingButtons.join(' | ')}`);
  check((await panel.getByTestId('clip-cancel').getAttribute('class')) === (await panel.getByTestId('clip-capture').getAttribute('class')), '"取消"和"Capture"同一种次要按钮样式');
  check((await waitCancelBadge('REC')) === 'REC' && (await recordedSec()) >= 2, '录制中：图标显示 REC，已经录了一段');
  await panel.screenshot({ path: join(shots, '24b-clip-cancel.png'), fullPage: true });
  await panel.getByTestId('clip-cancel').click();
  await panel.getByTestId('clip-live').waitFor({ state: 'detached', timeout: 5000 });
  // 停止后直接保存是开着的：给可能冒出来的下载留够时间
  await clipPage.waitForTimeout(1500);
  check(cancelDownloads.length === 0, '录制中点"取消"：没有保存、没有下载任何文件');
  check(
    ((await clipStatus.textContent()) ?? '') === idleStatus && (await panel.getByTestId('clip-start').isVisible()) && (await panel.getByTestId('clip-ready').count()) === 0 && (await panel.locator('.clips [role=alert]').count()) === 0,
    `面板回到开始录制之前：状态"${idleStatus}"，"● 开始录制"在，没有录好的片段、没有报错`,
  );
  const badgeAfterCancel = await waitCancelBadge('');
  check(badgeAfterCancel === '', `工具栏图标上的 REC 清掉了（实际："${badgeAfterCancel}"）`);
  check(JSON.stringify(await clipLog()) === JSON.stringify(cancelLogBefore), '"最近录过的片段"没有多记一笔');

  // 取消之后照常能录：新的一段只有它自己，不带取消掉的那 3 秒。
  // 不拿固定的上限去比（机器慢时从点开始到停下本来就不止 2 秒，CI 上录出过 4.1 秒）：比的是这一次从点开始到存下的真实时间——
  // 取消掉的内容要是混进来，文件会比它长出 3 秒左右
  const afterCancelStartedAt = Date.now();
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await clipPage.waitForTimeout(2000);
  const [afterCancelDl] = await Promise.all([clipPage.waitForEvent('download', { timeout: 15000 }), panel.getByTestId('clip-stop').click()]);
  const afterCancelWall = (Date.now() - afterCancelStartedAt) / 1000;
  const afterCancel = await analyzeClip(clipPage, /** @type {string} */ (await afterCancelDl.path()));
  check(
    afterCancel.duration > 1.4 && afterCancel.duration < afterCancelWall + 1 && afterCancel.rms > 0.02,
    `取消之后再录一段，照常保存：${afterCancelDl.suggestedFilename()}（${afterCancel.duration.toFixed(1)} 秒，不超过这一次从点开始到存下的 ${afterCancelWall.toFixed(1)} 秒：取消掉的那 3 秒没有混进来；有声音）`,
  );
  await panel.getByTestId('clip-saved').waitFor({ timeout: 5000 });
  const logAfterSave = await clipLog();
  check(logAfterSave.length === cancelLogBefore.length + 1 && logAfterSave[0].fileName === afterCancelDl.suggestedFilename(), '这一段照常记进"最近录过的片段"');

  // 暂停着取消；开始之前已经有一段录好的（刚才存下的）：取消之后它原样还在
  const readyBeforeCancel = (await panel.getByTestId('clip-ready').textContent()) ?? '';
  const savedStatus = (await clipStatus.textContent()) ?? '';
  const downloadsBeforePausedCancel = cancelDownloads.length;
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await clipPage.waitForTimeout(1000);
  await panel.getByTestId('clip-live').getByRole('button', { name: '暂停', exact: true }).click();
  await clipStatus.filter({ hasText: '已暂停' }).waitFor({ timeout: 5000 });
  const pausedButtons = await liveButtons();
  check(JSON.stringify(pausedButtons) === JSON.stringify(['继续', '■ 停止并保存', 'Capture', '取消']), `暂停着也能取消：${pausedButtons.join(' | ')}`);
  await panel.getByTestId('clip-cancel').click();
  await panel.getByTestId('clip-live').waitFor({ state: 'detached', timeout: 5000 });
  await clipPage.waitForTimeout(1500);
  check(cancelDownloads.length === downloadsBeforePausedCancel, '暂停着点"取消"：同样不保存、不下载');
  check(
    ((await clipStatus.textContent()) ?? '') === savedStatus && ((await panel.getByTestId('clip-ready').textContent()) ?? '') === readyBeforeCancel,
    `开始之前录好的那一段原样还在，状态和开始之前一样（"${savedStatus}"）`,
  );
  check((await waitCancelBadge('')) === '', '暂停时图标上的灰色 REC 也清掉了');
  check(JSON.stringify(await clipLog()) === JSON.stringify(logAfterSave), '"最近录过的片段"没有多记一笔');
  check(JSON.stringify(await clipPlayerHtml()) === JSON.stringify(cancelPlayerBefore), '取消没有往页面里加任何元素，播放器原样未动');
  check(requests.slice(cancelRequestsBefore).every((r) => r.path.startsWith('/media/')), '取消不发任何网络请求');
  const videoAfterCancel = await clipPage.evaluate(() => {
    const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
    return { paused: v.paused, muted: v.muted, volume: v.volume };
  });
  check(!videoAfterCancel.paused && !videoAfterCancel.muted && videoAfterCancel.volume === 1, '取消没有动视频：照常播放，没有静音、没有改音量');

  // 2026-12-17 用户要求（DECISIONS §110）：没在录的时候，把当前视频快进 / 后退 1–10 分钟（每分钟一档）或自定义的间隔
  console.log('\n[片段录制：快进 / 后退 → « 后退 [间隔 ▾] 前进 » 在 Capture 右边；5 / 10 / 15 / 30 秒和 1–10 分钟每档都对、自定义（单位可换：秒 / 分钟）、记住选的间隔、停在开头 / 结尾、广告和录制中不跳；只改播放位置]');
  await clipPage.goto(`${MOCK}/watch?v=clipJump0001`);
  await clipPage.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2 && Number.isFinite(document.querySelector('video')?.duration), null, { timeout: 30000 });
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  const jumpVideo = () =>
    clipPage.evaluate(() => {
      const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
      return { t: v.currentTime, paused: v.paused, muted: v.muted, volume: v.volume, rate: v.playbackRate, duration: v.duration };
    });
  const setJumpVideoTime = (/** @type {number} */ t) =>
    clipPage.evaluate(async (t) => {
      const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
      v.currentTime = t;
      await new Promise((r) => (v.seeking ? v.addEventListener('seeked', r, { once: true }) : r(undefined)));
    }, t);
  /** 点了之后等页面跳完（seeked）再读位置 */
  const jumpClick = async (/** @type {'back' | 'forward'} */ dir) => {
    const before = await jumpVideo();
    const clickedAt = Date.now();
    await panel.getByTestId(`clip-jump-${dir}`).click();
    await clipPage.waitForFunction((t0) => {
      const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
      return !v.seeking && v.currentTime !== t0;
    }, before.t, { timeout: 5000 }).catch(() => undefined);
    const after = await jumpVideo();
    /** 从点下去到读到落点过了几秒（放着的视频这期间接着走） */
    const wall = (Date.now() - clickedAt) / 1000;
    return { before, after, wall };
  };
  const jumpSetting = () => panel.evaluate(() => /** @type {any} */ (globalThis).chrome.storage.local.get('settings').then((/** @type {any} */ r) => r.settings?.clips?.jumpSec));
  /** 等存储里的值真的变成 want：waitForFunction 不等异步判断的结果（Promise 本身就算真），所以在这边轮询 */
  const waitStored = async (/** @type {() => Promise<unknown>} */ read, /** @type {unknown} */ want) => {
    const until = Date.now() + 5000;
    while ((await read()) !== want) {
      if (Date.now() > until) throw new Error(`等了 5 秒，设置里还不是 ${String(want)}（现在是 ${String(await read())}）`);
      await panel.waitForTimeout(50);
    }
  };
  const waitJumpSetting = (/** @type {number} */ want) => waitStored(jumpSetting, want);
  const jumpAlert = () => panel.locator('.clips [role=alert]').first();
  const jumpPlayerBefore = await clipPlayerHtml();
  const jumpRequestsBefore = requests.length;
  const jumpStart = await jumpVideo();
  check(jumpStart.paused && jumpStart.t === 0 && Math.round(jumpStart.duration) === 1500, `仿播放页：25 分钟的视频，停在开头（${jumpStart.duration} 秒）`);

  // 位置和样子：在"● 开始录制""Capture"那一行，Capture 右边；后退在左、前进在右，中间是间隔
  const idleRow = await panel.getByTestId('clip-start').evaluate((b) =>
    [.../** @type {HTMLElement} */ (b.parentElement).querySelectorAll('button, select')].map((e) =>
      e instanceof HTMLSelectElement ? `[${e.selectedOptions[0]?.textContent ?? ''} ▾]` : (e.textContent ?? '').trim(),
    ),
  );
  check(JSON.stringify(idleRow) === JSON.stringify(['● 开始录制', 'Capture', '« 后退', '\u25B6\uFE0E 播放', '[1 分钟 ▾]', '前进 »']), `快进 / 后退在 Capture 右边，播放 / 暂停在后退和间隔之间：${idleRow.join(' | ')}`);
  const jumpOptions = (await panel.getByTestId('clip-jump-step').locator('option').allTextContents()).map((s) => s.trim());
  check(
    JSON.stringify(jumpOptions) === JSON.stringify(['5 秒', '10 秒', '15 秒', '30 秒', '1 分钟', '2 分钟', '3 分钟', '4 分钟', '5 分钟', '6 分钟', '7 分钟', '8 分钟', '9 分钟', '10 分钟', '自定义…']),
    `间隔：5 / 10 / 15 / 30 秒在前，接着 1 到 10 分钟每分钟一档，外加"自定义…"（${jumpOptions.join('、')}）`,
  );
  const captureClass = await panel.getByTestId('clip-capture').getAttribute('class');
  check(
    (await panel.getByTestId('clip-jump-back').getAttribute('class')) === captureClass && (await panel.getByTestId('clip-jump-forward').getAttribute('class')) === captureClass,
    '后退、前进和 Capture 是同一种次要按钮',
  );
  // 面板宽时这一组排在 Capture 右边；面板窄（侧边栏默认三四百像素）时整组一起换到下一行，不拆开。
  const [captureBox, ...jumpBoxes] = await Promise.all(['clip-capture', 'clip-jump-back', 'clip-play', 'clip-jump-step', 'clip-jump-forward'].map(async (id) => /** @type {{ x: number; y: number; width: number; height: number }} */ (await panel.getByTestId(id).boundingBox())));
  const centerY = (/** @type {{ y: number; height: number }} */ b) => b.y + b.height / 2;
  const jumpSameRow = jumpBoxes.every((b) => Math.abs(centerY(b) - centerY(jumpBoxes[0])) <= 1.5);
  const jumpBesideCapture = Math.abs(centerY(jumpBoxes[0]) - centerY(captureBox)) <= 1.5 && jumpBoxes[0].x > captureBox.x + captureBox.width;
  const jumpBelowCapture = jumpBoxes[0].y >= captureBox.y + captureBox.height;
  check(
    jumpSameRow && (jumpBesideCapture || jumpBelowCapture) && [captureBox, ...jumpBoxes].every((b) => Math.abs(b.height - captureBox.height) <= 3),
    `后退、播放 / 暂停、间隔、前进排在一行、不拆开，${jumpBesideCapture ? '就在 Capture 右边' : '面板窄，整组换到 Capture 下一行'}；和 Capture 一样高（${[captureBox, ...jumpBoxes].map((b) => `${Math.round(b.height)}px`).join(' / ')}）`,
  );
  check((await jumpSetting()) === undefined || (await jumpSetting()) === 60, '默认间隔 1 分钟');

  // 默认的 1 分钟：点一下前进
  const first = await jumpClick('forward');
  check(first.after.t === 60 && first.after.paused, `前进 1 分钟：0:00 → ${first.after.t} 秒，视频仍停着（不替你播放）`);
  await panel.getByTestId('clip-position').filter({ hasText: '1:00 / 25:00' }).waitFor({ timeout: 3000 });
  check(true, '跳完"当前位置"马上更新（1:00 / 25:00）');

  // 秒级的四档（用户 2026-12-23 要求，DECISIONS §126）各前进、后退一次：秒数都对；选过的那一档存进设置
  /** @type {string[]} */
  const secPresetResults = [];
  let secPresetsOk = true;
  for (const sec of [5, 10, 15, 30]) {
    await panel.getByTestId('clip-jump-step').selectOption(String(sec));
    await waitJumpSetting(sec);
    const fwd = await jumpClick('forward');
    const back = await jumpClick('back');
    const good = fwd.after.t === 60 + sec && back.after.t === 60 && fwd.after.paused && back.after.paused;
    secPresetsOk &&= good;
    secPresetResults.push(`${sec} 秒：1:00 → ${fwd.after.t} → ${back.after.t}${good ? '' : ' ✗'}`);
  }
  check(secPresetsOk, `秒级的四档都按选的秒数前进、后退（${secPresetResults.join('；')}），选的那一档记进设置`);
  check((await panel.getByTestId('clip-jump-forward').getAttribute('title')) === '视频前进 30 秒' && (await panel.getByTestId('clip-jump-back').getAttribute('title')) === '视频后退 30 秒', '秒级的档：按键的提示写着"30 秒"');

  // 每一档各前进、后退一次：秒数都对；选过的那一档存进设置
  /** @type {string[]} */
  const presetResults = [];
  let presetsOk = true;
  for (let m = 1; m <= 10; m++) {
    await panel.getByTestId('clip-jump-step').selectOption(String(m * 60));
    await waitJumpSetting(m * 60);
    const fwd = await jumpClick('forward');
    const back = await jumpClick('back');
    const good = fwd.after.t === 60 + m * 60 && back.after.t === 60 && fwd.after.paused && back.after.paused;
    presetsOk &&= good;
    presetResults.push(`${m} 分钟：1:00 → ${fwd.after.t} → ${back.after.t}${good ? '' : ' ✗'}`);
  }
  check(presetsOk, `每一档都按选的分钟数前进、后退（${presetResults.join('；')}），选的那一档记进设置`);
  check((await panel.getByTestId('clip-jump-forward').getAttribute('title')) === '视频前进 10 分钟' && (await panel.getByTestId('clip-jump-back').getAttribute('title')) === '视频后退 10 分钟', '按键的提示写着这一次跳多少');

  // 自定义：输入框里先填着现在的间隔；分钟数、带小数、m:ss 都认；填得不对时说原因、按键停用
  await panel.getByTestId('clip-jump-step').selectOption('custom');
  const customInput = panel.getByTestId('clip-jump-custom');
  await customInput.waitFor({ timeout: 3000 });
  const customPrefill = await customInput.inputValue();
  const customFocused = await customInput.evaluate((el) => el === document.activeElement);
  check(customPrefill === '10' && customFocused, `选"自定义…"：输入框出现在下拉后面，先填着现在的 10（分钟）（实际"${customPrefill}"），光标在里面（${customFocused}）`);
  const unitSelect = panel.getByTestId('clip-jump-unit');
  const unitOptions = (await unitSelect.locator('option').allTextContents()).map((s) => s.trim());
  const customRow = await panel.getByTestId('clip-jump').evaluate((g) => [...g.querySelectorAll('button, select, input')].map((e) => e.getAttribute('data-testid')));
  check(
    (await unitSelect.inputValue()) === 'min' && JSON.stringify(unitOptions) === JSON.stringify(['秒', '分钟']) && JSON.stringify(customRow) === JSON.stringify(['clip-jump-back', 'clip-play', 'clip-jump-step', 'clip-jump-custom', 'clip-jump-unit', 'clip-jump-forward']),
    `输入框后面是单位，可以换（${unitOptions.join(' / ')}），默认"分钟"；顺序：后退、播放 / 暂停、间隔、输入框、单位、前进`,
  );
  check(
    (await customInput.getAttribute('placeholder')) === '分钟数，如 2.5' && ((await customInput.getAttribute('title')) ?? '').startsWith('现在按分钟填，如 15、2.5') && (await customInput.getAttribute('aria-label')) === '自定义间隔（分钟）',
    `按分钟填时输入框的灰字写着"${await customInput.getAttribute('placeholder')}"，悬停说明写着怎么填`,
  );
  // 侧边栏默认那么窄：多了输入框和单位，这一组也不撑出面板
  const customFits = await panel.evaluate(() => {
    const g = /** @type {HTMLElement} */ (document.querySelector('[data-testid=clip-jump]')).getBoundingClientRect();
    const input = /** @type {HTMLElement} */ (document.querySelector('[data-testid=clip-jump-custom]')).getBoundingClientRect();
    return { right: Math.round(g.right), view: document.documentElement.clientWidth, overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth, input: Math.round(input.width) };
  });
  check(customFits.right <= customFits.view && !customFits.overflow && customFits.input >= 48, `自定义时这一组仍在面板里（右边到 ${customFits.right}px，面板 ${customFits.view}px），输入框宽 ${customFits.input}px`);
  await customInput.fill('15');
  await waitJumpSetting(900);
  const custom15 = await jumpClick('forward');
  check(custom15.after.t === 960, `自定义 15 分钟：1:00 → ${custom15.after.t} 秒`);
  await customInput.fill('2:30');
  await waitJumpSetting(150);
  const custom230 = await jumpClick('back');
  check(custom230.after.t === 810, `自定义写成 2:30：后退 2 分 30 秒，16:00 → ${custom230.after.t} 秒`);
  await customInput.fill('abc');
  await panel.getByTestId('clip-jump-problem').waitFor({ timeout: 3000 });
  check(
    ((await panel.getByTestId('clip-jump-problem').textContent()) ?? '').includes('认不出"abc"') &&
      (await panel.getByTestId('clip-jump-forward').isDisabled()) &&
      (await panel.getByTestId('clip-jump-back').isDisabled()) &&
      (await customInput.getAttribute('aria-invalid')) === 'true' &&
      (await jumpSetting()) === 150,
    '填了认不出的字：下面写明怎么填，前进 / 后退停用，存下的间隔不变（还是 2:30）',
  );
  await customInput.fill('0');
  check(((await panel.getByTestId('clip-jump-problem').textContent()) ?? '').trim() === '间隔至少 1 秒：把后面的单位换成"秒"填 1，或直接写 1s', '按分钟填 0：写明最短 1 秒、怎么按秒填');
  await customInput.fill('');
  check(((await panel.getByTestId('clip-jump-problem').textContent()) ?? '').trim() === '填上间隔：现在按分钟填，如 15、2.5（2 分 30 秒）；也可以写 45s、45秒、0:45', '按分钟填时清空：写明现在按分钟填、怎么填');
  await customInput.fill('2.5');
  await waitJumpSetting(150);
  check((await panel.getByTestId('clip-jump-problem').count()) === 0 && (await panel.getByTestId('clip-jump-forward').isEnabled()), '改成 2.5：提示消失，按键可用');

  // 单位换成"秒"（用户 2026-12-23 要求，DECISIONS §126）：间隔不变、数换成秒数；之后填 45 就是 45 秒；选的单位记进设置
  const jumpUnitSetting = () => panel.evaluate(() => /** @type {any} */ (globalThis).chrome.storage.local.get('settings').then((/** @type {any} */ r) => r.settings?.clips?.jumpUnit));
  const waitJumpUnitSetting = (/** @type {'sec' | 'min'} */ want) => waitStored(jumpUnitSetting, want);
  check((await jumpUnitSetting()) === undefined || (await jumpUnitSetting()) === 'min', '没换过单位时设置里是"分钟"（或还没存）');
  await unitSelect.selectOption('sec');
  await waitJumpUnitSetting('sec');
  const afterUnitSwitch = {
    text: await customInput.inputValue(),
    focused: await customInput.evaluate((el) => el === document.activeElement),
    selected: await customInput.evaluate((el) => /** @type {HTMLInputElement} */ (el).selectionStart === 0 && /** @type {HTMLInputElement} */ (el).selectionEnd === /** @type {HTMLInputElement} */ (el).value.length),
    sec: await jumpSetting(),
  };
  check(
    afterUnitSwitch.text === '150' && afterUnitSwitch.focused && afterUnitSwitch.selected && afterUnitSwitch.sec === 150,
    `单位换成"秒"：间隔不变（还是 ${afterUnitSwitch.sec} 秒），输入框里的 2.5 换成"${afterUnitSwitch.text}"，光标在里面、数已选中（${afterUnitSwitch.focused} / ${afterUnitSwitch.selected}），直接打新的`,
  );
  check(
    (await customInput.getAttribute('placeholder')) === '秒数，如 45' && ((await customInput.getAttribute('title')) ?? '').startsWith('现在按秒填，如 45 就是 45 秒') && (await customInput.getAttribute('aria-label')) === '自定义间隔（秒）',
    `按秒填时输入框的灰字换成"${await customInput.getAttribute('placeholder')}"`,
  );
  await panel.keyboard.type('45');
  await waitJumpSetting(45);
  const sec45 = await jumpClick('forward');
  check(
    (await customInput.inputValue()) === '45' && sec45.after.t === 855 && (await panel.getByTestId('clip-jump-forward').getAttribute('title')) === '视频前进 45 秒',
    `按秒填 45 就是 45 秒：13:30 → ${sec45.after.t} 秒，按键的提示写着"45 秒"`,
  );
  await customInput.fill('1');
  await waitJumpSetting(1);
  const sec1 = await jumpClick('back');
  check(sec1.after.t === 854, `最短 1 秒：后退 1 秒，14:15 → ${sec1.after.t} 秒`);
  /** @type {string[]} */
  const writtenResults = [];
  let writtenOk = true;
  for (const [text, want] of /** @type {[string, number][]} */ ([['45s', 45], ['45秒', 45], ['0:45', 45], ['1分30秒', 90], ['2m', 120]])) {
    await customInput.fill('7');
    await waitJumpSetting(7);
    await customInput.fill(text);
    const got = await waitJumpSetting(want).then(() => true, () => false);
    writtenOk &&= got && (await panel.getByTestId('clip-jump-problem').count()) === 0;
    writtenResults.push(`${text} = ${want} 秒${got ? '' : ' ✗'}`);
  }
  check(writtenOk, `自己带着单位的写法也认（按秒填时）：${writtenResults.join('；')}`);
  await customInput.fill('0');
  check(((await panel.getByTestId('clip-jump-problem').textContent()) ?? '').trim() === '间隔至少 1 秒（填 1）' && (await panel.getByTestId('clip-jump-forward').isDisabled()), '按秒填 0：写明最短 1 秒，按键停用');
  await customInput.fill('abc');
  check(((await panel.getByTestId('clip-jump-problem').textContent()) ?? '').trim() === '认不出"abc"：现在按秒填，如 45 就是 45 秒；也可以写 2分30秒、2:30' && (await jumpSetting()) === 120, '按秒填了认不出的字：写明现在按秒填、怎么填，存下的间隔不变');
  await customInput.fill('');
  check(((await panel.getByTestId('clip-jump-problem').textContent()) ?? '').trim() === '填上间隔：现在按秒填，如 45 就是 45 秒；也可以写 2分30秒、2:30', '按秒填时清空：写明现在按秒填、怎么填');
  await customInput.fill('45');
  await waitJumpSetting(45);
  await panel.screenshot({ path: join(shots, '24d-clip-jump-seconds.png'), fullPage: true });

  // 单位也记住：换到别的页再回来，还是"自定义"的 45 秒
  await panel.getByRole('tab', { name: '找片', exact: true }).click();
  await panel.getByRole('tab', { name: '片段', exact: true }).click();
  await panel.getByTestId('clip-jump-step').waitFor({ timeout: 5000 });
  check(
    (await panel.getByTestId('clip-jump-step').inputValue()) === 'custom' && (await customInput.inputValue()) === '45' && (await unitSelect.inputValue()) === 'sec',
    '重新打开片段页：还是"自定义"的 45、单位"秒"（间隔和单位都记在设置里）',
  );
  // 换回"分钟"：45 秒按分钟写成 0:45，间隔不变；带着单位的写法按分钟填时一样认；再填 2.5 就是 2 分 30 秒
  await unitSelect.selectOption('min');
  await waitJumpUnitSetting('min');
  check((await customInput.inputValue()) === '0:45' && (await jumpSetting()) === 45, `单位换回"分钟"：间隔还是 45 秒，输入框里写成"${await customInput.inputValue()}"`);
  await customInput.fill('30秒');
  await waitJumpSetting(30);
  const min30s = await jumpClick('forward');
  check(min30s.after.t === 884, `按分钟填时写 30秒：前进 30 秒，14:14 → ${min30s.after.t} 秒`);
  await customInput.fill('2.5');
  await waitJumpSetting(150);
  await panel.screenshot({ path: join(shots, '24c-clip-jump.png'), fullPage: true });

  // 记住选的间隔：换到别的页再回来（片段页重新打开），自定义的 2.5 还在；再换回一档，输入框收起
  await panel.getByRole('tab', { name: '找片', exact: true }).click();
  await panel.getByRole('tab', { name: '片段', exact: true }).click();
  await panel.getByTestId('clip-jump-step').waitFor({ timeout: 5000 });
  check((await panel.getByTestId('clip-jump-step').inputValue()) === 'custom' && (await panel.getByTestId('clip-jump-custom').inputValue()) === '2.5', '重新打开片段页：还是"自定义"的 2.5 分钟（记在设置里）');
  await panel.getByTestId('clip-jump-step').selectOption('300');
  await waitJumpSetting(300);
  check((await panel.getByTestId('clip-jump-custom').count()) === 0, '换回 5 分钟一档：输入框收起');
  await panel.getByRole('tab', { name: '找片', exact: true }).click();
  await panel.getByRole('tab', { name: '片段', exact: true }).click();
  await panel.getByTestId('clip-jump-step').waitFor({ timeout: 5000 });
  check((await panel.getByTestId('clip-jump-step').inputValue()) === '300', '再打开：5 分钟那一档选着');

  // 跳过头：停在开头 / 结尾，照实说没跳满；已经在开头 / 结尾时不跳，说原因
  await setJumpVideoTime(130);
  const toStart = await jumpClick('back');
  await panel.getByTestId('clip-jump-note').waitFor({ timeout: 3000 });
  check(toStart.after.t === 0 && ((await panel.getByTestId('clip-jump-note').textContent()) ?? '').trim() === '离开头不到 5 分钟：退到了开头（0:00）', `2:10 后退 5 分钟：停在开头，写明"${(await panel.getByTestId('clip-jump-note').textContent())?.trim()}"`);
  await panel.getByTestId('clip-jump-back').click();
  await jumpAlert().waitFor({ timeout: 3000 });
  check(((await jumpAlert().textContent()) ?? '').includes('已经在开头了，没法再后退') && (await jumpVideo()).t === 0 && (await panel.getByTestId('clip-jump-note').count()) === 0, '已经在开头还点后退：不跳，写明"已经在开头了"');
  await setJumpVideoTime(1400);
  const toEnd = await jumpClick('forward');
  await panel.getByTestId('clip-jump-note').waitFor({ timeout: 3000 });
  check(
    Math.abs(toEnd.after.t - 1500) < 0.01 && (await panel.locator('.clips [role=alert]').count()) === 0 && ((await panel.getByTestId('clip-jump-note').textContent()) ?? '').trim() === '离结尾不到 5 分钟：跳到了结尾（25:00）',
    '23:20 前进 5 分钟：停在结尾，写明没跳满，上一条报错清掉了',
  );
  await panel.getByTestId('clip-jump-forward').click();
  await jumpAlert().waitFor({ timeout: 3000 });
  check(((await jumpAlert().textContent()) ?? '').includes('已经到结尾了，没法再前进'), '已经在结尾还点前进：不跳，写明"已经到结尾了"');
  const fromEnd = await jumpClick('back');
  check(Math.abs(fromEnd.after.t - 1200) < 0.01 && (await panel.locator('.clips [role=alert]').count()) === 0, `在结尾后退 5 分钟：到 ${fromEnd.after.t} 秒`);

  // 放着的时候跳：照常往下放（不暂停）
  await clipPage.evaluate(() => /** @type {HTMLVideoElement} */ (document.querySelector('video')).play());
  await clipPage.waitForTimeout(300);
  const playingJump = await jumpClick('back');
  await clipPage.waitForTimeout(500);
  const afterPlaying = await jumpVideo();
  // 放着的视频：点下去那一刻落在"原位置 − 5 分钟"，之后接着走，读到时最多再走了从点下去到读到的这几秒
  const playingTarget = playingJump.before.t - 300;
  check(
    playingJump.after.t >= playingTarget - 0.3 && playingJump.after.t <= playingTarget + playingJump.wall + 0.5 && !afterPlaying.paused && afterPlaying.t > playingJump.after.t,
    `放着时后退 5 分钟：${playingJump.before.t.toFixed(1)} → ${playingJump.after.t.toFixed(1)} 秒（落点 ${playingTarget.toFixed(1)}，读到时已过 ${playingJump.wall.toFixed(1)} 秒），接着往下放`,
  );

  // 广告期间不跳（不替你跳过广告）
  await clipPage.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('movie_player')).classList.add('ad-showing'));
  const adBefore = await jumpVideo();
  await panel.getByTestId('clip-jump-forward').click();
  await jumpAlert().waitFor({ timeout: 3000 });
  const adAfter = await jumpVideo();
  check(((await jumpAlert().textContent()) ?? '').includes('正在放广告：等广告放完再前进 / 后退') && adAfter.t - adBefore.t < 2, '广告期间点前进：不跳，写明等广告放完');
  await clipPage.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('movie_player')).classList.remove('ad-showing'));

  // 录制中：这一组不显示；直接发消息也不跳
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  check((await panel.getByTestId('clip-jump').count()) === 0, '录制中不显示快进 / 后退（跳了会把这一段剪开）');
  const recBefore = await jumpVideo();
  const recReply = await panel.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const [tab] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('clipJump0001'));
    return c.tabs.sendMessage(tab.id, { type: 'tubemuse:clips:jump', by: 300 });
  });
  const recAfter = await jumpVideo();
  check(!recReply.ok && recReply.message === '正在录这一段：先停止或取消，再前进 / 后退' && recAfter.t - recBefore.t < 2, `录制中直接发跳转消息：不跳（"${recReply.message}"）`);
  await panel.getByTestId('clip-cancel').click();
  await panel.getByTestId('clip-live').waitFor({ state: 'detached', timeout: 5000 });
  await panel.getByTestId('clip-jump').waitFor({ timeout: 3000 });
  check(true, '取消这一段后快进 / 后退回来了');

  // 不像样的消息不理
  const badReplies = await panel.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const [tab] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('clipJump0001'));
    const out = [];
    for (const by of [0, '60', 1e9, null]) out.push(await c.tabs.sendMessage(tab.id, { type: 'tubemuse:clips:jump', by }));
    return out;
  });
  check(badReplies.every((r) => !r.ok && r.message === '没认出要跳多少'), '跳 0 秒、字符串、超长、没给秒数：一律不跳');

  const jumpEnd = await jumpVideo();
  check(!jumpEnd.muted && jumpEnd.volume === 1 && jumpEnd.rate === 1, '快进 / 后退只改播放位置：没有静音、没改音量和倍速');
  check(JSON.stringify(await clipPlayerHtml()) === JSON.stringify(jumpPlayerBefore), '没有往页面里加任何元素，播放器原样未动');
  check(requests.slice(jumpRequestsBefore).every((r) => r.path.startsWith('/media/')), '快进 / 后退不发任何网络请求（只有播放器自己取媒体）');
  await clipPage.evaluate(() => /** @type {HTMLVideoElement} */ (document.querySelector('video')).pause());
  await panel.getByTestId('clip-jump-step').selectOption('60');
  await waitJumpSetting(60);

  // 2026-12-24 用户要求（DECISIONS §129）：在「片段」页直接播放 / 暂停当前视频
  console.log('\n[片段录制：播放 / 暂停 → 在后退和间隔之间；跟着视频的真实状态变（在播放器上直接操作也变）；做不成时说原因；录制中视频停了走原来的等待，和录制的暂停是两回事]');
  const playHtmlBefore = await clipPlayerHtml();
  const playRequestsBefore = requests.length;
  const playAlert = panel.locator('.clips [role=alert]');
  const playText = async () => ((await playButton.textContent()) ?? '').replace(/\uFE0E/g, '').trim();
  const waitPlaying = (/** @type {boolean} */ on) =>
    clipPage.waitForFunction(
      (on) => {
        const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
        return (!v.paused && !v.ended) === on;
      },
      on,
      { timeout: 5000 },
    );
  /** 在播放器上直接操作（不经过侧边栏） */
  const onPlayer = (/** @type {'play' | 'pause'} */ what) => clipPage.evaluate((what) => /** @type {HTMLVideoElement} */ (document.querySelector('video'))[what](), what);
  await setJumpVideoTime(100);
  await playButton.filter({ hasText: '播放' }).waitFor({ timeout: 5000 });
  check((await playText()) === '▶ 播放' && (await playButton.isEnabled()) && (await playButton.getAttribute('title')) === '播放正在看的视频', '视频停着：按钮写着"▶ 播放"');
  const playWidth = (await playButton.boundingBox())?.width ?? 0;
  await playButton.click();
  await waitPlaying(true);
  await playButton.filter({ hasText: '暂停' }).waitFor({ timeout: 5000 });
  await clipPage.waitForTimeout(500);
  const playedOn = await jumpVideo();
  check((await playText()) === '⏸ 暂停' && !playedOn.paused && playedOn.t > 100, `点"播放"：视频从 1:40 往下放（${playedOn.t.toFixed(1)} 秒），按钮变成"⏸ 暂停"`);
  check(Math.abs(((await playButton.boundingBox())?.width ?? 0) - playWidth) <= 1.5, '换字时按钮宽度不变，右边的间隔、前进不挪位置');
  await playButton.click();
  await waitPlaying(false);
  await playButton.filter({ hasText: '播放' }).waitFor({ timeout: 5000 });
  check((await playAlert.count()) === 0, '点"暂停"：视频停下，按钮变回"▶ 播放"，没有报错');

  // 你在播放器上直接操作：按钮跟着变
  await onPlayer('play');
  await playButton.filter({ hasText: '暂停' }).waitFor({ timeout: 3000 });
  await onPlayer('pause');
  await playButton.filter({ hasText: '播放' }).waitFor({ timeout: 3000 });
  check(true, '在播放器上直接播放、暂停：按钮跟着变');
  await setJumpVideoTime(1499.3);
  await onPlayer('play');
  await clipPage.waitForFunction(() => /** @type {HTMLVideoElement} */ (document.querySelector('video')).ended, null, { timeout: 10000 });
  await playButton.filter({ hasText: '播放' }).waitFor({ timeout: 3000 });
  await playButton.click();
  await waitPlaying(true);
  check((await jumpVideo()).t < 10, '放完了：按钮写"▶ 播放"，点了从头放');
  await playReady();
  await onPlayer('pause');
  await playButton.filter({ hasText: '播放' }).waitFor({ timeout: 3000 });

  // 网站的播放器马上改回去：不假装成功
  await clipPage.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__v = document.querySelector('video');
    w.__stop = () => w.__v.pause();
    w.__go = () => void w.__v.play();
    w.__v.addEventListener('play', w.__stop);
  });
  await playButton.click();
  await playAlert.filter({ hasText: '没放起来：网站的播放器马上又把它停下了' }).waitFor({ timeout: 5000 });
  await panel.waitForTimeout(1200);
  check((await playText()) === '▶ 播放' && (await jumpVideo()).paused && (await playAlert.count()) === 1, '网站马上又暂停：写明没放起来，按钮仍是"▶ 播放"');
  await clipPage.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__v.removeEventListener('play', w.__stop);
    return w.__v.play();
  });
  await playButton.filter({ hasText: '暂停' }).waitFor({ timeout: 3000 });
  await playAlert.waitFor({ state: 'detached', timeout: 3000 });
  check(true, '之后在播放器上放起来了：那句说明自己收起');
  await clipPage.evaluate(() => /** @type {any} */ (window).__v.addEventListener('pause', /** @type {any} */ (window).__go));
  await playButton.click();
  await playAlert.filter({ hasText: '没停住：网站的播放器马上又接着放了' }).waitFor({ timeout: 5000 });
  check(!(await jumpVideo()).paused, '网站马上又接着放：写明没停住');
  await clipPage.evaluate(() => /** @type {any} */ (window).__v.removeEventListener('pause', /** @type {any} */ (window).__go));

  // 录制中：暂停的是视频，录制按原来的"视频已暂停"等着；录制自己的"暂停"不动视频
  await playButton.filter({ hasText: '暂停' }).waitFor({ timeout: 3000 });
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  check(
    (await playText()) === '⏸ 暂停视频' && (await playButton.count()) === 1 && JSON.stringify(await liveButtons()) === JSON.stringify(['暂停', '■ 停止并保存', 'Capture', '取消']),
    '录制中：录制自己的那一行没变，下面另有"⏸ 暂停视频"',
  );
  await clipPage.waitForTimeout(1500);
  await playButton.click();
  await clipStatus.filter({ hasText: '视频已暂停；继续播放时接着录' }).waitFor({ timeout: 5000 });
  await playButton.filter({ hasText: '播放视频' }).waitFor({ timeout: 3000 });
  const playRecAt = await recordedSec();
  await clipPage.waitForTimeout(1500);
  check(
    (await jumpVideo()).paused && (await recordedSec()) === playRecAt && (await liveButtons())[0] === '暂停',
    `录制中点"暂停视频"：视频停下，录制等着不计时（停在 ${playRecAt} 秒），没有被当成你按了录制的"暂停"`,
  );
  await panel.screenshot({ path: join(shots, '24e-clip-play-recording.png'), fullPage: true });
  await playButton.click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 5000 });
  check(!(await jumpVideo()).paused, '点"播放视频"：视频接着放，录制接着录');
  await panel.getByTestId('clip-live').getByRole('button', { name: '暂停', exact: true }).click();
  await clipStatus.filter({ hasText: '已暂停：点"继续"接着录' }).waitFor({ timeout: 5000 });
  check(!(await jumpVideo()).paused && (await playText()) === '⏸ 暂停视频', '录制自己的"暂停"照旧只停录制，视频接着放');
  await panel.getByTestId('clip-cancel').click();
  await panel.getByTestId('clip-live').waitFor({ state: 'detached', timeout: 5000 });

  // 广告和正片是同一个 <video>（YouTube）：能暂停、能接着放，不跳过广告
  await clipPage.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('movie_player')).classList.add('ad-showing'));
  await playPauseWorks(clipPage, `document.querySelector('video')`, 'YouTube 播放页（广告期间）');
  await clipPage.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('movie_player')).classList.remove('ad-showing'));

  // 不像样的消息不理
  const badPlay = await panel.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const [tab] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('clipJump0001'));
    const out = [];
    for (const play of [undefined, 'true', 1, null]) out.push(await c.tabs.sendMessage(tab.id, { type: 'tubemuse:clips:playback', play }));
    return out;
  });
  check(badPlay.every((r) => !r.ok && r.message === '没认出要播放还是暂停') && !(await jumpVideo()).paused, '没说清要播放还是暂停的消息：不动视频');

  // 侧边栏最窄（360 像素）：这一组不撑出面板；用一档间隔时仍是一行
  const playFits = () =>
    panel.evaluate(() => {
      const g = /** @type {HTMLElement} */ (document.querySelector('[data-testid=clip-jump]'));
      const kids = [...g.querySelectorAll('button, select, input')].map((e) => e.getBoundingClientRect());
      const box = /** @type {HTMLElement} */ (g.closest('.panel')).getBoundingClientRect();
      return { inside: kids.every((k) => k.right <= box.right && k.width >= 40), rows: new Set(kids.map((k) => Math.round(k.top))).size };
    });
  await panel.setViewportSize({ width: 360, height: 900 });
  const fitsPreset = await playFits();
  await panel.getByTestId('clip-jump-step').selectOption('custom');
  await panel.getByTestId('clip-jump-custom').waitFor({ timeout: 3000 });
  const fitsCustom = await playFits();
  await panel.screenshot({ path: join(shots, '24f-clip-play-360.png'), fullPage: true });
  await panel.setViewportSize({ width: 420, height: 900 });
  await panel.getByTestId('clip-jump-step').selectOption('60');
  await waitJumpSetting(60);
  check(fitsPreset.inside && fitsPreset.rows === 1 && fitsCustom.inside, `侧边栏 360 像素宽：选一档间隔时排成 ${fitsPreset.rows} 行，自定义时折成 ${fitsCustom.rows} 行，都没撑出面板`);

  const playEnd = await jumpVideo();
  check(!playEnd.muted && playEnd.volume === 1 && playEnd.rate === 1, '播放 / 暂停没有静音、没改音量和倍速');
  check(JSON.stringify(await clipPlayerHtml()) === JSON.stringify(playHtmlBefore), '没有往页面里加任何元素，播放器原样未动');
  check(requests.slice(playRequestsBefore).every((r) => r.path.startsWith('/media/')), '播放 / 暂停不发任何网络请求（只有播放器自己取媒体）');

  // 播放器里还没有片源：说明原因，不假装在放
  await clipPage.evaluate(() => {
    const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
    v.pause();
    v.removeAttribute('src');
    v.load();
  });
  await playButton.filter({ hasText: '播放' }).click();
  await playAlert.filter({ hasText: '视频还没载入：先在页面的播放器上点一次播放' }).waitFor({ timeout: 5000 });
  check((await playText()) === '▶ 播放', '播放器里还没有片源时点"播放"：写明视频还没载入，按钮不变');

  console.log('\n[片段：Capture → 按视频的真实尺寸存无损 PNG，由侧边栏交给浏览器，同时放进系统剪贴板；录制中也能截；广告时不截；不动页面、不发请求]');
  await clipPage.goto(`${MOCK}/watch?v=clipShot0001`);
  await clipPage.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2, null, { timeout: 30000 });
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  // mock 播放页的视频只有声音：现场用画布录一段 1920×1080 的视频当片源（左红右蓝），再把播放器缩到 320×180，
  // 这样截出来是 1920×1080 才算"按真实尺寸"，不是页面上显示的尺寸
  await clipPage.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 1920;
    c.height = 1080;
    const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
    let n = 0;
    const paint = () => {
      g.fillStyle = '#e00000';
      g.fillRect(0, 0, 960, 1080);
      g.fillStyle = '#0000e0';
      g.fillRect(960, 0, 960, 1080);
      // 每帧动一点，画布才持续出帧
      g.fillStyle = '#e00000';
      g.fillRect(960, 0, 2, 2 + (n++ % 8));
    };
    paint();
    const rec = new MediaRecorder(c.captureStream(15), { mimeType: 'video/webm;codecs=vp8' });
    /** @type {Blob[]} */
    const chunks = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    const stopped = new Promise((r) => (rec.onstop = r));
    rec.start();
    const timer = setInterval(paint, 50);
    await new Promise((r) => setTimeout(r, 1500));
    clearInterval(timer);
    rec.stop();
    await stopped;
    const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
    v.style.cssText = 'width:320px;height:180px';
    v.muted = true;
    const loaded = new Promise((r) => (v.onloadeddata = r));
    v.src = URL.createObjectURL(new Blob(chunks, { type: 'video/webm' }));
    await loaded;
    await v.play();
    await new Promise((r) => setTimeout(r, 400));
    v.pause();
  });
  const shotVideo = await clipPage.evaluate(() => {
    const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
    const r = v.getBoundingClientRect();
    return { videoWidth: v.videoWidth, videoHeight: v.videoHeight, shownWidth: Math.round(r.width), shownHeight: Math.round(r.height) };
  });
  check(shotVideo.videoWidth === 1920 && shotVideo.shownWidth === 320, `片源 ${shotVideo.videoWidth}×${shotVideo.videoHeight}，页面上只显示 ${shotVideo.shownWidth}×${shotVideo.shownHeight}`);
  /** 读 PNG 文件：签名、文件头里的宽高位深，再在页面里解码，取左右两边的像素 */
  const readPng = async (/** @type {string} */ file, page = clipPage) => {
    const b = readFileSync(file);
    const pixels = await page.evaluate(async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const c = document.createElement('canvas');
      c.width = bmp.width;
      c.height = bmp.height;
      const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
      g.drawImage(bmp, 0, 0);
      const at = (/** @type {number} */ x) => Array.from(g.getImageData(x, Math.floor(bmp.height / 2), 1, 1).data);
      return { left: at(Math.floor(bmp.width / 4)), right: at(Math.floor((bmp.width * 3) / 4)) };
    }, b.toString('base64'));
    return { signature: b.subarray(0, 8).toString('hex'), width: b.readUInt32BE(16), height: b.readUInt32BE(20), depth: b[24], color: b[25], ...pixels };
  };
  /** WAV 没有画面，截不了：现场录一段左红右蓝的 720×1280 视频换给播放器（页面上显示的尺寸不变），放一下再暂停 */
  const useFramedVideo = (/** @type {import('playwright').Page} */ page, /** @type {string} */ selector) =>
    page.evaluate(async (sel) => {
      const c = document.createElement('canvas');
      c.width = 720;
      c.height = 1280;
      const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
      let n = 0;
      const paint = () => {
        g.fillStyle = '#e00000';
        g.fillRect(0, 0, 360, 1280);
        g.fillStyle = '#0000e0';
        g.fillRect(360, 0, 360, 1280);
        // 每帧动一点，画布才持续出帧
        g.fillStyle = '#e00000';
        g.fillRect(360, 0, 2, 2 + (n++ % 8));
      };
      paint();
      const rec = new MediaRecorder(c.captureStream(15), { mimeType: 'video/webm;codecs=vp8' });
      /** @type {Blob[]} */
      const chunks = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      const stopped = new Promise((r) => (rec.onstop = r));
      rec.start();
      const timer = setInterval(paint, 50);
      await new Promise((r) => setTimeout(r, 1500));
      clearInterval(timer);
      rec.stop();
      await stopped;
      const v = /** @type {HTMLVideoElement} */ (document.querySelector(sel));
      v.muted = true;
      const loaded = new Promise((r) => (v.onloadeddata = r));
      v.src = URL.createObjectURL(new Blob(chunks, { type: 'video/webm' }));
      await loaded;
      await v.play();
      await new Promise((r) => setTimeout(r, 400));
      v.pause();
    }, selector);
  /** @type {import('playwright').Download[]} */
  const pageDownloads = [];
  clipPage.on('download', (d) => pageDownloads.push(d));
  const shotPlayerBefore = await clipPlayerHtml();
  const requestsBeforeShot = requests.length;
  const captureSeq = () => panel.evaluate(() => /** @type {any} */ (globalThis).chrome.storage.local.get('captureSeq').then((/** @type {any} */ r) => r.captureSeq));
  const capture = () => Promise.all([panel.waitForEvent('download', { timeout: 15000 }), panel.getByTestId('clip-capture').click()]).then(([d]) => d);
  /** 在侧边栏里按 Ctrl+V，看系统剪贴板里现在是什么：是图片就解码，取尺寸和左右两边的像素（和 readPng 同一种取法）。
   *  不把侧边栏切到前台：e2e 里它是个普通标签页，切过去的话"当前标签页"就成了它自己，片段页就空了 */
  const pasteImage = async () => {
    await panel.evaluate(() => {
      /** @type {any} */ (window).__pasted = new Promise((resolve) =>
        document.addEventListener(
          'paste',
          async (e) => {
            const types = Array.from(e.clipboardData?.items ?? [], (i) => `${i.kind}:${i.type}`);
            const file = Array.from(e.clipboardData?.files ?? []).find((f) => f.type === 'image/png');
            if (!file) return resolve({ types });
            const signature = Array.from(new Uint8Array(await file.slice(0, 8).arrayBuffer()), (x) => x.toString(16).padStart(2, '0')).join('');
            const bmp = await createImageBitmap(file);
            const c = document.createElement('canvas');
            c.width = bmp.width;
            c.height = bmp.height;
            const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
            g.drawImage(bmp, 0, 0);
            const at = (/** @type {number} */ x) => Array.from(g.getImageData(x, Math.floor(bmp.height / 2), 1, 1).data);
            resolve({ types, signature, width: bmp.width, height: bmp.height, left: at(Math.floor(bmp.width / 4)), right: at(Math.floor((bmp.width * 3) / 4)) });
          },
          { once: true },
        ),
      );
    });
    await panel.keyboard.press('Control+V');
    return /** @type {Promise<{ types: string[]; signature?: string; width?: number; height?: number; left?: number[]; right?: number[] }>} */ (panel.evaluate(() => /** @type {any} */ (window).__pasted));
  };
  // 截图之前先在剪贴板里放一段文字：后面粘贴出图片，才说明是这次 Capture 放进去的
  await panel.evaluate(() => navigator.clipboard.writeText('截图之前的剪贴板'));
  const pastedBefore = await pasteImage();
  check(pastedBefore.signature === undefined && pastedBefore.types.includes('string:text/plain'), `截图之前剪贴板里是文字，不是图片：${pastedBefore.types.join(', ')}`);

  const shot1 = await capture();
  check(/^mock watch_00-00-0\d-\d{3}_original_00001\.png$/.test(shot1.suggestedFilename()), `文件名：标题_时间戳_original_序号.png：${shot1.suggestedFilename()}`);
  const png1 = await readPng(/** @type {string} */ (await shot1.path()));
  check(png1.signature === '89504e470d0a1a0a' && png1.depth === 8, 'PNG 文件头正确，8 位无损');
  check(png1.width === 1920 && png1.height === 1080, `按视频的真实尺寸存，不是页面上显示的尺寸：${png1.width}×${png1.height}`);
  check(png1.left[0] > 150 && png1.left[2] < 90 && png1.right[2] > 150 && png1.right[0] < 90, `存下的是视频这一帧，左红右蓝，不是黑帧（左 ${png1.left.join(',')}，右 ${png1.right.join(',')}）`);
  // 文件先存下、马上就能接着点；放进剪贴板是随后的事，放好了那一句才补上
  await panel.getByTestId('clip-capture-saved').filter({ hasText: '也已放进剪贴板' }).waitFor({ timeout: 10000 });
  const shotSaved = ((await panel.getByTestId('clip-capture-saved').textContent()) ?? '');
  check(shotSaved.includes(shot1.suggestedFilename()) && shotSaved.includes('1920×1080'), '侧边栏写明文件名和实际尺寸');
  check(shotSaved.includes('也已放进剪贴板') && (await panel.getByTestId('clip-capture-clipboard-error').count()) === 0, '侧边栏写明这张图也放进了剪贴板');
  const pasted1 = await pasteImage();
  check(
    pasted1.signature === '89504e470d0a1a0a' && pasted1.width === 1920 && pasted1.height === 1080,
    `下载的同时截图进了系统剪贴板：Ctrl+V 粘贴出来是 PNG，尺寸和存下的文件一样（${pasted1.width}×${pasted1.height}；剪贴板里有 ${pasted1.types.join(', ')}）`,
  );
  check(
    !!pasted1.left && !!pasted1.right && pasted1.left[0] > 150 && pasted1.left[2] < 90 && pasted1.right[2] > 150 && pasted1.right[0] < 90,
    `粘贴出来的就是这一帧，左红右蓝（左 ${pasted1.left?.join(',')}，右 ${pasted1.right?.join(',')}）`,
  );
  await panel.screenshot({ path: join(shots, '24b-clip-capture.png'), fullPage: true });

  // 2 = RGB，6 = 带一条全不透明的透明通道：没有显卡加速的机器（CI 就是）上 Chrome 的 Worker 画布编出来是 6，像素一样（DECISIONS §159）
  check([2, 6].includes(png1.color) && png1.left[3] === 255 && png1.right[3] === 255, `真彩色、完全不透明（颜色类型 ${png1.color}）`);

  // 连点第二次：序号递增。这里只能证明序号和文件；"不被 Chrome 拦"要真实下载限流才测得出（Playwright 接管下载时不限流），见 DECISIONS §50
  const shot2 = await capture();
  check(shot2.suggestedFilename().endsWith('_original_00002.png'), `再点一次序号递增：${shot2.suggestedFilename()}`);
  check(pageDownloads.length === 0, '下载算在侧边栏上，不算在 YouTube 页面上（从页面连续下载，第二次起 Chrome 会拦）');

  await clipPage.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('movie_player')).classList.add('ad-showing'));
  await panel.getByTestId('clip-capture').click();
  await panel.getByText('正在播广告：广告结束后再截图').waitFor({ timeout: 5000 });
  check((await captureSeq()) === 2, '广告时不截图，说明原因，不占序号');
  const pastedAfterAd = await pasteImage();
  check(
    pastedAfterAd.width === 1920 && pastedAfterAd.height === 1080 && (await panel.getByTestId('clip-capture-clipboard-error').count()) === 0,
    '广告时没截成：剪贴板原样未动（还是上一张截图），也不报剪贴板的错',
  );
  await clipPage.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('movie_player')).classList.remove('ad-showing'));

  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '视频已暂停' }).waitFor({ timeout: 10000 });
  const shot3 = await capture();
  check(shot3.suggestedFilename().endsWith('_original_00003.png'), `录制中也能截：${shot3.suggestedFilename()}`);
  check((await panel.getByTestId('clip-live').count()) === 1 && (await clipStatus.textContent())?.includes('视频已暂停') === true, '截图不打断正在进行的录制');
  // 录制中那张和平时截的一模一样
  const png3 = await readPng(/** @type {string} */ (await shot3.path()));
  check(
    png3.signature === png1.signature && png3.width === 1920 && png3.height === 1080 && png3.color === png1.color && JSON.stringify([png3.left, png3.right]) === JSON.stringify([png1.left, png1.right]),
    `录制中那张和平时截的尺寸、颜色一样（左 ${png3.left.join(',')}，右 ${png3.right.join(',')}）`,
  );
  // 剪贴板写不进去（这里让浏览器像"侧边栏没有焦点"那样拒绝）：文件照常存下，界面说明没放进剪贴板，剪贴板里还是原来的内容
  // 先等上一张（录制中截的那张）写完剪贴板，再往里放文字：不然它可能晚一步落进去，把这段文字盖掉
  await panel.getByTestId('clip-capture-saved').filter({ hasText: shot3.suggestedFilename() }).filter({ hasText: '也已放进剪贴板' }).waitFor({ timeout: 10000 });
  await panel.evaluate(() => navigator.clipboard.writeText('写不进去之前的剪贴板'));
  await panel.evaluate(() => {
    navigator.clipboard.write = () => Promise.reject(new DOMException('Document is not focused.', 'NotAllowedError'));
  });
  const shot4 = await capture();
  const png4 = await readPng(/** @type {string} */ (await shot4.path()));
  await panel.getByTestId('clip-capture-clipboard-error').waitFor({ timeout: 5000 });
  const clipboardError = (await panel.getByTestId('clip-capture-clipboard-error').textContent()) ?? '';
  const shot4Saved = (await panel.getByTestId('clip-capture-saved').textContent()) ?? '';
  check(shot4.suggestedFilename().endsWith('_original_00004.png') && png4.width === 1920 && png4.height === 1080, `剪贴板写不进去时文件照常存下：${shot4.suggestedFilename()}`);
  check(
    clipboardError.includes('没能放进剪贴板') && clipboardError.includes('侧边栏当时不在最前面') && shot4Saved.includes(shot4.suggestedFilename()) && !shot4Saved.includes('也已放进剪贴板'),
    `并用人话说明这张图没放进剪贴板，不假装放进去了：${clipboardError}`,
  );
  await panel.evaluate(() => {
    // 去掉上面盖在实例上的那一个，回到浏览器自己的 write
    delete (/** @type {any} */ (navigator.clipboard).write);
  });
  const pastedAfterDenied = await pasteImage();
  check(pastedAfterDenied.signature === undefined && pastedAfterDenied.types.includes('string:text/plain'), `剪贴板里还是原来的文字：${pastedAfterDenied.types.join(', ')}`);
  await panel.getByTestId('clip-stop').click();
  await panel.getByTestId('clip-live').waitFor({ state: 'detached', timeout: 5000 });

  check(JSON.stringify(await clipPlayerHtml()) === JSON.stringify(shotPlayerBefore), '截图没有往页面里加任何元素，播放器原样未动');
  check(requests.slice(requestsBeforeShot).every((r) => r.path.startsWith('/media/')), '截图与保存不发任何网络请求');

  // 用户 2026-12-30 要求（DECISIONS §159）：页面忙的时候截图也得及时。以前在页面主线程上编 PNG，只用空闲的时间一行行编，
  // 像下面这样忙着时要等 5 秒以上；现在页面只取一次像素，在侧边栏的 Worker 里编
  console.log('\n[Capture：页面主线程一直在忙时也很快；存着上一张时能接着点；按住拖走不算]');
  await clipPage.evaluate(() => {
    const until = performance.now() + 20_000;
    const work = () => {
      const t = performance.now();
      while (performance.now() - t < 60);
      if (performance.now() < until && !(/** @type {any} */ (window).__idle)) setTimeout(work, 4);
    };
    work();
  });
  const busyFrom = Date.now();
  const busyShot = await capture();
  const busyMs = Date.now() - busyFrom;
  check(busyMs < 3000, `页面主线程忙着（每次占 60 毫秒、只歇 4 毫秒）：从点下去到交给浏览器保存用了 ${busyMs} 毫秒（以前这样要 5 秒以上）`);
  const busyPng = await readPng(/** @type {string} */ (await busyShot.path()), panel);
  check(busyPng.width === 1920 && busyPng.height === 1080 && busyPng.left[0] > 150 && busyPng.right[2] > 150, `存下的还是完整的这一帧（${busyPng.width}×${busyPng.height}）`);
  await clipPage.evaluate(() => {
    /** @type {any} */ (window).__idle = true;
  });
  // 连着点两下，不等前一张：两张都存下，序号连着
  const seqBeforeBurst = /** @type {number} */ (await captureSeq());
  /** @type {string[]} */
  const burst = [];
  const onBurst = (/** @type {import('playwright').Download} */ d) => void burst.push(d.suggestedFilename());
  panel.on('download', onBurst);
  const captureBtn = panel.getByTestId('clip-capture');
  await captureBtn.click();
  await captureBtn.click();
  check(await captureBtn.isEnabled(), '存着的时候 Capture 一直点得下去');
  for (let i = 0; i < 50 && burst.length < 2; i++) await panel.waitForTimeout(100);
  panel.off('download', onBurst);
  const burstSeqs = burst.map((f) => Number(/_(\d+)\.png$/.exec(f)?.[1]));
  // 第一下还没截到时点的第二下是同一个画面，不另存一张：两种都对，但存下的一定连号、不缺
  check(burst.length >= 1 && burstSeqs.every((n, i) => n === seqBeforeBurst + 1 + i) && (await captureSeq()) === seqBeforeBurst + burst.length, `连点两下：${burst.join('、')}`);
  // 按下去又拖到别处松开：不算点击，不存、不占号
  const captureAt = /** @type {{ x: number; y: number; width: number; height: number }} */ (await captureBtn.boundingBox());
  const seqBeforeDrag = await captureSeq();
  await panel.mouse.move(captureAt.x + captureAt.width / 2, captureAt.y + captureAt.height / 2);
  await panel.mouse.down();
  await panel.mouse.move(captureAt.x + captureAt.width / 2, captureAt.y + 200);
  await panel.mouse.up();
  await panel.waitForTimeout(800);
  check((await captureSeq()) === seqBeforeDrag, '在 Capture 上按下、拖到别处松开：不存、不占序号');

  await clipPage.close();
  await panel.bringToFront();

  // ───────────────────────── 小红书 ─────────────────────────
  console.log('\n[小红书：博主主页 → 卡片作者那一行显示发布时间；卡片高度不变，不压住下面那张]');
  await panel.bringToFront();
  await panel.getByRole('tab', { name: '小红书' }).click();
  check(((await panel.getByTestId('xhs-empty').textContent()) ?? '').includes('还没有收藏'), '侧边栏"小红书"页：还没有收藏时说明怎么开始');
  const xhsReqStart = requests.length;
  const xhsProfileUrl = `${MOCK}/xhs/user/profile/${XHS_UID}?xsec_token=ABprofile%3D&xsec_source=pc_feed`;
  const [xhs] = await Promise.all([context.waitForEvent('page'), panel.evaluate((url) => /** @type {any} */ (globalThis).chrome.tabs.create({ url, active: true }), xhsProfileUrl)]);
  xhs.on('pageerror', (e) => consoleErrors.push(`xhs pageerror: ${e.message}`));
  xhs.on('console', (m) => m.type() === 'error' && consoleErrors.push(`xhs: ${m.text()}`));
  await xhs.waitForFunction(() => document.querySelectorAll('[data-tubemuse="xhs-time"][data-source="page"]').length === 2, null, { timeout: 15000 });
  const xhsTimes = await xhs.evaluate(() =>
    [...document.querySelectorAll('section.note-item')].map((s) => {
      const t = /** @type {HTMLTimeElement} */ (s.querySelector('[data-tubemuse="xhs-time"]'));
      const d = new Date(t.dateTime);
      const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
      const local = `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
      return { text: t.textContent, iso: t.dateTime, source: t.dataset.source, hint: t.title, local, between: t.previousElementSibling?.matches('a.author') && t.nextElementSibling?.matches('.like-wrapper') };
    }),
  );
  const [t1, t2, t3] = xhsTimes;
  check(t1.source === 'page' && t1.iso === new Date(XHS_N1.time).toISOString() && t1.text === t1.local && !t1.hint, `登录后的卡片：显示页面数据里的发布时间 ${t1.text}（比笔记 ID 推算的晚 2 小时，以页面数据为准；本地时区，精确到分钟）`);
  check(t2.source === 'page' && t2.iso === new Date(XHS_N2.time).toISOString(), `未登录样式的卡片（链接里没有笔记 ID）：按位置 + 标题对上页面数据 ${t2.text}`);
  check(t3.source === 'id' && t3.iso === new Date(XHS_N3.idTime).toISOString() && t3.text === `≈${t3.local}` && t3.hint.includes('笔记 ID'), `页面数据里没有的笔记：由笔记 ID 推算，显示 ${t3.text} 并在悬停提示里说明`);
  check(xhsTimes.every((t) => t.between), '时间插在作者名与点赞数之间（红框区域，作者那一行）');
  const xhsLayout = await xhs.evaluate(() => {
    const L = /** @type {any} */ (window).__layout;
    const cards = [...document.querySelectorAll('section.note-item')].map((s) => s.getBoundingClientRect());
    const sameHeights = L.every((/** @type {any} */ l, /** @type {number} */ i) => Math.abs(cards[i].height - l.height) < 0.5);
    const noOverlap = L.every((/** @type {any} */ a, /** @type {number} */ i) => L.every((/** @type {any} */ b, /** @type {number} */ j) => i === j || a.col !== b.col || cards[i].bottom <= cards[j].top + 0.5 || cards[j].bottom <= cards[i].top + 0.5));
    const rows = [...document.querySelectorAll('section.note-item .author-wrapper')].map((r) => r.getBoundingClientRect().height);
    return { sameHeights, noOverlap, oneLine: rows.every((h) => Math.abs(h - 20) < 0.5) };
  });
  check(xhsLayout.sameHeights && xhsLayout.noOverlap && xhsLayout.oneLine, '卡片高度与小红书排版时一样、同一列上下卡片不重叠、作者那一行仍是一行');
  await panel.getByTestId('xhs-tab-status').filter({ hasText: '找到 3 张笔记卡片' }).waitFor({ timeout: 5000 });
  const xhsStatus = (await panel.getByTestId('xhs-tab-status').textContent()) ?? '';
  check(xhsStatus.includes('博主主页') && xhsStatus.includes('2 张显示页面数据里的发布时间') && xhsStatus.includes('1 张由笔记 ID 推算'), `侧边栏说明当前页的情况：${xhsStatus}`);
  check(((await panel.getByTestId('xhs-latest-status').textContent()) ?? '').includes('收藏这位博主后'), '还没收藏这位博主：说明收藏后会记下 TA 最新 5 条笔记');
  await xhs.screenshot({ path: join(shots, '25-xhs-profile.png') });

  console.log('\n[小红书：卡片上点"收藏" → 弹窗加标签 → 存在本机；不打开笔记、不点小红书自己的元素]');
  const xhsCard = (/** @type {number} */ i) => xhs.locator('section.note-item').nth(i);
  const xhsStored = () => panel.evaluate(async () => (await /** @type {any} */ (globalThis).chrome.storage.local.get('xhs')).xhs ?? { notes: {}, users: {} });
  const saveOpacity = (/** @type {number} */ i) => xhsCard(i).locator('[data-tubemuse="xhs-save"]').evaluate((h) => getComputedStyle(h).opacity);
  await xhs.mouse.move(400, 10);
  await xhs.waitForTimeout(300);
  const hiddenBefore = await saveOpacity(0);
  await xhsCard(0).hover();
  await xhs.waitForTimeout(300);
  check(hiddenBefore === '0' && (await saveOpacity(0)) === '1', '"收藏"平时不显示，鼠标移到卡片上时出现在封面左下角');
  const coverBox = await xhsCard(0).locator('a.cover').boundingBox();
  const saveBox = await xhsCard(0).locator('[data-tubemuse="xhs-save"] button').boundingBox();
  check(!!coverBox && !!saveBox && saveBox.y > coverBox.y && saveBox.y + saveBox.height <= coverBox.y + coverBox.height && saveBox.x >= coverBox.x, '按钮在封面范围内（不占卡片高度）');
  await xhsCard(0).locator('[data-tubemuse="xhs-save"] button').click();
  const xhsPop = xhs.locator('[data-tubemuse="xhs-pop"]');
  await xhsPop.locator('section[data-kind="note"] input').waitFor({ timeout: 5000 });
  check(((await xhsPop.locator('.pop').textContent()) ?? '').includes('不会在小红书上收藏或关注'), '弹窗写明只存在本机、不会在小红书上收藏或关注');
  check(((await xhsPop.locator('section[data-kind="user"] .name').textContent()) ?? '') === '李诞小卖部', '弹窗里同时有这篇笔记和它的作者');
  await xhsPop.locator('section[data-kind="note"] input').fill('书单，AI');
  await xhsPop.locator('section[data-kind="note"] input').press('Enter');
  await xhsCard(0).locator('[data-tubemuse="xhs-save"] button').filter({ hasText: '已收藏 · 2' }).waitFor({ timeout: 5000 });
  const st1 = await xhsStored();
  const n1 = st1.notes[XHS_N1.id];
  check(
    !!n1 &&
      JSON.stringify(n1.tags) === JSON.stringify(['书单', 'AI']) &&
      n1.url === `${MOCK}/xhs/user/profile/${XHS_UID}/${XHS_N1.id}?xsec_token=ABtoken1%3D&xsec_source=pc_user` &&
      n1.publishedAt === XHS_N1.time &&
      n1.timeSource === 'page' &&
      n1.title === XHS_N1.title &&
      n1.authorId === XHS_UID &&
      n1.authorName === '李诞小卖部',
    '加标签即收藏：标题、作者、发布时间（页面数据）、带 xsec_token 的链接、两个标签都存进本机',
  );
  check(xhs.url() === xhsProfileUrl && (await xhs.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '没有打开笔记，也没有点到小红书自己的任何元素');
  await xhsPop.getByRole('button', { name: '收藏这位博主' }).click();
  await xhs.locator('[data-tubemuse="xhs-save-inline"][data-for="profile"] button').filter({ hasText: '已收藏博主' }).waitFor({ timeout: 5000 });
  const st2 = await xhsStored();
  check(st2.users[XHS_UID]?.name === '李诞小卖部' && st2.users[XHS_UID]?.url === `${MOCK}/xhs/user/profile/${XHS_UID}?xsec_source=pc_note`, '弹窗里一键收藏这位博主；博主主页名字旁的按钮随之变成"已收藏博主"');

  // 收藏的博主的最新笔记（DECISIONS §97）：就在 TA 的主页上，收藏之后立即从页面数据里记下，不发请求
  const xhsLatest = async () => {
    for (let i = 0; i < 50; i++) {
      const l = (await xhsStored()).users[XHS_UID]?.latest;
      if (l) return l;
      await panel.waitForTimeout(100);
    }
    return undefined;
  };
  const latest = await xhsLatest();
  const profileNote = (/** @type {string} */ id, /** @type {string} */ token) => `${MOCK}/xhs/user/profile/${XHS_UID}/${id}?xsec_token=${encodeURIComponent(token)}&xsec_source=pc_user`;
  check(
    !!latest &&
      JSON.stringify(latest.notes.map((/** @type {any} */ n) => n.title)) === JSON.stringify(XHS_LATEST.map((n) => n.title)) &&
      JSON.stringify(latest.notes.map((/** @type {any} */ n) => n.time)) === JSON.stringify(XHS_LATEST.map((n) => n.time)),
    `收藏这位博主后记下 TA 最新 5 条笔记，从新到旧（置顶的旧笔记、"收藏"页签里别人的笔记不算）：${latest?.notes.map((/** @type {any} */ n) => n.title).join(' / ')}`,
  );
  const [l1, l2, l3, ln2, ln1] = latest?.notes ?? [];
  check(
    l1?.url === profileNote(XHS_L1.id, XHS_L1.token) && l2?.url === profileNote(XHS_L2.id, XHS_L2.token) && ln1?.url === profileNote(XHS_N1.id, XHS_N1.token) && !l3?.url && !ln2?.url && !ln2?.id,
    '链接：卡片上的链接优先（N1 用卡片上的令牌，不用页面数据里的），没有卡片的用页面数据里的令牌拼主页笔记链接；没有令牌、没有 ID 的不存链接',
  );
  check(!JSON.stringify(latest).includes(XHS_PINNED.title) && !JSON.stringify(latest).includes(XHS_THEIRS.title), '置顶的旧笔记、别人的笔记都不在里面');
  await panel.getByTestId('xhs-latest-status').filter({ hasText: '已记下 TA 最新 5 条笔记' }).waitFor({ timeout: 5000 });
  check(true, '侧边栏顶部说明：已记下 TA 最新 5 条笔记');
  await xhsPop.getByRole('button', { name: '去掉标签 AI' }).click();
  await xhsCard(0).locator('[data-tubemuse="xhs-save"] button').filter({ hasText: '已收藏 · 1' }).waitFor({ timeout: 5000 });
  check(JSON.stringify((await xhsStored()).notes[XHS_N1.id].tags) === JSON.stringify(['书单']), '在弹窗里去掉一个标签');
  await xhsPop.locator('section[data-kind="note"] input').press('Escape');
  await xhsPop.waitFor({ state: 'detached', timeout: 3000 });
  check(true, '按 Esc 关闭弹窗');
  await xhs.mouse.move(400, 10);
  await xhs.waitForTimeout(300);
  check((await saveOpacity(0)) === '1' && (await saveOpacity(2)) === '0', '收藏过的卡片按钮常驻（"已收藏 · 1"），没收藏的仍然只在悬停时出现');

  console.log('\n[小红书：未登录样式的卡片 → 只能收藏博主；常用标签一键加]');
  await xhsCard(1).hover();
  await xhsCard(1).locator('[data-tubemuse="xhs-save"] button').click();
  await xhsPop.locator('.pop').waitFor({ timeout: 3000 });
  check(((await xhsPop.locator('section[data-kind="note"]').textContent()) ?? '').includes('登录后才能收藏这篇笔记'), '卡片上没有笔记链接时说明原因（博主照常可以收藏）');
  await xhsCard(1).locator('[data-tubemuse="xhs-save"] button').click();
  await xhsPop.waitFor({ state: 'detached', timeout: 3000 });
  await xhsCard(2).hover();
  await xhsCard(2).locator('[data-tubemuse="xhs-save"] button').click();
  await xhsPop.locator('section[data-kind="note"]').getByRole('button', { name: '+书单' }).click();
  await xhsCard(2).locator('[data-tubemuse="xhs-save"] button').filter({ hasText: '已收藏 · 1' }).waitFor({ timeout: 5000 });
  const n3 = (await xhsStored()).notes[XHS_N3.id];
  check(n3?.timeSource === 'id' && n3.publishedAt === XHS_N3.idTime && JSON.stringify(n3.tags) === JSON.stringify(['书单']), '点"常用"里的标签直接收藏；时间记为由笔记 ID 推算');
  await xhs.keyboard.press('Escape');
  await xhs.mouse.click(400, 10);
  await xhsPop.waitFor({ state: 'detached', timeout: 3000 });
  check(true, '点弹窗外面关闭');

  console.log('\n[小红书：虚拟列表把卡片换成另一篇 → 时间跟着换；设置里关掉时间 / 按钮]');
  await xhs.evaluate(({ id, title }) => /** @type {any} */ (window).__recycle(2, id, title), { id: XHS_N4.id, title: XHS_N4.title });
  await xhs.waitForFunction((iso) => /** @type {HTMLTimeElement | null} */ (document.querySelector('section.note-item[data-index="12"] [data-tubemuse="xhs-time"]'))?.dateTime === iso, new Date(XHS_N4.idTime).toISOString(), { timeout: 5000 });
  check((await xhsCard(2).locator('[data-tubemuse="xhs-save"] button').textContent())?.trim() === '收藏', '换成的那篇没收藏过：按钮回到"收藏"');
  const setXhs = (/** @type {Record<string, boolean>} */ patch) =>
    panel.evaluate(async (p) => {
      const c = /** @type {any} */ (globalThis).chrome;
      const { settings = {} } = await c.storage.local.get('settings');
      await c.storage.local.set({ settings: { ...settings, xhs: { ...settings.xhs, ...p } } });
    }, patch);
  await setXhs({ showTime: false });
  await xhs.waitForFunction(() => document.querySelectorAll('[data-tubemuse="xhs-time"]').length === 0, null, { timeout: 5000 });
  await setXhs({ showTime: true, enabled: false });
  await xhs.waitForFunction(() => document.querySelectorAll('[data-tubemuse^="xhs"]').length === 0, null, { timeout: 5000 });
  check(true, '关掉"显示发布时间"、关掉整个小红书功能：页面上 TubeMuse 加的东西全部消失');
  await setXhs({ enabled: true });
  await xhs.waitForFunction(() => document.querySelectorAll('[data-tubemuse="xhs-time"]').length === 3, null, { timeout: 5000 });
  check(true, '重新打开后恢复');

  console.log('\n[小红书：笔记详情 → 日期旁显示精确发布时间；"关注"旁的按钮显示已收藏]');
  await xhs.goto(`${MOCK}/xhs/explore/${XHS_N1.id}?xsec_token=ABtoken1%3D&xsec_source=pc_user`);
  await xhs.locator('[data-tubemuse="xhs-detail-time"][data-source="page"]').waitFor({ timeout: 10000 });
  const detail = await xhs.evaluate(() => {
    const t = /** @type {HTMLTimeElement} */ (document.querySelector('[data-tubemuse="xhs-detail-time"]'));
    return { text: t.textContent, iso: t.dateTime, afterDate: t.previousElementSibling?.classList.contains('date') };
  });
  check(detail.iso === new Date(XHS_N1.time).toISOString() && /^发布于 \d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/.test(detail.text ?? '') && !!detail.afterDate, `详情页日期旁：${detail.text}`);
  // 2026-11-04 用户报告：详情页里看不到"收藏"。页面里有两份作者栏，按钮被放进了顶上藏起来的那份
  const placed = await xhs.evaluate(() => {
    const all = document.querySelectorAll('[data-tubemuse="xhs-save-inline"][data-for="note"]');
    const h = /** @type {HTMLElement | undefined} */ (all[0]);
    const follow = h?.nextElementSibling;
    const a = h?.getBoundingClientRect();
    const b = follow?.getBoundingClientRect();
    return {
      count: all.length,
      visible: !!h && h.getClientRects().length > 0,
      inPanel: !!h?.closest('.interaction-container .author-container'),
      nextToFollow: !!follow?.classList.contains('note-detail-follow-btn') && !!a && !!b && a.right <= b.left + 0.5 && a.bottom > b.top && a.top < b.bottom,
      inComments: !!h?.closest('.comments-el'),
    };
  });
  check(
    placed.count === 1 && placed.visible && placed.inPanel && placed.nextToFollow && !placed.inComments,
    `笔记详情里有两份作者栏（顶上那份藏着）："收藏"放在看得见的那份里、紧挨"关注"左边，不进评论区（${JSON.stringify(placed)}）`,
  );
  const inline = xhs.locator('[data-tubemuse="xhs-save-inline"][data-for="note"] button');
  check(((await inline.textContent()) ?? '').includes('已收藏 · 1'), '"关注"旁的按钮显示这篇已收藏');
  await inline.click();
  await xhsPop.locator('section[data-kind="user"]').filter({ hasText: '移出收藏' }).waitFor({ timeout: 3000 });
  check((await xhs.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '弹窗里同时有笔记和作者；没有点到"关注"');
  await xhs.keyboard.press('Escape');

  console.log('\n[小红书：侧边栏 → 博主卡片下的最新笔记；筛选、改名标签、移出与撤销]');
  await panel.bringToFront();
  await panel.getByTestId('xhs-list').waitFor({ timeout: 5000 });
  check((await panel.getByTestId('xhs-item').count()) === 3, '侧边栏列出收藏的 2 篇笔记与 1 位博主');
  const blogger = panel.locator('[data-testid="xhs-item"][data-kind="user"]');
  const latestRows = await blogger.getByTestId('xhs-latest-note').evaluateAll((lis) =>
    lis.map((li) => {
      const t = /** @type {HTMLTimeElement} */ (li.querySelector('time'));
      const a = /** @type {HTMLAnchorElement} */ (li.querySelector('a'));
      return { date: t.textContent, iso: t.dateTime, hint: t.title, title: a.textContent, href: a.href, target: a.target };
    }),
  );
  check(
    latestRows.length === 5 &&
      latestRows.every((r, i) => r.iso === new Date(XHS_LATEST[i].time).toISOString() && /^\d{4}-\d{2}-\d{2}$/.test(r.date ?? '') && r.title === XHS_LATEST[i].title && r.hint.startsWith('发布于 ') && r.target === '_blank'),
    `博主卡片下列出 TA 最新 5 条笔记，每行是发布日期 + 标题，从新到旧：${latestRows.map((r) => `${r.date} ${r.title}`).join(' / ')}`,
  );
  check(
    latestRows[0]?.href === profileNote(XHS_L1.id, XHS_L1.token) && latestRows[2]?.href === `${MOCK}/xhs/user/profile/${XHS_UID}?xsec_source=pc_note` && latestRows[4]?.href === profileNote(XHS_N1.id, XHS_N1.token),
    '点标题在新标签页打开那篇笔记；没有链接的那几篇打开博主主页',
  );
  check(((await blogger.getByTestId('xhs-latest-at').textContent()) ?? '').includes('更新') && (await blogger.getByTestId('xhs-remove').count()) === 1 && (await blogger.locator('.xhs-tags input').count()) === 1, '卡片上写着最新笔记什么时候更新的；标签、移出收藏照旧');
  await setXhs({ recordLatest: false });
  await blogger.getByTestId('xhs-latest').waitFor({ state: 'detached', timeout: 5000 });
  check((await panel.getByTestId('xhs-latest-note').count()) === 0, '设置里关掉"记下最新笔记"：博主卡片下不再显示');
  await setXhs({ recordLatest: true });
  await blogger.getByTestId('xhs-latest').waitFor({ timeout: 5000 });
  check(true, '重新打开后照旧显示（记下的没有丢）');
  check(((await panel.getByTestId('xhs-item').filter({ hasText: XHS_N1.title }).getByTestId('xhs-item-time').textContent()) ?? '').startsWith('发布 '), '笔记显示发布时间');
  await panel.getByTestId('xhs-tag-filter').getByRole('button', { name: /#书单/ }).click();
  check((await panel.getByTestId('xhs-item').count()) === 2, '按标签 #书单 筛选');
  await panel.getByRole('button', { name: '管理标签' }).click();
  await panel.getByTestId('xhs-tag-manager').getByRole('button', { name: '改名' }).first().click();
  await panel.getByRole('textbox', { name: '把 #书单 改名为' }).fill('读书');
  await panel.getByRole('textbox', { name: '把 #书单 改名为' }).press('Enter');
  /** 等本机存储里的收藏满足条件（waitForFunction 不等异步判断的结果，所以在这边轮询） */
  const untilStored = async (/** @type {(s: any) => boolean} */ ok) => {
    for (let i = 0; i < 50 && !ok(await xhsStored()); i++) await panel.waitForTimeout(100);
    return ok(await xhsStored());
  };
  const renamed = await untilStored((s) => JSON.stringify(s.notes[XHS_N3.id]?.tags) === '["读书"]' && JSON.stringify(s.notes[XHS_N1.id]?.tags) === '["读书"]');
  check(renamed && (await panel.getByTestId('xhs-item').count()) === 2, '标签改名后两篇笔记都跟着改，筛选跟到新名字');
  await panel.getByTestId('xhs-item').filter({ hasText: XHS_N3.title }).getByTestId('xhs-remove').click();
  await panel.getByRole('button', { name: '撤销' }).waitFor({ timeout: 3000 });
  check(!(await xhsStored()).notes[XHS_N3.id], '移出收藏');
  await panel.getByRole('button', { name: '撤销' }).click();
  check(await untilStored((s) => JSON.stringify(s.notes[XHS_N3.id]?.tags) === '["读书"]'), '撤销后原样放回（标签还在）');
  await panel.screenshot({ path: join(shots, '26-xhs-panel.png'), fullPage: true });

  console.log('\n[小红书：视频笔记 → 片段页录一段 → 卡住时不录 → 停在最后一帧算播完 → 自动保存，记录能回到这篇笔记]');
  await panel.bringToFront();
  await panel.getByRole('tab', { name: '片段', exact: true }).click();
  // 把侧边栏拿到前台时，当前标签页变成了侧边栏自己：切回小红书那个标签页（就像你点回它）
  await panel.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const [t] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('/xhs/explore/'));
    await c.tabs.update(t.id, { active: true });
  });
  await clipStatus.filter({ hasText: '这篇笔记里没有视频' }).waitFor({ timeout: 10000 });
  check(true, '图文笔记：说明没有视频可录');
  const xhsVideoUrl = `${MOCK}/xhs/explore/${XHS_V1.id}?xsec_token=${encodeURIComponent(XHS_V1.token)}&xsec_source=pc_feed`;
  await xhs.goto(xhsVideoUrl);
  await xhs.waitForFunction(() => (document.querySelector('.player-el video') instanceof HTMLVideoElement ? /** @type {HTMLVideoElement} */ (document.querySelector('.player-el video')).readyState : 0) >= 2, null, { timeout: 30000 });
  /** 在小红书页面里对播放器的视频做点什么（模拟你播放、拖动，或播放器自己的行为） */
  const onXhsVideo = (/** @type {string} */ code) => xhs.evaluate(`(() => { const v = document.querySelector('.player-el video'); ${code} })()`);
  await onXhsVideo('return v.play();');
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  check(
    ((await panel.getByTestId('clip-title').textContent()) ?? '') === XHS_V1.title && (await panel.getByTestId('clip-burn').count()) === 0 && (await panel.getByTestId('clip-no-burn').count()) === 1,
    '小红书视频笔记：侧边栏显示笔记标题（来自页面标题），不提供字幕烧录并说明原因',
  );
  check((await panel.getByTestId('clip-capture').count()) === 1, '小红书视频笔记：有 Capture 按钮');
  const xhsPlayerHtml = () => xhs.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('.media-container')).outerHTML);
  await playPauseWorks(xhs, `document.querySelector('.player-el video')`, '小红书笔记');
  const xhsPlayerBefore = await xhsPlayerHtml();
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  const xhsBadge = await sw2.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const [t] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('/xhs/explore/'));
    return c.action.getBadgeText({ tabId: t.id });
  });
  check(xhsBadge === 'REC', `小红书上录制中，工具栏图标也显示 REC（实际："${xhsBadge}"）`);
  await xhs.waitForTimeout(2000);
  // 进度卡住（倍速 0：没暂停，进度不动）：当缓冲，不录静止画面
  await onXhsVideo('v.playbackRate = 0;');
  await clipStatus.filter({ hasText: '缓冲中' }).waitFor({ timeout: 5000 });
  const atStall = await recordedSec();
  await xhs.waitForTimeout(1500);
  check((await recordedSec()) === atStall, `播放中进度卡住：自动暂停录制，不录静止画面（停在 ${atStall} 秒）`);
  await onXhsVideo('v.playbackRate = 1;');
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 5000 });
  await xhs.waitForTimeout(1500);
  // 小红书的播放器放到最后一帧就停住，既不暂停也不报"播完"（2026-11-04 实测）：模拟成倍速 0、停在结尾前 0.2 秒
  const [xhsDl] = await Promise.all([xhs.waitForEvent('download', { timeout: 15000 }), onXhsVideo('v.playbackRate = 0; v.currentTime = v.duration - 0.2;')]);
  const xhsName = xhsDl.suggestedFilename();
  check(/^视频日记Day255｜一人公司怎么做_00m0\ds-00m1\ds\.(mp4|webm)$/.test(xhsName), `停在最后一帧算播完，自动结束并保存；文件名用笔记标题与起止时间：${xhsName}`);
  await panel.getByTestId('clip-ready').filter({ hasText: '视频播完了' }).waitFor({ timeout: 5000 });
  const xhsClip = await analyzeClip(xhs, /** @type {string} */ (await xhsDl.path()));
  check(
    container(xhsClip.head) === xhsName.split('.').pop() && xhsClip.duration > 2.5 && xhsClip.rms > 0.02,
    `录到了这篇笔记视频的画面与声音（${xhsClip.duration.toFixed(1)} 秒，响度 ${xhsClip.rms.toFixed(3)}）`,
  );
  const xhsLog = (await clipLog())[0];
  check(
    xhsLog?.site === 'xhs' && xhsLog.videoId === XHS_V1.id && xhsLog.title === XHS_V1.title && xhsLog.url === `${MOCK}/xhs/explore/${XHS_V1.id}?xsec_token=ABvideo1%3D&xsec_source=pc_feed` && xhsLog.fileName === xhsName,
    '"最近录过的片段"记下这是小红书笔记，带上能回到这篇笔记的链接（含 xsec_token）',
  );
  check(((await panel.getByTestId('clip-log').textContent()) ?? '').includes('小红书 · '), '侧边栏的片段清单标出小红书');
  check(
    JSON.stringify(await xhsPlayerHtml()) === JSON.stringify(xhsPlayerBefore) && (await xhs.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0,
    '录制没有往小红书页面里加任何元素，没有点到小红书自己的任何东西',
  );

  console.log('\n[小红书：录制中关掉这篇笔记（站内跳走）→ 这一段自动结束并保存]');
  await onXhsVideo('v.playbackRate = 1; v.currentTime = 0; return v.play();');
  await clipStatus.filter({ hasText: '已保存' }).waitFor({ timeout: 5000 });
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await xhs.waitForTimeout(1500);
  const [closeDl] = await Promise.all([xhs.waitForEvent('download', { timeout: 10000 }), xhs.evaluate(() => history.pushState(null, '', '/xhs/explore'))]);
  check(/^视频日记Day255｜一人公司怎么做_.*\.(mp4|webm)$/.test(closeDl.suggestedFilename()), `关掉笔记时自动结束这一段并保存：${closeDl.suggestedFilename()}`);
  await panel.getByTestId('clip-ready').filter({ hasText: '关掉了这篇笔记' }).waitFor({ timeout: 5000 });
  check(true, '侧边栏说明这一段为什么结束');

  console.log('\n[小红书：Capture → 按视频的真实尺寸存无损 PNG，由侧边栏交给浏览器；不动页面]');
  await xhs.goto(xhsVideoUrl);
  await xhs.waitForFunction(() => (document.querySelector('.player-el video') instanceof HTMLVideoElement ? /** @type {HTMLVideoElement} */ (document.querySelector('.player-el video')).readyState : 0) >= 2, null, { timeout: 30000 });
  await useFramedVideo(xhs, '.player-el video');
  await panel.getByTestId('clip-capture').waitFor({ timeout: 10000 });
  /** @type {import('playwright').Download[]} */
  const xhsPageDownloads = [];
  const onXhsPageDownload = (/** @type {import('playwright').Download} */ d) => xhsPageDownloads.push(d);
  xhs.on('download', onXhsPageDownload);
  const xhsShotHtmlBefore = await xhsPlayerHtml();
  const xhsSeqBefore = await captureSeq();
  const xhsShot = await capture();
  const xhsShotName = xhsShot.suggestedFilename();
  check(xhsShotName.startsWith('视频日记Day255｜一人公司怎么做_00-00-0') && xhsShotName.endsWith(`_original_${String(xhsSeqBefore + 1).padStart(5, '0')}.png`), `文件名：笔记标题_时间戳_original_序号.png，序号接着往下排：${xhsShotName}`);
  const xhsPng = await readPng(/** @type {string} */ (await xhsShot.path()), xhs);
  check(xhsPng.signature === '89504e470d0a1a0a' && xhsPng.depth === 8 && xhsPng.width === 720 && xhsPng.height === 1280, `按视频的真实尺寸存，不是页面上显示的 320×180：${xhsPng.width}×${xhsPng.height}`);
  check(xhsPng.left[0] > 150 && xhsPng.left[2] < 90 && xhsPng.right[2] > 150 && xhsPng.right[0] < 90, `存下的是这篇笔记视频的这一帧，左红右蓝，不是黑帧（左 ${xhsPng.left.join(',')}，右 ${xhsPng.right.join(',')}）`);
  check(xhsPageDownloads.length === 0, '下载算在侧边栏上，不算在小红书页面上（从页面连续下载，第二次起 Chrome 会拦）');
  xhs.off('download', onXhsPageDownload);
  check(JSON.stringify(await xhsPlayerHtml()) === JSON.stringify(xhsShotHtmlBefore) && (await xhs.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '截图没有往小红书页面里加任何元素，没有点到小红书自己的任何东西');
  await panel.getByRole('tab', { name: '小红书' }).click();

  console.log('\n[小红书：网络红线]');
  const xhsPageReqs = requests.slice(xhsReqStart).filter((r) => String(r.headers.referer ?? '').startsWith(`${MOCK}/xhs/`));
  check(
    xhsPageReqs.every((r) => r.method === 'GET' && (r.path.startsWith('/xhs/') || r.path === '/favicon.ico')),
    `小红书页面上 TubeMuse 没有发出任何请求（只有你打开的页面本身）${xhsPageReqs.length ? `：${xhsPageReqs.map((r) => r.path).join(', ')}` : ''}`,
  );
  await xhs.close();
  await panel.bringToFront();

  // ───────────────────────── X：片段录制 ─────────────────────────
  console.log('\n[X：首页信息流里录正在播放、开着声音的那个视频（静音自动播放的、没播过的、广告不算），帖子信息来自视频所在的那条帖子；暂停后仍锁定，滚出屏幕放开]');
  const xReqStart = requests.length;
  const [xPage] = await Promise.all([context.waitForEvent('page'), panel.evaluate((url) => /** @type {any} */ (globalThis).chrome.tabs.create({ url, active: true }), `${MOCK}/xpage/home`)]);
  xPage.on('pageerror', (e) => consoleErrors.push(`x pageerror: ${e.message}`));
  await xPage.waitForLoadState('domcontentloaded');
  await panel.bringToFront();
  await panel.getByRole('tab', { name: '片段', exact: true }).click();
  // 把侧边栏拿到前台时，当前标签页变成了侧边栏自己：切回 X 那个标签页（就像你点回它）
  await panel.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const [t] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('/xpage/'));
    await c.tabs.update(t.id, { active: true });
  });
  const xAppHtml = () => xPage.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('app')).outerHTML);
  const xTitle = async () => (await panel.getByTestId('clip-title').textContent()) ?? '';
  /** 在首页信息流里对广告的视频（ad）和那条帖子的视频（v）做点什么（模拟你播放、开关声音，或 X 自己滚动时的行为） */
  const onXFeed = (/** @type {string} */ code) => xPage.evaluate(`(() => { const ad = document.querySelector('#feed-ad video'); const v = document.querySelector('#feed-post video'); ${code} })()`);
  await xPage.waitForFunction(() => [...document.querySelectorAll('video')].every((v) => v.readyState >= 2), null, { timeout: 30000 });
  await onXFeed('ad.muted = true; return ad.play();');
  await clipStatus.filter({ hasText: '没有正在播放、开着声音的视频' }).waitFor({ timeout: 10000 });
  const feedIdle = /** @type {{ adAutoplay: boolean, idle: boolean }} */ (await onXFeed('return { adAutoplay: !ad.paused && ad.muted, idle: v.paused && !v.muted };'));
  check(
    feedIdle.adAutoplay && feedIdle.idle && (await xTitle()) === '—' && (await panel.getByTestId('clip-start').count()) === 0,
    '首页信息流：静音自动播放的视频、没播过的视频（没静音但暂停着）都不算，说明要把想录的那个的声音打开',
  );
  await onXFeed('ad.currentTime = 0; ad.muted = false; return ad.play();');
  await clipStatus.filter({ hasText: '认不出这个视频属于哪条帖子' }).waitFor({ timeout: 5000 });
  check((await panel.getByTestId('clip-start').count()) === 0, '广告带着声音播放：它没有帖子链接，认不出属于哪条帖子，不让录');
  await onXFeed('ad.pause(); ad.muted = true;');

  await onXFeed('return v.play();');
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  await panel.getByTestId('clip-position').filter({ hasText: / 0:(11|12)$/ }).waitFor({ timeout: 5000 });
  check(
    (await xTitle()) === X_FEED_POST.title,
    `锁定正在播放、开着声音的那个视频；"帖子"来自它所在的那条帖子（作者 - 正文：表情保留，t.co 外链去掉，不拿被引用帖子的文字）：${await xTitle()}`,
  );
  check(((await panel.getByTestId('clip-no-burn').textContent()) ?? '').includes('首页信息流'), '界面写明信息流里录的是哪个视频');
  await onXFeed('v.pause();');
  await xPage.waitForTimeout(600);
  check(((await clipStatus.textContent()) ?? '').includes('可以开始录制') && (await xTitle()) === X_FEED_POST.title, '把它暂停：仍然锁定着（可以暂停下来截图）');
  await xPage.evaluate(() => window.scrollTo(0, 2000));
  await clipStatus.filter({ hasText: '没有正在播放、开着声音的视频' }).waitFor({ timeout: 5000 });
  await xPage.evaluate(() => window.scrollTo(0, 0));
  await xPage.waitForTimeout(600);
  check(((await clipStatus.textContent()) ?? '').includes('没有正在播放、开着声音的视频'), '暂停着滚出屏幕：放开；滚回来也不会自己又锁上，要再播放');

  await onXFeed('v.currentTime = 0; return v.play();');
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  await playPauseWorks(xPage, `document.querySelector('#feed-post video')`, 'X 首页信息流');
  const feedHtmlBefore = await xAppHtml();
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await xPage.waitForTimeout(2000);
  // X 自己的行为：滚出屏幕时暂停这个视频。这时别的视频带着声音播起来，正在录的这一段也不换目标
  await onXFeed('v.pause(); window.scrollTo(0, 2000); ad.currentTime = 0; ad.muted = false; return ad.play();');
  await clipStatus.filter({ hasText: '视频已暂停' }).waitFor({ timeout: 5000 });
  const feedAtScroll = await recordedSec();
  await xPage.waitForTimeout(1200);
  check(
    (await recordedSec()) === feedAtScroll && (await panel.getByTestId('clip-live').count()) === 1 && (await xTitle()) === X_FEED_POST.title,
    `录制中滚开：这一段不结束、不跳到别的视频，暂停录制（停在 ${feedAtScroll} 秒）`,
  );
  await onXFeed('ad.pause(); ad.muted = true; window.scrollTo(0, 0); return v.play();');
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 5000 });
  await xPage.waitForTimeout(1500);
  check((await xAppHtml()) === feedHtmlBefore && (await xPage.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '信息流里录制没有往 X 页面里加任何元素，没有点到 X 自己的任何东西');
  const [feedDl] = await Promise.all([xPage.waitForEvent('download', { timeout: 10000 }), xPage.evaluate(() => history.pushState(null, '', '/xpage/explore'))]);
  const feedName = feedDl.suggestedFilename();
  check(feedName.startsWith('Feed 作者 - Fable made this entire movie 🎬 in pure code.') && /_00m\d\ds-00m\d\ds\.(mp4|webm)$/.test(feedName), `离开首页时这一段自动结束并保存，文件名用帖子的作者、正文与起止时间：${feedName}`);
  const feedClip = await analyzeClip(xPage, /** @type {string} */ (await feedDl.path()));
  check(container(feedClip.head) === feedName.split('.').pop() && feedClip.duration > 2.5 && feedClip.rms > 0.02, `信息流里录到了画面轨和声音（${feedClip.duration.toFixed(1)} 秒，响度 ${feedClip.rms.toFixed(3)}）`);
  await panel.getByTestId('clip-log').filter({ hasText: feedName }).waitFor({ timeout: 5000 });
  const feedLog = (await clipLog())[0];
  check(
    feedLog?.site === 'x' && feedLog.videoId === X_FEED_POST.id && feedLog.title === X_FEED_POST.title && feedLog.url === `${MOCK}/xpage/${X_FEED_POST.user}/status/${X_FEED_POST.id}` && feedLog.fileName === feedName,
    '"最近录过的片段"记下的是这条帖子自己的链接（不是 /home），点标题能回到帖子',
  );
  await clipStatus.filter({ hasText: '也不是首页信息流' }).waitFor({ timeout: 5000 });
  check(true, '别的 X 页面（个人主页、搜索等）：说明只有帖子页和首页信息流能录');
  await panel.getByRole('button', { name: '释放内存' }).click();
  await xPage.evaluate(() => history.pushState(null, '', '/xpage/home'));

  // 换成有画面的视频（静音、暂停着交回来）：带声音放一下再暂停，暂停着截
  await useFramedVideo(xPage, '#feed-post video');
  await onXFeed('v.muted = false; return v.play().then(() => new Promise((r) => setTimeout(r, 400))).then(() => v.pause());');
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 5000 });
  const feedSeqBefore = await captureSeq();
  const feedShot = await capture();
  const feedShotName = feedShot.suggestedFilename();
  const feedPng = await readPng(/** @type {string} */ (await feedShot.path()), xPage);
  check(
    feedShotName.startsWith('Feed 作者 - Fable made this entire movie 🎬 in pure code.') && feedShotName.endsWith(`_original_${String(feedSeqBefore + 1).padStart(5, '0')}.png`) && feedPng.width === 720 && feedPng.height === 1280 && feedPng.left[0] > 150 && feedPng.right[2] > 150,
    `信息流里暂停着 Capture：文件名用帖子的作者和正文，按视频的真实尺寸存：${feedShotName}（${feedPng.width}×${feedPng.height}）`,
  );
  // X 自己的行为：滚远了，这条帖子被从页面上撤掉
  await xPage.evaluate(() => document.getElementById('feed-post')?.remove());
  await clipStatus.filter({ hasText: '没有正在播放、开着声音的视频' }).waitFor({ timeout: 5000 });
  check(true, '这条帖子被 X 从页面上撤掉后放开，不留着已经不在的视频');

  console.log('\n[X：站内跳进帖子后录主帖的视频（静音自动播放），不录更大的回复视频；滚开时暂停，滚回来接着录]');
  await xPage.evaluate(() => /** @type {any} */ (window).__openPost());
  await xPage.waitForFunction(() => (document.querySelector('#main video') instanceof HTMLVideoElement ? /** @type {HTMLVideoElement} */ (document.querySelector('#main video')).readyState : 0) >= 2, null, { timeout: 30000 });
  /** 在 X 页面里对主帖和回复的视频做点什么（模拟你播放，或 X 自己滚动时的行为） */
  const onXVideos = (/** @type {string} */ code) => xPage.evaluate(`(() => { const main = document.querySelector('#main video'); const reply = document.querySelector('#reply video'); ${code} })()`);
  await onXVideos('main.currentTime = 0; return main.play();');
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  check(
    ((await panel.getByTestId('clip-title').textContent()) ?? '') === X_POST.title && (await panel.getByTestId('clip-burn').count()) === 0 && (await panel.getByTestId('clip-capture').count()) === 1,
    '站内跳进帖子后不用刷新就能录：标题来自页面标题（作者 - 正文，去掉 t.co 短链），不提供字幕烧录，有 Capture',
  );
  check(((await panel.getByTestId('clip-no-burn').textContent()) ?? '').includes('片头广告认不出来'), '界面写明 X 的片头广告认不出来，不静默录进去');
  const xPosition = async () => (await panel.getByTestId('clip-position').textContent()) ?? '';
  // 站内跳转后状态马上是"可以开始录制"，时长要等视频元数据到了、下一轮推送才进侧边栏：等它出现，选错视频时这里是 0:30，会超时
  const xShowsMainVideo = () => panel.getByTestId('clip-position').filter({ hasText: / 0:(19|20)$/ }).waitFor({ timeout: 5000 });
  await xShowsMainVideo();
  check(true, `选中主帖的视频（20 秒），不是回复里更大的那个（30 秒）：${await xPosition()}`);
  await playPauseWorks(xPage, `document.querySelector('#main video')`, 'X 帖子页');
  const xAppBefore = await xAppHtml();
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  const xBadge = await sw2.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const [t] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('/xpage/'));
    return c.action.getBadgeText({ tabId: t.id });
  });
  check(xBadge === 'REC', `X 上录制中，工具栏图标也显示 REC（实际："${xBadge}"）`);
  await xPage.waitForTimeout(2000);
  // X 自己的行为：滚开时暂停主帖的视频，屏幕上的回复视频开始播
  await onXVideos('main.pause(); reply.scrollIntoView(); return reply.play();');
  await clipStatus.filter({ hasText: '视频已暂停' }).waitFor({ timeout: 5000 });
  const xAtScroll = await recordedSec();
  await xPage.waitForTimeout(1200);
  check((await recordedSec()) === xAtScroll && (await panel.getByTestId('clip-live').count()) === 1 && / 0:(19|20)$/.test(await xPosition()), `滚到回复区：这一段不结束、不跳到回复的视频，暂停录制（停在 ${xAtScroll} 秒）`);
  await onXVideos('reply.pause(); main.scrollIntoView(); return main.play();');
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 5000 });
  await xPage.waitForTimeout(1500);
  const [xDl] = await Promise.all([xPage.waitForEvent('download', { timeout: 15000 }), panel.getByTestId('clip-stop').click()]);
  const xName = xDl.suggestedFilename();
  check(/^Ayo O - I reverse engineered tiktok_00m\d\ds-00m\d\ds\.(mp4|webm)$/.test(xName), `停止后保存，文件名用作者、正文与起止时间：${xName}`);
  const xClip = await analyzeClip(xPage, /** @type {string} */ (await xDl.path()));
  check(container(xClip.head) === xName.split('.').pop() && xClip.duration > 2.5 && xClip.rms > 0.02, `视频静音播放也录到了声音（${xClip.duration.toFixed(1)} 秒，响度 ${xClip.rms.toFixed(3)}）`);
  await panel.getByTestId('clip-log').waitFor({ timeout: 5000 });
  const xStatusUrl = `${MOCK}/xpage/${X_POST.user}/status/${X_POST.id}`;
  const xLog = (await clipLog())[0];
  check(xLog?.site === 'x' && xLog.videoId === X_POST.id && xLog.title === X_POST.title && xLog.url === xStatusUrl && xLog.fileName === xName, '"最近录过的片段"记下这是 X 的帖子，链接去掉了分享参数');
  check(((await panel.getByTestId('clip-log').textContent()) ?? '').includes('X · '), '侧边栏的片段清单标出 X');
  check((await xAppHtml()) === xAppBefore && (await xPage.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '录制没有往 X 页面里加任何元素，没有点到 X 自己的任何东西');

  console.log('\n[X：Capture → 按视频的真实尺寸存无损 PNG，由侧边栏交给浏览器；不动页面]');
  await useFramedVideo(xPage, '#main video');
  /** @type {import('playwright').Download[]} */
  const xPageDownloads = [];
  const onXPageDownload = (/** @type {import('playwright').Download} */ d) => xPageDownloads.push(d);
  xPage.on('download', onXPageDownload);
  const xShotHtmlBefore = await xAppHtml();
  const xSeqBefore = await captureSeq();
  const xShot = await capture();
  const xShotName = xShot.suggestedFilename();
  check(xShotName.startsWith('Ayo O - I reverse engineered tiktok_00-00-0') && xShotName.endsWith(`_original_${String(xSeqBefore + 1).padStart(5, '0')}.png`), `文件名：作者 - 正文_时间戳_original_序号.png，序号接着 YouTube 的往下排：${xShotName}`);
  const xPng = await readPng(/** @type {string} */ (await xShot.path()), xPage);
  check(xPng.signature === '89504e470d0a1a0a' && xPng.depth === 8 && xPng.width === 720 && xPng.height === 1280, `按视频的真实尺寸存，不是页面上显示的 286×508：${xPng.width}×${xPng.height}`);
  check(xPng.left[0] > 150 && xPng.left[2] < 90 && xPng.right[2] > 150 && xPng.right[0] < 90, `存下的是主帖视频的这一帧，左红右蓝，不是黑帧（左 ${xPng.left.join(',')}，右 ${xPng.right.join(',')}）`);
  check(((await panel.getByTestId('clip-capture-saved').textContent()) ?? '').includes('720×1280'), '侧边栏写明文件名和实际尺寸');
  const xNoMenuNote = (await panel.getByTestId('clip-capture-quality').allTextContents()).join('|');
  check(xNoMenuNote.includes('未能切到最高档') && xNoMenuNote.includes('720×1280') && xNoMenuNote.includes('没能从 X 播放器的设置里读到清晰度列表'), `这个页面上找不到播放器的齿轮：照现在的画面截，写明未能切到最高档和实际尺寸（${xNoMenuNote}）`);
  await panel.getByTestId('clip-capture-saved').filter({ hasText: '也已放进剪贴板' }).waitFor({ timeout: 10000 });
  const xPasted = await pasteImage();
  check(
    xPasted.signature === '89504e470d0a1a0a' && xPasted.width === 720 && xPasted.height === 1280 && !!xPasted.left && !!xPasted.right && xPasted.left[0] > 150 && xPasted.right[2] > 150,
    `别的站也一样：X 上截的这一帧同时进了剪贴板（${xPasted.width}×${xPasted.height}）`,
  );
  check(xPageDownloads.length === 0, '下载算在侧边栏上，不算在 X 页面上（从页面连续下载，第二次起 Chrome 会拦）');
  xPage.off('download', onXPageDownload);
  check((await xAppHtml()) === xShotHtmlBefore && (await xPage.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '截图没有往 X 页面里加任何元素，没有点到 X 自己的任何东西');

  console.log('\n[X：全屏视图录弹层里的视频，不录底下被盖住的；离开帖子时这一段自动结束并保存]');
  await xPage.goto(`${xStatusUrl}/video/1`);
  const dialogVideo = '[role="dialog"] video';
  await xPage.waitForFunction((s) => (/** @type {HTMLVideoElement | null} */ (document.querySelector(s))?.readyState ?? 0) >= 2, dialogVideo, { timeout: 30000 });
  await xPage.evaluate((s) => /** @type {HTMLVideoElement} */ (document.querySelector(s)).play(), dialogVideo);
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  await xShowsMainVideo();
  check(true, `选中弹层里的视频（20 秒），不是底下被盖住的（7 秒）：${await xPosition()}`);
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await xPage.waitForTimeout(1500);
  const [leaveDl] = await Promise.all([xPage.waitForEvent('download', { timeout: 10000 }), xPage.evaluate(() => history.pushState(null, '', '/xpage/home'))]);
  check(/^Ayo O - I reverse engineered tiktok_.*\.(mp4|webm)$/.test(leaveDl.suggestedFilename()), `离开帖子时自动结束这一段并保存：${leaveDl.suggestedFilename()}`);
  await panel.getByTestId('clip-ready').filter({ hasText: '离开了这条帖子' }).waitFor({ timeout: 5000 });
  check(true, '侧边栏说明这一段为什么结束');
  await panel.getByTestId('clip-log').filter({ hasText: leaveDl.suggestedFilename() }).waitFor({ timeout: 5000 });
  check((await clipLog())[0]?.url === xStatusUrl, '全屏视图录的片段：记录里的链接回到帖子本身（去掉 /video/1）');

  console.log('\n[X：动图是跨站视频，录不了时说人话；文字帖子说明没有视频]');
  // 现场录一小段有画面的视频当动图（WAV 没有画面，读不出"画面不可读"这种情况）
  const xGifBody = Buffer.from(
    await xPage.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = c.height = 64;
      const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
      const rec = new MediaRecorder(c.captureStream(10), { mimeType: 'video/webm;codecs=vp8' });
      /** @type {Blob[]} */
      const chunks = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      rec.start();
      for (let i = 0; i < 12; i++) {
        g.fillStyle = i % 2 ? '#0a0' : '#080';
        g.fillRect(0, 0, 64, 64);
        await new Promise((r) => setTimeout(r, 50));
      }
      rec.stop();
      await new Promise((r) => (rec.onstop = r));
      const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
      return btoa(String.fromCharCode(...bytes));
    }),
    'base64',
  );
  t.setXGifBody(xGifBody);
  await xPage.goto(`${MOCK}/xpage/${X_GIF_POST.user}/status/${X_GIF_POST.id}`);
  await xPage.waitForFunction(() => (document.querySelector('video')?.videoWidth ?? 0) > 0, null, { timeout: 15000 });
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  await panel.getByTestId('clip-start').click();
  await panel.getByRole('alert').filter({ hasText: '视频来自别的网站' }).waitFor({ timeout: 5000 });
  check(((await panel.getByRole('alert').textContent()) ?? '').includes('X 的动图（GIF）') && (await panel.getByTestId('clip-live').count()) === 0, '动图：不开始录制，说明是动图的限制，普通视频不受影响');
  const xSeqAtGif = await captureSeq();
  await panel.getByTestId('clip-capture').click();
  await panel.getByRole('alert').filter({ hasText: '没有放行（X 的动图（GIF）是这样' }).waitFor({ timeout: 5000 });
  check((await captureSeq()) === xSeqAtGif && (await panel.getByTestId('clip-capture-saved').count()) === 0, '动图：Capture 也截不了，说明原因，不占序号');
  await xPage.goto(`${MOCK}/xpage/${X_TEXT_POST.user}/status/${X_TEXT_POST.id}`);
  await clipStatus.filter({ hasText: '这条帖子里没有视频' }).waitFor({ timeout: 10000 });
  check(true, '文字帖子：说明没有视频可录');

  // 用户 2026-12-31 要求（DECISIONS §161）
  console.log('\n[X 直播/回放页（/i/broadcasts/<ID>）：回放能录、能截、能控制播放；离开时自动结束；标题认不出时读这一场自己的，不读聊天]');
  const replayUrl = `${MOCK}/xpage/i/broadcasts/${X_BROADCAST.id}`;
  const broadcastVideo = `document.querySelector('#broadcast video')`;
  const openReplay = async () => {
    await xPage.goto(`${replayUrl}?s=20`);
    await xPage.waitForFunction(`${broadcastVideo}.readyState >= 2`, null, { timeout: 30000 });
    await xPage.evaluate(`${broadcastVideo}.play()`);
    await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  };
  await openReplay();
  await xShowsMainVideo();
  check(
    (await xTitle()) === X_BROADCAST.title && ((await panel.getByTestId('clip-tab').locator('dt').first().textContent()) ?? '') === '直播' && ((await panel.getByTestId('clip-no-burn').textContent()) ?? '').includes('聊天不会录进去'),
    `回放页认得出来，标题来自页面标题（作者 - 标题）：${await xTitle()}`,
  );
  await playPauseWorks(xPage, broadcastVideo, 'X 直播/回放页');
  await xPage.evaluate(`(() => { const v = ${broadcastVideo}; v.pause(); v.currentTime = 2; })()`);
  await panel.getByTestId('clip-jump-step').selectOption('5');
  await panel.getByTestId('clip-jump-forward').click();
  await xPage.waitForFunction(`Math.abs(${broadcastVideo}.currentTime - 7) < 0.3`, null, { timeout: 5000 });
  await panel.waitForFunction(() => /** @type {HTMLButtonElement | null} */ (document.querySelector('[data-testid=clip-jump-back]'))?.disabled === false, null, { timeout: 5000 });
  await panel.getByTestId('clip-jump-back').click();
  await xPage.waitForFunction(`Math.abs(${broadcastVideo}.currentTime - 2) < 0.3`, null, { timeout: 5000 });
  check(true, '快进、后退 5 秒在回放页上能用');
  await xPage.evaluate(`(() => { const v = ${broadcastVideo}; v.currentTime = 1; return v.play(); })()`);
  const replayHtmlBefore = await xAppHtml();
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await xPage.waitForTimeout(2500);
  check((await xAppHtml()) === replayHtmlBefore && (await xPage.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '录制没有往直播页里加任何元素，没有点到 X 自己的任何东西');
  // 站内离开：网址先变，视频还留在页面上一小会儿（真实页面上约 1 秒）
  const [replayDl] = await Promise.all([xPage.waitForEvent('download', { timeout: 10000 }), xPage.evaluate(() => history.pushState(null, '', '/xpage/explore'))]);
  const replayName = replayDl.suggestedFilename();
  check(/^Nimdzi - Live session Vibe Coding for Localization_00m0\ds-00m0\ds\.(mp4|webm)$/.test(replayName), `离开这场直播时自动结束并保存，文件名是作者 - 标题：${replayName}`);
  const replayClip = await analyzeClip(xPage, /** @type {string} */ (await replayDl.path()));
  check(container(replayClip.head) === replayName.split('.').pop() && replayClip.duration > 1.5 && replayClip.rms > 0.02, `录到了画面轨和声音（${replayClip.duration.toFixed(1)} 秒，响度 ${replayClip.rms.toFixed(3)}）`);
  await panel.getByTestId('clip-log').filter({ hasText: replayName }).waitFor({ timeout: 5000 });
  const replayLog = (await clipLog())[0];
  check(replayLog?.site === 'x' && replayLog.videoId === X_BROADCAST.id && replayLog.title === X_BROADCAST.title && replayLog.url === replayUrl, '"最近录过的片段"记下这一场，链接去掉了查询参数，点标题能回去');

  await openReplay();
  await xPage.evaluate(() => {
    document.title = 'Nimdzi さんのライブ放送 / X';
    const h = document.querySelector('#broadcast-title h2');
    if (h) h.textContent = '页面上的标题行';
  });
  await panel.getByTestId('clip-title').filter({ hasText: '页面上的标题行' }).waitFor({ timeout: 5000 });
  check((await xTitle()) === 'Nimdzi - 页面上的标题行', '页面标题认不出来：读播放器下面这一场自己的标题和作者');
  await xPage.evaluate(() => document.getElementById('broadcast-title')?.remove());
  await panel.getByTestId('clip-title').filter({ hasText: X_BROADCAST.id }).waitFor({ timeout: 5000 });
  check((await panel.getByTestId('clip-start').count()) === 1, '标题行也没有：用直播 ID 起名，照样能录；不拿聊天那一栏的标题和人名顶替');

  await openReplay();
  await useFramedVideo(xPage, '#broadcast video');
  const replayShot = await capture();
  const replayPng = await readPng(/** @type {string} */ (await replayShot.path()), xPage);
  check(
    replayShot.suggestedFilename().startsWith('Nimdzi - Live session Vibe Coding for Localization_00-00-0') && replayPng.width === 720 && replayPng.height === 1280 && replayPng.left[0] > 150 && replayPng.right[2] > 150,
    `回放页上 Capture：${replayShot.suggestedFilename()}（${replayPng.width}×${replayPng.height}）`,
  );

  // 用户 2026-12-31 要求（DECISIONS §162）
  console.log('\n[X：Capture 先把播放器的 Quality 切到最高档再截，截完恢复档位和播放状态；只点齿轮、Quality 和那一档]');
  /** 三档：180p、360p、720p @type {[number, number][]} */
  const xLevels = [[320, 180], [640, 360], [1280, 720]];
  /** @typedef {{ quality: string, width: number, height: number, paused: boolean, time: number, src: string, menus: number, clicks: string[] }} XPlayerState */
  const xState = () => /** @type {Promise<XPlayerState>} */ (xPage.evaluate(() => /** @type {any} */ (window).__xState()));
  const qualityNote = async () => (await panel.getByTestId('clip-capture-quality').allTextContents()).join('|');
  /** 截一张，等侧边栏写明存好了；档位恢复是在截到之前做完的，再等一会儿让菜单收起 */
  const xCapture = async () => {
    const before = await xState();
    const d = await capture();
    await panel.getByTestId('clip-capture-saved').filter({ hasText: d.suggestedFilename() }).waitFor({ timeout: 10000 });
    const png = await readPng(/** @type {string} */ (await d.path()), xPage);
    await xPage.waitForTimeout(400);
    return { before, png, after: await xState(), note: await qualityNote(), name: d.suggestedFilename() };
  };
  const redBlue = (/** @type {Awaited<ReturnType<typeof readPng>>} */ png) => png.left[0] > 150 && png.left[2] < 90 && png.right[2] > 150 && png.right[0] < 90;
  const switchClicks = (/** @type {string} */ shown, /** @type {string} */ back) => ['Settings', `Quality${shown}`, '720p', 'Settings', 'Quality720p', back].join(' > ');

  await openReplay();
  await xPage.evaluate(mountXPlayer, { selector: '#broadcast video', levels: xLevels, auto: 1 });
  await xPage.evaluate(`(() => { const v = ${broadcastVideo}; v.currentTime = 1; return new Promise((r) => v.addEventListener('seeked', r, { once: true })); })()`);
  const xq1 = await xCapture();
  check(
    xq1.before.width === 640 && xq1.before.height === 360 && xq1.png.width === 1280 && xq1.png.height === 720 && redBlue(xq1.png),
    `回放页，暂停着，Auto 正放 360p：截下来的是最高档（播放器里 ${xq1.before.width}×${xq1.before.height}，PNG ${xq1.png.width}×${xq1.png.height}）`,
  );
  check(
    xq1.after.quality === 'Auto' && xq1.after.paused && xq1.after.time === xq1.before.time && xq1.after.src === xq1.before.src && xq1.after.menus === 0 && xq1.note === '',
    `截完 Quality 恢复成 Auto，仍然暂停在原来那一刻，菜单关上了，没有多余的提示（${JSON.stringify(xq1.after)}）`,
  );
  check(xq1.name.includes('_00-00-01-000_'), `暂停着时截的就是停着的那一帧：${xq1.name}`);
  check(xq1.after.clicks.join(' > ') === switchClicks('Auto (360p)', 'Auto'), `只点了齿轮、Quality 和档位：${xq1.after.clicks.join(' > ')}`);

  await xPage.evaluate(() => /** @type {any} */ (window).__xChoose('720p'));
  await xPage.waitForTimeout(800);
  await xPage.evaluate(`(() => { const v = ${broadcastVideo}; v.currentTime = 1.5; return new Promise((r) => v.addEventListener('seeked', r, { once: true })); })()`);
  const xq2 = await xCapture();
  check(
    xq2.png.width === 1280 && xq2.after.quality === '720p' && xq2.after.clicks.length === 0 && xq2.note === '',
    `你自己选了最高档：直接截，不打开任何菜单，也不动你的选择（${xq2.png.width}×${xq2.png.height}，点击 ${xq2.after.clicks.length} 次）`,
  );

  await openReplay();
  await xPage.evaluate(mountXPlayer, { selector: '#broadcast video', levels: xLevels, auto: 2 });
  const xq3 = await xCapture();
  check(
    xq3.png.width === 1280 && xq3.after.quality === 'Auto' && xq3.after.clicks.join(' > ') === 'Settings > QualityAuto (720p) > Settings' && xq3.note === '',
    `第一次截这个视频、它已经在最高档：看一眼列表就关上，不切档（${xq3.after.clicks.join(' > ')}）`,
  );

  await openReplay();
  await xPage.evaluate(mountXPlayer, { selector: '#broadcast video', levels: xLevels, auto: 1, stuck: true });
  const xq4 = await xCapture();
  check(
    xq4.png.width === 640 && xq4.png.height === 360 && xq4.note.includes('未能切到最高档') && xq4.note.includes('640×360') && xq4.note.includes('720p') && xq4.after.quality === 'Auto',
    `选了最高档画面却没升上去：到时间就按实际的画面截，不放大，写明未能切到最高档和实际尺寸，档位照样恢复（${xq4.note}）`,
  );

  await openReplay();
  await xPage.evaluate(mountXPlayer, { selector: '#broadcast video', levels: xLevels, auto: 1, noQuality: true });
  const xq5 = await xCapture();
  check(
    xq5.png.width === 640 && xq5.note.includes('未能切到最高档') && xq5.after.menus === 0 && xq5.after.clicks.every((c) => c === 'Settings'),
    `菜单里没有 Quality：关上菜单照实截，不点别的项（${xq5.after.clicks.join(' > ')}）`,
  );

  // 帖子页、全屏视图、首页：在放的时候齿轮不在页面上
  await xPage.goto(`${MOCK}/xpage/home`);
  await xPage.evaluate(() => /** @type {any} */ (window).__openPost());
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  await xPage.evaluate(mountXPlayer, { selector: '#main video', levels: xLevels, auto: 1, hoverOnly: true });
  await xPage.evaluate(() => /** @type {any} */ (window).__xChoose('180p'));
  await xPage.waitForTimeout(800);
  await onXVideos('main.currentTime = 0.5; return main.play();');
  await xPage.waitForFunction(() => /** @type {HTMLVideoElement} */ (document.querySelector('#main video')).videoWidth === 320 && !document.querySelector('#main [role="slider"]'), null, { timeout: 5000 });
  const xq6 = await xCapture();
  check(
    xq6.before.width === 320 && !xq6.before.paused && xq6.png.width === 1280 && xq6.png.height === 720 && redBlue(xq6.png),
    `帖子页，正在放，你选的是 180p，齿轮不在页面上：照样切到最高档再截（${xq6.before.width}×${xq6.before.height} → ${xq6.png.width}×${xq6.png.height}）`,
  );
  check(!xq6.after.paused && xq6.after.quality === '180p', `截完恢复成你选的 180p，继续播放（${JSON.stringify(xq6.after)}）`);
  check(xq6.after.clicks.join(' > ') === switchClicks('180p', '180p'), `没有点到转帖、分享、更多：${xq6.after.clicks.join(' > ')}`);
  const xLate = (await panel.getByTestId('clip-capture-late').allTextContents()).join('');
  check(xLate.includes('切清晰度要等一会儿') && /晚了 \d+\.\d 秒/.test(xLate), `正在放的画面晚了多少照实写：${xLate}`);

  await xPage.goto(`${xStatusUrl}/video/1`);
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  await xPage.evaluate(mountXPlayer, { selector: '[role="dialog"] video', levels: xLevels, auto: 0, hoverOnly: true });
  await xPage.evaluate((sel) => /** @type {HTMLVideoElement} */ (document.querySelector(sel)).play(), dialogVideo);
  await xPage.waitForFunction(() => !document.querySelector('[role="dialog"] [role="slider"]'), null, { timeout: 5000 });
  const xq7 = await xCapture();
  check(
    xq7.png.width === 1280 && !xq7.after.paused && xq7.after.quality === 'Auto' && xq7.after.clicks.join(' > ') === switchClicks('Auto (180p)', 'Auto'),
    `全屏视图（转帖、分享和播放器在同一个弹层里）：同样切到最高档，只点播放器自己的（${xq7.after.clicks.join(' > ')}）`,
  );

  await xPage.goto(`${MOCK}/xpage/home`);
  await xPage.waitForFunction(() => !!document.querySelector('#feed-post video'), null, { timeout: 10000 });
  await xPage.evaluate(mountXPlayer, { selector: '#feed-post video', levels: xLevels, auto: 1, hoverOnly: true });
  await onXFeed('ad.pause(); v.muted = false; return v.play();');
  await panel.getByTestId('clip-title').filter({ hasText: 'Feed 作者' }).waitFor({ timeout: 10000 });
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  const xq8 = await xCapture();
  check(
    xq8.png.width === 1280 && !xq8.after.paused && xq8.after.quality === 'Auto' && xq8.after.clicks.join(' > ') === switchClicks('Auto (360p)', 'Auto') && xq8.name.startsWith('Feed 作者 - '),
    `首页信息流：锁定的那个视频切到最高档再截，文件名还是那条帖子的（${xq8.png.width}×${xq8.png.height}，${xq8.name}）`,
  );

  await openReplay();
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await xPage.waitForTimeout(1500);
  const [swapDl] = await Promise.all([xPage.waitForEvent('download', { timeout: 10000 }), xPage.evaluate(`(() => { const v = ${broadcastVideo}; v.src = '/xpage/media/30.wav'; return v.play(); })()`)]);
  await panel.getByTestId('clip-ready').filter({ hasText: '播放器换掉了正在录的视频' }).waitFor({ timeout: 5000 });
  check(swapDl.suggestedFilename().startsWith('Nimdzi - Live session'), '同一个播放器中途换了片源：录到换之前为止并保存，照实说明，不把后面的接着录进去');

  console.log('\n[X 正在直播（仿的直播流，时长 Infinity）：时长未知也能录、能按时间段截；直播结束换成回放时到此为止]');
  await xPage.goto(`${MOCK}/xpage/i/broadcasts/${X_LIVE.id}`);
  const wentLive = /** @type {{ duration: string, blob: boolean }} */ (await xPage.evaluate(() => /** @type {any} */ (window).__goLive()));
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  check(
    wentLive.duration === 'Infinity' && wentLive.blob && (await xTitle()) === X_LIVE.title && !(await xPosition()).includes('/'),
    `正在直播：视频的时长是 ${wentLive.duration}，标题认得出中文界面的写法（${await xTitle()}），位置只写放到哪（${await xPosition()}）`,
  );
  await panel.getByTestId('clip-mode-range').click();
  await panel.getByTestId('clip-start-at').fill('0:00.5');
  await panel.getByTestId('clip-end-at').fill('0:02');
  const [liveRangeDl] = await Promise.all([xPage.waitForEvent('download', { timeout: 20000 }), panel.getByTestId('clip-start').click()]);
  await panel.getByTestId('clip-ready').filter({ hasText: '已录到终点' }).waitFor({ timeout: 5000 });
  check(/^直播作者 - 正在直播的一场_00m00s-00m02s\.(mp4|webm)$/.test(liveRangeDl.suggestedFilename()), `按时间段截取不因为时长未知卡住：${liveRangeDl.suggestedFilename()}`);
  await panel.getByRole('button', { name: '释放内存' }).click();
  await panel.getByRole('radio', { name: '自由录制' }).click();
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await xPage.waitForTimeout(2500);
  const [liveDl] = await Promise.all([xPage.waitForEvent('download', { timeout: 10000 }), xPage.evaluate(() => /** @type {any} */ (window).__endLive())]);
  await panel.getByTestId('clip-ready').filter({ hasText: '例如直播结束、转成回放' }).waitFor({ timeout: 5000 });
  const liveClip = await analyzeClip(xPage, /** @type {string} */ (await liveDl.path()));
  check(liveClip.duration > 1.5 && liveClip.rms > 0.02, `直播结束、播放器换成回放：这一段到此为止并保存（${liveClip.duration.toFixed(1)} 秒，有声音），写明原因`);
  check((await clipLog())[0]?.url === `${MOCK}/xpage/i/broadcasts/${X_LIVE.id}`, '直播录的片段也记进清单');

  const xPageReqs = requests.slice(xReqStart).filter((r) => String(r.headers.referer ?? '').startsWith(`${MOCK}/xpage/`));
  check(
    xPageReqs.every((r) => r.method === 'GET' && (r.path.startsWith('/xpage/') || r.path === '/favicon.ico')),
    `X 页面上 TubeMuse 没有发出任何请求（只有你打开的页面本身）${xPageReqs.length ? `：${xPageReqs.map((r) => r.path).join(', ')}` : ''}`,
  );
  await xPage.close();
  await panel.bringToFront();

  // ───────────────────────── Instagram：片段录制 ─────────────────────────
  console.log('\n[Instagram：首页信息流里录正在播放、开着声音的那个视频（静音自动播放的、没播过的、广告不算）；帖子信息来自视频所在的那条帖子；放到结尾自动结束]');
  const igReqStart = requests.length;
  const [ig] = await Promise.all([context.waitForEvent('page'), panel.evaluate((url) => /** @type {any} */ (globalThis).chrome.tabs.create({ url, active: true }), `${MOCK}/igpage/`)]);
  ig.on('pageerror', (e) => consoleErrors.push(`ig pageerror: ${e.message}`));
  await ig.waitForLoadState('domcontentloaded');
  await panel.bringToFront();
  await panel.getByRole('tab', { name: '片段', exact: true }).click();
  // 把侧边栏拿到前台时，当前标签页变成了侧边栏自己：切回 Instagram 那个标签页（就像你点回它）
  await panel.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const [t] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('/igpage/'));
    await c.tabs.update(t.id, { active: true });
  });
  const igAppHtml = () => ig.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('app')).outerHTML);
  const igTitle = async () => (await panel.getByTestId('clip-title').textContent()) ?? '';
  /** 在 Instagram 首页上对广告的视频（ad）、带正文的帖子的视频（v）、没有正文的帖子的视频（plain）做点什么（模拟你开关声音、播放，或 Instagram 自己的行为） */
  const onIg = (/** @type {string} */ code) =>
    ig.evaluate(`(() => { const ad = document.querySelector('#ig-ad video'); const v = document.querySelector('#ig-post video'); const plain = document.querySelector('#ig-plain video'); ${code} })()`);
  await ig.waitForFunction(() => [...document.querySelectorAll('video')].every((v) => v.readyState >= 2), null, { timeout: 30000 });
  await onIg('ad.muted = true; return ad.play();');
  await clipStatus.filter({ hasText: '没有正在播放、开着声音的视频' }).waitFor({ timeout: 10000 });
  const igIdle = /** @type {{ adAutoplay: boolean, idle: boolean }} */ (await onIg('return { adAutoplay: !ad.paused && ad.muted, idle: v.paused && v.muted };'));
  check(
    igIdle.adAutoplay && igIdle.idle && (await igTitle()) === '—' && (await panel.getByTestId('clip-start').count()) === 0,
    'Instagram 首页：静音自动播放的视频、没播过的视频都不算，说明要把想录的那个的声音打开',
  );
  await onIg('ad.currentTime = 0; ad.muted = false; return ad.play();');
  await clipStatus.filter({ hasText: '这个视频录不了' }).waitFor({ timeout: 5000 });
  check((await panel.getByTestId('clip-start').count()) === 0, '广告帖子带着声音播放：它没有帖子链接，认不出属于哪条帖子，不让录');
  await onIg('ad.pause(); ad.muted = true;');

  // 打开这条帖子的声音（Instagram 上是 muted=false、音量 0.5），从 2 秒处播
  await onIg('v.currentTime = 2; v.muted = false; v.volume = 0.5; return v.play();');
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  await panel.getByTestId('clip-position').filter({ hasText: / 0:0(5|6)$/ }).waitFor({ timeout: 5000 });
  check(
    (await igTitle()) === IG_FEED_POST.title,
    `锁定打开了声音的那个视频；"帖子"来自它所在的那条帖子（用户名 - 露出来的正文：话题和表情保留，不含折叠的"更多"）：${await igTitle()}`,
  );
  check(
    ((await panel.getByTestId('clip-no-burn').textContent()) ?? '').includes('录到结尾就自动结束') && (await panel.getByTestId('clip-burn').count()) === 0 && (await panel.getByTestId('clip-capture').count()) === 1,
    '界面写明信息流里录的是哪个视频、放到结尾自动结束；不提供字幕烧录，有 Capture',
  );
  await playPauseWorks(ig, `document.querySelector('#ig-post video')`, 'Instagram 首页信息流');
  await onIg('v.currentTime = 2;');
  const igHtmlBefore = await igAppHtml();
  // 不点停止：视频放到结尾自己跳回开头时，这一段自动结束并保存，不把第二遍接着录进去
  const [igDl] = await Promise.all([ig.waitForEvent('download', { timeout: 20000 }), panel.getByTestId('clip-start').click()]);
  const igName = igDl.suggestedFilename();
  check(igName.startsWith(`${IG_FEED_POST.title}_00m0`) && /_00m0[2-3]s-00m0[5-6]s\.(mp4|webm)$/.test(igName), `视频放到结尾跳回开头时自动结束并保存，文件名用用户名、正文与起止时间：${igName}`);
  await panel.getByTestId('clip-ready').filter({ hasText: '视频播完了' }).waitFor({ timeout: 5000 });
  const igClip = await analyzeClip(ig, /** @type {string} */ (await igDl.path()));
  check(
    container(igClip.head) === igName.split('.').pop() && igClip.duration > 2 && igClip.duration < 5.5 && igClip.rms > 0.02,
    `只录了这一遍（${igClip.duration.toFixed(1)} 秒，视频从 2 秒放到 6 秒），有声音（响度 ${igClip.rms.toFixed(3)}）`,
  );
  await panel.getByTestId('clip-log').filter({ hasText: igName }).waitFor({ timeout: 5000 });
  const igLog = (await clipLog())[0];
  check(
    igLog?.site === 'ig' && igLog.videoId === IG_FEED_POST.code && igLog.title === IG_FEED_POST.title && igLog.url === `${MOCK}/igpage/p/${IG_FEED_POST.code}/` && igLog.fileName === igName,
    '"最近录过的片段"记下这是 Instagram 的帖子，链接是这条帖子自己的（不是首页）',
  );
  check(((await panel.getByTestId('clip-log').textContent()) ?? '').includes('Instagram · '), '侧边栏的片段清单标出 Instagram');
  check((await igAppHtml()) === igHtmlBefore && (await ig.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '录制没有往 Instagram 页面里加任何元素，没有点到 Instagram 自己的任何东西（包括"更多"）');
  await panel.getByRole('button', { name: '释放内存' }).click();

  // 换成有画面的视频（静音、暂停着交回来）：带声音放一下再暂停，暂停着截
  await useFramedVideo(ig, '#ig-post video');
  await onIg('v.muted = false; return v.play().then(() => new Promise((r) => setTimeout(r, 400))).then(() => v.pause());');
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 5000 });
  const igSeqBefore = await captureSeq();
  const igShot = await capture();
  const igShotName = igShot.suggestedFilename();
  const igPng = await readPng(/** @type {string} */ (await igShot.path()), ig);
  check(
    igShotName.startsWith(`${IG_FEED_POST.title}_00-00-0`) && igShotName.endsWith(`_original_${String(igSeqBefore + 1).padStart(5, '0')}.png`) && igPng.width === 720 && igPng.height === 1280 && igPng.left[0] > 150 && igPng.right[2] > 150,
    `暂停着 Capture：仍然锁定着，文件名用帖子的用户名和正文，按视频的真实尺寸存：${igShotName}（${igPng.width}×${igPng.height}）`,
  );
  await ig.evaluate(() => window.scrollTo(0, 2600));
  await clipStatus.filter({ hasText: '没有正在播放、开着声音的视频' }).waitFor({ timeout: 5000 });
  check(true, '暂停着滚出屏幕：放开');
  await ig.evaluate(() => window.scrollTo(0, 0));

  // 没有正文的帖子：下面露着别人的评论
  await onIg('v.muted = true; plain.muted = false; plain.volume = 0.5; return plain.play();');
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  await panel.getByTestId('clip-title').filter({ hasText: IG_PLAIN_POST.user }).waitFor({ timeout: 5000 });
  check((await igTitle()) === IG_PLAIN_POST.user, `没有正文的帖子：只显示用户名，不把别人的评论当成正文：${await igTitle()}`);
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await ig.waitForTimeout(1500);
  // 点开评论时 Instagram 把网址换成这条帖子的（站内跳转，不重新加载）：离开了首页，这一段自动结束并保存
  const [igLeaveDl] = await Promise.all([ig.waitForEvent('download', { timeout: 10000 }), ig.evaluate((path) => history.pushState(null, '', path), `/igpage/p/${IG_PLAIN_POST.code}/`)]);
  check(/^plain\.user_00m\d\ds-00m\d\ds\.(mp4|webm)$/.test(igLeaveDl.suggestedFilename()), `离开首页时这一段自动结束并保存：${igLeaveDl.suggestedFilename()}`);
  await clipStatus.filter({ hasText: '不是 Instagram 的首页信息流' }).waitFor({ timeout: 5000 });
  check((await clipLog())[0]?.url === `${MOCK}/igpage/p/${IG_PLAIN_POST.code}/`, '帖子页等别的 Instagram 页面：说明只有首页信息流能录；刚才那一段记下的是它自己的帖子链接');
  const igPageReqs = requests.slice(igReqStart).filter((r) => String(r.headers.referer ?? '').startsWith(`${MOCK}/igpage/`));
  check(
    igPageReqs.every((r) => r.method === 'GET' && (r.path.startsWith('/igpage/') || r.path === '/favicon.ico')),
    `Instagram 页面上 TubeMuse 没有发出任何请求（只有你打开的页面本身）${igPageReqs.length ? `：${igPageReqs.map((r) => r.path).join(', ')}` : ''}`,
  );
  await ig.close();
  await panel.bringToFront();

  // ───────────────────────── 抖音：片段录制 ─────────────────────────
  console.log('\n[抖音：精选页里点开一条视频后录"当前这一条"（不认旁边预先加载的下一条）；标题来自这条视频上的作者和描述，不用不更新的页面标题；划到下一条时自动结束]');
  const douyinReqStart = requests.length;
  const [douyin] = await Promise.all([context.waitForEvent('page'), panel.evaluate((url) => /** @type {any} */ (globalThis).chrome.tabs.create({ url, active: true }), `${MOCK}/douyin/jingxuan/travel`)]);
  douyin.on('pageerror', (e) => consoleErrors.push(`douyin pageerror: ${e.message}`));
  await douyin.waitForLoadState('domcontentloaded');
  await panel.bringToFront();
  await panel.getByRole('tab', { name: '片段', exact: true }).click();
  // 把侧边栏拿到前台时，当前标签页变成了侧边栏自己：切回抖音那个标签页（就像你点回它）
  await panel.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const [t] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('/douyin/'));
    await c.tabs.update(t.id, { active: true });
  });
  await clipStatus.filter({ hasText: '没有点开的抖音视频' }).waitFor({ timeout: 10000 });
  check(true, '精选页上还没点开视频：说明要点开一条再录');
  const douyinAppHtml = () => douyin.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('app')).outerHTML);
  const douyinTitle = async () => (await panel.getByTestId('clip-title').textContent()) ?? '';
  const douyinActive = '[data-e2e="feed-active-video"] video';
  await douyin.evaluate(() => /** @type {any} */ (window).__openVideo());
  await douyin.waitForFunction((s) => (/** @type {HTMLVideoElement | null} */ (document.querySelector(s))?.readyState ?? 0) >= 2, douyinActive, { timeout: 30000 });
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  // 时长要等视频元数据到了、下一轮推送才进侧边栏：选成预先加载的下一条时这里是 0:30，会超时
  await panel.getByTestId('clip-position').filter({ hasText: / 0:(19|20)$/ }).waitFor({ timeout: 5000 });
  check(
    (await douyinTitle()) === DOUYIN_VIDEO.title,
    `站内点开视频后不用刷新就能录：选中"当前这一条"（20 秒），标题是作者 - 描述（去掉 @ 和"展开"，不混进弹幕）：${await douyinTitle()}`,
  );
  check(
    ((await panel.getByTestId('clip-no-burn').textContent()) ?? '').includes('弹幕') && (await panel.getByTestId('clip-burn').count()) === 0 && (await panel.getByTestId('clip-capture').count()) === 1,
    '界面写明弹幕不会录进去、划到下一条时自动结束；不提供字幕烧录，有 Capture',
  );
  await playPauseWorks(douyin, `document.querySelector('[data-e2e="feed-active-video"] video')`, '抖音');
  const douyinHtmlBefore = await douyinAppHtml();
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await douyin.waitForTimeout(2500);
  const [douyinDl] = await Promise.all([douyin.waitForEvent('download', { timeout: 15000 }), panel.getByTestId('clip-stop').click()]);
  const douyinName = douyinDl.suggestedFilename();
  check(douyinName.startsWith(`${DOUYIN_VIDEO.title}_00m0`) && /_00m\d\ds-00m\d\ds\.(mp4|webm)$/.test(douyinName), `停止后保存，文件名用作者、描述与起止时间：${douyinName}`);
  const douyinClip = await analyzeClip(douyin, /** @type {string} */ (await douyinDl.path()));
  check(container(douyinClip.head) === douyinName.split('.').pop() && douyinClip.duration > 2 && douyinClip.rms > 0.02, `视频静音播放（浏览器的限制）也录到了声音（${douyinClip.duration.toFixed(1)} 秒，响度 ${douyinClip.rms.toFixed(3)}）`);
  await panel.getByTestId('clip-log').filter({ hasText: douyinName }).waitFor({ timeout: 5000 });
  const douyinLog = (await clipLog())[0];
  check(
    douyinLog?.site === 'douyin' && douyinLog.videoId === DOUYIN_VIDEO.id && douyinLog.title === DOUYIN_VIDEO.title && douyinLog.url === `${MOCK}/douyin/jingxuan/travel?modal_id=${DOUYIN_VIDEO.id}` && douyinLog.fileName === douyinName,
    '"最近录过的片段"记下这是抖音的视频，链接只留类目路径和 modal_id（别的参数去掉）',
  );
  check(((await panel.getByTestId('clip-log').textContent()) ?? '').includes('抖音 · '), '侧边栏的片段清单标出抖音');
  check((await douyinAppHtml()) === douyinHtmlBefore && (await douyin.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '录制没有往抖音页面里加任何元素，没有点到抖音自己的任何东西（包括"展开"）');

  // 再录一段，录制中划到下一条：这一段自动结束并保存；侧边栏跟上新的一条（页面标题还是上一条的）
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await douyin.waitForTimeout(1500);
  const [douyinNextDl] = await Promise.all([douyin.waitForEvent('download', { timeout: 10000 }), douyin.evaluate(() => /** @type {any} */ (window).__nextVideo())]);
  check(douyinNextDl.suggestedFilename().startsWith(`${DOUYIN_VIDEO.title}_00m0`), `划到下一条时这一段自动结束并保存，文件名是录的那一条的：${douyinNextDl.suggestedFilename()}`);
  await panel.getByTestId('clip-ready').filter({ hasText: '切到了别的视频' }).waitFor({ timeout: 5000 });
  await panel.getByTestId('clip-log').filter({ hasText: douyinNextDl.suggestedFilename() }).waitFor({ timeout: 5000 });
  check((await clipLog())[0]?.videoId === DOUYIN_VIDEO.id && (await clipLog())[0]?.title === DOUYIN_VIDEO.title, '这一段记在录的那一条名下');
  await panel.getByTestId('clip-title').filter({ hasText: DOUYIN_NEXT.title }).waitFor({ timeout: 5000 });
  await panel.getByTestId('clip-position').filter({ hasText: / 0:(29|30)$/ }).waitFor({ timeout: 5000 });
  const douyinStale = await douyin.evaluate(() => document.title);
  check(
    (await douyinTitle()) === DOUYIN_NEXT.title && douyinStale === DOUYIN_VIDEO.docTitle,
    `侧边栏跟上新的一条（30 秒）：标题来自这条视频本身，没有用还停在上一条的页面标题（"${douyinStale}"）`,
  );
  await panel.getByRole('button', { name: '释放内存' }).click();

  // 换成有画面的视频（静音、暂停着交回来），暂停着截
  await useFramedVideo(douyin, douyinActive);
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 5000 });
  const douyinSeqBefore = await captureSeq();
  const douyinShot = await capture();
  const douyinShotName = douyinShot.suggestedFilename();
  const douyinPng = await readPng(/** @type {string} */ (await douyinShot.path()), douyin);
  check(
    douyinShotName.startsWith(`${DOUYIN_NEXT.title}_00-00-0`) && douyinShotName.endsWith(`_original_${String(douyinSeqBefore + 1).padStart(5, '0')}.png`) && douyinPng.width === 720 && douyinPng.height === 1280 && douyinPng.left[0] > 150 && douyinPng.right[2] > 150,
    `Capture：截的是当前这一条，文件名用它的作者和描述，按视频的真实尺寸存，不带弹幕：${douyinShotName}（${douyinPng.width}×${douyinPng.height}）`,
  );
  await douyin.evaluate(() => /** @type {any} */ (window).__closeVideo());
  await clipStatus.filter({ hasText: '没有点开的抖音视频' }).waitFor({ timeout: 5000 });
  check(true, '关掉这条视频回到精选页：说明要点开一条再录');
  const douyinPageReqs = requests.slice(douyinReqStart).filter((r) => String(r.headers.referer ?? '').startsWith(`${MOCK}/douyin/`));
  check(
    douyinPageReqs.every((r) => r.method === 'GET' && (r.path.startsWith('/douyin/') || r.path === '/favicon.ico')),
    `抖音页面上 TubeMuse 没有发出任何请求（只有你打开的页面本身）${douyinPageReqs.length ? `：${douyinPageReqs.map((r) => r.path).join(', ')}` : ''}`,
  );
  await douyin.close();
  await panel.bringToFront();

  // 搜索结果页里点开的视频（2026-11-11 用户要求）：同样能录；记下的链接是精选页的那种（搜索页的网址回不到这条视频），搜索词不进记录
  console.log('\n[抖音：搜索结果页里点开的视频也能录、也能 Capture；记下的链接不带搜索词]');
  // 网址用站内搜索框搜出来的那种：search 前面带着发起搜索时所在页面的路径（这里是精选页），并带着 aid
  const douyinSearchPath = `/douyin/jingxuan/search/${encodeURIComponent('大麦哥')}`;
  const [douyinSearch] = await Promise.all([
    context.waitForEvent('page'),
    panel.evaluate((url) => /** @type {any} */ (globalThis).chrome.tabs.create({ url, active: true }), `${MOCK}${douyinSearchPath}?aid=4fe2f184-e2e&type=general`),
  ]);
  douyinSearch.on('pageerror', (e) => consoleErrors.push(`douyin search pageerror: ${e.message}`));
  await douyinSearch.waitForLoadState('domcontentloaded');
  await panel.bringToFront();
  await panel.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const [t] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('/douyin/jingxuan/search/'));
    await c.tabs.update(t.id, { active: true });
  });
  await clipStatus.filter({ hasText: '没有点开的抖音视频' }).waitFor({ timeout: 10000 });
  check(((await clipStatus.textContent()) ?? '').includes('搜索结果'), '搜索结果页上还没点开视频：说明在精选页或搜索结果里点开一条再录');
  await douyinSearch.evaluate(() => /** @type {any} */ (window).__openVideo());
  await douyinSearch.waitForFunction((s) => (/** @type {HTMLVideoElement | null} */ (document.querySelector(s))?.readyState ?? 0) >= 2, douyinActive, { timeout: 30000 });
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  await panel.getByTestId('clip-position').filter({ hasText: / 0:(19|20)$/ }).waitFor({ timeout: 5000 });
  const douyinSearchUrl = await douyinSearch.evaluate(() => location.pathname + location.search);
  check(
    douyinSearchUrl === `${douyinSearchPath}?modal_id=${DOUYIN_VIDEO.id}&type=general` && (await douyinTitle()) === DOUYIN_VIDEO.title && (await douyinSearch.evaluate(() => document.title)) === DOUYIN_SEARCH_TITLE,
    `搜索结果里点开视频（网址是 /jingxuan/search/<搜索词>?modal_id=…&type=general）后能录：标题是作者 - 描述，不是页面标题"${DOUYIN_SEARCH_TITLE}"`,
  );
  const douyinSearchHtmlBefore = await douyinSearch.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('app')).outerHTML);
  const douyinSearchLogTop = (await clipLog())[0]?.id;
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await douyinSearch.waitForTimeout(2000);
  const [douyinSearchDl] = await Promise.all([douyinSearch.waitForEvent('download', { timeout: 15000 }), panel.getByTestId('clip-stop').click()]);
  const douyinSearchName = douyinSearchDl.suggestedFilename();
  // 等新记录真的写进去再读：这一段和上面精选页那一段录的是同一条视频、都从 0 秒起，文件名可能一模一样，
  // 只等"清单里出现这个文件名"会被那条旧记录立刻满足（CI 上撞到过，读到的是旧记录）
  await panel.waitForFunction(
    async (prev) => ((await /** @type {any} */ (globalThis).chrome.storage.local.get('clipLog')).clipLog ?? [])[0]?.id !== prev,
    douyinSearchLogTop,
    { timeout: 5000 },
  );
  await panel.getByTestId('clip-log').filter({ hasText: douyinSearchName }).waitFor({ timeout: 5000 });
  const douyinSearchLog = (await clipLog())[0];
  check(
    douyinSearchName.startsWith(`${DOUYIN_VIDEO.title}_00m0`) &&
      douyinSearchLog?.site === 'douyin' &&
      douyinSearchLog.videoId === DOUYIN_VIDEO.id &&
      douyinSearchLog.fileName === douyinSearchName &&
      douyinSearchLog.url === `${MOCK}/douyin/jingxuan?modal_id=${DOUYIN_VIDEO.id}`,
    `在搜索结果里录的片段存下来了，记的是精选页的链接，不带搜索词：${douyinSearchLog?.url}`,
  );
  const douyinSearchLogText = JSON.stringify(douyinSearchLog);
  check(!douyinSearchLogText.includes('search') && !douyinSearchLogText.includes('大麦哥') && !douyinSearchLogText.includes(encodeURIComponent('大麦哥')), '这条记录里没有搜索页的网址，也没有搜索词');
  check(
    (await douyinSearch.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('app')).outerHTML)) === douyinSearchHtmlBefore,
    '录制没有往抖音搜索页里加任何元素',
  );
  await panel.getByRole('button', { name: '释放内存' }).click();
  await useFramedVideo(douyinSearch, douyinActive);
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 5000 });
  const douyinSearchShot = await capture();
  const douyinSearchPng = await readPng(/** @type {string} */ (await douyinSearchShot.path()), douyinSearch);
  check(
    douyinSearchShot.suggestedFilename().startsWith(`${DOUYIN_VIDEO.title}_00-00-0`) && douyinSearchPng.width === 720 && douyinSearchPng.height === 1280,
    `搜索结果里点开的视频也能 Capture：${douyinSearchShot.suggestedFilename()}（${douyinSearchPng.width}×${douyinSearchPng.height}）`,
  );
  check((await douyinSearch.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '没有点到抖音搜索页自己的任何东西');
  await douyinSearch.evaluate(() => /** @type {any} */ (window).__closeVideo());
  await clipStatus.filter({ hasText: '没有点开的抖音视频' }).waitFor({ timeout: 5000 });
  check(true, '关掉这条视频回到搜索结果：说明要点开一条再录');
  await douyinSearch.close();
  await panel.bringToFront();

  // ───────────────────────── 酷播：片段录制 ─────────────────────────
  console.log('\n[酷播：首页说明要点开影片；站内跳进播放页后录播放器里的视频，不认投屏按钮里和页面角落的那两个]');
  const kubbReqStart = requests.length;
  const [kubb] = await Promise.all([context.waitForEvent('page'), panel.evaluate((url) => /** @type {any} */ (globalThis).chrome.tabs.create({ url, active: true }), `${MOCK}/kubb/home`)]);
  kubb.on('pageerror', (e) => consoleErrors.push(`kubb pageerror: ${e.message}`));
  await kubb.waitForLoadState('domcontentloaded');
  await panel.bringToFront();
  await panel.getByRole('tab', { name: '片段', exact: true }).click();
  // 把侧边栏拿到前台时，当前标签页变成了侧边栏自己：切回酷播那个标签页（就像你点回它）
  await panel.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const [t] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('/kubb/'));
    await c.tabs.update(t.id, { active: true });
  });
  await clipStatus.filter({ hasText: '不是播放页' }).waitFor({ timeout: 10000 });
  check(true, '首页上：说明要点开一部影片才能录');
  const kubbVideo = '#video_player';
  const kubbPlaying = () => kubb.waitForFunction((s) => (/** @type {HTMLVideoElement | null} */ (document.querySelector(s))?.readyState ?? 0) >= 2, kubbVideo, { timeout: 30000 });
  /** 侧边栏"当前位置"里的总时长是这么多秒（时长要等视频元数据到了、下一轮推送才进侧边栏；选错视频会超时） */
  const kubbShowsDuration = (/** @type {number} */ seconds) =>
    panel.getByTestId('clip-position').filter({ hasText: new RegExp(` 0:(${seconds - 1}|${seconds})$`) }).waitFor({ timeout: 5000 });
  await kubb.evaluate(() => /** @type {any} */ (window).__openMovie());
  await kubbPlaying();
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  check(
    ((await panel.getByTestId('clip-title').textContent()) ?? '') === KUBB_MOVIE.title && (await panel.getByTestId('clip-burn').count()) === 0 && (await panel.getByTestId('clip-capture').count()) === 1,
    '站内跳进播放页后不用刷新就能录：标题来自页面标题（去掉"-免费在线观看-酷播"），不提供字幕烧录，有 Capture',
  );
  const kubbNote = (await panel.getByTestId('clip-no-burn').textContent()) ?? '';
  check(kubbNote.includes('弹幕') && kubbNote.includes('别的广告认不出来'), '界面写明弹幕不会录进去，片头广告只认得出一种');
  await kubbShowsDuration(KUBB_MOVIE.seconds);
  check(true, `选中播放器的视频（${KUBB_MOVIE.seconds} 秒），不是投屏按钮里空的那个，也不是页面角落 1×1 的（7 秒）：${(await panel.getByTestId('clip-position').textContent()) ?? ''}`);
  const kubbAppHtml = () => kubb.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('app')).outerHTML);
  await playPauseWorks(kubb, `document.querySelector('vg-player > video')`, '酷播');
  const kubbAppBefore = await kubbAppHtml();
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  const kubbBadge = await sw2.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const [t] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('/kubb/'));
    return c.action.getBadgeText({ tabId: t.id });
  });
  check(kubbBadge === 'REC', `酷播上录制中，工具栏图标也显示 REC（实际："${kubbBadge}"）`);
  await kubb.waitForTimeout(2500);
  const [kubbDl] = await Promise.all([kubb.waitForEvent('download', { timeout: 15000 }), panel.getByTestId('clip-stop').click()]);
  const kubbName = kubbDl.suggestedFilename();
  check(/^八仙！_00m\d\ds-00m\d\ds\.(mp4|webm)$/.test(kubbName), `停止后保存，文件名用片名与起止时间：${kubbName}`);
  const kubbClip = await analyzeClip(kubb, /** @type {string} */ (await kubbDl.path()));
  check(container(kubbClip.head) === kubbName.split('.').pop() && kubbClip.duration > 1.5 && kubbClip.rms > 0.02, `录到了这个视频的声音（${kubbClip.duration.toFixed(1)} 秒，响度 ${kubbClip.rms.toFixed(3)}）`);
  await panel.getByTestId('clip-log').filter({ hasText: kubbName }).waitFor({ timeout: 5000 });
  const kubbMovieUrl = `${MOCK}/kubb/play/${KUBB_MOVIE.id}`;
  const kubbLog = (await clipLog())[0];
  check(kubbLog?.site === 'kubb' && kubbLog.videoId === KUBB_MOVIE.id && kubbLog.title === KUBB_MOVIE.title && kubbLog.url === kubbMovieUrl && kubbLog.fileName === kubbName, '"最近录过的片段"记下这是酷播的影片和它的播放页链接');
  check(((await panel.getByTestId('clip-log').textContent()) ?? '').includes('酷播 · '), '侧边栏的片段清单标出酷播');
  check((await kubbAppHtml()) === kubbAppBefore && (await kubb.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '录制没有往酷播页面里加任何元素，没有点到酷播自己的任何东西');

  console.log('\n[酷播：换一集（网址带上 ?id=，播放器还是同一个）时这一段自动结束并保存，接下来录的是新的一集]');
  await kubb.evaluate(() => /** @type {any} */ (window).__openShow());
  await kubbPlaying();
  await panel.getByTestId('clip-title').filter({ hasText: KUBB_SHOW.title }).waitFor({ timeout: 10000 });
  await kubbShowsDuration(KUBB_SHOW.seconds);
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await kubb.waitForTimeout(1500);
  const [switchDl] = await Promise.all([kubb.waitForEvent('download', { timeout: 10000 }), kubb.evaluate(() => /** @type {any} */ (window).__switchEpisode())]);
  check(/^玉簟秋-24_.*\.(mp4|webm)$/.test(switchDl.suggestedFilename()), `换集时自动结束这一段并保存，文件名是开录时那一集：${switchDl.suggestedFilename()}`);
  await panel.getByTestId('clip-ready').filter({ hasText: '切到了别的视频' }).waitFor({ timeout: 5000 });
  check(true, '侧边栏说明这一段为什么结束');
  await panel.getByTestId('clip-log').filter({ hasText: switchDl.suggestedFilename() }).waitFor({ timeout: 5000 });
  const kubbShowLog = (await clipLog())[0];
  check(kubbShowLog?.videoId === KUBB_SHOW.id && kubbShowLog.url === `${MOCK}/kubb/play/${KUBB_SHOW.id}`, '不带 ?id= 打开的那一集：记录里的链接是播放页本身');
  await kubbPlaying();
  await panel.getByTestId('clip-title').filter({ hasText: KUBB_EPISODE.title }).waitFor({ timeout: 10000 });
  await kubbShowsDuration(KUBB_EPISODE.seconds);
  check(true, `换集后侧边栏跟上新的一集：${(await panel.getByTestId('clip-title').textContent()) ?? ''}`);

  console.log('\n[酷播：片头广告和正片用同一个播放器放：广告时不截图、不录，广告放完不当成"视频播完"，换成正片后接着录，声音也接得上]');
  await kubb.evaluate(() => /** @type {any} */ (window).__playAd());
  await kubb.waitForFunction((s) => { const v = /** @type {HTMLVideoElement} */ (document.querySelector(s)); return v.readyState >= 2 && !v.currentSrc.startsWith('blob:'); }, kubbVideo, { timeout: 15000 });
  const kubbSeqAtAd = await captureSeq();
  await panel.getByTestId('clip-capture').click();
  await panel.getByRole('alert').filter({ hasText: '正在播广告' }).waitFor({ timeout: 5000 });
  check((await captureSeq()) === kubbSeqAtAd && (await panel.getByTestId('clip-capture-saved').count()) === 0, '广告时点 Capture：不截，说明原因，不占序号');
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '广告中' }).waitFor({ timeout: 10000 });
  // 广告放到头：真实页面上它报"播完"，约 1.4 秒后才换成正片
  await kubb.waitForFunction((s) => /** @type {HTMLVideoElement} */ (document.querySelector(s)).ended, kubbVideo, { timeout: (KUBB_AD_SECONDS + 10) * 1000 });
  await kubb.waitForTimeout(1200);
  check(
    (await panel.getByTestId('clip-live').count()) === 1 && (await recordedSec()) === 0 && ((await clipStatus.textContent()) ?? '').includes('广告中'),
    '广告期间不计时；广告放完不算视频播完，这一段还在等正片',
  );
  await kubb.evaluate(() => /** @type {any} */ (window).__endAd());
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await kubb.waitForTimeout(2500);
  const [adDl] = await Promise.all([kubb.waitForEvent('download', { timeout: 15000 }), panel.getByTestId('clip-stop').click()]);
  const adName = adDl.suggestedFilename();
  const adClip = await analyzeClip(kubb, /** @type {string} */ (await adDl.path()));
  check(/^玉簟秋-02_00m0\ds-00m0\ds\.(mp4|webm)$/.test(adName), `成片从正片开始算起止时间，不带广告的时间：${adName}`);
  check(adClip.duration > 1.5 && adClip.duration < KUBB_AD_SECONDS && adClip.rms > 0.02, `成片只有正片这一段，换片源后声音接上了（${adClip.duration.toFixed(1)} 秒，响度 ${adClip.rms.toFixed(3)}）`);
  await panel.getByTestId('clip-log').filter({ hasText: adName }).waitFor({ timeout: 5000 });
  const kubbEpisodeLog = (await clipLog())[0];
  check(
    kubbEpisodeLog?.site === 'kubb' && kubbEpisodeLog.videoId === `${KUBB_SHOW.id}.${KUBB_EPISODE.id}` && kubbEpisodeLog.url === `${MOCK}/kubb/play/${KUBB_SHOW.id}?id=${KUBB_EPISODE.id}`,
    '换过集的记录：ID 带上分集，链接只留 ?id=（别的参数去掉），点标题能回到这一集',
  );
  check((await kubb.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '全程没有点到酷播自己的任何东西');
  const kubbPageReqs = requests.slice(kubbReqStart).filter((r) => String(r.headers.referer ?? '').startsWith(`${MOCK}/kubb/`));
  check(
    kubbPageReqs.every((r) => r.method === 'GET' && (r.path.startsWith('/kubb/') || r.path === '/favicon.ico')),
    `酷播页面上 TubeMuse 没有发出任何请求（只有页面自己取的视频）${kubbPageReqs.length ? `：${[...new Set(kubbPageReqs.map((r) => r.path))].join(', ')}` : ''}`,
  );
  await kubb.close();
  await panel.bringToFront();

  // ───────────────────────── B 站：片段录制 ─────────────────────────
  console.log('\n[B 站：首页（只有封面上的悬停预览）说明要打开播放页；站内跳进番剧页后录主播放器里的视频]');
  const biliReqStart = requests.length;
  const [bili] = await Promise.all([context.waitForEvent('page'), panel.evaluate((url) => /** @type {any} */ (globalThis).chrome.tabs.create({ url, active: true }), `${MOCK}/bili/`)]);
  bili.on('pageerror', (e) => consoleErrors.push(`bili pageerror: ${e.message}`));
  await bili.waitForLoadState('domcontentloaded');
  await panel.bringToFront();
  await panel.getByRole('tab', { name: '片段', exact: true }).click();
  // 把侧边栏拿到前台时，当前标签页变成了侧边栏自己：切回 B 站那个标签页（就像你点回它）
  await panel.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const [t] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('/bili/'));
    await c.tabs.update(t.id, { active: true });
  });
  await clipStatus.filter({ hasText: '没有 B 站的播放器' }).waitFor({ timeout: 10000 });
  check((await panel.getByTestId('clip-unsupported').count()) === 0, 'B 站首页上：侧边栏不再说"当前标签页不是…"，而是说明要打开播放页');
  const biliMain = '#bilibili-player .bpx-player-video-wrap > video';
  const biliReady = (/** @type {string} */ selector) => bili.waitForFunction((s) => (/** @type {HTMLVideoElement | null} */ (document.querySelector(s))?.readyState ?? 0) >= 2, selector, { timeout: 30000 });
  /** 侧边栏"当前位置"里的总时长是这么多秒（选错视频会超时） */
  const biliShowsDuration = (/** @type {number} */ seconds) =>
    panel.getByTestId('clip-position').filter({ hasText: new RegExp(` 0:(${seconds - 1}|${seconds})$`) }).waitFor({ timeout: 5000 });
  await bili.evaluate(() => /** @type {any} */ (window).__hoverHome());
  await biliReady('.v-inline-player video');
  await bili.waitForTimeout(600);
  check(
    ((await clipStatus.textContent()) ?? '').includes('没有 B 站的播放器') && (await panel.getByTestId('clip-start').count()) === 0,
    '首页封面上的悬停预览在放（静音的小播放器，结构和主播放器一样）：不算正在看的视频，不能录',
  );
  await bili.evaluate(() => /** @type {any} */ (window).__openSeason());
  await biliReady(biliMain);
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  check(
    ((await panel.getByTestId('clip-title').textContent()) ?? '') === BILI_SEASON.title && (await panel.getByTestId('clip-burn').count()) === 0 && (await panel.getByTestId('clip-capture').count()) === 1,
    `站内跳进番剧播放页（用户举的 /bangumi/play/${BILI_SEASON.id}）后不用刷新就能录：标题来自页面标题（去掉"-国创-…-bilibili-哔哩哔哩"），不提供字幕烧录，有 Capture`,
  );
  const biliNote = (await panel.getByTestId('clip-no-burn').textContent()) ?? '';
  check(biliNote.includes('弹幕') && biliNote.includes('悬停') && biliNote.includes('片头广告认不出来'), '界面写明弹幕不会录进去、悬停预览不算、片头广告认不出来');
  await biliShowsDuration(BILI_SEASON.seconds);
  const biliAppHtml = () => bili.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('app')).outerHTML);
  await playPauseWorks(bili, `document.querySelector('#bilibili-player .bpx-player-video-wrap > video')`, 'B 站');
  const biliAppBefore = await biliAppHtml();
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  const biliBadge = await sw2.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const [t] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('/bili/'));
    return c.action.getBadgeText({ tabId: t.id });
  });
  check(biliBadge === 'REC', `B 站上录制中，工具栏图标也显示 REC（实际："${biliBadge}"）`);
  await bili.waitForTimeout(2500);
  const [biliDl] = await Promise.all([bili.waitForEvent('download', { timeout: 15000 }), panel.getByTestId('clip-stop').click()]);
  const biliName = biliDl.suggestedFilename();
  check(/^凡人修仙传_00m\d\ds-00m\d\ds\.(mp4|webm)$/.test(biliName), `停止后保存，文件名用片名与起止时间：${biliName}`);
  const biliClip = await analyzeClip(bili, /** @type {string} */ (await biliDl.path()));
  check(container(biliClip.head) === biliName.split('.').pop() && biliClip.duration > 1.5 && biliClip.rms > 0.02, `录到了这个视频的声音（${biliClip.duration.toFixed(1)} 秒，响度 ${biliClip.rms.toFixed(3)}）`);
  await panel.getByTestId('clip-log').filter({ hasText: biliName }).waitFor({ timeout: 5000 });
  const biliLog = (await clipLog())[0];
  check(
    biliLog?.site === 'bilibili' && biliLog.videoId === BILI_SEASON.id && biliLog.title === BILI_SEASON.title && biliLog.url === `${MOCK}/bili/bangumi/play/${BILI_SEASON.id}` && biliLog.fileName === biliName,
    `"最近录过的片段"记下这是 B 站的视频；链接去掉了开头的语言（/zh-Hans/）和来源参数：${biliLog?.url}`,
  );
  check(((await panel.getByTestId('clip-log').textContent()) ?? '').includes('B 站 · '), '侧边栏的片段清单标出 B 站');
  check((await biliAppHtml()) === biliAppBefore && (await bili.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '录制没有往 B 站页面里加任何元素，没有点到 B 站自己的任何东西');

  console.log('\n[B 站：换一集（网址换成 ep 号，播放器还是同一个）时这一段自动结束并保存，接下来录的是新的一集]');
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await bili.waitForTimeout(1500);
  const [biliSwitchDl] = await Promise.all([bili.waitForEvent('download', { timeout: 10000 }), bili.evaluate(() => /** @type {any} */ (window).__nextEpisode())]);
  check(/^凡人修仙传_.*\.(mp4|webm)$/.test(biliSwitchDl.suggestedFilename()), `换集时自动结束这一段并保存，文件名是开录时那一集的：${biliSwitchDl.suggestedFilename()}`);
  await panel.getByTestId('clip-ready').filter({ hasText: '切到了别的视频' }).waitFor({ timeout: 5000 });
  await panel.getByTestId('clip-log').filter({ hasText: biliSwitchDl.suggestedFilename() }).waitFor({ timeout: 5000 });
  check((await clipLog())[0]?.videoId === BILI_SEASON.id, '这一段记在开录时的那个链接名下');
  await biliReady(biliMain);
  await panel.getByTestId('clip-title').filter({ hasText: BILI_EPISODE.title }).waitFor({ timeout: 10000 });
  await biliShowsDuration(BILI_EPISODE.seconds);
  check(true, `换集后侧边栏跟上新的一集：${(await panel.getByTestId('clip-title').textContent()) ?? ''}`);
  await panel.getByRole('button', { name: '释放内存' }).click();

  console.log('\n[B 站：普通视频的分 P；推荐列表封面上的悬停预览在放时，录的仍是主播放器；Capture]');
  await bili.evaluate(() => /** @type {any} */ (window).__openVideo());
  await biliReady(biliMain);
  await panel.getByTestId('clip-title').filter({ hasText: BILI_VIDEO.title }).waitFor({ timeout: 10000 });
  await bili.evaluate(() => /** @type {any} */ (window).__hoverRecommend());
  await biliReady('.v-recommend-inline-player video');
  await biliShowsDuration(BILI_VIDEO.seconds);
  check(
    (await bili.evaluate(() => document.querySelectorAll('.bpx-player-video-wrap > video').length)) === 2,
    `页面上有两个结构一样的播放器（主播放器 ${BILI_VIDEO.seconds} 秒、悬停预览 ${BILI_PREVIEW_SECONDS} 秒），选中的是主播放器：${(await panel.getByTestId('clip-position').textContent()) ?? ''}`,
  );
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await bili.waitForTimeout(2000);
  const [biliPartDl] = await Promise.all([bili.waitForEvent('download', { timeout: 15000 }), panel.getByTestId('clip-stop').click()]);
  const biliPartName = biliPartDl.suggestedFilename();
  await panel.getByTestId('clip-log').filter({ hasText: biliPartName }).waitFor({ timeout: 5000 });
  const biliPartLog = (await clipLog())[0];
  check(
    biliPartName.startsWith(`${BILI_VIDEO.title}_00m0`) && biliPartLog?.videoId === `${BILI_VIDEO.bv}.p${BILI_VIDEO.part}` && biliPartLog.url === `${MOCK}/bili/video/${BILI_VIDEO.bv}/?p=${BILI_VIDEO.part}`,
    `分 P 的视频：标题是这一 P 的名字，ID 带上第几 P，链接只留 ?p=：${biliPartLog?.videoId} → ${biliPartLog?.url}`,
  );
  await panel.getByRole('button', { name: '释放内存' }).click();
  // 换成有画面的视频（静音、暂停着交回来），暂停着截
  await useFramedVideo(bili, biliMain);
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 5000 });
  const biliSeqBefore = await captureSeq();
  const biliShot = await capture();
  const biliShotName = biliShot.suggestedFilename();
  const biliPng = await readPng(/** @type {string} */ (await biliShot.path()), bili);
  check(
    biliShotName.startsWith(`${BILI_VIDEO.title}_00-00-0`) && biliShotName.endsWith(`_original_${String(biliSeqBefore + 1).padStart(5, '0')}.png`) && biliPng.width === 720 && biliPng.height === 1280 && biliPng.left[0] > 150 && biliPng.right[2] > 150,
    `Capture：截的是主播放器这一帧，按视频的真实尺寸存，不带弹幕：${biliShotName}（${biliPng.width}×${biliPng.height}）`,
  );

  console.log('\n[B 站：别的带播放器的页面（活动页，网址里认不出是哪个视频）也能录]');
  await bili.evaluate(() => /** @type {any} */ (window).__openFestival());
  await biliReady(biliMain);
  await panel.getByTestId('clip-title').filter({ hasText: BILI_FESTIVAL.docTitle }).waitFor({ timeout: 10000 });
  await biliShowsDuration(BILI_FESTIVAL.seconds);
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 5000 });
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await bili.waitForTimeout(1500);
  const [biliFestDl] = await Promise.all([bili.waitForEvent('download', { timeout: 15000 }), panel.getByTestId('clip-stop').click()]);
  await panel.getByTestId('clip-log').filter({ hasText: biliFestDl.suggestedFilename() }).waitFor({ timeout: 5000 });
  const biliFestLog = (await clipLog())[0];
  check(
    biliFestDl.suggestedFilename().startsWith(`${BILI_FESTIVAL.docTitle}_00m0`) && biliFestLog?.site === 'bilibili' && biliFestLog.videoId === `festival-${BILI_FESTIVAL.name}` && biliFestLog.url === `${MOCK}/bili/festival/${BILI_FESTIVAL.name}`,
    `活动页：标题是活动名，ID 用路径拼，链接就是这个页面：${biliFestLog?.videoId} → ${biliFestLog?.url}`,
  );
  check((await bili.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '全程没有点到 B 站自己的任何东西');
  const biliPageReqs = requests.slice(biliReqStart).filter((r) => String(r.headers.referer ?? '').startsWith(`${MOCK}/bili/`));
  check(
    biliPageReqs.every((r) => r.method === 'GET' && (r.path.startsWith('/bili/') || r.path === '/favicon.ico')),
    `B 站页面上 TubeMuse 没有发出任何请求（只有页面自己取的视频）${biliPageReqs.length ? `：${[...new Set(biliPageReqs.map((r) => r.path))].join(', ')}` : ''}`,
  );
  await bili.close();
  await panel.bringToFront();

  // ───────────────────────── 优酷：片段录制 ─────────────────────────
  console.log('\n[优酷：整部剧的链接跳转前说明要打开播放页；跳到播放页（整页加载）后不用刷新就能录；片头的贴片广告时不截图、不让按时间段截取、录制先等着]');
  const ykReqStart = requests.length;
  const [yk] = await Promise.all([context.waitForEvent('page'), panel.evaluate((url) => /** @type {any} */ (globalThis).chrome.tabs.create({ url, active: true }), `${MOCK}/youku/video?${YOUKU_SHOW}`)]);
  yk.on('pageerror', (e) => consoleErrors.push(`youku pageerror: ${e.message}`));
  await yk.waitForLoadState('domcontentloaded');
  await panel.bringToFront();
  await panel.getByRole('tab', { name: '片段', exact: true }).click();
  // 把侧边栏拿到前台时，当前标签页变成了侧边栏自己：切回优酷那个标签页（就像你点回它）
  await panel.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const [t] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('/youku/'));
    await c.tabs.update(t.id, { active: true });
  });
  await clipStatus.filter({ hasText: '不是优酷的播放页' }).waitFor({ timeout: 10000 });
  check((await panel.getByTestId('clip-unsupported').count()) === 0, '优酷上还没跳到播放页时：侧边栏不再说"当前标签页不是…"，而是说明要打开播放页');
  await Promise.all([yk.waitForURL(/\/youku\/v_show\//, { timeout: 15000 }), yk.evaluate(() => /** @type {any} */ (window).__go())]);
  await yk.waitForLoadState('domcontentloaded');
  await yk.evaluate(() => /** @type {any} */ (window).__ready);
  const ykMain = '#ykPlayer .video-layer > video';
  const ykAd = '#ykPlayer .advertise-layer video';
  /** 侧边栏"当前位置"里的总时长是这么多秒（选成广告的 <video> 会超时） */
  const ykShowsDuration = (/** @type {number} */ seconds) =>
    panel.getByTestId('clip-position').filter({ hasText: new RegExp(` 0:(${seconds - 1}|${seconds})$`) }).waitFor({ timeout: 5000 });
  await panel.getByTestId('clip-title').filter({ hasText: YOUKU_EP4.title }).waitFor({ timeout: 10000 });
  check(
    (await panel.getByTestId('clip-burn').count()) === 0 && (await panel.getByTestId('clip-capture').count()) === 1 && (await panel.getByTestId('clip-unsupported').count()) === 0,
    `用户举的播放页（/v_show/id_${YOUKU_EP4.id}.html）认得出：标题来自页面标题（去掉"-电视剧-高清完整正版视频在线观看-优酷"），不提供字幕烧录，有 Capture`,
  );
  const ykNote = (await panel.getByTestId('clip-no-burn').textContent()) ?? '';
  check(
    ykNote.includes('弹幕') && ykNote.includes('贴片广告') && ykNote.includes('品牌头条') && ykNote.includes('别的广告认不出来') && ykNote.includes('DRM') && !ykNote.includes('试看'),
    '界面写明弹幕不会录进去，认得出贴片广告和品牌头条，别的广告认不出来；带 DRM 模块的浏览器里优酷的剧集是加密的、录不了',
  );
  await ykShowsDuration(YOUKU_EP4.seconds);
  const ykAdState = await yk.evaluate(
    ([m, a]) => ({ mainPaused: /** @type {HTMLVideoElement} */ (document.querySelector(m)).paused, ads: [...document.querySelectorAll(a)].map((v) => /** @type {HTMLVideoElement} */ (v).paused) }),
    [ykMain, ykAd],
  );
  check(ykAdState.mainPaused && ykAdState.ads.length === 2 && ykAdState.ads[0] === false, `选中的是正片的 <video>（${YOUKU_EP4.seconds} 秒，停在开头），不是广告层里在放的那个、也不是藏着的下一条`);
  const ykSeqAtAd = await captureSeq();
  await panel.getByTestId('clip-capture').click();
  await panel.getByRole('alert').filter({ hasText: '正在播广告' }).waitFor({ timeout: 5000 });
  check((await captureSeq()) === ykSeqAtAd && (await panel.getByTestId('clip-capture-saved').count()) === 0, '贴片广告时点 Capture：不截，说明原因，不占序号');
  await playButton.filter({ hasText: '播放' }).click();
  await panel.getByRole('alert').filter({ hasText: '正在放广告（播放器另外放的，这里控制不了）：等广告放完再点' }).waitFor({ timeout: 5000 });
  check((await yk.evaluate((m) => /** @type {HTMLVideoElement} */ (document.querySelector(m)).paused && /** @type {HTMLVideoElement} */ (document.querySelector(m)).currentTime === 0, ykMain)) === true, '优酷的片头广告另用一个 <video> 放：这时点"播放"不让正片在广告底下放起来，说明原因');
  await panel.getByTestId('clip-mode-range').click();
  await panel.getByTestId('clip-start-at').fill('0:02');
  await panel.getByTestId('clip-end-at').fill('0:08');
  await panel.getByTestId('clip-start').click();
  await panel.getByRole('alert').filter({ hasText: '广告结束后再开始截取' }).waitFor({ timeout: 5000 });
  check((await panel.getByTestId('clip-live').count()) === 0 && (await yk.evaluate((m) => /** @type {HTMLVideoElement} */ (document.querySelector(m)).currentTime, ykMain)) === 0, '贴片广告时不让按时间段截取，也没去动正片的进度');
  await panel.getByRole('radio', { name: '自由录制' }).click();
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '广告中' }).waitFor({ timeout: 10000 });
  const ykBadge = await sw2.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const [t] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('/youku/'));
    return c.action.getBadgeText({ tabId: t.id });
  });
  check(ykBadge === 'REC', `优酷上录制中，工具栏图标也显示 REC（实际："${ykBadge}"）`);
  await yk.waitForTimeout(1500);
  check((await recordedSec()) === 0 && ((await clipStatus.textContent()) ?? '').includes('广告中'), '贴片广告期间录制等着、不计时');

  console.log('\n[优酷：贴片广告放完正片开始 → 接着录；正片里插的品牌头条（同一个 <video>，进度照走）时暂停，放完接着录；成片不含广告那一截]');
  await yk.evaluate(() => /** @type {any} */ (window).__endPreroll());
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  const ykAppHtml = () => yk.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('app')).outerHTML);
  const ykAppBefore = await ykAppHtml();
  await yk.waitForTimeout(2000);
  await yk.evaluate(() => /** @type {any} */ (window).__brandAd(true));
  await clipStatus.filter({ hasText: '广告中' }).waitFor({ timeout: 5000 });
  const ykRecAtBrand = await recordedSec();
  await yk.waitForTimeout(3000);
  const ykRecAfterBrand = await recordedSec();
  check(
    (await yk.evaluate((m) => !(/** @type {HTMLVideoElement} */ (document.querySelector(m)).paused), ykMain)) && ykRecAfterBrand - ykRecAtBrand <= 1,
    `品牌头条时正片照样在放，录制暂停、不计时（${ykRecAtBrand} → ${ykRecAfterBrand} 秒）`,
  );
  await yk.evaluate(() => /** @type {any} */ (window).__brandAd(false));
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 5000 });
  await yk.waitForTimeout(2000);
  const [ykDl] = await Promise.all([yk.waitForEvent('download', { timeout: 15000 }), panel.getByTestId('clip-stop').click()]);
  const ykName = ykDl.suggestedFilename();
  check(ykName.startsWith(`${YOUKU_EP4.title}_00m0`) && /_00m\d\ds-00m\d\ds\.(mp4|webm)$/.test(ykName), `停止后保存，文件名用标题与起止时间：${ykName}`);
  const ykClip = await analyzeClip(yk, /** @type {string} */ (await ykDl.path()));
  await panel.getByTestId('clip-log').filter({ hasText: ykName }).waitFor({ timeout: 5000 });
  const ykLog = (await clipLog())[0];
  // 记录里的起止是这一段从正片的哪儿录到哪儿（品牌头条也在这条进度上）：成片比它短了至少 2 秒，就是品牌头条那 3 秒多没录进去
  const ykSpan = (ykLog?.end ?? 0) - (ykLog?.start ?? 0);
  check(
    container(ykClip.head) === ykName.split('.').pop() && ykClip.duration > 2.5 && ykClip.duration < ykSpan - 2 && ykClip.rms > 0.02,
    `录到了正片的声音，品牌头条那一截没录进去（成片 ${ykClip.duration.toFixed(1)} 秒，录的是正片 ${ykSpan.toFixed(1)} 秒长的一段，响度 ${ykClip.rms.toFixed(3)}）`,
  );
  check(
    ykLog?.site === 'youku' && ykLog.videoId === YOUKU_EP4.id && ykLog.title === YOUKU_EP4.title && ykLog.url === `${MOCK}/youku/v_show/id_${YOUKU_EP4.id}.html` && ykLog.fileName === ykName,
    `"最近录过的片段"记下这是优酷的视频；链接只留播放页，节目 ID 和来源标记去掉：${ykLog?.url}`,
  );
  check(((await panel.getByTestId('clip-log').textContent()) ?? '').includes('优酷 · '), '侧边栏的片段清单标出优酷');
  check((await ykAppHtml()) === ykAppBefore && (await yk.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '录制没有往优酷页面里加任何元素，没有点到优酷自己的任何东西');
  await playPauseWorks(yk, `document.querySelector('#ykPlayer .video-layer > video')`, '优酷');

  console.log('\n[优酷：换一集（网址换成那一集的，播放器还是同一个）时这一段自动结束并保存，接下来录的是新的一集]');
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await yk.waitForTimeout(1500);
  const [ykSwitchDl] = await Promise.all([yk.waitForEvent('download', { timeout: 10000 }), yk.evaluate(() => /** @type {any} */ (window).__nextEpisode())]);
  check(ykSwitchDl.suggestedFilename().startsWith(`${YOUKU_EP4.title}_`), `换集时自动结束这一段并保存，文件名是开录时那一集的：${ykSwitchDl.suggestedFilename()}`);
  await panel.getByTestId('clip-ready').filter({ hasText: '切到了别的视频' }).waitFor({ timeout: 5000 });
  await panel.getByTestId('clip-log').filter({ hasText: ykSwitchDl.suggestedFilename() }).waitFor({ timeout: 5000 });
  check((await clipLog())[0]?.videoId === YOUKU_EP4.id, '这一段记在开录时的那一集名下');
  await panel.getByTestId('clip-title').filter({ hasText: YOUKU_EP1.title }).waitFor({ timeout: 10000 });
  await ykShowsDuration(YOUKU_EP1.seconds);
  check(true, `换集后侧边栏跟上新的一集：${(await panel.getByTestId('clip-title').textContent()) ?? ''}`);
  await panel.getByRole('button', { name: '释放内存' }).click();

  console.log('\n[优酷：暂停时弹出的图片广告不算广告：暂停下来照样能 Capture，截的是正片这一帧]');
  await useFramedVideo(yk, ykMain);
  await yk.evaluate(() => /** @type {any} */ (window).__pauseWithAd());
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 5000 });
  const ykSeqBefore = await captureSeq();
  const ykShot = await capture();
  const ykShotName = ykShot.suggestedFilename();
  const ykPng = await readPng(/** @type {string} */ (await ykShot.path()), yk);
  check(
    ykShotName.startsWith(`${YOUKU_EP1.title}_00-00-0`) && ykShotName.endsWith(`_original_${String(ykSeqBefore + 1).padStart(5, '0')}.png`) && ykPng.width === 720 && ykPng.height === 1280 && ykPng.left[0] > 150 && ykPng.right[2] > 150,
    `Capture：截的是正片这一帧，按视频的真实尺寸存，不带弹幕、字幕和暂停广告：${ykShotName}（${ykPng.width}×${ykPng.height}）`,
  );
  await yk.evaluate(() => /** @type {any} */ (window).__closePauseAd());
  check((await yk.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '全程没有点到优酷自己的任何东西');
  const ykPageReqs = requests.slice(ykReqStart).filter((r) => String(r.headers.referer ?? '').startsWith(`${MOCK}/youku/`));
  check(
    ykPageReqs.every((r) => r.method === 'GET' && (r.path.startsWith('/youku/') || r.path === '/favicon.ico')),
    `优酷页面上 TubeMuse 没有发出任何请求（只有页面自己取的视频）${ykPageReqs.length ? `：${[...new Set(ykPageReqs.map((r) => r.path))].join(', ')}` : ''}`,
  );
  await yk.close();
  await panel.bringToFront();

  // ───────────────────────── 腾讯视频：片段录制 ─────────────────────────
  console.log('\n[腾讯视频：整部剧的链接网址还没换成某一集时说明要打开播放页；网址换过去（不重新加载）后不用刷新就能录；片头广告时不截图、不让按时间段截取、录制先等着]');
  const qqReqStart = requests.length;
  const [qq] = await Promise.all([context.waitForEvent('page'), panel.evaluate((url) => /** @type {any} */ (globalThis).chrome.tabs.create({ url, active: true }), `${MOCK}/qq/x/cover/${QQ_COVER}.html`)]);
  qq.on('pageerror', (e) => consoleErrors.push(`qq pageerror: ${e.message}`));
  await qq.waitForLoadState('domcontentloaded');
  await panel.bringToFront();
  await panel.getByRole('tab', { name: '片段', exact: true }).click();
  // 把侧边栏拿到前台时，当前标签页变成了侧边栏自己：切回腾讯视频那个标签页（就像你点回它）
  await panel.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const [t] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('/qq/'));
    await c.tabs.update(t.id, { active: true });
  });
  await clipStatus.filter({ hasText: '不是腾讯视频的播放页' }).waitFor({ timeout: 10000 });
  check((await panel.getByTestId('clip-unsupported').count()) === 0, '腾讯视频上网址还没换成某一集时：侧边栏不说"当前标签页不是…"，而是说明要打开播放页');
  // 页面自己把网址换成第 16 集的、放进播放器：没有重新加载，录制脚本还是原来那个
  await qq.evaluate(() => {
    /** @type {any} */ (window).__sameDocument = true;
    /** @type {any} */ (window).__go();
  });
  await qq.evaluate(() => /** @type {any} */ (window).__ready);
  await qq.evaluate(() => /** @type {any} */ (window).__previewReady);
  const qqMains = '#player-component > .txp_videos_container > video';
  const qqAd = '#player-component .txp_ad video';
  /** 对正在放正片的那个 <video>（v）做点什么 */
  const onQqMain = (/** @type {string} */ code) => qq.evaluate(`(() => { const v = window.__main(); ${code} })()`);
  /** 侧边栏"当前位置"里的总时长是这么多秒（选成广告的、藏着的、右下角小播放器的 <video> 会超时） */
  const qqShowsDuration = (/** @type {number} */ seconds) =>
    panel.getByTestId('clip-position').filter({ hasText: new RegExp(` 0:(${seconds - 1}|${seconds})$`) }).waitFor({ timeout: 5000 });
  await panel.getByTestId('clip-title').filter({ hasText: QQ_EP16.title }).waitFor({ timeout: 10000 });
  check(
    (await qq.evaluate(() => /** @type {any} */ (window).__sameDocument === true)) &&
      (await panel.getByTestId('clip-burn').count()) === 0 &&
      (await panel.getByTestId('clip-capture').count()) === 1 &&
      (await panel.getByTestId('clip-unsupported').count()) === 0,
    `用户举的播放页（/x/cover/${QQ_COVER}/${QQ_EP16.id}.html）认得出，页面没有重新加载：标题来自页面标题（去掉"_电视剧_高清完整版视频在线观看_腾讯视频"），不提供字幕烧录，有 Capture`,
  );
  const qqNote = (await panel.getByTestId('clip-no-burn').textContent()) ?? '';
  check(
    qqNote.includes('弹幕') && qqNote.includes('片头广告认得出') && qqNote.includes('别的广告认不出来') && qqNote.includes('DRM') && qqNote.includes('没有核实'),
    '界面写明弹幕不会录进去，认得出片头广告，别的广告认不出来；受版权保护的片子录不了，登录后更高的清晰度没有核实',
  );
  await qqShowsDuration(QQ_EP16.seconds);
  const qqAdState = /** @type {{ mains: { hidden: boolean, paused: boolean }[], ads: { hidden: boolean, paused: boolean }[], preview: boolean }} */ (
    await qq.evaluate(
      ([m, a]) => {
        const view = (/** @type {Element} */ v) => ({ hidden: getComputedStyle(v).visibility === 'hidden', paused: /** @type {HTMLVideoElement} */ (v).paused });
        return { mains: [...document.querySelectorAll(m)].map(view), ads: [...document.querySelectorAll(a)].map(view), preview: !(/** @type {HTMLVideoElement} */ (document.querySelector('.preview-mini-player video')).paused) };
      },
      [qqMains, qqAd],
    )
  );
  check(
    qqAdState.mains.length === 2 && !qqAdState.mains[0].hidden && qqAdState.mains[0].paused && qqAdState.mains[1].hidden && qqAdState.ads.length === 2 && !qqAdState.ads[0].paused && qqAdState.preview,
    `选中的是正片在用的那个 <video>（${QQ_EP16.seconds} 秒，停着等广告）：不是备着的那个、不是广告层里在放的（${QQ_AD_SECONDS} 秒）、也不是右下角在放的小播放器（${QQ_PREVIEW_SECONDS} 秒）`,
  );
  const qqSeqAtAd = await captureSeq();
  await panel.getByTestId('clip-capture').click();
  await panel.getByRole('alert').filter({ hasText: '正在播广告' }).waitFor({ timeout: 5000 });
  check((await captureSeq()) === qqSeqAtAd && (await panel.getByTestId('clip-capture-saved').count()) === 0, '片头广告时点 Capture：不截，说明原因，不占序号');
  await playButton.filter({ hasText: '播放' }).click();
  await panel.getByRole('alert').filter({ hasText: '正在放广告（播放器另外放的，这里控制不了）：等广告放完再点' }).waitFor({ timeout: 5000 });
  check((await onQqMain('return v.paused && v.currentTime === 0;')) === true, '腾讯视频的片头广告另用一个 <video> 放：这时点"播放"不让正片在广告底下放起来，说明原因');
  await panel.getByTestId('clip-mode-range').click();
  await panel.getByTestId('clip-start-at').fill('0:02');
  await panel.getByTestId('clip-end-at').fill('0:08');
  await panel.getByTestId('clip-start').click();
  await panel.getByRole('alert').filter({ hasText: '广告结束后再开始截取' }).waitFor({ timeout: 5000 });
  check(
    (await panel.getByTestId('clip-live').count()) === 0 && (await onQqMain('return v.paused && v.currentTime === 0;')) === true,
    '片头广告时不让按时间段截取，也没去动正片（没有跳进度、没有让它在广告底下放起来）',
  );
  await panel.getByRole('radio', { name: '自由录制' }).click();
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '广告中' }).waitFor({ timeout: 10000 });
  const qqBadge = await sw2.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const [t] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('/qq/'));
    return c.action.getBadgeText({ tabId: t.id });
  });
  check(qqBadge === 'REC', `腾讯视频上录制中，工具栏图标也显示 REC（实际："${qqBadge}"）`);
  await qq.waitForTimeout(1500);
  check((await recordedSec()) === 0 && ((await clipStatus.textContent()) ?? '').includes('广告中'), '片头广告期间录制等着、不计时');

  console.log('\n[腾讯视频：片头广告放完正片开始 → 接着录；成片有声音；记录里的链接只留播放页]');
  await qq.evaluate(() => /** @type {any} */ (window).__endPreroll());
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  // 正片的 <video> 一时藏起来、又没有换到另一个上：不算换了视频，这一段不结束
  await qq.evaluate(() => /** @type {any} */ (window).__hideMain());
  await qq.waitForTimeout(1000);
  check(
    (await panel.getByTestId('clip-live').count()) === 1 && (await panel.getByTestId('clip-ready').count()) === 0 && !((await clipStatus.textContent()) ?? '').includes('没找到'),
    `正片的 <video> 一时藏起来（没有换到另一个上）时这一段没有结束：${(await clipStatus.textContent()) ?? ''}`,
  );
  await qq.evaluate(() => /** @type {any} */ (window).__showMain());
  const qqAppHtml = () => qq.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('app')).outerHTML);
  const qqAppBefore = await qqAppHtml();
  await qq.waitForTimeout(3000);
  const [qqDl] = await Promise.all([qq.waitForEvent('download', { timeout: 15000 }), panel.getByTestId('clip-stop').click()]);
  const qqName = qqDl.suggestedFilename();
  check(qqName.startsWith(`${QQ_EP16.title}_00m0`) && /_00m\d\ds-00m\d\ds\.(mp4|webm)$/.test(qqName), `停止后保存，文件名用标题与起止时间：${qqName}`);
  const qqClip = await analyzeClip(qq, /** @type {string} */ (await qqDl.path()));
  await panel.getByTestId('clip-log').filter({ hasText: qqName }).waitFor({ timeout: 5000 });
  const qqLog = (await clipLog())[0];
  check(
    container(qqClip.head) === qqName.split('.').pop() && qqClip.duration > 3 && qqClip.duration < 8 && qqClip.rms > 0.02,
    `录到了正片的画面和声音，广告那一段没有录进去（成片 ${qqClip.duration.toFixed(1)} 秒，响度 ${qqClip.rms.toFixed(3)}）`,
  );
  check(
    qqLog?.site === 'qq' && qqLog.videoId === QQ_EP16.id && qqLog.title === QQ_EP16.title && qqLog.url === `${MOCK}/qq/x/cover/${QQ_COVER}/${QQ_EP16.id}.html` && qqLog.fileName === qqName,
    `"最近录过的片段"记下这是腾讯视频的视频；链接只留播放页，查询参数（来源标记、起始时间）去掉：${qqLog?.url}`,
  );
  check(((await panel.getByTestId('clip-log').textContent()) ?? '').includes('腾讯视频 · '), '侧边栏的片段清单标出腾讯视频');
  check((await qqAppHtml()) === qqAppBefore && (await qq.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '录制没有往腾讯视频页面里加任何元素，没有点到腾讯视频自己的任何东西');
  await playPauseWorks(qq, `window.__main()`, '腾讯视频');

  console.log('\n[腾讯视频：换一集（网址换成那一集的，正片换到另一个 <video> 上）时这一段自动结束并保存，接下来录的是新的一集]');
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await qq.waitForTimeout(1500);
  const [qqSwitchDl] = await Promise.all([qq.waitForEvent('download', { timeout: 10000 }), qq.evaluate(() => /** @type {any} */ (window).__nextEpisode())]);
  check(qqSwitchDl.suggestedFilename().startsWith(`${QQ_EP16.title}_`), `换集时自动结束这一段并保存，文件名是开录时那一集的：${qqSwitchDl.suggestedFilename()}`);
  await panel.getByTestId('clip-ready').filter({ hasText: '切到了别的视频' }).waitFor({ timeout: 5000 });
  await panel.getByTestId('clip-log').filter({ hasText: qqSwitchDl.suggestedFilename() }).waitFor({ timeout: 5000 });
  check((await clipLog())[0]?.videoId === QQ_EP16.id, '这一段记在开录时的那一集名下');
  await panel.getByTestId('clip-title').filter({ hasText: QQ_EP2.title }).waitFor({ timeout: 10000 });
  await qqShowsDuration(QQ_EP2.seconds);
  const qqAfterSwitch = /** @type {boolean[]} */ (await qq.evaluate((m) => [...document.querySelectorAll(m)].map((v) => getComputedStyle(v).visibility === 'hidden'), qqMains));
  check(
    qqAfterSwitch[0] === true && qqAfterSwitch[1] === false,
    `换集后侧边栏跟上新的一集，认的是换上来的那个 <video>（${QQ_EP2.seconds} 秒），原来那个藏起来了：${(await panel.getByTestId('clip-title').textContent()) ?? ''}`,
  );
  await clipStatus.filter({ hasText: /可以开始录制|已保存/ }).waitFor({ timeout: 5000 });
  await panel.getByRole('button', { name: '释放内存' }).click();

  console.log('\n[腾讯视频：暂停时弹出的全屏暂停广告（里面另有一个在放的广告视频）不挡截图：暂停下来照样能 Capture，截的是正片这一帧]');
  await useFramedVideo(qq, `${qqMains}[data-idx="1"]`);
  await qq.evaluate(() => /** @type {any} */ (window).__pauseWithAd());
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 5000 });
  const qqPauseState = /** @type {{ adPlaying: boolean, mainWidth: number }} */ (
    await qq.evaluate(() => ({
      adPlaying: !(/** @type {HTMLVideoElement} */ (document.querySelector('.txp_full_screen_pause-active video')).paused),
      mainWidth: Math.round(/** @type {any} */ (window).__main().getBoundingClientRect().width),
    }))
  );
  const qqSeqBefore = await captureSeq();
  const qqShot = await capture();
  const qqShotName = qqShot.suggestedFilename();
  const qqPng = await readPng(/** @type {string} */ (await qqShot.path()), qq);
  check(
    qqShotName.startsWith(`${QQ_EP2.title}_00-00-0`) && qqShotName.endsWith(`_original_${String(qqSeqBefore + 1).padStart(5, '0')}.png`) && qqPng.width === 720 && qqPng.height === 1280 && qqPng.left[0] > 150 && qqPng.right[2] > 150,
    `Capture：截的是正片这一帧，按视频的真实尺寸存（暂停广告把正片缩到了 ${qqPauseState.mainWidth} 像素宽），不带弹幕、台标和暂停广告：${qqShotName}（${qqPng.width}×${qqPng.height}）`,
  );
  check(qqPauseState.adPlaying && qqPauseState.mainWidth === 269, '暂停广告里的广告视频在放、正片被缩小时：没有被当成"正在播广告"，选中的还是正片的 <video>',
  );
  await qq.evaluate(() => /** @type {any} */ (window).__closePauseAd());
  check((await qq.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '全程没有点到腾讯视频自己的任何东西');
  const qqPageReqs = requests.slice(qqReqStart).filter((r) => String(r.headers.referer ?? '').startsWith(`${MOCK}/qq/`));
  check(
    qqPageReqs.every((r) => r.method === 'GET' && (r.path.startsWith('/qq/') || r.path === '/favicon.ico')),
    `腾讯视频页面上 TubeMuse 没有发出任何请求（只有页面自己取的视频）${qqPageReqs.length ? `：${[...new Set(qqPageReqs.map((r) => r.path))].join(', ')}` : ''}`,
  );
  await qq.close();
  await panel.bringToFront();

  // ───────────────────────── 爱奇艺：片段录制 ─────────────────────────
  console.log('\n[爱奇艺：首页（顶上有自动播放的预览）说明要打开播放页；播放页认得出，这一集的名字来自页面声明的关键词；片头广告（和正片同一个 <video>）时不截图、不让按时间段截取、录制先等着]');
  const iqReqStart = requests.length;
  const [iq] = await Promise.all([context.waitForEvent('page'), panel.evaluate((url) => /** @type {any} */ (globalThis).chrome.tabs.create({ url, active: true }), `${MOCK}/iqiyi/`)]);
  iq.on('pageerror', (e) => consoleErrors.push(`iqiyi pageerror: ${e.message}`));
  await iq.waitForLoadState('domcontentloaded');
  await iq.evaluate(() => /** @type {any} */ (window).__previewReady);
  await panel.bringToFront();
  await panel.getByRole('tab', { name: '片段', exact: true }).click();
  // 把侧边栏拿到前台时，当前标签页变成了侧边栏自己：切回爱奇艺那个标签页（就像你点回它）
  const backToIq = () =>
    panel.evaluate(async () => {
      const c = /** @type {any} */ (globalThis).chrome;
      const [t] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('/iqiyi/'));
      await c.tabs.update(t.id, { active: true });
    });
  await backToIq();
  await clipStatus.filter({ hasText: '不是爱奇艺的播放页' }).waitFor({ timeout: 10000 });
  check(
    (await panel.getByTestId('clip-unsupported').count()) === 0 && (await iq.evaluate(() => !(/** @type {HTMLVideoElement} */ (document.querySelector('.iq-mini-player video')).paused))),
    `爱奇艺首页上（顶上的预览在自动播放，${IQIYI_PREVIEW_SECONDS} 秒）：侧边栏不说"当前标签页不是…"，而是说明要打开播放页；预览不当成能录的视频`,
  );
  // 点开用户举的那个播放页（带着 e2、qyTrace；整页加载）：刚打开时标题和关键词是全站通用的，过一会儿才换成这一集的，然后片头广告开始放
  await iq.goto(`${MOCK}/iqiyi/v_${IQIYI_EP1.id}.html${IQIYI_EP1.query}`);
  await iq.evaluate(() => /** @type {any} */ (window).__ready);
  await backToIq();
  const iqMain = '.iqp-player .iqp-player-videolayer video';
  /** 对播放器里的那个 <video>（v）做点什么 */
  const onIqMain = (/** @type {string} */ code) => iq.evaluate(`(() => { const v = window.__main(); ${code} })()`);
  await panel.getByTestId('clip-title').filter({ hasText: IQIYI_EP1.title }).waitFor({ timeout: 10000 });
  check(
    ((await panel.getByTestId('clip-title').textContent()) ?? '') === IQIYI_EP1.title &&
      (await panel.getByTestId('clip-burn').count()) === 0 &&
      (await panel.getByTestId('clip-capture').count()) === 1 &&
      (await panel.getByTestId('clip-unsupported').count()) === 0,
    `用户举的播放页（/v_${IQIYI_EP1.id}.html，带着 e2、qyTrace）认得出：页面标题里只有剧名，这一集的名字来自页面声明的关键词（"${IQIYI_EP1.title}"），不提供字幕烧录，有 Capture`,
  );
  const iqNote = (await panel.getByTestId('clip-no-burn').textContent()) ?? '';
  check(
    iqNote.includes('弹幕') && iqNote.includes('右上角带倒计时') && iqNote.includes('别的广告认不出来') && !iqNote.includes('黑边') && iqNote.includes('DRM') && iqNote.includes('没有核实'),
    '界面写明弹幕不会录进去，认得出带倒计时的贴片广告，别的广告认不出来；受版权保护的片子录不了，别的片子、登录后的清晰度没有核实（不再说"可能带黑边"：画面按正片的尺寸录）',
  );
  const iqAdState = /** @type {{ videos: number, playing: boolean, duration: number, countdown: boolean }} */ (
    await iq.evaluate((sel) => {
      const all = /** @type {HTMLVideoElement[]} */ ([...document.querySelectorAll(sel)]);
      return { videos: all.length, playing: !all[0].paused, duration: Math.round(all[0].duration), countdown: !!document.querySelector('.iqp-player .adUIBox .countdown-topright') };
    }, iqMain)
  );
  check(
    iqAdState.videos === 1 && iqAdState.playing && iqAdState.duration === IQIYI_AD_SECONDS[0] && iqAdState.countdown,
    `片头广告就在播放器的那个 <video> 里放（${IQIYI_AD_SECONDS[0]} 秒），广告层里有倒计时；<body> 下面那个空的 <video> 没被选中`,
  );
  // 侧边栏"当前位置"不带广告的时长：不拿它去量你填的时间段
  await panel.getByTestId('clip-position').filter({ hasText: /^[^/]*$/ }).waitFor({ timeout: 5000 });
  const iqSeqAtAd = await captureSeq();
  await panel.getByTestId('clip-capture').click();
  await panel.getByRole('alert').filter({ hasText: '正在播广告' }).waitFor({ timeout: 5000 });
  check((await captureSeq()) === iqSeqAtAd && (await panel.getByTestId('clip-capture-saved').count()) === 0, '片头广告时点 Capture：不截，说明原因，不占序号');
  // 按时间段截取：起点比这条广告还长，也该说"正在播广告"，而不是拿广告的时长说"起点超出了视频时长"
  await onIqMain('window.__seeks = 0; v.addEventListener("seeking", () => window.__seeks++);');
  await panel.getByTestId('clip-mode-range').click();
  await panel.getByTestId('clip-start-at').fill('0:10');
  await panel.getByTestId('clip-end-at').fill('0:16');
  await panel.getByTestId('clip-start').click();
  await panel.getByRole('alert').filter({ hasText: '广告结束后再开始截取' }).waitFor({ timeout: 5000 });
  check(
    (await panel.getByTestId('clip-live').count()) === 0 && (await onIqMain(`return !v.paused && window.__seeks === 0 && Math.round(v.duration) === ${IQIYI_AD_SECONDS[0]};`)) === true,
    `片头广告时不让按时间段截取（起点 0:10 比这条 ${IQIYI_AD_SECONDS[0]} 秒的广告还长，说的是"正在播广告"，不是"起点超出了视频时长"），也没去动广告的进度`,
  );
  await panel.getByRole('radio', { name: '自由录制' }).click();
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '广告中' }).waitFor({ timeout: 10000 });
  const iqBadge = await sw2.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const [t] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('/iqiyi/'));
    return c.action.getBadgeText({ tabId: t.id });
  });
  check(iqBadge === 'REC', `爱奇艺上录制中，工具栏图标也显示 REC（实际："${iqBadge}"）`);
  await iq.waitForTimeout(1200);
  check((await recordedSec()) === 0 && ((await clipStatus.textContent()) ?? '').includes('广告中'), '片头广告期间录制等着、不计时');
  // 换到下一条广告：<video> 先清空一会儿（时长读不到、停着），倒计时不撤——还是广告，这一段没有结束
  await iq.evaluate(() => /** @type {any} */ (window).__betweenAds());
  await iq.waitForTimeout(800);
  check(
    (await onIqMain('return v.readyState === 0 && Number.isNaN(v.duration);')) === true && (await panel.getByTestId('clip-live').count()) === 1 && (await recordedSec()) === 0 && ((await clipStatus.textContent()) ?? '').includes('广告中'),
    '两条广告之间这个 <video> 清空着：还算广告，这一段没有结束、没有计时',
  );
  await iq.evaluate(() => /** @type {any} */ (window).__nextAd());
  await iq.waitForTimeout(1200);
  check(
    (await onIqMain(`return !v.paused && Math.round(v.duration) === ${IQIYI_AD_SECONDS[1]};`)) === true && (await recordedSec()) === 0 && ((await clipStatus.textContent()) ?? '').includes('广告中'),
    `第二条广告（同一个 <video> 换了片源，${IQIYI_AD_SECONDS[1]} 秒）期间仍然不计时`,
  );

  console.log('\n[爱奇艺：片头广告放完、同一个 <video> 换成正片 → 接着录；成片有声音；记录里的链接只留播放页]');
  await iq.evaluate(() => /** @type {any} */ (window).__endPreroll());
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  const iqAppHtml = () => iq.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('app')).outerHTML);
  const iqAppBefore = await iqAppHtml();
  await iq.waitForTimeout(3000);
  const [iqDl] = await Promise.all([iq.waitForEvent('download', { timeout: 15000 }), panel.getByTestId('clip-stop').click()]);
  const iqName = iqDl.suggestedFilename();
  check(iqName.startsWith(`${IQIYI_EP1.title}_00m0`) && /_00m\d\ds-00m\d\ds\.(mp4|webm)$/.test(iqName), `停止后保存，文件名用标题与起止时间：${iqName}`);
  const iqClip = await analyzeClip(iq, /** @type {string} */ (await iqDl.path()));
  await panel.getByTestId('clip-log').filter({ hasText: iqName }).waitFor({ timeout: 5000 });
  const iqLog = (await clipLog())[0];
  check(
    container(iqClip.head) === iqName.split('.').pop() && iqClip.duration > 3 && iqClip.duration < 8 && iqClip.rms > 0.02,
    `录到了正片的声音（片源换了三次，音轨接得上），两条广告都没有录进去（成片 ${iqClip.duration.toFixed(1)} 秒，响度 ${iqClip.rms.toFixed(3)}）`,
  );
  check(
    iqLog?.site === 'iqiyi' && iqLog.videoId === IQIYI_EP1.id && iqLog.title === IQIYI_EP1.title && iqLog.url === `${MOCK}/iqiyi/v_${IQIYI_EP1.id}.html` && iqLog.fileName === iqName,
    `"最近录过的片段"记下这是爱奇艺的视频；链接只留播放页，查询参数（e2、qyTrace）去掉：${iqLog?.url}`,
  );
  check(((await panel.getByTestId('clip-log').textContent()) ?? '').includes('爱奇艺 · '), '侧边栏的片段清单标出爱奇艺');
  check((await iqAppHtml()) === iqAppBefore && (await iq.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '录制没有往爱奇艺页面里加任何元素，没有点到爱奇艺自己的任何东西');
  await playPauseWorks(iq, `document.querySelector('.iqp-player .iqp-player-videolayer video')`, '爱奇艺');

  console.log('\n[爱奇艺：换一集（网址换成那一集的，<video> 还是同一个、页面标题不变）时这一段自动结束并保存，接下来录的是新的一集]');
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await iq.waitForTimeout(1500);
  const [iqSwitchDl] = await Promise.all([iq.waitForEvent('download', { timeout: 10000 }), iq.evaluate(() => /** @type {any} */ (window).__nextEpisode())]);
  check(iqSwitchDl.suggestedFilename().startsWith(`${IQIYI_EP1.title}_`), `换集时自动结束这一段并保存，文件名是开录时那一集的：${iqSwitchDl.suggestedFilename()}`);
  await panel.getByTestId('clip-ready').filter({ hasText: '切到了别的视频' }).waitFor({ timeout: 5000 });
  await panel.getByTestId('clip-log').filter({ hasText: iqSwitchDl.suggestedFilename() }).waitFor({ timeout: 5000 });
  check((await clipLog())[0]?.videoId === IQIYI_EP1.id, '这一段记在开录时的那一集名下');
  await panel.getByTestId('clip-title').filter({ hasText: IQIYI_EP2.title }).waitFor({ timeout: 10000 });
  await panel.getByTestId('clip-position').filter({ hasText: new RegExp(` 0:(${IQIYI_EP2.seconds - 1}|${IQIYI_EP2.seconds})$`) }).waitFor({ timeout: 5000 });
  check(
    (await iq.evaluate(() => document.title)).startsWith('终极笔记-电视剧全集') && (await iq.evaluate((sel) => document.querySelectorAll(sel).length, iqMain)) === 1,
    `换集后侧边栏跟上新的一集（页面标题没变，这一集的名字来自晚一点才更新的关键词；${IQIYI_EP2.seconds} 秒）：${(await panel.getByTestId('clip-title').textContent()) ?? ''}`,
  );
  await clipStatus.filter({ hasText: /可以开始录制|已保存/ }).waitFor({ timeout: 5000 });
  await panel.getByRole('button', { name: '释放内存' }).click();

  console.log('\n[爱奇艺：暂停时弹出的暂停广告（全屏的那种里面另有一个在放的广告视频；广告层里也画着东西）不挡截图：暂停下来照样能 Capture，截的是正片这一帧]');
  await useFramedVideo(iq, iqMain);
  await iq.evaluate(() => /** @type {any} */ (window).__pauseWithAd());
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 5000 });
  const iqPauseState = /** @type {{ adPlaying: boolean, mainWidth: number, adLayer: number }} */ (
    await iq.evaluate(() => ({
      adPlaying: !(/** @type {HTMLVideoElement} */ (document.querySelector('.flash-max1 video')).paused),
      mainWidth: Math.round(/** @type {any} */ (window).__main().getBoundingClientRect().width),
      adLayer: /** @type {HTMLElement} */ (document.querySelector('.iqp-player .adUIBox')).childElementCount,
    }))
  );
  const iqSeqBefore = await captureSeq();
  const iqShot = await capture();
  const iqShotName = iqShot.suggestedFilename();
  const iqPng = await readPng(/** @type {string} */ (await iqShot.path()), iq);
  check(
    iqShotName.startsWith(`${IQIYI_EP2.title}_00-00-0`) && iqShotName.endsWith(`_original_${String(iqSeqBefore + 1).padStart(5, '0')}.png`) && iqPng.width === 720 && iqPng.height === 1280 && iqPng.left[0] > 150 && iqPng.right[2] > 150,
    `Capture：截的是正片这一帧，按视频的真实尺寸存（暂停广告把正片缩到了 ${iqPauseState.mainWidth} 像素宽），不带字幕层和暂停广告：${iqShotName}（${iqPng.width}×${iqPng.height}）`,
  );
  check(
    iqPauseState.adPlaying && iqPauseState.mainWidth === 265 && iqPauseState.adLayer === 1,
    `暂停广告里的广告视频在放（${IQIYI_PAUSE_AD_SECONDS} 秒）、广告层里画着别的东西（不是倒计时）、正片被缩小时：没有被当成"正在播广告"，选中的还是正片的 <video>`,
  );
  await iq.evaluate(() => /** @type {any} */ (window).__closePauseAd());

  console.log('\n[爱奇艺：页面刚打开就开始录（播放器里还什么都没载入、标题还没写出来）→ 片头广告开始，倒计时比广告的第一帧晚出来，这零点几秒也不录 → 广告放完录正片：画面按正片的尺寸，标题补记]');
  /** 直接问录制脚本已经录了多少秒（侧边栏上只显示到整秒） */
  const iqRecordedSec = async () =>
    /** @type {number} */ (
      (
        await (context.serviceWorkers()[0] ?? sw).evaluate(async (prefix) => {
          const chrome = /** @type {any} */ (globalThis).chrome;
          const tab = (await chrome.tabs.query({})).find((/** @type {any} */ x) => (x.url ?? '').startsWith(prefix));
          return chrome.tabs.sendMessage(tab.id, { type: 'tubemuse:clips:get-state', precise: true });
        }, `${MOCK}/iqiyi/`)
      ).recordedSec
    );
  // 回到页面刚打开时的样子：播放器的 <video> 还空着（读不到尺寸），标题和关键词是全站通用的。这时开始自由录制：先等着，标题还不知道
  await iq.evaluate(() => {
    /** @type {any} */ (window).__clearMain();
    /** @type {any} */ (window).__blankHead();
  });
  await panel.getByTestId('clip-title').filter({ hasNotText: '终极笔记' }).waitFor({ timeout: 10000 });
  const iqBlankTitle = ((await panel.getByTestId('clip-title').textContent()) ?? '').trim();
  await panel.getByTestId('clip-start').click();
  await panel.getByTestId('clip-live').waitFor({ timeout: 10000 });
  const iqBeforeAd = await iqRecordedSec();
  // 广告开始放：真实页面上倒计时晚 0.1 秒左右出来，这里放大到 350 毫秒——没有"先等着"的话，这 0.3 秒广告就录进去了
  const iqLateCountdown = 350;
  await iq.evaluate((ms) => /** @type {any} */ (window).__preroll(ms), iqLateCountdown);
  await clipStatus.filter({ hasText: '广告中' }).waitFor({ timeout: 10000 });
  await iq.waitForTimeout(700);
  const iqDuringAd = await iqRecordedSec();
  check(
    iqBeforeAd === 0 && iqDuringAd < 0.05 && (await onIqMain('return v.currentTime > 0.5 && !v.paused;')) === true,
    `广告已经在放、倒计时 ${iqLateCountdown} 毫秒后才出来：这一小段也没有录进去（广告放了一秒多，已录 ${iqDuringAd.toFixed(2)} 秒）`,
  );
  // 广告放着的时候页面才把这一集的标题和关键词写出来；广告放完，正片（这里用一段 720×1280 的画面）换上来
  await iq.evaluate((keywords) => {
    /** @type {any} */ (window).__writeHead(keywords);
    /** @type {any} */ (window).__clearAfterAds();
  }, IQIYI_EP2.keywords);
  await useFramedVideo(iq, iqMain);
  const [iqAfterAdDl] = await Promise.all([iq.waitForEvent('download', { timeout: 15000 }), onIqMain('return v.play().then(() => true);')]);
  const iqAfterAdClip = await analyzeClip(iq, /** @type {string} */ (await iqAfterAdDl.path()));
  await panel.getByTestId('clip-ready').filter({ hasText: '视频播完了' }).waitFor({ timeout: 5000 });
  check(
    iqAfterAdClip.width === 720 && iqAfterAdClip.height === 1280 && iqAfterAdClip.duration > 0.3 && iqAfterAdClip.duration < 3,
    `广告放完接着录正片：开始时读不到画面尺寸（先按默认的 1280×720），真正开录前改成了正片的尺寸，成片不带黑边（${iqAfterAdClip.width}×${iqAfterAdClip.height}，${iqAfterAdClip.duration.toFixed(1)} 秒；这段正片放完自动结束）`,
  );
  await panel.getByTestId('clip-log').filter({ hasText: iqAfterAdDl.suggestedFilename() }).waitFor({ timeout: 5000 });
  check(
    !iqBlankTitle.includes('终极笔记') && iqAfterAdDl.suggestedFilename().startsWith(`${IQIYI_EP2.title}_00m0`) && (await clipLog())[0]?.title === IQIYI_EP2.title,
    `开始录制时页面还没写出标题（侧边栏当时显示"${iqBlankTitle}"）：写出来以后补记，文件名和记录里都是这一集的标题，没有退成"iqiyi-<视频ID>"：${iqAfterAdDl.suggestedFilename()}`,
  );
  await panel.getByRole('button', { name: '释放内存' }).click();

  console.log('\n[爱奇艺：受版权保护的正片——广告和正片用同一个 <video>，广告时开始录、正片带着保护换上来：停下来说明，不产出黑屏的文件；之后不截图、不让开始]');
  await iq.evaluate(() => /** @type {any} */ (window).__preroll());
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '广告中' }).waitFor({ timeout: 10000 });
  const iqProtected = await iq.evaluate(() => /** @type {any} */ (window).__protect());
  await panel.getByRole('alert').filter({ hasText: '录制出错：这个视频受版权保护（DRM）' }).waitFor({ timeout: 5000 });
  check(
    iqProtected === true && (await panel.getByTestId('clip-live').count()) === 0 && (await panel.getByTestId('clip-ready').count()) === 0 && ((await panel.getByRole('alert').textContent()) ?? '').includes('不会绕过'),
    '开始录之后这个 <video> 才带上版权保护：立刻停下、说明原因，没有生成文件',
  );
  await iq.evaluate(() => /** @type {any} */ (window).__endPreroll());
  await onIqMain('return new Promise((r) => { const tick = () => (v.currentTime > 0.5 ? r(true) : setTimeout(tick, 50)); tick(); });');
  const iqSeqProtected = await captureSeq();
  await panel.getByTestId('clip-capture').click();
  await panel.getByRole('alert').filter({ hasText: '浏览器不允许截图' }).waitFor({ timeout: 5000 });
  await panel.getByTestId('clip-start').click();
  await panel.getByRole('alert').filter({ hasText: '浏览器不允许录制', hasNotText: '录制出错' }).waitFor({ timeout: 5000 });
  check(
    (await captureSeq()) === iqSeqProtected && (await panel.getByTestId('clip-live').count()) === 0 && (await panel.getByTestId('clip-capture-saved').count()) === 0,
    '受版权保护的正片：不截图、不让开始录制，都说明原因，不绕过',
  );
  check((await iq.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '全程没有点到爱奇艺自己的任何东西');
  const iqPageReqs = requests.slice(iqReqStart).filter((r) => String(r.headers.referer ?? '').startsWith(`${MOCK}/iqiyi/`));
  check(
    iqPageReqs.every((r) => r.method === 'GET' && (r.path.startsWith('/iqiyi/') || r.path === '/favicon.ico')),
    `爱奇艺页面上 TubeMuse 没有发出任何请求（只有页面自己取的视频）${iqPageReqs.length ? `：${[...new Set(iqPageReqs.map((r) => r.path))].join(', ')}` : ''}`,
  );
  await iq.close();
  await panel.bringToFront();

  // ───────────────────────── 芒果TV：片段录制 ─────────────────────────
  console.log('\n[芒果TV：首页说明要打开播放页；播放页认得出；片头广告（播放器另外放、正片还没放进页面）时照实说在等广告，不能录也不能截]');
  const mgReqStart = requests.length;
  const [mg] = await Promise.all([context.waitForEvent('page'), panel.evaluate((url) => /** @type {any} */ (globalThis).chrome.tabs.create({ url, active: true }), `${MOCK}/mgtv/`)]);
  mg.on('pageerror', (e) => consoleErrors.push(`mgtv pageerror: ${e.message}`));
  await mg.waitForLoadState('domcontentloaded');
  await mg.evaluate(() => /** @type {any} */ (window).__previewReady);
  await panel.bringToFront();
  await panel.getByRole('tab', { name: '片段', exact: true }).click();
  const backToMg = () =>
    panel.evaluate(async () => {
      const c = /** @type {any} */ (globalThis).chrome;
      const [t] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('/mgtv/'));
      await c.tabs.update(t.id, { active: true });
    });
  await backToMg();
  await clipStatus.filter({ hasText: '不是芒果TV的播放页' }).waitFor({ timeout: 10000 });
  check(
    (await panel.getByTestId('clip-unsupported').count()) === 0 && (await panel.getByTestId('clip-start').count()) === 0,
    `芒果TV首页上（顶上的预览在自动播放，${MGTV_PREVIEW_SECONDS} 秒）：说明要打开播放页，不提供录制；预览不当成能录的视频`,
  );
  await mg.goto(`${MOCK}/mgtv/b/${MGTV_ALBUM}/${MGTV_EP1.id}.html${MGTV_EP1.query}`);
  await mg.evaluate(() => /** @type {any} */ (window).__ready);
  await backToMg();
  await clipStatus.filter({ hasText: '正在放片头广告，正片还没出来' }).waitFor({ timeout: 10000 });
  check(
    ((await panel.getByTestId('clip-title').textContent()) ?? '') === MGTV_EP1.title && (await panel.getByTestId('clip-start').count()) === 0 && (await panel.getByTestId('clip-capture').count()) === 0,
    `用户举的播放页（/b/${MGTV_ALBUM}/${MGTV_EP1.id}.html）认得出，标题带集数（"${MGTV_EP1.title}"）；片头广告放着时照实说在等广告，没有拿广告的 <video> 当正片`,
  );
  await mg.evaluate(() => /** @type {any} */ (window).__endPreroll());
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  const mgNote = (await panel.getByTestId('clip-no-burn').textContent()) ?? '';
  check(
    mgNote.includes('弹幕') && mgNote.includes('等广告放完才能开始录') && mgNote.includes('别的广告认不出来') && mgNote.includes('DRM') && mgNote.includes('会员内容没有核实') && (await panel.getByTestId('clip-burn').count()) === 0,
    '片头广告放完就能录；界面写明弹幕不会录进去、哪些广告认得出、受版权保护的片子录不了、会员内容没有核实',
  );

  console.log('\n[芒果TV：录制 → 片中广告前的倒计时照常录 → 片中广告（另一个 <video>）时自动暂停 → 广告放完接着录 → 保存]');
  /** 对放正片的那个 <video>（v）做点什么 */
  const onMgMain = (/** @type {string} */ code) => mg.evaluate(`(() => { const v = window.__main(); ${code} })()`);
  const mgAppBefore = await mg.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('app')).outerHTML);
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await mg.waitForTimeout(1500);
  await mg.evaluate(() => /** @type {any} */ (window).__midCountdown());
  await mg.waitForTimeout(700);
  check(((await clipStatus.textContent()) ?? '').includes('正在录制'), '片中广告前的倒计时（正片还在放）：照常录');
  await mg.evaluate(() => /** @type {any} */ (window).__midroll());
  await clipStatus.filter({ hasText: '广告中' }).waitFor({ timeout: 10000 });
  const mgAtAd = await recordedSec();
  const mgPosAtAd = await onMgMain('return v.currentTime;');
  await panel.getByTestId('clip-capture').click();
  await panel.getByRole('alert').filter({ hasText: '正在播广告' }).waitFor({ timeout: 5000 });
  await mg.waitForTimeout(2500);
  check(
    (await recordedSec()) === mgAtAd && ((await clipStatus.textContent()) ?? '').includes('广告中') && (await panel.getByTestId('clip-capture-saved').count()) === 0 && (await onMgMain('return v.currentTime;')) === mgPosAtAd,
    `片中广告（${MGTV_MID_AD_SECONDS} 秒，播放器另外放的）期间录制等着、不计时，也不截图；没去动正片和广告`,
  );
  await mg.evaluate(() => /** @type {any} */ (window).__endMidroll());
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await mg.waitForTimeout(1500);
  const [mgDl] = await Promise.all([mg.waitForEvent('download', { timeout: 15000 }), panel.getByTestId('clip-stop').click()]);
  const mgName = mgDl.suggestedFilename();
  check(mgName.startsWith(`${MGTV_EP1.title}_00m0`) && /_00m\d\ds-00m\d\ds\.(mp4|webm)$/.test(mgName), `停止后保存，文件名用片名、集数与起止时间：${mgName}`);
  const mgClip = await analyzeClip(mg, /** @type {string} */ (await mgDl.path()));
  await panel.getByTestId('clip-log').filter({ hasText: mgName }).waitFor({ timeout: 5000 });
  const mgLog = (await clipLog())[0];
  check(
    container(mgClip.head) === mgName.split('.').pop() && mgClip.duration > 3 && mgClip.duration < 7 && mgClip.rms > 0.02,
    `录到了正片的声音，中间那段广告没有录进去（成片 ${mgClip.duration.toFixed(1)} 秒，响度 ${mgClip.rms.toFixed(3)}）`,
  );
  check(
    mgLog?.site === 'mgtv' && mgLog.videoId === MGTV_EP1.id && mgLog.title === MGTV_EP1.title && mgLog.url === `${MOCK}/mgtv/b/${MGTV_ALBUM}/${MGTV_EP1.id}.html` && ((await panel.getByTestId('clip-log').textContent()) ?? '').includes('芒果TV · '),
    `"最近录过的片段"标出芒果TV；链接只留播放页，来源标记（fpa、lastp）去掉：${mgLog?.url}`,
  );
  check((await mg.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('app')).outerHTML)) === mgAppBefore, '录制没有往芒果TV页面里加任何元素');
  await panel.getByRole('button', { name: '释放内存' }).click();

  console.log('\n[芒果TV：播放 / 暂停、秒级前进 / 后退；广告时不跳、不叫正片播放]');
  await playPauseWorks(mg, 'window.__main()', '芒果TV');
  await onMgMain('v.pause(); v.currentTime = 12;');
  await mg.waitForFunction(() => !(/** @type {any} */ (window).__main().seeking), null, { timeout: 5000 });
  await panel.getByTestId('clip-jump-step').selectOption('5');
  await panel.getByTestId('clip-jump-back').click();
  await mg.waitForFunction(() => Math.abs(/** @type {any} */ (window).__main().currentTime - 7) < 0.1, null, { timeout: 5000 });
  await panel.getByTestId('clip-jump-forward').click();
  await mg.waitForFunction(() => Math.abs(/** @type {any} */ (window).__main().currentTime - 12) < 0.1, null, { timeout: 5000 });
  check((await onMgMain('return v.paused;')) === true, '后退 5 秒、前进 5 秒：跳的是正片，停着的还停着');
  await mg.evaluate(() => /** @type {any} */ (window).__midroll());
  await panel.getByTestId('clip-jump-forward').click();
  await panel.getByRole('alert').filter({ hasText: '等广告放完再前进' }).waitFor({ timeout: 5000 });
  await playButton.filter({ hasText: '播放' }).click();
  await panel.getByRole('alert').filter({ hasText: '播放器另外放的' }).waitFor({ timeout: 5000 });
  check((await onMgMain('return v.paused && Math.abs(v.currentTime - 12) < 0.1;')) === true, '片中广告时：不跳、不叫正片播放（不替你绕过广告），都说明原因');
  await panel.getByTestId('clip-jump-step').selectOption('60');
  await mg.evaluate(() => /** @type {any} */ (window).__endMidroll());

  console.log('\n[芒果TV：换一集时这一段自动结束并保存；暂停广告不挡截图；受版权保护的正片录不了、截不了，说明原因]');
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await mg.waitForTimeout(1500);
  const [mgSwitchDl] = await Promise.all([mg.waitForEvent('download', { timeout: 10000 }), mg.evaluate(() => /** @type {any} */ (window).__nextEpisode())]);
  await panel.getByTestId('clip-ready').filter({ hasText: '切到了别的视频' }).waitFor({ timeout: 5000 });
  await panel.getByTestId('clip-log').filter({ hasText: mgSwitchDl.suggestedFilename() }).waitFor({ timeout: 5000 });
  check(mgSwitchDl.suggestedFilename().startsWith(`${MGTV_EP1.title}_`) && (await clipLog())[0]?.videoId === MGTV_EP1.id, `换集时自动结束并保存，记在开录时那一集名下：${mgSwitchDl.suggestedFilename()}`);
  await panel.getByTestId('clip-title').filter({ hasText: MGTV_EP2.title }).waitFor({ timeout: 10000 });
  await panel.getByRole('button', { name: '释放内存' }).click();
  await useFramedVideo(mg, '#mgtv-player-wrap .mango-kernel-layer video');
  await mg.evaluate(() => /** @type {any} */ (window).__pauseWithAd());
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 5000 });
  const mgShot = await capture();
  const mgPng = await readPng(/** @type {string} */ (await mgShot.path()), mg);
  check(
    mgShot.suggestedFilename().startsWith(`${MGTV_EP2.title}_00-00-0`) && mgPng.width === 720 && mgPng.height === 1280 && mgPng.left[0] > 150 && mgPng.right[2] > 150,
    `暂停广告弹着时照样能 Capture，截的是正片这一帧，按视频的真实尺寸：${mgShot.suggestedFilename()}（${mgPng.width}×${mgPng.height}）`,
  );
  await mg.evaluate(() => /** @type {any} */ (window).__closePauseAd());
  const mgProtected = await mg.evaluate(() => /** @type {any} */ (window).__protect());
  const mgSeqProtected = await captureSeq();
  await panel.getByTestId('clip-capture').click();
  await panel.getByRole('alert').filter({ hasText: '浏览器不允许截图' }).waitFor({ timeout: 5000 });
  await panel.getByTestId('clip-start').click();
  await panel.getByRole('alert').filter({ hasText: '浏览器不允许录制' }).waitFor({ timeout: 5000 });
  check(
    mgProtected === true && (await captureSeq()) === mgSeqProtected && (await panel.getByTestId('clip-live').count()) === 0 && ((await panel.locator('.clips').textContent()) ?? '').includes('不会绕过'),
    '受版权保护的正片：不截图、不让开始录制，片段页写明原因，不绕过',
  );
  check((await mg.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '全程没有点到芒果TV自己的任何东西');
  const mgPageReqs = requests.slice(mgReqStart).filter((r) => String(r.headers.referer ?? '').startsWith(`${MOCK}/mgtv/`));
  check(
    mgPageReqs.every((r) => r.method === 'GET' && (r.path.startsWith('/mgtv/') || r.path === '/favicon.ico')),
    `芒果TV页面上 TubeMuse 没有发出任何请求（只有页面自己取的视频）${mgPageReqs.length ? `：${[...new Set(mgPageReqs.map((r) => r.path))].join(', ')}` : ''}`,
  );
  await mg.close();
  await panel.bringToFront();

  // ───────────────────────── 得到：片段录制 ─────────────────────────
  console.log('\n[得到：活动页说明要进直播间，不把宣传短片当直播；直播间没开播时照实说；开播后认得出，时长未知也能录、能按时间段截]');
  const ddReqStart = requests.length;
  const [dd] = await Promise.all([context.waitForEvent('page'), panel.evaluate((url) => /** @type {any} */ (globalThis).chrome.tabs.create({ url, active: true }), `${MOCK}${DEDAO_ACTIVITY}`)]);
  dd.on('pageerror', (e) => consoleErrors.push(`dedao pageerror: ${e.message}`));
  await dd.waitForLoadState('domcontentloaded');
  await dd.evaluate(() => /** @type {any} */ (window).__promoReady);
  await panel.bringToFront();
  await panel.getByRole('tab', { name: '片段', exact: true }).click();
  const backToDd = () =>
    panel.evaluate(async () => {
      const c = /** @type {any} */ (globalThis).chrome;
      const [t] = (await c.tabs.query({})).filter((/** @type {any} */ x) => String(x.url).includes('/dedao/'));
      await c.tabs.update(t.id, { active: true });
    });
  const ddClicks = () => dd.evaluate(() => /** @type {any} */ (window).__nativeClicks);
  /** 这几页都是整页打开的，点击数各算各的：离开前核对一次 */
  let ddClicked = 0;
  const ddGo = async (/** @type {string} */ path) => {
    ddClicked += await ddClicks();
    await dd.goto(`${MOCK}${path}`);
    await dd.evaluate(() => /** @type {any} */ (window).__ready);
    await backToDd();
  };
  await backToDd();
  await clipStatus.filter({ hasText: '不是得到的直播间' }).waitFor({ timeout: 10000 });
  check(
    (await panel.getByTestId('clip-unsupported').count()) === 0 && (await panel.getByTestId('clip-start').count()) === 0 && ((await clipStatus.textContent()) ?? '').includes('查看直播'),
    `活动页上（${DEDAO_PROMO_SECONDS} 秒的宣传短片在放，播放器和直播间的同一种）：说明要点"查看直播"进直播间，宣传短片不当成能录的视频`,
  );
  await ddGo(`/dedao/live/detail?id=${DEDAO_LIVE.id}${DEDAO_LIVE.query}`);
  await clipStatus.filter({ hasText: '还没开播' }).waitFor({ timeout: 10000 });
  const ddTitle = async () => ((await panel.getByTestId('clip-title').textContent()) ?? '').trim();
  check((await ddTitle()) === DEDAO_LIVE.title && (await panel.getByTestId('clip-start').count()) === 0, `直播间没开播：认得出是哪一场（"${await ddTitle()}"，读的是这场自己的标题行，页面标题只有站名），不能录的原因写的是还没开播`);
  const ddWent = /** @type {{ duration: string, blob: boolean }} */ (await dd.evaluate(() => /** @type {any} */ (window).__goLive()));
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  const ddPosition = await xPosition();
  const ddNote = (await panel.getByTestId('clip-no-burn').textContent()) ?? '';
  check(
    ddWent.duration === 'Infinity' && ddWent.blob && !ddPosition.includes('/') && ((await panel.getByTestId('clip-tab').locator('dt').first().textContent()) ?? '') === '节目' && ddNote.includes('回放') && ddNote.includes('DRM') && ddNote.includes('认不出'),
    `开播：时长是 ${ddWent.duration}，位置只写放到哪（${ddPosition.trim()}）；界面写明回放和视频课加密、录不了，广告认不出`,
  );
  await panel.getByTestId('clip-mode-range').click();
  await panel.getByTestId('clip-start-at').fill('0:00.5');
  await panel.getByTestId('clip-end-at').fill('0:02');
  const [ddRangeDl] = await Promise.all([dd.waitForEvent('download', { timeout: 20000 }), panel.getByTestId('clip-start').click()]);
  await panel.getByTestId('clip-ready').filter({ hasText: '已录到终点' }).waitFor({ timeout: 5000 });
  check(/跨年演讲_00m00s-00m02s\.(mp4|webm)$/.test(ddRangeDl.suggestedFilename()), `按时间段截取不因为时长未知卡住：${ddRangeDl.suggestedFilename()}`);
  await panel.getByRole('button', { name: '释放内存' }).click();

  console.log('\n[得到：播放 / 暂停、Capture；自由录制到直播结束、播放器换成回放为止；片段记进清单]');
  await playPauseWorks(dd, 'window.__main()', '得到');
  await dd.evaluate(() => /** @type {any} */ (window).__main().play());
  const ddShot = await capture();
  const ddPng = await readPng(/** @type {string} */ (await ddShot.path()), dd);
  check(ddPng.width === 640 && ddPng.height === 360 && ddPng.left[0] > 150 && ddPng.right[2] > 150, `Capture 截的是直播这一帧，按视频的真实尺寸：${ddShot.suggestedFilename()}（${ddPng.width}×${ddPng.height}）`);
  await panel.getByRole('radio', { name: '自由录制' }).click();
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await dd.waitForTimeout(2500);
  const [ddDl] = await Promise.all([dd.waitForEvent('download', { timeout: 10000 }), dd.evaluate(() => /** @type {any} */ (window).__endLive())]);
  await panel.getByTestId('clip-ready').filter({ hasText: '例如直播结束、转成回放' }).waitFor({ timeout: 5000 });
  const ddClip = await analyzeClip(dd, /** @type {string} */ (await ddDl.path()));
  await panel.getByTestId('clip-log').filter({ hasText: ddDl.suggestedFilename() }).waitFor({ timeout: 5000 });
  const ddLog = (await clipLog())[0];
  check(ddClip.duration > 1.5 && ddClip.rms > 0.02, `直播结束、播放器换成回放：这一段到此为止并保存（${ddClip.duration.toFixed(1)} 秒，有声音），写明原因`);
  check(
    ddLog?.site === 'dedao' && ddLog.videoId === DEDAO_LIVE.id && ddLog.title === DEDAO_LIVE.title && ddLog.url === `${MOCK}/dedao/live/detail?id=${DEDAO_LIVE.id}` && ((await panel.getByTestId('clip-log').textContent()) ?? '').includes('得到 · '),
    `"最近录过的片段"标出得到；链接只留直播 ID，来源标记去掉：${ddLog?.url}`,
  );
  await panel.getByRole('button', { name: '释放内存' }).click();

  console.log('\n[得到：快进 / 后退；加密的回放录不了、截不了，说明原因]');
  await ddGo(`/dedao/live/detail?id=${DEDAO_REPLAY.id}`);
  await panel.getByTestId('clip-title').filter({ hasText: '何刚老师' }).waitFor({ timeout: 10000 });
  await dd.evaluate(() => {
    const v = /** @type {any} */ (window).__main();
    v.pause();
    v.currentTime = 12;
  });
  await dd.waitForFunction(() => !(/** @type {any} */ (window).__main().seeking), null, { timeout: 5000 });
  await panel.getByTestId('clip-jump-step').selectOption('5');
  await panel.getByTestId('clip-jump-back').click();
  await dd.waitForFunction(() => Math.abs(/** @type {any} */ (window).__main().currentTime - 7) < 0.1, null, { timeout: 5000 });
  await panel.getByTestId('clip-jump-forward').click();
  await dd.waitForFunction(() => Math.abs(/** @type {any} */ (window).__main().currentTime - 12) < 0.1, null, { timeout: 5000 });
  check((await dd.evaluate(() => /** @type {any} */ (window).__main().paused)) === true, '后退 5 秒、前进 5 秒：跳的是主播放器，停着的还停着');
  await panel.getByTestId('clip-jump-step').selectOption('60');
  const ddProtected = await dd.evaluate(() => /** @type {any} */ (window).__protect());
  const ddSeq = await captureSeq();
  await panel.getByTestId('clip-capture').click();
  await panel.getByRole('alert').filter({ hasText: '浏览器不允许截图' }).waitFor({ timeout: 5000 });
  await panel.getByTestId('clip-start').click();
  await panel.getByRole('alert').filter({ hasText: '浏览器不允许录制' }).waitFor({ timeout: 5000 });
  check(
    ddProtected === true && (await captureSeq()) === ddSeq && (await panel.getByTestId('clip-live').count()) === 0 && ((await panel.locator('.clips').textContent()) ?? '').includes('直播回放和视频课'),
    '加密的回放：不截图、不让开始录制，写明得到的回放和视频课都带保护、不绕过',
  );

  console.log('\n[得到：课节页认得出这一讲；换到下一讲（不重新加载）时这一段自动结束；只有音频的一讲照实说]');
  await ddGo(`/dedao/course/article?id=${DEDAO_LESSON1.id}`);
  await panel.getByTestId('clip-title').filter({ hasText: DEDAO_LESSON1.title }).waitFor({ timeout: 10000 });
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await dd.waitForTimeout(1500);
  const [ddSwitchDl] = await Promise.all([dd.waitForEvent('download', { timeout: 10000 }), dd.evaluate(() => /** @type {any} */ (window).__nextLesson())]);
  await panel.getByTestId('clip-ready').filter({ hasText: '切到了别的视频' }).waitFor({ timeout: 5000 });
  await panel.getByTestId('clip-log').filter({ hasText: ddSwitchDl.suggestedFilename() }).waitFor({ timeout: 5000 });
  check((await clipLog())[0]?.videoId === DEDAO_LESSON1.id && ddSwitchDl.suggestedFilename().startsWith('公元1000年'), `换到下一讲时自动结束并保存，记在开录时那一讲名下：${ddSwitchDl.suggestedFilename()}`);
  await panel.getByTestId('clip-title').filter({ hasText: DEDAO_LESSON2.title }).waitFor({ timeout: 10000 });
  await panel.getByRole('button', { name: '释放内存' }).click();
  await ddGo(`/dedao/course/article?id=${DEDAO_AUDIO_LESSON.id}`);
  await clipStatus.filter({ hasText: '只有音频或文稿' }).waitFor({ timeout: 10000 });
  check((await panel.getByTestId('clip-start').count()) === 0, '只有音频和文稿的一讲：写明没有画面可录');
  ddClicked += await ddClicks();
  check(ddClicked === 0, '全程没有点到得到自己的任何东西');
  const ddPageReqs = requests.slice(ddReqStart).filter((r) => String(r.headers.referer ?? '').startsWith(`${MOCK}/dedao/`));
  check(
    ddPageReqs.every((r) => r.method === 'GET' && (r.path.startsWith('/dedao/') || r.path === '/favicon.ico')),
    `得到页面上 TubeMuse 没有发出任何请求（只有页面自己取的视频）${ddPageReqs.length ? `：${[...new Set(ddPageReqs.map((r) => r.path))].join(', ')}` : ''}`,
  );
  await dd.close();
  await panel.bringToFront();

  // ───────────────────────── YouTube Shorts：片段录制 ─────────────────────────
  // 放在最后：Capture 的序号接着前面各站往下排
  console.log('\n[YouTube Shorts：录的是 Shorts 播放器里的视频（页面上藏着的播放页播放器不算）；放完一遍就结束，不把第二遍录进去]');
  const shortsReqStart = requests.length;
  const [shorts] = await Promise.all([context.waitForEvent('page'), panel.evaluate((url) => /** @type {any} */ (globalThis).chrome.tabs.create({ url, active: true }), `${MOCK}/shorts/${SHORT_A.id}`)]);
  shorts.on('pageerror', (e) => consoleErrors.push(`shorts pageerror: ${e.message}`));
  shorts.on('console', (m) => m.type() === 'error' && consoleErrors.push(`shorts: ${m.text()}`));
  await shorts.waitForLoadState('domcontentloaded');
  await shorts.evaluate(() => Promise.all([/** @type {any} */ (window).__staleReady, /** @type {any} */ (window).__shortReady]));
  /** 对 Shorts 播放器里的视频（v）、藏着的播放页播放器里的视频（stale）做点什么 */
  const onShort = (/** @type {string} */ code) =>
    shorts.evaluate(`(() => { const v = document.querySelector('#shorts-player video'); const stale = document.querySelector('#movie_player video'); ${code} })()`);
  await onShort('v.currentTime = 3; return v.play();');
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 10000 });
  // 总时长是 Shorts 的 7 秒；选成藏着的播放页播放器的话是 20 秒、停在第 9 秒
  await panel.getByTestId('clip-position').filter({ hasText: / 0:07$/ }).waitFor({ timeout: 5000 });
  const staleState = /** @type {{ hidden: boolean, paused: boolean, at: number }} */ (await onShort('return { hidden: stale.getBoundingClientRect().width === 0, paused: stale.paused, at: stale.currentTime };'));
  check(
    staleState.hidden && staleState.paused && Math.round(staleState.at) === 9 && ((await panel.getByTestId('clip-position').textContent()) ?? '').endsWith(' 0:07'),
    `Shorts 页面上不再说"Shorts 暂不支持录制"；选中的是 Shorts 播放器（7 秒），不是页面上藏着的播放页播放器（${SHORTS_STALE_WATCH_SECONDS} 秒、停在第 9 秒）`,
  );
  check(((await panel.getByTestId('clip-title').textContent()) ?? '') === SHORT_A.title, `标题来自页面标题（去掉通知数和" - YouTube"）：${(await panel.getByTestId('clip-title').textContent()) ?? ''}`);
  check(
    ((await panel.getByTestId('clip-shorts-note').textContent()) ?? '').includes('从头再放') &&
      ((await panel.getByTestId('clip-burn').locator('xpath=..').textContent()) ?? '').includes('Shorts 播放器') &&
      (await panel.getByTestId('clip-capture').count()) === 1,
    '界面写明 Shorts 放完一遍就结束；字幕烧录读的是 Shorts 播放器里的原生字幕；有 Capture',
  );
  await playPauseWorks(shorts, `document.querySelector('#shorts-player video')`, 'YouTube Shorts');
  const shortsAppHtml = () => shorts.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('app')).outerHTML);
  // 先停在第 3 秒，等录制准备好了（"视频已暂停"）再放：开始录制要等浏览器的声音处理启动（最多 CLIPS.audioResumeMs），
  // 边放边点"开始"的话，慢的机器上开头会被吃掉一两秒，录下的长度就看运气了（2026-11-13 Windows CI 上出现过只录到 2 秒）
  await onShort('v.pause(); v.currentTime = 3;');
  await shorts.waitForFunction(() => { const v = /** @type {HTMLVideoElement} */ (document.querySelector('#shorts-player video')); return v.paused && !v.seeking && Math.abs(v.currentTime - 3) < 0.05; }, null, { timeout: 5000 });
  const shortsHtmlBefore = await shortsAppHtml();
  // 不点停止：Shorts 放到结尾自己跳回开头时，这一段自动结束并保存
  const [loopDl] = await Promise.all([
    shorts.waitForEvent('download', { timeout: 20000 }),
    (async () => {
      await panel.getByTestId('clip-start').click();
      await clipStatus.filter({ hasText: '视频已暂停' }).waitFor({ timeout: 10000 });
      await onShort('return v.play();');
    })(),
  ]);
  const loopName = loopDl.suggestedFilename();
  check(loopName.startsWith(`${SHORT_A.title}_00m0`) && /_00m0[3-4]s-00m0[6-7]s\.(mp4|webm)$/.test(loopName), `Shorts 放到结尾跳回开头时自动结束并保存，文件名用标题与起止时间：${loopName}`);
  await panel.getByTestId('clip-ready').filter({ hasText: '视频播完了' }).waitFor({ timeout: 5000 });
  const loopClip = await analyzeClip(shorts, /** @type {string} */ (await loopDl.path()));
  check(
    container(loopClip.head) === loopName.split('.').pop() && loopClip.duration > 2.5 && loopClip.duration < 5.2 && loopClip.rms > 0.02,
    `只录了这一遍（${loopClip.duration.toFixed(1)} 秒，从 3 秒放到 7 秒），有声音（响度 ${loopClip.rms.toFixed(3)}）`,
  );
  await panel.getByTestId('clip-log').filter({ hasText: loopName }).waitFor({ timeout: 5000 });
  const shortsLog = (await clipLog())[0];
  check(
    !shortsLog?.site && shortsLog?.videoId === SHORT_A.id && shortsLog.title === SHORT_A.title && shortsLog.fileName === loopName && shortsLog.mode === 'free',
    '"最近录过的片段"记成 YouTube 的视频（Shorts 的 ID），点标题用 watch?v=…&t=… 回到这一段',
  );
  check((await shortsAppHtml()) === shortsHtmlBefore && (await shorts.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '录制没有往页面里加任何元素，没有点到 YouTube 自己的任何东西');
  await panel.getByRole('button', { name: '释放内存' }).click();

  console.log('\n[YouTube Shorts：按时间段截取，终点就在结尾 → 放完这一遍就停，不从头再录一遍]');
  await panel.getByTestId('clip-mode-range').click();
  await panel.getByTestId('clip-start-at').fill('0:05');
  await panel.getByTestId('clip-end-at').fill('0:07');
  const [shortsRangeDl] = await Promise.all([shorts.waitForEvent('download', { timeout: 20000 }), panel.getByTestId('clip-start').click()]);
  const shortsRangeName = shortsRangeDl.suggestedFilename();
  const shortsRange = await analyzeClip(shorts, /** @type {string} */ (await shortsRangeDl.path()));
  await panel.getByTestId('clip-ready').filter({ hasText: '已录到终点' }).waitFor({ timeout: 5000 });
  check(
    /_00m05s-00m07s\.(mp4|webm)$/.test(shortsRangeName) && shortsRange.duration > 1.2 && shortsRange.duration < 3.2 && shortsRange.rms > 0.02,
    `跳到起点录到结尾，跳回开头时就停：${shortsRangeName}（${shortsRange.duration.toFixed(1)} 秒）`,
  );
  await panel.getByRole('button', { name: '释放内存' }).click();
  await panel.getByRole('radio', { name: '自由录制' }).click();

  console.log('\n[YouTube Shorts：Shorts 播放器播广告时自动暂停（藏着的播放页播放器不算）；划到下一条时这一段结束并保存]');
  await onShort('v.currentTime = 0.5; return v.play();');
  await panel.getByTestId('clip-start').click();
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 10000 });
  await shorts.waitForTimeout(800);
  await shorts.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('movie_player')).classList.add('ad-showing'));
  await shorts.waitForTimeout(500);
  check(((await clipStatus.textContent()) ?? '').includes('正在录制'), '藏着的播放页播放器带上"广告中"的标记：不是正在看的那个，照常录');
  await shorts.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('shorts-player')).classList.add('ad-showing'));
  await clipStatus.filter({ hasText: '广告中' }).waitFor({ timeout: 5000 });
  check(true, 'Shorts 播放器播广告（带 ad-showing）时自动暂停');
  await shorts.evaluate(() => {
    /** @type {HTMLElement} */ (document.getElementById('shorts-player')).classList.remove('ad-showing');
    /** @type {HTMLElement} */ (document.getElementById('movie_player')).classList.remove('ad-showing');
  });
  await clipStatus.filter({ hasText: '正在录制' }).waitFor({ timeout: 5000 });
  const [swipeDl] = await Promise.all([
    shorts.waitForEvent('download', { timeout: 10000 }),
    shorts.evaluate((s) => /** @type {any} */ (window).__nextShort(s.id, s.docTitle, s.seconds), SHORT_B),
  ]);
  check(swipeDl.suggestedFilename().startsWith(`${SHORT_A.title}_00m0`), `划到下一条 Short（网址换了、播放器还是同一个）时自动结束这一段并保存：${swipeDl.suggestedFilename()}`);
  await panel.getByTestId('clip-ready').filter({ hasText: '切到了别的视频' }).waitFor({ timeout: 5000 });
  await panel.getByTestId('clip-log').filter({ hasText: swipeDl.suggestedFilename() }).waitFor({ timeout: 5000 });
  check((await clipLog())[0]?.videoId === SHORT_A.id, '这一段记在开录时的那条 Short 名下');
  await panel.getByTestId('clip-title').filter({ hasText: SHORT_B.title }).waitFor({ timeout: 10000 });
  await panel.getByTestId('clip-position').filter({ hasText: / 0:12$/ }).waitFor({ timeout: 5000 });
  check(true, `侧边栏跟上下一条：${(await panel.getByTestId('clip-title').textContent()) ?? ''}`);
  await panel.getByRole('button', { name: '释放内存' }).click();

  console.log('\n[YouTube Shorts：Capture → 按视频的真实尺寸（竖屏）存 PNG]');
  await useFramedVideo(shorts, '#shorts-player video');
  await clipStatus.filter({ hasText: '可以开始录制' }).waitFor({ timeout: 5000 });
  const shortsSeqBefore = await captureSeq();
  const shortsShot = await capture();
  const shortsShotName = shortsShot.suggestedFilename();
  const shortsPng = await readPng(/** @type {string} */ (await shortsShot.path()), shorts);
  check(
    shortsShotName.startsWith(`${SHORT_B.title}_00-00-0`) &&
      shortsShotName.endsWith(`_original_${String(shortsSeqBefore + 1).padStart(5, '0')}.png`) &&
      shortsPng.width === 720 &&
      shortsPng.height === 1280 &&
      shortsPng.left[0] > 150 &&
      shortsPng.right[2] > 150,
    `Capture：截的是 Shorts 播放器这一帧，按视频的真实尺寸存：${shortsShotName}（${shortsPng.width}×${shortsPng.height}）`,
  );
  check((await shorts.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '全程没有点到 YouTube 自己的任何东西');
  const shortsPageReqs = requests.slice(shortsReqStart).filter((r) => String(r.headers.referer ?? '').startsWith(`${MOCK}/shorts/`));
  check(
    shortsPageReqs.every((r) => r.method === 'GET' && (r.path.startsWith('/shorts-media/') || r.path === '/favicon.ico')),
    `Shorts 页面上 TubeMuse 没有发出任何请求（只有页面自己取的视频）${shortsPageReqs.length ? `：${[...new Set(shortsPageReqs.map((r) => r.path))].join(', ')}` : ''}`,
  );
  await shorts.close();
  await panel.bringToFront();
}
