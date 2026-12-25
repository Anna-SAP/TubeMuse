// 悬停翻译术语表的存取与同步（2026-12-24 新增，见 DECISIONS §135）。
// 本机（chrome.storage.local）的一份是准的：翻译、设置页都读它。浏览器的同步存储（chrome.storage.sync）是搬运用的：后台在两边任何一边变了之后
// 对一遍（syncGlossary），每个词取改得晚的那一份，两边写成一样。同步写不进去时本机的一条不少，原因记下来给设置页显示。
// 扩展自己不发任何请求：要不要真的传到别的电脑、怎么传，是浏览器的同步功能的事（Chrome 里没开同步时，它就只是本机的另一份）。

import { X_GLOSSARY } from '../config/defaults';
import { mergeGlossary, planSync, readSyncItems, setTerm, type XGlossaryState, type XGlossarySync } from '../core/x-glossary';
import { sanitizeXTranslateTo } from '../core/x-translate';
import type { AppContext } from './context';
import { glossarySharesSyncArea, stores } from './repo';

/** 改术语表：fn 给出新的一份（或一句为什么不行）。存好返回新的一份 */
export async function updateGlossary(ctx: AppContext, fn: (s: XGlossaryState, now: number) => { state: XGlossaryState } | { problem: string }): Promise<{ state: XGlossaryState } | { problem: string }> {
  return ctx.locker.withLock(stores.xGlossary.key, async () => {
    const r = fn(await stores.xGlossary.read(ctx.kv), ctx.now());
    if ('problem' in r) return r;
    const state = { ...r.state, rev: r.state.rev + 1 };
    await stores.xGlossary.write(ctx.kv, state);
    return { state };
  });
}

/** 浮层里存一条的回答：rev = 术语表现在是第几版 */
export type XGlossaryReply = { ok: true; rev: number } | { ok: false; problem: string };

/** 浮层里填的一条：页面脚本交来的，当不可信输入。悬停翻译关着时不收 */
export async function addTermFromTip(ctx: AppContext, raw: { source?: unknown; target?: unknown; to?: unknown }): Promise<XGlossaryReply> {
  const { xContext } = await stores.settings.read(ctx.kv);
  if (!xContext.enabled || !xContext.hoverTranslate) return { ok: false, problem: '悬停翻译已经在设置里关掉了，没有存' };
  const r = await updateGlossary(ctx, (s, now) => setTerm(s, { source: raw.source, target: raw.target, to: sanitizeXTranslateTo(raw.to) }, now));
  return 'problem' in r ? { ok: false, problem: r.problem } : { ok: true, rev: r.state.rev };
}

/** 本机和同步存储对一遍。没有变化时两边都不写（所以自己引起的变化通知不会没完没了） */
export async function syncGlossary(ctx: AppContext): Promise<void> {
  const { sync } = ctx;
  if (!sync) return;
  await ctx.locker.withLock(stores.xGlossary.key, async () => {
    let result: XGlossarySync;
    try {
      // 换过同步用的 Google 账号：那边那份是前一个账号的，两份不能混
      if (!glossarySharesSyncArea(await stores.cloudSync.read(ctx.kv))) throw new Error('跨浏览器同步换了 Google 账号，浏览器自带的同步存储里还是前一个账号的术语表，不再和它对。术语表现在走 Google Drive');
      const raw = await sync.getAll();
      const local = await stores.xGlossary.read(ctx.kv);
      const items = mergeGlossary(local.items, readSyncItems(raw));
      if (!same(items, local.items)) await stores.xGlossary.write(ctx.kv, { rev: local.rev + 1, items });
      const plan = planSync(items, raw);
      if (plan.remove.length) await sync.remove(plan.remove);
      if (Object.keys(plan.set).length) await sync.set(plan.set);
      result = { ok: !plan.left, left: plan.left };
    } catch (e) {
      result = { ok: false, left: 0, why: e instanceof Error ? e.message : String(e) };
    }
    if (JSON.stringify(await stores.xGlossarySync.read(ctx.kv)) !== JSON.stringify(result)) await stores.xGlossarySync.write(ctx.kv, result);
  });
}

function same(a: XGlossaryState['items'], b: XGlossaryState['items']): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
}

/** "清空全部数据"：先清同步存储里的再清本机，中间不让 syncGlossary 插进来（不然刚清掉的又从另一边补回来） */
export async function clearWithGlossary(ctx: AppContext, clearLocal: () => Promise<void>): Promise<void> {
  await ctx.locker.withLock(stores.xGlossary.key, async () => {
    try {
      const keys = Object.keys((await ctx.sync?.getAll()) ?? {}).filter((k) => k.startsWith(X_GLOSSARY.syncPrefix));
      if (keys.length) await ctx.sync?.remove(keys);
    } catch (e) {
      console.warn('[TubeMuse] 同步存储里的术语表没清掉', e instanceof Error ? e.message : e);
    }
    await clearLocal();
  });
}
