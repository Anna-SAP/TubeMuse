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
  connectorParts,
  connectorSide,
  isXTimelineUrl,
  parseXInterpretation,
  pickThreadContext,
  reconcileXConnectors,
  xLinked,
  sanitizeXDiagReport,
  sanitizeXInterpretInput,
  sanitizeXInterpretReply,
  xAboveAuthor,
  xBadgeTitle,
  xBadgeText,
  xBadges,
  xContextGaps,
  xCostNote,
  xDiagSummary,
  xDiagText,
  xHandleFromHref,
  xInReplies,
  xInterpretable,
  xLinkKind,
  xPageOf,
  xRepliesToFocal,
  xRepostNotice,
  xStatusHandleFromHref,
  xStatusIdFromAnyHref,
  xStatusIdFromHref,
  type XCardSignals,
  type XDiagReport,
  type XInterpretInput,
  type XThreadCard,
} from '../../src/core/x-context';
import type { AppContext } from '../../src/services/context';
import { mergeSettings, stores } from '../../src/services/repo';
import { memoryKV, memoryLocker } from '../../src/services/storage';
import { interpretXPost } from '../../src/services/x-context-service';
import { fakeSecret } from './fake-secrets';
import { NOW } from './helpers';

const NONE: XCardSignals = {
  repostContext: false,
  replyRow: false,
  quoteCard: false,
  connectorAbove: false,
  connectorBelow: false,
  borrowedAbove: false,
  borrowedBelow: false,
  aboveAuthor: null,
  connectorDoubt: '',
  permalink: true,
  strayContext: false,
  place: '',
  continued: false,
  maskedAbove: false,
};
const sig = (over: Partial<XCardSignals>): XCardSignals => ({ ...NONE, ...over });
const X = ['https://x.com/'];

describe('类型徽章：只凭 DOM 结构信号判定', () => {
  it('五种类型各自的信号', () => {
    expect(classifyXCard(NONE).kind).toBe('standalone');
    expect(classifyXCard(sig({ replyRow: true })).kind).toBe('reply');
    expect(classifyXCard(sig({ quoteCard: true })).kind).toBe('quote');
    expect(classifyXCard(sig({ repostContext: true }))).toMatchObject({ kind: 'standalone', repost: true });
    expect(classifyXCard(sig({ connectorAbove: true, connectorBelow: true, aboveAuthor: 'same' })).kind).toBe('thread-middle');
  });

  // 2026-12-24 真实 x.com/home：Greg Isenberg 回复 Boring Marketer、下面又接着 Boring 的回复，被标成了「串帖中段」（DECISIONS §130）
  it('上下都连着，但上面那条是别人发的：对话组中间的回复，不是串帖', () => {
    const greg = classifyXCard(sig({ connectorAbove: true, connectorBelow: true, aboveAuthor: 'other' }));
    expect(greg).toEqual({ kind: 'reply', repost: false, quote: false, basis: ['头像上下都有连接线', '上面连着的那一条是别人发的，这一条是对它的回复'] });
    expect(xBadges(greg).map((b) => b.label)).toEqual(['回复']);
    // 带着引用卡片、回复对象行也一样；外层是转帖时照旧并排两个
    expect(classifyXCard(sig({ connectorAbove: true, connectorBelow: true, aboveAuthor: 'other', quoteCard: true, replyRow: true })).kind).toBe('reply');
    expect(xBadges(classifyXCard(sig({ repostContext: true, connectorAbove: true, connectorBelow: true, aboveAuthor: 'other' }))).map((b) => b.label)).toEqual(['转帖', '回复']);
  });

  it('上下都连着，但认不出上面那条是谁发的：判回复，不默认串帖，依据里写明', () => {
    const v = classifyXCard(sig({ connectorAbove: true, connectorBelow: true, aboveAuthor: null }));
    expect(v.kind).toBe('reply');
    expect(v.basis.join()).toContain('认不出上面连着的那一条是谁发的，不当成串帖');
  });

  it('作者接着自己上一条写的：只连着上面的是串帖续帖，下面看不出来的也是；第一条（只连着下面）仍是独立帖', () => {
    const tail = classifyXCard(sig({ connectorAbove: true, aboveAuthor: 'same' }));
    expect(tail).toEqual({ kind: 'thread-tail', repost: false, quote: false, basis: ['头像上方有连接线（接在上一条下面）', '上面连着的那一条是同一作者发的'] });
    expect(xBadges(tail).map((b) => b.label)).toEqual(['串帖续帖']);
    const unsure = classifyXCard(sig({ connectorAbove: true, connectorBelow: null, aboveAuthor: 'same' }));
    expect(unsure.kind).toBe('thread-tail');
    expect(unsure.basis).toContain('看不出头像下方有没有连接线');
    expect(classifyXCard(sig({ connectorBelow: true })).kind).toBe('standalone');
    // 上面是别人、认不出是谁：仍是回复
    expect(classifyXCard(sig({ connectorAbove: true, aboveAuthor: 'other' })).kind).toBe('reply');
    const unknown = classifyXCard(sig({ connectorAbove: true, aboveAuthor: null }));
    expect(unknown.kind).toBe('reply');
    expect(unknown.basis).toContain('认不出上面连着的那一条是谁发的，不当成串帖');
  });

  // 2026-12-24 真实 x.com/home：Kol Tregaskes 的三条自串帖，每条各引用别人一条，被标成「引用」「串帖中段」「回复」（DECISIONS §132）
  it('「引用」和串帖 / 回复并排，不互相盖住；外层是转帖时最多三个', () => {
    const text = (over: Partial<XCardSignals>) => xBadgeText(classifyXCard(sig({ quoteCard: true, ...over })));
    const own = { connectorAbove: true, aboveAuthor: 'same' as const };
    expect([text({ connectorBelow: true }), text({ ...own, connectorBelow: true }), text(own)]).toEqual(['引用', '串帖中段 + 引用', '串帖续帖 + 引用']);
    expect(text({ replyRow: true })).toBe('回复 + 引用');
    expect(text({ connectorAbove: true, connectorBelow: true, aboveAuthor: 'other' })).toBe('回复 + 引用');
    expect(text({ connectorAbove: true })).toBe('回复 + 引用');
    expect(text({ repostContext: true, ...own })).toBe('转帖 + 串帖续帖 + 引用');
    expect(text({ repostContext: true, ...own, connectorBelow: true })).toBe('转帖 + 串帖中段 + 引用');
    expect(text({ repostContext: true, replyRow: true })).toBe('转帖 + 回复 + 引用');
    // 单独的引用、转帖里的引用：「引用」只出现一次
    expect(text({ repostContext: true })).toBe('转帖 + 引用');
    expect(xBadges(classifyXCard(sig({ ...own, quoteCard: true }))).map((b) => b.kind)).toEqual(['thread-tail', 'quote']);
    expect(xBadgeTitle(classifyXCard(sig({ ...own, quoteCard: true })))).toBe('TubeMuse：串帖续帖 + 引用。只看页面结构，不看正文——头像上方有连接线（接在上一条下面）；上面连着的那一条是同一作者发的；有内嵌的引用卡片');
  });

  it('头像上方有连接线（接在上一条下面）是回复；只有下方有连接线（串帖 / 对话的第一条）仍是独立帖', () => {
    expect(classifyXCard(sig({ connectorAbove: true })).kind).toBe('reply');
    const first = classifyXCard(sig({ connectorBelow: true }));
    expect(first.kind).toBe('standalone');
    expect(first.basis.join()).toContain('头像下方有连接线');
  });

  it('信号同时出现时的先后：串帖中段 > 回复 > 引用；是不是转帖另算，不盖过里面那一条的类型', () => {
    expect(classifyXCard(sig({ repostContext: true, quoteCard: true, replyRow: true, connectorAbove: true, connectorBelow: true, aboveAuthor: 'same' }))).toMatchObject({ kind: 'thread-middle', repost: true });
    expect(classifyXCard(sig({ connectorAbove: true, connectorBelow: true, aboveAuthor: 'same', replyRow: true, quoteCard: true })).kind).toBe('thread-middle');
    expect(classifyXCard(sig({ replyRow: true, quoteCard: true })).kind).toBe('reply');
    expect(classifyXCard(sig({ connectorAbove: true, quoteCard: true })).kind).toBe('reply');
    // 被盖过去的信号也写在依据里
    expect(classifyXCard(sig({ repostContext: true, quoteCard: true })).basis).toEqual(['卡片顶上有转发提示行', '有内嵌的引用卡片']);
  });

  it('抓到了卡片但信号不够：未知（没找到头像 / 没有帖子链接）；有正面信号时照样判定', () => {
    const noAvatar = classifyXCard(sig({ connectorAbove: null, connectorBelow: null, connectorDoubt: 'avatar' }));
    expect(noAvatar.kind).toBe('unknown');
    expect(noAvatar.basis.join()).toContain('没找到头像');
    const ad = classifyXCard(sig({ permalink: false }));
    expect(ad.kind).toBe('unknown');
    expect(ad.basis.join()).toContain('没有带发布时间的帖子链接');
    // 看到了就是看到了：没有头像也能认出引用、回复、转发
    expect(classifyXCard(sig({ connectorAbove: null, connectorBelow: null, quoteCard: true })).kind).toBe('quote');
    expect(classifyXCard(sig({ connectorAbove: null, connectorBelow: null, replyRow: true })).kind).toBe('reply');
    expect(classifyXCard(sig({ permalink: false, repostContext: true }))).toMatchObject({ kind: 'unknown', repost: true });
  });

  it('作者栏上方有一行认不出的提示（可能是没认出来的转发提示）：不敢说是独立帖，标未知；有别的信号时照常判定', () => {
    const stray = classifyXCard(sig({ strayContext: true }));
    expect(stray.kind).toBe('unknown');
    expect(stray.basis).toEqual(['作者栏上方有一行认不出的提示（可能是转发提示）']);
    expect(classifyXCard(sig({ strayContext: true, quoteCard: true })).kind).toBe('quote');
    expect(classifyXCard(sig({ strayContext: true, replyRow: true })).kind).toBe('reply');
    expect(classifyXCard(sig({ strayContext: true, connectorAbove: true, connectorBelow: true, aboveAuthor: 'same' })).kind).toBe('thread-middle');
  });

  it('信号里没有任何来自正文的东西；每种类型都有标签，悬停提示写明"只看页面结构"', () => {
    expect(Object.keys(NONE).sort()).toEqual(['aboveAuthor', 'borrowedAbove', 'borrowedBelow', 'connectorAbove', 'connectorBelow', 'connectorDoubt', 'continued', 'maskedAbove', 'permalink', 'place', 'quoteCard', 'replyRow', 'repostContext', 'strayContext']);
    expect(X_KIND_LABEL).toEqual({ standalone: '独立帖', reply: '回复', quote: '引用', 'thread-middle': '串帖中段', 'thread-tail': '串帖续帖', unknown: '未知' });
    expect(X_THREAD_MIDDLE_HINT).toBe('这是串帖中间一条');
    expect(xBadgeTitle(classifyXCard(sig({ quoteCard: true })))).toBe('TubeMuse：引用。只看页面结构，不看正文——有内嵌的引用卡片');
    expect(xBadgeTitle(classifyXCard(sig({ permalink: false })))).toContain('类型判定不了');
  });

  // 2026-12-24 真实 x.com/home：Riley Brown 转发的、Elon Musk 回复他的那一条只标了「回复」（DECISIONS §127）
  it('转帖卡片并排两个徽章：外层「转帖」，里面是回复 / 引用 / 串帖中段（或判定不了）再加一个；里面是独立帖只有「转帖」', () => {
    const labels = (over: Partial<XCardSignals>) => xBadges(classifyXCard(sig(over))).map((b) => b.label);
    expect(labels({ repostContext: true })).toEqual(['转帖']);
    expect(labels({ repostContext: true, replyRow: true })).toEqual(['转帖', '回复']);
    expect(labels({ repostContext: true, quoteCard: true })).toEqual(['转帖', '引用']);
    expect(labels({ repostContext: true, connectorAbove: true, connectorBelow: true, aboveAuthor: 'same' })).toEqual(['转帖', '串帖中段']);
    expect(labels({ repostContext: true, connectorAbove: null, connectorDoubt: 'avatar' })).toEqual(['转帖', '未知']);
    // 不是转帖的照旧一个
    expect(labels({})).toEqual(['独立帖']);
    expect(labels({ replyRow: true, quoteCard: true })).toEqual(['回复', '引用']);
    expect(labels({ strayContext: true })).toEqual(['未知']);
    expect(xBadgeTitle(classifyXCard(sig({ repostContext: true, replyRow: true })))).toBe('TubeMuse：转帖 + 回复。只看页面结构，不看正文——卡片顶上有转发提示行；有回复对象行');
    expect(xBadgeTitle(classifyXCard(sig({ repostContext: true })))).toBe('TubeMuse：转帖。只看页面结构，不看正文——卡片顶上有转发提示行；没有回复对象行、引用卡片，头像上方也没有连接线');
  });

  it('"某某 已转帖"：几种界面语言都认得出，拆得出名字；别的提示行不算', () => {
    expect(xRepostNotice('Riley Brown 已转帖')).toEqual({ repost: true, name: 'Riley Brown' });
    expect(xRepostNotice('Alex V.\u00a0已转帖')).toEqual({ repost: true, name: 'Alex V.' });
    expect(xRepostNotice(' Riley Brown  reposted ')).toEqual({ repost: true, name: 'Riley Brown' });
    expect(xRepostNotice('某人 已轉發')).toEqual({ repost: true, name: '某人' });
    expect(xRepostNotice('だれかさんがリポストしました')).toEqual({ repost: true, name: 'だれか' });
    expect(xRepostNotice('已转帖')).toEqual({ repost: true, name: '' });
    for (const t of ['已置顶', 'Pinned', '转帖研究所', 'unreposted', '推广', '']) expect(xRepostNotice(t), t).toEqual({ repost: false, name: t });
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
  it('帖子的子页（图片页、数据页）也认得出是哪一条：用来看卡片里的链接是不是指向另一条帖子', () => {
    expect(xStatusIdFromAnyHref('https://x.com/jxnlco/status/2130000000000000001', X)).toBe('2130000000000000001');
    expect(xStatusIdFromAnyHref('https://x.com/jxnlco/status/2130000000000000001/photo/1', X)).toBe('2130000000000000001');
    expect(xStatusIdFromAnyHref('https://x.com/jxnlco/status/2130000000000000001/analytics?x=1', X)).toBe('2130000000000000001');
    for (const u of ['https://x.com/jxnlco', 'https://x.com/jxnlco/status/21300000000000000019999999999', 'https://x.com/jxnlco/status/2130000000000000001x', 'https://evil.example/a/status/2130000000000000001/photo/1', 'not a url'])
      expect(xStatusIdFromAnyHref(u, X), u).toBeUndefined();
  });
});

// 2026-12-22 用户在真实页面上看到的：父帖和它下面紧挨着的回复之间有连接线，回复却标成了「独立帖」（DECISIONS §122）
describe('连接线从头像后面穿过去的、相邻卡片互相补足的', () => {
  const avatar = { left: 16, top: 100, right: 56, bottom: 140 };
  it('一条线在头像上面、下面各有没有一段：整条穿过头像的两边都算，露出来太短的不算', () => {
    expect(connectorParts({ left: 35, top: 88, right: 37, bottom: 96 }, avatar)).toEqual({ above: true, below: false });
    expect(connectorParts({ left: 35, top: 144, right: 37, bottom: 300 }, avatar)).toEqual({ above: false, below: true });
    // 从卡片顶一直画到卡片底（伪元素、边线、背景画的线）
    expect(connectorParts({ left: 35, top: 88, right: 37, bottom: 300 }, avatar)).toEqual({ above: true, below: true });
    // 只从头像中间往下
    expect(connectorParts({ left: 35, top: 120, right: 37, bottom: 300 }, avatar)).toEqual({ above: false, below: true });
    // 藏在头像后面、上下只露出一个像素：不算
    expect(connectorParts({ left: 35, top: 99, right: 37, bottom: 141 }, avatar)).toEqual({ above: false, below: false });
    // 头像外面套的一圈边框（左右两条边线各比头像高出 4 像素）：不是连接线
    expect(connectorParts({ left: 16, top: 96, right: 18, bottom: 144 }, avatar)).toEqual({ above: false, below: false });
    expect(connectorParts({ left: 35, top: 94, right: 37, bottom: 146 }, avatar)).toEqual({ above: true, below: true });
    // 太宽的不是线；看"认不出的东西"时宽度放宽
    expect(connectorParts({ left: 30, top: 144, right: 40, bottom: 300 }, avatar)).toEqual({ above: false, below: false });
    expect(connectorParts({ left: 30, top: 144, right: 40, bottom: 300 }, avatar, 12)).toEqual({ above: false, below: true });
    expect(connectorParts({ left: 200, top: 144, right: 202, bottom: 300 }, avatar)).toEqual({ above: false, below: false });
  });

  const p = (above: boolean | null, below: boolean | null, adjacentToPrev = true, aboveDoubt: 'avatar' | 'suspect' | '' = above === null ? 'avatar' : '') => ({ above, below, aboveDoubt, adjacentToPrev });
  const kind = (v: { above: boolean | null; below: boolean | null; borrowedAbove: boolean; borrowedBelow: boolean; doubt: 'avatar' | 'suspect' | 'neighbor' | '' }, over: Partial<XCardSignals> = {}) =>
    classifyXCard(sig({ connectorAbove: v.above, connectorBelow: v.below, borrowedAbove: v.borrowedAbove, borrowedBelow: v.borrowedBelow, connectorDoubt: v.doubt, ...over }));

  it('截图里的那一对：父帖头像下方有线，紧挨着的回复自己什么都没测到 → 回复（依据里写明是对出来的）；父帖仍是独立帖', () => {
    const [parent, reply] = reconcileXConnectors([p(false, true, false), p(false, false)]);
    expect(parent).toEqual({ above: false, below: true, borrowedAbove: false, borrowedBelow: false, doubt: '' });
    expect(reply).toEqual({ above: true, below: false, borrowedAbove: true, borrowedBelow: false, doubt: '' });
    expect(kind(parent!).kind).toBe('standalone');
    const verdict = kind(reply!);
    expect(verdict.kind).toBe('reply');
    expect(verdict.basis.join()).toContain('紧挨着的上一张卡片头像下方有连接线');
    // 反过来：线只在回复这一边测到 → 父帖的下方也算有
    const [parent2, reply2] = reconcileXConnectors([p(false, false, false), p(true, false)]);
    expect(parent2).toMatchObject({ below: true, borrowedBelow: true });
    expect(reply2).toMatchObject({ above: true, borrowedAbove: false });
    expect(kind(parent2!).basis.join()).toContain('紧挨着的下一张卡片头像上方有连接线');
  });

  it('串帖：线只画在每张的头像下方 → 第一条独立帖、中间的串帖中段、最后一条回复；补出来的不再往下传', () => {
    const views = reconcileXConnectors([p(false, true, false), p(false, true), p(false, false), p(false, false)]);
    const own = { aboveAuthor: 'same' as const };
    expect(views.map((v) => kind(v, v.above ? own : {}).kind)).toEqual(['standalone', 'thread-middle', 'thread-tail', 'standalone']);
    expect(views[1]).toMatchObject({ above: true, below: true, borrowedAbove: true, borrowedBelow: false });
    expect(kind(views[1]!, own).basis.join()).toContain('上方那一段是从上一张卡片的连接线对出来的');
    // 第三张的上方是对出来的：不拿它再去补第二张的下方以外的东西，第四张不受影响
    expect(views[3]).toMatchObject({ above: false, below: false, borrowedAbove: false });
  });

  it('不紧挨着就不借：中间隔着"显示更多"、或上一张没渲染', () => {
    const [, far] = reconcileXConnectors([p(false, true, false), p(false, false, false)]);
    expect(far).toEqual({ above: false, below: false, borrowedAbove: false, borrowedBelow: false, doubt: '' });
    expect(kind(far!).kind).toBe('standalone');
    expect(reconcileXConnectors([p(false, false, true)])[0]).toMatchObject({ above: false, below: false });
    expect(reconcileXConnectors([])).toEqual([]);
  });

  it('看不出来和确实没有分开：上一张看不出有没有往下连的线 → 这一张标未知，不标独立帖', () => {
    // 上一张没找到头像
    const [, a] = reconcileXConnectors([p(null, null, false), p(false, false)]);
    expect(a).toMatchObject({ above: null, doubt: 'neighbor' });
    const va = kind(a!);
    expect(va.kind).toBe('unknown');
    expect(va.basis.join()).toContain('紧挨着的上一张卡片看不出有没有往下连的线');
    // 上一张头像下方有认不出的东西（它自己的上方没问题：它自己还是独立帖）
    const [prev, b] = reconcileXConnectors([p(false, null, false), p(false, false)]);
    expect(kind(prev!).kind).toBe('standalone');
    expect(kind(b!).kind).toBe('unknown');
    // 这一张自己的头像上方有认不出的东西
    const [c] = reconcileXConnectors([p(null, false, false, 'suspect')]);
    expect(c).toMatchObject({ above: null, doubt: 'suspect' });
    expect(kind(c!).basis.join()).toContain('认不出是不是连接线');
    // 看到了就是看到了：自己测到线、或上一张测到线，不因为别的看不出来就变未知
    expect(kind(reconcileXConnectors([p(null, null, false), p(true, false)])[1]!).kind).toBe('reply');
    expect(kind(reconcileXConnectors([p(false, true, false), p(null, null)])[1]!).kind).toBe('reply');
    // 不紧挨着的上一张看不出来：不影响这一张
    expect(kind(reconcileXConnectors([p(null, null, false), p(false, false, false)])[1]!).kind).toBe('standalone');
    // 有别的正面信号时照样判定
    expect(kind(a!, { quoteCard: true }).kind).toBe('quote');
    expect(kind(a!, { replyRow: true }).kind).toBe('reply');
  });

  it('普通的独立帖一张接一张：都还是独立帖；头像下方看不出来不影响"是不是独立帖"', () => {
    const views = reconcileXConnectors([p(false, false, false), p(false, false), p(false, false)]);
    expect(views.map((v) => kind(v).kind)).toEqual(['standalone', 'standalone', 'standalone']);
    expect(classifyXCard(sig({ connectorBelow: null })).kind).toBe('standalone');
    // 下一张看不出上方有没有线：这一张的下方也看不出来，但它自己还是独立帖
    const [first] = reconcileXConnectors([p(false, false, false), p(null, null)]);
    expect(first).toMatchObject({ above: false, below: null });
    expect(kind(first!).kind).toBe('standalone');
  });

  it('引用、转发不受影响：对出来的线只在没有更强的信号时才决定类型', () => {
    const [, second] = reconcileXConnectors([p(false, true, false), p(false, false)]);
    expect(kind(second!, { repostContext: true })).toMatchObject({ kind: 'reply', repost: true });
    // 接在别人下面、又带着引用卡片：是回复（和自己测到上方的线时一样）
    expect(kind(second!, { quoteCard: true }).kind).toBe('reply');
    expect(classifyXCard(sig({ quoteCard: true })).kind).toBe('quote');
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
    // 紧挨着、两头都没有连接线：不算连着
    expect(pickThreadContext([c('a', false, false, false), c('a', false, false)], 1)).toEqual({ before: [], after: [], parentMissing: false, nextMissing: false });
  });

  it('一头测到连接线就算连着（DECISIONS §122）：父帖下方有线、回复自己上方没测到，解读回复时照样带上父帖', () => {
    // 页面脚本交过来的是对过账的：回复的上方已经算有（截图里的 Jaysen → Tibo）
    const pair = [c('jaysen', false, true, false), c('tibo', true, false)];
    expect(pickThreadContext(pair, 1)).toEqual({ parent: 0, before: [], after: [], parentMissing: false, nextMissing: false });
    // 只有一头为真也连着：只有上面那张的下方 / 只有下面那张的上方
    expect(xLinked(c('a', false, true, false), c('b', false, false))).toBe(true);
    expect(xLinked(c('a', false, false, false), c('b', true, false))).toBe(true);
    expect(xLinked(c('a', false, false, false), c('b', false, false))).toBe(false);
    // 不紧挨着的不算，哪怕两头都有线
    expect(xLinked(c('a', false, true, false), c('b', true, false, false))).toBe(false);
    expect(xLinked(undefined, c('b', true, false))).toBe(false);
    // 串帖：线只测到每张的下方，对过账后中间那张带得上前后
    const thread = [c('me', false, true, false), c('me', true, true), c('me', true, false)];
    expect(pickThreadContext(thread, 1)).toEqual({ parent: 0, before: [], after: [2], parentMissing: false, nextMissing: false });
  });

  // 判定和解读用的是同一对卡片（DECISIONS §130）
  it('上面连着的那一条是谁发的：同一作者 / 别人；没连着、没读到用户名就不猜', () => {
    // 截图里的那一组：引用帖 → 别人的回复 → 楼主的回复
    const talk = [c('boringmarketer', false, true, false), c('gregisenberg', true, true), c('boringmarketer', true, false)];
    expect([xAboveAuthor(talk[0], talk[1]!), xAboveAuthor(talk[1], talk[2]!)]).toEqual(['other', 'other']);
    expect(pickThreadContext(talk, 1)).toEqual({ parent: 0, before: [], after: [], parentMissing: false, nextMissing: false });
    // 串帖：用户名大小写不同也是同一个人
    expect(xAboveAuthor(c('Me', false, true, false), c('me', true, true))).toBe('same');
    // 接在别人下面、自己又往下续了一条：上面是别人（回复），下面那条照样当同一作者的下文带上
    const cont = [c('other', false, true, false), c('me', true, true), c('me', true, false)];
    expect(xAboveAuthor(cont[0], cont[1]!)).toBe('other');
    expect(pickThreadContext(cont, 1)).toMatchObject({ parent: 0, after: [2] });
    // 认不出：上一张没渲染 / 隔着"显示更多" / 没有连接线 / 有一边没读到用户名
    expect(xAboveAuthor(undefined, c('me', true, true))).toBeNull();
    expect(xAboveAuthor(c('me', false, true, false), c('me', true, true, false))).toBeNull();
    expect(xAboveAuthor(c('me', false, false, false), c('me', false, true))).toBeNull();
    expect(xAboveAuthor(c('', false, true, false), c('me', true, true))).toBeNull();
    expect(xAboveAuthor(c('', false, true, false), c('', true, true))).toBeNull();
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
const input = (over: Partial<XInterpretInput> = {}): XInterpretInput => ({ kind: 'standalone', repost: false, post: post('正文'), replyHandles: [], parentMissing: false, nextMissing: false, threadBefore: [], threadAfter: [], ...over });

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
  });

  it('写深（DECISIONS §123）：每项约 120–180 字；背景讲机制，立场分三层，没上下文时说在参与哪场讨论；不复述、不空话对冲', () => {
    const { system } = buildXContextPrompt(input(), []);
    expect(system).toContain(`约 ${X_CONTEXT.targetChars.min}–${X_CONTEXT.targetChars.max} 字`);
    expect(X_CONTEXT.targetChars).toEqual({ min: 120, max: 180 });
    expect(system).not.toContain('60 字以内');
    // 背景：解释术语和机制，不许只罗列名词；不知道就明说
    expect(system).toMatch(/background[^\n]*是什么、怎么运作/);
    expect(system).toContain('只罗列名词不算解释');
    expect(system).toContain('我不了解');
    // 立场：主张、证据、未经核实
    expect(system).toMatch(/stance[^\n]*主张[^\n]*证据[^\n]*未经核实/);
    // 在回应什么：没有上下文时说明它在参与哪场讨论
    expect(system).toMatch(/respondingTo[^\n]*不要只写"看不出在回应什么"[^\n]*哪一场讨论/);
    expect(system).toContain('不要复述正文');
    expect(system).toContain('不要空话式的对冲');
    expect(system).toContain('没有联网');
  });

  it('提示词变长了，发出去的内容没有多：还是那几项', () => {
    const d = parse(buildXContextPrompt(input(), []).user);
    expect(Object.keys(d)).toEqual(['type', 'post', 'quote', 'replyTo', 'thread', 'missing']);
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
      repost: true,
      reposter: { name: '转发的人', handle: 'rt' },
      quote: { ...post('被引用的原帖', 'quoted', 'Q'), media: true },
      replyHandles: ['someone'],
      parent: post('别人的上一条', 'someone', 'S'),
      threadBefore: [],
      threadAfter: [post('下一条'), post('再下一条')],
    });
    const gaps = xContextGaps(full);
    const d = parse(buildXContextPrompt(full, gaps).user);
    expect(d.type).toBe('转帖 + 串帖中段 + 引用');
    expect(d.repostedBy).toBe('转发的人（@rt）');
    expect(d.originalAuthor).toBe('作者（@author）');
    expect(d.innerType).toBe('串帖中段 + 引用');
    expect(d.quotes).toBe('Q（@quoted）');
    expect(d.quote).toEqual({ author: 'Q（@quoted）', text: '被引用的原帖', media: '带图片 / 视频，内容没有读' });
    expect(d.replyTo).toEqual({ handles: ['@someone'], post: { author: 'S（@someone）', text: '别人的上一条' } });
    expect(d.thread).toEqual({ note: '同一作者、在页面上和这一条连着的帖子（按页面顺序）', before: [], after: ['下一条', '再下一条'] });
  });

  it('转帖两层都带上：谁转发的、原作者是谁、里面那一条是什么、在回复谁；提示词写明转发不代表转发者的立场（DECISIONS §127）', () => {
    const rt = input({ kind: 'reply', repost: true, reposter: { name: 'Riley', handle: 'riley' }, post: post('It will be', 'elon', 'Elon'), replyHandles: ['riley'] });
    const { system, user } = buildXContextPrompt(rt, xContextGaps(rt));
    const d = parse(user);
    expect(d).toMatchObject({ type: '转帖 + 回复', repostedBy: 'Riley（@riley）', originalAuthor: 'Elon（@elon）', innerType: '回复', replyTo: { handles: ['@riley'] } });
    expect(system).toContain('转发本身不代表转发者的立场');
    expect(system).toContain('不是转发者在回复谁');
    // 里面是独立帖
    expect(parse(buildXContextPrompt(input({ repost: true, reposter: { name: 'R', handle: 'r' } }), []).user)).toMatchObject({ type: '转帖', innerType: '独立帖' });
    // 认出是转帖、没读到是谁：照实写
    const anon = input({ repost: true });
    expect(xContextGaps(anon)).toEqual(['这是一条转帖，但没读到是谁转发的']);
    expect(parse(buildXContextPrompt(anon, []).user).repostedBy).toBe('（没读到转发者）');
    // 不是转帖的，页面就算交来转发者也不要
    expect(sanitizeXInterpretInput({ kind: 'reply', post: post('a'), reposter: { name: 'R', handle: 'r' } })).toMatchObject({ repost: false });
    expect(sanitizeXInterpretInput({ kind: 'reply', post: post('a'), reposter: { name: 'R', handle: 'r' } })?.reposter).toBeUndefined();
    expect(sanitizeXInterpretInput({ kind: 'reply', repost: true, post: post('a'), reposter: { name: 'R', handle: 'r' } })).toMatchObject({ repost: true, reposter: { name: 'R', handle: 'r' } });
  });

  it('上面连着的是同一作者：算串帖的上一条（排在上文最后），不重复发', () => {
    const d = parse(buildXContextPrompt(input({ kind: 'thread-middle', parent: post('第二条'), threadBefore: [post('第一条')], threadAfter: [post('第四条')] }), []).user);
    expect((d.thread as { before: string[] }).before).toEqual(['第一条', '第二条']);
    expect((d.replyTo as { post: string }).post).toContain('同一作者的上一条');
    expect(JSON.stringify(d).match(/第二条/g)).toHaveLength(1);
  });

  // Kol Tregaskes 的第三条（DECISIONS §132）：是串帖续帖，又引用了别人
  it('串帖续帖又引用了别人：类型、是不是接着自己写的、引用了谁都写上，和徽章一致', () => {
    const tail = input({ kind: 'thread-tail', post: post('第三条', 'kol', 'Kol'), quote: post('别人的原帖', 'quoted', 'Q'), parent: post('第二条', 'kol', 'Kol'), threadBefore: [post('第一条', 'kol', 'Kol')] });
    expect(sanitizeXInterpretInput(tail)?.kind).toBe('thread-tail');
    const { system, user } = buildXContextPrompt(tail, xContextGaps(tail));
    const d = parse(user);
    expect(d.type).toBe('串帖续帖 + 引用');
    expect(d.selfThread).toBe('是：接在作者自己的上一条下面');
    expect(d.quotes).toBe('Q（@quoted）');
    expect(d.quote).toEqual({ author: 'Q（@quoted）', text: '别人的原帖' });
    expect((d.thread as { before: string[] }).before).toEqual(['第一条', '第二条']);
    expect(d.missing).toBe('无');
    expect(system).toContain('不是他在回别人');
    expect(system).toContain('引用本身不代表赞同对方');
    // 中段另写明下面还连着；转帖里面的也一样
    expect(parse(buildXContextPrompt({ ...tail, kind: 'thread-middle' }, []).user).selfThread).toContain('下面还连着帖子');
    expect(parse(buildXContextPrompt({ ...tail, repost: true, reposter: { name: 'R', handle: 'r' } }, []).user)).toMatchObject({ type: '转帖 + 串帖续帖 + 引用', innerType: '串帖续帖 + 引用', repostedBy: 'R（@r）' });
    // 回复别人又引用：两层都有，但不是接着自己写的
    const reply = parse(buildXContextPrompt(input({ kind: 'reply', parent: post('对方', 'other', 'O'), quote: post('原帖', 'quoted', 'Q') }), []).user);
    expect(reply.type).toBe('回复 + 引用');
    expect(reply.selfThread).toBeUndefined();
    // 没有引用、不是串帖：两样都不写
    const plain = parse(buildXContextPrompt(input(), []).user);
    expect(plain.selfThread).toBeUndefined();
    expect(plain.quotes).toBeUndefined();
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
    // 写深的内容不被截掉：比提示词要的上限长一倍、夹着英文术语的一项原样留着
    expect(X_CONTEXT.lineMaxChars).toBeGreaterThanOrEqual(X_CONTEXT.targetChars.max * 3);
    const long = '分类器是在模型之外检查对话内容的一道自动关卡（safety classifier），'.repeat(9);
    expect(long.length).toBeGreaterThan(X_CONTEXT.targetChars.max * 2);
    expect(parseXInterpretation({ respondingTo: 'a', background: long, stance: 'c' })?.background).toBe(long);
    for (const bad of [undefined, 'text', {}, { respondingTo: 'a', background: 'b' }, { respondingTo: 'a', background: ' ', stance: 'c' }, { respondingTo: 1, background: 'b', stance: 'c' }]) expect(parseXInterpretation(bad)).toBeUndefined();
  });

  it('后台的回答也校验：成形的照用，别的都变成一句"没解读成"', () => {
    const ok = sanitizeXInterpretReply({ ok: true, lines: { respondingTo: 'a', background: 'b', stance: 'c' }, gaps: ['缺一', 3, '缺二'], model: 'm', usd: 0.0012, estimatedPrice: false });
    expect(ok).toEqual({ ok: true, lines: { respondingTo: 'a', background: 'b', stance: 'c' }, gaps: ['缺一', '缺二'], model: 'm', deep: false, usd: 0.0012, estimatedPrice: false });
    expect(sanitizeXInterpretReply({ ok: true, lines: { respondingTo: 'a', background: 'b', stance: 'c' }, deep: true })).toMatchObject({ ok: true, deep: true });
    expect(sanitizeXInterpretReply({ ok: true, lines: { respondingTo: 'a', background: 'b', stance: 'c' }, deep: 'yes' })).toMatchObject({ ok: true, deep: false });
    expect(sanitizeXInterpretReply({ ok: true, lines: { respondingTo: 'a' } })).toEqual({ ok: false, message: '后台没有应答' });
    expect(sanitizeXInterpretReply(undefined)).toEqual({ ok: false, message: '后台没有应答' });
    expect(sanitizeXInterpretReply({ ok: false, message: '今日大模型预算已用完', hint: '明天再试' })).toEqual({ ok: false, message: '今日大模型预算已用完', hint: '明天再试' });
    expect(sanitizeXInterpretReply({ ok: true, lines: { respondingTo: 'a', background: 'b', stance: 'c' }, usd: -1 })).toMatchObject({ ok: true, usd: 0, gaps: [], model: '' });
  });

  it('结果下面那行小字：模型、花费、没有联网核实', () => {
    expect(xCostNote({ model: 'claude-haiku-5-5', usd: 0.00061, estimatedPrice: false })).toBe('claude-haiku-5-5 · $0.0006 · 只凭上面读到的文字，没有联网核实');
    expect(xCostNote({ model: '', usd: 0.0123, estimatedPrice: true })).toContain('约 $0.012（模型不在价格表里，按最贵一档估）');
    expect(xCostNote({ model: 'claude-opus-5-6', usd: 0.0312, estimatedPrice: false, deep: true })).toBe('claude-opus-5-6 · 深挖（思考强度 high） · $0.031 · 只凭上面读到的文字，没有联网核实');
    expect(xCostNote({ model: 'claude-opus-5-6', usd: 0.0312, estimatedPrice: false, deep: false })).toBe('claude-opus-5-6 · $0.031 · 只凭上面读到的文字，没有联网核实');
  });
});

describe('设置与任务', () => {
  it('默认开着；旧的设置里没有这一项时补上默认值，关掉的保持关掉', () => {
    expect(DEFAULT_SETTINGS.xContext).toEqual({ enabled: true, authorBackground: true, replyPreview: true, hideAds: true, hoverTranslate: true, translateTo: 'zh', translateDelayMs: 600, highlightTerms: true, slangHint: true, translateLlm: false });
    expect(mergeSettings(undefined).xContext.enabled).toBe(true);
    expect(mergeSettings({ llm: { provider: 'openai' } }).xContext.enabled).toBe(true);
    expect(mergeSettings({ xContext: { enabled: false } }).xContext.enabled).toBe(false);
  });
  it('"X 帖子解读"是一类单独记账的大模型调用；默认不走省钱档，用自己的专用模型 claude-opus-5-6（DECISIONS §123）', () => {
    expect(LLM_TASKS.xContext.label).toBe('X 帖子解读');
    expect(LLM_TASKS.xContext.tier).toBe('dedicated');
    expect(DEFAULT_SETTINGS.llm.taskModels.xContext).toEqual({ anthropic: 'claude-opus-5-6', openai: '' });
    expect(X_CONTEXT.effort).toEqual({ first: 'medium', deep: 'high' });
    expect(X_CONTEXT.timeoutMs).toBeGreaterThanOrEqual(180_000);
    expect(X_CONTEXT.modelChoices.anthropic).toEqual(['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5']);
    // 全局的省钱模型没有因此换掉
    expect(DEFAULT_SETTINGS.llm.economyModels.anthropic).toBe('claude-haiku-5-5');
    expect(DEFAULT_SETTINGS.subtitles.translationModels.anthropic).toBe('claude-haiku-5-5');
  });
});

// ── 解读服务 ──

const ANTHROPIC_KEY = fakeSecret('sk-ant-', 'test-key-for-x-context-tests');
const OPENAI_KEY = fakeSecret('sk-proj-', 'test-key-for-x-context-tests');
const ANSWER = { respondingTo: '在回应 Example Lab 发布的对齐技术综述', background: '"aligned"一语双关：模型对齐与公司内部一致', stance: '嘲讽，认为公司自己都不一致' };

function makeCtx(opts: { answer?: unknown; status?: number; enabled?: boolean; budget?: number; llm?: Record<string, unknown> } = {}) {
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
    await stores.settings.write(kv, { ...s, llm: { ...s.llm, provider: 'anthropic', dailyBudgetUsd: opts.budget ?? s.llm.dailyBudgetUsd, ...opts.llm }, xContext: { ...s.xContext, enabled: opts.enabled ?? true } });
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

  it('默认用 claude-opus-5-6、思考强度 medium；「重新解读」是深挖：同一个模型，强度升到 high（DECISIONS §123）', async () => {
    const { ctx, calls, init } = makeCtx();
    await init();
    const first = await interpretXPost(ctx, QUOTE_POST);
    expect(first).toMatchObject({ ok: true, model: 'claude-opus-5-6', deep: false });
    expect(calls[0]!.body).toMatchObject({ model: 'claude-opus-5-6', max_tokens: LLM_TASKS.xContext.maxOutputTokens, output_config: { effort: 'medium' } });
    const again = await interpretXPost(ctx, QUOTE_POST, { deep: true });
    expect(again).toMatchObject({ ok: true, model: 'claude-opus-5-6', deep: true });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.body).toMatchObject({ model: 'claude-opus-5-6', max_tokens: LLM_TASKS.xContext.maxOutputTokens, output_config: { effort: 'high' } });
    // 深挖只改强度：发出去的提示词和帖子内容一模一样
    expect(calls[1]!.body.system).toBe(calls[0]!.body.system);
    expect(calls[1]!.body.messages).toEqual(calls[0]!.body.messages);
    // 花费按 Opus 5.6 的单价（$4 / $20 每百万 token）记
    expect(first.ok && first.usd).toBeCloseTo((800 * 4 + 200 * 20) / 1e6, 8);
    expect(first.ok && first.estimatedPrice).toBe(false);
    const day = Object.values((await stores.llmLedger.read(ctx.kv)).days)[0];
    expect(day?.byTask.xContext?.calls).toBe(2);
  });

  it('设置里可以改回 Sonnet 5.6 或 Haiku：只换这一项的模型，强度照旧', async () => {
    const sonnet = makeCtx({ llm: { taskModels: { xContext: { anthropic: 'claude-sonnet-5-6', openai: '' } } } });
    await sonnet.init();
    const r = await interpretXPost(sonnet.ctx, QUOTE_POST, { deep: true });
    expect(r).toMatchObject({ ok: true, model: 'claude-sonnet-5-6', deep: true, estimatedPrice: false });
    expect(sonnet.calls[0]!.body).toMatchObject({ model: 'claude-sonnet-5-6', output_config: { effort: 'high' } });
    expect(r.ok && r.usd).toBeCloseTo((800 * 2 + 200 * 10) / 1e6, 8);
    const haiku = makeCtx({ llm: { taskTiers: { xContext: 'economy' } } });
    await haiku.init();
    expect(await interpretXPost(haiku.ctx, QUOTE_POST)).toMatchObject({ ok: true, model: 'claude-haiku-5-5', deep: false });
    expect(haiku.calls[0]!.body).toMatchObject({ model: 'claude-haiku-5-5', output_config: { effort: 'medium' } });
  });

  it('预扣按新模型的最坏情况算：默认上限 $0.5 够点一次；上限低于最坏情况时不发请求，说出要多少、还剩多少、怎么办', async () => {
    const ok = makeCtx();
    await ok.init();
    expect((await interpretXPost(ok.ctx, QUOTE_POST)).ok).toBe(true);
    const tight = makeCtx({ budget: 0.1 });
    await tight.init();
    const r = await interpretXPost(tight.ctx, QUOTE_POST, { deep: true });
    expect(tight.calls).toHaveLength(0);
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/今天的大模型预算不够这次调用：最多可能花 \$0\.1\d\d，还剩 \$0\.100（上限 \$0\.10），已停止调用/), hint: expect.stringContaining('调高每日上限') });
    // 没有绕过预算的路：预算不够时不会换一个便宜的模型悄悄发出去
    expect((await stores.llmLedger.read(tight.ctx.kv)).days).toEqual({});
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

// 「检查 X 页面」（DECISIONS §120）：徽章不出现时页面上是静默的，设置页靠页面脚本数出来的个数说卡在哪一步
describe('X 上下文解读：检查 X 页面', () => {
  const X = ['https://x.com/'];
  const report = (over: Partial<XDiagReport> = {}): XDiagReport => ({
    enabled: true,
    timeline: true,
    post: null,
    articles: 8,
    nested: 2,
    marked: 8,
    read: 8,
    badges: 8,
    missing: { author: 0, anchor: 0, error: 0 },
    author: { mark: 8, link: 0 },
    anchor: { group: 8, buttons: 0, column: 0 },
    kinds: { standalone: 3, reply: 2, quote: 1, 'thread-middle': 1, 'thread-tail': 1, unknown: 0 },
    dual: { reply: 1, quote: 0, 'thread-middle': 0, 'thread-tail': 0, unknown: 0 },
    quoted: { reply: 0, 'thread-middle': 1, 'thread-tail': 1 },
    noAvatar: 0,
    noText: 0,
    signals: { repost: 2, reply: 2, quote: 1, above: 2, below: 2, stray: 0 },
    connectors: { adjacent: 7, borrowedAbove: 1, borrowedBelow: 0, both: { same: 1, other: 0, unknown: 0 }, up: { same: 1, other: 2, unknown: 0 }, doubt: { avatar: 0, suspect: 0, neighbor: 0 }, drawn: { block: 2, border: 0, gradient: 0, pseudo: 0, outside: 0 } },
    ads: { on: true, hidden: 0, total: 0, shown: 0, linkless: 0, labelled: 0 },
    placeErrors: 0,
    lastError: '',
    sample: '── 第 1 张：读出来了\n<article role="none">\n «12字»\n',
    ...over,
  });

  it('作者栏认不出来时，从帖子链接里取发帖人的用户名', () => {
    expect(xStatusHandleFromHref('https://x.com/lydiahallie/status/2130000000000000001', X)).toBe('lydiahallie');
    expect(xStatusHandleFromHref('https://x.com/lydiahallie/status/2130000000000000001?s=20', X)).toBe('lydiahallie');
    // 不是帖子自己的链接：子页、功能页、主页、别的站
    expect(xStatusHandleFromHref('https://x.com/lydiahallie/status/2130000000000000001/analytics', X)).toBeUndefined();
    expect(xStatusHandleFromHref('https://x.com/i/status/2130000000000000001', X)).toBeUndefined();
    expect(xStatusHandleFromHref('https://x.com/lydiahallie', X)).toBeUndefined();
    expect(xStatusHandleFromHref('https://x.com.evil.example/a/status/2130000000000000001', X)).toBeUndefined();
  });

  it('检查结果里的链接只写类别，不带用户名和帖子 ID', () => {
    expect(xLinkKind('https://x.com/lydiahallie', X)).toBe('主页');
    expect(xLinkKind('https://x.com/lydiahallie/status/2130000000000000001', X)).toBe('帖子');
    expect(xLinkKind('https://x.com/lydiahallie/status/2130000000000000001/photo/1', X)).toBe('帖子的子页');
    expect(xLinkKind('https://x.com/i/grok', X)).toBe('X 的其他页');
    expect(xLinkKind('https://x.com/home', X)).toBe('X 的其他页');
    expect(xLinkKind('https://example.com/a', X)).toBe('站外');
    expect(xLinkKind('not a url', X)).toBe('站外');
  });

  it('页面交来的检查结果当不可信输入校验：数字收进范围，结构摘要截断，不像样的不要', () => {
    expect(sanitizeXDiagReport(undefined)).toBeUndefined();
    expect(sanitizeXDiagReport('x')).toBeUndefined();
    expect(sanitizeXDiagReport({ enabled: 'yes', timeline: true })).toBeUndefined();
    const d = sanitizeXDiagReport({
      enabled: true,
      timeline: true,
      articles: 12.7,
      marked: -3,
      read: 'many',
      badges: 1e9,
      missing: { author: 2, anchor: null },
      author: 'x',
      anchor: { group: 3, buttons: 1, column: Number.NaN },
      kinds: { standalone: 2, bogus: 9 },
      nested: 4.2,
      dual: { reply: 2, quote: 'x', standalone: 5 },
      quoted: { reply: 1.5, 'thread-tail': -2, quote: 7 },
      noAvatar: 1,
      noText: 2.9,
      signals: { repost: 3, quote: '2', stray: -1 },
      connectors: { adjacent: 5.5, borrowedAbove: '2', borrowedBelow: 1, both: { same: 1.9, other: '3', bogus: 4 }, doubt: { suspect: 2, bogus: 1 }, drawn: 'x', extra: 4 },
      placeErrors: 3,
      lastError: `NotFoundError:\n  ${'x'.repeat(400)}`,
      sample: 'a'.repeat(X_CONTEXT.diagSampleChars + 500),
      extra: 'ignored',
    });
    expect(d).toEqual({
      enabled: true,
      timeline: true,
      post: null,
      articles: 12,
      nested: 4,
      marked: 0,
      read: 0,
      badges: 9999,
      missing: { author: 2, anchor: 0, error: 0 },
      author: { mark: 0, link: 0 },
      anchor: { group: 3, buttons: 1, column: 0 },
      kinds: { standalone: 2, reply: 0, quote: 0, 'thread-middle': 0, 'thread-tail': 0, unknown: 0 },
      dual: { reply: 2, quote: 0, 'thread-middle': 0, 'thread-tail': 0, unknown: 0 },
      quoted: { reply: 1, 'thread-middle': 0, 'thread-tail': 0 },
      noAvatar: 1,
      noText: 2,
      signals: { repost: 3, reply: 0, quote: 0, above: 0, below: 0, stray: 0 },
      connectors: { adjacent: 5, borrowedAbove: 0, borrowedBelow: 1, both: { same: 1, other: 0, unknown: 0 }, up: { same: 0, other: 0, unknown: 0 }, doubt: { avatar: 0, suspect: 2, neighbor: 0 }, drawn: { block: 0, border: 0, gradient: 0, pseudo: 0, outside: 0 } },
      ads: { on: false, hidden: 0, total: 0, shown: 0, linkless: 0, labelled: 0 },
      placeErrors: 3,
      lastError: `NotFoundError: ${'x'.repeat(200 - 'NotFoundError: '.length)}`,
      sample: 'a'.repeat(X_CONTEXT.diagSampleChars),
    });
    expect(sanitizeXDiagReport({ enabled: false, timeline: false })?.sample).toBe('');
    expect(sanitizeXDiagReport({ enabled: false, timeline: false })?.signals).toEqual({ repost: 0, reply: 0, quote: 0, above: 0, below: 0, stray: 0 });
    // 旧版页面脚本的结果里没有连接线明细：全按 0
    expect(sanitizeXDiagReport({ enabled: true, timeline: true })?.connectors).toEqual({ adjacent: 0, borrowedAbove: 0, borrowedBelow: 0, both: { same: 0, other: 0, unknown: 0 }, up: { same: 0, other: 0, unknown: 0 }, doubt: { avatar: 0, suspect: 0, neighbor: 0 }, drawn: { block: 0, border: 0, gradient: 0, pseudo: 0, outside: 0 } });
  });

  it('一句结论说清卡在哪一步', () => {
    // 设置里关着、不在时间线上：不往下数
    expect(xDiagSummary(report({ enabled: false }))).toMatchObject({ ok: false, lines: [] });
    expect(xDiagSummary(report({ enabled: false })).verdict).toContain('设置里关着');
    expect(xDiagSummary(report({ timeline: false })).verdict).toContain('不在首页时间线（x.com/home）上，也不在某一条帖子的页面上');
    // 一张卡片都没有
    const none = xDiagSummary(report({ articles: 0, marked: 0, read: 0, badges: 0 }));
    expect(none.ok).toBe(false);
    expect(none.verdict).toContain('一张帖子卡片都没找到');
    // 有卡片但都读不出骨架：说出是哪一样认不出
    const noAuthor = xDiagSummary(report({ read: 0, badges: 0, missing: { author: 8, anchor: 0, error: 0 } }));
    expect(noAuthor.ok).toBe(false);
    expect(noAuthor.verdict).toContain('找到了 8 张卡片，但一张都读不出骨架');
    expect(noAuthor.verdict).toContain('认不出作者');
    expect(xDiagSummary(report({ read: 0, badges: 0, missing: { author: 1, anchor: 7, error: 0 } })).verdict).toContain('找不到放徽章的位置');
    expect(xDiagSummary(report({ read: 0, badges: 0, missing: { author: 0, anchor: 0, error: 8 } })).verdict).toContain('读卡片的时候出错了');
    // 读出来了但徽章没留住
    const gone = xDiagSummary(report({ badges: 0 }));
    expect(gone.ok).toBe(false);
    expect(gone.verdict).toContain('一个徽章都没留住');
    expect(gone.verdict).toContain('被 X 的页面拿掉了');
    const threw = xDiagSummary(report({ badges: 0, placeErrors: 5, lastError: 'HierarchyRequestError: x' }));
    expect(threw.verdict).toContain('往页面上放的时候出错了');
    expect(threw.lines).toContain('页面上现有的徽章：0 个；放徽章时出错 5 次（最近一次：HierarchyRequestError: x）');
    // 正常
    const TAIL = '徽章的类型和你看到的对不上时（比如转帖的标成了独立帖），把下面这份结果发给开发者。';
    expect(xDiagSummary(report())).toMatchObject({ ok: true, verdict: `正常：这一页有 8 个徽章。${TAIL}` });
    expect(xDiagSummary(report({ read: 7, badges: 7, missing: { author: 1, anchor: 0, error: 0 } })).verdict).toBe(`正常：这一页有 7 个徽章；另有 1 张读不出骨架（广告之外还有的话，把下面这份结果发给开发者）。${TAIL}`);
    // 真实页面（2026-12-22）：卡片不带 X 的标记，作者全靠帖子链接认——这是正常情况，不再当成"备用办法"提醒
    expect(xDiagSummary(report({ marked: 0, author: { mark: 0, link: 8 } })).verdict).toBe(`正常：这一页有 8 个徽章。${TAIL}`);
    // 操作栏靠备用办法认出来的：能用，但提醒一声
    const fallback = xDiagSummary(report({ author: { mark: 6, link: 2 }, anchor: { group: 5, buttons: 2, column: 1 } }));
    expect(fallback.ok).toBe(true);
    expect(fallback.verdict).toContain('其中 3 张的操作栏是靠备用办法认出来的');
    // 徽章有了，但多数判定不了：结构信号认不全
    const blind = xDiagSummary(report({ kinds: { standalone: 2, reply: 0, quote: 0, 'thread-middle': 0, 'thread-tail': 0, unknown: 6 } }));
    expect(blind.ok).toBe(false);
    expect(blind.verdict).toContain('8 张里有 6 张判定不了（未知）');
  });

  it('明细和整份文字：每一步各几张，带版本号', () => {
    const d = report({ articles: 9, read: 8, missing: { author: 0, anchor: 1, error: 0 }, author: { mark: 7, link: 1 }, anchor: { group: 6, buttons: 1, column: 1 }, noAvatar: 2 });
    const lines = xDiagSummary(d).lines;
    expect(lines).toContain('页面上的帖子卡片（<article>）：9 张，其中带 X 的卡片标记的 8 张、里面还套着一层 <article> 的 2 张');
    expect(lines).toContain('读出骨架的：8 张；读不出的：1 张（认不出作者 0、找不到放徽章的位置 1、读的时候出错 0）');
    expect(lines).toContain('作者怎么认的：X 的作者栏标记 7 张，帖子链接 1 张');
    expect(lines).toContain('徽章放在哪儿：操作栏上方 6 张，靠按钮认出的操作栏上方 1 张，卡片内容末尾 1 张');
    expect(lines).toContain('类型（转帖按里面那一条算）：独立帖 3、回复 2、引用 1、串帖中段 1、串帖续帖 1、未知 0；看不出头像上方有没有连接线的 2 张，没找到正文的 0 张');
    // 连接线的明细（DECISIONS §122）：有几张是靠相邻卡片对出来的、看不出来是为什么、线是怎么画的
    expect(lines).toContain('连接线：和上一张卡片紧挨着的 7 张；上方的连接靠上一张卡片对出来的 1 张，下方的连接靠下一张对出来的 0 张；看不出来的原因：没找到头像 0 张、那个位置上有认不出的东西 0 张、上一张看不出来 0 张');
    expect(lines).toContain('上下都连着的 1 张：上面那一条是同一作者的 1 张（算串帖中段），是别人的 0 张、认不出是谁的 0 张（都算回复）');
    expect(lines).toContain('连接线怎么画的：卡片里的细块 2 张、块的边线 0 张、渐变背景 0 张、伪元素 0 张、画在卡片外面 0 张');
    // 双标签的卡片数（DECISIONS §127）
    expect(lines).toContain('转帖：2 张，其中带两个或三个徽章的 1 张（转帖 + 回复 1、转帖 + 引用 0、转帖 + 串帖中段 0、转帖 + 串帖续帖 0、转帖 + 未知 0），只有「转帖」的 1 张');
    expect(lines).toContain('「引用」和别的徽章并排的 2 张（回复 + 引用 0、串帖中段 + 引用 1、串帖续帖 + 引用 1）');
    expect(lines).toContain('只有上面连着的 3 张：上面那一条是同一作者的 1 张（算串帖续帖），是别人的 2 张、认不出是谁的 0 张（都算回复）');
    expect(lines).toContain('结构信号：转发提示行 2 张、回复对象行 2 张、引用卡片 1 张、头像上方连接线 2 张、下方连接线 2 张、认不出的提示行 0 张');
    expect(lines).toContain('页面上现有的徽章：8 个；放徽章时出错 0 次');
    const text = xDiagText(d, '0.1.0.104');
    expect(text.split('\n')[0]).toBe('TubeMuse 0.1.0.104「X 上下文解读」检查结果（不含帖子的文字、用户名和链接）');
    expect(text).toContain('卡片的结构摘要：\n── 第 1 张：读出来了\n<article role="none">');
    expect(xDiagText(report({ sample: '' }), '1')).not.toContain('结构摘要');
  });
});

describe('帖子页（DECISIONS §133）', () => {
  const X = ['https://x.com/'];

  it('认得出首页时间线、帖子页和看图层；别的页面都不算', () => {
    expect(xPageOf('https://x.com/home', X)).toEqual({ kind: 'home' });
    expect(xPageOf('https://x.com/AndrewCurran_/status/2135810964352352256', X)).toEqual({ kind: 'post', id: '2135810964352352256', viewer: false });
    expect(xPageOf('https://x.com/i/status/2135810964352352256/?s=20&t=abc#x', X)).toEqual({ kind: 'post', id: '2135810964352352256', viewer: false });
    expect(xPageOf('https://x.com/a/status/2135810964352352256/photo/2', X)).toEqual({ kind: 'post', id: '2135810964352352256', viewer: true });
    expect(xPageOf('https://x.com/a/status/2135810964352352256/video/1', X)).toMatchObject({ viewer: true });
    for (const u of [
      'https://x.com/a',
      'https://x.com/search?q=a',
      'https://x.com/a/status/2135810964352352256/quotes',
      'https://x.com/a/status/2135810964352352256/analytics',
      'https://x.com/a/status/2135810964352352256/photo/1/edit',
      'https://x.com/a/status/abc',
      'https://x.com/i/bookmarks',
      'https://example.com/a/status/2135810964352352256',
    ])
      expect(xPageOf(u, X), u).toBeUndefined();
  });

  it('回复区：主帖之下、到下一段的标题为止；没见过主帖就说不出', () => {
    expect(xInReplies(900, { top: 243 })).toBe(true);
    expect(xInReplies(0, { top: 243 })).toBe(false);
    expect(xInReplies(243, { top: 243 })).toBe(false);
    expect(xInReplies(900, { top: 243, end: 2000 })).toBe(true);
    expect(xInReplies(2100, { top: 243, end: 2000 })).toBe(false);
    expect(xInReplies(900, undefined)).toBe(false);
  });

  it('回复区里没有连接线的：直接回复主帖，不标独立帖；主帖作者自己接着写的算串帖', () => {
    const at = (over: Partial<XCardSignals>) => classifyXCard(sig({ place: 'reply', ...over }));
    expect(xBadgeText(at({ aboveAuthor: 'other' }))).toBe('回复');
    expect(at({ aboveAuthor: 'other' }).basis.join('；')).toContain('头像上方没有连接线：直接回复主帖；主帖是别人发的，这一条是对它的回复');
    expect(xBadgeText(at({}))).toBe('回复');
    expect(xBadgeText(at({ aboveAuthor: 'other', connectorBelow: true }))).toBe('回复');
    expect(xBadgeText(at({ aboveAuthor: 'other', quoteCard: true }))).toBe('回复 + 引用');
    expect(xBadgeText(at({ aboveAuthor: 'same' }))).toBe('串帖续帖');
    expect(xBadgeText(at({ aboveAuthor: 'same', connectorBelow: true }))).toBe('串帖中段');
    // 看不出有没有连接线：一定在回复某一条，只是不知道是哪一条；不当成直接回复主帖
    const vague = sig({ place: 'reply', connectorAbove: null, connectorDoubt: 'suspect' });
    expect(xRepliesToFocal(vague)).toBe(false);
    expect(xBadgeText(classifyXCard(vague))).toBe('回复');
    expect(classifyXCard(vague).basis.join('；')).toContain('不知道回复的是哪一条');
    // 对话组里连着线的照原来的规则（§130、§132），不看主帖
    expect(xRepliesToFocal(sig({ place: 'reply', connectorAbove: true }))).toBe(false);
    expect(xBadgeText(at({ connectorAbove: true, connectorBelow: true, aboveAuthor: 'other' }))).toBe('回复');
    expect(xBadgeText(at({ connectorAbove: true, aboveAuthor: 'same' }))).toBe('串帖续帖');
    expect(at({ connectorAbove: true, aboveAuthor: 'other' }).basis.join('；')).not.toContain('主帖');
  });

  it('主帖：规则和时间线上一样；下面有作者自己接着写的就算下面还连着', () => {
    const main = (over: Partial<XCardSignals>) => classifyXCard(sig({ place: 'focal', ...over }));
    expect(xBadgeText(main({}))).toBe('独立帖');
    expect(xBadgeText(main({ quoteCard: true }))).toBe('引用');
    expect(xBadgeText(main({ connectorAbove: true, aboveAuthor: 'other' }))).toBe('回复');
    expect(xBadgeText(main({ connectorAbove: true, aboveAuthor: 'other', continued: true }))).toBe('回复');
    expect(xBadgeText(main({ connectorAbove: true, aboveAuthor: 'same' }))).toBe('串帖续帖');
    expect(xBadgeText(main({ connectorAbove: true, aboveAuthor: 'same', continued: true }))).toBe('串帖中段');
    // 串帖第一条：和时间线上一样，不是接着谁写的
    expect(xBadgeText(main({ continued: true }))).toBe('独立帖');
    // 上面那一块不是帖子（原帖看不到了）：不敢说是独立帖
    expect(xBadgeText(main({ maskedAbove: true }))).toBe('未知');
    expect(xBadgeText(main({ maskedAbove: true, replyRow: true }))).toBe('回复');
  });

  it('还没认出主帖：没有别的信号的标「未知」，不标独立帖', () => {
    const lost = classifyXCard(sig({ place: 'lost' }));
    expect(lost.kind).toBe('unknown');
    expect(lost.basis.join('；')).toContain('没认出这一页的主帖');
    expect(classifyXCard(sig({ place: 'lost', connectorAbove: true, aboveAuthor: 'other' })).kind).toBe('reply');
  });

  it('解读带上主帖：直接回复主帖的，父帖就是它，不管隔着几张', () => {
    const c = (handle: string, above: boolean, below: boolean, focal?: number | null): XThreadCard => ({ handle, connectorAbove: above, connectorBelow: below, adjacentToPrev: true, ...(focal === undefined ? {} : { focal }) });
    // 原帖 → 主帖（作者 me）｜别人、别人 → me、me、me → me
    const cards = [c('root', false, true), c('me', true, true), c('a', false, false, 1), c('b', false, true, 1), c('me', true, false), c('ME', false, false, 1), c('me', false, true, 1), c('me', true, false)];
    expect(pickThreadContext(cards, 2)).toEqual({ parent: 1, before: [], after: [], parentMissing: false, nextMissing: false });
    expect(pickThreadContext(cards, 4)).toMatchObject({ parent: 3, before: [], after: [] });
    // 主帖：上面是它回复的那一条，下面是作者自己直接接着写的（第 4 张接在别人下面，不算）
    expect(pickThreadContext(cards, 1)).toEqual({ parent: 0, before: [], after: [5, 6, 7], parentMissing: false, nextMissing: false });
    // 作者自己接着写的：上一条是主帖
    expect(pickThreadContext(cards, 6)).toMatchObject({ parent: 1, after: [7] });
    expect(pickThreadContext(cards, 7)).toMatchObject({ parent: 6, before: [1] });
    // 主帖滚出去了：照实说没有
    expect(pickThreadContext([c('a', false, false, null)], 0)).toMatchObject({ parentMissing: true });
  });

  it('检查结果多一行帖子页的明细；不像样的当 0', () => {
    const raw = { enabled: true, timeline: true, articles: 5, read: 5, badges: 5, anchor: { group: 5 }, kinds: { reply: 5 }, post: { focal: true, replies: 4.5, direct: { same: 1, other: 2, unknown: 'x' }, extra: 1 } };
    const d = sanitizeXDiagReport(raw)!;
    expect(d.post).toEqual({ focal: true, replies: 4, direct: { same: 1, other: 2, unknown: 0 } });
    expect(xDiagSummary(d).lines[0]).toBe('这一页是帖子页：认出了主帖；主帖下面回复区里的 4 张，其中没有连接线、按位置算直接回复主帖的 3 张（主帖作者自己接着写的 1 张，算串帖；别人的 2 张、认不出主帖是谁发的 0 张，都算回复）');
    expect(xDiagSummary({ ...d, post: null }).lines.some((l) => l.includes('帖子页'))).toBe(false);
    expect(xDiagSummary({ ...d, post: { focal: false, replies: 0, direct: { same: 0, other: 0, unknown: 0 } } }).lines[0]).toContain('没有认出主帖');
  });
});
