// 学习包跟着跨浏览器同步走（DECISIONS §165）：目录照老规矩合并，内容一版一个文件。几个浏览器连同一个假的 Google Drive。
import { beforeEach, describe, expect, it } from 'vitest';
import { CLOUD_SYNC } from '../../src/config/defaults';
import { ENDPOINTS } from '../../src/config/endpoints';
import { finishedPack, sanitizeStudyIndex, type StudyPack } from '../../src/core/study';
import { chooseAccount, enableCloudSync, runCloudSync, settle } from '../../src/services/cloud-sync-service';
import type { AppContext } from '../../src/services/context';
import { stores, studyPackStore } from '../../src/services/repo';
import { memoryKV, memoryLocker, type KV } from '../../src/services/storage';
import { deleteStudy } from '../../src/services/study-service';
import { doneEntry, packFileName, packRev, studyRun } from '../../src/services/study-sync';
import { FakeDrive } from './fake-drive';

let now = 1_800_000_000_000;
let drive: FakeDrive;
beforeEach(() => {
  now = 1_800_000_000_000;
  drive = new FakeDrive();
});

const [V1, V2] = ['H43e72-2aAs', 'ccStudy0009'];

/** 两段的学习包；done=false 时第二段还没做 */
function makePack(videoId: string, mark: string, done = true): StudyPack {
  const chunk = (i: number, ok: boolean) => ({ ch: 0, t: i * 60, end: i * 60 + 60, words: 5, quota: 1, from: i * 5, to: i * 5 + 5, state: ok ? ('ok' as const) : ('todo' as const), ...(ok ? { sents: [{ t: i * 60, end: i * 60 + 5, en: `Sentence ${i} by ${mark}.`, zh: `第 ${i} 句` }], terms: [{ term: `word ${i}`, said: `word ${i}`, ipa: '', pos: 'n.', gloss: '词', t: i * 60, s: 0 }] } : {}) });
  return {
    v: 1, videoId, title: `访谈 ${videoId}`, channel: '频道', durationSec: 120, source: { kind: 'auto', label: 'English', words: 10 }, punctuated: true,
    createdAt: now, updatedAt: now, provider: 'anthropic', model: 'claude-haiku-5-5', usd: 0.09, calls: 3,
    outline: { gist: `主旨 ${mark}`, points: [], speakers: [], chapters: [{ t: 0, end: 120, en: 'One', zh: '一', gist: '', ask: '', askZh: '' }] },
    chunks: [chunk(0, true), chunk(1, done)],
    ...(done ? {} : { src: [{ w: 'raw-caption-word', t: 0 }] }),
  };
}

class Browser {
  readonly kv: KV & { data: Map<string, unknown> } = memoryKV();
  readonly ctx: AppContext;
  token = '';
  constructor(readonly name: string) {
    this.ctx = {
      kv: this.kv, locker: memoryLocker(), http: drive.http, now: () => now, endpoints: ENDPOINTS, timeZone: 'Asia/Shanghai',
      auth: { configured: () => true, status: async () => 'connected', disconnect: async () => ({ revoked: false }), invalidate: async () => undefined, getToken: async () => this.token },
    };
  }
  async enable(account = 'anna'): Promise<this> {
    this.signIn(account);
    await enableCloudSync(this.ctx, this.name);
    return this;
  }
  signIn(account: string): void {
    this.token = `${this.name}-${account}`;
    drive.tokens[this.token] = account;
  }
  /** 生成做完的样子：包和目录 */
  async make(videoId: string, mark = this.name): Promise<StudyPack> {
    now += 1000;
    const pack = makePack(videoId, mark);
    await studyPackStore(videoId).write(this.kv, pack);
    const done = await doneEntry(pack);
    await stores.studyIndex.update(this.kv, this.ctx.locker, (m) => ({ ...m, [videoId]: { at: now, ...done, here: done.rev } }));
    return pack;
  }
  sync(): Promise<void> {
    now += 10 * 60_000;
    return runCloudSync(this.ctx);
  }
  pack = (id: string) => studyPackStore(id).read(this.kv);
  index = () => stores.studyIndex.read(this.kv);
  state = () => stores.cloudSync.read(this.kv);
  async gist(id: string): Promise<string | undefined> {
    return (await this.pack(id))?.outline?.gist;
  }
}
const both = async (...all: Browser[]): Promise<void> => {
  for (let i = 0; i < 2; i++) for (const b of all) await b.sync();
};
const bodies = (account = 'anna'): string[] => [...drive.folder(account).values()].map((f) => f.name).filter((n) => n.startsWith(CLOUD_SYNC.packPrefix)).sort();

describe('学习包同步', () => {
  let comet: Browser;
  let firefox: Browser;
  beforeEach(async () => {
    comet = new Browser('Comet');
    firefox = new Browser('Firefox');
  });

  it('0.1.0.148 生成的（目录里只有时间）：更新后第一次同步就传上去，另一边拿到一模一样的一份', async () => {
    const pack = makePack(V1, 'Comet');
    await studyPackStore(V1).write(comet.kv, pack);
    await comet.kv.set('studyIndex', { [V1]: now });
    await comet.enable();
    await firefox.enable();
    expect(await firefox.pack(V1)).toEqual(pack);
    const rev = await packRev(pack);
    expect(bodies()).toEqual([packFileName(V1, rev)]);
    expect((await firefox.index())[V1]).toMatchObject({ rev, here: rev, title: pack.title, terms: 2 });
    // 没有改动时：只看一眼名单，内容不再传、不再下
    await both(comet, firefox);
    await both(comet, firefox);
    drive.log.length = 0;
    await both(comet, firefox);
    expect(drive.log.filter((l) => !/ GET .*\/(about|files)$/.test(l))).toEqual([]);
    expect((await comet.state()).problems).toBeUndefined();
  });

  it('没开同步：一个请求都不发；没做完的不传，里面的字幕原词也不会出现在云端', async () => {
    await comet.make(V1);
    await comet.sync();
    expect(drive.log).toEqual([]);
    await studyPackStore(V2).write(comet.kv, makePack(V2, 'Comet', false));
    await stores.studyIndex.update(comet.kv, comet.ctx.locker, (m) => ({ ...m, [V2]: { at: now } }));
    await comet.enable();
    await firefox.enable();
    expect(await firefox.gist(V1)).toBe('主旨 Comet');
    expect(await firefox.pack(V2)).toBeNull();
    expect(Object.keys(await firefox.index())).toEqual([V1]);
    expect([...drive.folder('anna').values()].some((f) => f.text.includes('raw-caption-word') || f.name.includes(V2))).toBe(false);
    // 本机没做完的那份原样在
    expect((await comet.pack(V2))?.src).toHaveLength(1);
    expect((await comet.index())[V2]).toEqual({ at: expect.any(Number) });
  });

  it('删掉：另一边的也收走，云端的内容删掉；离线的另一边带不回来', async () => {
    await comet.make(V1);
    await comet.make(V2);
    await comet.enable();
    await firefox.enable();
    await deleteStudy(firefox.ctx, V1);
    await both(firefox, comet);
    expect(await comet.pack(V1)).toBeNull();
    expect(Object.keys(await comet.index())).toEqual([V2]);
    expect(bodies().every((n) => n.includes(V2))).toBe(true);
    await both(comet, firefox);
    expect(await firefox.pack(V1)).toBeNull();
    expect(await firefox.gist(V2)).toBe('主旨 Comet');
  });

  it('重新生成：另一边换成新的，旧的内容从云端删掉', async () => {
    await comet.make(V1);
    await comet.enable();
    await firefox.enable();
    const next = await comet.make(V1, '第二次');
    await comet.sync();
    await firefox.sync();
    expect(await firefox.gist(V1)).toBe('主旨 第二次');
    expect(bodies()).toEqual([packFileName(V1, await packRev(next))]);
    expect((await stores.cloudNotes.read(firefox.kv)).study?.clashes ?? []).toEqual([]);
  });

  it('两边各生成过一份：先用后生成的，另一份没有丢，挑了它两边都换过去', async () => {
    await comet.make(V1, '早');
    await firefox.make(V1, '晚');
    await comet.enable();
    await firefox.enable();
    await both(comet, firefox);
    expect([await comet.gist(V1), await firefox.gist(V1)]).toEqual(['主旨 晚', '主旨 晚']);
    expect(bodies()).toHaveLength(2);
    const clash = (await stores.cloudNotes.read(comet.kv)).study!.clashes[0]!;
    expect(clash).toMatchObject({ label: '学习包', title: `访谈 ${V1}` });
    expect(clash.sides.map((s) => s.current)).toEqual([true, false]);
    await settle(comet.ctx, 'study', clash.key, clash.sides[1]!.id);
    await both(firefox, comet);
    expect([await comet.gist(V1), await firefox.gist(V1)]).toEqual(['主旨 早', '主旨 早']);
    expect(bodies()).toHaveLength(1);
  });

  it('这边做到一半、那边已经做完：换成做完的；这边在重新生成：做了一半的留着，"上一份"换成新来的', async () => {
    const half = makePack(V1, '一半', false);
    await studyPackStore(V1).write(firefox.kv, half);
    await stores.studyIndex.write(firefox.kv, { [V1]: { at: now } });
    await comet.make(V1);
    await comet.enable();
    await firefox.enable();
    expect(finishedPack(await firefox.pack(V1))?.outline?.gist).toBe('主旨 Comet');
    expect((await firefox.pack(V1))?.prev).toBeUndefined();
    // Firefox 重新生成到一半
    const done = (await firefox.pack(V1))!;
    await studyPackStore(V1).write(firefox.kv, { ...makePack(V1, '又一半', false), prev: done });
    await comet.make(V1, 'Comet 第二次');
    await comet.sync();
    await firefox.sync();
    expect(await firefox.gist(V1)).toBe('主旨 又一半');
    expect((await firefox.pack(V1))?.prev?.outline?.gist).toBe('主旨 Comet 第二次');
    // 那边删了：这边做了一半的还在，只是没有上一份了
    await deleteStudy(comet.ctx, V1);
    await both(comet, firefox);
    expect(await firefox.gist(V1)).toBe('主旨 又一半');
    expect((await firefox.pack(V1))?.prev).toBeUndefined();
    expect((await comet.index())[V1]).toBeUndefined();
  });

  it('这个视频正在这里生成：不去动它，生成停下以后的下一次同步再放进来', async () => {
    await comet.make(V1);
    await comet.enable();
    await studyPackStore(V1).write(firefox.kv, makePack(V1, '一半', false));
    await stores.studyIndex.write(firefox.kv, { [V1]: { at: now } });
    let release = () => {};
    const running = firefox.ctx.locker.withLock(studyRun(V1), () => new Promise<void>((r) => (release = r)));
    await firefox.enable();
    expect(await firefox.gist(V1)).toBe('主旨 一半');
    release();
    await running;
    await firefox.sync();
    expect(await firefox.gist(V1)).toBe('主旨 Comet');
  });

  it('云端的内容读不出来：说清楚，不拿来用，本机别的照常；在 Google 那边删光了：照本机的重新传', async () => {
    await comet.make(V1);
    await comet.enable();
    const file = [...drive.folder('anna').values()].find((f) => f.name.startsWith(CLOUD_SYNC.packPrefix))!;
    const text = file.text;
    file.text = text.replace('主旨 Comet', '改过的');
    await firefox.enable();
    expect(await firefox.pack(V1)).toBeNull();
    expect((await firefox.state()).problems?.[0]).toContain('读不出来');
    file.text = text;
    await firefox.sync();
    expect(await firefox.gist(V1)).toBe('主旨 Comet');
    expect((await firefox.state()).problems).toBeUndefined();
    drive.folder('anna').clear();
    await comet.sync();
    expect(bodies()).toHaveLength(1);
  });

  it('换 Google 账号、各存各的：学习包收在本机，新账号看不到、也没传过去；换回来原样在', async () => {
    const pack = await comet.make(V1);
    await comet.enable();
    comet.signIn('other');
    await comet.sync();
    expect((await comet.state()).other?.id).toBe('other');
    await chooseAccount(comet.ctx, 'separate', 'other');
    expect(await comet.pack(V1)).toBeNull();
    expect(await comet.index()).toEqual({});
    expect([...drive.folder('other').values()].some((f) => f.text.includes('Comet.') || f.name.includes(V1))).toBe(false);
    comet.signIn('anna');
    await comet.sync();
    await chooseAccount(comet.ctx, 'separate', 'anna');
    expect(await comet.pack(V1)).toEqual(pack);
    expect(bodies()).toHaveLength(1);
  });

  it('三个浏览器随机生成、删除、断网：恢复后都一样，内容齐全，云端不留没人用的', async () => {
    let seed = 7;
    const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const all = [comet, firefox, new Browser('Edge')];
    for (const b of all) await b.enable();
    const ids = [V1, V2, 'aaaaaaaaaaa'];
    for (let i = 0; i < 120; i++) {
      const b = all[rand(3)]!;
      const k = rand(5);
      if (k < 2) await b.make(ids[rand(3)]!, `${b.name} ${i}`);
      else if (k === 2) await deleteStudy(b.ctx, ids[rand(3)]!);
      else {
        drive.offline = rand(4) === 0;
        await b.sync();
        drive.offline = false;
      }
    }
    for (let i = 0; i < 3; i++) await both(...all);
    const want = await comet.index();
    for (const b of all) {
      const index = await b.index();
      expect(Object.keys(index).sort()).toEqual(Object.keys(want).sort());
      for (const [id, e] of Object.entries(index)) {
        expect(e.rev).toBe(want[id]!.rev);
        expect(await packRev((await b.pack(id))!)).toBe(e.rev);
      }
      expect([...b.kv.data.keys()].filter((k) => k.startsWith('studyPack:')).length).toBe(Object.keys(index).length);
      expect((await b.state()).problems).toBeUndefined();
    }
    const doc = (await comet.kv.get<{ doc: { cells: Record<string, { v: { rev: string } | null }[]> } }>('cloudDoc:study'))!.doc;
    const refs = new Set(Object.values(doc.cells).flatMap((w) => w.flatMap((x) => x.v?.rev ?? [])));
    expect(bodies().map((n) => n.split('.')[2]).sort()).toEqual([...refs].sort());
  });
});

it('目录过一道校验：旧版的数字照认，离谱的不要', () => {
  const rev = 'a'.repeat(32);
  expect(sanitizeStudyIndex({ [V1]: 5, [V2]: { at: 6, rev, title: 't', terms: 3, x: 1 }, 'bad id!': 1, aaa: { rev }, bbb: { at: 1, rev: 'no' } })).toEqual({
    [V1]: { at: 5 },
    [V2]: { at: 6, rev, title: 't', channel: '', createdAt: 0, model: '', terms: 3 },
    bbb: { at: 1 },
  });
  expect(sanitizeStudyIndex(null)).toEqual({});
});
