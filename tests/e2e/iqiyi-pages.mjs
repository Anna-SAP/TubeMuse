// @ts-check
// e2e 用的仿爱奇艺（www.iqiyi.com）页面（由 mock 服务在 /iqiyi/ 下提供）。结构照 2026-12-12 实测的真实播放页（未登录）：
// - 播放页是 /v_<视频ID>.html，后面带着 e2、qyTrace 这些来源标记；换集（history.pushState，不重新加载）时网址换成那一集的，
//   播放器的 <video> 一直是同一个，只换片源；
// - 播放器：div.iqp-player[data-player-hook="container"] > div#outlayer.iqp-player > div.iqp-player-videolayer > div > video.inner-video，
//   同源的 blob: 流；#outlayer 里另有广告层 div.post-container > div.adUIBox、字幕层 #subtitleContainer；
// - 片头的贴片广告一组好几条，和正片用同一个 <video> 放，一条一个片源，两条之间 <video> 短暂清空；广告的第一帧出来约 0.1 秒后
//   广告层里才出现右上角的倒计时（div.countdown-topright > div.public-time > span.cd-time）和"了解详情"，整组广告期间一直在，放完撤掉；
// - 暂停时弹出"全屏暂停广告"：#outlayer 里多出 div.flash-max1，里面另有一个在放的广告 <video>（video.main-video，不在画面层里），
//   正片的画面层被缩成一小块；按播放器脚本的写法，普通的暂停广告画在 .adUIBox 里（它的标记没实测到，这里放一个不是倒计时的元素代替）；
// - 页面标题：电视剧是"<剧名>-电视剧全集-完整版视频在线观看-爱奇艺"，没有第几集，换集时不变；这一集的名字在 <meta name="keywords"> 里
//   （"爱奇艺, <剧名>, <这一集的名字>, 电视剧, 在线观看, …"），换集后晚一点才更新；页面刚打开的两三秒里标题和关键词都是全站通用的；
// - <body> 下面另有一个空的 <video outer="1">（div.player_outer_video）；
// - 首页顶上自动播放的预览用的是另一种播放器（div#playerInstId > div.iq-mini-player > div.iq-player-cont > video.full）。
// "视频"是一段有声音的 WAV。页面记下自己元素上的点击次数，用来确认 TubeMuse 从不点播放器或别的按钮。

/** 用户举的例子：《终极笔记》（查询参数是来源标记，都不该进记录） */
export const IQIYI_EP1 = {
  id: '1hgyraojqjc',
  query: '?e2=1d4e4a8c9b&qyTrace=CgoxNzY1NTEyMzQ1Egd3d3dfcGNh',
  keywords: '爱奇艺, 终极笔记, 第1集 吴邪收到神秘录像带, 电视剧, 在线观看, 高清, 完整, 免费, 视频播放',
  title: '终极笔记 第1集 吴邪收到神秘录像带',
  seconds: 30,
};
/** 换到的那一集（ID 和这一集的名字是照真实页面的写法编的） */
export const IQIYI_EP2 = {
  id: '2kq7m4x9zt0',
  keywords: '爱奇艺, 终极笔记, 第2集 探秘格尔木疗养院, 电视剧, 在线观看, 高清, 完整, 免费, 视频播放',
  title: '终极笔记 第2集 探秘格尔木疗养院',
  seconds: 25,
};
/** 电视剧的页面标题：只有剧名，换集时不变 */
export const IQIYI_DOC_TITLE = '终极笔记-电视剧全集-完整版视频在线观看-爱奇艺';
/** 只有页面标题时（关键词还没换成这一集的）认出来的标题 */
export const IQIYI_SHOW_TITLE = '终极笔记';
/** 片头的两条贴片广告、暂停广告、首页预览：时长和哪一集正片都不一样 */
export const IQIYI_AD_SECONDS = [6, 5];
export const IQIYI_PAUSE_AD_SECONDS = 7;
export const IQIYI_PREVIEW_SECONDS = 9;
/** 页面刚打开时的标题和关键词：全站通用的 */
const BLANK_TITLE = '爱奇艺-在线视频网站-海量正版高清视频在线观看';
const BLANK_KEYWORDS = '爱奇艺, 在线观看, 高清视频, 热门电影, 电视剧, 综艺, 动漫, 纪录片, 儿童, 微剧短剧, 资讯';

const media = (/** @type {number} */ seconds) => `/iqiyi/media/${seconds}.wav`;
const FILL = 'position: absolute; top: 0; left: 0; width: 100%; height: 100%;';

const PLAYER =
  `<div id="skeleton"><div class="container1"><div id="container1MainContent"><div id="areaContainer"><div id="areaLeftContainer"><div id="iqp-wrap-1">` +
  `<div class="iqp-player use-pc-bridge" data-player-hook="container" style="position: relative; width: 898px; height: 505px; background: #000">` +
  `<div id="outlayer" class="iqp-player" data-player-hook="outlayer" style="${FILL}">` +
  `<div class="iqp-player-videolayer" data-player-hook="videolayer" style="${FILL}"><div data-player-hook="videolayerwrap" style="width: 100%; height: 100%">` +
  `<video class="inner-video" playsinline preload="auto" style="width: 100%; height: 100%"></video></div></div>` +
  `<div class="post-container" data-player-hook="post-container"><div class="adUIBox" style="${FILL} pointer-events: none; z-index: 3000"></div></div>` +
  `<div class="plugin-layer"><div id="subtitleContainer" class="iqp-subtitle-cont" style="position: absolute; left: 0; right: 0; bottom: 70px; text-align: center">字幕字幕</div>` +
  `<div class="error-layer" style="display: none"></div></div>` +
  `<div class="iqp-bottom" style="position: absolute; left: 0; right: 0; bottom: 0; height: 60px"><div class="iqp-btn iqp-btn-pause" id="iq-play">播放</div>` +
  `<div class="iqp-btn iqp-btn-next" id="iq-next">下一集</div><div class="iqp-time-display">00:00 / 45:00</div><div class="iqp-btn" id="iq-like">点赞</div></div>` +
  `</div></div></div></div>` +
  `<div id="areaRightContainer"><div class="episode-list"><a class="episode-item selected" id="iq-ep1">1</a><a class="episode-item" id="iq-ep2">2</a></div></div>` +
  `</div></div></div></div>`;

/** <body> 下面那个空的 <video> */
const OUTER = `<div class="player_outer_video" style="width: 0; height: 0"><video outer="1" style="width: 0; height: 0"></video></div>`;

/** 广告层里的东西：右上角的倒计时、"了解详情" */
const AD_UI =
  `<span class="know-detail ad-clickable" id="iq-ad-detail">了解详情</span>` +
  `<div class="countdown-topright" style="position: absolute; right: 16px; top: 16px"><div class="public-time"><span class="cd-time" style="display: inline-flex">89</span>` +
  `<span class="public-line"></span><span class="public-vip" id="iq-ad-vip">黄金关闭此广告</span></div></div>`;

/** 全屏暂停广告：自己的 <video> 在 .flash-max1 里（也在 .iqp-player 里，但不在画面层里） */
const PAUSE_MAX =
  `<div class="flash-max1" style="${FILL} background: #222"><div class="pause-main maxPauseAd-container" style="position: absolute; right: 28px; top: 60px; width: 560px; height: 315px">` +
  `<video class="main-video ad-clickable" data-player-hook="pausead-videolayer" muted loop playsinline style="width: 100%; height: 100%"></video></div>` +
  `<div class="pause-max-close-btn" id="iq-pause-close">关闭广告，放大暂停画面</div><div class="pause-max-play-btn" id="iq-pause-play">继续播放</div></div>`;
/** 普通的暂停广告：画在广告层里（标记是代替的，见文件头） */
const PAUSE_COMMON = `<div class="pause-common-ad" style="position: absolute; left: 30%; top: 30%"><span>广告</span></div>`;

const SCRIPT =
  `window.__nativeClicks = 0; document.addEventListener('click', () => window.__nativeClicks++, true);` +
  `const main = () => document.querySelector('.iqp-player-videolayer video');` +
  `window.__main = main;` +
  `const adBox = () => document.querySelector('.iqp-player .adUIBox');` +
  `const wait = (ms) => new Promise((r) => setTimeout(r, ms));` +
  // 两条广告之间、广告换成正片之前：<video> 清空（没有片源、时长读不到、停着）
  `const clear = (v) => { v.pause(); v.removeAttribute('src'); v.load(); };` +
  // 正片和广告都和真实页面一样是同源的 blob: 流，一条一个片源
  `async function load(v, seconds) {` +
  ` const blob = await (await fetch('/iqiyi/media/' + seconds + '.wav')).blob();` +
  ` const loaded = new Promise((r) => (v.onloadeddata = r)); v.src = URL.createObjectURL(blob); await loaded; }` +
  `window.__episodeSeconds = ${IQIYI_EP1.seconds};` +
  // 片头广告的第一条：就用正片的那个 <video> 放（循环着，等测试叫 __nextAd / __endPreroll）；第一帧出来约 0.1 秒后广告层里才出现倒计时
  // （countdownDelay：测试要把这段空当放大时给一个更长的毫秒数）
  `window.__preroll = async (countdownDelay = 100) => { const v = main(); v.loop = true; await load(v, ${IQIYI_AD_SECONDS[0]}); await v.play(); await wait(countdownDelay); adBox().innerHTML = ${JSON.stringify(AD_UI)}; };` +
  // 换到第二条广告：<video> 先清空一会儿（倒计时不撤），再换上下一条的片源
  `window.__betweenAds = () => clear(main());` +
  `window.__nextAd = async () => { const v = main(); await load(v, ${IQIYI_AD_SECONDS[1]}); return v.play(); };` +
  // 广告放完：倒计时撤掉，<video> 清空一瞬间，换成正片开始放
  `window.__endPreroll = async () => { const v = main(); adBox().innerHTML = ''; clear(v); v.loop = false; await wait(60); await load(v, window.__episodeSeconds); return v.play(); };` +
  // 暂停：弹出全屏暂停广告（里面另有一个在放的广告 <video>），正片的画面层缩成一小块；广告层里再放一个普通的暂停广告
  `window.__pauseWithAd = async () => { main().pause();` +
  ` document.getElementById('outlayer').insertAdjacentHTML('beforeend', ${JSON.stringify(PAUSE_MAX)}); adBox().innerHTML = ${JSON.stringify(PAUSE_COMMON)};` +
  ` document.querySelector('.iqp-player-videolayer').style.cssText = 'position: absolute; left: 28px; top: 60px; width: 265px; height: 149px';` +
  ` const ad = document.querySelector('.flash-max1 video'); const loaded = new Promise((r) => (ad.onloadeddata = r)); ad.src = '${media(IQIYI_PAUSE_AD_SECONDS)}'; await loaded; await ad.play(); };` +
  `window.__closePauseAd = () => { document.querySelector('.flash-max1')?.remove(); adBox().innerHTML = ''; document.querySelector('.iqp-player-videolayer').style.cssText = ${JSON.stringify(FILL)}; };` +
  // 换集（你点选集或放完自动播下一集）：网址换成那一集的，<video> 还是同一个、换片源；页面标题不变，关键词晚一点才换成这一集的
  `window.__nextEpisode = async () => {` +
  ` history.pushState(null, '', '/iqiyi/v_${IQIYI_EP2.id}.html');` +
  ` setTimeout(() => document.querySelector('meta[name="keywords"]').setAttribute('content', ${JSON.stringify(IQIYI_EP2.keywords)}), 300);` +
  ` window.__episodeSeconds = ${IQIYI_EP2.seconds}; const v = main(); v.pause(); await load(v, ${IQIYI_EP2.seconds}); return v.play(); };` +
  // 页面刚打开、播放器里还什么都没载入；广告放完、倒计时撤掉、正片还没换上来的那一瞬间
  `window.__clearMain = () => { const v = main(); v.loop = false; clear(v); };` +
  `window.__clearAfterAds = () => { adBox().innerHTML = ''; window.__clearMain(); };` +
  // 页面刚打开时的样子：标题和关键词还是全站通用的；过一会儿才写成这一集的
  `window.__blankHead = () => { document.title = ${JSON.stringify(BLANK_TITLE)}; document.querySelector('meta[name="keywords"]').setAttribute('content', ${JSON.stringify(BLANK_KEYWORDS)}); };` +
  `window.__writeHead = (keywords) => { document.title = ${JSON.stringify(IQIYI_DOC_TITLE)}; document.querySelector('meta[name="keywords"]').setAttribute('content', keywords); };` +
  // 受版权保护的正片：播放器给这个 <video> 挂上密钥（这里用浏览器自带的 Clear Key，片源本身没有加密）
  `window.__protect = async () => {` +
  ` const access = await navigator.requestMediaKeySystemAccess('org.w3.clearkey', [{ initDataTypes: ['webm', 'keyids', 'cenc'], audioCapabilities: [{ contentType: 'audio/webm; codecs="opus"' }], videoCapabilities: [{ contentType: 'video/webm; codecs="vp8"' }] }]);` +
  ` await main().setMediaKeys(await access.createMediaKeys()); return !!main().mediaKeys; };`;

/** 播放页：刚打开时标题和关键词是全站通用的，过一会儿才换成这一集的；然后片头广告开始放 */
function playPage() {
  return (
    `<!doctype html><html><head><meta charset="utf-8"><title>${BLANK_TITLE}</title><meta name="keywords" content="${BLANK_KEYWORDS}">` +
    `<meta name="description" content="简介简介"><style>body { margin: 0; font-family: system-ui, sans-serif; background: #111; color: #eee; }</style></head>` +
    `<body><div id="app">${PLAYER}</div>${OUTER}<script>${SCRIPT}` +
    `window.__ready = wait(300).then(() => { document.title = ${JSON.stringify(IQIYI_DOC_TITLE)}; document.querySelector('meta[name="keywords"]').setAttribute('content', ${JSON.stringify(IQIYI_EP1.keywords)}); return window.__preroll(); });` +
    `</script></body></html>`
  );
}

/** 首页：顶上有一个自动播放的预览（另一种播放器），没有播放页的播放器 */
function homePage() {
  return (
    `<!doctype html><html><head><meta charset="utf-8"><title>爱奇艺 iQIYI-热门独播剧集在线观看</title><meta name="keywords" content="${BLANK_KEYWORDS}">` +
    `<style>body { margin: 0; font-family: system-ui, sans-serif; background: #111; color: #eee; }</style></head>` +
    `<body><div id="app"><div id="playerInstId" style="width: 640px; height: 360px"><div class="iq-mini-player"><div class="iq-player-cont"><video class="full" muted loop playsinline style="width: 100%; height: 100%"></video></div></div></div>` +
    `<a href="/iqiyi/v_${IQIYI_EP1.id}.html${IQIYI_EP1.query}">终极笔记</a></div><script>` +
    `window.__nativeClicks = 0; document.addEventListener('click', () => window.__nativeClicks++, true);` +
    `window.__previewReady = (async () => { const p = document.querySelector('.iq-mini-player video'); const loaded = new Promise((r) => (p.onloadeddata = r)); p.src = '${media(IQIYI_PREVIEW_SECONDS)}'; await loaded; await p.play(); })();` +
    `</script></body></html>`
  );
}

/** /iqiyi/media/<秒数>.wav：这段"视频"有多少秒；不是媒体路径返回 undefined */
export function iqiyiMediaSeconds(/** @type {string} */ path) {
  const m = /^\/iqiyi\/media\/(\d+)\.wav$/.exec(path);
  return m ? Number(m[1]) : undefined;
}

/** @param {string} path /iqiyi/ 开头的路径（不含查询参数）；认不出的返回 undefined（mock 回 404） */
export function iqiyiPage(path) {
  if (path === `/iqiyi/v_${IQIYI_EP1.id}.html`) return playPage();
  if (path === '/iqiyi/') return homePage();
  return undefined;
}
