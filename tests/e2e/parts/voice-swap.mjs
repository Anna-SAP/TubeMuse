// @ts-check
// 换声（DECISIONS §103）：在真的 Chromium 里把"登记说话人 → 开启 → 黑名单里的人被换、别人不变 → 暂停 / 拖动后画面和声音仍然对得上 → 关闭立刻回到原声"跑一遍。
// 伴随服务是仿的（tests/e2e/voice-companion-mock.mjs）："说话人"是单音，440 Hz 的是要拉黑的人，880 Hz 的是别人，换出来是 1320 Hz（另一个替换音 1760 Hz）。
// 片源 tests/fixtures/voice-swap.webm：0–8 秒 440，8–16 秒 880，16–24 秒 440；画面是随时间变亮的灰（亮度 = 时间），用来量画面晚了多少。
// 实际出去的声音由 e2e 构建里的测量口写在页面根元素的 data-voice-probe 上（正式版没有这段代码）。
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, MOCK, shots } from '../harness.mjs';
import { VOICE_SWAP_VIDEO, VOICE_SWAP_VOICES, VOICE_TURNS_VIDEO } from '../voice-companion-mock.mjs';

const DELAY = 3;
const near = (/** @type {number} */ a, /** @type {number} */ b, tol = 30) => Math.abs(a - b) <= tol;

/** @param {import('../harness.mjs').Harness} t */
export async function voiceSwap(t) {
  const { context, requests, consoleErrors } = t;
  const panel = await t.openPanel();
  const reqStart = requests.length;
  const voiceRequests = () => requests.slice(reqStart).filter((r) => r.path.startsWith('/voice/'));
  const mode = (/** @type {string} */ m) => fetch(`${MOCK}/e2e/voice-mode?mode=${m}`).then((r) => r.ok);
  const stored = () => panel.evaluate(async () => /** @type {any} */ ((await /** @type {any} */ (globalThis).chrome.storage.local.get('voiceSwap')).voiceSwap ?? { speakers: [] }));
  const status = () => panel.getByTestId('voice-status');
  const statusText = async () => (await status().textContent()) ?? '';

  // ───────────────────────── 换声 ─────────────────────────
  console.log('\n[换声：侧边栏「换声」页——伴随服务没启动时明说怎么启动；启动了列出替换音；黑名单空着时不能开]');
  await panel.bringToFront();
  await mode('down');
  await panel.getByRole('tab', { name: '换声', exact: true }).click();
  await panel.getByTestId('voice-swap-view').waitFor({ timeout: 5000 });
  await panel.locator('[data-testid="voice-companion"][data-state="down"]').waitFor({ timeout: 8000 });
  const downText = (await panel.getByTestId('voice-swap-view').textContent()) ?? '';
  check(downText.includes('没有启动') && downText.includes('python3 companion/run.py') && downText.includes('原声'), '伴随服务没启动：明说没启动、怎么启动（python3 companion/run.py），视频照常放原声');
  check(await panel.getByTestId('voice-sample-start').isDisabled(), '伴随服务没启动时不能采样');
  await mode('ok');
  await panel.locator('[data-testid="voice-companion"][data-state="ok"]').waitFor({ timeout: 8000 });
  check(((await panel.getByTestId('voice-companion').textContent()) ?? '').includes(`${Object.keys(VOICE_SWAP_VOICES).length} 个替换音`), '伴随服务就绪：列出有几个替换音，说明声音只在这台电脑上处理');
  check(((await panel.getByTestId('voice-empty').textContent()) ?? '').includes('黑名单是空的'), '黑名单空着：提示先登记');

  console.log('\n[换声：打开视频 → 从当前视频采样 → 伴随服务算出声纹 → 试听替换音 → 加入黑名单（样本不存）]');
  const watchUrl = `${MOCK}/watch?v=${VOICE_SWAP_VIDEO.id}`;
  const [page] = await Promise.all([context.waitForEvent('page'), panel.evaluate((url) => /** @type {any} */ (globalThis).chrome.tabs.create({ url, active: true }), watchUrl)]);
  page.on('pageerror', (e) => consoleErrors.push(`voice-swap pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(`voice-swap: ${m.text()}`));
  /** 视频页自己发出的请求（应当只有页面和片源） @type {string[]} */
  const pageRequests = [];
  page.on('request', (r) => pageRequests.push(r.url()));
  await page.waitForLoadState();
  await page.setViewportSize({ width: 800, height: 500 });
  await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 3, null, { timeout: 30000 });
  await status().filter({ hasText: '先在下面登记一个说话人' }).waitFor({ timeout: 8000 });
  check(await panel.getByTestId('voice-toggle').isDisabled(), '黑名单空着时"开启换声"按不了，旁边说明先登记');

  // 像用户那样：让视频停在"这个人"说话的那一段反复放（片源里他只连续说 8 秒），采够十几秒
  await page.evaluate(() => {
    const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
    /** @type {any} */ (window).__loop = setInterval(() => {
      if (v.currentTime > 7) v.currentTime = 0.3;
    }, 100);
    return v.play();
  });
  const enrollStarted = Date.now();
  await panel.getByTestId('voice-sample-start').click();
  await panel.getByTestId('voice-sample-progress').waitFor({ timeout: 8000 });
  check(await panel.getByTestId('voice-sample-stop').isDisabled(), '采样中：不够最短时长时"够了，用这段"按不了');
  await panel.getByTestId('voice-sample-stop').and(panel.locator(':enabled')).waitFor({ timeout: 30000 });
  await panel.getByTestId('voice-sample-stop').click();
  await panel.getByTestId('voice-enrolled').waitFor({ timeout: 10000 });
  const enrolledText = (await panel.getByTestId('voice-enrolled').textContent()) ?? '';
  check(enrolledText.includes('有效说话') && (await panel.getByTestId('voice-self').textContent()) === '0.90' && enrolledText.includes('合成音色'), `样本交给伴随服务算出声纹，显示有效说话秒数和样本一致性；说明替换音都是合成音色（${enrolledText.slice(0, 50)}…）`);
  check(await panel.getByTestId('voice-add').isDisabled(), '没起名字时不能加入黑名单');
  await panel.getByTestId('voice-name').fill('梁文道');
  await panel.getByTestId('voice-voice').selectOption('zh');
  const convertsBefore = voiceRequests().filter((r) => r.path === '/voice/v1/convert').length;
  await panel.getByTestId('voice-preview').click();
  await panel.getByTestId('voice-preview').filter({ hasText: '停' }).waitFor({ timeout: 8000 });
  const preview = voiceRequests().filter((r) => r.path === '/voice/v1/convert')[convertsBefore];
  const previewBody = preview ? JSON.parse(preview.body) : {};
  check(previewBody.voice === 'zh' && previewBody.keepStart === 0 && previewBody.keepLen % 256 === 0 && previewBody.keepLen > 22050 * 3 && Array.isArray(previewBody.tone), `试听替换音：把样本里的一小段（${(previewBody.keepLen / 22050).toFixed(1)} 秒）交给伴随服务换成所选的音色`);
  await panel.getByTestId('voice-preview').click();
  await panel.getByTestId('voice-add').click();
  await panel.getByTestId('voice-added').waitFor({ timeout: 5000 });
  const enrollSec = (Date.now() - enrollStarted) / 1000;
  check(enrollSec < 60, `从点"开始采样"到加入黑名单用了 ${enrollSec.toFixed(0)} 秒（验收：1 分钟内）`);
  await page.evaluate(() => clearInterval(/** @type {any} */ (window).__loop));
  const saved = await stored();
  const sp = saved.speakers[0] ?? {};
  check(
    saved.speakers.length === 1 && sp.name === '梁文道' && sp.voice === 'zh' && sp.enabled === true && near(sp.embedding[0] * 1000, VOICE_SWAP_VIDEO.speakerHz, 8) && sp.embedding.length === 192 && sp.tone.length === 256,
    `黑名单里存了这个人：名字、替换音、声纹向量（192 维）和音色向量（256 维）；"声纹"认的是 ${Math.round(sp.embedding[0] * 1000)} Hz`,
  );
  const everything = JSON.stringify(await panel.evaluate(() => /** @type {any} */ (globalThis).chrome.storage.local.get(null)));
  check(JSON.stringify(saved).length < 20000 && !/"pcm"/.test(everything), `本机存储里没有任何录音：黑名单总共 ${JSON.stringify(saved).length} 字节，只有向量`);
  check((await panel.getByTestId('voice-speaker-name').textContent()) === '梁文道' && (await panel.getByTestId('voice-speaker-voice').inputValue()) === 'zh', '黑名单列表里显示这个人和 TA 的替换音');
  const enrollReq = voiceRequests().find((r) => r.path === '/voice/v1/enroll');
  check(!!enrollReq && Object.keys(JSON.parse(enrollReq.body)).join() === 'pcm', '登记时只把样本的声音发给伴随服务（没有名字、网址等别的东西）');

  console.log(`\n[换声：把延后调成 ${DELAY} 秒 → 开启 → 头 ${DELAY} 秒是缓冲（没有声音、画面停着）→ 黑名单里的人被换成替换音，别人的声音不变]`);
  await panel.getByTestId('voice-settings').locator('summary').click();
  await panel.getByTestId('voice-delay').selectOption(String(DELAY));
  await page.evaluate(() => {
    const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
    v.pause();
    v.currentTime = 0;
  });
  await page.waitForFunction(() => !(/** @type {HTMLVideoElement} */ (document.querySelector('video')).seeking));
  await page.bringToFront();
  await page.evaluate(() => /** @type {HTMLVideoElement} */ (document.querySelector('video')).play());
  await panel.getByTestId('voice-toggle').click();
  await panel.locator('[data-testid="voice-status"][data-phase="on"]').waitFor({ timeout: 10000 });
  check((await statusText()).includes('缓冲') && (await statusText()).includes(`${DELAY} 秒`), `开启后先缓冲：状态写明画面和声音一起延后 ${DELAY} 秒`);

  /** 测量口的记录：[音频时钟, 视频位置, 主频 Hz, 响度] @returns {Promise<[number, number, number, number][]>} */
  const probe = () => page.evaluate(() => JSON.parse(document.documentElement.getAttribute('data-voice-probe') ?? '[]'));
  /** 画面：延后的画布上是第几秒的画面、视频本身此刻是第几秒（都从灰度读出来） */
  const picture = () =>
    page.evaluate((seconds) => {
      const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
      const c = /** @type {HTMLCanvasElement | null} */ (document.querySelector('canvas[data-tubemuse="voice-swap"]'));
      if (!c) return undefined;
      const probe = document.createElement('canvas');
      probe.width = 8;
      probe.height = 8;
      const g = /** @type {CanvasRenderingContext2D} */ (probe.getContext('2d', { willReadFrequently: true }));
      const gray = (/** @type {CanvasImageSource} */ src, /** @type {number} */ w, /** @type {number} */ h) => {
        // 取画面中间偏下的一小块（左上角可能有"换声 · 谁"的角标）
        g.drawImage(src, w * 0.45, h * 0.6, w * 0.1, h * 0.1, 0, 0, 8, 8);
        const d = g.getImageData(0, 0, 8, 8).data;
        let sum = 0;
        for (let i = 0; i < d.length; i += 4) sum += /** @type {number} */ (d[i]);
        return sum / (d.length / 4);
      };
      const cs = getComputedStyle(c);
      const corner = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d')).getImageData(12, 14, 1, 1).data;
      return {
        // 片源的亮度 = 16 + 219 × 时间 ÷ 总长
        shown: ((gray(c, c.width, c.height) - 16) / 219) * seconds,
        live: ((gray(v, v.videoWidth, v.videoHeight) - 16) / 219) * seconds,
        at: v.currentTime,
        box: [c.offsetLeft, c.offsetTop, c.offsetWidth, c.offsetHeight, v.offsetLeft, v.offsetTop, v.offsetWidth, v.offsetHeight],
        pointer: cs.pointerEvents,
        after: c.previousElementSibling === v,
        corner: /** @type {number} */ (corner[0]),
        size: [c.width, c.height],
      };
    }, VOICE_SWAP_VIDEO.seconds);
  /** 测量记录最多留 45 秒，所以"从现在起"用音频时钟记，不用条数 */
  const mark = async () => (await probe()).at(-1)?.[0] ?? 0;
  const since = async (/** @type {number} */ m) => (await probe()).filter((e) => e[0] > m);
  /** 页面这边的状态（侧边栏每秒问一次的那个） @returns {Promise<any>} */
  const tabState = (id = VOICE_SWAP_VIDEO.id) =>
    panel.evaluate(async (vid) => {
      const c = /** @type {any} */ (globalThis).chrome;
      const [tab] = (await c.tabs.query({ url: `*://*/watch?v=${vid}` })) ?? [];
      return c.tabs.sendMessage(tab.id, { type: 'voice-swap:get-state' });
    }, id);
  const videoAt = () => page.evaluate(() => /** @type {HTMLVideoElement} */ (document.querySelector('video')).currentTime);
  const until = (/** @type {number} */ sec) => page.waitForFunction((s) => /** @type {HTMLVideoElement} */ (document.querySelector('video')).currentTime >= s, sec, { timeout: 40000 });

  const onAt = await videoAt();
  await until(onAt + 1);
  const p0 = await picture();
  await until(onAt + 1.6);
  const p0b = await picture();
  await until(onAt + DELAY - 0.3);
  const early = (await probe()).filter((e) => e[1] > onAt + 0.2 && e[1] < onAt + DELAY - 0.5);
  check(!!p0 && p0.after && p0.pointer === 'none' && p0.box.slice(0, 4).join() === p0.box.slice(4).join(), '延后的画面是一张紧跟在 <video> 后面、和它一样大的画布，不挡点击（pointer-events: none）');
  check(early.length > 5 && early.every((e) => e[3] < 0.01), `缓冲的头 ${DELAY} 秒没有声音出去（${early.length} 次测量，最大响度 ${Math.max(0, ...early.map((e) => e[3])).toFixed(4)}）：声音确实被延后了`);
  check(!!p0 && !!p0b && p0.shown < p0.at - 0.5 && Math.abs(p0.shown - p0b.shown) < 0.1, `缓冲时画面停在开启那一刻（画布上一直是第 ${p0?.shown.toFixed(1)} 秒的画面，视频本身已到第 ${p0b?.at.toFixed(1)} 秒）`);

  await until(11.5);
  const p1 = await picture();
  const log1 = await probe();
  writeFileSync(join(shots, 'voice-probe-1.json'), JSON.stringify(log1));
  /** 这时听到的是片源的第几秒 */
  const heard = (/** @type {[number, number, number, number]} */ e) => e[1] - DELAY;
  const part1 = log1.filter((e) => heard(e) > 2.2 && heard(e) < 5.8);
  const swapped1 = part1.filter((e) => near(e[2], VOICE_SWAP_VOICES.zh?.hz ?? 0));
  check(part1.length > 30 && swapped1.length >= part1.length * 0.95, `黑名单里的人说话时（片源 2–6 秒），出去的是替换音 ${VOICE_SWAP_VOICES.zh?.hz} Hz：${swapped1.length}/${part1.length} 次测量`);
  check(part1.every((e) => !near(e[2], VOICE_SWAP_VIDEO.speakerHz)), '这一段里听不到他原来的声音（440 Hz 一次都没出现）');
  const firstSound = log1.find((e) => e[3] > 0.05);
  const firstLeak = log1.filter((e) => e[1] < onAt + DELAY + 1.5 && e[3] > 0.1 && near(e[2], VOICE_SWAP_VIDEO.speakerHz));
  check(!!firstSound && firstLeak.length === 0, `缓冲完出来的第一声就是替换音（第一块开始之前的零点几秒不出声，不漏原音色）`);
  check(part1.every((e) => e[3] > 0.15 && e[3] < 0.27), `替换音的响度和原声一样（原声约 0.21；测到 ${Math.min(...part1.map((e) => e[3])).toFixed(2)}–${Math.max(...part1.map((e) => e[3])).toFixed(2)}）`);
  // 别人开口的那一刻（片源第 8 秒）在出去的声音里出现在视频走到第几秒 → 声音实际晚了多少
  const onset = log1.find((e) => e[1] > DELAY + 6 && near(e[2], VOICE_SWAP_VIDEO.otherHz));
  const audioDelay1 = onset ? onset[1] - (VOICE_SWAP_VIDEO.switchAt[0] ?? 0) : NaN;
  check(Math.abs(audioDelay1 - DELAY) < 0.3, `声音实际晚了 ${audioDelay1.toFixed(2)} 秒（设的是 ${DELAY} 秒）`);
  const pictureDelay1 = p1 ? p1.live - p1.shown : NaN;
  check(Math.abs(pictureDelay1 - DELAY) < 0.45, `画面实际晚了 ${pictureDelay1.toFixed(2)} 秒（画布上是第 ${p1?.shown.toFixed(1)} 秒，视频本身在第 ${p1?.live.toFixed(1)} 秒）`);
  check(Math.abs(audioDelay1 - pictureDelay1) < 0.6, `画面和声音一起延后：两者只差 ${Math.abs(audioDelay1 - pictureDelay1).toFixed(2)} 秒`);
  await panel.getByTestId('voice-converted').waitFor({ timeout: 5000 });
  const converted1 = Number(await panel.getByTestId('voice-converted').textContent());
  const statsText = (await panel.getByTestId('voice-stats').textContent()) ?? '';
  const avOffset = Number((await panel.getByTestId('voice-av-offset').textContent().catch(() => 'NaN')) ?? 'NaN');
  check(converted1 >= 4 && statsText.includes('最近一块最像 梁文道') && statsText.includes('相似度'), `侧边栏：已经换了 ${converted1} 块；显示最近一块最像谁、相似度多少`);
  check(Math.abs(avOffset) < 250, `侧边栏报告的"画面与声音相差"：${avOffset} ms`);
  const st1 = (await tabState())?.stats ?? {};
  check(st1.gaps === 0 && st1.late === 0, `取声音没有断过（主线程忙时丢的小缺口补上了 ${st1.patches} 个），没有哪一块来不及换`);

  await until(13.6);
  const part2 = (await probe()).filter((e) => heard(e) > 9.8 && heard(e) < 10.6);
  check(part2.length > 8 && part2.every((e) => near(e[2], VOICE_SWAP_VIDEO.otherHz) && e[3] > 0.15), `别人说话时（片源 10 秒前后）声音原样不变（${VOICE_SWAP_VIDEO.otherHz} Hz）：${part2.length} 次测量`);
  check(/现在是原声/.test(await statusText()) && (await panel.getByTestId('voice-swapping').count()) === 0, `别人说话时侧边栏写明现在是原声（${await statusText()}）`);
  await page.screenshot({ path: join(shots, 'voice-swap-page.png') });

  console.log('\n[换声：暂停 → 画面和声音一起停住，继续时接着放；拖动 → 重新缓冲后仍然对得上；界面显示原说话人是谁]');
  await page.evaluate(() => /** @type {HTMLVideoElement} */ (document.querySelector('video')).pause());
  await page.waitForTimeout(400);
  const pausedA = { log: await mark(), pic: await picture() };
  await page.waitForTimeout(1200);
  const pausedB = { log: await mark(), pic: await picture() };
  check(pausedA.log === pausedB.log && Math.abs((pausedA.pic?.shown ?? 0) - (pausedB.pic?.shown ?? 9)) < 0.15, `暂停：声音的钟停住，延后的画面也停在第 ${pausedB.pic?.shown.toFixed(1)} 秒（视频本身停在第 ${pausedB.pic?.at.toFixed(1)} 秒）`);
  await page.evaluate(() => /** @type {HTMLVideoElement} */ (document.querySelector('video')).play());
  await page.waitForTimeout(900);
  const resumed = await since(pausedB.log);
  check(resumed.length > 8 && resumed.every((e) => near(e[2], VOICE_SWAP_VIDEO.otherHz) && e[3] > 0.15), '继续播放：暂停前还没放出来的那几秒接着放（还是别人的原声），没有断、没有跳');

  // 拖到第 14 秒：别人还要说 2 秒，然后黑名单里的人接着说
  await page.evaluate(() => {
    /** @type {HTMLVideoElement} */ (document.querySelector('video')).currentTime = 14;
  });
  await status().filter({ hasText: '缓冲' }).waitFor({ timeout: 5000 });
  const seekMark = await mark();
  await page.waitForTimeout(700);
  const poster = await picture();
  check(!!poster && Math.abs(poster.shown - 14) < 0.5, `拖动后先把新位置的画面摆出来（画布上是第 ${poster?.shown.toFixed(1)} 秒），状态写"正在缓冲"`);
  await until(14 + DELAY + 4.6);
  const log2 = await since(seekMark);
  const quiet = log2.filter((e) => e[1] > 14.4 && e[1] < 14 + DELAY - 0.4);
  check(quiet.length > 5 && quiet.every((e) => e[3] < 0.01), `拖动后的头 ${DELAY} 秒没有声音（拖动前排着队的声音都作废了，不会串到新位置上）`);
  // 片源第 16 秒别人说完：出去的声音里 880 Hz 结束的那一刻，视频走到了第几秒
  const lastOther = [...log2].reverse().find((e) => near(e[2], VOICE_SWAP_VIDEO.otherHz) && e[3] > 0.1);
  const audioDelay2 = lastOther ? lastOther[1] - (VOICE_SWAP_VIDEO.switchAt[1] ?? 0) : NaN;
  const p2 = await picture();
  const pictureDelay2 = p2 ? p2.live - p2.shown : NaN;
  check(Math.abs(audioDelay2 - DELAY) < 0.3, `暂停、拖动之后声音晚 ${audioDelay2.toFixed(2)} 秒`);
  check(Math.abs(pictureDelay2 - DELAY) < 0.45 && Math.abs(audioDelay2 - pictureDelay2) < 0.6, `画面晚 ${pictureDelay2.toFixed(2)} 秒：暂停、拖动之后画面和声音只差 ${Math.abs(audioDelay2 - pictureDelay2).toFixed(2)} 秒（验收：不超过 1 秒）`);
  const part3 = log2.filter((e) => heard(e) > 18.2 && heard(e) < 18.55);
  check(part3.length > 3 && part3.every((e) => near(e[2], VOICE_SWAP_VOICES.zh?.hz ?? 0)), `黑名单里的人再开口（片源 18 秒后）又被换成替换音：${part3.length} 次测量`);
  const leak = log2.filter((e) => near(e[2], VOICE_SWAP_VIDEO.speakerHz) && e[3] > 0.1);
  const leakSec = leak.length ? /** @type {number} */ (leak[leak.length - 1]?.[1]) - /** @type {number} */ (leak[0]?.[1]) : 0;
  check(leakSec < 2.1, `说话人交替的那一块拿不准、放的是原声：他的原声漏出来 ${leakSec.toFixed(1)} 秒（宁可漏换，不错换；别人的声音一次都没被换）`);
  await panel.getByTestId('voice-swapping').waitFor({ timeout: 5000 });
  check(((await panel.getByTestId('voice-swapping').textContent()) ?? '').includes('原说话人是 梁文道') && (await statusText()).includes('原说话人是 梁文道'), '正在换声时侧边栏显示"原说话人是 梁文道"');
  const badge = await picture();
  const centerGray = badge ? 16 + (badge.shown / VOICE_SWAP_VIDEO.seconds) * 219 : 0;
  check(!!badge && centerGray > 150 && badge.corner < centerGray * 0.6, `画面左上角有"换声 · 原说话人"的角标（角标处亮度 ${badge?.corner}，画面本身 ${centerGray.toFixed(0)}）`);
  await panel.screenshot({ path: join(shots, 'voice-swap-panel.png'), fullPage: true });

  console.log('\n[换声：关闭 → 立刻回到没延后的原声、画布拿走；换一个替换音；伴随服务中途没了 → 放原声并明说，恢复后接着换]');
  const offAt = await videoAt();
  const offMark = await mark();
  await panel.getByTestId('voice-toggle').click();
  await panel.locator('[data-testid="voice-status"][data-phase="off"]').waitFor({ timeout: 5000 });
  await page.waitForTimeout(500);
  const afterOff = (await since(offMark)).filter((e) => e[1] > offAt + 0.25);
  check(afterOff.length > 3 && afterOff.every((e) => near(e[2], VOICE_SWAP_VIDEO.speakerHz) && e[3] > 0.15), `关闭后 0.3 秒内出去的就是原声（${VOICE_SWAP_VIDEO.speakerHz} Hz，没有延后）：${afterOff.length} 次测量`);
  check((await page.locator('canvas[data-tubemuse="voice-swap"]').count()) === 0 && (await statusText()).includes('照常播放'), '画布拿走了，看到的是视频本身；状态写"视频照常播放"');

  // 换成另一个替换音，从头再放；伴随服务中途"没了"
  await panel.getByTestId('voice-speaker-voice').selectOption('en-us');
  await page.evaluate(() => {
    const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
    v.currentTime = 0;
    return v.play();
  });
  await panel.getByTestId('voice-toggle').click();
  await panel.locator('[data-testid="voice-status"][data-phase="on"]').waitFor({ timeout: 10000 });
  const againMark = await mark();
  await until(DELAY + 3);
  const part4 = (await since(againMark)).filter((e) => heard(e) > 2 && heard(e) < 2.8);
  check(part4.length > 5 && part4.every((e) => near(e[2], VOICE_SWAP_VOICES['en-us']?.hz ?? 0)), `换了替换音之后再开：出去的是新选的那个（${VOICE_SWAP_VOICES['en-us']?.hz} Hz）`);
  await mode('down');
  await status().filter({ hasText: '伴随服务没有应答' }).waitFor({ timeout: 8000 });
  check((await statusText()).includes('现在放的是原声') && (await statusText()).includes('恢复后自动接着换'), `伴随服务中途没了：明说现在放的是原声，恢复后自动接着换（${await statusText()}）`);
  const downMark = await mark();
  await page.waitForTimeout(DELAY * 1000 + 600);
  const whileDown = (await since(downMark)).filter((e) => e[1] > 0).slice(-8);
  check(whileDown.length === 8 && whileDown.every((e) => near(e[2], VOICE_SWAP_VIDEO.speakerHz) || near(e[2], VOICE_SWAP_VIDEO.otherHz)), '伴随服务没了的时候听到的是原声（照样延后着，和画面对得上），不是静音');
  await mode('ok');
  // 后台连续失败后会歇几秒不打扰伴随服务：停在这儿等它歇够，再回到他说话的地方
  await page.evaluate(() => /** @type {HTMLVideoElement} */ (document.querySelector('video')).pause());
  await page.waitForTimeout(5300);
  await page.evaluate(() => {
    const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
    v.currentTime = 16.2;
    return v.play();
  });
  await panel.getByTestId('voice-swapping').waitFor({ timeout: 15000 });
  check(true, '伴随服务恢复后自动接着换（不用重新开）');

  console.log('\n[换声：说话人交替处收边——要换的那一块里夹着别人的零点几秒时，换声只换到停顿为止，别人的话一个字都不换]');
  // 换一个片源：两个人轮流说，换人处都停 0.25 秒；仿伴随服务改成"这一块大半是他就认成他"（真的声纹模型就是这样：夹着别人的零点几秒照样认成他）
  await panel.getByTestId('voice-toggle').click();
  await panel.locator('[data-testid="voice-status"][data-phase="off"]').waitFor({ timeout: 5000 });
  await fetch(`${MOCK}/e2e/voice-mode?scoring=majority`);
  await page.goto(`${MOCK}/watch?v=${VOICE_TURNS_VIDEO.id}`);
  await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 3, null, { timeout: 30000 });
  await page.bringToFront();
  await panel.getByTestId('voice-toggle').and(panel.locator(':enabled')).waitFor({ timeout: 8000 });
  await page.evaluate(() => /** @type {HTMLVideoElement} */ (document.querySelector('video')).play());
  await panel.getByTestId('voice-toggle').click();
  await panel.locator('[data-testid="voice-status"][data-phase="on"]').waitFor({ timeout: 10000 });
  await until(VOICE_TURNS_VIDEO.seconds - 0.4);
  const turnLog = (await probe()).filter((e) => e[3] > 0.05 && heard(e) < VOICE_TURNS_VIDEO.seconds - DELAY - 0.6);
  writeFileSync(join(shots, 'voice-probe-turns.json'), JSON.stringify(turnLog));
  const newHz = VOICE_SWAP_VOICES['en-us']?.hz ?? 0;
  const inside = (/** @type {number[][]} */ segs, /** @type {number} */ t) => segs.some(([a, b]) => t > /** @type {number} */ (a) + 0.15 && t < /** @type {number} */ (b) - 0.15);
  const otherPart = turnLog.filter((e) => inside(VOICE_TURNS_VIDEO.other, heard(e)));
  const wrong = otherPart.filter((e) => !near(e[2], VOICE_SWAP_VIDEO.otherHz));
  check(otherPart.length > 80 && wrong.length === 0, `别人说话的三段里（共 ${otherPart.length} 次测量）出去的全是原声 ${VOICE_SWAP_VIDEO.otherHz} Hz，一次都没被换${wrong.length ? `（不对的：${JSON.stringify(wrong.slice(0, 5))}）` : ''}`);
  const minePart = turnLog.filter((e) => inside(VOICE_TURNS_VIDEO.speaker, heard(e)));
  const mineSwapped = minePart.filter((e) => near(e[2], newHz));
  check(minePart.length > 60 && mineSwapped.length >= minePart.length * 0.45, `黑名单里的人说话的几段里，出去的多数是替换音（${mineSwapped.length}/${minePart.length} 次测量；换人处拿不准的那一块放的是原声）`);
  const turnStats = (await tabState(VOICE_TURNS_VIDEO.id))?.stats ?? {};
  check(turnStats.trims >= 1 && turnStats.converted >= 5, `换人处收了 ${turnStats.trims} 次边（换了 ${turnStats.converted} 块）：停顿另一侧别人的那零点几秒放的是原声`);
  await panel.getByTestId('voice-stats').filter({ hasText: '次边' }).waitFor({ timeout: 5000 });
  check(/说话人交替处收了 \d+ 次边/.test((await panel.getByTestId('voice-stats').textContent()) ?? ''), '侧边栏写明说话人交替处收了几次边');
  await fetch(`${MOCK}/e2e/voice-mode?scoring=strict`);

  console.log('\n[换声：伴随服务没启动时点开启 → 不开，明说，原声照常；黑名单里的人关掉后不换；移除]');
  await panel.getByTestId('voice-toggle').click();
  await panel.locator('[data-testid="voice-status"][data-phase="off"]').waitFor({ timeout: 5000 });
  await mode('down');
  await panel.locator('[data-testid="voice-companion"][data-state="down"]').waitFor({ timeout: 8000 });
  check(await panel.getByTestId('voice-toggle').isDisabled(), '伴随服务没启动：侧边栏上"开启换声"按不了');
  // 绕过按钮直接让页面开（比如按钮状态还没刷新的那一瞬间点了）：页面自己也会先问伴随服务，不在就不开
  const direct = await panel.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const [tab] = await c.tabs.query({ active: true, currentWindow: true });
    return c.tabs.sendMessage(tab.id, { type: 'voice-swap:toggle', on: true });
  });
  check(direct?.phase === 'error' && direct.on === false && /没有开启换声，原声照常播放/.test(direct.status) && /companion\/run\.py/.test(direct.hint ?? ''), `页面这边也把关：${direct?.status}（${direct?.hint}）`);
  await page.evaluate(() => {
    const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
    v.currentTime = 18;
    return v.play();
  });
  await page.waitForTimeout(900);
  const plain = (await probe()).slice(-6);
  check((await page.locator('canvas[data-tubemuse="voice-swap"]').count()) === 0 && plain.every((e) => near(e[2], VOICE_SWAP_VIDEO.speakerHz) && e[3] > 0.15), '没开成：视频照常播放原声（没有延后、没有画布）');
  await page.evaluate(() => /** @type {HTMLVideoElement} */ (document.querySelector('video')).pause());
  await mode('ok');
  await panel.locator('[data-testid="voice-companion"][data-state="ok"]').waitFor({ timeout: 8000 });
  // 用 click 而不是 uncheck：侧边栏每秒重画一次，勾选框是跟着存储走的，点完到存储写完之间重画会让它闪回去一下（uncheck 会把这一闪当成失败）
  await panel.getByTestId('voice-speaker-enabled').click();
  await panel.waitForFunction(async () => (await /** @type {any} */ (globalThis).chrome.storage.local.get('voiceSwap')).voiceSwap?.speakers?.[0]?.enabled === false);
  const allOff = await panel.getByTestId('voice-toggle').and(panel.locator(':disabled')).waitFor({ timeout: 4000 }).then(() => true, () => false);
  check(allOff && (await statusText()).length > 0, '黑名单里的人都关着：不能开启（声纹留着，重新勾上就行）');
  await panel.getByTestId('voice-speaker-remove').click();
  await panel.getByTestId('voice-speaker-remove-yes').click();
  await panel.getByTestId('voice-empty').waitFor({ timeout: 5000 });
  check((await stored()).speakers.length === 0, '移除（二次确认）后黑名单里没有这个人了，声纹一并删除');

  console.log('\n[换声：红线——声音只发往伴随服务；页面脚本自己不发请求；发出去的只有声音和向量]');
  const vr = voiceRequests();
  const scores = vr.filter((r) => r.path === '/voice/v1/score');
  const converts = vr.filter((r) => r.path === '/voice/v1/convert');
  check(scores.length > 20 && converts.length > 8, `一共向伴随服务认人 ${scores.length} 次、换声 ${converts.length} 次、登记 ${vr.filter((r) => r.path === '/voice/v1/enroll').length} 次`);
  check(
    scores.every((r) => Object.keys(JSON.parse(r.body)).sort().join() === 'chunkLen,chunkStart,pcm,speakers') && converts.every((r) => Object.keys(JSON.parse(r.body)).sort().join() === 'keepLen,keepStart,pcm,tone,voice'),
    '认人只发这一块声音和黑名单的声纹；换声只发这一块声音、源音色和替换音的名字——没有网址、标题、名字',
  );
  check(vr.every((r) => !r.headers.cookie && !r.headers.referer && !r.headers.authorization && !r.headers['x-api-key'] && Object.keys(r.query).length === 0), '发给伴随服务的请求不带 Cookie、不带来源页面、不带任何 Key');
  check(vr.every((r) => !r.body.includes('梁文道') && !r.body.includes(VOICE_SWAP_VIDEO.id)), '说话人的名字和视频 ID 从不发给伴随服务');
  const own = pageRequests.filter((u) => !u.startsWith(`${MOCK}/watch`) && !u.startsWith(`${MOCK}/media/`) && !u.startsWith('blob:') && !u.endsWith('/favicon.ico'));
  check(own.length === 0, `视频页自己没有发出别的请求（换声脚本不发网络请求）${own.length ? `：${own.join(', ')}` : ''}`);
  const others = requests.slice(reqStart).filter((r) => !r.path.startsWith('/voice/') && !r.path.startsWith('/e2e/') && /pcm|embedding/.test(r.body));
  check(others.length === 0, '声音和声纹没有发往伴随服务以外的任何地址');
  await page.close();
}
