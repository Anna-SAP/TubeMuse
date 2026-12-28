// 设置页术语表的排序（DECISIONS §151）：排的是副本，默认就是原来的次序，没有时间的总在最后。
import { describe, expect, it } from 'vitest';
import { X_GLOSSARY } from '../../src/config/defaults';
import { effectiveTerms, emptyXGlossary, setTerm, termFinder, termKey, type XGlossaryState, type XTerm } from '../../src/core/x-glossary';
import { DEFAULT_SORT, keepPlaces, nextSort, sortTerms, type XGlossarySort } from '../../src/ui/options/x-glossary-sort';

const NOW = 1_790_000_000_000;
const words = (terms: readonly XTerm[]): string[] => terms.map((t) => t.source);
const by = (key: XGlossarySort['by'], desc: boolean): XGlossarySort => ({ by: key, desc });
/** 按给的先后、各隔一小时存下 */
function table(...list: [source: string, target: string][]): XGlossaryState {
  let state = emptyXGlossary();
  list.forEach(([source, target], i) => {
    const r = setTerm(state, { source, target, to: 'zh' }, NOW + i * 3_600_000);
    if ('problem' in r) throw new Error(r.problem);
    state = r.state;
  });
  return state;
}

describe('点列名', () => {
  it('打开时是原文词 A–Z；再点一次倒过来；换到时间先看最近改的，换回原文词又从 A 开始', () => {
    expect(DEFAULT_SORT).toEqual(by('source', false));
    const seen = [DEFAULT_SORT];
    for (const key of ['source', 'source', 'updated', 'updated', 'updated', 'source'] as const) seen.push(nextSort(seen.at(-1)!, key));
    expect(seen.slice(1)).toEqual([by('source', true), by('source', false), by('updated', true), by('updated', false), by('updated', true), by('source', false)]);
  });
});

describe('排序', () => {
  const state = table(['zebra', '斑马'], ['Moat', '护城河'], ['LLM', '大模型'], ['alpha', '阿尔法']);
  const terms = effectiveTerms(state, 'zh');
  const mine = 4;

  it('默认：你加的、改过的和 effectiveTerms 给的次序一样，后面是预置的', () => {
    const out = sortTerms(terms, DEFAULT_SORT);
    expect(words(out).slice(0, mine)).toEqual(['alpha', 'LLM', 'Moat', 'zebra']);
    expect(words(out).slice(0, mine)).toEqual(words(terms).slice(0, mine));
    expect(out.slice(mine).every((t) => t.origin === 'seed')).toBe(true);
    expect(words(out).slice(mine, mine + 3)).toEqual(['agent', 'agentic', 'AI agent']);
  });

  it('原文词 Z–A：两段各自倒过来，预置的还在后面', () => {
    const out = words(sortTerms(terms, by('source', true)));
    expect(out.slice(0, mine)).toEqual(['zebra', 'Moat', 'LLM', 'alpha']);
    expect(out.slice(-3)).toEqual(['AI agent', 'agentic', 'agent']);
  });

  it('按更新时间：两个方向没有时间的都在最后，它们之间都是 A–Z', () => {
    const newest = sortTerms(terms, by('updated', true));
    const oldest = sortTerms(terms, by('updated', false));
    expect(words(newest).slice(0, mine)).toEqual(['alpha', 'LLM', 'Moat', 'zebra']);
    expect(words(oldest).slice(0, mine)).toEqual(['zebra', 'Moat', 'LLM', 'alpha']);
    for (const out of [newest, oldest]) expect(words(out).slice(mine)).toEqual(words(sortTerms(terms, DEFAULT_SORT)).slice(mine));
  });

  it('看的是更新时间不是创建时间；以前的版本存的只有 at，就用它；时间一样的按 A–Z', () => {
    const at = (h: number): number => NOW + h * 3_600_000;
    const old: XGlossaryState = {
      rev: 1,
      items: {
        'ja|b': { source: 'bb', to: 'ja', state: 'set', target: '乙', at: at(5), added: at(0) },
        'ja|a': { source: 'aa', to: 'ja', state: 'set', target: '甲', at: at(5) },
        // 导入的：at 是导入那一刻，更新时间另记着
        'ja|c': { source: 'cc', to: 'ja', state: 'set', target: '丙', at: at(9), added: at(1), updated: at(2) },
        'ja|d': { source: 'dd', to: 'ja', state: 'set', target: '丁', at: at(3) },
      },
    };
    const list = effectiveTerms(old, 'ja');
    expect(words(sortTerms(list, by('updated', true)))).toEqual(['aa', 'bb', 'dd', 'cc']);
    expect(words(sortTerms(list, by('updated', false)))).toEqual(['cc', 'dd', 'aa', 'bb']);
  });

  it('一条都不多不少，不动传进来的数组；找词还是长的优先，和怎么排无关', () => {
    const before = words(terms);
    const text = 'prompt engineering for LLM agents';
    const hits = termFinder(terms)!(text);
    for (const key of ['source', 'updated'] as const) {
      for (const desc of [true, false]) {
        const out = sortTerms(terms, by(key, desc));
        expect([...words(out)].sort()).toEqual([...before].sort());
        expect(termFinder(out)!(text)).toEqual(hits);
      }
    }
    expect(words(terms)).toEqual(before);
    expect(hits[0]!.source).toBe('prompt engineering');
    expect(sortTerms([], DEFAULT_SORT)).toEqual([]);
    expect(terms.length).toBe(X_GLOSSARY.seeds.length + mine - 1);
  });
});

describe('正在表里改字时', () => {
  const key = (t: XTerm): string => termKey(t.source, 'zh');
  const newest = (state: XGlossaryState): XTerm[] => sortTerms(effectiveTerms(state, 'zh'), by('updated', true)).filter((t) => t.origin !== 'seed');
  const state = table(['aa', '甲'], ['bb', '乙'], ['cc', '丙']);
  const shown = newest(state).map(key);

  it('改过的那一行留在原处；没动的、删掉的不影响', () => {
    const edited = setTerm(state, { source: 'aa', target: '甲甲', to: 'zh', was: 'aa' }, NOW + 9e7) as { state: XGlossaryState };
    expect(words(newest(edited.state))).toEqual(['aa', 'cc', 'bb']);
    const out = keepPlaces(newest(edited.state), shown, key);
    expect(words(out)).toEqual(['cc', 'bb', 'aa']);
    expect(out[2]!.target).toBe('甲甲');
    expect(words(keepPlaces(newest(state).slice(1), shown, key))).toEqual(['bb', 'aa']);
  });

  it('新来的（同步来的、改了原文词的）插在排好的次序里它前面那一条的后面', () => {
    const more = table(['aa', '甲'], ['b2', '乙二'], ['bb', '乙'], ['cc', '丙'], ['dd', '丁'], ['ee', '戊']);
    expect(words(newest(more))).toEqual(['ee', 'dd', 'cc', 'bb', 'b2', 'aa']);
    expect(words(keepPlaces(newest(more), shown, key))).toEqual(['ee', 'dd', 'cc', 'bb', 'b2', 'aa']);
    // 眼前的次序和排好的不一样时，留着眼前的
    expect(words(keepPlaces(newest(more), ['aa', 'cc', 'bb'].map((w) => termKey(w, 'zh')), key))).toEqual(['ee', 'dd', 'aa', 'cc', 'bb', 'b2']);
    // 换了语言：没有一条认得，就是排好的次序
    expect(words(keepPlaces(newest(more), ['ja|aa'], key))).toEqual(words(newest(more)));
  });
});
