// @ts-check
// e2e 用的仿腾讯视频（v.qq.com）页面（由 mock 服务在 /qq/ 下提供）。结构照 2026-12-02 实测的真实播放页：
// - 播放页是 /x/cover/<专辑ID>/<视频ID>.html；整部剧的链接 /x/cover/<专辑ID>.html 打开后，页面自己把网址换成某一集的
//   （不重新加载；这里由测试叫 window.__go() 来换）；不属于哪个专辑的单个视频是 /x/page/<视频ID>.html；
// - 播放器是 #player-component，正片的 <video> 是它下面 .txp_videos_container 的直接子元素，同源的 blob: 流；
//   这样的 <video> 备着两个、轮换着用：在放的那个看得见，另一个藏着（visibility: hidden）、没有片源；
//   换集（history.pushState，不重新加载）时换到另一个上，原来那个藏起来、片源撤掉；页面标题先变成不带集数的，约 1 秒后才写全；
// - 片头广告：在播放器的广告层 .txp_ad 里另用 <video> 放（也是备着两个，一个藏着），正片的 <video> 已经载入、停着等；
//   放完广告层带上 txp_none 藏起来（真实页面上有时是整个撤掉）；
// - 暂停几秒后弹出"全屏暂停广告"：.creative-player-4-layer 里的 .txp_full_screen_pause-active，里面另有一个静音自动播放的广告 <video>
//   （不在 .txp_ad 里）；正片的 <video> 还是原来那个，只是被缩到左边一小块；
// - 播放器里有弹幕层（.thumbplayer-barrage）和台标（.txp-watermark），都是盖在视频上的页面元素；
// - 页面右下角另有一个推荐短片的小播放器（.preview-mini-player，静音自动播放），不在 #player-component 里。
// "视频"是一段有声音的 WAV。页面记下自己元素上的点击次数，用来确认 TubeMuse 从不点播放器或别的按钮。

/** 专辑：《明珠奇谭》 */
export const QQ_COVER = 'mzc002008uqklqb';
/** 用户举的例子：第 16 集（查询参数是来源标记和起始时间，都不该进记录） */
export const QQ_EP16 = {
  id: 'f4101lkpffa',
  query: '?ptag=abc&start=0',
  docTitle: '《明珠奇谭》_16_电视剧_高清完整版视频在线观看_腾讯视频',
  title: '《明珠奇谭》 16',
  seconds: 30,
};
/** 换到的那一集：第 2 集 */
export const QQ_EP2 = {
  id: 't4101qqhqux',
  docTitle: '《明珠奇谭》_02_电视剧_高清完整版视频在线观看_腾讯视频',
  title: '《明珠奇谭》 02',
  seconds: 25,
};
/** 换集后约 1 秒里的页面标题：不带集数 */
export const QQ_SWITCHING_TITLE = '明珠奇谭_电视剧_高清完整版视频在线观看_腾讯视频';
/** 片头广告、右下角小播放器：时长和哪一集正片都不一样 */
export const QQ_AD_SECONDS = 6;
export const QQ_PREVIEW_SECONDS = 9;
/** 页面刚打开、还没认出是哪一集时的标题 */
export const QQ_BLANK_TITLE = '腾讯视频';

const media = (/** @type {number} */ seconds) => `/qq/media/${seconds}.wav`;
const VIDEO_STYLE = 'position: absolute; width: 100%; height: 100%; top: 0px; left: 0px;';

const PLAYER =
  `<div class="video-detail-layout"><div class="page-content__left"><div class="container-player"><div class="main-player-wrapper">` +
  `<div id="main-player" class="main-player-container" style="position: relative; width: 898px; height: 505px; background: #000">` +
  `<div id="player-component" class="_mod_thumbplayer_container_ simple-white-theme v2-style" style="position: absolute; inset: 0">` +
  `<div class="drm-recording-notice" style="display: none">当前画面异常，受版权方要求本视频不允许录屏/投屏</div>` +
  `<img class="txp_poster_img txp_none" style="display: none" alt="">` +
  `<div class="txp_videos_container" style="position: absolute; inset: 0">` +
  `<video playsinline preload="auto" data-used="1" data-idx="0" style="${VIDEO_STYLE}"></video>` +
  `<video playsinline preload="auto" data-used="1" data-idx="1" style="${VIDEO_STYLE} visibility: hidden;"></video>` +
  `</div>` +
  `<div class="thumbplayer-user-mod" style="position: absolute; inset: 0"></div>` +
  `<div class="plugin_ctrl_txp_bottom" style="position: absolute; left: 0; right: 0; bottom: 0; height: 60px"><div class="thumbplayer txp_controls">` +
  `<div class="txp_left_controls"><div class="txp_btn txp_btn_play" id="qq-play">播放</div><div class="txp_btn txp_btn_next_u" id="qq-next">下一集</div></div>` +
  `<div class="txp_time_display"><div class="txp_time_current">00:00</div><div class="txp_time_separator">/</div><div class="txp_time_duration">17:06</div></div>` +
  `<div class="txp_right_controls"><div class="txp_btn txp_btn_definition"><div class="txp_label">480P</div></div></div>` +
  `</div></div>` +
  `<txpdiv class="txp-watermark" style="position: absolute; right: 24px; top: 24px">腾讯视频</txpdiv>` +
  `<div class="plugin-creative-player"><div class="creative-player-1-layer"><div id="qq-ad-slot" style="position: absolute; inset: 0; pointer-events: none"></div></div>` +
  `<div class="creative-player-4-layer"><div id="qq-pause-slot"></div></div></div>` +
  `<div class="thumbplayer-barrage" style="position: absolute; left: 0; right: 0; top: 0"><div class="ovb-barrage"><p class="barrage-text">弹幕弹幕</p></div></div>` +
  `</div></div></div></div></div>` +
  `<div class="page-content__right"><div class="episode-list"><div class="episode-item selected" id="qq-ep16">16</div><div class="episode-item" id="qq-ep2">2</div></div></div></div>`;

/** 页面右下角推荐短片的小播放器：直接挂在 <body> 下，不在 #app 里 */
const PREVIEW =
  `<div class="preview-mini-player" style="position: fixed; right: 16px; bottom: 16px; width: 384px; height: 216px"><div class="preview-player">` +
  `<div class="txp_videos_container"><video muted loop playsinline data-idx="0" style="${VIDEO_STYLE}"></video><video muted playsinline data-idx="1" style="${VIDEO_STYLE} visibility: hidden;"></video></div></div></div>`;

const SCRIPT =
  `window.__nativeClicks = 0; document.addEventListener('click', () => window.__nativeClicks++, true);` +
  `const mains = () => [...document.querySelectorAll('#player-component > .txp_videos_container > video')];` +
  `const active = () => mains().find((v) => v.style.visibility !== 'hidden');` +
  `const standby = () => mains().find((v) => v.style.visibility === 'hidden');` +
  `window.__main = active;` +
  // 正片：和真实页面一样是同源的 blob: 流
  `async function load(v, seconds) {` +
  ` const blob = await (await fetch('/qq/media/' + seconds + '.wav')).blob();` +
  ` const loaded = new Promise((r) => (v.onloadeddata = r)); v.src = URL.createObjectURL(blob); await loaded; }` +
  // 片头广告：广告层里另放两个 <video>，一个在放（循环，等测试叫 __endPreroll 才收），一个藏着；正片停着等
  `window.__preroll = async () => {` +
  ` const slot = document.getElementById('qq-ad-slot');` +
  ` slot.innerHTML = '<txpdiv class="txp-post-ad txp_ad" style="position: absolute; inset: 0; display: block"><txpdiv><div class="txp_videos_container" style="position: absolute; inset: 0">'` +
  `  + '<video playsinline loop data-idx="0" style="${VIDEO_STYLE}"></video><video playsinline data-idx="1" style="${VIDEO_STYLE} visibility: hidden;"></video></div></txpdiv>'` +
  `  + '<txpdiv class="txp_ad_inner"><txpdiv class="txp_ad_control"><txpdiv class="txp_ad_skip" id="qq-ad-skip">15 VIP可关闭该广告</txpdiv></txpdiv></txpdiv></txpdiv>';` +
  ` const ad = slot.querySelector('video'); const loaded = new Promise((r) => (ad.onloadeddata = r)); ad.src = '${media(QQ_AD_SECONDS)}'; await loaded; await ad.play(); };` +
  // 广告放完：广告层藏起来（带上 txp_none），广告的 <video> 撤掉片源；正片开始放
  `window.__endPreroll = () => { const layer = document.querySelector('#qq-ad-slot .txp_ad');` +
  ` if (layer) { layer.querySelectorAll('video').forEach((v) => { v.pause(); v.removeAttribute('src'); v.load(); }); layer.classList.add('txp_none'); layer.style.display = 'none'; }` +
  ` return active().play(); };` +
  // 全屏暂停广告：正片缩到左边一小块（还是同一个 <video>），右边另有一个静音自动播放的广告 <video>，不在片头广告那一层（.txp_ad）里
  `window.__pauseWithAd = async () => { active().pause();` +
  ` document.getElementById('qq-pause-slot').innerHTML = '<div class="txp_full_screen_pause-active" style="position: absolute; inset: 0; background: #222"><div class="txp_full_screen_pause-active-content">'` +
  `  + '<div class="txp_full_screen_pause-active-left"><div class="txp_full_screen_pause-active-player" style="width: 269px; height: 140px"></div></div>'` +
  `  + '<div class="txp_full_screen_pause-active-right"><div class="txp_full_screen_pause-material-container" style="position: absolute; right: 28px; top: 92px; width: 573px; height: 322px">'` +
  `  + '<div class="txp_videos_container"><video muted loop playsinline data-idx="0" style="${VIDEO_STYLE}"></video></div><span>广告</span></div></div></div></div>';` +
  ` const box = document.querySelector('#player-component > .txp_videos_container'); box.style.cssText = 'position: absolute; left: 28px; top: 92px; width: 269px; height: 151px';` +
  ` const ad = document.querySelector('#qq-pause-slot video'); const loaded = new Promise((r) => (ad.onloadeddata = r)); ad.src = '${media(QQ_AD_SECONDS)}'; await loaded; await ad.play(); };` +
  `window.__closePauseAd = () => { document.getElementById('qq-pause-slot').innerHTML = ''; document.querySelector('#player-component > .txp_videos_container').style.cssText = 'position: absolute; inset: 0'; };` +
  // 换集（你点选集或放完自动播下一集）：先换网址，标题先变成不带集数的；正片换到另一个 <video> 上，原来那个藏起来、撤掉片源；标题晚一点才写全
  `window.__nextEpisode = async () => {` +
  ` history.pushState(null, '', '/qq/x/cover/${QQ_COVER}/${QQ_EP2.id}.html');` +
  ` document.title = ${JSON.stringify(QQ_SWITCHING_TITLE)};` +
  ` setTimeout(() => (document.title = ${JSON.stringify(QQ_EP2.docTitle)}), 300);` +
  ` const from = active(); const to = standby(); from.pause();` +
  ` await load(to, ${QQ_EP2.seconds});` +
  ` from.style.visibility = 'hidden'; from.removeAttribute('src'); from.load(); to.style.visibility = '';` +
  ` return to.play(); };` +
  // 正片的 <video> 一时藏起来（没有换到另一个上）、再露出来：不是换视频
  `window.__hideMain = () => { window.__hid = active(); window.__hid.style.visibility = 'hidden'; };` +
  `window.__showMain = () => { window.__hid.style.visibility = ''; };` +
  // 右下角的小播放器：静音自动播放
  `window.__previewReady = (async () => { const p = document.querySelector('.preview-mini-player video'); const loaded = new Promise((r) => (p.onloadeddata = r)); p.src = '${media(QQ_PREVIEW_SECONDS)}'; await loaded; await p.play(); })();`;

/** 播放页：一打开正片载入、停着，片头广告开始放 */
function playPage() {
  return (
    `<!doctype html><html><head><meta charset="utf-8"><title>${QQ_EP16.docTitle}</title><style>body { margin: 0; font-family: system-ui, sans-serif; background: #111; color: #eee; } .txp_none { display: none; }</style></head>` +
    `<body><div id="app">${PLAYER}</div>${PREVIEW}<script>${SCRIPT}window.__ready = load(active(), ${QQ_EP16.seconds}).then(() => window.__preroll());</script></body></html>`
  );
}

/**
 * 整部剧的链接：页面先停在 /x/cover/<专辑ID>.html 上（标题还是"腾讯视频"、播放器还没放进页面），
 * window.__go() 像真实页面那样不重新加载就把网址换成第 16 集的、放进播放器
 */
function coverPage() {
  return (
    `<!doctype html><html><head><meta charset="utf-8"><title>${QQ_BLANK_TITLE}</title><style>body { margin: 0; font-family: system-ui, sans-serif; background: #111; color: #eee; } .txp_none { display: none; }</style></head>` +
    `<body><div id="app"><p>加载中…</p></div><script>` +
    `window.__go = () => { history.replaceState(null, '', '/qq/x/cover/${QQ_COVER}/${QQ_EP16.id}.html${QQ_EP16.query}'); document.title = ${JSON.stringify(QQ_EP16.docTitle)};` +
    ` document.getElementById('app').innerHTML = ${JSON.stringify(PLAYER)}; document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(PREVIEW)});` +
    ` const s = document.createElement('script'); s.textContent = ${JSON.stringify(`${SCRIPT}window.__ready = load(active(), ${QQ_EP16.seconds}).then(() => window.__preroll());`)}; document.body.appendChild(s); };` +
    `</script></body></html>`
  );
}

/** /qq/media/<秒数>.wav：这段"视频"有多少秒；不是媒体路径返回 undefined */
export function qqMediaSeconds(/** @type {string} */ path) {
  const m = /^\/qq\/media\/(\d+)\.wav$/.exec(path);
  return m ? Number(m[1]) : undefined;
}

/** @param {string} path /qq/ 开头的路径（不含查询参数）；认不出的返回 undefined（mock 回 404） */
export function qqPage(path) {
  if (path === `/qq/x/cover/${QQ_COVER}/${QQ_EP16.id}.html`) return playPage();
  if (path === `/qq/x/cover/${QQ_COVER}.html`) return coverPage();
  return undefined;
}
