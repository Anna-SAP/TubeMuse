// X 帖子悬停翻译的页面部分（2026-12-24 新增，见 DECISIONS §134）：鼠标在一张外文帖子的卡片上停满时间，旁边弹出正文的译文，移开就收。
// 由 x-context.ts 装上（同一个内容脚本）：认卡片、读正文、哪些卡片归我们管都用它的，这里只管计时、向后台要译文、画浮层。
// - 停满之前什么都不做；停满了才读这一张的正文，交给扩展后台用 Chrome 自带的本机翻译译。这个文件自己不发网络请求。
// - 译好的按"帖子 + 目标语言 + 正文"记在这个标签页的内存里，再停上来不再要；同一时间只译最新停上的那一条（后台把前一条停掉）。
// - 浮层放在这张卡片自己那块 Shadow DOM 里、用浏览器的顶层（popover）显示：不占位置，不改动 X 的元素；全部用文字写入。
//   卡片被 X 拿走，浮层跟着没了；X 把同一个元素换成别的帖子时收起来——迟到的译文只画给它自己那一条。
// - 「回复」徽章的原帖预览开着、或鼠标在 TubeMuse 自己的徽章和按钮上时不弹，两个浮层不会叠在一起。

import { X_CONTEXT, X_TRANSLATE } from '../config/defaults';
import { hashString } from '../core/text';
import {
  X_TRANSLATE_MSG,
  placeXTranslation,
  planXTranslation,
  sanitizeXTranslateReply,
  xLangName,
  xTranslateProblem,
  xTranslationWidth,
  type XBody,
  type XPlanPart,
  type XRect,
  type XSegment,
  type XSegmentReply,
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
  settings: () => { on: boolean; to: string; delayMs: number };
  /** 事件路径 → 停在哪张帖子卡片上；停在 TubeMuse 自己的东西、回复框上时没有 */
  cardAt: (path: readonly EventTarget[]) => HTMLElement | undefined;
  /** wait = 徽章那一块还没跟上，过一会儿再看；undefined = 这一张不归我们管 */
  read: (article: HTMLElement) => HoverCard | 'wait' | undefined;
  /** 原帖预览开着 */
  busy: () => boolean;
}

export const HOVER_CSS = `
.tip { position: fixed; inset: auto; margin: 0; box-sizing: border-box; overflow-y: auto; overscroll-behavior: contain; padding: 10px 12px; border: 1px solid rgba(120, 134, 148, .4); border-radius: 12px; background: #fff; color: #0f1419; box-shadow: 0 4px 18px rgba(0, 0, 0, .18); font: 400 14px/1.6 system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; cursor: auto; pointer-events: none; }
.tip[data-enter] { pointer-events: auto; }
:host([data-theme="dark"]) .tip { background: #16181c; color: #e7e9ea; }
.tip p { margin: 0 0 6px; overflow-wrap: anywhere; }
.tip p:last-child { margin-bottom: 0; }
.tip .body { white-space: pre-line; }
.tip .label { font-size: 12px; font-weight: 600; color: #536471; }
.tip .body + .label, .tip .foot + .label { margin-top: 10px; padding-top: 8px; border-top: 1px solid rgba(120, 134, 148, .3); }
.tip .foot { font-size: 12px; color: #536471; }
:host([data-theme="dark"]) .tip .label, :host([data-theme="dark"]) .tip .foot { color: #8b98a5; }
`;

interface Showing {
  article: HTMLElement;
  card: HoverCard;
  key: string;
  to: string;
  plan: XPlanPart[];
  tip: HTMLDivElement;
  /** 译回来的；还没有是空的 */
  parts: XSegmentReply[] | undefined;
  /** 后台没应答：扩展刚更新过 */
  orphaned: boolean;
  /** 里面有东西可点、或要滚动着看：鼠标可以移进去 */
  enterable: boolean;
  box: XRect;
}

const within = (r: XRect, p: { x: number; y: number }): boolean => p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;

function line(cls: string, text: string): HTMLParagraphElement {
  const p = document.createElement('p');
  p.className = cls;
  p.textContent = text;
  return p;
}

export function installHoverTranslate(deps: HoverDeps): { sync: () => void; reset: () => void } {
  /** 要过的译文：pending = 正在译 */
  const cache = new Map<string, 'pending' | XSegmentReply[]>();
  const pointer = { x: -1, y: -1 };
  /** 鼠标现在停在哪张卡片上 */
  let over: HTMLElement | undefined;
  let showing: Showing | undefined;
  let retries = 0;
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
  /** 移开：平常立刻收；浮层里有东西可点、可滚的稍等一下，来得及移进去 */
  const leave = (): void => {
    if (!showing) return;
    if (!showing.enterable) close();
    else leaveTimer ??= setTimeout(close, X_TRANSLATE.leaveMs);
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
    if (!on) return;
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
    tip.setAttribute('role', 'tooltip');
    showing = { article, card, key, to, plan, tip, parts: known === 'pending' ? undefined : known, orphaned: false, enterable: false, box: { left: 0, top: 0, right: 0, bottom: 0 } };
    card.root.append(tip);
    tip.showPopover();
    paint();
    if (!known) request(key, segments, to);
  }

  function request(key: string, segments: XSegment[], to: string): void {
    remember(key, 'pending');
    chrome.runtime
      .sendMessage({ type: X_TRANSLATE_MSG.translate, segments, to })
      .then(
        (raw: unknown): XTranslateReply | undefined => sanitizeXTranslateReply(raw, segments.length),
        () => undefined,
      )
      .then((reply) => {
        const mine = showing?.key === key ? showing : undefined;
        // 全译成了才记着：语言包没下载之类的，下次停上来要重新问
        if (reply && 'parts' in reply && reply.parts.every((p) => p.ok)) remember(key, reply.parts);
        else cache.delete(key);
        if (!mine) return;
        if (!reply) mine.orphaned = true;
        else if ('parts' in reply) mine.parts = reply.parts;
        // 中途去译了别的、现在又停回这一条：再要一次
        else if (reply.dropped === 'superseded') return request(key, segments, to);
        else return close();
        if (mine.card.intact()) paint();
        else close();
      });
  }

  function remember(key: string, value: 'pending' | XSegmentReply[]): void {
    cache.delete(key);
    cache.set(key, value);
    for (const k of cache.keys()) {
      if (cache.size <= X_TRANSLATE.maxCached) break;
      if (cache.get(k) !== 'pending') cache.delete(k);
    }
  }

  function paint(): void {
    if (!showing) return;
    const { plan, card, parts, to, tip, orphaned } = showing;
    const target = xLangName(to, true);
    const out: HTMLElement[] = [];
    /** 没译成的那几块缺的是哪种原文（带去设置页） */
    let missing: string | undefined;
    const done: XPlanPart[] = [];
    let at = 0;
    for (const p of plan) {
      if (plan.length > 1 || p.role === 'quote') out.push(line('label', p.role === 'post' ? '正文' : card.quoteHandle ? `引用 @${card.quoteHandle}` : '引用的帖子'));
      if (!p.segment) {
        out.push(line('foot', `原文就是${xLangName(p.source)}，没有译`));
        continue;
      }
      const reply = parts?.[at++];
      if (orphaned) continue;
      if (!reply) out.push(line('foot', '正在用本机翻译…'));
      else if (reply.ok) {
        const body = line('body', reply.text);
        body.lang = to === 'zh' ? 'zh-CN' : to;
        body.dataset.tipPart = p.role;
        out.push(body);
        done.push(p);
      } else {
        const why = line('foot', xTranslateProblem(reply.reason, p.source, to, IS_FIREFOX));
        why.dataset.tipProblem = reply.reason;
        out.push(why);
        missing ??= p.source;
      }
    }
    if (orphaned) out.push(line('foot', 'TubeMuse 刚更新或重新加载过，刷新这个页面后再停上来'));
    if (missing) {
      const go = document.createElement('button');
      go.type = 'button';
      go.textContent = '去设置页';
      const source = missing;
      go.addEventListener('click', () => {
        void chrome.runtime.sendMessage({ type: X_TRANSLATE_MSG.settings, source }).catch(() => undefined);
        close();
      });
      out.push(go);
    }
    if (done.length) {
      const from = [...new Set(done.map((p) => xLangName(p.source)))].join('、');
      const notes = [
        `${from} → ${target}，Chrome 在本机译的`,
        done.some((p) => p.guessed) && '原文语言是按文字猜的',
        card.truncated && '帖子折叠着，只译了露出来的部分',
        done.some((p) => p.cut) && `太长，只译了前 ${X_TRANSLATE.maxChars} 字`,
      ].filter((n): n is string => !!n);
      const foot = line('foot', notes.join(' · '));
      foot.dataset.tipFoot = '';
      out.push(foot);
    }
    tip.replaceChildren(...out);
    place(!!missing);
  }

  /** 放在卡片旁边：不盖正文、不压鼠标（见 core 的 placeXTranslation） */
  function place(clickable: boolean): void {
    if (!showing) return;
    const { tip, article, card } = showing;
    const view = { width: document.documentElement.clientWidth, height: innerHeight };
    const rect = article.getBoundingClientRect();
    const { side, width } = xTranslationWidth(rect, view);
    tip.style.width = `${width}px`;
    tip.style.maxHeight = 'none';
    const height = tip.getBoundingClientRect().height;
    const spot = placeXTranslation({ side, width, height, card: rect, text: card.texts.map((t) => t.getBoundingClientRect()), pointer, view });
    tip.style.maxHeight = `${spot.maxHeight}px`;
    tip.style.left = `${spot.left}px`;
    tip.style.top = `${spot.top}px`;
    showing.enterable = clickable || height > spot.maxHeight;
    tip.toggleAttribute('data-enter', showing.enterable);
    showing.box = { left: spot.left, top: spot.top, right: spot.left + width, bottom: spot.top + Math.min(height, spot.maxHeight) };
  }

  // ── 鼠标 ──（只看，不拦；只认真的鼠标 / 触控笔，页面脚本造的事件、手指点一下带出来的不算）

  const real = (e: PointerEvent): boolean => e.isTrusted && e.pointerType !== 'touch' && deps.settings().on;
  const LISTEN = { capture: true, passive: true } as const;

  document.addEventListener(
    'pointermove',
    (e) => {
      if (!real(e)) return;
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      // 浮层在卡片里面（卡片比屏幕还高）而鼠标移到了它下面：让开
      if (showing && !showing.enterable && within(showing.box, pointer)) place(false);
    },
    LISTEN,
  );
  document.addEventListener(
    'pointerover',
    (e) => {
      if (!real(e)) return;
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      const path = e.composedPath();
      if (showing && path.includes(showing.tip)) return stay();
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
      if (showing && e.composedPath().includes(showing.tip)) return;
      disarm();
      close();
    },
    LISTEN,
  );
  // 页面一滚就收；停下来之后从头计时，所以快速划过时间线什么都不发生
  window.addEventListener(
    'scroll',
    () => {
      close();
      if (over && deps.settings().on) arm();
    },
    LISTEN,
  );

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
      if (!deps.settings().on) cache.clear();
    },
  };
}
