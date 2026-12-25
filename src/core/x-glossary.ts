// 悬停翻译的术语表（2026-12-24 新增，用户要求，见 DECISIONS §135）的纯逻辑：条目怎么校验、预置表和你的改动怎么叠、
// 在原文里怎么找词、导入导出、两台电脑之间怎么合并、同步存储里放什么。不碰页面、不碰存储。
//
// 存的只有你的改动：加的、改的、删的（留一个记号）、恢复成预置的。没动过的预置条目不存，所以预置表以后更新了自动跟着变，
// 你动过的不会被盖掉。每个词各记各的修改时间，两边都有时改得晚的为准——两台电脑各改各的词，都留得下。
// 输入（设置页、浮层、导入的文件、同步来的）都不可信：只当文字，长度和条数有上限。

import { X_GLOSSARY, X_TRANSLATE, type XSeedTerm } from '../config/defaults';
import { clip, hashString, wellFormed } from './text';
import type { XTermFinder } from './x-translate';

export const X_GLOSSARY_MSG = {
  /** 页面脚本 → 后台：你在浮层里填好了一条，存下 */
  add: 'x-glossary-add',
  /** 页面脚本 → 后台：你点了浮层里的「现有术语」。也是设置页网址里 # 后面那一段：打开就停在术语表 */
  open: 'x-glossary-open',
} as const;

/** 你对一个词做过的事。set = 加了 / 改了；gone = 删了；seed = 恢复成预置的 */
export interface XTermRecord {
  /** 原文里的词，照你写的样子 */
  source: string;
  /** 译成哪种语言时用（Translator API 的代码）：给简体中文写的译法不会混进日语译文 */
  to: string;
  state: 'set' | 'gone' | 'seed';
  /** state 是 set 时的译法；和原文一样 = 保留原文不译 */
  target?: string;
  /** 最近一次改动的时间：合并时比的就是它。不是添加时间 */
  at: number;
  /** 你把它加进来的时间（DECISIONS §144），只有 set 才有。没有 = 不知道（加它的那一版还不记），或者是预置的、你只改过 */
  added?: number;
}

export interface XGlossaryState {
  /** 每写一次加一：页面脚本凭它知道译过的要重译 */
  rev: number;
  /** termKey → 记录 */
  items: Record<string, XTermRecord>;
}

/** 现在生效的一条。seed = 没动过的预置；edited = 预置的、你改过；own = 你加的 */
export interface XTerm {
  source: string;
  target: string;
  origin: 'seed' | 'edited' | 'own';
  /** 你加进来的时间；不知道的、预置的没有 */
  added?: number;
  not?: XSeedTerm['not'];
}

/** 这次同步的结果（设置页显示）。left：放不下、没同步的条数 */
export interface XGlossarySync {
  ok: boolean;
  left: number;
  why?: string;
}

export const emptyXGlossary = (): XGlossaryState => ({ rev: 0, items: {} });

// ── 一个词 ──

const HYPHENS = '[-\\u2010-\\u2015]';
/** 同一个词的不同写法归成一个：大小写、全半角、连字符和空格（fine-tuning = Fine tuning） */
const norm = (source: string): string =>
  source
    .normalize('NFKC')
    .toLowerCase()
    .replace(new RegExp(`(?:${HYPHENS}|\\s)+`, 'gu'), ' ')
    .trim();
export const termKey = (source: string, to: string): string => `${to}|${norm(source)}`;

const clean = (v: unknown): string => (typeof v === 'string' ? wellFormed(v.slice(0, 1000)).replace(/[\p{C}\s]+/gu, ' ').trim() : '');
const isLang = (v: unknown): v is string => X_TRANSLATE.languages.some((l) => l === v);

/** 一条能不能收：收就返回整理过的，不收返回一句人话 */
export function checkTerm(source: unknown, target: unknown): { source: string; target: string } | { problem: string } {
  const s = clean(source);
  const t = clean(target);
  const max = X_GLOSSARY.maxTermChars;
  if (!s) return { problem: '还没填原文里的词' };
  if (!t) return { problem: '还没填译法；想保留原文不译，就把原文再填一遍' };
  if (s.length > max || t.length > max) return { problem: `太长了：原文和译法各最多 ${max} 个字` };
  if (/^[@＠#＃]|:\/\//.test(s)) return { problem: '链接、@提及、话题标签本来就原样留着，不用加' };
  if (!/[\p{L}\p{N}]/u.test(s) || /^[\p{Script=Latin}\p{N}]$/u.test(s)) return { problem: '原文至少要两个字母，免得到处误套' };
  return { source: s, target: t };
}

/** 能当时间用的：日期最大就到这个数，再大一格式化就报错 */
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= 8.64e15;
/** 添加时间不知道就整个不写。总放在记录的最后：时间一样时按 JSON 的顺序挑（见 newer），放在最后才和还没有这一项的旧版本挑出同一份 */
const dated = (added: number | undefined): { added?: number } => (added === undefined ? {} : { added });

const seedKeys = new Map(X_GLOSSARY.seeds.map((s) => [termKey(s.source, X_GLOSSARY.seedTo), s]));

/** 存储里、同步来的一条；认不出来的返回 undefined */
function toRecord(raw: unknown): XTermRecord | undefined {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof XTermRecord, unknown>>;
  if (!isLang(r.to) || typeof r.at !== 'number' || !Number.isSafeInteger(r.at) || r.at < 0) return undefined;
  if (r.state === 'set') {
    const ok = checkTerm(r.source, r.target);
    return 'problem' in ok ? undefined : { source: ok.source, to: r.to, state: 'set', target: ok.target, at: r.at, ...dated(isTime(r.added) ? r.added : undefined) };
  }
  const source = clean(r.source);
  if ((r.state !== 'gone' && r.state !== 'seed') || !source || source.length > X_GLOSSARY.maxTermChars) return undefined;
  return { source, to: r.to, state: r.state, at: r.at };
}

export function sanitizeXGlossary(raw: unknown): XGlossaryState {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { rev?: unknown; items?: unknown };
  const items: XGlossaryState['items'] = {};
  for (const v of Object.values(r.items && typeof r.items === 'object' ? r.items : {})) {
    const rec = toRecord(v);
    if (!rec) continue;
    const key = termKey(rec.source, rec.to);
    items[key] = items[key] ? newer(items[key], rec) : rec;
  }
  return { rev: typeof r.rev === 'number' && Number.isSafeInteger(r.rev) && r.rev >= 0 ? r.rev : 0, items };
}

// ── 你的改动 ──

/** 译成 to 时生效的全部条目：你加的、改过的在前，然后是预置的 */
export function effectiveTerms(state: XGlossaryState, to: string): XTerm[] {
  const mine: XTerm[] = [];
  for (const [key, r] of Object.entries(state.items)) {
    if (r.to === to && r.state === 'set') mine.push({ source: r.source, target: r.target!, origin: seedKeys.has(key) ? 'edited' : 'own', ...dated(r.added) });
  }
  mine.sort((a, b) => a.source.localeCompare(b.source, 'en', { sensitivity: 'base' }));
  if (to !== X_GLOSSARY.seedTo) return mine;
  const seeds = [...seedKeys].filter(([key]) => (state.items[key]?.state ?? 'seed') === 'seed');
  return [...mine, ...seeds.map(([, s]): XTerm => ({ source: s.source, target: s.target, origin: 'seed', ...(s.not ? { not: s.not } : {}) }))];
}

/** 预置条目里有几条被你改过、删掉了（"恢复预置术语"按钮上的数字） */
export const touchedSeeds = (state: XGlossaryState): number => [...seedKeys.keys()].filter((k) => (state.items[k]?.state ?? 'seed') !== 'seed').length;

const countSet = (items: XGlossaryState['items']): number => Object.values(items).filter((r) => r.state === 'set').length;
/** 新的改动一定比这台电脑上看见过的晚（电脑的钟往回拨过也一样） */
const later = (prev: XTermRecord | undefined, now: number): number => Math.max(now, (prev?.at ?? 0) + 1);

function put(items: XGlossaryState['items'], { added, ...rec }: Omit<XTermRecord, 'at'>, now: number): void {
  const key = termKey(rec.source, rec.to);
  items[key] = { ...rec, at: later(items[key], now), ...dated(added) };
}

/** 存一条时添加时间写什么：表里本来就有的（含预置的）是改，照旧，不知道的还是不知道；从你加的另一条改了原文词来的，跟着那一条；都不是才是现在加的 */
function addedAt(items: XGlossaryState['items'], key: string, was: string | undefined, now: number): number | undefined {
  const mine = items[key];
  if (mine?.state === 'set') return mine.added;
  if (seedKeys.has(key) && (mine?.state ?? 'seed') === 'seed') return undefined;
  const from = was === undefined ? undefined : items[was];
  return from?.state === 'set' ? from.added : now;
}

/** 加一条，或改一条（was = 改之前的原文词；换了词的话旧的那条删掉） */
export function setTerm(state: XGlossaryState, input: { source: unknown; target: unknown; to: string; was?: string }, now: number): { state: XGlossaryState } | { problem: string } {
  const ok = checkTerm(input.source, input.target);
  if ('problem' in ok) return ok;
  const items = { ...state.items };
  const key = termKey(ok.source, input.to);
  const was = input.was === undefined ? undefined : termKey(input.was, input.to);
  const added = addedAt(state.items, key, was, now);
  if (input.was !== undefined && was !== key) put(items, { source: input.was, to: input.to, state: 'gone' }, now);
  put(items, { source: ok.source, to: input.to, state: 'set', target: ok.target, added }, now);
  if (countSet(items) > X_GLOSSARY.maxTerms && countSet(items) > countSet(state.items)) return { problem: `术语表满了：你加的和改过的最多 ${X_GLOSSARY.maxTerms} 条，先删掉几条` };
  return { state: { ...state, items: trimGone(items) } };
}

export function removeTerm(state: XGlossaryState, source: string, to: string, now: number): XGlossaryState {
  const items = { ...state.items };
  put(items, { source: clip(source, X_GLOSSARY.maxTermChars), to, state: 'gone' }, now);
  return { ...state, items: trimGone(items) };
}

/** 预置表恢复原样：改过的、删掉的都变回来；你自己加的不动 */
export function restoreSeeds(state: XGlossaryState, now: number): XGlossaryState {
  const items = { ...state.items };
  for (const [key, s] of seedKeys) {
    if ((items[key]?.state ?? 'seed') !== 'seed') put(items, { source: s.source, to: X_GLOSSARY.seedTo, state: 'seed' }, now);
  }
  return { ...state, items };
}

/** 自己加的词删掉后的记号只留最近的若干个（预置词的"删了"一直留着，不然它会自己回来） */
function trimGone(items: XGlossaryState['items']): XGlossaryState['items'] {
  const gone = Object.entries(items)
    .filter(([key, r]) => r.state === 'gone' && !seedKeys.has(key))
    .sort(([k1, a], [k2, b]) => b.at - a.at || (k1 < k2 ? -1 : 1));
  if (gone.length <= X_GLOSSARY.maxGone) return items;
  const drop = new Set(gone.slice(X_GLOSSARY.maxGone).map(([key]) => key));
  return Object.fromEntries(Object.entries(items).filter(([key]) => !drop.has(key)));
}

// ── 在原文里找词 ──

/** 词和词之间不留空格的文字（和拿来黏助词的韩文）：拉丁词挨着它们也算一个整词（"LLMを使う"） */
const NO_SPACE = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}ー';
const WORD = `(?![${NO_SPACE}])[\\p{L}\\p{N}\\p{M}_]`;
const KATAKANA = '[\\p{Script=Katakana}ー]';
const escapeRe = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

/** 词的一头：拉丁字母之类的要在词边上；片假名不能从一长串里截；韩文只管左边（右边黏助词）；汉字不分词，按出现算 */
function edge(ch: string, side: 'left' | 'right'): string {
  const not = (re: string): string => (side === 'left' ? `(?<!${re})` : `(?!${re})`);
  if (/[\p{Script=Katakana}ー]/u.test(ch)) return not(KATAKANA);
  if (/\p{Script=Hangul}/u.test(ch)) return side === 'left' ? not('\\p{Script=Hangul}') : '';
  if (new RegExp(`[${NO_SPACE}]`, 'u').test(ch) || !/[\p{L}\p{N}]/u.test(ch)) return '';
  // 用户名、话题、代码里的，和网址、文件名的一截（llms.txt）不算
  return side === 'left' ? `(?<!${WORD}|[@＠#＃$]|[\\p{L}\\p{N}]\\.)` : `(?!${WORD}|[@＠]|\\.[\\p{L}\\p{N}])`;
}

/** 一个词 → 正则：空格处可以是空格或连字符，连字符处可以是连字符、空格或什么都没有；英文词尾带上复数 */
function termPattern(source: string): string {
  const s = source.trim();
  const body = s
    .split(new RegExp(`(\\s+|${HYPHENS})`, 'u'))
    .filter(Boolean)
    .map((part) => (/^\s+$/.test(part) ? `(?:\\s|${HYPHENS})+` : new RegExp(`^${HYPHENS}$`, 'u').test(part) ? `(?:\\s|${HYPHENS})?` : escapeRe(part)));
  const tail = body.at(-1)!;
  if (/[^aeiou\W\d_]y$/i.test(tail) && !/^[A-Z]+$/.test(tail)) body[body.length - 1] = `${tail.slice(0, -1)}(?:y|ies)`;
  else if (/(?:[sxz]|ch|sh)$/i.test(tail)) body.push('(?:es)?');
  else if (/[a-z]$/i.test(tail)) body.push('s?');
  const chars = [...s];
  return `${edge(chars[0]!, 'left')}${body.join('')}${edge(chars.at(-1)!, 'right')}`;
}

/** 找词：不分大小写、整词；几个词叠在一起时长的优先（prompt engineering 不拆成 prompt）。没有条目时返回 undefined */
export function termFinder(terms: readonly XTerm[]): XTermFinder | undefined {
  if (!terms.length) return undefined;
  const all = [...terms]
    .sort((a, b) => b.source.length - a.source.length)
    .map((term) => ({
      term,
      pattern: `(${termPattern(term.source)})`,
      // 这几截都在原文里出现过，才轮到正则细看：几百条一起逐字试太慢。词尾的 y 复数会变成 ies，不拿它比
      parts: term.source.toLowerCase().replace(/y$/, '').split(new RegExp(`(?:\\s|${HYPHENS})+`, 'u')).filter(Boolean),
    }));
  return (text) => {
    const low = text.toLowerCase();
    const maybe = all.filter(({ parts }) => parts.every((p) => low.includes(p)));
    if (!maybe.length) return [];
    const sorted = maybe.map((m) => m.term);
    const re = new RegExp(maybe.map((m) => m.pattern).join('|'), 'giu');
    const out: ReturnType<XTermFinder> = [];
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const from = m.index;
      const to = from + m[0].length;
      const term = sorted[m.slice(1).findIndex((g) => g !== undefined)]!;
      if (term.not?.before?.test(text.slice(0, from)) || term.not?.after?.test(text.slice(to))) {
        re.lastIndex = to;
        continue;
      }
      // 译法和原文一样 = 保留原文：帖子里怎么写就怎么留（tokens 还是 tokens）
      out.push({ from, to, source: term.source, target: norm(term.target) === norm(term.source) ? m[0] : term.target });
    }
    return out;
  };
}

// ── 浮层里存一条之前的核对（DECISIONS §136）──

/** 填的是展开写法：带等号、箭头，或括号里还有字的（"EA = Effective Altruism（有效利他主义）"） */
const EXPANDED = /[=＝≈→]|[(（][^()（）]*[\p{L}\p{N}][^()（）]*[)）]/u;
/** 一段文字有多长：一个汉字、平假名算一个字，别的文字一个词（一串字母、片假名…）算两个，中文、英文才好放在一起比 */
const weight = (s: string): number =>
  [...s.matchAll(/([\p{Script=Han}\p{Script=Hiragana}])|(?:(?![\p{Script=Han}\p{Script=Hiragana}])[\p{L}\p{N}\p{M}ー])+/gu)].reduce((n, m) => n + (m[1] ? 1 : 2), 0);
/** 译法像整句：比原文词该有的译法长得多；带着句子才有的标点时放低一半 */
function sentenceLike(source: string, target: string): boolean {
  const limit = X_GLOSSARY.sentenceBase + weight(source) * 2;
  return weight(target) > (/[，。！？；!?;]/u.test(target) ? limit / 2 : limit);
}

/** 填的一长串里，哪一截是帖子里真有的词：先看等号、括号隔开的几截，再看里面全大写的缩写 */
function headword(source: string, found: (word: string) => boolean): string | undefined {
  const parts = source.split(/[=＝≈→:：()（）[\]【】,，、;；/]+/u);
  const acronyms = source.match(/(?<![\p{L}\p{N}])\p{Lu}[\p{Lu}\p{N}]+(?![\p{L}\p{N}])/gu) ?? [];
  return [...parts, ...acronyms].map(clean).find((w) => norm(w) !== norm(source) && !('problem' in checkTerm(w, w)) && found(w));
}

export interface TipTermCheck {
  /** 整理过的原文词：存进去的就是它 */
  source: string;
  /** 不改就不能存的（这个词在这条帖子里套不上） */
  problems: string[];
  /** 只提醒一句，确定要这样也能存 */
  warnings: string[];
}

/**
 * 在浮层里填的一条，存之前先看它在眼前这条帖子里套不套得上，用的就是翻译时那套找词（termFinder）。
 * texts = 翻译时找词的那几段原文（xTermTexts）；all = 连同链接、@、# 的整段；partial = 只读到了帖子的一部分。
 */
export function checkTipTerm(rawSource: string, rawTarget: string, post: { texts: readonly string[]; all: string; partial: boolean }): TipTermCheck {
  const ok = checkTerm(rawSource, rawTarget);
  if ('problem' in ok) return { source: clean(rawSource), problems: [ok.problem], warnings: [] };
  const { source, target } = ok;
  const found = (word: string): boolean => {
    const find = termFinder([{ source: word, target: word, origin: 'own' }]);
    return !!find && post.texts.some((t) => find(t).length > 0);
  };
  const problems: string[] = [];
  let word: string | undefined = source;
  if (!found(source)) {
    word = headword(source, found);
    const such = word ? `，如「${word}」` : '';
    if (EXPANDED.test(source)) problems.push(`这个原文词在帖子里找不到：它带着等号或括号里的注释。拆开，只填词条本身，也就是帖子里出现的那个词${such}`);
    else if (!word && norm(post.all).includes(norm(source))) problems.push(`帖子里的「${source}」只是更长的词、链接、@ 或话题标签的一截。术语按整个词找，要填完整的词`);
    else problems.push(`这个原文词在帖子里找不到，术语要填帖子里出现的词本身${such}`);
    if (post.partial) problems.push('这条帖子没有读全（折叠着，或者太长），没读到的部分不算');
  }
  const warnings = norm(target) !== norm(source) && sentenceLike(word ?? source, target) ? ['正确译法像是一整句：这里填这个词的译法，不是整句的译文'] : [];
  return { source, problems, warnings };
}

// ── 导出 / 导入 ──

export function buildGlossaryFile(state: XGlossaryState, now: number, day: string): { filename: string; text: string } {
  const terms = X_TRANSLATE.languages.flatMap((to) => effectiveTerms(state, to).map(({ source, target, added }) => ({ source, target, to, ...(added === undefined ? {} : { added: new Date(added).toISOString() }) })));
  const file = {
    app: 'TubeMuse',
    kind: 'x-glossary',
    formatVersion: X_GLOSSARY.formatVersion,
    exportedAt: new Date(now).toISOString(),
    note: 'TubeMuse 悬停翻译的术语表。source 是原文里的词，target 是译法（和 source 一样 = 保留原文），to 是译成哪种语言时用（zh = 简体中文），added 是你添加它的时间（没有 = 没记录，或是预置的）。在设置页"25. X 上下文解读"的术语表里点"导入 JSON"选这个文件：同一个词换成文件里的译法，别的不动，不删任何词。',
    terms,
  };
  return { filename: `tubemuse-x-glossary-${day}.json`, text: JSON.stringify(file, null, 2) };
}

export interface GlossaryImport {
  state: XGlossaryState;
  added: number;
  changed: number;
  same: number;
  /** 读不出来、不能用的 */
  invalid: number;
  /** 表满了、没收的 */
  full: number;
  /** 译法一样、这边不知道添加时间，照文件补上了的（也算在 same 里） */
  dated: number;
}

/** 文件里写的添加时间：要写明时区的完整时间（导出的就是）。只写日子的不认——不知道是哪个时区的那一天；将来的也不认（两台电脑的钟差一点没关系） */
function fileTime(v: unknown, now: number): number | undefined {
  if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(v)) return undefined;
  const at = Date.parse(v);
  return isTime(at) && at <= now + 86_400_000 ? at : undefined;
}

/**
 * 导入：同一个词以文件为准，别的不动。认导出的文件，也认手写的 [{source,target}] 和 {"LLM":"大语言模型"}（没写 to 的按现在的目标语言）。
 * 添加时间：这边已经知道的不动，不知道的用文件里的；文件里也没有时，导出的文件说明那边也不知道，照样不知道，手写的清单就是现在加的
 */
export function importGlossary(state: XGlossaryState, text: string, to: string, now: number): GlossaryImport | { problem: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return { problem: '读不出来：这个文件不是 JSON' };
  }
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : undefined;
  if (obj && typeof obj.formatVersion === 'number' && obj.formatVersion > X_GLOSSARY.formatVersion) return { problem: '这个文件来自更新版本的 TubeMuse：先更新这个浏览器里的 TubeMuse，再导入' };
  let list: unknown[] | undefined;
  if (Array.isArray(raw)) list = raw;
  else if (obj && Array.isArray(obj.terms)) list = obj.terms;
  else if (obj && !('app' in obj) && Object.values(obj).every((v) => typeof v === 'string')) list = Object.entries(obj).map(([source, target]) => ({ source, target }));
  if (!list?.length) return { problem: '这个文件里没有术语：要的是术语表导出的 JSON，或 [{"source":"LLM","target":"大语言模型"}] 这样的列表' };
  const out: GlossaryImport = { state, added: 0, changed: 0, same: 0, invalid: Math.max(0, list.length - X_GLOSSARY.maxImport), full: 0, dated: 0 };
  const exported = !!obj && 'app' in obj;
  const items = { ...state.items };
  let room = X_GLOSSARY.maxTerms - countSet(items);
  const current = new Map(X_TRANSLATE.languages.flatMap((l) => effectiveTerms(state, l).map((t) => [termKey(t.source, l), t.target] as const)));
  for (const v of list.slice(0, X_GLOSSARY.maxImport)) {
    const e = (v && typeof v === 'object' ? v : {}) as { source?: unknown; target?: unknown; to?: unknown; added?: unknown };
    const lang = e.to === undefined ? to : e.to;
    const ok = checkTerm(e.source, e.target);
    if (!isLang(lang) || 'problem' in ok) {
      out.invalid++;
      continue;
    }
    const key = termKey(ok.source, lang);
    const have = current.get(key);
    const mine = items[key]?.state === 'set' ? items[key] : undefined;
    const added = mine?.added ?? fileTime(e.added, now);
    if (have === ok.target) {
      out.same++;
      // 只补上添加时间，不算改过：修改时间不动，合并时不会因此盖掉别的电脑上改的
      if (mine && mine.added === undefined && added !== undefined) {
        items[key] = { ...mine, added };
        out.dated++;
      }
      continue;
    }
    const takes = mine ? 0 : 1;
    if (takes > room) {
      out.full++;
      continue;
    }
    room -= takes;
    put(items, { source: ok.source, to: lang, state: 'set', target: ok.target, added: added ?? (have === undefined && !exported ? now : undefined) }, now);
    current.set(key, ok.target);
    if (have === undefined) out.added++;
    else out.changed++;
  }
  return { ...out, state: { ...state, items: trimGone(items) } };
}

// ── 同步 ──

/**
 * 同一个词的两份挑一份：改得晚的，整份照用。只有一样会从另一份补：挑中的没有添加时间、另一份有。
 * 还没有这一项的旧版本 TubeMuse 读到时会把它丢掉，改一次译法写回来的就没有了——不补的话，两台电脑版本不一样时日期会被抹掉。
 * 删掉过的不补（中间隔着"删了"的记号）：重新加的是另一次添加。
 */
function newer(a: XTermRecord, b: XTermRecord): XTermRecord {
  const first = a.at !== b.at ? a.at > b.at : JSON.stringify(a) >= JSON.stringify(b);
  const [win, lose] = first ? [a, b] : [b, a];
  return win.state === 'set' && lose.state === 'set' && win.added === undefined && lose.added !== undefined ? { ...win, added: lose.added } : win;
}

/** 两边合在一起：每个词取改得晚的那一份（时间一样时两台电脑挑出来的也是同一份） */
export function mergeGlossary(a: XGlossaryState['items'], b: XGlossaryState['items']): XGlossaryState['items'] {
  const out = { ...a };
  for (const [key, r] of Object.entries(b)) out[key] = out[key] ? newer(out[key], r) : r;
  return trimGone(out);
}

/** 同步存储里的内容 → 记录（别的键、认不出来的不管） */
export function readSyncItems(raw: Record<string, unknown>): XGlossaryState['items'] {
  return sanitizeXGlossary({ items: Object.fromEntries(Object.entries(raw).filter(([k]) => k.startsWith(X_GLOSSARY.syncPrefix))) }).items;
}

const syncKey = (key: string): string => X_GLOSSARY.syncPrefix + hashString(key);
/** 浏览器按"JSON 的字节数 + 键名"算。< 这类字符 Chrome 会转义成 6 个字节，往多里估 */
const syncSize = (key: string, value: unknown): number => new TextEncoder().encode(JSON.stringify(value) ?? '').length + (JSON.stringify(value)?.match(/[<\u2028\u2029]/g)?.length ?? 0) * 5 + key.length;

const undated = ({ added: _, ...rest }: XTermRecord): XTermRecord => rest;

/**
 * 要往同步存储里写什么、删什么；放不下时新改的优先，left = 没放下的条数（都还在本机）。
 * 添加时间不和词抢地方：只差它没写上去的排在最后，带着它放不下就先不带，这两种都不算没放下。
 */
export function planSync(items: XGlossaryState['items'], raw: Record<string, unknown>): { set: Record<string, XTermRecord>; remove: string[]; left: number } {
  const there = readSyncItems(raw);
  const wanted = new Map(Object.entries(items).map(([key, r]) => [syncKey(key), { key, r }]));
  // 认得出来、已经不要了的才删；认不出来的（更新版本的 TubeMuse 写的）留着不动
  const remove = Object.keys(there).map(syncKey).filter((k) => k in raw && !wanted.has(k));
  let bytes = 0;
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (remove.includes(k)) continue;
    bytes += syncSize(k, v);
    count++;
  }
  const set: Record<string, XTermRecord> = {};
  let left = 0;
  const todo = [...wanted]
    .filter(([, { key, r }]) => JSON.stringify(there[key]) !== JSON.stringify(r))
    .map(([k, { key, r }]) => ({ k, r, dateOnly: !!there[key] && JSON.stringify(undated(there[key])) === JSON.stringify(undated(r)) }))
    .sort((a, b) => Number(a.dateOnly) - Number(b.dateOnly) || b.r.at - a.r.at);
  for (const { k, r, dateOnly } of todo) {
    const more = k in raw ? 0 : 1;
    const grow = (v: XTermRecord): number => syncSize(k, v) - (k in raw ? syncSize(k, raw[k]) : 0);
    const fits = (v: XTermRecord): boolean => bytes + grow(v) <= X_GLOSSARY.syncMaxBytes && count + more <= X_GLOSSARY.syncMaxItems;
    const v = fits(r) ? r : !dateOnly && fits(undated(r)) ? undated(r) : undefined;
    if (!v) {
      if (!dateOnly) left++;
      continue;
    }
    bytes += grow(v);
    count += more;
    set[k] = v;
  }
  return { set, remove, left };
}
