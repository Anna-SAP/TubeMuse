// @ts-check
// 跨浏览器同步（DECISIONS §146）：两个真的浏览器（两个用户目录）连同一个（假的）Google 账号，存储、后台、授权、Drive 请求都是真的跑。
// 首次合并、改动自动传过去、删除不复活、「文章」的收藏在另一个浏览器里看得到（§158）、学习包在另一个浏览器里打开同一个视频就有（§165）、离线后各自的都在、换账号时停下、API 没启用时说清楚、断开后不再发请求。
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { check, MOCK, shots } from '../harness.mjs';
import { E2E_CLIENT_SECRET } from '../mock-server.mjs';
import { STUDY_VIDEO, studyPackRev, studyPackSample } from '../study-pages.mjs';
import { DRIVE_SCOPE, driveFiles, driveMode, YT_SCOPE } from '../drive-mock.mjs';

/** @param {import('../harness.mjs').Harness} t */
export async function cloudSync(t) {
  const { extId, options, requests, consoleErrors, sw } = t;
  const drive = () => requests.filter((r) => /^\/(upload\/)?drive\//.test(r.path));
  const wrote = (/** @type {number} */ from) => drive().slice(from).filter((r) => r.path.startsWith('/upload/')).length;

  console.log('\n[跨浏览器同步（DECISIONS §146）：没开启时一个 Drive 请求都没有]');
  const dir = mkdtempSync(join(tmpdir(), 'tubemuse-e2e-b-'));
  const other = await t.launchBrowser(dir);
  await other.route('**/*', t.guard);
  let [sw2] = other.serviceWorkers();
  sw2 ??= await other.waitForEvent('serviceworker', { timeout: 20_000 });
  const url = `chrome-extension://${extId}/options.html`;
  let page = other.pages().find((p) => p.url().startsWith(url)) ?? (await other.waitForEvent('page', { predicate: (p) => p.url().startsWith(url), timeout: 5000 }).catch(() => undefined));
  if (!page) {
    page = await other.newPage();
    await page.goto(url);
  }
  const b = page;
  b.on('pageerror', (e) => consoleErrors.push(`options(B) pageerror: ${e.message}`));
  await b.getByTestId('google-client-secret').fill(E2E_CLIENT_SECRET);
  await b.locator('#youtube .btn', { hasText: '保存' }).first().click();
  await b.getByTestId('google-client-secret').and(b.locator('[placeholder="已保存（出于安全不回显）"]')).waitFor({ state: 'attached' });
  check((await options.getByTestId('cloud-status').textContent()) === '没有开启' && drive().length === 0, '默认不开；没开就不碰 Google Drive');

  /** @typedef {import('playwright').Worker} Worker */
  /** @typedef {Record<string, { bvid: string; title: string; url: string; savedAt: number; tags: string[] }>} Videos */
  const videos = async (/** @type {Worker} */ w) => /** @type {Videos} */ ((await w.evaluate(() => /** @type {any} */ (globalThis).chrome.storage.local.get('bili'))).bili?.videos ?? {});
  const write = (/** @type {Worker} */ w, /** @type {Videos} */ v) => w.evaluate((x) => /** @type {any} */ (globalThis).chrome.storage.local.set({ bili: { videos: x } }), v);
  const video = (/** @type {string} */ bvid, /** @type {string[]} */ ...tags) => ({ [bvid]: { bvid, title: `同步测试 ${bvid}`, url: `https://www.bilibili.com/video/${bvid}`, savedAt: Date.now(), tags } });
  const [V1, V2, V3, V4] = ['BV1xx411c7mD', 'BV1GJ411x7h7', 'BV17x411w7KC', 'BV1Js411o76u'];
  /** 等存储变成要的样子（侧边栏、设置页都是跟着存储画的） */
  const until = async (/** @type {() => Promise<boolean>} */ ok, ms = 15_000) => {
    for (const end = Date.now() + ms; Date.now() < end; ) {
      if (await ok()) return true;
      await options.waitForTimeout(100);
    }
    return false;
  };
  const synced = (/** @type {import('playwright').Page} */ p) => until(async () => (await p.getByTestId('cloud-status').textContent()) === '已同步');
  /** 点"立即同步"，等它做完：再发一条一样的消息，后台排着队做，回话时前面那次一定完了 */
  const now = async (/** @type {import('playwright').Page} */ p) => {
    await p.bringToFront();
    await p.getByTestId('cloud-now').click();
    await p.evaluate(() => /** @type {any} */ (globalThis).chrome.runtime.sendMessage({ type: 'tubemuse:cloud', op: 'sync' }));
  };
  // 前面几部分在这个浏览器里存过的 B 站收藏先记下，最后还原
  const before = await videos(sw);
  /** 「文章」的收藏（DECISIONS §158） */
  const articles = async (/** @type {Worker} */ w) => /** @type {Record<string, any>} */ ((await w.evaluate(() => /** @type {any} */ (globalThis).chrome.storage.local.get('emailSaved'))).emailSaved?.articles ?? {});
  const writeArticles = (/** @type {Worker} */ w, /** @type {Record<string, any>} */ v) => w.evaluate((x) => /** @type {any} */ (globalThis).chrome.storage.local.set({ emailSaved: { articles: x } }), v);
  const articlesBefore = await articles(sw);

  console.log('\n[跨浏览器同步：开启 → 增量申请 Drive 应用数据 → 两边现有的合在一起]');
  await write(sw, { ...video(V1, '音乐'), ...video(V2) });
  await write(sw2, { ...video(V1, '学习'), ...video(V3) });
  const asked = requests.filter((r) => r.path === '/oauth/authorize').length;
  await options.bringToFront();
  // 侧边栏顶上的「立即同步」和最后同步时间（DECISIONS §156）：没开启时不出现；设置页标题栏里不再有
  const panel = await t.openPanel();
  await panel.getByTestId('today').waitFor({ timeout: 10_000 });
  const sideNow = panel.getByTestId('sync-now-btn');
  const sideAt = panel.getByTestId('sync-now-at');
  check((await panel.getByTestId('sync-now').count()) === 0, '没开启同步时，侧边栏顶上没有「立即同步」和时间');
  check((await options.locator('.options > .top button').count()) === 0, '设置页标题栏里没有按钮了');
  await panel.getByRole('tab', { name: '文章' }).click();
  const where = panel.getByTestId('email-where');
  check((await where.textContent()) === '收藏只存在本机', `没开启同步时，「文章」页照旧写：${await where.textContent()}`);
  // 置顶只在这个浏览器里（DECISIONS §154）：下面来回同步之后，那一边还是默认的
  await options.getByTestId('pin-email').click();
  await options.locator('[data-testid="pin-email"][aria-pressed="true"]').waitFor({ timeout: 3000 });
  await options.getByTestId('cloud-enable').click();
  check(await synced(options), `开启后显示"已同步"：${await options.getByTestId('cloud-status').textContent()}`);
  const auth = requests.filter((r) => r.path === '/oauth/authorize').slice(asked);
  check(auth.length === 1 && auth[0]?.query.scope === `${YT_SCOPE} ${DRIVE_SCOPE}` && !('include_granted_scopes' in (auth[0]?.query ?? {})), `开启时才多申请一项 drive.appdata：${auth[0]?.query.scope}`);
  check((await options.getByTestId('cloud-account').textContent()) === 'anna@example.com', '显示连着的 Google 账号');
  check(!((await options.getByTestId('cloud-last-ok').textContent()) ?? '').includes('还没有'), `显示最近成功的时间：${await options.getByTestId('cloud-last-ok').textContent()}`);
  await b.bringToFront();
  await b.getByTestId('cloud-enable').click();
  check(await synced(b), '第二个浏览器开启后也"已同步"');
  await now(options);
  const same = async () => JSON.stringify(Object.keys(await videos(sw)).sort()) === JSON.stringify(Object.keys(await videos(sw2)).sort());
  check((await until(same)) && Object.keys(await videos(sw)).length === 3, `两边各有的都留下，同一条只有一条：${Object.keys(await videos(sw)).join('、')}`);
  check([...((await videos(sw))[V1]?.tags ?? [])].sort().join() === ['学习', '音乐'].sort().join(), '同一条的标签并在一起');
  check(((await b.getByTestId('cloud-browsers').textContent()) ?? '').length > 0, `列出一起同步的浏览器：${await b.getByTestId('cloud-browsers').textContent()}`);

  console.log('\n[跨浏览器同步：改了自动传；删除传得过去、不会被另一边带回来]');
  let from = drive().length;
  // 点侧边栏顶上的「立即同步」：真的同步一次，时间不用重开就变
  await panel.bringToFront();
  await panel.setViewportSize({ width: 800, height: 700 });
  const lastOk = () => sw.evaluate(async () => /** @type {any} */ ((await /** @type {any} */ (globalThis).chrome.storage.local.get('cloudSync')).cloudSync).lastOkAt);
  /** 存储里的最后成功时间，照本机时间写成 YYYY/MM/DD HH:MM */
  const stamp = (/** @type {number} */ ms) => {
    const d = new Date(ms);
    const two = (/** @type {number} */ n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}/${two(d.getMonth() + 1)}/${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
  };
  const place = await panel.evaluate(() => {
    const r = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.querySelector(`[data-testid="${id}"]`)).getBoundingClientRect();
    const [day, at, btn] = [r('today'), r('sync-now-at'), r('sync-now-btn')];
    return { row: Math.abs(day.top + day.bottom - btn.top - btn.bottom) / 2, order: day.right < at.left && at.right < btn.left, wide: document.documentElement.scrollWidth - innerWidth };
  });
  check(place.row < 4 && place.order && place.wide <= 0, `侧边栏顶上：日期在左，时间和「立即同步」在右，同一行（${JSON.stringify(place)}）`);
  // 把记着的时间拨回去一天，看得出它真的变了
  const old = (await lastOk()) - 86_400_000;
  await sw.evaluate(async (at) => {
    const { storage } = /** @type {any} */ (globalThis).chrome;
    const { cloudSync: st } = await storage.local.get('cloudSync');
    await storage.local.set({ cloudSync: { ...st, lastOkAt: at } });
  }, old);
  check(await until(async () => (await sideAt.textContent()) === stamp(old)), `时间的写法是 YYYY/MM/DD HH:MM：${await sideAt.textContent()}`);
  await sideNow.click();
  check((await until(async () => (await lastOk()) > old)) && drive().length > from, `侧边栏顶上的「立即同步」真的同步了一次（${drive().length - from} 个请求）`);
  const fresh = stamp(await lastOk());
  check((await until(async () => (await sideAt.textContent()) === fresh, 3000)) && (await options.getByTestId('cloud-last-ok').textContent()) === fresh, `侧边栏没有重开，时间已经是 ${fresh}，和第 26 节的"最近成功"一样`);
  check(await until(async () => (await sideNow.textContent()) === '已同步') && (await until(async () => (await sideNow.textContent()) === '立即同步')), '做完写一下"已同步"，再变回来');
  await panel.screenshot({ path: join(shots, 'cloud-side.png'), clip: { x: 0, y: 0, width: 800, height: 160 } });
  await panel.setViewportSize({ width: 300, height: 700 });
  const slim = await panel.evaluate(() => ({ wide: document.documentElement.scrollWidth - innerWidth, below: /** @type {HTMLElement} */ (document.querySelector('[data-testid="sync-now"]')).getBoundingClientRect().top >= /** @type {HTMLElement} */ (document.querySelector('[data-testid="today"]')).getBoundingClientRect().bottom }));
  check(slim.wide <= 0 && slim.below, `300px 宽：按钮和时间挪到日期下面一行，没有横向滚动条（${JSON.stringify(slim)}）`);
  await panel.setViewportSize({ width: 1280, height: 720 });
  from = drive().length;
  await write(sw, { ...(await videos(sw)), ...video(V4, '自动传的') });
  check(await until(async () => wrote(from) > 0), '存了一条，不用点任何按钮，几秒后自动传上去');
  await now(b);
  check(V4 in (await videos(sw2)), '另一个浏览器收到了');
  const { [V1]: _gone, ...left } = await videos(sw2);
  await write(sw2, left);
  await now(b);
  await now(options);
  check(!(V1 in (await videos(sw))) && Object.keys(await videos(sw)).length === 3, '在一边删掉的，另一边也没了');
  await now(options);
  await now(b);
  check(!(V1 in (await videos(sw2))), '再来回同步也没有活过来');

  const pinsOf = async (/** @type {Worker} */ w) => /** @type {any} */ (await w.evaluate(() => /** @type {any} */ (globalThis).chrome.storage.local.get('optionPins'))).optionPins;
  check((await pinsOf(sw))?.ids.at(-1) === 'email' && (await pinsOf(sw2)) === undefined && !requests.some((r) => r.body.includes('optionPins')), '设置页的置顶没有跟着同步走');

  console.log('\n[跨浏览器同步：「文章」的收藏（DECISIONS §158）——在一边收藏、加标签、移出，另一边的收藏列表跟着变]');
  check(((await where.textContent()) ?? '').includes('另存一份在你自己的 Google Drive'), `开着同步时，「文章」页写明：${await where.textContent()}`);
  check(((await options.getByTestId('cloud-sync').textContent()) ?? '').includes('文章的收藏'), '设置页第 26 节的范围里有文章的收藏');
  const hnArticle = { id: 'hn-48100001', hnId: '48100001', title: 'A 19-year-old scheduler bug', titleZh: '一个潜伏 19 年的调度器 bug', url: 'https://blog.example.org/leap-second-scheduler', site: 'example.org', author: 'mbrandt', points: 1280, responses: 668, score: 9, reason: '当事人写的排查过程', savedAt: Date.now(), tags: ['系统'] };
  const page2 = await other.newPage();
  page2.on('pageerror', (e) => consoleErrors.push(`sidepanel(B) pageerror: ${e.message}`));
  await page2.goto(`chrome-extension://${extId}/sidepanel.html`);
  await page2.getByRole('tab', { name: '文章' }).click();
  await page2.getByTestId('email-mode-saved').click();
  const row = page2.getByTestId('email-saved-item').filter({ hasText: hnArticle.title });
  check((await row.count()) === 0, '另一个浏览器里本来没有这一条');
  from = drive().length;
  await writeArticles(sw, { ...(await articles(sw)), [hnArticle.id]: hnArticle });
  check(await until(async () => wrote(from) > 0), '收藏了一篇，几秒后自动传上去');
  await now(b);
  await page2.bringToFront();
  await row.waitFor({ timeout: 10_000 });
  const shown = (await row.textContent()) ?? '';
  check([hnArticle.titleZh, '9', hnArticle.reason, 'Hacker News', 'example.org', '1,280 点', '#系统'].every((s) => shown.includes(s)), `另一个浏览器的收藏列表里有它，译名、分数、理由、来源、标签都在，不用重开侧边栏：${shown}`);
  check((await row.locator('a.xhs-title').getAttribute('href')) === hnArticle.url, '点标题打开的是原文');
  await page2.screenshot({ path: join(shots, 'cloud-articles.png') });
  const { [hnArticle.id]: mine, ...others } = await articles(sw2);
  await writeArticles(sw2, { ...others, [hnArticle.id]: { ...mine, tags: ['系统', '还要看'] } });
  await now(b);
  await now(options);
  check((await articles(sw))[hnArticle.id]?.tags.join() === '系统,还要看', '在另一边加的标签传回来了');
  await page2.bringToFront();
  await row.getByTestId('email-remove').click();
  await until(async () => !(hnArticle.id in (await articles(sw2))));
  await now(b);
  await now(options);
  check(!(hnArticle.id in (await articles(sw))), '在另一边移出收藏，这边也没了');
  await now(options);
  await now(b);
  check(!(hnArticle.id in (await articles(sw2))) && JSON.stringify(Object.keys(await articles(sw)).sort()) === JSON.stringify(Object.keys(articlesBefore).sort()), '再来回同步也没有活过来，原来收藏的都还在');

  console.log('\n[跨浏览器同步：学习包（DECISIONS §165）——在一边做好的，另一边同步后打开同一个视频就有，不调大模型；删掉两边都没有]');
  const packKey = `studyPack:${STUDY_VIDEO.id}`;
  const packOf = async (/** @type {Worker} */ w) => /** @type {any} */ ((await w.evaluate((k) => /** @type {any} */ (globalThis).chrome.storage.local.get(k), packKey))[packKey]);
  const packFiles = () => driveFiles('anna').filter((f) => f.name.startsWith(`tubemuse-study.${STUDY_VIDEO.id}.`));
  const sample = studyPackSample();
  check(((await options.getByTestId('cloud-sync').textContent()) ?? '').includes('做完的学习包'), '设置页第 26 节的范围里有学习包');
  // 0.1.0.148 留下的样子：目录里只有一个时间
  await sw.evaluate(([k, pack, id, at]) => /** @type {any} */ (globalThis).chrome.storage.local.set({ [/** @type {string} */ (k)]: pack, studyIndex: { [/** @type {string} */ (id)]: at } }), /** @type {const} */ ([packKey, sample, STUDY_VIDEO.id, Date.now()]));
  await now(options);
  check(packFiles().length === 1, `更新前生成的也传上去了，单独一个文件：${packFiles().map((f) => f.name).join()}`);
  const llmBefore = requests.filter((r) => r.path.startsWith('/anthropic')).length;
  await now(b);
  check(studyPackRev((await packOf(sw2)) ?? null) === studyPackRev(sample), '另一个浏览器里存下的是一模一样的一份');
  await page2.bringToFront();
  await page2.getByRole('tab', { name: '字幕' }).click();
  // 历史学习包（DECISIONS §167）：没打开视频也看得到，写着已同步；这边的侧边栏也开着
  await page2.getByTestId('subs-mode-study').click();
  const row2 = page2.getByTestId('study-history-row').filter({ hasText: sample.title });
  await row2.waitFor({ timeout: 20_000 });
  const listed2 = (await row2.textContent()) ?? '';
  check(['已缓存在本机', '已同步', sample.channel, '5:30', '词汇 1'].every((x) => listed2.includes(x)) && (await page2.getByTestId('study-nopage').count()) === 1, `另一个浏览器没打开视频，历史里就有：${listed2}`);
  await page2.screenshot({ path: join(shots, 'cloud-study-history.png') });
  await row2.getByTestId('study-history-delete').click();
  check(((await row2.getByTestId('study-history-ask').textContent()) ?? '').includes('别的浏览器里的也会一起删掉'), '删除前写明别的浏览器里的也会删');
  await row2.getByRole('button', { name: '不了' }).click();
  await panel.getByRole('tab', { name: '字幕' }).click();
  await panel.getByTestId('subs-mode-study').click();
  const row1 = panel.getByTestId('study-history-row').filter({ hasText: sample.title });
  await row1.filter({ hasText: '已同步' }).waitFor({ timeout: 20_000 });
  const [watch2] = await Promise.all([other.waitForEvent('page'), page2.evaluate((u) => /** @type {any} */ (globalThis).chrome.tabs.create({ url: u, active: true }), `${MOCK}/watch?v=${STUDY_VIDEO.id}`)]);
  await watch2.waitForLoadState('load');
  await page2.getByTestId('study-sync').filter({ hasText: '已同步' }).waitFor({ timeout: 20_000 });
  const head = (await page2.getByTestId('study-head').textContent()) ?? '';
  check(head.includes('已缓存在本机') && head.includes(sample.title), `另一个浏览器打开同一个视频：学习包直接出现：${head.slice(0, 90)}`);
  await page2.getByTestId('study-tab-bilingual').click();
  check(((await page2.getByTestId('study-sentence').first().textContent()) ?? '').includes(sample.chunks[0]?.sents[0]?.zh ?? '？'), '双语对照里的中文也在');
  await page2.screenshot({ path: join(shots, 'cloud-study.png') });
  check(requests.filter((r) => r.path.startsWith('/anthropic')).length === llmBefore, '从头到尾没有调用大模型');
  await page2.getByTestId('study-head').getByRole('button', { name: '删除…' }).click();
  await page2.getByTestId('study-delete-ok').click();
  await until(async () => (await packOf(sw2)) === undefined);
  await now(b);
  await now(options);
  check((await packOf(sw)) === undefined && packFiles().length === 0, '在一边删掉：另一边也没了，云端的内容也删了');
  check((await until(async () => (await row1.count()) === 0)) && (await page2.getByTestId('study-history-row').count()) === 0, '两边的历史里也都没有了，不用重开侧边栏');
  await panel.getByTestId('subs-mode-show').click();
  await now(b);
  check((await packOf(sw2)) === undefined, '再同步也没有活过来');
  await watch2.close();
  await page2.close();

  console.log('\n[跨浏览器同步：没连上时各改各的，恢复后都在；失败说得清原因]');
  driveMode.api = 'off';
  await write(sw, { ...(await videos(sw)), ...video(V1, '又收回来') });
  await now(options);
  const failed = (await options.getByTestId('cloud-error').textContent()) ?? '';
  const sideWhy = panel.getByTestId('sync-now-why');
  await until(async () => (await sideWhy.count()) === 1);
  const said = { word: await sideWhy.textContent(), hint: (await sideWhy.getAttribute('title')) ?? '', at: await sideAt.textContent(), ok: stamp(await lastOk()) };
  check(said.word === '没同步成' && said.hint.includes('还没有启用 Google Drive API') && said.at === said.ok, `没成功时侧边栏顶上写"没同步成"，停上去是原因，时间仍是上次成功的（${said.at}）`);
  check(failed.includes('还没有启用 Google Drive API') && failed.includes('启用'), `Drive API 没启用时写明去哪里启用：${failed.slice(0, 80)}…`);
  check(V1 in (await videos(sw)), '同步不成时本机照样存得上');
  const { [V2]: _gone2, ...left2 } = await videos(sw2);
  await write(sw2, left2);
  await b.waitForTimeout(300);
  driveMode.api = 'on';
  await now(options);
  await now(b);
  await now(options);
  check((await until(same)) && V1 in (await videos(sw2)) && !(V2 in (await videos(sw))), `恢复后两边的改动都在：${Object.keys(await videos(sw)).join('、')}`);
  check((await options.getByTestId('cloud-error').count()) === 0 && (await until(async () => (await sideWhy.count()) === 0)), '成功后失败原因收走，侧边栏顶上的"没同步成"也收走');

  console.log('\n[跨浏览器同步：换了 Google 账号先停下，不把前一个账号的数据传过去]');
  driveMode.account = 'other';
  await options.getByRole('button', { name: '连接 YouTube' }).click();
  await options.getByTestId('cloud-switch').waitFor({ timeout: 15_000 });
  from = drive().length;
  check((await options.getByTestId('cloud-other').textContent()) === 'other@example.com' && driveFiles('other').length === 0, '写明现在是哪个账号；新账号的 Drive 里什么都没有');
  await panel.reload();
  await panel.getByTestId('cloud-banner').waitFor({ timeout: 10_000 });
  check((await sideWhy.textContent()) === '同步停下了' && (await sideNow.isDisabled()), '侧边栏也提醒一句；顶上写"同步停下了"，按钮是灰的');
  await options.bringToFront();
  await options.locator('#cloud').screenshot({ path: join(shots, 'cloud-switch.png') });
  await options.getByTestId('cloud-separate').click();
  check(await until(async () => Object.keys(await videos(sw)).length === 0), '选"各存各的"：这里换成新账号自己的（空的）');
  await synced(options);
  check(!driveFiles('other').some((f) => f.text.includes('同步测试')), '新账号的 Drive 里没有前一个账号的记录');
  driveMode.account = 'anna';
  await options.getByRole('button', { name: '连接 YouTube' }).click();
  await options.getByTestId('cloud-switch').waitFor({ timeout: 15_000 });
  await options.getByTestId('cloud-separate').click();
  check((await until(async () => Object.keys(await videos(sw)).length === 3)) && (await same()), '换回来：前一个账号的记录原样回来');
  await synced(options);

  console.log('\n[跨浏览器同步：断开后不再发请求，本机和云端都留着]');
  await options.locator('#cloud').screenshot({ path: join(shots, 'cloud-sync.png') });
  await options.getByTestId('cloud-disable').click();
  await until(async () => (await options.getByTestId('cloud-status').textContent()) === '没有开启');
  check(await until(async () => (await panel.getByTestId('sync-now').count()) === 0), '断开后侧边栏顶上的按钮和时间收走，不用重开');
  await b.getByTestId('cloud-disable').click();
  await until(async () => (await b.getByTestId('cloud-status').textContent()) === '没有开启');
  await options.waitForTimeout(500);
  from = drive().length;
  await write(sw, before);
  await writeArticles(sw, articlesBefore);
  await options.waitForTimeout(5000);
  check(drive().length === from && driveFiles('anna').length > 0 && Object.keys(await videos(sw2)).length === 3, '断开后改动不再传；云端和另一个浏览器里的都还在');
  await panel.reload();
  await other.close();
  rmSync(dir, { recursive: true, force: true });
}
