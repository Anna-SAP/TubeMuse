// 侧边栏顶上的跨浏览器同步提醒（DECISIONS §146）：平常不出现，只在要你动手时（换了 Google 账号、要重新授权、API 没启用……）说一句。
// 打开侧边栏时顺便让后台看一眼云端，另一个浏览器刚改的不用等。

import { useEffect } from 'preact/hooks';
import { cloudNeedsYou, sendCloudOp } from '../../services/cloud-sync-service';
import { stores } from '../../services/repo';
import { appCtx, useStore } from '../shared/app';
import { Notice } from '../shared/components';

export function CloudBanner() {
  const st = useStore(stores.cloudSync);
  const auth = useStore(stores.youtubeAuth);
  useEffect(() => {
    void stores.cloudSync.read(appCtx().kv).then((s) => (s.enabled ? sendCloudOp({ op: 'open' }) : undefined)).catch(() => undefined);
  }, []);
  // 没连接、授权过期时，上面那条横幅已经在说同一件事了
  if (!st || !auth || auth.renewFailedAt) return null;
  const need = cloudNeedsYou(st);
  if (!need) return null;
  return (
    <Notice kind="warn">
      <span data-testid="cloud-banner">
        {need.message}。{need.hint && <span class="muted">{need.hint}</span>}{' '}
        <button class="btn link small" onClick={() => chrome.runtime.openOptionsPage()}>
          打开设置
        </button>
      </span>
    </Notice>
  );
}
