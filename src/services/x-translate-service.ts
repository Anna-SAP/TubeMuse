// X 帖子悬停翻译（2026-12-24 新增，见 DECISIONS §134）：鼠标在一张外文帖子上停满时间，页面脚本把正文（和引用的原文）交过来，
// 这里用 Chrome 自带的本机翻译（Translator API，端侧模型）译好交回去。文字不离开这台电脑：不发网络请求、不调大模型、不存本机。
// 为什么放在后台：语言包能不能用，Chrome 是按来源记的（没在这个来源下建过的一律答"要下载"）。后台和设置页是同一个来源，
// 在设置页下载过，这里就答"可以用"；放在 x.com 的页面脚本里，设置页下载了也不算数。
// 术语表（DECISIONS §135）每次现读：你刚存的一条，下一次译就用上。
// 疑似俚语提醒（DECISIONS §138）也在这里判：译完拿原文和译文看一遍，只在本机，不发请求；术语表在后台，已经定过译法的词这里就能排除。
// 语言包没下载时只如实回答，绝不在这里触发下载（translator.translate 先查状态，不是 available 就不创建）。

import { sanitizeXSegments, sanitizeXTranslateTo, translateBlock, xSlangLines, type XSegment, type XSegmentReply, type XTermFinder, type XTranslateReply } from '../core/x-translate';
import { effectiveTerms, termFinder } from '../core/x-glossary';
import { findXSlang, type XSlang } from '../core/x-slang';
import type { AppContext } from './context';
import { LocalTranslateError } from './local-translator';
import { stores } from './repo';

/** goOn 返回 false：同一个标签页又要译别的帖子了，这一条停下不译完（不堆积） */
export async function translateXPost(ctx: AppContext, raw: { segments?: unknown; to?: unknown }, goOn: () => boolean): Promise<XTranslateReply> {
  const { xContext } = await stores.settings.read(ctx.kv);
  if (!xContext.enabled || !xContext.hoverTranslate) return { dropped: 'off' };
  const target = sanitizeXTranslateTo(raw.to);
  const find = termFinder(effectiveTerms(await stores.xGlossary.read(ctx.kv), target));
  const parts: XSegmentReply[] = [];
  for (const segment of sanitizeXSegments(raw.segments) ?? []) {
    const part = await translateSegment(ctx, segment, target, goOn, find);
    if (!part) return { dropped: 'superseded' };
    const slang = part.ok && xContext.slangHint ? suspects(segment, target, part.text, find) : [];
    parts.push(part.ok && slang.length ? { ...part, slang } : part);
  }
  return { parts };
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
