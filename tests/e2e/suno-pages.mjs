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
// "音频"是一段有声音的 WAV（时长按比例缩短）。页面记下自己元素上的点击次数，用来确认 TubeMuse 从不点 Suno 的按钮。

/** 同名的两个版本（真实时长 5:44、6:04，这里缩成 34 秒、36 秒）和另一首 */
export const SUNO_SONGS = [
  { id: '3f2a1b9c-0d4e-4f5a-8b6c-7d8e9f0a1b2c', title: 'Countdown 26 - Melancholic UK garage', author: 'Anna Su', handle: 'annasu82', seconds: 34 },
  { id: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d', title: 'Countdown 26 - Melancholic UK garage', author: 'Anna Su', handle: 'annasu82', seconds: 36 },
  { id: '226e9571-0e3b-49fd-9432-3eb2f4d66597', title: 'Page Not Found', author: 'dweb', handle: 'dwebsuno', seconds: 16 },
];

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

const SCRIPT =
  `window.__nativeClicks = 0; document.addEventListener('click', () => window.__nativeClicks++, true);` +
  `const SONGS = ${JSON.stringify(SUNO_SONGS)};` +
  `const audio = () => document.getElementById('active-audio-play');` +
  `let current;` +
  `function render(playing) { document.getElementById('playbar-slot').innerHTML = current ? (${bar.toString()})(current, playing) : ''; }` +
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
  `window.__songPage = (id) => { current = SONGS.find((s) => s.id === id); render(false); };`;

function page(/** @type {string} */ title, /** @type {string} */ init) {
  return (
    `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>body { margin: 0; font-family: system-ui, sans-serif; } .playbar { position: fixed; bottom: 0; left: 0; right: 0; display: flex; gap: 12px; padding: 8px; background: #111; color: #eee; } a { color: inherit; }</style></head>` +
    `<body><main>${LIST}</main><div id="playbar-slot"></div>` +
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
  const song = m ? SUNO_SONGS.find((s) => s.id === m[1]) : undefined;
  return song ? page(`${song.title} by ${song.author} | Suno`, `window.__songPage(${JSON.stringify(song.id)});`) : undefined;
}

/** /sunoimg/<ID>.jpeg：封面（一张小图；只认这几首的） */
export const isSunoCover = (/** @type {string} */ path) => SUNO_SONGS.some((s) => path === `/sunoimg/${s.id}.jpeg`);
