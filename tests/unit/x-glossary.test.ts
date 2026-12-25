// 悬停翻译的术语表（DECISIONS §135）：找词、保护与还原、退回普通译文、你的改动和预置表怎么叠、导入导出、两台电脑之间的同步。全部用假的翻译接口，不联网。
import { describe, expect, it, vi } from 'vitest';
import { X_GLOSSARY } from '../../src/config/defaults';
import {
  buildGlossaryFile,
  checkTerm,
  checkTipTerm,
  effectiveTerms,
  emptyXGlossary,
  importGlossary,
  mergeGlossary,
  planSync,
  readSyncItems,
  removeTerm,
  restoreSeeds,
  sanitizeXGlossary,
  setTerm,
  termFinder,
  termKey,
  touchedSeeds,
  type XGlossaryState,
  type XTerm,
} from '../../src/core/x-glossary';
import { markedPieces, sanitizeXTranslateReply, translateBlock, xTermTexts, type XRun } from '../../src/core/x-translate';
import type { AppContext } from '../../src/services/context';
import { clearAll } from '../../src/services/data-service';
import { stores } from '../../src/services/repo';
import { memoryKV, memoryLocker, type SyncArea } from '../../src/services/storage';
import { addTermFromTip, syncGlossary, updateGlossary } from '../../src/services/x-glossary-service';
import { translateXPost } from '../../src/services/x-translate-service';

const own = (source: string, target: string): XTerm => ({ source, target, origin: 'own' });
const seeds = effectiveTerms(emptyXGlossary(), 'zh');
/** 命中了哪几段原文 */
const hits = (terms: readonly XTerm[], text: string): string[] => (termFinder(terms)?.(text) ?? []).map((m) => text.slice(m.from, m.to));
const add = (s: XGlossaryState, source: string, target: string, now: number, to = 'zh', was?: string): XGlossaryState => {
  const r = setTerm(s, { source, target, to, ...(was === undefined ? {} : { was }) }, now);
  if ('problem' in r) throw new Error(r.problem);
  return r.state;
};
const targetOf = (s: XGlossaryState, source: string, to = 'zh'): string | undefined => effectiveTerms(s, to).find((t) => termKey(t.source, to) === termKey(source, to))?.target;

describe('预置的种子表', () => {
  it('三十多条，没有重复，每一条自己都过得了校验', () => {
    expect(X_GLOSSARY.seeds.length).toBeGreaterThanOrEqual(30);
    expect(new Set(X_GLOSSARY.seeds.map((s) => termKey(s.source, 'zh'))).size).toBe(X_GLOSSARY.seeds.length);
    for (const s of X_GLOSSARY.seeds) expect(checkTerm(s.source, s.target), s.source).toEqual({ source: s.source, target: s.target });
    expect(Object.fromEntries(['LLM', 'RAG', 'Agent', 'prompt', 'fine-tuning', 'inference', 'token'].map((k) => [k, targetOf(emptyXGlossary(), k)]))).toEqual({
      LLM: '大语言模型', RAG: '检索增强生成', Agent: '智能体', prompt: '提示词', 'fine-tuning': '微调', inference: '推理', token: 'token',
    });
  });

  it('只在译成简体中文时用', () => {
    expect(effectiveTerms(emptyXGlossary(), 'ja')).toEqual([]);
    expect(effectiveTerms(emptyXGlossary(), 'zh-Hant')).toEqual([]);
  });
});

describe('在原文里找词', () => {
  it('不分大小写、整词；复数算，别的词里的一截不算', () => {
    const terms = [own('LLM', '大语言模型'), own('agent', '智能体'), own('policy', '策略'), own('hash', '哈希')];
    expect(hits(terms, 'llm, LLMs and LLM-based Agents. Policies hashes')).toEqual(['llm', 'LLMs', 'LLM', 'Agents', 'Policies', 'hashes']);
    expect(hits(terms, 'LLMOps reagent agentic agents_v2 xllm LLM2 policymaker rehash')).toEqual([]);
    expect(hits(terms, "An LLM's context")).toEqual(['LLM']);
  });

  it('连字符和空格当一回事；几个词叠在一起时长的优先', () => {
    expect(hits(seeds, 'Fine-tuning, fine tuning, finetuning, FINE‑TUNING')).toEqual(['Fine-tuning', 'fine tuning', 'finetuning', 'FINE‑TUNING']);
    expect(hits(seeds, 'prompt engineering for AI agents beats a prompt')).toEqual(['prompt engineering', 'AI agents', 'prompt']);
    expect(hits([own('re sign', 'x')], 'resign re-sign')).toEqual(['re-sign']);
  });

  it('日文、韩文里不留空格也认；片假名、韩文不从长词里截', () => {
    expect(hits([own('LLM', 'x')], 'LLMを使う。最新のLLMは LLM을')).toEqual(['LLM', 'LLM', 'LLM']);
    expect(hits([own('エージェント', '智能体')], 'エージェントを作る スーパーエージェント')).toEqual(['エージェント']);
    expect(hits([own('推論', '推理')], 'モデルの推論が速い')).toEqual(['推論']);
    expect(hits([own('모델', '模型')], '모델은 대모델')).toEqual(['모델']);
  });

  it('网址、文件名、用户名、话题里的一截不算；符号当字面', () => {
    expect(hits(seeds, 'see llms.txt www.agent.ai @agent #prompt $token agent@x.com')).toEqual([]);
    expect(hits([own('C++', 'C++'), own('a.b', 'x')], 'C++ aXb a.b')).toEqual(['C++', 'a.b']);
  });

  it('预置的 agent、prompt、inference、token：明显不是 AI 意思的不套；你自己加的一律套', () => {
    expect(hits(seeds, 'My real estate agent met two FBI agents and ICE agents')).toEqual([]);
    expect(hits(seeds, 'This will prompt a review. It prompts you. Thanks for the prompt reply')).toEqual([]);
    expect(hits(seeds, 'causal inference, by the same token')).toEqual([]);
    expect(hits(seeds, 'our coding agent, your prompt, faster inference, 1M tokens')).toEqual(['agent', 'prompt', 'inference', 'tokens']);
    const mine = effectiveTerms(add(emptyXGlossary(), 'agent', '代理', 1), 'zh');
    expect(hits(mine, 'two FBI agents')).toEqual(['agents']);
  });

  it('没有条目时没有找词器；四百条、四千字也很快', () => {
    expect(termFinder([])).toBeUndefined();
    const many = Array.from({ length: 400 }, (_, i) => own(`term ${i}x`, '词'));
    const at = performance.now();
    expect(hits(many, 'lorem ipsum term 399x '.repeat(200))).toHaveLength(200);
    expect(performance.now() - at).toBeLessThan(1500);
  });
});

describe('保护、还原、退回普通译文', () => {
  const t = (text: string): XRun => ({ text, keep: false });
  const k = (text: string): XRun => ({ text, keep: true });
  const find = termFinder(seeds);
  /** 假翻译：记下交来的每一句，按 answer 答 */
  const run = async (runs: XRun[], answer: (s: string) => string) => {
    const asked: string[] = [];
    const out = await translateBlock(runs, async (s) => (asked.push(s), answer(s)), { find });
    return { ...out, asked };
  };

  it('译法直接夹在原文里一起译，译文里还在就用；中文两边不留空格', async () => {
    const r = await run([t('LLMs are bad at math')], () => '大语言模型 不擅长数学');
    expect(r).toEqual({ text: '大语言模型不擅长数学', used: ['LLM'], marks: [[0, 5]], asked: ['大语言模型 are bad at math'] });
  });

  it('术语在句首句尾：引号、句号跟着一起译，不留英文标点', async () => {
    const r = await run([k('@bob'), t(' "LLM" beats agents. '), k('#AI')], (s) => (s === '"大语言模型" beats 智能体.' ? '“大语言模型”胜过智能体。' : '不对'));
    expect(r.text).toBe('@bob “大语言模型”胜过智能体。 #AI');
  });

  it('译法被改写了：换占位符再译一次，还原', async () => {
    const r = await run([t('The LLM reads the prompt')], (s) => (s.includes('ZQ') ? 'zq 1 会读取 ZQ2 。' : '大型语言模型读取提示'));
    expect(r.text).toBe('大语言模型会读取提示词。');
    expect(r.asked).toEqual(['The 大语言模型 reads the 提示词', 'The ZQ1 reads the ZQ2']);
    expect(r.missed).toBeUndefined();
  });

  it('保留英文的：帖子里怎么写就怎么留', async () => {
    const r = await run([t('It costs 5 Tokens today')], (s) => s.replace(/^It costs 5 (.+) today$/, (_, x: string) => `今天要 5 个 ${x === 'Tokens' ? '代币' : x}`));
    expect(r.text).toBe('今天要 5 个 Tokens');
    expect(r.used).toEqual(['token']);
  });

  it.each([
    ['丢了一个', '这个 ZQ1 会读取提示'],
    ['多出一个', 'ZQ1 ZQ2 ZQ2'],
    ['编号不对', 'ZQ1 读取 ZQ9'],
    ['只剩半截', 'ZQ1 读取 ZQ2 和 ZQ'],
    ['原样没译', 'The ZQ1 reads the ZQ2'],
  ])('占位符%s：退回普通译文，没有残骸，写明没换成', async (_, broken) => {
    const r = await run([t('The LLM quickly reads the prompt')], (s) => (s.includes('ZQ') ? broken.replace('The', 'The').replace('reads', 'quickly reads') : s.includes('大语言模型') ? '模型读取提示' : '法学硕士快速读取提示'));
    expect(r.text).toBe('法学硕士快速读取提示');
    expect(r.text).not.toMatch(/ZQ/i);
    expect(r).toMatchObject({ missed: ['LLM', 'prompt'] });
    expect(r.used).toBeUndefined();
  });

  it('带着术语译时出错：也退回普通译文', async () => {
    const r = await run([t('An LLM is here')], (s) => {
      if (s !== 'An LLM is here') throw new Error('boom');
      return '这里有一个法学硕士';
    });
    expect(r).toMatchObject({ text: '这里有一个法学硕士', missed: ['LLM'] });
  });

  it('链接、@、话题标签的保证不变：里面的词不碰；术语那一遍丢了它们就不用那一遍', async () => {
    const ok = await run([k('@agent'), t(' says '), k('#LLM'), t(' and LLM win '), k('https://x.ai/prompt')], (s) => (s === 'says #LLM and 大语言模型 win' ? '说 #LLM 和大语言模型赢了' : 'x'));
    expect(ok).toMatchObject({ text: '@agent 说 #LLM 和大语言模型赢了 https://x.ai/prompt', used: ['LLM'] });
    // 三遍都把标签译了：最后是原来的切开分段译，标签还在，也没有占位符
    const bad = await run([t('The '), k('#Open'), t(' LLM wins')], (s) => (s.includes('#') ? '开放大语言模型 ZQ1 赢了' : `[${s}]`));
    expect(bad.text).toBe('[The] #Open [LLM wins]');
    expect(bad.missed).toEqual(['LLM']);
  });

  it('一行一行各管各的；整行只有术语的不用译；没命中的行和原来一样', async () => {
    const r = await run([t('LLM\nHello there\n\nRAG wins')], (s) => (s === 'Hello there' ? '你好' : '法宝赢了'));
    expect(r.text).toBe('大语言模型\n你好\n\n法宝赢了');
    expect(r).toMatchObject({ used: ['LLM'], missed: ['RAG'] });
  });

  it('原文里本来就有像占位符的字：换一种占位符', async () => {
    const r = await run([t('ZQ1 is an LLM')], (s) => (s.includes('QX1') ? 'ZQ1 是一个 QX1' : '不对'));
    expect(r.text).toBe('ZQ1 是一个大语言模型');
  });

  it('译法里有 $、括号：当字面', async () => {
    const out = await translateBlock([t('use foo now')], async (s) => (s.includes('ZQ') ? '现在用 ZQ1' : '现在用富'), { find: termFinder([own('foo', '$& (甲)')]) });
    expect(out?.text).toBe('现在用 $& (甲)');
  });

  it('页面收到的术语名单当不可信输入', () => {
    expect(sanitizeXTranslateReply({ parts: [{ ok: true, text: 'a', used: ['LLM', 3], missed: 'x' }] }, 1)).toEqual({ parts: [{ ok: true, text: 'a', used: ['LLM'] }] });
  });
});

describe('你的改动和预置表', () => {
  it('改了预置的、加了自己的：你的优先，排在前面；大小写、连字符不同的是同一个词', () => {
    let s = add(emptyXGlossary(), 'Agent', '代理', 1);
    s = add(s, 'Fine Tuning', '精调', 2);
    s = add(s, 'Grok', 'Grok', 3);
    expect(effectiveTerms(s, 'zh').slice(0, 3).map((t) => [t.source, t.target, t.origin])).toEqual([['Agent', '代理', 'edited'], ['Fine Tuning', '精调', 'edited'], ['Grok', 'Grok', 'own']]);
    expect(effectiveTerms(s, 'zh')).toHaveLength(X_GLOSSARY.seeds.length + 1);
    expect(touchedSeeds(s)).toBe(2);
  });

  it('删掉的预置词不会自己回来；一键恢复把改过的、删掉的都变回来，你加的不动', () => {
    let s = removeTerm(emptyXGlossary(), 'prompt', 'zh', 1);
    s = add(s, 'LLM', '大模型', 2);
    s = add(s, 'Grok', '格罗克', 3);
    expect(targetOf(sanitizeXGlossary(JSON.parse(JSON.stringify(s))), 'prompt')).toBeUndefined();
    const back = restoreSeeds(s, 4);
    expect([targetOf(back, 'prompt'), targetOf(back, 'LLM'), targetOf(back, 'Grok')]).toEqual(['提示词', '大语言模型', '格罗克']);
    expect(touchedSeeds(back)).toBe(0);
  });

  it('改了原文词：旧的那条没了，换成新的', () => {
    const s = add(add(emptyXGlossary(), 'foo', '甲', 1), 'bar', '甲', 2, 'zh', 'foo');
    expect([targetOf(s, 'foo'), targetOf(s, 'bar')]).toEqual([undefined, '甲']);
  });

  it('不同的目标语言各是一张表', () => {
    const s = add(emptyXGlossary(), 'LLM', '大規模言語モデル', 1, 'ja');
    expect([targetOf(s, 'LLM'), targetOf(s, 'LLM', 'ja')]).toEqual(['大语言模型', '大規模言語モデル']);
  });

  it('不能用的词说得出为什么；换行、控制字符收拾掉', () => {
    for (const [a, b] of [['', '甲'], ['foo', ' '], ['a', '甲'], ['!!', '甲'], ['@sama', '甲'], ['#AI', '甲'], ['https://x.ai', '甲'], ['x'.repeat(61), '甲'], [undefined, 5]]) expect(checkTerm(a, b), String(a)).toHaveProperty('problem');
    expect(checkTerm(' chain\n of\u0000thought ', '思维\t链')).toEqual({ source: 'chain of thought', target: '思维 链' });
    expect(checkTerm('<img src=x onerror=1>', '<b>甲</b>')).toEqual({ source: '<img src=x onerror=1>', target: '<b>甲</b>' });
  });

  it('条数有上限：满了不再加，改已有的还行；删掉的记号只留最近的，预置词的一直留', () => {
    let s = emptyXGlossary();
    for (let i = 0; i < X_GLOSSARY.maxTerms; i++) s = add(s, `word${i}q`, '词', i + 1);
    expect(setTerm(s, { source: 'one more', target: '多', to: 'zh' }, 999)).toHaveProperty('problem');
    expect(targetOf(add(s, 'word3q', '改', 999), 'word3q')).toBe('改');
    s = removeTerm(s, 'LLM', 'zh', 1000);
    for (let i = 0; i < 100; i++) s = removeTerm(s, `word${i}q`, 'zh', 2000 + i);
    expect(Object.values(s.items).filter((r) => r.state === 'gone')).toHaveLength(X_GLOSSARY.maxGone + 1);
    expect(targetOf(s, 'LLM')).toBeUndefined();
  });

  it('存储里坏了的条目丢掉，别的照留', () => {
    const good = add(emptyXGlossary(), 'foo', '甲', 1);
    const s = sanitizeXGlossary({ rev: 'x', items: { ...good.items, a: null, b: { source: 'x', to: 'xx', state: 'set', target: 'y', at: 1 }, c: { source: 'bar', to: 'zh', state: 'set', at: 1 } } });
    expect(s).toEqual({ rev: 0, items: good.items });
    for (const bad of [undefined, null, 3, [], { items: 'x' }]) expect(sanitizeXGlossary(bad)).toEqual(emptyXGlossary());
  });
});

describe('导出和导入', () => {
  const read = (s: XGlossaryState, text: string, to = 'zh') => {
    const r = importGlossary(s, text, to, 100);
    if ('problem' in r) throw new Error(r.problem);
    return r;
  };

  it('导出的文件原样导入另一台：你的改动都在，没动过的预置不会变成"你改过的"', () => {
    const s = add(add(emptyXGlossary(), 'LLM', '大模型', 1), 'Grok', 'Grok', 2);
    const file = buildGlossaryFile(s, 0, '2026-12-24');
    expect(file.filename).toBe('tubemuse-x-glossary-2026-12-24.json');
    const r = read(emptyXGlossary(), file.text);
    expect(r).toMatchObject({ added: 1, changed: 1, same: X_GLOSSARY.seeds.length - 1, invalid: 0, full: 0 });
    expect(effectiveTerms(r.state, 'zh')).toEqual(effectiveTerms(s, 'zh'));
  });

  it('手写的列表、对照表也认；坏的跳过并数出来；已有的别的词不动', () => {
    const mine = add(emptyXGlossary(), 'Grok', '格罗克', 1);
    const r = read(mine, '\uFEFF[{"source":"foo","target":"甲"},{"source":"a","target":"x"},7,{"source":"b1","target":"y","to":"klingon"},{"source":"foo","target":"乙"}]');
    expect(r).toMatchObject({ added: 1, changed: 1, invalid: 3 });
    expect([targetOf(r.state, 'foo'), targetOf(r.state, 'Grok')]).toEqual(['乙', '格罗克']);
    expect(targetOf(read(mine, '{"SOTA":"最强"}', 'ja').state, 'SOTA', 'ja')).toBe('最强');
  });

  it('不是术语表的说清楚；表满了的数出来', () => {
    for (const bad of ['x', '[]', '{}', '3', '{"app":"TubeMuse","kind":"favorites","formatVersion":1,"data":{}}', '{"formatVersion":9,"terms":[{"source":"foo","target":"x"}]}']) expect(importGlossary(emptyXGlossary(), bad, 'zh', 1), bad).toHaveProperty('problem');
    const big = JSON.stringify(Array.from({ length: X_GLOSSARY.maxTerms + 5 }, (_, i) => ({ source: `word${i}q`, target: '词' })));
    expect(read(emptyXGlossary(), big)).toMatchObject({ added: X_GLOSSARY.maxTerms, full: 5 });
  });
});

describe('两台电脑之间', () => {
  /** 假的同步存储：两台电脑连着同一个 */
  const area = (over: Partial<SyncArea> = {}): SyncArea & { data: Record<string, unknown>; writes: number } => {
    const a: SyncArea & { data: Record<string, unknown>; writes: number } = {
      data: {},
      writes: 0,
      getAll: async () => structuredClone(a.data),
      set: async (items: Record<string, unknown>) => {
        a.writes++;
        // 浏览器存回来的键不保证原来的顺序
        for (const [k, v] of Object.entries(items)) a.data[k] = Object.fromEntries(Object.entries(v as object).reverse());
      },
      remove: async (keys: string[]) => {
        a.writes++;
        for (const k of keys) delete a.data[k];
      },
      ...over,
    };
    return a;
  };
  const machine = (sync: SyncArea | undefined, clock = { now: 1000 }) => {
    const kv = memoryKV();
    const ctx = { kv, locker: memoryLocker(), now: () => clock.now, auth: { disconnect: async () => undefined }, ...(sync ? { sync } : {}) } as unknown as AppContext;
    const edit = (source: string, target: string) => updateGlossary(ctx, (s, now) => setTerm(s, { source, target, to: 'zh' }, now));
    const drop = (source: string) => updateGlossary(ctx, (s, now) => ({ state: removeTerm(s, source, 'zh', now) }));
    return { ctx, clock, edit, drop, sync: () => syncGlossary(ctx), read: () => stores.xGlossary.read(kv), status: () => stores.xGlossarySync.read(kv) };
  };

  it('各改各的词：都留得下；没有变化时两边都不再写', async () => {
    const cloud = area();
    const [a, b] = [machine(cloud), machine(cloud)];
    await a.edit('foo', '甲');
    await b.edit('bar', '乙');
    for (const m of [a, b, a]) await m.sync();
    for (const m of [a, b]) expect([targetOf(await m.read(), 'foo'), targetOf(await m.read(), 'bar')]).toEqual(['甲', '乙']);
    const [writes, rev] = [cloud.writes, (await a.read()).rev];
    await a.sync();
    await b.sync();
    expect([cloud.writes, (await a.read()).rev]).toEqual([writes, rev]);
    expect(await a.status()).toEqual({ ok: true, left: 0 });
  });

  it('改同一个词：改得晚的为准；删掉的、删掉的预置词都不会从另一台回来', async () => {
    const cloud = area();
    const [a, b] = [machine(cloud), machine(cloud)];
    await a.edit('foo', '甲');
    await a.sync();
    await b.sync();
    b.clock.now = 2000;
    await b.edit('foo', '乙');
    a.clock.now = 1500;
    await a.edit('foo', '丙');
    await a.drop('prompt');
    for (const m of [a, b, a]) await m.sync();
    for (const m of [a, b]) expect([targetOf(await m.read(), 'foo'), targetOf(await m.read(), 'prompt')]).toEqual(['乙', undefined]);
    // a 的钟慢了：在它上面后改的仍然算晚
    await a.drop('foo');
    for (const m of [a, b]) await m.sync();
    expect(targetOf(await b.read(), 'foo')).toBeUndefined();
    // 恢复预置也传得过去
    await updateGlossary(b.ctx, (s, now) => ({ state: restoreSeeds(s, now) }));
    for (const m of [b, a]) await m.sync();
    expect(targetOf(await a.read(), 'prompt')).toBe('提示词');
  });

  it('时间一样时两台挑出同一份', () => {
    const [x, y] = [add(emptyXGlossary(), 'foo', '甲', 5).items, add(emptyXGlossary(), 'foo', '乙', 5).items];
    expect(mergeGlossary(x, y)).toEqual(mergeGlossary(y, x));
  });

  it('同步写不进去：本机一条不少，记下原因；之后好了就补上', async () => {
    let broken = true;
    const cloud = area();
    const set = cloud.set;
    cloud.set = async (items) => {
      if (broken) throw new Error('MAX_WRITE_OPERATIONS_PER_MINUTE');
      await set(items);
    };
    const a = machine(cloud);
    await a.edit('foo', '甲');
    await a.sync();
    expect(targetOf(await a.read(), 'foo')).toBe('甲');
    expect(await a.status()).toMatchObject({ ok: false, why: 'MAX_WRITE_OPERATIONS_PER_MINUTE' });
    broken = false;
    await a.sync();
    expect(await a.status()).toEqual({ ok: true, left: 0 });
    expect(Object.keys(cloud.data)).toHaveLength(1);
  });

  it('放不下：新改的先放，没放下的数出来；单项、总量、项数都在官方上限以内', () => {
    let s = emptyXGlossary();
    for (let i = 0; i < X_GLOSSARY.maxTerms; i++) s = add(s, `${'长'.repeat(55)}${i}`, '译'.repeat(60), i + 1);
    const plan = planSync(s.items, {});
    const sizes = Object.entries(plan.set).map(([k, v]) => new TextEncoder().encode(JSON.stringify(v)).length + k.length);
    expect(Math.max(...sizes)).toBeLessThan(8192);
    expect(sizes.reduce((x, y) => x + y, 0)).toBeLessThanOrEqual(102_400);
    expect(sizes.length).toBeLessThanOrEqual(512);
    expect(plan.left).toBe(X_GLOSSARY.maxTerms - sizes.length);
    expect(plan.left).toBeGreaterThan(0);
    expect(Object.values(plan.set).some((r) => r.at === X_GLOSSARY.maxTerms)).toBe(true);
  });

  it('同步存储里别的键、更新版本写的认不出来的条目：不读，也不删', () => {
    const raw = { other: 1, 'xg:future': { source: 'foo', to: 'zh', state: 'new-kind', at: 9 } };
    expect(readSyncItems(raw)).toEqual({});
    expect(planSync({}, raw)).toEqual({ set: {}, remove: [], left: 0 });
  });

  it('清空全部数据：同步存储里的一起清，不会马上又补回来；别的键不动', async () => {
    const cloud = area();
    const a = machine(cloud);
    await a.edit('foo', '甲');
    await a.sync();
    cloud.data.other = 1;
    await Promise.all([clearAll(a.ctx), a.sync()]);
    await a.sync();
    expect(cloud.data).toEqual({ other: 1 });
    expect((await a.read()).items).toEqual({});
  });

  it('没有同步存储的浏览器（Firefox 版）：什么都不做', async () => {
    const a = machine(undefined);
    await a.edit('foo', '甲');
    await a.sync();
    expect(targetOf(await a.read(), 'foo')).toBe('甲');
    expect(await a.status()).toBeNull();
  });

  it('浮层里存一条：下一次译马上用上；悬停翻译关着、填得不对时不存', async () => {
    const { ctx } = machine(undefined);
    ctx.translator = { availability: async () => 'available', translate: vi.fn(async (_, s: string) => (s === 'Ship 甲乙' ? '发布甲乙' : '发布小部件')), prepare: async () => ({ ready: 0, failed: [] }) };
    const ask = () => translateXPost(ctx, { segments: [{ role: 'post', source: 'en', runs: [{ text: 'Ship widgets', keep: false }] }], to: 'zh' }, () => true);
    expect(await ask()).toEqual({ parts: [{ ok: true, text: '发布小部件' }] });
    expect(await addTermFromTip(ctx, { source: 'widget', target: '甲乙', to: 'zh' })).toEqual({ ok: true, rev: 1 });
    expect(await ask()).toEqual({ parts: [{ ok: true, text: '发布甲乙', used: ['widget'], marks: [[2, 4]] }] });
    expect(await addTermFromTip(ctx, { source: '', target: { evil: 1 } })).toMatchObject({ ok: false });
    await stores.settings.update(ctx.kv, ctx.locker, (s) => ({ ...s, xContext: { ...s.xContext, hoverTranslate: false } }));
    expect(await addTermFromTip(ctx, { source: 'foo', target: '甲', to: 'zh' })).toMatchObject({ ok: false });
    expect((await stores.xGlossary.read(ctx.kv)).rev).toBe(1);
  });
});

describe('添加日期（DECISIONS §144）', () => {
  const addedOf = (s: XGlossaryState, source: string, to = 'zh'): number | undefined => effectiveTerms(s, to).find((t) => termKey(t.source, to) === termKey(source, to))?.added;
  const load = (items: Record<string, unknown>): XGlossaryState => sanitizeXGlossary(JSON.parse(JSON.stringify({ rev: 1, items })));
  /** 以前的版本存的：只有最近一次改动的时间 */
  const old = (source: string, target: string, at: number, to = 'zh') => ({ source, to, state: 'set' as const, target, at });
  /** 还没有这一项的旧版本读一条：不认识的字段丢掉，再照旧的合并规则挑 */
  const strip = (items: XGlossaryState['items']): XGlossaryState['items'] => Object.fromEntries(Object.entries(items).map(([k, { added: _, ...r }]) => [k, r]));
  const oldNewer = (a: object & { at: number }, b: object & { at: number }) => (a.at !== b.at ? (a.at > b.at ? a : b) : JSON.stringify(a) >= JSON.stringify(b) ? a : b);
  const read = (s: XGlossaryState, text: string, now = 9000) => {
    const r = importGlossary(s, text, 'zh', now);
    if ('problem' in r) throw new Error(r.problem);
    return r;
  };

  it('加的时候记下；改译法、改大小写、改原文词都不变；存了再读还在', () => {
    let s = add(emptyXGlossary(), 'foo', '甲', 1000);
    s = add(s, 'Foo', '乙', 2000);
    expect([addedOf(s, 'foo'), s.items[termKey('foo', 'zh')]?.at]).toEqual([1000, 2000]);
    s = add(s, 'bar', '乙', 3000, 'zh', 'Foo');
    expect([addedOf(s, 'bar'), addedOf(s, 'foo')]).toEqual([1000, undefined]);
    expect(addedOf(load(s.items), 'bar')).toBe(1000);
  });

  it('删了重新加：算新的一天', () => {
    const s = removeTerm(add(emptyXGlossary(), 'foo', '甲', 1000), 'foo', 'zh', 2000);
    expect(JSON.stringify(s.items)).not.toContain('added');
    expect(addedOf(add(s, 'foo', '甲', 3000), 'foo')).toBe(3000);
  });

  it('以前存的没有添加时间：就是不知道，不拿改动时间顶上；之后改译法、改原文词还是不知道', () => {
    const s = load({ a: old('foo', '甲', 1000) });
    expect(effectiveTerms(s, 'zh')[0]).toEqual({ source: 'foo', target: '甲', origin: 'own' });
    expect(addedOf(add(s, 'foo', '乙', 2000), 'foo')).toBeUndefined();
    const renamed = add(s, 'bar', '甲', 2000, 'zh', 'foo');
    expect([targetOf(renamed, 'bar'), addedOf(renamed, 'bar')]).toEqual(['甲', undefined]);
  });

  it('改原文词撞上已经有的一条：留那一条自己的日期', () => {
    const s = add(add(emptyXGlossary(), 'foo', '甲', 1000), 'bar', '乙', 2000);
    expect(addedOf(add(s, 'bar', '甲', 3000, 'zh', 'foo'), 'bar')).toBe(2000);
  });

  it('预置的没有添加日期，改了译法也没有；删掉以后你自己加回来的、从预置的改成别的词的，才算你加的；恢复预置就又没有了', () => {
    expect(effectiveTerms(emptyXGlossary(), 'zh').some((t) => 'added' in t)).toBe(false);
    expect(addedOf(add(emptyXGlossary(), 'LLM', '大模型', 1000), 'LLM')).toBeUndefined();
    const again = add(removeTerm(emptyXGlossary(), 'LLM', 'zh', 1000), 'LLM', '大模型', 2000);
    expect(addedOf(again, 'LLM')).toBe(2000);
    expect(addedOf(restoreSeeds(again, 3000), 'LLM')).toBeUndefined();
    expect(addedOf(add(emptyXGlossary(), 'LLM v2', '大模型', 1000, 'zh', 'LLM'), 'LLM v2')).toBe(1000);
    // 别的语言没有预置表：同一个词是你加的
    expect(addedOf(add(emptyXGlossary(), 'LLM', '大規模言語モデル', 1000, 'ja'), 'LLM', 'ja')).toBe(1000);
  });

  it('坏的添加时间当没有，词本身照留', () => {
    for (const added of ['2026-12-24', -1, 0, 1.5, 8.64e15 + 1, null, {}]) expect(effectiveTerms(load({ a: { ...old('foo', '甲', 5), added } }), 'zh')[0], String(added)).toEqual({ source: 'foo', target: '甲', origin: 'own' });
  });

  it('导出带着，导入另一台日期不变；那边不知道的，导入后也是不知道，不写成导入那天', () => {
    const day = Date.parse('2026-12-24T03:00:00.000Z');
    const s = add(load({ a: old('legacy', '旧', 1000) }), 'foo', '甲', day);
    const { text } = buildGlossaryFile(s, day, '2026-12-24');
    const { formatVersion, terms } = JSON.parse(text) as { formatVersion: number; terms: { source: string; added?: string }[] };
    // 格式号不变：旧版本照样能导入
    expect(formatVersion).toBe(1);
    expect(terms.filter((t) => t.added !== undefined)).toEqual([{ source: 'foo', target: '甲', to: 'zh', added: '2026-12-24T03:00:00.000Z' }]);
    const { state } = read(emptyXGlossary(), text, day + 9e8);
    expect([addedOf(state, 'foo'), targetOf(state, 'legacy'), addedOf(state, 'legacy')]).toEqual([day, '旧', undefined]);
  });

  it('手写的清单：新加的算导入这一天；改到已有的、预置的不算新加', () => {
    const mine = add(load({ a: old('legacy', '旧', 1000) }), 'foo', '甲', 2000);
    const { state } = read(mine, '{"new one":"新","foo":"乙","legacy":"新译","LLM":"大模型"}');
    expect(['new one', 'foo', 'legacy', 'LLM'].map((w) => addedOf(state, w))).toEqual([9000, 2000, undefined, undefined]);
  });

  it('导入时这边已经知道的日期不动；不知道的、文件里有就补上，不算改过', () => {
    const file = JSON.stringify({ app: 'TubeMuse', terms: ['foo', 'legacy'].map((source) => ({ source, target: '甲', added: '1970-01-01T00:00:05Z' })) });
    const r = read(add(load({ a: old('legacy', '甲', 1000) }), 'foo', '甲', 2000), file);
    expect(r).toMatchObject({ added: 0, changed: 0, same: 2, dated: 1 });
    expect([addedOf(r.state, 'foo'), addedOf(r.state, 'legacy'), r.state.items[termKey('legacy', 'zh')]?.at]).toEqual([2000, 5000, 1000]);
    expect(read(r.state, file).dated).toBe(0);
  });

  it('文件里的添加时间不对（没写时区、只有日子、在将来、不是字）：当没有，词照收', () => {
    for (const added of ['2026-12-24', '2026-12-24T03:00:00', '2999-01-01T00:00:00Z', '2026-13-45T00:00:00Z', 'x', 5, null]) {
      const { state } = read(emptyXGlossary(), JSON.stringify({ app: 'TubeMuse', terms: [{ source: 'foo', target: '甲', added }] }), Date.parse('2026-12-26T00:00:00Z'));
      expect(effectiveTerms(state, 'zh')[0], String(added)).toEqual({ source: 'foo', target: '甲', origin: 'own' });
    }
  });

  it('合并：改得晚的整份照用；它没有添加时间才从另一份补，两边算出来一样；隔着"删了"的不补', () => {
    const [a, b] = [add(emptyXGlossary(), 'foo', '甲', 1000), add(emptyXGlossary(), 'foo', '乙', 2000)];
    expect(addedOf({ rev: 0, items: mergeGlossary(a.items, b.items) }, 'foo')).toBe(2000);
    const edited = strip(add(a, 'foo', '丙', 3000).items);
    const merged = mergeGlossary(a.items, edited);
    expect(merged).toEqual({ [termKey('foo', 'zh')]: { ...old('foo', '丙', 3000), added: 1000 } });
    expect(JSON.stringify(mergeGlossary(edited, a.items))).toBe(JSON.stringify(merged));
    // 再合一遍不再变
    expect(JSON.stringify(mergeGlossary(merged, edited))).toBe(JSON.stringify(merged));
    const gone = removeTerm(a, 'foo', 'zh', 2000).items;
    expect(mergeGlossary(gone, edited)).toEqual(edited);
    expect(mergeGlossary(a.items, gone)).toEqual(gone);
  });

  it('时间一样时，和旧版本挑出同一份译法', () => {
    for (const [x, y] of [['甲', '乙'], ['乙', '甲'], ['a', 'ab'], ['甲', '甲']] as const) {
      const [a, b] = [add(emptyXGlossary(), 'foo', x, 5).items, strip(add(emptyXGlossary(), 'foo', y, 5).items)];
      const key = termKey('foo', 'zh');
      expect(strip(mergeGlossary(a, b))[key], `${x} ${y}`).toEqual(oldNewer(strip(a)[key]!, b[key]!) as never);
    }
  });

  it('和旧版本的电脑同步：它改译法时丢掉的日期会补回同步存储，它那边不受影响；没有变化就都不写', () => {
    const key = termKey('foo', 'zh');
    let mine = add(emptyXGlossary(), 'foo', '甲', 1000).items;
    let cloud: Record<string, unknown> = planSync(mine, {}).set;
    // 旧版本收到的就是没有日期的这一条，和自己的一样就不写
    let theirs = strip(readSyncItems(cloud));
    expect(theirs).toEqual({ [key]: old('foo', '甲', 1000) });
    theirs = { [key]: old('foo', '乙', 2000) };
    cloud = Object.fromEntries(Object.keys(cloud).map((k) => [k, theirs[key]]));
    mine = mergeGlossary(mine, readSyncItems(cloud));
    const back = planSync(mine, cloud);
    expect(Object.values(back.set)).toEqual([{ ...old('foo', '乙', 2000), added: 1000 }]);
    cloud = { ...cloud, ...back.set };
    expect(strip(readSyncItems(cloud))).toEqual(theirs);
    expect(planSync(mergeGlossary(mine, readSyncItems(cloud)), cloud)).toEqual({ set: {}, remove: [], left: 0 });
  });

  it('同步存储快满时：日期不和词抢地方，只有日期没写上去不算没同步', () => {
    const items: XGlossaryState['items'] = {};
    for (let i = 0; i < X_GLOSSARY.maxTerms - 1; i++) {
      const source = `${'长'.repeat(24)}${i}`;
      items[termKey(source, 'zh')] = { ...old(source, '译'.repeat(24), 1_766_000_000_000 + i), added: 1_766_000_000_000 };
    }
    const bare = planSync(strip(items), {});
    expect(bare.left).toBe(0);
    /** 云上已经有全部的词（没有日期），另有一条认不出来的把地方占得只剩 free 字节 */
    const size = (k: string, v: unknown) => k.length + new TextEncoder().encode(JSON.stringify(v)).length;
    const full = (free: number): Record<string, unknown> => {
      const used = Object.entries(bare.set).reduce((n, [k, v]) => n + size(k, v), 0) + size('xg:pad', { pad: '' });
      return { ...bare.set, 'xg:pad': { pad: 'x'.repeat(X_GLOSSARY.syncMaxBytes - used - free) } };
    };
    // 只够补上两条的日期：别的先不补，也不说没同步
    const day = ',"added":1766000000000'.length;
    const plan = planSync(items, full(day * 2 + 5));
    expect([Object.keys(plan.set).length, plan.left]).toEqual([2, 0]);
    // 新词带着日期放不下：不带日期写上去；连词都放不下才算没同步
    const now = 1_767_000_000_000;
    const more = add({ rev: 0, items }, 'z1', '甲', now).items;
    const need = size(Object.keys(planSync(add(emptyXGlossary(), 'z1', '甲', now).items, {}).set)[0]!, old('z1', '甲', now));
    const tight = planSync(more, full(need + 5));
    expect([Object.values(tight.set), tight.left]).toEqual([[old('z1', '甲', now)], 0]);
    expect(planSync(more, full(need - 1))).toMatchObject({ left: 1 });
  });
});

describe('浮层里存之前的核对（DECISIONS §136）', () => {
  const runs: XRun[] = [
    { text: "Not really. It's all part of Anthropic's EA-fueled marketing plan.\nOne prompted agent, says ", keep: false },
    { text: '@lecun', keep: true },
    { text: ' ', keep: false },
    { text: '#RAG', keep: true },
  ];
  const check = (source: string, target: string, partial = false) => checkTipTerm(source, target, { texts: xTermTexts(runs), all: runs.map((r) => r.text).join(''), partial });

  it('找词看的是翻译时那几段：一行一行，不含链接、@、#', () => {
    expect(xTermTexts(runs)).toEqual(["Not really. It's all part of Anthropic's EA-fueled marketing plan.", 'One prompted agent, says ', ' ']);
  });

  it('用户报的那一条：展开写法找不到，拆出帖子里真有的 EA；整句译法一并提醒', () => {
    const r = check('EA = Effective Altruism（有效利他主义）', '这不过是 Anthropic 在有效利他主义（EA）思路驱动下的营销手段');
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toContain('这个原文词在帖子里找不到');
    expect(r.problems[0]).toContain('只填词条本身');
    expect(r.problems[0]).toContain('如「EA」');
    expect(r.warnings).toHaveLength(1);
    expect(check('Effective Altruism (EA)', '有效利他主义').problems[0]).toContain('如「EA」');
  });

  it('命中得了的直接过：大小写、连字符连着的、复数、多个词；多余的空格收拾掉', () => {
    for (const s of ['EA', 'ea', 'agent', 'marketing plan', 'EA-fueled']) expect(check(s, '甲乙'), s).toEqual({ source: s, problems: [], warnings: [] });
    expect(check('  marketing   plan ', '营销计划').source).toBe('marketing plan');
  });

  it('命中不了：说找不到；帖子里只作为一截出现的说清楚；没读全的也说', () => {
    expect(check('LLM', '大语言模型').problems).toEqual(['这个原文词在帖子里找不到，术语要填帖子里出现的词本身']);
    expect(check('EA movement', '有效利他主义运动').problems[0]).toContain('如「EA」');
    for (const s of ['prompt', 'RAG', 'lecun']) expect(check(s, '甲乙').problems[0], s).toContain('的一截');
    expect(check('LLM', '大语言模型', true).problems[1]).toContain('没有读全');
    expect(check('EA = X（甲）', '').problems).toEqual(['还没填译法；想保留原文不译，就把原文再填一遍']);
  });

  it('原文里本来就带括号、等号的词照样能存', () => {
    const post = { texts: ['Set f(x) = y in C++ (lang) now'], all: 'Set f(x) = y in C++ (lang) now', partial: false };
    expect(checkTipTerm('C++ (lang)', 'C++ 语言', post).problems).toEqual([]);
  });

  it('译法像整句才提醒：正经译法（预置的、RLHF 全称、带括号注英文、日文片假名）都不提醒', () => {
    for (const s of X_GLOSSARY.seeds) expect(checkTipTerm(s.source, s.target, { texts: [s.source], all: s.source, partial: false }), s.source).toEqual({ source: s.source, problems: [], warnings: [] });
    for (const t of ['EA', '有效利他主义', '有效利他主义（EA）', '有效利他主义（Effective Altruism）', '基于人类反馈的强化学习', 'レトリーバル・オーグメンテッド・ジェネレーション', 'altruismo eficaz']) expect(check('EA', t).warnings, t).toEqual([]);
    for (const t of ['这不过是 Anthropic 在有效利他主义（EA）思路驱动下的营销手段', '这都是营销计划，不是真的。', 'It is all part of the marketing plan of that company']) expect(check('EA', t).warnings, t).toHaveLength(1);
  });
});

describe('译文里换上的译法在哪儿（DECISIONS §137）', () => {
  const find = termFinder([own('LLM', '大语言模型'), own('AI agent', 'AI 智能体'), own('agent', '智能体'), own('token', 'token')]);
  /** 译一遍，返回要加底色的那几截 */
  const lit = async (runs: XRun[], reply: (s: string) => string): Promise<string[]> => {
    const r = await translateBlock(runs, async (s) => reply(s), { find });
    expect(markedPieces(r!.text, r!.marks ?? []).map((p) => p.text).join('')).toBe(r!.text);
    return markedPieces(r!.text, r!.marks ?? []).filter((p) => p.mark).map((p) => p.text);
  };
  const t = (text: string): XRun => ({ text, keep: false });

  it('几个术语、同一个术语几处：逐个标，长的不拆', async () => {
    expect(await lit([t('An LLM runs an AI agent and another agent')], () => '大语言模型 运行 AI 智能体 和另一个 智能体，大语言模型 很忙')).toEqual(['大语言模型', 'AI 智能体', '智能体', '大语言模型']);
  });

  it('用占位符换回来的、保留英文的也标；英文只标整词', async () => {
    expect(await lit([t('Each token costs money today')], (s) => (s.includes('ZQ1') ? '每个 ZQ1 今天都要花钱，tokenizer 不用' : '每个令牌今天都要花钱'))).toEqual(['token']);
  });

  it('没换成、退回普通译文的那一行不标；别的行照标，空行收拾掉以后位置还对', async () => {
    const runs = [t('\n\n\nBROKEN agent here\n\n\n\nThe LLM reads')];
    const r = await translateBlock(runs, async (s) => (s.startsWith('BROKEN') ? '坏掉的代理在这里' : '大语言模型 在读'), { find });
    expect(r).toEqual({ text: '坏掉的代理在这里\n\n大语言模型在读', used: ['LLM'], missed: ['agent'], marks: [[10, 15]] });
  });

  it('链接、@、# 里正好有同样的字：不标', async () => {
    expect(await lit([t('One token at '), { text: 'https://a.io/token', keep: true }, t(' and '), { text: '#token', keep: true }, t(' now')], (s) => (s.includes('ZQ1') ? '现在一个 ZQ1 在 https://a.io/token 和 #token' : '丢了'))).toEqual(['token']);
  });

  it('没有术语命中：不带位置', async () => {
    expect(await translateBlock([t('Hello there')], async () => '你好', { find })).toEqual({ text: '你好' });
  });

  it('页面脚本收到的位置不可信：越界、倒着、重叠、不是数字的从那里起不要', () => {
    const marks = (m: unknown): unknown => (sanitizeXTranslateReply({ parts: [{ ok: true, text: '一二三四五', marks: m }] }, 1) as { parts: { marks?: unknown }[] }).parts[0]!.marks;
    expect(marks([[0, 2], [3, 5]])).toEqual([[0, 2], [3, 5]]);
    for (const bad of [[[0, 2], [1, 3]], [[0, 2], [4, 9]], [[0, 2], [4, 4]], [[0, 2], ['3', 4]], [[0, 2], null], [[0, 2], [2.5, 3]]]) expect(marks(bad), JSON.stringify(bad)).toEqual([[0, 2]]);
    expect(marks('x')).toBeUndefined();
    expect(marks([[-1, 2]])).toBeUndefined();
  });
});
