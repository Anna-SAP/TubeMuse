// X 网页版时间线的「上下文解读」（2026-12-21 新增，见 DECISIONS §118）。只在首页时间线上工作。
// 1. 类型徽章：每张帖子卡片的操作栏上方贴一个小标签——独立帖 / 回复 / 引用 / 转发 / 串帖中段 / 未知。
//    这个脚本只抓 DOM 结构信号（转发提示行、回复对象行、内嵌引用卡片、头像上下的串帖连接线、帖子链接），
//    判定是 core/x-context.ts 里的纯函数（classifyXCard），不看正文。
// 2. 手动解读：徽章旁边一个「解读」按钮。只有你点某一条时，才读那一条的作者和正文，以及页面上已经有的引用原帖、回复对象、
//    同一作者相邻的帖子，交给扩展后台调一次大模型；三行结果显示在那条帖子下面（操作栏上方）。不随滚动自动解读，不批量解读。
// 3. 串帖提示：判定为串帖中段时，徽章旁写"这是串帖中间一条"；解读时带上同一作者相邻的、已经渲染在页面上的帖子。
// 红线（构建时检查）：不发任何网络请求、不读写 Cookie / 页面存储、不点击或模拟点击 X 的任何按钮（不展开串帖、不点"显示更多"）、
// 不滚动页面、不写扩展存储；写页面只用 createElement + textContent，自己的东西放在 Shadow DOM 里。
// X 的页面结构会变：所有选择器集中在下面的 SEL；抓不到卡片骨架（作者、放徽章的位置）或读的时候出错，就不显示徽章，
// 不报错、不往控制台写任何东西（用户 2026-12-21 定的）。抓到了骨架但信号不够判定的，显示「未知」。
// 容错（2026-12-22，用户在真实页面上一个徽章都没看到之后加的，见 DECISIONS §120）：骨架的每一样都有备用认法——
// 卡片：任何 <article>（不要求带 X 的卡片标记）；作者：作者栏的标记 → 帖子链接里的用户名；
// 放徽章的位置：role=group 的操作栏上方 → 靠回复 / 转帖 / 喜欢按钮认出的操作栏上方 → 卡片内容那一栏的末尾。
// 设置页的「检查 X 页面」问这个脚本要一份检查结果：只有个数和几张卡片的结构摘要（标签、几样结构标记，文字只写字数），
// 只在你点的时候数一次，交给设置页显示，不存、不发给任何地方。
// 照真实页面校准（2026-12-22，用户发回了检查结果，见 DECISIONS §121）：真实的时间线上卡片不带任何 data-testid，也没有 <time>。
// 所以每一样都先按结构认，X 的标记只是"有就用"：帖子链接 = 网址正好是 /<用户>/status/<ID> 的第一个链接；作者栏 = 包着它和名字的
// 最小的那一块；正文 = 带 lang 的块；头像 = 作者栏前面的空方块；操作栏 = 最后一个放着几个按钮的 role=group。
// 转发 / 回复 / 引用 / 串帖在这一版页面上的样子还没见过：按"作者栏前面带文字的主页链接 / 正文之外的 @用户名 链接 /
// 指向另一条帖子的链接或第二个带 lang 的块 / 头像上下的细线"认，认错了靠「检查 X 页面」给出的几张卡片再校准。

import { DEFAULT_SETTINGS, X_CONTEXT } from '../config/defaults';
import { X_PAGES } from '../config/endpoints';
import {
  X_CONTEXT_MSG,
  X_INTERPRET_LINES,
  X_KIND_LABEL,
  X_THREAD_MIDDLE_HINT,
  classifyXCard,
  connectorSide,
  isXTimelineUrl,
  pickThreadContext,
  sanitizeXInterpretReply,
  xBadgeTitle,
  xCostNote,
  xHandleFromHref,
  xLinkKind,
  xStatusHandleFromHref,
  xStatusIdFromAnyHref,
  xStatusIdFromHref,
  type XAuthor,
  type XCardKind,
  type XCardSignals,
  type XCardVerdict,
  type XDiagReport,
  type XInterpretInput,
  type XInterpretReply,
  type XPostText,
} from '../core/x-context';

// ── 选择器：X 改版时只改这里 ──

const SEL = {
  /** 时间线上的一张帖子卡片：任何 <article>（读得出骨架的才算数） */
  card: 'article',
  /** X 给帖子卡片打的标记：不靠它认卡片，只在检查结果里数一下还在不在 */
  cardMark: 'article[data-testid="tweet"]',
  /** 作者栏（名字、@用户名、发布时间）的标记；没有标记时按结构找（见 readCard） */
  userName: '[data-testid="User-Name"]',
  /** 正文：X 的标记；没有标记的那一版页面上是带 lang 的块（X 给每条正文标了语言） */
  text: '[data-testid="tweetText"], div[lang]',
  /** 正文折叠着时的"显示更多"（只看在不在，不点） */
  showMore: '[data-testid="tweet-text-show-more-link"]',
  /** 操作栏（回复、转帖、喜欢那一排）：徽章放在它上面 */
  actions: '[role="group"]',
  /** 操作栏里的按钮：确认哪个 role=group 是操作栏；操作栏不再是 role=group 时，靠它们找到那一排 */
  actionButtons: '[data-testid="reply"], [data-testid="retweet"], [data-testid="unretweet"], [data-testid="like"], [data-testid="unlike"], [data-testid="bookmark"], [data-testid="removeBookmark"]',
  /** 按钮没有标记时：只数是不是按钮 */
  anyButton: 'button, [role="button"]',
  /** 卡片顶上的提示行（"某某 已转帖"）的标记；没有标记时按结构找 */
  socialContext: '[data-testid="socialContext"]',
  /** 头像的标记：串帖连接线在它的正上方 / 正下方；没有标记时按结构找 */
  avatar: '[data-testid="Tweet-User-Avatar"]',
  /** 内嵌的引用卡片：一个可点的块，里面另有一个作者栏 */
  quoteBox: 'div[role="link"]',
  /** 帖子链接（这条帖子自己的、引用的原帖的、图片页的） */
  statusLink: 'a[href*="/status/"]',
  time: 'time',
  /** 图片、视频、链接卡片的标记（只看在不在） */
  media: '[data-testid="tweetPhoto"], [data-testid="videoPlayer"], [data-testid="card.wrapper"]',
  /** 没有标记时：够大的图、视频（只看在不在） */
  picture: 'img, video',
  link: 'a[href]',
  /** 连接线、头像栏里的方块都是空的块 */
  thinLine: 'div:empty',
} as const;

const ATTR = 'data-tubemuse';
const HOST = 'x-context';

type XContextSettings = typeof DEFAULT_SETTINGS.xContext;
let settings: XContextSettings = { ...DEFAULT_SETTINGS.xContext };
let dead = false;

function alive(): boolean {
  try {
    return !!chrome.runtime?.id;
  } catch {
    return false;
  }
}

// ── 读一张卡片（只读；读不出骨架就返回 undefined）──

interface CardRead {
  article: HTMLElement;
  /** 卡片的"头"：作者栏（名字、@用户名、发布时间那一块） */
  head: Element;
  /** 这条帖子自己的正文块；只发图的没有 */
  text: Element | undefined;
  /** 操作栏；没认出来时没有 */
  bar: Element | undefined;
  /** 徽章那一块放在哪儿：parent 里、before 的前面（before 为 null = 放在 parent 的末尾） */
  anchor: { parent: Element; before: Element | null };
  /** 骨架是靠哪种办法认出来的（检查结果里数） */
  via: { author: 'mark' | 'link'; anchor: 'group' | 'buttons' | 'column' };
  quote: Element | undefined;
  signals: XCardSignals;
  verdict: XCardVerdict;
  /** 帖子 ID（来自带发布时间的帖子链接）；广告没有 */
  id: string | undefined;
  author: XAuthor;
  reposter: XAuthor | undefined;
  replyHandles: string[];
}

/** 一段文字：表情是图片时取它的替代文字，换行照算 */
function readText(el: Element | null | undefined): string {
  let out = '';
  const walk = (n: Node): void => {
    if (n.nodeType === Node.TEXT_NODE) out += n.nodeValue ?? '';
    else if (n instanceof HTMLImageElement) out += n.alt;
    else if (n instanceof HTMLBRElement) out += '\n';
    else if (!(n instanceof HTMLButtonElement)) n.childNodes.forEach(walk);
  };
  if (el) walk(el);
  return out;
}

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** 作者栏 → 名字和用户名。信息流里名字、@用户名都是主页链接；引用卡片里是纯文字 */
function readAuthor(box: Element): XAuthor {
  let name = '';
  let handle = '';
  for (const a of box.querySelectorAll<HTMLAnchorElement>(SEL.link)) {
    const h = xHandleFromHref(a.href, X_PAGES);
    if (!h || a.closest(SEL.text)) continue;
    handle ||= h;
    const t = squash(readText(a));
    if (t && !t.startsWith('@')) name ||= t;
  }
  if (!handle || !name) {
    // 没有链接（引用卡片）：按文字找，"@xxx"是用户名，它前面的第一段是名字。正文里的不算
    const parts = [...box.querySelectorAll('span, div')].filter((s) => !s.firstElementChild && !s.closest(SEL.text)).map((s) => squash(readText(s)));
    for (const t of parts) {
      const m = /^@([A-Za-z0-9_]{1,15})$/.exec(t);
      if (m) handle ||= m[1]!;
      else if (t && !handle && !/^[·•]$/.test(t)) name ||= t;
    }
  }
  return { name, handle };
}

const transparent = (color: string): boolean => color === 'transparent' || /^rgba\(.*,\s*0\)$/.test(color);

/** 这个块看得见颜色吗：有底色，或者左 / 右有带颜色的边线（连接线两种画法都有） */
function tint(el: Element): '' | '有底色' | '有边线' {
  const s = getComputedStyle(el);
  if (!transparent(s.backgroundColor)) return '有底色';
  if ((parseFloat(s.borderLeftWidth) > 0 && !transparent(s.borderLeftColor)) || (parseFloat(s.borderRightWidth) > 0 && !transparent(s.borderRightColor))) return '有边线';
  return '';
}

/** 几个元素共同的最近祖先 */
function commonAncestor(els: readonly Element[]): Element | null {
  let top: Element | null = els[0] ?? null;
  for (const e of els) while (top && !top.contains(e)) top = top.parentElement;
  return top;
}

/** b 在文档里排在 a 的后面（a 包着 b 也算） */
const follows = (a: Node, b: Node): boolean => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

/** 读不出骨架的原因（检查结果里数） */
type Miss = 'author' | 'anchor';

function readCard(article: HTMLElement, miss?: (why: Miss) => void): CardRead | undefined {
  const ours = (el: Element): boolean => !!el.closest(`[${ATTR}]`);
  /** el 在不在卡片里某个 sel 块的里面 */
  const inside = (el: Element, sel: string): boolean => {
    const box = el.closest(sel);
    return !!box && box !== article && article.contains(box);
  };
  const handleOf = (a: HTMLAnchorElement): string | undefined => xHandleFromHref(a.href, X_PAGES);

  // 帖子链接：网址正好是 /<用户>/status/<ID> 的链接（不在正文里）。这条帖子自己的那个——带着 <time> 的优先；
  // X 不再用 <time> 的那一版页面上（2026-12-22 用户发回的结构），取卡片里的第一个（作者栏在最前面）
  const statusLinks = [...article.querySelectorAll<HTMLAnchorElement>(SEL.statusLink)].filter((a) => !ours(a) && !inside(a, SEL.text) && !!xStatusIdFromHref(a.href, X_PAGES));
  const permalink = statusLinks.find((a) => !!a.querySelector(SEL.time)) ?? statusLinks[0];
  const id = permalink ? xStatusIdFromHref(permalink.href, X_PAGES) : undefined;
  // 内嵌的引用卡片（之一）：一个可点的块，里面另有作者栏 / 正文 / 发布时间，不包着这条帖子自己的链接和操作栏
  let quote: Element | undefined = [...article.querySelectorAll(SEL.quoteBox)].find(
    (d) => !ours(d) && !!d.querySelector(`${SEL.userName}, ${SEL.text}, ${SEL.time}`) && !(permalink && d.contains(permalink)) && !d.querySelector(SEL.actionButtons) && !d.querySelector(SEL.actions),
  );
  const own = (el: Element): boolean => !(quote?.contains(el) ?? false) && !ours(el);

  // ── 卡片骨架之一：作者。作者栏的标记 → 没有标记时取帖子链接里的用户名。都没有就当没抓到（不显示徽章）
  const userName = [...article.querySelectorAll(SEL.userName)].find(own);
  let author: XAuthor;
  /** 卡片的"头"：作者栏 */
  let head: Element;
  if (userName) {
    author = readAuthor(userName);
    head = userName;
  } else {
    const handle = permalink ? xStatusHandleFromHref(permalink.href, X_PAGES) : undefined;
    if (!permalink || !handle) {
      miss?.('author');
      return undefined;
    }
    // 指向这个人主页、带文字的链接：文字不是"@用户名"的那个是名字（头像链接里只有图，不算；名字全是表情时只剩"@用户名"那个）
    const mine = [...article.querySelectorAll<HTMLAnchorElement>(SEL.link)].filter((a) => own(a) && !inside(a, SEL.text) && handleOf(a)?.toLowerCase() === handle.toLowerCase());
    const worded = mine.filter((a) => !!(a.textContent ?? '').trim());
    const names = worded.filter((a) => !(a.textContent ?? '').trim().startsWith('@'));
    const marks = names.length ? names : worded;
    // 作者栏：包着帖子链接和名字的最小的那一块（里面不能有正文、操作栏）；找不到就只拿帖子链接当"头"
    head = permalink;
    for (let up = permalink.parentElement; up && up !== article && !up.querySelector(`${SEL.text}, ${SEL.actions}`); up = up.parentElement) {
      if (marks.some((a) => up.contains(a))) {
        head = up;
        break;
      }
    }
    // 名字：作者栏里的那个链接；名字全是表情（图片）时取替代文字
    const nameLink =
      names.find((a) => head.contains(a)) ??
      (head === permalink
        ? names[0]
        : mine.find((a) => {
            const t = squash(readText(a));
            return head.contains(a) && !!t && !t.startsWith('@');
          }));
    author = { name: nameLink ? squash(readText(nameLink)) : '', handle };
  }

  // 指向另一条帖子的链接（作者栏之后、正文之外）：引用的原帖。它和它后面的带 lang 的块都不是这一条的正文
  const foreign = id
    ? [...article.querySelectorAll<HTMLAnchorElement>(SEL.statusLink)].find((a) => {
        if (!own(a) || head.contains(a) || !follows(head, a) || inside(a, SEL.text)) return false;
        const other = xStatusIdFromAnyHref(a.href, X_PAGES);
        return !!other && other !== id;
      })
    : undefined;
  const texts = [...article.querySelectorAll(SEL.text)].filter((t) => own(t) && !head.contains(t) && !t.contains(head) && follows(head, t) && !(t.parentElement && inside(t.parentElement, SEL.text)));
  const text = texts.find((t) => !(foreign && (foreign.contains(t) || follows(foreign, t))));

  // ── 卡片骨架之二：放徽章的位置。
  // 1. 操作栏是 role=group 的那一排：里面有回复 / 转帖 / 喜欢按钮的那个；按钮没有标记时取作者之后最后一个放着几个按钮的（不在图片、视频里的）
  // 2. 操作栏不再是 role=group：回复 / 转帖 / 喜欢这些按钮共同的那一排
  // 3. 都认不出：卡片内容那一栏（头像旁边、作者和正文所在的那一栏）的末尾
  const groups = [...article.querySelectorAll(SEL.actions)].filter((g) => own(g) && !inside(g, SEL.media) && !g.contains(head) && !(text && g.contains(text)) && follows(head, g));
  const buttons = [...article.querySelectorAll(SEL.actionButtons)].filter(own);
  let bar: Element | undefined = groups.filter((g) => buttons.some((b) => g.contains(b))).pop();
  let anchorVia: CardRead['via']['anchor'] = 'group';
  if (!bar && buttons.length >= 2) {
    const row = commonAncestor(buttons);
    if (row && row !== article && !row.contains(head) && !(text && row.contains(text))) {
      bar = row;
      anchorVia = 'buttons';
    }
  }
  if (!bar && !buttons.length) bar = groups.filter((g) => g.querySelectorAll(SEL.anyButton).length >= 2).pop() ?? groups.pop();
  // 认到的可能只是操作栏里的一簇（左边回复 / 转帖 / 喜欢，右边书签 / 分享各一簇）：外面那层还是横着排的，就往外取到整排，
  // 不然那一块会被塞进这一排里面
  for (let up = bar?.parentElement; bar && up && up !== article && !up.contains(head) && !(text && up.contains(text)); up = bar.parentElement) {
    const style = getComputedStyle(up);
    if (!style.display.includes('flex') || !style.flexDirection.startsWith('row')) break;
    bar = up;
  }

  // 内嵌的引用卡片（之二，没有 role=link 的那一版页面）：指向另一条帖子的链接所在的那一块，或者正文之后另一个带 lang 的块所在的那一块
  if (!quote) {
    const second = text ? texts.find((t) => t !== text && follows(text, t) && !(bar?.contains(t) ?? false)) : undefined;
    const seed = foreign && !(bar?.contains(foreign) ?? false) ? foreign : second;
    if (seed) {
      let box: Element = seed;
      // 链接本身就包着原帖的正文：就是它。否则往外取到最大的、还不包着这一条的作者栏 / 正文 / 操作栏的那一块
      const blocked = (e: Element): boolean => e === article || e.contains(head) || (!!text && e.contains(text)) || (!!bar && e.contains(bar));
      if (!(seed === foreign && seed.querySelector(SEL.text))) while (box.parentElement && !blocked(box.parentElement)) box = box.parentElement;
      quote = box;
    }
  }

  // 头像：X 的标记；没有标记的那一版页面上，是作者栏前面（头像那一栏里）的一个空方块，再不然是指向主页、里面只有图的链接
  const avatar: Element | undefined =
    [...article.querySelectorAll(SEL.avatar)].find(own) ??
    [...article.querySelectorAll(SEL.thinLine)].find((d) => {
      if (!own(d) || !follows(d, head)) return false;
      const r = d.getBoundingClientRect();
      return r.width >= X_CONTEXT.avatarBox.minPx && r.height >= X_CONTEXT.avatarBox.minPx && Math.abs(r.width - r.height) <= X_CONTEXT.avatarBox.maxSkewPx;
    }) ??
    [...article.querySelectorAll<HTMLAnchorElement>(SEL.link)].find((a) => {
      if (!own(a) || !handleOf(a) || !a.querySelector('img') || (a.textContent ?? '').trim()) return false;
      const r = a.getBoundingClientRect();
      return r.width >= X_CONTEXT.avatarBox.minPx && r.height >= X_CONTEXT.avatarBox.minPx;
    });

  let anchor: CardRead['anchor'];
  if (bar?.parentElement) anchor = { parent: bar.parentElement, before: bar };
  else {
    bar = undefined;
    const row = avatar ? commonAncestor([avatar, head]) : null;
    const column = row ? [...row.children].find((c) => c.contains(head)) : undefined;
    if (!column || !avatar || column === head || column.contains(avatar) || (text && !column.contains(text))) {
      miss?.('anchor');
      return undefined;
    }
    anchor = { parent: column, before: null };
    anchorVia = 'column';
  }

  // 转发提示行："某某 已转帖"，本身是（或包着）一个指向转发者主页的链接。X 的标记 → 没有标记时：作者栏前面带文字的主页链接
  let reposter: XAuthor | undefined;
  const social = [...article.querySelectorAll(SEL.socialContext)].find(own);
  let socialLink = social ? (social.closest<HTMLAnchorElement>(SEL.link) ?? social.querySelector<HTMLAnchorElement>(SEL.link)) : null;
  if (social) {
    const handle = socialLink ? handleOf(socialLink) : undefined;
    if (handle) reposter = { name: squash(readText(social.querySelector('span span') ?? null)), handle };
  } else {
    socialLink = [...article.querySelectorAll<HTMLAnchorElement>(SEL.link)].find((a) => own(a) && !a.contains(head) && follows(a, head) && !!handleOf(a) && !!(a.textContent ?? '').trim()) ?? null;
    const handle = socialLink ? handleOf(socialLink) : undefined;
    if (socialLink && handle) {
      // 转发者的名字：链接里的第一段文字
      const first = document.createTreeWalker(socialLink, NodeFilter.SHOW_TEXT);
      let name = '';
      for (let n = first.nextNode(); n && !name; n = first.nextNode()) name = squash(n.nodeValue ?? '');
      reposter = { name, handle };
    }
  }
  // 作者栏上方别的带文字的东西：认不出的提示行（只看有没有，不读它写了什么）
  let stray = false;
  const before = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
  for (let n = before.nextNode(); n && !head.contains(n) && follows(n, head); n = before.nextNode()) {
    const p = n.parentElement;
    if (!p || !(n.nodeValue ?? '').trim() || !own(p) || (social?.contains(p) ?? false) || (socialLink?.contains(p) ?? false)) continue;
    stray = true;
    break;
  }

  // 回复对象行：作者之后、操作栏之前，不在正文、引用卡片、提示行、媒体里的"@用户名"主页链接
  const replyHandles: string[] = [];
  for (const a of article.querySelectorAll<HTMLAnchorElement>(SEL.link)) {
    if (!own(a) || head.contains(a) || inside(a, SEL.text) || bar?.contains(a) || social?.contains(a) || a === socialLink || inside(a, SEL.media)) continue;
    if (!follows(head, a) || (bar && !follows(a, bar))) continue;
    const h = handleOf(a);
    if (h && squash(readText(a)).startsWith('@') && !replyHandles.includes(h)) replyHandles.push(h);
  }

  // 串帖连接线：头像正上方 / 正下方的一条有颜色的竖细线
  let connectorAbove: boolean | null = null;
  let connectorBelow: boolean | null = null;
  const box = avatar?.getBoundingClientRect();
  if (box && box.width > 0 && box.height > 0) {
    connectorAbove = false;
    connectorBelow = false;
    for (const line of article.querySelectorAll(SEL.thinLine)) {
      if (!own(line)) continue;
      const side = connectorSide(line.getBoundingClientRect(), box);
      if (!side || !tint(line)) continue;
      if (side === 'above') connectorAbove = true;
      else connectorBelow = true;
    }
  }

  const signals: XCardSignals = { repostContext: !!reposter, replyRow: replyHandles.length > 0, quoteCard: !!quote, connectorAbove, connectorBelow, permalink: !!id, strayContext: stray && !reposter };
  return { article, head, text, bar, anchor, via: { author: userName ? 'mark' : 'link', anchor: anchorVia }, quote, signals, verdict: classifyXCard(signals), id, author, reposter, replyHandles };
}

/** 读正文（只在你点「解读」时读）：这一条自己的，或它引用的那一条的 */
function readPost(c: CardRead, which: 'own' | 'quote'): XPostText | undefined {
  const inQuote = (el: Element): boolean => c.quote?.contains(el) ?? false;
  const mine = (el: Element): boolean => (which === 'quote' ? inQuote(el) : !inQuote(el)) && !el.closest(`[${ATTR}]`);
  if (which === 'quote' && !c.quote) return undefined;
  const text = which === 'own' ? c.text : [...c.article.querySelectorAll(SEL.text)].find(mine);
  // 引用卡片的作者：它的作者栏；没有作者栏标记时，按文字在整个引用块里找（"@用户名"和它前面的名字）
  const quoteName = which === 'quote' ? (c.quote?.querySelector(SEL.userName) ?? c.quote) : undefined;
  // 带的图片 / 视频（只看在不在）：X 的标记，或者一张够大的图（头像、表情、认证标记都小）、一个视频
  const picture = (el: Element): boolean => {
    if (!mine(el) || el.closest(SEL.text) || c.head.contains(el) || (c.bar?.contains(el) ?? false)) return false;
    const r = el.getBoundingClientRect();
    return r.width >= X_CONTEXT.mediaMinPx && r.height >= X_CONTEXT.mediaMinPx;
  };
  return {
    author: which === 'own' ? c.author : quoteName ? readAuthor(quoteName) : { name: '', handle: '' },
    // 多读一个字：超过上限时后台据此注明"只读到一部分"
    text: readText(text).slice(0, (which === 'own' ? X_CONTEXT.maxTextChars : X_CONTEXT.contextTextChars) + 1),
    truncated: [...c.article.querySelectorAll(SEL.showMore)].some(mine),
    media: [...c.article.querySelectorAll(SEL.media)].some(mine) || [...c.article.querySelectorAll(SEL.picture)].some(picture),
  };
}

/** 页面上按顺序读得出来的全部卡片（读一张出错不影响别的） */
function readCards(): CardRead[] {
  const out: CardRead[] = [];
  for (const article of document.querySelectorAll<HTMLElement>(SEL.card)) {
    try {
      const c = readCard(article);
      if (c) out.push(c);
    } catch {
      // 这一张读不出来：不显示徽章
    }
  }
  return out;
}

/** 两张卡片在时间线上是不是紧挨着：各自那一格（它们共同的容器里各占的那个子块）是相邻的兄弟，中间只隔着不占地方的空块也算 */
function adjacent(prev: CardRead | undefined, cur: CardRead): boolean {
  if (!prev) return false;
  const top = commonAncestor([prev.article, cur.article]);
  if (!top || top === prev.article || top === cur.article) return false;
  const a = [...top.children].find((c) => c.contains(prev.article));
  let b = [...top.children].find((c) => c.contains(cur.article))?.previousElementSibling ?? null;
  while (b && b !== a && !b.querySelector(SEL.card) && b.getBoundingClientRect().height === 0) b = b.previousElementSibling;
  return !!a && b === a;
}

/** 你点了这一条的「解读」：这一条 + 页面上已经有的上下文 */
function buildInput(cards: readonly CardRead[], index: number): XInterpretInput | undefined {
  const c = cards[index];
  const post = c ? readPost(c, 'own') : undefined;
  if (!c || !post) return undefined;
  const pick = pickThreadContext(
    cards.map((x, i) => ({ handle: x.author.handle, connectorAbove: x.signals.connectorAbove === true, connectorBelow: x.signals.connectorBelow === true, adjacentToPrev: adjacent(cards[i - 1], x) })),
    index,
  );
  const at = (i: number): XPostText[] => {
    const p = cards[i] ? readPost(cards[i], 'own') : undefined;
    return p ? [p] : [];
  };
  const quote = readPost(c, 'quote');
  const parent = pick.parent !== undefined ? at(pick.parent)[0] : undefined;
  return {
    kind: c.verdict.kind,
    post,
    ...(c.reposter ? { reposter: c.reposter } : {}),
    ...(quote ? { quote } : {}),
    replyHandles: c.replyHandles,
    ...(parent ? { parent } : {}),
    parentMissing: pick.parentMissing,
    nextMissing: pick.nextMissing,
    threadBefore: pick.before.flatMap(at),
    threadAfter: pick.after.flatMap(at),
  };
}

// ── 解读的状态（只在这个标签页的内存里；刷新页面就没了）──

type RunState = { status: 'pending'; deep?: boolean } | { status: 'done'; reply: Extract<XInterpretReply, { ok: true }>; open: boolean } | { status: 'failed'; message: string; hint?: string };

/** 帖子 ID → 状态。时间线往回滚、卡片重新出现时接着显示，不用再花钱 */
const runs = new Map<string, RunState>();

function remember(id: string, state: RunState): void {
  runs.delete(id);
  runs.set(id, state);
  for (const key of runs.keys()) {
    if (runs.size <= X_CONTEXT.maxCachedResults) break;
    if (runs.get(key)?.status !== 'pending') runs.delete(key);
  }
}

// ── 页面上我们加的东西：每张卡片一个 Shadow DOM 宿主（徽章、提示、按钮、结果）──

const CSS = `
:host { all: initial; display: block; margin: 8px 0 2px; }
.row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font: 500 12px/1.4 system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; color: #536471; }
:host([data-theme="dark"]) .row { color: #8b98a5; }
.badge { box-sizing: border-box; padding: 0 8px; border: 1px solid currentColor; border-radius: 999px; white-space: nowrap; cursor: default; }
.badge[data-kind="reply"] { color: #1d9bf0; }
.badge[data-kind="quote"] { color: #7856ff; }
:host([data-theme="dark"]) .badge[data-kind="quote"] { color: #a08bff; }
.badge[data-kind="repost"] { color: #00a36c; }
.badge[data-kind="thread-middle"] { color: #c2710c; }
:host([data-theme="dark"]) .badge[data-kind="thread-middle"] { color: #e8a13a; }
.badge[data-kind="unknown"] { border-style: dashed; }
.hint { white-space: nowrap; }
button { all: unset; box-sizing: border-box; cursor: pointer; padding: 1px 10px; border-radius: 999px; background: rgba(120, 134, 148, .16); color: inherit; font: inherit; white-space: nowrap; }
button:hover { background: rgba(120, 134, 148, .3); }
button:focus-visible { outline: 2px solid #1d9bf0; outline-offset: 1px; }
button[disabled] { cursor: default; opacity: .6; }
.panel { margin-top: 6px; padding: 8px 12px; border-radius: 12px; background: rgba(120, 134, 148, .12); font: 400 13px/1.55 system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; color: #0f1419; cursor: auto; }
:host([data-theme="dark"]) .panel { color: #e7e9ea; }
.panel p { margin: 0 0 4px; overflow-wrap: anywhere; }
.panel b { font-weight: 600; }
.panel .gap, .panel .foot { font-size: 12px; color: #536471; }
:host([data-theme="dark"]) .panel .gap, :host([data-theme="dark"]) .panel .foot { color: #8b98a5; }
.panel .err { color: #c0392b; }
:host([data-theme="dark"]) .panel .err { color: #ff7b72; }
.panel .tools { display: flex; gap: 8px; margin-top: 6px; font-size: 12px; color: #536471; }
:host([data-theme="dark"]) .panel .tools { color: #8b98a5; }
[hidden] { display: none !important; }
`;

interface Ui {
  host: HTMLElement;
  badge: HTMLSpanElement;
  hint: HTMLSpanElement;
  go: HTMLButtonElement;
  panel: HTMLDivElement;
  /** 这个宿主现在属于哪条帖子（X 会复用元素） */
  id: string | undefined;
  /** 上一次画的内容：一样就不动页面 */
  painted: string;
}

const uis = new WeakMap<HTMLElement, Ui>();

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** 我们这一块里的点击、按键不往外传：不让 X 当成"点了这条帖子"去打开它，也不触发 X 的键盘快捷键 */
const ISOLATED = ['click', 'dblclick', 'auxclick', 'contextmenu', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'keydown', 'keyup', 'keypress'];

function makeUi(): Ui {
  const host = el('div');
  host.setAttribute(ATTR, HOST);
  const root = host.attachShadow({ mode: 'open' });
  const style = el('style');
  style.textContent = CSS;
  const row = el('div', 'row');
  const badge = el('span', 'badge');
  const hint = el('span', 'hint', X_THREAD_MIDDLE_HINT);
  const go = el('button');
  go.type = 'button';
  const panel = el('div', 'panel');
  row.append(badge, hint, go);
  root.append(style, row, panel);
  const ui: Ui = { host, badge, hint, go, panel, id: undefined, painted: '' };
  go.addEventListener('click', () => onGo(ui));
  for (const type of ISOLATED) host.addEventListener(type, (e) => e.stopPropagation());
  uis.set(host, ui);
  return ui;
}

function toolButton(label: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', undefined, label);
  b.type = 'button';
  b.title = title;
  b.addEventListener('click', onClick);
  return b;
}

function paintPanel(ui: Ui, state: RunState | undefined): void {
  const parts: HTMLElement[] = [];
  if (state?.status === 'pending') parts.push(el('p', 'foot', `${state.deep ? '正在深挖这一条（同一个模型，思考强度调高，会慢一些）…' : '正在解读这一条…'}（只发了这一条和页面上读得到的上下文）`));
  else if (state?.status === 'failed') {
    const err = el('p', 'err', `没解读成：${state.message}${state.hint ? `。${state.hint}` : ''}`);
    err.setAttribute('role', 'alert');
    parts.push(err);
  } else if (state?.status === 'done' && state.open) {
    for (const { key, label } of X_INTERPRET_LINES) {
      const p = el('p');
      p.dataset.line = key;
      p.append(el('b', undefined, `${label}：`), document.createTextNode(state.reply.lines[key]));
      parts.push(p);
    }
    for (const gap of state.reply.gaps) parts.push(el('p', 'gap', `注：缺少上下文——${gap}`));
    parts.push(el('p', 'foot', xCostNote(state.reply)));
    const tools = el('div', 'tools');
    tools.append(toolButton('重新解读（深挖）', '用同一个模型、更高的思考强度（high）再解读一遍：比第一次慢一些、贵一些（会再花一次钱）', () => run(ui, true)));
    parts.push(tools);
  }
  ui.panel.replaceChildren(...parts);
  ui.panel.hidden = !parts.length;
}

/** 把这张卡片现在该显示的东西画上去；和上次一样就不碰页面 */
function paint(ui: Ui, c: CardRead, theme: string): void {
  const state = c.id ? runs.get(c.id) : undefined;
  const key = JSON.stringify([c.id, c.verdict, theme, state]);
  ui.id = c.id;
  if (ui.painted === key) return;
  ui.painted = key;
  ui.host.dataset.theme = theme;
  ui.host.dataset.kind = c.verdict.kind;
  ui.badge.dataset.kind = c.verdict.kind;
  ui.badge.textContent = X_KIND_LABEL[c.verdict.kind];
  ui.badge.title = xBadgeTitle(c.verdict);
  ui.hint.hidden = c.verdict.kind !== 'thread-middle';
  // 没有帖子链接的（广告）不解读
  ui.go.hidden = !c.id;
  ui.go.disabled = state?.status === 'pending';
  ui.go.textContent = state?.status === 'pending' ? '解读中…' : state?.status === 'done' ? (state.open ? '收起解读' : '展开解读') : state?.status === 'failed' ? '重试解读' : '解读';
  ui.go.title =
    state?.status === 'done'
      ? '解读结果留在这个标签页里，收起 / 展开不再花钱'
      : '把这一条的正文、作者，和页面上读得到的引用原帖、回复对象、同一作者相邻的帖子发给你选的大模型，解读它在回应什么、梗或背景、作者立场（会花一点钱；只在你点的时候）';
  if (state) ui.host.dataset.state = state.status;
  else delete ui.host.dataset.state;
  paintPanel(ui, state);
}

function onGo(ui: Ui): void {
  const state = ui.id ? runs.get(ui.id) : undefined;
  if (state?.status === 'pending') return;
  if (state?.status === 'done' && ui.id) {
    remember(ui.id, { ...state, open: !state.open });
    return schedule(0);
  }
  run(ui, false);
}

/** 解读 ui 所在的那一条：只这一条，只这一次。again = 点的是「重新解读」，后台按深挖处理（同一个模型，思考强度更高） */
function run(ui: Ui, again: boolean): void {
  if (dead || !alive()) return teardown();
  const id = ui.id;
  if (!id || runs.get(id)?.status === 'pending' || (!again && runs.get(id)?.status === 'done')) return;
  let input: XInterpretInput | undefined;
  try {
    const cards = readCards();
    input = buildInput(
      cards,
      cards.findIndex((c) => c.article.contains(ui.host)),
    );
  } catch {
    input = undefined;
  }
  if (!input) {
    remember(id, { status: 'failed', message: '没读到这条帖子的内容', hint: '刷新 X 页面后再点一次' });
    return schedule(0);
  }
  remember(id, again ? { status: 'pending', deep: true } : { status: 'pending' });
  schedule(0);
  chrome.runtime
    .sendMessage({ type: X_CONTEXT_MSG.interpret, input, deep: again })
    .then(
      (raw: unknown) => sanitizeXInterpretReply(raw),
      (): XInterpretReply => ({ ok: false, message: 'TubeMuse 刚更新或重新加载过', hint: '刷新这个页面后再点' }),
    )
    .then((reply) => {
      remember(id, reply.ok ? { status: 'done', reply, open: true } : { status: 'failed', message: reply.message, ...(reply.hint ? { hint: reply.hint } : {}) });
      schedule(0);
    });
}

/** 徽章那一块放在操作栏的正上方（认不出操作栏时放在卡片内容的末尾）：占自己的一行，不盖住正文，也不占 X 原有的可点区域 */
function ensureUi(c: CardRead, theme: string): void {
  const { parent, before } = c.anchor;
  let ui: Ui | undefined;
  for (const host of c.article.querySelectorAll<HTMLElement>(`[${ATTR}="${HOST}"]`)) {
    const known = uis.get(host);
    if (known && !ui && host.parentElement === parent) ui = known;
    else host.remove();
  }
  if (!ui) {
    ui = makeUi();
    parent.insertBefore(ui.host, before);
  }
  paint(ui, c, theme);
}

function removeAll(): void {
  for (const host of document.querySelectorAll(`[${ATTR}="${HOST}"]`)) host.remove();
}

/** X 现在是深色还是浅色（看页面底色；我们的东西在 Shadow DOM 里，继承不到 X 的颜色） */
function theme(): string {
  const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(getComputedStyle(document.body).backgroundColor);
  if (m && !transparent(getComputedStyle(document.body).backgroundColor)) return 0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3]) < 128 ? 'dark' : 'light';
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

// ── 扫描 ──

/** 读过、之后没变过的卡片不重读（时间线上别处一直在变） */
const cache = new WeakMap<HTMLElement, CardRead>();
let dirty = new Set<HTMLElement>();

/** 往页面上放徽章时出过几次错、最近一次是什么（不报错、不写控制台；只在「检查 X 页面」的结果里说） */
let placeErrors = 0;
let lastError = '';
function noteError(e: unknown): void {
  placeErrors++;
  lastError = (e instanceof Error ? `${e.name}: ${e.message}` : String(e)).slice(0, 200);
}

let timer: ReturnType<typeof setTimeout> | undefined;
function schedule(delay: number = X_CONTEXT.scanDelayMs): void {
  if (dead || timer) return;
  timer = setTimeout(() => {
    timer = undefined;
    try {
      scan();
    } catch (e) {
      // 页面结构对不上：这一轮什么都不显示，不报错
      noteError(e);
    }
  }, delay);
}

function scan(): void {
  if (!alive()) return teardown();
  if (!settings.enabled || !isXTimelineUrl(location.href, X_PAGES)) return removeAll();
  const changed = dirty;
  dirty = new Set();
  // 先全部读完（量位置），再动页面：不来回触发排版
  const jobs: { article: HTMLElement; card: CardRead | undefined }[] = [];
  for (const article of document.querySelectorAll<HTMLElement>(SEL.card)) {
    let card = changed.has(article) ? undefined : cache.get(article);
    if (!card || !card.anchor.parent.isConnected || (card.anchor.before && card.anchor.before.parentElement !== card.anchor.parent)) {
      try {
        card = readCard(article);
      } catch {
        card = undefined;
      }
      // 头像还没排好版（看不出连接线）的先不记：下一轮再读
      if (card && card.signals.connectorAbove !== null) cache.set(article, card);
      else cache.delete(article);
    }
    jobs.push({ article, card });
  }
  const now = theme();
  for (const { article, card } of jobs) {
    try {
      if (card) ensureUi(card, now);
      // 抓不到卡片骨架：不显示徽章（原来有的拿掉）
      else for (const host of article.querySelectorAll(`[${ATTR}="${HOST}"]`)) host.remove();
    } catch (e) {
      // 这一张放不上去：跳过
      noteError(e);
    }
  }
}

// ── 检查 X 页面（设置页问的时候才数；只有个数和结构，没有帖子的文字、用户名、链接）──

/** 结构摘要里写出值的属性：都是结构标记，不是内容 */
const DIAG_ATTRS = new Set(['role', 'tabindex', 'aria-hidden', 'type']);
/** 只写"有这个属性"的 */
const DIAG_FLAGS = new Set(['aria-label', 'aria-labelledby', 'datetime', 'lang', 'dir']);

/** 一条竖着的细线（连接线的样子） */
const thin = (r: DOMRect): boolean => r.width > 0 && r.width <= X_CONTEXT.connector.maxWidthPx && r.height >= X_CONTEXT.connector.minHeightPx;

function skeleton(el: Element, budget: { n: number }, indent: string): string {
  if (budget.n-- <= 0) return budget.n === -1 ? `${indent}…（后面的省略）\n` : '';
  if (el.hasAttribute(ATTR)) return `${indent}<TubeMuse 的徽章块>\n`;
  const tag = el.tagName.toLowerCase();
  const attrs: string[] = [];
  for (const a of el.attributes) {
    // X 的头像容器把用户名写在标记里，数字串可能是账号 ID：都换掉
    if (a.name === 'data-testid') attrs.push(`data-testid="${a.value.replace(/^(UserAvatar-Container-).*$/, '$1«用户名»').replace(/\d{5,}/g, '«数字»').slice(0, 60)}"`);
    else if (DIAG_ATTRS.has(a.name)) attrs.push(`${a.name}="${a.value.slice(0, 24)}"`);
    else if (a.name === 'href') attrs.push(`href=«${el instanceof HTMLAnchorElement ? xLinkKind(el.href, X_PAGES) : '?'}»`);
    // 别的 data-* / aria-* 属性：只写名字（X 换了哪种标记），不写值
    else if (DIAG_FLAGS.has(a.name) || /^(data|aria)-[a-z0-9-]{1,40}$/.test(a.name)) attrs.push(a.name);
  }
  // 大小和颜色：串帖连接线是一条细线，头像栏里是个方块——空的块、细的块、图片写上大小，有底色 / 边线的注明
  let note = '';
  const r = el.getBoundingClientRect();
  const size = `${Math.round(r.width)}×${Math.round(r.height)}`;
  const color = (): string => {
    const t = tint(el);
    return t ? ` ${t}` : '';
  };
  if (tag === 'div' && !el.firstChild) note = `（空 ${size}${color()}）`;
  else if (tag === 'img' || tag === 'video') note = `（${size}）`;
  else if (thin(r)) note = `（细 ${size}${color()}）`;
  if (tag !== 'svg' && tag !== 'img') {
    // 用 ::before / ::after 画出来的东西（连接线可能是这样画的）：只写大小和有没有底色
    for (const pseudo of ['::before', '::after']) {
      const ps = getComputedStyle(el, pseudo);
      if (ps.content && ps.content !== 'none' && ps.content !== 'normal') note += `（${pseudo} ${ps.width}×${ps.height}${transparent(ps.backgroundColor) ? '' : ' 有底色'}）`;
    }
  }
  let out = `${indent}<${tag}${attrs.length ? ` ${attrs.join(' ')}` : ''}>${note}\n`;
  // 图标、图片和视频里面的东西和认卡片无关：不往里写
  if (tag === 'svg' || el.matches(SEL.media)) return out;
  for (const n of el.childNodes) {
    if (n.nodeType === Node.TEXT_NODE) {
      const t = squash(n.nodeValue ?? '');
      if (t) out += `${indent} «${t.length}字»\n`;
    } else if (n instanceof Element) out += skeleton(n, budget, `${indent} `);
  }
  return out;
}

/**
 * 一张卡片"长什么样"（不靠上面的认法，只数几样东西）：主页链接指向几个人、帖子链接指向几条、带 lang 的块几个、
 * role=link 的块几个、有颜色的细线几条、最前面的文字在不在链接里。用来挑几张结构不一样的卡片给出摘要。
 */
function shapeOf(article: HTMLElement): { key: string; note: string; traits: string[] } {
  const handles = new Set<string>();
  const statuses = new Set<string>();
  for (const a of article.querySelectorAll<HTMLAnchorElement>(SEL.link)) {
    if (a.closest(`[${ATTR}]`) || a.closest(SEL.text)) continue;
    const h = xHandleFromHref(a.href, X_PAGES);
    if (h) handles.add(h.toLowerCase());
    const sid = xStatusIdFromAnyHref(a.href, X_PAGES);
    if (sid) statuses.add(sid);
  }
  const texts = article.querySelectorAll(SEL.text).length;
  const roleLinks = article.querySelectorAll(SEL.quoteBox).length;
  let lines = 0;
  for (const e of article.querySelectorAll('*')) if (!e.closest(`[${ATTR}]`) && thin(e.getBoundingClientRect()) && tint(e)) lines++;
  let lead = true;
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!(n.nodeValue ?? '').trim() || n.parentElement?.closest(`[${ATTR}]`)) continue;
    lead = !!n.parentElement?.closest(SEL.link);
    break;
  }
  const cap = (n: number, max: number): number => Math.min(n, max);
  return {
    key: [cap(handles.size, 3), cap(statuses.size, 3), cap(texts, 3), cap(roleLinks, 2), cap(lines, 2), lead].join('/'),
    note: `主页链接指向 ${handles.size} 人、帖子链接指向 ${statuses.size} 条、正文块 ${texts} 个、role=link 的块 ${roleLinks} 个、有颜色的细线 ${lines} 条${lead ? '' : '、最前面的文字不在链接里'}`,
    // 和"最普通的一张"不一样的地方：挑摘要时让每一样至少有一张
    traits: [handles.size > 1 && '几个人', statuses.size > 1 && '几条帖子', texts > 1 && '几块正文', roleLinks > 0 && 'role=link', lines > 0 && '细线', !lead && '最前面的文字'].filter((t): t is string => !!t),
  };
}

function diagnose(): XDiagReport {
  const kinds: Record<XCardKind, number> = { standalone: 0, reply: 0, quote: 0, repost: 0, 'thread-middle': 0, unknown: 0 };
  const report: XDiagReport = {
    enabled: settings.enabled,
    timeline: isXTimelineUrl(location.href, X_PAGES),
    articles: 0,
    marked: 0,
    read: 0,
    badges: 0,
    missing: { author: 0, anchor: 0, error: 0 },
    author: { mark: 0, link: 0 },
    anchor: { group: 0, buttons: 0, column: 0 },
    kinds,
    noAvatar: 0,
    noText: 0,
    signals: { repost: 0, reply: 0, quote: 0, above: 0, below: 0, stray: 0 },
    placeErrors,
    lastError,
    sample: '',
  };
  // 设置里关着、或不在时间线上：什么都不读
  if (!report.enabled || !report.timeline) return report;
  const seen: { article: HTMLElement; index: number; status: string; failed: boolean }[] = [];
  for (const article of document.querySelectorAll<HTMLElement>(SEL.card)) {
    const index = ++report.articles;
    if (article.matches(SEL.cardMark)) report.marked++;
    const why: { v?: Miss } = {};
    let card: CardRead | undefined;
    try {
      card = readCard(article, (w) => (why.v = w));
    } catch {
      report.missing.error++;
      seen.push({ article, index, status: '读不出骨架（读的时候出错）', failed: true });
      continue;
    }
    if (!card) {
      const miss = why.v ?? 'anchor';
      report.missing[miss]++;
      seen.push({ article, index, status: `读不出骨架（${miss === 'author' ? '认不出作者' : '找不到放徽章的位置'}）`, failed: true });
      continue;
    }
    report.read++;
    report.author[card.via.author]++;
    report.anchor[card.via.anchor]++;
    kinds[card.verdict.kind]++;
    const g = card.signals;
    if (g.connectorAbove === null) report.noAvatar++;
    if (!card.text) report.noText++;
    if (g.repostContext) report.signals.repost++;
    if (g.replyRow) report.signals.reply++;
    if (g.quoteCard) report.signals.quote++;
    if (g.connectorAbove) report.signals.above++;
    if (g.connectorBelow) report.signals.below++;
    if (g.strayContext) report.signals.stray++;
    seen.push({ article, index, status: `读出来了，判为「${X_KIND_LABEL[card.verdict.kind]}」（${card.verdict.basis.join('；')}）`, failed: false });
  }
  report.badges = document.querySelectorAll(`[${ATTR}="${HOST}"]`).length;
  // 结构摘要：先给读不出来的一张；再挑"长得不一样"的——每次挑带着还没给过的特征最多的那张；还有名额就按样子不同的补上
  const shaped = seen.map((c) => ({ ...c, ...shapeOf(c.article) }));
  type Shaped = (typeof shaped)[number];
  const picked: Shaped[] = [];
  const keys = new Set<string>();
  const covered = new Set<string>();
  const take = (c: Shaped | undefined): void => {
    if (!c || picked.length >= X_CONTEXT.diagSamples) return;
    picked.push(c);
    keys.add(`${c.failed}/${c.key}`);
    for (const t of c.traits) covered.add(t);
  };
  take(shaped.find((c) => c.failed));
  const fresh = (c: Shaped): number => c.traits.filter((t) => !covered.has(t)).length;
  while (picked.length < X_CONTEXT.diagSamples) {
    const best = shaped.filter((c) => !picked.includes(c) && fresh(c) > 0).sort((x, y) => fresh(y) - fresh(x) || x.index - y.index)[0];
    if (!best) break;
    take(best);
  }
  for (const c of shaped) if (!keys.has(`${c.failed}/${c.key}`)) take(c);
  report.sample = picked
    .map((c) => `── 第 ${c.index} 张：${c.status}。${c.note}\n${skeleton(c.article, { n: X_CONTEXT.diagSampleNodes }, '')}`)
    .join('\n')
    .slice(0, X_CONTEXT.diagSampleChars);
  return report;
}

chrome.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse: (r: { report?: XDiagReport }) => void) => {
  if ((msg as { type?: string } | undefined)?.type !== X_CONTEXT_MSG.diag || dead) return false;
  let report: XDiagReport | undefined;
  try {
    report = diagnose();
  } catch {
    report = undefined;
  }
  sendResponse(report ? { report } : {});
  return false;
});

// ── 生命周期 ──

const ours = (n: Node): boolean => {
  const e = n instanceof Element ? n : n.parentElement;
  return !!e && (e.hasAttribute(ATTR) || !!e.closest(`[${ATTR}]`));
};

const observer = new MutationObserver((records) => {
  let relevant = false;
  for (const r of records) {
    if (ours(r.target) || (r.type === 'childList' && [...r.addedNodes, ...r.removedNodes].every(ours))) continue;
    relevant = true;
    const article = (r.target instanceof Element ? r.target : r.target.parentElement)?.closest<HTMLElement>(SEL.card);
    if (article) dirty.add(article);
  }
  if (relevant) schedule();
});

function teardown(): void {
  if (dead) return;
  dead = true;
  observer.disconnect();
  try {
    removeAll();
  } catch {
    // 页面正在卸载
  }
}

function applySettings(raw: unknown): void {
  const x = (raw as { xContext?: Partial<XContextSettings> } | undefined)?.xContext;
  settings = { ...DEFAULT_SETTINGS.xContext, ...(x && typeof x === 'object' ? x : {}) };
  schedule(0);
}

void chrome.storage.local
  .get('settings')
  .then((r) => applySettings(r.settings))
  .catch(() => undefined);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && !dead && changes.settings) applySettings(changes.settings.newValue);
});
// 时间线往下滚出新卡片、切换"为你推荐 / 正在关注"、站内跳转（X 不重新加载页面）：都重新看一遍
observer.observe(document.documentElement, { childList: true, subtree: true });
window.addEventListener('popstate', () => schedule());
schedule();
