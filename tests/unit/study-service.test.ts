// 英文视频学习包（DECISIONS §164）的生成：没点之前不花钱、分段存、取消和失败不丢已完成的、续跑不重复调用、重新生成留着上一份、
// 预算不够和限流时怎么停。全部用假的 fetch，不发真实网络请求。
import { describe, expect, it } from 'vitest';
import { STUDY } from '../../src/config/defaults';
import { ENDPOINTS } from '../../src/config/endpoints';
import { packTerms, studyProgress } from '../../src/core/study';
import type { AppContext } from '../../src/services/context';
import { mergeSettings, stores, studyPackStore, subtitleTrackStore } from '../../src/services/repo';
import { memoryKV, memoryLocker } from '../../src/services/storage';
import { packRev } from '../../src/services/study-sync';
import { deleteStudy, estimateStudy, localTranscript, restoreStudy, runStudy, type StudyMaterial, type StudyStep } from '../../src/services/study-service';
import { fakeSecret } from './fake-secrets';

const VID = 'H43e72-2aAs';
const KEY = fakeSecret('sk-ant-', 'test-key-for-study-tests');
/** 约 2000 词：句子各不相同，没有标点（像自动字幕） */
const LINES = Array.from({ length: 200 }, (_, i) => `so i think the number ${i} thing is that people really want it`);
const MATERIAL: StudyMaterial = {
  title: 'A talk about things',
  channel: 'The Economist',
  durationSec: 900,
  source: { kind: 'auto', label: 'English (auto-generated)' },
  cues: LINES.map((text, i) => ({ start: i * 4.5, end: i * 4.5 + 4.4, text })),
};

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });
const answer = (value: unknown) => json({ id: 'm', type: 'message', role: 'assistant', model: 'm', content: [{ type: 'text', text: JSON.stringify(value) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1000 } });

const OUTLINE = {
  gist: '讲了很多事。',
  points: [{ claim: '人们想要', support: '反复说', line: 2 }],
  speakers: [],
  chapters: [1, 20, 40].map((line, i) => ({ line, titleEn: `Part ${i + 1}`, titleZh: `第 ${i + 1} 部分`, gist: '主旨', askEn: 'What did they say?', askZh: '他们说了什么？' })),
};
/** 按提示词里"这一段"的字幕断句、译文、给两个词 */
function chunkAnswer(user: string) {
  const text = /这一段：\n([\s\S]*?)\n\n下文/.exec(user)![1]!;
  const sents = text.split(/(?= so i think)/).map((s) => s.trim());
  const n = /number (\d+)/.exec(text)![1]!;
  return { sentences: sents.map((en) => ({ en: `${en[0]!.toUpperCase()}${en.slice(1)}.`, zh: '我觉得大家真的想要它。', sp: '' })), terms: [{ term: `number ${n}`, said: `number ${n}`, s: 1, ipa: 'x', pos: 'phr.', level: 'B2', zh: '第几个' }] };
}

interface Call {
  kind: 'outline' | 'chunk';
  user: string;
  auth: string | null;
}
function setup(opts: { reply?: (c: Call, n: number) => Response | Promise<Response | undefined> | undefined; budget?: number; key?: string } = {}) {
  const calls: Call[] = [];
  let inflight = 0;
  let peak = 0;
  const http = (async (input: RequestInfo | URL, init?: RequestInit) => {
    expect(String(input).startsWith(ENDPOINTS.anthropic)).toBe(true);
    const body = JSON.parse(String(init!.body)) as { system: string; messages: { content: string }[] };
    const call: Call = { kind: body.system.includes('通读') ? 'outline' : 'chunk', user: body.messages[0]!.content, auth: new Headers(init!.headers).get('x-api-key') };
    const n = calls.push(call);
    peak = Math.max(peak, ++inflight);
    await new Promise((r) => setTimeout(r, 2));
    inflight--;
    return (await opts.reply?.(call, n)) ?? answer(call.kind === 'outline' ? OUTLINE : chunkAnswer(call.user));
  }) as typeof fetch;
  const kv = memoryKV();
  let clock = Date.parse('2026-12-31T00:00:00Z');
  const ctx = { kv, locker: memoryLocker(), http, now: () => (clock += 1), auth: {}, endpoints: ENDPOINTS, timeZone: 'Asia/Shanghai' } as unknown as AppContext;
  let fetched = 0;
  const material = async () => (fetched++, MATERIAL);
  const ready = (async () => {
    await stores.secrets.write(kv, { anthropicApiKey: opts.key ?? KEY });
    const s = mergeSettings(undefined);
    await stores.settings.write(kv, { ...s, llm: { ...s.llm, dailyBudgetUsd: opts.budget ?? 5 } });
  })();
  const abort = new AbortController();
  const run = async (o: { force?: boolean; onStep?: (s: StudyStep) => void; signal?: AbortSignal } = {}) => (await ready, runStudy(ctx, VID, material, { signal: abort.signal, ...o }));
  const pack = () => studyPackStore(VID).read(kv);
  return { ctx, kv, calls, run, pack, abort, fetched: () => fetched, peak: () => peak, skip: (ms: number) => (clock += ms) };
}
const english = (p: NonNullable<Awaited<ReturnType<ReturnType<typeof setup>['pack']>>>) => p.chunks.flatMap((c) => (c.sents ?? []).map((s) => s.en.toLowerCase().replace(/\./g, ''))).join(' ');

describe('生成学习包', () => {
  it('从头做完：原话一个词不少，花费记账，做完的不再带字幕原词；再打开不调大模型', async () => {
    const t = setup();
    const steps: string[] = [];
    const p = await t.run({ onStep: (s) => steps.push(s.at) });
    expect(studyProgress(p).phase).toBe('done');
    expect(english(p)).toBe(LINES.join(' '));
    expect(p.chunks.every((c) => c.sents!.every((s) => s.zh))).toBe(true);
    expect(steps.slice(0, 2)).toEqual(['captions', 'outline']);
    expect(t.calls[0]!.kind).toBe('outline');
    expect(t.calls.length).toBe(p.chunks.length + 1);
    expect(t.peak()).toBe(STUDY.concurrency);
    expect(p).not.toHaveProperty('src');
    // 省钱模型：每百万输入 $0.1、输出 $0.5
    expect(p.usd).toBeCloseTo(t.calls.length * 0.0006, 6);
    const ledger = await stores.llmLedger.read(t.kv);
    expect(Object.values(ledger.days)[0]!.spentUsd).toBeCloseTo(p.usd, 6);
    // 目录里记下做完的是哪一版：跨浏览器同步照它传（DECISIONS §165）
    const rev = await packRev((await t.pack())!);
    expect((await stores.studyIndex.read(t.kv))[VID]).toMatchObject({ rev, here: rev, title: p.title, createdAt: p.createdAt, terms: packTerms(p).length });
    const before = t.calls.length;
    expect(await t.run()).toEqual(p);
    expect(t.calls.length).toBe(before);
    expect(t.fetched()).toBe(1);
  });

  it('发出去的只有标题、频道、字幕和提示；不含视频链接、ID', async () => {
    const t = setup();
    await t.run();
    for (const c of t.calls) expect(c.user).not.toMatch(/youtube|H43e72/i);
  });

  it('每做完一段就存一次：做到一半时已经能看', async () => {
    const seen: number[] = [];
    const t = setup({ reply: async (c) => (c.kind === 'chunk' && seen.push((await t.pack())!.chunks.filter((x) => x.state === 'ok').length), undefined) });
    await t.run();
    expect(seen[0]).toBe(0);
    expect(Math.max(...seen)).toBeGreaterThan(0);
  });

  it('取消：不再发新的；在途的收下。接着生成只补没做的，不再取字幕、不再分章', async () => {
    const t = setup({ reply: (_c, n) => void (n === 3 && t.abort.abort()) });
    const p = await t.run();
    const done = studyProgress(p);
    expect(done.phase).toBe('partial');
    expect(done.ok).toBeGreaterThan(0);
    expect(t.calls.length).toBe(1 + done.ok);
    const first = t.calls.length;
    const q = await t.run({ signal: new AbortController().signal });
    expect(studyProgress(q).phase).toBe('done');
    expect(t.calls.slice(first).every((c) => c.kind === 'chunk')).toBe(true);
    expect(t.calls.length - first).toBe(done.total - done.ok);
    expect(t.fetched()).toBe(1);
    expect(english(q)).toBe(LINES.join(' '));
    expect(q.usd).toBeCloseTo(t.calls.length * 0.0006, 6);
  });

  it('一段没做成：别的照做，它标成失败；再点只补这一段', async () => {
    let bad = true;
    const t = setup({ reply: (c) => (bad && c.kind === 'chunk' && c.user.includes('number 0 ') && !c.user.includes('上文：so') ? answer({ sentences: [{ en: 'Totally different words here.', zh: '不对。', sp: '' }], terms: [] }) : undefined) });
    const p = await t.run();
    expect(studyProgress(p)).toMatchObject({ phase: 'partial', failed: 1, ok: p.chunks.length - 1 });
    expect(p.chunks[0]).toMatchObject({ state: 'failed', error: expect.stringContaining('对不上') });
    bad = false;
    const first = t.calls.length;
    const q = await t.run();
    expect(t.calls.length).toBe(first + 1);
    expect(studyProgress(q).phase).toBe('done');
    expect(q.chunks[0]).not.toHaveProperty('error');
  });

  it('连着失败：停下，不再往下花钱', async () => {
    const t = setup({ reply: (c) => (c.kind === 'chunk' ? answer({ sentences: [], terms: [] }) : undefined) });
    await expect(t.run()).rejects.toMatchObject({ kind: 'llm', message: expect.stringContaining('先停下了') });
    expect(t.calls.length).toBeLessThanOrEqual(1 + STUDY.maxStrikes + STUDY.concurrency - 1);
    expect(studyProgress((await t.pack())!).phase).toBe('partial');
  });

  it('没填 Key：不取字幕、不存东西', async () => {
    const t = setup({ key: '' });
    await expect(t.run()).rejects.toMatchObject({ kind: 'llm_key' });
    expect([t.fetched(), t.calls.length, await t.pack()]).toEqual([0, 0, null]);
  });

  it('预算连通读都不够：一个请求都不发', async () => {
    const t = setup({ budget: 0.001 });
    await expect(t.run()).rejects.toMatchObject({ kind: 'llm_budget' });
    expect([t.calls.length, await t.pack()]).toEqual([0, null]);
  });

  it('预算只够同时做一段：一段一段做完，不因为别的段占着预扣就停', async () => {
    const t = setup({ budget: 0.011 });
    const p = await t.run();
    expect(studyProgress(p).phase).toBe('done');
    expect(t.peak()).toBeLessThan(STUDY.concurrency);
  });

  it('限流：等一会儿接着做；一直限流就停下，做好的留着', async () => {
    let limited = 0;
    const t = setup({ reply: (c, n) => (c.kind === 'chunk' && n > 4 && limited++ < 1 ? json({ error: { type: 'rate_limit_error', message: 'slow down' } }, 429, { 'retry-after': '60' }) : undefined) });
    const waits: string[] = [];
    const p = await t.run({ onStep: (s) => (waits.push(s.at), s.at === 'wait' && t.skip(70_000)) });
    expect(waits).toContain('wait');
    expect(studyProgress(p).phase).toBe('done');
  });

  it('不是英文：不发给大模型', async () => {
    const t = setup();
    const es: StudyMaterial = { ...MATERIAL, cues: Array.from({ length: 40 }, (_, i) => ({ start: i, end: i + 1, text: 'pero la verdad es que los niños no quieren comer' })) };
    await stores.secrets.write(t.kv, { anthropicApiKey: KEY });
    await expect(runStudy(t.ctx, VID, async () => es, { signal: new AbortController().signal })).rejects.toMatchObject({ kind: 'input', message: expect.stringContaining('不像英文') });
    expect(t.calls.length).toBe(0);
  });

  it('重新生成：上一份留到新的做完；没做完可以换回来', async () => {
    const t = setup({ reply: (_c, n) => void (n === firstCalls + 2 && stop.abort()) });
    let firstCalls = Infinity;
    const stop = new AbortController();
    const a = await t.run();
    firstCalls = t.calls.length;
    const b = await t.run({ force: true, signal: stop.signal });
    expect(studyProgress(b).phase).toBe('partial');
    expect(b.createdAt).toBeGreaterThan(a.createdAt);
    expect(b.prev?.createdAt).toBe(a.createdAt);
    // 没做完的不换版本：同步出去的还是上一份
    expect((await stores.studyIndex.read(t.kv))[VID]!.rev).toBe(await packRev(a));
    await restoreStudy(t.ctx, VID);
    expect(await t.pack()).toEqual(a);
    const c = await t.run({ force: true, signal: new AbortController().signal });
    expect(studyProgress(c).phase).toBe('done');
    expect(c).not.toHaveProperty('prev');
  });

  it('生成到一半换了 Google 账号（目录被收走）：做完的内容留在本机，不记成现在这个账号的', async () => {
    const t = setup({ reply: async (_c, n) => void (n === 3 && (await t.kv.remove('studyIndex'))) });
    expect(studyProgress(await t.run()).phase).toBe('done');
    expect(await stores.studyIndex.read(t.kv)).toEqual({});
  });

  it('两个窗口同时点：只做一份', async () => {
    const t = setup();
    const [a, b] = await Promise.all([t.run(), t.run()]);
    expect(a.createdAt).toBe(b.createdAt);
    expect(t.calls.filter((c) => c.kind === 'outline').length).toBe(1);
  });

  it('词汇跨段不重；总量不超过名额', async () => {
    const t = setup();
    const p = await t.run();
    const terms = packTerms(p);
    expect(new Set(terms.map((x) => x.term)).size).toBe(terms.length);
    expect(terms.length).toBeLessThanOrEqual(p.chunks.reduce((n, c) => n + c.quota, 0));
  });

  it('超过保留上限：删掉最久没动的；手动删除', async () => {
    const t = setup();
    await t.kv.set('studyIndex', Object.fromEntries(Array.from({ length: STUDY.maxKept }, (_, i) => [`old${i}`, i])));
    await t.kv.set('studyPack:old0', { v: 1 });
    await t.run();
    expect(await t.kv.get('studyPack:old0')).toBeUndefined();
    const index = await stores.studyIndex.read(t.kv);
    expect(Object.keys(index).length).toBe(STUDY.maxKept);
    await deleteStudy(t.ctx, VID);
    expect(await t.pack()).toBeNull();
    expect(await stores.studyIndex.read(t.kv)).not.toHaveProperty(VID);
  });
});

describe('预计花费', () => {
  it('按时长估；做到一半只算没做的', async () => {
    const s = mergeSettings(undefined);
    const e = estimateStudy(s, { durationSec: 2700 });
    expect(e.usd).toBeGreaterThan(0.01);
    expect(e.usd).toBeLessThan(0.07);
    expect(e.estimatedPrice).toBe(false);
    const t = setup({ reply: (_c, n) => void (n === 3 && t.abort.abort()) });
    const p = await t.run();
    expect(estimateStudy(s, p).usd).toBeLessThan(estimateStudy(s, { ...p, outline: undefined } as never).usd);
    expect(estimateStudy(s, p).calls).toBe(p.chunks.filter((c) => c.state !== 'ok').length);
  });
});

describe('本机转写', () => {
  const cue = (i: number, start: number, end: number, text: string, lang?: string) => ({ id: `c${i}`, start, end, text, createdAt: 1, ...(lang ? { lang } : {}) });
  it('英文的拿来用，说明盖住了多少', async () => {
    const t = setup();
    expect(await localTranscript(t.ctx, VID, 100)).toBeUndefined();
    await subtitleTrackStore(VID).write(t.kv, { videoId: VID, asrModel: 'asr-1', updatedAt: 1, cues: [cue(2, 12, 20, 'second line', 'en'), cue(1, 0, 10, 'first line', 'en-US'), cue(3, 20, 21, '你好', 'zh')] } as never);
    const got = (await localTranscript(t.ctx, VID, 100))!;
    expect(got.cues.map((c) => c.text)).toEqual(['first line', 'second line']);
    expect(got.source).toEqual({ kind: 'local', label: 'asr-1', upTo: 20, coverage: 0.2 });
  });
  it('大半不是英文：不用', async () => {
    const t = setup();
    await subtitleTrackStore(VID).write(t.kv, { videoId: VID, asrModel: 'asr-1', updatedAt: 1, cues: [cue(1, 0, 1, 'hi', 'en'), cue(2, 1, 2, '你好', 'zh'), cue(3, 2, 3, '再见', 'zh')] } as never);
    expect(await localTranscript(t.ctx, VID, 100)).toBeUndefined();
  });
});
