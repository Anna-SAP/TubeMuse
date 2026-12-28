// 悬停翻译的术语表（DECISIONS §135）：找词、保护与还原、退回普通译文、你的改动和预置表怎么叠、导入导出、两台电脑之间的同步。全部用假的翻译接口，不联网。
import { describe, expect, it, vi } from 'vitest';
import { X_GLOSSARY } from '../../src/config/defaults';
import {
  buildGlossaryFile,
  checkTerm,
  checkTipTerm,
  checkTipTerms,
  effectiveTerms,
  emptyXGlossary,
  importGlossary,
  mergeGlossary,
  planSync,
  readSyncItems,
  readTermsReply,
  removeTerm,
  restoreSeeds,
  sanitizeXGlossary,
  setTerm,
  setTerms,
  termFinder,
  termKey,
  tipSaveNote,
  touchedSeeds,
  type XGlossaryState,
  type XTerm,
} from '../../src/core/x-glossary';
import { markedPieces, sanitizeXTranslateReply, translateBlock, xTermTexts, type XRun } from '../../src/core/x-translate';
import type { AppContext } from '../../src/services/context';
import { clearAll } from '../../src/services/data-service';
import { stores } from '../../src/services/repo';
import { memoryKV, memoryLocker, type SyncArea } from '../../src/services/storage';
import { addTermsFromTip, syncGlossary, updateGlossary } from '../../src/services/x-glossary-service';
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
    expect(await addTermsFromTip(ctx, { terms: [{ source: 'widget', target: '甲乙' }], to: 'zh' })).toEqual({ results: [{ ok: true }], rev: 1 });
    expect(await ask()).toEqual({ parts: [{ ok: true, text: '发布甲乙', used: ['widget'], marks: [[2, 4]] }] });
    expect(await addTermsFromTip(ctx, { terms: [{ source: '', target: { evil: 1 } }] })).toMatchObject({ results: [{ ok: false }], rev: 1 });
    await stores.settings.update(ctx.kv, ctx.locker, (s) => ({ ...s, xContext: { ...s.xContext, hoverTranslate: false } }));
    expect(await addTermsFromTip(ctx, { terms: [{ source: 'foo', target: '甲' }], to: 'zh' })).toHaveProperty('problem');
    expect((await stores.xGlossary.read(ctx.kv)).rev).toBe(1);
  });

  it('浮层里一次存几条（DECISIONS §150）：只写一次、版本只加一；收不下的只挡它自己，一条都没收就不写', async () => {
    const { ctx } = machine(undefined);
    const write = vi.spyOn(ctx.kv, 'set');
    const wrote = () => write.mock.calls.filter((c) => JSON.stringify(c).includes('"items"')).length;
    const terms = [{ source: 'foo', target: '甲' }, { source: '@sama', target: '乙' }, null, { source: 'bar', target: '丙' }];
    const r = await addTermsFromTip(ctx, { terms, to: 'zh' });
    expect(r).toMatchObject({ results: [{ ok: true }, { ok: false }, { ok: false }, { ok: true }], rev: 1 });
    expect(wrote()).toBe(1);
    const state = await stores.xGlossary.read(ctx.kv);
    expect([targetOf(state, 'foo'), targetOf(state, 'bar'), state.rev]).toEqual(['甲', '丙', 1]);
    for (const bad of [undefined, 'x', {}, [], [{ source: '#AI', target: '甲' }]]) expect(await addTermsFromTip(ctx, { terms: bad, to: 'zh' })).toMatchObject({ rev: 1 });
    expect(wrote()).toBe(1);
  });
});

describe('浮层里一次填几条（DECISIONS §150）', () => {
  const post = { texts: ['An LLM runs evals on widgets.'], all: 'An LLM runs evals on widgets.', partial: false };
  const check = (...rows: [string, string][]) => checkTipTerms(rows.map(([source, target]) => ({ source, target })), post, 'zh');

  it('每一行单独核对；空着的不算；全空着时第一行说还没填', () => {
    const [a, b, c, d] = check(['widget', '部件'], ['', ' '], ['gadget', '小玩意'], ['evals', '']);
    expect(a).toEqual({ state: 'ok', source: 'widget' });
    expect(b).toEqual({ state: 'skip' });
    expect(c).toMatchObject({ state: 'blocked', says: [expect.stringContaining('在帖子里找不到')], bad: { source: true, target: false } });
    expect(d).toMatchObject({ state: 'blocked', says: [expect.stringContaining('还没填译法')], bad: { source: false, target: true } });
    expect(check(['', ''], ['', ''])).toMatchObject([{ state: 'blocked', says: ['还没填原文里的词'] }, { state: 'skip' }]);
    expect(check(['', '译法'])).toMatchObject([{ state: 'blocked', says: ['还没填原文里的词'], bad: { source: true, target: false } }]);
  });

  it('译法像整句的只提醒，别的行不受影响', () => {
    expect(check(['LLM', '这不过是大公司在大语言模型这股热潮里推动的营销手段而已，别当真'], ['widget', '部件'])).toMatchObject([{ state: 'warned', bad: { source: false, target: true } }, { state: 'ok' }]);
  });

  it('同一个词填了两次：译法一样算一条，不一样的两行都不存', () => {
    expect(check(['LLM', '大模型'], [' llm ', '大模型'])).toEqual([{ state: 'ok', source: 'LLM' }, { state: 'skip' }]);
    const two = check(['LLM', '大模型'], ['llm', '语言模型'], ['widget', '部件']);
    expect(two.map((r) => r.state)).toEqual(['blocked', 'blocked', 'ok']);
    expect(two[1]).toMatchObject({ says: [expect.stringContaining('「大模型」「语言模型」')] });
  });

  it('表快满了：放得下的收，放不下的说明；改已有的不占地方；一次收的条数有上限', () => {
    let s = emptyXGlossary();
    for (let i = 0; i < X_GLOSSARY.maxTerms - 1; i++) s = (setTerm(s, { source: `word${i}`, target: '甲', to: 'zh' }, 1) as { state: XGlossaryState }).state;
    const r = setTerms(s, [{ source: 'one', target: '乙' }, { source: 'two', target: '乙' }, { source: 'word3', target: '丙' }], 'zh', 2);
    expect(r.results).toEqual([{ ok: true }, { ok: false, problem: expect.stringContaining('术语表满了') }, { ok: true }]);
    expect([targetOf(r.state, 'one'), targetOf(r.state, 'two'), targetOf(r.state, 'word3')]).toEqual(['乙', undefined, '丙']);
    expect(setTerms(emptyXGlossary(), Array(500).fill({ source: 'foo', target: '甲' }), 'zh', 2).results).toHaveLength(X_GLOSSARY.maxTipRows);
    const none = setTerms(s, [{ source: '' }], 'zh', 2);
    expect(none.state).toBe(s);
  });

  it('后台的回答：条数对不上、认不出来的不当成存上了', () => {
    expect(readTermsReply({ results: [{ ok: true }, { ok: false, problem: '满了' }, { ok: 1 }], rev: 3 }, 3)).toEqual({ rev: 3, problems: [undefined, '满了', '没存成，再点一次试试'] });
    expect(readTermsReply({ problem: '关掉了' }, 2)).toEqual({ problem: '关掉了' });
    for (const bad of [undefined, null, 5, {}, { results: [{ ok: true }], rev: 1 }, { results: [{ ok: true }, { ok: true }] }]) expect(readTermsReply(bad, 2)).toBeUndefined();
  });

  it('总账：存上了哪几条、还剩几条', () => {
    expect(tipSaveNote({ stored: ['LLM', 'EA'], left: 1 })).toBe('已存上 2 条：「LLM」「EA」。还有 1 条没存上，原因写在那一条下面');
    expect(tipSaveNote({ stored: [], left: 3 })).toBe('3 条没存上，原因写在各条下面');
    expect(tipSaveNote({ stored: ['LLM'], left: 0 })).toBe('已存上 1 条：「LLM」');
    expect(tipSaveNote({ stored: [], left: 0, trouble: { count: 2, why: '关掉了', unsure: false } })).toBe('2 条没存上：关掉了');
    expect(tipSaveNote({ stored: ['LLM'], left: 1, trouble: { count: 2, why: '没等到回答', unsure: true } })).toBe('已存上 1 条：「LLM」。还有 1 条没存上，原因写在那一条下面。另外 2 条不知道存上了没有：没等到回答');
    expect(tipSaveNote({ stored: [], left: 0 })).toBe('');
  });
});

describe('创建、更新时间（DECISIONS §145）', () => {
  /** [创建, 更新] */
  const times = (s: XGlossaryState, source: string, to = 'zh'): (number | undefined)[] => {
    const t = effectiveTerms(s, to).find((x) => termKey(x.source, to) === termKey(source, to));
    return [t?.created, t?.updated];
  };
  const load = (items: Record<string, unknown>): XGlossaryState => sanitizeXGlossary(JSON.parse(JSON.stringify({ rev: 1, items })));
  const key = termKey('foo', 'zh');
  /** 0.1.0.127 及以前存的：只有 at */
  const old = (source: string, target: string, at: number, to = 'zh') => ({ source, to, state: 'set' as const, target, at });
  const strip = (items: XGlossaryState['items']): XGlossaryState['items'] => Object.fromEntries(Object.entries(items).map(([k, { added: _a, updated: _u, ...r }]) => [k, r]));
  const read = (s: XGlossaryState, text: string, now = 9000) => {
    const r = importGlossary(s, text, 'zh', now);
    if ('problem' in r) throw new Error(r.problem);
    return r;
  };
  const merge = (a: XGlossaryState, b: XGlossaryState): XGlossaryState => {
    const [x, y] = [mergeGlossary(a.items, b.items), mergeGlossary(b.items, a.items)];
    expect(JSON.stringify(y)).toBe(JSON.stringify(x));
    // 再合一遍不再变
    expect(JSON.stringify(mergeGlossary(x, a.items))).toBe(JSON.stringify(x));
    expect(JSON.stringify(mergeGlossary(x, b.items))).toBe(JSON.stringify(x));
    return { rev: 0, items: x };
  };

  it('加的时候两个一样；改译法、改大小写、改原文词只动更新；存了再读还在；一个字没改不算改', () => {
    let s = add(emptyXGlossary(), 'foo', '甲', 1000);
    expect(times(s, 'foo')).toEqual([1000, 1000]);
    s = add(s, 'Foo', '乙', 2000);
    expect(times(s, 'foo')).toEqual([1000, 2000]);
    expect(add(s, 'Foo', '乙', 2500)).toBe(s);
    s = load(add(s, 'bar', '乙', 3000, 'zh', 'Foo').items);
    expect([times(s, 'bar'), times(s, 'foo')]).toEqual([[1000, 3000], [undefined, undefined]]);
  });

  it('创建是第一次进表的时间：删了再加回来、改名撞上另一条，都取最早的', () => {
    const s = load(removeTerm(add(emptyXGlossary(), 'foo', '甲', 1000), 'foo', 'zh', 2000).items);
    expect(times(add(s, 'foo', '乙', 3000), 'foo')).toEqual([1000, 3000]);
    const two = add(add(emptyXGlossary(), 'foo', '甲', 1000), 'bar', '乙', 2000);
    expect(times(add(two, 'bar', '甲', 3000, 'zh', 'foo'), 'bar')).toEqual([1000, 3000]);
    expect(times(add(two, 'foo', '乙', 3000, 'zh', 'bar'), 'foo')).toEqual([1000, 3000]);
  });

  it('以前存的没有创建时间：用那时最近一次改动的时间补，之后各走各的；删掉的记号上没有，不拿删的时间当创建', () => {
    const s = load({ a: old('foo', '甲', 1000) });
    expect(times(s, 'foo')).toEqual([1000, 1000]);
    expect(times(load(add(s, 'foo', '乙', 2000).items), 'foo')).toEqual([1000, 2000]);
    expect(times(add(s, 'bar', '甲', 2000, 'zh', 'foo'), 'bar')).toEqual([1000, 2000]);
    expect(times(add(removeTerm(s, 'foo', 'zh', 2000), 'foo', '乙', 3000), 'foo')).toEqual([1000, 3000]);
    const gone = load({ a: { source: 'foo', to: 'zh', state: 'gone', at: 500 } });
    expect(times(add(gone, 'foo', '甲', 1000), 'foo')).toEqual([1000, 1000]);
  });

  it('没动过的预置没有时间；第一次改的那一刻才进你的表；恢复成预置就又不写，再改还是第一次的', () => {
    const none = (s: XGlossaryState) => effectiveTerms(s, 'zh').filter((t) => t.origin === 'seed' && ('created' in t || 'updated' in t));
    expect(none(emptyXGlossary())).toEqual([]);
    const s = add(add(emptyXGlossary(), 'LLM', '大模型', 1000), 'LLM', '语言模型', 2000);
    expect(times(s, 'LLM')).toEqual([1000, 2000]);
    const back = load(restoreSeeds(s, 3000).items);
    expect([times(back, 'LLM'), none(back)]).toEqual([[undefined, undefined], []]);
    expect(times(add(back, 'LLM', '大模型', 4000), 'LLM')).toEqual([1000, 4000]);
    expect(times(add(removeTerm(emptyXGlossary(), 'LLM', 'zh', 1000), 'LLM', '大模型', 2000), 'LLM')).toEqual([2000, 2000]);
    expect(times(add(emptyXGlossary(), 'LLM v2', '大模型', 1000, 'zh', 'LLM'), 'LLM v2')).toEqual([1000, 1000]);
  });

  it('坏的时间不要，词照留；创建不会晚于更新；大得离谱的也写得出日期', () => {
    for (const bad of ['2026-12-24', -1, 0, 1.5, 8.64e15 + 1, null, {}]) expect(times(load({ a: { ...old('foo', '甲', 5), added: bad, updated: bad } }), 'foo'), String(bad)).toEqual([5, 5]);
    expect(times(load({ a: { ...old('foo', '甲', 5), added: 9 } }), 'foo')).toEqual([5, 5]);
    expect(times(load({ a: { ...old('foo', '甲', 50), added: 9, updated: 7 } }), 'foo')).toEqual([7, 7]);
    expect(times(load({ a: { ...old('foo', '甲', 50), added: 3, updated: 99 } }), 'foo')).toEqual([3, 50]);
    for (const at of [0, Number.MAX_SAFE_INTEGER]) expect(() => buildGlossaryFile(load({ a: old('foo', '甲', at) }), 0, 'd')).not.toThrow();
  });

  it('导出带着两个时间，导入另一台原样保留；格式号不变；没动过的预置不带', () => {
    const [day, later] = [Date.parse('2026-12-24T03:00:00.000Z'), Date.parse('2026-12-25T03:00:00.000Z')];
    const s = add(add(emptyXGlossary(), 'foo', '甲', day), 'foo', '乙', later);
    const { text } = buildGlossaryFile(s, later, '2026-12-25');
    const { formatVersion, terms } = JSON.parse(text) as { formatVersion: number; terms: object[] };
    expect(formatVersion).toBe(1);
    expect(terms.filter((t) => 'created' in t || 'updated' in t)).toEqual([{ source: 'foo', target: '乙', to: 'zh', created: '2026-12-24T03:00:00.000Z', updated: '2026-12-25T03:00:00.000Z' }]);
    const { state } = read(emptyXGlossary(), text, later + 9e8);
    expect(times(load(state.items), 'foo')).toEqual([day, later]);
    // 之后在这边改：更新是改的那一刻
    expect(times(add(state, 'foo', '丙', later + 1e9), 'foo')).toEqual([day, later + 1e9]);
  });

  it('导入的在合并时算刚做的：盖得过以前的删除，时间仍是文件里的', () => {
    const file = JSON.stringify({ app: 'TubeMuse', terms: [{ source: 'foo', target: '甲', created: '1970-01-01T00:00:01Z', updated: '1970-01-01T00:00:02Z' }] });
    const cloud = removeTerm(add(emptyXGlossary(), 'foo', '甲', 1500), 'foo', 'zh', 5000);
    expect(times(merge(read(emptyXGlossary(), file).state, cloud), 'foo')).toEqual([1000, 2000]);
  });

  it('导入到已有的词：创建取两边最早；译法一样时只改创建，不算改过；0.1.0.128 的文件（added）也认', () => {
    const at = (created: string, more = {}) => JSON.stringify({ app: 'TubeMuse', terms: [{ source: 'foo', target: '甲', ...more, created }] });
    const mine = add(emptyXGlossary(), 'foo', '甲', 3000);
    const early = read(mine, at('1970-01-01T00:00:01Z'));
    expect(early).toMatchObject({ added: 0, changed: 0, same: 1, dated: 1 });
    expect([times(early.state, 'foo'), early.state.items[key]?.at]).toEqual([[1000, 3000], 3000]);
    expect(read(early.state, at('1970-01-01T00:00:02Z'))).toMatchObject({ same: 1, dated: 0, state: { items: early.state.items } });
    expect(times(read(mine, at('1970-01-01T00:00:01Z', { target: '乙', updated: '1970-01-01T00:00:04Z' })).state, 'foo')).toEqual([1000, 4000]);
    expect(times(read(mine, JSON.stringify([{ source: 'foo', target: '乙' }])).state, 'foo')).toEqual([3000, 9000]);
    expect(times(read(emptyXGlossary(), '[{"source":"foo","target":"甲","added":"1970-01-01T00:00:01Z"}]').state, 'foo')).toEqual([1000, 9000]);
  });

  it('文件里的时间不对（没写时区、只有日子、在将来、不是字）：当没写，两个都算现在', () => {
    const now = Date.parse('2026-12-26T00:00:00Z');
    for (const bad of ['2026-12-24', '2026-12-24T03:00:00', '2999-01-01T00:00:00Z', '2026-13-45T00:00:00Z', 'x', 5, null]) {
      expect(times(read(emptyXGlossary(), JSON.stringify([{ source: 'foo', target: '甲', created: bad, updated: bad }]), now).state, 'foo'), String(bad)).toEqual([now, now]);
    }
  });

  it('合并：内容听改得晚的，创建取最早的，更新跟着内容；隔着删除也一样', () => {
    const [a, b] = [add(emptyXGlossary(), 'foo', '甲', 1000), add(emptyXGlossary(), 'foo', '乙', 2000)];
    const m = merge(a, b);
    expect([targetOf(m, 'foo'), times(m, 'foo')]).toEqual(['乙', [1000, 2000]]);
    // 晚的那份是旧版本写的，没有创建时间；两份都是旧的
    expect(times(merge(a, load({ a: old('foo', '丙', 3000) })), 'foo')).toEqual([1000, 3000]);
    expect(times(merge(load({ a: old('foo', '甲', 1000) }), load({ a: old('foo', '丙', 3000) })), 'foo')).toEqual([1000, 3000]);
    const gone = removeTerm(emptyXGlossary(), 'foo', 'zh', 2000);
    const dropped = merge(a, gone);
    expect(times(dropped, 'foo')).toEqual([undefined, undefined]);
    expect(times(merge(dropped, load({ a: old('foo', '丁', 4000) })), 'foo')).toEqual([1000, 4000]);
    // 同一刻改的：译法和以前的规则挑的一样
    expect(targetOf(merge(add(a, 'foo', '乙', 5000), add(b, 'foo', '甲', 5000)), 'foo')).toBe('甲' > '乙' ? '甲' : '乙');
  });

  it('和 0.1.0.128 的电脑同步：创建改早了它也收得下，不会你写一遍我写一遍', () => {
    /** 0.1.0.128 的合并：at 一样时按整条 JSON 挑大的，听的那份没有创建时间才补 */
    const v128 = (a: XGlossaryState['items'][string], b: XGlossaryState['items'][string]) => {
      const [x, y] = [a, b].map(({ updated: _, ...r }) => r) as [typeof a, typeof b];
      const [win, lose] = (x.at !== y.at ? x.at > y.at : JSON.stringify(x) >= JSON.stringify(y)) ? [x, y] : [y, x];
      return win.added === undefined && lose.added !== undefined ? { ...win, added: lose.added } : win;
    };
    let mine = add(emptyXGlossary(), 'foo', '甲', 1000);
    let theirs = add(emptyXGlossary(), 'foo', '乙', 3000).items[key]!;
    let cloud = theirs;
    let writes = 0;
    for (let i = 0; i < 6; i++) {
      mine = { rev: 0, items: mergeGlossary(mine.items, { [key]: cloud }) };
      for (const r of Object.values(planSync(mine.items, { 'xg:x': cloud }).set)) [cloud, writes] = [r, writes + 1];
      theirs = v128(theirs, cloud);
      const { updated: _, ...seen } = cloud;
      if (JSON.stringify(seen) !== JSON.stringify(theirs)) [cloud, writes] = [theirs, writes + 1];
    }
    expect(times(mine, 'foo')).toEqual([1000, 3000]);
    expect([theirs.added, writes]).toEqual([1000, 1]);
  });

  it('同步存储快满时：时间不和词抢地方，只有时间没写上去不算没同步，也不会反复写', () => {
    const items: XGlossaryState['items'] = {};
    for (let i = 0; i < X_GLOSSARY.maxTerms - 1; i++) {
      const source = `${'长'.repeat(24)}${i}`;
      items[termKey(source, 'zh')] = { ...old(source, '译'.repeat(24), 1_766_000_000_000 + i), added: 1_766_000_000_000 };
    }
    const bare = planSync(strip(items), {});
    expect(bare.left).toBe(0);
    /** 云上已经有全部的词（没有时间），另有一条认不出来的把地方占得只剩 free 字节 */
    const size = (k: string, v: unknown) => k.length + new TextEncoder().encode(JSON.stringify(v)).length;
    const full = (free: number): Record<string, unknown> => {
      const used = Object.entries(bare.set).reduce((n, [k, v]) => n + size(k, v), 0) + size('xg:pad', { pad: '' });
      return { ...bare.set, 'xg:pad': { pad: 'x'.repeat(X_GLOSSARY.syncMaxBytes - used - free) } };
    };
    // 只够补上两条的创建时间：别的先不补，也不说没同步
    const day = ',"added":1766000000000'.length;
    const cloud = full(day * 2 + 5);
    const plan = planSync(items, cloud);
    expect([Object.keys(plan.set).length, plan.left]).toEqual([2, 0]);
    const next = { ...cloud, ...plan.set };
    expect(mergeGlossary(items, readSyncItems(next))).toEqual(items);
    expect(planSync(items, next)).toEqual({ set: {}, remove: [], left: 0 });
    // 新词带着时间放不下：不带时间写上去；连词都放不下才算没同步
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
