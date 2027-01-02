// 「历史学习包」列哪些、怎么写（DECISIONS §167）：直接从学习包的内容和目录算，没有另一份清单。
import { beforeEach, describe, expect, it } from 'vitest';
import { ENDPOINTS } from '../../src/config/endpoints';
import type { StudyPack } from '../../src/core/study';
import { searchStudyHistory, studyBrief, studyHistory, type StudyBrief, type StudyHistoryRow } from '../../src/core/study-history';
import { disableCloudSync, enableCloudSync, runCloudSync } from '../../src/services/cloud-sync-service';
import type { AppContext } from '../../src/services/context';
import { cloudDocStore, STUDY_PACK, stores, studyPackStore } from '../../src/services/repo';
import { chromeKV, memoryKV, memoryLocker, type KV } from '../../src/services/storage';
import { deleteStudy } from '../../src/services/study-service';
import { doneEntry } from '../../src/services/study-sync';
import { FakeDrive } from './fake-drive';

let now = 1_800_000_000_000;
let drive: FakeDrive;
beforeEach(() => {
  now = 1_800_000_000_000;
  drive = new FakeDrive();
});

const HARARI = 'H43e72-2aAs';
const OTHER = 'ccStudy0009';

/** 三段的学习包，做好 ok 段；ok 为 undefined 时还没分章 */
function makePack(videoId: string, ok: number | undefined, more: Partial<StudyPack> = {}): StudyPack {
  const chunk = (i: number) => ({ ch: 0, t: i * 60, end: i * 60 + 60, words: 5, quota: 1, from: i * 5, to: i * 5 + 5, ...(i < (ok ?? 0) ? { state: 'ok' as const, sents: [{ t: i * 60, end: i * 60 + 5, en: `Sentence ${i}.`, zh: `第 ${i} 句` }], terms: [{ term: `word ${i}`, said: `word ${i}`, ipa: '', pos: 'n.', gloss: '词', t: i * 60, s: 0 }] } : { state: 'todo' as const }) });
  return {
    v: 1, videoId, title: `访谈 ${videoId}`, channel: 'Yuval Noah Harari', durationSec: 4028, source: { kind: 'auto', label: 'English', words: 15 }, punctuated: true,
    createdAt: now, updatedAt: now, provider: 'anthropic', model: 'claude-haiku-5-5', usd: 0.09, calls: 3,
    ...(ok === undefined ? {} : { outline: { gist: '主旨', points: [], speakers: [], chapters: [{ t: 0, end: 180, en: 'One', zh: '一', gist: '', ask: '', askZh: '' }] } }),
    chunks: ok === undefined ? [] : [0, 1, 2].map(chunk),
    ...(ok === 3 ? {} : { src: [{ w: 'raw', t: 0 }] }),
    ...more,
  };
}

class Browser {
  readonly kv: KV = memoryKV();
  readonly ctx: AppContext;
  constructor(readonly name: string) {
    drive.tokens[name] = 'anna';
    this.ctx = {
      kv: this.kv, locker: memoryLocker(), http: drive.http, now: () => now, endpoints: ENDPOINTS, timeZone: 'Asia/Shanghai',
      auth: { configured: () => true, status: async () => 'connected', disconnect: async () => ({ revoked: false }), invalidate: async () => undefined, getToken: async () => name },
    };
  }
  async save(pack: StudyPack): Promise<StudyPack> {
    await studyPackStore(pack.videoId).write(this.kv, pack);
    const done = !pack.src && (await doneEntry(pack));
    await stores.studyIndex.update(this.kv, this.ctx.locker, (m) => ({ ...m, [pack.videoId]: { ...m[pack.videoId], at: now, ...(done ? { ...done, here: done.rev } : {}) } }));
    return pack;
  }
  sync(): Promise<void> {
    now += 10 * 60_000;
    return runCloudSync(this.ctx);
  }
  /** 侧边栏看到的 */
  async rows(): Promise<StudyHistoryRow[]> {
    const briefs = new Map<string, StudyBrief>();
    for (const k of await this.kv.keys()) {
      if (!k.startsWith(STUDY_PACK)) continue;
      const id = k.slice(STUDY_PACK.length);
      const pack = await studyPackStore(id).read(this.kv);
      if (pack) briefs.set(id, studyBrief(pack));
    }
    return studyHistory(await stores.studyIndex.read(this.kv), briefs, { on: (await stores.cloudSync.read(this.kv)).enabled, packs: (await cloudDocStore('study').read(this.kv)).packs ?? {} });
  }
}
const brief = (rows: readonly StudyHistoryRow[]) => rows.map((r) => `${r.videoId} ${r.state}${r.redo ? '(redo)' : ''} ${r.place ?? '-'}`);

describe('历史学习包', () => {
  it('更新前就有的直接出现，不用重新生成：0.1.0.148 的目录只有时间，信息都从内容里来', async () => {
    const a = new Browser('Comet');
    await studyPackStore(HARARI).write(a.kv, makePack(HARARI, 3));
    await a.kv.set('studyIndex', { [HARARI]: now });
    expect(await a.rows()).toEqual([{ videoId: HARARI, title: `访谈 ${HARARI}`, channel: 'Yuval Noah Harari', durationSec: 4028, createdAt: now, terms: 3, at: now, state: 'done', ok: 3, total: 3, redo: false, place: 'local' }]);
  });

  it('没做完的照实写做了几段、只在本机；还没分章的也在', async () => {
    const a = new Browser('Comet');
    await a.save(makePack(HARARI, 1));
    now += 1000;
    await a.save(makePack(OTHER, undefined));
    const rows = await a.rows();
    expect(brief(rows)).toEqual([`${OTHER} outline local`, `${HARARI} partial local`]);
    expect(rows[1]).toMatchObject({ ok: 1, total: 3, terms: 1 });
  });

  it('按最近生成或更新排：旧的接着做完以后排到前面', async () => {
    const a = new Browser('Comet');
    await a.save(makePack(HARARI, 1));
    now += 1000;
    await a.save(makePack(OTHER, 3));
    expect((await a.rows()).map((r) => r.videoId)).toEqual([OTHER, HARARI]);
    now += 1000;
    await a.save({ ...makePack(HARARI, 3), createdAt: now - 2000 });
    expect((await a.rows()).map((r) => r.videoId)).toEqual([HARARI, OTHER]);
  });

  it('同步：没传的写等待同步，传好了写已同步；另一个浏览器自动出现，在那边删了这边也没了', async () => {
    const [a, b] = [new Browser('Comet'), new Browser('Firefox')];
    await enableCloudSync(a.ctx, 'Comet');
    await enableCloudSync(b.ctx, 'Firefox');
    await a.save(makePack(HARARI, 3));
    await a.save(makePack(OTHER, 2));
    expect(brief(await a.rows()).sort()).toEqual([`${HARARI} done waiting`, `${OTHER} partial local`]);
    await a.sync();
    expect(brief(await a.rows()).sort()).toEqual([`${HARARI} done synced`, `${OTHER} partial local`]);
    await b.sync();
    const [got] = await b.rows();
    expect(brief(await b.rows())).toEqual([`${HARARI} done synced`]);
    expect(got).toMatchObject({ title: `访谈 ${HARARI}`, durationSec: 4028, terms: 3 });
    await deleteStudy(b.ctx, HARARI);
    expect(await b.rows()).toEqual([]);
    await b.sync();
    await a.sync();
    expect(brief(await a.rows())).toEqual([`${OTHER} partial local`]);
    await b.sync();
    expect(await b.rows()).toEqual([]);
  });

  it('断开同步后不再写"已同步"，也不说仅在本机；这时删掉的，重新开启后别的浏览器里的也删', async () => {
    const [a, b] = [new Browser('Comet'), new Browser('Firefox')];
    await a.save(makePack(HARARI, 3));
    await enableCloudSync(a.ctx, 'Comet');
    await enableCloudSync(b.ctx, 'Firefox');
    await disableCloudSync(b.ctx);
    expect(brief(await b.rows())).toEqual([`${HARARI} done paused`]);
    await deleteStudy(b.ctx, HARARI);
    await enableCloudSync(b.ctx, 'Firefox');
    await a.sync();
    expect([await a.rows(), await b.rows()]).toEqual([[], []]);
  });

  it('重新生成：还是同一条；做到一半时写明，做完的上一份在云端；做完后换成新的', async () => {
    const [a, b] = [new Browser('Comet'), new Browser('Firefox')];
    const first = await a.save(makePack(HARARI, 3));
    await enableCloudSync(a.ctx, 'Comet');
    await enableCloudSync(b.ctx, 'Firefox');
    now += 60_000;
    await a.save(makePack(HARARI, 1, { prev: first }));
    expect(brief(await a.rows())).toEqual([`${HARARI} partial(redo) synced`]);
    now += 60_000;
    await a.save(makePack(HARARI, 3));
    expect(brief(await a.rows())).toEqual([`${HARARI} done waiting`]);
    await a.sync();
    await b.sync();
    expect(brief(await b.rows())).toEqual([`${HARARI} done synced`]);
    expect((await b.rows())[0]!.createdAt).toBe((await a.rows())[0]!.createdAt);
  });

  it('目录先到、内容还没下载到：写明没下载到，不当成有；内容没了的不留空条目', () => {
    const rev = 'a'.repeat(32);
    const entry = { at: now, rev, title: '标题', channel: '频道', createdAt: now, model: 'm', terms: 50 };
    const cloud = { on: true, packs: { [rev]: now } };
    expect(studyHistory({ [HARARI]: entry }, new Map(), cloud)).toMatchObject([{ state: 'elsewhere', title: '标题', terms: 50, durationSec: 0 }]);
    expect(studyHistory({ [HARARI]: entry }, new Map(), cloud)[0]).not.toHaveProperty('place');
    expect(studyHistory({ [HARARI]: { ...entry, here: rev } }, new Map(), cloud)).toEqual([]);
    expect(studyHistory({ [HARARI]: { at: now } }, new Map(), cloud)).toEqual([]);
    expect(studyHistory({ [HARARI]: { at: now, gone: true, here: rev } }, new Map([[HARARI, studyBrief(makePack(HARARI, 3))]]), cloud)).toEqual([]);
    // 别处删了，这里重新生成到一半的那份还在
    expect(brief(studyHistory({ [HARARI]: { at: now, gone: true, here: rev } }, new Map([[HARARI, studyBrief(makePack(HARARI, 1))]]), cloud))).toEqual([`${HARARI} partial local`]);
    // 别处有更新的一份
    expect(brief(studyHistory({ [HARARI]: { ...entry, here: 'b'.repeat(32) } }, new Map([[HARARI, studyBrief(makePack(HARARI, 3))]]), cloud))).toEqual([`${HARARI} done newer`]);
    // 内容在、目录里没有它（生成到一半换过 Google 账号）：照样找得到，不说已同步
    expect(brief(studyHistory({}, new Map([[HARARI, studyBrief(makePack(HARARI, 3))]]), cloud))).toEqual([`${HARARI} done local`]);
  });

  it('存的时候缺的就空着，不编', () => {
    const { title: _t, channel: _c, ...rest } = makePack(HARARI, 3);
    expect(studyBrief({ ...rest, durationSec: Number.NaN, createdAt: undefined } as unknown as StudyPack)).toMatchObject({ title: '', channel: '', durationSec: 0, createdAt: 0, phase: 'done' });
  });

  it('按标题、频道找：不分大小写和全角半角，几个词都要有', () => {
    const row = (videoId: string, title: string, channel: string) => ({ videoId, title, channel }) as StudyHistoryRow;
    const rows = [row('1', 'AI, Consciousness and the Future of Humanity', 'Yuval Noah Harari'), row('2', 'An interview with Zanny Minton Beddoes', 'The Economist')];
    const ids = (q: string) => searchStudyHistory(rows, q).map((r) => r.videoId);
    expect([ids('humanity'), ids('ECONOMIST'), ids('ｈａｒａｒｉ future'), ids('harari zanny'), ids('  '), ids('没有')]).toEqual([['1'], ['2'], ['1'], [], ['1', '2'], []]);
  });

  it('只要键名、不读内容；没有 getKeys 的旧 Chrome 也列得出来', async () => {
    const data = { a: 1, 'studyPack:x': { big: true } };
    let reads = 0;
    const area = { get: async () => (reads++, data) };
    expect(await chromeKV({ ...area, getKeys: async () => Object.keys(data) } as never).keys()).toEqual(['a', 'studyPack:x']);
    expect(reads).toBe(0);
    expect(await chromeKV(area as never).keys()).toEqual(['a', 'studyPack:x']);
  });
});
