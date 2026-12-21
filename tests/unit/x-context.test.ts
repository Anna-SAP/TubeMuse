// X 上下文解读（DECISIONS §118）：类型判定（只凭结构信号）、连接线的几何判定、网址、串帖里带上哪几条、
// 页面交来的内容的校验、"缺了什么"的清单、提示词（缺的上下文明确写出来、不发链接和 ID）、三行结果的解析，
// 以及解读服务（只调一次大模型、记账、失败说人话、不泄漏 Key）。全部用假的 fetch，不发真实网络请求。
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, LLM_TASKS, X_CONTEXT } from '../../src/config/defaults';
import { ENDPOINTS } from '../../src/config/endpoints';
import { X_CONTEXT_SCHEMA, buildXContextPrompt } from '../../src/core/prompts';
import {
  X_INTERPRET_LINES,
  X_KIND_LABEL,
  X_THREAD_MIDDLE_HINT,
  classifyXCard,
  connectorSide,
  isXTimelineUrl,
  parseXInterpretation,
  pickThreadContext,
  sanitizeXInterpretInput,
  sanitizeXInterpretReply,
  xBadgeTitle,
  xContextGaps,
  xCostNote,
  xHandleFromHref,
  xInterpretable,
  xStatusIdFromHref,
  type XCardSignals,
  type XInterpretInput,
  type XThreadCard,
} from '../../src/core/x-context';
import type { AppContext } from '../../src/services/context';
import { mergeSettings, stores } from '../../src/services/repo';
import { memoryKV, memoryLocker } from '../../src/services/storage';
import { interpretXPost } from '../../src/services/x-context-service';
import { fakeSecret } from './fake-secrets';
import { NOW } from './helpers';

const NONE: XCardSignals = { repostContext: false, replyRow: false, quoteCard: false, connectorAbove: false, connectorBelow: false, permalink: true };
const sig = (over: Partial<XCardSignals>): XCardSignals => ({ ...NONE, ...over });
const X = ['https://x.com/'];

describe('类型徽章：只凭 DOM 结构信号判定', () => {
  it('五种类型各自的信号', () => {
    expect(classifyXCard(NONE).kind).toBe('standalone');
    expect(classifyXCard(sig({ replyRow: true })).kind).toBe('reply');
    expect(classifyXCard(sig({ quoteCard: true })).kind).toBe('quote');
    expect(classifyXCard(sig({ repostContext: true })).kind).toBe('repost');
    expect(classifyXCard(sig({ connectorAbove: true, connectorBelow: true })).kind).toBe('thread-middle');
  });

  it('头像上方有连接线（接在上一条下面）是回复；只有下方有连接线（串帖 / 对话的第一条）仍是独立帖', () => {
    expect(classifyXCard(sig({ connectorAbove: true })).kind).toBe('reply');
    const first = classifyXCard(sig({ connectorBelow: true }));
    expect(first.kind).toBe('standalone');
    expect(first.basis.join()).toContain('头像下方有连接线');
  });

  it('信号同时出现时的先后：转发 > 串帖中段 > 回复 > 引用', () => {
    expect(classifyXCard(sig({ repostContext: true, quoteCard: true, replyRow: true, connectorAbove: true, connectorBelow: true })).kind).toBe('repost');
    expect(classifyXCard(sig({ connectorAbove: true, connectorBelow: true, replyRow: true, quoteCard: true })).kind).toBe('thread-middle');
    expect(classifyXCard(sig({ replyRow: true, quoteCard: true })).kind).toBe('reply');
    expect(classifyXCard(sig({ connectorAbove: true, quoteCard: true })).kind).toBe('reply');
    // 被盖过去的信号也写在依据里
    expect(classifyXCard(sig({ repostContext: true, quoteCard: true })).basis).toEqual(['卡片顶上有转发提示行', '有内嵌的引用卡片']);
  });

  it('抓到了卡片但信号不够：未知（没找到头像 / 没有帖子链接）；有正面信号时照样判定', () => {
    const noAvatar = classifyXCard(sig({ connectorAbove: null, connectorBelow: null }));
    expect(noAvatar.kind).toBe('unknown');
    expect(noAvatar.basis.join()).toContain('没找到头像');
    const ad = classifyXCard(sig({ permalink: false }));
    expect(ad.kind).toBe('unknown');
    expect(ad.basis.join()).toContain('没有带发布时间的帖子链接');
    // 看到了就是看到了：没有头像也能认出引用、回复、转发
    expect(classifyXCard(sig({ connectorAbove: null, connectorBelow: null, quoteCard: true })).kind).toBe('quote');
    expect(classifyXCard(sig({ connectorAbove: null, connectorBelow: null, replyRow: true })).kind).toBe('reply');
    expect(classifyXCard(sig({ permalink: false, repostContext: true })).kind).toBe('repost');
  });

  it('信号里没有任何来自正文的东西；每种类型都有标签，悬停提示写明"只看页面结构"', () => {
    expect(Object.keys(NONE).sort()).toEqual(['connectorAbove', 'connectorBelow', 'permalink', 'quoteCard', 'replyRow', 'repostContext']);
    expect(X_KIND_LABEL).toEqual({ standalone: '独立帖', reply: '回复', quote: '引用', repost: '转发', 'thread-middle': '串帖中段', unknown: '未知' });
    expect(X_THREAD_MIDDLE_HINT).toBe('这是串帖中间一条');
    expect(xBadgeTitle(classifyXCard(sig({ quoteCard: true })))).toBe('TubeMuse：引用。只看页面结构，不看正文——有内嵌的引用卡片');
    expect(xBadgeTitle(classifyXCard(sig({ permalink: false })))).toContain('类型判定不了');
  });
});

describe('串帖连接线：头像正上方 / 正下方的竖细线', () => {
  const avatar = { left: 16, top: 100, right: 56, bottom: 140 };
  it('上面的、下面的', () => {
    expect(connectorSide({ left: 35, top: 88, right: 37, bottom: 96 }, avatar)).toBe('above');
    expect(connectorSide({ left: 35, top: 144, right: 37, bottom: 300 }, avatar)).toBe('below');
    // 贴着头像边缘（差一两个像素）也算
    expect(connectorSide({ left: 35, top: 90, right: 37, bottom: 102 }, avatar)).toBe('above');
    expect(connectorSide({ left: 35, top: 138, right: 37, bottom: 300 }, avatar)).toBe('below');
  });
  it('太宽的、太短的、不在头像那一列的、和头像重叠的都不算', () => {
    expect(connectorSide({ left: 30, top: 88, right: 42, bottom: 96 }, avatar)).toBeUndefined();
    expect(connectorSide({ left: 35, top: 95, right: 37, bottom: 96 }, avatar)).toBeUndefined();
    expect(connectorSide({ left: 200, top: 144, right: 202, bottom: 300 }, avatar)).toBeUndefined();
    expect(connectorSide({ left: 35, top: 110, right: 37, bottom: 130 }, avatar)).toBeUndefined();
    expect(connectorSide({ left: 35, top: 88, right: 35, bottom: 96 }, avatar)).toBeUndefined();
    expect(connectorSide({ left: 35, top: 88, right: 37, bottom: 96 }, { left: 0, top: 0, right: 0, bottom: 0 })).toBeUndefined();
  });
});

describe('网址', () => {
  it('只认首页时间线', () => {
    expect(X_CONTEXT.timelinePaths).toEqual(['home']);
    expect(isXTimelineUrl('https://x.com/home', X)).toBe(true);
    expect(isXTimelineUrl('https://x.com/home/', X)).toBe(true);
    expect(isXTimelineUrl('https://x.com/home?foo=1#bar', X)).toBe(true);
    for (const u of ['https://x.com/', 'https://x.com/explore', 'https://x.com/elonmusk', 'https://x.com/elonmusk/status/123456', 'https://x.com/search?q=home', 'https://x.com/i/bookmarks', 'https://example.com/home', 'not a url'])
      expect(isXTimelineUrl(u, X), u).toBe(false);
  });
  it('主页链接 → 用户名；帖子链接 → 帖子 ID', () => {
    expect(xHandleFromHref('https://x.com/ai_for_success', X)).toBe('ai_for_success');
    expect(xHandleFromHref('https://x.com/jxnlco/', X)).toBe('jxnlco');
    for (const u of ['https://x.com/home', 'https://x.com/i/status/1', 'https://x.com/a/status/123456', 'https://x.com/hashtag/ai', 'https://x.com/search?q=x', 'https://evil.example/elonmusk', 'https://x.com/name-with-dash', 'https://x.com/this_name_is_way_too_long'])
      expect(xHandleFromHref(u, X), u).toBeUndefined();
    expect(xStatusIdFromHref('https://x.com/jxnlco/status/2130000000000000001', X)).toBe('2130000000000000001');
    expect(xStatusIdFromHref('https://x.com/jxnlco/status/2130000000000000001?s=20', X)).toBe('2130000000000000001');
    for (const u of ['https://x.com/jxnlco/status/2130000000000000001/analytics', 'https://x.com/jxnlco/status/2130000000000000001/photo/1', 'https://x.com/jxnlco', 'https://evil.example/a/status/2130000000000000001'])
      expect(xStatusIdFromHref(u, X), u).toBeUndefined();
  });
});

describe('解读时带上哪几条：只取已经在页面上、用连接线连着的', () => {
  const c = (handle: string, above: boolean, below: boolean, adjacentToPrev = true): XThreadCard => ({ handle, connectorAbove: above, connectorBelow: below, adjacentToPrev });

  it('串帖中段：上一条是它接着的那条，再往上、往下只带同一作者的', () => {
    const cards = [c('other', false, false, false), c('me', false, true), c('me', true, true), c('me', true, true), c('me', true, true), c('me', true, false)];
    expect(pickThreadContext(cards, 3)).toEqual({ parent: 2, before: [1], after: [4, 5], parentMissing: false, nextMissing: false });
    // 大小写不同也是同一个人
    const mixed = [c('Me', false, true, false), c('me', true, true), c('ME', true, false)];
    expect(pickThreadContext(mixed, 1)).toEqual({ parent: 0, before: [], after: [2], parentMissing: false, nextMissing: false });
  });

  it('回复别人：上面连着的那一条是回复对象，不论作者；别人的帖子不算"同一作者相邻的"', () => {
    const cards = [c('asker', false, true, false), c('answerer', true, true), c('asker', true, false)];
    expect(pickThreadContext(cards, 1)).toEqual({ parent: 0, before: [], after: [], parentMissing: false, nextMissing: false });
    // 再往上的同一作者的帖子，中间隔着别人的就不带
    const mixed = [c('me', false, true, false), c('other', true, true), c('me', true, false)];
    expect(pickThreadContext(mixed, 2)).toEqual({ parent: 1, before: [], after: [], parentMissing: false, nextMissing: false });
  });

  it('上一条 / 下一条没有渲染在页面上（中间隔着"显示更多"，或者根本不在）：记成缺失，不去找', () => {
    const gap = [c('a', false, true, false), c('b', true, true, false)];
    expect(pickThreadContext(gap, 1)).toEqual({ before: [], after: [], parentMissing: true, nextMissing: true });
    expect(pickThreadContext([c('a', true, false, false)], 0).parentMissing).toBe(true);
    // 紧挨着但上一条下面没有连接线：也不算连着
    expect(pickThreadContext([c('a', false, false, false), c('a', true, false)], 1).parentMissing).toBe(true);
  });

  it('每边最多带几条；没有连接线的什么都不带；越界不出错', () => {
    const long = Array.from({ length: 12 }, (_, i) => c('me', i > 0, i < 11, i > 0));
    const pick = pickThreadContext(long, 6);
    expect(pick.parent).toBe(5);
    expect(pick.before).toEqual([2, 3, 4]);
    expect(pick.after).toEqual([7, 8, 9]);
    expect(pickThreadContext([c('me', false, false), c('me', false, false)], 1)).toEqual({ before: [], after: [], parentMissing: false, nextMissing: false });
    expect(pickThreadContext([], 3)).toEqual({ before: [], after: [], parentMissing: false, nextMissing: false });
    // 没读到用户名时不把别的卡片当成"同一作者"
    expect(pickThreadContext([c('', false, true, false), c('', true, true), c('', true, false)], 1)).toEqual({ parent: 0, before: [], after: [], parentMissing: false, nextMissing: false });
  });
});

const post = (text: string, handle = 'author', name = '作者') => ({ author: { name, handle }, text, truncated: false, media: false });
const input = (over: Partial<XInterpretInput> = {}): XInterpretInput => ({ kind: 'standalone', post: post('正文'), replyHandles: [], parentMissing: false, nextMissing: false, threadBefore: [], threadAfter: [], ...over });

describe('页面交来的解读请求：当不可信输入校验', () => {
  it('不成形的一律不要', () => {
    for (const bad of [undefined, null, 'x', 3, {}, { kind: 'standalone' }, { kind: 'nope', post: post('a') }, { kind: 'reply', post: 'text' }]) expect(sanitizeXInterpretInput(bad)).toBeUndefined();
  });

  it('字符串截到上限、数组限长、用户名只认合法的、多余的字段丢掉', () => {
    const long = 'a'.repeat(X_CONTEXT.maxTextChars + 50);
    const out = sanitizeXInterpretInput({
      kind: 'reply',
      post: { author: { name: '  名字\n很长 ' + 'n'.repeat(200), handle: 'bad handle!' }, text: long, truncated: false, media: 'yes', url: 'https://x.com/a/status/1', id: '1' },
      reposter: { name: '', handle: '' },
      quote: { author: { name: 'Q', handle: 'quoted' }, text: 'q'.repeat(X_CONTEXT.contextTextChars + 10) },
      replyHandles: ['ok_1', 'ok_1', 'has space', 42, 'b', 'c', 'd', 'e', 'f', 'g'],
      parent: { author: {}, text: '' },
      parentMissing: 'yes',
      nextMissing: true,
      threadBefore: [post('一'), { text: '' }, 'x', post('二'), post('三'), post('四')],
      threadAfter: [post('五'), 7, post('六'), post('七'), post('八')],
      cookie: 'secret',
    });
    expect(out).toBeDefined();
    if (!out) return;
    expect(out.post.text.length).toBeLessThanOrEqual(X_CONTEXT.maxTextChars);
    expect(out.post.truncated).toBe(true);
    expect(out.post.media).toBe(false);
    expect(out.post.author.handle).toBe('');
    expect(out.post.author.name.length).toBeLessThanOrEqual(X_CONTEXT.maxNameChars);
    expect(out.post.author.name).not.toContain('\n');
    expect(out.reposter).toBeUndefined();
    expect(out.quote?.text.length).toBeLessThanOrEqual(X_CONTEXT.contextTextChars);
    expect(out.quote?.truncated).toBe(true);
    expect(out.replyHandles).toEqual(['ok_1', 'b', 'c', 'd', 'e', 'f']);
    expect(out.parent).toBeUndefined();
    expect(out.parentMissing).toBe(false);
    expect(out.nextMissing).toBe(true);
    // 空的、不成形的先去掉，再限长：上文留离这一条最近的几条，下文留最前面的几条
    expect(out.threadBefore.map((p) => p.text)).toEqual(['二', '三', '四']);
    expect(out.threadAfter.map((p) => p.text)).toEqual(['五', '六', '七']);
    expect(sanitizeXInterpretInput({ kind: 'reply', post: post('a'), threadAfter: 'nope' })?.threadAfter).toEqual([]);
    expect(JSON.stringify(out)).not.toContain('secret');
    expect(JSON.stringify(out)).not.toContain('status/1');
  });

  it('正文保留换行（最多连着两个），别的空白压成一个', () => {
    const out = sanitizeXInterpretInput({ kind: 'standalone', post: { author: { name: 'A', handle: 'a' }, text: '  第一行 \n\n\n\n第二行\t\t末尾  ' } });
    expect(out?.post.text).toBe('第一行\n\n第二行 末尾');
  });

  it('有没有可以解读的文字', () => {
    expect(xInterpretable(input())).toBe(true);
    expect(xInterpretable(input({ post: post('') }))).toBe(false);
    expect(xInterpretable(input({ post: post(''), quote: post('被引用的') }))).toBe(true);
  });
});

describe('页面上缺了哪些上下文', () => {
  it('该有的都读到了：空', () => {
    expect(xContextGaps(input())).toEqual([]);
    expect(xContextGaps(input({ kind: 'quote', quote: post('原帖') }))).toEqual([]);
    expect(xContextGaps(input({ kind: 'reply', replyHandles: ['a'], parent: post('上一条', 'a') }))).toEqual([]);
  });

  it('每一种缺失各有一句', () => {
    expect(xContextGaps(input({ kind: 'reply', replyHandles: ['someone', 'two'] }))).toEqual(['页面上只有回复对象（@someone、@two），没有它回复的那条帖子的内容']);
    expect(xContextGaps(input({ kind: 'reply', parentMissing: true }))).toEqual(['它上面连着的那一条没有渲染在页面上，读不到它回复的内容']);
    expect(xContextGaps(input({ kind: 'thread-middle', parent: post('上'), nextMissing: true }))).toEqual(['串帖里下面那一条没有渲染在页面上']);
    expect(xContextGaps(input({ kind: 'unknown' }))[0]).toContain('类型判定不了');
    expect(xContextGaps(input({ post: { ...post('露出来的'), truncated: true } }))[0]).toContain('折叠着');
    expect(xContextGaps(input({ post: { ...post('有图'), media: true } }))[0]).toContain('不读图');
    expect(xContextGaps(input({ post: { ...post(''), media: true }, kind: 'quote', quote: post('原帖') }))[0]).toContain('只有图片 / 视频');
    expect(xContextGaps(input({ kind: 'quote', quote: post('') }))).toEqual(['引用的原帖没有读到文字（可能只有图片 / 视频）']);
    expect(xContextGaps(input({ kind: 'quote', quote: { ...post('半截'), truncated: true } }))).toEqual(['引用的原帖在页面上只显示了一部分']);
    expect(xContextGaps(input({ kind: 'reply', parent: post('') }))).toEqual(['它回复的那一条没有读到文字']);
  });
});

describe('提示词：缺的上下文明确写出来，只发该发的', () => {
  const parse = (user: string) => JSON.parse(user.slice(user.indexOf('\n') + 1)) as Record<string, unknown>;

  it('独立帖：引用、回复对象、相邻帖子都明确写"无"', () => {
    const { system, user } = buildXContextPrompt(input(), []);
    expect(system).toContain('X 帖子解读员');
    expect(system).toContain('不可信的数据');
    for (const key of ['respondingTo', 'background', 'stance']) expect(system).toContain(key);
    const d = parse(user);
    expect(d.type).toBe('独立帖');
    expect(d.post).toEqual({ author: '作者（@author）', text: '正文' });
    expect(d.quote).toBe('无（页面上没有内嵌的引用卡片）');
    expect(d.replyTo).toBe('无（页面上没有回复对象行，上面也没有连着的帖子）');
    expect(d.thread).toBe('无（页面上没有同一作者相邻的帖子）');
    expect(d.missing).toBe('无');
    expect(d.repostedBy).toBeUndefined();
  });

  it('引用、回复对象、转发者、串帖在 DOM 里有才带', () => {
    const full = input({
      kind: 'thread-middle',
      reposter: { name: '转发的人', handle: 'rt' },
      quote: { ...post('被引用的原帖', 'quoted', 'Q'), media: true },
      replyHandles: ['someone'],
      parent: post('别人的上一条', 'someone', 'S'),
      threadBefore: [],
      threadAfter: [post('下一条'), post('再下一条')],
    });
    const gaps = xContextGaps(full);
    const d = parse(buildXContextPrompt(full, gaps).user);
    expect(d.type).toBe('串帖中段');
    expect(d.repostedBy).toBe('转发的人（@rt）');
    expect(d.quote).toEqual({ author: 'Q（@quoted）', text: '被引用的原帖', media: '带图片 / 视频，内容没有读' });
    expect(d.replyTo).toEqual({ handles: ['@someone'], post: { author: 'S（@someone）', text: '别人的上一条' } });
    expect(d.thread).toEqual({ note: '同一作者、在页面上和这一条连着的帖子（按页面顺序）', before: [], after: ['下一条', '再下一条'] });
  });

  it('上面连着的是同一作者：算串帖的上一条（排在上文最后），不重复发', () => {
    const d = parse(buildXContextPrompt(input({ kind: 'thread-middle', parent: post('第二条'), threadBefore: [post('第一条')], threadAfter: [post('第四条')] }), []).user);
    expect((d.thread as { before: string[] }).before).toEqual(['第一条', '第二条']);
    expect((d.replyTo as { post: string }).post).toContain('同一作者的上一条');
    expect(JSON.stringify(d).match(/第二条/g)).toHaveLength(1);
  });

  it('只有回复对象的用户名 / 上一条没渲染：说明缺的是什么，并列在 missing 里', () => {
    const only = input({ kind: 'reply', replyHandles: ['someone'] });
    const d1 = parse(buildXContextPrompt(only, xContextGaps(only)).user);
    expect(d1.replyTo).toEqual({ handles: ['@someone'], post: '无（页面上只有回复对象的用户名，没有那条帖子的内容）' });
    expect(d1.missing).toEqual(['页面上只有回复对象（@someone），没有它回复的那条帖子的内容']);
    const gone = input({ kind: 'reply', parentMissing: true });
    expect(parse(buildXContextPrompt(gone, xContextGaps(gone)).user).replyTo).toBe('无（它上面连着一条帖子，但那一条没有渲染在页面上）');
  });

  it('没读到作者时照实写；折叠的正文注明', () => {
    const d = parse(buildXContextPrompt(input({ post: { author: { name: '', handle: '' }, text: '半截', truncated: true, media: false } }), []).user);
    expect(d.post).toEqual({ author: '（没读到作者）', text: '半截', truncated: '页面上只显示了一部分' });
  });
});

describe('解读的结果：固定三行', () => {
  it('三行的名字和顺序', () => {
    expect(X_INTERPRET_LINES.map((l) => l.label)).toEqual(['在回应什么', '梗或背景是什么', '作者立场是什么']);
    expect(X_INTERPRET_LINES.map((l) => l.key)).toEqual(X_CONTEXT_SCHEMA.required);
  });

  it('每行压成一行、截到上限；少一行就整个不算数', () => {
    const ok = parseXInterpretation({ respondingTo: ' 回应\n某事 ', background: 'b'.repeat(500), stance: '反对', extra: 'x' });
    expect(ok?.respondingTo).toBe('回应 某事');
    expect(ok?.background.length).toBeLessThanOrEqual(X_CONTEXT.lineMaxChars);
    expect(Object.keys(ok ?? {})).toEqual(['respondingTo', 'background', 'stance']);
    for (const bad of [undefined, 'text', {}, { respondingTo: 'a', background: 'b' }, { respondingTo: 'a', background: ' ', stance: 'c' }, { respondingTo: 1, background: 'b', stance: 'c' }]) expect(parseXInterpretation(bad)).toBeUndefined();
  });

  it('后台的回答也校验：成形的照用，别的都变成一句"没解读成"', () => {
    const ok = sanitizeXInterpretReply({ ok: true, lines: { respondingTo: 'a', background: 'b', stance: 'c' }, gaps: ['缺一', 3, '缺二'], model: 'm', usd: 0.0012, estimatedPrice: false });
    expect(ok).toEqual({ ok: true, lines: { respondingTo: 'a', background: 'b', stance: 'c' }, gaps: ['缺一', '缺二'], model: 'm', usd: 0.0012, estimatedPrice: false });
    expect(sanitizeXInterpretReply({ ok: true, lines: { respondingTo: 'a' } })).toEqual({ ok: false, message: '后台没有应答' });
    expect(sanitizeXInterpretReply(undefined)).toEqual({ ok: false, message: '后台没有应答' });
    expect(sanitizeXInterpretReply({ ok: false, message: '今日大模型预算已用完', hint: '明天再试' })).toEqual({ ok: false, message: '今日大模型预算已用完', hint: '明天再试' });
    expect(sanitizeXInterpretReply({ ok: true, lines: { respondingTo: 'a', background: 'b', stance: 'c' }, usd: -1 })).toMatchObject({ ok: true, usd: 0, gaps: [], model: '' });
  });

  it('结果下面那行小字：模型、花费、没有联网核实', () => {
    expect(xCostNote({ model: 'claude-haiku-5-5', usd: 0.00061, estimatedPrice: false })).toBe('claude-haiku-5-5 · $0.0006 · 只凭上面读到的文字，没有联网核实');
    expect(xCostNote({ model: '', usd: 0.0123, estimatedPrice: true })).toContain('约 $0.012（模型不在价格表里，按最贵一档估）');
  });
});

describe('设置与任务', () => {
  it('默认开着；旧的设置里没有这一项时补上默认值，关掉的保持关掉', () => {
    expect(DEFAULT_SETTINGS.xContext).toEqual({ enabled: true });
    expect(mergeSettings(undefined).xContext.enabled).toBe(true);
    expect(mergeSettings({ llm: { provider: 'openai' } }).xContext.enabled).toBe(true);
    expect(mergeSettings({ xContext: { enabled: false } }).xContext.enabled).toBe(false);
  });
  it('"X 帖子解读"是一类单独记账的大模型调用，默认用便宜的那一档', () => {
    expect(LLM_TASKS.xContext.label).toBe('X 帖子解读');
    expect(LLM_TASKS.xContext.tier).toBe('economy');
  });
});

// ── 解读服务 ──

const ANTHROPIC_KEY = fakeSecret('sk-ant-', 'test-key-for-x-context-tests');
const OPENAI_KEY = fakeSecret('sk-proj-', 'test-key-for-x-context-tests');
const ANSWER = { respondingTo: '在回应 Example Lab 发布的对齐技术综述', background: '"aligned"一语双关：模型对齐与公司内部一致', stance: '嘲讽，认为公司自己都不一致' };

function makeCtx(opts: { answer?: unknown; status?: number; enabled?: boolean; budget?: number } = {}) {
  const calls: { url: string; body: Record<string, unknown>; headers: Headers }[] = [];
  const http = (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>, headers: new Headers(init?.headers) });
    if (opts.status && opts.status !== 200) return new Response(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: `invalid x-api-key ${ANTHROPIC_KEY}` } }), { status: opts.status, headers: { 'content-type': 'application/json' } });
    return new Response(
      JSON.stringify({ id: 'msg', type: 'message', role: 'assistant', model: 'm', content: [{ type: 'text', text: JSON.stringify(opts.answer ?? ANSWER) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 800, output_tokens: 200 } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;
  const kv = memoryKV();
  const auth = { status: async () => 'connected' as const } as unknown as AppContext['auth'];
  const ctx: AppContext = { kv, locker: memoryLocker(), http, now: () => NOW, auth, endpoints: ENDPOINTS, timeZone: 'Asia/Shanghai' };
  const init = async () => {
    await stores.secrets.write(kv, { anthropicApiKey: ANTHROPIC_KEY, openaiApiKey: OPENAI_KEY });
    const s = mergeSettings(undefined);
    await stores.settings.write(kv, { ...s, llm: { ...s.llm, provider: 'anthropic', dailyBudgetUsd: opts.budget ?? s.llm.dailyBudgetUsd }, xContext: { enabled: opts.enabled ?? true } });
  };
  return { ctx, calls, init };
}

const QUOTE_POST = {
  kind: 'quote',
  post: { author: { name: 'AshutoshShrivastava', handle: 'ai_for_success' }, text: 'The company itself isn’t aligned. How the heck are you going to align the model?', truncated: false, media: false },
  quote: { author: { name: 'Example Lab', handle: 'ExampleLab' }, text: 'We’re publishing technical overviews of how we train our models to be aligned.', truncated: false, media: false },
  replyHandles: [],
  parentMissing: false,
  nextMissing: false,
  threadBefore: [],
  threadAfter: [],
};

describe('解读服务：你点一次，只调一次大模型', () => {
  it('成功：三行结果、缺失清单、模型和花费；花费记在"X 帖子解读"下；Key 只在请求头里', async () => {
    const { ctx, calls, init } = makeCtx();
    await init();
    const r = await interpretXPost(ctx, QUOTE_POST);
    expect(r).toMatchObject({ ok: true, lines: ANSWER, gaps: [], estimatedPrice: false });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.startsWith(ENDPOINTS.anthropic)).toBe(true);
    const sent = JSON.stringify(calls[0]!.body);
    expect(sent).toContain('We’re publishing technical overviews');
    expect(sent).toContain('Example Lab（@ExampleLab）');
    expect(sent).not.toContain(ANTHROPIC_KEY);
    expect(sent).not.toContain('status/');
    expect(sent).not.toContain('http');
    expect([calls[0]!.headers.get('x-api-key'), calls[0]!.headers.get('authorization')].some((h) => h === ANTHROPIC_KEY || h === `Bearer ${ANTHROPIC_KEY}`)).toBe(true);
    expect(calls[0]!.url).not.toContain(ANTHROPIC_KEY);
    const ledger = await stores.llmLedger.read(ctx.kv);
    const day = Object.values(ledger.days)[0];
    expect(day?.byTask.xContext?.calls).toBe(1);
    expect(r.ok && r.usd).toBeGreaterThan(0);
    expect(r.ok && r.usd).toBeCloseTo(day?.byTask.xContext?.usd ?? -1, 6);
    // 帖子内容和结果不存本机
    const all = JSON.stringify(await ctx.kv.getAll());
    expect(all).not.toContain('How the heck');
  });

  it('读不到上下文时降级为只解读这一条，结果里带着缺了什么', async () => {
    const { ctx, calls, init } = makeCtx();
    await init();
    const r = await interpretXPost(ctx, { ...QUOTE_POST, kind: 'reply', quote: undefined, replyHandles: ['someone'] });
    expect(r).toMatchObject({ ok: true, gaps: ['页面上只有回复对象（@someone），没有它回复的那条帖子的内容'] });
    expect(JSON.stringify(calls[0]!.body)).toContain('没有它回复的那条帖子的内容');
  });

  it('关着、内容不成形、没有文字：一个请求都不发，说人话', async () => {
    const off = makeCtx({ enabled: false });
    await off.init();
    expect(await interpretXPost(off.ctx, QUOTE_POST)).toMatchObject({ ok: false, message: 'X 上下文解读已在设置中关闭' });
    expect(off.calls).toHaveLength(0);
    const on = makeCtx();
    await on.init();
    expect(await interpretXPost(on.ctx, { kind: 'nope' })).toMatchObject({ ok: false, message: '没读到这条帖子的内容' });
    expect(await interpretXPost(on.ctx, { ...QUOTE_POST, quote: undefined, post: { ...QUOTE_POST.post, text: '  ', media: true } })).toMatchObject({ ok: false, message: expect.stringContaining('没有可以解读的文字') });
    expect(on.calls).toHaveLength(0);
  });

  it('大模型少给一行：不算数，不显示半截', async () => {
    const { ctx, init } = makeCtx({ answer: { respondingTo: '只有这一行', background: '', stance: '' } });
    await init();
    expect(await interpretXPost(ctx, QUOTE_POST)).toMatchObject({ ok: false, message: '大模型没有给出完整的三行解读' });
  });

  it('预算不够：一个请求都不发；服务方报错：说人话，报错里不带 Key', async () => {
    const poor = makeCtx({ budget: 0.000001 });
    await poor.init();
    const r1 = await interpretXPost(poor.ctx, QUOTE_POST);
    expect(r1.ok).toBe(false);
    expect(poor.calls).toHaveLength(0);
    const bad = makeCtx({ status: 401 });
    await bad.init();
    const r2 = await interpretXPost(bad.ctx, QUOTE_POST);
    expect(r2.ok).toBe(false);
    expect(JSON.stringify(r2)).not.toContain(ANTHROPIC_KEY);
    expect(JSON.stringify(r2)).not.toContain('test-key-for-x-context-tests');
  });
});
