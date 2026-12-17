// @ts-check
// e2e 用的仿 QQ 音乐网页版（y.qq.com）页面（由 mock 服务在 /qqmusic/ 下提供）。结构照 2026-12-17 实测的真实页面（DECISIONS §111）：
// - 单曲页是 /n/ryqq_v2/songDetail/<歌曲 ID>；服务器出的页面头上有 <link rel="canonical"> 指向这一页（排行榜等别的页面指向它们自己）；
// - 单曲页顶上一块 .mod_data：封面 .data__cover、歌名 h1.data__name_txt（title 属性也是歌名）、歌手 .data__singer 里的
//   a.data__singer_txt（指向 /n/ryqq_v2/singer/<歌手 ID>）、.data__info 里"专辑：<a href=/n/ryqq_v2/albumDetail/<专辑 ID>>"和
//   语种、流派、唱片公司、发行时间几行，再下面是播放、收藏、评论等按钮（.data__actions）和歌词（.mod_lyric）；
// - 单页应用：在站内点进一首歌，网址先换（pushState），歌名、歌手这些要等数据回来才显示——这之间那一块是空的（从排行榜点进来时），
//   或者还是上一首的（从一首换到另一首时，keepOld）；canonical 一直是最初载入的那一页，不跟着换；
// - 页面标题是"歌名 - 歌手 - QQ音乐-千万正版音乐海量无损曲库新歌热歌天天畅听的高品质音乐平台！"。
// 页面记下自己元素上的点击次数，以及每次自己渲染后那一块的样子，用来确认 TubeMuse 从不点、不改 QQ 音乐的页面。

/** 用户截图里的那一首、合唱的一首（两位歌手）、另一首（ID、歌名、歌手、专辑照 2026-12-17 实测的真实页面） */
export const QQ_MUSIC_SONGS = [
  { id: '000UmAJY2n3GsM', title: 'Stupid Cool', singers: [{ name: '던 (DAWN)', mid: '002vblHH3GsPjB' }], album: { name: 'Stupid Cool', mid: '002vPawN1SkuO2' }, lan: '韩语', genre: 'Rap/Hip Hop', company: 'P NATION', date: '2022-06-16' },
  {
    id: '0023yoQL46TVa4',
    title: '错付的深情 (李宗斌&一凡)',
    singers: [
      { name: '李宗斌', mid: '000aLzbB2bG0Xk' },
      { name: '一凡', mid: '0041aBcD3eFgHi' },
    ],
    album: { name: '错付的深情', mid: '003Kd9xQ1aBcDe' },
    lan: '国语',
    genre: 'Pop',
    company: '独立发行',
    date: '2025-03-01',
  },
  { id: '004ceag51jj8Eb', title: '白日梦醒', singers: [{ name: '陈小春', mid: '004DFS271osAwp' }], album: { name: '白日梦醒', mid: '001pXvy74Z5Ka2' }, lan: '粤语', genre: 'Pop', company: 'S.A.', date: '2024-08-08' },
];

export const QQ_MUSIC_BASE = '/qqmusic/n/ryqq_v2/';
export const qqMusicSongPath = (/** @type {string} */ id) => `${QQ_MUSIC_BASE}songDetail/${id}`;
export const QQ_MUSIC_TOPLIST = `${QQ_MUSIC_BASE}toplist/4`;

const esc = (/** @type {string} */ s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
const SITE_TITLE = 'QQ音乐-千万正版音乐海量无损曲库新歌热歌天天畅听的高品质音乐平台！';
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAQAAAAnOwc2AAAAD0lEQVR4AWM4bYwJh7QgANLSYzmZH3ISAAAAAElFTkSuQmCC';

/** 单曲页顶上那一块（照真实页面） */
function songBlock(/** @type {(typeof QQ_MUSIC_SONGS)[number]} */ s) {
  const base = '/qqmusic/n/ryqq_v2/';
  return (
    `<div class="mod_data"><span class="data__cover" id="logo"><img class="data__photo" loading="lazy" src="${PIXEL}" alt="${esc(s.title)}"></span>` +
    `<div class="data__cont"><div class="data__name"><h1 class="data__name_txt" title="${esc(s.title)}">${esc(s.title)}</h1></div>` +
    `<div class="data__singer"><i class="icon_singer sprite"></i>` +
    s.singers.map((x) => `<a class="data__singer_txt" title="${esc(x.name)}" href="${base}singer/${x.mid}">${esc(x.name)}</a>`).join(' / ') +
    `</div><ul class="data__info">` +
    `<li class="data_info__item_song">专辑：<a title="${esc(s.album.name)}" href="${base}albumDetail/${s.album.mid}">${esc(s.album.name)}</a></li>` +
    `<li class="data_info__item_song">语种：<!-- -->${esc(s.lan)} </li><li class="data_info__item_song">流派：<!-- -->${esc(s.genre)} </li>` +
    `<li class="data_info__item_song">唱片公司：<!-- -->${esc(s.company)} </li><li class="data_info__item_song">发行时间：<!-- -->${s.date} </li></ul>` +
    `<div class="data__actions" role="toolbar"><a class="mod_btn_green"><i class="mod_btn_green__icon_play"></i><span class="btn__txt">播放</span></a>` +
    `<a class="mod_btn"><i class="mod_btn__icon_like "></i><span class="btn__txt">收藏</span></a><a class="mod_btn"><i class="mod_btn__icon_comment"></i><span class="btn__txt">评论</span></a>` +
    `<a class="mod_btn"><i class="mod_btn__icon_menu"></i><span class="btn__txt">更多</span></a></div></div></div>` +
    `<div class="detail_layout"><div class="mod_lyric"><h2 class="lyric__tit">歌词</h2><p>（歌词不读）${esc(s.title)} 的第一句</p></div></div>`
  );
}

/** 单曲页数据还没回来：那一块是空的 */
const LOADING = `<div class="mod_data"><div class="data__cont"><div class="data__name"><h1 class="data__name_txt"></h1></div></div></div>`;

/** 排行榜：一排指向单曲页的链接 */
function toplist() {
  return `<div class="mod_toplist"><h1 class="toplist__tit">流行指数榜</h1><ul>${QQ_MUSIC_SONGS.map((s) => `<li><a class="songlist__songname_txt" href="/qqmusic/n/ryqq_v2/songDetail/${s.id}">${esc(s.title)}</a></li>`).join('')}</ul></div>`;
}

const songTitle = (/** @type {(typeof QQ_MUSIC_SONGS)[number]} */ s) => `${s.title} - ${s.singers.map((x) => x.name).join('/')} - ${SITE_TITLE}`;

/** 网址 → 这一页显示什么（单曲页给出歌，别的页面给出排行榜） */
function route(/** @type {string} */ path) {
  const m = /^\/qqmusic\/n\/ryqq_v2\/songDetail\/([0-9A-Za-z]+)\/?$/.exec(path);
  const song = m ? QQ_MUSIC_SONGS.find((s) => s.id === m[1]) : undefined;
  return song ? { song } : { song: undefined };
}

const SCRIPT =
  `window.__nativeClicks = 0; document.addEventListener('click', () => window.__nativeClicks++, true);` +
  `const SONGS = ${JSON.stringify(QQ_MUSIC_SONGS)}; const QQ_MUSIC_SONGS = SONGS; const SITE_TITLE = ${JSON.stringify(SITE_TITLE)};` +
  `const esc = ${esc.toString()}; const PIXEL = ${JSON.stringify(PIXEL)}; const LOADING = ${JSON.stringify(LOADING)};` +
  `const songBlock = ${songBlock.toString()}; const toplist = ${toplist.toString()}; const songTitle = ${songTitle.toString()}; const route = ${route.toString()};` +
  `const main = () => document.getElementById('main');` +
  // 页面自己渲染：记下渲染后的样子（测试拿它和最后的样子比，确认没有别人动过）
  `window.__render = (html) => { main().innerHTML = html; window.__rendered = main().innerHTML; };` +
  `let pending;` +
  // 站内跳转：网址先换；单曲页的数据过 delay 毫秒才回来——这之间那一块是空的，keepOld 时还是上一首的（从一首换到另一首）
  `window.__go = (path, opts = {}) => { history.pushState({}, '', path); show(opts); };` +
  `function show(opts = {}) { if (pending) clearTimeout(pending); pending = undefined; const r = route(location.pathname);` +
  ` if (!r.song) { window.__render(toplist()); document.title = '流行指数榜 - ' + SITE_TITLE; return; }` +
  ` if (!opts.keepOld) window.__render(LOADING);` +
  ` const done = () => { pending = undefined; window.__render(songBlock(r.song)); document.title = songTitle(r.song); };` +
  ` if (opts.delay) pending = setTimeout(done, opts.delay); else done(); }` +
  `window.addEventListener('popstate', () => show({ delay: 300 }));` +
  // 页面上的链接：站内跳转（真实页面上点歌名也是这样，不重新加载）
  `document.addEventListener('click', (e) => { const a = e.target instanceof Element ? e.target.closest('a[href^="/qqmusic/"]') : null; if (!a) return; e.preventDefault(); window.__go(a.getAttribute('href'), { delay: 500 }); });` +
  `window.__rendered = main().innerHTML;`;

/** @param {string} path /qqmusic/ 开头的路径；认不出的返回 undefined（mock 回 404） */
export function qqMusicPage(path) {
  if (!path.startsWith('/qqmusic/n/ryqq_v2/')) return undefined;
  const { song } = route(path);
  if (!song && /\/songDetail\//.test(path)) return undefined;
  const title = song ? songTitle(song) : `流行指数榜 - ${SITE_TITLE}`;
  return (
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(title)}</title>` +
    `<meta property="og:title" content="${esc(title)}"><meta property="og:url" content="${esc(path)}"><link rel="canonical" href="${esc(path)}">` +
    `<style>body { margin: 0; font-family: system-ui, sans-serif; } .mod_header { padding: 8px; background: #31c27c; color: #fff; } .main { padding: 12px; }</style></head>` +
    `<body><div id="app"><div class="mod_header" role="header"><h1 class="qqmusic_title"><a href="/qqmusic/n/ryqq_v2/toplist/4">QQ音乐</a></h1></div>` +
    `<div class="main" id="main">${song ? songBlock(song) : toplist()}</div></div>` +
    `<script>${SCRIPT}</script></body></html>`
  );
}
