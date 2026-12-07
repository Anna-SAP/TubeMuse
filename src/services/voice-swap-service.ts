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
  speakerFits,
  turnTrim,
  worthConverting,
  type CompanionHealth,
  type CompanionState,
  type EnrollResult,
  type VoiceDims,
  type VoicePortReply,
  type VoicePortRequest,
  type VoiceSpeaker,
  type VoiceSwapState,
} from '../core/voice-swap';
import type { AppContext } from './context';
import { AppError } from './errors';
import { newId, stores } from './repo';

const DOWN_MESSAGE = '本机的换声伴随服务没有启动（连不上 127.0.0.1:47800）。视频照常放原声。';
const SLOW_MESSAGE = '伴随服务没在时限内回话（它正忙着算别的，比如登记、试听，或这台电脑太慢），过几秒自动再试';
const READY_MESSAGE = '伴随服务已就绪';
const STALE_MESSAGE = '黑名单里开着的人都是用别的版本的伴随服务登记的（声纹对不上现在的模型）：移除后重新登记。';

/** 伴随服务没应答（没启动、超时、断了） */
class CompanionDown extends Error {}
/** 在给的时限里没回完（它在，只是这一次来不及） */
class CompanionTimeout extends CompanionDown {}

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
  } catch (e) {
    throw (e as { name?: unknown } | null)?.name === 'TimeoutError' ? new CompanionTimeout() : new CompanionDown();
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
    // 伴随服务自己的拒绝（启动时用 --allow-origin 钉了别的扩展 ID）：它在，只是不认这个扩展
    if (status === 403 && companionErrorMessage(json)) return { state: 'mismatch', message: '伴随服务在运行，但拒绝了这个扩展的请求：启动它时如果用了 --allow-origin，核对里面的扩展 ID。', voices: [] };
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
  /** 换一块平时要多久（只按换成了的算） */
  private convertMs: number | undefined;
  /** 最近一次换声的请求等到超时都没回来：它当时至少要这么久。只记到 slowUntil 为止——过后再给它一次机会，不因为卡了一下就再也不换 */
  private slowMs = 0;
  private slowUntil = 0;
  /** 伴随服务报的向量维数（问过才知道）：黑名单里维数对不上的人不送去认（送了整个请求都会被拒） */
  private dims: VoiceDims | undefined;
  private failures = 0;
  /** 认人的请求连着几次没在时限里回来（不管时限是不是按剩下的时间卡短了的） */
  private scoreTimeouts = 0;
  private coolUntil = 0;
  private lastState: CompanionState | undefined;
  private lastMessage: string | undefined;
  /**
   * 换声那一步出了错（认人那一步是好的）时对页面说的话：换成功一次之前，不因为认人成功就说"好了"。
   * 之后连着 breaker.convertNoteScores 块认人都成功、又没有再换失败（这个人不说话了），这句话就过期，免得一直挂着。
   */
  private convertNote: { state: CompanionState; message: string; scores: number } | undefined;
  /** 说过"开着的人都对不上现在的模型" */
  private staleSaid = false;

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
    if (req.type === 'ping') return;
    if (req.type === 'hello') {
      void voiceHealth(this.ctx).then((h) => {
        if (this.closed) return;
        this.lastState = h.state;
        this.lastMessage = h.message;
        if (h.dims) this.dims = h.dims;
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
    if (this.lastState === state && this.lastMessage === message) return;
    this.lastState = state;
    this.lastMessage = message;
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

  /** 认人的请求没回来。连着几次就歇一会儿；连不上才说"没有启动"，只是超时（它在，忙着算别的）另说 */
  private fail(timeout: boolean): void {
    this.failures++;
    if (this.failures >= VOICE_SWAP.breaker.failures) {
      this.coolUntil = this.ctx.now() + VOICE_SWAP.breaker.coolMs;
      if (timeout) this.say('error', SLOW_MESSAGE);
      else this.say('down', DOWN_MESSAGE);
    }
  }

  /** 伴随服务回了错（不是 200）：它在运行，照它说的转告 */
  private trouble(status: number, json: unknown, step: string): { state: CompanionState; message: string } {
    const said = companionErrorMessage(json);
    const note: { state: CompanionState; message: string } =
      status === 503
        ? { state: 'loading', message: said ?? '伴随服务还没就绪' }
        : status === 403
          ? { state: 'mismatch', message: '伴随服务在运行，但拒绝了这个扩展的请求：启动它时如果用了 --allow-origin，核对里面的扩展 ID。' }
          : status === 400
            ? { state: 'mismatch', message: `伴随服务不收这个请求：${(said ?? '请求读不懂').replace(/[。.]$/, '')}。黑名单里的人如果是用别的版本登记的，移除后重新登记。` }
            : { state: 'error', message: `伴随服务在${step}时出错了：${(said ?? `回了 ${status}`).replace(/[。.]$/, '')}。看一眼运行它的那个窗口里写了什么。` };
    this.say(note.state, note.message);
    return note;
  }

  /**
   * 这一块没认成（来不及、伴随服务没应答）：不知道是谁在说话，按"可能是别人"对待——紧挨着的前一块如果换了，收到它靠后的停顿；
   * 后一块要换的话，从它靠前的停顿才开始换。宁可多放一点原声。
   */
  private unscored(req: ChunkRequest): void {
    const adjacent = this.previousEpoch === req.epoch && this.previousSeq === req.seq - 1;
    if (adjacent && this.previousTail !== undefined) this.post({ type: 'trim', epoch: req.epoch, seq: req.seq - 1, keep: this.previousTail });
    this.previous = undefined;
    this.previousSeq = req.seq;
    this.previousEpoch = req.epoch;
    this.previousOther = true;
    this.previousTail = undefined;
  }

  private async one(req: ChunkRequest, budgetMs: number): Promise<Omit<Extract<VoicePortReply, { type: 'result' }>, 'type' | 'epoch' | 'seq' | 'ms'>> {
    const ctx = this.ctx;
    if (budgetMs <= 0) {
      this.unscored(req);
      return { reason: 'late' };
    }
    if (ctx.now() < this.coolUntil) {
      this.unscored(req);
      return { reason: 'companion' };
    }
    const [state, settings] = await Promise.all([stores.voiceSwap.read(ctx.kv), stores.settings.read(ctx.kv)]);
    const enabled = settings.voiceSwap.enabled ? state.speakers.filter((s) => s.enabled) : [];
    const speakers = enabled.filter((s) => speakerFits(s, this.dims));
    if (!enabled.length) {
      // 名单空了（或关了）："都对不上"那句话不再成立
      if (this.staleSaid) {
        this.staleSaid = false;
        this.say('ok', READY_MESSAGE);
      }
      return { reason: 'empty' };
    }
    if (!speakers.length) {
      // 有人开着，但都是别的版本的伴随服务登记的：不是"黑名单是空的"，明说要重新登记
      this.unscored(req);
      this.staleSaid = true;
      this.say('mismatch', STALE_MESSAGE);
      return { reason: 'companion' };
    }

    const t0 = ctx.now();
    const scoreTimeout = Math.min(VOICE_SWAP.timeouts.scoreMs, Math.max(100, budgetMs));
    let scored: { status: number; json: unknown };
    try {
      scored = await call(ctx, '/v1/score', { pcm: req.pcm, chunkStart: req.chunkStart, chunkLen: req.chunkLen, speakers: speakers.map((s) => ({ id: s.id, embedding: s.embedding })) }, scoreTimeout);
    } catch (e) {
      this.unscored(req);
      const timeout = e instanceof CompanionTimeout;
      if (timeout) this.scoreTimeouts++;
      // 时限是按这一块剩下的时间卡短了的：这是来不及（多半在等上一块换完），不是伴随服务没了。
      // 但连着好几块都这样，就是它一直没回话：歇几秒，并明说（不然延后设得短时，它卡住了也没人知道）
      if (timeout && scoreTimeout < VOICE_SWAP.timeouts.scoreMs) {
        if (this.scoreTimeouts >= VOICE_SWAP.breaker.lateTimeouts) {
          this.coolUntil = ctx.now() + VOICE_SWAP.breaker.coolMs;
          this.say('error', SLOW_MESSAGE);
        }
        return { reason: 'late' };
      }
      this.fail(timeout);
      return { reason: 'companion' };
    }
    this.scoreTimeouts = 0;
    if (scored.status !== 200) {
      // 它在，只是这一次出了错（或拒绝了这个扩展）：把它的话转给你，不说成"没启动"
      this.unscored(req);
      this.trouble(scored.status, scored.json, '认人');
      return { reason: 'companion' };
    }
    const parsed = parseScore(scored.json, speakers.map((s) => s.id));
    if (!parsed) {
      this.unscored(req);
      this.say('mismatch', '伴随服务回的结果读不懂（它和扩展多半不是同一个版本）：把仓库和伴随服务更新到同一个版本。');
      return { reason: 'companion' };
    }
    this.failures = 0;
    this.staleSaid = false;
    const note = this.convertNote;
    if (note && ++note.scores > VOICE_SWAP.breaker.convertNoteScores) this.convertNote = undefined;
    // 换声那一步的错还没解除：接着说它（中间如果被"没应答"之类的话盖过，现在换回来），不说"就绪"
    if (this.convertNote) this.say(this.convertNote.state, this.convertNote.message);
    else this.say('ok', READY_MESSAGE);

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
    const typical = ctx.now() < this.slowUntil ? Math.max(this.convertMs ?? 0, this.slowMs) : this.convertMs;
    if (!worthConverting(left, typical)) {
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
    } catch (e) {
      // 多半是来不及（超时按剩下的时间卡的）；连不上的话下一块的 /v1/score 会发现。
      // 记下它这一次至少要这么久：接下来几秒里，剩的时间不够就不再白等（伴随服务那边被放弃的请求还在算，会拖住后面的）。
      // 只记几秒：它卡了一下（比如同时在算登记）不等于以后一直这么慢，过后照常再试
      if (e instanceof CompanionTimeout) {
        this.slowMs = ctx.now() - t1;
        this.slowUntil = ctx.now() + VOICE_SWAP.breaker.coolMs;
      }
      this.previousTail = undefined;
      return { reason: 'late', ...best };
    }
    const pcm = converted.status === 200 ? parseConvert(converted.json, req.keepLen) : undefined;
    if (!pcm) {
      this.previousTail = undefined;
      if (converted.status === 200) {
        const message = '伴随服务换出来的声音长度不对，没有用（它和扩展多半不是同一个版本）。';
        this.say('mismatch', message);
        this.convertNote = { state: 'mismatch', message, scores: 0 };
      } else this.convertNote = { ...this.trouble(converted.status, converted.json, '换声'), scores: 0 };
      return { reason: 'companion', ...best };
    }
    this.slowUntil = 0;
    if (this.convertNote) this.convertNote = undefined;
    this.say('ok', READY_MESSAGE);
    const took = ctx.now() - t1;
    this.convertMs = this.convertMs === undefined ? took : this.convertMs * 0.7 + took * 0.3;
    return { pcm, speakerId: speaker.id, reason: 'match', ...best, ...(head ? { head } : {}) };
  }
}
