// X 帖子悬停翻译的页面部分（2026-12-24 新增，见 DECISIONS §134）：鼠标在一张外文帖子的卡片上停满时间，旁边弹出正文的译文，移开就收。
// 由 x-context.ts 装上（同一个内容脚本）：认卡片、读正文、哪些卡片归我们管都用它的，这里只管计时、向后台要译文、画浮层。
// - 停满之前什么都不做；停满了才读这一张的正文，交给扩展后台用 Chrome 自带的本机翻译译（Firefox 没有，你打开「用大模型译」后由后台发给大模型，§142）。
//   这个文件自己不发网络请求。
// - 译好的按"帖子 + 目标语言 + 正文"记在这个标签页的内存里，再停上来不再要；同一时间只译最新停上的那一条（后台把前一条停掉）。
// - 浮层放在这张卡片自己那块 Shadow DOM 里、用浏览器的顶层（popover）显示：不占位置，不改动 X 的元素；全部用文字写入。
//   卡片被 X 拿走，浮层跟着没了；X 把同一个元素换成别的帖子时收起来——迟到的译文只画给它自己那一条。
// - 「加术语」（DECISIONS §135）：译文下面的小按钮，点了在浮层里填原文词和译法，交给后台存进术语表，存好就按新术语重译。存之前先看这个词在眼前这条帖子里
//   套不套得上，套不上就地说明、不存（§136）；重译后没用上的也写明。译文里换上的译法加底色（§137，设置里能关）。填的时候浮层不自己收，打的字不传给 X（X 的单键快捷键不会被触发）。术语表一变——这里存的、设置页改的、别的电脑同步来的——译过的全部作废重译。
//   一次能填好几条（§150）：合格的一起交给后台、只重译一次；没存上的那几条留在表单里、各写各的原因，上面的译文照样换成新的。
// - 「现有术语」（DECISIONS §141）：和「加术语」并排、一起出现一起收，点了由后台打开设置页、停在术语表的添加行。
// - 疑似俚语（DECISIONS §138）：后台译完顺手判出来的可疑词，在译文下面提醒一行，各带「查 UD」（后台开新标签页）和「解释」（点了才把这一条发给解读用的大模型）。
//   解释按"帖子 + 目标语言 + 正文 + 词"记在内存里：连点、移开再停上来都不重复花钱，迟到的只画给它自己那一条。推荐译法看过、点了才存，走加术语的同一套核对。没有可疑词时浮层和原来一样。
// - 解读「存为 PNG」（DECISIONS §139）要带上译文时，从这里拿已经译好的（translated）：只看内存里现成的，不为它去译；作废的条件和译文缓存一样。术语底色的位置也是同一份，「高亮术语」关着时不给。
// - 浮层多大、放哪儿（DECISIONS §149）：先找放得下全文的地方和宽度，整个屏幕都放不下才滚动。你在浮层里点过东西之后它不再搬家，只在原处变高变矮，滚到哪儿就停在哪儿；
//   「加术语」的表单一打开就整个在眼前。大小用替身去量，眼前这份不动，所以不用、也不许在这里写滚动位置（构建时检查）。
// - 「回复」徽章的原帖预览开着、或鼠标在 TubeMuse 自己的徽章和按钮上时不弹，两个浮层不会叠在一起。

import { X_CONTEXT, X_GLOSSARY, X_SLANG, X_TRANSLATE } from '../config/defaults';
import { hashString } from '../core/text';
import { xCostNote, type XInterpretInput } from '../core/x-context';
import { X_GLOSSARY_MSG, checkTipTerm, checkTipTerms, readTermsReply, tipSaveNote, type TipTerm } from '../core/x-glossary';
import type { XSavedTranslation } from '../core/x-save-card';
import { X_SLANG_MSG, sanitizeXSlangReply, type XSlang, type XSlangReply } from '../core/x-slang';
import {
  X_TRANSLATE_MSG,
  growXTranslation,
  markedPieces,
  placeXTranslation,
  planXTranslation,
  sanitizeXTranslateReply,
  xLangName,
  xTermTexts,
  xTranslateProblem,
  type XBody,
  type XPlanPart,
  type XRect,
  type XSegment,
  type XSegmentReply,
  type XSpot,
  type XTranslateBill,
  type XTranslateReply,
} from '../core/x-translate';
import { IS_FIREFOX } from '../platform';

/** 停上的那张卡片读出来的样子 */
export interface HoverCard {
  id: string;
  post: XBody | undefined;
  quote: XBody | undefined;
  /** 引用的那一条是谁发的（不带 @） */
  quoteHandle: string;
  /** 正文在页面上折叠着，只读到露出来的部分 */
  truncated: boolean;
  /** 正文、引用的原文在页面上的块：浮层要避开它们 */
  texts: Element[];
  /** 浮层放进哪儿：这张卡片上 TubeMuse 自己那一块 */
  root: ShadowRoot;
  /** 现在还是不是这一条（X 会把同一个元素换成别的帖子） */
  intact: () => boolean;
}

export interface HoverDeps {
  settings: () => { on: boolean; to: string; delayMs: number; highlight: boolean; slang: boolean };
  /** 事件路径 → 停在哪张帖子卡片上；停在 TubeMuse 自己的东西、回复框上时没有 */
  cardAt: (path: readonly EventTarget[]) => HTMLElement | undefined;
  /** wait = 徽章那一块还没跟上，过一会儿再看；undefined = 这一张不归我们管 */
  read: (article: HTMLElement) => HoverCard | 'wait' | undefined;
  /** 原帖预览开着 */
  busy: () => boolean;
  /** 「解释」要带的上下文：这一条和页面上读得到的（和「解读」同一份）。host = 这张卡片上 TubeMuse 自己那一块 */
  context: (host: Element) => XInterpretInput | undefined;
  /** 有哪一条译好了、或译过的作废了：解读区「带上译文」那一格要跟着变 */
  changed: () => void;
}

/**
 * 浮层的样式。绿框（§147）是 .tip 自己的边，所以哪种状态都有；边 4 + 内边距 7 / 9 = 原来的边 1 + 内边距 10 / 12，
 * 浮层大小、字的位置、什么时候开始滚动都和原来一样——改边的粗细时内边距跟着改。
 */
export const HOVER_CSS = `
.tip { position: fixed; inset: auto; margin: 0; box-sizing: border-box; overflow-y: auto; padding: 7px 9px; border: 4px solid #10893e; border-radius: 12px; background: #fff; color: #0f1419; box-shadow: 0 4px 18px rgba(0, 0, 0, .18); font: 400 14px/1.6 system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; cursor: auto; pointer-events: none; }
.tip[data-enter="all"], .tip[data-enter] button { pointer-events: auto; }
:host([data-theme="dark"]) .tip { border-color: #2ebd62; background: #16181c; color: #e7e9ea; }
.tip p { margin: 0 0 6px; overflow-wrap: anywhere; }
.tip p:last-child { margin-bottom: 0; }
.tip .body { white-space: pre-line; }
.tip .body mark { background: ${X_TRANSLATE.markColor.light}; color: inherit; border-radius: 3px; -webkit-box-decoration-break: clone; box-decoration-break: clone; }
:host([data-theme="dark"]) .tip .body mark { background: ${X_TRANSLATE.markColor.dark}; color: inherit; }
.tip .label { font-size: 12px; font-weight: 600; color: #536471; }
.tip .body + .label, .tip .foot + .label { margin-top: 10px; padding-top: 8px; border-top: 1px solid rgba(120, 134, 148, .3); }
.tip .foot { font-size: 12px; color: #536471; }
.tip[data-scroll] { overscroll-behavior: contain; }
.tip[data-scroll] > .term, .tip[data-scroll] > .waiting:last-child { position: sticky; bottom: 0; background: inherit; }
.tip[data-waiting] > [inert] { opacity: .5; }
.tip .terms { white-space: nowrap; }
.tip .terms button { font-size: 12px; }
.tip .terms button + button { margin-left: 8px; }
.tip .term { display: grid; gap: 6px; background: inherit; margin-top: 8px; padding-top: 8px; border-top: 1px solid rgba(120, 134, 148, .3); font-size: 13px; }
.tip .term .rows { display: grid; gap: 6px; max-height: min(40vh, 260px); overflow-y: auto; overscroll-behavior: contain; background: inherit; }
.tip .term .head, .tip .term .row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 22px; align-items: center; gap: 6px; }
.tip .term .head { position: sticky; top: 0; background: inherit; font-size: 12px; color: #536471; }
.tip .term .row .err { grid-column: 1 / -1; }
.tip .term .row button { padding: 0; text-align: center; }
.tip .term .sum { margin: 0; max-height: 5em; overflow-y: auto; }
.tip .term input { all: unset; box-sizing: border-box; min-width: 0; width: 100%; padding: 3px 8px; border: 1px solid rgba(120, 134, 148, .6); border-radius: 8px; font: inherit; cursor: text; }
.tip .term input:focus { border-color: #1d9bf0; }
.tip .term input::placeholder { color: #8b98a5; }
.tip .term .tools { display: flex; flex-wrap: wrap; gap: 8px; }
.tip .term input[aria-invalid="true"] { border-color: #c0392b; }
.tip .term .err { margin: 0; color: #c0392b; white-space: pre-line; }
.tip .unused { font-size: 12px; color: #c0392b; }
.tip .slang { margin: 0 0 6px; font-size: 12px; }
.tip .slang p { margin: 0 0 4px; }
.tip .slang .word { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0 0 4px; overflow-wrap: anywhere; }
.tip .slang .means { font-size: 13px; }
.tip .slang .err { color: #c0392b; }
:host([data-theme="dark"]) .tip .term .err, :host([data-theme="dark"]) .tip .slang .err, :host([data-theme="dark"]) .tip .unused { color: #ff7b72; }
:host([data-theme="dark"]) .tip .term input[aria-invalid="true"] { border-color: #ff7b72; }
:host([data-theme="dark"]) .tip .label, :host([data-theme="dark"]) .tip .foot, :host([data-theme="dark"]) .tip .term .head { color: #8b98a5; }
`;

interface Showing {
  article: HTMLElement;
  card: HoverCard;
  key: string;
  to: string;
  plan: XPlanPart[];
  tip: HTMLDivElement;
  /** 译回来的；还没有是空的 */
  parts: readonly XSegmentReply[] | undefined;
  /** 大模型译的：哪个模型、花了多少 */
  bill: XTranslateBill | undefined;
  /** 后台没应答：扩展刚更新过 */
  orphaned: boolean;
  /** 鼠标能不能移进去。all = 整个；button = 只有按钮，别处穿得过去（窄屏上浮层盖着下一条，不能挡着它） */
  enter: 'all' | 'button' | undefined;
  /** 移开时不管往哪边都等一下再收（要点「去设置页」、要滚动着看）；不然只在往浮层那边移时等 */
  patient: boolean;
  /** 正在填「加术语」：浮层不自己收、不重画（只有存上了一部分、正在按它们重译时例外，见 renewing） */
  form: { el: HTMLElement; save: () => void; cancel: () => void } | undefined;
  /** 表单还开着、上面的译文正在按刚存下的那几条重译 */
  renewing: boolean;
  /** 刚在这里存下的词：重译回来没用上时说一声 */
  saved: readonly string[];
  /** 正在把推荐译法存进术语表的那个词；没存成时说为什么 */
  adopting: { word: string; problem?: string } | undefined;
  /** 刚点了保存：表单收起后浮层变矮、鼠标下面换成了别的东西，但鼠标没动。鼠标还在表单原来占的这块地方时，当作没离开 */
  hold: XRect | undefined;
  box: XRect;
  /** 现在画着的东西里有没有要点的（见 place） */
  reach: Reach;
  /** 弹出来时放在哪儿。settled 之后都从这里往外长 */
  home: XSpot | undefined;
  /** 在浮层里点过东西了：不再换地方 */
  settled: boolean;
}

/** must = 有不点不行的；may = 有可点可不点的（加术语）；no = 没有 */
type Reach = 'must' | 'may' | 'no';

/** 一条的译文，和是谁译的 */
interface Answer {
  parts: readonly XSegmentReply[];
  bill?: XTranslateBill | undefined;
}

/** 一条译好的，和写它那行小字要用的几样 */
interface Made extends Answer {
  plan: readonly XPlanPart[];
  to: string;
  truncated: boolean;
  quoteHandle: string;
}

type Explained = { status: 'pending' } | { status: 'done'; reply: Extract<XSlangReply, { ok: true }> } | { status: 'failed'; why: string };

const TRANSLATING = IS_FIREFOX ? '正在译…' : '正在用本机翻译…';
const SAVE = '保存并重译';
const SAVE_ANYWAY = '仍然保存';

const within = (r: XRect, p: { x: number; y: number }, by = 0): boolean => p.x >= r.left - by && p.x <= r.right + by && p.y >= r.top - by && p.y <= r.bottom + by;

function line(cls: string, text: string): HTMLParagraphElement {
  const p = document.createElement('p');
  p.className = cls;
  p.textContent = text;
  return p;
}

function button(text: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  // 只认你自己点的：页面脚本造的点击不算
  b.addEventListener('click', (e) => e.isTrusted && onClick());
  return b;
}

/** 译文下面那行小字：什么译成什么、在哪儿译的、哪里要留意 */
function notesOf(done: readonly XPlanPart[], target: string, bill: XTranslateBill | undefined, truncated: boolean, used: ReadonlySet<string>, missed: ReadonlySet<string>): string[] {
  const from = [...new Set(done.map((p) => xLangName(p.source)))].join('、');
  return [
    `${from} → ${target}，${bill ? `大模型 ${bill.model} 译的，${bill.estimatedPrice ? '约 ' : ''}$${bill.usd.toFixed(bill.usd < 0.01 ? 4 : 3)}` : 'Chrome 在本机译的'}`,
    done.some((p) => p.guessed) && '原文语言是按文字猜的',
    truncated && '帖子折叠着，只译了露出来的部分',
    done.some((p) => p.cut) && `太长，只译了前 ${X_TRANSLATE.maxChars} 字`,
    used.size && `按术语表：${[...used].join('、')}`,
    missed.size && `这几个术语没换成，用了普通译文：${[...missed].join('、')}`,
  ].filter((n): n is string => !!n);
}

export function installHoverTranslate(deps: HoverDeps): { sync: () => void; reset: () => void; glossaryChanged: (rev: unknown) => void; translated: (id: string) => XSavedTranslation | undefined } {
  /** 要过的译文：pending = 正在译 */
  const cache = new Map<string, 'pending' | Answer>();
  /** 译出来过的（帖子 ID/目标语言 → 最近一次的那份）：只给「存为 PNG」用 */
  const made = new Map<string, Made>();
  const pointer = { x: -1, y: -1 };
  /** 鼠标现在停在哪张卡片上 */
  let over: HTMLElement | undefined;
  let showing: Showing | undefined;
  let retries = 0;
  /** 术语表现在是第几版（后台每写一次加一）；还没变过时不知道 */
  let rev: unknown;
  /** 术语表变过几次（只在这个标签页里数）：等着的译文回来时对一下，变过就不要了 */
  let changes = 0;
  /** 填了一半、浮层没了（X 把那张卡片拿走了）：下次点「加术语」接着填。空着的行不记 */
  let draft: TipTerm[] = [];
  /** 点过「解释」的词（键见 explainKey） */
  const explained = new Map<string, Explained>();
  /** 「疑似俚语提醒」上次看时开没开：关着时译的没有判过，打开后要重译 */
  let slangOn: boolean | undefined;
  let armTimer: ReturnType<typeof setTimeout> | undefined;
  let leaveTimer: ReturnType<typeof setTimeout> | undefined;

  const stay = (): void => {
    clearTimeout(leaveTimer);
    leaveTimer = undefined;
  };
  const close = (): void => {
    stay();
    showing?.tip.remove();
    showing = undefined;
  };
  /** 移开：平常立刻收；浮层里有东西可点、可滚的稍等一下，来得及移进去。只有「加术语」可点时，往浮层那边移才等 */
  const leave = (): void => {
    if (!showing || showing.form) return;
    if (showing.enter && (showing.patient || within(showing.box, pointer, X_TRANSLATE.nearPx))) leaveTimer ??= setTimeout(close, X_TRANSLATE.leaveMs);
    else close();
  };
  const disarm = (): void => clearTimeout(armTimer);
  const arm = (ms: number = deps.settings().delayMs): void => {
    disarm();
    armTimer = setTimeout(() => {
      try {
        open();
      } catch {
        // 页面结构对不上：不弹，不报错（和徽章一样）
        close();
      }
    }, ms);
  };

  /** 停满了：看清鼠标下面现在是哪一张，该译的才弹 */
  function open(): void {
    const { on, to } = deps.settings();
    if (!on || showing?.form) return;
    if (deps.busy()) return arm();
    const hit = document.elementFromPoint(pointer.x, pointer.y);
    const article = hit ? deps.cardAt([hit]) : undefined;
    if (article !== over) {
      // 页面在鼠标下面动过了：从现在这一张重新计时
      over = article;
      return article ? arm() : undefined;
    }
    if (!article) return;
    const card = deps.read(article);
    if (card === 'wait') return retries++ < X_TRANSLATE.maxRetries ? arm(X_CONTEXT.scanDelayMs) : undefined;
    const plan = card && planXTranslation(card.post, card.quote, to);
    if (!card || !plan) return;
    const segments = plan.flatMap((p) => p.segment ?? []);
    const key = `${card.id}/${to}/${hashString(JSON.stringify(segments))}`;
    if (showing?.key === key && showing.article === article) return;
    close();
    const known = cache.get(key);
    const tip = document.createElement('div');
    tip.className = 'tip';
    tip.popover = 'manual';
    showing = { article, card, key, to, plan, tip, parts: known === 'pending' ? undefined : known?.parts, bill: known === 'pending' ? undefined : known?.bill, orphaned: false, enter: undefined, patient: false, form: undefined, renewing: false, saved: [], adopting: undefined, hold: undefined, box: { left: 0, top: 0, right: 0, bottom: 0 }, reach: 'no', home: undefined, settled: false };
    card.root.append(tip);
    tip.showPopover();
    paint();
    if (!known) request(key, segments, to, card, plan);
  }

  function request(key: string, segments: XSegment[], to: string, card: HoverCard, plan: readonly XPlanPart[]): void {
    remember(key, 'pending');
    const asked = changes;
    chrome.runtime
      .sendMessage({ type: X_TRANSLATE_MSG.translate, segments, to })
      .then(
        (raw: unknown): XTranslateReply | undefined => sanitizeXTranslateReply(raw, segments.length),
        () => undefined,
      )
      .then((reply) => {
        // 等着的时候术语表变了：这份是按旧术语译的，不要（变的时候已经重新要过了）
        if (asked !== changes) return;
        const mine = showing?.key === key ? showing : undefined;
        // 全译成了才记着：语言包没下载之类的，下次停上来要重新问
        if (reply && 'parts' in reply && reply.parts.every((p) => p.ok)) remember(key, { parts: reply.parts, bill: reply.bill });
        else cache.delete(key);
        if (reply && 'parts' in reply && reply.parts.some((p) => p.ok)) {
          const id = `${card.id}/${to}`;
          made.delete(id);
          made.set(id, { plan, parts: reply.parts, bill: reply.bill, to, truncated: card.truncated, quoteHandle: card.quoteHandle });
          for (const k of made.keys()) {
            if (made.size <= X_TRANSLATE.maxCached) break;
            made.delete(k);
          }
          deps.changed();
        }
        if (!mine) return;
        if (!reply) mine.orphaned = true;
        else if ('parts' in reply) {
          mine.parts = reply.parts;
          mine.bill = reply.bill;
        }
        // 中途去译了别的、现在又停回这一条：再要一次
        else if (reply.dropped === 'superseded') return request(key, segments, to, card, plan);
        else return close();
        if (mine.card.intact()) paint();
        else close();
      });
  }

  function remember(key: string, value: 'pending' | Answer): void {
    cache.delete(key);
    cache.set(key, value);
    for (const k of cache.keys()) {
      if (cache.size <= X_TRANSLATE.maxCached) break;
      if (cache.get(k) !== 'pending') cache.delete(k);
    }
  }

  /** 重画，大小会变、鼠标没动：鼠标还在原来那块地方时当作没离开 */
  function repaint(): void {
    if (!showing) return;
    const was = within(showing.box, pointer) ? showing.box : undefined;
    paint();
    if (was) showing.hold = was;
  }

  function paint(): void {
    if (!showing || (showing.form && !showing.renewing)) return;
    const { plan, card, parts, bill, to, tip, orphaned, saved, settled, form } = showing;
    if (settled && !parts && !orphaned && tip.querySelector('.body')) return wait();
    const target = xLangName(to, true);
    const out: HTMLElement[] = [];
    /** 没译成的那几块缺的是哪种原文（带去设置页） */
    let missing: string | undefined;
    const done: XPlanPart[] = [];
    const used = new Set<string>();
    const missed = new Set<string>();
    let at = 0;
    for (const p of plan) {
      if (plan.length > 1 || p.role === 'quote') out.push(line('label', p.role === 'post' ? '正文' : card.quoteHandle ? `引用 @${card.quoteHandle}` : '引用的帖子'));
      if (!p.segment) {
        out.push(line('foot', `原文就是${xLangName(p.source)}，没有译`));
        continue;
      }
      const reply = parts?.[at++];
      if (orphaned) continue;
      if (!reply) out.push(line('foot', TRANSLATING));
      else if (reply.ok) {
        const body = line('body', '');
        // 按术语表换上的译法加底色（§137）。每一截都当文字放进去；<mark> 不带边距，字的位置和不加时一样
        for (const piece of markedPieces(reply.text, deps.settings().highlight ? (reply.marks ?? []) : [])) {
          if (!piece.mark) {
            body.append(piece.text);
            continue;
          }
          const mark = document.createElement('mark');
          mark.textContent = piece.text;
          body.append(mark);
        }
        body.lang = to === 'zh' ? 'zh-CN' : to;
        body.dataset.tipPart = p.role;
        out.push(body);
        done.push(p);
        reply.used?.forEach((t) => used.add(t));
        reply.missed?.forEach((t) => missed.add(t));
      } else {
        const says = xTranslateProblem(reply.reason, p.source, to, reply.why);
        // 大模型译的正文和引用是同一次请求：没译成的原因一样，不写两遍
        const why = line('foot', out.some((el) => el.textContent === says) ? '同上' : says);
        why.dataset.tipProblem = reply.reason;
        out.push(why);
        missing ??= p.source;
      }
    }
    if (orphaned) out.push(line('foot', 'TubeMuse 刚更新或重新加载过，刷新这个页面后再停上来'));
    if (missing) {
      const source = missing;
      out.push(
        button('去设置页', () => {
          void chrome.runtime.sendMessage({ type: X_TRANSLATE_MSG.settings, source }).catch(() => undefined);
          close();
        }),
      );
    }
    const slang = deps.settings().slang ? suspects(parts) : [];
    if (slang.length) out.push(slangBlock(showing, slang));
    if (done.length) {
      const foot = line('foot', notesOf(done, target, bill, card.truncated, used, missed).join(' · '));
      foot.dataset.tipFoot = '';
      out.push(foot);
      for (const term of saved) {
        const why = unused(term, used, missed);
        if (!why) continue;
        const note = line('unused', why);
        note.dataset.tipUnused = '';
        note.setAttribute('role', 'status');
        out.push(note);
      }
    }
    if (done.length && !form) {
      const terms = document.createElement('div');
      terms.className = 'terms';
      const add = button('加术语', () => edit());
      add.title = '这里有词译错了？填上正确的译法，存进术语表，马上重译';
      terms.append(add);
      const list = button('现有术语', () => void openGlossary());
      list.title = '在新标签页打开设置页的术语表：看、改、删、添加';
      terms.append(list);
      out.push(terms);
    }
    delete tip.dataset.waiting;
    const mine = showing;
    if (form) {
      // 表单原样留着（拿下来再放回去，光标就没了），只换它上面的
      for (const el of [...tip.children]) if (el !== form.el) el.remove();
      form.el.before(...out);
      mine.renewing = false;
      return place('must');
    }
    tip.setAttribute('role', 'tooltip');
    tip.replaceChildren(...out);
    // 点过「解释」：要读、要点，鼠标得进得去整个浮层
    const reading = slang.some((s) => explained.has(explainKey(mine, s.word)));
    place(missing || reading ? 'must' : done.length ? 'may' : 'no');
  }

  /** 存好了、等着重译：旧译文变淡留在原处（点不了），下面写着正在译。译好再换掉，浮层不会缩成一行又弹回来 */
  function wait(): void {
    if (!showing) return;
    const { tip, form } = showing;
    for (const el of [...tip.children]) {
      if (el === form?.el) continue;
      if (el.matches('.term, .terms, .waiting')) el.remove();
      else el.toggleAttribute('inert', true);
    }
    const note = line('foot waiting', TRANSLATING);
    tip.dataset.waiting = '';
    if (form) form.el.before(note);
    else {
      tip.append(note);
      tip.setAttribute('role', 'tooltip');
    }
    place(form ? 'must' : 'no');
  }

  // ── 疑似俚语（DECISIONS §138）──

  /** 正文和引用里的可疑词合在一起，同一个词只列一次 */
  function suspects(parts: readonly XSegmentReply[] | undefined): XSlang[] {
    const seen = new Set<string>();
    const all = (parts ?? []).flatMap((p) => (p.ok ? (p.slang ?? []) : []));
    return all.filter(({ word }) => !seen.has(word.toLowerCase()) && seen.add(word.toLowerCase())).slice(0, X_SLANG.maxWords);
  }

  const explainKey = (mine: Showing, word: string): string => `${mine.key}/${word.toLowerCase()}`;

  function slangBlock(mine: Showing, words: readonly XSlang[]): HTMLDivElement {
    const box = document.createElement('div');
    box.className = 'slang';
    box.dataset.tipSlang = '';
    box.append(line('foot', '疑似俚语/黑话，译文不一定准'));
    for (const { word, look } of words) {
      const state = explained.get(explainKey(mine, word));
      const row = document.createElement('div');
      row.className = 'word';
      row.dataset.tipWord = word;
      const name = document.createElement('span');
      name.textContent = `「${word}」`;
      const ud = button('查 UD', () => void chrome.runtime.sendMessage({ type: X_SLANG_MSG.lookup, word: look }).catch(() => undefined));
      ud.title = `在新标签页打开 Urban Dictionary 的「${look}」词条`;
      row.append(name, ud);
      if (state?.status !== 'done') {
        const why = button(state?.status === 'pending' ? '正在解释…' : state ? '重试解释' : '解释', () => void explain(word));
        why.disabled = state?.status === 'pending';
        why.title = '把这条帖子发给解读用的大模型，问这个词在这里是什么意思（花费记在 AI $ 里）';
        row.append(why);
      }
      box.append(row);
      if (state?.status === 'failed') box.append(line('err', state.why));
      if (state?.status !== 'done') continue;
      const { meaning, suggestion } = state.reply;
      const means = line('means', meaning);
      means.dataset.tipMeans = '';
      box.append(means);
      if (suggestion) {
        const pick = document.createElement('div');
        pick.className = 'word';
        const says = document.createElement('span');
        says.textContent = `推荐译法：${suggestion}`;
        const take = button('存进术语表', () => adopt(word, suggestion));
        take.disabled = mine.adopting?.word === word && !mine.adopting.problem;
        take.title = '以后这个词都按这个译法，这一条马上重译';
        pick.append(says, take);
        box.append(pick);
      }
      if (mine.adopting?.word === word && mine.adopting.problem) box.append(line('err', mine.adopting.problem));
      box.append(line('foot', xCostNote(state.reply)));
    }
    return box;
  }

  /** 你点了「解释」：这个词没在问、没问到过才问。发出去之后浮层收了也不要紧，结果记着，再停上来就看得到 */
  async function explain(word: string): Promise<void> {
    if (!showing || showing.form || !showing.card.intact()) return;
    const mine = showing;
    const key = explainKey(mine, word);
    const before = explained.get(key);
    if (before && before.status !== 'failed') return;
    mine.settled = true;
    const input = deps.context(mine.card.root.host);
    const translation = (mine.parts ?? []).flatMap((p) => (p.ok ? p.text : [])).join('\n');
    const know = (state: Explained): void => {
      explained.delete(key);
      explained.set(key, state);
      for (const k of explained.keys()) {
        if (explained.size <= X_SLANG.maxCached) break;
        if (explained.get(k)?.status !== 'pending') explained.delete(k);
      }
      // 只画给它自己那一条：浮层收了、换了帖子、元素被 X 换成别的帖子，都不画
      if (!showing || explainKey(showing, word) !== key) return;
      if (showing.card.intact()) repaint();
      else close();
    };
    if (!input) return know({ status: 'failed', why: '没读到这条帖子的内容，刷新 X 页面后再试' });
    know({ status: 'pending' });
    let reply: XSlangReply;
    try {
      reply = sanitizeXSlangReply(await chrome.runtime.sendMessage({ type: X_SLANG_MSG.explain, word, translation, to: mine.to, input }));
    } catch {
      reply = { ok: false, message: 'TubeMuse 刚更新或重新加载过', hint: '刷新这个页面后再点' };
    }
    know(reply.ok ? { status: 'done', reply } : { status: 'failed', why: `没解释成：${[reply.message, reply.hint].filter(Boolean).join('。')}` });
  }

  /** 你点了「存进术语表」：和手填的一样先核对。有要说的（套不上、译法像整句）就打开表单、填好、就地说明，由你改或照存 */
  function adopt(word: string, target: string): void {
    if (!showing || showing.form || (showing.adopting && !showing.adopting.problem)) return;
    const mine = showing;
    const check = checkTipTerm(word, target, postOf(mine));
    if (check.problems.length || check.warnings.length) {
      edit({ source: word, target });
      mine.form?.save();
      return;
    }
    mine.adopting = { word };
    mine.settled = true;
    repaint();
    void store(mine, [{ source: check.source, target }]).then((r) => {
      const problem = 'problem' in r ? r.problem : r.problems[0];
      mine.adopting = problem ? { word, problem } : undefined;
      if ('rev' in r && !problem) renew(mine, [check.source], r.rev);
      if (showing === mine) repaint();
    });
  }

  // ── 加术语（DECISIONS §135、§136）──

  /** 你点了「现有术语」：后台打开设置页的术语表，浮层收起。扩展刚更新过、叫不到后台时照实说，不让按钮点了没反应 */
  async function openGlossary(): Promise<void> {
    const mine = showing;
    try {
      await chrome.runtime.sendMessage({ type: X_GLOSSARY_MSG.open });
    } catch {
      if (!mine || showing !== mine) return;
      mine.orphaned = true;
      return repaint();
    }
    if (showing === mine) close();
  }

  /** 刚存下的词，重译回来没有（全部）用上：说清楚，不装作成了 */
  function unused(term: string, used: ReadonlySet<string>, missed: ReadonlySet<string>): string | undefined {
    if (missed.has(term)) return used.has(term) ? `「${term}」已存进术语表，但这一条里只换成了一部分，其余用了普通译文` : `「${term}」已存进术语表，但这一条没换成：套上它的译文核对不过，用了普通译文`;
    // 后台只报前若干个：报满了就说不准，不乱讲
    if (used.has(term) || used.size >= X_TRANSLATE.maxTermNotes || missed.size >= X_TRANSLATE.maxTermNotes) return undefined;
    return `「${term}」已存进术语表，但这一条没用上：它在这里和别的术语叠在一起，更长的优先`;
  }

  /** 你在这条正文里选中的几个字（先选中错译的原文词，再停上来点「加术语」，就不用再打一遍） */
  function selected(texts: readonly Element[]): string {
    const sel = getSelection();
    const text = sel?.anchorNode && texts.some((t) => t.contains(sel.anchorNode)) ? sel.toString().trim() : '';
    return text.length <= X_GLOSSARY.maxTermChars && !text.includes('\n') ? text : '';
  }

  /** 存之前核对用的原文：和翻译时找词看的是同一份 */
  function postOf(mine: Showing): Parameters<typeof checkTipTerm>[2] {
    const runs = mine.plan.flatMap((p) => p.segment?.runs ?? []);
    return { texts: xTermTexts(runs), all: runs.map((r) => r.text).join(''), partial: mine.card.truncated || mine.plan.some((p) => p.cut) };
  }

  /** 交给后台存进术语表，几条一次交过去。problems 和交过去的一一对应，存上了的是空的；problem = 整批没存成的原因；unsure = 后台没回话，不知道存没存 */
  async function store(mine: Showing, terms: readonly TipTerm[]): Promise<{ problems: (string | undefined)[]; rev: number } | { problem: string; unsure?: boolean }> {
    try {
      const reply = readTermsReply(await chrome.runtime.sendMessage({ type: X_GLOSSARY_MSG.add, terms, to: mine.to }), terms.length);
      if (reply) return reply;
    } catch {
      // 扩展更新过，这个页面里的脚本就叫不到后台了
      if (!chrome.runtime?.id) return { problem: 'TubeMuse 刚更新或重新加载过，刷新这个页面后再加' };
    }
    return { problem: '没等到后台的回答。再点一次试试，已经存上的不会存重', unsure: true };
  }

  /** 鼠标在浮层上时，浮层现在占的地方 */
  const under = (mine: Showing): XRect | undefined => (within(mine.box, pointer) ? mine.box : undefined);

  /** 存上了这几条：按新术语重译一次（几条也只一次）。next = 术语表现在是第几版；from = 点保存那一刻鼠标下面的浮层（见 hold） */
  function renew(mine: Showing, saved: readonly string[], next: number, from = under(mine)): void {
    mine.adopting = undefined;
    mine.saved = saved;
    if (from) mine.hold = from;
    // 术语表变了的通知可能先到（填着的时候没有重译）、也可能后到：都只重译一次
    if (next !== rev) glossaryChanged(next, showing === mine);
    else if (showing === mine) again(true);
  }

  /** prefill = 推荐译法带过来的；不给就是你自己点的「加术语」 */
  function edit(prefill?: TipTerm): void {
    if (!showing || showing.form) return;
    stay();
    disarm();
    const mine = showing;
    const { tip } = mine;
    const post = postOf(mine);
    interface Row {
      el: HTMLElement;
      source: HTMLInputElement;
      target: HTMLInputElement;
      drop: HTMLButtonElement;
      err: HTMLElement;
      /** 提醒过一次、内容没再动：再点就照存。值是什么时候提醒的（连击、按住回车不算第二次） */
      warned: number | undefined;
    }
    let rows: Row[] = [];
    /** 这张表单里已经存上的 */
    let stored: string[] = [];
    /** 一起交给后台、整批没存成的那几行 */
    let trouble: { rows: Row[]; why: string; unsure: boolean } | undefined;
    let busy = false;

    const box = document.createElement('div');
    box.className = 'term';
    box.dataset.tipTerm = '';
    const list = document.createElement('div');
    list.className = 'rows';
    const head = document.createElement('div');
    head.className = 'head';
    for (const name of ['原文词', '正确译法']) {
      const span = document.createElement('span');
      span.textContent = name;
      head.append(span);
    }
    list.append(head);
    const sum = line('sum', '');
    sum.dataset.tipSum = '';
    sum.setAttribute('role', 'status');

    const valuesOf = (r: Row): TipTerm => ({ source: r.source.value, target: r.target.value });
    const filled = (r: Row): boolean => !!(r.source.value.trim() || r.target.value.trim());
    const failed = (r: Row): boolean => !r.err.hidden;
    const keep = (): void => {
      draft = rows.filter(filled).map(valuesOf);
    };
    const addRow = ({ source, target }: TipTerm): Row => {
      const el = document.createElement('div');
      el.className = 'row';
      el.dataset.tipRow = '';
      el.setAttribute('role', 'group');
      const field = (label: string, value: string, hint: string): HTMLInputElement => {
        const input = document.createElement('input');
        input.type = 'text';
        input.maxLength = X_GLOSSARY.maxTermChars;
        input.placeholder = hint;
        input.value = value;
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.setAttribute('aria-label', label);
        input.addEventListener('input', () => {
          row.warned = undefined;
          input.removeAttribute('aria-invalid');
          keep();
          refresh(true);
        });
        return input;
      };
      const err = line('err', '');
      err.setAttribute('role', 'alert');
      err.hidden = true;
      const row: Row = {
        el,
        source: field('原文词', source, '例如 LLM'),
        target: field('正确译法', target, '想保留原文就再填一遍'),
        drop: button('×', () => dropRow(row)),
        err,
        warned: undefined,
      };
      row.target.title = '想保留原文不译，就把原文词再填一遍';
      row.drop.dataset.tipDrop = '';
      el.append(row.source, row.target, row.drop, err);
      list.append(el);
      rows.push(row);
      return row;
    };
    /** 只剩一行时，删就是清空：表单里总有一行可填 */
    const dropRow = (row: Row): void => {
      if (busy) return;
      const at = rows.indexOf(row);
      if (rows.length > 1) {
        row.el.remove();
        rows.splice(at, 1);
      } else {
        for (const i of [row.source, row.target]) i.value = '';
        settle(row);
      }
      keep();
      refresh();
      focusOn(rows[Math.min(at, rows.length - 1)]!.source);
    };
    const settle = (row: Row): void => {
      row.err.hidden = true;
      row.warned = undefined;
      for (const i of [row.source, row.target]) i.removeAttribute('aria-invalid');
    };
    const refuse = (row: Row, says: readonly string[], bad: { source: boolean; target: boolean }): void => {
      row.err.textContent = says.join('\n');
      row.err.hidden = false;
      row.source.setAttribute('aria-invalid', String(bad.source));
      row.target.setAttribute('aria-invalid', String(bad.target));
    };
    /** 按钮和总账跟着现在的几行走。只填一条、还没存上过时没有总账：原因就在那一条下面。打着字时大小没变，不重新量 */
    const refresh = (typing = false): void => {
      go.textContent = rows.some((r) => r.warned !== undefined) ? SAVE_ANYWAY : SAVE;
      go.disabled = busy;
      back.textContent = stored.length ? '收起' : '取消';
      more.disabled = rows.length >= X_GLOSSARY.maxTipRows;
      more.title = more.disabled ? `一次最多填 ${X_GLOSSARY.maxTipRows} 条，先存了再加` : '';
      for (const r of rows) {
        r.drop.disabled = rows.length === 1 && !filled(r);
        r.drop.title = rows.length === 1 ? '清空这一条' : '删掉这一条';
        r.drop.setAttribute('aria-label', r.drop.title);
        for (const i of [r.source, r.target]) i.readOnly = busy;
      }
      const left = rows.filter(failed).length;
      const stuck = trouble ? rows.filter((r) => trouble?.rows.includes(r)).length : 0;
      sum.textContent = stored.length || rows.length > 1 || stuck ? tipSaveNote({ stored, left, trouble: trouble && stuck ? { ...trouble, count: stuck } : undefined }) : '';
      sum.hidden = !sum.textContent;
      if (!typing && showing === mine && mine.form === form) place('must');
    };
    /** 把光标放进这一格：重新显示一次浮层，浏览器认 autofocus（这个脚本不许自己去聚焦，构建时检查） */
    const focusOn = (input: HTMLInputElement): void => {
      if (showing !== mine) return;
      box.querySelectorAll('[autofocus]').forEach((i) => i.removeAttribute('autofocus'));
      input.autofocus = true;
      tip.hidePopover();
      tip.showPopover();
      place('must');
    };

    const save = (): void => {
      if (busy || rows.some((r) => r.warned !== undefined && performance.now() - r.warned < X_GLOSSARY.confirmAfterMs)) return;
      trouble = undefined;
      // 收走报错、收走几行都会让浮层变矮：点下去那一刻鼠标下面是哪一块，先记着
      const from = under(mine);
      const checks = checkTipTerms(rows.map(valuesOf), post, mine.to);
      // 空着的、和前面某一行一模一样的：不算，收走
      const live = rows.flatMap((row, i) => {
        const check = checks[i]!;
        if (check.state !== 'skip') return [{ row, check }];
        row.el.remove();
        return [];
      });
      rows = live.map((l) => l.row);
      const sending: { row: Row; term: TipTerm }[] = [];
      for (const { row, check } of live) {
        const sure = row.warned !== undefined;
        settle(row);
        if (check.state === 'ok' || (check.state === 'warned' && sure)) sending.push({ row, term: { source: check.source, target: row.target.value } });
        else {
          const ask = check.state === 'warned';
          refuse(row, ask ? [...check.says, `确定要这样，就再点一次「${SAVE_ANYWAY}」`] : check.says, check.bad);
          if (ask) row.warned = performance.now();
        }
      }
      if (!sending.length) return finish(undefined, from);
      busy = true;
      refresh();
      void store(mine, sending.map((s) => s.term)).then((reply) => {
        busy = false;
        let saved: string[] = [];
        if ('problem' in reply) {
          // 只交了一条：原因写在它下面，和核对不过一样；几条一起的只说一遍
          if (sending.length === 1) refuse(sending[0]!.row, [`${reply.unsure ? '不知道存上了没有：' : ''}${reply.problem}`], { source: false, target: false });
          else trouble = { rows: sending.map((s) => s.row), why: reply.problem, unsure: !!reply.unsure };
        } else {
          sending.forEach(({ row }, i) => {
            const problem = reply.problems[i];
            if (problem) return refuse(row, [problem], { source: false, target: false });
            row.el.remove();
            rows = rows.filter((r) => r !== row);
          });
          saved = sending.flatMap((s, i) => (reply.problems[i] ? [] : s.term.source));
        }
        finish('problem' in reply || !saved.length ? undefined : { saved, rev: reply.rev }, from);
      });
    };
    /** 这一次存完了：全存上了就收起表单，还有没存上的就留着它们。存上过东西就重译一次 */
    const finish = (did: { saved: string[]; rev: number } | undefined, from: XRect | undefined): void => {
      if (did) stored = [...new Set([...stored, ...did.saved])];
      // 等着的时候你点了取消，就不再替你留着没存上的
      if (mine.form === form) {
        keep();
        if (!rows.length) mine.form = undefined;
      }
      if (did) renew(mine, stored, did.rev, from);
      if (mine.form !== form) return;
      refresh();
      // 光标原来在按钮上、或在收走的那一行里：放进第一条没存上的，不然接着打的字会落到 X 的页面上
      const first = rows.find(failed) ?? rows[0]!;
      const at = mine.card.root.activeElement;
      if (!rows.some((r) => failed(r) === failed(first) && r.el.contains(at))) focusOn(first.target.getAttribute('aria-invalid') === 'true' && first.source.getAttribute('aria-invalid') !== 'true' ? first.target : first.source);
    };
    const cancel = (): void => {
      draft = [];
      mine.form = undefined;
      if (showing !== mine) return;
      // 「收起」：已经存上过几条，浮层留着给你看译文，和全存上时一样等鼠标动了才照常收
      if (stored.length) mine.hold = under(mine);
      if (mine.parts) paint();
      else again();
    };
    const more = button('再加一条', () => {
      if (busy || rows.length >= X_GLOSSARY.maxTipRows) return;
      const row = addRow({ source: '', target: '' });
      refresh();
      focusOn(row.source);
    });
    more.dataset.tipMore = '';
    const go = button(SAVE, save);
    go.dataset.tipSave = '';
    const back = button('取消', cancel);
    back.dataset.tipCancel = '';
    const tools = document.createElement('div');
    tools.className = 'tools';
    tools.append(more, go, back);
    box.append(sum, list, tools);

    const form = { el: box, save, cancel };
    for (const term of prefill ? [prefill] : draft) addRow(term);
    const top = rows[0] ?? addRow({ source: '', target: '' });
    if (!prefill && !top.source.value) top.source.value = selected(mine.card.texts);
    mine.settled = true;
    tip.setAttribute('role', 'dialog');
    tip.querySelector('.terms')?.remove();
    tip.append(box);
    mine.form = form;
    refresh();
    // 打开时光标直接进第一个空着的格子
    focusOn(rows.flatMap((r) => [r.source, r.target]).find((i) => !i.value) ?? top.target);
  }

  /** 开着的这一条按现在的术语表再要一次；内存里已经有了就直接画。填着术语时不动它，除非就是这张表单刚存上了几条（ours） */
  function again(ours = false): void {
    if (!showing || (showing.form && !ours)) return;
    showing.renewing = !!showing.form;
    const { key, to, plan, card } = showing;
    const known = cache.get(key);
    showing.parts = known === 'pending' ? undefined : known?.parts;
    showing.bill = known === 'pending' ? undefined : known?.bill;
    showing.orphaned = false;
    paint();
    if (!known) request(key, plan.flatMap((p) => p.segment ?? []), to, card, plan);
  }

  /** 术语表变了（这里存的、设置页或别的标签页改的、别的电脑同步来的）：译过的全部作废，开着的重译 */
  function glossaryChanged(next: unknown, ours = false): void {
    if (next === rev && next !== undefined) return;
    rev = next;
    changes++;
    forget();
    if (showing) showing.parts = undefined;
    again(ours || showing?.renewing);
  }

  /** 译过的全部作废 */
  function forget(): void {
    cache.clear();
    if (!made.size) return;
    made.clear();
    deps.changed();
  }

  /** 这一条现成的译文（译成现在选的那种语言的）；没译过、作废了就没有。只看内存，不去译 */
  function translated(id: string): XSavedTranslation | undefined {
    const { on, to, slang, highlight } = deps.settings();
    const m = on ? made.get(`${id}/${to}`) : undefined;
    if (!m) return undefined;
    const done: XPlanPart[] = [];
    const used = new Set<string>();
    const missed = new Set<string>();
    let at = 0;
    const parts = m.plan.map((p): XSavedTranslation['parts'][number] => {
      if (!p.segment) return { role: p.role, text: undefined, why: `原文就是${xLangName(p.source)}，没有译` };
      const reply = m.parts[at++];
      if (!reply?.ok) return { role: p.role, text: undefined, why: '这一段没有译成' };
      done.push(p);
      reply.used?.forEach((t) => used.add(t));
      reply.missed?.forEach((t) => missed.add(t));
      return { role: p.role, text: reply.text, ...(highlight && reply.marks ? { marks: reply.marks } : {}) };
    });
    const doubt = slang ? suspects(m.parts).map((s) => `「${s.word}」`) : [];
    return {
      parts,
      quoteHandle: m.quoteHandle,
      notes: [...notesOf(done, xLangName(to, true), m.bill, m.truncated, used, missed), ...(doubt.length ? [`疑似俚语/黑话，译文不一定准：${doubt.join('')}`] : [])],
    };
  }

  // 在浮层里打字：在最外层就拦下，X 挂在页面上的单键快捷键（j、l、n、/…）收不到。字照样打得进去——拦的是通知，不是输入
  for (const type of ['keydown', 'keypress', 'keyup'] as const) {
    window.addEventListener(
      type,
      (e) => {
        const mine = showing;
        if (!mine?.form || !e.isTrusted) return;
        const path = e.composedPath();
        if (!path.includes(mine.tip)) return;
        e.stopImmediatePropagation();
        // 输入法选字时的回车、Esc 是给输入法的
        if (type !== 'keydown' || e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Escape') mine.form.cancel();
        else if (e.key === 'Enter' && path[0] instanceof HTMLInputElement) mine.form.save();
      },
      { capture: true },
    );
  }

  /** 定大小和位置（见 core 的 placeXTranslation、growXTranslation）。reach：里面有没有要点的东西 */
  function place(reach: Reach): void {
    if (!showing) return;
    const { tip, article, card } = showing;
    const view = { width: document.documentElement.clientWidth, height: innerHeight };
    // 量大小用替身：在眼前这份上放开高度、换宽度，浏览器会把里面滚到的位置清掉
    const probe = tip.cloneNode(true) as HTMLDivElement;
    probe.popover = null;
    probe.style.cssText = 'visibility: hidden; left: 0; top: 0;';
    for (const i of probe.querySelectorAll('[autofocus]')) i.removeAttribute('autofocus');
    card.root.append(probe);
    const heightAt = (width: number): number => {
      probe.style.width = `${width}px`;
      return probe.getBoundingClientRect().height;
    };
    const fresh = (): XSpot => placeXTranslation({ heightAt, card: article.getBoundingClientRect(), text: card.texts.map((t) => t.getBoundingClientRect()), pointer, view });
    const home = showing.settled && showing.home ? showing.home : fresh();
    const spot = showing.settled ? growXTranslation({ home, heightAt, view }) : home;
    probe.remove();
    tip.style.width = `${spot.width}px`;
    tip.style.maxHeight = `${spot.scrolls ? spot.height : view.height - X_TRANSLATE.gapPx - spot.top}px`;
    tip.style.left = `${spot.left}px`;
    tip.style.top = `${spot.top}px`;
    showing.reach = reach;
    showing.home = home;
    showing.patient = spot.scrolls || reach === 'must';
    showing.enter = showing.patient || (reach === 'may' && spot.beside) ? 'all' : reach === 'may' ? 'button' : undefined;
    if (showing.enter) tip.dataset.enter = showing.enter;
    else delete tip.dataset.enter;
    tip.toggleAttribute('data-scroll', spot.scrolls);
    showing.box = { left: spot.left, top: spot.top, right: spot.left + spot.width, bottom: spot.top + spot.height };
  }

  // ── 鼠标 ──（只看，不拦；只认真的鼠标 / 触控笔，页面脚本造的事件、手指点一下带出来的不算）

  const real = (e: PointerEvent): boolean => e.isTrusted && e.pointerType !== 'touch' && deps.settings().on;
  const LISTEN = { capture: true, passive: true } as const;

  /** 鼠标现在停在 path 上：在浮层里（或刚存完、还没动）就留着；换了卡片就收起来、重新计时 */
  function enter(path: readonly EventTarget[]): void {
    if (showing && (showing.form || path.includes(showing.tip) || (showing.hold && within(showing.hold, pointer)))) {
      stay();
      disarm();
      over = undefined;
      return;
    }
    const next = deps.cardAt(path);
    if (showing) {
      if (next === showing.article) stay();
      else leave();
    }
    if (next === over) return;
    over = next;
    retries = 0;
    if (next) arm();
    else disarm();
  }

  document.addEventListener(
    'pointermove',
    (e) => {
      if (!real(e)) return;
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      if (showing?.hold) {
        if (within(showing.hold, pointer)) return;
        showing.hold = undefined;
        enter(e.composedPath());
        return;
      }
      // 浮层在卡片里面（卡片比屏幕还高）而鼠标移到了它下面：让开
      if (showing && !showing.enter && within(showing.box, pointer)) place('no');
      // 只有按钮点得到的浮层：鼠标正穿过它往按钮去，等着
      if (leaveTimer !== undefined && showing?.enter === 'button' && within(showing.box, pointer)) {
        stay();
        leaveTimer = setTimeout(close, X_TRANSLATE.leaveMs);
      }
    },
    LISTEN,
  );
  document.addEventListener(
    'pointerover',
    (e) => {
      if (!real(e)) return;
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      enter(e.composedPath());
    },
    LISTEN,
  );
  // 移出窗口
  document.documentElement.addEventListener('pointerleave', () => {
    over = undefined;
    disarm();
    leave();
  });
  // 按下鼠标（点开帖子、点赞、选文字）：收起来，移开再停上来才弹
  document.addEventListener(
    'pointerdown',
    (e) => {
      // 正在填术语时点别处也不收（多半是去正文里选那个词）；要收就点「取消」或按 Esc
      if (showing && (showing.form || e.composedPath().includes(showing.tip))) return;
      disarm();
      close();
    },
    LISTEN,
  );
  // 页面一滚就收；停下来之后从头计时，所以快速划过时间线什么都不发生
  window.addEventListener(
    'scroll',
    () => {
      if (showing?.form) return;
      close();
      if (over && deps.settings().on) arm();
    },
    LISTEN,
  );

  // 窗口大小、页面缩放变了：重新放（填着术语时也不会留在屏幕外面）
  window.addEventListener('resize', () => {
    if (!showing) return;
    place(showing.reach);
  });

  return {
    /** 页面有变化：开着的那张不在了、换成了别的帖子就收起来 */
    sync: () => {
      if (showing && !showing.card.intact()) close();
    },
    /** 设置变了、离开了时间线、扩展失效：收起来，从头来过 */
    reset: () => {
      disarm();
      close();
      over = undefined;
      const { on, slang } = deps.settings();
      if (!on) forget();
      if (slang !== slangOn) {
        slangOn = slang;
        if (!slang) return;
        // 关着时译的没有判过：作废，等着的也不要
        changes++;
        forget();
      }
    },
    glossaryChanged: (next) => glossaryChanged(next),
    translated,
  };
}
