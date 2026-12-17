// 收藏的导出 / 导入（DECISIONS §99、§112）：小红书、小宇宙、Suno、QQ 音乐各自一个文件。只读写本机存储，不联网。
// 导入时每一块数据在自己的锁里读改写（和侧边栏、页面脚本的收藏操作用同一把锁），合并规则见 core/favorites-file.ts。

import {
  PLATFORM_KEYS,
  buildFavoritesFile,
  combineReports,
  mergeFavoritesKey,
  type FavoritesFile,
  type FavoritesImportReport,
  type FavoritesKey,
  type FavoritesPayload,
  type FavoritesPlatform,
  type FavoritesStates,
  type KeyMerge,
  type ParsedFavorites,
} from '../core/favorites-file';
import { dayKey } from '../core/time';
import type { AppContext } from './context';
import { stores, type Store } from './repo';

const STORES: { [K in FavoritesKey]: Store<FavoritesStates[K]> } = {
  xhs: stores.xhs,
  xyzSaved: stores.xyzSaved,
  xyzFollows: stores.xyzFollows,
  suno: stores.suno,
  qqMusic: stores.qqMusic,
};

/** 这一页现在的收藏（读出来的都校验过） */
export async function readFavorites(ctx: AppContext, platform: FavoritesPlatform): Promise<FavoritesPayload> {
  const out: Record<string, unknown> = {};
  for (const key of PLATFORM_KEYS[platform]) out[key] = await STORES[key].read(ctx.kv);
  return out as FavoritesPayload;
}

/** 导出这一页的收藏：返回文件内容和文件名（由页面交给浏览器存进下载文件夹） */
export async function exportFavorites(ctx: AppContext, platform: FavoritesPlatform): Promise<{ file: FavoritesFile; filename: string; text: string }> {
  const now = ctx.now();
  const { file, filename } = buildFavoritesFile(platform, await readFavorites(ctx, platform), now, dayKey(now, ctx.timeZone));
  return { file, filename, text: `${JSON.stringify(file, null, 2)}\n` };
}

async function mergeOne<K extends FavoritesKey>(ctx: AppContext, key: K, incoming: FavoritesStates[K], write: boolean): Promise<KeyMerge<FavoritesStates[K]>> {
  const store = STORES[key];
  if (!write) return mergeFavoritesKey(key, await store.read(ctx.kv), incoming);
  let result: KeyMerge<FavoritesStates[K]> | undefined;
  await store.update(ctx.kv, ctx.locker, (current) => {
    result = mergeFavoritesKey(key, current, incoming);
    return result.state;
  });
  return result!;
}

async function run(ctx: AppContext, parsed: ParsedFavorites, write: boolean): Promise<FavoritesImportReport> {
  const merges: KeyMerge<unknown>[] = [];
  for (const key of PLATFORM_KEYS[parsed.platform]) {
    const incoming = parsed.payload[key];
    if (incoming !== undefined) merges.push(await mergeOne(ctx, key, incoming, write));
  }
  return combineReports(merges, parsed.invalid);
}

/** 导入前先算一遍会怎样（不写入） */
export function previewFavoritesImport(ctx: AppContext, parsed: ParsedFavorites): Promise<FavoritesImportReport> {
  return run(ctx, parsed, false);
}

/** 导入：和本机已有的收藏合并去重，写入本机；返回实际做了什么 */
export function importFavorites(ctx: AppContext, parsed: ParsedFavorites): Promise<FavoritesImportReport> {
  return run(ctx, parsed, true);
}
