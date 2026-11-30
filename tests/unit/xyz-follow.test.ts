// 小宇宙"关注的节目"（DECISIONS §94）：认节目页链接（分享参数不留）、从节目页取最新几集（页面数据 / 结构化摘要 / 都没有时照实报错）、
// 名单增删与本机数据的校验、该读不该读，以及服务层（请求形态、缓存、一个一个读、被拦下就停、失败不静默、导出）。

import { describe, expect, it } from 'vitest';
import { XYZ_FOLLOW } from '../../src/config/defaults';
import { ENDPOINTS } from '../../src/config/endpoints';
import {
  XyzFollowPageError,
  addFollow,
  defaultXyzFollows,
  followDue,
  followLabel,
  latestFetchedAt,
  parsePodcastInput,
  parsePodcastPage,
  removeFollow,
  sanitizeXyzFollows,
  type XyzFollowState,
} from '../../src/core/xyz-follow';
import type { AuthProvider } from '../../src/services/auth';
import type { AppContext } from '../../src/services/context';
import { exportAll } from '../../src/services/data-service';
import { stores } from '../../src/services/repo';
import { memoryKV, memoryLocker } from '../../src/services/storage';
import { addXyzFollow, refreshXyzFollows, removeXyzFollow } from '../../src/services/xyz-follow-service';

const NOW = Date.parse('2026-11-30T12:00:00Z');
const MIN = 60_000;
const PID = '5e285480418a84a046275bf2';
const PID2 = '5e4243cd418a84a0469573fb';
const eid = (n: number) => n.toString(16).padStart(24, '0');

interface Ep {
  eid?: string;
  title: string;
  pubDate: string;
}

const EPISODES: Ep[] = Array.from({ length: 15 }, (_, i) => ({
  eid: eid(100 + i),
  title: `第 ${15 - i} 期：测试单集`,
  pubDate: new Date(Date.parse('2026-11-30T06:15:47Z') - i * 7 * 24 * 3_600_000).toISOString(),
}));

/** 仿 2026-11-30 实测的节目页：页面数据在 script#__NEXT_DATA__，给搜索引擎的摘要在 script[type=application/ld+json] */
function page(pid: string, title: string, episodes: Ep[], opts: { next?: boolean; ld?: boolean } = {}): string {
  const next = { props: { pageProps: { podcast: { type: 'PODCAST', pid, title, episodeCount: 301, episodes: episodes.map((e) => ({ type: 'EPISODE', eid: e.eid, pid, title: e.title, pubDate: e.pubDate, description: '<b>节目简介</b>' })) } } }, page: '/podcast/[id]' };
  const ld = { '@context': 'http://schema.org', '@type': 'CreativeWork', name: title, workExample: episodes.map((e) => ({ '@type': 'AudioObject', name: e.title, datePublished: e.pubDate })) };
  return (
    `<!DOCTYPE html><html><head><meta charSet="utf-8"/><title>${title} | 小宇宙</title>` +
    (opts.ld === false ? '' : `<script name="schema:podcast-show" type="application/ld+json">${JSON.stringify(ld)}</script>`) +
    `</head><body><div id="__next"><h1>${title}</h1></div>` +
    (opts.next === false ? '' : `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(next).replace(/</g, '\\u003c')}</script>`) +
    `</body></html>`
  );
}

describe('认节目页链接', () => {
  it.each([
    [PID, PID],
    [`  ${PID} `, PID],
    [`https://www.xiaoyuzhoufm.com/podcast/${PID}`, PID],
    [`https://www.xiaoyuzhoufm.com/podcast/${PID}/`, PID],
    [`www.xiaoyuzhoufm.com/podcast/${PID}`, PID],
    // 分享出来的链接带 ?s=…（解开是分享者的小宇宙用户 ID）：只取节目 ID
    [`https://www.xiaoyuzhoufm.com/podcast/${PID}?s=eyJ1IjoiMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwIn0%3D`, PID],
    [`https://www.xiaoyuzhoufm.com/podcast/${PID}#top`, PID],
  ])('%s → %s', (input, pid) => expect(parsePodcastInput(input)).toEqual({ pid }));

  it.each([
    ['', /还没有填/],
    ['   ', /还没有填/],
    ['https://example.com/podcast/5e285480418a84a046275bf2', /不是小宇宙网页版/],
    ['https://www.xiaoyuzhoufm.com.evil.example/podcast/5e285480418a84a046275bf2', /不是小宇宙网页版/],
    ['https://api.xiaoyuzhoufm.com/podcast/5e285480418a84a046275bf2', /不是小宇宙网页版/],
    ['https://www.xiaoyuzhoufm.com/episode/6af02451b4a4e20202f67f19', /这是单集的链接/],
    ['https://www.xiaoyuzhoufm.com/podcast/123', /没认出节目 ID/],
    ['https://www.xiaoyuzhoufm.com/', /没认出节目 ID/],
    ['不是链接', /不是小宇宙网页版/],
  ])('认不出：%s', (input, problem) => expect(parsePodcastInput(input)).toEqual({ problem: expect.stringMatching(problem) }));

  it('预置名单里的 11 个节目 ID 都是 24 位十六进制、不重复，没有带任何链接参数', () => {
    const pids = XYZ_FOLLOW.defaults.map((d) => d.pid);
    expect(pids).toHaveLength(11);
    expect(new Set(pids).size).toBe(11);
    expect(pids.every((p) => /^[0-9a-f]{24}$/.test(p))).toBe(true);
    expect(XYZ_FOLLOW.defaults.map((d) => d.name)).toEqual(['跨', '津', '炖', '枫', '声动', '文化', '银河', '别的', '黑水', 'LinkStart', 'Talk三联']);
    expect(JSON.stringify(XYZ_FOLLOW)).not.toMatch(/[?&]s=|eyJ/);
  });
});

describe('从节目页取最新几集', () => {
  it(`页面数据里有 15 集：取最新 ${XYZ_FOLLOW.episodesShown} 集，新的在前，带单集 ID、标题和发布时间`, () => {
    const feed = parsePodcastPage(page(PID, '津津乐道', EPISODES), PID, NOW);
    expect(feed.fetchedAt).toBe(NOW);
    expect(feed.title).toBe('津津乐道');
    expect(feed.episodes).toHaveLength(XYZ_FOLLOW.episodesShown);
    expect(feed.episodes[0]).toEqual({ eid: eid(100), title: '第 15 期：测试单集', pubAt: Date.parse('2026-11-30T06:15:47Z') });
    expect(feed.episodes.map((e) => e.title)).toEqual(['第 15 期：测试单集', '第 14 期：测试单集', '第 13 期：测试单集', '第 12 期：测试单集', '第 11 期：测试单集']);
  });

  it('页面上的顺序不是按时间的（置顶的旧单集排在前面）：照发布时间排；同一集出现两次只留一条', () => {
    const shuffled = [EPISODES[7]!, EPISODES[2]!, EPISODES[0]!, EPISODES[2]!, EPISODES[1]!];
    const feed = parsePodcastPage(page(PID, '津津乐道', shuffled), PID, NOW);
    expect(feed.episodes.map((e) => e.eid)).toEqual([eid(100), eid(101), eid(102), eid(107)]);
  });

  it('不到 5 集的新节目有几集列几集；一集都没有时是空列表（不是错误）', () => {
    expect(parsePodcastPage(page(PID, '新节目', EPISODES.slice(0, 2)), PID, NOW).episodes).toHaveLength(2);
    expect(parsePodcastPage(page(PID, '新节目', []), PID, NOW)).toEqual({ fetchedAt: NOW, title: '新节目', episodes: [] });
  });

  it('页面内容不可信：ID、时间、标题不对的单集丢掉；标题里的标签和控制字符只当文字，过长的截断', () => {
    const bad: Ep[] = [
      { eid: 'not-an-id', title: 'ID 不对', pubDate: '2026-11-29T00:00:00Z' },
      { eid: eid(1), title: '时间不对', pubDate: 'yesterday' },
      { eid: eid(2), title: '   ', pubDate: '2026-11-28T00:00:00Z' },
      { eid: eid(3), title: '<img src=x onerror=alert(1)>\u0000\n  标题', pubDate: '2026-11-27T00:00:00Z' },
      { eid: eid(4), title: '长'.repeat(500), pubDate: '2026-11-26T00:00:00Z' },
    ];
    const feed = parsePodcastPage(page(PID, '<b>节目</b>', bad), PID, NOW);
    expect(feed.title).toBe('<b>节目</b>');
    expect(feed.episodes.map((e) => e.eid)).toEqual([eid(3), eid(4)]);
    expect(feed.episodes[0]!.title).toBe('<img src=x onerror=alert(1)> 标题');
    expect(Array.from(feed.episodes[1]!.title).length).toBeLessThanOrEqual(200);
  });

  it('页面数据读不出来（小宇宙改版）：退到结构化摘要，有标题和日期、没有单集 ID', () => {
    const feed = parsePodcastPage(page(PID, '津津乐道', EPISODES, { next: false }), PID, NOW);
    expect(feed.title).toBe('津津乐道');
    expect(feed.episodes).toHaveLength(XYZ_FOLLOW.episodesShown);
    expect(feed.episodes[0]).toEqual({ title: '第 15 期：测试单集', pubAt: Date.parse('2026-11-30T06:15:47Z') });
    // __NEXT_DATA__ 在、但不是合法 JSON 时一样
    const broken = page(PID, '津津乐道', EPISODES).replace('<script id="__NEXT_DATA__" type="application/json">{', '<script id="__NEXT_DATA__" type="application/json">{{');
    expect(parsePodcastPage(broken, PID, NOW).episodes[0]!.eid).toBeUndefined();
  });

  it.each([
    ['验证页 / 登录页', '<!DOCTYPE html><html><body>请完成验证</body></html>', /没找到单集列表/],
    ['空页面', '', /没找到单集列表/],
    ['别的节目的页面', page(PID2, '科技乱炖', EPISODES), /不是这个节目的页面/],
    ['大得不正常', 'x'.repeat(XYZ_FOLLOW.maxPageChars + 1), /大得不正常/],
  ])('读不懂时照实报错，不猜：%s', (_name, html, message) => {
    expect(() => parsePodcastPage(html, PID, NOW)).toThrow(XyzFollowPageError);
    expect(() => parsePodcastPage(html, PID, NOW)).toThrow(message);
  });
});

describe('名单与本机数据', () => {
  it('第一次用：预置名单；显示名用你起的，没起名就用节目本名', () => {
    const s = defaultXyzFollows();
    expect(s.podcasts.map((p) => p.name)).toEqual(XYZ_FOLLOW.defaults.map((d) => d.name));
    expect(followLabel({ pid: PID, name: '津', addedAt: 0 }, { fetchedAt: NOW, title: '津津乐道', episodes: [] })).toBe('津');
    expect(followLabel({ pid: PID, name: '', addedAt: 0 }, { fetchedAt: NOW, title: '津津乐道', episodes: [] })).toBe('津津乐道');
    expect(followLabel({ pid: PID, name: '', addedAt: 0 }, undefined)).toBe('未命名的节目');
  });

  it('添加：重复的不加、超过上限的不加；移除时连同读到的内容和失败记录一起删', () => {
    let s: XyzFollowState = { podcasts: [], feeds: {}, failures: {} };
    s = addFollow(s, PID, '  津 \n', NOW).state;
    expect(s.podcasts).toEqual([{ pid: PID, name: '津', addedAt: NOW }]);
    expect(addFollow(s, PID, '再来', NOW).problem).toMatch(/已经在名单里/);
    s = { ...s, feeds: { [PID]: { fetchedAt: NOW, title: '津津乐道', episodes: [] } }, failures: { [PID]: { at: NOW, message: '出错' } } };
    expect(removeFollow(s, PID)).toEqual({ podcasts: [], feeds: {}, failures: {} });
    let full: XyzFollowState = { podcasts: [], feeds: {}, failures: {} };
    for (let i = 0; i < XYZ_FOLLOW.maxPodcasts; i++) full = addFollow(full, eid(i), '', NOW).state;
    expect(addFollow(full, PID, '', NOW).problem).toMatch(/最多关注/);
  });

  it('清空名单后不会又变回预置的；存坏了的条目丢掉，不在名单里的节目的内容不留', () => {
    expect(sanitizeXyzFollows({ podcasts: [], feeds: {}, failures: {} }).podcasts).toEqual([]);
    expect(sanitizeXyzFollows(undefined).podcasts).toHaveLength(11);
    const s = sanitizeXyzFollows({
      podcasts: [{ pid: PID, name: '津', addedAt: 5 }, { pid: PID, name: '重复' }, { pid: 'bad' }, null, { pid: PID2, name: 7 }],
      feeds: {
        [PID]: { fetchedAt: NOW, title: '津津乐道', episodes: [{ eid: eid(1), title: '好的', pubAt: NOW }, { eid: 'x', title: '没有 ID 也行', pubAt: NOW }, { title: '', pubAt: NOW }, { title: '没时间' }] },
        [eid(9)]: { fetchedAt: NOW, title: '不在名单里', episodes: [] },
        [PID2]: { title: '没有读取时间' },
      },
      failures: { [PID2]: { at: NOW, message: '小宇宙出错（HTTP 500）', hint: '稍后再刷新' }, [PID]: { at: 'x', message: '坏的' } },
      extra: 1,
    });
    expect(s.podcasts).toEqual([
      { pid: PID, name: '津', addedAt: 5 },
      { pid: PID2, name: '', addedAt: 0 },
    ]);
    expect(Object.keys(s.feeds)).toEqual([PID]);
    expect(s.feeds[PID]!.episodes).toEqual([
      { eid: eid(1), title: '好的', pubAt: NOW },
      { title: '没有 ID 也行', pubAt: NOW },
    ]);
    expect(s.failures).toEqual({ [PID2]: { at: NOW, message: '小宇宙出错（HTTP 500）', hint: '稍后再刷新' } });
  });

  it(`该不该读：没读过的要读；${XYZ_FOLLOW.cacheMinutes} 分钟内读过的不读；刚失败的 ${XYZ_FOLLOW.retryMinutes} 分钟内不自动重读`, () => {
    const base: XyzFollowState = { podcasts: [{ pid: PID, name: '津', addedAt: 0 }], feeds: {}, failures: {} };
    expect(followDue(base, PID, NOW)).toBe(true);
    const fed = { ...base, feeds: { [PID]: { fetchedAt: NOW, title: '', episodes: [] } } };
    expect(followDue(fed, PID, NOW + (XYZ_FOLLOW.cacheMinutes - 1) * MIN)).toBe(false);
    expect(followDue(fed, PID, NOW + XYZ_FOLLOW.cacheMinutes * MIN)).toBe(true);
    const failed = { ...fed, failures: { [PID]: { at: NOW + 40 * MIN, message: '出错' } } };
    expect(followDue(failed, PID, NOW + 41 * MIN)).toBe(false);
    expect(followDue(failed, PID, NOW + (40 + XYZ_FOLLOW.retryMinutes) * MIN)).toBe(true);
    // 电脑的时钟往回调过：记着的时间在"将来"，不当成新鲜的
    expect(followDue(fed, PID, NOW - MIN)).toBe(true);
    expect(latestFetchedAt(fed)).toBe(NOW);
    expect(latestFetchedAt(base)).toBeUndefined();
  });
});

// ── 服务层 ──

interface Call {
  url: string;
  init: RequestInit | undefined;
}

const html = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
const pidOf = (url: string) => /\/podcast\/([0-9a-f]{24})$/.exec(url)?.[1] ?? '';
const okPage = (call: Call) => html(page(pidOf(call.url), `节目 ${pidOf(call.url).slice(0, 4)}`, EPISODES));

function setup(respond: (call: Call) => Response | Promise<Response> = okPage) {
  const calls: Call[] = [];
  const sleeps: number[] = [];
  let now = NOW;
  const http = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  const auth: AuthProvider = { configured: () => true, getToken: async () => 'ya29.unused', invalidate: async () => {}, status: async () => 'connected', disconnect: async () => ({ revoked: false }) };
  const ctx: AppContext = { kv: memoryKV(), locker: memoryLocker(), http, now: () => now, auth, endpoints: ENDPOINTS, timeZone: 'Asia/Shanghai' };
  const sleep = async (ms: number) => void sleeps.push(ms);
  return { ctx, calls, sleeps, sleep, setNow: (t: number) => (now = t) };
}

/** 名单只留两个节目，测试里好数 */
async function two(ctx: AppContext) {
  await stores.xyzFollows.write(ctx.kv, { podcasts: [{ pid: PID, name: '津', addedAt: 0 }, { pid: PID2, name: '炖', addedAt: 0 }], feeds: {}, failures: {} });
}

describe('关注的节目：服务层（mock fetch）', () => {
  it('第一次打开：预置的 11 个节目各读一次，按名单顺序、一个一个读，两次之间等一下；读到的记在本机', async () => {
    const { ctx, calls, sleeps, sleep } = setup();
    expect(await refreshXyzFollows(ctx, { sleep })).toEqual({ updated: 11, failed: 0, skipped: 0 });
    expect(calls.map((c) => pidOf(c.url))).toEqual(XYZ_FOLLOW.defaults.map((d) => d.pid));
    expect(sleeps).toEqual(Array.from({ length: 10 }, () => XYZ_FOLLOW.minIntervalMs));
    const s = await stores.xyzFollows.read(ctx.kv);
    expect(Object.keys(s.feeds)).toHaveLength(11);
    expect(s.feeds[PID]!.episodes).toHaveLength(XYZ_FOLLOW.episodesShown);
    expect(s.feeds[PID]!.fetchedAt).toBe(NOW);
    expect(s.failures).toEqual({});
  });

  it('请求形态：只 GET www.xiaoyuzhoufm.com/podcast/<节目 ID>，不带参数、Cookie、Referer、任何凭据，不跟随跳转', async () => {
    const { ctx, calls, sleep } = setup();
    await two(ctx);
    await refreshXyzFollows(ctx, { sleep });
    expect(calls.map((c) => c.url)).toEqual([`https://www.xiaoyuzhoufm.com/podcast/${PID}`, `https://www.xiaoyuzhoufm.com/podcast/${PID2}`]);
    for (const { init } of calls) {
      expect(init?.method ?? 'GET').toBe('GET');
      expect(init?.body).toBeUndefined();
      expect(init?.credentials).toBe('omit');
      expect(init?.referrerPolicy).toBe('no-referrer');
      expect(init?.redirect).toBe('manual');
      expect([...new Headers(init?.headers).keys()]).toEqual(['accept']);
    }
  });

  it('缓存期内再打开不发请求；手动刷新全部重读；过期后只读过期的', async () => {
    const { ctx, calls, sleep, setNow } = setup();
    await two(ctx);
    await refreshXyzFollows(ctx, { sleep });
    expect(await refreshXyzFollows(ctx, { sleep })).toEqual({ updated: 0, failed: 0, skipped: 0 });
    expect(calls).toHaveLength(2);
    setNow(NOW + 5 * MIN);
    expect((await refreshXyzFollows(ctx, { sleep, force: true })).updated).toBe(2);
    expect(calls).toHaveLength(4);
    // 只让第一个过期
    await stores.xyzFollows.update(ctx.kv, ctx.locker, (s) => ({ ...s, feeds: { ...s.feeds, [PID]: { ...s.feeds[PID]!, fetchedAt: NOW - 60 * MIN } } }));
    expect((await refreshXyzFollows(ctx, { sleep })).updated).toBe(1);
    expect(pidOf(calls[4]!.url)).toBe(PID);
    expect(calls).toHaveLength(5);
  });

  it('自动更新与手动刷新撞在一起：每个节目只请求一次', async () => {
    const { ctx, calls, sleep } = setup();
    await two(ctx);
    let t = NOW;
    const ticking: AppContext = { ...ctx, now: () => (t += 1) };
    const [a, b] = await Promise.all([refreshXyzFollows(ticking, { sleep }), refreshXyzFollows(ticking, { sleep, force: true })]);
    expect(calls).toHaveLength(2);
    expect(a.updated).toBe(2);
    expect(b.updated).toBe(0);
  });

  it.each([
    [() => new Response('', { status: 404 }), /没有这个节目（HTTP 404）/, false],
    [() => new Response('', { status: 500 }), /小宇宙出错（HTTP 500）/, true],
    [() => new Response('', { status: 429 }), /拒绝了这次请求（HTTP 429）/, true],
    [() => new Response('', { status: 403 }), /拒绝了这次请求（HTTP 403）/, true],
    [() => new Response(null, { status: 302, headers: { location: 'https://www.xiaoyuzhoufm.com/verify' } }), /转去了别的页面/, true],
    [() => html('<!DOCTYPE html><html><body>请完成验证</body></html>'), /没找到单集列表/, false],
    [
      () => {
        throw new TypeError('Failed to fetch');
      },
      /连不上小宇宙（www\.xiaoyuzhoufm\.com/,
      true,
    ],
  ])('失败用人话记在那个节目上，上一次读到的留着（%#）', async (fail, message, stops) => {
    let failing = false;
    const { ctx, calls, sleep, setNow } = setup((call) => (failing && pidOf(call.url) === PID ? fail() : okPage(call)));
    await two(ctx);
    await refreshXyzFollows(ctx, { sleep });
    failing = true;
    setNow(NOW + 60 * MIN);
    const r = await refreshXyzFollows(ctx, { sleep });
    const s = await stores.xyzFollows.read(ctx.kv);
    expect(s.failures[PID]).toMatchObject({ at: NOW + 60 * MIN, message: expect.stringMatching(message), hint: expect.any(String) });
    expect(s.feeds[PID]!.fetchedAt).toBe(NOW);
    expect(s.feeds[PID]!.episodes).toHaveLength(XYZ_FOLLOW.episodesShown);
    if (stops) {
      // 被拦下 / 连不上：这一轮就此停下，后面的节目不再去撞
      expect(r).toEqual({ updated: 0, failed: 1, skipped: 1, stopped: expect.stringMatching(message) });
      expect(calls).toHaveLength(3);
      expect(s.feeds[PID2]!.fetchedAt).toBe(NOW);
    } else {
      // 只是这个节目的问题：别的照常读
      expect(r).toEqual({ updated: 1, failed: 1, skipped: 0 });
      expect(s.feeds[PID2]!.fetchedAt).toBe(NOW + 60 * MIN);
    }
  });

  it(`刚失败的节目 ${XYZ_FOLLOW.retryMinutes} 分钟内再打开不自动重读（手动刷新可以）；读成功后失败记录消失`, async () => {
    let failing = true;
    const { ctx, calls, sleep, setNow } = setup((call) => (failing ? new Response('', { status: 404 }) : okPage(call)));
    await stores.xyzFollows.write(ctx.kv, { podcasts: [{ pid: PID, name: '津', addedAt: 0 }], feeds: {}, failures: {} });
    expect(await refreshXyzFollows(ctx, { sleep })).toEqual({ updated: 0, failed: 1, skipped: 0 });
    setNow(NOW + MIN);
    expect(await refreshXyzFollows(ctx, { sleep })).toEqual({ updated: 0, failed: 0, skipped: 0 });
    expect(calls).toHaveLength(1);
    failing = false;
    expect((await refreshXyzFollows(ctx, { sleep, force: true })).updated).toBe(1);
    expect((await stores.xyzFollows.read(ctx.kv)).failures).toEqual({});
    expect(calls).toHaveLength(2);
  });

  it('小宇宙功能在设置里关掉后不发请求', async () => {
    const { ctx, calls, sleep } = setup();
    await stores.settings.update(ctx.kv, ctx.locker, (s) => ({ ...s, xyz: { ...s.xyz, enabled: false } }));
    await expect(refreshXyzFollows(ctx, { sleep, force: true })).rejects.toMatchObject({ kind: 'input', message: expect.stringMatching(/已在设置中关闭/) });
    expect(calls).toHaveLength(0);
  });

  it('"打开这一页时自动更新"默认开着（用户要的是打开就能看到）', async () => {
    const { ctx } = setup();
    expect((await stores.settings.read(ctx.kv)).xyz.followAutoRefresh).toBe(true);
  });

  it('添加：粘贴带分享参数的链接，只存节目 ID 和你起的名字；只读新加的这一个；移除后内容一起删', async () => {
    const { ctx, calls, sleep } = setup();
    await stores.xyzFollows.write(ctx.kv, { podcasts: [{ pid: PID, name: '津', addedAt: 0 }], feeds: {}, failures: {} });
    const added = await addXyzFollow(ctx, `https://www.xiaoyuzhoufm.com/podcast/${PID2}?s=eyJ1IjoiMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwIn0%3D`, '炖');
    expect(added).toBe(PID2);
    expect(await refreshXyzFollows(ctx, { sleep, only: added, force: true })).toEqual({ updated: 1, failed: 0, skipped: 0 });
    expect(calls.map((c) => c.url)).toEqual([`https://www.xiaoyuzhoufm.com/podcast/${PID2}`]);
    let s = await stores.xyzFollows.read(ctx.kv);
    expect(s.podcasts[1]).toEqual({ pid: PID2, name: '炖', addedAt: NOW });
    expect(JSON.stringify(s)).not.toMatch(/eyJ|[?&]s=/);
    await expect(addXyzFollow(ctx, PID2)).rejects.toMatchObject({ kind: 'input', message: expect.stringMatching(/已经在名单里/) });
    await expect(addXyzFollow(ctx, 'https://example.com/')).rejects.toMatchObject({ kind: 'input', message: expect.stringMatching(/不是小宇宙网页版/) });
    await removeXyzFollow(ctx, PID2);
    s = await stores.xyzFollows.read(ctx.kv);
    expect(s.podcasts.map((p) => p.pid)).toEqual([PID]);
    expect(s.feeds[PID2]).toBeUndefined();
  });

  it('这一轮进行中被移出名单的节目：不再读，读到的也不存', async () => {
    const { ctx, calls, sleep } = setup(async (call) => {
      if (pidOf(call.url) === PID) await removeXyzFollow(ctx, PID2);
      return okPage(call);
    });
    await two(ctx);
    expect((await refreshXyzFollows(ctx, { sleep })).updated).toBe(1);
    expect(calls).toHaveLength(1);
    expect(Object.keys((await stores.xyzFollows.read(ctx.kv)).feeds)).toEqual([PID]);
  });

  it('名单和读到的内容随"导出全部数据"一起导出', async () => {
    const { ctx, sleep } = setup();
    await two(ctx);
    await refreshXyzFollows(ctx, { sleep });
    const file = await exportAll(ctx);
    expect((file.data.xyzFollows as XyzFollowState).feeds[PID]!.title).toBe('节目 5e28');
  });
});
