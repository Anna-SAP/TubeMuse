// 「历史学习包」列哪些、写什么（2027-01-02 新增，用户要求，见 DECISIONS §167）。纯函数。
//
// 没有另存一份清单：每一条都是当场从学习包的内容（studyPack:<视频 ID>）和目录（studyIndex）算出来的。
// 内容没了条目就没了；目录里有、内容还没下载到的照实写；存的时候缺哪一项就不写哪一项。

import { finishedPack, studyProgress, type StudyEntry, type StudyIndex, type StudyPack } from './study';

/** 一份学习包里列表要用的几项：内容有两三百 KB，读过就只留这些 */
export interface StudyBrief {
  title: string;
  channel: string;
  durationSec: number;
  createdAt: number;
  updatedAt: number;
  terms: number;
  phase: 'outline' | 'partial' | 'done';
  ok: number;
  total: number;
  /** 重新生成到一半，做完的上一份还留着 */
  redo: boolean;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

export function studyBrief(p: StudyPack): StudyBrief {
  const g = studyProgress(p);
  // 一段都没有的不算做完（和 finishedPack 一个判断）
  const phase = g.phase === 'done' && !p.chunks.length ? 'partial' : g.phase;
  return {
    title: text(p.title),
    channel: text(p.channel),
    durationSec: num(p.durationSec),
    createdAt: num(p.createdAt),
    updatedAt: num(p.updatedAt),
    terms: g.terms,
    phase,
    ok: g.ok,
    total: g.total,
    redo: phase !== 'done' && finishedPack(p) !== undefined,
  };
}

/**
 * 做完的那一份在哪：synced 云端也有；waiting 等着传；newer 别处有更新的一份、还没下载；paused 传过，但同步现在没开；
 * local 只在这个浏览器里
 */
export type StudyPlace = 'synced' | 'waiting' | 'newer' | 'paused' | 'local';

export interface StudyHistoryRow {
  videoId: string;
  /** 空的 = 当时没存下来 */
  title: string;
  channel: string;
  /** 0 = 不知道 */
  durationSec: number;
  createdAt: number;
  terms: number;
  /** 排序用：最近一次生成或更新 */
  at: number;
  /** elsewhere：目录同步过来了，内容还没下载到这个浏览器 */
  state: StudyBrief['phase'] | 'elsewhere';
  ok: number;
  total: number;
  redo: boolean;
  place?: StudyPlace;
}

export interface StudyCloud {
  /** 跨浏览器同步开着没有 */
  on: boolean;
  /** 已知在云端的各版（cloudDoc:study 的 packs） */
  packs: Readonly<Record<string, unknown>>;
}

function placeOf(e: StudyEntry | undefined, done: boolean, cloud: StudyCloud): StudyPlace {
  // 目录里没有它（生成到一半换过 Google 账号）、没做完过：都不同步
  if (!e || e.gone || (!e.rev && !done)) return 'local';
  if (!cloud.on) return [e.here, e.rev].some((rev) => rev !== undefined && cloud.packs[rev] !== undefined) ? 'paused' : 'local';
  if (!e.rev) return 'waiting';
  if (e.here !== e.rev) return 'newer';
  return cloud.packs[e.rev] !== undefined ? 'synced' : 'waiting';
}

/** 最近生成或更新的在前 */
export function studyHistory(index: StudyIndex, briefs: ReadonlyMap<string, StudyBrief>, cloud: StudyCloud): StudyHistoryRow[] {
  const rows: StudyHistoryRow[] = [];
  for (const videoId of new Set([...Object.keys(index), ...briefs.keys()])) {
    const e = index[videoId];
    const b = briefs.get(videoId);
    if (b) {
      // 别的浏览器删了、这里正要收走的，不再列；这里做到一半的留着
      if (e?.gone && b.phase === 'done') continue;
      const { phase, updatedAt, ...rest } = b;
      rows.push({ videoId, ...rest, at: updatedAt || b.createdAt || e?.at || 0, state: phase, place: placeOf(e, phase === 'done', cloud) });
    } else if (e?.rev && !e.gone && e.here !== e.rev) {
      const createdAt = e.createdAt ?? 0;
      rows.push({ videoId, title: e.title ?? '', channel: e.channel ?? '', durationSec: 0, createdAt, terms: e.terms ?? 0, at: createdAt, state: 'elsewhere', ok: 0, total: 0, redo: false });
    }
    // 目录说内容在这里、其实没有：不列。开着同步时，下一次同步会重新下载
  }
  return rows.sort((a, b) => b.at - a.at || (a.videoId < b.videoId ? -1 : 1));
}

const fold = (s: string): string => s.normalize('NFKC').toLowerCase();

/** 按标题、频道找：几个词都要有，不分大小写和全角半角 */
export function searchStudyHistory(rows: readonly StudyHistoryRow[], query: string): readonly StudyHistoryRow[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return rows;
  return rows.filter((r) => {
    const hay = fold(`${r.title}\n${r.channel}`);
    return words.every((w) => hay.includes(w));
  });
}
