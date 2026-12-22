// 「录制片段」卡片里的快进 / 后退（用户 2026-12-17 要求，见 DECISIONS §110；秒级间隔与单位见 §126）：档位、自定义间隔的写法、跳之前的检查、落点、存下的间隔与单位
import { describe, expect, it } from 'vitest';
import { CLIPS, DEFAULT_SETTINGS } from '../../src/config/defaults';
import {
  CLIP_JUMP_PRESETS,
  CLIP_JUMP_UNITS,
  CLIP_MSG,
  checkJump,
  checkJumpInput,
  clipJumpClampText,
  clipJumpTarget,
  clipUnavailable,
  isJumpPreset,
  jumpInputHint,
  jumpInputText,
  jumpLabel,
  jumpPlaceholder,
  parseClipJump,
  sanitizeJumpSec,
  sanitizeJumpUnit,
  type ClipJumpContext,
} from '../../src/core/clips';
import { mergeSettings } from '../../src/services/repo';

const sec = (r: ReturnType<typeof checkJumpInput>) => ('sec' in r ? r.sec : undefined);
const problem = (r: ReturnType<typeof checkJumpInput>) => ('problem' in r ? r.problem : undefined);

describe('档位', () => {
  it('下拉里先是 5 / 10 / 15 / 30 秒，接着 1 到 10 分钟每分钟一档（用户要求），默认 1 分钟', () => {
    expect(CLIP_JUMP_PRESETS).toEqual([5, 10, 15, 30, 60, 120, 180, 240, 300, 360, 420, 480, 540, 600]);
    expect(CLIP_JUMP_PRESETS.map(jumpLabel)).toEqual(['5 秒', '10 秒', '15 秒', '30 秒', '1 分钟', '2 分钟', '3 分钟', '4 分钟', '5 分钟', '6 分钟', '7 分钟', '8 分钟', '9 分钟', '10 分钟']);
    expect(DEFAULT_SETTINGS.clips.jumpSec).toBe(60);
    expect(isJumpPreset(DEFAULT_SETTINGS.clips.jumpSec)).toBe(true);
    expect(isJumpPreset(300)).toBe(true);
    expect(isJumpPreset(5)).toBe(true);
    expect(isJumpPreset(30)).toBe(true);
    expect(isJumpPreset(45)).toBe(false);
    expect(isJumpPreset(150)).toBe(false);
    expect(isJumpPreset(660)).toBe(false);
  });
  it('单位只有秒、分钟两种，秒在前；默认按分钟填', () => {
    expect(CLIP_JUMP_UNITS).toEqual([
      { unit: 'sec', label: '秒' },
      { unit: 'min', label: '分钟' },
    ]);
    expect(DEFAULT_SETTINGS.clips.jumpUnit).toBe('min');
  });
  it('消息类型不和别的片段消息重名', () => {
    const all = Object.values(CLIP_MSG);
    expect(new Set(all).size).toBe(all.length);
    expect(CLIP_MSG.jump).toBe('tubemuse:clips:jump');
  });
});

describe('自定义间隔', () => {
  it('按分钟填（默认）：分钟数（可带小数）、m:ss、h:mm:ss 都认，取整到秒', () => {
    expect(sec(checkJumpInput('15'))).toBe(900);
    expect(sec(checkJumpInput(' 2.5 '))).toBe(150);
    expect(sec(checkJumpInput('0.1'))).toBe(6);
    expect(sec(checkJumpInput('1.234'))).toBe(74);
    expect(sec(checkJumpInput('2:30'))).toBe(150);
    expect(sec(checkJumpInput('1:30:00'))).toBe(5400);
    expect(sec(checkJumpInput('120'))).toBe(7200);
    expect(sec(checkJumpInput('45', 'min'))).toBe(2700);
  });
  it('按秒填：填 45 就是 45 秒（用户要求），最短 1 秒；带小数的取整到秒', () => {
    expect(sec(checkJumpInput('45', 'sec'))).toBe(45);
    expect(sec(checkJumpInput('1', 'sec'))).toBe(1);
    expect(sec(checkJumpInput(' 90 ', 'sec'))).toBe(90);
    expect(sec(checkJumpInput('2.4', 'sec'))).toBe(2);
    expect(sec(checkJumpInput('36000', 'sec'))).toBe(CLIPS.jump.customMaxSec);
    expect(CLIPS.jump.customMinSec).toBe(1);
  });
  it('自己带着单位的写法不管选的是哪个单位：45s、45秒、0:45（用户要求），还有分钟、小时和几分几秒', () => {
    for (const unit of ['sec', 'min'] as const) {
      for (const text of ['45s', '45秒', '0:45', '45 s', '45 秒', '45S', '45sec', '45秒钟', '４５ｓ', '４５秒', '０：４５']) expect(sec(checkJumpInput(text, unit)), `${text}（${unit}）`).toBe(45);
      expect(sec(checkJumpInput('2:30', unit))).toBe(150);
      expect(sec(checkJumpInput('1:30:00', unit))).toBe(5400);
      expect(sec(checkJumpInput('5 分钟', unit))).toBe(300);
      expect(sec(checkJumpInput('5分', unit))).toBe(300);
      expect(sec(checkJumpInput('5m', unit))).toBe(300);
      expect(sec(checkJumpInput('5min', unit))).toBe(300);
      expect(sec(checkJumpInput('1.5m', unit))).toBe(90);
      expect(sec(checkJumpInput('1分30秒', unit))).toBe(90);
      expect(sec(checkJumpInput('1 分 30 秒', unit))).toBe(90);
      expect(sec(checkJumpInput('1m30s', unit))).toBe(90);
      expect(sec(checkJumpInput('2分30', unit))).toBe(150);
      expect(sec(checkJumpInput('1h', unit))).toBe(3600);
      expect(sec(checkJumpInput('1小时', unit))).toBe(3600);
      expect(sec(checkJumpInput('1小时30', unit))).toBe(5400);
      expect(sec(checkJumpInput('1h30m15s', unit))).toBe(5415);
      expect(sec(checkJumpInput('90秒', unit))).toBe(90);
    }
  });
  it('中文输入法打出来的全角数字、小数点、冒号也认', () => {
    expect(sec(checkJumpInput('１５'))).toBe(900);
    expect(sec(checkJumpInput('２．５'))).toBe(150);
    expect(sec(checkJumpInput('2。5'))).toBe(150);
    expect(sec(checkJumpInput('２：３０'))).toBe(150);
    expect(sec(checkJumpInput('４５', 'sec'))).toBe(45);
  });
  it('填得不对时说原因、写清当前单位下怎么填，不悄悄改成别的数', () => {
    expect(problem(checkJumpInput(''))).toBe('填上间隔：现在按分钟填，如 15、2.5（2 分 30 秒）；也可以写 45s、45秒、0:45');
    expect(problem(checkJumpInput('  ', 'sec'))).toBe('填上间隔：现在按秒填，如 45 就是 45 秒；也可以写 2分30秒、2:30');
    expect(problem(checkJumpInput('abc'))).toBe('认不出"abc"：现在按分钟填，如 15、2.5（2 分 30 秒）；也可以写 45s、45秒、0:45');
    expect(problem(checkJumpInput('abc', 'sec'))).toBe('认不出"abc"：现在按秒填，如 45 就是 45 秒；也可以写 2分30秒、2:30');
    for (const unit of ['sec', 'min'] as const) {
      for (const bad of ['-5', '1e3', '2:75', '45x', 's', '秒', '5秒3分', '1.2.3', '5 5', '45ss', '+5']) expect(problem(checkJumpInput(bad, unit)), `${bad}（${unit}）`).toContain('认不出');
    }
    expect(problem(checkJumpInput('0'))).toBe('间隔至少 1 秒：把后面的单位换成"秒"填 1，或直接写 1s');
    expect(problem(checkJumpInput('0.005'))).toBe('间隔至少 1 秒：把后面的单位换成"秒"填 1，或直接写 1s');
    expect(problem(checkJumpInput('0', 'sec'))).toBe('间隔至少 1 秒（填 1）');
    expect(problem(checkJumpInput('0.4', 'sec'))).toBe('间隔至少 1 秒（填 1）');
    expect(problem(checkJumpInput('0s', 'sec'))).toBe('间隔至少 1 秒（填 1）');
    expect(problem(checkJumpInput('601'))).toBe('间隔最长 600 分钟');
    expect(problem(checkJumpInput('36001', 'sec'))).toBe('间隔最长 36000 秒（600 分钟）');
    expect(problem(checkJumpInput('11h', 'sec'))).toBe('间隔最长 36000 秒（600 分钟）');
    expect(sec(checkJumpInput('600'))).toBe(CLIPS.jump.customMaxSec);
    expect(sec(checkJumpInput('0.02'))).toBe(1);
  });
  it('输入框里的灰字和悬停说明跟着单位走', () => {
    expect(jumpPlaceholder('sec')).toBe('秒数，如 45');
    expect(jumpPlaceholder('min')).toBe('分钟数，如 2.5');
    expect(jumpInputHint('sec')).toBe('现在按秒填，如 45 就是 45 秒；也可以写 2分30秒、2:30。最短 1 秒，最长 600 分钟');
    expect(jumpInputHint('min')).toBe('现在按分钟填，如 15、2.5（2 分 30 秒）；也可以写 45s、45秒、0:45。最短 1 秒，最长 600 分钟');
  });
  it('间隔的说法；切到自定义、换单位时输入框里先填的字，填回去还是同一个间隔', () => {
    expect(jumpLabel(5)).toBe('5 秒');
    expect(jumpLabel(45)).toBe('45 秒');
    expect(jumpLabel(150)).toBe('2.5 分钟');
    expect(jumpLabel(140)).toBe('2 分 20 秒');
    expect(jumpLabel(900)).toBe('15 分钟');
    expect(jumpInputText(300)).toBe('5');
    expect(jumpInputText(150)).toBe('2.5');
    expect(jumpInputText(66)).toBe('1.1');
    expect(jumpInputText(140)).toBe('2:20');
    expect(jumpInputText(45)).toBe('0:45');
    expect(jumpInputText(30)).toBe('0.5');
    expect(jumpInputText(45, 'sec')).toBe('45');
    expect(jumpInputText(150, 'sec')).toBe('150');
    expect(jumpInputText(300, 'sec')).toBe('300');
    for (const unit of ['sec', 'min'] as const) {
      for (const s of [1, 5, 6, 45, 60, 66, 74, 140, 150, 599, 900, 3725, CLIPS.jump.customMaxSec]) expect(sec(checkJumpInput(jumpInputText(s, unit), unit)), `${s}（${unit}）`).toBe(s);
    }
  });
});

describe('存下的间隔', () => {
  it('取整到秒、夹到允许的范围里（最短 1 秒）；不是数时回到默认 1 分钟', () => {
    expect(sanitizeJumpSec(300)).toBe(300);
    expect(sanitizeJumpSec(150.4)).toBe(150);
    expect(sanitizeJumpSec(5)).toBe(5);
    expect(sanitizeJumpSec(1)).toBe(1);
    expect(sanitizeJumpSec(0)).toBe(CLIPS.jump.customMinSec);
    expect(sanitizeJumpSec(1e9)).toBe(CLIPS.jump.customMaxSec);
    expect(sanitizeJumpSec('300')).toBe(60);
    expect(sanitizeJumpSec(Number.NaN)).toBe(60);
    expect(sanitizeJumpSec(undefined)).toBe(60);
  });
  it('存下的单位：只认秒、分钟，别的回到默认（分钟）', () => {
    expect(sanitizeJumpUnit('sec')).toBe('sec');
    expect(sanitizeJumpUnit('min')).toBe('min');
    for (const bad of ['s', 'hour', '', 1, null, undefined, {}]) expect(sanitizeJumpUnit(bad)).toBe('min');
  });
  it('读设置（导入的数据也走这里）：旧数据没有这两项时是 1 分钟、按分钟填，存过的照旧，坏值被纠正', () => {
    expect(mergeSettings({ clips: { burnSubtitles: true } }).clips.jumpSec).toBe(60);
    expect(mergeSettings({ clips: { burnSubtitles: true } }).clips.jumpUnit).toBe('min');
    expect(mergeSettings({ clips: { jumpSec: 420 } }).clips.jumpSec).toBe(420);
    expect(mergeSettings({ clips: { jumpSec: 150 } }).clips.jumpSec).toBe(150);
    expect(mergeSettings({ clips: { jumpSec: 45, jumpUnit: 'sec' } }).clips).toMatchObject({ jumpSec: 45, jumpUnit: 'sec' });
    expect(mergeSettings({ clips: { jumpSec: -3 } }).clips.jumpSec).toBe(CLIPS.jump.customMinSec);
    expect(mergeSettings({ clips: { jumpSec: 'x' } }).clips.jumpSec).toBe(60);
    expect(mergeSettings({ clips: { jumpUnit: 'hour' } }).clips.jumpUnit).toBe('min');
  });
});

describe('跳之前的检查', () => {
  const ok: ClipJumpContext = { site: 'youtube', enabled: true, videoId: 'abcdefghijk', hasVideo: true, recording: false, ad: false, loaded: true };
  it('没问题时可以跳', () => {
    expect(checkJump(ok)).toBeUndefined();
    expect(checkJump({ ...ok, site: 'bilibili', videoId: 'BV1xx411c7mD' })).toBeUndefined();
  });
  it('录制中不跳（会把这一段剪开），广告期间不跳（不替你跳过广告），没载入好不跳', () => {
    expect(checkJump({ ...ok, recording: true })).toBe('正在录这一段：先停止或取消，再前进 / 后退');
    expect(checkJump({ ...ok, ad: true })).toBe('正在放广告：等广告放完再前进 / 后退');
    expect(checkJump({ ...ok, loaded: false })).toBe('视频还没载入好：等它能播放了再前进 / 后退');
  });
  it('片段录制用不了的地方说的和别处一样', () => {
    expect(checkJump({ ...ok, enabled: false })).toBe('片段录制已在设置中关闭');
    expect(checkJump({ ...ok, videoId: null })).toBeDefined();
    const xhs = { site: 'xhs' as const, enabled: true, videoId: 'a'.repeat(24), hasVideo: false };
    expect(checkJump({ ...ok, ...xhs })).toBe(clipUnavailable('xhs', xhs));
    expect(checkJump({ ...ok, ...xhs })).toContain('这篇笔记里没有视频');
  });
  it('发来的秒数：有限、不为 0、一次不超过最长的自定义间隔', () => {
    expect(parseClipJump(60)).toBe(60);
    expect(parseClipJump(-600)).toBe(-600);
    expect(parseClipJump(CLIPS.jump.customMaxSec)).toBe(CLIPS.jump.customMaxSec);
    for (const bad of [0, Number.NaN, Number.POSITIVE_INFINITY, CLIPS.jump.customMaxSec + 1, '60', undefined, null]) expect(parseClipJump(bad)).toBeUndefined();
  });
});

describe('落点', () => {
  const range = (start: number, end: number) => ({ start, end });
  it('前进、后退就是加减这么多秒', () => {
    expect(clipJumpTarget(92, 60, range(0, 471))).toEqual({ to: 152 });
    expect(clipJumpTarget(400, -300, range(0, 471))).toEqual({ to: 100 });
    for (const p of CLIP_JUMP_PRESETS) {
      expect(clipJumpTarget(700, p, range(0, 1500))).toEqual({ to: 700 + p });
      expect(clipJumpTarget(700, -p, range(0, 1500))).toEqual({ to: 700 - p });
    }
  });
  it('退过头停在开头、跳过头停在结尾，并标明没跳满', () => {
    expect(clipJumpTarget(92, -300, range(0, 471))).toEqual({ to: 0, clamped: 'start' });
    expect(clipJumpTarget(400, 300, range(0, 471))).toEqual({ to: 471, clamped: 'end' });
  });
  it('已经在开头还要后退、已经在结尾还要前进：不跳，照实说', () => {
    expect(clipJumpTarget(0, -60, range(0, 471))).toEqual({ problem: '已经在开头了，没法再后退' });
    expect(clipJumpTarget(0.3, -60, range(0, 471))).toEqual({ problem: '已经在开头了，没法再后退' });
    expect(clipJumpTarget(471, 60, range(0, 471))).toEqual({ problem: '已经到结尾了，没法再前进' });
    expect(clipJumpTarget(470.7, 60, range(0, 471))).toEqual({ problem: '已经到结尾了，没法再前进' });
    // 在开头时前进、在结尾时后退照常
    expect(clipJumpTarget(0, 60, range(0, 471))).toEqual({ to: 60 });
    expect(clipJumpTarget(471, -60, range(0, 471))).toEqual({ to: 411 });
  });
  it('直播：只能在可回看的那一段里跳；读不到时长时只挡开头', () => {
    expect(clipJumpTarget(7300, -600, range(3600, 7320))).toEqual({ to: 6700 });
    expect(clipJumpTarget(4000, -600, range(3600, 7320))).toEqual({ to: 3600, clamped: 'start' });
    expect(clipJumpTarget(7300, 60, range(3600, 7320))).toEqual({ to: 7320, clamped: 'end' });
    expect(clipJumpTarget(30, 600, range(0, Number.NaN))).toEqual({ to: 630 });
    expect(clipJumpTarget(30, 600, range(0, Number.POSITIVE_INFINITY))).toEqual({ to: 630 });
    expect(clipJumpTarget(Number.NaN, 60, range(0, 471))).toEqual({ to: 60 });
  });
  it('没跳满时的那句话', () => {
    expect(clipJumpClampText(-300, 0, 'start')).toBe('离开头不到 5 分钟：退到了开头（0:00）');
    expect(clipJumpClampText(600, 471, 'end')).toBe('离结尾不到 10 分钟：跳到了结尾（7:51）');
    expect(clipJumpClampText(150, 1500, 'end')).toBe('离结尾不到 2.5 分钟：跳到了结尾（25:00）');
  });
});
