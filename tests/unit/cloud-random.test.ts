// 跨浏览器同步（DECISIONS §146）：术语表、收听记录、找片三类合并的规矩各不相同，各用真的（或仿真的）操作随机乱来：
// 三个浏览器（其中一个的钟快十分钟）离线各改各的、随机两两同步，最后都要一样，而且停得下来、不会互相写个没完。
import { expect, it } from 'vitest';
import { docText, emptyDoc, mergeDocs, type CloudDoc } from '../../src/core/cloud-merge';
import { capture, collectionOf, project, type CloudCollectionId, type CloudParts } from '../../src/core/cloud-records';
import { emptyEmailState, applyEmailOp } from '../../src/core/email';
import { canonicalJson } from '../../src/core/text';
import type { FactorKey } from '../../src/core/types';
import { emptyXGlossary, removeTerm, restoreSeeds, setTerm } from '../../src/core/x-glossary';
import { defaultRankingModel } from '../../src/services/repo';

type Rnd = (n: number) => number;
interface B {
  dev: string;
  doc: CloudDoc;
  parts: CloudParts;
  on: boolean;
}

function run(id: CloudCollectionId, init: () => CloudParts, op: (p: CloudParts, r: Rnd, now: number) => CloudParts): void {
  const c = collectionOf(id)!;
  const note = (b: B, now: number): boolean => {
    const wrote = capture(c, b.doc, b.parts, b.dev, now, !b.on);
    b.on = true;
    return wrote;
  };
  const pull = (b: B, others: B[], now: number): void => {
    note(b, now);
    for (const o of others) b.doc = mergeDocs(b.doc, structuredClone(o.doc));
    const p = project(c, b.doc, b.parts);
    if (p.changed) b.parts = { ...b.parts, ...p.parts };
  };
  for (let seed = 1; seed <= 80; seed++) {
    let a = seed * 7919;
    const r: Rnd = (n) => ((a = (a * 1103515245 + 12345) & 0x7fffffff), Math.floor((a / 0x7fffffff) * n) % n);
    const all = ['A', 'B', 'C'].map((dev): B => ({ dev, doc: emptyDoc(), parts: init(), on: false }));
    let now = 1_760_000_000_000;
    for (let step = 0; step < 40; step++) {
      now += r(5000);
      const b = all[r(3)]!;
      if (r(3)) b.parts = op(structuredClone(b.parts), r, now + (b.dev === 'C' ? 600_000 : 0));
      else pull(b, [all[r(3)]!].filter((x) => x !== b), now);
    }
    for (let i = 0; i < 3; i++) for (const b of all) pull(b, all.filter((x) => x !== b), now + 1);
    const text = (b: B): string => canonicalJson(Object.fromEntries(c.extract(b.parts)));
    for (const b of all) {
      expect(docText(b.doc)).toBe(docText(all[0]!.doc));
      expect(text(b)).toBe(text(all[0]!));
      expect(note(b, now + 5)).toBe(false);
    }
  }
}

it('文章的收藏：收藏、后来补上分数、加减标签、改标签名、移出、撤销', () => {
  run('articles', () => ({ emailSaved: emptyEmailState() }), (p, r, now) => {
    const s = p.emailSaved!;
    const n = 1 + r(3);
    const id = `hn-${n}`;
    const article = { id, hnId: String(n), title: `Story ${n}`, url: `https://example.com/${n}`, site: 'example.com', points: r(3), ...(r(2) ? { titleZh: `故事 ${n}` } : {}) };
    const k = r(6);
    if (k < 2) return { emailSaved: applyEmailOp(s, { op: 'save', article, ...(r(2) ? { score: { score: r(11), reason: `理由 ${r(3)}` } } : {}), tags: [`t${r(3)}`] }, now).state };
    if (k === 2) return { emailSaved: applyEmailOp(s, { op: 'remove', id }, now).state };
    if (k === 3) return { emailSaved: applyEmailOp(s, { op: 'tags', id, add: [`t${r(3)}`], remove: [`t${r(3)}`] }, now).state };
    if (k === 4) return { emailSaved: applyEmailOp(s, { op: 'renameTag', from: `t${r(3)}`, to: `t${r(3)}` }, now).state };
    return { emailSaved: applyEmailOp(s, { op: 'restore', item: { ...article, savedAt: now - r(1000), tags: [] } }, now).state };
  });
});

it('术语表：加、改、删、恢复预置', () => {
  const words = ['LLM', 'agent', 'zeta', 'yota'];
  run('glossary', () => ({ xGlossary: emptyXGlossary() }), (p, r, now) => {
    const s = p.xGlossary!;
    const w = words[r(4)]!;
    const k = r(5);
    if (k === 3) return { xGlossary: removeTerm(s, w, 'zh', now) };
    if (k === 4) return { xGlossary: restoreSeeds(s, now) };
    const x = setTerm(s, { source: w, target: `译${r(4)}`, to: 'zh' }, now);
    return 'state' in x ? { xGlossary: x.state } : p;
  });
});

it('收听记录：接着听、按天累计、清掉一集', () => {
  const cents = (n: number): number => Math.round(n * 100) / 100;
  run('listens', () => ({ xyzListens: {} }), (p, r, now) => {
    const log = p.xyzListens!;
    const eid = `e${r(3)}`;
    if (!r(8)) {
      delete log[eid];
      return p;
    }
    const old = log[eid] ?? { eid, title: 't', podcastTitle: 'p', duration: 100, intervals: [], playSec: 0, days: {}, sessions: {}, firstAt: now, lastAt: now, lastPos: 0 };
    const sec = r(1000) / 100;
    const at = r(90);
    const day = `2026-12-${20 + r(3)}`;
    log[eid] = { ...old, playSec: cents(old.playSec + sec), days: { ...old.days, [day]: cents((old.days[day] ?? 0) + sec) }, intervals: [[at, at + sec]], lastAt: now, lastPos: at };
    return p;
  });
});

it('找片：评分、频道偏好、排序权重、纠正', () => {
  run('find', () => ({ ratings: {}, adjustments: [], corrections: [], rankingModel: defaultRankingModel() }), (p, r, now) => {
    const m = p.rankingModel!;
    const id = `v${r(3)}`;
    const k = r(5);
    if (k < 2) p.ratings![id] = { videoId: id, rating: 1 + r(10), searchId: 's', utterance: 'u', at: now, attribution: 'normal' as never, video: { title: id, channelId: 'c', channelTitle: 'c' } };
    else if (k === 2) {
      const old = m.channelPrefs[id] ?? { title: id, value: 0, ratings: 0 };
      m.channelPrefs[id] = { ...old, value: Math.round(Math.max(-1, Math.min(1, old.value + (r(9) - 4) / 10)) * 1000) / 1000, ratings: old.ratings + 1 };
    } else if (k === 3) {
      const keys = Object.keys(m.weights) as FactorKey[];
      m.weights[keys[r(keys.length)]!] += 0.05;
      const sum = keys.reduce((n, f) => n + m.weights[f], 0);
      for (const f of keys) m.weights[f] = Math.round((m.weights[f] / sum) * 1000) / 1000;
    } else if (p.corrections!.length && r(2)) p.corrections!.pop();
    else p.corrections!.unshift({ id: `x${r(1e9)}`, at: now, utterance: 'u', note: '', active: true });
    return p;
  });
});
