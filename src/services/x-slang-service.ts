// 疑似俚语的「解释」（2026-12-24 新增，用户要求，见 DECISIONS §138）：你在悬停翻译的浮层里点了某个词的「解释」，页面脚本把那个词、机器译文、
// 这条帖子和页面上读得到的上下文交过来（和「解读」同一份，见 x-context.ts 的 buildInput）；这里校验、调一次大模型，把意思和推荐译法交回去。
// 只在你点的时候运行，一次点击一次调用。用的就是"X 帖子解读"那个模型和它的预算：花费记在同一项里，预算不够、没填 Key 时不发请求，照实说。
// 帖子内容和模型的回答都是不可信数据：只当文字。结果不存本机；推荐译法要你看过、点了「存进术语表」才存。

import { X_SLANG } from '../config/defaults';
import { X_SLANG_SCHEMA, buildXSlangPrompt } from '../core/prompts';
import { llmCostUsd, llmPrice } from '../core/spend';
import { clip, wellFormed } from '../core/text';
import { sanitizeXInterpretInput } from '../core/x-context';
import { parseXSlangAnswer, xSlangWord, type XSlangReply } from '../core/x-slang';
import { sanitizeXTranslateTo, xLangName } from '../core/x-translate';
import type { AppContext } from './context';
import { AppError, toAppError } from './errors';
import { getLlm } from './llm-factory';
import { stores } from './repo';

/** 解释一个词；任何失败都变成一句人话交回浮层，不抛出 */
export async function explainXSlang(ctx: AppContext, raw: { word?: unknown; translation?: unknown; to?: unknown; input?: unknown }): Promise<XSlangReply> {
  try {
    const { xContext } = await stores.settings.read(ctx.kv);
    if (!xContext.enabled || !xContext.hoverTranslate || !xContext.slangHint) throw new AppError('input', '疑似俚语提醒已经在设置里关掉了');
    const input = sanitizeXInterpretInput(raw.input);
    const word = input && xSlangWord(raw.word, [input.post.text, input.quote?.text]);
    if (!input || !word) throw new AppError('input', '没读到这个词所在的帖子', '移开再停上来试试');
    const translation = typeof raw.translation === 'string' ? wellFormed(clip(raw.translation, X_SLANG.maxTranslationChars)) : '';
    const llm = await getLlm(ctx, 'xContext');
    const { system, user } = buildXSlangPrompt({ word, translation, language: xLangName(sanitizeXTranslateTo(raw.to), true), input });
    const { value, usage } = await llm.generateJsonWithUsage({ system, user, schema: X_SLANG_SCHEMA, schemaName: 'x_slang', effort: X_SLANG.effort });
    const answer = parseXSlangAnswer(value);
    if (!answer) throw new AppError('llm', '大模型没有给出解释', '再点一次试试');
    return { ok: true, ...answer, model: llm.model, usd: llmCostUsd(llm.model, usage.inputTokens, usage.outputTokens), estimatedPrice: !llmPrice(llm.model).known };
  } catch (e) {
    const secrets = await stores.secrets.read(ctx.kv).catch(() => undefined);
    const err = toAppError(e, secrets ? [secrets.anthropicApiKey, secrets.openaiApiKey] : []);
    return { ok: false, message: err.message, ...(err.hint ? { hint: err.hint } : {}) };
  }
}
