// 换声（DECISIONS §103）：和这台电脑上的伴随服务打交道、存黑名单、替一个标签页逐块"认人 → 换声"。
// 声音只发往 ctx.endpoints.voiceCompanion（127.0.0.1），不出这台电脑；这里不打任何日志。
// 任何一步拿不准、失败、来不及，这一块就不换（页面那边放原声）——宁可漏换，不可错换。

import { VOICE_SWAP } from '../config/defaults';
import {
  COMPANION_START_HINT,
  VOICE_CHUNK,
  cleanSpeakerName,
  companionErrorMessage,
  decideVoice,
  findPauses,
  parseConvert,
  parseEnroll,
  parseHealth,
  parseScore,
  parseVoicePortRequest,
  pcmBase64ToFloat,
  someoneElseSpeaking,
  turnTrim,
  worthConverting,
  type CompanionHealth,
  type CompanionState,
  type EnrollResult,
  type VoicePortReply,
  type VoicePortRequest,
  type VoiceSpeaker,
  type VoiceSwapState,
} from '../core/voice-swap';
import type { AppContext } from './context';
import { AppError } from './errors';
import { newId, stores } from './repo';

const DOWN_MESSAGE = '本机的换声伴随服务没有启动（连不上 127.0.0.1:47800）。视频照常放原声。';

/** 伴随服务没应答（没启动、超时、断了） */
class CompanionDown extends Error {}

async function call(ctx: AppContext, path: string, body: unknown | undefined, timeoutMs: number): Promise<{ status: number; json: unknown }> {
  let res: Response;
  try {
    res = await ctx.http(`${ctx.endpoints.voiceCompanion}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      // 不带 Cookie、不带来源页面；不跟随跳转（本机服务没有理由跳转）
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      cache: 'no-store',
      // 取整：剩余时间是算出来的小数，有的运行环境不收小数
      signal: AbortSignal.timeout(Math.max(1, Math.round(timeoutMs))),
    });
  } catch {
    throw new CompanionDown();
  }
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    json = undefined;
  }
  return { status: res.status, json };
}

/** 伴随服务在不在、就绪没有、有哪些替换音。连不上不抛错：返回 state = 'down'。 */
export async function voiceHealth(ctx: AppContext): Promise<CompanionHealth> {
  try {
    const { status, json } = await call(ctx, '/v1/health', undefined, VOICE_SWAP.timeouts.healthMs);
    if (status !== 200) return { state: 'mismatch', message: `本机 47800 端口上的程序回了 ${status}，不像是 TubeMuse 的换声伴随服务。`, voices: [] };
    return parseHealth(json);
  } catch {
    return { state: 'down', message: DOWN_MESSAGE, voices: [] };
  }
}

function failure(status: number, json: unknown, what: string): AppError {
  const said = companionErrorMessage(json);
  if (status === 503) return new AppError('voice_swap', said ?? '伴随服务还没就绪', '等几秒再试。');
  if (status === 403) return new AppError('voice_swap', '伴随服务拒绝了这个扩展的请求', '启动伴随服务时如果用了 --allow-origin，核对里面的扩展 ID。');
  return new AppError('voice_swap', `${what}：${said ?? `伴随服务回了 ${status}`}`);
}

const down = () => new AppError('voice_swap', DOWN_MESSAGE, COMPANION_START_HINT);

/** 从一段样本（22050 Hz 单声道 16 位 PCM 的 base64）算出声纹和源音色。样本不存。 */
export async function voiceEnroll(ctx: AppContext, pcm: string): Promise<EnrollResult> {
  let r: { status: number; json: unknown };
  try {
    r = await call(ctx, '/v1/enroll', { pcm }, VOICE_SWAP.timeouts.enrollMs);
  } catch {
    throw down();
  }
  if (r.status !== 200) throw failure(r.status, r.json, '样本没能用上');
  const out = parseEnroll(r.json);
  if (!out) throw new AppError('voice_swap', '伴随服务回的声纹读不懂', '把仓库和伴随服务更新到同一个版本。');
  return out;
}

/** 试听：把一小段样本换成某个替换音。返回换好的 PCM（base64），长度正好 keepLen 个样本。 */
export async function voicePreview(ctx: AppContext, input: { pcm: string; keepStart: number; keepLen: number; tone: readonly number[]; voice: string }): Promise<string> {
  let r: { status: number; json: unknown };
  try {
    r = await call(ctx, '/v1/convert', input, VOICE_SWAP.timeouts.enrollMs);
  } catch {
    throw down();
  }
  if (r.status !== 200) throw failure(r.status, r.json, '试听没能换出来');
  const out = parseConvert(r.json, input.keepLen);
  if (!out) throw new AppError('voice_swap', '伴随服务回的声音长度不对，没有播放');
  return out;
}

// ── 黑名单 ──

export const readVoiceSwap = (ctx: AppContext): Promise<VoiceSwapState> => stores.voiceSwap.read(ctx.kv);

export async function addVoiceSpeaker(ctx: AppContext, input: { name: string; voice: string; enroll: EnrollResult }): Promise<VoiceSpeaker> {
  const name = cleanSpeakerName(input.name);
  if (!name) throw new AppError('input', '给这个说话人起个名字');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(input.voice)) throw new AppError('input', '先选一个替换音');
  const speaker: VoiceSpeaker = {
    id: newId('vs'),
    name,
    voice: input.voice,
    embedding: [...input.enroll.embedding],
    tone: [...input.enroll.tone],
    enabled: true,
    createdAt: ctx.now(),
    ...(input.enroll.speechSec !== undefined ? { speechSec: input.enroll.speechSec } : {}),
    ...(input.enroll.selfMin !== undefined ? { selfMin: input.enroll.selfMin } : {}),
    ...(input.enroll.selfMean !== undefined ? { selfMean: input.enroll.selfMean } : {}),
  };
  let full = false;
  await stores.voiceSwap.update(ctx.kv, ctx.locker, (s) => {
    if (s.speakers.length >= VOICE_SWAP.maxSpeakers) {
      full = true;
      return s;
    }
    return { speakers: [...s.speakers, speaker] };
  });
  if (full) throw new AppError('input', `黑名单最多 ${VOICE_SWAP.maxSpeakers} 个人`, '先移除一个不用的。');
  return speaker;
}

export async function updateVoiceSpeaker(ctx: AppContext, id: string, patch: { name?: string; voice?: string; enabled?: boolean }): Promise<void> {
  const name = patch.name === undefined ? undefined : cleanSpeakerName(patch.name);
  if (name === '') throw new AppError('input', '名字不能是空的');
  if (patch.voice !== undefined && !/^[A-Za-z0-9_-]{1,64}$/.test(patch.voice)) throw new AppError('input', '这个替换音不认识');
  await stores.voiceSwap.update(ctx.kv, ctx.locker, (s) => ({
    speakers: s.speakers.map((sp) =>
      sp.id === id
        ? { ...sp, ...(name ? { name } : {}), ...(patch.voice !== undefined ? { voice: patch.voice } : {}), ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}) }
        : sp,
    ),
  }));
}

export async function removeVoiceSpeaker(ctx: AppContext, id: string): Promise<void> {
  await stores.voiceSwap.update(ctx.kv, ctx.locker, (s) => ({ speakers: s.speakers.filter((sp) => sp.id !== id) }));
}

// ── 一个标签页的换声会话（后台里，连着页面脚本的那条连接）──

type ChunkRequest = Extract<VoicePortRequest, { type: 'chunk' }>;

/**
 * 页面一块块送声音过来，这里一块一块地处理（伴随服务一次也只算一个）：
 * 认人（/v1/score）→ 换不换（decideVoice）→ 来得及才换（/v1/convert）→ 回给页面。
 * 排队等着的块如果已经过了播放时间就直接回"来不及"，不白算。
 * 伴随服务连续失败几次后歇几秒（期间一律放原声），并告诉页面它没应答；恢复了也告诉页面。
 */
export class VoiceSwapSession {
  private queue: ChunkRequest[] = [];
  /** 每块送来的时刻（和 queue 一一对应），用来算它在排队时又过了多久 */
  private arrived: number[] = [];
  private running = false;
  private closed = false;
  private previous: string | undefined;
  private previousSeq = -2;
  private previousEpoch = -1;
  /** 上一块有人说话，但没认成黑名单里的人 */
  private previousOther = false;
  /** 上一块换了，而且靠后有个停顿：下一块有人说话但不是他的话，就把它收到这个停顿 */
  private previousTail: number | undefined;
  private convertMs: number | undefined;
  private failures = 0;
  private coolUntil = 0;
  private lastState: CompanionState | undefined;

  constructor(
    private readonly ctx: AppContext,
    private readonly post: (reply: VoicePortReply) => void,
  ) {}

  /** 页面发来的一条消息（当不可信输入校验；读不懂的丢掉） */
  handle(raw: unknown): void {
    if (this.closed) return;
    const req = parseVoicePortRequest(raw);
    if (!req) return;
    if (req.type === 'reset') {
      this.queue = [];
      this.arrived = [];
      this.previous = undefined;
      this.previousOther = false;
      this.previousTail = undefined;
      return;
    }
    if (req.type === 'hello') {
      void voiceHealth(this.ctx).then((h) => {
        if (this.closed) return;
        this.lastState = h.state;
        this.post({ type: 'companion', state: h.state, message: h.message });
      });
      return;
    }
    this.queue.push(req);
    this.arrived.push(this.ctx.now());
    void this.pump();
  }

  close(): void {
    this.closed = true;
    this.queue = [];
    this.arrived = [];
  }

  private say(state: CompanionState, message: string): void {
    if (this.lastState === state) return;
    this.lastState = state;
    this.post({ type: 'companion', state, message });
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (!this.closed && this.queue.length) {
        const req = this.queue.shift()!;
        const at = this.arrived.shift()!;
        const started = this.ctx.now();
        const reply = await this.one(req, req.budgetMs - (started - at)).catch((): Omit<Extract<VoicePortReply, { type: 'result' }>, 'type' | 'epoch' | 'seq' | 'ms'> => ({ reason: 'companion' }));
        if (this.closed) return;
        this.post({ type: 'result', epoch: req.epoch, seq: req.seq, ...reply, ms: this.ctx.now() - started });
      }
    } finally {
      this.running = false;
    }
  }

  private fail(): void {
    this.failures++;
    if (this.failures >= VOICE_SWAP.breaker.failures) {
      this.coolUntil = this.ctx.now() + VOICE_SWAP.breaker.coolMs;
      this.say('down', DOWN_MESSAGE);
    }
  }

  private async one(req: ChunkRequest, budgetMs: number): Promise<Omit<Extract<VoicePortReply, { type: 'result' }>, 'type' | 'epoch' | 'seq' | 'ms'>> {
    const ctx = this.ctx;
    if (budgetMs <= 0) return { reason: 'late' };
    if (ctx.now() < this.coolUntil) return { reason: 'companion' };
    const [state, settings] = await Promise.all([stores.voiceSwap.read(ctx.kv), stores.settings.read(ctx.kv)]);
    const speakers = state.speakers.filter((s) => s.enabled);
    if (!settings.voiceSwap.enabled || !speakers.length) return { reason: 'empty' };

    const t0 = ctx.now();
    let scored: { status: number; json: unknown };
    try {
      scored = await call(
        ctx,
        '/v1/score',
        { pcm: req.pcm, chunkStart: req.chunkStart, chunkLen: req.chunkLen, speakers: speakers.map((s) => ({ id: s.id, embedding: s.embedding })) },
        Math.min(VOICE_SWAP.timeouts.scoreMs, Math.max(100, budgetMs)),
      );
    } catch {
      this.fail();
      return { reason: 'companion' };
    }
    if (scored.status === 503) {
      this.say('loading', companionErrorMessage(scored.json) ?? '伴随服务还没就绪');
      return { reason: 'companion' };
    }
    const parsed = scored.status === 200 ? parseScore(scored.json, speakers.map((s) => s.id)) : undefined;
    if (!parsed) {
      this.fail();
      return { reason: 'companion' };
    }
    this.failures = 0;
    this.say('ok', '伴随服务已就绪');

    // "上一块也在换这个人"只在紧挨着的上一块才算数
    const adjacent = this.previousEpoch === req.epoch && this.previousSeq === req.seq - 1;
    const previous = adjacent ? this.previous : undefined;
    const decision = decideVoice(parsed.scores, parsed.speech, previous, settings.voiceSwap.sensitivity);
    // 说话人交替处收边（宁可多放一点原声，不把别人的话连带换掉）
    const other = someoneElseSpeaking(decision);
    const afterOther = adjacent && this.previousOther;
    if (other && adjacent && this.previousTail !== undefined) this.post({ type: 'trim', epoch: req.epoch, seq: req.seq - 1, keep: this.previousTail });
    let head: number | undefined;
    this.previousTail = undefined;
    if (decision.reason === 'match') {
      const trim = turnTrim(findPauses(pcmBase64ToFloat(req.pcm), req.chunkStart, req.chunkStart + req.chunkLen), req.chunkLen);
      if (afterOther) head = trim.head;
      // 头尾都要收、中间剩不下什么的话，尾巴不收（少见；留着总比切碎好）
      if (trim.tail !== undefined && trim.tail > (head ?? 0) + VOICE_CHUNK.fade * 4) this.previousTail = trim.tail;
    }
    this.previous = decision.speakerId;
    this.previousSeq = req.seq;
    this.previousEpoch = req.epoch;
    this.previousOther = other;
    const speaker = decision.speakerId ? speakers.find((s) => s.id === decision.speakerId) : undefined;
    const best = decision.best ? { best: decision.best } : {};
    if (decision.reason !== 'match' || !speaker) return { reason: decision.reason === 'match' ? 'below' : decision.reason, ...best };

    const left = budgetMs - (ctx.now() - t0);
    if (!worthConverting(left, this.convertMs)) {
      this.previousTail = undefined;
      return { reason: 'late', ...best };
    }
    const t1 = ctx.now();
    let converted: { status: number; json: unknown };
    try {
      converted = await call(
        ctx,
        '/v1/convert',
        { pcm: req.pcm, keepStart: req.keepStart, keepLen: req.keepLen, tone: speaker.tone, voice: speaker.voice },
        Math.min(VOICE_SWAP.timeouts.convertMs, Math.max(100, left)),
      );
    } catch {
      // 多半是来不及（超时按剩下的时间卡的）；连不上的话下一块的 /v1/score 会发现
      this.previousTail = undefined;
      return { reason: 'late', ...best };
    }
    const pcm = converted.status === 200 ? parseConvert(converted.json, req.keepLen) : undefined;
    if (!pcm) {
      this.fail();
      this.previousTail = undefined;
      return { reason: 'companion', ...best };
    }
    const took = ctx.now() - t1;
    this.convertMs = this.convertMs === undefined ? took : this.convertMs * 0.7 + took * 0.3;
    return { pcm, speakerId: speaker.id, reason: 'match', ...best, ...(head ? { head } : {}) };
  }
}
