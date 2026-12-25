// Firefox 没有本机翻译时，悬停翻译改用大模型（DECISIONS §142）：默认关、关着不发请求；发了什么、花费记在哪、术语和高亮、不堆积、不行时怎么说。
// 大模型是假的，不联网。
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, LLM_TASKS, X_TRANSLATE } from '../../src/config/defaults';
import { ENDPOINTS } from '../../src/config/endpoints';
import { effectiveTerms, emptyXGlossary, termFinder } from '../../src/core/x-glossary';
import { askLlm, readLlm, sanitizeXTranslateReply, xTranslateProblem, type XRun, type XTranslateReply } from '../../src/core/x-translate';
import type { AppContext } from '../../src/services/context';
import { listedTasks, llmBudgetOutlook } from '../../src/services/llm-factory';
import type { LocalTranslator } from '../../src/services/local-translator';
import { mergeSettings, stores } from '../../src/services/repo';
import { memoryKV, memoryLocker } from '../../src/services/storage';
import { translateXPost } from '../../src/services/x-translate-service';
import { fakeSecret } from './fake-secrets';
import { NOW } from './helpers';

const KEY = fakeSecret('sk-ant-', 'test-key-for-x-translate-tests');
const t = (text: string): XRun => ({ text, keep: false });
const k = (text: string): XRun => ({ text, keep: true });
const find = termFinder(effectiveTerms(emptyXGlossary(), 'zh'));

type Part = { id: string; from: string; text: string; keep?: string[]; terms?: { source: string; target: string }[] };
const partsOf = (body: Record<string, unknown>): Part[] => {
  const user = (body.messages as { content: string }[])[0]!.content;
  return (JSON.parse(user.slice(user.indexOf('\n') + 1)) as { parts: Part[] }).parts;
};

async function makeCtx(opts: { on?: boolean; key?: string; budget?: number; answer?: (parts: Part[]) => unknown; gate?: Promise<void>; status?: number; translator?: LocalTranslator } = {}) {
  const bodies: Record<string, unknown>[] = [];
  const http = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    bodies.push(body);
    await opts.gate;
    if (opts.status) return new Response(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: `bad ${KEY}` } }), { status: opts.status, headers: { 'content-type': 'application/json' } });
    const out = opts.answer ? opts.answer(partsOf(body)) : { parts: partsOf(body).map((p) => ({ id: p.id, text: `译：${p.text}` })) };
    return new Response(
      JSON.stringify({ id: 'msg', type: 'message', role: 'assistant', model: 'm', content: [{ type: 'text', text: JSON.stringify(out) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 800, output_tokens: 300 } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;
  const kv = memoryKV();
  const auth = { status: async () => 'connected' as const } as unknown as AppContext['auth'];
  const ctx: AppContext = { kv, locker: memoryLocker(), http, now: () => NOW, auth, endpoints: ENDPOINTS, timeZone: 'Asia/Shanghai', noLocalTranslator: true, ...(opts.translator ? { translator: opts.translator } : {}) };
  if (opts.key !== '') await stores.secrets.write(kv, { anthropicApiKey: opts.key ?? KEY });
  const s = mergeSettings(undefined);
  await stores.settings.write(kv, { ...s, llm: { ...s.llm, provider: 'anthropic', dailyBudgetUsd: opts.budget ?? s.llm.dailyBudgetUsd }, xContext: { ...s.xContext, translateLlm: opts.on ?? true } });
  return { ctx, bodies };
}

const POST = { role: 'post', source: 'en', runs: [k('@first'), t(' Models from '), k('@some_lab'), t(' get cheaper.\nAn LLM runs agents. '), k('#AI'), t(' '), k('example.com/x')] };
const QUOTE = { role: 'quote', source: 'ja', runs: [t('これは引用です。')] };
const ask = (...segments: object[]) => ({ segments, to: 'zh' });
const always = () => true;
const okParts = (r: XTranslateReply) => ('parts' in r ? r.parts : []).map((p) => (p.ok ? p : undefined));

describe('默认关：没打开时什么都不发', () => {
  it('默认关，旧设置也是关；没打开时一个请求都不发，照实说怎么打开', async () => {
    expect(DEFAULT_SETTINGS.xContext.translateLlm).toBe(false);
    expect(mergeSettings({ xContext: { enabled: true, hoverTranslate: true } }).xContext.translateLlm).toBe(false);
    const { ctx, bodies } = await makeCtx({ on: false });
    expect(await translateXPost(ctx, ask(POST, QUOTE), always)).toEqual({ parts: [{ ok: false, reason: 'llm_off' }, { ok: false, reason: 'llm_off' }] });
    expect(bodies).toHaveLength(0);
    const says = xTranslateProblem('llm_off', 'en', 'zh');
    for (const part of ['Firefox', '用大模型译', '你自己的 API Key', '什么都不发']) expect(says).toContain(part);
  });

  it('有本机翻译的浏览器永远在本机译，开关开着也不发', async () => {
    const translate = vi.fn(async () => '你好');
    const { ctx, bodies } = await makeCtx({ translator: { availability: async () => 'available', translate, prepare: async () => ({ ready: 0, failed: [] }) } });
    const r = await translateXPost(ctx, ask({ role: 'post', source: 'en', runs: [t('Hello')] }), always);
    expect(r).toEqual({ parts: [{ ok: true, text: '你好' }] });
    expect(bodies).toHaveLength(0);
    // 旧 Chrome（没有接口、也不是 Firefox）照旧说用不了
    const old = await makeCtx();
    delete old.ctx.noLocalTranslator;
    expect(await translateXPost(old.ctx, ask(POST), always)).toEqual({ parts: [{ ok: false, reason: 'no_api' }] });
    expect(old.bodies).toHaveLength(0);
  });

  it('花费估算里：没打开（和 Chrome 版）不列这一项，每日上限的提示不受影响', () => {
    expect(listedTasks(mergeSettings(undefined))).not.toContain('xTranslate');
    expect(listedTasks(mergeSettings({ xContext: { translateLlm: true } }))).not.toContain('xTranslate');
    expect(llmBudgetOutlook(mergeSettings({ xContext: { translateLlm: true } })).dailyTypicalUsd).toBe(llmBudgetOutlook(mergeSettings(undefined)).dailyTypicalUsd);
  });
});

describe('打开后：一条帖子一次请求', () => {
  it('正文和引用一起发，走省钱模型；花费按用量记在自己的名下，译文不存本机', async () => {
    const { ctx, bodies } = await makeCtx();
    const r = await translateXPost(ctx, ask(POST, QUOTE), always);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ model: 'claude-haiku-5-5', max_tokens: LLM_TASKS.xTranslate.maxOutputTokens, output_config: { effort: 'low' } });
    const [post, quote] = partsOf(bodies[0]!);
    expect(post).toEqual({ id: 'post', from: '英语', text: 'Models from @some_lab get cheaper.\nAn LLM runs agents.', keep: ['@some_lab'], terms: [{ source: 'LLM', target: '大语言模型' }, expect.objectContaining({ source: 'agent' })] });
    expect(quote).toEqual({ id: 'quote', from: '日语', text: 'これは引用です。' });
    // 开头、末尾本来就原样留着的不发出去，接回译文里
    for (const no of ['@first', '#AI', 'example.com', 'status/', KEY]) expect(JSON.stringify(bodies[0])).not.toContain(no);
    expect(String(bodies[0]!.system)).toContain('简体中文');
    expect(okParts(r).map((p) => p?.text)).toEqual(['@first 译：Models from @some_lab get cheaper.\nAn LLM runs agents. #AI example.com/x', '译：これは引用です。']);
    const day = Object.values((await stores.llmLedger.read(ctx.kv)).days)[0];
    expect(day?.byTask.xTranslate).toEqual({ calls: 1, usd: 0.00023 });
    expect('bill' in r && r.bill).toEqual({ model: 'claude-haiku-5-5', usd: 0.00023, estimatedPrice: false });
    expect(JSON.stringify(await ctx.kv.getAll())).not.toMatch(/some_lab|これは/);
  });

  it('术语用上了就标出位置、没用上就写明；俚语提醒照样有', async () => {
    const answer = () => ({ parts: [{ id: 'post', text: '那个大语言模型真是神作。' }] });
    const { ctx } = await makeCtx({ answer });
    const [p] = okParts(await translateXPost(ctx, ask({ role: 'post', source: 'en', runs: [t('That LLM is a banger, agents too.')] }), always));
    expect(p?.used).toEqual(['LLM']);
    expect(p?.missed).toEqual(['agent']);
    expect(p?.marks?.map(([a, b]) => p.text.slice(a, b))).toEqual(['大语言模型']);
    expect(p?.slang?.map((s) => s.word)).toEqual(['banger']);
  });

  it('没填 Key、预算不够：不发请求；Key 无效：说原因、不露 Key', async () => {
    const bare = await makeCtx({ key: '' });
    expect(await translateXPost(bare.ctx, ask(POST), always)).toMatchObject({ parts: [{ ok: false, reason: 'llm', why: expect.stringContaining('还没有填写 Anthropic API Key') }] });
    const poor = await makeCtx({ budget: 0.001 });
    expect(await translateXPost(poor.ctx, ask(POST), always)).toMatchObject({ parts: [{ ok: false, reason: 'llm', why: expect.stringContaining('预算不够') }] });
    expect(bare.bodies.length + poor.bodies.length).toBe(0);
    const bad = await makeCtx({ status: 401 });
    const r = await translateXPost(bad.ctx, ask(POST, QUOTE), always);
    expect(r).toMatchObject({ parts: [{ ok: false, reason: 'llm', why: expect.stringContaining('API Key 无效') }, { ok: false, reason: 'llm' }] });
    expect(JSON.stringify(r)).not.toContain(KEY);
    expect(xTranslateProblem('llm', 'en', 'zh', '预算不够')).toBe('大模型没译成：预算不够');
  });

  it('少答了一块：那一块算没译成，另一块照给', async () => {
    const { ctx } = await makeCtx({ answer: () => ({ parts: [{ id: 'quote', text: '这是引用。' }, { id: 'x', text: '多出来的' }] }) });
    expect(await translateXPost(ctx, ask(POST, QUOTE), always)).toMatchObject({ parts: [{ ok: false, reason: 'llm' }, { ok: true, text: '这是引用。' }] });
  });

  it('不堆积：一次只发一条，排队时又停到别处去的不发；已经发出去的译好照样交回', async () => {
    let open = (): void => undefined;
    const { ctx, bodies } = await makeCtx({ gate: new Promise<void>((r) => (open = r)) });
    let latest = 1;
    const one = (n: number) => translateXPost(ctx, ask({ role: 'post', source: 'en', runs: [t(`Post number ${n}`)] }), () => latest === n);
    const a = one(1);
    for (let i = 0; !bodies.length && i < 200; i++) await new Promise((r) => setTimeout(r, 5));
    expect(bodies).toHaveLength(1);
    latest = 2;
    const b = one(2);
    latest = 3;
    const c = one(3);
    await new Promise((r) => setTimeout(r, 20));
    expect(bodies).toHaveLength(1);
    open();
    expect(okParts(await a)[0]?.text).toBe('译：Post number 1');
    expect(await b).toEqual({ dropped: 'superseded' });
    expect(okParts(await c)[0]?.text).toBe('译：Post number 3');
    expect(bodies).toHaveLength(2);
  });
});

describe('核对大模型译回来的', () => {
  const runs = [t('Read '), k('@ab'), t(' and '), k('@a'), t(' on '), k('#RAG'), t(' now')];
  it('漏掉的 @、# 补在后面，一处不丢；长的不顶短的数', () => {
    const q = askLlm(runs, undefined);
    expect(q).toMatchObject({ head: '', text: 'Read @ab and @a on #RAG now', tail: '', keeps: ['@ab', '@a', '#RAG'] });
    expect(readLlm(q, '现在就去看 @ab 和 @a 讲的 #RAG')?.text).toBe('现在就去看 @ab 和 @a 讲的 #RAG');
    expect(readLlm(q, '现在就去看 @ab 讲的内容')?.text).toBe('现在就去看 @ab 讲的内容 @a #RAG');
  });

  it('底色的位置算上前面接回去的那一截，不落在 @、# 里；空的译文不算数', () => {
    const q = askLlm([k('@who'), t('\n\n\nAn LLM and '), k('#大语言模型'), t(' again')], find);
    const r = readLlm(q, '一个大语言模型和 #大语言模型 又来了');
    expect(r?.text).toBe('@who\n\n一个大语言模型和 #大语言模型 又来了');
    expect(r?.marks?.map(([a, b]) => [a, r.text.slice(a, b)])).toEqual([[8, '大语言模型']]);
    expect(readLlm(q, '  \n')).toBeUndefined();
    expect(readLlm(q, 'x'.repeat(X_TRANSLATE.maxLlmChars * 2))!.text.length).toBeLessThan(X_TRANSLATE.maxLlmChars + 50);
  });

  it('页面收到的回答：花费、原因只当数据，不像样的不要', () => {
    const good = { parts: [{ ok: true, text: '好' }], bill: { model: 'm', usd: 0.0002, estimatedPrice: false } };
    expect(sanitizeXTranslateReply(good, 1)).toEqual(good);
    for (const bill of [undefined, 'x', { model: 'm', usd: -1 }, { model: 1, usd: 1 }]) expect(sanitizeXTranslateReply({ ...good, bill }, 1)).toEqual({ parts: good.parts });
    expect(sanitizeXTranslateReply({ parts: [{ ok: false, reason: 'llm', why: 'y'.repeat(9999) }] }, 1)).toEqual({ parts: [{ ok: false, reason: 'llm', why: expect.stringMatching(/^y+/) }] });
  });
});
