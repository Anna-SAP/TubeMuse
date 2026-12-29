import { beforeEach, describe, expect, it } from 'vitest';
import { CLOUD_SYNC } from '../../src/config/defaults';
import { ENDPOINTS } from '../../src/config/endpoints';
import { chooseAccount, cloudNeedsYou, disableCloudSync, dueOnOpen, enableCloudSync, handleCloudOp, isCloudRunning, noteLocalChanges, runCloudSync, settle } from '../../src/services/cloud-sync-service';
import type { AppContext } from '../../src/services/context';
import { clearAll, exportAll } from '../../src/services/data-service';
import { applyEmail } from '../../src/services/email-service';
import { driveError } from '../../src/services/drive';
import { AppError } from '../../src/services/errors';
import { cloudDocStore, cloudStashStore, stores, type CloudSyncState } from '../../src/services/repo';
import { memoryKV, memoryLocker, type KV } from '../../src/services/storage';
import { FakeDrive } from './fake-drive';

let now = 1_800_000_000_000;
let drive: FakeDrive;
beforeEach(() => {
  now = 1_800_000_000_000;
  drive = new FakeDrive();
});

const V = ['BV1xx411c7mD', 'BV1GJ411x7h7', 'BV17x411w7KC', 'BV1Js411o76u'] as const;

/** 一个浏览器：自己的存储，和"现在授权的是哪个 Google 账号" */
class Browser {
  readonly kv: KV & { data: Map<string, unknown> } = memoryKV();
  readonly ctx: AppContext;
  token = '';
  hasDrive = false;
  /** 弹出授权窗口时你选的账号、有没有勾 Drive */
  picks: { account: string; drive: boolean } | undefined;
  popups = 0;
  private n = 0;
  constructor(readonly name: string) {
    this.ctx = {
      kv: this.kv,
      locker: memoryLocker(),
      http: drive.http,
      now: () => now,
      endpoints: ENDPOINTS,
      timeZone: 'Asia/Shanghai',
      auth: {
        configured: () => true,
        status: async () => (this.token ? 'connected' : 'disconnected'),
        disconnect: async () => ({ revoked: false }),
        invalidate: async (t: string) => {
          if (t !== this.token) return;
          const account = this.picks!.account;
          this.token = `${this.name}-${++this.n}`;
          drive.tokens[this.token] = account;
        },
        getToken: async (interactive: boolean, opts?: { drive?: boolean }) => {
          if (interactive) {
            this.popups++;
            if (!this.picks) throw new AppError('auth', '授权没有完成');
            this.signIn(this.picks.account, this.picks.drive);
          }
          if (!this.token) throw new AppError('auth', '尚未连接 YouTube 账号');
          if (opts?.drive && !this.hasDrive) throw new AppError('auth', '现在的 Google 授权里没有 Drive 应用数据这一项');
          return this.token;
        },
      },
    };
  }
  signIn(account: string, hasDrive = true): this {
    this.picks = { account, drive: hasDrive };
    this.token = `${this.name}-${++this.n}`;
    this.hasDrive = hasDrive;
    drive.tokens[this.token] = account;
    return this;
  }
  async enable(account = 'anna'): Promise<this> {
    if (!this.token) this.signIn(account);
    await enableCloudSync(this.ctx, this.name);
    return this;
  }
  async save(bvid: string, ...tags: string[]): Promise<void> {
    now += 1000;
    await stores.bili.update(this.kv, this.ctx.locker, (s) => ({ videos: { ...s.videos, [bvid]: { bvid, title: `片 ${bvid}`, url: `https://www.bilibili.com/video/${bvid}`, savedAt: s.videos[bvid]?.savedAt ?? now, tags } } }));
  }
  async remove(bvid: string): Promise<void> {
    now += 1000;
    await stores.bili.update(this.kv, this.ctx.locker, ({ videos: { [bvid]: _gone, ...videos } }) => ({ videos }));
  }
  async have(): Promise<string[]> {
    return Object.keys((await stores.bili.read(this.kv)).videos).sort();
  }
  sync(): Promise<void> {
    now += 60_000;
    return runCloudSync(this.ctx);
  }
  state(): Promise<CloudSyncState> {
    return stores.cloudSync.read(this.kv);
  }
}
const both = async (...all: Browser[]): Promise<void> => {
  for (let i = 0; i < 2; i++) for (const b of all) await b.sync();
};

describe('首次开启', () => {
  it('两边现有的合在一起；没有可传的类不建文件；状态里有账号、时间、见过的浏览器', async () => {
    const [comet, firefox] = [new Browser('Comet'), new Browser('Firefox')];
    await comet.save(V[0], '音乐');
    await firefox.save(V[0], '学习');
    await firefox.save(V[1]);
    await comet.enable();
    await firefox.enable();
    await comet.sync();
    expect(await comet.have()).toEqual([V[0], V[1]].sort());
    expect(await firefox.have()).toEqual(await comet.have());
    expect([...(await stores.bili.read(comet.kv)).videos[V[0]]!.tags].sort()).toEqual(['学习', '音乐'].sort());
    const st = await comet.state();
    expect(st).toMatchObject({ enabled: true, account: { id: 'anna', email: 'anna@example.com' }, lastOkAt: now });
    expect(st.error).toBeUndefined();
    expect(Object.values(st.devices!).map((d) => d.label)).toEqual(['Firefox']);
    for (const f of drive.folder('anna').values()) expect(f.name.startsWith(CLOUD_SYNC.filePrefix)).toBe(true);
    // 没存过小红书、Suno：不建空文件
    expect([...drive.folder('anna').values()].some((f) => /\.(xhs|suno|qq)\./.test(f.name))).toBe(false);
  });

  it('现有授权里已经有 Drive 就不弹窗；没有就弹一次；没勾那一项时说清楚、不算开启', async () => {
    const a = new Browser('Comet');
    await a.enable();
    expect(a.popups).toBe(0);
    const b = new Browser('Firefox').signIn('anna', false);
    b.picks = { account: 'anna', drive: true };
    await enableCloudSync(b.ctx, 'Firefox');
    expect(b.popups).toBe(1);
    const c = new Browser('Edge').signIn('anna', false);
    await expect(enableCloudSync(c.ctx, 'Edge')).rejects.toThrow('没有 Drive');
    expect((await c.state()).enabled).toBe(false);
  });
});

describe('之后的增删改', () => {
  let comet: Browser;
  let firefox: Browser;
  beforeEach(async () => {
    comet = new Browser('Comet');
    firefox = new Browser('Firefox');
    await comet.save(V[0]);
    await comet.save(V[1]);
    await comet.enable();
    await firefox.enable();
    await comet.sync();
  });

  it('删除传得过去，离线很久的另一边不会让它复活；两边离线时各自的改动都在', async () => {
    drive.offline = true;
    await comet.remove(V[0]);
    await comet.save(V[2]);
    await firefox.save(V[3]);
    await comet.sync();
    await firefox.sync();
    expect((await comet.state()).error).toMatchObject({ message: expect.stringContaining('连不上') });
    expect(await firefox.have()).toEqual([V[0], V[1], V[3]].sort());
    drive.offline = false;
    await both(firefox, comet);
    expect(await comet.have()).toEqual([V[1], V[2], V[3]].sort());
    expect(await firefox.have()).toEqual(await comet.have());
    expect((await comet.state()).error).toBeUndefined();
  });

  it('没有改动时：只看一眼名单，不下载、不上传、不写本机记录', async () => {
    await both(comet, firefox);
    drive.log.length = 0;
    const before = JSON.stringify([...comet.kv.data].filter(([k]) => k !== 'cloudSync'));
    await comet.sync();
    expect(drive.log.every((l) => l.includes(' GET ') && !l.includes('/files/'))).toBe(true);
    expect(JSON.stringify([...comet.kv.data].filter(([k]) => k !== 'cloudSync'))).toBe(before);
  });

  it('记一下本机改动不用联网；没开同步时什么也不记', async () => {
    drive.offline = true;
    await comet.remove(V[0]);
    expect(await noteLocalChanges(comet.ctx)).toBe(true);
    expect(await noteLocalChanges(comet.ctx)).toBe(false);
    // 只看变了的那几类；收听记录一直在变，刚传过就先不急着联网
    await comet.save(V[2]);
    expect(await noteLocalChanges(comet.ctx, new Set(['suno']))).toBe(false);
    expect(await noteLocalChanges(comet.ctx, new Set(['bili']))).toBe(true);
    drive.offline = false;
    const listen = (playSec: number) => stores.xyzListens.write(comet.kv, { e: { eid: 'e', title: 't', podcastTitle: 'p', duration: 9, intervals: [], playSec, days: {}, sessions: {}, firstAt: 1, lastAt: now, lastPos: 0 } });
    await listen(10);
    expect(await noteLocalChanges(comet.ctx, new Set(['xyzListens']))).toBe(true);
    await comet.sync();
    await listen(20);
    expect(await noteLocalChanges(comet.ctx, new Set(['xyzListens']))).toBe(false);
    const off = new Browser('Edge');
    await off.save(V[0]);
    expect(await noteLocalChanges(off.ctx)).toBe(false);
    expect([...off.kv.data.keys()]).toEqual(['bili']);
  });

  it('传成了、回话丢了：再试时认得出是自己传的，不多出一份也不换编号', async () => {
    const dev = (await comet.state()).dev;
    await comet.save(V[2]);
    drive.loseNextWrite = true;
    await comet.sync();
    expect((await comet.state()).error).toBeDefined();
    const files = drive.folder('anna').size;
    await comet.sync();
    expect((await comet.state()).dev).toBe(dev);
    expect(drive.folder('anna').size).toBe(files);
    // 头一次新建时也一样
    await stores.suno.write(comet.kv, { songs: {} });
    await firefox.sync();
    expect(await firefox.have()).toContain(V[2]);
  });

  it('两边同时改评分：先用晚的，挑另一份之后两边都是它', async () => {
    const rate = (b: Browser, rating: number): Promise<unknown> => {
      now += 1000;
      return stores.ratings.update(b.kv, b.ctx.locker, (r) => ({ ...r, v: { videoId: 'v', rating, searchId: 's', utterance: 'u', at: now, attribution: 'normal' as never, video: { title: '片', channelId: 'c', channelTitle: '台' } } }));
    };
    await rate(comet, 1);
    await rate(firefox, 5);
    await noteLocalChanges(comet.ctx);
    await noteLocalChanges(firefox.ctx);
    await both(comet, firefox);
    expect((await stores.ratings.read(comet.kv)).v!.rating).toBe(5);
    const [clash] = (await stores.cloudNotes.read(comet.kv)).find!.clashes;
    await settle(comet.ctx, 'find', clash!.key, clash!.sides[1]!.id);
    await firefox.sync();
    expect((await stores.ratings.read(firefox.kv)).v!.rating).toBe(1);
    expect((await stores.cloudNotes.read(firefox.kv)).find!.clashes).toEqual([]);
    await expect(settle(comet.ctx, 'find', clash!.key, clash!.sides[1]!.id)).rejects.toThrow('又变了');
  });

  it('另一边撤销了这里做的调整：这里的兴趣簇权重也退回去', async () => {
    const adj = { id: 'a1', at: now, trigger: { videoId: 'v', title: '片', rating: 5, attribution: 'normal', searchId: 's', utterance: 'u' }, changes: [{ type: 'clusterWeight', clusterId: 'c1', clusterName: '簇', before: 1, after: 1.2, explanation: '' }], reverted: false };
    await stores.clusters.write(comet.kv, { clusters: [{ id: 'c1', weight: 1.2 }] } as never);
    await stores.adjustments.write(comet.kv, [adj] as never);
    await both(comet, firefox);
    await stores.adjustments.update(firefox.kv, firefox.ctx.locker, (l) => l.map((a) => ({ ...a, reverted: true })));
    await both(firefox, comet);
    expect((await stores.adjustments.read(comet.kv))[0]!.reverted).toBe(true);
    expect((await stores.clusters.read(comet.kv)).clusters[0]!.weight).toBeCloseTo(1);
  });

  it('断开：本机和云端都不动、不再发请求；断开期间删的，再开启时照样传过去', async () => {
    await disableCloudSync(comet.ctx);
    drive.log.length = 0;
    await comet.remove(V[0]);
    await comet.sync();
    expect(drive.log).toEqual([]);
    expect(drive.folder('anna').size).toBeGreaterThan(0);
    await comet.enable();
    await firefox.sync();
    expect(await firefox.have()).toEqual([V[1]]);
  });

  it('清空全部数据：只清这个浏览器，云端和另一边都在；清的时候正在同步也不会写回来', async () => {
    const running = comet.sync();
    await clearAll(comet.ctx);
    await running;
    expect([...comet.kv.data.keys()].filter((k) => k !== 'cloudSync')).toEqual([]);
    expect((await comet.state()).enabled).toBe(false);
    await firefox.sync();
    expect(await firefox.have()).toHaveLength(2);
  });

  it('还原了旧备份（或把用户目录复制成两份）：换编号，两份写的都留下', async () => {
    const backup = structuredClone([...comet.kv.data]);
    await comet.save(V[2]);
    await comet.sync();
    const twin = new Browser('Comet 2').signIn('anna');
    for (const [k, v] of backup) twin.kv.data.set(k, v);
    await twin.save(V[3]);
    await both(twin, comet, firefox);
    await both(twin, comet, firefox);
    for (const b of [twin, comet, firefox]) expect(await b.have()).toEqual([...V].sort());
    expect((await twin.state()).dev).not.toBe((await comet.state()).dev);
  });

  it('你在 Google 那边删了应用数据：照本机的重新传一份', async () => {
    drive.folder('anna').clear();
    now += 3_600_000;
    await comet.sync();
    expect([...drive.folder('anna').values()].some((f) => f.name.includes('.bili.'))).toBe(true);
    await firefox.sync();
    expect(await firefox.have()).toHaveLength(2);
  });

  it('令牌刚好失效：换一个新的整趟重来，账号重新核对', async () => {
    delete drive.tokens[comet.token];
    await comet.save(V[2]);
    await comet.sync();
    expect((await comet.state()).error).toBeUndefined();
    await firefox.sync();
    expect(await firefox.have()).toContain(V[2]);
  });

  it('云端有坏的文件、别的浏览器版本更新：说清楚，本机的一条不少', async () => {
    const other = [...drive.folder('anna').values()].find((f) => f.name.includes('.bili.'))!;
    drive.folder('anna').set('bad', { id: 'bad', name: `${CLOUD_SYNC.filePrefix}bili.zzz.json`, text: '{"坏', rev: 1 });
    await comet.sync();
    expect((await comet.state()).problems?.[0]).toContain('读不出来');
    drive.folder('anna').set('new', { id: 'new', name: `${CLOUD_SYNC.filePrefix}bili.yyy.json`, text: JSON.stringify({ ...JSON.parse(other.text), format: 99, label: 'Edge' }), rev: 1 });
    await comet.sync();
    expect((await comet.state()).problems?.[0]).toContain('更新到最新版');
    expect(await comet.have()).toHaveLength(2);
  });
});

describe('「文章」的收藏（DECISIONS §158）', () => {
  const article = (n: number) => ({ id: `hn-${n}`, hnId: String(n), title: `Story ${n}`, titleZh: `故事 ${n}`, url: `https://example.com/${n}`, site: 'example.com' });
  const save = (b: Browser, n: number, ...tags: string[]) => ((now += 1000), applyEmail(b.ctx, { op: 'save', article: article(n), score: { score: 8, reason: '一手' }, tags }));
  const have = async (b: Browser) => (await stores.emailSaved.read(b.kv)).articles;
  const files = () => [...drive.folder('anna').values()].filter((f) => f.name.includes('.articles.'));

  it('升级前同步就开着：以前收藏的下一次同步自动传上去，另一边看得到；没收藏的评分、译名、结论不在里面', async () => {
    const [comet, firefox] = [new Browser('Comet'), new Browser('Firefox')];
    await comet.enable();
    await firefox.enable();
    // 旧版不认识这一类：没有它的文档，也没有它的文件
    comet.kv.data.delete(cloudDocStore('articles').key);
    await save(comet, 1, '系统');
    await stores.emailScores.write(comet.kv, { 'hn-2': { score: 1, reason: '没收藏的评分', at: now, model: 'm' } });
    await stores.articleTitles.write(comet.kv, { k: { zh: '没收藏的译名', at: now, model: 'm' } });
    await stores.emailVerdicts.write(comet.kv, { k: { summary: '一页的结论', at: now, model: 'm' } });
    await both(comet, firefox);
    expect((await have(firefox))['hn-1']).toMatchObject({ title: 'Story 1', titleZh: '故事 1', score: 8, reason: '一手', url: 'https://example.com/1', tags: ['系统'] });
    const sent = [...drive.folder('anna').values()].map((f) => f.text).join();
    expect(sent).toContain('故事 1');
    for (const s of ['没收藏的评分', '没收藏的译名', '一页的结论']) expect(sent).not.toContain(s);
    expect(await stores.emailScores.read(firefox.kv)).toEqual({});
  });

  it('断网时照常收藏、改标签、移出，联网后补传；两边各改各的都在，移出的不回来', async () => {
    const [comet, firefox] = [new Browser('Comet'), new Browser('Firefox')];
    await save(comet, 1, '甲');
    await save(comet, 2);
    await comet.enable();
    await firefox.enable();
    await both(comet, firefox);
    drive.offline = true;
    expect(await save(comet, 3)).toBeUndefined();
    await applyEmail(comet.ctx, { op: 'tags', id: 'hn-1', add: ['乙'], remove: [] });
    await applyEmail(firefox.ctx, { op: 'tags', id: 'hn-1', add: ['丙'], remove: ['甲'] });
    await applyEmail(firefox.ctx, { op: 'remove', id: 'hn-2' });
    await both(comet, firefox);
    expect((await comet.state()).error).toBeDefined();
    expect(Object.keys(await have(comet)).sort()).toEqual(['hn-1', 'hn-2', 'hn-3']);
    drive.offline = false;
    await both(comet, firefox);
    expect(await have(comet)).toEqual(await have(firefox));
    expect(Object.keys(await have(comet)).sort()).toEqual(['hn-1', 'hn-3']);
    expect([...(await have(comet))['hn-1']!.tags].sort()).toEqual(['丙', '乙'].sort());
    // 撤销移出：两边又都有
    await applyEmail(firefox.ctx, { op: 'restore', item: { ...article(2), savedAt: now, tags: [] } });
    await both(firefox, comet);
    expect(Object.keys(await have(comet)).sort()).toEqual(['hn-1', 'hn-2', 'hn-3']);
  });

  it('同步没开着：收藏照旧只在本机，一个请求都不发；一篇都没收藏过时不建文件', async () => {
    const off = new Browser('Edge').signIn('anna');
    await save(off, 1);
    expect(await noteLocalChanges(off.ctx, new Set(['emailSaved']))).toBe(false);
    await off.sync();
    expect(drive.log).toEqual([]);
    expect([...off.kv.data.keys()]).toEqual(['emailSaved']);
    await (await new Browser('Comet').enable()).sync();
    expect(files()).toEqual([]);
  });

  it('换了 Google 账号、各存各的：文章的收藏也不会带进新账号，换回来原样在', async () => {
    const b = new Browser('Comet');
    await save(b, 1);
    await b.enable('anna');
    b.signIn('other');
    await b.sync();
    await chooseAccount(b.ctx, 'separate', 'other');
    expect(await have(b)).toEqual({});
    expect([...drive.folder('other').values()].some((f) => f.text.includes('Story 1'))).toBe(false);
    b.signIn('anna');
    await b.sync();
    await chooseAccount(b.ctx, 'separate', 'anna');
    expect(Object.keys(await have(b))).toEqual(['hn-1']);
  });
});

describe('随机乱来', () => {
  it('三个浏览器随机增删、断网、回话丢失、还原旧备份：恢复后都一样，最后一次删的没有回来', async () => {
    for (let seed = 1; seed <= 12; seed++) {
      drive = new FakeDrive();
      let a = seed * 104_729;
      const r = (n: number) => ((a = (a * 1103515245 + 12345) & 0x7fffffff), Math.floor((a / 0x7fffffff) * n) % n);
      const all = ['A', 'B', 'C'].map((n) => new Browser(n));
      for (const b of all) await b.enable();
      let backup: [Browser, [string, unknown][]] | undefined;
      for (let step = 0; step < 60; step++) {
        const b = all[r(3)]!;
        const v = V[r(4)]!;
        const op = r(12);
        if (op < 4) await b.save(v, `t${r(3)}`);
        else if (op < 6) await b.remove(v);
        else if (op === 6) await noteLocalChanges(b.ctx);
        else if (op === 7) drive.offline = !drive.offline;
        else if (op === 8) drive.loseNextWrite = true;
        else if (op === 9 && !backup) backup = [b, structuredClone([...b.kv.data])];
        else if (op === 10 && backup && step > 30) {
          backup[0].kv.data.clear();
          for (const [k, x] of backup[1]) backup[0].kv.data.set(k, x);
          backup = undefined;
        } else await b.sync();
      }
      drive.offline = false;
      drive.loseNextWrite = false;
      for (let i = 0; i < 3; i++) await both(...all);
      const seen = await Promise.all(all.map((b) => stores.bili.read(b.kv)));
      const text = (x: unknown) => JSON.stringify(x, (_k, y: unknown) => (y && typeof y === 'object' && !Array.isArray(y) ? Object.fromEntries(Object.entries(y).sort()) : y));
      expect(seen.map(text)).toEqual(seen.map(() => text(seen[0])));
      for (const b of all) expect((await b.state()).error).toBeUndefined();
      const last = V[r(4)]!;
      await all[0]!.save(last);
      await both(...all);
      await all[1]!.remove(last);
      await both(...all);
      for (const b of all) expect(await b.have()).not.toContain(last);
      // 都一样以后就停：不会互相传个没完
      drive.log.length = 0;
      await both(...all);
      expect(drive.log.filter((l) => / (POST|PATCH) /.test(l))).toEqual([]);
    }
  });
});

describe('换 Google 账号', () => {
  const setup = async (): Promise<Browser> => {
    const b = new Browser('Comet');
    await b.save(V[0]);
    await b.enable('anna');
    b.signIn('other');
    await b.save(V[1]);
    drive.log.length = 0;
    await b.sync();
    return b;
  };

  it('停下等你选：除了问"是谁"，新账号那边一个请求都没有，旧账号也不再传', async () => {
    const b = await setup();
    expect(drive.log).toEqual([expect.stringContaining('/about')]);
    expect(drive.folder('other').size).toBe(0);
    const st = await b.state();
    expect(st).toMatchObject({ account: { id: 'anna' }, other: { id: 'other' } });
    expect(cloudNeedsYou(st)?.message).toContain('另一个 Google 账号');
    expect(dueOnOpen(st, now + 1e9)).toBe(false);
    expect(await noteLocalChanges(b.ctx)).toBe(false);
    // 换回原来的账号：接着同步，停下期间的改动也传上去
    b.signIn('anna');
    await b.sync();
    expect((await b.state()).other).toBeUndefined();
    expect([...drive.folder('anna').values()].find((f) => f.name.includes('.bili.'))!.text).toContain(V[1]);
  });

  it('各存各的：前一个账号的收在本机，新账号从空的开始；换回来原样拿出来', async () => {
    const b = await setup();
    await chooseAccount(b.ctx, 'separate', 'other');
    expect(await b.have()).toEqual([]);
    expect(JSON.stringify([...drive.folder('other').values()])).not.toContain('BV1');
    await b.save(V[2]);
    await b.sync();
    expect((await cloudStashStore('anna').read(b.kv))!.account.email).toBe('anna@example.com');
    b.signIn('anna');
    await b.sync();
    await chooseAccount(b.ctx, 'separate', 'anna');
    expect(await b.have()).toEqual([V[0], V[1]].sort());
    expect([...drive.folder('anna').values()].some((f) => f.text.includes(V[2]))).toBe(false);
    expect([...drive.folder('other').values()].some((f) => f.text.includes(V[2]))).toBe(true);
    expect((await b.state()).error).toBeUndefined();
  });

  it('并进新账号：要你明说；页面上看着的账号和现在的不一样就不动', async () => {
    const b = await setup();
    await expect(chooseAccount(b.ctx, 'merge', 'someone-else')).rejects.toThrow('已经不是');
    expect(drive.folder('other').size).toBe(0);
    await chooseAccount(b.ctx, 'merge', 'other');
    expect([...drive.folder('other').values()].some((f) => f.text.includes(V[0]))).toBe(true);
    expect(await b.have()).toHaveLength(2);
  });

  it('断开以后用另一个账号重新开启：同样停下来问', async () => {
    const b = new Browser('Comet');
    await b.save(V[0]);
    await b.enable('anna');
    await disableCloudSync(b.ctx);
    b.signIn('other');
    await b.enable('other');
    expect((await b.state()).other?.id).toBe('other');
    expect(drive.folder('other').size).toBe(0);
  });
});

describe('失败与重试', () => {
  it('"正在同步"的记号只信三分钟：后台中途被关掉时，按钮不会一直灰着', () => {
    expect(isCloudRunning({ enabled: true })).toBe(false);
    expect(isCloudRunning({ enabled: true, runningAt: Date.now() - 1000 })).toBe(true);
    expect(isCloudRunning({ enabled: true, runningAt: Date.now() - 181_000 })).toBe(false);
  });

  it('错误说人话，需要你动手的给出按钮', () => {
    const e = (status: number, reason?: string) => driveError(status, reason ? { error: { errors: [{ reason }] } } : {});
    expect(e(403, 'accessNotConfigured')).toMatchObject({ fix: 'enable_api' });
    expect(driveError(403, { error: { details: [{ reason: 'SERVICE_DISABLED' }] } })).toMatchObject({ fix: 'enable_api' });
    expect(e(403, 'insufficientPermissions')).toMatchObject({ fix: 'connect' });
    expect(e(403, 'storageQuotaExceeded')).toMatchObject({ fix: 'storage' });
    expect(e(401, 'authError')).toMatchObject({ fix: 'connect', stale: true });
    for (const x of [e(429), e(403, 'userRateLimitExceeded'), e(503), e(400)]) expect(x.fix).toBeUndefined();
  });

  it('自动重试越等越久，手动的马上试；成功后从头算', async () => {
    const b = await new Browser('Comet').enable();
    drive.fail = { status: 503, body: {} };
    for (const minutes of [1, 5, 15, 30, 30]) {
      await runCloudSync(b.ctx);
      expect((await b.state()).nextAt! - now).toBe(minutes * 60_000);
    }
    drive.log.length = 0;
    await runCloudSync(b.ctx, { auto: true });
    expect(drive.log).toEqual([]);
    drive.fail = undefined;
    await runCloudSync(b.ctx);
    expect((await b.state()).fails).toBeUndefined();
  });

  it('授权过期：说原因、给"重新授权"，本机照常用，重新授权后接着同步', async () => {
    const b = await new Browser('Comet').enable();
    b.token = '';
    await b.save(V[0]);
    await b.sync();
    expect((await b.state()).error).toMatchObject({ fix: 'connect' });
    expect(cloudNeedsYou(await b.state())).toBeDefined();
    b.signIn('anna');
    await b.sync();
    expect((await b.state()).error).toBeUndefined();
    expect([...drive.folder('anna').values()].some((f) => f.text.includes(V[0]))).toBe(true);
  });
});

describe('不带走的、导出、消息', () => {
  it('云端的文件里没有 Key、令牌、设置、观看记录、Muse；导出里没有同步状态和文档', async () => {
    const b = new Browser('Comet');
    const SECRET = 'sk-不能出现';
    await stores.secrets.write(b.kv, { anthropicKey: SECRET } as never);
    await stores.youtubeAuth.write(b.kv, { refreshToken: SECRET, connectedAt: 1 });
    for (const key of ['settings', 'watchLog', 'museChats', 'xAuthors', 'quotaLedger', 'subtitles:v', 'xyzTranscript:e', 'emailSaved', 'jobState']) await b.kv.set(key, { x: SECRET });
    await b.save(V[0]);
    await b.enable();
    expect(drive.folder('anna').size).toBeGreaterThan(0);
    for (const f of drive.folder('anna').values()) {
      expect(f.text).not.toContain(SECRET);
      expect(f.text).not.toContain(b.token);
    }
    const out = await exportAll(b.ctx);
    expect(Object.keys(out.data).filter((k) => k.startsWith('cloud'))).toEqual([]);
    expect(out.data).toHaveProperty('bili');
    expect((await cloudDocStore('bili').read(b.kv)).started).toBe(true);
  });

  it('消息逐项认：不认识的不做，失败有原因', async () => {
    const b = new Browser('Comet');
    expect(await handleCloudOp(b.ctx, { op: 'nope' }, 'Comet')).toMatchObject({ ok: false });
    expect(await handleCloudOp(b.ctx, null, 'Comet')).toMatchObject({ ok: false });
    expect(await handleCloudOp(b.ctx, { op: 'enable' }, 'Comet')).toMatchObject({ ok: false, error: { kind: 'auth' } });
    b.signIn('anna');
    expect(await handleCloudOp(b.ctx, { op: 'enable' }, 'Comet')).toEqual({ ok: true });
    expect(await handleCloudOp(b.ctx, { op: 'rename', label: '  我的  Comet ' }, 'Comet')).toEqual({ ok: true });
    expect((await b.state()).label).toBe('我的 Comet');
    expect(await handleCloudOp(b.ctx, { op: 'account', choice: 'merge', to: 'x' }, 'Comet')).toMatchObject({ ok: false });
  });
});
