// 小宇宙"关注的节目"（DECISIONS §94）：读名单里各个节目的公开节目页，取出最新的几集，记在本机。
// 只向 www.xiaoyuzhoufm.com 发 GET /podcast/<节目 ID>：不带 Cookie（不用你的小宇宙账号）、不带 Referer、不跟随跳转、失败不自动重试；
// 一个一个读（不并发），两次之间隔 XYZ_FOLLOW.minIntervalMs；被小宇宙拦下时这一轮就此停下，照实说明。

import { HTTP_TIMEOUT_MS, XYZ_FOLLOW } from '../config/defaults';
import {
  XyzFollowPageError,
  addFollow,
  followDue,
  parsePodcastInput,
  parsePodcastPage,
  removeFollow,
  withFailure,
  withFeed,
  type XyzFollowFailure,
  type XyzFollowFeed,
} from '../core/xyz-follow';
import type { AppContext } from './context';
import { AppError } from './errors';
import { stores } from './repo';

/** 这次读失败的原因；blocked = 被小宇宙拦下了（或网络不通），同一轮里不用再试别的节目 */
class FollowFetchError extends Error {
  constructor(
    message: string,
    readonly hint: string,
    readonly blocked = false,
  ) {
    super(message);
    this.name = 'FollowFetchError';
  }
}

const host = (ctx: AppContext) => new URL(ctx.endpoints.xyzWeb).host;

async function fetchPodcastPage(ctx: AppContext, pid: string): Promise<string> {
  let res: Response;
  try {
    res = await ctx.http(`${ctx.endpoints.xyzWeb}/podcast/${pid}`, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'manual',
      cache: 'no-cache',
      headers: { Accept: 'text/html' },
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch {
    throw new FollowFetchError(`连不上小宇宙（${host(ctx)}，网络错误或超时）`, '检查网络后点"刷新"', true);
  }
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
    throw new FollowFetchError('小宇宙把这次请求转去了别的页面（通常是验证页），没有拿到节目页', '在浏览器里打开小宇宙确认能正常访问，过一会儿再刷新', true);
  }
  if (res.status === 404) throw new FollowFetchError('小宇宙上没有这个节目（HTTP 404）', '节目可能已下架或链接不对：可以从名单里移除');
  if (res.status === 403 || res.status === 418 || res.status === 429) {
    throw new FollowFetchError(`小宇宙拒绝了这次请求（HTTP ${res.status}）：访问太频繁或被判定为自动化访问时会这样`, '过一会儿再手动刷新；扩展不会自动重试', true);
  }
  if (!res.ok) throw new FollowFetchError(`小宇宙出错（HTTP ${res.status}）`, '稍后再刷新', res.status >= 500);
  try {
    return await res.text();
  } catch {
    throw new FollowFetchError('小宇宙的节目页没有读完（连接中断）', '检查网络后点"刷新"', true);
  }
}

async function readFeed(ctx: AppContext, pid: string): Promise<XyzFollowFeed> {
  const html = await fetchPodcastPage(ctx, pid);
  try {
    return parsePodcastPage(html, pid, ctx.now());
  } catch (e) {
    if (e instanceof XyzFollowPageError) throw new FollowFetchError(e.message, '过一会儿再刷新；如果一直这样，在浏览器里打开这个节目页看看');
    throw e;
  }
}

export interface XyzFollowRefreshOptions {
  /** 手动"刷新"：不看缓存和刚才的失败，名单里的全部重读 */
  force?: boolean;
  /** 只读这一个节目（刚加进名单的） */
  only?: string;
  /** 两次请求之间的等待（单测里换成不等的） */
  sleep?: (ms: number) => Promise<void>;
}

export interface XyzFollowRefreshResult {
  /** 这一轮真的向小宇宙读了、并且读到了的节目数 */
  updated: number;
  /** 读失败的节目数（原因记在各自的条目上） */
  failed: number;
  /** 被拦下后这一轮没有再读的节目数 */
  skipped: number;
  /** 中途停下的原因（被小宇宙拦下、网络不通） */
  stopped?: string;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * 更新"关注的节目"：该读的一个一个读，读到一个存一个（界面跟着出来）。同一时间只跑一轮——两处同时触发时，后来的那一轮
 * 开始前名单里的已经是新鲜的，不会重复请求。小宇宙功能关着时不读。
 */
export async function refreshXyzFollows(ctx: AppContext, opts: XyzFollowRefreshOptions = {}): Promise<XyzFollowRefreshResult> {
  const requestedAt = ctx.now();
  const sleep = opts.sleep ?? realSleep;
  return ctx.locker.withLock('run:xyzFollows', async () => {
    const settings = await stores.settings.read(ctx.kv);
    if (!settings.xyz.enabled) throw new AppError('input', '小宇宙功能已在设置中关闭', '在设置页「18. 小宇宙」打开后再刷新');
    const result: XyzFollowRefreshResult = { updated: 0, failed: 0, skipped: 0 };
    const start = await stores.xyzFollows.read(ctx.kv);
    const pids = start.podcasts.map((p) => p.pid).filter((pid) => !opts.only || pid === opts.only);
    let requested = false;
    for (const pid of pids) {
      const state = await stores.xyzFollows.read(ctx.kv);
      if (!state.podcasts.some((p) => p.pid === pid)) continue; // 这一轮进行中被移出了名单
      const feed = state.feeds[pid];
      // 手动刷新排在另一轮后面时，那一轮刚读到的直接用
      const justRead = !!feed && feed.fetchedAt >= requestedAt && !state.failures[pid];
      if (justRead || (!opts.force && !followDue(state, pid, ctx.now()))) continue;
      if (result.stopped) {
        result.skipped++;
        continue;
      }
      if (requested) await sleep(XYZ_FOLLOW.minIntervalMs);
      requested = true;
      try {
        const next = await readFeed(ctx, pid);
        await stores.xyzFollows.update(ctx.kv, ctx.locker, (s) => withFeed(s, pid, next));
        result.updated++;
      } catch (e) {
        const err = e instanceof FollowFetchError ? e : new FollowFetchError('读这个节目时出了意外错误', '再点一次"刷新"');
        const failure: XyzFollowFailure = { at: ctx.now(), message: err.message, hint: err.hint };
        await stores.xyzFollows.update(ctx.kv, ctx.locker, (s) => withFailure(s, pid, failure));
        result.failed++;
        if (err.blocked) result.stopped = err.message;
      }
    }
    return result;
  });
}

/** 把一个节目加进名单：粘贴节目页链接（或 24 位节目 ID）；链接里的参数一概不保存。返回节目 ID */
export async function addXyzFollow(ctx: AppContext, input: string, name = ''): Promise<string> {
  const parsed = parsePodcastInput(input);
  if ('problem' in parsed) throw new AppError('input', parsed.problem);
  await stores.xyzFollows.update(ctx.kv, ctx.locker, (s) => {
    const r = addFollow(s, parsed.pid, name, ctx.now());
    if (r.problem) throw new AppError('input', r.problem);
    return r.state;
  });
  return parsed.pid;
}

/** 移出名单，连同它读到的内容 */
export async function removeXyzFollow(ctx: AppContext, pid: string): Promise<void> {
  await stores.xyzFollows.update(ctx.kv, ctx.locker, (s) => removeFollow(s, pid));
}
