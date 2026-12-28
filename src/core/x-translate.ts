// X 帖子悬停翻译（2026-12-24 新增，见 DECISIONS §134）的纯逻辑：不碰页面、不调翻译接口，可以脱离浏览器单独测。
// - 正文是什么语言、要不要译（planXTranslation）：先看 X 给正文标的 lang，没标或明显标错的按文字猜；和目标是同一种语言的不译。
// - 哪些字原样留着：链接、@提及、话题标签。整句连着它们一起译（译得通顺），译完逐个核对还在不在；少了一个就改成按它们切开、分段译（translateLine）。
// - 术语表（DECISIONS §135）：命中的词换成你定的译法，当"要留着的"一起译（translateTermLine）；核对不过就退回上面的普通译法。
// - 用大模型译时（只有 Firefox 版，DECISIONS §142）：整块一次交出去（askLlm），术语包上标签；译回来由程序把标签换成你定的译法、核对链接、@、#（readLlm，DECISIONS §143），不再另发请求补译。
// - 浮层放哪儿（placeXTranslation，§149）：先找放得下全文的地方——卡片右边 → 左边 → 下面 → 上面，再到卡片里不盖正文、不压着鼠标的地方，放不下就加宽；整个屏幕都放不下才滚动。
// 帖子内容和页面脚本交来的消息都是不可信输入：全部当文字，长度和段数有上限。

import { X_TRANSLATE } from '../config/defaults';
import { clip, dominantScript, wellFormed } from './text';
import { sanitizeXSlang, type XSlang } from './x-slang';

export const X_TRANSLATE_MSG = {
  /** 页面脚本 → 后台：译这几段 */
  translate: 'x-translate',
  /** 页面脚本 → 后台：你点了浮层里的"去设置页" */
  settings: 'x-translate-settings',
} as const;

/** 正文里的一段：keep = 原样留着不译的（链接、@提及、话题标签） */
export interface XRun {
  text: string;
  keep: boolean;
}

/** 要译的一块：这条帖子自己的正文，或它引用的那一条的 */
export interface XSegment {
  role: 'post' | 'quote';
  /** 原文语言（Translator API 的代码） */
  source: string;
  runs: XRun[];
}

/** 在一段原文里找术语：第几个字到第几个字、是术语表里的哪个词、译文里该写什么 */
export type XTermFinder = (text: string) => { from: number; to: number; source: string; target: string }[];

/** 译文里的一截：第几个字到第几个字 */
export type XMark = [from: number, to: number];

/** 一块的结果。used / missed：术语表里的哪些词换上了 / 命中了但没换成（核对不过，这一行用了普通译文）；marks：换上的译法在译文里的位置（浮层拿来加底色）；slang：原文里疑似俚语、机器多半译不准的词（DECISIONS §138，设置里开着才有）。no_api = 浏览器没有本机翻译；llm_off = 没有本机翻译，「用大模型译」也没打开（Firefox）；llm = 大模型没译成，why 是原因；need_download = 语言包还没下载；unsupported = 浏览器说这一对用不了；failed = 译的时候出错 */
export type XSegmentReply = { ok: true; text: string; used?: string[]; missed?: string[]; marks?: XMark[]; slang?: XSlang[] } | { ok: false; reason: 'no_api' | 'llm_off' | 'llm' | 'need_download' | 'unsupported' | 'failed'; why?: string };

/** 大模型译的那一次：哪个模型、花了多少（浮层里注明）；在本机译的没有 */
export interface XTranslateBill {
  model: string;
  usd: number;
  /** 模型不在价目表里，钱是按最贵一档估的 */
  estimatedPrice: boolean;
}

/** 后台的回答。dropped：设置里关着（off），或同一个标签页又要译别的帖子了、这一条没译完（superseded） */
export type XTranslateReply = { parts: XSegmentReply[]; bill?: XTranslateBill } | { dropped: 'off' | 'superseded' };

// ── 语言 ──

/** X 用的几个旧代码 / 挪威语的两种写法 → Translator API 的代码 */
const LANG_ALIAS: Record<string, string> = { in: 'id', iw: 'he', nb: 'no', nn: 'no' };
/** 不是语言：没认出来（und）、只有表情 / 链接 / 话题 / 提及 / 图片（X 的 q?? 和 zxx）、艺术字 */
const NOT_A_LANG = /^(und|zxx|art|mul|mis|q[a-z]{2})$/;

/** 页面上写的 lang → Translator API 的代码；没写、不是一种语言的返回 undefined */
export function xLangCode(raw: string | null | undefined): string | undefined {
  const lang = (raw ?? '').trim().toLowerCase();
  const m = /^([a-z]{2,3})(?:[-_][a-z0-9-]+)*$/.exec(lang);
  const base = m?.[1];
  if (!base || NOT_A_LANG.test(base)) return undefined;
  if (base === 'zh') return /hant|[-_](tw|hk|mo)\b/.test(lang) ? 'zh-Hant' : 'zh';
  return LANG_ALIAS[base] ?? base;
}

const family = (code: string): string => code.split('-')[0]!;
/** 是不是同一种语言（简体、繁体算同一种：看中文帖不用译） */
export const sameXLang = (a: string, b: string): boolean => family(a) === family(b);

/** 目标语言：只认支持的那几种，别的一律按默认的简体中文 */
export const sanitizeXTranslateTo = (v: unknown): string => X_TRANSLATE.languages.find((l) => l === v) ?? 'zh';
export const sanitizeXTranslateDelay = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(X_TRANSLATE.maxDelayMs, Math.max(X_TRANSLATE.minDelayMs, Math.round(v))) : 600;

/** 语言的中文名；target = 当目标语言说（zh 要说清是简体） */
export function xLangName(code: string, target = false): string {
  if (code === 'zh') return target ? '简体中文' : '中文';
  if (code === 'zh-Hant') return '繁体中文';
  try {
    return new Intl.DisplayNames(['zh-CN'], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** 只有一种（主要）语言在用的文字 → 语言 */
const SCRIPTS: readonly [RegExp, string][] = [
  [/\p{Script=Thai}/u, 'th'],
  [/\p{Script=Hebrew}/u, 'he'],
  [/\p{Script=Greek}/u, 'el'],
  [/\p{Script=Devanagari}/u, 'hi'],
  [/\p{Script=Bengali}/u, 'bn'],
  [/\p{Script=Tamil}/u, 'ta'],
  [/\p{Script=Telugu}/u, 'te'],
  [/\p{Script=Kannada}/u, 'kn'],
  [/[іїєґ]/iu, 'uk'],
  [/\p{Script=Cyrillic}/u, 'ru'],
  [/[پچژگ]/u, 'fa'],
  [/\p{Script=Arabic}/u, 'ar'],
];

const count = (text: string, re: RegExp): number => text.match(re)?.length ?? 0;

/**
 * 一段文字是什么语言。X 标的 lang 为准，除了两种明显标错的：标着别的语言、其实是中文；标着中文、一个汉字都没有。
 * 没标的按文字猜（guessed = true，界面上注明）。一个字母都没有时返回 undefined（没有可译的）。
 */
export function detectXLang(text: string, declared: string | null | undefined): { lang: string; guessed: boolean } | undefined {
  if (!/\p{L}/u.test(text)) return undefined;
  const lang = xLangCode(declared);
  const han = count(text, /\p{Script=Han}/gu);
  const kana = count(text, /[\p{Script=Hiragana}\p{Script=Katakana}]/gu);
  const latin = count(text, /\p{Script=Latin}/gu);
  if (lang && family(lang) === 'zh') {
    if (han > 0) return { lang, guessed: false };
  } else if (lang) {
    // X 常把短的中文帖标成日语；日语里连着好几个汉字、一个假名都没有的很少见
    const chinese = !kana && (lang === 'ja' ? han >= 6 : han >= 2 && han * 2 >= latin);
    return chinese ? { lang: 'zh', guessed: true } : { lang, guessed: false };
  }
  const script = dominantScript(text);
  if (script === 'kana') return { lang: 'ja', guessed: true };
  if (script === 'hangul') return { lang: 'ko', guessed: true };
  if (script === 'han') return { lang: 'zh', guessed: true };
  const other = SCRIPTS.find(([re]) => re.test(text));
  // 拉丁字母分不清是哪一种：时间线上绝大多数是英语
  return { lang: other && count(text, /\p{L}/gu) > latin * 2 ? other[1] : 'en', guessed: true };
}

// ── 正文 → 几段 ──

/** 没有做成链接的正文里，也按写法认出链接、@提及、话题标签 */
const KEEP = /https?:\/\/[^\s<>"'，。！？；：、（）【】「」]+|(?<![\p{L}\p{N}_@.])@[A-Za-z0-9_]{1,15}(?![A-Za-z0-9_])|(?<![\p{L}\p{N}_&/])[#＃][\p{L}\p{N}\p{M}_]+/gu;

function* splitKeeps(text: string): Generator<XRun> {
  let from = 0;
  for (const m of text.matchAll(KEEP)) {
    if (m.index > from) yield { text: text.slice(from, m.index), keep: false };
    yield { text: m[0], keep: true };
    from = m.index + m[0].length;
  }
  if (from < text.length) yield { text: text.slice(from), keep: false };
}

/** 页面脚本读到的（链接元素已经标了 keep）→ 切好、有上限的几段；cut = 太长、后面的没要 */
export function normalizeXRuns(raw: readonly XRun[]): { runs: XRun[]; cut: boolean } {
  const runs: XRun[] = [];
  let left: number = X_TRANSLATE.maxChars;
  for (const r of raw) {
    for (const piece of r.keep ? [r] : splitKeeps(r.text)) {
      if (!piece.text) continue;
      if (left <= 0 || runs.length >= X_TRANSLATE.maxRuns) return { runs, cut: true };
      const text = wellFormed(clip(piece.text, left));
      left -= text.length;
      const last = runs.at(-1);
      if (last && !piece.keep && !last.keep) last.text += text;
      else runs.push({ text, keep: piece.keep });
      if (text.length < piece.text.length) return { runs, cut: true };
    }
  }
  return { runs, cut: false };
}

const prose = (runs: readonly XRun[]): string => runs.filter((r) => !r.keep).map((r) => r.text).join(' ');

/** 页面脚本从卡片上读到的一块 */
export interface XBody {
  runs: readonly XRun[];
  lang: string | null | undefined;
}

export interface XPlanPart {
  role: 'post' | 'quote';
  /** 要译的那一块；same = 引用的原帖本来就是目标语言，不用译 */
  segment: XSegment | undefined;
  source: string;
  guessed: boolean;
  cut: boolean;
}

/**
 * 这条帖子要不要弹、译哪几块。看的是它自己的正文：和目标是同一种语言就不弹（引用的是外文也不弹）；没有可译的正文（只有图、链接、表情）时，
 * 引用的那一条是外文才弹。目标是中文时就是"正文不是中文的才弹"。
 */
export function planXTranslation(post: XBody | undefined, quote: XBody | undefined, target: string): XPlanPart[] | undefined {
  const part = (role: XPlanPart['role'], body: XBody | undefined): XPlanPart | undefined => {
    if (!body) return undefined;
    const { runs, cut } = normalizeXRuns(body.runs);
    const found = detectXLang(prose(runs), body.lang);
    if (!found) return undefined;
    return { role, segment: sameXLang(found.lang, target) ? undefined : { role, source: found.lang, runs }, source: found.lang, guessed: found.guessed, cut };
  };
  const own = part('post', post);
  if (own && !own.segment) return undefined;
  const inner = part('quote', quote);
  if (!own && !inner?.segment) return undefined;
  return [own, inner].filter((p): p is XPlanPart => !!p);
}

/** 后台收到的几段：形状不对的整个不要 */
export function sanitizeXSegments(raw: unknown): XSegment[] | undefined {
  if (!Array.isArray(raw) || !raw.length || raw.length > 2) return undefined;
  const out: XSegment[] = [];
  for (const s of raw as unknown[]) {
    const { role, source, runs } = (s && typeof s === 'object' ? s : {}) as Partial<Record<keyof XSegment, unknown>>;
    const code = typeof source === 'string' ? xSourceCode(source) : undefined;
    if ((role !== 'post' && role !== 'quote') || !code || !Array.isArray(runs)) return undefined;
    const clean = (runs as unknown[]).flatMap((r) => {
      const { text, keep } = (r && typeof r === 'object' ? r : {}) as Partial<Record<keyof XRun, unknown>>;
      return typeof text === 'string' ? [{ text, keep: keep === true }] : [];
    });
    out.push({ role, source: code, runs: normalizeXRuns(clean).runs });
  }
  return out;
}

/** 一个像样的语言代码（设置页的网址、消息里带来的都过这一道） */
export const xSourceCode = (v: unknown): string | undefined => (typeof v === 'string' && /^[a-z]{2,3}(-Hant)?$/.test(v) ? v : undefined);

/** 后台报的术语（原文词）：只当文字，最多这么多个 */
const terms = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, X_TRANSLATE.maxTermNotes) : []);
const withTerms = (used: string[], missed: string[]): { used?: string[]; missed?: string[] } => ({ ...(used.length ? { used } : {}), ...(missed.length ? { missed } : {}) });

/** 后台报的位置：从前往后、互不重叠、都在译文里面；有一处不对就从那里起都不要 */
function sanitizeMarks(v: unknown, length: number): XMark[] {
  const out: XMark[] = [];
  let at = 0;
  for (const m of Array.isArray(v) ? (v as unknown[]).slice(0, X_TRANSLATE.maxMarks) : []) {
    const [from, to] = Array.isArray(m) ? (m as unknown[]) : [];
    if (!Number.isInteger(from) || !Number.isInteger(to) || (from as number) < at || (to as number) <= (from as number) || (to as number) > length) break;
    out.push([from as number, to as number]);
    at = to as number;
  }
  return out;
}

/** 译文按位置切开，拼起来还是原来的字；mark = 这一截是按术语表换上的 */
export function markedPieces(text: string, marks: readonly XMark[]): { text: string; mark: boolean }[] {
  const out: { text: string; mark: boolean }[] = [];
  let at = 0;
  for (const [from, to] of marks) {
    if (from > at) out.push({ text: text.slice(at, from), mark: false });
    out.push({ text: text.slice(from, to), mark: true });
    at = to;
  }
  if (at < text.length) out.push({ text: text.slice(at), mark: false });
  return out;
}

const REASONS = ['no_api', 'llm_off', 'llm', 'need_download', 'unsupported', 'failed'] as const;

function sanitizeBill(raw: unknown): XTranslateBill | undefined {
  const { model, usd, estimatedPrice } = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof XTranslateBill, unknown>>;
  return typeof model === 'string' && typeof usd === 'number' && Number.isFinite(usd) && usd >= 0 ? { model: clip(model, 80), usd, estimatedPrice: estimatedPrice === true } : undefined;
}

/** 页面脚本收到的回答；count = 问了几块。对不上的当出错 */
export function sanitizeXTranslateReply(raw: unknown, count: number): XTranslateReply {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { parts?: unknown; dropped?: unknown; bill?: unknown };
  if (r.dropped === 'off' || r.dropped === 'superseded') return { dropped: r.dropped };
  const parts = Array.isArray(r.parts) ? (r.parts as unknown[]) : [];
  const bill = sanitizeBill(r.bill);
  return {
    ...(bill ? { bill } : {}),
    parts: Array.from({ length: count }, (_, i): XSegmentReply => {
      const p = (parts[i] && typeof parts[i] === 'object' ? parts[i] : {}) as { ok?: unknown; text?: unknown; reason?: unknown; why?: unknown; used?: unknown; missed?: unknown; marks?: unknown; slang?: unknown };
      if (p.ok === true && typeof p.text === 'string') {
        const marks = sanitizeMarks(p.marks, p.text.length);
        const slang = sanitizeXSlang(p.slang);
        return { ok: true, text: p.text, ...withTerms(terms(p.used), terms(p.missed)), ...(marks.length ? { marks } : {}), ...(slang.length ? { slang } : {}) };
      }
      return { ok: false, reason: REASONS.find((x) => x === p.reason) ?? 'failed', ...(typeof p.why === 'string' && p.why ? { why: clip(p.why, X_TRANSLATE.maxWhyChars) } : {}) };
    }),
  };
}

// ── 译一块 ──

const hasLetters = (s: string): boolean => /\p{L}/u.test(s);

/** 要原样留着的几处，译文里少了哪几处，照原文的先后（长的先找，免得 @ab 顶了 @a 的数） */
function lostKeeps(translated: string, keeps: readonly string[]): string[] {
  let rest = translated;
  const lost = new Set<number>();
  for (const [i, k] of [...keeps.entries()].sort(([, a], [, b]) => b.length - a.length)) {
    const at = rest.indexOf(k);
    if (at < 0) lost.add(i);
    else rest = `${rest.slice(0, at)}\u0000${rest.slice(at + k.length)}`;
  }
  return keeps.filter((_, i) => lost.has(i));
}

/** 要原样留着的几处，在译文里是不是一处不少 */
export const keepsAll = (translated: string, keeps: readonly string[]): boolean => !lostKeeps(translated, keeps).length;

/** 译一小段纯文字，前后的空白留着；没有字母的（标点、表情、数字）原样 */
async function translatePiece(text: string, translate: (t: string) => Promise<string>): Promise<string> {
  if (!hasLetters(text)) return text;
  const [, head = '', body = '', tail = ''] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text) ?? [];
  return head + (await translate(body)).trim() + tail;
}

/** 译一行：开头、末尾要留着的（"@某某 …"、"… #话题 链接"）先放一边；中间的连着一起译，译丢了就切开分段译 */
async function translateLine(line: readonly XRun[], translate: (t: string) => Promise<string>): Promise<string> {
  const plain = (r: XRun): boolean => !r.keep && hasLetters(r.text);
  const first = line.findIndex(plain);
  if (first < 0) return line.map((r) => r.text).join('');
  const last = line.findLastIndex(plain);
  const join = (runs: readonly XRun[]): string => runs.map((r) => r.text).join('');
  const middle = line.slice(first, last + 1);
  const keeps = middle.filter((r) => r.keep).map((r) => r.text);
  let out = await translatePiece(join(middle), translate);
  if (!keepsAll(out, keeps)) {
    out = '';
    for (const r of middle) out += r.keep ? r.text : await translatePiece(r.text, translate);
  }
  return join(line.slice(0, first)) + out + join(line.slice(last + 1));
}

// ── 术语（DECISIONS §135）──

/** 切出了术语的一行：term 是这一段命中的词和它该有的译法 */
type Piece = XRun & { term?: { source: string; target: string } };

function splitTerms(line: readonly XRun[], find: XTermFinder): Piece[] {
  return line.flatMap((r): Piece[] => {
    if (r.keep) return [r];
    const out: Piece[] = [];
    let at = 0;
    for (const { from, to, source, target } of find(r.text)) {
      if (from > at) out.push({ text: r.text.slice(at, from), keep: false });
      out.push({ text: r.text.slice(from, to), keep: false, term: { source, target } });
      at = to;
    }
    if (at < r.text.length) out.push({ text: r.text.slice(at), keep: false });
    return out;
  });
}

const words = (s: string): string[] => s.toLowerCase().match(/\p{L}{3,}/gu) ?? [];
/** 看着像没译：原文里的词大半原样还在 */
function untranslated(original: string, out: string): boolean {
  const from = words(original);
  const left = new Set(words(out));
  return from.length >= 4 && from.filter((w) => left.has(w)).length >= from.length * 0.6;
}

const HAN = '[\\p{Script=Han}，。、：；！？（）「」《》]';
/** 换上的中文译法和旁边的中文之间不留空格（占位符、夹在英文里的中文，两边常带着空格回来） */
function tightenHan(text: string, targets: Iterable<string>): string {
  let out = text;
  for (const t of targets) {
    const esc = t.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
    if (/^\p{Script=Han}/u.test(t)) out = out.replace(new RegExp(`(?<=${HAN})[ \\u00a0]+(?=${esc})`, 'gu'), '');
    if (/\p{Script=Han}$/u.test(t)) out = out.replace(new RegExp(`(?<=${esc})[ \\u00a0]+(?=${HAN})`, 'gu'), '');
  }
  return out;
}

/** 占位符的字头：挑一个原文里没有的。像型号的大写字母加数字，翻译一般原样留着 */
const MARKS = ['ZQ', 'QX', 'XJ'];

/**
 * 译有术语的一行。两种办法依次试，都要核对得过：
 * ① 把词换成译法、当"要留着的"和整句一起译（和 @提及、话题标签同一套），看译法是不是还在；
 * ② 词换成占位符（ZQ1、ZQ2…）译，每个恰好回来一次才换成译法。译法和原文一样（保留英文）的词常要走这一条。
 * 都不行返回 undefined：由调用的人退回普通译文。占位符没有全部还原的译文绝不交出去。
 */
async function translateTermLine(line: readonly Piece[], translate: (t: string) => Promise<string>): Promise<string | undefined> {
  const solid = (r: Piece): boolean => !!r.term || (!r.keep && hasLetters(r.text));
  let first = line.findIndex(solid);
  let last = line.findLastIndex(solid);
  // 紧挨着术语的标点（"many agents."的句号）跟着一起译，不然译文末尾会留着英文句号
  while (first > 0 && !line[first - 1]!.keep) first--;
  while (last < line.length - 1 && !line[last + 1]!.keep) last++;
  const middle = line.slice(first, last + 1);
  const edges = (body: string): string => line.slice(0, first).map((r) => r.text).join('') + body + line.slice(last + 1).map((r) => r.text).join('');
  const targets = new Set(middle.flatMap((r) => r.term?.target ?? []));
  const direct = middle.map((r) => r.term?.target ?? r.text).join('');
  const rest = middle.filter((r) => !r.term && !r.keep).map((r) => r.text).join(' ');
  // 整行只有术语：不用译
  if (!hasLetters(rest)) return edges(direct);
  const keeps = middle.filter((r) => r.keep).map((r) => r.text);
  // 同一个词出现几次、译文合并着说的不算丢：每种译法至少在一处；链接、@、# 照旧一处不少
  const fine = (out: string): boolean => keepsAll(out, keeps) && [...targets].every((t) => out.includes(t)) && !untranslated(rest, out);

  const plain = await translatePiece(direct, translate);
  if (fine(plain)) return edges(tightenHan(plain, targets));

  const source = middle.map((r) => r.text).join('');
  const mark = MARKS.find((m) => !source.toUpperCase().includes(m) && ![...targets].some((t) => t.toUpperCase().includes(m)));
  if (!mark) return undefined;
  const slots: string[] = [];
  const masked = middle.map((r) => (r.term ? `${mark}${slots.push(r.term.target)}` : r.text)).join('');
  const seen = new Set<number>();
  let broken = false;
  const back = (await translatePiece(masked, translate)).replace(new RegExp(`${mark}\\s?(\\d+)`, 'gi'), (_, n: string) => {
    const target = slots[Number(n) - 1];
    if (target === undefined || seen.has(Number(n))) broken = true;
    seen.add(Number(n));
    return target ?? '';
  });
  if (broken || seen.size !== slots.length || back.toUpperCase().includes(mark) || !fine(back)) return undefined;
  return edges(tightenHan(back, targets));
}

const WORDISH = /[\p{Script=Latin}\p{N}]/u;
/** 换上的译法在这一行译文里的位置（长的先占）。链接、@、# 里面的不算；英文译法要是个整词，除非整行只有连着写的（strict：连着写的一律不算） */
function findTargets(line: string, targets: Iterable<string>, keeps: readonly string[], strict = false): XMark[] {
  const taken: XMark[] = [];
  const free = (from: number, to: number): boolean => taken.every(([a, b]) => to <= a || from >= b);
  const every = (s: string): XMark[] => {
    const at: XMark[] = [];
    for (let i = s ? line.indexOf(s) : -1; i >= 0; i = line.indexOf(s, i + s.length)) at.push([i, i + s.length]);
    return at;
  };
  for (const k of keeps) taken.push(...every(k));
  const out: XMark[] = [];
  const joined = (from: number, to: number): boolean => (WORDISH.test(line[from]!) && WORDISH.test(line[from - 1] ?? '')) || (WORDISH.test(line[to - 1]!) && WORDISH.test(line[to] ?? ''));
  for (const t of [...new Set(targets)].sort((a, b) => b.length - a.length)) {
    const all = every(t).filter(([from, to]) => free(from, to));
    const whole = all.filter(([from, to]) => !joined(from, to));
    const found = whole.length || strict ? whole : all;
    out.push(...found);
    taken.push(...found);
  }
  return out.sort(([a], [b]) => a - b);
}

/** 去掉多余的空行和首尾空白，位置跟着挪 */
function tidy(text: string, marks: readonly XMark[]): { text: string; marks: XMark[] } {
  const cuts = [...text.matchAll(/\n{3,}/g)].map((m): XMark => [m.index + 2, m.index + m[0].length]);
  const short = text.replace(/\n{3,}/g, '\n\n');
  const lead = short.length - short.trimStart().length;
  const shift = (at: number): number => at - lead - cuts.reduce((n, [from, to]) => n + (to <= at ? to - from : 0), 0);
  return { text: short.trim(), marks: marks.map(([from, to]) => [shift(from), shift(to)]) };
}

/** 按换行切成一行一行：一行一行译，原来的分段不乱 */
function linesOf(runs: readonly XRun[]): XRun[][] {
  const lines: XRun[][] = [[]];
  for (const r of runs) {
    r.text.split('\n').forEach((text, i) => {
      if (i) lines.push([]);
      if (text) lines.at(-1)!.push({ text, keep: r.keep });
    });
  }
  return lines;
}

/** 看俚语时的原文（DECISIONS §138）：一行一行，链接、@、# 各换成一个占位的字，前后的字不会连到一起 */
export const xSlangLines = (runs: readonly XRun[]): string[] => linesOf(runs).map((line) => line.map((r) => (r.keep ? '\uFFFC' : r.text)).join(''));

/** 找术语时看得到的原文：一行一行，链接、@、# 不算在内（要存一条术语时拿它核对，和翻译时找词看的是同一份） */
export const xTermTexts = (runs: readonly XRun[]): string[] => linesOf(runs).flatMap((line) => line.flatMap((r) => (r.keep ? [] : r.text)));

/**
 * 译一块。translate 译一小段；goOn 返回 false（又要译别的帖子了）时停下，返回 undefined；find 在原文里找术语（没有术语表时不给）。
 * used / missed 是换上了的、命中了但没换成的词（术语表里的原文词）；marks 是换上的译法在译文里的位置，没换成的行没有
 */
export async function translateBlock(
  runs: readonly XRun[],
  translate: (t: string) => Promise<string>,
  { goOn = () => true, find }: { goOn?: (() => boolean) | undefined; find?: XTermFinder | undefined } = {},
): Promise<{ text: string; used?: string[]; missed?: string[]; marks?: XMark[] } | undefined> {
  const out: string[] = [];
  const used = new Set<string>();
  const missed = new Set<string>();
  const marks: XMark[] = [];
  let at = 0;
  for (const line of linesOf(runs)) {
    if (!goOn()) return undefined;
    const pieces = find ? splitTerms(line, find) : [];
    const hits = pieces.flatMap((p) => p.term?.source ?? []);
    // 带着术语译出错（例如这一对语言不认夹进去的字）也按没换成算：真是译不了的，下面普通译法会再报一次
    const done = hits.length ? await translateTermLine(pieces, translate).catch(() => undefined) : undefined;
    for (const h of hits) (done === undefined ? missed : used).add(h);
    if (done === undefined && !goOn()) return undefined;
    if (done !== undefined) {
      const targets = new Set(pieces.flatMap((p) => p.term?.target ?? []));
      for (const [from, to] of findTargets(done, targets, line.flatMap((r) => (r.keep ? r.text : [])))) marks.push([at + from, at + to]);
    }
    const text = done ?? (await translateLine(line, translate));
    out.push(text);
    at += text.length + 1;
  }
  const whole = tidy(out.join('\n'), marks);
  return { text: whole.text, ...withTerms([...used], [...missed]), ...(whole.marks.length ? { marks: whole.marks } : {}) };
}

// ── 用大模型译（只有 Firefox 版，DECISIONS §142、§143）──

/** 正文里出现了的一条术语（原文词 + 译法各算一条），排第几就是标签上的几号 */
export interface XLlmTerm {
  source: string;
  target: string;
  /** 帖子里实际的写法（agent、Agents），长的在前 */
  words: string[];
  /** 出现了几处 */
  count: number;
}

/** 交给大模型的一块。head / tail 是开头、末尾本来就原样留着的那些，不发出去，译完接回来 */
export interface XLlmAsk {
  head: string;
  /** 发出去的正文：每处术语用一对标签包着（<t1>JEPA</t1>），译回来由程序把标签换成译法 */
  text: string;
  tail: string;
  keeps: string[];
  /** 标签名：正文里没有的那种写法 */
  tag: string;
  terms: XLlmTerm[];
  /** 每种译法在几行里该有 */
  lines: Map<string, number>;
}

const LT = '(?:[<＜]|&lt;)';
const GT = '(?:[>＞]|&gt;)';

export function askLlm(runs: readonly XRun[], find: XTermFinder | undefined): XLlmAsk {
  const solid = (r: XRun): boolean => !r.keep && hasLetters(r.text);
  const join = (part: readonly XRun[]): string => part.map((r) => r.text).join('');
  const terms: XLlmTerm[] = [];
  const lines = new Map<string, number>();
  let tag = 't';
  const first = runs.findIndex(solid);
  if (first < 0) return { head: join(runs), text: '', tail: '', keeps: [], tag, terms, lines };
  const last = runs.findLastIndex(solid);
  const middle = runs.slice(first, last + 1);
  while (new RegExp(`${LT}\\s*/?\\s*${tag}\\d`, 'iu').test(join(middle))) tag += 't';
  const tagged = (r: Piece): string => {
    if (!r.term) return r.text;
    const { source, target } = r.term;
    let term = terms.find((t) => t.source === source && t.target === target);
    if (!term) terms.push((term = { source, target, words: [], count: 0 }));
    term.count++;
    if (!term.words.includes(r.text)) term.words = [...term.words, r.text].sort((a, b) => b.length - a.length);
    const name = `${tag}${terms.indexOf(term) + 1}`;
    return `<${name}>${r.text}</${name}>`;
  };
  const body = linesOf(middle).map((line) => {
    const pieces: Piece[] = find ? splitTerms(line, find) : line;
    for (const target of new Set(pieces.flatMap((r) => r.term?.target ?? []))) lines.set(target, (lines.get(target) ?? 0) + 1);
    return pieces.map(tagged).join('');
  });
  const [, lead = '', text = '', trail = ''] = /^(\s*)([\s\S]*?)(\s*)$/.exec(body.join('\n')) ?? [];
  return { head: join(runs.slice(0, first)) + lead, text, tail: trail + join(runs.slice(last + 1)), keeps: middle.filter((r) => r.keep).map((r) => r.text), tag, terms, lines };
}

/** 译文的一截：文字，或一处换上的术语 */
type LlmPiece = string | XLlmTerm;

const loose = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
/** 译法的几种走样写法（大小写、空格、全角半角标点）都认，换回你定的那一份 */
function looseTarget(target: string): RegExp {
  const one = (ch: string): string => {
    const code = ch.codePointAt(0)!;
    const twin = code > 0x20 && code < 0x7f ? code + 0xfee0 : code > 0xff00 && code < 0xff5f ? code - 0xfee0 : undefined;
    const esc = (c: string): string => c.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
    return twin === undefined ? esc(ch) : `(?:${esc(ch)}|${esc(String.fromCodePoint(twin))})`;
  };
  return new RegExp([...target.replace(/\s+/g, '')].map(one).join('\\s*'), 'giu');
}
/** 一段译文里写着的译法（走样的也算）：写法 → 哪几条术语 */
function writtenTargets(text: string, terms: readonly XLlmTerm[]): Map<string, XLlmTerm[]> {
  const out = new Map<string, XLlmTerm[]>();
  for (const t of terms) for (const w of new Set(text.match(looseTarget(t.target)) ?? [])) out.set(w, [...(out.get(w) ?? []), t]);
  return out;
}

/** 一对标签里的字 → 换上译法。里面多半就是原词；连着多抄进来的字留在外面；像整句的不换（换了会丢内容） */
function inTag(inner: string, term: XLlmTerm): LlmPiece[] {
  const x = inner.trim();
  const low = x.toLowerCase();
  const at = (words: Iterable<string>): XMark | undefined => (low.length === x.length ? findTargets(low, [...words].map((w) => w.toLowerCase()), [], true)[0] : undefined);
  const hit = at(writtenTargets(x, [term]).keys()) ?? at([...term.words, term.source]);
  if (hit) {
    const after = x.slice(hit[1]);
    return [x.slice(0, hit[0]), term, loose(after).length > 1 && loose(term.target).includes(loose(after)) ? '' : after];
  }
  const short = x.length <= Math.max(12, term.target.length * 2, term.words[0]!.length * 2) && !/[\n，。！？；!?;]/.test(x);
  return short ? [term] : [inner];
}

/** 按标签切开。没配上对的、编号不对的标签去掉，里面的字留着：译文里绝不露出标签 */
function readTags(answer: string, { tag, terms }: XLlmAsk): LlmPiece[] {
  const tags = [...answer.matchAll(new RegExp(`${LT}\\s*(/?)\\s*${tag}(\\d{1,4})\\s*(/?)\\s*${GT}`, 'giu'))];
  const out: LlmPiece[] = [];
  let at = 0;
  for (let i = 0; i < tags.length; i++) {
    const m = tags[i]!;
    out.push(answer.slice(at, m.index));
    at = m.index + m[0].length;
    const term = terms[Number(m[2]) - 1];
    if (!term || m[1]) continue;
    const next = tags[i + 1];
    if (next?.[1] && next[2] === m[2] && !m[3]) {
      out.push(...inTag(answer.slice(at, next.index), term));
      at = next.index + next[0].length;
      i++;
    } else if (m[3] || !/^[\p{L}\p{N}]/u.test(answer.slice(at))) out.push(term); // 只写了一个空标签
  }
  return [...out, answer.slice(at)];
}

/** 把一截文字里的几处换成术语 */
function cutOut(text: string, at: readonly XMark[], termAt: (word: string) => XLlmTerm | undefined): LlmPiece[] {
  const out: LlmPiece[] = [];
  let from = 0;
  for (const [a, b] of at) {
    const term = termAt(text.slice(a, b));
    if (!term) continue;
    out.push(text.slice(from, a), term);
    from = b;
  }
  return [...out, text.slice(from)];
}

/** 换上的译法后面紧跟着一个括号、里面的字译法里已经有了：是大模型顺手加的注，去掉 */
const echo = (after: string, target: string): string => {
  const m = /^\s*[(（]([^()（）]*)[)）]/.exec(after);
  return m && loose(m[1]!).length > 1 && loose(target).includes(loose(m[1]!)) ? after.slice(m[0].length) : after;
};

/**
 * 大模型译回来的一块 → 译文。术语由程序换上，不靠大模型把译法一字不差地写出来（§143），依次看：
 * ① 标签在：整个换成译法，不管里面写了什么；② 标签丢了、译法写在译文里：认下来；③ 标签丢了、原词还留在译文里：换成译法，最多补上丢了的那几处。
 * 三样都没有（标签丢了，又用了自己的译法）才算没换成，照旧在浮层里写明。换上的位置就是底色的位置，不用再到译文里找。
 * 漏掉的链接、@、# 补在后面（一处不丢，位置可能不对）——为一处标签再花一次钱、再等一轮不值得。空的译文返回 undefined
 */
export function readLlm(ask: XLlmAsk, answer: string): { text: string; used?: string[]; missed?: string[]; marks?: XMark[] } | undefined {
  const raw = wellFormed(clip(answer, X_TRANSLATE.maxLlmChars)).replace(/\r\n?/g, '\n').trim();
  let pieces = readTags(raw, ask);
  if (ask.text && !pieces.some((p) => typeof p !== 'string' || p.trim())) return undefined;
  const { terms, keeps } = ask;
  const count = (of: (t: XLlmTerm) => boolean): number => pieces.filter((p) => typeof p !== 'string' && of(p)).length;
  const inTexts = (work: (text: string) => LlmPiece[]): LlmPiece[] => pieces.flatMap((p) => (typeof p === 'string' ? work(p) : [p]));
  pieces = inTexts((text) => {
    const written = writtenTargets(text, terms);
    return cutOut(text, findTargets(text, written.keys(), keeps), (w) => written.get(w)?.[0]);
  });
  // 只认拉丁字母、数字开头结尾的词：一两个汉字（日语帖的词）在中文译文里太容易误套
  const left = new Map(terms.map((t) => [t, t.count - count((p) => p.target === t.target)]));
  const latin = (w: string): boolean => WORDISH.test(w[0]!) && WORDISH.test(w.at(-1)!);
  const wordsOf = (t: XLlmTerm): string[] => [...t.words, t.source].filter(latin);
  pieces = inTexts((text) =>
    cutOut(text, findTargets(text, terms.filter((t) => left.get(t)! > 0).flatMap(wordsOf), keeps, true), (w) => {
      const term = terms.find((t) => left.get(t)! > 0 && wordsOf(t).includes(w));
      if (term) left.set(term, left.get(term)! - 1);
      return term;
    }),
  );
  const lost = lostKeeps(pieces.map((p) => (typeof p === 'string' ? p : '\u0000')).join(''), keeps);
  if (lost.length) pieces.push(` ${lost.join(' ')}`);

  let body = '';
  const marks: XMark[] = [];
  const solid = pieces.filter((p) => p !== '');
  solid.forEach((p, i) => {
    if (typeof p !== 'string') {
      // 防着构造出来的正文让译文无限变长
      const target = marks.length < X_TRANSLATE.maxMarks ? p.target : p.source;
      if (target === p.target) marks.push([body.length, body.length + target.length]);
      body += target;
      return;
    }
    // 中文译法和旁边的中文之间不留空格，和本机译的一样
    const [before, after] = [solid[i - 1], solid[i + 1]];
    let text = p;
    if (before && typeof before !== 'string') {
      text = echo(text, before.target);
      if (/\p{Script=Han}$/u.test(before.target)) text = text.replace(new RegExp(`^[ \\u00a0]+(?=${HAN})`, 'u'), '');
    }
    if (after && typeof after !== 'string' && /^\p{Script=Han}/u.test(after.target)) text = text.replace(new RegExp(`(?<=${HAN})[ \\u00a0]+$`, 'u'), '');
    body += text;
  });
  const used = new Set<string>();
  const missed = new Set<string>();
  for (const t of terms) {
    const n = count((p) => p.target === t.target);
    if (n) used.add(t.source);
    // 和本机译的一样，按行算：这个词在几行里出现，译文里至少要有几处
    if (n < (ask.lines.get(t.target) ?? 1)) missed.add(t.source);
  }
  const whole = tidy(ask.head + body + ask.tail, marks.map(([from, to]) => [from + ask.head.length, to + ask.head.length]));
  return { text: whole.text, ...withTerms([...used], [...missed]), ...(whole.marks.length ? { marks: whole.marks } : {}) };
}

// ── 浮层放哪儿 ──

export interface XRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
const G = X_TRANSLATE.gapPx;
const clamp = (v: number, min: number, max: number): number => Math.max(min, Math.min(v, max));

/** 一块空地；side = 在要避开的东西的哪一边 */
interface Zone extends XRect {
  side: 'right' | 'left' | 'below' | 'above';
}

/** 浮层放好的样子 */
export interface XSpot {
  left: number;
  top: number;
  width: number;
  height: number;
  /** 全文放不下，里面要滚动 */
  scrolls: boolean;
  /** 放在卡片左右，没盖着任何帖子 */
  beside: boolean;
  /** 放在上面、下沿靠着正文：变高时往上长，下沿不动 */
  up: boolean;
}

interface View {
  width: number;
  height: number;
}

const zonesAround = (r: XRect, view: View): Record<Zone['side'], Zone> => {
  const all = { left: G, top: G, right: view.width - G, bottom: view.height - G };
  return {
    right: { ...all, side: 'right', left: Math.max(G, r.right + G) },
    left: { ...all, side: 'left', right: Math.min(all.right, r.left - G) },
    below: { ...all, side: 'below', top: Math.max(G, r.bottom + G) },
    above: { ...all, side: 'above', bottom: Math.min(all.bottom, r.top - G) },
  };
};

/** 从 from 一档一档加宽到 to */
function widths(from: number, to: number): number[] {
  const out = [Math.min(from, to)];
  while (out.at(-1)! < to) out.push(Math.min(to, Math.ceil(out.at(-1)! * X_TRANSLATE.widenBy)));
  return out;
}

/**
 * 放在哪儿、多宽多高（DECISIONS §149）：找第一处放得下全文的，放得下就不滚动。heightAt = 这么宽时全文多高。
 * 依次避开：整张卡片（右 → 左 → 下 → 上）→ 正文和鼠标（下 → 上 → 右 → 左）→ 只避开鼠标，挑盖住正文最少的 → 整个屏幕。
 * 每一处都从平常的宽度开始，放不下才加宽；前两步先只加到好读的宽度，都不行再加到头。
 * 整个屏幕都放不下才滚动：高度用满，放在卡片旁边或鼠标旁边，留出地方让鼠标移得开。
 */
export function placeXTranslation(p: { heightAt: (width: number) => number; card: XRect; text: readonly XRect[]; pointer: { x: number; y: number }; view: View }): XSpot {
  const { card, view, pointer } = p;
  const known = new Map<number, number>();
  const heightAt = (w: number): number => {
    const h = known.get(w) ?? p.heightAt(w);
    known.set(w, h);
    return h;
  };
  const texts = p.text.filter((r) => r.bottom > 0 && r.top < view.height);
  const dot = { left: pointer.x - G, top: pointer.y - G, right: pointer.x + G, bottom: pointer.y + G };
  const busy = [...texts, dot];
  const reading = { left: Math.min(...busy.map((r) => r.left)), top: Math.min(...busy.map((r) => r.top)), right: Math.max(...busy.map((r) => r.right)), bottom: Math.max(...busy.map((r) => r.bottom)) };
  const whole: Zone = { left: G, top: G, right: view.width - G, bottom: view.height - G, side: 'below' };
  const least = Math.min(X_TRANSLATE.minSideWidthPx, view.width - G * 2);
  const wide = (z: Zone): number => Math.floor(z.right - z.left);
  const tall = (z: Zone): number => z.bottom - z.top;
  const lying = (z: Zone): boolean => z.side === 'below' || z.side === 'above';

  /** 这块空地里放得下全文的最窄的宽度 */
  const fit = (z: Zone, cap: number): number | undefined => {
    if (wide(z) < least || tall(z) <= 0) return undefined;
    const from = Math.min(wide(z), lying(z) ? Math.max(X_TRANSLATE.minSideWidthPx, card.right - card.left) : X_TRANSLATE.maxWidthPx);
    return widths(from, Math.max(from, Math.min(wide(z), cap))).find((w) => heightAt(w) <= tall(z));
  };
  /** 在这块空地里放哪儿：靠着要避开的那一边、和正文对齐的排在最前面；会盖住正文时挑盖得最少的 */
  const put = (z: Zone, width: number, beside = false): XSpot & { covers: number } => {
    const height = Math.min(heightAt(width), tall(z));
    const ends = { x: [z.left, z.right - width], y: [z.top, z.bottom - height] };
    const xs = lying(z) ? [clamp(card.left, z.left, z.right - width), ...ends.x] : z.side === 'left' ? ends.x.reverse() : ends.x;
    const ys = z.side === 'above' ? ends.y.reverse() : z.side === 'below' ? ends.y : [clamp(p.text[0]?.top ?? card.top, z.top, z.bottom - height), ...ends.y];
    const [best] = ys
      .flatMap((top) => xs.map((left) => ({ left, top })))
      .map((s) => ({ ...s, covers: texts.reduce((n, r) => n + Math.max(0, Math.min(r.right, s.left + width) - Math.max(r.left, s.left)) * Math.max(0, Math.min(r.bottom, s.top + height) - Math.max(r.top, s.top)), 0) }))
      .sort((a, b) => a.covers - b.covers);
    return { ...best!, width, height, scrolls: heightAt(width) > height, beside, up: z.side === 'above' };
  };

  const byCard = zonesAround(card, view);
  const byText = zonesAround(reading, view);
  const byPointer = zonesAround(dot, view);
  const caps = [X_TRANSLATE.readableWidthPx, Infinity];
  for (const cap of caps) {
    for (const z of [byCard.right, byCard.left, byCard.below, byCard.above, byText.below, byText.above, byText.right, byText.left]) {
      const width = fit(z, cap);
      if (width !== undefined) return put(z, width, z === byCard.right || z === byCard.left);
    }
  }
  for (const cap of caps) {
    const [best] = [byPointer.below, byPointer.above, byPointer.right, byPointer.left]
      .flatMap((z) => {
        const width = fit(z, cap);
        return width === undefined ? [] : put(z, width);
      })
      .sort((a, b) => a.covers - b.covers);
    if (best) return best;
  }
  const width = fit(whole, Infinity);
  if (width !== undefined) return put(whole, width);

  const wider = (a: Zone, b: Zone): Zone => (wide(b) > wide(a) ? b : a);
  const clear = wider(byCard.right, byCard.left);
  if (wide(clear) >= X_TRANSLATE.maxWidthPx) return put(clear, wide(clear), true);
  const near = wider(byPointer.right, byPointer.left);
  if (wide(near) >= least) return put(near, wide(near));
  const strip = tall(byPointer.above) > tall(byPointer.below) ? byPointer.above : byPointer.below;
  return put(strip, wide(strip));
}

/**
 * 你在浮层里点过东西之后（填术语、看解释、存好重译），内容变高变矮都不再搬家：从 home（弹出来时放的地方）往外长——先往下（放在上面的往上），
 * 到头了整个往回挪，比屏幕还高才加宽，再不行才滚动。内容变回来，位置也回来。
 */
export function growXTranslation(p: { home: XSpot; heightAt: (width: number) => number; view: View }): XSpot {
  const { home, view } = p;
  const room = view.height - G * 2;
  const full = Math.max(1, Math.floor(view.width - G * 2));
  const from = Math.min(home.width, full);
  const width = widths(from, full).find((w) => p.heightAt(w) <= room) ?? from;
  const all = p.heightAt(width);
  const height = Math.min(all, room);
  return {
    ...home,
    left: clamp(home.left, G, Math.max(G, view.width - G - width)),
    top: clamp(home.up ? home.top + home.height - height : home.top, G, Math.max(G, view.height - G - height)),
    width,
    height,
    scrolls: all > height,
  };
}

// ── 界面上的话 ──

/** 这一块没译成时怎么说（浮层里写，设置入口另放一个按钮）。why = 大模型没译成的原因 */
export function xTranslateProblem(reason: Exclude<XSegmentReply, { ok: true }>['reason'], source: string, target: string, why?: string): string {
  const pair = `${xLangName(source)} → ${xLangName(target, true)}`;
  switch (reason) {
    case 'llm_off':
      return 'Firefox 没有给扩展用的本机翻译。到设置页打开「用大模型译」就能译：用你自己的 API Key，这条正文会发给你选的大模型，一次通常不到 $0.001。没打开之前什么都不发。';
    case 'llm':
      return `大模型没译成：${why ?? '原因不明，移开再停上来会重试'}`;
    case 'no_api':
      return '这个浏览器没有自带的本机翻译（要电脑版 Chrome 138 或更新的版本），悬停翻译用不了。';
    case 'need_download':
      return `还没下载「${pair}」的本机语言包。悬停时不会自动下载，到设置页点一下就能启用。`;
    case 'unsupported':
      return (X_TRANSLATE.languages as readonly string[]).includes(source)
        ? `Chrome 说「${pair}」现在用不了：可能是磁盘空间不够，或者这项功能被关掉了。`
        : `Chrome 的本机翻译不支持「${pair}」。`;
    case 'failed':
      return '本机翻译没译成。移开再停上来会重试；一直这样就到设置页看看语言包。';
  }
}
