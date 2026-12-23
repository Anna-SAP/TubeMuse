// 「录制片段」卡片里的快进 / 后退（用户 2026-12-17 要求，见 DECISIONS §110）：« 后退 [间隔 ▾] 前进 »，就在"● 开始录制"和 Capture 那一行的右边。
// 间隔是下拉里的一档（5 / 10 / 15 / 30 秒，1–10 分钟每分钟一档）或"自定义…"；选过的记在设置里（clips.jumpSec），
// 下次打开不用再选，点一下就跳。自定义的输入框后面是单位（秒 / 分钟，2026-12-23 用户要求，见 DECISIONS §126）：
// 光写一个数时按它算，选的单位也记在设置里（clips.jumpUnit）；45s、45秒、1分30秒、0:45 这类自己带着单位的写法不管选的是哪个。
// « 后退 和间隔之间是「⏸ 暂停 / ▶ 播放」（用户 2026-12-24 要求，见 ClipPlay.tsx 与 DECISIONS §129），由外面交进来（play）。
// 按键只是给页面里的录制脚本发一条消息，由它改这个视频的播放位置（见 content/clipper.ts 的 jump）。

import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { CLIP_JUMP_PRESETS, CLIP_JUMP_UNITS, checkJumpInput, isJumpPreset, jumpInputHint, jumpInputText, jumpLabel, jumpPlaceholder, type ClipJumpUnit } from '../../core/clips';
import { DEFAULT_SETTINGS } from '../../config/defaults';
import { stores } from '../../services/repo';
import { appCtx } from '../shared/app';

const CUSTOM = 'custom';

export interface ClipJumpChoice {
  /** 正在用"自定义" */
  custom: boolean;
  /** 自定义输入框里的字 */
  text: string;
  /** 自定义输入框里光写一个数时按什么单位算 */
  unit: ClipJumpUnit;
  /** 现在一次跳多少秒；自定义填得不对时没有 */
  sec?: number;
  /** 自定义填得不对的原因 */
  problem?: string;
  /** 下拉里选了一档（秒）或"自定义" */
  choose: (value: number | typeof CUSTOM) => void;
  /** 自定义输入框里改了字 */
  edit: (text: string) => void;
  /** 换了单位：间隔不变，输入框里的数换成新单位的写法（填得不对的原样留着，按新单位重新认） */
  setUnit: (unit: ClipJumpUnit) => void;
}

/** 你在这一页上刚选的：一档（秒），或"自定义"和输入框里的字 */
type LocalChoice = { custom: false; sec: number } | { custom: true; text: string };

/**
 * 间隔的选择：存在设置里的值是下拉里的一档时显示那一档，不是时显示"自定义"和它的值。
 * stored、storedUnit 是设置里的 clips.jumpSec、clips.jumpUnit（设置还没读到时是 undefined）。你在这一页上还没动过时跟着设置走（设置晚一步读到也对得上）；
 * 动过之后以你刚选的为准——存进设置要一会儿，不等它，免得下拉在这一会儿里跳回原来的那一档
 */
export function useClipJump(stored: number | undefined, storedUnit?: ClipJumpUnit): ClipJumpChoice {
  const [local, setLocal] = useState<LocalChoice>();
  const [localUnit, setLocalUnit] = useState<ClipJumpUnit>();
  const unit = localUnit ?? storedUnit ?? DEFAULT_SETTINGS.clips.jumpUnit;
  const fromStored: LocalChoice | undefined = stored === undefined ? undefined : isJumpPreset(stored) ? { custom: false, sec: stored } : { custom: true, text: jumpInputText(stored, unit) };
  const cur = local ?? fromStored;
  const checked = cur?.custom ? checkJumpInput(cur.text, unit) : undefined;
  const sec = !cur ? undefined : cur.custom ? (checked && 'sec' in checked ? checked.sec : undefined) : cur.sec;
  // 每次都写（不拿 stored 比）：接连选两档时，第一档还没写进去、stored 还是旧值，比了会漏写第二档
  const save = (next: { jumpSec?: number; jumpUnit?: ClipJumpUnit }) => void stores.settings.update(appCtx().kv, appCtx().locker, (s) => ({ ...s, clips: { ...s.clips, ...next } }));
  return {
    custom: cur?.custom ?? false,
    text: cur?.custom ? cur.text : '',
    unit,
    ...(sec !== undefined ? { sec } : {}),
    ...(checked && 'problem' in checked ? { problem: checked.problem } : {}),
    choose: (value) => {
      if (value === CUSTOM) {
        // 从一档切到自定义：输入框里先填上现在的间隔（按现在的单位写），改个数就行
        if (!cur?.custom) setLocal({ custom: true, text: sec !== undefined ? jumpInputText(sec, unit) : '' });
        return;
      }
      setLocal({ custom: false, sec: value });
      save({ jumpSec: value });
    },
    edit: (text) => {
      setLocal({ custom: true, text });
      const r = checkJumpInput(text, unit);
      if ('sec' in r) save({ jumpSec: r.sec });
    },
    setUnit: (next) => {
      if (next === unit) return;
      setLocalUnit(next);
      if (!cur?.custom) return save({ jumpUnit: next });
      // 换单位不改间隔：2.5（分钟）换成秒是 150。填得不对的原样留着，按新单位重新认——认得出就存（"700"按分钟太长，按秒是 11 分 40 秒）
      const text = sec !== undefined ? jumpInputText(sec, next) : cur.text;
      setLocal({ custom: true, text });
      const r = checkJumpInput(text, next);
      save({ jumpUnit: next, ...('sec' in r ? { jumpSec: r.sec } : {}) });
    },
  };
}

/** « 后退 [播放 / 暂停] [间隔 ▾] 前进 »：自定义时下拉后面多一个输入框和单位（秒 / 分钟）。disabled：页面没在应答、正在做别的事（只管后退、前进）；play：播放 / 暂停按钮 */
export function ClipJump({ choice, disabled, onJump, play }: { choice: ClipJumpChoice; disabled: boolean; onJump: (by: number) => void; play?: ComponentChildren }) {
  const input = useRef<HTMLInputElement>(null);
  const wasCustom = useRef(choice.custom);
  const unitWas = useRef(choice.unit);
  // 刚切到"自定义"、刚换了单位：光标放进输入框、选中里面的数，直接打新的（画出来就放，不等下一帧）。
  // 设置晚一步读到而带来的单位变化不算（那时你没碰过这一组，不抢光标）——所以换单位时看的是 pickedUnit
  const pickedUnit = useRef(false);
  useLayoutEffect(() => {
    if (choice.custom && (!wasCustom.current || (pickedUnit.current && unitWas.current !== choice.unit))) {
      input.current?.focus();
      input.current?.select();
    }
    wasCustom.current = choice.custom;
    unitWas.current = choice.unit;
    pickedUnit.current = false;
  }, [choice.custom, choice.unit]);
  const unitLabel = CLIP_JUMP_UNITS.find((u) => u.unit === choice.unit)?.label ?? '';
  const sec = choice.sec;
  const off = disabled || sec === undefined;
  const why = sec === undefined ? choice.problem : undefined;
  return (
    <span class="clip-jump" role="group" aria-label="控制视频：后退、播放 / 暂停、前进" data-testid="clip-jump">
      <button class="btn" data-testid="clip-jump-back" disabled={off} title={why ?? `视频后退 ${jumpLabel(sec!)}`} onClick={() => sec !== undefined && onJump(-sec)}>
        « 后退
      </button>
      {play}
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
            aria-label={`自定义间隔（${unitLabel}）`}
            aria-invalid={choice.problem ? 'true' : 'false'}
            placeholder={jumpPlaceholder(choice.unit)}
            title={jumpInputHint(choice.unit)}
            value={choice.text}
            onInput={(e) => choice.edit(e.currentTarget.value)}
          />
          <select
            class="input"
            data-testid="clip-jump-unit"
            aria-label="自定义间隔的单位"
            title="光写一个数时按什么单位算"
            value={choice.unit}
            onChange={(e) => {
              pickedUnit.current = true;
              choice.setUnit(e.currentTarget.value === 'sec' ? 'sec' : 'min');
            }}
          >
            {CLIP_JUMP_UNITS.map((u) => (
              <option value={u.unit}>{u.label}</option>
            ))}
          </select>
        </span>
      )}
      <button class="btn" data-testid="clip-jump-forward" disabled={off} title={why ?? `视频前进 ${jumpLabel(sec!)}`} onClick={() => sec !== undefined && onJump(sec)}>
        前进 »
      </button>
    </span>
  );
}
