// @ts-check
// e2e 用的仿 X 帖子页（「X 上下文解读」扩到帖子页，DECISIONS §133）。由 mock 服务在 /xpage/home?tl=post 和
// /xpage/<用户>/status/<ID>（下面几条）提供。结构照 2026-12-24 在登录后的真实帖子页上只读看到的写（文字、名字、用户名都是编的）：
// - 会话是 <ul data-virtualized>，每一格是绝对定位的 <li data-index>；对话组（别人回复、作者再回）的两张卡片在同一个 <li> 里；
// - 主帖的版式不同：名字和 @用户名 各占一行，那一栏里没有发布时间；正文下面一行才是发布时间（帖子链接）和"浏览"（/analytics）；
//   操作栏下面是"相关"、"查看引用"（/quotes），再下面回复框（<form>，里面有你自己的头像链接）——全都装在主帖的 <article> 里；
// - 连接线：上面那张头像下方一条，下面那张头像上方一小段（<span>，2×8）；直接回复主帖的那些没有线，主帖下面也没有线；
// - 广告：没有发布时间，右上角"…"旁边写着「广告」；
// - 站内跳转不重新加载页面：网址先变，列表过一会儿才换成新的 <ul>（中间有一刻是空的）；
// - 点开图片（…/photo/1）：底下那一页原样留着，上面盖一个 [role="dialog"]，右边一栏是那条帖子的会话，自己一个 <ul>。
// 没有在真实页面上见过的：回复区后面另起一段的标题（"发现更多"）、看不到的原帖那一格——按"标题""一格里只有文字"写。

const id = (/** @type {number} */ n) => `21300000000000009${String(n).padStart(2, '0')}`;
/** @typedef {{ id: string; el: string; user: string; name: string; text: string; above?: boolean; below?: boolean; quote?: { id: string; user: string; name: string; text: string }; ad?: boolean; photo?: boolean }} PostCard */
const post = (/** @type {number} */ n, /** @type {string} */ key, /** @type {Partial<PostCard>} */ more = {}) => ({ id: id(n), el: `p-${key}`, user: `pp_u${n}`, name: `发帖人${n}`, text: `帖子页上第 ${n} 条的正文。`, ...more });

const HOST_USER = { user: 'pp_host', name: '楼主' };
const THREAD_USER = { user: 'pp_threader', name: '写串的人' };

/** 帖子页一：主帖是对别人的回复，上面有原帖；回复区里各种情况都有 */
export const X_POST_A = {
  parent: post(1, 'parent', { below: true, quote: { id: id(90), ...HOST_USER, text: '楼主更早的一条。' } }),
  main: post(2, 'main', { ...HOST_USER, above: true, text: '楼主回应上面那条：先说结论。\n第二段讲理由。' }),
  r1: post(3, 'r1'),
  ad: { ...post(4, 'ad', { ad: true, name: '广告主' }), id: '' },
  // 对话组：别人回复主帖，楼主再回他
  g1: post(5, 'g1', { below: true }),
  g2: post(6, 'g2', { ...HOST_USER, above: true }),
  // 三人的对话组：中间那条上下都连着，上面是别人
  h1: post(7, 'h1', { below: true }),
  h2: post(8, 'h2', { above: true, below: true }),
  h3: post(9, 'h3', { above: true }),
  // 楼主自己直接接着写：一条单独的，两条连着的
  own1: post(10, 'own1', HOST_USER),
  own2: post(11, 'own2', { ...HOST_USER, below: true }),
  own3: post(12, 'own3', { ...HOST_USER, above: true }),
  // 直接回复里又引用了别人（引用的正好是主帖）
  rq: post(13, 'rq', { quote: { id: id(2), ...HOST_USER, text: '楼主回应上面那条：先说结论。' } }),
  // 回复区完了，另起一段推荐别的帖子
  rec: post(60, 'rec'),
};
const A = X_POST_A;
/** 往下滚才加载的回复 */
export const X_POST_FAR = Array.from({ length: 18 }, (_, i) => post(20 + i, `far-${i}`));

/** 帖子页二：主帖是串帖中间一条，上一条、下一条都是同一作者 */
export const X_POST_B = {
  t1: post(41, 't1', { ...THREAD_USER, below: true }),
  main: post(42, 't2', { ...THREAD_USER, above: true }),
  t3: post(43, 't3', THREAD_USER),
  other: post(44, 't-other'),
};
/** 帖子页三：主帖引用了别人，名字就叫「广告」、正文也是「广告」，带一张图；下面紧跟一条真广告 */
export const X_POST_C = {
  main: post(51, 'c-main', { name: '广告', text: '广告', photo: true, quote: { id: id(91), user: 'pp_quoted', name: '被引用的人', text: '被引用的原帖。' } }),
  ad: { ...post(52, 'c-ad', { ad: true, name: '广告主二' }), id: '' },
  r1: post(53, 'c-r1'),
};
/** 帖子页四：主帖上面那条看不到了，那一格只有一句话 */
export const X_POST_D = { main: post(55, 'd-main'), r1: post(56, 'd-r1') };
/** 首页时间线上的几张 */
export const X_POST_HOME = { first: post(70, 'h-first'), toC: { ...X_POST_C.main, el: 'p-h-c' }, ad: { ...post(71, 'h-ad', { ad: true }), id: '' }, last: post(72, 'h-last') };

export const X_POST_HOME_PATH = '/xpage/home?tl=post';
const pathOf = (/** @type {PostCard} */ c) => `/xpage/${c.user}/status/${c.id}`;
export const X_POST_PATHS = { a: pathOf(A.main), b: pathOf(X_POST_B.main), c: pathOf(X_POST_C.main), d: pathOf(X_POST_D.main), quotes: `${pathOf(A.main)}/quotes` };

const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
const ICON = '<svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16"></svg>';
const button = (/** @type {string} */ label) => `<div><button type="button" aria-label="${label}"><span>${ICON}</span></button></div>`;
const actions = `<div><div role="group" aria-label="24 条回复、36 转帖" class="actions">${button('回复')}${button('转帖')}${button('喜欢')}${button('书签')}</div></div>`;
const lines = (/** @type {string} */ t) => t.split('\n').join('<br>');
const quoteOf = (/** @type {PostCard} */ c) =>
  c.quote
    ? `<div role="link" tabindex="0" class="quote"><a href="/xpage/${c.quote.user}/status/${c.quote.id}"></a><article role="none"><div><div dir="ltr">${c.quote.name}</div><span>@${c.quote.user}</span><span>·</span><span>15小时</span></div><div dir="auto" lang="zh"><span>${c.quote.text}</span></div></article></div>`
    : '';
const photoOf = (/** @type {PostCard} */ c) => (c.photo ? `<div><a aria-label="图像" href="${pathOf(c)}/photo/1"><img src="${PIXEL}" width="200" height="120" alt=""></a></div>` : '');
const who = (/** @type {PostCard} */ c) =>
  `<div class="mini"><a href="/xpage/${c.user}" tabindex="-1"><div><img src="${PIXEL}" width="20" height="20" alt=""></div></a></div>`;
const nameLink = (/** @type {PostCard} */ c) => `<span><a href="/xpage/${c.user}"><div dir="auto">${c.name}</div></a><div><span role="button" tabindex="0" aria-label="认证账号">${ICON}</span></div></span>`;
const handleLink = (/** @type {PostCard} */ c) => `<span><a href="/xpage/${c.user}" tabindex="-1"><span dir="ltr">@${c.user}</span></a></span>`;
const more = `<button type="button" aria-haspopup="menu" aria-label="更多"><span>${ICON}</span></button>`;

/** 平常的卡片（时间线上、原帖链、回复区） @param {PostCard} c */
function card(c) {
  return (
    `<article role="none" id="${c.el}"><div class="row"><div class="left">${c.above ? '<span aria-hidden="true" class="line up"></span>' : ''}<div><div class="pic"></div></div>${c.below ? '<span aria-hidden="true" class="line down"></span>' : ''}</div>` +
    `<div class="right"><div><div class="head"><div class="who">${who(c)}<div class="names">${nameLink(c)}${handleLink(c)}</div>${c.ad ? '' : `<span class="when">·<a href="${pathOf(c)}">4小时</a></span>`}</div>` +
    `<div class="corner">${c.ad ? `<a href="/xpage/${c.user}">广告</a>` : ''}${more}</div></div><div dir="auto" lang="zh"><span>${lines(c.text)}</span></div></div>${quoteOf(c)}${photoOf(c)}${actions}</div></div></article>`
  );
}

/** 主帖 @param {PostCard} c */
function mainCard(c) {
  return (
    `<article id="${c.el}"><div class="focal"><div><div class="row"><div class="left">${c.above ? '<span aria-hidden="true" class="line up"></span>' : ''}<div><div class="pic"></div></div></div>` +
    `<div class="head"><div class="who">${who(c)}<div class="names two">${nameLink(c)}${handleLink(c)}</div></div><div class="corner"><span><button type="button" aria-label="解释这个帖子"><span>${ICON}</span></button></span>${more}</div></div></div>` +
    `<div class="tr"><button type="button"><span>显示翻译</span></button></div><div dir="auto" lang="zh"><span>${lines(c.text)}</span></div>${quoteOf(c)}${photoOf(c)}` +
    `<div class="date"><span><a href="${pathOf(c)}">2:53 · 2026年12月24日</a></span><span aria-hidden="true">·</span><a href="${pathOf(c)}/analytics"><div>2.4万</div><div>浏览</div></a></div></div>${actions}` +
    `<div class="sort"><button type="button" aria-label="排序回复：相关"><span>相关</span></button><a href="${pathOf(c)}/quotes"><span>查看引用</span></a></div>` +
    `<div><form><div class="row"><a href="/xpage/pp_me"><div><img src="${PIXEL}" width="40" height="40" alt=""></div></a><div><button type="button">回复<span dir="ltr">@${c.user}</span></button><textarea aria-label="发布你的回复"></textarea><div class="actions">${button('添加媒体')}${button('添加表情符号')}</div></div><button type="button"><span>回复</span></button></div></form></div></div></article>`
  );
}

/** 一格里的一张：平常的卡片外面有一层，盖着一个指向帖子的空链接 */
const wrap = (/** @type {PostCard} */ c) => `<div class="wrap${c.below ? ' joined' : ''}" data-href="${pathOf(c)}"><a class="cover" tabindex="-1" aria-hidden="true" href="/xpage/${c.user}/status/${c.id || id(99)}"></a>${card(c)}</div>`;
const mainWrap = (/** @type {PostCard} */ c) => `<div><div tabindex="-1">${mainCard(c)}</div></div>`;
const cell = (/** @type {PostCard[]} */ ...cs) => cs.map(wrap).join('');

const REPLIES_A = [cell(A.r1), cell(A.ad), cell(A.g1, A.g2), cell(A.h1, A.h2, A.h3), cell(A.own1), cell(A.own2, A.own3), cell(A.rq), ...X_POST_FAR.map((c) => cell(c)), '<div class="title"><h2>发现更多</h2></div>', cell(A.rec)];
/** 每个网址：标题、一格一格的内容 */
const ROUTES = {
  '/xpage/home': { title: '主页 / X', cells: [cell(X_POST_HOME.first), cell(X_POST_HOME.toC), cell(X_POST_HOME.ad), cell(X_POST_HOME.last)] },
  [X_POST_PATHS.a]: { title: '楼主 / X', cells: [cell(A.parent), mainWrap(A.main), ...REPLIES_A] },
  [X_POST_PATHS.b]: { title: '写串的人 / X', cells: [cell(X_POST_B.t1), mainWrap(X_POST_B.main), cell(X_POST_B.t3), cell(X_POST_B.other)] },
  [X_POST_PATHS.c]: { title: '广告 / X', cells: [mainWrap(X_POST_C.main), cell(X_POST_C.ad), cell(X_POST_C.r1)] },
  [X_POST_PATHS.d]: { title: '发帖人55 / X', cells: ['<div class="gone"><span>这个帖子来自一个不再存在的账号。</span></div>', mainWrap(X_POST_D.main), cell(X_POST_D.r1)] },
  [X_POST_PATHS.quotes]: { title: '引用 / X', cells: [cell(A.r1), cell(A.rq)] },
};

const STYLE = `
body { margin: 0; font-family: system-ui, sans-serif; font-size: 15px; background: rgb(255, 255, 255); }
ul { list-style: none; margin: 0; padding: 0; position: relative; width: 600px; overflow-anchor: none; }
li { position: absolute; left: 0; right: 0; top: 0; }
.wrap { position: relative; padding: 0 16px; border-bottom: 1px solid rgb(239, 243, 244); }
.wrap.joined { border-bottom: 0; }
article { position: relative; }
.cover { position: absolute; inset: 0; }
.row { display: flex; }
.left { position: relative; width: 40px; margin-right: 8px; padding-top: 12px; flex: none; }
.pic { width: 40px; height: 40px; border-radius: 50%; background-image: linear-gradient(#ccd, #ccd); }
.line { position: absolute; left: 19px; width: 2px; background-color: rgba(0, 0, 0, .15); }
.line.up { top: 0; height: 8px; }
.line.down { top: 56px; bottom: 0; }
.right { flex: 1; min-width: 0; padding: 12px 0; }
.head { display: flex; justify-content: space-between; flex: 1; }
.focal { padding: 0 16px; }
.focal .head { padding-top: 12px; }
.who, .corner { display: flex; align-items: center; gap: 4px; }
.names { display: flex; gap: 4px; }
.names > span { display: flex; }
.names.two { flex-direction: column; gap: 0; }
.quote { display: block; border: 1px solid rgb(207, 217, 222); border-radius: 16px; padding: 12px; margin-top: 12px; }
.date { display: flex; gap: 4px; padding: 12px 0; }
.actions, .sort { display: flex; justify-content: space-between; margin-top: 12px; }
.title, .gone { padding: 16px; }
.gone { background: rgb(247, 249, 249); }
#viewer { position: fixed; inset: 0; display: flex; background: rgba(0, 0, 0, .8); }
#viewer > .pane { margin-left: auto; width: 360px; overflow-y: auto; background: #fff; }
#viewer ul { width: 360px; }
#viewer li { position: static; }
`;

/** @param {string} start 一开始打开的网址（路径） */
const script = (start) => `
const ROUTES = ${JSON.stringify(ROUTES).replace(/</g, '\\u003c')};
window.__nativeClicks = 0; window.__logs = 0; window.__measured = {}; window.__seen = {};
document.addEventListener('click', (e) => { if (!(e.target instanceof Element && e.target.closest('[data-tubemuse]'))) window.__nativeClicks++; }, true);
for (const k of ['log', 'info', 'warn', 'error', 'debug']) { const orig = console[k]; console[k] = (...a) => { window.__logs++; orig.apply(console, a); }; }
const EST = 160, main = document.querySelector('main');
let ul, cells = [], size = new Map(), mounted = new Map(), pool = [], queued = false;
const heightOf = (i) => size.get(i) ?? EST;
const later = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; layout(); }); } };
const ro = new ResizeObserver((entries) => {
  for (const e of entries) { const i = Number(e.target.dataset.index); if (mounted.get(i) !== e.target) continue;
    const h = e.target.offsetHeight; size.set(i, h); for (const a of e.target.querySelectorAll('article[id]')) (window.__measured[a.id] ??= []).push(h); }
  later();
});
function layout() {
  if (!ul) return;
  let top = 0; const want = new Map();
  cells.forEach((_, i) => { const h = heightOf(i); if (top + h >= scrollY - 300 && top <= scrollY + innerHeight + 300) want.set(i, top); top += h; });
  ul.style.height = top + 'px';
  for (const [i, li] of mounted) if (!want.has(i)) { mounted.delete(i); ro.unobserve(li); li.replaceChildren(); li.removeAttribute('data-index'); pool.push(li); }
  for (const [i, y] of [...want].sort((a, b) => a[0] - b[0])) {
    let li = mounted.get(i);
    if (!li) { li = pool.pop() ?? document.createElement('li'); li.dataset.index = i; li.innerHTML = cells[i]; mounted.set(i, li); ro.observe(li);
      const next = [...mounted].filter(([j]) => j > i).sort((a, b) => a[0] - b[0])[0]; ul.insertBefore(li, next ? next[1] : null); }
    li.style.transform = 'translateY(' + y + 'px)';
  }
}
function show(path) {
  ul?.remove(); mounted.forEach((li) => ro.unobserve(li)); cells = ROUTES[path].cells; size = new Map(); mounted = new Map(); pool = [];
  ul = document.createElement('ul'); ul.dataset.virtualized = 'true'; main.append(ul); scrollTo(0, 0); document.title = ROUTES[path].title; layout();
}
addEventListener('scroll', later); addEventListener('resize', later); show(${JSON.stringify(start)});
// 站内跳转：网址马上变，旧列表还留着 wait 毫秒（这时页面上别处也在动），再空一下，换成新的列表
window.__go = async (path, wait) => {
  history.pushState(null, '', path); document.title = '正在打开'; document.body.classList.toggle('busy');
  await new Promise((r) => setTimeout(r, wait));
  window.__stale = Object.fromEntries([...document.querySelectorAll('article[id]')].map((a) => [a.id, [...(a.querySelector('[data-tubemuse="x-context"]')?.shadowRoot?.querySelectorAll('.badge') ?? [])].map((b) => b.textContent).join('+')]));
  ul.remove(); await new Promise((r) => setTimeout(r, 30)); show(path);
};
// 点开图片：盖一层，右边一栏是那条帖子的会话；底下那一页不动
window.__openPhoto = (path) => { history.pushState(null, '', path + '/photo/1'); const d = document.createElement('div'); d.id = 'viewer'; d.setAttribute('role', 'dialog');
  d.innerHTML = '<div class="pane"><ul data-virtualized="true">' + ROUTES[path].cells.map((c) => '<li>' + c.replaceAll(' id="p-', ' id="v-p-') + '</li>').join('') + '</ul></div>'; document.body.append(d); };
window.__closePhoto = (path) => { document.getElementById('viewer').remove(); history.pushState(null, '', path); };
// 同一个元素换成别的内容：广告那一格换成一条正常的回复
window.__swapAd = (id, html) => { const box = document.getElementById(id).parentElement; document.getElementById(id).remove(); box.insertAdjacentHTML('beforeend', html); };
`;

/** 换到广告那一层里的一条正常回复 */
export const X_POST_SWAPPED = post(80, 'swapped');
export const X_POST_SWAPPED_HTML = card(X_POST_SWAPPED);

/** @param {string} path /xpage/ 开头的路径（首页传 '/xpage/home'）；认不出的返回 undefined */
export function xPostPage(path) {
  if (!(path in ROUTES)) return undefined;
  return `<!doctype html><html lang="zh-cn"><head><meta charset="utf-8"><title>X</title><style>${STYLE}</style></head><body><main></main><script>${script(path)}</script></body></html>`;
}
