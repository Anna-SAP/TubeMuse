// X 网页版时间线的「上下文解读」（2026-12-21 新增，见 DECISIONS §118）。在首页时间线和帖子页上工作（帖子页 2026-12-24 起，DECISIONS §133）。
// 1. 类型徽章：每张帖子卡片的操作栏上方贴一个小标签——独立帖 / 回复 / 引用 / 转帖 / 串帖中段 / 串帖续帖 / 未知。
//    （2026-12-24 起两层分开，DECISIONS §127：外层是转帖就有「转帖」，里面那一条是回复 / 引用 / 串帖再并排加一个；
//    DECISIONS §132：回复、串帖里又嵌着引用卡片的，再并排一个「引用」，最多三个）
//    这个脚本只抓 DOM 结构信号（转发提示行、回复对象行、内嵌引用卡片、头像上下的串帖连接线、帖子链接），
//    判定是 core/x-context.ts 里的纯函数（classifyXCard），不看正文。
// 2. 手动解读：徽章旁边一个「解读」按钮。只有你点某一条时，才读那一条的作者和正文，以及页面上已经有的引用原帖、回复对象、
//    同一作者相邻的帖子，交给扩展后台调一次大模型；三行结果显示在那条帖子下面（操作栏上方）。不随滚动自动解读，不批量解读。
// 3. 串帖提示：判定为串帖中段时，徽章旁写"这是串帖中间一条"；解读时带上同一作者相邻的、已经渲染在页面上的帖子。
// 4. 回复预览（2026-12-24，DECISIONS §128）：鼠标在「回复」徽章上停满 0.4 秒，弹出它回复的那一条。先用这一页上已经显示过的卡片；没有才
//    同源取一次这条回复自己的帖子页（x.com 上的 GET，不带任何帖子内容），从里面找出它接的那一条。设置里可以关掉。
// 5. 隐藏广告帖（2026-12-24，DECISIONS §131）：没有帖子链接、而且作者栏右边有「广告」标记的卡片，整张折叠不占高度；两条缺一条都不藏。
//    只给那一格加一条行内样式 display: none，不删、不改 X 的元素；卡片换成别的帖子、关掉开关、离开时间线时原样恢复。
// 6. 悬停翻译（2026-12-24，DECISIONS §134）：鼠标在一张外文帖子的卡片上停满时间，旁边弹出正文的译文。计时和浮层在 x-hover-translate.ts，
//    译的活在扩展后台用 Chrome 自带的本机翻译做，文字不离开这台电脑；Firefox 没有本机翻译，你打开「用大模型译」后才由后台发给大模型（§142）。设置里可以关掉。
//    译文下面的疑似俚语提醒（DECISIONS §138）也在后台本机判；只有你点某个词的「解释」时，才和「解读」一样把这一条交给后台调一次大模型。
// 7. 存为 PNG（2026-12-25，DECISIONS §139）：解读出来之后，解读区最下面有一个「存为 PNG」。只有你点了，才把屏幕上现在显示的这几样——原帖、三项解读、作者背景、
//    已经译好的译文（可以不带）——在本机画成一张图，由浏览器存进下载文件夹。排版在 core/x-save-card.ts，画和存在 x-save-card.ts；不截页面、不发请求。
// 红线（构建时检查）：除了第 4 条那一处之外不发任何网络请求、不读写 Cookie / 页面存储、不点击或模拟点击 X 的任何按钮（不展开串帖、不点"显示更多"；唯一的 .click() 是第 7 条自己不放进页面的下载链接）、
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
// 回复被标成独立帖（2026-12-22，用户在真实页面上看到的，见 DECISIONS §122）：父帖和它下面的回复之间那条连接线跨着两张卡片，
// 回复自己的 <article> 里不一定有。所以连接线分两步认：
// 1. 每张卡片量自己的（readCard → marks）：卡片里细的块、块的左右边线、头像栏上的渐变背景、::before / ::after；
// 2. 每一轮把页面上的卡片放在一起看（survey）：卡片外面那一格的包装层、两张卡片之间隔着的空块也量；紧挨着的两张，
//    一头测到线、另一头就也算有（core 的 reconcileXConnectors）。那个位置上有画出来、又认不出是不是线的东西 → 看不出来 → 未知。
// 别人的回复被标成串帖中段（2026-12-24，用户在真实页面上看到的，见 DECISIONS §130）：对话组中间那条回复上下也都连着线。
// 所以上面连着时再比一次作者：上面那条和这一条是同一个人发的才是串帖——下面也连着是「串帖中段」，没有是「串帖续帖」（DECISIONS §132）。
// 嵌着引用卡片的，「引用」和回复 / 串帖的徽章并排，不互相盖住（DECISIONS §132）。
// 帖子页（2026-12-24，DECISIONS §133；结构是在登录后的真实帖子页上只读看到的）：认卡片、画徽章、藏广告和时间线上是同一套，只多认两样——
// 1. 主帖的版式不同：作者名和 @用户名 各占一行，发布时间（帖子链接）在正文下面；回复框也装在它的 <article> 里（里面的东西一律不看）；
// 2. 直接回复主帖的那些，X 不画连接线：按"在主帖下面的回复区里"认（回复区到下一个标题为止）。一个列表是哪条帖子的，看清主帖时就记在那个列表上——
//    站内跳转时网址先变、列表后换，不能拿新网址去判旧列表。
// 读过的卡片记着不重读，但这几样变了就重读：卡片里的 DOM / class / style / 链接 / 文字、帖子链接、卡片和头像的大小位置、紧挨着的是哪一张。

import { DEFAULT_SETTINGS, X_CONTEXT, X_SAVE } from '../config/defaults';
import { X_MEDIA_ORIGINS, X_PAGES } from '../config/endpoints';
import { formatDateTime } from '../core/time';
import { NO_X_ADS, isXAdLabel, xAdVerdict, type XAdVerdict } from '../core/x-ads';
import { X_AUTHOR_LABEL, X_AUTHOR_MSG, sanitizeXAuthorReply, xAuthorDiagNote, xAuthorKey, xAuthorNote, xAuthorTtlMs, xAuthorWhyNote, type XAuthorReply } from '../core/x-author';
import {
  X_CONTEXT_MSG,
  X_INTERPRET_LINES,
  X_KIND_LABEL,
  X_QUOTED_KINDS,
  X_REPOST_LABEL,
  X_THREAD_MIDDLE_HINT,
  classifyXCard,
  connectorParts,
  pickThreadContext,
  reconcileXConnectors,
  sanitizeXInterpretReply,
  xAboveAuthor,
  xBadgeTitle,
  xBadges,
  xCostNote,
  xHandleFromHref,
  xInReplies,
  xLinkKind,
  xLinked,
  xPageOf,
  xRepliesToFocal,
  xRepostNotice,
  xStatusHandleFromHref,
  xStatusIdFromAnyHref,
  xStatusIdFromHref,
  type XAboveAuthor,
  type XAuthor,
  type XBadge,
  type XBox,
  type XCardKind,
  type XCardSignals,
  type XCardVerdict,
  type XConnectorDoubt,
  type XConnectorDrawn,
  type XConnectorProbe,
  type XDiagReport,
  type XFocalSpot,
  type XInterpretInput,
  type XInterpretReply,
  type XPage,
  type XPostText,
  type XThreadCard,
} from '../core/x-context';
import { xSaveFileName, type XSaveAuthor } from '../core/x-save-card';
import { sameXLang, sanitizeXTranslateDelay, sanitizeXTranslateTo, xLangCode, type XRun } from '../core/x-translate';
import { IS_FIREFOX } from '../platform';
import { HOVER_CSS, installHoverTranslate, type HoverCard } from './x-hover-translate';
import { renderXCard, savePng } from './x-save-card';
import { parseXReplyParent, xPeekImage, xPeekText, xPostedAt, type XPeekPost, type XPeekResult } from '../core/x-reply-peek';

// ── 选择器：X 改版时只改这里 ──

const SEL = {
  /** 时间线上的一张帖子卡片：最外层的 <article>（读得出骨架的才算数；转帖、引用的里面还套着一层，见 topCard） */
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
  /** 没有标记的正文块（几个字的正文，X 认不出语言时不带 lang）：只给回复预览用 */
  plainText: 'div[dir="auto"]:not([lang])',
  /** 没有标记时：够大的图、视频（只看在不在） */
  picture: 'img, video',
  link: 'a[href]',
  /** 头像栏里的方块是空的块 */
  thinLine: 'div:empty',
  /** 两张卡片之间隔着的块里有这些东西，就不是空当（是"显示更多回复"之类） */
  content: 'a[href], button, [role="button"], img, svg, video, input',
  /** 自己会画东西的元素：又窄又高、在连接线的位置上时，认不出是不是线 */
  drawn: 'svg, img, canvas, video',
  /** 时间线的一格（虚拟滚动：X 把它绝对定位、反复拿去装别的卡片）：藏广告时只藏它里面的，不藏它自己 */
  listItem: 'li, [role="listitem"], [style*="translate"]',
  /** 列表的一格（不管是不是虚拟滚动）：它的上一层就是整个列表 */
  cell: 'li, [role="listitem"], [data-testid="cellInnerDiv"]',
  /** 帖子页上，回复区后面的另一段（例如推荐别的帖子）以标题开头 */
  heading: 'h1, h2, h3, [role="heading"]',
  /** 点开图片 / 视频的看图层：右边那一栏是一条帖子的帖子页 */
  viewer: '[role="dialog"]',
  /** 主帖里装着的回复框：里面的头像、用户名、按钮都不是帖子的 */
  composer: 'form',
  /** 可能用来画连接线的伪元素 */
  pseudos: ['::before', '::after'],
} as const;

const ATTR = 'data-tubemuse';
const HOST = 'x-context';

/**
 * 真实页面上（2026-12-24 实测，DECISIONS §127）转帖和引用都是两层 <article> 套着：转帖的外层放着"某某 已转帖"那一行，里层才是帖子；
 * 引用的里层是被引用的那一条。一张卡片 = 最外层的那个 <article>：里外当成两张各认各的，里层看不到转发提示行，会把外层的徽章盖掉。
 */
function topCard(e: Element | null): HTMLElement | undefined {
  let top: HTMLElement | undefined;
  for (let a = e?.closest<HTMLElement>(SEL.card); a; a = a.parentElement?.closest<HTMLElement>(SEL.card)) top = a;
  return top;
}
/** root 里的卡片（最外层的），按页面顺序 */
const cardsIn = (root: ParentNode): HTMLElement[] => [...root.querySelectorAll<HTMLElement>(SEL.card)].filter((a) => !a.parentElement?.closest(SEL.card));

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

/** el 在不在这张卡片的正文里 */
const inText = (article: HTMLElement, el: Element): boolean => {
  const box = el.closest(SEL.text);
  return !!box && box !== article && article.contains(box);
};
/** 卡片里的帖子链接：网址正好是 /<用户>/status/<ID> 的链接（不在正文里） */
const statusLinksOf = (article: HTMLElement): HTMLAnchorElement[] =>
  [...article.querySelectorAll<HTMLAnchorElement>(SEL.statusLink)].filter((a) => !a.closest(`[${ATTR}]`) && !inText(article, a) && !!xStatusIdFromHref(a.href, X_PAGES));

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
  /** 不看连接线的那几样结构信号 */
  base: Pick<XCardSignals, 'repostContext' | 'replyRow' | 'quoteCard' | 'permalink' | 'strayContext'>;
  /** 头像；没认出来时没有 */
  avatar: Element | undefined;
  /** 卡片里可能是连接线的东西（相对卡片左上角的位置；每一轮再和头像、相邻的卡片对） */
  marks: Mark[];
  /** 读的时候卡片和头像的大小位置：变了就重读 */
  shape: string;
  /** 这条帖子自己的链接和读的时候它的网址：X 复用元素换了帖子就重读 */
  permalink: HTMLAnchorElement | undefined;
  href: string;
  /** 帖子 ID（来自带发布时间的帖子链接）；广告没有 */
  id: string | undefined;
  author: XAuthor;
  /** 帖子页主帖的版式：发布时间不在作者栏里，在正文下面 */
  focal: boolean;
  /** 转发者：认出了转发提示行、但没读到名字和用户名时是空的那种 */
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

/** 同 readText，但链接（含 @提及、话题标签）单独成段、标上"原样留着"：悬停翻译用 */
function readRuns(el: Element): XRun[] {
  const out: XRun[] = [];
  const walk = (n: Node): void => {
    if (n instanceof HTMLAnchorElement) out.push({ text: readText(n), keep: true });
    else if (n.nodeType === Node.TEXT_NODE) out.push({ text: n.nodeValue ?? '', keep: false });
    else if (n instanceof HTMLImageElement) out.push({ text: n.alt, keep: false });
    else if (n instanceof HTMLBRElement) out.push({ text: '\n', keep: false });
    else if (!(n instanceof HTMLButtonElement)) n.childNodes.forEach(walk);
  };
  walk(el);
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

/** 这个块看得见颜色吗：有底色、渐变背景，或者左 / 右有带颜色的边线（连接线几种画法都有） */
function tint(el: Element): '' | '有底色' | '有渐变' | '有边线' {
  const s = getComputedStyle(el);
  if (!transparent(s.backgroundColor)) return '有底色';
  if (gradient(s)) return '有渐变';
  if (sideBorder(s, 'left') || sideBorder(s, 'right')) return '有边线';
  return '';
}

const gradient = (s: CSSStyleDeclaration): boolean => s.backgroundImage.includes('gradient(');
const shown = (s: CSSStyleDeclaration): boolean => s.display !== 'none' && s.visibility !== 'hidden' && s.visibility !== 'collapse' && parseFloat(s.opacity) !== 0;
const px = (v: string): number => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : NaN;
};
/** 左 / 右边线的宽度（看得见的才算；没有是 0） */
function sideBorder(s: CSSStyleDeclaration, side: 'left' | 'right'): number {
  const [width, style, color] = side === 'left' ? [s.borderLeftWidth, s.borderLeftStyle, s.borderLeftColor] : [s.borderRightWidth, s.borderRightStyle, s.borderRightColor];
  const w = px(width);
  return w > 0 && style !== 'none' && style !== 'hidden' && !transparent(color) ? w : 0;
}

// ── 连接线探测（只看大小、位置、颜色；DECISIONS §122）──

/**
 * 一条可能是连接线的东西。how = 怎么画的；sure = false：在连接线的位置上、画出来了、又窄又高，但认不出是不是线
 * （图标 / 图片画的、只有阴影或背景图的块）——有它在，那一边就算"看不出来"。
 */
interface Mark {
  box: XBox;
  how: Exclude<XConnectorDrawn, 'outside'>;
  sure: boolean;
  /** 画在卡片外面（那一格的包装层、两张卡片之间） */
  outside?: boolean;
}

/** 一个盒子（元素的，或估出来的伪元素的）上有没有连接线那样的东西 */
function marksOf(r: XBox, s: CSSStyleDeclaration, pseudo: boolean, column: XBox | undefined, out: Mark[]): void {
  const c = X_CONTEXT.connector;
  const w = r.right - r.left;
  const h = r.bottom - r.top;
  if (!(w > 0) || !(h >= c.minHeightPx) || !shown(s)) return;
  const left = sideBorder(s, 'left');
  const right = sideBorder(s, 'right');
  const filled = !transparent(s.backgroundColor);
  // 画出来了，但看不出画的是什么
  const other = s.backgroundImage !== 'none' || s.boxShadow !== 'none';
  if (w <= c.maxWidthPx) {
    // 细的块（空的、不空的都算）：有底色 / 渐变 / 左右边线
    if (filled || gradient(s) || left || right) out.push({ box: r, how: pseudo ? 'pseudo' : filled || gradient(s) ? 'block' : 'border', sure: true });
    else if (other) out.push({ box: r, how: pseudo ? 'pseudo' : 'block', sure: false });
    return;
  }
  // 宽的块：左 / 右的边线本身就是一条细线
  if (left && left <= c.maxWidthPx) out.push({ box: { left: r.left, right: r.left + left, top: r.top, bottom: r.bottom }, how: pseudo ? 'pseudo' : 'border', sure: true });
  if (right && right <= c.maxWidthPx) out.push({ box: { left: r.right - right, right: r.right, top: r.top, bottom: r.bottom }, how: pseudo ? 'pseudo' : 'border', sure: true });
  // 头像栏那么宽的块上的渐变背景：线画在背景里（算在这一栏的正中间）
  if (gradient(s) && column && r.left >= column.left - c.slackPx && r.right <= column.right + c.slackPx) {
    const x = (r.left + r.right) / 2;
    out.push({ box: { left: x - 1, right: x + 1, top: r.top, bottom: r.bottom }, how: pseudo ? 'pseudo' : 'gradient', sure: true });
  } else if (w <= c.suspectMaxWidthPx && h >= w * 2 && (filled || other)) out.push({ box: r, how: pseudo ? 'pseudo' : 'block', sure: false });
}

/**
 * 估出 ::before / ::after 画在哪儿（伪元素量不了位置，只能按样式算）：
 * - 绝对定位的：相对它的包含块（宿主自己定位了就是宿主，否则是宿主最近的定位祖先）的内边距盒，按 left / top（没有就按 right / bottom）；
 * - 没有定位的：只在宿主不比头像栏宽时估——::before 贴着宿主内容的顶，::after 贴着底，横向按居中；
 * - 估不出来（宽高是 auto、固定定位、宿主太宽）返回 undefined。
 */
function pseudoBox(host: Element, hr: XBox, hs: CSSStyleDeclaration, ps: CSSStyleDeclaration, which: string, column: XBox | undefined): XBox | undefined {
  if (ps.display === 'none' || ps.position === 'fixed') return undefined;
  const inner = ps.boxSizing !== 'border-box';
  const w = px(ps.width) + (inner ? (px(ps.paddingLeft) || 0) + (px(ps.paddingRight) || 0) + (px(ps.borderLeftWidth) || 0) + (px(ps.borderRightWidth) || 0) : 0);
  const h = px(ps.height) + (inner ? (px(ps.paddingTop) || 0) + (px(ps.paddingBottom) || 0) + (px(ps.borderTopWidth) || 0) + (px(ps.borderBottomWidth) || 0) : 0);
  if (!(w >= 0) || !(h >= 0)) return undefined;
  if (ps.position === 'absolute') {
    const cb = hs.position !== 'static' ? host : host instanceof HTMLElement ? host.offsetParent : null;
    if (!cb) return undefined;
    const cr = cb === host ? hr : cb.getBoundingClientRect();
    const cs = cb === host ? hs : getComputedStyle(cb);
    const l = px(ps.left);
    const r = px(ps.right);
    const t = px(ps.top);
    const b = px(ps.bottom);
    const left = Number.isFinite(l) ? cr.left + (px(cs.borderLeftWidth) || 0) + l + (px(ps.marginLeft) || 0) : Number.isFinite(r) ? cr.right - (px(cs.borderRightWidth) || 0) - r - (px(ps.marginRight) || 0) - w : NaN;
    const top = Number.isFinite(t) ? cr.top + (px(cs.borderTopWidth) || 0) + t + (px(ps.marginTop) || 0) : Number.isFinite(b) ? cr.bottom - (px(cs.borderBottomWidth) || 0) - b - (px(ps.marginBottom) || 0) - h : NaN;
    return Number.isFinite(left) && Number.isFinite(top) ? { left, top, right: left + w, bottom: top + h } : undefined;
  }
  const c = X_CONTEXT.connector;
  if (!column || hr.left < column.left - c.slackPx || hr.right > column.right + c.slackPx) return undefined;
  const left = (hr.left + hr.right) / 2 - w / 2;
  const top = which === '::before' ? hr.top + (px(hs.borderTopWidth) || 0) + (px(hs.paddingTop) || 0) + (px(ps.marginTop) || 0) : hr.bottom - (px(hs.borderBottomWidth) || 0) - (px(hs.paddingBottom) || 0) - (px(ps.marginBottom) || 0) - h;
  return { left, top, right: left + w, bottom: top + h };
}

/** 伪元素有没有画出来（content 不是 none） */
const generated = (ps: CSSStyleDeclaration): boolean => !!ps.content && ps.content !== 'none' && ps.content !== 'normal';

/**
 * 在 roots（连同里面的元素）里找连接线那样的东西。column = 头像那一栏的左右范围：有的话只看碰得到这一栏的元素。
 * skip 返回 true 的元素（连同它里面的）不看：TubeMuse 自己的、头像里面的、不归这一轮看的。
 */
function probe(roots: readonly Element[], column: XBox | undefined, skip: (e: Element) => boolean): Mark[] {
  const out: Mark[] = [];
  const c = X_CONTEXT.connector;
  const look = (e: Element): void => {
    if (e.hasAttribute(ATTR) || skip(e)) return;
    const r = e.getBoundingClientRect();
    if (!column || (r.right >= column.left - c.slackPx && r.left <= column.right + c.slackPx)) {
      const s = getComputedStyle(e);
      if (!shown(s)) return;
      if (e.matches(SEL.drawn)) {
        // 图标、图片自己画的：又窄又高的认不出是不是线；别的（头像、表情、图标）不是
        if (r.width > 0 && r.width <= c.suspectMaxWidthPx && r.height >= c.minHeightPx && r.height >= r.width * 2) out.push({ box: r, how: 'block', sure: false });
        return;
      }
      marksOf(r, s, false, column, out);
      for (const which of SEL.pseudos) {
        const ps = getComputedStyle(e, which);
        if (!generated(ps)) continue;
        const box = pseudoBox(e, r, s, ps, which, column);
        if (box) marksOf(box, ps, true, column, out);
      }
    }
    for (const child of e.children) look(child);
  };
  for (const root of roots) look(root);
  return out;
}

const shift = (b: XBox, dx: number, dy: number): XBox => ({ left: b.left + dx, right: b.right + dx, top: b.top + dy, bottom: b.bottom + dy });
const round = (n: number): number => Math.round(n);
/** 卡片和头像的大小位置（头像相对卡片）：变了说明排版变了 */
function layoutOf(article: DOMRect, avatar: DOMRect | undefined): string {
  return [round(article.width), round(article.height), ...(avatar ? [round(avatar.left - article.left), round(avatar.top - article.top), round(avatar.width), round(avatar.height)] : [])].join(',');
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
  // X 不再用 <time> 的那一版页面上（2026-12-22 用户发回的结构），取卡片里的第一个（作者栏在最前面）。
  // 引用卡片里的不算：帖子页的主帖，发布时间在最后面，引用卡片里指向原帖的链接反而排在它前面（DECISIONS §133）
  const statusLinks = statusLinksOf(article);
  const permalink = statusLinks.find((a) => !!a.querySelector(SEL.time)) ?? statusLinks.find((a) => !inside(a, SEL.quoteBox) && !!(a.textContent ?? '').trim()) ?? statusLinks[0];
  const id = permalink ? xStatusIdFromHref(permalink.href, X_PAGES) : undefined;
  // 内嵌的引用卡片（之一）：一个可点的块，里面另有作者栏 / 正文 / 发布时间，不包着这条帖子自己的链接和操作栏
  let quote: Element | undefined = [...article.querySelectorAll(SEL.quoteBox)].find(
    (d) => !ours(d) && !!d.querySelector(`${SEL.userName}, ${SEL.text}, ${SEL.time}`) && !(permalink && d.contains(permalink)) && !d.querySelector(SEL.actionButtons) && !d.querySelector(SEL.actions),
  );
  const own = (el: Element): boolean => !(quote?.contains(el) ?? false) && !ours(el) && !inside(el, SEL.composer);
  /** 作者栏是这一块时，是不是帖子页主帖的版式：发布时间在它外面，而且在它下面另起一行（平常的卡片在它右边同一行） */
  const isFocal = (box: Element): boolean =>
    !!permalink && !box.contains(permalink) && follows(box, permalink) && permalink.getBoundingClientRect().top >= box.getBoundingClientRect().bottom - X_CONTEXT.connector.slackPx;

  // ── 卡片骨架之一：作者。作者栏的标记 → 没有标记时取帖子链接里的用户名。都没有就当没抓到（不显示徽章）
  const userName = [...article.querySelectorAll(SEL.userName)].find(own);
  let author: XAuthor;
  /** 卡片的"头"：作者栏 */
  let head: Element;
  let focal = false;
  if (userName) {
    author = readAuthor(userName);
    head = userName;
    focal = isFocal(userName);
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
    // 帖子页的主帖：名字和"@用户名"两行合起来的那一块就是作者栏，发布时间在正文下面
    const at = worded.find((a) => (a.textContent ?? '').trim().startsWith('@'));
    const named = mine.find((a) => {
      const t = squash(readText(a));
      return !!t && !t.startsWith('@');
    });
    const block = at && named ? commonAncestor([named, at]) : null;
    if (block && block !== article && !block.querySelector(`${SEL.text}, ${SEL.actions}`) && isFocal(block)) {
      head = block;
      focal = true;
    }
    for (let up = focal ? null : permalink.parentElement; up && up !== article && !up.querySelector(`${SEL.text}, ${SEL.actions}`); up = up.parentElement) {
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

  // 转发提示行："某某 已转帖"。依次：X 的标记（里面或外面有指向转发者主页的链接）→ 作者栏前面带文字的主页链接 →
  // 都没有链接时，那一行的文字本身就是"……已转帖"这种提示（只认这句界面文字，不看正文）。前一种没取到用户名就接着试后一种（DECISIONS §127）
  let reposter: XAuthor | undefined;
  const social = [...article.querySelectorAll(SEL.socialContext)].find(own);
  let socialLink = social ? (social.closest<HTMLAnchorElement>(SEL.link) ?? social.querySelector<HTMLAnchorElement>(SEL.link)) : null;
  if (social) {
    const handle = socialLink ? handleOf(socialLink) : undefined;
    if (handle) reposter = { name: xRepostNotice(readText(social.querySelector('span span') ?? social)).name, handle };
  }
  if (!reposter) {
    socialLink = [...article.querySelectorAll<HTMLAnchorElement>(SEL.link)].find((a) => own(a) && !a.contains(head) && follows(a, head) && !!handleOf(a) && !!(a.textContent ?? '').trim()) ?? null;
    const handle = socialLink ? handleOf(socialLink) : undefined;
    if (socialLink && handle) {
      // 转发者的名字：链接里的第一段文字
      const first = document.createTreeWalker(socialLink, NodeFilter.SHOW_TEXT);
      let name = '';
      for (let n = first.nextNode(); n && !name; n = first.nextNode()) name = squash(n.nodeValue ?? '');
      // 真实页面上名字和"已转帖"是同一段文字：把提示语去掉
      reposter = { name: xRepostNotice(name).name, handle };
    }
  }
  // 作者栏上方别的带文字的东西：是"……已转帖"就算转发提示（没有链接，只有名字），否则是认不出的提示行
  let stray = false;
  const before = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
  for (let n = before.nextNode(); n && !head.contains(n) && follows(n, head); n = before.nextNode()) {
    const p = n.parentElement;
    if (!p || !(n.nodeValue ?? '').trim() || !own(p) || (reposter && ((social?.contains(p) ?? false) || (socialLink?.contains(p) ?? false)))) continue;
    if (!reposter) {
      // 名字和提示语可能分在两段里：往外取到还没碰到作者栏的最大一块，整行一起看
      let row: Element = p;
      while (row.parentElement && row.parentElement !== article && !row.parentElement.contains(head)) row = row.parentElement;
      const notice = xRepostNotice(readText(row));
      if (notice.repost) {
        reposter = { name: notice.name, handle: '' };
        break;
      }
    }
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

  // 卡片里可能是连接线的东西（头像里面的不算）：位置记成相对卡片的，每一轮再和头像、相邻的卡片对（见 survey）
  const here = article.getBoundingClientRect();
  const face = avatar?.getBoundingClientRect();
  const sized = !!face && face.width > 0 && face.height > 0;
  // 没认出头像时不找：没有头像就说不出哪儿是"头像上方 / 下方"
  const marks = sized ? probe([article], face, (e) => (!!avatar && (e === avatar || avatar.contains(e))) || e.matches(SEL.composer)).map((m) => ({ ...m, box: shift(m.box, -here.left, -here.top) })) : [];

  return {
    article,
    head,
    text,
    bar,
    anchor,
    via: { author: userName ? 'mark' : 'link', anchor: anchorVia },
    quote,
    base: { repostContext: !!reposter, replyRow: replyHandles.length > 0, quoteCard: !!quote, permalink: !!id, strayContext: stray && !reposter },
    avatar: sized ? avatar : undefined,
    marks,
    shape: layoutOf(here, sized ? face : undefined),
    permalink,
    href: permalink?.href ?? '',
    id,
    author,
    focal,
    reposter,
    replyHandles,
  };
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

// ── 隐藏广告帖（DECISIONS §131）──
// 认广告只看 DOM 的先后和包含关系，不看位置大小：藏起来之后量不到位置，还要靠同一套认法确认它仍是广告

/**
 * 作者栏右边有没有「广告」标记。真实页面上（2026-12-24 实测）那一行是：头像、名字、@用户名 | 「广告」、"…"按钮。所以只认：
 * - 作者的"@用户名"链接之后的第一段文字（"·"和发布时间不算），整段正好是标记——名字在它前面；正常帖这里就到正文了，引用、链接卡片更在后面；
 * - 它和后面的第一个按钮（"…"）单独在一块，那一块里没有作者；它和作者在同一行，那一行里没有正文、操作栏、图片视频、引用卡片。
 */
function hasAdLabel(article: HTMLElement): boolean {
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
  let handle: Element | undefined;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = squash(n.nodeValue ?? '');
    const p = n.parentElement;
    if (!text || !p || p.closest(`[${ATTR}]`)) continue;
    if (!handle) {
      const a = p.closest<HTMLAnchorElement>(SEL.link);
      const h = a && article.contains(a) && !inText(article, a) ? xHandleFromHref(a.href, X_PAGES) : undefined;
      if (a && h && text.toLowerCase() === `@${h.toLowerCase()}`) handle = a;
      continue;
    }
    // 分隔的点、发布时间（帖子链接）跳过：两条信号各认各的，有没有帖子链接由 statusLinksOf 说
    const link = p.closest<HTMLAnchorElement>(SEL.link);
    if (/^[·•]$/.test(text) || (link && article.contains(link) && xStatusIdFromHref(link.href, X_PAGES))) continue;
    if (!isXAdLabel(text) || inText(article, p)) return false;
    const menu = [...article.querySelectorAll(SEL.anyButton)].find((b) => follows(p, b) && !b.closest(`[${ATTR}]`));
    const corner = menu ? commonAncestor([p, menu]) : null;
    const row = commonAncestor([handle, p]);
    return !!corner && !corner.contains(handle) && !!row && row !== article && !row.querySelector(`${SEL.text}, ${SEL.actions}, ${SEL.media}, ${SEL.quoteBox}, ${SEL.card}`);
  }
  return false;
}

/**
 * 帖子页的主帖无论如何不藏（用户点开的就是它）：它自己的发布时间本来就是一条帖子链接，两条凑不齐；万一那一条没读到，
 * 还有指向它的子页（查看次数、引用、图片）的链接，和装在它里面的回复框。
 */
function isMainPost(article: HTMLElement): boolean {
  const page = currentPage();
  if (page?.kind !== 'post') return false;
  return !!article.querySelector(SEL.composer) || [...article.querySelectorAll<HTMLAnchorElement>(SEL.statusLink)].some((a) => !inText(article, a) && xStatusIdFromAnyHref(a.href, X_PAGES) === page.id);
}

const adVerdict = (article: HTMLElement): XAdVerdict => xAdVerdict({ permalink: statusLinksOf(article).length > 0 || isMainPost(article), label: hasAdLabel(article) });

// ── 现在是哪一页、哪些卡片归我们管（DECISIONS §133）──

const currentPage = (): XPage | undefined => xPageOf(location.href, X_PAGES);

/** 卡片所在的那个列表（时间线、一条帖子的会话、看图层右边那一栏各是一个） */
const listOf = (article: Element): Element => article.closest(SEL.cell)?.parentElement ?? article.closest(SEL.viewer) ?? article.closest('main') ?? document.body;

/**
 * 每个列表是哪一页的：'home' = 首页时间线；帖子 ID = 那条帖子的会话。认清一次就记在列表上，不跟着网址变——站内跳转时网址先变、
 * 列表过一会儿才换（2026-12-24 实测），看图层打开时底下还盖着原来那个列表。
 */
const lists = new WeakMap<Element, string>();
function markList(list: Element, whose: string): void {
  // 没认出列表、退到整个页面的：那个元素换了页也还在，不能记
  if (!list.matches('main, body')) lists.set(list, whose);
}

/** 这个列表里的卡片归不归我们管 */
function covers(page: XPage, list: Element): boolean {
  // 看图层底下盖着的那一页：原来就归我们管的照旧，个人主页、搜索之类的仍然不管
  return lists.has(list) || page.kind === 'home' || !page.viewer || !!list.closest(SEL.viewer);
}

/** 页面上归我们管的卡片，按页面顺序；不在首页时间线和帖子页上时没有 */
function pageCards(): HTMLElement[] {
  const page = currentPage();
  return page ? cardsIn(document).filter((a) => covers(page, listOf(a))) : [];
}

/** 藏着的广告：卡片 → 藏的是哪一块、那一块原来的行内 display */
const hiddenAds = new Map<HTMLElement, { box: HTMLElement; value: string; priority: string }>();
/** 这个标签页里藏过哪些（广告里的链接拼起来当记号，只用来数张数，不给任何地方） */
const adsSeen = new Set<string>();
/** 读到设置之前不藏：开关可能是关着的 */
let settingsReady = false;

/**
 * 藏哪一块：只包着这一张卡片的最外层，到时间线的那一格为止、不含那一格——X 会把同一格拿去装别的帖子，藏了那一格会连累后面的正常帖。
 * 那一格里面空了，X 的虚拟列表自己量到高度是 0，后面的卡片跟着补上来。
 */
function adBox(article: HTMLElement): HTMLElement {
  const height = article.getBoundingClientRect().height;
  let box = article;
  for (let i = 0; i < X_CONTEXT.cellClimbMax; i++) {
    const up = box.parentElement;
    if (!up || up === document.body || up.matches(SEL.listItem) || cardsIn(up).length !== 1 || up.getBoundingClientRect().height - height > X_CONTEXT.adjacentGapMaxPx) break;
    box = up;
  }
  return box;
}

function hideAd(article: HTMLElement): void {
  const box = adBox(article);
  hiddenAds.set(article, { box, value: box.style.getPropertyValue('display'), priority: box.style.getPropertyPriority('display') });
  box.style.setProperty('display', 'none', 'important');
  if (adsSeen.size < X_CONTEXT.maxAdsCounted) adsSeen.add([...article.querySelectorAll<HTMLAnchorElement>(SEL.link)].map((a) => a.href).join(' '));
}

function showAd(article: HTMLElement): void {
  const h = hiddenAds.get(article);
  if (!h) return;
  hiddenAds.delete(article);
  if (h.value) h.box.style.setProperty('display', h.value, h.priority);
  else h.box.style.removeProperty('display');
}

/**
 * 藏着的逐张再认一遍、该恢复的恢复，再藏新出现的。页面一有变化就跑（在浏览器画出来、X 量高度之前），所以滚回来的广告不会先闪一下再收起，
 * 藏过的那一块装上了正常帖也不会晚一步才出来。
 */
function syncAds(): void {
  try {
    syncAdsNow();
  } catch (e) {
    noteError(e);
  }
}

function syncAdsNow(): void {
  const mine = new Set(!dead && settingsReady && settings.enabled && settings.hideAds ? pageCards() : []);
  for (const [article, h] of hiddenAds) {
    const alone = h.box === article || cardsIn(h.box).length === 1;
    if (!mine.has(article) || !h.box.contains(article) || !alone || adVerdict(article) !== 'ad') showAd(article);
    else if (h.box.style.getPropertyValue('display') !== 'none') h.box.style.setProperty('display', 'none', 'important');
  }
  for (const article of mine) if (!hiddenAds.has(article) && adVerdict(article) === 'ad') hideAd(article);
}

// ── 把页面上的卡片放在一起看：相邻关系、卡片外面的连接线、对账、判定 ──

/** 一张读出了骨架的卡片 + 这一轮对出来的结果 */
interface CardView {
  card: CardRead;
  signals: XCardSignals;
  verdict: XCardVerdict;
  /** 所在的列表；帖子页的列表：是哪条帖子的会话（不是的为空） */
  list: Element;
  post: string;
  /** 和上一张读得出来的卡片紧挨着 */
  adjacentToPrev: boolean;
  /** 连接线是怎么画的（检查结果里数） */
  drawn: XConnectorDrawn[];
  /** 这一轮量位置时的原始数（检查结果里写；都是数，不是内容） */
  geo: { rect: XBox; avatar: XBox | undefined; marks: Mark[]; cell: Element; gap: number | undefined; between: Element[] };
}

/** 一个块是不是空当：没有文字，也没有链接、按钮、图 */
const blank = (b: Element): boolean => !(b.textContent ?? '').trim() && !b.matches(SEL.content) && !b.querySelector(SEL.content);

/**
 * 两张卡片在时间线上是不是紧挨着：各自那一格（它们共同的容器里各占的那个子块）之间没有别的卡片，隔着的块都是空当
 * （不占地方的，或者没有文字、链接、按钮、图的），两张之间的空当也不大。紧挨着时返回中间隔着的那些块（可能画着连接线），否则 undefined。
 */
function between(prev: HTMLElement, cur: HTMLElement, gap: number): Element[] | undefined {
  if (!(Math.abs(gap) <= X_CONTEXT.adjacentGapMaxPx)) return undefined;
  const top = commonAncestor([prev, cur]);
  if (!top || top === prev || top === cur) return undefined;
  const a = [...top.children].find((c) => c.contains(prev));
  let b = [...top.children].find((c) => c.contains(cur))?.previousElementSibling ?? null;
  const blocks: Element[] = [];
  while (b && b !== a) {
    if (b.matches(SEL.card) || b.querySelector(SEL.card) || (b.getBoundingClientRect().height > 0 && !blank(b))) return undefined;
    blocks.push(b);
    b = b.previousElementSibling;
  }
  return a && b === a ? blocks : undefined;
}

/** 卡片"那一格"：只包着这一张卡片、又不比它高出多少的最外层（X 把每张卡片包了几层；连接线可能画在这几层上） */
function cellOf(article: HTMLElement, height: number): Element {
  let cell: Element = article;
  for (let i = 0; i < X_CONTEXT.cellClimbMax; i++) {
    const up = cell.parentElement;
    if (!up || up === document.body || cardsIn(up).length !== 1 || up.getBoundingClientRect().height - height > X_CONTEXT.adjacentGapMaxPx) break;
    cell = up;
  }
  return cell;
}

/** 一张卡片 → 判定相邻、找父帖要用的几样 */
const threadCard = (v: CardView, _i?: number, views: readonly CardView[] = []): XThreadCard => {
  const main = xRepliesToFocal(v.signals) ? views.findIndex((x) => x.signals.place === 'focal' && x.list === v.list) : undefined;
  return {
    handle: v.card.author.handle,
    connectorAbove: v.signals.connectorAbove === true,
    connectorBelow: v.signals.connectorBelow === true || v.signals.continued,
    adjacentToPrev: v.adjacentToPrev,
    ...(main === undefined ? {} : { focal: main < 0 ? null : main }),
  };
};

/**
 * 帖子 ID → 上面连着的那一条是不是同一作者发的：看清过一次就记着（只记这一样，在这个标签页的内存里）。
 * 时间线是虚拟滚动，滚过去的卡片会被 X 拿掉：串帖中间那条的上一条没了，也不该跟着从「串帖中段」变成「回复」。
 */
const aboveAuthors = new Map<string, XAboveAuthor>();
/** lists 里首页时间线的记号（帖子 ID 都是数字，不会撞上） */
const HOME = 'home';

/** 帖子 ID → 看清过的主帖：在列表里的位置（滚出去之后还要靠它认回复区）、是谁发的、下面有没有作者自己接着写的。只在这个标签页的内存里 */
type FocalSpot = XFocalSpot & { handle: string; continued: boolean };
const focals = new Map<string, FocalSpot>();

/** 主帖上面紧挨着的那一格不是帖子卡片、却有文字：多半是"这个帖子看不到了" */
function maskedAbove(article: HTMLElement): boolean {
  let up = article.closest(SEL.cell)?.previousElementSibling ?? null;
  while (up && blank(up)) up = up.previousElementSibling;
  return !!up && !up.querySelector(SEL.card);
}

/** 一张卡片在哪条帖子的会话里（首页时间线是空的）、在哪一段；spot = 那条帖子的主帖 */
interface Placed {
  post: string;
  place: XCardSignals['place'];
  spot: FocalSpot | undefined;
}

/**
 * 每个列表是哪一页的、主帖和回复区在哪儿（DECISIONS §133）→ 每张卡片在哪一段。
 * 列表里看得到主帖版式的那一张，就以它为准；看不到的（滚出去了、返回上一页时没滚到）用记着的，都没有时才看网址。
 */
function places(rows: readonly { card: CardRead; list: Element }[]): Placed[] {
  const page = currentPage();
  const known = new Map<Element, { post: string; spot: FocalSpot | undefined }>();
  for (const list of new Set(rows.map((r) => r.list))) {
    const from = list.getBoundingClientRect().top;
    const topOf = (e: Element): number => e.getBoundingClientRect().top - from;
    const main = rows.find((r) => r.list === list && r.card.focal && !!r.card.id)?.card;
    if (main?.id) markList(list, main.id);
    else if (!lists.has(list) && page?.kind === 'home') markList(list, HOME);
    const whose = lists.get(list) ?? main?.id ?? (page?.kind === 'post' ? page.id : HOME);
    const post = whose === HOME ? '' : whose;
    const before = post ? focals.get(post) : undefined;
    const spot: FocalSpot | undefined = main?.id ? { ...before, top: topOf(main.article), handle: main.author.handle, continued: before?.continued ?? false } : before;
    if (spot) {
      // 回复区后面另起一段的标题：这一轮在页面上就更新，不在就用记着的
      const end = [...list.querySelectorAll(SEL.heading)].filter((h) => !h.closest(SEL.card) && h.getBoundingClientRect().height > 0).map(topOf).find((y) => y > spot.top);
      if (end !== undefined) spot.end = end;
      keep(focals, post, spot, X_CONTEXT.maxFocals);
    }
    known.set(list, { post, spot });
  }
  return rows.map(({ card, list }) => {
    const { post, spot } = known.get(list) ?? { post: '', spot: undefined };
    const top = card.article.getBoundingClientRect().top - list.getBoundingClientRect().top;
    const place = !post ? '' : card.focal && card.id === post ? 'focal' : !spot ? 'lost' : xInReplies(top, spot) ? 'reply' : '';
    return { post, place, spot };
  });
}

/**
 * 页面上的卡片（按页面顺序；读不出骨架的是 undefined，它隔开前后两张）→ 每张读得出来的卡片这一轮的信号和判定。
 * 连接线三处都看：卡片里面的（读卡片时记下的）、那一格的包装层上的、紧挨着的两张卡片之间的空块里的；再把相邻两张对一遍账。
 */
function survey(articles: readonly HTMLElement[], reads: readonly (CardRead | undefined)[]): CardView[] {
  const c = X_CONTEXT.connector;
  const rows: { card: CardRead; geo: CardView['geo']; above: Mark[]; below: Mark[]; probe: XConnectorProbe }[] = [];
  let last: { article: HTMLElement; index: number; rect: DOMRect } | undefined;
  articles.forEach((article, index) => {
    const card = reads[index];
    const rect = article.getBoundingClientRect();
    const prev = last;
    last = { article, index, rect };
    if (!card) return;
    const face = card.avatar?.getBoundingClientRect();
    const avatar = face && face.width > 0 && face.height > 0 ? face : undefined;
    // 上一个 <article> 就是上一张读得出来的卡片、而且两张紧挨着，才算相邻（中间隔着读不出来的卡片不算）
    const gap = prev ? rect.top - prev.rect.bottom : undefined;
    const blocks = prev && reads[prev.index] && gap !== undefined ? between(prev.article, article, gap) : undefined;
    const upper = blocks ? rows.at(-1) : undefined;
    const cell = cellOf(article, rect.height);
    // 卡片外面：那一格的包装层（连同里面不属于卡片的东西）、和上一张之间隔着的空块
    const column = avatar ?? upper?.geo.avatar;
    const wrap = avatar && cell !== article ? probe([cell], avatar, (e) => e === article).map((m): Mark => ({ ...m, outside: true })) : [];
    const gapMarks = column ? probe(blocks ?? [], column, () => false).map((m): Mark => ({ ...m, outside: true })) : [];
    const marks = [...card.marks.map((m): Mark => ({ ...m, box: shift(m.box, rect.left, rect.top) })), ...wrap, ...gapMarks];
    const above: Mark[] = [];
    const below: Mark[] = [];
    let doubtAbove = false;
    let doubtBelow = false;
    if (avatar) {
      for (const m of marks) {
        const side = connectorParts(m.box, avatar, m.sure ? c.maxWidthPx : c.suspectMaxWidthPx);
        if (m.sure) {
          if (side.above) above.push(m);
          if (side.below && !card.focal) below.push(m);
        } else {
          doubtAbove ||= side.above;
          doubtBelow ||= side.below;
        }
      }
    }
    // 两张之间的空块里的线，也是上一张头像下方的线
    if (upper?.geo.avatar && !upper.card.focal) {
      for (const m of gapMarks) {
        if (m.sure && connectorParts(m.box, upper.geo.avatar).below) {
          upper.below.push(m);
          upper.probe.below = true;
        }
      }
    }
    // 主帖的头像下面是正文、按钮和回复框，X 从不在那儿画线：那里碰巧像线的（例如按钮的边框）、认不出的东西都不算，免得把下面第一条回复错当成用线连着的
    const aboveDoubt: XConnectorDoubt | '' = above.length ? '' : !avatar ? 'avatar' : doubtAbove ? 'suspect' : '';
    rows.push({
      card,
      geo: { rect, avatar, marks, cell, gap, between: blocks ?? [] },
      above,
      below,
      probe: { above: above.length ? true : aboveDoubt ? null : false, below: card.focal ? false : below.length ? true : !avatar || doubtBelow ? null : false, aboveDoubt, adjacentToPrev: !!blocks },
    });
  });
  const reconciled = reconcileXConnectors(rows.map((r) => r.probe));
  const listed = rows.map((r) => ({ card: r.card, list: listOf(r.card.article) }));
  const where = places(listed);
  // 主帖下面有没有作者自己直接接着写的：看到过一次就算（那一条会滚出去）
  rows.forEach((r, i) => {
    const spot = where[i]?.place === 'reply' && reconciled[i]?.above === false ? where[i].spot : undefined;
    if (spot?.handle && spot.handle.toLowerCase() === r.card.author.handle.toLowerCase()) spot.continued = true;
  });
  const views: CardView[] = [];
  rows.forEach((r, i) => {
    const v = reconciled[i] ?? { above: null, below: null, borrowedAbove: false, borrowedBelow: false, doubt: 'avatar' as const };
    const me: XThreadCard = { handle: r.card.author.handle, connectorAbove: v.above === true, connectorBelow: v.below === true, adjacentToPrev: r.probe.adjacentToPrev };
    const id = r.card.id;
    const upper = views.at(-1);
    const { post, place, spot }: Placed = where[i] ?? { post: '', place: '', spot: undefined };
    // 直接回复主帖的：比的是主帖的作者
    const direct = xRepliesToFocal({ place, connectorAbove: v.above });
    const seen = direct ? (spot?.handle && me.handle ? (spot.handle.toLowerCase() === me.handle.toLowerCase() ? 'same' : 'other') : null) : xAboveAuthor(upper && threadCard(upper), me);
    if (seen && id) keep(aboveAuthors, id, seen, X_CONTEXT.peek.maxPosts);
    const aboveAuthor = seen ?? ((v.above || direct) && id ? aboveAuthors.get(id) : undefined) ?? null;
    const signals: XCardSignals = { ...r.card.base, connectorAbove: v.above, connectorBelow: v.below, borrowedAbove: v.borrowedAbove, borrowedBelow: v.borrowedBelow, aboveAuthor, connectorDoubt: v.doubt, place, continued: place === 'focal' && !!spot?.continued, maskedAbove: place === 'focal' && v.above !== true && maskedAbove(r.card.article) };
    const drawn = [...new Set([...r.above, ...r.below].map((m): XConnectorDrawn => (m.outside ? 'outside' : m.how)))];
    views.push({ card: r.card, signals, verdict: classifyXCard(signals), list: listed[i]?.list ?? document.body, post, adjacentToPrev: r.probe.adjacentToPrev, drawn, geo: r.geo });
  });
  return views;
}

/** 页面上现在的卡片，全部重新读一遍（你点「解读」时、「检查 X 页面」时；读一张出错不影响别的） */
function readAll(miss?: (index: number, why: Miss | 'error') => void): { articles: HTMLElement[]; reads: (CardRead | undefined)[]; views: CardView[] } {
  const articles = pageCards();
  const reads = articles.map((article, index) => {
    // 藏着的广告：不读，只当它隔开前后两张
    if (hiddenAds.has(article)) return undefined;
    try {
      return readCard(article, (why) => miss?.(index, why));
    } catch {
      // 这一张读不出来：不显示徽章
      miss?.(index, 'error');
      return undefined;
    }
  });
  return { articles, reads, views: survey(articles, reads) };
}

/** 你点了这一条的「解读」：这一条 + 页面上已经有的上下文 */
function buildInput(views: readonly CardView[], index: number): XInterpretInput | undefined {
  const v = views[index];
  const c = v?.card;
  const post = c ? readPost(c, 'own') : undefined;
  if (!v || !c || !post) return undefined;
  const pick = pickThreadContext(views.map(threadCard), index);
  const at = (i: number): XPostText[] => {
    const p = views[i] ? readPost(views[i].card, 'own') : undefined;
    return p ? [p] : [];
  };
  const quote = readPost(c, 'quote');
  const parent = pick.parent !== undefined ? at(pick.parent)[0] : undefined;
  return {
    kind: v.verdict.kind,
    post,
    repost: v.verdict.repost,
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

type RunState = { status: 'pending'; deep?: boolean } | { status: 'done'; reply: Extract<XInterpretReply, { ok: true }>; open: boolean; /** 什么时候解读出来的（毫秒） */ at: number } | { status: 'failed'; message: string; hint?: string };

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

// ── 作者背景（第四项，DECISIONS §124）的状态：按 @用户名 记在这个标签页的内存里，同一位作者的几条帖子共用 ──
// 查到的结果另由后台存在本机（7 天）；这里只是免得同一页里反复问后台

type AuthorState =
  | { status: 'pending' }
  /** postId = 是点哪一条帖子时查的：别的帖子用到它时，照实写成"缓存结果"（那一次没有再搜索、没有再收费） */
  | { status: 'done'; reply: Extract<XAuthorReply, { ok: true }>; postId: string; at: number }
  | { status: 'failed'; message: string; hint?: string };

const authors = new Map<string, AuthorState>();

function rememberAuthor(key: string, state: AuthorState): void {
  authors.delete(key);
  authors.set(key, state);
  for (const k of authors.keys()) {
    if (authors.size <= X_CONTEXT.author.maxInTab) break;
    if (authors.get(k)?.status !== 'pending') authors.delete(k);
  }
}

/**
 * 查这条帖子作者的背景：只在你点的这一条解读出来之后（或你点"重查作者背景"时），只把作者的显示名和 @用户名交给后台——帖子的内容不带。
 * 转发的帖子查的是原作者，引用的帖子查的是引用者（都是卡片作者栏里的那个人）。
 * 排在三项解读之后：每日预算不够两笔时先保住三项，三项没解读成也不白花搜索的钱。
 * 这位作者在这个标签页里正在查、查过（还在有效期里：查到的 7 天，资料不足的 1 天）的不再问；上次没查成的，只在 retry 时再试。
 * fresh = 你点了"重查作者背景"：不用本机存着的结果，重新搜索（DECISIONS §125）。
 */
function lookupAuthor(author: XAuthor, postId: string, retry: boolean, fresh = false): void {
  if (dead || !alive()) return;
  if (!settings.authorBackground || !author.handle) return;
  const key = xAuthorKey(author.handle);
  const known = authors.get(key);
  if (known?.status === 'pending') return;
  if (known?.status === 'done' && !fresh && Date.now() - (known.reply.checkedAt || known.at) < xAuthorTtlMs(known.reply.status)) return;
  if (known?.status === 'failed' && !retry) return;
  rememberAuthor(key, { status: 'pending' });
  schedule(0);
  chrome.runtime
    .sendMessage({ type: X_AUTHOR_MSG.lookup, author: { handle: author.handle, name: author.name }, ...(fresh ? { fresh: true } : {}) })
    .then(
      (raw: unknown) => sanitizeXAuthorReply(raw),
      (): XAuthorReply => ({ ok: false, message: 'TubeMuse 刚更新或重新加载过', hint: '刷新这个页面后再点' }),
    )
    .then((reply) => {
      rememberAuthor(key, reply.ok ? { status: 'done', reply, postId, at: Date.now() } : { status: 'failed', message: reply.message, ...(reply.hint ? { hint: reply.hint } : {}) });
      schedule(0);
    });
}

// ── 回复徽章的悬停预览（DECISIONS §128）──
// 只在鼠标停满 hoverMs 之后才动：先看这一页上显示过的卡片（零请求），没有才取一次。不预取、不批量、不重复取。都只在这个标签页的内存里

/** 这一页上显示过的帖子（帖子 ID → 预览要用的几样）；关掉预览就不记 */
const posts = new Map<string, XPeekPost>();
/** 回复 → 它接的那一条：只记页面上用连接线紧挨着连在一起的（和「解读」找父帖是同一个依据） */
const parents = new Map<string, string>();
type PeekState = { status: 'pending' } | { status: 'done'; result: XPeekResult } | { status: 'failed'; at: number };
/** 取过的（回复的帖子 ID → 结果） */
const peeks = new Map<string, PeekState>();

function keep<V>(map: Map<string, V>, key: string, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  for (const k of map.keys()) {
    if (map.size <= max) break;
    map.delete(k);
  }
}

/** 这条帖子自己的正文块；几个字的正文 X 不标语言，按样子找 */
const bodyOf = (c: CardRead): Element | undefined =>
  c.text ?? [...c.article.querySelectorAll(SEL.plainText)].find((e) => !(c.quote?.contains(e) ?? false) && !e.closest(`[${ATTR}]`) && !c.head.contains(e) && !(c.bar?.contains(e) ?? false) && follows(c.head, e) && !e.closest('a, button'));

/** 一张卡片 → 预览要用的几样；读不到文字也没有图时返回 undefined（不拿空的当原帖） */
function toPeekPost(c: CardRead): XPeekPost | undefined {
  if (!c.id || !c.author.handle) return undefined;
  const own = (e: Element): boolean => !(c.quote?.contains(e) ?? false) && !e.closest(`[${ATTR}]`) && !c.head.contains(e) && !(c.bar?.contains(e) ?? false);
  const body = xPeekText(readText(bodyOf(c)));
  const image = [...c.article.querySelectorAll<HTMLImageElement | HTMLVideoElement>(SEL.picture)]
    .filter(own)
    .map((e) => xPeekImage(e instanceof HTMLImageElement ? e.currentSrc || e.src : e.poster, X_MEDIA_ORIGINS))
    .find((u) => !!u);
  return body || image ? { id: c.id, name: c.author.name, handle: c.author.handle, text: body, image: image ?? '', at: xPostedAt(c.id) } : undefined;
}

/** 每一轮扫描之后：记下新出现的卡片，和哪条回复接着哪一条 */
function rememberPosts(views: readonly CardView[]): void {
  if (!settings.replyPreview) return;
  views.forEach((v, i) => {
    const id = v.card.id;
    if (!id) return;
    if (!posts.has(id)) {
      const p = toPeekPost(v.card);
      if (p) keep(posts, id, p, X_CONTEXT.peek.maxPosts);
    }
    // 写着"回复 @某某"、而上面那条不是这个人发的：对不上，不当成原帖
    const to = v.card.replyHandles.map((h) => h.toLowerCase());
    const link = (parent: string, handle: string): void => {
      if (!to.length || to.includes(handle.toLowerCase())) keep(parents, id, parent, X_CONTEXT.peek.maxPosts);
    };
    // 帖子页上直接回复主帖的：原帖就是主帖。主帖的内容一直留着，往下滚多少条都不用去取
    if (xRepliesToFocal(v.signals)) {
      const main = posts.get(v.post);
      if (main) keep(posts, v.post, main, X_CONTEXT.peek.maxPosts);
      return link(v.post, focals.get(v.post)?.handle ?? '');
    }
    const prev = views[i - 1];
    if (prev?.card.id && xLinked(threadCard(prev), threadCard(v))) link(prev.card.id, prev.card.author.handle);
  });
}

/** 现在开着的预览：哪一块、为哪条帖子 */
let peeking: { ui: Ui; id: string } | undefined;
let peekTimer: ReturnType<typeof setTimeout> | undefined;
let unpeekTimer: ReturnType<typeof setTimeout> | undefined;

/** 只收起开着的这一张；正在等满时间的另一个徽章照常等（从一个徽章挪到另一个、中间页面滚了一下时，不能把后一个也作废） */
function closePeek(): void {
  clearTimeout(unpeekTimer);
  const p = peeking?.ui.peek;
  peeking = undefined;
  if (p?.matches(':popover-open')) p.hidePopover();
}

/** 关掉预览：收起来，记着的都丢掉 */
function forgetPeeks(): void {
  clearTimeout(peekTimer);
  closePeek();
  posts.clear();
  parents.clear();
  peeks.clear();
}

/** 只认真的鼠标 / 触控笔（页面脚本造的事件、手指点一下带出来的不算） */
function peekEnter(ui: Ui, e: PointerEvent): void {
  if (dead || !e.isTrusted || e.pointerType === 'touch' || !settings.replyPreview || ui.badge.dataset.peek === undefined || !ui.id) return;
  const id = ui.id;
  // 回到开着的这一张：不收了。去的是别的徽章：开着的那张照常收，不等新的弹出来
  if (peeking?.ui === ui && peeking.id === id) return clearTimeout(unpeekTimer);
  clearTimeout(peekTimer);
  peekTimer = setTimeout(() => {
    if (dead || !alive() || !settings.replyPreview || !ui.host.isConnected || ui.id !== id) return;
    closePeek();
    peeking = { ui, id };
    requestParent(ui, id);
    paintPeek();
  }, X_CONTEXT.peek.hoverMs);
}

/** 移开：没满时间的作废；已经弹出来的稍等一下再收，来得及移进预览里 */
function peekLeave(ui: Ui): void {
  clearTimeout(peekTimer);
  if (peeking?.ui !== ui) return;
  clearTimeout(unpeekTimer);
  unpeekTimer = setTimeout(closePeek, X_CONTEXT.peek.leaveMs);
}

/** 这一页上显示过的原帖 */
const localParent = (id: string): XPeekPost | undefined => posts.get(parents.get(id) ?? '');

/** 需要的话取一次：显示过原帖的、取过的、正在取的都不再取；上次没取成的隔一会儿才重试 */
function requestParent(ui: Ui, id: string): void {
  const known = peeks.get(id);
  if (localParent(id) || known?.status === 'pending' || known?.status === 'done' || (known && Date.now() - known.at < X_CONTEXT.peek.retryMs)) return;
  keep(peeks, id, { status: 'pending' }, X_CONTEXT.peek.maxResults);
  void fetchParent(ui.href, id)
    .catch(() => undefined)
    .then((result) => {
      if (dead || !settings.replyPreview) return;
      keep(peeks, id, result ? { status: 'done', result } : { status: 'failed', at: Date.now() }, X_CONTEXT.peek.maxResults);
      if (peeking?.id === id) paintPeek();
    });
}

/**
 * 整个脚本唯一的网络请求（构建时检查只有这一处）：同源取这条回复自己的帖子页，和你点开它时浏览器取的是同一个网址。
 * 不带任何参数和内容、不跟着跳转去别处；取回来的 HTML 只当文字解析，不放进页面。返回 undefined = 没取成
 */
async function fetchParent(href: string, id: string): Promise<XPeekResult | undefined> {
  const url = new URL(href);
  if (url.origin !== location.origin || xStatusIdFromHref(href, X_PAGES) !== id) return undefined;
  const res = await fetch(url.origin + url.pathname, { method: 'GET', credentials: 'include', redirect: 'error', signal: AbortSignal.timeout(X_CONTEXT.peek.timeoutMs) });
  if (res.status === 404 || res.status === 410) return { status: 'gone' };
  if (!res.ok) return undefined;
  const html = await res.text();
  return html.length > X_CONTEXT.peek.maxPageChars ? { status: 'unparsed' } : parseXReplyParent(html, id, X_MEDIA_ORIGINS);
}

/** 预览里的内容：全部用文字写进去 */
function peekParts(ui: Ui, id: string): HTMLElement[] {
  const local = localParent(id);
  const state = peeks.get(id);
  const basis = el('p', 'foot', ui.badge.getAttribute('aria-description') ?? '');
  const post = local ?? (state?.status === 'done' && state.result.status === 'found' ? state.result.post : undefined);
  if (post) {
    const who = el('p');
    who.dataset.peekLine = 'author';
    who.append(el('b', undefined, post.name || `@${post.handle}`), document.createTextNode(post.name ? ` @${post.handle}` : ''));
    const parts: HTMLElement[] = [who];
    if (post.text) {
      const p = el('p', 'body', post.text);
      p.dataset.peekLine = 'text';
      parts.push(p);
    }
    if (post.image) {
      const img = el('img');
      img.alt = '原帖的第一张图片';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('load', placePeek);
      // 图取不到：拿掉，不留一个破图标
      img.addEventListener('error', () => {
        img.remove();
        placePeek();
      });
      img.src = post.image;
      parts.push(img);
    }
    const when = post.at ? `发布于 ${formatDateTime(post.at, Intl.DateTimeFormat().resolvedOptions().timeZone)}` : '发布时间没读到';
    const time = el('p', 'foot', `${when} · ${local ? '这一页上显示过的，没有发请求' : '向 x.com 取的'}`);
    time.dataset.peekLine = 'time';
    return [...parts, time, basis];
  }
  if (!state || state.status === 'pending') return [el('p', 'foot', '正在向 x.com 取它回复的那一条…')];
  const why = state.status === 'failed' ? '没连上 x.com，或者它没有正常应答；过一会儿再停上来会重试' : state.status === 'done' && state.result.status === 'gone' ? 'X 没有给出它回复的那一条：可能已删除、受保护，或账号停用' : 'X 返回的页面里没认出这段会话';
  const p = el('p', undefined, '原帖取不到');
  p.dataset.peekLine = 'missing';
  const link = el('a', undefined, '打开原帖会话');
  link.href = ui.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  const go = el('p');
  go.append(link);
  return [p, el('p', 'foot', why), go, basis];
}

function paintPeek(): void {
  if (!peeking) return;
  const { ui, id } = peeking;
  if (!ui.host.isConnected || ui.id !== id) return closePeek();
  if (!ui.peek) {
    // 放在浏览器的顶层（popover）：时间线的每一格各有自己的层叠顺序，不这样会被下面的卡片盖住；也不占位置、不推动页面
    const p = el('div', 'peek');
    p.popover = 'manual';
    p.addEventListener('pointerenter', () => clearTimeout(unpeekTimer));
    p.addEventListener('pointerleave', () => peekLeave(ui));
    ui.host.shadowRoot?.append(p);
    ui.peek = p;
  }
  ui.peek.replaceChildren(...peekParts(ui, id));
  if (!ui.peek.matches(':popover-open')) ui.peek.showPopover();
  placePeek();
}

/** 放在徽章下面；下面放不下就放上面 */
function placePeek(): void {
  const p = peeking?.ui.peek;
  if (!peeking || !p) return;
  const badge = peeking.ui.badge.getBoundingClientRect();
  const box = p.getBoundingClientRect();
  const gap = 6;
  const below = badge.bottom + gap;
  const top = below + box.height <= innerHeight - gap ? below : Math.max(gap, badge.top - gap - box.height);
  p.style.left = `${Math.max(gap, Math.min(badge.left, innerWidth - box.width - gap))}px`;
  p.style.top = `${top}px`;
}

// ── 悬停翻译（DECISIONS §134）：这里只管认卡片、读正文，别的在 x-hover-translate.ts ──

/** 事件路径 → 停在哪张帖子卡片上。停在我们自己的徽章、按钮、解读结果、预览上，和主帖的回复框里时不算（我们那一行的空白处算） */
function hoveredCard(path: readonly EventTarget[]): HTMLElement | undefined {
  const at = path[0];
  if (!(at instanceof Element)) return undefined;
  const host = path.find((e): e is HTMLElement => e instanceof HTMLElement && e.hasAttribute(ATTR));
  if (host ? at !== host && !at.classList.contains('row') : !!at.closest(`[${ATTR}], ${SEL.composer}`)) return undefined;
  return topCard(host ?? at);
}

function hoverCard(article: HTMLElement): HoverCard | 'wait' | undefined {
  if (hiddenAds.has(article) || !pageCards().includes(article)) return undefined;
  const c = readCard(article);
  // 没有帖子链接的（广告）不译
  if (!c?.id) return undefined;
  const ui = [...article.querySelectorAll<HTMLElement>(`[${ATTR}="${HOST}"]`)].map((h) => uis.get(h)).find((u) => !!u);
  if (!ui || ui.id !== c.id || !ui.host.shadowRoot) return 'wait';
  const body = (e: Element | undefined): HoverCard['post'] => e && { runs: readRuns(e), lang: e.getAttribute('lang') };
  const text = bodyOf(c);
  const quoted = c.quote && [...article.querySelectorAll(SEL.text)].find((e) => c.quote?.contains(e) && !e.closest(`[${ATTR}]`));
  const { permalink, href } = c;
  return {
    id: c.id,
    post: body(text),
    quote: body(quoted),
    quoteHandle: readPost(c, 'quote')?.author.handle ?? '',
    truncated: !!article.querySelector(SEL.showMore),
    texts: [text, quoted].filter((e): e is Element => !!e),
    root: ui.host.shadowRoot,
    intact: () => ui.host.isConnected && !!permalink && article.contains(permalink) && permalink.href === href,
  };
}

const hover = installHoverTranslate({
  settings: () => ({ on: !dead && settingsReady && alive() && settings.enabled && settings.hoverTranslate, to: settings.translateTo, delayMs: settings.translateDelayMs, highlight: settings.highlightTerms, slang: settings.slangHint }),
  cardAt: hoveredCard,
  read: hoverCard,
  busy: () => !!peeking,
  context: (host) => {
    try {
      const { views } = readAll();
      return buildInput(
        views,
        views.findIndex((v) => v.card.article.contains(host)),
      );
    } catch {
      return undefined;
    }
  },
  changed: () => schedule(0),
});

// ── 页面上我们加的东西：每张卡片一个 Shadow DOM 宿主（徽章、提示、按钮、结果）──

const CSS = `
:host { all: initial; display: block; margin: 8px 0 2px; }
.row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font: 500 12px/1.4 system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; color: #536471; }
:host([data-theme="dark"]) .row { color: #8b98a5; }
.badges { display: inline-flex; gap: 6px; }
.badge { box-sizing: border-box; padding: 0 8px; border: 1px solid currentColor; border-radius: 999px; white-space: nowrap; cursor: default; }
.badge[data-kind="reply"] { color: #1d9bf0; }
.badge[data-kind="quote"] { color: #7856ff; }
:host([data-theme="dark"]) .badge[data-kind="quote"] { color: #a08bff; }
.badge[data-kind="repost"] { color: #00a36c; }
.badge[data-kind="thread-middle"], .badge[data-kind="thread-tail"] { color: #c2710c; }
:host([data-theme="dark"]) .badge[data-kind="thread-middle"], :host([data-theme="dark"]) .badge[data-kind="thread-tail"] { color: #e8a13a; }
.badge[data-kind="unknown"] { border-style: dashed; }
.badge[data-peek] { cursor: help; }
.hint { white-space: nowrap; }
.peek { position: fixed; inset: auto; margin: 0; box-sizing: border-box; width: 340px; max-width: calc(100vw - 16px); max-height: calc(100vh - 16px); overflow: hidden; padding: 10px 12px; border: 1px solid rgba(120, 134, 148, .4); border-radius: 12px; background: #fff; color: #0f1419; box-shadow: 0 4px 18px rgba(0, 0, 0, .18); font: 400 13px/1.5 system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; cursor: auto; }
:host([data-theme="dark"]) .peek { background: #16181c; color: #e7e9ea; }
.peek p { margin: 0 0 6px; overflow-wrap: anywhere; }
.peek p:last-child { margin-bottom: 0; }
.peek b { font-weight: 600; }
.peek .body { white-space: pre-line; }
.peek img { display: block; max-width: 100%; max-height: 160px; margin: 0 0 6px; border-radius: 8px; object-fit: cover; }
.peek .foot { font-size: 12px; color: #536471; }
:host([data-theme="dark"]) .peek .foot { color: #8b98a5; }
.peek a { color: #1d9bf0; text-decoration: none; }
.peek a:hover { text-decoration: underline; }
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
.panel .tools, .panel .atools { display: flex; gap: 8px; margin-top: 6px; font-size: 12px; color: #536471; }
:host([data-theme="dark"]) .panel .tools, :host([data-theme="dark"]) .panel .atools { color: #8b98a5; }
.panel .save { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; margin-top: 8px; padding-top: 8px; border-top: 1px solid rgba(120, 134, 148, .3); font-size: 12px; color: #536471; }
:host([data-theme="dark"]) .panel .save { color: #8b98a5; }
.panel .save label { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
.panel .save label[data-off] { cursor: default; opacity: .7; }
.panel .save input { margin: 0; }
.panel .save .says { overflow-wrap: anywhere; }
.panel .author { margin-top: 8px; padding-top: 8px; border-top: 1px solid rgba(120, 134, 148, .3); }
.panel .src { font-size: 12px; color: #536471; }
:host([data-theme="dark"]) .panel .src { color: #8b98a5; }
.panel a { color: #1d9bf0; text-decoration: none; }
.panel a:hover { text-decoration: underline; }
.panel a:focus-visible { outline: 2px solid #1d9bf0; outline-offset: 1px; }
[hidden] { display: none !important; }
${HOVER_CSS}`;

interface Ui {
  host: HTMLElement;
  /** 徽章那一格：放一个或并排两三个徽章 */
  badges: HTMLSpanElement;
  /** 「转帖」徽章：外层是转帖时才放进去 */
  repost: HTMLSpanElement;
  /** 帖子自己的类型徽章：转帖的里面是独立帖时不放 */
  badge: HTMLSpanElement;
  /** 叠加的「引用」徽章：回复 / 串帖里又嵌着引用卡片时才放进去 */
  quote: HTMLSpanElement;
  hint: HTMLSpanElement;
  go: HTMLButtonElement;
  panel: HTMLDivElement;
  /** 这个宿主现在属于哪条帖子（X 会复用元素） */
  id: string | undefined;
  /** 这条帖子的作者（卡片作者栏里的那个人）：查作者背景用 */
  author: XAuthor;
  /** 这条帖子自己的链接（回复预览用）；没有是空的 */
  href: string;
  /** 「回复」徽章的预览卡：第一次要显示时才建 */
  peek: HTMLDivElement | undefined;
  /** 现在并排显示着哪几个徽章（存图用） */
  kinds: readonly XBadge[];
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
  const badges = el('span', 'badges');
  const repost = el('span', 'badge', X_REPOST_LABEL);
  repost.dataset.kind = 'repost';
  const badge = el('span', 'badge');
  const quote = el('span', 'badge', X_KIND_LABEL.quote);
  quote.dataset.kind = 'quote';
  const hint = el('span', 'hint', X_THREAD_MIDDLE_HINT);
  const go = el('button');
  go.type = 'button';
  const panel = el('div', 'panel');
  row.append(badges, hint, go);
  root.append(style, row, panel);
  const ui: Ui = { host, badges, repost, badge, quote, hint, go, panel, id: undefined, author: { name: '', handle: '' }, href: '', peek: undefined, kinds: [], painted: '' };
  badge.addEventListener('pointerenter', (e) => peekEnter(ui, e));
  badge.addEventListener('pointerleave', () => peekLeave(ui));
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

/**
 * 第四项「作者背景」（DECISIONS §124）：和前三项分开的一块——那一段话、最多三条可以点开的来源、单独的一行小字（经联网搜索、检索日期，
 * 或者是哪天的缓存结果）。来源链接只放 http / https 的，在新标签页打开，不把来路带过去。
 */
function authorParts(ui: Ui): HTMLElement[] {
  if (!settings.authorBackground) return [];
  const handle = ui.author.handle;
  const line = (text: string, cls = 'author'): HTMLParagraphElement => {
    const p = el('p', cls);
    p.dataset.line = 'author';
    p.append(el('b', undefined, `${X_AUTHOR_LABEL}：`), document.createTextNode(text));
    return p;
  };
  if (!handle) return [line('没读到这条帖子作者的 @用户名，没有查')];
  const state = authors.get(xAuthorKey(handle));
  if (!state) {
    // 解读这一条的时候作者背景还关着（或这个标签页里记的已经挤掉了）：不自动查，留一个按钮
    const tools = el('div', 'atools');
    const id = ui.id ?? '';
    tools.append(toolButton('查作者背景', `联网搜索 @${handle} 的公开资料（只发显示名和用户名；${X_CONTEXT.author.cacheDays} 天内查过的不再搜）`, () => lookupAuthor(ui.author, id, true)));
    return [tools];
  }
  if (state.status === 'pending') {
    const p = line(`正在联网搜索 @${handle} 的公开资料（最多搜 ${X_CONTEXT.author.maxSearches} 次；只发了显示名和用户名，没有发帖子）…`, 'author foot');
    p.dataset.author = 'pending';
    return [p];
  }
  if (state.status === 'failed') {
    const p = el('p', 'author err', `${X_AUTHOR_LABEL}没查成：${state.message}${state.hint ? `。${state.hint}` : ''}`);
    p.dataset.line = 'author';
    p.dataset.author = 'failed';
    p.setAttribute('role', 'alert');
    const tools = el('div', 'atools');
    const id = ui.id ?? '';
    tools.append(toolButton('重查作者背景', `再联网搜索一次 @${handle} 的公开资料（只发显示名和用户名；会花搜索的钱）`, () => lookupAuthor(ui.author, id, true)));
    return [p, tools];
  }
  // 这位作者是点别的帖子时查的：这一条用的是现成的结果，照实写成缓存
  const r = state.postId === ui.id ? state.reply : { ...state.reply, cached: true };
  const main = line(`@${r.handle}——${r.summary}`);
  main.dataset.author = r.status;
  const parts: HTMLElement[] = [main];
  if (r.sources.length) {
    const src = el('p', 'src', '来源：');
    src.dataset.authorSources = String(r.sources.length);
    r.sources.forEach((s, i) => {
      const a = el('a', undefined, s.title === s.site ? s.site : `${s.title}（${s.site}）`);
      a.href = s.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.title = s.url;
      if (i) src.append(document.createTextNode(' · '));
      src.append(a);
    });
    parts.push(src);
  }
  const why = xAuthorWhyNote(r);
  if (why) parts.push(el('p', 'gap', why));
  const foot = el('p', 'foot', xAuthorNote(r));
  foot.dataset.authorFoot = r.cached ? 'cached' : 'fresh';
  parts.push(foot);
  if (r.status === 'insufficient') {
    // 资料不足：一行诊断（卡在哪一道底线、搜了几次、返回几个网页、带了几处引用），和一个不用等缓存过期的"重查"
    const diag = xAuthorDiagNote(r);
    if (diag) {
      const p = el('p', 'foot', diag);
      p.dataset.authorDiag = r.why ?? 'model';
      parts.push(p);
    }
    const tools = el('div', 'atools');
    const id = ui.id ?? '';
    tools.append(
      toolButton(
        '重查作者背景',
        `不用本机记着的这次结果（资料不足只记 ${X_CONTEXT.author.insufficientCacheHours} 小时），再联网搜索一次 @${handle} 的公开资料（只发显示名和用户名；会再花一次搜索的钱）`,
        () => lookupAuthor(ui.author, id, true, true),
      ),
    );
    parts.push(tools);
  }
  return parts;
}

// ── 存为 PNG（DECISIONS §139）──

type SaveState = { status: 'busy' } | { status: 'done'; name: string } | { status: 'failed'; why: string };
/** 帖子 ID → 存图存到哪一步了；重新解读之后从头来 */
const saves = new Map<string, SaveState>();
/** 你把「带上译文」的勾去掉了的那几条；默认带 */
const withoutTranslation = new Set<string>();
/** 译文：ready = 有现成的；none = 还没译过；'' = 用不上（悬停翻译关着、这个浏览器没有、原文本来就是这种语言），不显示那一格 */
type SaveTranslation = 'ready' | 'none' | '';

function saveTranslation(c: CardRead): SaveTranslation {
  if (!settings.hoverTranslate || !c.id) return '';
  if (hover.translated(c.id)) return 'ready';
  // Firefox 上「用大模型译」没打开就译不了（DECISIONS §142），不显示那一格
  if (IS_FIREFOX && !settings.translateLlm) return '';
  // 只看 X 标的语言，不读正文
  const lang = xLangCode(c.text?.getAttribute('lang'));
  return (lang && sameXLang(lang, settings.translateTo)) || (!bodyOf(c) && !c.quote) ? '' : 'none';
}

/** 作者背景现在的样子 → 图里写什么；和 authorParts 显示的对得上。pending = 还在查；undefined = 设置里关着 */
function saveAuthor(handle: string, id: string): XSaveAuthor | 'pending' | undefined {
  if (!settings.authorBackground) return undefined;
  if (!handle) return { status: 'no-handle' };
  const state = authors.get(xAuthorKey(handle));
  if (!state) return { status: 'none' };
  if (state.status === 'pending') return 'pending';
  if (state.status === 'failed') return { status: 'failed', message: state.message };
  return { status: 'done', reply: state.postId === id ? state.reply : { ...state.reply, cached: true } };
}

/** 解读区最下面那一行：「存为 PNG」、带不带译文、现在为什么点不了 / 存成了什么 */
function saveRow(ui: Ui, state: RunState, tr: SaveTranslation): HTMLDivElement {
  const id = ui.id ?? '';
  const row = el('div', 'save');
  const saving = saves.get(id);
  const why =
    state.status === 'pending' ? '解读还没出来，出来了才能存' : state.status === 'failed' ? '没有解读结果，没有可存的' : saveAuthor(ui.author.handle, id) === 'pending' ? '作者背景还在查，查完才能存' : saving?.status === 'busy' ? '正在画图…' : '';
  const go = el('button', undefined, '存为 PNG');
  go.type = 'button';
  go.dataset.save = '';
  go.disabled = !!why;
  go.title = '把这条帖子和下面显示的解读画成一张图，存进下载文件夹（只在这台电脑上画，不上传，不花钱）';
  // 只认你自己点的：页面脚本造的点击不算
  go.addEventListener('click', (e) => e.isTrusted && void saveCard(ui));
  row.append(go);
  if (state.status === 'done' && tr) {
    const label = el('label');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = tr === 'ready' && !withoutTranslation.has(id);
    box.disabled = tr !== 'ready';
    box.addEventListener('change', () => (box.checked ? withoutTranslation.delete(id) : withoutTranslation.add(id)));
    label.append(box, document.createTextNode(tr === 'ready' ? '带上译文' : '带上译文（还没译：鼠标停在帖子上，译好了就能带）'));
    label.toggleAttribute('data-off', tr !== 'ready');
    label.dataset.saveTranslation = tr;
    row.append(label);
  }
  const says = why || (saving?.status === 'done' ? `已交给浏览器保存：${saving.name}` : saving?.status === 'failed' ? `没存成：${saving.why}` : '');
  if (says) {
    const note = el('span', 'says', says);
    note.dataset.saveSays = why ? 'wait' : (saving?.status ?? '');
    note.setAttribute('role', 'status');
    row.append(note);
  }
  return row;
}

/** 你点了「存为 PNG」：这时才读这一条的正文，和屏幕上现在显示的解读一起画成图存下来 */
async function saveCard(ui: Ui): Promise<void> {
  const id = ui.id;
  const state = id ? runs.get(id) : undefined;
  if (dead || !id || state?.status !== 'done' || saves.get(id)?.status === 'busy') return;
  const know = (s: SaveState): void => {
    keep(saves, id, s, X_SAVE.maxKept);
    schedule(0);
  };
  try {
    const article = topCard(ui.host);
    const c = article && readCard(article);
    const own = c && c.id === id ? readPost(c, 'own') : undefined;
    const author = saveAuthor(ui.author.handle, id);
    if (author === 'pending') return;
    if (!c || !own) return know({ status: 'failed', why: '没读到这条帖子的内容，刷新 X 页面后再试' });
    const quote = readPost(c, 'quote');
    const quoted = c.quote && [...c.article.querySelectorAll(SEL.text)].find((e) => c.quote?.contains(e) && !e.closest(`[${ATTR}]`));
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const postedAt = xPostedAt(id);
    const translation = withoutTranslation.has(id) || !settings.hoverTranslate ? undefined : hover.translated(id);
    know({ status: 'busy' });
    const made = await renderXCard(
      {
        badges: ui.kinds,
        // 正文、引用取页面上露出来的全文：不按发给大模型的上限截
        post: { ...own.author, text: readText(bodyOf(c)), truncated: own.truncated, media: own.media },
        postedAt,
        ...(quote ? { quote: { ...quote.author, text: readText(quoted), truncated: quote.truncated, media: quote.media } } : {}),
        reply: state.reply,
        interpretedAt: state.at,
        ...(author ? { author } : {}),
        ...(translation ? { translation } : {}),
        timeZone,
      },
      ui.host.dataset.theme === 'dark',
    );
    // 画的时候又点了重新解读：这一张是旧的，不存
    const now = runs.get(id);
    if (now?.status !== 'done' || now.reply !== state.reply) return;
    if (typeof made === 'string') return know({ status: 'failed', why: made });
    const name = xSaveFileName(own.author.handle, postedAt, id, timeZone);
    savePng(made, name);
    know({ status: 'done', name });
  } catch {
    know({ status: 'failed', why: '画图的时候出错了，刷新 X 页面后再试' });
  }
}

function paintPanel(ui: Ui, state: RunState | undefined, tr: SaveTranslation): void {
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
    // 前三项的那一行小字照旧（只凭页面文字、没有联网核实）；开着作者背景时写明它说的是上面三项，和第四项的分开
    parts.push(el('p', 'foot', `${settings.authorBackground ? '以上三项：' : ''}${xCostNote(state.reply)}`));
    parts.push(...authorParts(ui));
    const tools = el('div', 'tools');
    tools.append(toolButton('重新解读（深挖）', '用同一个模型、更高的思考强度（high）再解读一遍：比第一次慢一些、贵一些（会再花一次钱）', () => run(ui, true)));
    parts.push(tools);
  }
  if (state && parts.length) parts.push(saveRow(ui, state, tr));
  ui.panel.replaceChildren(...parts);
  ui.panel.hidden = !parts.length;
}

/** 把这张卡片现在该显示的东西画上去；和上次一样就不碰页面 */
function paint(ui: Ui, v: CardView, theme: string): void {
  const c = { id: v.card.id, verdict: v.verdict };
  const state = c.id ? runs.get(c.id) : undefined;
  const author = v.card.author;
  const peekable = settings.replyPreview && c.verdict.kind === 'reply' && !!c.id;
  const tr = state?.status === 'done' && state.open ? saveTranslation(v.card) : '';
  const key = JSON.stringify([c.id, c.verdict, theme, state, peekable, settings.authorBackground, author, author.handle ? authors.get(xAuthorKey(author.handle)) : undefined, tr, c.id ? saves.get(c.id) : undefined]);
  ui.id = c.id;
  ui.author = author;
  ui.href = v.card.href;
  if (ui.painted === key) return;
  ui.painted = key;
  ui.host.dataset.theme = theme;
  const badges = xBadges(c.verdict);
  ui.kinds = badges;
  ui.host.dataset.kind = badges.map((b) => b.kind).join(' ');
  const title = xBadgeTitle(c.verdict);
  ui.repost.title = title;
  ui.quote.title = title;
  ui.badge.dataset.kind = c.verdict.kind;
  ui.badge.textContent = X_KIND_LABEL[c.verdict.kind];
  // 有预览的徽章不再带浏览器自己的悬停提示（两个会叠在一起）：判定依据写在预览的最后一行
  if (peekable) {
    ui.badge.removeAttribute('title');
    ui.badge.setAttribute('aria-description', title);
    ui.badge.dataset.peek = '';
  } else {
    ui.badge.title = title;
    ui.badge.removeAttribute('aria-description');
    delete ui.badge.dataset.peek;
  }
  const chips = badges.map((b) => (b.kind === 'repost' ? ui.repost : b.kind === c.verdict.kind ? ui.badge : ui.quote));
  // 换了才动：鼠标正停在徽章上时不把它拿下来重放
  if (chips.length !== ui.badges.childElementCount || chips.some((b, i) => ui.badges.children[i] !== b)) ui.badges.replaceChildren(...chips);
  ui.hint.hidden = c.verdict.kind !== 'thread-middle';
  // 没有帖子链接的（广告）不解读
  ui.go.hidden = !c.id;
  ui.go.disabled = state?.status === 'pending';
  ui.go.textContent = state?.status === 'pending' ? '解读中…' : state?.status === 'done' ? (state.open ? '收起解读' : '展开解读') : state?.status === 'failed' ? '重试解读' : '解读';
  ui.go.title =
    state?.status === 'done'
      ? '解读结果留在这个标签页里，收起 / 展开不再花钱'
      : `把这一条的正文、作者，和页面上读得到的引用原帖、回复对象、同一作者相邻的帖子发给你选的大模型，解读它在回应什么、梗或背景、作者立场（会花一点钱；只在你点的时候）${settings.authorBackground ? '；另外联网搜索作者的背景（只发作者的显示名和 @用户名，7 天内查过的不再搜）' : ''}`;
  if (state) ui.host.dataset.state = state.status;
  else delete ui.host.dataset.state;
  paintPanel(ui, state, tr);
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
    const { views } = readAll();
    input = buildInput(
      views,
      views.findIndex((v) => v.card.article.contains(ui.host)),
    );
  } catch {
    input = undefined;
  }
  if (!input) {
    remember(id, { status: 'failed', message: '没读到这条帖子的内容', hint: '刷新 X 页面后再点一次' });
    return schedule(0);
  }
  remember(id, again ? { status: 'pending', deep: true } : { status: 'pending' });
  saves.delete(id);
  schedule(0);
  const author = input.post.author;
  chrome.runtime
    .sendMessage({ type: X_CONTEXT_MSG.interpret, input, deep: again })
    .then(
      (raw: unknown) => sanitizeXInterpretReply(raw),
      (): XInterpretReply => ({ ok: false, message: 'TubeMuse 刚更新或重新加载过', hint: '刷新这个页面后再点' }),
    )
    .then((reply) => {
      remember(id, reply.ok ? { status: 'done', reply, open: true, at: Date.now() } : { status: 'failed', message: reply.message, ...(reply.hint ? { hint: reply.hint } : {}) });
      schedule(0);
      // 第四项：三项解读出来之后再查作者背景——另一次调用，只带作者的显示名和 @用户名（上次没查成的，这次再试）
      if (reply.ok) lookupAuthor(author, id, true);
    });
}

/** 徽章那一块放在操作栏的正上方（认不出操作栏时放在卡片内容的末尾）：占自己的一行，不盖住正文，也不占 X 原有的可点区域 */
function ensureUi(v: CardView, theme: string): void {
  const c = v.card;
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
  paint(ui, v, theme);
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

/**
 * 读过、之后没变过的卡片不重读（时间线上别处一直在变）。算"变了"的（DECISIONS §122）：卡片里的 DOM、class、style、链接、文字动过（dirty）、
 * 放徽章的位置不在了、帖子链接换了（X 复用元素装了另一条帖子）、卡片或头像的大小位置变了、紧挨着的卡片换了。
 * 卡片外面的连接线、相邻关系和判定不记：每一轮都重新对（survey）。
 */
const cache = new WeakMap<HTMLElement, CardRead>();
let dirty = new Set<HTMLElement>();
/** 每个 <article> 一个编号、上一轮它前后是哪两张：前后换了人就重读 */
const uids = new WeakMap<HTMLElement, number>();
const around = new WeakMap<HTMLElement, string>();
let nextUid = 1;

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

/** 读到新卡片、或卡片的排版变了：过一会儿再看一遍（连接线可能比卡片晚一步画出来，而且不一定动 DOM） */
let settle: ReturnType<typeof setTimeout> | undefined;
function settleLater(): void {
  if (dead || settle) return;
  settle = setTimeout(() => {
    settle = undefined;
    schedule(0);
  }, X_CONTEXT.settleMs);
}

function stale(article: HTMLElement, card: CardRead): boolean {
  if (!card.anchor.parent.isConnected || (card.anchor.before && card.anchor.before.parentElement !== card.anchor.parent)) return true;
  if (card.permalink ? !article.contains(card.permalink) || card.permalink.href !== card.href : false) return true;
  if (card.avatar && !article.contains(card.avatar)) return true;
  return layoutOf(article.getBoundingClientRect(), card.avatar?.getBoundingClientRect()) !== card.shape;
}

function scan(): void {
  if (!alive()) return teardown();
  syncAds();
  if (!settings.enabled || !currentPage()) {
    clearTimeout(peekTimer);
    closePeek();
    hover.reset();
    return removeAll();
  }
  const changed = dirty;
  dirty = new Set();
  // 先全部读完（量位置），再动页面：不来回触发排版
  const articles = pageCards();
  let moved = false;
  const fresh = new Set<HTMLElement>();
  const read = (article: HTMLElement): CardRead | undefined => {
    let card: CardRead | undefined;
    try {
      card = readCard(article);
    } catch {
      card = undefined;
    }
    if (card) cache.set(article, card);
    else cache.delete(article);
    fresh.add(article);
    return card;
  };
  const reads = articles.map((article) => {
    if (!uids.has(article)) {
      uids.set(article, nextUid++);
      moved = true;
    }
    // 藏着的广告：没有徽章，只当它隔开前后两张；恢复显示时重读
    if (hiddenAds.has(article)) {
      cache.delete(article);
      return undefined;
    }
    const cached = changed.has(article) ? undefined : cache.get(article);
    if (cached && !stale(article, cached)) return cached;
    if (cached) moved = true;
    return read(article);
  });
  // 紧挨着的卡片换了（时间线插进、拿走了卡片，或旁边那个元素换了一条帖子）：这一张也重读
  articles.forEach((article, i) => {
    const side = (j: number): string => (articles[j] ? `${uids.get(articles[j])}:${reads[j]?.id ?? ''}` : '');
    const now = `${side(i - 1)}|${side(i + 1)}`;
    if (around.get(article) !== now && around.has(article) && !fresh.has(article) && !hiddenAds.has(article)) {
      reads[i] = read(article);
      moved = true;
    }
    around.set(article, now);
  });
  const views = survey(articles, reads);
  rememberPosts(views);
  if (moved) settleLater();
  const now = theme();
  const shownIn = new Set<HTMLElement>();
  for (const view of views) {
    shownIn.add(view.card.article);
    try {
      ensureUi(view, now);
    } catch (e) {
      // 这一张放不上去：跳过
      noteError(e);
    }
  }
  // 预览开着的那张卡片滚没了、或换成了另一条帖子：收起来
  if (peeking && (!peeking.ui.host.isConnected || peeking.ui.id !== peeking.id || peeking.ui.badge.dataset.peek === undefined)) closePeek();
  hover.sync();
  // 抓不到卡片骨架：不显示徽章（原来有的拿掉）
  for (const article of articles) {
    if (shownIn.has(article)) continue;
    try {
      for (const host of article.querySelectorAll(`[${ATTR}="${HOST}"]`)) host.remove();
    } catch (e) {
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

/** 一个盒子上画了什么（只说有没有，不说什么颜色） */
function paintNote(s: CSSStyleDeclaration): string {
  const parts = [!transparent(s.backgroundColor) && '有底色', gradient(s) ? '有渐变' : s.backgroundImage !== 'none' && '有背景图', (sideBorder(s, 'left') || sideBorder(s, 'right')) && '有边线', s.boxShadow !== 'none' && '有阴影'].filter(
    (x): x is string => !!x,
  );
  return parts.length ? ` ${parts.join(' ')}` : '';
}

/**
 * 结构摘要。stop = 写到这个元素就不往里写（看卡片外面时，卡片本身只写一行）；
 * column = 头像那一栏的左右范围（估没有定位的伪元素在哪儿要用）。
 */
function skeleton(el: Element, budget: { n: number }, indent: string, stop?: Element, column?: XBox): string {
  if (budget.n-- <= 0) return budget.n === -1 ? `${indent}…（后面的省略）\n` : '';
  if (el.hasAttribute(ATTR)) return `${indent}<TubeMuse 的徽章块>\n`;
  if (el === stop) return `${indent}<article>（这张卡片，结构见上）\n`;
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
  // 大小和颜色：串帖连接线是一条细线，头像栏里是个方块——空的块、细的块、图片和图标写上大小，画了什么注明
  let note = '';
  const r = el.getBoundingClientRect();
  const s = getComputedStyle(el);
  const size = `${Math.round(r.width)}×${Math.round(r.height)}`;
  if (tag === 'div' && !el.firstChild) note = `（空 ${size}${paintNote(s)}）`;
  else if (tag === 'img' || tag === 'video' || tag === 'svg' || tag === 'canvas') note = `（${size}）`;
  else if (thin(r)) note = `（细 ${size}${paintNote(s)}）`;
  else if (r.width > 0 && r.width <= X_CONTEXT.connector.suspectMaxWidthPx && r.height >= r.width && paintNote(s)) note = `（窄 ${size}${paintNote(s)}）`;
  else if (sideBorder(s, 'left') || sideBorder(s, 'right') || gradient(s)) note = `（${size}${paintNote(s)}）`;
  if (tag !== 'svg' && tag !== 'img') {
    // 用 ::before / ::after 画出来的东西（连接线可能是这样画的）：写大小、怎么定位、相对这个块的位置、画了什么
    for (const which of SEL.pseudos) {
      const ps = getComputedStyle(el, which);
      if (!generated(ps)) continue;
      const box = pseudoBox(el, r, s, ps, which, column);
      const where = box ? `相对这个块 x=${Math.round(box.left - r.left)} y=${Math.round(box.top - r.top)}` : '位置估不出';
      note += `（${which} ${box ? `${Math.round(box.right - box.left)}×${Math.round(box.bottom - box.top)}` : `${ps.width}×${ps.height}`} ${ps.position === 'absolute' ? '绝对定位' : ps.position === 'fixed' ? '固定定位' : '跟着排版'} ${where}${paintNote(ps)}）`;
    }
  }
  let out = `${indent}<${tag}${attrs.length ? ` ${attrs.join(' ')}` : ''}>${note}\n`;
  // 图标、图片和视频里面的东西和认卡片无关：不往里写
  if (tag === 'svg' || el.matches(SEL.media)) return out;
  for (const n of el.childNodes) {
    if (n.nodeType === Node.TEXT_NODE) {
      const t = squash(n.nodeValue ?? '');
      if (t) out += `${indent} «${t.length}字»\n`;
    } else if (n instanceof Element) out += skeleton(n, budget, `${indent} `, stop, column);
  }
  return out;
}

const DRAWN_TEXT: Record<XConnectorDrawn, string> = { block: '细块', border: '块的边线', gradient: '渐变背景', pseudo: '伪元素', outside: '卡片外面' };

/** 这一张卡片量出来的位置和连接线（全是数和结构，没有内容）：卡片和头像的大小位置、和上一张隔多远、认出的线各在哪儿 */
function geometryNote(v: CardView): string {
  const g = v.geo;
  const n = (x: number): number => Math.round(x);
  const lines: string[] = [];
  const face = g.avatar ? `头像在卡片里 x=${n(g.avatar.left - g.rect.left)} y=${n(g.avatar.top - g.rect.top)}、${n(g.avatar.right - g.avatar.left)}×${n(g.avatar.bottom - g.avatar.top)}` : '没认出头像';
  const prev = g.gap === undefined ? '上面没有别的卡片' : v.adjacentToPrev ? `和上一张卡片紧挨着（两张之间空 ${n(g.gap)} px，中间隔着 ${g.between.length} 个空块）` : `和上一张卡片不算紧挨着（两张之间空 ${n(g.gap)} px，或中间隔着别的东西）`;
  let layers = 0;
  for (let e: Element | null = v.card.article; e && e !== g.cell; e = e.parentElement) layers++;
  lines.push(`位置：卡片 ${n(g.rect.right - g.rect.left)}×${n(g.rect.bottom - g.rect.top)}；${face}；${prev}；卡片外面只包着它的有 ${layers} 层`);
  const s = v.signals;
  const side = (on: boolean | null, borrowed: boolean, from: string): string => (on ? (borrowed ? `有（靠${from}对出来的）` : '有（自己测到的）') : on === null ? '看不出来' : '没有');
  const above = s.connectorAbove ? `；上面连着的那一条：${s.aboveAuthor === 'same' ? '同一作者发的' : s.aboveAuthor === 'other' ? '别人发的' : '认不出是谁发的'}` : '';
  lines.push(`连接线：头像上方${side(s.connectorAbove, s.borrowedAbove, '上一张卡片')}，下方${side(s.connectorBelow, s.borrowedBelow, '下一张卡片')}${above}`);
  // 认出来的、认不出是不是线的：各写怎么画的、多大、相对头像（没有头像就相对卡片）在哪儿
  const origin = g.avatar ?? g.rect;
  const marks = g.marks.slice(0, 12).map((m) => {
    const w = n(m.box.right - m.box.left);
    const h = n(m.box.bottom - m.box.top);
    return `${m.sure ? '' : '认不出是不是线的 '}${m.outside ? '卡片外面的' : '卡片里的'}${DRAWN_TEXT[m.how]} ${w}×${h}，相对${g.avatar ? '头像' : '卡片'} x=${n(m.box.left - origin.left)} y=${n(m.box.top - origin.top)}`;
  });
  lines.push(marks.length ? `头像那一栏里细的 / 窄的东西：${marks.join('；')}${g.marks.length > 12 ? '；…' : ''}` : '头像那一栏里没有细的 / 窄的东西');
  return lines.join('\n');
}

/** 卡片外面的结构：那一格的包装层（卡片本身只写一行）、和上一张之间隔着的块 */
function outerSkeleton(v: CardView): string {
  const g = v.geo;
  let out = '';
  if (g.cell !== v.card.article) out += `这张卡片外面的包装层：\n${skeleton(g.cell, { n: X_CONTEXT.diagOuterNodes }, ' ', v.card.article, g.avatar)}`;
  if (g.between.length) out += `和上一张卡片之间隔着的块：\n${g.between.map((b) => skeleton(b, { n: X_CONTEXT.diagOuterNodes }, ' ', undefined, g.avatar)).join('')}`;
  return out;
}

/**
 * 一张卡片"长什么样"（不靠上面的认法，只数几样东西）：主页链接指向几个人、帖子链接指向几条、带 lang 的块几个、
 * role=link 的块几个、有颜色的细线几条、最前面的文字在不在链接里。用来挑几张结构不一样的卡片给出摘要。
 * 读得出来的卡片再加上连接线那几样（DECISIONS §122）：是不是靠相邻卡片对出来的、看不出来的、线是怎么画的、头像那一栏里有没有别的东西。
 */
function shapeOf(article: HTMLElement, view: CardView | undefined): { key: string; note: string; traits: string[] } {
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
  const s = view?.signals;
  const extra = view ? view.geo.marks.length : 0;
  return {
    key: [cap(handles.size, 3), cap(statuses.size, 3), cap(texts, 3), cap(roleLinks, 2), cap(lines, 2), lead, s ? [s.borrowedAbove, s.borrowedBelow, s.connectorDoubt, view.drawn.join('+'), cap(extra, 2)].join(',') : ''].join('/'),
    note: `主页链接指向 ${handles.size} 人、帖子链接指向 ${statuses.size} 条、正文块 ${texts} 个、role=link 的块 ${roleLinks} 个、有颜色的细线 ${lines} 条${lead ? '' : '、最前面的文字不在链接里'}`,
    // 和"最普通的一张"不一样的地方：挑摘要时让每一样至少有一张
    traits: [
      handles.size > 1 && '几个人',
      statuses.size > 1 && '几条帖子',
      texts > 1 && '几块正文',
      roleLinks > 0 && 'role=link',
      lines > 0 && '细线',
      !lead && '最前面的文字',
      !!s && (s.borrowedAbove || s.borrowedBelow) && '对出来的线',
      !!s && s.connectorAbove === null && `看不出来：${s.connectorDoubt}`,
      ...(view?.drawn ?? []).filter((d) => d !== 'block').map((d) => `线：${d}`),
      !!view && view.geo.between.length > 0 && '隔着空块',
    ].filter((t): t is string => !!t),
  };
}

function diagnose(): XDiagReport {
  const page = currentPage();
  const kinds: Record<XCardKind, number> = { standalone: 0, reply: 0, quote: 0, 'thread-middle': 0, 'thread-tail': 0, unknown: 0 };
  const report: XDiagReport = {
    enabled: settings.enabled,
    timeline: !!page,
    post: page?.kind === 'post' ? { focal: false, replies: 0, direct: { same: 0, other: 0, unknown: 0 } } : null,
    articles: 0,
    nested: 0,
    marked: 0,
    read: 0,
    badges: 0,
    missing: { author: 0, anchor: 0, error: 0 },
    author: { mark: 0, link: 0 },
    anchor: { group: 0, buttons: 0, column: 0 },
    kinds,
    dual: { reply: 0, quote: 0, 'thread-middle': 0, 'thread-tail': 0, unknown: 0 },
    quoted: { reply: 0, 'thread-middle': 0, 'thread-tail': 0 },
    noAvatar: 0,
    noText: 0,
    signals: { repost: 0, reply: 0, quote: 0, above: 0, below: 0, stray: 0 },
    connectors: { adjacent: 0, borrowedAbove: 0, borrowedBelow: 0, both: { same: 0, other: 0, unknown: 0 }, up: { same: 0, other: 0, unknown: 0 }, doubt: { avatar: 0, suspect: 0, neighbor: 0 }, drawn: { block: 0, border: 0, gradient: 0, pseudo: 0, outside: 0 } },
    ads: { ...NO_X_ADS, on: settings.hideAds, total: adsSeen.size },
    placeErrors,
    lastError,
    sample: '',
  };
  // 设置里关着、或不在首页时间线和帖子页上：什么都不读
  if (!report.enabled || !report.timeline) return report;
  syncAds();
  report.ads.total = adsSeen.size;
  const why = new Map<number, Miss | 'error'>();
  const { articles, reads, views } = readAll((index, w) => why.set(index, w));
  const viewOf = new Map(views.map((v) => [v.card.article, v]));
  const screen = innerHeight;
  const seen: { article: HTMLElement; index: number; status: string; failed: boolean; view: CardView | undefined; onScreen: boolean }[] = [];
  articles.forEach((article, i) => {
    const index = ++report.articles;
    if (article.matches(SEL.cardMark)) report.marked++;
    if (article.querySelector(SEL.card)) report.nested++;
    if (hiddenAds.has(article)) {
      report.ads.hidden++;
      return;
    }
    const ad = adVerdict(article);
    if (ad === 'ad') report.ads.shown++;
    else if (ad !== 'post') report.ads[ad]++;
    const rect = article.getBoundingClientRect();
    const onScreen = rect.bottom > 0 && rect.top < screen;
    const view = reads[i] ? viewOf.get(article) : undefined;
    if (!view) {
      const miss = why.get(i) ?? 'anchor';
      report.missing[miss]++;
      seen.push({ article, index, status: `读不出骨架（${miss === 'error' ? '读的时候出错' : miss === 'author' ? '认不出作者' : '找不到放徽章的位置'}）`, failed: true, view, onScreen });
      return;
    }
    const card = view.card;
    report.read++;
    report.author[card.via.author]++;
    report.anchor[card.via.anchor]++;
    kinds[view.verdict.kind]++;
    if (view.verdict.repost && view.verdict.kind !== 'standalone') report.dual[view.verdict.kind]++;
    const quotedKind = view.verdict.quote ? X_QUOTED_KINDS.find((k) => k === view.verdict.kind) : undefined;
    if (quotedKind) report.quoted[quotedKind]++;
    const g = view.signals;
    // 看图层打开时，底下那一页的卡片不算在帖子页的明细里
    if (report.post && page?.kind === 'post' && view.post === page.id) {
      if (g.place === 'focal') report.post.focal = true;
      if (g.place === 'reply') report.post.replies++;
      if (xRepliesToFocal(g)) report.post.direct[g.aboveAuthor ?? 'unknown']++;
    }
    if (g.connectorAbove === null) {
      report.noAvatar++;
      report.connectors.doubt[g.connectorDoubt || 'avatar']++;
    }
    if (!card.text) report.noText++;
    if (g.repostContext) report.signals.repost++;
    if (g.replyRow) report.signals.reply++;
    if (g.quoteCard) report.signals.quote++;
    if (g.connectorAbove) report.signals.above++;
    if (g.connectorBelow) report.signals.below++;
    if (g.strayContext) report.signals.stray++;
    if (view.adjacentToPrev) report.connectors.adjacent++;
    if (g.borrowedAbove) report.connectors.borrowedAbove++;
    if (g.borrowedBelow) report.connectors.borrowedBelow++;
    if (g.connectorAbove) report.connectors[g.connectorBelow ? 'both' : 'up'][g.aboveAuthor ?? 'unknown']++;
    for (const d of view.drawn) report.connectors.drawn[d]++;
    seen.push({ article, index, status: `读出来了，判为${xBadges(view.verdict)
        .map((b) => `「${b.label}」`)
        .join('')}（${view.verdict.basis.join('；')}）`, failed: false, view, onScreen });
  });
  report.badges = document.querySelectorAll(`[${ATTR}="${HOST}"]`).length;
  // 结构摘要：先给读不出来的一张；再挑"长得不一样"的——每次挑带着还没给过的特征最多的那张（一样多时先给屏幕上看得见的）；
  // 再把屏幕上看得见的按顺序补上（标错的那几张多半就在你眼前，而且要连着上下两张一起看）；还有名额就按样子不同的补上
  const shaped = seen.map((c) => ({ ...c, ...shapeOf(c.article, c.view) }));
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
  while (picked.length < X_CONTEXT.diagSamples - X_CONTEXT.diagScreenSamples) {
    const best = shaped.filter((c) => !picked.includes(c) && fresh(c) > 0).sort((x, y) => fresh(y) - fresh(x) || Number(y.onScreen) - Number(x.onScreen) || x.index - y.index)[0];
    if (!best) break;
    take(best);
  }
  for (const c of shaped) if (c.onScreen && !picked.includes(c)) take(c);
  for (const c of shaped) if (!keys.has(`${c.failed}/${c.key}`)) take(c);
  report.sample = picked
    .map((c) => {
      const head = `── 第 ${c.index} 张：${c.status}。${c.note}${c.onScreen ? '' : '（这一张不在屏幕上）'}`;
      return `${head}\n${c.view ? `${geometryNote(c.view)}\n` : ''}${skeleton(c.article, { n: X_CONTEXT.diagSampleNodes }, '', undefined, c.view?.geo.avatar)}${c.view ? outerSkeleton(c.view) : ''}`;
    })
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

/** 我们自己的东西，和主帖里装着的回复框（你在里面打字时不用一遍遍重看） */
const ours = (n: Node): boolean => {
  const e = n instanceof Element ? n : n.parentElement;
  return !!e && !!e.closest(`[${ATTR}], ${SEL.composer}`);
};

const observer = new MutationObserver((records) => {
  let relevant = false;
  for (const r of records) {
    if (ours(r.target) || (r.type === 'childList' && [...r.addedNodes, ...r.removedNodes].every(ours))) continue;
    relevant = true;
    // 卡片里面动了（DOM、class、style、链接、文字）：这一张重读。卡片外面动了（包装层、两张之间）：不用记——卡片外面的连接线和相邻关系每一轮都重新对
    const article = topCard(r.target instanceof Element ? r.target : r.target.parentElement);
    if (article) dirty.add(article);
  }
  if (!relevant) return;
  hover.sync();
  syncAds();
  schedule();
});

function teardown(): void {
  if (dead) return;
  dead = true;
  observer.disconnect();
  clearTimeout(settle);
  forgetPeeks();
  hover.reset();
  syncAds();
  try {
    removeAll();
  } catch {
    // 页面正在卸载
  }
}

function applySettings(raw: unknown): void {
  const x = (raw as { xContext?: Partial<XContextSettings> } | undefined)?.xContext;
  settings = { ...DEFAULT_SETTINGS.xContext, ...(x && typeof x === 'object' ? x : {}) };
  settings.translateTo = sanitizeXTranslateTo(settings.translateTo);
  settings.translateDelayMs = sanitizeXTranslateDelay(settings.translateDelayMs);
  if (!settings.enabled || !settings.replyPreview) forgetPeeks();
  settingsReady = true;
  hover.reset();
  syncAds();
  schedule(0);
}

void chrome.storage.local
  .get('settings')
  .then((r) => applySettings(r.settings))
  .catch(() => undefined);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || dead) return;
  if (changes.settings) applySettings(changes.settings.newValue);
  // 悬停翻译的术语表变了（DECISIONS §135）：只看是第几版，内容不读——套术语是后台做的
  if (changes.xGlossary) hover.glossaryChanged((changes.xGlossary.newValue as { rev?: unknown } | undefined)?.rev);
});
// 时间线往下滚出新卡片、切换"为你推荐 / 正在关注"、站内跳转（X 不重新加载页面）：都重新看一遍
// 不只看增删元素：连接线可能是换一个 class、改一下 style 才画出来的；X 复用同一个元素装另一条帖子时只改链接和文字
observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'href'] });
window.addEventListener('popstate', () => schedule());
window.addEventListener('resize', () => schedule());
// 页面一滚，预览就和徽章对不上了：收起来（滚动本身只是看，不拦）
window.addEventListener('scroll', () => peeking && closePeek(), { capture: true, passive: true });
schedule();
