// 「Muse」页（DECISIONS §115）：会话 ID 与链接、页面上的日期怎么认、页面脚本交来的快照的校验与合并、
// 列表的顺序 / 日期格式 / "今天更新"、"亲眼看到新消息"的判断、设置与导出清空；日期后面的时刻 HH:MM（DECISIONS §117）；
// 播放器上的时间（"0:00"）不当成最后一条（DECISIONS §119）。
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, MUSE_CHATS, MUSE_PIN } from '../../src/config/defaults';
import {
  MUSE_MAIN_ID,
  MuseTailWatch,
  cleanMuseText,
  emptyMuseChatsState,
  forgetMuseChats,
  isMuseChatId,
  isMuseSite,
  isMuseUnlinkedId,
  mergeMuseSnapshot,
  museChatIdFromUrl,
  museChatList,
  museChatUrl,
  museClockText,
  museChatsToRead,
  museDateText,
  museIsPlayerClock,
  museMessageBody,
  museMessageLabel,
  museOneLine,
  musePinRows,
  musePinWidth,
  museUnlinkedId,
  museUpdated,
  parseMuseDate,
  parseMuseSnapshot,
  parseMuseTime,
  readMuseRow,
  sanitizeMuseChatsState,
  sanitizeMusePinState,
  sanitizeMuseTabState,
  type MuseChatsState,
  type MuseSnapshot,
} from '../../src/core/muse-chats';
import { dayKey, formatClockIn, zonedTime } from '../../src/core/time';
import type { AppContext } from '../../src/services/context';
import { clearAll, exportAll } from '../../src/services/data-service';
import { forgetMuse, ingestMuseSnapshot } from '../../src/services/muse-chats-service';
import { mergeSettings, stores } from '../../src/services/repo';
import { memoryKV, memoryLocker } from '../../src/services/storage';

const TZ = 'Asia/Shanghai';
// 北京时间 2026-12-21（周一）16:00
const NOW = Date.parse('2026-12-21T08:00:00Z');
const TODAY = '2026-12-21';
const MIN = 60_000;
const HOUR = 60 * MIN;
// 用户给的例子：https://muse.ai/thread/b66e9038-3669-4ef0-90d6-2caed342fb61
const A = 'b66e9038-3669-4ef0-90d6-2caed342fb61';
const B = '0a1b2c3d-1111-4222-8333-444455556666';
const C = '9f8e7d6c-aaaa-4bbb-8ccc-ddddeeeeffff';
const D = '12345678-90ab-4cde-8f01-234567890abc';

const day = (text: string, now = NOW): string | undefined => parseMuseDate(text, now, TZ)?.day;
const row = (id: string, title: string, ...extra: string[]) => ({ id, link: [title], extra });
function merge(state: MuseChatsState, raw: unknown, now = NOW): MuseChatsState {
  const snap = parseMuseSnapshot(raw);
  expect(snap, JSON.stringify(raw)).toBeDefined();
  return mergeMuseSnapshot(state, snap as MuseSnapshot, now, TZ);
}
const list = (state: MuseChatsState, today = TODAY) => museChatList(state, TZ, today);

describe('Muse 聊天：会话 ID 与链接', () => {
  it('站点首页和 /thread/main 是主聊天，/thread/<ID> 是旁聊（用户给的例子）；参数、结尾的斜杠不管', () => {
    expect(museChatIdFromUrl('https://muse.ai/')).toBe(MUSE_MAIN_ID);
    expect(museChatIdFromUrl('https://muse.ai/thread/main')).toBe(MUSE_MAIN_ID);
    expect(museChatIdFromUrl(`https://muse.ai/thread/${A}`)).toBe(A);
    expect(museChatIdFromUrl(`https://muse.ai/thread/${A}/?from=x#y`)).toBe(A);
  });

  it('新旁聊的草稿、别的页面、别的站、仿冒域名、http、带账号密码的都不认', () => {
    expect(museChatIdFromUrl('https://muse.ai/thread/new')).toBeUndefined();
    expect(museChatIdFromUrl('https://muse.ai/library')).toBeUndefined();
    expect(museChatIdFromUrl(`https://muse.ai/thread/${A}/files`)).toBeUndefined();
    expect(museChatIdFromUrl('https://muse.ai/thread/ab')).toBeUndefined();
    expect(museChatIdFromUrl(`https://www.muse.ai/thread/${A}`)).toBeUndefined();
    expect(museChatIdFromUrl(`https://muse.ai.evil.example/thread/${A}`)).toBeUndefined();
    expect(museChatIdFromUrl(`http://muse.ai/thread/${A}`)).toBeUndefined();
    expect(museChatIdFromUrl(`https://user:pw@muse.ai/thread/${A}`)).toBeUndefined();
    expect(museChatIdFromUrl('不是网址')).toBeUndefined();
    expect(isMuseSite('https://muse.ai/library')).toBe(true);
    expect(isMuseSite('https://example.com/')).toBe(false);
  });

  it('打开聊天用的网址：主聊天是站点首页，旁聊是 /thread/<ID>；能原样认回来', () => {
    expect(museChatUrl(MUSE_MAIN_ID)).toBe('https://muse.ai/');
    expect(museChatUrl(A)).toBe(`https://muse.ai/thread/${A}`);
    expect(museChatIdFromUrl(museChatUrl(A))).toBe(A);
    expect(isMuseChatId(A)).toBe(true);
    expect(isMuseChatId('new')).toBe(false);
    expect(isMuseChatId('a/b')).toBe(false);
    expect(isMuseChatId(42)).toBe(false);
  });
});

describe('Muse 聊天：页面上的日期', () => {
  it('用户说的那种"12月14日"：取不晚于今天的最近那一次', () => {
    expect(day('12月14日')).toBe('2026-12-14');
    expect(day('12月21日')).toBe(TODAY);
    // 12 月 25 日还没到：是去年的
    expect(day('12月25日')).toBe('2025-12-25');
    expect(day('1月3日')).toBe('2026-01-03');
    expect(day(' 12 月 14 日 ')).toBeUndefined();
    expect(day('12月14日 14:05')).toBe('2026-12-14');
  });

  it('带年份的、斜杠写法、英文月份都认；将来的日期、不存在的日期不认', () => {
    expect(day('2025年3月1日')).toBe('2025-03-01');
    expect(day('2026/12/14')).toBe('2026-12-14');
    expect(day('2026-12-14')).toBe('2026-12-14');
    expect(day('12/14')).toBe('2026-12-14');
    expect(day('12/14/2025')).toBe('2025-12-14');
    expect(day('Dec 14')).toBe('2026-12-14');
    expect(day('December 14, 2025')).toBe('2025-12-14');
    expect(day('14 Dec')).toBe('2026-12-14');
    expect(day('2027年1月1日')).toBeUndefined();
    expect(day('2月30日')).toBeUndefined();
    expect(day('13月1日')).toBeUndefined();
  });

  it('今天的几种写法：刚刚、几分钟前、只有时刻、"今天 14:05"；昨天、前天、几天前、星期几', () => {
    // 相对时间只给了个整数：at 是最晚可能的时刻，span 是这一段有多长（"2h" = 2 小时前到 3 小时前之间）
    expect(parseMuseDate('刚刚', NOW, TZ)).toEqual({ day: TODAY, at: NOW, span: MIN });
    expect(parseMuseDate('5分钟前', NOW, TZ)).toEqual({ day: TODAY, at: NOW - 5 * MIN, span: MIN });
    expect(parseMuseDate('3 小时前', NOW, TZ)).toEqual({ day: TODAY, at: NOW - 3 * HOUR, span: HOUR });
    expect(parseMuseDate('2h', NOW, TZ)).toEqual({ day: TODAY, at: NOW - 2 * HOUR, span: HOUR });
    // 不带"前"/ ago 的也认："1 小时""5分钟""1 hr""3 mins"；光一个"5分"不认
    expect(parseMuseDate('1 小时', NOW, TZ)).toEqual({ day: TODAY, at: NOW - HOUR, span: HOUR });
    expect(parseMuseDate('5分钟', NOW, TZ)).toEqual({ day: TODAY, at: NOW - 5 * MIN, span: MIN });
    expect(parseMuseDate('1 hr', NOW, TZ)).toEqual({ day: TODAY, at: NOW - HOUR, span: HOUR });
    expect(parseMuseDate('3 mins', NOW, TZ)).toEqual({ day: TODAY, at: NOW - 3 * MIN, span: MIN });
    expect(parseMuseDate('5分', NOW, TZ)).toBeUndefined();
    // 17 小时前已经是昨天（北京时间 16:00 往前 17 小时）
    expect(day('17小时前')).toBe('2026-12-20');
    expect(day('14:05')).toBe(TODAY);
    expect(day('下午 2:05')).toBe(TODAY);
    expect(day('2:05 PM')).toBe(TODAY);
    expect(day('今天')).toBe(TODAY);
    expect(day('今天 14:05')).toBe(TODAY);
    expect(day('Today')).toBe(TODAY);
    expect(day('昨天')).toBe('2026-12-20');
    expect(day('昨天 下午 2:05')).toBe('2026-12-20');
    expect(day('Yesterday')).toBe('2026-12-20');
    expect(day('前天')).toBe('2026-12-19');
    expect(day('3天前')).toBe('2026-12-18');
    expect(day('2 days ago')).toBe('2026-12-19');
    expect(day('1周前')).toBe('2026-12-14');
    // 今天是周一：周一指上周一，周日是昨天
    expect(day('周一')).toBe('2026-12-14');
    expect(day('星期日')).toBe('2026-12-20');
    expect(day('Sunday')).toBe('2026-12-20');
    expect(day('Fri')).toBe('2026-12-18');
  });

  it('"今天"按本机时区算：同一个时刻在不同地方可能不是同一天', () => {
    // 2026-12-20T17:00Z：上海已经是 21 日 01:00，洛杉矶还是 20 日
    const at = Date.parse('2026-12-20T17:00:00Z');
    expect(parseMuseDate('今天', at, 'Asia/Shanghai')?.day).toBe('2026-12-21');
    expect(parseMuseDate('今天', at, 'America/Los_Angeles')?.day).toBe('2026-12-20');
  });

  it('标题、普通文字、太长的、不是字符串的：不认，不猜', () => {
    expect(day('TubeMuse 的 12月14日 计划')).toBeUndefined();
    expect(day('side note')).toBeUndefined();
    expect(day('May')).toBeUndefined();
    expect(day('2026')).toBeUndefined();
    expect(day('')).toBeUndefined();
    expect(day('12月14日'.repeat(10))).toBeUndefined();
    expect(parseMuseDate(20261214, NOW, TZ)).toBeUndefined();
  });

  it('<time datetime> 的时间戳：像样的时刻才认（不在将来、不早得离谱）', () => {
    expect(parseMuseTime('2026-12-14T06:30:00Z', NOW)).toBe(Date.parse('2026-12-14T06:30:00Z'));
    expect(parseMuseTime('2026-12-14T14:30:00+08:00', NOW)).toBe(Date.parse('2026-12-14T06:30:00Z'));
    expect(parseMuseTime('2027-01-01T00:00:00Z', NOW)).toBeUndefined();
    expect(parseMuseTime('2001-01-01T00:00:00Z', NOW)).toBeUndefined();
    expect(parseMuseTime('2026-12-14', NOW)).toBeUndefined();
    expect(parseMuseTime('昨天', NOW)).toBeUndefined();
    expect(parseMuseTime(undefined, NOW)).toBeUndefined();
  });
});

describe('Muse 聊天：消息的读屏标注与文字', () => {
  it('"助手消息：……""用户消息：……"（简体、繁体、英文、日文）认出是谁说的', () => {
    expect(museMessageLabel('助手消息：你好')).toEqual({ role: 'assistant', text: '你好' });
    expect(museMessageLabel('用户消息：在吗')).toEqual({ role: 'user', text: '在吗' });
    expect(museMessageLabel('系统消息：')).toEqual({ role: 'system', text: '' });
    expect(museMessageLabel('来自 TA Muse 的消息：嗨')).toEqual({ role: 'peer', text: '嗨' });
    expect(museMessageLabel('User message: hi')).toEqual({ role: 'user', text: 'hi' });
    expect(museMessageLabel('Assistant message: hello')).toEqual({ role: 'assistant', text: 'hello' });
    expect(museMessageLabel('用戶訊息：早')).toEqual({ role: 'user', text: '早' });
    expect(museMessageLabel('ユーザーメッセージ: やあ')).toEqual({ role: 'user', text: 'やあ' });
  });

  it('别的标注（"新旁聊""更多选项"）不是消息', () => {
    expect(museMessageLabel('新旁聊')).toBeUndefined();
    expect(museMessageLabel('我说：助手消息：x')).toBeUndefined();
    expect(museMessageLabel(null)).toBeUndefined();
  });

  it('消息文字：保留分段、去掉控制字符和多余空白；太长时截断并标记；一行显示时换行并成空格', () => {
    expect(cleanMuseText('  第一段\r\n\r\n\r\n\r\n第二段 \t 有空格\u0000\n')).toEqual({ text: '第一段\n\n第二段 有空格', cut: false });
    const long = cleanMuseText('长'.repeat(MUSE_CHATS.lastMaxChars + 10));
    expect(long.cut).toBe(true);
    expect(long.text).toHaveLength(MUSE_CHATS.lastMaxChars);
    expect(cleanMuseText(42)).toEqual({ text: '', cut: false });
    expect(museOneLine('第一段\n\n第二段')).toBe('第一段 第二段');
  });
});

describe('Muse 聊天：页面脚本交来的快照（不可信）', () => {
  it('认不出来的整份不要；不像会话 ID 的行、重复的行、主聊天混进旁聊列表的都丢掉', () => {
    expect(parseMuseSnapshot(undefined)).toBeUndefined();
    expect(parseMuseSnapshot('x')).toBeUndefined();
    expect(parseMuseSnapshot({})).toBeUndefined();
    expect(parseMuseSnapshot({ rows: [] })).toBeUndefined();
    const snap = parseMuseSnapshot({
      rows: [row(A, '读书笔记'), row(A, '重复的'), { id: '../x', link: ['坏的'], extra: [] }, row(MUSE_MAIN_ID, '主聊天'), { id: B, link: 'x', extra: [42, '12月14日'] }, null],
      more: true,
      junk: 1,
    });
    expect(snap?.rows?.map((r) => r.id)).toEqual([A, B]);
    expect(snap?.rows?.[1]).toEqual({ id: B, link: [], extra: ['12月14日'] });
    expect(snap?.more).toBe(true);
    expect(snap).not.toHaveProperty('junk');
  });

  it('最后一条消息：会话 ID、认法、文字都要像样；说话人和时间不像样就不要', () => {
    expect(parseMuseSnapshot({ conversation: { id: A, text: '  你好  ', how: 'label', role: 'assistant', time: '2026-12-14T06:30:00Z' } })?.conversation).toEqual({
      id: A,
      text: '你好',
      how: 'label',
      role: 'assistant',
      time: '2026-12-14T06:30:00Z',
    });
    expect(parseMuseSnapshot({ conversation: { id: A, text: '你好', how: 'attr', role: 'admin', time: 'x'.repeat(50), mark: '今天 14:05' } })?.conversation).toEqual({ id: A, text: '你好', how: 'attr', mark: '今天 14:05' });
    expect(parseMuseSnapshot({ conversation: { id: A, text: '   ', how: 'label' } })).toBeUndefined();
    expect(parseMuseSnapshot({ conversation: { id: A, text: '你好', how: 'guess' } })).toBeUndefined();
    expect(parseMuseSnapshot({ conversation: { id: 'new', text: '你好', how: 'label' } })).toBeUndefined();
    expect(parseMuseSnapshot({ live: A })).toEqual({ live: A });
    expect(parseMuseSnapshot({ live: 'x y' })).toBeUndefined();
  });

  it('一行里的标题和日期：第一段是标题；后面整段就是日期的那段是日期（悬停时才出现的那个）', () => {
    expect(readMuseRow({ id: A, link: ['读书笔记', '12月14日'], extra: [] }, NOW, TZ)).toEqual({ title: '读书笔记', date: { day: '2026-12-14' } });
    expect(readMuseRow({ id: A, link: ['读书笔记'], extra: ['更多选项', '昨天'] }, NOW, TZ)).toEqual({ title: '读书笔记', date: { day: '2026-12-20' } });
    // 标题本身就像日期（"12月14日"）：第一段照样当标题，不当日期
    expect(readMuseRow({ id: A, link: ['12月14日'], extra: [] }, NOW, TZ)).toEqual({ title: '12月14日' });
    // 没悬停：只有标题
    expect(readMuseRow({ id: A, link: ['读书笔记'], extra: [] }, NOW, TZ)).toEqual({ title: '读书笔记' });
    // <time datetime> 比文字准
    expect(readMuseRow({ id: A, link: ['读书笔记', '12月14日'], extra: [], time: '2026-12-13T18:30:00Z' }, NOW, TZ)).toEqual({ title: '读书笔记', date: { day: '2026-12-14', at: Date.parse('2026-12-13T18:30:00Z') } });
    // 链接里没有文字时用它的 aria-label / title
    expect(readMuseRow({ id: A, link: [], extra: [], label: '读书笔记' }, NOW, TZ).title).toBe('读书笔记');
  });
});

describe('Muse 聊天：并进本机的列表', () => {
  it('读到左侧栏：记下各个旁聊的标题、顺序和日期；主聊天一直都在', () => {
    const s = merge(emptyMuseChatsState(), { rows: [row(A, '读书笔记', '今天'), row(B, 'side note：旅行计划', '12月14日'), row(C, '没划过的')] });
    expect(Object.keys(s.chats).sort()).toEqual([B, A, C, MUSE_MAIN_ID].sort());
    expect(s.chats[A]).toMatchObject({ title: '读书笔记', order: 0, sideDay: TODAY, firstSeenAt: NOW });
    expect(s.chats[B]).toMatchObject({ title: 'side note：旅行计划', order: 1, sideDay: '2026-12-14' });
    expect(s.chats[C]?.sideDay).toBeUndefined();
    expect(s.chats[MUSE_MAIN_ID]?.title).toBe('主聊天');
    expect(s.sidebarAt).toBe(NOW);
  });

  it('同样的东西再来一遍：什么都不改（返回原来那个对象，不白写存储）', () => {
    const raw = { rows: [row(A, '读书笔记', '5分钟前'), row(B, '旅行计划', '12月14日')], conversation: { id: A, text: '好的', how: 'label', role: 'assistant' } };
    const s1 = merge(emptyMuseChatsState(), raw);
    // 半分钟后再读到同样的一页："5 分钟前"算出的时刻略有不同、左侧栏的读取时刻也新了，但都不值得写一次
    const s2 = mergeMuseSnapshot({ ...s1 }, parseMuseSnapshot(raw) as MuseSnapshot, NOW + 30_000, TZ);
    expect({ ...s2, sidebarAt: 0 }).toEqual({ ...s1, sidebarAt: 0 });
    const s3 = merge(s1, { conversation: { id: A, text: '好的', how: 'label', role: 'assistant' } });
    expect(s3).toBe(s1);
  });

  it('日期只在悬停时出现：这一次没有日期，不把之前记下的日期抹掉；之后日期变了就跟着变', () => {
    let s = merge(emptyMuseChatsState(), { rows: [row(A, '读书笔记', '12月14日')] });
    s = merge(s, { rows: [row(A, '读书笔记')] }, NOW + MIN);
    expect(s.chats[A]?.sideDay).toBe('2026-12-14');
    s = merge(s, { rows: [row(A, '读书笔记（改了名）', '今天')] }, NOW + 2 * MIN);
    expect(s.chats[A]).toMatchObject({ title: '读书笔记（改了名）', sideDay: TODAY });
  });

  it('左侧栏里不见了的旁聊：标记"不在了"，不删；回来了就恢复', () => {
    let s = merge(emptyMuseChatsState(), { rows: [row(A, '甲', '今天'), row(B, '乙', '昨天')] });
    s = merge(s, { rows: [row(A, '甲')] }, NOW + MIN);
    expect(s.chats[B]).toMatchObject({ goneSince: NOW + MIN, sideDay: '2026-12-20' });
    expect(s.chats[B]?.order).toBeUndefined();
    expect(list(s).rows.map((r) => r.chat.id)).toEqual([A, MUSE_MAIN_ID]);
    expect(list(s).gone.map((r) => r.chat.id)).toEqual([B]);
    expect(list(s).sideCount).toBe(1);
    s = merge(s, { rows: [row(B, '乙'), row(A, '甲')] }, NOW + 2 * MIN);
    expect(s.chats[B]?.goneSince).toBeUndefined();
    expect(list(s).sideCount).toBe(2);
    // 左侧栏没显示出来（没有 rows）：不能据此说谁不在了
    const s2 = merge(s, { conversation: { id: A, text: '在', how: 'label' } }, NOW + 3 * MIN);
    expect(s2.chats[B]?.goneSince).toBeUndefined();
  });

  it('"显示更多"没展开时，没显示出来的旁聊不算不在了（刷新页面后列表会收起来）；列表完整时确实没有的才算', () => {
    let s = merge(emptyMuseChatsState(), { rows: [row(A, '甲', '今天'), row(B, '乙'), row(C, '丙')] });
    // 刷新后只显示前一个，下面有"显示更多"
    s = merge(s, { rows: [row(A, '甲')], more: true }, NOW + MIN);
    expect(s.chats[B]?.goneSince).toBeUndefined();
    expect(s.chats[C]?.goneSince).toBeUndefined();
    expect(list(s).sideCount).toBe(3);
    // 没显示出来的排在显示出来的后面，彼此保持原来的先后
    expect([s.chats[A]?.order, s.chats[B]?.order, s.chats[C]?.order]).toEqual([0, 1, 2]);
    // 同样的一页再读一遍：不白写
    expect(merge(s, { rows: [row(A, '甲')], more: true }, NOW + MIN)).toBe(s);
    // 展开后 C 确实不在了
    s = merge(s, { rows: [row(A, '甲'), row(B, '乙')] }, NOW + 2 * MIN);
    expect(s.chats[C]?.goneSince).toBe(NOW + 2 * MIN);
    expect(list(s).sideCount).toBe(2);
    // 已经不在了的，列表又收起来时不会被当成"只是没显示"
    s = merge(s, { rows: [row(A, '甲')], more: true }, NOW + 3 * MIN);
    expect(s.chats[C]?.goneSince).toBe(NOW + 2 * MIN);
    expect(list(s).gone.map((r) => r.chat.id)).toEqual([C]);
  });

  it('"显示更多"没展开：记下来（总数可能不全）；展开后去掉', () => {
    let s = merge(emptyMuseChatsState(), { rows: [row(A, '甲')], more: true });
    expect(s.more).toBe(true);
    s = merge(s, { rows: [row(A, '甲'), row(B, '乙')] }, NOW + MIN);
    expect(s.more).toBeUndefined();
  });

  it('打开一个聊天：记下它的最后一条；没在左侧栏里见过的聊天也照样记', () => {
    const s = merge(emptyMuseChatsState(), { conversation: { id: D, text: '第一段\n第二段', how: 'attr', role: 'user' } });
    expect(s.chats[D]?.last).toEqual({ text: '第一段\n第二段', readAt: NOW, how: 'attr', role: 'user' });
    expect(s.sidebarAt).toBeUndefined();
    const s2 = merge(s, { conversation: { id: D, text: '新的回复', how: 'attr', role: 'assistant' } }, NOW + MIN);
    expect(s2.chats[D]?.last).toMatchObject({ text: '新的回复', readAt: NOW + MIN, role: 'assistant' });
  });

  it('最后一条内容没变：第二天再读到时把"读到的时刻"挪到当天（它用来判断是不是在最近一次更新之后读的）', () => {
    const raw = { conversation: { id: A, text: '好的', how: 'label' } };
    const s1 = merge(emptyMuseChatsState(), raw);
    expect(merge(s1, raw, NOW + HOUR)).toBe(s1);
    expect(merge(s1, raw, NOW + 24 * HOUR).chats[A]?.last?.readAt).toBe(NOW + 24 * HOUR);
  });

  it('更新时间：确切时刻、左侧栏的日期、聊天里的日期标记，取日子最晚的；同一天时取更准的', () => {
    let s = merge(emptyMuseChatsState(), { rows: [row(A, '甲', '12月14日')] });
    expect(museUpdated(s.chats[A]!, TZ)).toEqual({ day: '2026-12-14', from: 'sidebar' });
    // 最后一条消息上带着时间（比左侧栏的日期新）
    s = merge(s, { conversation: { id: A, text: '好', how: 'label', time: '2026-12-18T03:00:00Z' } });
    expect(museUpdated(s.chats[A]!, TZ)).toEqual({ day: '2026-12-18', at: Date.parse('2026-12-18T03:00:00Z'), from: 'message' });
    // 之后左侧栏写着今天：左侧栏的更新
    s = merge(s, { rows: [row(A, '甲', '今天')] }, NOW + MIN);
    expect(museUpdated(s.chats[A]!, TZ)?.from).toBe('sidebar');
    expect(museUpdated(s.chats[A]!, TZ)?.day).toBe(TODAY);
    // 亲眼看到新消息：同一天，有确切时刻
    s = merge(s, { live: A }, NOW + 2 * MIN);
    expect(museUpdated(s.chats[A]!, TZ)).toEqual({ day: TODAY, at: NOW + 2 * MIN, from: 'live' });
    // 较早的时间戳不会把较晚的顶掉
    s = merge(s, { conversation: { id: A, text: '好', how: 'label', time: '2026-12-18T03:00:00Z' } }, NOW + 3 * MIN);
    expect(s.chats[A]?.seenAt).toBe(NOW + 2 * MIN);
  });

  it('主聊天在左侧栏里没有日期：靠打开它时聊天里的日期标记（只往后挪），或亲眼看到新消息', () => {
    let s = merge(emptyMuseChatsState(), { conversation: { id: MUSE_MAIN_ID, text: '早上好', how: 'label', role: 'assistant' } });
    expect(museUpdated(s.chats[MUSE_MAIN_ID]!, TZ)).toBeUndefined();
    expect(list(s).rows[0]).toMatchObject({ main: true, today: false });
    expect(list(s).rows[0]?.date).toBeUndefined();
    s = merge(s, { conversation: { id: MUSE_MAIN_ID, text: '早上好', how: 'label', role: 'assistant', mark: '12月19日' } }, NOW + MIN);
    expect(museUpdated(s.chats[MUSE_MAIN_ID]!, TZ)).toEqual({ day: '2026-12-19', from: 'mark' });
    // 往上翻出了更早的日期标记：不往回挪
    s = merge(s, { conversation: { id: MUSE_MAIN_ID, text: '早上好', how: 'label', role: 'assistant', mark: '12月1日' } }, NOW + 2 * MIN);
    expect(s.chats[MUSE_MAIN_ID]?.markDay).toBe('2026-12-19');
    s = merge(s, { conversation: { id: MUSE_MAIN_ID, text: '晚上好', how: 'label', role: 'assistant', mark: '2026-12-21T07:30:00Z' } }, NOW + 3 * MIN);
    expect(museUpdated(s.chats[MUSE_MAIN_ID]!, TZ)).toEqual({ day: TODAY, from: 'mark' });
    expect(list(s).rows[0]).toMatchObject({ main: true, today: true, date: '2026/12/21' });
  });

  it('太多时丢掉左侧栏里已经不见、最久没更新的；主聊天不丢', () => {
    const rows = Array.from({ length: MUSE_CHATS.maxChats + 5 }, (_, i) => row(`chat-${String(i).padStart(6, '0')}`, `第 ${i} 个`));
    let s = mergeMuseSnapshot(emptyMuseChatsState(), { rows: rows.slice(0, MUSE_CHATS.maxRows) }, NOW, TZ);
    s = mergeMuseSnapshot(s, { rows: rows.slice(MUSE_CHATS.maxRows, MUSE_CHATS.maxRows * 2) }, NOW + MIN, TZ);
    s = mergeMuseSnapshot(s, { rows: rows.slice(MUSE_CHATS.maxRows * 2) }, NOW + 2 * MIN, TZ);
    expect(Object.keys(s.chats)).toHaveLength(MUSE_CHATS.maxChats);
    expect(s.chats[MUSE_MAIN_ID]).toBeDefined();
    // 最后一次读到的那几个（还在左侧栏里）都留着
    for (const r of rows.slice(MUSE_CHATS.maxRows * 2)) expect(s.chats[r.id]).toBeDefined();
  });

  it('从列表里拿掉：指定的几个、不在左侧栏里的、全部', () => {
    let s = merge(emptyMuseChatsState(), { rows: [row(A, '甲'), row(B, '乙'), row(C, '丙')] });
    s = merge(s, { rows: [row(A, '甲'), row(B, '乙')] }, NOW + MIN);
    expect(Object.keys(forgetMuseChats(s, [A]).chats).sort()).toEqual([B, C, MUSE_MAIN_ID].sort());
    expect(Object.keys(forgetMuseChats(s, 'gone').chats).sort()).toEqual([A, B, MUSE_MAIN_ID].sort());
    expect(forgetMuseChats(s, 'all')).toEqual(emptyMuseChatsState());
  });
});

describe('Muse 聊天：左侧栏里旁聊那几行不带会话网址（2026-12-21 在真实的 muse.ai 上手测到的）', () => {
  // 页面脚本交来的行：没有 id，整行的几段文字都在 link 里；选中的那一行由页面脚本对上网址里的会话 ID
  const item = (title: string, ...more: string[]) => ({ link: [title, ...more], extra: [] });
  const bound = (id: string, title: string, ...more: string[]) => ({ id, link: [title, ...more], extra: [] });
  const titles = (s: MuseChatsState) => list(s).rows.map((r) => r.title);

  it('"~" 开头的键：只给还没对上会话 ID 的旁聊用，和会话 ID 不会撞', () => {
    const key = museUnlinkedId('2026 告别说唱风格方案');
    expect(key).toMatch(/^~[0-9a-z]+$/);
    expect(isMuseUnlinkedId(key)).toBe(true);
    expect(isMuseChatId(key)).toBe(false);
    expect(isMuseUnlinkedId(A)).toBe(false);
    expect(museUnlinkedId('同名', 1)).toBe(`${museUnlinkedId('同名')}-1`);
    expect(museUnlinkedId('甲')).not.toBe(museUnlinkedId('乙'));
    expect(museChatIdFromUrl(`https://muse.ai/thread/${key}`)).toBeUndefined();
  });

  it('快照校验：没有会话 ID 的行要有标题；同名的行都留着', () => {
    const snap = parseMuseSnapshot({ rows: [item('甲'), { link: [], extra: [] }, item('甲'), { id: 'bad id', link: ['乙'], extra: [] }, bound(A, '丙')] });
    expect(snap?.rows?.map((r) => [r.id, r.link[0]])).toEqual([
      [undefined, '甲'],
      [undefined, '甲'],
      [A, '丙'],
    ]);
  });

  it('那一行的标题和日期：选中的行常驻显示"2h"，日期也可能写在标题前面', () => {
    expect(readMuseRow(item('2026 告别说唱风格方案', '2h'), NOW, TZ)).toEqual({ title: '2026 告别说唱风格方案', date: { day: TODAY, at: NOW - 2 * HOUR, span: HOUR } });
    expect(readMuseRow(item('监测小红书限时免费活动可行性'), NOW, TZ)).toEqual({ title: '监测小红书限时免费活动可行性' });
    expect(readMuseRow(item('12月14日', '找到 BBC 原始视频'), NOW, TZ)).toEqual({ title: '找到 BBC 原始视频', date: { day: '2026-12-14' } });
    // 只有一段：它是标题，哪怕长得像日期
    expect(readMuseRow(item('今天'), NOW, TZ)).toEqual({ title: '今天' });
  });

  it('用户报的问题：以前只按会话 ID 记下的旁聊（没有标题，显示成"旁聊 8699cee7…"）——读到左侧栏、对上选中的那一行后，显示标题', () => {
    const X = '8699cee7-7102-4b48-bb3a-67615f555c8d';
    // 升级前的状态：打开过这个旁聊，读到了最后一条，但左侧栏的列表一个都没认出来
    let s = merge(emptyMuseChatsState(), { conversation: { id: X, text: '今晚 21:00 的热点叙事歌来了', how: 'label', role: 'assistant' } });
    expect(list(s).rows.find((r) => r.chat.id === X)?.title).toBe('旁聊 8699cee7…');
    // 左侧栏读到了，选中的行还没稳定下来（没对上）：标题都列出来了；以前记的那一条不当成"不在了"，总数以左侧栏为准
    s = merge(s, { rows: [item('Dax 背景和 Elon Musk 互动'), item('2026 告别说唱风格方案', '2h'), item('监测小红书限时免费活动可行性')] }, NOW + 1000);
    expect(list(s).sideCount).toBe(3);
    expect(list(s).gone).toEqual([]);
    expect(list(s).unlinked).toBe(3);
    expect(s.chats[X]?.goneSince).toBeUndefined();
    // 对上了：这个旁聊有了标题，只按标题记着的那一条并进来（不出现两次），左侧栏上的日期也带过来
    s = merge(s, { rows: [item('Dax 背景和 Elon Musk 互动'), bound(X, '2026 告别说唱风格方案', '2h'), item('监测小红书限时免费活动可行性')] }, NOW + 3000);
    const l = list(s);
    expect(l.rows.map((r) => [r.title, r.unlinked, r.date])).toEqual([
      ['Dax 背景和 Elon Musk 互动', true, undefined],
      ['2026 告别说唱风格方案', false, '2026/12/21'],
      ['监测小红书限时免费活动可行性', true, undefined],
      ['主聊天', false, undefined],
    ]);
    expect(l.sideCount).toBe(3);
    expect(l.unlinked).toBe(2);
    expect(s.chats[X]).toMatchObject({ title: '2026 告别说唱风格方案', order: 1, sideDay: TODAY, last: { text: '今晚 21:00 的热点叙事歌来了' } });
    expect(Object.keys(s.chats).filter(isMuseUnlinkedId)).toHaveLength(2);
  });

  it('对上之后换到别的页面（那一行不再是选中的，又没有会话 ID 了）：靠标题认回同一个旁聊，不多出一条', () => {
    let s = merge(emptyMuseChatsState(), { rows: [item('甲'), bound(A, '乙', '2h'), item('丙')] });
    s = merge(s, { rows: [item('甲'), item('乙'), item('丙')] }, NOW + MIN);
    expect(titles(s)).toEqual(['甲', '乙', '丙', '主聊天']);
    expect(s.chats[A]).toMatchObject({ title: '乙', order: 1 });
    expect(list(s).unlinked).toBe(2);
    // 再打开另一个：两个都对上了
    s = merge(s, { rows: [bound(B, '甲', '刚刚'), item('乙'), item('丙')], conversation: { id: B, text: '甲的最后一句', how: 'label' } }, NOW + 2 * MIN);
    expect(list(s).rows.map((r) => [r.chat.id, r.title])).toEqual([
      [B, '甲'],
      [A, '乙'],
      [museUnlinkedId('丙'), '丙'],
      [MUSE_MAIN_ID, '主聊天'],
    ]);
    // 「逐个读一遍」只读有网址的；没对上的不在内
    expect(museChatsToRead(list(s))).toEqual([A, MUSE_MAIN_ID]);
  });

  it('鼠标划过没对上的那一行：日期照样记下；之后对上会话 ID，日期不丢', () => {
    let s = merge(emptyMuseChatsState(), { rows: [item('甲'), item('乙', '12月14日')] });
    expect(list(s).rows.map((r) => [r.title, r.date])).toEqual([
      ['甲', undefined],
      ['乙', '2026/12/14'],
      ['主聊天', undefined],
    ]);
    s = merge(s, { rows: [item('甲'), bound(A, '乙')] }, NOW + MIN);
    expect(s.chats[A]).toMatchObject({ title: '乙', sideDay: '2026-12-14' });
    expect(Object.keys(s.chats).filter(isMuseUnlinkedId)).toEqual([museUnlinkedId('甲')]);
  });

  it('同名的两个旁聊各算各的；对上其中一个，另一个还在', () => {
    let s = merge(emptyMuseChatsState(), { rows: [item('新旁聊的标题'), item('新旁聊的标题'), item('别的')] });
    expect(list(s).sideCount).toBe(3);
    expect(Object.keys(s.chats).filter(isMuseUnlinkedId).sort()).toEqual([museUnlinkedId('别的'), museUnlinkedId('新旁聊的标题'), museUnlinkedId('新旁聊的标题', 1)].sort());
    s = merge(s, { rows: [bound(A, '新旁聊的标题'), item('新旁聊的标题'), item('别的')] }, NOW + MIN);
    expect(list(s).sideCount).toBe(3);
    expect(list(s).rows.filter((r) => r.title === '新旁聊的标题').map((r) => r.unlinked)).toEqual([false, true]);
  });

  it('在 Muse 里改了名：对上过的那个先留着（不当成不在了），按新标题再对上后合成一条', () => {
    let s = merge(emptyMuseChatsState(), { rows: [bound(A, '旧名'), item('别的')], conversation: { id: A, text: '说过的话', how: 'label' } });
    s = merge(s, { rows: [item('新名'), item('别的')] }, NOW + MIN);
    expect(s.chats[A]).toMatchObject({ title: '旧名' });
    expect(s.chats[A]?.goneSince).toBeUndefined();
    expect(list(s).sideCount).toBe(2);
    s = merge(s, { rows: [bound(A, '新名'), item('别的')] }, NOW + 2 * MIN);
    // 谁都没有日期时：主聊天在最前，旁聊照左侧栏的顺序（和 Muse 左侧栏一样）
    expect(titles(s)).toEqual(['主聊天', '新名', '别的']);
    expect(s.chats[A]?.last?.text).toBe('说过的话');
  });

  it('只按标题记着的：列表读全了而它不在就不留；列表没展开完（还有"显示更多"）时留着', () => {
    let s = merge(emptyMuseChatsState(), { rows: [item('甲'), item('乙'), item('丙')] });
    s = merge(s, { rows: [item('甲'), item('乙')], more: true }, NOW + MIN);
    expect(titles(s)).toEqual(['主聊天', '甲', '乙', '丙']);
    s = merge(s, { rows: [item('甲'), item('乙')] }, NOW + 2 * MIN);
    expect(titles(s)).toEqual(['主聊天', '甲', '乙']);
    expect(list(s).gone).toEqual([]);
  });

  it('后来左侧栏每一行都带着会话 ID 了：只按标题记着的那些并进去，总数不再单独记', () => {
    let s = merge(emptyMuseChatsState(), { rows: [item('甲', '昨天'), item('乙')] });
    expect(s.sideCount).toBe(2);
    s = merge(s, { rows: [row(A, '甲'), row(B, '乙')] }, NOW + MIN);
    expect(s.sideCount).toBeUndefined();
    expect(Object.keys(s.chats).sort()).toEqual([A, B, MUSE_MAIN_ID].sort());
    expect(s.chats[A]?.sideDay).toBe('2026-12-20');
    expect(list(s).unlinked).toBe(0);
  });

  it('存进本机的、页面脚本告诉侧边栏的，都照样校验', () => {
    const s = merge(emptyMuseChatsState(), { rows: [item('甲'), bound(A, '乙')] });
    expect(sanitizeMuseChatsState(JSON.parse(JSON.stringify(s)))).toEqual(s);
    const broken = { ...s, sideCount: -1, chats: { ...s.chats, '~zz': { id: '~zz', title: '', firstSeenAt: 1 }, '~!': { id: '~!', title: '坏键', firstSeenAt: 1 } } };
    const clean = sanitizeMuseChatsState(broken);
    expect(Object.keys(clean.chats).sort()).toEqual(Object.keys(s.chats).sort());
    expect(clean.sideCount).toBeUndefined();
    expect(sanitizeMuseTabState({ enabled: true, rows: 5, unlinked: 4, more: false, current: A })).toEqual({ enabled: true, rows: 5, unlinked: 4, more: false, current: A });
    expect(sanitizeMuseTabState({ enabled: true, rows: 0, more: false, error: 'TypeError: x is not a function' })).toEqual({ enabled: true, rows: 0, more: false, error: 'TypeError: x is not a function' });
    expect(sanitizeMuseTabState({ enabled: true, rows: 2, unlinked: 'x', error: 5 })).toEqual({ enabled: true, rows: 2, more: false });
  });
});

describe('Muse 聊天：列表（需求 1–4）', () => {
  function sample(): MuseChatsState {
    let s = merge(emptyMuseChatsState(), {
      rows: [row(A, '今天聊过的', '14:05'), row(B, '上周的', '12月14日'), row(C, '没划过的'), row(D, '昨天的', '昨天')],
      conversation: { id: B, text: '上周说的最后一句', how: 'label', role: 'user' },
    });
    s = merge(s, { conversation: { id: MUSE_MAIN_ID, text: '主聊天的最后一句', how: 'label', role: 'assistant', mark: '今天 09:30' } }, NOW + MIN);
    return s;
  }

  it('1. 旁聊总数：不含主聊天', () => {
    const l = list(sample());
    expect(l.sideCount).toBe(4);
    expect(l.rows).toHaveLength(5);
  });

  it('2. 全部聊天（含主聊天）按更新时间从新到旧；日期写成 YYYY/MM/DD；不知道日期的不显示日期', () => {
    const l = list(sample());
    expect(l.rows.map((r) => [r.chat.id, r.date])).toEqual([
      [MUSE_MAIN_ID, '2026/12/21'],
      [A, '2026/12/21'],
      [D, '2026/12/20'],
      [B, '2026/12/14'],
      [C, undefined],
    ]);
    expect(museDateText('2026-01-05')).toBe('2026/01/05');
  });

  it('2. 同一天里：按 Muse 左侧栏自己的顺序（它把最近聊过的排在上面，比这边记下的时刻可靠）；主聊天在同一天的最前', () => {
    let s = merge(emptyMuseChatsState(), { rows: [row(A, '甲', '今天'), row(B, '乙', '今天'), row(C, '丙', '今天')] });
    expect(list(s).rows.map((r) => r.chat.id)).toEqual([A, B, C, MUSE_MAIN_ID]);
    s = merge(s, { rows: [row(B, '乙', '5分钟前'), row(C, '丙', '1小时前'), row(A, '甲', '3小时前')] }, NOW + MIN);
    expect(list(s).rows.map((r) => r.chat.id)).toEqual([B, C, A, MUSE_MAIN_ID]);
    // 记下的时刻和左侧栏的顺序打架时（"2h"是读到那一刻往前推的，很粗），听左侧栏的
    s = merge(s, { rows: [row(A, '甲', '3小时前'), row(B, '乙', '5分钟前'), row(C, '丙', '1小时前')] }, NOW + 2 * MIN);
    expect(list(s).rows.map((r) => r.chat.id)).toEqual([A, B, C, MUSE_MAIN_ID]);
    s = merge(s, { conversation: { id: MUSE_MAIN_ID, text: '主聊天', how: 'label', mark: '今天' } }, NOW + 3 * MIN);
    expect(list(s).rows.map((r) => r.chat.id)).toEqual([MUSE_MAIN_ID, A, B, C]);
  });

  it('2. 不知道日期的旁聊（Muse 只在悬停时显示日期）不显示日期，排序跟着左侧栏的顺序：排在上面离它最近、知道日期的那个后面', () => {
    // 左侧栏从上到下：甲（今天）、乙（没划过）、丙（没划过）、丁（12月14日）、戊（没划过）
    const E = 'eeeeeeee-5555-4666-8777-888899990000';
    let s = merge(emptyMuseChatsState(), { rows: [row(A, '甲', '2h'), row(B, '乙'), row(C, '丙'), row(D, '丁', '12月14日'), row(E, '戊')] });
    expect(list(s).rows.map((r) => [r.chat.id, r.date])).toEqual([
      [A, '2026/12/21'],
      [B, undefined],
      [C, undefined],
      [D, '2026/12/14'],
      [E, undefined],
      [MUSE_MAIN_ID, undefined],
    ]);
    expect(list(s).rows.filter((r) => r.today).map((r) => r.chat.id)).toEqual([A]);
    // 上面一个知道日期的都没有：排在下面离它最近的那个前面
    s = merge(emptyMuseChatsState(), { rows: [row(B, '乙'), row(D, '丁', '12月14日'), row(A, '甲', '12月1日')] });
    expect(list(s).rows.map((r) => r.chat.id)).toEqual([B, D, A, MUSE_MAIN_ID]);
  });

  it('3. 每条带最后一条消息；读过之后又有更新的标出来', () => {
    let s = sample();
    const rows = Object.fromEntries(list(s).rows.map((r) => [r.chat.id, r]));
    expect(rows[B]?.chat.last?.text).toBe('上周说的最后一句');
    expect(rows[B]?.stale).toBe(false);
    expect(rows[A]?.chat.last).toBeUndefined();
    // B 后来（第二天）在左侧栏里显示今天有更新，而它的最后一条是昨天读的
    s = merge(s, { rows: [row(B, '上周的', '今天'), row(A, '今天聊过的'), row(C, '没划过的'), row(D, '昨天的')] }, NOW + 24 * HOUR);
    const tomorrow = dayKey(NOW + 24 * HOUR, TZ);
    const b = list(s, tomorrow).rows.find((r) => r.chat.id === B);
    expect(b).toMatchObject({ stale: true, today: true, date: '2026/12/22' });
    // C 没有日期：跟着左侧栏的顺序排在 A 后面（A 是 12/21，D 是 12/20）
    expect(museChatsToRead(list(s, tomorrow))).toEqual([B, A, C, D]);
  });

  it('4. 更新日期是今天的标成"今天"（整条显示为蓝色）；过了午夜就不再是', () => {
    const s = sample();
    expect(list(s).rows.filter((r) => r.today).map((r) => r.chat.id)).toEqual([MUSE_MAIN_ID, A]);
    expect(list(s, '2026-12-22').rows.filter((r) => r.today)).toEqual([]);
    expect(list(s, '2026-12-20').rows.filter((r) => r.today).map((r) => r.chat.id)).toEqual([D]);
  });

  it('没读到标题的旁聊用会话 ID 的前几位代替', () => {
    const s = merge(emptyMuseChatsState(), { conversation: { id: A, text: '在', how: 'layout' } });
    expect(list(s).rows.find((r) => r.chat.id === A)?.title).toBe('旁聊 b66e9038…');
  });
});

describe('Muse 聊天：日期后面的时刻 HH:MM（2026-12-21，DECISIONS §117）', () => {
  const at = (iso: string): number => Date.parse(iso);
  const one = (s: MuseChatsState, id = A, today = TODAY) => list(s, today).rows.find((r) => r.chat.id === id);
  const stamp = (s: MuseChatsState, id = A, today = TODAY): string => {
    const r = one(s, id, today);
    return [r?.date, r?.time].filter(Boolean).join(' ');
  };

  it('页面上写着钟点的："14:05""今天 14:05""昨天 下午 2:05""12月14日 14:05"——都按本机时区算成那一天的那个时刻', () => {
    expect(parseMuseDate('14:05', NOW, TZ)).toEqual({ day: TODAY, at: at('2026-12-21T06:05:00Z') });
    expect(parseMuseDate('下午 2:05', NOW, TZ)).toEqual({ day: TODAY, at: at('2026-12-21T06:05:00Z') });
    expect(parseMuseDate('2:05 PM', NOW, TZ)).toEqual({ day: TODAY, at: at('2026-12-21T06:05:00Z') });
    expect(parseMuseDate('今天 14:05', NOW, TZ)).toEqual({ day: TODAY, at: at('2026-12-21T06:05:00Z') });
    expect(parseMuseDate('Today at 9:30 AM', NOW, TZ)).toEqual({ day: TODAY, at: at('2026-12-21T01:30:00Z') });
    expect(parseMuseDate('昨天 下午 2:05', NOW, TZ)).toEqual({ day: '2026-12-20', at: at('2026-12-20T06:05:00Z') });
    expect(parseMuseDate('12月14日 14:05', NOW, TZ)).toEqual({ day: '2026-12-14', at: at('2026-12-14T06:05:00Z') });
    expect(parseMuseDate('上午 12:05', NOW, TZ)).toEqual({ day: TODAY, at: at('2026-12-20T16:05:00Z') });
    expect(parseMuseDate('12:30 AM', NOW, TZ)).toEqual({ day: TODAY, at: at('2026-12-20T16:30:00Z') });
    expect(parseMuseDate('中午 12:30', NOW, TZ)).toEqual({ day: TODAY, at: at('2026-12-21T04:30:00Z') });
    // 同一段文字，在洛杉矶是另一个时刻（那边此刻是 21 日 00:00）
    expect(parseMuseDate('昨天 14:05', NOW, 'America/Los_Angeles')).toEqual({ day: '2026-12-20', at: at('2026-12-20T22:05:00Z') });
  });

  it('钟点对不上的不编：比现在还晚的、不像样的、说不准是哪一天零点的，只认日子', () => {
    // 现在是 16:00
    expect(parseMuseDate('18:30', NOW, TZ)).toEqual({ day: TODAY });
    expect(parseMuseDate('今天 18:30', NOW, TZ)).toEqual({ day: TODAY });
    expect(parseMuseDate('25:70', NOW, TZ)).toEqual({ day: TODAY });
    expect(parseMuseDate('13:05 PM', NOW, TZ)).toEqual({ day: TODAY });
    expect(parseMuseDate('晚上 12:05', NOW, TZ)).toEqual({ day: TODAY });
    // 差一两分钟的（电脑的钟和 Muse 的不完全一样）还认
    expect(parseMuseDate('16:01', NOW, TZ)).toEqual({ day: TODAY, at: NOW + MIN });
    // 只有日期的本来就没有钟点
    expect(parseMuseDate('12月14日', NOW, TZ)).toEqual({ day: '2026-12-14' });
    expect(parseMuseDate('昨天', NOW, TZ)).toEqual({ day: '2026-12-20' });
  });

  it('"3 天前""1 周前"：记下可能的范围（对照以前记下的时刻用），但不当钟点显示', () => {
    const d = parseMuseDate('3天前', NOW, TZ);
    expect(d).toEqual({ day: '2026-12-18', at: NOW - 72 * HOUR, span: 24 * HOUR });
    expect(museClockText(d, TZ)).toBeUndefined();
    expect(parseMuseDate('1w', NOW, TZ)).toEqual({ day: '2026-12-14', at: NOW - 7 * 24 * HOUR, span: 7 * 24 * HOUR });
    expect(museClockText(parseMuseDate('2h', NOW, TZ), TZ)).toBe('14:00');
    expect(museClockText(parseMuseDate('12月14日', NOW, TZ), TZ)).toBeUndefined();
    expect(museClockText(undefined, TZ)).toBeUndefined();
  });

  it('本机时区里某一天的某个钟点：夏令时跳过去的那一小时不存在', () => {
    expect(zonedTime('2026-12-21', 14, 5, 'Asia/Shanghai')).toBe(at('2026-12-21T06:05:00Z'));
    expect(zonedTime('2026-07-01', 9, 0, 'America/Los_Angeles')).toBe(at('2026-07-01T16:00:00Z'));
    expect(zonedTime('2026-12-21', 9, 0, 'America/Los_Angeles')).toBe(at('2026-12-21T17:00:00Z'));
    expect(zonedTime('2026-03-08', 2, 30, 'America/Los_Angeles')).toBeUndefined();
    expect(zonedTime('2026-12-21', 24, 0, TZ)).toBeUndefined();
    expect(zonedTime('12月21日', 9, 0, TZ)).toBeUndefined();
    expect(formatClockIn(at('2026-12-21T16:00:00Z'), TZ)).toBe('00:00');
    expect(formatClockIn(at('2026-12-21T06:05:00Z'), 'America/Los_Angeles')).toBe('22:05');
  });

  it('用户的例子：左侧栏那一行写着"1h"= 1 小时以前——日期后面跟着 HH:MM（24 小时制），并标明是推算的、可能早到什么时候', () => {
    const s = merge(emptyMuseChatsState(), { rows: [row(A, '制作歌词双语版本', '1h')] });
    expect(s.chats[A]).toMatchObject({ sideDay: TODAY, sideAt: NOW - HOUR, sideSpan: HOUR });
    expect(one(s)).toMatchObject({ date: '2026/12/21', time: '15:00', timeFrom: NOW - 2 * HOUR, today: true });
    expect(stamp(s)).toBe('2026/12/21 15:00');
    // 零点前后：23 小时前是昨天 17:00
    const y = merge(emptyMuseChatsState(), { rows: [row(A, '甲', '23h')] });
    expect(one(y)).toMatchObject({ date: '2026/12/20', time: '17:00', today: false });
  });

  it('过 40 分钟再读，那一行还写着"1h"：记下的时刻不跟着往后漂，只把可能的范围收窄；之后变成"2h"也还是同一个时刻', () => {
    let s = merge(emptyMuseChatsState(), { rows: [row(A, '甲', '1h')] });
    s = merge(s, { rows: [row(A, '甲', '1h')] }, NOW + 40 * MIN);
    // 第一次：15:00 之前、14:00 之后；第二次：15:40 之前、14:40 之后 → 14:40–15:00
    expect(s.chats[A]).toMatchObject({ sideAt: NOW - HOUR, sideSpan: 20 * MIN });
    expect(one(s)).toMatchObject({ time: '15:00', timeFrom: NOW - 80 * MIN });
    const again = merge(s, { rows: [row(A, '甲', '2h')] }, NOW + 65 * MIN);
    // 17:05 读到"2h"：15:05 之前、14:05 之后——和记着的 14:40–15:00 不矛盾，也收不窄
    expect(again.chats[A]).toEqual(s.chats[A]);
    expect(stamp(again)).toBe('2026/12/21 15:00');
    // 读得越多范围越窄：16:00 读到"1h"（14:00–15:00），16:09 已经是"2h"（14:09 之前）→ 14:00–14:09
    let t = merge(emptyMuseChatsState(), { rows: [row(A, '甲', '1h')] }, NOW);
    t = merge(t, { rows: [row(A, '甲', '2h')] }, NOW + 9 * MIN);
    expect(one(t)).toMatchObject({ time: '14:09', timeFrom: NOW - 2 * HOUR });
    // 16:09:30 还是"2h"：只说明在 13:09:30 之后，什么都收不窄，不为这个写一次存储
    const t2 = merge(t, { rows: [row(A, '甲', '2h')] }, NOW + 9 * MIN + 30_000);
    expect(t2.chats[A]).toEqual(t.chats[A]);
    // 17:08 还是"2h"：14:08 之后 → 范围只剩一分钟，就是 14:09，不再标成推算的
    t = merge(t, { rows: [row(A, '甲', '2h')] }, NOW + 68 * MIN);
    expect(t.chats[A]).toMatchObject({ sideAt: NOW - 111 * MIN, sideSpan: MIN });
    expect(one(t)).toMatchObject({ date: '2026/12/21', time: '14:09' });
    expect(one(t)?.timeFrom).toBeUndefined();
  });

  it('那一行的时间明明白白比记着的晚：又有了更新，换成新的；"5 分钟前""刚刚"准到分钟，不标推算', () => {
    let s = merge(emptyMuseChatsState(), { rows: [row(A, '甲', '3h')] });
    expect(stamp(s)).toBe('2026/12/21 13:00');
    s = merge(s, { rows: [row(A, '甲', '5分钟前')] }, NOW + 30 * MIN);
    expect(s.chats[A]).toMatchObject({ sideAt: NOW + 25 * MIN, sideSpan: MIN });
    expect(one(s)).toMatchObject({ date: '2026/12/21', time: '16:25' });
    expect(one(s)?.timeFrom).toBeUndefined();
    s = merge(s, { rows: [row(A, '甲', '刚刚')] }, NOW + 2 * HOUR);
    expect(stamp(s)).toBe('2026/12/21 18:00');
    // 反过来，新读到的整个比记着的早（Muse 换了写法、电脑的钟改过）：对不上，信刚读到的
    s = merge(s, { rows: [row(A, '甲', '6h')] }, NOW + 2 * HOUR + 5 * MIN);
    expect(stamp(s)).toBe('2026/12/21 12:05');
  });

  it('第二天那一行只写日期（"12月21日"）了：还是那一天，就留着之前读到的时刻；换了一天就只有日期，不留旧的时刻', () => {
    let s = merge(emptyMuseChatsState(), { rows: [row(A, '甲', '5分钟前'), row(B, '乙', '14:05')] });
    s = merge(s, { rows: [row(A, '甲', '12月21日'), row(B, '乙', '昨天')] }, NOW + 24 * HOUR);
    expect(stamp(s, A, '2026-12-22')).toBe('2026/12/21 15:55');
    expect(stamp(s, B, '2026-12-22')).toBe('2026/12/21 14:05');
    s = merge(s, { rows: [row(A, '甲', '12月22日'), row(B, '乙', '12月21日')] }, NOW + 48 * HOUR);
    expect(s.chats[A]).toMatchObject({ sideDay: '2026-12-22' });
    expect(s.chats[A]?.sideAt).toBeUndefined();
    expect(s.chats[A]?.sideSpan).toBeUndefined();
    expect(stamp(s, A, '2026-12-23')).toBe('2026/12/22');
    expect(stamp(s, B, '2026-12-23')).toBe('2026/12/21 14:05');
  });

  it('"1d"是 24–48 小时前，可能是昨天也可能是前天：记着的时刻 / 日子在这个范围里就不动（不把 21 日 15:55 改成 22 日）', () => {
    let s = merge(emptyMuseChatsState(), { rows: [row(A, '甲', '5分钟前'), row(B, '乙', '12月21日'), row(C, '丙', '12月14日'), row(D, '丁')] });
    // 40 小时后（23 日 08:00）都写着"1d"：22 日 08:00 之前、21 日 08:00 之后
    s = merge(s, { rows: [row(A, '甲', '1d'), row(B, '乙', '1d'), row(C, '丙', '1d'), row(D, '丁', '1d')] }, NOW + 40 * HOUR);
    expect(stamp(s, A, '2026-12-23')).toBe('2026/12/21 15:55');
    expect(stamp(s, B, '2026-12-23')).toBe('2026/12/21');
    // 记着的日子不在这个范围里：是新的更新；以前没有日期的：取最晚可能的那一天。都没有钟点
    expect(stamp(s, C, '2026-12-23')).toBe('2026/12/22');
    expect(stamp(s, D, '2026-12-23')).toBe('2026/12/22');
    expect(one(s, C, '2026-12-23')?.updated).toMatchObject({ day: '2026-12-22', span: 24 * HOUR });
  });

  it('最后一条消息上带着时间、亲眼看到新消息：确切的时刻；左侧栏那一行之后又显示更晚的时间，就用更晚的', () => {
    let s = merge(emptyMuseChatsState(), { rows: [row(A, '甲', '12月14日')], conversation: { id: A, text: '好', how: 'label', time: '2026-12-14T01:30:00Z' } });
    expect(one(s)).toMatchObject({ date: '2026/12/14', time: '09:30', updated: { from: 'message' } });
    expect(one(s)?.timeFrom).toBeUndefined();
    s = merge(s, { live: A }, NOW);
    expect(one(s)).toMatchObject({ date: '2026/12/21', time: '16:00', updated: { from: 'live' } });
    // 10 分钟后左侧栏写着"1h"（15:10 之前）：比亲眼看到的 16:00 粗，不用它
    s = merge(s, { rows: [row(A, '甲', '1h')] }, NOW + 10 * MIN);
    expect(one(s)).toMatchObject({ time: '16:00', updated: { from: 'live' } });
    // 3 小时后左侧栏写着"5 分钟前"：在别处又聊过，用它
    s = merge(s, { rows: [row(A, '甲', '5分钟前')] }, NOW + 3 * HOUR);
    expect(one(s)).toMatchObject({ time: '18:55', updated: { from: 'sidebar' } });
    expect(museUpdated(s.chats[A] as never, TZ)).toEqual({ day: TODAY, at: NOW + 175 * MIN, span: MIN, from: 'sidebar' });
  });

  it('只知道是哪一天的（日期标记、"12月14日"、没划过的）：只有日期，没有时刻', () => {
    const s = merge(emptyMuseChatsState(), {
      rows: [row(A, '甲', '12月14日'), row(B, '乙')],
      conversation: { id: MUSE_MAIN_ID, text: '主聊天', how: 'label', mark: '今天 09:30' },
    });
    expect(one(s, MUSE_MAIN_ID)).toMatchObject({ date: '2026/12/21', updated: { from: 'mark' } });
    expect(one(s, MUSE_MAIN_ID)?.time).toBeUndefined();
    expect(one(s, A)?.time).toBeUndefined();
    expect(one(s, B)?.date).toBeUndefined();
    expect(one(s, B)?.time).toBeUndefined();
  });

  it('只按标题记下的旁聊对上会话 ID 时，记下的时刻一起带过来', () => {
    let s = merge(emptyMuseChatsState(), { rows: [{ link: ['甲'], extra: ['1h'] }, { link: ['乙'], extra: [] }] });
    s = merge(s, { rows: [{ id: A, link: ['甲'], extra: [] }, { link: ['乙'], extra: [] }] }, NOW + 5 * MIN);
    expect(s.chats[A]).toMatchObject({ title: '甲', sideDay: TODAY, sideAt: NOW - HOUR, sideSpan: HOUR });
    expect(stamp(s)).toBe('2026/12/21 15:00');
  });

  it('排序：知道主聊天的钟点时，它排到同一天里钟点比它晚的旁聊后面；不知道时还在那一天的最前', () => {
    // 左侧栏：甲（没划过）、乙（15:30）、丙（没划过）、丁（09:00）
    let s = merge(emptyMuseChatsState(), { rows: [row(A, '甲'), row(B, '乙', '30分钟前'), row(C, '丙'), row(D, '丁', '7h')] });
    s = merge(s, { conversation: { id: MUSE_MAIN_ID, text: '主聊天', how: 'label', mark: '今天' } }, NOW);
    expect(list(s).rows.map((r) => r.chat.id)).toEqual([MUSE_MAIN_ID, A, B, C, D]);
    // 主聊天最后一条消息上的时间是 10:00：甲在左侧栏里排在乙上面，比 15:30 还新；乙 15:30；然后主聊天 10:00；丙、丁
    s = merge(s, { conversation: { id: MUSE_MAIN_ID, text: '主聊天', how: 'label', time: '2026-12-21T02:00:00Z' } }, NOW);
    expect(list(s).rows.map((r) => [r.chat.id, r.time])).toEqual([
      [A, undefined],
      [B, '15:30'],
      [MUSE_MAIN_ID, '10:00'],
      [C, undefined],
      [D, '09:00'],
    ]);
    // 主聊天是今天最新的：还在最前
    s = merge(s, { live: MUSE_MAIN_ID }, NOW + MIN);
    expect(list(s).rows.map((r) => [r.chat.id, r.time]).slice(0, 3)).toEqual([
      [MUSE_MAIN_ID, '16:01'],
      [A, undefined],
      [B, '15:30'],
    ]);
  });
});

describe('Muse 聊天：播放器上的时间不是最后一条（2026-12-21 手测：最后一条读成了"Muse：0:00"，DECISIONS §119）', () => {
  it('认得出播放器上的时间：一个、一对、带负号的、带小时的；别的不算', () => {
    for (const t of ['0:00', '00:00', ' 0:00 ', '3:21', '1:02:03', '0:00 / 3:21', '0:00／3:21', '0:00 | 3:21', '0:003:21', '0:00 1:12', '-1:05', '−1:05', '０：００']) expect(museIsPlayerClock(t), t).toBe(true);
    for (const t of ['', ' ', '0', '0:0', '12', '今天 14:05', '下午 2:05', '0:00 开场', '比分 2:1', '歌词文件在这里。', '0:00 / 3:21 / 5:00 / 7:00', '1x', 'a0:00', null, undefined, 0]) {
      expect(museIsPlayerClock(t), String(t)).toBe(false);
    }
  });

  it('消息元素里只有播放器上的时间（和读屏标注）：不是消息的内容，给空串', () => {
    expect(museMessageBody('0:00')).toBe('');
    expect(museMessageBody('助手消息：\n0:00')).toBe('');
    expect(museMessageBody('助手消息：0:00', { clocks: ['0:00'] })).toBe('');
    expect(museMessageBody('0:00\n3:21')).toBe('');
    expect(museMessageBody('0:00 / 3:21', { clocks: ['0:00', '3:21'] })).toBe('');
    expect(museMessageBody('  \n ')).toBe('');
    expect(museMessageBody(undefined)).toBe('');
  });

  it('整条消息里带着播放器：页面上独占一个小元素的那几个时间各去掉一行，文字和分段原样留着', () => {
    expect(museMessageBody('歌词文件在这里。\n歌词双语版.txt\n0:00', { clocks: ['0:00'] })).toBe('歌词文件在这里。\n歌词双语版.txt');
    expect(museMessageBody('助手消息：\n0:00\n歌词文件在这里。', { clocks: ['0:00'] })).toBe('歌词文件在这里。');
    expect(museMessageBody('第一段\n\n第二段\n0:001:12', { clocks: ['0:00', '1:12'] })).toBe('第一段\n\n第二段');
    expect(museMessageBody('第一段\n0:00 / 3:21\n第二段', { clocks: ['0:00', '3:21'] })).toBe('第一段\n第二段');
  });

  it('正文里自己占一行的时间是消息的内容：页面没说它是播放器上的，就留着；一个元素最多抵一行（从后往前）', () => {
    expect(museMessageBody('会议时间：\n9:30')).toBe('会议时间：\n9:30');
    expect(museMessageBody('0:00\n开场白\n0:00', { clocks: ['0:00'] })).toBe('0:00\n开场白');
    expect(museMessageBody('0:00 开场\n1:30 副歌')).toBe('0:00 开场\n1:30 副歌');
    // 没有冒号时间的文字原样返回（只去掉标注和首尾空白）
    expect(museMessageBody(' 用户消息：好的，就这么办 ')).toBe('好的，就这么办');
  });

  it('消息上 <time> 写的时间照旧在开头或末尾时去掉；再去播放器上的时间', () => {
    expect(museMessageBody('写完了前两节。\n0:001:12\n12月18日', { times: ['12月18日'], clocks: ['0:00', '1:12'] })).toBe('写完了前两节。');
    expect(museMessageBody('14:05\n好的', { times: ['14:05'] })).toBe('好的');
  });

  it('后台再挡一次：整段只是播放器上的时间的"最后一条"不收（旧版页面脚本交来的"0:00"）', () => {
    expect(parseMuseSnapshot({ conversation: { id: A, text: '0:00', how: 'label', role: 'assistant' } })).toBeUndefined();
    expect(parseMuseSnapshot({ conversation: { id: A, text: ' 0:00 / 3:21 ', how: 'attr' } })).toBeUndefined();
    expect(parseMuseSnapshot({ conversation: { id: A, text: '0:00 开场', how: 'label' } })?.conversation?.text).toBe('0:00 开场');
  });

  it('认出了最后一条、但它没有读得到的文字（语音、图片、文件）：照实记成"没有文字"，带着是谁说的；按布局猜的不算', () => {
    const snap = parseMuseSnapshot({ conversation: { id: A, text: '', blank: true, how: 'label', role: 'assistant', cut: true } });
    expect(snap?.conversation).toEqual({ id: A, text: '', blank: true, how: 'label', role: 'assistant' });
    // 没明说 blank 的空文字、按布局猜的、整段只是播放器时间又没说 blank 的：都不收
    expect(parseMuseSnapshot({ conversation: { id: A, text: '', how: 'label' } })).toBeUndefined();
    expect(parseMuseSnapshot({ conversation: { id: A, text: '', blank: true, how: 'layout' } })).toBeUndefined();
    // 说了 blank、文字却是播放器上的时间：按没有文字记
    expect(parseMuseSnapshot({ conversation: { id: A, text: '0:00', blank: true, how: 'attr' } })?.conversation).toEqual({ id: A, text: '', blank: true, how: 'attr' });
    // 说了 blank 却带着文字：以文字为准
    expect(parseMuseSnapshot({ conversation: { id: A, text: '好的', blank: true, how: 'label' } })?.conversation).toEqual({ id: A, text: '好的', how: 'label' });

    let s = merge(emptyMuseChatsState(), { rows: [row(A, '歌词')], conversation: { id: A, text: '好的', how: 'label', role: 'user' } });
    s = merge(s, { conversation: { id: A, text: '', blank: true, how: 'label', role: 'assistant' } }, NOW + MIN);
    expect(s.chats[A]?.last).toEqual({ text: '', blank: true, readAt: NOW + MIN, how: 'label', role: 'assistant' });
    // 算读过了：不再排进"逐个读一遍"
    expect(museChatsToRead(list(s))).not.toContain(A);
    // 同样的再来一遍不白写；之后读到了文字就换成文字
    expect(merge(s, { conversation: { id: A, text: '', blank: true, how: 'label', role: 'assistant' } }, NOW + 2 * MIN)).toBe(s);
    s = merge(s, { conversation: { id: A, text: '歌词文件在这里。', how: 'label', role: 'assistant' } }, NOW + 3 * MIN);
    expect(s.chats[A]?.last).toEqual({ text: '歌词文件在这里。', readAt: NOW + 3 * MIN, how: 'label', role: 'assistant' });
  });

  it('以前记在本机的"0:00"：读出来时不要了（等下一次重新读），别的原样；"没有文字"的记法存得住', () => {
    const raw = {
      chats: {
        [A]: { id: A, title: '歌词', firstSeenAt: NOW, order: 0, sideDay: TODAY, last: { text: '0:00', readAt: NOW, how: 'label', role: 'assistant' } },
        [B]: { id: B, title: '旅行', firstSeenAt: NOW, order: 1, last: { text: '0:00 开场', readAt: NOW, how: 'label' } },
        [C]: { id: C, title: '语音', firstSeenAt: NOW, order: 2, last: { text: '', blank: true, readAt: NOW, how: 'attr', role: 'user' } },
        [D]: { id: D, title: '空的', firstSeenAt: NOW, order: 3, last: { text: '', readAt: NOW, how: 'attr' } },
      },
      sidebarAt: NOW,
    };
    const s = sanitizeMuseChatsState(raw);
    expect(s.chats[A]).toMatchObject({ title: '歌词', sideDay: TODAY });
    expect(s.chats[A]?.last).toBeUndefined();
    expect(s.chats[B]?.last?.text).toBe('0:00 开场');
    expect(s.chats[C]?.last).toEqual({ text: '', blank: true, readAt: NOW, how: 'attr', role: 'user' });
    expect(s.chats[D]?.last).toBeUndefined();
    // 没读到最后一条的那个重新排进"逐个读一遍"
    expect(museChatsToRead(list(s))).toContain(A);
  });

  it('页面脚本告诉侧边栏：最后一条认出来了但没读到文字', () => {
    expect(sanitizeMuseTabState({ enabled: true, rows: 3, more: false, conversation: { how: 'label', settled: true, blank: true } })?.conversation).toEqual({ how: 'label', settled: true, blank: true });
    expect(sanitizeMuseTabState({ enabled: true, rows: 3, more: false, conversation: { how: 'label', settled: true, blank: 'yes' } })?.conversation).toEqual({ how: 'label', settled: true });
  });
});

describe('Muse 聊天：亲眼看到新消息', () => {
  const tail = (text: string, count = 3) => ({ text, count });
  /** 打开一个聊天、等它稳定下来 */
  function settled(id = A, t = tail('旧的最后一条')): { w: MuseTailWatch; now: number } {
    const w = new MuseTailWatch();
    let now = NOW;
    expect(w.observe(id, t, now)).toBe(false);
    for (let i = 0; i < 3; i++) expect(w.observe(id, t, (now += 2000))).toBe(false);
    return { w, now };
  }

  it('稳定之后多出一条、或最后一条在变长（回复正在出字）：算', () => {
    const a = settled();
    expect(a.w.observe(A, tail('我刚发的', 4), a.now + 2000)).toBe(true);
    expect(a.w.observe(A, tail('回', 5), a.now + 4000)).toBe(true);
    expect(a.w.observe(A, tail('回复正在', 5), a.now + 6000)).toBe(true);
    expect(a.w.observe(A, tail('回复正在', 5), a.now + 8000)).toBe(false);
  });

  it('刚打开页面、消息还在一条条加载出来：不算', () => {
    const w = new MuseTailWatch();
    expect(w.observe(A, tail('第一条', 1), NOW)).toBe(false);
    expect(w.observe(A, tail('第二条', 2), NOW + 500)).toBe(false);
    expect(w.observe(A, tail('第三条', 3), NOW + 1000)).toBe(false);
  });

  it('换了一个聊天：不算；往上翻加载出更早的消息（末尾没变）：不算', () => {
    const a = settled();
    expect(a.w.observe(B, tail('另一个聊天的最后一条', 9), a.now + 2000)).toBe(false);
    const b = settled();
    expect(b.w.observe(A, tail('旧的最后一条', 30), b.now + 2000)).toBe(false);
  });

  it('最后一条被换成别的、条数没多（重新渲染）：不算', () => {
    const a = settled();
    expect(a.w.observe(A, tail('完全不同的文字', 3), a.now + 2000)).toBe(false);
  });

  it('页面刚回到前台、电脑刚睡醒：接下来一段时间里的变化不算（多半是补收的旧消息）', () => {
    const a = settled();
    a.w.hold(a.now + 1000);
    expect(a.w.observe(A, tail('补收的', 4), a.now + 2000)).toBe(false);
    const b = settled();
    // 两次看之间隔了很久（标签页在后台 / 电脑睡了）
    expect(b.w.observe(A, tail('睡着时来的', 4), b.now + MUSE_CHATS.wakeGapMs + 5000)).toBe(false);
    // 过了那段时间、又稳定下来之后，再有新的才算
    let now = b.now + MUSE_CHATS.wakeGapMs + 5000;
    while (now < b.now + MUSE_CHATS.wakeGapMs + 5000 + MUSE_CHATS.wakeHoldMs + MUSE_CHATS.armMs + 2000) expect(b.w.observe(A, tail('睡着时来的', 4), (now += 2000))).toBe(false);
    expect(b.w.observe(A, tail('真正新来的', 5), now + 2000)).toBe(true);
  });

  it('不是聊天页、没认出消息：不算，也不报错', () => {
    const w = new MuseTailWatch();
    expect(w.observe(undefined, undefined, NOW)).toBe(false);
    expect(w.observe(A, undefined, NOW + 2000)).toBe(false);
  });
});

describe('Muse 聊天：存储、设置、导出与清空', () => {
  it('存储里的东西当不可信输入洗一遍：坏的聊天丢掉，坏的字段去掉', () => {
    const s = sanitizeMuseChatsState({
      chats: {
        [A]: { id: A, title: ' 甲 ', order: 2, firstSeenAt: NOW, sideDay: '2026-12-14', sideAt: NOW, sideSpan: HOUR, markDay: '2026-02-30', seenAt: NOW, seenFrom: 'x', last: { text: '好', readAt: NOW, how: 'label', role: 'assistant', extra: 1 }, junk: 1 },
        bad: { id: '../x', title: 'x' },
        [B]: { id: B, title: 42, order: -1, goneSince: 'x', sideDay: '12月14日', sideAt: NOW, sideSpan: HOUR, last: { text: '', readAt: NOW, how: 'label' } },
        [C]: { id: C, title: '丙', firstSeenAt: NOW, sideDay: '2026-12-14', sideSpan: HOUR },
        [D]: { id: D, title: '丁', firstSeenAt: NOW, sideDay: '2026-12-14', sideAt: NOW, sideSpan: -5 },
      },
      sidebarAt: NOW,
      more: true,
      other: 1,
    });
    expect(s).toEqual({
      chats: {
        [A]: { id: A, title: '甲', order: 2, firstSeenAt: NOW, sideDay: '2026-12-14', sideAt: NOW, sideSpan: HOUR, seenAt: NOW, seenFrom: 'live', last: { text: '好', readAt: NOW, how: 'label', role: 'assistant' } },
        [B]: { id: B, title: '', firstSeenAt: 0 },
        // 没有时刻就没有"这一段有多长"；不像样的长度去掉
        [C]: { id: C, title: '丙', firstSeenAt: NOW, sideDay: '2026-12-14' },
        [D]: { id: D, title: '丁', firstSeenAt: NOW, sideDay: '2026-12-14', sideAt: NOW },
      },
      sidebarAt: NOW,
      more: true,
    });
    expect(sanitizeMuseChatsState(undefined)).toEqual(emptyMuseChatsState());
    expect(sanitizeMuseChatsState({ chats: 'x' })).toEqual(emptyMuseChatsState());
  });

  it('页面脚本告诉侧边栏的状态也洗一遍', () => {
    expect(sanitizeMuseTabState({ enabled: true, rows: 12, more: 1, current: A, conversation: { how: 'label', settled: true } })).toEqual({ enabled: true, rows: 12, more: false, current: A, conversation: { how: 'label', settled: true } });
    expect(sanitizeMuseTabState({ enabled: true, rows: -3, current: '../x', conversation: { how: 'guess' } })).toEqual({ enabled: true, rows: 0, more: false });
    expect(sanitizeMuseTabState({ rows: 1 })).toBeUndefined();
    expect(sanitizeMuseTabState(null)).toBeUndefined();
  });

  it('设置：默认开着；旧的存储里没有这一项时补上默认值', () => {
    expect(DEFAULT_SETTINGS.museChats.enabled).toBe(true);
    expect(mergeSettings({}).museChats).toEqual({ enabled: true, pinList: false });
    expect(mergeSettings({ museChats: { enabled: false } }).museChats).toEqual({ enabled: false, pinList: false });
    expect(mergeSettings({ museChats: { enabled: true, pinList: true } }).museChats).toEqual({ enabled: true, pinList: true });
  });

  function context(): AppContext {
    return { kv: memoryKV(), locker: memoryLocker(), now: () => NOW, timeZone: TZ, auth: { disconnect: async () => undefined } } as unknown as AppContext;
  }

  it('后台收到快照：校验后记在本机；设置里关掉后不记；认不出来的不记', async () => {
    const ctx = context();
    await ingestMuseSnapshot(ctx, { rows: [row(A, '甲', '今天')], conversation: { id: A, text: '最后一句', how: 'label' } });
    const s1 = await stores.museChats.read(ctx.kv);
    expect(s1.chats[A]).toMatchObject({ title: '甲', sideDay: TODAY, last: { text: '最后一句' } });
    await ingestMuseSnapshot(ctx, { rows: 'x', conversation: { id: '../x' } });
    expect(await stores.museChats.read(ctx.kv)).toEqual(s1);
    await stores.settings.write(ctx.kv, mergeSettings({ museChats: { enabled: false } }));
    await ingestMuseSnapshot(ctx, { rows: [row(B, '乙')] });
    expect((await stores.museChats.read(ctx.kv)).chats[B]).toBeUndefined();
  });

  it('随"导出全部数据"导出、随"清空全部数据"清空；也能单独从这份列表里拿掉', async () => {
    const ctx = context();
    await ingestMuseSnapshot(ctx, { rows: [row(A, '甲', '今天'), row(B, '乙')] });
    const dump = JSON.stringify(await exportAll(ctx));
    expect(dump).toContain(A);
    expect(dump).toContain('museChats');
    await forgetMuse(ctx, [A]);
    expect(Object.keys((await stores.museChats.read(ctx.kv)).chats).sort()).toEqual([B, MUSE_MAIN_ID].sort());
    await clearAll(ctx);
    expect(await stores.museChats.read(ctx.kv)).toEqual(emptyMuseChatsState());
  });
});

describe('固定在 muse.ai 左侧的会话列表（DECISIONS §148）', () => {
  const plain = (title: string) => ({ link: [title], extra: [] });
  const titles = (s: MuseChatsState) => musePinRows(s).map((r) => r.title);

  it('顺序和 Muse 自己的列表一样（不按日期重排），不含主聊天；只读到标题的也列，标着没有网址', () => {
    const s = merge(emptyMuseChatsState(), { rows: [plain('甲'), row(B, '乙', '今天'), plain('丙')] });
    expect(musePinRows(s)).toEqual([
      { key: museUnlinkedId('甲'), title: '甲', nth: 0, unlinked: true },
      { key: B, title: '乙', nth: 0, unlinked: false },
      { key: museUnlinkedId('丙'), title: '丙', nth: 0, unlinked: true },
    ]);
    expect(musePinRows(emptyMuseChatsState())).toEqual([]);
  });

  it('同名的分得清是第几个', () => {
    const s = merge(emptyMuseChatsState(), { rows: [plain('同名'), plain('甲'), plain('同名')] });
    expect(musePinRows(s).map((r) => [r.title, r.nth])).toEqual([
      ['同名', 0],
      ['甲', 0],
      ['同名', 1],
    ]);
  });

  it('不在 Muse 列表里了的不列；没读到标题的不列；列表没展开完时，没显示出来的照列在后面', () => {
    let s = merge(emptyMuseChatsState(), { rows: [row(A, '甲'), row(B, '乙')] });
    s = merge(s, { rows: [row(B, '乙')] });
    expect(titles(s)).toEqual(['乙']);
    // 只从网址知道的（还没有标题）
    s = merge(s, { conversation: { id: C, text: '一句', how: 'label' } });
    expect(titles(s)).toEqual(['乙']);
    s = merge(merge(emptyMuseChatsState(), { rows: [row(A, '甲'), row(B, '乙')] }), { rows: [row(B, '乙')], more: true });
    expect(titles(s)).toEqual(['乙', '甲']);
  });

  it('列表里有的行没对上会话 ID 时，以前按会话 ID 记下、这一次没见着的（改了名或删了）不列出来重复一遍', () => {
    let s = merge(emptyMuseChatsState(), { rows: [row(A, '旧名'), row(B, '乙')] });
    s = merge(s, { rows: [plain('新名'), plain('乙')] });
    expect(titles(s)).toEqual(['新名', '乙']);
  });

  it('列表点了就收起来：靠"按下的是哪一行"把标题和会话 ID 对上，位置、日期照旧，不多出一条', () => {
    let s = merge(emptyMuseChatsState(), { rows: [plain('甲'), { link: ['乙', '12月14日'], extra: [] }, plain('丙')] });
    s = merge(s, { conversation: { id: B, text: '一句', how: 'label' }, linked: { id: B, title: '乙', index: 1 } });
    expect(musePinRows(s)).toEqual([
      { key: museUnlinkedId('甲'), title: '甲', nth: 0, unlinked: true },
      { key: B, title: '乙', nth: 0, unlinked: false },
      { key: museUnlinkedId('丙'), title: '丙', nth: 0, unlinked: true },
    ]);
    expect(s.chats[B]).toMatchObject({ title: '乙', sideDay: '2026-12-14', last: { text: '一句' } });
    // 再交一遍什么都不变；之后列表再打开，靠标题认回来
    expect(merge(s, { linked: { id: B, title: '乙', index: 1 } })).toBe(s);
    expect(musePinRows(merge(s, { rows: [plain('乙'), plain('甲'), plain('丙')] })).map((r) => r.key)).toEqual([B, museUnlinkedId('甲'), museUnlinkedId('丙')]);
  });

  it('同名的几个里，对上的是按下的那一行', () => {
    let s = merge(emptyMuseChatsState(), { rows: [plain('同名'), plain('同名')] });
    s = merge(s, { linked: { id: B, title: '同名', index: 1 } });
    expect(musePinRows(s).map((r) => [r.key, r.nth])).toEqual([
      [museUnlinkedId('同名'), 0],
      [B, 1],
    ]);
  });

  it('交来的 linked 也要校验：主聊天、不像会话 ID 的、没有标题的不要', () => {
    for (const linked of [{ id: MUSE_MAIN_ID, title: '甲', index: 0 }, { id: '../x', title: '甲', index: 0 }, { id: A, title: ' ', index: 0 }, 'x']) expect(parseMuseSnapshot({ linked })).toBeUndefined();
    expect(parseMuseSnapshot({ linked: { id: A, title: '甲', index: -3 } })?.linked).toEqual({ id: A, title: '甲', index: 0 });
  });

  it('那一列的宽度：宽窗口到顶，窄窗口按比例收，不会窄到看不见', () => {
    expect(musePinWidth(1400)).toBe(MUSE_PIN.maxWidth);
    expect(musePinWidth(444)).toBe(160);
    expect(musePinWidth(200)).toBe(MUSE_PIN.minWidth);
  });

  it('固定脚本告诉侧边栏的状态也洗一遍', () => {
    expect(sanitizeMusePinState({ status: 'pinned', count: 8, x: 1 })).toEqual({ status: 'pinned', count: 8 });
    expect(sanitizeMusePinState({ status: 'cover', count: -1 })).toEqual({ status: 'cover', count: 0 });
    expect(sanitizeMusePinState({ status: 'nope', count: 1 })).toBeUndefined();
    expect(sanitizeMusePinState(null)).toBeUndefined();
  });
});
