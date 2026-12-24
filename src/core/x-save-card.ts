// X 解读「存为 PNG」（2026-12-25 新增，见 DECISIONS §139）的纯逻辑：不碰页面、不碰画布，可以脱离浏览器单独测。
// - xSaveSections：屏幕上现在显示的那几样 → 图里写哪几段话。缺的照实写缺了什么，不留白也不补。
// - breakLines：折行。中日韩逐字可断、别的按词断，标点不落在行首 / 行尾，组合表情不切开，长网址硬切；一个字都不丢。
// - layoutXCard：量好每一行放在哪儿、整张图多高。量字宽的办法由外面给（页面上是画布，测试里是假的）。
// - 译文里按术语表换上的译法加底色（§137）：位置就用悬停翻译交来的那一份（marks），这里只跟着折行挪，不拿词去译文里找。
// 帖子、译文、大模型写的、搜来的标题都是不可信输入：全程只当文字，先去掉控制字符（含能把一行字倒过来排的那几个）。

import { X_SAVE } from '../config/defaults';
import { wellFormed } from './text';
import { formatDateTime } from './time';
import { X_AUTHOR_LABEL, xAuthorNote, xAuthorWhyNote, type XAuthorReply } from './x-author';
import { X_INTERPRET_LINES, xCostNote, type XBadge, type XInterpretReply } from './x-context';
import type { XMark } from './x-translate';

// ── 图里写什么 ──

/** 帖子（或它引用的那一条）从页面上读到的样子 */
export interface XSavePost {
  name: string;
  /** 用户名（不带 @） */
  handle: string;
  text: string;
  /** 正文在页面上折叠着，只读到露出来的部分 */
  truncated: boolean;
  /** 带图片 / 视频（图里不画，注明一句） */
  media: boolean;
}

/** 作者背景现在是什么情况：和解读区里显示的一一对应 */
export type XSaveAuthor =
  | { status: 'done'; reply: Extract<XAuthorReply, { ok: true }> }
  | { status: 'failed'; message: string }
  /** 解读这一条时开关还关着，之后也没有查 */
  | { status: 'none' }
  /** 没读到 @用户名，没法查 */
  | { status: 'no-handle' };

/** 悬停翻译已经译好的一条（只读标签页内存里现成的） */
export interface XSavedTranslation {
  parts: { role: 'post' | 'quote'; /** 没译成的那一块是 undefined */ text: string | undefined; why?: string; /** 按术语表换上的译法在 text 里的位置；「高亮术语」关着时没有 */ marks?: readonly XMark[] }[];
  /** 引用的那一条是谁发的（不带 @） */
  quoteHandle: string;
  /** 浮层最下面那行小字里的几样：什么译成什么、在哪儿译的、按哪些术语…… */
  notes: string[];
}

export interface XSaveInput {
  badges: readonly XBadge[];
  post: XSavePost;
  /** 发布时间（毫秒）；算不出来是 0 */
  postedAt: number;
  quote?: XSavePost;
  reply: Extract<XInterpretReply, { ok: true }>;
  /** 这一次解读是什么时候出来的（毫秒） */
  interpretedAt: number;
  /** 作者背景在设置里关着时没有这一项（屏幕上也没有） */
  author?: XSaveAuthor;
  translation?: XSavedTranslation;
  timeZone: string;
}

/** C0 / C1 控制字符（换行、制表符另外处理）、排版方向的强制覆盖和隔离符、不占位置的格式符 */
const CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g;

/** 画之前收拾一遍：换行统一、去掉控制字符、叠得太多的附加符号只留几个（不然会画到别的行上） */
export function xSaveText(text: string): string {
  return wellFormed(text)
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/\t/g, ' ')
    .replace(CONTROLS, '')
    .replace(/(\p{M}{8})\p{M}+/gu, '$1')
    .replace(/[^\S\n]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * xSaveText 收拾过之后，原来的位置挪到了哪儿。收拾只会去掉字、或者一个换一个（制表符换空格、几种换行统一），所以照着原文往下对一遍就行
 */
export function xSaveMarks(text: string, marks: readonly XMark[]): XMark[] {
  const clean = xSaveText(text);
  if (clean === text) return [...marks];
  const same = (raw: string, out: string): boolean => raw === out || (out === ' ' && raw === '\t') || (out === '\n' && /[\r\u2028\u2029]/.test(raw)) || out === '\ufffd';
  /** 原文第 i 个字之前，收拾完还剩几个字 */
  const kept = [0];
  let at = 0;
  for (let i = 0; i < text.length; i++) {
    if (at < clean.length && same(text[i]!, clean[at]!)) at++;
    kept.push(at);
  }
  return marks.map(([from, to]): XMark => [kept[from] ?? at, kept[to] ?? at]).filter(([from, to]) => to > from);
}

/** 只占一行的东西（名字、标题）：换行也压成空格 */
const oneLine = (text: string): string => xSaveText(text).replace(/\s+/g, ' ').trim();

/**
 * 文件名：X_<用户名>_<发布时间，本机时区，精确到分>.png。用户名只留 X 允许的字符（字母、数字、下划线）；
 * 帖子 ID 太老、不带时间时用帖子 ID 代替，不拿别的时间充数
 */
export function xSaveFileName(handle: string, postedAt: number, id: string, timeZone: string): string {
  const who = handle.replace(/[^A-Za-z0-9_]/g, '').slice(0, 15) || 'unknown';
  const when = postedAt > 0 ? formatDateTime(postedAt, timeZone).replace(/\D/g, '') : id.replace(/\D/g, '').slice(0, 25) || 'unknown';
  return `X_${who}_${when}.png`;
}

type Tone = 'text' | 'muted';
type TypeName = keyof typeof X_SAVE.type;

/** 图里的一段：一种字、一段文字。gap = 和上一段隔多远 */
export interface XSaveLine {
  type: TypeName;
  tone: Tone;
  text: string;
  gap: number;
  /** 这几截加底色（在 text 里的位置） */
  marks?: readonly XMark[];
}
/** 图里的一块。plain = 直接写在底上；outline = 描边的框（引用的原帖）；panel = 有底色的框（译文、解读） */
export type XSaveBlock = { kind: 'badges'; badges: readonly XBadge[] } | { kind: 'plain' | 'outline' | 'panel'; name: string; lines: XSaveLine[] } | { kind: 'rule' };

const TRUNCATED = '注：正文在页面上折叠着，只存了露出来的部分';

/** 屏幕上现在显示的 → 图里从上到下的几块 */
export function xSaveSections(d: XSaveInput): XSaveBlock[] {
  const line = (type: TypeName, tone: Tone, text: string, gap = 0): XSaveLine => ({ type, tone, text: type === 'name' || type === 'heading' || type === 'meta' ? oneLine(text) : xSaveText(text), gap });
  const handle = (h: string): string => (h ? `@${h}` : '');

  const post: XSaveLine[] = [
    line('name', 'text', d.post.name || handle(d.post.handle)),
    line('meta', 'muted', [d.post.name && handle(d.post.handle), d.postedAt > 0 ? formatDateTime(d.postedAt, d.timeZone) : '发布时间没读到'].filter(Boolean).join(' · '), 4),
    ...(d.post.text.trim() ? [line('body', 'text', d.post.text, 28)] : []),
    ...(d.post.media ? [line('note', 'muted', '（帖子带的图片或视频没有画进来）', 20)] : []),
    ...(d.post.truncated ? [line('note', 'muted', TRUNCATED, 12)] : []),
  ];
  const blocks: XSaveBlock[] = [{ kind: 'badges', badges: d.badges }, { kind: 'plain', name: 'post', lines: post }];

  if (d.quote) {
    const q = d.quote;
    blocks.push({
      kind: 'outline',
      name: 'quote',
      lines: [
        line('meta', 'muted', `引用 ${[q.name, handle(q.handle)].filter(Boolean).join(' ') || '的帖子'}`),
        ...(q.text.trim() ? [line('text', 'text', q.text, 10)] : []),
        ...(q.media ? [line('note', 'muted', '（引用的帖子带的图片或视频没有画进来）', 12)] : []),
        ...(q.truncated ? [line('note', 'muted', TRUNCATED, 8)] : []),
      ],
    });
  }

  const t = d.translation;
  if (t) {
    const several = t.parts.length > 1 || t.parts[0]?.role === 'quote';
    const lines: XSaveLine[] = [line('heading', 'text', '译文')];
    for (const p of t.parts) {
      if (several) lines.push(line('meta', 'muted', p.role === 'post' ? '正文' : t.quoteHandle ? `引用 @${t.quoteHandle}` : '引用的帖子', 14));
      lines.push(p.text === undefined ? line('note', 'muted', p.why ?? '这一块没有译成', 6) : { ...line('text', 'text', p.text, 6), ...(p.marks?.length ? { marks: xSaveMarks(p.text, p.marks) } : {}) });
    }
    if (t.notes.length) lines.push(line('note', 'muted', t.notes.join(' · '), 14));
    blocks.push({ kind: 'panel', name: 'translation', lines });
  }

  const told: XSaveLine[] = [];
  for (const { key, label } of X_INTERPRET_LINES) told.push(line('heading', 'text', label, told.length ? 30 : 0), line('text', 'text', d.reply.lines[key], 6));
  for (const gap of d.reply.gaps) told.push(line('note', 'muted', `注：缺少上下文——${gap}`, 14));
  blocks.push({ kind: 'panel', name: 'interpretation', lines: told });

  const foot: string[] = [`三项解读：${xCostNote(d.reply)}`];
  const a = d.author;
  if (a) {
    const who: XSaveLine[] = [line('heading', 'text', X_AUTHOR_LABEL)];
    if (a.status === 'done') {
      const r = a.reply;
      who.push(line('text', 'text', `@${r.handle}——${r.summary}`, 6));
      if (r.sources.length) {
        who.push(line('meta', 'muted', '来源', 20));
        r.sources.forEach((s, i) => who.push(line('note', 'muted', `${i + 1}. ${oneLine(s.title === s.site ? s.site : `${s.title}（${s.site}）`)}`, 6)));
      }
      const why = xAuthorWhyNote(r);
      if (why) who.push(line('note', 'muted', why, 14));
      foot.push(xAuthorNote(r));
    } else {
      const says = a.status === 'failed' ? `没查成：${a.message}` : a.status === 'none' ? '这一条没有查作者背景' : '没读到这条帖子作者的 @用户名，没有查';
      who.push(line('note', 'muted', says, 6));
    }
    blocks.push({ kind: 'panel', name: 'author', lines: who });
  }

  blocks.push({ kind: 'rule' });
  foot.push(`解读于 ${formatDateTime(d.interpretedAt, d.timeZone)} · TubeMuse`);
  blocks.push({ kind: 'plain', name: 'footer', lines: foot.map((f, i) => line('note', 'muted', f, i ? 6 : 0)) });
  return blocks;
}

// ── 折行 ──

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * 切成"看得见的一个字"。一小段一小段地切：旧一点的 V8（Node 20 那一代）切出来的每个字都带着一份完整的原文，
 * 25,000 字的帖子一次切完要占 1 GB 多内存。每段最后一个字可能没完，留给下一段；一个字比一段还长时把这一段加长
 */
export function splitGraphemes(text: string): string[] {
  const out: string[] = [];
  let at = 0;
  let size = 256;
  while (at < text.length) {
    let end = Math.min(at + size, text.length);
    // 不从一个代理对中间切开
    if (end < text.length && /[\ud800-\udbff]/.test(text[end - 1]!)) end++;
    const got: string[] = [];
    for (const s of graphemes.segment(text.slice(at, end))) got.push(s.segment);
    if (end < text.length) {
      if (got.length < 2) {
        size *= 2;
        continue;
      }
      got.pop();
    }
    for (const g of got) {
      out.push(g);
      at += g.length;
    }
    size = 256;
  }
  return out;
}
/** 逐字可断的：汉字、假名、全角标点、表情 */
const WIDE = /^(?:[\u2e80-\u312f\u3190-\u4dbf\u4e00-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]|[\u{1b000}-\u{1b16f}\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}|\p{Extended_Pictographic}\ufe0f)/u;
/** 不能放在行首的：收尾的标点、小假名、长音符 */
const NO_START = /^[、。，．：；！？!?,.:;%‰℃°)\]}〉》」』】〕〗〙〛）］｝｠”’»›…‥—–～〜・·ーぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ々〻ゝゞヽヾ]/u;
/** 不能放在行尾的：开头的括号、引号、货币符号 */
const NO_END = /^[([{〈《「『【〔〖〘〚（［｛｟“‘«‹$¥￥€£#@]/u;
/** 英文的直引号分不出是开头还是收尾：两边都不断 */
const QUOTE = /^["']/;
const SPACE = /^[ \u1680\u2000-\u2006\u2008-\u200b\u205f\u3000]/;

/** prev 和 next 之间能不能换行 */
function breakable(prev: string, next: string): boolean {
  if (SPACE.test(next) || NO_START.test(next)) return false;
  if (SPACE.test(prev)) return true;
  if (NO_END.test(prev) || QUOTE.test(prev) || QUOTE.test(next)) return false;
  return WIDE.test(prev) || WIDE.test(next);
}

/** 长网址这类一整行都放不下的：优先在这些字符后面断 */
const SOFT = /^[/?&=._\-~+]$/;

/** 一段文字按宽度折成几行；原文的换行保留（空行是空字符串）。除了行尾行首的空格，一个字都不丢 */
export function breakLines(text: string, width: number, measure: (s: string) => number): string[] {
  const out: string[] = [];
  const fits = (s: string): boolean => measure(s.trimEnd()) <= width;
  for (const para of text.split('\n')) {
    const chars = splitGraphemes(para);
    const chunks: string[] = [];
    chars.forEach((c, i) => {
      if (i && !breakable(chars[i - 1]!, c)) chunks[chunks.length - 1] += c;
      else chunks.push(c);
    });
    let line = '';
    const push = (): void => {
      out.push(line.trimEnd());
      line = '';
    };
    for (const chunk of chunks) {
      if (fits(line + chunk)) {
        line += chunk;
        continue;
      }
      if (line.trim()) push();
      line = '';
      const start = chunk.trimStart();
      if (fits(start)) {
        line = start;
        continue;
      }
      // 一截就比整行还宽：逐字放，放不下时退到最近一个能断的符号后面
      for (const c of splitGraphemes(start)) {
        if (!line || fits(line + c)) {
          line += c;
          continue;
        }
        const now = splitGraphemes(line);
        let cut = now.length;
        for (let i = now.length - 1; i >= now.length / 2; i--) {
          if (SOFT.test(now[i]!)) {
            cut = i + 1;
            break;
          }
        }
        const rest = now.slice(cut).join('');
        line = now.slice(0, cut).join('');
        push();
        line = rest + c;
      }
    }
    push();
  }
  return out;
}

/** 从右往左写的文字 */
const RTL = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;

/** 这一段从右往左排吗：看第一个分得出方向的字（和浏览器的 dir="auto" 一样） */
export function isRtl(text: string): boolean {
  const first = /[\p{L}]/u.exec(text)?.[0];
  return !!first && RTL.test(first);
}

const LTR = /[\p{L}\p{N}]/u;

/**
 * 一行里第 from 到第 to 个字画在哪几段横坐标上（从这一行的左边算起）。两种方向混在一行里时，同方向的字连成一截、
 * 整行从右往左时各截倒过来排（浏览器排字规则的简化版），所以可能不止一段。measure 量的是这一行的字号
 */
export function markSpans(line: string, [from, to]: XMark, rtl: boolean, measure: (s: string) => number): { x: number; w: number }[] {
  const runs: { at: number; end: number; rtl: boolean }[] = [];
  if (rtl || RTL.test(line)) {
    let at = 0;
    for (const c of line) {
      const end = at + c.length;
      const last = runs.at(-1);
      const dir = RTL.test(c) ? true : LTR.test(c) ? false : undefined;
      if (dir === undefined) {
        // 标点和空格：先跟着整行的方向，前后是同一个方向时下面再并进去
        if (last && last.rtl === rtl) last.end = end;
        else runs.push({ at, end, rtl });
      } else if (last?.rtl === dir) last.end = end;
      else {
        const before = runs.at(-2);
        if (last && before?.rtl === dir && dir !== rtl && !RTL.test(line.slice(last.at, last.end)) && !LTR.test(line.slice(last.at, last.end))) {
          before.end = end;
          runs.pop();
        } else runs.push({ at, end, rtl: dir });
      }
      at = end;
    }
    if (rtl) runs.reverse();
  } else runs.push({ at: 0, end: line.length, rtl: false });

  const out: { x: number; w: number }[] = [];
  let x = 0;
  for (const run of runs) {
    const whole = measure(line.slice(run.at, run.end));
    const a = Math.max(from, run.at);
    const b = Math.min(to, run.end);
    if (b > a) {
      const w = measure(line.slice(a, b));
      // 量到这一截的末尾再退回来：前后两个字挨着时会挤一点，只量前面那半截会差出去
      const reach = measure(line.slice(run.at, b));
      out.push({ x: x + (run.rtl ? whole - reach : reach - w), w });
    }
    x += whole;
  }
  return out;
}

// ── 排版 ──

export type XDraw =
  | { kind: 'text'; text: string; /** 左边（从右往左的是右边）和基线 */ x: number; y: number; px: number; weight: number; tone: Tone | XBadge['kind']; rtl: boolean }
  | { kind: 'box'; x: number; y: number; w: number; h: number; r: number; paint: 'panel' | 'line' | 'badge' | 'mark'; badge?: XBadge['kind'] };

export type XMeasure = (text: string, px: number, weight: number) => number;

/** 几块 → 每一行画在哪儿。scale = 字号和间距缩到几成 */
export function layoutXCard(blocks: readonly XSaveBlock[], measure: XMeasure, scale = 1): { width: number; height: number; items: XDraw[] } {
  const S = (n: number): number => Math.round(n * scale);
  const { width, pad } = X_SAVE;
  const items: XDraw[] = [];
  let y: number = pad;

  /** 一段一段往下写，返回写完到哪儿 */
  const write = (lines: readonly XSaveLine[], x: number, w: number, top: number): number => {
    let at = top;
    lines.forEach((l, i) => {
      const t = X_SAVE.type[l.type];
      const px = S(t.px);
      const step = Math.round(px * t.line);
      if (i) at += S(l.gap);
      const wide = (s: string): number => measure(s, px, t.weight);
      /** 排到 l.text 的第几个字了：折行只去掉行尾行首的空格，每一行都是原文里连着的一截 */
      let from = 0;
      for (const para of l.text.split('\n')) {
        const rtl = isRtl(para);
        let seen = from;
        for (const text of breakLines(para, w, wide)) {
          const start = l.text.indexOf(text, seen);
          seen = start + text.length;
          for (const m of l.marks ?? []) {
            if (!text || m[1] <= start || m[0] >= seen) continue;
            // 先铺底色再写字。跨行的译法每行各铺各的；高度和浮层里一样，只包住字，不碰上下行
            for (const s of markSpans(text, [Math.max(m[0], start) - start, Math.min(m[1], seen) - start], rtl, wide))
              items.push({ kind: 'box', x: (rtl ? x + w - wide(text) : x) + s.x, y: at + Math.round(step / 2 - px * 0.66), w: s.w, h: Math.round(px * 1.32), r: px * 0.2, paint: 'mark' });
          }
          // 基线：字在这一行里上下居中（字的中线大约在基线往上 0.35 个字高）
          if (text) items.push({ kind: 'text', text, x: rtl ? x + w : x, y: at + Math.round(step / 2 + px * 0.35), px, weight: t.weight, tone: l.tone, rtl });
          at += step;
        }
        from += para.length + 1;
      }
    });
    return at;
  };

  blocks.forEach((b, i) => {
    if (i) y += S(b.kind === 'plain' && blocks[i - 1]?.kind === 'rule' ? 28 : 32);
    if (b.kind === 'rule') {
      items.push({ kind: 'box', x: pad, y, w: width - pad * 2, h: 2, r: 0, paint: 'line' });
      y += 2;
    } else if (b.kind === 'badges') {
      const t = X_SAVE.type.badge;
      const px = S(t.px);
      const h = S(52);
      let x = pad;
      for (const { kind, label } of b.badges) {
        const w = Math.ceil(measure(label, px, t.weight)) + S(44);
        items.push({ kind: 'box', x, y, w, h, r: h / 2, paint: 'badge', badge: kind });
        items.push({ kind: 'text', text: label, x: x + S(22), y: y + Math.round(h / 2 + px * 0.35), px, weight: t.weight, tone: kind, rtl: false });
        x += w + S(14);
      }
      y += h;
    } else if (b.kind === 'plain') {
      y = write(b.lines, pad, width - pad * 2, y);
    } else {
      const inner = S(b.kind === 'panel' ? X_SAVE.boxPad : 32);
      const box: XDraw = { kind: 'box', x: pad, y, w: width - pad * 2, h: 0, r: S(28), paint: b.kind === 'panel' ? 'panel' : 'line' };
      items.push(box);
      const end = write(b.lines, pad + inner, width - pad * 2 - inner * 2, y + inner) + inner;
      box.h = end - y;
      y = end;
    }
  });
  return { width, height: y + pad, items };
}

/** 从正常字号起，放得下就用；太长就缩一档再排。最小的一档也放不下时返回 undefined（不截断） */
export function fitXCard(blocks: readonly XSaveBlock[], measure: XMeasure): ReturnType<typeof layoutXCard> | undefined {
  for (const scale of X_SAVE.scales) {
    const card = layoutXCard(blocks, measure, scale);
    if (card.height <= X_SAVE.maxHeight) return card;
  }
  return undefined;
}
