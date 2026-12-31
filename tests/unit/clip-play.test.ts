// 「录制片段」卡片里的播放 / 暂停（DECISIONS §129）：放没放着的判定、动手之前的检查、做完之后看它是不是真的变了。

import { describe, expect, it } from 'vitest';
import { CLIP_MSG, checkPlayback, clipUnavailable, decideClip, isVideoPlaying, setVideoPlayback, type ClipPlaybackContext, type PlayableVideo } from '../../src/core/clips';
import { CLIPS } from '../../src/config/defaults';

/** 假的 <video>：play() / pause() 默认照做；onPlay / onPause 模拟网站的播放器跟着做什么 */
function fakeVideo(o: { paused?: boolean; ended?: boolean; onPlay?: (v: Fake) => Promise<void> | void; onPause?: (v: Fake) => void } = {}) {
  const calls: string[] = [];
  const v: Fake = {
    paused: o.paused ?? true,
    ended: o.ended ?? false,
    calls,
    play: async () => {
      calls.push('play');
      v.paused = false;
      v.ended = false;
      await o.onPlay?.(v);
    },
    pause: () => {
      calls.push('pause');
      v.paused = true;
      o.onPause?.(v);
    },
  };
  return v;
}
interface Fake extends PlayableVideo {
  paused: boolean;
  ended: boolean;
  calls: string[];
}
const tick = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const fast = { confirmMs: 20, settleMs: 1 };
const domError = (name: string, message = '') => Object.assign(new Error(message), { name });

describe('放没放着', () => {
  it('没暂停、没播完才算放着', () => {
    expect(isVideoPlaying({ paused: false, ended: false })).toBe(true);
    expect(isVideoPlaying({ paused: true, ended: false })).toBe(false);
    expect(isVideoPlaying({ paused: false, ended: true })).toBe(false);
    expect(isVideoPlaying({ paused: true, ended: true })).toBe(false);
  });
});

describe('动手之前的检查', () => {
  const ok: ClipPlaybackContext = { site: 'youtube', enabled: true, videoId: 'abcdefghijk', hasVideo: true, recording: false, adElsewhere: false, hasSource: true };
  it('没问题时可以播放、可以暂停', () => {
    expect(checkPlayback(true, ok)).toBeUndefined();
    expect(checkPlayback(false, ok)).toBeUndefined();
  });
  it('广告是播放器另外放的：不叫正片播放；暂停不受限制', () => {
    expect(checkPlayback(true, { ...ok, adElsewhere: true })).toBe('正在放广告（播放器另外放的，这里控制不了）：等广告放完再点');
    expect(checkPlayback(false, { ...ok, adElsewhere: true })).toBeUndefined();
  });
  it('还没有片源：不让它空等', () => {
    expect(checkPlayback(true, { ...ok, hasSource: false })).toBe('视频还没载入：先在页面的播放器上点一次播放');
  });
  it('片段录制用不了的地方说的和别处一样', () => {
    expect(checkPlayback(true, { ...ok, enabled: false })).toBe('片段录制已在设置中关闭');
    for (const site of ['youtube', 'xhs', 'x', 'kubb', 'ig', 'douyin', 'bilibili', 'youku', 'qq', 'iqiyi', 'mgtv', 'dedao'] as const) {
      const none = { site, enabled: true, videoId: null, hasVideo: false };
      expect(checkPlayback(false, { ...ok, ...none })).toBe(clipUnavailable(site, none));
    }
    const feed = { site: 'x' as const, feed: true, enabled: true, videoId: null, hasVideo: false };
    expect(checkPlayback(true, { ...ok, ...feed })).toBe(clipUnavailable('x', feed));
  });
  it('录制中控制的是正在录的那个：不再查页面能不能录（信息流里它可能已经滚开了）', () => {
    expect(checkPlayback(false, { ...ok, recording: true, videoId: null })).toBeUndefined();
    expect(checkPlayback(true, { ...ok, recording: true, videoId: null })).toBeUndefined();
  });
});

describe('播放、暂停，然后看它是不是真的变了', () => {
  it('停着的放起来、放着的停下', async () => {
    const v = fakeVideo();
    expect(await setVideoPlayback(v, true, tick, fast)).toEqual({ ok: true, playing: true });
    expect(v.paused).toBe(false);
    expect(await setVideoPlayback(v, false, tick, fast)).toEqual({ ok: true, playing: false });
    expect(v.calls).toEqual(['play', 'pause']);
  });
  it('已经是要的样子：什么都不做（按钮上的字晚了一步时不会做反）', async () => {
    const on = fakeVideo({ paused: false });
    expect(await setVideoPlayback(on, true, tick, fast)).toEqual({ ok: true, playing: true });
    const off = fakeVideo();
    expect(await setVideoPlayback(off, false, tick, fast)).toEqual({ ok: true, playing: false });
    expect([...on.calls, ...off.calls]).toEqual([]);
  });
  it('播完了再点播放：从头放', async () => {
    const v = fakeVideo({ paused: true, ended: true });
    expect(await setVideoPlayback(v, true, tick, fast)).toEqual({ ok: true, playing: true });
    expect(v.calls).toEqual(['play']);
  });
  it('网站的播放器马上改回去：不算成功', async () => {
    const stops = fakeVideo({ onPlay: (x) => void (x.paused = true) });
    expect(await setVideoPlayback(stops, true, tick, fast)).toMatchObject({ ok: false, message: expect.stringContaining('没放起来：网站的播放器马上又把它停下了') });
    const aborts = fakeVideo({
      onPlay: (x) => {
        x.paused = true;
        throw domError('AbortError', 'The play() request was interrupted by a call to pause().');
      },
    });
    expect(await setVideoPlayback(aborts, true, tick, fast)).toMatchObject({ ok: false, message: expect.stringContaining('没放起来') });
    const resumes = fakeVideo({ paused: false, onPause: (x) => void (x.paused = false) });
    expect(await setVideoPlayback(resumes, false, tick, fast)).toMatchObject({ ok: false, message: expect.stringContaining('没停住：网站的播放器马上又接着放了') });
  });
  it('浏览器不让放、放不了：说原因', async () => {
    const refuse = (e: Error) =>
      fakeVideo({
        onPlay: (x) => {
          x.paused = true;
          throw e;
        },
      });
    expect(await setVideoPlayback(refuse(domError('NotAllowedError')), true, tick, fast)).toMatchObject({ ok: false, message: expect.stringContaining('这个页面还没被点过') });
    expect(await setVideoPlayback(refuse(domError('NotSupportedError')), true, tick, fast)).toMatchObject({ ok: false, message: expect.stringContaining('放不了这个视频现在的片源') });
    expect(await setVideoPlayback(refuse(domError('Error', 'boom')), true, tick, fast)).toEqual({ ok: false, message: '没能播放：boom' });
  });
  it('一直缓冲、play() 迟迟不回话：照实说还在缓冲，不一直等', async () => {
    const v = fakeVideo({ onPlay: () => new Promise<void>(() => undefined) });
    expect(await setVideoPlayback(v, true, tick, fast)).toEqual({ ok: true, playing: true, buffering: true });
  });
  it('离结尾只剩一点点，放起来就放完了：不当成被网站停下', async () => {
    const v = fakeVideo({ onPlay: (x) => void ((x.paused = true), (x.ended = true)) });
    expect(await setVideoPlayback(v, true, tick, fast)).toEqual({ ok: true, playing: false });
  });
  it('等待的时间有上限，点一下不会卡住几秒', () => {
    expect(CLIPS.playback.confirmMs + CLIPS.playback.settleMs).toBeLessThanOrEqual(2000);
  });
});

describe('和录制的暂停是两回事', () => {
  it('用自己的消息，不复用录制的暂停 / 继续', () => {
    expect([CLIP_MSG.pause, CLIP_MSG.resume] as string[]).not.toContain(CLIP_MSG.playback);
    expect(new Set(Object.values(CLIP_MSG)).size).toBe(Object.values(CLIP_MSG).length);
  });
  it('录制中视频停了：按原来的"视频已暂停"等着；接着放就接着录', () => {
    const c = { mode: 'free' as const, videoId: 'v', recordedSec: 3, bytes: 0, maxSec: 600, maxBytes: 1e9, userPaused: false };
    const s = { videoId: 'v', currentTime: 10, paused: true, ended: false, seeking: false, ready: true, ad: false, visible: true, duration: 100 };
    expect(decideClip(c, s)).toEqual({ kind: 'wait', why: 'paused' });
    expect(decideClip(c, { ...s, paused: false })).toEqual({ kind: 'record' });
  });
});
