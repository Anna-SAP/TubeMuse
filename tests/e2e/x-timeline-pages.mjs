// @ts-check
// e2e 用的仿 X 首页时间线（「X 上下文解读」，DECISIONS §118）。由 mock 服务在 /xpage/home?tl=ctx 提供（不带 ?tl=ctx 的 /xpage/home
// 是片段录制用的那一页，见 x-pages.mjs）。结构照 x.com/home 的写法（2026-11-10 实测的卡片骨架 + 公开可见的 data-testid）：
// - 时间线的每一格是 [data-testid="cellInnerDiv"]，里面一张 <article data-testid="tweet">；"显示更多回复"也占一格，但没有 article；
// - 卡片顶上一行：转帖时是 <a href="/转发者"><span data-testid="socialContext">…已转帖</span></a>；接在上一条下面时，头像正上方有一小段连接线；
// - 下面一行分两栏：左边头像（[data-testid="Tweet-User-Avatar"]），下面还连着帖子时头像下方有一条连接线（空的 div，2 像素宽，有底色）；
//   右边是作者栏（[data-testid="User-Name"]）、"回复 @某某"那一行、正文（[data-testid="tweetText"]）、内嵌的引用卡片
//   （div[role="link"]，自己有 User-Name 和 tweetText，名字不是链接）、操作栏（[role="group"]）；
// - 没有连接线的卡片，头像上方那个位置也有一个空 div，只是没有底色（用来确认不会把它当成连接线）。
// 真实的、登录后的 x.com 开发时没法实测：类名一概不用，只用 data-testid / role / 链接和几何位置。
// 页面记下落在 X 自己元素上的点击（__nativeClicks）和"点卡片打开帖子"的次数（__opened），用来确认 TubeMuse 不点 X 的任何东西、
// 点「解读」也不会打开帖子；__scrolls 记页面被滚动的次数。

export const X_TL_PATH = '/xpage/home?tl=ctx';
/** X 改了标记之后的时间线（卡片、作者栏、操作栏各换一种写法）：核对备用认法和「检查 X 页面」 */
export const X_TL_ALT_PATH = '/xpage/home?tl=alt';

/** @typedef {{ id: string; el: string; user: string; name: string; text?: string; html?: string; reposter?: { user: string; name: string }; replyTo?: string[]; quote?: { user: string; name: string; text: string }; above?: boolean; below?: boolean; showMore?: boolean; media?: boolean; ad?: boolean; noAvatar?: boolean; broken?: boolean; noMark?: boolean; altUserName?: boolean; noGroup?: boolean; plainBar?: boolean; altQuote?: boolean; splitBar?: boolean }} Card */

/** 时间线上的卡片，按页面顺序。el 是 <article> 的 id */
export const X_TL = {
  standalone: { id: '2130000000000000001', el: 'c-standalone', user: 'jxnlco', name: 'jason', text: 'Next year is the last year progress is measured in years.\n\nI don’t think anyone can see beyond the event horizon' },
  quote: {
    id: '2130000000000000002',
    el: 'c-quote',
    user: 'ai_for_success',
    name: 'AshutoshShrivastava',
    text: 'The company itself isn’t aligned. How the heck are you going to align the model?',
    quote: { user: 'ExampleLab', name: 'Example Lab', text: 'We’re publishing technical overviews of how we train our models to be aligned.' },
  },
  reply: { id: '2130000000000000003', el: 'c-reply', user: 'replier', name: '回复的人', text: '这个说法不对，数据是去年的。', replyTo: ['someone', 'another_one'], showMore: true },
  repost: { id: '2130000000000000004', el: 'c-repost', user: 'original_author', name: '原作者', text: '被转发的原帖正文。', reposter: { user: 'the_reposter', name: '转发的人' } },
  t1: { id: '2130000000000000011', el: 'c-t1', user: 'threader', name: '写串的人', text: '串帖第一条：先说结论。', below: true },
  t2: { id: '2130000000000000012', el: 'c-t2', user: 'threader', name: '写串的人', text: '串帖第二条：这是中间的论证。', above: true, below: true },
  t3: { id: '2130000000000000013', el: 'c-t3', user: 'threader', name: '写串的人', text: '串帖第三条：最后是例子。', above: true },
  convRoot: { id: '2130000000000000021', el: 'c-conv-root', user: 'asker', name: '提问的人', text: '有人试过新出的那个模型吗？', below: true },
  convReply: { id: '2130000000000000022', el: 'c-conv-reply', user: 'answerer', name: '回答的人', text: '试过，写代码很强。', above: true },
  gapReply: { id: '2130000000000000031', el: 'c-gap-reply', user: 'late_replier', name: '后来的人', text: '同意楼上。', above: true },
  media: { id: '2130000000000000041', el: 'c-media', user: 'photo_poster', name: '发图的人', media: true },
  bad: { id: '2130000000000000045', el: 'c-bad', user: 'tricky', name: '难解读的', text: '大模型对这条会给出不完整的回答。' },
  ad: { id: '', el: 'c-ad', user: 'XBusiness', name: 'Business', text: '广告的正文', ad: true },
  noAvatar: { id: '2130000000000000051', el: 'c-noavatar', user: 'odd_layout', name: '结构不全', text: '这张卡片没有头像。', noAvatar: true },
  broken: { id: '2130000000000000061', el: 'c-broken', user: 'changed_dom', name: '选择器失效', text: '这张卡片的作者栏换了写法。', broken: true },
};
/**
 * X 改了标记之后的卡片（DECISIONS §120）。el 是 <article> 的 id：
 * - noMark：<article> 不带 data-testid="tweet"；
 * - altUserName：作者栏换了标记（作者靠帖子链接认）；
 * - noGroup：操作栏不再是 role="group"（靠回复 / 转帖 / 喜欢按钮认）；
 * - plainBar：操作栏既不是 role="group"，按钮也换了标记（徽章放在卡片内容那一栏的末尾）；
 * - altQuote：引用卡片里的作者栏也换了标记（靠正文和不带链接的时间认）；
 * - splitBar：操作栏不是 role="group"，里面还分成左右两簇（认到的按钮都在左边那一簇里：要往外取到整排）。
 */
export const X_TL_ALT = {
  noMark: { id: '2130000000000000101', el: 'a-nomark', user: 'plain_article', name: '没有卡片标记', text: '这张卡片的 article 上没有 data-testid。', noMark: true },
  altUserName: { id: '2130000000000000102', el: 'a-username', user: 'renamed_bar', name: '作者栏改了', text: '作者栏换了标记，作者靠帖子链接认。', altUserName: true, replyTo: ['reply_target'] },
  noGroup: { id: '2130000000000000103', el: 'a-nogroup', user: 'no_group', name: '操作栏改了', text: '操作栏不再是 role=group。', noGroup: true },
  plainBar: { id: '2130000000000000104', el: 'a-plainbar', user: 'plain_bar', name: '按钮也改了', text: '操作栏和按钮的标记都换了。', plainBar: true, above: true, below: true },
  everything: {
    id: '2130000000000000105',
    el: 'a-everything',
    user: 'all_changed',
    name: '全都改了',
    text: '卡片、作者栏、操作栏、引用卡片的标记全换了。',
    noMark: true,
    altUserName: true,
    plainBar: true,
    altQuote: true,
    quote: { user: 'quoted_alt', name: '被引用的', text: '被引用的原帖正文。' },
  },
  splitBar: { id: '2130000000000000108', el: 'a-splitbar', user: 'split_bar', name: '操作栏分两簇', text: '操作栏里分成左右两簇。', noGroup: true, splitBar: true },
  // 认不出作者：作者栏换了标记，又没有帖子链接
  ghost: { id: '2130000000000000106', el: 'a-ghost', user: 'no_author', name: '认不出作者', text: '没有作者栏标记，也没有帖子链接。', broken: true },
  // 找不到放徽章的位置：操作栏认不出，头像也没有
  lost: { id: '2130000000000000107', el: 'a-lost', user: 'no_anchor', name: '没地方放', text: '操作栏认不出，头像也没有。', plainBar: true, noAvatar: true },
};

/** 时间线往下滚时新加载出来的一张（window.__appendCard()） */
export const X_TL_APPENDED = { id: '2130000000000000071', el: 'c-appended', user: 'new_poster', name: '新刷出来的', text: '刚加载出来的帖子。', quote: { user: 'quoted_two', name: '另一个被引用的', text: '第二条被引用的原帖。' } };

const esc = (/** @type {string} */ s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const LINE = 'width: 2px; background: rgb(207, 217, 222)';

/** @param {Card} c */
function card(c) {
  const userName = c.broken
    ? `<div data-testid="UserName-v2"><a href="/xpage/${c.user}" role="link"><span>${esc(c.name)}</span></a></div>`
    : `<div data-testid="${c.altUserName ? 'UserName-v2' : 'User-Name'}"><div><a href="/xpage/${c.user}" role="link"><span><span>${esc(c.name)}</span></span></a></div>` +
      `<div><a href="/xpage/${c.user}" role="link" tabindex="-1"><span>@${c.user}</span></a>` +
      (c.ad ? '' : `<span> · </span><a href="/xpage/${c.user}/status/${c.id}" role="link"><time datetime="2026-12-21T04:05:00.000Z">4小时</time></a>`) +
      `</div></div>`;
  const top =
    `<div class="top">` +
    // 头像正上方：接在上一条下面时是一小段连接线；否则同一个位置有个没有底色的空 div
    `<div class="top-left"><div style="${c.above ? LINE : 'width: 2px'}; height: 8px"></div></div>` +
    (c.reposter ? `<a href="/xpage/${c.reposter.user}" role="link" dir="ltr"><span data-testid="socialContext"><span><span>${esc(c.reposter.name)}</span></span> 已转帖</span></a>` : '') +
    `</div>`;
  const avatar = c.noAvatar ? `<div class="pic"></div>` : `<div data-testid="Tweet-User-Avatar" class="pic"><a href="/xpage/${c.user}" role="link" aria-hidden="true" tabindex="-1"></a></div>`;
  const replyRow = c.replyTo ? `<div class="reply-row">回复 ${c.replyTo.map((u) => `<div style="display: inline"><a href="/xpage/${u}" role="link"><span>@${u}</span></a></div>`).join(' ')}</div>` : '';
  const text = c.text
    ? `<div data-testid="tweetText" lang="zh">${c.text
        .split('\n')
        .map((l) => `<span>${esc(l)}</span>`)
        .join('<br>')}<img alt="🙂" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="14" height="14"> <a href="/xpage/mentioned_user" role="link">@mentioned_user</a></div>`
    : '';
  const showMore = c.showMore ? `<button data-testid="tweet-text-show-more-link" type="button">显示更多</button>` : '';
  const media = c.media ? `<div data-testid="tweetPhoto"><img alt="图像" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="200" height="120"></div>` : '';
  const quote = c.quote
    ? `<div role="link" tabindex="0" class="quote"><div data-testid="${c.altQuote ? 'UserName-v2' : 'User-Name'}"><div data-testid="Tweet-User-Avatar" class="mini"></div><span><span>${esc(c.quote.name)}</span></span><span>@${c.quote.user}</span><span>·</span><time datetime="2026-12-21T03:05:00.000Z">1小时</time></div>` +
      `<div data-testid="tweetText"><span>${esc(c.quote.text)}</span></div></div>`
    : '';
  const actions =
    `<div ${c.noGroup || c.plainBar ? '' : 'role="group" '}aria-label="3 回复、30 喜欢" class="actions">${c.splitBar ? '<div class="cluster">' : ''}<button data-testid="${c.plainBar ? 'act-reply' : 'reply'}" type="button">回复 3</button><button data-testid="${c.plainBar ? 'act-repost' : 'retweet'}" type="button">转帖</button>` +
    `<button data-testid="${c.plainBar ? 'act-like' : 'like'}" type="button">喜欢 30</button>${c.splitBar ? '</div><div class="cluster">' : ''}<button data-testid="${c.plainBar || c.splitBar ? 'act-save' : 'bookmark'}" type="button">书签</button>` +
    (c.ad ? `<a href="/xpage/${c.user}/status/2095224761861206505/analytics" role="link">701万</a>` : '') +
    `${c.splitBar ? '</div>' : ''}</div>`;
  return (
    `<div data-testid="cellInnerDiv"><div><div><article ${c.noMark ? '' : 'data-testid="tweet" '}id="${c.el}" tabindex="0" role="article"><div class="inner">${top}` +
    `<div class="main"><div class="left">${avatar}${c.below ? `<div style="${LINE}; flex-grow: 1"></div>` : ''}</div>` +
    `<div class="right"><div class="header">${userName}<button data-testid="caret" type="button">⋯</button></div>${replyRow}${text}${showMore}${media}${quote}${actions}</div>` +
    `</div></div></article></div></div></div>`
  );
}

/** "显示更多回复"：占时间线的一格，没有 article（它前后的两张卡片不算紧挨着） */
const GAP = `<div data-testid="cellInnerDiv"><div><a href="/xpage/asker/status/2130000000000000021" role="link" id="show-more-replies">显示更多回复</a></div></div>`;

const STYLE = `
body { margin: 0; font-family: system-ui, sans-serif; font-size: 15px; background: rgb(255, 255, 255); }
body.dark { background: rgb(0, 0, 0); color: rgb(231, 233, 234); }
#timeline { width: 600px; }
article { display: block; padding: 0 16px; border-bottom: 1px solid rgb(239, 243, 244); cursor: pointer; }
.top { display: flex; align-items: flex-end; min-height: 12px; }
.top-left { width: 40px; margin-right: 8px; display: flex; justify-content: center; flex: none; }
.main { display: flex; }
.left { width: 40px; margin-right: 8px; display: flex; flex-direction: column; align-items: center; flex: none; }
.pic { width: 40px; height: 40px; border-radius: 50%; background: #ccd; flex: none; }
.mini { display: inline-block; width: 20px; height: 20px; border-radius: 50%; background: #ccd; }
.right { flex: 1; min-width: 0; padding-bottom: 12px; }
.header { display: flex; justify-content: space-between; }
.quote { border: 1px solid rgb(207, 217, 222); border-radius: 16px; padding: 12px; margin-top: 12px; }
.actions { display: flex; justify-content: space-between; margin-top: 12px; }
.cluster { display: flex; gap: 24px; }
`;

const SCRIPT = `
window.__nativeClicks = 0; window.__opened = 0; window.__scrolls = 0; window.__logs = 0;
// 落在 X 自己元素上的点击（TubeMuse 自己那一块里的不算：它的按钮本来就是给你点的）
document.addEventListener('click', (e) => { if (!(e.target instanceof Element && e.target.closest('[data-tubemuse]'))) window.__nativeClicks++; }, true);
// X 的行为：点卡片的任何地方都会打开帖子（事件冒泡到卡片上）
document.addEventListener('click', (e) => { if (e.target instanceof Element && e.target.closest('article')) window.__opened++; });
window.addEventListener('scroll', () => window.__scrolls++, true);
for (const k of ['log', 'info', 'warn', 'error', 'debug']) { const orig = console[k]; console[k] = (...a) => { window.__logs++; orig.apply(console, a); }; }
// X 的键盘快捷键（"l" = 喜欢）：按键冒泡到 document 才触发
window.__shortcuts = 0; document.addEventListener('keydown', () => window.__shortcuts++);
window.__appendCard = () => document.getElementById('timeline').insertAdjacentHTML('beforeend', ${JSON.stringify(card(X_TL_APPENDED))});
// 时间线是虚拟滚动的：滚出去的卡片从 DOM 里拿掉，滚回来时是重新建的元素
window.__recycle = (id) => { const cell = document.getElementById(id).closest('[data-testid="cellInnerDiv"]'); const next = cell.nextSibling; const html = cell.outerHTML; cell.remove();
  const box = document.createElement('div'); box.innerHTML = html; const fresh = box.firstElementChild; fresh.querySelectorAll('[data-tubemuse]').forEach((x) => x.remove()); document.getElementById('timeline').insertBefore(fresh, next); };
`;

/** @param {string} [variant] 'alt' = X 改了标记之后的时间线 */
export function xTimelinePage(variant) {
  const t = X_TL;
  const cells =
    variant === 'alt'
      ? Object.values(X_TL_ALT).map(card).join('')
      : [t.standalone, t.quote, t.reply, t.repost, t.t1, t.t2, t.t3, t.convRoot, t.convReply].map(card).join('') + GAP + [t.gapReply, t.media, t.bad, t.ad, t.noAvatar, t.broken].map(card).join('');
  return (
    `<!doctype html><html><head><meta charset="utf-8"><title>主页 / X</title><style>${STYLE}</style></head>` +
    `<body><div id="app"><div aria-label="时间线：你的主页时间线"><div id="timeline" style="position: relative">${cells}</div></div></div><script>${SCRIPT}</script></body></html>`
  );
}

/**
 * 假大模型对"X 帖子解读"的回答：把收到的输入里有什么照实写进三行，e2e 据此核对发出去的内容。
 * 正文里带着"不完整的回答"时少给一行（核对界面照实说没解读成）。
 * @param {string} user
 */
export function xContextAnswer(user) {
  const d = JSON.parse(user.slice(user.indexOf('\n') + 1));
  if (String(d.post?.text ?? '').includes('不完整的回答')) return { respondingTo: '只有这一行', background: '', stance: '' };
  const parent = typeof d.replyTo === 'object' ? (typeof d.replyTo.post === 'object' ? ` ${d.replyTo.post.author}：${d.replyTo.post.text}` : String(d.replyTo.post).startsWith('同一作者') ? '（自己的上一条）' : '（缺少原帖，仅按这一条判断）') : '';
  const respondingTo = typeof d.quote === 'object' ? `在回应 ${d.quote.author} 的帖子：${d.quote.text}` : typeof d.replyTo === 'object' ? `在回应 ${(d.replyTo.handles ?? []).join(' ')}${parent}` : '看不出在回应什么';
  const thread = typeof d.thread === 'object' ? `串帖上文 ${d.thread.before.length} 条、下文 ${d.thread.after.length} 条` : '没有相邻的帖子';
  return { respondingTo, background: `类型是${d.type}；${thread}`, stance: `${d.post.author}${d.repostedBy ? `（由 ${d.repostedBy} 转发）` : ''}持质疑态度` };
}
