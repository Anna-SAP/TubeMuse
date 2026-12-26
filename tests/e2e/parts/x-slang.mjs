// @ts-check
// 悬停翻译的疑似俚语提醒（DECISIONS §138）：用户截图里的「Banger.」译成「班格。」——译文下面提醒一行，「查 UD」开新标签页，「解释」点了才问一次大模型、
// 连点和移开都不重复问、迟到的不画到别的帖子上，推荐译法一键存进术语表后马上重译。不命中的帖子浮层和原来一样。翻译接口和大模型都是假的。
import { join } from 'node:path';
import { check, MOCK, shots } from '../harness.mjs';
import { X_TS, X_TS_PATH, X_TR_REUSED, xSlangGate, xTipFrame, xTipFrameOk } from '../x-translate-page.mjs';

/** @param {import('../harness.mjs').Harness} t */
export async function xSlang(t) {
  const { context, options, requests, consoleErrors, sw } = t;
  const panel = await t.openPanel();
  const HOST = '[data-tubemuse="x-context"]';

  console.log('\n[疑似俚语提醒（DECISIONS §138）：设置页的开关默认开着，写明什么时候才发出去]');
  const toggle = options.getByTestId('xtranslate-slang');
  check(await toggle.isChecked(), '"疑似俚语提醒"默认勾着');
  const note = (await options.getByTestId('xtranslate-slang-note').textContent()) ?? '';
  check(note.includes('判定在本机，不发请求') && note.includes('都只在你点的时候才发生'), '写明判定在本机，两个按钮点了才有动静');
  check(((await options.getByTestId('egress-xcontext-script').textContent()) ?? '').includes('www.urbandictionary.com'), '"网络出口"写明「查 UD」由浏览器打开哪个网站');

  await sw.evaluate(() => {
    const g = /** @type {any} */ (globalThis);
    g.__ts = [];
    g.Translator = {
      availability: async () => 'available',
      create: async () => ({ translate: async (/** @type {string} */ s) => (g.__ts.push(s), s === 'Banger.' ? '班格。' : `译：${s.replace(/[a-z]+/gi, '字')}`) }),
    };
  });
  const asked = () => /** @type {Promise<string[]>} */ (sw.evaluate(() => /** @type {any} */ (globalThis).__ts));
  const llm = () => requests.filter((r) => r.path === '/anthropic/v1/messages' && r.body.includes('X 俚语解释员'));

  const [page] = await Promise.all([context.waitForEvent('page'), panel.evaluate((u) => /** @type {any} */ (globalThis).chrome.tabs.create({ url: u, active: true }), `${MOCK}${X_TS_PATH}`)]);
  page.on('pageerror', (e) => consoleErrors.push(`x-slang pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(`x-slang: ${m.text()}`));
  await page.waitForLoadState('load');
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.waitForFunction((n) => document.querySelectorAll('[data-tubemuse="x-context"]').length === n, Object.keys(X_TS).length, { timeout: 8000 });
  await page.waitForTimeout(600);
  const before = requests.length;
  /** @typedef {{ el: string }} Card */
  const tip = (/** @type {Card} */ c) => page.locator(`#${c.el} ${HOST} .tip`);
  const body = (/** @type {Card} */ c) => tip(c).locator('[data-tip-part="post"]');
  const block = (/** @type {Card} */ c) => tip(c).locator('[data-tip-slang]');
  const btn = (/** @type {Card} */ c, /** @type {string} */ name) => tip(c).getByRole('button', { name, exact: true });
  const away = () => page.mouse.move(1190, 890);
  /** 停上去等到译文，再把鼠标从正文平移进浮层 */
  const enter = async (/** @type {Card} */ c) => {
    await page.bringToFront();
    await away();
    await page.waitForTimeout(400);
    const text = await page.locator(`#${c.el} .text`).boundingBox();
    const y = (text?.y ?? 0) + 8;
    await page.mouse.move((text?.x ?? 0) + 20, y);
    await body(c).waitFor({ timeout: 5000 });
    const box = await tip(c).boundingBox();
    await page.mouse.move((box?.x ?? 0) - 12, y);
    await page.mouse.move((box?.x ?? 0) + 12, y + 4, { steps: 4 });
  };

  console.log('\n[疑似俚语提醒：命中的在译文下面提醒一行、列出词；没命中的浮层和原来一样]');
  await enter(X_TS.banger);
  check((await body(X_TS.banger).textContent()) === '班格。', '译文正文没有改');
  const says = (await block(X_TS.banger).textContent()) ?? '';
  check(says === '疑似俚语/黑话，译文不一定准「Banger」查 UD解释', `提醒：${says}`);
  const order = await tip(X_TS.banger).evaluate((el) => [...el.children].map((c) => c.className));
  check(order.join(' ') === 'body slang foot terms', `排在译文下面、小字上面：${order.join(' ')}`);
  await page.screenshot({ path: join(shots, 'x-slang-01-hint.png') });
  await enter(X_TS.plain);
  const plain = await tip(X_TS.plain).evaluate((el) => [...el.children].map((c) => c.className));
  check(plain.join(' ') === 'body foot terms', `没有可疑词：只有原来那几样：${plain.join(' ')}`);
  check(requests.length === before, '到这里一个请求都没发');

  console.log('\n[疑似俚语提醒：「查 UD」在新标签页打开那个词条]');
  await enter(X_TS.banger);
  // 扩展新开的标签页，第一个请求赶在测试的网络护栏接上之前就发出去了，会真的连到 Urban Dictionary。
  // 所以在后台把 tabs.create 包一层：记下扩展要开的网址和位置，照样开一个标签页，只是换成空白页，绝不出网。
  await sw.evaluate(() => {
    const g = /** @type {any} */ (globalThis);
    g.__udCreate = g.chrome.tabs.create;
    g.__ud = [];
    g.chrome.tabs.create = (/** @type {any} */ props) => {
      g.__ud.push(props);
      return g.__udCreate.call(g.chrome.tabs, { ...props, url: 'about:blank' });
    };
    if (g.chrome.tabs.create === g.__udCreate) throw new Error('tabs.create 没有换成记录用的那一个');
  });
  const [ud] = await Promise.all([context.waitForEvent('page'), btn(X_TS.banger, '查 UD').click()]);
  const opened = /** @type {any[]} */ (
    await sw.evaluate(() => {
      const g = /** @type {any} */ (globalThis);
      g.chrome.tabs.create = g.__udCreate;
      return g.__ud;
    })
  );
  check(opened.length === 1 && opened[0].url === 'https://www.urbandictionary.com/define.php?term=banger', `只开一个标签页，网址：${opened.map((o) => o.url).join(' ')}`);
  check(opened[0]?.index > 0 && typeof opened[0]?.windowId === 'number', `开在这个标签页的右边：index ${opened[0]?.index}`);
  await ud.close();

  console.log('\n[疑似俚语提醒：「解释」点了才问，连点、移开都不重复问；迟到的结果记着，再停上来就有]');
  let release = () => undefined;
  const hold = () => {
    xSlangGate.ready = new Promise((r) => (release = () => void r(undefined)));
  };
  hold();
  await enter(X_TS.banger);
  await btn(X_TS.banger, '解释').click();
  await btn(X_TS.banger, '正在解释…').waitFor({ timeout: 3000 });
  check(await btn(X_TS.banger, '正在解释…').isDisabled(), '等的时候按钮按不动');
  await page.waitForTimeout(700);
  check(await tip(X_TS.banger).isVisible(), '鼠标还在浮层里：等着的时候不收');
  await away();
  await page.waitForTimeout(500);
  check((await page.locator('.tip').count()) === 0, '移开：照常收起');
  await enter(X_TS.banger);
  check(await btn(X_TS.banger, '正在解释…').isDisabled(), '再停上来还在等，没有重新问');
  release();
  const means = block(X_TS.banger).locator('[data-tip-means]');
  await means.waitFor({ timeout: 5000 });
  check((await means.textContent()) === '<b>「Banger」</b>在这里是夸它非常出色' && (await means.locator('*').count()) === 0, `大模型的话只当文字：${await means.textContent()}`);
  const frame = await tip(X_TS.banger).evaluate(xTipFrame);
  check(xTipFrameOk(frame), `有俚语提醒和解释时，绿框照旧（DECISIONS §147）：${JSON.stringify(frame)}`);
  const told = (await block(X_TS.banger).textContent()) ?? '';
  check(told.includes('推荐译法：神作') && told.includes('claude-opus-5-6') && told.includes('$0.00') && told.includes('没有联网核实'), `推荐译法存之前就看得到，写明模型和花费：${told}`);
  check(llm().length === 1, `一共只问了一次：${llm().length}`);
  const sent = llm()[0]?.body ?? '';
  check(sent.includes('Banger') && sent.includes('班格。') && !sent.includes('delulu') && !sent.includes('rizz') && !sent.includes('/status/'), '发出去的只有这一条和机器译文，没有别的帖子、没有链接');
  await page.screenshot({ path: join(shots, 'x-slang-02-explained.png') });

  console.log('\n[疑似俚语提醒：X 把元素换成别的帖子之后才答上来的，不画到别的帖子上]');
  hold();
  await enter(X_TS.late);
  await btn(X_TS.late, '解释').click();
  await btn(X_TS.late, '正在解释…').waitFor({ timeout: 3000 });
  await page.evaluate(([el, user, id, text]) => /** @type {any} */ (window).__reuse(el, user, id, text), [X_TS.late.el, X_TR_REUSED.user, X_TR_REUSED.id, 'another rizz post']);
  await page.waitForFunction((el) => !document.querySelector(`#${el} [data-tubemuse="x-context"]`)?.shadowRoot?.querySelector('.tip'), X_TS.late.el, { timeout: 3000 });
  await enter(X_TS.late);
  release();
  await page.waitForTimeout(500);
  check((await block(X_TS.late).textContent()) === '疑似俚语/黑话，译文不一定准「rizz」查 UD解释', `换上来的那一条：还是没解释过的样子：${await block(X_TS.late).textContent()}`);

  console.log('\n[疑似俚语提醒：推荐译法一键存进术语表 → 马上重译、加底色、这个词不再提醒]');
  await enter(X_TS.banger);
  const n = (await asked()).length;
  await btn(X_TS.banger, '存进术语表').click();
  await body(X_TS.banger).filter({ hasText: '神作' }).waitFor({ timeout: 5000 });
  check((await body(X_TS.banger).locator('mark').allTextContents()).join() === '神作' && (await block(X_TS.banger).count()) === 0, `重译后用上了推荐译法、有底色，提醒没了：${await tip(X_TS.banger).textContent()}`);
  check((await asked()).length === n, '整条就是这个词：不用再译');
  await page.waitForTimeout(800);
  check(await tip(X_TS.banger).isVisible(), '鼠标没动：浮层变矮了也不跟着关');
  const row = options.locator('[data-testid="xglossary-row"][data-source="Banger"]');
  await row.waitFor({ timeout: 3000 });
  check((await row.locator('input').nth(1).inputValue()) === '神作', '设置页的术语表里有这一条');
  await page.screenshot({ path: join(shots, 'x-slang-03-saved.png') });

  console.log('\n[疑似俚语提醒：推荐译法像一整句 → 和手填的一样先核对，打开表单、填好、说明，不直接存]');
  await enter(X_TS.wordy);
  await btn(X_TS.wordy, '解释').click();
  await btn(X_TS.wordy, '存进术语表').click();
  const form = tip(X_TS.wordy).locator('[data-tip-term]');
  await form.locator('.err').filter({ hasText: '不是整句的译文' }).waitFor({ timeout: 3000 });
  check((await form.locator('input').nth(0).inputValue()) === 'delulu' && (await form.locator('input').nth(1).inputValue()).startsWith('他们又一次'), '表单里填好了原文词和推荐译法，由你改');
  check((await options.locator('[data-testid="xglossary-row"][data-source="delulu"]').count()) === 0, '没有存');
  await page.keyboard.press('Escape');
  await form.waitFor({ state: 'detached', timeout: 3000 });
  check(((await block(X_TS.wordy).textContent()) ?? '').includes('自嘲式地'), '取消之后解释还在');

  console.log('\n[疑似俚语提醒：窄屏上也点得到]');
  await page.setViewportSize({ width: 640, height: 900 });
  await page.mouse.move(635, 890);
  await page.waitForTimeout(400);
  await page.locator(`#${X_TS.late.el} .text`).hover();
  await btn(X_TS.late, '解释').waitFor({ timeout: 5000 });
  const at = await btn(X_TS.late, '解释').boundingBox();
  await page.mouse.move((at?.x ?? 0) + 6, (at?.y ?? 0) + 6, { steps: 8 });
  await btn(X_TS.late, '解释').click();
  await block(X_TS.late).locator('[data-tip-means]').waitFor({ timeout: 5000 });
  const low = await tip(X_TS.late).boundingBox();
  check(!!low && low.x >= 0 && low.x + low.width <= 640 && low.y + low.height <= 900, `解释出来后浮层整个在屏幕里：${JSON.stringify(low)}`);
  await page.waitForTimeout(500);
  check(await tip(X_TS.late).isVisible(), '浮层变高之后还开着');
  await page.screenshot({ path: join(shots, 'x-slang-04-narrow.png') });
  await page.setViewportSize({ width: 1200, height: 900 });

  console.log('\n[疑似俚语提醒：在设置里关掉 → 不提醒；再打开 → 又有了]');
  const flip = async (/** @type {boolean} */ on) => {
    await options.bringToFront();
    await toggle.setChecked(on);
    await sw.evaluate(async (want) => {
      const { local } = /** @type {any} */ (globalThis).chrome.storage;
      for (let i = 0; i < 50 && (await local.get('settings')).settings?.xContext?.slangHint !== want; i++) await new Promise((done) => setTimeout(done, 100));
    }, on);
  };
  await flip(false);
  await enter(X_TS.wordy);
  check((await block(X_TS.wordy).count()) === 0 && (await body(X_TS.wordy).count()) === 1, '关掉：只有译文');
  await flip(true);
  await enter(X_TS.wordy);
  await block(X_TS.wordy).waitFor({ timeout: 3000 });
  check(true, '再打开：提醒回来了，不用刷新');

  const others = requests.slice(before).filter((r) => r.path !== '/anthropic/v1/messages');
  check(others.length === 0 && llm().length === 4, `除了点「解释」的 4 次，没有任何请求：${llm().length} 次，另有 ${others.map((r) => r.path).join(' ') || '无'}`);
  const side = await page.evaluate(() => ({ logs: /** @type {any} */ (window).__logs, clicks: /** @type {any} */ (window).__nativeClicks }));
  check(side.logs === 0 && side.clicks === 0, `不往控制台写、不点 X 的东西：${JSON.stringify(side)}`);
  await page.close();
}
