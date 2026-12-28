// @ts-check
// 悬停翻译的术语表（DECISIONS §135）：预置术语直接生效、浮层里「加术语」（打字不触发页面的快捷键、填的时候不自己收、存好马上重译）、
// 「现有术语」直达设置页的术语表（DECISIONS §141）、设置页里改 / 删 / 恢复 / 导入导出、别的电脑同步来的、核对不过时退回普通译文。翻译接口是假的（和 x-translate.mjs 一样）。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, MOCK, shots } from '../harness.mjs';
import { X_TG, X_TG_PATH, xTipFrame, xTipFrameOk } from '../x-translate-page.mjs';

/** @param {import('../harness.mjs').Harness} t */
export async function xGlossary(t) {
  const { context, options, requests, consoleErrors, sw } = t;
  const panel = await t.openPanel();
  const HOST = '[data-tubemuse="x-context"]';

  await sw.evaluate(() => {
    const g = /** @type {any} */ (globalThis);
    g.__tg = [];
    g.Translator = {
      availability: async () => 'available',
      create: async () => ({
        translate: async (/** @type {string} */ s) => {
          g.__tg.push(s);
          if (s.startsWith('BROKEN')) return '这个词坏了。';
          const plan = /^All part of the (.+)-fueled marketing plan\.$/.exec(s);
          if (plan) return `这都是 ${plan[1]} 推动的营销计划。`;
          const m = /^An (.+) can run many (.+)\.$/.exec(s);
          return m ? `${m[1] === 'LLM' ? '法学硕士' : m[1]}可以运行许多${m[2] === 'agents' ? '代理人' : m[2]}。` : `【${s}】`;
        },
      }),
    };
  });
  const asked = () => /** @type {Promise<string[]>} */ (sw.evaluate(() => /** @type {any} */ (globalThis).__tg));

  const [page] = await Promise.all([context.waitForEvent('page'), panel.evaluate((u) => /** @type {any} */ (globalThis).chrome.tabs.create({ url: u, active: true }), `${MOCK}${X_TG_PATH}`)]);
  page.on('pageerror', (e) => consoleErrors.push(`x-glossary pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(`x-glossary: ${m.text()}`));
  await page.waitForLoadState('load');
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.waitForFunction((n) => document.querySelectorAll('[data-tubemuse="x-context"]').length === n, Object.keys(X_TG).length, { timeout: 8000 });
  await page.waitForTimeout(600);
  const before = requests.length;
  const text = (/** @type {{ el: string }} */ c) => page.locator(`#${c.el} .text`);
  const tip = (/** @type {{ el: string }} */ c) => page.locator(`#${c.el} ${HOST} .tip`);
  const away = () => page.mouse.move(1190, 890);
  /** 停上去，等到译文是 want */
  const reads = async (/** @type {string} */ want, /** @type {string} */ msg) => {
    await page.bringToFront();
    await away();
    await page.waitForTimeout(100);
    await text(X_TG.llm).hover();
    const body = tip(X_TG.llm).locator('[data-tip-part="post"]');
    await body.filter({ hasText: want }).waitFor({ timeout: 5000 }).catch(() => undefined);
    const got = await body.textContent().catch(() => '（没有浮层）');
    check(got === want, `${msg}：${got}`);
  };
  const row = (/** @type {string} */ source) => options.locator(`[data-testid="xglossary-row"][data-source="${source}"]`);

  console.log('\n[术语表（DECISIONS §135）：预置的直接生效；浮层里「加术语」]');
  const preset = await options.getByTestId('xglossary-row').count();
  check(preset >= 30 && (await row('LLM').getAttribute('data-origin')) === 'seed', `设置页列着 ${preset} 条预置术语`);
  /** 标题后面的总条数、行首的序号，和眼前这张表对得上（DECISIONS §144） */
  const counted = async (/** @type {number} */ want, /** @type {string} */ msg) => {
    const got = await options.evaluate(() => {
      const all = (/** @type {string} */ s) => [...document.querySelectorAll(s)];
      return { title: document.querySelector('[data-testid="xglossary-count"]')?.textContent, rows: all('[data-testid="xglossary-row"]').length, no: all('[data-testid="xglossary-row"] [data-testid="xglossary-no"]').map((e) => e.textContent) };
    });
    check(got.rows === want && got.title === `共 ${want} 条` && got.no.join() === Array.from({ length: want }, (_, i) => i + 1).join(), `${msg}：${got.title}，${got.rows} 行，序号 ${got.no[0]}–${got.no.at(-1)}`);
  };
  /** 一行里写的创建、更新日期（DECISIONS §145） */
  const timesOf = (/** @type {string} */ source) => row(source).getByTestId('xglossary-times').locator('span').allTextContents().then((x) => x.join(' '));
  const shows = (/** @type {string} */ created, /** @type {string} */ updated) => `创建 ${created} 更新 ${updated}`;
  const today = () => options.evaluate(() => new Date().toLocaleDateString('sv-SE'));
  await counted(preset, '总条数、序号');
  check((await timesOf('LLM')) === '', '没动过的预置：不写时间');
  await reads('大语言模型可以运行许多智能体。', '预置术语：LLM、agents（复数、整词）换成了表里的译法');
  check(((await tip(X_TG.llm).locator('[data-tip-foot]').textContent()) ?? '').includes('按术语表：LLM、agent'), '小字写明用了哪几个术语');

  console.log('\n[术语高亮（DECISIONS §137）：换上的译法逐个加底色，不改字、不改大小；设置里能关]');
  const lit = (/** @type {{ el: string }} */ c) => tip(c).locator('[data-tip-part] mark').allTextContents();
  check((await lit(X_TG.llm)).join('|') === '大语言模型|智能体', `逐个加底色：${(await lit(X_TG.llm)).join('、')}`);
  const color = (/** @type {string | undefined} */ theme) =>
    tip(X_TG.llm).locator('mark').first().evaluate((m, want) => {
      const host = /** @type {HTMLElement} */ (/** @type {ShadowRoot} */ (m.getRootNode()).host);
      const was = host.dataset.theme;
      if (want) host.dataset.theme = want;
      const { backgroundColor, color: text } = getComputedStyle(m);
      const around = getComputedStyle(/** @type {Element} */ (m.parentElement)).color;
      if (was === undefined) delete host.dataset.theme;
      else host.dataset.theme = was;
      return { backgroundColor, same: text === around };
    }, theme);
  const [light, dark] = [await color('light'), await color('dark')];
  check(light.backgroundColor === 'rgb(255, 243, 163)' && dark.backgroundColor !== light.backgroundColor && light.same && dark.same, `深浅色各有各的底色，字色跟着正文：${light.backgroundColor} / ${dark.backgroundColor}`);
  check((await page.locator('mark').count()) === (await tip(X_TG.llm).locator('mark').count()), '底色只在浮层里，帖子原文没动');
  await page.screenshot({ path: join(shots, 'x-glossary-05-highlight.png') });
  const boxOn = await tip(X_TG.llm).boundingBox();
  const askedOn = (await asked()).length;
  /** 设置页的开关拨到 on，等存好 */
  const highlight = async (/** @type {boolean} */ on) => {
    await options.bringToFront();
    await options.getByTestId('xtranslate-highlight').setChecked(on);
    await sw.evaluate(async (want) => {
      const { local } = /** @type {any} */ (globalThis).chrome.storage;
      for (let i = 0; i < 50 && (await local.get('settings')).settings?.xContext?.highlightTerms !== want; i++) await new Promise((done) => setTimeout(done, 100));
    }, on);
  };
  check(await options.getByTestId('xtranslate-highlight').isChecked(), '开关「高亮术语」默认开');
  await highlight(false);
  await reads('大语言模型可以运行许多智能体。', '关掉高亮：译文不变');
  const boxOff = await tip(X_TG.llm).boundingBox();
  check((await lit(X_TG.llm)).length === 0 && (await asked()).length === askedOn, '关掉后没有底色，也不用重译');
  check(!!boxOn && boxOn.width === boxOff?.width && boxOn.height === boxOff.height, `有没有底色，浮层一样大：${boxOn?.width}×${boxOn?.height}`);
  await highlight(true);
  await reads('大语言模型可以运行许多智能体。', '再打开');
  check((await lit(X_TG.llm)).length === 2, '底色回来了');
  await away();
  await page.waitForTimeout(100);
  check((await page.locator('.tip').count()) === 0, '有了「加术语」按钮，往别处移开还是立刻收');

  await text(X_TG.llm).hover();
  const add = tip(X_TG.llm).getByRole('button', { name: '加术语' });
  await add.waitFor({ timeout: 5000 });
  const at = await add.boundingBox();
  // 先停在卡片右边沿上，再从缝里移到按钮：来得及
  const cardBox = await page.locator(`#${X_TG.llm.el}`).boundingBox();
  await page.mouse.move((cardBox?.x ?? 0) + (cardBox?.width ?? 0) - 3, (at?.y ?? 0) + 5);
  await page.mouse.move((at?.x ?? 0) + 5, (at?.y ?? 0) + 5, { steps: 6 });
  await page.waitForTimeout(500);
  check(await add.isVisible(), '往浮层移过去：来得及点按钮');
  await add.click();
  const form = tip(X_TG.llm).locator('[data-tip-term]');
  await form.waitFor({ timeout: 3000 });
  check((await page.evaluate((id) => /** @type {any} */ (document.querySelector(`#${id} [data-tubemuse="x-context"]`))?.shadowRoot.activeElement?.placeholder, X_TG.llm.el)) === '例如 LLM', '光标已经在"原文词"格子里');
  await page.keyboard.type('agent');
  await away();
  await page.mouse.wheel(0, 30);
  await page.waitForTimeout(600);
  await text(X_TG.broken).hover();
  await page.waitForTimeout(1000);
  check((await form.isVisible()) && (await page.locator('.tip').count()) === 1, '填着的时候：移开、滚动、停到别的帖子上都不收，也不弹别的');
  await page.keyboard.press('Enter');
  await form.locator('.err').filter({ hasText: '还没填译法' }).waitFor({ timeout: 3000 });
  check(true, '没填译法就按回车：说明缺什么，不收');
  const frame = await tip(X_TG.llm).evaluate(xTipFrame);
  check(xTipFrameOk(frame), `填着术语、有红字报错时，绿框照旧（DECISIONS §147）：${JSON.stringify(frame)}`);
  await page.keyboard.press('Tab');
  await page.keyboard.type('<b>代理程序</b>');
  check((await page.evaluate(() => /** @type {any} */ (window).__keys.length)) === 0, '在浮层里打的字，页面的快捷键一个都没收到');
  await page.screenshot({ path: join(shots, 'x-glossary-01-form.png') });
  const n = (await asked()).length;
  await page.keyboard.press('Enter');
  const body = tip(X_TG.llm).locator('[data-tip-part="post"]');
  await body.filter({ hasText: '代理程序' }).waitFor({ timeout: 5000 });
  check((await body.textContent()) === '大语言模型可以运行许多<b>代理程序</b>。' && (await body.locator(':not(mark)').count()) === 0 && (await lit(X_TG.llm)).join('|') === '大语言模型|<b>代理程序</b>', `存好马上按新术语重译，填的内容只当文字：${await body.textContent()}`);
  check((await asked()).slice(n).join('|') === 'An 大语言模型 can run many <b>代理程序</b>.', '只重译了一次');
  check((await form.count()) === 0 && (await row('agent').getAttribute('data-origin')) === 'edited', '表单收起；设置页里这一条变成"预置，你改过"');
  const synced = await sw.evaluate(async () => {
    const { sync } = /** @type {any} */ (globalThis).chrome.storage;
    for (let i = 0; i < 50 && !Object.keys(await sync.get(null)).length; i++) await new Promise((done) => setTimeout(done, 100));
    return /** @type {Record<string, any>} */ (await sync.get(null));
  });
  check(JSON.stringify(Object.values(synced).map((v) => [v.source, v.target, v.to])) === '[["agent","<b>代理程序</b>","zh"]]' && Object.keys(synced).every((k) => k.startsWith('xg:')), `同步存储里只有这一条改动：${JSON.stringify(synced)}`);

  console.log('\n[术语表：Esc 取消；窄屏上也点得到按钮]');
  await page.setViewportSize({ width: 640, height: 900 });
  await page.mouse.move(635, 890);
  await page.waitForTimeout(400);
  await text(X_TG.llm).hover();
  await add.waitFor({ timeout: 5000 });
  const low = await add.boundingBox();
  await page.mouse.move((low?.x ?? 0) + 8, (low?.y ?? 0) + 8, { steps: 8 });
  await add.click();
  await form.waitFor({ timeout: 3000 });
  await page.keyboard.press('Escape');
  await form.waitFor({ state: 'detached', timeout: 3000 });
  check((await body.textContent())?.includes('代理程序') === true, 'Esc：收起表单，译文还在');

  console.log('\n[术语表（DECISIONS §141）：「现有术语」和「加术语」并排，点了直达设置页的术语表]');
  const list = tip(X_TG.llm).getByRole('button', { name: '现有术语' });
  /** 两个按钮在不在同一行、像不像（底色不比：鼠标停着的那个深一点） */
  const pair = async () => {
    const [a, b] = [await add.boundingBox(), await list.boundingBox()];
    const looks = await tip(X_TG.llm).locator('.terms button').evaluateAll((els) => els.map((e) => ((s) => [s.font, s.color, s.padding, s.borderRadius].join())(getComputedStyle(e))));
    return { row: !!a && !!b && a.y === b.y && a.height === b.height && b.x > a.x + a.width && b.x - a.x - a.width < 16, same: looks.length === 2 && looks[0] === looks[1], gap: a && b ? b.x - a.x - a.width : NaN };
  };
  const slim = await pair();
  check(slim.row && slim.same, `窄屏上：同一行、同一款式：${JSON.stringify(slim)}`);
  await page.setViewportSize({ width: 1200, height: 900 });
  await away();
  await page.waitForTimeout(400);
  await text(X_TG.broken).hover();
  await tip(X_TG.broken).getByRole('button', { name: '加术语' }).waitFor({ timeout: 5000 });
  check((await tip(X_TG.broken).locator('.terms button').allTextContents()).join('|') === '加术语|现有术语', '没用上术语的帖子：两个按钮照样都在');
  await away();
  await page.waitForTimeout(400);
  await text(X_TG.llm).hover();
  await list.waitFor({ timeout: 5000 });
  const wide = await pair();
  check(wide.row && wide.same, `宽屏上：同一行、同一款式：${JSON.stringify(wide)}`);
  await page.screenshot({ path: join(shots, 'x-glossary-06-both.png') });
  const l = await list.boundingBox();
  await page.mouse.move((l?.x ?? 0) + 5, (l?.y ?? 0) + 5, { steps: 6 });
  const [table] = await Promise.all([context.waitForEvent('page'), list.click()]);
  table.on('pageerror', (e) => consoleErrors.push(`x-glossary options pageerror: ${e.message}`));
  /** 停在哪儿：标题在标题栏下面，添加行和整个列表都在屏幕里，光标在原文词格子里 */
  const landed = async (/** @type {string} */ where) => {
    await table.getByTestId('xglossary-row').first().waitFor({ timeout: 8000 });
    await table.locator('.top .quota').waitFor({ timeout: 8000 });
    await table.waitForTimeout(500);
    const at = await table.evaluate(() => {
      const box = (/** @type {string} */ s) => document.querySelector(s)?.getBoundingClientRect() ?? new DOMRect(0, NaN, 0, NaN);
      return {
        bar: Math.round(box('.options > .top').bottom),
        title: Math.round(box('[data-testid="xglossary"] h4').top),
        source: Math.round(box('[data-testid="xglossary-source"]').top),
        target: Math.round(box('[data-testid="xglossary-target"]').bottom),
        list: [Math.round(box('[data-testid="xglossary-list"]').top), Math.round(box('[data-testid="xglossary-list"]').bottom)],
        view: innerHeight,
        focus: /** @type {HTMLElement | null} */ (document.activeElement)?.dataset.testid,
      };
    });
    check(
      at.title >= at.bar && at.title <= at.bar + 40 && at.source > at.title && at.target < (at.list[0] ?? NaN) && (at.list[1] ?? NaN) <= at.view && at.focus === 'xglossary-source',
      `${where}：标题、添加行、列表都在屏幕里，光标在"原文词"：${JSON.stringify(at)}`,
    );
  };
  check(new URL(table.url()).hash === '#x-glossary-open', `打开的是设置页的术语表：${new URL(table.url()).hash}`);
  await landed('点「现有术语」打开的设置页');
  await table.setViewportSize({ width: 1280, height: 720 });
  await table.reload();
  await landed('宽一点、矮一点的窗口');
  await table.screenshot({ path: join(shots, 'x-glossary-07-landed.png') });
  const start = await table.evaluate(() => scrollY);
  await table.mouse.move(640, 20);
  await table.mouse.wheel(0, -600);
  await table.waitForTimeout(500);
  const free = await table.evaluate(() => {
    document.body.style.paddingBottom = '40px';
    return scrollY;
  });
  await table.waitForTimeout(500);
  check(free < start && (await table.evaluate(() => scrollY)) === free, `自己滚走之后不会被拉回来：${start} → ${free}`);
  await table.keyboard.type('RLHF');
  check((await table.getByTestId('xglossary-source').inputValue()) === 'RLHF', '不用点，直接打字就进"原文词"');
  await table.close();
  await page.bringToFront();
  check((await page.locator('.tip').count()) === 0, '点过之后浮层收起');

  console.log('\n[术语表：设置页里改、删、恢复 → X 页面不用刷新，译过的也重译]');
  const llmTarget = row('LLM').locator('input').nth(1);
  await options.bringToFront();
  await llmTarget.fill('大模型');
  await llmTarget.blur();
  await options.locator('[data-source="LLM"][data-origin="edited"]').waitFor({ timeout: 3000 });
  await reads('大模型可以运行许多<b>代理程序</b>。', '改了译法');
  await options.bringToFront();
  await row('agent').getByTestId('xglossary-remove').click();
  await row('agent').waitFor({ state: 'detached', timeout: 3000 });
  await reads('大模型可以运行许多代理人。', '删掉预置的 agent：照普通译法');
  await options.bringToFront();
  await options.getByTestId('xglossary-restore').click();
  await options.locator('[data-source="agent"][data-origin="seed"]').waitFor({ timeout: 3000 });
  await reads('大语言模型可以运行许多智能体。', '一键恢复预置术语');

  console.log('\n[术语表（DECISIONS §144、§145）：创建和更新时间、总条数、序号]');
  await options.bringToFront();
  await options.getByTestId('xglossary-source').fill('zeta loop');
  await options.getByTestId('xglossary-target').fill('泽塔');
  await options.getByTestId('xglossary-add').click();
  await row('zeta loop').waitFor({ timeout: 3000 });
  check((await timesOf('zeta loop')) === shows(await today(), await today()), `新加的两个都是今天：${await timesOf('zeta loop')}`);
  await counted(preset + 1, '加了一条');
  // 换成三天前加的，再改译法：创建不变、更新变成今天；同时放一条以前的版本存的（只有改动时间）
  const past = await sw.evaluate(async () => {
    const { local } = /** @type {any} */ (globalThis).chrome.storage;
    const { xGlossary } = await local.get('xGlossary');
    const added = Date.now() - 3 * 86_400_000;
    for (const r of Object.values(xGlossary.items)) if (r.source === 'zeta loop') Object.assign(r, { at: r.at + 1, added });
    xGlossary.items['zh|yota loop'] = { source: 'yota loop', to: 'zh', state: 'set', target: '约塔', at: added };
    await local.set({ xGlossary });
    return added;
  });
  const pastDay = await options.evaluate((at) => new Date(at).toLocaleDateString('sv-SE'), past);
  await row('yota loop').waitFor({ timeout: 3000 });
  check((await timesOf('yota loop')) === shows(pastDay, pastDay), `以前加的：创建用那时最近一次改动的时间补上：${await timesOf('yota loop')}`);
  await row('zeta loop').getByTestId('xglossary-created').filter({ hasText: pastDay }).waitFor({ timeout: 3000 });
  const zeta = row('zeta loop').locator('input').nth(1);
  await zeta.fill('泽塔循环');
  await zeta.blur();
  await sw.evaluate(async () => {
    const { local } = /** @type {any} */ (globalThis).chrome.storage;
    for (let i = 0; i < 50 && !Object.values((await local.get('xGlossary')).xGlossary.items).some((/** @type {any} */ r) => r.target === '泽塔循环'); i++) await new Promise((done) => setTimeout(done, 100));
  });
  check((await timesOf('zeta loop')) === shows(pastDay, await today()), `改了译法：${await timesOf('zeta loop')}`);
  const yota = row('yota loop').locator('input').nth(1);
  await yota.fill('约塔循环');
  await yota.blur();
  await row('yota loop').getByTestId('xglossary-updated').filter({ hasText: await today() }).waitFor({ timeout: 3000 });
  check((await timesOf('yota loop')) === shows(pastDay, await today()), `补上的创建时间以后也不再跟着改动走：${await timesOf('yota loop')}`);
  await counted(preset + 2, '再多一条');
  const look = await options.evaluate(() => {
    const q = (/** @type {string} */ s) => /** @type {HTMLElement} */ (document.querySelector(s));
    const list = q('[data-testid="xglossary-list"]');
    const cells = (/** @type {Element} */ line) => [...line.children].map((e) => Math.round(e.getBoundingClientRect().left));
    const lines = [...list.querySelectorAll('[data-testid="xglossary-row"]')];
    list.scrollTop = 200;
    const pinned = Math.round(q('[data-testid="xglossary-head"]').getBoundingClientRect().top - list.getBoundingClientRect().top);
    list.scrollTop = 0;
    return { head: cells(q('[data-testid="xglossary-head"]')).join(), rows: [...new Set(lines.map((l) => cells(l).join()))], tall: Math.max(...lines.map((l) => l.getBoundingClientRect().height)), pinned, wide: list.scrollWidth - list.clientWidth };
  });
  check(look.rows.length === 1 && look.rows[0] === look.head && look.pinned <= 1 && look.wide === 0 && look.tall <= 40, `每一行和列名对齐，不横向溢出，滚动时列名留在上面：${JSON.stringify(look)}`);
  await options.getByTestId('xglossary').screenshot({ path: join(shots, 'x-glossary-08-dates.png') });

  console.log('\n[术语表（DECISIONS §151）：点列名排序——只换显示的先后，不写存储；正在改的行不跑]');
  /** 眼前这张表：各行的原文词、箭头在哪一列朝哪边 */
  const order = (from = options) =>
    from.evaluate(() => {
      const dir = (/** @type {string} */ by) => /** @type {HTMLElement} */ (document.querySelector(`[data-testid="xglossary-sort-${by}"]`)).dataset.dir ?? '';
      const rows = /** @type {HTMLElement[]} */ ([...document.querySelectorAll('[data-testid="xglossary-row"]')]);
      return { source: dir('source'), updated: dir('updated'), words: rows.map((r) => r.dataset.source), undated: rows.findIndex((r) => r.dataset.origin === 'seed'), tail: rows.filter((r) => r.dataset.origin !== 'seed').length };
    });
  const stored = () => sw.evaluate(async () => JSON.stringify((await /** @type {any} */ (globalThis).chrome.storage.local.get('xGlossary')).xGlossary));
  const sortBy = (/** @type {'source' | 'updated'} */ by) => options.getByTestId(`xglossary-sort-${by}`);
  const sorted = async (/** @type {string} */ msg, /** @type {{ source: string, updated: string }} */ dir, /** @type {string[]} */ first) => {
    const got = await order();
    check(got.source === dir.source && got.updated === dir.updated && got.words.slice(0, first.length).join() === first.join() && got.undated === got.tail, `${msg}：${got.words.slice(0, 4).join('、')}…，没动过的预置从第 ${got.undated + 1} 行起`);
    await counted(preset + 2, `${msg}，总条数、序号照样对得上`);
  };
  const kept = await stored();
  await sorted('打开时：原文词 A–Z', { source: 'asc', updated: '' }, ['yota loop', 'zeta loop']);
  await sortBy('source').click();
  await sorted('点一下原文词：Z–A', { source: 'desc', updated: '' }, ['zeta loop', 'yota loop']);
  await sortBy('updated').click();
  await sorted('点一下创建、更新：最近改的在前', { source: '', updated: 'desc' }, ['yota loop', 'zeta loop']);
  await options.getByTestId('xglossary').screenshot({ path: join(shots, 'x-glossary-09-sorted.png') });
  await sortBy('updated').press('Enter');
  await sorted('用键盘再按一下：最早改的在前', { source: '', updated: 'asc' }, ['zeta loop', 'yota loop']);
  check(((await sortBy('updated').getAttribute('aria-label')) ?? '').includes('现在按更新时间从旧到新') && (await sortBy('updated').evaluate((e) => e === document.activeElement)), `读屏念得出现在怎么排，光标留在列名上：${await sortBy('updated').getAttribute('aria-label')}`);
  check((await stored()) === kept, '换来换去，存着的术语表一个字没变');
  await sortBy('updated').click();
  await zeta.fill('泽塔回路');
  await zeta.press('Tab');
  for (let i = 0; i < 50 && (await stored()) === kept; i++) await options.waitForTimeout(100);
  await options.waitForTimeout(300);
  const inside = await order();
  check(inside.words.slice(0, 2).join() === 'yota loop,zeta loop' && (await options.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).getAttribute('aria-label'))) === '删除 zeta loop', '改完一格、光标还在表里：那一行不跑，光标也没丢');
  await zeta.fill('泽塔循环');
  await options.getByTestId('xglossary-source').click();
  await options.waitForFunction(() => /** @type {HTMLElement} */ (document.querySelector('[data-testid="xglossary-row"]')).dataset.source === 'zeta loop', undefined, { timeout: 3000 });
  check((await zeta.inputValue()) === '泽塔循环', '光标离开表：刚改的排到最前面，填的字都在');
  const again = await context.newPage();
  await again.goto(options.url());
  await again.getByTestId('xglossary-row').first().waitFor({ timeout: 8000 });
  const fresh = await order(again);
  check(fresh.source === 'asc' && fresh.updated === '' && fresh.words[0] === 'yota loop', '排法不存：另开一个设置页还是 A–Z');
  await again.close();
  await options.bringToFront();
  await sortBy('source').click();

  console.log('\n[术语表（DECISIONS §152）：格子里打到一半的字，表怎么刷新都不丢]');
  /** 像别的浏览器同步来的一样改存着的表，等这一页画出来 */
  const elsewhere = (/** @type {string} */ source, /** @type {Record<string, unknown>} */ patch) =>
    sw.evaluate(
      async ([word, change]) => {
        const { local } = /** @type {any} */ (globalThis).chrome.storage;
        const { xGlossary } = await local.get('xGlossary');
        const key = `zh|${word}`;
        xGlossary.items[key] = { ...xGlossary.items[key], at: Date.now(), ...change };
        for (const k of Object.keys(xGlossary.items[key])) if (xGlossary.items[key][k] === null) delete xGlossary.items[key][k];
        await local.set({ xGlossary: { ...xGlossary, rev: xGlossary.rev + 1 } });
      },
      /** @type {[string, Record<string, unknown>]} */ ([source, patch]),
    );
  const savedAs = async (/** @type {string} */ source) => JSON.parse(await stored()).items[`zh|${source}`];
  const untilSaved = async (/** @type {string} */ source, /** @type {string} */ want) => {
    for (let i = 0; i < 50 && (await savedAs(source))?.target !== want; i++) await options.waitForTimeout(100);
    return savedAs(source);
  };
  await zeta.fill('泽塔');
  await elsewhere('yota loop', { target: '约塔远端' });
  await options.waitForFunction(() => /** @type {HTMLInputElement | undefined} */ (document.querySelectorAll('[data-source="yota loop"] input')[1])?.value === '约塔远端', undefined, { timeout: 3000 });
  check((await zeta.inputValue()) === '泽塔', '别的词同步过来、表刷新了：打到一半的字还在');
  await zeta.dispatchEvent('focusout');
  await options.waitForTimeout(200);
  check((await zeta.inputValue()) === '泽塔', '切到别的窗口再回来：也还在');
  await elsewhere('zeta loop', { target: '别处改的' });
  await options.waitForTimeout(400);
  check((await zeta.inputValue()) === '泽塔', '正在改的这一条在别处也改了：格子里还是你打的');
  await zeta.press('End');
  await options.keyboard.type('甲');
  await options.getByTestId('xglossary-source').click();
  check((await untilSaved('zeta loop', '泽塔甲')).target === '泽塔甲', '离开后存下的是你打的整句，盖过别处改的');
  await zeta.fill('泽塔循环');
  await elsewhere('zeta loop', { state: 'gone', target: null, updated: null });
  await options.locator('[data-source="zeta loop"][data-origin="gone"]').waitFor({ timeout: 3000 });
  check((await zeta.inputValue()) === '泽塔循环' && ((await row('zeta loop').textContent()) ?? '').includes('别处已删'), '正在改的这一条在别处删了：那一行先留着，写明"别处已删"');
  await options.getByTestId('xglossary').screenshot({ path: join(shots, 'x-glossary-10-gone.png') });
  await options.getByTestId('xglossary-source').click();
  const back = await untilSaved('zeta loop', '泽塔循环');
  await options.locator('[data-source="zeta loop"][data-origin="own"]').waitFor({ timeout: 3000 });
  check(back.state === 'set' && back.added === past, `改完照样存下，创建时间不变：${JSON.stringify(back)}`);
  // 改了原文词接着按 Tab 打译法：还是同一行，光标不丢
  await row('yota loop').locator('input').nth(0).fill('yota ring');
  await options.keyboard.press('Tab');
  await row('yota ring').waitFor({ timeout: 3000 });
  await options.keyboard.press('Control+A');
  await options.keyboard.type('约塔环');
  await options.keyboard.press('Tab');
  check((await untilSaved('yota ring', '约塔环'))?.target === '约塔环', '改了原文词，按 Tab 接着打译法：字都进了译法那一格');
  await row('yota ring').locator('input').nth(0).fill('yota loop');
  await options.getByTestId('xglossary-source').click();
  await row('yota loop').waitFor({ timeout: 3000 });
  await counted(preset + 2, '改来改去，一条不多一条不少');
  // 旧版本的电脑改了译法：它写回来的没有创建时间，这边补回去
  const refilled = await sw.evaluate(async (want) => {
    const { sync } = /** @type {any} */ (globalThis).chrome.storage;
    const find = async () => /** @type {[string, any] | undefined} */ (Object.entries(await sync.get(null)).find(([, v]) => v.source === 'zeta loop'));
    for (let i = 0; i < 50 && (await find())?.[1].target !== '泽塔循环'; i++) await new Promise((done) => setTimeout(done, 100));
    const [key] = /** @type {[string, any]} */ (await find());
    await sync.set({ [key]: { source: 'zeta loop', to: 'zh', state: 'set', target: '远端泽塔', at: Date.now() + 1000 } });
    for (let i = 0; i < 50 && (await find())?.[1].added !== want; i++) await new Promise((done) => setTimeout(done, 100));
    return (await find())?.[1];
  }, past);
  await options.waitForFunction(() => /** @type {HTMLInputElement | undefined} */ (document.querySelectorAll('[data-source="zeta loop"] input')[1])?.value === '远端泽塔', undefined, { timeout: 3000 });
  check((await timesOf('zeta loop')).startsWith(`创建 ${pastDay} `) && refilled?.added === past && refilled.target === '远端泽塔', `旧版本改过、丢了创建时间的：译法照收，创建时间补回来（同步存储里也补上）：${JSON.stringify(refilled)}`);
  // 0.1.0.128 的电脑也加了同一个词，记着更晚的创建时间：取早的，写回去一次就停
  const settled = await sw.evaluate(async (want) => {
    const { sync, onChanged } = /** @type {any} */ (globalThis).chrome.storage;
    const find = async () => /** @type {[string, any]} */ (Object.entries(await sync.get(null)).find(([, v]) => v.source === 'zeta loop'));
    const [key] = await find();
    const at = Date.now() + 2000;
    let writes = 0;
    const count = (/** @type {any} */ changes, /** @type {string} */ area) => void (area === 'sync' && key in changes && writes++);
    onChanged.addListener(count);
    await sync.set({ [key]: { source: 'zeta loop', to: 'zh', state: 'set', target: '远端泽塔', at, added: at } });
    for (let i = 0; i < 50 && (await find())[1].added !== want; i++) await new Promise((done) => setTimeout(done, 100));
    await new Promise((done) => setTimeout(done, 1500));
    onChanged.removeListener(count);
    return { writes, at, now: (await find())[1] };
  }, past);
  check(settled.writes === 2 && settled.now.added === past && settled.now.at === settled.at + 1 && settled.now.updated === settled.at, `另一台记着更晚的创建时间：取早的，只写回一次：${JSON.stringify(settled)}`);
  const [dates] = await Promise.all([options.waitForEvent('download'), options.getByTestId('xglossary-export').click()]);
  const dated = JSON.parse(readFileSync(await dates.path(), 'utf8')).terms.filter((/** @type {any} */ x) => x.created || x.updated);
  const iso = (/** @type {number} */ t) => new Date(t).toISOString();
  const outZeta = dated.find((/** @type {any} */ x) => x.source === 'zeta loop');
  check(dated.length === 2 && JSON.stringify(outZeta) === JSON.stringify({ source: 'zeta loop', target: '远端泽塔', to: 'zh', created: iso(past), updated: iso(settled.at) }), `导出的文件带着两个时间，没动过的预置不带：${JSON.stringify(dated)}`);
  for (const word of ['zeta loop', 'yota loop']) {
    await row(word).getByTestId('xglossary-remove').click();
    await row(word).waitFor({ state: 'detached', timeout: 3000 });
  }
  await counted(preset, '删掉两条');
  await options.getByTestId('xglossary-file').setInputFiles({ name: 'dated.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ app: 'TubeMuse', formatVersion: 1, terms: dated.map((/** @type {any} */ x) => ({ ...x, created: iso(past - 86_400_000), updated: iso(past) })) })) });
  await options.getByTestId('xglossary-result').filter({ hasText: '新加 2 条' }).waitFor({ timeout: 3000 });
  const earlier = await options.evaluate((at) => new Date(at).toLocaleDateString('sv-SE'), past - 86_400_000);
  check((await timesOf('zeta loop')) === shows(earlier, pastDay) && (await timesOf('yota loop')) === shows(earlier, pastDay), `从文件导入：两个时间照文件里的，不写成今天：${await timesOf('zeta loop')}`);
  for (const word of ['zeta loop', 'yota loop']) {
    await row(word).getByTestId('xglossary-remove').click();
    await row(word).waitFor({ state: 'detached', timeout: 3000 });
  }

  console.log('\n[术语表：导入导出；别的电脑同步来的]');
  await options.bringToFront();
  await options.getByTestId('xglossary-file').setInputFiles({ name: 'terms.json', mimeType: 'application/json', buffer: Buffer.from('[{"source":"agents of change","target":"甲"},{"source":"LLM","target":"语言大模型"},{"source":""}]') });
  await options.getByTestId('xglossary-result').filter({ hasText: '新加 1 条，改了 1 条' }).waitFor({ timeout: 3000 });
  check(((await options.getByTestId('xglossary-result').textContent()) ?? '').includes('1 条不能用'), '导入：新加、改了、跳过的各有几条');
  const [file] = await Promise.all([options.waitForEvent('download'), options.getByTestId('xglossary-export').click()]);
  const out = JSON.parse(readFileSync(await file.path(), 'utf8'));
  check(/^tubemuse-x-glossary-\d{4}-\d\d-\d\d\.json$/.test(file.suggestedFilename()) && out.terms.length === preset + 1 && out.terms.some((/** @type {any} */ x) => x.source === 'LLM' && x.target === '语言大模型' && x.to === 'zh'), `导出 ${out.terms?.length} 条`);
  await counted(preset + 1, '导入之后');
  await options.screenshot({ path: join(shots, 'x-glossary-02-options.png') });
  await sw.evaluate(async () => {
    const { sync } = /** @type {any} */ (globalThis).chrome.storage;
    const find = async () => Object.entries(await sync.get(null)).find(([, v]) => v.source === 'LLM' && v.target === '语言大模型');
    for (let i = 0; i < 50 && !(await find()); i++) await new Promise((done) => setTimeout(done, 100));
    const [key] = /** @type {[string, any]} */ (await find());
    await sync.set({ [key]: { source: 'llm', to: 'zh', state: 'set', target: '远端模型', at: Date.now() + 5000 } });
  });
  await options.locator('[data-testid="xglossary-row"][data-source="llm"]').waitFor({ timeout: 5000 });
  await reads('远端模型可以运行许多智能体。', '另一台电脑改得更晚的：收过来，马上生效');

  console.log('\n[术语表：核对不过 → 普通译文，没有占位符残骸，写明哪个没换成]');
  await away();
  await text(X_TG.broken).hover();
  await tip(X_TG.broken).locator('[data-tip-part="post"]').waitFor({ timeout: 5000 });
  const broken = (await tip(X_TG.broken).textContent()) ?? '';
  check(broken.startsWith('这个词坏了。') && broken.includes('没换成，用了普通译文：prompt') && !/ZQ|QX|XJ/.test(broken) && (await lit(X_TG.broken)).length === 0, `${broken}（没换成的不加底色）`);

  console.log('\n[术语表（DECISIONS §136）：浮层里存之前先核对；重译后没用上的写明]');
  /** 打开这张卡片浮层里的表单 */
  const openForm = async (/** @type {{ el: string }} */ c) => {
    await away();
    await page.waitForTimeout(400);
    await text(c).hover();
    const button = tip(c).getByRole('button', { name: '加术语' });
    await button.waitFor({ timeout: 5000 });
    const b = await button.boundingBox();
    await page.mouse.move((b?.x ?? 0) + 5, (b?.y ?? 0) + 5, { steps: 6 });
    await button.click();
    await tip(c).locator('[data-tip-term]').waitFor({ timeout: 3000 });
    return { source: tip(c).locator('[data-tip-term] input').nth(0), target: tip(c).locator('[data-tip-term] input').nth(1), err: tip(c).locator('[data-tip-term] .err'), save: tip(c).locator('[data-tip-save]') };
  };
  const LONG = 'EA = Effective Altruism（有效利他主义）';
  const SENTENCE = '这不过是 Anthropic 在有效利他主义（EA）思路驱动下的营销手段';
  const ea = await openForm(X_TG.ea);
  await ea.source.fill(LONG);
  await ea.target.fill(SENTENCE);
  const calls = (await asked()).length;
  await ea.save.click();
  await ea.err.filter({ hasText: '这个原文词在帖子里找不到' }).waitFor({ timeout: 3000 });
  const why = (await ea.err.textContent()) ?? '';
  check(why.includes('如「EA」') && why.includes('不是整句的译文'), `展开写法 + 整句译法：就地说明两处 —— ${why.replace(/\n/g, ' / ')}`);
  check((await ea.source.inputValue()) === LONG && (await ea.target.inputValue()) === SENTENCE, '填的内容都还在');
  await page.screenshot({ path: join(shots, 'x-glossary-03-refused.png') });
  await page.waitForTimeout(700);
  await ea.save.click();
  await page.waitForTimeout(300);
  check((await row(LONG).count()) === 0 && (await asked()).length === calls, '命中不了的：再点一次也不存、不重译');
  await ea.source.fill('EA');
  await ea.save.click();
  await ea.err.filter({ hasText: '再点一次「仍然保存」' }).waitFor({ timeout: 3000 });
  check((await row('EA').count()) === 0 && (await ea.save.textContent()) === '仍然保存', '原文词对了、译法还是整句：先提醒一句，没有存');
  await ea.target.fill('有效利他主义');
  check((await ea.save.textContent()) === '保存并重译', '改了译法：提醒作废，按钮变回来');
  await ea.save.click();
  const eaBody = tip(X_TG.ea).locator('[data-tip-part="post"]');
  await eaBody.filter({ hasText: '这都是有效利他主义推动的营销计划。' }).waitFor({ timeout: 5000 });
  await row('EA').waitFor({ timeout: 3000 });
  check((await tip(X_TG.ea).locator('[data-tip-unused]').count()) === 0 && ((await tip(X_TG.ea).locator('[data-tip-foot]').textContent()) ?? '').includes('按术语表：EA'), `校验过了才存、重译、用上：${await eaBody.textContent()}`);

  await page.waitForTimeout(1200);
  check((await eaBody.isVisible()) && (await page.locator('.tip').count()) === 1, '用鼠标点的保存、之后没动：表单收起、浮层变矮了也不跟着关，不弹别的帖子');
  await away();
  await page.waitForTimeout(400);
  check((await page.locator('.tip').count()) === 0, '鼠标移开：照常收起');

  const bad = await openForm(X_TG.broken);
  await bad.source.fill('prompt');
  await bad.target.fill('提示');
  await bad.save.click();
  const unused = tip(X_TG.broken).locator('[data-tip-unused]');
  await unused.waitFor({ timeout: 5000 }).catch(() => undefined);
  const said = (await unused.textContent().catch(() => '')) ?? '';
  check(said.includes('「prompt」已存进术语表，但这一条没换成'), `存了但核对不过：浮层单独写明 —— ${said}`);
  await page.screenshot({ path: join(shots, 'x-glossary-04-unused.png') });

  check(requests.length === before, `整个过程没有任何请求：${requests.slice(before).map((r) => r.path).join(' ')}`);
  await page.close();
}
