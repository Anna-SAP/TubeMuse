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
// 浏览器和这个脚本在同一台机器上跑：侧边栏照这台机器的系统写启动命令（DECISIONS §105）。CI 的 e2e 在 Windows 上跑，本机多是 Linux / macOS。
const RUN_CMD = process.platform === 'win32' ? 'py companion\\run.py' : 'python3 companion/run.py';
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
  check(downText.includes('没有启动') && downText.includes(RUN_CMD) && downText.includes('原声'), `伴随服务没启动：明说没启动、怎么启动（${RUN_CMD}），视频照常放原声`);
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
  const offered = await panel.getByTestId('voice-voice').locator('option').evaluateAll((els) => els.map((el) => `${/** @type {HTMLOptionElement} */ (el).value}=${el.textContent}`));
  check(
    offered.join() === Object.entries(VOICE_SWAP_VOICES).map(([id, v]) => `${id}=${v.label}`).join() && offered[0] === 'zh=中文女声' && offered[1] === 'zh-male=中文男声' && (await panel.getByTestId('voice-voice').inputValue()) === 'zh',
    `"替换成"里照伴随服务报的顺序列出替换音：中文女声下面就是中文男声；默认选的仍是第一个（${offered.join('、')}）`,
  );
  // 先试听"中文男声"：交给伴随服务的就是这个音色
  await panel.getByTestId('voice-voice').selectOption('zh-male');
  const maleBefore = voiceRequests().filter((r) => r.path === '/voice/v1/convert').length;
  await panel.getByTestId('voice-preview').click();
  await panel.getByTestId('voice-preview').filter({ hasText: '停' }).waitFor({ timeout: 8000 });
  const malePreview = voiceRequests().filter((r) => r.path === '/voice/v1/convert')[maleBefore];
  check(!!malePreview && JSON.parse(malePreview.body).voice === 'zh-male', '选"中文男声"再试听：交给伴随服务换的就是这个音色');
  await panel.getByTestId('voice-preview').click();
  await panel.getByTestId('voice-preview').filter({ hasText: '试听替换音' }).waitFor({ timeout: 8000 });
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

  /** 测量口的记录：[音频时钟, 视频位置, 主频 Hz, 响度, 延后的画布此刻的灰度] @returns {Promise<[number, number, number, number, number][]>} */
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
        // 取画面中间偏下的一小块（左上角可能有"换声中"的角标）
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
  /** 延后的画布在这一次测量时画的是片源第几秒（片源的灰度随时间线性变亮） */
  const shown = (/** @type {[number, number, number, number, number]} */ e) => ((e[4] - 16) / 219) * VOICE_SWAP_VIDEO.seconds;
  /**
   * 稳稳地响着某个频率的那几段（连续至少 3 次测量）。只出现一次的不算：两种声音交接的那几十毫秒里，量出来的"主频"是两者之间的
   * 某个数——替换音 1320 Hz 和他的原声 440 Hz 交接时正好是 880 Hz，会被当成"别人的声音"（机器越慢越容易采到这一瞬间）。
   * @param {[number, number, number, number, number][]} log @param {number} hz
   */
  const steady = (log, hz) => {
    /** @type {[number, number, number, number, number][][]} */
    const runs = [];
    /** @type {[number, number, number, number, number][]} */
    let run = [];
    for (const e of [...log, undefined]) {
      if (e && e[3] > 0.1 && near(e[2], hz)) run.push(e);
      else {
        if (run.length >= 3) runs.push(run);
        run = [];
      }
    }
    return runs;
  };
  /** 把一段测量按"出去的是什么"分段，写成一行：`880Hz 视频 17.02–19.04 / 钟 31.10–33.12` */
  const timeline = (/** @type {[number, number, number, number, number][]} */ log) => {
    const kind = (/** @type {[number, number, number, number, number]} */ e) => (e[3] < 0.01 ? '静音' : `${Math.round(e[2] / 20) * 20}Hz`);
    /** @type {{ k: string; a: [number, number, number, number, number]; b: [number, number, number, number, number] }[]} */
    const runs = [];
    for (const e of log) {
      const last = runs.at(-1);
      if (last && last.k === kind(e)) last.b = e;
      else runs.push({ k: kind(e), a: e, b: e });
    }
    return runs.map((r) => `${r.k} 视频 ${r.a[1].toFixed(2)}–${r.b[1].toFixed(2)} / 钟 ${r.a[0].toFixed(2)}–${r.b[0].toFixed(2)} / 画布 ${shown(r.a).toFixed(2)}–${shown(r.b).toFixed(2)}`).join('；');
  };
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
  const heard = (/** @type {[number, number, number, number, number]} */ e) => e[1] - DELAY;
  const part1 = log1.filter((e) => heard(e) > 2.2 && heard(e) < 5.8);
  const swapped1 = part1.filter((e) => near(e[2], VOICE_SWAP_VOICES.zh?.hz ?? 0));
  check(part1.length > 30 && swapped1.length >= part1.length * 0.95, `黑名单里的人说话时（片源 2–6 秒），出去的是替换音 ${VOICE_SWAP_VOICES.zh?.hz} Hz：${swapped1.length}/${part1.length} 次测量`);
  check(part1.every((e) => !near(e[2], VOICE_SWAP_VIDEO.speakerHz)), '这一段里听不到他原来的声音（440 Hz 一次都没出现）');
  const firstSound = log1.find((e) => e[3] > 0.05);
  const firstLeak = log1.filter((e) => e[1] < onAt + DELAY + 1.5 && e[3] > 0.1 && near(e[2], VOICE_SWAP_VIDEO.speakerHz));
  check(!!firstSound && firstLeak.length === 0, `缓冲完出来的第一声就是替换音（第一块开始之前的零点几秒不出声，不漏原音色）`);
  check(part1.every((e) => e[3] > 0.15 && e[3] < 0.27), `替换音的响度和原声一样（原声约 0.21；测到 ${Math.min(...part1.map((e) => e[3])).toFixed(2)}–${Math.max(...part1.map((e) => e[3])).toFixed(2)}）`);
  // 别人开口的那一刻（片源第 8 秒）在出去的声音里出现在视频走到第几秒 → 声音实际晚了多少
  const onset = steady(log1.filter((e) => e[1] > DELAY + 6), VOICE_SWAP_VIDEO.otherHz)[0]?.[0];
  const audioDelay1 = onset ? onset[1] - (VOICE_SWAP_VIDEO.switchAt[0] ?? 0) : NaN;
  check(Math.abs(audioDelay1 - DELAY) < 0.3, `声音实际晚了 ${audioDelay1.toFixed(2)} 秒（设的是 ${DELAY} 秒）`);
  // 直接对"看到的"和"听到的"：别人开口（片源第 8 秒）的声音出来的那一刻，延后的画布上画的是片源第几秒
  const seen1 = onset ? shown(onset) : NaN;
  check(Math.abs(seen1 - (VOICE_SWAP_VIDEO.switchAt[0] ?? 0)) < 0.5, `听到片源第 ${VOICE_SWAP_VIDEO.switchAt[0]} 秒的声音时，画布上画的是第 ${seen1.toFixed(2)} 秒：看到的和听到的对得上`);
  if (process.env.VS_DIAG || !(Math.abs(audioDelay1 - DELAY) < 0.3) || !(Math.abs(seen1 - (VOICE_SWAP_VIDEO.switchAt[0] ?? 0)) < 0.5)) console.log(`    现场：${timeline(log1)}`);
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
  // 等钟真的停住（机器忙时"暂停"传到页面脚本要零点几秒）：连着两次读到同一个时刻才算
  let stillAt = await mark();
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(300);
    const m = await mark();
    if (m === stillAt) break;
    stillAt = m;
  }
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
  const lastOther = steady(log2, VOICE_SWAP_VIDEO.otherHz).at(-1)?.at(-1);
  const audioDelay2 = lastOther ? lastOther[1] - (VOICE_SWAP_VIDEO.switchAt[1] ?? 0) : NaN;
  const seen2 = lastOther ? shown(lastOther) : NaN;
  const p2 = await picture();
  const pictureDelay2 = p2 ? p2.live - p2.shown : NaN;
  check(Math.abs(audioDelay2 - DELAY) < 0.3, `暂停、拖动之后声音晚 ${audioDelay2.toFixed(2)} 秒`);
  check(Math.abs(seen2 - (VOICE_SWAP_VIDEO.switchAt[1] ?? 0)) < 0.5, `暂停、拖动之后：听到片源第 ${VOICE_SWAP_VIDEO.switchAt[1]} 秒（别人说完）的声音时，画布上画的是第 ${seen2.toFixed(2)} 秒`);
  if (process.env.VS_DIAG || !(Math.abs(audioDelay2 - DELAY) < 0.3) || !(Math.abs(seen2 - (VOICE_SWAP_VIDEO.switchAt[1] ?? 0)) < 0.5)) {
    // 没对上时把现场留下：拖动之后出去的声音按"是什么"分段（视频位置 / 音频时钟），连同页面这边的计数
    console.log(`    现场：${timeline(log2)}`);
    console.log(`    计数：${JSON.stringify((await tabState())?.stats ?? {})}；画面 ${JSON.stringify(p2)}；拖动时音频时钟 ${seekMark}`);
  }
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
  check(!!badge && centerGray > 150 && badge.corner < centerGray * 0.6, `画面左上角有"换声中"的角标（角标处亮度 ${badge?.corner}，画面本身 ${centerGray.toFixed(0)}）`);
  await panel.screenshot({ path: join(shots, 'voice-swap-panel.png'), fullPage: true });

  console.log('\n[换声：关闭 → 立刻回到没延后的原声、画布拿走；换一个替换音；伴随服务中途没了 → 放原声并明说，恢复后接着换]');
  const offMark = await mark();
  await panel.getByTestId('voice-toggle').click();
  // 点完的那一刻视频走到哪儿（机器很忙时"点"这一下本身就要零点几秒，所以从点完算起，不从点之前算）
  const clickedAt = await videoAt();
  await panel.locator('[data-testid="voice-status"][data-phase="off"]').waitFor({ timeout: 5000 });
  await page.waitForTimeout(500);
  const logOff = await since(offMark);
  // 关之前出去的是替换音（他正在说话）；原声稳稳出来的第一次测量就是"恢复"的那一刻
  const backAt = steady(logOff, VOICE_SWAP_VIDEO.speakerHz)[0]?.[0];
  const afterOff = backAt ? logOff.filter((e) => e[0] > backAt[0]) : [];
  check(
    !!backAt && backAt[1] <= clickedAt + 0.3 && afterOff.length > 3 && afterOff.every((e) => near(e[2], VOICE_SWAP_VIDEO.speakerHz) && e[3] > 0.15),
    `关闭后 0.3 秒内出去的就是原声（${VOICE_SWAP_VIDEO.speakerHz} Hz，没有延后）：点完时视频在第 ${clickedAt.toFixed(2)} 秒，原声在第 ${backAt?.[1].toFixed(2)} 秒已经出来，之后 ${afterOff.length} 次测量都是原声`,
  );
  if (!(backAt && backAt[1] <= clickedAt + 0.3)) console.log(`    现场：${timeline(logOff)}`);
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
  // 原声是 440 Hz（他）或 880 Hz（别人）；正好采到两人交接的那一瞬间时量出来的在两者之间。不能是静音，也不能是替换音（1320 / 1760 Hz）
  const original = (/** @type {[number, number, number, number, number]} */ e) => e[3] > 0.1 && e[2] > VOICE_SWAP_VIDEO.speakerHz - 30 && e[2] < VOICE_SWAP_VIDEO.otherHz + 30;
  check(whileDown.length === 8 && whileDown.every(original), '伴随服务没了的时候听到的是原声（照样延后着，和画面对得上），不是静音');
  if (!(whileDown.length === 8 && whileDown.every(original))) console.log(`    现场：${timeline(await since(downMark))}`);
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

  console.log('\n[换声：调音量、静音立刻生效；循环播放绕回开头不重新缓冲；改延后的秒数后画面接着走；扩展后台被浏览器停掉后自己连回去]');
  const setVideo = (/** @type {{ volume?: number; muted?: boolean; loop?: boolean }} */ props) => page.evaluate((p) => Object.assign(/** @type {HTMLVideoElement} */ (document.querySelector('video')), p), props);
  /** 从 m 之后过了 skip 秒起的测量（音频时钟） */
  const sinceSettled = async (/** @type {number} */ m, skip = 0.4) => (await since(m)).filter((e) => e[0] > m + skip);
  await page.evaluate(() => {
    const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
    v.currentTime = 8.5;
    return v.play();
  });
  await until(8.5 + DELAY + 1);
  // 音量调到一半（别人在说话：出去的是延后的原声）。延后线里那几秒是按原来的音量取的——出口上立刻补成一半
  const volMark = await mark();
  await setVideo({ volume: 0.5 });
  await page.waitForTimeout(DELAY * 1000 + 800);
  const halved = await sinceSettled(volMark);
  const loudHalf = halved.filter((e) => e[3] > 0.15);
  const quietHalf = halved.filter((e) => e[3] < 0.07);
  check(
    halved.length > 40 && loudHalf.length === 0 && quietHalf.length <= 6,
    `音量调到一半：0.4 秒内就轻了一半，之后 ${DELAY} 秒多一直是一半（${halved.length} 次测量，响度 ${Math.min(...halved.map((e) => e[3])).toFixed(2)}–${Math.max(...halved.map((e) => e[3])).toFixed(2)}，原来约 0.21）——不用等延后的那几秒，新旧音量交接处也没有响一下`,
  );
  if (loudHalf.length || quietHalf.length > 6) console.log(`    现场：${timeline(await since(volMark))}`);
  const volBackMark = await mark();
  await setVideo({ volume: 1 });
  await page.waitForTimeout(DELAY * 1000 + 800);
  const restored = await sinceSettled(volBackMark);
  const burst = restored.filter((e) => e[3] > 0.27);
  const weak = restored.filter((e) => e[3] < 0.15);
  check(
    restored.length > 40 && burst.length === 0 && weak.length <= 6,
    `音量调回来：马上回到原来的响度（${restored.length} 次测量，最响 ${Math.max(...restored.map((e) => e[3])).toFixed(2)}）；按新音量取的声音到出口时没有爆一声（交接处只会偏轻：${weak.length} 次）`,
  );
  if (burst.length || weak.length > 6) console.log(`    现场：${timeline(await since(volBackMark))}`);

  // 循环播放（短视频都是这样）：放到结尾自己绕回开头，声音是接着来的——不重新缓冲，延后的画面接着放结尾那几秒
  await setVideo({ loop: true });
  const loopMark = await mark();
  await page.waitForFunction(() => {
    const t = /** @type {HTMLVideoElement} */ (document.querySelector('video')).currentTime;
    return t > 0.7 && t < 3;
  }, undefined, { timeout: 40000 });
  const wrapPic = await picture();
  const wrapStatus = await statusText();
  await until(DELAY + 1.5);
  const looped = await since(loopMark);
  const loopSilent = looped.filter((e) => e[3] < 0.01);
  check(
    !!wrapPic && wrapPic.shown > VOICE_SWAP_VIDEO.seconds - DELAY - 0.5 && !wrapStatus.includes('缓冲') && loopSilent.length <= 4,
    `循环播放绕回开头：不重新缓冲（视频回到第 ${wrapPic?.live.toFixed(1)} 秒时，画布上还在放上一圈的第 ${wrapPic?.shown.toFixed(1)} 秒；${looped.length} 次测量里没声音的只有 ${loopSilent.length} 次）`,
  );
  if (loopSilent.length > 4) console.log(`    现场：${timeline(looped)}`);
  await setVideo({ loop: false });

  // 静音：立刻没声音；取消静音：延后线里静音之前取的声音还在，马上有声。
  // 在别人说话时测（出去的是延后的原声）：延后线里那几秒是静音之前取的，要靠出口上的补偿才能立刻没声——换好的声音那一路本来就是立刻跟着音量的，测它测不出这一点
  await page.evaluate(() => {
    const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
    v.currentTime = 8.5;
    return v.play();
  });
  await until(8.5 + DELAY + 1);
  const beforeMute = (await probe()).slice(-6);
  const muteMark = await mark();
  await setVideo({ muted: true });
  // 静音 1.3 秒：比延后的秒数短（取消后延后线里还有静音之前取的声音），又够长（后面量"那一截是空的"时两头各让出 0.35 秒还剩得下）
  await page.waitForTimeout(1300);
  const mutedLog = await sinceSettled(muteMark);
  check(
    beforeMute.every((e) => near(e[2], VOICE_SWAP_VIDEO.otherHz) && e[3] > 0.15) && mutedLog.length > 5 && mutedLog.every((e) => e[3] < 0.01),
    `别人说话时点静音：0.4 秒内就没有声音了（${mutedLog.length} 次测量，最响 ${Math.max(0, ...mutedLog.map((e) => e[3])).toFixed(3)}），不用等延后的 ${DELAY} 秒`,
  );
  const unmuteMark = await mark();
  await setVideo({ muted: false });
  await page.waitForTimeout(DELAY * 1000 + 1700);
  const afterUnmute = await since(unmuteMark);
  // 取消静音后马上有声（延后线里是静音之前取的）；静音那一截（长 unmuteMark − muteMark）在延后的秒数之后到出口，那一截是空的；之后又有声
  const soon = afterUnmute.filter((e) => e[0] > unmuteMark + 0.4 && e[0] < muteMark + DELAY - 0.35);
  const hole = afterUnmute.filter((e) => e[0] > muteMark + DELAY + 0.35 && e[0] < unmuteMark + DELAY - 0.35);
  const later = afterUnmute.filter((e) => e[0] > unmuteMark + DELAY + 0.5 && e[0] < unmuteMark + DELAY + 1.4);
  check(
    soon.length > 5 && soon.every((e) => e[3] > 0.15 && near(e[2], VOICE_SWAP_VIDEO.otherHz)),
    `取消静音：马上有声，还是别人的原声（${soon.length} 次测量，最轻 ${Math.min(...soon.map((e) => e[3])).toFixed(2)}）`,
  );
  check(
    hole.length > 2 && hole.every((e) => e[3] < 0.01) && later.length > 5 && later.every((e) => e[3] > 0.15),
    `静音期间的那一截（${(unmuteMark - muteMark).toFixed(1)} 秒）过了延后的 ${DELAY} 秒到点时没有声音（${hole.length} 次测量），之后照常有声（${later.length} 次测量）`,
  );
  if (!(soon.length > 5) || !(hole.length > 2) || !later.every((e) => e[3] > 0.15)) console.log(`    现场：静音 ${muteMark.toFixed(2)} → 取消 ${unmuteMark.toFixed(2)}；${timeline(afterUnmute)}`);

  // 放完了马上重播（放完自己从头再放的页面都是这样）：声音是接着来的，不重新缓冲；重播后一暂停，钟就得停——不能因为"让尾巴放完"还开着就接着走
  const video = () => page.evaluate(() => {
    const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
    return { ended: v.ended, paused: v.paused, at: v.currentTime };
  });
  const playToEnd = async (/** @type {number} */ from) => {
    await page.evaluate((t) => {
      const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
      v.currentTime = t;
      return v.play();
    }, from);
    await page.waitForFunction(() => /** @type {HTMLVideoElement} */ (document.querySelector('video')).ended, undefined, { timeout: 40000 });
  };
  await playToEnd(VOICE_SWAP_VIDEO.seconds - DELAY - 2.5);
  await page.evaluate(() => /** @type {HTMLVideoElement} */ (document.querySelector('video')).play());
  await page.waitForFunction(() => {
    const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
    return !v.paused && !v.seeking && v.currentTime > 0.15 && v.currentTime < 3;
  }, undefined, { timeout: 10000 });
  const replayStatus = await statusText();
  await page.evaluate(() => /** @type {HTMLVideoElement} */ (document.querySelector('video')).pause());
  await page.waitForTimeout(700);
  const heldA = { log: await mark(), pic: await picture() };
  await page.waitForTimeout(900);
  const heldB = { log: await mark(), pic: await picture() };
  check(
    !replayStatus.includes('缓冲') && !!heldA.pic && heldA.pic.shown > VOICE_SWAP_VIDEO.seconds - DELAY - 0.5,
    `放完马上重播：不重新缓冲（视频回到第 ${heldA.pic?.live.toFixed(1)} 秒时，画布上还在放上一遍的第 ${heldA.pic?.shown.toFixed(1)} 秒）`,
  );
  check(
    heldA.log === heldB.log && Math.abs((heldA.pic?.shown ?? 0) - (heldB.pic?.shown ?? 9)) < 0.15,
    `重播后马上暂停：声音的钟和延后的画面都停住（0.9 秒里钟走了 ${(heldB.log - heldA.log).toFixed(2)} 秒，画布停在第 ${heldB.pic?.shown.toFixed(1)} 秒）`,
  );

  // 放完、延后线里的尾巴也放完之后才重播：延后线早空了——照拖动处理（写"正在缓冲"、先把开头的画面摆出来），不能让画面一直停在结尾那一帧
  await playToEnd(VOICE_SWAP_VIDEO.seconds - 2);
  await page.waitForTimeout(DELAY * 1000 + 1500);
  const endPic = await picture();
  await page.evaluate(() => /** @type {HTMLVideoElement} */ (document.querySelector('video')).play());
  await status().filter({ hasText: '缓冲' }).waitFor({ timeout: 5000 }).catch(() => undefined);
  const lateReplayStatus = await statusText();
  await page.waitForTimeout(700);
  const lateReplayPic = await picture();
  check(
    lateReplayStatus.includes('缓冲') && !!lateReplayPic && lateReplayPic.shown < 1.5,
    `放完很久之后才重播：重新缓冲（状态：${lateReplayStatus.slice(0, 12)}…；画布从结尾的第 ${endPic?.shown.toFixed(1)} 秒换成了开头的第 ${lateReplayPic?.shown.toFixed(1)} 秒）`,
  );
  if (process.env.VS_DIAG) console.log(`    现场：${JSON.stringify(await video())}`);

  // 延后的秒数改长：重新缓冲，之后画面照新的秒数延后、接着走（排队的画面要存得下更长的这几秒）
  const LONGER = DELAY + 2;
  await page.evaluate(() => {
    /** @type {HTMLVideoElement} */ (document.querySelector('video')).currentTime = 1;
  });
  await panel.getByTestId('voice-delay').selectOption(String(LONGER));
  await status().filter({ hasText: `延后 ${LONGER} 秒` }).waitFor({ timeout: 5000 });
  await until(1 + LONGER + 2.5);
  const longA = await picture();
  await page.waitForTimeout(800);
  const longB = await picture();
  check(
    !!longA && !!longB && Math.abs(longA.live - longA.shown - LONGER) < 0.5 && longB.shown - longA.shown > 0.4,
    `延后改成 ${LONGER} 秒：画面晚 ${(longA ? longA.live - longA.shown : NaN).toFixed(2)} 秒，并且接着走（0.8 秒后画布从第 ${longA?.shown.toFixed(1)} 秒到了第 ${longB?.shown.toFixed(1)} 秒），没有停住`,
  );
  await panel.getByTestId('voice-delay').selectOption(String(DELAY));
  await status().filter({ hasText: `延后 ${DELAY} 秒` }).waitFor({ timeout: 5000 });

  // 扩展后台（MV3 的 service worker）被浏览器停掉：页面和它的连接会断——自己连回去接着换，不用重新开
  await page.evaluate(() => {
    const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
    v.currentTime = 0.3;
    return v.play();
  });
  await panel.getByTestId('voice-swapping').waitFor({ timeout: 15000 });
  const beforeStop = (await tabState()).stats;
  const cdp = await context.newCDPSession(panel);
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.stopAllWorkers');
  await cdp.detach();
  let afterStop = /** @type {any} */ (undefined);
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(250);
    afterStop = await tabState();
    if ((afterStop.stats?.reconnects ?? 0) >= 1 && afterStop.stats.converted > beforeStop.converted) break;
  }
  check(
    afterStop?.phase === 'on' && (afterStop.stats?.reconnects ?? 0) >= 1 && afterStop.stats.converted > beforeStop.converted && afterStop.companion === 'ok',
    `扩展后台被停掉后：页面自己重新连上（${afterStop?.stats?.reconnects} 次），换声没有关、接着换（换了的块从 ${beforeStop.converted} 到 ${afterStop?.stats?.converted}）`,
  );
  // 侧边栏每秒才问一次页面：等它问到再读（不等的话，上面的循环刚看到重连、侧边栏还是上一秒的字）
  await panel.getByTestId('voice-stats').filter({ hasText: '重新连了' }).waitFor({ timeout: 5000 }).catch(() => undefined);
  check(/和扩展后台重新连了 \d+ 次/.test((await panel.getByTestId('voice-stats').textContent()) ?? ''), '侧边栏写明和扩展后台重新连过几次');
  // 后台是新起的那一个了：后面的部分要用新的
  t.sw = context.serviceWorkers()[0] ?? t.sw;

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
  check(direct?.phase === 'error' && direct.on === false && /没有开启换声，原声照常播放/.test(direct.status) && (direct.hint ?? '').includes(RUN_CMD), `页面这边也把关：${direct?.status}（${direct?.hint}）`);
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
