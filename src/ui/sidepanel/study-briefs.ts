// 「历史学习包」要的几项（DECISIONS §167）：第一次打开时把本机的学习包挨个读一遍，每份只留标题、时长、词数这几项；
// 之后跟着存储的变化改（生成、删除、同步进来的都会触发），不再重读。只在内存里，关掉侧边栏就没了——不是另一份清单。

import { useEffect, useMemo, useState } from 'preact/hooks';
import { STUDY } from '../../config/defaults';
import { readPack } from '../../core/study';
import { studyBrief, studyHistory, type StudyBrief, type StudyHistoryRow } from '../../core/study-history';
import type { AppError } from '../../services/errors';
import { cloudDocStore, STUDY_PACK, stores, studyPackStore } from '../../services/repo';
import { appCtx, asAppError, useStore } from '../shared/app';

const briefs = new Map<string, StudyBrief>();
/** 读的过程中变过的：以变化为准，读到的旧内容不要 */
const changed = new Set<string>();
const listeners = new Set<() => void>();
let phase: 'idle' | 'reading' | 'ready' = 'idle';
let problem: AppError | undefined;
let listening = false;

const emit = (): void => {
  for (const l of listeners) l();
};

function keep(videoId: string, raw: unknown): void {
  const pack = readPack(raw, videoId);
  if (pack) briefs.set(videoId, studyBrief(pack));
  else briefs.delete(videoId);
}

function onChanged(changes: Record<string, chrome.storage.StorageChange>, area: string): void {
  if (area !== 'local') return;
  const keys = Object.keys(changes);
  const packs = keys.filter((k) => k.startsWith(STUDY_PACK));
  for (const k of packs) {
    const id = k.slice(STUDY_PACK.length);
    changed.add(id);
    keep(id, changes[k]!.newValue);
  }
  // 有的浏览器整个清空时不说清了哪些
  if (!keys.length) void readAll();
  else if (packs.length) emit();
}

async function readAll(): Promise<void> {
  if (phase === 'reading') return;
  phase = 'reading';
  problem = undefined;
  changed.clear();
  briefs.clear();
  try {
    const { kv } = appCtx();
    const index = await stores.studyIndex.read(kv);
    const ids = (await kv.keys()).filter((k) => k.startsWith(STUDY_PACK)).map((k) => k.slice(STUDY_PACK.length));
    // 最近的先读，先显示
    ids.sort((a, b) => (index[b]?.at ?? 0) - (index[a]?.at ?? 0));
    for (let i = 0; i < ids.length; i += STUDY.historyReads) {
      await Promise.all(
        ids.slice(i, i + STUDY.historyReads).map(async (id) => {
          const pack = await studyPackStore(id).read(kv);
          if (!changed.has(id)) keep(id, pack);
        }),
      );
      emit();
    }
    phase = 'ready';
  } catch (e) {
    problem = await asAppError(e);
    phase = 'idle';
  }
  emit();
}

const studyDoc = cloudDocStore('study');

/** 历史里的全部条目。ready 为 false 时还没读完，条目可能不全 */
export function useStudyHistory(): { rows: StudyHistoryRow[]; ready: boolean; cloudOn: boolean; problem: AppError | undefined } {
  const index = useStore(stores.studyIndex);
  const cloud = useStore(stores.cloudSync);
  const doc = useStore(studyDoc);
  const [tick, bump] = useState(0);
  useEffect(() => {
    const l = () => bump((n) => n + 1);
    listeners.add(l);
    if (!listening) {
      listening = true;
      chrome.storage.onChanged.addListener(onChanged);
    }
    if (phase === 'idle') void readAll();
    return () => void listeners.delete(l);
  }, []);
  const ready = phase === 'ready' && !!index && !!cloud && !!doc;
  const cloudOn = cloud?.enabled === true;
  const rows = useMemo(() => {
    if (!index || !cloud || !doc) return [];
    const all = studyHistory(index, briefs, { on: cloudOn, packs: doc.packs ?? {} });
    // 还没读完时分不清"没下载到"和"还没读到"：先不列
    return ready ? all : all.filter((r) => r.state !== 'elsewhere');
  }, [index, cloud, doc, tick, ready]);
  return { rows, ready, cloudOn, problem };
}
