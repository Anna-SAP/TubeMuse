// 侧边栏顶上的「立即同步」和最后一次同步成功的时间（2026-12-30，用户要求，从设置页标题栏移过来，见 DECISIONS §156）。
// 和设置页「26. 跨浏览器同步」里的按钮发同一条消息、读同一份状态，活都在后台做；时间就是那一节的"最近成功"，跟着存储变。
// 浏览器自己的侧边栏标题栏（版本号那一栏）放不进按钮，这里是紧挨着它的页面第一行。

import { useEffect, useState } from 'preact/hooks';
import { formatDateTime } from '../../core/time';
import { isCloudRunning, sendCloudOp } from '../../services/cloud-sync-service';
import type { AppError } from '../../services/errors';
import { stores } from '../../services/repo';
import { appCtx, asAppError, useStore } from '../shared/app';

/** 做完以后按钮上写"已同步"写多久 */
const DONE_MS = 2500;

/** 没开启同步时不出现。onError：后台没有应答（别的原因都记在状态里） */
export function CloudNow({ onError }: { onError: (e: AppError | undefined) => void }) {
  const st = useStore(stores.cloudSync);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), DONE_MS);
    return () => clearTimeout(timer);
  }, [done]);
  // 后来又同步成了（自动的，或者在设置页里点的）：不再写着"没同步成"
  useEffect(() => {
    setFailed(false);
    onError(undefined);
  }, [st?.lastOkAt]);
  if (!st?.enabled) return null;
  const running = busy || isCloudRunning(st);
  const problem = st.other ? '同步停下了' : !running && (failed || st.error) ? '没同步成' : undefined;
  const why = st.other ? '现在授权的是另一个 Google 账号，要你选怎么办' : st.error ? [st.error.message, st.error.hint].filter(Boolean).join('。') : '后台没有应答';
  const at = st.lastOkAt ? formatDateTime(st.lastOkAt, appCtx().timeZone) : undefined;
  const sync = async (): Promise<void> => {
    setBusy(true);
    setDone(false);
    setFailed(false);
    onError(undefined);
    try {
      await sendCloudOp({ op: 'sync' });
      // 没同步成的不报错，原因记在状态里：先看一眼，免得闪一下"已同步"
      const now = await stores.cloudSync.read(appCtx().kv);
      setDone(!now.error && !now.other);
    } catch (e) {
      setFailed(true);
      onError(await asAppError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="sync-now" data-testid="sync-now">
      {problem && (
        <button class="btn link" title={`${why}。点一下，到设置页「26. 跨浏览器同步」看怎么办`} data-testid="sync-now-why" onClick={() => chrome.runtime.openOptionsPage()}>
          {problem}
        </button>
      )}
      {at ? (
        <time dateTime={new Date(st.lastOkAt!).toISOString()} title={`最后一次同步成功：${at}`} data-testid="sync-now-at">
          {at}
        </time>
      ) : (
        <span class="muted" title="跨浏览器同步还没有成功过" data-testid="sync-now-at">
          尚未同步
        </span>
      )}
      <button class="btn" title="和另一个浏览器同步一次（跨浏览器同步）" disabled={running || !!st.other} data-testid="sync-now-btn" onClick={() => void sync()}>
        {running ? '正在同步…' : done && !problem ? '已同步' : '立即同步'}
      </button>
    </div>
  );
}
