// @ts-check
// 英文视频学习包（DECISIONS §164）的测试素材：一个约 4000 词的"英文访谈"（人工英文、自动英文、中文三种字幕），和假大模型的两种回答。

/** 一句 20 个词、1.6 秒；编号让每一句都不一样 */
const SENTENCES = 200;
const line = (/** @type {number} */ i) => `Reason number ${i + 1} is that it's so hard to get across to people how profound this whole change really is.`;
/** @type {[number, number, string][]} */
const CUES = Array.from({ length: SENTENCES }, (_, i) => [i * 1.6, i * 1.6 + 1.5, line(i)]);

export const STUDY_VIDEO = {
  id: 'ccStudy0009',
  title: 'An interview with Zanny Minton Beddoes',
  author: 'The Mock Economist',
  seconds: 330,
  lang: 'en',
  // 像用户给的那个访谈：带自动配音，每种配音各有一条自动生成的字幕，阿拉伯语排在最前面；原声是 en-US.4
  audioTracks: ['ko.10', 'en-US.4', 'ar.10'],
  tracks: [
    { lang: 'ar', kind: /** @type {const} */ ('asr'), label: 'Arabic (auto-generated)', cues: /** @type {[number, number, string][]} */ ([[0.5, 3, 'لا']]) },
    { lang: 'en', kind: /** @type {const} */ ('asr'), label: 'English (auto-generated)', cues: /** @type {[number, number, string][]} */ ([[0.5, 3, 'should not be used']]) },
    { lang: 'zh-Hans', label: 'Chinese (Simplified)', cues: /** @type {[number, number, string][]} */ ([[0.5, 3, '不该用这一条']]) },
    { lang: 'en', label: 'English', cues: CUES },
  ],
  translationLangs: ['zh-Hans'],
};
/** 原话：界面上的英文必须和它一个词不差 */
export const STUDY_TEXT = CUES.map((c) => c[2]).join(' ');
export const STUDY_SENTENCES = SENTENCES;
/** 分三章、每章三段 */
export const STUDY_CHUNKS = 9;

/**
 * 假大模型的脾气。allow：还能马上答几次，用完就压着不答，调大了再放（"生成中"不靠掐时间，机器再慢也停在那一步）；
 * fail：字幕里含有这串字的那一段，交回对不上的东西
 */
export const studyPace = { allow: Infinity, fail: '' };
/** 轮到这一次可以答了才返回 */
export async function studyTurn() {
  while (studyPace.allow <= 0) await new Promise((r) => setTimeout(r, 50));
  studyPace.allow--;
}

/** 通读分章，或者一段双语；不是学习包的提示词返回 undefined */
export function studyAnswer(/** @type {string} */ system, /** @type {string} */ user) {
  if (!system.includes('英文视频学习助手')) return undefined;
  if (system.includes('通读以后给出')) {
    const lines = (user.split('字幕：\n')[1] ?? '').split('\n').length;
    const at = (/** @type {number} */ k) => 1 + Math.floor((lines * k) / 3);
    return {
      gist: '她反复说明为什么很难让人明白这场变化有多深刻。',
      points: [{ claim: '变化的分量很难说清', support: '她一条条列出理由。', line: 1 }],
      speakers: [
        { name: 'Zanny Minton Beddoes', role: '受访者' },
        { name: 'Invented Person', role: '标题和字幕里都没有这个人' },
      ],
      chapters: [0, 1, 2].map((k) => ({ line: at(k), titleEn: `Chapter title ${k + 1}`, titleZh: `第 ${k + 1} 章标题`, gist: '这一章的主旨。', askEn: `What is the point of part ${k + 1}?`, askZh: '这一章想说什么？' })),
    };
  }
  const text = /这一段：\n([\s\S]*?)\n\n下文/.exec(user)?.[1] ?? '';
  if (studyPace.fail && text.includes(studyPace.fail)) return { sentences: [{ en: 'Nothing like the captions at all.', zh: '和字幕对不上。', sp: '' }], terms: [] };
  const sents = text.split(/(?=Reason number)/).map((s) => s.trim());
  // 大模型改了大小写、把 it's 展开：界面上仍应是字幕的原话
  const sentences = sents.map((s, i) => ({ en: s.toLowerCase().replace("it's so", 'it is so'), zh: `理由在于很难让人明白这有多深刻。（${i + 1}）`, sp: i % 2 ? 's1?' : 's1' }));
  const n = /number (\d+)/.exec(text)?.[1] ?? '1';
  return {
    sentences,
    terms: [
      { term: 'get across to people', said: 'get across to people', s: 1, ipa: 'ɡɛt əˈkrɔs', pos: 'phr.', level: 'B2', zh: '让人理解、明白' },
      { term: 'profound', said: 'profound', s: 1, ipa: '/prəˈfaʊnd/', pos: 'adj.', level: 'C1', zh: '深刻的、影响深远的' },
      { term: `number ${n}`, said: `number ${n}`, s: 1, ipa: '', pos: 'n.', level: 'none', zh: '第几个' },
      { term: 'not in the captions', said: 'not in the captions', s: 1, ipa: '', pos: 'phr.', level: 'B1', zh: '编出来的' },
    ],
  };
}
