// @ts-check
// Suno（DECISIONS §98）：侧边栏「Suno」页认出播放条上的这首、一键收藏（同名的版本按歌曲 ID 分开）、标签、"在 Suno 播放"，以及这一页的红线。
// 「下载歌词」（DECISIONS §113）：歌曲页上把这一页的歌词存成"歌名 lyrics.txt"；折叠着、详情栏里又没有这一首时替你点歌词末尾的"… More"（只点这一个），
// 展不开、认不出按钮就照实说；详情栏里是别的歌时不取它的。
// 「下载 Style」（DECISIONS §160）：旁边另一个按钮，把 Styles 栏的全文原样存成"歌名 Style.txt"；只点 Styles 自己的"… More"，读不全、不像的都照实说、不存。
// 页面是照 2026-12-05、2026-12-18 实测结构写的仿 Suno（tests/e2e/suno-pages.mjs）：播放条先换歌、音频后到；歌曲页一打开播放条上就是这首。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, MOCK, shots } from '../harness.mjs';
import { SUNO_INSTRUMENTAL, SUNO_SONGS } from '../suno-pages.mjs';

/** @param {import('../harness.mjs').Harness} t */
export async function suno(t) {
  const { context, options, requests, consoleErrors } = t;
  const panel = await t.openPanel();
  const [A, B, C] = SUNO_SONGS;
  if (!A || !B || !C) throw new Error('suno-pages: 少了歌');
  const reqStart = requests.length;
  /** 侧边栏自己发出的、和 Suno 有关的请求（只该有封面） @type {{ url: string; method: string; referer: string | undefined }[]} */
  const panelRequests = [];
  const onPanelRequest = (/** @type {import('playwright').Request} */ r) => {
    if (/suno/i.test(r.url())) panelRequests.push({ url: r.url(), method: r.method(), referer: r.headers().referer });
  };
  panel.on('request', onPanelRequest);
  const stored = () => panel.evaluate(async () => (await /** @type {any} */ (globalThis).chrome.storage.local.get('suno')).suno ?? { songs: {} });
  const current = () => panel.getByTestId('suno-current');
  const currentIs = (/** @type {string} */ id) => panel.locator(`[data-testid="suno-current"][data-id="${id}"]`).waitFor({ timeout: 8000 });
  const items = () => panel.getByTestId('suno-item');
  const item = (/** @type {string} */ id) => panel.locator(`[data-testid="suno-item"][data-id="${id}"]`);

  // ───────────────────────── Suno ─────────────────────────
  console.log('\n[Suno：设置页有这一节、默认开着；网络出口只多了封面的图片 CDN；说清楚 mp3 的情况]');
  const section = (await options.locator('#suno').textContent()) ?? '';
  check(section.includes('22. Suno') && (await options.getByTestId('suno-enabled').isChecked()) && section.includes('mp3'), '设置页"22. Suno"：默认开着，说明 mp3 为什么拿不到');
  check(((await options.locator('#egress').textContent()) ?? '').includes('cdn2.suno.ai'), '"网络出口"列出 Suno 的封面 CDN（只作图片加载）');

  await panel.bringToFront();
  await panel.getByRole('tab', { name: 'Suno', exact: true }).click();
  await panel.getByTestId('suno-view').waitFor({ timeout: 5000 });
  await panel.getByTestId('suno-tab-status').filter({ hasText: '不是 Suno' }).waitFor({ timeout: 5000 });
  check(
    ((await panel.getByTestId('suno-empty').textContent()) ?? '').includes('还没有收藏') &&
      ((await panel.getByTestId('suno-mp3-note').textContent()) ?? '').includes('不代为下载') &&
      ((await panel.getByTestId('suno-mp3-note').textContent()) ?? '').includes('Download'),
    '侧边栏「Suno」页：还没有收藏时说明怎么开始；如实说明 mp3 只能用 Suno 自己的 Download，TubeMuse 不代为下载、不绕过；当前标签页不是 Suno',
  );

  console.log('\n[Suno：打开创作页 → 播放条上还没有歌时说清楚 → 放一首 → 侧边栏认出这一首（歌曲 ID、标题、作者、时长、封面）]');
  const createUrl = `${MOCK}/suno/create?wid=default`;
  const [page] = await Promise.all([context.waitForEvent('page'), panel.evaluate((url) => /** @type {any} */ (globalThis).chrome.tabs.create({ url, active: true }), createUrl)]);
  page.on('pageerror', (e) => consoleErrors.push(`suno pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(`suno: ${m.text()}`));
  await page.waitForLoadState();
  await panel.getByTestId('suno-tab-status').filter({ hasText: '播放条上还没有歌' }).waitFor({ timeout: 8000 });
  check(true, '播放条上还没有歌：侧边栏说明放一首就会出现');
  check((await panel.getByTestId('suno-lyrics').count()) === 0, '创作页不是一首歌自己的页面：没有「下载歌词」');
  await page.evaluate((id) => /** @type {any} */ (window).__play(id), A.id);
  await currentIs(A.id);
  await current().getByTestId('suno-duration').filter({ hasText: '0:34' }).waitFor({ timeout: 5000 });
  const cur1 = (await current().textContent()) ?? '';
  check(
    cur1.includes('▶ 正在播放') && cur1.includes(A.title) && cur1.includes(A.author) && cur1.includes(`ID ${A.id.slice(0, 8)}`) && (await current().getByTestId('suno-author').getAttribute('href')) === `${MOCK}/suno/@${A.handle}`,
    `认出播放条上的这一首：标题、作者（链到主页）、时长、歌曲 ID 前几位（${cur1.slice(0, 80)}…）`,
  );
  await panel.waitForFunction(() => {
    const img = /** @type {HTMLImageElement | null} */ (document.querySelector('[data-testid="suno-current"] img.suno-cover'));
    return !!img && img.complete && img.naturalWidth > 0;
  }, null, { timeout: 5000 });
  check(true, '封面从 Suno 的图片 CDN 加载出来了');
  const elementsBefore = await page.evaluate(() => document.querySelectorAll('*').length);

  console.log('\n[Suno：一键"收藏这首" → 存在本机（按歌曲 ID）；收藏时就能加标签]');
  await current().getByTestId('suno-save').click();
  await current().getByTestId('suno-unsave').waitFor({ timeout: 5000 });
  await item(A.id).waitFor({ timeout: 5000 });
  await current().getByRole('textbox', { name: '加标签' }).fill('UK garage, 精选');
  await current().getByRole('textbox', { name: '加标签' }).press('Enter');
  await item(A.id).getByText('#精选').waitFor({ timeout: 5000 });
  const s1 = await stored();
  const a1 = s1.songs[A.id];
  check(
    Object.keys(s1.songs).length === 1 &&
      a1?.title === A.title &&
      a1.author === A.author &&
      a1.handle === A.handle &&
      a1.duration === A.seconds &&
      a1.cover === `${MOCK}/sunoimg/${A.id}.jpeg` &&
      JSON.stringify(a1.tags) === JSON.stringify(['UK garage', '精选']) &&
      !('audio' in a1) &&
      !JSON.stringify(s1).includes('blob:'),
    `点一下就收好：按歌曲 ID 存在本机，有标题、作者、时长、封面地址（去掉了 ?width=）、标签；不存音频（${JSON.stringify(a1)}）`,
  );

  console.log('\n[Suno：换到同名的另一个版本 → 播放条先换、音频还没到时不把上一首的时长算到它头上 → 音频到了显示它自己的时长 → 也收下，两首分开]');
  await page.evaluate((id) => {
    const w = /** @type {any} */ (window);
    /** @type {HTMLAudioElement | null} */ (document.getElementById('active-audio-play'))?.pause();
    w.__switchBar(id);
  }, B.id);
  await currentIs(B.id);
  await page.waitForTimeout(1500);
  check(
    (await current().getByTestId('suno-duration').count()) === 0 && ((await current().textContent()) ?? '').includes('播放条上（没在放）'),
    '播放条已经换成新的这首、音频还没载入：不显示时长（<audio> 里还是上一首的，不张冠李戴）',
  );
  check(((await panel.getByTestId('suno-current-versions').textContent()) ?? '').includes('还有 1 首同名的'), '提示收藏里已经有 1 首同名的（别的版本）');
  await page.evaluate(() => /** @type {any} */ (window).__loadAudio());
  await current().getByTestId('suno-duration').filter({ hasText: '0:36' }).waitFor({ timeout: 5000 });
  check(((await current().textContent()) ?? '').includes('▶ 正在播放'), '音频到了：显示这一首自己的时长，正在播放');
  await current().getByTestId('suno-save').click();
  await item(B.id).waitFor({ timeout: 5000 });
  const rows = await items().evaluateAll((els) =>
    els.map((e) => ({
      id: e.getAttribute('data-id'),
      title: e.querySelector('[data-testid="suno-item-link"]')?.textContent ?? '',
      href: e.querySelector('[data-testid="suno-play"]')?.getAttribute('href') ?? '',
      target: e.querySelector('[data-testid="suno-play"]')?.getAttribute('target') ?? '',
      duration: e.querySelector('[data-testid="suno-duration"]')?.textContent ?? '',
      shortId: e.querySelector('[data-testid="suno-id"]')?.textContent ?? '',
      versions: e.querySelector('[data-testid="suno-item-versions"]')?.textContent ?? '',
      now: !!e.querySelector('[data-testid="suno-item-now"]'),
    })),
  );
  check(
    rows.length === 2 && rows[0]?.id === B.id && rows[1]?.id === A.id && rows.every((r) => r.title.includes(A.title) && r.versions.includes('同名 2 首')),
    '同名的两个版本分开收、分开显示，都标着"同名 2 首"；最近收藏的在前',
  );
  check(rows[0]?.duration.includes('0:36') && rows[1]?.duration.includes('0:34') && rows[0].shortId !== rows[1].shortId, `靠时长和 ID 分得开：${rows.map((r) => `${r.duration} ${r.shortId}`).join(' / ')}`);
  check(rows[0]?.now === true && rows[1]?.now === false, '播放条上的这首在列表里标着"播放条上"');
  check(rows.every((r) => r.target === '_blank') && rows[0]?.href === `${MOCK}/suno/song/${B.id}`, '"在 Suno 播放"在新标签页打开这首歌自己的页面（按歌曲 ID，不按标题）');

  console.log('\n[Suno：搜索（标题、作者、标签、ID）与按标签筛]');
  const search = panel.getByRole('searchbox', { name: '搜索收藏的歌' });
  await search.fill(B.id.slice(0, 8));
  await panel.waitForFunction((n) => document.querySelectorAll('[data-testid="suno-item"]').length === n, 1, { timeout: 3000 });
  check((await items().first().getAttribute('data-id')) === B.id, '按 ID 前几位搜到那一个版本');
  await search.fill('');
  await panel.getByTestId('suno-tag-filter').getByRole('button', { name: /#精选/ }).click();
  await panel.waitForFunction((n) => document.querySelectorAll('[data-testid="suno-item"]').length === n, 1, { timeout: 3000 });
  check((await items().first().getAttribute('data-id')) === A.id, '点标签只看带这个标签的');
  await panel.getByTestId('suno-tag-filter').getByRole('button', { name: /#精选/ }).click();
  await panel.waitForFunction((n) => document.querySelectorAll('[data-testid="suno-item"]').length === n, 2, { timeout: 3000 });

  console.log('\n[Suno：认不出播放条（改版）时说清楚，不静默；暂停了标成"没在放"]');
  await page.evaluate(() => /** @type {any} */ (window).__breakBar());
  await panel.getByTestId('suno-tab-status').filter({ hasText: '认不出播放条上是哪一首' }).waitFor({ timeout: 8000 });
  check((await current().count()) === 0, '音乐在放、播放条认不出来：侧边栏说明（Suno 可能改版了），不显示一首猜的歌');
  await page.evaluate(() => /** @type {any} */ (window).__restoreBar());
  await currentIs(B.id);
  await page.evaluate(() => /** @type {any} */ (window).__pause());
  await current().getByText('播放条上（没在放）').waitFor({ timeout: 5000 });
  check(true, '暂停后标成"播放条上（没在放）"');

  console.log('\n[Suno：点"在 Suno 播放" → 新标签页打开这首歌的页面 → 侧边栏认出它、标着"已收藏"]');
  const [songPage] = await Promise.all([context.waitForEvent('page'), item(A.id).getByTestId('suno-play').click()]);
  songPage.on('pageerror', (e) => consoleErrors.push(`suno song pageerror: ${e.message}`));
  songPage.on('console', (m) => m.type() === 'error' && consoleErrors.push(`suno song: ${m.text()}`));
  await songPage.waitForLoadState();
  check(songPage.url() === `${MOCK}/suno/song/${A.id}`, `打开的是这一个版本自己的页面：${songPage.url()}`);
  await songPage.bringToFront();
  await currentIs(A.id);
  await current().getByTestId('suno-unsave').waitFor({ timeout: 5000 });
  check(((await current().textContent()) ?? '').includes('#精选'), '侧边栏认出这一首：标着"★ 已收藏"和它的标签');
  await panel.screenshot({ path: join(shots, '70-suno.png'), fullPage: true });

  console.log('\n[Suno：移出收藏 → 撤销，标签都回来]');
  await item(A.id).getByTestId('suno-remove').click();
  await panel.getByTestId('suno-undo').waitFor({ timeout: 5000 });
  check((await item(A.id).count()) === 0 && (await current().getByTestId('suno-save').count()) === 1, '移出后列表里没有了，上面的按钮变回"收藏这首"');
  await panel.getByTestId('suno-undo').click();
  await item(A.id).waitFor({ timeout: 5000 });
  check(JSON.stringify((await stored()).songs[A.id]) === JSON.stringify(a1), '撤销：原样回来（收藏时间、标签都在）');

  console.log('\n[Suno：在设置里关掉 → 不再认播放条上的歌，收藏还在；再打开就回来]');
  await options.getByTestId('suno-enabled').uncheck();
  await panel.getByText('Suno 功能已在设置里关闭').first().waitFor({ timeout: 5000 });
  await panel.waitForFunction(() => !document.querySelector('[data-testid="suno-current"]'), null, { timeout: 5000 });
  check((await items().count()) === 2, '关掉后：不显示播放条上的歌，收藏的 2 首还在');
  await options.getByTestId('suno-enabled').check();
  await currentIs(A.id);
  check(true, '再打开：马上又认出播放条上的这一首');

  console.log('\n[Suno：下载歌词——歌曲页上点一下，把这一页的歌词存成"歌名 lyrics.txt"（每句一行、段落标记独占一行、段落之间空一行）；折叠着时替你点"… More"]');
  const lyricsBlock = panel.getByTestId('suno-lyrics');
  await panel.locator(`[data-testid="suno-lyrics"][data-id="${A.id}"]`).waitFor({ timeout: 8000 });
  check((await lyricsBlock.getByTestId('suno-lyrics-other').count()) === 0, '歌曲页上：卡片下面有「⬇ 下载歌词（.txt）」；这一页就是播放条上这首，不另外标注');
  const clicksBeforeLyrics = await songPage.evaluate(() => /** @type {any} */ (window).__nativeClicks);
  const moreClicks = () => songPage.evaluate(() => /** @type {number} */ (/** @type {any} */ (window).__moreClicks));
  const lyricsState = () => songPage.locator('.lyrics button').getAttribute('aria-expanded');
  /** @type {import('playwright').Download[]} */
  const lyricFiles = [];
  const onDownload = (/** @type {import('playwright').Download} */ d) => lyricFiles.push(d);
  panel.on('download', onDownload);
  /** 点「下载歌词」，等它读完：返回界面上的结果（成功或原因） */
  const lyricsClick = async () => {
    await lyricsBlock.getByTestId('suno-lyrics-download').click();
    await panel.waitForFunction(() => document.querySelector('[data-testid="suno-lyrics-done"], [data-testid="suno-lyrics-error"]'), null, { timeout: 5000 });
    const err = lyricsBlock.getByTestId('suno-lyrics-error');
    return (await err.count()) ? { ok: false, text: (await err.textContent()) ?? '' } : { ok: true, text: (await lyricsBlock.getByTestId('suno-lyrics-done').textContent()) ?? '' };
  };
  /** 点「下载歌词」、等文件存下：返回文件名、内容和界面上的说明 */
  const lyricsDownload = async () => {
    const [d] = await Promise.all([panel.waitForEvent('download'), lyricsBlock.getByTestId('suno-lyrics-download').click()]);
    const body = readFileSync(/** @type {string} */ (await d.path()), 'utf8');
    await lyricsBlock.getByTestId('suno-lyrics-done').waitFor({ timeout: 5000 });
    return { name: d.suggestedFilename(), body, done: (await lyricsBlock.getByTestId('suno-lyrics-done').textContent()) ?? '' };
  };
  const expectedA = `${A.lyrics}\n`;

  check((await lyricsState()) === 'false', '歌曲页一打开，歌词栏是折叠着的（Suno 只放了前几行）');
  const f1 = await lyricsDownload();
  check(
    f1.name === `${A.title} lyrics.txt` && f1.body === expectedA && f1.done.includes('替你点了') && (await moreClicks()) === 1 && (await lyricsState()) === 'true',
    `折叠着、详情栏没开：替你点了一下歌词末尾的"… More"，展开后存成"${f1.name}"，内容和原文一致（段落标记独占一行、段落之间空一行、弯引号原样）；页面停在展开的样子（没点"Less"收回去）`,
  );

  await songPage.evaluate(() => {
    /** @type {any} */ (window).__setExpanded(false);
    /** @type {any} */ (window).__details(true);
  });
  const f2 = await lyricsDownload();
  check(
    f2.name === `${A.title} lyrics.txt` && f2.body === expectedA && f2.done.includes('详情栏') && !f2.done.includes('替你点了') && (await moreClicks()) === 1 && (await lyricsState()) === 'false',
    '折叠着、右边的详情栏显示的正是这一首：取它的全文，什么都不点（页面上的歌词还折叠着）',
  );

  await songPage.evaluate((id) => /** @type {any} */ (window).__switchBar(id), C.id);
  await lyricsBlock.getByTestId('suno-lyrics-other').waitFor({ timeout: 8000 });
  const f3 = await lyricsDownload();
  check(
    f3.name === `${A.title} lyrics.txt` && f3.body === expectedA && !f3.body.includes('Page not found') && f3.done.includes('替你点了') && (await moreClicks()) === 2 && (await songPage.locator('aside h3').textContent()) === C.title,
    '播放条上换成了另一首、详情栏跟着显示那首（用户截图里的情况）：标出"不是播放条上那首"；不取详情栏里那首别的歌，替你展开主区、取的是这一页的歌（和详情栏读到的一模一样）',
  );

  const f4 = await lyricsDownload();
  check(f4.body === expectedA && !f4.done.includes('替你点了') && !f4.done.includes('详情栏') && (await moreClicks()) === 2, '页面上的歌词已经展开着：直接取主区，不再点');

  await songPage.evaluate(() => /** @type {any} */ (window).__flicker(1500));
  const r3 = await lyricsClick();
  check(!r3.ok && r3.text.includes('页面还在变') && lyricFiles.length === 4, '歌词栏正在变（读两遍不一样）：不存，说等它停下来再点');
  await panel.waitForTimeout(1600);
  const f5 = await lyricsDownload();
  check(f5.body === expectedA, '停下来以后再点：照常存下');

  await songPage.evaluate(() => {
    /** @type {any} */ (window).__setExpanded(false);
    /** @type {any} */ (window).__stuckMore(true);
  });
  const r5 = await lyricsClick();
  check(
    !r5.ok && r5.text.includes('替你点了') && r5.text.includes('秒内没展开') && r5.text.includes('只露出前 6 行') && r5.text.includes('不存半截') && (await moreClicks()) === 3 && lyricFiles.length === 5,
    `替你点了"… More"却没展开（Suno 出毛病）：等一会儿就照实说，不存半截（${r5.text.slice(0, 50)}…）`,
  );
  await songPage.evaluate(() => {
    /** @type {any} */ (window).__stuckMore(false);
    /** @type {any} */ (window).__oddMore(true);
  });
  const r6 = await lyricsClick();
  check(
    !r6.ok && r6.text.includes('没认出') && r6.text.includes('没有替你点') && r6.text.includes('只露出前 6 行') && (await moreClicks()) === 3 && lyricFiles.length === 5,
    '歌词末尾那个按钮上的字认不出（Suno 改版）：不乱点，照实说要在页面上手动展开',
  );
  await songPage.evaluate(() => /** @type {any} */ (window).__oddMore(false));

  const [instPage] = await Promise.all([
    context.waitForEvent('page'),
    panel.evaluate((url) => /** @type {any} */ (globalThis).chrome.tabs.create({ url, active: true }), `${MOCK}/suno/song/${SUNO_INSTRUMENTAL.id}`),
  ]);
  await instPage.waitForLoadState();
  await panel.locator(`[data-testid="suno-lyrics"][data-id="${SUNO_INSTRUMENTAL.id}"]`).waitFor({ timeout: 8000 });
  const r4 = await lyricsClick();
  check(!r4.ok && r4.text.includes('没有歌词') && lyricFiles.length === 5, '纯音乐（歌曲页上没有歌词那一栏）：说清楚没有歌词，不下载空文件');
  await panel.screenshot({ path: join(shots, '71-suno-lyrics.png'), fullPage: true });
  check(
    (await songPage.evaluate(() => /** @type {any} */ (window).__nativeClicks - /** @type {any} */ (window).__moreClicks)) === clicksBeforeLyrics &&
      (await instPage.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0 &&
      lyricFiles.every((d) => d.suggestedFilename().endsWith(' lyrics.txt')),
    '下载歌词全程只点过歌词末尾的"… More"（3 次，都是折叠着、详情栏里又没有这一首的时候），"Less"、"Styles"的"More"、播放条、详情栏一概没点；只存了歌词 txt',
  );
  panel.off('download', onDownload);
  await instPage.close();
  await songPage.evaluate(() => /** @type {any} */ (window).__details(false));

  console.log('\n[Suno：下载 Style——旁边另一个按钮，把 Styles 栏的全文原样存成"歌名 Style.txt"；只点 Styles 自己的"… More"，读不全、不像的照实说、不存]');
  await songPage.bringToFront();
  const blockOf = (/** @type {string} */ id) => panel.locator(`[data-testid="suno-lyrics"][data-id="${id}"]`);
  await blockOf(A.id).waitFor({ timeout: 8000 });
  const inPage = (/** @type {string} */ js) => songPage.evaluate(js);
  const styleClicks = () => /** @type {Promise<number>} */ (inPage('window.__styleMoreClicks'));
  const styleState = () => songPage.locator('.styles button[aria-expanded]').getAttribute('aria-expanded');
  check((await styleClicks()) === 0 && (await styleState()) === 'false', '上面下载了那么多次歌词：Styles 自己的"… More"一次都没点过，Styles 还收着');
  const [lyricsBtn, styleBtn] = [await panel.getByTestId('suno-lyrics-download').boundingBox(), await panel.getByTestId('suno-style-download').boundingBox()];
  check(
    ((await panel.getByTestId('suno-style-download').textContent()) ?? '') === '⬇ 下载 Style（.txt）' && !!lyricsBtn && !!styleBtn && Math.abs(lyricsBtn.y - styleBtn.y) < 2 && styleBtn.x >= lyricsBtn.x + lyricsBtn.width,
    '「⬇ 下载 Style（.txt）」在同一块里、歌词按钮的右边',
  );
  /** @type {import('playwright').Download[]} */
  const styleFiles = [];
  const onStyleFile = (/** @type {import('playwright').Download} */ d) => styleFiles.push(d);
  panel.on('download', onStyleFile);
  /** 点「下载 Style」，等它说完：成功或原因 */
  const styleClick = async () => {
    await panel.getByTestId('suno-style-download').click();
    await panel.waitForFunction(() => document.querySelector('[data-testid="suno-style-done"], [data-testid="suno-style-error"]'), null, { timeout: 6000 });
    const err = panel.getByTestId('suno-style-error');
    return (await err.count()) ? { ok: false, text: (await err.textContent()) ?? '' } : { ok: true, text: (await panel.getByTestId('suno-style-done').textContent()) ?? '' };
  };
  const styleDownload = async () => {
    const [d] = await Promise.all([panel.waitForEvent('download'), styleClick()]);
    return { name: d.suggestedFilename(), body: readFileSync(/** @type {string} */ (await d.path()), 'utf8'), done: (await panel.getByTestId('suno-style-done').textContent()) ?? '' };
  };
  /** 不该下载的情形：说了什么、多点了几下 Styles 的"… More"、多存了几个文件 */
  const styleRefused = async () => {
    const [clicks, files] = [await styleClicks(), styleFiles.length];
    const r = await styleClick();
    await panel.waitForTimeout(150);
    return { ...r, clicks: (await styleClicks()) - clicks, files: styleFiles.length - files };
  };

  // 歌词也收着：两个"… More"都在页面上，只能点 Styles 的那个
  await inPage('window.__setExpanded(false)');
  const lyricsMore0 = await moreClicks();
  const st1 = await styleDownload();
  check(
    st1.name === `${A.title} Style.txt` && st1.body === `${A.style}\n` && st1.done.includes('替你点了') && (await styleClicks()) === 1 && (await styleState()) === 'true',
    `Styles 收着（页面上只有概括"${A.tags}"）：替你点一下它自己的"… More"，存成"${st1.name}"，和原文一字不差（词序、逗号、分号、大小写、带连字符的"排除"项），没有标题和按钮的字，末尾一个换行；不点"Less"收回去`,
  );
  check((await moreClicks()) === lyricsMore0 && (await lyricsState()) === 'false', '歌词的"… More"没点，歌词还收着');
  const st2 = await styleDownload();
  check(st2.body === st1.body && !st2.done.includes('替你点了') && (await styleClicks()) === 1, 'Styles 已经展开：直接读，一下都不点');
  await inPage('window.__setStyleOpen(false); window.__details(true);');
  const st3 = await styleDownload();
  check(st3.name === `${A.title} Style.txt` && st3.body === st1.body && (await styleClicks()) === 2, '右边详情栏开着另一首歌：不取它的，仍展开主区这一首的 Styles');
  await inPage('window.__details(false)');
  await panel.screenshot({ path: join(shots, '71-suno-style.png'), fullPage: true });

  await inPage('window.__flickerStyle(1500)');
  const sr1 = await styleRefused();
  check(!sr1.ok && sr1.text.includes('页面还在变') && sr1.files === 0 && sr1.clicks === 0, `Styles 正在变（两遍不一样）：不存（${sr1.text}）`);
  await panel.waitForTimeout(1600);
  await inPage('window.__setStyleOpen(false); window.__stuckStyle(true);');
  const sr2 = await styleRefused();
  check(!sr2.ok && sr2.text.includes('替你点了 Styles') && sr2.text.includes('秒内没展开') && sr2.text.includes('不存半截') && sr2.files === 0 && sr2.clicks === 1, `点了没展开：只点一下，不存（${sr2.text}）`);
  await inPage("window.__stuckStyle(false); window.__styleMode('odd');");
  const sr3 = await styleRefused();
  check(!sr3.ok && sr3.text.includes('没认出') && sr3.text.includes('没有替你点') && sr3.files === 0 && sr3.clicks === 0, `按钮上的字认不出：不点，不存（${sr3.text}）`);
  await inPage("window.__styleMode('plain')");
  const sr4 = await styleRefused();
  check(!sr4.ok && sr4.text.includes('没认出') && sr4.text.includes('不存半截') && sr4.files === 0 && sr4.clicks === 0, `"… More"不再是按钮、混进了正文：看得出是截断的，不存（${sr4.text.slice(0, 40)}…）`);
  await inPage("window.__styleMode('missing')");
  const sr5 = await styleRefused();
  check(!sr5.ok && sr5.text.includes('没有 Styles 那一栏') && sr5.files === 0, `页面上没有 Styles 栏：不存，也没去碰歌词（${sr5.text}）`);
  await inPage("window.__styleMode('empty')");
  const sr6 = await styleRefused();
  check(!sr6.ok && sr6.text.includes('认不出里面的正文') && sr6.files === 0, `有标题、认不出正文：不存（${sr6.text}）`);
  await inPage("window.__styleMode('lyrics')");
  const sr7 = await styleRefused();
  check(!sr7.ok && sr7.text.includes('不像一段 Style') && sr7.files === 0, `读到的不像一段 Style：不存（${sr7.text}）`);
  await inPage("window.__styleMode('')");

  // 站内换到没有概括的那首：一打开就是全文，没有"… More"
  await songPage.evaluate((id) => /** @type {any} */ (window).__spaTo(id), B.id);
  await blockOf(B.id).waitFor({ timeout: 8000 });
  check((await panel.getByTestId('suno-style-error').count()) === 0, '换到另一首：上一首的提示不留着');
  const clicksB = await styleClicks();
  const st4 = await styleDownload();
  check(st4.name === `${B.title} Style.txt` && st4.body === `${B.style}\n` && !st4.done.includes('替你点了') && (await styleClicks()) === clicksB, 'Styles 本来就是全文（没有"… More"）：直接存，一下都不点');

  // 读到一半页面换成另一首
  await songPage.evaluate((id) => /** @type {any} */ (window).__spaTo(id), A.id);
  await blockOf(A.id).waitFor({ timeout: 8000 });
  await songPage.evaluate((id) => /** @type {any} */ (window).__moveOnStyle(id), C.id);
  const filesBeforeMove = styleFiles.length;
  await panel.getByTestId('suno-style-download').click();
  await blockOf(C.id).getByTestId('suno-style-error').filter({ hasText: '页面还在变' }).waitFor({ timeout: 8000 });
  check(styleFiles.length === filesBeforeMove, '读到一半站内换了歌：不存；侧边栏换到新的那首后，"页面还在变"的说明还在');
  const st5 = await styleDownload();
  check(st5.name === `${C.title} Style.txt` && st5.body === `${C.style}\n`, '停下来再点：存的是现在这一首的 Style');
  check(
    (await moreClicks()) === lyricsMore0 &&
      (await inPage('window.__nativeClicks - window.__moreClicks - window.__styleMoreClicks')) === 0 &&
      styleFiles.length === 5 &&
      styleFiles.every((d) => d.suggestedFilename().endsWith(' Style.txt')),
    '下载 Style 全程没点过歌词的"… More"，除 Styles 自己的"… More"外什么都没点；失败的那几次一个文件都没存',
  );
  panel.off('download', onStyleFile);

  console.log('\n[Suno：音频还没载入时就收藏（没有时长）→ 放起来、读到时长后自动补上，标签和收藏时间不动]');
  await page.bringToFront();
  await page.evaluate((id) => {
    /** @type {HTMLAudioElement | null} */ (document.getElementById('active-audio-play'))?.pause();
    /** @type {any} */ (window).__switchBar(id);
  }, C.id);
  await currentIs(C.id);
  await current().getByRole('textbox', { name: '加标签' }).fill('doo-wop');
  await current().getByRole('textbox', { name: '加标签' }).press('Enter');
  await item(C.id).waitFor({ timeout: 5000 });
  const c0 = (await stored()).songs[C.id];
  await page.evaluate(() => /** @type {any} */ (window).__loadAudio());
  let c1 = c0;
  for (let i = 0; i < 40 && c1?.duration === undefined; i++) {
    await panel.waitForTimeout(200);
    c1 = (await stored()).songs[C.id];
  }
  check(
    c0?.duration === undefined && c1?.duration === C.seconds && c1.savedAt === c0?.savedAt && JSON.stringify(c1.tags) === '["doo-wop"]' && ((await item(C.id).textContent()) ?? '').includes('0:16'),
    `收藏时还没有时长；放起来后自动补上（${c1?.duration} 秒），标签、收藏时间不变`,
  );

  console.log('\n[Suno：红线——不点 Suno 的任何东西、不往页面加东西、不向 Suno 发请求、不下载]');
  check(
    (await page.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0 &&
      (await songPage.evaluate(() => /** @type {any} */ (window).__nativeClicks - /** @type {any} */ (window).__moreClicks - /** @type {any} */ (window).__styleMoreClicks)) === 0,
    '没有点 Suno 页面上的任何东西（不点赞、不收藏、不下载）；只有下载歌词时点过歌词末尾的"… More"、下载 Style 时点过 Styles 末尾的"… More"',
  );
  check(
    (await page.evaluate(() => document.querySelectorAll('*').length)) === elementsBefore &&
      (await page.locator('[data-tubemuse]').count()) === 0 &&
      (await songPage.locator('[data-tubemuse]').count()) === 0,
    'Suno 页面上一个元素都没加（收藏、标签都在侧边栏里做）',
  );
  const sunoReqs = requests.slice(reqStart).filter((r) => r.path.startsWith('/suno'));
  const pageOwn = (/** @type {{ path: string }} */ r) => r.path === '/suno/create' || r.path === `/suno/song/${A.id}` || r.path === `/suno/song/${SUNO_INSTRUMENTAL.id}` || /^\/suno\/media\/\d+\.wav$/.test(r.path) || /^\/sunoimg\/[0-9a-f-]{36}\.jpeg$/.test(r.path);
  check(sunoReqs.length > 0 && sunoReqs.every(pageOwn), `仿 Suno 收到的请求只有页面自己的（打开页面、页面自己载入音频和封面），没有 TubeMuse 发去的接口或下载请求：${[...new Set(sunoReqs.filter((r) => !pageOwn(r)).map((r) => r.path))].join(', ') || '无'}`);
  const covers = panelRequests.filter((r) => /\/sunoimg\//.test(r.url));
  check(
    covers.length > 0 && panelRequests.every((r) => /^http:\/\/127\.0\.0\.1:\d+\/sunoimg\/[0-9a-f-]{36}\.jpeg\?width=100$/.test(r.url) && r.method === 'GET' && !r.referer),
    `侧边栏只加载了封面图（不带 Referer），没向 Suno 发别的请求（${panelRequests.length} 个）`,
  );
  const downloads = await panel.evaluate(() => /** @type {any} */ (globalThis).chrome.downloads === undefined);
  check(downloads, '扩展没有下载权限（不能替你下载 Suno 的音频）');

  panel.off('request', onPanelRequest);
  await songPage.close();
  await page.close();
}
