// @ts-check
// 收藏的导出 / 导入（DECISIONS §99、§112）：「小红书」「小宇宙」「Suno」「QQ」页最下面导出成文件 → 换一个"浏览器"（把存储换成另一份已有的收藏）→
// 选文件导入 → 先列出会怎样、点确认才写 → 和已有的收藏合并去重（标签并在一起、收藏时间取最早、什么都不删）；
// 导入到空的浏览器时原样回来；选错文件说清楚；导出、导入都不发网络请求。
// 收藏本身怎么存进来在别的部分（suno.mjs、qqmusic.mjs、clips.mjs 里的小红书、xyz.mjs）测过，这里直接往存储里放好数据。
// 跑完把 QQ 音乐的收藏清掉：同一组里接着跑的 qqmusic.mjs 从"还没有收藏"开始。
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { check, shots } from '../harness.mjs';

const DAY = 86_400_000;

/** 存储读出来的对象字段顺序可能和写进去的不一样（读时逐项校验、重新拼出来）：比内容，不比顺序 */
/** @type {(v: unknown) => unknown} */
const sorted = (v) =>
  Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => [k, sorted(x)])) : v;
const eq = (/** @type {unknown} */ a, /** @type {unknown} */ b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const N1 = '67a1b2c3d4e5f60718293a4b';
const N2 = '67a1b2c3d4e5f60718293a4c';
const N3 = '67a1b2c3d4e5f60718293a4d';
const U1 = '5f0a1b2c3d4e5f6071829304';
const E1 = '6a1b2c3d4e5f607182930a01';
const E2 = '6a1b2c3d4e5f607182930a02';
const P1 = '5e285480418a84a046275bf2';
const P9 = '6a0000000000000000000009';
const S1 = '3f2a1b9c-0d4e-4f5a-8b6c-7d8e9f0a1b2c';
const S2 = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const S3 = '226e9571-0e3b-49fd-9432-3eb2f4d66597';
const Q1 = '000UmAJY2n3GsM';
const Q2 = '0023yoQL46TVa4';
const Q3 = '004ceag51jj8Eb';

/** @param {import('../harness.mjs').Harness} t */
export async function favorites(t) {
  const panel = await t.openPanel();
  const dir = mkdtempSync(join(tmpdir(), 'tubemuse-fav-'));
  /** 这一部分里侧边栏发出去的请求（导出、导入都不该有） @type {string[]} */
  const panelRequests = [];
  const onRequest = (/** @type {import('playwright').Request} */ r) => {
    if (!r.url().startsWith('chrome-extension://')) panelRequests.push(r.url());
  };
  panel.on('request', onRequest);
  const now = Date.now();
  const get = (/** @type {string} */ key) => panel.evaluate(async (k) => (await /** @type {any} */ (globalThis).chrome.storage.local.get(k))[k], key);
  const set = (/** @type {Record<string, unknown>} */ items) => panel.evaluate(async (v) => /** @type {any} */ (globalThis).chrome.storage.local.set(v), items);
  const backup = () => panel.getByTestId('fav-backup');
  /** 点"导出收藏"，存下文件（文件名照浏览器给的） */
  const exportFile = async () => {
    const [dl] = await Promise.all([panel.waitForEvent('download', { timeout: 10000 }), backup().getByTestId('fav-export').click()]);
    const path = join(dir, dl.suggestedFilename());
    await dl.saveAs(path);
    return { name: dl.suggestedFilename(), path, json: JSON.parse(readFileSync(path, 'utf8')) };
  };
  /** 选文件 → 等着看"导入后会怎样" */
  const pick = async (/** @type {string} */ path) => {
    await backup().getByTestId('fav-import-file').setInputFiles(path);
  };
  const preview = async () => {
    await backup().getByTestId('fav-preview').waitFor({ timeout: 5000 });
    return (await backup().getByTestId('fav-preview').textContent()) ?? '';
  };
  const confirm = async () => {
    await backup().getByTestId('fav-confirm').click();
    await backup().getByTestId('fav-result').waitFor({ timeout: 5000 });
    return (await backup().getByTestId('fav-result').textContent()) ?? '';
  };
  const openTab = async (/** @type {string} */ name) => {
    await panel.bringToFront();
    await panel.getByRole('tab', { name, exact: true }).click();
    await backup().waitFor({ timeout: 5000 });
  };

  // ───────────────────────── 小红书 ─────────────────────────
  console.log('\n[收藏导出 / 导入：小红书——导出收藏的笔记和博主 → 换到已有收藏的浏览器导入 → 先看会怎样 → 确认后合并去重]');
  const note = (/** @type {string} */ id, /** @type {Record<string, unknown>} */ over = {}) => ({
    id,
    title: `笔记 ${id.slice(-2)}`,
    url: `https://www.xiaohongshu.com/explore/${id}?xsec_token=tok${id.slice(-2)}&xsec_source=pc_feed`,
    authorId: U1,
    authorName: '博主甲',
    publishedAt: now - 3 * DAY,
    timeSource: 'page',
    savedAt: now - 10 * DAY,
    tags: ['读书', '待看'],
    ...over,
  });
  const latest = { at: now - DAY, notes: [{ id: N3, title: '最新一篇', time: now - 2 * DAY, url: `https://www.xiaohongshu.com/user/profile/${U1}/${N3}?xsec_token=zz&xsec_source=pc_user` }] };
  const xhsOld = { notes: { [N1]: note(N1), [N2]: note(N2, { tags: [] }) }, users: { [U1]: { id: U1, name: '博主甲', url: `https://www.xiaohongshu.com/user/profile/${U1}`, savedAt: now - 20 * DAY, tags: ['作家'], latest } } };
  await set({ xhs: xhsOld });
  await openTab('小红书');
  await backup().getByTestId('fav-export').filter({ hasText: '笔记 2 条、博主 1 位' }).waitFor({ timeout: 5000 });
  check(((await backup().textContent()) ?? '').includes('合并去重') && ((await backup().textContent()) ?? '').includes('不联网'), '「小红书」页最下面有"导出 / 导入收藏"，写明会合并去重、不联网');
  const xhsFile = await exportFile();
  check(
    /^tubemuse-xiaohongshu-favorites-\d{4}-\d{2}-\d{2}\.json$/.test(xhsFile.name) &&
      xhsFile.json.kind === 'favorites' &&
      xhsFile.json.platform === 'xhs' &&
      eq(xhsFile.json.data.xhs, await get('xhs')) &&
      Object.keys(xhsFile.json.data).join() === 'xhs',
    `导出成一个 JSON 文件（${xhsFile.name}），里面就是本机的笔记和博主（标签、收藏时间、发布时间、最新笔记），没有别的`,
  );
  // 换到"另一个浏览器"：那边已经收藏了 N1（别的标签、收藏得晚、只有推算的发布时间）和 N3
  const n1There = note(N1, { savedAt: now - DAY, tags: ['AI'], publishedAt: now - 4 * DAY, timeSource: 'id' });
  await set({ xhs: { notes: { [N1]: n1There, [N3]: note(N3) }, users: {} } });
  await backup().getByTestId('fav-export').filter({ hasText: '笔记 2 条、博主 0 位' }).waitFor({ timeout: 5000 });
  await pick(xhsFile.path);
  const xhsPreview = await preview();
  check(
    xhsPreview.includes(xhsFile.name) && xhsPreview.includes('笔记：新增 1 条；1 条本机已有、合并成一条，其中 1 条会补上标签或信息') && xhsPreview.includes('博主：新增 1 位'),
    `选了文件先列出会怎样，还没写：${xhsPreview.slice(0, 160)}…`,
  );
  check(eq((await get('xhs')).notes[N1], n1There), '点"确认导入"之前本机的收藏一点没动');
  const xhsResult = await confirm();
  const xhsNow = await get('xhs');
  check(
    eq(xhsNow.notes[N1].tags, ['AI', '读书', '待看']) &&
      xhsNow.notes[N1].savedAt === now - 10 * DAY &&
      xhsNow.notes[N1].timeSource === 'page' &&
      xhsNow.notes[N1].publishedAt === now - 3 * DAY &&
      eq(xhsNow.notes[N2], xhsOld.notes[N2]) &&
      eq(xhsNow.notes[N3], note(N3)) &&
      eq(xhsNow.users[U1], xhsOld.users[U1]) &&
      xhsResult.includes('新增了 1 条'),
    '确认后合并去重：同一篇只留一条，标签并在一起、收藏时间取最早、发布时间换成页面数据里的；新的加进来（博主连同最新笔记）；本机原有的照样留着',
  );
  await panel.getByTestId('xhs-item').nth(3).waitFor({ timeout: 5000 });
  check((await panel.getByTestId('xhs-item').count()) === 4 && (await panel.getByTestId('xhs-latest-note').count()) === 1, '列表马上显示合并后的 3 篇笔记、1 位博主（卡片下的最新笔记也在）');
  await panel.screenshot({ path: join(shots, '70-favorites-xhs.png'), fullPage: true });

  console.log('\n[收藏导出 / 导入：取消不写；同一个文件再导入一次什么都不变]');
  const before = JSON.stringify(await get('xhs'));
  await pick(xhsFile.path);
  check((await preview()).includes('3 条本机已有') === false && (await preview()).includes('2 条本机已有、合并成一条，没有要补的'), '再选同一个文件：都已经有了，没有要补的');
  await backup().getByTestId('fav-cancel').click();
  await backup().getByTestId('fav-preview').waitFor({ state: 'detached', timeout: 5000 });
  check(JSON.stringify(await get('xhs')) === before, '点"取消"：什么都没写');
  await pick(xhsFile.path);
  await preview();
  await confirm();
  check(JSON.stringify(await get('xhs')) === before, '确认导入同一个文件：收藏和原来一模一样（不重复、不改动）');

  // ───────────────────────── 小宇宙 ─────────────────────────
  console.log('\n[收藏导出 / 导入：小宇宙——收藏的单集、节目和「关注的节目」名单一起导出；新浏览器里还是预置名单时换成文件里的]');
  const feed = (/** @type {string} */ title) => ({ fetchedAt: now, title, episodes: [{ eid: E2, title: `${title} 最新一集`, pubAt: now - DAY }] });
  const xyzSavedOld = {
    episodes: { [E1]: { id: E1, title: '第 1 集', podcastTitle: '津津乐道', pid: P1, duration: 3600, tags: ['AI'], savedAt: now - 3 * DAY } },
    podcasts: { [P1]: { id: P1, title: '津津乐道', tags: ['常听'], savedAt: now - 4 * DAY } },
  };
  const followsOld = {
    podcasts: [
      { pid: P1, name: '津', addedAt: 0 },
      { pid: P9, name: '我加的', addedAt: now - DAY },
    ],
    // 读到的都是刚才的：打开这一页不会去小宇宙读
    feeds: { [P1]: feed('津津乐道'), [P9]: feed('我加的节目') },
    failures: {},
  };
  await set({ xyzSaved: xyzSavedOld, xyzFollows: followsOld });
  await openTab('小宇宙');
  await backup().getByTestId('fav-export').filter({ hasText: '收藏的单集 1 集、收藏的节目 1 个、关注的节目 2 个' }).waitFor({ timeout: 5000 });
  const xyzFile = await exportFile();
  check(
    /^tubemuse-xiaoyuzhou-favorites-\d{4}-\d{2}-\d{2}\.json$/.test(xyzFile.name) &&
      eq(xyzFile.json.data.xyzSaved, await get('xyzSaved')) &&
      eq(xyzFile.json.data.xyzFollows.podcasts, followsOld.podcasts),
    '「小宇宙」页导出的文件里有「收藏」的单集和节目，也有「关注的节目」名单',
  );
  // 新浏览器：什么都没收藏，"关注的节目"还是预置的那 11 个
  await set({ xyzSaved: { episodes: {}, podcasts: {} } });
  await panel.evaluate(async () => /** @type {any} */ (globalThis).chrome.storage.local.remove('xyzFollows'));
  await panel.getByTestId('xyz-follow').nth(10).waitFor({ timeout: 5000 });
  await pick(xyzFile.path);
  const xyzPreview = await preview();
  check(xyzPreview.includes('还是没改过的预置名单') && xyzPreview.includes('会换成文件里的名单') && xyzPreview.includes('收藏的单集：新增 1 集'), `新浏览器里的名单还是预置的：说明会换成文件里的名单（${xyzPreview.slice(0, 120)}…）`);
  await confirm();
  const followsNow = await get('xyzFollows');
  check(
    eq(await get('xyzSaved'), xyzSavedOld) && eq(followsNow.podcasts, followsOld.podcasts) && eq(followsNow.feeds, followsOld.feeds),
    '导入后和旧浏览器一模一样：收藏的单集和节目（标签、收藏时间）、关注的节目（名称、顺序、读到的几集）',
  );
  await panel.waitForFunction(() => document.querySelectorAll('[data-testid="xyz-follow"]').length === 2, null, { timeout: 5000 });
  check(((await panel.getByTestId('xyz-follow-list').textContent()) ?? '').includes('我加的节目 最新一集'), '「关注的节目」马上换成导入的名单，读到的几集也在');
  await panel.getByTestId('xyz-sub-saved').click();
  await panel.getByTestId('xyz-saved-item').nth(1).waitFor({ timeout: 5000 });
  check(true, '「收藏」子标签里是导入的单集和节目');
  await panel.screenshot({ path: join(shots, '71-favorites-xyz.png'), fullPage: true });

  // ───────────────────────── Suno ─────────────────────────
  console.log('\n[收藏导出 / 导入：Suno——同名的版本按 ID 分开导出；导入合并；导入到空的浏览器原样回来；选错文件说清楚]');
  const song = (/** @type {string} */ id, /** @type {Record<string, unknown>} */ over = {}) => ({ id, title: 'Countdown 26 - Melancholic UK garage', author: 'anna', handle: 'anna', duration: 344, savedAt: now - 10 * DAY, tags: ['UK garage'], ...over });
  const sunoOld = { songs: { [S1]: song(S1), [S2]: song(S2, { duration: 364, tags: [] }) } };
  await set({ suno: sunoOld });
  await openTab('Suno');
  await backup().getByTestId('fav-export').filter({ hasText: '歌 2 首' }).waitFor({ timeout: 5000 });
  const sunoFile = await exportFile();
  check(/^tubemuse-suno-favorites-\d{4}-\d{2}-\d{2}\.json$/.test(sunoFile.name) && eq(sunoFile.json.data.suno, await get('suno')), `导出的文件里是收藏的歌（同名的两个版本按 ID 分开）：${sunoFile.name}`);

  await pick(xhsFile.path);
  await backup().getByTestId('fav-note').filter({ hasText: '这是小红书的收藏文件：请到侧边栏「小红书」页导入' }).waitFor({ timeout: 5000 });
  check((await backup().getByTestId('fav-preview').count()) === 0, '在「Suno」页选了小红书的文件：说清楚该去哪一页导入，不导入');

  const s1There = song(S1, { title: '本机的标题', savedAt: now - DAY, tags: ['夜跑'] });
  await set({ suno: { songs: { [S1]: s1There, [S3]: song(S3, { title: '别的歌' }) } } });
  await pick(sunoFile.path);
  check((await preview()).includes('歌：新增 1 首；1 首本机已有、合并成一条，其中 1 首会补上标签或信息'), '先列出会怎样');
  await confirm();
  const sunoNow = await get('suno');
  check(
    eq(sunoNow.songs[S1], { ...s1There, savedAt: now - 10 * DAY, tags: ['夜跑', 'UK garage'] }) &&
      eq(sunoNow.songs[S2], sunoOld.songs[S2]) &&
      !!sunoNow.songs[S3],
    '合并去重：同一首只留一条（本机的标题为准，标签并在一起、收藏时间取最早），新的加进来，本机原有的留着',
  );
  await panel.waitForFunction(() => document.querySelectorAll('[data-testid="suno-item"]').length === 3, null, { timeout: 5000 });

  await set({ suno: { songs: {} } });
  await backup().getByTestId('fav-export').filter({ hasText: '歌 0 首' }).waitFor({ timeout: 5000 });
  check(await backup().getByTestId('fav-export').isDisabled(), '没有收藏时"导出"按钮是灰的');
  await pick(sunoFile.path);
  await preview();
  await confirm();
  check(eq(await get('suno'), sunoOld), '导入到空的浏览器：和导出时一模一样（收藏时间、标签、时长都在）');
  await panel.screenshot({ path: join(shots, '72-favorites-suno.png'), fullPage: true });

  // ───────────────────────── QQ 音乐 ─────────────────────────
  console.log('\n[收藏导出 / 导入：QQ 音乐——「QQ」页和 Suno 一样：导出收藏的单曲；导入合并；导入到空的浏览器原样回来；选错文件说清楚该去哪一页]');
  const qq = (/** @type {string} */ id, /** @type {Record<string, unknown>} */ over = {}) => ({ id, title: '던 (DAWN)', singers: ['Stupid Cool'], album: '던 (DAWN)', savedAt: now - 10 * DAY, tags: ['K-pop'], ...over });
  const qqOld = { songs: { [Q1]: qq(Q1), [Q2]: qq(Q2, { title: '合唱的歌', singers: ['李宗斌', '一凡'], tags: [] }) } };
  await set({ qqMusic: qqOld });
  await openTab('QQ');
  await backup().getByTestId('fav-export').filter({ hasText: '单曲 2 首' }).waitFor({ timeout: 5000 });
  const qqIntro = (await backup().textContent()) ?? '';
  check(
    (await backup().getAttribute('data-platform')) === 'qqMusic' && qqIntro.includes('侧边栏「QQ」页点"导入收藏"') && qqIntro.includes('歌曲 ID、歌名、歌手、专辑') && qqIntro.includes('合并去重') && qqIntro.includes('不联网'),
    '「QQ」页最下面也有"导出 / 导入收藏"，和 Suno 页同一块：写明导入到哪一页、文件里有什么、会合并去重、不联网',
  );
  const qqFile = await exportFile();
  check(
    /^tubemuse-qqmusic-favorites-\d{4}-\d{2}-\d{2}\.json$/.test(qqFile.name) &&
      qqFile.json.kind === 'favorites' &&
      qqFile.json.platform === 'qqMusic' &&
      qqFile.json.summary === '单曲 2 首' &&
      eq(qqFile.json.data.qqMusic, await get('qqMusic')) &&
      Object.keys(qqFile.json.data).join() === 'qqMusic',
    `导出的文件里是收藏的单曲（歌名、几位歌手、专辑、标签、收藏时间），没有别的：${qqFile.name}`,
  );

  await pick(sunoFile.path);
  await backup().getByTestId('fav-note').filter({ hasText: '这是Suno的收藏文件：请到侧边栏「Suno」页导入' }).waitFor({ timeout: 5000 });
  check((await backup().getByTestId('fav-preview').count()) === 0, '在「QQ」页选了 Suno 的文件：说清楚该去哪一页导入，不导入');
  await openTab('Suno');
  await pick(qqFile.path);
  await backup().getByTestId('fav-note').filter({ hasText: '这是QQ 音乐的收藏文件：请到侧边栏「QQ」页导入' }).waitFor({ timeout: 5000 });
  check((await backup().getByTestId('fav-preview').count()) === 0, '反过来在「Suno」页选了 QQ 音乐的文件：指明去「QQ」页（标签上写的名字），不导入');
  await openTab('QQ');

  // "另一个浏览器"：已经收藏了 Q1（歌名还没读到、歌手一位都没有、别的标签、收藏得晚）和 Q3
  const q1There = { id: Q1, title: '', singers: [], savedAt: now - DAY, tags: ['夜跑'] };
  await set({ qqMusic: { songs: { [Q1]: q1There, [Q3]: qq(Q3, { title: '别的歌', singers: ['别的歌手'] }) } } });
  await backup().getByTestId('fav-export').filter({ hasText: '单曲 2 首' }).waitFor({ timeout: 5000 });
  await pick(qqFile.path);
  const qqPreview = await preview();
  check(qqPreview.includes(qqFile.name) && qqPreview.includes('单曲：新增 1 首；1 首本机已有、合并成一条，其中 1 首会补上标签或信息'), `先列出会怎样，还没写：${qqPreview.slice(0, 160)}…`);
  check(eq((await get('qqMusic')).songs[Q1], q1There), '点"确认导入"之前本机的收藏一点没动');
  const qqResult = await confirm();
  const qqNow = await get('qqMusic');
  check(
    eq(qqNow.songs[Q1], { ...qq(Q1), tags: ['夜跑', 'K-pop'] }) && eq(qqNow.songs[Q2], qqOld.songs[Q2]) && eq(qqNow.songs[Q3], qq(Q3, { title: '别的歌', singers: ['别的歌手'] })) && qqResult.includes('新增了 1 首'),
    '合并去重：同一首只留一条（本机缺的歌名、歌手、专辑补上，标签并在一起、收藏时间取最早），新的加进来，本机原有的留着',
  );
  await panel.waitForFunction(() => document.querySelectorAll('[data-testid="qqmusic-item"]').length === 3, null, { timeout: 5000 });
  check(((await panel.locator(`[data-testid="qqmusic-item"][data-id="${Q1}"]`).textContent()) ?? '').includes('던 (DAWN)'), '列表马上显示合并后的 3 首（补上的歌名也显示出来）');

  await set({ qqMusic: { songs: {} } });
  await backup().getByTestId('fav-export').filter({ hasText: '单曲 0 首' }).waitFor({ timeout: 5000 });
  check(await backup().getByTestId('fav-export').isDisabled(), '没有收藏时"导出"按钮是灰的');
  await pick(qqFile.path);
  await preview();
  await backup().getByTestId('fav-cancel').click();
  check((await backup().getByTestId('fav-preview').count()) === 0 && eq(await get('qqMusic'), { songs: {} }), '点"取消"：什么都不导入');
  await pick(qqFile.path);
  await preview();
  await confirm();
  check(eq(await get('qqMusic'), qqOld), '导入到空的浏览器：和导出时一模一样（几位歌手、专辑、标签、收藏时间都在）');
  await panel.waitForFunction(() => document.querySelectorAll('[data-testid="qqmusic-item"]').length === 2, null, { timeout: 5000 });
  await panel.screenshot({ path: join(shots, '73-favorites-qq.png'), fullPage: true });
  await panel.evaluate(async () => /** @type {any} */ (globalThis).chrome.storage.local.remove('qqMusic'));

  console.log('\n[收藏导出 / 导入：只在本机读写，不发请求]');
  check(panelRequests.length === 0, `导出、导入时侧边栏没有发任何网络请求${panelRequests.length ? `：${panelRequests.join(', ')}` : ''}`);
  panel.off('request', onRequest);
  rmSync(dir, { recursive: true, force: true });
}
