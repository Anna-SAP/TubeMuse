// @ts-check
// 仿换声的本机伴随服务（协议同 companion/tubemuse_voice，DECISIONS §103），供 e2e 用：
// "说话人"是单音——登记时记下样本的主频当声纹；认人时这一块（连同前后文）的主频和声纹对得上就是他；
// "换声"是把这一块换成另一个频率的单音（每个替换音一个频率），响度照原样。这样测试能从实际出去的声音里量出换没换、换成了谁。
import { readFileSync } from 'node:fs';

export const VOICE_SWAP_VIDEO = {
  id: 'voiceSwap001',
  seconds: 24,
  /** 黑名单里的"说话人"：0–8 秒、16–24 秒 */
  speakerHz: 440,
  /** 别人：8–16 秒 */
  otherHz: 880,
  switchAt: [8, 16],
};
/** 替换音 → 换出来的频率（顺序同真的伴随服务：派生的"中文男声"紧跟在"中文女声"后面，DECISIONS §106） */
export const VOICE_SWAP_VOICES = /** @type {Record<string, { label: string; hz: number }>} */ ({ zh: { label: '中文女声', hz: 1320 }, 'zh-male': { label: '中文男声', hz: 2200 }, 'en-us': { label: '美式英语', hz: 1760 } });
const RATE = 22050;

/**
 * 第二个片源（tests/fixtures/voice-swap-turns.webm，20 秒）：两个"说话人"轮流，换人处都停 0.25 秒——用来测"说话人交替处收边"。
 * 各段的起止错开（不是整秒），不管切块落在哪儿，总有一处换人落在"要换的那一块"里。
 */
export const VOICE_TURNS_VIDEO = {
  id: 'voiceTurns001',
  seconds: 20,
  /** 黑名单里的人（440 Hz）说话的时间段 */
  speaker: [[0, 2.8], [5.73, 8.13], [11.06, 14.47], [17.39, 20]],
  /** 别人（880 Hz）说话的时间段 */
  other: [[3.05, 5.48], [8.38, 10.81], [14.72, 17.14]],
};

/** @type {Record<string, Buffer>} */
const mediaFiles = {};
/**
 * 测试片源（ffmpeg 生成）。voice-swap.webm：24 秒，画面是随时间变亮的灰（亮度 = 时间），声音是 440 / 880 Hz 两个"说话人"轮流；
 * voice-swap-turns.webm 见上。
 * @param {string} id
 */
export function voiceMedia(id) {
  const name = id === VOICE_SWAP_VIDEO.id ? 'voice-swap.webm' : id === VOICE_TURNS_VIDEO.id ? 'voice-swap-turns.webm' : undefined;
  if (!name) return undefined;
  return (mediaFiles[id] ??= readFileSync(new URL(`../fixtures/${name}`, import.meta.url)));
}

export function voiceSwapWatchPage(id = VOICE_SWAP_VIDEO.id) {
  return (
    `<!doctype html><html><head><meta charset="utf-8"><title>换声测试 - YouTube</title><style>body{margin:0}#movie_player{position:relative;width:640px;height:360px;background:#000;overflow:hidden}` +
    `.html5-video-container{position:relative;z-index:10}video{position:absolute;left:0;top:0;width:640px;height:360px}.ytp-chrome-bottom{position:absolute;z-index:60;left:12px;right:12px;bottom:0;height:48px}</style></head>` +
    `<body><div id="movie_player" class="html5-video-player ytp-autohide"><div class="html5-video-container"><video class="video-stream html5-main-video" preload="auto" src="/media/${id}.webm"></video></div>` +
    `<div class="ytp-chrome-bottom"><button class="ytp-play-button ytp-button">▶</button></div></div></body></html>`
  );
}

/** @param {string} b64 */
function decode(b64) {
  const buf = Buffer.from(b64, 'base64');
  return new Int16Array(buf.buffer, buf.byteOffset, buf.length >> 1);
}

/** 主频（数过零点）与响度 @param {Int16Array} x @param {number} from @param {number} to */
function measure(x, from = 0, to = x.length) {
  let crossings = 0;
  let first = -1;
  let last = -1;
  let sum = 0;
  for (let i = from; i < to; i++) {
    const v = /** @type {number} */ (x[i]);
    sum += v * v;
    if (i > from && /** @type {number} */ (x[i - 1]) < 0 && v >= 0) {
      if (first < 0) first = i;
      else crossings++;
      last = i;
    }
  }
  const rms = Math.sqrt(sum / Math.max(1, to - from)) / 32768;
  return { hz: crossings > 0 ? (crossings * RATE) / (last - first) : 0, rms };
}

/**
 * 一块里各 10 毫秒的小段：有声的里面，主频对得上 f0 的占多少（没有有声的小段 = 0）。
 * @param {Int16Array} x @param {number} from @param {number} to @param {number} f0
 */
function share(x, from, to, f0) {
  const frame = 220;
  let voiced = 0;
  let mine = 0;
  for (let at = from; at + frame <= to; at += frame) {
    const m = measure(x, at, at + frame);
    if (m.rms < 0.02) continue;
    voiced++;
    // 10 毫秒里只有几个周期，频率量得粗：离 f0 比离它的两倍近就算
    if (m.hz > 0 && Math.abs(m.hz - f0) < f0 * 0.3) mine++;
  }
  return voiced ? mine / voiced : 0;
}

/**
 * mode：伴随服务在不在。scoring：认人的办法——
 * strict = 这一块的主频对得上才是他（两个人各占一半的块对不上）；
 * majority = 这一块有声的部分里六成以上是他就算（更像真的声纹模型：一块里夹着别人的零点几秒照样认成他）。
 * @type {{ mode: 'ok' | 'down' | 'loading'; scoring: 'strict' | 'majority' }}
 */
export const voiceCompanionState = { mode: 'ok', scoring: 'strict' };

/**
 * @param {string} method @param {string} path /voice 之后的部分 @param {string} body
 * @returns {{ status: number; json: unknown }}
 */
export function voiceCompanionMock(method, path, body) {
  const loading = voiceCompanionState.mode === 'loading';
  if (method === 'GET' && path === '/v1/health') {
    return {
      status: 200,
      json: {
        ok: true,
        app: 'tubemuse-voice',
        version: '0.0.0-e2e',
        protocol: 1,
        sampleRate: RATE,
        hop: 256,
        ready: !loading,
        ...(loading ? { loading: true } : { device: 'mock', threads: 1, voices: Object.entries(VOICE_SWAP_VOICES).map(([id, v]) => ({ id, label: v.label })) }),
      },
    };
  }
  if (method !== 'POST') return { status: 404, json: { ok: false, error: { code: 'not_found', message: '没有这个接口' } } };
  if (loading) return { status: 503, json: { ok: false, error: { code: 'loading', message: '模型还在载入，稍等几秒' } } };
  /** @type {any} */
  let req;
  try {
    req = JSON.parse(body);
  } catch {
    return { status: 400, json: { ok: false, error: { code: 'bad_json', message: '请求体不是合法的 JSON' } } };
  }
  const pcm = typeof req.pcm === 'string' ? decode(req.pcm) : new Int16Array(0);
  if (path === '/v1/enroll') {
    const sec = pcm.length / RATE;
    const m = measure(pcm);
    if (sec < 8 || m.rms < 0.003) return { status: 400, json: { ok: false, error: { code: 'too_little_speech', message: `样本里能用的说话声只有 ${sec.toFixed(0)} 秒，至少要 6 秒` } } };
    const hz = Math.round(m.hz);
    return { status: 200, json: { ok: true, embedding: [hz / 1000, ...Array(191).fill(0.1)], tone: [hz / 1000, ...Array(255).fill(0.2)], speechSec: sec, windows: Math.floor(sec / 1.5), selfMin: 0.9, selfMean: 0.95, ms: 5 } };
  }
  if (path === '/v1/score') {
    const whole = measure(pcm);
    const chunk = measure(pcm, req.chunkStart, req.chunkStart + req.chunkLen);
    const like = (/** @type {number} */ hz, /** @type {number} */ f0) => (Math.abs(hz - f0) < 25 ? 0.9 : 0.2);
    if (voiceCompanionState.scoring === 'majority') {
      const [a, b] = [req.chunkStart, req.chunkStart + req.chunkLen];
      return {
        status: 200,
        json: {
          ok: true,
          speech: chunk.rms > 0.003,
          scores: (Array.isArray(req.speakers) ? req.speakers : []).map((/** @type {any} */ s) => {
            const v = share(pcm, a, b, s.embedding[0] * 1000) >= 0.6 ? 0.9 : 0.2;
            return { id: s.id, window: v, chunk: v };
          }),
          ms: 2,
        },
      };
    }
    return {
      status: 200,
      json: {
        ok: true,
        speech: chunk.rms > 0.003,
        scores: (Array.isArray(req.speakers) ? req.speakers : []).map((/** @type {any} */ s) => ({ id: s.id, window: like(whole.hz, s.embedding[0] * 1000), chunk: like(chunk.hz, s.embedding[0] * 1000) })),
        ms: 2,
      },
    };
  }
  if (path === '/v1/convert') {
    const voice = VOICE_SWAP_VOICES[req.voice];
    if (!voice) return { status: 400, json: { ok: false, error: { code: 'unknown_voice', message: `没有叫「${req.voice}」的替换音` } } };
    const amp = measure(pcm).rms * Math.SQRT2;
    const out = Buffer.alloc(req.keepLen * 2);
    // majority 模式下响度按 10 毫秒一小段跟着原声走（原来停顿的地方换出来也是停顿）
    const local = voiceCompanionState.scoring === 'majority';
    for (let i = 0; i < req.keepLen; i++) {
      const at = req.keepStart + i - ((req.keepStart + i) % 220);
      const a = local ? measure(pcm, at, Math.min(pcm.length, at + 220)).rms * Math.SQRT2 : amp;
      out.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(Math.sin((2 * Math.PI * voice.hz * i) / RATE) * a * 32767))), i * 2);
    }
    return { status: 200, json: { ok: true, pcm: out.toString('base64'), ms: 3 } };
  }
  return { status: 404, json: { ok: false, error: { code: 'not_found', message: '没有这个接口' } } };
}
