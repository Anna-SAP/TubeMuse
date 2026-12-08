// 换声（用户 2026-12-07 要求，见 DECISIONS §103）：注入 YouTube 和片段录制支持的那些视频站。只在 Chrome 版里。
// 你在侧边栏「换声」页开启后，对正在看的这个视频：
// 1. 把 <video> 的声音接进音频图（createMediaElementSource——接上就拆不掉，所以关掉换声后声音仍经过这张图，只是原样直通）；
// 2. 原声和画面一起延后几秒（声音用延时节点，画面用一张叠在视频上的画布显示几秒前的帧；两者用同一个钟，不会越放越偏）；
// 3. 没延后的声音切成一块块经扩展后台交给这台电脑上的伴随服务：认出是黑名单里的人才换成你选的合成音色，
//    换好的那一块在延后的时间点上顶替原声；认不准、来不及、服务没应答，这一块就照放原声。
// 这个脚本自己不发任何网络请求（声音经扩展内部连接交给后台，后台只发往 127.0.0.1）；往页面里只放那一张画布（不挡点击）；
// 不碰播放器：不暂停、不跳转、不改音量和倍速、不点任何按钮；不保存声音和画面。
// 登记说话人时的采样：你点"开始采样"后经 captureStream() 取这个视频的声音，采够了交给侧边栏，侧边栏交给伴随服务算声纹，样本不存。

import { DEFAULT_SETTINGS, VOICE_SWAP } from '../config/defaults';
import { playerRootId } from '../core/multicc-protocol';
import { dubMix } from '../core/dub-mix';
import {
  FrameQueue,
  StreamResampler,
  VOICE_BLOCK,
  VOICE_CHUNK,
  VOICE_KEEP_LABELS,
  VOICE_SWAP_MSG,
  VOICE_SWAP_PORT,
  VoiceChunker,
  bridgeGap,
  companionCommand,
  delayedFrameSize,
  duckPlan,
  floatToPcmBase64,
  frameMinInterval,
  pcmBase64ToFloat,
  sanitizeVoiceSwapSettings,
  sanitizeVoiceSwapState,
  tapJoin,
  tapStartFrame,
  type CompanionState,
  type VoiceChunkJob,
  type VoiceKeepReason,
  type VoicePortReply,
  type VoicePortRequest,
  type VoiceStats,
  type VoiceSwapSettings,
  type VoiceTabState,
  type VolumeChange,
  volumePlan,
  frameQueueCapacity,
  noteVolume,
  soundContinues,
  wrappedToStart,
} from '../core/voice-swap';
import { captureVideoStream } from './capture-stream';
import { attachVoiceProbe } from './voice-swap-probe';

function alive(): boolean {
  try {
    return !!chrome.runtime?.id;
  } catch {
    return false;
  }
}

// ── 设置与黑名单（只读扩展存储）──

let settings: VoiceSwapSettings = { ...DEFAULT_SETTINGS.voiceSwap };
/** 黑名单里的人：id → 名字（画面角标和侧边栏上写"原说话人是谁"） */
let names: Record<string, string> = {};
/** 黑名单里开着的人数 */
let enabledSpeakers = 0;

function readStored(all: Record<string, unknown>): void {
  if ('settings' in all) settings = sanitizeVoiceSwapSettings((all.settings as { voiceSwap?: unknown } | undefined)?.voiceSwap);
  if ('voiceSwap' in all) {
    const state = sanitizeVoiceSwapState(all.voiceSwap);
    names = Object.fromEntries(state.speakers.map((s) => [s.id, s.name]));
    enabledSpeakers = state.speakers.filter((s) => s.enabled).length;
  }
}

// ── 找视频 ──

function visibleArea(v: HTMLVideoElement): number {
  const r = v.getBoundingClientRect();
  if (r.width < 160 || r.height < 90) return 0;
  const w = Math.min(r.right, window.innerWidth) - Math.max(r.left, 0);
  const h = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * 正在看的那个视频。YouTube：当前播放器（播放页 #movie_player，Shorts #shorts-player）里的 <video>。
 * 别的站：屏幕上看得见的视频里，正在放且开着声音的优先，其次画面最大的。
 */
function findVideo(): HTMLVideoElement | null {
  // 别的站上没有这两个 ID 的元素，直接走下面；Shorts 页面上藏着的 #movie_player 不认（playerRootId 只给 #shorts-player）
  const inPlayer = document.getElementById(playerRootId(location.pathname))?.querySelector('video');
  if (inPlayer) return inPlayer;
  let best: HTMLVideoElement | null = null;
  let bestScore = 0;
  for (const v of Array.from(document.querySelectorAll('video'))) {
    if (v.readyState < 1) continue;
    const area = visibleArea(v);
    if (!area) continue;
    const score = area * (!v.paused && !v.muted ? 4 : !v.paused ? 2 : 1);
    if (score > bestScore) {
      bestScore = score;
      best = v;
    }
  }
  return best;
}

// ── 把视频的声音接进音频图 ──

interface Wiring {
  src: MediaElementAudioSourceNode;
  /** 原样直通的那一路：换声关着时是 1，开着时是 0（这时听的是延后的那一路） */
  direct: GainNode;
  /** 这个视频所有的声音（直通的、延后的、换好的）汇到这里再出去 */
  out: GainNode;
}

/** 整个页面共用一个音频上下文（浏览器对一个页面能开几个有上限）。接过的视频以后都靠它出声，所以它不关闭。 */
let audio: AudioContext | undefined;
const wirings = new WeakMap<HTMLVideoElement, Wiring>();

async function running(ctx: AudioContext): Promise<boolean> {
  if (ctx.state === 'running') return true;
  await Promise.race([ctx.resume().catch(() => undefined), new Promise((r) => setTimeout(r, VOICE_SWAP.resumeTimeoutMs))]);
  return (ctx.state as AudioContextState) === 'running';
}

function ramp(param: AudioParam, to: number, ctx: AudioContext): void {
  const now = ctx.currentTime;
  param.cancelScheduledValues(now);
  param.setValueAtTime(param.value, now);
  param.linearRampToValueAtTime(to, now + 0.03);
}

function framesReadable(v: HTMLVideoElement): boolean {
  try {
    const g = new OffscreenCanvas(1, 1).getContext('2d');
    g?.drawImage(v, 0, 0, 1, 1);
    g?.getImageData(0, 0, 1, 1);
    return true;
  } catch {
    return false;
  }
}

// ── 一次换声 ──

interface Session {
  video: HTMLVideoElement;
  wiring: Wiring;
  ctx: AudioContext;
  /** 延后多少秒（开的时候定下；设置改了就整段重来） */
  delaySec: number;
  delay: DelayNode;
  origGain: GainNode;
  /** 延后的原声出去之前再乘一道：现在的音量 ÷ 这段声音被取走时的音量（静音、调音量立刻听得出来，见 volumePlan） */
  origVol: GainNode;
  /** 这几秒里视频的音量是怎么变的（第一条当作"一直如此"） */
  volumes: VolumeChange[];
  /** 前两次取声音时用的倍数：音量刚调低时，缓冲里前一截还是原来的音量，不能按新的倍数放大 */
  tapScales: [number, number];
  convBus: GainNode;
  tap: AudioNode[];
  proc: ScriptProcessorNode;
  clock: AudioBufferSourceNode;
  clockStartFrame: number;
  port: chrome.runtime.Port;
  /** 上一次往后台发消息是什么时候（Date.now()）：太久没发就补一条空的，别让后台睡着 */
  lastPost: number;
  /** 最近几次重新连后台的时间：连着断就不再试 */
  reconnects: number[];
  events: AbortController;
  canvas: HTMLCanvasElement;
  g: CanvasRenderingContext2D;
  queue: FrameQueue<ImageBitmap>;
  /** 每次整段重来（拖动、换视频、改延后）加一：旧的画面、旧的结果作废 */
  generation: number;
  /** 这一段连续声音的编号（发给后台；声音断了一下也会变） */
  epoch: number;
  /** 这个样本之前的声音属于上一段，不要 */
  flushFrame: number;
  segStartFrame: number;
  expectFrame: number | undefined;
  /** 上一个缓冲的最后一个样本（补小缺口时从它连过去） */
  lastSample: number;
  /** 刚开 / 刚重来：第一块开始攒之前的那零点几秒不属于任何一块，换不了——延后的原声在那一小截先不出声（免得漏一声原音色）。记的是从什么时候起（音频时钟） */
  gatedSince: number | undefined;
  /** 取到、还没处理的缓冲（回调里只拷贝，处理挪到回调外面） */
  pending: { ramp: number; roughSec: number; mono: Float32Array }[];
  wake: MessageChannel;
  resampler: StreamResampler | undefined;
  chunker: VoiceChunker | undefined;
  /** 送出去的块：第几块 → 它该在什么时候开始播（音频上下文时间） */
  jobs: Map<number, number>;
  sources: Set<AudioBufferSourceNode>;
  /** 排进去的换好的声音：什么时候到什么时候、原说话人是谁 */
  intervals: { start: number; end: number; speakerId: string }[];
  /** 最近排进去的那一块换好的声音（下一块紧接着它时原声不用回升；后一块有人说话但不是他时把它收短） */
  lastConv: { seq: number; playAt: number; end: number; node: AudioBufferSourceNode; env: GainNode; interval: { start: number; end: number; speakerId: string } } | undefined;
  /** 画面 */
  frameW: number;
  frameH: number;
  minInterval: number;
  lastFrameAt: number;
  needPoster: boolean;
  bufferingUntil: number;
  /** 放完了、换了片源（进广告、接着放下一个）：把延后线里的最后几秒放完再停钟 */
  drainUntil: number;
  /** 视频上一次报的播放位置（看是不是放到结尾自己从头再放） */
  lastTime: number;
  boxKey: string;
  styleKey: string;
  styleAt: number;
  reinserts: number;
  vfc: number | undefined;
  raf: number | undefined;
  stats: VoiceStats;
  last: VoiceTabState['last'];
  lastKeep: VoiceKeepReason | undefined;
}

let session: Session | undefined;
/** 你开着（这个标签页；刷新页面后要重新开） */
let want = false;
let engaging = false;
let lastTry = 0;
let error: { message: string; hint?: string } | undefined;
let note: string | undefined;
let companion: { state: CompanionState; message: string } | undefined;

function volumeOf(v: HTMLVideoElement): number {
  return v.muted ? 0 : v.volume;
}

function applyVolumePlan(s: Session): void {
  const now = s.ctx.currentTime;
  const plan = volumePlan(s.volumes, now, s.delaySec, VOICE_SWAP.volume.marginSec);
  const gain = s.origVol.gain;
  gain.cancelScheduledValues(0);
  gain.setTargetAtTime(plan.value, now, 0.005);
  for (const e of plan.events) gain.setTargetAtTime(e.value, e.at, 0.005);
}

/** 你调了音量 / 点了静音：换好的声音立刻跟上；延后线里的原声带的是几秒前的音量，出口上补回来 */
function onVolume(s: Session): void {
  const level = volumeOf(s.video);
  s.convBus.gain.value = level;
  if (noteVolume(s.volumes, s.ctx.currentTime, level, s.delaySec, VOICE_SWAP.volume.marginSec)) applyVolumePlan(s);
}

/** 延后线清空了：里面不再有"几秒前的音量"的声音 */
function resetVolume(s: Session): void {
  s.volumes = [{ at: 0, level: volumeOf(s.video) }];
  s.convBus.gain.value = s.volumes[0]!.level;
  applyVolumePlan(s);
}

function post(s: Session, m: VoicePortRequest): void {
  try {
    s.port.postMessage(m);
    s.lastPost = Date.now();
  } catch {
    // 连接断了：后台休眠的话 onDisconnect 里重新连；扩展被重新加载的话 tick 里会发现并关掉
  }
}

/** 这个连接上的回话和断开都记在这一次换声名下（重新连过之后，旧连接上迟到的事件不算数） */
function wirePort(s: Session, port: chrome.runtime.Port): void {
  s.port = port;
  port.onMessage.addListener((m: VoicePortReply) => {
    if (session === s && s.port === port) onReply(s, m);
  });
  port.onDisconnect.addListener(() => {
    if (session !== s || s.port !== port) return;
    if (alive() && reconnect(s)) return;
    stop();
    note = '和扩展后台的连接断了，换声已关闭（原声照常播放）。需要的话再开一次。';
    want = false;
    pushState();
  });
}

/**
 * 后台休眠后连接会断（暂停着的标签页在后台放久了，定时器被浏览器放慢，空消息也救不了）：扩展还在的话重新连上接着用，
 * 延后线和画面都不动。断开时还没回来的那几块等不到结果，放的是原声。短时间内连着断（后台不认这个页面）就不再试。
 */
function reconnect(s: Session): boolean {
  const now = Date.now();
  s.reconnects = s.reconnects.filter((t) => now - t < VOICE_SWAP.port.reconnectWindowMs);
  if (s.reconnects.length >= VOICE_SWAP.port.maxReconnects) return false;
  s.reconnects.push(now);
  try {
    wirePort(s, chrome.runtime.connect({ name: VOICE_SWAP_PORT }));
  } catch {
    return false;
  }
  s.jobs.clear();
  s.stats.reconnects = (s.stats.reconnects ?? 0) + 1;
  // 新的后台不记得上一块是谁：从头认；顺便问一声伴随服务在不在
  post(s, { type: 'hello' });
  post(s, { type: 'reset' });
  return true;
}

function startSegment(s: Session, startFrame: number): void {
  s.epoch++;
  s.segStartFrame = startFrame;
  s.resampler = new StreamResampler(s.ctx.sampleRate, VOICE_SWAP.sampleRate);
  s.chunker = new VoiceChunker();
  if (s.gatedSince !== undefined) {
    // 第一块从这个样本开始：延后的原声也从这里才出声
    s.gatedSince = undefined;
    s.origGain.gain.setValueAtTime(1, startFrame / s.ctx.sampleRate + s.delaySec);
  }
  s.jobs.clear();
  post(s, { type: 'reset' });
}

/** 取到的一个缓冲：算出它在音频时钟上的准确位置，接到这一段上，凑够一块就送出去 */
function feed(s: Session, ramp: number, roughSec: number, mono: Float32Array): void {
  const sr = s.ctx.sampleRate;
  const n = mono.length;
  if (roughSec * sr < s.flushFrame - n) return;
  const startFrame = tapStartFrame(ramp, sr, s.clockStartFrame, roughSec);
  if (startFrame < s.flushFrame) return;
  const join = tapJoin(s.chunker ? s.expectFrame : undefined, startFrame, VOICE_SWAP.tapPatchFrames);
  if (join.kind === 'first' || join.kind === 'restart') {
    // 中间丢了一大段（页面卡了一下）：时间接不上了，从这里另起一段——之前攒了一半的那一块放原声
    if (join.kind === 'restart') s.stats.gaps++;
    startSegment(s, startFrame);
  } else if (join.kind === 'patch') {
    s.stats.patches++;
    for (const job of s.chunker!.push(s.resampler!.push(bridgeGap(s.lastSample, mono[0]!, join.frames)))) sendJob(s, job);
  }
  s.expectFrame = startFrame + n;
  s.lastSample = mono[n - 1]!;
  for (const job of s.chunker!.push(s.resampler!.push(mono))) sendJob(s, job);
}

function sendJob(s: Session, job: VoiceChunkJob): void {
  const startAt = s.segStartFrame / s.ctx.sampleRate + (job.seq * VOICE_CHUNK.len) / VOICE_SWAP.sampleRate;
  const playAt = startAt + s.delaySec;
  // 黑名单空着、或视频静音着：不用送（放原声）
  if (!enabledSpeakers || volumeOf(s.video) < VOICE_SWAP.volume.min) return;
  s.stats.chunks++;
  s.jobs.set(job.seq, playAt);
  post(s, {
    type: 'chunk',
    epoch: s.epoch,
    seq: job.seq,
    pcm: floatToPcmBase64(job.piece),
    chunkStart: job.chunkStart,
    chunkLen: job.chunkLen,
    keepStart: job.keepStart,
    keepLen: job.keepLen,
    budgetMs: (playAt - s.ctx.currentTime - VOICE_SWAP.scheduleMarginSec) * 1000,
  });
}

/**
 * 把换好的一块排到它该播的时刻，原声在那一秒让开。来不及了返回 false（原声照放）。
 * head = 前一块有人说话但不是他：这一块的前 head 个样本不换（放原声），换好的声音从那之后才接上。
 */
function schedule(s: Session, seq: number, playAt: number, pcm: string, speakerId: string, head: number): boolean {
  const ctx = s.ctx;
  if (playAt < ctx.currentTime + VOICE_SWAP.scheduleMarginSec) return false;
  const samples = pcmBase64ToFloat(pcm);
  const buffer = ctx.createBuffer(1, samples.length, VOICE_SWAP.sampleRate);
  buffer.copyToChannel(samples, 0);
  const node = ctx.createBufferSource();
  node.buffer = buffer;
  const fadeSec = VOICE_CHUNK.fade / VOICE_SWAP.sampleRate;
  const headSec = Math.max(0, Math.min(head, VOICE_CHUNK.len - VOICE_CHUNK.fade * 2)) / VOICE_SWAP.sampleRate;
  const startAt = playAt + headSec;
  const end = playAt + VOICE_CHUNK.len / VOICE_SWAP.sampleRate;
  const env = ctx.createGain();
  env.gain.setValueAtTime(0, startAt);
  env.gain.linearRampToValueAtTime(1, startAt + fadeSec);
  env.gain.setValueAtTime(1, end);
  env.gain.linearRampToValueAtTime(0, end + fadeSec);
  node.connect(env);
  env.connect(s.convBus);
  node.onended = () => {
    env.disconnect();
    s.sources.delete(node);
  };
  node.start(startAt, headSec);
  s.sources.add(node);
  const plan = duckPlan(s.lastConv?.end, startAt, end - startAt, fadeSec);
  const gain = s.origGain.gain;
  if (plan.cancelFrom !== undefined) gain.cancelScheduledValues(plan.cancelFrom);
  for (const ev of plan.events) {
    if (ev.ramp) gain.linearRampToValueAtTime(ev.value, ev.at);
    else gain.setValueAtTime(ev.value, ev.at);
  }
  const interval = { start: startAt, end, speakerId };
  s.intervals.push(interval);
  s.lastConv = { seq, playAt, end, node, env, interval };
  if (headSec > 0) s.stats.trims++;
  return true;
}

/** 后一块有人说话但不是他：把刚排好的第 seq 块收短到前 keep 个样本，后面那一小截改回原声。已经播过那儿了就不动。 */
function trimTail(s: Session, seq: number, keep: number): void {
  const c = s.lastConv;
  if (!c || c.seq !== seq || !Number.isInteger(keep) || keep <= 0 || keep >= VOICE_CHUNK.len) return;
  const fadeSec = VOICE_CHUNK.fade / VOICE_SWAP.sampleRate;
  const cutAt = c.playAt + keep / VOICE_SWAP.sampleRate;
  if (cutAt >= c.end || cutAt < c.interval.start + fadeSec * 2 || cutAt < s.ctx.currentTime + VOICE_SWAP.scheduleMarginSec) return;
  c.env.gain.cancelScheduledValues(cutAt);
  c.env.gain.setValueAtTime(1, cutAt);
  c.env.gain.linearRampToValueAtTime(0, cutAt + fadeSec);
  const gain = s.origGain.gain;
  gain.cancelScheduledValues(cutAt);
  gain.setValueAtTime(0, cutAt);
  gain.linearRampToValueAtTime(1, cutAt + fadeSec);
  try {
    c.node.stop(cutAt + fadeSec + 0.01);
  } catch {
    // 已经放完了
  }
  c.end = cutAt;
  c.interval.end = cutAt;
  s.stats.trims++;
}

function onReply(s: Session, m: VoicePortReply): void {
  if (m.type === 'companion') {
    companion = { state: m.state, message: m.message };
    return;
  }
  if (m.epoch !== s.epoch) return;
  if (m.type === 'trim') {
    trimTail(s, m.seq, m.keep);
    return;
  }
  const playAt = s.jobs.get(m.seq);
  s.jobs.delete(m.seq);
  if (playAt === undefined) return;
  s.stats.avgMs = s.stats.avgMs === undefined ? m.ms : Math.round(s.stats.avgMs * 0.8 + m.ms * 0.2);
  if (m.best) {
    s.last = { speakerId: m.best.id, name: names[m.best.id] ?? '（已移除）', window: m.best.window, chunk: m.best.chunk, matched: m.reason === 'match' };
  }
  if (m.pcm && m.speakerId && m.reason === 'match') {
    if (schedule(s, m.seq, playAt, m.pcm, m.speakerId, typeof m.head === 'number' && Number.isInteger(m.head) && m.head > 0 ? m.head : 0)) {
      s.stats.converted++;
      s.lastKeep = undefined;
    } else {
      s.stats.late++;
      s.lastKeep = 'late';
    }
    return;
  }
  const reason: VoiceKeepReason = m.reason === 'match' ? 'companion' : m.reason;
  if (reason === 'late') s.stats.late++;
  else s.stats.kept++;
  s.lastKeep = reason;
}

/** 延后线里的声音和排着队的画面全部作废，从现在重新攒（拖动、改了延后秒数）。之后的几秒是静止画面、没有声音。 */
function flush(s: Session): void {
  const ctx = s.ctx;
  const now = ctx.currentTime;
  s.wiring.src.disconnect(s.delay);
  s.delay.disconnect();
  s.delay = ctx.createDelay(VOICE_SWAP.delay.maxSec + 1);
  s.delay.delayTime.value = s.delaySec;
  s.wiring.src.connect(s.delay);
  s.delay.connect(s.origGain);
  s.origGain.gain.cancelScheduledValues(0);
  s.origGain.gain.setValueAtTime(0, now);
  s.gatedSince = now;
  for (const node of s.sources) {
    node.onended = null;
    try {
      node.stop();
    } catch {
      // 还没开始的也算停了
    }
    node.disconnect();
  }
  s.sources.clear();
  s.intervals = [];
  s.lastConv = undefined;
  s.jobs.clear();
  s.chunker = undefined;
  s.resampler = undefined;
  s.expectFrame = undefined;
  s.pending = [];
  s.flushFrame = Math.ceil(now * ctx.sampleRate);
  s.generation++;
  s.queue.clear();
  s.needPoster = true;
  s.bufferingUntil = now + s.delaySec;
  s.drainUntil = 0;
  resetVolume(s);
  post(s, { type: 'reset' });
}

/** 视频暂停时把钟停住（延后线里还没放出来的那几秒留着，继续播放时接着放）；放完了、换了片源，让最后几秒放完再停。 */
function syncClock(s: Session): void {
  const v = s.video;
  const run = !v.paused || s.ctx.currentTime < s.drainUntil;
  if (run && s.ctx.state === 'suspended') void s.ctx.resume().catch(() => undefined);
  else if (!run && s.ctx.state === 'running') void s.ctx.suspend().catch(() => undefined);
}

/** 画面比声音多等的那一点：声音从排好到真正从扬声器出来还要这么久（蓝牙耳机可以有零点几秒） */
function outputLatency(ctx: AudioContext): number {
  const l = ctx.outputLatency;
  return typeof l === 'number' && Number.isFinite(l) ? Math.min(0.5, Math.max(0, l)) : 0;
}

function audibleNow(s: Session): { speakerId: string } | undefined {
  const t = s.ctx.currentTime - outputLatency(s.ctx);
  while (s.intervals.length && s.intervals[0]!.end < t - 1) s.intervals.shift();
  return s.intervals.find((i) => t >= i.start && t < i.end);
}

function paint(s: Session, frame: ImageBitmap): void {
  const c = s.canvas;
  if (c.width !== frame.width || c.height !== frame.height) {
    c.width = frame.width;
    c.height = frame.height;
  }
  const g = s.g;
  g.drawImage(frame, 0, 0);
  // 画上第一帧才露出来（开的时候视频暂停着的话还没有帧：先不盖住视频，免得一块黑）
  if (c.style.visibility) c.style.visibility = '';
  if (!settings.badge) return;
  const buffering = s.ctx.currentTime < s.bufferingUntil;
  const who = buffering ? undefined : audibleNow(s);
  // 这张画布在页面里，页面自己的脚本读得到上面的像素：角标只写"换声中"，不写黑名单里的人的名字（名字在侧边栏里显示）
  const text = buffering ? '换声：正在缓冲…' : who ? '换声中' : '';
  if (!text) return;
  const size = Math.max(12, Math.round(c.height * 0.034));
  g.font = `600 ${size}px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
  g.textBaseline = 'middle';
  const pad = Math.round(size * 0.5);
  const w = Math.ceil(g.measureText(text).width) + pad * 2;
  const h = Math.round(size * 1.7);
  const x = Math.round(size * 0.7);
  const y = Math.round(size * 0.7);
  g.fillStyle = 'rgba(0, 0, 0, 0.62)';
  g.fillRect(x, y, w, h);
  g.fillStyle = '#fff';
  g.fillText(text, x + pad, y + h / 2);
}

function draw(): void {
  const s = session;
  if (!s) return;
  s.raf = requestAnimationFrame(draw);
  const now = s.ctx.currentTime - outputLatency(s.ctx);
  const item = s.queue.take(now, s.delaySec);
  s.stats.frames = s.queue.size;
  s.stats.frameDrops = s.queue.dropped;
  if (!item) return;
  paint(s, item.frame);
  s.stats.avOffsetMs = Math.round((now - (item.at + s.delaySec)) * 1000);
  item.frame.close();
}

function onFrame(_now: number, meta: VideoFrameCallbackMetadata): void {
  const s = session;
  if (!s) return;
  s.vfc = s.video.requestVideoFrameCallback(onFrame);
  if (!s.frameW || !s.frameH) return;
  // 这一帧"原本"在什么时候显示（音频上下文的钟）；到这个时间 + 延后才画出来
  const lead = Math.max(0, Math.min(0.1, (meta.expectedDisplayTime - performance.now()) / 1000));
  const at = s.ctx.currentTime + lead;
  if (!s.needPoster && at - s.lastFrameAt < s.minInterval) return;
  const poster = s.needPoster;
  s.needPoster = false;
  s.lastFrameAt = at;
  const generation = s.generation;
  createImageBitmap(s.video, { resizeWidth: s.frameW, resizeHeight: s.frameH, resizeQuality: 'low' }).then(
    (frame) => {
      if (session !== s || s.generation !== generation) return frame.close();
      // 重新攒的头几秒：先把第一帧摆出来（静止），免得还停在拖动之前的画面上
      if (poster) paint(s, frame);
      s.queue.push(at, frame);
    },
    () => undefined,
  );
}

/** 画布跟着视频的位置和大小走（只读视频的布局，写的只有我们自己这张画布的样式） */
function layout(s: Session): boolean {
  const v = s.video;
  const c = s.canvas;
  if (!c.isConnected || c.parentNode !== v.parentNode) {
    // 页面把画布拿掉了（重画了播放器）：放回去；一再被拿掉就不跟它抢
    if (++s.reinserts > 6) return false;
    v.insertAdjacentElement('afterend', c);
  }
  const boxKey = `${v.offsetLeft},${v.offsetTop},${v.offsetWidth},${v.offsetHeight}`;
  if (boxKey !== s.boxKey) {
    s.boxKey = boxKey;
    c.style.left = `${v.offsetLeft}px`;
    c.style.top = `${v.offsetTop}px`;
    c.style.width = `${v.offsetWidth}px`;
    c.style.height = `${v.offsetHeight}px`;
  }
  const now = performance.now();
  if (now - s.styleAt > 1000) {
    s.styleAt = now;
    const cs = getComputedStyle(v);
    const styleKey = [cs.objectFit, cs.objectPosition, cs.transform, cs.transformOrigin, cs.zIndex, cs.borderRadius].join('|');
    if (styleKey !== s.styleKey) {
      s.styleKey = styleKey;
      c.style.objectFit = cs.objectFit;
      c.style.objectPosition = cs.objectPosition;
      c.style.transform = cs.transform === 'none' ? '' : cs.transform;
      c.style.transformOrigin = cs.transformOrigin;
      c.style.zIndex = cs.zIndex;
      c.style.borderRadius = cs.borderRadius;
    }
  }
  const size = delayedFrameSize(v.videoWidth, v.videoHeight, v.clientWidth, v.clientHeight, window.devicePixelRatio || 1, settings.frameHeight);
  if (size.width !== s.frameW || size.height !== s.frameH) {
    s.frameW = size.width;
    s.frameH = size.height;
    s.minInterval = frameMinInterval(size.width, size.height, s.delaySec);
  }
  return true;
}

function fail(block: { message: string; hint?: string }): void {
  error = { message: block.message, ...(block.hint ? { hint: block.hint } : {}) };
  want = false;
}

/** 开之前问一声伴随服务（经后台）：没应答就不开——开了也只是白白把原声延后几秒 */
function hello(port: chrome.runtime.Port): Promise<{ state: CompanionState; message: string } | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => done(undefined), VOICE_SWAP.timeouts.healthMs + 1500);
    const onMessage = (m: VoicePortReply) => {
      if (m?.type === 'companion') done({ state: m.state, message: m.message });
    };
    const onDisconnect = () => done(undefined);
    function done(v: { state: CompanionState; message: string } | undefined) {
      clearTimeout(timer);
      port.onMessage.removeListener(onMessage);
      port.onDisconnect.removeListener(onDisconnect);
      resolve(v);
    }
    port.onMessage.addListener(onMessage);
    port.onDisconnect.addListener(onDisconnect);
    try {
      port.postMessage({ type: 'hello' } satisfies VoicePortRequest);
    } catch {
      done(undefined);
    }
  });
}

async function engage(): Promise<void> {
  if (engaging || session) return;
  engaging = true;
  lastTry = Date.now();
  try {
    if (!settings.enabled) return fail({ message: '换声已关闭', hint: '在侧边栏「换声」页最下面的设置里打开。' });
    const video = findVideo();
    // 还没有视频：开着等（tick 里会再试）
    if (!video) return;
    if (dubMix()?.audio()) return fail(VOICE_BLOCK.dub);
    if (!enabledSpeakers) return fail(VOICE_BLOCK.empty);
    if ((video as HTMLVideoElement & { mediaKeys?: unknown }).mediaKeys) return fail(VOICE_BLOCK.drm);
    if (typeof video.requestVideoFrameCallback !== 'function') return fail(VOICE_BLOCK.noCapture);
    if (!wirings.has(video)) {
      // 来自别的网站、没有放行的视频：接进音频图只会得到静音，而且接上就拆不掉——所以先用 captureStream() 探一下，浏览器不让取就不接
      const probe = captureVideoStream(video);
      if (!probe.ok) return fail(probe.reason === 'unsupported' ? VOICE_BLOCK.noCapture : VOICE_BLOCK.crossOrigin);
      for (const t of probe.stream.getTracks()) t.stop();
    }
    if (video.readyState >= 2 && !framesReadable(video)) return fail(VOICE_BLOCK.crossOrigin);

    let port: chrome.runtime.Port;
    try {
      port = chrome.runtime.connect({ name: VOICE_SWAP_PORT });
    } catch {
      return fail({ message: '扩展刚更新过，这个页面上的脚本已经失效', hint: '刷新页面后再开。' });
    }
    const health = await hello(port);
    if (!health || health.state !== 'ok') {
      port.disconnect();
      companion = health ?? { state: 'down', message: '本机的换声伴随服务没有应答。' };
      return fail({ message: `${companion.message.replace(/。$/, '')}：没有开启换声，原声照常播放`, hint: health?.state === 'loading' ? '等几秒再开。' : `启动伴随服务（${companionCommand('run')}）后再开。` });
    }
    companion = health;
    if (!want || !video.isConnected) return port.disconnect();

    const fresh = !audio;
    const ctx = audio ?? new AudioContext();
    if (!(await running(ctx))) {
      port.disconnect();
      if (fresh) void ctx.close().catch(() => undefined);
      return fail(VOICE_BLOCK.audioBlocked);
    }
    audio = ctx;
    if (!want || !video.isConnected) return port.disconnect();
    let wiring = wirings.get(video);
    if (!wiring) {
      let src: MediaElementAudioSourceNode;
      try {
        src = ctx.createMediaElementSource(video);
      } catch {
        port.disconnect();
        return fail(VOICE_BLOCK.taken);
      }
      // 接上的同一拍就把直通那一路连好：声音不断
      const direct = ctx.createGain();
      const out = ctx.createGain();
      src.connect(direct);
      direct.connect(out);
      out.connect(ctx.destination);
      wiring = { src, direct, out };
      wirings.set(video, wiring);
      attachVoiceProbe(ctx, out, video);
    }
    start(video, wiring, ctx, port);
  } finally {
    engaging = false;
    pushState();
  }
}

/** 排队等着显示的画面最多存几帧：按延后的秒数定（延后改长了要跟着变大，不然到点的帧早被挤掉，画面就停住了） */
function newFrameQueue(delaySec: number): FrameQueue<ImageBitmap> {
  return new FrameQueue<ImageBitmap>((f) => f.close(), frameQueueCapacity(delaySec));
}

function start(video: HTMLVideoElement, wiring: Wiring, ctx: AudioContext, port: chrome.runtime.Port): void {
  const sr = ctx.sampleRate;
  const delaySec = settings.delaySec;
  const delay = ctx.createDelay(VOICE_SWAP.delay.maxSec + 1);
  delay.delayTime.value = delaySec;
  const origGain = ctx.createGain();
  const origVol = ctx.createGain();
  const convBus = ctx.createGain();
  origGain.gain.setValueAtTime(0, ctx.currentTime);
  wiring.src.connect(delay);
  delay.connect(origGain);
  origGain.connect(origVol);
  origVol.connect(wiring.out);
  convBus.connect(wiring.out);
  ramp(wiring.direct.gain, 0, ctx);

  // 取没延后的声音：左右声道 + 一路"时钟"（循环的 1 秒锯齿波，见 tapStartFrame）一起进 ScriptProcessor，每个缓冲第一个样本的时间一个样本都不差
  const up = new GainNode(ctx, { channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
  const split = ctx.createChannelSplitter(2);
  const merge = ctx.createChannelMerger(3);
  const clockBuffer = ctx.createBuffer(1, sr, sr);
  const clockData = clockBuffer.getChannelData(0);
  for (let i = 0; i < sr; i++) clockData[i] = i / sr;
  const clock = ctx.createBufferSource();
  clock.buffer = clockBuffer;
  clock.loop = true;
  const clockStartFrame = Math.ceil((ctx.currentTime + 0.05) * sr);
  clock.start(clockStartFrame / sr);
  const proc = ctx.createScriptProcessor(VOICE_SWAP.tapBuffer, 3, 1);
  const sink = ctx.createGain();
  sink.gain.value = 0;
  wiring.src.connect(up);
  up.connect(split);
  split.connect(merge, 0, 0);
  split.connect(merge, 1, 1);
  clock.connect(merge, 0, 2);
  merge.connect(proc);
  proc.connect(sink);
  sink.connect(ctx.destination);

  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.dataset.tubemuse = 'voice-swap';
  canvas.style.cssText = 'position:absolute;margin:0;padding:0;border:0;pointer-events:none;background:#000;display:block;visibility:hidden;';
  const g = canvas.getContext('2d', { alpha: false });
  if (!g) {
    port.disconnect();
    for (const n of [delay, origGain, origVol, convBus, up, split, merge, proc, sink]) n.disconnect();
    wiring.src.disconnect(delay);
    wiring.src.disconnect(up);
    ramp(wiring.direct.gain, 1, ctx);
    return fail({ message: '浏览器没能创建画布，没法延后画面：没有开启换声' });
  }

  const events = new AbortController();
  const s: Session = {
    video,
    wiring,
    ctx,
    delaySec,
    delay,
    origGain,
    origVol,
    volumes: [],
    tapScales: [Infinity, Infinity],
    convBus,
    tap: [up, split, merge, sink],
    proc,
    clock,
    clockStartFrame,
    port,
    lastPost: Date.now(),
    reconnects: [],
    events,
    canvas,
    g,
    queue: newFrameQueue(delaySec),
    generation: 0,
    epoch: 0,
    // 时钟接上后的头 0.35 秒不取（锯齿波还没开始，时间算不准）
    flushFrame: clockStartFrame + Math.ceil(0.3 * sr),
    segStartFrame: 0,
    expectFrame: undefined,
    lastSample: 0,
    gatedSince: ctx.currentTime,
    pending: [],
    wake: new MessageChannel(),
    resampler: undefined,
    chunker: undefined,
    jobs: new Map(),
    sources: new Set(),
    intervals: [],
    lastConv: undefined,
    frameW: 0,
    frameH: 0,
    minInterval: 1 / VOICE_SWAP.frame.maxFps,
    lastFrameAt: -1,
    needPoster: true,
    bufferingUntil: ctx.currentTime + delaySec,
    drainUntil: 0,
    lastTime: video.currentTime,
    boxKey: '',
    styleKey: '',
    styleAt: 0,
    reinserts: -1,
    vfc: undefined,
    raf: undefined,
    stats: { chunks: 0, converted: 0, kept: 0, late: 0, gaps: 0, patches: 0, trims: 0, frames: 0, frameDrops: 0 },
    last: undefined,
    lastKeep: undefined,
  };

  // 回调里只拷贝：Chromium 在回调期间拿着缓冲的锁，这时音频线程来写就丢一小截——回调越短丢得越少。重活挪到回调外（feed）。
  proc.onaudioprocess = (e) => {
    if (session !== s) return;
    const input = e.inputBuffer;
    const n = input.length;
    const left = input.getChannelData(0);
    const right = input.getChannelData(1);
    // 取到的声音已经乘过视频的音量：除回去，让伴随服务拿到的是正常响度（换好的声音再按音量放出来）
    const volume = volumeOf(video);
    const scaleNow = volume >= VOICE_SWAP.volume.min ? 0.5 / volume : 0;
    // 音量刚调低（倍数变大）时，这个缓冲里前一截还是原来的音量：取最近三次里最小的倍数，只会偏轻、不会爆音。
    // 静音着的缓冲里什么都没有，不参与比较（记成无穷大）——不然取消静音后头两个缓冲的声音会被白白抹掉
    const scale = Math.min(scaleNow, s.tapScales[0], s.tapScales[1]);
    s.tapScales = [volume >= VOICE_SWAP.volume.min ? scaleNow : Infinity, s.tapScales[0]];
    const mono = new Float32Array(n);
    for (let i = 0; i < n; i++) mono[i] = (left[i]! + right[i]!) * scale;
    s.pending.push({ ramp: input.getChannelData(2)[0]!, roughSec: e.playbackTime - (2 * n) / sr, mono });
    s.wake.port2.postMessage(0);
  };
  s.wake.port1.onmessage = () => {
    if (session !== s) return;
    for (const item of s.pending.splice(0)) feed(s, item.ramp, item.roughSec, item.mono);
  };

  wirePort(s, port);

  const on = (type: string, fn: () => void) => video.addEventListener(type, fn, { signal: events.signal });
  on('timeupdate', () => {
    if (!video.seeking) s.lastTime = video.currentTime;
  });
  on('seeking', () => {
    // 放到结尾自己从头再放（循环播放的短视频）：声音是接着来的，延后线不用清——清了每一圈开头都要哑几秒。
    // 放完很久才点重播、暂停着从结尾拖回开头不算：照拖动处理（清掉、重新缓冲）
    const wrapped = wrappedToStart(s.lastTime, video.currentTime, video.duration) && soundContinues(s.drainUntil, ctx.currentTime, video.paused);
    s.lastTime = video.currentTime;
    if (!wrapped) flush(s);
  });
  // 换了片源（进广告、广告放完、接着放下一个）：延后线里那几秒是还没放出来的正片，照常放完，不丢
  on('emptied', () => {
    s.lastTime = 0;
    s.drainUntil = ctx.currentTime + s.delaySec + 0.3;
    syncClock(s);
  });
  on('pause', () => syncClock(s));
  on('play', () => syncClock(s));
  on('playing', () => {
    // 新的内容放起来了："让尾巴放完"到此为止——之后一暂停钟就该停
    s.drainUntil = 0;
    syncClock(s);
  });
  on('ended', () => {
    s.drainUntil = ctx.currentTime + s.delaySec + 0.3;
    syncClock(s);
  });
  on('volumechange', () => onVolume(s));

  session = s;
  resetVolume(s);
  note = undefined;
  error = undefined;
  if (!layout(s)) {
    stop();
    return fail({ message: '这个页面不让往播放器里放东西，没法延后画面：没有开启换声' });
  }
  s.vfc = video.requestVideoFrameCallback(onFrame);
  s.raf = requestAnimationFrame(draw);
  syncClock(s);
}

/** 关掉：声音立刻回到原样直通，画布拿走。音频图里接视频的那个节点留着（拆不掉），以后声音一直经过它直通。 */
function stop(): void {
  const s = session;
  if (!s) return;
  session = undefined;
  s.events.abort();
  s.proc.onaudioprocess = null;
  s.wake.port1.onmessage = null;
  s.wake.port1.close();
  s.pending = [];
  if (s.vfc !== undefined) s.video.cancelVideoFrameCallback(s.vfc);
  if (s.raf !== undefined) cancelAnimationFrame(s.raf);
  ramp(s.wiring.direct.gain, 1, s.ctx);
  try {
    s.wiring.src.disconnect(s.delay);
    s.wiring.src.disconnect(s.tap[0]!);
  } catch {
    // 已经断开了
  }
  for (const node of s.sources) {
    node.onended = null;
    try {
      node.stop();
    } catch {
      // 没开始的
    }
    node.disconnect();
  }
  s.sources.clear();
  try {
    s.clock.stop();
  } catch {
    // 没开始的
  }
  for (const n of [s.delay, s.origGain, s.origVol, s.convBus, s.clock, s.proc, ...s.tap]) n.disconnect();
  s.queue.clear();
  s.canvas.remove();
  try {
    s.port.disconnect();
  } catch {
    // 已经断了
  }
  // 钟可能因为暂停停着：直通要它走着
  if (s.ctx.state === 'suspended') void s.ctx.resume().catch(() => undefined);
}

// ── 登记说话人时的采样 ──

interface Sampling {
  video: HTMLVideoElement;
  ctx: AudioContext;
  tracks: MediaStreamTrack[];
  proc: ScriptProcessorNode;
  resampler: StreamResampler;
  parts: Float32Array[];
  samples: number;
}

let sampling: Sampling | undefined;
let sampleState: VoiceTabState['sample'];

function endSampling(): Float32Array | undefined {
  const sm = sampling;
  if (!sm) return undefined;
  sampling = undefined;
  sm.proc.onaudioprocess = null;
  sm.proc.disconnect();
  for (const t of sm.tracks) t.stop();
  void sm.ctx.close().catch(() => undefined);
  const out = new Float32Array(sm.samples);
  let at = 0;
  for (const p of sm.parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function finishSampling(): void {
  const pcm = endSampling();
  if (!pcm) return;
  const sec = pcm.length / VOICE_SWAP.sampleRate;
  if (sec < VOICE_SWAP.enroll.minSec) {
    sampleState = { state: 'error', sec, targetSec: VOICE_SWAP.enroll.targetSec, message: `只采到 ${sec.toFixed(0)} 秒，至少要 ${VOICE_SWAP.enroll.minSec} 秒：让视频接着放这个人说话的那一段，再采一次` };
    return pushState();
  }
  sampleState = { state: 'done', sec, targetSec: VOICE_SWAP.enroll.targetSec };
  try {
    // 样本只在这条扩展内部消息里：侧边栏交给本机的伴随服务算声纹，不存
    void chrome.runtime.sendMessage({ type: VOICE_SWAP_MSG.sampleDone, pcm: floatToPcmBase64(pcm), sec }).catch(() => undefined);
  } catch {
    // 扩展已重新加载
  }
  pushState();
}

async function startSampling(): Promise<void> {
  if (sampling) return;
  const target = VOICE_SWAP.enroll.targetSec;
  const bad = (message: string) => {
    sampleState = { state: 'error', sec: 0, targetSec: target, message };
  };
  const video = session?.video ?? findVideo();
  if (!video) return bad('这个页面上没找到正在看的视频');
  if ((video as HTMLVideoElement & { mediaKeys?: unknown }).mediaKeys) return bad(VOICE_BLOCK.drm.message);
  const got = captureVideoStream(video);
  if (!got.ok) return bad(got.reason === 'unsupported' ? VOICE_BLOCK.noCapture.message : VOICE_BLOCK.crossOrigin.message);
  const tracks = got.stream.getAudioTracks();
  if (!tracks.length) {
    for (const t of got.stream.getTracks()) t.stop();
    return bad('这个视频没有声音轨（或还没开始播放）：先让它放起来，再采样');
  }
  for (const t of got.stream.getVideoTracks()) t.stop();
  const ctx = new AudioContext();
  if (!(await running(ctx))) {
    for (const t of tracks) t.stop();
    void ctx.close().catch(() => undefined);
    return bad(`${VOICE_BLOCK.audioBlocked.message}。${VOICE_BLOCK.audioBlocked.hint}`);
  }
  const source = ctx.createMediaStreamSource(new MediaStream(tracks));
  const proc = ctx.createScriptProcessor(VOICE_SWAP.tapBuffer, 2, 1);
  const sink = ctx.createGain();
  sink.gain.value = 0;
  source.connect(proc);
  proc.connect(sink);
  sink.connect(ctx.destination);
  const sm: Sampling = { video, ctx, tracks, proc, resampler: new StreamResampler(ctx.sampleRate, VOICE_SWAP.sampleRate), parts: [], samples: 0 };
  proc.onaudioprocess = (e) => {
    if (sampling !== sm) return;
    // 暂停着、在拖动时不计（那时没有声音）
    if (video.paused || video.seeking) return;
    const input = e.inputBuffer;
    const left = input.getChannelData(0);
    const right = input.numberOfChannels > 1 ? input.getChannelData(1) : left;
    const mono = new Float32Array(input.length);
    for (let i = 0; i < mono.length; i++) mono[i] = (left[i]! + right[i]!) * 0.5;
    const out = sm.resampler.push(mono);
    if (out.length) {
      sm.parts.push(out);
      sm.samples += out.length;
    }
    const sec = sm.samples / VOICE_SWAP.sampleRate;
    sampleState = { state: 'recording', sec, targetSec: target };
    if (sec >= target) finishSampling();
  };
  sampling = sm;
  sampleState = { state: 'recording', sec: 0, targetSec: target };
}

// ── 状态 ──

function tabState(): VoiceTabState {
  const base = { delaySec: settings.delaySec, ...(companion ? { companion: companion.state, companionMessage: companion.message } : {}), ...(sampleState ? { sample: sampleState } : {}) };
  if (!settings.enabled) return { ...base, phase: 'disabled', on: false, status: '换声已关闭（在「换声」页最下面的设置里打开）' };
  const s = session;
  if (s) {
    const buffering = s.ctx.currentTime < s.bufferingUntil;
    const who = buffering ? undefined : audibleNow(s);
    const trouble = companion && companion.state !== 'ok' ? companion : undefined;
    const status = buffering
      ? `正在缓冲（画面和声音一起延后 ${s.delaySec} 秒）…`
      : trouble
        ? trouble.state === 'down'
          ? `伴随服务没有应答：现在放的是原声（仍延后 ${s.delaySec} 秒），它恢复后自动接着换`
          : `${trouble.message.replace(/[。.]$/, '')}——现在放的是原声（仍延后 ${s.delaySec} 秒）`
        : who
          ? `正在换声：原说话人是 ${names[who.speakerId] ?? '黑名单里的人'}`
          : `开着：现在是原声${s.lastKeep ? `（${VOICE_KEEP_LABELS[s.lastKeep]}）` : ''}`;
    const fullscreenVideo = document.fullscreenElement === s.video || document.pictureInPictureElement === s.video;
    return {
      ...base,
      phase: 'on',
      on: true,
      status,
      ...(fullscreenVideo ? { hint: '现在全屏 / 画中画的是视频本身，延后的画面盖不上去：声音比画面晚。退出后用播放器自己的全屏按钮。' } : {}),
      ...(who ? { swapping: { speakerId: who.speakerId, name: names[who.speakerId] ?? '黑名单里的人' } } : {}),
      ...(s.last ? { last: s.last } : {}),
      stats: { ...s.stats },
    };
  }
  if (engaging) return { ...base, phase: 'starting', on: true, status: '正在开启…' };
  if (error) return { ...base, phase: 'error', on: false, status: error.message, ...(error.hint ? { hint: error.hint } : {}) };
  if (!findVideo()) return { ...base, phase: 'none', on: want, status: want ? '已开启：等这个页面上有视频在放' : '这个页面上没找到正在看的视频' };
  return { ...base, phase: 'off', on: want, status: note ?? (want ? '已开启：正在接入这个视频…' : '没开：视频照常播放') };
}

let lastPushed = '';

function pushState(): void {
  if (!alive()) return;
  const state = tabState();
  // 一直在变的（统计、最近一块的分数、采样秒数）不为它推送：侧边栏每秒问一次
  const { stats: _stats, last: _last, sample, ...stable } = state;
  const key = JSON.stringify({ ...stable, sample: sample ? { state: sample.state, message: sample.message } : undefined });
  if (key === lastPushed) return;
  lastPushed = key;
  try {
    void chrome.runtime.sendMessage({ type: VOICE_SWAP_MSG.state, state }).catch(() => undefined);
  } catch {
    // 扩展已重新加载
  }
}

function tick(): void {
  if (!alive()) {
    // 扩展被重新加载 / 卸载：关掉换声，声音回到直通（这个脚本之后什么都不做）
    stop();
    endSampling();
    clearInterval(timer);
    return;
  }
  const s = session;
  if (!s && !want && !engaging && !sampling) {
    // 平时（没开换声、没在采样）：不看页面、不发消息。接过声音的视频靠这个钟走着才有声音，只看一眼它停没停
    if (audio && audio.state === 'suspended') void audio.resume().catch(() => undefined);
    return;
  }
  if (s) {
    const current = findVideo();
    if (!settings.enabled) {
      stop();
      want = false;
    } else if (!s.video.isConnected || (current && current !== s.video && !current.paused && s.video.paused)) {
      // 页面换了一个视频元素（信息流里划到下一条）：放下这个，下面接着去接新的
      stop();
    } else if (dubMix()?.audio()) {
      stop();
      fail(VOICE_BLOCK.dub);
    } else if (s.delaySec !== settings.delaySec) {
      s.delaySec = settings.delaySec;
      s.queue.clear();
      s.queue = newFrameQueue(s.delaySec);
      if (s.frameW && s.frameH) s.minInterval = frameMinInterval(s.frameW, s.frameH, s.delaySec);
      flush(s);
    } else if (!layout(s)) {
      stop();
      fail({ message: '这个页面一再把延后的画面拿掉，换声已关闭（原声照常播放）' });
    } else {
      syncClock(s);
      if (Date.now() - s.lastPost > VOICE_SWAP.port.pingMs) post(s, { type: 'ping' });
      if (s.gatedSince !== undefined && s.ctx.currentTime > s.gatedSince + 1.5) {
        // 取声音的那一路一直没来数据：不能让原声一直哑着
        s.gatedSince = undefined;
        s.origGain.gain.setValueAtTime(1, s.ctx.currentTime);
      }
    }
  } else if (audio && audio.state === 'suspended') {
    // 没在换声：接过的视频靠这个钟走着才有声音
    void audio.resume().catch(() => undefined);
  }
  if (want && !session && !engaging && !error && Date.now() - lastTry > 1000) void engage();
  if (sampling && !sampling.video.isConnected) {
    endSampling();
    sampleState = { state: 'error', sec: 0, targetSec: VOICE_SWAP.enroll.targetSec, message: '视频换了，采样中断：重新采一次' };
  }
  pushState();
}

const timer = setInterval(tick, VOICE_SWAP.tickMs);

// 载入时只读设置和黑名单，不看页面、不发消息：侧边栏「换声」页开着时自己会来问（每秒一次）
chrome.storage.local.get(['settings', 'voiceSwap']).then(
  (all) => readStored({ settings: all.settings, voiceSwap: all.voiceSwap }),
  () => undefined,
);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  const next: Record<string, unknown> = {};
  if (changes.settings) next.settings = changes.settings.newValue;
  if (changes.voiceSwap) next.voiceSwap = changes.voiceSwap.newValue;
  readStored(next);
});

chrome.runtime.onMessage.addListener((msg: unknown, sender, sendResponse: (r: VoiceTabState) => void) => {
  // 只听扩展自己的页面（侧边栏）
  if (sender.id !== chrome.runtime.id || sender.tab) return false;
  const m = msg as { type?: string; on?: unknown; action?: unknown } | null;
  if (m?.type === VOICE_SWAP_MSG.getState) {
    sendResponse(tabState());
    return false;
  }
  if (m?.type === VOICE_SWAP_MSG.toggle) {
    error = undefined;
    note = undefined;
    if (m.on === true) {
      want = true;
      void engage().then(() => sendResponse(tabState()));
      return true;
    }
    want = false;
    stop();
    sendResponse(tabState());
    pushState();
    return false;
  }
  if (m?.type === VOICE_SWAP_MSG.sample) {
    if (m.action === 'start') {
      sampleState = undefined;
      if (!settings.enabled) {
        // "启用换声"关着：不取这个视频的声音
        sampleState = { state: 'error', sec: 0, targetSec: VOICE_SWAP.enroll.targetSec, message: '换声已关闭（在「换声」页的设置里打开）' };
        sendResponse(tabState());
        return false;
      }
      void startSampling().then(() => {
        sendResponse(tabState());
        pushState();
      });
      return true;
    }
    if (m.action === 'stop') finishSampling();
    else {
      endSampling();
      sampleState = undefined;
    }
    sendResponse(tabState());
    pushState();
    return false;
  }
  return false;
});
