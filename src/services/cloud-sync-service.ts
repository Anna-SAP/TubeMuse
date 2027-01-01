// 跨浏览器同步（2026-12-26 新增，用户要求，见 DECISIONS §146）：把十类记录放进你自己 Google Drive 的应用数据文件夹，各浏览器登录同一个 Google 账号就一样。
//
// 本机存储是第一现场：各页照旧只读写它，断网、没登录都不影响。后台在你改了东西之后、和每隔几分钟，做一次：
//   1. 问清楚现在这个令牌是哪个 Google 账号；和本机记录绑定的不是同一个，就停下等你选，什么都不传、不下载
//   2. 看云端有哪些文件变了，下载别的浏览器写的
//   3. 每一类：先把本机的改动记进文档（capture），再合并，再写回本机——在各自的存储锁里一次写完
//   4. 本机的文档和上次传的不一样，就传自己的那个文件
// 每个浏览器只写自己的文件，所以没有"谁覆盖谁"；合并的规矩在 core/cloud-merge.ts、core/cloud-records.ts。

import { CLOUD_SYNC } from '../config/defaults';
import { docText, emptyDoc, mergeDocs, parseDoc, rekeyDoc, type CloudDoc } from '../core/cloud-merge';
import { capture, clashes, CLOUD_COLLECTIONS, CLOUD_KEYS, collectionOf, fillAbsent, project, settleClash, type CloudCollection, type CloudCollectionId, type CloudKey, type CloudParts } from '../core/cloud-records';
import { sha256 } from '../core/digest';
import { revertChanges } from '../core/learning';
import { canonicalJson } from '../core/text';
import type { AppContext } from './context';
import { connectYouTube } from './auth-service';
import { DriveError, googleDrive, type Drive, type DriveFile } from './drive';
import { AppError, toAppError, type ErrorKind } from './errors';
import { cloudDocStore, cloudStashStore, stores, type CloudDocState, type CloudNotes, type CloudSyncState } from './repo';
import { adoptPacks, exchangePacks, isPackKey, sweepPacks } from './study-sync';

export const CLOUD_MESSAGE = 'tubemuse:cloud';
/** 设置页、侧边栏发给后台的 */
export type CloudOp =
  | { op: 'enable' }
  | { op: 'disable' }
  | { op: 'sync' }
  /** 刚打开侧边栏、设置页：顺便看一眼云端 */
  | { op: 'open' }
  | { op: 'rename'; label: string }
  /** 换了 Google 账号：separate = 各存各的；merge = 本机现有的并进新账号。to = 你看着选的那个账号 */
  | { op: 'account'; choice: 'separate' | 'merge'; to: string }
  | { op: 'settle'; collection: string; key: string; side: string };
export type CloudReply = { ok: true } | { ok: false; error: { kind: ErrorKind; message: string; hint?: string } };

const APP = 'TubeMuse';
interface CloudFile {
  app: typeof APP;
  kind: 'cloud-sync';
  format: number;
  collection: CloudCollectionId;
  /** 哪个浏览器写的（随机编号）、它叫什么 */
  device: string;
  label: string;
  nonce: string;
  at: number;
  doc: CloudDoc;
}

export const cloudFileName = (collection: CloudCollectionId, dev: string): string => `${CLOUD_SYNC.filePrefix}${collection}.${dev}.json`;

function parseName(name: string): { c: CloudCollection; dev: string } | undefined {
  if (!name.startsWith(CLOUD_SYNC.filePrefix)) return undefined;
  const m = /^([a-z]+)\.([A-Za-z0-9]+)\.json$/.exec(name.slice(CLOUD_SYNC.filePrefix.length));
  const c = m && collectionOf(m[1]!);
  return c ? { c, dev: m![2]! } : undefined;
}

const newDev = (): string => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 14);

// ── 锁 ──

/** 按固定次序拿这几个存储键的锁。评分那边先拿 learning 再拿各键，这里也一样，不会互相等 */
function withCloudKeys<T>(ctx: AppContext, keys: readonly CloudKey[], fn: () => Promise<T>): Promise<T> {
  const names = [...(keys.includes('rankingModel') ? ['learning'] : []), ...[...keys].sort()];
  return names.reduceRight<() => Promise<T>>((next, name) => () => ctx.locker.withLock(name, next), fn)();
}

/** 全部存储键加上同步状态本身 */
const withEverything = <T>(ctx: AppContext, fn: () => Promise<T>): Promise<T> => withCloudKeys(ctx, CLOUD_KEYS, () => ctx.locker.withLock(stores.cloudSync.key, fn));

/** 清空本机数据时用：术语表那把锁由 fn 自己拿。同步正在进行的话，随后看到已经没开着，不会再写回来 */
export const withCloudPaused = <T>(ctx: AppContext, fn: () => Promise<T>): Promise<T> =>
  withCloudKeys(ctx, CLOUD_KEYS.filter((k) => k !== 'xGlossary'), () => ctx.locker.withLock(stores.cloudSync.key, fn));

/** 同步途中你断开了、清空了数据、换了账号：这一趟不再写任何东西 */
class Stopped extends Error {}

/** 一趟同步认定的身份：中途变了就停 */
interface Session {
  account: string;
  dev: string;
}
async function check(ctx: AppContext, s: Session): Promise<void> {
  const st = await stores.cloudSync.read(ctx.kv);
  if (!st.enabled || st.other || st.account?.id !== s.account || st.dev !== s.dev) throw new Stopped();
}

// ── 本机 ↔ 文档 ──

async function readParts(ctx: AppContext, c: CloudCollection): Promise<{ parts: CloudParts; absent: CloudKey[] }> {
  const parts: Record<string, unknown> = {};
  const absent: CloudKey[] = [];
  for (const key of c.keys) {
    if ((await ctx.kv.get(stores[key].key)) === undefined) absent.push(key);
    parts[key] = await stores[key].read(ctx.kv);
  }
  return { parts: parts as CloudParts, absent };
}

/** 在锁里：读本机和文档，把本机的改动记进文档 */
async function load(ctx: AppContext, c: CloudCollection, dev: string): Promise<{ st: CloudDocState; parts: CloudParts; restored: boolean; dirty: boolean }> {
  const st = await cloudDocStore(c.id).read(ctx.kv);
  const { parts: raw, absent } = await readParts(ctx, c);
  const parts = fillAbsent(c, st.doc, raw, absent);
  const dirty = capture(c, st.doc, parts, dev, ctx.now(), !st.started) || !st.started;
  st.started = true;
  return { st, parts, restored: parts !== raw, dirty };
}

/** 合并后的文档写回本机：存储、文档、要你挑的，一次写完 */
async function save(ctx: AppContext, c: CloudCollection, l: { st: CloudDocState; parts: CloudParts; restored: boolean }, writeDoc: boolean): Promise<void> {
  const p = project(c, l.st.doc, l.parts);
  const items: Record<string, unknown> = {};
  if (p.changed || l.restored) {
    for (const key of c.keys) if (l.restored || canonicalJson(p.parts[key]) !== canonicalJson(l.parts[key])) items[stores[key].key] = p.parts[key];
    Object.assign(items, await undoneElsewhere(ctx, c, l.parts, p.parts));
  }
  if (writeDoc || p.changed) items[cloudDocStore(c.id).key] = l.st;
  const notes = await stores.cloudNotes.read(ctx.kv);
  const mine: CloudNotes = { clashes: clashes(c, l.st.doc).slice(0, 100), hidden: p.hidden };
  if (canonicalJson(notes[c.id] ?? { clashes: [], hidden: 0 }) !== canonicalJson(mine)) {
    await stores.cloudNotes.update(ctx.kv, ctx.locker, (n) => ({ ...n, [c.id]: mine }));
  }
  if (Object.keys(items).length) await ctx.kv.setAll(items);
}

/** 另一边撤销了一次在这里做的调整：排序权重和频道偏好跟着同步过来了，兴趣簇只在本机，在这里退回去 */
async function undoneElsewhere(ctx: AppContext, c: CloudCollection, prev: CloudParts, next: CloudParts): Promise<Record<string, unknown>> {
  if (c.id !== 'find') return {};
  const was = new Map((prev.adjustments ?? []).map((a) => [a.id, a.reverted]));
  const changes = (next.adjustments ?? []).filter((a) => a.reverted && was.get(a.id) === false).flatMap((a) => a.changes.filter((x) => x.type === 'clusterWeight'));
  if (!changes.length) return {};
  const state = await stores.clusters.read(ctx.kv);
  const back = revertChanges(prev.rankingModel!, state.clusters, changes, ctx.now());
  return { [stores.clusters.key]: { ...state, clusters: back.clusters } };
}

/** 你改了东西：先记进文档（不联网）。keys = 变了的存储键，不给就全看一遍。返回现在有没有要传的（收听记录攒够时间才算） */
export async function noteLocalChanges(ctx: AppContext, keys?: ReadonlySet<string>): Promise<boolean> {
  const st = await stores.cloudSync.read(ctx.kv);
  if (!st.enabled || !st.account || !st.dev || st.other) return false;
  const s: Session = { account: st.account.id, dev: st.dev };
  let any = false;
  for (const c of CLOUD_COLLECTIONS) {
    if (keys && !c.keys.some((k) => keys.has(stores[k].key))) continue;
    any =
      (await withCloudKeys(ctx, c.keys, async () => {
        if (!(await stillOn(ctx, s))) return false;
        const l = await load(ctx, c, s.dev);
        if (l.dirty || l.restored) await save(ctx, c, l, true);
        return l.dirty && ctx.now() - (l.st.upAt ?? 0) >= (c.minIntervalMs ?? 0);
      })) || any;
  }
  return any;
}
const stillOn = (ctx: AppContext, s: Session): Promise<boolean> =>
  check(ctx, s).then(
    () => true,
    (e: unknown) => {
      if (e instanceof Stopped) return false;
      throw e;
    },
  );

// ── 云端的文件 ──

type Read = { kind: 'ok'; file: CloudFile } | { kind: 'newer'; label: string } | { kind: 'bad' };

export function readCloudFile(text: string, collection: CloudCollectionId): Read {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { kind: 'bad' };
  }
  const f = raw as Partial<CloudFile> | null;
  if (!f || f.app !== APP || f.kind !== 'cloud-sync' || typeof f.format !== 'number' || f.collection !== collection) return { kind: 'bad' };
  const label = typeof f.label === 'string' ? f.label.slice(0, 40) : '';
  if (f.format > CLOUD_SYNC.formatVersion) return { kind: 'newer', label };
  const doc = parseDoc(f.doc);
  if (!doc || typeof f.device !== 'string' || typeof f.nonce !== 'string') return { kind: 'bad' };
  return { kind: 'ok', file: { app: APP, kind: 'cloud-sync', format: f.format, collection, device: f.device, label, nonce: f.nonce, at: typeof f.at === 'number' ? f.at : 0, doc } };
}

interface Remote {
  c: CloudCollection;
  dev: string;
  file: DriveFile;
}

/** 一趟：下载变了的 → 合并 → 传自己的。返回跳过了哪些 */
async function pass(ctx: AppContext, drive: Drive, s: Session, label: string, force: boolean): Promise<{ s: Session; problems: string[]; devices: NonNullable<CloudSyncState['devices']> }> {
  const files = await drive.list();
  const listed = files.flatMap((file): Remote[] => {
    const n = parseName(file.name);
    return n ? [{ ...n, file }] : [];
  });
  await check(ctx, s);
  const texts = new Map<string, Promise<string | undefined>>();
  const read = (id: string): Promise<string | undefined> => {
    if (!texts.has(id)) texts.set(id, drive.read(id));
    return texts.get(id)!;
  };
  const states = new Map<CloudCollectionId, CloudDocState>();
  for (const c of CLOUD_COLLECTIONS) states.set(c.id, await cloudDocStore(c.id).read(ctx.kv));

  // 带我这个编号的文件，是不是真是我写的
  let stranger = false;
  await Promise.all(
    listed
      .filter((r) => r.dev === s.dev)
      .map(async ({ c, file }) => {
        const st = states.get(c.id)!;
        if ((st.own?.id === file.id ? st.own.ver : st.seen[file.id]) === file.ver) return;
        const text = await read(file.id);
        if (text === undefined) return;
        const f = readCloudFile(text, c.id);
        // 上次传成了、只是没收到回话：记号对得上
        if (f.kind === 'ok' && [st.nonce, st.pending].includes(f.file.nonce)) {
          if (!st.own || st.own.id === file.id) st.own = { id: file.id, ver: file.ver };
          else st.seen[file.id] = file.ver;
        } else stranger = true;
      }),
  );
  if (stranger) {
    const mine = new Map<CloudCollection, CloudDoc[]>();
    for (const r of listed.filter((x) => x.dev === s.dev)) {
      const text = await read(r.file.id);
      const f = text === undefined ? undefined : readCloudFile(text, r.c.id);
      mine.set(r.c, [...(mine.get(r.c) ?? []), f?.kind === 'ok' ? f.file.doc : emptyDoc()]);
    }
    s = await takeNewId(ctx, s, mine);
  }

  // 别的浏览器写的、变过的：先全部下载好
  const devices: NonNullable<CloudSyncState['devices']> = {};
  const problems: string[] = [];
  const others = listed.filter((r) => r.dev !== s.dev);
  const got = new Map<CloudCollection, { file: DriveFile; doc: CloudDoc | undefined }[]>();
  const blocked = new Set<CloudCollection>();
  await Promise.all(
    others
      .filter((r) => stranger || states.get(r.c.id)!.seen[r.file.id] !== r.file.ver)
      .map(async (r) => {
        const text = await read(r.file.id);
        if (text === undefined) return;
        const f = readCloudFile(text, r.c.id);
        if (f.kind === 'newer') {
          blocked.add(r.c);
          problems.push(`「${f.label || '另一个浏览器'}」里的 TubeMuse 比这里新，${r.c.label}的记录先不同步：把这个浏览器里的 TubeMuse 更新到最新版就好`);
          return;
        }
        if (f.kind === 'bad') problems.push(`云端有一份${r.c.label}的文件读不出来，跳过了它；其他浏览器的不受影响`);
        else if ((devices[r.dev]?.at ?? 0) <= f.file.at) devices[r.dev] = { label: f.file.label, at: f.file.at };
        if (!got.has(r.c)) got.set(r.c, []);
        got.get(r.c)!.push({ file: r.file, doc: f.kind === 'ok' ? f.file.doc : undefined });
      }),
  );

  await adoptPacks(ctx);
  for (const c of CLOUD_COLLECTIONS) {
    if (blocked.has(c)) continue;
    // 合并进本机
    const up = await withCloudKeys(ctx, c.keys, async () => {
      await check(ctx, s);
      const l = await load(ctx, c, s.dev);
      const before = docText(l.st.doc);
      // 先放回开头核对过的，再记这一趟下载的：次序反了，刚下载的版本会被旧的盖掉，以后每一趟都重下一遍
      const known = states.get(c.id)!;
      if (!stranger) {
        if (known.own) l.st.own = known.own;
        Object.assign(l.st.seen, known.seen);
      }
      for (const { file, doc } of got.get(c) ?? []) {
        if (doc) l.st.doc = mergeDocs(l.st.doc, doc);
        l.st.seen[file.id] = file.ver;
      }
      const merged = docText(l.st.doc) !== before;
      await save(ctx, c, l, l.dirty || merged || !!got.get(c)?.length);
      const text = docText(l.st.doc);
      return { st: l.st, text, hash: await sha256(text) };
    });
    // 学习包的内容另外存：先把内容补齐，再传说"有这一版"的目录
    if (c.id === 'study') {
      const got = await exchangePacks(ctx, drive, files, { refs: packRefs(up.st.doc), packs: up.st.packs ?? {}, alive: () => check(ctx, s) });
      problems.push(...got.problems);
      if (canonicalJson(got.packs) !== canonicalJson(up.st.packs ?? {})) await record(ctx, c, s, { packs: got.packs });
    }
    // 传自己的
    const own = listed.find((r) => r.c === c && r.file.id === up.st.own?.id);
    // 你在 Google 那边把应用数据删了：照本机的重新传一份。刚传完的可能还没列出来，等几分钟再算
    const lost = !!up.st.own && !own && ctx.now() - (up.st.upAt ?? 0) > CLOUD_SYNC.pullMinutes * 60_000;
    if (up.st.sent === up.hash && !lost) continue;
    if (!force && !lost && c.minIntervalMs && ctx.now() - (up.st.upAt ?? 0) < c.minIntervalMs) continue;
    if (!up.st.own && !Object.keys(up.st.doc.cells).length) continue;
    const nonce = crypto.randomUUID();
    const body: CloudFile = { app: APP, kind: 'cloud-sync', format: CLOUD_SYNC.formatVersion, collection: c.id, device: s.dev, label, nonce, at: ctx.now(), doc: up.st.doc };
    const json = JSON.stringify(body);
    if (new TextEncoder().encode(json).length > CLOUD_SYNC.maxFileBytes) {
      problems.push(`${c.label}的记录太多，超过了 Google Drive 一次能传的大小，这一类没有传上去`);
      continue;
    }
    await record(ctx, c, s, { pending: nonce });
    const file = (up.st.own && (await drive.update(up.st.own.id, json))) || (await drive.create(cloudFileName(c.id, s.dev), json));
    await record(ctx, c, s, { own: { id: file.id, ver: file.ver }, nonce, pending: undefined, sent: up.hash, upAt: ctx.now() });
  }
  // 目录传好了才清：别的浏览器先看到"不用了"，再看到内容没了
  const study = collectionOf('study')!;
  if (!blocked.has(study)) {
    const st = await cloudDocStore('study').read(ctx.kv);
    if (st.packs && st.sent === (await sha256(docText(st.doc)))) {
      const left = await sweepPacks(drive, files, st.packs, packRefs(st.doc));
      if (Object.keys(left).length !== Object.keys(st.packs).length) await record(ctx, study, s, { packs: left });
    }
  }
  return { s, problems, devices };
}

/** 目录里提到的各版学习包；两边各有一份、等你挑的时候，两份都算 */
const packRefs = (doc: CloudDoc): Set<string> => new Set(Object.values(doc.cells).flatMap((writes) => writes.map((w) => (w.v as { rev?: unknown } | null)?.rev).filter((rev): rev is string => typeof rev === 'string')));

/** 只改文档旁边的记号，不动内容 */
async function record(ctx: AppContext, c: CloudCollection, s: Session, patch: Partial<CloudDocState>): Promise<void> {
  await withCloudKeys(ctx, c.keys, async () => {
    await check(ctx, s);
    const store = cloudDocStore(c.id);
    await store.write(ctx.kv, { ...(await store.read(ctx.kv)), ...patch });
  });
}

/** 有另一个浏览器（复制出来的用户目录、还原的备份）也在用我的编号：换一个新编号，两边写的都留着 */
async function takeNewId(ctx: AppContext, s: Session, mine: ReadonlyMap<CloudCollection, CloudDoc[]>): Promise<Session> {
  const next: Session = { ...s, dev: newDev() };
  await withEverything(ctx, async () => {
    await check(ctx, s);
    const items: Record<string, unknown> = {};
    for (const c of CLOUD_COLLECTIONS) {
      const l = await load(ctx, c, s.dev);
      items[cloudDocStore(c.id).key] = { doc: rekeyDoc(l.st.doc, s.dev, next.dev, mine.get(c) ?? []), started: true, seen: {} } satisfies CloudDocState;
    }
    items[stores.cloudSync.key] = { ...(await stores.cloudSync.read(ctx.kv)), dev: next.dev };
    await ctx.kv.setAll(items);
  });
  return next;
}

// ── 一次同步 ──

const patchState = (ctx: AppContext, fn: (s: CloudSyncState) => CloudSyncState): Promise<CloudSyncState> => stores.cloudSync.update(ctx.kv, ctx.locker, fn);
const omitState = (s: CloudSyncState, ...keys: (keyof CloudSyncState)[]): CloudSyncState => {
  const next = { ...s };
  for (const k of keys) delete next[k];
  return next;
};

/**
 * 同步一次。auto：自动的（上次失败后还没到再试的时间就跳过）。
 * 失败不抛出：原因记在状态里给界面显示，本机的记录不受影响
 */
export async function runCloudSync(ctx: AppContext, opts: { auto?: boolean } = {}): Promise<void> {
  await ctx.locker.withLock('cloudSync:run', async () => {
    const st = await stores.cloudSync.read(ctx.kv);
    if (!st.enabled || (opts.auto && (st.nextAt ?? 0) > ctx.now())) return;
    await patchState(ctx, (s) => (s.enabled ? { ...s, runningAt: ctx.now(), dev: s.dev ?? newDev() } : s));
    try {
      const done = await once(ctx, !opts.auto).catch((e: unknown) => {
        // 令牌刚好失效：换一个新的，整趟重来一次（账号也重新核对）
        if (e instanceof DriveError && e.stale) return once(ctx, !opts.auto);
        throw e;
      });
      await patchState(ctx, (s) => {
        if (!s.enabled) return s;
        const next = omitState(s, 'runningAt', 'error', 'problems', 'fails', 'nextAt');
        if (!done) return next;
        return { ...next, lastOkAt: ctx.now(), devices: { ...s.devices, ...done.devices }, ...(done.problems.length ? { problems: [...new Set(done.problems)] } : {}) };
      });
    } catch (e) {
      if (e instanceof Stopped) {
        await patchState(ctx, (s) => omitState(s, 'runningAt'));
        return;
      }
      const err = toAppError(e);
      const fix = (e as { fix?: DriveError['fix'] }).fix ?? (err.kind === 'auth' ? 'connect' : undefined);
      await patchState(ctx, (s) => {
        if (!s.enabled) return omitState(s, 'runningAt');
        const fails = (s.fails ?? 0) + 1;
        const wait = CLOUD_SYNC.retryMinutes[Math.min(fails, CLOUD_SYNC.retryMinutes.length) - 1]!;
        return { ...omitState(s, 'runningAt'), fails, nextAt: ctx.now() + wait * 60_000, error: { at: ctx.now(), message: err.message, ...(err.hint ? { hint: err.hint } : {}), ...(fix ? { fix } : {}) } };
      });
    }
  });
}

/** 返回 undefined = 停在"换了账号，等你选" */
async function once(ctx: AppContext, force: boolean): Promise<Omit<Awaited<ReturnType<typeof pass>>, 's'> | undefined> {
  const token = await ctx.auth.getToken(false, { drive: true });
  const drive = googleDrive({ http: ctx.http, endpoints: ctx.endpoints, token });
  try {
    const who = await drive.about();
    const st = await patchState(ctx, (s) => {
      if (!s.enabled) return s;
      if (s.account && s.account.id !== who.id) return { ...s, other: who };
      return { ...omitState(s, 'other'), account: who };
    });
    if (!st.enabled) throw new Stopped();
    if (st.other) return undefined;
    return await pass(ctx, drive, { account: who.id, dev: st.dev! }, st.label ?? '', force);
  } catch (e) {
    if (e instanceof DriveError && e.stale) await ctx.auth.invalidate(token);
    throw e;
  }
}

// ── 你在界面上做的 ──

/** 开启：现有授权里有 Drive 这一项就直接用，没有才弹 Google 的授权窗口 */
export async function enableCloudSync(ctx: AppContext, label: string): Promise<void> {
  const ready = await ctx.auth.getToken(false, { drive: true }).then(
    () => true,
    (e: unknown) => {
      if (toAppError(e).kind === 'network') throw e;
      return false;
    },
  );
  if (!ready) {
    await connectYouTube(ctx, { drive: true });
    // 授权页上可以只勾一项：没勾 Drive 时说清楚，不当成开好了
    await ctx.auth.getToken(false, { drive: true });
  }
  await patchState(ctx, (s) => ({ ...omitState(s, 'error', 'fails', 'nextAt'), enabled: true, dev: s.dev ?? newDev(), label: s.label || label }));
  await runCloudSync(ctx);
}

/** 断开：不再同步。本机的记录、云端的那份都不动；也不吊销 Google 授权——吊销会把另一个浏览器的一起吊销 */
export async function disableCloudSync(ctx: AppContext): Promise<void> {
  await patchState(ctx, (s) => ({ ...omitState(s, 'other', 'error', 'problems', 'fails', 'nextAt', 'runningAt'), enabled: false }));
}

export async function renameBrowser(ctx: AppContext, label: string): Promise<void> {
  const name = label.replace(/\s+/g, ' ').trim().slice(0, 40);
  if (name) await patchState(ctx, (s) => ({ ...s, label: name }));
}

/** 换了 Google 账号，你选好了怎么办 */
export async function chooseAccount(ctx: AppContext, choice: 'separate' | 'merge', to: string): Promise<void> {
  await ctx.locker.withLock('cloudSync:run', () =>
    withEverything(ctx, async () => {
      const st = await stores.cloudSync.read(ctx.kv);
      if (!st.enabled || !st.account || st.other?.id !== to) throw new AppError('input', '现在连的已经不是刚才那个 Google 账号了', '看一下现在显示的账号再选');
      const docKeys = CLOUD_COLLECTIONS.map((c) => cloudDocStore(c.id).key);
      const all = await ctx.kv.getAll();
      const keys = [...CLOUD_KEYS.map((k) => stores[k].key), ...docKeys, ...Object.keys(all).filter(isPackKey)];
      const next: CloudSyncState = { ...omitState(st, 'other', 'lastOkAt', 'devices', 'problems', 'error', 'fails', 'nextAt'), account: st.other, dev: newDev() };
      if (choice === 'separate') {
        next.glossaryOwner = st.glossaryOwner ?? st.account.id;
        await cloudStashStore(st.account.id).write(ctx.kv, { account: st.account, at: ctx.now(), ...(st.dev ? { dev: st.dev } : {}), data: Object.fromEntries(keys.filter((k) => all[k] !== undefined).map((k) => [k, all[k]])) });
        const back = await cloudStashStore(st.other.id).read(ctx.kv);
        if (back?.dev) next.dev = back.dev;
        // 先放回、先收走，最后才改账号：中途被打断时还算前一个账号的，下次照它的文档补齐
        for (const k of keys) if (back?.data[k] === undefined) await ctx.kv.remove(k);
        await ctx.kv.setAll({ ...back?.data, [stores.cloudSync.key]: next });
        await ctx.kv.remove(cloudStashStore(st.other.id).key);
      } else {
        for (const k of docKeys) await ctx.kv.remove(k);
        await ctx.kv.set(stores.cloudSync.key, next);
      }
      await ctx.kv.remove(stores.cloudNotes.key);
    }),
  );
  await runCloudSync(ctx);
}

/** 两边改得不一样的一条，你挑了一份 */
export async function settle(ctx: AppContext, collection: string, key: string, side: string): Promise<void> {
  const c = collectionOf(collection);
  const st = await stores.cloudSync.read(ctx.kv);
  if (!c || !st.enabled || !st.account || !st.dev) throw new AppError('input', '同步没有开着，先不改');
  const s: Session = { account: st.account.id, dev: st.dev };
  const found = await withCloudKeys(ctx, c.keys, async () => {
    await check(ctx, s);
    const l = await load(ctx, c, s.dev);
    const ok = settleClash(l.st.doc, key, side, s.dev, ctx.now());
    await save(ctx, c, l, true);
    return ok;
  });
  if (!found) throw new AppError('input', '这一条刚刚又变了', '看一下现在的内容再挑');
  await runCloudSync(ctx);
}

/** 打开侧边栏、设置页时要不要看一眼云端 */
export function dueOnOpen(s: CloudSyncState, now: number): boolean {
  return s.enabled && !s.other && now - (s.lastOkAt ?? 0) >= CLOUD_SYNC.openPullMs;
}

export function toCloudReply(e: unknown): CloudReply {
  const err = toAppError(e);
  return { ok: false, error: { kind: err.kind, message: err.message, ...(err.hint ? { hint: err.hint } : {}) } };
}

/** 后台收到界面的一条。msg 来自扩展自己的页面，仍逐项认一遍 */
export async function handleCloudOp(ctx: AppContext, msg: unknown, label: string): Promise<CloudReply> {
  const m = (msg ?? {}) as Record<string, unknown>;
  try {
    if (m.op === 'enable') await enableCloudSync(ctx, label);
    else if (m.op === 'disable') await disableCloudSync(ctx);
    else if (m.op === 'sync') await runCloudSync(ctx);
    else if (m.op === 'open') {
      if (dueOnOpen(await stores.cloudSync.read(ctx.kv), ctx.now())) await runCloudSync(ctx, { auto: true });
    } else if (m.op === 'rename') await renameBrowser(ctx, String(m.label ?? ''));
    else if (m.op === 'account' && (m.choice === 'separate' || m.choice === 'merge')) await chooseAccount(ctx, m.choice, String(m.to ?? ''));
    else if (m.op === 'settle') await settle(ctx, String(m.collection), String(m.key), String(m.side));
    else throw new AppError('input', '不认识的操作');
    return { ok: true };
  } catch (e) {
    return toCloudReply(e);
  }
}

/** 界面 → 后台 */
export async function sendCloudOp(op: CloudOp): Promise<void> {
  const r = (await chrome.runtime.sendMessage({ type: CLOUD_MESSAGE, ...op })) as CloudReply | undefined;
  if (r?.ok) return;
  if (!r) throw new AppError('internal', '后台没有响应', '在扩展管理页重新加载 TubeMuse 后再试');
  throw new AppError(r.error.kind, r.error.message, r.error.hint);
}

/** 正在同步的标记最多信这么久：后台中途被关掉时它不会自己清 */
const RUNNING_MAX_MS = 180_000;
/** 是不是正在同步：设置页第 26 节和侧边栏顶上的按钮用同一个判断 */
export const isCloudRunning = (s: CloudSyncState): boolean => s.runningAt !== undefined && Date.now() - s.runningAt < RUNNING_MAX_MS;

/** 侧边栏要不要提醒你：只在需要你动手时 */
export function cloudNeedsYou(s: CloudSyncState): { message: string; hint?: string } | undefined {
  if (!s.enabled) return undefined;
  if (s.other) return { message: '跨浏览器同步停下了：现在授权的是另一个 Google 账号', hint: '到设置页「26. 跨浏览器同步」选怎么办。选好之前什么都不会传' };
  if (s.error?.fix) return { message: `跨浏览器同步没有成功：${s.error.message}`, ...(s.error.hint ? { hint: s.error.hint } : {}) };
  return undefined;
}
