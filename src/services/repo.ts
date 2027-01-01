// 类型化的本地数据仓库：每个键一个 Store，读时补默认值，改时加锁。

import { emptyStoryState, sanitizeStoryState, type StoryState } from '../core/story';
import { readPack, sanitizeStudyIndex, type StudyIndex, type StudyPack } from '../core/study';
import { emptyXAuthorState, sanitizeXAuthorState, type XAuthorState } from '../core/x-author';
import { DEFAULT_FACTOR_WEIGHTS, DEFAULT_SETTINGS, DOUBAN, X_DEFAULTS_VERSION } from '../config/defaults';
import { EMPTY_LEDGER, type QuotaLedger } from '../core/quota';
import type { SearchCache } from '../core/cache';
import { sanitizeOptionPins, type OptionPins } from '../core/option-pins';
import type { XLedger } from '../core/x-budget';
import { EMPTY_LLM_LEDGER, type LlmLedger } from '../core/spend';
import type { DiscoveryState, DoubanState, HotspotDraft, HotspotState, Intent, SubtitleIndex, SubtitleTrack } from '../core/types';
import type { SubtitleLedger } from '../core/subtitles';
import { sanitizeJumpSec, sanitizeJumpUnit, type ClipRecord } from '../core/clips';
import type { MuseVideoInfo } from '../core/muse';
import { sanitizeCcLangs } from '../core/multi-captions';
import { emptyXhsState, sanitizeXhsState, type XhsState } from '../core/xhs';
import { emptyBiliState, sanitizeBiliState, sanitizePartsCache, sanitizePubdateCache, type BiliPartsCache, type BiliPubdateCache, type BiliState } from '../core/bili';
import { emptySunoState, sanitizeSunoState, type SunoState } from '../core/suno';
import { emptyQqMusicState, sanitizeQqMusicState, type QqMusicState } from '../core/qqmusic';
import { emptyMuseChatsState, sanitizeMuseChatsState, type MuseChatsState } from '../core/muse-chats';
import type { TitleZhs } from '../core/hn';
import { emptyEmailState, sanitizeEmailState, type EmailScores, type EmailState, type EmailVerdicts } from '../core/email';
import { emptyXyzSaved, sanitizeXyzSaved, type XyzListen, type XyzSaved, type XyzSnapshotRecord, type XyzTranscript } from '../core/xyz';
import { emptyDoc, parseDoc, type CloudDoc } from '../core/cloud-merge';
import type { CloudClash, CloudCollectionId } from '../core/cloud-records';
import { defaultXyzFollows, sanitizeXyzFollows, type XyzFollowState } from '../core/xyz-follow';
import type { Mp3Scan } from '../core/podcast-audio';
import { sanitizeDubIndex, sanitizeDuckPct, type DubIndex } from '../core/dub';
import { emptyVoiceSwapState, sanitizeVoiceSwapSettings, sanitizeVoiceSwapState, type VoiceSwapState } from '../core/voice-swap';
import { dubSubsKey, sanitizeDubSubStyle, sanitizeDubSubsDoc, type DubSubsDoc } from '../core/dub-subs';
import { dubAsrKey, sanitizeDubAsrDoc, type DubAsrDoc } from '../core/dub-asr';
import { normalizeZoom } from '../core/zoom';
import { emptyXGlossary, sanitizeXGlossary, type XGlossaryState, type XGlossarySync } from '../core/x-glossary';
import { sanitizeXTranslateDelay, sanitizeXTranslateTo } from '../core/x-translate';
import type {
  Adjustment,
  ClusterState,
  DailySummary,
  NatureRules,
  ReminderState,
  TakeoutProfile,
  VideoMeta,
  WatchRecord,
  WatchSession,
  WeeklyReport,
  Profile,
  RankingModel,
  RatingRecord,
  SearchSession,
  UnderstandingCorrection,
} from '../core/types';
import type { DriveAccount, DriveFix } from './drive';
import type { KV, Locker } from './storage';

export type Settings = typeof DEFAULT_SETTINGS;

export interface Secrets {
  anthropicApiKey?: string;
  /** Anthropic 工作区 ID：Key 没有绑定工作区时才需要；和 Key 放在一起，不进导出 */
  anthropicWorkspaceId?: string;
  openaiApiKey?: string;
  /** X API 的 App-only Bearer Token */
  xBearerToken?: string;
  /**
   * Google Cloud 里那个"Web 应用"OAuth 客户端的 Client Secret：换授权码、用刷新令牌续期时要带（DECISIONS §53）。
   * 和其他 Key 一样只存本机、不进导出，只随请求体发往 oauth2.googleapis.com/token。
   */
  googleClientSecret?: string;
  /**
   * 同一个客户端的 Client ID：不是机密，通常在构建时从 local/config.json 注入；没注入的构建（例如别处打好的 Firefox 安装包）
   * 在设置页填这里（DECISIONS §69）。和 Client Secret 放在一起，不进导出。
   */
  googleClientId?: string;
}

/** 旧版的"无字幕时自动开始"（autoStart，默认开）：改为默认关闭后换了新键，旧值丢弃，大家都从"关"开始 */
function withoutLegacySubtitleKeys(stored: unknown): object {
  if (!stored || typeof stored !== 'object') return {};
  const { autoStart: _legacy, ...rest } = stored as Record<string, unknown>;
  return rest;
}

/** 旧版的"有字幕的视频自动显示"（autoOn）：用户要求默认关闭后换了新键，旧值丢弃，大家都从"关"开始（内容脚本不经过这里，读的也是新键） */
function withoutLegacyMultiCcKeys(stored: unknown): object {
  if (!stored || typeof stored !== 'object') return {};
  const { autoOn: _legacy, ...rest } = stored as Record<string, unknown>;
  return rest;
}

/**
 * X 设置从旧版迁移一次：花钱的自动刷新回到"关"（这一步要你明确打开，DECISIONS §48），旧默认的每主题 15 条换成 10 条。
 * 你之后再改的值带着新版本号存下，不会被改回来。
 */
function xSettings(stored: unknown): Settings['x'] {
  const s = (stored && typeof stored === 'object' ? stored : {}) as Partial<Settings['x']>;
  const merged = { ...DEFAULT_SETTINGS.x, ...s };
  if ((s.defaultsVersion ?? 1) >= X_DEFAULTS_VERSION) return merged;
  return {
    ...merged,
    autoRefresh: false,
    postsPerTopic: s.postsPerTopic === 15 ? DEFAULT_SETTINGS.x.postsPerTopic : merged.postsPerTopic,
    defaultsVersion: X_DEFAULTS_VERSION,
  };
}

/** 各任务的专用模型：默认值打底，存下的逐个任务、逐个提供商盖上去（旧设置里没有这一项时就是默认值） */
function mergeTaskModels(stored: unknown): Settings['llm']['taskModels'] {
  const s = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>;
  const out: Record<string, Record<'anthropic' | 'openai', string>> = {};
  for (const [task, models] of Object.entries(DEFAULT_SETTINGS.llm.taskModels)) {
    const mine = (s[task] && typeof s[task] === 'object' ? s[task] : {}) as Record<string, unknown>;
    out[task] = {
      anthropic: typeof mine.anthropic === 'string' ? mine.anthropic : models.anthropic,
      openai: typeof mine.openai === 'string' ? mine.openai : models.openai,
    };
  }
  return out as Settings['llm']['taskModels'];
}

/** 设置按分区与默认值合并，旧版本存下的数据缺字段也能正常读取。 */
export function mergeSettings(stored: unknown): Settings {
  const s = (stored && typeof stored === 'object' ? stored : {}) as Partial<Record<keyof Settings, Record<string, unknown>>>;
  const d = DEFAULT_SETTINGS;
  return {
    llm: {
      ...d.llm,
      ...(s.llm as object),
      models: { ...d.llm.models, ...((s.llm?.models as object) ?? {}) },
      economyModels: { ...d.llm.economyModels, ...((s.llm?.economyModels as object) ?? {}) },
      taskModels: mergeTaskModels(s.llm?.taskModels),
      taskTiers: { ...((s.llm?.taskTiers as object) ?? {}) },
    },
    quota: { ...d.quota, ...(s.quota as object) },
    search: { ...d.search, ...(s.search as object) },
    voice: { ...d.voice, ...(s.voice as object) },
    learning: { ...d.learning, ...(s.learning as object) },
    profile: { ...d.profile, ...(s.profile as object) },
    tracking: { ...d.tracking, ...(s.tracking as object) },
    summary: { ...d.summary, ...(s.summary as object) },
    reminder: { ...d.reminder, ...(s.reminder as object) },
    weekly: { ...d.weekly, ...(s.weekly as object) },
    x: xSettings(s.x),
    discovery: { ...d.discovery, ...(s.discovery as object) },
    douban: { ...d.douban, ...(s.douban as object) },
    subtitles: {
      ...d.subtitles,
      ...withoutLegacySubtitleKeys(s.subtitles),
      translationModels: { ...d.subtitles.translationModels, ...((s.subtitles?.translationModels as object) ?? {}) },
    },
    multiCaptions: {
      ...d.multiCaptions,
      ...withoutLegacyMultiCcKeys(s.multiCaptions),
      langs: sanitizeCcLangs(s.multiCaptions?.langs) ?? [...d.multiCaptions.langs],
    },
    clips: { ...d.clips, ...(s.clips as object), jumpSec: sanitizeJumpSec(s.clips?.jumpSec), jumpUnit: sanitizeJumpUnit(s.clips?.jumpUnit) },
    xhs: { ...d.xhs, ...(s.xhs as object) },
    bili: { ...d.bili, ...(s.bili as object) },
    suno: { ...d.suno, ...(s.suno as object) },
    qqMusic: { ...d.qqMusic, ...(s.qqMusic as object) },
    museChats: { ...d.museChats, ...(s.museChats as object) },
    email: { ...d.email, ...(s.email as object) },
    muse: { ...d.muse, ...(s.muse as object) },
    xyz: { ...d.xyz, ...(s.xyz as object) },
    dub: { ...d.dub, ...(s.dub as object), originalDuckPct: sanitizeDuckPct(s.dub?.originalDuckPct), subtitles: sanitizeDubSubStyle(s.dub?.subtitles) },
    voiceSwap: sanitizeVoiceSwapSettings(s.voiceSwap),
    story: { ...d.story, ...(s.story as object) },
    xContext: { ...d.xContext, ...(s.xContext as object), translateTo: sanitizeXTranslateTo(s.xContext?.translateTo), translateDelayMs: sanitizeXTranslateDelay(s.xContext?.translateDelayMs) },
    ui: { ...d.ui, ...(s.ui as object), zoom: normalizeZoom(s.ui?.zoom) },
  } as Settings;
}

export class Store<T> {
  constructor(
    readonly key: string,
    private readonly fallback: () => T,
    private readonly fix: (stored: unknown) => T = (v) => (v === undefined ? fallback() : (v as T)),
  ) {}

  async read(kv: KV): Promise<T> {
    return this.fix(await kv.get(this.key));
  }

  async write(kv: KV, value: T): Promise<void> {
    await kv.set(this.key, value);
  }

  /** 加锁读改写；返回新值 */
  async update(kv: KV, locker: Locker, fn: (current: T) => T | Promise<T>): Promise<T> {
    return locker.withLock(this.key, async () => {
      const next = await fn(await this.read(kv));
      await kv.set(this.key, next);
      return next;
    });
  }
}

export const defaultRankingModel = (): RankingModel => ({ weights: { ...DEFAULT_FACTOR_WEIGHTS }, channelPrefs: {}, version: 1 });
export const defaultDoubanState = (): DoubanState => ({ subjects: DOUBAN.defaultSubjects.map((s) => ({ ...s, addedAt: 0 })), feeds: {} });
export const emptyProfile = (): Profile => ({ subscriptions: [], likedVideos: [], likedChannels: [] });

export const stores = {
  settings: new Store<Settings>('settings', () => mergeSettings(undefined), mergeSettings),
  /** 设置页哪几节置顶（DECISIONS §154），按置顶的先后存各节的锚点 id。只在本机，不进跨浏览器同步 */
  optionPins: new Store<OptionPins>('optionPins', () => sanitizeOptionPins(undefined), sanitizeOptionPins),
  secrets: new Store<Secrets>('secrets', () => ({})),
  profile: new Store<Profile>('profile', emptyProfile, (v) => ({ ...emptyProfile(), ...((v as object) ?? {}) })),
  clusters: new Store<ClusterState>('clusters', () => ({ clusters: [] })),
  rankingModel: new Store<RankingModel>('rankingModel', defaultRankingModel, (v) => {
    const m = v as RankingModel | undefined;
    return m ? { ...m, weights: { ...DEFAULT_FACTOR_WEIGHTS, ...m.weights } } : defaultRankingModel();
  }),
  ratings: new Store<Record<string, RatingRecord>>('ratings', () => ({})),
  adjustments: new Store<Adjustment[]>('adjustments', () => []),
  corrections: new Store<UnderstandingCorrection[]>('corrections', () => []),
  quotaLedger: new Store<QuotaLedger>('quotaLedger', () => EMPTY_LEDGER),
  searchCache: new Store<SearchCache>('searchCache', () => ({})),
  searchSessions: new Store<SearchSession[]>('searchSessions', () => []),
  // Phase 2
  /** 进行中/最近的原始观看会话（按 id），保留几天后只留汇总 */
  watchSessions: new Store<Record<string, WatchSession>>('watchSessions', () => ({})),
  /** 按本地日期 → 视频 ID 汇总的观看记录 */
  watchLog: new Store<Record<string, Record<string, WatchRecord>>>('watchLog', () => ({})),
  videoMeta: new Store<Record<string, VideoMeta>>('videoMeta', () => ({})),
  natureRules: new Store<NatureRules>('natureRules', () => ({ channels: {}, videos: {} })),
  summaries: new Store<Record<string, DailySummary>>('summaries', () => ({})),
  weeklyReports: new Store<Record<string, WeeklyReport>>('weeklyReports', () => ({})),
  reminderState: new Store<ReminderState>('reminderState', () => ({})),
  takeout: new Store<TakeoutProfile | null>('takeout', () => null),
  jobState: new Store<JobState>('jobState', () => ({ failures: {} })),
  // Phase 3
  xLedger: new Store<XLedger>('xLedger', () => ({ days: {} })),
  /** 大模型花费记账（按本地日），含进行中的预扣 */
  llmLedger: new Store<LlmLedger>('llmLedger', () => EMPTY_LLM_LEDGER),
  /** 最近理解过的口令：同一句话短时间内再提交不再调大模型 */
  intentCache: new Store<IntentCacheEntry[]>('intentCache', () => []),
  hotspots: new Store<HotspotState | null>('hotspots', () => null),
  /** 读到了、还没整理成热点的帖子：下次刷新直接用，不再读 X */
  hotspotDraft: new Store<HotspotDraft | null>('hotspotDraft', () => null),
  discovery: new Store<DiscoveryState>('discovery', () => ({ weeks: {}, dismissed: {} })),
  /** 豆瓣评论 RSS：订阅的条目与各自最近一次读取的结果 */
  douban: new Store<DoubanState>('douban', defaultDoubanState),
  /** 自动字幕：哪些视频有字幕（字幕本身按视频分键存放，见 subtitleTrackStore） */
  subtitleIndex: new Store<SubtitleIndex>('subtitleIndex', () => ({})),
  /** 自动字幕花费记账（按本地日） */
  subtitleLedger: new Store<SubtitleLedger>('subtitleLedger', () => ({ days: {} })),
  /** 录过并保存的视频片段（只有标题、时间段、大小、文件名；视频文件在浏览器的下载文件夹，不在这里） */
  clipLog: new Store<ClipRecord[]>('clipLog', () => []),
  /** Capture 截图用过的最大序号（全局递增，写进文件名；截图文件在浏览器的下载文件夹，不在这里） */
  captureSeq: new Store<number>('captureSeq', () => 0, (v) => (Number.isSafeInteger(v) && (v as number) > 0 ? (v as number) : 0)),
  /** 「问 muse」：最近问过的 YouTube 视频的标题、作者和简介（官方 videos.list 查来的；同一个视频再问不用再查，只留最近几十个） */
  museVideos: new Store<Record<string, MuseVideoInfo>>('museVideos', () => ({})),
  /** 小红书：收进 TubeMuse 的笔记与博主，各自的标签（只存在本机，与小红书账号里的收藏、关注无关） */
  xhs: new Store<XhsState>('xhs', emptyXhsState, (v) => sanitizeXhsState(v, Date.now())),
  /** B 站：收进 TubeMuse 的视频与各自的标签（只存在本机，与 B 站账号里的收藏无关；DECISIONS §92） */
  bili: new Store<BiliState>('bili', emptyBiliState, (v) => sanitizeBiliState(v, Date.now())),
  /** B 站："接下来播放"列表里查过的发布时间（BV 号 → 发布时间；公开信息，发布时间不会变，查过的不再查；DECISIONS §92） */
  biliPubdates: new Store<BiliPubdateCache>('biliPubdates', () => ({}), (v) => sanitizePubdateCache(v, Date.now())),
  /** B 站：视频页右侧分 P 列表里每一 P 的上传时间（BV 号 → cid → 时间；记 12 小时，最多 100 个视频；DECISIONS §92） */
  biliParts: new Store<BiliPartsCache>('biliParts', () => ({}), (v) => sanitizePartsCache(v, Date.now())),
  /** Suno：收进 TubeMuse 的歌（按歌曲 ID，同名的不同版本分开）与各自的标签；只有歌的信息，没有音频（只存在本机，与 Suno 账号里的收藏无关；DECISIONS §98） */
  suno: new Store<SunoState>('suno', emptySunoState, sanitizeSunoState),
  /** QQ 音乐：收进 TubeMuse 的单曲（按网址里的歌曲 ID）与各自的标签；只有歌名、歌手、专辑，没有音频和封面（只存在本机，与 QQ 音乐账号里的收藏无关；DECISIONS §111） */
  qqMusic: new Store<QqMusicState>('qqMusic', emptyQqMusicState, sanitizeQqMusicState),
  /**
   * 「Muse」页：在 Muse 网页版上读到的聊天列表——主聊天和各个旁聊的标题、更新日期、最后一条消息的文字（DECISIONS §115）。
   * 是页面脚本在你开着 muse.ai 时从页面上读来的，只存在本机；不是从 Muse 的接口取的
   */
  museChats: new Store<MuseChatsState>('museChats', emptyMuseChatsState, sanitizeMuseChatsState),
  /** 文章（原名 eMails，键名没有改）：收藏的邮件文章与 HN 条目、各自的标签（存在本机，开着跨浏览器同步时一起同步，DECISIONS §158；与邮箱、Medium、HN 账号无关） */
  emailSaved: new Store<EmailState>('emailSaved', emptyEmailState, sanitizeEmailState),
  /** 文章：大模型给每篇文章打的分（按文章缓存：同一篇隔天再出现时不再花钱） */
  emailScores: new Store<EmailScores>('emailScores', () => ({})),
  /** 文章：每封邮件、每页 HN 列表的总体结论（键是 verdictKey：文章和分数都对得上才显示） */
  emailVerdicts: new Store<EmailVerdicts>('emailVerdicts', () => ({})),
  /** 文章：HN 标题的简体中文译名（按标题缓存：译过的不再花钱；DECISIONS §157） */
  articleTitles: new Store<TitleZhs>('articleTitles', () => ({})),
  /** 小宇宙：哪些单集有字幕（字幕本身按单集分键存放，见 xyzTranscriptStore） */
  xyzTranscriptIndex: new Store<Record<string, number>>('xyzTranscriptIndex', () => ({})),
  /** 小宇宙：收藏的单集与节目、各自的标签（只存在本机，与小宇宙账号里的订阅、收藏无关） */
  xyzSaved: new Store<XyzSaved>('xyzSaved', emptyXyzSaved, (v) => sanitizeXyzSaved(v)),
  /** 小宇宙：收听记录（单集 ID → 累计） */
  xyzListens: new Store<Record<string, XyzListen>>('xyzListens', () => ({})),
  /** 小宇宙：做过的片段快照（只有元数据；图片与音频在下载文件夹） */
  xyzSnapshots: new Store<XyzSnapshotRecord[]>('xyzSnapshots', () => []),
  /** 小宇宙：可变码率 mp3 的帧位置索引（音频地址 → 扫描结果；只有帧的位置，没有音频） */
  xyzScans: new Store<Record<string, { scan: Mp3Scan; at: number }>>('xyzScans', () => ({})),
  /** 小宇宙：关注的节目（名单只在本机，和小宇宙账号里的订阅无关）与各自最近一次从公开节目页读到的最新几集（DECISIONS §94） */
  xyzFollows: new Store<XyzFollowState>('xyzFollows', defaultXyzFollows, sanitizeXyzFollows),
  /**
   * 中文配音：视频 ID → 关联的本地 .m4a（文件名、大小、时长、偏移；音频本身在 IndexedDB，见 services/dub-store.ts，不进导出）
   */
  dubs: new Store<DubIndex>('dubs', () => ({}), sanitizeDubIndex),
  /**
   * 换声的黑名单（DECISIONS §103）：每个说话人的名字、替换音和两个向量（认人用的声纹、换声用的源音色）。没有录音——样本只在登记那一刻用，不存。
   */
  voiceSwap: new Store<VoiceSwapState>('voiceSwap', emptyVoiceSwapState, sanitizeVoiceSwapState),
  /**
   * 故事（DECISIONS §88）：调研过的页面（读到的页面内容、整理结果、来源清单、搜了什么、花了多少），新的在前，最多 STORY.maxKept 个。
   * 同一个页面 cacheHours 小时内再打开直接显示，不再花钱
   */
  stories: new Store<StoryState>('stories', emptyStoryState, sanitizeStoryState),
  /**
   * X 作者背景的缓存（DECISIONS §124）：按 @用户名 存查到的背景摘要、来源、检索日期和花费，新查的在前，最多 X_CONTEXT.author.maxKept 位。
   * 同一位作者 cacheDays 天内再解读直接用，不再搜索、不再收费。只有作者背景，没有帖子内容。
   */
  xAuthors: new Store<XAuthorState>('xAuthors', emptyXAuthorState, sanitizeXAuthorState),
  /** 悬停翻译的术语表（DECISIONS §135）：只有你的改动（加的、改的、删的记号），没动过的预置条目不存。同时放一份进浏览器的同步存储 */
  xGlossary: new Store<XGlossaryState>('xGlossary', emptyXGlossary, sanitizeXGlossary),
  /** 术语表最近一次同步的结果；还没同步过是空的 */
  xGlossarySync: new Store<XGlossarySync | null>('xGlossarySync', () => null),
  /** 英文视频学习包的目录（DECISIONS §164、§165）：哪些视频有学习包、做完的是哪一版。包本身按视频分键存放，见 studyPackStore */
  studyIndex: new Store<StudyIndex>('studyIndex', () => ({}), sanitizeStudyIndex),
  /** 跨浏览器同步的状态（DECISIONS §146）：开没开、连的哪个 Google 账号、上次成功和失败（不进导出） */
  cloudSync: new Store<CloudSyncState>('cloudSync', () => ({ enabled: false }), (v) => (v && typeof v === 'object' ? { enabled: false, ...(v as object) } : { enabled: false })),
  /** 跨浏览器同步：两边同时改过、要你挑的，和放不下的条数，按类存（不进导出） */
  cloudNotes: new Store<Partial<Record<CloudCollectionId, CloudNotes>>>('cloudNotes', () => ({})),
  /** YouTube 授权：访问令牌、刷新令牌与续期状态（不进导出） */
  youtubeAuth: new Store<YouTubeAuthState | null>('youtubeAuth', () => null),
  /** 最近一次连接 / 重新授权：何时开始、是否结束、失败原因（不进导出） */
  authAttempt: new Store<AuthAttempt | null>('authAttempt', () => null),
};

/** 一个视频的字幕（按视频时间），回看时直接用、不再花钱。每个视频一个键：写入时不必把所有视频的字幕都重写一遍 */
export function subtitleTrackStore(videoId: string): Store<SubtitleTrack | null> {
  return new Store<SubtitleTrack | null>(`subtitles:${videoId}`, () => null);
}

/** 一个视频的英文学习包（DECISIONS §164）：每个视频一个键，做完一段写一次。再打开同一个视频直接用，不再花钱 */
export const STUDY_PACK = 'studyPack:';
export function studyPackStore(videoId: string): Store<StudyPack | null> {
  return new Store<StudyPack | null>(`${STUDY_PACK}${videoId}`, () => null, (v) => readPack(v, videoId));
}

/** 一个配音的字幕（按配音自己的时间；DECISIONS §86）：每个视频一个键，调偏移、加对齐点时不必重写 */
export function dubSubsStore(videoId: string): Store<DubSubsDoc | null> {
  return new Store<DubSubsDoc | null>(dubSubsKey(videoId), () => null, (v) => sanitizeDubSubsDoc(v, videoId));
}

/** 一个配音识别到一半的进度（DECISIONS §91）：每个视频一个键；识别完、存成字幕后删掉 */
export function dubAsrStore(videoId: string): Store<DubAsrDoc | null> {
  return new Store<DubAsrDoc | null>(dubAsrKey(videoId), () => null, (v) => sanitizeDubAsrDoc(v, videoId));
}

/** 一集小宇宙的字幕（按真实时间）：每集一个键 */
export function xyzTranscriptStore(eid: string): Store<XyzTranscript | null> {
  return new Store<XyzTranscript | null>(`xyzTranscript:${eid}`, () => null);
}

/** 一类记录的同步文档（DECISIONS §146）：合并用的记号都在里面，加上"云端哪些文件看到第几版了" */
export interface CloudDocState {
  doc: CloudDoc;
  /** 本机原有的内容记进去过了；false 时第一次记按各条自己的时间算先后 */
  started: boolean;
  /** 看过的云端文件 → 版本：没变的不再下载 */
  seen: Record<string, string>;
  /** 自己在云端的那个文件 */
  own?: { id: string; ver: string };
  /** 上次传成功的内容的摘要：一样就不传 */
  sent?: string;
  /** 每次上传写进文件的随机记号：上次成功的、正要传的。云端自己的文件上不是这两个，说明有人和我用了同一个编号 */
  nonce?: string;
  pending?: string;
  upAt?: number;
  /** 只有「学习包」这一类用（DECISIONS §165）：已经在云端的各版内容 → 知道它在那里的时间。不再有人用的凭它认出来、从云端删掉 */
  packs?: Record<string, number>;
}
const emptyCloudDocState = (): CloudDocState => ({ doc: emptyDoc(), started: false, seen: {} });
const CLOUD_DOC = 'cloudDoc:';
export function cloudDocStore(id: CloudCollectionId): Store<CloudDocState> {
  return new Store<CloudDocState>(`${CLOUD_DOC}${id}`, emptyCloudDocState, (v) => {
    const s = v as CloudDocState | undefined;
    const doc = parseDoc(s?.doc);
    return s && doc ? { ...emptyCloudDocState(), ...s, doc } : emptyCloudDocState();
  });
}
export interface CloudNotes {
  clashes: CloudClash[];
  /** 超过这一类的上限、云端有而这里没显示的条数 */
  hidden: number;
}

/** 换 Google 账号时选了"各存各的"：前一个账号的记录原样放在这里，换回来再拿出来。留在本机，进导出 */
export interface CloudStash {
  account: DriveAccount;
  at: number;
  dev?: string;
  /** 存储键 → 原样的内容 */
  data: Record<string, unknown>;
}
export function cloudStashStore(accountId: string): Store<CloudStash | null> {
  return new Store<CloudStash | null>(`cloudStash:${accountId}`, () => null);
}

export interface CloudSyncState {
  enabled: boolean;
  /** 这个浏览器的编号（随机生成，和你、和电脑都无关） */
  dev?: string;
  /** 这个浏览器叫什么（"Comet""Firefox"）：另一边显示用，你可以改 */
  label?: string;
  /** 本机这些记录是和哪个账号同步的。断开以后也记着：重新开启时换了账号才认得出来 */
  account?: DriveAccount;
  /** 现在授权的是另一个账号：停下等你选，什么都没传、没下载 */
  other?: DriveAccount;
  /** 正在同步（开始的时间） */
  runningAt?: number;
  lastOkAt?: number;
  /** 最近一次没成功：成功后清掉 */
  error?: { at: number; message: string; hint?: string; fix?: DriveFix };
  /** 这次同步里跳过的（别的都同步了） */
  problems?: string[];
  fails?: number;
  /** 自动重试等到什么时候 */
  nextAt?: number;
  /** 见过的浏览器：编号 → 名字、它最近一次上传的时间 */
  devices?: Record<string, { label: string; at: number }>;
  /** 浏览器自带的同步存储里那份术语表是哪个账号的（换过账号才有）：不是现在这个账号时，不再和它对 */
  glossaryOwner?: string;
}

/** 术语表还走不走浏览器自带的同步存储（DECISIONS §135、§146） */
export const glossarySharesSyncArea = (s: CloudSyncState): boolean => !s.glossaryOwner || s.glossaryOwner === s.account?.id;

export interface YouTubeAuthState {
  accessToken?: string;
  expiresAt?: number;
  scope?: string;
  /**
   * 刷新令牌（授权码流程拿到）：有它，访问令牌过期后在后台向 Google 换新的，不弹窗、不依赖浏览器里的 Google 登录。
   * 没有它的是旧版（隐式授权）记录，访问令牌过期后只能重新授权。
   */
  refreshToken?: string;
  /** 拿到这个刷新令牌的时间（Google 应用处于"测试"状态时，它 7 天后失效） */
  refreshIssuedAt?: number;
  /** Google 在响应里给了刷新令牌有效期（refresh_token_expires_in）时，它失效的时间 */
  refreshExpiresAt?: number;
  /** 首次交互授权的时间；有这条记录就算"已连接过"，断开时删除整条 */
  connectedAt: number;
  /** 最近一次续期被 Google 拒绝的时间（成功或重新授权后清除；网络问题不记） */
  renewFailedAt?: number;
  /** 那次失败的具体原因（Google 的错误码加一句人话），显示给你 */
  renewReason?: string;
  /** 续期失败后要你做的事：secret = 在设置页重新填 Client Secret（刷新令牌还在，不必重新授权）；缺省 = 重新授权 */
  renewFix?: 'secret';
}

/** 交互授权由后台执行，发起的页面可能已经关了：开始、结束与失败原因记在这里，界面重新打开后照样看得到 */
export interface AuthAttempt {
  startedAt: number;
  finishedAt?: number;
  error?: { message: string; hint?: string };
}

/** 后台任务状态：首次运行的日期（补算不早于它）、最近一次检查、失败记录（展示给用户，不静默） */
export interface JobState {
  firstDay?: string;
  lastRunAt?: number;
  lastMetadataAt?: number;
  failures: Record<string, JobFailure>;
}

export interface JobFailure {
  at: number;
  message: string;
  hint?: string;
  /** 自动试过几次 */
  attempts?: number;
  /** 到这个时间才再试（见 core/schedule.ts 的 nextJobRetry） */
  nextRetryAt?: number;
  /** 不再自动重试，等你手动再试 */
  gaveUp?: boolean;
}

export interface IntentCacheEntry {
  key: string;
  at: number;
  intent: Intent;
}

/** 导出时排除的键：API Key 与授权相关信息不进入导出文件。 */
export const EXPORT_EXCLUDED_KEYS = new Set<string>([stores.secrets.key, stores.youtubeAuth.key, stores.authAttempt.key, stores.cloudSync.key, stores.cloudNotes.key]);
/** 同步文档（cloudDoc:…）不导出：里面是记录本身的另一份，加上合并用的记号 */
export const isExported = (key: string): boolean => !EXPORT_EXCLUDED_KEYS.has(key) && !key.startsWith(CLOUD_DOC);

export function newId(prefix: string): string {
  const rand = crypto.getRandomValues(new Uint32Array(2));
  return `${prefix}_${Date.now().toString(36)}${rand[0]!.toString(36)}${rand[1]!.toString(36)}`.slice(0, 24);
}
