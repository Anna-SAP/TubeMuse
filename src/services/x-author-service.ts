// X 作者背景（2026-12-22 新增，用户要求，见 DECISIONS §124）：X 帖子解读的第四项。你在 X 时间线上点了某一条的「解读」，
// 页面脚本另外把这条帖子作者的显示名和 @用户名交过来；这里校验（页面内容不可信）、先看本机 7 天内查没查过，没查过才让大模型
// 用服务方自带的联网搜索去查（最多 3 次），把回答过两条底线（有引用的来源、搜到的网页对得上这个 @用户名）后存进本机、交回页面。
// DECISIONS §125：搜索改成直接调用（引用才带得上）；"公开资料不足"只记 1 天，并附一行诊断；可以不等缓存直接重查（fresh）。
// 和前三项的解读是两次互不相干的调用：这里拿不到帖子的任何内容，发出去的只有显示名和 @用户名（见 core/prompts.ts 的 buildXAuthorPrompt）。
// 只在你点的时候运行；预算照旧——调用前按最坏情况（搜满次数、输出写满）预扣，不够就不发请求并说明是这一步的搜索费用。

import { WEB_SEARCH_USD_PER_CALL, X_CONTEXT } from '../config/defaults';
import { buildXAuthorPrompt } from '../core/prompts';
import { llmCostUsd, llmPrice, webSearchUsd } from '../core/spend';
import { dayKey } from '../core/time';
import {
  X_AUTHOR_SCHEMA,
  cachedXAuthor,
  emptyXAuthorState,
  parseXAuthorResearch,
  rememberXAuthor,
  sanitizeXAuthorQuery,
  xAuthorDiag,
  xAuthorKey,
  xAuthorReply,
  type XAuthorProfile,
  type XAuthorReply,
} from '../core/x-author';
import { localIso, type AppContext } from './context';
import { AppError, toAppError } from './errors';
import { getLlm } from './llm-factory';
import { stores } from './repo';

const A = X_CONTEXT.author;

/** 被拒绝、被截断时怎么说（联网调研那条通道默认说的是"故事调研"） */
const WORDING = {
  refused: { message: '模型拒绝查这位作者的背景', hint: '前三项解读不受影响；不想每次都查，可以在设置页"25. X 上下文解读"关掉作者背景' },
  truncated: { message: '作者背景写到一半被截断了', hint: '再点一次"重查作者背景"；反复这样时，在设置页"1. 大模型"给"X 作者背景"换一个模型' },
};

/**
 * 查一位作者的背景；任何失败都变成一句人话交回页面（显示在第四项的位置），不抛出。
 * 同一位作者有效期内查过（查到的 cacheDays 天，资料不足的 insufficientCacheHours 小时）：直接给本机存着的结果，不发请求、不花钱。
 * fresh = 你点了"重查作者背景"：不看本机存着的，重新搜索（重新收费），结果盖掉旧的。
 */
export async function lookupXAuthor(ctx: AppContext, raw: unknown, fresh = false): Promise<XAuthorReply> {
  try {
    const settings = await stores.settings.read(ctx.kv);
    if (!settings.xContext.enabled) throw new AppError('input', 'X 上下文解读已在设置中关闭', '在设置页"25. X 上下文解读"打开');
    if (!settings.xContext.authorBackground) throw new AppError('input', '作者背景已在设置中关闭', '在设置页"25. X 上下文解读"打开');
    const query = sanitizeXAuthorQuery(raw);
    if (!query) throw new AppError('input', '没读到这条帖子作者的 @用户名，查不了作者背景', '刷新 X 页面后再点一次');
    // 同一位作者同时只查一次：两条帖子是同一个人发的、连着点时，后一次等前一次查完直接用结果
    return await ctx.locker.withLock(`run:xauthor:${xAuthorKey(query.handle)}`, async () => {
      const hit = fresh ? undefined : cachedXAuthor(await stores.xAuthors.read(ctx.kv), query.handle, ctx.now());
      if (hit) return xAuthorReply(hit, true);
      const llm = await getLlm(ctx, 'xAuthor');
      const { system, user } = buildXAuthorPrompt(query, localIso(ctx.now()), A.maxSearches);
      const { raw: research, usage } = await llm
        .research({ system, user, maxSearches: A.maxSearches, effort: A.effort, timeoutMs: A.timeoutMs, maxContinuations: A.maxContinuations, directSearch: A.directSearch, wording: WORDING })
        .catch((e: unknown) => {
          // 预算不够：说明是作者背景这一步的搜索费用（前三项是另一次调用，不受影响）
          if (e instanceof AppError && e.kind === 'llm_budget') {
            throw new AppError(
              'llm_budget',
              `作者背景这一步要联网搜索（最多 ${A.maxSearches} 次，每次 $${WEB_SEARCH_USD_PER_CALL[llm.provider].toFixed(2)}，搜到的网页内容另按输入计费），${e.message}`,
              `${e.hint ?? ''}${e.hint ? '；' : ''}前三项解读是另一次调用，不受影响`,
              e.retryAfterMs,
              e.billing,
            );
          }
          throw e;
        });
      const finding = parseXAuthorResearch(research, query.handle);
      if (!finding) throw new AppError('llm', '大模型没有按要求的格式给出作者背景', '再点一次"重查作者背景"（会再花一次搜索的钱）；反复这样时，在设置页"1. 大模型"给"X 作者背景"换一个模型');
      const searches = usage.webSearches ?? 0;
      const now = ctx.now();
      const profile: XAuthorProfile = {
        ...finding,
        handle: query.handle,
        checkedAt: now,
        date: dayKey(now, ctx.timeZone),
        provider: llm.provider,
        model: llm.model,
        searches,
        usd: Math.round((llmCostUsd(llm.model, usage.inputTokens, usage.outputTokens) + webSearchUsd(llm.provider, searches)) * 1e6) / 1e6,
        estimatedPrice: !llmPrice(llm.model).known,
        diag: xAuthorDiag(research, query.handle, usage),
        v: X_AUTHOR_SCHEMA,
      };
      await stores.xAuthors.update(ctx.kv, ctx.locker, (s) => rememberXAuthor(s, profile));
      return xAuthorReply(profile, false);
    });
  } catch (e) {
    const secrets = await stores.secrets.read(ctx.kv).catch(() => undefined);
    const err = toAppError(e, secrets ? [secrets.anthropicApiKey, secrets.openaiApiKey] : []);
    return { ok: false, message: err.message, ...(err.hint ? { hint: err.hint } : {}) };
  }
}

/** 设置页的"清除作者背景缓存"：清掉本机存着的全部作者背景；之后再解读会重新搜索（重新收费） */
export async function clearXAuthors(ctx: AppContext): Promise<void> {
  await stores.xAuthors.write(ctx.kv, emptyXAuthorState());
}
