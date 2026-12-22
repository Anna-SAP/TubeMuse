// X 上下文解读（2026-12-21 新增，见 DECISIONS §118）：你在 X 时间线上点了某一条帖子的「解读」，页面脚本把那一条和页面上读得到的
// 上下文交过来；这里校验（页面内容不可信）、算出缺了哪些上下文、调一次大模型、把回答整理成固定的三行交回去。
// 只在你点的时候运行，一次点击一次调用；发送的内容见 core/prompts.ts 的 buildXContextPrompt。结果不存本机（只在那个标签页的内存里）。
// 模型与强度（2026-12-22，见 DECISIONS §122）：用这个任务的专用模型（默认 claude-opus-5-6，设置页可改）；第一次点是 medium 强度，
// 「重新解读」是深挖——同一个模型、high 强度，不换更贵的模型。预算照旧：调用前按这个模型的最坏情况预扣，不够就不发请求并说明。

import { X_CONTEXT } from '../config/defaults';
import { X_CONTEXT_SCHEMA, buildXContextPrompt } from '../core/prompts';
import { llmCostUsd, llmPrice } from '../core/spend';
import { parseXInterpretation, sanitizeXInterpretInput, xContextGaps, xInterpretable, type XInterpretReply } from '../core/x-context';
import type { AppContext } from './context';
import { AppError, toAppError } from './errors';
import { getLlm } from './llm-factory';
import { stores } from './repo';

/**
 * 解读一条帖子；任何失败都变成一句人话交回页面（显示在那条帖子下面），不抛出。
 * deep = 你点的是「重新解读」：同一个模型，思考强度从 medium 升到 high。
 */
export async function interpretXPost(ctx: AppContext, raw: unknown, opts: { deep?: boolean } = {}): Promise<XInterpretReply> {
  const deep = opts.deep === true;
  try {
    const settings = await stores.settings.read(ctx.kv);
    if (!settings.xContext.enabled) throw new AppError('input', 'X 上下文解读已在设置中关闭', '在设置页"25. X 上下文解读"打开');
    const input = sanitizeXInterpretInput(raw);
    if (!input) throw new AppError('input', '没读到这条帖子的内容', '刷新 X 页面后再点一次');
    if (!xInterpretable(input)) throw new AppError('input', '这条帖子没有可以解读的文字（只有图片 / 视频，TubeMuse 不读图）');
    const gaps = xContextGaps(input);
    const llm = await getLlm(ctx, 'xContext');
    const { system, user } = buildXContextPrompt(input, gaps);
    const { value, usage } = await llm.generateJsonWithUsage({ system, user, schema: X_CONTEXT_SCHEMA, schemaName: 'x_context', effort: deep ? X_CONTEXT.effort.deep : X_CONTEXT.effort.first, timeoutMs: X_CONTEXT.timeoutMs });
    const lines = parseXInterpretation(value);
    if (!lines) throw new AppError('llm', '大模型没有给出完整的三行解读', '再点一次"重试解读"；反复这样时，在设置页"1. 大模型"给"X 帖子解读"换一个模型');
    return { ok: true, lines, gaps, model: llm.model, deep, usd: llmCostUsd(llm.model, usage.inputTokens, usage.outputTokens), estimatedPrice: !llmPrice(llm.model).known };
  } catch (e) {
    const secrets = await stores.secrets.read(ctx.kv).catch(() => undefined);
    const err = toAppError(e, secrets ? [secrets.anthropicApiKey, secrets.openaiApiKey] : []);
    return { ok: false, message: err.message, ...(err.hint ? { hint: err.hint } : {}) };
  }
}
