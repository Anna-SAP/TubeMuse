// 收藏的导出 / 导入（DECISIONS §99、§112）：小红书、小宇宙（收藏 + 关注的节目）、Suno、QQ 音乐——导出再导入原样回来；导入到已有收藏的浏览器时
// 合并去重（标签并在一起、收藏时间取最早、本机的信息为准、缺的补上）；文件当不可信输入；预置名单的例外；上限；给你看的说明。
import { describe, expect, it } from 'vitest';
import { FAVORITES, QQ_MUSIC, TAGS, XHS, XYZ_FOLLOW } from '../../src/config/defaults';
import {
  buildFavoritesFile,
  describeFile,
  describeReport,
  favoritesCountText,
  favoritesTotal,
  isPresetFollows,
  mergeQqMusicFavorites,
  mergeSunoFavorites,
  mergeXhsFavorites,
  mergeXyzFollowFavorites,
  mergeXyzSavedFavorites,
  parseFavoritesFile,
  type FavoritesPlatform,
  type ParsedFavorites,
} from '../../src/core/favorites-file';
import type { QqMusicState, QqSavedSong } from '../../src/core/qqmusic';
import type { SunoSavedSong, SunoState } from '../../src/core/suno';
import type { XhsSavedNote, XhsSavedUser, XhsState } from '../../src/core/xhs';
import type { XyzSaved } from '../../src/core/xyz';
import { defaultXyzFollows, type XyzFollowState } from '../../src/core/xyz-follow';
import type { AppContext } from '../../src/services/context';
import { exportAll } from '../../src/services/data-service';
import { exportFavorites, importFavorites, previewFavoritesImport, readFavorites } from '../../src/services/favorites-service';
import { stores } from '../../src/services/repo';
import { memoryKV, memoryLocker } from '../../src/services/storage';
import { fakeSecret } from './fake-secrets';

const NOW = Date.parse('2026-12-06T08:00:00Z');
const DAY = 86_400_000;

// ── 测试数据（ID 都是假的，形状与真实的一样）──
const N1 = '67a1b2c3d4e5f60718293a4b';
const N2 = '67a1b2c3d4e5f60718293a4c';
const N3 = '67a1b2c3d4e5f60718293a4d';
const U1 = '5f0a1b2c3d4e5f6071829304';
const U2 = '5f0a1b2c3d4e5f6071829305';
const note = (id: string, over: Partial<XhsSavedNote> = {}): XhsSavedNote => ({
  id,
  title: `笔记 ${id.slice(-2)}`,
  url: `https://www.xiaohongshu.com/explore/${id}?xsec_token=tok${id.slice(-2)}&xsec_source=pc_feed`,
  authorId: U1,
  authorName: '博主甲',
  publishedAt: NOW - 3 * DAY,
  timeSource: 'page',
  savedAt: NOW - DAY,
  tags: ['读书'],
  ...over,
});
const user = (id: string, over: Partial<XhsSavedUser> = {}): XhsSavedUser => ({ id, name: `博主 ${id.slice(-2)}`, url: `https://www.xiaohongshu.com/user/profile/${id}`, savedAt: NOW - 2 * DAY, tags: [], ...over });

const E1 = '6a1b2c3d4e5f607182930a01';
const E2 = '6a1b2c3d4e5f607182930a02';
const P1 = '5e285480418a84a046275bf2';
const P2 = '670f3da40d2f24f28978736f';
const P9 = '6a0000000000000000000009';

const S1 = '3f2a1b9c-0d4e-4f5a-8b6c-7d8e9f0a1b2c';
const S2 = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const S3 = '226e9571-0e3b-49fd-9432-3eb2f4d66597';
const song = (id: string, over: Partial<SunoSavedSong> = {}): SunoSavedSong => ({
  id,
  title: 'Countdown 26 - Melancholic UK garage',
  author: 'anna',
  handle: 'anna',
  duration: 344,
  cover: `https://cdn2.suno.ai/image_${id}.jpeg`,
  savedAt: NOW - DAY,
  tags: ['UK garage'],
  ...over,
});

const Q1 = '000UmAJY2n3GsM';
const Q2 = '0023yoQL46TVa4';
const Q3 = '359984147'; // 单曲页也认纯数字的编号
const qq = (id: string, over: Partial<QqSavedSong> = {}): QqSavedSong => ({
  id,
  title: '던 (DAWN)',
  singers: ['Stupid Cool'],
  album: '던 (DAWN)',
  savedAt: NOW - DAY,
  tags: ['K-pop'],
  ...over,
});

const ctx = () => ({ kv: memoryKV(), locker: memoryLocker(), now: () => NOW, timeZone: 'Asia/Shanghai', auth: { disconnect: async () => undefined } }) as unknown as AppContext;

function parsed(r: ReturnType<typeof parseFavoritesFile>): ParsedFavorites {
  if ('problem' in r) throw new Error(r.problem);
  return r;
}

/** 在一个浏览器里导出、在另一个（空的）浏览器里导入 */
async function moveTo(from: AppContext, to: AppContext, platform: FavoritesPlatform) {
  const { text, filename } = await exportFavorites(from, platform);
  const p = parsed(parseFavoritesFile(text, platform, NOW));
  return { filename, text, report: await importFavorites(to, p) };
}

describe('收藏的导出 / 导入：导出再导入，收藏原样回来', () => {
  it('小红书：笔记与博主（标签、收藏时间、发布时间、链接、博主的最新笔记）一样不少', async () => {
    const a = ctx();
    const latest = { at: NOW - 5 * 3_600_000, notes: [{ id: N3, title: '最新一篇', time: NOW - 2 * DAY, url: `https://www.xiaohongshu.com/user/profile/${U1}/${N3}?xsec_token=zz&xsec_source=pc_user` }] };
    const state: XhsState = {
      notes: { [N1]: note(N1, { tags: ['读书', '待看'] }), [N2]: note(N2, { publishedAt: NOW - 9 * DAY, timeSource: 'id', tags: [] }) },
      users: { [U1]: user(U1, { tags: ['作家'], latest }), [U2]: user(U2) },
    };
    await stores.xhs.write(a.kv, state);
    const b = ctx();
    const { filename, text, report } = await moveTo(a, b, 'xhs');
    expect(filename).toBe('tubemuse-xiaohongshu-favorites-2026-12-06.json');
    expect(await stores.xhs.read(b.kv)).toEqual(await stores.xhs.read(a.kv));
    expect(report.parts.map((p) => [p.label, p.added, p.existing])).toEqual([
      ['笔记', 2, 0],
      ['博主', 2, 0],
    ]);
    const file = JSON.parse(text);
    expect(file).toMatchObject({ app: 'TubeMuse', kind: 'favorites', platform: 'xhs', formatVersion: FAVORITES.formatVersion, summary: '笔记 2 条、博主 2 位' });
    expect(Object.keys(file.data)).toEqual(['xhs']);
  });

  it('小宇宙：收藏的单集与节目、关注的节目名单（名称、顺序、读到的几集）都带过去；读失败的记录不带', async () => {
    const a = ctx();
    const saved: XyzSaved = {
      episodes: { [E1]: { id: E1, title: '第 1 集', podcastTitle: '津津乐道', pid: P1, cover: 'https://image.xyzcdn.net/abc.jpg', duration: 3600, pubDate: '2026-11-30T00:00:00.000Z', tags: ['AI'], savedAt: NOW - 3 * DAY } },
      podcasts: { [P1]: { id: P1, title: '津津乐道', tags: ['常听'], savedAt: NOW - 4 * DAY } },
    };
    const follows: XyzFollowState = {
      podcasts: [
        { pid: P2, name: '跨', addedAt: 0 },
        { pid: P9, name: '我加的', addedAt: NOW - DAY },
      ],
      feeds: { [P2]: { fetchedAt: NOW - 3_600_000, title: '跨国串门儿计划', episodes: [{ eid: E2, title: '#857', pubAt: NOW - DAY }] } },
      failures: { [P9]: { at: NOW - 60_000, message: '小宇宙拒绝了这次请求（HTTP 429）' } },
    };
    await stores.xyzSaved.write(a.kv, saved);
    await stores.xyzFollows.write(a.kv, follows);
    const b = ctx();
    const { filename, text } = await moveTo(a, b, 'xyz');
    expect(filename).toBe('tubemuse-xiaoyuzhou-favorites-2026-12-06.json');
    expect(await stores.xyzSaved.read(b.kv)).toEqual(saved);
    expect(await stores.xyzFollows.read(b.kv)).toEqual({ ...follows, failures: {} });
    expect(JSON.parse(text).summary).toBe('收藏的单集 1 集、收藏的节目 1 个、关注的节目 2 个');
    expect(text).not.toContain('HTTP 429');
  });

  it('Suno：全部收藏的歌（同名的版本按 ID 分开）带过去', async () => {
    const a = ctx();
    const state: SunoState = { songs: { [S1]: song(S1), [S2]: song(S2, { duration: 364, tags: [] }), [S3]: song(S3, { title: '别的歌', author: undefined, handle: undefined, cover: undefined }) } };
    delete state.songs[S3]!.author;
    delete state.songs[S3]!.handle;
    delete state.songs[S3]!.cover;
    await stores.suno.write(a.kv, state);
    const b = ctx();
    const { filename } = await moveTo(a, b, 'suno');
    expect(filename).toBe('tubemuse-suno-favorites-2026-12-06.json');
    expect(await stores.suno.read(b.kv)).toEqual(state);
  });

  it('QQ 音乐：全部收藏的单曲（歌名、几位歌手、专辑、标签、收藏时间）带过去；文件名和说明用"QQ"这一页', async () => {
    const a = ctx();
    const state: QqMusicState = {
      songs: { [Q1]: qq(Q1), [Q2]: qq(Q2, { title: '合唱的歌', singers: ['歌手甲', '歌手乙'], tags: [] }), [Q3]: qq(Q3, { title: '没有专辑的', savedAt: NOW - 9 * DAY }) },
    };
    delete state.songs[Q3]!.album;
    await stores.qqMusic.write(a.kv, state);
    const b = ctx();
    const { filename, text, report } = await moveTo(a, b, 'qqMusic');
    expect(filename).toBe('tubemuse-qqmusic-favorites-2026-12-06.json');
    expect(await stores.qqMusic.read(b.kv)).toEqual(state);
    expect(report.parts.map((p) => [p.label, p.added, p.existing])).toEqual([['单曲', 3, 0]]);
    const file = JSON.parse(text);
    expect(file).toMatchObject({ app: 'TubeMuse', kind: 'favorites', platform: 'qqMusic', formatVersion: FAVORITES.formatVersion, summary: '单曲 3 首' });
    expect(Object.keys(file.data)).toEqual(['qqMusic']);
    expect(file.note).toContain('侧边栏「QQ」页点"导入收藏"');
  });

  it('再导入一次同一个文件：什么都不变（都算本机已有，没有要补的）', async () => {
    const a = ctx();
    await stores.suno.write(a.kv, { songs: { [S1]: song(S1), [S2]: song(S2) } });
    const { text } = await exportFavorites(a, 'suno');
    const before = await stores.suno.read(a.kv);
    const report = await importFavorites(a, parsed(parseFavoritesFile(text, 'suno', NOW)));
    expect(await stores.suno.read(a.kv)).toEqual(before);
    expect(report.parts[0]).toMatchObject({ incoming: 2, added: 0, existing: 2, updated: 0, skipped: 0 });
    expect(describeReport(report, false)).toEqual(['歌：2 首本机已有、已合并，没有要补的']);
  });
});

describe('导入到已有收藏的浏览器：合并去重', () => {
  it('同一条只留一条：标签并在一起（不分大小写，本机的在前），收藏时间取最早，本机的信息为准、缺的补上', () => {
    const local: SunoState = { songs: { [S1]: song(S1, { savedAt: NOW - DAY, tags: ['夜跑', 'uk GARAGE'], title: '本机的标题' }) } };
    delete local.songs[S1]!.cover;
    delete local.songs[S1]!.duration;
    const incoming: SunoState = { songs: { [S1]: song(S1, { savedAt: NOW - 30 * DAY, tags: ['UK garage', '精选'], title: '文件里的标题' }), [S2]: song(S2) } };
    const r = mergeSunoFavorites(local, incoming);
    expect(r.state.songs[S1]).toEqual({ ...song(S1), title: '本机的标题', savedAt: NOW - 30 * DAY, tags: ['夜跑', 'uk GARAGE', '精选'] });
    expect(r.state.songs[S2]).toEqual(song(S2));
    expect(r.parts[0]).toMatchObject({ incoming: 2, added: 1, existing: 1, updated: 1, skipped: 0 });
  });

  it('QQ 音乐：按歌曲 ID 合并；歌名、专辑本机为准、缺的补上；歌手本机一位都没有时才用文件里的；到了上限多出的不导入', () => {
    const local: QqMusicState = {
      songs: {
        [Q1]: qq(Q1, { title: '', singers: [], tags: ['夜跑', 'k-POP'] }),
        [Q2]: qq(Q2, { title: '本机的歌名', singers: ['本机的歌手'], savedAt: NOW - 2 * DAY }),
      },
    };
    delete local.songs[Q1]!.album;
    const incoming: QqMusicState = {
      songs: {
        [Q1]: qq(Q1, { savedAt: NOW - 30 * DAY, tags: ['K-pop', '收藏夹'] }),
        [Q2]: qq(Q2, { title: '文件里的歌名', singers: ['文件里的歌手', '另一位'], album: '文件里的专辑' }),
        [Q3]: qq(Q3),
      },
    };
    const r = mergeQqMusicFavorites(local, incoming);
    expect(r.state.songs[Q1]).toEqual({ ...qq(Q1), savedAt: NOW - 30 * DAY, tags: ['夜跑', 'k-POP', '收藏夹'] });
    expect(r.state.songs[Q2]).toEqual(qq(Q2, { title: '本机的歌名', singers: ['本机的歌手'], album: '던 (DAWN)', savedAt: NOW - 2 * DAY }));
    expect(r.state.songs[Q3]).toEqual(qq(Q3));
    expect(r.parts).toEqual([{ label: '单曲', unit: '首', incoming: 3, added: 1, existing: 2, updated: 1, skipped: 0 }]);
    expect(describeReport({ parts: r.parts, invalid: 0, tagsTrimmed: 0 }, true)).toEqual(['单曲：新增 1 首；2 首本机已有、合并成一条，其中 1 首会补上标签或信息']);

    const full: QqMusicState = { songs: {} };
    for (let i = 0; i < QQ_MUSIC.maxItems - 1; i++) full.songs[`${i + 1}`] = qq(`${i + 1}`);
    const x = mergeQqMusicFavorites(full, { songs: { [Q1]: qq(Q1, { savedAt: NOW - 9 * DAY }), [Q2]: qq(Q2, { savedAt: NOW }) } });
    expect(Object.keys(x.state.songs).length).toBe(QQ_MUSIC.maxItems);
    expect(x.state.songs[Q2]).toBeDefined();
    expect(x.state.songs[Q1]).toBeUndefined();
    expect(x.parts[0]).toMatchObject({ added: 1, skipped: 1 });
  });

  it('本机有、文件里没有的照样留着（导入什么都不删）', () => {
    const local: SunoState = { songs: { [S3]: song(S3) } };
    const r = mergeSunoFavorites(local, { songs: { [S1]: song(S1) } });
    expect(Object.keys(r.state.songs).sort()).toEqual([S1, S3].sort());
  });

  it('小红书笔记：发布时间只升级（页面数据的比 ID 推算的准）；本机链接没带 xsec_token 时换上文件里带的', () => {
    const plainUrl = `https://www.xiaohongshu.com/explore/${N1}`;
    const local: XhsState = { notes: { [N1]: note(N1, { url: plainUrl, publishedAt: NOW - 4 * DAY, timeSource: 'id' }), [N2]: note(N2) }, users: {} };
    const incoming: XhsState = { notes: { [N1]: note(N1), [N2]: note(N2, { publishedAt: NOW - 8 * DAY, timeSource: 'id', url: plainUrl.replace(N1, N2) }) }, users: {} };
    const r = mergeXhsFavorites(local, incoming);
    expect(r.state.notes[N1]).toMatchObject({ publishedAt: NOW - 3 * DAY, timeSource: 'page', url: note(N1).url });
    // 本机已经是页面数据里的时间、带着令牌：不被文件里推算的时间和不带令牌的链接换掉
    expect(r.state.notes[N2]).toEqual(note(N2));
    expect(r.parts[0]).toMatchObject({ existing: 2, updated: 1 });
  });

  it('小红书博主：卡片下的最新笔记取记下得晚的那一份；名字本机为准', () => {
    const older = { at: NOW - 3 * DAY, notes: [{ title: '旧的', time: NOW - 5 * DAY }] };
    const newer = { at: NOW - DAY, notes: [{ title: '新的', time: NOW - 2 * DAY }] };
    expect(mergeXhsFavorites({ notes: {}, users: { [U1]: user(U1, { latest: older }) } }, { notes: {}, users: { [U1]: user(U1, { latest: newer, name: '改过名' }) } }).state.users[U1]).toMatchObject({ latest: newer, name: user(U1).name });
    expect(mergeXhsFavorites({ notes: {}, users: { [U1]: user(U1, { latest: newer }) } }, { notes: {}, users: { [U1]: user(U1, { latest: older }) } }).state.users[U1]?.latest).toEqual(newer);
    const noLatest = mergeXhsFavorites({ notes: {}, users: { [U1]: user(U1) } }, { notes: {}, users: { [U1]: user(U1, { latest: older }) } });
    expect(noLatest.state.users[U1]?.latest).toEqual(older);
    expect(noLatest.parts[1]).toMatchObject({ existing: 1, updated: 1 });
  });

  it('小宇宙收藏：单集和节目分别按 ID 合并', () => {
    const local: XyzSaved = { episodes: { [E1]: { id: E1, title: '', podcastTitle: '津津乐道', tags: ['a'], savedAt: NOW } }, podcasts: {} };
    const incoming: XyzSaved = {
      episodes: { [E1]: { id: E1, title: '第 1 集', podcastTitle: '另一个写法', duration: 100, tags: ['b'], savedAt: NOW - DAY } },
      podcasts: { [P1]: { id: P1, title: '津津乐道', tags: [], savedAt: NOW } },
    };
    const r = mergeXyzSavedFavorites(local, incoming);
    expect(r.state.episodes[E1]).toEqual({ id: E1, title: '第 1 集', podcastTitle: '津津乐道', duration: 100, tags: ['a', 'b'], savedAt: NOW - DAY });
    expect(r.state.podcasts[P1]).toBeDefined();
    expect(r.parts.map((p) => [p.label, p.added, p.existing, p.updated])).toEqual([
      ['收藏的单集', 0, 1, 1],
      ['收藏的节目', 1, 0, 0],
    ]);
  });

  it('关注的节目：本机名单在前、文件里多出的接在后面；名称本机为准；读到的几集取读得晚的；本机比它新的失败记录留着', () => {
    const local: XyzFollowState = {
      podcasts: [
        { pid: P1, name: '', addedAt: NOW - DAY },
        { pid: P2, name: '我起的', addedAt: NOW - 2 * DAY },
      ],
      feeds: { [P1]: { fetchedAt: NOW - 10, title: '津津乐道', episodes: [] }, [P2]: { fetchedAt: NOW - 5 * DAY, title: '跨', episodes: [] } },
      failures: { [P2]: { at: NOW - 4 * DAY, message: '读失败' } },
    };
    const incoming: XyzFollowState = {
      podcasts: [
        { pid: P9, name: '新的', addedAt: NOW - 9 * DAY },
        { pid: P1, name: '津', addedAt: NOW - 20 * DAY },
        { pid: P2, name: '文件里的名字', addedAt: 0 },
      ],
      feeds: { [P1]: { fetchedAt: NOW - DAY, title: '旧', episodes: [] }, [P2]: { fetchedAt: NOW - 3 * DAY, title: '跨（新）', episodes: [] } },
      failures: {},
    };
    const r = mergeXyzFollowFavorites(local, incoming);
    expect(r.state.podcasts).toEqual([
      { pid: P1, name: '津', addedAt: NOW - 20 * DAY },
      { pid: P2, name: '我起的', addedAt: NOW - 2 * DAY },
      { pid: P9, name: '新的', addedAt: NOW - 9 * DAY },
    ]);
    expect(r.state.feeds[P1]?.title).toBe('津津乐道');
    expect(r.state.feeds[P2]?.title).toBe('跨（新）');
    expect(r.state.failures).toEqual({}); // 失败比用上的这一份旧：不留
    expect(r.parts[0]).toMatchObject({ incoming: 3, added: 1, existing: 2, updated: 1 });
    expect(r.presetReplaced).toBeUndefined();
  });

  it('关注的节目：这个浏览器里还是没动过的预置名单时，换成文件里的名单（你在旧浏览器里删掉的预置节目不会又冒出来）', () => {
    const preset = defaultXyzFollows();
    expect(isPresetFollows(preset)).toBe(true);
    const mine: XyzFollowState = { podcasts: [{ pid: P2, name: '跨国', addedAt: 0 }, { pid: P9, name: '我加的', addedAt: NOW - DAY }], feeds: {}, failures: {} };
    const r = mergeXyzFollowFavorites(preset, mine);
    expect(r.state.podcasts).toEqual(mine.podcasts);
    expect(r.presetReplaced).toEqual({ dropped: XYZ_FOLLOW.defaults.length - 1 });
    expect(r.parts[0]).toMatchObject({ added: 1, existing: 1 });
    expect(describeReport({ parts: r.parts, invalid: 0, tagsTrimmed: 0, presetReplaced: r.presetReplaced }, true).join('\n')).toContain(`会换成文件里的名单；预置的节目里有 ${XYZ_FOLLOW.defaults.length - 1} 个不在文件的名单中，会去掉`);
    // 改过一点的名单就不是"预置"：照常合并（删掉的那个预置节目在文件里有，合并时就加回来）
    const edited = { ...preset, podcasts: preset.podcasts.slice(1) };
    expect(isPresetFollows(edited)).toBe(false);
    expect(mergeXyzFollowFavorites(edited, mine).state.podcasts.map((p) => p.pid)).toEqual([...edited.podcasts.map((p) => p.pid), P2, P9]);
    expect(isPresetFollows({ ...preset, podcasts: preset.podcasts.map((p, i) => (i ? p : { ...p, name: '改名' })) })).toBe(false);
    // 文件里的名单是空的：不把预置的清掉
    expect(mergeXyzFollowFavorites(preset, { podcasts: [], feeds: {}, failures: {} }).state.podcasts).toEqual(preset.podcasts);
  });

  it('到了收藏上限：多出的不导入，照实数出来（最近收藏的优先）', () => {
    const many: XyzFollowState = { podcasts: [], feeds: {}, failures: {} };
    for (let i = 0; i < XYZ_FOLLOW.maxPodcasts; i++) many.podcasts.push({ pid: `b${i.toString(16).padStart(23, '0')}`, name: `${i}`, addedAt: NOW });
    const r = mergeXyzFollowFavorites(many, { podcasts: [{ pid: P9, name: 'x', addedAt: NOW }], feeds: {}, failures: {} });
    expect(r.state.podcasts.length).toBe(XYZ_FOLLOW.maxPodcasts);
    expect(r.parts[0]).toMatchObject({ added: 0, skipped: 1 });
    expect(describeReport({ parts: r.parts, invalid: 0, tagsTrimmed: 0 }, true)).toEqual(['关注的节目：1 个超出收藏上限、不会导入']);

    const full: XhsState = { notes: {}, users: {} };
    for (let i = 0; i < XHS.maxItems - 1; i++) {
      const id = `7${i.toString(16).padStart(23, '0')}`;
      full.notes[id] = note(id);
    }
    const x = mergeXhsFavorites(full, { notes: { [N1]: note(N1, { savedAt: NOW - 9 * DAY }), [N2]: note(N2, { savedAt: NOW }) }, users: {} });
    expect(Object.keys(x.state.notes).length).toBe(XHS.maxItems);
    expect(x.state.notes[N2]).toBeDefined();
    expect(x.state.notes[N1]).toBeUndefined();
    expect(x.parts[0]).toMatchObject({ added: 1, skipped: 1 });
  });

  it('合并后标签超过每条的上限：多出的不加，并说明有几条', () => {
    const tags = (p: string) => Array.from({ length: TAGS.maxPerItem }, (_, i) => `${p}${i}`);
    const r = mergeSunoFavorites({ songs: { [S1]: song(S1, { tags: tags('a') }) } }, { songs: { [S1]: song(S1, { tags: tags('b') }) } });
    expect(r.state.songs[S1]?.tags).toEqual(tags('a'));
    expect(r.tagsTrimmed).toBe(1);
    expect(describeReport({ parts: r.parts, invalid: 0, tagsTrimmed: r.tagsTrimmed }, false).join('\n')).toContain(`1 条合并后标签超过上限（每条最多 ${TAGS.maxPerItem} 个），多出的标签没有加上`);
  });

  it('先看会怎样（不写入），确认后才写入；两次之间本机又变了时按写入那一刻的本机合并', async () => {
    const c = ctx();
    await stores.suno.write(c.kv, { songs: { [S1]: song(S1, { tags: [] }) } });
    const file = buildFavoritesFile('suno', { suno: { songs: { [S1]: song(S1), [S2]: song(S2) } } }, NOW, '2026-12-06').file;
    const p = parsed(parseFavoritesFile(JSON.stringify(file), 'suno', NOW));
    const preview = await previewFavoritesImport(c, p);
    expect(preview.parts[0]).toMatchObject({ added: 1, existing: 1, updated: 1 });
    expect(Object.keys((await stores.suno.read(c.kv)).songs)).toEqual([S1]);
    expect(describeReport(preview, true)).toEqual(['歌：新增 1 首；1 首本机已有、合并成一条，其中 1 首会补上标签或信息']);
    await stores.suno.update(c.kv, c.locker, (s) => ({ songs: { ...s.songs, [S3]: song(S3) } }));
    const done = await importFavorites(c, p);
    expect(Object.keys((await stores.suno.read(c.kv)).songs).sort()).toEqual([S1, S2, S3].sort());
    expect(describeReport(done, false)).toEqual(['歌：新增了 1 首；1 首本机已有、已合并，其中 1 首补上了标签或信息']);
  });
});

describe('读你选的文件（不可信输入）', () => {
  const sunoFile = (data: unknown, over: Record<string, unknown> = {}) => JSON.stringify({ app: 'TubeMuse', kind: 'favorites', platform: 'suno', formatVersion: 1, exportedAt: new Date(NOW).toISOString(), data, ...over });

  it('认不出来的文件照实说原因', () => {
    const problem = (text: string, platform: FavoritesPlatform = 'suno') => {
      const r = parseFavoritesFile(text, platform, NOW);
      return 'problem' in r ? r.problem : '';
    };
    expect(problem('不是 JSON')).toContain('读不出 JSON');
    expect(problem(JSON.stringify({ app: 'Other', data: {} }))).toContain('不是 TubeMuse 导出的文件');
    expect(problem(JSON.stringify([1, 2]))).toContain('不是 TubeMuse 导出的文件');
    expect(problem(sunoFile({}, { formatVersion: 2 }))).toContain('先把这个浏览器里的 TubeMuse 更新到最新');
    expect(problem(sunoFile({ suno: { songs: {} } }), 'xhs')).toBe('这是Suno的收藏文件：请到侧边栏「Suno」页导入');
    // QQ 音乐的收藏在侧边栏「QQ」页（标签名和平台名不一样）
    expect(problem(sunoFile({ suno: { songs: {} } }), 'qqMusic')).toBe('这是Suno的收藏文件：请到侧边栏「Suno」页导入');
    expect(problem(sunoFile({ qqMusic: { songs: {} } }, { platform: 'qqMusic' }), 'suno')).toBe('这是QQ 音乐的收藏文件：请到侧边栏「QQ」页导入');
    expect(problem(sunoFile({ suno: { songs: {} } }, { platform: 'qqMusic' }), 'qqMusic')).toContain('这个文件里没有QQ 音乐的收藏');
    expect(problem(sunoFile({ suno: { songs: {} } }, { platform: 'evil' }))).toContain('格式认不出来');
    expect(problem(sunoFile({ xhs: { notes: {} } }))).toContain('这个文件里没有Suno的收藏');
    expect(problem(sunoFile({ suno: 'x' }))).toContain('这个文件里没有Suno的收藏');
    expect(problem(sunoFile({}, { kind: 'other' }))).toContain('格式认不出来');
  });

  it('坏的条目丢掉、数出来；不认识的字段不留；只认 Suno 自己的封面地址', () => {
    const text = sunoFile({
      suno: {
        songs: {
          [S1]: { ...song(S1), extra: '<script>', cover: 'https://evil.example/x.jpeg' },
          bad: { id: 'not-a-uuid', title: 'x', savedAt: NOW, tags: [] },
          [S2]: { id: S2, title: 'no savedAt', tags: [] },
          __proto__: { id: S3, title: 'proto', savedAt: NOW, tags: [] },
        },
      },
      xhs: { notes: { [N1]: note(N1) } },
    });
    const p = parsed(parseFavoritesFile(text, 'suno', NOW));
    const expected = song(S1) as Partial<SunoSavedSong>;
    delete expected.cover;
    expect(p.payload.suno?.songs[S1]).toEqual(expected);
    expect(Object.keys(p.payload)).toEqual(['suno']); // 别的平台的数据不碰
    expect(p.payload.suno?.songs[S2]).toBeUndefined();
    expect(Object.getPrototypeOf(p.payload.suno?.songs)).toBe(Object.prototype);
    expect(p.invalid).toBeGreaterThanOrEqual(2);
    expect(describeReport({ parts: [], invalid: 2, tagsTrimmed: 0 }, true)).toContain('文件里有 2 条数据不完整或已损坏，读不出来，会跳过。');
  });

  it('QQ 音乐：歌曲 ID 不对、没有收藏时间的丢掉、数出来；歌手名单逐个清理；不认识的字段不留', () => {
    const text = JSON.stringify({
      app: 'TubeMuse',
      kind: 'favorites',
      platform: 'qqMusic',
      formatVersion: 1,
      exportedAt: new Date(NOW).toISOString(),
      data: {
        qqMusic: {
          songs: {
            [Q1]: { ...qq(Q1), singers: ['Stupid Cool', '', 'Stupid Cool', 42], extra: '<script>', cover: 'https://evil.example/x.jpg' },
            bad: { id: '../evil', title: 'x', singers: [], savedAt: NOW, tags: [] },
            [Q2]: { id: Q2, title: 'no savedAt', singers: [], tags: [] },
          },
        },
        suno: { songs: { [S1]: song(S1) } },
      },
    });
    const p = parsed(parseFavoritesFile(text, 'qqMusic', NOW));
    expect(Object.keys(p.payload)).toEqual(['qqMusic']); // 别的平台的数据不碰
    expect(p.payload.qqMusic?.songs).toEqual({ [Q1]: qq(Q1) });
    expect(p.invalid).toBe(2);
    expect(describeFile(p, 'Asia/Shanghai')).toBe('这是QQ 音乐收藏文件，导出于 2026/12/06 16:00，里面有 单曲 1 首。');
  });

  it('文件开头带 BOM 也认；关注的节目缺名单（或不是列表）时这一块当没有，不当成空名单', () => {
    const base = { app: 'TubeMuse', kind: 'favorites', platform: 'xyz', formatVersion: 1, exportedAt: 'x' };
    const p = parsed(parseFavoritesFile(`﻿${JSON.stringify({ ...base, data: { xyzSaved: { episodes: {}, podcasts: {} }, xyzFollows: { podcasts: 'oops' } } })}`, 'xyz', NOW));
    expect(p.payload.xyzFollows).toBeUndefined();
    expect(p.exportedAt).toBeUndefined();
    expect(parsed(parseFavoritesFile(JSON.stringify({ ...base, data: { xyzFollows: { podcasts: [] } } }), 'xyz', NOW)).payload).toEqual({ xyzFollows: { podcasts: [], feeds: {}, failures: {} } });
  });

  it('设置页"导出全部数据"的文件也能导入：只取这一页的那一块', async () => {
    const a = ctx();
    await stores.xhs.write(a.kv, { notes: { [N1]: note(N1) }, users: {} });
    await stores.suno.write(a.kv, { songs: { [S1]: song(S1) } });
    await stores.xyzSaved.write(a.kv, { episodes: {}, podcasts: { [P1]: { id: P1, title: '津津乐道', tags: [], savedAt: NOW } } });
    const full = JSON.stringify(await exportAll(a));
    const p = parsed(parseFavoritesFile(full, 'xhs', NOW));
    expect(p.source).toBe('full');
    expect(Object.keys(p.payload)).toEqual(['xhs']);
    expect(describeFile(p, 'Asia/Shanghai')).toBe('这是"导出全部数据"的文件，只取其中的这一部分，导出于 2026/12/06 16:00，里面有 笔记 1 条、博主 0 位。');
    const b = ctx();
    await importFavorites(b, p);
    expect(await stores.xhs.read(b.kv)).toEqual(await stores.xhs.read(a.kv));
    expect((await stores.suno.read(b.kv)).songs).toEqual({});
    // QQ 音乐的那一块：只取它，别的不碰
    await stores.qqMusic.write(a.kv, { songs: { [Q1]: qq(Q1) } });
    const full2 = JSON.stringify(await exportAll(a));
    const qp = parsed(parseFavoritesFile(full2, 'qqMusic', NOW));
    expect(Object.keys(qp.payload)).toEqual(['qqMusic']);
    await importFavorites(b, qp);
    expect(await stores.qqMusic.read(b.kv)).toEqual({ songs: { [Q1]: qq(Q1) } });
    expect(await stores.xhs.read(b.kv)).toEqual(await stores.xhs.read(a.kv));
    // 旧浏览器从没打开过"关注的节目"时全量导出里没有这一块：只导入收藏，名单不动
    const xyz = parsed(parseFavoritesFile(full, 'xyz', NOW));
    expect(Object.keys(xyz.payload)).toEqual(['xyzSaved']);
    expect(parseFavoritesFile(JSON.stringify({ ...JSON.parse(full), data: {} }), 'suno', NOW)).toEqual({ problem: '这个"导出全部数据"的文件里没有Suno的收藏' });
    expect(parseFavoritesFile(full, 'qqMusic', NOW)).toEqual({ problem: '这个"导出全部数据"的文件里没有QQ 音乐的收藏' });
  });
});

describe('条数与说明', () => {
  it('按钮上的数和文件里的说明', async () => {
    const c = ctx();
    expect(favoritesTotal('xyz', await readFavorites(c, 'xyz'))).toBe(XYZ_FOLLOW.defaults.length);
    expect(favoritesCountText('xyz', await readFavorites(c, 'xyz'))).toBe(`收藏的单集 0 集、收藏的节目 0 个、关注的节目 ${XYZ_FOLLOW.defaults.length} 个`);
    expect(favoritesTotal('suno', await readFavorites(c, 'suno'))).toBe(0);
    await stores.qqMusic.write(c.kv, { songs: { [Q1]: qq(Q1), [Q2]: qq(Q2) } });
    expect(favoritesTotal('qqMusic', await readFavorites(c, 'qqMusic'))).toBe(2);
    expect(favoritesCountText('qqMusic', await readFavorites(c, 'qqMusic'))).toBe('单曲 2 首');
    const { file } = await exportFavorites(c, 'suno');
    expect(file.note).toContain('合并去重');
    expect(file.summary).toBe('歌 0 首');
    expect(describeReport({ parts: [{ label: '歌', unit: '首', incoming: 0, added: 0, existing: 0, updated: 0, skipped: 0 }], invalid: 0, tagsTrimmed: 0 }, true)).toEqual(['文件里没有收藏，导入不会改变什么。']);
  });

  it('导出的文件里没有 Key、令牌之类（只有这一页的收藏）', async () => {
    const c = ctx();
    const key = fakeSecret('sk-proj-', 'fakeFavoritesTest0123456789abcdefgh');
    await stores.secrets.write(c.kv, { openaiApiKey: key });
    await stores.suno.write(c.kv, { songs: { [S1]: song(S1) } });
    const { text } = await exportFavorites(c, 'suno');
    expect(text).not.toContain(key);
    expect(Object.keys(JSON.parse(text).data)).toEqual(['suno']);
  });
});
