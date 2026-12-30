// Capture 的侧边栏这一头（DECISIONS §159）：连上录制脚本截一帧、像素在 Worker 里编成 PNG、下载按浏览器的限流排队。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bytesToBase64, captureParts, dropAlpha, type ClipCaptureCaught, type ClipCapturePart } from '../../src/core/clips';
import { CLIPS } from '../../src/config/defaults';
import { DownloadGate } from '../../src/ui/shared/download';
import { rgbaFromParts, type RawFrame } from '../../src/ui/shared/png-encode';
import { CAPTURE_LOST, CAPTURE_STUCK, PngEncoder, grabFrame } from '../../src/ui/sidepanel/capture';

/** 假的连接：记下发出去的，由测试扮演页面那一头 */
function fakePort() {
  const got: ((m: unknown) => void)[] = [];
  const gone: (() => void)[] = [];
  const sent: unknown[] = [];
  const port = {
    name: '',
    postMessage: (m: unknown) => void sent.push(m),
    disconnect: vi.fn(),
    onMessage: { addListener: (f: (m: unknown) => void) => void got.push(f) },
    onDisconnect: { addListener: (f: () => void) => void gone.push(f) },
  };
  return { port: port as unknown as chrome.runtime.Port, disconnect: port.disconnect, sent, say: (m: unknown) => got.forEach((f) => f(m)), drop: () => gone.forEach((f) => f()) };
}
const caught: ClipCaptureCaught = { type: 'caught', videoId: 'abc123DEF45', title: '标题', time: 12.5, width: 2, height: 1, lateMs: 0 };
const part = (index: number, parts: number, data: string, format: ClipCapturePart['format'] = 'rgb'): ClipCapturePart => ({ type: 'part', format, index, parts, data });
const png = new Blob(['png'], { type: 'image/png' });

beforeEach(() => {
  (globalThis as { chrome?: unknown }).chrome = { runtime: {} };
});
afterEach(() => {
  vi.useRealTimers();
  delete (globalThis as { chrome?: unknown }).chrome;
});

const start = (encode: (f: RawFrame) => Promise<Blob> = () => Promise.resolve(png)) => {
  const p = fakePort();
  const enc = vi.fn(encode);
  const g = grabFrame({ connect: () => p.port, encode: enc, noResponse: '没有响应', now: () => 777 });
  return { ...p, g, enc };
};

describe('截一帧', () => {
  it('调用的那一刻就把请求发出去，带着你按下去的时刻', () => {
    expect(start().sent).toEqual([{ type: 'grab', at: 777 }]);
  });
  it('先听到截到了，再把像素按顺序交给编码器；图到齐就断开', async () => {
    const t = start();
    t.say(caught);
    expect(await t.g.caught).toMatchObject({ time: 12.5, title: '标题' });
    t.say(part(0, 2, 'AAAA'));
    expect(t.enc).not.toHaveBeenCalled();
    t.say(part(1, 2, 'BBBB'));
    expect(t.enc).toHaveBeenCalledWith({ parts: ['AAAA', 'BBBB'], width: 2, height: 1 });
    expect(t.disconnect).toHaveBeenCalled();
    expect(await t.g.png).toBe(png);
  });
  it('页面里已经编好的 PNG 不再编一遍', async () => {
    const t = start();
    t.say(caught);
    t.say(part(0, 1, bytesToBase64(new Uint8Array([137, 80, 78, 71])), 'png'));
    const b = await t.g.png;
    expect(b.type).toBe('image/png');
    expect([...new Uint8Array(await b.arrayBuffer())]).toEqual([137, 80, 78, 71]);
    expect(t.enc).not.toHaveBeenCalled();
  });
  it('没截成（广告、DRM…）：原因原样交出来', async () => {
    const t = start();
    t.say({ type: 'failed', message: '正在播广告：广告结束后再截图' });
    await expect(t.g.caught).rejects.toThrow('正在播广告');
    await expect(t.g.png).rejects.toThrow('正在播广告');
  });
  it('那一页里没有录制脚本：连不上就断开，说没有响应；截到之后断开，说没传回来', async () => {
    const a = start();
    a.drop();
    await expect(a.g.caught).rejects.toThrow('没有响应');
    const b = start();
    b.say(caught);
    b.drop();
    await expect(b.g.caught).resolves.toBeTruthy();
    await expect(b.g.png).rejects.toThrow(CAPTURE_LOST);
  });
  it('connect 直接抛错也不往外抛', async () => {
    const g = grabFrame({
      connect: () => {
        throw new Error('tab gone');
      },
      encode: () => Promise.resolve(png),
      noResponse: '没有响应',
    });
    await expect(g.caught).rejects.toThrow('没有响应');
  });
  it('页面卡死时到点就说，不一直等', async () => {
    vi.useFakeTimers();
    const t = start();
    vi.advanceTimersByTime(CLIPS.captureReplyTimeoutMs);
    vi.useRealTimers();
    await expect(t.g.caught).rejects.toThrow(CAPTURE_STUCK);
    expect(t.disconnect).toHaveBeenCalled();
  });
  it('编码一直不回应时到点就说；编不成时带上原因', async () => {
    vi.useFakeTimers();
    const t = start(() => new Promise(() => undefined));
    t.say(caught);
    t.say(part(0, 1, 'AAAA'));
    vi.advanceTimersByTime(CLIPS.captureEncodeTimeoutMs);
    vi.useRealTimers();
    await expect(t.g.png).rejects.toThrow(CAPTURE_LOST);
    const bad = start(() => Promise.reject(new Error('像素没有送全')));
    bad.say(caught);
    bad.say(part(0, 1, 'AAAA'));
    await expect(bad.g.png).rejects.toThrow('像素没有送全');
  });
  it('块的顺序对不上时不拼出一张坏图', async () => {
    const t = start();
    t.say(caught);
    t.say(part(1, 2, 'BBBB'));
    await expect(t.g.png).rejects.toThrow(CAPTURE_LOST);
    expect(t.enc).not.toHaveBeenCalled();
  });
  it('不要了（按住拖走）：断开，之后来的都不理', () => {
    const t = start();
    t.g.cancel();
    expect(t.disconnect).toHaveBeenCalled();
    t.say(caught);
    t.say(part(0, 1, 'AAAA'));
    expect(t.enc).not.toHaveBeenCalled();
  });
});

describe('像素去掉透明通道再传，到了补回来', () => {
  const rgba = Uint8ClampedArray.from({ length: 5 * 3 * 4 }, (_, i) => (i % 4 === 3 ? 255 : (i * 13) % 251));
  it('不管从哪里切开，拼回来一个点都不差', () => {
    const rgb = dropAlpha(rgba);
    expect(rgb.length).toBe(45);
    for (const size of [1, 2, 4, 7, 44, 45, 100]) {
      const parts = [...captureParts(rgb, 'rgb', size)].map((p) => p.data);
      expect([...rgbaFromParts({ parts, width: 5, height: 3 })]).toEqual([...rgba]);
    }
  });
  it('多了少了都不拼出一张错位的图', () => {
    const parts = [...captureParts(dropAlpha(rgba), 'rgb')].map((p) => p.data);
    expect(() => rgbaFromParts({ parts, width: 5, height: 4 })).toThrow('没有送全');
    expect(() => rgbaFromParts({ parts, width: 5, height: 2 })).toThrow('比画面多');
  });
});

describe('编码 Worker', () => {
  const frame: RawFrame = { parts: ['AAAA'], width: 1, height: 1 };
  const fake = () => ({ postMessage: vi.fn(), terminate: vi.fn(), onmessage: null as ((e: MessageEvent) => void) | null, onerror: null as ((e: ErrorEvent) => void) | null });
  it('提前起好，只起一个；几张同时编，各回各的', async () => {
    const w = fake();
    const create = vi.fn(() => w);
    const e = new PngEncoder(create, () => Promise.reject(new Error('不该在这里编')));
    e.warm();
    const a = e.encode(frame);
    const b = e.encode(frame);
    expect(create).toHaveBeenCalledTimes(1);
    const second = new Blob(['2']);
    w.onmessage?.({ data: { id: 2, png: second } } as MessageEvent);
    w.onmessage?.({ data: { id: 1, png } } as MessageEvent);
    expect(await a).toBe(png);
    expect(await b).toBe(second);
  });
  it('Worker 中途坏了：没编完的和以后的都在侧边栏自己这里编，图不丢', async () => {
    const w = fake();
    const here = vi.fn(() => Promise.resolve(png));
    const e = new PngEncoder(() => w, here);
    const a = e.encode(frame);
    w.onerror?.({} as ErrorEvent);
    expect(await a).toBe(png);
    expect(w.terminate).toHaveBeenCalled();
    expect(await e.encode(frame)).toBe(png);
    expect(here).toHaveBeenCalledTimes(2);
  });
  it('Worker 起不来也一样', async () => {
    const e = new PngEncoder(
      () => {
        throw new Error('CSP');
      },
      () => Promise.resolve(png),
    );
    expect(await e.encode(frame)).toBe(png);
  });
});

describe('下载排队（Chrome 每点一下只放行一个下载）', () => {
  const gate = (limited = true) => {
    let t = 0;
    const g = new DownloadGate(limited, 30, () => t);
    const saved: string[] = [];
    const save = (name: string) =>
      g.run(() => {
        g.used();
        saved.push(name);
      });
    return { g, saved, save, wait: (ms: number) => (t += ms) };
  };
  it('点一下存一张：和以前一样当场存', () => {
    const x = gate();
    expect(x.save('a')).toBe('now');
    x.wait(200);
    x.g.gesture();
    expect(x.save('b')).toBe('now');
    expect(x.saved).toEqual(['a', 'b']);
  });
  it('连点两下、两张都在那之后才编好：第二张等下一次点击，不丢，也不插队', () => {
    const x = gate();
    x.g.gesture();
    x.g.gesture();
    expect(x.save('a')).toBe('now');
    expect(x.save('b')).toBe('waiting');
    expect(x.save('c')).toBe('waiting');
    expect(x.saved).toEqual(['a']);
    x.wait(200);
    x.g.gesture();
    expect(x.saved).toEqual(['a', 'b']);
    x.wait(200);
    x.g.gesture();
    expect(x.saved).toEqual(['a', 'b', 'c']);
  });
  it('下载刚发出去的一瞬间点的那一下不算数：浏览器可能还没记上账', () => {
    const x = gate();
    x.save('a');
    x.wait(10);
    x.g.gesture();
    expect(x.save('b')).toBe('waiting');
  });
  it('Firefox 没有这个限流：从不排队', () => {
    const x = gate(false);
    expect([x.save('a'), x.save('b'), x.save('c')]).toEqual(['now', 'now', 'now']);
  });
});
