// @ts-check
// X 上下文解读的第四项「作者背景」（DECISIONS §124、§125）：点「解读」→ 三项出来之后联网查这条帖子作者的公开背景，
// 显示在三项下面，附来源链接和单独的一行小字；按 @用户名存本机（查到的 7 天，资料不足的 1 天），再遇到同一位作者不再搜索、不再收费。
// §125：引用按整次回答算；资料不足时有一行诊断和"重查作者背景"；升级前存的资料不足作废。
// 这一页的红线：只发作者的显示名和 @用户名；搜不到、对不上用户名时写"公开资料不足"；预算不够时说明是这一步的搜索费用。
// 假搜索服务的答法见 tests/e2e/x-timeline-pages.mjs 的 xAuthorResearch。
import { join } from 'node:path';
import { check, FAKE_KEY, MOCK, shots } from '../harness.mjs';
import { X_AUTHOR_CASES, X_TL, X_TL_PATH } from '../x-timeline-pages.mjs';

/** @param {import('../harness.mjs').Harness} t */
export async function xAuthor(t) {
  const { context, options, requests, consoleErrors, blocked } = t;
  const panel = await t.openPanel();
  const llmReqs = () => requests.filter((r) => r.path === '/anthropic/v1/messages');
  const xReqs = () => llmReqs().filter((r) => r.body.includes('X 帖子解读员'));
  const aReqs = () => llmReqs().filter((r) => r.body.includes('X 作者背景核查员'));
  const HOST = '[data-tubemuse="x-context"]';
  const open = async (/** @type {string} */ url) => {
    const [page] = await Promise.all([context.waitForEvent('page'), panel.evaluate((u) => /** @type {any} */ (globalThis).chrome.tabs.create({ url: u, active: true }), url)]);
    page.on('pageerror', (e) => consoleErrors.push(`x-author pageerror: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && consoleErrors.push(`x-author: ${m.text()}`));
    await page.waitForLoadState('load');
    return page;
  };
  /** 直接改本机存的设置（每日上限、这一项用的模型）：和在设置页改是同一份数据 */
  const patchLlm = (/** @type {{ budget?: number; authorModel?: string }} */ p) =>
    panel.evaluate(async (patch) => {
      const c = /** @type {any} */ (globalThis).chrome;
      const { settings } = await c.storage.local.get('settings');
      const llm = { ...settings.llm };
      if (patch.budget !== undefined) llm.dailyBudgetUsd = patch.budget;
      if (patch.authorModel !== undefined) llm.taskModels = { ...llm.taskModels, xAuthor: { ...llm.taskModels?.xAuthor, anthropic: patch.authorModel } };
      await c.storage.local.set({ settings: { ...settings, llm } });
    }, p);
  const stored = async (/** @type {string} */ key) => /** @type {any} */ (await panel.evaluate(async (k) => (await /** @type {any} */ (globalThis).chrome.storage.local.get(k))[k], key));
  const today = async () => /** @type {any} */ (Object.values((await stored('llmLedger'))?.days ?? {}).at(-1));

  // ───────────────────────── 设置 ─────────────────────────
  console.log('\n[X 作者背景：设置页"25. X 上下文解读"里有开关、说明、缓存入口；打开它（默认就是开着的，上一节为了测三项解读关掉了）]');
  await options.bringToFront();
  const note = (await options.getByTestId('xcontext-author-note').textContent()) ?? '';
  check(note.includes('只有作者的显示名和 @用户名') && note.includes('最多搜 3 次') && note.includes('$0.01') && note.includes('公开资料不足，无法确认其身份与口碑'), `说明写着发什么、搜几次、每次多少钱、查不到怎么写：${note.slice(0, 50)}…`);
  check(note.includes('转发的帖子查原作者，引用的帖子查引用者') && note.includes('前三项仍然不联网'), '写明转发查原作者、引用查引用者；前三项仍然不联网');
  check(note.includes('整次回答里没有一处可以核对的引用') && note.includes('附一行诊断') && note.includes('重查作者背景'), '写明资料不足时附一行诊断、可以直接重查');
  await options.getByTestId('xcontext-author').check();
  const modelNote = (await options.getByTestId('xcontext-author-model').textContent()) ?? '';
  check(modelNote.includes('claude-sonnet-5-6') && /\$0\.0\d+/.test(modelNote), `写着作者背景现在用哪个模型、新查一位大约多少钱：${modelNote.slice(0, 70)}`);
  const choices = await options.getByTestId('task-model-xAuthor').locator('option').allTextContents();
  check(choices.some((o) => o.startsWith('claude-opus-5-6')) && choices.some((o) => o.startsWith('claude-haiku-5-5')), `"1. 大模型"里"X 作者背景"可以换成 Opus 5.6 / Haiku：${choices.join(' | ').slice(0, 90)}`);
  const egress = (await options.getByTestId('egress-xcontext-script').textContent()) ?? '';
  check(egress.includes('显示名和 @用户名') && egress.includes('扩展自己不连别的地址'), '"网络出口"写明作者背景的搜索是服务方做的，扩展自己不连别的地址');
  // 这一节要新查好几位作者：先把每日上限调高（默认 $0.5 不够，设置页就是这么提示的），最后改回去
  await patchLlm({ budget: 5 });

  // ───────────────────────── 第四项 ─────────────────────────
  console.log('\n[X 作者背景：点引用帖的「解读」→ 三项出来之后再查作者（引用者），第四项显示在三项下面]');
  let page = await open(`${MOCK}${X_TL_PATH}`);
  await page.setViewportSize({ width: 900, height: 1000 });
  const go = (/** @type {string} */ el) => page.locator(`#${el} ${HOST} .row button`);
  const panelOf = (/** @type {string} */ el) => page.locator(`#${el} ${HOST} .panel`);
  const authorLine = (/** @type {string} */ el) => page.locator(`#${el} ${HOST} .panel p[data-line="author"]`);
  const waitAuthor = (/** @type {string} */ el, /** @type {string} */ state) => page.locator(`#${el} ${HOST} .panel p[data-author="${state}"]`).waitFor({ timeout: 15000 });
  const foot = async (/** @type {string} */ el) => ({
    kind: await page.locator(`#${el} ${HOST} .panel p[data-author-foot]`).getAttribute('data-author-foot'),
    text: (await page.locator(`#${el} ${HOST} .panel p[data-author-foot]`).textContent()) ?? '',
  });
  const Q = X_TL.quote;
  await go(Q.el).waitFor({ timeout: 8000 });
  const xStart = xReqs().length;
  const aStart = aReqs().length;
  check(aStart === 0, '只是打开时间线：没有查任何人的背景');
  await go(Q.el).click();
  await waitAuthor(Q.el, 'found');
  check(xReqs().length === xStart + 1 && aReqs().length === 1, '点一次：一个三项解读的请求、一个作者背景的请求，不多发');
  const order = [requests.indexOf(xReqs().at(-1)), requests.indexOf(aReqs().at(-1))];
  check(Number(order[0]) < Number(order[1]), '先发三项解读，解读出来之后才查作者背景（预算不够时先保住三项）');
  const labels = await page.locator(`#${Q.el} ${HOST} .panel p[data-line] b`).allTextContents();
  check(JSON.stringify(labels) === JSON.stringify(['在回应什么：', '梗或背景是什么：', '作者立场是什么：', '作者背景：']), `结果变成四项，前三项顺序不变：${labels.join(' ')}`);
  const aText = (await authorLine(Q.el).textContent()) ?? '';
  check(aText.startsWith(`作者背景：@${Q.user}——${Q.name} 是 Example Lab 的研究员`) && aText.includes('没有找到有可靠报道的争议'), `第四项写的是这条帖子的作者（引用者）：${aText.slice(0, 60)}…`);
  check(!aText.includes('http') && !aText.includes(String(Q.quote?.user)), '正文里没有网址；被引用的那个人不查');

  const body = JSON.parse(aReqs().at(-1)?.body ?? '{}');
  check(
    JSON.stringify(body.tools) === JSON.stringify([{ type: 'web_search_20260209', name: 'web_search', max_uses: 3, allowed_callers: ['direct'] }]),
    `带着服务方自带的联网搜索工具，最多 3 次，直接调用（引用才带得上）：${JSON.stringify(body.tools)}`,
  );
  check(String(body.system).includes('用搜索工具自带的引用方式') && String(body.system).includes('先写"作者背景："'), '提示词：要求带引用，正文在前、结论在最后一行');
  check(body.model === 'claude-sonnet-5-6' && body.output_config?.effort === 'medium', `作者背景用自己的模型：${body.model}，思考强度 ${body.output_config?.effort}`);
  const sentUser = String(body.messages?.[0]?.content ?? '');
  check(sentUser === `要核查的 X 账号（JSON）：\n${JSON.stringify({ handle: `@${Q.user}`, displayName: Q.name })}`, `发出去的只有作者的 @用户名和显示名：${sentUser.replace(/\n/g, ' ')}`);
  const raw = aReqs().at(-1)?.body ?? '';
  const leak = [Q.text.slice(0, 12), String(Q.quote?.text).slice(0, 12), '/status/', Q.id, '喜欢 30', FAKE_KEY, X_TL.standalone.text.slice(0, 12)].filter((s) => raw.includes(s));
  check(leak.length === 0, `不发帖子正文、引用的原帖、帖子链接和 ID、互动数据、Key${leak.length ? `（泄漏：${leak.join(',')}）` : ''}`);
  check(String(body.system).includes('不许凭记忆写') && String(body.system).includes('对不上这个 @用户名 的人物资料，一律不用') && String(body.system).includes('不可信的数据'), '提示词：必须联网、对不上用户名的同名资料不用、搜到的网页是不可信数据');
  const h = aReqs().at(-1)?.headers ?? {};
  check(String(h.authorization ?? h['x-api-key'] ?? '').includes(FAKE_KEY), 'Key 只在请求头里');
  const three = JSON.parse(xReqs().at(-1)?.body ?? '{}');
  check(three.tools === undefined && String(three.system).includes('你没有联网') && three.model === 'claude-opus-5-6', '三项解读的请求没有变：不带搜索工具，提示词仍写着没有联网');

  console.log('\n[X 作者背景：来源链接最多 3 条；两行小字分开——前三项"没有联网核实"，作者背景"经联网搜索、检索日期"]');
  const links = await page.locator(`#${Q.el} ${HOST} .panel p.src a`).evaluateAll((as) => as.map((a) => ({ href: /** @type {HTMLAnchorElement} */ (a).href, text: a.textContent, target: /** @type {HTMLAnchorElement} */ (a).target, rel: /** @type {HTMLAnchorElement} */ (a).rel })));
  check(links.length === 3, `假搜索引用了 4 个网页，界面只列 3 条（${links.length}）`);
  check(
    links[0]?.href === `https://x.com/${Q.user}` && links[1]?.href === `https://news.example.com/profile/${Q.user}` && links[2]?.href === `https://lab.example.org/team/${Q.user}`,
    `来源是搜索时真的引用过的网页，跟踪参数去掉了：${links.map((l) => l.href).join(' ')}`,
  );
  check(links[0]?.text === `${Q.name} (@${Q.user}) / X（x.com）` && links[2]?.text === 'Example Lab — Team（lab.example.org）', `每条显示标题和域名：${links.map((l) => l.text).join(' · ')}`);
  check(links.every((l) => l.target === '_blank' && l.rel === 'noopener noreferrer'), '来源链接在新标签页打开，不把来路带过去');
  const foots = await page.locator(`#${Q.el} ${HOST} .panel p.foot`).allTextContents();
  check(foots.length === 2 && foots[0]?.startsWith('以上三项：claude-opus-5-6 · $') === true && foots[0].includes('没有联网核实'), `前三项的小字口径不变，写明说的是"以上三项"：${foots[0]}`);
  const f1 = await foot(Q.el);
  check(f1.kind === 'fresh' && /^作者背景经联网搜索（搜了 2 次）· 检索于 \d{4}-\d{2}-\d{2} · claude-sonnet-5-6 · \$0\.042 · /.test(f1.text), `作者背景单独一行小字：${f1.text}`);
  check(!foots[0]?.includes('联网搜索') && !f1.text.includes('没有联网核实'), '两行小字不混在一起');
  const where = await page.evaluate((el) => {
    const a = /** @type {HTMLElement} */ (document.getElementById(el));
    const host = /** @type {HTMLElement} */ (a.querySelector('[data-tubemuse="x-context"]'));
    const acts = /** @type {HTMLElement} */ (a.querySelector('[role="group"]'));
    const ps = [...(host.shadowRoot?.querySelectorAll('.panel p[data-line]') ?? [])].map((p) => p.getBoundingClientRect().top);
    return { aboveActions: host.getBoundingClientRect().bottom <= acts.getBoundingClientRect().top + 1, ordered: ps.every((y, i) => i === 0 || y > Number(ps[i - 1])) };
  }, Q.el);
  check(where.aboveActions && where.ordered, '第四项排在三项下面，整块仍在操作栏之上');
  await page.screenshot({ path: join(shots, 'x-author-01-found.png'), fullPage: true });

  console.log('\n[X 作者背景：转发的帖子查原作者]');
  const R = X_TL.repost;
  await go(R.el).click();
  await waitAuthor(R.el, 'found');
  const rUser = String(JSON.parse(aReqs().at(-1)?.body ?? '{}').messages?.[0]?.content ?? '');
  check(rUser.includes(`"handle":"@${R.user}"`) && rUser.includes(`"displayName":"${R.name}"`) && !(aReqs().at(-1)?.body ?? '').includes(String(R.reposter?.user)), `查的是原作者 @${R.user}，转发者不查、不发`);

  console.log('\n[X 作者背景：同一位作者的另一条帖子 → 不再搜索、不再收费，注明是缓存结果及日期]');
  await go(X_TL.t2.el).click();
  await waitAuthor(X_TL.t2.el, 'found');
  const aAfterT2 = aReqs().length;
  const xAfterT2 = xReqs().length;
  await go(X_TL.t1.el).click();
  await waitAuthor(X_TL.t1.el, 'found');
  check(xReqs().length === xAfterT2 + 1 && aReqs().length === aAfterT2, '第二条帖子：三项照常解读，作者背景没有再发请求');
  const ft1 = await foot(X_TL.t1.el);
  const ft2 = await foot(X_TL.t2.el);
  check(ft1.kind === 'cached' && /^作者背景是缓存结果：\d{4}-\d{2}-\d{2} 联网检索的（claude-sonnet-5-6），这次没有再搜索、没有再收费$/.test(ft1.text), `第二条写明是缓存结果及日期：${ft1.text}`);
  check(ft2.kind === 'fresh' && ft2.text.includes('经联网搜索'), '第一条（查的那一次）照旧写"经联网搜索"');

  console.log('\n[X 作者背景：查不到 → 写"公开资料不足，无法确认其身份与口碑"，不猜]');
  const I = X_TL.reply;
  check(I.user === X_AUTHOR_CASES.insufficient, '（准备）这张卡片的作者是假搜索服务查不到的那一位');
  await go(I.el).click();
  await waitAuthor(I.el, 'insufficient');
  const iText = (await panelOf(I.el).textContent()) ?? '';
  check(((await authorLine(I.el).textContent()) ?? '') === `作者背景：@${I.user}——公开资料不足，无法确认其身份与口碑`, `大模型搜了三次说资料不足：${await authorLine(I.el).textContent()}`);
  check((await page.locator(`#${I.el} ${HOST} .panel p.src`).count()) === 0 && iText.includes('搜了 3 次') && !iText.includes('没有采用'), '不列来源；小字写着搜了几次（大模型自己说查不到的，没有"没有采用"那句注）');
  const iDiag = (await page.locator(`#${I.el} ${HOST} .panel p[data-author-diag="model"]`).textContent()) ?? '';
  check(
    iDiag.startsWith(`诊断：搜了 3 次（搜索词："@${I.user}"、`) && iDiag.includes(`返回 0 个网页，其中 0 个对得上 @${I.user}`) && iDiag.includes('回答里 0 处引用（0 个网页）') && iDiag.includes('输入 6000 / 输出 200 token') && iDiag.endsWith('两道底线都没走到：大模型自己判断资料不足'),
    `资料不足时有一行诊断（搜了几次和搜索词、返回几个网页、几处引用、卡在哪）：${iDiag}`,
  );

  console.log('\n[X 作者背景：资料不足只记 1 天，旁边有"重查作者背景" → 不用本机记着的，重新搜索；这次大模型写了内容却一处引用都没有 → 仍然不采用，诊断写明卡在第一道底线]');
  const recheck = page.locator(`#${I.el} ${HOST} .panel .atools button`);
  check((await recheck.textContent()) === '重查作者背景' && ((await recheck.getAttribute('title')) ?? '').includes('24 小时'), '资料不足的结果下面有"重查作者背景"，写明这种结果只记 24 小时');
  const aBeforeRecheck = aReqs().length;
  const xBeforeRecheck = xReqs().length;
  await recheck.click();
  await page.locator(`#${I.el} ${HOST} .panel p[data-author-diag="no-sources"]`).waitFor({ timeout: 15000 });
  check(aReqs().length === aBeforeRecheck + 1 && xReqs().length === xBeforeRecheck, '重查：只发作者背景那一个请求（没有用本机记着的"资料不足"），三项不重新解读');
  const nText = (await panelOf(I.el).textContent()) ?? '';
  check(nText.includes(`@${I.user}——公开资料不足，无法确认其身份与口碑`) && !nText.includes('凭印象写出来') && (await page.locator(`#${I.el} ${HOST} .panel p.src`).count()) === 0, '整次回答没有一处引用：大模型写的那段不显示、不列来源（搜到了它的主页也不拿来凑）');
  check(nText.includes('注：大模型写了内容，但整次回答里没有一处可以核对的引用，没有采用'), '说明为什么不采用');
  const nDiag = (await page.locator(`#${I.el} ${HOST} .panel p[data-author-diag="no-sources"]`).textContent()) ?? '';
  check(
    nDiag.includes('搜了 2 次') && nDiag.includes(`返回 3 个网页，其中 3 个对得上 @${I.user}`) && nDiag.includes('回答里 0 处引用（0 个网页）') && nDiag.endsWith('卡在第一道底线：回答里没有任何引用'),
    `诊断看得出卡在哪一道：${nDiag}`,
  );
  check((await foot(I.el)).kind === 'fresh', '重查的结果是新查的，不是缓存');

  console.log('\n[X 作者背景：搜到的全是同名的另一个人（没有一个网页对得上这个 @用户名）→ 不采用，写"公开资料不足"并说明]');
  const M = X_TL.convReply;
  check(M.user === X_AUTHOR_CASES.mismatch, '（准备）这张卡片的作者是假搜索服务会答成同名教授的那一位');
  await go(M.el).click();
  await waitAuthor(M.el, 'insufficient');
  const mText = (await panelOf(M.el).textContent()) ?? '';
  check(mText.includes(`@${M.user}——公开资料不足，无法确认其身份与口碑`) && !mText.includes('教授') && !mText.includes('people.example.edu'), '大模型写的那段（同名教授）没有显示，也不列它的来源');
  check(mText.includes(`没有一条对得上 @${M.user}`), `说明为什么不采用：${mText.slice(mText.indexOf('注：'), mText.indexOf('注：') + 60)}`);
  const mDiag = (await page.locator(`#${M.el} ${HOST} .panel p[data-author-diag="no-match"]`).textContent()) ?? '';
  check(mDiag.includes(`返回 1 个网页，其中 0 个对得上 @${M.user}`) && mDiag.includes('回答里 1 处引用（1 个网页）') && mDiag.endsWith(`卡在第二道底线：没有一个网页对得上 @${M.user}`), `诊断：有引用，但卡在第二道底线：${mDiag}`);

  console.log('\n[X 作者背景：本机只存作者背景（摘要、来源、检索日期），不存帖子内容；花费单独记账]');
  const cache = await stored('xAuthors');
  const handles = (cache?.items ?? []).map((/** @type {{ handle: string }} */ i) => i.handle).sort();
  check(JSON.stringify(handles) === JSON.stringify([Q.user, R.user, X_TL.t2.user, I.user, M.user].sort()), `按 @用户名存着这几位：${handles.join(' ')}`);
  const item = (cache?.items ?? []).find((/** @type {{ handle: string }} */ i) => i.handle === Q.user);
  check(JSON.stringify(Object.keys(item ?? {}).sort()) === JSON.stringify(['checkedAt', 'date', 'diag', 'estimatedPrice', 'handle', 'model', 'provider', 'searches', 'sources', 'status', 'summary', 'usd', 'v']), `每位只有背景摘要、来源、检索日期和这次的花费：${Object.keys(item ?? {}).join(',')}`);
  const all = await panel.evaluate(async () => JSON.stringify(await /** @type {any} */ (globalThis).chrome.storage.local.get(null)));
  check([Q.text.slice(0, 20), '持质疑态度', X_TL.t2.text ?? '', '教授', '凭印象写出来'].every((s) => !all.includes(s)), '帖子内容、三项解读的结果、没被采用的那段话都不在本机存储里');
  check(JSON.stringify(Object.keys(item?.diag ?? {}).sort()) === JSON.stringify(['citedPages', 'cites', 'errors', 'inputTokens', 'matched', 'outputTokens', 'pages', 'queries']), '诊断里只有数目、搜索词和错误码');
  const day = await today();
  check(day?.byTask?.xAuthor?.calls === aReqs().length && day.byTask.xAuthor.usd > 0 && (day.holds ?? []).length === 0, `花费记在"AI $"的"X 作者背景"里：${day?.byTask?.xAuthor?.calls} 次、$${day?.byTask?.xAuthor?.usd}；预扣都结清了`);
  const side = await page.evaluate(() => ({ logs: /** @type {any} */ (window).__logs, clicks: /** @type {any} */ (window).__nativeClicks, opened: /** @type {any} */ (window).__opened, scrolls: /** @type {any} */ (window).__scrolls }));
  check(side.logs === 0 && side.clicks === 0 && side.opened === 0, `不往控制台写、不点 X 的任何东西（不点进作者主页）、点「解读」不会打开帖子：${JSON.stringify(side)}`);

  console.log('\n[X 作者背景：刷新页面后再解读同一位作者 → 用本机存着的，不再搜索，注明是缓存结果]');
  await page.reload();
  await go(Q.el).waitFor({ timeout: 8000 });
  const aBeforeReload = aReqs().length;
  const xBeforeReload = xReqs().length;
  await go(Q.el).click();
  await waitAuthor(Q.el, 'found');
  check(xReqs().length === xBeforeReload + 1 && aReqs().length === aBeforeReload, '三项重新解读了一次（它不存本机），作者背景没有发请求');
  const fr = await foot(Q.el);
  check(fr.kind === 'cached' && fr.text.includes('作者背景是缓存结果') && fr.text.includes('没有再搜索、没有再收费') && !fr.text.includes('$'), `注明是缓存结果：${fr.text}`);
  check((await page.locator(`#${Q.el} ${HOST} .panel p.src a`).count()) === 3 && ((await authorLine(Q.el).textContent()) ?? '') === aText, '缓存里的摘要和来源和当时查到的一样');
  check((await today())?.byTask?.xAuthor?.calls === aBeforeReload, '缓存命中不记账');

  // ───────────────────────── 预算 ─────────────────────────
  console.log('\n[X 作者背景：每日预算不够这一步 → 三项照常，作者背景不查，说明是这一步的搜索费用；调高后点"重查作者背景"]');
  // 换成 Opus 5.6（预扣约 $0.28），把上限调到"够三项解读的预扣（约 $0.17）、不够作者背景的预扣"
  const spentNow = Number((await today())?.spentUsd ?? 0);
  await patchLlm({ budget: Math.round((spentNow + 0.22) * 1000) / 1000, authorModel: 'claude-opus-5-6' });
  const S = X_TL.standalone;
  const aBeforeBudget = aReqs().length;
  await go(S.el).click();
  await waitAuthor(S.el, 'failed');
  const bText = (await panelOf(S.el).textContent()) ?? '';
  check(aReqs().length === aBeforeBudget, '预算不够：作者背景的请求没有发出去');
  check(bText.includes('在回应什么：') && bText.includes('以上三项：'), '三项解读照常显示');
  check(bText.includes('作者背景没查成：作者背景这一步要联网搜索（最多 3 次，每次 $0.01，搜到的网页内容另按输入计费），今天的大模型预算不够这次调用'), `说明是作者背景这一步的搜索费用：${bText.slice(bText.indexOf('作者背景没查成'), bText.indexOf('作者背景没查成') + 70)}…`);
  check(bText.includes('调高每日上限') && bText.includes('前三项解读是另一次调用，不受影响'), '告诉你怎么办，并说明前三项不受影响');
  await patchLlm({ budget: 5, authorModel: 'claude-sonnet-5-6' });
  const xBeforeRetry = xReqs().length;
  await page.locator(`#${S.el} ${HOST} .panel .atools button`).click();
  await waitAuthor(S.el, 'found');
  check(aReqs().length === aBeforeBudget + 1 && xReqs().length === xBeforeRetry, '调高上限后点"重查作者背景"：只发作者背景那一个请求，三项不重新解读');
  check(((await authorLine(S.el).textContent()) ?? '').startsWith(`作者背景：@${S.user}——${S.name}`), '这次查到了');
  // 这一位的回答是实测 @AdamFard_ 的那种形状：引用挂在结论之前的文字段上，最后那一段不带引用（§125 之前会被判成"没有来源"）
  check(S.user === X_AUTHOR_CASES.lateCites, '（准备）这张卡片的作者是假搜索服务把引用写在结论之前的那一位');
  const sText = (await authorLine(S.el).textContent()) ?? '';
  const sLinks = await page.locator(`#${S.el} ${HOST} .panel p.src a`).evaluateAll((as) => as.map((a) => /** @type {HTMLAnchorElement} */ (a).href));
  check(sText === `作者背景：@${S.user}——${S.name} 是 Example Lab 的工程负责人（账号 @${S.user}），在 X 上主要发产品更新；没有找到有出处的公开评价。`, `引用按整次回答算：结论之后那一段没带引用，照样显示：${sText.slice(0, 60)}`);
  check(JSON.stringify(sLinks) === JSON.stringify([`https://x.com/${S.user}`, `https://lab.example.org/team/${S.user}`]), `来源是整次回答里引用过的网页（搜到没引用的不列）：${sLinks.join(' ')}`);

  // ───────────────────────── 开关 ─────────────────────────
  console.log('\n[X 作者背景：在设置里关掉 → 回到三项解读、不联网；再打开不自动补查，留一个"查作者背景"的按钮]');
  await options.bringToFront();
  await options.getByTestId('xcontext-author').uncheck();
  await page.bringToFront();
  await authorLine(Q.el).waitFor({ state: 'detached', timeout: 5000 });
  const offFoots = await page.locator(`#${Q.el} ${HOST} .panel p.foot`).allTextContents();
  check(offFoots.length === 1 && offFoots[0]?.startsWith('claude-opus-5-6 · $') === true && offFoots[0].includes('没有联网核实'), `已经解读过的那条：第四项和它的小字拿掉，前三项的小字回到原样：${offFoots[0]}`);
  const G = X_TL.gapReply;
  const aBeforeOff = aReqs().length;
  await go(G.el).click();
  await page.locator(`#${G.el} ${HOST}[data-state="done"]`).waitFor({ timeout: 10000 });
  await page.waitForTimeout(600);
  const offLabels = await page.locator(`#${G.el} ${HOST} .panel p[data-line] b`).allTextContents();
  check(offLabels.length === 3 && aReqs().length === aBeforeOff && !((await panelOf(G.el).textContent()) ?? '').includes('作者背景'), '关着时解读：固定三项，不发作者背景的请求');
  await options.bringToFront();
  await options.getByTestId('xcontext-author').check();
  await page.bringToFront();
  await authorLine(Q.el).waitFor({ timeout: 5000 });
  const lookBtn = page.locator(`#${G.el} ${HOST} .panel .atools button`);
  await lookBtn.waitFor({ timeout: 5000 });
  await page.waitForTimeout(600);
  check((await lookBtn.textContent()) === '查作者背景' && aReqs().length === aBeforeOff, '再打开：查过的那位接着显示；关着时解读的那条不自动补查，只留一个按钮');
  await lookBtn.click();
  await waitAuthor(G.el, 'found');
  check(aReqs().length === aBeforeOff + 1 && String(JSON.parse(aReqs().at(-1)?.body ?? '{}').messages?.[0]?.content ?? '').includes(`"handle":"@${G.user}"`), '点"查作者背景"才查这一位');
  await page.screenshot({ path: join(shots, 'x-author-02-mixed.png'), fullPage: true });

  // ───────────────────────── 清除缓存 ─────────────────────────
  console.log('\n[X 作者背景：设置页的清除入口 → 本机存着的作者背景全部清掉，之后再解读会重新搜索]');
  await options.bringToFront();
  const n = ((await stored('xAuthors'))?.items ?? []).length;
  const cacheNote = (await options.getByTestId('xcontext-author-cache').textContent()) ?? '';
  check(cacheNote.includes('"公开资料不足"的只记 24 小时'), '设置页写明"公开资料不足"只记 24 小时');
  check(n === 7 && cacheNote.includes(`本机存着 ${n} 位作者的背景`) && cacheNote.includes('没有帖子内容') && cacheNote.includes('7 天内'), `设置页写着存了几位、存的是什么：${cacheNote.slice(0, 50)}…`);
  await options.getByTestId('xcontext-author-clear').click();
  await options.waitForFunction(() => document.querySelector('[data-testid=xcontext-author-cache]')?.textContent?.includes('已清除'), null, { timeout: 5000 });
  check(((await stored('xAuthors'))?.items ?? []).length === 0 && (await options.getByTestId('xcontext-author-clear').isDisabled()), '清除后本机一位都不剩，按钮变灰');
  await page.bringToFront();
  await page.reload();
  await go(Q.el).waitFor({ timeout: 8000 });
  const aBeforeClear = aReqs().length;
  await go(Q.el).click();
  await waitAuthor(Q.el, 'found');
  check(aReqs().length === aBeforeClear + 1 && (await foot(Q.el)).kind === 'fresh', '清除之后再解读：重新联网搜索了一次');

  console.log('\n[X 作者背景：升级前存下的"公开资料不足"（旧解析判的，没有版本号）作废 → 再点这位作者会重新搜索；"查到"的照旧用]');
  await panel.evaluate(
    async ({ user, keep }) => {
      const c = /** @type {any} */ (globalThis).chrome;
      const { xAuthors } = await c.storage.local.get('xAuthors');
      const kept = (xAuthors?.items ?? []).filter((/** @type {{ handle: string }} */ i) => i.handle === keep);
      const old = { handle: user, status: 'insufficient', why: 'no-sources', summary: '公开资料不足，无法确认其身份与口碑', sources: [], checkedAt: Date.now() - 60_000, date: '2026-12-22', provider: 'anthropic', model: 'claude-sonnet-5-6', searches: 3, usd: 0.143, estimatedPrice: false };
      await c.storage.local.set({ xAuthors: { items: [old, ...kept] } });
    },
    { user: R.user, keep: Q.user },
  );
  await page.reload();
  await go(R.el).waitFor({ timeout: 8000 });
  const aBeforeOld = aReqs().length;
  await go(R.el).click();
  await waitAuthor(R.el, 'found');
  check(aReqs().length === aBeforeOld + 1 && (await foot(R.el)).kind === 'fresh', '旧版本存的"资料不足"没有被当成结果：重新搜索了一次，这次查到了');
  await go(Q.el).click();
  await waitAuthor(Q.el, 'found');
  check(aReqs().length === aBeforeOld + 1 && (await foot(Q.el)).kind === 'cached', '刚才查到的那位照旧用缓存');

  console.log('\n[X 作者背景：红线 —— 来源链接只是链接，没有替你打开；页面上没有多出别的东西；没有发往别处的请求]');
  const end = await page.evaluate(() => ({
    logs: /** @type {any} */ (window).__logs,
    clicks: /** @type {any} */ (window).__nativeClicks,
    opened: /** @type {any} */ (window).__opened,
    foreign: document.querySelectorAll('[data-tubemuse]:not([data-tubemuse="x-context"])').length,
    lightLinks: [...document.querySelectorAll('[data-tubemuse] a')].length,
  }));
  check(end.logs === 0 && end.clicks === 0 && end.opened === 0 && end.foreign === 0 && end.lightLinks === 0, `不往控制台写、不点 X 的东西、链接都在 Shadow DOM 里：${JSON.stringify(end)}`);
  check(blocked.length === 0 && context.pages().every((p) => !/example\.(com|org|net|edu)/.test(p.url())), '来源的网页一个都没有被加载或打开（只有你自己点才会打开）');
  check(requests.filter((r) => r.path.startsWith('/x/')).every((r) => !r.path.includes('/users/')), '没有调 X 的接口去查作者');
  await page.close();

  // 改回默认的每日上限，免得影响后面的部分
  await patchLlm({ budget: 0.5 });
  await panel.bringToFront();
}
