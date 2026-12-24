// X 解读「存为 PNG」（DECISIONS §139）的纯逻辑：文件名、图里写哪几段（和屏幕上显示的一致、缺的照实写）、折行不丢字、排版不出界、太长时不截断。
import { describe, expect, it } from 'vitest';
import { X_SAVE } from '../../src/config/defaults';
import type { XAuthorReply } from '../../src/core/x-author';
import { xBadges } from '../../src/core/x-context';
import { xPostedAt } from '../../src/core/x-reply-peek';
import { breakLines, fitXCard, isRtl, layoutXCard, markSpans, splitGraphemes, xSaveFileName, xSaveMarks, xSaveSections, xSaveText, type XSaveBlock, type XSaveInput } from '../../src/core/x-save-card';

const TZ = 'Asia/Shanghai';
const AT = Date.UTC(2026, 11, 24, 17, 45, 10);
/** 假的量字宽：汉字一格，别的半格 */
const cells = (s: string): number => [...s].reduce((n, c) => n + (/[\u2e80-\uffef]/.test(c) ? 1 : 0.5), 0);
const measure = (s: string, px: number): number => cells(s) * px;

const author = (over: Partial<Extract<XAuthorReply, { ok: true }>> = {}): Extract<XAuthorReply, { ok: true }> => ({
  ok: true,
  handle: 'AustinZHenley',
  status: 'found',
  summary: '研究开发者工具的计算机科学家。',
  sources: [
    { url: 'https://x.com/AustinZHenley', title: 'Austin Henley / X', site: 'x.com' },
    { url: 'https://austinhenley.com/about?token=1', title: 'austinhenley.com', site: 'austinhenley.com' },
  ],
  date: '2026-12-25',
  checkedAt: AT,
  cached: false,
  model: 'claude-sonnet-5-6',
  searches: 2,
  usd: 0.042,
  estimatedPrice: false,
  ...over,
});
const input = (over: Partial<XSaveInput> = {}): XSaveInput => ({
  badges: xBadges({ kind: 'standalone', repost: false, quote: false }),
  post: { name: 'Austin Henley', handle: 'AustinZHenley', text: 'Christmas is the time for reading 6502 assembly.', truncated: false, media: false },
  postedAt: AT,
  reply: { ok: true, lines: { respondingTo: '一条独立帖。', background: '6502 是处理器。', stance: '主张：好玩。' }, gaps: [], model: 'claude-opus-5-6', deep: false, usd: 0.024, estimatedPrice: false },
  interpretedAt: AT + 120_000,
  author: { status: 'done', reply: author() },
  timeZone: TZ,
  ...over,
});
const named = (blocks: readonly XSaveBlock[], name: string): string[] => blocks.flatMap((b) => ('name' in b && b.name === name ? b.lines.map((l) => l.text) : []));
const all = (blocks: readonly XSaveBlock[]): string => blocks.flatMap((b) => ('lines' in b ? b.lines.map((l) => l.text) : [])).join('\n');

describe('文件名', () => {
  it('X_<用户名>_<发布时间，本机时区>.png：用户给的那个例子', () => {
    expect(xSaveFileName('AustinZHenley', AT, '1', TZ)).toBe('X_AustinZHenley_202612250145.png');
    expect(xSaveFileName('AustinZHenley', AT, '1', 'America/New_York')).toBe('X_AustinZHenley_202612241245.png');
  });
  it('时间从帖子 ID 里来（页面上只有"2分钟"这种写法）；零点写 00', () => {
    expect(xSaveFileName('a', xPostedAt('2135776056082915651'), '', TZ)).toBe('X_a_202612240034.png');
  });
  it('用户名是不可信输入：只留字母、数字、下划线；太老的帖子 ID 不带时间，用 ID 代替，不编时间', () => {
    expect(xSaveFileName('../..\\evil:name?*', AT, '1', TZ)).toBe('X_evilname_202612250145.png');
    expect(xSaveFileName('中文', AT, '1', TZ)).toBe('X_unknown_202612250145.png');
    expect(xSaveFileName('jack', 0, '20', TZ)).toBe('X_jack_20.png');
    expect(xSaveFileName('jack', 0, '../20', TZ)).toBe('X_jack_20.png');
  });
});

describe('图里写什么', () => {
  it('原帖、三项解读、作者背景与来源、页脚都在，顺序固定', () => {
    const b = xSaveSections(input());
    expect(b.map((x) => ('name' in x ? x.name : x.kind))).toEqual(['badges', 'post', 'interpretation', 'author', 'rule', 'footer']);
    expect(b[0]).toEqual({ kind: 'badges', badges: [{ kind: 'standalone', label: '独立帖' }] });
    expect(named(b, 'post')).toEqual(['Austin Henley', '@AustinZHenley · 2026/12/25 01:45', 'Christmas is the time for reading 6502 assembly.']);
    expect(named(b, 'interpretation')).toEqual(['在回应什么', '一条独立帖。', '梗或背景是什么', '6502 是处理器。', '作者立场是什么', '主张：好玩。']);
    expect(named(b, 'author')).toEqual(['作者背景', '@AustinZHenley——研究开发者工具的计算机科学家。', '来源', '1. Austin Henley / X（x.com）', '2. austinhenley.com']);
    expect(named(b, 'footer')).toEqual([
      '三项解读：claude-opus-5-6 · $0.024 · 只凭上面读到的文字，没有联网核实',
      '作者背景经联网搜索（搜了 2 次）· 检索于 2026-12-25 · claude-sonnet-5-6 · $0.042 · 只写搜到的公开资料，可能不全',
      '解读于 2026/12/25 01:47 · TubeMuse',
    ]);
    // 来源只写标题和域名，不写整个网址
    expect(all(b)).not.toContain('http');
  });
  it('深挖、按最贵一档估的价照样注明；缺的上下文写出来', () => {
    const b = xSaveSections(input({ reply: { ...input().reply, deep: true, estimatedPrice: true, gaps: ['没有它回复的那条帖子的内容'] } }));
    expect(named(b, 'footer')[0]).toContain('深挖（思考强度 high） · 约 $0.024');
    expect(named(b, 'interpretation').at(-1)).toBe('注：缺少上下文——没有它回复的那条帖子的内容');
  });
  it('作者背景的几种情况：关着就没有这一块；缓存的不写成又花了钱；没查成、没查、资料不足照实写', () => {
    const off = input();
    delete off.author;
    const b = xSaveSections(off);
    expect(all(b)).not.toContain('作者背景');
    expect(named(b, 'footer')).toHaveLength(2);
    const cached = named(xSaveSections(input({ author: { status: 'done', reply: author({ cached: true }) } })), 'footer')[1];
    expect(cached).toContain('这次没有再搜索、没有再收费');
    expect(cached).not.toContain('$');
    expect(named(xSaveSections(input({ author: { status: 'failed', message: '今天的预算不够' } })), 'author')).toEqual(['作者背景', '没查成：今天的预算不够']);
    expect(named(xSaveSections(input({ author: { status: 'none' } })), 'author')[1]).toBe('这一条没有查作者背景');
    const none = named(xSaveSections(input({ author: { status: 'done', reply: author({ status: 'insufficient', summary: '公开资料不足，无法确认其身份与口碑', sources: [], why: 'no-sources' }) } })), 'author');
    expect(none).toHaveLength(3);
    expect(none[2]).toContain('没有采用');
  });
  it('译文：带就有、不带就没有；引用那一段没译成时写明，正文和引用分开标', () => {
    expect(all(xSaveSections(input()))).not.toContain('译文');
    const one = xSaveSections(input({ translation: { parts: [{ role: 'post', text: '圣诞节适合读汇编。' }], quoteHandle: '', notes: ['英语 → 简体中文，Chrome 在本机译的'] } }));
    expect(named(one, 'translation')).toEqual(['译文', '圣诞节适合读汇编。', '英语 → 简体中文，Chrome 在本机译的']);
    const two = xSaveSections(input({ translation: { parts: [{ role: 'post', text: '甲' }, { role: 'quote', text: undefined, why: '这一段没有译成' }], quoteHandle: 'other', notes: [] } }));
    expect(named(two, 'translation')).toEqual(['译文', '正文', '甲', '引用 @other', '这一段没有译成']);
  });
  it('引用的原帖画成一框；只有图的帖子、折叠着的正文、读不到的时间都写明', () => {
    const b = xSaveSections(input({ postedAt: 0, post: { name: '', handle: 'pic', text: '', truncated: true, media: true }, quote: { name: 'Q', handle: 'q', text: '被引用的话', truncated: false, media: false } }));
    expect(named(b, 'post')).toEqual(['@pic', '发布时间没读到', '（帖子带的图片或视频没有画进来）', '注：正文在页面上折叠着，只存了露出来的部分']);
    expect(named(b, 'quote')).toEqual(['引用 Q @q', '被引用的话']);
  });
  it('不可信的文字：HTML 原样当字；控制字符和能把字倒着排的符号去掉；组合表情留着', () => {
    expect(xSaveText('<img src=x onerror=alert(1)>')).toBe('<img src=x onerror=alert(1)>');
    expect(xSaveText('a\u202Egnp.exe\u202C\u0007\r\nb\u2028c\td')).toBe('agnp.exe\nb\nc d');
    expect(xSaveText('👩🏽‍💻 ok')).toBe('👩🏽‍💻 ok');
    expect(xSaveText(`e${'\u0301'.repeat(200)}x`)).toBe(`e${'\u0301'.repeat(8)}x`);
    expect(named(xSaveSections(input({ post: { ...input().post, name: '两行\n名字' } })), 'post')[0]).toBe('两行 名字');
  });
});

describe('折行', () => {
  const wrap = (text: string, width: number): string[] => breakLines(text, width, cells);
  it('一个字都不丢，每行都不超宽', () => {
    const samples = [
      '他说："你好"，然后（笑）走了。这件事——说来话长……后来，1986 年的 NES 游戏《塞尔达传说》卖得很好！',
      'Models are getting cheaper, says @some_lab today — really? (yes, 50% off) "quoted words" and more.',
      'https://example.com/a/very/long/path/that/never/ends?with=query&and=more&keeps=going_on_and_on',
      '👩🏽‍💻👨‍👩‍👧‍👦🇸🇬👍🏽'.repeat(6),
      '。'.repeat(40),
      '한국어 문장도 단어 단위로 줄이 바뀌어야 합니다',
    ];
    for (const s of samples)
      for (const w of [6, 9, 14, 23]) {
        const lines = wrap(s, w);
        expect(lines.join('').replace(/\s/g, ''), s).toBe(s.replace(/\s/g, ''));
        for (const l of lines) expect(cells(l) <= w || [...new Intl.Segmenter().segment(l)].length === 1, `${w}: ${l}`).toBe(true);
      }
  });
  it('收尾的标点不落在行首，开头的括号引号不落在行尾；破折号不拆成两半', () => {
    const s = '一二三四，五六七八。「九十」一二（三四）五六——七八“九十”一二、三四！';
    for (let w = 4; w < 14; w++)
      for (const l of wrap(s, w)) {
        expect(l, `${w}`).not.toMatch(/^[，。」）”、！—]/);
        expect(l, `${w}`).not.toMatch(/[「（“]$/);
      }
  });
  it('一小段一小段地切字，和一次切完结果一样：组合表情、国旗、附加符号都不切开', () => {
    const whole = (s: string): string[] => Array.from(new Intl.Segmenter().segment(s), (x) => x.segment);
    const mixed = '字a👩🏽‍💻👨‍👩‍👧‍👦🇸🇬🇨🇳👍🏽e\u0301한국어𠮷。'.repeat(30);
    for (let i = 0; i < 40; i++) {
      const s = 'x'.repeat(i) + mixed;
      expect(splitGraphemes(s)).toEqual(whole(s));
    }
    // 一个字比一段还长；一连串国旗只有从头数才分得清哪两个是一对
    const long = `👩${'\u200d👩'.repeat(400)}完`;
    expect(splitGraphemes(long)).toEqual(whole(long));
    expect(splitGraphemes('🇸🇬'.repeat(500))).toEqual(whole('🇸🇬'.repeat(500)));
    expect(splitGraphemes('')).toEqual([]);
  });
  it('英文按词断，不切开单词；空格不带到下一行开头；原文的换行和空行留着', () => {
    expect(wrap('the quick brown fox', 5)).toEqual(['the quick', 'brown fox']);
    expect(wrap('第一行\n\n第三行', 10)).toEqual(['第一行', '', '第三行']);
  });
  it('长网址另起一行，优先在 / ? & 这些后面断', () => {
    expect(wrap('看 https://example.com/aaaa/bbbb', 9)).toEqual(['看', 'https://example.', 'com/aaaa/bbbb']);
  });
  it('从右往左的文字认得出来；数字和 @ 开头的看后面第一个字', () => {
    expect(isRtl('مرحبا API')).toBe(true);
    expect(isRtl('123 שלום')).toBe(true);
    expect(isRtl('API مرحبا')).toBe(false);
    expect(isRtl('123 …')).toBe(false);
  });
});

describe('排版', () => {
  it('宽度固定 1080，高度跟着内容走，什么都不出界', () => {
    const short = layoutXCard(xSaveSections(input()), measure);
    const long = layoutXCard(xSaveSections(input({ post: { ...input().post, text: '很长的正文。'.repeat(200) } })), measure);
    expect(short.width).toBe(1080);
    expect(long.height).toBeGreaterThan(short.height + 1000);
    for (const card of [short, long])
      for (const it of card.items) {
        const w = it.kind === 'text' ? measure(it.text, it.px) : it.w;
        expect(it.x).toBeGreaterThanOrEqual(X_SAVE.pad);
        expect(it.x + w).toBeLessThanOrEqual(1080 - X_SAVE.pad + 0.5);
        expect(it.y + (it.kind === 'text' ? 0 : it.h)).toBeLessThanOrEqual(card.height - X_SAVE.pad);
      }
  });
  it('从右往左的行靠右放', () => {
    const { items } = layoutXCard(xSaveSections(input({ post: { ...input().post, text: 'مرحبا' } })), measure);
    expect(items.find((i) => i.kind === 'text' && i.text === 'مرحبا')).toMatchObject({ rtl: true, x: 1080 - X_SAVE.pad });
  });
  it('术语底色：照悬停翻译给的位置铺，每处各一块；跨行的每行各一块；没给位置的同样文字不铺；排版一点不变', () => {
    const text = `智能体${'很长的话'.repeat(5)}智能体${'甲'.repeat(16)}large language model 结尾`;
    const second = text.indexOf('智能体', 1);
    const english = text.indexOf('large');
    const of = (marks?: [number, number][]) =>
      layoutXCard(xSaveSections(input({ translation: { parts: [{ role: 'post', text, ...(marks ? { marks } : {}) }], quoteHandle: '', notes: ['按术语表：agent'] } })), measure);
    const off = of();
    const boxes = (c: ReturnType<typeof of>) => c.items.flatMap((i) => (i.kind === 'box' && i.paint === 'mark' ? [i] : []));
    expect(boxes(off)).toEqual([]);
    // 只给了第二处：第一处写着同样的字也不亮
    const px = X_SAVE.type.text.px;
    const one = of([[second, second + 3]]);
    expect(boxes(one).reduce((n, b) => n + b.w, 0)).toBe(3 * px);
    const all3 = of([[0, 3], [second, second + 3], [english, english + 20]]);
    expect(boxes(all3).length).toBeGreaterThanOrEqual(3);
    expect(all3.height).toBe(off.height);
    expect(all3.items.filter((i) => !(i.kind === 'box' && i.paint === 'mark'))).toEqual(off.items);
    // 每一块都紧跟着它那一行字，竖着只包住这一行
    all3.items.forEach((it, i) => {
      if (it.kind !== 'box' || it.paint !== 'mark') return;
      const next = all3.items.slice(i).find((x) => x.kind === 'text');
      if (next?.kind !== 'text') throw new Error('底色后面没有字');
      expect(it.x).toBeGreaterThanOrEqual(next.x);
      expect(it.x + it.w).toBeLessThanOrEqual(next.x + measure(next.text, px) + 0.01);
      expect(it.y).toBeLessThan(next.y - px * 0.8);
      expect(it.y + it.h).toBeGreaterThan(next.y);
      expect(it.h).toBeLessThan(px * X_SAVE.type.text.line);
    });
  });
  it('术语底色：一个译法断在行尾，两行各铺各的，合起来正好是这几个字', () => {
    const inner = 1080 - X_SAVE.pad * 2 - X_SAVE.boxPad * 2;
    const px = X_SAVE.type.text.px;
    const fit = Math.floor(inner / px);
    const text = `${'甲'.repeat(fit - 2)}大语言模型。`;
    const { items } = layoutXCard(xSaveSections(input({ translation: { parts: [{ role: 'post', text, marks: [[fit - 2, fit + 3]] }], quoteHandle: '', notes: [] } })), measure);
    const boxes = items.flatMap((i) => (i.kind === 'box' && i.paint === 'mark' ? [i] : []));
    expect(boxes.map((b) => b.w)).toEqual([2 * px, 3 * px]);
    expect(boxes[0]!.x).toBe(X_SAVE.pad + X_SAVE.boxPad + (fit - 2) * px);
    expect(boxes[1]!.x).toBe(X_SAVE.pad + X_SAVE.boxPad);
    expect(boxes[1]!.y).toBeGreaterThan(boxes[0]!.y + boxes[0]!.h);
  });
  it('术语底色：同一段里换过行、空过行，位置不串', () => {
    const text = '第一行智能体\n\n  智能体在第三行\n智能体';
    const marks = [...text.matchAll(/智能体/g)].map((m): [number, number] => [m.index, m.index + 3]);
    const px = X_SAVE.type.text.px;
    const { items } = layoutXCard(xSaveSections(input({ translation: { parts: [{ role: 'post', text, marks }], quoteHandle: '', notes: [] } })), measure);
    const left = X_SAVE.pad + X_SAVE.boxPad;
    expect(items.flatMap((i) => (i.kind === 'box' && i.paint === 'mark' ? [(i.x - left) / px, i.w / px] : []))).toEqual([3, 3, 1, 3, 0, 3]);
  });
  it('收拾文字时去掉了几个字，底色的位置跟着挪', () => {
    const raw = '  前\u202e面 \t\r\n\r\n\r\n\r\n大\u0007模型\t好\ud800智能体  ';
    const clean = xSaveText(raw);
    const find = (s: string, w: string): [number, number] => [s.indexOf(w), s.indexOf(w) + w.length];
    expect(xSaveMarks(raw, [find(raw, '大\u0007模型'), find(raw, '智能体')])).toEqual([find(clean, '大模型'), find(clean, '智能体')]);
    expect(xSaveMarks('一样的', [[0, 2]])).toEqual([[0, 2]]);
    expect(xSaveMarks('去掉\u0007', [[2, 3]])).toEqual([]);
  });
  it('两种方向混在一行：底色跟着字实际排在哪儿', () => {
    const w = (s: string): number => s.length;
    expect(markSpans('甲乙丙', [1, 2], false, w)).toEqual([{ x: 1, w: 1 }]);
    // 从左往右的行里夹着一截希伯来文：后面的字位置不变，那一截里面倒着数
    expect(markSpans('ab שלום cd', [8, 10], false, w)).toEqual([{ x: 8, w: 2 }]);
    expect(markSpans('ab שלום cd', [3, 5], false, w)).toEqual([{ x: 5, w: 2 }]);
    // 从右往左的行：夹着的英文整截排到左边去，里面还是从左往右
    expect(markSpans('של API טוב', [3, 6], true, w)).toEqual([{ x: 4, w: 3 }]);
    expect(markSpans('של API', [3, 5], true, w)).toEqual([{ x: 0, w: 2 }]);
    expect(markSpans('שלום', [0, 1], true, w)).toEqual([{ x: 3, w: 1 }]);
  });
  it('三个徽章并排，不叠在一起', () => {
    const { items } = layoutXCard([{ kind: 'badges', badges: xBadges({ kind: 'thread-tail', repost: true, quote: true }) }], measure);
    const boxes = items.flatMap((i) => (i.kind === 'box' ? [i] : []));
    expect(boxes.map((b) => b.badge)).toEqual(['repost', 'thread-tail', 'quote']);
    expect(boxes[1]!.x).toBeGreaterThan(boxes[0]!.x + boxes[0]!.w);
  });
  it('太长先缩字号；X 最长的帖子（25,000 字）放得下；缩到最小还放不下就不画，不截断', () => {
    const of = (n: number) => fitXCard(xSaveSections(input({ post: { ...input().post, text: '长'.repeat(n) } })), measure);
    const big = of(25_000);
    expect(big?.height).toBeLessThanOrEqual(X_SAVE.maxHeight);
    expect(big?.items.reduce((n, i) => n + (i.kind === 'text' ? (i.text.match(/长/g)?.length ?? 0) : 0), 0)).toBe(25_000);
    expect(of(200_000)).toBeUndefined();
  });
});
