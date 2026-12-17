// 「录制片段」卡片里的快进 / 后退（用户 2026-12-17 要求，见 DECISIONS §110）：« 后退 [间隔 ▾] 前进 »，就在"● 开始录制"和 Capture 那一行的右边。
// 间隔是下拉里的一档（1–10 分钟，每分钟一档）或"自定义…"（填分钟数，或写成 2:30）；选过的记在设置里（clips.jumpSec），
// 下次打开不用再选，点一下就跳。按键只是给页面里的录制脚本发一条消息，由它改这个视频的播放位置（见 content/clipper.ts 的 jump）。

import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { CLIP_JUMP_PRESETS, checkJumpInput, isJumpPreset, jumpInputText, jumpLabel } from '../../core/clips';
import { stores } from '../../services/repo';
import { appCtx } from '../shared/app';

const CUSTOM = 'custom';

export interface ClipJumpChoice {
  /** 正在用"自定义" */
  custom: boolean;
  /** 自定义输入框里的字 */
  text: string;
  /** 现在一次跳多少秒；自定义填得不对时没有 */
  sec?: number;
  /** 自定义填得不对的原因 */
  problem?: string;
  /** 下拉里选了一档（秒）或"自定义" */
  choose: (value: number | typeof CUSTOM) => void;
  /** 自定义输入框里改了字 */
  edit: (text: string) => void;
}

/** 你在这一页上刚选的：一档（秒），或"自定义"和输入框里的字 */
type LocalChoice = { custom: false; sec: number } | { custom: true; text: string };

/**
 * 间隔的选择：存在设置里的值是下拉里的一档时显示那一档，不是时显示"自定义"和它的值。
 * stored 是设置里的 clips.jumpSec（设置还没读到时是 undefined）。你在这一页上还没动过时跟着设置走（设置晚一步读到也对得上）；
 * 动过之后以你刚选的为准——存进设置要一会儿，不等它，免得下拉在这一会儿里跳回原来的那一档
 */
export function useClipJump(stored: number | undefined): ClipJumpChoice {
  const [local, setLocal] = useState<LocalChoice>();
  const fromStored: LocalChoice | undefined = stored === undefined ? undefined : isJumpPreset(stored) ? { custom: false, sec: stored } : { custom: true, text: jumpInputText(stored) };
  const cur = local ?? fromStored;
  const checked = cur?.custom ? checkJumpInput(cur.text) : undefined;
  const sec = !cur ? undefined : cur.custom ? (checked && 'sec' in checked ? checked.sec : undefined) : cur.sec;
  // 每次都写（不拿 stored 比）：接连选两档时，第一档还没写进去、stored 还是旧值，比了会漏写第二档
  const save = (next: number) => void stores.settings.update(appCtx().kv, appCtx().locker, (s) => ({ ...s, clips: { ...s.clips, jumpSec: next } }));
  return {
    custom: cur?.custom ?? false,
    text: cur?.custom ? cur.text : '',
    ...(sec !== undefined ? { sec } : {}),
    ...(checked && 'problem' in checked ? { problem: checked.problem } : {}),
    choose: (value) => {
      if (value === CUSTOM) {
        // 从一档切到自定义：输入框里先填上现在的间隔，改个数就行
        if (!cur?.custom) setLocal({ custom: true, text: sec !== undefined ? jumpInputText(sec) : '' });
        return;
      }
      setLocal({ custom: false, sec: value });
      save(value);
    },
    edit: (text) => {
      setLocal({ custom: true, text });
      const r = checkJumpInput(text);
      if ('sec' in r) save(r.sec);
    },
  };
}

/** « 后退 [间隔 ▾] 前进 »：自定义时下拉后面多一个输入框。disabled：页面没在应答、正在做别的事 */
export function ClipJump({ choice, disabled, onJump }: { choice: ClipJumpChoice; disabled: boolean; onJump: (by: number) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const wasCustom = useRef(choice.custom);
  // 刚切到"自定义"：光标放进输入框，直接改数（画出来就放，不等下一帧）
  useLayoutEffect(() => {
    if (choice.custom && !wasCustom.current) {
      input.current?.focus();
      input.current?.select();
    }
    wasCustom.current = choice.custom;
  }, [choice.custom]);
  const sec = choice.sec;
  const off = disabled || sec === undefined;
  const why = sec === undefined ? choice.problem : undefined;
  return (
    <span class="clip-jump" role="group" aria-label="快进 / 后退" data-testid="clip-jump">
      <button class="btn" data-testid="clip-jump-back" disabled={off} title={why ?? `视频后退 ${jumpLabel(sec!)}`} onClick={() => sec !== undefined && onJump(-sec)}>
        « 后退
      </button>
      <select
        class="input"
        data-testid="clip-jump-step"
        aria-label="快进 / 后退的间隔"
        title="每次前进 / 后退多少"
        value={choice.custom ? CUSTOM : String(sec)}
        onChange={(e) => {
          const v = e.currentTarget.value;
          choice.choose(v === CUSTOM ? CUSTOM : Number(v));
        }}
      >
        {CLIP_JUMP_PRESETS.map((p) => (
          <option value={String(p)}>{jumpLabel(p)}</option>
        ))}
        <option value={CUSTOM}>自定义…</option>
      </select>
      {choice.custom && (
        <span class="clip-jump-custom">
          <input
            ref={input}
            class={`input${choice.problem ? ' invalid' : ''}`}
            data-testid="clip-jump-custom"
            inputMode="decimal"
            aria-label="自定义间隔（分钟）"
            aria-invalid={choice.problem ? 'true' : 'false'}
            placeholder="15"
            value={choice.text}
            onInput={(e) => choice.edit(e.currentTarget.value)}
          />
          <span class="muted">分钟</span>
        </span>
      )}
      <button class="btn" data-testid="clip-jump-forward" disabled={off} title={why ?? `视频前进 ${jumpLabel(sec!)}`} onClick={() => sec !== undefined && onJump(sec)}>
        前进 »
      </button>
    </span>
  );
}
