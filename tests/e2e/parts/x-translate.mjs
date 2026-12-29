// @ts-check
// X 帖子悬停翻译（DECISIONS §134）：仿 X 首页时间线（tests/e2e/x-translate-page.mjs）上，停满时间才弹、移开就收、中文帖不弹、译过的不再译、
// 语言包没下载时照实说并带去设置页下载、迟到的译文不画到别的帖子上、和「回复」预览不叠、关掉后什么都没有。
// 测试用的 Chromium 里有 Translator 接口但下载不了语言包：在后台和设置页里换成假的（记下创建了几次、交来了什么文字）。
import { join } from 'node:path';
import { check, MOCK, shots } from '../harness.mjs';
import { X_TR, X_TR_PATH, X_TR_REUSED, xTipFrame, xTipFrameOk } from '../x-translate-page.mjs';

/** @param {import('../harness.mjs').Harness} t */
export async function xTranslate(t) {
  const { context, options, requests, consoleErrors, sw } = t;
  const panel = await t.openPanel();
  const HOST = '[data-tubemuse="x-context"]';

  console.log('\n[X 悬停翻译（DECISIONS §134）：设置页第 25 节默认开着，译成简体中文，停 0.6 秒]');
  check(await options.getByTestId('xtranslate-enabled').isChecked(), '"悬停翻译帖子"默认勾着');
  check((await options.getByTestId('xtranslate-to').inputValue()) === 'zh' && (await options.getByTestId('xtranslate-delay').inputValue()) === '600', '默认译成简体中文、停 0.6 秒');
  check(((await options.getByTestId('egress-xcontext-script').textContent()) ?? '').includes('文字不离开这台电脑，没有新的网络出口'), '"网络出口"写明文字不离开这台电脑');

  // 后台里的假翻译：en 的语言包有了，ja 的还没有。带 SLOW 的要等放行
  await sw.evaluate(() => {
    const g = /** @type {any} */ (globalThis);
    g.__tr = { ready: ['en'], created: 0, asked: [], release: () => undefined };
    g.Translator = {
      availability: async (/** @type {any} */ o) => (g.__tr.ready.includes(o.sourceLanguage) ? 'available' : 'downloadable'),
      create: async (/** @type {any} */ o) => {
        g.__tr.created++;
        return {
          translate: async (/** @type {string} */ s) => {
            g.__tr.asked.push(s);
            if (s.startsWith('SLOW')) await new Promise((r) => (g.__tr.release = () => r(undefined)));
            return `【${o.sourceLanguage}→${o.targetLanguage}】${s}`;
          },
        };
      },
    };
  });
  const asked = () => /** @type {Promise<string[]>} */ (sw.evaluate(() => /** @type {any} */ (globalThis).__tr.asked));

  const [page] = await Promise.all([context.waitForEvent('page'), panel.evaluate((u) => /** @type {any} */ (globalThis).chrome.tabs.create({ url: u, active: true }), `${MOCK}${X_TR_PATH}`)]);
  page.on('pageerror', (e) => consoleErrors.push(`x-translate pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(`x-translate: ${m.text()}`));
  await page.waitForLoadState('load');
  await page.setViewportSize({ width: 1200, height: 1400 });
  await page.waitForFunction((n) => document.querySelectorAll('[data-tubemuse="x-context"]').length === n, Object.keys(X_TR).length, { timeout: 8000 });
  await page.waitForTimeout(600);
  const text = (/** @type {{ el: string }} */ c) => page.locator(`#${c.el} .text`);
  const tip = (/** @type {{ el: string }} */ c) => page.locator(`#${c.el} ${HOST} .tip`);
  const tips = () => page.locator('.tip').count();
  const part = (/** @type {{ el: string }} */ c, /** @type {string} */ role) => tip(c).locator(`[data-tip-part="${role}"]`);
  const away = () => page.mouse.move(1190, 1390);
  const layout = () => page.evaluate(() => JSON.stringify([...document.querySelectorAll('article')].map((el) => { const r = el.getBoundingClientRect(); return [r.top, r.height]; })));
  const before = { layout: await layout(), requests: requests.length };
  /** 绿框（DECISIONS §147）：这个状态下四边都在，大小和里面的字没有因为它挪动 */
  const framed = async (/** @type {{ el: string }} */ c, /** @type {string} */ state, /** @type {'light' | 'dark'} */ theme = 'light') => {
    const f = await tip(c).evaluate(xTipFrame);
    check(xTipFrameOk(f, theme), `绿框（${state}）：${JSON.stringify(f)}`);
  };

  console.log('\n[X 悬停翻译：没停满就移开、快速划过 → 什么都不发生]');
  await text(X_TR.en).hover();
  await page.waitForTimeout(250);
  await away();
  await page.waitForTimeout(800);
  for (const c of Object.values(X_TR)) {
    await text(c).hover();
    await page.waitForTimeout(60);
  }
  await away();
  await page.waitForTimeout(800);
  check((await tips()) === 0 && (await asked()).length === 0, '没有浮层，一个字都没交给翻译');

  console.log('\n[X 悬停翻译：停满 → 卡片旁边弹出译文；链接、@提及、话题标签原样；移开就收；再停上来不重译]');
  await text(X_TR.en).hover();
  await part(X_TR.en, 'post').waitFor({ timeout: 5000 });
  const en = (await part(X_TR.en, 'post').textContent()) ?? '';
  check(en === '【en→zh】Models are getting <b>cheaper</b>, says @some_lab today.\n【en→zh】Second line. #OpenWeights example.com/post…', `译文：${JSON.stringify(en)}`);
  check((await part(X_TR.en, 'post').locator('*').count()) === 0 && (await part(X_TR.en, 'post').getAttribute('lang')) === 'zh-CN', '只有文字，帖子里的 HTML 写法原样当文字');
  const all = (await tip(X_TR.en).textContent()) ?? '';
  check(!all.includes('English Author') && !all.includes('tr_english') && !all.includes('55分钟') && all.includes('英语 → 简体中文') && all.includes('本机'), '不带作者名、用户名和时间；小字写明是本机译的');
  const box = await page.evaluate((id) => {
    const art = /** @type {HTMLElement} */ (document.getElementById(id));
    const p = /** @type {HTMLElement} */ (art.querySelector('[data-tubemuse="x-context"]')?.shadowRoot?.querySelector('.tip')).getBoundingClientRect();
    const c = art.getBoundingClientRect();
    return { beside: p.left >= c.right, onScreen: p.left >= 0 && p.top >= 0 && p.right <= innerWidth && p.bottom <= innerHeight };
  }, X_TR.en.el);
  check(box.beside && box.onScreen, `窗口宽时放在卡片右边，不盖正文：${JSON.stringify(box)}`);
  check((await layout()) === before.layout, '每张卡片的位置和高度都没变');
  await framed(X_TR.en, '译好了');
  await page.screenshot({ path: join(shots, 'x-translate-01-tip.png') });
  const n = (await asked()).length;
  await away();
  await page.waitForTimeout(100);
  check((await tips()) === 0, '移开立刻收起');
  await text(X_TR.en).hover();
  await part(X_TR.en, 'post').waitFor({ timeout: 5000 });
  check((await asked()).length === n, '同一条再停上来：直接显示，没有再译');
  await page.mouse.wheel(0, 40);
  await page.waitForFunction(() => scrollY > 0);
  await page.waitForTimeout(100);
  check((await tips()) === 0, '页面一滚就收起');
  await page.evaluate(() => window.scrollTo(0, 0));

  console.log('\n[X 悬停翻译：中文帖不弹；没标语言的按文字猜；引用的正文分段标明]');
  await text(X_TR.zh).hover();
  await page.waitForTimeout(1200);
  check((await tips()) === 0, '中文帖：不弹');
  await text(X_TR.short).hover();
  await part(X_TR.short, 'post').waitFor({ timeout: 5000 });
  check(((await tip(X_TR.short).textContent()) ?? '').includes('按文字猜'), '几个字、没标语言的：照样译，注明语言是猜的');
  await text(X_TR.quote).hover();
  await part(X_TR.quote, 'post').waitFor({ timeout: 5000 });
  const q = (await tip(X_TR.quote).textContent()) ?? '';
  check(q.startsWith('正文【en→zh】This is a big deal.') && q.includes(`引用 @${X_TR.quote.quote.user}`) && q.includes('还没下载「日语 → 简体中文」') && !q.includes('引用された人'), `正文和引用分两段；引用那种语言没有语言包，单独说明：${q}`);
  await framed(X_TR.quote, '分两段、有一段没译成');

  console.log('\n[X 悬停翻译：语言包没下载 → 照实说、不擅自下载 → 去设置页一键启用，有进度 → 回来就能译]');
  await context.addInitScript(() => {
    if (location.pathname !== '/options.html') return;
    const w = /** @type {any} */ (window);
    w.__dl = { created: [], done: [] };
    w.Translator = {
      availability: async (/** @type {any} */ o) => (w.__dl.done.includes(o.sourceLanguage) ? 'available' : 'downloadable'),
      create: (/** @type {any} */ o) => {
        w.__dl.created.push(`${o.sourceLanguage}→${o.targetLanguage}`);
        return new Promise((resolve) => {
          o.monitor({ addEventListener: (/** @type {string} */ _, /** @type {(e: { loaded: number }) => void} */ fn) => fn({ loaded: 0.42 }) });
          w.__dl.finish = () => {
            w.__dl.done.push(o.sourceLanguage);
            resolve({ translate: async (/** @type {string} */ s) => s, destroy: () => undefined });
          };
        });
      },
    };
  });
  const createdBefore = await sw.evaluate(() => /** @type {any} */ (globalThis).__tr.created);
  await text(X_TR.ja).hover();
  await tip(X_TR.ja).locator('[data-tip-problem="need_download"]').waitFor({ timeout: 5000 });
  check((await sw.evaluate(() => /** @type {any} */ (globalThis).__tr.created)) === createdBefore, '悬停时没有创建翻译器（创建就会触发下载）');
  await framed(X_TR.ja, '语言包没下载');
  const go = tip(X_TR.ja).getByRole('button', { name: '去设置页' });
  const at = await go.boundingBox();
  await page.mouse.move((at?.x ?? 0) + 5, (at?.y ?? 0) + 5, { steps: 4 });
  await page.waitForTimeout(500);
  check(await go.isVisible(), '有按钮可点时，鼠标移得进浮层');
  const [setup] = await Promise.all([context.waitForEvent('page'), go.click()]);
  await setup.waitForLoadState('load');
  const row = setup.getByTestId('xtranslate-pack-ja');
  await row.and(setup.locator('[data-state="downloadable"]')).waitFor({ timeout: 8000 });
  check((await setup.locator('[data-testid^="xtranslate-pack-"]').first().getAttribute('data-testid')) === 'xtranslate-pack-ja', '设置页打开在这一块，缺的那种语言排在最前面');
  // 术语表默认单独置顶在页面最上面（DECISIONS §155）：落点在第 25 节，它就在屏幕上方外面
  const spot = await setup.evaluate(() => {
    const bar = Math.round(document.querySelector('.options > .top')?.getBoundingClientRect().bottom ?? NaN);
    const top = (/** @type {string} */ s) => document.querySelector(s)?.getBoundingClientRect().top ?? NaN;
    return { bar, block: Math.round(top('[data-testid="xtranslate"] h3')), glossary: Math.round(top('[data-testid="xglossary"] h4')), view: innerHeight, focus: document.activeElement?.tagName };
  });
  check(spot.block < spot.view / 2 && spot.block > -40 && (spot.glossary > spot.block || spot.glossary < 0) && spot.focus === 'BODY', `落点还是悬停翻译这一区的顶部，不是术语表，也不抢光标：${JSON.stringify(spot)}`);
  await setup.getByTestId('xtranslate-download-ja').click();
  await row.locator('progress').waitFor({ timeout: 5000 });
  check(((await row.textContent()) ?? '').includes('42%'), `显示下载进度：${await row.textContent()}`);
  await setup.evaluate(() => /** @type {any} */ (window).__dl.finish());
  await row.and(setup.locator('[data-state="available"]')).waitFor({ timeout: 5000 });
  check(JSON.stringify(await setup.evaluate(() => /** @type {any} */ (window).__dl.created)) === '["ja→zh"]', '点一下只下载这一对，下载好写"已启用"');
  await setup.screenshot({ path: join(shots, 'x-translate-02-setup.png') });
  await setup.close();
  await sw.evaluate(() => /** @type {any} */ (globalThis).__tr.ready.push('ja'));
  await page.bringToFront();
  await away();
  await text(X_TR.ja).hover();
  await part(X_TR.ja, 'post').waitFor({ timeout: 5000 });
  check(((await part(X_TR.ja, 'post').textContent()) ?? '') === '【ja→zh】今日はいい天気ですね。', '不用刷新 X 页面，再停上去就译出来了');

  console.log('\n[X 悬停翻译：迟到的译文不画到别的帖子上；X 把元素换成别的帖子就收起]');
  await text(X_TR.slow).hover();
  await tip(X_TR.slow).waitFor({ timeout: 5000 });
  check(((await tip(X_TR.slow).textContent()) ?? '').includes('正在用本机翻译'), '还没译好时写着正在译');
  await framed(X_TR.slow, '正在译');
  await text(X_TR.en).hover();
  await part(X_TR.en, 'post').waitFor({ timeout: 5000 });
  await sw.evaluate(() => /** @type {any} */ (globalThis).__tr.release());
  await page.waitForTimeout(300);
  check((await tips()) === 1 && (await part(X_TR.en, 'post').textContent()) === en, '前一条后来才译好：开着的仍是现在这一条的译文');
  await page.evaluate(([el, user, id, body]) => /** @type {any} */ (window).__reuse(el, user, id, body), [X_TR.en.el, X_TR_REUSED.user, X_TR_REUSED.id, X_TR_REUSED.text]);
  await page.waitForFunction(() => !document.querySelector('#tr-en [data-tubemuse="x-context"]')?.shadowRoot?.querySelector('.tip'), null, { timeout: 3000 });
  check(true, '同一个元素换成了别的帖子：收起来');

  console.log('\n[X 悬停翻译：和「回复」徽章的原帖预览不叠在一起]');
  await text(X_TR.reply).hover();
  await part(X_TR.reply, 'post').waitFor({ timeout: 5000 });
  await page.locator(`#${X_TR.reply.el} ${HOST} .badge[data-kind="reply"]`).hover();
  await page.locator(`#${X_TR.reply.el} ${HOST} .peek`).waitFor({ state: 'visible', timeout: 5000 });
  await page.waitForTimeout(900);
  check((await tips()) === 0 && (await page.locator('.peek:popover-open').count()) === 1, '停到徽章上：译文收起，只剩原帖预览');
  await away();

  console.log('\n[X 悬停翻译：窄屏贴在卡片下面]');
  await page.setViewportSize({ width: 640, height: 1400 });
  await text(X_TR.quote).hover();
  await part(X_TR.quote, 'quote').waitFor({ timeout: 5000 });
  const narrow = await page.evaluate((id) => {
    const art = /** @type {HTMLElement} */ (document.getElementById(id));
    const p = /** @type {HTMLElement} */ (art.querySelector('[data-tubemuse="x-context"]')?.shadowRoot?.querySelector('.tip')).getBoundingClientRect();
    return { below: p.top >= art.getBoundingClientRect().bottom, onScreen: p.left >= 0 && p.right <= innerWidth && p.bottom <= innerHeight };
  }, X_TR.quote.el);
  check(narrow.below && narrow.onScreen, `不盖卡片，整个在屏幕里：${JSON.stringify(narrow)}`);
  await framed(X_TR.quote, '窄屏');
  await page.screenshot({ path: join(shots, 'x-translate-03-narrow.png') });
  await page.mouse.move(635, 1390);

  console.log('\n[X 悬停翻译的绿框（DECISIONS §147）：X 换成深色 → 绿框换成亮一些的]');
  await page.setViewportSize({ width: 1200, height: 1400 });
  for (const [name, bg] of [['纯黑', 'rgb(0, 0, 0)'], ['暗蓝', 'rgb(21, 32, 43)']]) {
    await page.evaluate((c) => (document.body.style.backgroundColor = c), bg);
    await page.locator(`#${X_TR.quote.el} ${HOST}[data-theme="dark"]`).waitFor({ timeout: 5000 });
    await away();
    await text(X_TR.quote).hover();
    await part(X_TR.quote, 'quote').waitFor({ timeout: 5000 });
    await framed(X_TR.quote, `${name}主题`, 'dark');
  }
  await page.screenshot({ path: join(shots, 'x-translate-04-dark.png') });
  await page.evaluate(() => (document.body.style.backgroundColor = ''));
  await page.locator(`#${X_TR.quote.el} ${HOST}[data-theme="light"]`).waitFor({ timeout: 5000 });
  await away();

  console.log('\n[X 悬停翻译：在设置里关掉 → 没有浮层，一个字都不译；徽章照旧]');
  await options.bringToFront();
  await options.getByTestId('xtranslate-enabled').uncheck();
  await page.bringToFront();
  const quiet = (await asked()).length;
  await page.waitForTimeout(300);
  await text(X_TR.short).hover();
  await page.waitForTimeout(1200);
  check((await tips()) === 0 && (await asked()).length === quiet && (await page.locator(HOST).count()) === Object.keys(X_TR).length, '关掉后停多久都不弹、不译，徽章还在');
  await options.bringToFront();
  await options.getByTestId('xtranslate-enabled').check();

  const side = await page.evaluate(() => ({ logs: /** @type {any} */ (window).__logs, clicks: /** @type {any} */ (window).__nativeClicks }));
  check(side.logs === 0 && side.clicks === 0, `不往控制台写、不点 X 的东西：${JSON.stringify(side)}`);
  // 「回复」预览本来就会取一次那条回复的帖子页；除此之外，这一整节没有任何请求（网络红线那一节另外核对没有发往别处的）
  const sent = requests.slice(before.requests).filter((r) => r.path !== `/xpage/${X_TR.reply.user}/status/${X_TR.reply.id}`);
  check(sent.length === 0, `整个过程没有为翻译发过任何请求${sent.length ? `：${sent.map((r) => r.path).join(' ')}` : ''}`);
  await page.close();
}
