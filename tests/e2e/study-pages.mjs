// @ts-check
// 英文视频学习包（DECISIONS §164）的测试素材：一个约 4000 词的"英文访谈"（人工英文、自动英文、中文三种字幕），和假大模型的两种回答。
import { createHash } from 'node:crypto';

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

/** 一份做完的学习包：跨浏览器同步的测试直接放进存储（DECISIONS §165） */
export const studyPackSample = () => ({
  v: 1,
  videoId: STUDY_VIDEO.id,
  title: STUDY_VIDEO.title,
  channel: STUDY_VIDEO.author,
  durationSec: STUDY_VIDEO.seconds,
  source: { kind: 'manual', label: 'English', words: 40 },
  punctuated: true,
  createdAt: 1_767_200_000_000,
  updatedAt: 1_767_200_100_000,
  provider: 'anthropic',
  model: 'claude-haiku-5-5',
  usd: 0.09,
  calls: 2,
  outline: { gist: '同步过来的主旨。', points: [{ claim: '同步过来的观点', support: '理由', t: 1.6 }], speakers: [], chapters: [{ t: 0, end: STUDY_VIDEO.seconds, en: 'Synced chapter', zh: '同步过来的一章', gist: '主旨', ask: 'Why?', askZh: '为什么？' }] },
  chunks: [{ ch: 0, t: 0, end: STUDY_VIDEO.seconds, words: 40, quota: 1, from: 0, to: 40, state: 'ok', sents: [0, 1].map((i) => ({ t: i * 1.6, end: i * 1.6 + 1.5, en: line(i), zh: `同步过来的译文 ${i + 1}` })), terms: [{ term: 'profound', said: 'profound', ipa: '/prəˈfaʊnd/', pos: 'adj.', level: 'C1', gloss: '深刻的', t: 0, s: 0 }] }],
});

/**
 * 一大批学习包（DECISIONS §167）：前 done 个做完了，其余做到一半。每份两百多 KB，和真的一小时访谈差不多大
 * @param {number} done @param {number} half
 */
export function manyPacks(done, half) {
  const at = 1_767_000_000_000;
  const sents = Array.from({ length: 700 }, (_, i) => ({ t: i * 5, end: i * 5 + 4, en: `${line(i)} ${line(i + 1)}`, zh: '同一句话的译文，写长一点，和真的差不多。' }));
  /** @type {Record<string, unknown>} */
  const packs = {};
  /** @type {Record<string, number>} */
  const index = {};
  for (let i = 0; i < done + half; i++) {
    const videoId = `many${String(i).padStart(7, '0')}`;
    const sample = studyPackSample();
    const chunk = { ...sample.chunks[0], sents };
    packs[`studyPack:${videoId}`] = { ...sample, videoId, title: `Many packs, number ${i}`, channel: i % 2 ? 'Odd Channel' : 'Even Channel', durationSec: 3600 + i, createdAt: at - i * 60_000, updatedAt: at - i * 60_000, chunks: i < done ? [chunk] : [chunk, { ...sample.chunks[0], state: 'todo', sents: undefined, terms: undefined }] };
    index[videoId] = at - i * 60_000;
  }
  return { packs, index };
}

/** 键排过序的 JSON（和 src/core/text.ts 的 canonicalJson 一样） @param {any} v @returns {string} */
const canonical = (v) => (Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v));
/** 这一份是哪一版（和 services/study-sync.ts 的 packRev 一样） */
export const studyPackRev = (/** @type {unknown} */ pack) => createHash('sha256').update(canonical(pack)).digest('hex').slice(0, 32);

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
