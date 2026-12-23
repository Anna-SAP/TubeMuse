// 「录制片段」卡片里的「⏸ 暂停 / ▶ 播放」（用户 2026-12-24 要求，见 DECISIONS §129）：控制当前页面正在看的视频，不用回到播放器上点。
// 按钮写什么只看页面报来的真实状态（ClipTabState.playing）：点了之后也等视频真的变了才换字；你在播放器上直接操作时一样跟着变。
// 和录制的"暂停 / 继续"（CLIP_MSG.pause / resume）是两回事：录制中这里写"暂停视频 / 播放视频"，免得和它混淆。

import { useEffect, useState } from 'preact/hooks';
import { CLIP_MSG, type ClipPlaybackReply, type ClipTabState } from '../../core/clips';

export interface ClipPlayControl {
  /** 视频此刻放没放着；没有能控制的视频时是 undefined */
  playing: boolean | undefined;
  /** 点了、还在等页面回话 */
  busy: boolean;
  /** 没做成的原因 */
  problem?: string;
  /** 已经叫它放了，还在缓冲 */
  buffering: boolean;
  toggle: () => void;
  /** 收起上一次的说明（开始做别的事时） */
  clear: () => void;
}

/** noResponse：页面没有应答时的说法；onStart：点下去的那一刻（收起别的按键留下的说明） */
export function useClipPlay(tabId: number | undefined, state: ClipTabState | null | undefined, { refresh, onStart, noResponse }: { refresh: () => void; onStart: () => void; noResponse: string }): ClipPlayControl {
  const [busy, setBusy] = useState(false);
  /** 上一次点了之后要说的：want 是当时要它变成的样子，at 是当时的播放位置 */
  const [note, setNote] = useState<{ want: boolean; problem?: string; at?: number }>();
  const playing = state?.playing;
  const clear = () => setNote(undefined);
  // 换了视频、换了标签页：上一个视频的说明收起
  useEffect(clear, [tabId, state?.videoId]);
  // 没做成的那件事后来成了（例如你在播放器上点了播放）、缓冲完往前走了：说明收起
  useEffect(() => {
    if (note && (note.problem ? playing === note.want : playing !== note.want || state?.position !== note.at)) clear();
  }, [note, playing, state?.position]);

  const toggle = async () => {
    if (tabId === undefined || playing === undefined || busy) return;
    // 要的是"变成什么"，不是"换一下"：按钮上的字万一晚了一步，点"暂停"也不会反而放起来
    const want = !playing;
    clear();
    onStart();
    setBusy(true);
    try {
      const r = (await chrome.tabs.sendMessage(tabId, { type: CLIP_MSG.playback, play: want })) as ClipPlaybackReply | undefined;
      if (!r) setNote({ want, problem: noResponse });
      else if (!r.ok) setNote({ want, problem: r.message });
      else if (r.buffering) setNote({ want, at: state?.position ?? 0 });
    } catch {
      setNote({ want, problem: noResponse });
    } finally {
      setBusy(false);
      refresh();
    }
  };
  return { playing, busy, ...(note?.problem ? { problem: note.problem } : {}), buffering: !!note && !note.problem, toggle: () => void toggle(), clear };
}

/** recording：放在录制中的那一块里，写"暂停视频 / 播放视频"；disabled：页面没在应答、正在收尾 */
export function ClipPlayButton({ play, recording, disabled }: { play: ClipPlayControl; recording?: boolean; disabled: boolean }) {
  const { playing } = play;
  const what = recording ? '视频' : '';
  const title =
    playing === undefined
      ? '还没找到播放器里的视频'
      : playing
        ? `暂停正在看的视频${recording ? '：录制跟着等，继续播放时接着录' : ''}`
        : `播放正在看的视频${recording ? '，接着录' : ''}`;
  return (
    <button class="btn clip-play" data-testid="clip-play" data-playing={playing === undefined ? undefined : String(playing)} disabled={disabled || play.busy || playing === undefined} title={title} onClick={play.toggle}>
      {/* U+FE0E：要文字样式的符号，不要彩色表情 */}
      <span aria-hidden="true">{playing ? '\u23F8\uFE0E' : '\u25B6\uFE0E'}</span> {playing ? '暂停' : '播放'}
      {what}
    </button>
  );
}
