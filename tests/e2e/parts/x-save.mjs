// @ts-check
// X 解读「存为 PNG」（DECISIONS §139）：按钮只在点过「解读」之后才有，生成中、作者背景还在查、没解读成时点不了并说明；点了才在本机画图存下来，
// 宽 1080、文件名按发布时间、深浅色跟着 X；译好的译文默认带、可以不带，没译过时不为它去译；术语底色和浮层里的一致（§140）；存图不发任何请求、不碰 X 的东西。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, MOCK, shots } from '../harness.mjs';
import { X_SV, X_SV_PATH, xAuthorGate } from '../x-translate-page.mjs';

/** @param {import('../harness.mjs').Harness} t */
export async function xSave(t) {
  const { context, options, requests, consoleErrors, sw } = t;
  const panel = await t.openPanel();
  const HOST = '[data-tubemuse="x-context"]';
  const budget = (/** @type {number} */ usd) =>
    panel.evaluate(async (n) => {
      const { local } = /** @type {any} */ (globalThis).chrome.storage;
      const { settings } = await local.get('settings');
      await local.set({ settings: { ...settings, llm: { ...settings.llm, dailyBudgetUsd: n } } });
    }, usd);
  await budget(5);
  await sw.evaluate(() => {
    const g = /** @type {any} */ (globalThis);
    g.__sv = [];
    g.Translator = { availability: async () => 'available', create: async () => ({ translate: async (/** @type {string} */ s) => (g.__sv.push(s), `译好的：${s}`) }) };
  });
  const asked = () => /** @type {Promise<string[]>} */ (sw.evaluate(() => /** @type {any} */ (globalThis).__sv));

  const [page] = await Promise.all([context.waitForEvent('page'), panel.evaluate((u) => /** @type {any} */ (globalThis).chrome.tabs.create({ url: u, active: true }), `${MOCK}${X_SV_PATH}`)]);
  page.on('pageerror', (e) => consoleErrors.push(`x-save pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(`x-save: ${m.text()}`));
  await page.waitForLoadState('load');
  await page.setViewportSize({ width: 1200, height: 1400 });
  await page.waitForFunction((n) => document.querySelectorAll('[data-tubemuse="x-context"]').length === n, Object.keys(X_SV).length, { timeout: 8000 });
  /** @typedef {{ el: string }} Card */
  const go = (/** @type {Card} */ c) => page.locator(`#${c.el} ${HOST} .row button`);
  const save = (/** @type {Card} */ c) => page.locator(`#${c.el} ${HOST} [data-save]`);
  const says = (/** @type {Card} */ c) => page.locator(`#${c.el} ${HOST} [data-save-says]`);
  const pick = (/** @type {Card} */ c) => page.locator(`#${c.el} ${HOST} label[data-save-translation]`);
  /** 存一次：文件名、图的宽高、左上角的底色、某种底色有几块（在设置页里解码，不碰 X 的页面） */
  const grab = async (/** @type {Card} */ c, lit = [255, 243, 163]) => {
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), save(c).click()]);
    const file = join(shots, `x-save-${Date.now()}.png`);
    await dl.saveAs(file);
    const image = await options.evaluate(async ({ b64, lit }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
      ctx.drawImage(img, 0, 0);
      // 一条一条横着看：连着的几行里都有这种颜色的算一条；这一条里从上到下有过这种颜色的列连成几截，就是几块
      // （字压在底色上，单看某一行会被笔画隔断；窄于 20 像素的不算，那是表情里碰巧同色的点）
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const [r = 0, g = 0, b = 0] = lit;
      let marks = 0;
      let cols = new Set();
      for (let y = 0; y <= canvas.height; y++) {
        const before = cols.size;
        let any = false;
        for (let x = 0; y < canvas.height && x < canvas.width; x++) {
          const at = (y * canvas.width + x) * 4;
          if (Math.abs((data[at] ?? 0) - r) > 2 || Math.abs((data[at + 1] ?? 0) - g) > 2 || Math.abs((data[at + 2] ?? 0) - b) > 2) continue;
          any = true;
          cols.add(x);
        }
        if (any || !before) continue;
        for (let x = 0, len = 0; x <= canvas.width; x++) {
          if (cols.has(x)) len++;
          else {
            if (len >= 20) marks++;
            len = 0;
          }
        }
        cols = new Set();
      }
      return { width: canvas.width, height: canvas.height, corner: [...ctx.getImageData(2, 2, 1, 1).data], marks };
    }, { b64: readFileSync(file).toString('base64'), lit });
    return { name: dl.suggestedFilename(), ...image };
  };

  console.log('\n[X 存为 PNG（DECISIONS §139）：没点过「解读」的没有这个按钮；还在生成、没解读成时点不了，写明为什么]');
  check((await page.locator(`${HOST} [data-save]`).count()) === 0, '刚打开：哪一条都没有「存为 PNG」');
  let release = () => undefined;
  xAuthorGate.ready = new Promise((r) => (release = () => void r(undefined)));
  await go(X_SV.de).click();
  await page.locator(`#${X_SV.de.el} ${HOST}[data-state="done"]`).waitFor({ timeout: 10000 });
  await page.locator(`#${X_SV.de.el} ${HOST} p[data-author="pending"]`).waitFor({ timeout: 5000 });
  check((await save(X_SV.de).isDisabled()) && (await says(X_SV.de).textContent()) === '作者背景还在查，查完才能存', `作者背景还在查：点不了（${await says(X_SV.de).textContent()}）`);
  release();
  xAuthorGate.ready = Promise.resolve();
  await page.locator(`#${X_SV.de.el} ${HOST} p[data-author="found"]`).waitFor({ timeout: 10000 });
  check((await save(X_SV.de).isEnabled()) && (await says(X_SV.de).count()) === 0, '都出来了：可以点');
  const last = await page.locator(`#${X_SV.de.el} ${HOST} .panel`).evaluate((p) => p.lastElementChild?.className);
  check(last === 'save', '按钮在解读区的最下面');
  await go(X_SV.bad).click();
  await page.locator(`#${X_SV.bad.el} ${HOST}[data-state="failed"]`).waitFor({ timeout: 10000 });
  check((await save(X_SV.bad).isDisabled()) && (await says(X_SV.bad).textContent()) === '没有解读结果，没有可存的', '没解读成：点不了，写明没有可存的');

  console.log('\n[X 存为 PNG：还没译过 → 那一格灰着、说明怎么才有，存图也不去译；存下来的图宽 1080、浅色底、文件名是用户名加发布时间]');
  check((await pick(X_SV.de).getAttribute('data-save-translation')) === 'none' && (await pick(X_SV.de).locator('input').isDisabled()) && !(await pick(X_SV.de).locator('input').isChecked()), `没译过：${await pick(X_SV.de).textContent()}`);
  const before = requests.length;
  const plain = await grab(X_SV.de);
  const when = await page.evaluate((id) => {
    const d = new Date(Number(BigInt(id) >> 22n) + 1288834974657);
    return [d.getFullYear(), ...[d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()].map((n) => String(n).padStart(2, '0'))].join('');
  }, X_SV.de.id);
  check(plain.name === `X_${X_SV.de.user}_${when}.png` && /_\d{12}\.png$/.test(plain.name), `文件名：${plain.name}`);
  check(plain.width === 1080 && plain.height > 1200, `${plain.width}×${plain.height}`);
  check(plain.corner.join() === '255,255,255,255', `浅色页面：白底（${plain.corner}）`);
  await says(X_SV.de).filter({ hasText: plain.name }).waitFor({ timeout: 5000 });
  check((await asked()).length === 0, '没有为了存图去译');
  await page.screenshot({ path: join(shots, 'x-save-01-row.png') });

  console.log('\n[X 存为 PNG：悬停译好之后 → 默认勾上、带上译文；去掉勾就不带]');
  await page.locator(`#${X_SV.de.el} .text`).hover();
  await page.locator(`#${X_SV.de.el} ${HOST} [data-tip-part="quote"]`).waitFor({ timeout: 5000 });
  const inTip = await page.locator(`#${X_SV.de.el} ${HOST} [data-tip-part] mark`).count();
  await page.locator(`#${X_SV.de.el} ${HOST} label[data-save-translation="ready"]`).waitFor({ timeout: 5000 });
  const n = (await asked()).length;
  const box = pick(X_SV.de).locator('input');
  check((await box.isChecked()) && (await box.isEnabled()) && (await pick(X_SV.de).textContent()) === '带上译文', '译好了：默认勾着');
  const withTr = await grab(X_SV.de);
  check(withTr.name === plain.name && withTr.height > plain.height + 150, `带译文的长一截：${withTr.height}（不带 ${plain.height}）`);
  check(plain.marks === 0 && inTip === 2 && withTr.marks === inTip, `术语底色（§140）：和浮层里一样多、同一个颜色（浮层 ${inTip} 处，图里 ${withTr.marks} 处；没带译文的图 ${plain.marks} 处）`);
  await box.uncheck();
  const without = await grab(X_SV.de);
  check(without.height === plain.height && !(await box.isChecked()), `去掉勾：和没译过时一样高（${without.height}），存完勾还是去掉的`);
  await box.check();
  const highlight = (/** @type {boolean} */ on) =>
    panel.evaluate(async (want) => {
      const { local } = /** @type {any} */ (globalThis).chrome.storage;
      const { settings } = await local.get('settings');
      await local.set({ settings: { ...settings, xContext: { ...settings.xContext, highlightTerms: want } } });
    }, on);
  await highlight(false);
  await page.waitForTimeout(800);
  const bare = await grab(X_SV.de);
  check(bare.marks === 0 && bare.height === withTr.height, `「高亮术语」关着：图里也没有底色，排版一样（${bare.marks} 处，高 ${bare.height}）`);
  await highlight(true);
  await page.waitForTimeout(800);
  check((await asked()).length === n, '用的是现成的译文，没有再译');

  console.log('\n[X 存为 PNG：深色主题 → 深色底；收起解读 → 按钮跟着收起]');
  await page.evaluate(() => (document.body.style.backgroundColor = 'rgb(0, 0, 0)'));
  await page.locator(`#${X_SV.de.el} ${HOST}[data-theme="dark"]`).waitFor({ timeout: 5000 });
  // 三成的黄叠在深色那一块的底色（#1f2429）上
  const dark = await grab(X_SV.de, [98, 89, 44]);
  check(Math.max(...dark.corner.slice(0, 3)) < 40 && dark.height === withTr.height, `深色页面：深色底（${dark.corner}），排版一样`);
  check(dark.marks === 2, `深色的图用深色那一份底色（${dark.marks} 处）`);
  await page.evaluate(() => (document.body.style.backgroundColor = 'rgb(255, 255, 255)'));
  await go(X_SV.de).click();
  await save(X_SV.de).waitFor({ state: 'hidden', timeout: 5000 });
  await go(X_SV.de).click();
  await save(X_SV.de).waitFor({ timeout: 5000 });
  check(requests.length === before, `存了五张图、悬停译了一次：一个请求都没发（${requests.slice(before).map((r) => r.path).join(' ') || '无'}）`);

  console.log('\n[X 存为 PNG：原文就是中文的没有译文那一格；页面脚本造的点击不算；不往 X 的页面里放东西]');
  await go(X_SV.zh).click();
  await page.locator(`#${X_SV.zh.el} ${HOST} p[data-author="found"]`).waitFor({ timeout: 10000 });
  check((await pick(X_SV.zh).count()) === 0 && (await save(X_SV.zh).isEnabled()), '中文帖：只有按钮');
  await save(X_SV.zh).evaluate((b) => /** @type {HTMLButtonElement} */ (b).click());
  await page.waitForTimeout(600);
  check((await says(X_SV.zh).count()) === 0, '造出来的点击：什么都没存');
  const side = await page.evaluate(() => ({ logs: /** @type {any} */ (window).__logs, clicks: /** @type {any} */ (window).__nativeClicks, strays: document.querySelectorAll('canvas, a[download]').length }));
  check(side.logs === 0 && side.clicks === 0 && side.strays === 0, `不往控制台写、不点 X 的东西、画布和下载链接都不进页面：${JSON.stringify(side)}`);
  await page.close();
  await budget(0.5);
  await panel.bringToFront();
}
