// 跨浏览器同步的内容（DECISIONS §146；2026-12-30 加了「文章」的收藏，§158；2027-01-02 加了学习包，§165）：十类记录各自怎么拆成一条条、怎么合、怎么变回本机存储里的样子。纯逻辑。
//
// 本机存储不认识同步：各页照旧读写自己的那几个键。同步时拿现在的内容和上次合并完的样子比（capture），多了的是新加，变了的是改过，
// 少了的是删了，记进 core/cloud-merge.ts 的文档；和别的浏览器的文档合并后，再变回本机存储的样子（project）。
//
// 不在这里的就不同步：Key、令牌、设置、观看记录、Muse、缓存（豆瓣评论、节目最近几集、博主最新笔记）、字幕与转写（快照里的字幕文字也去掉）、
// 账本、收听会话的去重记号、没做完的学习包、「文章」页没收藏的评分和译名、总体结论、收藏里的邮件摘要。每一类只挑写明的几项，不是整个键搬上去再删。

import { CLOUD_SYNC, DEFAULT_FACTOR_WEIGHTS, DOUBAN, LEARNING, STORAGE_LIMITS, STUDY, XYZ, XYZ_FOLLOW } from '../config/defaults';
import { sanitizeBiliState, type BiliState } from './bili';
import { dropCell, writeCell, type CloudDoc, type CloudWrite } from './cloud-merge';
import { cleanText, tagKey } from './collection';
import { sanitizeEmailState, type EmailState } from './email';
import { combineQqSong, combineXhsNote, fillMissing } from './favorites-file';
import { normalizeWeights } from './learning';
import { sanitizeQqMusicState, type QqMusicState, type QqSavedSong } from './qqmusic';
import { sanitizeSunoState, type SunoState } from './suno';
import { canonicalJson } from './text';
import type { Adjustment, ChannelPref, DoubanState, DoubanSubject, FactorKey, RankingModel, RatingRecord, SearchSession, UnderstandingCorrection } from './types';
import { mergeIntervals } from './watch';
import { sanitizeStudyIndex, type StudyEntry, type StudyIndex } from './study';
import { newer, sanitizeXGlossary, type XGlossaryState, type XTermRecord } from './x-glossary';
import { sanitizeXhsState, type XhsSavedNote, type XhsState } from './xhs';
import { sanitizeXyzSaved, type XyzListen, type XyzSaved, type XyzSnapshotRecord } from './xyz';
import { sanitizeXyzFollows, type XyzFollow, type XyzFollowState } from './xyz-follow';

/** 参与同步的存储键 → 它在本机的类型（键名和 services/repo.ts 里的 Store 一样） */
export interface CloudStates {
  ratings: Record<string, RatingRecord>;
  adjustments: Adjustment[];
  corrections: UnderstandingCorrection[];
  rankingModel: RankingModel;
  searchSessions: SearchSession[];
  douban: DoubanState;
  xhs: XhsState;
  bili: BiliState;
  xyzSaved: XyzSaved;
  xyzFollows: XyzFollowState;
  xyzSnapshots: XyzSnapshotRecord[];
  xyzListens: Record<string, XyzListen>;
  suno: SunoState;
  qqMusic: QqMusicState;
  emailSaved: EmailState;
  xGlossary: XGlossaryState;
  studyIndex: StudyIndex;
}
export type CloudKey = keyof CloudStates;
export type CloudParts = Partial<CloudStates>;

/** 每一类在 Drive 里一个文件：改了哪一类只传哪一类 */
export type CloudCollectionId = 'find' | 'sessions' | 'douban' | 'xhs' | 'bili' | 'xyz' | 'listens' | 'suno' | 'qq' | 'articles' | 'glossary' | 'study';

type Rec = Record<string, unknown>;
/** 摊平了的内容：键 → 一条记录 */
type Flat = Map<string, unknown>;

/** 一种记录：怎么合、怎么比、少了算什么 */
interface Kind {
  /** 界面上的叫法 */
  label: string;
  /** 本机的时间：首次开启时的写入按它算先后，有上限的按它留新的 */
  time(v: Rec): number;
  /** 两边同时写过的几份 → 用哪一份（新的在前）。收藏的信息拼起来，不挑 */
  pick?(values: Rec[]): Rec;
  /** 两边改得不一样、要请你挑（没有这一项 = 不会有要你挑的） */
  clash?(a: Rec, b: Rec): boolean;
  /** 标签各自是一格：两边各加各的都留得下 */
  tagged?: true;
  /** 本机少了它：delete = 你删了；drop = 换掉或挤掉了，不留记号；keep = 没有删除这回事，补回来 */
  gone: 'delete' | 'drop' | 'keep';
  /** 最多留几条（按 time 留新的） */
  max?: number;
  /** 各浏览器各记各的、加起来才是总数（收听时长、评分学到的偏好） */
  sum?: {
    join(shares: Rec[], base: Rec): Rec;
    /** 总数里我这一份 = 总数减去别人的 */
    split(total: Rec, others: Rec[]): Rec;
    same(a: Rec, b: Rec): boolean;
  };
  /** 一条怎么称呼（要你挑的时候显示） */
  title(v: Rec): string;
  /** 两份差在哪（要你挑的时候显示） */
  brief(v: Rec): string;
}

const SEP = '\n';
const kindOf = (key: string): string => key.slice(0, key.indexOf('/'));
/** 从属的一格（一个标签、一个浏览器的那一份）：主记录的键 + 换行 + 名字。主记录的键里没有换行 */
const childKey = (key: string, name: string): string => `${key}${SEP}${name}`;
const isChild = (key: string): boolean => key.includes(SEP);

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const same = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b);
const round = (n: number, step: number): number => Math.round(n * step) / step;
const omit = (v: object, ...keys: string[]): Rec => Object.fromEntries(Object.entries(v).filter(([k, x]) => x !== undefined && !keys.includes(k)));
const names = (v: Rec): string => list(v.tags).map(str).join('、');
const total = (shares: Rec[], field: string): number => shares.reduce((n, s) => n + num(s[field]), 0);

/** 收藏：信息取两边的（新的为准、缺的补上），收藏时间取最早的 */
const favorite = (label: string, combine: (a: Rec, b: Rec) => Rec = (a, b) => fillMissing(a, b, ['tags'])): Kind => ({
  label,
  time: (v) => num(v.savedAt),
  pick: (values) => values.reduce((a, b) => ({ ...combine(a, b), savedAt: Math.min(num(a.savedAt), num(b.savedAt)) })),
  tagged: true,
  gone: 'delete',
  title: (v) => str(v.title) || str(v.name) || '（无标题）',
  brief: (v) => (names(v) ? `标签：${names(v)}` : '没有标签'),
});

const FACTORS = Object.keys(DEFAULT_FACTOR_WEIGHTS) as FactorKey[];

const KINDS: Record<string, Kind> = {
  // ── 找片 ──
  rating: {
    label: '评分',
    time: (v) => num(v.at),
    clash: (a, b) => a.rating !== b.rating || a.attribution !== b.attribution || str(a.note) !== str(b.note),
    gone: 'keep',
    title: (v) => str((v.video as Rec | undefined)?.title) || str(v.videoId),
    brief: (v) => `${num(v.rating)} 分${str(v.note) ? `，备注：${str(v.note)}` : ''}`,
  },
  adjust: {
    label: '改进记录',
    time: (v) => num(v.at),
    // 撤销过一次就是撤销了
    pick: (values) => ({ ...values[0]!, reverted: values.some((v) => v.reverted === true) }),
    gone: 'keep',
    max: LEARNING.maxAdjustmentsKept,
    title: (v) => str((v.trigger as Rec | undefined)?.title),
    brief: () => '',
  },
  correct: {
    label: '理解纠正',
    time: (v) => num(v.at),
    clash: (a, b) => a.active !== b.active || str(a.note) !== str(b.note),
    gone: 'delete',
    title: (v) => str(v.utterance),
    brief: (v) => (v.active === false ? '停用' : '启用'),
  },
  weights: {
    label: '排序权重',
    time: () => 0,
    gone: 'keep',
    sum: {
      join: (shares) => normalizeWeights(Object.fromEntries(FACTORS.map((f) => [f, DEFAULT_FACTOR_WEIGHTS[f] + total(shares, f)])) as Record<FactorKey, number>),
      split: (all, others) => Object.fromEntries(FACTORS.map((f) => [f, round(num(all[f]) - DEFAULT_FACTOR_WEIGHTS[f] - total(others, f), 1e6)])),
      // 权重存三位小数、加起来凑成 1：差在末位的是取整，不是改过
      same: (a, b) => FACTORS.every((f) => Math.abs(num(a[f]) - num(b[f])) < 0.0025),
    },
    title: () => '',
    brief: () => '',
  },
  channel: {
    label: '频道偏好',
    time: () => 0,
    gone: 'keep',
    sum: {
      join: (shares, base) => ({ title: str(base.title), value: round(Math.min(1, Math.max(-1, total(shares, 'value'))), 1000), ratings: Math.max(0, total(shares, 'ratings')) }),
      split: (all, others) => ({ value: round(num(all.value) - total(others, 'value'), 1000), ratings: num(all.ratings) - total(others, 'ratings') }),
      same: (a, b) => Math.abs(num(a.value) - num(b.value)) < 0.0005 && a.ratings === b.ratings,
    },
    title: (v) => str(v.title),
    brief: () => '',
  },
  session: {
    label: '找片结果',
    time: (v) => num(v.createdAt),
    gone: 'drop',
    max: STORAGE_LIMITS.searchSessionsKept,
    title: (v) => str(v.utterance),
    brief: () => '',
  },
  // ── 豆瓣、小红书、B 站、Suno、QQ 音乐 ──
  subject: {
    label: '豆瓣条目',
    time: (v) => num(v.addedAt),
    pick: (values) => values.reduce((a, b) => ({ ...a, title: str(a.title) || str(b.title), addedAt: earliestAdded(a.addedAt, b.addedAt) })),
    gone: 'delete',
    title: (v) => str(v.title) || `条目 ${str(v.id)}`,
    brief: () => '还订阅着',
  },
  note: favorite('小红书笔记', (a, b) => combineXhsNote(a as unknown as XhsSavedNote, b as unknown as XhsSavedNote) as unknown as Rec),
  user: favorite('小红书博主'),
  video: favorite('B 站视频'),
  song: favorite('Suno 的歌'),
  qq: favorite('QQ 音乐的歌', (a, b) => combineQqSong({ ...a, singers: list(a.singers) } as unknown as QqSavedSong, { ...b, singers: list(b.singers) } as unknown as QqSavedSong) as unknown as Rec),
  // ── 文章（邮件里的和 Hacker News 上的）── 分数和理由是一次评出来的：一起用一边的，不拿这边的分配那边的理由
  article: favorite('文章', (a, b) => fillMissing(a, b, ['tags', ...(a.score === undefined ? [] : ['reason'])])),
  // ── 小宇宙 ──
  episode: favorite('小宇宙单集'),
  podcast: favorite('小宇宙节目'),
  follow: {
    label: '关注的节目',
    time: (v) => num(v.addedAt),
    pick: (values) => values.reduce((a, b) => ({ ...a, name: str(a.name) || str(b.name), addedAt: earliestAdded(a.addedAt, b.addedAt) })),
    clash: (a, b) => !!str(a.name) && !!str(b.name) && a.name !== b.name,
    gone: 'delete',
    title: (v) => str(v.name) || str(v.pid),
    brief: (v) => (str(v.name) ? `叫「${str(v.name)}」` : '没有起名'),
  },
  snap: {
    label: '片段快照',
    time: (v) => num(v.createdAt),
    gone: 'drop',
    max: XYZ.snapshotLogMax,
    title: (v) => str(v.title),
    brief: () => '',
  },
  listen: {
    label: '收听记录',
    time: (v) => num(v.lastAt),
    gone: 'delete',
    max: XYZ.maxListens,
    sum: {
      join: (shares, base) => {
        const last = shares.reduce((a, b) => (num(b.lastAt) > num(a.lastAt) ? b : a), shares[0] ?? {});
        const days: Record<string, number> = {};
        for (const s of shares) for (const [day, sec] of Object.entries(isRec(s.days) ? s.days : {})) days[day] = round((days[day] ?? 0) + num(sec), 100);
        return {
          ...base,
          duration: Math.max(0, ...shares.map((s) => num(s.duration))),
          intervals: mergeIntervals(shares.flatMap((s) => list(s.intervals)).filter((i): i is [number, number] => Array.isArray(i) && i.length === 2 && i.every((x) => typeof x === 'number')).map(([a, b]) => [a, b])).slice(0, 500),
          playSec: round(total(shares, 'playSec'), 100),
          days,
          firstAt: shares.length ? Math.min(...shares.map((s) => num(s.firstAt) || Infinity).filter(Number.isFinite), num(last.lastAt)) : 0,
          lastAt: num(last.lastAt),
          lastPos: num(last.lastPos),
        };
      },
      split: (all, others) => ({
        ...omit(all, 'eid', 'title', 'podcastTitle', 'pid', 'cover'),
        playSec: Math.max(0, round(num(all.playSec) - total(others, 'playSec'), 100)),
        days: Object.fromEntries(
          Object.entries(isRec(all.days) ? all.days : {})
            .map(([day, sec]): [string, number] => [day, round(num(sec) - total(others.map((o) => (isRec(o.days) ? o.days : {})), day), 100)])
            .filter(([, sec]) => sec > 0),
        ),
      }),
      same: (a, b) => same(a, b),
    },
    title: (v) => str(v.title),
    brief: () => '',
  },
  // ── 术语表 ── 删除是表里的记号（state: gone），先后按它自己的 at，和浏览器同步存储那条路同一套规矩（DECISIONS §135、§145）
  term: {
    label: '术语',
    time: (v) => num(v.at),
    pick: (values) => values.reduce((a, b) => newer(a as unknown as XTermRecord, b as unknown as XTermRecord) as unknown as Rec),
    clash: (a, b) => a.state !== b.state || str(a.target) !== str(b.target),
    gone: 'drop',
    title: (v) => str(v.source),
    brief: (v) => (v.state === 'set' ? `译成「${str(v.target)}」` : v.state === 'gone' ? '删了' : '用预置的译法'),
  },
  // ── 学习包 ── 记录里只有"做完的是哪一版"，内容另存一个文件（services/study-sync.ts）。两边各生成过一份的，先用后生成的，另一份列出来给你挑
  pack: {
    label: '学习包',
    time: (v) => num(v.createdAt),
    clash: (a, b) => a.rev !== b.rev,
    gone: 'delete',
    max: STUDY.maxKept,
    title: (v) => str(v.title) || '（无标题）',
    brief: (v) => `${formatWhen(num(v.createdAt))} 用 ${str(v.model)} 生成的，${num(v.terms)} 个词`,
  },
};

const formatWhen = (t: number): string => new Date(t).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** 0 = 预置的、没有加入时间 */
function earliestAdded(a: unknown, b: unknown): number {
  const known = [num(a), num(b)].filter((t) => t > 0);
  return known.length ? Math.min(...known) : 0;
}

// ── 文档 → 现在的内容 ──

/** 并列的几份里还活着的（新的在前）。有一份是"删了"就是删了：已经删掉的不会被另一边复活 */
function live(writes: CloudWrite[] | undefined): Rec[] | undefined {
  if (!writes?.length || writes.some((w) => w.v === null)) return undefined;
  const values = writes.map((w) => w.v).filter(isRec);
  return values.length ? values : undefined;
}
const chosen = (kind: Kind, values: Rec[]): Rec => (values.length > 1 && kind.pick ? kind.pick(values) : values[0]!);

/** 一份文档里，各主记录名下的从属格（名字 → 键） */
function childrenOf(doc: CloudDoc): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  for (const key of Object.keys(doc.cells)) {
    const i = key.indexOf(SEP);
    if (i < 0) continue;
    const parent = key.slice(0, i);
    if (!out.has(parent)) out.set(parent, new Map());
    out.get(parent)!.set(key.slice(i + 1), key);
  }
  return out;
}

function flatten(doc: CloudDoc, presets: Flat): Flat {
  const out: Flat = new Map(presets);
  const children = childrenOf(doc);
  for (const [key, writes] of Object.entries(doc.cells)) {
    const kind = KINDS[kindOf(key)];
    if (!kind || isChild(key)) continue;
    const values = live(writes);
    if (!values) {
      out.delete(key);
      continue;
    }
    const v = chosen(kind, values);
    const mine = [...(children.get(key) ?? [])].map(([name, k]) => [name, live(doc.cells[k])?.[0]] as const).filter((c): c is readonly [string, Rec] => !!c[1]);
    if (kind.sum) out.set(key, kind.sum.join(mine.map(([, s]) => s), v));
    else if (kind.tagged) {
      const have = new Map(mine.map(([name, t]) => [name, str(t.tag)]));
      const first = list(v.tags).map(str).filter((t) => have.has(tagKey(t)));
      const rest = [...have].filter(([k]) => !first.some((t) => tagKey(t) === k)).sort(([a], [b]) => (a < b ? -1 : 1));
      out.set(key, { ...v, tags: [...first, ...rest.map(([, t]) => t)] });
    } else out.set(key, v);
  }
  return out;
}

/** 超过上限的只留新的。各浏览器算出来一样，所以直接去掉、不留记号 */
function prune(doc: CloudDoc): boolean {
  const flat = flatten(doc, new Map());
  const groups = new Map<string, [string, number][]>();
  for (const [key, v] of flat) {
    const kind = KINDS[kindOf(key)]!;
    if (kind.max === undefined) continue;
    const name = kindOf(key);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push([key, kind.time(v as Rec)]);
  }
  const drop = new Set<string>();
  for (const [name, all] of groups) for (const [key] of all.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(KINDS[name]!.max)) drop.add(key);
  if (!drop.size) return false;
  for (const key of Object.keys(doc.cells)) if (drop.has(isChild(key) ? key.slice(0, key.indexOf(SEP)) : key)) dropCell(doc, key);
  return true;
}

// ── 各类：本机存储 ↔ 一条条记录 ──

export interface CloudCollection {
  id: CloudCollectionId;
  /** 界面上属于哪一类（Anna 列的十类） */
  label: string;
  keys: readonly CloudKey[];
  /** 本机存储 → 一条条记录（只挑要同步的几项） */
  extract(parts: CloudParts): Flat;
  /** 一条条记录 → 本机存储（过存储读取时用的同一套校验） */
  build(flat: Flat): CloudParts;
  /** 把只在本机的那些（缓存、字幕文字、当前选中的…）放回去，次序尽量照原来的 */
  localize(next: CloudParts, prev: CloudParts): CloudParts;
  /** 没动过的预置条目：文档里不写，也就不会把另一边删掉的又带回来 */
  presets?: () => Flat;
  /** 自动记下来的（收听记录）一直在变：隔这么久才传一次 */
  minIntervalMs?: number;
}

const flatRecord = (kind: string, record: Record<string, object> | undefined, ...without: string[]): [string, Rec][] => Object.entries(record ?? {}).map(([id, v]) => [`${kind}/${id}`, omit(v, ...without)]);
const flatList = <T extends object>(kind: string, items: readonly T[] | undefined, id: (v: T) => string, ...without: string[]): [string, Rec][] => (items ?? []).map((v) => [`${kind}/${id(v)}`, omit(v, ...without)]);
const of = <T>(flat: Flat, kind: string): [string, T][] => [...flat].filter(([key]) => kindOf(key) === kind).map(([key, v]) => [key.slice(kind.length + 1), v as T]);
const asRecord = <T>(flat: Flat, kind: string): Record<string, T> => Object.fromEntries(of<T>(flat, kind));
const newest = <T>(items: [string, T][], time: (v: T) => number): T[] => items.sort((a, b) => time(b[1]) - time(a[1]) || (a[0] < b[0] ? -1 : 1)).map(([, v]) => v);
/** 有次序的名单：原来就有的次序不动，新来的接在后面 */
const keepOrder = <T>(next: T[], prev: readonly T[] | undefined, id: (v: T) => string): T[] => {
  const at = new Map((prev ?? []).map((v, i) => [id(v), i]));
  return next.map((v, i) => [v, at.get(id(v)) ?? at.size + i] as const).sort((a, b) => a[1] - b[1]).map(([v]) => v);
};
/** 校验用的"现在"：别的浏览器的钟可能快一点，只拿来挡离谱的时间 */
const soon = (): number => Date.now() + 86_400_000;

/** 收藏一类的（一个键、几种记录、都打标签） */
function favorites<K extends 'xhs' | 'bili' | 'suno' | 'qqMusic' | 'emailSaved'>(id: CloudCollectionId, label: string, key: K, kinds: Record<string, string>, fix: (raw: unknown) => CloudStates[K], without: string[] = []): CloudCollection {
  return {
    id,
    label,
    keys: [key],
    extract: (p) => new Map(Object.entries(kinds).flatMap(([kind, field]) => flatRecord(kind, (p[key] as unknown as Record<string, Record<string, object>> | undefined)?.[field], ...without))),
    build: (flat) => ({ [key]: fix(Object.fromEntries(Object.entries(kinds).map(([kind, field]) => [field, asRecord(flat, kind)]))) }) as CloudParts,
    localize: (next) => next,
  };
}

const articles = favorites('articles', '文章', 'emailSaved', { article: 'articles' }, sanitizeEmailState, ['excerpt']);
const xhs = favorites('xhs', '小红书', 'xhs', { note: 'notes', user: 'users' }, (raw) => sanitizeXhsState(raw, soon()), ['latest']);

export const CLOUD_COLLECTIONS: readonly CloudCollection[] = [
  {
    id: 'find',
    label: '找片',
    keys: ['ratings', 'adjustments', 'corrections', 'rankingModel'],
    extract: (p) =>
      new Map<string, unknown>([
        ...flatRecord('rating', p.ratings),
        ...flatList('adjust', p.adjustments, (a) => a.id),
        ...flatList('correct', p.corrections, (c) => c.id),
        ...(p.rankingModel ? [['weights/all', { ...p.rankingModel.weights }] as [string, Rec]] : []),
        ...flatRecord('channel', p.rankingModel?.channelPrefs),
      ]),
    build: (flat) => ({
      ratings: Object.fromEntries(of<RatingRecord>(flat, 'rating').filter(([, r]) => isRec(r.video) && num(r.rating) > 0)),
      adjustments: newest(of<Adjustment>(flat, 'adjust'), (a) => num(a.at)).filter((a) => isRec(a.trigger) && Array.isArray(a.changes)),
      corrections: newest(of<UnderstandingCorrection>(flat, 'correct'), (c) => num(c.at)).filter((c) => typeof c.utterance === 'string'),
      rankingModel: { weights: { ...DEFAULT_FACTOR_WEIGHTS, ...(flat.get('weights/all') as object | undefined) }, channelPrefs: asRecord<ChannelPref>(flat, 'channel'), version: 1 },
    }),
    localize: (next, prev) => {
      const [now, was] = [next.rankingModel!, prev.rankingModel];
      if (was && KINDS.weights!.sum!.same(now.weights, was.weights) && same(now.channelPrefs, was.channelPrefs)) return { ...next, rankingModel: was };
      // 版本号只在本机有意义：找片页靠它知道"排序参数变了，可以重排"
      return { ...next, rankingModel: { ...now, version: (was?.version ?? 0) + 1, ...(was?.updatedAt === undefined ? {} : { updatedAt: was.updatedAt }) } };
    },
  },
  {
    id: 'sessions',
    label: '找片',
    keys: ['searchSessions'],
    // 一次找片最多带回上百个候选，简介很长：只带排在前面的，展开也只看得到 20 条
    extract: (p) =>
      new Map(
        (p.searchSessions ?? []).map((s) => {
          const ids = s.rankedIds.slice(0, CLOUD_SYNC.sessionCandidates);
          return [`session/${s.id}`, { ...omit(s), rankedIds: ids, candidates: ids.flatMap((id) => s.candidates.find((c) => c.id === id) ?? []) }];
        }),
      ),
    build: (flat) => ({ searchSessions: newest(of<SearchSession>(flat, 'session'), (s) => num(s.createdAt)).filter((s) => Array.isArray(s.candidates) && Array.isArray(s.rankedIds) && isRec(s.plan) && isRec(s.intent)) }),
    // 在这个浏览器里找的那几次，候选是全的：留着，只换次序
    localize: (next, prev) => ({
      searchSessions: next.searchSessions!.map((s) => {
        const mine = prev.searchSessions?.find((x) => x.id === s.id);
        return mine ? { ...mine, ...s, candidates: mine.candidates, rankedIds: [...s.rankedIds, ...mine.rankedIds.filter((id) => !s.rankedIds.includes(id))] } : s;
      }),
    }),
  },
  {
    id: 'douban',
    label: '豆瓣',
    keys: ['douban'],
    extract: (p) => new Map(flatList('subject', p.douban?.subjects, (s) => s.id)),
    build: (flat) => ({
      douban: {
        subjects: of<DoubanSubject>(flat, 'subject')
          .filter(([id]) => /^\d+$/.test(id))
          .map(([id, s]) => ({ id, ...(str(s.title) ? { title: cleanText(s.title, 200) } : {}), addedAt: num(s.addedAt) }))
          .sort((a, b) => a.addedAt - b.addedAt || (a.id < b.id ? -1 : 1))
          .slice(0, DOUBAN.maxSubjects),
        feeds: {},
      },
    }),
    localize: (next, prev) => ({ douban: { ...prev.douban, subjects: keepOrder(next.douban!.subjects, prev.douban?.subjects, (s) => s.id), feeds: prev.douban?.feeds ?? {} } }),
    presets: () => new Map(DOUBAN.defaultSubjects.map((s) => [`subject/${s.id}`, { ...s, addedAt: 0 }])),
  },
  {
    ...xhs,
    // 博主卡片下的最新几条笔记是打开主页时顺手记的缓存：各记各的
    localize: (next, prev) => ({
      xhs: { ...next.xhs!, users: Object.fromEntries(Object.entries(next.xhs!.users).map(([id, u]) => [id, { ...u, ...(prev.xhs?.users[id]?.latest ? { latest: prev.xhs.users[id].latest } : {}) }])) },
    }),
  },
  favorites('bili', 'B 站', 'bili', { video: 'videos' }, (raw) => sanitizeBiliState(raw, soon())),
  {
    id: 'xyz',
    label: '小宇宙',
    keys: ['xyzSaved', 'xyzFollows', 'xyzSnapshots'],
    extract: (p) =>
      new Map<string, unknown>([
        ...flatRecord('episode', p.xyzSaved?.episodes),
        ...flatRecord('podcast', p.xyzSaved?.podcasts),
        ...flatList('follow', p.xyzFollows?.podcasts, (f) => f.pid),
        // 快照里的字幕文字不带走（字幕、转写不同步）
        ...flatList('snap', p.xyzSnapshots, (s) => s.id, 'zh', 'en'),
      ]),
    build: (flat) => ({
      xyzSaved: sanitizeXyzSaved({ episodes: asRecord(flat, 'episode'), podcasts: asRecord(flat, 'podcast') }),
      xyzFollows: sanitizeXyzFollows({
        podcasts: of<XyzFollow>(flat, 'follow')
          .map(([, f]) => f)
          .sort((a, b) => num(a.addedAt) - num(b.addedAt) || presetAt(a.pid) - presetAt(b.pid) || (a.pid < b.pid ? -1 : 1)),
      }),
      xyzSnapshots: newest(of<XyzSnapshotRecord>(flat, 'snap'), (s) => num(s.createdAt))
        .filter((s) => typeof s.eid === 'string' && typeof s.start === 'number' && typeof s.end === 'number')
        .map((s) => ({ ...s, zh: '', en: '' })),
    }),
    localize: (next, prev) => {
      const podcasts = keepOrder(next.xyzFollows!.podcasts, prev.xyzFollows?.podcasts, (f) => f.pid);
      return {
        ...next,
        xyzFollows: sanitizeXyzFollows({ podcasts, feeds: prev.xyzFollows?.feeds ?? {}, failures: prev.xyzFollows?.failures ?? {} }),
        xyzSnapshots: next.xyzSnapshots!.map((s) => {
          const mine = prev.xyzSnapshots?.find((x) => x.id === s.id);
          return mine ? { ...s, zh: mine.zh, en: mine.en } : s;
        }),
      };
    },
    presets: () => new Map(XYZ_FOLLOW.defaults.map((d) => [`follow/${d.pid}`, { ...d, addedAt: 0 }])),
  },
  {
    id: 'listens',
    label: '小宇宙',
    keys: ['xyzListens'],
    extract: (p) => new Map(flatRecord('listen', p.xyzListens, 'sessions')),
    build: (flat) => ({ xyzListens: Object.fromEntries(of<XyzListen>(flat, 'listen').filter(([, l]) => num(l.lastAt) > 0).map(([id, l]) => [id, { ...l, title: str(l.title), podcastTitle: str(l.podcastTitle), sessions: {} }])) }),
    // 会话记号只用来不重复计时，是这个浏览器自己的
    localize: (next, prev) => ({ xyzListens: Object.fromEntries(Object.entries(next.xyzListens!).map(([id, l]) => [id, { ...l, sessions: prev.xyzListens?.[id]?.sessions ?? {} }])) }),
    minIntervalMs: 5 * 60_000,
  },
  favorites('suno', 'Suno', 'suno', { song: 'songs' }, sanitizeSunoState),
  favorites('qq', 'QQ 音乐', 'qqMusic', { qq: 'songs' }, sanitizeQqMusicState),
  {
    ...articles,
    // 摘要是从邮件正文里读来的，收藏列表里也不显示：不带走，收藏它的那个浏览器自己留着
    localize: (next, prev) => ({
      emailSaved: { articles: Object.fromEntries(Object.entries(next.emailSaved!.articles).map(([id, a]) => [id, { ...a, ...(prev.emailSaved?.articles[id]?.excerpt ? { excerpt: prev.emailSaved.articles[id].excerpt } : {}) }])) },
    }),
  },
  {
    id: 'glossary',
    label: '术语表',
    keys: ['xGlossary'],
    extract: (p) => new Map(flatRecord('term', p.xGlossary?.items)),
    build: (flat) => ({ xGlossary: sanitizeXGlossary({ items: asRecord(flat, 'term') }) }),
    // 版本号加一，页面上译过的才会重译
    localize: (next, prev) => ({ xGlossary: { ...next.xGlossary!, rev: (prev.xGlossary?.rev ?? 0) + (same(next.xGlossary!.items, prev.xGlossary?.items ?? {}) ? 0 : 1) } }),
  },
  {
    id: 'study',
    label: '学习包',
    keys: ['studyIndex'],
    extract: (p) => new Map(Object.entries(p.studyIndex ?? {}).flatMap(([id, e]): [string, Rec][] => (e.rev && !e.gone ? [[`pack/${id}`, omit(e, 'at', 'here', 'gone')]] : []))),
    build: (flat) => ({ studyIndex: Object.fromEntries(Object.entries(sanitizeStudyIndex(Object.fromEntries(of<Rec>(flat, 'pack').map(([id, v]) => [id, { ...omit(v, 'here', 'gone'), at: num(v.createdAt) }])))).filter(([, e]) => e.rev)) }),
    // 本机有没有这一版的内容只有本机知道。没做完的只在本机，原样留着；别处删了的先做个记号，内容随后收走
    localize: (next, prev) => {
      const out: StudyIndex = {};
      for (const [id, e] of Object.entries(prev.studyIndex ?? {})) if (!next.studyIndex![id]) out[id] = e.rev || e.gone ? { at: e.at, ...(e.here ? { here: e.here } : {}), gone: true } : e;
      for (const [id, e] of Object.entries(next.studyIndex!)) {
        const mine: StudyEntry | undefined = prev.studyIndex?.[id];
        out[id] = { ...e, at: mine?.at ?? e.at, ...(mine?.here ? { here: mine.here } : {}) };
      }
      return { studyIndex: out };
    },
  },
];

const presetAt = (pid: string): number => {
  const i = XYZ_FOLLOW.defaults.findIndex((d) => d.pid === pid);
  return i < 0 ? XYZ_FOLLOW.defaults.length : i;
};

export const collectionOf = (id: string): CloudCollection | undefined => CLOUD_COLLECTIONS.find((c) => c.id === id);
export const CLOUD_KEYS: readonly CloudKey[] = CLOUD_COLLECTIONS.flatMap((c) => c.keys);

/** 文档里的内容放进本机存储会是什么样，再摊平：和本机现在的比，就知道你改了什么。放不下的（超过上限）两边都没有，不会被当成删了 */
const settled = (c: CloudCollection, doc: CloudDoc): Flat => c.extract(c.build(flatten(doc, c.presets?.() ?? new Map())));

/**
 * 本机某个键整个不见了（不是空的，是没有）：不是你删的——你删光了也会留下一个空的。照文档里的补上，免得当成全删了传出去
 */
export function fillAbsent(c: CloudCollection, doc: CloudDoc, parts: CloudParts, absent: readonly CloudKey[]): CloudParts {
  if (!absent.length || !Object.keys(doc.cells).length) return parts;
  const built = c.localize(c.build(flatten(doc, c.presets?.() ?? new Map())), parts);
  return { ...parts, ...Object.fromEntries(absent.map((key) => [key, built[key]])) };
}

// ── 本机的改动 → 文档 ──

/**
 * 把本机现在的内容记进文档（就地改）。返回有没有新写入。
 * first：这个浏览器头一次开同步，写入的时间按记录自己的时间算，不然谁后开谁就全盖过去
 */
export function capture(c: CloudCollection, doc: CloudDoc, parts: CloudParts, dev: string, now: number, first: boolean): boolean {
  let dirty = false;
  const mine = c.extract(parts);
  const was = settled(c, doc);
  const children = childrenOf(doc);
  const kids = (key: string): Map<string, string> => children.get(key) ?? new Map<string, string>();
  const write = (key: string, v: unknown, t: number): void => {
    const cell = doc.cells[key];
    if (cell?.length === 1 && same(cell[0]!.v, v)) return;
    writeCell(doc, key, v, dev, t);
    dirty = true;
  };
  const drop = (key: string): void => {
    if (!doc.cells[key]) return;
    dropCell(doc, key);
    dirty = true;
  };

  for (const [key, value] of mine) {
    const kind = KINDS[kindOf(key)]!;
    const v = value as Rec;
    const old = was.get(key) as Rec | undefined;
    // 记录自己带着"刚才"的时间就用它（后台可能过一会儿才记到），没有就按现在
    const own = kind.time(v);
    const t = first ? own : own > (old ? kind.time(old) : 0) ? Math.min(own, now) : now;
    // 删过、又加回来的：上次留在它名下的都不算
    if (!live(doc.cells[key])) for (const k of kids(key).values()) drop(k);
    const alive = !!live(doc.cells[key]);
    if (kind.sum) {
      if (old && alive && kind.sum.same(v, old)) continue;
      const others = [...kids(key)].filter(([name, k]) => name !== dev && doc.cells[k]).map(([, k]) => live(doc.cells[k])?.[0] ?? {});
      const share = kind.sum.split(v, others);
      const base = omit(v, ...Object.keys(share));
      if (!alive || !same(base, omit(live(doc.cells[key])![0]!, ...Object.keys(share)))) write(key, base, t);
      write(childKey(key, dev), share, t);
      continue;
    }
    if (old && same(old, v)) continue;
    // 标签改了，主记录也跟着写一次：另一边同时删了它的话，才看得出来"你删的时候那边正改着"
    writeCell(doc, key, v, dev, t);
    dirty = true;
    if (!kind.tagged) continue;
    const tags = new Map(list(v.tags).map((tag) => [tagKey(str(tag)), str(tag)]));
    for (const [name, tag] of tags) write(childKey(key, name), { tag }, t);
    for (const tag of list(old?.tags)) if (!tags.has(tagKey(str(tag)))) drop(childKey(key, tagKey(str(tag))));
  }

  for (const [key, value] of was) {
    if (mine.has(key)) continue;
    const kind = KINDS[kindOf(key)]!;
    if (kind.gone === 'keep') continue;
    const v = value as Rec;
    // 满了、把最旧的挤出去的，不是你删的
    const pushedOut = kind.max !== undefined && [...mine].filter(([k]) => kindOf(k) === kindOf(key)).length >= kind.max && [...mine].every(([k, m]) => kindOf(k) !== kindOf(key) || kind.time(m as Rec) >= kind.time(v));
    for (const k of kids(key).values()) drop(k);
    if (kind.gone === 'drop' || pushedOut) drop(key);
    else if (live(doc.cells[key]) || !doc.cells[key]) {
      writeCell(doc, key, null, dev, now);
      dirty = true;
    }
  }
  return prune(doc) || dirty;
}

// ── 文档 → 本机 ──

export interface Projection {
  parts: CloudParts;
  /** 本机和它不一样，要写 */
  changed: boolean;
  /** 超过这一类的上限、只留在云端没显示的条数 */
  hidden: number;
}

/** 合并完的文档变回本机存储的样子（就地去掉超过上限的旧记录） */
export function project(c: CloudCollection, doc: CloudDoc, prev: CloudParts): Projection {
  prune(doc);
  const flat = flatten(doc, c.presets?.() ?? new Map());
  const built = c.build(flat);
  const shown = c.extract(built);
  const mine = c.extract(prev);
  const changed = shown.size !== mine.size || [...shown].some(([key, v]) => {
    const m = mine.get(key) as Rec | undefined;
    const kind = KINDS[kindOf(key)]!;
    return !m || !(kind.sum && kindOf(key) !== 'channel' ? kind.sum.same(m, v as Rec) : same(m, v));
  });
  return { parts: c.localize(built, prev), changed, hidden: [...flat.keys()].filter((key) => !shown.has(key)).length };
}

// ── 要你挑的 ──

/** 两边同时改过、改得不一样的一条 */
export interface CloudClash {
  collection: CloudCollectionId;
  key: string;
  /** 哪一类里的什么："B 站视频" */
  label: string;
  title: string;
  /** 每一份：现在用着的在前 */
  sides: { id: string; dev: string; at: number; text: string; deleted: boolean; current: boolean }[];
}

const dotId = (w: CloudWrite): string => `${w.d[0]}.${w.d[1]}`;

export function clashes(c: CloudCollection, doc: CloudDoc): CloudClash[] {
  const out: CloudClash[] = [];
  for (const [key, writes] of Object.entries(doc.cells)) {
    if (writes.length < 2 || isChild(key)) continue;
    const kind = KINDS[kindOf(key)];
    if (!kind || kindOf(key) === 'listen') continue;
    const alive = writes.filter((w) => isRec(w.v));
    const deleted = writes.filter((w) => w.v === null);
    if (!alive.length) continue;
    const used = chosen(kind, alive.map((w) => w.v as Rec));
    const now = deleted[0] ?? alive.find((w) => !kind.clash?.(w.v as Rec, used)) ?? alive[0]!;
    const differs = (a: CloudWrite, b: CloudWrite): boolean => (a.v === null || b.v === null ? a.v !== b.v : !!kind.clash?.(a.v as Rec, b.v as Rec));
    // 说法一样的只列一次
    const sides = [now, ...writes.filter((w) => w !== now)].filter((w, i, all) => i === 0 || all.slice(0, i).every((x) => differs(x, w)));
    if (sides.length < 2) continue;
    out.push({
      collection: c.id,
      key,
      label: kind.label,
      title: kind.title((alive[0]!.v ?? {}) as Rec),
      sides: sides.map((w) => ({ id: dotId(w), dev: w.d[0], at: w.t, text: w.v === null ? '删了' : kind.brief(w.v as Rec), deleted: w.v === null, current: w === now })),
    });
  }
  return out.sort((a, b) => (a.key < b.key ? -1 : 1));
}

/** 你挑了一份：写成新的一次，两边都照它。那一份已经不在了（另一边刚挑过）时返回 false */
export function settleClash(doc: CloudDoc, key: string, side: string, dev: string, now: number): boolean {
  const kind = KINDS[kindOf(key)];
  const writes = doc.cells[key] ?? [];
  const pick = writes.find((w) => dotId(w) === side);
  if (!kind || !pick) return false;
  let v = pick.v;
  if (kindOf(key) === 'term' && isRec(v)) {
    // 术语表自己按 at 分先后（浏览器同步存储那条路也看它）：挑中的这一份要赢
    const latest = chosen(kind, writes.map((w) => w.v).filter(isRec));
    if (!same(latest, v)) v = { ...v, at: Math.max(now, num(latest.at) + 1) };
  }
  const kids = childrenOf(doc).get(key);
  // 本来是删掉的，现在恢复：标签照这一份里记着的写回去
  const revive = isRec(v) && writes.some((w) => w.v === null);
  writeCell(doc, key, v, dev, now);
  if (v === null) for (const k of kids?.values() ?? []) dropCell(doc, k);
  if (revive && kind.tagged) for (const tag of list((v as Rec).tags).map(str)) writeCell(doc, childKey(key, tagKey(tag)), { tag }, dev, now);
  return true;
}
