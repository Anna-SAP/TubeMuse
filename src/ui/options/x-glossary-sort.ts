// 设置页术语表怎么排（2026-12-28 新增，用户要求，见 DECISIONS §151）：只排眼前这张表，拿一份副本排。
// 不进存储，也不动 effectiveTerms 给出的次序——匹配、导出用的还是那一份。

import type { XTerm } from '../../core/x-glossary';

/** by：按原文词，还是按更新时间；desc = Z 到 A、新的在前 */
export interface XGlossarySort {
  by: 'source' | 'updated';
  desc: boolean;
}

/** 每次打开都从原文词 A–Z 开始 */
export const DEFAULT_SORT: XGlossarySort = { by: 'source', desc: false };

/** 点了一下列名：正按它排就倒过来；换成按它排时，原文词先 A–Z，时间先看最近改的 */
export const nextSort = (now: XGlossarySort, by: XGlossarySort['by']): XGlossarySort => (now.by === by ? { by, desc: !now.desc } : { by, desc: by === 'updated' });

const byWord = (a: XTerm, b: XTerm): number => a.source.localeCompare(b.source, 'en', { sensitivity: 'base' });

/**
 * 排好的一份新数组。没动过的预置（没有时间）不管按什么排、朝哪个方向，都在最后；时间一样的按原文词 A–Z。
 * 比不出先后的保持传进来时的次序
 */
export function sortTerms(terms: readonly XTerm[], { by, desc }: XGlossarySort): XTerm[] {
  const turn = desc ? -1 : 1;
  return [...terms].sort((a, b) => {
    const last = Number(a.updated === undefined) - Number(b.updated === undefined);
    if (last) return last;
    if (by === 'source') return turn * byWord(a, b);
    return turn * ((a.updated ?? 0) - (b.updated ?? 0)) || byWord(a, b);
  });
}

/**
 * 你正在改表里的字时用：已经在眼前的几行（shown，照显示的先后）不挪地方，新来的插在排好的次序里它前面那一条的后面。
 * keyOf 认的是行：改了原文词还是同一行。不然按更新时间排着时，改完一格那一行马上跑掉，下面的行跟着错位
 */
export function keepPlaces<K>(sorted: readonly XTerm[], shown: readonly K[], keyOf: (t: XTerm) => K): XTerm[] {
  const place = new Map(shown.map((key, i) => [key, i]));
  const at = (t: XTerm): number => place.get(keyOf(t)) ?? -1;
  const out = sorted.filter((t) => at(t) >= 0).sort((a, b) => at(a) - at(b));
  sorted.forEach((t, i) => {
    if (at(t) < 0) out.splice(i ? out.indexOf(sorted[i - 1]!) + 1 : 0, 0, t);
  });
  return out;
}
