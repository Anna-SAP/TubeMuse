// QQ 音乐（DECISIONS §111）：歌曲 ID 与链接、页面脚本交来的歌的校验、页面上的信息算不算这一首（站内跳转）、收藏与标签、筛选。
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, QQ_MUSIC, TAGS } from '../../src/config/defaults';
import {
  QqSongWatch,
  applyQqMusicOp,
  emptyQqMusicState,
  filterQqMusic,
  isQqMusicId,
  isQqMusicSite,
  parseQqMusicOp,
  qqMusicIdFromUrl,
  qqMusicInfoChanged,
  qqMusicSongUrl,
  qqMusicTagCounts,
  qqSingersText,
  sanitizeQqMusicState,
  sanitizeQqMusicTabState,
  sanitizeQqSong,
  type QqMusicOp,
  type QqMusicState,
  type QqSongInfo,
  type QqSongInput,
} from '../../src/core/qqmusic';
import type { AppContext } from '../../src/services/context';
import { clearAll, exportAll } from '../../src/services/data-service';
import { applyQqMusic } from '../../src/services/qqmusic-service';
import { mergeSettings, stores } from '../../src/services/repo';
import { memoryKV, memoryLocker } from '../../src/services/storage';

const NOW = Date.parse('2026-12-17T08:00:00Z');
// 用户截图里的那一首（2026-12-17 实测：y.qq.com/n/ryqq_v2/songDetail/000UmAJY2n3GsM，Stupid Cool - 던 (DAWN)）
const S1 = '000UmAJY2n3GsM';
const S2 = '004ceag51jj8Eb';
const S3 = '0023yoQL46TVa4';

function song(id: string, title = 'Stupid Cool', extra: Partial<QqSongInput> = {}): QqSongInput {
  return { id, title, singers: ['던 (DAWN)'], album: 'Stupid Cool', ...extra };
}

function run(state: QqMusicState, raw: unknown, now = NOW): { state: QqMusicState; error?: string } {
  const op = parseQqMusicOp(raw);
  expect(op, JSON.stringify(raw)).toBeDefined();
  return applyQqMusicOp(state, op as QqMusicOp, now);
}

describe('QQ 音乐：歌曲 ID 与链接', () => {
  it('单曲页的链接认出歌曲 ID：ryqq_v2 和旧的 ryqq 都认，后面的参数、结尾的斜杠不管；数字编号也认', () => {
    expect(qqMusicIdFromUrl(`https://y.qq.com/n/ryqq_v2/songDetail/${S1}`)).toBe(S1);
    expect(qqMusicIdFromUrl(`https://y.qq.com/n/ryqq/songDetail/${S1}`)).toBe(S1);
    expect(qqMusicIdFromUrl(`https://y.qq.com/n/ryqq_v2/songDetail/${S1}/`)).toBe(S1);
    expect(qqMusicIdFromUrl(`https://y.qq.com/n/ryqq_v2/songDetail/${S1}?songtype=0#x`)).toBe(S1);
    expect(qqMusicIdFromUrl('https://y.qq.com/n/ryqq_v2/songDetail/359984147')).toBe('359984147');
  });

  it('别的页面、别的站（腾讯视频 v.qq.com 不算）、仿冒域名、http、带账号密码的、不像编号的都不认', () => {
    expect(qqMusicIdFromUrl('https://y.qq.com/n/ryqq_v2/toplist/4')).toBeUndefined();
    expect(qqMusicIdFromUrl('https://y.qq.com/n/ryqq_v2/albumDetail/002vPawN1SkuO2')).toBeUndefined();
    expect(qqMusicIdFromUrl(`https://y.qq.com/n/ryqq_v2/songDetail/${S1}/comments`)).toBeUndefined();
    expect(qqMusicIdFromUrl(`https://v.qq.com/n/ryqq_v2/songDetail/${S1}`)).toBeUndefined();
    expect(qqMusicIdFromUrl(`https://y.qq.com.evil.example/n/ryqq_v2/songDetail/${S1}`)).toBeUndefined();
    expect(qqMusicIdFromUrl(`http://y.qq.com/n/ryqq_v2/songDetail/${S1}`)).toBeUndefined();
    expect(qqMusicIdFromUrl(`https://user:pw@y.qq.com/n/ryqq_v2/songDetail/${S1}`)).toBeUndefined();
    expect(qqMusicIdFromUrl('https://y.qq.com/n/ryqq_v2/songDetail/abc')).toBeUndefined();
    expect(qqMusicIdFromUrl('https://y.qq.com/n/ryqq_v2/songDetail/000UmAJY2n3G-M')).toBeUndefined();
    expect(qqMusicIdFromUrl('https://y.qq.com/n/ryqq_v2/songDetail/0123')).toBeUndefined();
    expect(qqMusicIdFromUrl('不是网址')).toBeUndefined();
    expect(isQqMusicId(S1)).toBe(true);
    expect(isQqMusicId('<script>')).toBe(false);
    expect(isQqMusicSite('https://y.qq.com/n/ryqq_v2/toplist/4')).toBe(true);
    expect(isQqMusicSite('https://v.qq.com/x/cover/a/b.html')).toBe(false);
  });

  it('拼出来的链接是单曲页（ryqq_v2，2026-12-17 实测旧的 ryqq 会跳过去）；几位歌手用 / 隔开', () => {
    expect(qqMusicSongUrl(S1)).toBe(`https://y.qq.com/n/ryqq_v2/songDetail/${S1}`);
    expect(qqMusicIdFromUrl(qqMusicSongUrl(S1))).toBe(S1);
    expect(qqSingersText(['李宗斌', '一凡'])).toBe('李宗斌 / 一凡');
  });
});

describe('QQ 音乐：页面脚本交来的歌（不可信）', () => {
  it('逐项校验：ID 不对整条不要；歌名、歌手、专辑去控制字符、限长；歌手去掉空的和重复的、最多几位', () => {
    expect(sanitizeQqSong({ id: 'bad', title: 'x' })).toBeUndefined();
    expect(sanitizeQqSong(null)).toBeUndefined();
    expect(sanitizeQqSong({ id: S1, title: ' Stupid\u0000 Cool ', singers: ['던 (DAWN)', '', '던 (DAWN)', 3, ' 一凡 '], album: 'Stupid\nCool' })).toEqual({
      id: S1,
      title: 'Stupid Cool',
      singers: ['던 (DAWN)', '一凡'],
      album: 'Stupid Cool',
    });
    const long = sanitizeQqSong({ id: S1, title: 'a'.repeat(999), singers: Array.from({ length: 30 }, (_, i) => `歌手${i}${'x'.repeat(99)}`), album: 'b'.repeat(999) });
    expect(long?.title.length).toBeLessThanOrEqual(QQ_MUSIC.titleMaxChars);
    expect(long?.album?.length).toBeLessThanOrEqual(QQ_MUSIC.albumMaxChars);
    expect(long?.singers).toHaveLength(QQ_MUSIC.maxSingers);
    expect(long?.singers.every((s) => s.length <= QQ_MUSIC.nameMaxChars)).toBe(true);
    expect(sanitizeQqSong({ id: S1, title: '', singers: 'x', album: '' })).toEqual({ id: S1, title: '', singers: [] });
  });

  it('报给侧边栏的状态：歌校验过才显示；开没开只认 true', () => {
    expect(sanitizeQqMusicTabState({ enabled: true, current: song(S1) })).toEqual({ enabled: true, current: song(S1) });
    expect(sanitizeQqMusicTabState({ enabled: 'yes', current: { id: 'bad' } })).toEqual({ enabled: false });
    expect(sanitizeQqMusicTabState({ enabled: true })).toEqual({ enabled: true });
    expect(sanitizeQqMusicTabState('x')).toBeUndefined();
  });
});

describe('QQ 音乐：页面上的信息算不算网址里这一首（站内跳转，2026-12-17 实测）', () => {
  const A: QqSongInfo = { title: 'Stupid Cool', singers: ['던 (DAWN)'], album: 'Stupid Cool' };
  const B: QqSongInfo = { title: '白日梦醒', singers: ['陈小春'], album: '白日梦醒' };
  const blank = (id: string) => ({ id, title: '', singers: [] });

  it('直接打开单曲页（服务器按这一首出的，canonical 对得上）：页面上的就是它', () => {
    const w = new QqSongWatch();
    expect(w.observe(S1, A, S1)).toEqual({ id: S1, ...A });
  });

  it('不是单曲页：没有这一首；从排行榜点进单曲页：数据回来之前空着，回来后认下', () => {
    const w = new QqSongWatch();
    expect(w.observe(undefined, undefined, undefined)).toBeUndefined();
    expect(w.observe(S2, undefined, undefined)).toEqual(blank(S2));
    expect(w.observe(S2, B, undefined)).toEqual({ id: S2, ...B });
  });

  it('从一首换到另一首（网址先换、页面上还是上一首的）：上一首的信息不算到新的一首头上，新的到了才认', () => {
    const w = new QqSongWatch();
    w.observe(S1, A, S1);
    expect(w.observe(S2, A, S1)).toEqual(blank(S2));
    expect(w.observe(S2, A, S1)).toEqual(blank(S2));
    expect(w.observe(S2, B, S1)).toEqual({ id: S2, ...B });
  });

  it('换过去时新的一首已经显示出来了（同一次变化里）：认下；再换回去，页面上还是它时不算回去那一首的', () => {
    const w = new QqSongWatch();
    w.observe(S1, A, S1);
    expect(w.observe(S2, B, S1)).toEqual({ id: S2, ...B });
    // 换回 S1：canonical 虽然指的是 S1（服务器最初出的那一页），页面上的却还是 S2 的，不能认
    expect(w.observe(S1, B, S1)).toEqual(blank(S1));
    expect(w.observe(S1, A, S1)).toEqual({ id: S1, ...A });
  });

  it('认下之后页面上又变了（数据又回来一次）：跟着显示；页面上的信息没了就空着', () => {
    const w = new QqSongWatch();
    w.observe(S1, A, S1);
    const renamed = { ...A, album: 'Stupid Cool (Deluxe)' };
    expect(w.observe(S1, renamed, S1)).toEqual({ id: S1, ...renamed });
    expect(w.observe(S1, undefined, S1)).toEqual(blank(S1));
    expect(w.observe(S1, A, S1)).toEqual({ id: S1, ...A });
  });

  it('页面刚载入时 canonical 对不上（认不出页面是不是按这一首出的）：当时页面上的那一份不认，等它换', () => {
    const w = new QqSongWatch();
    expect(w.observe(S2, A, S1)).toEqual(blank(S2));
    expect(w.observe(S2, B, S1)).toEqual({ id: S2, ...B });
    const w2 = new QqSongWatch();
    expect(w2.observe(S2, undefined, 'x')).toEqual(blank(S2));
    expect(w2.observe(S2, B, undefined)).toEqual({ id: S2, ...B });
  });

  it('离开单曲页再点进另一首：离开前页面上那一份不算新的一首的', () => {
    const w = new QqSongWatch();
    w.observe(S1, A, S1);
    expect(w.observe(undefined, A, S1)).toBeUndefined();
    expect(w.observe(S2, A, S1)).toEqual(blank(S2));
    expect(w.observe(S2, B, S1)).toEqual({ id: S2, ...B });
  });
});

describe('QQ 音乐：收藏与标签', () => {
  it('按歌曲 ID 收；再收同一首只更新读到的信息（没读到的保留），收藏时间和标签不变', () => {
    let s = run(emptyQqMusicState(), { op: 'save', song: song(S1), tags: ['韩语', '#Rap'] }).state;
    expect(s.songs[S1]).toEqual({ ...song(S1), savedAt: NOW, tags: ['韩语', 'Rap'] });
    s = run(s, { op: 'save', song: { id: S1, title: 'Stupid Cool (Remix)', singers: [] }, tags: [] }, NOW + 1000).state;
    expect(s.songs[S1]).toEqual({ ...song(S1, 'Stupid Cool (Remix)'), savedAt: NOW, tags: ['韩语', 'Rap'] });
    s = run(s, { op: 'save', song: { id: S1, title: '', singers: ['던'], album: 'X' }, tags: ['新'] }, NOW + 2000).state;
    expect(s.songs[S1]).toEqual({ id: S1, title: 'Stupid Cool (Remix)', singers: ['던'], album: 'X', savedAt: NOW, tags: ['韩语', 'Rap', '新'] });
  });

  it('歌名还没读到也能收（链接按 ID 记）', () => {
    const s = run(emptyQqMusicState(), { op: 'save', song: { id: S2, title: '', singers: [] }, tags: [] }).state;
    expect(s.songs[S2]).toEqual({ id: S2, title: '', singers: [], savedAt: NOW, tags: [] });
  });

  it('加减标签（不分大小写、去 #）、移出、撤销移出；没收藏的不能加标签', () => {
    let s = run(emptyQqMusicState(), { op: 'save', song: song(S1), tags: ['Rap'] }).state;
    s = run(s, { op: 'tags', id: S1, add: ['rap', '#韩语'], remove: [] }).state;
    expect(s.songs[S1]?.tags).toEqual(['Rap', '韩语']);
    s = run(s, { op: 'tags', id: S1, add: [], remove: ['RAP'] }).state;
    expect(s.songs[S1]?.tags).toEqual(['韩语']);
    const item = s.songs[S1]!;
    s = run(s, { op: 'remove', id: S1 }).state;
    expect(s.songs[S1]).toBeUndefined();
    s = run(s, { op: 'restore', item }).state;
    expect(s.songs[S1]).toEqual(item);
    expect(run(s, { op: 'tags', id: S2, add: ['x'], remove: [] }).error).toContain('不在收藏里');
  });

  it('标签改名（新名字已有时合并）、删除标签', () => {
    let s = run(emptyQqMusicState(), { op: 'save', song: song(S1), tags: ['Rap', '韩语'] }).state;
    s = run(s, { op: 'save', song: song(S2, '白日梦醒'), tags: ['粤语'] }).state;
    s = run(s, { op: 'renameTag', from: 'rap', to: '韩语' }).state;
    expect(s.songs[S1]?.tags).toEqual(['韩语']);
    s = run(s, { op: 'deleteTag', tag: '粤语' }).state;
    expect(s.songs[S2]?.tags).toEqual([]);
  });

  it('上限：收藏满了、每首的标签满了都原样返回并说明', () => {
    const full: QqMusicState = { songs: {} };
    for (let i = 0; i < QQ_MUSIC.maxItems; i++) {
      const id = String(100000 + i);
      full.songs[id] = { id, title: 't', singers: [], savedAt: 0, tags: [] };
    }
    const r = run(full, { op: 'save', song: song(S1), tags: [] });
    expect(r.error).toContain(`${QQ_MUSIC.maxItems}`);
    expect(r.state).toBe(full);
    // 已收藏的再收一次（更新信息）不受上限影响
    expect(run(full, { op: 'save', song: { id: '100000', title: 'u', singers: [] }, tags: [] }).error).toBeUndefined();
    const tags = Array.from({ length: TAGS.maxPerItem }, (_, i) => `t${i}`);
    const s = run(emptyQqMusicState(), { op: 'save', song: song(S1), tags }).state;
    expect(run(s, { op: 'tags', id: S1, add: ['再一个'], remove: [] }).error).toContain(`${TAGS.maxPerItem}`);
  });

  it('不合格的操作不认：ID 不对、空标签名、没有的操作、坏的撤销条目', () => {
    expect(parseQqMusicOp({ op: 'save', song: { id: '../x', title: 't' }, tags: [] })).toBeUndefined();
    expect(parseQqMusicOp({ op: 'remove', id: 'bad id' })).toBeUndefined();
    expect(parseQqMusicOp({ op: 'renameTag', from: '#', to: 'x' })).toBeUndefined();
    expect(parseQqMusicOp({ op: 'deleteTag', tag: '  ' })).toBeUndefined();
    expect(parseQqMusicOp({ op: 'restore', item: { ...song(S1) } })).toBeUndefined();
    expect(parseQqMusicOp({ op: 'like', id: S1 })).toBeUndefined();
    expect(parseQqMusicOp(null)).toBeUndefined();
  });

  it('存储里读出来的：坏的丢掉，好的逐项校验（按校验过的 ID 重新放，__proto__ 之类的键不碍事）', () => {
    const entries = {
      [S1]: { ...song(S1), savedAt: NOW, tags: ['a', 'A', '#b'] },
      bad: { id: 'bad', title: 'x', savedAt: NOW, tags: [] },
      nosaved: { ...song(S2) },
    };
    // JSON 里写成 "__proto__" 的键：JSON.parse 出来是对象自己的属性（直接赋值做不出来）
    const raw = JSON.parse(`{"songs": {${JSON.stringify(entries).slice(1, -1)}, "__proto__": ${JSON.stringify({ ...song(S3), savedAt: NOW, tags: [] })}}}`);
    expect(Object.keys(raw.songs)).toContain('__proto__');
    const s = sanitizeQqMusicState(raw);
    expect(Object.keys(s.songs).sort()).toEqual([S1, S3].sort());
    expect(s.songs[S1]?.tags).toEqual(['a', 'b']);
    expect(sanitizeQqMusicState(undefined)).toEqual({ songs: {} });
    expect(sanitizeQqMusicState({ songs: 'x' })).toEqual({ songs: {} });
  });
});

describe('QQ 音乐：列表', () => {
  const base = (): QqMusicState => ({
    songs: {
      [S1]: { ...song(S1), savedAt: NOW, tags: ['韩语', 'Rap'] },
      [S2]: { ...song(S2, '白日梦醒', { singers: ['陈小春'], album: '白日梦醒' }), savedAt: NOW + 2, tags: ['粤语'] },
      [S3]: { ...song(S3, '错付的深情', { singers: ['李宗斌', '一凡'] }), savedAt: NOW + 1, tags: [] },
    },
  });

  it('最近收藏的在前；按标签、按关键词（歌名、歌手、专辑、ID、标签）筛', () => {
    const s = base();
    expect(filterQqMusic(s, {}).map((x) => x.id)).toEqual([S2, S3, S1]);
    expect(filterQqMusic(s, { tag: 'rap' }).map((x) => x.id)).toEqual([S1]);
    expect(filterQqMusic(s, { q: '一凡' }).map((x) => x.id)).toEqual([S3]);
    expect(filterQqMusic(s, { q: 'stupid' }).map((x) => x.id)).toEqual([S3, S1]);
    expect(filterQqMusic(s, { q: S2.slice(0, 6) }).map((x) => x.id)).toEqual([S2]);
    expect(filterQqMusic(s, { q: '粤' }).map((x) => x.id)).toEqual([S2]);
    expect(filterQqMusic(s, { tag: '粤语', q: 'dawn' })).toEqual([]);
    expect(qqMusicTagCounts(s).map((t) => t.tag)).toEqual(['韩语', '粤语', 'Rap']);
  });
});

describe('QQ 音乐：页面上的信息和收藏里的不一样时更新', () => {
  it('歌名、歌手、专辑任一不同就算变了；页面上歌名空着、别的歌、没读到歌手 / 专辑的不算', () => {
    const saved = { ...song(S1), savedAt: NOW, tags: ['t'] };
    expect(qqMusicInfoChanged(saved, song(S1))).toBe(false);
    expect(qqMusicInfoChanged(saved, song(S1, 'Stupid Cool (Remix)'))).toBe(true);
    expect(qqMusicInfoChanged(saved, song(S1, undefined, { singers: ['DAWN', 'X'] }))).toBe(true);
    expect(qqMusicInfoChanged(saved, song(S1, undefined, { album: '另一张' }))).toBe(true);
    expect(qqMusicInfoChanged(saved, { id: S1, title: 'Stupid Cool', singers: [] })).toBe(false);
    expect(qqMusicInfoChanged(saved, { id: S1, title: '', singers: [] })).toBe(false);
    expect(qqMusicInfoChanged(saved, song(S2, '别的'))).toBe(false);
    // 收藏时歌名还没读到：读到了就算变了
    expect(qqMusicInfoChanged({ id: S2, title: '', singers: [], savedAt: NOW, tags: [] }, song(S2, '白日梦醒'))).toBe(true);
    // 更新走"再收藏一次"：标签和收藏时间不变
    const r = run({ songs: { [S1]: saved } }, { op: 'save', song: song(S1, 'Stupid Cool (Remix)'), tags: [] }, NOW + 9000);
    expect(r.state.songs[S1]).toMatchObject({ title: 'Stupid Cool (Remix)', savedAt: NOW, tags: ['t'] });
  });
});

describe('QQ 音乐：存储、设置、导出与清空', () => {
  const ctx = () => ({ kv: memoryKV(), locker: memoryLocker(), now: () => NOW, auth: { disconnect: async () => undefined } }) as unknown as AppContext;

  it('写进本机存储（加锁读改写），出错时说明；设置默认开着，旧设置里没有这一项时补上', async () => {
    const c = ctx();
    expect(await applyQqMusic(c, parseQqMusicOp({ op: 'save', song: song(S1), tags: [] })!)).toEqual({ ok: true });
    expect((await stores.qqMusic.read(c.kv)).songs[S1]?.savedAt).toBe(NOW);
    const r = await applyQqMusic(c, parseQqMusicOp({ op: 'tags', id: S2, add: ['x'], remove: [] })!);
    expect(r.ok).toBe(false);
    expect(DEFAULT_SETTINGS.qqMusic.enabled).toBe(true);
    expect(mergeSettings({ suno: { enabled: false } }).qqMusic.enabled).toBe(true);
    expect(mergeSettings({ qqMusic: { enabled: false } }).qqMusic.enabled).toBe(false);
  });

  it('浏览器重启后还在（存在 chrome.storage.local 的 qqMusic 键，读回来原样）', async () => {
    const c = ctx();
    await applyQqMusic(c, parseQqMusicOp({ op: 'save', song: song(S1), tags: ['韩语'] })!);
    expect(await c.kv.get('qqMusic')).toEqual({ songs: { [S1]: { ...song(S1), savedAt: NOW, tags: ['韩语'] } } });
    expect(await stores.qqMusic.read(c.kv)).toEqual({ songs: { [S1]: { ...song(S1), savedAt: NOW, tags: ['韩语'] } } });
  });

  it('随"导出全部数据"导出、随"清空"清掉', async () => {
    const c = ctx();
    await applyQqMusic(c, parseQqMusicOp({ op: 'save', song: song(S1), tags: ['t'] })!);
    const file = await exportAll(c);
    expect(file.data.qqMusic).toEqual({ songs: { [S1]: { ...song(S1), savedAt: NOW, tags: ['t'] } } });
    await clearAll(c);
    expect(await stores.qqMusic.read(c.kv)).toEqual({ songs: {} });
  });
});
