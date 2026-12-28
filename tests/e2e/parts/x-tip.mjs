// @ts-check
// 悬停翻译的浮层放得下就不滚动，「加术语」的表单一打开就在眼前（DECISIONS §149）：照用户截图里那条——卡片比屏幕高、上面只剩一窄条——
// 全文一次看全；比整个屏幕还长的才滚动、高度用满；填术语、报错、换窗口大小、存好重译时都不搬家、不跳回开头。
// 「加术语」一次填几条（DECISIONS §150）：合格的存上、只重译一次，没存上的留在原处写明原因。翻译接口是假的（和 x-translate.mjs 一样）。
import { join } from 'node:path';
import { check, MOCK, shots } from '../harness.mjs';
import { X_TF, X_TF_PATH, xTipFrame, xTipFrameOk, xTipSpot } from '../x-translate-page.mjs';

/** @param {import('../harness.mjs').Harness} t */
export async function xTip(t) {
  const { context, options, requests, consoleErrors, sw } = t;
  const panel = await t.openPanel();
  const HOST = '[data-tubemuse="x-context"]';

  // 假翻译：每个英文词换成「译文」，前后加【】（照抄原文会被当成没译，术语就套不上）。hold 开着时等放行（看"正在译"的样子）
  await sw.evaluate(() => {
    const g = /** @type {any} */ (globalThis);
    g.__tf = { asked: [], gate: Promise.resolve(), release: () => undefined };
    g.Translator = { availability: async () => 'available', create: async () => ({ translate: async (/** @type {string} */ s) => (g.__tf.asked.push(s), await g.__tf.gate, `【${s.replace(/[a-z]+/gi, '译文')}】`) }) };
  });
  const [page] = await Promise.all([context.waitForEvent('page'), panel.evaluate((u) => /** @type {any} */ (globalThis).chrome.tabs.create({ url: u, active: true }), `${MOCK}${X_TF_PATH}`)]);
  page.on('pageerror', (e) => consoleErrors.push(`x-tip pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(`x-tip: ${m.text()}`));
  await page.waitForLoadState('load');
  await page.setViewportSize({ width: 800, height: 800 });
  await page.waitForFunction((n) => document.querySelectorAll('[data-tubemuse="x-context"]').length === n, Object.keys(X_TF).length, { timeout: 8000 });
  await page.waitForTimeout(600);
  const before = requests.length;
  /** @typedef {{ el: string }} Card */
  const tip = (/** @type {Card} */ c) => page.locator(`#${c.el} ${HOST} .tip`);
  const body = (/** @type {Card} */ c) => tip(c).locator('[data-tip-part="post"]');
  const spot = (/** @type {Card} */ c) => tip(c).evaluate(xTipSpot);
  const away = () => page.mouse.move(795, 5);
  /** 停到这张的正文开头，等译文 */
  const hover = async (/** @type {Card} */ c) => {
    await away();
    await page.waitForTimeout(400);
    const at = await page.locator(`#${c.el} .text`).boundingBox();
    await page.mouse.move((at?.x ?? 0) + 40, Math.max(12, (at?.y ?? 0) + 10));
    await body(c).waitFor({ timeout: 5000 });
  };
  /** 真的把鼠标移过去点浮层里的按钮 */
  const click = async (/** @type {Card} */ c, /** @type {string} */ name) => {
    const at = await tip(c).getByRole('button', { name, exact: true }).boundingBox();
    await page.mouse.move((at?.x ?? 0) + 6, (at?.y ?? 0) + 6, { steps: 6 });
    await page.mouse.down();
    await page.mouse.up();
  };
  const hold = () => sw.evaluate(() => { const g = /** @type {any} */ (globalThis).__tf; g.gate = new Promise((r) => (g.release = () => r(undefined))); });
  const release = () => sw.evaluate(() => /** @type {any} */ (globalThis).__tf.release());

  console.log('\n[悬停翻译的浮层（DECISIONS §149）：卡片比屏幕高、上面只剩一窄条 → 换到正文下面，全文一次看全]');
  await hover(X_TF.long);
  const strip = await page.evaluate((id) => Math.round(document.getElementById(id)?.getBoundingClientRect().top ?? 0), X_TF.long.el);
  const long = await spot(X_TF.long);
  check(strip >= 96 + 16 && strip < long.height, `上面那一条 ${strip} 像素，放不下 ${long.height} 像素的浮层（以前会挤在那里滚动）`);
  check(long.hidden === 0 && long.onScreen && long.offText, `全文都露着、不滚动、不盖正文：${JSON.stringify(long)}`);
  check(((await body(X_TF.long).textContent()) ?? '').split('【').length === 6, '五段都在');
  await page.screenshot({ path: join(shots, 'x-tip-01-long.png') });

  console.log('\n[悬停翻译的浮层：点「加术语」→ 表单直接在眼前、光标在"原文词"，浮层没挪窝；存好重译也在原处]');
  const scrollY = await page.evaluate(() => window.scrollY);
  await click(X_TF.long, '加术语');
  await tip(X_TF.long).locator('[data-tip-term]').waitFor({ timeout: 3000 });
  const filling = await spot(X_TF.long);
  check(filling.form && filling.focus === '例如 LLM' && filling.hidden === 0 && filling.onScreen, `表单整个露着，光标在"原文词"：${JSON.stringify(filling)}`);
  check(filling.left === long.left && filling.top === long.top && filling.width === long.width, '还在原来的地方，只是往下长了');
  await page.screenshot({ path: join(shots, 'x-tip-02-form.png') });
  await page.keyboard.type('workers');
  await page.keyboard.press('Tab');
  await page.keyboard.type('工作节点');
  await hold();
  await click(X_TF.long, '保存并重译');
  await tip(X_TF.long).locator('.waiting').waitFor({ timeout: 5000 });
  const waiting = await spot(X_TF.long);
  check(waiting.top === long.top && waiting.left === long.left && waiting.height > long.height / 2 && (await body(X_TF.long).count()) === 1, `等着重译：旧译文变淡留在原处，没缩成一行：${JSON.stringify(waiting)}`);
  await page.waitForTimeout(500);
  await release();
  await body(X_TF.long).filter({ hasText: '工作节点' }).waitFor({ timeout: 5000 });
  const saved = await spot(X_TF.long);
  check(saved.top === long.top && saved.left === long.left && saved.hidden === 0 && (await tip(X_TF.long).locator('.waiting, [inert]').count()) === 0, `重译好了：还在原处，全文露着：${JSON.stringify(saved)}`);
  check((await page.evaluate(() => window.scrollY)) === scrollY, 'X 的页面一点没滚');

  console.log('\n[悬停翻译的浮层：比整个屏幕还长 → 才滚动，高度用满；不压着鼠标；移开照常收]');
  await page.locator(`#${X_TF.huge.el}`).evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 60));
  await page.waitForTimeout(400);
  await hover(X_TF.huge);
  const huge = await spot(X_TF.huge);
  check(huge.hidden > 0 && huge.height === huge.view - 16 && huge.onScreen && huge.scrolled === 0, `滚动着看，高度用满：${JSON.stringify(huge)}`);
  const mouse = await page.locator(`#${X_TF.huge.el} .text`).boundingBox();
  check(huge.left > (mouse?.x ?? 0) + 40 || huge.left + huge.width < (mouse?.x ?? 0) + 40, '没有压在鼠标上');
  await page.mouse.move(huge.left + huge.width / 2, 300, { steps: 6 });
  await page.waitForTimeout(400);
  await page.mouse.wheel(0, 20_000);
  await page.waitForTimeout(400);
  const bottom = await spot(X_TF.huge);
  check(bottom.scrolled > 0 && bottom.scrolled >= bottom.hidden - 1, `移得进去，滚得到底：${bottom.scrolled} / ${bottom.hidden}`);

  console.log('\n[悬停翻译的浮层：滚动着的点「加术语」→ 表单在眼前，不跳回开头；报错、换窗口大小、存好都是]');
  await click(X_TF.huge, '加术语');
  await tip(X_TF.huge).locator('[data-tip-term]').waitFor({ timeout: 3000 });
  const deep = await spot(X_TF.huge);
  check(deep.form && deep.focus === '例如 LLM' && deep.scrolled >= bottom.scrolled - 1, `表单整个露着，没跳回开头：${JSON.stringify(deep)}`);
  await page.screenshot({ path: join(shots, 'x-tip-03-huge-form.png') });
  const frame = await tip(X_TF.huge).evaluate(xTipFrame);
  check(xTipFrameOk(frame), `滚动着填术语时，绿框照旧（DECISIONS §147）：${JSON.stringify(frame)}`);
  await page.keyboard.press('Enter');
  await tip(X_TF.huge).locator('[data-tip-term] .err').filter({ hasText: '还没填' }).waitFor({ timeout: 3000 });
  const refused = await spot(X_TF.huge);
  check(refused.form && refused.scrolled > 0, `报错多出一行：表单还是整个露着：${JSON.stringify(refused)}`);
  await page.setViewportSize({ width: 640, height: 500 });
  await page.waitForTimeout(300);
  const small = await spot(X_TF.huge);
  check(small.form && small.onScreen && small.height === small.view - 16, `填到一半窗口变小（或放大页面）：跟着变，还在屏幕里：${JSON.stringify(small)}`);
  await page.setViewportSize({ width: 800, height: 800 });
  await page.waitForTimeout(300);
  await page.keyboard.type('substrate');
  await page.keyboard.press('Tab');
  await page.keyboard.type('底座');
  await click(X_TF.huge, '保存并重译');
  await body(X_TF.huge).filter({ hasText: '底座' }).waitFor({ timeout: 5000 });
  const after = await spot(X_TF.huge);
  check(after.scrolled > after.hidden / 2 && after.left === huge.left && after.height === huge.height, `存好重译：停在刚才看的地方，没跳回开头：${JSON.stringify(after)}`);
  await page.waitForTimeout(500);
  check(await tip(X_TF.huge).isVisible(), '鼠标没动：不收');
  await away();
  await page.waitForTimeout(500);
  check((await page.locator('.tip').count()) === 0, '移开：照常收起');

  console.log('\n[悬停翻译「加术语」（DECISIONS §150）：一次填几条——合格的存上、只重译一次；没存上的留着、各写各的原因]');
  await page.evaluate(() => window.scrollTo(0, 0));
  await hover(X_TF.long);
  const plain = await spot(X_TF.long);
  await click(X_TF.long, '加术语');
  const form = tip(X_TF.long).locator('[data-tip-term]');
  const rows = form.locator('[data-tip-row]');
  /** 每一行：原文词、译法、原因 */
  const seen = () => rows.evaluateAll((els) => els.map((el) => { const [s, d] = el.querySelectorAll('input'); const err = /** @type {HTMLElement | null} */ (el.querySelector('.err')); return [s?.value, d?.value, err?.hidden ? '' : (err?.textContent ?? '')]; }));
  /** 这一条重译过几次、术语表写过几次、页面的快捷键收到几个 */
  const counts = async () => ({ asked: await sw.evaluate(() => /** @type {string[]} */ (/** @type {any} */ (globalThis).__tf.asked).filter((s) => s.includes('100%')).length), rev: await sw.evaluate(async () => (await /** @type {any} */ (globalThis).chrome.storage.local.get('xGlossary')).xGlossary.rev), keys: await page.evaluate(() => /** @type {any} */ (window).__keys.length) });
  const typed = [['context', '上下文'], ['gadget', '小玩意'], ['', ''], ['source', ''], ['losing', '丢掉']];
  for (const [i, [source = '', target = '']] of typed.entries()) {
    if (i) await click(X_TF.long, '再加一条');
    await page.keyboard.type(source);
    await page.keyboard.press('Tab');
    await page.keyboard.type(target);
  }
  check((await rows.count()) === 5, `每点一次「再加一条」多一行，光标直接进新的一行：${JSON.stringify(await seen())}`);
  const five = await spot(X_TF.long);
  check(five.form && five.onScreen && five.hidden === 0 && five.left === plain.left && (five.top === plain.top || five.top + five.height === five.view - 8), `五行也整个露着：往下长，到底了才往回挪：${JSON.stringify(five)}`);
  await rows.nth(4).locator('[data-tip-drop]').click();
  check((await rows.count()) === 4 && (await spot(X_TF.long)).height < five.height && (await seen())[3]?.[0] === 'source', '单独删掉一行，别的不动，浮层跟着变矮');
  const was = await counts();
  await click(X_TF.long, '保存并重译');
  await body(X_TF.long).filter({ hasText: '上下文' }).waitFor({ timeout: 5000 });
  const left = await seen();
  check(left.length === 2 && left[0]?.[0] === 'gadget' && left[0][1] === '小玩意' && !!left[0][2]?.includes('在帖子里找不到') && left[1]?.[0] === 'source' && !!left[1][2]?.includes('还没填译法'), `存上的收走；没存上的填的内容还在，下面写着原因：${JSON.stringify(left)}`);
  const says = (await form.locator('[data-tip-sum]').textContent()) ?? '';
  check(says === '已存上 1 条：「context」。还有 2 条没存上，原因写在各条下面', `总账：${says}`);
  const partial = await spot(X_TF.long);
  check(partial.form && partial.onScreen && partial.hidden === 0 && partial.focus === '例如 LLM', `表单还开着、整个露着，光标在第一条没存上的：${JSON.stringify(partial)}`);
  await page.screenshot({ path: join(shots, 'x-tip-04-partial.png') });
  await page.waitForTimeout(600);
  const once = await counts();
  check(once.asked === was.asked + 1 && once.rev === was.rev + 1, `术语表只写一次、只重译一次：${JSON.stringify([was, once])}`);
  await rows.nth(0).locator('input').nth(0).fill('losing');
  await rows.nth(1).locator('input').nth(1).fill('源码');
  await page.keyboard.press('Enter');
  await body(X_TF.long).filter({ hasText: '源码' }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(600);
  const twice = await counts();
  check((await form.count()) === 0 && twice.asked === once.asked + 1 && twice.rev === once.rev + 1 && twice.keys === 0, `改对了再存：两条一起存上，又只重译一次，表单收起；打的字没有传给页面：${JSON.stringify(twice)}`);
  check((await body(X_TF.long).locator('mark').allTextContents()).join('|') === '小玩意|上下文|工作节点|底座|源码', `几条都用上了：${(await body(X_TF.long).locator('mark').allTextContents()).join('|')}`);
  await away();

  // 存下的几条删掉，不留给后面的部分
  await options.bringToFront();
  for (const source of ['workers', 'substrate', 'context', 'losing', 'source']) {
    const row = options.locator(`[data-testid="xglossary-row"][data-source="${source}"]`);
    await row.getByTestId('xglossary-remove').click();
    await row.waitFor({ state: 'detached', timeout: 3000 });
  }
  check(requests.length === before, `整个过程没有任何请求：${requests.slice(before).map((r) => r.path).join(' ') || '无'}`);
  await page.close();
}
