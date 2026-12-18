// Suno（DECISIONS §98）：歌曲 ID 与链接、封面地址、页面脚本交来的歌的校验、收藏与标签、筛选、同名版本的计数。
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, SUNO, TAGS } from '../../src/config/defaults';
import {
  applySunoOp,
  emptySunoState,
  filterSuno,
  isSunoId,
  parseSunoOp,
  sanitizeSunoDuration,
  sanitizeSunoSong,
  sanitizeSunoState,
  sanitizeSunoTabState,
  shortSunoId,
  sunoCoverThumb,
  sunoCoverUrl,
  sunoHandleFromUrl,
  sunoHandleUrl,
  sunoIdFromUrl,
  sunoMissingInfo,
  sunoSongUrl,
  sunoTagCounts,
  sunoTitleCounts,
  sunoVersions,
  type SunoOp,
  type SunoSongInput,
  type SunoState,
} from '../../src/core/suno';
import type { AppContext } from '../../src/services/context';
import { clearAll, exportAll } from '../../src/services/data-service';
import { mergeSettings, stores } from '../../src/services/repo';
import { memoryKV, memoryLocker } from '../../src/services/storage';
import { applySuno } from '../../src/services/suno-service';

const NOW = Date.parse('2026-12-05T08:00:00Z');
// 用户截图里同名的两个版本（ID 是假的，形如 Suno 的 UUID；2026-12-05 实测真实页面上的 ID 是小写 UUID）
const V1 = '3f2a1b9c-0d4e-4f5a-8b6c-7d8e9f0a1b2c';
const V2 = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const V3 = '226e9571-0e3b-49fd-9432-3eb2f4d66597';

function song(id: string, title = 'Countdown 26 - Melancholic UK garage', extra: Partial<SunoSongInput> = {}): SunoSongInput {
  return { id, title, author: 'annasu82', handle: 'annasu82', duration: 343.6, cover: `https://cdn2.suno.ai/${id}.jpeg`, ...extra };
}

function run(state: SunoState, raw: unknown, now = NOW): { state: SunoState; error?: string } {
  const op = parseSunoOp(raw);
  expect(op, JSON.stringify(raw)).toBeDefined();
  return applySunoOp(state, op as SunoOp, now);
}

describe('Suno：歌曲 ID 与链接', () => {
  it('歌曲页的链接认出歌曲 ID：后面的参数不管，大写转小写；别的页面、别的站、仿冒域名都不认', () => {
    expect(sunoIdFromUrl(`https://suno.com/song/${V3}`)).toBe(V3);
    expect(sunoIdFromUrl(`https://suno.com/song/${V3}/`)).toBe(V3);
    expect(sunoIdFromUrl(`https://suno.com/song/${V3}?show_comments=true`)).toBe(V3);
    expect(sunoIdFromUrl(`https://suno.com/song/${V3.toUpperCase()}`)).toBe(V3);
    expect(sunoIdFromUrl('https://suno.com/create?wid=default')).toBeUndefined();
    expect(sunoIdFromUrl(`https://suno.com/song/${V3}/extra`)).toBeUndefined();
    expect(sunoIdFromUrl('https://suno.com/song/not-a-uuid')).toBeUndefined();
    expect(sunoIdFromUrl(`https://suno.com.evil.example/song/${V3}`)).toBeUndefined();
    expect(sunoIdFromUrl(`https://evil.example/song/${V3}`)).toBeUndefined();
    expect(sunoIdFromUrl(`http://suno.com/song/${V3}`)).toBeUndefined();
    expect(sunoIdFromUrl(`https://user:pw@suno.com/song/${V3}`)).toBeUndefined();
    expect(sunoIdFromUrl('不是网址')).toBeUndefined();
  });

  it('作者主页的链接认出用户名；歌曲页、带奇怪字符的不认', () => {
    expect(sunoHandleFromUrl('https://suno.com/@annasu82')).toBe('annasu82');
    expect(sunoHandleFromUrl('https://suno.com/@dwebsuno/')).toBe('dwebsuno');
    expect(sunoHandleFromUrl(`https://suno.com/song/${V3}`)).toBeUndefined();
    expect(sunoHandleFromUrl('https://suno.com/@a%20b')).toBeUndefined();
    expect(sunoHandleFromUrl('https://evil.example/@annasu82')).toBeUndefined();
  });

  it('拼出来的链接：歌曲页、作者主页；ID 前几位', () => {
    expect(sunoSongUrl(V3)).toBe(`https://suno.com/song/${V3}`);
    expect(sunoHandleUrl('annasu82')).toBe('https://suno.com/@annasu82');
    expect(shortSunoId(V3)).toBe('226e9571');
    expect(shortSunoId(V3)).toHaveLength(SUNO.shortIdChars);
    expect(isSunoId(V3)).toBe(true);
    expect(isSunoId(V3.toUpperCase())).toBe(false);
  });

  it('封面只认 Suno 的图片 CDN，去掉 ?width= 之类的参数；显示时加回小图的宽度', () => {
    expect(sunoCoverUrl('https://cdn2.suno.ai/1f42b602-09c4-4e7f-8829-9098b3f16dbb.jpeg?width=100')).toBe('https://cdn2.suno.ai/1f42b602-09c4-4e7f-8829-9098b3f16dbb.jpeg');
    expect(sunoCoverUrl('https://cdn2.suno.ai/image_large_x.png')).toBe('https://cdn2.suno.ai/image_large_x.png');
    expect(sunoCoverUrl('https://cdn1.suno.ai/abc.jpeg')).toBeUndefined();
    expect(sunoCoverUrl('https://cdn2.suno.ai.evil.example/abc.jpeg')).toBeUndefined();
    expect(sunoCoverUrl('https://cdn2.suno.ai/abc.mp4')).toBeUndefined();
    expect(sunoCoverUrl('https://u:p@cdn2.suno.ai/abc.jpeg')).toBeUndefined();
    expect(sunoCoverUrl('javascript:alert(1)')).toBeUndefined();
    expect(sunoCoverUrl(`https://cdn2.suno.ai/${'a'.repeat(500)}.jpeg`)).toBeUndefined();
    expect(sunoCoverThumb('https://cdn2.suno.ai/x.jpeg')).toBe('https://cdn2.suno.ai/x.jpeg?width=100');
  });

  it('时长：只认合理的，保留一位小数', () => {
    expect(sanitizeSunoDuration(343.6123)).toBe(343.6);
    expect(sanitizeSunoDuration(NaN)).toBeUndefined();
    expect(sanitizeSunoDuration(Infinity)).toBeUndefined();
    expect(sanitizeSunoDuration(0)).toBeUndefined();
    expect(sanitizeSunoDuration(SUNO.maxDurationSec + 1)).toBeUndefined();
    expect(sanitizeSunoDuration('343')).toBeUndefined();
  });
});

describe('Suno：页面脚本交来的歌（不可信）', () => {
  it('逐项校验：ID 不对整条不要；标题去控制字符、限长；作者限长；用户名、封面不合格的丢掉', () => {
    expect(sanitizeSunoSong({ id: 'nope', title: 'x' })).toBeUndefined();
    expect(sanitizeSunoSong(null)).toBeUndefined();
    const s = sanitizeSunoSong({
      id: V3.toUpperCase(),
      title: `  Page\u0000 Not\n Found ${'长'.repeat(300)}`,
      author: 'a'.repeat(100),
      handle: 'bad handle!',
      duration: 162.44,
      cover: 'https://evil.example/x.jpeg',
      extra: '<script>',
    });
    expect(s?.id).toBe(V3);
    expect(s?.title.startsWith('Page Not Found 长')).toBe(true);
    expect(Array.from(s?.title ?? '').length).toBeLessThanOrEqual(SUNO.titleMaxChars);
    expect(Array.from(s?.author ?? '').length).toBeLessThanOrEqual(SUNO.nameMaxChars);
    expect(s?.handle).toBeUndefined();
    expect(s?.cover).toBeUndefined();
    expect(s?.duration).toBe(162.4);
    expect(s && 'extra' in s).toBe(false);
  });

  it('报给侧边栏的状态：歌校验过才显示；在不在放只认 true；原因限长', () => {
    expect(sanitizeSunoTabState(undefined)).toBeUndefined();
    expect(sanitizeSunoTabState({ enabled: true, current: { id: 'x', title: 'y', playing: true } })).toEqual({ enabled: true });
    expect(sanitizeSunoTabState({ enabled: 'yes' })).toEqual({ enabled: false });
    const t = sanitizeSunoTabState({ enabled: true, current: { ...song(V1), playing: 'true' }, problem: 'x'.repeat(500) });
    expect(t?.current?.id).toBe(V1);
    expect(t?.current?.playing).toBe(false);
    expect(t?.problem?.length).toBeLessThanOrEqual(200);
  });

  it('报给侧边栏的状态：当前是哪首歌的歌曲页（下载歌词用）只认合格的歌曲 ID', () => {
    expect(sanitizeSunoTabState({ enabled: true, songPage: V3 })).toEqual({ enabled: true, songPage: V3 });
    expect(sanitizeSunoTabState({ enabled: true, songPage: 'not-an-id' })).toEqual({ enabled: true });
    expect(sanitizeSunoTabState({ enabled: true, songPage: V3.toUpperCase() })).toEqual({ enabled: true });
  });
});

describe('Suno：收藏与标签', () => {
  it('同名的两个版本按歌曲 ID 分开收；再收同一首只更新信息，收藏时间和标签不变', () => {
    let r = run(emptySunoState(), { op: 'save', song: song(V1, undefined, { duration: 343.6 }), tags: ['UK garage'] });
    r = run(r.state, { op: 'save', song: song(V2, undefined, { duration: 364.2 }), tags: [] }, NOW + 1000);
    expect(Object.keys(r.state.songs).sort()).toEqual([V1, V2].sort());
    expect(r.state.songs[V1]?.duration).toBe(343.6);
    expect(r.state.songs[V2]?.duration).toBe(364.2);
    // Suno 上改了名、这次没读到封面和时长：标题换新的，封面、时长留旧的
    r = run(r.state, { op: 'save', song: { id: V1, title: 'Countdown 26 (final)' }, tags: ['精选'] }, NOW + 5000);
    const v1 = r.state.songs[V1]!;
    expect(v1.title).toBe('Countdown 26 (final)');
    expect(v1.cover).toBe(`https://cdn2.suno.ai/${V1}.jpeg`);
    expect(v1.duration).toBe(343.6);
    expect(v1.author).toBe('annasu82');
    expect(v1.savedAt).toBe(NOW);
    expect(v1.tags).toEqual(['UK garage', '精选']);
  });

  it('加减标签（不分大小写、去 #）、移出、撤销移出；没收藏的不能加标签', () => {
    let r = run(emptySunoState(), { op: 'save', song: song(V1), tags: [] });
    r = run(r.state, { op: 'tags', id: V1, add: ['#Demo', 'demo', 'Chill'], remove: [] });
    expect(r.state.songs[V1]?.tags).toEqual(['Demo', 'Chill']);
    r = run(r.state, { op: 'tags', id: V1, add: [], remove: ['DEMO'] });
    expect(r.state.songs[V1]?.tags).toEqual(['Chill']);
    const saved = r.state.songs[V1]!;
    r = run(r.state, { op: 'remove', id: V1 });
    expect(r.state.songs[V1]).toBeUndefined();
    const miss = run(r.state, { op: 'tags', id: V1, add: ['x'], remove: [] });
    expect(miss.error).toContain('不在收藏里');
    r = run(r.state, { op: 'restore', item: saved });
    expect(r.state.songs[V1]).toEqual(saved);
  });

  it('标签改名（新名字已有时合并）、删除标签', () => {
    let r = run(emptySunoState(), { op: 'save', song: song(V1), tags: ['demo', 'chill'] });
    r = run(r.state, { op: 'save', song: song(V2), tags: ['Chill'] });
    r = run(r.state, { op: 'renameTag', from: 'demo', to: 'CHILL' });
    expect(r.state.songs[V1]?.tags).toEqual(['CHILL']);
    expect(sunoTagCounts(r.state)).toEqual([{ tag: 'CHILL', count: 2 }]);
    r = run(r.state, { op: 'deleteTag', tag: 'chill' });
    expect(r.state.songs[V1]?.tags).toEqual([]);
    expect(r.state.songs[V2]?.tags).toEqual([]);
  });

  it('上限：收藏满了、每首的标签满了都原样返回并说明', () => {
    const full: SunoState = { songs: {} };
    for (let i = 0; i < SUNO.maxItems; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      full.songs[id] = { ...song(id), savedAt: NOW, tags: [] };
    }
    const r = run(full, { op: 'save', song: song(V1), tags: [] });
    expect(r.error).toContain(`${SUNO.maxItems}`);
    expect(r.state).toBe(full);
    let t = run(emptySunoState(), { op: 'save', song: song(V1), tags: Array.from({ length: TAGS.maxPerItem }, (_, i) => `t${i}`) });
    expect(t.state.songs[V1]?.tags).toHaveLength(TAGS.maxPerItem);
    t = run(t.state, { op: 'tags', id: V1, add: ['one more'], remove: [] });
    expect(t.error).toContain(`${TAGS.maxPerItem}`);
  });

  it('不合格的操作不认：ID 不对、空标签名、没有的操作', () => {
    expect(parseSunoOp({ op: 'save', song: { id: 'x', title: 't' } })).toBeUndefined();
    expect(parseSunoOp({ op: 'remove', id: V1.toUpperCase() })).toBeUndefined();
    expect(parseSunoOp({ op: 'renameTag', from: '#', to: 'x' })).toBeUndefined();
    expect(parseSunoOp({ op: 'deleteTag', tag: '  ' })).toBeUndefined();
    expect(parseSunoOp({ op: 'restore', item: { ...song(V1), tags: [] } })).toBeUndefined();
    expect(parseSunoOp({ op: 'download', id: V1 })).toBeUndefined();
    expect(parseSunoOp('save')).toBeUndefined();
  });

  it('存储里读出来的：坏的丢掉，好的逐项校验', () => {
    const s = sanitizeSunoState({
      songs: {
        a: { ...song(V1), savedAt: NOW, tags: ['ok', 42, '#ok'] },
        b: { ...song('bad'), savedAt: NOW, tags: [] },
        c: { ...song(V2), tags: [] },
        d: 'junk',
      },
    });
    expect(Object.keys(s.songs)).toEqual([V1]);
    expect(s.songs[V1]?.tags).toEqual(['ok']);
    expect(sanitizeSunoState(undefined)).toEqual({ songs: {} });
    expect(sanitizeSunoState({ songs: 'x' })).toEqual({ songs: {} });
  });
});

describe('Suno：列表', () => {
  const base = (): SunoState => {
    let r = run(emptySunoState(), { op: 'save', song: song(V1), tags: ['garage'] }, NOW);
    r = run(r.state, { op: 'save', song: song(V2, 'countdown 26 - melancholic uk garage '), tags: [] }, NOW + 1);
    r = run(r.state, { op: 'save', song: song(V3, 'Page Not Found', { author: 'dweb-suno', handle: 'dwebsuno' }), tags: ['doo-wop'] }, NOW + 2);
    return r.state;
  };

  it('最近收藏的在前；按标签、按关键词（标题、作者、ID、标签）筛', () => {
    const s = base();
    expect(filterSuno(s, {}).map((x) => x.id)).toEqual([V3, V2, V1]);
    expect(filterSuno(s, { tag: 'GARAGE' }).map((x) => x.id)).toEqual([V1]);
    expect(filterSuno(s, { q: 'dweb' }).map((x) => x.id)).toEqual([V3]);
    expect(filterSuno(s, { q: '3F2A' }).map((x) => x.id)).toEqual([V1]);
    expect(filterSuno(s, { q: 'doo-wop' }).map((x) => x.id)).toEqual([V3]);
    expect(filterSuno(s, { q: 'melancholic' }).map((x) => x.id)).toEqual([V2, V1]);
    expect(filterSuno(s, { tag: 'garage', q: 'page' })).toEqual([]);
  });

  it('同名的版本：标题不分大小写、首尾空白，各有几首', () => {
    const counts = sunoTitleCounts(base());
    expect(sunoVersions(counts, 'Countdown 26 - Melancholic UK garage')).toBe(2);
    expect(sunoVersions(counts, 'Page Not Found')).toBe(1);
    expect(sunoVersions(counts, '没收藏过的')).toBe(1);
    expect(sunoVersions(sunoTitleCounts({ songs: { [V1]: { ...song(V1, ''), savedAt: 0, tags: [] } } }), '')).toBe(1);
  });
});

describe('Suno：收藏时缺的信息后来补上', () => {
  it('收藏时音频还没载入（没有时长）：再出现在播放条上、读到时长了才补；已有的不算缺；别的歌不算', () => {
    const saved = { ...song(V1, undefined, { duration: undefined }), savedAt: NOW, tags: ['t'] };
    delete saved.duration;
    expect(sunoMissingInfo(saved, song(V1))).toBe(true);
    expect(sunoMissingInfo(saved, { id: V1, title: 'x' })).toBe(false);
    expect(sunoMissingInfo({ ...song(V1), savedAt: NOW, tags: [] }, song(V1, 'renamed'))).toBe(false);
    expect(sunoMissingInfo(saved, song(V2))).toBe(false);
    const noCover = { id: V1, title: 't', savedAt: NOW, tags: [] };
    expect(sunoMissingInfo(noCover, { id: V1, title: 't', cover: `https://cdn2.suno.ai/${V1}.jpeg` })).toBe(true);
    expect(sunoMissingInfo(noCover, { id: V1, title: 't', handle: 'annasu82' })).toBe(true);
    // 补的时候走"再收藏一次"：标签和收藏时间不变
    const r = run({ songs: { [V1]: saved } }, { op: 'save', song: song(V1), tags: [] }, NOW + 9000);
    expect(r.state.songs[V1]).toMatchObject({ duration: 343.6, savedAt: NOW, tags: ['t'] });
  });
});

describe('Suno：存储、设置、导出与清空', () => {
  const ctx = () => ({ kv: memoryKV(), locker: memoryLocker(), now: () => NOW, auth: { disconnect: async () => undefined } }) as unknown as AppContext;

  it('写进本机存储（加锁读改写），出错时说明；设置默认开着，旧设置里没有这一项时补上', async () => {
    const c = ctx();
    expect(await applySuno(c, parseSunoOp({ op: 'save', song: song(V1), tags: [] })!)).toEqual({ ok: true });
    expect((await stores.suno.read(c.kv)).songs[V1]?.savedAt).toBe(NOW);
    const r = await applySuno(c, parseSunoOp({ op: 'tags', id: V2, add: ['x'], remove: [] })!);
    expect(r.ok).toBe(false);
    expect(DEFAULT_SETTINGS.suno.enabled).toBe(true);
    expect(mergeSettings({ bili: { enabled: false } }).suno.enabled).toBe(true);
    expect(mergeSettings({ suno: { enabled: false } }).suno.enabled).toBe(false);
  });

  it('随"导出全部数据"导出（只有歌的信息，没有音频）、随"清空"清掉', async () => {
    const c = ctx();
    await applySuno(c, parseSunoOp({ op: 'save', song: song(V1), tags: ['t'] })!);
    const file = await exportAll(c);
    expect(file.data.suno).toEqual({ songs: { [V1]: { ...song(V1), savedAt: NOW, tags: ['t'] } } });
    await clearAll(c);
    expect(await stores.suno.read(c.kv)).toEqual({ songs: {} });
  });
});
