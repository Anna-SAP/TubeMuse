// X 帖子悬停翻译（2026-12-24 新增，见 DECISIONS §134）：鼠标在一张外文帖子上停满时间，页面脚本把正文（和引用的原文）交过来，
// 这里用 Chrome 自带的本机翻译（Translator API，端侧模型）译好交回去。文字不离开这台电脑：不发网络请求、不调大模型、不存本机。
// 为什么放在后台：语言包能不能用，Chrome 是按来源记的（没在这个来源下建过的一律答"要下载"）。后台和设置页是同一个来源，
// 在设置页下载过，这里就答"可以用"；放在 x.com 的页面脚本里，设置页下载了也不算数。
// 术语表（DECISIONS §135）每次现读：你刚存的一条，下一次译就用上。
// 疑似俚语提醒（DECISIONS §138）也在这里判：译完拿原文和译文看一遍，只在本机，不发请求；术语表在后台，已经定过译法的词这里就能排除。
// Firefox 没有本机翻译（DECISIONS §142）：你在设置页打开「用大模型译」之后，改由你填了 Key 的大模型译，一条帖子（正文 + 引用）一次请求，
// 走每日上限和记账。默认关：没打开时一个请求都不发，照实说怎么开。有本机翻译的浏览器永远只在本机译，不看这个开关。
// 语言包没下载时只如实回答，绝不在这里触发下载（translator.translate 先查状态，不是 available 就不创建）。

import { X_TRANSLATE } from '../config/defaults';
import { X_TRANSLATE_SCHEMA, buildXTranslatePrompt } from '../core/prompts';
import { llmCostUsd, llmPrice } from '../core/spend';
import { askLlm, readLlm, sanitizeXSegments, sanitizeXTranslateTo, translateBlock, xLangName, xSlangLines, type XSegment, type XSegmentReply, type XTermFinder, type XTranslateBill, type XTranslateReply } from '../core/x-translate';
import { effectiveTerms, termFinder } from '../core/x-glossary';
import { findXSlang, type XSlang } from '../core/x-slang';
import type { AppContext } from './context';
import { toAppError } from './errors';
import { getLlm } from './llm-factory';
import { LocalTranslateError } from './local-translator';
import { stores } from './repo';

/** goOn 返回 false：同一个标签页又要译别的帖子了，这一条停下不译完（不堆积） */
export async function translateXPost(ctx: AppContext, raw: { segments?: unknown; to?: unknown }, goOn: () => boolean): Promise<XTranslateReply> {
  const { xContext } = await stores.settings.read(ctx.kv);
  if (!xContext.enabled || !xContext.hoverTranslate) return { dropped: 'off' };
  const target = sanitizeXTranslateTo(raw.to);
  const find = termFinder(effectiveTerms(await stores.xGlossary.read(ctx.kv), target));
  const segments = sanitizeXSegments(raw.segments) ?? [];
  const hint = (part: XSegmentReply, segment: XSegment): XSegmentReply => {
    const slang = part.ok && xContext.slangHint ? suspects(segment, target, part.text, find) : [];
    return part.ok && slang.length ? { ...part, slang } : part;
  };
  if (!ctx.translator && ctx.noLocalTranslator) {
    if (!xContext.translateLlm) return { parts: segments.map(() => ({ ok: false, reason: 'llm_off' })) };
    const done = await inTurn(() => (goOn() ? translateWithLlm(ctx, segments, target, find) : undefined));
    return done ? { ...done, parts: done.parts.map((p, i) => hint(p, segments[i]!)) } : { dropped: 'superseded' };
  }
  const parts: XSegmentReply[] = [];
  for (const segment of segments) {
    const part = await translateSegment(ctx, segment, target, goOn, find);
    if (!part) return { dropped: 'superseded' };
    parts.push(hint(part, segment));
  }
  return { parts };
}

let last: Promise<unknown> = Promise.resolve();
/**
 * 大模型译的一次只发一条：前一条没回来，新的等着；等的时候又停到别处去了，轮到时就不发了——最多一条在跑、一条在等，不堆积。
 * 已经发出去的不撤：钱多半已经花了，译好照样交回去存着，再停上来就有
 */
function inTurn<T>(work: () => T | Promise<T>): Promise<T> {
  const mine = last.then(work);
  last = mine.catch(() => undefined);
  return mine;
}

/** 正文和引用一起，一次请求。出了什么错都变成一句人话，不抛出 */
async function translateWithLlm(ctx: AppContext, segments: readonly XSegment[], target: string, find: XTermFinder | undefined): Promise<{ parts: XSegmentReply[]; bill?: XTranslateBill }> {
  try {
    const asks = segments.map((s) => askLlm(s.runs, find));
    const llm = await getLlm(ctx, 'xTranslate');
    const { system, user } = buildXTranslatePrompt({
      language: xLangName(target, true),
      parts: asks.map((a, i) => ({ id: segments[i]!.role, from: xLangName(segments[i]!.source), text: a.text, keep: a.keeps, terms: a.terms.map((t, n) => ({ tag: `${a.tag}${n + 1}`, target: t.target })) })),
    });
    const { value, usage } = await llm.generateJsonWithUsage({ system, user, schema: X_TRANSLATE_SCHEMA, schemaName: 'x_translate', ...X_TRANSLATE.llm });
    const got = (value as { parts?: unknown } | null)?.parts;
    const answers = Array.isArray(got) ? (got as { id?: unknown; text?: unknown }[]) : [];
    const parts = asks.map((ask, i): XSegmentReply => {
      const text = answers.find((a) => a?.id === segments[i]!.role)?.text;
      const read = typeof text === 'string' ? readLlm(ask, text) : undefined;
      return read ? { ok: true, ...read } : { ok: false, reason: 'llm', why: '这一段没有给出译文。移开再停上来会重试' };
    });
    return { parts, bill: { model: llm.model, usd: llmCostUsd(llm.model, usage.inputTokens, usage.outputTokens), estimatedPrice: !llmPrice(llm.model).known } };
  } catch (e) {
    const secrets = await stores.secrets.read(ctx.kv).catch(() => undefined);
    const err = toAppError(e, secrets ? [secrets.anthropicApiKey, secrets.openaiApiKey] : []);
    const why = [err.message, err.hint].filter(Boolean).join('。');
    return { parts: segments.map(() => ({ ok: false, reason: 'llm', why })) };
  }
}

/** 疑似俚语：只是附带的提示，判的时候出错就当没有，译文照给 */
function suspects({ source, runs }: XSegment, target: string, translation: string, find: XTermFinder | undefined): XSlang[] {
  try {
    return findXSlang({ lines: xSlangLines(runs), source, target, translation, keeps: runs.flatMap((r) => (r.keep ? r.text : [])), find });
  } catch {
    return [];
  }
}

async function translateSegment(ctx: AppContext, { source, runs }: XSegment, target: string, goOn: () => boolean, find: XTermFinder | undefined): Promise<XSegmentReply | undefined> {
  const { translator } = ctx;
  if (!translator) return { ok: false, reason: 'no_api' };
  try {
    const done = await translateBlock(runs, (t) => translator.translate({ source, target }, t), { goOn, find });
    return done && { ok: true, ...done };
  } catch (e) {
    return { ok: false, reason: e instanceof LocalTranslateError ? e.reason : 'failed' };
  }
}
