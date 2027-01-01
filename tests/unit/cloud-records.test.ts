import { describe, expect, it } from 'vitest';
import { CLOUD_SYNC, DEFAULT_FACTOR_WEIGHTS, DOUBAN, XYZ, XYZ_FOLLOW } from '../../src/config/defaults';
import { docText, emptyDoc, mergeDocs, type CloudDoc } from '../../src/core/cloud-merge';
import { capture, clashes, CLOUD_COLLECTIONS, CLOUD_KEYS, collectionOf, fillAbsent, project, settleClash, type CloudCollectionId, type CloudParts } from '../../src/core/cloud-records';
import { sanitizeArticle, sanitizeEmailState } from '../../src/core/email';
import { defaultRankingModel } from '../../src/services/repo';
import { canonicalJson } from '../../src/core/text';
import type { SearchSession, VideoCandidate } from '../../src/core/types';
import { defaultXyzFollows } from '../../src/core/xyz-follow';

/** 模拟几个浏览器：各有各的本机存储和文档，云端就是大家最近传上去的那份 */
class Browser {
  doc: CloudDoc = emptyDoc();
  on = false;
  constructor(
    readonly id: string,
    readonly c: CloudCollectionId,
    public parts: CloudParts,
  ) {}
  /** 记下本机改动，不联网 */
  note(now: number): boolean {
    const wrote = capture(collectionOf(this.c)!, this.doc, this.parts, this.id, now, !this.on);
    this.on = true;
    return wrote;
  }
  pull(others: Browser[], now: number): void {
    this.note(now);
    for (const o of others) this.doc = mergeDocs(this.doc, structuredClone(o.doc));
    const p = project(collectionOf(this.c)!, this.doc, this.parts);
    if (p.changed) this.parts = { ...this.parts, ...p.parts };
  }
}
/** 来回同步到两边都不再变 */
function sync(now: number, ...all: Browser[]): void {
  for (let i = 0; i < 3; i++) for (const b of all) b.pull(all.filter((x) => x !== b), now);
  const texts = all.map((b) => docText(b.doc));
  for (const t of texts) expect(t).toBe(texts[0]!);
  const shown = all.map((b) => canonicalJson(Object.fromEntries(collectionOf(b.c)!.extract(b.parts))));
  for (const s of shown) expect(s).toBe(shown[0]!);
  // 没有改动就不该再有新写入（不然两边会永远互相传）
  for (const b of all) expect(b.note(now + 1)).toBe(false);
}
const list = (b: Browser) => clashes(collectionOf(b.c)!, b.doc);

const video = (bvid: string, savedAt: number, tags: string[] = [], more: object = {}) => ({ bvid, title: `片 ${bvid}`, url: `https://www.bilibili.com/video/${bvid}`, savedAt, tags, ...more });
const bili = (...videos: ReturnType<typeof video>[]): CloudParts => ({ bili: { videos: Object.fromEntries(videos.map((v) => [v.bvid, v])) } }) as unknown as CloudParts;
const V1 = 'BV1xx411c7mD';
const V2 = 'BV1GJ411x7h7';
const V3 = 'BV17x411w7KC';
const saved = (b: Browser) => b.parts.bili!.videos;

describe('首次开启：两边现有的合在一起', () => {
  it('各有各的都留下；都有的合成一条：标签并起来、收藏时间取早的、缺的信息补上', () => {
    const a = new Browser('A', 'bili', bili(video(V1, 100, ['音乐'], { upName: '甲' }), video(V2, 200, ['只在 A'])));
    const b = new Browser('B', 'bili', bili(video(V1, 50, ['学习']), video(V3, 300)));
    sync(1000, a, b);
    expect(Object.keys(saved(a)).sort()).toEqual([V1, V2, V3].sort());
    expect(saved(a)[V1]).toMatchObject({ savedAt: 50, upName: '甲' });
    expect([...saved(a)[V1]!.tags].sort()).toEqual(['学习', '音乐'].sort());
    expect(list(a)).toEqual([]);
  });

  it('同一条评分两边不一样：先用晚评的，另一份列出来给你挑', () => {
    const rating = (n: number, at: number) => ({ videoId: 'v', rating: n, searchId: 's', utterance: 'u', at, attribution: 'normal', video: { title: '片', channelId: 'c', channelTitle: '台' } }) as never;
    const parts = (n: number, at: number): CloudParts => ({ ratings: { v: rating(n, at) }, adjustments: [], corrections: [], rankingModel: defaultRankingModel() });
    const a = new Browser('A', 'find', parts(2, 900));
    const b = new Browser('B', 'find', parts(5, 100));
    sync(1000, a, b);
    expect(a.parts.ratings!.v!.rating).toBe(2);
    const [clash] = list(a);
    expect(clash).toMatchObject({ label: '评分', title: '片' });
    expect(clash!.sides.map((s) => s.text)).toEqual(['2 分', '5 分']);
    expect(settleClash(a.doc, clash!.key, clash!.sides[1]!.id, 'A', 2000)).toBe(true);
    const p = project(collectionOf('find')!, a.doc, a.parts);
    a.parts = { ...a.parts, ...p.parts };
    sync(2000, a, b);
    expect(b.parts.ratings!.v!.rating).toBe(5);
    expect(list(b)).toEqual([]);
  });
});

describe('新增、修改、删除都传过去', () => {
  const pair = (): [Browser, Browser] => {
    const a = new Browser('A', 'bili', bili(video(V1, 100, ['音乐']), video(V2, 200)));
    const b = new Browser('B', 'bili', bili());
    sync(1000, a, b);
    return [a, b];
  };

  it('删了的不会被另一边带回来：另一边一直离线、重新联网后也一样', () => {
    const [a, b] = pair();
    delete saved(a)[V1];
    a.note(2000);
    // B 离线期间加了别的
    saved(b)[V3] = video(V3, 2500) as never;
    sync(3000, a, b);
    expect(Object.keys(saved(b)).sort()).toEqual([V2, V3].sort());
    // 第三个浏览器拿着很旧的一份回来
    const c = new Browser('C', 'bili', bili(video(V1, 100, ['音乐']), video(V2, 200)));
    c.doc = structuredClone(b.doc);
    expect(c.doc.cells[`video/${V1}`]![0]!.v).toBeNull();
  });

  it('删了以后又收藏：两边都有，旧标签不跟着回来', () => {
    const [a, b] = pair();
    delete saved(a)[V1];
    sync(2000, a, b);
    saved(b)[V1] = video(V1, 3000, ['重新收的']) as never;
    sync(3000, a, b);
    expect(saved(a)[V1]!.tags).toEqual(['重新收的']);
  });

  it('两边同时加减标签：各自的都算数', () => {
    const [a, b] = pair();
    saved(a)[V1]!.tags = ['音乐', 'A 加的'];
    saved(b)[V1]!.tags = ['B 加的'];
    a.note(2000);
    b.note(2001);
    sync(3000, a, b);
    expect([...saved(a)[V1]!.tags].sort()).toEqual(['A 加的', 'B 加的'].sort());
  });

  it('一边删、另一边离线时改了标签：按删除算，但列出来能恢复，标签也在', () => {
    const [a, b] = pair();
    delete saved(a)[V1];
    saved(b)[V1]!.tags = ['音乐', '还要看'];
    a.note(2000);
    b.note(9000);
    sync(9001, a, b);
    expect(saved(b)[V1]).toBeUndefined();
    const [clash] = list(b);
    expect(clash!.sides.map((s) => [s.deleted, s.current])).toEqual([[true, true], [false, false]]);
    settleClash(b.doc, clash!.key, clash!.sides[1]!.id, 'B', 9500);
    b.parts = { ...b.parts, ...project(collectionOf('bili')!, b.doc, b.parts).parts };
    sync(9600, b, a);
    expect([...saved(a)[V1]!.tags].sort()).toEqual(['还要看', '音乐'].sort());
    expect(list(a)).toEqual([]);
  });

  it('本机的键整个不见了：照文档补回来，不当成你全删了', () => {
    const [a, b] = pair();
    const c = collectionOf('bili')!;
    a.parts = fillAbsent(c, a.doc, bili(), ['bili']);
    sync(2000, a, b);
    expect(Object.keys(saved(b))).toHaveLength(2);
  });
});

describe('没动过的预置条目', () => {
  it('一边退订了默认的豆瓣条目、关注的节目，另一边没动过：两边都没有了', () => {
    const subjects = DOUBAN.defaultSubjects.map((s) => ({ ...s, addedAt: 0 }));
    const a = new Browser('A', 'douban', { douban: { subjects: [], feeds: {} } });
    const b = new Browser('B', 'douban', { douban: { subjects, feeds: { [subjects[0]!.id]: { cached: true } as never } } });
    sync(1000, b, a);
    expect(b.parts.douban!.subjects).toEqual([]);
    const follows = defaultXyzFollows();
    const xyz = (podcasts: typeof follows.podcasts): CloudParts => ({ xyzSaved: { episodes: {}, podcasts: {} }, xyzFollows: { ...follows, podcasts }, xyzSnapshots: [] });
    const c = new Browser('A', 'xyz', xyz(follows.podcasts.slice(1)));
    const d = new Browser('B', 'xyz', xyz(follows.podcasts));
    sync(1000, d, c);
    expect(d.parts.xyzFollows!.podcasts).toHaveLength(XYZ_FOLLOW.defaults.length - 1);
  });
});

describe('收听记录与学到的偏好：各记各的，加起来', () => {
  const listen = (playSec: number, lastAt: number, more: object = {}) => ({ eid: 'e1', title: '一集', podcastTitle: '节目', duration: 100, intervals: [[0, playSec]] as [number, number][], playSec, days: { '2026-12-26': playSec }, sessions: { s: { playSec, day: '2026-12-26', at: lastAt } }, firstAt: 10, lastAt, lastPos: playSec, ...more });

  it('两个浏览器离线各听一段：时长加起来，不重复算、也不互相盖掉', () => {
    const a = new Browser('A', 'listens', { xyzListens: { e1: listen(30, 100) } });
    const b = new Browser('B', 'listens', { xyzListens: {} });
    sync(1000, a, b);
    expect(b.parts.xyzListens!.e1).toMatchObject({ playSec: 30, sessions: {} });
    a.parts.xyzListens!.e1 = listen(50, 2000);
    b.parts.xyzListens!.e1 = { ...listen(40, 3000), intervals: [[0, 30], [60, 70]] };
    a.note(2000);
    b.note(3000);
    sync(4000, a, b);
    expect(a.parts.xyzListens!.e1).toMatchObject({ playSec: 60, days: { '2026-12-26': 60 }, lastAt: 3000, intervals: [[0, 50], [60, 70]] });
    expect(a.parts.xyzListens!.e1!.sessions).toHaveProperty('s');
    // 你清空了收听记录：两边都没有
    a.parts.xyzListens = {};
    sync(5000, a, b);
    expect(b.parts.xyzListens).toEqual({});
  });

  it('评分学到的频道偏好相加；撤销掉的一次在另一边也撤销', () => {
    const model = (value: number, ratings: number) => ({ ...defaultRankingModel(), channelPrefs: { c: { title: '台', value, ratings } } });
    const a = new Browser('A', 'find', { ratings: {}, adjustments: [], corrections: [], rankingModel: model(0.2, 1) });
    const b = new Browser('B', 'find', { ratings: {}, adjustments: [], corrections: [], rankingModel: model(0.1, 1) });
    sync(1000, a, b);
    expect(a.parts.rankingModel!.channelPrefs.c).toMatchObject({ value: 0.3, ratings: 2 });
    a.parts.rankingModel = { ...a.parts.rankingModel!, channelPrefs: { c: { title: '台', value: 0.1, ratings: 1 } } };
    sync(2000, a, b);
    expect(b.parts.rankingModel!.channelPrefs.c).toMatchObject({ value: 0.1, ratings: 1 });
    a.parts.rankingModel!.weights = { ...DEFAULT_FACTOR_WEIGHTS };
    expect(b.parts.rankingModel!.version).toBeGreaterThan(1);
  });
});

describe('不带走的', () => {
  it('同步的键只有这些：没有 Key、令牌、设置、观看记录、Muse、账本、缓存', () => {
    expect([...CLOUD_KEYS].sort()).toEqual(['adjustments', 'bili', 'corrections', 'douban', 'emailSaved', 'qqMusic', 'rankingModel', 'ratings', 'searchSessions', 'studyIndex', 'suno', 'xGlossary', 'xhs', 'xyzFollows', 'xyzListens', 'xyzSaved', 'xyzSnapshots'].sort());
  });

  it('快照里的字幕文字、豆瓣评论、博主最新笔记、节目最近几集、收听会话记号都不进文档', () => {
    const SECRET = '不该出现在云端';
    const eid = '69b4d2f9b977fb2c47e6b3a1';
    const uid = '67398f95000000001d02d725';
    const parts: Record<string, CloudParts> = {
      xyz: {
        xyzSaved: { episodes: {}, podcasts: {} },
        xyzFollows: { ...defaultXyzFollows(), feeds: { [XYZ_FOLLOW.defaults[0]!.pid]: { fetchedAt: 1, title: SECRET, episodes: [] } } },
        xyzSnapshots: [{ id: 's', eid, title: 't', podcastTitle: 'p', start: 1, end: 2, zh: SECRET, en: SECRET, createdAt: 5 }],
      },
      douban: { douban: { subjects: [], feeds: { 1: { x: SECRET } as never } } },
      xhs: { xhs: { notes: {}, users: { [uid]: { id: uid, name: 'n', url: `https://www.xiaohongshu.com/user/profile/${uid}`, savedAt: 5, tags: [], latest: { at: 1, notes: [{ title: SECRET, time: 1 }] } } } } },
      listens: { xyzListens: { [eid]: { ...({ eid, title: 't', podcastTitle: 'p', duration: 1, intervals: [], playSec: 1, days: {}, firstAt: 1, lastAt: 1, lastPos: 1 } as const), intervals: [], sessions: { [SECRET]: { playSec: 1, day: 'd', at: 1 } } } } },
    };
    for (const [id, p] of Object.entries(parts)) {
      const b = new Browser('A', id as CloudCollectionId, structuredClone(p));
      b.note(10);
      expect(Object.keys(b.doc.cells).length).toBeGreaterThan(0);
      expect(docText(b.doc)).not.toContain(SECRET);
      // 合并回来，本机的这些还在
      b.pull([], 20);
      expect(canonicalJson(b.parts)).toBe(canonicalJson(p));
    }
  });

  it('一次找片只带走前面的候选；在本机搜的那次仍是全的', () => {
    const ids = Array.from({ length: 80 }, (_, i) => `v${i}`);
    const s = { id: 's1', createdAt: 5, utterance: '找', plan: {}, intent: {}, rankedIds: ids, candidates: ids.map((id) => ({ id })) as unknown as VideoCandidate[] } as unknown as SearchSession;
    const a = new Browser('A', 'sessions', { searchSessions: [s] });
    const b = new Browser('B', 'sessions', { searchSessions: [] });
    sync(10, a, b);
    expect(b.parts.searchSessions![0]!.candidates).toHaveLength(CLOUD_SYNC.sessionCandidates);
    expect(a.parts.searchSessions![0]!.candidates).toHaveLength(80);
  });
});

describe('「文章」的收藏（DECISIONS §158）', () => {
  const HN = { id: 'hn-48100001', hnId: '48100001', title: 'A 19-year-old bug', titleZh: '一个 19 年的 bug', url: 'https://blog.example.org/bug', site: 'example.org', author: 'mbrandt', points: 1280, responses: 668, age: '6 hours ago', postedAt: 1_776_312_399_000, score: 9, reason: '一手排查' };
  const MAIL = { ...sanitizeArticle({ title: 'Postgres at scale', url: 'https://medium.com/@w/postgres-1', author: 'W', publication: 'P', readMinutes: 8, excerpt: '邮件里读来的摘要' })!, score: 7, reason: '有数据' };
  const state = (...items: object[]): CloudParts => ({ emailSaved: sanitizeEmailState({ articles: Object.fromEntries(items.map((a) => [(a as { id: string }).id, a])) }) });
  const has = (b: Browser) => b.parts.emailSaved!.articles;

  it('另一边看得到原文标题、译名、评分、理由、来源、链接和标签；邮件摘要不带走，本机的还在', () => {
    const a = new Browser('A', 'articles', state({ ...HN, savedAt: 100, tags: ['系统'] }, { ...MAIL, savedAt: 200, tags: [] }));
    const b = new Browser('B', 'articles', state());
    sync(1000, a, b);
    expect(has(b)[HN.id]).toEqual({ ...HN, savedAt: 100, tags: ['系统'] });
    const { excerpt, ...rest } = MAIL;
    expect(has(b)[MAIL.id]).toEqual({ ...rest, savedAt: 200, tags: [] });
    expect(docText(a.doc)).not.toContain(excerpt);
    expect(has(a)[MAIL.id]!.excerpt).toBe(excerpt);
    // 另一边改了标签再传回来，摘要也不会丢
    has(b)[MAIL.id]!.tags = ['数据库'];
    sync(2000, a, b);
    expect(has(a)[MAIL.id]).toMatchObject({ excerpt, tags: ['数据库'] });
  });

  it('两边都收过同一条：标签并起来、收藏时间取早的、缺的译名补上；分数和理由用同一边的，不拼', () => {
    const { titleZh, reason: _r, ...bare } = HN;
    const a = new Browser('A', 'articles', state({ ...bare, score: 4, savedAt: 300, tags: ['甲'] }));
    const b = new Browser('B', 'articles', state({ ...HN, savedAt: 100, tags: ['乙'] }));
    sync(1000, a, b);
    expect(has(a)[HN.id]).toMatchObject({ savedAt: 100, titleZh, score: 4 });
    expect(has(a)[HN.id]!.reason).toBeUndefined();
    expect([...has(a)[HN.id]!.tags].sort()).toEqual(['乙', '甲'].sort());
    expect(list(a)).toEqual([]);
    const c = new Browser('C', 'articles', state({ ...bare, score: undefined, savedAt: 900, tags: [] }));
    const d = new Browser('D', 'articles', state({ ...HN, savedAt: 100, tags: [] }));
    sync(1000, c, d);
    expect(has(c)[HN.id]).toMatchObject({ score: 9, reason: '一手排查' });
  });

  it('移出收藏传得过去、离线的另一边带不回来；同时在另一边改了标签的，列出来能恢复', () => {
    const a = new Browser('A', 'articles', state({ ...HN, savedAt: 100, tags: ['系统'] }, { ...MAIL, savedAt: 200, tags: [] }));
    const b = new Browser('B', 'articles', state());
    sync(1000, a, b);
    delete has(b)[MAIL.id];
    sync(2000, a, b);
    expect(Object.keys(has(a))).toEqual([HN.id]);
    delete has(a)[HN.id];
    a.note(3000);
    has(b)[HN.id]!.tags = ['系统', '还要看'];
    b.note(3001);
    sync(4000, a, b);
    expect(has(b)[HN.id]).toBeUndefined();
    const [clash] = list(a);
    expect(clash).toMatchObject({ collection: 'articles', label: '文章', title: HN.title });
    settleClash(a.doc, clash!.key, clash!.sides[1]!.id, 'A', 5000);
    a.parts = { ...a.parts, ...project(collectionOf('articles')!, a.doc, a.parts).parts };
    sync(6000, a, b);
    expect(has(b)[HN.id]).toMatchObject({ titleZh: HN.titleZh, score: 9 });
    expect([...has(b)[HN.id]!.tags].sort()).toEqual(['系统', '还要看'].sort());
  });

  it('云端来的内容照样过校验：不是 http 的链接、对不上的编号不进收藏', () => {
    const a = new Browser('A', 'articles', { emailSaved: { articles: { x: { ...HN, id: 'x', hnId: 'x', savedAt: 1, tags: [] }, y: { ...MAIL, id: 'y', url: 'javascript:alert(1)', savedAt: 1, tags: [] } } } } as unknown as CloudParts);
    a.note(10);
    const b = new Browser('B', 'articles', state());
    b.pull([a], 20);
    expect(has(b)).toEqual({});
  });
});

describe('有上限的名单', () => {
  it('两边的快照合起来超过上限：都留最新的那些，挤掉的不算你删的', () => {
    const snap = (id: string, at: number) => ({ id, eid: '69b4d2f9b977fb2c47e6b3a1', title: 't', podcastTitle: 'p', start: 1, end: 2, zh: '', en: '', createdAt: at });
    const parts = (name: string, from: number): CloudParts => ({ xyzSaved: { episodes: {}, podcasts: {} }, xyzFollows: defaultXyzFollows(), xyzSnapshots: Array.from({ length: 70 }, (_, i) => snap(`${name}${i}`, from + i)).reverse() });
    const a = new Browser('A', 'xyz', parts('a', 1000));
    const b = new Browser('B', 'xyz', parts('b', 5000));
    sync(9000, a, b);
    expect(a.parts.xyzSnapshots).toHaveLength(XYZ.snapshotLogMax);
    expect(a.parts.xyzSnapshots!.filter((s) => s.id.startsWith('b'))).toHaveLength(70);
    expect(docText(a.doc)).not.toContain('"v":null');
  });
});

describe('术语表', () => {
  const term = (target: string, at: number, state = 'set') => ({ source: 'LLM', to: 'zh', state, ...(state === 'set' ? { target } : {}), at }) as never;
  const parts = (t: never): CloudParts => ({ xGlossary: { rev: 1, items: { 'zh|llm': t } } });
  it('两边译法不同：用晚改的；挑回早的那份以后两边都是它', () => {
    const c = collectionOf('glossary')!;
    const a = new Browser('A', 'glossary', parts(term('大模型', 100)));
    const b = new Browser('B', 'glossary', parts(term('大语言模型', 200)));
    a.parts = { ...a.parts, ...c.build(c.extract(a.parts)) };
    b.parts = { ...b.parts, ...c.build(c.extract(b.parts)) };
    if (!Object.keys(a.parts.xGlossary!.items).length) throw new Error('术语的键不对');
    sync(300, a, b);
    expect(Object.values(a.parts.xGlossary!.items)[0]!.target).toBe('大语言模型');
    const [clash] = list(a);
    settleClash(a.doc, clash!.key, clash!.sides.find((s) => !s.current)!.id, 'A', 400);
    a.parts = { ...a.parts, ...project(c, a.doc, a.parts).parts };
    sync(500, a, b);
    expect(Object.values(b.parts.xGlossary!.items)[0]!.target).toBe('大模型');
    expect(list(b)).toEqual([]);
  });
});

describe('乱序离线操作', () => {
  it('三个浏览器随机增删改、随机联网：最后一样；最后动它的是删除、之后没人再动过的，不会回来', () => {
    const ids = [V1, V2, V3];
    let kept = 0;
    for (let seed = 1; seed <= 80; seed++) {
      let a = seed * 7919;
      const r = (n: number) => ((a = (a * 1103515245 + 12345) & 0x7fffffff), Math.floor((a / 0x7fffffff) * n) % n);
      const all = ['A', 'B', 'C'].map((id) => new Browser(id, 'bili', bili()));
      for (let step = 1; step <= 50; step++) {
        const b = all[r(3)]!;
        const id = ids[r(3)]!;
        const videos = saved(b);
        const op = r(6);
        if (op <= 1) videos[id] = video(id, step, [`t${r(4)}`]) as never;
        else if (op === 2) delete videos[id];
        else if (op === 3 && videos[id]) videos[id]!.tags = [...new Set([...videos[id]!.tags, `t${r(4)}`])];
        else if (op === 4) b.note(step);
        else b.pull([all[r(3)]!].filter((x) => x !== b), step);
      }
      sync(100, ...all);
      for (const id of ids) {
        const x = all[r(3)]!;
        delete saved(x)[id];
        sync(200, ...all);
        for (const b of all) expect(saved(b)[id]).toBeUndefined();
        kept += Object.keys(saved(x)).length;
      }
    }
    // 不是因为一直空着才"都一样"
    expect(kept).toBeGreaterThan(80);
  });
});

it('每一类都能空着开、空着合', () => {
  for (const c of CLOUD_COLLECTIONS) {
    const doc = emptyDoc();
    capture(c, doc, {}, 'A', 1, true);
    project(c, doc, {});
  }
});
