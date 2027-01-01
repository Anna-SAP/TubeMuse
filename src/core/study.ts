// 英文视频学习包（2026-12-31 新增，用户要求，见 DECISIONS §164）的纯逻辑：认字幕来源、把字幕变成带时间的词、切块切段、
// 核对大模型交回来的分章 / 断句 / 译文 / 词汇、把整包拼成 Markdown。不碰页面、不碰存储、不调大模型。
//
// 两条底线都守在这里：
// 1. 英文是字幕里的原词。大模型只管断句、标点、大小写；它交回来的英文逐词对回字幕，对不上的词一律用字幕的，
//    整句对不上的不用它的译文（restore）。
// 2. 缺的就是缺的。没译到的原文单独成句、没有 zh，界面写"缺译文"，不补造。

import { STUDY } from '../config/defaults';
import { langMatchKey, type CcCue, type CcTrack, type CcTrackList } from './multi-captions';
import { clip } from './text';

// ── 当前视频与字幕来源 ──

/** 字幕脚本对侧边栏"现在是哪个视频、有什么字幕、放到哪了"的回答（MULTICC_MSG.studyState） */
export interface StudyPage {
  videoId: string | null;
  title: string;
  channel: string;
  durationSec: number;
  /** 正在直播：还没有整条字幕 */
  live: boolean;
  /** 播放器的字幕轨列表读到了没有 */
  ready: boolean;
  /** 原声是什么语言（看得出来时） */
  original?: string;
  /** 会用哪条英文字幕；没有时为空 */
  track?: { kind: 'manual' | 'auto'; label: string };
  /** 这个视频有哪些语言的字幕（一种语言一个名字） */
  labels: string[];
  t: number;
  playing: boolean;
  ad: boolean;
}

/** 字幕脚本对"取这个视频的英文字幕"的回复 */
export type StudyCaptionReply = { videoId: string; ok: true; kind: 'manual' | 'auto'; label: string; cues: CcCue[] } | { videoId: string; ok: false; problem: string };

/** 这个视频能不能做：ok = 有英文字幕；unsure = 有英文字幕，但看不出原声是不是英文 */
export type StudyFit = 'loading' | 'live' | 'foreign' | 'none' | 'unsure' | 'ok';

export function studyFit(p: Pick<StudyPage, 'ready' | 'live' | 'original' | 'track' | 'labels'>): StudyFit {
  if (p.live) return 'live';
  if (!p.ready) return 'loading';
  if (p.original && langMatchKey(p.original) !== 'en') return 'foreign';
  if (!p.track) return 'none';
  return p.original || p.labels.length <= 1 ? 'ok' : 'unsure';
}

/**
 * 原声是什么语言。带自动配音的视频，每种配音都有一条"自动生成"的字幕，列表里第一条不一定是原声：
 * 先看播放器标的原声音轨；没有时，只有一种语言有自动生成的字幕才算数；再不行用官方数据里的音频语言。都不知道就不猜。
 */
export function studyOriginal(list: CcTrackList, videoLang?: string): string | undefined {
  if (list.audioLang) return list.audioLang;
  const asr = [...new Set(list.tracks.filter((t) => t.kind === 'asr').map((t) => langMatchKey(t.lang)))];
  return asr.length === 1 ? asr[0] : videoLang && /^[A-Za-z]{2,3}(-|$)/.test(videoLang) ? videoLang : undefined;
}

/** 用哪条英文字幕：人工字幕优先（不带别名的先），没有才用 YouTube 自动生成的。不用 YouTube 的自动翻译：那不是原话 */
export function studyTrack(list: CcTrackList, videoLang?: string): { track?: CcTrack; original?: string } {
  const en = list.tracks.filter((t) => langMatchKey(t.lang) === 'en');
  const track = en.find((t) => t.kind === '' && !t.name) ?? en.find((t) => t.kind === '') ?? en[0];
  const original = studyOriginal(list, videoLang);
  return { ...(track ? { track } : {}), ...(original ? { original } : {}) };
}

// ── 词 ──

export interface StudyWord {
  /** 字幕里的样子（带标点） */
  w: string;
  /** 几秒说到 */
  t: number;
  /** 换了一个人说（字幕里的 >>、行首的 -） */
  turn?: true;
  /** 字幕自己写着的说话人（ZANNY: …） */
  label?: string;
}

/** 行首全大写、带冒号的说话人名字；第一组是前面的换人记号 */
const LABEL = /^[ \t]*(>>+|[-–—])?[ \t]*([A-Z][A-Z.'’\- ]{1,40}):(?=\s|$)/gm;
const SOUND = /[（(]\s*(?:applause|laughter|laughs?|laughing|chuckles?|music|cheering|cheers|sighs?|inaudible|crosstalk|silence)[^()（）]{0,20}[)）]/gi;
/** 两个词算不算同一个：不看大小写、标点、撇号 */
export const wordKey = (s: string): string =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');

/** 一句字幕里第 i 个字符是几秒说到的：自动字幕逐词带时间；人工字幕只有整句的起止，按字数摊开 */
function timed(cue: CcCue): { text: string; at: (i: number) => number } {
  if (cue.words?.length) {
    const marks: [number, number][] = [];
    let text = '';
    for (const w of cue.words) {
      marks.push([text.length, cue.start + w.at]);
      text += w.text;
    }
    return { text, at: (i) => marks.reduce((t, [from, at]) => (from <= i ? at : t), cue.start) };
  }
  const span = Math.max(0, cue.end - cue.start);
  return { text: cue.text, at: (i) => cue.start + (span * i) / Math.max(1, cue.text.length) };
}

const blank = (text: string, re: RegExp): string => text.replace(re, (m) => ' '.repeat(m.length));

/**
 * 字幕 → 一个个带时间的词。只拿掉不是人说的话：[Music]、(Applause)、♪，行首的说话人名字和换人记号记在词上。
 * 消音处的 [ __ ] 是原话的一部分，留着。
 */
export function wordsOf(cues: readonly CcCue[]): StudyWord[] {
  const out: StudyWord[] = [];
  const seen = new Map<string, number>();
  for (const cue of cues) for (const m of cue.text.matchAll(LABEL)) seen.set(m[2]!, (seen.get(m[2]!) ?? 0) + 1);
  for (const cue of cues) {
    const { text: raw, at } = timed(cue);
    let text = raw.replace(/\[\s*__\s*\]/g, (m) => `${' '.repeat(m.length - 2)}__`);
    text = blank(blank(text, /\[[^\]]*\]|[♪♫]/g), SOUND);
    let turn = false;
    let label: string | undefined;
    for (const line of text.matchAll(/[^\n]+/g)) {
      // 行首的 "ZANNY MINTON BEDDOES:"：只认全大写、前面有换人记号或者反复出现的；别的（"AI: what it means"）可能是原话，留着
      const label0 = [...line[0].matchAll(LABEL)][0];
      const head = label0 && (label0[1] || seen.get(label0[2]!)! >= 3) ? label0 : undefined;
      const from = head ? head[0].length : 0;
      if (head) [label, turn] = [head[2]!.trim(), true];
      const dash = !head && /^\s*[-–—]\s*(?=\S)/.exec(line[0]);
      if (dash) turn = true;
      const skip = dash ? dash[0].length : from;
      for (const m of line[0].slice(skip).matchAll(/\S+/g)) {
        const i = line.index + skip + m.index;
        if (/^(?:>>+|&gt;&gt;)$/.test(m[0])) {
          turn = true;
          continue;
        }
        const w = m[0].replace(/^>>+/, () => ((turn = true), ''));
        if (!w) continue;
        // 单独的破折号之类跟在前一个词后面，不算词
        if (!wordKey(w) && w !== '__') {
          const prev = out[out.length - 1];
          if (prev) prev.w += ` ${w}`;
          continue;
        }
        const t = Math.round(Math.max(at(i), out[out.length - 1]?.t ?? 0) * 100) / 100;
        out.push({ w: w === '__' ? '[ __ ]' : w, t, ...(turn ? { turn: true as const } : {}), ...(label ? { label } : {}) });
        turn = false;
        label = undefined;
      }
    }
  }
  return out;
}

/** 一串词写给大模型看：换人处带 >>，字幕自己写着的说话人照写 */
export const wordsText = (words: readonly StudyWord[]): string => words.map((w) => `${w.turn ? '>> ' : ''}${w.label ? `${w.label}: ` : ''}${w.w}`).join(' ');

const COMMON = new Set('the be to of and a in that have i it for not on with he as you do at this but his by from they we say her she or an will my one all would there their what so up out if about who get which go me is are was were been has had can just like know think really going yeah okay its im dont thats youre'.split(' '));
/** 前面几百个词像不像英文。发给大模型之前的最后一道：字幕轨标错了语言时不白花钱 */
export function looksEnglish(words: readonly StudyWord[]): boolean {
  const head = words.slice(0, 600);
  if (head.length < 20) return true;
  return head.filter((w) => COMMON.has(wordKey(w.w))).length / head.length >= STUDY.englishRatio;
}

const ABBR = /^(?:mr|mrs|ms|dr|prof|st|vs|etc|eg|ie|us|uk|no|jr|sr|[a-z])\.$/i;
export const endsSentence = (w: string): boolean => /[.?!…]["'”’)\]]*$/.test(w) && !ABBR.test(w);
/** 字幕自己有没有标点：有的照原样用，没有的（多数自动字幕）才用大模型加的标点和大小写 */
export const isPunctuated = (words: readonly StudyWord[]): boolean => words.filter((w) => endsSentence(w.w)).length * 45 >= words.length;

// ── 切块、切段 ──

const STARTERS = new Set(['so', 'and', 'but', 'well', 'now', 'okay', 'yeah', 'yes', 'no', 'because', 'then', 'i', 'we', 'you', 'what', 'how', 'why', 'the', 'if', 'when']);

/** 在第 i 个词后面断开有多合适：换人、句末标点最好，其次是停顿 */
function cutScore(words: readonly StudyWord[], i: number): number {
  const [a, b] = [words[i]!, words[i + 1]];
  if (!b) return 99;
  const pause = Math.max(0, b.t - a.t - 0.12 - a.w.length * 0.055);
  return (b.turn ? 12 : 0) + (endsSentence(a.w) ? 10 : /[,;:—]$/.test(a.w) ? 2 : 0) + Math.min(6, pause * 5) + (STARTERS.has(wordKey(b.w)) ? 1 : 0);
}

/** 把词切成一小块一小块，返回每一块从第几个词开始。断在最像句子边界的地方：章节和段都只从块的开头起，不会把一句话劈开 */
export function blockStarts(words: readonly StudyWord[]): number[] {
  const { target, min, max } = STUDY.block;
  const out: number[] = [];
  for (let i = 0; i < words.length; ) {
    out.push(i);
    if (words.length - i <= max) break;
    let best = i + target - 1;
    let score = -Infinity;
    for (let j = i + min - 1; j < i + max && j < words.length; j++) {
      const s = cutScore(words, j) - Math.abs(j - i + 1 - target) * 0.06;
      if (s > score) [best, score] = [j, s];
    }
    i = best + 1;
  }
  return out;
}

/** 大约分几章（写进提示词） */
export const chapterTarget = (durationSec: number): number => Math.min(12, Math.max(durationSec < 240 ? 1 : 3, Math.round(durationSec / 60 / STUDY.chapterMin)));

/** 词汇总量：随时长涨，封顶 50；很短的片子按词数封顶 */
export function vocabTarget(durationSec: number, words: number): number {
  const { base, perMin, max, wordsPer } = STUDY.vocab;
  return Math.max(3, Math.min(max, Math.round(base + (perMin * durationSec) / 60), Math.ceil(words / wordsPer)));
}

/**
 * 按章切成段：一段不跨章，只在块的边界上切，每段约 chunkWords 个词。词汇名额按词数摊到各段，加起来正好是总量。
 * starts：每一块从第几个词开始；chapters：每一章从第几块开始
 */
export function planChunks(wordCount: number, starts: readonly number[], chapters: readonly number[], vocab: number): { ch: number; from: number; to: number; quota: number }[] {
  const at = (b: number) => starts[b] ?? wordCount;
  const out: { ch: number; from: number; to: number; quota: number }[] = [];
  chapters.forEach((b0, ch) => {
    const b1 = chapters[ch + 1] ?? starts.length;
    const total = at(b1) - at(b0);
    const n = Math.max(1, Math.ceil(total / (STUDY.chunkWords * 1.15)));
    let b = b0;
    for (let k = 1; k <= n && b < b1; k++) {
      const goal = at(b0) + (total * k) / n;
      let e = b + 1;
      while (e < b1 && (k === n || at(e + 1) - goal < goal - at(e))) e++;
      out.push({ ch, from: at(b), to: at(e), quota: 0 });
      b = e;
    }
  });
  let given = 0;
  for (const c of out) {
    const due = Math.round((vocab * c.to) / Math.max(1, wordCount));
    c.quota = due - given;
    given = due;
  }
  return out;
}

// ── 学习包 ──

export const STUDY_LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] as const;
export type StudyLevel = (typeof STUDY_LEVELS)[number];

export interface StudySource {
  /** manual 人工英文字幕；auto YouTube 自动生成的；local 本机的自动字幕（语音识别）转写 */
  kind: 'manual' | 'auto' | 'local';
  label: string;
  words: number;
  /** 本机转写：转写到了第几秒，盖住了全片的几成 */
  upTo?: number;
  coverage?: number;
}

export interface StudySpeaker {
  name: string;
  role: string;
}
export interface StudyPoint {
  claim: string;
  support: string;
  t: number;
}
export interface StudyChapter {
  t: number;
  end: number;
  en: string;
  zh: string;
  gist: string;
  /** 复述问题：英文问、中文对照 */
  ask: string;
  askZh: string;
}
export interface StudySentence {
  t: number;
  end: number;
  en: string;
  /** 没有 = 缺译文 */
  zh?: string;
  /** 说话人：speakers 里的第几个 */
  sp?: number;
  /** 说话人拿不准 */
  maybe?: true;
}
export interface StudyTerm {
  /** 词典里的写法 */
  term: string;
  /** 原句里的写法（高亮用） */
  said: string;
  ipa: string;
  pos: string;
  level?: StudyLevel;
  gloss: string;
  t: number;
  /** 出自这一段的第几句 */
  s: number;
}
export interface StudyChunk {
  ch: number;
  t: number;
  end: number;
  words: number;
  quota: number;
  state: 'todo' | 'ok' | 'failed';
  error?: string;
  /** 在 src 里的范围；做完的段不再需要 */
  from: number;
  to: number;
  sents?: StudySentence[];
  terms?: StudyTerm[];
}

export interface StudyPack {
  v: 1;
  videoId: string;
  title: string;
  channel: string;
  durationSec: number;
  source: StudySource;
  /** 字幕自己有标点：英文照字幕原样，不用大模型的标点 */
  punctuated: boolean;
  createdAt: number;
  updatedAt: number;
  provider: 'anthropic' | 'openai';
  model: string;
  usd: number;
  estimatedPrice?: true;
  calls: number;
  outline?: { gist: string; points: StudyPoint[]; speakers: StudySpeaker[]; chapters: StudyChapter[] };
  chunks: StudyChunk[];
  /** 字幕原词：还没做完的段要用（续跑不用再取一次字幕）。全部做完就删掉 */
  src?: StudyWord[];
  /** 重新生成时留着的上一份：新的做完才丢掉，没做完可以换回来 */
  prev?: StudyPack;
}

export interface StudyProgress {
  /** outline 还没分章；partial 分好章、还有段没做成；done 全做完 */
  phase: 'outline' | 'partial' | 'done';
  ok: number;
  failed: number;
  total: number;
  terms: number;
  /** 做完的段里缺译文的句子 */
  gaps: number;
}

export function studyProgress(p: StudyPack): StudyProgress {
  const ok = p.chunks.filter((c) => c.state === 'ok').length;
  return {
    phase: !p.outline ? 'outline' : ok === p.chunks.length ? 'done' : 'partial',
    ok,
    failed: p.chunks.filter((c) => c.state === 'failed').length,
    total: p.chunks.length,
    terms: packTerms(p).length,
    gaps: p.chunks.reduce((n, c) => n + chunkGaps(c), 0),
  };
}

export const chunkGaps = (c: StudyChunk): number => (c.sents ?? []).filter((s) => !s.zh).length;

// ── 目录（哪些视频有学习包）与跨浏览器同步 ──

/**
 * 目录里的一条。包本身按视频分键存放；目录里只记做完的那一份是哪一版、叫什么，同步靠它认新旧（DECISIONS §165）。
 * 没做完的没有 rev：只在本机，不同步。
 */
export interface StudyEntry {
  /** 最近一次在这个浏览器里动它的时间（只在本机） */
  at: number;
  /** 做完的那一份的版本：内容的摘要。内容一样版本就一样，换一份就是另一个版本 */
  rev?: string;
  title?: string;
  channel?: string;
  createdAt?: number;
  model?: string;
  terms?: number;
  /** 本机现在存着的是哪一版（只在本机）：和 rev 不一样 = 内容还没下载到 */
  here?: string;
  /** 别的浏览器删了它，本机的内容还没收走（只在本机） */
  gone?: true;
}
export type StudyIndex = Record<string, StudyEntry>;
export type StudyDone = Required<Pick<StudyEntry, 'rev' | 'title' | 'channel' | 'createdAt' | 'model' | 'terms'>>;

const isRev = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);

/** 存储里的、云端来的都过这一道。0.1.0.148 的目录只有一个时间（数字），照样认 */
export function sanitizeStudyIndex(raw: unknown): StudyIndex {
  const out: StudyIndex = {};
  for (const [id, v] of Object.entries(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {})) {
    if (!/^[\w-]{1,32}$/.test(id) || id === '__proto__') continue;
    const e = (typeof v === 'number' ? { at: v } : v) as Partial<StudyEntry> | null;
    if (!e || typeof e !== 'object' || typeof e.at !== 'number' || !Number.isFinite(e.at)) continue;
    out[id] = {
      at: e.at,
      ...(isRev(e.rev) ? { rev: e.rev, title: str(e.title, L.title), channel: str(e.channel, L.name), createdAt: count(e.createdAt), model: str(e.model, L.name), terms: count(e.terms) } : {}),
      ...(isRev(e.here) ? { here: e.here } : {}),
      ...(e.gone === true ? { gone: true as const } : {}),
    };
  }
  return out;
}
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

/** 做完的那一份（不带续跑用的字幕原词和留着的上一份）。正在重新生成、还没做完时是留着的上一份；一份都没做完过时 undefined */
export function finishedPack(p: StudyPack | null | undefined): StudyPack | undefined {
  const done = [p, p?.prev].find((x) => x && x.chunks.length > 0 && studyProgress(x).phase === 'done');
  if (!done) return undefined;
  const { src: _src, prev: _prev, ...pack } = done;
  return pack;
}

/** 存储里读出来的：版本不对、缺关键字段的当没有 */
export function readPack(raw: unknown, videoId: string): StudyPack | null {
  const p = raw as StudyPack | null | undefined;
  if (!p || typeof p !== 'object' || p.v !== 1 || p.videoId !== videoId || !Array.isArray(p.chunks) || !p.source) return null;
  return p;
}

// ── 核对大模型的回答 ──

const str = (v: unknown, max: number): string => (typeof v === 'string' ? clip(v.replace(/\s+/g, ' ').trim(), max) : '');
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []) as Record<string, unknown>[];
const L = STUDY.limits;

/** 名字里的每个词（两个字母以上）都在标题、频道名、字幕里出现过，才算有依据 */
function knownName(name: string, haystack: ReadonlySet<string>): boolean {
  const parts = name.split(/[\s·]+/).map(wordKey).filter((x) => x.length > 1);
  return parts.length > 0 && parts.every((x) => haystack.has(x));
}

export interface OutlineInput {
  title: string;
  channel: string;
  words: readonly StudyWord[];
  starts: readonly number[];
  durationSec: number;
}

/**
 * 通读分章的回答 → 主旨、观点、说话人、章节。章节按它给的行号定时间：不在范围里的、没往后走的丢掉，第一章一定从头开始。
 * 说话人的名字要在标题、频道名或字幕里找得到，找不到的不收。一章都认不出来时返回 undefined。
 */
export function parseOutline(raw: unknown, inp: OutlineInput): (NonNullable<StudyPack['outline']> & { chapterBlocks: number[] }) | undefined {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const { words, starts } = inp;
  const last = starts.length - 1;
  const timeOf = (b: number) => words[starts[b]!]!.t;
  const line = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v - 1 <= last ? v - 1 : undefined);
  const chapterBlocks: number[] = [];
  const chapters: StudyChapter[] = [];
  for (const c of arr(r.chapters)) {
    const first = chapters.length === 0;
    const b = first ? 0 : line(c.line);
    const [en, zh] = [str(c.titleEn, L.chapterTitle), str(c.titleZh, L.chapterTitle)];
    if (b === undefined || (!first && b <= chapterBlocks[chapterBlocks.length - 1]!) || !(en || zh) || chapters.length >= STUDY.maxChapters) continue;
    chapterBlocks.push(b);
    chapters.push({ t: first ? 0 : timeOf(b), end: 0, en, zh, gist: str(c.gist, L.gist), ask: str(c.askEn, L.question), askZh: str(c.askZh, L.question) });
  }
  if (!chapters.length) return undefined;
  const end = Math.max(inp.durationSec, words[words.length - 1]!.t);
  chapters.forEach((c, i) => (c.end = chapters[i + 1]?.t ?? end));
  const seen = new Set([inp.title, inp.channel].flatMap((s) => s.split(/[\s·|｜,，:：]+/)).map(wordKey));
  for (const w of words) {
    seen.add(wordKey(w.w));
    seen.add(wordKey(w.w.replace(/['’]s\W*$/, '')));
    for (const x of (w.label ?? '').split(/\s+/)) seen.add(wordKey(x));
  }
  const speakers = arr(r.speakers)
    .map((s) => ({ name: str(s.name, L.name), role: str(s.role, L.role) }))
    .filter((s) => s.name && knownName(s.name, seen))
    .slice(0, L.speakers);
  const points = arr(r.points)
    .map((p) => ({ claim: str(p.claim, L.point), support: str(p.support, L.point), t: timeOf(line(p.line) ?? 0) }))
    .filter((p) => p.claim)
    .slice(0, L.points);
  return { gist: str(r.gist, L.gist), points, speakers, chapters, chapterBlocks };
}

/** 两串词的最长公共子序列：b 的每个词对上 a 的第几个，没对上是 -1。对得上的尽量连在一起 */
export function alignWords(a: readonly string[], b: readonly string[]): Int32Array {
  const [n, m] = [a.length, b.length];
  const W = m + 1;
  const dp = new Uint16Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * W + j] = a[i] === b[j] ? dp[(i + 1) * W + j + 1]! + 1 : Math.max(dp[(i + 1) * W + j]!, dp[i * W + j + 1]!);
    }
  }
  const out = new Int32Array(m).fill(-1);
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[i] === b[j]) out[j++] = i++;
    else if (dp[(i + 1) * W + j]! >= dp[i * W + j + 1]!) i++;
    else j++;
  }
  return out;
}

interface Token {
  w: string;
  key: string;
}
/** 大模型写的一句英文 → 词；单独的破折号跟在前一个词后面，换人记号和消音记号不算 */
function tokens(text: string): Token[] {
  const out: Token[] = [];
  for (const w of text.replace(/\[\s*__\s*\]|>>+/g, ' ').split(/\s+/)) {
    const key = wordKey(w);
    if (key) out.push({ w, key });
    else if (w && out.length) out[out.length - 1]!.w += ` ${w}`;
  }
  return out;
}

const CJK = /\p{Script=Han}/u;

export interface RestoredSentence extends StudySentence {
  /** 在这一段词里的范围 [from, to) */
  from: number;
  to: number;
}

/**
 * 把大模型断好的句子对回字幕原词。英文永远从字幕来：对上的词用它的标点和大小写（字幕自己有标点时连这个也不用），对不上的词用字幕的样子。
 * 一句里对上的不到 minMatch，或者散得太开，就不信它的译文；没被任何一句盖住的原词，零星几个并进旁边的句子，成片的单独成句、没有译文。
 */
export function restore(words: readonly StudyWord[], end: number, raw: readonly { en: string; zh: string; sp: string }[], opts: { punctuated: boolean; speakers: number }): { sents: RestoredSentence[]; matched: number; map: Map<number, number> } {
  const src = words.map((w) => wordKey(w.w));
  const sent = raw.map((s) => tokens(s.en));
  const flat = sent.flat();
  const hit = alignWords(src, flat.map((t) => t.key));
  /** 原词 → 大模型写的那个词 */
  const shown = new Map<number, string>();
  const spans: { from: number; to: number; k: number }[] = [];
  let at = 0;
  sent.forEach((ts, k) => {
    const mine = [...hit.subarray(at, at + ts.length)];
    const got = mine.filter((i) => i >= 0);
    if (ts.length && got.length / ts.length >= STUDY.minMatch) {
      const [from, to] = [got[0]!, got[got.length - 1]! + 1];
      if (to - from <= ts.length * 1.6 + 3) {
        spans.push({ from, to, k });
        mine.forEach((i, j) => i >= 0 && shown.set(i, ts[j]!.w));
      }
    }
    at += ts.length;
  });
  // 句子之间落下的原词：几个零星的并进前一句（开头的并进后一句），再多就单独成句
  const parts: { from: number; to: number; k?: number }[] = [];
  let pos = 0;
  for (const s of spans) {
    const loose = s.from - pos;
    const prev = parts[parts.length - 1];
    if (loose > STUDY.maxLooseWords) parts.push({ from: pos, to: s.from });
    else if (loose > 0 && prev && !words.slice(pos, s.from).some((w) => w.turn)) prev.to = s.from;
    else if (loose > 0) s.from = pos;
    parts.push(s);
    pos = s.to;
  }
  if (pos < words.length) {
    const prev = parts[parts.length - 1];
    if (prev && words.length - pos <= STUDY.maxLooseWords) prev.to = words.length;
    else parts.push({ from: pos, to: words.length });
  }
  const map = new Map<number, number>();
  const sents = parts.map((p, n): RestoredSentence => {
    const own = p.k === undefined ? undefined : raw[p.k]!;
    if (p.k !== undefined) map.set(p.k, n);
    let en = words
      .slice(p.from, p.to)
      .map((w, i) => (opts.punctuated ? w.w : (shown.get(p.from + i) ?? w.w)))
      .join(' ');
    const stop = own && !opts.punctuated ? /[.?!…]$/.exec(own.en.trim()) : null;
    if (stop && !/[.?!…]["'”’)\]]*$/.test(en)) en = `${en.replace(/[,;:]$/, '')}${stop[0]}`;
    const zh = own ? str(own.zh, L.zh) : '';
    const sp = own ? /^s(\d+)(\?)?$/.exec(own.sp.trim()) : null;
    const who = sp && Number(sp[1]) >= 1 && Number(sp[1]) <= opts.speakers ? Number(sp[1]) - 1 : undefined;
    return {
      from: p.from,
      to: p.to,
      t: words[p.from]!.t,
      end: words[p.to]?.t ?? end,
      en: clip(en, L.en),
      ...(CJK.test(zh) || (zh && p.to - p.from <= 3) ? { zh } : {}),
      ...(who !== undefined ? { sp: who, ...(sp![2] ? { maybe: true as const } : {}) } : {}),
    };
  });
  const matched = spans.reduce((n, s) => n + (s.to - s.from), 0) / Math.max(1, words.length);
  return { sents, matched, map };
}

/** 一串词在 src 里从哪开始（连着出现）；no = -1 */
function findRun(src: readonly string[], run: readonly string[], from = 0, to = src.length): number {
  if (!run.length) return -1;
  for (let i = from; i + run.length <= to; i++) if (run.every((w, j) => src[i + j] === w)) return i;
  return -1;
}

/**
 * 一段的回答 → 双语句子和词汇。词汇要在这一段的原词里连着找得到才收（先在它说的那一句里找），时间就是说到它的那一刻；
 * 超出名额的、已经收过的不要。原词一半以上都对不上时返回 undefined：这份回答不能用。
 */
export function parseChunk(raw: unknown, words: readonly StudyWord[], end: number, opts: { punctuated: boolean; speakers: number; quota: number; have: ReadonlySet<string> }): { sents: StudySentence[]; terms: StudyTerm[] } | undefined {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const given = arr(r.sentences).map((s) => ({ en: typeof s.en === 'string' ? s.en : '', zh: typeof s.zh === 'string' ? s.zh : '', sp: typeof s.sp === 'string' ? s.sp : '' }));
  const { sents, matched, map } = restore(words, end, given, opts);
  if (matched < 0.5) return undefined;
  const src = words.map((w) => wordKey(w.w));
  const have = new Set(opts.have);
  const terms: StudyTerm[] = [];
  for (const v of arr(r.terms)) {
    if (terms.length >= opts.quota) break;
    const term = str(v.term, L.term);
    const gloss = str(v.zh, L.gloss);
    const key = termId(term);
    if (!key || !gloss || !CJK.test(gloss) || have.has(key)) continue;
    const run = str(v.said, L.term).split(' ').map(wordKey).filter(Boolean);
    const alt = term.split(' ').map(wordKey).filter(Boolean);
    const said = typeof v.s === 'number' ? sents[map.get(v.s - 1) ?? -1] : undefined;
    let i = -1;
    let len = 0;
    for (const x of [run, alt]) {
      if (i >= 0) break;
      i = said ? findRun(src, x, said.from, said.to) : -1;
      if (i < 0) i = findRun(src, x);
      len = x.length;
    }
    if (i < 0) continue;
    const s = sents.findIndex((x) => x.from <= i && i < x.to);
    if (s < 0) continue;
    have.add(key);
    const ipa = str(v.ipa, L.ipa).replace(/^[/[\s]+|[/\]\s]+$/g, '');
    const level = STUDY_LEVELS.find((l) => l === v.level);
    terms.push({
      term,
      said: words.slice(i, i + len).map((w) => w.w).join(' '),
      ipa: CJK.test(ipa) ? '' : ipa,
      pos: str(v.pos, L.pos),
      ...(level ? { level } : {}),
      gloss,
      t: words[i]!.t,
      s,
    });
  }
  terms.sort((a, b) => a.t - b.t);
  return { sents: sents.map(({ from: _f, to: _t, ...s }) => s), terms };
}

// ── 看的时候 ──

/** 同一个词的不同写法归成一个（Get across to people = get across to people） */
export const termId = (term: string): string => term.split(/\s+/).map(wordKey).filter(Boolean).join(' ');

export interface PackTerm extends StudyTerm {
  chunk: number;
  sent: StudySentence;
}
/** 全部词汇，按出现的先后；各段并行做，同一个词可能收了两次，只留先出现的 */
export function packTerms(p: StudyPack): PackTerm[] {
  const seen = new Set<string>();
  return p.chunks.flatMap((c, chunk) =>
    (c.terms ?? []).flatMap((t) => {
      const id = termId(t.term);
      const sent = c.sents?.[t.s];
      if (!sent || seen.has(id)) return [];
      seen.add(id);
      return [{ ...t, chunk, sent }];
    }),
  );
}

/** 第 t 秒在说哪一句：[第几段, 第几句]；这一段还没做好时第几句是 -1 */
export function sentenceAt(p: StudyPack, t: number): [number, number] | undefined {
  let c = -1;
  for (let i = 0; i < p.chunks.length && p.chunks[i]!.t <= t + 0.05; i++) c = i;
  if (c < 0) return undefined;
  const sents = p.chunks[c]!.sents ?? [];
  let s = -1;
  for (let i = 0; i < sents.length && sents[i]!.t <= t + 0.05; i++) s = i;
  return [c, s];
}

/** 一句英文里要高亮的几截：词汇里的说法在这一句里出现的地方（不分大小写、按整词） */
export function markTerms(en: string, said: readonly string[]): { text: string; term?: number }[] {
  const found: { from: number; to: number; term: number }[] = [];
  const toks = [...en.matchAll(/\S+/g)].map((m) => ({ key: wordKey(m[0]), from: m.index, text: m[0] }));
  const solid = toks.filter((t) => t.key);
  said.forEach((phrase, term) => {
    const run = phrase.split(/\s+/).map(wordKey).filter(Boolean);
    const i = findRun(solid.map((t) => t.key), run);
    if (i < 0) return;
    const [a, b] = [solid[i]!, solid[i + run.length - 1]!];
    const lead = /^[^\p{L}\p{N}]*/u.exec(a.text)![0].length;
    const tail = /[^\p{L}\p{N}]*$/u.exec(b.text)![0].length;
    const span = { from: a.from + lead, to: b.from + b.text.length - tail, term };
    if (!found.some((f) => f.from < span.to && span.from < f.to)) found.push(span);
  });
  found.sort((a, b) => a.from - b.from);
  const out: { text: string; term?: number }[] = [];
  let at = 0;
  for (const f of found) {
    if (f.from > at) out.push({ text: en.slice(at, f.from) });
    out.push({ text: en.slice(f.from, f.to), term: f.term });
    at = f.to;
  }
  if (at < en.length) out.push({ text: en.slice(at) });
  return out;
}

/** 存进术语表时先填好的译法：语境义里第一个说法（"左右、影响"→"左右"） */
export const firstGloss = (gloss: string): string => gloss.split(/[、；;，,/／]/)[0]!.replace(/[（(].*$/, '').trim() || gloss;

// ── 花费 ──

/** 这么多词大约要花多少 token：通读一次 + 每段一次 */
export function studyTokens(words: number, left?: { words: number; chunks: number; outline: boolean }): { outline: { input: number; output: number }; chunks: { input: number; output: number }; n: number } {
  const e = STUDY.estimate;
  const todo = left ?? { words, chunks: Math.max(1, Math.round(words / STUDY.chunkWords)), outline: true };
  return {
    outline: todo.outline ? { input: Math.round(e.outlineIn + words * e.outlineInPerWord), output: e.outlineOut } : { input: 0, output: 0 },
    chunks: { input: Math.round(todo.chunks * e.chunkIn + todo.words * e.chunkInPerWord), output: Math.round(todo.chunks * e.chunkOut + todo.words * e.chunkOutPerWord) },
    n: todo.chunks + (todo.outline ? 1 : 0),
  };
}

// ── 时间与导出 ──

export function stamp(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const [h, m, r] = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60];
  const pad = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`;
}

export const SOURCE_NAMES: Record<StudySource['kind'], string> = { manual: '人工英文字幕', auto: 'YouTube 自动生成的英文字幕', local: '本机自动字幕（语音识别）的转写' };

/** 说话人怎么写：拿不准的带问号 */
export function speakerName(p: StudyPack, s: StudySentence): string | undefined {
  const who = s.sp === undefined ? undefined : p.outline?.speakers[s.sp];
  return who ? `${who.name}${s.maybe ? '（？）' : ''}` : undefined;
}

const localDate = (at: number): string => {
  const d = new Date(at);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};

const md = (s: string): string => s.replace(/([\\`*_[\]<>|#])/g, '\\$1');

/** 整包 → Markdown。没做完、缺译文的地方照实写出来 */
export function studyMarkdown(p: StudyPack, now: number): { filename: string; text: string } {
  const url = `https://www.youtube.com/watch?v=${p.videoId}`;
  const at = (t: number) => `[${stamp(t)}](${url}&t=${Math.floor(t)}s)`;
  const g = studyProgress(p);
  const o = p.outline;
  const out: string[] = [
    `# ${md(p.title || p.videoId)}`,
    '',
    `- 频道：${md(p.channel || '—')}`,
    `- 原片：<${url}>（${stamp(p.durationSec)}）`,
    `- 英文来源：${SOURCE_NAMES[p.source.kind]}${p.source.kind === 'manual' && p.source.label ? `（${md(p.source.label)}）` : ''}${p.source.coverage !== undefined && p.source.coverage < STUDY.fullCoverage ? `，只转写到 ${stamp(p.source.upTo ?? 0)}` : ''}`,
    `- 生成：TubeMuse，${p.model}，${localDate(p.createdAt)}`,
    '',
    '> 章节、主旨、说话人、译文、音标和等级都由大模型生成或估计，可能有错。英文是字幕原文，只整理了断句和标点。',
  ];
  if (g.phase !== 'done') out.push('', `> 这份还没做完：${g.total ? `${g.total} 段里做好了 ${g.ok} 段` : '还没分章'}，没做的部分在下面标着。`);
  if (o) {
    out.push('', '## 概览', '', md(o.gist));
    if (o.points.length) out.push('', '### 观点结构', '', ...o.points.map((x, i) => `${i + 1}. **${md(x.claim)}** ${at(x.t)}${x.support ? `  \n   ${md(x.support)}` : ''}`));
    if (o.speakers.length) out.push('', '### 说话人（大模型推断）', '', ...o.speakers.map((s) => `- ${md(s.name)}${s.role ? `：${md(s.role)}` : ''}`));
    out.push('', '## 章节与双语');
    o.chapters.forEach((c, i) => {
      out.push('', `### ${i + 1}. ${md(c.en)}${c.zh ? ` / ${md(c.zh)}` : ''}`, '', `${at(c.t)} – ${stamp(c.end)}`);
      if (c.gist) out.push('', md(c.gist));
      if (c.ask) out.push('', `**复述：** ${md(c.ask)}${c.askZh ? `（${md(c.askZh)}）` : ''}`);
      let who: string | undefined;
      for (const k of p.chunks) {
        if (k.ch !== i) continue;
        if (k.state !== 'ok') {
          out.push('', `*${stamp(k.t)} – ${stamp(k.end)}：${k.state === 'failed' ? `没做成（${md(k.error ?? '原因不明')}）` : '还没生成'}*`);
          continue;
        }
        for (const s of k.sents ?? []) {
          const name = speakerName(p, s);
          out.push('', `${at(s.t)} ${name && name !== who ? `**${md(name)}：** ` : ''}${md(s.en)}  `, s.zh ? md(s.zh) : '*（缺译文）*');
          who = name;
        }
      }
    });
  }
  const terms = packTerms(p);
  if (terms.length) {
    out.push('', `## 词汇与表达（${terms.length}）`, '', '| 词 / 表达 | 音标 | 词性 | 等级（估计） | 语境义 | 原句 | 时间 |', '| --- | --- | --- | --- | --- | --- | --- |');
    for (const t of terms) out.push(`| ${md(t.term)} | ${t.ipa ? `/${md(t.ipa)}/` : ''} | ${md(t.pos)} | ${t.level ?? ''} | ${md(t.gloss)} | ${md(t.sent.en)} | ${at(t.t)} |`);
  }
  out.push('', `_导出于 ${localDate(now)}_`, '');
  const name = (p.title || p.videoId).replace(/[\\/:*?"<>|\p{C}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return { filename: `${clip(name, 80).trim() || p.videoId} 学习包.md`, text: out.join('\n') };
}
