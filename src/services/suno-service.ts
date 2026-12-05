// Suno（DECISIONS §98）：收藏与标签的写入（加锁读改写）。只读写本机存储，不联网。
// 操作只从侧边栏「Suno」页来（Suno 页面上不放按钮）；歌的信息是页面脚本读来的，由 parseSunoOp 逐项校验过。

import { applySunoOp, type SunoOp } from '../core/suno';
import type { AppContext } from './context';
import { stores } from './repo';

export type SunoReply = { ok: true } | { ok: false; error: string };

export async function applySuno(ctx: AppContext, op: SunoOp): Promise<SunoReply> {
  let error: string | undefined;
  await stores.suno.update(ctx.kv, ctx.locker, (state) => {
    const r = applySunoOp(state, op, ctx.now());
    error = r.error;
    return r.state;
  });
  return error ? { ok: false, error } : { ok: true };
}
