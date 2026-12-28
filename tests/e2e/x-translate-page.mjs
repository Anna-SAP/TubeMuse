// @ts-check
// 悬停翻译（DECISIONS §134）用的仿 X 首页时间线：/xpage/home?tl=tr。卡片结构照登录后的真实页面（见 x-timeline-pages.mjs 的 X_TL_BARE）：
// 没有任何 data-testid、没有 <time>；正文是 div[dir][lang]，很短的不带 lang；链接、@提及、话题标签是正文里的 <a>；引用是 role="link" 的块。
// 时间线在页面左边、宽 600：窗口宽时右边放得下浮层，窄时放不下。

export const X_TR_PATH = '/xpage/home?tl=tr';

/** @typedef {{ id: string; el: string; user: string; name: string; lang?: string; html: string; quote?: { id: string; user: string; name: string; lang: string; text: string }; replyTo?: string; media?: number }} TrCard */
const a = (/** @type {string} */ text, /** @type {string} */ path) => `<a href="/xpage/${path}">${text}</a>`;

/** @satisfies {Record<string, TrCard>} */
export const X_TR = {
  en: { id: '2130000000000000701', el: 'tr-en', user: 'tr_english', name: 'English Author', lang: 'en', html: `<span>Models are getting &lt;b&gt;cheaper&lt;/b&gt;, says </span>${a('@some_lab', 'some_lab')}<span> today.\nSecond line.</span> ${a('#OpenWeights', 'hashtag/OpenWeights')} ${a('example.com/post…', 'link')}` },
  zh: { id: '2130000000000000702', el: 'tr-zh', user: 'tr_chinese', name: '中文作者', lang: 'zh', html: '<span>这一条本来就是中文。</span>' },
  short: { id: '2130000000000000703', el: 'tr-short', user: 'tr_short', name: 'Short', html: '<span>Ship it</span>' },
  quote: { id: '2130000000000000704', el: 'tr-quote', user: 'tr_quoter', name: 'Quoter', lang: 'en', html: '<span>This is a big deal.</span>', quote: { id: '2130000000000000804', user: 'tr_quoted', name: '引用された人', lang: 'ja', text: 'これは引用の本文です。' } },
  ja: { id: '2130000000000000705', el: 'tr-ja', user: 'tr_japanese', name: '日本の人', lang: 'ja', html: '<span>今日はいい天気ですね。</span>' },
  slow: { id: '2130000000000000706', el: 'tr-slow', user: 'tr_slow', name: 'Slow', lang: 'en', html: '<span>SLOW post that takes a while.</span>' },
  reply: { id: '2130000000000000707', el: 'tr-reply', user: 'tr_replier', name: 'Replier', lang: 'en', html: '<span>I agree with this one.</span>', replyTo: 'tr_origin' },
};
/** 术语表（DECISIONS §135）用的另一页：/xpage/home?tl=tg。页面在 document 上挂着单键快捷键（记下收到几次）。标成法语：英语的翻译器前一部分已经建过、后台留着用，换一对才会用上这一部分的假翻译 */
export const X_TG_PATH = '/xpage/home?tl=tg';
/** @satisfies {Record<string, TrCard>} */
export const X_TG = {
  llm: { id: '2130000000000000901', el: 'tg-llm', user: 'tg_llm', name: 'LLM Person', lang: 'fr', html: '<span>An LLM can run many agents.</span>' },
  broken: { id: '2130000000000000902', el: 'tg-broken', user: 'tg_broken', name: 'Broken', lang: 'fr', html: '<span>BROKEN prompt</span>' },
  ea: { id: '2130000000000000903', el: 'tg-ea', user: 'tg_ea', name: 'EA Person', lang: 'fr', html: '<span>All part of the EA-fueled marketing plan.</span>' },
};
/** 疑似俚语提醒（DECISIONS §138）用的另一页：/xpage/home?tl=ts。标成西班牙语：一来 X 常把一个词的英语帖标错语言，二来换一对语言才会用上这一部分的假翻译 */
export const X_TS_PATH = '/xpage/home?tl=ts';
/** @satisfies {Record<string, TrCard>} */
export const X_TS = {
  banger: { id: '2130000000000000911', el: 'ts-banger', user: 'ts_banger', name: 'Banger Person', lang: 'es', html: '<span>Banger.</span>' },
  plain: { id: '2130000000000000912', el: 'ts-plain', user: 'ts_plain', name: 'Plain', lang: 'es', html: '<span>Nothing to see here.</span>' },
  late: { id: '2130000000000000913', el: 'ts-late', user: 'ts_late', name: 'Late', lang: 'es', html: '<span>so much rizz today</span>' },
  wordy: { id: '2130000000000000914', el: 'ts-wordy', user: 'ts_wordy', name: 'Wordy', lang: 'es', html: '<span>they are delulu again</span>' },
};
/**
 * 浮层放得下就不滚动（DECISIONS §149）用的另一页：/xpage/home?tl=tf。标成意大利语，理由同上。
 * long 照用户截图里那条：好几段短句，下面跟着一大张图，卡片比屏幕还高，上面只剩一窄条；huge 的译文比整个屏幕还高（不超过一条最多译的字数）
 */
export const X_TF_PATH = '/xpage/home?tl=tf';
/** @satisfies {Record<string, TrCard>} */
export const X_TF = {
  first: { id: '2130000000000000931', el: 'tf-first', user: 'tf_first', name: 'First', lang: 'it', html: '<span>Short one.</span>' },
  long: { id: '2130000000000000932', el: 'tf-long', user: 'tf_long', name: 'Long Person', lang: 'it', html: `<span>${['This is HOW you run millions of them.', '100 of them pause and resume without losing context.', 'All sharing just 20 workers on one substrate.', '100% open source.', 'The link is below.'].join('\n\n')}</span>`, media: 700 },
  huge: { id: '2130000000000000933', el: 'tf-huge', user: 'tf_huge', name: 'Huge Person', lang: 'it', html: `<span>${Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1}: twenty workers share one substrate and nobody loses any context.`).join('\n\n')}</span>` },
};
/** 解读「存为 PNG」（DECISIONS §139）用的另一页：/xpage/home?tl=sv。标成德语，理由同上 */
export const X_SV_PATH = '/xpage/home?tl=sv';
/** @satisfies {Record<string, TrCard>} */
export const X_SV = {
  de: { id: '2130000000000000921', el: 'sv-de', user: 'sv_german', name: 'Save Person', lang: 'de', html: '<span>Reading &lt;b&gt;old&lt;/b&gt; code 👩🏽‍💻 is fun.</span>', quote: { id: '2130000000000000922', user: 'sv_quoted', name: 'Quoted Person', lang: 'de', text: 'An LLM and an LLM.' } },
  zh: { id: '2130000000000000923', el: 'sv-zh', user: 'sv_chinese', name: '中文作者', lang: 'zh', html: '<span>这一条是中文。</span>' },
  bad: { id: '2130000000000000924', el: 'sv-bad', user: 'sv_bad', name: '难解读的', lang: 'zh', html: '<span>大模型对这条会给出不完整的回答。</span>' },
};
/** 假搜索对「作者背景」的回答：等 ready 放行才答（测"还在查"的时候） */
export const xAuthorGate = { ready: Promise.resolve() };
/** 假大模型对「解释」的回答：等 ready 放行才答（测连点、迟到的结果） */
export const xSlangGate = { ready: Promise.resolve() };
export function xSlangAnswer(/** @type {string} */ user) {
  const { word } = JSON.parse(user.slice(user.indexOf('\n') + 1));
  return word === 'delulu' ? { meaning: '自嘲式地说人沉浸在幻想里', suggestion: '他们又一次陷入了自己编织出来的不切实际的美好幻想之中' } : { meaning: `<b>「${word}」</b>在这里是夸它非常出色`, suggestion: '神作' };
}
/**
 * 假大模型译一条帖子（DECISIONS §142、§143，Firefox）：夹一段像 HTML 的字，后面照抄原文。双数号的术语标签丢掉、只留原词——
 * 真实的便宜模型就这么干过；译法一律不写，换不换得上全看程序
 */
export function xTranslateAnswer(/** @type {string} */ user) {
  const { parts } = /** @type {{ parts: { id: string; text: string }[] }} */ (JSON.parse(user.slice(user.indexOf('\n') + 1)));
  return { parts: parts.map((p) => ({ id: p.id, text: `<i>大模型</i>译的${p.id === 'quote' ? '引用' : '正文'}：${p.text.replace(/<\/?t\d*[02468]>/g, '')}` })) };
}
export const X_TR_REUSED = { id: '2130000000000000799', user: 'tr_reused', text: 'A different post now.' };

const PIC = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';

/** @param {TrCard} c */
function card(c) {
  const link = (/** @type {string} */ inner) => `<a href="/xpage/${c.user}">${inner}</a>`;
  const btn = (/** @type {string} */ label) => `<div><button aria-label="${label}" type="button"><span>1</span></button></div>`;
  const q = c.quote;
  return (
    `<div><article role="none" id="${c.el}"><div class="row"><div class="left"><div class="pic"></div></div><div class="right"><div>` +
    `<div class="headrow"><div class="head"><div><div>${link(`<img src="${PIC}" width="20" height="20">`)}</div><div><span>${link(`<div dir="ltr">${c.name}</div>`)}</span><span>${link(`<span dir="ltr">@${c.user}</span>`)}</span></div></div>` +
    `<span><a href="/xpage/${c.user}/status/${c.id}">55分钟</a></span></div><div><button aria-label="更多" type="button">…</button></div></div>` +
    (c.replyTo ? `<div>回复 <a href="/xpage/${c.replyTo}"><span dir="ltr">@${c.replyTo}</span></a></div>` : '') +
    `<div dir="auto" class="text"${c.lang ? ` lang="${c.lang}"` : ''}>${c.html}</div></div>` +
    (q ? `<div><div class="quote" role="link" tabindex="0"><div><div dir="ltr">${q.name}</div><span dir="ltr">@${q.user}</span><span>·</span><span>1小时</span></div><div dir="auto" lang="${q.lang}"><span>${q.text}</span></div></div></div>` : '') +
    (c.media ? `<div style="height: ${c.media}px; background: #e4e9ec; border-radius: 16px; margin-top: 12px"></div>` : '') +
    `<div><div role="group" class="actions">${btn('回复')}${btn('转帖')}${btn('喜欢')}</div></div></div></div></article></div>`
  );
}

const STYLE = `
body { margin: 0; font-family: system-ui, sans-serif; font-size: 15px; background: rgb(255, 255, 255); }
#timeline { width: 600px; }
article { display: block; padding: 12px 16px; border-bottom: 1px solid rgb(239, 243, 244); }
.row { display: flex; } .left { width: 40px; margin-right: 8px; flex: none; } .right { flex: 1; min-width: 0; }
.pic { width: 40px; height: 40px; border-radius: 50%; background-image: linear-gradient(#ccd, #ccd); }
.headrow, .head, .head > div, .actions { display: flex; justify-content: space-between; gap: 4px; }
.text { white-space: pre-wrap; } .quote { border: 1px solid rgb(207, 217, 222); border-radius: 16px; padding: 12px; margin-top: 12px; }
#tail { height: 2000px; }
`;

const SCRIPT = `
window.__nativeClicks = 0; window.__logs = 0; window.__keys = [];
for (const capture of [true, false]) document.addEventListener('keydown', (e) => window.__keys.push(e.key), capture);
document.addEventListener('click', (e) => { if (!(e.target instanceof Element && e.target.closest('[data-tubemuse]'))) window.__nativeClicks++; }, true);
for (const k of ['log', 'info', 'warn', 'error', 'debug']) { const orig = console[k]; console[k] = (...a) => { window.__logs++; orig.apply(console, a); }; }
// X 复用元素：同一个 <article> 换成另一条帖子
window.__reuse = (el, user, id, text) => { const art = document.getElementById(el);
  art.querySelector('a[href*="/status/"]').setAttribute('href', '/xpage/' + user + '/status/' + id); art.querySelector('.text span').textContent = text; };
`;

/** @param {Record<string, TrCard>} [cards] */
export function xTranslatePage(cards = X_TR) {
  return (
    `<!doctype html><html><head><meta charset="utf-8"><title>主页 / X</title><style>${STYLE}</style></head>` +
    `<body><div id="timeline">${Object.values(cards).map(card).join('')}</div><div id="tail"></div><script>${SCRIPT}</script></body></html>`
  );
}

/** 「回复」预览会取一次那条回复自己的帖子页：给一页认不出会话数据的（预览照实写"原帖取不到"），别的路径不认 */
export const xTranslateStatusPage = (/** @type {string} */ path) => (path === `/xpage/${X_TR.reply.user}/status/${X_TR.reply.id}` ? '<!doctype html><title>X</title>' : undefined);

/** 在页面里量一个浮层放成什么样（DECISIONS §149）。Firefox 那边整段当文字送进去跑，所以不能用外面的东西 */
export function xTipSpot(/** @type {Element} */ el) {
  const tip = /** @type {HTMLElement} */ (el);
  const r = tip.getBoundingClientRect();
  const form = tip.querySelector('[data-tip-term]')?.getBoundingClientRect();
  const root = /** @type {ShadowRoot} */ (tip.getRootNode());
  const text = /** @type {Element} */ (root.host.closest('article')).querySelector('.text')?.getBoundingClientRect();
  const focus = /** @type {HTMLInputElement | null} */ (root.activeElement);
  return {
    left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height),
    onScreen: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
    hidden: tip.scrollHeight - tip.clientHeight, scrolled: Math.round(tip.scrollTop), view: innerHeight,
    offText: !text || r.top >= text.bottom || r.bottom <= text.top || r.left >= text.right || r.right <= text.left,
    form: !!form && form.top >= r.top && form.bottom <= r.bottom, focus: focus?.placeholder,
  };
}

/** 浮层的绿框（DECISIONS §147）该是什么样：四条边一样粗、一样颜色 */
export const X_TIP_FRAME = { light: '4px solid rgb(16, 137, 62)', dark: '4px solid rgb(46, 189, 98)' };
/**
 * 在页面里量一个浮层：四条边、圆角、有没有阴影；换回原来的 1 像素边和 10 / 12 内边距再量一遍（全高的、矮到要滚动的各一次），
 * same = 浮层的位置和大小、每一样内容的位置和大小、能滚多远都没差。Firefox 那边整段当文字送进去跑，所以不能用外面的东西
 */
export function xTipFrame(/** @type {Element} */ el) {
  const tip = /** @type {HTMLElement} */ (el);
  const css = getComputedStyle(tip);
  const frame = [...new Set(['top', 'right', 'bottom', 'left'].map((k) => ['width', 'style', 'color'].map((p) => css.getPropertyValue(`border-${k}-${p}`)).join(' ')))].join(' / ');
  const { borderTopLeftRadius: radius } = css;
  const shadow = css.boxShadow !== 'none';
  const measure = () => {
    const boxes = [tip, ...tip.querySelectorAll('*')].map((e) => e.getBoundingClientRect()).map((r) => [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 100) / 100).join());
    return [...boxes, tip.scrollHeight - tip.clientHeight].join(' ');
  };
  const was = tip.style.cssText;
  const look = (/** @type {string} */ extra) => {
    tip.style.cssText = `${was}; ${extra}`;
    return measure();
  };
  const OLD = 'border-width: 1px; padding: 10px 12px;';
  const same = look('') === look(OLD) && look('max-height: 48px') === look(`max-height: 48px; ${OLD}`);
  tip.style.cssText = was;
  return { frame, radius, shadow, same };
}
/** 量出来的对不对 */
export const xTipFrameOk = (/** @type {ReturnType<typeof xTipFrame>} */ f, /** @type {'light' | 'dark'} */ theme = 'light') => f.frame === X_TIP_FRAME[theme] && f.radius === '12px' && f.shadow && f.same;
