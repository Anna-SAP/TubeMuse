// @ts-check
// 「Muse」页（DECISIONS §115）：旁聊总数、全部聊天按更新时间从新到旧（YYYY/MM/DD）、每条一行最后一条消息（放不下时悬停看全文）、
// 今天更新的显示为蓝色；"逐个读一遍"、站内跳转、亲眼看到新消息、设置里关掉、读不到时的结构摘要，以及这一页的红线。
// 页面是仿的（tests/e2e/muse-pages.mjs）：muse.ai 登录后的真实结构开发时看不到，那一份把几种可能的写法都摆上了。
// 这里验证的是"照这些写法能读对、读不到时说清楚"，不是"真实的 muse.ai 就是这样"——后者只能手测（README 的清单）。
import { join } from 'node:path';
import { check, MOCK, shots } from '../harness.mjs';
import { MUSE_APP_PATH, MUSE_LIBRARY_PATH, MUSE_MAIN_LAST, MUSE_THREADS, MUSE_VISIBLE, museThreadPath } from '../muse-pages.mjs';

/** @param {import('../harness.mjs').Harness} t */
export async function museChats(t) {
  const { options, requests, consoleErrors } = t;
  const panel = await t.openPanel();
  const T = MUSE_THREADS;
  const ALL = Object.values(T);
  const reqStart = requests.length;
  /** 侧边栏自己发出的、和 Muse 有关的请求（一个都不该有） @type {string[]} */
  const panelRequests = [];
  const onPanelRequest = (/** @type {import('playwright').Request} */ r) => {
    if (/\/mchat|muse\.ai|meta\.ai/i.test(r.url())) panelRequests.push(r.url());
  };
  panel.on('request', onPanelRequest);

  const pad2 = (/** @type {number} */ n) => String(n).padStart(2, '0');
  /** 几天前那一天，写成「Muse」页的样子 */
  const ymd = (/** @type {number} */ days) => {
    const d = new Date(Date.now() - days * 86_400_000);
    return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`;
  };
  /** 「Muse」页日期后面的时刻（HH:MM）是不是 at 这个时刻前后几分钟之内的（测试和页面各看各的钟，差不到哪去） */
  const clockNear = (/** @type {string} */ time, /** @type {number} */ at, slackMin = 3) => {
    for (let k = -slackMin; k <= slackMin; k++) {
      const d = new Date(at + k * 60_000);
      if (time === `${pad2(d.getHours())}:${pad2(d.getMinutes())}`) return true;
    }
    return false;
  };
  const stored = () => panel.evaluate(async () => (await /** @type {any} */ (globalThis).chrome.storage.local.get('museChats')).museChats ?? { chats: {} });
  /** 列表里的每一行（不含"左侧栏里现在没有的"那一段） */
  const rows = () =>
    panel.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--royal)';
      document.body.append(probe);
      const royal = getComputedStyle(probe).color;
      probe.remove();
      return [...document.querySelectorAll('[data-testid="muse-list"] > [data-testid="muse-chat"]')].map((li) => {
        const q = (/** @type {string} */ id) => /** @type {HTMLElement | null} */ (li.querySelector(`[data-testid="${id}"]`));
        const date = q('muse-date');
        const time = q('muse-time');
        const title = q('muse-title');
        const last = q('muse-last');
        const line = q('muse-last-line');
        const blue = [date, title, line ?? last].map((el) => (el ? getComputedStyle(el).color === royal : false));
        return {
          id: li.getAttribute('data-id') ?? '',
          main: li.getAttribute('data-main') === 'true',
          today: li.getAttribute('data-today') === 'true',
          unlinked: li.getAttribute('data-unlinked') === 'true',
          // 日期那一格写的是"YYYY/MM/DD"或"YYYY/MM/DD HH:MM"（知道时刻时）：date 是前一半，time 是后一半，stamp 是整格
          date: (date?.textContent ?? '').split(' ')[0] ?? '',
          time: time?.textContent ?? '',
          approx: time?.getAttribute('data-approx') === 'true',
          stamp: date?.textContent ?? '',
          hint: date?.title ?? '',
          title: title?.textContent ?? '',
          href: title?.getAttribute('href') ?? '',
          read: last?.getAttribute('data-read') === 'true',
          blank: last?.getAttribute('data-blank') === 'true',
          line: line?.textContent ?? '',
          current: !!q('muse-current'),
          stale: !!q('muse-stale'),
          allBlue: blue.every(Boolean),
          anyBlue: blue.some(Boolean),
        };
      });
    });
  const row = async (/** @type {string} */ id) => (await rows()).find((r) => r.id === id);
  const rowLoc = (/** @type {string} */ id) => panel.locator(`[data-testid="muse-list"] > [data-testid="muse-chat"][data-id="${id}"]`);
  const waitDate = (/** @type {string} */ id, /** @type {string} */ date) =>
    panel.waitForFunction(([i, d]) => (document.querySelector(`[data-testid="muse-chat"][data-id="${i}"] [data-testid="muse-date"]`)?.textContent ?? '').split(' ')[0] === d, [id, date], { timeout: 10_000 });
  const waitCount = (/** @type {number} */ n) => panel.locator(`[data-testid="muse-count"][data-count="${n}"]`).waitFor({ timeout: 10_000 });
  const waitLine = (/** @type {string} */ id, /** @type {string} */ text) => rowLoc(id).getByTestId('muse-last-line').filter({ hasText: text }).waitFor({ timeout: 15_000 });
  const status = async () => (await panel.getByTestId('muse-tab-status').textContent()) ?? '';

  // ───────────────────────── Muse 聊天列表 ─────────────────────────
  console.log('\n[Muse：设置页有这一节、默认开着；"网络出口"里写明页面脚本读什么；侧边栏「Muse」紧跟在「QQ」后面]');
  const section = (await options.locator('#musechats').textContent()) ?? '';
  check(section.includes('24. Muse 聊天列表') && (await options.getByTestId('musechats-enabled').isChecked()), '设置页"24. Muse 聊天列表"：默认开着');
  check(((await options.getByTestId('egress-musechats-script').textContent()) ?? '').includes('muse.ai'), '"网络出口"一节写明注入 muse.ai 的脚本只读什么、不做什么');
  const tabs = await panel.getByRole('tab').allTextContents();
  check(tabs.indexOf('Muse') === tabs.indexOf('QQ') + 1, `导航栏里「Muse」紧跟在「QQ」后面：${tabs.join(' ')}`);
  await panel.getByRole('tab', { name: 'Muse', exact: true }).click();
  await panel.getByTestId('muse-view').waitFor({ timeout: 5000 });
  await panel.getByTestId('muse-tab-status').filter({ hasText: '不是 Muse' }).waitFor({ timeout: 5000 });
  check(
    (await panel.getByTestId('muse-count').getAttribute('data-count')) === '0' && ((await panel.getByTestId('muse-summary').textContent()) ?? '').includes('还没有读到任何聊天'),
    '还没读到过：顶端"旁聊 0 个"，说明怎么开始；当前标签页不是 Muse 时说清楚',
  );

  console.log('\n[Muse：打开主聊天 → 左侧栏的旁聊都列出来；主聊天的最后一条和日期读到了；列表没展开完时照实说]');
  const [page] = await Promise.all([t.context.waitForEvent('page'), panel.evaluate((url) => /** @type {any} */ (globalThis).chrome.tabs.create({ url, active: true }), `${MOCK}${MUSE_APP_PATH}`)]);
  page.on('pageerror', (e) => consoleErrors.push(`muse-chats pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(`muse-chats: ${m.text()}`));
  await page.waitForLoadState();
  const bodyChildren = await page.evaluate(() => document.body.childElementCount);
  await waitCount(MUSE_VISIBLE);
  await waitLine('main', MUSE_MAIN_LAST[0] ?? '?');
  const st1 = await status();
  check(st1.includes(`左侧栏里读到 ${MUSE_VISIBLE} 个旁聊`) && st1.includes('显示更多') && st1.includes('最后一条已读到'), `这一页的情况照实说：${st1}`);
  check(((await panel.getByTestId('muse-summary').textContent()) ?? '').includes('总数可能不全'), '列表下面还有"显示更多"没展开：总数那一行注明可能不全（TubeMuse 不替你点）');
  const first = await rows();
  const main1 = first.find((r) => r.main);
  check(first.length === MUSE_VISIBLE + 1 && main1?.title === '主聊天', `列表里是主聊天加 ${MUSE_VISIBLE} 个旁聊`);
  check(main1?.date === ymd(0) && main1.today && main1.line === `Muse：${MUSE_MAIN_LAST.join(' ')}`, `主聊天：左侧栏没有它的日期，从聊天里最后一个日期分隔行（"今天"）读到 ${main1?.date}；最后一条前面写着是谁说的`);
  const timed1 = await row(T.timed.id);
  check(timed1?.date === ymd(T.timed.days), `那一行里一直带着时间的旁聊：不用悬停就有日期（${ymd(T.timed.days)}）`);
  check(
    !!timed1 && /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/.test(timed1.stamp) && clockNear(timed1.time, Date.now() - T.timed.days * 86_400_000) && !timed1.approx && timed1.hint.includes('日期和时刻'),
    `那一行上带着确切的时间：日期后面紧跟着 24 小时制的 HH:MM（${timed1?.stamp}；${timed1?.hint}）`,
  );
  check(main1?.time === '' && main1.stamp === ymd(0) && main1.hint.includes('只有日期'), `主聊天只从日期分隔行（"今天"）知道是哪一天：只写日期，不编一个时刻（${main1?.stamp}；${main1?.hint}）`);
  const unknown = first.filter((r) => !r.main && r.id !== T.timed.id);
  check(unknown.length === 5 && unknown.every((r) => r.date === '日期未知' && r.hint.includes('划过')), '其余旁聊的日期 Muse 只在悬停时显示：还没划过的写"日期未知"，并说明怎么让它出现');
  check(first.every((r) => r.title === (r.main ? '主聊天' : ALL.find((x) => x.id === r.id)?.title)), '标题都读对了（长标题读到的是完整的）');

  console.log('\n[Muse：鼠标划过左侧栏的一行 → Muse 显示出日期 → TubeMuse 记下（日期写在行里、链接里、浮层里三种都认）]');
  const hover = async (/** @type {(typeof ALL)[number]} */ th) => {
    await page.locator(`#threads li[data-id="${th.id}"]`).hover();
    await waitDate(th.id, ymd(th.days));
  };
  await hover(T.today);
  await hover(T.week);
  check((await row(T.week.id))?.title === T.week.title, '浮层里的完整标题和日期：日期记下了，标题没被弄乱');
  await hover(T.yest);
  await hover(T.two);
  await page.mouse.move(210, 880);
  check(true, `划过的 4 个旁聊都有了日期：${ymd(0)}、${ymd(7)}、${ymd(1)}、${ymd(2)}`);
  const hovered = Object.fromEntries((await rows()).map((r) => [r.id, r]));
  const todayRow = hovered[T.today.id];
  check(!!todayRow && clockNear(todayRow.time, Date.now()) && !todayRow.approx && todayRow.stamp === `${ymd(0)} ${todayRow.time}`, `那一行上写着"今天 HH:MM"的：日期后面跟着那个钟点（${todayRow?.stamp}）`);
  check(
    [T.week, T.yest, T.two].every((x) => hovered[x.id]?.time === '' && hovered[x.id]?.stamp === ymd(x.days) && hovered[x.id]?.hint.includes('只有日期')),
    `那一行上只写着"昨天""12月14日"这类日期的：只有日期，没有时刻，停在日期上写着为什么（${hovered[T.week.id]?.hint}）`,
  );

  console.log('\n[Muse：在 Muse 里展开"显示更多"（用户自己点）→ 总数完整]');
  await page.evaluate(() => /** @type {any} */ (window).__more());
  await waitCount(ALL.length);
  await panel.waitForFunction(() => !document.querySelector('[data-testid="muse-tab-status"]')?.textContent?.includes('显示更多'), null, { timeout: 8000 });
  await hover(T.ten);
  await hover(T.old);
  await page.mouse.move(210, 880);
  check(((await panel.getByTestId('muse-count').textContent()) ?? '').trim() === `旁聊 ${ALL.length} 个`, `需求 1：顶端显示旁聊总数——${(await panel.getByTestId('muse-count').textContent())?.trim()}（不含主聊天）`);

  console.log('\n[Muse：需求 2——全部聊天（含主聊天）按更新时间从新到旧，日期是 YYYY/MM/DD；需求 4——今天更新的是蓝色]');
  const sorted = await rows();
  // 没划过的那个（不知道日期）跟着 Muse 左侧栏的顺序：排在左侧栏里它上面那个（3 天前的）后面
  const expectOrder = ['main', T.today.id, T.yest.id, T.two.id, T.timed.id, T.quiet.id, T.week.id, T.ten.id, T.old.id];
  check(JSON.stringify(sorted.map((r) => r.id)) === JSON.stringify(expectOrder), `顺序：${sorted.map((r) => `${r.title.slice(0, 6)} ${r.date}`).join(' → ')}`);
  const dated = sorted.filter((r) => r.id !== T.quiet.id);
  check(dated.every((r) => /^\d{4}\/\d{2}\/\d{2}$/.test(r.date)) && dated.map((r) => r.date).join() === [0, 0, 1, 2, 3, 7, 10, 40].map(ymd).join(), `每条带更新日期，格式 YYYY/MM/DD：${dated.map((r) => r.date).join('、')}`);
  check(sorted.find((r) => r.id === T.quiet.id)?.date === '日期未知', '不知道日期的（从没划过、聊天里也没有日期）照实写"日期未知"，位置跟着 Muse 左侧栏的顺序');
  const blue = sorted.filter((r) => r.today);
  check(blue.map((r) => r.id).join() === ['main', T.today.id].join() && blue.every((r) => r.allBlue), '今天更新的两个（主聊天、今天聊过的旁聊）整条是蓝色：日期、标题、最后一条');
  check(
    sorted.filter((r) => !r.today).every((r) => !r.anyBlue),
    '别的日期的都不是蓝色',
  );

  console.log('\n[Muse：需求 3——最后一条只占一行；放不下时鼠标停上去显示全文]');
  const mainLine = rowLoc('main').getByTestId('muse-last-line');
  const lineBox = await mainLine.evaluate((el) => ({ nowrap: getComputedStyle(el).whiteSpace === 'nowrap', overflow: el.scrollWidth > el.clientWidth, height: el.getBoundingClientRect().height, lineHeight: parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.6 }));
  check(lineBox.nowrap && lineBox.overflow && lineBox.height < lineBox.lineHeight * 1.6, `主聊天的最后一条有三段：列表里只占一行，放不下的截断（高 ${Math.round(lineBox.height)}px）`);
  check((await panel.getByTestId('muse-full').count()) === 0, '没停上去时不显示全文');
  await rowLoc('main').getByTestId('muse-last').hover();
  const full = rowLoc('main').getByTestId('muse-full');
  await full.waitFor({ state: 'visible', timeout: 5000 });
  const fullText = (await full.textContent()) ?? '';
  check(fullText === `Muse：${MUSE_MAIN_LAST.join('\n\n')}` && (await full.evaluate((el) => getComputedStyle(el).whiteSpace)) === 'pre-wrap', '鼠标停上去：显示最后一条的完整文本（三段都在，分段保留）');
  await panel.screenshot({ path: join(shots, '73-muse-chats-hover.png'), fullPage: true });
  await panel.mouse.move(5, 5);
  await full.waitFor({ state: 'hidden', timeout: 5000 });
  check(true, '鼠标移开：全文收起');

  console.log('\n[Muse："逐个读一遍"——让 Muse 这个标签页依次打开还没读到最后一条的聊天，读完回到原来那一页]');
  const readAll = panel.getByTestId('muse-read-all');
  check(((await readAll.textContent()) ?? '').includes(`（${ALL.length} 个）`) && (await readAll.isEnabled()), `还有 ${ALL.length} 个旁聊的最后一条没读到："逐个读一遍（${ALL.length} 个）"可以点，下面写明会发生什么`);
  check(((await panel.locator('.muse-tools').textContent()) ?? '').includes('会变成已读'), '点之前写明副作用：打开过的旁聊在 Muse 里会变成已读，没发出去的字会丢');
  await readAll.click();
  await panel.locator('[data-testid="muse-read-progress"][data-running="false"]').waitFor({ timeout: 120_000 });
  const progress = (await panel.getByTestId('muse-read-progress').textContent()) ?? '';
  check(progress.includes(`读完 ${ALL.length} 个`) && !progress.includes('没读到'), `读完了：${progress}`);
  await page.waitForURL(`${MOCK}${MUSE_APP_PATH}`, { timeout: 10_000 });
  check(true, '读完回到原来那一页（主聊天）');
  await waitCount(ALL.length);
  const after = await rows();
  const byId = Object.fromEntries(after.map((r) => [r.id, r]));
  check(after.every((r) => r.read), '每个聊天的最后一条都读到了');
  check(byId[T.today.id]?.line === '你：好的，就这么办', `消息里只有给读屏软件的小标注的写法：读对了，认出是你说的（${byId[T.today.id]?.line}）`);
  check(byId[T.yest.id]?.line.startsWith('Muse：第三章讲的是锚定效应') === true && byId[T.yest.id]?.date === ymd(1), '消息正文的表格里碰巧写着"今天"：不当成日期，这个旁聊还是昨天的');
  check(byId[T.timed.id]?.line === 'Muse：写完了前两节。', `消息带 data-message-* 属性的写法：读对了（${byId[T.timed.id]?.line}）`);
  // 2026-12-21 手测：真实页面上最后一条读成了"Muse：0:00"（DECISIONS §118）。仿页面里这几个聊天的最后一条都带着播放器
  check(
    after.every((r) => !/\d:\d\d/.test(r.line)) && byId.main?.line === `Muse：${MUSE_MAIN_LAST.join(' ')}`,
    '消息里的播放器（主聊天末尾的"0:00"、带 data-message-* 的那个旁聊末尾的"0:00 1:12"）：播放器上的时间不算进最后一条',
  );
  check(byId[T.today.id]?.line === '你：好的，就这么办', '标注和播放器在消息的小标题栏里、文字在旁边的写法：读到的是文字，不是"0:00"');
  check(byId[T.ten.id]?.line === 'Muse：小火四十分钟左右。' && byId[T.ten.id]?.date === ymd(T.ten.days), `带标注的元素只是消息里的朗读播放器的写法：用标注里写的那句话；旁边的时长"0:07"不当成日期（${byId[T.ten.id]?.line}，${byId[T.ten.id]?.date}）`);
  check(byId[T.week.id]?.date === ymd(7) && byId[T.week.id]?.hint.includes('最后一条消息上的时间') === true, `最后一条消息上带着时间：更新时间用它（${byId[T.week.id]?.hint}）`);
  check(clockNear(byId[T.week.id]?.time ?? '', Date.now() - 7 * 86_400_000, 8) && !byId[T.week.id]?.approx, `消息上的时间是确切的：日期后面跟着它的 HH:MM（${byId[T.week.id]?.stamp}）`);
  check(byId[T.quiet.id]?.line === '这个旁聊的最后一句。' && byId[T.quiet.id]?.date === '日期未知', '什么标记都没有的写法：退到按页面布局找，读到了最后一块；日期仍然未知，不编');
  const s1 = await stored();
  const hows = Object.fromEntries(Object.values(s1.chats).map((/** @type {any} */ c) => [c.id, c.last?.how]));
  check(hows.main === 'label' && hows[T.today.id] === 'label' && hows[T.timed.id] === 'attr' && hows[T.week.id] === 'attr' && hows[T.quiet.id] === 'layout', `本机记着每条是怎么认出来的：${JSON.stringify(Object.values(hows))}`);
  check(Object.keys(s1.chats).length === ALL.length + 1, '消息里那个指向别的旁聊的链接没被算成一个旁聊');
  check(
    (await panel.getByTestId('muse-gone').count()) === 0 && ((await panel.getByTestId('muse-summary').textContent()) ?? '').includes('总数可能不全'),
    `页面重新加载后列表又收了起来（只显示 ${MUSE_VISIBLE} 个）：没显示出来的不算"不在了"，总数还是 ${ALL.length}`,
  );
  check(JSON.stringify(after.map((r) => r.id)) === JSON.stringify(expectOrder) && after.every((r) => !r.stale), '顺序和日期没有因为读了一遍而变');
  check(((await readAll.textContent()) ?? '').includes('（0 个）') && (await readAll.isDisabled()), '都读到了："逐个读一遍（0 个）"不能再点');
  await rowLoc(T.today.id).getByTestId('muse-last').hover();
  await panel.waitForTimeout(300);
  check((await rowLoc(T.today.id).getByTestId('muse-full').count()) === 0 && (await panel.getByTestId('muse-full').filter({ visible: true }).count()) === 0, '一行放得下的（"好的，就这么办"）：停上去不弹全文');
  await panel.mouse.move(5, 5);
  await panel.screenshot({ path: join(shots, '74-muse-chats.png'), fullPage: true });

  console.log('\n[Muse：在「Muse」页点一个聊天 → Muse 那个标签页打开它；列表里标着"当前页"]');
  check((await rowLoc(T.yest.id).getByTestId('muse-title').getAttribute('href')) === `${MOCK}${museThreadPath(T.yest.id)}`, '标题链接指向这个旁聊的网址（/thread/<会话 ID>）');
  await rowLoc(T.yest.id).getByTestId('muse-title').click();
  await page.waitForURL(`${MOCK}${museThreadPath(T.yest.id)}`, { timeout: 10_000 });
  await rowLoc(T.yest.id).getByTestId('muse-current').waitFor({ timeout: 10_000 });
  check((await panel.getByTestId('muse-current').count()) === 1, '当前标签页就是 Muse：在这一页里换过去，不另开标签页；这一行标着"当前页"');

  console.log('\n[Muse：站内换到另一个旁聊（不重新加载）→ 跟着换；亲眼看到新消息 → 记下此刻，这个旁聊变成今天更新、排到前面、变蓝]');
  await page.bringToFront();
  await page.evaluate(() => /** @type {any} */ (window).__more());
  await page.evaluate((path) => /** @type {any} */ (window).__go(path, { delay: 600 }), museThreadPath(T.old.id));
  await rowLoc(T.old.id).getByTestId('muse-current').waitFor({ timeout: 10_000 });
  check((await row(T.old.id))?.date === ymd(40) && !(await row(T.old.id))?.today, '站内换到 40 天前的那个旁聊：只是打开看，不算更新（日期不变、不变蓝）');
  // 页面稳定一会儿之后才把变化算作"新消息"（刚打开时一条条加载出来的不算）
  await page.waitForTimeout(6500);
  await page.evaluate(() => /** @type {any} */ (window).__say('今天又想练口语了', 'Great, let us start with a short self introduction.'));
  await panel.locator(`[data-testid="muse-chat"][data-id="${T.old.id}"][data-today="true"]`).waitFor({ timeout: 15_000 });
  await waitLine(T.old.id, 'Muse：Great, let us start with a short self introduction.');
  const live = await rows();
  const oldRow = live.find((r) => r.id === T.old.id);
  check(oldRow?.date === ymd(0) && oldRow.allBlue && oldRow.hint.includes('看到这个聊天里多了新消息'), `你在这个旁聊里说了一句：更新时间变成今天、整条变蓝（${oldRow?.hint}）`);
  check(!!oldRow && clockNear(oldRow.time, Date.now()) && !oldRow.approx, `亲眼看到新消息的那一刻就是更新时刻：${oldRow?.stamp}`);
  check(live[0]?.main === true && live[1]?.id === T.old.id && live[2]?.id === T.today.id, '它排到了今天更新的旁聊的最前面（主聊天之后）');
  check(oldRow?.line === 'Muse：Great, let us start with a short self introduction.', '最后一条跟着换成刚出完字的回复（等它出完才记，不记半句）');

  console.log('\n[Muse：读不到或读得不对时——生成一份页面结构摘要，里面没有聊天的标题和内容]');
  await panel.getByTestId('muse-help').locator('summary').click();
  await panel.getByTestId('muse-diag').click();
  await panel.getByTestId('muse-diag-text').waitFor({ timeout: 5000 });
  const diag = await panel.getByTestId('muse-diag-text').inputValue();
  check(diag.includes(`旁聊链接 ${ALL.length} 个`) && diag.includes('最后一条消息：label') && diag.includes('<a href=旁聊'), `摘要里有排查要用的结构信息（${diag.split('\n')[1]?.slice(0, 60)}…）`);
  check(
    ALL.every((x) => !diag.includes(x.title)) && !diag.includes('self introduction') && !diag.includes('练口语') && !diag.includes(T.old.id) && /«\d+字»/.test(diag),
    '摘要里没有任何聊天标题、消息文字和会话 ID：文字只写字数',
  );

  console.log('\n[Muse：旁聊在 Muse 里删掉了 → 从列表和总数里退出，放进"左侧栏里现在没有的"；可以从这份列表里移除]');
  await page.evaluate((id) => /** @type {any} */ (window).__remove(id), T.two.id);
  await waitCount(ALL.length - 1);
  const gone = panel.getByTestId('muse-gone');
  await gone.waitFor({ timeout: 5000 });
  check(((await gone.locator('summary').textContent()) ?? '').includes('现在没有的 1 个') && (await rowLoc(T.two.id).count()) === 0, '删掉的那个不再算进总数，单独列在下面（不直接丢，免得是误判）');
  await gone.locator('summary').click();
  await gone.getByTestId('muse-forget').click();
  await gone.waitFor({ state: 'detached', timeout: 5000 });
  check(!(T.two.id in (await stored()).chats), '点"移除"：TubeMuse 不再记着它');

  console.log('\n[Muse：在设置里关掉 → 不再读 Muse 的页面，之前记下的还在；再打开就接着读]');
  await options.getByTestId('musechats-enabled').uncheck();
  await panel.getByText('Muse 聊天列表已在设置里关闭').first().waitFor({ timeout: 5000 });
  const before = JSON.stringify(await stored());
  await page.evaluate(() => /** @type {any} */ (window).__say('关掉以后说的话', '关掉以后的回复。'));
  await page.waitForTimeout(4500);
  check(JSON.stringify(await stored()) === before && (await rows()).length === ALL.length, '关掉后 Muse 里又有新消息：本机记的一个字都没变，列表还在');
  await panel.getByTestId('muse-diag').click();
  await panel.waitForFunction(() => /** @type {HTMLTextAreaElement | null} */ (document.querySelector('[data-testid="muse-diag-text"]'))?.value.includes('已在设置里关闭'), undefined, { timeout: 5000 });
  check(!(await panel.getByTestId('muse-diag-text').inputValue()).includes('旁聊链接'), '关掉后点"生成页面结构摘要"：页面一个字都不读，只说已经关闭');
  await options.getByTestId('musechats-enabled').check();
  await waitLine(T.old.id, 'Muse：关掉以后的回复。');
  check(true, '再打开：马上接着读，最后一条跟上了');

  console.log('\n[Muse：不是聊天页（资源库）→ 说清楚，不乱读]');
  await page.evaluate((path) => /** @type {any} */ (window).__go(path), MUSE_LIBRARY_PATH);
  await panel.getByTestId('muse-tab-status').filter({ hasText: '这一页不是聊天页' }).waitFor({ timeout: 10_000 });
  check((await panel.getByTestId('muse-current').count()) === 0, '资源库不是聊天页：没有哪一行标着"当前页"');

  console.log('\n[Muse：真实页面的写法（2026-12-21 手测到的）——左侧栏的旁聊不是链接、页面上没有会话 ID → 标题照样读到，不再显示成"旁聊 xxxxxxxx…"]');
  // 重新加载（仿页面回到最初的 8 个旁聊、列表收起），把左侧栏换成照真实页面截图写的那一种，再清空本机记的（之前都是按链接读到的）：页面脚本会把这一页重新交一遍
  await page.reload();
  await page.waitForLoadState();
  await page.evaluate(() => /** @type {any} */ (window).__sidebarMode('plain'));
  await page.evaluate((path) => /** @type {any} */ (window).__go(path), MUSE_APP_PATH);
  if (!(await panel.getByTestId('muse-clear').isVisible())) await panel.getByTestId('muse-help').locator('summary').click();
  await panel.getByTestId('muse-clear').click();
  await panel.getByTestId('muse-clear-yes').click();
  await panel.waitForFunction((n) => document.querySelectorAll('[data-testid="muse-list"] > [data-testid="muse-chat"][data-unlinked="true"]').length === n, MUSE_VISIBLE, { timeout: 15_000 });
  await waitCount(MUSE_VISIBLE);
  check(true, '清空这份列表之后不用刷新 Muse 的页面：页面脚本把这一页读到的重新交了一遍');
  const plainTitles = () => page.evaluate(() => [...document.querySelectorAll('.list .item .t')].map((el) => el.textContent ?? ''));
  const sideRows = async () => (await rows()).filter((r) => !r.main);
  check((await page.evaluate(() => document.querySelectorAll('#side a[href]').length)) === 0, '这种左侧栏里一个链接都没有（行是 role="button" 的 div，页面上没有会话 ID）');
  const p1 = await sideRows();
  check(
    JSON.stringify(p1.map((r) => r.title)) === JSON.stringify(await plainTitles()) && p1.every((r) => r.unlinked && r.href === '' && !r.title.startsWith('旁聊 ')),
    `用户报的问题：标题都读到了，顺序和 Muse 左侧栏一样（${p1.map((r) => r.title.slice(0, 6)).join('、')}）；还没有网址的不是链接`,
  );
  const stPlain = await status();
  check(stPlain.includes(`读到 ${MUSE_VISIBLE} 个旁聊`) && stPlain.includes('只读到标题') && stPlain.includes('显示更多'), `这一页的情况照实说：${stPlain}`);
  check(p1.every((r) => !r.read && r.line === '') && ((await panel.getByTestId('muse-summary').textContent()) ?? '').includes('只读到了标题'), '只读到标题的旁聊：说明要在 Muse 里点开一次才读得到最后一条');
  await page.evaluate(() => /** @type {any} */ (window).__more());
  await waitCount(ALL.length);
  check(!(await status()).includes('显示更多'), '"显示更多"不是按钮也认得出；展开后总数完整');

  console.log('\n[Muse：打开一个旁聊 → 左侧栏里选中的那一行和网址里的会话对上：有了网址、最后一条、日期；别的行不受影响]');
  await page.evaluate((path) => /** @type {any} */ (window).__go(path, { delay: 400 }), museThreadPath(T.yest.id));
  await rowLoc(T.yest.id).waitFor({ timeout: 15_000 });
  await waitLine(T.yest.id, '锚定效应');
  const yest2 = await row(T.yest.id);
  check(yest2?.title === T.yest.title && !yest2.unlinked && yest2.current && yest2.href.endsWith(museThreadPath(T.yest.id)), `打开的那个旁聊对上了：标题「${yest2?.title}」，可以从这里打开，标着"当前页"`);
  check(yest2?.date === ymd(T.yest.days), `选中的那一行上常驻显示的日期也读到了：${yest2?.date}`);

  console.log('\n[Muse：左侧栏那一行上写的是"2h"这样的相对时间（真实页面上就是这样）→ 日期后面跟着推算出的 HH:MM，标明是推算的]');
  await page.locator('.list .item', { hasText: T.today.title }).hover();
  const twoHoursAgo = Date.now() - 2 * 3_600_000;
  const ago = new Date(twoHoursAgo);
  const agoDay = `${ago.getFullYear()}/${pad2(ago.getMonth() + 1)}/${pad2(ago.getDate())}`;
  await panel.waitForFunction((title) => [...document.querySelectorAll('[data-testid="muse-chat"]')].some((li) => li.querySelector('[data-testid="muse-title"]')?.textContent === title && li.querySelector('[data-testid="muse-time"]')), T.today.title, { timeout: 10_000 });
  const rel = (await sideRows()).find((r) => r.title === T.today.title);
  check(!!rel && rel.date === agoDay && clockNear(rel.time, twoHoursAgo) && rel.stamp === `${agoDay} ${rel.time}`, `"2h"= 2 小时以前：${rel?.stamp}（24 小时制）`);
  check(rel?.approx === true && /实际大约在 \d{2}:\d{2}–\d{2}:\d{2} 之间/.test(rel.hint), `按小时推出来的时刻标成推算的（下面一道虚线），停上去写着可能的范围：${rel?.hint}`);
  const relDeco = await panel.evaluate((title) => {
    const li = [...document.querySelectorAll('[data-testid="muse-chat"]')].find((x) => x.querySelector('[data-testid="muse-title"]')?.textContent === title);
    const el = li?.querySelector('[data-testid="muse-time"]');
    return el ? getComputedStyle(el).textDecorationLine + ' ' + getComputedStyle(el).textDecorationStyle : '';
  }, T.today.title);
  check(relDeco === 'underline dotted', `推算的时刻下面是一道虚线（${relDeco}）`);
  const relAt = (await stored()).chats;
  const relChat = /** @type {any} */ (Object.values(relAt).find((/** @type {any} */ c) => c.title === T.today.title));
  await page.waitForTimeout(4500);
  await page.mouse.move(600, 880);
  await page.locator('.list .item', { hasText: T.today.title }).hover();
  await page.waitForTimeout(3000);
  const relChat2 = /** @type {any} */ (Object.values((await stored()).chats).find((/** @type {any} */ c) => c.title === T.today.title));
  check(typeof relChat?.sideAt === 'number' && relChat2?.sideAt === relChat.sideAt, '过一会儿再划过它（还是"2h"）：记下的时刻没有跟着往后漂');
  await page.mouse.move(600, 880);
  const p2 = await sideRows();
  check(p2.length === ALL.length && p2.filter((r) => r.unlinked).length === ALL.length - 1 && new Set(p2.map((r) => r.title)).size === p2.length, '总数没变、没有哪个旁聊出现两次；其余的仍只有标题');

  console.log('\n[Muse：鼠标划过另一行（它也显示出日期）→ 记下它的日期，但不会把它错当成当前打开的那个]');
  await page.locator('.list .item', { hasText: T.ten.title }).hover();
  await panel.waitForFunction(([title, d]) => [...document.querySelectorAll('[data-testid="muse-chat"]')].some((li) => li.querySelector('[data-testid="muse-title"]')?.textContent === title && (li.querySelector('[data-testid="muse-date"]')?.textContent ?? '').split(' ')[0] === d), [T.ten.title, ymd(T.ten.days)], { timeout: 10_000 });
  await page.waitForTimeout(2500);
  const p3 = await sideRows();
  check(p3.find((r) => r.title === T.ten.title)?.unlinked === true && (await row(T.yest.id))?.title === T.yest.title && p3.filter((r) => !r.unlinked).length === 1, '划过的那一行只记了日期；当前聊天还是原来那个，没有对错');
  await page.mouse.move(600, 880);

  console.log('\n[Muse：再打开另一个（消息里带着一个指向别的旁聊的链接）→ 它也对上；之前对上的那个靠标题认回来，不多出一条]');
  await page.evaluate((path) => /** @type {any} */ (window).__go(path, { delay: 400 }), museThreadPath(T.week.id));
  await rowLoc(T.week.id).waitFor({ timeout: 15_000 });
  await waitLine(T.week.id, '建议订周五晚上的');
  const p4 = await sideRows();
  check(
    p4.length === ALL.length && p4.filter((r) => !r.unlinked).map((r) => r.id).sort().join() === [T.yest.id, T.week.id].sort().join() && (await row(T.week.id))?.title === T.week.title && (await row(T.yest.id))?.read === true,
    '两个都有网址和最后一条了；消息里那个指向别的旁聊的链接没有被当成列表',
  );
  check(((await panel.getByTestId('muse-read-all').textContent()) ?? '').includes('（1 个）'), '「逐个读一遍」只算有网址的（主聊天 1 个）；只有标题的不在内');

  check((await panel.getByTestId('muse-tab-status').getAttribute('data-error')) === 'false', '状态行里没有"读页面时出错了"：左侧栏和当前聊天都读成了');

  console.log('\n[Muse：这种页面的结构摘要——说明是按"旁聊"分组标题找的、选中的是第几行；不含标题和内容]');
  await panel.getByTestId('muse-diag').click();
  await panel.waitForFunction(() => /** @type {HTMLTextAreaElement | null} */ (document.querySelector('[data-testid="muse-diag-text"]'))?.value.includes('分组标题找'), undefined, { timeout: 5000 });
  const diag2 = await panel.getByTestId('muse-diag-text').inputValue();
  check(diag2.includes(`找到 ${ALL.length} 行`) && /选中的行：第 \d+ 行/.test(diag2) && diag2.includes('属性里带 UUID 的 0 行'), `摘要：${diag2.split('\n')[2]?.slice(0, 90)}…`);
  check(ALL.every((x) => !diag2.includes(x.title)) && !diag2.includes(T.week.id) && !diag2.includes('周五'), '摘要里没有聊天的标题、内容和会话 ID');

  console.log('\n[Muse：选中的那一行没有任何记号（不高亮、不常驻显示日期）→ 你在左侧栏点哪一行、网址随即换成哪个会话，就对上哪个]');
  await page.evaluate(() => /** @type {any} */ (window).__sidebarMode('bare'));
  await page.waitForTimeout(2500);
  check((await sideRows()).filter((r) => !r.unlinked).length === 2 && (await page.evaluate(() => document.querySelectorAll('#side .on, #side .d').length)) === 0, '这种左侧栏里看不出哪一行选中着；之前对上的两个还在');
  // 测试替用户真的点一下左侧栏里的那一行（TubeMuse 自己不点：它只看着）
  await page.locator('.list .item', { hasText: T.two.title }).click();
  await rowLoc(T.two.id).waitFor({ timeout: 15_000 });
  await waitLine(T.two.id, '先做三组');
  const two2 = await row(T.two.id);
  check(two2?.title === T.two.title && !two2.unlinked && two2.current, `点开的那个旁聊对上了：标题「${two2?.title}」，有最后一条，标着"当前页"`);
  const p6 = await sideRows();
  check(p6.length === ALL.length && p6.filter((r) => !r.unlinked).length === 3 && new Set(p6.map((r) => r.title)).size === p6.length, '总数没变、没有哪个旁聊出现两次');
  // 按的是另一行里的"⋯"（不换聊天），随后网址因为别的原因换了：不能把那一行错绑到新的会话上
  await page.locator('.list .item', { hasText: T.ten.title }).hover();
  await page.locator('.list .item', { hasText: T.ten.title }).locator('.opt').click();
  await page.evaluate((path) => /** @type {any} */ (window).__go(path, { delay: 300 }), museThreadPath(T.old.id));
  await rowLoc(T.old.id).waitFor({ timeout: 15_000 });
  await page.mouse.move(600, 880);
  await page.waitForTimeout(3500);
  const old2 = await row(T.old.id);
  const p7 = await sideRows();
  check(
    old2?.title !== T.ten.title && p7.find((r) => r.title === T.ten.title)?.unlinked === true && p7.find((r) => r.title === T.old.title)?.unlinked === true,
    `按"⋯"不算点那一行：没有错绑（这个会话还没对上标题，显示为「${old2?.title}」；它的标题那一行还在）`,
  );
  check((await status()).includes('只读到标题'), `这一页的情况照实说：${await status()}`);

  console.log('\n[Muse：换回带链接的左侧栏 → 只按标题记着的并进按会话 ID 记的，不留重复]');
  await page.evaluate(() => /** @type {any} */ (window).__sidebarMode('links'));
  await panel.waitForFunction(() => document.querySelectorAll('[data-testid="muse-chat"][data-unlinked="true"]').length === 0, undefined, { timeout: 10_000 });
  const p5 = await sideRows();
  check(p5.length === ALL.length && p5.every((r) => !r.unlinked && r.href !== '') && (await row(T.ten.id))?.date === ymd(T.ten.days), '每个旁聊一条、都有网址；之前只按标题记下的日期带过来了');

  console.log('\n[Muse：消息里有播放器（朗读 / 语音 / 音频附件）→ 播放器上的"0:00"不当成最后一条（2026-12-21 手测后修复，DECISIONS §118）]');
  await page.bringToFront();
  await page.evaluate((path) => /** @type {any} */ (window).__go(path, { delay: 300 }), museThreadPath(T.ten.id));
  await rowLoc(T.ten.id).getByTestId('muse-current').waitFor({ timeout: 10_000 });
  await waitLine(T.ten.id, 'Muse：小火四十分钟左右。');
  const ten = await row(T.ten.id);
  check(ten?.line === 'Muse：小火四十分钟左右。' && ten.date === ymd(T.ten.days) && !ten.today, `带标注的元素只是消息里的播放器：读到标注里写的那句话；旁边的"0:07"（时长）不当成日期分隔行，这个旁聊没有被算成今天更新（${ten?.line}，${ten?.date}）`);
  await panel.getByTestId('muse-diag').click();
  await panel.waitForFunction(() => /** @type {HTMLTextAreaElement | null} */ (document.querySelector('[data-testid="muse-diag-text"]'))?.value.includes('取自：读屏标注里'), undefined, { timeout: 8000 });
  const diag3 = await panel.getByTestId('muse-diag-text').inputValue();
  check(
    diag3.includes('其中有播放器上的时间 1 处') && diag3.includes('"0:00"') && diag3.includes('★ <div') && !diag3.includes('四十分钟') && !diag3.includes(T.ten.title),
    `页面结构摘要里写明最后一条的文字取自哪里、认出来的元素里有播放器上的时间，并从这条消息最外面那一层画起（仍没有聊天内容）：${diag3.split('\n').find((l) => l.startsWith('最后一条消息')) ?? ''}`,
  );

  await page.evaluate((path) => /** @type {any} */ (window).__go(path, { delay: 300 }), museThreadPath(T.today.id));
  await rowLoc(T.today.id).getByTestId('muse-current').waitFor({ timeout: 10_000 });
  await page.evaluate(() => /** @type {any} */ (window).__put({ r: 'assistant', p: [], shape: 'voice' }));
  await rowLoc(T.today.id).locator('[data-testid="muse-last"][data-blank="true"]').waitFor({ timeout: 20_000 });
  const voice = await row(T.today.id);
  const voiceStored = (await stored()).chats[T.today.id]?.last;
  check(
    voice?.line === 'Muse：（这一条没有读到文字：可能是语音、图片或文件）' && voice.read && voiceStored?.text === '' && voiceStored?.blank === true && voiceStored?.role === 'assistant',
    `最后一条整条只有一个播放器（语音消息）：照实写"没有读到文字"，不写"0:00"、也不拿上一条充数（${voice?.line}）`,
  );
  check((await status()).includes('没读到文字'), `这一页的情况照实说：${await status()}`);
  await page.evaluate(() => /** @type {any} */ (window).__put({ r: 'assistant', p: ['歌词文件在这里。'], shape: 'head', extra: '<div class="file"><span>歌词双语版.txt</span></div>' }));
  await waitLine(T.today.id, 'Muse：歌词文件在这里。');
  const card = await row(T.today.id);
  check(card?.line === 'Muse：歌词文件在这里。 歌词双语版.txt' && !card.blank, `接着来了一条"文字 + 文件卡片"、标题栏里带播放器的消息：读到文字和文件名（${card?.line}）`);

  console.log('\n[Muse：红线——不点 Muse 的任何东西、不往页面加东西、不改页面、不向 Muse 发请求]');
  await page.mouse.move(210, 880);
  await page.waitForTimeout(300);
  check((await page.evaluate(() => /** @type {any} */ (window).__nativeClicks)) === 0, 'Muse 页面上一次点击都没有（不发消息、不新建 / 删除旁聊、不点"显示更多"；整个过程里几次重新加载都算在内）');
  const untouched = await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    return `${document.getElementById('root')?.innerHTML}\u0000${document.getElementById('layer')?.innerHTML}` === w.__rendered && document.querySelectorAll('[data-tubemuse]').length === 0;
  });
  check(untouched && (await page.evaluate(() => document.body.childElementCount)) === bodyChildren, 'Muse 页面上一个元素都没加、页面自己渲染出的内容原样未动；输入框没碰');
  check((await page.evaluate(() => /** @type {HTMLTextAreaElement | null} */ (document.querySelector('textarea'))?.value ?? '')) === '', '输入框里什么都没写');
  const museReqs = requests.slice(reqStart).filter((r) => r.path.startsWith('/mchat'));
  // 资源库那一页是测试自己在上面重新加载过一次（标签页自己的跳转）
  const pagePaths = new Set([MUSE_APP_PATH, MUSE_LIBRARY_PATH, ...ALL.map((x) => museThreadPath(x.id))]);
  const foreign = museReqs.filter((r) => r.method !== 'GET' || !pagePaths.has(r.path));
  check(museReqs.length > 0 && foreign.length === 0, `仿 Muse 收到的请求只有打开页面本身（标签页自己的跳转），没有 TubeMuse 另外发去的：${[...new Set(foreign.map((r) => `${r.method} ${r.path}`))].join(', ') || '无'}`);
  check(panelRequests.length === 0, `侧边栏没向 Muse 发任何请求（${panelRequests.join(', ') || '无'}）`);
  panel.off('request', onPanelRequest);
  const beforeClose = (await rows()).length;
  await page.close();
  await panel.bringToFront();
  await panel.getByTestId('muse-tab-status').filter({ hasText: '不是 Muse' }).waitFor({ timeout: 8000 });
  check(beforeClose === ALL.length + 1 && (await rows()).length === beforeClose, '关掉 Muse 的标签页：之前读到的列表还在（记在本机）');
}
