// @ts-check
// 帖子页上的 X 功能（DECISIONS §133）：仿 X 帖子页（tests/e2e/x-post-pages.mjs，结构照登录后的真实帖子页写）上的类型徽章、「解读」、
// 「回复」悬停预览、隐藏广告帖、「检查 X 页面」，以及站内跳转（不刷新页面）和点开图片的看图层。判定规则和首页时间线是同一套。
import { join } from 'node:path';
import { check, MOCK, shots } from '../harness.mjs';
import { X_POST_A, X_POST_B, X_POST_C, X_POST_D, X_POST_FAR, X_POST_HOME, X_POST_HOME_PATH, X_POST_PATHS, X_POST_SWAPPED, X_POST_SWAPPED_HTML } from '../x-post-pages.mjs';

/** @param {import('../harness.mjs').Harness} t */
export async function xPost(t) {
  const { context, options, requests, consoleErrors } = t;
  const panel = await t.openPanel();
  const HOST = '[data-tubemuse="x-context"]';
  const [A, B, C, D, H] = [X_POST_A, X_POST_B, X_POST_C, X_POST_D, X_POST_HOME];
  const P = X_POST_PATHS;
  const farLast = /** @type {(typeof X_POST_FAR)[number]} */ (X_POST_FAR.at(-1));
  const xReqs = () => requests.filter((r) => r.path === '/anthropic/v1/messages' && r.body.includes('X 帖子解读员'));
  const open = async (/** @type {string} */ path) => {
    const [page] = await Promise.all([context.waitForEvent('page'), panel.evaluate((u) => /** @type {any} */ (globalThis).chrome.tabs.create({ url: u, active: true }), `${MOCK}${path}`)]);
    page.on('pageerror', (e) => consoleErrors.push(`x-post pageerror: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && consoleErrors.push(`x-post: ${m.text()}`));
    await page.waitForLoadState('load');
    return page;
  };
  /** 每张卡片：徽章（几个并排的用 + 连起来）、判定依据、高度、徽章是不是就在操作栏上面 @param {import('playwright').Page} page */
  const read = (page) =>
    page.evaluate(() =>
      Object.fromEntries(
        [...document.querySelectorAll('article[id]')].map((a) => {
          const hosts = a.querySelectorAll('[data-tubemuse="x-context"]');
          const badges = /** @type {HTMLElement[]} */ ([...(hosts[0]?.shadowRoot?.querySelectorAll('.badge') ?? [])]);
          const go = /** @type {HTMLButtonElement | null | undefined} */ (hosts[0]?.shadowRoot?.querySelector('.row button'));
          return [
            a.id,
            {
              hosts: hosts.length,
              badge: badges.map((b) => b.textContent).join('+'),
              title: badges.map((b) => b.title || b.getAttribute('aria-description') || '').join(' '),
              button: go && !go.hidden ? (go.textContent ?? '') : '',
              aboveBar: hosts[0]?.nextElementSibling?.getAttribute('aria-label') === '24 条回复、36 转帖',
              height: Math.round(a.getBoundingClientRect().height),
            },
          ];
        }),
      ),
    );
  /** 等到这几张的徽章是想要的样子；等不到就照实报现在是什么 @param {import('playwright').Page} page @param {Record<string, string>} want */
  const settle = async (page, want) => {
    await page
      .waitForFunction(
        (w) => Object.entries(w).every(([id, b]) => [...(document.getElementById(id)?.querySelector('[data-tubemuse="x-context"]')?.shadowRoot?.querySelectorAll('.badge') ?? [])].map((x) => x.textContent).join('+') === b),
        want,
        { timeout: 8000 },
      )
      .catch(() => undefined);
    return read(page);
  };
  /** @param {Awaited<ReturnType<typeof read>>} got @param {string} id @param {string} badge @param {string} what */
  const is = (got, id, badge, what) => check(got[id]?.badge === badge, `${what}：${badge || '没有徽章'}${got[id]?.badge === badge ? '' : `，实际是"${got[id]?.badge}"（${got[id]?.title}）`}`);
  const diag = async () => {
    await options.bringToFront();
    await options.getByTestId('xcontext-diag').click();
    await options.waitForFunction(() => !(/** @type {HTMLButtonElement} */ (document.querySelector('[data-testid="xcontext-diag"]')).disabled) && !!document.querySelector('[data-testid="xcontext-diag-text"]'), null, { timeout: 8000 });
    return { verdict: (await options.getByTestId('xcontext-diag-verdict').textContent()) ?? '', text: await options.getByTestId('xcontext-diag-text').inputValue() };
  };
  const quiet = async (/** @type {import('playwright').Page} */ page, /** @type {string} */ where) => {
    const s = await page.evaluate(() => ({ logs: /** @type {any} */ (window).__logs, clicks: /** @type {any} */ (window).__nativeClicks }));
    check(s.logs === 0 && s.clicks === 0, `${where}：不点 X 的任何东西，不往控制台写：${JSON.stringify(s)}`);
  };
  // 这一节要解读几条：先把每日上限调高（下一节 x-author 开头也是这么做的）
  await panel.evaluate(async () => {
    const c = /** @type {any} */ (globalThis).chrome;
    const { settings } = await c.storage.local.get('settings');
    await c.storage.local.set({ settings: { ...settings, llm: { ...settings.llm, dailyBudgetUsd: 5 } } });
  });

  // ───────────────────────── 徽章 ─────────────────────────
  console.log('\n[X 帖子页（DECISIONS §133）：主帖、上面的原帖、回复区每张卡片都有徽章，规则和时间线一致]');
  const page = await open(P.a);
  await page.setViewportSize({ width: 900, height: 3000 });
  const wantA = {
    [A.parent.el]: '引用',
    [A.main.el]: '回复',
    [A.r1.el]: '回复',
    [A.g1.el]: '回复',
    [A.g2.el]: '回复',
    [A.h1.el]: '回复',
    [A.h2.el]: '回复',
    [A.h3.el]: '回复',
    [A.own1.el]: '串帖续帖',
    [A.own2.el]: '串帖中段',
    [A.own3.el]: '串帖续帖',
    [A.rq.el]: '回复+引用',
  };
  const a1 = await settle(page, wantA);
  const whatA = /** @type {Record<string, string>} */ ({
    [A.parent.el]: '主帖上面被回复的那条（自己又引用了别人）',
    [A.main.el]: '主帖，上面连着别人的帖子',
    [A.r1.el]: '直接回复主帖的（X 不画连接线）',
    [A.g1.el]: '对话组上面那条',
    [A.g2.el]: '对话组里楼主回他',
    [A.h1.el]: '三人对话组第一条',
    [A.h2.el]: '三人对话组中间那条（上下都有线，上面是别人）',
    [A.h3.el]: '三人对话组最后一条',
    [A.own1.el]: '楼主自己在主帖下面接着写的',
    [A.own2.el]: '楼主接着写、下面还连着自己的',
    [A.own3.el]: '楼主接着写的最后一条',
    [A.rq.el]: '回复里又引用了别人',
  });
  for (const [id, badge] of Object.entries(wantA)) is(a1, id, badge, whatA[id] ?? id);
  check(Object.keys(wantA).every((id) => a1[id]?.hosts === 1 && a1[id].aboveBar && a1[id].button === '解读'), '每张一块，都在自己操作栏的正上方，都有「解读」（主帖的不会跑进回复框里）');
  check(a1[A.main.el]?.title.includes('头像上方有连接线') === true && a1[A.main.el]?.title.includes('上面连着的那一条是别人发的') === true, `主帖的依据和时间线上一样是连接线加作者：${a1[A.main.el]?.title}`);
  check(a1[A.r1.el]?.title.includes('直接回复主帖') === true, `没有连接线的直接回复，依据写明是按位置认的：${a1[A.r1.el]?.title}`);

  console.log('\n[X 帖子页：回复区里的广告整张藏起来，不留空白]');
  await page.waitForFunction((id) => document.getElementById(id)?.getBoundingClientRect().height === 0, A.ad.el, { timeout: 8000 });
  const gap = await page.evaluate((ids) => {
    const [up, ad, down] = ids.map((id) => /** @type {HTMLElement} */ (document.getElementById(id)?.closest('li')).getBoundingClientRect());
    return { ad: ad?.height, gap: Math.round((down?.top ?? 0) - (up?.bottom ?? 0)) };
  }, [A.r1.el, A.ad.el, A.g1.el]);
  check(gap.ad === 0 && Math.abs(gap.gap) <= 1, `广告那一格高度是 0，下一条紧接着补上来（${JSON.stringify(gap)}）`);
  check(a1[A.ad.el]?.hosts === 0 && Object.keys(wantA).every((id) => (a1[id]?.height ?? 0) > 50), '广告上不加徽章；别的卡片一张都没被藏');
  await page.screenshot({ path: join(shots, 'x-post-01-badges.png') });

  console.log('\n[X 帖子页：「检查 X 页面」报出这一页是帖子页、徽章分布、隐藏了几张广告]');
  const dA = await diag();
  const postLine = dA.text.split('\n').find((l) => l.startsWith('这一页是帖子页：')) ?? '';
  const inReplies = Object.keys(await read(page)).filter((id) => ![A.parent.el, A.main.el, A.ad.el, A.rec.el].includes(id)).length;
  check(dA.verdict.startsWith('正常：') && dA.verdict.includes('藏了 1 张广告帖'), `结论：${dA.verdict}`);
  check(postLine.includes('认出了主帖') && postLine.includes(`回复区里的 ${inReplies} 张`) && postLine.includes('主帖作者自己接着写的 2 张，算串帖'), `明细第一行：${postLine}`);
  check(/类型（转帖按里面那一条算）：独立帖 0、回复 \d+、引用 1、/.test(dA.text) && dA.text.includes('开着，这一页现在藏着 1 张'), '类型分布和隐藏广告的行在帖子页照样有');
  check([A.main, A.parent, A.r1, A.ad].every((c) => !dA.text.includes(c.user) && !dA.text.includes(c.text.slice(0, 8))) && !dA.text.includes('/status/'), '检查结果里没有帖子的文字、用户名和链接');

  // ───────────────────────── 解读、预览 ─────────────────────────
  console.log('\n[X 帖子页：点直接回复的「解读」→ 带上主帖；点主帖的「解读」→ 带上它回复的那条]');
  await page.bringToFront();
  const interpret = async (/** @type {string} */ el) => {
    const before = xReqs().length;
    await page.locator(`#${el} ${HOST} .row button`).click();
    await page.locator(`#${el} ${HOST}[data-state="done"]`).waitFor({ timeout: 10000 });
    check(xReqs().length === before + 1, `${el}：点一次只发一个请求`);
    const u = String(JSON.parse(xReqs().at(-1)?.body ?? '{}').messages?.[0]?.content ?? '');
    return JSON.parse(u.slice(u.indexOf('\n') + 1));
  };
  const who = (/** @type {{ name: string; user: string }} */ c) => `${c.name}（@${c.user}）`;
  const ir = await interpret(A.r1.el);
  check(ir.type === '回复' && ir.post.author === who(A.r1) && ir.replyTo?.post?.author === who(A.main) && String(ir.replyTo.post.text).startsWith('楼主回应上面那条'), `直接回复：${ir.type}，原帖是主帖 ${ir.replyTo?.post?.author}`);
  const im = await interpret(A.main.el);
  check(im.type === '回复' && im.post.author === who(A.main) && im.replyTo?.post?.author === who(A.parent), `主帖：作者 ${im.post.author}，回复的是 ${im.replyTo?.post?.author}`);
  check(im.post.text.includes('第二段讲理由') && !JSON.stringify(im).includes('pp_me') && !JSON.stringify(im).includes('查看引用'), '主帖的正文完整；回复框、你自己的用户名、按钮上的字都没有带进去');

  console.log('\n[X 帖子页：鼠标停在「回复」徽章上 → 弹出主帖，页面上有的不发请求]');
  const statusReqs = () => requests.filter((r) => /^\/xpage\/\w+\/status\//.test(r.path)).length;
  const peekOf = async (/** @type {import('playwright').Page} */ on, /** @type {string} */ el) => {
    await on.locator(`#${el} ${HOST} .badge[data-kind="reply"]`).hover();
    const box = on.locator(`#${el} ${HOST} .peek`);
    await box.waitFor({ state: 'visible', timeout: 5000 });
    const text = (await box.textContent()) ?? '';
    await on.mouse.move(880, 5);
    await box.waitFor({ state: 'hidden', timeout: 3000 });
    return text;
  };
  const sent0 = statusReqs();
  const pk = await peekOf(page, A.r1.el);
  check(pk.startsWith(`${A.main.name} @${A.main.user}`) && pk.includes('先说结论') && pk.includes('没有发请求'), `直接回复：弹出的是主帖（${pk.slice(0, 40)}）`);
  const pk2 = await peekOf(page, A.h2.el);
  check(pk2.startsWith(`${A.h1.name} @${A.h1.user}`), `对话组里的：弹出的是上面连着的那一条（${pk2.slice(0, 30)}）`);
  const pkMain = await peekOf(page, A.main.el);
  check(pkMain.startsWith(`${A.parent.name} @${A.parent.user}`), `主帖自己的「回复」：弹出的是它上面那条（${pkMain.slice(0, 30)}）`);

  console.log('\n[X 帖子页：往下滚，主帖被 X 从页面上拿掉之后，新加载的回复仍标「回复」、仍能预览主帖]');
  await page.setViewportSize({ width: 900, height: 900 });
  const wheelTo = async (/** @type {string} */ el) => {
    // 只等它出现不够：上面那些卡片贴上徽章会变高，把刚出现的又推出去、被拿掉。滚到整张在屏幕里、过一会儿还在才算
    const inView = () =>
      page.evaluate((id) => {
        const r = document.getElementById(id)?.getBoundingClientRect();
        return !!r && r.top >= 0 && r.bottom <= innerHeight;
      }, el);
    await page.mouse.move(300, 400);
    for (let i = 0; i < 80; i++) {
      if (await inView()) {
        await page.waitForTimeout(500);
        if (await inView()) return;
      }
      await page.mouse.wheel(0, 300);
      await page.waitForTimeout(80);
    }
  };
  await wheelTo(farLast.el);
  const a2 = await settle(page, { [farLast.el]: '回复' });
  check((await page.locator(`#${A.main.el}`).count()) === 0, '（主帖已经不在页面上）');
  is(a2, farLast.el, '回复', '滚到最后才加载的直接回复');
  const pkFar = await peekOf(page, farLast.el);
  check(pkFar.startsWith(`${A.main.name} @${A.main.user}`) && pkFar.includes('没有发请求'), '预览的仍是主帖，用的是记着的内容');
  await wheelTo(A.rec.el);
  const a3 = await settle(page, { [A.rec.el]: '独立帖' });
  is(a3, A.rec.el, '独立帖', '回复区之后另起一段标题下面推荐的帖子，不算回复');
  is(a3, farLast.el, '回复', '标题上面的照旧');
  check(statusReqs() === sent0, '这几次预览一个请求都没发');

  // ───────────────────────── 元素换内容 ─────────────────────────
  console.log('\n[X 帖子页：藏过广告的那一格换成正常回复 → 马上显示，徽章也有]');
  for (let i = 0; i < 60 && (await page.evaluate(() => scrollY)) > 0; i++) {
    await page.mouse.wheel(0, -600);
    await page.waitForTimeout(60);
  }
  await page.waitForFunction((id) => document.getElementById(id)?.getBoundingClientRect().height === 0, A.ad.el, { timeout: 8000 });
  const back = await settle(page, { [A.main.el]: '回复', [A.r1.el]: '回复' });
  is(back, A.r1.el, '回复', '滚回来重新加载的直接回复');
  await page.evaluate(([id, html]) => /** @type {any} */ (window).__swapAd(id, html), [A.ad.el, X_POST_SWAPPED_HTML]);
  const sw = await settle(page, { [X_POST_SWAPPED.el]: '回复' });
  check((sw[X_POST_SWAPPED.el]?.height ?? 0) > 50, `换上来的正常回复看得见（高 ${sw[X_POST_SWAPPED.el]?.height}）`);
  is(sw, X_POST_SWAPPED.el, '回复', '换上来的正常回复');
  await quiet(page, '帖子页');
  await page.close();

  // ───────────────────────── 主帖的几种情况 ─────────────────────────
  console.log('\n[X 帖子页：主帖是串帖中间一条]');
  const pb = await open(P.b);
  await pb.setViewportSize({ width: 900, height: 1600 });
  const b1 = await settle(pb, { [B.t1.el]: '独立帖', [B.main.el]: '串帖中段', [B.t3.el]: '串帖续帖', [B.other.el]: '回复' });
  is(b1, B.t1.el, '独立帖', '串帖第一条（和时间线上一样）');
  is(b1, B.main.el, '串帖中段', '主帖上面连着自己的、下面自己又接着写');
  is(b1, B.t3.el, '串帖续帖', '主帖下面自己接着写的那条');
  is(b1, B.other.el, '回复', '别人的回复');
  await pb.close();

  console.log('\n[X 帖子页：主帖绝不当广告藏掉——名字叫「广告」、正文也是「广告」的主帖照样显示]');
  const pc = await open(P.c);
  await pc.setViewportSize({ width: 900, height: 1600 });
  await pc.waitForFunction((id) => document.getElementById(id)?.getBoundingClientRect().height === 0, C.ad.el, { timeout: 8000 });
  const c1 = await settle(pc, { [C.main.el]: '引用', [C.r1.el]: '回复' });
  const everHidden = await pc.evaluate((id) => /** @type {any} */ (window).__measured[id], C.main.el);
  check((c1[C.main.el]?.height ?? 0) > 100 && Array.isArray(everHidden) && everHidden.every((/** @type {number} */ h) => h > 100), `主帖一直看得见（量到的高度：${JSON.stringify(everHidden)}），紧跟在下面的广告藏了`);
  is(c1, C.main.el, '引用', '主帖引用了别人（引用卡片里的链接排在自己的链接前面，不会认错）');
  // 主帖自己的链接也没了、右上角还多出「广告」：两条都像广告，仍然不藏
  await pc.evaluate((id) => {
    const a = /** @type {HTMLElement} */ (document.getElementById(id));
    a.querySelectorAll('.date > span > a, a[aria-label="图像"], .quote a').forEach((e) => e.remove());
    a.querySelector('.corner')?.insertAdjacentHTML('afterbegin', '<a href="/xpage/pp_u51">广告</a>');
  }, C.main.el);
  await pc.waitForTimeout(700);
  check(((await read(pc))[C.main.el]?.height ?? 0) > 80, '主帖的时间链接没读到、旁边又有「广告」字样：仍然不藏');
  await pc.close();

  console.log('\n[X 帖子页：主帖上面那条看不到了 → 主帖标「未知」，不硬说是独立帖]');
  const pd = await open(P.d);
  const d1 = await settle(pd, { [D.main.el]: '未知', [D.r1.el]: '回复' });
  is(d1, D.main.el, '未知', '上面只剩一句"不再存在"的主帖');
  is(d1, D.r1.el, '回复', '它下面的回复');
  await pd.close();

  // ───────────────────────── 站内跳转 ─────────────────────────
  console.log('\n[X 帖子页：从首页点进帖子页、再点进另一条、再回首页——页面不刷新，每次都重新标]');
  const nav = await open(X_POST_HOME_PATH);
  // 高一点：要核对的几张一次都在页面上
  await nav.setViewportSize({ width: 900, height: 3000 });
  const wantH = { [H.first.el]: '独立帖', [H.toC.el]: '引用', [H.last.el]: '独立帖' };
  const h1 = await settle(nav, wantH);
  for (const [id, b] of Object.entries(wantH)) is(h1, id, b, `首页 ${id}`);
  await nav.evaluate(() => (/** @type {any} */ (window).__same = true));
  const go = (/** @type {string} */ path) => nav.evaluate(([p, w]) => /** @type {any} */ (window).__go(p, w), /** @type {[string, number]} */ ([path, 900]));
  const stale = () => nav.evaluate(() => /** @type {any} */ (window).__stale);
  await go(P.a);
  const s1 = await stale();
  check(Object.entries(wantH).every(([id, b]) => s1[id] === b), `网址先变成帖子页、首页的列表还没换走的那一会儿：首页的卡片不会被错标成「回复」（${JSON.stringify(s1)}）`);
  const n1 = await settle(nav, { [A.main.el]: '回复', [A.r1.el]: '回复', [A.own1.el]: '串帖续帖' });
  is(n1, A.main.el, '回复', '点进帖子页后的主帖');
  is(n1, A.r1.el, '回复', '点进帖子页后的直接回复');
  is(n1, A.own1.el, '串帖续帖', '点进帖子页后楼主接着写的');
  check(n1[A.ad.el]?.height === 0, '点进来之后广告也藏了');
  await go(P.b);
  const s2 = await stale();
  check(s2[A.r1.el] === '回复' && s2[A.main.el] === '回复' && s2[A.own1.el] === '串帖续帖', '点进另一条、旧的还没换走时：旧的那一页标的不变');
  const n2 = await settle(nav, { [B.main.el]: '串帖中段', [B.t3.el]: '串帖续帖', [B.other.el]: '回复' });
  is(n2, B.main.el, '串帖中段', '换到另一条帖子后的主帖');
  is(n2, B.t3.el, '串帖续帖', '换到另一条帖子后，主帖作者接着写的');
  is(n2, B.other.el, '回复', '换到另一条帖子后，别人的回复');
  await go('/xpage/home');
  const s3 = await stale();
  check(s3[B.other.el] === '回复' && s3[B.main.el] === '串帖中段', '回首页、旧的还没换走时：帖子页标的不变');
  const n3 = await settle(nav, wantH);
  for (const [id, b] of Object.entries(wantH)) is(n3, id, b, `回到首页 ${id}`);
  check(n3[H.ad.el]?.height === 0 && (await nav.evaluate(() => /** @type {any} */ (window).__same)) === true, '首页的广告也藏着；从头到尾页面没有刷新过');

  console.log('\n[X 帖子页：点开图片 → 右边那一栏的会话也有徽章，底下的首页照旧]');
  await nav.evaluate((p) => /** @type {any} */ (window).__openPhoto(p), P.c);
  const v1 = await settle(nav, { [`v-${C.main.el}`]: '引用', [`v-${C.r1.el}`]: '回复', ...wantH });
  is(v1, `v-${C.main.el}`, '引用', '看图层里的主帖');
  is(v1, `v-${C.r1.el}`, '回复', '看图层里的直接回复');
  check(v1[`v-${C.ad.el}`]?.height === 0 && v1[H.ad.el]?.height === 0, '看图层里的广告藏了，底下首页的广告也没有冒出来');
  check(Object.entries(wantH).every(([id, b]) => v1[id]?.badge === b), '底下首页的徽章没有变');
  await nav.evaluate(() => /** @type {any} */ (window).__closePhoto('/xpage/home'));
  await nav.waitForTimeout(700);
  check(Object.entries(wantH).every(([id, b]) => b === '' || id in v1) && (await settle(nav, wantH))[H.first.el]?.badge === '独立帖', '关掉看图层：首页照旧');

  // ───────────────────────── 开关 ─────────────────────────
  console.log('\n[X 帖子页：设置里的几个开关在这里同样生效]');
  await go(P.a);
  await settle(nav, { [A.main.el]: '回复', [A.r1.el]: '回复' });
  /** 勾 / 取消一项，等它写进设置再往下走：设置页的勾选框要等上一项存好、重画之后才认下一次点击 */
  const toggle = async (/** @type {string} */ testId, /** @type {'enabled' | 'hideAds' | 'replyPreview'} */ key, /** @type {boolean} */ on) => {
    await options.getByTestId(testId).setChecked(on);
    await options.waitForFunction(
      async ([k, v]) => (await /** @type {any} */ (globalThis).chrome.storage.local.get('settings')).settings?.xContext?.[/** @type {string} */ (k)] === v,
      /** @type {[string, boolean]} */ ([key, on]),
      { timeout: 5000 },
    );
    await options.waitForTimeout(100);
  };
  await options.bringToFront();
  await toggle('xcontext-hide-ads', 'hideAds', false);
  await toggle('xcontext-preview', 'replyPreview', false);
  await nav.bringToFront();
  await nav.waitForFunction((id) => (document.getElementById(id)?.getBoundingClientRect().height ?? 0) > 50, A.ad.el, { timeout: 8000 });
  check(true, '关掉"隐藏广告帖"：广告马上回来');
  await nav.waitForFunction((el) => !!document.getElementById(el)?.querySelector('[data-tubemuse="x-context"]')?.shadowRoot?.querySelector('.badge[title]'), A.r1.el, { timeout: 5000 });
  await nav.locator(`#${A.r1.el} ${HOST} .badge[data-kind="reply"]`).hover();
  await nav.waitForTimeout(900);
  check((await nav.locator('.peek:popover-open').count()) === 0, '关掉"悬停预览原帖"：停上来什么都不弹');
  await nav.mouse.move(880, 5);
  await options.bringToFront();
  await toggle('xcontext-hide-ads', 'hideAds', true);
  await toggle('xcontext-preview', 'replyPreview', true);
  await toggle('xcontext-enabled', 'enabled', false);
  await nav.bringToFront();
  await nav.waitForFunction(() => document.querySelectorAll('[data-tubemuse]').length === 0, null, { timeout: 5000 });
  check(((await read(nav))[A.ad.el]?.height ?? 0) > 50, '整个关掉：徽章都拿走，广告也恢复');
  await options.bringToFront();
  await toggle('xcontext-enabled', 'enabled', true);
  await nav.bringToFront();
  is(await settle(nav, { [A.main.el]: '回复' }), A.main.el, '回复', '再打开：徽章回来');
  await quiet(nav, '跳转几次之后');
  check(statusReqs() === sent0 + 3, `除了测试自己打开的那几页，没有向 X 发过别的请求（多了 ${statusReqs() - sent0}）`);
  await nav.close();
  await panel.bringToFront();
}
