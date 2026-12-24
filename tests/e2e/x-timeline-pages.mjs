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
/** 2026-12-22 用户从真实页面发回的那种结构（DECISIONS §121）：卡片不带任何 data-testid，也没有 <time> */
export const X_TL_BARE_PATH = '/xpage/home?tl=bare';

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
  // 认不出作者：作者栏换了标记，又没有帖子链接
  ghost: { id: '2130000000000000106', el: 'a-ghost', user: 'no_author', name: '认不出作者', text: '没有作者栏标记，也没有帖子链接。', broken: true },
  // （排在这儿：plainBar 的头像下方有连接线，紧挨着它的下一张会被当成接在它下面的回复——中间隔一张读不出来的，后面那张就不借这条线）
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
  const avatar = c.noAvatar ? '' : `<div data-testid="Tweet-User-Avatar" class="pic"><a href="/xpage/${c.user}" role="link" aria-hidden="true" tabindex="-1"></a></div>`;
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


/**
 * 真实页面的结构（2026-12-22，用户用「检查 X 页面」发回的一张卡片的结构摘要，DECISIONS §121）：<article role="none">，里面
 * 没有任何 data-testid、没有 <time>；左边一栏是一个 40×40 的空方块（头像），右边一栏依次是：作者栏和正文那一块、图片那一块、
 * 操作栏（[role="group"]，里面是没有标记的 <button>）。作者栏里：指向主页、只有图的链接；名字（主页链接里的 div[dir]）；
 * 认证标记；@用户名（主页链接）；发布时间是一个直接写着文字的帖子链接。正文是 div[dir][lang]。
 * plain / photo 两张照那份摘要原样写。别的几张是按同一套写法推出来的——转发提示行、回复对象行、引用卡片、连接线在真实页面上
 * 长什么样还没见过，这里核对的是"按结构认"的那几条规则本身：
 * - repost：作者栏上面一行，一个带文字的、指向转发者主页的链接；selfRepost：转发的是自己的帖子，那一行在整张卡片的最上面；
 * - reply：作者栏和正文之间一行，里面是"@用户名"的主页链接；
 * - quoteAnchor：引用卡片是一个指向原帖的链接，包着原帖的作者和正文；quoteRole：是 div[role="link"]；
 *   quotePlain：只是一个块，里面有第二个带 lang 的正文；quoteNoText（as: 'timeLink'）：这条自己没有正文（只有图），引用卡片里的发布时间是指向原帖的链接；
 * - t1 / t2 / t3：头像那一栏里，头像上方 / 下方有一条有底色的细线；
 * - emojiName：名字全是表情（X 把表情画成图片，名字那个链接里没有文字）；
 * - stray：作者栏上面有一行文字，但不带主页链接（认不出是什么提示）→ 未知；
 * - promoted：没有帖子链接（广告）→ 认不出作者，没有徽章。
 */
/** @typedef {{ id: string; el: string; user: string; name: string; text?: string; photo?: boolean; emojiName?: boolean; reposter?: { user: string; name: string }; ctxOnTop?: boolean; nested?: boolean; ctxNoLink?: boolean; noLang?: boolean; stray?: boolean; replyTo?: string[]; quote?: { id: string; user: string; name: string; text: string; as: string }; above?: boolean; below?: boolean; draw?: string; noAvatar?: boolean; late?: boolean }} BareCard */
export const X_TL_BARE = {
  plain: { id: '2130000000000000201', el: 'b-plain', user: 'deredleritt3r', name: 'prinz', text: 'Opus 5.6 is a later version of "Model 6", as described in recent disclosures.' },
  photo: { id: '2130000000000000202', el: 'b-photo', user: 'photo_only', name: '只发图的', photo: true },
  repost: { id: '2130000000000000203', el: 'b-repost', user: 'bare_original', name: '原帖作者', text: '被转发的原帖。', reposter: { user: 'bare_reposter', name: '转发者' } },
  selfRepost: { id: '2130000000000000204', el: 'b-selfrepost', user: 'self_boost', name: '转自己的', text: '把自己的旧帖又转了一遍。', reposter: { user: 'self_boost', name: '转自己的' }, ctxOnTop: true },
  reply: { id: '2130000000000000205', el: 'b-reply', user: 'bare_replier', name: '回复者', text: '不同意这个结论。', replyTo: ['bare_target'] },
  quoteAnchor: { id: '2130000000000000206', el: 'b-quote-anchor', user: 'quoter_a', name: '引用者甲', text: '这个说法值得再想想。', quote: { id: '2130000000000000306', user: 'quoted_a', name: '被引用甲', text: '原帖甲的正文。', as: 'anchor' } },
  quoteRole: { id: '2130000000000000207', el: 'b-quote-role', user: 'quoter_b', name: '引用者乙', text: '补充一个背景。', quote: { id: '2130000000000000307', user: 'quoted_b', name: '被引用乙', text: '原帖乙的正文。', as: 'role' } },
  quotePlain: { id: '2130000000000000208', el: 'b-quote-plain', user: 'quoter_c', name: '引用者丙', text: '同意。', quote: { id: '2130000000000000308', user: 'quoted_c', name: '被引用丙', text: '原帖丙的正文。', as: 'plain' } },
  quoteNoText: { id: '2130000000000000209', el: 'b-quote-notext', user: 'quoter_d', name: '引用者丁', photo: true, quote: { id: '2130000000000000309', user: 'quoted_d', name: '被引用丁', text: '原帖丁的正文。', as: 'timeLink' } },
  t1: { id: '2130000000000000211', el: 'b-t1', user: 'bare_threader', name: '写串的', text: '第一条：结论。', below: true },
  t2: { id: '2130000000000000212', el: 'b-t2', user: 'bare_threader', name: '写串的', text: '第二条：论证。', above: true, below: true },
  t3: { id: '2130000000000000213', el: 'b-t3', user: 'bare_threader', name: '写串的', text: '第三条：例子。', above: true },
  emojiName: { id: '2130000000000000215', el: 'b-emoji-name', user: 'emoji_name', name: '🔥', text: '名字全是表情的人发的帖子。', emojiName: true },
  stray: { id: '2130000000000000221', el: 'b-stray', user: 'pinned_one', name: '顶上有一行字', text: '这张卡片的作者栏上面有一行认不出的提示。', stray: true },
  promoted: { id: '', el: 'b-promoted', user: 'bare_ad', name: '广告主', text: '广告的正文。' },
};

/**
 * 分组对话（2026-12-22 用户在真实页面上看到的误判，DECISIONS §122）：父帖在上、回复紧挨在下，两张的头像之间有一条竖连接线，
 * 回复那张没有"回复 @某某"那一行，它自己的 <article> 里也没有线。结构同 X_TL_BARE（不带任何标记）。每一对的上面那张是父帖，
 * draw = 父帖头像下方那条线是怎么画的（都只画在父帖这一边；回复那张一律什么都不画，靠相邻的父帖对出来）：
 * - 不写：父帖 <article> 里一个有底色的空细块（原来就认得的那种）；
 * - pseudo：头像栏的 ::after（绝对定位）；pseudoFlow：头像下方一个窄块的 ::after（跟着排版）；
 * - border：头像下方一个块的左边线；gradient：头像栏那么宽的块上的渐变背景；filled：细块里面还有东西（不是空的）；
 * - span：一条从头像后面穿过去的整线（头像栏的 ::before，上下都露出来）——中间那张；
 * - wrapper：画在 <article> 外面、这一格的包装层上（绝对定位的块）；gap：画在两张卡片之间一个单独的空块里；
 * - late：一开始没有线，window.__drawLate() 之后才画出来（画在 <article> 外面，不动 <article> 里的 DOM）；
 * - svg：一条用 <svg> 画的线（认不出是不是连接线）→ 父帖下方看不出来 → 紧挨着的下一张标「未知」，不标「独立帖」；
 * - svgAbove：头像上方有一条用 <svg> 画的线 → 这一张自己标「未知」；
 * - up 那一对：线只画在回复的头像上方（above），父帖这边什么都没画 → 父帖的下方靠回复对出来。
 * 另外：
 * - soloA / soloB：两张紧挨着的普通独立帖（没有线）→ 都还是「独立帖」，不因为挨着就变成别的；
 * - thr1 / thr2 / thr3：同一作者的串帖，线只画在每张的头像下方（上方都没画）→ 独立帖 / 串帖中段 / 回复；
 * - far：父帖有线，但下一张隔着"显示更多回复"→ 不算紧挨着，下一张不借这条线；
 * - noFace：父帖没有头像（看不出有没有往下连的线）→ 紧挨着的下一张标「未知」；
 * - talkRoot / talkMiddle / talkLast：对话组（2026-12-24 用户在真实页面上看到的误判，DECISIONS §130）：一条引用帖，下面别人的回复，再下面楼主的回复；
 *   中间那条上下都有线，上面是别人发的 → 「回复」，不是「串帖中段」；
 * - mixRoot / mixOwn1 / mixOwn2 / mixLast：别人的帖子 → 我回复它 → 我自己又续一条 → 别人回复我：续的第一条（上面是别人）→ 「回复」，
 *   第二条（上面是自己）→ 「串帖中段」；
 * - kol1 / kol2 / kol3：同一作者的三条自串帖，每条各引用别人一条（2026-12-24 用户在真实页面上看到的，DECISIONS §132）→「引用」「串帖中段」「引用」、
 *   「串帖续帖」「引用」；
 * - hidOwn1 / hidOwn2：同一作者的两条，前面隔着"显示更多回复"：第一条上下都有线、但上面那条不在页面上，认不出是谁发的 → 「回复」；
 * - ring：头像外面套着一圈渐变色的边（比头像上下各大出 3 像素）、头像角上有个小圆点 → 都不是连接线，仍是「独立帖」。
 */
export const X_TL_CONV_PATH = '/xpage/home?tl=conv';
const conv = (/** @type {number} */ n, /** @type {string} */ key, /** @type {string} */ role, /** @type {Partial<BareCard>} */ more = {}) => ({
  id: `21300000000000004${String(n).padStart(2, '0')}`,
  el: `v-${key}`,
  user: `conv_u${n}`,
  name: `${role}${n}`,
  text: `${role}的正文 ${n}。`,
  ...more,
});
export const X_TL_CONV = {
  // 截图里的那一对：Jaysen 的帖子，下面紧挨着 Tibo 的回复
  parent: conv(1, 'parent', '父帖', { below: true }),
  reply: conv(2, 'reply', '回复'),
  soloA: conv(3, 'solo-a', '独立'),
  soloB: conv(4, 'solo-b', '独立'),
  pseudoParent: conv(5, 'pseudo-parent', '父帖', { draw: 'pseudo' }),
  pseudoReply: conv(6, 'pseudo-reply', '回复'),
  flowParent: conv(7, 'flow-parent', '父帖', { draw: 'pseudoFlow' }),
  flowReply: conv(8, 'flow-reply', '回复'),
  borderParent: conv(9, 'border-parent', '父帖', { draw: 'border' }),
  borderReply: conv(10, 'border-reply', '回复'),
  gradientParent: conv(11, 'gradient-parent', '父帖', { draw: 'gradient' }),
  gradientReply: conv(12, 'gradient-reply', '回复'),
  filledParent: conv(13, 'filled-parent', '父帖', { draw: 'filled' }),
  filledReply: conv(14, 'filled-reply', '回复'),
  spanTop: conv(15, 'span-top', '父帖', { below: true }),
  spanMiddle: conv(16, 'span-middle', '中间', { draw: 'span' }),
  spanBottom: conv(17, 'span-bottom', '回复'),
  wrapperParent: conv(18, 'wrapper-parent', '父帖', { draw: 'wrapper' }),
  wrapperReply: conv(19, 'wrapper-reply', '回复'),
  gapParent: conv(20, 'gap-parent', '父帖', { draw: 'gap' }),
  gapReply: conv(21, 'gap-reply', '回复'),
  lateParent: conv(22, 'late-parent', '父帖', { draw: 'late' }),
  lateReply: conv(23, 'late-reply', '回复'),
  svgParent: conv(24, 'svg-parent', '父帖', { draw: 'svg' }),
  svgReply: conv(25, 'svg-reply', '回复'),
  svgAbove: conv(34, 'svg-above', '独立', { draw: 'svgAbove' }),
  upParent: conv(35, 'up-parent', '父帖'),
  upReply: conv(36, 'up-reply', '回复', { above: true }),
  thr1: { ...conv(26, 'thr1', '串帖', { below: true }), user: 'conv_threader' },
  thr2: { ...conv(27, 'thr2', '串帖', { below: true }), user: 'conv_threader' },
  thr3: { ...conv(28, 'thr3', '串帖'), user: 'conv_threader' },
  farParent: conv(29, 'far-parent', '父帖', { below: true }),
  farReply: conv(30, 'far-reply', '回复'),
  noFaceParent: conv(31, 'noface-parent', '父帖', { noAvatar: true }),
  noFaceReply: conv(32, 'noface-reply', '回复'),
  tail: conv(33, 'tail', '独立'),
  ring: conv(37, 'ring', '独立', { draw: 'ring' }),
  talkRoot: { ...conv(41, 'talk-root', '楼主', { below: true, quote: { id: '2130000000000000441', user: 'conv_u42', name: '被引用的人', text: '引用里的原帖正文。', as: 'plain' } }), user: 'conv_host' },
  talkMiddle: conv(42, 'talk-middle', '接话', { above: true, below: true }),
  talkLast: { ...conv(43, 'talk-last', '楼主', { above: true }), user: 'conv_host' },
  mixRoot: conv(44, 'mix-root', '父帖', { below: true }),
  mixOwn1: { ...conv(45, 'mix-own1', '续写', { above: true, below: true }), user: 'conv_own' },
  mixOwn2: { ...conv(46, 'mix-own2', '续写', { above: true, below: true }), user: 'conv_own' },
  mixLast: conv(47, 'mix-last', '回复', { above: true }),
  hidOwn1: { ...conv(48, 'hid-own1', '续写', { above: true, below: true }), user: 'conv_hidden' },
  hidOwn2: { ...conv(49, 'hid-own2', '续写', { above: true }), user: 'conv_hidden' },
  kol1: { ...conv(51, 'kol1', '自串', { below: true, quote: { id: '2130000000000000451', user: 'conv_qa', name: '被引用一', text: '第一条引用的原帖。', as: 'plain' } }), user: 'conv_kol' },
  kol2: { ...conv(52, 'kol2', '自串', { above: true, below: true, quote: { id: '2130000000000000452', user: 'conv_qb', name: '被引用二', text: '第二条引用的原帖。', as: 'plain' } }), user: 'conv_kol' },
  kol3: { ...conv(53, 'kol3', '自串', { above: true, quote: { id: '2130000000000000453', user: 'conv_qc', name: '被引用三', text: '第三条引用的原帖。', as: 'plain' } }), user: 'conv_kol' },
};
/** X 复用元素换帖子时换上去的那一条（window.__reuse） */
export const X_TL_CONV_REUSED = conv(40, 'reused', '换上来的');

/**
 * 真实页面上套着两层的卡片（2026-12-24 在登录后的 x.com/home 上看到的结构，DECISIONS §127；只照抄结构，文字、名字都是编的）：
 * - 转帖：外层 <article> 里先是一行（图标 + 指向转发者主页的链接，名字和"已转帖"是同一段文字），再是里层 <article>，帖子整个在里层；
 * - 引用：帖子在外层，被引用的那一条是 div[role="link"] 里的一个里层 <article>，前面有一个空的、指向原帖的链接；
 * - 转发一条引用：三层都有。回复对象行是作者栏下面单独一行"回复 @某某"；很短的正文不带 lang（noLang）。
 * 每张都要只有一块徽章。nameOnly：那一行没有主页链接（只有文字）；pinned：那一行不是转发提示 → 未知。
 */
export const X_TL_NESTED_PATH = '/xpage/home?tl=nested';
export const X_TL_NESTED = {
  plain: { id: '2130000000000000501', el: 'n-plain', user: 'nested_plain', name: '普通的', text: '一条普通的帖子。' },
  repost: { id: '2130000000000000502', el: 'n-repost', user: 'nested_author', name: '原帖作者', text: '被转发的独立帖。', nested: true, reposter: { user: 'nested_rt', name: '转发者甲' } },
  repostReply: { id: '2130000000000000503', el: 'n-repost-reply', user: 'nested_answerer', name: '回话的人', text: '会的。', nested: true, reposter: { user: 'nested_asker', name: '提问的人' }, replyTo: ['nested_asker'] },
  quote: { id: '2130000000000000504', el: 'n-quote', user: 'nested_quoter', name: '引用的人', text: '这个说法有意思。', quote: { id: '2130000000000000604', user: 'nested_quoted', name: '被引用的人', text: '里层的原帖正文。', as: 'article' } },
  repostQuote: { id: '2130000000000000505', el: 'n-repost-quote', user: 'nested_quoter2', name: '引用的人乙', text: '补充一句。', nested: true, reposter: { user: 'nested_rt2', name: '转发者乙' }, quote: { id: '2130000000000000605', user: 'nested_quoted2', name: '被引用的人乙', text: '里层的原帖正文乙。', as: 'article' } },
  nameOnly: { id: '2130000000000000506', el: 'n-name-only', user: 'nested_author3', name: '原帖作者丙', text: '提示行没有链接的转帖。', nested: true, ctxNoLink: true, reposter: { user: '', name: '转发者丙' } },
  pinned: { id: '2130000000000000507', el: 'n-pinned', user: 'nested_pinned', name: '认不出提示的', text: '外层那一行不是转发提示。', nested: true, stray: true },
  // 回复徽章的悬停预览（DECISIONS §128）：前两条用连接线连着（原帖就在页面上）；后面几条页面上只有"回复 @某某"，要去帖子页取
  peekRoot: { id: '2130000000000000508', el: 'n-peek-root', user: 'nested_root', name: '开头的人', text: '页面上就有的原帖。', below: true },
  peekLinked: { id: '2130000000000000509', el: 'n-peek-linked', user: 'nested_linked', name: '接话的人', text: '接在上面那条的下面。' },
  peekFar: { id: '2130000000000000510', el: 'n-peek-far', user: 'nested_far', name: '回复远处的人', text: '嗯。', noLang: true, replyTo: ['nested_origin'] },
  peekGone: { id: '2130000000000000511', el: 'n-peek-gone', user: 'nested_gone', name: '回复已删除的', text: '原帖没了的回复。', replyTo: ['nested_deleted'] },
  peekOdd: { id: '2130000000000000512', el: 'n-peek-odd', user: 'nested_odd', name: '会话认不出的', text: '帖子页换了写法的回复。', replyTo: ['nested_unknown'] },
  peekOff: { id: '2130000000000000513', el: 'n-peek-off', user: 'nested_off', name: '关掉之后的', text: '关掉预览之后再停上来的回复。', replyTo: ['nested_origin'] },
  // 三个徽章（DECISIONS §132）：转帖里面那一条是作者接着自己写的，又引用了别人
  tripRoot: { id: '2130000000000000514', el: 'n-trip-root', user: 'nested_trip', name: '写串又被转的', text: '串帖的上一条。', below: true },
  tripRepost: { id: '2130000000000000515', el: 'n-trip-repost', user: 'nested_trip', name: '写串又被转的', text: '接着写，又引用了别人。', nested: true, reposter: { user: 'nested_rt4', name: '转发者丁' }, above: true, quote: { id: '2130000000000000615', user: 'nested_quoted4', name: '被引用的人丁', text: '里层的原帖正文丁。', as: 'article' } },
};
/** 去帖子页取到的那条原帖：正文带着 HTML 写法的文字（核对只当文字显示）、超过 280 字、有图 */
export const X_PEEK_ORIGIN = { id: '2130000000000000499', user: 'nested_origin', name: '远处的原作者', text: `<b>不是粗体</b> & <img src=x onerror="window.__xss=1"> 原帖第一行。\n第二行。${'很长的正文'.repeat(60)}`, at: Date.UTC(2026, 11, 23, 4, 5) };

/**
 * 仿 X 的帖子页（/xpage/<用户>/status/<ID>）：照真实页面（2026-12-24 实测）把会话数据写在 <script> 里的 JSON 字符串中，
 * 只留了用得到的字段。别的帖子返回 undefined（交给片段录制那一页的 mock）。
 * @param {string} path
 * @param {string} origin
 */
export function xPeekStatusPage(path, origin) {
  const m = /^\/xpage\/(\w+)\/status\/(\d+)$/.exec(path);
  const N = X_TL_NESTED;
  const c = m && [N.peekLinked, N.peekFar, N.peekGone, N.peekOdd, N.peekOff, N.repostReply].find((x) => x.id === m[2] && x.user === m[1]);
  if (!c) return undefined;
  /** @type {(id: string, user: string, name: string, text: string, more?: Record<string, unknown>) => Record<string, unknown>} */
  const post = (id, user, name, text, more = {}) => ({
    __typename: 'Tweet',
    rest_id: id,
    core: { user_results: { result: { __typename: 'User', rest_id: '1', core: { name, screen_name: user } } } },
    details: { full_text: text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') },
    media_entities2: [],
    url_entities: [],
    ...more,
  });
  const o = X_PEEK_ORIGIN;
  const origPost = post(o.id, o.user, o.name, o.text, { media_entities2: [{ __typename: 'ApiMediaEntity', type: 'photo', media_url_https: `${origin}/xpage/media/peek.png` }] });
  const details = /** @type {Record<string, unknown>} */ (origPost.details);
  details.created_at_ms = o.at;
  const gone = c === N.peekGone;
  const self = post(c.id, c.user, c.name, c.text, { reply_to_results: gone ? { rest_id: '2130000000000000498', result: { __typename: 'TweetTombstone' } } : { rest_id: o.id } });
  const entries = [...(gone ? [] : [origPost]), self].map((result) => ({ content: { itemContent: { tweet_results: { rest_id: result.rest_id, result } } } }));
  const data = { data: { threaded_conversation_with_injections_v2: { instructions: [{ entries }] } } };
  const literal = JSON.stringify(JSON.stringify(data)).replace(/</g, '\\x3C');
  const script = c === N.peekOdd ? 'window.__NEW_FORMAT__ = [1, 2, 3];' : `($R => $R[1].next($R[2] = { kind: 1, data: ${literal} }))({});`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>X</title></head><body><main>帖子页</main><script>void 0 && ${script}</script></body></html>`;
}

const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
const ICON = '<svg role="img" aria-hidden="true" viewBox="0 0 24 24" width="18" height="18"></svg>';

const SVG_LINE = '<svg class="v-svg" viewBox="0 0 2 40" width="2" preserveAspectRatio="none"><path d="M1 0V40" stroke="rgb(207, 217, 222)"></path></svg>';

/** @param {BareCard} c */
function bareCard(c) {
  const ctx = c.nested && c.reposter ? `<div class="b-ctx"><span>${ICON}</span><div>${c.ctxNoLink ? `<span>${esc(c.reposter.name)} 已转帖</span>` : `<a href="/xpage/${c.reposter.user}">${esc(c.reposter.name)} 已转帖</a>`}</div></div>` : c.reposter ? `<div class="b-ctx"><a href="/xpage/${c.reposter.user}"><span dir="ltr"><span>${esc(c.reposter.name)}</span> 已转帖</span></a></div>` : c.stray ? `<div class="b-ctx"><span dir="auto">已置顶</span></div>` : '';
  const head =
    `<div class="b-headrow"><div class="b-head"><div><div><a tabindex="-1" href="/xpage/${c.user}"><div><img src="${PIXEL}" width="20" height="20"></div></a></div>` +
    `<div><span><a href="/xpage/${c.user}"><div dir="ltr">${c.emojiName ? `<img alt="${esc(c.name)}" src="${PIXEL}" width="16" height="16">` : esc(c.name)}</div></a><div><span aria-label="认证账号" role="button" tabindex="0"><svg role="img" aria-hidden="true" aria-label="认证账号" viewBox="0 0 22 22" width="16" height="16"></svg></span></div></span>` +
    `<span><a tabindex="-1" href="/xpage/${c.user}"><span dir="ltr">@${c.user}</span></a></span></div></div>` +
    (c.id ? `<span><a href="/xpage/${c.user}/status/${c.id}">55分钟</a></span>` : '<span>推广</span>') +
    `</div><div><button tabindex="0" aria-label="更多" type="button"><span>${ICON}</span></button></div></div>`;
  const replyRow = c.replyTo ? `<div class="b-replyrow">回复 ${c.replyTo.map((u) => `<a href="/xpage/${u}"><span dir="ltr">@${u}</span></a>`).join(' ')}</div>` : '';
  const text = c.text ? `<div dir="auto"${c.noLang ? '' : ' lang="zh"'}><span><span>${esc(c.text)}</span></span><img alt="🙂" src="${PIXEL}" width="14" height="14"> <a href="/xpage/mentioned_user">@mentioned_user</a></div>` : '';
  const photo = c.photo && c.id ? `<div><div><div><div><a aria-label="图像" href="/xpage/${c.user}/status/${c.id}/photo/1"><img src="${PIXEL}" width="200" height="120"></a><div></div></div></div></div></div>` : '';
  let quote = '';
  if (c.quote) {
    const q = c.quote;
    const when = q.as === 'timeLink' ? `<a href="/xpage/${q.user}/status/${q.id}">1小时</a>` : '<span>1小时</span>';
    const inner = `<div><img src="${PIXEL}" width="20" height="20"><div dir="ltr">${esc(q.name)}</div><span dir="ltr">@${q.user}</span><span>·</span>${when}</div><div dir="auto" lang="zh"><span>${esc(q.text)}</span></div>`;
    quote = q.as === 'article' ? `<div><div class="b-quote" role="link" tabindex="0"><a href="/xpage/${q.user}/status/${q.id}"></a><article role="none">${inner}</article></div></div>` : q.as === 'anchor' ? `<div><a class="b-quote" href="/xpage/${q.user}/status/${q.id}">${inner}</a></div>` : `<div><div class="b-quote"${q.as === 'role' ? ' role="link" tabindex="0"' : ''}>${inner}</div></div>`;
  }
  const btn = (/** @type {string} */ label, /** @type {string} */ n) => `<div><button aria-label="${label}" type="button"><span>${ICON}${n ? `<span><span><span dir="ltr">${n}</span></span></span>` : ''}</span></button></div>`;
  const actions =
    `<div><div aria-label="1 回复、5 次转帖、81 喜欢" role="group" class="b-actions">${btn('1 回复', '1')}${btn('5 次转帖', '5')}${btn('81 喜欢', '81')}` +
    `<div><button aria-label="Grok" type="button"><span>${ICON}</span></button><div><span><button aria-label="添加书签" type="button"><span>${ICON}</span></button></span></div><button type="button" tabindex="0" aria-label="分享"><span>${ICON}</span></button></div></div></div>`;
  const line = (/** @type {boolean | undefined} */ on, /** @type {string} */ size) => (on ? `<div style="${LINE}; ${size}"></div>` : '');
  // 头像下方那条线的另外几种画法（见 X_TL_CONV）
  const drawn =
    c.draw === 'pseudoFlow'
      ? '<div class="v-flow"></div>'
      : c.draw === 'border'
        ? '<div class="v-border"></div>'
        : c.draw === 'gradient'
          ? '<div class="v-gradient"><span></span></div>'
          : c.draw === 'filled'
            ? `<div style="${LINE}; flex-grow: 1"><span></span></div>`
            : c.draw === 'svg'
              ? SVG_LINE
              : '';
  const leftClass = c.draw === 'pseudo' ? ' v-pseudo' : c.draw === 'span' ? ' v-span' : '';
  const outside = c.draw === 'wrapper' ? '<div class="v-outline"></div>' : c.draw === 'late' ? '<div class="v-late"></div>' : '';
  return (
    `<div${outside ? ' class="v-cell"' : ''}><article role="none" id="${c.el}">${c.ctxOnTop || c.nested ? ctx : ''}${c.nested ? '<article role="none">' : ''}<div class="b-row">` +
    `<div class="b-left${leftClass}">${line(c.above, 'height: 8px')}${c.draw === 'svgAbove' ? SVG_LINE.replace('class="v-svg"', 'height="10"') : ''}${c.noAvatar ? '' : c.draw === 'ring' ? '<div class="v-ring"><div class="b-pic"></div><span class="v-dot"></span></div>' : '<div><div class="b-pic"></div></div>'}${line(c.below, 'flex-grow: 1')}${drawn}</div>` +
    `<div class="b-right"><div>${c.ctxOnTop || c.nested ? '' : ctx}${head}${replyRow}${text}</div>${photo}${quote}${actions}</div>` +
    `</div>${c.nested ? '</article>' : ''}</article>${outside}</div>` +
    (c.draw === 'gap' ? '<div class="v-gap"><div></div></div>' : '')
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
.b-row { display: flex; padding-top: 12px; }
.b-left { width: 40px; margin-right: 8px; display: flex; flex-direction: column; align-items: center; flex: none; }
.b-pic { width: 40px; height: 40px; border-radius: 50%; background-image: linear-gradient(#ccd, #ccd); }
.b-right { flex: 1; min-width: 0; padding-bottom: 12px; }
.b-headrow { display: flex; justify-content: space-between; }
.b-head, .b-head > div, .b-head > div > div { display: flex; align-items: center; gap: 4px; }
.b-quote { display: block; border: 1px solid rgb(207, 217, 222); border-radius: 16px; padding: 12px; margin-top: 12px; color: inherit; text-decoration: none; }
.b-quote > div:first-child { display: flex; align-items: center; gap: 4px; }
.b-actions { display: flex; justify-content: space-between; margin-top: 12px; }
.b-actions > div:last-child { display: flex; gap: 8px; }
article article { padding: 0; border-bottom: 0; }
.b-ctx { display: flex; gap: 4px; }
.conv article { border-bottom: 0; }
.conv .b-row { padding-top: 0; }
.conv .b-left { padding-top: 12px; }
.v-pseudo, .v-span { position: relative; }
.v-pseudo::after { content: ""; position: absolute; left: 19px; top: 56px; bottom: 0; width: 2px; background-color: rgb(207, 217, 222); }
.v-span::before { content: ""; position: absolute; left: 19px; top: 0; bottom: 0; width: 2px; background-color: rgb(207, 217, 222); }
.v-flow { width: 8px; flex-grow: 1; display: flex; flex-direction: column; align-items: center; }
.v-flow::after { content: ""; display: block; width: 2px; flex-grow: 1; background-color: rgb(207, 217, 222); }
.v-border { width: 20px; flex-grow: 1; margin-left: 19px; border-left: 2px solid rgb(207, 217, 222); }
.v-gradient { width: 40px; flex-grow: 1; background-image: linear-gradient(to right, transparent 19px, rgb(207, 217, 222) 19px, rgb(207, 217, 222) 21px, transparent 21px); }
.v-svg { flex-grow: 1; min-height: 20px; }
.v-cell { position: relative; }
.v-outline, .v-cell.drawn .v-late { position: absolute; left: 35px; top: 56px; bottom: 0; width: 2px; background-color: rgb(207, 217, 222); }
.v-ring { position: relative; background-image: linear-gradient(rgb(120, 86, 255), rgb(249, 24, 128)); padding: 3px; border-radius: 50%; margin: -3px; }
.v-dot { position: absolute; right: 0; bottom: -3px; width: 10px; height: 10px; border-radius: 50%; background-color: rgb(0, 186, 124); }
.v-gap { height: 10px; }
.v-gap > div { margin-left: 35px; width: 2px; height: 10px; background-color: rgb(207, 217, 222); }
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
// 连接线后到：只给这一格的包装层换一个 class（线画在 <article> 外面，<article> 里的 DOM 一点没动）
window.__drawLate = () => document.querySelector('.v-late').parentElement.classList.add('drawn');
// X 复用元素：同一个 <article> 换成另一条帖子（只改帖子链接和文字，不增删元素）
window.__reuse = (id, user, status, text) => { const a = document.getElementById(id);
  for (const l of a.querySelectorAll('a[href]')) { const h = l.getAttribute('href'); if (/\\/status\\/\\d+$/.test(h)) l.setAttribute('href', '/xpage/' + user + '/status/' + status); else if (!/\\/status\\//.test(h) && !l.closest('[lang]')) l.setAttribute('href', '/xpage/' + user); }
  a.querySelector('[lang] span span').firstChild.nodeValue = text; };
// 拿掉一条连接线（只改它的样式：不增删元素、不换 class）
window.__eraseLine = (id) => { const l = [...document.getElementById(id).querySelectorAll('.b-left > div:empty')].find((d) => d.style.width === '2px'); l.style.background = 'none'; };
// 虚拟滚动：这一条之前的格子全从页面上拿掉（滚过去的卡片 X 就是这样处理的）
window.__dropAbove = (id) => { const cell = document.getElementById(id).closest('#timeline > div'); while (cell.previousElementSibling) cell.previousElementSibling.remove(); };
window.__recycle = (id) => { const cell = document.getElementById(id).closest('#timeline > div'); const next = cell.nextSibling; const html = cell.outerHTML; cell.remove();
  const box = document.createElement('div'); box.innerHTML = html; const fresh = box.firstElementChild; fresh.querySelectorAll('[data-tubemuse]').forEach((x) => x.remove()); document.getElementById('timeline').insertBefore(fresh, next); };
`;

/** @param {string} [variant] 'alt' = X 改了标记之后的时间线；'bare' = 真实页面的那种结构（没有任何标记）；'conv' = 分组对话（父帖在上、回复紧挨在下）；'nested' = 转帖、引用套着两层 <article> 的 */
export function xTimelinePage(variant) {
  const t = X_TL;
  const v = X_TL_CONV;
  const cells =
    variant === 'nested'
      ? Object.values(X_TL_NESTED).map(bareCard).join('')
      : variant === 'conv'
      ? Object.values(v)
          .map((c) => bareCard(c) + (c === v.farParent || c === v.mixLast ? GAP : ''))
          .join('')
      : variant === 'bare'
        ? Object.values(X_TL_BARE).map(bareCard).join('')
        : variant === 'alt'
          ? Object.values(X_TL_ALT).map(card).join('')
          : [t.standalone, t.quote, t.reply, t.repost, t.t1, t.t2, t.t3, t.convRoot, t.convReply].map(card).join('') + GAP + [t.gapReply, t.media, t.bad, t.ad, t.noAvatar, t.broken].map(card).join('');
  return (
    `<!doctype html><html><head><meta charset="utf-8"><title>主页 / X</title><style>${STYLE}</style></head>` +
    `<body><div id="app"><div aria-label="时间线：你的主页时间线"><div id="timeline" style="position: relative"${variant === 'conv' ? ' class="conv"' : ''}>${cells}</div></div></div><script>${SCRIPT}</script></body></html>`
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

/** 假搜索服务对这些 @用户名 的答法不同（别的一律"查到"）：e2e 据此核对"资料不足"和"对不上用户名"两种结局 */
export const X_AUTHOR_CASES = { insufficient: 'replier', mismatch: 'answerer', lateCites: 'jxnlco' };

/** "查不到的那一位"被查过几次：第一次答"资料不足"，重查时答一段不带任何引用的话（凭记忆写的那种） */
let insufficientCalls = 0;

/**
 * 假大模型对"X 作者背景"（带联网搜索工具，DECISIONS §124、§125）的回答：照文档的响应结构回搜索、带引用的正文和结论。
 * 把收到的 @用户名和显示名照实写进正文，e2e 据此核对发出去的内容；引用了 4 个网页（界面最多列 3 条）。
 * 几种回答的形状：
 * - 默认：§125 的新格式——"作者背景："后面是带引用的正文，最后一行"结论：查到"；
 * - lateCites：实测 @AdamFard_ 的那种——引用挂在结论之前的文字段上，最后那一段不带引用（§124 的旧格式：结论在第一行）；
 * - insufficient：第一次"结论：资料不足"；重查时写了内容却一处引用都没有；
 * - mismatch：搜到、引用的全是同名的另一个人。
 * @param {string} user
 */
export function xAuthorResearch(user) {
  const d = JSON.parse(user.slice(user.indexOf('\n') + 1));
  const handle = String(d.handle ?? '').replace(/^@/, '');
  const name = String(d.displayName ?? '');
  /** @type {(text: string, url?: string, title?: string) => Record<string, unknown>} */
  const text = (t, url, title) => (url ? { type: 'text', text: t, citations: [{ type: 'web_search_result_location', url, title, encrypted_index: 'i', cited_text: t.slice(0, 40) }] } : { type: 'text', text: t });
  /** @type {(id: string, query: string, results: { url: string; title: string }[]) => Record<string, unknown>[]} */
  const search = (id, query, results) => [
    { type: 'server_tool_use', id, name: 'web_search', input: { query } },
    { type: 'web_search_tool_result', tool_use_id: id, content: results.map((r) => ({ type: 'web_search_result', url: r.url, title: r.title, encrypted_content: 'e', page_age: null })) },
  ];
  const profile = { url: `https://x.com/${handle}`, title: `${name} (@${handle}) / X` };
  const news = { url: `https://news.example.com/profile/${handle}?utm_source=x&utm_medium=social`, title: `Who is ${name}?` };
  const org = { url: `https://lab.example.org/team/${handle}`, title: 'Example Lab — Team' };
  const blog = { url: `https://blog.example.net/${handle}/about`, title: 'About' };
  if (handle === X_AUTHOR_CASES.insufficient) {
    if (insufficientCalls++ === 0) {
      return {
        content: [...search('srvtoolu_a1', `@${handle}`, []), ...search('srvtoolu_a2', `${name} ${handle}`, []), ...search('srvtoolu_a3', `"${handle}" twitter`, []), text('结论：资料不足')],
        usage: { input_tokens: 6000, output_tokens: 200, server_tool_use: { web_search_requests: 3 } },
      };
    }
    // 重查：搜到了它的主页，写了一段话，但整次回答里一处引用都没有
    return {
      content: [...search('srvtoolu_b1', `@${handle}`, [profile, news]), ...search('srvtoolu_b2', `${name} ${handle}`, [org]), text(`作者背景：${name} 好像是一位凭印象写出来的工程师。\n结论：查到`)],
      usage: { input_tokens: 9000, output_tokens: 400, server_tool_use: { web_search_requests: 2 } },
    };
  }
  if (handle === X_AUTHOR_CASES.mismatch) {
    // 搜到的全是同名的另一个人：没有一个网页对得上这个 @用户名
    const other = { url: 'https://people.example.edu/faculty/same-name', title: `${name} - Faculty` };
    return {
      content: [...search('srvtoolu_a1', name, [other]), text('结论：查到\n'), text(`${name} 是某大学的教授，研究机器学习。`, other.url, other.title)],
      usage: { input_tokens: 8000, output_tokens: 600, server_tool_use: { web_search_requests: 1 } },
    };
  }
  if (handle === X_AUTHOR_CASES.lateCites) {
    return {
      content: [
        ...search('srvtoolu_a1', `@${handle}`, [profile, news]),
        text('搜索结果显示，'),
        text(`${name} 的账号是 @${handle}。`, profile.url, profile.title),
        ...search('srvtoolu_a2', `${name} ${handle}`, [org, blog]),
        text('团队页上有 TA。', org.url, org.title),
        text(`\n\n结论：查到\n${name} 是 Example Lab 的工程负责人（账号 @${handle}），在 X 上主要发产品更新；没有找到有出处的公开评价。`),
      ],
      usage: { input_tokens: 8000, output_tokens: 600, server_tool_use: { web_search_requests: 2 } },
    };
  }
  return {
    content: [
      text('我先确认这个账号的身份。'),
      ...search('srvtoolu_a1', `@${handle}`, [profile, news]),
      ...search('srvtoolu_a2', `${name} ${handle}`, [org, blog]),
      text('作者背景：'),
      text(`${name} 是 Example Lab 的研究员（账号 @${handle}）。`, profile.url, profile.title),
      text('在 X 上主要因为发模型评测的长串帖而被关注；', news.url, news.title),
      text('据 Example Lab 官网的团队页，负责对齐评测；', org.url, org.title),
      text('没有找到有可靠报道的争议。', blog.url, blog.title),
      text('\n结论：查到'),
    ],
    usage: { input_tokens: 8000, output_tokens: 600, server_tool_use: { web_search_requests: 2 } },
  };
}
