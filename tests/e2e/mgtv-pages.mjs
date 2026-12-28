// @ts-check
// e2e 用的仿芒果TV（www.mgtv.com）页面（由 mock 服务在 /mgtv/ 下提供）。结构照 2026-12-28 实测的真实播放页：
// - 播放页是 /b/<专辑ID>/<视频ID>.html，后面带着 fpa、fpos、lastp 这些来源标记；换集（history.pushState，不重新加载）时网址和标题马上换成那一集的；
// - 播放器：div#mgtv-player-wrap.m-player-h5-new > div.mango-player，里面一层一层的自定义元素；正片的 <video> 在内核层
//   mango-kernel-layer.mango-layer.mango-kernel-layer > div.kernel-video-element 里，同源的 blob: 流；弹幕、字幕、控制条是别的层；
// - 广告层 mango-ad-layer 里有两个 div.as_stages-wrapper，平时空着；
// - 页面标题：剧集"<剧名> 第N集 - 芒果TV-天生青春"，首页"芒果TV-天生青春"。
// 广告放着时的样子没有实测到，照播放器自己公开的广告脚本（pc-player-sdk 3.4.3）的写法：片头、片中的贴片广告都在
// div.as_stage-item.as_stage-item--video 里，自己另建一个 <video class="as_paster_video">，放完整块撤掉；片头广告放完才给正片装片源
// （这里做成那时正片的 <video> 还没放进页面）；片中广告前几秒先出现只有倒计时（.as_mid-player_timer）的一块，正片还在放；
// 暂停广告在另一类（as_stage-item--pause，没有 --video）里。
// "视频"是一段有声音的 WAV。页面记下自己元素上的点击次数，用来确认 TubeMuse 从不点播放器或别的按钮。

/** 用户举的例子：《美顺与长生》第 1 集（查询参数是来源标记，都不该进记录） */
export const MGTV_ALBUM = '801520';
export const MGTV_EP1 = { id: '24931282', query: '?fpa=1684&fpos=&lastp=ch_home', title: '美顺与长生 第1集', seconds: 30 };
/** 换到的那一集（ID 是编的） */
export const MGTV_EP2 = { id: '24931299', title: '美顺与长生 第2集', seconds: 25 };
/** 片头广告、片中广告、暂停广告、首页预览：时长和哪一集正片都不一样 */
export const MGTV_AD_SECONDS = 6;
export const MGTV_MID_AD_SECONDS = 5;
export const MGTV_PAUSE_AD_SECONDS = 7;
export const MGTV_PREVIEW_SECONDS = 9;

const HOME_TITLE = '芒果TV-天生青春';
const docTitle = (/** @type {string} */ t) => `${t} - 芒果TV-天生青春`;
const path = (/** @type {string} */ id) => `/mgtv/b/${MGTV_ALBUM}/${id}.html`;
const FILL = 'position: absolute; top: 0; left: 0; width: 100%; height: 100%;';

const PLAYER =
  `<div id="mgtv-player-wrap" class="m-player-h5-new" style="position: relative; width: 898px; height: 505px; background: #000"><div class="mango-player" style="${FILL}">` +
  `<mango-kernel-layer class="mango-layer mango-kernel-layer" style="${FILL}"><div class="kernel-video-element" style="width: 100%; height: 100%"></div></mango-kernel-layer>` +
  `<mango-danmaku-layer class="mango-layer mango-danmaku-layer" style="${FILL} pointer-events: none"><span>弹幕弹幕</span></mango-danmaku-layer>` +
  `<mango-ad-layer class="mango-layer mango-ad-layer" style="${FILL} pointer-events: none"><div class="as_stages-wrapper" id="mg-stages"></div><div class="as_stages-wrapper"></div></mango-ad-layer>` +
  `<mango-control-layer class="mango-layer mango-control-layer" style="position: absolute; left: 0; right: 0; bottom: 0; height: 60px"><button id="mg-play">播放</button><button id="mg-next">下一集</button></mango-control-layer>` +
  `</div></div>`;

const SCRIPT =
  `window.__nativeClicks = 0; document.addEventListener('click', () => window.__nativeClicks++, true);` +
  `const main = () => document.querySelector('.mango-kernel-layer video'); window.__main = main;` +
  `const stages = () => document.getElementById('mg-stages');` +
  `const load = async (v, seconds) => { const blob = await (await fetch('/mgtv/media/' + seconds + '.wav')).blob();` +
  ` const loaded = new Promise((r) => (v.onloadeddata = r)); v.src = URL.createObjectURL(blob); await loaded; };` +
  // 广告层里放一块：kind 是哪一类，seconds 有值时里面另建一个在放的广告 <video>
  `const stage = async (kind, inner, seconds) => {` +
  ` const s = document.createElement('div'); s.className = 'as_stage-item as_stage-item--' + kind; s.style.cssText = ${JSON.stringify(FILL)}; s.innerHTML = inner; stages().append(s);` +
  ` if (seconds) { const v = document.createElement('video'); v.className = 'as_paster_video'; v.loop = true; v.style.cssText = 'width: 100%; height: 100%'; s.prepend(v); await load(v, seconds); await v.play(); } };` +
  `const clearStages = () => { stages().innerHTML = ''; };` +
  // 正片：新建一个 <video> 放进内核层
  `window.__startMain = async (seconds) => { const v = document.createElement('video'); v.playsInline = true; v.style.cssText = 'width: 100%; height: 100%';` +
  ` document.querySelector('.kernel-video-element').replaceChildren(v); await load(v, seconds); return v.play(); };` +
  // 片头广告：正片的 <video> 还没有；广告放完整块撤掉，正片才来
  `window.__preroll = () => stage('video', '<div class="as_paster_ui">广告 15 秒 会员跳过广告</div>', ${MGTV_AD_SECONDS});` +
  `window.__endPreroll = () => { clearStages(); return window.__startMain(${MGTV_EP1.seconds}); };` +
  // 片中广告：先只有倒计时（正片还在放），再是广告自己的 <video>（正片停着等），放完正片接着放
  `window.__midCountdown = () => stage('video', '<div class="as_mid-player_timer">即将进入广告 5s</div>');` +
  `window.__midroll = async () => { clearStages(); main().pause(); await stage('video', '<div class="as_paster_ui">广告 5 秒</div>', ${MGTV_MID_AD_SECONDS}); };` +
  `window.__endMidroll = () => { clearStages(); return main().play(); };` +
  // 暂停广告：在另一类里，里面也有一个在放的广告 <video>
  `window.__pauseWithAd = async () => { main().pause(); await stage('pause', '<div class="as-pause">广告</div>', ${MGTV_PAUSE_AD_SECONDS}); };` +
  `window.__closePauseAd = clearStages;` +
  // 换集：网址和标题马上换成那一集的，页面不重新加载
  `window.__nextEpisode = async () => { main().pause(); history.pushState(null, '', ${JSON.stringify(path(MGTV_EP2.id))}); document.title = ${JSON.stringify(docTitle(MGTV_EP2.title))};` +
  ` return window.__startMain(${MGTV_EP2.seconds}); };` +
  // 受版权保护的正片：播放器给这个 <video> 挂上密钥（这里用浏览器自带的 Clear Key，片源本身没有加密）
  `window.__protect = async () => {` +
  ` const access = await navigator.requestMediaKeySystemAccess('org.w3.clearkey', [{ initDataTypes: ['webm', 'keyids', 'cenc'], audioCapabilities: [{ contentType: 'audio/webm; codecs="opus"' }], videoCapabilities: [{ contentType: 'video/webm; codecs="vp8"' }] }]);` +
  ` await main().setMediaKeys(await access.createMediaKeys()); return !!main().mediaKeys; };`;

const page = (/** @type {string} */ title, /** @type {string} */ body, /** @type {string} */ script) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><meta name="description" content="简介简介">` +
  `<style>body { margin: 0; font-family: system-ui, sans-serif; background: #111; color: #eee; }</style></head>` +
  `<body><div id="app">${body}</div><script>${SCRIPT}${script}</script></body></html>`;

/** /mgtv/media/<秒数>.wav：这段"视频"有多少秒；不是媒体路径返回 undefined */
export function mgtvMediaSeconds(/** @type {string} */ p) {
  const m = /^\/mgtv\/media\/(\d+)\.wav$/.exec(p);
  return m ? Number(m[1]) : undefined;
}

/** @param {string} p /mgtv/ 开头的路径（不含查询参数）；认不出的返回 undefined（mock 回 404） */
export function mgtvPage(p) {
  if (p === path(MGTV_EP1.id)) return page(docTitle(MGTV_EP1.title), `${PLAYER}<div class="episode-list"><a id="mg-ep1">1</a><a id="mg-ep2">2</a></div>`, `window.__ready = window.__preroll();`);
  // 首页：顶上有一个自动播放的预览，没有播放页的播放器
  if (p === '/mgtv/') {
    return page(
      HOME_TITLE,
      `<div class="home-preview"><video muted loop playsinline style="width: 640px; height: 360px"></video></div><a href="${path(MGTV_EP1.id)}${MGTV_EP1.query}">美顺与长生</a>`,
      `window.__previewReady = (async () => { const v = document.querySelector('.home-preview video'); await load(v, ${MGTV_PREVIEW_SECONDS}); await v.play(); })();`,
    );
  }
  return undefined;
}
