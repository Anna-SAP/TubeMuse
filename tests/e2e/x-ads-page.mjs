// @ts-check
// e2e 用的仿 X 首页时间线，带广告（「隐藏广告帖」，DECISIONS §131）。由 mock 服务在 /xpage/home?tl=ads 提供。
// 结构照 2026-12-24 在登录后的 x.com/home 上只读看到的写（文字、名字、用户名都是编的）：
// - 时间线是 <ul data-virtualized>，每一格是绝对定位、用 translateY 摆位置的 <li data-index>；滚出去的格子清空，拿去装别的卡片；
//   格子里是一层 <div data-href>：一个盖住整张卡片的空链接（广告的这个链接也指向帖子，但它在 <article> 外面），然后是 <article role="none">；
// - 正常帖的作者栏：头像、名字、@用户名、"·"、发布时间（帖子链接），右边只有"…"按钮；
// - 广告：没有发布时间；右边是一个指向广告主主页的链接，文字就是「广告」，紧接着"…"按钮；
// - X 自己量每一格多高（ResizeObserver），高度变了就把下面的往上挪；变的那一格在屏幕上方时，它自己把滚动位置补回来。
// window.__measured 记每张卡片被量到过的高度：核对滚出来的广告从没占过高度（没有先闪一下再收起）。

export const X_ADS_PATH = '/xpage/home?tl=ads';

/** @typedef {{ id: string; el: string; user: string; name: string; text: string; label?: string; noLang?: boolean; quote?: string; linkCard?: string; old?: boolean }} AdCard */

const post = (/** @type {number} */ n, /** @type {string} */ key, /** @type {Partial<AdCard>} */ more = {}) => ({ id: `21300000000000007${String(n).padStart(2, '0')}`, el: `d-${key}`, user: `ads_u${n}`, name: `发帖人${n}`, text: `第 ${n} 条正常的帖子。`, ...more });
const ad = (/** @type {number} */ n, /** @type {string} */ key, /** @type {string | undefined} */ label, /** @type {Partial<AdCard>} */ more = {}) => ({ id: '', el: `d-${key}`, user: `ads_u${n}`, name: `广告主${n}`, text: `推销的正文 ${n}。`, ...(label ? { label } : {}), ...more });

/** 要藏的 */
export const X_ADS_HIDE = {
  zh: ad(1, 'ad-zh', '广告'),
  en: ad(2, 'ad-en', 'Ad'),
  ja: ad(3, 'ad-ja', '広告'),
  // 带着 X 的标记的那一版结构
  old: ad(4, 'ad-old', 'Promoted', { old: true }),
  // 在很下面：滚到才加载出来
  far: ad(5, 'ad-far', '广告'),
};
/** 不能藏的 */
export const X_ADS_KEEP = {
  first: post(11, 'first'),
  // 名字就叫「广告」
  named: post(12, 'named', { name: '广告' }),
  // 正文、引用的原帖、链接卡片里都写着标记那几个词
  words: post(13, 'words', { text: '广告', quote: 'Promoted', linkCard: 'Ad' }),
  // 右上角有标记，但带着帖子链接（只满足一条）
  labelled: post(14, 'labelled', { label: '广告' }),
  // 没有帖子链接，右上角的字不认得（没有把握的界面语言）
  foreign: ad(15, 'foreign', '推廣'),
  // 没有帖子链接，也没有标记；名字、不带 lang 的短正文、链接卡片里是那几个词
  trapName: ad(16, 'trap-name', undefined, { name: '广告' }),
  trapText: ad(17, 'trap-text', undefined, { text: '广告', noLang: true }),
  trapCard: ad(18, 'trap-card', undefined, { linkCard: 'Promoted' }),
  last: post(19, 'last'),
};
const H = X_ADS_HIDE;
const K = X_ADS_KEEP;
/** 时间线从上到下 */
export const X_ADS_ORDER = [K.first, H.zh, K.named, H.en, K.words, K.labelled, H.ja, K.foreign, K.trapName, H.old, K.trapText, K.trapCard, K.last, ...Array.from({ length: 16 }, (_, i) => post(30 + i, `more-${i}`)), H.far, ...Array.from({ length: 12 }, (_, i) => post(60 + i, `tail-${i}`))];
/** 元素复用时换上来的那一条 */
export const X_ADS_REUSED = post(90, 'reused', { text: '换上来的正常帖。' });

const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
const ICON = '<svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16"></svg>';
const button = (/** @type {string} */ label) => `<button type="button" aria-label="${label}"><span>${ICON}</span></button>`;
const time = (/** @type {AdCard} */ c) => `<span class="when"><span>·</span><a href="/xpage/${c.user}/status/${c.id}">3小时</a></span>`;

/** @param {AdCard} c */
function article(c) {
  const link = `/xpage/${c.user}`;
  const quote = c.quote
    ? `<div role="link" tabindex="0" class="box"><a href="/xpage/quoted_ads/status/2130000000000000799"></a><article role="none"><div><div dir="ltr">${c.quote}</div><span>@quoted_ads</span><span>·</span><span>1小时</span></div><div dir="auto" lang="zh"><span>${c.quote}</span></div></article></div>`
    : '';
  const linkCard = c.linkCard ? `<div class="box"><a href="https://example.com/landing"><span>${c.linkCard}</span></a><button type="button">${c.linkCard}</button></div>` : '';
  const head = c.old
    ? `<div class="head"><div data-testid="User-Name"><div><a href="${link}"><span>${c.name}</span></a></div><div><a href="${link}" tabindex="-1"><span>@${c.user}</span></a></div></div><div class="corner"><div><div dir="ltr"><span>${c.label}</span></div></div><button data-testid="caret" type="button">⋯</button></div></div>`
    : `<div class="head"><div class="who"><div><a href="${link}" tabindex="-1"><div><img src="${PIXEL}" width="20" height="20" alt=""></div></a></div><span><a href="${link}"><div dir="ltr">${c.name}</div></a><div><span role="button" tabindex="0" aria-label="认证账号">${ICON}</span></div></span><span><a href="${link}" tabindex="-1"><span dir="ltr">@${c.user}</span></a></span>${c.id ? time(c) : ''}</div>` +
      `<div class="corner">${c.label ? `<a class="mark" href="${link}">${c.label}</a>` : ''}<button type="button" aria-haspopup="menu" aria-label="更多"><span>${ICON}</span></button></div></div>`;
  return (
    `<article role="none" id="${c.el}"${c.old ? ' data-testid="tweet"' : ''}><div class="row"><div class="left"><div><div class="pic"></div></div></div><div class="right"><div>${head}` +
    `<div dir="auto"${c.noLang ? '' : ' lang="zh"'} class="text"><span>${c.text}</span></div></div>${quote}${linkCard}` +
    `<div><div role="group" class="actions">${button('回复')}${button('转帖')}${button('喜欢')}${button('书签')}</div></div></div></div></article>`
  );
}

const cell = (/** @type {AdCard} */ c) => `<div class="wrap" data-href="/xpage/${c.user}/status/${c.id || '2130000000000000788'}"><a class="cover" tabindex="-1" aria-hidden="true" href="/xpage/${c.user}/status/${c.id || '2130000000000000788'}"></a>${article(c)}</div>`;

const STYLE = `
body { margin: 0; font-family: system-ui, sans-serif; font-size: 15px; background: rgb(255, 255, 255); }
ul { list-style: none; margin: 0; padding: 0; position: relative; width: 600px; overflow-anchor: none; }
li { position: absolute; left: 0; right: 0; top: 0; }
.wrap { position: relative; padding: 12px 16px; border-bottom: 1px solid rgb(239, 243, 244); }
.cover { position: absolute; inset: 0; }
.row { display: flex; }
.left { width: 40px; margin-right: 8px; flex: none; }
.pic { width: 40px; height: 40px; border-radius: 50%; background: #ccd; }
.right { flex: 1; min-width: 0; }
.head { display: flex; justify-content: space-between; }
.who, .corner { display: flex; align-items: center; gap: 4px; }
.who > span { display: flex; gap: 4px; }
.box { display: block; border: 1px solid rgb(207, 217, 222); border-radius: 16px; padding: 12px; margin-top: 12px; }
.text { min-height: 120px; }
.actions { display: flex; justify-content: space-between; margin-top: 12px; }
`;

const SCRIPT = `
const ITEMS = ${JSON.stringify(X_ADS_ORDER.map((c) => ({ key: c.el, html: cell(c) }))).replace(/</g, '\\u003c')};
window.__nativeClicks = 0; window.__logs = 0; window.__measured = {};
document.addEventListener('click', () => window.__nativeClicks++, true);
for (const k of ['log', 'info', 'warn', 'error', 'debug']) { const orig = console[k]; console[k] = (...a) => { window.__logs++; orig.apply(console, a); }; }
const EST = 240, ul = document.querySelector('ul'), size = new Map(), mounted = new Map(), pool = [];
const heightOf = (i) => size.get(ITEMS[i].key) ?? EST;
let queued = false;
const later = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; layout(); }); } };
const ro = new ResizeObserver((entries) => {
  let shift = 0, top = 0; const tops = ITEMS.map((_, i) => { const t = top; top += heightOf(i); return t; });
  for (const e of entries) {
    const i = Number(e.target.dataset.index); if (mounted.get(i) !== e.target) continue;
    const key = ITEMS[i].key, h = e.target.offsetHeight, was = heightOf(i);
    (window.__measured[key] ??= []).push(h);
    if (h !== was) { if (tops[i] + was <= scrollY) shift += h - was; size.set(key, h); }
  }
  if (shift) { layout(); scrollBy(0, shift); }
  later();
});
function layout() {
  let top = 0; const want = new Map();
  ITEMS.forEach((_, i) => { const h = heightOf(i); if (top + h >= scrollY - 300 && top <= scrollY + innerHeight + 300) want.set(i, top); top += h; });
  ul.style.height = top + 'px';
  // 滚出去的格子清空，留着装别的卡片
  for (const [i, li] of mounted) if (!want.has(i)) { mounted.delete(i); ro.unobserve(li); li.replaceChildren(); li.removeAttribute('data-index'); pool.push(li); }
  for (const [i, y] of want) {
    let li = mounted.get(i);
    if (!li) { li = pool.pop() ?? ul.appendChild(document.createElement('li')); li.dataset.index = i; li.innerHTML = ITEMS[i].html; mounted.set(i, li); ro.observe(li); }
    li.style.transform = 'translateY(' + y + 'px)';
  }
}
addEventListener('scroll', later); addEventListener('resize', later); layout();
// 同一个 <article> 换成正常帖：拿掉标记，补上发布时间，换掉正文（元素还是那一个）
window.__toPost = (id, when, text) => { const a = document.getElementById(id); a.querySelector('.mark').remove(); a.querySelector('.who').insertAdjacentHTML('beforeend', when); a.querySelector('.text span').firstChild.nodeValue = text; };
// 反过来：同一个 <article> 换成广告
window.__toAd = (id, label) => { const a = document.getElementById(id); a.querySelector('.when').remove(); const m = document.createElement('a'); m.className = 'mark'; m.href = a.querySelector('a').href; m.textContent = label; a.querySelector('.corner').prepend(m); };
// 外面那一层还是那一层，里面换成另一条帖子的 <article>
window.__swap = (id, html) => { const wrap = document.getElementById(id).parentElement; document.getElementById(id).remove(); wrap.insertAdjacentHTML('beforeend', html); };
`;

/** 换到简体中文那张广告上的发布时间：还是同一个人，只是有了帖子链接 */
export const X_ADS_REUSED_TIME = time({ ...X_ADS_REUSED, user: H.zh.user });
export const X_ADS_REUSED_ARTICLE = article(X_ADS_REUSED);

export function xAdsPage() {
  return `<!doctype html><html lang="zh-cn"><head><meta charset="utf-8"><title>主页 / X</title><style>${STYLE}</style></head><body><main><div aria-label="时间线"><ul data-virtualized="true"></ul></div></main><script>${SCRIPT}</script></body></html>`;
}
