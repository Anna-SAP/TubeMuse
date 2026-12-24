// @ts-check
// X 上下文解读（DECISIONS §118）：仿 X 首页时间线（tests/e2e/x-timeline-pages.mjs）上的类型徽章、手动解读、串帖提示，
// 以及这一页的红线（只读：不点 X 的任何东西、不滚动、不往控制台写；不点「解读」就一个字都不发；抓不到结构时什么都不显示）。
import { join } from 'node:path';
import { check, FAKE_KEY, MOCK, shots } from '../harness.mjs';
import { X_POST_PATHS } from '../x-post-pages.mjs';
import { X_TL, X_TL_ALT, X_TL_ALT_PATH, X_TL_APPENDED, X_TL_BARE, X_TL_BARE_PATH, X_TL_CONV, X_TL_CONV_PATH, X_TL_CONV_REUSED, X_TL_NESTED, X_TL_NESTED_PATH, X_PEEK_ORIGIN, X_TL_PATH } from '../x-timeline-pages.mjs';

/** @param {import('../harness.mjs').Harness} t */
export async function xContext(t) {
  const { context, options, requests, consoleErrors } = t;
  const panel = await t.openPanel();
  const llmReqs = () => requests.filter((r) => r.path === '/anthropic/v1/messages');
  const xReqs = () => llmReqs().filter((r) => r.body.includes('X 帖子解读员'));
  const open = async (/** @type {string} */ url) => {
    const [page] = await Promise.all([context.waitForEvent('page'), panel.evaluate((u) => /** @type {any} */ (globalThis).chrome.tabs.create({ url: u, active: true }), url)]);
    page.on('pageerror', (e) => consoleErrors.push(`x-context pageerror: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && consoleErrors.push(`x-context: ${m.text()}`));
    await page.waitForLoadState('load');
    return page;
  };
  const HOST = '[data-tubemuse="x-context"]';

  // ───────────────────────── 设置 ─────────────────────────
  console.log('\n[X 上下文解读：设置页有这一节，默认开着；网络出口不因此变化]');
  const section = (await options.locator('#xcontext').textContent()) ?? '';
  check(section.includes('25. X 上下文解读') && (await options.getByTestId('xcontext-enabled').isChecked()), '设置页"25. X 上下文解读"：默认开着');
  const egress = (await options.locator('#egress').textContent()) ?? '';
  check(((await options.getByTestId('egress-xcontext-script').textContent()) ?? '').includes('除此之外它自己不发任何网络请求'), '"网络出口"写明 X 时间线上的脚本除了悬停预览那一种，不发任何网络请求');
  check(!/https:\/\/(x|twitter)\.com/.test(egress.replace(/api\.(x|twitter)\.com/g, '')), '"网络出口"里没有 x.com 网页（只有 X 官方 API）');

  console.log('\n[X 上下文解读（DECISIONS §123）：这一项有自己的模型——默认 claude-opus-5-6，设置页看得出、改得了；每日上限可能不够时写明可以调高]');
  check((await options.getByTestId('tier-xContext').inputValue()) === 'dedicated' && (await options.getByTestId('task-model-xContext').inputValue()) === 'claude-opus-5-6', '"1. 大模型"里"X 帖子解读"用专用模型，默认 claude-opus-5-6');
  const xChoices = await options.getByTestId('task-model-xContext').locator('option').allTextContents();
  check(xChoices.some((o) => o.startsWith('claude-sonnet-5-6')) && xChoices.some((o) => o.startsWith('claude-haiku-5-5')) && xChoices.some((o) => o.startsWith('跟随主模型')), `留着改回 Sonnet 5.6 / Haiku / 跟随主模型的入口：${xChoices.join(' | ')}`);
  check((await options.getByTestId('model-economy').inputValue()) === 'claude-haiku-5-5' && ((await options.getByTestId('tier-note-emailScore').textContent()) ?? '').includes('claude-haiku-5-5'), '省钱模型没有跟着换：别的任务照旧用 claude-haiku-5-5');
  const xModelNote = (await options.getByTestId('xcontext-model').textContent()) ?? '';
  check(xModelNote.includes('claude-opus-5-6') && xModelNote.includes('medium') && xModelNote.includes('high'), `"25. X 上下文解读"写着现在用哪个模型、两档思考强度：${xModelNote.slice(0, 90)}`);
  const tight = (await options.getByTestId('llm-budget-tight').textContent()) ?? '';
  check(tight.includes('X 帖子解读') && tight.includes('调高') && /\$1\.50/.test(tight) && tight.includes('Console'), `默认每日上限 $0.5 可能不够：设置页写明会怎样、可以调高到多少（${tight.slice(0, 60)}…）`);

  console.log('\n[X 上下文解读：第四项「作者背景」（DECISIONS §124）默认开着，有自己的模型；这一节先关掉它测三项解读——关掉后回到三项、不联网。开着的见 x-author]');
  check(await options.getByTestId('xcontext-author').isChecked(), '设置页"解读时联网查作者背景"默认勾着');
  check((await options.getByTestId('tier-xAuthor').inputValue()) === 'dedicated' && (await options.getByTestId('task-model-xAuthor').inputValue()) === 'claude-sonnet-5-6', '"1. 大模型"里"X 作者背景"用专用模型，默认 claude-sonnet-5-6');
  check((await options.getByTestId('task-model-xContext').inputValue()) === 'claude-opus-5-6', '三项解读用的模型没有跟着变');
  await options.getByTestId('xcontext-author').uncheck();

  // ───────────────────────── 徽章 ─────────────────────────
  console.log('\n[X 上下文解读：打开首页时间线 → 每张卡片一个类型徽章，只凭结构判定]');
  const llmStart = llmReqs().length;
  const page = await open(`${MOCK}${X_TL_PATH}`);
  await page.setViewportSize({ width: 900, height: 1000 });
  const total = Object.keys(X_TL).length;
  await page.waitForFunction((n) => document.querySelectorAll('[data-tubemuse="x-context"]').length === n, total - 1, { timeout: 8000 });
  const read = () =>
    page.evaluate(() =>
      Object.fromEntries(
        [...document.querySelectorAll('article')].map((a) => {
          const host = /** @type {HTMLElement | null} */ (a.querySelector('[data-tubemuse="x-context"]'));
          const root = host?.shadowRoot;
          const badge = /** @type {HTMLElement | null} */ (root?.querySelector('.badge') ?? null);
          const hint = /** @type {HTMLElement | null} */ (root?.querySelector('.hint') ?? null);
          const go = /** @type {HTMLButtonElement | null} */ (root?.querySelector('.row button') ?? null);
          const panelEl = /** @type {HTMLElement | null} */ (root?.querySelector('.panel') ?? null);
          return [
            a.id,
            {
              has: !!host,
              badge: badge?.textContent ?? '',
              kind: host?.dataset.kind ?? '',
              title: badge?.title || badge?.getAttribute('aria-description') || '',
              hint: hint && !hint.hidden ? (hint.textContent ?? '') : '',
              button: go && !go.hidden ? (go.textContent ?? '') : '',
              panel: panelEl && !panelEl.hidden ? (panelEl.textContent ?? '') : '',
              state: host?.dataset.state ?? '',
              beforeActions: !!host && host.nextElementSibling === a.querySelector('[role="group"]'),
            },
          ];
        }),
      ),
    );
  const b1 = await read();
  const kinds = Object.fromEntries(Object.entries(b1).map(([k, v]) => [k, v.badge]));
  const expectKinds = {
    [X_TL.standalone.el]: '独立帖',
    [X_TL.quote.el]: '引用',
    [X_TL.reply.el]: '回复',
    [X_TL.repost.el]: '转帖',
    [X_TL.t1.el]: '独立帖',
    [X_TL.t2.el]: '串帖中段',
    [X_TL.t3.el]: '串帖续帖',
    [X_TL.convRoot.el]: '独立帖',
    [X_TL.convReply.el]: '回复',
    [X_TL.gapReply.el]: '回复',
    [X_TL.media.el]: '独立帖',
    [X_TL.bad.el]: '独立帖',
    [X_TL.ad.el]: '未知',
    [X_TL.noAvatar.el]: '未知',
    [X_TL.broken.el]: '',
  };
  for (const [el, want] of Object.entries(expectKinds)) check(kinds[el] === want, `${el}：${want || '（没有徽章）'}${kinds[el] === want ? '' : `，实际是"${kinds[el]}"`}`);
  check(b1[X_TL.standalone.el]?.badge === '独立帖' && b1[X_TL.standalone.el].title.includes('只看页面结构，不看正文'), `悬停徽章看判定依据：${b1[X_TL.standalone.el]?.title}`);
  check(b1[X_TL.repost.el]?.title.includes('转发提示行') === true && b1[X_TL.quote.el]?.title.includes('内嵌的引用卡片') === true && b1[X_TL.reply.el]?.title.includes('回复对象行') === true, '转发 / 引用 / 回复的依据各是转发提示行、内嵌引用卡片、回复对象行');
  check(b1[X_TL.t2.el]?.title.includes('头像上下都有连接线；上面连着的那一条是同一作者发的') === true, '串帖中段的依据是头像上下都有连接线、上面那条是同一作者发的');
  check(b1[X_TL.standalone.el]?.badge === '独立帖', '正文里的 @用户名 链接不算回复对象行；头像上方没有底色的空块不算连接线');
  check(!b1[X_TL.broken.el]?.has, '抓取失败（作者栏的选择器失效）：这张卡片什么都不加——没有徽章，也没有按钮');
  check(b1[X_TL.ad.el]?.badge === '未知' && b1[X_TL.ad.el].button === '' && b1[X_TL.ad.el].title.includes('判定不了'), '抓到了卡片但没有帖子链接（广告）：标「未知」，不给「解读」按钮');
  check(b1[X_TL.noAvatar.el]?.badge === '未知' && b1[X_TL.noAvatar.el].title.includes('没找到头像'), '抓到了卡片但没找到头像（看不出有没有连接线）：标「未知」');
  check(Object.values(b1).filter((v) => v.has).every((v) => v.beforeActions), '每一块都放在那张卡片操作栏的正上方（自己占一行）');

  console.log('\n[X 上下文解读：串帖提示只出现在串帖中段]');
  const hinted = Object.entries(b1).filter(([, v]) => v.hint);
  check(hinted.length === 1 && hinted[0]?.[0] === X_TL.t2.el && hinted[0][1].hint === '这是串帖中间一条', `只有串帖中段那一张写着"这是串帖中间一条"：${hinted.map(([k]) => k).join(',')}`);
  const withButton = Object.values(b1).filter((v) => v.button === '解读').length;
  check(withButton === total - 2, `有帖子链接的每张卡片各有一个「解读」按钮（${withButton} 个）`);

  console.log('\n[X 上下文解读：不遮挡正文，不改 X 原有的布局和可点区域]');
  const layout = await page.evaluate(() => {
    const overlaps = (/** @type {DOMRect} */ a, /** @type {DOMRect} */ b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    let overText = 0;
    let overNative = 0;
    for (const a of document.querySelectorAll('article')) {
      const host = a.querySelector('[data-tubemuse="x-context"]');
      if (!host) continue;
      const box = host.getBoundingClientRect();
      for (const t of a.querySelectorAll('[data-testid="tweetText"]')) if (overlaps(box, t.getBoundingClientRect())) overText++;
      for (const n of a.querySelectorAll('button, [role="group"], .quote, [data-testid="tweetPhoto"]')) if (!host.contains(n) && overlaps(box, n.getBoundingClientRect())) overNative++;
    }
    const first = /** @type {HTMLElement} */ (document.querySelector('article [data-tubemuse="x-context"]'));
    return { overText, overNative, position: getComputedStyle(first).position, display: getComputedStyle(first).display };
  });
  check(layout.overText === 0, '徽章那一行不盖住任何一条的正文');
  check(layout.overNative === 0 && layout.position === 'static' && layout.display === 'block', '不盖住 X 自己的按钮、操作栏、引用卡片、图片（在文档流里自己占一行，不是浮层）');
  check(llmReqs().length === llmStart, '只是打开时间线、显示徽章：什么都没有发给大模型');
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(600);
  await page.mouse.wheel(0, -600);
  await page.waitForTimeout(400);
  check(llmReqs().length === llmStart, '滚动时间线：不自动解读、不批量解读（仍然一个请求都没有）');
  await page.screenshot({ path: join(shots, 'x-context-01-badges.png'), fullPage: true });

  // ───────────────────────── 解读 ─────────────────────────
  const go = (/** @type {string} */ el) => page.locator(`#${el} ${HOST} .row button`);
  const panelOf = (/** @type {string} */ el) => page.locator(`#${el} ${HOST} .panel`);
  const line = async (/** @type {string} */ el, /** @type {string} */ key) => (await page.locator(`#${el} ${HOST} .panel p[data-line="${key}"]`).textContent()) ?? '';
  const done = (/** @type {string} */ el) => page.locator(`#${el} ${HOST}[data-state="done"]`).waitFor({ timeout: 10000 });
  const lastBody = () => JSON.parse(xReqs().at(-1)?.body ?? '{}');
  const lastUser = () => {
    const u = String(lastBody().messages?.[0]?.content ?? '');
    return JSON.parse(u.slice(u.indexOf('\n') + 1));
  };

  console.log('\n[X 上下文解读：点引用帖的「解读」→ 只解读这一条，带上它引用的原帖，三行结果显示在帖子下面]');
  await go(X_TL.quote.el).click();
  await done(X_TL.quote.el);
  check(xReqs().length === 1 && llmReqs().length === llmStart + 1, '点一次，只发一个大模型请求');
  const q = lastUser();
  check(q.type === '引用' && q.post.author === `${X_TL.quote.name}（@${X_TL.quote.user}）` && q.post.text.startsWith(X_TL.quote.text), `发出去的：类型、作者、正文（${q.post.author}）`);
  check(q.post.text.includes('🙂') && q.post.text.includes('@mentioned_user'), '正文里的表情（图片）取替代文字，@提到的人照原样');
  check(typeof q.quote === 'object' && q.quote.author === `${X_TL.quote.quote?.name}（@${X_TL.quote.quote?.user}）` && q.quote.text === X_TL.quote.quote?.text, `带上它引用的原帖（作者、正文）：${q.quote?.author}`);
  check(typeof q.replyTo === 'string' && q.replyTo.startsWith('无（') && typeof q.thread === 'string' && q.thread.startsWith('无（') && q.missing === '无', `DOM 里没有的（回复对象、相邻帖子）在输入里明确写"无"：${q.replyTo}`);
  const p1 = (await panelOf(X_TL.quote.el).textContent()) ?? '';
  const labels = await page.locator(`#${X_TL.quote.el} ${HOST} .panel p[data-line] b`).allTextContents();
  check(JSON.stringify(labels) === JSON.stringify(['在回应什么：', '梗或背景是什么：', '作者立场是什么：']), `结果固定三行，顺序不变：${labels.join(' ')}`);
  check((await line(X_TL.quote.el, 'respondingTo')).includes(`在回应 ${X_TL.quote.quote?.name}（@${X_TL.quote.quote?.user}） 的帖子：${X_TL.quote.quote?.text}`), `"在回应什么"：${await line(X_TL.quote.el, 'respondingTo')}`);
  check((await line(X_TL.quote.el, 'background')).includes('类型是引用') && (await line(X_TL.quote.el, 'stance')).includes('持质疑态度'), '"梗或背景是什么""作者立场是什么"各一行');
  check(!p1.includes('缺少上下文'), '上下文都读到了：不加"缺少上下文"的注');
  check(!p1.includes('作者背景') && !p1.includes('以上三项') && llmReqs().every((r) => !r.body.includes('X 作者背景核查员')), '作者背景关着：只有三项，没有第四项，也没有发联网搜索的请求');
  check(p1.includes('没有联网核实') && /\$0\.\d+/.test(p1), `结果下面写着用的模型、花费，以及"没有联网核实"：${p1.slice(-80)}`);
  const first = lastBody();
  check(first.model === 'claude-opus-5-6' && first.output_config?.effort === 'medium', `第一次解读：${first.model}，思考强度 ${first.output_config?.effort}`);
  check(p1.includes('claude-opus-5-6 · $') && !p1.includes('深挖（思考强度'), '页脚写的是这个模型；第一次不标深挖');
  check(String(first.system).includes('不要复述正文') && String(first.system).includes('未经核实') && first.max_tokens >= 4000, `提示词要求写深（讲清机制、分开主张 / 证据 / 未经核实），输出上限放宽到 ${first.max_tokens}`);
  const where = await page.evaluate((el) => {
    const a = /** @type {HTMLElement} */ (document.getElementById(el));
    const host = /** @type {HTMLElement} */ (a.querySelector('[data-tubemuse="x-context"]'));
    const text = /** @type {HTMLElement} */ (a.querySelector('[data-testid="tweetText"]'));
    const acts = /** @type {HTMLElement} */ (a.querySelector('[role="group"]'));
    const h = host.getBoundingClientRect();
    return { inside: a.contains(host), belowText: h.top >= text.getBoundingClientRect().bottom - 1, aboveActions: h.bottom <= acts.getBoundingClientRect().top + 1 };
  }, X_TL.quote.el);
  check(where.inside && where.belowText && where.aboveActions, '解读结果内联显示在这条帖子下面：正文和引用卡片之后、操作栏之上');
  const others = await read();
  check(Object.entries(others).filter(([k, v]) => k !== X_TL.quote.el && (v.panel || v.state)).length === 0, '别的帖子没有被解读（只解读你点的那一条）');
  const leak = ['/status/', X_TL.quote.id, 'http', '回复 3', '喜欢 30', FAKE_KEY, X_TL.standalone.text.slice(0, 12)].filter((s) => String(lastBody().messages?.[0]?.content ?? '').includes(s));
  check(leak.length === 0, `不发帖子链接和 ID、互动数据、时间线上别的帖子、Key${leak.length ? `（泄漏：${leak.join(',')}）` : ''}`);
  const h = xReqs().at(-1)?.headers ?? {};
  check(String(h.authorization ?? h['x-api-key'] ?? '').includes(FAKE_KEY) && !JSON.stringify(xReqs().at(-1)?.query ?? {}).includes(FAKE_KEY), 'Key 只在请求头里');
  await page.screenshot({ path: join(shots, 'x-context-02-quote.png'), fullPage: true });

  console.log('\n[X 上下文解读：收起 / 展开不再花钱；重新解读才再发一次]');
  check((await go(X_TL.quote.el).textContent()) === '收起解读', '解读完，按钮变成"收起解读"');
  await go(X_TL.quote.el).click();
  await panelOf(X_TL.quote.el).waitFor({ state: 'hidden', timeout: 3000 });
  check((await go(X_TL.quote.el).textContent()) === '展开解读', '收起后按钮是"展开解读"');
  await go(X_TL.quote.el).click();
  await panelOf(X_TL.quote.el).waitFor({ state: 'visible', timeout: 3000 });
  check(xReqs().length === 1, '收起、展开：不再发请求');
  await page.locator(`#${X_TL.quote.el} ${HOST} .panel .tools button`).click();
  for (let i = 0; i < 50 && xReqs().length < 2; i++) await page.waitForTimeout(100);
  await done(X_TL.quote.el);
  check(xReqs().length === 2, '点"重新解读（深挖）"才再发一次');
  const deep = lastBody();
  check(deep.model === first.model && deep.output_config?.effort === 'high', `深挖：还是 ${deep.model}，思考强度升到 ${deep.output_config?.effort}`);
  check(deep.system === first.system && JSON.stringify(deep.messages) === JSON.stringify(first.messages) && deep.max_tokens === first.max_tokens, '深挖发出去的内容和第一次一样（只是思考强度不同），不多发任何东西');
  const pDeep = (await panelOf(X_TL.quote.el).textContent()) ?? '';
  check(pDeep.includes('深挖（思考强度 high）') && pDeep.includes('没有联网核实'), `页脚注明这一次是深挖：${pDeep.slice(-90)}`);

  console.log('\n[X 上下文解读：在设置里把这一项改用 Sonnet 5.6 → 下一次解读就用它；改回默认]');
  await options.bringToFront();
  await options.getByTestId('task-model-xContext').selectOption('claude-sonnet-5-6');
  // 等"1. 大模型"那一行的小字跟着变（"25."那一段的说明里本来就写着 claude-sonnet-5-6 这个名字，不能拿它当"改好了"的信号）
  await options.waitForFunction(() => (document.querySelector('[data-testid="tier-note-xContext"]')?.textContent ?? '').includes('claude-sonnet-5-6'), null, { timeout: 5000 });
  check(((await options.getByTestId('xcontext-model').textContent()) ?? '').includes('claude-sonnet-5-6') && ((await options.getByTestId('tier-note-xContext').textContent()) ?? '').includes('claude-sonnet-5-6'), '设置页两处都显示改成了 claude-sonnet-5-6');
  await page.bringToFront();
  await page.locator(`#${X_TL.quote.el} ${HOST} .panel .tools button`).click();
  for (let i = 0; i < 50 && xReqs().length < 3; i++) await page.waitForTimeout(100);
  await done(X_TL.quote.el);
  check(xReqs().length === 3 && lastBody().model === 'claude-sonnet-5-6' && lastBody().output_config?.effort === 'high', `改完后的解读用 ${lastBody().model}`);
  check(((await panelOf(X_TL.quote.el).textContent()) ?? '').includes('claude-sonnet-5-6'), '页脚跟着写 claude-sonnet-5-6');
  await options.bringToFront();
  await options.getByTestId('task-model-xContext').selectOption('claude-opus-5-6');
  await options.waitForFunction(() => (document.querySelector('[data-testid="xcontext-model"]')?.textContent ?? '').includes('claude-opus-5-6'), null, { timeout: 5000 });
  await page.bringToFront();

  console.log('\n[X 上下文解读：回复 —— 页面上只有回复对象的用户名、没有那条帖子：降级为只解读这一条，注明缺了什么]');
  await go(X_TL.reply.el).click();
  await done(X_TL.reply.el);
  const r = lastUser();
  check(r.type === '回复' && JSON.stringify(r.replyTo.handles) === JSON.stringify(X_TL.reply.replyTo?.map((u) => `@${u}`)) && String(r.replyTo.post).startsWith('无（'), `回复对象行里的用户名带上，那条帖子明确写"无"：${JSON.stringify(r.replyTo)}`);
  check(Array.isArray(r.missing) && r.missing.some((/** @type {string} */ m) => m.includes('没有它回复的那条帖子的内容')) && r.missing.some((/** @type {string} */ m) => m.includes('显示更多')), `输入里列出缺了什么：${JSON.stringify(r.missing)}`);
  check(r.post.truncated !== undefined, '正文折叠着（有"显示更多"）时在输入里注明，不替你点开');
  const p2 = (await panelOf(X_TL.reply.el).textContent()) ?? '';
  check(p2.includes('注：缺少上下文——页面上只有回复对象（@someone、@another_one），没有它回复的那条帖子的内容'), `结果里注明缺了回复对象的帖子：${p2.slice(0, 200)}`);
  check(p2.includes('注：缺少上下文——正文在页面上折叠着'), '结果里注明正文只读到露出来的部分');
  check((await line(X_TL.reply.el, 'respondingTo')).includes('@someone @another_one') && (await line(X_TL.reply.el, 'respondingTo')).includes('缺少原帖，仅按这一条判断'), `"在回应什么"：${await line(X_TL.reply.el, 'respondingTo')}`);

  console.log('\n[X 上下文解读：转发 —— 带上转发者，解读的是原帖]');
  await go(X_TL.repost.el).click();
  await done(X_TL.repost.el);
  const rp = lastUser();
  check(rp.type === '转帖' && rp.innerType === '独立帖' && rp.originalAuthor === rp.post.author && rp.repostedBy === `${X_TL.repost.reposter?.name}（@${X_TL.repost.reposter?.user}）` && rp.post.author === `${X_TL.repost.name}（@${X_TL.repost.user}）`, `转发者和原作者分开：${rp.repostedBy} / ${rp.post.author}`);
  check((await line(X_TL.repost.el, 'stance')).includes(`由 ${X_TL.repost.reposter?.name}（@${X_TL.repost.reposter?.user}） 转发`), `"作者立场是什么"：${await line(X_TL.repost.el, 'stance')}`);

  console.log('\n[X 上下文解读：串帖中段 —— 把同一作者相邻的、已经在页面上的帖子一并带上]');
  await go(X_TL.t2.el).click();
  await done(X_TL.t2.el);
  const th = lastUser();
  check(th.type === '串帖中段' && typeof th.thread === 'object' && th.thread.before.length === 1 && th.thread.after.length === 1, `串帖上文 1 条、下文 1 条：${JSON.stringify(th.thread).slice(0, 160)}`);
  check(th.thread.before[0].startsWith(X_TL.t1.text) && th.thread.after[0].startsWith(X_TL.t3.text), '带上的就是页面上它上面、下面那两条（同一作者）');
  check(typeof th.replyTo === 'object' && String(th.replyTo.post).startsWith('同一作者的上一条'), '上面连着的是同一作者：算串帖的上一条，不重复发');
  check((await line(X_TL.t2.el, 'background')).includes('串帖上文 1 条、下文 1 条'), `"梗或背景是什么"：${await line(X_TL.t2.el, 'background')}`);
  check(!((await panelOf(X_TL.t2.el).textContent()) ?? '').includes('缺少上下文'), '上下两条都在页面上：没有"缺少上下文"的注');
  await page.screenshot({ path: join(shots, 'x-context-03-thread.png'), fullPage: true });

  console.log('\n[X 上下文解读：回复别人、原帖就在上面 —— 带上它回复的那一条]');
  await go(X_TL.convReply.el).click();
  await done(X_TL.convReply.el);
  const cv = lastUser();
  check(typeof cv.replyTo === 'object' && cv.replyTo.post.author === `${X_TL.convRoot.name}（@${X_TL.convRoot.user}）` && cv.replyTo.post.text.startsWith(X_TL.convRoot.text), `它回复的对象（上面连着的那一条）一并带上：${cv.replyTo?.post?.author}`);
  check(typeof cv.thread === 'string', '上面那条是别人的：不算"同一作者相邻的帖子"');
  check((await line(X_TL.convReply.el, 'respondingTo')).includes(X_TL.convRoot.text), `"在回应什么"：${await line(X_TL.convReply.el, 'respondingTo')}`);

  console.log('\n[X 上下文解读：上面连着的那条没渲染（隔着"显示更多回复"）—— 不点开、不滚动去找，注明缺了什么]');
  await go(X_TL.gapReply.el).click();
  await done(X_TL.gapReply.el);
  const gp = lastUser();
  check(typeof gp.replyTo === 'string' && gp.replyTo.includes('没有渲染在页面上'), `输入里说明上一条没有渲染：${gp.replyTo}`);
  check(((await panelOf(X_TL.gapReply.el).textContent()) ?? '').includes('注：缺少上下文——它上面连着的那一条没有渲染在页面上'), '结果里注明读不到它回复的内容');

  console.log('\n[X 上下文解读：只有图片的帖子、大模型答得不完整 —— 照实说，不显示半截结果]');
  const before = xReqs().length;
  await go(X_TL.media.el).click();
  await page.locator(`#${X_TL.media.el} ${HOST}[data-state="failed"]`).waitFor({ timeout: 8000 });
  const m = (await panelOf(X_TL.media.el).textContent()) ?? '';
  check(m.includes('没解读成') && m.includes('没有可以解读的文字') && xReqs().length === before, `只有图片：说明不读图，不调大模型（${m}）`);
  await go(X_TL.bad.el).click();
  await page.locator(`#${X_TL.bad.el} ${HOST}[data-state="failed"]`).waitFor({ timeout: 8000 });
  const bad = (await panelOf(X_TL.bad.el).textContent()) ?? '';
  check(bad.includes('没解读成：大模型没有给出完整的三行解读') && (await page.locator(`#${X_TL.bad.el} ${HOST} .panel p[data-line]`).count()) === 0, `大模型少给了两行：不显示半截，说明没解读成（${bad}）`);
  check((await go(X_TL.bad.el).textContent()) === '重试解读', '失败后按钮是"重试解读"');

  console.log('\n[X 上下文解读：时间线新加载出来的卡片有徽章、不自动解读；滚出去再回来的卡片结果还在]');
  const beforeAppend = xReqs().length;
  await page.evaluate(() => /** @type {any} */ (window).__appendCard());
  await page.locator(`#${X_TL_APPENDED.el} ${HOST} .badge`).waitFor({ timeout: 5000 });
  const ap = (await read())[X_TL_APPENDED.el];
  check(ap?.badge === '引用' && ap.button === '解读' && !ap.panel, `新卡片：徽章"${ap?.badge}"，有「解读」按钮，没有被自动解读`);
  await page.evaluate((id) => /** @type {any} */ (window).__recycle(id), X_TL.quote.el);
  await page.locator(`#${X_TL.quote.el} ${HOST}[data-state="done"]`).waitFor({ timeout: 5000 });
  check((await line(X_TL.quote.el, 'respondingTo')).includes('在回应') && xReqs().length === beforeAppend, '卡片被 X 重新建过（虚拟滚动）：解读结果接着显示，不再发请求');
  check((await page.locator(`#${X_TL.quote.el} ${HOST}`).count()) === 1, '重建后的卡片上只有一块，不重复');

  console.log('\n[X 上下文解读：独立帖 —— 没有上下文可带，三项都明确写"无"；解读时不滚动页面]');
  // 这一次不用 Playwright 的点击（它会先把元素滚进视野）：直接触发按钮的点击，页面要是滚了就是 TubeMuse 滚的
  // 先回到页面顶上：这张卡片在视野里，结果展开时浏览器不用为了稳住视野去校正滚动位置
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(300);
  const scrollBefore = await page.evaluate(() => ({ n: /** @type {any} */ (window).__scrolls, y: window.scrollY }));
  await go(X_TL.standalone.el).evaluate((b) => /** @type {HTMLButtonElement} */ (b).click());
  await done(X_TL.standalone.el);
  const sa = lastUser();
  check(sa.type === '独立帖' && [sa.quote, sa.replyTo, sa.thread].every((v) => typeof v === 'string' && v.startsWith('无（')) && sa.missing === '无', `引用原帖、回复对象、相邻帖子都明确写"无"：${sa.quote}`);
  check(sa.post.text.includes('\n'), '正文里的换行保留');
  check((await line(X_TL.standalone.el, 'respondingTo')).includes('看不出在回应什么'), `"在回应什么"：${await line(X_TL.standalone.el, 'respondingTo')}`);
  const scrollAfter = await page.evaluate(() => ({ n: /** @type {any} */ (window).__scrolls, y: window.scrollY }));
  check(scrollAfter.n === scrollBefore.n && scrollAfter.y === scrollBefore.y, '解读时不滚动页面去抓更多');
  const callsDone = xReqs().length;

  // ───────────────────────── 红线 ─────────────────────────
  console.log('\n[X 上下文解读：红线 —— 不点 X 的任何东西、不打开帖子、不往控制台写]');
  await go(X_TL.standalone.el).focus();
  await page.keyboard.press('l');
  const st = await page.evaluate(() => ({
    native: /** @type {any} */ (window).__nativeClicks,
    opened: /** @type {any} */ (window).__opened,
    logs: /** @type {any} */ (window).__logs,
    shortcuts: /** @type {any} */ (window).__shortcuts,
    showMore: !!document.querySelector('[data-testid="tweet-text-show-more-link"]'),
    gap: !!document.getElementById('show-more-replies'),
  }));
  check(st.native === 0, `X 自己的元素一次都没被点过（${st.native}）：不点赞、不转帖、不点"显示更多"、不展开串帖`);
  check(st.opened === 0, '点 TubeMuse 的「解读」不会被 X 当成"点了这条帖子"（不打开帖子）');
  check(st.shortcuts === 0, '在「解读」按钮上按键不触发 X 的键盘快捷键');
  check(st.showMore && st.gap, '"显示更多""显示更多回复"原样留着，没有被替你点开');
  check(st.logs === 0, `不往控制台写任何东西（${st.logs}）`);
  const dom = await page.evaluate(() => {
    const hosts = [...document.querySelectorAll('[data-tubemuse]')];
    return {
      onlyOurs: hosts.every((h) => h.getAttribute('data-tubemuse') === 'x-context' && !!h.shadowRoot && h.childElementCount === 0),
      outside: hosts.filter((h) => !h.closest('article')).length,
    };
  });
  check(dom.onlyOurs && dom.outside === 0, '往页面里加的只有每张卡片里那一块（Shadow DOM），卡片之外什么都不加');

  console.log('\n[X 上下文解读：片段录制用的那个首页（卡片没有操作栏）和帖子的「查看引用」列表上什么都不加（帖子页见 x-post）]');
  const feed = await open(`${MOCK}/xpage/home`);
  await feed.waitForTimeout(1200);
  check((await feed.locator(HOST).count()) === 0, '卡片骨架对不上（没有操作栏）：不显示徽章，不报错');
  await feed.close();
  const quotes = await open(`${MOCK}${X_POST_PATHS.quotes}`);
  await quotes.waitForTimeout(1200);
  check((await quotes.locator('article').count()) > 0 && (await quotes.locator(HOST).count()) === 0, '不是首页时间线、也不是一条帖子自己的页面：有卡片也什么都不加');
  await quotes.close();

  console.log('\n[X 上下文解读：在设置里关掉 → 页面上的徽章、按钮、结果全部拿走；再打开又回来]');
  await options.bringToFront();
  await options.getByTestId('xcontext-enabled').uncheck();
  await page.bringToFront();
  await page.waitForFunction(() => document.querySelectorAll('[data-tubemuse]').length === 0, null, { timeout: 5000 });
  check((await page.locator(HOST).count()) === 0, '关掉后页面上不留任何 TubeMuse 的元素');
  await options.bringToFront();
  await options.getByTestId('xcontext-enabled').check();
  await page.bringToFront();
  await page.locator(`#${X_TL.t2.el} ${HOST} .hint`).waitFor({ timeout: 5000 });
  check((await read())[X_TL.t2.el]?.badge === '串帖中段', '再打开：徽章回来');
  check(xReqs().length === callsDone, '开关设置不触发解读');

  const ledger = /** @type {any} */ (await panel.evaluate(async () => (await /** @type {any} */ (globalThis).chrome.storage.local.get('llmLedger')).llmLedger));
  const spent = /** @type {any} */ (Object.values(ledger?.days ?? {})[0])?.byTask?.xContext;
  check((spent?.calls ?? 0) === xReqs().length && spent.usd > 0, `花费记在"AI $"的"X 帖子解读"里：${spent?.calls} 次、$${spent?.usd}`);
  const stored = await panel.evaluate(async () => JSON.stringify(await /** @type {any} */ (globalThis).chrome.storage.local.get(null)));
  check(!stored.includes(X_TL.quote.text.slice(0, 20)) && !stored.includes('持质疑态度'), '帖子内容和解读结果不存本机（只在那个标签页的内存里）');
  // ───────────────────────── 检查 X 页面 ─────────────────────────
  console.log('\n[X 上下文解读：设置页的「检查 X 页面」——数出找到几张卡片、每一步认出几张；结果里没有帖子内容]');
  const diag = async () => {
    await options.bringToFront();
    await options.getByTestId('xcontext-diag').click();
    await options.getByTestId('xcontext-diag-verdict').waitFor({ timeout: 8000 });
    await options.waitForFunction(() => !(/** @type {HTMLButtonElement} */ (document.querySelector('[data-testid="xcontext-diag"]')).disabled), null, { timeout: 8000 });
    const text = (await options.getByTestId('xcontext-diag-text').count()) ? await options.getByTestId('xcontext-diag-text').inputValue() : '';
    return { verdict: (await options.getByTestId('xcontext-diag-verdict').textContent()) ?? '', text };
  };
  // 这时页面上比开头多一张（前面"往下滚"时新加载出来的那张）
  const shown = await page.locator('article').count();
  const d1 = await diag();
  check(shown === total + 1 && d1.verdict.includes(`正常：这一页有 ${shown - 1} 个徽章`) && d1.verdict.includes('另有 1 张读不出骨架'), `正常的时间线：${d1.verdict}`);
  check(
    d1.text.includes(`页面上的帖子卡片（<article>）：${shown} 张，其中带 X 的卡片标记的 ${shown} 张`) && d1.text.includes(`读出骨架的：${shown - 1} 张`) && d1.text.includes('认不出作者 1、找不到放徽章的位置 0、读的时候出错 0'),
    '明细：卡片数、读出骨架的张数、读不出的原因',
  );
  check(d1.text.includes(`X 的作者栏标记 ${shown - 1} 张，帖子链接 0 张`) && d1.text.includes(`操作栏上方 ${shown - 1} 张，靠按钮认出的操作栏上方 0 张，卡片内容末尾 0 张`) && d1.text.includes('看不出头像上方有没有连接线的 1 张'), '明细：作者和操作栏都是按 X 的标记认出来的');
  const firstSample = d1.text.slice(d1.text.indexOf('卡片的结构摘要：'));
  check(/^卡片的结构摘要：\n── 第 \d+ 张：读不出骨架（认不出作者）/.test(firstSample) && firstSample.includes('data-testid="UserName-v2"') && d1.text.includes('<article data-testid="tweet"'), '结构摘要先给读不出来的那一张，看得出它的作者栏换了标记');
  const sampleCount = (/** @type {string} */ t) => (t.match(/^── 第 \d+ 张：/gm) ?? []).length;
  check(sampleCount(d1.text) > 1 && sampleCount(d1.text) <= 8 && d1.text.includes('读出来了，判为「') && d1.text.includes('转帖：1 张，其中带两个或三个徽章的 0 张') && d1.text.includes('结构信号：转发提示行 1 张、回复对象行 1 张'), `另外挑几张结构不一样的（一共 ${sampleCount(d1.text)} 张，最多 8 张），每张写着判成了什么、依据是什么`);
  const leaks = [X_TL.broken.text.slice(0, 8), X_TL.broken.name, X_TL.broken.user, X_TL.standalone.user, '/status/', '/xpage/', X_TL.broken.id];
  check(
    leaks.every((x) => !d1.text.includes(x)) && /«\d+字»/.test(d1.text) && d1.text.includes('href=«主页»'),
    '检查结果里没有帖子的文字、名字、用户名、链接和帖子 ID（文字只写字数，链接只写类别）',
  );
  check((await page.evaluate(() => /** @type {any} */ (window).__logs)) === 0, '检查时页面脚本不往控制台写东西');
  check(xReqs().length === callsDone, '检查不调大模型');
  await page.close();

  // ───────────────────────── X 改了标记 ─────────────────────────
  console.log('\n[X 上下文解读：X 改了卡片、作者栏、操作栏的标记之后——备用认法照样贴得上徽章；认不出的仍然静默]');
  const A = X_TL_ALT;
  const alt = await open(`${MOCK}${X_TL_ALT_PATH}`);
  await alt.setViewportSize({ width: 900, height: 1000 });
  await alt.waitForFunction((n) => document.querySelectorAll('[data-tubemuse="x-context"]').length === n, 6, { timeout: 8000 });
  const altRead = await alt.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll('article')].map((a) => {
        const host = /** @type {HTMLElement | null} */ (a.querySelector('[data-tubemuse="x-context"]'));
        const bar = a.querySelector('.actions');
        return [
          a.id,
          host
            ? {
                badge: host.shadowRoot?.querySelector('.badge')?.textContent ?? '',
                aboveBar: host.nextElementSibling === bar,
                endOfColumn: host.parentElement?.className === 'right' && host === host.parentElement.lastElementChild && host.previousElementSibling === bar,
                height: host.getBoundingClientRect().height,
              }
            : null,
        ];
      }),
    ),
  );
  check(altRead[A.noMark.el]?.badge === '独立帖' && altRead[A.noMark.el]?.aboveBar === true, '<article> 不带 X 的卡片标记：照样认得出，徽章在操作栏上方');
  check(altRead[A.altUserName.el]?.badge === '回复' && altRead[A.altUserName.el]?.aboveBar === true, '作者栏换了标记：作者靠帖子链接认，回复对象行照样认得出');
  check(altRead[A.noGroup.el]?.badge === '独立帖' && altRead[A.noGroup.el]?.aboveBar === true, '操作栏不再是 role=group：靠回复 / 转帖 / 喜欢按钮认出那一排，徽章在它上方');
  check(altRead[A.splitBar.el]?.badge === '独立帖' && altRead[A.splitBar.el]?.aboveBar === true, '操作栏里分成左右两簇、认到的按钮都在左边那一簇：徽章在整排的上方，没有塞进那一排里');
  check(altRead[A.plainBar.el]?.badge === '回复' && altRead[A.plainBar.el]?.endOfColumn === true && (altRead[A.plainBar.el]?.height ?? 0) > 10, '操作栏和按钮的标记都换了：徽章放在卡片内容那一栏的末尾（操作栏下面），看得见');
  check(altRead[A.everything.el]?.badge === '引用' && altRead[A.everything.el]?.endOfColumn === true, '全都换了（引用卡片里的作者栏也换了）：仍然认得出是引用');
  check(altRead[A.ghost.el] === null && altRead[A.lost.el] === null, '认不出作者的、找不到地方放的：没有徽章');
  check((await alt.evaluate(() => /** @type {any} */ (window).__logs)) === 0 && (await alt.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, '仍然不往控制台写东西、不点页面上的东西');

  const altBefore = xReqs().length;
  await alt.locator(`#${A.everything.el} ${HOST} .row button`).click();
  await alt.locator(`#${A.everything.el} ${HOST}[data-state="done"]`).waitFor({ timeout: 10000 });
  const altBody = xReqs().at(-1)?.body ?? '';
  check(
    xReqs().length === altBefore + 1 && altBody.includes(A.everything.user) && altBody.includes(A.everything.name) && altBody.includes(A.everything.text.slice(0, 12)) && altBody.includes(A.everything.quote.text) && altBody.includes(A.everything.quote.user),
    '靠备用认法认出来的卡片照样能解读：作者、正文、引用的原帖都带上了',
  );
  check((await alt.evaluate(() => /** @type {any} */ (window).__opened)) === 0, '点「解读」没有被 X 当成点了帖子');

  const d2 = await diag();
  check(d2.verdict.includes('这一页有 6 个徽章') && d2.verdict.includes('备用办法') && d2.verdict.includes('另有 2 张读不出骨架'), `改了标记的时间线：${d2.verdict}`);
  check(
    d2.text.includes('页面上的帖子卡片（<article>）：8 张，其中带 X 的卡片标记的 6 张') &&
      d2.text.includes('认不出作者 1、找不到放徽章的位置 1、读的时候出错 0') &&
      d2.text.includes('X 的作者栏标记 4 张，帖子链接 2 张') &&
      d2.text.includes('操作栏上方 2 张，靠按钮认出的操作栏上方 2 张，卡片内容末尾 2 张'),
    '明细写出了每一步各靠哪种办法认出几张',
  );
  check(d2.text.includes('<TubeMuse 的徽章块>') && d2.text.includes('（空 2×') && !d2.text.includes(A.ghost.user) && !d2.text.includes(A.everything.user), '结构摘要里空块（连接线那种）写着大小，TubeMuse 自己那一块只写一行；没有用户名');
  await alt.close();


  // ───────────────────────── 真实页面的结构 ─────────────────────────
  console.log('\n[X 上下文解读：真实页面的结构（2026-12-22 用户发回的：没有任何 data-testid、没有 <time>）——只凭结构认出卡片，贴上徽章]');
  const B = X_TL_BARE;
  const bare = await open(`${MOCK}${X_TL_BARE_PATH}`);
  await bare.setViewportSize({ width: 900, height: 1000 });
  const bareTotal = Object.keys(B).length;
  await bare.waitForFunction((n) => document.querySelectorAll('[data-tubemuse="x-context"]').length === n, bareTotal - 1, { timeout: 8000 });
  check((await bare.locator('[data-testid]').count()) === 0 && (await bare.locator('time').count()) === 0 && (await bare.locator('article[role="none"]').count()) === bareTotal, '这一页上没有任何 data-testid，也没有 <time>（和真实页面一样）');
  const bareRead = await bare.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll('article')].map((a) => {
        const host = /** @type {HTMLElement | null} */ (a.querySelector('[data-tubemuse="x-context"]'));
        const badge = /** @type {HTMLElement | null} */ (host?.shadowRoot?.querySelector('.badge') ?? null);
        const go = /** @type {HTMLButtonElement | null} */ (host?.shadowRoot?.querySelector('.row button') ?? null);
        return [a.id, host ? { badge: badge?.textContent ?? '', title: badge?.title || badge?.getAttribute('aria-description') || '', aboveBar: host.nextElementSibling === a.querySelector('[role="group"]'), button: go && !go.hidden ? (go.textContent ?? '') : '' } : null];
      }),
    ),
  );
  const bareKinds = {
    [B.plain.el]: '独立帖',
    [B.photo.el]: '独立帖',
    [B.repost.el]: '转帖',
    [B.selfRepost.el]: '转帖',
    [B.reply.el]: '回复',
    [B.quoteAnchor.el]: '引用',
    [B.quoteRole.el]: '引用',
    [B.quotePlain.el]: '引用',
    [B.quoteNoText.el]: '引用',
    [B.t1.el]: '独立帖',
    [B.t2.el]: '串帖中段',
    [B.t3.el]: '串帖续帖',
    [B.emojiName.el]: '独立帖',
    [B.stray.el]: '未知',
  };
  for (const [el, want] of Object.entries(bareKinds)) check(bareRead[el]?.badge === want, `${el}：${want}${bareRead[el]?.badge === want ? '' : `，实际是"${bareRead[el]?.badge ?? '（没有徽章）'}"`}`);
  check(bareRead[B.plain.el]?.aboveBar === true && Object.values(bareRead).filter((v) => v).every((v) => v?.aboveBar && v.button === '解读'), '用户发回的那种卡片：徽章在操作栏（没有标记的按钮所在的 role=group）正上方，各有一个「解读」按钮');
  check(bareRead[B.plain.el]?.title.includes('没有转发提示行、回复对象行、引用卡片') === true, '作者靠帖子链接认（发布时间是直接写着文字的链接），正文里的 @用户名 不算回复对象行');
  check(bareRead[B.repost.el]?.title.includes('转发提示行') === true && bareRead[B.selfRepost.el]?.title.includes('转发提示行') === true, '转发提示行 = 作者栏前面带文字的主页链接（转发自己的帖子、那一行在卡片最上面也认得出）');
  check(bareRead[B.t2.el]?.title.includes('头像上下都有连接线') === true, '头像 = 作者栏前面那个空方块；它上下有底色的细线是连接线');
  check(bareRead[B.stray.el]?.title.includes('作者栏上方有一行认不出的提示') === true, '作者栏上面有一行认不出的文字（不带主页链接）：不敢说是独立帖，标「未知」');
  check(bareRead[B.promoted.el] === null, '没有帖子链接的（广告）：认不出作者，不加徽章，不报错');
  const bareLayout = await bare.evaluate(() => {
    const overlaps = (/** @type {DOMRect} */ a, /** @type {DOMRect} */ b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    let over = 0;
    for (const a of document.querySelectorAll('article')) {
      const host = a.querySelector('[data-tubemuse="x-context"]');
      if (!host) continue;
      const box = host.getBoundingClientRect();
      for (const n of a.querySelectorAll('div[lang], button, [role="group"], .b-quote, img')) if (overlaps(box, n.getBoundingClientRect())) over++;
    }
    return over;
  });
  check(bareLayout === 0, '不盖住正文、按钮、操作栏、引用卡片、图片');
  check((await bare.evaluate(() => /** @type {any} */ (window).__scrolls)) === 0, '贴徽章时不滚动页面');
  await bare.screenshot({ path: join(shots, 'x-context-05-bare.png'), fullPage: true });

  console.log('\n[X 上下文解读：真实页面的结构上照样能解读——引用的原帖、转发者、回复对象、串帖里相邻的帖子都读得到]');
  const bareGo = async (/** @type {string} */ el) => {
    const before = xReqs().length;
    await bare.locator(`#${el} ${HOST} .row button`).click();
    await bare.locator(`#${el} ${HOST}[data-state="done"]`).waitFor({ timeout: 10000 });
    check(xReqs().length === before + 1, `${el}：点一次只发一个请求`);
    return lastUser();
  };
  const bp = await bareGo(B.plain.el);
  check(bp.type === '独立帖' && bp.post.author === `${B.plain.name}（@${B.plain.user}）` && bp.post.text.startsWith(B.plain.text) && bp.post.text.includes('@mentioned_user'), `独立帖：作者（名字和用户名）、正文：${bp.post.author}`);
  const be = await bareGo(B.emojiName.el);
  check(be.type === '独立帖' && be.post.author === `${B.emojiName.name}（@${B.emojiName.user}）`, `名字全是表情（图片）：作者栏照样认得出，没有把"@用户名"那个链接当成转发提示行；名字取表情的替代文字：${be.post.author}`);
  for (const key of /** @type {const} */ (['quoteAnchor', 'quoteRole', 'quotePlain'])) {
    const c = B[key];
    const u = await bareGo(c.el);
    check(u.type === '引用' && u.post.text.startsWith(c.text) && typeof u.quote === 'object' && u.quote.author === `${c.quote.name}（@${c.quote.user}）` && u.quote.text === c.quote.text, `${c.el}：这一条的正文和它引用的原帖（作者、正文）分得开：${u.quote?.author}`);
  }
  const bn = await bareGo(B.quoteNoText.el);
  check(bn.type === '引用' && bn.post.text === '（没有文字）' && bn.quote.author === `${B.quoteNoText.quote.name}（@${B.quoteNoText.quote.user}）` && bn.quote.text === B.quoteNoText.quote.text, `这一条只有图、引用卡片里有指向原帖的链接：原帖的正文没有被当成这一条的正文（${bn.post.text}）`);
  check(Array.isArray(bn.missing) && bn.missing.some((/** @type {string} */ m) => m.includes('只有图片 / 视频')), `只有图的那一条注明没有文字：${JSON.stringify(bn.missing)}`);
  const br = await bareGo(B.repost.el);
  check(br.type === '转帖' && br.repostedBy === `${B.repost.reposter.name}（@${B.repost.reposter.user}）` && br.post.author === `${B.repost.name}（@${B.repost.user}）`, `转发者和原作者分开：${br.repostedBy} / ${br.post.author}`);
  const bs = await bareGo(B.selfRepost.el);
  check(bs.type === '转帖' && bs.repostedBy === `${B.selfRepost.name}（@${B.selfRepost.user}）` && bs.post.author === `${B.selfRepost.name}（@${B.selfRepost.user}）`, '转发自己的帖子：作者的名字取作者栏里的，不取提示行里的');
  const by = await bareGo(B.reply.el);
  check(by.type === '回复' && JSON.stringify(by.replyTo.handles) === JSON.stringify(B.reply.replyTo.map((u) => `@${u}`)), `回复对象行里的用户名：${JSON.stringify(by.replyTo.handles)}`);
  const bt = await bareGo(B.t2.el);
  check(bt.type === '串帖中段' && typeof bt.thread === 'object' && bt.thread.before[0]?.startsWith(B.t1.text) && bt.thread.after[0]?.startsWith(B.t3.text), '串帖中段：上面、下面紧挨着的同一作者的帖子带上了');
  const bareSent = xReqs()
    .slice(-10)
    .map((r) => String(JSON.parse(r.body).messages?.[0]?.content ?? ''))
    .join('\n');
  check(!bareSent.includes('/status/') && !bareSent.includes(B.plain.id) && !bareSent.includes('81') && !bareSent.includes('55分钟'), '发出去的内容里没有帖子链接和 ID、互动数据、发布时间');
  const bareSide = await bare.evaluate(() => ({ logs: /** @type {any} */ (window).__logs, clicks: /** @type {any} */ (window).__nativeClicks, opened: /** @type {any} */ (window).__opened }));
  check(bareSide.logs === 0 && bareSide.clicks === 0 && bareSide.opened === 0, `不往控制台写东西、不点页面上的东西、点「解读」不会打开帖子：${JSON.stringify(bareSide)}`);

  const d4 = await diag();
  check(d4.verdict.startsWith(`正常：这一页有 ${bareTotal - 1} 个徽章`) && d4.verdict.includes('另有 1 张读不出骨架') && !d4.verdict.includes('备用办法'), `真实结构的时间线：${d4.verdict}`);
  check(
    d4.text.includes(`页面上的帖子卡片（<article>）：${bareTotal} 张，其中带 X 的卡片标记的 0 张`) &&
      d4.text.includes(`作者怎么认的：X 的作者栏标记 0 张，帖子链接 ${bareTotal - 1} 张`) &&
      d4.text.includes(`操作栏上方 ${bareTotal - 1} 张`) &&
      d4.text.includes('看不出头像上方有没有连接线的 0 张，没找到正文的 2 张') &&
      d4.text.includes('结构信号：转发提示行 2 张、回复对象行 1 张、引用卡片 4 张、头像上方连接线 2 张、下方连接线 2 张、认不出的提示行 1 张'),
    '明细：作者全靠帖子链接认，各样结构信号各出现在几张上',
  );
  check(sampleCount(d4.text) === 8 && d4.text.includes('读不出骨架（认不出作者）') && d4.text.includes('（空 40×40 有渐变）') && /（空 2×\d+ 有底色）/.test(d4.text) && d4.text.includes('帖子链接指向 2 条'), `结构摘要给了 8 张卡片（读不出来的那张在最前面），头像方块和连接线写着大小、有没有底色：${(d4.text.match(/^── 第 \d+ 张/gm) ?? []).join(' ')}`);
  const bareLeaks = Object.values(B).flatMap((c) => [c.user, c.name, ...(c.id ? [c.id] : []), ...('text' in c && c.text ? [c.text.slice(0, 6)] : [])]);
  check(bareLeaks.concat(['/status/', '/xpage/', '已转帖', '55分钟']).every((x) => !d4.text.includes(x)), '检查结果里没有帖子的文字、名字、用户名、链接和帖子 ID');
  await bare.close();

  // ───────────────────────── 套着两层的卡片：转帖两个徽章 ─────────────────────────
  console.log('\n[X 上下文解读（DECISIONS §127）：真实页面上转帖、引用套着两层 <article>——转帖认得出，里面是回复 / 引用时并排两个徽章]');
  const N = X_TL_NESTED;
  const nested = await open(`${MOCK}${X_TL_NESTED_PATH}`);
  await nested.setViewportSize({ width: 900, height: 1000 });
  const nestedTotal = Object.keys(N).length;
  await nested.waitForFunction((n) => document.querySelectorAll('[data-tubemuse="x-context"]').length >= n, nestedTotal, { timeout: 8000 });
  await nested.waitForTimeout(1800);
  const nestedRead = await nested.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll('article[id]')].map((a) => {
        const hosts = [...a.querySelectorAll('[data-tubemuse="x-context"]')];
        const chips = [...(hosts[0]?.shadowRoot?.querySelectorAll('.badge') ?? [])];
        return [a.id, { hosts: hosts.length, badges: chips.map((b) => b.textContent ?? '').join(' + '), title: chips[0]?.getAttribute('title') || chips[0]?.getAttribute('aria-description') || '', sameRow: new Set(chips.map((b) => Math.round(b.getBoundingClientRect().top))).size === 1 }];
      }),
    ),
  );
  const nestedKinds = {
    [N.plain.el]: '独立帖',
    [N.repost.el]: '转帖',
    [N.repostReply.el]: '转帖 + 回复',
    [N.quote.el]: '引用',
    [N.repostQuote.el]: '转帖 + 引用',
    [N.nameOnly.el]: '转帖',
    [N.pinned.el]: '未知',
    [N.peekRoot.el]: '独立帖',
    [N.peekLinked.el]: '回复',
    [N.peekFar.el]: '回复',
    [N.tripRoot.el]: '独立帖',
    [N.tripRepost.el]: '转帖 + 串帖续帖 + 引用',
  };
  for (const [el, want] of Object.entries(nestedKinds)) check(nestedRead[el]?.badges === want && nestedRead[el].hosts === 1, `${el}：${want}，只有一块${nestedRead[el]?.badges === want ? '' : `，实际是"${nestedRead[el]?.badges ?? '（没有徽章）'}"（${nestedRead[el]?.hosts} 块）`}`);
  check(nestedRead[N.repostReply.el]?.sameRow === true && nestedRead[N.repostReply.el].title.startsWith('TubeMuse：转帖 + 回复。'), `两个徽章并排在同一行：${nestedRead[N.repostReply.el]?.title}`);
  check(nestedRead[N.tripRepost.el]?.sameRow === true && nestedRead[N.tripRepost.el].title.startsWith('TubeMuse：转帖 + 串帖续帖 + 引用。'), `三个徽章并排在同一行，互不盖住（DECISIONS §132）：${nestedRead[N.tripRepost.el]?.title}`);
  check(nestedRead[N.pinned.el]?.title.includes('作者栏上方有一行认不出的提示') === true, '外层那一行认不出是不是转发提示：标「未知」，不标「独立帖」');
  await nested.screenshot({ path: join(shots, 'x-context-07-nested.png'), fullPage: true });
  await nested.locator(`#${N.repostReply.el} ${HOST} .row button`).click();
  await nested.locator(`#${N.repostReply.el} ${HOST}[data-state="done"]`).waitFor({ timeout: 10000 });
  const nr = lastUser();
  const by2 = (/** @type {{ name: string; user: string }} */ c) => `${c.name}（@${c.user}）`;
  check(
    nr.type === '转帖 + 回复' && nr.repostedBy === by2(N.repostReply.reposter) && nr.originalAuthor === by2(N.repostReply) && nr.innerType === '回复' && JSON.stringify(nr.replyTo.handles) === JSON.stringify(N.repostReply.replyTo.map((u) => `@${u}`)),
    `解读的输入带上两层：${nr.repostedBy} 转发了 ${nr.originalAuthor} 回复 ${nr.replyTo.handles} 的那一条`,
  );
  check(String(lastBody().system).includes('转发本身不代表转发者的立场'), '提示词写明转发本身不代表转发者的立场');
  const dn = await diag();
  check(
    dn.text.includes(`页面上的帖子卡片（<article>）：${nestedTotal} 张，其中带 X 的卡片标记的 0 张、里面还套着一层 <article> 的 7 张`) &&
      dn.text.includes('转帖：5 张，其中带两个或三个徽章的 3 张（转帖 + 回复 1、转帖 + 引用 1、转帖 + 串帖中段 0、转帖 + 串帖续帖 1、转帖 + 未知 0），只有「转帖」的 2 张') &&
      dn.text.includes('判为「转帖」「回复」'),
    `「检查 X 页面」按最外层数卡片，数得出双标签的张数：${dn.text.split('\n').find((l) => l.startsWith('转帖：'))}`,
  );

  // ───────────────────────── 回复徽章的悬停预览 ─────────────────────────
  console.log('\n[X 上下文解读（DECISIONS §128）：鼠标在「回复」徽章上停满 0.4 秒弹出原帖；页面上显示过的零请求，没有的只取一次]');
  await nested.bringToFront();
  const statusReqs = () => requests.filter((r) => /^\/xpage\/\w+\/status\//.test(r.path));
  const statusBefore = statusReqs().length;
  check((await options.getByTestId('xcontext-preview').isChecked()) === true, '设置页"悬停预览原帖"默认勾着');
  const chip = (/** @type {string} */ el) => nested.locator(`#${el} ${HOST} .badge[data-kind="reply"]`);
  const card = (/** @type {string} */ el) => nested.locator(`#${el} ${HOST} .peek`);
  const away = () => nested.mouse.move(880, 5);
  const shownPeek = (/** @type {string} */ el) => card(el).waitFor({ state: 'visible', timeout: 5000 });
  const lineOf = async (/** @type {string} */ el, /** @type {string} */ key) => (await card(el).locator(`[data-peek-line="${key}"]`).textContent()) ?? '';
  await nested.waitForTimeout(700);
  check(statusReqs().length === statusBefore, '只是显示徽章：不预取，一个请求都没有');
  await chip(N.peekFar.el).hover();
  await nested.waitForTimeout(120);
  await away();
  await nested.waitForTimeout(700);
  check(statusReqs().length === statusBefore && (await nested.locator('.peek:popover-open').count()) === 0, '停了不到 0.4 秒就移开：不弹出，也不发请求');

  await chip(N.peekLinked.el).hover();
  await shownPeek(N.peekLinked.el);
  check((await lineOf(N.peekLinked.el, 'author')) === `${N.peekRoot.name} @${N.peekRoot.user}` && (await lineOf(N.peekLinked.el, 'text')).startsWith(N.peekRoot.text), `原帖就在页面上（连接线连着）：直接用，${await lineOf(N.peekLinked.el, 'author')}`);
  check((await lineOf(N.peekLinked.el, 'time')).includes('没有发请求') && statusReqs().length === statusBefore, '页面上显示过的：零请求');
  await away();
  await card(N.peekLinked.el).waitFor({ state: 'hidden', timeout: 3000 });
  check(true, '移开就收起');

  // 从开着的预览挪到另一个「回复」徽章，没停满又走了：前一张要收，后一张不弹
  await chip(N.peekLinked.el).hover();
  await shownPeek(N.peekLinked.el);
  const hop = await nested.evaluate((open) => {
    for (const host of document.querySelectorAll('[data-tubemuse="x-context"]')) {
      const r = host.shadowRoot?.querySelector('.badge[data-kind="reply"]')?.getBoundingClientRect();
      const at = r && { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
      if (at && host.closest('article[id]')?.id !== open && document.elementFromPoint(at.x, at.y) === host) return at;
    }
    return undefined;
  }, N.peekLinked.el);
  await nested.mouse.move(hop?.x ?? 0, hop?.y ?? 0);
  await nested.waitForTimeout(120);
  await away();
  await nested.waitForTimeout(700);
  check(!!hop && (await nested.locator('.peek:popover-open').count()) === 0 && statusReqs().length === statusBefore, '从开着的预览挪到另一个徽章又马上走开：前一张收了，后一张没弹、没发请求');

  await chip(N.peekFar.el).hover();
  await shownPeek(N.peekFar.el);
  await card(N.peekFar.el).locator('[data-peek-line="author"]').waitFor({ timeout: 5000 });
  const far = { author: await lineOf(N.peekFar.el, 'author'), text: await lineOf(N.peekFar.el, 'text'), time: await lineOf(N.peekFar.el, 'time') };
  check(far.author === `${X_PEEK_ORIGIN.name} @${X_PEEK_ORIGIN.user}` && /发布于 2026\/12\/2\d \d\d:05/.test(far.time) && far.time.includes('向 x.com 取的'), `页面上没有的：取来作者、发布时间（${far.author}，${far.time}）`);
  check(far.text.startsWith('<b>不是粗体</b> & <img src=x onerror="window.__xss=1"> 原帖第一行。') && far.text.endsWith('…') && [...far.text].length === 281, `正文只当文字显示，截到 280 字（${[...far.text].length - 1}）`);
  const inside = await card(N.peekFar.el).evaluate((p) => ({ b: p.querySelectorAll('p.body *').length, imgs: [...p.querySelectorAll('img')].map((i) => i.src), xss: /** @type {any} */ (window).__xss }));
  check(inside.b === 0 && inside.xss === undefined && inside.imgs.length === 1 && inside.imgs[0] === `${MOCK}/xpage/media/peek.png?name=small`, `原帖的 HTML 没有进页面；第一张图的缩略图：${inside.imgs.join(' ')}`);
  const sent = statusReqs().slice(statusBefore);
  check(sent.length === 1 && sent[0]?.method === 'GET' && sent[0].path === `/xpage/${N.peekFar.user}/status/${N.peekFar.id}` && Object.keys(sent[0].query).length === 0 && sent[0].body === '' && !JSON.stringify(sent[0].headers).includes(FAKE_KEY), `只发了一个请求：GET 这条回复自己的帖子页，不带参数、内容和 Key（${sent.map((r) => `${r.method} ${r.path}`).join(' ')}）`);
  const box = await nested.evaluate((el) => {
    const host = /** @type {HTMLElement} */ (document.getElementById(el)?.querySelector('[data-tubemuse="x-context"]'));
    const p = /** @type {HTMLElement} */ (host.shadowRoot?.querySelector('.peek'));
    const r = p.getBoundingClientRect();
    return { onScreen: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, onTop: document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2) === host };
  }, N.peekFar.el);
  check(box.onScreen && box.onTop, '预览整个在屏幕里，盖在别的卡片上面');
  await nested.screenshot({ path: join(shots, 'x-context-08-peek.png') });
  await away();
  await card(N.peekFar.el).waitFor({ state: 'hidden', timeout: 3000 });
  await chip(N.peekFar.el).hover();
  await shownPeek(N.peekFar.el);
  check((await lineOf(N.peekFar.el, 'author')) === far.author && statusReqs().length === statusBefore + 1, '同一条再停上来：用记着的结果，不再发请求');
  await away();

  for (const [c, why] of /** @type {const} */ ([[N.peekGone, '可能已删除、受保护，或账号停用'], [N.peekOdd, '没认出这段会话']])) {
    await chip(c.el).hover();
    await card(c.el).locator('[data-peek-line="missing"]').waitFor({ timeout: 5000 });
    const text = (await card(c.el).textContent()) ?? '';
    const link = await card(c.el).locator('a').evaluate((a) => ({ text: a.textContent, href: /** @type {HTMLAnchorElement} */ (a).href, rel: /** @type {HTMLAnchorElement} */ (a).rel, target: /** @type {HTMLAnchorElement} */ (a).target }));
    check(text.startsWith('原帖取不到') && text.includes(why) && link.text === '打开原帖会话' && link.href === `${MOCK}/xpage/${c.user}/status/${c.id}` && link.target === '_blank' && link.rel === 'noopener noreferrer', `${c.el}：照实写"原帖取不到"，给打开会话的链接（${text.slice(0, 60)}）`);
    // 鼠标移进预览里：不收起，点得到链接
    const at = await card(c.el).locator('a').boundingBox();
    await nested.mouse.move((at?.x ?? 0) + 4, (at?.y ?? 0) + 4);
    await nested.waitForTimeout(400);
    check(await card(c.el).isVisible(), `${c.el}：鼠标移进预览里不收起`);
    await away();
    await card(c.el).waitFor({ state: 'hidden', timeout: 3000 });
  }
  check(statusReqs().length === statusBefore + 3, `每条各取一次（${statusReqs().length - statusBefore}）`);

  console.log('\n[X 上下文解读（DECISIONS §128）：在设置里关掉悬停预览 → 停上来什么都不弹、一个请求都不发，徽章照旧]');
  await options.bringToFront();
  await options.getByTestId('xcontext-preview').uncheck();
  await nested.bringToFront();
  await nested.waitForFunction((el) => !!document.getElementById(el)?.querySelector('[data-tubemuse="x-context"]')?.shadowRoot?.querySelector('.badge[title]'), N.peekOff.el, { timeout: 5000 });
  await chip(N.peekOff.el).hover();
  await nested.waitForTimeout(900);
  check(statusReqs().length === statusBefore + 3 && (await nested.locator('.peek:popover-open').count()) === 0 && (await chip(N.peekOff.el).textContent()) === '回复', '关掉后：没有预览、没有请求，徽章还在，悬停提示回到判定依据');
  await options.bringToFront();
  await options.getByTestId('xcontext-preview').check();
  const peekSide = await nested.evaluate(() => ({ logs: /** @type {any} */ (window).__logs, clicks: /** @type {any} */ (window).__nativeClicks, opened: /** @type {any} */ (window).__opened }));
  check(peekSide.logs === 0 && peekSide.clicks === 0 && peekSide.opened === 0, `预览不往控制台写东西、不点 X 的东西、不打开帖子：${JSON.stringify(peekSide)}`);
  await nested.close();

  // ───────────────────────── 分组对话：回复不再标成独立帖 ─────────────────────────
  console.log('\n[X 上下文解读（DECISIONS §122）：父帖在上、回复紧挨在下，连接线只在父帖那一边——回复标「回复」，不标「独立帖」]');
  const V = X_TL_CONV;
  const conv = await open(`${MOCK}${X_TL_CONV_PATH}`);
  await conv.setViewportSize({ width: 900, height: 1000 });
  const convTotal = Object.keys(V).length;
  await conv.waitForFunction((n) => document.querySelectorAll('[data-tubemuse="x-context"]').length === n, convTotal, { timeout: 8000 });
  const convRead = () =>
    conv.evaluate(() =>
      Object.fromEntries(
        [...document.querySelectorAll('article')].map((a) => {
          const host = /** @type {HTMLElement | null} */ (a.querySelector('[data-tubemuse="x-context"]'));
          const badge = /** @type {HTMLElement | null} */ (host?.shadowRoot?.querySelector('.badge') ?? null);
          const hint = /** @type {HTMLElement | null} */ (host?.shadowRoot?.querySelector('.hint') ?? null);
          const chips = [...(host?.shadowRoot?.querySelectorAll('.badge') ?? [])].map((b) => b.textContent ?? '').join(' + ');
          return [a.id, { badge: badge?.textContent ?? '', chips, title: badge?.title || badge?.getAttribute('aria-description') || '', hint: !!hint && !hint.hidden, state: host?.dataset.state ?? '' }];
        }),
      ),
    );
  const v1 = await convRead();
  const convKinds = {
    [V.parent.el]: '独立帖',
    [V.reply.el]: '回复',
    [V.soloA.el]: '独立帖',
    [V.soloB.el]: '独立帖',
    [V.pseudoParent.el]: '独立帖',
    [V.pseudoReply.el]: '回复',
    [V.flowParent.el]: '独立帖',
    [V.flowReply.el]: '回复',
    [V.borderParent.el]: '独立帖',
    [V.borderReply.el]: '回复',
    [V.gradientParent.el]: '独立帖',
    [V.gradientReply.el]: '回复',
    [V.filledParent.el]: '独立帖',
    [V.filledReply.el]: '回复',
    [V.spanTop.el]: '独立帖',
    // 三条各是各的作者：上下都连着也是回复（DECISIONS §130）
    [V.spanMiddle.el]: '回复',
    [V.spanBottom.el]: '回复',
    [V.wrapperParent.el]: '独立帖',
    [V.wrapperReply.el]: '回复',
    [V.gapParent.el]: '独立帖',
    [V.gapReply.el]: '回复',
    // 连接线还没画出来
    [V.lateParent.el]: '独立帖',
    [V.lateReply.el]: '独立帖',
    [V.svgParent.el]: '独立帖',
    [V.svgReply.el]: '未知',
    [V.svgAbove.el]: '未知',
    [V.upParent.el]: '独立帖',
    [V.upReply.el]: '回复',
    [V.thr1.el]: '独立帖',
    [V.thr2.el]: '串帖中段',
    [V.thr3.el]: '串帖续帖',
    [V.farParent.el]: '独立帖',
    [V.farReply.el]: '独立帖',
    [V.noFaceParent.el]: '未知',
    [V.noFaceReply.el]: '未知',
    [V.tail.el]: '独立帖',
    [V.ring.el]: '独立帖',
    // 用户截图里的那一组：楼主的引用帖 → 别人的回复 → 楼主的回复
    [V.talkRoot.el]: '引用',
    [V.talkMiddle.el]: '回复',
    [V.talkLast.el]: '回复',
    [V.mixRoot.el]: '独立帖',
    [V.mixOwn1.el]: '回复',
    [V.mixOwn2.el]: '串帖中段',
    [V.mixLast.el]: '回复',
    [V.hidOwn1.el]: '回复',
    [V.hidOwn2.el]: '串帖续帖',
    [V.kol1.el]: '引用',
    [V.kol2.el]: '串帖中段',
    [V.kol3.el]: '串帖续帖',
  };
  for (const [el, want] of Object.entries(convKinds)) check(v1[el]?.badge === want, `${el}：${want}${v1[el]?.badge === want ? '' : `，实际是"${v1[el]?.badge ?? '（没有徽章）'}"`}`);
  check(
    v1[V.reply.el]?.title.includes('紧挨着的上一张卡片头像下方有连接线') === true && v1[V.reply.el].title.includes('这一张自己的头像上方没测到') && v1[V.parent.el]?.title.includes('头像下方有连接线') === true,
    `截图里的那一对：回复自己的 <article> 里没有线、也没有"回复 @某某"那一行，靠紧挨着的父帖对出来（${v1[V.reply.el]?.title}）`,
  );
  check(
    [V.pseudoReply, V.flowReply, V.borderReply, V.gradientReply, V.filledReply, V.wrapperReply].every((c) => v1[c.el]?.title.includes('紧挨着的上一张卡片头像下方有连接线')),
    '父帖的连接线换几种画法都认得出：伪元素（绝对定位的、跟着排版的）、块的边线、渐变背景、不是空的细块、画在 <article> 外面那一格的包装层上',
  );
  check(v1[V.gapReply.el]?.title.includes('头像上方有连接线（接在上一条下面）') === true && v1[V.gapParent.el]?.title.includes('头像下方有连接线') === true, '线画在两张卡片之间一个单独的空块里：上下两张都算测到了');
  check(v1[V.spanMiddle.el]?.title.includes('头像上下都有连接线') === true && !v1[V.spanMiddle.el].hint, '一条从头像后面穿过去的整线：上下各算一段（上面是别人发的，所以是回复）');
  check(
    v1[V.talkMiddle.el]?.title.includes('头像上下都有连接线；上面连着的那一条是别人发的') === true && !v1[V.talkMiddle.el].hint,
    `对话组中间别人的回复（DECISIONS §130）：标「回复」，没有"这是串帖中间一条"（${v1[V.talkMiddle.el]?.title}）`,
  );
  check(v1[V.mixOwn2.el]?.hint === true && !v1[V.mixOwn1.el]?.hint && v1[V.mixOwn1.el]?.title.includes('上面连着的那一条是别人发的') === true, '接在别人下面又自己续了一条：第一条是回复，第二条（上面是自己、下面是别人）是串帖中段');
  check(v1[V.hidOwn1.el]?.title.includes('认不出上面连着的那一条是谁发的，不当成串帖') === true && !v1[V.hidOwn1.el].hint, '上面那条不在页面上（隔着"显示更多回复"）：认不出作者，标「回复」并写明，不默认串帖');
  check(v1[V.thr2.el]?.title.includes('上方那一段是从上一张卡片的连接线对出来的') === true && v1[V.thr2.el].hint && !v1[V.thr3.el]?.hint, '串帖里线只画在每张的头像下方：中间那张仍是串帖中段（上方是对出来的），最后一张是串帖续帖');
  check(
    v1[V.kol1.el]?.chips === '引用' && v1[V.kol2.el]?.chips === '串帖中段 + 引用' && v1[V.kol3.el]?.chips === '串帖续帖 + 引用' && v1[V.kol2.el].hint && !v1[V.kol3.el].hint,
    `同一作者连排三条、每条各引用别人一条（DECISIONS §132）：${[V.kol1, V.kol2, V.kol3].map((c) => v1[c.el]?.chips).join(' / ')}`,
  );
  check(v1[V.kol3.el]?.title.includes('上面连着的那一条是同一作者发的；有内嵌的引用卡片') === true && v1[V.talkMiddle.el]?.chips === '回复', '依据里两层都写着；对话组中间别人的回复仍然只有「回复」');
  check(v1[V.upParent.el]?.title.includes('紧挨着的下一张卡片头像上方有连接线') === true, '线只画在回复的头像上方：父帖的"下面还连着帖子"也对得出来（它自己仍是独立帖）');
  check(v1[V.soloA.el]?.title.includes('头像上方也没有连接线') === true && v1[V.soloB.el]?.title.includes('头像上方也没有连接线') === true && v1[V.tail.el]?.badge === '独立帖', '普通的独立帖一张接一张：都还是「独立帖」，不因为挨着就变成别的');
  check(v1[V.farReply.el]?.title.includes('头像上方也没有连接线') === true, '父帖有线，但下一张隔着"显示更多回复"：不算紧挨着，不借这条线');
  check(v1[V.ring.el]?.title.includes('头像上方也没有连接线') === true && !v1[V.ring.el].title.includes('头像下方有连接线'), '头像外面套着一圈渐变色的边、角上有个小圆点：不当成连接线，仍是「独立帖」');
  check(
    v1[V.svgReply.el]?.title.includes('紧挨着的上一张卡片看不出有没有往下连的线') === true && v1[V.noFaceReply.el]?.title.includes('看不出有没有往下连的线') === true,
    '看不出来和确实没有分开：上一张的头像下方有认不出是不是线的东西（<svg> 画的）、或上一张没有头像 → 这一张标「未知」，不标「独立帖」',
  );
  check(v1[V.svgAbove.el]?.title.includes('头像上方有画出来的东西，认不出是不是连接线') === true, '这一张自己的头像上方有认不出的东西：标「未知」并写明原因');
  check((await conv.evaluate(() => /** @type {any} */ (window).__scrolls)) === 0, '贴徽章时不滚动页面');
  await conv.screenshot({ path: join(shots, 'x-context-06-conversation.png'), fullPage: true });

  console.log('\n[X 上下文解读（DECISIONS §122）：解读回复时带上父帖；一头测到连接线就算连着]');
  const convGo = async (/** @type {string} */ el) => {
    const before = xReqs().length;
    await conv.locator(`#${el} ${HOST} .row button`).click();
    await conv.locator(`#${el} ${HOST}[data-state="done"]`).waitFor({ timeout: 10000 });
    check(xReqs().length === before + 1, `${el}：点一次只发一个请求`);
    return lastUser();
  };
  const who = (/** @type {{ name: string; user: string }} */ c) => `${c.name}（@${c.user}）`;
  const vm = await convGo(V.talkMiddle.el);
  check(vm.type === '回复' && vm.replyTo?.post?.author === who(V.talkRoot) && typeof vm.thread !== 'object', `对话组中间的回复：类型是回复，带上它回复的那条引用帖，楼主在下面的回复不当成串帖（${JSON.stringify({ type: vm.type, thread: vm.thread })}）`);
  const vo = await convGo(V.mixOwn1.el);
  check(vo.type === '回复' && vo.replyTo?.post?.author === who(V.mixRoot) && vo.thread?.before?.length === 0 && vo.thread.after?.[0]?.startsWith(V.mixOwn2.text), '接在别人下面又自己续了一条：回复对象是上面那条，自己续的那条照样当下文带上');
  const kolQuote = /** @type {{ name: string; user: string; text: string }} */ (V.kol3.quote);
  const vk = await convGo(V.kol3.el);
  check(
    vk.type === '串帖续帖 + 引用' && String(vk.selfThread).startsWith('是') && vk.quotes === who(kolQuote) && vk.quote?.text?.startsWith(kolQuote.text) && vk.thread?.before?.length === 2 && vk.thread.before[1].startsWith(V.kol2.text),
    `串帖续帖又引用了别人：解读输入写着接着自己写的、引用了谁、串帖的前两条（${JSON.stringify({ type: vk.type, selfThread: vk.selfThread, quotes: vk.quotes })}）`,
  );
  const vr = await convGo(V.reply.el);
  check(vr.type === '回复' && typeof vr.replyTo === 'object' && vr.replyTo.post?.author === who(V.parent) && String(vr.replyTo.post?.text).startsWith(V.parent.text), `截图里的那一对：解读回复时带上了父帖（作者、正文）：${vr.replyTo?.post?.author}`);
  const vp = await convGo(V.pseudoReply.el);
  check(vp.type === '回复' && vp.replyTo?.post?.author === who(V.pseudoParent), '连接线是伪元素画的那一对：同样带上父帖');
  const vw = await convGo(V.wrapperReply.el);
  check(vw.type === '回复' && vw.replyTo?.post?.author === who(V.wrapperParent), '连接线画在 <article> 外面的那一对：同样带上父帖');
  const vu = await convGo(V.upReply.el);
  check(vu.type === '回复' && vu.replyTo?.post?.author === who(V.upParent), '线只在回复这一边的那一对：同样带上父帖');
  const vt = await convGo(V.thr2.el);
  check(vt.type === '串帖中段' && typeof vt.thread === 'object' && vt.thread.before[0]?.startsWith(V.thr1.text) && vt.thread.after[0]?.startsWith(V.thr3.text), '串帖中段（线只画在下方）：上面、下面紧挨着的同一作者的帖子带上了');
  const vf = await convGo(V.farReply.el);
  check(vf.type === '独立帖' && typeof vf.replyTo !== 'object' && typeof vf.thread !== 'object' && !JSON.stringify(vf).includes(V.farParent.text), `隔着"显示更多回复"的那一张：不带上面那条（${JSON.stringify({ replyTo: vf.replyTo, thread: vf.thread })}）`);
  const vs = await convGo(V.svgReply.el);
  check(vs.type === '未知' && !JSON.stringify(vs).includes(V.svgParent.text), '标「未知」的那一张：不把上一张当成它回复的对象（没测到连着）');

  console.log('\n[X 上下文解读（DECISIONS §122）：「检查 X 页面」看得出哪些是靠相邻卡片对出来的、线是怎么画的]');
  const d5 = await diag();
  check(d5.verdict.startsWith(`正常：这一页有 ${convTotal} 个徽章`), `分组对话的时间线：${d5.verdict}`);
  check(
    d5.text.includes('上方的连接靠上一张卡片对出来的 10 张，下方的连接靠下一张对出来的 1 张') && d5.text.includes('上下都连着的 7 张：上面那一条是同一作者的 3 张（算串帖中段），是别人的 3 张、认不出是谁的 1 张（都算回复）') && d5.text.includes('只有上面连着的 15 张：上面那一条是同一作者的 3 张（算串帖续帖），是别人的 12 张、认不出是谁的 0 张（都算回复）') && d5.text.includes('「引用」和别的徽章并排的 2 张（回复 + 引用 0、串帖中段 + 引用 1、串帖续帖 + 引用 1）') && d5.text.includes('看不出来的原因：没找到头像 1 张、那个位置上有认不出的东西 1 张、上一张看不出来 2 张') && d5.text.includes('看不出头像上方有没有连接线的 4 张'),
    `明细：有几张是靠跨卡片对账救回来的、看不出来各是什么原因（${d5.text.split('\n').find((l) => l.startsWith('连接线：'))}）`,
  );
  check(d5.text.includes('连接线怎么画的：卡片里的细块 19 张、块的边线 1 张、渐变背景 1 张、伪元素 3 张、画在卡片外面 3 张'), `明细：连接线各是怎么画的（${d5.text.split('\n').find((l) => l.startsWith('连接线怎么画的'))}）`);
  check(
    d5.text.includes('连接线：头像上方有（靠上一张卡片对出来的）') && /和上一张卡片紧挨着（两张之间空 \d+ px/.test(d5.text) && /头像在卡片里 x=\d+ y=\d+、40×40/.test(d5.text) && /卡片里的伪元素 2×\d+，相对头像 x=19 y=\d+/.test(d5.text),
    '结构摘要里每张卡片写了位置（卡片和头像的大小、和上一张隔多远）、上下的连接线是自己测到的还是对出来的、认出的线相对头像在哪儿',
  );
  check(
    /（::after 2×\d+ 绝对定位 相对这个块 x=19 y=56 有底色）/.test(d5.text) && d5.text.includes('这张卡片外面的包装层：') && d5.text.includes('<article>（这张卡片，结构见上）') && d5.text.includes('和上一张卡片之间隔着的块：'),
    '结构摘要覆盖伪元素的相对位置、卡片外面的包装层、两张卡片之间隔着的块',
  );
  const convLeaks = Object.values(V).flatMap((c) => [c.user, c.name, c.id, c.text.slice(0, 6)]);
  check(convLeaks.concat(['/status/', '/xpage/', '显示更多回复']).every((x) => !d5.text.includes(x)), '检查结果里没有帖子的文字、名字、用户名、链接和帖子 ID');

  console.log('\n[X 上下文解读（DECISIONS §130）：对话组中间的回复，悬停照样预览原帖——原帖就在上面，零请求]');
  await conv.bringToFront();
  const talkBefore = statusReqs().length;
  await conv.locator(`#${V.talkMiddle.el} ${HOST} .badge[data-kind="reply"]`).hover();
  const talkPeek = conv.locator(`#${V.talkMiddle.el} ${HOST} .peek`);
  await talkPeek.waitFor({ state: 'visible', timeout: 5000 });
  const talkText = (await talkPeek.textContent()) ?? '';
  check(talkText.startsWith(`${V.talkRoot.name} @${V.talkRoot.user}`) && talkText.includes(V.talkRoot.text) && !talkText.includes('引用里的原帖正文') && talkText.includes('没有发请求') && statusReqs().length === talkBefore, `弹出上面那条引用帖自己的作者和正文，没有发请求（${talkText.slice(0, 60)}）`);
  await conv.mouse.move(880, 5);
  await talkPeek.waitFor({ state: 'hidden', timeout: 3000 });

  console.log('\n[X 上下文解读（DECISIONS §122）：连接线后到、被拿掉、元素换了帖子——不沿用已经过时的判定]');
  await conv.bringToFront();
  await conv.evaluate(() => /** @type {any} */ (window).__drawLate());
  await conv.waitForFunction((el) => document.querySelector(`#${el} [data-tubemuse="x-context"]`)?.shadowRoot?.querySelector('.badge')?.textContent === '回复', V.lateReply.el, { timeout: 8000 });
  const v2 = await convRead();
  check(v2[V.lateReply.el]?.badge === '回复' && v2[V.lateParent.el]?.title.includes('头像下方有连接线') === true, '连接线后画出来（画在 <article> 外面，只换了包装层的 class，<article> 里的 DOM 没动）：下面那张从「独立帖」改成「回复」');
  await conv.evaluate((el) => /** @type {any} */ (window).__eraseLine(el), V.parent.el);
  await conv.waitForFunction((el) => document.querySelector(`#${el} [data-tubemuse="x-context"]`)?.shadowRoot?.querySelector('.badge')?.textContent === '独立帖', V.reply.el, { timeout: 8000 });
  check((await convRead())[V.reply.el]?.title.includes('头像上方也没有连接线') === true, '连接线没了（只改了那条线的 style，没有增删元素）：下面那张改回「独立帖」，不沿用原来的「回复」');
  // 元素换了帖子：先解读过的那一张，换成另一条之后不留着上一条的解读结果
  check((await convRead())[V.farReply.el]?.state === 'done', '（准备）这张卡片上有上一条的解读结果');
  await conv.evaluate(([el, user, id, text]) => /** @type {any} */ (window).__reuse(el, user, id, text), [V.farReply.el, X_TL_CONV_REUSED.user, X_TL_CONV_REUSED.id, X_TL_CONV_REUSED.text]);
  await conv.waitForFunction((el) => /** @type {HTMLElement | null} */ (document.querySelector(`#${el} [data-tubemuse="x-context"]`))?.dataset.state !== 'done', V.farReply.el, { timeout: 8000 });
  const vx = await convGo(V.farReply.el);
  check(vx.post.author.endsWith(`（@${X_TL_CONV_REUSED.user}）`) && vx.post.text.startsWith(X_TL_CONV_REUSED.text), 'X 复用同一个元素装了另一条帖子（只改了链接和文字）：重读，上一条的解读结果不留在这张卡片上，再点解读的是新的这一条');
  // 虚拟滚动：串帖中间那条的上一条滚过去、被 X 拿掉了，看清过的不退回「回复」
  await conv.evaluate((el) => /** @type {any} */ (window).__dropAbove(el), V.mixOwn2.el);
  await conv.waitForTimeout(1200);
  const v3 = await convRead();
  check(v3[V.mixOwn1.el] === undefined && v3[V.mixOwn2.el]?.badge === '串帖中段' && v3[V.mixOwn2.el].hint, `上一条不在页面上了：真串帖中段还是串帖中段（${v3[V.mixOwn2.el]?.title}）`);
  const convSide = await conv.evaluate(() => ({ logs: /** @type {any} */ (window).__logs, clicks: /** @type {any} */ (window).__nativeClicks, opened: /** @type {any} */ (window).__opened }));
  check(convSide.logs === 0 && convSide.clicks === 0 && convSide.opened === 0, `不往控制台写东西、不点页面上的东西、点「解读」不会打开帖子：${JSON.stringify(convSide)}`);
  await conv.close();

  const d3 = await diag();
  check(d3.verdict.includes('没有哪个标签页里的 TubeMuse 页面脚本应答') && d3.verdict.includes('刷新一次') && d3.verdict.includes('网站访问权限') && d3.text === '', '没有开着 X 的标签页（或页面是扩展更新前打开的）：照实说，并写明怎么办');
  await panel.bringToFront();
}
