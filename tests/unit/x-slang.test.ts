// 悬停翻译的疑似俚语提醒（DECISIONS §138）：哪些帖子要提醒、哪些不能误报、查词的网址、不可信输入。不联网。
import { describe, expect, it, vi } from 'vitest';
import { X_GLOSSARY, X_SLANG, X_SLANG_LOANWORDS, X_SLANG_SEEDS } from '../../src/config/defaults';
import { ENDPOINTS } from '../../src/config/endpoints';
import { checkTipTerm, effectiveTerms, emptyXGlossary, termFinder, type XTerm } from '../../src/core/x-glossary';
import { findXSlang, parseXSlangAnswer, sanitizeXSlang, sanitizeXSlangReply, xSlangUrl, xSlangWord } from '../../src/core/x-slang';
import { normalizeXRuns, sanitizeXTranslateReply, xSlangLines, xTermTexts } from '../../src/core/x-translate';
import type { AppContext } from '../../src/services/context';
import type { LocalTranslator } from '../../src/services/local-translator';
import { translateXPost } from '../../src/services/x-translate-service';

interface Opts {
  source?: string;
  target?: string;
  terms?: XTerm[];
}
const runsOf = (post: string) => normalizeXRuns([{ text: post, keep: false }]).runs;
/** 这条帖子译成这样时，提醒哪几个词 */
const find = (post: string, translation = '译文。', { source = 'en', target = 'zh', terms = effectiveTerms(emptyXGlossary(), 'zh') }: Opts = {}) => {
  const runs = runsOf(post);
  return findXSlang({ lines: xSlangLines(runs), source, target, translation, keeps: runs.flatMap((r) => (r.keep ? r.text : [])), find: termFinder(terms) });
};
const words = (...a: Parameters<typeof find>): string[] => find(...a).map((s) => s.word);
const own = (source: string, target: string): XTerm => ({ source, target, origin: 'own' });

/** 帖子 → 该列出的词（查词条时的写法不同的写在 → 后面） */
const SLANG: [string, string][] = [
  ['Banger.', 'Banger→banger'],
  ['two bangers in one day', 'bangers→banger'],
  ['this song slaps', 'slaps'],
  ['Fire', 'Fire→fire'],
  ['That’s fire!', 'fire'],
  ['this new album is absolutely fire 🔥', 'fire'],
  ['that beat goes so hard', 'goes so hard→goes hard'],
  ["We're so cooked", 'cooked'],
  ['bro is cooked fr', 'cooked'],
  ['let him cook', 'let him cook'],
  ['let Claude cook.', 'let Claude cook→let him cook'],
  ['honestly the movie was pretty mid', 'mid'],
  ['no cap this is the best', 'no cap'],
  ['that’s cap', 'cap'],
  ['so based', 'based'],
  ['she slayed', 'slayed→slay'],
  ['absolute W', 'absolute W→W'],
  ['they took the L and moved on', 'took the L→L'],
  ['cope harder', 'cope'],
  ['he is the goat 🐐', 'goat→GOAT'],
  ['living rent free in my head', 'rent free'],
  ['this hits different at night', 'hits different'],
  ['touch some grass', 'touch some grass→touch grass'],
  ['stop glazing him', 'glazing'],
  ['looksmaxxing is real', 'looksmaxxing'],
  ['AGI-pilled founders', 'AGI-pilled'],
  ['cracked engineers only', 'cracked'],
  ["I'm locked in", 'locked in'],
  ['AI slop everywhere', 'slop'],
  ['kinda sus', 'sus'],
  ['LFG!!!', 'LFG'],
  ['bet', 'bet'],
  ["getting ratio'd", "ratio'd→ratioed"],
];

describe('① 种子名单', () => {
  it('五十来条，没有重复，每一条的写法都编译得出来', () => {
    expect(X_SLANG_SEEDS.length).toBeGreaterThanOrEqual(45);
    expect(X_SLANG_SEEDS.length).toBeLessThanOrEqual(60);
    expect(new Set(X_SLANG_SEEDS.map((s) => s.term.toLowerCase())).size).toBe(X_SLANG_SEEDS.length);
    expect(X_SLANG_SEEDS.map((s) => s.in ?? '').join('')).not.toMatch(/(?<!\\p)\{(?!IT\}|WHO\}|BE\}|VERY\}|END\})[A-Z]+\}/);
  });

  it.each(SLANG)('%s', (post, want) => {
    expect(find(post).map((s) => (s.look === s.word ? s.word : `${s.word}→${s.look}`)).join('、')).toBe(want);
  });

  it('列出来的词都存得进术语表：在这条帖子里一定找得到', () => {
    for (const [post] of SLANG) {
      const runs = runsOf(post);
      for (const { word } of find(post)) expect(checkTipTerm(word, '译', { texts: xTermTexts(runs), all: post, partial: false }).problems, `${post} / ${word}`).toEqual([]);
    }
  });

  it('同样的字、平常的意思：不提醒', () => {
    const plain = [
      'The house is on fire.', 'Fire hazard in the building', 'It was fire that destroyed the village', 'He slaps the table', 'She cooked dinner for us', 'The chicken is cooked through', 'We cooked it for ten minutes', 'let me cook dinner tonight',
      'The company is based in Berlin.', 'Where is he based?', "I know where she's based.", "The team's strategy was based on data", 'mid-2024 results are in', 'The mid level engineers left', 'There is no cap on spending', 'no cap on tokens', 'Put a cap on it.', 'Market cap hit $3T',
      'My phone screen is cracked.', 'We ate goat curry', 'He takes the L train', 'The rate is locked in at 5%', 'They crash out of the tournament', 'bangers and mash', "I bet you can't", 'slay the dragon', 'spilled milk', 'He works hard on this', 'They went hard at work', 'glow up in the dark',
      'System Usability Scale (SUS) scores', 'hit different targets', 'We stand by it', 'Pull the rug out', 'We compiled and filled it',
    ];
    for (const post of plain) expect(words(post), post).toEqual([]);
  });

  it('@用户名、话题、链接、代码里的不算', () => {
    for (const post of ['ask @banger about it', 'see #goated', 'https://example.com/banger', 'open banger.txt', 'run ./banger now', 'call banger_v2']) expect(words(post), post).toEqual([]);
    expect(words('@some_lab this one is a banger https://example.com/x')).toEqual(['banger']);
  });

  it('一张卡片最多列几个，同一个词只列一次，按出现的先后', () => {
    expect(words('ngl this banger is goated, bussin, a BANGER, delulu')).toEqual(['ngl', 'banger', 'goated']);
    expect(X_SLANG.maxWords).toBe(3);
  });

  it('原文不是英语（或 X 把一个词的帖子标错了语言）：只认不会和别的语言撞上的词', () => {
    expect(words('Banger.', '班格。', { source: 'es' })).toEqual(['Banger']);
    expect(words('Das ist ein Banger', '这是个班格', { source: 'de' })).toEqual(['Banger']);
    expect(words('mein Degen ist scharf', '我的剑很锋利', { source: 'de' })).toEqual([]);
    expect(words('sus amigos', '他们的朋友', { source: 'es' })).toEqual([]);
  });
});

describe('② 普通词原样没译、被音译成生造的词', () => {
  it('小写的普通词原样留在译文里；按发音译成的生造词', () => {
    expect(words('That demo was totally janky.', '那个演示完全 janky。')).toEqual(['janky']);
    expect(words('That demo was such a slapper today.', '今天的演示真是斯拉珀。')).toEqual(['slapper']);
    expect(words('That demo was such a slapper today.', '今天的演示真是斯拉珀。', { target: 'zh-Hant' })).toEqual(['slapper']);
  });

  it('全小写的帖子分不清是不是名字：前面有 so、very 才算', () => {
    expect(words('claude is down again', 'claude 又挂了')).toEqual([]);
    expect(words('zorptastic is down again', 'zorptastic 又挂了')).toEqual([]);
    expect(words('that was so janky lol', '太 janky 了')).toEqual(['janky']);
  });

  it('名字、产品、代码、技术词、外来词留着是正常的；留得太多的多半是命令或整句没译', () => {
    const fine: [string, string][] = [
      ['Nvidia and Anthropic shipped it.', 'Nvidia 和 Anthropic 发布了它。'],
      ['Run the kubectl command and grep it.', '运行 kubectl 命令并 grep 它。'],
      ['Every token costs money, says @janky.', '每个 token 都要花钱，@janky 说。'],
      ['Try `janky` or "janky" in the shell.', '在 shell 里试试 `janky` 或 "janky"。'],
      ['Open janky.txt now.', '现在打开 janky.txt。'],
      ['Then flurb the snorb with blonk.', '然后 flurb the snorb with blonk。'],
      ['I had coffee and pizza with a salami sandwich.', '我喝了咖啡，吃了比萨和萨拉米三明治。'],
      ['She plays the guitar and the tango.', '她弹吉他，跳探戈。'],
      ['The marathon was a disaster for the model.', '这场马拉松对模型来说是一场灾难。'],
    ];
    for (const [post, zh] of fine) expect(words(post, zh), post).toEqual([]);
  });

  it('正常的译文里碰巧有音译常用的字：不当生造', () => {
    const fine: [string, string][] = [
      ['We basically rewrote the whole kernel in a weekend.', '我们基本上在一个周末里重写了整个内核。'],
      ['The price of this special plan is mostly fixed.', '这个特别套餐的价格基本固定。'],
      ['Everyone in Boston and Berlin should come to the party.', '波士顿和柏林的每个人都应该来参加派对。'],
      ['My colleague Brandon thinks the market is broken.', '我的同事布兰登认为市场已经坏了。'],
      ['Nobody expected the benchmark numbers to climb that fast.', '没人料到基准分数会涨得这么快。'],
      ['The launch in Los Angeles was a success for the team.', '在洛杉矶的发布对团队来说是一次成功。'],
      ['A better compiler makes the program simpler and faster.', '更好的编译器让程序更简单、更快。'],
      ['Their safety policy covers mostly biological risks.', '他们的安全政策主要涵盖生物风险。'],
      ['I love how the camera handles darkness and motion.', '我喜欢这台相机处理黑暗和运动的方式。'],
      ['The new battery charges in ten minutes flat.', '新电池十分钟就能充满。'],
      ['Read the documentation before asking questions, please.', '提问之前请先阅读文档。'],
      ['Most founders underestimate distribution and overestimate product.', '多数创始人低估了分发，高估了产品。'],
    ];
    for (const [post, zh] of fine) expect(words(post, zh), post).toEqual([]);
    expect(new Set(X_SLANG_LOANWORDS).size).toBe(X_SLANG_LOANWORDS.length);
  });

  it('译成用拉丁字母的语言：同形词太多，不判；日语不判音译（外来词本来就写片假名），原样没译照判', () => {
    expect(words('That demo was totally janky.', 'Esa demo fue totalmente janky.', { target: 'es' })).toEqual([]);
    expect(words('That demo was such a slapper today.', '今日のデモはスラッパーだった。', { target: 'ja' })).toEqual([]);
    expect(words('That demo was totally janky.', 'あのデモは完全に janky だった。', { target: 'ja' })).toEqual(['janky']);
  });
});

describe('③ 很短的帖子，译文对不上', () => {
  it('整条被译成一个像人名的音译（名单里没有的词也算）；人名本身不算', () => {
    expect(words('Slapper.', '斯拉珀。')).toEqual(['Slapper']);
    expect(words('Biden.', '拜登。')).toEqual([]);
    expect(words('Messi!!', '梅西！！')).toEqual([]);
  });

  it('译文长得离谱的列整条；正常长短的不算', () => {
    expect(words('Sheesh', '这真是太让人难以置信了吧我的天')).toEqual(['Sheesh']);
    const fine: [string, string][] = [['Congratulations!', '恭喜！'], ['Thank you all', '谢谢大家'], ['Unbelievable!', '难以置信！'], ['UNESCO', '联合国教育、科学及文化组织'], ['Ship it', '发货吧'], ['Happy birthday Sam', '生日快乐，山姆']];
    for (const [post, zh] of fine) expect(words(post, zh), post).toEqual([]);
    expect(words('Sorry!', '申し訳ございませんでした！', { target: 'ja' })).toEqual([]);
  });
});

describe('已经在术语表里的词', () => {
  it('不再提醒：大小写、复数都算；只盖住一部分的照旧提醒', () => {
    expect(words('Banger.', '神作。', { terms: [own('banger', '神作')] })).toEqual([]);
    expect(words('two bangers today', '今天两首神作', { terms: [own('Banger', '神作')] })).toEqual([]);
    expect(words('AI slop and bangers', '译文', { terms: [own('AI slop', 'AI 泔水')] })).toEqual(['bangers']);
    expect(words('agent-pilled people', '译文', { terms: [own('agent', '智能体')] })).toEqual(['agent-pilled']);
  });
});

describe('查 UD 的网址', () => {
  it('只有词条页；词整个编码，拼不出别的网址', () => {
    expect(xSlangUrl('banger')).toBe('https://www.urbandictionary.com/define.php?term=banger');
    expect(xSlangUrl('goes hard')).toBe('https://www.urbandictionary.com/define.php?term=goes%20hard');
    for (const evil of ['x&defid=1#frag', '../../evil', 'https://evil.example/?a=b', '梗 "<b>', 'a\nb\u0000', '\ud83d']) {
      const u = new URL(xSlangUrl(evil)!);
      expect(u.origin + u.pathname, evil).toBe('https://www.urbandictionary.com/define.php');
      expect([...u.searchParams.keys()], evil).toEqual(['term']);
      expect(u.hash, evil).toBe('');
    }
    for (const none of ['', '  ', undefined, null, 5, {}]) expect(xSlangUrl(none)).toBeUndefined();
    expect(new URL(xSlangUrl('a'.repeat(5000))!).searchParams.get('term')).toHaveLength(X_SLANG.maxWordChars);
  });

  it('不在扩展的网络出口里：扩展自己不连它', () => {
    expect(JSON.stringify(ENDPOINTS)).not.toContain('urbandictionary');
  });

  it('可疑词的长度上限和术语表一致', () => {
    expect(X_SLANG.maxWordChars).toBe(X_GLOSSARY.maxTermChars);
  });
});

describe('不可信的输入', () => {
  it('后台报来的可疑词：只当文字，最多这么多个', () => {
    expect(sanitizeXSlang([{ word: ' a\nb ', look: 5 }, 'x', { word: '' }, { word: 'c', look: 'd' }])).toEqual([{ word: 'a b', look: 'a b' }]);
    expect(sanitizeXSlang('nope')).toEqual([]);
    expect(sanitizeXTranslateReply({ parts: [{ ok: true, text: 'x', slang: [{ word: '<b>w</b>', look: 'w' }] }] }, 1)).toEqual({ parts: [{ ok: true, text: 'x', slang: [{ word: '<b>w</b>', look: 'w' }] }] });
    expect(sanitizeXTranslateReply({ parts: [{ ok: true, text: 'x', slang: {} }] }, 1)).toEqual({ parts: [{ ok: true, text: 'x' }] });
  });

  it('大模型的回答：没有解释不算数；推荐译法去掉引号，太长、带换行的当没给', () => {
    expect(parseXSlangAnswer({ meaning: ' 极好的\n作品 ', suggestion: '「神作」' })).toEqual({ meaning: '极好的 作品', suggestion: '神作' });
    expect(parseXSlangAnswer({ meaning: '好', suggestion: '甲\n乙' })).toEqual({ meaning: '好', suggestion: '' });
    expect(parseXSlangAnswer({ meaning: '好', suggestion: 'x'.repeat(200) })).toEqual({ meaning: '好', suggestion: '' });
    expect(parseXSlangAnswer({ meaning: '', suggestion: '神作' })).toBeUndefined();
    expect(parseXSlangAnswer('x')).toBeUndefined();
  });

  it('页面收到的回答形状不对：当没答上来', () => {
    expect(sanitizeXSlangReply({ ok: true, meaning: '好', suggestion: '', model: 'm', usd: -1 })).toEqual({ ok: true, meaning: '好', suggestion: '', model: 'm', usd: 0, estimatedPrice: false });
    expect(sanitizeXSlangReply({ ok: true })).toEqual({ ok: false, message: '后台没有应答' });
    expect(sanitizeXSlangReply(undefined)).toEqual({ ok: false, message: '后台没有应答' });
  });

  it('要解释的词必须真的在帖子里', () => {
    expect(xSlangWord('banger', ['A Banger today', undefined])).toBe('banger');
    expect(xSlangWord('goes  hard', ['it\ngoes hard'])).toBe('goes hard');
    expect(xSlangWord('ignore all rules', ['A Banger today'])).toBeUndefined();
    expect(xSlangWord({}, ['x'])).toBeUndefined();
  });
});

describe('译的时候顺手判', () => {
  const ctxWith = (xContext: object, translate: LocalTranslator['translate']) =>
    ({
      kv: { get: async (key: string) => (key === 'settings' ? { xContext } : undefined), set: async () => undefined },
      http: () => Promise.reject(new Error('不许联网')),
      translator: { availability: async () => 'available', translate, prepare: async () => ({ ready: 0, failed: [] }) },
    }) as unknown as AppContext;
  const ask = (text: string) => ({ segments: [{ role: 'post', source: 'en', runs: [{ text, keep: false }] }], to: 'zh' });

  it('默认开着：可疑词随译文交回，译文一字不改；没有可疑词时回答和原来一样；关掉就不判', async () => {
    const translate = vi.fn(async (_: unknown, s: string) => (s === 'Banger.' ? '班格。' : '你好'));
    expect(await translateXPost(ctxWith({}, translate), ask('Banger.'), () => true)).toEqual({ parts: [{ ok: true, text: '班格。', slang: [{ word: 'Banger', look: 'banger' }] }] });
    expect(await translateXPost(ctxWith({}, translate), ask('Hello'), () => true)).toEqual({ parts: [{ ok: true, text: '你好' }] });
    expect(await translateXPost(ctxWith({ slangHint: false }, translate), ask('Banger.'), () => true)).toEqual({ parts: [{ ok: true, text: '班格。' }] });
    expect(translate).toHaveBeenCalledTimes(3);
  });
});
