// 换声（DECISIONS §103）：纯逻辑（重采样、切块、计时、要不要换、原声让开、延后画面的排队）与服务层（和本机伴随服务打交道，mock fetch）。
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, VOICE_SWAP } from '../../src/config/defaults';
import { ENDPOINTS } from '../../src/config/endpoints';
import {
  FrameQueue,
  StreamResampler,
  VOICE_CHUNK,
  VoiceChunker,
  clampVoiceDelay,
  cleanSpeakerName,
  companionCommand,
  companionStartHint,
  decideVoice,
  delayedFrameSize,
  duckPlan,
  noteVolume,
  soundContinues,
  volumePlan,
  wrappedToStart,
  findPauses,
  frameQueueCapacity,
  floatToPcmBase64,
  frameMinInterval,
  isWindowsUserAgent,
  parseConvert,
  parseEnroll,
  parseHealth,
  parseScore,
  parseVoicePortRequest,
  speakerFits,
  pcmBase64ToFloat,
  sanitizeVoiceSwapSettings,
  sanitizeVoiceSwapState,
  someoneElseSpeaking,
  speakerNames,
  tapJoin,
  tapStartFrame,
  bridgeGap,
  turnTrim,
  voiceThresholds,
  worthConverting,
  type VoicePortReply,
  type VoiceSpeaker,
} from '../../src/core/voice-swap';
import type { AppContext } from '../../src/services/context';
import { AppError } from '../../src/services/errors';
import { stores } from '../../src/services/repo';
import { memoryKV, memoryLocker } from '../../src/services/storage';
import { VoiceSwapSession, addVoiceSpeaker, removeVoiceSpeaker, updateVoiceSpeaker, voiceEnroll, voiceHealth, voicePreview } from '../../src/services/voice-swap-service';

const RATE = VOICE_SWAP.sampleRate;
const vec = (n: number, v = 0.1) => Array.from({ length: n }, (_, i) => v + i / 1000);

function speaker(over: Partial<VoiceSpeaker> = {}): VoiceSpeaker {
  return { id: 'vs_a', name: '梁文道', voice: 'zh', embedding: vec(192), tone: vec(256), enabled: true, createdAt: 1, ...over };
}

describe('换声：设置与黑名单的校验', () => {
  it('延后秒数夹在 3–6 秒、按 0.5 秒取整；读不懂的回默认', () => {
    expect(clampVoiceDelay(4)).toBe(4);
    expect(clampVoiceDelay(1)).toBe(3);
    expect(clampVoiceDelay(99)).toBe(6);
    expect(clampVoiceDelay(4.3)).toBe(4.5);
    expect(clampVoiceDelay('5')).toBe(VOICE_SWAP.delay.defaultSec);
    expect(clampVoiceDelay(NaN)).toBe(VOICE_SWAP.delay.defaultSec);
  });

  it('设置：缺的、乱的字段回默认', () => {
    expect(sanitizeVoiceSwapSettings(undefined)).toEqual(DEFAULT_SETTINGS.voiceSwap);
    expect(sanitizeVoiceSwapSettings({ enabled: false, delaySec: 5, sensitivity: 'strict', frameHeight: 1080, badge: false })).toEqual({ enabled: false, delaySec: 5, sensitivity: 'strict', frameHeight: 1080, badge: false });
    expect(sanitizeVoiceSwapSettings({ sensitivity: 'reckless', frameHeight: 4320, badge: 'yes' })).toEqual(DEFAULT_SETTINGS.voiceSwap);
  });

  it('黑名单：向量不合格、没名字、ID 重复的条目丢掉；名字去掉控制字符并截短', () => {
    const good = speaker();
    const state = sanitizeVoiceSwapState({
      speakers: [
        good,
        { ...good, id: 'vs_b', embedding: [1, 2, 'x'] },
        { ...good, id: 'vs_c', tone: [] },
        { ...good, id: 'vs_d', name: ' \n ' },
        { ...good },
        { ...good, id: 'bad id!' },
        { ...good, id: 'vs_e', voice: '../etc' },
        { ...good, id: 'vs_f', name: `道\u0000长${'很'.repeat(60)}`, enabled: false, speechSec: 21.5, selfMin: 0.71, selfMean: Infinity },
        null,
        'x',
      ],
    });
    expect(state.speakers.map((s) => s.id)).toEqual(['vs_a', 'vs_f']);
    expect(state.speakers[1]).toMatchObject({ enabled: false, speechSec: 21.5, selfMin: 0.71 });
    expect(state.speakers[1]!.selfMean).toBeUndefined();
    expect(state.speakers[1]!.name.length).toBe(VOICE_SWAP.maxNameLength);
    expect(state.speakers[1]!.name.startsWith('道 长')).toBe(true);
    expect(sanitizeVoiceSwapState(undefined)).toEqual({ speakers: [] });
    expect(sanitizeVoiceSwapState({ speakers: 'no' })).toEqual({ speakers: [] });
    expect(speakerNames(state)).toEqual({ vs_a: '梁文道', vs_f: state.speakers[1]!.name });
    expect(cleanSpeakerName(42)).toBe('');
  });

  it('黑名单最多留 maxSpeakers 个', () => {
    const many = Array.from({ length: VOICE_SWAP.maxSpeakers + 5 }, (_, i) => speaker({ id: `vs_${i}` }));
    expect(sanitizeVoiceSwapState({ speakers: many }).speakers).toHaveLength(VOICE_SWAP.maxSpeakers);
  });
});

describe('换声：声音的编解码与重采样', () => {
  it('浮点 ↔ 16 位 PCM 的 base64 来回一致（超出 ±1 的削平）', () => {
    const x = new Float32Array([0, 0.5, -0.5, 1, -1, 2, -2, 0.123]);
    const back = pcmBase64ToFloat(floatToPcmBase64(x));
    expect(back).toHaveLength(x.length);
    for (let i = 0; i < x.length; i++) expect(back[i]!).toBeCloseTo(Math.max(-1, Math.min(1, x[i]!)), 3);
  });

  it('48000 → 22050：不引入时间差（第 n 个输出对应输入的第 n × 48000 ÷ 22050 个样本的时刻）', () => {
    const inRate = 48000;
    const f = 440;
    const input = new Float32Array(inRate);
    for (let i = 0; i < input.length; i++) input[i] = Math.sin((2 * Math.PI * f * i) / inRate);
    const out = new StreamResampler(inRate, RATE).push(input);
    expect(out.length).toBeGreaterThan(RATE * 0.99);
    let worst = 0;
    for (let n = 200; n < out.length - 200; n++) worst = Math.max(worst, Math.abs(out[n]! - Math.sin((2 * Math.PI * f * n) / RATE)));
    expect(worst).toBeLessThan(2e-3);
  });

  it('44100 → 22050 也对得上；高于新采样率一半的声音被滤掉', () => {
    const inRate = 44100;
    const low = new Float32Array(inRate);
    const high = new Float32Array(inRate);
    for (let i = 0; i < inRate; i++) {
      low[i] = Math.sin((2 * Math.PI * 1000 * i) / inRate);
      high[i] = Math.sin((2 * Math.PI * 15000 * i) / inRate);
    }
    const a = new StreamResampler(inRate, RATE).push(low);
    let worst = 0;
    for (let n = 200; n < a.length - 200; n++) worst = Math.max(worst, Math.abs(a[n]! - Math.sin((2 * Math.PI * 1000 * n) / RATE)));
    expect(worst).toBeLessThan(2e-3);
    const b = new StreamResampler(inRate, RATE).push(high);
    let peak = 0;
    for (let n = 200; n < b.length - 200; n++) peak = Math.max(peak, Math.abs(b[n]!));
    expect(peak).toBeLessThan(0.01);
  });

  it('分几次喂和一次喂完，结果一样；直流增益是 1', () => {
    const input = new Float32Array(48000);
    for (let i = 0; i < input.length; i++) input[i] = Math.sin(i / 7) * 0.5 + 0.25;
    const whole = new StreamResampler(48000, RATE).push(input);
    const rs = new StreamResampler(48000, RATE);
    const parts: number[] = [];
    for (let at = 0; at < input.length; ) {
      const n = Math.min(input.length - at, 1 + ((at * 7919) % 5000));
      parts.push(...rs.push(input.subarray(at, at + n)));
      at += n;
    }
    expect(parts).toHaveLength(whole.length);
    for (let i = 0; i < whole.length; i++) expect(parts[i]!).toBeCloseTo(whole[i]!, 6);
    const dc = new StreamResampler(48000, RATE).push(new Float32Array(20000).fill(0.5));
    expect(dc[dc.length - 1]!).toBeCloseTo(0.5, 4);
  });
});

describe('换声：切块', () => {
  it('块长、前后文、交叠都是换声模型帧移的整数倍', () => {
    for (const n of [VOICE_CHUNK.len, VOICE_CHUNK.context, VOICE_CHUNK.fade]) expect(n % VOICE_SWAP.hop).toBe(0);
    expect(VOICE_CHUNK.sec).toBeCloseTo(1, 1);
  });

  it('每块带前后文；第一块前面没有前文；要等后文到了才交出去', () => {
    const { len, context, fade } = VOICE_CHUNK;
    const stream = new Float32Array(len * 3 + context);
    for (let i = 0; i < stream.length; i++) stream[i] = i;
    const ck = new VoiceChunker();
    expect(ck.push(stream.subarray(0, len + context - 1))).toEqual([]);
    const jobs = [...ck.push(stream.subarray(len + context - 1, len + context)), ...ck.push(stream.subarray(len + context))];
    expect(jobs.map((j) => j.seq)).toEqual([0, 1, 2]);
    expect(jobs[0]).toMatchObject({ chunkStart: 0, chunkLen: len, keepStart: 0, keepLen: len + fade });
    expect(jobs[0]!.piece).toHaveLength(len + context);
    expect(jobs[0]!.piece[0]).toBe(0);
    for (const j of jobs.slice(1)) {
      expect(j).toMatchObject({ chunkStart: context, chunkLen: len, keepStart: context, keepLen: len + fade });
      expect(j.piece).toHaveLength(len + 2 * context);
      // 这一块的第一个样本就是流里的第 seq × len 个
      expect(j.piece[j.chunkStart]).toBe(j.seq * len);
      expect(j.keepStart + j.keepLen).toBeLessThanOrEqual(j.piece.length);
    }
  });

  it('零零碎碎地喂和一次喂完，切出来的块一样', () => {
    const { len } = VOICE_CHUNK;
    const stream = new Float32Array(len * 5);
    for (let i = 0; i < stream.length; i++) stream[i] = Math.sin(i / 11);
    const whole = new VoiceChunker().push(stream);
    const ck = new VoiceChunker();
    const pieces = [];
    for (let at = 0; at < stream.length; at += 1873) pieces.push(...ck.push(stream.subarray(at, Math.min(stream.length, at + 1873))));
    expect(pieces.map((j) => j.seq)).toEqual(whole.map((j) => j.seq));
    for (let i = 0; i < whole.length; i++) expect(Array.from(pieces[i]!.piece)).toEqual(Array.from(whole[i]!.piece));
  });
});

describe('换声：取声音时的精确计时', () => {
  it('时钟值 + 粗略时间 → 这个缓冲第一个样本是第几个样本，一个都不差', () => {
    const sr = 48000;
    const clockStart = 2400;
    for (const frame of [2400, 2400 + 4096, 2400 + 48000 * 3 + 123, 2400 + 48000 * 600 + 47999]) {
      const rampValue = Math.fround(((frame - clockStart) % sr) / sr);
      for (const err of [-0.3, 0, 0.3]) expect(tapStartFrame(rampValue, sr, clockStart, frame / sr + err)).toBe(frame);
    }
  });

  it('前后两个缓冲：接得上就接；缺一小截补上、时间轴不动；缺得多或时间倒走就另起一段', () => {
    expect(tapJoin(undefined, 5000, 2048)).toEqual({ kind: 'first' });
    expect(tapJoin(8192, 8192, 2048)).toEqual({ kind: 'joined' });
    // Chromium 主线程忙时一次丢 128 个样本
    expect(tapJoin(8192, 8320, 2048)).toEqual({ kind: 'patch', frames: 128 });
    expect(tapJoin(8192, 8192 + 2048, 2048)).toEqual({ kind: 'patch', frames: 2048 });
    expect(tapJoin(8192, 8192 + 2049, 2048)).toEqual({ kind: 'restart' });
    expect(tapJoin(8192, 8192 + 8192, 2048)).toEqual({ kind: 'restart' });
    expect(tapJoin(8192, 8064, 2048)).toEqual({ kind: 'restart' });
  });

  it('补缺口：从缺口前的样本直线连到缺口后的样本，两头都不跳', () => {
    const fill = bridgeGap(0.2, -0.4, 5);
    expect(fill).toHaveLength(5);
    expect(fill[0]).toBeCloseTo(0.1, 6);
    expect(fill[4]).toBeCloseTo(-0.3, 6);
    for (let i = 1; i < fill.length; i++) expect(fill[i]! - fill[i - 1]!).toBeCloseTo(-0.1, 6);
    expect(bridgeGap(1, 1, 0)).toHaveLength(0);
  });
});

describe('换声：这一块换不换', () => {
  const t = voiceThresholds('normal');
  const s = (window: number, chunk: number, id = 'a') => ({ id, window, chunk });

  it('两个相似度都过阈值才换', () => {
    expect(decideVoice([s(t.window + 0.01, t.chunk + 0.01)], true, undefined, 'normal')).toMatchObject({ speakerId: 'a', reason: 'match' });
    expect(decideVoice([s(t.window - 0.01, 0.9)], true, undefined, 'normal')).toMatchObject({ reason: 'below' });
    expect(decideVoice([s(0.9, t.chunk - 0.01)], true, undefined, 'normal').speakerId).toBeUndefined();
  });

  it('没人说话、黑名单是空的、分数是 NaN：放原声', () => {
    expect(decideVoice([s(0.9, 0.9)], false, undefined, 'normal')).toEqual({ reason: 'silence' });
    expect(decideVoice([], true, undefined, 'normal')).toEqual({ reason: 'empty' });
    expect(decideVoice([s(NaN, 0.9)], true, undefined, 'normal')).toEqual({ reason: 'below' });
  });

  it('上一块已经在换同一个人：阈值放宽一点；换成别人不放宽', () => {
    const near = s(t.window - VOICE_SWAP.hysteresis / 2, t.chunk - VOICE_SWAP.hysteresis / 2);
    expect(decideVoice([near], true, undefined, 'normal').reason).toBe('below');
    expect(decideVoice([near], true, 'a', 'normal').reason).toBe('match');
    expect(decideVoice([near], true, 'b', 'normal').reason).toBe('below');
  });

  it('几个人里取最像的那个；严格 > 适中 > 宽松', () => {
    expect(decideVoice([s(0.6, 0.6, 'a'), s(0.8, 0.7, 'b')], true, undefined, 'normal')).toMatchObject({ speakerId: 'b', best: { id: 'b' } });
    expect(voiceThresholds('strict').window).toBeGreaterThan(voiceThresholds('normal').window);
    expect(voiceThresholds('normal').window).toBeGreaterThan(voiceThresholds('loose').window);
    const mid = s(0.58, 0.45);
    expect(decideVoice([mid], true, undefined, 'strict').reason).toBe('below');
    expect(decideVoice([mid], true, undefined, 'normal').reason).toBe('match');
  });

  it('黑名单里有几个人：逐个看谁过了线——另一个人"带前后文的"分数略高但自己没过线，不能把过线的这个人挡掉', () => {
    const a = { id: 'a', window: 0.6, chunk: 0.3 };
    const b = { id: 'b', window: 0.58, chunk: 0.5 };
    expect(decideVoice([a, b], true, undefined, 'normal')).toEqual({ speakerId: 'b', reason: 'match', best: b });
    // 都没过线：不换，报出最像的那个（界面上显示）
    expect(decideVoice([a, { ...b, chunk: 0.3 }], true, undefined, 'normal')).toEqual({ reason: 'below', best: a });
    // 放宽只给上一块在换的那个人
    const t = voiceThresholds('normal');
    const nearly = { id: 'b', window: t.window - 0.02, chunk: t.chunk - 0.02 };
    expect(decideVoice([a, nearly], true, 'b', 'normal')).toMatchObject({ speakerId: 'b', reason: 'match' });
    expect(decideVoice([a, nearly], true, 'a', 'normal').reason).toBe('below');
  });

  it('来不来得及：剩的时间不到"平时换一块的用时 × 1.25 + 余量"就不换', () => {
    expect(worthConverting(2000, 500)).toBe(true);
    expect(worthConverting(600, 500)).toBe(false);
    expect(worthConverting(700, undefined)).toBe(true);
    expect(worthConverting(100, undefined)).toBe(false);
  });
});

describe('换声：原声什么时候让开', () => {
  it('单独一块：开头降到 0，结尾回到 1', () => {
    expect(duckPlan(undefined, 10, 1, 0.02)).toEqual({
      events: [
        { at: 10, value: 1, ramp: false },
        { at: 10.02, value: 0, ramp: true },
        { at: 11, value: 0, ramp: false },
        { at: 11.02, value: 1, ramp: true },
      ],
    });
  });

  it('紧接着上一块：取消上一块排好的回升，接着保持 0', () => {
    const plan = duckPlan(10, 10, 1, 0.02);
    expect(plan.cancelFrom).toBe(10);
    expect(plan.events).toEqual([
      { at: 10, value: 0, ramp: false },
      { at: 11, value: 0, ramp: false },
      { at: 11.02, value: 1, ramp: true },
    ]);
    // 中间隔了一块没换的：不算紧接着
    expect(duckPlan(9, 10, 1, 0.02).cancelFrom).toBeUndefined();
    // 上一块被收短了（提前结束）：也不算紧接着
    expect(duckPlan(9.7, 10, 1, 0.02).cancelFrom).toBeUndefined();
  });
});

describe('换声：循环播放绕回开头不算拖动', () => {
  it('从结尾跳到开头才算；中途拖回开头、从结尾拖到中间、时长不知道、太短的片子都不算', () => {
    expect(wrappedToStart(23.8, 0.02, 24)).toBe(true);
    expect(wrappedToStart(24, 0, 24)).toBe(true);
    expect(wrappedToStart(12, 0, 24)).toBe(false);
    expect(wrappedToStart(23.8, 10, 24)).toBe(false);
    expect(wrappedToStart(23.8, 0, NaN)).toBe(false);
    expect(wrappedToStart(23.8, 0, Infinity)).toBe(false);
    expect(wrappedToStart(0.9, 0, 0.9)).toBe(false);
  });

  it('绕回开头时声音是不是接着来的：一直在放的循环、刚放完尾巴还没放完就重播——是；放完很久才重播、暂停着从结尾拖回开头——不是（照拖动处理）', () => {
    // 没放完过（drainUntil = 0）：看视频是不是在放
    expect(soundContinues(0, 100, false)).toBe(true);
    expect(soundContinues(0, 100, true)).toBe(false);
    // 放完了（drainUntil = 放完那一刻 + 延后 + 一点余量）：尾巴还没放完就是接着的，不管这一刻视频算不算暂停
    expect(soundContinues(104.3, 101, true)).toBe(true);
    expect(soundContinues(104.3, 101, false)).toBe(true);
    // 尾巴放完、钟停了之后才点重播（这时视频已经不算暂停）：不是接着的
    expect(soundContinues(104.3, 104.31, false)).toBe(false);
    expect(soundContinues(104.3, 104.31, true)).toBe(false);
  });
});

describe('换声：延后的原声跟着现在的音量', () => {
  const D = 4;
  const M = VOICE_SWAP.volume.marginSec;

  it('音量没变过：不动（乘 1）；一直静音着：0', () => {
    expect(volumePlan([{ at: 0, level: 0.8 }], 100, D, M)).toEqual({ value: 1, events: [] });
    expect(volumePlan([{ at: 0, level: 0 }], 100, D, M)).toEqual({ value: 0, events: [] });
    expect(volumePlan([], 100, D, M)).toEqual({ value: 1, events: [] });
  });

  it('点了静音：立刻是 0（不用等延后的那几秒）；一直静音着就一直是 0', () => {
    const plan = volumePlan([{ at: 0, level: 1 }, { at: 100, level: 0 }], 100, D, M);
    expect(plan.value).toBe(0);
    expect(plan.events).toEqual([]);
  });

  it('静音了很久再取消：延后线里那几秒是空的，保持 0；过了延后的秒数（再多等一点余量）才回到 1', () => {
    const plan = volumePlan([{ at: 0, level: 1 }, { at: 100, level: 0 }, { at: 110, level: 1 }], 110, D, M);
    expect(plan.value).toBe(0);
    expect(plan.events).toHaveLength(1);
    expect(plan.events[0]!.value).toBe(1);
    expect(plan.events[0]!.at).toBeCloseTo(110 + D + M, 9);
  });

  it('只静音了一下（比延后的秒数短）就取消：延后线里静音之前取的声音还在，马上有声；静音时取的那一截到出口时是空的（前后各留余量）', () => {
    const plan = volumePlan([{ at: 0, level: 1 }, { at: 100, level: 0 }, { at: 101, level: 1 }], 101, D, M);
    expect(plan.value).toBe(1);
    expect(plan.events.map((e) => e.value)).toEqual([0, 1]);
    expect(plan.events[0]!.at).toBeCloseTo(100 + D - M, 9);
    expect(plan.events[1]!.at).toBeCloseTo(101 + D + M, 9);
  });

  it('调低音量：延后线里是按原来的音量取的，立刻按比例压下来；等新音量的声音到了出口（多等一点余量）再回到 1', () => {
    const plan = volumePlan([{ at: 0, level: 1 }, { at: 50, level: 0.25 }], 50.01, D, M);
    expect(plan.value).toBeCloseTo(0.25, 9);
    expect(plan.events).toHaveLength(1);
    expect(plan.events[0]!.value).toBe(1);
    expect(plan.events[0]!.at).toBeCloseTo(50 + D + M, 9);
  });

  it('调高音量：立刻按比例放大；在新音量的声音到出口之前（提前一点余量）就回到 1——宁可轻一下，不可爆一声', () => {
    const plan = volumePlan([{ at: 0, level: 0.25 }, { at: 50, level: 1 }], 50.01, D, M);
    expect(plan.value).toBeCloseTo(4, 9);
    expect(plan.events).toHaveLength(1);
    expect(plan.events[0]!.value).toBe(1);
    expect(plan.events[0]!.at).toBeCloseTo(50 + D - M, 9);
  });

  it('拖着音量条连着变：任何时刻都不超过"现在的音量 ÷ 那段声音被取走时的音量"，每个变化点附近取两边里小的', () => {
    const history = [
      { at: 0, level: 0.2 },
      { at: 10, level: 0.8 },
      { at: 10.02, level: 0.1 },
      { at: 10.05, level: 0.5 },
    ];
    const now = 10.06;
    const plan = volumePlan(history, now, D, M);
    const current = 0.5;
    const captured = (t: number) => history.filter((h, i) => i === 0 || h.at <= t).at(-1)!.level;
    const scheduled = (t: number) => plan.events.filter((e) => e.at <= t).at(-1)?.value ?? plan.value;
    for (let t = now; t < now + D + 1; t += 0.003) {
      let limit = Infinity;
      for (let d = -M; d <= M + 1e-9; d += 0.004) limit = Math.min(limit, current / captured(t + d - D));
      expect(scheduled(t)).toBeLessThanOrEqual(limit + 1e-9);
    }
    // 全部过去之后回到 1
    expect(scheduled(now + D + 1)).toBe(1);
    // 时间是排好序的
    expect(plan.events.map((e) => e.at)).toEqual([...plan.events.map((e) => e.at)].sort((a, b) => a - b));
  });

  it('音量低于下限当静音', () => {
    const tiny = VOICE_SWAP.volume.min / 2;
    expect(volumePlan([{ at: 0, level: tiny }, { at: 10, level: 1 }], 10, D, M).value).toBe(0);
    expect(volumePlan([{ at: 0, level: 1 }, { at: 10, level: tiny }], 10, D, M).value).toBe(0);
  });

  it('"回到正常"的那一步不因为小数的舍入丢掉：变化发生在哪一秒，之后都要回到 1', () => {
    // 252 + 4 + 0.08 再减 0.08 不正好等于 256：换个写法比较就会把最后一步判到另一边（真出过）
    for (const at of [252, 0.1, 0.7, 3.3, 17.9, 1234.56, 86399.99]) {
      for (const delay of [3, 3.5, 4, 4.5, 5, 5.5, 6]) {
        const down = volumePlan([{ at: 0, level: 1 }, { at, level: 0.5 }], at, delay, M);
        expect(down.value).toBeCloseTo(0.5);
        expect(down.events[down.events.length - 1]?.value, `调低：${at} 秒、延后 ${delay}`).toBe(1);
        const up = volumePlan([{ at: 0, level: 0.5 }, { at, level: 1 }], at, delay, M);
        expect(up.events[up.events.length - 1]?.value, `调高：${at} 秒、延后 ${delay}`).toBe(1);
        // 静音了很久再取消：也要回到 1，不然一直没声
        const unmute = volumePlan([{ at: 0, level: 0 }, { at, level: 1 }], at, delay, M);
        expect(unmute.value).toBe(0);
        expect(unmute.events[unmute.events.length - 1]?.value, `取消静音：${at} 秒、延后 ${delay}`).toBe(1);
      }
    }
  });

  describe('记音量的变化', () => {
    it('没变不记；变了记一条；已经完全放过去的丢掉', () => {
      const h = [{ at: 0, level: 1 }];
      expect(noteVolume(h, 10, 1, D, M)).toBe(false);
      expect(noteVolume(h, 10, 0.5, D, M)).toBe(true);
      expect(h).toEqual([{ at: 0, level: 1 }, { at: 10, level: 0.5 }]);
      // 过了延后的秒数：音量 1 时取的声音已经放完，那一条不用留
      expect(noteVolume(h, 10 + D + M + 0.01, 0.8, D, M)).toBe(true);
      expect(h).toEqual([{ at: 10, level: 0.5 }, { at: 10 + D + M + 0.01, level: 0.8 }]);
    });

    it('暂停着（钟停在同一刻）来回拖音量条几百次：只留"之前的音量"和最后一个，延后线里那几秒按之前的音量补，不会爆一声', () => {
      const h = [{ at: 0, level: 1 }];
      const now = 50;
      for (let i = 0; i < 600; i++) noteVolume(h, now, 0.05 + (i % 19) / 20, D, M);
      noteVolume(h, now, 0.5, D, M);
      expect(h).toEqual([{ at: 0, level: 1 }, { at: now, level: 0.5 }]);
      // 继续播放：延后线里是音量 1 时取的，乘 0.5；绝不是 0.5 ÷ 0.05 = 10 倍
      expect(volumePlan(h, now, D, M).value).toBeCloseTo(0.5);
      // 暂停着拖了一圈又回到原来的音量：等于没变
      noteVolume(h, now, 1, D, M);
      expect(h).toEqual([{ at: 0, level: 1 }]);
    });

    it('播放着一直拖音量条、记满了：最早的两段并成一段，按两段里大的那个音量算——任何时刻都不超过"现在的音量 ÷ 取走时的音量"', () => {
      const h = [{ at: 0, level: 1 }];
      const levels: { at: number; level: number }[] = [{ at: -Infinity, level: 1 }];
      let t = 100;
      // 4 秒里变 400 次（比最多记的条数多），音量在 0.1–1 之间来回
      for (let i = 0; i < 400; i++) {
        t += 0.01;
        const level = 0.1 + 0.9 * Math.abs(Math.sin(i / 7));
        if (noteVolume(h, t, level, D, M)) levels.push({ at: t, level });
      }
      expect(h.length).toBeLessThanOrEqual(VOICE_SWAP.volume.maxHistory);
      const current = levels[levels.length - 1]!.level;
      const capturedAt = (time: number) => levels.filter((l) => l.at <= time).pop()!.level;
      const plan = volumePlan(h, t, D, M);
      const valueAt = (time: number) => [{ at: -Infinity, value: plan.value }, ...plan.events].filter((e) => e.at <= time).pop()!.value;
      // 出口上 time 时刻放的是 time − 延后 时取的声音
      for (let time = t; time < t + D + 1; time += 0.003) {
        expect(valueAt(time)).toBeLessThanOrEqual(current / capturedAt(time - D) + 1e-9);
      }
      expect(plan.events[plan.events.length - 1]?.value).toBe(1);
    });
  });
});

describe('换声：说话人交替处收边', () => {
  /** 一段"说话声"：from–to 秒是响的，其余是很轻的底噪 */
  function speech(parts: [number, number][], sec = VOICE_CHUNK.len / RATE, noise = 0.0005): Float32Array {
    const x = new Float32Array(Math.round(sec * RATE));
    for (let i = 0; i < x.length; i++) {
      const t = i / RATE;
      const loud = parts.some(([a, b]) => t >= a && t < b);
      x[i] = loud ? 0.3 * Math.sin(2 * Math.PI * 180 * t) : noise * Math.sin(2 * Math.PI * 50 * t);
    }
    return x;
  }
  const near = (v: number | undefined, sec: number) => Math.abs((v ?? -1e9) / RATE - sec) < 0.02;

  it('找停顿：连着安静 120 毫秒以上才算；一直有声（或背景音乐一直响）找不到', () => {
    const x = speech([[0, 0.18], [0.4, 0.7], [0.76, 1]]);
    const pauses = findPauses(x, 0, x.length);
    // 0.18–0.40 是停顿；0.70–0.76 只有 60 毫秒，不算
    expect(pauses).toHaveLength(1);
    expect(near(pauses[0]!.start, 0.18)).toBe(true);
    expect(near(pauses[0]!.end, 0.4)).toBe(true);
    expect(findPauses(speech([[0, 1]]), 0, x.length)).toEqual([]);
    // 底噪大（背景音乐）：响度没掉到最响处的一成以下，不算停顿
    expect(findPauses(speech([[0, 0.18], [0.4, 1]], undefined, 0.08), 0, x.length)).toEqual([]);
    // 只看指定的那一段；范围越界不出错
    expect(findPauses(x, Math.round(0.45 * RATE), x.length)).toEqual([]);
    expect(findPauses(x, -5, x.length + 999)).toHaveLength(1);
    expect(findPauses(new Float32Array(0), 0, 0)).toEqual([]);
  });

  it('收到哪儿：头只看靠前的停顿、尾只看靠后的停顿，都收到停顿的中点；没有合适的就不收', () => {
    const L = VOICE_CHUNK.len;
    const at = (a: number, b: number) => ({ start: Math.round(a * RATE), end: Math.round(b * RATE) });
    const head = turnTrim([at(0.18, 0.4)], L);
    expect(near(head.head, 0.29)).toBe(true);
    expect(head.tail).toBeUndefined();
    const tail = turnTrim([at(0.7, 0.9)], L);
    expect(tail.head).toBeUndefined();
    expect(near(tail.tail, 0.8)).toBe(true);
    // 正中间的停顿离两头都远：不知道该归哪边，不收
    expect(turnTrim([at(0.47, 0.6)], L)).toEqual({});
    const both = turnTrim([at(0.1, 0.24), at(0.3, 0.44), at(0.62, 0.76), at(0.8, 0.94)], L);
    expect(near(both.head, 0.17)).toBe(true);
    expect(near(both.tail, 0.87)).toBe(true);
    expect(turnTrim([], L)).toEqual({});
  });

  it('邻块算不算"有人说话但不是他"：没匹配上的算（是别人，或拿不准）；匹配上的、没人说话的、出错的不算', () => {
    const d = (window: number, speechOn = true) => decideVoice([{ id: 'a', window, chunk: window }], speechOn, undefined, 'normal');
    expect(someoneElseSpeaking(d(0.3))).toBe(true);
    expect(someoneElseSpeaking(d(voiceThresholds('normal').window - 0.01))).toBe(true);
    expect(someoneElseSpeaking(d(0.9))).toBe(false);
    expect(someoneElseSpeaking(d(0.3, false))).toBe(false);
    expect(someoneElseSpeaking({ reason: 'companion' })).toBe(false);
    expect(someoneElseSpeaking({ reason: 'late' })).toBe(false);
  });
});

describe('换声：延后的画面', () => {
  it('存多大的图：不超过视频本身、屏幕上显示的像素、设置的上限；保持比例、取偶数', () => {
    expect(delayedFrameSize(1920, 1080, 1280, 720, 1, 720)).toEqual({ width: 1280, height: 720 });
    expect(delayedFrameSize(1920, 1080, 640, 360, 1, 1080)).toEqual({ width: 640, height: 360 });
    expect(delayedFrameSize(1920, 1080, 640, 360, 2, 1080)).toEqual({ width: 1280, height: 720 });
    expect(delayedFrameSize(640, 360, 1920, 1080, 2, 1080)).toEqual({ width: 640, height: 360 });
    expect(delayedFrameSize(1080, 1920, 405, 720, 1, 720)).toEqual({ width: 406, height: 720 });
    expect(delayedFrameSize(0, 0, 100, 100, 1, 720)).toEqual({ width: 0, height: 0 });
  });

  it('两帧最少隔多久：不超过最高帧率；图太大时降帧率，延后的画面不超过内存上限', () => {
    const fps30 = 1 / VOICE_SWAP.frame.maxFps;
    expect(frameMinInterval(640, 360, 4)).toBeCloseTo(fps30 * 0.9, 5);
    const big = frameMinInterval(1920, 1080, 4);
    expect(big).toBeGreaterThan(fps30);
    const frames = (4 + 0.5) / (big / 0.9);
    expect(frames * 1920 * 1080 * 4).toBeLessThanOrEqual(VOICE_SWAP.frame.maxBytes * 1.01);
  });

  it('队列留多少帧：每一档延后秒数下，最高帧率的这几秒画面都存得下；按短的秒数算的容量给长的用，到点的画面早被挤掉了（所以改了延后要重建队列）', () => {
    const { minSec, maxSec, stepSec } = VOICE_SWAP.delay;
    const fps = VOICE_SWAP.frame.maxFps;
    for (let d = minSec; d <= maxSec; d += stepSec) expect(frameQueueCapacity(d)).toBeGreaterThanOrEqual(Math.ceil(d * fps) + 1);
    /** 按最高帧率连着放 12 秒，延后 delay 秒：每帧到点时队里还有没有它（时间以帧为单位数，免得小数舍入） */
    const shown = (capacity: number, delay: number) => {
      const q = new FrameQueue<number>(() => undefined, capacity);
      let hits = 0;
      for (let i = 0; i < 12 * fps; i++) {
        q.push(i, i);
        if (q.take(i, delay * fps)) hits++;
      }
      return hits;
    };
    // 队列按 6 秒建的：延后 6 秒之后每一帧都等得到
    expect(shown(frameQueueCapacity(maxSec), maxSec)).toBe((12 - maxSec) * fps);
    // 还是按 3 秒建的那个队列：一帧都等不到——画面停住（改延后时不重建就是这样）
    expect(shown(frameQueueCapacity(minSec), maxSec)).toBe(0);
  });

  it('排队：到了"原本的时间 + 延后"才显示；更早的丢掉并释放；放不下时丢最早的', () => {
    const closed: string[] = [];
    const q = new FrameQueue<string>((f) => closed.push(f), 3);
    q.push(0, 'a');
    q.push(0.04, 'b');
    q.push(0.08, 'c');
    expect(q.take(3.9, 4)).toBeUndefined();
    expect(q.take(4.05, 4)).toEqual({ at: 0.04, frame: 'b' });
    expect(closed).toEqual(['a']);
    expect(q.size).toBe(1);
    q.push(0.12, 'd');
    q.push(0.16, 'e');
    q.push(0.2, 'f');
    expect(q.dropped).toBe(1);
    expect(closed).toEqual(['a', 'c']);
    expect(q.spanSec).toBeCloseTo(0.08, 5);
    q.clear();
    expect(closed).toEqual(['a', 'c', 'd', 'e', 'f']);
    expect(q.size).toBe(0);
  });
});

describe('换声：伴随服务的回应当不可信输入校验', () => {
  const ok = { ok: true, app: 'tubemuse-voice', version: '0.1.0', protocol: VOICE_SWAP.protocol, sampleRate: RATE, hop: VOICE_SWAP.hop, ready: true, device: 'cpu', voices: [{ id: 'zh', label: '中文女声' }, { id: 'bad id', label: 'x' }, { id: 'en-us' }] };

  it('健康检查：就绪 / 还在载入 / 模型没载入 / 版本对不上 / 不是我们的服务', () => {
    expect(parseHealth(ok)).toMatchObject({ state: 'ok', device: 'cpu', voices: [{ id: 'zh', label: '中文女声' }, { id: 'en-us', label: 'en-us' }] });
    expect(parseHealth({ ...ok, ready: false, loading: true }).state).toBe('loading');
    expect(parseHealth({ ...ok, ready: false, error: 'FileNotFoundError: checkpoint' })).toMatchObject({ state: 'error', message: expect.stringContaining('FileNotFoundError') });
    expect(parseHealth({ ...ok, protocol: 2 }).state).toBe('mismatch');
    expect(parseHealth({ ...ok, sampleRate: 16000 }).state).toBe('mismatch');
    expect(parseHealth({ hello: 'world' }).state).toBe('mismatch');
    expect(parseHealth(null).state).toBe('mismatch');
    expect(parseHealth({ ...ok, voices: [] }).state).toBe('error');
  });

  it('派生的替换音（"中文男声"，DECISIONS §106）：照伴随服务报的顺序收下，第一个仍是默认的"中文女声"', () => {
    const voices = [
      { id: 'zh', label: '中文女声' },
      { id: 'zh-male', label: '中文男声' },
      { id: 'en-us', label: '英语 · 美式' },
    ];
    const health = parseHealth({ ...ok, version: '0.2.0', voices });
    expect(health).toMatchObject({ state: 'ok', version: '0.2.0' });
    expect(health.voices).toEqual(voices);
    // 旧版伴随服务（没有"中文男声"）照样能用：少一个选项而已
    expect(parseHealth({ ...ok, voices: [voices[0], voices[2]] }).voices.map((v) => v.id)).toEqual(['zh', 'en-us']);
  });

  it('声纹、分数、换好的声音：格式不对就不用', () => {
    expect(parseEnroll({ ok: true, embedding: vec(192), tone: vec(256), speechSec: 20, selfMin: 0.7, selfMean: 0.8 })).toMatchObject({ speechSec: 20, selfMin: 0.7 });
    expect(parseEnroll({ ok: true, embedding: vec(192) })).toBeUndefined();
    expect(parseEnroll({ ok: false })).toBeUndefined();
    expect(parseScore({ ok: true, speech: true, scores: [{ id: 'a', window: 0.7, chunk: 0.6 }, { id: 'zz', window: 1, chunk: 1 }, { id: 'a', window: 'x', chunk: 1 }] }, ['a'])).toEqual({ speech: true, scores: [{ id: 'a', window: 0.7, chunk: 0.6 }] });
    expect(parseScore({ ok: true, scores: [] }, ['a'])).toBeUndefined();
    const pcm = floatToPcmBase64(new Float32Array(100));
    expect(parseConvert({ ok: true, pcm }, 100)).toBe(pcm);
    expect(parseConvert({ ok: true, pcm }, 99)).toBeUndefined();
    expect(parseConvert({ ok: true, pcm: '<script>' }, 100)).toBeUndefined();
  });

  it('健康检查带着向量维数；黑名单里维数对不上的人（换过模型）不算数，不知道维数时不拦', () => {
    const h = parseHealth({ ...HEALTH, embeddingDim: 192, toneDim: 256 });
    expect(h.dims).toEqual({ embedding: 192, tone: 256 });
    expect(parseHealth({ ...HEALTH, embeddingDim: 'x', toneDim: 256 }).dims).toBeUndefined();
    expect(speakerFits(speaker(), h.dims)).toBe(true);
    expect(speakerFits(speaker({ embedding: vec(64) }), h.dims)).toBe(false);
    expect(speakerFits(speaker({ tone: vec(128) }), h.dims)).toBe(false);
    expect(speakerFits(speaker({ embedding: vec(64) }), undefined)).toBe(true);
  });

  it('空消息（ping）：认得，什么都不带', () => {
    expect(parseVoicePortRequest({ type: 'ping', pcm: 'x' })).toEqual({ type: 'ping' });
  });

  it('页面发来的块：编号、位置、长度都要在范围里', () => {
    const max = VOICE_CHUNK.len + 2 * VOICE_CHUNK.context;
    const good = { type: 'chunk', epoch: 1, seq: 2, pcm: floatToPcmBase64(new Float32Array(max)), chunkStart: VOICE_CHUNK.context, chunkLen: VOICE_CHUNK.len, keepStart: VOICE_CHUNK.context, keepLen: VOICE_CHUNK.len + VOICE_CHUNK.fade, budgetMs: 1200 };
    expect(parseVoicePortRequest(good)).toEqual(good);
    expect(parseVoicePortRequest({ type: 'reset' })).toEqual({ type: 'reset' });
    expect(parseVoicePortRequest({ type: 'hello' })).toEqual({ type: 'hello' });
    expect(parseVoicePortRequest({ ...good, pcm: floatToPcmBase64(new Float32Array(max + 5000)) })).toBeUndefined();
    expect(parseVoicePortRequest({ ...good, seq: -1 })).toBeUndefined();
    expect(parseVoicePortRequest({ ...good, keepLen: 0 })).toBeUndefined();
    expect(parseVoicePortRequest({ ...good, chunkStart: 1e7 })).toBeUndefined();
    expect(parseVoicePortRequest({ type: 'eval' })).toBeUndefined();
    expect(parseVoicePortRequest(null)).toBeUndefined();
  });
});

// ── 服务层 ──

interface Call {
  url: string;
  init: RequestInit | undefined;
  body: Record<string, unknown> | undefined;
}

function setup(respond: (path: string, body: Record<string, unknown> | undefined, n: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  let now = Date.parse('2026-12-07T08:00:00Z');
  const http = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    calls.push({ url, init, body });
    if (!url.startsWith(ENDPOINTS.voiceCompanion)) throw new Error(`声音发到了伴随服务之外：${url}`);
    return respond(url.slice(ENDPOINTS.voiceCompanion.length), body, calls.length);
  }) as typeof fetch;
  const ctx = { kv: memoryKV(), locker: memoryLocker(), http, now: () => now, endpoints: ENDPOINTS, timeZone: 'Asia/Shanghai' } as unknown as AppContext;
  return { ctx, calls, tick: (ms: number) => (now += ms) };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const HEALTH = { ok: true, app: 'tubemuse-voice', version: '0.1.0', protocol: VOICE_SWAP.protocol, sampleRate: RATE, hop: VOICE_SWAP.hop, ready: true, device: 'cpu', voices: [{ id: 'zh', label: '中文女声' }] };
const PIECE = VOICE_CHUNK.len + 2 * VOICE_CHUNK.context;
const KEEP = VOICE_CHUNK.len + VOICE_CHUNK.fade;
const chunk = (seq: number, budgetMs = 2000, epoch = 1) => ({ type: 'chunk', epoch, seq, pcm: floatToPcmBase64(new Float32Array(PIECE)), chunkStart: VOICE_CHUNK.context, chunkLen: VOICE_CHUNK.len, keepStart: VOICE_CHUNK.context, keepLen: KEEP, budgetMs });
const converted = floatToPcmBase64(new Float32Array(KEEP).fill(0.25));

async function drain(replies: VoicePortReply[], results: number): Promise<void> {
  for (let i = 0; i < 200 && replies.filter((r) => r.type === 'result').length < results; i++) await new Promise((r) => setTimeout(r, 1));
}

describe('换声：启动伴随服务的命令跟着这台电脑的系统写', () => {
  it('认得出 Windows：Chrome 精简过的 UA 里也留着 "Windows NT"；macOS / Linux / ChromeOS 不是', () => {
    expect(isWindowsUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36')).toBe(true);
    for (const ua of [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
      'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
      '',
      undefined,
    ]) expect(isWindowsUserAgent(ua)).toBe(false);
  });

  it('Windows 上是 py 启动器和反斜杠（那里通常没有 python3 这个命令），别的系统是 python3', () => {
    expect(companionCommand('run', true)).toBe('py companion\\run.py');
    expect(companionCommand('install', true)).toBe('py companion\\install.py');
    expect(companionCommand('selftest', false)).toBe('python3 companion/selftest.py');
    const win = companionStartHint(true);
    expect(win).toContain('py companion\\run.py');
    expect(win).toContain('py companion\\install.py');
    expect(win).toContain('cd /d');
    expect(win).not.toContain('python3');
    const mac = companionStartHint(false);
    expect(mac).toContain('python3 companion/run.py');
    expect(mac).not.toContain('py companion\\');
    // 第一次用的人还没有 companion：说清它在 Release 页的哪个文件里
    for (const hint of [win, mac]) expect(hint).toContain('-companion.zip');
  });
});

describe('换声：和本机伴随服务打交道（mock fetch）', () => {
  it('伴随服务的地址是这台电脑自己（127.0.0.1）：声音不出本机', () => {
    const u = new URL(ENDPOINTS.voiceCompanion);
    expect(u.hostname).toBe('127.0.0.1');
    expect(u.protocol).toBe('http:');
  });

  it('健康检查：连不上 → 明说没启动（不抛错）；回的不是 200 → 说不像是伴随服务', async () => {
    const down = setup(() => {
      throw new TypeError('Failed to fetch');
    });
    expect(await voiceHealth(down.ctx)).toMatchObject({ state: 'down', message: expect.stringContaining('没有启动'), voices: [] });
    const up = setup(() => json(HEALTH));
    expect(await voiceHealth(up.ctx)).toMatchObject({ state: 'ok', voices: [{ id: 'zh', label: '中文女声' }] });
    expect(up.calls[0]!.url).toBe(`${ENDPOINTS.voiceCompanion}/v1/health`);
    expect(up.calls[0]!.init).toMatchObject({ method: 'GET', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
    const other = setup(() => json({ no: 1 }, 404));
    expect((await voiceHealth(other.ctx)).state).toBe('mismatch');
  });

  it('健康检查：伴随服务自己回 403（启动时钉了别的扩展 ID）→ 说它在运行、只是拒绝了这个扩展，不说成"别的程序"', async () => {
    const pinned = setup(() => json({ ok: false, error: { code: 'bad_origin', message: '只接受 TubeMuse 扩展的请求' } }, 403));
    const h = await voiceHealth(pinned.ctx);
    expect(h.state).toBe('mismatch');
    expect(h.message).toContain('--allow-origin');
    expect(h.message).not.toContain('不像是');
    // 别的程序回的 403（不是伴随服务的格式）：照旧
    const other = setup(() => new Response('Forbidden', { status: 403 }));
    expect((await voiceHealth(other.ctx)).message).toContain('不像是');
  });

  it('登记：样本只发给伴随服务，拿回声纹；失败说人话', async () => {
    const ok = setup((path) => (path === '/v1/enroll' ? json({ ok: true, embedding: vec(192), tone: vec(256), speechSec: 22, windows: 13, selfMin: 0.72, selfMean: 0.81 }) : json({}, 404)));
    const r = await voiceEnroll(ok.ctx, 'AAAA');
    expect(r).toMatchObject({ speechSec: 22, selfMin: 0.72 });
    expect(ok.calls).toHaveLength(1);
    expect(ok.calls[0]!.body).toEqual({ pcm: 'AAAA' });
    const short = setup(() => json({ ok: false, error: { code: 'too_little_speech', message: '样本里能用的说话声只有 3 秒' } }, 400));
    await expect(voiceEnroll(short.ctx, 'AAAA')).rejects.toMatchObject({ kind: 'voice_swap', message: expect.stringContaining('只有 3 秒') });
    const down = setup(() => {
      throw new TypeError('Failed to fetch');
    });
    const e = await voiceEnroll(down.ctx, 'AAAA').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(AppError);
    expect((e as AppError).hint).toContain('companion/run.py');
    const loading = setup(() => json({ ok: false, error: { code: 'loading', message: '模型还在载入，稍等几秒' } }, 503));
    await expect(voiceEnroll(loading.ctx, 'AAAA')).rejects.toMatchObject({ message: expect.stringContaining('还在载入') });
  });

  it('试听：换好的声音长度不对就不播', async () => {
    const good = setup(() => json({ ok: true, pcm: floatToPcmBase64(new Float32Array(512)) }));
    expect(await voicePreview(good.ctx, { pcm: 'AAAA', keepStart: 0, keepLen: 512, tone: vec(256), voice: 'zh' })).toBeTypeOf('string');
    expect(good.calls[0]!.body).toMatchObject({ keepStart: 0, keepLen: 512, voice: 'zh' });
    const bad = setup(() => json({ ok: true, pcm: floatToPcmBase64(new Float32Array(100)) }));
    await expect(voicePreview(bad.ctx, { pcm: 'AAAA', keepStart: 0, keepLen: 512, tone: vec(256), voice: 'zh' })).rejects.toMatchObject({ message: expect.stringContaining('长度不对') });
  });

  it('黑名单：加、改、移除；只存名字、替换音和两个向量', async () => {
    const { ctx } = setup(() => json({}));
    const sp = await addVoiceSpeaker(ctx, { name: '  梁文道 ', voice: 'zh', enroll: { embedding: vec(192), tone: vec(256), speechSec: 22, selfMin: 0.7 } });
    expect(sp).toMatchObject({ name: '梁文道', voice: 'zh', enabled: true, speechSec: 22 });
    const stored = (await stores.voiceSwap.read(ctx.kv)).speakers;
    expect(stored).toHaveLength(1);
    expect(Object.keys(stored[0]!).sort()).toEqual(['createdAt', 'embedding', 'enabled', 'id', 'name', 'selfMin', 'speechSec', 'tone', 'voice']);
    await updateVoiceSpeaker(ctx, sp.id, { voice: 'en-us', enabled: false });
    expect((await stores.voiceSwap.read(ctx.kv)).speakers[0]).toMatchObject({ voice: 'en-us', enabled: false, name: '梁文道' });
    await expect(updateVoiceSpeaker(ctx, sp.id, { name: '  ' })).rejects.toMatchObject({ kind: 'input' });
    await expect(addVoiceSpeaker(ctx, { name: '', voice: 'zh', enroll: { embedding: vec(192), tone: vec(256) } })).rejects.toMatchObject({ kind: 'input' });
    await expect(addVoiceSpeaker(ctx, { name: 'x', voice: '../x', enroll: { embedding: vec(192), tone: vec(256) } })).rejects.toMatchObject({ kind: 'input' });
    await removeVoiceSpeaker(ctx, sp.id);
    expect((await stores.voiceSwap.read(ctx.kv)).speakers).toEqual([]);
  });

  it('黑名单满了不再加', async () => {
    const { ctx } = setup(() => json({}));
    await stores.voiceSwap.write(ctx.kv, { speakers: Array.from({ length: VOICE_SWAP.maxSpeakers }, (_, i) => speaker({ id: `vs_${i}` })) });
    await expect(addVoiceSpeaker(ctx, { name: '再来一个', voice: 'zh', enroll: { embedding: vec(192), tone: vec(256) } })).rejects.toMatchObject({ message: expect.stringContaining('最多') });
  });
});

describe('换声：一个标签页的会话（认人 → 换不换 → 换）', () => {
  const scores = (window: number, chunkScore: number, speech = true) => json({ ok: true, speech, scores: [{ id: 'vs_a', window, chunk: chunkScore }] });

  async function session(respond: Parameters<typeof setup>[0], speakers: VoiceSpeaker[] = [speaker()]) {
    const env = setup(respond);
    await stores.voiceSwap.write(env.ctx.kv, { speakers });
    const replies: VoicePortReply[] = [];
    const s = new VoiceSwapSession(env.ctx, (r) => replies.push(r));
    return { ...env, replies, s };
  }

  it('认出是黑名单里的人：换，回换好的声音和"原说话人是谁"；只把声纹发去认人、把音色发去换', async () => {
    const { s, replies, calls } = await session((path) => (path === '/v1/score' ? scores(0.8, 0.7) : json({ ok: true, pcm: converted })));
    s.handle(chunk(0));
    await drain(replies, 1);
    expect(replies.find((r) => r.type === 'result')).toMatchObject({ type: 'result', epoch: 1, seq: 0, pcm: converted, speakerId: 'vs_a', reason: 'match', best: { id: 'vs_a', window: 0.8 } });
    expect(replies.find((r) => r.type === 'companion')).toMatchObject({ state: 'ok' });
    expect(calls.map((c) => c.url)).toEqual([`${ENDPOINTS.voiceCompanion}/v1/score`, `${ENDPOINTS.voiceCompanion}/v1/convert`]);
    expect(calls[0]!.body).toMatchObject({ chunkStart: VOICE_CHUNK.context, chunkLen: VOICE_CHUNK.len, speakers: [{ id: 'vs_a', embedding: vec(192) }] });
    expect(Object.keys((calls[0]!.body!.speakers as object[])[0]!)).toEqual(['id', 'embedding']);
    expect(calls[1]!.body).toMatchObject({ keepStart: VOICE_CHUNK.context, keepLen: KEEP, voice: 'zh', tone: vec(256) });
    expect(calls.every((c) => c.init?.credentials === 'omit')).toBe(true);
  });

  it('不像（或拿不准）、没人说话：不换，连换声的请求都不发', async () => {
    const below = await session(() => scores(0.4, 0.3));
    below.s.handle(chunk(0));
    await drain(below.replies, 1);
    expect(below.replies.find((r) => r.type === 'result')).toMatchObject({ reason: 'below', best: { window: 0.4 } });
    expect(below.replies.find((r) => r.type === 'result')).not.toHaveProperty('pcm');
    expect(below.calls).toHaveLength(1);
    const silent = await session(() => scores(0.9, 0.9, false));
    silent.s.handle(chunk(0));
    await drain(silent.replies, 1);
    expect(silent.replies.find((r) => r.type === 'result')).toMatchObject({ reason: 'silence' });
    expect(silent.calls).toHaveLength(1);
  });

  it('黑名单是空的、人都关着、或设置里关了：一个请求都不发', async () => {
    const empty = await session(() => scores(0.9, 0.9), []);
    empty.s.handle(chunk(0));
    await drain(empty.replies, 1);
    expect(empty.replies).toEqual([expect.objectContaining({ reason: 'empty' })]);
    const off = await session(() => scores(0.9, 0.9), [speaker({ enabled: false })]);
    off.s.handle(chunk(0));
    await drain(off.replies, 1);
    expect(off.calls).toHaveLength(0);
    const disabled = await session(() => scores(0.9, 0.9));
    await stores.settings.write(disabled.ctx.kv, { ...DEFAULT_SETTINGS, voiceSwap: { ...DEFAULT_SETTINGS.voiceSwap, enabled: false } } as never);
    disabled.s.handle(chunk(0));
    await drain(disabled.replies, 1);
    expect(disabled.calls).toHaveLength(0);
    expect(disabled.replies[0]).toMatchObject({ reason: 'empty' });
  });

  it('来不及：时间已经过了就不认也不换；认完剩的时间不够就不换', async () => {
    const late = await session(() => scores(0.9, 0.9));
    late.s.handle(chunk(0, -5));
    await drain(late.replies, 1);
    expect(late.replies[0]).toMatchObject({ reason: 'late' });
    expect(late.calls).toHaveLength(0);
    const tight = await session(() => scores(0.9, 0.9));
    tight.s.handle(chunk(0, 300));
    await drain(tight.replies, 1);
    expect(tight.replies.find((r) => r.type === 'result')).toMatchObject({ reason: 'late', best: { id: 'vs_a' } });
    expect(tight.calls.map((c) => c.url)).toEqual([`${ENDPOINTS.voiceCompanion}/v1/score`]);
  });

  it('换出来的长度不对：不用（放原声）', async () => {
    const { s, replies } = await session((path) => (path === '/v1/score' ? scores(0.9, 0.9) : json({ ok: true, pcm: floatToPcmBase64(new Float32Array(10)) })));
    s.handle(chunk(0));
    await drain(replies, 1);
    const r = replies.find((x) => x.type === 'result');
    expect(r).toMatchObject({ reason: 'companion' });
    expect(r).not.toHaveProperty('pcm');
    expect(replies.filter((x) => x.type === 'companion').at(-1)).toMatchObject({ state: 'mismatch', message: expect.stringContaining('长度不对') });
  });

  it('伴随服务连不上：放原声，连续失败后歇几秒不再打扰它，并告诉页面；恢复后接着换', async () => {
    let up = false;
    const { s, replies, calls, tick } = await session((path) => {
      if (!up) throw new TypeError('Failed to fetch');
      return path === '/v1/score' ? scores(0.9, 0.9) : json({ ok: true, pcm: converted });
    });
    for (let i = 0; i < 4; i++) s.handle(chunk(i));
    await drain(replies, 4);
    const results = replies.filter((r) => r.type === 'result');
    expect(results.every((r) => r.type === 'result' && r.reason === 'companion' && !r.pcm)).toBe(true);
    // 失败 breaker.failures 次之后不再发请求
    expect(calls).toHaveLength(VOICE_SWAP.breaker.failures);
    expect(replies.filter((r) => r.type === 'companion')).toEqual([expect.objectContaining({ state: 'down', message: expect.stringContaining('没有启动') })]);
    up = true;
    tick(VOICE_SWAP.breaker.coolMs + 1);
    s.handle(chunk(4));
    await drain(replies, 5);
    expect(replies[replies.length - 1]).toMatchObject({ type: 'result', seq: 4, reason: 'match', pcm: converted });
    expect(replies.filter((r) => r.type === 'companion').map((r) => r.type === 'companion' && r.state)).toEqual(['down', 'ok']);
  });

  it('模型还在载入（503）：放原声，告诉页面', async () => {
    const { s, replies } = await session(() => json({ ok: false, error: { code: 'loading', message: '模型还在载入，稍等几秒' } }, 503));
    s.handle(chunk(0));
    await drain(replies, 1);
    expect(replies).toEqual([expect.objectContaining({ type: 'companion', state: 'loading' }), expect.objectContaining({ type: 'result', reason: 'companion' })]);
  });

  it('"上一块也在换这个人"只在紧挨着的上一块才放宽', async () => {
    const t = voiceThresholds('normal');
    const near = [t.window - VOICE_SWAP.hysteresis / 2, t.chunk - VOICE_SWAP.hysteresis / 2] as const;
    let n = 0;
    const { s, replies } = await session((path) => {
      if (path !== '/v1/score') return json({ ok: true, pcm: converted });
      n++;
      // 第 1 块明确是他；第 2 块差一点（紧挨着 → 换）；第 4 块差一点（中间隔了第 3 块没送来 → 不换）
      return n === 1 ? scores(0.9, 0.9) : scores(near[0], near[1]);
    });
    s.handle(chunk(0));
    s.handle(chunk(1));
    s.handle(chunk(3));
    await drain(replies, 3);
    expect(replies.filter((r) => r.type === 'result').map((r) => r.type === 'result' && r.reason)).toEqual(['match', 'match', 'below']);
  });

  describe('说话人交替处', () => {
    /** 一块（连同前后文）：这一块里 parts 这些时间段有声，其余安静 */
    function voiced(seq: number, parts: [number, number][]) {
      const x = new Float32Array(PIECE);
      for (let i = 0; i < VOICE_CHUNK.len; i++) {
        const t = i / RATE;
        if (parts.some(([a, b]) => t >= a && t < b)) x[VOICE_CHUNK.context + i] = 0.3 * Math.sin(2 * Math.PI * 180 * t);
      }
      return { ...chunk(seq), pcm: floatToPcmBase64(x) };
    }
    const results = (replies: VoicePortReply[]) => replies.filter((r) => r.type === 'result');
    const trims = (replies: VoicePortReply[]) => replies.filter((r) => r.type === 'trim');
    const byScore = (list: [number, number][]) => {
      let n = 0;
      return (path: string) => (path === '/v1/score' ? scores(...list[n++]!) : json({ ok: true, pcm: converted }));
    };

    it('前一块有人说话但不是他：这一块靠前有停顿，就从停顿之后才换（head）；前一块是他本人、或这一块没有停顿：整块换', async () => {
      const a = await session(byScore([[0.2, 0.2], [0.9, 0.9], [0.9, 0.9]]));
      // 第 1 块开头 0.2 秒还是别人的尾音，停顿到 0.4 秒，之后是他
      a.s.handle(voiced(0, [[0, 1]]));
      a.s.handle(voiced(1, [[0, 0.2], [0.4, 1]]));
      a.s.handle(voiced(2, [[0, 0.2], [0.4, 1]]));
      await drain(a.replies, 3);
      const r = results(a.replies);
      expect(r.map((x) => x.type === 'result' && x.reason)).toEqual(['below', 'match', 'match']);
      const head = r[1]!.type === 'result' ? r[1]!.head : undefined;
      expect(Math.abs((head ?? 0) / RATE - 0.3)).toBeLessThan(0.02);
      // 第 2 块前面是本人（第 1 块在换）：同样的停顿也不收
      expect(r[2]).not.toHaveProperty('head');
      expect(trims(a.replies)).toEqual([]);

      // 没有停顿：整块照换
      const solid = await session(byScore([[0.2, 0.2], [0.9, 0.9]]));
      solid.s.handle(voiced(0, [[0, 1]]));
      solid.s.handle(voiced(1, [[0, 1]]));
      await drain(solid.replies, 2);
      expect(results(solid.replies)[1]).toMatchObject({ reason: 'match', pcm: converted });
      expect(results(solid.replies)[1]).not.toHaveProperty('head');
    });

    it('后一块有人说话但不是他：已经换好的上一块靠后有停顿，就把它收到停顿（trim）；后一块没人说话、或中间隔了一块：不收', async () => {
      const a = await session(byScore([[0.9, 0.9], [0.2, 0.2]]));
      // 第 0 块：他说到 0.65 秒停下，0.85 秒起别人开口
      a.s.handle(voiced(0, [[0, 0.65], [0.85, 1]]));
      a.s.handle(voiced(1, [[0, 1]]));
      await drain(a.replies, 2);
      const t = trims(a.replies);
      expect(t).toHaveLength(1);
      expect(t[0]).toMatchObject({ type: 'trim', epoch: 1, seq: 0 });
      expect(Math.abs((t[0]!.type === 'trim' ? t[0]!.keep : 0) / RATE - 0.75)).toBeLessThan(0.02);
      // 先回第 0 块的结果，再发收边
      expect(a.replies.findIndex((r) => r.type === 'trim')).toBeGreaterThan(a.replies.findIndex((r) => r.type === 'result'));

      const silent = await session((path, _b, n) => (path === '/v1/score' ? (n === 1 ? scores(0.9, 0.9) : scores(0.2, 0.2, false)) : json({ ok: true, pcm: converted })));
      silent.s.handle(voiced(0, [[0, 0.65], [0.85, 1]]));
      silent.s.handle(voiced(1, []));
      await drain(silent.replies, 2);
      expect(trims(silent.replies)).toEqual([]);

      const gap = await session(byScore([[0.9, 0.9], [0.2, 0.2]]));
      gap.s.handle(voiced(0, [[0, 0.65], [0.85, 1]]));
      gap.s.handle(voiced(2, [[0, 1]]));
      await drain(gap.replies, 2);
      expect(trims(gap.replies)).toEqual([]);
    });

    it('上一块没换成（来不及）：没有东西可收', async () => {
      const late = await session(byScore([[0.9, 0.9], [0.2, 0.2]]));
      late.s.handle({ ...voiced(0, [[0, 0.65], [0.85, 1]]), budgetMs: 150 });
      late.s.handle(voiced(1, [[0, 1]]));
      await drain(late.replies, 2);
      expect(results(late.replies).map((x) => x.type === 'result' && x.reason)).toEqual(['late', 'below']);
      expect(trims(late.replies)).toEqual([]);
    });

    it('旁边那一块没认成（来不及、伴随服务没应答）：不知道是谁在说话，按"可能是别人"对待——前一块收尾、后一块收头', async () => {
      // 第 0 块换了（靠后有停顿）→ 第 1 块到的时候已经过了时间，没认 → 第 2 块又是他（靠前有停顿）
      const a = await session(byScore([[0.9, 0.9], [0.9, 0.9]]));
      a.s.handle(voiced(0, [[0, 0.65], [0.85, 1]]));
      a.s.handle({ ...voiced(1, [[0, 1]]), budgetMs: -5 });
      a.s.handle(voiced(2, [[0, 0.2], [0.4, 1]]));
      await drain(a.replies, 3);
      const r = results(a.replies);
      expect(r.map((x) => x.type === 'result' && x.reason)).toEqual(['match', 'late', 'match']);
      expect(trims(a.replies)).toHaveLength(1);
      expect(trims(a.replies)[0]).toMatchObject({ type: 'trim', epoch: 1, seq: 0 });
      const head = r[2]!.type === 'result' ? r[2]!.head : undefined;
      expect(Math.abs((head ?? 0) / RATE - 0.3)).toBeLessThan(0.02);

      // 认人的请求出错（伴随服务回了读不懂的东西）也一样；而且上一块"在换他"的放宽不再延续
      let n = 0;
      const b = await session((path) => (path === '/v1/score' ? (++n === 2 ? json({ nonsense: true }) : scores(0.9, 0.9)) : json({ ok: true, pcm: converted })));
      b.s.handle(voiced(0, [[0, 0.65], [0.85, 1]]));
      b.s.handle(voiced(1, [[0, 1]]));
      b.s.handle(voiced(2, [[0, 0.2], [0.4, 1]]));
      await drain(b.replies, 3);
      expect(results(b.replies).map((x) => x.type === 'result' && x.reason)).toEqual(['match', 'companion', 'match']);
      expect(trims(b.replies)).toHaveLength(1);
      expect(results(b.replies)[2]).toHaveProperty('head');
    });

    it('没认成的那一块之后，"上一块在换他"的放宽不再延续：下一块差一点就不换', async () => {
      const t = voiceThresholds('normal');
      const near: [number, number] = [t.window - VOICE_SWAP.hysteresis / 2, t.chunk - VOICE_SWAP.hysteresis / 2];
      // 对照：紧挨着换了的一块，差一点也换
      const ok = await session(byScore([[0.9, 0.9], near]));
      ok.s.handle(voiced(0, [[0, 1]]));
      ok.s.handle(voiced(1, [[0, 1]]));
      await drain(ok.replies, 2);
      expect(results(ok.replies).map((x) => x.type === 'result' && x.reason)).toEqual(['match', 'match']);
      // 中间那块来不及、没认：第 2 块同样的分数，不换
      const late = await session(byScore([[0.9, 0.9], near]));
      late.s.handle(voiced(0, [[0, 1]]));
      late.s.handle({ ...voiced(1, [[0, 1]]), budgetMs: -5 });
      late.s.handle(voiced(2, [[0, 1]]));
      await drain(late.replies, 3);
      expect(results(late.replies).map((x) => x.type === 'result' && x.reason)).toEqual(['match', 'late', 'below']);
    });

    it('认人的请求没发出去（连不上）、伴随服务歇着的那几秒：同样按"可能是别人"收边', async () => {
      // 第 0 块换了（靠后有停顿）→ 第 1 块连不上 → 第 2 块又连不上（到数了，开始歇）→ 第 3 块歇着没发 → 歇完后第 4 块是他（靠前有停顿）
      let n = 0;
      const a = await session((path) => {
        if (path !== '/v1/score') return json({ ok: true, pcm: converted });
        n++;
        if (n === 2 || n === 3) throw new TypeError('Failed to fetch');
        return scores(0.9, 0.9);
      });
      a.s.handle(voiced(0, [[0, 0.65], [0.85, 1]]));
      a.s.handle(voiced(1, [[0, 1]]));
      a.s.handle(voiced(2, [[0, 1]]));
      a.s.handle(voiced(3, [[0, 1]]));
      await drain(a.replies, 4);
      expect(results(a.replies).map((x) => x.type === 'result' && x.reason)).toEqual(['match', 'companion', 'companion', 'companion']);
      // 第 3 块是歇着时直接回的：没有发请求
      expect(a.calls.filter((c) => c.url.endsWith('/v1/score'))).toHaveLength(3);
      // 第 0 块收到它靠后的停顿——只收一次
      expect(trims(a.replies)).toEqual([expect.objectContaining({ type: 'trim', epoch: 1, seq: 0 })]);
      a.tick(VOICE_SWAP.breaker.coolMs + 1);
      a.s.handle(voiced(4, [[0, 0.2], [0.4, 1]]));
      await drain(a.replies, 5);
      const last = results(a.replies)[4]!;
      expect(last).toMatchObject({ reason: 'match' });
      // 紧挨着歇着没认的那一块：从靠前的停顿之后才换
      expect(Math.abs(((last.type === 'result' ? last.head : 0) ?? 0) / RATE - 0.3)).toBeLessThan(0.02);

      // 请求等到超时（时限没被卡短）也一样
      let m = 0;
      const b = await session((path) => {
        if (path !== '/v1/score') return json({ ok: true, pcm: converted });
        return ++m === 2 ? Promise.reject(new DOMException('timed out', 'TimeoutError')) : scores(0.9, 0.9);
      });
      b.s.handle(voiced(0, [[0, 0.65], [0.85, 1]]));
      b.s.handle(voiced(1, [[0, 1]]));
      b.s.handle(voiced(2, [[0, 0.2], [0.4, 1]]));
      await drain(b.replies, 3);
      expect(results(b.replies).map((x) => x.type === 'result' && x.reason)).toEqual(['match', 'companion', 'match']);
      expect(trims(b.replies)).toHaveLength(1);
      expect(results(b.replies)[2]).toHaveProperty('head');
    });
  });

  it('认人的请求超时，而时限是按这一块剩下的时间卡短了的：算来不及，不算伴随服务没了（不触发"没启动"的提示）', async () => {
    const timeout = () => Promise.reject(new DOMException('timed out', 'TimeoutError'));
    const { s, replies } = await session((path) => (path === '/v1/score' ? timeout() : json({ ok: true, pcm: converted })));
    const few = VOICE_SWAP.breaker.lateTimeouts - 1;
    for (let i = 0; i < few; i++) s.handle(chunk(i, 600));
    await drain(replies, few);
    expect(replies.filter((r) => r.type === 'result').map((r) => r.type === 'result' && r.reason)).toEqual(Array.from({ length: few }, () => 'late'));
    expect(replies.filter((r) => r.type === 'companion')).toEqual([]);

    // 给足了时间还超时：它在，只是忙（正在算登记、试听）或太慢——歇几秒再试，但不说成"没有启动"
    const full = await session((path) => (path === '/v1/score' ? timeout() : json({ ok: true, pcm: converted })));
    for (let i = 0; i < 3; i++) full.s.handle(chunk(i, 5000));
    await drain(full.replies, 3);
    expect(full.calls).toHaveLength(VOICE_SWAP.breaker.failures);
    const said = full.replies.filter((r) => r.type === 'companion');
    expect(said).toEqual([{ type: 'companion', state: 'error', message: expect.stringContaining('没在时限内回话') }]);
    expect(JSON.stringify(said)).not.toContain('没有启动');
  });

  it('认人的请求连着好几块都没等到（每块单看都只是"来不及"）：它是真的没在回话——歇几秒并明说，不能一直闷着；回话了就接着换', async () => {
    let stalled = true;
    const { s, replies, calls, tick } = await session((path) => {
      if (path !== '/v1/score') return json({ ok: true, pcm: converted });
      return stalled ? Promise.reject(new DOMException('timed out', 'TimeoutError')) : scores(0.9, 0.9);
    });
    const n = VOICE_SWAP.breaker.lateTimeouts;
    // 延后设得短时每块剩的时间都不到完整的时限：以前这样永远只算"来不及"，伴随服务卡死了也没有任何提示
    for (let i = 0; i < n + 2; i++) s.handle(chunk(i, 600));
    await drain(replies, n + 2);
    const reasons = replies.filter((r) => r.type === 'result').map((r) => r.type === 'result' && r.reason);
    expect(reasons).toEqual([...Array.from({ length: n }, () => 'late'), 'companion', 'companion']);
    // 第 n 次之后歇着：不再去撞
    expect(calls).toHaveLength(n);
    expect(replies.filter((r) => r.type === 'companion')).toEqual([{ type: 'companion', state: 'error', message: expect.stringContaining('没在时限内回话') }]);
    stalled = false;
    tick(VOICE_SWAP.breaker.coolMs + 1);
    s.handle(chunk(n + 2, 2000));
    await drain(replies, n + 3);
    expect(replies[replies.length - 1]).toMatchObject({ type: 'result', reason: 'match', pcm: converted });
    expect(replies.filter((r) => r.type === 'companion').map((r) => r.type === 'companion' && r.state)).toEqual(['error', 'ok']);
  });

  it('中间回过一次话，"连着没等到"就从头数', async () => {
    let n = 0;
    const { s, replies } = await session((path) => {
      if (path !== '/v1/score') return json({ ok: true, pcm: converted });
      return ++n % 3 === 0 ? scores(0.2, 0.2) : Promise.reject(new DOMException('timed out', 'TimeoutError'));
    });
    for (let i = 0; i < 9; i++) s.handle(chunk(i, 600));
    await drain(replies, 9);
    expect(replies.filter((r) => r.type === 'companion').map((r) => r.type === 'companion' && r.state)).toEqual(['ok']);
  });

  it('伴随服务回了错（认人时 500）：它在运行——把它说的转给你，不说成"没有启动"；好了之后接着换', async () => {
    let broken = true;
    const { s, replies } = await session((path) => {
      if (path === '/v1/score') return broken ? json({ ok: false, error: { code: 'engine_error', message: '处理失败：RuntimeError: boom' } }, 500) : scores(0.9, 0.9);
      return json({ ok: true, pcm: converted });
    });
    for (let i = 0; i < 3; i++) s.handle(chunk(i));
    await drain(replies, 3);
    expect(replies.filter((r) => r.type === 'result').every((r) => r.type === 'result' && r.reason === 'companion' && !r.pcm)).toBe(true);
    expect(replies.filter((r) => r.type === 'companion')).toEqual([{ type: 'companion', state: 'error', message: expect.stringContaining('RuntimeError: boom') }]);
    expect(JSON.stringify(replies)).not.toContain('没有启动');
    broken = false;
    s.handle(chunk(3));
    await drain(replies, 4);
    expect(replies[replies.length - 1]).toMatchObject({ type: 'result', seq: 3, reason: 'match', pcm: converted });
    expect(replies.filter((r) => r.type === 'companion').map((r) => r.type === 'companion' && r.state)).toEqual(['error', 'ok']);
  });

  it('换声那一步回了错（500）：放原声并说明；认人成功不等于好了——换成功一次才说"就绪"', async () => {
    let broken = true;
    const { s, replies } = await session((path) => {
      if (path === '/v1/score') return scores(0.9, 0.9);
      return broken ? json({ ok: false, error: { code: 'engine_error', message: '处理失败：RuntimeError: out of memory' } }, 500) : json({ ok: true, pcm: converted });
    });
    for (let i = 0; i < 3; i++) s.handle(chunk(i));
    await drain(replies, 3);
    expect(replies.filter((r) => r.type === 'result').every((r) => r.type === 'result' && r.reason === 'companion' && !r.pcm)).toBe(true);
    // 第一块认人成功时说了一次"就绪"，换失败后说了出错；之后每块认人都成功，但没有再跳回"就绪"
    expect(replies.filter((r) => r.type === 'companion')).toEqual([
      expect.objectContaining({ state: 'ok' }),
      { type: 'companion', state: 'error', message: expect.stringMatching(/换声时出错.*out of memory/) },
    ]);
    broken = false;
    s.handle(chunk(3));
    await drain(replies, 4);
    expect(replies[replies.length - 1]).toMatchObject({ type: 'result', seq: 3, reason: 'match', pcm: converted });
    expect(replies.filter((r) => r.type === 'companion').map((r) => r.type === 'companion' && r.state)).toEqual(['ok', 'error', 'ok']);
  });

  it('换声出错之后伴随服务又断了一阵：恢复时接着说换声那一步的错，不停在"没有启动"上，也不提前说"就绪"', async () => {
    let mode: 'convert-broken' | 'down' | 'fine' = 'convert-broken';
    let talking = true;
    const { s, replies, calls, tick } = await session((path) => {
      if (mode === 'down') throw new TypeError('Failed to fetch');
      if (path === '/v1/score') return talking ? scores(0.9, 0.9) : scores(0.1, 0.1);
      return mode === 'convert-broken' ? json({ ok: false, error: { code: 'engine_error', message: '处理失败：RuntimeError: out of memory' } }, 500) : json({ ok: true, pcm: converted });
    });
    const said = () => replies.filter((r) => r.type === 'companion').map((r) => (r.type === 'companion' ? `${r.state}:${r.message.includes('换声时出错') ? '换声出错' : r.message.includes('没有启动') ? '没启动' : '就绪'}` : ''));
    s.handle(chunk(0));
    await drain(replies, 1);
    mode = 'down';
    for (let i = 1; i <= VOICE_SWAP.breaker.failures; i++) s.handle(chunk(i));
    await drain(replies, 1 + VOICE_SWAP.breaker.failures);
    expect(said()).toEqual(['ok:就绪', 'error:换声出错', 'down:没启动']);
    // 伴随服务回来了，这时说话的是别人（没有再去换）：认人一成功就把那句话换回来（以前会一直停在"没有启动"，直到他再开口）
    mode = 'convert-broken';
    talking = false;
    tick(VOICE_SWAP.breaker.coolMs + 1);
    const before = calls.filter((c) => c.url.endsWith('/v1/convert')).length;
    s.handle(chunk(10));
    await drain(replies, 2 + VOICE_SWAP.breaker.failures);
    expect(calls.filter((c) => c.url.endsWith('/v1/convert'))).toHaveLength(before);
    expect(said()).toEqual(['ok:就绪', 'error:换声出错', 'down:没启动', 'error:换声出错']);
    mode = 'fine';
    talking = true;
    s.handle(chunk(11));
    await drain(replies, 3 + VOICE_SWAP.breaker.failures);
    expect(said()[said().length - 1]).toBe('ok:就绪');
  });

  it('换声出错之后这个人不说话了：那句出错的话挂一阵就撤，不一直挂着；他再开口还是换不了的话照样再说', async () => {
    let talking = true;
    const { s, replies } = await session((path) => {
      if (path === '/v1/score') return talking ? scores(0.9, 0.9) : scores(0.1, 0.1);
      return json({ ok: false, error: { code: 'engine_error', message: '处理失败：RuntimeError: boom' } }, 500);
    });
    const states = () => replies.filter((r) => r.type === 'companion').map((r) => r.type === 'companion' && r.state);
    s.handle(chunk(0));
    await drain(replies, 1);
    expect(states()).toEqual(['ok', 'error']);
    talking = false;
    const quiet = VOICE_SWAP.breaker.convertNoteScores;
    for (let i = 1; i <= quiet; i++) s.handle(chunk(i));
    await drain(replies, 1 + quiet);
    // 还没到数：一直是那句出错的话
    expect(states()).toEqual(['ok', 'error']);
    s.handle(chunk(quiet + 1));
    await drain(replies, 2 + quiet);
    expect(states()).toEqual(['ok', 'error', 'ok']);
    talking = true;
    s.handle(chunk(quiet + 2));
    await drain(replies, 3 + quiet);
    expect(states()).toEqual(['ok', 'error', 'ok', 'error']);
  });

  it('同一种状态、话不一样（出的错换了一种）：新的那句也要说；一模一样的不重复说', async () => {
    let n = 0;
    const { s, replies } = await session((path) => {
      if (path !== '/v1/score') return json({ ok: true, pcm: converted });
      n++;
      return json({ ok: false, error: { code: 'engine_error', message: `处理失败：${n <= 2 ? '甲' : '乙'}` } }, 500);
    });
    for (let i = 0; i < 4; i++) s.handle(chunk(i));
    await drain(replies, 4);
    const said = replies.filter((r) => r.type === 'companion').map((r) => (r.type === 'companion' ? `${r.state}:${r.message}` : ''));
    expect(said).toHaveLength(2);
    expect(said[0]).toMatch(/^error:.*认人时出错.*甲/);
    expect(said[1]).toMatch(/^error:.*认人时出错.*乙/);
  });

  it('伴随服务拒绝了这个扩展（403）：说它在运行、核对 --allow-origin，不说成"没有启动"', async () => {
    const { s, replies } = await session(() => json({ ok: false, error: { code: 'bad_origin', message: '只接受 TubeMuse 扩展的请求' } }, 403));
    for (let i = 0; i < 3; i++) s.handle(chunk(i));
    await drain(replies, 3);
    expect(replies.filter((r) => r.type === 'companion')).toEqual([{ type: 'companion', state: 'mismatch', message: expect.stringContaining('--allow-origin') }]);
  });

  it('换声的请求没等到（来不及）：记下它至少要这么久，下一块剩的时间不够就不再白等', async () => {
    let converts = 0;
    const env = await session((path) => {
      if (path === '/v1/score') return scores(0.9, 0.9);
      converts++;
      env.tick(1800);
      return Promise.reject(new DOMException('timed out', 'TimeoutError'));
    });
    env.s.handle(chunk(0, 2000));
    await drain(env.replies, 1);
    env.s.handle(chunk(1, 2000));
    await drain(env.replies, 2);
    expect(env.replies.filter((r) => r.type === 'result').map((r) => r.type === 'result' && r.reason)).toEqual(['late', 'late']);
    // 第二块没有再发换声的请求：上一次等了 1.8 秒都没换完，这一块只剩 2 秒，来不及
    expect(converts).toBe(1);
  });

  it('换声卡了一次不等于以后一直这么慢：过几秒照常再试，换得出来就接着换（以前卡一次之后这个标签页再也不换了）', async () => {
    let stall = true;
    let converts = 0;
    const env = await session((path) => {
      if (path === '/v1/score') return scores(0.9, 0.9);
      converts++;
      if (!stall) return json({ ok: true, pcm: converted });
      env.tick(3000);
      return Promise.reject(new DOMException('timed out', 'TimeoutError'));
    });
    // 默认延后 4 秒时一块大约有 3 秒多的时间
    env.s.handle(chunk(0, 3200));
    await drain(env.replies, 1);
    stall = false;
    env.s.handle(chunk(1, 3200));
    await drain(env.replies, 2);
    // 歇着的那几秒里：剩的时间不比上次等的久，不发
    expect(converts).toBe(1);
    env.tick(VOICE_SWAP.breaker.coolMs + 1);
    for (let i = 2; i < 5; i++) env.s.handle(chunk(i, 3200));
    await drain(env.replies, 5);
    expect(env.replies.filter((r) => r.type === 'result').map((r) => r.type === 'result' && r.reason)).toEqual(['late', 'late', 'match', 'match', 'match']);
    expect(converts).toBe(4);
  });

  it('换声的请求是连不上（不是等到超时）：不当成"它很慢"记下来', async () => {
    let broken = true;
    let converts = 0;
    const env = await session((path) => {
      if (path === '/v1/score') return scores(0.9, 0.9);
      converts++;
      if (broken) {
        env.tick(1800);
        throw new TypeError('Failed to fetch');
      }
      return json({ ok: true, pcm: converted });
    });
    env.s.handle(chunk(0, 2000));
    await drain(env.replies, 1);
    broken = false;
    env.s.handle(chunk(1, 2000));
    await drain(env.replies, 2);
    expect(env.replies.filter((r) => r.type === 'result').map((r) => r.type === 'result' && r.reason)).toEqual(['late', 'match']);
    expect(converts).toBe(2);
  });

  it('伴随服务不收认人的请求（400，多半是声纹和它的模型对不上）：把它的话转给你，不说成"没启动"', async () => {
    const { s, replies } = await session((path) => (path === '/v1/score' ? json({ ok: false, error: { code: 'bad_vector', message: '声纹的维数不对：重新登记这个说话人' } }, 400) : json({ ok: true, pcm: converted })));
    for (let i = 0; i < 3; i++) s.handle(chunk(i));
    await drain(replies, 3);
    expect(replies.filter((r) => r.type === 'result').every((r) => r.type === 'result' && r.reason === 'companion')).toBe(true);
    const said = replies.filter((r) => r.type === 'companion');
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({ state: 'mismatch', message: expect.stringContaining('重新登记') });
  });

  it('问过伴随服务的向量维数之后：黑名单里维数对不上的人不送去认（不让一个人拖垮所有人）', async () => {
    const stale = speaker({ id: 'vs_old', name: '旧模型登记的', embedding: vec(64), tone: vec(256) });
    const { s, replies, calls } = await session(
      (path) => (path === '/v1/health' ? json({ ...HEALTH, embeddingDim: 192, toneDim: 256 }) : path === '/v1/score' ? scores(0.9, 0.9) : json({ ok: true, pcm: converted })),
      [speaker(), stale],
    );
    s.handle({ type: 'hello' });
    for (let i = 0; i < 50 && !replies.length; i++) await new Promise((r) => setTimeout(r, 1));
    s.handle(chunk(0));
    await drain(replies, 1);
    const scoreCall = calls.find((c) => c.url.endsWith('/v1/score'));
    expect((scoreCall?.body?.speakers as { id: string }[]).map((x) => x.id)).toEqual(['vs_a']);
    expect(replies.find((r) => r.type === 'result')).toMatchObject({ reason: 'match', speakerId: 'vs_a' });
  });

  it('开着的人全都对不上现在的模型：不说成"黑名单是空的"——明说要重新登记，一个请求都不发；重新登记（或都关掉）之后这句话撤掉', async () => {
    const stale = speaker({ id: 'vs_old', name: '旧模型登记的', embedding: vec(64), tone: vec(256) });
    const { s, replies, calls, ctx } = await session(
      (path) => (path === '/v1/health' ? json({ ...HEALTH, embeddingDim: 192, toneDim: 256 }) : path === '/v1/score' ? scores(0.9, 0.9) : json({ ok: true, pcm: converted })),
      [stale, speaker({ enabled: false })],
    );
    s.handle({ type: 'hello' });
    for (let i = 0; i < 50 && !replies.length; i++) await new Promise((r) => setTimeout(r, 1));
    s.handle(chunk(0));
    s.handle(chunk(1));
    await drain(replies, 2);
    expect(calls.filter((c) => !c.url.endsWith('/v1/health'))).toEqual([]);
    expect(replies.filter((r) => r.type === 'result').map((r) => r.type === 'result' && r.reason)).toEqual(['companion', 'companion']);
    expect(replies.filter((r) => r.type === 'companion').slice(1)).toEqual([{ type: 'companion', state: 'mismatch', message: expect.stringMatching(/别的版本.*重新登记/) }]);
    // 把他关掉（名单里没有开着的人了）：那句话不再成立
    await stores.voiceSwap.write(ctx.kv, { speakers: [{ ...stale, enabled: false }, speaker({ enabled: false })] });
    s.handle(chunk(2));
    await drain(replies, 3);
    expect(replies[replies.length - 1]).toMatchObject({ type: 'result', reason: 'empty' });
    expect(replies.filter((r) => r.type === 'companion').map((r) => r.type === 'companion' && r.state)).toEqual(['ok', 'mismatch', 'ok']);
  });

  it('空消息（ping）：什么都不做、不回话', async () => {
    const { s, replies, calls } = await session((path) => (path === '/v1/score' ? scores(0.9, 0.9) : json({ ok: true, pcm: converted })));
    s.handle({ type: 'ping' });
    await new Promise((r) => setTimeout(r, 5));
    expect(replies).toEqual([]);
    expect(calls).toEqual([]);
    // 夹在两块中间也不影响"紧挨着的上一块"（不清状态、不占编号）：第 1 块差一点，照样按放宽后的阈值换
    const t = voiceThresholds('normal');
    let n = 0;
    const b = await session((path) => (path === '/v1/score' ? (++n === 1 ? scores(0.9, 0.9) : scores(t.window - VOICE_SWAP.hysteresis / 2, t.chunk - VOICE_SWAP.hysteresis / 2)) : json({ ok: true, pcm: converted })));
    b.s.handle(chunk(0));
    b.s.handle({ type: 'ping' });
    b.s.handle(chunk(1));
    await drain(b.replies, 2);
    expect(b.replies.filter((r) => r.type === 'result').map((r) => r.type === 'result' && r.reason)).toEqual(['match', 'match']);
    expect(b.replies.filter((r) => r.type !== 'result' && r.type !== 'companion')).toEqual([]);
  });

  it('一块一块按顺序处理；拖动后（reset）排着队的旧块作废；关掉后不再回话', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((r) => (release = r));
    const { s, replies, calls } = await session(async (path) => {
      if (path === '/v1/score' && calls.length === 1) await gate;
      return path === '/v1/score' ? scores(0.2, 0.2) : json({ ok: true, pcm: converted });
    });
    s.handle(chunk(0));
    s.handle(chunk(1));
    s.handle(chunk(2));
    await new Promise((r) => setTimeout(r, 5));
    expect(calls).toHaveLength(1);
    s.handle({ type: 'reset' });
    s.handle(chunk(0, 2000, 2));
    release!();
    await drain(replies, 2);
    expect(replies.filter((r) => r.type === 'result').map((r) => r.type === 'result' && [r.epoch, r.seq])).toEqual([[1, 0], [2, 0]]);
    s.close();
    s.handle(chunk(1, 2000, 2));
    await new Promise((r) => setTimeout(r, 5));
    expect(replies.filter((r) => r.type === 'result')).toHaveLength(2);
  });

  it('开之前问一声（hello）：回伴随服务的状态；读不懂的消息丢掉', async () => {
    const { s, replies, calls } = await session((path) => (path === '/v1/health' ? json(HEALTH) : json({}, 404)));
    s.handle({ type: 'hello' });
    s.handle({ type: 'nonsense' });
    s.handle('x');
    for (let i = 0; i < 50 && !replies.length; i++) await new Promise((r) => setTimeout(r, 1));
    expect(replies).toEqual([{ type: 'companion', state: 'ok', message: expect.stringContaining('已就绪') }]);
    expect(calls).toHaveLength(1);
  });
});
