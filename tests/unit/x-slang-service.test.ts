// 疑似俚语的「解释」（DECISIONS §138）：点一次调一次解读用的大模型，发了什么、花费记在哪、不行时怎么说。大模型是假的，不联网。
import { describe, expect, it } from 'vitest';
import { LLM_TASKS } from '../../src/config/defaults';
import { ENDPOINTS } from '../../src/config/endpoints';
import type { AppContext } from '../../src/services/context';
import { mergeSettings, stores } from '../../src/services/repo';
import { memoryKV, memoryLocker } from '../../src/services/storage';
import { explainXSlang } from '../../src/services/x-slang-service';
import { fakeSecret } from './fake-secrets';
import { NOW } from './helpers';

const KEY = fakeSecret('sk-ant-', 'test-key-for-x-slang-tests');

async function makeCtx(opts: { answer?: unknown; key?: string; budget?: number; xContext?: object } = {}) {
  const bodies: Record<string, unknown>[] = [];
  const http = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
    return new Response(
      JSON.stringify({ id: 'msg', type: 'message', role: 'assistant', model: 'm', content: [{ type: 'text', text: JSON.stringify(opts.answer ?? { meaning: '夸它是神级作品', suggestion: '神作' }) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 800, output_tokens: 200 } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;
  const kv = memoryKV();
  const auth = { status: async () => 'connected' as const } as unknown as AppContext['auth'];
  const ctx: AppContext = { kv, locker: memoryLocker(), http, now: () => NOW, auth, endpoints: ENDPOINTS, timeZone: 'Asia/Shanghai' };
  if (opts.key !== '') await stores.secrets.write(kv, { anthropicApiKey: opts.key ?? KEY });
  const s = mergeSettings(undefined);
  await stores.settings.write(kv, { ...s, llm: { ...s.llm, provider: 'anthropic', dailyBudgetUsd: opts.budget ?? s.llm.dailyBudgetUsd }, xContext: { ...s.xContext, ...opts.xContext } });
  return { ctx, bodies };
}

const post = (text: string, handle = 'jbrukh') => ({ author: { name: 'Someone', handle }, text, truncated: false, media: true });
const INPUT = { kind: 'quote', post: post('Banger.'), quote: post('New trailer is out', 'MotionViz'), replyHandles: [], parentMissing: false, nextMissing: false, threadBefore: [post('Earlier one')], threadAfter: [post('Later one')] };
const ASK = { word: 'Banger', translation: '班格。', to: 'zh', input: INPUT };

describe('解释一个疑似俚语', () => {
  it('用解读那个模型，一次一个请求；意思和推荐译法交回，花费记在"X 帖子解读"里，不存本机', async () => {
    const { ctx, bodies } = await makeCtx();
    const r = await explainXSlang(ctx, ASK);
    expect(r).toMatchObject({ ok: true, meaning: '夸它是神级作品', suggestion: '神作', model: 'claude-opus-5-6', estimatedPrice: false });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ model: 'claude-opus-5-6', max_tokens: LLM_TASKS.xContext.maxOutputTokens, output_config: { effort: 'low' } });
    const sent = JSON.stringify(bodies[0]);
    for (const part of ['Banger', '班格。', 'New trailer is out', 'Earlier one', '简体中文']) expect(sent).toContain(part);
    for (const no of ['Later one', 'http', 'status/', KEY]) expect(sent).not.toContain(no);
    const day = Object.values((await stores.llmLedger.read(ctx.kv)).days)[0];
    expect(day?.byTask.xContext?.calls).toBe(1);
    expect(r.ok && r.usd).toBeCloseTo(day?.byTask.xContext?.usd ?? -1, 6);
    expect(JSON.stringify(await ctx.kv.getAll())).not.toMatch(/New trailer|神作/);
  });

  it('没填 Key、预算不够：一个请求都不发，照实说', async () => {
    const bare = await makeCtx({ key: '' });
    expect(await explainXSlang(bare.ctx, ASK)).toMatchObject({ ok: false, message: '还没有填写 Anthropic API Key', hint: expect.stringContaining('设置页') });
    const poor = await makeCtx({ budget: 0.01 });
    expect(await explainXSlang(poor.ctx, ASK)).toMatchObject({ ok: false, message: expect.stringContaining('预算不够') });
    expect(bare.bodies.length + poor.bodies.length).toBe(0);
  });

  it('设置里关着（这一项、悬停翻译、整个 X 解读）、词不在帖子里、没读到帖子：不发', async () => {
    for (const xContext of [{ slangHint: false }, { hoverTranslate: false }, { enabled: false }]) {
      const { ctx, bodies } = await makeCtx({ xContext });
      expect(await explainXSlang(ctx, ASK)).toMatchObject({ ok: false, message: expect.stringContaining('关掉') });
      expect(bodies).toHaveLength(0);
    }
    const { ctx, bodies } = await makeCtx();
    expect(await explainXSlang(ctx, { ...ASK, word: 'something else' })).toMatchObject({ ok: false });
    expect(await explainXSlang(ctx, { ...ASK, input: 'x' })).toMatchObject({ ok: false });
    expect(bodies).toHaveLength(0);
  });

  it('大模型没给出解释：不算数', async () => {
    const { ctx } = await makeCtx({ answer: { meaning: '', suggestion: '神作' } });
    expect(await explainXSlang(ctx, ASK)).toMatchObject({ ok: false, message: '大模型没有给出解释' });
  });
});
