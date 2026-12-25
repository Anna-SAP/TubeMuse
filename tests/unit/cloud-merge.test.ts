import { describe, expect, it } from 'vitest';
import { docText, dropCell, emptyDoc, mergeDocs, parseDoc, rekeyDoc, writeCell, type CloudDoc } from '../../src/core/cloud-merge';

const values = (doc: CloudDoc, key: string): unknown[] => (doc.cells[key] ?? []).map((w) => w.v);
const copy = (doc: CloudDoc): CloudDoc => structuredClone(doc);

/** 固定种子的随机数：跑出来每次都一样 */
function rng(seed: number): (n: number) => number {
  let a = seed;
  return (n) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}

describe('合并：先后与同时', () => {
  it('看着旧的改成新的：旧的被替掉，和两边的钟快慢没有关系', () => {
    const a = emptyDoc();
    writeCell(a, 'k', '旧', 'A', 9_000_000);
    const b = mergeDocs(emptyDoc(), a);
    // B 的钟慢得多
    writeCell(b, 'k', '新', 'B', 5);
    expect(values(mergeDocs(a, b), 'k')).toEqual(['新']);
    expect(values(mergeDocs(b, a), 'k')).toEqual(['新']);
  });

  it('两边都离线、各改各的：两份都在，晚写的在前', () => {
    const base = emptyDoc();
    writeCell(base, 'k', '原来', 'A', 1);
    const [a, b] = [copy(base), copy(base)];
    writeCell(a, 'k', 'A 改的', 'A', 10);
    writeCell(b, 'k', 'B 改的', 'B', 20);
    expect(values(mergeDocs(a, b), 'k')).toEqual(['B 改的', 'A 改的']);
    // 挑一份也是一次写入：两份都替掉
    const settled = mergeDocs(a, b);
    writeCell(settled, 'k', 'A 改的', 'A', 30);
    expect(values(mergeDocs(settled, mergeDocs(b, a)), 'k')).toEqual(['A 改的']);
  });

  it('删掉的留记号：拿着旧数据回来的浏览器不会让它活过来', () => {
    const a = emptyDoc();
    writeCell(a, 'k', '在', 'A', 1);
    const old = copy(a);
    writeCell(a, 'k', null, 'A', 2);
    expect(values(mergeDocs(old, a), 'k')).toEqual([null]);
    // 不留记号的去掉也一样：点早就见过了
    const c = copy(old);
    dropCell(c, 'k');
    expect(mergeDocs(old, c).cells).toEqual({});
  });

  it('随便怎么写、什么次序合、合几次，最后都一样（交换、结合、幂等）', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const r = rng(seed);
      const docs = ['A', 'B', 'C'].map(() => emptyDoc());
      for (let step = 0; step < 40; step++) {
        const i = r(3);
        const key = `k${r(4)}`;
        const op = r(5);
        if (op < 3) writeCell(docs[i]!, key, op === 2 ? null : `v${step}`, 'ABC'[i]!, r(50));
        else if (op === 3) dropCell(docs[i]!, key);
        else docs[i] = mergeDocs(docs[i]!, docs[r(3)]!);
      }
      const [a, b, c] = docs as [CloudDoc, CloudDoc, CloudDoc];
      const all = docText(mergeDocs(mergeDocs(a, b), c));
      expect(docText(mergeDocs(c, mergeDocs(b, a)))).toBe(all);
      expect(docText(mergeDocs(b, mergeDocs(c, mergeDocs(a, b))))).toBe(all);
      expect(docText(mergeDocs(mergeDocs(a, a), a))).toBe(docText(mergeDocs(a, emptyDoc())));
      expect(docText(parseDoc(JSON.parse(JSON.stringify(mergeDocs(mergeDocs(a, b), c))))!)).toBe(all);
    }
  });
});

describe('换浏览器编号', () => {
  it('同一个编号写出了两个不同的第 2 次：换号以后两份都在', () => {
    const a = emptyDoc();
    writeCell(a, 'k', '一', 'A', 1);
    const back = copy(a);
    writeCell(a, 'k', '云端已有的', 'A', 2);
    writeCell(a, 'only', '云端多出来的', 'A', 3);
    writeCell(back, 'k', '退回去以后写的', 'A', 9);
    // 不换号就会丢
    expect(values(mergeDocs(a, back), 'k')).toHaveLength(1);
    const fresh = rekeyDoc(back, 'A', 'A2', [a]);
    const all = mergeDocs(fresh, a);
    expect(values(all, 'k').sort()).toEqual(['云端已有的', '退回去以后写的'].sort());
    expect(values(all, 'only')).toEqual(['云端多出来的']);
    expect(parseDoc(JSON.parse(JSON.stringify(fresh)))).toBeDefined();
  });

  it('退回去、编号的次数还没追上云端：不换号会把新写的当成见过的丢掉，换号就不会', () => {
    const cloud = emptyDoc();
    for (let i = 1; i <= 5; i++) writeCell(cloud, `n${i}`, i, 'A', i);
    const back = emptyDoc();
    writeCell(back, 'n1', 1, 'A', 1);
    writeCell(back, '新的', '不能丢', 'A', 9);
    expect(mergeDocs(back, cloud).cells['新的']).toBeUndefined();
    const all = mergeDocs(rekeyDoc(back, 'A', 'B', [cloud]), cloud);
    expect(values(all, '新的')).toEqual(['不能丢']);
    expect(Object.keys(all.cells)).toHaveLength(6);
  });

  it('复制出来的两份从同一处分岔，后面大多碰巧一样：不一样的那几条两边都在', () => {
    const base = emptyDoc();
    for (let i = 1; i <= 5; i++) writeCell(base, `k${i}`, i, 'A', i);
    const [x, y] = [copy(base), copy(base)];
    for (let i = 6; i <= 12; i++) {
      writeCell(x, `k${i}`, i === 7 ? 'x 的' : i, 'A', i);
      writeCell(y, `k${i}`, i === 7 ? 'y 的' : i, 'A', i);
    }
    const all = mergeDocs(rekeyDoc(x, 'A', 'B', [x, y]), y);
    expect(values(all, 'k7').sort()).toEqual(['x 的', 'y 的']);
    expect(Object.keys(all.cells)).toHaveLength(12);
    expect(all.cells.k5).toHaveLength(1);
  });
});

describe('读云端的文件', () => {
  it('有一处不对就整份不要：只跳过坏的那格等于把它删掉', () => {
    const ok = emptyDoc();
    writeCell(ok, 'k', { a: 1 }, 'A', 1);
    const raw = (edit: (d: Record<string, any>) => void): unknown => {
      const d = JSON.parse(JSON.stringify(ok)) as Record<string, any>;
      edit(d);
      return d;
    };
    expect(parseDoc(raw(() => {}))).toEqual(ok);
    for (const bad of [null, 'x', [], {}, { ctx: {} }, raw((d) => (d.ctx.A = 0)), raw((d) => (d.ctx.A = '1')), raw((d) => (d.cells.k = [])), raw((d) => (d.cells.k = {})), raw((d) => (d.cells.k[0].d = ['A', 2])), raw((d) => (d.cells.k[0].d = ['B', 1])), raw((d) => delete d.cells.k[0].v), raw((d) => (d.cells.k[0].t = null))]) {
      expect(parseDoc(bad)).toBeUndefined();
    }
  });
});
