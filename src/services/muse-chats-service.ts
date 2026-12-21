// 「Muse」页（DECISIONS §115）：Muse 网页版聊天列表的写入（加锁读改写）。只读写本机存储，不联网——不向 Muse 发任何请求。
// 页面脚本交来的快照当不可信输入校验（parseMuseSnapshot）；设置里关掉时一个字都不记。

import { forgetMuseChats, mergeMuseSnapshot, parseMuseSnapshot } from '../core/muse-chats';
import type { AppContext } from './context';
import { stores } from './repo';

/** Muse 页面里的脚本交来的一份快照：左侧栏的列表、当前聊天的最后一条。没变化时不写存储 */
export async function ingestMuseSnapshot(ctx: AppContext, raw: unknown): Promise<void> {
  const snap = parseMuseSnapshot(raw);
  if (!snap) return;
  if (!(await stores.settings.read(ctx.kv)).museChats.enabled) return;
  await ctx.locker.withLock(stores.museChats.key, async () => {
    const state = await stores.museChats.read(ctx.kv);
    const next = mergeMuseSnapshot(state, snap, ctx.now(), ctx.timeZone);
    if (next !== state) await stores.museChats.write(ctx.kv, next);
  });
}

/** 从本机的列表里拿掉：指定的几个、左侧栏里已经不见的那些，或全部（Muse 上的聊天不受影响） */
export async function forgetMuse(ctx: AppContext, which: readonly string[] | 'gone' | 'all'): Promise<void> {
  await stores.museChats.update(ctx.kv, ctx.locker, (state) => forgetMuseChats(state, which));
}
