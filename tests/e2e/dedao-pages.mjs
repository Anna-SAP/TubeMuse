// @ts-check
// e2e 用的仿得到网页版（www.dedao.cn）页面（由 mock 服务在 /dedao/ 下提供）。结构照 2026-12-31 实测的真实页面：
// - 直播间 /live/detail?id=<直播ID>（预告、直播中、回放是同一个网址）：.player-area 里先是 .live-header-module（.live-tag + .live-title），
//   再是 .live-player-wrapper；没开播时里面只有封面图，开播后换成播放器。页面标题是全站通用的一句。另一栏 .interactive-message-area 是聊天，下面 .live-room-bottom 是主讲人、简介、大纲；
// - 课节页 /course/article?id=<课节ID>：播放器在 .article-body-wrap > .common-video 里，页面标题是"<这一讲的名字> - 得到APP"；
//   下一讲用 history.pushState 换网址、不重新加载：旧的 <video> 先撤掉，过一会儿才有新的，标题更晚一点；
// - 播放器都是 div.common-video > div.player-frame > 一层壳 > div.xgplayer > video，同源的 blob: 流；直播的壳是 .DDLivePlayerWrap > #DDLivePlayer.xgplayer-is-live，回放和课节的是 .DDMediaPlayerWrap > #DDMediaPlayer；
// - 开播：倒计时到点，页面不刷新，封面自己换成播放器，标签从 preview-tag 换成 living-tag；
// - 活动页 /activity#/activity/index?aid=…：宣传短片用的也是 .DDMediaPlayerWrap > .xgplayer > video 这一套，但不是直播。
// 直播流用画布和一个持续的音边录边喂给 MSE 仿出来（时长 Infinity）；直播结束换成回放的那一下没有实测到，是照"播放器换一个 <video>、网址不变"仿的。
// 页面记下自己元素上的点击次数，用来确认 TubeMuse 从不点播放器或别的按钮。

/** 今晚的直播（ID 是编的，长度照真的：64 位字母数字） */
export const DEDAO_LIVE = { id: 'Lv2027'.padEnd(64, 'aB3'), query: '&from=home', title: '罗振宇2027“时间的朋友”跨年演讲', replaySeconds: 30 };
/** 别的一场（已结束，回放） */
export const DEDAO_REPLAY = { id: 'Rp2023'.padEnd(64, 'xY7'), title: '来！听何刚老师解读AI领域投资热潮', seconds: 25 };
/** 视频课的两讲、只有音频和文稿的一讲（ID 照真的长度：30 位） */
export const DEDAO_LESSON1 = { id: 'Le1000'.padEnd(30, 'qW5'), title: '公元1000年：宋代如何走出五代阴影？', seconds: 28 };
export const DEDAO_LESSON2 = { id: 'Le1001'.padEnd(30, 'eR6'), title: '公元1001年：四川为什么叫四川？', seconds: 22 };
export const DEDAO_AUDIO_LESSON = { id: 'Au0001'.padEnd(30, 'tY8'), title: '发刊词：只有声音和文稿的一讲' };
/** 活动页宣传短片的时长，和哪一场、哪一讲都不一样 */
export const DEDAO_PROMO_SECONDS = 9;
export const DEDAO_ACTIVITY = '/dedao/activity#/activity/index?aid=6b07cf83b6b0451d5549b611&sceneType=h5';

const SITE_TITLE = '得到APP - 知识就是力量，知识就在得到';
const docTitle = (/** @type {string} */ t) => `${t} - 得到APP`;
const livePath = (/** @type {string} */ id) => `/dedao/live/detail?id=${id}`;
const lessonPath = (/** @type {string} */ id) => `/dedao/course/article?id=${id}`;
const VIDEO_STYLE = 'width: 800px; height: 450px; display: block; background: #000';

const PLAYER =
  `<div class="common-video iget-common-s5"><div class="player-frame iget-common-b8"><div class="DDMediaPlayerWrap"><div id="DDMediaPlayer" class="xgplayer xgplayer-pc">` +
  `<xg-controls class="xgplayer-controls"><button>播放</button></xg-controls></div></div></div></div>`;
const LIVE_PLAYER = PLAYER.replace('DDMediaPlayerWrap', 'DDLivePlayerWrap').replace('id="DDMediaPlayer" class="xgplayer xgplayer-pc"', 'id="DDLivePlayer" class="xgplayer xgplayer-pc xgplayer-is-live"');
const COVER = `<div class="live-cover-wrapper"><img alt="" width="800" height="450" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><div class="live-mask polling-live">加载中</div></div><div class="live-player-bottom"></div>`;

const SCRIPT =
  `window.__nativeClicks = 0; document.addEventListener('click', () => window.__nativeClicks++, true);` +
  `const main = () => document.querySelector('.live-player-wrapper .xgplayer > video, .article-body-wrap > .common-video .xgplayer > video'); window.__main = main;` +
  // 往播放器里放一个新的 <video>（在控制条前面，和真的一样是 .xgplayer 的直接子元素）
  `const mount = () => { const v = document.createElement('video'); v.playsInline = true; v.style.cssText = ${JSON.stringify(VIDEO_STYLE)}; const p = document.querySelector('.xgplayer'); p.querySelector('video')?.remove(); p.prepend(v); return v; };` +
  `const load = async (v, seconds) => { const blob = await (await fetch('/dedao/media/' + seconds + '.wav')).blob();` +
  ` const loaded = new Promise((r) => (v.onloadeddata = r)); v.src = URL.createObjectURL(blob); await loaded; };` +
  `window.__startMain = async (seconds) => { const v = mount(); await load(v, seconds); return v.play(); };` +
  // 开播：封面换成播放器，标签换成直播中，画布和一个持续的音边录边喂给 MSE
  `window.__goLive = async () => {` +
  ` document.querySelector('.live-player-wrapper').innerHTML = ${JSON.stringify(LIVE_PLAYER)}; document.querySelector('.live-tag').className = 'live-tag living-tag'; const v = mount();` +
  ` const type = 'video/webm;codecs=vp8,opus'; const c = document.createElement('canvas'); c.width = 640; c.height = 360; const g = c.getContext('2d'); let n = 0;` +
  ` const paint = () => { g.fillStyle = '#e00000'; g.fillRect(0, 0, 320, 360); g.fillStyle = '#0000e0'; g.fillRect(320, 0, 320, 360); g.fillStyle = '#e00000'; g.fillRect(320, 0, 4, 4 + (n++ % 40)); };` +
  ` paint(); const timer = setInterval(paint, 50);` +
  ` const ac = new AudioContext(); await ac.resume(); const osc = ac.createOscillator(); const gain = ac.createGain(); gain.gain.value = 0.3; const dest = ac.createMediaStreamDestination(); osc.connect(gain).connect(dest); osc.start();` +
  ` const ms = new MediaSource(); const opened = new Promise((r) => ms.addEventListener('sourceopen', r, { once: true })); v.src = URL.createObjectURL(ms); await opened;` +
  ` const sb = ms.addSourceBuffer(type); const queue = [];` +
  ` const pump = () => { if (!sb.updating && queue.length && ms.readyState === 'open') sb.appendBuffer(queue.shift()); }; sb.addEventListener('updateend', pump);` +
  ` const rec = new MediaRecorder(new MediaStream([...c.captureStream(20).getTracks(), ...dest.stream.getTracks()]), { mimeType: type });` +
  ` let order = Promise.resolve(); rec.ondataavailable = (e) => { order = order.then(() => e.data.arrayBuffer()).then((b) => { if (b.byteLength) queue.push(b); pump(); }); };` +
  ` window.__endLive = () => { rec.ondataavailable = null; rec.stop(); clearInterval(timer); void ac.close(); document.querySelector('.live-tag').className = 'live-tag playback-tag'; document.querySelector('.live-player-wrapper').innerHTML = ${JSON.stringify(PLAYER)}; return window.__startMain(${DEDAO_LIVE.replaySeconds}); };` +
  ` rec.start(200); await new Promise((r) => setTimeout(r, 2500)); await v.play(); return { duration: String(v.duration), blob: v.currentSrc.startsWith('blob:') }; };` +
  // 下一讲：网址先换；旧的 <video> 撤掉，标题先退回全站通用的一句，新的 <video> 来了之后标题才写好
  `window.__nextLesson = async () => { history.pushState(null, '', ${JSON.stringify(lessonPath(DEDAO_LESSON2.id))}); document.title = ${JSON.stringify(SITE_TITLE)}; main().remove();` +
  ` await new Promise((r) => setTimeout(r, 500)); const v = mount(); await load(v, ${DEDAO_LESSON2.seconds}); await v.play(); await new Promise((r) => setTimeout(r, 400)); document.title = ${JSON.stringify(docTitle(DEDAO_LESSON2.title))}; };` +
  // 受版权保护：播放器给这个 <video> 挂上密钥（这里用浏览器自带的 Clear Key，片源本身没有加密）
  `window.__protect = async () => {` +
  ` const access = await navigator.requestMediaKeySystemAccess('org.w3.clearkey', [{ initDataTypes: ['webm', 'keyids', 'cenc'], audioCapabilities: [{ contentType: 'audio/webm; codecs="opus"' }], videoCapabilities: [{ contentType: 'video/webm; codecs="vp8"' }] }]);` +
  ` await main().setMediaKeys(await access.createMediaKeys()); return !!main().mediaKeys; };`;

const page = (/** @type {string} */ title, /** @type {string} */ body, /** @type {string} */ script = '') =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>` +
  `<style>body { margin: 0; font-family: system-ui, sans-serif; background: #fafafa; }</style></head>` +
  `<body><div id="app" class="iget-pc">${body}</div><script>${SCRIPT}${script}</script></body></html>`;

/** @param {string} title @param {string} tag @param {string} player @param {string} [script] */
const roomPage = (title, tag, player, script) =>
  page(
    SITE_TITLE,
    `<div class="live-room"><div class="live-room-top"><div class="player-area"><div class="live-header-module"><span class="live-tag ${tag}"></span><div class="live-title">\n  ${title}\n</div></div>` +
      `<div class="live-player-wrapper">${player}</div></div><div class="interactive-message-area"><div>聊天里的人</div><div>聊天里的话</div></div></div>` +
      `<div class="live-room-bottom"><h3>主讲人</h3><p>主讲人介绍</p><h3>直播大纲</h3><p>大纲大纲</p></div></div>`,
    script,
  );

/** @param {string} title @param {string} video */
const lessonPage = (title, video, script = '') =>
  page(
    docTitle(title),
    `<div class="iget-articles"><div class="article"><div class="article-wrap"><div class="article-body-wrap article-body-wrap-unfold"><div class="pageControl">展开目录</div>${video}` +
      `<div class="article-body"><p>文稿文稿</p></div><div class="message-v2">留言留言</div></div></div></div></div>`,
    script,
  );

/** /dedao/media/<秒数>.wav：这段"视频"有多少秒；不是媒体路径返回 undefined */
export function dedaoMediaSeconds(/** @type {string} */ p) {
  const m = /^\/dedao\/media\/(\d+)\.wav$/.exec(p);
  return m ? Number(m[1]) : undefined;
}

/** @param {string} p /dedao/ 开头的路径 @param {string | null} id 查询参数里的 id；认不出的返回 undefined（mock 回 404） */
export function dedaoPage(p, id) {
  if (p === '/dedao/live/detail') {
    if (id === DEDAO_LIVE.id) return roomPage(DEDAO_LIVE.title, 'preview-tag', COVER);
    if (id === DEDAO_REPLAY.id) return roomPage(DEDAO_REPLAY.title, 'playback-tag', PLAYER, `window.__ready = window.__startMain(${DEDAO_REPLAY.seconds});`);
  }
  if (p === '/dedao/course/article') {
    if (id === DEDAO_LESSON1.id) return lessonPage(DEDAO_LESSON1.title, PLAYER, `window.__ready = window.__startMain(${DEDAO_LESSON1.seconds});`);
    if (id === DEDAO_AUDIO_LESSON.id) return lessonPage(DEDAO_AUDIO_LESSON.title, `<div class="article-audio">发刊词.mp3</div>`);
  }
  // 活动页：宣传短片自动播放，播放器的类名和直播间的一样
  if (p === '/dedao/activity') {
    return page(
      '2027，一起跨年！',
      `<div class="style-module_video__container__WmKod"><div class="DDMediaPlayerWrap"><div class="xgplayer"><video muted loop playsinline style="width: 640px; height: 360px"></video></div></div></div><a href="${livePath(DEDAO_LIVE.id)}">查看直播</a>`,
      `window.__promoReady = (async () => { const v = document.querySelector('video'); await load(v, ${DEDAO_PROMO_SECONDS}); await v.play(); })();`,
    );
  }
  return undefined;
}
