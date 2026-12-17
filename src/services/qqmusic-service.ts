// QQ 音乐（DECISIONS §111）：收藏与标签的写入（加锁读改写）。只读写本机存储，不联网。
// 操作只从侧边栏「QQ」页来（QQ 音乐的页面上不放按钮）；歌的信息是页面脚本读来的，由 parseQqMusicOp 逐项校验过。

import { applyQqMusicOp, type QqMusicOp } from '../core/qqmusic';
import type { AppContext } from './context';
import { stores } from './repo';

export type QqMusicReply = { ok: true } | { ok: false; error: string };

export async function applyQqMusic(ctx: AppContext, op: QqMusicOp): Promise<QqMusicReply> {
  let error: string | undefined;
  await stores.qqMusic.update(ctx.kv, ctx.locker, (state) => {
    const r = applyQqMusicOp(state, op, ctx.now());
    error = r.error;
    return r.state;
  });
  return error ? { ok: false, error } : { ok: true };
}
