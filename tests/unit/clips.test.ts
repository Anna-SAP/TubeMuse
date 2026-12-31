// 视频片段录制：时间码、文件名、编码格式与尺寸、开录前检查、录 / 等 / 停的判定、字幕烧录排版、录制记录（后台校验与保存）、Capture 截图。

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLIPS, DEFAULT_SETTINGS } from '../../src/config/defaults';
import {
  addClipRecord,
  CLIP_STOP_LABELS,
  atVideoEnd,
  base64ToBytes,
  bytesToBase64,
  captureLateMs,
  captureParts,
  captureFileName,
  checkCapture,
  checkClipStart,
  checkRange,
  clipFileName,
  clipUnavailable,
  clipWatchUrl,
  decideClip,
  formatBytes,
  formatTimecode,
  frameTimestamp,
  igProfileName,
  iqiyiFreshSource,
  iqiyiTitle,
  isBiliPage,
  isDedaoPage,
  isDouyinPage,
  isIgHomeUrl,
  isIgPage,
  isIqiyiPage,
  isMgtvPage,
  isKubbAd,
  isKubbPage,
  isQqPage,
  isXBroadcastId,
  isXHomeUrl,
  isXProfileUrl,
  isXPage,
  isYoukuPage,
  layoutBurnIn,
  loopedToStart,
  mp4TrackKinds,
  outputSize,
  parseBiliUrl,
  parseDedaoUrl,
  parseDouyinUrl,
  parseIgPostUrl,
  mgtvAdStage,
  parseIqiyiUrl,
  parseMgtvUrl,
  parseKubbPlayUrl,
  parseQqUrl,
  parseTimecode,
  parseXBroadcastUrl,
  parseXItemUrl,
  parseXStatusUrl,
  parseYoukuUrl,
  pickClipFormat,
  pickFeedVideo,
  pickQqVideo,
  pickXVideo,
  safeFileTitle,
  sanitizeClipRecord,
  titleFromDocumentTitle,
  videoBitrate,
  visibleArea,
  xBroadcastReplaced,
  xBroadcastTitle,
  wrapText,
  feedPostTitle,
  youtubePlayerId,
  type ClipCaptureContext,
  type ClipControl,
  type ClipRecord,
  type ClipSample,
  type ClipStartContext,
  type MeasureText,
  type FeedVideoView,
  type QqVideoView,
  type XVideoView,
} from '../../src/core/clips';
import { mergeSettings, stores } from '../../src/services/repo';
import { clearClipLog, recordSavedClip } from '../../src/services/clip-service';
import { memoryKV, memoryLocker } from '../../src/services/storage';
import type { AppContext } from '../../src/services/context';

describe('时间码', () => {
  it('认得各种写法', () => {
    expect(parseTimecode('12:03')).toBe(723);
    expect(parseTimecode('1:02:03')).toBe(3723);
    expect(parseTimecode('75')).toBe(75);
    expect(parseTimecode('12:03.5')).toBe(723.5);
    expect(parseTimecode(' 0:07 ')).toBe(7);
    expect(parseTimecode('1：02')).toBe(62);
    expect(parseTimecode('1h2m3s')).toBe(3723);
    expect(parseTimecode('2m')).toBe(120);
    expect(parseTimecode('90s')).toBe(90);
    expect(parseTimecode('75:00')).toBe(4500);
  });
  it('认不出就返回 null，不瞎猜', () => {
    for (const bad of ['', 'abc', '1:2:3:4', '12:', ':30', '1:60', '1:61:00', '-5', '1.5:00', '12:3a']) expect(parseTimecode(bad)).toBeNull();
  });
  it('显示：m:ss / h:mm:ss，有小数时保留一位', () => {
    expect(formatTimecode(0)).toBe('0:00');
    expect(formatTimecode(723)).toBe('12:03');
    expect(formatTimecode(3723)).toBe('1:02:03');
    expect(formatTimecode(12.34)).toBe('0:12.3');
    expect(formatTimecode(59.96)).toBe('1:00');
    expect(parseTimecode(formatTimecode(3723.4))).toBe(3723.4);
  });
  it('大小显示', () => {
    expect(formatBytes(500 * 1024)).toBe('500 KB');
    expect(formatBytes(12.34 * 1024 * 1024)).toBe('12.3 MB');
    expect(formatBytes(1.5 * 1024 ** 3)).toBe('1.50 GB');
  });
});

describe('文件名', () => {
  it('页面标题去掉通知数与" - YouTube"', () => {
    expect(titleFromDocumentTitle('(629) 【康永你OK嗎？】專訪 蔡康永 - YouTube')).toBe('【康永你OK嗎？】專訪 蔡康永');
    expect(titleFromDocumentTitle('AI Safety Interview – YouTube')).toBe('AI Safety Interview');
    expect(titleFromDocumentTitle('YouTube')).toBe('YouTube');
  });
  it('小红书：去掉" - 小红书" / " - rednote"，不动 YouTube 的写法', () => {
    expect(titleFromDocumentTitle('视频日记Day255｜一人公司怎么做? - 小红书', 'xhs')).toBe('视频日记Day255｜一人公司怎么做?');
    expect(titleFromDocumentTitle('npd父母宁愿你si - rednote', 'xhs')).toBe('npd父母宁愿你si');
    expect(titleFromDocumentTitle('访谈 - YouTube', 'xhs')).toBe('访谈 - YouTube');
    expect(titleFromDocumentTitle('访谈 - 小红书')).toBe('访谈 - 小红书');
  });
  it('去掉文件系统不允许的字符，限长，避开 Windows 保留名', () => {
    expect(safeFileTitle('a/b\\c:d*e?f"g<h>i|j')).toBe('a b c d e f g h i j');
    expect(safeFileTitle('  ...hidden.  ')).toBe('hidden');
    expect([...safeFileTitle('长'.repeat(200))].length).toBe(80);
    expect(safeFileTitle('CON')).toBe('_CON');
    expect(safeFileTitle('line\nbreak\ttab')).toBe('line break tab');
  });
  it('标题_起点-终点.扩展名；没有标题用视频 ID', () => {
    expect(clipFileName('AI: 安全访谈?', 'abc123DEF45', 723.9, 790.2, 'mp4')).toBe('AI 安全访谈_12m03s-13m10s.mp4');
    expect(clipFileName(undefined, 'abc123DEF45', 3723, 3730, 'webm')).toBe('youtube-abc123DEF45_1h02m03s-1h02m10s.webm');
    expect(clipFileName('???', 'abc123DEF45', 0, 5, 'mp4')).toBe('youtube-abc123DEF45_00m00s-00m05s.mp4');
    expect(clipFileName(undefined, '6ae9a4e000000000140281c6', 1.6, 98.7, 'mp4', 'xhs')).toBe('xhs-6ae9a4e000000000140281c6_00m01s-01m38s.mp4');
  });
});

describe('Capture 截图', () => {
  it('文件名里的时间精确到毫秒：时-分-秒-毫秒', () => {
    expect(frameTimestamp(30.804)).toBe('00-00-30-804');
    expect(frameTimestamp(49.743)).toBe('00-00-49-743');
    expect(frameTimestamp(0)).toBe('00-00-00-000');
    expect(frameTimestamp(3723.5)).toBe('01-02-03-500');
    // 四舍五入进位到下一秒，不写成 "60"
    expect(frameTimestamp(59.9996)).toBe('00-01-00-000');
    expect(frameTimestamp(-1)).toBe('00-00-00-000');
    expect(frameTimestamp(Number.NaN)).toBe('00-00-00-000');
    // 直播的进度可能超过 99 小时
    expect(frameTimestamp(360000)).toBe('100-00-00-000');
  });
  it('文件名：标题_时间戳_original_序号.png，与你给的样例同一格式', () => {
    expect(captureFileName("TWS (투어스) 'Freestyle' @ Spotify Performance Video", 'abc123DEF45', 30.804, 701)).toBe("TWS (투어스) 'Freestyle' @ Spotify Performance Video_00-00-30-804_original_00701.png");
    expect(captureFileName('全面接入 AI 后，我的工作方式彻底变了', 'abc123DEF45', 49.743, 576)).toBe('全面接入 AI 后，我的工作方式彻底变了_00-00-49-743_original_00576.png');
  });
  it('文件名：过滤非法字符、没有标题时用视频 ID、序号超过 5 位照常递增', () => {
    expect(captureFileName('AI: 安全/访谈?*"<>|', 'abc123DEF45', 1, 1)).toBe('AI 安全 访谈_00-00-01-000_original_00001.png');
    expect(captureFileName(undefined, 'abc123DEF45', 1, 2)).toBe('youtube-abc123DEF45_00-00-01-000_original_00002.png');
    expect(captureFileName('???', 'abc123DEF45', 1, 3)).toBe('youtube-abc123DEF45_00-00-01-000_original_00003.png');
    expect(captureFileName('CON', 'abc123DEF45', 1, 100000)).toBe('_CON_00-00-01-000_original_100000.png');
    expect(captureFileName('长'.repeat(200), 'abc123DEF45', 1, 1)).toBe(`${'长'.repeat(80)}_00-00-01-000_original_00001.png`);
  });
  const ctx = (over: Partial<ClipCaptureContext> = {}): ClipCaptureContext => ({
    enabled: true,
    videoId: 'abc123DEF45',
    hasVideo: true,
    ad: false,
    drm: false,
    ready: true,
    ...over,
  });
  it('截图前检查：能截时没有问题', () => {
    expect(checkCapture(ctx())).toBeUndefined();
    expect(checkCapture(ctx({ site: 'youtube' }))).toBeUndefined();
  });
  it('截图前检查：广告、DRM、画面没准备好、设置关闭、不是视频页都说清楚', () => {
    expect(checkCapture(ctx({ ad: true }))).toContain('广告');
    expect(checkCapture(ctx({ drm: true }))).toContain('DRM');
    expect(checkCapture(ctx({ ready: false }))).toContain('画面还没准备好');
    expect(checkCapture(ctx({ enabled: false }))).toContain('设置中关闭');
    expect(checkCapture(ctx({ videoId: null }))).toContain('不是视频播放页');
    expect(checkCapture(ctx({ hasVideo: false }))).toContain('没找到');
  });
  it('只限 YouTube：小红书的视频笔记不截', () => {
    expect(checkCapture(ctx({ site: 'xhs', videoId: '6ae9a4e000000000140281c6' }))).toBeUndefined();
    expect(checkCapture(ctx({ site: 'xhs', videoId: null }))).toContain('不是笔记详情');
    expect(checkCapture(ctx({ site: 'xhs', videoId: '6ae9a4e000000000140281c6', hasVideo: false }))).toContain('图文笔记');
    expect(captureFileName(undefined, '6ae9a4e000000000140281c6', 1, 2, 'xhs')).toBe('xhs-6ae9a4e000000000140281c6_00-00-01-000_original_00002.png');
  });
  it('PNG 分块传回：base64 编解码逐字节一致，超过一次 fromCharCode 的上限也行', () => {
    const bytes = Uint8Array.from({ length: 300_000 }, (_, i) => (i * 31) % 256);
    const round = base64ToBytes(bytesToBase64(bytes));
    expect(round.length).toBe(bytes.length);
    expect(round.every((b, i) => b === bytes[i])).toBe(true);
    expect(base64ToBytes(bytesToBase64(new Uint8Array(0))).length).toBe(0);
    expect(new Uint8Array([137, 80, 78, 71])).toEqual(base64ToBytes('iVBORw=='));
  });
  it('没有浏览器自带的 base64 转换时退回自己拼，结果一样', () => {
    const bytes = Uint8Array.from({ length: 70_001 }, (_, i) => (i * 7) % 256);
    const plain = Object.assign(bytes.slice(), { toBase64: undefined });
    expect(bytesToBase64(plain)).toBe(Buffer.from(bytes).toString('base64'));
    expect(bytesToBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
  });
  it('一帧切成几块，按顺序拼回来一个字节不差；放得下时只有一块', () => {
    const bytes = Uint8Array.from({ length: 1000 }, (_, i) => i % 256);
    const parts = [...captureParts(bytes, 'rgb', 300)];
    expect(parts.map((p) => [p.index, p.parts, p.format])).toEqual([[0, 4, 'rgb'], [1, 4, 'rgb'], [2, 4, 'rgb'], [3, 4, 'rgb']]);
    expect(parts.flatMap((p) => [...base64ToBytes(p.data)])).toEqual([...bytes]);
    // 没压缩的 4K 一帧也是一块：页面忙时不用多等一轮
    expect(3840 * 2160 * 3).toBeLessThanOrEqual(CLIPS.captureChunkBytes);
    expect([...captureParts(bytes, 'png')]).toHaveLength(1);
  });
  it('比按下去晚了多少：在放时按时钟算，暂停着是 0，时钟对不上时不写负数', () => {
    expect(captureLateMs(1000, 1450.4, true)).toBe(450);
    expect(captureLateMs(1000, 9000, false)).toBe(0);
    expect(captureLateMs(2000, 1000, true)).toBe(0);
    expect(captureLateMs(undefined, 1000, true)).toBe(0);
  });
  it('每块转成 base64 后不超过 runtime 消息的单条上限（64 MB）', () => {
    expect((CLIPS.captureChunkBytes * 4) / 3).toBeLessThan(64 * 1024 * 1024);
  });
  it('序号存在本机：没存过是 0，存坏了回到 0，加锁递增', async () => {
    const ctx = { kv: memoryKV(), locker: memoryLocker() } as unknown as AppContext;
    expect(await stores.captureSeq.read(ctx.kv)).toBe(0);
    const next = () => stores.captureSeq.update(ctx.kv, ctx.locker, (n) => n + 1);
    // 两个标签页同时截图也不重号
    expect((await Promise.all([next(), next(), next()])).sort()).toEqual([1, 2, 3]);
    await ctx.kv.set(stores.captureSeq.key, 'x');
    expect(await stores.captureSeq.read(ctx.kv)).toBe(0);
    await ctx.kv.set(stores.captureSeq.key, -5);
    expect(await stores.captureSeq.read(ctx.kv)).toBe(0);
  });
});

describe('编码格式与尺寸', () => {
  it('优先 MP4（H.264 + AAC），不支持时退回 WebM，都不支持返回 undefined', () => {
    expect(pickClipFormat(() => true)?.ext).toBe('mp4');
    const webmOnly = pickClipFormat((m) => m.startsWith('video/webm'));
    expect(webmOnly).toMatchObject({ ext: 'webm', mimeType: 'video/webm;codecs=vp9,opus' });
    expect(pickClipFormat(() => false)).toBeUndefined();
    expect(
      pickClipFormat(() => {
        throw new Error('boom');
      }),
    ).toBeUndefined();
  });
  it('按原尺寸输出；短边高于 1080 等比缩小；宽高取偶数；读不到尺寸用默认', () => {
    expect(outputSize(1280, 720)).toEqual({ width: 1280, height: 720 });
    expect(outputSize(3840, 2160)).toEqual({ width: 1920, height: 1080 });
    expect(outputSize(853, 481)).toEqual({ width: 854, height: 482 });
    expect(outputSize(0, 0)).toEqual(CLIPS.fallbackSize);
  });
  it('竖屏按短边算：X 的 720×1280 和小红书的 1080×1920 都不缩，更大的缩到短边 1080', () => {
    expect(outputSize(720, 1280)).toEqual({ width: 720, height: 1280 });
    expect(outputSize(1080, 1920)).toEqual({ width: 1080, height: 1920 });
    expect(outputSize(1440, 2560)).toEqual({ width: 1080, height: 1920 });
    expect(outputSize(2160, 3840)).toEqual({ width: 1080, height: 1920 });
  });
  it('横屏的结果与按高度算时一样：超宽屏也不多缩', () => {
    expect(outputSize(2560, 1080)).toEqual({ width: 2560, height: 1080 });
    expect(outputSize(1920, 804)).toEqual({ width: 1920, height: 804 });
  });
  it('码率按输出高度', () => {
    expect(videoBitrate(1080)).toBe(8_000_000);
    expect(videoBitrate(720)).toBe(5_000_000);
    expect(videoBitrate(482)).toBe(2_500_000);
    expect(videoBitrate(360)).toBe(1_500_000);
  });
  it('录音采样率固定 48 kHz（AAC 编码器只接受 44.1 / 48 kHz，蓝牙通话模式是 16 kHz）', () => {
    expect(CLIPS.audioSampleRate).toBe(48_000);
  });
});

describe('MP4 文件头里的轨', () => {
  const box = (type: string, ...children: Uint8Array[]): Uint8Array => {
    const len = 8 + children.reduce((n, c) => n + c.length, 0);
    const out = new Uint8Array(len);
    new DataView(out.buffer).setUint32(0, len);
    out.set([...type].map((c) => c.charCodeAt(0)), 4);
    let p = 8;
    for (const c of children) {
      out.set(c, p);
      p += c.length;
    }
    return out;
  };
  const raw = (s: string) => Uint8Array.from([...s].map((c) => c.charCodeAt(0)));
  const hdlr = (kind: string) => box('hdlr', new Uint8Array(8), raw(kind), new Uint8Array(12));
  const trak = (kind: string) => box('trak', box('tkhd', new Uint8Array(84)), box('mdia', box('mdhd', new Uint8Array(24)), hdlr(kind)));
  const cat = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let p = 0;
    for (const x of parts) {
      out.set(x, p);
      p += x.length;
    }
    return out;
  };
  const ftyp = box('ftyp', raw('isom'), new Uint8Array(4));

  it('读出文件头声明的画面轨、声音轨', () => {
    expect(mp4TrackKinds(cat(ftyp, box('moov', box('mvhd', new Uint8Array(100)), trak('vide'), trak('soun'))))).toEqual(['vide', 'soun']);
    expect(mp4TrackKinds(cat(ftyp, box('moov', trak('vide')), box('moof', box('mfhd', new Uint8Array(8)))))).toEqual(['vide']);
  });
  it('文件头还没写全：返回 undefined，等更多数据再查', () => {
    const full = cat(ftyp, box('moov', trak('vide'), trak('soun')));
    expect(mp4TrackKinds(full.subarray(0, full.length - 5))).toBeUndefined();
    expect(mp4TrackKinds(ftyp)).toBeUndefined();
    expect(mp4TrackKinds(ftyp.subarray(0, 6))).toBeUndefined();
    expect(mp4TrackKinds(new Uint8Array(0))).toBeUndefined();
  });
  it('文件头之前就出现分片或数据：没有可用的文件头', () => {
    expect(mp4TrackKinds(cat(ftyp, box('moof', box('mfhd', new Uint8Array(8)))))).toEqual([]);
  });
  it('Chrome 156 实录：开头暂停过的文件头只有画面轨，正常的有两条轨', () => {
    const head = (name: string) => new Uint8Array(readFileSync(join(__dirname, '..', 'fixtures', name)));
    // 录音机 start() 后暂停 6 秒再继续（2026-11-02 用户报告的无声片段同样只有画面轨）
    expect(mp4TrackKinds(head('chrome156-mp4-head-video-only.bin'))).toEqual(['vide']);
    expect(mp4TrackKinds(head('chrome156-mp4-head-av.bin'))?.sort()).toEqual(['soun', 'vide']);
  });
});

describe('开录前检查', () => {
  const ctx = (over: Partial<ClipStartContext> = {}): ClipStartContext => ({
    enabled: true,
    videoId: 'abc123DEF45',
    hasVideo: true,
    busy: false,
    duration: 600,
    currentTime: 30,
    ended: false,
    maxSec: 600,
    ...over,
  });
  it('自由录制：设置关闭、不是视频页、没有播放器、已在录、已播完都说清楚', () => {
    expect(checkClipStart({ mode: 'free' }, ctx())).toBeUndefined();
    expect(checkClipStart({ mode: 'free' }, ctx({ enabled: false }))).toContain('设置中关闭');
    expect(checkClipStart({ mode: 'free' }, ctx({ videoId: null }))).toContain('不是视频播放页');
    expect(checkClipStart({ mode: 'free' }, ctx({ hasVideo: false }))).toContain('没找到');
    expect(checkClipStart({ mode: 'free' }, ctx({ busy: true }))).toContain('已经在录');
    expect(checkClipStart({ mode: 'free' }, ctx({ ended: true }))).toContain('播完');
  });
  it('小红书：不是笔记详情、图文笔记（没有视频）分别说清楚', () => {
    const xhs = (over: Partial<ClipStartContext> = {}) => ctx({ site: 'xhs', videoId: '6ae9a4e000000000140281c6', duration: 23.8, ...over });
    expect(checkClipStart({ mode: 'free' }, xhs())).toBeUndefined();
    expect(checkClipStart({ mode: 'free' }, xhs({ videoId: null }))).toContain('不是笔记详情');
    expect(checkClipStart({ mode: 'free' }, xhs({ hasVideo: false }))).toContain('图文笔记');
    expect(checkClipStart({ mode: 'free' }, xhs({ enabled: false }))).toContain('设置中关闭');
    expect(clipUnavailable('youtube', { enabled: true, videoId: null, hasVideo: false })).toContain('不是视频播放页');
  });
  it('离结尾不到半秒算到了结尾；时长未知不算', () => {
    expect(atVideoEnd(23.61, 23.77)).toBe(true);
    expect(atVideoEnd(23.2, 23.77)).toBe(false);
    expect(atVideoEnd(5000, Infinity)).toBe(false);
    expect(atVideoEnd(0, 0)).toBe(false);
  });
  it('时间段：格式、先后、最短、超出时长、超过上限', () => {
    expect(checkClipStart({ mode: 'range', start: 10, end: 20 }, ctx())).toBeUndefined();
    expect(checkClipStart({ mode: 'range', end: 20 }, ctx())).toContain('起点格式');
    expect(checkClipStart({ mode: 'range', start: 10 }, ctx())).toContain('终点格式');
    expect(checkClipStart({ mode: 'range', start: 20, end: 10 }, ctx())).toContain('晚于起点');
    expect(checkClipStart({ mode: 'range', start: 10, end: 10.5 }, ctx())).toContain('至少');
    expect(checkClipStart({ mode: 'range', start: 700, end: 710 }, ctx())).toContain('超出了视频时长');
    expect(checkClipStart({ mode: 'range', start: 0, end: 601 }, ctx({ duration: 3600 }))).toContain('单段时长上限');
    // 时间段不要求视频没播完；直播（时长未知）不限制起点
    expect(checkClipStart({ mode: 'range', start: 10, end: 20 }, ctx({ ended: true }))).toBeUndefined();
    expect(checkClipStart({ mode: 'range', start: 5000, end: 5010 }, ctx({ duration: Infinity }))).toBeUndefined();
    expect(checkRange(-1, 5, 100, 600)).toContain('早于 0:00');
  });
});

describe('录 / 等 / 停', () => {
  const control = (over: Partial<ClipControl> = {}): ClipControl => ({
    mode: 'free',
    videoId: 'abc123DEF45',
    recordedSec: 5,
    bytes: 1000,
    maxSec: 600,
    maxBytes: CLIPS.maxBytes,
    userPaused: false,
    ...over,
  });
  const sample = (over: Partial<ClipSample> = {}): ClipSample => ({
    videoId: 'abc123DEF45',
    currentTime: 30,
    paused: false,
    ended: false,
    seeking: false,
    ready: true,
    ad: false,
    visible: true,
    ...over,
  });
  it('正常播放时录', () => {
    expect(decideClip(control(), sample())).toEqual({ kind: 'record' });
  });
  it('广告、暂停、缓冲、标签页在后台、你按了暂停：暂停录制并说明原因', () => {
    expect(decideClip(control(), sample({ ad: true }))).toEqual({ kind: 'wait', why: 'ad' });
    expect(decideClip(control(), sample({ paused: true }))).toEqual({ kind: 'wait', why: 'paused' });
    expect(decideClip(control(), sample({ seeking: true }))).toEqual({ kind: 'wait', why: 'seeking' });
    expect(decideClip(control(), sample({ ready: false }))).toEqual({ kind: 'wait', why: 'seeking' });
    expect(decideClip(control(), sample({ visible: false }))).toEqual({ kind: 'wait', why: 'hidden' });
    expect(decideClip(control({ userPaused: true }), sample())).toEqual({ kind: 'wait', why: 'user' });
    // 广告优先于"视频暂停"：广告期间暂停也说是广告
    expect(decideClip(control(), sample({ ad: true, paused: true }))).toEqual({ kind: 'wait', why: 'ad' });
  });
  it('切到别的视频、到时长上限、太大、播完：结束这一段', () => {
    expect(decideClip(control(), sample({ videoId: 'other000000' }))).toEqual({ kind: 'stop', reason: 'video-changed' });
    expect(decideClip(control(), sample({ videoId: null }))).toEqual({ kind: 'stop', reason: 'video-changed' });
    expect(decideClip(control({ recordedSec: 600 }), sample())).toEqual({ kind: 'stop', reason: 'max-duration' });
    expect(decideClip(control({ bytes: CLIPS.maxBytes }), sample())).toEqual({ kind: 'stop', reason: 'max-bytes' });
    expect(decideClip(control(), sample({ ended: true }))).toEqual({ kind: 'stop', reason: 'ended' });
    // 暂停中也会因为切视频而结束
    expect(decideClip(control({ userPaused: true }), sample({ videoId: 'other000000' }))).toEqual({ kind: 'stop', reason: 'video-changed' });
  });
  it('广告放完不算视频播完：接着等正片（酷播的片头广告和正片用同一个播放器放）', () => {
    expect(decideClip(control({ recordedSec: 0 }), sample({ ad: true, ended: true, paused: true }))).toEqual({ kind: 'wait', why: 'ad' });
    expect(decideClip(control({ recordedSec: 0 }), sample({ ad: true, stalled: true, currentTime: 19.9, duration: 20 }))).toEqual({ kind: 'wait', why: 'ad' });
    const range = control({ mode: 'range', start: 10, end: 60, recordedSec: 3 });
    expect(decideClip(range, sample({ ad: true, ended: true, currentTime: 20 }))).toEqual({ kind: 'wait', why: 'ad' });
  });
  it('时间段：等到起点才录，到终点结束；拖出范围暂停', () => {
    const range = (over: Partial<ClipControl> = {}) => control({ mode: 'range', start: 60, end: 70, recordedSec: 0, ...over });
    // 刚跳到起点：拖动中 → 等
    expect(decideClip(range(), sample({ currentTime: 60, seeking: true }))).toEqual({ kind: 'wait', why: 'seeking' });
    expect(decideClip(range(), sample({ currentTime: 59.97 }))).toEqual({ kind: 'record' });
    expect(decideClip(range(), sample({ currentTime: 40 }))).toEqual({ kind: 'wait', why: 'before-range' });
    expect(decideClip(range({ recordedSec: 3 }), sample({ currentTime: 65 }))).toEqual({ kind: 'record' });
    expect(decideClip(range({ recordedSec: 3 }), sample({ currentTime: 40 }))).toEqual({ kind: 'wait', why: 'outside-range' });
    expect(decideClip(range({ recordedSec: 10 }), sample({ currentTime: 70 }))).toEqual({ kind: 'stop', reason: 'range-end' });
    expect(decideClip(range({ recordedSec: 3 }), sample({ currentTime: 66, ended: true }))).toEqual({ kind: 'stop', reason: 'range-end' });
    // 还没录到东西时，位置在终点之后（起步前的旧位置）不算结束
    expect(decideClip(range(), sample({ currentTime: 80 }))).toEqual({ kind: 'wait', why: 'outside-range' });
  });
  it('播放中进度卡住：当缓冲，不录静止画面；卡在结尾（小红书的播放器不报"播完"）：算播完', () => {
    expect(decideClip(control(), sample({ stalled: true, duration: 600 }))).toEqual({ kind: 'wait', why: 'seeking' });
    expect(decideClip(control(), sample({ stalled: true }))).toEqual({ kind: 'wait', why: 'seeking' });
    // 2026-11-04 实测：停在 23.609 秒，时长 23.767 秒，既不暂停也不 ended
    expect(decideClip(control(), sample({ stalled: true, currentTime: 23.609, duration: 23.767 }))).toEqual({ kind: 'stop', reason: 'ended' });
    // 在结尾附近但还在往前走：照录
    expect(decideClip(control(), sample({ currentTime: 23.4, duration: 23.767 }))).toEqual({ kind: 'record' });
    const range = control({ mode: 'range', start: 10, end: 23.767, recordedSec: 5 });
    expect(decideClip(range, sample({ stalled: true, currentTime: 23.609, duration: 23.767 }))).toEqual({ kind: 'stop', reason: 'range-end' });
    // 你按了暂停、标签页在后台时，先说这些原因
    expect(decideClip(control({ userPaused: true }), sample({ stalled: true }))).toEqual({ kind: 'wait', why: 'user' });
    expect(decideClip(control(), sample({ stalled: true, visible: false }))).toEqual({ kind: 'wait', why: 'hidden' });
  });
});

describe('字幕烧录排版', () => {
  /** 假的量宽：中日韩字算 1 个字号宽，其他字符算 0.5 个字号宽 */
  const measure: MeasureText = (t, px) => [...t].reduce((w, ch) => w + (/[⺀-鿿＀-￯　-〿]/.test(ch) ? px : px * 0.5), 0);
  it('中文逐字折行，英文按词折行，超长的词硬切', () => {
    expect(wrapText('一二三四五六七八九十', 100, 20, measure)).toEqual(['一二三四五', '六七八九十']);
    expect(wrapText('the quick brown fox jumps', 100, 20, measure)).toEqual(['the quick', 'brown fox', 'jumps']);
    expect(wrapText('abcdefghijklmnopqrstuvwxyz', 100, 20, measure)).toEqual(['abcdefghij', 'klmnopqrst', 'uvwxyz']);
    expect(wrapText('第一行\n第二行', 1000, 20, measure)).toEqual(['第一行', '第二行']);
    expect(wrapText('中文 mixed 文字', 1000, 20, measure)).toEqual(['中文 mixed 文字']);
    expect(wrapText('   ', 100, 20, measure)).toEqual([]);
  });
  it('画在底部居中，从下往上堆；译文略小；不超出画面', () => {
    const boxes = layoutBurnIn(
      [
        { text: 'Where was I?', tone: 'source' },
        { text: '我说到哪里了？', tone: 'translation' },
      ],
      { width: 1280, height: 720, measure },
    );
    expect(boxes.map((b) => b.text)).toEqual(['Where was I?', '我说到哪里了？']);
    const [src, tr] = boxes as [(typeof boxes)[0], (typeof boxes)[0]];
    expect(src.y + src.h).toBeLessThan(tr.y);
    expect(tr.y + tr.h).toBeLessThanOrEqual(720 - 0.06 * 720 + 0.001);
    expect(tr.fontPx).toBeCloseTo(src.fontPx * 0.88);
    for (const b of boxes) {
      expect(b.cx).toBe(640);
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.x + b.w).toBeLessThanOrEqual(1280);
    }
  });
  it('字号随画面高度与字号倍数缩放；放不下的更早的行不画', () => {
    const small = layoutBurnIn([{ text: '字', tone: 'source' }], { width: 640, height: 360, measure })[0]!;
    const big = layoutBurnIn([{ text: '字', tone: 'source' }], { width: 1920, height: 1080, measure })[0]!;
    const scaled = layoutBurnIn([{ text: '字', tone: 'source' }], { width: 1920, height: 1080, fontScale: 1.5, measure })[0]!;
    expect(big.fontPx).toBeGreaterThan(small.fontPx);
    expect(scaled.fontPx).toBeCloseTo(big.fontPx * 1.5);
    const many = layoutBurnIn(
      Array.from({ length: 40 }, (_, i) => ({ text: `第 ${i} 行`, tone: 'source' as const })),
      { width: 640, height: 360, measure },
    );
    expect(many.length).toBeLessThan(40);
    expect(many.at(-1)!.text).toBe('第 39 行');
    expect(many.every((b) => b.y >= 0)).toBe(true);
  });
  it('没有字幕时什么也不画', () => {
    expect(layoutBurnIn([], { width: 1280, height: 720, measure })).toEqual([]);
  });
});

const XHS_NOTE = '6ae9a4e000000000140281c6';

describe('录制记录', () => {
  const good = {
    id: 'clip_1',
    videoId: 'abc123DEF45',
    title: '访谈',
    mode: 'range',
    start: 60,
    end: 70,
    durationSec: 10,
    bytes: 1_200_000,
    format: 'MP4（H.264 + AAC）',
    fileName: '访谈_01m00s-01m10s.mp4',
    burned: true,
    savedAt: 1_700_000_000_000,
  };
  it('合格的记录原样保留，多余字段丢弃', () => {
    expect(sanitizeClipRecord({ ...good, extra: 'x' })).toEqual(good);
    const { title: _t, ...noTitle } = good;
    expect(sanitizeClipRecord(noTitle)).toEqual(noTitle);
  });
  it('来自网页环境的记录逐项校验：缺字段、类型不对、视频 ID 不像、数值越界都丢弃', () => {
    expect(sanitizeClipRecord(null)).toBeNull();
    expect(sanitizeClipRecord('x')).toBeNull();
    expect(sanitizeClipRecord({ ...good, videoId: '../../etc' })).toBeNull();
    expect(sanitizeClipRecord({ ...good, mode: 'evil' })).toBeNull();
    expect(sanitizeClipRecord({ ...good, bytes: -1 })).toBeNull();
    expect(sanitizeClipRecord({ ...good, start: Number.NaN })).toBeNull();
    expect(sanitizeClipRecord({ ...good, fileName: '' })).toBeNull();
    expect(sanitizeClipRecord({ ...good, burned: 'yes' })?.burned).toBe(false);
    expect(sanitizeClipRecord({ ...good, title: 'x'.repeat(500) })?.title).toHaveLength(200);
  });
  it('新的在前；同一片段再存一次只更新；最多保留 N 条', () => {
    const r = (id: string, savedAt: number): ClipRecord => ({ ...(good as ClipRecord), id, savedAt });
    let log: ClipRecord[] = [];
    log = addClipRecord(log, r('a', 1));
    log = addClipRecord(log, r('b', 2));
    log = addClipRecord(log, r('a', 3));
    expect(log.map((x) => `${x.id}@${x.savedAt}`)).toEqual(['a@3', 'b@2']);
    expect(addClipRecord(log, r('c', 4), 2).map((x) => x.id)).toEqual(['c', 'a']);
  });
  it('回到这一段的地址；小红书回到这篇笔记', () => {
    expect(clipWatchUrl({ videoId: 'abc123DEF45', start: 723.9 })).toBe('https://www.youtube.com/watch?v=abc123DEF45&t=723s');
    expect(clipWatchUrl({ site: 'xhs', videoId: XHS_NOTE, url: `https://www.xiaohongshu.com/explore/${XHS_NOTE}?xsec_token=AB1%3D`, start: 5 })).toBe(`https://www.xiaohongshu.com/explore/${XHS_NOTE}?xsec_token=AB1%3D`);
    expect(clipWatchUrl({ site: 'xhs', videoId: XHS_NOTE, start: 5 })).toBe(`https://www.xiaohongshu.com/explore/${XHS_NOTE}`);
  });
  it('小红书的记录：笔记 ID 与链接对得上才收，链接只留 xsec_token / xsec_source；站点由后台定，不信记录自己写的', () => {
    const xhs = { ...good, videoId: XHS_NOTE, url: `https://www.xiaohongshu.com/explore/${XHS_NOTE}?xsec_token=AB1%3D&xsec_source=pc_feed&utm=x`, site: 'youtube' };
    expect(sanitizeClipRecord(xhs, 'xhs')).toEqual({ ...good, site: 'xhs', videoId: XHS_NOTE, url: `https://www.xiaohongshu.com/explore/${XHS_NOTE}?xsec_token=AB1%3D&xsec_source=pc_feed` });
    // 浮层从博主主页打开时的网址
    expect(sanitizeClipRecord({ ...xhs, url: `https://www.rednote.com/user/profile/67398f95000000001d02d725/${XHS_NOTE}` }, 'xhs')?.url).toBe(`https://www.rednote.com/user/profile/67398f95000000001d02d725/${XHS_NOTE}`);
    expect(sanitizeClipRecord({ ...xhs, url: 'https://www.xiaohongshu.com/explore/6abce5c40000000015002d3b' }, 'xhs')).toBeNull();
    expect(sanitizeClipRecord({ ...xhs, url: `https://evil.example/explore/${XHS_NOTE}` }, 'xhs')).toBeNull();
    expect(sanitizeClipRecord({ ...xhs, url: undefined }, 'xhs')).toBeNull();
    expect(sanitizeClipRecord({ ...xhs, videoId: 'abc123DEF45' }, 'xhs')).toBeNull();
    // YouTube 页面送来的记录：小红书的笔记 ID 不认；写了站点和链接也不收
    expect(sanitizeClipRecord(xhs)).toBeNull();
    expect(sanitizeClipRecord({ ...good, site: 'xhs', url: 'https://www.xiaohongshu.com/explore/x' })).toEqual(good);
  });
  it('后台：校验后存进本地，不合格的不存；可以清空', async () => {
    const ctx = { kv: memoryKV(), locker: memoryLocker() } as unknown as AppContext;
    expect(await recordSavedClip(ctx, { ...good, videoId: 'bad id' })).toBeNull();
    expect(await stores.clipLog.read(ctx.kv)).toEqual([]);
    expect(await recordSavedClip(ctx, good)).toEqual(good);
    expect(await recordSavedClip(ctx, { ...good, id: 'clip_2' })).not.toBeNull();
    expect((await stores.clipLog.read(ctx.kv)).map((x) => x.id)).toEqual(['clip_2', 'clip_1']);
    const xhs = await recordSavedClip(ctx, { ...good, id: 'clip_3', videoId: XHS_NOTE, url: `https://www.rednote.com/explore/${XHS_NOTE}?xsec_token=AB1%3D` }, 'xhs');
    expect(xhs?.site).toBe('xhs');
    expect((await stores.clipLog.read(ctx.kv)).map((x) => x.id)).toEqual(['clip_3', 'clip_2', 'clip_1']);
    await clearClipLog(ctx);
    expect(await stores.clipLog.read(ctx.kv)).toEqual([]);
  });
});

describe('X 帖子页', () => {
  const POST = '2117650684774580249';
  const record = {
    id: 'clip_x',
    videoId: POST,
    title: 'Ayo O - I reverse engineered tiktok',
    mode: 'free',
    start: 5,
    end: 15,
    durationSec: 10,
    bytes: 1_200_000,
    format: 'MP4（H.264 + AAC）',
    fileName: 'Ayo O - I reverse engineered tiktok_00m05s-00m15s.mp4',
    burned: false,
    savedAt: 1_700_000_000_000,
  };

  it('页面标题（2026-11-06 真实页面的写法）→"作者 - 正文"，去掉 t.co 短链', () => {
    expect(titleFromDocumentTitle('X 上的 Ayo O：“I reverse engineered tiktok https://t.co/TEV1YKfAZQ” / X', 'x')).toBe('Ayo O - I reverse engineered tiktok');
    expect(titleFromDocumentTitle('(3) X 上的 Ayo O：“I reverse engineered tiktok https://t.co/TEV1YKfAZQ” / X', 'x')).toBe('Ayo O - I reverse engineered tiktok');
    expect(titleFromDocumentTitle('Ayo O on X: "I reverse engineered tiktok https://t.co/TEV1YKfAZQ" / X', 'x')).toBe('Ayo O - I reverse engineered tiktok');
  });
  it('帖子只有视频、没有文字：只留作者；认不出的写法也去掉结尾和短链', () => {
    expect(titleFromDocumentTitle('X 上的 Ayo O：“https://t.co/TEV1YKfAZQ” / X', 'x')).toBe('Ayo O');
    expect(titleFromDocumentTitle('Ayo O sur X : « demo https://t.co/abc » / X', 'x')).toBe('Ayo O sur X : « demo »');
  });
  it('还在加载或不是帖子的页面标题不当视频标题', () => {
    for (const t of ['X', '帖子 / X', 'Post / X', '(2) 帖子 / X']) expect(titleFromDocumentTitle(t, 'x')).toBe('');
  });
  it('文件名：作者 - 正文_起点-终点；没有标题时用 x-帖子ID', () => {
    expect(clipFileName('Ayo O - I reverse engineered tiktok', POST, 5.2, 15.7, 'mp4', 'x')).toBe('Ayo O - I reverse engineered tiktok_00m05s-00m15s.mp4');
    expect(clipFileName(undefined, POST, 5, 15, 'webm', 'x')).toBe(`x-${POST}_00m05s-00m15s.webm`);
  });

  it('网址：帖子页、全屏视图和 /i/ 的写法都认，规范链接去掉 /video/1 和分享参数', () => {
    const canonical = { id: POST, url: `https://x.com/ayoships/status/${POST}` };
    expect(parseXStatusUrl(`https://x.com/ayoships/status/${POST}`)).toEqual(canonical);
    expect(parseXStatusUrl(`https://x.com/ayoships/status/${POST}/video/1`)).toEqual(canonical);
    expect(parseXStatusUrl(`https://x.com/ayoships/status/${POST}/photo/2?s=20&t=sharerToken`)).toEqual(canonical);
    expect(parseXStatusUrl(`https://x.com/i/status/${POST}`)).toEqual({ id: POST, url: `https://x.com/i/status/${POST}` });
    expect(parseXStatusUrl(`https://x.com/i/web/status/${POST}`)).toEqual({ id: POST, url: `https://x.com/i/status/${POST}` });
    expect(parseXStatusUrl(`https://x.com/i_love/status/${POST}`)?.url).toBe(`https://x.com/i_love/status/${POST}`);
  });
  it('网址：时间线、主页、伪造域名、官方 API 都不算帖子页', () => {
    for (const url of [
      'https://x.com/home',
      'https://x.com/ayoships',
      'https://x.com/ayoships/status/not-a-number',
      `https://x.com.evil.example/ayoships/status/${POST}`,
      `https://x.com@evil.example/ayoships/status/${POST}`,
      `https://api.x.com/2/ayoships/status/${POST}`,
      `http://x.com/ayoships/status/${POST}`,
      `https://www.youtube.com/ayoships/status/${POST}`,
      'not a url',
    ]) {
      expect(parseXStatusUrl(url)).toBeUndefined();
    }
  });
  it('判断站点：只认 x.com 本身', () => {
    expect(isXPage('https://x.com/home')).toBe(true);
    expect(isXPage('https://x.com.evil.example/home')).toBe(false);
    expect(isXPage('https://www.youtube.com/watch?v=abc')).toBe(false);
  });

  it('不能录的原因用人话说：不是帖子页 / 帖子里没有视频', () => {
    expect(clipUnavailable('x', { enabled: true, videoId: null, hasVideo: false })).toContain('不是帖子详情');
    expect(clipUnavailable('x', { enabled: true, videoId: POST, hasVideo: false })).toContain('这条帖子里没有视频');
    expect(clipUnavailable('x', { enabled: true, videoId: POST, hasVideo: true })).toBeUndefined();
    expect(clipUnavailable('x', { enabled: false, videoId: POST, hasVideo: true })).toContain('已在设置中关闭');
  });
  it('Capture：帖子页能截；不是帖子页、没有视频、受保护、画面没准备好时说明原因', () => {
    const ctx: ClipCaptureContext = { site: 'x', enabled: true, videoId: POST, hasVideo: true, ad: false, drm: false, ready: true };
    expect(checkCapture(ctx)).toBeUndefined();
    expect(checkCapture({ ...ctx, videoId: null })).toContain('不是帖子详情');
    expect(checkCapture({ ...ctx, hasVideo: false })).toContain('这条帖子里没有视频');
    expect(checkCapture({ ...ctx, drm: true })).toContain('DRM');
    expect(checkCapture({ ...ctx, ready: false })).toContain('画面还没准备好');
    expect(checkCapture({ ...ctx, enabled: false })).toContain('设置中关闭');
  });
  it('Capture 文件名：作者 - 正文_时间戳_original_序号；没有标题时用 x-帖子ID', () => {
    expect(captureFileName('Ayo O - I reverse engineered tiktok', POST, 30.804, 701, 'x')).toBe('Ayo O - I reverse engineered tiktok_00-00-30-804_original_00701.png');
    expect(captureFileName(undefined, POST, 1, 2, 'x')).toBe(`x-${POST}_00-00-01-000_original_00002.png`);
  });

  it('屏幕里的面积：滚到屏幕外是 0，只露一半算一半', () => {
    expect(visibleArea({ left: 184, top: 156, right: 470, bottom: 664 }, 1253, 1023)).toBe(286 * 508);
    expect(visibleArea({ left: 231, top: 1876, right: 749, bottom: 2394 }, 1253, 1023)).toBe(0);
    expect(visibleArea({ left: 0, top: 900, right: 100, bottom: 1100 }, 1253, 1000)).toBe(100 * 100);
    expect(visibleArea({ left: 0, top: -300, right: 100, bottom: -100 }, 1253, 1000)).toBe(0);
  });
  describe('一页有好几个视频时录哪个', () => {
    const v = (over: Partial<XVideoView>): XVideoView => ({ visibleArea: 0, inDialog: false, playing: false, started: false, ...over });
    it('帖子页（实测）：回复里的视频比主帖大，但在屏幕外、没播，录主帖', () => {
      expect(pickXVideo([v({ visibleArea: 145_543, playing: true, started: true }), v({}), v({})])).toBe(0);
    });
    it('全屏视图（实测）：录弹层里的，不录底下被盖住的；直接打开时它还没开始播', () => {
      expect(pickXVideo([v({ visibleArea: 539_762, inDialog: true }), v({ inDialog: true }), v({ visibleArea: 145_543 }), v({})])).toBe(0);
      // 底下的那个在页面上排在前面时也一样
      expect(pickXVideo([v({ visibleArea: 145_543 }), v({ visibleArea: 539_762, inDialog: true })])).toBe(1);
    });
    it('滚到回复区：屏幕上在播的回复视频才是你在看的', () => {
      expect(pickXVideo([v({ started: true }), v({ visibleArea: 268_000, playing: true, started: true })])).toBe(1);
    });
    it('你暂停了主帖的视频：不被屏幕上更大、没动过的回复视频抢走', () => {
      expect(pickXVideo([v({ visibleArea: 100_000, started: true }), v({ visibleArea: 200_000 })])).toBe(0);
    });
    it('都一样时取屏幕里更大的；再一样取靠前的；一个都没有返回 -1', () => {
      expect(pickXVideo([v({ visibleArea: 100 }), v({ visibleArea: 200 })])).toBe(1);
      expect(pickXVideo([v({ visibleArea: 100 }), v({ visibleArea: 100 })])).toBe(0);
      expect(pickXVideo([])).toBe(-1);
    });
  });

  describe('首页信息流（2026-11-10 起能录）', () => {
    it('网址：只认 x.com/home；个人主页、搜索、书签、帖子页、伪造域名都不算', () => {
      for (const url of ['https://x.com/home', 'https://x.com/home/', 'https://x.com/home?lang=zh', 'https://x.com/home#top']) expect(isXHomeUrl(url)).toBe(true);
      for (const url of [
        'https://x.com/',
        'https://x.com/ayoships',
        'https://x.com/homework',
        'https://x.com/home/foo',
        'https://x.com/search?q=home',
        'https://x.com/i/bookmarks',
        `https://x.com/home/status/${POST}`,
        `https://x.com/ayoships/status/${POST}`,
        'https://x.com.evil.example/home',
        'https://x.com@evil.example/home',
        'https://api.x.com/home',
        'http://x.com/home',
        'not a url',
      ]) {
        expect(isXHomeUrl(url)).toBe(false);
      }
    });

    const v = (over: Partial<FeedVideoView>): FeedVideoView => ({ playing: false, muted: false, visibleArea: 0, ...over });
    it('实测的信息流：静音自动播放的不算，没播过的（没静音、暂停着）也不算，一个都没有', () => {
      expect(pickFeedVideo([v({ playing: true, muted: true, visibleArea: 151_548 }), v({}), v({}), v({})])).toBe(-1);
      expect(pickFeedVideo([])).toBe(-1);
    });
    it('只认正在播放且开着声音的那个，不管它排第几、旁边有没有更大的静音视频', () => {
      expect(pickFeedVideo([v({ playing: true, muted: true, visibleArea: 300_000 }), v({ playing: true, visibleArea: 112_623 }), v({})])).toBe(1);
      // 刚滚出屏幕、X 还没来得及暂停：你还听得见它，仍然是它
      expect(pickFeedVideo([v({ playing: true, visibleArea: 0 })])).toBe(0);
    });
    it('不止一个在播且有声音时取屏幕里更大的，一样大取靠前的', () => {
      expect(pickFeedVideo([v({ playing: true, visibleArea: 100 }), v({ playing: true, visibleArea: 200 })])).toBe(1);
      expect(pickFeedVideo([v({ playing: true, visibleArea: 100 }), v({ playing: true, visibleArea: 100 })])).toBe(0);
    });
    it('锁定过的视频暂停或播完后仍然算数（暂停下来截图、按时间段重截），只要还有声音、还在屏幕里', () => {
      expect(pickFeedVideo([v({}), v({ visibleArea: 112_623 })], 1)).toBe(1);
      // 没锁定过的同样的视频不算
      expect(pickFeedVideo([v({}), v({ visibleArea: 112_623 })])).toBe(-1);
      expect(pickFeedVideo([v({}), v({ visibleArea: 112_623 })], 0)).toBe(-1);
    });
    it('锁定的视频滚出屏幕、被静音、或已经不在页面上时放开；别的视频带声音播起来时换成它', () => {
      expect(pickFeedVideo([v({ visibleArea: 0 })], 0)).toBe(-1);
      expect(pickFeedVideo([v({ muted: true, visibleArea: 112_623 })], 0)).toBe(-1);
      expect(pickFeedVideo([v({ playing: true, muted: true, visibleArea: 112_623 })], 0)).toBe(-1);
      expect(pickFeedVideo([v({ visibleArea: 112_623 })], 3)).toBe(-1);
      expect(pickFeedVideo([v({ visibleArea: 112_623 }), v({ playing: true, visibleArea: 50_000 })], 0)).toBe(1);
    });

    it('标题：帖子上的作者名和正文拼成和帖子页一样的"作者 - 正文"，换行压成空格，去掉 t.co 短链', () => {
      expect(feedPostTitle('Matt Shumer', 'Fable 5.2 is the best model ever created.\n\nThe things I created with it are mind-blowing.')).toBe(
        'Matt Shumer - Fable 5.2 is the best model ever created. The things I created with it are mind-blowing.',
      );
      expect(feedPostTitle(' Ayo O ', 'I reverse engineered tiktok https://t.co/TEV1YKfAZQ')).toBe('Ayo O - I reverse engineered tiktok');
      // 和帖子页的页面标题得到同一个标题，文件名也就一样
      expect(feedPostTitle('Ayo O', 'I reverse engineered tiktok')).toBe(titleFromDocumentTitle('X 上的 Ayo O：“I reverse engineered tiktok https://t.co/TEV1YKfAZQ” / X', 'x'));
    });
    it('标题：只有视频没有文字时只留作者；作者读不到时只留正文；都没有是空的（文件名退回 x-帖子ID）', () => {
      expect(feedPostTitle('Ayo O', '')).toBe('Ayo O');
      expect(feedPostTitle('Ayo O', ' https://t.co/TEV1YKfAZQ ')).toBe('Ayo O');
      expect(feedPostTitle('', '只有正文')).toBe('只有正文');
      expect(feedPostTitle('', '')).toBe('');
      expect(clipFileName(feedPostTitle('', '') || undefined, POST, 5, 15, 'mp4', 'x')).toBe(`x-${POST}_00m05s-00m15s.mp4`);
    });

    it('不能录的原因：没有在播且有声音的视频 / 认不出帖子（广告）；能录时不拦', () => {
      const feed = { feed: true, enabled: true };
      expect(clipUnavailable('x', { ...feed, videoId: null, hasVideo: false })).toContain('没有正在播放、开着声音的视频');
      expect(clipUnavailable('x', { ...feed, videoId: null, hasVideo: true })).toContain('认不出这个视频属于哪条帖子');
      expect(clipUnavailable('x', { ...feed, videoId: POST, hasVideo: true })).toBeUndefined();
      expect(clipUnavailable('x', { ...feed, enabled: false, videoId: POST, hasVideo: true })).toContain('已在设置中关闭');
      // 别的站不受这一项影响
      expect(clipUnavailable('youtube', { ...feed, videoId: null, hasVideo: false })).toContain('不是视频播放页');
    });
    it('开录和 Capture 用同一套说法', () => {
      const start: ClipStartContext = { site: 'x', feed: true, enabled: true, videoId: null, hasVideo: false, busy: false, duration: 59, currentTime: 5, ended: false, maxSec: 600 };
      expect(checkClipStart({ mode: 'free' }, start)).toContain('没有正在播放、开着声音的视频');
      expect(checkClipStart({ mode: 'free' }, { ...start, videoId: POST, hasVideo: true })).toBeUndefined();
      const shot: ClipCaptureContext = { site: 'x', feed: true, enabled: true, videoId: null, hasVideo: true, ad: false, drm: false, ready: true };
      expect(checkCapture(shot)).toContain('认不出这个视频属于哪条帖子');
      expect(checkCapture({ ...shot, videoId: POST })).toBeUndefined();
    });
    it('别的 X 页面（个人主页、搜索）：说明只有帖子页和首页信息流能录', () => {
      expect(clipUnavailable('x', { enabled: true, videoId: null, hasVideo: false })).toContain('也不是首页信息流');
    });
  });

  it('录制记录：帖子 ID 与链接对得上才收，链接规范化；站点由后台定，不信记录自己写的', () => {
    const raw = { ...record, url: `https://x.com/ayoships/status/${POST}/video/1?s=20&t=sharerToken`, site: 'youtube' };
    expect(sanitizeClipRecord(raw, 'x')).toEqual({ ...record, site: 'x', url: `https://x.com/ayoships/status/${POST}` });
    expect(sanitizeClipRecord({ ...raw, url: 'https://x.com/ayoships/status/1' }, 'x')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: `https://evil.example/ayoships/status/${POST}` }, 'x')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: 'https://x.com/home' }, 'x')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: undefined }, 'x')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, videoId: 12345 }, 'x')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, videoId: '../../etc' }, 'x')).toBeNull();
    // 同样的记录从 YouTube 页面送来：写了站点和链接也不收
    expect(sanitizeClipRecord({ ...raw, videoId: 'abc123DEF45' })?.site).toBeUndefined();
    expect(sanitizeClipRecord({ ...raw, videoId: 'abc123DEF45' })?.url).toBeUndefined();
  });
  it('回到这条帖子：有链接用链接，旧数据里没有时拼 /i/status/', () => {
    expect(clipWatchUrl({ site: 'x', videoId: POST, url: `https://x.com/ayoships/status/${POST}`, start: 5 })).toBe(`https://x.com/ayoships/status/${POST}`);
    expect(clipWatchUrl({ site: 'x', videoId: POST, start: 5 })).toBe(`https://x.com/i/status/${POST}`);
  });
  it('后台：X 的片段存进本地，带上站点和帖子链接', async () => {
    const ctx = { kv: memoryKV(), locker: memoryLocker() } as unknown as AppContext;
    const saved = await recordSavedClip(ctx, { ...record, url: `https://x.com/ayoships/status/${POST}` }, 'x');
    expect(saved).toMatchObject({ site: 'x', videoId: POST, url: `https://x.com/ayoships/status/${POST}` });
    expect((await stores.clipLog.read(ctx.kv)).map((x) => x.id)).toEqual(['clip_x']);
  });

  describe('直播/回放页（/i/broadcasts/<ID>，DECISIONS §161）', () => {
    const LIVE = '2lgBEdPpjgaAyE';
    const url = `https://x.com/i/broadcasts/${LIVE}`;
    it('网址：给出直播 ID 和去掉查询参数的规范链接', () => {
      for (const u of [url, `${url}/`, `${url}?s=20&t=sharerToken`, `${url}#x`]) expect(parseXBroadcastUrl(u)).toEqual({ id: LIVE, url });
      expect(parseXBroadcastUrl('https://x.com/i/broadcasts/1pKkOyqgkWmKj')?.id).toBe('1pKkOyqgkWmKj');
    });
    it('网址：Spaces 等别的 /i/ 页面、纯数字、怪字符、伪造域名都不算', () => {
      for (const u of [
        'https://x.com/i/broadcasts',
        'https://x.com/i/broadcasts/',
        'https://x.com/i/broadcasts/2117650684774580249',
        'https://x.com/i/broadcasts/abc%2F..%2Fhome',
        `https://x.com/i/spaces/${LIVE}`,
        `https://x.com/i/events/${LIVE}`,
        `https://x.com/broadcasts/${LIVE}`,
        `https://x.com/ayoships/broadcasts/${LIVE}`,
        `https://x.com.evil.example/i/broadcasts/${LIVE}`,
        `http://x.com/i/broadcasts/${LIVE}`,
        'not a url',
      ]) {
        expect(parseXBroadcastUrl(u)).toBeUndefined();
      }
    });
    it('帖子页和直播页各认各的，合起来两种都认；首页都不是', () => {
      expect(parseXStatusUrl(url)).toBeUndefined();
      expect(parseXBroadcastUrl(`https://x.com/ayoships/status/${POST}`)).toBeUndefined();
      expect(parseXItemUrl(url)?.id).toBe(LIVE);
      expect(parseXItemUrl(`https://x.com/ayoships/status/${POST}`)?.id).toBe(POST);
      expect(parseXItemUrl('https://x.com/home')).toBeUndefined();
      expect(isXBroadcastId(LIVE)).toBe(true);
      expect(isXBroadcastId(POST)).toBe(false);
    });
    it('标题：真实页面上英文、中文两种写法 → 作者 - 标题；标题里自己带连字符、前面有通知数也对', () => {
      expect(xBroadcastTitle('Live session: Vibe Coding for Localization - Live Broadcast by Nimdzi / X')).toBe('Nimdzi - Live session: Vibe Coding for Localization');
      expect(xBroadcastTitle('Live session: Vibe Coding for Localization - Nimdzi 的直播 / X')).toBe('Nimdzi - Live session: Vibe Coding for Localization');
      expect(xBroadcastTitle('(3) Ep. 5 - Q&A - Live Broadcast by Some One / X')).toBe('Some One - Ep. 5 - Q&A');
      expect(xBroadcastTitle('第 5 期 - 问答 - 某人 的直播 / X')).toBe('某人 - 第 5 期 - 问答');
    });
    it('标题：认不出的写法、上一页还没换掉的标题一律不用（改从页面上读）', () => {
      for (const t of ['X', '', 'Nimdzi (@Nimdzi_Insights) / X', '主页 / X', 'Nimdzi さんのライブ放送 / X', 'X 上的 Ayo O：“正文” / X']) expect(xBroadcastTitle(t)).toBe('');
    });
    it('没有标题时用 x-直播ID 命名，不挡录制', () => {
      expect(clipFileName(undefined, LIVE, 5, 15, 'mp4', 'x')).toBe(`x-${LIVE}_00m05s-00m15s.mp4`);
      expect(clipFileName('Nimdzi - Live session: Vibe Coding for Localization', LIVE, 5, 15, 'mp4', 'x')).toBe('Nimdzi - Live session Vibe Coding for Localization_00m05s-00m15s.mp4');
    });
    it('作者名靠主页链接认：站内一段的路径才算', () => {
      expect(isXProfileUrl('https://x.com/Nimdzi_Insights')).toBe(true);
      for (const u of ['https://x.com/', url, 'https://t.co/abc', `https://x.com/ayoships/status/${POST}`]) expect(isXProfileUrl(u)).toBe(false);
    });
    it('不能录的说法：直播页不说"不是帖子详情"、不说"这条帖子里没有视频"；别的页面的说明里带上直播/回放页', () => {
      expect(clipUnavailable('x', { enabled: true, videoId: LIVE, hasVideo: true })).toBeUndefined();
      const waiting = clipUnavailable('x', { enabled: true, videoId: LIVE, hasVideo: false });
      expect(waiting).toContain('这场直播的画面还没出来');
      expect(waiting).not.toContain('帖子');
      expect(clipUnavailable('x', { enabled: true, videoId: null, hasVideo: false })).toContain('直播/回放页');
    });
    it('时长 Infinity（正在直播）：自由录制、按时间段都不因时长卡住', () => {
      const start: ClipStartContext = { site: 'x', enabled: true, videoId: LIVE, hasVideo: true, busy: false, duration: Number.POSITIVE_INFINITY, currentTime: 5000, ended: false, maxSec: 600 };
      expect(checkClipStart({ mode: 'free' }, start)).toBeUndefined();
      expect(checkClipStart({ mode: 'range', start: 4990, end: 5020 }, start)).toBeUndefined();
      expect(atVideoEnd(5000, Number.POSITIVE_INFINITY)).toBe(false);
    });
    it('录制中视频被换掉：不在页面上了，或录到东西之后片源变了；还没录到时片源刚装上不算，离开这一场不归它管', () => {
      const same = { sameBroadcast: true, connected: true, src: 'blob:a', recordedSrc: 'blob:a' };
      expect(xBroadcastReplaced(same)).toBe(false);
      expect(xBroadcastReplaced({ ...same, src: 'blob:b' })).toBe(true);
      expect(xBroadcastReplaced({ ...same, connected: false })).toBe(true);
      expect(xBroadcastReplaced({ sameBroadcast: true, connected: true, src: 'blob:b' })).toBe(false);
      expect(xBroadcastReplaced({ ...same, sameBroadcast: false, connected: false })).toBe(false);
      expect(CLIP_STOP_LABELS['video-replaced']).toContain('直播结束');
    });
    it('录制记录：直播的链接和 ID 对得上才收，规范化；回得去', () => {
      const raw = { ...record, videoId: LIVE, url: `${url}?s=20` };
      expect(sanitizeClipRecord(raw, 'x')).toEqual({ ...record, videoId: LIVE, site: 'x', url });
      expect(sanitizeClipRecord({ ...raw, url: 'https://x.com/i/broadcasts/1pKkOyqgkWmKj' }, 'x')).toBeNull();
      expect(sanitizeClipRecord({ ...raw, url: `https://x.com/i/spaces/${LIVE}` }, 'x')).toBeNull();
      expect(clipWatchUrl({ site: 'x', videoId: LIVE, start: 5 })).toBe(url);
    });
  });
});

describe('Instagram 首页信息流', () => {
  const CODE = 'DfZNnxxxjB1';
  const record = {
    id: 'clip_ig',
    videoId: CODE,
    title: 'womanqueen42 - 《#BiongBion地球娛樂室》 #兔瓏 來台灣啦🐰🍡',
    mode: 'free',
    start: 2,
    end: 12,
    durationSec: 10,
    bytes: 1_800_000,
    format: 'MP4（H.264 + AAC）',
    fileName: 'womanqueen42 - 《#BiongBion地球娛樂室》 #兔瓏 來台灣啦🐰🍡_00m02s-00m12s.mp4',
    burned: false,
    savedAt: 1_700_000_000_000,
  };

  it('判断站点：只认 www.instagram.com 本身', () => {
    expect(isIgPage('https://www.instagram.com/')).toBe(true);
    expect(isIgPage('https://www.instagram.com/p/DfZNnxxxjB1/')).toBe(true);
    expect(isIgPage('https://www.instagram.com.evil.example/')).toBe(false);
    expect(isIgPage('https://instagram.com/')).toBe(false);
    expect(isIgPage('https://x.com/home')).toBe(false);
  });
  it('网址：只有首页算信息流（带 ?variant= 也算）；帖子页、Reels、探索、个人主页、伪造域名都不算', () => {
    for (const url of ['https://www.instagram.com/', 'https://www.instagram.com', 'https://www.instagram.com/?variant=following', 'https://www.instagram.com/#top']) expect(isIgHomeUrl(url)).toBe(true);
    for (const url of [
      `https://www.instagram.com/p/${CODE}/`,
      `https://www.instagram.com/reels/${CODE}/`,
      'https://www.instagram.com/reels/',
      'https://www.instagram.com/explore/',
      'https://www.instagram.com/womanqueen42/',
      'https://www.instagram.com/direct/inbox/',
      'https://www.instagram.com.evil.example/',
      'https://www.instagram.com@evil.example/',
      'http://www.instagram.com/',
      'https://x.com/home',
      'not a url',
    ]) {
      expect(isIgHomeUrl(url)).toBe(false);
    }
  });
  it('帖子链接：/p/、/reel/、/reels/、带用户名的写法都认，规范链接一律 /p/短码/，去掉查询参数', () => {
    const canonical = { id: CODE, url: `https://www.instagram.com/p/${CODE}/` };
    expect(parseIgPostUrl(`https://www.instagram.com/p/${CODE}/`)).toEqual(canonical);
    expect(parseIgPostUrl(`https://www.instagram.com/p/${CODE}`)).toEqual(canonical);
    expect(parseIgPostUrl(`https://www.instagram.com/reel/${CODE}/?igsh=sharerToken`)).toEqual(canonical);
    expect(parseIgPostUrl(`https://www.instagram.com/reels/${CODE}/`)).toEqual(canonical);
    expect(parseIgPostUrl(`https://www.instagram.com/womanqueen42/p/${CODE}/`)).toEqual(canonical);
    expect(parseIgPostUrl('https://www.instagram.com/p/Dfch523M0ca/?img_index=2')?.id).toBe('Dfch523M0ca');
  });
  it('帖子链接：首页、个人主页、音频页、广告跳转、伪造域名都不是', () => {
    for (const url of [
      'https://www.instagram.com/',
      'https://www.instagram.com/womanqueen42/',
      'https://www.instagram.com/reels/audio/970549657221125/',
      'https://www.instagram.com/reels/',
      'https://www.instagram.com/p/',
      'https://www.instagram.com/p/a%20b/',
      `https://www.instagram.com/p/${CODE}/comments/`,
      'https://www.facebook.com/ads/ig_redirect/',
      `https://www.instagram.com.evil.example/p/${CODE}/`,
      `http://www.instagram.com/p/${CODE}/`,
      `https://x.com/p/${CODE}/`,
      'not a url',
    ]) {
      expect(parseIgPostUrl(url)).toBeUndefined();
    }
  });
  it('作者：个人主页链接里的用户名；帖子、Reels、探索、话题、限时动态这些不是个人主页', () => {
    expect(igProfileName('https://www.instagram.com/womanqueen42/')).toBe('womanqueen42');
    expect(igProfileName('https://www.instagram.com/aiapply.co/')).toBe('aiapply.co');
    expect(igProfileName('https://www.instagram.com/andys.bastelzauber')).toBe('andys.bastelzauber');
    for (const url of [
      'https://www.instagram.com/',
      `https://www.instagram.com/p/${CODE}/`,
      'https://www.instagram.com/reels/',
      'https://www.instagram.com/explore/',
      'https://www.instagram.com/explore/tags/%E5%85%94%E7%93%8F/',
      'https://www.instagram.com/stories/ferragamo/3761234567890/',
      'https://www.instagram.com/direct/',
      'https://www.facebook.com/womanqueen42/',
      'not a url',
    ]) {
      expect(igProfileName(url)).toBeUndefined();
    }
  });

  it('标题：用户名 - 露出来的那段正文（话题、表情保留，换行压成空格）；没有正文只留用户名', () => {
    expect(feedPostTitle('womanqueen42', '《#BiongBion地球娛樂室》 #兔瓏 來台灣啦🐰🍡\n\n')).toBe(record.title);
    expect(feedPostTitle('ferragamo', '')).toBe('ferragamo');
    expect(titleFromDocumentTitle('Instagram', 'ig')).toBe('');
    expect(titleFromDocumentTitle('(3) Instagram', 'ig')).toBe('');
  });
  it('文件名：用户名 - 正文_起点-终点；没有标题时用 ig-短码', () => {
    expect(clipFileName(record.title, CODE, 2.2, 12.7, 'mp4', 'ig')).toBe(record.fileName);
    expect(clipFileName(undefined, CODE, 2, 12, 'webm', 'ig')).toBe(`ig-${CODE}_00m02s-00m12s.webm`);
    expect(captureFileName(undefined, CODE, 1, 2, 'ig')).toBe(`ig-${CODE}_00-00-01-000_original_00002.png`);
  });

  it('实测的信息流：静音自动播放（音量 0）的和没播过的都不算；打开声音的那个才算', () => {
    const v = (over: Partial<FeedVideoView>): FeedVideoView => ({ playing: false, muted: true, visibleArea: 0, ...over });
    expect(pickFeedVideo([v({ playing: true, visibleArea: 273_780 }), v({}), v({})])).toBe(-1);
    expect(pickFeedVideo([v({}), v({ playing: true, muted: false, visibleArea: 273_780 }), v({})])).toBe(1);
    // 暂停下来仍然算数；滚出屏幕（Instagram 会暂停它）就放开
    expect(pickFeedVideo([v({}), v({ muted: false, visibleArea: 273_780 })], 1)).toBe(1);
    expect(pickFeedVideo([v({}), v({ muted: false, visibleArea: 0 })], 1)).toBe(-1);
  });
  it('放到结尾自己跳回开头（实测 16.14 秒的视频）：算放完了一遍', () => {
    expect(loopedToStart(16.05, 0, 16.14)).toBe(true);
    expect(loopedToStart(15.9, 0.08, 16.14)).toBe(true);
    // 正常往前播、还没到结尾、时长未知、跳到的不是开头，都不算
    expect(loopedToStart(15.9, 16.0, 16.14)).toBe(false);
    expect(loopedToStart(8, 0, 16.14)).toBe(false);
    expect(loopedToStart(16.05, 0, NaN)).toBe(false);
    expect(loopedToStart(16.05, 5, 16.14)).toBe(false);
  });
  it('放完一遍：自由录制在这里结束，时间段录到东西后也在这里结束', () => {
    const control: ClipControl = { mode: 'free', videoId: CODE, recordedSec: 6, bytes: 1000, maxSec: 600, maxBytes: 1e9, userPaused: false };
    const sample: ClipSample = { videoId: CODE, currentTime: 0, paused: false, ended: true, seeking: true, ready: true, ad: false, visible: true };
    expect(decideClip(control, sample)).toEqual({ kind: 'stop', reason: 'ended' });
    expect(decideClip({ ...control, mode: 'range', start: 10, end: 16 }, sample)).toEqual({ kind: 'stop', reason: 'range-end' });
  });

  it('不能录的原因：不是首页 / 没有在播且有声音的视频 / 认不出帖子（广告）', () => {
    expect(clipUnavailable('ig', { enabled: true, videoId: null, hasVideo: false })).toContain('不是 Instagram 的首页信息流');
    const feed = { feed: true, enabled: true };
    expect(clipUnavailable('ig', { ...feed, videoId: null, hasVideo: false })).toContain('没有正在播放、开着声音的视频');
    expect(clipUnavailable('ig', { ...feed, videoId: null, hasVideo: true })).toContain('这个视频录不了');
    expect(clipUnavailable('ig', { ...feed, videoId: null, hasVideo: true })).not.toContain('点开帖子');
    expect(clipUnavailable('ig', { ...feed, videoId: CODE, hasVideo: true })).toBeUndefined();
    expect(clipUnavailable('ig', { ...feed, enabled: false, videoId: CODE, hasVideo: true })).toContain('已在设置中关闭');
    const shot: ClipCaptureContext = { site: 'ig', feed: true, enabled: true, videoId: CODE, hasVideo: true, ad: false, drm: false, ready: true };
    expect(checkCapture(shot)).toBeUndefined();
    expect(checkCapture({ ...shot, hasVideo: false, videoId: null })).toContain('没有正在播放、开着声音的视频');
  });

  it('录制记录：短码与链接对得上才收，链接规范化；站点由后台定，不信记录自己写的', () => {
    const raw = { ...record, url: `https://www.instagram.com/reel/${CODE}/?igsh=sharerToken`, site: 'youtube' };
    expect(sanitizeClipRecord(raw, 'ig')).toEqual({ ...record, site: 'ig', url: `https://www.instagram.com/p/${CODE}/` });
    expect(sanitizeClipRecord({ ...raw, url: 'https://www.instagram.com/p/Dfch523M0ca/' }, 'ig')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: `https://evil.example/p/${CODE}/` }, 'ig')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: 'https://www.instagram.com/' }, 'ig')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: undefined }, 'ig')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, videoId: '../../etc' }, 'ig')).toBeNull();
    // 同样的记录从 X 页面、YouTube 页面送来：不收，或不带站点和链接
    expect(sanitizeClipRecord(raw, 'x')).toBeNull();
    expect(sanitizeClipRecord(raw)?.site).toBeUndefined();
    expect(sanitizeClipRecord(raw)?.url).toBeUndefined();
  });
  it('回到这条帖子：有链接用链接，没有时拼 /p/短码/', () => {
    expect(clipWatchUrl({ site: 'ig', videoId: CODE, url: `https://www.instagram.com/p/${CODE}/`, start: 5 })).toBe(`https://www.instagram.com/p/${CODE}/`);
    expect(clipWatchUrl({ site: 'ig', videoId: CODE, start: 5 })).toBe(`https://www.instagram.com/p/${CODE}/`);
  });
  it('后台：Instagram 的片段存进本地，带上站点和帖子链接', async () => {
    const ctx = { kv: memoryKV(), locker: memoryLocker() } as unknown as AppContext;
    const saved = await recordSavedClip(ctx, { ...record, url: `https://www.instagram.com/p/${CODE}/` }, 'ig');
    expect(saved).toMatchObject({ site: 'ig', videoId: CODE, url: `https://www.instagram.com/p/${CODE}/` });
    expect((await stores.clipLog.read(ctx.kv)).map((x) => x.id)).toEqual(['clip_ig']);
  });
});

describe('抖音精选页', () => {
  const ID = '7704250528896716072';
  const record = {
    id: 'clip_douyin',
    videoId: ID,
    title: '云汉AI创投 - 第13集：为什么要“搞死”黄仁勋？#AI创业 #黄仁勋',
    mode: 'free',
    start: 13,
    end: 43,
    durationSec: 30,
    bytes: 6_400_000,
    format: 'MP4（H.264 + AAC）',
    fileName: '云汉AI创投 - 第13集：为什么要“搞死”黄仁勋？#AI创业 #黄仁勋_00m13s-00m43s.mp4',
    burned: false,
    savedAt: 1_700_000_000_000,
  };

  it('判断站点：只认 www.douyin.com 本身', () => {
    expect(isDouyinPage('https://www.douyin.com/jingxuan')).toBe(true);
    expect(isDouyinPage('https://www.douyin.com.evil.example/jingxuan')).toBe(false);
    expect(isDouyinPage('https://douyin.com/jingxuan')).toBe(false);
    expect(isDouyinPage('https://www.tiktok.com/')).toBe(false);
  });
  it('网址（用户给的两种写法）：精选页和精选的类目页里打开的视频，ID 是 modal_id', () => {
    expect(parseDouyinUrl('https://www.douyin.com/jingxuan?modal_id=7704250528896716072')).toEqual({ id: ID, url: `https://www.douyin.com/jingxuan?modal_id=${ID}` });
    expect(parseDouyinUrl('https://www.douyin.com/jingxuan/travel?modal_id=7674075270181096710')).toEqual({
      id: '7674075270181096710',
      url: 'https://www.douyin.com/jingxuan/travel?modal_id=7674075270181096710',
    });
    expect(parseDouyinUrl('https://www.douyin.com/jingxuan/beauty?modal_id=7705721509050287842')?.id).toBe('7705721509050287842');
  });
  it('网址：规范链接只留路径和 modal_id，别的参数、结尾的斜杠去掉', () => {
    const canonical = { id: ID, url: `https://www.douyin.com/jingxuan/travel?modal_id=${ID}` };
    expect(parseDouyinUrl(`https://www.douyin.com/jingxuan/travel?foo=1&modal_id=${ID}&share_token=abc#x`)).toEqual(canonical);
    expect(parseDouyinUrl(`https://www.douyin.com/jingxuan/travel/?modal_id=${ID}`)).toEqual(canonical);
  });
  it('网址（2026-11-11 用户给的）：搜索结果页里打开的视频也认；规范链接是精选页的那种，搜索词和别的参数不进链接', () => {
    // 实测：/search/<搜索词>?modal_id= 从外面直接打开时抖音会丢掉 modal_id，回不到这条视频；/jingxuan?modal_id= 打得开
    const canonical = { id: '7697926023714737408', url: 'https://www.douyin.com/jingxuan?modal_id=7697926023714737408' };
    expect(parseDouyinUrl('https://www.douyin.com/search/大麦哥?aid=247fbcc3-958b-4916-96b4-a55c8b908665&modal_id=7697926023714737408&type=general')).toEqual(canonical);
    expect(parseDouyinUrl('https://www.douyin.com/search/%E5%A4%A7%E9%BA%A6%E5%93%A5?modal_id=7697926023714737408&type=video')).toEqual(canonical);
    expect(parseDouyinUrl('https://www.douyin.com/search/AI%20agent/?modal_id=7697926023714737408')).toEqual(canonical);
    expect(canonical.url).not.toContain('search');
  });
  it('网址（2026-11-11 用户给的第二种）：在站内搜索框里搜出来的，search 前面带着当时所在页面的路径，同样认', () => {
    // 实测：从精选页搜是 /jingxuan/search/<词>，从关注页搜是 /follow/search/<词>，从类目页、个人主页搜前面是两段；直接输网址才是 /search/<词>
    const canonical = { id: '7682374086533631283', url: 'https://www.douyin.com/jingxuan?modal_id=7682374086533631283' };
    expect(parseDouyinUrl('https://www.douyin.com/jingxuan/search/大麦哥?aid=4fe2f184-fc1c-4996-9f8f-d5da433a90af&modal_id=7682374086533631283&type=general')).toEqual(canonical);
    expect(parseDouyinUrl('https://www.douyin.com/follow/search/%E5%A4%A7%E9%BA%A6%E5%93%A5?aid=x&modal_id=7682374086533631283&type=video')).toEqual(canonical);
    expect(parseDouyinUrl('https://www.douyin.com/jingxuan/travel/search/AI?modal_id=7682374086533631283')).toEqual(canonical);
    expect(parseDouyinUrl('https://www.douyin.com/user/self/search/AI/?modal_id=7682374086533631283')).toEqual(canonical);
    expect(parseDouyinUrl('https://www.douyin.com/user/MS4wLjABAAAA/search/search?modal_id=7682374086533631283')).toEqual(canonical);
  });
  it('网址：没打开视频的精选页和搜索页、/video/、推荐、个人主页、伪造域名都不算', () => {
    for (const url of [
      'https://www.douyin.com/jingxuan',
      'https://www.douyin.com/jingxuan/travel',
      'https://www.douyin.com/jingxuan?modal_id=',
      'https://www.douyin.com/jingxuan?modal_id=abc123',
      'https://www.douyin.com/jingxuan?modal_id=123',
      `https://www.douyin.com/jingxuan/travel/more?modal_id=${ID}`,
      `https://www.douyin.com/jingxuanx?modal_id=${ID}`,
      `https://www.douyin.com/video/${ID}`,
      `https://www.douyin.com/?recommend=1&modal_id=${ID}`,
      `https://www.douyin.com/discover?modal_id=${ID}`,
      'https://www.douyin.com/search/AI',
      'https://www.douyin.com/search/AI?type=general',
      'https://www.douyin.com/search/AI?modal_id=abc&type=general',
      `https://www.douyin.com/search?modal_id=${ID}`,
      `https://www.douyin.com/search/?modal_id=${ID}`,
      `https://www.douyin.com/search/AI/more?modal_id=${ID}`,
      `https://www.douyin.com/searchx/AI?modal_id=${ID}`,
      'https://www.douyin.com/jingxuan/search/AI?type=general',
      `https://www.douyin.com/jingxuan/search?modal_id=${ID}`,
      `https://www.douyin.com/jingxuan/search/?modal_id=${ID}`,
      `https://www.douyin.com/jingxuan/searchx/AI?modal_id=${ID}`,
      `https://www.douyin.com/jingxuan/search/AI/more?modal_id=${ID}`,
      `https://www.douyin.com/a/b/c/d/search/AI?modal_id=${ID}`,
      `https://www.douyin.com.evil.example/jingxuan/search/AI?modal_id=${ID}`,
      `https://www.douyin.com.evil.example/search/AI?modal_id=${ID}`,
      `https://www.douyin.com/user/MS4wLjABAAAA?modal_id=${ID}`,
      `https://www.douyin.com.evil.example/jingxuan?modal_id=${ID}`,
      `https://www.douyin.com@evil.example/jingxuan?modal_id=${ID}`,
      `http://www.douyin.com/jingxuan?modal_id=${ID}`,
      `https://x.com/jingxuan?modal_id=${ID}`,
      'not a url',
    ]) {
      expect(parseDouyinUrl(url)).toBeUndefined();
    }
  });

  it('标题：作者 - 描述（话题保留）；页面标题不用——划到下一条时它不更新', () => {
    expect(feedPostTitle('云汉AI创投', '第13集：为什么要“搞死”黄仁勋？#AI创业 #黄仁勋')).toBe(record.title);
    expect(feedPostTitle('云汉AI创投', '')).toBe('云汉AI创投');
    expect(titleFromDocumentTitle('为什么要“搞死”黄仁勋？#AI创业 #黄仁勋 #AI #人工智能 #融资 - 抖音', 'douyin')).toBe('');
  });
  it('文件名：作者 - 描述_起点-终点；没有标题时用 douyin-视频ID', () => {
    expect(clipFileName(record.title, ID, 13.2, 43.7, 'mp4', 'douyin')).toBe(record.fileName);
    expect(clipFileName(undefined, ID, 13, 43, 'webm', 'douyin')).toBe(`douyin-${ID}_00m13s-00m43s.webm`);
    expect(captureFileName(undefined, ID, 1, 2, 'douyin')).toBe(`douyin-${ID}_00-00-01-000_original_00002.png`);
  });

  it('不能录的原因：没在精选页或搜索结果里打开视频 / 这条视频的画面还没出来', () => {
    expect(clipUnavailable('douyin', { enabled: true, videoId: null, hasVideo: false })).toContain('没有点开的抖音视频');
    expect(clipUnavailable('douyin', { enabled: true, videoId: null, hasVideo: false })).toContain('搜索结果');
    expect(clipUnavailable('douyin', { enabled: true, videoId: ID, hasVideo: false })).toContain('没找到这条视频的画面');
    expect(clipUnavailable('douyin', { enabled: true, videoId: ID, hasVideo: true })).toBeUndefined();
    expect(clipUnavailable('douyin', { enabled: false, videoId: ID, hasVideo: true })).toContain('已在设置中关闭');
    const shot: ClipCaptureContext = { site: 'douyin', enabled: true, videoId: ID, hasVideo: true, ad: false, drm: false, ready: true };
    expect(checkCapture(shot)).toBeUndefined();
    expect(checkCapture({ ...shot, videoId: null })).toContain('没有点开的抖音视频');
    expect(checkCapture({ ...shot, ready: false })).toContain('画面还没准备好');
  });
  it('划到下一条（网址里的 modal_id 变了）：这一段结束；放到结尾报"播完"：这一段结束', () => {
    const control: ClipControl = { mode: 'free', videoId: ID, recordedSec: 6, bytes: 1000, maxSec: 600, maxBytes: 1e9, userPaused: false };
    const sample: ClipSample = { videoId: ID, currentTime: 20, paused: false, ended: false, seeking: false, ready: true, ad: false, visible: true };
    expect(decideClip(control, sample)).toEqual({ kind: 'record' });
    expect(decideClip(control, { ...sample, videoId: '7706025941717672121' })).toEqual({ kind: 'stop', reason: 'video-changed' });
    expect(decideClip(control, { ...sample, videoId: null })).toEqual({ kind: 'stop', reason: 'video-changed' });
    expect(decideClip(control, { ...sample, currentTime: 254.77, paused: true, ended: true })).toEqual({ kind: 'stop', reason: 'ended' });
  });

  it('录制记录：视频 ID 与链接对得上才收，链接规范化；站点由后台定，不信记录自己写的', () => {
    const raw = { ...record, url: `https://www.douyin.com/jingxuan/travel?modal_id=${ID}&share_token=abc`, site: 'youtube' };
    expect(sanitizeClipRecord(raw, 'douyin')).toEqual({ ...record, site: 'douyin', url: `https://www.douyin.com/jingxuan/travel?modal_id=${ID}` });
    expect(sanitizeClipRecord({ ...raw, url: 'https://www.douyin.com/jingxuan?modal_id=7706025941717672121' }, 'douyin')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: `https://evil.example/jingxuan?modal_id=${ID}` }, 'douyin')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: 'https://www.douyin.com/jingxuan' }, 'douyin')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: `https://www.douyin.com/video/${ID}` }, 'douyin')).toBeNull();
    // 在搜索结果里录的：记成精选页的链接（搜索页的网址回不到这条视频），搜索词不留；ID 对不上照样不收
    expect(sanitizeClipRecord({ ...raw, url: `https://www.douyin.com/search/%E5%A4%A7%E9%BA%A6%E5%93%A5?modal_id=${ID}&type=general` }, 'douyin')).toEqual({ ...record, site: 'douyin', url: `https://www.douyin.com/jingxuan?modal_id=${ID}` });
    expect(sanitizeClipRecord({ ...raw, url: 'https://www.douyin.com/search/AI?modal_id=7706025941717672121&type=general' }, 'douyin')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: `https://www.douyin.com/jingxuan/search/%E5%A4%A7%E9%BA%A6%E5%93%A5?aid=x&modal_id=${ID}&type=general` }, 'douyin')).toEqual({ ...record, site: 'douyin', url: `https://www.douyin.com/jingxuan?modal_id=${ID}` });
    expect(sanitizeClipRecord({ ...raw, url: undefined }, 'douyin')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, videoId: '../../etc' }, 'douyin')).toBeNull();
    // 同样的记录从 Instagram 页面、YouTube 页面送来：不收，或不带站点和链接
    expect(sanitizeClipRecord(raw, 'ig')).toBeNull();
    expect(sanitizeClipRecord(raw)?.site).toBeUndefined();
    expect(sanitizeClipRecord(raw)?.url).toBeUndefined();
  });
  it('回到这条视频：有链接用链接，没有时拼精选页的 ?modal_id=', () => {
    expect(clipWatchUrl({ site: 'douyin', videoId: ID, url: `https://www.douyin.com/jingxuan/travel?modal_id=${ID}`, start: 5 })).toBe(`https://www.douyin.com/jingxuan/travel?modal_id=${ID}`);
    expect(clipWatchUrl({ site: 'douyin', videoId: ID, start: 5 })).toBe(`https://www.douyin.com/jingxuan?modal_id=${ID}`);
  });
  it('后台：抖音的片段存进本地，带上站点和视频链接', async () => {
    const ctx = { kv: memoryKV(), locker: memoryLocker() } as unknown as AppContext;
    const saved = await recordSavedClip(ctx, { ...record, url: `https://www.douyin.com/jingxuan?modal_id=${ID}` }, 'douyin');
    expect(saved).toMatchObject({ site: 'douyin', videoId: ID, url: `https://www.douyin.com/jingxuan?modal_id=${ID}` });
    expect((await stores.clipLog.read(ctx.kv)).map((x) => x.id)).toEqual(['clip_douyin']);
  });
});

describe('酷播播放页', () => {
  const MOVIE = '8aZsQlwuJ1E';
  const SHOW = 'e2rCXFzJUz2';
  const EPISODE = 'lIM07A3d3g8';
  const record = {
    id: 'clip_kubb',
    videoId: `${SHOW}.${EPISODE}`,
    title: '玉簟秋-02',
    mode: 'free',
    start: 107,
    end: 127,
    durationSec: 20,
    bytes: 2_400_000,
    format: 'MP4（H.264 + AAC）',
    fileName: '玉簟秋-02_01m47s-02m07s.mp4',
    burned: false,
    savedAt: 1_700_000_000_000,
  };

  it('页面标题（2026-11-10 真实页面的写法）→ 片名；剧集带集数', () => {
    expect(titleFromDocumentTitle('八仙！-免费在线观看-酷播', 'kubb')).toBe('八仙！');
    expect(titleFromDocumentTitle('玉簟秋-24-免费在线观看-酷播', 'kubb')).toBe('玉簟秋-24');
    expect(titleFromDocumentTitle('(2) 玉簟秋-02-免费在线观看-酷播', 'kubb')).toBe('玉簟秋-02');
    // 片名里自己带连字符
    expect(titleFromDocumentTitle('X-Men-免费在线观看-酷播', 'kubb')).toBe('X-Men');
  });
  it('首页的标题不当片名；认不出的写法原样用', () => {
    expect(titleFromDocumentTitle('酷播-海量高清视频免费在线观看', 'kubb')).toBe('');
    expect(titleFromDocumentTitle('酷播', 'kubb')).toBe('');
    expect(titleFromDocumentTitle('八仙！ | 酷播', 'kubb')).toBe('八仙！ | 酷播');
  });
  it('文件名：片名_起点-终点；没有标题时用 kubb-影片ID', () => {
    expect(clipFileName('八仙！', MOVIE, 5.2, 15.7, 'mp4', 'kubb')).toBe('八仙！_00m05s-00m15s.mp4');
    expect(clipFileName('玉簟秋-02', `${SHOW}.${EPISODE}`, 107, 3725, 'mp4', 'kubb')).toBe('玉簟秋-02_01m47s-1h02m05s.mp4');
    expect(clipFileName(undefined, `${SHOW}.${EPISODE}`, 5, 15, 'webm', 'kubb')).toBe(`kubb-${SHOW}.${EPISODE}_00m05s-00m15s.webm`);
    expect(captureFileName('八仙！', MOVIE, 30.804, 12, 'kubb')).toBe('八仙！_00-00-30-804_original_00012.png');
  });

  it('网址：/play/影片ID；换集带 ?id=分集ID，算另一个视频；别的参数去掉', () => {
    expect(parseKubbPlayUrl(`https://www.kubb.tv/play/${MOVIE}`)).toEqual({ id: MOVIE, url: `https://www.kubb.tv/play/${MOVIE}` });
    expect(parseKubbPlayUrl(`https://www.kubb.tv/play/${SHOW}?id=${EPISODE}`)).toEqual({ id: `${SHOW}.${EPISODE}`, url: `https://www.kubb.tv/play/${SHOW}?id=${EPISODE}` });
    expect(parseKubbPlayUrl(`https://www.kubb.tv/play/${SHOW}?from=share&id=${EPISODE}&u=someone#t=30`)?.url).toBe(`https://www.kubb.tv/play/${SHOW}?id=${EPISODE}`);
    expect(parseKubbPlayUrl(`https://www.kubb.tv/play/${MOVIE}/`)?.id).toBe(MOVIE);
    // 分集 ID 写得不像 ID：当没有，不带进链接
    expect(parseKubbPlayUrl(`https://www.kubb.tv/play/${SHOW}?id=../../x`)).toEqual({ id: SHOW, url: `https://www.kubb.tv/play/${SHOW}` });
    // 12 位的 ID 也有（当天首页上 11 位、12 位都见到了）
    expect(parseKubbPlayUrl('https://www.kubb.tv/play/abcDEF123456')?.id).toBe('abcDEF123456');
  });
  it('网址：首页、榜单、短视频页、伪造域名都不算播放页', () => {
    for (const url of [
      'https://www.kubb.tv/',
      'https://www.kubb.tv/list/drama',
      'https://www.kubb.tv/play/',
      `https://www.kubb.tv/play/${MOVIE}/extra`,
      `https://www.kubb.tv/watch?v=${MOVIE}`,
      `https://www.kubb.tv/space/${MOVIE}`,
      `https://kubb.tv/play/${MOVIE}`,
      `https://www.kubb.tv.evil.example/play/${MOVIE}`,
      `https://www.kubb.tv@evil.example/play/${MOVIE}`,
      `http://www.kubb.tv/play/${MOVIE}`,
      `https://www.youtube.com/play/${MOVIE}`,
      'not a url',
    ]) {
      expect(parseKubbPlayUrl(url)).toBeUndefined();
    }
  });
  it('判断站点：只认 www.kubb.tv 本身', () => {
    expect(isKubbPage('https://www.kubb.tv/')).toBe(true);
    expect(isKubbPage(`https://www.kubb.tv/play/${MOVIE}`)).toBe(true);
    expect(isKubbPage('https://www.kubb.tv.evil.example/')).toBe(false);
    expect(isKubbPage('https://x.com/home')).toBe(false);
    expect(isXPage(`https://www.kubb.tv/play/${MOVIE}`)).toBe(false);
  });

  it('片头广告（实测）：播放器里放的不是 blob: 流、又很短；正片、时长未知、长视频都不算', () => {
    // 2026-11-10 实测：20 秒的 VIP 宣传片，从别的域名直接给地址
    expect(isKubbAd('https://s1-a1.global-cdn.me/vod/70E1952268-10161.mp4', 20.02)).toBe(true);
    expect(isKubbAd('https://s1-a1.global-cdn.me/vod/x.mp4', CLIPS.kubbAdMaxSec)).toBe(true);
    // 正片：同源的 blob: 流（电影 8596 秒、剧集 2871 秒）
    expect(isKubbAd('blob:https://www.kubb.tv/4bd02587-f0a0-4180-8c3d-794a29649e3a', 8596.48)).toBe(false);
    expect(isKubbAd('blob:https://www.kubb.tv/f8daa22a-f47d-488d-a63e-63f5cc1119bd', 20)).toBe(false);
    // 宁可漏判：时长还不知道、直接给地址的长视频、还没有片源
    expect(isKubbAd('https://s1-a1.global-cdn.me/vod/x.mp4', NaN)).toBe(false);
    expect(isKubbAd('https://s1-a1.global-cdn.me/vod/x.mp4', Infinity)).toBe(false);
    expect(isKubbAd('https://s1-a1.global-cdn.me/vod/long.mp4', CLIPS.kubbAdMaxSec + 1)).toBe(false);
    expect(isKubbAd('', 20)).toBe(false);
  });

  it('不能录的原因用人话说：不是播放页 / 没找到视频', () => {
    expect(clipUnavailable('kubb', { enabled: true, videoId: null, hasVideo: false })).toContain('不是播放页');
    expect(clipUnavailable('kubb', { enabled: true, videoId: MOVIE, hasVideo: false })).toContain('没找到播放器里的视频');
    expect(clipUnavailable('kubb', { enabled: true, videoId: MOVIE, hasVideo: true })).toBeUndefined();
    expect(clipUnavailable('kubb', { enabled: false, videoId: MOVIE, hasVideo: true })).toContain('已在设置中关闭');
  });
  it('Capture：播放页能截；广告、受保护、画面没准备好、不是播放页时说明原因', () => {
    const ctx: ClipCaptureContext = { site: 'kubb', enabled: true, videoId: MOVIE, hasVideo: true, ad: false, drm: false, ready: true };
    expect(checkCapture(ctx)).toBeUndefined();
    expect(checkCapture({ ...ctx, ad: true })).toContain('广告');
    expect(checkCapture({ ...ctx, drm: true })).toContain('DRM');
    expect(checkCapture({ ...ctx, ready: false })).toContain('画面还没准备好');
    expect(checkCapture({ ...ctx, videoId: null })).toContain('不是播放页');
  });

  it('录制记录：ID 与链接对得上才收，链接规范化；站点由后台定，不信记录自己写的', () => {
    const url = `https://www.kubb.tv/play/${SHOW}?id=${EPISODE}`;
    const raw = { ...record, url: `${url}&from=share`, site: 'youtube' };
    expect(sanitizeClipRecord(raw, 'kubb')).toEqual({ ...record, site: 'kubb', url });
    // 电影：没有分集
    expect(sanitizeClipRecord({ ...raw, videoId: MOVIE, url: `https://www.kubb.tv/play/${MOVIE}` }, 'kubb')).toMatchObject({ site: 'kubb', videoId: MOVIE, url: `https://www.kubb.tv/play/${MOVIE}` });
    // 对不上：别的影片、少了分集、别的域名、不是播放页、没有链接、ID 不是字符串
    expect(sanitizeClipRecord({ ...raw, url: `https://www.kubb.tv/play/${MOVIE}?id=${EPISODE}` }, 'kubb')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: `https://www.kubb.tv/play/${SHOW}` }, 'kubb')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: `https://evil.example/play/${SHOW}?id=${EPISODE}` }, 'kubb')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: 'https://www.kubb.tv/' }, 'kubb')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: undefined }, 'kubb')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, videoId: 12345 }, 'kubb')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, videoId: '../../etc' }, 'kubb')).toBeNull();
    // 同样的记录从 X 页面、YouTube 页面送来：都不收成酷播的
    expect(sanitizeClipRecord(raw, 'x')).toBeNull();
    expect(sanitizeClipRecord(raw)).toBeNull();
  });
  it('回到这部影片（这一集）：有链接用链接，没有时按 ID 拼', () => {
    expect(clipWatchUrl({ site: 'kubb', videoId: MOVIE, url: `https://www.kubb.tv/play/${MOVIE}`, start: 5 })).toBe(`https://www.kubb.tv/play/${MOVIE}`);
    expect(clipWatchUrl({ site: 'kubb', videoId: MOVIE, start: 5 })).toBe(`https://www.kubb.tv/play/${MOVIE}`);
    expect(clipWatchUrl({ site: 'kubb', videoId: `${SHOW}.${EPISODE}`, start: 5 })).toBe(`https://www.kubb.tv/play/${SHOW}?id=${EPISODE}`);
  });
  it('后台：酷播的片段存进本地，带上站点和播放页链接', async () => {
    const ctx = { kv: memoryKV(), locker: memoryLocker() } as unknown as AppContext;
    const url = `https://www.kubb.tv/play/${SHOW}?id=${EPISODE}`;
    const saved = await recordSavedClip(ctx, { ...record, url }, 'kubb');
    expect(saved).toMatchObject({ site: 'kubb', videoId: `${SHOW}.${EPISODE}`, url });
    expect((await stores.clipLog.read(ctx.kv)).map((x) => x.id)).toEqual(['clip_kubb']);
  });
});

describe('B 站（www.bilibili.com）', () => {
  const BV = 'BV1Kb411W75N';
  const record = {
    id: 'clip_bili',
    videoId: 'ep733317',
    title: '凡人修仙传第2集',
    mode: 'free',
    start: 118,
    end: 148,
    durationSec: 30,
    bytes: 4_200_000,
    format: 'MP4（H.264 + AAC）',
    fileName: '凡人修仙传第2集_01m58s-02m28s.mp4',
    burned: false,
    savedAt: 1_700_000_000_000,
  };

  it('判断站点：只认 www.bilibili.com 本身；直播、搜索、空间是别的域名', () => {
    expect(isBiliPage('https://www.bilibili.com/')).toBe(true);
    expect(isBiliPage('https://www.bilibili.com/bangumi/play/ss28747?spm_id_from=333.1391.0.0')).toBe(true);
    expect(isBiliPage('https://live.bilibili.com/22')).toBe(false);
    expect(isBiliPage('https://search.bilibili.com/all?keyword=x')).toBe(false);
    expect(isBiliPage('https://space.bilibili.com/2')).toBe(false);
    expect(isBiliPage('https://bilibili.com/video/BV1Kb411W75N')).toBe(false);
    expect(isBiliPage('https://www.bilibili.com.evil.example/video/BV1Kb411W75N')).toBe(false);
    expect(isXPage('https://www.bilibili.com/')).toBe(false);
  });

  it('番剧影视（用户举的例子）：整季的链接 ID 是 ss 号，一集的链接 ID 是 ep 号；来源参数去掉', () => {
    expect(parseBiliUrl('https://www.bilibili.com/bangumi/play/ss28747?spm_id_from=333.1391.0.0')).toEqual({ id: 'ss28747', url: 'https://www.bilibili.com/bangumi/play/ss28747', kind: 'bangumi' });
    // 2026-11-11 实测：换集后网址是 /bangumi/play/ep733317?from_spmid=666.25.episode.0
    expect(parseBiliUrl('https://www.bilibili.com/bangumi/play/ep733317?from_spmid=666.25.episode.0')).toEqual({ id: 'ep733317', url: 'https://www.bilibili.com/bangumi/play/ep733317', kind: 'bangumi' });
    expect(parseBiliUrl('https://www.bilibili.com/bangumi/play/ep733317/')?.id).toBe('ep733317');
  });
  it('普通视频：ID 是 BV 号（老链接用 av 号）；分 P 带上第几 P，第 1 P 不带', () => {
    expect(parseBiliUrl(`https://www.bilibili.com/video/${BV}/`)).toEqual({ id: BV, url: `https://www.bilibili.com/video/${BV}/`, kind: 'video' });
    expect(parseBiliUrl(`https://www.bilibili.com/video/${BV}`)?.url).toBe(`https://www.bilibili.com/video/${BV}/`);
    // 实测：换到第 5 P 后是 /video/<BV号>/?p=5&spm_id_from=333.788.videopod.episodes
    expect(parseBiliUrl(`https://www.bilibili.com/video/${BV}/?p=5&spm_id_from=333.788.videopod.episodes`)).toEqual({ id: `${BV}.p5`, url: `https://www.bilibili.com/video/${BV}/?p=5`, kind: 'video' });
    expect(parseBiliUrl(`https://www.bilibili.com/video/${BV}?p=1`)?.id).toBe(BV);
    // p 写得不像页码：当没有
    for (const p of ['0', '-2', '1.5', 'abc', '12345', '']) expect(parseBiliUrl(`https://www.bilibili.com/video/${BV}?p=${p}`)).toEqual({ id: BV, url: `https://www.bilibili.com/video/${BV}/`, kind: 'video' });
    expect(parseBiliUrl('https://www.bilibili.com/video/av170001/?vd_source=abcdef')).toEqual({ id: 'av170001', url: 'https://www.bilibili.com/video/av170001/', kind: 'video' });
    // 实测：自动连播到下一个视频时网址换成新的 BV 号，带着来源和 trackid
    expect(parseBiliUrl('https://www.bilibili.com/video/BV1Psad6jEfR?spm_id_from=333.788.player.player_end_recommend_autoplay&trackid=web_related_0.router')?.id).toBe('BV1Psad6jEfR');
  });
  it('海外网络下网址开头多一段语言（/zh-Hans/…，实测）：去掉，ID 和链接与不带时一样', () => {
    expect(parseBiliUrl('https://www.bilibili.com/zh-Hans/bangumi/play/ep733317?from_spmid=666.25.episode.0')).toEqual(parseBiliUrl('https://www.bilibili.com/bangumi/play/ep733317'));
    expect(parseBiliUrl(`https://www.bilibili.com/zh-Hans/video/${BV}/?p=3`)).toEqual({ id: `${BV}.p3`, url: `https://www.bilibili.com/video/${BV}/?p=3`, kind: 'video' });
    expect(parseBiliUrl('https://www.bilibili.com/zh-Hant/video/av170001/')?.id).toBe('av170001');
    expect(parseBiliUrl('https://www.bilibili.com/zh-Hans')).toEqual({ id: 'home', url: 'https://www.bilibili.com/', kind: 'page' });
    // 只有两个字母的一段是真的路径（/tv/ 是电视剧频道），不当语言去掉
    expect(parseBiliUrl('https://www.bilibili.com/tv/')?.id).toBe('tv');
    // 浏览器语言是英文时是 /en/…（2026-11-25 在英文的 Firefox 上实测）：后面跟着视频页、播放列表、番剧这些路径时当语言去掉
    expect(parseBiliUrl(`https://www.bilibili.com/en/video/${BV}/`)).toEqual({ id: BV, url: `https://www.bilibili.com/video/${BV}/`, kind: 'video' });
    expect(parseBiliUrl(`https://www.bilibili.com/en/list/43764108?sort_field=pubtime&oid=1&bvid=${BV}`)).toEqual({ id: BV, url: `https://www.bilibili.com/video/${BV}/`, kind: 'video' });
    expect(parseBiliUrl('https://www.bilibili.com/en/bangumi/play/ep733317')).toEqual(parseBiliUrl('https://www.bilibili.com/bangumi/play/ep733317'));
    expect(parseBiliUrl('https://www.bilibili.com/tv/video')).toEqual({ id: 'tv-video', url: 'https://www.bilibili.com/tv/video', kind: 'page' });
  });
  it('课程：ID 前面加 cheese-（和番剧的 ep 号是两套）', () => {
    expect(parseBiliUrl('https://www.bilibili.com/cheese/play/ss61')).toEqual({ id: 'cheese-ss61', url: 'https://www.bilibili.com/cheese/play/ss61', kind: 'cheese' });
    expect(parseBiliUrl('https://www.bilibili.com/cheese/play/ep1234?csource=common')).toEqual({ id: 'cheese-ep1234', url: 'https://www.bilibili.com/cheese/play/ep1234', kind: 'cheese' });
  });
  it('播放列表、活动页里选了某个视频（网址带 ?bvid=）：ID 是这个 BV 号，链接写成视频页，列表的编号不进链接', () => {
    // 实测：打开 /list/2 后网址变成 /list/2?oid=116908221270151&bvid=BV1ujNV6qEXg
    expect(parseBiliUrl('https://www.bilibili.com/list/2?oid=116908221270151&bvid=BV1ujNV6qEXg')).toEqual({ id: 'BV1ujNV6qEXg', url: 'https://www.bilibili.com/video/BV1ujNV6qEXg/', kind: 'video' });
    const later = parseBiliUrl('https://www.bilibili.com/list/watchlater?oid=1&bvid=BV1ujNV6qEXg&p=2');
    expect(later).toEqual({ id: 'BV1ujNV6qEXg.p2', url: 'https://www.bilibili.com/video/BV1ujNV6qEXg/?p=2', kind: 'video' });
    expect(later?.url).not.toContain('watchlater');
    expect(parseBiliUrl('https://www.bilibili.com/list/ml123456?oid=1&bvid=BV1ujNV6qEXg')?.url).not.toContain('ml123456');
    expect(parseBiliUrl('https://www.bilibili.com/festival/2022bnj?bvid=BV1ujNV6qEXg')?.id).toBe('BV1ujNV6qEXg');
    // bvid 写得不像 BV 号：不认，当成网址里认不出视频的页面
    expect(parseBiliUrl('https://www.bilibili.com/list/2?bvid=../../x')).toEqual({ id: 'list-2', url: 'https://www.bilibili.com/list/2', kind: 'page' });
    expect(parseBiliUrl('https://www.bilibili.com/list/watchlater?oid=&bvid=')?.kind).toBe('page');
  });
  it('别的页面（活动页刚打开、首页、热门）：网址里认不出是哪个视频，ID 用路径拼，有没有视频由录制脚本看播放器', () => {
    expect(parseBiliUrl('https://www.bilibili.com/festival/2022bnj')).toEqual({ id: 'festival-2022bnj', url: 'https://www.bilibili.com/festival/2022bnj', kind: 'page' });
    expect(parseBiliUrl('https://www.bilibili.com/')).toEqual({ id: 'home', url: 'https://www.bilibili.com/', kind: 'page' });
    expect(parseBiliUrl('https://www.bilibili.com/v/popular/all/?x=1#top')).toEqual({ id: 'v-popular-all', url: 'https://www.bilibili.com/v/popular/all', kind: 'page' });
    // 认不出的视频页写法、路径里的怪字符：不报错，按路径拼，长度有上限
    expect(parseBiliUrl('https://www.bilibili.com/video/BVshort')).toEqual({ id: 'video-BVshort', url: 'https://www.bilibili.com/video/BVshort', kind: 'page' });
    expect(parseBiliUrl('https://www.bilibili.com/bangumi/play/md28229233')?.kind).toBe('page');
    expect(parseBiliUrl('https://www.bilibili.com/blackboard/%E6%B4%BB%E5%8A%A8.html')?.id).toBe('blackboard-_E6_B4_BB_E5_8A_A8.html');
    expect(parseBiliUrl(`https://www.bilibili.com/${'a'.repeat(200)}`)?.id).toHaveLength(60);
  });
  it('不是 B 站的网址不认', () => {
    for (const url of [
      'https://live.bilibili.com/22',
      `https://bilibili.com/video/${BV}`,
      `https://m.bilibili.com/video/${BV}`,
      `https://www.bilibili.com.evil.example/video/${BV}`,
      `https://www.bilibili.com@evil.example/video/${BV}`,
      `http://www.bilibili.com/video/${BV}`,
      `https://www.youtube.com/video/${BV}`,
      'not a url',
    ]) {
      expect(parseBiliUrl(url)).toBeUndefined();
    }
  });

  it('页面标题（2026-11-11 真实页面的写法）→ 视频标题', () => {
    // 普通视频、分 P（标题是这一 P 的名字）、课程
    expect(titleFromDocumentTitle('每 天 亿 遍 🔥 防 止 早 恋！_哔哩哔哩_bilibili', 'bilibili')).toBe('每 天 亿 遍 🔥 防 止 早 恋！');
    expect(titleFromDocumentTitle('002.尚硅谷_编程入门-资料文件结构2_哔哩哔哩_bilibili', 'bilibili')).toBe('002.尚硅谷_编程入门-资料文件结构2');
    expect(titleFromDocumentTitle('【初级精讲】唐盾：0-N4日语精讲_哔哩哔哩_bilibili', 'bilibili')).toBe('【初级精讲】唐盾：0-N4日语精讲');
    // 番剧影视：整季的链接不带集数，一集的链接带
    expect(titleFromDocumentTitle('凡人修仙传-国创-高清独家在线观看-bilibili-哔哩哔哩', 'bilibili')).toBe('凡人修仙传');
    expect(titleFromDocumentTitle('凡人修仙传第2集-国创-高清独家在线观看-bilibili-哔哩哔哩', 'bilibili')).toBe('凡人修仙传第2集');
    expect(titleFromDocumentTitle('工作细胞-番剧-全集-高清独家在线观看-bilibili-哔哩哔哩', 'bilibili')).toBe('工作细胞');
    expect(titleFromDocumentTitle('名侦探柯南-番剧-高清正版在线观看-bilibili-哔哩哔哩', 'bilibili')).toBe('名侦探柯南');
    expect(titleFromDocumentTitle('让子弹飞-电影-高清独家在线观看-bilibili-哔哩哔哩', 'bilibili')).toBe('让子弹飞');
    // 播放列表：标题-创建者-列表名
    expect(titleFromDocumentTitle('帮不帮？-碧诗-碧诗-哔哩哔哩视频', 'bilibili')).toBe('帮不帮？');
    // 活动页：标题就是活动名
    expect(titleFromDocumentTitle('2022拜年纪', 'bilibili')).toBe('2022拜年纪');
  });
  it('页面标题：片名里自己带连字符或类型名时不切错；认不出的类型只去掉站名；出错页不当标题', () => {
    expect(titleFromDocumentTitle('Re-Zero-番剧-全集-高清独家在线观看-bilibili-哔哩哔哩', 'bilibili')).toBe('Re-Zero');
    expect(titleFromDocumentTitle('我的-电影-梦-电影-高清独家在线观看-bilibili-哔哩哔哩', 'bilibili')).toBe('我的-电影-梦');
    expect(titleFromDocumentTitle('某部片子-新类型-高清在线观看-bilibili-哔哩哔哩', 'bilibili')).toBe('某部片子-新类型-高清在线观看');
    expect(titleFromDocumentTitle('A-B_哔哩哔哩_bilibili', 'bilibili')).toBe('A-B');
    expect(titleFromDocumentTitle('只有标题-哔哩哔哩视频', 'bilibili')).toBe('只有标题');
    expect(titleFromDocumentTitle('出错啦! - bilibili.com', 'bilibili')).toBe('');
    // 同一个标题按 YouTube 的规则不动：各站的规则不串
    expect(titleFromDocumentTitle('让子弹飞-电影-高清独家在线观看-bilibili-哔哩哔哩')).toBe('让子弹飞-电影-高清独家在线观看-bilibili-哔哩哔哩');
  });
  it('文件名：标题_起点-终点；没有标题时用 bilibili-ID', () => {
    expect(clipFileName('凡人修仙传第2集', 'ep733317', 118, 148, 'mp4', 'bilibili')).toBe('凡人修仙传第2集_01m58s-02m28s.mp4');
    expect(clipFileName(undefined, `${BV}.p5`, 5, 15, 'webm', 'bilibili')).toBe(`bilibili-${BV}.p5_00m05s-00m15s.webm`);
    expect(captureFileName('让子弹飞', 'ss12548', 30.804, 12, 'bilibili')).toBe('让子弹飞_00-00-30-804_original_00012.png');
  });

  it('不能录的原因用人话说：页面上没有播放器 / 没找到视频', () => {
    expect(clipUnavailable('bilibili', { enabled: true, videoId: null, hasVideo: false })).toContain('没有 B 站的播放器');
    expect(clipUnavailable('bilibili', { enabled: true, videoId: 'ss28747', hasVideo: false })).toContain('没找到播放器里的视频');
    expect(clipUnavailable('bilibili', { enabled: true, videoId: 'ss28747', hasVideo: true })).toBeUndefined();
    expect(clipUnavailable('bilibili', { enabled: false, videoId: 'ss28747', hasVideo: true })).toContain('已在设置中关闭');
  });
  it('Capture：有播放器就能截；受保护、画面没准备好、没有播放器时说明原因', () => {
    const ctx: ClipCaptureContext = { site: 'bilibili', enabled: true, videoId: 'ep733317', hasVideo: true, ad: false, drm: false, ready: true };
    expect(checkCapture(ctx)).toBeUndefined();
    expect(checkCapture({ ...ctx, drm: true })).toContain('DRM');
    expect(checkCapture({ ...ctx, ready: false })).toContain('画面还没准备好');
    expect(checkCapture({ ...ctx, videoId: null })).toContain('没有 B 站的播放器');
  });
  it('换一集、换一 P、连播到下一个视频（网址里的 ID 变了）：这一段结束；放完也结束', () => {
    const control: ClipControl = { mode: 'free', videoId: 'ep733317', recordedSec: 10, bytes: 1000, maxSec: 600, maxBytes: CLIPS.maxBytes, userPaused: false };
    const sample: ClipSample = { videoId: 'ep733317', currentTime: 128, paused: false, ended: false, seeking: false, ready: true, ad: false, visible: true, duration: 1076 };
    expect(decideClip(control, sample)).toEqual({ kind: 'record' });
    expect(decideClip(control, { ...sample, videoId: 'ep733318' })).toEqual({ kind: 'stop', reason: 'video-changed' });
    expect(decideClip({ ...control, videoId: `${BV}.p3` }, { ...sample, videoId: `${BV}.p5` })).toEqual({ kind: 'stop', reason: 'video-changed' });
    expect(decideClip(control, { ...sample, ended: true, paused: true })).toEqual({ kind: 'stop', reason: 'ended' });
  });

  it('录制记录：ID 与链接对得上才收，链接规范化；站点由后台定，不信记录自己写的', () => {
    const url = 'https://www.bilibili.com/bangumi/play/ep733317';
    const raw = { ...record, url: `https://www.bilibili.com/zh-Hans/bangumi/play/ep733317?from_spmid=666.25.episode.0`, site: 'youtube' };
    expect(sanitizeClipRecord(raw, 'bilibili')).toEqual({ ...record, site: 'bilibili', url });
    // 分 P 的视频；在播放列表里录的记成视频页的链接
    expect(sanitizeClipRecord({ ...raw, videoId: `${BV}.p5`, url: `https://www.bilibili.com/video/${BV}/?p=5&spm_id_from=x` }, 'bilibili')).toMatchObject({ videoId: `${BV}.p5`, url: `https://www.bilibili.com/video/${BV}/?p=5` });
    expect(sanitizeClipRecord({ ...raw, videoId: 'BV1ujNV6qEXg', url: 'https://www.bilibili.com/list/watchlater?oid=1&bvid=BV1ujNV6qEXg' }, 'bilibili')).toMatchObject({ videoId: 'BV1ujNV6qEXg', url: 'https://www.bilibili.com/video/BV1ujNV6qEXg/' });
    // 活动页（网址里认不出视频）
    expect(sanitizeClipRecord({ ...raw, videoId: 'festival-2022bnj', url: 'https://www.bilibili.com/festival/2022bnj' }, 'bilibili')).toMatchObject({ videoId: 'festival-2022bnj', url: 'https://www.bilibili.com/festival/2022bnj' });
    // 对不上：别的集、少了第几 P、别的域名、没有链接、ID 不是字符串
    expect(sanitizeClipRecord({ ...raw, url: 'https://www.bilibili.com/bangumi/play/ep733318' }, 'bilibili')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, videoId: `${BV}.p5`, url: `https://www.bilibili.com/video/${BV}/` }, 'bilibili')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: 'https://evil.example/bangumi/play/ep733317' }, 'bilibili')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: 'https://live.bilibili.com/bangumi/play/ep733317' }, 'bilibili')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: undefined }, 'bilibili')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, videoId: 733317 }, 'bilibili')).toBeNull();
    // 同样的记录从抖音页面送来：不收。从 YouTube 页面送来：ep 号长得也像 YouTube 的视频 ID，只会被当成 YouTube 的记录，
    // B 站的站点和链接都带不进去（站点由后台按发消息的页面定）
    expect(sanitizeClipRecord(raw, 'douyin')).toBeNull();
    const fromYouTube = sanitizeClipRecord(raw);
    expect(fromYouTube).not.toHaveProperty('site');
    expect(fromYouTube).not.toHaveProperty('url');
    expect(sanitizeClipRecord({ ...raw, videoId: `${BV}.p5`, url: `https://www.bilibili.com/video/${BV}/?p=5` })).toBeNull();
  });
  it('回到这个视频：用记录里的链接；万一没有链接，回到 B 站首页', () => {
    expect(clipWatchUrl({ site: 'bilibili', videoId: 'ep733317', url: 'https://www.bilibili.com/bangumi/play/ep733317', start: 118 })).toBe('https://www.bilibili.com/bangumi/play/ep733317');
    expect(clipWatchUrl({ site: 'bilibili', videoId: 'ep733317', start: 118 })).toBe('https://www.bilibili.com/');
  });
  it('后台：B 站的片段存进本地，带上站点和链接', async () => {
    const ctx = { kv: memoryKV(), locker: memoryLocker() } as unknown as AppContext;
    const saved = await recordSavedClip(ctx, { ...record, url: 'https://www.bilibili.com/bangumi/play/ep733317?from_spmid=666.25.episode.0' }, 'bilibili');
    expect(saved).toMatchObject({ site: 'bilibili', videoId: 'ep733317', url: 'https://www.bilibili.com/bangumi/play/ep733317' });
    expect((await stores.clipLog.read(ctx.kv)).map((x) => x.id)).toEqual(['clip_bili']);
  });
});

describe('优酷（v.youku.com）', () => {
  // 2026-11-18 实测的视频 ID：用户举的例子（第 4 集）、同一部剧的第 1 集、一个老视频（结尾只有一个 =）
  const VID = 'XNjU4MjM4NjQxNg==';
  const VID1 = 'XNjU4MjM4MjEyMA==';
  const OLD = 'XOTEwODkzODA=';
  const PAGE = `https://v.youku.com/v_show/id_${VID}.html`;
  const record = {
    id: 'clip_youku',
    videoId: VID,
    title: '《点燃我，温暖你》命韵峋环CP版 第4集 项目中标张晓蓓抢夺成果',
    mode: 'free',
    start: 40,
    end: 70,
    durationSec: 30,
    bytes: 3_800_000,
    format: 'MP4（H.264 + AAC）',
    fileName: '《点燃我，温暖你》命韵峋环CP版 第4集 项目中标张晓蓓抢夺成果_00m40s-01m10s.mp4',
    burned: false,
    savedAt: 1_700_000_000_000,
  };

  it('判断站点：只认 v.youku.com 本身；首页、频道页（www.youku.com）是别的域名', () => {
    expect(isYoukuPage(`${PAGE}?spm=a2hkn.playlist.myhome.d_3&s=aace2910c3784944a0ad`)).toBe(true);
    expect(isYoukuPage('https://v.youku.com/video?vid=XNjU4MjM4MjEyMA==')).toBe(true);
    expect(isYoukuPage('https://www.youku.com/ku/webhome')).toBe(false);
    expect(isYoukuPage(`https://youku.com/v_show/id_${VID}.html`)).toBe(false);
    expect(isYoukuPage(`https://v.youku.com.evil.example/v_show/id_${VID}.html`)).toBe(false);
    expect(isBiliPage(PAGE)).toBe(false);
    expect(isKubbPage(PAGE)).toBe(false);
  });

  it('播放页（用户举的例子）：ID 是视频 ID，链接只留 /v_show/id_<ID>.html，节目 ID 和来源标记去掉', () => {
    expect(parseYoukuUrl(`${PAGE}?spm=a2hkn.playlist.myhome.d_3&s=aace2910c3784944a0ad`)).toEqual({ id: VID, url: PAGE });
    expect(parseYoukuUrl(PAGE)).toEqual({ id: VID, url: PAGE });
    // 实测：在选集里点第 1 集后，网址换成 /v_show/id_<第 1 集>.html?s=…&scm=…&spm=…（不重新加载页面）
    expect(parseYoukuUrl(`https://v.youku.com/v_show/id_${VID1}.html?s=aace2910c3784944a0ad&scm=20140719.apircmd.298496.video_${VID1}&spm=a2hkt.13141534.298496.d_2_1`)).toEqual({
      id: VID1,
      url: `https://v.youku.com/v_show/id_${VID1}.html`,
    });
    // 老视频的 ID 结尾只有一个 =；= 写成 %3D 的也认
    expect(parseYoukuUrl(`https://v.youku.com/v_show/id_${OLD}.html?s=cbff9f68962411de83b1`)).toEqual({ id: OLD, url: `https://v.youku.com/v_show/id_${OLD}.html` });
    expect(parseYoukuUrl('https://v.youku.com/v_show/id_XNjU4MjM4NjQxNg%3D%3D.html')).toEqual({ id: VID, url: PAGE });
    expect(parseYoukuUrl(`https://v.youku.com/v_show/id_${VID}`)?.id).toBe(VID);
    expect(parseYoukuUrl(`${PAGE}#comment`)?.url).toBe(PAGE);
  });
  it('站内列表、推荐里的 /video?vid=<ID>（打开后跳到播放页）：一样认；整部剧的 /video?s=<节目ID> 网址里没有视频 ID，不认', () => {
    expect(parseYoukuUrl(`https://v.youku.com/video?vid=${VID1}&scm=20140719.apircmd.298496.video_XNjU4MjM4MjEyMA%3D%3D`)).toEqual({ id: VID1, url: `https://v.youku.com/v_show/id_${VID1}.html` });
    expect(parseYoukuUrl('https://v.youku.com/video?vid=XNjU4MjM4MjEyMA%3D%3D')?.id).toBe(VID1);
    expect(parseYoukuUrl('https://v.youku.com/video?s=aace2910c3784944a0ad')).toBeUndefined();
    expect(parseYoukuUrl('https://v.youku.com/video')).toBeUndefined();
  });
  it('不是播放页、ID 写得不对、不是优酷的网址：不认', () => {
    for (const url of [
      'https://v.youku.com/',
      'https://v.youku.com/v_show/',
      'https://v.youku.com/v_show/id_.html',
      'https://v.youku.com/v_show/id_abc.html',
      'https://v.youku.com/v_show/id_XNjU4.html',
      'https://v.youku.com/v_show/id_XNjU4MjM4NjQxNg===.html',
      'https://v.youku.com/v_show/id_XNjU4MjM4NjQxNg==.html/extra',
      'https://v.youku.com/v_show/id_XNjU4M%ZZ.html',
      'https://v.youku.com/video?vid=../../x',
      `https://v.youku.com/other/id_${VID}.html`,
      `https://www.youku.com/v_show/id_${VID}.html`,
      `http://v.youku.com/v_show/id_${VID}.html`,
      `https://v.youku.com.evil.example/v_show/id_${VID}.html`,
      `https://v.youku.com@evil.example/v_show/id_${VID}.html`,
      'not a url',
    ]) {
      expect(parseYoukuUrl(url)).toBeUndefined();
    }
  });

  it('页面标题（2026-11-18 真实页面的写法）→ 视频标题：去掉"-频道-高清完整正版视频在线观看-优酷"', () => {
    expect(titleFromDocumentTitle('《点燃我，温暖你》命韵峋环CP版 第4集 项目中标张晓蓓抢夺成果-电视剧-高清完整正版视频在线观看-优酷', 'youku')).toBe('《点燃我，温暖你》命韵峋环CP版 第4集 项目中标张晓蓓抢夺成果');
    expect(titleFromDocumentTitle('生死制暴-电影-高清完整正版视频在线观看-优酷', 'youku')).toBe('生死制暴');
    expect(titleFromDocumentTitle('师兄啊师兄 第1话 长寿预见师傅之死，小师妹入门体检-动漫-高清完整正版视频在线观看-优酷', 'youku')).toBe('师兄啊师兄 第1话 长寿预见师傅之死，小师妹入门体检');
    expect(titleFromDocumentTitle('超正的我们 第20261112期 上：组内分歧吵翻天！推荐官“毒舌”遭当场回怼！-综艺-高清完整正版视频在线观看-优酷', 'youku')).toBe('超正的我们 第20261112期 上：组内分歧吵翻天！推荐官“毒舌”遭当场回怼！');
    expect(titleFromDocumentTitle('文明之旅 第三季 第20261112集 公元1132年：南宋如何变“盗”为兵？-文化-高清完整正版视频在线观看-优酷', 'youku')).toBe('文明之旅 第三季 第20261112集 公元1132年：南宋如何变“盗”为兵？');
    expect(titleFromDocumentTitle('蓝色星球 第三季  每朵浪花，皆有故事-纪录片-高清完整正版视频在线观看-优酷', 'youku')).toBe('蓝色星球 第三季 每朵浪花，皆有故事');
    expect(titleFromDocumentTitle('奇迹少女 第六季  《奇迹少女 第六季》今日开播！-少儿-高清完整正版视频在线观看-优酷', 'youku')).toBe('奇迹少女 第六季 《奇迹少女 第六季》今日开播！');
  });
  it('页面标题：标题里自己带连字符时不切错；认不出的写法只去掉"-优酷"；首页、频道页不当标题', () => {
    expect(titleFromDocumentTitle('Re-Zero 第1话-动漫-高清完整正版视频在线观看-优酷', 'youku')).toBe('Re-Zero 第1话');
    expect(titleFromDocumentTitle('A-电影-B-电影-高清完整正版视频在线观看-优酷', 'youku')).toBe('A-电影-B');
    expect(titleFromDocumentTitle('某个视频-高清在线观看-优酷', 'youku')).toBe('某个视频-高清在线观看');
    expect(titleFromDocumentTitle('没有站名的标题', 'youku')).toBe('没有站名的标题');
    expect(titleFromDocumentTitle('优酷-热门独播剧集综艺电影在线观看-为好内容全力以赴', 'youku')).toBe('');
    expect(titleFromDocumentTitle('优酷', 'youku')).toBe('');
    // 同一个标题按别的站的规则不动：各站的规则不串
    expect(titleFromDocumentTitle('生死制暴-电影-高清完整正版视频在线观看-优酷')).toBe('生死制暴-电影-高清完整正版视频在线观看-优酷');
    expect(titleFromDocumentTitle('生死制暴-电影-高清完整正版视频在线观看-优酷', 'bilibili')).toBe('生死制暴-电影-高清完整正版视频在线观看-优酷');
  });
  it('文件名：标题_起点-终点；没有标题时用 youku-ID', () => {
    expect(clipFileName('生死制暴', VID, 40, 70, 'mp4', 'youku')).toBe('生死制暴_00m40s-01m10s.mp4');
    expect(clipFileName(undefined, VID, 5, 15, 'webm', 'youku')).toBe(`youku-${VID}_00m05s-00m15s.webm`);
    expect(captureFileName('生死制暴', VID, 30.804, 12, 'youku')).toBe('生死制暴_00-00-30-804_original_00012.png');
  });

  it('不能录的原因用人话说：不是播放页 / 没找到视频', () => {
    expect(clipUnavailable('youku', { enabled: true, videoId: null, hasVideo: false })).toContain('不是优酷的播放页');
    expect(clipUnavailable('youku', { enabled: true, videoId: VID, hasVideo: false })).toContain('没找到播放器里的视频');
    expect(clipUnavailable('youku', { enabled: true, videoId: VID, hasVideo: true })).toBeUndefined();
    expect(clipUnavailable('youku', { enabled: false, videoId: VID, hasVideo: true })).toContain('已在设置中关闭');
  });
  it('开始录制：播放页上自由录制、按时间段截取都能开始（广告时不让按时间段截取在录制脚本里，e2e 覆盖）；不是播放页时说明原因', () => {
    const c: ClipStartContext = { site: 'youku', enabled: true, videoId: VID, hasVideo: true, busy: false, duration: 2856.3, currentTime: 0, ended: false, maxSec: 600 };
    expect(checkClipStart({ mode: 'free' }, c)).toBeUndefined();
    expect(checkClipStart({ mode: 'range', start: 60, end: 90 }, c)).toBeUndefined();
    expect(checkClipStart({ mode: 'free' }, { ...c, videoId: null })).toContain('不是优酷的播放页');
  });
  it('Capture：广告时不截；受保护、画面没准备好、不是播放页时说明原因', () => {
    const ctx: ClipCaptureContext = { site: 'youku', enabled: true, videoId: VID, hasVideo: true, ad: false, drm: false, ready: true };
    expect(checkCapture(ctx)).toBeUndefined();
    expect(checkCapture({ ...ctx, ad: true })).toContain('广告');
    expect(checkCapture({ ...ctx, drm: true })).toContain('DRM');
    expect(checkCapture({ ...ctx, ready: false })).toContain('画面还没准备好');
    expect(checkCapture({ ...ctx, videoId: null })).toContain('不是优酷的播放页');
  });
  it('品牌头条（和正片同一个视频、同一条时间线，正片照样在走）：暂停录制，放完接着录；换一集或自动播下一集时这一段结束', () => {
    const control: ClipControl = { mode: 'free', videoId: VID1, recordedSec: 4, bytes: 1000, maxSec: 600, maxBytes: CLIPS.maxBytes, userPaused: false };
    const sample: ClipSample = { videoId: VID1, currentTime: 12, paused: false, ended: false, seeking: false, ready: true, ad: true, visible: true, duration: 2856.3 };
    expect(decideClip(control, sample)).toEqual({ kind: 'wait', why: 'ad' });
    expect(decideClip(control, { ...sample, currentTime: 26, ad: false })).toEqual({ kind: 'record' });
    // 时间段：品牌头条落在时间段里时，那一截不录，放完接着录到终点
    const range: ClipControl = { ...control, mode: 'range', start: 5, end: 40 };
    expect(decideClip(range, sample)).toEqual({ kind: 'wait', why: 'ad' });
    expect(decideClip(range, { ...sample, currentTime: 26, ad: false })).toEqual({ kind: 'record' });
    expect(decideClip(control, { ...sample, ad: false, videoId: 'XNjU3Mjc0NDI4MA==' })).toEqual({ kind: 'stop', reason: 'video-changed' });
    expect(decideClip(control, { ...sample, ad: false, ended: true, paused: true })).toEqual({ kind: 'stop', reason: 'ended' });
  });

  it('录制记录：ID 与链接对得上才收，链接规范化；站点由后台定，不信记录自己写的', () => {
    const raw = { ...record, url: `${PAGE}?spm=a2hkn.playlist.myhome.d_3&s=aace2910c3784944a0ad`, site: 'youtube' };
    expect(sanitizeClipRecord(raw, 'youku')).toEqual({ ...record, site: 'youku', url: PAGE });
    expect(sanitizeClipRecord({ ...raw, url: `https://v.youku.com/video?vid=${VID}&scm=x` }, 'youku')).toMatchObject({ videoId: VID, url: PAGE });
    // 对不上：别的集、别的域名、整部剧的链接、没有链接、ID 不是字符串
    expect(sanitizeClipRecord({ ...raw, url: `https://v.youku.com/v_show/id_${VID1}.html` }, 'youku')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: `https://evil.example/v_show/id_${VID}.html` }, 'youku')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: 'https://v.youku.com/video?s=aace2910c3784944a0ad' }, 'youku')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: undefined }, 'youku')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, videoId: 12345 }, 'youku')).toBeNull();
    // 同样的记录从 B 站页面、YouTube 页面送来：不收（优酷的 ID 带 =，也不像 YouTube 的视频 ID）
    expect(sanitizeClipRecord(raw, 'bilibili')).toBeNull();
    expect(sanitizeClipRecord(raw)).toBeNull();
  });
  it('回到这个视频：用记录里的链接；万一没有链接，按 ID 拼出播放页（= 原样留着）', () => {
    expect(clipWatchUrl({ site: 'youku', videoId: VID, url: PAGE, start: 40 })).toBe(PAGE);
    expect(clipWatchUrl({ site: 'youku', videoId: VID, start: 40 })).toBe(PAGE);
  });
  it('后台：优酷的片段存进本地，带上站点和链接', async () => {
    const ctx = { kv: memoryKV(), locker: memoryLocker() } as unknown as AppContext;
    const saved = await recordSavedClip(ctx, { ...record, url: `${PAGE}?spm=a2hkn.playlist.myhome.d_3&s=aace2910c3784944a0ad` }, 'youku');
    expect(saved).toMatchObject({ site: 'youku', videoId: VID, url: PAGE });
    expect((await stores.clipLog.read(ctx.kv)).map((x) => x.id)).toEqual(['clip_youku']);
  });
});

describe('腾讯视频（v.qq.com）', () => {
  // 2026-12-02 实测的 ID：用户举的例子（《明珠奇谭》第 16 集）、同一部剧的第 1、2 集、一个不属于哪个专辑的单个视频
  const CID = 'mzc002008uqklqb';
  const VID = 'f4101lkpffa';
  const VID1 = 'j41015mn386';
  const VID2 = 't4101qqhqux';
  const SOLO = 'l337688rq29';
  const PAGE = `https://v.qq.com/x/cover/${CID}/${VID}.html`;
  const SOLO_PAGE = `https://v.qq.com/x/page/${SOLO}.html`;
  const record = {
    id: 'clip_qq',
    videoId: VID,
    title: '《明珠奇谭》 16',
    mode: 'free',
    start: 40,
    end: 70,
    durationSec: 30,
    bytes: 3_800_000,
    format: 'MP4（H.264 + AAC）',
    fileName: '《明珠奇谭》 16_00m40s-01m10s.mp4',
    burned: false,
    savedAt: 1_700_000_000_000,
  };

  it('判断站点：只认 v.qq.com 本身；别的 qq.com 域名不算', () => {
    expect(isQqPage(PAGE)).toBe(true);
    expect(isQqPage('https://v.qq.com/')).toBe(true);
    expect(isQqPage('https://v.qq.com/channel/tv')).toBe(true);
    expect(isQqPage(`https://m.v.qq.com/x/cover/${CID}/${VID}.html`)).toBe(false);
    expect(isQqPage('https://film.qq.com/')).toBe(false);
    expect(isQqPage(`https://qq.com/x/cover/${CID}/${VID}.html`)).toBe(false);
    expect(isQqPage(`https://v.qq.com.evil.example/x/cover/${CID}/${VID}.html`)).toBe(false);
    expect(isYoukuPage(PAGE)).toBe(false);
    expect(isBiliPage(PAGE)).toBe(false);
  });

  it('播放页（用户举的例子）：ID 是视频 ID，链接只留 /x/cover/<专辑ID>/<视频ID>.html，查询参数去掉', () => {
    expect(parseQqUrl(PAGE)).toEqual({ id: VID, url: PAGE });
    expect(parseQqUrl(`${PAGE}?ptag=abc&start=60`)).toEqual({ id: VID, url: PAGE });
    expect(parseQqUrl(`${PAGE}#comment`)?.url).toBe(PAGE);
    // 实测：在选集里点第 2 集后，网址换成 /x/cover/<同一个专辑>/<第 2 集>.html（不重新加载页面）
    expect(parseQqUrl(`https://v.qq.com/x/cover/${CID}/${VID2}.html`)).toEqual({ id: VID2, url: `https://v.qq.com/x/cover/${CID}/${VID2}.html` });
    expect(parseQqUrl(`https://v.qq.com/x/cover/${CID}/${VID}`)?.url).toBe(PAGE);
  });
  it('不属于哪个专辑的单个视频 /x/page/<视频ID>.html：一样认；整部剧的 /x/cover/<专辑ID>.html 网址里没有视频 ID，不认', () => {
    expect(parseQqUrl(SOLO_PAGE)).toEqual({ id: SOLO, url: SOLO_PAGE });
    expect(parseQqUrl(`${SOLO_PAGE}?vfm=bdvtx&frp=v.baidu.com`)).toEqual({ id: SOLO, url: SOLO_PAGE });
    // 属于某个专辑的视频用 /x/page/ 打开时（腾讯随后把网址换成专辑里的那种）：ID 一样，是同一条
    expect(parseQqUrl(`https://v.qq.com/x/page/${VID}.html`)?.id).toBe(VID);
    expect(parseQqUrl(`https://v.qq.com/x/cover/${CID}.html`)).toBeUndefined();
  });
  it('不是播放页、ID 写得不对、不是腾讯视频的网址：不认', () => {
    for (const url of [
      'https://v.qq.com/',
      'https://v.qq.com/channel/tv',
      'https://v.qq.com/x/search/?q=%E6%98%8E%E7%8F%A0',
      'https://v.qq.com/x/cover/',
      'https://v.qq.com/x/cover/.html',
      `https://v.qq.com/x/cover/${CID}/.html`,
      `https://v.qq.com/x/cover/${CID}/abc.html`,
      `https://v.qq.com/x/cover/${CID}/${VID}.html/extra`,
      `https://v.qq.com/x/cover/${CID}/${VID}/more.html`,
      `https://v.qq.com/x/cover/${CID}/f4101-kpffa.html`,
      `https://v.qq.com/x/cover/${CID}/..%2F..%2Fx.html`,
      'https://v.qq.com/x/page/.html',
      `https://v.qq.com/x/other/${VID}.html`,
      `https://v.qq.com/txp/iframe/player.html?vid=${VID}`,
      `https://m.v.qq.com/x/cover/${CID}/${VID}.html`,
      `http://v.qq.com/x/cover/${CID}/${VID}.html`,
      `https://v.qq.com.evil.example/x/cover/${CID}/${VID}.html`,
      `https://v.qq.com@evil.example/x/cover/${CID}/${VID}.html`,
      'not a url',
    ]) {
      expect(parseQqUrl(url)).toBeUndefined();
    }
  });

  it('页面标题（2026-12-02 真实页面的写法）→ 视频标题：去掉结尾的"_频道_高清完整版视频在线观看_腾讯视频"，下划线换成空格', () => {
    expect(titleFromDocumentTitle('《明珠奇谭》_16_电视剧_高清完整版视频在线观看_腾讯视频', 'qq')).toBe('《明珠奇谭》 16');
    expect(titleFromDocumentTitle('灵境行者_01_动漫_高清完整版视频在线观看_腾讯视频', 'qq')).toBe('灵境行者 01');
    expect(titleFromDocumentTitle('去你的岛_电影_高清完整版视频在线观看_腾讯视频', 'qq')).toBe('去你的岛');
    expect(titleFromDocumentTitle('第3期下：明牌抢人！2女争1男火药味浓_综艺_高清完整版视频在线观看_腾讯视频', 'qq')).toBe('第3期下：明牌抢人！2女争1男火药味浓');
    expect(titleFromDocumentTitle('第11期：姚晓棠释放心绪，吉克隽逸秀高音_综艺_高清完整版视频在线观看_腾讯视频', 'qq')).toBe('第11期：姚晓棠释放心绪，吉克隽逸秀高音');
    // 少儿：结尾的宣传语不一样
    expect(titleFromDocumentTitle('出现了吸尘器怪物上_01_少儿_动画片大全_腾讯视频', 'qq')).toBe('出现了吸尘器怪物上 01');
    // 单个视频：没有频道那一段
    expect(titleFromDocumentTitle('荣耀700系列：live拍出鲜活！背多纷怎么玩？「白问」_高清1080P在线观看平台_腾讯视频', 'qq')).toBe('荣耀700系列：live拍出鲜活！背多纷怎么玩？「白问」');
  });
  it('页面标题：刚打开、换集的一两秒里还没写全的也认；首页、频道页不当标题；认不出的写法只去掉"_腾讯视频"', () => {
    // 实测：换集后约 1 秒里标题是不带集数的；综艺刚打开时只有"<标题>_腾讯视频"
    expect(titleFromDocumentTitle('明珠奇谭_电视剧_高清完整版视频在线观看_腾讯视频', 'qq')).toBe('明珠奇谭');
    expect(titleFromDocumentTitle('第3期下：明牌抢人！2女争1男火药味浓_腾讯视频', 'qq')).toBe('第3期下：明牌抢人！2女争1男火药味浓');
    expect(titleFromDocumentTitle('腾讯视频', 'qq')).toBe('');
    expect(titleFromDocumentTitle('腾讯视频-中国领先的在线视频媒体平台，海量高清视频在线观看', 'qq')).toBe('');
    expect(titleFromDocumentTitle('腾讯视频-电视剧频道-最新热门电视剧大全-高清正版在线观看', 'qq')).toBe('');
    // 单个视频的标题里自己带下划线、最后一段又像频道名：没有"高清完整版…"那句就不当频道去掉
    expect(titleFromDocumentTitle('周末去哪_露营_高清1080P在线观看平台_腾讯视频', 'qq')).toBe('周末去哪 露营');
    // 只有一段、那一段又像频道名：它就是标题
    expect(titleFromDocumentTitle('电影_高清完整版视频在线观看_腾讯视频', 'qq')).toBe('电影');
    // 频道那一段不是两到四个汉字：不动
    expect(titleFromDocumentTitle('某剧_12_高清完整版视频在线观看_腾讯视频', 'qq')).toBe('某剧 12');
    expect(titleFromDocumentTitle('没有站名的标题', 'qq')).toBe('没有站名的标题');
    // 同一个标题按别的站的规则不动：各站的规则不串
    expect(titleFromDocumentTitle('去你的岛_电影_高清完整版视频在线观看_腾讯视频')).toBe('去你的岛_电影_高清完整版视频在线观看_腾讯视频');
    expect(titleFromDocumentTitle('去你的岛_电影_高清完整版视频在线观看_腾讯视频', 'youku')).toBe('去你的岛_电影_高清完整版视频在线观看_腾讯视频');
  });
  it('文件名：标题_起点-终点；没有标题时用 qq-ID', () => {
    expect(clipFileName('《明珠奇谭》 16', VID, 40, 70, 'mp4', 'qq')).toBe('《明珠奇谭》 16_00m40s-01m10s.mp4');
    expect(clipFileName(undefined, VID, 5, 15, 'webm', 'qq')).toBe(`qq-${VID}_00m05s-00m15s.webm`);
    expect(captureFileName('《明珠奇谭》 16', VID, 30.804, 12, 'qq')).toBe('《明珠奇谭》 16_00-00-30-804_original_00012.png');
  });

  describe('正片的两个 <video> 取哪个', () => {
    const v = (hidden: boolean, loaded: boolean): QqVideoView => ({ hidden, loaded });
    it('实测的样子：在放的那个看得见，另一个藏着、没有片源；换一集后反过来', () => {
      expect(pickQqVideo([v(false, true), v(true, false)])).toBe(0);
      expect(pickQqVideo([v(true, false), v(false, true)])).toBe(1);
    });
    it('只有一个、或一个都没有（片头广告时正片还没放进页面）', () => {
      expect(pickQqVideo([v(false, true)])).toBe(0);
      expect(pickQqVideo([v(false, false)])).toBe(0);
      expect(pickQqVideo([])).toBe(-1);
    });
    it('两个都看得见（换集的一瞬间）：取已经载入片源的，都一样取前面的', () => {
      expect(pickQqVideo([v(false, false), v(false, true)])).toBe(1);
      expect(pickQqVideo([v(false, true), v(false, true)])).toBe(0);
      expect(pickQqVideo([v(false, false), v(false, false)])).toBe(0);
    });
    it('都藏着：不拿藏着的顶替', () => {
      expect(pickQqVideo([v(true, true), v(true, false)])).toBe(-1);
    });
  });

  it('不能录的原因用人话说：不是播放页 / 没找到视频', () => {
    expect(clipUnavailable('qq', { enabled: true, videoId: null, hasVideo: false })).toContain('不是腾讯视频的播放页');
    expect(clipUnavailable('qq', { enabled: true, videoId: VID, hasVideo: false })).toContain('没找到播放器里的视频');
    expect(clipUnavailable('qq', { enabled: true, videoId: VID, hasVideo: true })).toBeUndefined();
    expect(clipUnavailable('qq', { enabled: false, videoId: VID, hasVideo: true })).toContain('已在设置中关闭');
  });
  it('开始录制：播放页上自由录制、按时间段截取都能开始（广告时不让按时间段截取在录制脚本里，e2e 覆盖）；不是播放页时说明原因', () => {
    const c: ClipStartContext = { site: 'qq', enabled: true, videoId: VID, hasVideo: true, busy: false, duration: 1026.4, currentTime: 31, ended: false, maxSec: 600 };
    expect(checkClipStart({ mode: 'free' }, c)).toBeUndefined();
    expect(checkClipStart({ mode: 'range', start: 60, end: 90 }, c)).toBeUndefined();
    expect(checkClipStart({ mode: 'free' }, { ...c, videoId: null })).toContain('不是腾讯视频的播放页');
  });
  it('Capture：广告时不截；受保护、画面没准备好、不是播放页时说明原因', () => {
    const ctx: ClipCaptureContext = { site: 'qq', enabled: true, videoId: VID, hasVideo: true, ad: false, drm: false, ready: true };
    expect(checkCapture(ctx)).toBeUndefined();
    expect(checkCapture({ ...ctx, ad: true })).toContain('广告');
    expect(checkCapture({ ...ctx, drm: true })).toContain('DRM');
    expect(checkCapture({ ...ctx, ready: false })).toContain('画面还没准备好');
    expect(checkCapture({ ...ctx, videoId: null })).toContain('不是腾讯视频的播放页');
  });
  it('片头广告（另用 <video> 放，正片停着）：录制等着，放完接着录；换一集或自动播下一集时这一段结束', () => {
    const control: ClipControl = { mode: 'free', videoId: VID1, recordedSec: 0, bytes: 0, maxSec: 600, maxBytes: CLIPS.maxBytes, userPaused: false };
    const sample: ClipSample = { videoId: VID1, currentTime: 32, paused: true, ended: false, seeking: false, ready: true, ad: true, visible: true, duration: 1151.2 };
    expect(decideClip(control, sample)).toEqual({ kind: 'wait', why: 'ad' });
    expect(decideClip(control, { ...sample, paused: false, currentTime: 33, ad: false })).toEqual({ kind: 'record' });
    const recording = { ...control, recordedSec: 4, bytes: 1000 };
    // 换一集：网址里的视频 ID 变了（正片也换到了另一个 <video> 上，录制脚本看到的 ID 是 null）
    expect(decideClip(recording, { ...sample, paused: false, ad: false, videoId: VID2 })).toEqual({ kind: 'stop', reason: 'video-changed' });
    expect(decideClip(recording, { ...sample, paused: false, ad: false, videoId: null })).toEqual({ kind: 'stop', reason: 'video-changed' });
    expect(decideClip(recording, { ...sample, ad: false, ended: true })).toEqual({ kind: 'stop', reason: 'ended' });
  });

  it('录制记录：ID 与链接对得上才收，链接规范化；站点由后台定，不信记录自己写的', () => {
    const raw = { ...record, url: `${PAGE}?ptag=abc&start=60`, site: 'youtube' };
    expect(sanitizeClipRecord(raw, 'qq')).toEqual({ ...record, site: 'qq', url: PAGE });
    expect(sanitizeClipRecord({ ...raw, videoId: SOLO, url: `${SOLO_PAGE}?vfm=x` }, 'qq')).toMatchObject({ videoId: SOLO, url: SOLO_PAGE });
    // 对不上：别的集、别的域名、整部剧的链接、没有链接、ID 不是字符串
    expect(sanitizeClipRecord({ ...raw, url: `https://v.qq.com/x/cover/${CID}/${VID1}.html` }, 'qq')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: `https://evil.example/x/cover/${CID}/${VID}.html` }, 'qq')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: `https://v.qq.com/x/cover/${CID}.html` }, 'qq')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: undefined }, 'qq')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, videoId: 12345 }, 'qq')).toBeNull();
    // 同样的记录从优酷页面、B 站页面送来：链接对不上，不收
    expect(sanitizeClipRecord(raw, 'youku')).toBeNull();
    expect(sanitizeClipRecord(raw, 'bilibili')).toBeNull();
  });
  it('回到这个视频：用记录里的链接；万一没有链接，按 ID 拼出单个视频的那种网址', () => {
    expect(clipWatchUrl({ site: 'qq', videoId: VID, url: PAGE, start: 40 })).toBe(PAGE);
    expect(clipWatchUrl({ site: 'qq', videoId: VID, start: 40 })).toBe(`https://v.qq.com/x/page/${VID}.html`);
  });
  it('后台：腾讯视频的片段存进本地，带上站点和链接', async () => {
    const ctx = { kv: memoryKV(), locker: memoryLocker() } as unknown as AppContext;
    const saved = await recordSavedClip(ctx, { ...record, url: `${PAGE}?ptag=abc` }, 'qq');
    expect(saved).toMatchObject({ site: 'qq', videoId: VID, url: PAGE });
    expect((await stores.clipLog.read(ctx.kv)).map((x) => x.id)).toEqual(['clip_qq']);
  });
});

describe('爱奇艺（www.iqiyi.com）', () => {
  // 2026-12-12 实测的 ID：用户举的例子（《终极笔记》）、《拔刺》第 1 集、它放完后自动播的"第2集预告"
  const VID = '1hgyraojqjc';
  const VID1 = '1c492yoc6wo';
  const VID2 = '11yl3fe4xqg';
  const PAGE = `https://www.iqiyi.com/v_${VID}.html`;
  const KW_TAIL = '在线观看, 高清, 完整, 免费, 视频播放';
  const record = {
    id: 'clip_iqiyi',
    videoId: VID,
    title: '终极笔记 第1集 吴邪收到神秘录像带',
    mode: 'free',
    start: 40,
    end: 70,
    durationSec: 30,
    bytes: 3_800_000,
    format: 'WebM（VP9 + Opus）',
    fileName: '终极笔记 第1集 吴邪收到神秘录像带_00m40s-01m10s.webm',
    burned: false,
    savedAt: 1_700_000_000_000,
  };

  it('判断站点：只认 www.iqiyi.com 本身；别的爱奇艺域名不算', () => {
    expect(isIqiyiPage(PAGE)).toBe(true);
    expect(isIqiyiPage('https://www.iqiyi.com/')).toBe(true);
    expect(isIqiyiPage('https://www.iqiyi.com/dianshiju/')).toBe(true);
    expect(isIqiyiPage(`https://m.iqiyi.com/v_${VID}.html`)).toBe(false);
    expect(isIqiyiPage(`https://iqiyi.com/v_${VID}.html`)).toBe(false);
    expect(isIqiyiPage('https://www.iq.com/play/abc')).toBe(false);
    expect(isIqiyiPage(`https://www.iqiyi.com.evil.example/v_${VID}.html`)).toBe(false);
    expect(isQqPage(PAGE)).toBe(false);
    expect(isYoukuPage(PAGE)).toBe(false);
  });

  it('播放页（用户举的例子，带着 e2、qyTrace）：ID 是视频 ID，链接只留 /v_<视频ID>.html，查询参数去掉', () => {
    expect(parseIqiyiUrl(`${PAGE}?e2=1d4e4a8c9b&qyTrace=CgoxNzY1NTEyMzQ1Egd3d3dfcGNh`)).toEqual({ id: VID, url: PAGE });
    expect(parseIqiyiUrl(PAGE)).toEqual({ id: VID, url: PAGE });
    expect(parseIqiyiUrl(`${PAGE}?cschn=1&cxid=abc&posterid=1&rpage=home&block=pca_recommend&vfrm=pcw_home#comment`)?.url).toBe(PAGE);
    // 实测：在选集里点另一集、放完自动播下一集，网址都换成那一集的 /v_<另一个 ID>.html（不重新加载页面）
    expect(parseIqiyiUrl(`https://www.iqiyi.com/v_${VID1}.html`)).toEqual({ id: VID1, url: `https://www.iqiyi.com/v_${VID1}.html` });
    // 10 位的 ID 也有
    expect(parseIqiyiUrl('https://www.iqiyi.com/v_ghn8y6x05s.html')?.id).toBe('ghn8y6x05s');
  });
  it('不是播放页、ID 写得不对、不是爱奇艺的网址：不认', () => {
    for (const url of [
      'https://www.iqiyi.com/',
      'https://www.iqiyi.com/dianshiju/',
      // 专辑介绍页：上面没有播放器
      'https://www.iqiyi.com/a_19rrhb3xvl.html',
      // 站内的跳转链接：服务器跳到播放页，到了播放页才认
      'https://www.iqiyi.com/tvg/to_page_url?album_id=1234567890&cschn=1',
      // 实测：不带 .html、后面多一个斜杠的都是 404
      `https://www.iqiyi.com/v_${VID}`,
      `https://www.iqiyi.com/v_${VID}.html/`,
      `https://www.iqiyi.com/v_${VID}.html/extra`,
      `https://www.iqiyi.com/x/v_${VID}.html`,
      'https://www.iqiyi.com/v_.html',
      'https://www.iqiyi.com/v_abc.html',
      'https://www.iqiyi.com/v_1hgy-aojqjc.html',
      'https://www.iqiyi.com/v_..%2F..%2Fx.html',
      `https://www.iqiyi.com/w_${VID}.html`,
      `https://www.iqiyi.com/search?q=v_${VID}.html`,
      `https://m.iqiyi.com/v_${VID}.html`,
      `http://www.iqiyi.com/v_${VID}.html`,
      `https://www.iqiyi.com.evil.example/v_${VID}.html`,
      `https://www.iqiyi.com@evil.example/v_${VID}.html`,
      'not a url',
    ]) {
      expect(parseIqiyiUrl(url)).toBeUndefined();
    }
  });

  it('标题（2026-12-12 真实页面的写法）：电视剧的页面标题只有剧名，这一集的名字来自页面声明的关键词', () => {
    // 电视剧：页面标题里没有第几集，换集时也不变
    expect(iqiyiTitle('终极笔记-电视剧全集-完整版视频在线观看-爱奇艺', `爱奇艺, 终极笔记, 第1集 吴邪收到神秘录像带, 电视剧, ${KW_TAIL}`)).toBe('终极笔记 第1集 吴邪收到神秘录像带');
    expect(iqiyiTitle('拔刺-电视剧全集-完整版视频在线观看-爱奇艺', `爱奇艺, 拔刺, 第1集 殊途命运 由此开始, 电视剧, ${KW_TAIL}`)).toBe('拔刺 第1集 殊途命运 由此开始');
    // 综艺、动漫
    expect(iqiyiTitle('《打歌2026·X舞台》第13期-综艺节目-完整版视频在线观看-爱奇艺', `爱奇艺, 打歌2026·X舞台, 第13期 翟潇闻新歌首演沉浸深情日落, 综艺, ${KW_TAIL}`)).toBe('打歌2026·X舞台 第13期 翟潇闻新歌首演沉浸深情日落');
    expect(iqiyiTitle('《一年一度笑声大会》-综艺节目-完整版视频在线观看-爱奇艺', `爱奇艺, 一年一度笑声大会, “逮个乐子”后台探班直播, 综艺, ${KW_TAIL}`)).toBe('一年一度笑声大会 “逮个乐子”后台探班直播');
    expect(iqiyiTitle('择日飞升第1集-动漫-全集视频在线观看-爱奇艺', `爱奇艺, 择日飞升, 第1集 捕蛇者许应, 动漫, ${KW_TAIL}`)).toBe('择日飞升 第1集 捕蛇者许应');
    // 纪录片：页面标题里只有这一集的名字，节目名在关键词里
    expect(iqiyiTitle('第1集 1个女人和32个男人-纪录片-完整版视频在线观看-爱奇艺', `爱奇艺, 奇闻录, 第1集 1个女人和32个男人, 纪录片, ${KW_TAIL}`)).toBe('奇闻录 第1集 1个女人和32个男人');
    // 电影：关键词里没有"这一集的名字"那一项
    expect(iqiyiTitle('疍家风云-电影-完整版视频在线观看-爱奇艺', `爱奇艺, 疍家风云, 电影, ${KW_TAIL}`)).toBe('疍家风云');
    // 预告：这一集的名字自己带着节目名（中间两个空格），不重复写
    expect(iqiyiTitle('拔刺-电视剧全集-完整版视频在线观看-爱奇艺', `爱奇艺, 拔刺, 拔刺  第2集预告, 电视剧, ${KW_TAIL}`)).toBe('拔刺 第2集预告');
    // 这一集的名字里自己带逗号：后面的几段都算它的
    expect(iqiyiTitle('某节目-综艺节目-完整版视频在线观看-爱奇艺', `爱奇艺, 某节目, 第3期 上, 下, 综艺, ${KW_TAIL}`)).toBe('某节目 第3期 上 下');
  });
  it('标题：关键词不是播放页的那种写法时退回页面标题；页面刚打开、首页、频道页不当标题', () => {
    // 实测：页面刚打开的两三秒里，关键词和标题都是全站通用的那一串
    const GENERIC_KW = '爱奇艺, 在线观看, 高清视频, 热门电影, 电视剧, 综艺, 动漫, 纪录片, 儿童, 微剧短剧, 资讯';
    expect(iqiyiTitle('爱奇艺-在线视频网站-海量正版高清视频在线观看', GENERIC_KW)).toBe('');
    expect(iqiyiTitle('爱奇艺 iQIYI-热门独播剧集在线观看', GENERIC_KW)).toBe('');
    expect(iqiyiTitle('爱奇艺-电影频道-海量正版高清电影在线观看', '')).toBe('');
    expect(iqiyiTitle('爱奇艺', '')).toBe('');
    expect(iqiyiTitle('', '')).toBe('');
    // 关键词还是通用的那一串、标题已经换好：用页面标题（去掉"-频道-宣传语-爱奇艺"）
    expect(iqiyiTitle('拔刺-电视剧全集-完整版视频在线观看-爱奇艺', GENERIC_KW)).toBe('拔刺');
    expect(iqiyiTitle('《打歌2026·X舞台》第13期-综艺节目-完整版视频在线观看-爱奇艺', '')).toBe('《打歌2026·X舞台》第13期');
    expect(iqiyiTitle('择日飞升第1集-动漫-全集视频在线观看-爱奇艺', '')).toBe('择日飞升第1集');
    // 标题里自己带连字符：只去掉结尾那三段
    expect(iqiyiTitle('X-战警-电影-完整版视频在线观看-爱奇艺', '')).toBe('X-战警');
    // 专辑介绍页那种关键词（没有打头的"爱奇艺"）不认
    expect(iqiyiTitle('摇着尾巴说爱你-综艺-高清正版视频在线观看-爱奇艺', '摇着尾巴说爱你,摇着尾巴说爱你高清视频,摇着尾巴说爱你全集')).toBe('摇着尾巴说爱你');
    // 认不出的写法：只去掉结尾的"-爱奇艺"；没有站名的原样留着；开头的通知数去掉
    expect(iqiyiTitle('某个视频-爱奇艺', '')).toBe('某个视频');
    expect(iqiyiTitle('没有站名的标题', '')).toBe('没有站名的标题');
    expect(iqiyiTitle('(3) 疍家风云-电影-完整版视频在线观看-爱奇艺', '')).toBe('疍家风云');
    // 关键词缺节目名、缺频道：不认，退回页面标题
    expect(iqiyiTitle('疍家风云-电影-完整版视频在线观看-爱奇艺', `爱奇艺, , 电影, ${KW_TAIL}`)).toBe('疍家风云');
    expect(iqiyiTitle('疍家风云-电影-完整版视频在线观看-爱奇艺', `爱奇艺, 疍家风云, ${KW_TAIL}`)).toBe('疍家风云');
  });
  it('只有页面标题时（titleFromDocumentTitle）：按爱奇艺的规则去掉结尾；别的站的规则不串', () => {
    expect(titleFromDocumentTitle('疍家风云-电影-完整版视频在线观看-爱奇艺', 'iqiyi')).toBe('疍家风云');
    expect(titleFromDocumentTitle('爱奇艺-在线视频网站-海量正版高清视频在线观看', 'iqiyi')).toBe('');
    expect(titleFromDocumentTitle('疍家风云-电影-完整版视频在线观看-爱奇艺')).toBe('疍家风云-电影-完整版视频在线观看-爱奇艺');
    expect(titleFromDocumentTitle('疍家风云-电影-完整版视频在线观看-爱奇艺', 'qq')).toBe('疍家风云-电影-完整版视频在线观看-爱奇艺');
  });
  it('文件名：标题_起点-终点；没有标题时用 iqiyi-ID', () => {
    expect(clipFileName('终极笔记 第1集 吴邪收到神秘录像带', VID, 40, 70, 'webm', 'iqiyi')).toBe('终极笔记 第1集 吴邪收到神秘录像带_00m40s-01m10s.webm');
    expect(clipFileName(undefined, VID, 5, 15, 'mp4', 'iqiyi')).toBe(`iqiyi-${VID}_00m05s-00m15s.mp4`);
    expect(captureFileName('拔刺 第1集 殊途命运 由此开始', VID1, 30.804, 12, 'iqiyi')).toBe('拔刺 第1集 殊途命运 由此开始_00-00-30-804_original_00012.png');
  });

  it('不能录的原因用人话说：不是播放页 / 没找到视频', () => {
    expect(clipUnavailable('iqiyi', { enabled: true, videoId: null, hasVideo: false })).toContain('不是爱奇艺的播放页');
    expect(clipUnavailable('iqiyi', { enabled: true, videoId: VID, hasVideo: false })).toContain('没找到播放器里的视频');
    expect(clipUnavailable('iqiyi', { enabled: true, videoId: VID, hasVideo: true })).toBeUndefined();
    expect(clipUnavailable('iqiyi', { enabled: false, videoId: VID, hasVideo: true })).toContain('已在设置中关闭');
  });
  it('开始录制：播放页上自由录制、按时间段截取都能开始（广告时不让按时间段截取在录制脚本里，e2e 覆盖）；不是播放页时说明原因', () => {
    const c: ClipStartContext = { site: 'iqiyi', enabled: true, videoId: VID, hasVideo: true, busy: false, duration: 1199, currentTime: 31, ended: false, maxSec: 600 };
    expect(checkClipStart({ mode: 'free' }, c)).toBeUndefined();
    expect(checkClipStart({ mode: 'range', start: 60, end: 90 }, c)).toBeUndefined();
    // 实测：两条广告之间这个 <video> 短暂清空，时长读不到（NaN）：自由录制照样能开始，等正片
    expect(checkClipStart({ mode: 'free' }, { ...c, duration: Number.NaN, currentTime: 0 })).toBeUndefined();
    expect(checkClipStart({ mode: 'free' }, { ...c, videoId: null })).toContain('不是爱奇艺的播放页');
  });
  it('Capture：广告时不截；受保护、画面没准备好、不是播放页时说明原因', () => {
    const ctx: ClipCaptureContext = { site: 'iqiyi', enabled: true, videoId: VID, hasVideo: true, ad: false, drm: false, ready: true };
    expect(checkCapture(ctx)).toBeUndefined();
    expect(checkCapture({ ...ctx, ad: true })).toContain('广告');
    expect(checkCapture({ ...ctx, drm: true })).toContain('DRM');
    expect(checkCapture({ ...ctx, ready: false })).toContain('画面还没准备好');
    expect(checkCapture({ ...ctx, videoId: null })).toContain('不是爱奇艺的播放页');
  });
  it('片头广告（和正片用同一个 <video> 放，一组好几条）：录制等着，放完接着录；换一集或自动播下一集时这一段结束', () => {
    const control: ClipControl = { mode: 'free', videoId: VID1, recordedSec: 0, bytes: 0, maxSec: 600, maxBytes: CLIPS.maxBytes, userPaused: false };
    // 广告在放：这个 <video> 的进度、时长都是广告的
    const ad: ClipSample = { videoId: VID1, currentTime: 12, paused: false, ended: false, seeking: false, ready: true, ad: true, visible: true, duration: 30 };
    expect(decideClip(control, ad)).toEqual({ kind: 'wait', why: 'ad' });
    // 一条广告放到头（万一报"播完"）、两条之间 <video> 清空着：都还是广告，不算视频播完
    expect(decideClip(control, { ...ad, currentTime: 30, ended: true })).toEqual({ kind: 'wait', why: 'ad' });
    expect(decideClip(control, { ...ad, currentTime: 0, paused: true, ready: false, duration: Number.NaN })).toEqual({ kind: 'wait', why: 'ad' });
    // 倒计时撤掉、正片还没换上来的一瞬间：等着，不录
    expect(decideClip(control, { ...ad, ad: false, currentTime: 0, paused: true, ready: false, duration: Number.NaN }).kind).toBe('wait');
    // 正片换上来了
    const main: ClipSample = { ...ad, ad: false, currentTime: 0.4, duration: 1199 };
    expect(decideClip(control, main)).toEqual({ kind: 'record' });
    const recording = { ...control, recordedSec: 4, bytes: 1000 };
    // 换一集、自动播下一集：网址里的视频 ID 变了（<video> 还是同一个）
    expect(decideClip(recording, { ...main, videoId: VID2 })).toEqual({ kind: 'stop', reason: 'video-changed' });
    // 离开播放页（回到首页）：认不出 ID
    expect(decideClip(recording, { ...main, videoId: null })).toEqual({ kind: 'stop', reason: 'video-changed' });
    expect(decideClip(recording, { ...main, currentTime: 1199, ended: true })).toEqual({ kind: 'stop', reason: 'ended' });
  });

  it('录制记录：ID 与链接对得上才收，链接规范化；站点由后台定，不信记录自己写的', () => {
    const raw = { ...record, url: `${PAGE}?e2=abc&qyTrace=def`, site: 'youtube' };
    expect(sanitizeClipRecord(raw, 'iqiyi')).toEqual({ ...record, site: 'iqiyi', url: PAGE });
    // 对不上：别的集、别的域名、专辑介绍页、没有链接、ID 不是字符串
    expect(sanitizeClipRecord({ ...raw, url: `https://www.iqiyi.com/v_${VID1}.html` }, 'iqiyi')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: `https://evil.example/v_${VID}.html` }, 'iqiyi')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: 'https://www.iqiyi.com/a_19rrhb3xvl.html' }, 'iqiyi')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: undefined }, 'iqiyi')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, videoId: 12345 }, 'iqiyi')).toBeNull();
    // 同样的记录从腾讯视频页面、优酷页面送来：链接对不上，不收
    expect(sanitizeClipRecord(raw, 'qq')).toBeNull();
    expect(sanitizeClipRecord(raw, 'youku')).toBeNull();
  });
  it('回到这个视频：用记录里的链接；万一没有链接，按 ID 拼出播放页', () => {
    expect(clipWatchUrl({ site: 'iqiyi', videoId: VID, url: PAGE, start: 40 })).toBe(PAGE);
    expect(clipWatchUrl({ site: 'iqiyi', videoId: VID, start: 40 })).toBe(PAGE);
  });
  it('后台：爱奇艺的片段存进本地，带上站点和链接', async () => {
    const ctx = { kv: memoryKV(), locker: memoryLocker() } as unknown as AppContext;
    const saved = await recordSavedClip(ctx, { ...record, url: `${PAGE}?e2=abc&qyTrace=def` }, 'iqiyi');
    expect(saved).toMatchObject({ site: 'iqiyi', videoId: VID, url: PAGE });
    expect((await stores.clipLog.read(ctx.kv)).map((x) => x.id)).toEqual(['clip_iqiyi']);
  });

  it('片源刚换上来、又从头放起的那零点几秒先按广告对待（倒计时比广告的第一帧晚出来 0.1 秒左右）', () => {
    const fresh = { hasSrc: true, sinceMs: 0, currentTime: 0, duration: Number.NaN };
    // 广告刚换上来：时长还不知道、知道了是 15 / 30 秒，都先等着
    expect(iqiyiFreshSource(fresh)).toBe(true);
    expect(iqiyiFreshSource({ ...fresh, sinceMs: 120, currentTime: 0.12, duration: 15.04 })).toBe(true);
    expect(iqiyiFreshSource({ ...fresh, sinceMs: CLIPS.iqiyiFreshSourceMs - 1, currentTime: 0.4, duration: 30 })).toBe(true);
    // 等够了倒计时还没出来：不是认得出的广告，照常录
    expect(iqiyiFreshSource({ ...fresh, sinceMs: CLIPS.iqiyiFreshSourceMs, currentTime: 0.45, duration: 30 })).toBe(false);
    expect(iqiyiFreshSource({ ...fresh, sinceMs: 5000, duration: 30 })).toBe(false);
  });

  it('不该等的时候不等：长视频时长一出来就放行；回到正片中间、拖过进度；第一次看到；片源清空着', () => {
    const fresh = { hasSrc: true, sinceMs: 0, currentTime: 0, duration: Number.NaN };
    // 广告放完正片换上来（45 分钟的一集）：时长一出来就放行，开头一帧不少录
    expect(iqiyiFreshSource({ ...fresh, sinceMs: 30, duration: 2700 })).toBe(false);
    expect(iqiyiFreshSource({ ...fresh, duration: CLIPS.iqiyiAdMaxSec })).toBe(false);
    // 比它短的正片（预告、短片）：开头等那零点几秒
    expect(iqiyiFreshSource({ ...fresh, duration: CLIPS.iqiyiAdMaxSec - 1 })).toBe(true);
    // 广告放完回到正片中间（片中广告）、从续播位置开始放：位置不在开头，不等
    expect(iqiyiFreshSource({ ...fresh, currentTime: 600 })).toBe(false);
    expect(iqiyiFreshSource({ ...fresh, currentTime: 0.5, duration: 60 })).toBe(false);
    // 第一次看到这个片源（不知道它放了多久）：录制脚本给的是无穷大
    expect(iqiyiFreshSource({ ...fresh, sinceMs: Number.POSITIVE_INFINITY })).toBe(false);
    // 两条广告之间、换成正片之前 <video> 清空着：没有东西可录，不算（这时靠的是倒计时还在）
    expect(iqiyiFreshSource({ ...fresh, hasSrc: false })).toBe(false);
    // 时间读不出来时不等：宁可漏判，也不一直不录
    expect(iqiyiFreshSource({ ...fresh, sinceMs: Number.NaN })).toBe(false);
    expect(iqiyiFreshSource({ ...fresh, currentTime: Number.NaN })).toBe(false);
  });
});

describe('芒果TV（www.mgtv.com）', () => {
  // 2026-12-28 实测的 ID：用户举的例子（《美顺与长生》第 1 集）、《你好，星期六》的一期、跨年晚会
  const VID = '24931282';
  const PAGE = `https://www.mgtv.com/b/801520/${VID}.html`;
  const record = {
    id: 'clip_mgtv',
    videoId: VID,
    title: '美顺与长生 第1集',
    mode: 'free',
    start: 40,
    end: 70,
    durationSec: 30,
    bytes: 3_800_000,
    format: 'WebM（VP9 + Opus）',
    fileName: '美顺与长生 第1集_00m40s-01m10s.webm',
    burned: false,
    savedAt: 1_700_000_000_000,
  };

  it('判断站点：只认 www.mgtv.com 本身；别的芒果TV域名不算', () => {
    expect(isMgtvPage(PAGE)).toBe(true);
    expect(isMgtvPage('https://www.mgtv.com/')).toBe(true);
    expect(isMgtvPage('https://www.mgtv.com/tv/')).toBe(true);
    for (const url of [`https://m.mgtv.com/b/801520/${VID}.html`, `https://mgtv.com/b/801520/${VID}.html`, `https://www.mgtv.com.evil.example/b/801520/${VID}.html`]) expect(isMgtvPage(url)).toBe(false);
  });
  it('播放页的网址 → 视频 ID 与规范链接：来源标记去掉', () => {
    expect(parseMgtvUrl(PAGE)).toEqual({ id: VID, url: PAGE });
    expect(parseMgtvUrl(`${PAGE}?fpa=1684&fpos=&lastp=ch_home#comment`)).toEqual({ id: VID, url: PAGE });
    expect(parseMgtvUrl('https://www.mgtv.com/b/822501/24924866.html')?.id).toBe('24924866');
    expect(parseMgtvUrl('https://www.mgtv.com/l/100047174/24928611.html?lastp=ch_show')).toEqual({ id: '24928611', url: 'https://www.mgtv.com/l/100047174/24928611.html' });
    expect(parseMgtvUrl(`https://www.mgtv.com/s/${VID}.html`)).toEqual({ id: VID, url: `https://www.mgtv.com/s/${VID}.html` });
  });
  it('不是播放页（首页、频道页、片库、专辑页）、别的域名、写法不对的都不认', () => {
    for (const url of [
      'https://www.mgtv.com/',
      'https://www.mgtv.com/tv/',
      'https://www.mgtv.com/lib/2?lastp=ch_tv',
      'https://www.mgtv.com/h/801520.html',
      'https://www.mgtv.com/b/801520.html',
      `https://www.mgtv.com/b/${VID}.html`,
      `https://www.mgtv.com/b/801520/${VID}`,
      `https://www.mgtv.com/b/801520/${VID}.html/x`,
      `https://www.mgtv.com/s/801520/${VID}.html`,
      `https://www.mgtv.com/x/b/801520/${VID}.html`,
      'https://www.mgtv.com/b/801520/abc.html',
      `https://www.mgtv.com/so?k=/b/801520/${VID}.html`,
      `https://m.mgtv.com/b/801520/${VID}.html`,
      `http://www.mgtv.com/b/801520/${VID}.html`,
      `https://www.mgtv.com@evil.example/b/801520/${VID}.html`,
      '不是网址',
    ])
      expect(parseMgtvUrl(url)).toBeUndefined();
  });
  it('标题：片名和集数都在页面标题里，只去掉结尾的站名；只有站名时为空', () => {
    expect(titleFromDocumentTitle('美顺与长生 第1集 - 芒果TV-天生青春', 'mgtv')).toBe('美顺与长生 第1集');
    expect(titleFromDocumentTitle('追剧团：刘浩存现场送擀面杖 - 美顺与长生 - 芒果TV-天生青春', 'mgtv')).toBe('追剧团：刘浩存现场送擀面杖 - 美顺与长生');
    expect(titleFromDocumentTitle('(2) 某部电影 - 芒果TV', 'mgtv')).toBe('某部电影');
    expect(titleFromDocumentTitle('没有站名的标题', 'mgtv')).toBe('没有站名的标题');
    expect(titleFromDocumentTitle('芒果TV-天生青春', 'mgtv')).toBe('');
    expect(titleFromDocumentTitle('芒果TV', 'mgtv')).toBe('');
    expect(titleFromDocumentTitle('', 'mgtv')).toBe('');
    // 别的站的规则不串
    expect(titleFromDocumentTitle('美顺与长生 第1集 - 芒果TV-天生青春', 'qq')).toBe('美顺与长生 第1集 - 芒果TV-天生青春');
  });
  it('文件名：标题_起点-终点；没有标题时用 mgtv-ID', () => {
    expect(clipFileName('美顺与长生 第1集', VID, 40, 70, 'webm', 'mgtv')).toBe('美顺与长生 第1集_00m40s-01m10s.webm');
    expect(clipFileName(undefined, VID, 5, 15, 'mp4', 'mgtv')).toBe(`mgtv-${VID}_00m05s-00m15s.mp4`);
  });
  it('广告层里的一块算不算在放广告：有广告的 <video>、或已有别的内容就算；空着、藏着、只有片中广告前的倒计时不算', () => {
    const s = { shown: true, hasVideo: false, empty: false, countdown: false };
    expect(mgtvAdStage({ ...s, hasVideo: true })).toBe(true);
    expect(mgtvAdStage(s)).toBe(true);
    expect(mgtvAdStage({ ...s, empty: true })).toBe(false);
    expect(mgtvAdStage({ ...s, countdown: true })).toBe(false);
    // 倒计时还没撤、广告的 <video> 已经来了：算广告
    expect(mgtvAdStage({ ...s, countdown: true, hasVideo: true })).toBe(true);
    expect(mgtvAdStage({ ...s, shown: false, hasVideo: true })).toBe(false);
  });
  it('不能录的原因用人话说：不是播放页 / 没找到视频 / 片头广告放着、正片还没出来（录制、截图、前进后退、播放都一样）', () => {
    expect(clipUnavailable('mgtv', { enabled: true, videoId: null, hasVideo: false })).toContain('不是芒果TV的播放页');
    expect(clipUnavailable('mgtv', { enabled: true, videoId: VID, hasVideo: false })).toContain('没找到播放器里的视频');
    expect(clipUnavailable('mgtv', { enabled: true, videoId: VID, hasVideo: true })).toBeUndefined();
    const pre = { site: 'mgtv' as const, enabled: true, videoId: VID, hasVideo: false, prerollOnly: true };
    const why = '正在放片头广告，正片还没出来：等广告放完再试';
    expect(clipUnavailable('mgtv', pre)).toBe(why);
    expect(checkClipStart({ mode: 'free' }, { ...pre, busy: false, duration: Number.NaN, currentTime: 0, ended: false, maxSec: 600 })).toBe(why);
    expect(checkCapture({ ...pre, ad: true, drm: false, ready: false })).toBe(why);
    // 不在播放页时先说这个
    expect(clipUnavailable('mgtv', { ...pre, videoId: null })).toContain('不是芒果TV的播放页');
  });
  it('录制记录：ID 与链接对得上才收，链接规范化；回到这个视频用记录里的链接，没有链接时回首页', () => {
    const raw = { ...record, url: `${PAGE}?fpa=1684&lastp=ch_home`, site: 'youtube' };
    expect(sanitizeClipRecord(raw, 'mgtv')).toEqual({ ...record, site: 'mgtv', url: PAGE });
    expect(sanitizeClipRecord({ ...raw, url: 'https://www.mgtv.com/b/801520/24931283.html' }, 'mgtv')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: `https://evil.example/b/801520/${VID}.html` }, 'mgtv')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: undefined }, 'mgtv')).toBeNull();
    expect(sanitizeClipRecord(raw, 'iqiyi')).toBeNull();
    expect(clipWatchUrl({ site: 'mgtv', videoId: VID, url: PAGE, start: 40 })).toBe(PAGE);
    expect(clipWatchUrl({ site: 'mgtv', videoId: VID, start: 40 })).toBe('https://www.mgtv.com/');
  });
  it('后台：芒果TV的片段存进本地，带上站点和链接', async () => {
    const ctx = { kv: memoryKV(), locker: memoryLocker() } as unknown as AppContext;
    const saved = await recordSavedClip(ctx, { ...record, url: `${PAGE}?fpa=1684` }, 'mgtv');
    expect(saved).toMatchObject({ site: 'mgtv', videoId: VID, url: PAGE });
  });
});

describe('YouTube Shorts', () => {
  const ID = 'aB3dE6gH9jK';
  it('Shorts 的视频在 #shorts-player 里；播放页、直播在 #movie_player 里；不是视频页时不找', () => {
    expect(youtubePlayerId(`https://www.youtube.com/shorts/${ID}`)).toBe('shorts-player');
    expect(youtubePlayerId(`https://www.youtube.com/shorts/${ID}?feature=share`)).toBe('shorts-player');
    expect(youtubePlayerId(`https://www.youtube.com/watch?v=${ID}&t=30s`)).toBe('movie_player');
    expect(youtubePlayerId(`https://www.youtube.com/live/${ID}`)).toBe('movie_player');
    expect(youtubePlayerId('https://www.youtube.com/')).toBeUndefined();
    expect(youtubePlayerId('https://www.youtube.com/shorts/')).toBeUndefined();
    expect(youtubePlayerId('https://www.youtube.com/feed/subscriptions')).toBeUndefined();
    expect(youtubePlayerId('not a url')).toBeUndefined();
  });
  it('Shorts 能录、能截：不再说"暂不支持"；Shorts 播放器里还没有视频时说清楚', () => {
    expect(clipUnavailable('youtube', { enabled: true, videoId: ID, hasVideo: true })).toBeUndefined();
    expect(clipUnavailable('youtube', { enabled: true, videoId: ID, hasVideo: false })).toContain('没找到播放器里的视频');
    const start: ClipStartContext = { site: 'youtube', enabled: true, videoId: ID, hasVideo: true, busy: false, duration: 14.98, currentTime: 3, ended: false, maxSec: 600 };
    expect(checkClipStart({ mode: 'free' }, start)).toBeUndefined();
    expect(checkClipStart({ mode: 'range', start: 2, end: 9 }, start)).toBeUndefined();
    const shot: ClipCaptureContext = { site: 'youtube', enabled: true, videoId: ID, hasVideo: true, ad: false, drm: false, ready: true };
    expect(checkCapture(shot)).toBeUndefined();
    expect(checkCapture({ ...shot, ad: true })).toContain('广告');
  });
  it('放到结尾自己从头再放：自由录制录完这一遍就结束，时间段的终点写过了头也只录一遍', () => {
    // 播放器跳回开头（loop 属性或播放器自己跳）时，每 100 毫秒看一次：上一轮离结尾不到半秒，这一轮回到了开头
    const looped = loopedToStart(14.93, 0.04, 14.98);
    expect(looped).toBe(true);
    const control: ClipControl = { mode: 'free', videoId: ID, recordedSec: 11, bytes: 1000, maxSec: 600, maxBytes: 1e9, userPaused: false };
    const sample: ClipSample = { videoId: ID, currentTime: 0.04, paused: false, ended: looped, seeking: false, ready: true, ad: false, visible: true, duration: 14.98 };
    expect(decideClip(control, sample)).toEqual({ kind: 'stop', reason: 'ended' });
    expect(decideClip({ ...control, mode: 'range', start: 3, end: 20 }, sample)).toEqual({ kind: 'stop', reason: 'range-end' });
    // 划到下一条 Short：网址里的 ID 变了，这一段结束
    expect(decideClip(control, { ...sample, ended: false, currentTime: 0.5, videoId: 'zY9xW8vU7tS' })).toEqual({ kind: 'stop', reason: 'video-changed' });
    // Shorts 播放器给的广告：和播放页一样，播放器带 ad-showing 时暂停
    expect(decideClip(control, { ...sample, ended: false, currentTime: 5, ad: true })).toEqual({ kind: 'wait', why: 'ad' });
  });
  it('文件名和回到这一段的链接与播放页一样：标题去掉" - YouTube"，链接是 watch?v=…&t=…（Shorts 的网址不认时间参数）', () => {
    expect(titleFromDocumentTitle('(3) 一分钟看懂 GPU #shorts - YouTube')).toBe('一分钟看懂 GPU #shorts');
    expect(clipFileName('一分钟看懂 GPU #shorts', ID, 2, 14.9, 'mp4')).toBe('一分钟看懂 GPU #shorts_00m02s-00m14s.mp4');
    expect(clipWatchUrl({ videoId: ID, start: 2.6 })).toBe(`https://www.youtube.com/watch?v=${ID}&t=2s`);
  });
});

describe('设置', () => {
  it('默认：启用、不烧录字幕、停止后直接保存、单段 10 分钟、快进 / 后退 1 分钟；旧数据没有这一节也能读', () => {
    expect(DEFAULT_SETTINGS.clips).toEqual({ enabled: true, burnSubtitles: false, autoSave: true, maxMinutes: 10, jumpSec: 60, jumpUnit: 'min' });
    expect(mergeSettings({ subtitles: { enabled: false } }).clips).toEqual(DEFAULT_SETTINGS.clips);
    expect(mergeSettings({ clips: { burnSubtitles: true } }).clips).toEqual({ ...DEFAULT_SETTINGS.clips, burnSubtitles: true });
  });
});

describe('得到网页版（www.dedao.cn）', () => {
  // 2026-12-31 实测的长度：直播 ID 64 位、课节 ID 30 位，都是字母数字；这里的 ID 是编的
  const LIVE = 'Lv2027'.padEnd(64, 'aB3');
  const LESSON = 'Le1000'.padEnd(30, 'qW5');
  const ROOM = `https://www.dedao.cn/live/detail?id=${LIVE}`;
  const PAGE = `https://www.dedao.cn/course/article?id=${LESSON}`;
  const record = {
    id: 'clip_dedao',
    videoId: LIVE,
    title: '罗振宇2027“时间的朋友”跨年演讲',
    mode: 'free',
    start: 40,
    end: 70,
    durationSec: 30,
    bytes: 3_800_000,
    format: 'WebM（VP9 + Opus）',
    fileName: '罗振宇2027“时间的朋友”跨年演讲_00m40s-01m10s.webm',
    burned: false,
    savedAt: 1_700_000_000_000,
  };

  it('判断站点：只认 www.dedao.cn 本身', () => {
    for (const url of [ROOM, PAGE, 'https://www.dedao.cn/', 'https://www.dedao.cn/activity#/activity/index?aid=6b07cf83b6b0451d5549b611']) expect(isDedaoPage(url)).toBe(true);
    for (const url of [`https://m.dedao.cn/live/detail?id=${LIVE}`, `https://dedao.cn/live/detail?id=${LIVE}`, `https://www.dedao.cn.evil.example/live/detail?id=${LIVE}`]) expect(isDedaoPage(url)).toBe(false);
  });
  it('直播间、课节页的网址 → ID 与规范链接：只留 id', () => {
    expect(parseDedaoUrl(ROOM)).toEqual({ id: LIVE, url: ROOM, kind: 'live' });
    expect(parseDedaoUrl(`https://www.dedao.cn/live/detail?from=home&id=${LIVE}&source=share#chat`)).toEqual({ id: LIVE, url: ROOM, kind: 'live' });
    expect(parseDedaoUrl(`https://www.dedao.cn/live/detail/?id=${LIVE}`)).toEqual({ id: LIVE, url: ROOM, kind: 'live' });
    expect(parseDedaoUrl(`${PAGE}&foo=1`)).toEqual({ id: LESSON, url: PAGE, kind: 'lesson' });
  });
  it('活动页、首页、课程目录、分享页、别的域名、写法不对的都不认', () => {
    for (const url of [
      'https://www.dedao.cn/',
      'https://www.dedao.cn/activity#/activity/index?aid=6b07cf83b6b0451d5549b611&sceneType=h5',
      `https://www.dedao.cn/activity?id=${LIVE}#/live/detail?id=${LIVE}`,
      `https://www.dedao.cn/course/detail?id=${LESSON}`,
      `https://www.dedao.cn/share/course/article?id=${LESSON}`,
      `https://www.dedao.cn/ebook/detail?id=${LIVE}`,
      'https://www.dedao.cn/live/detail',
      'https://www.dedao.cn/live/detail?id=',
      'https://www.dedao.cn/live/detail?id=abc',
      `https://www.dedao.cn/live/detail?id=${LIVE.slice(0, 40)}%2F..%2F`,
      'https://www.dedao.cn/constructor?id=' + LIVE,
      `http://www.dedao.cn/live/detail?id=${LIVE}`,
      `https://www.dedao.cn@evil.example/live/detail?id=${LIVE}`,
      '不是网址',
    ])
      expect(parseDedaoUrl(url)).toBeUndefined();
  });
  it('标题：课节页去掉结尾的站名；全站通用的那一句（直播间、首页、刚换页时）为空', () => {
    expect(titleFromDocumentTitle('公元1000年：宋代如何走出五代阴影？ - 得到APP', 'dedao')).toBe('公元1000年：宋代如何走出五代阴影？');
    expect(titleFromDocumentTitle('(3) 导读 - 第一讲 - 得到APP', 'dedao')).toBe('导读 - 第一讲');
    expect(titleFromDocumentTitle('得到APP - 知识就是力量，知识就在得到', 'dedao')).toBe('');
    expect(titleFromDocumentTitle('得到APP', 'dedao')).toBe('');
    expect(titleFromDocumentTitle('', 'dedao')).toBe('');
    // 标题自己以"得到"开头的不误伤；别的站的规则不串
    expect(titleFromDocumentTitle('得到一个好习惯的方法 - 得到APP', 'dedao')).toBe('得到一个好习惯的方法');
    expect(titleFromDocumentTitle('导读 - 得到APP', 'mgtv')).toBe('导读 - 得到APP');
  });
  it('没有标题时文件名用 dedao-ID', () => {
    expect(clipFileName(undefined, LESSON, 5, 15, 'mp4', 'dedao')).toBe(`dedao-${LESSON}_00m05s-00m15s.mp4`);
  });
  it('不能录的原因用人话说：不在直播间（告诉怎么进）/ 还没开播、只有音频的课', () => {
    const away = clipUnavailable('dedao', { enabled: true, videoId: null, hasVideo: false });
    expect(away).toContain('不是得到的直播间');
    expect(away).toContain('查看直播');
    const waiting = clipUnavailable('dedao', { enabled: true, videoId: LIVE, hasVideo: false });
    expect(waiting).toContain('还没开播');
    expect(waiting).toContain('只有音频或文稿');
    expect(clipUnavailable('dedao', { enabled: true, videoId: LIVE, hasVideo: true })).toBeUndefined();
  });
  it('正在直播（时长 Infinity）：两种录法都不因时长卡住', () => {
    const start: ClipStartContext = { site: 'dedao', enabled: true, videoId: LIVE, hasVideo: true, busy: false, duration: Number.POSITIVE_INFINITY, currentTime: 5000, ended: false, maxSec: 600 };
    expect(checkClipStart({ mode: 'free' }, start)).toBeUndefined();
    expect(checkClipStart({ mode: 'range', start: 4990, end: 5020 }, start)).toBeUndefined();
  });
  it('录制记录：ID 与链接对得上才收，链接规范化；回到这场直播（这节课）用记录里的链接，没有链接时回首页', () => {
    const raw = { ...record, url: `${ROOM}&from=home`, site: 'youtube' };
    expect(sanitizeClipRecord(raw, 'dedao')).toEqual({ ...record, site: 'dedao', url: ROOM });
    expect(sanitizeClipRecord({ ...raw, url: PAGE }, 'dedao')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: `https://evil.example/live/detail?id=${LIVE}` }, 'dedao')).toBeNull();
    expect(sanitizeClipRecord({ ...raw, url: undefined }, 'dedao')).toBeNull();
    expect(sanitizeClipRecord(raw, 'mgtv')).toBeNull();
    expect(clipWatchUrl({ site: 'dedao', videoId: LIVE, url: ROOM, start: 40 })).toBe(ROOM);
    expect(clipWatchUrl({ site: 'dedao', videoId: LIVE, start: 40 })).toBe('https://www.dedao.cn/');
  });
  it('后台：得到的片段存进本地，带上站点和链接', async () => {
    const ctx = { kv: memoryKV(), locker: memoryLocker() } as unknown as AppContext;
    const saved = await recordSavedClip(ctx, { ...record, url: `${ROOM}&from=home` }, 'dedao');
    expect(saved).toMatchObject({ site: 'dedao', videoId: LIVE, url: ROOM });
  });
});
