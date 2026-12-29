// @ts-check
// 当日日期（DECISIONS §102）：侧边栏最顶部的公历 + 农历月日、干支年、生肖年、节气。
// Chrome 的侧边栏标题栏扩展改不了，日期写在页面最顶部——这里把时钟拨到指定的日子，核对每次打开都按当时的日期现算、开着过零点自己换。
// （Firefox 写进浏览器标题栏的那一半在 tests/e2e/firefox/run.mjs。）
import { join } from 'node:path';
import { check, shots } from '../harness.mjs';

/** @param {import('../harness.mjs').Harness} t */
export async function today(t) {
  const { context, extId, consoleErrors } = t;
  console.log('\n[当日日期：侧边栏最顶部]');
  /**
   * 把这一个页面的时钟拨到某一刻（本机时间）再打开侧边栏：只换这个页面里的 Date（之后照常往前走），定时器是真的；
   * 不用 Playwright 的 clock——那个是整个浏览器共用的，会连累后面的部分。
   * @param {Date} at
   */
  const openAt = async (at) => {
    const page = await context.newPage();
    page.on('pageerror', (e) => consoleErrors.push(`today pageerror: ${e.message}`));
    await page.addInitScript((target) => {
      const Real = Date;
      const shift = target - Real.now();
      // @ts-ignore 测试里替换页面的 Date
      globalThis.Date = class extends Real {
        /** @param {any[]} args */
        constructor(...args) {
          // @ts-ignore
          super(...(args.length ? args : [Real.now() + shift]));
        }
        static now() {
          return Real.now() + shift;
        }
      };
    }, at.getTime());
    await page.goto(`chrome-extension://${extId}/sidepanel.html`);
    await page.getByTestId('today').waitFor({ timeout: 10_000 });
    return page;
  };
  const line = (/** @type {import('playwright').Page} */ page) => page.getByTestId('today').textContent();

  // 用户给的例子：2026 年 12 月 7 日，离零点还有 6 秒
  const page = await openAt(new Date(2026, 11, 7, 23, 59, 54));
  const first = await line(page);
  check(first === '2026年12月7日 · 农历十月廿九 · 丙午年 · 马年 · 今日大雪', `2026-12-07 打开：${first}`);
  const place = await page.evaluate(() => {
    const el = /** @type {HTMLElement} */ (document.querySelector('[data-testid=today]'));
    const header = /** @type {HTMLElement} */ (document.querySelector('header.top'));
    // 日期和「立即同步」在同一行（DECISIONS §156）；这里没开启同步，只有日期
    const others = [...header.children].filter((c) => !c.contains(el)).map((c) => c.getBoundingClientRect().top);
    return { firstInHeader: header.firstElementChild?.firstElementChild === el && header.firstElementChild.childElementCount === 1, ownRow: others.every((top) => top >= el.getBoundingClientRect().bottom - 0.5), top: el.getBoundingClientRect().top, hint: el.title };
  });
  check(place.firstInHeader && place.ownRow && place.top < 12, `日期在页面最顶部：吸顶头部的第一行，独占一行（距顶 ${Math.round(place.top)}px）`);
  check(place.hint.includes('今天是节气日：大雪') && place.hint.includes('下一个节气：冬至（12月22日）'), `鼠标停上去有节气的补充说明：${place.hint}`);
  await page.screenshot({ path: join(shots, 'today-chrome.png'), clip: { x: 0, y: 0, width: 420, height: 150 } });

  // 版本号（DECISIONS §114）：Chrome 的侧边栏标题栏是浏览器自己的界面，标题取 manifest 的 short_name——这里核对装上的扩展里它是"名字 + 版本号"；
  // 页面里不再另写一份（标题栏里已经有了，品牌名那一行照旧）
  const ver = await page.evaluate(() => {
    const m = /** @type {any} */ (globalThis).chrome.runtime.getManifest();
    const brand = /** @type {HTMLElement} */ (document.querySelector('header.top .brand'));
    return { name: m.name, short: m.short_name, version: m.version, brand: brand.textContent?.trim(), header: /** @type {HTMLElement} */ (document.querySelector('header.top')).textContent ?? '' };
  });
  check(
    /^\d+(\.\d+){0,3}$/.test(ver.version) && ver.short === `${ver.name} ${ver.version}`,
    `侧边栏标题栏的文字（manifest 的 short_name）是"名字 + 版本号"：${ver.short}（version：${ver.version}）`,
  );
  check(ver.brand === 'TubeMuse' && !ver.header.includes(ver.version), `页面里的头部照旧，不重复写版本号（品牌名：${ver.brand}）`);

  // 开着过零点：不用重新打开，自己换成第二天；不是节气日时写离下一个节气还有几天
  await page.waitForFunction(() => document.querySelector('[data-testid=today]')?.textContent?.startsWith('2026年12月8日'), undefined, { timeout: 15_000, polling: 250 }).catch(() => undefined);
  const next = await line(page);
  check(next === '2026年12月8日 · 农历十月三十 · 丙午年 · 马年 · 14天后冬至', `开着过了零点：${next}`);

  // 窄面板：整行折成几行，不出横向滚动条，也不把一段从中间断开
  await page.setViewportSize({ width: 300, height: 700 });
  const narrow = await page.evaluate(() => {
    const el = /** @type {HTMLElement} */ (document.querySelector('[data-testid=today]'));
    const parts = [...el.querySelectorAll('.today-part')].map((p) => p.getClientRects().length);
    return { overflow: document.documentElement.scrollWidth > window.innerWidth, wrapped: el.getBoundingClientRect().height > 24, partsWhole: parts.every((n) => n === 1), parts: parts.length };
  });
  check(!narrow.overflow && narrow.wrapped && narrow.partsWhole && narrow.parts === 5, `300px 宽：折成多行、每一段完整、没有横向滚动条（${JSON.stringify(narrow)}）`);
  await page.close();

  // 下一次打开是另一天：按当时的日期现算，不是上一次打开时的结果（春节当天换干支和生肖）
  const later = await openAt(new Date(2027, 1, 6, 9, 0, 0));
  const reopened = await line(later);
  check(reopened === '2027年2月6日 · 农历正月初一 · 丁未年 · 羊年 · 13天后雨水', `改天再打开（2027 年春节）：${reopened}`);
  const stored = await later.evaluate(async () => JSON.stringify(await /** @type {any} */ (globalThis).chrome.storage.local.get(null)));
  check(!stored.includes('农历') && !stored.includes('丙午') && !stored.includes('丁未'), '日期不存进本机存储（每次现算）');
  await later.close();

  // 不拨时钟：就是今天
  const real = await context.newPage();
  await real.goto(`chrome-extension://${extId}/sidepanel.html`);
  await real.getByTestId('today').waitFor({ timeout: 10_000 });
  const now = new Date();
  const days = [now, new Date(now.getTime() - 60_000)].map((d) => `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`);
  const realLine = (await line(real)) ?? '';
  check(days.some((d) => realLine.startsWith(`${d} · 农历`)), `不拨时钟时是今天：${realLine}`);
  await real.close();
}
