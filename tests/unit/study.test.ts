// 英文视频学习包（DECISIONS §164）的纯逻辑：认字幕来源、把字幕变成词、切段、核对大模型的回答、Markdown。
import { describe, expect, it } from 'vitest';
import { STUDY } from '../../src/config/defaults';
import { parseJson3, sanitizeTrackList, type CcCue } from '../../src/core/multi-captions';
import {
  alignWords,
  blockStarts,
  chapterTarget,
  firstGloss,
  isPunctuated,
  looksEnglish,
  markTerms,
  packTerms,
  parseChunk,
  parseOutline,
  planChunks,
  readPack,
  restore,
  sentenceAt,
  stamp,
  studyFit,
  studyMarkdown,
  studyProgress,
  studyTokens,
  studyTrack,
  vocabTarget,
  wordsOf,
  wordsText,
  type StudyPack,
  type StudyWord,
} from '../../src/core/study';

const list = (tracks: [string, '' | 'asr', string?][], videoId = 'abcdefghijk') =>
  sanitizeTrackList({ videoId, tracks: tracks.map(([lang, kind, name]) => ({ lang, kind, name: name ?? '', label: `${lang}${kind}`, vssId: '', translatable: true })), translationLangs: [], native: null })!;
/** 一秒两个词 */
const say = (text: string, t0 = 0): StudyWord[] => text.split(' ').map((w, i) => ({ w, t: t0 + i / 2 }));
const en = (words: readonly StudyWord[]) => words.map((w) => w.w).join(' ');

describe('字幕来源', () => {
  const fit = (l: ReturnType<typeof list>, videoLang?: string) => {
    const { track, original } = studyTrack(l, videoLang);
    const labels = [...new Set(l.tracks.map((t) => t.lang.split('-')[0]!))];
    return [studyFit({ ready: true, live: false, ...(original ? { original } : {}), ...(track ? { track: { kind: 'manual', label: '' } } : {}), labels }), track && `${track.lang}|${track.kind}|${track.name}`];
  };
  it('人工英文字幕优先于自动生成的；不带别名的优先', () => {
    expect(fit(list([['en', 'asr'], ['en', '', 'SDH'], ['en-GB', ''], ['zh-Hans', '']]))).toEqual(['ok', 'en-GB||']);
    expect(fit(list([['en', 'asr'], ['ko', '']]))).toEqual(['ok', 'en|asr|']);
  });
  it('原声不是英文：不支持，哪怕有人工英文翻译', () => {
    expect(fit(list([['ko', 'asr'], ['en', '']]))[0]).toBe('foreign');
    expect(fit(list([['ja', ''], ['en', '']]), 'ja')[0]).toBe('foreign');
  });
  it('看不出原声：只有英文字幕就算英文，还有别的语言时要你确认', () => {
    expect(fit(list([['en', '']]))[0]).toBe('ok');
    expect(fit(list([['en', ''], ['zh-Hans', '']]))[0]).toBe('unsure');
    expect(fit(list([['en', ''], ['zh-Hans', '']]), 'en-US')[0]).toBe('ok');
  });
  it('带自动配音的视频：每种配音都有一条自动生成的字幕，按播放器标的原声音轨认，不拿列表里第一条', () => {
    const dubbed = (audioTracks: unknown) =>
      sanitizeTrackList({ videoId: 'H43e72-2aAs', tracks: ['ar', 'bn', 'en', 'fr'].map((lang) => ({ lang, kind: 'asr', name: '', label: lang, vssId: '', translatable: true })), translationLangs: [], native: null, audioTracks })!;
    expect(fit(dubbed(['te.10', 'de-DE.10', 'en-US.4', 'ar.10']))).toEqual(['ok', 'en|asr|']);
    expect(fit(dubbed(['en-US.10', 'ko.4', 'ar.10']))[0]).toBe('foreign');
    // 没标的：问官方数据；还不知道就让你确认
    for (const bad of [undefined, 'x', [null, 4, 'en-US', '<b>.4']]) {
      expect(dubbed(bad)).not.toHaveProperty('audioLang');
      expect(fit(dubbed(bad))[0]).toBe('unsure');
      expect(fit(dubbed(bad), 'en')[0]).toBe('ok');
    }
  });
  it('没有英文字幕、没有任何字幕、直播、还没读到', () => {
    expect(fit(list([['zh-Hans', '']]))).toEqual(['none', undefined]);
    expect(fit(list([]))).toEqual(['none', undefined]);
    expect(studyFit({ ready: true, live: true, labels: [] })).toBe('live');
    expect(studyFit({ ready: false, live: false, labels: [] })).toBe('loading');
  });
  it('标题、频道、时长是页面给的，格式不对的丢掉', () => {
    const raw = { videoId: 'abcdefghijk', tracks: [], translationLangs: [], native: null };
    expect(sanitizeTrackList({ ...raw, details: { title: ' T ', author: 'A', lengthSec: 90, live: true } })!.details).toEqual({ title: 'T', author: 'A', lengthSec: 90, live: true });
    expect(sanitizeTrackList({ ...raw, details: { title: 5, author: null, lengthSec: NaN, live: 'yes' } })!.details).toEqual({ title: '', author: '', lengthSec: 0, live: false });
    expect(sanitizeTrackList(raw)).not.toHaveProperty('details');
  });
});

describe('字幕 → 带时间的词', () => {
  it('人工字幕按字数摊时间；拿掉声音说明，消音、说话人、换人记号留着', () => {
    const cues: CcCue[] = [
      { start: 0, end: 2, text: '[Music] ♪' },
      { start: 2, end: 4, text: '>> ZANNY MINTON: Well, it\n- was [ __ ] great (laughter)' },
      { start: 5, end: 6, text: '>> Question: why - now?' },
    ];
    const w = wordsOf(cues);
    expect(en(w)).toBe('Well, it was [ __ ] great Question: why - now?');
    expect(w[0]).toMatchObject({ label: 'ZANNY MINTON', turn: true });
    expect(w[2]).toMatchObject({ w: 'was', turn: true });
    const q = w.find((x) => x.w === 'Question:')!;
    expect(q.turn).toBe(true);
    expect(q.t).toBeCloseTo(5.13, 1);
    expect(w.every((x, i) => i === 0 || x.t >= w[i - 1]!.t)).toBe(true);
    expect(wordsText(w.slice(0, 3))).toBe('>> ZANNY MINTON: Well, it >> was');
  });
  it('行首的名字：反复出现才算说话人；只出现一两次的可能是原话，一个词都不拿掉', () => {
    const cue = (text: string, i: number): CcCue => ({ start: i, end: i + 1, text });
    expect(en(wordsOf(['the future of', 'AI: what it means'].map(cue)))).toBe('the future of AI: what it means');
    const w = wordsOf(['HOST: hi', 'GUEST: hello', 'HOST: so', 'HOST: why'].map(cue));
    expect(en(w)).toBe('hi GUEST: hello so why');
    expect(w[0]).toMatchObject({ label: 'HOST', turn: true });
  });
  it('自动字幕用逐词时间', () => {
    const cues = parseJson3({ events: [{ tStartMs: 1000, dDurationMs: 3000, segs: [{ utf8: 'i' }, { utf8: ' think', tOffsetMs: 500 }, { utf8: ' so', tOffsetMs: 1200 }] }] }, { asr: true });
    expect(wordsOf(cues)).toEqual([
      { w: 'i', t: 1 },
      { w: 'think', t: 1.5 },
      { w: 'so', t: 2.2 },
    ]);
  });
  it('像不像英文、有没有标点', () => {
    const eng = say(Array(20).fill('I think that the people who do this are really good at it').join(' '));
    expect(looksEnglish(eng)).toBe(true);
    for (const other of ['pero la verdad es que los niños no quieren comer porque están muy cansados hoy', 'das ist eigentlich nicht so einfach wie man denkt wenn man es selber macht', 'je pense que nous avons besoin de plus de temps pour comprendre cette question']) {
      expect(looksEnglish(say(Array(10).fill(other).join(' ')))).toBe(false);
    }
    expect(isPunctuated(eng)).toBe(false);
    expect(isPunctuated(say('We did it. Then Dr. Smith left the room and nobody said a word. Why?'))).toBe(true);
  });
});

describe('切块、切段', () => {
  const words = say(Array.from({ length: 300 }, (_, i) => `w${i}${i % 13 === 12 ? '.' : ''}`).join(' '));
  it('每一块从句子开头起，长短在范围里，合起来就是全部', () => {
    const s = blockStarts(words);
    expect(s[0]).toBe(0);
    s.forEach((from, i) => {
      if (from) expect(words[from - 1]!.w).toMatch(/\.$/);
      const n = (s[i + 1] ?? words.length) - from;
      expect(n).toBeLessThanOrEqual(STUDY.block.max);
      if (i < s.length - 1) expect(n).toBeGreaterThanOrEqual(STUDY.block.min);
    });
  });
  it('段不跨章、首尾相接；词汇名额加起来正好是总量', () => {
    const starts = Array.from({ length: 100 }, (_, i) => i * 40);
    const plan = planChunks(4000, starts, [0, 30, 33, 70], 47);
    expect(plan[0]!.from).toBe(0);
    expect(plan[plan.length - 1]!.to).toBe(4000);
    plan.forEach((c, i) => {
      if (i) expect(c.from).toBe(plan[i - 1]!.to);
      expect(c.to - c.from).toBeLessThanOrEqual(STUDY.chunkWords * 1.3);
    });
    expect(plan.map((c) => c.ch)).toEqual([0, 0, 0, 1, 2, 2, 2, 2, 3, 3, 3]);
    expect(plan.reduce((n, c) => n + c.quota, 0)).toBe(47);
  });
  it('词汇总量 30 到 50，短片更少；章数随时长走', () => {
    expect([600, 1800, 3600, 10_800].map((d) => vocabTarget(d, (d / 60) * 150))).toEqual([30, 38, 50, 50]);
    expect(vocabTarget(60, 150)).toBe(6);
    expect([120, 600, 2700, 9000].map(chapterTarget)).toEqual([1, 3, 9, 12]);
  });
  it('花费：全部；或者只算没做的', () => {
    const all = studyTokens(6000);
    expect(all.n).toBe(15);
    expect(all.chunks.output).toBeGreaterThan(6000 * 5);
    const rest = studyTokens(6000, { words: 800, chunks: 2, outline: false });
    expect(rest.outline).toEqual({ input: 0, output: 0 });
    expect(rest.n).toBe(2);
  });
});

describe('把大模型的断句对回字幕', () => {
  const words = say("i don't know why it's so hard to get across to people how profound that is um and we we have to act now");
  const opts = { punctuated: false, speakers: 2 };
  it('英文是字幕的词，标点和大小写用大模型的', () => {
    const { sents, matched } = restore(
      words,
      20,
      [
        { en: "I don't know why it's so hard to get across to people how profound that is.", zh: '我不知道为什么很难让人明白这有多深刻。', sp: 's1' },
        { en: 'Um, and we, we have to act now.', zh: '而我们必须现在行动。', sp: 's2?' },
      ],
      opts,
    );
    expect(matched).toBe(1);
    expect(sents.map((s) => s.en)).toEqual(["I don't know why it's so hard to get across to people how profound that is.", 'Um, and we, we have to act now.']);
    expect(sents[0]).toMatchObject({ t: 0, end: 8, sp: 0 });
    expect(sents[1]).toMatchObject({ t: 8, end: 20, sp: 1, maybe: true });
    expect(sents[0]).not.toHaveProperty('maybe');
  });
  it('大模型改了词、漏了词：界面上仍是原话', () => {
    const { sents } = restore(words, 20, [{ en: "I don't know why it is so difficult to get across to people how profound that is.", zh: '译文一', sp: '' }, { en: 'We have to act immediately.', zh: '译文二', sp: 's9' }], opts);
    expect(en(words).toLowerCase()).toBe(sents.map((s) => s.en.toLowerCase().replace(/[.,]/g, '')).join(' '));
    expect(sents[1]).not.toHaveProperty('sp');
  });
  it('漏掉一大截：原文单独成句、没有译文，不补造', () => {
    const { sents, matched } = restore(words, 20, [{ en: 'Um and we we have to act now.', zh: '我们必须行动。', sp: '' }], opts);
    expect(sents).toHaveLength(2);
    expect(sents[0]!.en).toBe("i don't know why it's so hard to get across to people how profound that is");
    expect(sents[0]).not.toHaveProperty('zh');
    expect(sents[1]!.zh).toBe('我们必须行动。');
    expect(matched).toBeLessThan(0.5);
  });
  it('编出来的句子不用；不是中文的"译文"当缺译文', () => {
    const { sents } = restore(words, 20, [{ en: 'Climate change is real and everybody agrees.', zh: '气候变化是真的。', sp: '' }, { en: "I don't know why it's so hard to get across to people how profound that is", zh: 'same in English', sp: '' }], opts);
    expect(sents.map((s) => s.zh)).toEqual([undefined, undefined]);
    expect(sents.some((s) => /climate/i.test(s.en))).toBe(false);
  });
  it('字幕自己有标点时一个符号都不改', () => {
    const src = say('Well, I KNOW — that’s it. OK?');
    const { sents } = restore(wordsOf([{ start: 0, end: 4, text: en(src) }]), 4, [{ en: "Well I know, that's it!", zh: '我知道。', sp: '' }, { en: 'Ok.', zh: '好吗？', sp: '' }], { punctuated: true, speakers: 0 });
    expect(sents.map((s) => s.en)).toEqual(['Well, I KNOW — that’s it.', 'OK?']);
  });
  it('重复的词按顺序对', () => {
    expect([...alignWords(['a', 'b', 'a', 'b', 'c'], ['a', 'b', 'x', 'c'])]).toEqual([0, 1, -1, 4]);
  });
});

describe('一段的回答', () => {
  const words = say("i don't know why it's so hard to get across to people how profound that is");
  const sentences = [{ en: "I don't know why it's so hard to get across to people how profound that is.", zh: '不知道为什么很难让人明白这有多深刻。', sp: '' }];
  const term = (over: object) => ({ term: 'profound', said: 'profound', s: 1, ipa: '/prəˈfaʊnd/', pos: 'adj.', level: 'C1', zh: '深刻的', ...over });
  const opts = { punctuated: false, speakers: 0, quota: 3, have: new Set<string>() };
  it('词汇要在原话里连着找得到；时间是说到它的那一刻', () => {
    const r = parseChunk({ sentences, terms: [term({}), term({ term: 'get across to people', said: 'get across to people', ipa: 'ɡɛt əˈkrɔs', pos: 'phr.', level: 'none', zh: '让人理解' }), term({ term: 'made up', said: 'made up' })] }, words, 10, opts)!;
    expect(r.terms).toEqual([
      { term: 'get across to people', said: 'get across to people', ipa: 'ɡɛt əˈkrɔs', pos: 'phr.', gloss: '让人理解', t: 4, s: 0 },
      { term: 'profound', said: 'profound', ipa: 'prəˈfaʊnd', pos: 'adj.', level: 'C1', gloss: '深刻的', t: 6.5, s: 0 },
    ]);
  });
  it('超过名额、已经收过、没有中文释义的不要', () => {
    expect(parseChunk({ sentences, terms: [term({}), term({ term: 'hard', said: 'hard' })] }, words, 10, { ...opts, quota: 1 })!.terms.map((t) => t.term)).toEqual(['profound']);
    expect(parseChunk({ sentences, terms: [term({ term: 'Profound' }), term({ term: 'hard', said: 'hard', zh: 'difficult' })] }, words, 10, { ...opts, have: new Set(['profound']) })!.terms).toEqual([]);
  });
  it('大半对不上：这份回答不用', () => {
    expect(parseChunk({ sentences: [{ en: 'Something else entirely.', zh: '别的。', sp: '' }], terms: [] }, words, 10, opts)).toBeUndefined();
    for (const bad of [null, 'x', {}, { sentences: 'no' }]) expect(parseChunk(bad, words, 10, opts)).toBeUndefined();
  });
});

describe('分章的回答', () => {
  const words = [...say('welcome to the show I am Zanny Minton Beddoes and this is a talk about trade'), ...say(Array(100).fill('so we go on and on about it').join(' '), 100)];
  const starts = blockStarts(words);
  const inp = { title: 'Trade wars | The Economist', channel: 'The Economist', words, starts, durationSec: 900 };
  const ch = (line: number, n: string) => ({ line, titleEn: n, titleZh: `${n}章`, gist: '讲', askEn: 'Why?', askZh: '为什么？' });
  it('章节按行号定时间，第一章从头开始，倒着走和出界的丢掉', () => {
    const o = parseOutline({ gist: '讲贸易', points: [{ claim: '主张', support: '例子', line: 3 }, { claim: '', support: 'x', line: 1 }], speakers: [], chapters: [ch(2, 'A'), ch(5, 'B'), ch(4, 'C'), ch(999, 'D'), ch(8, 'E')] }, inp)!;
    expect(o.chapters.map((c) => c.en)).toEqual(['A', 'B', 'E']);
    expect(o.chapterBlocks).toEqual([0, 4, 7]);
    expect(o.chapters[0]).toMatchObject({ t: 0, end: words[starts[4]!]!.t });
    expect(o.chapters[2]!.end).toBe(900);
    expect(o.points).toEqual([{ claim: '主张', support: '例子', t: words[starts[2]!]!.t }]);
  });
  it('说话人的名字在标题、频道、字幕里找不到：不收', () => {
    const o = parseOutline({ gist: '', points: [], speakers: [{ name: 'Zanny Minton Beddoes', role: '总编辑' }, { name: 'Elon Musk', role: '' }, { name: '主持人', role: '' }], chapters: [ch(1, 'A')] }, inp)!;
    expect(o.speakers).toEqual([{ name: 'Zanny Minton Beddoes', role: '总编辑' }]);
  });
  it('一章都没有：不能用', () => {
    for (const bad of [null, {}, { chapters: [] }, { chapters: [{ line: 1, titleEn: '', titleZh: '' }] }]) expect(parseOutline(bad, inp)).toBeUndefined();
  });
});

const pack = (): StudyPack => ({
  v: 1,
  videoId: 'H43e72-2aAs',
  title: 'A | B: talk?',
  channel: 'The *Economist*',
  durationSec: 3700,
  source: { kind: 'auto', label: 'English (auto-generated)', words: 900 },
  punctuated: false,
  createdAt: Date.parse('2026-12-31T00:00:00Z'),
  updatedAt: 1,
  provider: 'anthropic',
  model: 'some-model',
  usd: 0.01,
  calls: 3,
  outline: {
    gist: '主旨。',
    points: [{ claim: '主张', support: '依据', t: 65 }],
    speakers: [{ name: 'Zanny', role: '总编辑' }],
    chapters: [
      { t: 0, end: 60, en: 'A Horrendous Lie', zh: '可怕的谎言', gist: '讲谎言', ask: 'Why?', askZh: '为什么？' },
      { t: 60, end: 3700, en: 'Two', zh: '二', gist: '', ask: '', askZh: '' },
    ],
  },
  chunks: [
    {
      ch: 0, t: 0, end: 60, words: 300, quota: 2, state: 'ok', from: 0, to: 300,
      sents: [
        { t: 0, end: 5, en: 'He was instrumental in the cuts.', zh: '他起了关键作用。', sp: 0 },
        { t: 5, end: 9, en: 'to a certain degree', sp: 0, maybe: true },
      ],
      terms: [
        { term: 'instrumental', said: 'instrumental', ipa: 'ˌɪnstrəˈmɛntəl', pos: 'adj.', level: 'C1', gloss: '起关键作用的', t: 1, s: 0 },
        { term: 'to a certain degree', said: 'to a certain degree', ipa: '', pos: 'phr.', gloss: '在一定程度上', t: 5, s: 1 },
      ],
    },
    { ch: 1, t: 60, end: 3000, words: 300, quota: 1, state: 'ok', from: 300, to: 600, sents: [{ t: 61, end: 70, en: 'Instrumental again.', zh: '又来。' }], terms: [{ term: 'Instrumental', said: 'Instrumental', ipa: '', pos: 'adj.', gloss: '关键的', t: 61, s: 0 }] },
    { ch: 1, t: 3000, end: 3700, words: 300, quota: 1, state: 'failed', error: '超时', from: 600, to: 900 },
  ],
});

describe('学习包', () => {
  it('进度、跨段去重、缺译文的句数', () => {
    const p = pack();
    expect(studyProgress(p)).toEqual({ phase: 'partial', ok: 2, failed: 1, total: 3, terms: 2, gaps: 1 });
    expect(packTerms(p).map((t) => [t.term, t.chunk, t.sent.t])).toEqual([['instrumental', 0, 0], ['to a certain degree', 0, 5]]);
  });
  it('放到哪一句', () => {
    const p = pack();
    expect([0, 5, 59, 62, 3100].map((t) => sentenceAt(p, t))).toEqual([[0, 0], [0, 1], [0, 1], [1, 0], [2, -1]]);
  });
  it('存储里版本不对、不是这个视频的当没有', () => {
    expect(readPack(pack(), 'H43e72-2aAs')).not.toBeNull();
    expect(readPack(pack(), 'other')).toBeNull();
    for (const bad of [undefined, null, 5, { v: 2, videoId: 'x', chunks: [], source: {} }, { v: 1, videoId: 'x' }]) expect(readPack(bad, 'x')).toBeNull();
  });
  it('高亮：整词、不分大小写、不带标点、不重叠', () => {
    expect(markTerms('“Profound,” he said; get across to people.', ['get across to people', 'profound', 'across', 'found'])).toEqual([
      { text: '“' },
      { text: 'Profound', term: 1 },
      { text: ',” he said; ' },
      { text: 'get across to people', term: 0 },
      { text: '.' },
    ]);
  });
  it('存术语时先填第一个说法', () => {
    expect(['左右、影响', '深刻的', '（正式）起作用；促成', '让步(妥协)'].map(firstGloss)).toEqual(['左右', '深刻的', '（正式）起作用；促成', '让步']);
  });
  it('时间写法', () => {
    expect([0, 65.9, 3600, 36_061].map(stamp)).toEqual(['0:00', '1:05', '1:00:00', '10:01:01']);
  });
  it('Markdown：能点回原片；没做成、缺译文照实写；特殊字符转义', () => {
    const { filename, text } = studyMarkdown(pack(), Date.parse('2027-01-01T00:00:00Z'));
    expect(filename).toBe('A B talk 学习包.md');
    expect(text).toContain('# A \\| B: talk?');
    expect(text).toContain('The \\*Economist\\*');
    expect(text).toContain('YouTube 自动生成的英文字幕');
    expect(text).toContain('### 1. A Horrendous Lie / 可怕的谎言');
    expect(text).toContain('[1:05](https://www.youtube.com/watch?v=H43e72-2aAs&t=65s)');
    expect(text).toContain('**Zanny：** He was instrumental in the cuts.');
    expect(text).toContain('**Zanny（？）：** to a certain degree  \n*（缺译文）*');
    expect(text).toContain('*50:00 – 1:01:40：没做成（超时）*');
    expect(text).toContain('3 段里做好了 2 段');
    expect(text).toContain('| instrumental | /ˌɪnstrəˈmɛntəl/ | adj. | C1 | 起关键作用的 | He was instrumental in the cuts. | [0:01]');
    expect(text).toContain('生成或估计');
  });
});
