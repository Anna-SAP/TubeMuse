// 「文章」页：给邮件文章和 Hacker News 条目评分（按文章缓存，同一篇隔天再出现时不再花钱）、写总体结论、译 HN 标题、收藏与标签（所有写入都经这里，加锁读改写）。
// 翻译、评分和总体结论只在你点按钮时运行，在侧边栏里直接调大模型；发送的内容见 core/prompts.ts 的 buildEmail…Prompt、buildHn…Prompt。

import { EMAIL, HN, LLM_TASKS } from '../config/defaults';
import { applyEmailOp, completeSaved, digestStats, keepLatest, parseScores, parseVerdict, rankArticles, verdictKey, type EmailArticle, type EmailOp } from '../core/email';
import { parseTitles, titleKey, withTitles } from '../core/hn';
import {
  EMAIL_SCORE_SCHEMA,
  EMAIL_VERDICT_SCHEMA,
  HN_TITLES_SCHEMA,
  HN_VERDICT_SCHEMA,
  buildEmailScorePrompt,
  buildEmailVerdictPrompt,
  buildHnScorePrompt,
  buildHnTitlesPrompt,
  buildHnVerdictPrompt,
} from '../core/prompts';
import { llmPrice, translationCostUsd } from '../core/subtitles';
import type { AppContext } from './context';
import { AppError } from './errors';
import { getLlm, taskModel } from './llm-factory';
import { stores, type Settings } from './repo';

/** LLM_TASKS 里打分的典型用量按一封邮件多少篇算 */
const EMAIL_TYPICAL_ARTICLES = 15;

/** 这批文章是哪儿来的：打开的邮件，还是 Hacker News 的条目列表（评分口径一样，提示词和结论的写法不同，DECISIONS §157） */
export type ArticleSource = 'mail' | 'hn';

export interface EmailScoreResult {
  /** 这次发给大模型的篇数 */
  asked: number;
  scored: number;
  /** 大模型没给出可用分数的篇数（不补分，界面说明，可以再点一次） */
  missing: number;
  /** 已有评分、没有再花钱的篇数 */
  cached: number;
  /** 按服务方报告的用量估算的花费（美元） */
  usd: number;
  /** 模型不在价格表里：按最贵一档估算 */
  estimatedPrice: boolean;
  model: string;
  /** 总体结论：这次没写（一篇都没评到）/ 写好了 / 没写成（分数已经存好，可以单独再写一次） */
  verdict: 'skipped' | 'written' | 'failed';
  /** 没写成的原因，由界面转成人话 */
  verdictError?: unknown;
}

export interface EmailScoreOptions {
  /** 忽略已有评分，全部重评（"重新评估"） */
  force?: boolean;
  /** 不写就是邮件 */
  source?: ArticleSource;
  onProgress?: (done: number, total: number) => void;
}

/** 这次评估大约花多少（界面在按钮下面说明）：按典型用量算的估计，实际花费评完显示 */
export function estimateEmailUsd(settings: Settings, articleCount: number): { usd: number; model: string } {
  const score = LLM_TASKS.emailScore.typical;
  const verdict = LLM_TASKS.emailVerdict.typical;
  const { model } = taskModel(settings, 'emailScore');
  const usd = translationCostUsd(model, (score.inputTokens / EMAIL_TYPICAL_ARTICLES) * articleCount, (score.outputTokens / EMAIL_TYPICAL_ARTICLES) * articleCount);
  return { usd: usd + translationCostUsd(taskModel(settings, 'emailVerdict').model, verdict.inputTokens, verdict.outputTokens), model };
}

/** 译这么多条标题大约花多少：同样是按典型用量算的估计 */
export function estimateTitlesUsd(settings: Settings, count: number): number {
  const t = LLM_TASKS.articleTitles.typical;
  return translationCostUsd(taskModel(settings, 'articleTitles').model, (t.inputTokens / HN.titleBatch) * count, (t.outputTokens / HN.titleBatch) * count);
}

function assertEnabled(settings: Settings): void {
  if (!settings.email.enabled) throw new AppError('input', '「文章」已在设置中关闭', '在设置页"16. 文章"打开');
}

export interface TitlesResult {
  /** 这次发给大模型的条数（译过的不再发） */
  asked: number;
  done: number;
  /** 大模型没给出译名的条数（不拿原文充数，界面说明，可以再点一次） */
  missing: number;
  usd: number;
  estimatedPrice: boolean;
  model: string;
}

/** 把还没译过的 HN 标题译成简体中文，只发标题。每批译好就存下 */
export async function translateTitles(ctx: AppContext, articles: readonly EmailArticle[]): Promise<TitlesResult> {
  return ctx.locker.withLock('run:email', async () => {
    assertEnabled(await stores.settings.read(ctx.kv));
    const known = await stores.articleTitles.read(ctx.kv);
    const todo = [...new Set(articles.map((a) => a.title))].filter((t) => !known[titleKey(t)]);
    const result: TitlesResult = { asked: todo.length, done: 0, missing: 0, usd: 0, estimatedPrice: false, model: '' };
    if (!todo.length) return result;
    const llm = await getLlm(ctx, 'articleTitles');
    result.model = llm.model;
    result.estimatedPrice = !llmPrice(llm.model).known;
    for (let i = 0; i < todo.length; i += HN.titleBatch) {
      const batch = todo.slice(i, i + HN.titleBatch);
      const { system, user, refs } = buildHnTitlesPrompt(batch);
      const { value, usage } = await llm.generateJsonWithUsage({ system, user, schema: HN_TITLES_SCHEMA, schemaName: 'hn_titles', effort: 'low' });
      const got = parseTitles(value, refs);
      const at = ctx.now();
      await stores.articleTitles.update(ctx.kv, ctx.locker, (s) => {
        const next = { ...s };
        for (const [title, zh] of got) next[titleKey(title)] = { zh, at, model: llm.model };
        return keepLatest(next, HN.maxTitles);
      });
      await completeSavedArticles(ctx);
      result.done += got.size;
      result.missing += batch.length - got.size;
      result.usd += translationCostUsd(llm.model, usage.inputTokens, usage.outputTokens);
    }
    return result;
  });
}

/** 按这封邮件（这一页列表）现在的分数写总体结论（调用方持有 run:email）。花费记进 result，大模型的回答可用才存 */
async function writeVerdict(ctx: AppContext, articles: readonly EmailArticle[], result: EmailScoreResult, source: ArticleSource): Promise<void> {
  const hn = source === 'hn';
  const llm = await getLlm(ctx, 'emailVerdict');
  const named = hn ? withTitles(articles, await stores.articleTitles.read(ctx.kv)) : articles;
  const rows = rankArticles(named, await stores.emailScores.read(ctx.kv));
  const stats = digestStats(rows);
  const { system, user } = (hn ? buildHnVerdictPrompt : buildEmailVerdictPrompt)(rows, stats);
  const { value, usage } = await llm.generateJsonWithUsage({ system, user, schema: hn ? HN_VERDICT_SCHEMA : EMAIL_VERDICT_SCHEMA, schemaName: hn ? 'hn_verdict' : 'email_verdict', effort: 'low' });
  result.usd += translationCostUsd(llm.model, usage.inputTokens, usage.outputTokens);
  const verdict = parseVerdict(value, stats.counts.read === 0, hn);
  if (!verdict) throw new AppError('llm', '大模型没有写出可用的总体结论', '再点一次"生成总体结论"；分数已经存好，不用重评');
  const at = ctx.now();
  await stores.emailVerdicts.update(ctx.kv, ctx.locker, (v) => keepLatest({ ...v, [verdictKey(rows)]: { ...verdict, at, model: llm.model } }, EMAIL.maxVerdicts));
  result.verdict = 'written';
}

/**
 * 评估一批文章。分批发送，每批的结果立刻存下：中途失败时已经评好的不丢，再点一次只评剩下的。
 * 全部评完后写这封邮件（这一页列表）的总体结论（覆盖里面所有评过的文章，包括之前评过的）；结论没写成不影响分数，原因放在 verdictError。
 */
export async function scoreArticles(ctx: AppContext, articles: readonly EmailArticle[], opts: EmailScoreOptions = {}): Promise<EmailScoreResult> {
  return ctx.locker.withLock('run:email', async () => {
    assertEnabled(await stores.settings.read(ctx.kv));
    const source = opts.source ?? 'mail';
    const existing = await stores.emailScores.read(ctx.kv);
    const todo = opts.force ? [...articles] : articles.filter((a) => !existing[a.id]);
    const result: EmailScoreResult = { asked: todo.length, scored: 0, missing: 0, cached: articles.length - todo.length, usd: 0, estimatedPrice: false, model: '', verdict: 'skipped' };
    if (!todo.length) return result;
    const llm = await getLlm(ctx, 'emailScore');
    result.model = llm.model;
    result.estimatedPrice = !llmPrice(llm.model).known;
    for (let i = 0; i < todo.length; i += EMAIL.batchSize) {
      const batch = todo.slice(i, i + EMAIL.batchSize);
      const { system, user, refs } = (source === 'hn' ? buildHnScorePrompt : buildEmailScorePrompt)(batch);
      const { value, usage } = await llm.generateJsonWithUsage({ system, user, schema: EMAIL_SCORE_SCHEMA, schemaName: source === 'hn' ? 'hn_scores' : 'email_scores', effort: 'low' });
      const got = parseScores(value, refs);
      const at = ctx.now();
      await stores.emailScores.update(ctx.kv, ctx.locker, (s) => {
        const next = { ...s };
        for (const [id, r] of got) next[id] = { ...r, at, model: llm.model };
        return keepLatest(next, EMAIL.maxScores);
      });
      await completeSavedArticles(ctx);
      result.scored += got.size;
      result.missing += batch.length - got.size;
      result.usd += translationCostUsd(llm.model, usage.inputTokens, usage.outputTokens);
      opts.onProgress?.(Math.min(i + batch.length, todo.length), todo.length);
    }
    if (result.scored + result.cached > 0) {
      try {
        await writeVerdict(ctx, articles, result, source);
      } catch (e) {
        result.verdict = 'failed';
        result.verdictError = e;
      }
    }
    return result;
  });
}

/** 只写总体结论，不动分数：这封邮件都评过了、还没有结论时用（比如文章是之前评的），比重新评估便宜得多 */
export async function concludeArticles(ctx: AppContext, articles: readonly EmailArticle[], source: ArticleSource = 'mail'): Promise<EmailScoreResult> {
  return ctx.locker.withLock('run:email', async () => {
    assertEnabled(await stores.settings.read(ctx.kv));
    const scores = await stores.emailScores.read(ctx.kv);
    const cached = articles.filter((a) => scores[a.id]).length;
    if (!cached) throw new AppError('input', `${source === 'hn' ? '这一页' : '这封邮件'}还没有评过分`, '先点"评估"');
    const llm = await getLlm(ctx, 'emailVerdict');
    const result: EmailScoreResult = { asked: 0, scored: 0, missing: 0, cached, usd: 0, estimatedPrice: !llmPrice(llm.model).known, model: llm.model, verdict: 'skipped' };
    await writeVerdict(ctx, articles, result, source);
    return result;
  });
}

/** 先收藏、后来才翻译或评估的：把译名、分数补进收藏（只补缺的）。没有可补的就不写，免得白白惊动跨浏览器同步 */
export async function completeSavedArticles(ctx: AppContext): Promise<void> {
  await ctx.locker.withLock(stores.emailSaved.key, async () => {
    const state = await stores.emailSaved.read(ctx.kv);
    const next = completeSaved(state, await stores.articleTitles.read(ctx.kv), await stores.emailScores.read(ctx.kv));
    if (next !== state) await stores.emailSaved.write(ctx.kv, next);
  });
}

/** 执行一条收藏操作；不成功时返回人话原因 */
export async function applyEmail(ctx: AppContext, op: EmailOp): Promise<string | undefined> {
  let error: string | undefined;
  await stores.emailSaved.update(ctx.kv, ctx.locker, (state) => {
    const r = applyEmailOp(state, op, ctx.now());
    error = r.error;
    return r.state;
  });
  return error;
}
