// @ts-check
// e2e 用的仿 Muse 网页版（muse.ai）页面（由 mock 服务在 /mchat/ 下提供；DECISIONS §115）。
// 注意：这一份的页面结构是"猜"的，不是实测的——muse.ai 登录后的页面要用账号才能看到，开发时拿不到。
// 照着写的只有公开查得到的几样：网址规则（站点首页 / thread/main 是主聊天，thread/<会话 ID> 是旁聊）、
// 界面文案（"主聊天""旁聊""新旁聊""显示更多"、给读屏软件的"用户消息：…""助手消息：…"），以及用户的描述
// （左侧栏里每个旁聊只显示标题；鼠标停上去才出现"12月14日"这样的日期和完整标题）。
// 因为拿不准真实结构，这里故意把几种可能的写法都摆上，让页面脚本的每一层认法都有东西可测：
// - 悬停日期：写在那一行里链接外面（out）、写在链接里面（in）、写在挂在 body 下面的浮层里（float），或一直带着 <time datetime>（time）；
// - 消息：元素上带 aria-label（label）、消息里一个只给读屏软件看的小标注（mark）、带 data-message-* 属性（attr）、什么标记都没有（layout）；
// - 消息之间的日期分隔行（"今天""昨天""12月14日"）；消息正文里碰巧写着的日期、指向别的旁聊的链接（都不该被当成列表里的东西）。
// 2026-12-21 在真实的 muse.ai 上手测后补了一种左侧栏（__sidebarMode('plain')，照用户的截图）：旁聊那几行不是链接、页面上哪儿都没有会话 ID，
// 行是 role="button" 的 div；选中的（当前打开的）那一行底色不同，并且常驻显示着"2h"这样的相对时间和"⋯"按钮，别的行鼠标停上去才有。
// 2026-12-28 又补了一种（__sidebarMode('overlay')），这一种是照真实页面的结构写的（在用户自己的 Chrome 里只看结构、不记内容，DECISIONS §148）：
// 左边一条 72px 的图标栏（绝对定位）；会话列表是个浮层，和图标栏装在同一个外壳里，点左上角的 Chats 才出现（光标在 Search 里），盖住对话区左边，
// 点别处、点了一行就收起，收起时整个从页面上拿掉（'overlay-keep' 是万一改成留在 DOM 里、只是看不见的写法）；
// 对话区自己带着 72px 的左边距；输入框是另外一块，钉在窗口底下；左上角的按钮在旁聊里写的是旁聊的标题，另有给读屏软件的"Open chat and side chats"；
// 行是 role="button" 的 div，不是链接、页面上没有会话 ID，选中的那一行没有认得出的记号。
// 单页应用：在站内点左侧栏，网址先换、消息稍后才到；刷新后列表收回到前 6 个加一个"显示更多"。
// 页面把自己元素上的点击次数记在 sessionStorage，并记下每次自己渲染后的样子，用来确认 TubeMuse 从不点、不改 Muse 的页面。

export const MUSE_APP_PATH = '/mchat/';
export const MUSE_LIBRARY_PATH = '/mchat/library';
export const museThreadPath = (/** @type {string} */ id) => `/mchat/thread/${id}`;

/** 主聊天最后一条（三段，一行放不下：用来测"悬停看全文"） */
export const MUSE_MAIN_LAST = ['早上好！今天有三件事值得留意：第一，上午十点的评审会需要你带上上周整理的数据；', '第二，下午记得把旅行计划里的机票订掉，价格这两天在涨；', '第三，晚上留半小时复盘本周的读书笔记，这样周末可以轻松一点。'];

/**
 * @typedef {{ r: 'user' | 'assistant'; p: string[]; extra?: string; days?: number; shape?: 'head' | 'beside' | 'voice' } | { divider: number }} MuseItem
 * @typedef {{ id: string; title: string; days: number; hover: 'out' | 'in' | 'float' | 'time' | 'none'; style: 'label' | 'mark' | 'attr' | 'layout'; items: MuseItem[] }} MuseThread
 */

/** 消息里的朗读 / 音频播放器：一个没有字的按钮和播放位置（2026-12-21 真实页面上最后一条被读成了"Muse：0:00"，DECISIONS §119） */
const PLAYER = '<div class="player"><button type="button" aria-label="朗读"></button><span class="clock">0:00</span></div>';
const PLAYER_PAIR = '<div class="player"><button type="button" aria-label="播放"></button><span class="clock">0:00</span><span class="clock">1:12</span></div>';

/** 旁聊，按 Muse 左侧栏的顺序（最近聊过的在上）。days：几天前更新的。前 6 个默认显示，后 2 个在"显示更多"后面 @type {Record<'today' | 'yest' | 'two' | 'timed' | 'quiet' | 'week' | 'ten' | 'old', MuseThread>} */
export const MUSE_THREADS = {
  today: {
    // 用户给的例子里的会话 ID
    id: 'b66e9038-3669-4ef0-90d6-2caed342fb61',
    title: 'TubeMuse 新标签页的设计',
    days: 0,
    hover: 'out',
    style: 'mark',
    items: [
      { r: 'assistant', p: ['方案 A 是把标签加在「QQ」后面。'] },
      // 语音输入的那种：标注和播放器（"0:00"）在消息的小标题栏里，文字在它旁边（2026-12-21 手测后补，DECISIONS §119）
      { r: 'user', p: ['好的，就这么办'], shape: 'head' },
    ],
  },
  yest: {
    id: '0a1b2c3d-1111-4222-8333-444455556666',
    title: '读书笔记：《思考，快与慢》',
    days: 1,
    hover: 'in',
    style: 'label',
    items: [
      { divider: 12 },
      { r: 'user', p: ['第二章讲了什么？'] },
      { r: 'assistant', p: ['讲的是系统一和系统二。'] },
      { divider: 1 },
      { r: 'user', p: ['第三章呢？'] },
      // 正文里碰巧有一格写着"今天"：它在消息里面，不是日期分隔行
      { r: 'assistant', p: ['第三章讲的是锚定效应，可以照这张表复习：'], extra: '<table><tr><td>今天</td><td>复习第三章</td></tr><tr><td>12月1日</td><td>读第四章</td></tr></table>' },
    ],
  },
  two: {
    id: '9f8e7d6c-aaaa-4bbb-8ccc-ddddeeeeffff',
    title: '健身计划',
    days: 2,
    hover: 'in',
    style: 'label',
    items: [
      { r: 'user', p: ['深蹲做几组？'] },
      { r: 'assistant', p: ['先做三组，每组十二个。'] },
    ],
  },
  timed: {
    id: '12345678-90ab-4cde-8f01-234567890abc',
    title: '周报草稿',
    days: 3,
    hover: 'time',
    style: 'attr',
    items: [
      { r: 'user', p: ['周报写到哪了？'] },
      // 消息里带着一个音频播放器（当前位置和总时长挨着写）
      { r: 'assistant', p: ['写完了前两节。'], extra: PLAYER_PAIR },
    ],
  },
  quiet: {
    id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    title: '没划过的旁聊',
    days: 5,
    hover: 'none',
    style: 'layout',
    items: [
      { r: 'user', p: ['这个旁聊的第一句。'] },
      { r: 'assistant', p: ['这个旁聊的最后一句。'] },
    ],
  },
  week: {
    id: '0f0f0f0f-2222-4333-8444-555566667777',
    title: 'side note：年底旅行计划（机票、住宿、每天的安排，以及要不要带上相机和三脚架）',
    days: 7,
    hover: 'float',
    style: 'attr',
    items: [
      { r: 'user', p: ['订哪天的机票？'], days: 8 },
      // 消息里有一个指向别的旁聊的链接（不在左侧栏里，不该被算成一个旁聊）
      { r: 'assistant', p: ['建议订周五晚上的。', '住宿可以参考之前那次聊的：'], extra: '<a href="/mchat/thread/ffffffff-0000-4000-8000-000000000000">上次的住宿讨论</a>', days: 7 },
    ],
  },
  ten: {
    id: 'cccccccc-3333-4444-8555-666677778888',
    title: '菜谱收集',
    days: 10,
    hover: 'float',
    style: 'label',
    items: [
      { r: 'user', p: ['红烧肉要炖多久？'] },
      // 带标注的那个元素只是消息里的朗读播放器（看得见的字只有"0:00"），正文在它旁边；同一块里还有一个时长"0:07"（不是日期分隔行）
      { r: 'assistant', p: ['小火四十分钟左右。'], shape: 'beside' },
    ],
  },
  old: {
    id: 'dddddddd-4444-4555-8666-777788889999',
    title: '英语口语练习',
    days: 40,
    hover: 'out',
    style: 'label',
    items: [
      { r: 'user', p: ['How do I introduce myself?'] },
      { r: 'assistant', p: ['Start with your name and what you do.'] },
    ],
  },
};

/** 主聊天：左侧栏里没有它的日期；消息之间有日期分隔行，最后一个是"今天" @type {MuseItem[]} */
const MAIN_ITEMS = [{ divider: 3 }, { r: 'user', p: ['帮我想想这周的安排'] }, { r: 'assistant', p: ['好的，先列三件事。'] }, { divider: 0 }, { r: 'user', p: ['早上好，今天有什么要注意的？'] }, { r: 'assistant', p: MUSE_MAIN_LAST, extra: PLAYER }];

/** 默认显示几个旁聊（其余在"显示更多"后面） */
export const MUSE_VISIBLE = 6;

// 页面里跑的脚本（不做类型检查：它只在仿页面里用）。不用模板字符串，免得和外面这一层打架。
const CLIENT = String.raw`
(function (DATA) {
  var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var threads = DATA.threads.slice();
  var expanded = false;
  var hovering = null;
  var extra = {};
  var root = document.getElementById('root');
  var layer = document.getElementById('layer');
  var DAY = 86400000;
  var clicks = function () { return Number(sessionStorage.getItem('mchat-clicks') || '0'); };
  Object.defineProperty(window, '__nativeClicks', { get: clicks });
  // 只数不是用户自己点的（脚本调 click() / dispatchEvent 出来的）：测试替用户真的点左侧栏时不算
  document.addEventListener('click', function (e) { if (!e.isTrusted) sessionStorage.setItem('mchat-clicks', String(clicks() + 1)); }, true);
  var snap = function () { window.__rendered = root.innerHTML + '\u0000' + layer.innerHTML; };

  // 日期的写法：今天、昨天、更早的是"12月14日"
  var label = function (days) {
    if (days === 0) return '今天';
    if (days === 1) return '昨天';
    var d = new Date(Date.now() - days * DAY);
    return (d.getMonth() + 1) + '月' + d.getDate() + '日';
  };
  var iso = function (days) { return new Date(Date.now() - days * DAY).toISOString(); };
  var clock = function () { var d = new Date(); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  var current = function () {
    var p = location.pathname.replace(/\/+$/, '');
    if (p === '/mchat' || p === '/mchat/thread/main') return { main: true };
    var m = /^\/mchat\/thread\/([^/]+)$/.exec(p);
    var t = m ? threads.filter(function (x) { return x.id === m[1]; })[0] : null;
    return t ? { thread: t } : {};
  };

  // 左侧栏的写法：links 是带会话网址的链接（最初猜的）；plain 是照真实页面截图写的——不是链接，页面上没有会话 ID
  var mode = sessionStorage.getItem('mchat-side') || 'links';
  var overlay = function () { return mode.indexOf('overlay') === 0; };
  var panelOpen = false;
  window.__panelOpens = 0;
  // 脚本（不是用户自己）点了什么：按钮的 id 或那一行的字
  window.__scriptClicks = [];
  document.addEventListener('click', function (e) { if (!e.isTrusted) window.__scriptClicks.push(e.target.id || String(e.target.textContent).slice(0, 40)); }, true);
  var dress = function () { document.documentElement.dataset.mode = overlay() ? 'overlay' : ''; if (overlay()) { expanded = true; document.documentElement.lang = 'en'; } };
  window.__sidebarMode = function (m) { mode = m; sessionStorage.setItem('mchat-side', m); dress(); renderSide(); if (overlay()) renderMain(); };
  function rail() { return '<div class="rail"><button type="button" aria-label="Chat">💬</button><button type="button" aria-label="Search">🔍</button><button type="button" aria-label="Library">📚</button></div>'; }
  function panelHtml() {
    if (!panelOpen && mode !== 'overlay-keep') return '';
    return '<nav id="panel" class="' + (panelOpen ? '' : 'shut') + '"><div class="find"><input type="search" placeholder="Search"><button type="button" aria-label="More">⋯</button></div>' + plainSidebar() + '</nav>';
  }
  function openPanel() {
    if (panelOpen) return;
    panelOpen = true;
    window.__panelOpens += 1;
    renderSide();
    document.querySelector('#panel input').focus();
  }
  function shutPanel() { if (panelOpen) { panelOpen = false; hovering = null; renderSide(); } }
  document.addEventListener('pointerdown', function (e) { if (panelOpen && !(e.target instanceof Element && e.target.closest('#panel'))) shutPanel(); });
  // 有的浮层库在打开之后才开始听 document 上的 click：同一次点击要是还没过去，会被它当成"点了别处"
  document.addEventListener('click', function (e) { if (panelOpen && !(e.target instanceof Element && e.target.closest('#panel, #chats, .item'))) shutPanel(); });
  var shownNow = [];
  function plainSidebar() {
    var cur = current();
    shownNow = expanded ? threads : threads.slice(0, DATA.visible);
    var rows = shownNow.map(function (t) {
      // bare：选中的那一行没有任何记号（不高亮、不常驻显示日期）——只能靠"用户点了哪一行"对上
      var active = cur.thread === t && mode === 'plain';
      var deco = active || hovering === t.id ? '<span class="d">' + (t.days === 0 ? '2h' : label(t.days)) + '</span><button class="opt" type="button" aria-label="旁聊选项">⋯</button>' : '';
      return '<div class="item' + (active ? ' on' : '') + '" role="button" tabindex="0"><span class="t">' + esc(t.title) + '</span>' + deco + '</div>';
    }).join('');
    return '<div class="item main-chat' + (cur.main && mode === 'plain' ? ' on' : '') + '" role="button" tabindex="0"><span>' + (overlay() ? 'Main chat' : '主聊天') + '</span></div>' +
      '<div class="group"><span class="h">' + (overlay() ? 'Side chats' : '旁聊') + '</span><button type="button" aria-label="新旁聊">+</button></div>' +
      '<div class="list">' + rows + '</div>' + (!expanded && threads.length > DATA.visible ? '<div class="more" role="button" tabindex="0">显示更多</div>' : '');
  }

  // ── 左侧栏 ──
  function sidebar() {
    if (overlay()) return rail() + panelHtml();
    if (mode === 'plain' || mode === 'bare') return plainSidebar();
    var cur = current();
    var shown = expanded ? threads : threads.slice(0, DATA.visible);
    var rows = shown.map(function (t) {
      // 今天的那一行带着钟点（"今天 14:05"，就是此刻）：TubeMuse 把它读成日期后面的 HH:MM
      var date = t.days === 0 ? '今天 ' + clock() : label(t.days);
      var on = hovering === t.id;
      var time = t.hover === 'time' ? '<time datetime="' + iso(t.days) + '" hidden></time>' : '';
      return '<li class="row' + (cur.thread === t ? ' on' : '') + '" data-id="' + t.id + '">' +
        '<a href="/mchat/thread/' + t.id + '"><span class="t">' + esc(t.title) + '</span>' + (on && t.hover === 'in' ? '<span class="d">' + date + '</span>' : '') + '</a>' + time +
        (on && t.hover === 'out' ? '<span class="d">' + date + '</span>' : '') +
        '<button class="opt" type="button" aria-label="更多选项">⋯</button></li>';
    }).join('');
    return '<a class="main-chat' + (cur.main ? ' on' : '') + '" href="/mchat/">主聊天</a><a class="lib" href="/mchat/library">资源库</a>' +
      '<div class="group"><h2>旁聊</h2><button type="button" aria-label="新旁聊">+</button></div>' +
      '<ul id="threads">' + rows + '</ul>' + (!expanded && threads.length > DATA.visible ? '<button id="more" type="button">显示更多</button>' : '');
  }
  function floating() {
    var t = threads.filter(function (x) { return x.id === hovering; })[0];
    return t && t.hover === 'float' ? '<div role="tooltip" class="tip"><div class="full">' + esc(t.title) + '</div><div class="d">' + label(t.days) + '</div></div>' : '';
  }

  // ── 消息（几种写法）──
  var WHO = { user: '用户消息：', assistant: '助手消息：' };
  var PLAYER = '<div class="player"><button type="button" aria-label="朗读"></button><span class="clock">0:00</span></div>';
  function message(style, m, i) {
    var body = m.p.map(function (x) { return '<p>' + esc(x) + '</p>'; }).join('') + (m.extra || '');
    // 带播放器的几种写法（m.shape；2026-12-21 手测后补，DECISIONS §119）
    // voice：整条只有一个播放器，没有文字（语音消息）
    if (m.shape === 'voice') {
      var only = '<div class="player"><button type="button" aria-label="播放"></button><span class="clock">0:00</span><span class="clock">0:07</span></div>';
      if (style === 'label') return '<div class="msg ' + m.r + '" role="group" aria-label="' + WHO[m.r] + '">' + only + '</div>';
      if (style === 'attr') return '<div class="msg ' + m.r + '" data-message-id="m' + i + '" data-message-author-role="' + m.r + '">' + only + '</div>';
      return '<div class="msg ' + m.r + '"><span class="sr-only">' + WHO[m.r] + '</span>' + only + '</div>';
    }
    // head：只给读屏软件看的标注和播放器在消息的小标题栏里，正文在标题栏旁边
    if (m.shape === 'head') return '<div class="msg ' + m.r + '"><div class="head"><span class="sr-only">' + WHO[m.r] + '</span>' + PLAYER + '</div><div class="bubble">' + body + '</div></div>';
    // beside：带 aria-label 的元素只是播放器，正文在它旁边；同一块里另有一个时长
    if (m.shape === 'beside') return '<div class="turn"><div class="player" role="group" aria-label="' + esc(WHO[m.r] + m.p.join(' ')) + '"><button type="button" aria-label="朗读"></button><span class="clock">0:00</span></div><div class="bubble">' + body + '</div><div class="meta"><span>0:07</span></div></div>';
    if (style === 'label') return '<div class="msg ' + m.r + '" role="group" aria-label="' + esc(WHO[m.r] + m.p.join(' ')) + '"><div class="bubble">' + body + '</div></div>';
    if (style === 'mark') return '<div class="msg ' + m.r + '"><span class="sr-only">' + WHO[m.r] + '</span><div class="bubble">' + body + '</div></div>';
    if (style === 'attr') return '<div class="msg ' + m.r + '" data-message-id="m' + i + '" data-message-author-role="' + m.r + '"><div class="bubble">' + body + '</div>' + (m.days !== undefined ? '<time datetime="' + iso(m.days) + '">' + label(m.days) + '</time>' : '') + '</div>';
    return '<div class="turn"><div class="plain">' + body + '</div></div>';
  }
  function conversation() {
    var cur = current();
    if (!cur.main && !cur.thread) return '<header><h1>资源库</h1></header><p class="empty">这里没有聊天。</p>';
    var style = cur.main ? 'label' : cur.thread.style;
    var key = cur.main ? 'main' : cur.thread.id;
    var items = (cur.main ? DATA.main : cur.thread.items).concat(extra[key] || []);
    var html = items.map(function (m, i) { return m.divider !== undefined ? '<div class="day"><span>' + label(m.divider) + '</span></div>' : message(style, m, i); }).join('');
    return '<header>' + (overlay() ? '<button id="chats" type="button"><i>☰</i><span>' + esc(cur.main ? 'Chats' : cur.thread.title) + '</span><span class="sr-only">Unread chats</span><span class="sr-only">Open chat and side chats</span></button>' : '') + '<h1>' + esc(cur.main ? '主聊天' : cur.thread.title) + '</h1></header><div id="messages">' + html + '</div>' +
      '<form id="composer" onsubmit="return false"><textarea placeholder="问点什么" aria-label="输入消息"></textarea><button type="button">发送</button></form>';
  }

  var pending;
  function renderSide() { document.getElementById('side').innerHTML = sidebar(); layer.innerHTML = overlay() ? '' : floating(); bind(); snap(); }
  function renderMain() {
    document.getElementById('main').innerHTML = conversation();
    // 真实页面上输入框不在对话区里面，是和它并排的另一块
    var dock = document.getElementById('dock');
    if (dock) dock.remove();
    var form = document.getElementById('composer');
    if (overlay() && form) {
      dock = document.createElement('div');
      dock.id = 'dock';
      dock.append(form);
      root.append(dock);
    }
    var chats = document.getElementById('chats');
    if (chats) chats.addEventListener('click', openPanel);
    snap();
  }
  function bind() {
    Array.prototype.forEach.call(document.querySelectorAll('#threads li'), function (li) {
      li.addEventListener('mouseenter', function () { if (hovering !== li.dataset.id) { hovering = li.dataset.id; renderSide(); } });
      li.addEventListener('mouseleave', function () { if (hovering === li.dataset.id) { hovering = null; renderSide(); } });
    });
    var mainRow = document.querySelector('#panel .main-chat');
    if (mainRow) mainRow.addEventListener('click', function () { shutPanel(); window.__go('/mchat/', { delay: 200 }); });
    // plain：行上没有会话 ID，页面自己按第几行记着是哪个旁聊；点一行就在站内换过去
    Array.prototype.forEach.call(document.querySelectorAll('.list .item'), function (el, i) {
      var t = shownNow[i];
      el.addEventListener('mouseenter', function () { if (hovering !== t.id) { hovering = t.id; renderSide(); } });
      el.addEventListener('mouseleave', function () { if (hovering === t.id) { hovering = null; renderSide(); } });
      el.addEventListener('click', function (e) { if (e.target instanceof Element && e.target.closest('.opt')) return; if (overlay()) shutPanel(); window.__go('/mchat/thread/' + t.id, { delay: 300 }); });
    });
  }
  // 站内跳转：网址和左侧栏先换，消息过 delay 毫秒才到（这之间主区是空的）
  window.__go = function (path, opts) {
    history.pushState({}, '', path);
    if (pending) clearTimeout(pending);
    document.getElementById('main').innerHTML = '<p class="empty">正在加载…</p>';
    renderSide();
    pending = setTimeout(function () { pending = undefined; renderMain(); }, (opts && opts.delay) || 0);
  };
  window.addEventListener('popstate', function () { renderSide(); renderMain(); });
  document.addEventListener('click', function (e) {
    var a = e.target instanceof Element ? e.target.closest('a[href^="/mchat/"]') : null;
    if (!a) return;
    e.preventDefault();
    window.__go(a.getAttribute('href'), { delay: 300 });
  });
  // "显示更多"（测试替用户展开；TubeMuse 不会点它）
  window.__more = function () { expanded = true; renderSide(); };
  // 这个旁聊在 Muse 里删掉了
  window.__remove = function (id) { threads = threads.filter(function (t) { return t.id !== id; }); renderSide(); };
  // 在当前聊天里说一句：多出一条用户消息，这个旁聊挪到左侧栏最上面，然后助手的回复一个字一个字地出来
  window.__say = function (text, reply) {
    var cur = current();
    var key = cur.main ? 'main' : cur.thread.id;
    var list = (extra[key] = extra[key] || []);
    list.push({ r: 'user', p: [text] });
    if (cur.thread) { cur.thread.days = 0; threads = [cur.thread].concat(threads.filter(function (t) { return t !== cur.thread; })); }
    renderSide();
    renderMain();
    var answer = { r: 'assistant', p: [''] };
    var n = 0;
    var tick = function () {
      if (n === 0) list.push(answer);
      n = Math.min(reply.length, n + 3);
      answer.p = [reply.slice(0, n)];
      renderMain();
      if (n < reply.length) setTimeout(tick, 120);
    };
    setTimeout(tick, 400);
  };
  // 当前聊天里多出一条现成的消息（不是一个字一个字出来的）；m.shape 见 message()
  window.__put = function (m) {
    var cur = current();
    var key = cur.main ? 'main' : cur.thread.id;
    (extra[key] = extra[key] || []).push(m);
    renderMain();
  };
  dress();
  renderSide();
  renderMain();
})`;

const esc = (/** @type {string} */ s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);

const STYLE =
  `body { margin: 0; font: 14px/1.5 system-ui, sans-serif; } nav { padding: 8px; background: #f4f4f5; } nav a { display: block; padding: 4px 6px; color: #111; text-decoration: none; }` +
  ` nav .on, nav .on > a { font-weight: 700; } .group { display: flex; justify-content: space-between; align-items: center; } .group h2 { font-size: 12px; margin: 6px; color: #666; }` +
  ` #threads { list-style: none; margin: 0; padding: 0; } #threads li { display: flex; align-items: center; gap: 6px; } #threads a { flex: 1; min-width: 0; display: flex; gap: 6px; }` +
  ` .item { display: flex; align-items: center; gap: 6px; padding: 4px 6px; border-radius: 6px; cursor: pointer; } .item.on { background: #dcdce0; } .item:hover { background: #e9e9ec; } .more { padding: 4px 6px; color: #555; cursor: pointer; }` +
  ` .t { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .d { flex: none; font-size: 12px; color: #777; } .opt { flex: none; }` +
  ` main { padding: 8px 12px; } .msg, .turn { margin: 6px 0; } .user .bubble { background: #e8f0ff; } .bubble, .plain { padding: 6px 8px; border-radius: 8px; } .player { display: flex; gap: 6px; font-size: 12px; color: #666; } .player button { width: 16px; height: 16px; } .bubble p, .plain p { margin: 0 0 4px; }` +
  ` .day { text-align: center; font-size: 12px; color: #888; } .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }` +
  ` .tip { position: fixed; left: 40px; bottom: 8px; padding: 6px 8px; background: #222; color: #fff; border-radius: 6px; pointer-events: none; } textarea { width: 100%; box-sizing: border-box; }` +
  // 浮层那一种（照真实页面）：外壳绝对定位，装着 72px 的图标栏和 240px 的浮层；对话区左边距 72px；输入框钉在底下
  ` [data-mode="overlay"] body { height: 100vh; overflow: hidden; } [data-mode="overlay"] #root { position: relative; display: flex; height: 100vh; } [data-mode="overlay"] #side { position: absolute; left: 0; top: 0; bottom: 0; z-index: 26; display: flex; padding: 0; background: none; } .rail { width: 72px; box-sizing: border-box; border-right: 1px solid #e5e5e5; background: #fff; } .rail button { display: block; margin: 14px auto; border: 0; background: none; }` +
  ` [data-mode="overlay"] #main { flex: 1; min-width: 0; margin-left: 72px; display: flex; flex-direction: column; padding: 0 16px 80px; background: #fdfdfd; } [data-mode="overlay"] #main header { display: flex; align-items: center; gap: 12px; } [data-mode="overlay"] #main h1 { font-size: 16px; } [data-mode="overlay"] #messages { flex: 1; overflow: auto; } #chats { max-width: 40%; overflow: hidden; white-space: nowrap; border: 0; border-radius: 16px; padding: 6px 14px; box-shadow: 0 1px 6px #0002; background: #fff; } #chats i { margin-right: 6px; font-style: normal; }` +
  ` #dock { position: fixed; left: 72px; right: 0; bottom: 8px; z-index: 20; padding: 0 16px; } #dock form { margin: 0; }` +
  ` #panel { width: 240px; box-sizing: border-box; padding: 12px; background: #fff; box-shadow: 6px 0 18px #0003; z-index: 40; overflow: auto; } #panel.shut { display: none; } #panel input { width: 80%; }`;

/** @param {string} path /mchat/ 开头的路径；认不出的返回 undefined（mock 回 404） */
export function musePage(path) {
  const p = path.replace(/\/+$/, '');
  const thread = /^\/mchat\/thread\/([^/]+)$/.exec(p)?.[1];
  const known = p === '/mchat' || p === MUSE_LIBRARY_PATH || thread === 'main' || Object.values(MUSE_THREADS).some((t) => t.id === thread);
  if (!known) return undefined;
  const data = { threads: Object.values(MUSE_THREADS), main: MAIN_ITEMS, visible: MUSE_VISIBLE };
  // 服务器先出一个空壳，页面脚本马上渲染（和真实的单页应用一样：内容是脚本画出来的）
  return (
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc('Muse')}</title><style>${STYLE}</style></head>` +
    `<body><div id="root"><nav id="side" aria-label="侧边栏"></nav><main id="main"></main></div><div id="layer"></div>` +
    `<script>${CLIENT}(${JSON.stringify(data).replace(/</g, '\\u003c')});</script></body></html>`
  );
}
