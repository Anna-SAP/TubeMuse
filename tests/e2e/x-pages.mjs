// @ts-check
// e2e 用的仿 X 网页版页面（由 mock 服务在 /xpage/ 下提供；mock 的 /x/ 是 X 官方 API，不要混用）。结构照 2026-11-06 实测的真实帖子页：
// - 一页有好几个 <video>：主帖的视频静音自动播放；回复里的视频比主帖的大，排在后面、暂停着、在屏幕外；
// - 全屏视图 /video/1 的视频在 [role="dialog"] 里，弹层底下的帖子页还留着一个被盖住、没加载的 <video>；
// - 动图（GIF）是 video.twimg.com 的跨站视频，不是 blob:（e2e 里由 Playwright 在本地应答）；
// - 从时间线进帖子是站内跳转，不重新加载页面：录制脚本在时间线上就要注入好。
// 首页信息流照 2026-11-10 实测的 x.com/home：
// - 每条帖子是一个 <article data-testid="tweet">，帖子自己的链接是包着 <time> 的 <a href="/用户/status/ID">；
// - 引用的帖子嵌在同一个 <article> 里（role="link" 的块），有自己的 User-Name、tweetText 和 <time>，但时间不带链接；
// - 广告没有带时间的链接；滚到眼前的视频静音自动播放（muted=true），没播过的是 muted=false、暂停着。
// 直播/回放页照 2026-12-31 实测的真实回放页（/i/broadcasts/<ID>）：
// - 只有一个 <video>，不带任何 X 的标记，也没有 <article>；播放器、标题（<h2>）、作者那一块是同一个盒子里前后挨着的几块；
// - 作者那一块里第一个主页链接是头像（没有字，图片的替代文字是 @用户名），第二个是名字，第三个是 @用户名；聊天在另一栏 <aside> 里，它的标题也是 <h2>；
// - 直播那一页没有在真实页面上看到过，是照 MSE 直播流（blob: 地址、时长 Infinity、数据边到边放）仿的。
// "视频"是一段有声音的 WAV（同源，与真实页面的 blob: 流一样读得到）。
// 页面记下自己元素上的点击次数，用来确认 TubeMuse 从不替你点赞、关注或点播放器。

export const X_POST = {
  id: '2117650684774580249',
  user: 'ayoships',
  docTitle: 'X 上的 Ayo O：“I reverse engineered tiktok https://t.co/TEV1YKfAZQ” / X',
  title: 'Ayo O - I reverse engineered tiktok',
  seconds: 20,
};
/** 回复里的视频：比主帖的大，时长也不同，用来分辨录的是哪一个 */
const REPLY_SECONDS = 30;
/** 全屏视图底下被盖住的视频：时长不同，用来分辨录的是哪一个 */
const UNDERLAY_SECONDS = 7;
/** 主帖是动图 */
export const X_GIF_POST = { id: '2117728318107619657', user: 'QuinLANjr', src: 'https://video.twimg.com/tweet_video/e2e-loop.mp4' };
/** 没有视频的文字帖子 */
export const X_TEXT_POST = { id: '2117000000000000001', user: 'ayoships' };

/** 已结束的直播（回放） */
export const X_BROADCAST = {
  id: '2lgBEdPpjgaAyE',
  docTitle: 'Live session: Vibe Coding for Localization - Live Broadcast by Nimdzi / X',
  title: 'Nimdzi - Live session: Vibe Coding for Localization',
  seconds: 20,
};
/** 正在直播的一场（中文界面的页面标题） */
export const X_LIVE = { id: '1pKkOyqgkWmKj', docTitle: '(2) 正在直播的一场 - 直播作者 的直播 / X', title: '直播作者 - 正在直播的一场' };

const media = (/** @type {number} */ seconds) => `/xpage/media/${seconds}.wav`;

/** @param {string} src @param {string} style @param {string} [attrs] */
const player = (src, style, attrs = '') =>
  `<div data-testid="videoPlayer"><div data-testid="videoComponent"><video preload="auto" playsinline aria-label="嵌入式视频" tabindex="-1" src="${src}" style="${style}" ${attrs}></video></div></div>`;

/** 主帖 + 互动按钮 + 下面很远处的回复（真实页面上回复视频在屏幕外） */
const post = (/** @type {string} */ mainPlayer) =>
  `<article data-testid="tweet" id="main">${mainPlayer}<button data-testid="like">喜欢</button></article>` +
  `<div style="height: 1800px"></div>` +
  `<article data-testid="tweet" id="reply">${player(media(REPLY_SECONDS), 'width: 518px; height: 518px; display: block')}</article>`;

const CLICK_COUNTER = `window.__nativeClicks = 0; document.addEventListener('click', () => window.__nativeClicks++, true);`;

/** @param {string} title @param {string} body @param {string} [script] */
const page = (title, body, script = '') =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>body { margin: 0; font-family: system-ui, sans-serif; }</style></head>` +
  `<body><div id="app">${body}</div><script>${CLICK_COUNTER}${script}</script></body></html>`;

/**
 * 首页信息流里一条普通帖子（结构照 2026-11-10 实测的 x.com/home）：正文里有表情（图片）、@提及和 t.co 外链，下面引用了另一条帖子。
 * 视频没播过：没静音、暂停着（真实页面上没播过的视频就是这样，静音的反而是自动播放的那些）。
 */
export const X_FEED_POST = {
  id: '2119900000000000012',
  user: 'feed_author',
  title: 'Feed 作者 - Fable made this entire movie 🎬 in pure code. Voices, graphics, everything. @claudeai',
  seconds: 12,
};
/** 信息流里的广告：没有带发布时间的帖子链接，只有一个 /analytics 链接 */
const FEED_AD_SECONDS = 7;

/** 帖子头：作者名、@用户名，以及包着发布时间的帖子链接（广告没有这个链接；被引用的帖子有时间但不带链接） */
const userName = (/** @type {string} */ name, /** @type {string} */ user, /** @type {string} */ time) =>
  `<div data-testid="User-Name"><div><a href="/xpage/${user}" role="link"><span>${name}</span></a></div>` +
  `<div><a href="/xpage/${user}" role="link" tabindex="-1"><span>@${user}</span></a>${time}</div></div>`;

function feed() {
  const ad =
    `<article data-testid="tweet" id="feed-ad">${userName('Business', 'XBusiness', '')}` +
    `<div data-testid="tweetText"><span>广告的正文</span></div>` +
    player(media(FEED_AD_SECONDS), 'width: 400px; height: 225px; display: block', 'muted autoplay') +
    `<a href="/xpage/XBusiness/status/2095224761861206505/analytics" role="link">701万</a></article>`;
  const quoted =
    `<div role="link" tabindex="0" id="feed-quote"><div data-testid="User-Name"><span>被引用的人</span><span>@quoted</span><time datetime="2026-11-09T04:05:00.000Z">11月9日</time></div>` +
    `<div data-testid="tweetText"><span>被引用帖子的正文</span></div></div>`;
  const normal =
    `<article data-testid="tweet" id="feed-post">` +
    userName('Feed 作者', X_FEED_POST.user, ` · <a href="/xpage/${X_FEED_POST.user}/status/${X_FEED_POST.id}" role="link"><time datetime="2026-11-10T04:05:00.000Z">8小时</time></a>`) +
    `<div data-testid="tweetText"><span>Fable made this entire movie </span><img alt="🎬" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="16" height="16"><span> in pure code.\n\nVoices, graphics, everything. </span>` +
    `<div><a href="/xpage/claudeai" role="link">@claudeai</a></div><span> </span><a href="https://t.co/abcdefghij" role="link" rel="noopener noreferrer nofollow">example.com/a-very-long-li…</a></div>` +
    quoted +
    player(media(X_FEED_POST.seconds), 'width: 400px; height: 225px; display: block') +
    `<button data-testid="like">喜欢</button></article>`;
  return ad + normal + `<div style="height: 2400px"></div>`;
}

/** 首页信息流：window.__openPost() 模拟点进帖子（站内跳转、分享参数都带着，不重新加载页面） */
function homePage() {
  const html = post(player(media(X_POST.seconds), 'width: 286px; height: 508px; display: block'));
  const open =
    `window.__openPost = () => {` +
    ` document.title = ${JSON.stringify(X_POST.docTitle)};` +
    ` document.getElementById('app').innerHTML = ${JSON.stringify(html)};` +
    ` history.pushState(null, '', '/xpage/${X_POST.user}/status/${X_POST.id}?s=20&t=sharerToken');` +
    ` const v = document.querySelector('#main video'); v.muted = true; return v.play(); };`;
  return page('主页 / X', feed(), open);
}

/** 全屏视图：弹层盖住整页，底下的主帖视频没有加载 */
function videoViewPage() {
  const underlay = post(player(media(UNDERLAY_SECONDS), 'width: 286px; height: 508px; display: block').replace('preload="auto"', 'preload="none"'));
  const dialog = `<div role="dialog" aria-modal="true" style="position: fixed; inset: 0; background: #000">${player(media(X_POST.seconds), 'width: 100%; height: 100%; display: block')}</div>`;
  return page(X_POST.docTitle, underlay + dialog);
}

const gifPage = () => page('X 上的 QuinLAN：“loop https://t.co/abcdefghij” / X', `<article data-testid="tweet" id="main">${player(X_GIF_POST.src, 'width: 346px; height: 252px; display: block', 'loop autoplay muted')}</article>`);

const textPage = () => page('X 上的 Ayo O：“只有文字” / X', `<article data-testid="tweet" id="main"><div data-testid="tweetText">只有文字</div></article>`);

/** 直播/回放页：主播放器 + 标题 + 作者，另一栏是聊天 @param {string} docTitle @param {string} heading @param {string} author @param {string} video @param {string} [script] */
const broadcastPage = (docTitle, heading, author, video, script = '') =>
  page(
    docTitle,
    `<main><div style="display: flex"><div><div id="broadcast" style="width: 682px">` +
      `<div><div><div>${video}</div><button>Play</button><span>14 views</span></div></div>` +
      `<div id="broadcast-title"><h2 dir="auto">${heading}</h2></div>` +
      `<div><a href="/xpage/live_author"><img alt="@live_author" width="24" height="24" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></a><div><a href="/xpage/live_author"><span>${author}</span></a><button aria-label="Verified account"></button></div>` +
      `<div><a href="/xpage/live_author">@live_author</a></div><button>Follow</button><div>Ended 8 hours ago</div></div>` +
      `</div></div><aside><div><h2>Chat</h2><ul><li><a href="/xpage/chat_guest">聊天里的人</a> 聊天里的话</li></ul></div></aside></div></main>`,
    script,
  );

const BROADCAST_VIDEO_STYLE = 'width: 682px; height: 384px; display: block';

const replayPage = () => broadcastPage(X_BROADCAST.docTitle, 'Live session: Vibe Coding for Localization', 'Nimdzi', `<video preload="auto" playsinline src="${media(X_BROADCAST.seconds)}" style="${BROADCAST_VIDEO_STYLE}"></video>`);

/**
 * 正在直播：window.__goLive() 开播——画布和一个持续的音边录边喂给 MSE，<video> 的时长是 Infinity，和直播流一样只有放过来的那一段；
 * window.__endLive() 直播结束：X 把播放器换成回放（另一个 <video>），网址不变。
 */
function livePage() {
  const live =
    `window.__goLive = async () => {` +
    ` const v = document.querySelector('#broadcast video'); const type = 'video/webm;codecs=vp8,opus';` +
    ` const c = document.createElement('canvas'); c.width = 640; c.height = 360; const g = c.getContext('2d'); let n = 0;` +
    ` const paint = () => { g.fillStyle = '#e00000'; g.fillRect(0, 0, 320, 360); g.fillStyle = '#0000e0'; g.fillRect(320, 0, 320, 360); g.fillStyle = '#e00000'; g.fillRect(320, 0, 4, 4 + (n++ % 40)); };` +
    ` paint(); const timer = setInterval(paint, 50);` +
    ` const ac = new AudioContext(); await ac.resume(); const osc = ac.createOscillator(); const gain = ac.createGain(); gain.gain.value = 0.3; const dest = ac.createMediaStreamDestination(); osc.connect(gain).connect(dest); osc.start();` +
    ` const ms = new MediaSource(); const opened = new Promise((r) => ms.addEventListener('sourceopen', r, { once: true })); v.src = URL.createObjectURL(ms); await opened;` +
    ` const sb = ms.addSourceBuffer(type); const queue = [];` +
    ` const pump = () => { if (!sb.updating && queue.length && ms.readyState === 'open') sb.appendBuffer(queue.shift()); }; sb.addEventListener('updateend', pump);` +
    ` const rec = new MediaRecorder(new MediaStream([...c.captureStream(20).getTracks(), ...dest.stream.getTracks()]), { mimeType: type });` +
    ` let order = Promise.resolve(); rec.ondataavailable = (e) => { order = order.then(() => e.data.arrayBuffer()).then((b) => { if (b.byteLength) queue.push(b); pump(); }); };` +
    ` window.__endLive = () => { rec.ondataavailable = null; rec.stop(); clearInterval(timer); void ac.close(); const next = document.createElement('video'); next.preload = 'auto'; next.src = ${JSON.stringify(media(X_BROADCAST.seconds))}; next.style.cssText = v.style.cssText; v.replaceWith(next); return next.play(); };` +
    ` rec.start(200); await new Promise((r) => setTimeout(r, 2500)); await v.play(); return { duration: String(v.duration), blob: v.currentSrc.startsWith('blob:') }; };`;
  return broadcastPage(X_LIVE.docTitle, '正在直播的一场', '直播作者', `<video playsinline style="${BROADCAST_VIDEO_STYLE}"></video>`, live);
}

/**
 * 给页面上的一个 <video> 装上仿 X 播放器的控件和清晰度（整个函数送进页面里执行，不能引用外面的东西）。照 2026-12-31 在真实的回放页、首页、帖子页、全屏视图上实测的：
 * - 齿轮是 button[aria-haspopup="menu"]，静音按钮弹的是 dialog；菜单不在播放器里，靠 aria-controls 找；关掉后节点还留约 150 毫秒；
 * - 点齿轮出"Playback speed 1x""Quality Auto (360p)""Download video"，点 Quality 换成一列单选项，点其中一档就选上并关掉；
 * - 回放页的控件一直在；别处（hoverOnly）鼠标不在视频上、又在放的时候，控件整个不在页面上，一暂停就出来；
 * - 换档后视频地址不变，过一会儿缓冲区里换成新的一档；暂停着时画面不会自己换，要跳到同一时间点才重新解码。
 * 旁边另放转帖、分享、更多三个也会弹菜单的按钮。window.__xClicks 记下页面上被点过的每一样东西。
 * @param {{ selector: string, levels: [number, number][], auto: number, hoverOnly?: boolean, stuck?: boolean, noQuality?: boolean }} o auto：Auto 现在放的是第几档；stuck：选了也升不上去；noQuality：菜单里没有 Quality
 */
export async function mountXPlayer(o) {
  const v = /** @type {HTMLVideoElement} */ (document.querySelector(o.selector));
  const type = 'video/webm;codecs=vp8';
  const wait = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
  // 每一档现场录一段左红右蓝的画面
  const clips = await Promise.all(
    o.levels.map(async ([w, h]) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
      let n = 0;
      const paint = () => {
        g.fillStyle = '#e00000';
        g.fillRect(0, 0, w / 2, h);
        g.fillStyle = '#0000e0';
        g.fillRect(w / 2, 0, w / 2, h);
        g.fillStyle = '#e00000';
        g.fillRect(w / 2, 0, 2, 2 + (n++ % 8));
      };
      paint();
      const rec = new MediaRecorder(c.captureStream(15), { mimeType: type });
      /** @type {Blob[]} */
      const chunks = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      const stopped = new Promise((r) => (rec.onstop = r));
      rec.start();
      const timer = setInterval(paint, 60);
      await wait(6000);
      clearInterval(timer);
      rec.stop();
      await stopped;
      return new Blob(chunks).arrayBuffer();
    }),
  );
  const ms = new MediaSource();
  const opened = new Promise((r) => ms.addEventListener('sourceopen', r, { once: true }));
  v.pause();
  v.muted = true;
  v.src = URL.createObjectURL(ms);
  await opened;
  const sb = ms.addSourceBuffer(type);
  const settled = () => new Promise((r) => sb.addEventListener('updateend', r, { once: true }));
  const labels = ['Auto', ...o.levels.map(([w, h]) => `${Math.min(w, h)}p`)];
  let picked = 'Auto';
  let shown = o.auto;
  let order = Promise.resolve();
  const wanted = () => (picked === 'Auto' ? o.auto : labels.indexOf(picked) - 1);
  const load = (/** @type {number} */ i, /** @type {boolean} */ first) => {
    order = order.then(async () => {
      if (!first) {
        await wait(300);
        if (o.stuck || i === shown || i !== wanted()) return;
        const gone = settled();
        sb.remove(0, Infinity);
        await gone;
      }
      const done = settled();
      sb.appendBuffer(/** @type {ArrayBuffer} */ (clips[i]));
      await done;
      shown = i;
      // 在放：播放器自己接着放新的一档；暂停着：画面停在旧的一档上
      if (!first && !v.paused) v.currentTime += 0;
    });
    return order;
  };
  const loaded = new Promise((r) => v.addEventListener('loadeddata', r, { once: true }));
  await load(o.auto, true);
  await loaded;

  const button = (/** @type {string} */ label, /** @type {string} */ popup) => {
    const b = document.createElement('button');
    b.setAttribute('aria-label', label);
    b.setAttribute('aria-haspopup', popup);
    b.textContent = label;
    return b;
  };
  /** @type {HTMLElement | undefined} */
  let menu;
  const controls = document.createElement('div');
  const slider = document.createElement('div');
  slider.setAttribute('role', 'slider');
  const gear = button('Settings', 'menu');
  gear.setAttribute('aria-expanded', 'false');
  gear.setAttribute('aria-controls', 'x-player-menu');
  controls.append(slider, button('Mute', 'dialog'), gear);
  const box = /** @type {HTMLElement} */ (/** @type {HTMLElement} */ (v.parentElement).parentElement);
  const layout = () => {
    const show = !o.hoverOnly || v.paused || !!menu;
    if (show && !controls.isConnected) box.append(controls);
    else if (!show) controls.remove();
  };
  v.addEventListener('pause', () => setTimeout(layout, 30));
  v.addEventListener('play', () => setTimeout(layout, 30));
  layout();
  const close = () => {
    const old = menu;
    menu = undefined;
    gear.setAttribute('aria-expanded', 'false');
    setTimeout(() => old?.remove(), 150);
    setTimeout(layout, 30);
  };
  /** @param {string} role @param {string} text @param {() => void} onClick */
  const entry = (role, text, onClick) => {
    const el = document.createElement('div');
    el.setAttribute('role', role);
    el.tabIndex = -1;
    el.textContent = text;
    el.addEventListener('click', onClick);
    return el;
  };
  const choose = (/** @type {string} */ label) => {
    picked = label;
    void load(wanted(), false);
  };
  const qualityList = () => {
    const rows = labels.map((label) => {
      const row = entry('menuitemradio', label, () => {
        close();
        choose(label);
      });
      row.setAttribute('aria-checked', String(label === picked));
      return row;
    });
    menu?.replaceChildren(entry('menuitem', 'Quality', () => undefined), ...rows);
  };
  gear.addEventListener('click', () => {
    if (menu) return close();
    menu = document.createElement('div');
    menu.id = 'x-player-menu';
    menu.setAttribute('role', 'menu');
    gear.setAttribute('aria-expanded', 'true');
    const level = labels[shown + 1];
    const opened = menu;
    setTimeout(() => {
      opened.append(
        entry('menuitem', 'Playback speed1x', () => undefined),
        ...(o.noQuality ? [] : [entry('menuitem', `Quality${picked === 'Auto' ? `Auto (${level})` : picked}`, () => setTimeout(qualityList, 20))]),
        entry('menuitem', 'Download video', () => undefined),
      );
      document.body.append(opened);
    }, 40);
  });
  (v.closest('[role="dialog"], article') ?? document.getElementById('app'))?.append(button('Repost', 'menu'), button('Share', 'menu'), button('More', 'menu'));

  const w = /** @type {any} */ (window);
  w.__xClicks = [];
  document.addEventListener('click', (e) => w.__xClicks.push(/** @type {Element} */ (e.target).closest('[role], button')?.textContent ?? '?'), true);
  /** 你自己在菜单里选过一档 */
  w.__xChoose = choose;
  w.__xState = () => ({ quality: picked, width: v.videoWidth, height: v.videoHeight, paused: v.paused, time: v.currentTime, src: v.currentSrc, menus: document.querySelectorAll('[role="menu"]').length, clicks: w.__xClicks.splice(0) });
  return true;
}

/** /xpage/media/<秒数>.wav：这段"视频"有多少秒；不是媒体路径返回 undefined */
export function xMediaSeconds(/** @type {string} */ path) {
  const m = /^\/xpage\/media\/(\d+)\.wav$/.exec(path);
  return m ? Number(m[1]) : undefined;
}

/** @param {string} path /xpage/ 开头的路径；认不出的返回 undefined（mock 回 404） */
export function xPage(path) {
  if (path === '/xpage/home') return homePage();
  if (path === `/xpage/${X_POST.user}/status/${X_POST.id}/video/1`) return videoViewPage();
  if (path === `/xpage/${X_GIF_POST.user}/status/${X_GIF_POST.id}`) return gifPage();
  if (path === `/xpage/${X_TEXT_POST.user}/status/${X_TEXT_POST.id}`) return textPage();
  if (path === `/xpage/i/broadcasts/${X_BROADCAST.id}`) return replayPage();
  if (path === `/xpage/i/broadcasts/${X_LIVE.id}`) return livePage();
  return undefined;
}
