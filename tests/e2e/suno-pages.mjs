// @ts-check
// e2e 用的仿 Suno（suno.com）页面（由 mock 服务在 /suno/ 下提供，封面在 /sunoimg/ 下）。结构照 2026-12-05 实测的真实页面：
// - 单页应用；页面底部的播放条里，封面和标题都是指向 /song/<歌曲 ID> 的链接，aria-label 是"Playbar: Title for <标题>"
//   （封面那个链接里只有一张图，地址是 cdn2.suno.ai/<ID>.jpeg?width=100），作者是"Playbar: Artist for <名字>"、指向 /@<用户名>，
//   按钮是"Playbar: Play button" / "Playbar: Pause button"（中文界面下也是英文）；
// - 播放器是 <audio id="active-audio-play" crossorigin="anonymous">，片源是解密后的 blob:（真实页面上加密的音频由页面自己解密）；
//   另有一个 <audio id="silent-audio"> 是 Suno 用来解锁自动播放的静音片段；
// - 换歌时播放条先换成新的这首，音频解密好了才载入（这之间 <audio> 的时长还是上一首的）；
// - 歌曲页（/song/<ID>）一打开，播放条上就是这首（停着）；创作页（/create）上没放过歌时播放条是空的；
// - 用户截图里的情况：同一个标题有两个版本（"Countdown 26 - Melancholic UK garage" 5:44 和 6:04），只有歌曲 ID 不同。
// 「下载歌词」（DECISIONS §113）用到的歌曲页主区与详情栏，照 2026-12-18 实测的真实页面：
// - 主区顶上 <h1> 是歌名；"Lyrics"一栏是 <section><div><h3>Lyrics</h3></div><p>歌词原文（white-space: pre-wrap）<button aria-expanded="false">… More</button></p></section>，
//   一打开只放前几行，点"… More"后（页面重画一下）才是全文（按钮变成 aria-expanded="true" 的"Less"）；下面"Styles"一栏也有自己的"… More"；
// - 右边的歌曲详情栏 <aside aria-label="Song details">（播放条右边的 ⓘ 打开）显示的是播放条上的那首（可能不是这一页的歌）：
//   里面有指向 /song/<ID> 的链接、<h3> 歌名，歌词是全文——段落标记是单独的 <h4>，后面跟着 <button aria-label="Copy lyrics to clipboard">；
// - 站内换歌时网址、歌名、歌词一起换。
// 「下载 Style」（DECISIONS §160）用到的 Styles 栏，照 2026-12-31 实测的真实页面：
// - <section><div><h3>Styles</h3><button aria-label="Copy styles to clipboard"></button></div><div><div><div><a href="/style/…">一段</a>, <a>一段</a></div></div>
//   <button aria-expanded="false">... <span>More</span></button></div></section>：逗号和空格是链接之间的文字；
// - 收着时放的不是全文的前半截，而是另一份概括（"synthwave, ballad"），点"… More"后换成全文（按钮变成 aria-expanded="true" 的"Less"）；
//   没有概括的歌一打开就是全文，没有按钮；"排除"的风格也在全文里，前面带一个连字符（U+2011）；
// - 详情栏里的 Styles 是假设的（没实测）：放一份别的字，确认绝不取它。
// "音频"是一段有声音的 WAV（时长按比例缩短）。页面记下自己元素上的点击次数（__nativeClicks），其中点在歌词栏"… More"上的另记一份
// （__moreClicks），点在 Styles 栏"… More"上的也另记一份（__styleMoreClicks），用来确认 TubeMuse 只在下载歌词时点歌词的那一个（DECISIONS §113）、
// 只在下载 Style 时点 Styles 的那一个（§160），别的一概不点。

/** 歌词（原文，弯引号原样；末尾的 [Outro] 下面没有词，和真实页面一样） */
const LYRICS_A =
  '[Intro]\n\n[Chorus]\nTwenty-six seconds and the platform lights\nI’m counting down the trains I didn’t take\nYour voice is static on the night bus\nStill I wait\n\n' +
  '[Verse 1]\nRain on the glass like a skipping beat\n“Don’t be late,” you said, and I was late\nWe were two-step in an empty street\n\n[Outro]';
const LYRICS_B = '[Verse 1]\nSame title, other take\nThe garage beat is slower here\n\n[Chorus]\nCountdown, countdown';
const LYRICS_C = '[Intro]\nError four-oh-four, the page is gone\n\n[Chorus]\nPage not found, page not found';

/** Styles 全文：词序、逗号、分号、大小写都要原样；"排除"的带 U+2011 */
const STYLE_A = "Melancholic UK garage, 130 BPM; swung 2-step, close-mic'd Female alto, with tape hiss; Rhodes, sub-bass, ‑EDM drop, ‑happy";
const STYLE_B = 'UK garage, slower take, dusty drums';
const STYLE_C = 'doo-wop, 404 blues, barbershop harmonies';
const STYLE_D = 'Rain loop, ambient, no vocals';

/** 同名的两个版本（真实时长 5:44、6:04，这里缩成 34 秒、36 秒）和另一首；第四首是纯音乐（歌曲页上没有歌词那一栏，不进播放条和列表） */
export const SUNO_SONGS = [
  { id: '3f2a1b9c-0d4e-4f5a-8b6c-7d8e9f0a1b2c', title: 'Countdown 26 - Melancholic UK garage', author: 'Anna Su', handle: 'annasu82', seconds: 34, lyrics: LYRICS_A, style: STYLE_A, tags: 'uk garage, melancholic' },
  { id: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d', title: 'Countdown 26 - Melancholic UK garage', author: 'Anna Su', handle: 'annasu82', seconds: 36, lyrics: LYRICS_B, style: STYLE_B, tags: '' },
  { id: '226e9571-0e3b-49fd-9432-3eb2f4d66597', title: 'Page Not Found', author: 'dweb', handle: 'dwebsuno', seconds: 16, lyrics: LYRICS_C, style: STYLE_C, tags: 'doo-wop' },
];
/** 纯音乐：只有歌曲页 */
export const SUNO_INSTRUMENTAL = { id: '9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d', title: 'Rain Loop (Instrumental)', author: 'Anna Su', handle: 'annasu82', seconds: 12, lyrics: '', style: STYLE_D, tags: 'ambient' };

/** 歌词栏折叠着时露出的前几行（真实页面上大约是第一段） */
const LYRICS_PREVIEW_LINES = 7;

const esc = (/** @type {string} */ s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
const cover = (/** @type {string} */ id) => `/sunoimg/${id}.jpeg?width=100`;

/** 播放条（照真实页面：封面链接、标题链接、作者链接、上一首 / 播放 / 下一首按钮） */
function bar(/** @type {(typeof SUNO_SONGS)[number]} */ s, /** @type {boolean} */ playing) {
  const label = `Playbar: Title for ${esc(s.title)}`;
  return (
    `<div class="playbar"><div class="pb-left">` +
    `<a aria-label="${label}" href="/suno/song/${s.id}"><img alt="" width="48" height="48" src="${cover(s.id)}"></a>` +
    `<div class="pb-text"><a aria-label="${label}" href="/suno/song/${s.id}">${esc(s.title)}</a>` +
    `<a aria-label="Playbar: Artist for ${esc(s.author)}" href="/suno/@${s.handle}">${esc(s.author)}</a></div></div>` +
    `<div class="pb-controls"><button aria-label="Playbar: Previous button">⏮</button><button aria-label="Playbar: ${playing ? 'Pause' : 'Play'} button">${playing ? '⏸' : '▶'}</button>` +
    `<button aria-label="Playbar: Next button">⏭</button></div></div>`
  );
}

/** "我的歌"列表：同名的两首各占一行，只有封面和时长不同 */
const LIST =
  `<div class="clips">` +
  SUNO_SONGS.map(
    (s) =>
      `<div class="clip-row" data-clip-id="${s.id}"><a href="/suno/song/${s.id}"><img alt="" width="40" height="40" src="${cover(s.id)}"></a>` +
      `<a href="/suno/song/${s.id}">${esc(s.title)}</a><span>0:${s.seconds}</span><button aria-label="Play ${esc(s.title)}">▶</button><button aria-label="More options">⋯</button></div>`,
  ).join('') +
  `</div>`;

/** 一段 Styles 文字：逗号隔开的每一段是一个链接，逗号和空格是链接之间的文字 */
const styleLinks = (/** @type {string} */ t) => t.split(', ').map((x) => `<a title="${esc(x)}" href="/suno/style/${encodeURIComponent(x)}">${esc(x)}</a>`).join(', ');

/**
 * "Styles"一栏。mode：'' 照真实页面；'odd' 按钮上的字认不出（Suno 改版）；'plain' "… More"不再是按钮；'missing' 没有这一栏；
 * 'empty' 有标题没正文；'lyrics' 这一栏里放的是歌词
 */
function stylesColumn(/** @type {{ style: string; tags: string; lyrics: string }} */ s, /** @type {boolean} */ open, /** @type {string} */ mode) {
  if (mode === 'missing') return '';
  const head = `<div class="head"><h3>Styles</h3><button type="button" aria-label="Copy styles to clipboard"><span aria-hidden="true"></span>⧉</button></div>`;
  if (mode === 'empty') return `<section class="styles">${head}<div></div></section>`;
  if (mode === 'lyrics') return `<section class="styles">${head}<div style="white-space: pre-wrap">${esc(s.lyrics)}</div></section>`;
  const full = open || !s.tags;
  const more = mode === 'plain' ? `<span>... More</span>` : `<button type="button" aria-expanded="${open}"><span aria-hidden="true"></span><span>${open ? 'Less' : mode === 'odd' ? '▾' : '... <span>More</span>'}</span></button>`;
  return `<section class="styles">${head}<div><div><div>${styleLinks(full ? s.style : s.tags)}</div></div>${s.tags ? ` ${more}` : ''}</div></section>`;
}

/** 歌曲页主区：歌名、"Lyrics"一栏（折叠 / 展开）、"Styles"一栏（也有自己的"… More"） */
function songMain(/** @type {{ title: string; lyrics: string; style: string; tags: string }} */ s, /** @type {boolean} */ expanded, /** @type {string} */ preview, /** @type {string} */ moreLabel, /** @type {boolean} */ styleOpen, /** @type {string} */ styleMode) {
  const lyrics = s.lyrics
    ? `<section class="lyrics"><div class="head"><h3>Lyrics</h3></div><p style="white-space: pre-wrap">${esc(expanded ? s.lyrics : preview)}<!-- --> ` +
      `<button type="button" aria-expanded="${expanded}"><span aria-hidden="true"></span><span>${expanded ? 'Less' : moreLabel}</span></button></p></section>`
    : '';
  return (
    `<div class="song-page"><header><img alt="" width="96" height="96"><div><h1>${esc(s.title)}</h1><button aria-label="Edit title">✎</button></div></header>` +
    `${lyrics}${stylesColumn(s, styleOpen, styleMode)}<section class="comments"><h3>Comments</h3><p>No comments yet!</p></section></div>`
  );
}

/** 右边的歌曲详情栏：播放条上的那首；歌词是全文，段落标记是单独的 <h4> */
function details(/** @type {{ id: string; title: string; lyrics: string }} */ s) {
  const body = s.lyrics
    .split('\n')
    .map((l) => (/^\[.*\]$/.test(l) ? `<h4 class="inline">${esc(l)}</h4>` : esc(l)))
    .join('\n');
  return (
    `<aside aria-label="Song details"><button aria-label="Close">×</button><a href="/suno/song/${s.id}?show_comments=true">💬 0</a><h3>${esc(s.title)}</h3>` +
    `<div class="details-lyrics"><div>${body}</div><button title="Copy lyrics to clipboard" aria-label="Copy lyrics to clipboard">⧉</button></div>` +
    `<section><h4>Styles</h4><p>details-panel style of ${esc(s.title)}</p></section><a href="/suno/song/${s.id}">Open song</a></aside>`
  );
}

const SCRIPT =
  `window.__nativeClicks = 0; document.addEventListener('click', () => window.__nativeClicks++, true);` +
  `const SONGS = ${JSON.stringify([...SUNO_SONGS, SUNO_INSTRUMENTAL])};` +
  `const styleLinks = ${styleLinks.toString()}; const stylesColumn = ${stylesColumn.toString()}; const songMain = ${songMain.toString()}; const details = ${details.toString()}; const PREVIEW = ${LYRICS_PREVIEW_LINES};` +
  `let pageSong; let expanded = false; let detailsOpen = false; let stuckMore = false; let oddMore = false; let styleOpen = false; let stuckStyle = false; let styleMode = '';` +
  `const preview = (s) => s.lyrics.split('\\n').slice(0, PREVIEW).join('\\n');` +
  `function renderMain() { const m = document.getElementById('main-slot'); if (m) m.innerHTML = pageSong ? songMain(pageSong, expanded, preview(pageSong), oddMore ? '▾' : '... <span>More</span>', styleOpen, styleMode) : ''; }` +
  // 歌词栏的"… More"：点了以后页面重画一下才展开（像 React 那样隔一会儿）；__stuckMore(true) 时点了也不展开
  `window.__moreClicks = 0; document.addEventListener('click', (e) => { const b = e.target instanceof Element ? e.target.closest('.lyrics button') : null;` +
  ` if (!b || b.getAttribute('aria-expanded') !== 'false') return; window.__moreClicks++; if (!stuckMore) setTimeout(() => { expanded = true; renderMain(); }, 40); });` +
  // Styles 栏自己的"… More"：同上；__stuckStyle(true) 时点了也不展开；__moveOnStyle(id) 时点了以后页面换成另一首
  `window.__styleMoreClicks = 0; let moveTo; document.addEventListener('click', (e) => { const b = e.target instanceof Element ? e.target.closest('.styles button[aria-expanded]') : null;` +
  ` if (!b || b.getAttribute('aria-expanded') !== 'false') return; window.__styleMoreClicks++;` +
  ` if (moveTo) { const id = moveTo; moveTo = undefined; setTimeout(() => window.__spaTo(id), 30); } else if (!stuckStyle) setTimeout(() => { styleOpen = true; renderMain(); }, 40); });` +
  `window.__setStyleOpen = (on) => { styleOpen = on; renderMain(); };` +
  `window.__stuckStyle = (on) => { stuckStyle = on; }; window.__styleMode = (m) => { styleMode = m; renderMain(); }; window.__moveOnStyle = (id) => { moveTo = id; };` +
  // Styles 栏一直在变：每 50 毫秒换一次字，持续 ms 毫秒
  `window.__flickerStyle = (ms) => { const a = document.querySelector('.styles a'); const base = a.textContent; let n = 0; const t = setInterval(() => { a.textContent = base + (++n); }, 50); setTimeout(() => { clearInterval(t); a.textContent = base; }, ms); };` +
  // 站内换歌：网址、歌名、歌词、Styles 一起换，换过去的都收着
  `window.__spaTo = (id) => { history.pushState(null, '', '/suno/song/' + id); expanded = false; styleOpen = false; window.__songPage(id); };` +
  `function renderDetails() { document.getElementById('details-slot').innerHTML = detailsOpen && current ? details(current) : ''; }` +
  // 用户自己在页面上展开 / 收起歌词（测试里用页面自己的函数，不算 TubeMuse 的点击）
  `window.__setExpanded = (on) => { expanded = on; renderMain(); };` +
  // "… More"点了不展开（Suno 出毛病）；"… More"按钮上的字认不出（Suno 改版）
  `window.__stuckMore = (on) => { stuckMore = on; };` +
  `window.__oddMore = (on) => { oddMore = on; renderMain(); };` +
  // 用户点了播放条右边的 ⓘ：打开 / 关上详情栏（显示播放条上的那首）
  `window.__details = (open) => { detailsOpen = open; renderDetails(); };` +
  // 歌词栏一直在变（例如正在展开的动画、站内换歌换到一半）：每 50 毫秒换一次字，持续 ms 毫秒
  `window.__flicker = (ms) => { const p = document.querySelector('.lyrics p'); const base = p.firstChild.nodeValue; let n = 0; const t = setInterval(() => { p.firstChild.nodeValue = base + ' ' + (++n); }, 50); setTimeout(() => { clearInterval(t); p.firstChild.nodeValue = base; }, ms); };` +
  `const audio = () => document.getElementById('active-audio-play');` +
  `let current;` +
  `function render(playing) { document.getElementById('playbar-slot').innerHTML = current ? (${bar.toString()})(current, playing) : ''; renderDetails(); }` +
  `const esc = ${esc.toString()}; const cover = ${cover.toString()};` +
  // 播放条先换成这首（音频还没到）
  `window.__switchBar = (id) => { current = SONGS.find((s) => s.id === id); render(false); };` +
  // 音频解密好了：载入、播放，系统媒体控制里也换成这首
  `window.__loadAudio = async () => { const a = audio(); const blob = await (await fetch('/suno/media/' + current.seconds + '.wav')).blob();` +
  ` const loaded = new Promise((r) => a.addEventListener('loadeddata', r, { once: true })); a.src = URL.createObjectURL(blob); await loaded;` +
  ` navigator.mediaSession.metadata = new MediaMetadata({ title: current.title, artist: current.author, artwork: [{ src: location.origin + '/sunoimg/' + current.id + '.jpeg?width=100' }] });` +
  ` await a.play(); render(true); };` +
  `window.__play = async (id) => { window.__switchBar(id); await new Promise((r) => setTimeout(r, 300)); await window.__loadAudio(); };` +
  `window.__pause = () => { audio().pause(); render(false); };` +
  `window.__resume = async () => { await audio().play(); render(true); };` +
  // Suno 改版、播放条认不出来了（按钮和链接都没了 aria-label，歌曲链接换成别的写法），音乐还在放
  `window.__breakBar = () => { document.getElementById('playbar-slot').innerHTML = '<div class="playbar-v2"><span>' + esc(current.title) + '</span><button>⏸</button></div>'; };` +
  `window.__restoreBar = () => render(!audio().paused);` +
  `window.__songPage = (id) => { current = SONGS.find((s) => s.id === id); pageSong = current; renderMain(); render(false); };`;

function page(/** @type {string} */ title, /** @type {string} */ init) {
  return (
    `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>body { margin: 0; font-family: system-ui, sans-serif; } .playbar { position: fixed; bottom: 0; left: 0; right: 0; display: flex; gap: 12px; padding: 8px; background: #111; color: #eee; } a { color: inherit; }</style></head>` +
    `<body><main><div id="main-slot"></div>${LIST}</main><div id="details-slot"></div><div id="playbar-slot"></div>` +
    `<audio id="silent-audio" preload="none"></audio><audio id="active-audio-play" crossorigin="anonymous"></audio>` +
    `<script>${SCRIPT}${init}</script></body></html>`
  );
}

/** /suno/media/<秒数>.wav：这段"音频"有多少秒；不是媒体路径返回 undefined */
export function sunoMediaSeconds(/** @type {string} */ path) {
  const m = /^\/suno\/media\/(\d+)\.wav$/.exec(path);
  return m ? Number(m[1]) : undefined;
}

/** @param {string} path /suno/ 开头的路径；认不出的返回 undefined（mock 回 404） */
export function sunoPage(path) {
  if (path === '/suno/create') return page('Create | Suno', '');
  const m = /^\/suno\/song\/([0-9a-f-]{36})$/.exec(path);
  const song = m ? [...SUNO_SONGS, SUNO_INSTRUMENTAL].find((s) => s.id === m[1]) : undefined;
  return song ? page(`${song.title} by ${song.author} | Suno`, `window.__songPage(${JSON.stringify(song.id)});`) : undefined;
}

/** /sunoimg/<ID>.jpeg：封面（一张小图；只认这几首的） */
export const isSunoCover = (/** @type {string} */ path) => [...SUNO_SONGS, SUNO_INSTRUMENTAL].some((s) => path === `/sunoimg/${s.id}.jpeg`);
