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
  /** 页面脚本 → 后台：你在浮层里填好了一条或几条，一起存下 */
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
  /** 合并时比的就是它：谁大听谁的。平常就是最近一次改动的时间；只在合并、导入时会比那个时间晚，这时另有 updated */
  at: number;
  /**
   * 创建时间（DECISIONS §145）：这个词第一次进你的术语表的时间，只会变早，不会变晚。删了、恢复成预置以后也留在记号上，再加回来还是它。
   * set 里没有这一项的（以前的版本存的）按更新时间算，见 termTimes
   */
  added?: number;
  /** 更新时间，和 at 不一样时才写（从文件导入的保留文件里的；合并时为了改正创建时间把 at 往后挪过的） */
  updated?: number;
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
  /** 第一次进你的术语表、最近一次修改。你加的、改过的都有；没动过的预置没有 */
  created?: number;
  updated?: number;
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
const asTime = (at: number): number => Math.min(Math.max(at, 1), 8.64e15);
/** 几个时间里最早的；不知道的不算 */
const earliest = (...times: (number | undefined)[]): number | undefined => {
  const known = times.filter((t) => t !== undefined);
  return known.length ? Math.min(...known) : undefined;
};

type XTermCore = Omit<XTermRecord, 'added' | 'updated'>;
/** 一条记录去掉创建、更新时间：剩下的就是还没有这两项的旧版本看到的样子 */
const untimed = ({ added: _a, updated: _u, ...core }: XTermRecord): XTermCore => core;
/**
 * 拼一条记录。两个时间总写在最后、不需要的整个不写：几处都按 JSON 比较，顺序要一样。
 * 更新时间只有 set 才有，等于 at 就不写；创建不会晚于更新
 */
function timed(core: XTermCore, added: number | undefined, updated: number | undefined): XTermRecord {
  const own = core.state === 'set' && updated !== undefined && updated < core.at ? updated : undefined;
  return { ...core, ...(added === undefined ? {} : { added: Math.min(added, asTime(own ?? core.at)) }), ...(own === undefined ? {} : { updated: own }) };
}

/** 你的一条术语的创建、更新时间。以前的版本没存创建时间：用那时最近一次改动的时间当它的（用户同意的），之后就各走各的 */
export function termTimes(r: XTermRecord): { created: number; updated: number } {
  const updated = asTime(r.updated ?? r.at);
  return { created: r.added ?? updated, updated };
}
/** 知道的创建时间。"删了""恢复成预置"的记号上没写就是不知道：它的 at 是删的时间，不能拿来用 */
const createdOf = (r: XTermRecord | undefined): number | undefined => r && (r.state === 'set' ? termTimes(r).created : r.added);

const seedKeys = new Map(X_GLOSSARY.seeds.map((s) => [termKey(s.source, X_GLOSSARY.seedTo), s]));

/** 存储里、同步来的一条；认不出来的返回 undefined */
function toRecord(raw: unknown): XTermRecord | undefined {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof XTermRecord, unknown>>;
  if (!isLang(r.to) || typeof r.at !== 'number' || !Number.isSafeInteger(r.at) || r.at < 0) return undefined;
  const [added, updated] = [r.added, r.updated].map((t) => (isTime(t) ? t : undefined));
  if (r.state === 'set') {
    const ok = checkTerm(r.source, r.target);
    return 'problem' in ok ? undefined : timed({ source: ok.source, to: r.to, state: 'set', target: ok.target, at: r.at }, added, updated);
  }
  const source = clean(r.source);
  if ((r.state !== 'gone' && r.state !== 'seed') || !source || source.length > X_GLOSSARY.maxTermChars) return undefined;
  return timed({ source, to: r.to, state: r.state, at: r.at }, added, undefined);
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
    if (r.to === to && r.state === 'set') mine.push({ source: r.source, target: r.target!, origin: seedKeys.has(key) ? 'edited' : 'own', ...termTimes(r) });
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

/** 写一条。创建时间取已经知道的里最早的（表里或记号上的、times 里带来的），都没有就是现在；更新时间不写就是现在 */
function put(items: XGlossaryState['items'], rec: Omit<XTermCore, 'at'>, now: number, times: { created?: number | undefined; updated?: number | undefined } = {}): void {
  const key = termKey(rec.source, rec.to);
  const created = earliest(createdOf(items[key]), times.created);
  const added = rec.state === 'set' ? (created ?? now) : created;
  items[key] = timed({ ...rec, at: later(items[key], now) }, added, times.updated === undefined ? undefined : Math.max(times.updated, added ?? 0));
}

/** 加一条，或改一条（was = 改之前的原文词；换了词的话旧的那条删掉） */
export function setTerm(state: XGlossaryState, input: { source: unknown; target: unknown; to: string; was?: string }, now: number): { state: XGlossaryState } | { problem: string } {
  const ok = checkTerm(input.source, input.target);
  if ('problem' in ok) return ok;
  const items = { ...state.items };
  const mine = items[termKey(ok.source, input.to)];
  const was = input.was === undefined ? undefined : termKey(input.was, input.to);
  const from = was === undefined ? undefined : items[was];
  const renamed = input.was !== undefined && was !== termKey(ok.source, input.to);
  // 一个字没改，不算改过
  if (!renamed && mine?.state === 'set' && mine.source === ok.source && mine.target === ok.target) return { state };
  if (renamed) put(items, { source: input.was!, to: input.to, state: 'gone' }, now);
  // 你的一条改了原文词：还是那一条，创建时间跟着走
  put(items, { source: ok.source, to: input.to, state: 'set', target: ok.target }, now, { created: from?.state === 'set' ? createdOf(from) : undefined });
  if (countSet(items) > X_GLOSSARY.maxTerms && countSet(items) > countSet(state.items)) return { problem: `术语表满了：你加的和改过的最多 ${X_GLOSSARY.maxTerms} 条，先删掉几条` };
  return { state: { ...state, items: trimGone(items) } };
}

/** 一条存没存成；没存成写为什么 */
export type XTermResult = { ok: true } | { ok: false; problem: string };

/**
 * 浮层里一次交来的几条（DECISIONS §150）：挨个收，收不下的只挡它自己。results 和交来的一一对应；一条都没收时 state 还是原来那份。
 * list 是页面脚本给的，当不可信输入
 */
export function setTerms(state: XGlossaryState, list: unknown, to: string, now: number): { state: XGlossaryState; results: XTermResult[] } {
  const rows: unknown[] = Array.isArray(list) ? list.slice(0, X_GLOSSARY.maxTipRows) : [];
  let next = state;
  const results = rows.map((v): XTermResult => {
    const { source, target } = (v && typeof v === 'object' ? v : {}) as { source?: unknown; target?: unknown };
    const r = setTerm(next, { source, target, to }, now);
    if ('problem' in r) return { ok: false, problem: r.problem };
    next = r.state;
    return { ok: true };
  });
  return { state: next, results };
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

/** 浮层表单里的一行 */
export interface TipTerm {
  source: string;
  target: string;
}
/**
 * 点了保存之后，这一行怎么办。skip = 不算（空着的，或和前面某一行一模一样）；ok = 可以存；blocked = 不改就不能存；warned = 提醒一句，确定要这样也能存。
 * bad = 哪几个格子要标红
 */
export type TipRowCheck = { state: 'skip' } | { state: 'ok'; source: string } | { state: 'blocked' | 'warned'; source: string; says: string[]; bad: { source: boolean; target: boolean } };

/** 浮层里填的几行一起看（DECISIONS §150）：每一行照 checkTipTerm 核对；同一个词填了两次、译法不一样的两行都不存——不替你挑 */
export function checkTipTerms(rows: readonly TipTerm[], post: Parameters<typeof checkTipTerm>[2], to: string): TipRowCheck[] {
  const terms = rows.map((r) => ({ source: clean(r.source), target: clean(r.target) }));
  const blank = terms.map((t) => !t.source && !t.target);
  // 全空着：第一行照实说还没填
  if (blank.every(Boolean)) blank[0] = false;
  const targets = new Map<string, Set<string>>();
  return terms
    .map((t, i): { t: TipTerm; key: string | undefined; skip: boolean } => {
      if (blank[i]) return { t, key: undefined, skip: true };
      const key = t.source && t.target ? termKey(t.source, to) : undefined;
      if (key === undefined) return { t, key, skip: false };
      const seen = targets.get(key) ?? new Set();
      targets.set(key, seen);
      const again = seen.has(t.target);
      seen.add(t.target);
      return { t, key, skip: again };
    })
    .map(({ t, key, skip }, i): TipRowCheck => {
      if (skip) return { state: 'skip' };
      const check = checkTipTerm(rows[i]!.source, rows[i]!.target, post);
      const { source, problems, warnings } = check;
      if (problems.length) return { state: 'blocked', source, says: [...problems, ...warnings], bad: { source: !!t.target, target: !t.target || warnings.length > 0 } };
      const others = [...(targets.get(key ?? '') ?? [])];
      if (others.length > 1) return { state: 'blocked', source, says: [`「${source}」填了不止一次，译法不一样（${others.map((o) => `「${o}」`).join('')}）：留下对的那条，别的删掉`], bad: { source: false, target: true } };
      return warnings.length ? { state: 'warned', source, says: warnings, bad: { source: false, target: true } } : { state: 'ok', source };
    });
}

/** 后台对浮层交来的几条的回答。rev = 术语表现在是第几版；problem = 整批都没存，为什么 */
export type XTermsReply = { results: XTermResult[]; rev: number } | { problem: string };

/** 页面脚本收到的回答：认不出来、条数对不上的返回 undefined（不知道存没存） */
export function readTermsReply(raw: unknown, count: number): { problems: (string | undefined)[]; rev: number } | { problem: string } | undefined {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { results?: unknown; rev?: unknown; problem?: unknown };
  if (typeof r.problem === 'string') return { problem: r.problem };
  if (!Array.isArray(r.results) || r.results.length !== count || typeof r.rev !== 'number') return undefined;
  return { rev: r.rev, problems: r.results.map((v: { ok?: unknown; problem?: unknown } | undefined) => (v?.ok === true ? undefined : typeof v?.problem === 'string' ? v.problem : '没存成，再点一次试试')) };
}

/** 表单里那行总账：哪几条存上了，还剩几条没存。trouble = 一起交给后台、整批没存成的原因；unsure = 后台没回话，不知道存没存 */
export function tipSaveNote(p: { stored: readonly string[]; left: number; trouble?: { count: number; why: string; unsure: boolean } | undefined }): string {
  const { stored, left, trouble } = p;
  return [
    stored.length && `已存上 ${stored.length} 条：${stored.map((s) => `「${s}」`).join('')}`,
    left && `${stored.length ? '还有 ' : ''}${left} 条没存上，原因写在${left > 1 ? '各条' : '那一条'}下面`,
    trouble && `${stored.length || left ? '另外 ' : ''}${trouble.count} 条${trouble.unsure ? '不知道存上了没有' : '没存上'}：${trouble.why}`,
  ]
    .filter(Boolean)
    .join('。');
}

// ── 导出 / 导入 ──

export function buildGlossaryFile(state: XGlossaryState, now: number, day: string): { filename: string; text: string } {
  const iso = (at: number): string => new Date(at).toISOString();
  const terms = X_TRANSLATE.languages.flatMap((to) => effectiveTerms(state, to).map(({ source, target, created, updated }) => ({ source, target, to, ...(created === undefined || updated === undefined ? {} : { created: iso(created), updated: iso(updated) }) })));
  const file = {
    app: 'TubeMuse',
    kind: 'x-glossary',
    formatVersion: X_GLOSSARY.formatVersion,
    exportedAt: new Date(now).toISOString(),
    note: 'TubeMuse 悬停翻译的术语表。source 是原文里的词，target 是译法（和 source 一样 = 保留原文），to 是译成哪种语言时用（zh = 简体中文），created 是它第一次进你的术语表的时间，updated 是最近一次修改的时间（没动过的预置术语没有这两项）。在设置页"25. X 上下文解读"的术语表里点"导入 JSON"选这个文件：同一个词换成文件里的译法，别的不动，不删任何词。',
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
  /** 译法一样、文件里的创建时间更早，照文件改过来的（也算在 same 里） */
  dated: number;
}

/** 文件里写的时间：要写明时区的完整时间（导出的就是）。只写日子的不认——不知道是哪个时区的那一天；将来的也不认（两台电脑的钟差一点没关系，算现在） */
function fileTime(v: unknown, now: number): number | undefined {
  if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(v)) return undefined;
  const at = Date.parse(v);
  return isTime(at) && at <= now + 86_400_000 ? Math.min(at, now) : undefined;
}

/**
 * 导入：同一个词以文件为准，别的不动。认导出的文件，也认手写的 [{source,target}] 和 {"LLM":"大语言模型"}（没写 to 的按现在的目标语言）。
 * 创建时间取两边最早的。收下文件里的译法时，更新时间也用文件里的（没写就是现在）；at 照样是现在：导入是你刚做的事，合并时要赢过以前的删除和修改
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
  const items = { ...state.items };
  let room = X_GLOSSARY.maxTerms - countSet(items);
  const current = new Map(X_TRANSLATE.languages.flatMap((l) => effectiveTerms(state, l).map((t) => [termKey(t.source, l), t.target] as const)));
  for (const v of list.slice(0, X_GLOSSARY.maxImport)) {
    const e = (v && typeof v === 'object' ? v : {}) as { source?: unknown; target?: unknown; to?: unknown; created?: unknown; added?: unknown; updated?: unknown };
    const lang = e.to === undefined ? to : e.to;
    const ok = checkTerm(e.source, e.target);
    if (!isLang(lang) || 'problem' in ok) {
      out.invalid++;
      continue;
    }
    const key = termKey(ok.source, lang);
    const have = current.get(key);
    const mine = items[key]?.state === 'set' ? items[key] : undefined;
    // 0.1.0.128 导出的文件里叫 added
    const created = fileTime(e.created ?? e.added, now);
    if (have === ok.target) {
      out.same++;
      // 只改正创建时间，不算改过：at 不动，合并时不会因此盖掉别的电脑上改的
      if (mine && created !== undefined && created < createdOf(mine)!) {
        items[key] = timed(untimed(mine), created, mine.updated);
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
    put(items, { source: ok.source, to: lang, state: 'set', target: ok.target }, now, { created, updated: fileTime(e.updated, now) });
    current.set(key, ok.target);
    if (have === undefined) out.added++;
    else out.changed++;
  }
  return { ...out, state: { ...state, items: trimGone(items) } };
}

// ── 同步 ──

/**
 * 同一个词的两份合成一份：内容听改得晚的（at 大的），创建时间取两份里最早的，更新时间跟着内容走。两台电脑谁先谁后，合出来都一样。
 *
 * at 加 1：听的那一份写着一个更晚的创建时间时才加。0.1.0.128 遇到 at 一样、创建时间不同的两份时挑较晚的那个、再写回同步存储，
 * 这边若只改创建时间，两边就会你写一遍我写一遍、停不下来；at 大一点，它就照单全收。更早的版本不认识创建时间，也不受影响。
 */
export function newer(a: XTermRecord, b: XTermRecord): XTermRecord {
  const [x, y] = [JSON.stringify(untimed(a)), JSON.stringify(untimed(b))];
  const [win, lose] = (a.at !== b.at ? a.at > b.at : x >= y) ? [a, b] : [b, a];
  const same = x === y;
  const created = earliest(createdOf(win), createdOf(lose));
  const written = win.added ?? (same ? lose.added : undefined);
  const updated = same ? earliest(win.updated, lose.updated) : win.updated;
  const core = untimed(win);
  if (win.state === 'set' && win.added !== undefined && (created! < win.added || (same && lose.added !== undefined && lose.added !== win.added))) {
    return timed({ ...core, at: win.at + 1 }, created, updated ?? asTime(win.at));
  }
  // 没写过、也没有更早的：照旧不写，免得把推出来的当成记下来的传出去
  return timed(core, written === undefined && created === createdOf(win) ? undefined : created, updated);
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

/**
 * 要往同步存储里写什么、删什么；放不下时新改的优先，left = 没放下的条数（都还在本机）。
 * 创建、更新时间不和词抢地方：只差它们没写上去的排在最后，带着放不下就先不带，这两种都不算没放下。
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
    .map(([k, { key, r }]) => ({ k, r, dateOnly: !!there[key] && JSON.stringify(untimed(there[key])) === JSON.stringify(untimed(r)) }))
    .sort((a, b) => Number(a.dateOnly) - Number(b.dateOnly) || b.r.at - a.r.at);
  for (const { k, r, dateOnly } of todo) {
    const more = k in raw ? 0 : 1;
    const grow = (v: XTermRecord): number => syncSize(k, v) - (k in raw ? syncSize(k, raw[k]) : 0);
    const fits = (v: XTermRecord): boolean => bytes + grow(v) <= X_GLOSSARY.syncMaxBytes && count + more <= X_GLOSSARY.syncMaxItems;
    const v = fits(r) ? r : !dateOnly && fits(untimed(r)) ? untimed(r) : undefined;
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
