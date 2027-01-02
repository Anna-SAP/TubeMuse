// @ts-check
// 英文视频学习包（DECISIONS §164）：在仿 YouTube 播放页上走一遍——点之前不花钱、生成中能看能点能取消、失败只补没做的、四个视图、
// 点了跳回原片、中文显隐、逐个存术语、导出 Markdown、再打开不再调大模型；没有英文字幕、原声不是英文、没填 Key 时怎么说。
// 历史学习包（DECISIONS §167）：不在视频页也列得出来，能搜、能打开、能续跑、能删；几十个两百 KB 的也不卡。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, FAKE_KEY, MOCK, shots } from '../harness.mjs';
import { manyPacks, STUDY_CHUNKS, STUDY_SENTENCES, STUDY_TEXT, STUDY_VIDEO, studyPace } from '../study-pages.mjs';

/** @param {import('../harness.mjs').Harness} t */
export async function study(t) {
  const { context, requests, consoleErrors, sw } = t;
  const panel = await t.openPanel();
  const id = STUDY_VIDEO.id;
  const calls = () => requests.filter((r) => r.path === '/anthropic/v1/messages');
  const captions = () => requests.filter((r) => r.path === '/api/timedtext' && r.query.v === id && r.headers['x-mock-player'] !== '1');
  const text = async (/** @type {string} */ tid) => (await panel.getByTestId(tid).first().textContent()) ?? '';
  const stored = (/** @type {string} */ key) => /** @type {Promise<any>} */ (sw.evaluate(async (k) => (await /** @type {any} */ (globalThis).chrome.storage.local.get(k))[k], key));
  const open = async (/** @type {string} */ vid) => {
    const [page] = await Promise.all([context.waitForEvent('page'), panel.evaluate((u) => /** @type {any} */ (globalThis).chrome.tabs.create({ url: u, active: true }), `${MOCK}/watch?v=${vid}`)]);
    page.on('pageerror', (e) => consoleErrors.push(`study page pageerror: ${e.message}`));
    await page.waitForLoadState('load');
    return page;
  };
  // ── 历史学习包 ──
  const rows = panel.getByTestId('study-history-row');
  const rowOf = (/** @type {string} */ vid) => panel.locator(`[data-testid="study-history-row"][data-video-id="${vid}"]`);
  /** 历史里点开的是真的 YouTube 网址：记下来，改到仿页面上打开，一个请求都不发出去。侧边栏每次重新载入都要再来一遍 */
  const catchOpens = () =>
    panel.evaluate((mock) => {
      const { tabs } = /** @type {any} */ (globalThis).chrome;
      const real = tabs.create.bind(tabs);
      /** @type {any} */ (globalThis).__opened = [];
      tabs.create = (/** @type {any} */ o) => {
        /** @type {any} */ (globalThis).__opened.push(o.url);
        return real({ ...o, url: o.url.replace('https://www.youtube.com', mock) });
      };
    }, MOCK);
  const opened = () => panel.evaluate(() => /** @type {string[]} */ (/** @type {any} */ (globalThis).__opened));
  const openRow = async (/** @type {string} */ vid) => {
    const [page] = await Promise.all([context.waitForEvent('page'), rowOf(vid).getByTestId('study-history-open').click()]);
    page.on('pageerror', (e) => consoleErrors.push(`study page pageerror: ${e.message}`));
    await page.waitForLoadState('load');
    return page;
  };
  /** 当前标签页换成一个不是视频的页面 */
  const elsewhere = async () => {
    const page = await context.newPage();
    await page.bringToFront();
    await panel.getByTestId('study-nopage').waitFor({ timeout: 10_000 });
    return page;
  };
  const state = (/** @type {string} */ want) => panel.getByTestId('study-state').filter({ hasText: want }).waitFor({ timeout: 30_000 });

  // ───────────────────────── 初始状态 ─────────────────────────
  console.log('\n[学习包：「字幕」页顶上切过去；点生成之前只认视频和字幕，不取字幕、不调大模型]');
  // 同一组前面的部分可能已经把今天的大模型预算用完了：这里先调高，最后改回去
  const settings = (await stored('settings')) ?? {};
  const setBudget = (/** @type {any} */ s) => sw.evaluate((x) => /** @type {any} */ (globalThis).chrome.storage.local.set({ settings: x }), s);
  await setBudget({ ...settings, llm: { ...settings.llm, dailyBudgetUsd: 50 } });
  await panel.getByRole('tab', { name: '字幕' }).click();
  await panel.getByTestId('multicc-panel').waitFor({ timeout: 5000 });
  check((await panel.getByTestId('subs-mode-show').getAttribute('aria-pressed')) === 'true' && (await panel.getByTestId('multicc-panel').isVisible()), '「字幕」页默认还是字幕显示，原来的内容都在');
  const blank = await context.newPage();
  await blank.bringToFront();
  await panel.getByTestId('subs-mode-study').click();
  await panel.getByTestId('study-history-empty').waitFor({ timeout: 10_000 });
  check((await text('study-history-empty')).includes('生成过的都会出现在这里') && (await text('study-history-total')) === '共 0 个' && (await panel.getByTestId('study-history-search').count()) === 0, `不在视频页、一个都没生成过：${await text('study-history-empty')}`);
  await panel.screenshot({ path: join(shots, '94-study-history-empty.png'), fullPage: true });
  await panel.getByTestId('subs-mode-show').click();
  await blank.close();
  const watch = await open(id);
  await watch.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2);
  await watch.evaluate(() => document.querySelector('video')?.pause());
  const before = calls().length;
  await panel.getByTestId('subs-mode-study').click();
  await panel.getByTestId('study-generate').waitFor({ timeout: 15_000 });
  const card = await text('study-video');
  check(card.includes(STUDY_VIDEO.title) && card.includes(STUDY_VIDEO.author) && card.includes('5:30'), `认出当前视频：${card}`);
  check((await text('study-source')).includes('人工英文字幕'), `有人工英文字幕就不用自动生成的：${await text('study-source')}`);
  check(['概览', '章节', '双语', '词汇'].every((x) => card !== x) && /约 \d+ 个/.test(await text('study-plan')), `生成清单：${await text('study-plan')}`);
  await panel.getByTestId('study-cost').filter({ hasText: '预算还剩' }).waitFor({ timeout: 5000 });
  check(/约 \$0\.0\d+/.test(await text('study-cost')) && (await text('study-cost')).includes('预算还剩'), `预计花费：${await text('study-cost')}`);
  check((await text('study-disclosure')).includes('Anthropic') && (await text('study-disclosure')).includes('结果只存在这个浏览器里'), '说明点了之后字幕发给谁、结果存哪');
  await panel.screenshot({ path: join(shots, '95-study-start.png'), fullPage: true });
  await panel.getByTestId('subs-mode-show').click();
  await panel.getByTestId('multicc-panel').waitFor({ timeout: 5000 });
  check((await panel.getByTestId('multicc-panel').isVisible()) && (await panel.getByTestId('study').count()) === 0, '切回「字幕显示」：原来的内容还在');
  // 这个视频带自动配音，阿拉伯语的自动字幕排第一：多语字幕认出的原声是英语（DECISIONS §166）
  const origin = panel.getByTestId('multicc-langs').locator('li', { hasText: '原声' });
  await origin.waitFor({ timeout: 10_000 });
  check(/English/.test((await origin.textContent()) ?? '') && !/Arabic/.test((await origin.textContent()) ?? ''), `多语字幕里标着原声的是英语，不是阿拉伯语：${await origin.textContent()}`);
  await panel.getByTestId('subs-mode-study').click();
  await panel.getByTestId('study-generate').waitFor({ timeout: 15_000 });
  check(calls().length === before && captions().length === 0, '到这里没有调用大模型，也没有取字幕');

  // ───────────────────────── 生成中、取消、失败 ─────────────────────────
  console.log('\n[学习包：生成中——真实进度，做好的部分马上能看、能点；取消不丢]');
  // 只放行通读和第一段：别的都压着，直到点了取消
  studyPace.allow = 2;
  await panel.getByTestId('study-generate').click();
  await panel.getByTestId('study-tab-overview').waitFor({ timeout: 20_000 });
  check((await panel.getByTestId('study-state').textContent()) === '生成中' && (await text('study-overview')).includes('很难让人明白'), '分好章就能看概览，双语还在做');
  check((await text('study-overview')).includes('Zanny Minton Beddoes') && !(await text('study-overview')).includes('Invented Person'), '说话人：标题里有名字的才标，编出来的不收');
  const progress = await text('study-progress');
  check(/正在做第 .*章（共 3 章）/.test(progress) && /双语 [01]\/9 段/.test(progress), `进度是真的：${progress}`);
  await panel.getByTestId('study-tab-bilingual').click();
  await panel.getByTestId('study-sentence').first().waitFor({ timeout: 20_000 });
  check((await panel.getByTestId('study-pending').count()) > 0, '没做好的段写着"还没生成 / 正在生成"');
  const third = panel.getByTestId('study-sentence').nth(2);
  const at = (await third.getByTestId('study-time').textContent()) ?? '';
  await third.locator('.study-en').click();
  await watch.waitForFunction(() => Math.abs((document.querySelector('video')?.currentTime ?? 0) - 3.2) < 0.05, undefined, { timeout: 5000 });
  check(at === '0:03' && (await watch.evaluate(() => document.querySelector('video')?.paused)) === true, '生成中点一句：原片跳到那一句，暂停着的还是暂停');
  await panel.screenshot({ path: join(shots, '96-study-running.png'), fullPage: true });
  await panel.getByTestId('study-cancel').click();
  studyPace.allow = Infinity;
  await panel.getByTestId('study-partial').waitFor({ timeout: 15_000 });
  const afterCancel = calls().length;
  await panel.waitForTimeout(1500);
  check(calls().length === afterCancel && afterCancel - before < STUDY_CHUNKS + 1, `取消后不再发新的（发了 ${afterCancel - before} 次）`);
  const kept = (await stored(`studyPack:${id}`)).chunks.filter((/** @type {any} */ c) => c.state === 'ok').length;
  check(kept > 0 && kept === afterCancel - before - 1 && (await panel.getByTestId('study-sentence').count()) > 0, `已经发出去的 ${kept} 段收下了，照常能看`);

  console.log('\n[历史学习包：不在视频页也列出来；没做完的写明做到哪，点开能接着做]');
  await catchOpens();
  const google = await elsewhere();
  await rowOf(id).waitFor({ timeout: 10_000 });
  const half = (await rowOf(id).textContent()) ?? '';
  check((await rowOf(id).getAttribute('data-state')) === 'partial' && half.includes(`没做完 · ${kept}/${STUDY_CHUNKS} 段`) && half.includes('仅在本机') && !half.includes('已缓存在本机') && !half.includes('已同步') && !half.includes('当前视频'), `没做完的照实写：${half}`);
  await panel.screenshot({ path: join(shots, '96-study-history-partial.png'), fullPage: true });
  const resumed = await openRow(id);
  await panel.getByTestId('study-continue').waitFor({ timeout: 15_000 });
  check((await opened()).join() === `https://www.youtube.com/watch?v=${id}` && !(await panel.getByTestId('study-continue').isDisabled()) && calls().length === afterCancel, '点一下在新标签页打开那个视频，「接着生成」就在眼前；打开本身不调大模型');
  await resumed.close();
  await google.close();
  await watch.bringToFront();
  await panel.getByTestId('study-tab-bilingual').click();

  console.log('\n[学习包：接着生成只补没做的；一段交回来的对不上就标成没做成，别的照做，再点只补这一段]');
  studyPace.fail = 'number 199 ';
  await panel.getByTestId('study-continue').click();
  await panel.getByTestId('study-partial').filter({ hasText: '1 段没做成' }).waitFor({ timeout: 20_000 });
  const afterFail = calls().length;
  check(afterFail - afterCancel === STUDY_CHUNKS - kept, `只补没做的 ${STUDY_CHUNKS - kept} 段，没有重新分章`);
  check((await panel.getByTestId('study-pending').textContent())?.includes('对不上') === true, `那一段写明原因：${await text('study-pending')}`);
  studyPace.fail = '';
  await panel.getByTestId('study-continue').click();
  await state('已缓存在本机');
  check(calls().length === afterFail + 1 && captions().length === 1, '再点只补那一段；整条字幕从头到尾只取了一次');

  // ───────────────────────── 发了什么 ─────────────────────────
  const sent = calls().slice(before).map((r) => r.body);
  check(sent.every((b) => !b.includes(id) && !b.includes('youtube.com') && !b.includes(FAKE_KEY)), '发给大模型的只有标题、频道、字幕和提示：没有视频 ID、链接和 Key');
  check(sent.every((b) => !b.includes('should not be used') && !b.includes('不该用这一条')), '自动生成的和中文的字幕没有发出去');

  // ───────────────────────── 四个视图 ─────────────────────────
  console.log('\n[学习包：完成——概览、章节、双语、词汇；点了跳回原片]');
  const english = (await panel.locator('.study-en').allTextContents()).join(' ');
  check(english === STUDY_TEXT, `双语里的英文和字幕一个字符不差（大模型改过的大小写和 it is 没有混进来）：${english.length} / ${STUDY_TEXT.length}`);
  check((await panel.locator('.study-zh').count()) === STUDY_SENTENCES && (await panel.locator('.study-gap').count()) === 0, '每一句都有中文');
  check((await panel.locator('.study-speaker', { hasText: '（？）' }).count()) > 0, '拿不准的说话人带问号');
  check((await panel.locator('.study-en mark').allTextContents()).includes('get across to people'), '重点词在原句里高亮');
  await panel.getByTestId('study-zh').uncheck();
  check((await panel.locator('.study-zh').count()) === 0 && (await panel.locator('.study-en').count()) === STUDY_SENTENCES, '中文一键隐藏，英文还在');
  await panel.getByTestId('study-zh').check();
  await watch.evaluate(() => {
    const v = document.querySelector('video');
    if (v) v.currentTime = 81;
  });
  await panel.locator('.study-row.now', { hasText: 'Reason number 51 ' }).waitFor({ timeout: 8000 });
  check(true, '跟着播放位置标出正在说的那一句');
  await panel.screenshot({ path: join(shots, '97-study-bilingual.png') });
  await panel.getByTestId('study-tab-chapters').click();
  const chapters = panel.getByTestId('study-chapter');
  check((await chapters.count()) === 3 && ((await chapters.nth(1).textContent()) ?? '').includes('Chapter title 2') && ((await chapters.nth(1).textContent()) ?? '').includes('第 2 章标题') && ((await chapters.nth(1).textContent()) ?? '').includes('What is the point of part 2?'), `章节：中英标题、时间、主旨、复述问题：${await chapters.nth(1).textContent()}`);
  await chapters.nth(0).getByTestId('study-time').click();
  await watch.waitForFunction(() => (document.querySelector('video')?.currentTime ?? 99) < 0.05, undefined, { timeout: 5000 });
  check(true, '点章节：跳到这一章的开头');
  await panel.screenshot({ path: join(shots, '98-study-chapters.png'), fullPage: true });
  await panel.getByTestId('study-tab-vocab').click();
  const terms = await panel.getByTestId('study-term').allTextContents();
  check(terms.filter((x) => x.startsWith('profound')).length === 1 && terms.filter((x) => x.startsWith('get across to people')).length === 1, `各段都交来的词只留一个：共 ${terms.length} 个`);
  check(!terms.some((x) => x.includes('not in the captions')), '字幕里找不到的词不收');
  check(terms.some((x) => x.includes('/prəˈfaʊnd/') && x.includes('约 C1') && x.includes('深刻的、影响深远的') && x.includes('Reason number')), '词汇带音标、词性、估计的等级、语境义和原句');
  const profound = panel.getByTestId('study-term').filter({ hasText: '深刻的' });
  await profound.getByTestId('study-time').click();
  await watch.waitForFunction(() => {
    const now = document.querySelector('video')?.currentTime ?? 0;
    return now > 0.5 && now < 1.6;
  }, undefined, { timeout: 5000 });
  check(true, '点词汇：跳到说到它的那一刻');

  // ───────────────────────── 存术语、导出 ─────────────────────────
  console.log('\n[学习包：词汇逐个确认才存进术语表；整包导出 Markdown]');
  const glossary = async () => Object.keys((await stored('xGlossary'))?.items ?? {});
  const had = await glossary();
  await profound.getByTestId('study-save').click();
  check((await profound.getByTestId('study-save-form').locator('input').nth(1).inputValue()) === '深刻的' && (await glossary()).length === had.length, '先打开小表单、填好第一个说法；没确认就没存');
  await profound.getByTestId('study-save-ok').click();
  await profound.getByTestId('study-saved').waitFor({ timeout: 5000 });
  const now = await glossary();
  check(now.length === had.length + 1 && now.includes('zh|profound'), `确认后只多了这一个：${now.filter((k) => !had.includes(k)).join('、')}`);
  await panel.screenshot({ path: join(shots, '99-study-vocab.png'), fullPage: true });
  const [dl] = await Promise.all([panel.waitForEvent('download'), panel.getByTestId('study-export').click()]);
  const md = readFileSync(await dl.path(), 'utf8');
  check(dl.suggestedFilename() === `${STUDY_VIDEO.title} 学习包.md`, `导出的文件名：${dl.suggestedFilename()}`);
  check(md.includes('## 概览') && md.includes('### 2. Chapter title 2 / 第 2 章标题') && md.includes('Reason number 200 is that') && md.includes('## 词汇与表达') && md.includes(`watch?v=${id}&t=0s`) && md.includes('生成或估计'), `Markdown 里四部分都有，时间能点回原片（${md.length} 字）`);

  // ───────────────────────── 再打开 ─────────────────────────
  console.log('\n[学习包：关掉再打开同一个视频——直接用本机存的，不再调用大模型]');
  const total = calls().length;
  const taken = captions().length;
  await watch.close();
  const many = manyPacks(60, 5);
  const studyIndex = await stored('studyIndex');
  await sw.evaluate((x) => /** @type {any} */ (globalThis).chrome.storage.local.set(x), { ...many.packs, studyIndex: { ...studyIndex, ...many.index } });
  await panel.reload();
  await catchOpens();
  await panel.getByRole('tab', { name: '字幕' }).click();
  const nowhere = await context.newPage();
  await nowhere.bringToFront();

  console.log('\n[历史学习包：66 个、每个两百多 KB——照样列得出来、翻得动、搜得到；点开直接用本机存的]');
  const since = Date.now();
  // 侧边栏有没有被堵住：每一帧之间最长隔了多久
  const frames = panel.evaluate(async () => {
    let worst = 0;
    let last = performance.now();
    while (!document.querySelector('[data-testid=study-history-total]')?.textContent?.startsWith('共')) {
      await new Promise((r) => setTimeout(r, 0));
      worst = Math.max(worst, performance.now() - last);
      last = performance.now();
    }
    return Math.round(worst);
  });
  await panel.getByTestId('subs-mode-study').click();
  await panel.getByTestId('study-history-total').filter({ hasText: '共 66 个' }).waitFor({ timeout: 30_000 });
  const took = Date.now() - since;
  const jam = await frames;
  check((await rows.count()) === 20 && took < 15_000 && jam < 1500, `先列 20 个，全部读完用了 ${took} 毫秒，中间最长卡了 ${jam} 毫秒`);
  check((await rows.first().getAttribute('data-video-id')) === id, '最近做的排最前');
  await panel.getByTestId('study-history-more').click();
  check((await rows.count()) === 40 && (await text('study-history-more')).includes('还有 26 个'), `再显示 20 个：${await text('study-history-more')}`);
  const search = panel.getByTestId('study-history-search');
  await search.fill('number 64');
  check((await rows.count()) === 1 && ((await rows.first().textContent()) ?? '').includes('没做完 · 1/2 段') && (await text('study-history-found')) === '找到 1 个', '按标题找：没显示出来的也找得到');
  await search.fill('odd channel');
  check((await text('study-history-found')) === '找到 32 个' && (await rows.count()) === 20, `按频道找，不分大小写：${await text('study-history-found')}`);
  await search.fill('没有这个');
  check((await rows.count()) === 0 && (await text('study-history-found')).includes('都没有「没有这个」'), `找不到就直说：${await text('study-history-found')}`);
  await search.fill('mock economist');
  const mine = (await rowOf(id).textContent()) ?? '';
  const made = new Date((await stored(`studyPack:${id}`)).createdAt).toLocaleDateString('zh-CN');
  check((await rows.count()) === 1 && [STUDY_VIDEO.title, STUDY_VIDEO.author, '5:30', `${made} 生成`, `词汇 ${terms.length}`, '已缓存在本机', '仅在本机'].every((x) => mine.includes(x)), `一条里有标题、频道、时长、生成日期、词汇数、状态：${mine}`);
  await panel.screenshot({ path: join(shots, '97-study-history.png'), fullPage: true });
  const again = await openRow(id);
  await state('已缓存在本机');
  check((await opened()).join() === `https://www.youtube.com/watch?v=${id}` && (await panel.getByTestId('study-tab-overview').isVisible()), '点开：新标签页是那个视频，学习包直接出现');

  console.log('\n[历史学习包：当前视频有学习包时收成一行，不挤四个视图；标明当前视频]');
  const folded = await panel.getByTestId('study-history').boundingBox();
  check((folded?.height ?? 999) < 70 && (await rows.count()) === 0 && (await text('study-history-total')) === '共 66 个', `收成一行（高 ${Math.round(folded?.height ?? 0)}），总数还在`);
  await panel.getByTestId('study-history-fold').click();
  await search.fill('');
  check((await panel.getByTestId('study-history-current').count()) === 1 && (await rowOf(id).getByTestId('study-history-current').textContent()) === '当前视频' && (await rowOf(id).count()) === 1, '展开后，正在看的这个标明「当前视频」，只有一条');
  await panel.screenshot({ path: join(shots, '98-study-history-current.png'), fullPage: true });
  const tabsNow = context.pages().length;
  await rowOf(id).getByTestId('study-history-open').click();
  await panel.waitForTimeout(500);
  check(context.pages().length === tabsNow, '点当前视频那一条不再开一个标签页');

  console.log('\n[历史学习包：删除先问一句；删了就没了，不留空条目；同步过来、内容还没到的照实写]');
  const gone = 'many0000001';
  await rowOf(gone).getByTestId('study-history-delete').click();
  check((await rowOf(gone).getByTestId('study-history-ask').textContent())?.includes('再要得重新花钱生成') === true, '先问一句，写明删了要重新花钱');
  await rowOf(gone).getByRole('button', { name: '不了' }).click();
  check((await rowOf(gone).getByTestId('study-history-ask').count()) === 0 && !!(await stored(`studyPack:${gone}`)), '「不了」：还在');
  await rowOf(gone).getByTestId('study-history-delete').click();
  await rowOf(gone).getByTestId('study-history-delete-ok').click();
  await panel.getByTestId('study-history-total').filter({ hasText: '共 65 个' }).waitFor({ timeout: 10_000 });
  check((await rowOf(gone).count()) === 0 && (await stored(`studyPack:${gone}`)) === undefined && !(gone in (await stored('studyIndex'))), '确认后：历史、内容、目录里都没有了');
  const far = 'farAway0001';
  await sw.evaluate(
    async ([ids, vid]) => {
      const { local } = /** @type {any} */ (globalThis).chrome.storage;
      await local.remove(ids);
      const { studyIndex: m } = await local.get('studyIndex');
      for (const k of /** @type {string[]} */ (ids)) delete m[k.slice('studyPack:'.length)];
      m[/** @type {string} */ (vid)] = { at: 1, rev: 'f'.repeat(32), title: 'Made in Comet', channel: 'Far Channel', createdAt: 1_767_000_000_000, model: 'm', terms: 42 };
      await local.set({ studyIndex: m });
    },
    /** @type {const} */ ([Object.keys(many.packs), far]),
  );
  await rowOf(far).waitFor({ timeout: 10_000 });
  const notHere = (await rowOf(far).textContent()) ?? '';
  check((await text('study-history-total')) === '共 2 个' && notHere.includes('内容还没下载到这里') && notHere.includes('词汇 42') && !notHere.includes('已缓存') && !notHere.includes('已同步'), `内容还没到的不当成有：${notHere}`);
  await rowOf(far).getByTestId('study-history-delete').click();
  await rowOf(far).getByTestId('study-history-delete-ok').click();
  await panel.getByTestId('study-history-total').filter({ hasText: '共 1 个' }).waitFor({ timeout: 10_000 });
  await panel.getByTestId('study-history-fold').click();
  await nowhere.close();

  console.log('\n[学习包：再打开以后照常用，不再调用大模型]');
  await panel.getByTestId('study-tab-vocab').click();
  check((await panel.getByTestId('study-term').count()) === terms.length, '词汇一个不少');
  await panel.getByTestId('study-again').click();
  check((await text('study-again-box')).includes('会再花一次钱'), '重新生成要先确认，写明会再花钱');
  await panel.waitForTimeout(1500);
  check(calls().length === total && captions().length === taken, '没有新的大模型调用，也没有再取字幕');
  check((await again.evaluate(() => /** @type {any} */ (window).__foreign.length)) === 0, '播放页面没有被改动');
  await again.close();

  // ───────────────────────── 做不了的时候 ─────────────────────────
  console.log('\n[学习包：没有英文字幕、原声不是英文、没填 Key——说清为什么、下一步怎么办]');
  const none = await open('ccNoTrack003');
  await panel.getByTestId('study-problem').filter({ hasText: '没有字幕' }).waitFor({ timeout: 15_000 });
  check((await panel.getByTestId('study-generate').count()) === 0 && (await panel.getByTestId('study-asr').isVisible()) && (await text('study-start')).includes('不会下载视频'), '没有字幕：说明原因，转写要你自己点');
  const subs = async () => /** @type {any} */ (await panel.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const [tab] = await c.tabs.query({ active: true, currentWindow: true });
    return c.tabs.sendMessage(tab.id, { type: 'tubemuse:subtitles:get-state' });
  }));
  check((await subs())?.active === false, '没点之前没有开始转写');
  await panel.screenshot({ path: join(shots, '99-study-none.png'), fullPage: true });
  await none.close();
  const korean = await open('ccMulti0001');
  await panel.getByTestId('study-problem').filter({ hasText: '韩语' }).waitFor({ timeout: 15_000 });
  check((await panel.getByTestId('study-generate').count()) === 0 && (await text('study-start')).includes('只支持英文原声'), `原声是韩语（有人工英文字幕也不做）：${await text('study-problem')}`);
  await korean.close();
  const secrets = await stored('secrets');
  await sw.evaluate((s) => /** @type {any} */ (globalThis).chrome.storage.local.set({ secrets: { ...s, anthropicApiKey: '' } }), secrets);
  const noKey = await open('ccNative0002');
  await panel.getByTestId('study-nokey').waitFor({ timeout: 15_000 });
  check((await panel.getByTestId('study-generate').isDisabled()) && (await text('study-nokey')).includes('API Key'), `没填 Key：${await text('study-nokey')}`);
  await sw.evaluate((s) => /** @type {any} */ (globalThis).chrome.storage.local.set({ secrets: s }), secrets);
  await noKey.close();
  check(calls().length === total, '这几种情况都没有调用大模型');
  await panel.getByTestId('subs-mode-show').click();
  await setBudget(settings);
  // 存进去的那个词拿掉：别的部分要数术语表
  const g = await stored('xGlossary');
  delete g.items['zh|profound'];
  await sw.evaluate((x) => /** @type {any} */ (globalThis).chrome.storage.local.set({ xGlossary: x }), { ...g, rev: g.rev + 1 });
}
