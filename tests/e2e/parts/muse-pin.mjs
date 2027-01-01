// @ts-check
// 固定 Muse 的会话列表（DECISIONS §148）：侧边栏「Muse」页的单选按钮；选了固定，会话一直列在页面左侧，离开、点别处、刷新、换聊天都不收起，对话区让开；
// 点一行打开那个聊天；窄窗口；让不开时照实说；改回不固定页面还原；以及这个脚本的红线。
// 页面是仿的（muse-pages.mjs 的 overlay），结构照 2026-12-28 在真实 muse.ai 上看到的写；装上扩展后的真实页面仍要手测。
import { join } from 'node:path';
import { check, MOCK, shots } from '../harness.mjs';
import { MUSE_APP_PATH, MUSE_THREADS, museThreadPath } from '../muse-pages.mjs';

/** @param {import('../harness.mjs').Harness} t */
export async function musePin(t) {
  const { requests, consoleErrors } = t;
  const panel = await t.openPanel();
  const T = MUSE_THREADS;
  const ALL = Object.values(T);
  
  const [page] = await Promise.all([t.context.waitForEvent('page'), panel.evaluate((url) => /** @type {any} */ (globalThis).chrome.tabs.create({ url, active: true }), `${MOCK}${MUSE_APP_PATH}`)]);
  page.on('pageerror', (e) => consoleErrors.push(`muse-pin pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(`muse-pin: ${m.text()}`));
  await page.waitForLoadState();
  await page.evaluate(() => /** @type {any} */ (window).__sidebarMode('overlay'));
  // 切换之前可能已经按带网址的写法读到过几个：清掉，从"只读到标题"开始
  await panel.evaluate(() => /** @type {any} */ (globalThis).chrome.storage.local.remove('museChats'));
  await page.setViewportSize({ width: 1100, height: 760 });
  const reqStart = requests.length;

  /** 页面上现在的样子 */
  const look = () =>
    page.evaluate(() => {
      const host = /** @type {HTMLElement | null} */ (document.querySelector('[data-tubemuse="muse-pin"]'));
      const box = (/** @type {Element | null | undefined} */ el) => {
        const r = el?.getBoundingClientRect();
        return r ? { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) } : undefined;
      };
      const rows = [...(host?.shadowRoot?.querySelectorAll('.row') ?? [])];
      const note = /** @type {HTMLElement | null | undefined} */ (host?.shadowRoot?.querySelector('.note'));
      return {
        there: !!host,
        shown: !!host && getComputedStyle(host).visibility === 'visible',
        col: box(host),
        rail: box(document.querySelector('.rail')),
        main: box(document.getElementById('main')),
        input: box(document.querySelector('textarea')),
        chats: box(document.getElementById('chats')),
        titles: rows.map((r) => r.textContent ?? ''),
        current: rows.filter((r) => r.getAttribute('aria-current') === 'true').map((r) => r.textContent ?? ''),
        note: note && !note.hidden ? note.textContent : '',
        native: !!document.querySelector('#panel:not(.shut)'),
        mainStyle: document.getElementById('main')?.getAttribute('style') ?? '',
        scriptClicks: /** @type {string[]} */ (/** @type {any} */ (window).__scriptClicks),
        opens: /** @type {number} */ (/** @type {any} */ (window).__panelOpens),
        focus: document.activeElement?.tagName ?? '',
        sideways: document.documentElement.scrollWidth > window.innerWidth,
      };
    });
  const until = async (/** @type {(s: Awaited<ReturnType<typeof look>>) => boolean} */ ok, /** @type {string} */ what, ms = 10_000) => {
    const end = Date.now() + ms;
    for (;;) {
      const s = await look();
      if (ok(s)) return s;
      if (Date.now() > end) throw new Error(`等不到：${what}；现在是 ${JSON.stringify(s)}`);
      await page.waitForTimeout(80);
    }
  };
  const pinStatus = (/** @type {string} */ s) => panel.locator(`[data-testid="muse-pin-status"][data-status="${s}"]`).waitFor({ timeout: 10_000 });
  // 上一次点的还没收尾（.busy，变淡）时再点不算数：等它好了再点
  const clickRow = (/** @type {string} */ title) => page.locator('[data-tubemuse="muse-pin"] .box:not(.busy) .row', { hasText: title }).click();
  const titles = ['Main chat', ...ALL.map((x) => x.title)];

  console.log('\n[Muse 固定列表：默认不固定——页面原样，Muse 的列表照旧一离开就收起]');
  await panel.getByRole('tab', { name: 'Muse', exact: true }).click();
  const on = panel.getByTestId('muse-pin-on');
  const offRadio = panel.getByTestId('muse-pin-off');
  await panel.getByTestId('muse-pin').waitFor({ timeout: 5000 });
  check((await offRadio.isChecked()) && !(await on.isChecked()) && (await panel.getByTestId('muse-pin-status').count()) === 0, '「Muse」页上有两个单选按钮，默认选着"不固定"');
  await page.locator('#chats').click();
  await until((s) => s.native, 'Muse 自己的列表打开');
  await panel.waitForFunction((n) => document.querySelector('[data-testid="muse-count"]')?.getAttribute('data-count') === String(n), ALL.length, { timeout: 15_000 });
  await page.mouse.click(900, 300);
  const plain = await until((s) => !s.native, '点别处，Muse 的列表收起');
  check(!plain.there && plain.mainStyle === '' && plain.scriptClicks.length === 0, '没选固定：没加元素、没改样式、没点过什么；Muse 的列表点别处就收起（这就是用户说的问题）');

  console.log('\n[Muse 固定列表：选"固定" → 全部会话一直列在左侧，对话区让开]');
  await on.check();
  await pinStatus('pinned');
  const pinned = await until((s) => s.shown, '固定的那一列出现');
  check(JSON.stringify(pinned.titles) === JSON.stringify(titles), `全部会话都在，顺序和 Muse 自己的列表一样：${pinned.titles.map((x) => x.slice(0, 6)).join('、')}`);
  check(pinned.col?.left === pinned.rail?.right && pinned.rail?.left === 0 && pinned.rail.width === 72, '那一列紧挨在图标栏右边，图标栏没动');
  check((pinned.main?.left ?? 0) >= (pinned.col?.right ?? 9999) && (pinned.input?.left ?? 0) >= (pinned.col?.right ?? 9999) && (pinned.input?.right ?? 9999) <= 1100 && (pinned.chats?.left ?? 0) >= (pinned.col?.right ?? 9999) && !pinned.sideways, `对话区整个让到了那一列右边，没被盖住、也没挤出窗口（列 ${pinned.col?.left}–${pinned.col?.right}，对话区 ${pinned.main?.left}–${pinned.main?.right}）`);
  check(pinned.current.join() === 'Main chat' && pinned.scriptClicks.length === 0 && pinned.opens === 1, '现在打开的主聊天标着；固定时没替你点过任何东西');
  await page.screenshot({ path: join(shots, '75-muse-pin.png') });
  await panel.screenshot({ path: join(shots, '76-muse-pin-panel.png') });

  console.log('\n[Muse 固定列表：离开、点别处、打字都不收起，也不抢光标]');
  await page.locator('textarea').click();
  await page.keyboard.type('正在打的');
  await page.mouse.move(200, 300);
  await page.mouse.move(900, 300);
  await page.mouse.click(900, 200);
  await page.mouse.move(1090, 10);
  await page.waitForTimeout(1200);
  check((await look()).shown, '鼠标离开、点对话区、点输入框之后：列表还在');
  await page.locator('textarea').click();
  await page.locator('[data-tubemuse="muse-pin"] .group').first().click();
  await page.keyboard.type('字');
  check((await page.locator('textarea').inputValue()) === '正在打的字', '点一下那一列的空白处：光标还在输入框里，接着打字没断');

  console.log('\n[Muse 固定列表：点一行 → 打开那个聊天；页面上没有会话 ID 也行；列表不收起]');
  await clickRow(T.week.title);
  await page.waitForURL(`${MOCK}${museThreadPath(T.week.id)}`, { timeout: 10_000 });
  const went = await until((s) => s.shown && s.current.join() === T.week.title, '换过去之后标着新的这一个', 15_000);
  check(went.titles.length === titles.length && (went.main?.left ?? 0) >= (went.col?.right ?? 9999), `打开了「${went.current[0]?.slice(0, 10)}…」，那一行标着，列表还在，对话区还是让开的`);
  check(JSON.stringify(went.scriptClicks) === JSON.stringify(['chats', T.week.title.slice(0, 40)]), `替你点的只有两下：Chats 按钮和 Muse 列表里的同一行（${went.scriptClicks.map((x) => x.slice(0, 8)).join('、')}），没有重新加载页面`);
  await clickRow(T.two.title);
  await page.waitForURL(`${MOCK}${museThreadPath(T.two.id)}`, { timeout: 10_000 });
  await until((s) => s.shown && s.current.join() === T.two.title, '再换一个');
  await clickRow('Main chat');
  await page.waitForURL(`${MOCK}${MUSE_APP_PATH}`, { timeout: 10_000 });
  await until((s) => s.shown && s.current.join() === 'Main chat', '回到主聊天');
  check(true, '再点一个旁聊、再点主聊天：都换过去了');

  console.log('\n[Muse 固定列表：自己打开 Muse 的列表 → 给它让位；收起后马上回来；里面的变化跟着更新]');
  await page.locator('#chats').click();
  const over = await until((s) => s.native && !s.shown, 'Muse 的列表打开时固定的那一列让出来');
  check(over.native, 'Muse 自己的列表照常能打开（搜索、新建在那里），没被固定的那一列挡住');
  await page.evaluate((id) => /** @type {any} */ (window).__remove(id), T.quiet.id);
  await page.waitForTimeout(1200);
  await page.mouse.click(900, 300);
  const fresh = await until((s) => !s.native && s.shown && s.titles.length === titles.length - 1, 'Muse 的列表收起、固定的那一列回来', 15_000);
  check(!fresh.titles.includes(T.quiet.title), '在 Muse 里删掉的旁聊，它的列表再打开过一次后也从固定的那一列里没了');

  console.log('\n[Muse 固定列表：刷新页面 → 还固定着]');
  await page.reload();
  await page.waitForLoadState();
  const again = await until((s) => s.shown, '刷新后固定的那一列还在');
  check(again.titles.length === titles.length - 1 && (again.main?.left ?? 0) >= (again.col?.right ?? 9999) && again.opens === 0, `刷新后没打开过 Muse 的列表，会话照样都列着（本机记着的 ${again.titles.length - 1} 个）`);

  console.log('\n[Muse 固定列表：窄窗口]');
  await page.setViewportSize({ width: 500, height: 760 });
  const narrow = await until((s) => (s.col?.width ?? 0) < 200 && (s.input?.right ?? 9999) <= 500, '窄窗口里重新摆好');
  check(narrow.shown && (narrow.input?.width ?? 0) >= 220 && (narrow.input?.left ?? 0) >= (narrow.col?.right ?? 9999) && !narrow.sideways, `500 像素宽：列表收窄到 ${narrow.col?.width}，输入框还有 ${narrow.input?.width}，不重叠`);
  await page.screenshot({ path: join(shots, '77-muse-pin-narrow.png') });
  await page.setViewportSize({ width: 1100, height: 760 });
  await until((s) => (s.col?.width ?? 0) === 300, '拉宽后恢复');

  console.log('\n[Muse 固定列表：对话区的宽度写死时换别的办法让；怎么都让不开时照实说]');
  await page.addStyleTag({ content: '#main { flex: none !important; width: calc(100vw - 72px); box-sizing: border-box; }' });
  await page.setViewportSize({ width: 1000, height: 760 });
  const hard = await until((s) => (s.input?.right ?? 9999) <= 1000 && (s.input?.left ?? 0) >= (s.col?.right ?? 9999) && (s.main?.right ?? 9999) <= 1001, '宽度写死的对话区也让开');
  check(!hard.sideways && (hard.main?.right ?? 9999) <= 1001, `宽度写死的写法：对话区 ${hard.main?.left}–${hard.main?.right}，没挤出窗口`);
  // Muse 右边自己的面板开着（真实页面上常这样）：按对话区剩下的宽度分，不压到那块面板
  await page.addStyleTag({ content: '#main { width: calc(100vw - 72px - 360px) !important; } #dock { right: 360px !important; }' });
  await page.setViewportSize({ width: 1100, height: 760 });
  const side = await until((s) => (s.col?.width ?? 0) === 240 && (s.input?.left ?? 0) >= (s.col?.right ?? 9999), '右边开着面板时重新摆好');
  check((side.input?.right ?? 9999) <= 740 && (side.main?.right ?? 9999) <= 741, `Muse 右边的面板开着：列收到 ${side.col?.width}，对话区 ${side.main?.left}–${side.main?.right}，没压到右边`);
  await page.addStyleTag({ content: '#composer textarea { min-width: 900px; }' });
  await page.setViewportSize({ width: 960, height: 760 });
  await pinStatus('cover');
  const covered = await until((s) => s.mainStyle === '', '让不开时样式还原');
  check(covered.shown && covered.mainStyle === '' && ((await panel.getByTestId('muse-pin-status').textContent()) ?? '').includes('没能让对话区让开'), '怎么都让不开（内容比窗口还宽）：列表照样显示，对话区的样式还原，「Muse」页写明盖住了');

  console.log('\n[Muse 固定列表：收起后还留在页面里的那种浮层；结构摘要里有这一段]');
  await page.reload();
  await page.waitForLoadState();
  await page.evaluate(() => /** @type {any} */ (window).__sidebarMode('overlay-keep'));
  await page.setViewportSize({ width: 1100, height: 760 });
  await pinStatus('pinned');
  await clickRow(T.yest.title);
  await page.waitForURL(`${MOCK}${museThreadPath(T.yest.id)}`, { timeout: 10_000 });
  await until((s) => s.shown && s.current.join() === T.yest.title, '这种写法也能换过去、列表还在');
  await panel.getByTestId('muse-help').evaluate((el) => (/** @type {HTMLDetailsElement} */ (el).open = true));
  await panel.getByTestId('muse-diag').click();
  // 侧边栏是和 muse-chats 那一部分共用的：框里还留着没选固定时生成的那一份，要等到新的
  await panel.waitForFunction(() => /\[固定会话列表\] (?!没选固定)/.test(/** @type {HTMLTextAreaElement | null} */ (document.querySelector('[data-testid="muse-diag-text"]'))?.value ?? ''), undefined, { timeout: 5000 });
  const diag = await panel.getByTestId('muse-diag-text').inputValue();
  check(diag.includes('收起时还留在页面里') && diag.includes('Chats 按钮找到了') && ALL.every((x) => !diag.includes(x.title)), `页面结构摘要里写明固定的情况、Muse 的列表是怎么收起来的，没有任何标题（${diag.slice(diag.indexOf('[固定会话列表]')).split('\n').slice(0, 2).join(' / ')}）`);

  console.log('\n[Muse 固定列表：Muse 那边点不成 → 知道网址的按网址打开]');
  await page.evaluate(() => document.getElementById('chats')?.remove());
  await clickRow(T.two.title);
  await page.waitForURL(`${MOCK}${museThreadPath(T.two.id)}`, { timeout: 15_000 });
  check(true, '页面上找不到 Chats 按钮：开过的旁聊按它的网址打开');
  await until((s) => s.shown && s.current.join() === T.two.title, '按网址打开后列表还在');
  await page.evaluate(() => document.getElementById('chats')?.remove());
  await clickRow(T.old.title);
  const said = await until((s) => !!s.note, '打不开时说一句');
  check(said.note?.includes('没能打开') === true && page.url().endsWith(museThreadPath(T.two.id)), `没开过、不知道网址的：不乱点，照实说（${said.note}）`);

  console.log('\n[Muse 固定列表：改回"不固定" → 页面马上还原；设置里关掉 Muse 聊天列表时不能选]');
  await offRadio.check();
  const back = await until((s) => !s.there, '那一列收起');
  check(back.mainStyle === '' && back.main?.left === 72 && back.input?.left === 88, '那一列没了，对话区回到原来的位置，加过的样式都去掉了');
  check((await page.evaluate(() => document.querySelectorAll('[data-tubemuse]').length)) === 0, '页面上不留任何东西');
  await t.options.getByTestId('musechats-enabled').uncheck();
  await panel.locator('[data-testid="muse-pin"]:disabled').waitFor({ timeout: 5000 });
  await t.options.getByTestId('musechats-enabled').check();
  await panel.locator('[data-testid="muse-pin"]:not(:disabled)').waitFor({ timeout: 5000 });
  check(true, 'Muse 聊天列表在设置里关着时，单选按钮是灰的');
  const reqs = requests.slice(reqStart).filter((r) => r.path.startsWith('/mchat'));
  const pages = new Set([MUSE_APP_PATH, ...ALL.map((x) => museThreadPath(x.id))]);
  check(reqs.every((r) => r.method === 'GET' && pages.has(r.path)), '仿 Muse 收到的请求只有打开页面本身，没有另外发去的');
  await page.close();
  await panel.bringToFront();
}
