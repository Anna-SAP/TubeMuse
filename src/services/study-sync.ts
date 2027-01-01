// 学习包的内容怎么跟着跨浏览器同步走（2027-01-02 新增，用户要求，见 DECISIONS §165）。
//
// 一个学习包有两三百 KB，几十个放不进"每类一个文件"（一次最多传约 5 MB），也不该改一个就全部重传。所以分两半：
//   - 哪些视频有、是哪一版：目录（studyIndex），和别的记录一样记进同步文档、照老规矩合并和删除（core/cloud-records.ts 的 study）
//   - 内容：一版一个文件，文件名里带版本（内容的摘要），写好就不再改。谁传的都一样，没有谁盖掉谁
// 只同步做完的。没做完的里面带着字幕原词和进度，只在生成它的那个浏览器里。

import { CLOUD_SYNC } from '../config/defaults';
import { sha256 } from '../core/digest';
import { finishedPack, packTerms, readPack, type StudyDone, type StudyIndex, type StudyPack } from '../core/study';
import { canonicalJson } from '../core/text';
import type { AppContext } from './context';
import type { Drive, DriveFile } from './drive';
import { STUDY_PACK, stores, studyPackStore } from './repo';

const FORMAT = 1;

export const studyRun = (videoId: string): string => `run:study:${videoId}`;

/** 一份做完的学习包是哪一版：内容的摘要。下载来的也凭它核对是不是完整的那一份 */
export const packRev = async (pack: StudyPack): Promise<string> => (await sha256(canonicalJson(pack))).slice(0, 32);

/** 做完的一份 → 目录里怎么记 */
export const doneEntry = async (pack: StudyPack): Promise<StudyDone> => ({
  rev: await packRev(pack),
  title: pack.title,
  channel: pack.channel,
  createdAt: pack.createdAt,
  model: pack.model,
  terms: packTerms(pack).length,
});

const editIndex = (ctx: AppContext, fn: (m: StudyIndex) => StudyIndex): Promise<StudyIndex> => stores.studyIndex.update(ctx.kv, ctx.locker, fn);

/** 目录里还没记版本、其实已经做完的（0.1.0.148 生成的，或者做完那一刻被关掉了）：补上，这一次就能同步 */
export async function adoptPacks(ctx: AppContext): Promise<void> {
  for (const [id, e] of Object.entries(await stores.studyIndex.read(ctx.kv))) {
    if (e.rev || e.gone) continue;
    const pack = finishedPack(await studyPackStore(id).read(ctx.kv));
    if (!pack) continue;
    const done = await doneEntry(pack);
    await editIndex(ctx, (m) => (m[id] && !m[id].rev && !m[id].gone ? { ...m, [id]: { at: m[id].at, ...done, here: done.rev } } : m));
  }
}

// ── 云端的文件 ──

export const packFileName = (videoId: string, rev: string): string => `${CLOUD_SYNC.packPrefix}${videoId}.${rev}.json`;

function parseName(name: string): { videoId: string; rev: string } | undefined {
  const m = name.startsWith(CLOUD_SYNC.packPrefix) && /^([\w-]{1,32})\.([0-9a-f]{32})\.json$/.exec(name.slice(CLOUD_SYNC.packPrefix.length));
  return m ? { videoId: m[1]!, rev: m[2]! } : undefined;
}

/** 下载来的一份。摘要对不上（没传完整、被改过）或者不是做完的，不要 */
export async function readPackFile(text: string, videoId: string, rev: string): Promise<StudyPack | 'newer' | undefined> {
  let raw: { app?: unknown; kind?: unknown; format?: unknown; pack?: unknown } | null;
  try {
    raw = JSON.parse(text) as typeof raw;
  } catch {
    return undefined;
  }
  if (raw?.app !== 'TubeMuse' || raw.kind !== 'study-pack' || typeof raw.format !== 'number') return undefined;
  if (raw.format > FORMAT) return 'newer';
  const pack = readPack(raw.pack, videoId);
  return pack && (await packRev(pack)) === rev && finishedPack(pack) ? pack : undefined;
}

export interface Exchange {
  /** 同步文档里提到的各版（并列着等你挑的也算）：它们的内容要留在云端 */
  refs: ReadonlySet<string>;
  /** 已知在云端的各版 → 什么时候知道的 */
  packs: Record<string, number>;
  /** 还是不是刚才那个账号、同步还开着没有；不是就抛出，这一趟停下 */
  alive: () => Promise<void>;
}

/**
 * 合并完目录以后，把内容补齐：本机有、云端没有的传上去；目录里有、本机没有的下载；别处删了的收走。
 * 每一步都只看"现在缺什么"，中途断了下一次接着补
 */
export async function exchangePacks(ctx: AppContext, drive: Drive, files: readonly DriveFile[], x: Exchange): Promise<{ packs: Record<string, number>; problems: string[] }> {
  const problems: string[] = [];
  const cloud = new Map<string, string>();
  for (const f of files) {
    const n = parseName(f.name);
    if (n) cloud.set(n.rev, f.id);
  }
  const packs = Object.fromEntries(Object.entries(x.packs).filter(([rev, at]) => cloud.has(rev) || fresh(ctx, at)));
  for (const rev of cloud.keys()) if (x.refs.has(rev)) packs[rev] ??= ctx.now();

  // 先传：两边各生成过一份时，本机这一份传好了才会被换下来
  for (const [id, e] of Object.entries(await stores.studyIndex.read(ctx.kv))) {
    if (!e.here || !x.refs.has(e.here) || packs[e.here]) continue;
    const pack = finishedPack(await studyPackStore(id).read(ctx.kv));
    if (!pack || (await packRev(pack)) !== e.here) {
      // 目录说有、其实没有（或者不是这一版）：记号去掉，下面会去下载
      await editIndex(ctx, (m) => (m[id]?.here === e.here ? { ...m, [id]: omitHere(m[id]!) } : m));
      continue;
    }
    const json = JSON.stringify({ app: 'TubeMuse', kind: 'study-pack', format: FORMAT, pack });
    if (new TextEncoder().encode(json).length > CLOUD_SYNC.maxFileBytes) {
      problems.push(`《${pack.title}》的学习包太大，超过了 Google Drive 一次能传的大小，只留在这个浏览器里`);
      continue;
    }
    await x.alive();
    await drive.create(packFileName(id, e.here), json);
    packs[e.here] = ctx.now();
  }

  const now = Object.entries(await stores.studyIndex.read(ctx.kv));
  for (const [id, e] of now) if (e.gone) await takeAway(ctx, id, x.alive);

  const queue = now.filter(([, e]) => e.rev && !e.gone && e.here !== e.rev && !(e.here && x.refs.has(e.here) && !packs[e.here]));
  const worker = async (): Promise<void> => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [id, e] = next;
      const rev = e.rev!;
      const file = cloud.get(rev);
      const text = file ? await drive.read(file) : undefined;
      const pack = text ? await readPackFile(text, id, rev) : undefined;
      if (pack === 'newer') problems.push(`《${e.title}》的学习包是更新的 TubeMuse 做的：把这个浏览器里的 TubeMuse 更新到最新版就能看`);
      else if (!pack && text) problems.push(`《${e.title}》的学习包在云端的那份读不出来，没有采用；要的话在生成它的那个浏览器里重新生成一次`);
      else if (!pack) problems.push(`《${e.title}》的学习包还没传完整：在生成它的那个浏览器里点一下"立即同步"，再回来同步`);
      else await put(ctx, id, rev, pack, x.alive);
    }
  };
  await Promise.all(Array.from({ length: CLOUD_SYNC.packConcurrency }, worker));
  return { packs, problems };
}

/** 刚传完的可能还没列出来 */
const fresh = (ctx: AppContext, at: number): boolean => ctx.now() - at < CLOUD_SYNC.pullMinutes * 60_000;
const omitHere = ({ here: _here, ...e }: StudyIndex[string]): StudyIndex[string] => e;

/** 下载好的放进本机。这个视频正在生成就先不动，下一次同步再放 */
async function put(ctx: AppContext, id: string, rev: string, pack: StudyPack, alive: () => Promise<void>): Promise<void> {
  const store = studyPackStore(id);
  await ctx.locker.tryLock(studyRun(id), async () => {
    await alive();
    if ((await stores.studyIndex.read(ctx.kv))[id]?.rev !== rev) return;
    const mine = await store.read(ctx.kv);
    // 你在这里重新生成到一半：那一半留着，"换回上一份"换成同步来的这一份。从没做完过的，直接换成做完的
    const again = mine?.prev && finishedPack({ ...mine, prev: undefined } as StudyPack) === undefined;
    await store.write(ctx.kv, again ? { ...mine, prev: pack } : pack);
    await editIndex(ctx, (m) => (m[id] ? { ...m, [id]: { ...m[id], here: rev } } : m));
  });
}

/** 别处删了的：收走本机的内容。正重新生成到一半的那一半是你在这里做的，留着 */
async function takeAway(ctx: AppContext, id: string, alive: () => Promise<void>): Promise<void> {
  const store = studyPackStore(id);
  await ctx.locker.tryLock(studyRun(id), async () => {
    await alive();
    if (!(await stores.studyIndex.read(ctx.kv))[id]?.gone) return;
    const { prev, ...mine } = (await store.read(ctx.kv)) ?? {};
    const half = !!(mine as Partial<StudyPack>).chunks && finishedPack(mine as StudyPack) === undefined;
    if (!half) await ctx.kv.remove(store.key);
    else if (prev) await store.write(ctx.kv, mine as StudyPack);
    await editIndex(ctx, ({ [id]: e, ...rest }) => (half && e ? { ...rest, [id]: { at: e.at } } : rest));
  });
}

/**
 * 云端不再有人用的内容（删掉的、被重新生成的换下来的）删掉。只删自己见过它被提到、现在合并后没有了的：
 * 没见过的可能是别的浏览器刚传上来、目录还没跟上。删不成不要紧，下次再删
 */
export async function sweepPacks(drive: Drive, files: readonly DriveFile[], packs: Record<string, number>, refs: ReadonlySet<string>): Promise<Record<string, number>> {
  const left = { ...packs };
  for (const f of files) {
    const rev = parseName(f.name)?.rev;
    if (!rev || refs.has(rev) || packs[rev] === undefined) continue;
    const ok = await drive.remove(f.id).then(
      () => true,
      () => false,
    );
    if (ok) delete left[rev];
  }
  return left;
}

/** 存储里全部学习包的键（换账号时跟着目录一起收走） */
export const isPackKey = (key: string): boolean => key.startsWith(STUDY_PACK);
