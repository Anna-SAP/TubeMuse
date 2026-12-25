// 跨浏览器同步的合并算法（2026-12-26 新增，用户要求，见 DECISIONS §146）。纯逻辑：不知道存的是什么记录，也不碰存储和网络。
//
// 一份文档是许多"格子"：键 → 这一格现在的写入。每次写入带一个点（哪个浏览器的第几次写入）；文档另记 ctx：各个浏览器的写入看到第几次了。
// 靠这两样分得清"先后"和"同时"：
//   - 你看着 A 改成 B：B 写下时 A 的点已经在 ctx 里，合并时 A 被替掉。和两边的钟准不准没有关系。
//   - 两边都离线、各改各的：谁都没见过谁，两份都留着（一格里有两个写入），由上一层决定先用哪份、要不要请你挑，不会悄悄丢一份。
//   - 删掉的写成 null，留着这个记号：很久没联网的浏览器带着旧的那条回来时，它的点早在 ctx 里，活不过来。
// 合并与先后次序无关、重复合并没有副作用（交换、结合、幂等），所以各浏览器只写自己的文件、读别人的文件，不用锁，最后都一样。

import { canonicalJson } from './text';

/** 一次写入。d = [哪个浏览器, 它的第几次写入]；t 只在两份"同时"的写入里挑先用哪份时看 */
export interface CloudWrite {
  v: unknown;
  d: [string, number];
  t: number;
}

export interface CloudDoc {
  ctx: Record<string, number>;
  cells: Record<string, CloudWrite[]>;
}

export const emptyDoc = (): CloudDoc => ({ ctx: {}, cells: {} });

const seen = (ctx: CloudDoc['ctx'], [dev, n]: CloudWrite['d']): boolean => (ctx[dev] ?? 0) >= n;
const sameDot = (a: CloudWrite, b: CloudWrite): boolean => a.d[0] === b.d[0] && a.d[1] === b.d[1];

/** 一格里的次序：晚写的在前；时间一样按点排。各个浏览器排出来都一样 */
const order = (a: CloudWrite, b: CloudWrite): number => b.t - a.t || (a.d[0] === b.d[0] ? b.d[1] - a.d[1] : a.d[0] < b.d[0] ? -1 : 1);

/** 写一格：替掉这份文档里看得见的全部写入（包括并列的几份，所以"挑一份"也是写一次） */
export function writeCell(doc: CloudDoc, key: string, v: unknown, dev: string, t: number): void {
  const old = doc.cells[key] ?? [];
  const n = (doc.ctx[dev] ?? 0) + 1;
  doc.ctx[dev] = n;
  doc.cells[key] = [{ v, d: [dev, n], t: Math.max(t, ...old.map((w) => w.t + 1)) }];
}

/** 去掉一格、不留记号：见过的都不要了，没见过的（别处同时写的）合并时照样进来 */
export function dropCell(doc: CloudDoc, key: string): void {
  delete doc.cells[key];
}

export function mergeDocs(a: CloudDoc, b: CloudDoc): CloudDoc {
  const cells: CloudDoc['cells'] = {};
  for (const key of new Set([...Object.keys(a.cells), ...Object.keys(b.cells)])) {
    const x = a.cells[key] ?? [];
    const y = b.cells[key] ?? [];
    const kept = [...x.filter((w) => y.some((o) => sameDot(o, w)) || !seen(b.ctx, w.d)), ...y.filter((w) => !x.some((o) => sameDot(o, w)) && !seen(a.ctx, w.d))];
    if (kept.length) cells[key] = kept.sort(order);
  }
  const ctx = { ...a.ctx };
  for (const [dev, n] of Object.entries(b.ctx)) ctx[dev] = Math.max(ctx[dev] ?? 0, n);
  return { ctx, cells };
}

/**
 * 换一个浏览器编号：本机存储被退回到旧的一份（还原了备份），或整个用户目录被复制成两份时，同一个编号会写出两个不同的"第 n 次"，合并就会丢东西。
 * files = 云端用这个旧编号写的几份。从头数起，本机和它们都一模一样的那一段照旧；从第一处对不上开始，本机的都当成新编号刚写的，
 * 云端的也都当成没见过——宁可多出几处要你挑的，不丢
 */
export function rekeyDoc(doc: CloudDoc, from: string, to: string, files: readonly CloudDoc[]): CloudDoc {
  const dots = (d: CloudDoc): Map<number, string> =>
    new Map(Object.entries(d.cells).flatMap(([key, writes]) => writes.filter((w) => w.d[0] === from).map((w): [number, string] => [w.d[1], canonicalJson([key, w.v])])));
  const mine = dots(doc);
  let same = Math.min(doc.ctx[from] ?? 0, ...files.map((f) => f.ctx[from] ?? 0));
  if (!files.length) same = 0;
  for (const theirs of files.map(dots)) for (const n of new Set([...mine.keys(), ...theirs.keys()])) if (mine.get(n) !== theirs.get(n)) same = Math.min(same, n - 1);
  const out: CloudDoc = { ctx: { ...doc.ctx }, cells: {} };
  delete out.ctx[from];
  if (same) out.ctx[from] = same;
  let n = out.ctx[to] ?? 0;
  for (const [key, writes] of Object.entries(doc.cells)) {
    out.cells[key] = writes.map((w): CloudWrite => (w.d[0] !== from || w.d[1] <= same ? w : { ...w, d: [to, ++n] })).sort(order);
  }
  if (n) out.ctx[to] = n;
  return out;
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const isCount = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;

/**
 * 从云端读来的一份。有一处不对就整份不要（返回 undefined）：只跳过坏的那几格的话，ctx 会说"见过了"，合并时等于把它们删掉
 */
export function parseDoc(raw: unknown): CloudDoc | undefined {
  if (!isObj(raw) || !isObj(raw.ctx) || !isObj(raw.cells)) return undefined;
  const doc = emptyDoc();
  for (const [dev, n] of Object.entries(raw.ctx)) {
    if (!isCount(n) || dev === '__proto__') return undefined;
    doc.ctx[dev] = n;
  }
  for (const [key, writes] of Object.entries(raw.cells)) {
    if (!Array.isArray(writes) || !writes.length || key === '__proto__') return undefined;
    const out: CloudWrite[] = [];
    for (const w of writes as unknown[]) {
      if (!isObj(w) || !('v' in w) || typeof w.t !== 'number' || !Number.isFinite(w.t) || !Array.isArray(w.d) || w.d.length !== 2) return undefined;
      const [dev, n] = w.d as unknown[];
      if (typeof dev !== 'string' || !isCount(n) || !seen(doc.ctx, [dev, n])) return undefined;
      out.push({ v: w.v, d: [dev, n], t: w.t });
    }
    doc.cells[key] = out.sort(order);
  }
  return doc;
}

/** 两份文档是不是一样，就比这段文字（键排过序） */
export const docText = (doc: CloudDoc): string => canonicalJson(doc);
