// 一键导出 / 清空。导出不含 API Key（避免密钥随文件扩散），其余本地数据全量导出。

import type { AppContext } from './context';
import { withCloudPaused } from './cloud-sync-service';
import { isExported } from './repo';
import { clearWithGlossary } from './x-glossary-service';

export interface ExportFile {
  app: 'TubeMuse';
  formatVersion: 1;
  exportedAt: string;
  note: string;
  data: Record<string, unknown>;
}

export async function exportAll(ctx: AppContext): Promise<ExportFile> {
  const all = await ctx.kv.getAll();
  const data: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(all)) {
    if (!isExported(k) || k.startsWith('e2e')) continue;
    data[k] = v;
  }
  return {
    app: 'TubeMuse',
    formatVersion: 1,
    exportedAt: new Date(ctx.now()).toISOString(),
    note: '本文件包含 TubeMuse 在本机保存的全部数据，但不含 API Key 与 YouTube 授权令牌；中文配音只导出视频与文件的对应关系和偏移（dubs），不含音频文件本身（那是你自己选的本地文件）；配音字幕的文字（dubSubs:…）在内。',
    data,
  };
}

/** 清空全部本地数据（含 YouTube 访问令牌；令牌仍有效时先向 Google 吊销），IndexedDB 里的中文配音音频，和同步存储里的术语表。 */
export async function clearAll(ctx: AppContext): Promise<void> {
  await ctx.auth.disconnect().catch(() => undefined);
  // 跨浏览器同步也跟着关掉：云端那份和别的浏览器都不动
  await withCloudPaused(ctx, () => clearWithGlossary(ctx, () => ctx.kv.clear()));
  await ctx.dubAudio?.clear();
}
