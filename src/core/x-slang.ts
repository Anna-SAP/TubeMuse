// 悬停翻译的疑似俚语提醒（2026-12-24 新增，用户要求，见 DECISIONS §138）的纯逻辑：译完之后，看原文里有没有像俚语 / 黑话、机器多半译不准的词。
// 只看原文和译文，不联网、不调模型、不改译文。宁可少报：拿不准的一律不报。三种信号，任一命中就提醒：
// ① 原文里有种子名单上的词（X_SLANG_SEEDS）。fire、mid 这种平常有本义的词，还要前后文像俚语才算。
// ② 一个小写的普通词，译文里原样没译，或者被按发音译成了生造的中文词（"slapper" → "斯拉珀"）。人名、产品名、技术词不算。
// ③ 很短的帖子，译文长得离谱，或者整句被译成了一个像人名的音译（"Banger." → "班格。"）。
// 已经在术语表里的词不报：你已经给它定过译法了。

import { X_SLANG, X_SLANG_KEPT_OK, X_SLANG_LOANWORDS, X_SLANG_SEEDS, type XSlangSeed } from '../config/defaults';
import { clip, wellFormed } from './text';
import type { XTermFinder } from './x-translate';

export const X_SLANG_MSG = {
  /** 页面脚本 → 后台：你点了「查 UD」 */
  lookup: 'x-slang-lookup',
  /** 页面脚本 → 后台：你点了「解释」 */
  explain: 'x-slang-explain',
} as const;

/** 一个可疑词 */
export interface XSlang {
  /** 帖子里的写法（存术语时用它：一定找得到） */
  word: string;
  /** 查词条时用的写法（bangers → banger） */
  look: string;
}

const oneLine = (v: unknown, max: number): string => (typeof v === 'string' ? clip(wellFormed(v.slice(0, max * 4)).replace(/[\p{C}\s]+/gu, ' ').trim(), max) : '');

/** Urban Dictionary 上这个词的网址：词整个编码，帖子里的字拼不出别的网址。没有词时返回 undefined */
export function xSlangUrl(word: unknown): string | undefined {
  const w = oneLine(word, X_SLANG.maxWordChars);
  return w ? X_SLANG.lookupUrl + encodeURIComponent(w) : undefined;
}

/** 后台报来的可疑词：当不可信输入，只当文字 */
export function sanitizeXSlang(raw: unknown): XSlang[] {
  const out: XSlang[] = [];
  for (const v of Array.isArray(raw) ? (raw as unknown[]).slice(0, X_SLANG.maxWords) : []) {
    const r = (v && typeof v === 'object' ? v : {}) as Partial<Record<keyof XSlang, unknown>>;
    const word = oneLine(r.word, X_SLANG.maxWordChars);
    if (word) out.push({ word, look: oneLine(r.look, X_SLANG.maxWordChars) || word });
  }
  return out;
}

// ── 种子名单 ──

const NOUNS = 'song|album|track|beat|verse|mix|mixtape|playlist|soundtrack|outfit|fit|drop|demo|feature|update|model|app|thread|post|video|edit|design|ui|movie|episode|season|trailer';
const MACROS: Record<string, string> = {
  IT: `(?:this|that|it|these|those|which|${NOUNS})`,
  WHO: '(?:i|we|you|he|she|they|bro|everyone|everybody|nobody|humanity)',
  BE: "(?:'s|'re|'m| is| are| am| was| were| be)",
  VERY: '(?: (?:so|just|actually|really|pretty|kinda|straight|pure|absolute|absolutely|literally|lowkey|honestly|fucking|freaking|super|too|such|all|still|truly|completely|totally|fully|insanely))*',
  END: "(?=\\s*(?:$|[.!,;:…?)\\uFFFC\"”]|\\p{Extended_Pictographic})|\\s+[-–—]|\\s+(?:fr|ngl|bro|man|dude|tho|though|af|lol|lmao|rn|no cap)\\b)",
};
const escapeRe = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

let compiled: { seed: XSlangSeed; re: RegExp | undefined }[] | undefined;
/** 用到才编译：页面脚本只要上面的消息名和校验 */
const seeds = (): NonNullable<typeof compiled> =>
  (compiled ??= X_SLANG_SEEDS.map((seed) => ({
    seed,
    re: seed.alone === 'only' ? undefined : new RegExp((seed.in ?? `\\b(${escapeRe(seed.term)}s?)\\b`).replace(/\{([A-Z]+)\}/g, (all, name: string) => MACROS[name] ?? all), seed.caps ? 'dgu' : 'dgiu'),
  })));

/** 用户名、话题、网址、代码里的一截不算 */
const GLUED_LEFT = /[\p{L}\p{N}_@#$/\\`]$|[\p{L}\p{N}]\.$/u;
const GLUED_RIGHT = /^(?:[\p{L}\p{N}_/\\`]|\.[\p{L}\p{N}])/u;

interface Hit extends XSlang {
  line: number;
  from: number;
  to: number;
}

function seedHits(lines: readonly string[], english: boolean): Hit[] {
  const out: Hit[] = [];
  const whole = lines.join('\n').replace(/[^\p{L}\p{N}'’]+/gu, ' ').trim().toLowerCase();
  for (const { seed, re } of seeds()) {
    if (!english && !seed.any) continue;
    lines.forEach((text, line) => {
      const push = (word: string, from: number): void => {
        const to = from + word.length;
        if (GLUED_LEFT.test(text.slice(0, from)) || GLUED_RIGHT.test(text.slice(to))) return;
        out.push({ word, look: seed.open ? word : seed.term, line, from, to });
      };
      // 弯引号当直引号看（长度不变，位置对得上）
      for (const m of re ? text.replace(/’/g, "'").matchAll(re) : []) {
        const at = m.indices?.slice(1).find((g) => g !== undefined);
        if (at) push(text.slice(...at), at[0]);
      }
      const at = seed.alone && whole === seed.term.toLowerCase() ? text.toLowerCase().indexOf(whole) : -1;
      if (at >= 0) push(text.slice(at, at + whole.length), at);
    });
  }
  return out;
}

// ── 原样没译、生造的音译 ──

/** 译文用这些文字写：英文词还是英文字母就是没译。用拉丁字母的目标语言里，同形词（total、animal）太多，分不出来 */
const NON_LATIN = new Set(['zh', 'zh-Hant', 'ja', 'ko', 'ru', 'uk', 'bg', 'ar', 'he', 'hi', 'bn', 'mr', 'ta', 'te', 'kn', 'th', 'el']);
const PLAIN_WORD = /(?<![\p{L}\p{N}_@#$./\\`'"“‘’-])[a-z]{4,20}(?![\p{L}\p{N}_/\\`"”-]|\.[\p{L}\p{N}]|['’]\p{L})/gu;
const DEGREE = /\b(?:so|very|too|kinda|sorta|pretty|super|really|hella)\s+$/i;

/**
 * 可以拿来判"没译 / 生造"的普通词：小写的。整条帖子句首都不大写时，小写也可能是人名、产品名（"claude is down"），
 * 这时只要前面有程度副词的（"so xxx"：不会是名字）。
 */
function plainWords(lines: readonly string[]): Hit[] {
  const starts = lines.flatMap((l) => [...l.matchAll(/(?:^|[.!?]\s+)[^\p{L}\p{N}\uFFFC]*(\p{L})/gu)].map((m) => m[1]!));
  const cased = starts.length > 0 && starts.every((c) => c !== c.toLowerCase());
  return lines.flatMap((text, line) =>
    [...text.matchAll(PLAIN_WORD)].filter((m) => cased || DEGREE.test(text.slice(0, m.index))).map((m) => ({ word: m[0], look: m[0], line, from: m.index, to: m.index + m[0].length })),
  );
}

function keptHits(words: readonly Hit[], translation: string): Hit[] {
  const ok = new Set(X_SLANG_KEPT_OK);
  const left = new Set([...translation.matchAll(/(?<![\p{Script=Latin}\p{N}_@#$./\\`-])[a-z]{4,20}(?![\p{Script=Latin}\p{N}_/\\`-]|\.[\p{L}\p{N}])/gu)].map((m) => m[0]));
  const kept = words.filter((w) => left.has(w.word) && !ok.has(w.word) && !ok.has(w.word.replace(/s$/, '')) && /[aeiouy]/.test(w.word));
  return new Set(kept.map((w) => w.word)).size <= X_SLANG.maxKept ? kept : [];
}

/** 音译常用的汉字 → 开头（和收尾）的辅音归成几类：P（b p）M F（f v w）T（d t）N L（l r）K（g k）H J（j ch）S（s z sh x）；元音开头的是空的 */
const SOUNDS: Record<string, string> = {
  P: '巴芭伯博勃布波比彼贝貝毕珀帕普皮佩派',
  PN: '班本宾賓邦彭潘庞龐平',
  M: '马馬玛瑪麦麥梅米莫穆姆迈邁摩',
  MN: '曼门門蒙明芒孟',
  F: '法菲费費弗福夫伏佛瓦沃维維威韦韋伍',
  FN: '芬凡丰豐万萬温溫文旺',
  T: '达達德迪蒂多杜塔特泰提托图圖戴',
  TN: '丹登丁顿頓东東坦汤湯滕廷通唐',
  N: '纳納娜内內尼诺諾努妮奈安恩因英昂',
  L: '拉莱萊雷蕾里利莉列卢盧鲁魯路罗羅洛勒劳勞尔爾',
  LN: '兰蘭朗伦倫林琳龙龍隆',
  K: '加盖蓋格哥戈古卡凯凱科克库庫喀',
  KN: '甘冈岡根贡貢肯坎康',
  H: '哈海赫霍胡豪',
  HN: '汉漢亨洪',
  J: '杰傑贾賈朱吉乔喬查彻徹奇齐齊切',
  JN: '詹金真琴钦欽',
  S: '斯丝絲萨薩塞苏蘇索兹茲茨泽澤扎佐西希谢謝舍沙莎什史修',
  SN: '桑森孙孫松辛欣申尚珊',
  '': '阿埃艾欧歐伊奥奧亚亞乌烏尤厄',
};
let sounds: Map<string, string> | undefined;
const soundOf = (ch: string): string | undefined => (sounds ??= new Map(Object.entries(SOUNDS).flatMap(([s, chars]) => [...chars].map((c) => [c, s] as const)))).get(ch);

/** 英文词 → 按音译读出来的辅音该是什么样（正则）。r、词尾的 l 可有可无（Banger → 班格）；至少要有 min 个辅音才判，太短的谁都像 */
function soundPattern(word: string, min: number): RegExp | undefined {
  const w = word.toLowerCase();
  const out: string[] = [];
  let sure = 0;
  const steps = /tch|dg|sch|sh|ch|ph|th|gh|ck|qu|tion|ng(?=[aeiouy])|ng|([a-z])\1?/g;
  for (const m of w.matchAll(steps)) {
    const next = w[m.index + m[0].length] ?? '';
    const c = m[1] ?? m[0];
    const soft = /[eiy]/.test(next);
    const fixed: Record<string, string> = { tch: 'J', dg: 'J', sch: 'S', sh: 'S', ch: '[JK]', ph: 'F', th: '[ST]', gh: 'K?', ck: 'K', qu: 'KF?', tion: 'SN', x: 'KS', c: soft ? 'S' : 'K', g: soft ? '[KJ]' : 'K', h: 'H?', y: '', r: next && /[aeiouy]/.test(next) ? 'L' : 'L?', l: next && /[aeiouy]/.test(next) ? 'L' : 'L?' };
    const s =
      fixed[c] ??
      (c === 'ng' ? (next ? (soft ? 'N[KJ]' : 'NK') : 'NK?') : /[bp]/.test(c) ? 'P' : /[fvw]/.test(c) ? 'F' : /[dt]/.test(c) ? 'T' : c === 'm' ? 'M' : c === 'n' ? 'N' : /[kq]/.test(c) ? 'K' : c === 'j' ? 'J' : /[sz]/.test(c) ? 'S' : '');
    out.push(s);
    sure += s.replace(/\[[A-Z]+\]/g, 'X').replace(/[A-Z]\?/g, '').length;
  }
  return sure >= min ? new RegExp(`^${out.join('')}$`) : undefined;
}

/** 译文里有没有一截是照着 pattern 音译出来的、又不是正经外来词。whole = 要整句都是 */
function transliterated(translation: string, pattern: RegExp, whole: boolean): boolean {
  const runs = translation.match(/\p{Script=Han}+/gu) ?? [];
  if (whole && runs.length !== 1) return false;
  for (const run of runs) {
    const chars = [...run];
    for (let i = 0; i < chars.length; i++) {
      let sound = '';
      for (let j = i; j < chars.length && j < i + 7; j++) {
        const s = soundOf(chars[j]!);
        if (s === undefined) break;
        sound += s;
        if (j === i || !pattern.test(sound) || (whole && (i > 0 || j < chars.length - 1))) continue;
        const piece = chars.slice(i, j + 1).join('');
        if (!X_SLANG_LOANWORDS.some((l) => piece.includes(l) || (l.includes(piece) && translation.includes(l)))) return true;
      }
    }
  }
  return false;
}

// ── 很短的帖子 ──

/** 一段文字有多长：汉字、假名算一个字，别的文字一个词算两个 */
const weight = (s: string): number => [...s.matchAll(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー])|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー])[\p{L}\p{N}\p{M}])+/gu)].reduce((n, m) => n + (m[1] ? 1 : 2), 0);
/** 看词形是普通词、不是人名：Banger、Slapping、Cringey（Biden、Messi 不是） */
const COMMON_SHAPE = /(?:er|ers|ing|in['’]|ed|ish|able)$/i;

function shortHits(lines: readonly string[], translation: string, target: string): Hit[] {
  const said = lines.map((text, line) => ({ text, line })).filter(({ text }) => /\p{L}/u.test(text));
  const only = said[0];
  if (said.length !== 1 || !only || only.text.includes('\uFFFC') || /\p{N}/u.test(only.text)) return [];
  const words = [...only.text.matchAll(/[\p{L}'’-]+/gu)].filter((m) => /\p{L}/u.test(m[0]));
  // 全大写的缩写（UNESCO）展开了本来就长
  if (!words.length || words.length > X_SLANG.shortWords || words.some((m) => /^\p{Lu}{2,}$/u.test(m[0]))) return [];
  const from = words[0]!.index;
  const to = words.at(-1)!.index + words.at(-1)![0].length;
  const word = only.text.slice(from, to);
  const { base, perWord } = X_SLANG.shortLimit;
  const long = weight(translation) > (base + perWord * words.length) * (target === 'ja' ? 2 : 1);
  const pattern = words.length === 1 && COMMON_SHAPE.test(word) && target.startsWith('zh') ? soundPattern(word, 2) : undefined;
  return long || (pattern && transliterated(translation, pattern, true)) ? [{ word, look: word, line: only.line, from, to }] : [];
}

/**
 * 这一块里的可疑词，按出现的先后，最多 X_SLANG.maxWords 个，同一个词只列一次。
 * lines = 原文一行一行，链接、@提及、话题标签换成 \uFFFC；translation = 译文，keeps = 里面原样留着的链接、@、#；
 * find = 术语表的找词：整个落在术语里的不报。原文不是英语时只看种子名单里不会和别的语言撞上的词——后两种信号靠英语的写法认。
 */
export function findXSlang({ lines, source, target, translation, keeps, find }: { lines: readonly string[]; source: string; target: string; translation: string; keeps: readonly string[]; find?: XTermFinder | undefined }): XSlang[] {
  const english = source === 'en';
  let hits = seedHits(lines, english);
  if (english) {
    const said = [...keeps].sort((a, b) => b.length - a.length).reduce((t, k) => t.split(k).join('\uFFFC'), translation);
    const words = NON_LATIN.has(target) ? plainWords(lines) : [];
    const coined = target.startsWith('zh')
      ? words.filter((w) => {
          const p = soundPattern(w.word, 3);
          return !!p && transliterated(said, p, false);
        })
      : [];
    hits = [...hits, ...keptHits(words, said), ...coined, ...shortHits(lines, said, target)];
  }
  const terms = lines.map((l) => find?.(l) ?? []);
  const out: Hit[] = [];
  // 名单里的在前：两种信号指着同一处时用名单里的写法
  for (const h of hits) {
    if (terms[h.line]!.some((t) => t.from <= h.from && t.to >= h.to)) continue;
    if (out.some((o) => o.word.toLowerCase() === h.word.toLowerCase() || (o.line === h.line && o.from < h.to && h.from < o.to))) continue;
    out.push(h);
  }
  return out
    .sort((a, b) => a.line - b.line || a.from - b.from)
    .slice(0, X_SLANG.maxWords)
    .map(({ word, look }) => ({ word, look }));
}

// ── 「解释」──

export interface XSlangAnswer {
  /** 这个词在这条帖子里是什么意思 */
  meaning: string;
  /** 推荐译法：能直接存进术语表的；没有合适的是空的 */
  suggestion: string;
}

/** 后台给页面脚本的回答 */
export type XSlangReply = ({ ok: true; model: string; usd: number; estimatedPrice: boolean } & XSlangAnswer) | { ok: false; message: string; hint?: string };

/** 大模型的回答：没有解释就不算数。推荐译法太长、带换行的当没给（不截半截） */
export function parseXSlangAnswer(value: unknown): XSlangAnswer | undefined {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<Record<keyof XSlangAnswer, unknown>>;
  const meaning = oneLine(v.meaning, X_SLANG.maxMeaningChars);
  const raw = typeof v.suggestion === 'string' ? v.suggestion.trim() : '';
  const bare = /^(?:「[^」]+」|『[^』]+』|“[^”]+”|"[^"]+"|《[^》]+》)$/.test(raw) ? raw.slice(1, -1) : raw;
  const suggestion = bare.length <= X_SLANG.maxWordChars && !/\n/.test(bare) ? oneLine(bare, X_SLANG.maxWordChars) : '';
  return meaning ? { meaning, suggestion } : undefined;
}

/** 页面脚本收到的回答：扩展刚更新时可能是别的形状 */
export function sanitizeXSlangReply(raw: unknown): XSlangReply {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const answer = r.ok === true ? parseXSlangAnswer(r) : undefined;
  if (answer) return { ok: true, ...answer, model: oneLine(r.model, 80), usd: typeof r.usd === 'number' && Number.isFinite(r.usd) && r.usd >= 0 ? r.usd : 0, estimatedPrice: r.estimatedPrice === true };
  const hint = oneLine(r.hint, 300);
  return { ok: false, message: oneLine(r.message, 300) || '后台没有应答', ...(hint ? { hint } : {}) };
}

/** 页面脚本交来的那个词，必须真的在这条帖子（或它引用的那一条）里；不在就不算 */
export function xSlangWord(raw: unknown, texts: readonly (string | undefined)[]): string | undefined {
  const word = oneLine(raw, X_SLANG.maxWordChars);
  const flat = (s: string): string => s.replace(/\s+/g, ' ').toLowerCase();
  return word && texts.some((t) => t && flat(t).includes(flat(word))) ? word : undefined;
}
