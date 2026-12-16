// @ts-check
// 小宇宙（DECISIONS §72）：在仿小宇宙单集页上——默认不出字幕、开始后读音频段 → 切句 → 转写 → 校对 / 翻译 → 叠在播放器上方（时间对得上）；
// 显示方式、点一句跳过去、整集生成与下载、片段快照（进度条标记、卡片、导出图片 / 音频、复制链接、试听）、收藏、收听记录；
// 可变码率 mp3 跳转后，字幕按实际在放的声音对齐；以及这一页的红线（只读小宇宙 CDN、不带 Cookie、不点页面按钮、不改页面元素）。
// 关注的节目（DECISIONS §94）：当前标签页不是小宇宙也列出名单里每个节目最新 5 集（标题 + 发布日期），内容读自（仿）小宇宙的公开节目页；
// 缓存、手动刷新、增删、读不到时照实说明、自动更新可关；请求只带节目 ID；今天发布的单集显示为宝蓝色（DECISIONS §109）。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, MOCK, shots } from '../harness.mjs';
import { XYZ_EP, XYZ_POD_LD_ONLY, XYZ_POD_MISSING, XYZ_VBR, xyzPodcast } from '../xyz-pages.mjs';

const OPENAI_KEY = 'e2e-openai-test-key-not-real';

/** 这一段音（第 k 段：0.5 + 3k 秒起，1.8 秒长；600 秒的那集每 60 段频率循环一次） */
const toneStart = (/** @type {number} */ k) => 0.5 + 3 * k;

/** @param {import('../harness.mjs').Harness} t */
export async function xyz(t) {
  const { context, requests, consoleErrors, xyzImages } = t;
  const panel = await t.openPanel();
  await fetch(`${MOCK}/e2e/transcribe-mode?mode=ok`);
  await panel.evaluate(async (key) => {
    const c = /** @type {any} */ (globalThis).chrome;
    const { secrets } = await c.storage.local.get('secrets');
    await c.storage.local.set({ secrets: { ...(secrets ?? {}), openaiApiKey: secrets?.openaiApiKey ?? key } });
    await c.storage.local.remove('subtitleLedger');
    // 边听边转写只提前 30 秒：92 秒的这一集不会一开始就全部生成完，"生成整集字幕"才有事可做
    const { settings } = await c.storage.local.get('settings');
    await c.storage.local.set({ settings: { ...settings, xyz: { ...(settings?.xyz ?? {}), lookaheadSec: 30 } } });
  }, OPENAI_KEY);

  const extMedia = () => requests.filter((r) => r.path.startsWith('/xyzmedia/') && !r.headers.referer);
  const transcribes = () => requests.filter((r) => r.path === '/openai/v1/audio/transcriptions' && r.body.includes('测试节目串门儿'));
  const polishes = () => requests.filter((r) => r.path.startsWith('/anthropic') && r.body.includes('播客字幕的校对兼翻译'));

  console.log('\n[小宇宙：不在小宇宙时说明怎么开始]');
  await panel.bringToFront();
  await panel.getByRole('tab', { name: '小宇宙' }).click();
  await panel.getByTestId('xyz-not-episode').waitFor({ timeout: 5000 });
  check(((await panel.getByTestId('xyz-not-episode').textContent()) ?? '').includes('小宇宙'), '当前标签页不是小宇宙：说明怎么开始');

  // ── 关注的节目（DECISIONS §94）──
  console.log('\n[小宇宙：关注的节目——当前标签页不是小宇宙，也列出每个节目最新 5 集的标题和发布日期]');
  const FOLLOWED = [
    ['跨', '670f3da40d2f24f28978736f'],
    ['津', '5e285480418a84a046275bf2'],
    ['炖', '5e4243cd418a84a0469573fb'],
    ['枫', '5e2864f5418a84a04628e249'],
    ['声动', '60de7c003dd577b40d5a40f3'],
    ['文化', '5e4515bd418a84a046e2b11a'],
    ['银河', '665d2080109557d1486237b9'],
    ['别的', '5e2864f2418a84a04628d5e7'],
    ['黑水', '5e280faf418a84a0461fba0d'],
    ['LinkStart', '63ff0da51b1faf8a0b70b337'],
    ['Talk三联', '61e7b5314675a08411f51319'],
  ];
  const podReqs = () => requests.filter((r) => /^\/xyz\/podcast\/[0-9a-f]{24}$/.test(r.path));
  const episodeCount = () => panel.getByTestId('xyz-follow-episode').count();
  /** 读名单上每个节目现在显示的内容 */
  const readFollows = () =>
    panel.evaluate(() =>
      [...document.querySelectorAll('[data-testid=xyz-follow]')].map((li) => ({
        pid: li.getAttribute('data-pid'),
        name: li.querySelector('[data-testid=xyz-follow-name]')?.textContent ?? '',
        nameHref: li.querySelector('[data-testid=xyz-follow-name]')?.getAttribute('href') ?? '',
        title: li.querySelector('.xyz-follow-title')?.textContent ?? '',
        error: li.querySelector('[data-testid=xyz-follow-error]')?.textContent ?? '',
        episodes: [...li.querySelectorAll('[data-testid=xyz-follow-episode]')].map((ep) => {
          const time = /** @type {HTMLTimeElement} */ (ep.querySelector('time'));
          const d = new Date(time.dateTime);
          const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
          return { date: time.textContent ?? '', localDate: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, iso: time.dateTime, hint: time.title, title: ep.querySelector('a')?.textContent ?? '', href: ep.querySelector('a')?.getAttribute('href') ?? '' };
        }),
      })),
    );
  const followsStored = () => panel.evaluate(async () => (await /** @type {any} */ (globalThis).chrome.storage.local.get('xyzFollows')).xyzFollows);
  await panel.getByTestId('xyz-follows').waitFor({ timeout: 5000 });
  await panel.waitForFunction(() => document.querySelectorAll('[data-testid=xyz-follow-episode]').length === 55, null, { timeout: 20000 });
  check(await panel.getByTestId('xyz-not-episode').isVisible(), '列表不依赖当前标签页：这时当前标签页并不是小宇宙');
  let follows = await readFollows();
  check(JSON.stringify(follows.map((f) => [f.name, f.pid])) === JSON.stringify(FOLLOWED), `你给的 11 个节目按你给的顺序、用你起的名字列出：${follows.map((f) => f.name).join(' ')}`);
  check(follows.every((f) => f.episodes.length === 5), '每个节目列出最新的 5 集');
  const jin = follows[1];
  const jinPage = xyzPodcast(FOLLOWED[1][1]);
  check(
    JSON.stringify(jin?.episodes.map((e) => [e.title, e.iso])) === JSON.stringify(jinPage.episodes.slice(0, 5).map((e) => [e.title, e.pubDate])),
    `是节目页上最新的那 5 集，新的在前：${jin?.episodes.map((e) => e.title).join(' / ')}`,
  );
  check(!!jin && jin.episodes.every((e) => /^\d{4}-\d{2}-\d{2}$/.test(e.date) && e.date === e.localDate && e.hint.startsWith('发布于 ')), `每一集前面是发布日期（按本地时区）：${jin?.episodes.map((e) => e.date).join(' ')}`);
  check(
    jin?.nameHref === `https://www.xiaoyuzhoufm.com/podcast/${FOLLOWED[1][1]}` && jin.episodes[0]?.href === `https://www.xiaoyuzhoufm.com/episode/${jinPage.episodes[0]?.eid}` && jin.title === jinPage.title,
    `名称链到节目页、单集链到单集页，旁边写着节目本名（${jin?.title}）`,
  );
  check((await panel.getByTestId('xyz-follows').locator('b, img, script').count()) === 0 && (jin?.episodes[0]?.title ?? '').includes('<b>不是标签</b>'), '节目页里的标题只当文字显示，不渲染其中的 HTML');
  const firstRound = podReqs();
  check(JSON.stringify(firstRound.map((r) => r.path)) === JSON.stringify(FOLLOWED.map(([, pid]) => `/xyz/podcast/${pid}`)), `每个节目读一次公开节目页，按名单顺序一个一个读（${firstRound.length} 次）`);
  check(
    firstRound.every((r) => r.method === 'GET' && !r.headers.cookie && !r.headers.referer && !r.headers.authorization && Object.keys(r.query).length === 0 && !r.body),
    '请求里只有节目 ID：不带 Cookie、Referer、任何参数或凭据',
  );
  check(firstRound.every((r) => !r.headers.origin || String(r.headers.origin).startsWith('chrome-extension://')), '请求由扩展页面（侧边栏）发出，不是注入小宇宙页面的脚本');
  check(((await panel.getByTestId('xyz-follows-source').textContent()) ?? '').includes('不带 Cookie') && ((await panel.getByTestId('xyz-follows-updated').textContent()) ?? '').includes('更新于'), '界面写明内容从哪来、什么时候更新的');
  await panel.screenshot({ path: join(shots, '60-xyz-follows.png'), fullPage: true });

  console.log('\n[小宇宙：关注的节目——缓存、手动刷新、增删、读不到时照实说明、自动更新可关]');
  await panel.getByRole('tab', { name: '找片' }).click();
  await panel.getByRole('tab', { name: '小宇宙' }).click();
  await panel.waitForFunction(() => document.querySelectorAll('[data-testid=xyz-follow-episode]').length === 55, null, { timeout: 5000 });
  await panel.waitForTimeout(1200);
  check(podReqs().length === 11, '30 分钟内再打开这一页：直接显示记着的，一个请求都不发');
  await panel.getByTestId('xyz-follows-refresh').click();
  await panel.getByTestId('xyz-follows-note').filter({ hasText: '已更新 11 个节目' }).waitFor({ timeout: 20000 });
  check(podReqs().length === 22, '点"刷新"：11 个节目全部重读');

  await panel.getByTestId('xyz-follows-manage').click();
  await panel.getByTestId('xyz-follow-link').fill(`${MOCK}/xyz/podcast/${XYZ_POD_LD_ONLY}?s=eyJ1IjoiZTJlLXVzZXItaWQifQ%3D%3D`);
  await panel.getByTestId('xyz-follow-newname').fill('摘要');
  await panel.getByTestId('xyz-follow-add').click();
  await panel.waitForFunction(() => document.querySelectorAll('[data-testid=xyz-follow-episode]').length === 60, null, { timeout: 10000 });
  follows = await readFollows();
  const ld = follows[11];
  check(ld?.name === '摘要' && ld.pid === XYZ_POD_LD_ONLY && ld.episodes.length === 5, '粘贴节目页链接、起个名字就加进名单，只读新加的这一个');
  check(!!ld && ld.episodes.every((e) => e.href === `https://www.xiaoyuzhoufm.com/podcast/${XYZ_POD_LD_ONLY}`) && ld.episodes[0]?.title === xyzPodcast(XYZ_POD_LD_ONLY).episodes[0]?.title, '节目页没有页面数据（改版）时退到结构化摘要：标题和日期照样有，单集没有 ID 就链到节目页');
  const added = podReqs().slice(22);
  check(added.length === 1 && added[0].path === `/xyz/podcast/${XYZ_POD_LD_ONLY}` && Object.keys(added[0].query).length === 0 && !JSON.stringify(await followsStored()).includes('eyJ'), '链接里的分享参数（?s=…，里面是分享者的用户 ID）不发出去、不保存');
  await panel.getByTestId('xyz-follow-link').fill(XYZ_POD_MISSING);
  await panel.getByTestId('xyz-follow-add').click();
  await panel.getByTestId('xyz-follow-error').waitFor({ timeout: 10000 });
  follows = await readFollows();
  check(follows.length === 13 && (follows[12]?.error ?? '').includes('小宇宙上没有这个节目（HTTP 404）') && follows[12]?.name === '未命名的节目' && follows[12].episodes.length === 0, `读不到的节目照实写原因：${follows[12]?.error}`);
  await panel.getByTestId('xyz-follow-link').fill(`${MOCK}/xyz/episode/${XYZ_EP.eid}`);
  await panel.getByTestId('xyz-follow-add').click();
  await panel.getByTestId('xyz-follows-note').filter({ hasText: '这是单集的链接' }).waitFor({ timeout: 5000 });
  check((await readFollows()).length === 13, '粘贴的是单集链接：说明要节目页的链接，不加进名单');
  await panel.getByTestId('xyz-follow').nth(12).getByTestId('xyz-follow-remove').click();
  await panel.getByTestId('xyz-follow').nth(11).getByTestId('xyz-follow-remove').click();
  await panel.waitForFunction(() => document.querySelectorAll('[data-testid=xyz-follow]').length === 11, null, { timeout: 5000 });
  const afterRemove = await followsStored();
  check(afterRemove.podcasts.length === 11 && !afterRemove.feeds[XYZ_POD_LD_ONLY] && !afterRemove.failures[XYZ_POD_MISSING], '移除：从名单里拿掉，读到的内容和失败记录一起删');
  await panel.getByTestId('xyz-follows-manage').click();

  // 关掉自动更新 → 记着的过期了，再打开这一页也不读；重新勾上 → 读过期的
  await panel.getByTestId('xyz-follows-auto').uncheck();
  await panel.waitForFunction(async () => (await /** @type {any} */ (globalThis).chrome.storage.local.get('settings')).settings?.xyz?.followAutoRefresh === false, null, { timeout: 5000 });
  await panel.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const { xyzFollows } = await c.storage.local.get('xyzFollows');
    for (const f of Object.values(xyzFollows.feeds)) /** @type {any} */ (f).fetchedAt = Date.now() - 2 * 3_600_000;
    await c.storage.local.set({ xyzFollows });
  });
  const beforeOff = podReqs().length;
  await panel.getByRole('tab', { name: '找片' }).click();
  await panel.getByRole('tab', { name: '小宇宙' }).click();
  await panel.getByTestId('xyz-follows-updated').filter({ hasText: '2 小时前' }).waitFor({ timeout: 5000 });
  await panel.waitForTimeout(1200);
  check(podReqs().length === beforeOff && (await episodeCount()) === 55, '关掉"打开这一页时自动更新"：过期了也不读，之前读到的照样显示');

  // ── 今天发布的单集显示为宝蓝色（DECISIONS §109）──
  // 趁"自动更新"关着（另开的这一页不会去读节目页）：把这一个页面的时钟拨到最新一集发布那天（本机时区）零点前 12 秒再打开，
  // 那天发布的那一集整行是宝蓝色，别的日期不变；开着过了零点，"今天"换了，就都不是了。做法同 parts/today.mjs：只换这个页面里的 Date。
  console.log('\n[小宇宙：关注的节目——今天发布的单集显示为宝蓝色，其他日期不变，过了零点跟着换]');
  const newest = new Date(jinPage.episodes[0]?.pubDate ?? 0);
  const pad2 = (/** @type {number} */ n) => String(n).padStart(2, '0');
  const newestDay = `${newest.getFullYear()}-${pad2(newest.getMonth() + 1)}-${pad2(newest.getDate())}`;
  const dayEnd = new Date(newest.getFullYear(), newest.getMonth(), newest.getDate() + 1).getTime();
  /** 每一行：显示的日期、有没有标成今天、日期和标题各是什么颜色 @param {import('playwright').Page} page */
  const readRows = (page) =>
    page.evaluate(() =>
      [...document.querySelectorAll('[data-testid=xyz-follow-episode]')].map((li) => {
        const time = /** @type {HTMLElement} */ (li.querySelector('time'));
        const a = /** @type {HTMLElement} */ (li.querySelector('a'));
        return { date: time.textContent ?? '', today: li.getAttribute('data-today') === 'true', dateColor: getComputedStyle(time).color, titleColor: getComputedStyle(a).color, hint: time.title, underline: getComputedStyle(a).textDecorationLine };
      }),
    );
  const plain = await readRows(panel);
  const plainColors = { date: plain[0]?.dateColor, title: plain[0]?.titleColor };
  check(plain.length === 55 && plain.every((r) => !r.today && r.dateColor === plainColors.date && r.titleColor === plainColors.title), `没有哪一集是今天发布的（仿节目页最新一集在 ${newestDay}）：所有行都是原来的样式`);
  const dated = await context.newPage();
  dated.on('pageerror', (e) => consoleErrors.push(`xyz today pageerror: ${e.message}`));
  await dated.addInitScript((target) => {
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
  }, dayEnd - 12_000);
  await dated.goto(panel.url());
  await dated.getByRole('tab', { name: '小宇宙' }).click();
  await dated.waitForFunction(() => document.querySelectorAll('[data-testid=xyz-follow-episode]').length === 55, null, { timeout: 10000 });
  const topLine = (await dated.getByTestId('today').textContent()) ?? '';
  check(topLine.startsWith(`${newest.getFullYear()}年${newest.getMonth() + 1}月${newest.getDate()}日`), `另开一页，时钟拨到 ${newestDay} 零点前：顶部的日期是这一天（${topLine.split(' · ')[0]}）`);
  const ROYAL = 'rgb(65, 105, 225)';
  const rows = await readRows(dated);
  const todays = rows.filter((r) => r.today);
  check(todays.length === 11 && rows.every((r) => r.today === (r.date === newestDay)), `发布日期和顶部日期相同的行标成今天：11 个节目各 1 集（${todays.length} 行），别的日期一行都没标`);
  check(todays.every((r) => r.dateColor === ROYAL && r.titleColor === ROYAL && r.hint.startsWith('今天发布：')), `今天发布的行，日期和标题都是宝蓝色（${todays[0]?.dateColor}）`);
  check(
    rows.filter((r) => !r.today).every((r) => r.dateColor === plainColors.date && r.titleColor === plainColors.title && r.hint.startsWith('发布于 ')),
    `其他日期的行保持原来的样式（日期 ${plainColors.date}、标题 ${plainColors.title}）`,
  );
  await dated.locator('[data-testid=xyz-follow-episode][data-today=true] a').first().hover();
  const hovered = (await readRows(dated)).find((r) => r.today);
  check(hovered?.titleColor === ROYAL && hovered.underline === 'underline', '鼠标停在今天发布的标题上：仍是宝蓝色，只加下划线');
  await dated.mouse.move(0, 0);
  await dated.getByTestId('xyz-follows').screenshot({ path: join(shots, '60-xyz-follows-today.png') });
  await dated.emulateMedia({ colorScheme: 'dark' });
  const dark = (await readRows(dated)).filter((r) => r.today);
  check(dark.length === 11 && dark.every((r) => r.dateColor === 'rgb(138, 164, 255)' && r.titleColor === 'rgb(138, 164, 255)'), `深色模式下换成浅一些的宝蓝，暗底上看得清（${dark[0]?.dateColor}）`);
  await dated.getByTestId('xyz-follows').screenshot({ path: join(shots, '60-xyz-follows-today-dark.png') });
  await dated.emulateMedia({ colorScheme: 'light' });
  check(podReqs().length === beforeOff, '标颜色不读节目页：一个请求都没发');
  // 开着过零点：顶部日期换成第二天，这些行就不是"今天"了，不用重新打开
  await dated.waitForFunction(() => !document.querySelector('[data-testid=xyz-follow-episode][data-today=true]'), null, { timeout: 30_000, polling: 250 }).catch(() => undefined);
  const after = await readRows(dated);
  const topAfter = (await dated.getByTestId('today').textContent()) ?? '';
  check(
    !topAfter.startsWith(topLine.split(' · ')[0] ?? '') && after.length === 55 && after.every((r) => !r.today && r.dateColor === plainColors.date && r.titleColor === plainColors.title),
    `开着过了零点（顶部换成 ${topAfter.split(' · ')[0]}）：昨天发布的那几行自己变回原来的样式`,
  );
  await dated.close();
  await panel.bringToFront();

  await panel.getByTestId('xyz-follows-auto').check();
  await panel.getByTestId('xyz-follows-updated').filter({ hasText: '刚刚' }).waitFor({ timeout: 20000 });
  await panel.waitForFunction(() => !document.querySelector('[data-testid=xyz-follows-updated]')?.textContent?.includes('正在更新'), null, { timeout: 20000 });
  check(podReqs().length === beforeOff + 11, '重新勾上：过期的 11 个节目各读一次');
  check(podReqs().every((r) => !r.headers.cookie && !r.headers.referer && Object.keys(r.query).length === 0), '这一段里所有读节目页的请求都不带 Cookie、Referer 和参数');

  console.log('\n[小宇宙：单集页 → 侧边栏读到这一集；字幕默认关闭，不读音频、不花钱]');
  const [page] = await Promise.all([context.waitForEvent('page'), panel.evaluate((url) => /** @type {any} */ (globalThis).chrome.tabs.create({ url, active: true }), `${MOCK}/xyz/episode/${XYZ_EP.eid}`)]);
  page.on('pageerror', (e) => consoleErrors.push(`xyz pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(`xyz: ${m.text()}`));
  await page.waitForLoadState('load');
  const pageHtmlBefore = await page.evaluate(() => document.getElementById('__next')?.outerHTML.replace(/\s*style="[^"]*"/g, '').replace(/>\d\d:\d\d</g, '><') ?? '');
  await page.click('#pp');
  await page.waitForFunction(() => !(/** @type {HTMLAudioElement} */ (document.querySelector('audio')).paused), null, { timeout: 10000 });
  await panel.getByTestId('xyz-title').waitFor({ timeout: 8000 });
  check(((await panel.getByTestId('xyz-title').textContent()) ?? '') === XYZ_EP.title, `读到单集标题：${await panel.getByTestId('xyz-title').textContent()}`);
  check(((await panel.getByTestId('xyz-episode').textContent()) ?? '').includes(XYZ_EP.podcast), '读到节目名');
  check(((await panel.getByTestId('xyz-status').textContent()) ?? '').includes('未开启'), '字幕默认关闭，说明怎么开启');
  await page.waitForTimeout(1500);
  check(extMedia().length === 0 && transcribes().length === 0, '没开启：扩展一次都没读音频、没转写');
  check(!(await page.evaluate(() => !!document.querySelector('[data-tubemuse="xyz"]'))), '没开启：页面上没有字幕层');

  console.log('\n[小宇宙：开始字幕 → 读音频段 → 转写 → 校对 / 翻译 → 播放器上方的双语字幕，时间对得上]');
  await panel.getByTestId('xyz-toggle').click();
  const zh = page.locator('[data-tubemuse="xyz"] .zh');
  const en = page.locator('[data-tubemuse="xyz"] .en');
  await zh.filter({ hasText: '（校）' }).waitFor({ timeout: 20000 });
  // 屏幕上的字幕对应现在正在放的那一段音（页面时间就是真实时间：m4a）
  /** 读屏幕上的那句与当时的播放位置 */
  const sample = async () => {
    const r = await page.evaluate(() => {
      const root = document.querySelector('[data-tubemuse="xyz"]')?.shadowRoot;
      return { zh: root?.querySelector('.zh')?.textContent ?? '', en: root?.querySelector('.en')?.textContent ?? '', t: /** @type {HTMLAudioElement} */ (document.querySelector('audio')).currentTime };
    });
    const k = Number(/第(\d+)段/.exec(r.zh)?.[1] ?? NaN);
    return { ...r, k };
  };
  const aligned = [];
  /** @type {string[]} */
  const seen = [];
  for (let i = 0; i < 4; i++) {
    const s = await sample();
    // 第 k 段的字幕从 toneStart(k) − 0.23 秒（切句时留的句首）开始，到音停后 0.22 秒（句尾）再留 0.6 秒（lingerSec）；
    // 字幕层每 0.1 秒刷新，再给 0.15 秒读数的余量
    if (!Number.isNaN(s.k)) {
      aligned.push(s.t >= toneStart(s.k) - 0.23 - 0.15 && s.t <= toneStart(s.k) + 1.8 + 0.22 + 0.6 + 0.15);
      seen.push(`${s.t.toFixed(1)}s→第${s.k}段`);
    }
    await page.waitForTimeout(900);
  }
  check(aligned.length >= 2 && aligned.every(Boolean), `字幕与正在放的声音对得上（${seen.join('，')}）`);
  const s0 = await sample();
  check(s0.en === '' || /^This is segment \d+$/.test(s0.en), `第二行是英文：${s0.en}`);
  const media = extMedia();
  check(media.length >= 2 && media.every((r) => /^bytes=\d+-\d+$/.test(String(r.headers.range)) && !r.headers.cookie && !r.headers.referer), `扩展分段读这一集的音频（${media.length} 次），不带 Cookie、不带 Referer`);
  const tr = transcribes();
  check(tr.length >= 3 && tr.length < 25 && tr.every((r) => r.body.includes('测试节目串门儿：') && r.headers.authorization === `Bearer ${OPENAI_KEY}`), `转写一句一句发往 OpenAI（${tr.length} 句，只到播放位置之后 30 秒），提示词带节目名与标题`);
  const pl = polishes();
  check(pl.length >= 1 && pl.every((r) => r.body.includes('Lance Martin') && !r.body.includes(XYZ_EP.eid) && !r.body.includes('/xyzmedia/') && !r.body.includes('评论区')), '校对 / 翻译只发节目名、标题、简介摘录与转写文字：不发单集 ID、音频地址、评论');
  await page.screenshot({ path: join(shots, '60-xyz-captions.png') });

  console.log('\n[小宇宙：页面上显示什么（中文 / 英文 / 不显示）]');
  await panel.getByTestId('xyz-display-zh').click();
  await page.waitForTimeout(800);
  // 测试音频每 3 秒一段音，两段之间有一小会儿没有字幕：只看一眼可能正好落在空档里（2026-11-18 CI 上碰到过）。
  // 等到屏幕上有一句中文、而第二行空着；设置没生效（第二行一直有字）时等不到，照样判失败
  let onlyZh = false;
  for (let i = 0; i < 50 && !onlyZh; i++) {
    onlyZh = ((await zh.textContent()) ?? '').length > 0 && (await en.textContent()) === '';
    if (!onlyZh) await page.waitForTimeout(100);
  }
  check(onlyZh, '只看中文：第二行不显示');
  await panel.getByTestId('xyz-display-off').click();
  await page.waitForTimeout(800);
  check(await page.evaluate(() => !!document.querySelector('[data-tubemuse="xyz"]')?.shadowRoot?.querySelector('.cap')?.hasAttribute('hidden')), '不在页面上显示：字幕层收起');
  await panel.getByTestId('xyz-display-bilingual').click();

  console.log('\n[小宇宙：点一句字幕跳过去；整集生成；下载]');
  // 先暂停：播放位置不再往前走，跳转后的位置可以精确核对（慢的机器上，从点下去到核对之间也不会走过头）
  await page.evaluate(() => /** @type {HTMLAudioElement} */ (document.querySelector('audio')).pause());
  const line5 = panel.getByTestId('xyz-cue-list').locator('li', { hasText: '这是第5段' }).first();
  await line5.waitFor({ timeout: 10000 });
  await line5.click();
  // 第 5 段音从 15.5 秒起，字幕句首留 0.23 秒
  const jumped = await page
    .waitForFunction(() => Math.abs(/** @type {HTMLAudioElement} */ (document.querySelector('audio')).currentTime - (15.5 - 0.23)) < 0.3, null, { timeout: 5000 })
    .then(() => true, () => false);
  const jumpedTo = await page.evaluate(() => /** @type {HTMLAudioElement} */ (document.querySelector('audio')).currentTime);
  check(jumped, `点"第 5 段"那一句：页面上的播放位置跳到这一句的开头（${jumpedTo.toFixed(2)} 秒）`);
  await panel.getByTestId('xyz-whole').click();
  const estimate = (await panel.getByTestId('xyz-whole-estimate').textContent()) ?? '';
  check(/预计约 \$\d/.test(estimate), `生成整集前先给预计花费：${estimate}`);
  await panel.getByTestId('xyz-whole-go').click();
  await panel.getByTestId('xyz-whole').filter({ hasText: '整集字幕已生成' }).waitFor({ timeout: 30000 });
  const stored = /** @type {any} */ (await panel.evaluate((eid) => /** @type {any} */ (globalThis).chrome.storage.local.get(`xyzTranscript:${eid}`), XYZ_EP.eid))[`xyzTranscript:${XYZ_EP.eid}`];
  const ks = /** @type {any[]} */ (stored.cues).map((c) => Number(/第(\d+)段/.exec(c.raw)?.[1]));
  const offBy = /** @type {any[]} */ (stored.cues).map((c) => c.start - toneStart(Number(/第(\d+)段/.exec(c.raw)?.[1])));
  const timed = offBy.every((d) => d > -0.4 && d < 0.15);
  check(ks.length === 30 && ks.every((k, i) => k === i), `整集 30 段都生成了，按顺序（${ks.length} 句）`);
  check(timed, `每句的开始时间都对得上那段音（句首最多留白 0.4 秒；实际 ${Math.min(...offBy).toFixed(2)}～${Math.max(...offBy).toFixed(2)} 秒）`);
  check(/** @type {any[]} */ (stored.cues).every((c) => c.polished && c.zh.endsWith('（校）') && c.en.startsWith('This is segment')), '每句都校对过、有英文');
  const transcribedAll = transcribes().length;
  // 无头浏览器的下载事件里，中文文件名会变成 "download"（真实 Chrome 没这个问题）：记下扩展交给浏览器的文件名
  await panel.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__dl = [];
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download) w.__dl.push(this.download);
      return click.call(this);
    };
  });
  const lastDl = async () => /** @type {string} */ (await panel.evaluate(() => /** @type {any} */ (window).__dl.at(-1) ?? ''));
  await panel.getByTestId('xyz-format').selectOption('srt-bilingual');
  const [dl] = await Promise.all([panel.waitForEvent('download'), panel.getByTestId('xyz-download').click()]);
  const srt = readFileSync(/** @type {string} */ (await dl.path()), 'utf8');
  const srtName = await lastDl();
  check(srtName === `${XYZ_EP.title.replace(/[:：]/g, (c) => (c === ':' ? ' ' : c))}.srt` && /^1\n00:00:00,\d{3} --> 00:00:0\d,\d{3}\n这是第0段音频的内容（校）\nThis is segment 0\n/.test(srt), `下载 SRT 中英双语：${srtName}`);
  const [dl2] = await Promise.all([panel.waitForEvent('download'), (await panel.getByTestId('xyz-format').selectOption('md'), panel.getByTestId('xyz-download').click())]);
  const md = readFileSync(/** @type {string} */ (await dl2.path()), 'utf8');
  check(md.startsWith(`# ${XYZ_EP.title}`) && md.includes(`https://www.xiaoyuzhoufm.com/episode/${XYZ_EP.eid}`), 'Markdown 文稿带标题与单集链接');

  console.log('\n[小宇宙：片段快照（进度条上的标记、卡片、导出图片 / 音频、复制链接、试听）]');
  await panel.getByTestId('xyz-sub-snap').click();
  await panel.getByTestId('xyz-snap-label').waitFor({ timeout: 5000 });
  check(/^\d\d:\d\d – \d\d:\d\d \(\d+s\)$/.test((await panel.getByTestId('xyz-snap-label').textContent()) ?? ''), `默认选好当前这句：${await panel.getByTestId('xyz-snap-label').textContent()}`);
  await panel.getByTestId('xyz-snap-start').fill('00:03');
  await panel.getByTestId('xyz-snap-end').fill('00:09');
  await panel.getByTestId('xyz-card-preview').waitFor({ timeout: 8000 });
  check(((await panel.getByTestId('xyz-snap-label').textContent()) ?? '') === '00:03 – 00:09 (6s)', '片段标签：00:03 – 00:09 (6s)');
  check(((await panel.getByTestId('xyz-snap-zh').inputValue()) ?? '').includes('这是第1段音频的内容（校）这是第2段'), '卡片上的中文是这一段的字幕');
  const marks = await page.evaluate(() => {
    const root = document.querySelector('[data-tubemuse="xyz"]')?.shadowRoot;
    return { hidden: root?.querySelector('.marks')?.hasAttribute('hidden'), tags: [...(root?.querySelectorAll('.tag') ?? [])].map((x) => x.textContent) };
  });
  check(marks.hidden === false && JSON.stringify(marks.tags) === '["00:03","00:09"]', `页面进度条上标出片段起止：${marks.tags.join(' – ')}`);
  await page.screenshot({ path: join(shots, '61-xyz-marks.png') });
  // 卡片：等波形读回来再导出
  await panel.waitForTimeout(1500);
  const [img] = await Promise.all([panel.waitForEvent('download'), panel.getByTestId('xyz-export-image').click()]);
  const png = readFileSync(/** @type {string} */ (await img.path()));
  const imgName = await lastDl();
  check(imgName.endsWith('_00-03_00-09.png') && png.subarray(1, 4).toString() === 'PNG' && png.readUInt32BE(16) === 1080, `导出图片：1080 宽的 PNG（${imgName}，${Math.round(png.length / 1024)} KB）`);
  await panel.getByTestId('xyz-snap-msg').waitFor({ timeout: 8000 });
  check(((await panel.getByTestId('xyz-snap-msg').textContent()) ?? '').includes('下载文件夹'), `说明存到了哪里：${await panel.getByTestId('xyz-snap-msg').textContent()}`);
  check(requests.some((r) => r.path.startsWith('/xyzimg/')) && xyzImages.length === 0, '卡片上的封面从（仿）小宇宙图片 CDN 加载，测试中没有出网');
  await panel.screenshot({ path: join(shots, '62-xyz-snapshot.png'), fullPage: true });
  // 无头浏览器里读不了系统剪贴板：把写入接下来看写了什么
  await panel.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__copied = [];
    navigator.clipboard.writeText = async (/** @type {string} */ text) => void w.__copied.push(text);
  });
  await panel.getByTestId('xyz-copy-link').click();
  await panel.getByTestId('xyz-snap-msg').filter({ hasText: '链接已复制' }).waitFor({ timeout: 5000 });
  const clip = /** @type {string} */ (await panel.evaluate(() => /** @type {any} */ (window).__copied[0] ?? ''));
  check(clip.includes('00:03–00:09') && clip.includes(`https://www.xiaoyuzhoufm.com/episode/${XYZ_EP.eid}`) && !clip.includes('t='), `复制链接：单集链接 + 片段起止，不自创时间参数`);
  const [wav] = await Promise.all([panel.waitForEvent('download'), panel.getByTestId('xyz-export-audio').click()]);
  const wb = readFileSync(/** @type {string} */ (await wav.path()));
  const wavSec = wb.readUInt32LE(40) / (wb.readUInt32LE(28));
  check((await lastDl()).endsWith('_00-03_00-09.wav') && wb.subarray(0, 4).toString() === 'RIFF' && Math.abs(wavSec - 6) < 0.1, `导出音频片段：WAV，${wavSec.toFixed(2)} 秒`);
  const snaps = /** @type {any} */ (await panel.evaluate(() => /** @type {any} */ (globalThis).chrome.storage.local.get('xyzSnapshots'))).xyzSnapshots;
  check(snaps?.length === 1 && snaps[0].start === 3 && snaps[0].end === 9, '"我的快照"记下这一条（只有元数据）');
  await panel.getByTestId('xyz-listen').click();
  await page.waitForFunction(() => /** @type {HTMLAudioElement} */ (document.querySelector('audio')).paused, null, { timeout: 12000 });
  const stopAt = await page.evaluate(() => /** @type {HTMLAudioElement} */ (document.querySelector('audio')).currentTime);
  check(stopAt >= 8.9 && stopAt < 10, `试听：跳到起点播放，到终点自动暂停（停在 ${stopAt.toFixed(2)} 秒）`);
  await panel.getByTestId('xyz-sub-captions').click();
  await page.waitForTimeout(500);
  check(await page.evaluate(() => !!document.querySelector('[data-tubemuse="xyz"]')?.shadowRoot?.querySelector('.marks')?.hasAttribute('hidden')), '离开快照页：进度条上的标记去掉');

  console.log('\n[小宇宙：收藏单集与节目、打标签]');
  await panel.getByTestId('xyz-save-episode').click();
  await panel.getByTestId('xyz-save-podcast').click();
  await panel.getByTestId('xyz-sub-saved').click();
  await panel.getByTestId('xyz-saved-item').nth(1).waitFor({ timeout: 5000 });
  const kinds = await panel.getByTestId('xyz-saved-item').evaluateAll((els) => els.map((e) => e.getAttribute('data-kind')).sort());
  check(JSON.stringify(kinds) === '["episode","podcast"]', '收藏里有这一集和这个节目');
  await panel.getByTestId('xyz-saved-item').first().getByLabel('加标签').fill('AI');
  await panel.getByTestId('xyz-saved-item').first().getByLabel('加标签').press('Enter');
  await panel.getByTestId('xyz-tag-filter').waitFor({ timeout: 5000 });
  const savedState = /** @type {any} */ (await panel.evaluate(() => /** @type {any} */ (globalThis).chrome.storage.local.get('xyzSaved'))).xyzSaved;
  check(Object.values(savedState.podcasts).length === 1 && [...Object.values(savedState.episodes), ...Object.values(savedState.podcasts)].some((x) => /** @type {any} */ (x).tags.includes('AI')), '收藏与标签存在本机');

  console.log('\n[小宇宙：收听记录（只计真正在播放的时间）]');
  await page.evaluate(() => /** @type {HTMLAudioElement} */ (document.querySelector('audio')).play());
  await page.waitForTimeout(16_500);
  await panel.getByTestId('xyz-sub-listens').click();
  await panel.getByTestId('xyz-listen-item').first().waitFor({ timeout: 8000 });
  const listen = (await panel.getByTestId('xyz-listen-item').first().textContent()) ?? '';
  check(listen.includes(XYZ_EP.title) && /听了 \d+ 秒/.test(listen), `收听记录：${listen.slice(0, 80)}`);

  console.log('\n[小宇宙：页面红线]');
  const clicks = await page.evaluate(() => /** @type {any} */ (window).__nativeClicks);
  check(clicks === 1, `TubeMuse 没有点过小宇宙页面上的任何东西（页面上只有测试自己点的 ${clicks} 次）`);
  const pageHtmlAfter = await page.evaluate(() => document.getElementById('__next')?.outerHTML.replace(/\s*style="[^"]*"/g, '').replace(/>\d\d:\d\d</g, '><') ?? '');
  const norm = (/** @type {string} */ h) => h.replace(/aria-label="(暂停|播放)"/g, '');
  const a1 = norm(pageHtmlBefore);
  const a2 = norm(pageHtmlAfter);
  let at = 0;
  while (at < a1.length && a1[at] === a2[at]) at++;
  check(a1 === a2, `小宇宙自己的元素一个没改（字幕层是挂在页面最外层的单独元素）${a1 === a2 ? '' : `：第 ${at} 个字符起不同：${a1.slice(at - 40, at + 60)} ⇢ ${a2.slice(at - 40, at + 60)}`}`);
  check(transcribes().length === transcribedAll, '整集生成完之后再听、做快照，不再转写（不重复花钱）');
  await page.close();

  console.log('\n[小宇宙：改用浏览器识别（免费）→ 读到的声音按 1 倍速交给浏览器的语音识别，不发音频、不花转写费]');
  await panel.evaluate(async (eid) => {
    const c = /** @type {any} */ (globalThis).chrome;
    await c.storage.local.remove(`xyzTranscript:${eid}`);
    const { secrets } = await c.storage.local.get('secrets');
    // 去掉 OpenAI Key：侧边栏给出"改用浏览器识别"的一键入口
    await c.storage.local.set({ secrets: { ...secrets, openaiApiKey: undefined } });
  }, XYZ_EP.eid);
  const [bp] = await Promise.all([context.waitForEvent('page'), panel.evaluate((url) => /** @type {any} */ (globalThis).chrome.tabs.create({ url, active: true }), `${MOCK}/xyz/episode/${XYZ_EP.eid}`)]);
  bp.on('pageerror', (e) => consoleErrors.push(`xyz browser pageerror: ${e.message}`));
  await bp.waitForLoadState('load');
  await bp.click('#pp');
  await panel.getByTestId('xyz-sub-captions').click();
  await panel.getByTestId('xyz-need-openai').waitFor({ timeout: 8000 });
  await panel.getByTestId('xyz-use-browser').click();
  await panel.getByTestId('xyz-toggle').click();
  const transcribedBefore = transcribes().length;
  await bp.locator('[data-tubemuse="xyz"] .zh').filter({ hasText: '我说到哪里了' }).waitFor({ timeout: 20000 });
  check(true, `浏览器识别出的字显示在页面上：${await bp.locator('[data-tubemuse="xyz"] .zh').textContent()}`);
  await bp.waitForTimeout(3000);
  const browserCues = /** @type {any} */ (await panel.evaluate((eid) => /** @type {any} */ (globalThis).chrome.storage.local.get(`xyzTranscript:${eid}`), XYZ_EP.eid))[`xyzTranscript:${XYZ_EP.eid}`];
  check(browserCues?.asrModel === 'browser-speech' && browserCues.cues.length > 0, `识别出的行存成字幕（${browserCues?.cues.length ?? 0} 行，转写方式 browser-speech）`);
  check(transcribes().length === transcribedBefore, '浏览器识别：一个音频都没发往 OpenAI');
  await panel.getByTestId('xyz-toggle').click();
  await panel.evaluate(async (key) => {
    const c = /** @type {any} */ (globalThis).chrome;
    const { secrets, settings } = await c.storage.local.get(['secrets', 'settings']);
    await c.storage.local.set({ secrets: { ...secrets, openaiApiKey: key }, settings: { ...settings, xyz: { ...settings.xyz, asrEngine: 'openai' } } });
  }, OPENAI_KEY);
  await bp.close();

  console.log('\n[小宇宙：可变码率 mp3——先建时间索引；跳转后字幕按实际在放的声音对齐]');
  const [vbr] = await Promise.all([context.waitForEvent('page'), panel.evaluate((url) => /** @type {any} */ (globalThis).chrome.tabs.create({ url, active: true }), `${MOCK}/xyz/episode/${XYZ_VBR.eid}`)]);
  vbr.on('pageerror', (e) => consoleErrors.push(`xyz vbr pageerror: ${e.message}`));
  await vbr.waitForLoadState('load');
  await panel.getByTestId('xyz-sub-captions').click();
  await panel.getByTestId('xyz-title').filter({ hasText: XYZ_VBR.title }).waitFor({ timeout: 8000 });
  await panel.getByTestId('xyz-toggle').click();
  // 跳到 160 秒（Chrome 实测：这里报告的时间比实际放的声音晚约 3.5 秒）
  await vbr.evaluate(async () => {
    const a = /** @type {HTMLAudioElement} */ (document.querySelector('audio'));
    a.preload = 'auto';
    a.currentTime = 160;
    await new Promise((r) => a.addEventListener('seeked', r, { once: true }));
    await a.play();
  });
  await vbr.locator('[data-tubemuse="xyz"] .zh').filter({ hasText: '（校）' }).waitFor({ timeout: 30000 });
  const truth = await vbr.evaluate(async () => {
    // 测试自己（不是 TubeMuse）从同源的 mock 播放器取声音，认出现在放的是第几段音
    const a = /** @type {HTMLAudioElement & { captureStream(): MediaStream }} */ (document.querySelector('audio'));
    const ac = new AudioContext({ sampleRate: 16000 });
    const src = ac.createMediaStreamSource(a.captureStream());
    const an = ac.createAnalyser();
    an.fftSize = 8192;
    src.connect(an);
    /** @type {{ k: number; zh: string; t: number }[]} */
    const out = [];
    for (let i = 0; i < 12 && out.length < 3; i++) {
      await new Promise((r) => setTimeout(r, 450));
      const buf = new Float32Array(an.fftSize);
      an.getFloatTimeDomainData(buf);
      let best = -1;
      let bestK = -1;
      for (let k = 0; k < 60; k++) {
        const w = (2 * Math.PI * (300 + 20 * k)) / 16000;
        const c = 2 * Math.cos(w);
        let s1 = 0;
        let s2 = 0;
        for (const x of buf) {
          const s0 = x + c * s1 - s2;
          s2 = s1;
          s1 = s0;
        }
        const p = s1 * s1 + s2 * s2 - c * s1 * s2;
        if (p > best) [best, bestK] = [p, k];
      }
      let e = 0;
      for (const x of buf) e += x * x;
      const zh = document.querySelector('[data-tubemuse="xyz"]')?.shadowRoot?.querySelector('.zh')?.textContent ?? '';
      if (Math.sqrt(e / buf.length) > 0.05 && /第(\d+)段/.test(zh)) out.push({ k: bestK, zh, t: a.currentTime });
    }
    void ac.close();
    return out;
  });
  const matches = truth.filter((x) => Number(/第(\d+)段/.exec(x.zh)?.[1]) === x.k);
  check(truth.length >= 2 && matches.length === truth.length, `跳转后屏幕上的字幕就是正在放的那段音（${matches.length}/${truth.length}：${truth.map((x) => `${x.t.toFixed(1)}s 放第${x.k}段/显示${/第(\d+)段/.exec(x.zh)?.[1]}`).join('，')}）`);
  const vstate = /** @type {any} */ (await panel.evaluate(async (url) => {
    const c = /** @type {any} */ (globalThis).chrome;
    const [tab] = await c.tabs.query({ url });
    return c.tabs.sendMessage(tab.id, { type: 'tubemuse:xyz:get-state' });
  }, `${MOCK}/xyz/episode/${XYZ_VBR.eid}`));
  check(vstate && vstate.truePos - vstate.pos < -2.5 && vstate.truePos - vstate.pos > -4.5, `页面时间与真实时间之差按 Chrome 的跳转规则换算（${(vstate.truePos - vstate.pos).toFixed(2)} 秒）`);
  check(extMedia().some((r) => r.path.endsWith(XYZ_VBR.file) && !r.headers.range?.match(/-\d+$/)), '建索引时把文件从头读了一遍（只读帧头，不保存）');
  await vbr.screenshot({ path: join(shots, '63-xyz-vbr.png') });
  await panel.getByTestId('xyz-toggle').click();
  await vbr.close();
  await panel.bringToFront();
}
