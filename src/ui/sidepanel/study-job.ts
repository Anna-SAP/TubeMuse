// "生成学习包"的任务（DECISIONS §164）：在侧边栏这个页面里跑，一次一个。
// 任务不跟着界面走：切到「字幕显示」、别的功能页、别的视频，生成照常进行，每做完一段就存本机；关掉侧边栏才会中断——
// 中断了也不要紧：做好的都在（services/study-service.ts），再打开点「接着生成」只补没做的。

import { useEffect, useState } from 'preact/hooks';
import type { AppContext } from '../../services/context';
import type { AppError } from '../../services/errors';
import { runStudy, type StudyMaterial, type StudyStep } from '../../services/study-service';
import { asAppError } from '../shared/app';

export interface StudyJob {
  videoId: string;
  title: string;
  /** running：正在生成；stopping：你点了取消，在等已经发出去的几段回来；done：停下来了（做完、取消、有段没做成）；error：整个停下，原因在 error */
  phase: 'running' | 'stopping' | 'done' | 'error';
  step?: StudyStep;
  /** 这一次真的生成了（不是直接用本机存的） */
  startedAt: number;
  cancelled?: boolean;
  error?: AppError;
}

let job: StudyJob | undefined;
let abort: AbortController | undefined;
const listeners = new Set<() => void>();

function set(next: StudyJob | undefined): void {
  job = next;
  for (const l of listeners) l();
}

export const studyJob = {
  busy: (): boolean => job?.phase === 'running' || job?.phase === 'stopping',
  async start(ctx: AppContext, videoId: string, title: string, material: () => Promise<StudyMaterial>, force = false): Promise<void> {
    if (studyJob.busy()) return;
    abort = new AbortController();
    const { signal } = abort;
    set({ videoId, title, phase: 'running', startedAt: Date.now() });
    try {
      await runStudy(ctx, videoId, material, { signal, force, onStep: (step) => set({ ...job!, step }) });
      set({ ...job!, phase: 'done', ...(signal.aborted ? { cancelled: true } : {}) });
    } catch (e) {
      const error = await asAppError(e);
      set({ ...job!, ...(signal.aborted && error.kind === 'input' ? { phase: 'done' as const, cancelled: true } : { phase: 'error' as const, error }) });
    }
  },
  /** 取消：不再发新的；已经发出去的几段等它们回来（钱已经花了）并收下 */
  stop(): void {
    if (job?.phase !== 'running') return;
    abort?.abort();
    set({ ...job, phase: 'stopping' });
  },
  clear(): void {
    if (!studyJob.busy()) set(undefined);
  },
};

export function useStudyJob(): StudyJob | undefined {
  const [, bump] = useState(0);
  useEffect(() => {
    const l = () => bump((n) => n + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  return job;
}
