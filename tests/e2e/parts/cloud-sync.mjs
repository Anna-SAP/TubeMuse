// @ts-check
// 跨浏览器同步（DECISIONS §146）：两个真的浏览器（两个用户目录）连同一个（假的）Google 账号，存储、后台、授权、Drive 请求都是真的跑。
// 首次合并、改动自动传过去、删除不复活、离线后各自的都在、换账号时停下、API 没启用时说清楚、断开后不再发请求。
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { check, shots } from '../harness.mjs';
import { E2E_CLIENT_SECRET } from '../mock-server.mjs';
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

  console.log('\n[跨浏览器同步：开启 → 增量申请 Drive 应用数据 → 两边现有的合在一起]');
  await write(sw, { ...video(V1, '音乐'), ...video(V2) });
  await write(sw2, { ...video(V1, '学习'), ...video(V3) });
  const asked = requests.filter((r) => r.path === '/oauth/authorize').length;
  await options.bringToFront();
  check((await options.getByTestId('cloud-now-top').count()) === 0, '没开启同步时，标题栏里没有「立即同步」（DECISIONS §155）');
  // 置顶只在这个浏览器里（DECISIONS §154）：下面来回同步之后，那一边还是默认的
  await options.getByTestId('pin-email').click();
  await options.locator('[data-testid="pin-email"][aria-pressed="true"]').waitFor({ timeout: 3000 });
  await options.getByTestId('cloud-enable').click();
  const topNow = options.getByTestId('cloud-now-top');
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
  // 翻到页尾再点标题栏里的「立即同步」：在标题那一行、点得到、真的同步了一次
  await options.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const row = await options.evaluate(() => {
    const y = (/** @type {string} */ s) => {
      const r = /** @type {HTMLElement} */ (document.querySelector(s)).getBoundingClientRect();
      return (r.top + r.bottom) / 2;
    };
    return { title: y('.options > .top .brand'), button: y('[data-testid="cloud-now-top"]'), wide: document.documentElement.scrollWidth - innerWidth };
  });
  const lastOk = () => sw.evaluate(async () => /** @type {any} */ ((await /** @type {any} */ (globalThis).chrome.storage.local.get('cloudSync')).cloudSync).lastOkAt);
  const okBefore = await lastOk();
  await topNow.click();
  check((await until(async () => (await lastOk()) > okBefore)) && drive().length > from && Math.abs(row.title - row.button) < 6 && row.wide <= 0, `标题栏里的「立即同步」和「TubeMuse 设置」同一行，页尾也点得到，同步了一次（${drive().length - from} 个请求）`);
  check(await until(async () => (await topNow.textContent()) === '已同步') && (await until(async () => (await topNow.textContent()) === '立即同步')), '做完写一下"已同步"，再变回来');
  await options.evaluate(() => window.scrollTo(0, 0));
  await options.screenshot({ path: join(shots, 'cloud-top.png') });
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

  console.log('\n[跨浏览器同步：没连上时各改各的，恢复后都在；失败说得清原因]');
  driveMode.api = 'off';
  await write(sw, { ...(await videos(sw)), ...video(V1, '又收回来') });
  await now(options);
  const failed = (await options.getByTestId('cloud-error').textContent()) ?? '';
  await options.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await options.getByTestId('cloud-top-why').click();
  const cause = await options.evaluate(() => ({ bar: document.querySelector('.options > .top')?.getBoundingClientRect().bottom ?? NaN, top: document.getElementById('cloud')?.getBoundingClientRect().top ?? NaN }));
  check((await options.getByTestId('cloud-top-why').textContent()) === '没同步成' && cause.top >= cause.bar && cause.top < cause.bar + 30, `没成功时标题栏里写"没同步成"，点它就到写着原因的那一节（${Math.round(cause.top)} / ${Math.round(cause.bar)}）`);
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
  check((await options.getByTestId('cloud-error').count()) === 0 && (await options.getByTestId('cloud-top-why').count()) === 0, '成功后失败原因收走，标题栏里的"没同步成"也收走');

  console.log('\n[跨浏览器同步：换了 Google 账号先停下，不把前一个账号的数据传过去]');
  driveMode.account = 'other';
  await options.getByRole('button', { name: '连接 YouTube' }).click();
  await options.getByTestId('cloud-switch').waitFor({ timeout: 15_000 });
  from = drive().length;
  check((await options.getByTestId('cloud-other').textContent()) === 'other@example.com' && driveFiles('other').length === 0, '写明现在是哪个账号；新账号的 Drive 里什么都没有');
  const panel = await t.openPanel();
  await panel.reload();
  await panel.getByTestId('cloud-banner').waitFor({ timeout: 10_000 });
  check(true, '侧边栏也提醒一句');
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
  await b.getByTestId('cloud-disable').click();
  await until(async () => (await b.getByTestId('cloud-status').textContent()) === '没有开启');
  await options.waitForTimeout(500);
  from = drive().length;
  await write(sw, before);
  await options.waitForTimeout(5000);
  check(drive().length === from && driveFiles('anna').length > 0 && Object.keys(await videos(sw2)).length === 3, '断开后改动不再传；云端和另一个浏览器里的都还在');
  await panel.reload();
  await other.close();
  rmSync(dir, { recursive: true, force: true });
}
