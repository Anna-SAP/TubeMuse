// @ts-check
// QQ 音乐（DECISIONS §111）：侧边栏「QQ」页认出单曲页上的这首、一键收藏、标签、点一下在新标签页打开、重启浏览器后收藏还在，以及这一页的红线。
// 页面是照 2026-12-17 实测结构写的仿 QQ 音乐（tests/e2e/qqmusic-pages.mjs）：单页应用，站内换歌时网址先换、歌名后到。
// 最后一节会重启浏览器（之后这一组的页面都关了），所以排在所在那一组的最后（tests/unit/ci-shards.test.ts 守着）。
import { join } from 'node:path';
import { check, MOCK, shots } from '../harness.mjs';
import { QQ_MUSIC_SONGS, QQ_MUSIC_TOPLIST, qqMusicSongPath } from '../qqmusic-pages.mjs';

/** @param {import('../harness.mjs').Harness} t */
export async function qqmusic(t) {
  const { options, requests, consoleErrors } = t;
  const panel = await t.openPanel();
  const [A, C, B] = QQ_MUSIC_SONGS;
  if (!A || !B || !C) throw new Error('qqmusic-pages: 少了歌');
  const reqStart = requests.length;
  /** 侧边栏自己发出的、和 QQ 音乐有关的请求（一个都不该有） @type {string[]} */
  const panelRequests = [];
  const onPanelRequest = (/** @type {import('playwright').Request} */ r) => {
    if (/qqmusic|y\.qq\.com|gtimg/i.test(r.url())) panelRequests.push(r.url());
  };
  panel.on('request', onPanelRequest);
  const stored = () => panel.evaluate(async () => (await /** @type {any} */ (globalThis).chrome.storage.local.get('qqMusic')).qqMusic ?? { songs: {} });
  const current = () => panel.getByTestId('qqmusic-current');
  const currentIs = (/** @type {string} */ id) => panel.locator(`[data-testid="qqmusic-current"][data-id="${id}"]`).waitFor({ timeout: 8000 });
  const items = () => panel.getByTestId('qqmusic-item');
  const item = (/** @type {string} */ id) => panel.locator(`[data-testid="qqmusic-item"][data-id="${id}"]`);
  const songUrl = (/** @type {string} */ id) => `${MOCK}${qqMusicSongPath(id)}`;

  // ───────────────────────── QQ 音乐 ─────────────────────────
  console.log('\n[QQ 音乐：设置页有这一节、默认开着；"网络出口"里写明页面脚本读什么]');
  const section = (await options.locator('#qqmusic').textContent()) ?? '';
  check(section.includes('23. QQ 音乐') && (await options.getByTestId('qqmusic-enabled').isChecked()), '设置页"23. QQ 音乐"：默认开着');
  check(((await options.getByTestId('egress-qqmusic-script').textContent()) ?? '').includes('y.qq.com'), '"网络出口"一节写明注入 y.qq.com 的脚本只读什么、不做什么');

  await panel.bringToFront();
  const tabs = await panel.getByRole('tab').allTextContents();
  check(tabs.indexOf('QQ') === tabs.indexOf('Suno') + 1, `导航栏里「QQ」紧跟在「Suno」后面：${tabs.join(' ')}`);
  await panel.getByRole('tab', { name: 'QQ', exact: true }).click();
  await panel.getByTestId('qqmusic-view').waitFor({ timeout: 5000 });
  await panel.getByTestId('qqmusic-tab-status').filter({ hasText: '不是 QQ 音乐' }).waitFor({ timeout: 5000 });
  check(((await panel.getByTestId('qqmusic-empty').textContent()) ?? '').includes('还没有收藏'), '侧边栏「QQ」页：还没有收藏时说明怎么开始；当前标签页不是 QQ 音乐时说清楚');

  console.log('\n[QQ 音乐：打开排行榜（不是单曲页）→ 说清楚 → 站内点进一首（网址先换、歌名后到）→ 认出这一首]');
  const [page] = await Promise.all([t.context.waitForEvent('page'), panel.evaluate((url) => /** @type {any} */ (globalThis).chrome.tabs.create({ url, active: true }), `${MOCK}${QQ_MUSIC_TOPLIST}`)]);
  page.on('pageerror', (e) => consoleErrors.push(`qqmusic pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(`qqmusic: ${m.text()}`));
  await page.waitForLoadState();
  await panel.getByTestId('qqmusic-tab-status').filter({ hasText: '不是单曲页' }).waitFor({ timeout: 8000 });
  check(true, '排行榜不是单曲页：侧边栏说明点进一首歌就会出现');
  const bodyChildren = await page.evaluate(() => document.body.childElementCount);
  const headChildren = await page.evaluate(() => document.head.childElementCount);
  await page.evaluate((path) => /** @type {any} */ (window).__go(path, { delay: 1500 }), qqMusicSongPath(A.id));
  await currentIs(A.id);
  check(
    ((await panel.getByTestId('qqmusic-current-title').textContent()) ?? '').includes('歌名还没读到') && (await panel.getByTestId('qqmusic-current-pending').count()) === 1,
    '网址已经换成单曲页、歌名还没出来：按网址认出是哪一首，歌名空着、说明还在加载',
  );
  await current().getByTestId('qqmusic-current-title').filter({ hasText: A.title }).waitFor({ timeout: 8000 });
  const cur1 = (await current().textContent()) ?? '';
  check(cur1.includes(A.title) && cur1.includes(A.singers[0]?.name ?? '?') && cur1.includes(`专辑：${A.album.name}`), `歌名到了：歌名、歌手、专辑（${cur1.slice(0, 80)}…）`);

  console.log('\n[QQ 音乐：一键"收藏这首" → 存在本机（按歌曲 ID）；收藏后加标签]');
  await current().getByTestId('qqmusic-save').click();
  await current().getByTestId('qqmusic-unsave').waitFor({ timeout: 5000 });
  await item(A.id).waitFor({ timeout: 5000 });
  await current().getByRole('textbox', { name: '加标签' }).fill('韩语, Rap');
  await current().getByRole('textbox', { name: '加标签' }).press('Enter');
  await item(A.id).getByText('#Rap').waitFor({ timeout: 5000 });
  const s1 = await stored();
  const a1 = s1.songs[A.id];
  check(
    Object.keys(s1.songs).length === 1 &&
      a1?.id === A.id &&
      a1.title === A.title &&
      JSON.stringify(a1.singers) === JSON.stringify([A.singers[0]?.name]) &&
      a1.album === A.album.name &&
      JSON.stringify(a1.tags) === JSON.stringify(['韩语', 'Rap']) &&
      typeof a1.savedAt === 'number',
    `点一下就收好：按歌曲 ID 存在本机，有歌名、歌手、专辑、标签（${JSON.stringify(a1)}）`,
  );

  console.log('\n[QQ 音乐：从这一首换到另一首（网址先换、页面上还是上一首的）→ 不把上一首的歌名算到新的一首头上 → 新的到了再认；收藏时直接打标签]');
  await page.evaluate((path) => /** @type {any} */ (window).__go(path, { delay: 2500, keepOld: true }), qqMusicSongPath(C.id));
  await currentIs(C.id);
  await panel.waitForTimeout(700);
  const stale = (await current().textContent()) ?? '';
  check(
    (await page.evaluate(() => document.querySelector('.data__name_txt')?.textContent)) === A.title && !stale.includes(A.title) && stale.includes('歌名还没读到'),
    '页面上还显示着上一首（数据没回来），网址已是新的一首：侧边栏不显示上一首的歌名（宁可空着，不张冠李戴）',
  );
  await current().getByTestId('qqmusic-current-title').filter({ hasText: C.title }).waitFor({ timeout: 8000 });
  check(((await current().getByTestId('qqmusic-singers').textContent()) ?? '') === '李宗斌 / 一凡', '合唱的两位歌手都认出来了');
  await current().getByRole('textbox', { name: '加标签' }).fill('国语');
  await current().getByRole('textbox', { name: '加标签' }).press('Enter');
  await item(C.id).waitFor({ timeout: 5000 });
  const c1 = (await stored()).songs[C.id];
  check(c1?.title === C.title && JSON.stringify(c1.singers) === '["李宗斌","一凡"]' && JSON.stringify(c1.tags) === '["国语"]', `写标签回车：收藏同时打上标签（${JSON.stringify(c1)}）`);

  const rows = await items().evaluateAll((els) =>
    els.map((e) => ({
      id: e.getAttribute('data-id'),
      title: e.querySelector('[data-testid="qqmusic-item-link"]')?.textContent ?? '',
      href: e.querySelector('[data-testid="qqmusic-open"]')?.getAttribute('href') ?? '',
      linkHref: e.querySelector('[data-testid="qqmusic-item-link"]')?.getAttribute('href') ?? '',
      target: e.querySelector('[data-testid="qqmusic-open"]')?.getAttribute('target') ?? '',
      rel: e.querySelector('[data-testid="qqmusic-open"]')?.getAttribute('rel') ?? '',
      now: !!e.querySelector('[data-testid="qqmusic-item-now"]'),
      text: e.textContent ?? '',
    })),
  );
  check(rows.length === 2 && rows[0]?.id === C.id && rows[1]?.id === A.id, '列表：最近收藏的在前');
  check(
    rows.every((r) => r.target === '_blank' && r.rel.includes('noopener') && r.href === r.linkHref) && rows[1]?.href === songUrl(A.id) && rows[1]?.text.includes(`专辑：${A.album.name}`),
    `点歌名或"在 QQ 音乐打开"都在新标签页打开这首歌的单曲页：${rows[1]?.href}`,
  );
  check(rows[0]?.now === true && rows[1]?.now === false, '当前单曲页上的这首在列表里标着"当前页"');

  console.log('\n[QQ 音乐：搜索（歌名、歌手、专辑、标签）与按标签筛]');
  const search = panel.getByRole('searchbox', { name: '搜索收藏的单曲' });
  await search.fill('一凡');
  await panel.waitForFunction((n) => document.querySelectorAll('[data-testid="qqmusic-item"]').length === n, 1, { timeout: 3000 });
  check((await items().first().getAttribute('data-id')) === C.id, '按歌手搜到那一首');
  await search.fill('');
  await panel.getByTestId('qqmusic-tag-filter').getByRole('button', { name: /#Rap/ }).click();
  await panel.waitForFunction((n) => document.querySelectorAll('[data-testid="qqmusic-item"]').length === n, 1, { timeout: 3000 });
  check((await items().first().getAttribute('data-id')) === A.id, '点标签只看带这个标签的');
  await panel.getByTestId('qqmusic-tag-filter').getByRole('button', { name: /#Rap/ }).click();
  await panel.waitForFunction((n) => document.querySelectorAll('[data-testid="qqmusic-item"]').length === n, 2, { timeout: 3000 });

  console.log('\n[QQ 音乐：点"在 QQ 音乐打开" → 新标签页打开它的单曲页 → 侧边栏认出它、标着"已收藏"]');
  const [songPage] = await Promise.all([t.context.waitForEvent('page'), item(A.id).getByTestId('qqmusic-open').click()]);
  songPage.on('pageerror', (e) => consoleErrors.push(`qqmusic song pageerror: ${e.message}`));
  songPage.on('console', (m) => m.type() === 'error' && consoleErrors.push(`qqmusic song: ${m.text()}`));
  await songPage.waitForLoadState();
  check(songPage.url() === songUrl(A.id), `打开的是这首歌的单曲页：${songPage.url()}`);
  await songPage.bringToFront();
  await currentIs(A.id);
  await current().getByTestId('qqmusic-unsave').waitFor({ timeout: 5000 });
  check(((await current().textContent()) ?? '').includes('#韩语') && ((await current().textContent()) ?? '').includes(A.title), '直接打开的单曲页：马上认出这一首，标着"★ 已收藏"和它的标签');
  await panel.screenshot({ path: join(shots, '72-qqmusic.png'), fullPage: true });

  console.log('\n[QQ 音乐：移出收藏 → 撤销，标签都回来]');
  await item(A.id).getByTestId('qqmusic-remove').click();
  await panel.getByTestId('qqmusic-undo').waitFor({ timeout: 5000 });
  check((await item(A.id).count()) === 0 && (await current().getByTestId('qqmusic-save').count()) === 1, '移出后列表里没有了，上面的按钮变回"收藏这首"');
  await panel.getByTestId('qqmusic-undo').click();
  await item(A.id).waitFor({ timeout: 5000 });
  check(JSON.stringify((await stored()).songs[A.id]) === JSON.stringify(a1), '撤销：原样回来（收藏时间、标签都在）');

  console.log('\n[QQ 音乐：在设置里关掉 → 不再认单曲页上的歌，收藏还在；再打开就回来]');
  await options.getByTestId('qqmusic-enabled').uncheck();
  await panel.getByText('QQ 音乐功能已在设置里关闭').first().waitFor({ timeout: 5000 });
  await panel.waitForFunction(() => !document.querySelector('[data-testid="qqmusic-current"]'), null, { timeout: 5000 });
  check((await items().count()) === 2, '关掉后：不显示单曲页上的歌，收藏的 2 首还在');
  await options.getByTestId('qqmusic-enabled').check();
  await currentIs(A.id);
  check(true, '再打开：马上又认出单曲页上的这一首');

  console.log('\n[QQ 音乐：歌名还没出来时就收藏（只有歌曲 ID）→ 歌名到了自动补上，标签和收藏时间不动]');
  await page.bringToFront();
  await page.evaluate((path) => /** @type {any} */ (window).__go(path, { delay: 3000 }), qqMusicSongPath(B.id));
  await currentIs(B.id);
  await current().getByTestId('qqmusic-save').click();
  await item(B.id).waitFor({ timeout: 5000 });
  const b0 = (await stored()).songs[B.id];
  check(b0?.title === '' && ((await item(B.id).textContent()) ?? '').includes(`单曲 ${B.id}`), '歌名还没读到也能收：列表里先用歌曲 ID 代替歌名');
  let b1 = b0;
  for (let i = 0; i < 50 && !b1?.title; i++) {
    await panel.waitForTimeout(200);
    b1 = (await stored()).songs[B.id];
  }
  check(b1?.title === B.title && b1.album === B.album.name && b1.savedAt === b0?.savedAt && ((await item(B.id).textContent()) ?? '').includes(B.title), `歌名到了自动补上（${b1?.title}），收藏时间不变`);

  console.log('\n[QQ 音乐：红线——不点 QQ 音乐的任何东西、不往页面加东西、不改页面、不向 QQ 音乐发请求]');
  check(
    (await page.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0 && (await songPage.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0,
    '没有点 QQ 音乐页面上的任何东西（不播放、不收藏、不下载）',
  );
  const untouched = (/** @type {import('playwright').Page} */ p) =>
    p.evaluate(() => {
      const w = /** @type {any} */ (window);
      return document.getElementById('main')?.innerHTML === w.__rendered && document.querySelectorAll('[data-tubemuse]').length === 0;
    });
  check(
    (await untouched(page)) &&
      (await untouched(songPage)) &&
      (await page.evaluate(() => document.body.childElementCount)) === bodyChildren &&
      (await page.evaluate(() => document.head.childElementCount)) === headChildren,
    'QQ 音乐页面上一个元素都没加、页面自己渲染出的内容原样未动（收藏、标签都在侧边栏里做）',
  );
  const qqReqs = requests.slice(reqStart).filter((r) => r.path.startsWith('/qqmusic'));
  const pageOwn = (/** @type {{ path: string }} */ r) => r.path === QQ_MUSIC_TOPLIST || r.path === qqMusicSongPath(A.id);
  check(qqReqs.length > 0 && qqReqs.every(pageOwn), `仿 QQ 音乐收到的请求只有打开页面本身，没有 TubeMuse 发去的：${[...new Set(qqReqs.filter((r) => !pageOwn(r)).map((r) => r.path))].join(', ') || '无'}`);
  check(panelRequests.length === 0, `侧边栏没向 QQ 音乐发任何请求，也没加载它的图片（${panelRequests.join(', ') || '无'}）`);
  panel.off('request', onPanelRequest);

  console.log('\n[QQ 音乐：关掉浏览器再打开（同一个用户目录）→ 收藏原样还在，「QQ」页照常列出]');
  const before = await stored();
  await t.context.close();
  const context = (t.context = await t.launchBrowser());
  await context.route('**/*', t.guard);
  let [sw] = context.serviceWorkers();
  sw ??= await context.waitForEvent('serviceworker', { timeout: 20000 });
  const after = await sw.evaluate(async () => (await /** @type {any} */ (globalThis).chrome.storage.local.get('qqMusic')).qqMusic);
  check(JSON.stringify(after) === JSON.stringify(before) && Object.keys(after?.songs ?? {}).length === 3, `重启后存储里的收藏原样还在（${Object.keys(after?.songs ?? {}).length} 首，标签、收藏时间不变）`);
  const panel2 = await context.newPage();
  panel2.on('pageerror', (e) => consoleErrors.push(`sidepanel(restart) pageerror: ${e.message}`));
  panel2.on('console', (m) => m.type() === 'error' && consoleErrors.push(`sidepanel(restart): ${m.text()}`));
  await panel2.goto(`chrome-extension://${t.extId}/sidepanel.html`);
  await panel2.getByRole('tab', { name: 'QQ', exact: true }).click();
  await panel2.locator(`[data-testid="qqmusic-item"][data-id="${A.id}"]`).waitFor({ timeout: 8000 });
  const ids = await panel2.getByTestId('qqmusic-item').evaluateAll((els) => els.map((e) => e.getAttribute('data-id')));
  check(JSON.stringify(ids) === JSON.stringify([B.id, C.id, A.id]) && ((await panel2.locator(`[data-testid="qqmusic-item"][data-id="${A.id}"]`).textContent()) ?? '').includes('#韩语'), `重启后「QQ」页照常列出 3 首（最近收藏的在前）和各自的标签`);
}
