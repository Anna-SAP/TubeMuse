// 英文视频学习包（2026-12-31 新增，用户要求，见 DECISIONS §164）：只在你点「生成学习包」时运行（要花钱），在侧边栏里直接调你配置的大模型。
//
// 两步：
// 1. 通读分章（studyOutline，一个视频一次）：整条字幕按行编号交给大模型，拿回主旨、观点、说话人、章节；
// 2. 双语与词汇（studyChunk）：按章切成约 400 词一段，几段同时做；英文逐词对回字幕（core/study.ts），对不上的不用。
// 每做完一步就存本机。取消、断网、预算不够、某一段没做成，做好的都在；再点「接着生成」只补没做的，不重复花钱。

import { LLM_TASKS, STUDY } from '../config/defaults';
import { llmCostUsd, llmPrice } from '../core/spend';
import { STUDY_CHUNK_SCHEMA, STUDY_OUTLINE_SCHEMA, buildStudyChunkPrompt, buildStudyOutlinePrompt } from '../core/prompts';
import {
  blockStarts,
  chapterTarget,
  finishedPack,
  isPunctuated,
  looksEnglish,
  packTerms,
  parseChunk,
  parseOutline,
  planChunks,
  studyProgress,
  studyTokens,
  termId,
  vocabTarget,
  wordsOf,
  wordsText,
  type StudyDone,
  type StudyEntry,
  type StudyPack,
  type StudySource,
} from '../core/study';
import { langMatchKey, type CcCue } from '../core/multi-captions';
import { clip } from '../core/text';
import type { AppContext } from './context';
import { AppError, toAppError } from './errors';
import { getLlm, taskModel, type TaskLlm, type TaskRequest } from './llm-factory';
import { stores, studyPackStore, subtitleTrackStore, type Settings } from './repo';
import { doneEntry, studyRun } from './study-sync';

/** 生成要用的材料：视频信息和英文字幕 */
export interface StudyMaterial {
  title: string;
  channel: string;
  durationSec: number;
  source: Omit<StudySource, 'words'>;
  cues: readonly CcCue[];
}

export interface StudyRunOptions {
  signal: AbortSignal;
  /** 重新生成：不接着上次的，从头来 */
  force?: boolean;
  /** 进行到哪了（写进界面）；每存一次也会叫一次 */
  onStep?: (s: StudyStep) => void;
}

export interface StudyStep {
  /** captions 取字幕；outline 通读分章；chunks 逐段做；wait 服务方限流，在等 */
  at: 'captions' | 'outline' | 'chunks' | 'wait';
  /** 正在做哪几段 */
  running: number[];
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const t = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** 大约花多少。words 不知道时（还没取字幕）按时长估；给了学习包就只算还没做的 */
export function estimateStudy(settings: Settings, src: { durationSec: number } | StudyPack): { usd: number; model: string; estimatedPrice: boolean; calls: number } {
  const pack = 'chunks' in src ? src : undefined;
  const words = pack?.source.words ?? Math.max(300, (src.durationSec / 60) * STUDY.wordsPerMin);
  const todo = pack?.outline ? pack.chunks.filter((c) => c.state !== 'ok') : undefined;
  const t = studyTokens(words, todo && { words: todo.reduce((n, c) => n + c.words, 0), chunks: todo.length, outline: false });
  const [a, b] = [taskModel(settings, 'studyOutline').model, taskModel(settings, 'studyChunk').model];
  return {
    usd: llmCostUsd(a, t.outline.input, t.outline.output) + llmCostUsd(b, t.chunks.input, t.chunks.output),
    model: a === b ? a : `${a} + ${b}`,
    estimatedPrice: !llmPrice(a).known || !llmPrice(b).known,
    calls: t.n,
  };
}

/** 本机「自动字幕」转写过的英文（语音识别，DECISIONS §26）；没有、或原声不是英文时 undefined */
export async function localTranscript(ctx: AppContext, videoId: string, durationSec: number): Promise<Pick<StudyMaterial, 'source' | 'cues'> | undefined> {
  const track = await subtitleTrackStore(videoId).read(ctx.kv);
  const cues = (track?.cues ?? []).filter((c) => c.text.trim() && (!c.lang || langMatchKey(c.lang) === 'en')).sort((a, b) => a.start - b.start);
  if (!cues.length || cues.length * 2 < track!.cues.length) return undefined;
  let covered = 0;
  let upTo = 0;
  for (const c of cues) {
    covered += Math.max(0, c.end - Math.max(c.start, upTo));
    upTo = Math.max(upTo, c.end);
  }
  // 句子之间的停顿也算转写到了：隔得不远的并在一起
  let gaps = 0;
  for (let i = 1; i < cues.length; i++) {
    const gap = cues[i]!.start - cues[i - 1]!.end;
    if (gap > 0 && gap <= 15) gaps += gap;
  }
  const coverage = durationSec > 0 ? Math.min(1, (covered + gaps) / durationSec) : 1;
  return { source: { kind: 'local', label: track!.asrModel, upTo, coverage }, cues: cues.map(({ start, end, text }) => ({ start, end, text })) };
}

async function save(ctx: AppContext, pack: StudyPack): Promise<void> {
  pack.updatedAt = ctx.now();
  await studyPackStore(pack.videoId).write(ctx.kv, pack);
}

/**
 * 记进目录。done：刚做完的一份是哪一版，同步照它传（DECISIONS §165）。
 * 做完的、没做完的各留 maxKept 个：超过时删掉最早生成的、最久没动的
 */
async function remember(ctx: AppContext, videoId: string, done?: StudyDone): Promise<void> {
  const drop: string[] = [];
  await stores.studyIndex.update(ctx.kv, ctx.locker, (m) => {
    // 生成到一半换了 Google 账号、清空了数据：目录里已经没有它了。内容留在本机，但不算现在这个账号的
    if (done && !m[videoId]) return m;
    const { gone: _gone, ...old } = m[videoId] ?? { at: 0 };
    const next = { ...m, [videoId]: { ...old, at: ctx.now(), ...(done ? { ...done, here: done.rev } : {}) } };
    const over = (finished: boolean, time: (e: StudyEntry) => number) =>
      Object.entries(next)
        .filter(([id, e]) => id !== videoId && !!e.rev === finished)
        .sort(([, x], [, y]) => time(y) - time(x))
        .slice(STUDY.maxKept - (!!next[videoId]!.rev === finished ? 1 : 0))
        .map(([id]) => id);
    drop.push(...over(true, (e) => e.createdAt ?? 0), ...over(false, (e) => e.at));
    return Object.fromEntries(Object.entries(next).filter(([id]) => !drop.includes(id)));
  });
  for (const id of drop) await ctx.kv.remove(studyPackStore(id).key);
}

function newPack(ctx: AppContext, videoId: string, m: StudyMaterial, llm: TaskLlm): StudyPack {
  const src = wordsOf(m.cues);
  if (src.length < STUDY.minWords) throw new AppError('input', `英文字幕里只有 ${src.length} 个词，做不成学习包`, '换一个有人说话的英文视频');
  if (src.length > STUDY.maxWords) throw new AppError('input', `这个视频太长了（约 ${src.length.toLocaleString('en-US')} 个词），第一版最多做 ${STUDY.maxWords.toLocaleString('en-US')} 个词`, '换一个短一些的视频');
  if (!looksEnglish(src)) throw new AppError('input', '这条字幕的内容不像英文，没有发给大模型，也没有花钱', '学习包只支持原声是英文的视频');
  const now = ctx.now();
  return {
    v: 1,
    videoId,
    title: clip(m.title, STUDY.limits.title),
    channel: clip(m.channel, STUDY.limits.name),
    durationSec: m.durationSec || (m.cues[m.cues.length - 1]?.end ?? 0),
    source: { ...m.source, words: src.length },
    punctuated: isPunctuated(src),
    createdAt: now,
    updatedAt: now,
    provider: llm.provider,
    model: llm.model,
    usd: 0,
    calls: 0,
    chunks: [],
    src,
  };
}

/** 调一次大模型，把花的钱记在包上（结果不能用、但已经计费的也记） */
async function spend(pack: StudyPack, llm: TaskLlm, req: TaskRequest): Promise<unknown> {
  const pay = (u?: { inputTokens: number; outputTokens: number }) => {
    pack.calls++;
    if (!llmPrice(llm.model).known) pack.estimatedPrice = true;
    if (u) pack.usd = round6(pack.usd + llmCostUsd(llm.model, u.inputTokens, u.outputTokens));
  };
  try {
    const { value, usage } = await llm.generateJsonWithUsage(req);
    pay(usage);
    return value;
  } catch (e) {
    if (e instanceof AppError && e.billing) pay(e.billing.state === 'billed' ? e.billing.usage : undefined);
    throw e;
  }
}

async function outline(pack: StudyPack, llm: TaskLlm): Promise<void> {
  const words = pack.src!;
  const starts = blockStarts(words);
  const { system, user } = buildStudyOutlinePrompt({
    title: pack.title,
    channel: pack.channel,
    minutes: pack.durationSec / 60,
    chapters: chapterTarget(pack.durationSec),
    lines: starts.map((from, i) => wordsText(words.slice(from, starts[i + 1]))),
  });
  const value = await spend(pack, llm, { system, user, schema: STUDY_OUTLINE_SCHEMA, schemaName: 'study_outline', effort: 'low', timeoutMs: STUDY.outlineTimeoutMs });
  const got = parseOutline(value, { title: pack.title, channel: pack.channel, words, starts, durationSec: pack.durationSec });
  if (!got) throw new AppError('llm', '大模型没有给出能用的分章结果', `再点一次；反复这样时，在设置页把"${LLM_TASKS.studyOutline.label}"换成主模型`);
  const { chapterBlocks, ...o } = got;
  pack.outline = o;
  const end = o.chapters[o.chapters.length - 1]!.end;
  pack.chunks = planChunks(words.length, starts, chapterBlocks, vocabTarget(pack.durationSec, words.length)).map((c) => ({
    ...c,
    t: words[c.from]!.t,
    end: words[c.to]?.t ?? end,
    words: c.to - c.from,
    state: 'todo' as const,
  }));
}

async function chunk(pack: StudyPack, i: number, llm: TaskLlm): Promise<void> {
  const c = pack.chunks[i]!;
  const words = pack.src!;
  const o = pack.outline!;
  const have = packTerms(pack).map((t) => t.term);
  const { system, user } = buildStudyChunkPrompt({
    title: pack.title,
    channel: pack.channel,
    gist: o.gist,
    chapter: o.chapters[c.ch]!,
    speakers: o.speakers,
    before: wordsText(words.slice(Math.max(0, c.from - STUDY.contextWords), c.from)),
    after: wordsText(words.slice(c.to, c.to + STUDY.contextWords)),
    text: wordsText(words.slice(c.from, c.to)),
    // 多要一个备用：对不回字幕的、和别的段重了的会被去掉
    terms: c.quota ? c.quota + 1 : 0,
    have,
  });
  const value = await spend(pack, llm, { system, user, schema: STUDY_CHUNK_SCHEMA, schemaName: 'study_chunk', effort: 'low', timeoutMs: STUDY.chunkTimeoutMs });
  const got = parseChunk(value, words.slice(c.from, c.to), c.end, { punctuated: pack.punctuated, speakers: o.speakers.length, quota: c.quota, have: new Set(packTerms(pack).map((t) => termId(t.term))) });
  if (!got) throw new AppError('llm', '大模型交回的英文和字幕对不上，没有采用');
  Object.assign(c, { state: 'ok', sents: got.sents, terms: got.terms });
  delete c.error;
}

/** 接着往下也不会成的错误：停下，说明原因 */
const FATAL = new Set(['llm_key', 'llm_quota', 'llm_budget', 'llm_rate', 'input', 'internal']);

/**
 * 生成（或接着生成）这个视频的学习包。没有上次的、或者 force 时才调 material() 去取字幕；做完的直接返回，不调大模型。
 * 正常返回的包可能没做完（你取消了、有段没做成）；整个停下的原因（没填 Key、预算不够、连不上…）抛出来，做好的已经存了。
 */
export async function runStudy(ctx: AppContext, videoId: string, material: () => Promise<StudyMaterial>, opts: StudyRunOptions): Promise<StudyPack> {
  const store = studyPackStore(videoId);
  const before = (await store.read(ctx.kv))?.createdAt;
  return ctx.locker.withLock(studyRun(videoId), async () => {
    const { signal } = opts;
    const step = (at: StudyStep['at'], running: number[] = []) => opts.onStep?.({ at, running });
    let old = await store.read(ctx.kv);
    // 排队等的时候，另一个窗口已经重新生成过了：接着那一份，不再重来一遍
    const fresh = opts.force && old?.createdAt === before;
    let pack = old && !fresh ? old : undefined;
    if (pack && studyProgress(pack).phase === 'done') return pack;
    if (pack && !pack.src?.length) pack = undefined;
    const [planLlm, chunkLlm] = [await getLlm(ctx, 'studyOutline'), await getLlm(ctx, 'studyChunk')];
    if (!pack) {
      step('captions');
      const m = await material();
      if (signal.aborted) throw new AppError('input', '已取消，没有调用大模型，没有花钱');
      pack = newPack(ctx, videoId, m, chunkLlm);
      // 预算连通读这一次都不够：旧的那份原样留着
      await planLlm.assertAffordable(pack.src!.reduce((n, w) => n + w.w.length + 1, 4_000));
      // 重新生成：留着上一份，新的做完才丢掉。有做完的就留做完的；没有就留做成过几段的
      old = await store.read(ctx.kv);
      const { prev, ...last } = old ?? {};
      const keep = finishedPack(old) ?? (old && studyProgress(old).ok ? (last as StudyPack) : prev);
      if (keep) pack.prev = keep;
      await save(ctx, pack);
    }
    await remember(ctx, videoId);
    const p = pack;
    if (!p.outline) {
      step('outline');
      try {
        await outline(p, planLlm);
      } finally {
        await save(ctx, p);
      }
    }
    for (const c of p.chunks) if (c.state === 'failed') [c.state, c.error] = ['todo', undefined];
    const queue = p.chunks.flatMap((c, i) => (c.state === 'todo' ? [i] : []));
    const running = new Set<number>();
    let strikes = 0;
    let fatal: AppError | undefined;
    let pausedUntil = 0;
    let waits = 0;
    // 存储一次只写一份：几段差不多同时做完时排队写
    let saving: Promise<void> = Promise.resolve();
    const persist = () => (saving = saving.then(() => save(ctx, p)));
    const worker = async (): Promise<void> => {
      while (!signal.aborted && !fatal) {
        if (pausedUntil > ctx.now()) {
          step('wait', [...running]);
          await sleep(Math.max(0, pausedUntil - ctx.now()), signal);
          continue;
        }
        const i = queue.shift();
        if (i === undefined) return;
        running.add(i);
        step('chunks', [...running]);
        try {
          await chunk(p, i, chunkLlm);
          strikes = 0;
          waits = 0;
        } catch (e) {
          const err = toAppError(e);
          if (err.kind === 'llm_budget' && running.size > 1) {
            // 别的段还占着预扣：这一段放回去，等它们结算了再做（少几段同时做）
            queue.unshift(i);
            running.delete(i);
            return;
          }
          const paused = pausedUntil > ctx.now();
          if (err.kind === 'llm_rate' && (paused || waits < STUDY.rateWaits)) {
            // 几段一起被限流只算等一次
            queue.unshift(i);
            if (!paused) waits++;
            pausedUntil = ctx.now() + Math.min(STUDY.rateWaitMaxMs, Math.max(1_000, err.retryAfterMs ?? 15_000));
          } else if (FATAL.has(err.kind)) fatal ??= err;
          else {
            Object.assign(p.chunks[i]!, { state: 'failed', error: err.message });
            if (++strikes >= STUDY.maxStrikes) fatal ??= new AppError(err.kind, `连着 ${strikes} 段没做成，先停下了：${err.message}`, err.hint ?? '做好的都留着，过一会儿再点"接着生成"');
          }
        }
        running.delete(i);
        await persist();
        step('chunks', [...running]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(STUDY.concurrency, queue.length) }, worker));
    if (studyProgress(p).phase === 'done') {
      delete p.src;
      delete p.prev;
    }
    await persist();
    if (studyProgress(p).phase === 'done') await remember(ctx, videoId, await doneEntry(p));
    if (fatal) throw fatal;
    return p;
  });
}

/** 重新生成没做完：换回留着的上一份 */
export async function restoreStudy(ctx: AppContext, videoId: string): Promise<void> {
  await ctx.locker.withLock(studyRun(videoId), async () => {
    const p = await studyPackStore(videoId).read(ctx.kv);
    if (p?.prev) await studyPackStore(videoId).write(ctx.kv, p.prev);
  });
}

export async function deleteStudy(ctx: AppContext, videoId: string): Promise<void> {
  await ctx.locker.withLock(studyRun(videoId), async () => {
    await ctx.kv.remove(studyPackStore(videoId).key);
    await stores.studyIndex.update(ctx.kv, ctx.locker, ({ [videoId]: _gone, ...rest }) => rest);
  });
}
