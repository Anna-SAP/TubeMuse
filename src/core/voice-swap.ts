// 换声（用户 2026-12-07 要求，见 DECISIONS §103）的纯逻辑：不碰浏览器接口、不发请求，单测直接跑。
// 分工：页面脚本（content/voice-swap.ts）取声音、延后画面与声音、把换好的声音排进去；后台（services/voice-swap-service.ts）
// 把一块块声音交给这台电脑上的伴随服务认人、换声；要不要换由这里的 decideVoice 定——拿不准就放原声。

import { DEFAULT_SETTINGS, VOICE_SWAP } from '../config/defaults';

// ── 消息 ──

export const VOICE_SWAP_PORT = 'tubemuse-voice-swap';

export const VOICE_SWAP_MSG = {
  /** 侧边栏 → 页面：要当前状态 */
  getState: 'voice-swap:get-state',
  /** 侧边栏 → 页面：开 / 关 */
  toggle: 'voice-swap:toggle',
  /** 页面 → 侧边栏：状态变了 */
  state: 'voice-swap:state',
  /** 侧边栏 → 页面：开始 / 停止 / 取消采样 */
  sample: 'voice-swap:sample',
  /** 页面 → 侧边栏：样本采好了（声音只在这条扩展内部消息里，不存本机） */
  sampleDone: 'voice-swap:sample-done',
} as const;

// ── 设置 ──

export type VoiceSwapSettings = typeof DEFAULT_SETTINGS.voiceSwap;
export type VoiceSensitivity = VoiceSwapSettings['sensitivity'];

export function clampVoiceDelay(v: unknown): number {
  const { defaultSec, minSec, maxSec, stepSec } = VOICE_SWAP.delay;
  if (typeof v !== 'number' || !Number.isFinite(v)) return defaultSec;
  return Math.min(maxSec, Math.max(minSec, Math.round(v / stepSec) * stepSec));
}

export function sanitizeVoiceSwapSettings(raw: unknown): VoiceSwapSettings {
  const d = DEFAULT_SETTINGS.voiceSwap;
  const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const heights: readonly number[] = VOICE_SWAP.frame.heights;
  return {
    enabled: typeof s.enabled === 'boolean' ? s.enabled : d.enabled,
    delaySec: clampVoiceDelay(s.delaySec),
    sensitivity: s.sensitivity === 'strict' || s.sensitivity === 'loose' || s.sensitivity === 'normal' ? s.sensitivity : d.sensitivity,
    frameHeight: typeof s.frameHeight === 'number' && heights.includes(s.frameHeight) ? s.frameHeight : d.frameHeight,
    badge: typeof s.badge === 'boolean' ? s.badge : d.badge,
  };
}

export const VOICE_SENSITIVITY_LABELS: Record<VoiceSensitivity, string> = {
  strict: '严格（更不容易把别人换错）',
  normal: '适中',
  loose: '宽松（更不容易漏掉）',
};

// ── 黑名单 ──

/**
 * 黑名单里的一个说话人。只有两个向量，没有录音：
 * embedding 用来认人（说话人识别模型的声纹），tone 是换声模型要的"源音色"。都由伴随服务从你的样本里算出来，只存在浏览器本地。
 */
export interface VoiceSpeaker {
  id: string;
  name: string;
  /** 替换音的 id（伴随服务自带的合成音色之一） */
  voice: string;
  embedding: number[];
  tone: number[];
  /** 关着时不认、不换（留着向量，不用重新采样） */
  enabled: boolean;
  createdAt: number;
  /** 样本里有效说话多少秒、样本各段与平均声纹的相似度（最低 / 平均）：只是登记时的记录，供你判断样本好不好 */
  speechSec?: number;
  selfMin?: number;
  selfMean?: number;
}

export interface VoiceSwapState {
  speakers: VoiceSpeaker[];
}

export const emptyVoiceSwapState = (): VoiceSwapState => ({ speakers: [] });

const MAX_VECTOR = 1024;

export function sanitizeVector(raw: unknown): number[] | undefined {
  if (!Array.isArray(raw) || raw.length < 8 || raw.length > MAX_VECTOR) return undefined;
  const out: number[] = [];
  for (const v of raw) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
    out.push(v);
  }
  return out;
}

export function cleanSpeakerName(raw: unknown): string {
  return typeof raw === 'string'
    ? raw
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, VOICE_SWAP.maxNameLength)
    : '';
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function sanitizeVoiceSwapState(raw: unknown): VoiceSwapState {
  const list = (raw as { speakers?: unknown } | undefined)?.speakers;
  if (!Array.isArray(list)) return emptyVoiceSwapState();
  const speakers: VoiceSpeaker[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const r = item as Partial<Record<keyof VoiceSpeaker, unknown>> | null;
    if (!r || typeof r !== 'object') continue;
    const embedding = sanitizeVector(r.embedding);
    const tone = sanitizeVector(r.tone);
    const name = cleanSpeakerName(r.name);
    if (typeof r.id !== 'string' || !ID_RE.test(r.id) || seen.has(r.id) || !embedding || !tone || !name) continue;
    if (typeof r.voice !== 'string' || !ID_RE.test(r.voice)) continue;
    seen.add(r.id);
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
    const speechSec = num(r.speechSec);
    const selfMin = num(r.selfMin);
    const selfMean = num(r.selfMean);
    speakers.push({
      id: r.id,
      name,
      voice: r.voice,
      embedding,
      tone,
      enabled: r.enabled !== false,
      createdAt: num(r.createdAt) ?? 0,
      ...(speechSec !== undefined ? { speechSec } : {}),
      ...(selfMin !== undefined ? { selfMin } : {}),
      ...(selfMean !== undefined ? { selfMean } : {}),
    });
    if (speakers.length >= VOICE_SWAP.maxSpeakers) break;
  }
  return { speakers };
}

/** 页面脚本只用名字（报给侧边栏"原说话人是谁"；画面角标上不写名字）和"有没有开着的人" */
export function speakerNames(state: VoiceSwapState): Record<string, string> {
  return Object.fromEntries(state.speakers.map((s) => [s.id, s.name]));
}

// ── 声音的编解码 ──

// base64：和 core/clips.ts 里的一样，这里自带一份——换声的页面脚本不该为了它把片段录制的整个模块打包进去
function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  // String.fromCharCode 的参数个数有上限：分段转
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** 浮点样本（-1…1）→ 16 位小端 PCM 的 base64（扩展内部消息和发给伴随服务的 JSON 都只能带文字） */
export function floatToPcmBase64(x: Float32Array): string {
  const bytes = new Uint8Array(x.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < x.length; i++) {
    const v = Math.max(-1, Math.min(1, x[i]!));
    view.setInt16(i * 2, Math.round(v * 32767), true);
  }
  return bytesToBase64(bytes);
}

export function pcmBase64ToFloat(b64: string): Float32Array<ArrayBuffer> {
  const bytes = base64ToBytes(b64);
  const n = bytes.length >> 1;
  const view = new DataView(bytes.buffer, bytes.byteOffset, n * 2);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = view.getInt16(i * 2, true) / 32768;
  return out;
}

// ── 重采样 ──

function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  const q = (x * x) / 4;
  for (let k = 1; k < 40; k++) {
    term *= q / (k * k);
    sum += term;
    if (term < 1e-10 * sum) break;
  }
  return sum;
}

/**
 * 流式重采样（加窗 sinc，多相表）：把音频上下文的采样率（44100 / 48000…）变成 22050。
 * 不引入时间差：第 n 个输出样本正好对应输入的第 n × inRate ÷ outRate 个样本的时刻（需要的"将来"样本由内部缓冲等来，
 * 所以输出比输入晚到一点，但时间戳不变）。分几次喂和一次喂完结果一样。
 */
export class StreamResampler {
  private readonly step: number;
  private readonly half: number;
  private readonly phases = 256;
  private readonly table: Float32Array;
  /** 还留着的输入样本；buf[0] 是输入的第 bufStart 个样本 */
  private buf = new Float32Array(0);
  private bufStart = 0;
  private received = 0;
  /** 下一个要出的输出样本的序号 */
  private next = 0;

  constructor(
    readonly inRate: number,
    readonly outRate: number,
  ) {
    this.step = inRate / outRate;
    // 截止频率（以输入采样率为 1）：取两边奈奎斯特频率里低的那个，留 6% 过渡带
    const cutoff = (Math.min(inRate, outRate) / 2 / inRate) * 0.94;
    // 每边约 10 个过零点
    this.half = Math.max(8, Math.ceil(10 / (2 * cutoff)));
    const taps = 2 * this.half;
    const beta = 8;
    const i0 = besselI0(beta);
    this.table = new Float32Array(this.phases * taps);
    for (let p = 0; p < this.phases; p++) {
      const frac = p / this.phases;
      let sum = 0;
      for (let k = 0; k < taps; k++) {
        // 第 k 个抽头对应输入样本 floor(pos) - half + 1 + k，离 pos 的距离：
        const x = k - this.half + 1 - frac;
        const arg = 2 * cutoff * x;
        const sinc = Math.abs(arg) < 1e-9 ? 1 : Math.sin(Math.PI * arg) / (Math.PI * arg);
        const r = x / this.half;
        const w = Math.abs(r) >= 1 ? 0 : besselI0(beta * Math.sqrt(1 - r * r)) / i0;
        const h = 2 * cutoff * sinc * w;
        this.table[p * taps + k] = h;
        sum += h;
      }
      // 每个相位各自归一：直流增益正好是 1
      for (let k = 0; k < taps; k++) this.table[p * taps + k]! /= sum;
    }
  }

  /** 喂一段输入，拿到这次新算得出的输出（可能为空） */
  push(input: Float32Array): Float32Array<ArrayBuffer> {
    const merged = new Float32Array(this.buf.length + input.length);
    merged.set(this.buf);
    merged.set(input, this.buf.length);
    this.buf = merged;
    this.received += input.length;
    const taps = 2 * this.half;
    // 输出 n 需要输入样本 floor(n·step) - half + 1 … floor(n·step) + half
    const lastReady = Math.floor((this.received - 1 - this.half) / this.step);
    const count = Math.max(0, lastReady - this.next + 1);
    const out = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const pos = (this.next + i) * this.step;
      const base = Math.floor(pos);
      const phase = Math.min(this.phases - 1, Math.round((pos - base) * this.phases));
      const first = base - this.half + 1 - this.bufStart;
      const row = phase * taps;
      let acc = 0;
      for (let k = 0; k < taps; k++) {
        const idx = first + k;
        // 开头之前没有样本：当作 0
        if (idx >= 0) acc += this.buf[idx]! * this.table[row + k]!;
      }
      out[i] = acc;
    }
    this.next += count;
    // 以后再也用不到的输入样本丢掉
    const keepFrom = Math.max(0, Math.floor(this.next * this.step) - this.half + 1 - this.bufStart);
    if (keepFrom > 0) {
      this.buf = this.buf.slice(keepFrom);
      this.bufStart += keepFrom;
    }
    return out;
  }
}

// ── 切块 ──

export const VOICE_CHUNK = {
  /** 一块的样本数 */
  len: VOICE_SWAP.chunkHops * VOICE_SWAP.hop,
  /** 前后文各多少样本 */
  context: VOICE_SWAP.contextHops * VOICE_SWAP.hop,
  /** 交叠多少样本 */
  fade: VOICE_SWAP.fadeHops * VOICE_SWAP.hop,
  /** 一块多少秒 */
  sec: (VOICE_SWAP.chunkHops * VOICE_SWAP.hop) / VOICE_SWAP.sampleRate,
} as const;

export interface VoiceChunkJob {
  /** 这一段连续声音里的第几块（从 0 起）。第 seq 块覆盖样本 [seq × len, (seq + 1) × len) */
  seq: number;
  /** 送去处理的声音：这一块连同前后文（开头那一块前面没有前文） */
  piece: Float32Array<ArrayBuffer>;
  /** 这一块在 piece 里从哪开始、多长 */
  chunkStart: number;
  chunkLen: number;
  /** 换声后要留下的部分（从这一块的开头起，多留 fade 个样本与下一块交叠） */
  keepStart: number;
  keepLen: number;
}

/**
 * 把连续的 22050 Hz 声音切成一块块。块的边界都落在换声模型帧移的整数倍上，每块带前后文：
 * 这样两块各自换出来的波形在交叠处几乎一样（实测只差峰值的千分之三左右），再加上交叉淡化，接起来没有接缝。
 * 一块要等它后面的"后文"也到了才交出去（约晚 0.5 秒），这段等待算在"延后"里。
 */
export class VoiceChunker {
  private buf = new Float32Array(0);
  /** buf[0] 是这一段声音的第几个样本 */
  private bufStart = 0;
  private total = 0;
  private nextSeq = 0;

  push(samples: Float32Array): VoiceChunkJob[] {
    const { len, context, fade } = VOICE_CHUNK;
    const merged = new Float32Array(this.buf.length + samples.length);
    merged.set(this.buf);
    merged.set(samples, this.buf.length);
    this.buf = merged;
    this.total += samples.length;
    const jobs: VoiceChunkJob[] = [];
    for (;;) {
      const start = this.nextSeq * len;
      const need = start + len + context;
      if (this.total < need) break;
      const from = Math.max(0, start - context);
      const piece = this.buf.slice(from - this.bufStart, need - this.bufStart);
      jobs.push({ seq: this.nextSeq, piece, chunkStart: start - from, chunkLen: len, keepStart: start - from, keepLen: len + fade });
      this.nextSeq++;
      const keepFrom = Math.max(0, this.nextSeq * len - context);
      if (keepFrom > this.bufStart) {
        this.buf = this.buf.slice(keepFrom - this.bufStart);
        this.bufStart = keepFrom;
      }
    }
    return jobs;
  }
}

// ── 取声音时的精确计时 ──

/**
 * 取声音的节点（ScriptProcessor）给的时间戳不够准（各浏览器差一个缓冲的量级）。所以另接一路"时钟"进去：
 * 一个循环播放的 1 秒锯齿波，值 = 这一秒里的第几个样本 ÷ 采样率，从音频上下文的第 clockStartFrame 个样本开始放。
 * 读到的值 rampValue 加上粗略的时间估计 roughSec（只要准到 ±0.4 秒），就能算出这个缓冲第一个样本是上下文的第几个样本——一个样本都不差。
 */
export function tapStartFrame(rampValue: number, sampleRate: number, clockStartFrame: number, roughSec: number): number {
  const within = Math.round(rampValue * sampleRate);
  const loops = Math.round(roughSec - clockStartFrame / sampleRate - within / sampleRate);
  return clockStartFrame + Math.max(0, loops) * sampleRate + within;
}

/**
 * 前后两个缓冲接不接得上。页面主线程忙的时候，取声音的节点会丢掉一小截（Chromium 一次丢 128 个样本）甚至一整个缓冲：
 * 缺一小截（不超过 maxPatchFrames）就补上接着用，时间轴不动；缺得多、或者时间倒着走了，这一段作废、从这里另起一段。
 */
export function tapJoin(expectFrame: number | undefined, startFrame: number, maxPatchFrames: number): { kind: 'first' | 'joined' | 'restart' } | { kind: 'patch'; frames: number } {
  if (expectFrame === undefined) return { kind: 'first' };
  const gap = startFrame - expectFrame;
  if (gap === 0) return { kind: 'joined' };
  if (gap > 0 && gap <= maxPatchFrames) return { kind: 'patch', frames: gap };
  return { kind: 'restart' };
}

/** 补缺口用的那一小截：从缺口前最后一个样本直线连到缺口后第一个样本（几毫秒，不引入咔哒声） */
export function bridgeGap(from: number, to: number, frames: number): Float32Array {
  const out = new Float32Array(Math.max(0, frames));
  for (let i = 0; i < out.length; i++) out[i] = from + ((to - from) * (i + 1)) / (out.length + 1);
  return out;
}

// ── 要不要换 ──

export interface VoiceScore {
  id: string;
  /** 这一块连同前后文（约 2 秒）与这个人的声纹的相似度 */
  window: number;
  /** 只看这一块（约 1 秒）的相似度 */
  chunk: number;
}

export type VoiceKeepReason =
  /** 这一块没人说话 */
  | 'silence'
  /** 不像黑名单里的任何人（或拿不准） */
  | 'below'
  /** 来不及了 */
  | 'late'
  /** 伴随服务连不上 / 出错 / 超时 */
  | 'companion'
  /** 黑名单是空的（或都关着） */
  | 'empty';

export interface VoiceDecision {
  /** 要换的话是谁 */
  speakerId?: string;
  reason: 'match' | VoiceKeepReason;
  /** 最像的那个人的分数（界面上显示，方便你调严格程度） */
  best?: VoiceScore;
}

export function voiceThresholds(sensitivity: VoiceSensitivity): { window: number; chunk: number } {
  return VOICE_SWAP.thresholds[sensitivity] ?? VOICE_SWAP.thresholds.normal;
}

/**
 * 这一块换不换：两个相似度（带前后文的、只看这一块的）都过阈值才换；上一块已经在换同一个人时两个阈值各放宽一点。
 * 宁可漏换（放原声），不可错换：说话人交替处的那一块两边的人各占一半，分数上不去，就放原声。
 */
export function decideVoice(scores: readonly VoiceScore[], speech: boolean, previous: string | undefined, sensitivity: VoiceSensitivity): VoiceDecision {
  if (!scores.length) return { reason: 'empty' };
  if (!speech) return { reason: 'silence' };
  const t = voiceThresholds(sensitivity);
  // 黑名单里有几个人时逐个看：过了阈值的人里挑最像的（不能因为另一个人"带前后文的"分数略高、自己又没过线，就把过线的这个人挡掉）
  let best: VoiceScore | undefined;
  let match: VoiceScore | undefined;
  for (const s of scores) {
    if (!Number.isFinite(s.window) || !Number.isFinite(s.chunk)) continue;
    if (!best || s.window > best.window) best = s;
    const relax = previous === s.id ? VOICE_SWAP.hysteresis : 0;
    if (s.window >= t.window - relax && s.chunk >= t.chunk - relax && (!match || s.window > match.window)) match = s;
  }
  if (!best) return { reason: 'below' };
  return match ? { speakerId: match.id, reason: 'match', best: match } : { reason: 'below', best };
}

// ── 说话人交替处收边 ──

/**
 * 找停顿：x 的 [from, to) 里，响度连着低于阈值 minPauseMs 以上的地方。返回各个停顿的 [start, end)（相对 from 的样本数）。
 * 阈值跟着这一块最响的那一帧走（背景音乐一直响着的话找不到停顿——那就不收边）。
 */
export function findPauses(x: Float32Array, from: number, to: number, sampleRate: number = VOICE_SWAP.sampleRate): { start: number; end: number }[] {
  const t = VOICE_SWAP.turn;
  const frame = Math.max(1, Math.round((sampleRate * t.frameMs) / 1000));
  const a = Math.max(0, Math.min(x.length, from));
  const b = Math.max(a, Math.min(x.length, to));
  const n = Math.floor((b - a) / frame);
  if (n < 1) return [];
  const rms = new Float32Array(n);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    let sum = 0;
    const at = a + i * frame;
    for (let j = 0; j < frame; j++) {
      const v = x[at + j] ?? 0;
      sum += v * v;
    }
    const r = Math.sqrt(sum / frame);
    rms[i] = r;
    if (r > peak) peak = r;
  }
  const quiet = Math.max(t.quietFloor, peak * t.quietRatio);
  const minFrames = Math.ceil(t.minPauseMs / t.frameMs);
  const out: { start: number; end: number }[] = [];
  let run = -1;
  for (let i = 0; i <= n; i++) {
    const isQuiet = i < n && (rms[i] ?? 0) < quiet;
    if (isQuiet) {
      if (run < 0) run = i;
    } else if (run >= 0) {
      if (i - run >= minFrames) out.push({ start: run * frame, end: i * frame });
      run = -1;
    }
  }
  return out;
}

/**
 * 收到哪儿：head = 前一块有人说话但不是他时，换声从这一块的第几个样本才开始（第一个靠前的停顿的中点）；
 * tail = 后一块有人说话但不是他时，换声只留这一块的前多少个样本（最后一个靠后的停顿的中点）。没有合适的停顿就是 undefined（整块照换）。
 */
export function turnTrim(pauses: readonly { start: number; end: number }[], chunkLen: number): { head?: number; tail?: number } {
  const limit = chunkLen * VOICE_SWAP.turn.maxFrac;
  const mid = (p: { start: number; end: number }) => Math.round((p.start + p.end) / 2);
  const out: { head?: number; tail?: number } = {};
  // 停顿从块头就开始：前一块的人已经停了，停顿里没有别人的声音，但收到停顿中点也无妨（停顿里本来就没声）
  const first = pauses.find((p) => mid(p) <= limit);
  if (first) out.head = mid(first);
  for (let i = pauses.length - 1; i >= 0; i--) {
    const p = pauses[i]!;
    if (mid(p) >= chunkLen - limit) {
      out.tail = mid(p);
      break;
    }
  }
  return out;
}

/**
 * 邻块是不是"有人说话、但没认成黑名单里的人"（是别人，或拿不准）。拿不准的也算：那一块反正放原声，
 * 把原声延到最近的停顿再换，比在一个字中间切换干净，也不会把别人的话连带换掉。
 */
export function someoneElseSpeaking(decision: VoiceDecision): boolean {
  return decision.reason === 'below';
}

/** 还剩 budgetMs 就要播到这一块了：按最近换一块的用时看来不来得及（来不及就别白算，放原声） */
export function worthConverting(budgetMs: number, typicalConvertMs: number | undefined): boolean {
  return budgetMs > (typicalConvertMs ?? 400) * 1.25 + 60;
}

// ── 原声什么时候让开 ──

export interface GainEvent {
  /** 音频上下文时间（秒） */
  at: number;
  value: number;
  /** true = 从上一个事件线性过渡到这里；false = 到点直接设成这个值 */
  ramp: boolean;
}

/**
 * 一块换好的声音要在 start 开始放、放 len 秒，首尾各有 fade 秒的淡入淡出（尾巴伸到 start + len + fade）。
 * 原声的增益相应地：start 起 fade 秒内降到 0，start + len 起 fade 秒内回到 1。
 * 上一块换好的声音正好接在前面时（它在 prevEnd 结束，prevEnd = start），原声本来排着在这时回升——取消掉，接着保持 0。
 * 返回要先取消掉哪个时刻之后的安排（cancelFrom），再按顺序排这些事件。
 */
export function duckPlan(prevEnd: number | undefined, start: number, len: number, fade: number): { cancelFrom?: number; events: GainEvent[] } {
  const adjacent = prevEnd !== undefined && Math.abs(prevEnd - start) < 1e-4;
  const tail: GainEvent[] = [
    { at: start + len, value: 0, ramp: false },
    { at: start + len + fade, value: 1, ramp: true },
  ];
  if (adjacent) return { cancelFrom: start, events: [{ at: start, value: 0, ramp: false }, ...tail] };
  return {
    events: [{ at: start, value: 1, ramp: false }, { at: start + fade, value: 0, ramp: true }, ...tail],
  };
}

/**
 * 视频放到结尾、自己从头再放（循环播放的短视频；放完后页面自己重播的也算）：上一次报的位置离结尾不到 loopSlackSec，
 * 现在回到了开头 loopSlackSec 之内。时长不知道时不算。
 */
export function wrappedToStart(previousTime: number, currentTime: number, duration: number): boolean {
  const slack = VOICE_SWAP.loopSlackSec;
  return Number.isFinite(duration) && duration > slack * 2 && previousTime >= duration - slack && currentTime < slack;
}

/**
 * 绕回开头的那一刻，声音是不是接着来的（是才不清延后线）：
 * 放完之后延后线里的尾巴还没放完（drainUntil 还没到）就又从头放了——是；
 * 没放完过（drainUntil = 0）、视频一直在放——是（循环播放）；
 * 放完很久之后才点重播、或暂停着从结尾拖回开头——不是：延后线早空了 / 画面要立刻跟上，照拖动处理。
 */
export function soundContinues(drainUntil: number, now: number, paused: boolean): boolean {
  return drainUntil > 0 ? now < drainUntil : !paused;
}

// ── 延后的原声跟着现在的音量 ──

/** 视频的音量从 at（音频上下文的时间）起是 level（静音算 0）。字段不叫 volume：构建时检查换声脚本里不许出现改视频音量的写法，免得撞上 */
export interface VolumeChange {
  at: number;
  level: number;
}

/**
 * 接进音频图的声音已经乘过视频的音量，所以延后线里的原声带的是"几秒前"的音量：你点静音、调音量，要过了延后的那几秒才听得出来。
 * 这里算出口上该再乘多少：现在的音量 ÷ 这段声音被取走时的音量（任何一边是静音就是 0——静音立刻生效；取消静音后延后线里那几秒本来就是空的）。
 * history 按时间升序，第一条当作"一直如此"。音量变化的确切时刻只知道个大概（事件比声音晚到一点）：
 * 每个变化点前后 marginSec 之内取两边里小的那个——宁可轻一下，不可爆一声。
 * 返回现在的值，和之后按时间排好的变化。
 */
export function volumePlan(history: readonly VolumeChange[], now: number, delaySec: number, marginSec: number): { value: number; events: { at: number; value: number }[] } {
  const min = VOICE_SWAP.volume.min;
  const current = history[history.length - 1]?.level ?? 1;
  const gainFor = (captured: number) => (current >= min && captured >= min ? current / captured : 0);
  const steps = history.map((h, i) => ({ at: i === 0 ? -Infinity : h.at + delaySec, value: gainFor(h.level) }));
  if (!steps.length) return { value: 1, events: [] };
  // 比较时两边写成和下面 points 一模一样的算式（s.at ± marginSec）：换个写法（t ∓ marginSec）浮点数会差一丁点，
  // 正好落在变化点上的那一次就判错边，"回到正常音量"的那一步会丢掉
  const quietest = (t: number) => {
    let v = steps[0]!.value;
    for (const s of steps) if (s.at + marginSec <= t) v = s.value;
    for (const s of steps) if (s.at + marginSec > t && s.at - marginSec <= t) v = Math.min(v, s.value);
    return v;
  };
  const points = [...new Set(steps.flatMap((s) => [s.at - marginSec, s.at + marginSec]).filter((t) => Number.isFinite(t) && t > now))].sort((a, b) => a - b);
  const events: { at: number; value: number }[] = [];
  const value = quietest(now);
  let last = value;
  for (const at of points) {
    const v = quietest(at);
    if (v !== last) events.push({ at, value: v });
    last = v;
  }
  return { value, events };
}

/**
 * 音量变了，记进 history（原地改）。返回有没有变。
 * 钟停着（暂停）时连着改几次，时刻都一样：中间那几个音量没有取过任何声音，只留最后一个——不然暂停着来回拖音量条会越记越长。
 * 已经完全放过去的变化丢掉；实在太长（一直拖着音量条不放）就把最早的两段并成一段、按两段里大的那个音量算——只会偏轻，不会爆一声。
 */
export function noteVolume(history: VolumeChange[], now: number, level: number, delaySec: number, marginSec: number, cap: number = VOICE_SWAP.volume.maxHistory): boolean {
  const last = history[history.length - 1];
  if (!last) {
    history.push({ at: now, level });
    return true;
  }
  if (last.level === level) return false;
  if (history.length > 1 && last.at >= now) {
    last.level = level;
    if (history[history.length - 2]!.level === level) history.pop();
  } else history.push({ at: now, level });
  while (history.length > 1 && history[1]!.at + delaySec + marginSec < now) history.shift();
  while (history.length > Math.max(2, cap)) {
    history[1]!.level = Math.max(history[0]!.level, history[1]!.level);
    history.shift();
  }
  return true;
}

// ── 延后的画面 ──

/**
 * 延后画面存多大的图：不超过视频本身、不超过它在屏幕上实际显示的像素、不超过设置里的最高线数。保持比例，宽高取偶数。
 */
export function delayedFrameSize(videoW: number, videoH: number, boxW: number, boxH: number, dpr: number, maxHeight: number): { width: number; height: number } {
  if (!(videoW > 0) || !(videoH > 0)) return { width: 0, height: 0 };
  const shown = boxW > 0 && boxH > 0 ? Math.min((boxW * dpr) / videoW, (boxH * dpr) / videoH) : 1;
  const scale = Math.min(1, shown, maxHeight / videoH);
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  return { width: even(videoW * scale), height: even(videoH * scale) };
}

/** 两帧之间至少隔多久才存下一帧：不超过最高帧率，也不让延后的这几秒画面超出内存上限 */
export function frameMinInterval(width: number, height: number, delaySec: number): number {
  const byFps = 1 / VOICE_SWAP.frame.maxFps;
  const bytes = width * height * 4;
  if (!(bytes > 0)) return byFps;
  const maxFrames = Math.max(8, Math.floor(VOICE_SWAP.frame.maxBytes / bytes));
  return Math.max(byFps, (delaySec + 0.5) / maxFrames) * 0.9;
}

/**
 * 延后 delaySec 秒时，排队的画面最多留多少帧：最高帧率下这么多秒的画面都要存得下（多留 1 秒和几帧的余量）。
 * 延后的秒数改了，队列要按新的秒数重建——留着按短的秒数算的容量，到点的画面早被挤掉了，画面会停住。
 */
export function frameQueueCapacity(delaySec: number): number {
  return Math.ceil((delaySec + 1) * VOICE_SWAP.frame.maxFps) + 8;
}

/**
 * 等着显示的画面：每帧带一个"原本该在什么时候显示"的时间（音频上下文的时间），到了"那个时间 + 延后"才显示。
 * 画面和声音用的是同一个钟（音频上下文），所以不会越放越偏。
 */
export class FrameQueue<T> {
  private items: { at: number; frame: T }[] = [];
  dropped = 0;

  constructor(
    private readonly dispose: (frame: T) => void,
    private readonly maxItems = 600,
  ) {}

  get size(): number {
    return this.items.length;
  }

  /** 队里最早和最晚的画面隔了多少秒 */
  get spanSec(): number {
    return this.items.length > 1 ? this.items[this.items.length - 1]!.at - this.items[0]!.at : 0;
  }

  push(at: number, frame: T): void {
    this.items.push({ at, frame });
    while (this.items.length > this.maxItems) {
      this.dispose(this.items.shift()!.frame);
      this.dropped++;
    }
  }

  /**
   * 现在（now，同一个钟）该显示哪一帧：at + delay ≤ now 的里面最新的那个；更早的都丢掉。还没有到点的就返回空（接着显示上一帧）。
   * 返回的那一帧归调用方（画完自己释放）。
   */
  take(now: number, delay: number): { at: number; frame: T } | undefined {
    let pick: { at: number; frame: T } | undefined;
    while (this.items.length && this.items[0]!.at + delay <= now) {
      if (pick) this.dispose(pick.frame);
      pick = this.items.shift();
    }
    return pick;
  }

  clear(): void {
    for (const it of this.items) this.dispose(it.frame);
    this.items = [];
  }
}

// ── 哪些页面 ──

/** 换声只在 Chrome 版提供（Firefox 上没有实测过把视频的声音接进音频图，不放出来；DECISIONS §103） */
export const VOICE_SWAP_FIREFOX_NOTE = '换声目前只在 Chrome 版提供：Firefox 上没有实测过，不放出来。';

// ── 伴随服务的回应（当不可信输入校验）──

export interface VoiceOption {
  id: string;
  label: string;
}

export type CompanionState =
  /** 连得上、模型就绪 */
  | 'ok'
  /** 连得上，模型还在载入 */
  | 'loading'
  /** 连不上（没启动） */
  | 'down'
  /** 连得上，但协议版本 / 声音格式和扩展对不上 */
  | 'mismatch'
  /** 连得上，模型没能载入 */
  | 'error';

export interface CompanionHealth {
  state: CompanionState;
  /** 给人看的一句话 */
  message: string;
  version?: string;
  device?: string;
  /** 这个伴随服务的声纹、源音色各是多少维（黑名单里维数对不上的人要重新登记） */
  dims?: VoiceDims;
  voices: VoiceOption[];
}

export interface VoiceDims {
  embedding: number;
  tone: number;
}

/** 这个人登记时的向量和现在的伴随服务对得上吗（换了模型、维数变了就对不上：要重新登记）。不知道伴随服务的维数时不拦。 */
export function speakerFits(speaker: { embedding: readonly number[]; tone: readonly number[] }, dims: VoiceDims | undefined): boolean {
  return !dims || (speaker.embedding.length === dims.embedding && speaker.tone.length === dims.tone);
}

/**
 * 这台电脑是不是 Windows：只用来把启动伴随服务的命令写对——Windows 上通常没有 python3 这个命令（python.org 装的是 py 启动器），
 * 路径也写反斜杠（2026-12-08 在 Windows 上手测时照着 python3 敲，报"不是内部或外部命令"）。按浏览器的 UA 判断：精简过的 UA 里也留着 "Windows NT"。
 */
export function isWindowsUserAgent(ua: string | undefined): boolean {
  return /\bWindows\b/.test(ua ?? '');
}

/** 这个浏览器所在的电脑是不是 Windows（扩展页、后台、页面脚本里都能用；单元测试里是 Node，按不是） */
export const ON_WINDOWS = isWindowsUserAgent(globalThis.navigator?.userAgent);

export type CompanionScript = 'install' | 'run' | 'selftest';

/** 运行伴随服务的某个脚本的命令：在有 companion 文件夹的那一层运行（和 companion/tubemuse_voice/__init__.py 的 command() 写法一致） */
export function companionCommand(script: CompanionScript, windows: boolean = ON_WINDOWS): string {
  return windows ? `py companion\\${script}.py` : `python3 companion/${script}.py`;
}

/** 伴随服务没启动时怎么启动它；第一次用的人还不知道 companion 从哪里来（扩展的安装包里没有它，Release 页另有一个 zip） */
export function companionStartHint(windows: boolean = ON_WINDOWS): string {
  const where = windows ? '在命令提示符里 cd /d 到 companion 的上一层文件夹' : '在终端里 cd 到 companion 的上一层文件夹';
  return `${where}，运行 ${companionCommand('run', windows)}（第一次先运行 ${companionCommand('install', windows)}），保持那个窗口开着。还没有 companion：到 GitHub 的 Release 页下载和扩展同一版本的 tubemuse-<版本>-companion.zip，解压出来就是。`;
}

export function parseHealth(raw: unknown): CompanionHealth {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== 'object' || r.app !== 'tubemuse-voice') {
    return { state: 'mismatch', message: '本机 47800 端口上有别的程序在应答，不是 TubeMuse 的换声伴随服务。', voices: [] };
  }
  const version = typeof r.version === 'string' ? r.version.slice(0, 20) : undefined;
  if (r.protocol !== VOICE_SWAP.protocol || r.sampleRate !== VOICE_SWAP.sampleRate || r.hop !== VOICE_SWAP.hop) {
    return {
      state: 'mismatch',
      message: `伴随服务${version ? `（${version}）` : ''}和这个版本的扩展对不上：把仓库更新到同一个版本，重新启动伴随服务。`,
      ...(version ? { version } : {}),
      voices: [],
    };
  }
  if (r.ready !== true) {
    const err = typeof r.error === 'string' ? r.error.slice(0, 200) : '';
    return err
      ? { state: 'error', message: `伴随服务的模型没能载入：${err}`, ...(version ? { version } : {}), voices: [] }
      : { state: 'loading', message: '伴随服务正在载入模型，稍等几秒。', ...(version ? { version } : {}), voices: [] };
  }
  const voices: VoiceOption[] = [];
  if (Array.isArray(r.voices)) {
    for (const v of r.voices) {
      const o = v as { id?: unknown; label?: unknown } | null;
      if (o && typeof o.id === 'string' && ID_RE.test(o.id)) voices.push({ id: o.id, label: typeof o.label === 'string' && o.label.trim() ? o.label.trim().slice(0, 40) : o.id });
    }
  }
  if (!voices.length) return { state: 'error', message: `伴随服务没有报出任何替换音：重新运行 ${companionCommand('install')}。`, ...(version ? { version } : {}), voices: [] };
  const device = typeof r.device === 'string' ? r.device.slice(0, 20) : undefined;
  const dim = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 8 && v <= 1024 ? v : undefined);
  const embedding = dim(r.embeddingDim);
  const tone = dim(r.toneDim);
  const dims = embedding && tone ? { dims: { embedding, tone } } : {};
  return { state: 'ok', message: `伴随服务已就绪${device ? `（${device}）` : ''}`, ...(version ? { version } : {}), ...(device ? { device } : {}), ...dims, voices };
}

export interface EnrollResult {
  embedding: number[];
  tone: number[];
  speechSec?: number;
  selfMin?: number;
  selfMean?: number;
}

export function parseEnroll(raw: unknown): EnrollResult | undefined {
  const r = raw as Record<string, unknown> | null;
  if (!r || r.ok !== true) return undefined;
  const embedding = sanitizeVector(r.embedding);
  const tone = sanitizeVector(r.tone);
  if (!embedding || !tone) return undefined;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const speechSec = num(r.speechSec);
  const selfMin = num(r.selfMin);
  const selfMean = num(r.selfMean);
  return { embedding, tone, ...(speechSec !== undefined ? { speechSec } : {}), ...(selfMin !== undefined ? { selfMin } : {}), ...(selfMean !== undefined ? { selfMean } : {}) };
}

export function parseScore(raw: unknown, ids: readonly string[]): { speech: boolean; scores: VoiceScore[] } | undefined {
  const r = raw as Record<string, unknown> | null;
  if (!r || r.ok !== true || typeof r.speech !== 'boolean' || !Array.isArray(r.scores)) return undefined;
  const scores: VoiceScore[] = [];
  for (const s of r.scores) {
    const o = s as { id?: unknown; window?: unknown; chunk?: unknown } | null;
    if (!o || typeof o.id !== 'string' || !ids.includes(o.id) || typeof o.window !== 'number' || typeof o.chunk !== 'number') continue;
    if (!Number.isFinite(o.window) || !Number.isFinite(o.chunk)) continue;
    scores.push({ id: o.id, window: o.window, chunk: o.chunk });
  }
  return { speech: r.speech, scores };
}

/** 换好的声音：长度必须正好是要的那么多样本，否则不用（放原声） */
export function parseConvert(raw: unknown, keepLen: number): string | undefined {
  const r = raw as Record<string, unknown> | null;
  if (!r || r.ok !== true || typeof r.pcm !== 'string') return undefined;
  // base64 每 4 个字符 3 个字节；16 位样本
  const bytes = keepLen * 2;
  const expected = Math.ceil(bytes / 3) * 4;
  return r.pcm.length === expected && /^[A-Za-z0-9+/]+={0,2}$/.test(r.pcm) ? r.pcm : undefined;
}

/** 伴随服务回的错误里给人看的那句话 */
export function companionErrorMessage(raw: unknown): string | undefined {
  const m = (raw as { error?: { message?: unknown } } | null)?.error?.message;
  return typeof m === 'string' && m.trim() ? m.trim().slice(0, 300) : undefined;
}

// ── 页面与后台之间 ──

export type VoicePortRequest =
  | {
      type: 'chunk';
      /** 这一段连续声音的编号：拖动、换视频后编号变，旧编号的结果一律作废 */
      epoch: number;
      seq: number;
      pcm: string;
      chunkStart: number;
      chunkLen: number;
      keepStart: number;
      keepLen: number;
      /** 离这一块开始播放还有多少毫秒 */
      budgetMs: number;
    }
  | { type: 'reset' }
  /** 开之前先问一声伴随服务在不在（后台回一条 companion） */
  | { type: 'hello' }
  /** 没有声音可送的时候（暂停、静音）隔一会儿发一条，什么都不做：后台 30 秒收不到消息会休眠，连接就断了 */
  | { type: 'ping' };

export type VoicePortReply =
  | {
      type: 'result';
      epoch: number;
      seq: number;
      /** 换好的声音（没有 = 这一块放原声） */
      pcm?: string;
      speakerId?: string;
      reason: 'match' | VoiceKeepReason;
      best?: VoiceScore;
      /** 前一块有人说话但不是他：换好的声音从这一块的第 head 个样本才开始放（前面那一小截放原声） */
      head?: number;
      /** 这一块在后台用了多少毫秒 */
      ms: number;
    }
  /** 后一块有人说话但不是他：已经排好的第 seq 块只留前 keep 个样本，后面那一小截改回原声 */
  | { type: 'trim'; epoch: number; seq: number; keep: number }
  | { type: 'companion'; state: CompanionState; message: string };

export function parseVoicePortRequest(raw: unknown): VoicePortRequest | undefined {
  const m = raw as Record<string, unknown> | null;
  if (!m || typeof m !== 'object') return undefined;
  if (m.type === 'reset') return { type: 'reset' };
  if (m.type === 'hello') return { type: 'hello' };
  if (m.type === 'ping') return { type: 'ping' };
  if (m.type !== 'chunk' || typeof m.pcm !== 'string') return undefined;
  const int = (v: unknown, max: number) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : undefined);
  const epoch = int(m.epoch, 1e9);
  const seq = int(m.seq, 1e9);
  const max = VOICE_CHUNK.len + 2 * VOICE_CHUNK.context;
  const chunkStart = int(m.chunkStart, max);
  const chunkLen = int(m.chunkLen, max);
  const keepStart = int(m.keepStart, max);
  const keepLen = int(m.keepLen, max);
  if (epoch === undefined || seq === undefined || chunkStart === undefined || !chunkLen || keepStart === undefined || !keepLen) return undefined;
  // 一段最多"一块 + 前后文"那么长
  if (m.pcm.length > Math.ceil((max * 2) / 3) * 4 + 8) return undefined;
  const budgetMs = typeof m.budgetMs === 'number' && Number.isFinite(m.budgetMs) ? m.budgetMs : 0;
  return { type: 'chunk', epoch, seq, pcm: m.pcm, chunkStart, chunkLen, keepStart, keepLen, budgetMs };
}

// ── 页面的状态（给侧边栏）──

export type VoicePhase =
  /** 设置里关了 */
  | 'disabled'
  /** 这个页面上没有能换声的视频 */
  | 'none'
  /** 有视频，没开 */
  | 'off'
  /** 正在接入 */
  | 'starting'
  /** 开着 */
  | 'on'
  /** 没开成 */
  | 'error';

export interface VoiceStats {
  /** 送去认人的块数、换了的、放原声的、来不及的 */
  chunks: number;
  converted: number;
  kept: number;
  late: number;
  /** 取声音时中间断了几次（页面卡了一下）：每断一次，前后一两秒放的是原声 */
  gaps: number;
  /** 取声音时补上的小缺口数（听不出来，只是给排查用） */
  patches: number;
  /** 说话人交替处收了几次边（那一块里靠别人那一侧、停顿之外的零点几秒放的是原声） */
  trims: number;
  /** 最近几块在后台的平均用时（毫秒） */
  avgMs?: number;
  /** 和扩展后台的连接断过几次又自己连上了（后台休眠后会断；每次断开时还没回来的那一两块放的是原声） */
  reconnects?: number;
  /** 画面：排着队的帧数、因为内存上限丢掉的帧数 */
  frames: number;
  frameDrops: number;
  /** 画面比声音晚（+）/ 早（−）多少毫秒（最近显示的那一帧实际显示的时刻，减去它该显示的时刻） */
  avOffsetMs?: number;
}

export interface VoiceTabState {
  phase: VoicePhase;
  on: boolean;
  /** 一句话的状态 */
  status: string;
  hint?: string;
  delaySec: number;
  companion?: CompanionState;
  companionMessage?: string;
  /** 此刻听到的这一块是不是换过的、原说话人是谁 */
  swapping?: { speakerId: string; name: string };
  /** 最近认出的一块：最像谁、两个相似度 */
  last?: { speakerId: string; name: string; window: number; chunk: number; matched: boolean };
  stats?: VoiceStats;
  /** 采样（登记说话人）进行到哪了 */
  sample?: { state: 'recording' | 'done' | 'error'; sec: number; targetSec: number; message?: string };
}

export const VOICE_KEEP_LABELS: Record<VoiceKeepReason, string> = {
  silence: '没人说话',
  below: '不像黑名单里的人',
  late: '来不及换',
  companion: '伴随服务没应答',
  empty: '黑名单是空的',
};

/** 不能开时怎么说（phase = error 的几种情况） */
export const VOICE_BLOCK = {
  drm: { message: '这个视频受版权保护（DRM），浏览器不让读它的画面和声音：换不了声', hint: '原声照常播放。' },
  crossOrigin: { message: '这个视频来自别的网站、没有放行，浏览器不让读它的声音：换不了声', hint: '原声照常播放。' },
  noCapture: { message: '这个浏览器版本取不到视频的声音：换不了声', hint: '更新 Chrome 后再试。' },
  audioBlocked: { message: '浏览器还不让这个页面出声（页面没被点过）', hint: '在页面上点一下（例如暂停再播放），再开启换声。' },
  taken: { message: '这个视频的声音已经被别的扩展或页面自己接走了，换声接不进去', hint: '关掉别的会处理声音的扩展（均衡器、音量增强之类），刷新页面再试。' },
  empty: { message: '黑名单是空的（或里面的人都关着）', hint: '先在下面登记一个说话人。' },
  dub: { message: '这个视频正开着中文配音：配音是跟着没延后的画面放的，和换声不能同时开', hint: '先在「配音」页关掉配音。' },
} as const;
