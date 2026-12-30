// Capture 的侧边栏这一头：连上录制脚本、截下一帧、送回来的是像素时编成 PNG（不含界面和保存，见 DECISIONS §159）。
import { CLIP_CAPTURE_PORT, base64ToBytes, type ClipCaptureCaught, type ClipCapturePart, type ClipCaptureReply, type ClipCaptureRequest } from '../../core/clips';
import { CLIPS } from '../../config/defaults';
import { encodeRgbaPng, type RawFrame } from '../shared/png-encode';
import type { EncodeJob, EncodeResult } from './capture-worker';

/** 说得清原因的失败：message 直接给你看 */
export class CaptureError extends Error {}

export const CAPTURE_LOST = '截图没能传回侧边栏：再点一次 Capture';
export const CAPTURE_STUCK = '页面一直没有响应（它可能卡住了），这一张没截到：等页面缓过来再点一次 Capture';

// ── 编码 ──

type WorkerLike = Pick<Worker, 'postMessage' | 'terminate'> & { onmessage: ((e: MessageEvent<EncodeResult>) => void) | null; onerror: ((e: ErrorEvent) => void) | null };

/** 在 Worker 里把像素编成 PNG。Worker 起不来或中途坏了时退回在侧边栏自己的线程上编（慢一些，但图还在） */
export class PngEncoder {
  private worker: WorkerLike | undefined;
  private broken = false;
  private lastId = 0;
  private readonly jobs = new Map<number, { frame: RawFrame; resolve: (png: Blob) => void; reject: (e: Error) => void }>();

  constructor(
    private readonly create: () => WorkerLike = () => new Worker('capture-worker.js') as WorkerLike,
    private readonly here: (f: RawFrame) => Promise<Blob> = encodeRgbaPng,
  ) {}

  /** 先把 Worker 起好：第一次截图不用等它 */
  warm(): void {
    if (this.worker || this.broken) return;
    try {
      const w = this.create();
      w.onmessage = ({ data }) => {
        const job = this.jobs.get(data.id);
        if (!job) return;
        this.jobs.delete(data.id);
        if ('png' in data) job.resolve(data.png);
        else job.reject(new Error(data.error));
      };
      w.onerror = (e) => {
        e.preventDefault?.();
        this.giveUp();
      };
      this.worker = w;
    } catch {
      this.giveUp();
    }
  }

  encode(frame: RawFrame): Promise<Blob> {
    this.warm();
    const w = this.worker;
    if (!w) return this.here(frame);
    return new Promise((resolve, reject) => {
      const id = ++this.lastId;
      this.jobs.set(id, { frame, resolve, reject });
      w.postMessage({ id, ...frame } satisfies EncodeJob);
    });
  }

  private giveUp(): void {
    this.broken = true;
    this.worker?.terminate();
    this.worker = undefined;
    const left = [...this.jobs.values()];
    this.jobs.clear();
    for (const j of left) this.here(j.frame).then(j.resolve, j.reject);
  }
}

// ── 截一帧 ──

export interface Grab {
  /** 截到了（画面已经定下来，之后视频放到哪儿都不影响这一张）；没截成时以 CaptureError 拒绝 */
  caught: Promise<ClipCaptureCaught>;
  /** 编好的 PNG */
  png: Promise<Blob>;
  /** 这一张不要了：断开，两边都释放 */
  cancel(): void;
}

export interface GrabDeps {
  connect: () => chrome.runtime.Port;
  encode: (f: RawFrame) => Promise<Blob>;
  /** 页面里没有录制脚本时怎么说 */
  noResponse: string;
  now?: () => number;
}

/** 连上录制脚本，请它马上截下这一帧。同步发出：调用的这一刻就是你按下去的那一刻 */
export function grabFrame(deps: GrabDeps): Grab {
  let caughtOk!: (c: ClipCaptureCaught) => void;
  let caughtFail!: (e: Error) => void;
  let pngOk!: (b: Blob) => void;
  let pngFail!: (e: Error) => void;
  const caught = new Promise<ClipCaptureCaught>((a, b) => ((caughtOk = a), (caughtFail = b)));
  const png = new Promise<Blob>((a, b) => ((pngOk = a), (pngFail = b)));
  // 可能没有人在等其中一个（例如按下去又拖走了）：不让它变成没人处理的拒绝
  caught.catch(() => undefined);
  png.catch(() => undefined);

  let frame: ClipCaptureCaught | undefined;
  const parts: string[] = [];
  let port: chrome.runtime.Port | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let over = false;
  const close = () => {
    clearTimeout(timer);
    port?.disconnect();
    port = undefined;
  };
  const fail = (message: string) => {
    if (over) return;
    over = true;
    close();
    const e = new CaptureError(message);
    caughtFail(e);
    pngFail(e);
  };
  const finish = (last: ClipCapturePart, f: ClipCaptureCaught) => {
    // 图到齐了：连接不用留着；计时还在走，Worker 不回应时照实说
    port?.disconnect();
    port = undefined;
    const made = last.format === 'png' ? Promise.resolve(new Blob(parts.map((p) => base64ToBytes(p)), { type: 'image/png' })) : deps.encode({ parts, width: f.width, height: f.height });
    made.then(
      (b) => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        pngOk(b);
      },
      (e: unknown) => fail(`没能把 ${f.width}×${f.height} 的画面编成 PNG：${e instanceof Error ? e.message : String(e)}`),
    );
  };
  try {
    const p = (port = deps.connect());
    p.onMessage.addListener((raw: unknown) => {
      if (over) return;
      const m = raw as ClipCaptureReply;
      if (m.type === 'failed') return fail(m.message);
      if (m.type === 'caught') {
        frame = m;
        clearTimeout(timer);
        timer = setTimeout(() => fail(CAPTURE_LOST), CLIPS.captureEncodeTimeoutMs);
        return caughtOk(m);
      }
      if (m.type !== 'part' || !frame) return;
      // 同一条连接里按顺序到；对不上就是坏了
      if (m.index !== parts.length) return fail(CAPTURE_LOST);
      parts.push(m.data);
      if (parts.length === m.parts) finish(m, frame);
    });
    p.onDisconnect.addListener(() => {
      // 读一下 lastError，免得浏览器在控制台报"没人查看的错误"。还没截到就断开 = 那一页里没有录制脚本
      void chrome.runtime.lastError;
      port = undefined;
      fail(frame ? CAPTURE_LOST : deps.noResponse);
    });
    p.postMessage({ type: 'grab', at: (deps.now ?? Date.now)() } satisfies ClipCaptureRequest);
    timer = setTimeout(() => fail(CAPTURE_STUCK), CLIPS.captureReplyTimeoutMs);
  } catch {
    fail(deps.noResponse);
  }
  return { caught, png, cancel: () => fail('这一张不要了') };
}
