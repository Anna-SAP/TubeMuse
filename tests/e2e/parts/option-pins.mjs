// @ts-check
// 设置页的置顶（DECISIONS §154、§155）：默认两节、术语表单独置顶、置顶的先后、取消回原处、刷新后还在、每节只有一份；挪的时候没存的字、光标、滚到哪儿都不丢。
// 排在 settings 的前面：它最后留下的置顶，由那一部分重启浏览器之后再核对一次。
import { join } from 'node:path';
import { check, shots } from '../harness.mjs';

/** 重启浏览器之后应该还在的置顶（settings.mjs 用） */
export const KEPT_PINS = ['suno', 'cloud'];

/** @param {import('playwright').Page} page */
export const sectionIds = (page) => page.evaluate(() => [...document.querySelectorAll('.options > section')].map((s) => s.id));

/** @param {import('../harness.mjs').Harness} t */
export async function optionPins(t) {
  const { context, extId, options, consoleErrors } = t;
  const url = `chrome-extension://${extId}/options.html`;
  await options.bringToFront();

  console.log('\n[设置页置顶（DECISIONS §154）：没选过时，跨浏览器同步和术语表在最上面]');
  const first = await sectionIds(options);
  const titles = await options.locator('.options > section').evaluateAll((all) => all.map((s) => ({ id: s.id, no: Number.parseInt(s.querySelector('h2')?.textContent ?? '', 10) || 99 })));
  /** 不置顶时从上到下的次序：标题里的编号，没有编号的「网络出口」在最后；术语表这时在第 25 节里，自己不是一节 */
  const plain = titles.filter((s) => s.id !== 'xglossary').sort((a, b) => a.no - b.no).map((s) => s.id);
  const want = (/** @type {string[]} */ pins) => [...pins, ...plain.filter((id) => !pins.includes(id))].join();
  const at = (/** @type {string[]} */ pins, page = options) => page.waitForFunction((w) => [...document.querySelectorAll('.options > section')].map((s) => s.id).join() === w, want(pins), { timeout: 3000 }).then(() => true, () => false);
  check(plain.length >= 27 && new Set(first).size === first.length && first.join() === want(['cloud', 'xglossary']), `默认置顶两节，其余照编号，每节一份：${first.slice(0, 4).join(' / ')}`);
  check((await options.locator('#xglossary').getByTestId('xglossary').count()) === 1 && (await options.getByTestId('xglossary').count()) === 1, '术语表单独在最上面，整页只有一份');
  const left = () => options.evaluate(() => getComputedStyle(/** @type {HTMLElement} */ (document.querySelector('#xcontext .xglossary-home')), '::before').content);
  check((await left()).includes('已单独置顶'), `第 25 节里原来的地方写明去了哪儿：${await left()}`);
  check((await options.evaluate(() => /** @type {any} */ (globalThis).chrome.storage.local.get('optionPins'))).optionPins === undefined, '没选过就什么都不存');
  const pin = (/** @type {string} */ id) => options.getByTestId(`pin-${id}`);
  const pressed = (/** @type {string} */ id) => pin(id).getAttribute('aria-pressed');
  check((await pressed('cloud')) === 'true' && (await pressed('xglossary')) === 'true' && (await pressed('llm')) === 'false' && (await options.getByRole('button', { name: '置顶「1. 大模型（LLM）」' }).count()) === 1, '图钉有按下、没按下两种状态，读屏念得出是哪一节');
  await options.evaluate(() => window.scrollTo(0, 0));
  await options.screenshot({ path: join(shots, 'option-pins-01-default.png') });

  console.log('\n[设置页置顶：先后、视线、没存的字]');
  /** 把一节滚到离顶 300 像素，量它和下面那一节在哪儿 @param {string} id */
  const spot = (id) =>
    options.evaluate((i) => {
      const el = /** @type {HTMLElement} */ (document.getElementById(i));
      window.scrollBy(0, el.getBoundingClientRect().top - 300);
      return { top: el.getBoundingClientRect().top, next: el.nextElementSibling?.id ?? '' };
    }, id);
  const topOf = (/** @type {string} */ id) => options.evaluate((i) => document.getElementById(i)?.getBoundingClientRect().top ?? NaN, id);
  const focused = () => options.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).dataset.testid);
  await options.getByTestId('xglossary-source').fill('打到一半');
  await options.evaluate(() => {
    /** @type {any} */ (globalThis).pinned = document.querySelector('[data-testid="xglossary"]');
    /** @type {HTMLElement} */ (document.querySelector('.xglossary-list')).scrollTop = 60;
  });
  const was = await spot('bili');
  await pin('bili').click();
  check(await at(['cloud', 'xglossary', 'bili']), '新置顶的排在已经置顶的后面');
  check(Math.abs((await topOf(was.next)) - was.top) < 2 && (await focused()) === 'pin-bili', `鼠标点的：下一节接在原来的地方，页面不跳；光标还在这个图钉上（差 ${Math.abs((await topOf(was.next)) - was.top).toFixed(1)} 像素）`);
  const above = await spot('xglossary');
  await pin('xglossary').click();
  check(await at(['cloud', 'bili']), '术语表取消置顶：最上面那一节没有了');
  check(Math.abs((await topOf(above.next)) - above.top) < 2 && (await focused()) === 'pin-xglossary', '下一节接上来，光标还在术语表的图钉上');
  const kept = await options.evaluate(() => ({
    same: /** @type {any} */ (globalThis).pinned === document.querySelector('#xcontext [data-testid="xglossary"]') && document.querySelectorAll('[data-testid="xglossary"]').length === 1,
    list: /** @type {HTMLElement} */ (document.querySelector('.xglossary-list')).scrollTop,
  }));
  check(kept.same && kept.list === 60 && (await options.getByTestId('xglossary-source').inputValue()) === '打到一半', '术语表回到第 25 节里，是同一份：没存的字、滚到哪儿都还在');
  await pin('xcontext').click();
  check((await at(['cloud', 'bili', 'xcontext'])) && (await options.locator('#xcontext').getByTestId('xglossary').count()) === 1, '第 25 节自己也能置顶，术语表跟着它走');
  await pin('xcontext').click();
  check(await at(['cloud', 'bili']), '取消：第 25 节回到第 24 节后面');
  // 从第 25 节里单独搬走：它留下的那一行停在原处
  const slot = () => options.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('.xglossary-home')).getBoundingClientRect().top);
  await options.evaluate(() => window.scrollBy(0, /** @type {HTMLElement} */ (document.querySelector('.xglossary-home')).getBoundingClientRect().top - 300));
  const hole = await slot();
  await pin('xglossary').click();
  check((await at(['cloud', 'bili', 'xglossary'])) && Math.abs((await slot()) - hole) < 2, `从第 25 节里单独置顶：页面不跳（差 ${Math.abs((await slot()) - hole).toFixed(1)} 像素）`);
  check((await options.getByTestId('xglossary-source').inputValue()) === '打到一半', '没存的字跟着过去');
  await pin('xglossary').click();
  await at(['cloud', 'bili']);
  await options.getByTestId('xglossary-source').fill('');

  console.log('\n[设置页置顶：键盘]');
  await spot('suno');
  await pin('suno').focus();
  await options.keyboard.press('Space');
  check(await at(['cloud', 'bili', 'suno']), '空格键按得动');
  check((await focused()) === 'pin-suno' && (await options.evaluate(() => {
    const r = /** @type {HTMLElement} */ (document.activeElement).getBoundingClientRect();
    return r.top >= /** @type {HTMLElement} */ (document.querySelector('.options > .top')).getBoundingClientRect().bottom && r.bottom <= innerHeight;
  })), '键盘按的：视线跟着走，光标所在的图钉看得见');

  console.log('\n[设置页置顶：两个设置页、刷新、全部取消]');
  const other = await context.newPage();
  other.on('pageerror', (e) => consoleErrors.push(`option-pins options pageerror: ${e.message}`));
  await other.goto(url);
  check(await at(['cloud', 'bili', 'suno'], other), '另开一个设置页：同样的置顶');
  await other.getByTestId('pin-bili').click();
  await at(['cloud', 'suno'], other);
  await options.bringToFront();
  check(await at(['cloud', 'bili', 'suno']), '已经开着的那一页不跟着挪');
  await pin('data').click();
  check(await at(['cloud', 'suno', 'data']), '在它上面再点一次：两边的改动都在，没有互相盖掉');
  await other.close();
  for (const id of ['cloud', 'suno', 'data']) await pin(id).click();
  check(await at([]), '全部取消：和不置顶时一样');
  await options.reload();
  await options.getByTestId('pin-llm').waitFor();
  check((await sectionIds(options)).join() === want([]), '刷新后还是一个都不置顶，默认的两节没有自己回来');
  for (const id of KEPT_PINS) await pin(id).click();
  await at(KEPT_PINS);
  await options.reload();
  await options.getByTestId('pin-llm').waitFor();
  check((await sectionIds(options)).join() === want(KEPT_PINS), `刷新后置顶和先后都在：${KEPT_PINS.join('、')}`);

  console.log('\n[设置页置顶：从浮层的「现有术语」过来，照样停在术语表]');
  await pin('xglossary').click();
  await at([...KEPT_PINS, 'xglossary']);
  const land = await context.newPage();
  land.on('pageerror', (e) => consoleErrors.push(`option-pins landing pageerror: ${e.message}`));
  await land.goto(`${url}#x-glossary-open`);
  await land.getByTestId('xglossary-source').and(land.locator(':focus')).waitFor({ timeout: 5000 });
  await land.waitForTimeout(500);
  const spotted = await land.evaluate(() => ({
    title: /** @type {HTMLElement} */ (document.querySelector('[data-testid="xglossary"] h4')).getBoundingClientRect().top,
    bar: /** @type {HTMLElement} */ (document.querySelector('.options > .top')).getBoundingClientRect().bottom,
  }));
  check(spotted.title >= spotted.bar && spotted.title < spotted.bar + 40, `术语表单独置顶着：标题停在标题栏下面（${Math.round(spotted.title)} / ${Math.round(spotted.bar)}）`);
  await land.close();
  await options.bringToFront();
  await pin('xglossary').click();
  await at(KEPT_PINS);
}
