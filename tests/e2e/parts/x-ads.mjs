// @ts-check
// 隐藏广告帖（DECISIONS §131）：仿 X 首页时间线（tests/e2e/x-ads-page.mjs，虚拟滚动、格子反复用）上，两条都满足的广告整张折叠、不占高度；
// 只满足一条的、名字 / 正文 / 引用 / 链接卡片里写着"广告"的一张都不藏；元素换成正常帖、关掉开关时马上恢复。
import { join } from 'node:path';
import { check, MOCK, shots } from '../harness.mjs';
import { X_ADS_HIDE, X_ADS_KEEP, X_ADS_ORDER, X_ADS_PATH, X_ADS_REUSED, X_ADS_REUSED_ARTICLE, X_ADS_REUSED_TIME } from '../x-ads-page.mjs';

/** @param {import('../harness.mjs').Harness} t */
export async function xAds(t) {
  const { context, options, requests, consoleErrors } = t;
  const panel = await t.openPanel();
  const H = X_ADS_HIDE;
  const K = X_ADS_KEEP;

  console.log('\n[隐藏广告帖：设置页"25. X 上下文解读"里有开关，默认勾着]');
  await options.bringToFront();
  const box = options.getByTestId('xcontext-hide-ads');
  check(await box.isChecked(), '设置页"隐藏广告帖"默认勾着');
  const note = (await options.getByTestId('xcontext-hide-ads-note').textContent()) ?? '';
  check(note.includes('两条都满足才藏') && note.includes('Promoted') && note.includes('広告') && note.includes('广告照旧显示'), `说明写着怎么认、哪几种界面语言：${note.slice(0, 60)}…`);

  const sentBefore = requests.length;
  const [page] = await Promise.all([context.waitForEvent('page'), panel.evaluate((u) => /** @type {any} */ (globalThis).chrome.tabs.create({ url: u, active: true }), `${MOCK}${X_ADS_PATH}`)]);
  page.on('pageerror', (e) => consoleErrors.push(`x-ads pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(`x-ads: ${m.text()}`));
  await page.waitForLoadState('load');
  // 高一点的窗口：开头那十几张一次都在页面上
  await page.setViewportSize({ width: 900, height: 2600 });

  /** 页面上现在的卡片：高度、有没有徽章 */
  const read = () =>
    page.evaluate(() =>
      Object.fromEntries(
        [...document.querySelectorAll('article[id]')].map((a) => {
          const host = a.querySelector('[data-tubemuse="x-context"]');
          return [a.id, { height: Math.round(a.getBoundingClientRect().height), cell: /** @type {HTMLElement} */ (a.closest('li')).offsetHeight, badge: host?.shadowRoot?.querySelector('.badge')?.textContent ?? '' }];
        }),
      ),
    );
  /** 相邻两格之间没有空当（按画出来的位置；徽章放上去、X 重新摆位置要一两帧，等它摆好） */
  const packed = () =>
    page
      .waitForFunction(
        () => {
          const rows = [...document.querySelectorAll('li[data-index]')].map((l) => l.getBoundingClientRect()).sort((x, y) => x.top - y.top || x.bottom - y.bottom);
          return rows.length > 1 && rows.slice(1).every((r, i) => Math.abs(r.top - (rows[i]?.bottom ?? 0)) <= 1);
        },
        null,
        { timeout: 5000 },
      )
      .then(
        () => true,
        () => false,
      );
  const hiddenNow = async (/** @type {string[]} */ els) => {
    await page.waitForFunction((ids) => ids.every((id) => document.getElementById(id)?.getBoundingClientRect().height === 0), els, { timeout: 8000 });
    // 等虚拟列表把下面的挪上来
    await page.waitForTimeout(150);
  };
  const shownNow = async (/** @type {string[]} */ els) => {
    await page.waitForFunction((ids) => ids.every((id) => (document.getElementById(id)?.getBoundingClientRect().height ?? 0) > 0), els, { timeout: 8000 });
    await page.waitForTimeout(150);
  };
  const top = [H.zh.el, H.en.el, H.ja.el, H.old.el];

  console.log('\n[隐藏广告帖：没有帖子链接 + 作者栏右边有「广告」标记 → 整张折叠，不留空白]');
  await hiddenNow(top);
  await page.waitForFunction((id) => !!document.getElementById(id)?.querySelector('[data-tubemuse="x-context"]'), K.last.el, { timeout: 8000 });
  const r1 = await read();
  for (const [c, what] of /** @type {const} */ ([[H.zh, '简体中文「广告」'], [H.en, '英文「Ad」'], [H.ja, '日文「広告」'], [H.old, '带着 X 标记的那一版结构、「Promoted」']])) check(r1[c.el]?.height === 0 && r1[c.el]?.cell === 0, `${what}：藏了，那一格高度是 0`);
  check(await packed(), '下面的卡片补上来，两张之间没有空当');

  console.log('\n[隐藏广告帖：误藏后果重——只满足一条的、别处写着这几个词的，一张都不藏]');
  const kept = /** @type {const} */ ([
    [K.first, '独立帖', '正常帖'],
    [K.named, '独立帖', '名字就叫「广告」的正常帖'],
    [K.words, '引用', '正文、引用的原帖、链接卡片里写着「广告」「Promoted」「Ad」的正常帖'],
    [K.labelled, '独立帖', '右上角有标记、但带着帖子链接（只满足一条）'],
    [K.foreign, '', '没有帖子链接、右上角的字不认得（没有把握的界面语言）：不藏，也不加徽章'],
    [K.trapName, '', '没有帖子链接、没有标记，名字叫「广告」：不藏，也不加徽章'],
    [K.trapText, '', '没有帖子链接、没有标记，不带 lang 的正文就是「广告」：不藏，也不加徽章'],
    [K.trapCard, '', '没有帖子链接、没有标记，链接卡片和它的按钮上写着「Promoted」：不藏，也不加徽章'],
    [K.last, '独立帖', '广告下面的正常帖'],
  ]);
  for (const [c, badge, what] of kept) check((r1[c.el]?.height ?? 0) > 100 && r1[c.el]?.badge === badge, `${what}${badge ? `（徽章「${badge}」照旧）` : ''}${r1[c.el]?.badge === badge ? '' : `，实际徽章是"${r1[c.el]?.badge}"、高 ${r1[c.el]?.height}`}`);
  await page.screenshot({ path: join(shots, 'x-ads-01-hidden.png') });

  console.log('\n[隐藏广告帖：「检查 X 页面」报出藏了几张]');
  const diag = async () => {
    await options.bringToFront();
    await options.getByTestId('xcontext-diag').click();
    await options.waitForFunction(() => !(/** @type {HTMLButtonElement} */ (document.querySelector('[data-testid="xcontext-diag"]')).disabled) && !!document.querySelector('[data-testid="xcontext-diag-text"]'), null, { timeout: 8000 });
    return { verdict: (await options.getByTestId('xcontext-diag-verdict').textContent()) ?? '', text: await options.getByTestId('xcontext-diag-text').inputValue() };
  };
  const adLine = (/** @type {string} */ text) => text.split('\n').find((l) => l.startsWith('隐藏广告帖：')) ?? '';
  const d1 = await diag();
  check(d1.verdict.includes('藏了 4 张广告帖'), `结论里写着：${d1.verdict}`);
  check(adLine(d1.text).includes('开着，这一页现在藏着 4 张（这个标签页打开以来一共藏过 4 张）') && adLine(d1.text).includes('没认出广告标记 4 张') && adLine(d1.text).includes('带着帖子链接 1 张'), `明细：${adLine(d1.text)}`);
  check([...Object.values(H), ...Object.values(K)].every((c) => !d1.text.includes(c.user)) && !d1.text.includes('推销的正文'), '检查结果里没有广告主的用户名和广告的文字');

  console.log('\n[隐藏广告帖：往下滚出来的广告从没占过高度（不闪、不跳）；滚回来仍藏着]');
  await page.bringToFront();
  await page.setViewportSize({ width: 900, height: 900 });
  const farIndex = X_ADS_ORDER.indexOf(H.far);
  await page.evaluate(() => (/** @type {any} */ (window).__measured = {}));
  for (let i = 0; i < 40 && !(await page.locator(`#${H.far.el}`).count()); i++) {
    await page.mouse.move(300, 400);
    await page.mouse.wheel(0, 500);
    await page.waitForTimeout(80);
  }
  await hiddenNow([H.far.el]);
  const far = await page.evaluate((id) => ({ measured: /** @type {any} */ (window).__measured[id], cells: document.querySelectorAll('li').length }), H.far.el);
  check(Array.isArray(far.measured) && far.measured.length > 0 && far.measured.every((/** @type {number} */ h) => h === 0), `第 ${farIndex + 1} 条是滚到才加载的广告：X 量到的高度一直是 0（${JSON.stringify(far.measured)}）`);
  check((await page.locator(`#${H.zh.el}`).count()) === 0 && far.cells < X_ADS_ORDER.length, `（虚拟滚动：开头那几张已经滚出去，${far.cells} 个格子轮着用）`);
  const scrolled = await read();
  check(Object.entries(scrolled).every(([id, v]) => (id === H.far.el ? v.height === 0 : v.height > 100)), `格子装过广告、又装上正常帖：正常帖都看得见（${Object.keys(scrolled).length} 张）`);
  check(await packed(), '滚过之后两张之间仍没有空当');
  await page.evaluate(() => (/** @type {any} */ (window).__measured = {}));
  for (let i = 0; i < 40 && (await page.evaluate(() => scrollY)) > 0; i++) {
    await page.mouse.wheel(0, -500);
    await page.waitForTimeout(80);
  }
  await hiddenNow([H.zh.el, H.en.el]);
  const back = await page.evaluate((ids) => ids.flatMap((id) => /** @type {any} */ (window).__measured[id] ?? []), top);
  check(back.length > 0 && back.every((/** @type {number} */ h) => h === 0), `滚回来重新加载的广告也没有先占高度再收起（${JSON.stringify(back)}）`);
  await page.setViewportSize({ width: 900, height: 2600 });
  await hiddenNow(top);
  const d2 = await diag();
  check(adLine(d2.text).includes('这一页现在藏着 4 张（这个标签页打开以来一共藏过 5 张）'), `滚回来的同一张不重复数：${adLine(d2.text)}`);
  await page.bringToFront();

  console.log('\n[隐藏广告帖：藏过的元素换成正常帖 → 恢复显示、徽章也有；正常帖的元素换成广告 → 藏]');
  await page.evaluate(([id, when, text]) => /** @type {any} */ (window).__toPost(id, when, text), [H.zh.el, X_ADS_REUSED_TIME, X_ADS_REUSED.text]);
  await shownNow([H.zh.el]);
  await page.waitForFunction((id) => !!document.getElementById(id)?.querySelector('[data-tubemuse="x-context"]'), H.zh.el, { timeout: 8000 });
  const r2 = await read();
  check((r2[H.zh.el]?.height ?? 0) > 100 && r2[H.zh.el]?.badge === '独立帖', `同一个 <article> 换成了正常帖：恢复显示，徽章「${r2[H.zh.el]?.badge}」`);
  await page.evaluate(([id, html]) => /** @type {any} */ (window).__swap(id, html), [H.en.el, X_ADS_REUSED_ARTICLE]);
  await shownNow([X_ADS_REUSED.el]);
  check(((await read())[X_ADS_REUSED.el]?.height ?? 0) > 100, '外面那一层没换、里面换成另一条正常帖：恢复显示');
  await page.evaluate(([id, label]) => /** @type {any} */ (window).__toAd(id, label), [K.first.el, '广告']);
  await hiddenNow([K.first.el]);
  // 藏是页面一变就做的，拿掉徽章要等下一轮扫描（最多晚 0.25 秒）：等到它真的没了，等不到就算失败
  await page.waitForFunction((id) => !document.getElementById(id)?.querySelector('[data-tubemuse="x-context"]'), K.first.el, { timeout: 8000 });
  check(((await read())[K.first.el]?.badge ?? '') === '', '正常帖的元素换成了广告：藏起来，徽章也拿掉');

  console.log('\n[隐藏广告帖：关掉开关立即恢复，正常帖和徽章不受影响；再打开又藏]');
  const before = await read();
  await options.bringToFront();
  await box.uncheck();
  await page.bringToFront();
  await shownNow([K.first.el, H.ja.el, H.old.el]);
  const off = await read();
  const normal = [K.named.el, K.words.el, K.labelled.el, K.last.el, H.zh.el];
  check([K.first.el, H.ja.el, H.old.el].every((id) => (off[id]?.height ?? 0) > 100), '关掉后广告马上都回来');
  check(normal.every((id) => off[id]?.badge === before[id]?.badge && off[id]?.badge !== ''), '正常帖的徽章照旧');
  check((await page.evaluate(() => [...document.querySelectorAll('.wrap, article, li')].filter((e) => /** @type {HTMLElement} */ (e).style.display).length)) === 0, '页面元素上不留 display 样式');
  check(adLine((await diag()).text).startsWith('隐藏广告帖：关着，一张都没藏；这一页认得出的广告 3 张'), '「检查 X 页面」写明关着');
  await box.check();
  await page.bringToFront();
  await hiddenNow([K.first.el, H.ja.el, H.old.el]);
  check(true, '再打开：又藏起来');
  await options.bringToFront();
  await options.getByTestId('xcontext-enabled').uncheck();
  await options.waitForFunction(() => /** @type {HTMLInputElement | null} */ (document.querySelector('[data-testid="xcontext-hide-ads"]'))?.disabled, null, { timeout: 5000 });
  check(await box.isDisabled(), '整个"X 上下文解读"关掉时，这个开关跟着停用');
  await page.bringToFront();
  await shownNow([K.first.el, H.ja.el, H.old.el]);
  check((await page.locator('[data-tubemuse]').count()) === 0, '整个关掉：广告恢复，徽章拿走');
  await options.bringToFront();
  await options.getByTestId('xcontext-enabled').check();
  await page.bringToFront();
  await hiddenNow([K.first.el]);

  const side = await page.evaluate(() => ({ logs: /** @type {any} */ (window).__logs, clicks: /** @type {any} */ (window).__nativeClicks }));
  check(side.logs === 0 && side.clicks === 0, `不点 X 的任何东西（包括广告），不往控制台写：${JSON.stringify(side)}`);
  const sent = requests.slice(sentBefore).filter((r) => r.path.startsWith('/xpage/') && r.path !== '/xpage/home');
  check(sent.length === 0 && !requests.slice(sentBefore).some((r) => r.path === '/anthropic/v1/messages'), '藏广告不发任何请求');
  await page.close();
  await panel.bringToFront();
}
