// 所有可调数值的唯一来源。逻辑代码不得散落魔法数字；用户可调的值在设置页覆盖。
// 外部事实（配额、计费）以 2026-10 官方文档为准，见 DECISIONS.md「外部事实核实」。

import type { FactorKey } from '../core/types';

/** YouTube Data API 配额（2026-06-01 起分桶）：search.list 单独计次，其他接口共用 units。 */
export const YOUTUBE_QUOTA = {
  /** search.list 默认每天 100 次，每次计 1（Search Queries 桶） */
  searchDailyCalls: 100,
  /** 其他接口默认每天 10,000 units */
  generalDailyUnits: 10_000,
  /** 配额在美国太平洋时间零点重置 */
  resetTimeZone: 'America/Los_Angeles',
} as const;

/** 每个 API 方法计入哪个桶、计多少。来源：官方配额计算器。 */
export const YOUTUBE_METHOD_COSTS = {
  'search.list': { bucket: 'search', cost: 1 },
  'videos.list': { bucket: 'general', cost: 1 },
  'channels.list': { bucket: 'general', cost: 1 },
  'subscriptions.list': { bucket: 'general', cost: 1 },
  'playlistItems.list': { bucket: 'general', cost: 1 },
} as const;

export type YtMethod = keyof typeof YOUTUBE_METHOD_COSTS;
export type QuotaBucket = (typeof YOUTUBE_METHOD_COSTS)[YtMethod]['bucket'];

export const YOUTUBE_LIMITS = {
  /** search.list / videos.list / channels.list 单页上限 */
  maxResultsPerPage: 50,
  /** videos.list?myRating=like 最多只能翻到最近 1000 条 */
  likedVideosHardMax: 1000,
} as const;

/** X 热点默认值的版本：2 = 不再自动花钱、每个主题读 10 条（2026-11-06） */
export const X_DEFAULTS_VERSION = 2;

export const DEFAULT_SETTINGS = {
  llm: {
    provider: 'anthropic' as 'anthropic' | 'openai',
    models: {
      anthropic: 'claude-opus-5-6',
      openai: 'gpt-6.1-sol',
    },
    /** 省钱模型：LLM_TASKS 里 tier 为 economy 的任务默认用它；留空 = 跟随上面的主模型 */
    economyModels: { anthropic: 'claude-haiku-5-5', openai: 'gpt-6-luna' },
    /**
     * 专用模型（DECISIONS §123）：LLM_TASKS 里 tier 为 dedicated 的任务用这里写的模型，不跟主模型、省钱模型走；
     * 留空 = 跟随主模型。只有这里列出的任务在设置页有"专用模型"这一档。
     * X 帖子解读：手动点、低频、要深度，默认直接用 Opus 5.6（OpenAI 没有另选，跟随主模型）。
     */
    taskModels: { xContext: { anthropic: 'claude-opus-5-6', openai: '' }, xAuthor: { anthropic: 'claude-sonnet-5-6', openai: '' } } as Partial<Record<LlmTask, Record<'anthropic' | 'openai', string>>>,
    /** 你把某个任务改成别的档位时记在这里（没写的按 LLM_TASKS 的默认档） */
    taskTiers: {} as Partial<Record<LlmTask, LlmTier>>,
    /** 每日大模型花费上限（美元，按本地日计；不含自动字幕，字幕有自己的预算） */
    dailyBudgetUsd: 0.5,
  },
  quota: {
    searchDailyCalls: YOUTUBE_QUOTA.searchDailyCalls as number,
    generalDailyUnits: YOUTUBE_QUOTA.generalDailyUnits as number,
    /** 单次口令最多几次 search.list（对应原规格"≤300 units"的本意） */
    searchCallsPerQuery: 3,
    /** 单次口令在通用桶最多花多少 units（videos.list / channels.list） */
    generalUnitsPerQuery: 50,
    /** 已用比例达到该值时提示 */
    warnRatio: 0.8,
  },
  search: {
    cacheTtlMinutes: 30,
    defaultResults: 10,
    expandedResults: 20,
    /** 留空表示不限定地区 */
    regionCode: '',
  },
  voice: {
    lang: 'zh-CN' as 'zh-CN' | 'en-US',
    preferLocal: true,
  },
  learning: {
    autoAdjustRanking: true,
    useUnderstandingCorrections: true,
  },
  profile: {
    likedVideosMax: 300,
  },
  tracking: {
    /** 在 youtube.com 读取本地播放器状态做观看追踪 */
    enabled: true,
    /** 瞥一眼：完成率 < 该值 */
    glanceCompletion: 0.15,
    /** 瞥一眼：有效观看 < 该秒数 */
    glanceSeconds: 30,
    /** 看完：完成率 ≥ 该值 */
    completeCompletion: 0.85,
  },
  summary: {
    enabled: true,
    /** 本地时间 HH:MM */
    time: '23:00',
    /** 近期学习目标（总结里"与近期目标的关联"据此撰写） */
    goals: '',
  },
  reminder: {
    enabled: true,
    /** 滚动窗口内娱乐占比 > 该值 */
    entertainmentRatio: 0.7,
    /** 且学习占比 < 该值 */
    learningRatio: 0.15,
    windowDays: 7,
    /** 两次提醒至少间隔天数 */
    minGapDays: 3,
    /** 窗口内有效观看少于该分钟数时不评估（避免看了两分钟就被提醒） */
    minTotalMinutes: 10,
  },
  weekly: {
    enabled: true,
    /** 0 = 周日 … 6 = 周六；在当天的每日总结时间生成 */
    weekday: 0,
  },
  x: {
    enabled: true,
    /** 每日 X 花费上限（美元，按 UTC 日计，与 X 的去重窗口一致） */
    dailyBudgetUsd: 0.5,
    /** 热点缓存小时数 */
    cacheHours: 6,
    minItems: 5,
    maxItems: 8,
    /** 打开"发现"页且缓存过期时自动刷新。默认关闭：花钱的读取只在你点"刷新"时发生（见 DECISIONS §48） */
    autoRefresh: false,
    /** 最多查几个兴趣主题 */
    maxTopics: 4,
    /** 每个主题读几条帖子（10–100）。10 是 X 允许的最小值，也正好是每个主题交给大模型的候选数 */
    postsPerTopic: 10,
    /** 这份默认值的版本：旧版存下的设置按 mergeSettings 迁移一次 */
    defaultsVersion: X_DEFAULTS_VERSION as number,
  },
  discovery: {
    enabled: true,
    /** 每周最多推荐几个新博主 */
    maxChannels: 5,
    /** 每周为此最多消耗几次 search.list */
    weeklySearchCalls: 8,
  },
  douban: {
    enabled: true,
    /** 打开"豆瓣"页、且当前条目的缓存已过期时自动读取一次 RSS */
    autoRefresh: true,
    /** 当前标签页打开的是 www.douban.com 上的条目或其评论 RSS 时，"豆瓣"页自动切到该条目（只读标签页地址） */
    followActiveTab: true,
    cacheMinutes: 30,
  },
  subtitles: {
    enabled: true,
    /**
     * 播放器显示"字幕不可用"时自动开始。默认关闭（用户 2026-11-01 要求）：每个视频都由你手动开启
     * （侧边栏"字幕"页或 Alt+Shift+S）。旧版的 autoStart（默认开）不再生效，见 mergeSettings。
     */
    autoStartNoCaptions: false,
    /** 每日字幕花费上限（美元，按本地日计）：语音转写 + 翻译 */
    dailyBudgetUsd: 1,
    /** 转写方式：浏览器自带的语音识别（免费；用户 2026-11-01 选为默认）或 OpenAI 转写 */
    asrEngine: 'browser' as SubtitleAsrEngine,
    /** 浏览器识别的语言：auto = 按视频的语言（中文按简体字识别） */
    browserLang: 'auto' as BrowserSpeechLang,
    /** 装了本地语音包时在本机识别（音频不离开电脑）；否则用 Chrome 的云端识别（音频发往 Google） */
    browserPreferLocal: true,
    /** OpenAI 语音转写模型（分段上传；转写方式选 OpenAI 时用） */
    asrModel: 'gpt-transcribe',
    translate: true,
    /** 第二行谁来译：Chrome 自带的本地翻译（免费，语言包在本机）或大模型（按量计费） */
    translationEngine: 'local' as SubtitleTranslationEngine,
    /** 第二行译成的语言 */
    targetLang: 'zh-CN' as SubtitleLang,
    /** 原文已经是目标语言时，第二行改译成的语言 */
    altTargetLang: 'en' as SubtitleLang,
    /** 字幕翻译用的模型：默认用更快更省的小模型（用户 2026-11-01 确认）；留空 = 用"1. 大模型"里当前提供商的模型 */
    translationModels: { anthropic: 'claude-haiku-5-5', openai: 'gpt-6-luna' },
    showSource: true,
    /** 字号倍数 */
    fontScale: 1,
  },
  /**
   * 多语字幕（用户 2026-11-02 批准的红线变更，见 DECISIONS §37）：把视频自带的几种 YouTube 字幕（CC）
   * 同时叠加在播放器里，一种语言一行，从上到下按 langs 的顺序。
   */
  multiCaptions: {
    enabled: true,
    /**
     * 有 YouTube 字幕的视频自动显示。默认关闭（用户 2026-11-06 要求）：只在你从侧边栏"字幕"页或按 Alt+Shift+C 开启时显示。
     * 旧版的 autoOn 不再生效，见 mergeSettings。
     */
    autoShow: false,
    /** 从上到下显示的语言（最多 MULTI_CC.maxLines 种）；original = 视频原声的语言 */
    langs: ['original', 'en', 'zh-Hans'] as string[],
    /** 你选的语言这个视频没有原生字幕时，用 YouTube 自带的自动翻译补上（标注"机翻"；用户 2026-11-02 选择） */
    autoTranslate: true,
    /** 字号倍数 */
    fontScale: 1,
  },
  /** 视频片段录制（用户 2026-11-01 批准的红线变更，见 DECISIONS §36）：只在你从侧边栏或快捷键开始后录制 */
  clips: {
    enabled: true,
    /** 把播放器里当时显示的字幕（TubeMuse 自动字幕、多语字幕、配音字幕或 YouTube 原生字幕）画进片段 */
    burnSubtitles: false,
    /** 停止后直接存进浏览器的下载文件夹；关掉则停止后由你点"保存" */
    autoSave: true,
    /** 单段时长上限（分钟）：片段在保存前全部在内存里 */
    maxMinutes: 10,
    /** 「录制片段」卡片里快进 / 后退的间隔（秒）：上次选的那一档或自定义的值，下次打开直接点（DECISIONS §110） */
    jumpSec: 60,
    /** 自定义间隔的输入框里，光写一个数时按什么单位算：秒或分钟；上次选的，下次打开还是它（DECISIONS §126） */
    jumpUnit: 'min' as 'sec' | 'min',
  },
  /**
   * 小红书网页版（用户 2026-11-03 要求，见 DECISIONS §40）：笔记卡片上显示发布时间；在页面上把博主 / 笔记收进 TubeMuse 并打标签。
   * 只读页面里已有的数据，不向小红书发任何请求；收藏只存在本机，不会在小红书上收藏或关注。
   */
  xhs: {
    enabled: true,
    /** 笔记卡片作者那一行、笔记详情的日期旁显示发布时间 */
    showTime: true,
    /** 笔记卡片封面、博主主页名字旁、笔记详情"关注"旁显示"收藏"按钮 */
    showSave: true,
    /**
     * 收藏的博主：打开 TA 的主页时，把页面数据里 TA 最新的几条笔记（标题、发布时间、链接）记在本机，列在侧边栏的博主卡片下
     * （用户 2026-12-03 要求，见 DECISIONS §97）。不向小红书发请求；关掉后不再记录，侧边栏也不显示
     */
    recordLatest: true,
  },
  /**
   * B 站（用户 2026-11-25 要求，见 DECISIONS §92）：视频页右侧"接下来播放"列表里每条视频显示发布时间；把视频收进 TubeMuse 并打标签。
   * 发布时间页面上没有，要向 B 站的公开接口（api.bilibili.com）查——"显示发布时间"勾着时才查（默认勾着），只发视频的 BV 号，不带 Cookie；
   * 收藏只存在本机，不会在 B 站上收藏、点赞、投币或关注。
   */
  bili: {
    enabled: true,
    /**
     * "接下来播放"列表里每条视频显示发布时间（侧边栏「B站」页的复选框）。默认勾着（用户 2026-11-25 验证后要求，DECISIONS §92）；
     * 取消勾选就不再向 B 站接口查
     */
    showPubdate: true,
    /** 列表里每条视频的封面左上角显示"收藏"按钮（悬停时出现，收藏后常驻） */
    showSave: true,
  },
  /**
   * Suno（用户 2026-12-05 要求，见 DECISIONS §98）：在 suno.com 上一键收藏播放条上的这首歌（按歌曲 ID 认版本），在侧边栏「Suno」页
   * 打标签、找回来、在 Suno 打开播放。页面脚本只读播放条，不发请求、不写页面；收藏只存在本机，不会在 Suno 上点赞、收藏或下载。
   */
  suno: {
    enabled: true,
  },
  /**
   * QQ 音乐（用户 2026-12-17 要求，见 DECISIONS §111）：在 QQ 音乐网页版（y.qq.com）的单曲页上，侧边栏「QQ」页一键把这首歌收进 TubeMuse、
   * 打标签，日后在「QQ」页点一下就在新标签页打开它。页面脚本只读单曲页上这首歌的歌名、歌手、专辑，不发请求、不写页面；
   * 收藏只存在本机，不会在 QQ 音乐上收藏、点赞或下载。
   */
  qqMusic: {
    enabled: true,
  },
  /**
   * Muse 聊天列表（用户 2026-12-21 要求，见 DECISIONS §115）：在 Muse 网页版上，页面脚本读左侧栏里的主聊天和各个旁聊
   * （标题、鼠标停上去时显示的日期）以及当前打开的这个聊天的最后一条消息，记在本机；侧边栏「Muse」页按更新时间列出全部聊天。
   * 脚本不发请求、不写页面、不点击；内容只存在本机。和「问 muse」（下面 muse 那一项）是两回事。（这段注释会被打进各个页面脚本，不要在这里写 Muse 的网址：构建时检查）
   */
  museChats: {
    enabled: true,
    /** 在 Muse 页面左侧一直显示会话列表（用户 2026-12-28 要求，DECISIONS §148）：侧边栏「Muse」页的单选按钮，默认不固定 */
    pinList: false,
  },
  /**
   * 「文章」（用户 2026-11-04 要求，见 DECISIONS §44）：读 Gmail 里当前打开的文章汇总邮件，用大模型给每篇打 0–10 分，一键收藏。
   * 只在侧边栏「文章」页开着时读邮件；只有你点"评估"才把文章的标题、摘要和元数据发给大模型。
   * 2026-12-30 起也读当前打开的 Hacker News 条目列表，同样点了才翻译、评估（DECISIONS §157）。
   */
  email: {
    enabled: true,
  },
  /** 「问 muse」（DECISIONS §60、§63） */
  muse: {
    /**
     * 在 YouTube 上点「问 muse」时，自动取这个视频自带的字幕 / 转写（位置前后 30 秒）。
     * 原生字幕关着时要让播放器短暂打开一次字幕才取得到（会闪一下）；关掉这一项就只用已经读到的字幕。
     */
    fetchCaptions: true,
  },
  /**
   * 小宇宙（用户 2026-11-13 要求，见 DECISIONS §72）：单集页的中英字幕、字幕下载、收藏、收听记录、片段快照。
   * 字幕要读这一集的公开音频文件（media.xyzcdn.net），转写与校对 / 翻译的花费记在"字幕 $"里，与自动字幕共用每日预算。
   */
  xyz: {
    enabled: true,
    /** 转写方式：OpenAI（默认，用户 2026-11-13 选择：质量明显好于系统自带的实时字幕）或浏览器自带的语音识别（免费，只能按 1 倍速边放边认） */
    asrEngine: 'openai' as SubtitleAsrEngine,
    /** 打开单集页就开始出字幕。默认关闭：花钱的转写由你点"开始字幕"或按 Alt+Shift+S 开始 */
    autoStart: false,
    /** 用大模型校对转写（改错字、补标点、统一人名术语）并译出另一种语言：中文播客出英文，英文播客出中文 */
    polish: true,
    /** 边听边转写时最多提前多少秒（暂停时转写到这里就停，不一下子把整集都花掉） */
    lookaheadSec: 120,
    /** 页面上的字幕层显示什么 */
    display: 'bilingual' as 'bilingual' | 'zh' | 'en' | 'off',
    /** 字幕层字号倍数 */
    fontScale: 1,
    /** 记下在小宇宙上听了什么（只在本机） */
    tracking: true,
    /**
     * 关注的节目（用户 2026-11-30 要求，见 DECISIONS §94）：打开侧边栏「小宇宙」页时自动读这些节目的公开节目页，列出各自最新的几集。
     * 关掉后不自动读（一个请求都不发），只在你点"刷新"时读；已经读到的照样显示。
     */
    followAutoRefresh: true,
  },
  /**
   * 中文配音（用户 2026-11-13 要求，见 DECISIONS §74）：给 YouTube 视频关联一个本地 .m4a，开启后在播放页叠加播放，
   * 跟随视频的播放、暂停、拖动与倍速，加上你手动设的偏移；开启时原声降 20%–40%（originalDuckPct，默认 20%）。音频只存在本机（IndexedDB），不发任何网络请求。
   */
  dub: {
    enabled: true,
    /** 打开有中文配音的视频时提示（工具栏图标上的"中"、侧边栏顶部的一行）；配音本身仍要你点"开启" */
    prompt: true,
    /** 保存完整双语视频时带上原声字幕（英文原文），写成视频里一条可以开关的字幕轨（DECISIONS §84） */
    exportSubtitles: true,
    /**
     * 配音开着时原声降多少（百分比；用户 2026-11-29 要求可选，见 DECISIONS §93）：范围与步长见 DUB.duck，在侧边栏「配音」页「原声」一行选，
     * 对所有视频生效。播放时听到的、片段录下的双语混音、"保存完整双语视频"里的原声都按它
     */
    originalDuckPct: 20,
    /**
     * 配音字幕（用户 2026-11-18 要求，见 DECISIONS §86）：配音开着、这个配音有字幕时，在视频画面底部显示配音此刻说到的那一句
     * （按配音实际放到的位置，不按视频时间）。样式在侧边栏「配音」页调，对所有视频生效
     */
    subtitles: {
      /** 显示配音字幕（每个配音的字幕要你给它：选字幕文件、从配音音频识别（DECISIONS §91），或用小宇宙里已经生成的那一集） */
      show: true,
      /** 字体：见 DUB_SUB_FONTS */
      font: 'sans' as DubSubFont,
      /** 字号倍数（基准随播放器高度变，和另两层字幕一样） */
      scale: 1,
      /** 文字颜色（#rrggbb） */
      color: '#ffffff',
      /** 背景色（#rrggbb）与不透明度（0 = 没有背景，1 = 不透明） */
      background: '#080808',
      backgroundOpacity: 0.72,
      bold: false,
      /** 文字描边（背景很淡或没有背景时看得清） */
      outline: true,
      /** 在默认位置（控制栏上方）之上再抬高多少：占播放器高度的百分比 */
      raisePct: 0,
    },
  },
  /**
   * X 上下文解读（2026-12-21 新增，用户要求，见 DECISIONS §118）：在 X 首页时间线和帖子页（2026-12-24 起，DECISIONS §133）的每张帖子卡片上贴一个类型徽章
   * （独立帖 / 回复 / 引用 / 转帖 / 串帖中段 / 串帖续帖 / 未知，只看页面结构；转帖、里面那一条的类型、引用可以并排，DECISIONS §127、§132），放一个「解读」按钮。
   * 只有你点某一条的「解读」时，才把那一条的正文、作者和页面上读得到的引用原帖、回复对象、同一串里相邻的帖子发给大模型（要花钱）。
   * 页面脚本不点 X 的任何按钮，除 replyPreview 那一种外不发请求；关掉后徽章和按钮都不再出现，也不再读时间线。
   * authorBackground（2026-12-22 新增，用户要求，见 DECISIONS §124）：解读时另外联网搜索这条帖子的作者是谁、什么来头、公开的口碑如何，
   * 作为第四项「作者背景」显示。只把作者的显示名和 @用户名交给大模型自带的联网搜索（另收搜索费）；关掉后回到三项解读、不联网。
   * replyPreview（2026-12-24 新增，用户要求，见 DECISIONS §128）：鼠标在「回复」徽章上停一会儿，弹出它回复的那一条。先用这一页上滚动经过的卡片，
   * 没有才由页面脚本向 x.com 取一次这条回复的帖子页（不带帖子内容、不用 Key、不走付费 API）；关掉后页面脚本一个请求都不发。
   * hideAds（2026-12-24 新增，用户要求，见 DECISIONS §131）：时间线上的广告卡整张折叠、不占高度。没有帖子链接、而且作者栏右边有「广告」标记，
   * 两条都满足才藏；关掉立即恢复。
   * hoverTranslate（2026-12-24 新增，用户要求，见 DECISIONS §134）：鼠标在一张外文帖子的卡片上停一会儿，旁边弹出正文的译文。只用 Chrome 自带的
   * 本机翻译，文字不离开电脑；关掉后不读、不译、不弹。translateTo 是译成哪种语言（Translator API 的代码），translateDelayMs 是停多久才弹。
   * highlightTerms（2026-12-24 新增，用户要求，见 DECISIONS §137）：译文里按术语表换上的译法加底色；只管浮层和「存为 PNG」里怎么显示，关掉不影响译文。
   * slangHint（2026-12-24 新增，用户要求，见 DECISIONS §138）：译完看原文里有没有像俚语、机器多半译不准的词，有就在译文下面提醒一行，给「查 UD」和「解释」。
   * 判定在本机，不发请求；只有你点「解释」时才把那一条发给解读用的大模型。关掉后不判定、不提醒。
   * translateLlm（2026-12-26 新增，见 DECISIONS §142）：Firefox 没有本机翻译，你打开这一项，悬停翻译就改用你填了 Key 的那个大模型（省钱模型，
   * 受每日上限约束）：停满时间的那一条的正文会发给它。默认关；有本机翻译的浏览器（Chrome 版）不看这一项，照旧只在本机译。
   */
  xContext: {
    enabled: true,
    authorBackground: true,
    replyPreview: true,
    hideAds: true,
    hoverTranslate: true,
    translateTo: 'zh',
    translateDelayMs: 600,
    highlightTerms: true,
    slangHint: true,
    translateLlm: false,
  },
  /**
   * 故事（2026-11-18 新增，用户要求，见 DECISIONS §88）：读你停留的新闻 / 帖子页面，联网调研它的来龙去脉。
   * 读页面只在你点「读这个页面」（或右键菜单、快捷键）时发生；调研要花钱，只在你点「调研」时发生
   */
  story: {
    enabled: true,
    /** 一次调研最多让大模型搜索几次（每次搜索另收费，见 WEB_SEARCH_USD_PER_CALL） */
    maxSearches: 5,
    /** 同一个页面多少小时内再打开，直接显示上次的调研结果、不再花钱（可以点"重新调研"） */
    cacheHours: 12,
  },
  /**
   * 换声（2026-12-07 新增，用户要求，见 DECISIONS §103）：把黑名单里的说话人的声音换成你选的合成音色，别人的原声不动。
   * 声音只交给这台电脑上的伴随服务（127.0.0.1）处理，不发往任何云端；伴随服务没启动时原声照常。
   * 开关不在这里：在侧边栏「换声」页对当前标签页开 / 关（刷新页面即关）。
   */
  voiceSwap: {
    enabled: true,
    /** 画面和声音一起延后多少秒（给识别和换声留时间）；范围与步长见 VOICE_SWAP.delay */
    delaySec: 4,
    /** 认人的严格程度：strict 更不容易把别人换错，loose 更不容易漏掉；各档的阈值见 VOICE_SWAP.thresholds */
    sensitivity: 'normal' as 'strict' | 'normal' | 'loose',
    /** 延后的画面最高多少线（存几秒的画面要占内存，越高越占）；可选值见 VOICE_SWAP.frame.heights */
    frameHeight: 720,
    /** 正在替换时，在画面左上角写"换声 · 原说话人" */
    badge: true,
  },
  /** 侧边栏界面偏好 */
  ui: {
    /** 导航栏（找片、发现…）固定在头部下方，往下滚动时保持可见；默认随页面滚动 */
    pinNav: false,
    /** 侧边栏整体缩放的百分比（头部、导航栏和各页内容一起缩放）；可选的档位见 UI_ZOOM（DECISIONS §80） */
    zoom: 100,
  },
};

/**
 * 侧边栏缩放（DECISIONS §80）。档位和浏览器自己的页面缩放一致，用起来不用重新适应；
 * 缩小是为了一屏看到更多，放大是为了看清某一处。
 */
export const UI_ZOOM = {
  /** 可选的档位（百分比，从小到大）；放大 / 缩小一次走一档 */
  levels: [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200],
  /** 默认（"恢复"回到的）档位 */
  default: 100,
  /** Ctrl + 滚轮：累计滚过这么多像素走一档（鼠标滚轮一格约 100；触控板的细碎滚动攒够了才走） */
  wheelStepPx: 100,
  /** Ctrl + 滚轮：停了这么久（毫秒）之后，之前没攒够一档的零头作废 */
  wheelIdleMs: 250,
} as const;

/**
 * 侧边栏顶部的当日日期（DECISIONS §102）。Firefox 上写在浏览器自己的侧边栏标题栏里（"TubeMuse"后面），
 * 那一栏放不下时浏览器用省略号截断，页面顶部就补一行完整的——放不放得下靠下面两个数估。
 */
export const TODAY_BAR = {
  /** 多久看一次日期变了没有（毫秒）；零点那一刻另有定时。电脑睡过零点、定时器晚到时靠它补上 */
  recheckMs: 60_000,
  /** Firefox 侧边栏标题的字体（Firefox 161 实测：700 15px，系统无衬线字体），用来估标题有多宽 */
  firefoxTitleFont: '700 15px sans-serif',
  /** Firefox 侧边栏标题栏里标题以外占掉的宽度（左右留白 + 关闭按钮；Firefox 161 实测 64，留一点余量） */
  firefoxTitleChromePx: 72,
} as const;

/** 配音字幕可选的字体（代码 → 显示名与 CSS 字体族；都是系统里常见的字体，没有就落到同一类的默认字体，不加载网络字体） */
export const DUB_SUB_FONTS = {
  sans: { label: '黑体（默认）', css: '"YouTube Noto", Roboto, "Noto Sans SC", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif' },
  serif: { label: '宋体', css: '"Songti SC", "Noto Serif SC", "Noto Serif CJK SC", "Source Han Serif SC", SimSun, serif' },
  kai: { label: '楷体', css: '"Kaiti SC", STKaiti, KaiTi, "AR PL UKai CN", "Noto Serif SC", serif' },
  round: { label: '圆体', css: '"Yuanti SC", YouYuan, "Hiragino Maru Gothic ProN", "Noto Sans SC", "Microsoft YaHei", sans-serif' },
  mono: { label: '等宽', css: 'ui-monospace, "SF Mono", Menlo, Consolas, "Noto Sans Mono CJK SC", "Microsoft YaHei", monospace' },
} as const;
export type DubSubFont = keyof typeof DUB_SUB_FONTS;

export type SubtitleAsrEngine = 'browser' | 'openai';
export type SubtitleTranslationEngine = 'local' | 'llm';

/** 浏览器识别可选的语言（代码 → 显示名）；识别结果的字形跟语言走：zh-CN 出简体，zh-TW 出繁体 */
export const BROWSER_SPEECH_LANGS = {
  auto: '自动（按视频的语言）',
  'zh-CN': '中文（简体字）',
  'zh-TW': '中文（繁体字，台湾）',
  'yue-Hant-HK': '粤语（繁体字）',
  'en-US': 'English',
  'ja-JP': '日本語',
  'ko-KR': '한국어',
} as const;
export type BrowserSpeechLang = keyof typeof BROWSER_SPEECH_LANGS;

/** 双语字幕可选的翻译目标语言（代码 → 显示名） */
export const SUBTITLE_LANGS = {
  'zh-CN': '简体中文',
  'zh-TW': '繁體中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
} as const;
export type SubtitleLang = keyof typeof SUBTITLE_LANGS;

/** 自动字幕的内部参数 */
export const SUBTITLES = {
  /** 采样率：AudioContext 直接重采样到 16 kHz 单声道，上传 16-bit WAV */
  sampleRate: 16_000,
  /** VAD 帧长（秒） */
  frameSec: 0.03,
  /** 帧能量（RMS）高于该值且高于底噪 noiseFactor 倍才算有人声 */
  minSpeechRms: 0.008,
  noiseFactor: 2.5,
  /** 说话前保留的一小段（秒），避免切掉第一个字 */
  prerollSec: 0.2,
  /** 停顿这么久算一句话说完 */
  pauseSec: 0.45,
  /** 片段短于该秒数时，再等一会儿看能否和下一句合并 */
  minSegmentSec: 1.5,
  /** 停顿超过该秒数时，短片段也直接上传 */
  longPauseSec: 1.0,
  /** 片段最长秒数：连续说话时在最安静处切开（决定第一次观看时字幕最多晚多久） */
  maxSegmentSec: 7,
  /** 片段里人声少于该秒数视为咳嗽/杂音，不上传、不花钱 */
  minSpeechSec: 0.3,
  /** 播放进度与音频节奏偏差超过该秒数，视为拖动/跳转：丢弃当前片段 */
  seekToleranceSec: 1.2,
  /** 新片段与已有字幕重叠超过该比例就不再识别（回看不重复花钱） */
  coveredRatio: 0.5,
  /** 字幕结束后再停留多久 */
  lingerSec: 0.8,
  /** 第一次观看时字幕晚于语音出现：晚到的字幕至少显示这么久 */
  liveMinShowSec: 2.5,
  /** 晚到超过该秒数的字幕不再即时显示（回看时仍按时间轴显示） */
  liveMaxLagSec: 20,
  /** 发给转写模型的前文（提高连贯性）最多多少字 */
  asrPromptChars: 200,
  /** 翻译时附带的前几句原文（只作上下文） */
  translationContextCues: 3,
  cueMaxChars: 400,
  /** 同时在途的识别请求上限（超过时跳过并提示） */
  maxInFlight: 4,
  /** 被限流且服务方没说等多久时：从这么久开始，每次翻倍，最多等到 backoffMaxMs */
  backoffBaseMs: 5_000,
  backoffMaxMs: 60_000,
  /** 本地最多保留多少个视频的字幕 */
  maxVideosKept: 100,
  /** 翻译一句的预估 token：预算护栏按此预留（偏保守），实际按返回的用量记账 */
  translationEstimate: { inputTokens: 700, outputTokens: 400 },
  translationMaxOutputTokens: 2_000,
  /** Chrome 本地翻译最多等多久（模型加载、翻一句）：语言包有问题时 Chrome 可能一直不回应 */
  localTranslateTimeoutMs: 15_000,
  /** 下载语言包最多等多久 */
  localPrepareTimeoutMs: 300_000,
  /** 设置页"一小时约花多少"的估算：一句的典型用量、平均每几秒一句 */
  translationTypical: { inputTokens: 350, outputTokens: 150, secondsPerCue: 5 },
  // ── 浏览器识别 ──
  /** 识别结果边听边改：一段文字这么久不再变化才算定稿 */
  liveStableMs: 1_200,
  /** 识别结果比说话晚多少秒（据此估算每个字在视频里的时间） */
  liveLatencySec: 0.7,
  /** 一行字幕的长度：中日韩按字数，其他按字符数 */
  liveLineChars: { cjk: 16, latin: 42 },
  /** 一句定稿后太长时按这个长度再切 */
  liveMaxChars: { cjk: 24, latin: 72 },
  /** 停顿这么久（视频秒），不满一行也先定稿 */
  liveIdleCommitSec: 1.6,
  /** 屏幕上滚动显示的最近文字最多多长 */
  liveTailChars: { cjk: 30, latin: 84 },
  /** 刚定稿的那行在多少秒内仍和后面的新字一起显示 */
  liveRecentSec: 5,
  /** 识别会话很快就意外结束时，重启前等待：从这么久开始翻倍，最多 recognitionRestartMaxMs */
  recognitionRestartBaseMs: 1_000,
  recognitionRestartMaxMs: 15_000,
} as const;

/** 语音转写单价（美元/分钟；2026-11 OpenAI 定价页）。没列出的模型按最贵的实时转写价保守估算。 */
export const ASR_PRICES_PER_MINUTE: Record<string, number> = {
  'gpt-transcribe': 0.0045,
  'gpt-live-transcribe': 0.017,
  'gpt-4o-transcribe': 0.006,
  'gpt-4o-mini-transcribe': 0.003,
  'whisper-1': 0.006,
};
export const ASR_UNKNOWN_PRICE_PER_MINUTE = 0.017;

/**
 * 文本模型单价（美元/百万 token，输入/输出；2026-11 官方定价页，Claude 5.6 两个型号 2026-12-22 核实）。
 * 没列出的模型按最贵的一档保守估算。
 */
export const LLM_PRICES_PER_MTOK: Record<string, { input: number; output: number }> = {
  'claude-fable-5-1': { input: 10, output: 50 },
  'claude-opus-5-6': { input: 4, output: 20 },
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-sonnet-5-6': { input: 2, output: 10 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'gpt-6-astra': { input: 10, output: 50 },
  'gpt-6.1-sol': { input: 2, output: 10 },
  'gpt-6.1-terra': { input: 1, output: 5 },
  'gpt-6-luna': { input: 0.1, output: 0.5 },
};
export const LLM_UNKNOWN_PRICE_PER_MTOK = { input: 10, output: 50 } as const;

/**
 * 大模型服务方自带的联网搜索，每次搜索另收的钱（美元；搜到的网页内容另按输入 token 计费）。
 * Anthropic：web search 工具 $10 / 1,000 次，出错的那次不收（platform.claude.com 文档，2026-11-18 核实）；
 * OpenAI：Responses API 的 web_search 工具 $10 / 1,000 次，只有 search 动作收费（developers.openai.com 定价页，2026-11-18 核实）。
 */
export const WEB_SEARCH_USD_PER_CALL = { anthropic: 0.01, openai: 0.01 } as const;

/**
 * X API（2026-11 官方邮件与公告核实；按返回的资源条数计费，同一资源在同一 UTC 日内只计一次）。
 * 2026-11-22 起 expansions 带回来的对象也按这个价计费。热点只要帖子本身，不发 expansions（x-client.ts 有测试守着）。
 */
export const X_API = {
  pricing: {
    postRead: 0.005,
    userRead: 0.01,
    mediaRead: 0.005,
    pollRead: 0.005,
    placeRead: 0.005,
    trendsRequest: 0.01,
  },
  /** 按量付费账号的 recent search 查询串上限 */
  maxQueryChars: 512,
  minResults: 10,
  maxResults: 100,
  /** 只看最近多少小时的帖子 */
  lookbackHours: 24,
  /** 每个主题交给 LLM 的候选帖子数 */
  candidatesPerTopic: 10,
  postTextChars: 280,
  /** 一次请求最多等多久：挂住的请求不能一直占着"同一时间只刷新一次"的锁 */
  timeoutMs: 30_000,
} as const;

export const DISCOVERY = {
  /** 只看最近多少天发布的视频（找"活跃"的博主） */
  lookbackDays: 30,
  /** 最近推荐过的频道多少周内不再推荐 */
  cooldownWeeks: 4,
  /** 每次运行最多为多少个候选频道读取最近上传（每个 1 unit） */
  maxCandidatesToInspect: 10,
  generalUnitBudget: 40,
} as const;

/** 豆瓣评论 RSS 阅读器 */
export const DOUBAN = {
  /** 首次使用时预置的条目（可删除） */
  defaultSubjects: [{ id: '35299923', title: '白衣逆行者' }],
  maxSubjects: 20,
  /** 跟随标签页看过、但没订阅的条目，最多保留几份缓存（来回切换时不必反复请求豆瓣） */
  transientFeedsKept: 5,
  /** 评价词 → 星级（豆瓣五档） */
  ratingStars: { 力荐: 5, 推荐: 4, 还行: 3, 较差: 2, 很差: 1 } as Record<string, number>,
} as const;

/** 收藏的标签（小红书、文章共用，见 core/collection.ts） */
export const TAGS = {
  /** 每条收藏最多几个标签、每个标签最多几个字 */
  maxPerItem: 20,
  maxChars: 20,
} as const;

/** 小红书：笔记发布时间与收藏 / 标签（见 DECISIONS §40） */
export const XHS = {
  /**
   * 笔记 ID 前 8 位十六进制是创建时刻（Unix 秒）。早于这个时间或晚于"现在 + futureSlackMs"的不认（小红书 2013 年上线）。
   * 2026-11-03 实测 6 篇：4 篇与页面数据里的发布时间一秒不差，2 篇早 2–3 小时（定时 / 审核后发布），所以界面标"≈"
   */
  idTimeMin: Date.UTC(2013, 0, 1),
  futureSlackMs: 2 * 24 * 3_600_000,
  maxTagsPerItem: TAGS.maxPerItem,
  maxTagChars: TAGS.maxChars,
  /** 笔记、博主各自最多收藏多少条 */
  maxItems: 5000,
  titleMaxChars: 200,
  nameMaxChars: 60,
  /** 收藏弹窗里"常用标签"最多列几个 */
  suggestTags: 12,
  /** 页面内助手（读页面数据里的发布时间）多久没应答算不可用 */
  bridgeTimeoutMs: 1500,
  /** 页面内容变化后多久重新扫一遍卡片（合并虚拟列表滚动时的大量变化） */
  scanDelayMs: 120,
  /** 有新卡片时最多多久重读一次页面数据（页面内助手每次最多读多少条见 core/xhs-protocol.ts） */
  timesRefreshMs: 800,
  /** 收藏的博主卡片下列出 TA 最新的几条笔记（DECISIONS §97） */
  latestShown: 5,
} as const;

/** B 站：推荐列表的发布时间与收藏 / 标签（见 DECISIONS §92） */
export const BILI = {
  /** B 站 2009 年 6 月上线：早于这个时间、或晚于"现在 + futureSlackMs"的发布时间不认 */
  pubdateMin: Date.UTC(2009, 5, 1),
  futureSlackMs: 2 * 24 * 3_600_000,
  /** 收藏最多多少个视频 */
  maxItems: 5000,
  titleMaxChars: 200,
  nameMaxChars: 60,
  /** 时长（秒）上限：再长的不认（B 站最长的合集也就几十小时） */
  maxDurationSec: 1_000_000,
  /** 收藏弹窗里"常用标签"最多列几个 */
  suggestTags: 12,
  /** 页面内容变化后多久重新扫一遍卡片（合并"展开"、站内跳转时的大量变化） */
  scanDelayMs: 150,
  /**
   * 发布时间的接口：x/article/cards?ids=BV…,BV…（2026-11-25 实测：不带 Cookie、不带 Referer 也能读，一次 40 个照常返回，
   * 认不出的 ID 直接不出现在结果里）。一次最多查这么多个
   */
  cardsBatch: 40,
  /** 一个页面一次最多问后台多少个视频（推荐列表展开后是 40 个） */
  maxIdsPerAsk: 80,
  /** 两次请求之间至少隔多久（同一时间只有一个请求在路上） */
  minIntervalMs: 1000,
  /** 被 B 站拦了（HTTP 412 / 429、code -412 / -352 / -509）或网络出错后，多久之内不再请求 */
  backoffMs: 5 * 60_000,
  /** 本机最多记多少个视频的发布时间（发布时间不会变，查过的不再查；满了先丢最早查的） */
  cacheMax: 5000,
  /** 接口里查不到的视频（删了、不公开、番剧）多久之后再查一次 */
  absentRetryMs: 24 * 3_600_000,
  /**
   * 页面脚本：列表里的视频这么久没再变才去查（打开页面后 B 站可能马上把服务端渲染的那批换成为你推荐的另一批，
   * 跳到别的视频时也是一张张换内容）：免得为马上就被换掉的那批白查一次。最多等 settleMaxMs
   */
  settleMs: 800,
  settleMaxMs: 3000,
  /** 页面脚本：查发布时间失败后多久再试（后台在退避时会直接说明，不会真的发请求） */
  retryMs: 30_000,
  /** 发布时间在这之内显示"N 小时前 / N 天前"，再早的显示日期 */
  relativeDays: 30,
  /**
   * 分 P 视频每一 P 的上传时间（x/player/pagelist?bvid=…，一次给出全部分 P 的 ctime；2026-11-25 实测）：
   * 记多久（之后 UP 主可能又加了几 P）、最多记多少个视频、一个视频最多记多少 P
   */
  partsTtlMs: 12 * 3_600_000,
  partsCacheMax: 100,
  maxParts: 5000,
} as const;

/** Suno：播放条上这首歌的收藏与标签（见 DECISIONS §98） */
export const SUNO = {
  /** 收藏最多多少首 */
  maxItems: 5000,
  titleMaxChars: 200,
  nameMaxChars: 60,
  /** 时长（秒）上限：再长的不认（Suno 生成的歌几分钟，上传的音频也到不了这么长） */
  maxDurationSec: 4 * 3600,
  /** 页面脚本：标签页在前台时多久看一眼播放条（换歌、播放 / 暂停时另外马上看一眼） */
  pollMs: 1000,
  /** 列表里显示的歌曲 ID 前几位（同名的几个版本靠它和时长、封面分开） */
  shortIdChars: 8,
  /**
   * 「下载歌词」（DECISIONS §113）：页面脚本交来的歌词最多多少字，再长就不像一首歌的歌词（多半是读错了地方），不下载、说明原因。
   * Suno 的歌词框本身限几千字（2026-12 的 v4.5 / v5 约 5000 字），这里留足余量
   */
  lyricsMaxChars: 50_000,
  /** 「下载歌词」：页面脚本隔这么久再读一遍，两遍一样才交出去（站内换歌换到一半时不存） */
  lyricsSettleMs: 300,
  /** 「下载歌词」：替用户点了歌词末尾的"… More"之后，最多等这么久让它展开；过了就照实说、不存半截 */
  lyricsExpandTimeoutMs: 2000,
  /** 「下载歌词」：等展开时隔这么久看一眼 */
  lyricsExpandPollMs: 50,
  /**
   * 「下载 Style」（DECISIONS §160）：Styles 栏的文字最多多少字，再长就不像一段 Style（多半是读错了地方），不下载、说明原因。
   * Suno 的 Style 框本身限约一千字（另有"排除"的那些也显示在这一栏里），这里留足余量
   */
  styleMaxChars: 10_000,
  /** 「下载 Style」：页面脚本隔这么久再读一遍，两遍一样才交出去（站内换歌换到一半时不存） */
  styleSettleMs: 300,
  /** 「下载 Style」：替用户点了 Styles 末尾的"… More"之后，最多等这么久让它展开；过了就照实说、不存半截 */
  styleExpandTimeoutMs: 2000,
  /** 「下载 Style」：等展开时隔这么久看一眼 */
  styleExpandPollMs: 50,
} as const;

/** 「Muse」页：Muse 网页版的聊天列表（见 DECISIONS §115） */
export const MUSE_CHATS = {
  /** 本机最多记多少个聊天（再多时丢掉最久没更新、左侧栏里也已经不见的） */
  maxChats: 2000,
  /** 页面脚本一次最多交多少行左侧栏 */
  maxRows: 1000,
  titleMaxChars: 300,
  /** 左侧栏一行里最多看几段文字、每段最长多少字（标题之外只为了找那个日期） */
  maxRowTexts: 12,
  rowTextMaxChars: 300,
  /** 最后一条消息最多存多少字；更长的截断并在界面上注明 */
  lastMaxChars: 4000,
  /** 页面脚本：页面有变化后隔这么久看一眼（合并连续的变化，例如回复正在一个字一个字出来） */
  debounceMs: 800,
  /** 页面脚本：标签页在前台时另外隔这么久看一眼（站内换聊天不重新加载页面；"5 分钟前"这类日期也会自己变） */
  pollMs: 2000,
  /** 最后一条消息连着这么久没再变，才当它读完整了交出去（加载到一半、回复还在出字时不存半截） */
  settleMs: 1500,
  /** 认出了最后一条消息、但它没有读得到的文字（语音、图片、文件；或回复刚开始、还没出字）：连着这么久都这样才交出去（毫秒） */
  blankSettleMs: 5000,
  /** 左侧栏的旁聊不带网址时：你在左侧栏按下某一行之后这么久之内网址换成了另一个会话，就把那一行和它对上 */
  pressBindMs: 5000,
  /** "亲眼看到有新消息"：聊天里的内容先连着这么久没变（加载完了），之后再多出来的才算新消息 */
  armMs: 3000,
  /** 页面刚回到前台、或电脑刚睡醒后的这段时间里多出来的消息不算"刚刚的新消息"（多半是补收的旧消息） */
  wakeHoldMs: 15_000,
  /** 两次查看之间隔了这么久，就当电脑睡过一觉 */
  wakeGapMs: 10_000,
  /** "亲眼看到有新消息"最多隔这么久向后台报一次（回复出字时一直在变） */
  liveReportMs: 10_000,
  /** 「逐个读一遍」：每个聊天最多等这么久；读不到就跳过、照实说 */
  walkPerChatMs: 15_000,
  /** 「逐个读一遍」：等的时候隔这么久看一眼本机存储 */
  walkPollMs: 300,
  /** 列表里没读到标题的聊天，显示会话 ID 的前几位 */
  shortIdChars: 8,
  /** 更新时间只知道落在一段时间里时（Muse 左侧栏写的是"1h"这类相对时间）：这一段不超过这么长才显示 HH:MM，再粗（"1d"）就只显示日期 */
  clockMaxSpanMs: 3_600_000,
  /** 这一段超过这么长，显示出来的 HH:MM 就标成"推算的"（下面一道虚线，鼠标停上去写着可能的范围） */
  clockApproxSpanMs: 120_000,
  /** 页面上写的钟点（"今天 14:05"）比现在还晚这么多就不信它，只记日子 */
  clockFutureMs: 120_000,
} as const;

/** 固定在 Muse 页面左侧的会话列表（见 DECISIONS §148） */
export const MUSE_PIN = {
  /** 那一列占"图标栏右边剩下的宽度"的多少，最窄、最宽多少像素 */
  share: 0.36,
  minWidth: 150,
  maxWidth: 300,
  /** 页面最左边那条图标栏最宽多少像素（更宽的不当它是图标栏） */
  railMax: 120,
  /** 页面有变化后隔这么久看一眼；标签页在前台时另外隔 pollMs 看一眼 */
  debounceMs: 200,
  pollMs: 1500,
  /** 点了固定列表里的一行：等 Muse 自己的列表打开、等那一行出现、等网址换过去，各最多这么久 */
  openMs: 2500,
  rowMs: 1000,
  navMs: 2500,
  stepMs: 50,
  /** "没能打开"这类提示显示多久 */
  noteMs: 10_000,
} as const;

/** QQ 音乐：单曲页上这首歌的收藏与标签（见 DECISIONS §111） */
export const QQ_MUSIC = {
  /** 收藏最多多少首 */
  maxItems: 5000,
  titleMaxChars: 200,
  /** 一首歌最多记几位歌手、每位的名字最长多少字 */
  maxSingers: 10,
  nameMaxChars: 60,
  albumMaxChars: 200,
  /** 页面脚本：标签页在前台时多久看一眼（站内换歌不重新加载页面；页面上有变化时另外马上看一眼） */
  pollMs: 1000,
} as const;

/** 「文章」：文章汇总邮件的解析、评分与收藏（见 DECISIONS §44）；分批、分档、上限也管 HN 的条目 */
export const EMAIL = {
  /** 少于这么多篇就不算文章汇总（普通邮件里偶尔有一两个长链接） */
  minArticles: 2,
  /** 一封邮件最多列多少篇 */
  maxArticles: 60,
  /** 一次最多读邮件正文里多少个文字 / 图片节点（邮件再长也不卡页面） */
  maxNodes: 8000,
  titleMaxChars: 240,
  excerptMaxChars: 400,
  nameMaxChars: 80,
  reasonMaxChars: 120,
  /** 发给大模型的摘要最多多少字（数据最小化） */
  promptExcerptChars: 240,
  /** 一次请求最多评多少篇：更长的汇总分批，先评完的先显示 */
  batchSize: 20,
  /** 分档：≥ read 值得精读；≤ skip 建议跳过；其余一般 */
  bands: { read: 7, skip: 3 },
  /** 最多缓存多少篇的评分（同一篇隔天再出现时不再花钱） */
  maxScores: 2000,
  /** 总体结论每一段最多多少字（大模型写得再长也只留这么多） */
  verdictMaxChars: 300,
  /** 写总体结论时每篇标题最多发多少字（分数和理由才是这一步的主要依据） */
  verdictTitleChars: 100,
  /** 最多留多少封邮件的总体结论 */
  maxVerdicts: 200,
  /** 最多收藏多少篇 */
  maxSaved: 5000,
  /** 侧边栏「文章」页开着时，每隔多久看一次当前打开的是哪封邮件（Gmail 分栏阅读时换邮件，网址不变） */
  pollMs: 1500,
} as const;

/** 「文章」页的 Hacker News 条目（见 DECISIONS §157） */
export const HN = {
  /** 一次请求最多译多少条标题：HN 一页 30 条，一次就够 */
  titleBatch: 30,
  titleZhMaxChars: 160,
  /** 最多缓存多少条标题的译名（同一条在别的列表里再出现时不再花钱） */
  maxTitles: 3000,
} as const;

/**
 * 多语字幕可选的语言（代码 → 显示名）。代码用 YouTube 字幕接口的写法（zh-Hans / zh-Hant）；
 * 其他写法（zh-CN、en-US…）在匹配字幕轨时会归并，见 core/multi-captions.ts 的 langMatchKey。
 */
export const MULTI_CC_LANGS = {
  original: '视频原声语言',
  'zh-Hans': '简体中文',
  'zh-Hant': '繁體中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
  es: 'Español',
  fr: 'Français',
  de: 'Deutsch',
  pt: 'Português',
  ru: 'Русский',
  id: 'Bahasa Indonesia',
  vi: 'Tiếng Việt',
  th: 'ไทย',
  ar: 'العربية',
  hi: 'हिन्दी',
  it: 'Italiano',
} as const;

/** 多语字幕的内部参数 */
export const MULTI_CC = {
  /** 最多同时显示几种语言（行） */
  maxLines: 4,
  /** 同一种语言同时有几句重叠时（对白、标牌）最多显示几句 */
  maxOverlapCues: 2,
  /** 一句结束后、下一句开始前的空档短于这么久（秒）时，先留着上一句，避免字幕闪一下 */
  gapBridgeSec: 0.3,
  /** 按时间找"此刻在显示的句子"时，往前最多看几句（覆盖持续很久的长句） */
  lookbackCues: 8,
  /** 一条字幕轨最多读多少句、一句最多多少字、响应最多多大 */
  maxCuesPerTrack: 20_000,
  cueMaxChars: 500,
  maxResponseBytes: 5_000_000,
  /** 让播放器取一次字幕后，最多等这么久看到它的请求 */
  primeTimeoutMs: 6_000,
  /** 同一个视频最多让播放器取几次（令牌失效时会重取一次） */
  primeMaxAttempts: 3,
  /** 两次让播放器取字幕之间至少隔多久 */
  primeRetryMs: 8_000,
  /**
   * 同时取几种语言：YouTube 的字幕接口慢起来一次要 20–40 秒（2026-11-03 实测），一种一种取会让后面的语言多等几十秒；
   * 这个站点走 HTTP/3 多路复用，同时取不多占连接
   */
  fetchConcurrency: 4,
  /** 一次字幕请求最多等多久：YouTube 自己的网关约 40 秒放弃、回 502（2026-11-03 实测），这里留余量，只防连接一直挂着 */
  fetchTimeoutMs: 60_000,
  /** YouTube 服务器出错（5xx）、限流（429）、超时或连不上：隔这么久重试，最多重试这么多次，之后停下说明 */
  fetchRetryDelaysMs: [5_000, 15_000, 30_000],
  /** 一次请求等了这么久还没回：状态里说明是 YouTube 的字幕接口慢，并显示已等了多久 */
  slowFetchMs: 8_000,
  /** 与页面内助手通话的超时 */
  bridgeTimeoutMs: 2_000,
  /** 多久向页面内助手问一次播放器的字幕状态（你可能按了 C） */
  stateRefreshMs: 1_000,
  /**
   * YouTube 按你保存的字幕偏好（开着 + 语言）在每次正片开始后自动打开原生字幕（2026-11-02 实测：重新加载后约 0.8 秒，
   * 还没开始播放）。正片开始（换视频、广告结束、页面打开）后、播放满这么多秒之前，原生字幕被打开算播放器自己的，
   * 不算你按了 C（DECISIONS §38）
   */
  autoCaptionGracePlaySec: 2,
  /** …但最多这么久（视频一直停在开头没播时也不久等；原生字幕本来关着时，多语字幕最多因此晚这么久出现） */
  autoCaptionGraceMaxMs: 8_000,
  /** 同一段等待里最多当作"播放器自动打开"几次；再打开就是你按的 */
  autoCaptionMaxAbsorb: 2,
  /** 一行字幕最宽占播放器宽度的比例（两边各留一半） */
  lineMaxWidthRatio: 0.96,
  /** 一行放不下时先缩小字号，最多缩到这个比例；还放不下才折行（用户 2026-11-03 要求：每种语言尽量只占一行） */
  fitMinScale: 0.75,
  /**
   * Shorts（竖屏）上字幕层离播放器底边多远（占播放器高度的比例）：Shorts 把频道名、标题、进度条叠在画面底部
   * （播放器外面的元素，量不到），字幕放在它们上面（2026-11-11，DECISIONS §67）
   */
  shortsBottomRatio: 0.22,
} as const;

/** 视频片段录制的内部参数 */
export const CLIPS = {
  /** 控制循环间隔：判断广告、暂停、时间段终点 */
  tickMs: 100,
  /** 画面帧率上限 */
  fps: 30,
  /** 输出画面短边最多多少像素（4K 实时编码太吃力）：更大的视频按比例缩小。按短边算，竖屏的 1080p（1080×1920）才不会被缩成 608×1080 */
  maxShortSide: 1080,
  /** 读不到画面尺寸（例如只有声音）时的输出尺寸 */
  fallbackSize: { width: 1280, height: 720 },
  /** 视频码率（按输出高度从高到低，bps） */
  videoBitrates: [
    { minHeight: 1080, bps: 8_000_000 },
    { minHeight: 720, bps: 5_000_000 },
    { minHeight: 480, bps: 2_500_000 },
    { minHeight: 0, bps: 1_500_000 },
  ],
  audioBitrate: 128_000,
  /** 录音采样率（只用于 Chrome）：AudioContext 默认跟着输出设备走，蓝牙耳机在通话模式下是 16 kHz，而 Chrome 的 AAC 编码器
   *  （Windows 上用系统自带的）只接受 44.1 / 48 kHz（2026-11-02 实测 Chrome 156）。固定 48 kHz，由浏览器重采样。
   *  Firefox 不重采样视频的音轨、固定了反而录慢、音调偏低，用默认采样率（DECISIONS §76） */
  audioSampleRate: 48_000,
  /** 等 AudioContext 启动多久（毫秒）：页面还没被点过时 resume() 不报错、也一直不返回（2026-11-06 实测 x.com），不能干等 */
  audioResumeMs: 1000,
  /** MP4 文件头（声明有哪些轨）最多在开头这么多字节里找；Chrome 交出的第一块数据就带着它，通常不到 2 KB */
  headerScanBytes: 1_000_000,
  /** 编码器每隔多久交出一块数据（毫秒）：已录大小实时可见 */
  timesliceMs: 1000,
  /** 单段最大体积（字节）：保存前全部在内存里，超过就自动结束 */
  maxBytes: 1_500_000_000,
  /** 时间段截取最短多少秒 */
  minRangeSec: 1,
  /** 拖动定位的误差：比起点早这么多也算到了起点 */
  rangeToleranceSec: 0.05,
  /** 在播放（没暂停）但进度这么久没动算卡住：缓冲中不录静止画面 */
  stallMs: 1000,
  /** 离结尾不到这么多秒、又卡住了，算播完：小红书的播放器停在最后一帧（实测差 0.16 秒）时不报"播完"（2026-11-04） */
  endSlackSec: 0.5,
  /** 酷播：播放器里放的不是正片的流（正片都是 blob:）、又不超过这么多秒，算片头广告。
   *  2026-11-10 实测到的一条是 20 秒的 VIP 宣传片；留出余量，又不至于把直接给地址的长视频当成广告一直不录 */
  kubbAdMaxSec: 120,
  /** 爱奇艺：广告和正片用同一个 <video> 放，广告的第一帧出来到广告层里出现倒计时之间有 0.1 秒左右的空当（2026-12-12 实测 80–160 毫秒）。
   *  片源刚换上来、又是从头放起的这么多毫秒里先当成广告等一等（不录、不截），等倒计时出不出来（DECISIONS §107） */
  iqiyiFreshSourceMs: 500,
  /** 爱奇艺：刚换上来的片源时长已经知道、又不短于这么多秒，就不用等了——贴片广告没有这么长（实测 15、30 秒一条），
   *  这样广告放完正片换上来时一帧都不少录；比它短的正片（预告、短片）开头会少录上面那零点几秒 */
  iqiyiAdMaxSec: 180,
  /** "录过的片段"记录保留条数（只有标题、时间段、大小，没有视频本身） */
  logMax: 100,
  /** Capture：图从页面送回侧边栏时每块多少字节（转 base64 后约 53 MB，runtime 消息单条上限 64 MB）。没压缩的一帧 1080p 是 6 MB、4K 是 25 MB，都是一块；8K 三块 */
  captureChunkBytes: 40 * 1024 * 1024,
  /** Capture（Firefox）：画面不超过这么多像素、又没在录时，在页面里当场编成 PNG（1080p 约 65 毫秒）；更大的画面和录制中在后台线程里编。DECISIONS §159 */
  captureInPageMaxPixels: 1920 * 1200,
  /** Capture：连上页面后最多等多久听到"截到了"。页面再忙也早该轮到了，还没有就是卡死了，照实说，不一直等 */
  captureReplyTimeoutMs: 15_000,
  /** Capture（X，DECISIONS §162）：把 Quality 切到最高档后，最多等多久画面真正升上去。实测 0.3 到 2 秒；到时间还没有就按当时的画面截，照实写明 */
  captureQualityTimeoutMs: 6_000,
  /** Capture（X）：打开一次播放器的"齿轮 → Quality"、读到档位列表，最多多久。实测约 0.1 秒 */
  captureMenuTimeoutMs: 1_500,
  /** Capture（X）：等齿轮出现在播放器上、等菜单收起，各最多多久。实测 0.03 到 0.15 秒；齿轮不在时视频要停着等它，所以不能长 */
  captureGearTimeoutMs: 300,
  /** Capture（X）：暂停着切档时，每隔多久在原位置重新解码一次，直到画面升上去 */
  captureResyncMs: 250,
  /** Capture：截到之后，图送回来加编成 PNG 最多多久 */
  captureEncodeTimeoutMs: 30_000,
  /** Capture：最多同时有几张没存完（4K 一张没压缩的像素 25 MB，一直连点也不把内存撑爆） */
  captureMaxPending: 6,
  /** Capture：视频在放、而截到的画面比你按下去晚了这么多毫秒以上（页面当时在忙），就写明晚了多少 */
  captureLateNoteMs: 300,
  /** Capture：按下鼠标就截；松开后这么久还没有等到"点击"（按住拖到别处松开），这一张就不要了 */
  captureReleaseMs: 300,
  /** Capture：PNG 交给浏览器后，写进系统剪贴板最多等多久；超过就说明没放进去 */
  captureClipboardTimeoutMs: 5_000,
  /**
   * 「录制片段」卡片里的快进 / 后退（用户 2026-12-17 要求，见 DECISIONS §110；秒级的档位和最短 1 秒是 2026-12-23 用户要求，见 §126）。
   * presetSeconds、presetMinutes：下拉里的档位，秒级的在前（5 / 10 / 15 / 30 秒），接着是 1–10 分钟每分钟一档；
   * 自定义间隔最短 customMinSec 秒、最长 customMaxSec 秒（再长也只是停在结尾）；
   * edgeSlackSec：离开头 / 结尾不到这么多秒时，再往那边跳就照实说"已经在开头 / 结尾了"，不假装跳了。
   * 默认间隔（第一次打开时选中的那一档）在 DEFAULT_SETTINGS.clips.jumpSec
   */
  jump: { presetSeconds: [5, 10, 15, 30], presetMinutes: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], customMinSec: 1, customMaxSec: 36_000, edgeSlackSec: 0.5 },
  /**
   * 「录制片段」卡片里的播放 / 暂停（DECISIONS §129）。
   * confirmMs：叫视频播放之后最多等这么久看它放没放起来，还没有就当"在缓冲"照实说；
   * settleMs：放起来 / 停下之后再等这么久看一眼——有的网站的播放器会马上改回去，那样不算成功
   */
  playback: { confirmMs: 1500, settleMs: 250 },
  /** 编码格式，按优先级：MP4 通用性最好，浏览器不支持时退回 WebM */
  formats: [
    { mimeType: 'video/mp4;codecs=avc1.640028,mp4a.40.2', ext: 'mp4', label: 'MP4（H.264 + AAC）' },
    { mimeType: 'video/mp4;codecs=avc1,mp4a.40.2', ext: 'mp4', label: 'MP4（H.264 + AAC）' },
    { mimeType: 'video/webm;codecs=vp9,opus', ext: 'webm', label: 'WebM（VP9 + Opus）' },
    { mimeType: 'video/webm;codecs=vp8,opus', ext: 'webm', label: 'WebM（VP8 + Opus）' },
    { mimeType: 'video/webm', ext: 'webm', label: 'WebM' },
  ],
} as const;

/**
 * 「问 muse」（2026-11-11 新增，见 DECISIONS §60）：把正在看的这条视频整理成一段"咨询包"文字，由你自己粘贴到 Muse 聊天里。
 * 只生成文字：不调大模型、不向 Muse 发任何请求。
 */
export const MUSE = {
  /** 上下文取冻结位置前后各多少秒的字幕 / 转写 */
  windowSec: 30,
  /** 上下文最多多少个字：超过就截断，并在咨询包里注明 */
  contextMaxChars: 2000,
  /** 简介（YouTube 视频作者写的说明）最多放多少个字：超过就截断，并在咨询包里注明 */
  descriptionMaxChars: 1500,
  /** 章节标题最多多少个字 */
  chapterTitleMaxChars: 120,
  /** 标题、作者最多多少个字（页面上读来的，防止异常长） */
  titleMaxChars: 300,
  authorMaxChars: 100,
  /** 页面脚本交回的正文最多留多少个字（之后还要按 contextMaxChars 截断；这里只是不让超长的正文整段在扩展里传来传去） */
  bodyReadMaxChars: 20_000,
  /** 一次最多交回多少句字幕（前后 30 秒通常只有十几句；防止异常数据） */
  maxCues: 400,
  /** YouTube 的作者、简介（章节写在简介里）本机没有时，向官方接口查（videos.list，1 unit）最多等多久；超时就写「无」并说明，查到的结果留给下一次 */
  infoLookupMs: 5000,
  /** 本机记住最近多少个视频的作者和简介：问过的视频再问不用再查 */
  videoCacheMax: 30,
  /** 点「问 muse」时取 YouTube 自带的字幕最多等多久（读字幕轨、等播放器给出带令牌的字幕请求、取回字幕）；超时就写「无字幕」并说明 */
  captionFetchMs: 8000,
  /** 咨询包末尾给 Muse 的回答要求（用户 2026-11-11 手测后改定的原话，见 DECISIONS §63） */
  answerRule: '视频里的说法必须引用位置或原文；通用概念问题可用通用知识回答，但必须标明「这是通用知识，不是视频原话」。',
} as const;

/** 小宇宙（见 DECISIONS §72）的内部参数 */
export const XYZ = {
  titleMaxChars: 200,
  nameMaxChars: 80,
  /** 页面上读到的节目简介最多留多少字（只用来让大模型校对人名和术语） */
  showNotesMaxChars: 4000,
  /** 发给大模型的简介摘录最多多少字（数据最小化） */
  promptNotesChars: 1200,
  /** 一次读多少秒音频、切句、转写、校对（第一次开始或跳转后先读短一点，字幕出得快） */
  windowSec: 30,
  firstWindowSec: 12,
  /** 从任意位置开始读（刚开始、刚跳转）时往前多读这么多秒，好找到正在说的那句话的开头 */
  leadSec: 6,
  /** 切句：播客句子比视频长，一段最长 12 秒（更多上下文，转写更准） */
  segmenter: { pauseSec: 0.5, minSegmentSec: 2, longPauseSec: 1.0, maxSegmentSec: 12 },
  /** 一段最长多少秒（后台按这个校验收到的音频） */
  maxSegmentSec: 13,
  /** 同时在途的转写请求上限 */
  maxInFlight: 6,
  /** 转写的提示词：节目名、标题与前文，最多多少字 */
  asrPromptChars: 300,
  /** 校对 / 翻译：每次最多多少句；附带前面几句已校对的中文作上下文 */
  polishMaxCues: 24,
  polishContextCues: 3,
  polishMaxOutputTokens: 4000,
  /** 预算护栏按这个预留（偏保守），实际按返回的用量记账 */
  polishEstimate: { inputTokens: 2500, outputTokens: 1500 },
  /** 设置页"一小时约花多少"：每 windowSec 秒一次的典型用量 */
  polishTypical: { inputTokens: 1400, outputTokens: 700 },
  cueMaxChars: 600,
  /** 一句字幕结束后在屏幕上再停留多久 */
  lingerSec: 0.6,
  /** 本机最多保留多少集的字幕（超过时删最久没更新的） */
  maxTranscripts: 60,
  /** 可变码率 mp3 的扫描结果最多记几集 */
  maxScans: 20,
  /** 读音频：一次最多读多少字节（防止服务器不认分段读取时把整个文件读下来） */
  maxRangeBytes: 8 * 1024 * 1024,
  /** 扫描可变码率 mp3：整个文件最多多大 */
  maxScanBytes: 600 * 1024 * 1024,
  /** 收藏最多多少条、每条最多几个标签 */
  maxSaved: 5000,
  maxTags: 20,
  /** 收听记录最多多少集；每集只留最近多少段会话的累计值 */
  maxListens: 1000,
  listenSessionsKept: 20,
  /** 快照片段：最短、最长、默认多少秒 */
  minSnapSec: 1,
  maxSnapSec: 60,
  defaultSnapSec: 20,
  /** 快照波形：片段两边各多显示多少（占片段长度的比例，最少 6 秒） */
  snapContextRatio: 0.6,
  snapContextMinSec: 6,
  waveformBars: 72,
  /** "我的快照"最多留多少条 */
  snapshotLogMax: 100,
  /** 状态推给侧边栏的最短间隔 */
  stateEveryMs: 1000,
} as const;

/**
 * 小宇宙"关注的节目"（用户 2026-11-30 要求，见 DECISIONS §94）：侧边栏「小宇宙」页列出这些节目各自最新的几集（标题 + 发布日期）。
 * 名单只存在本机，和你在小宇宙 App 里的订阅互不相干（小宇宙的订阅列表要登录才读得到，TubeMuse 不接）。
 */
export const XYZ_FOLLOW = {
  /**
   * 首次使用时预置的名单（用户给的：显示用的名称 + 节目页链接里的节目 ID；可在界面上增删）。
   * 用户给的链接里有的带 ?s=…（分享参数，解开是分享者的小宇宙用户 ID）：只取节目 ID，这个参数不保存、不发送。
   */
  defaults: [
    { pid: '670f3da40d2f24f28978736f', name: '跨' },
    { pid: '5e285480418a84a046275bf2', name: '津' },
    { pid: '5e4243cd418a84a0469573fb', name: '炖' },
    { pid: '5e2864f5418a84a04628e249', name: '枫' },
    { pid: '60de7c003dd577b40d5a40f3', name: '声动' },
    { pid: '5e4515bd418a84a046e2b11a', name: '文化' },
    { pid: '665d2080109557d1486237b9', name: '银河' },
    { pid: '5e2864f2418a84a04628d5e7', name: '别的' },
    { pid: '5e280faf418a84a0461fba0d', name: '黑水' },
    { pid: '63ff0da51b1faf8a0b70b337', name: 'LinkStart' },
    { pid: '61e7b5314675a08411f51319', name: 'Talk三联' },
  ],
  /** 每个节目显示最新的几集 */
  episodesShown: 5,
  /** 最多关注多少个节目（每个节目一次请求） */
  maxPodcasts: 30,
  /** 显示用的名称最多几个字 */
  nameMaxChars: 30,
  /** 读到的结果多久之内不再读（小宇宙自己的页面缓存是 5 分钟，2026-11-30 实测 s-maxage=300） */
  cacheMinutes: 30,
  /** 某个节目读失败后，多久之内打开「小宇宙」页不再自动重读它（手动"刷新"不受限） */
  retryMinutes: 10,
  /** 一轮里两次请求之间至少隔多久：一个一个读，不并发 */
  minIntervalMs: 400,
  /** 节目页最大多少个字符（2026-11-30 实测 20–33 万）：超过的不解析 */
  maxPageChars: 3_000_000,
} as const;

/**
 * 收藏的导出 / 导入（小红书、小宇宙、Suno 各自一个文件；用户 2026-12-06 要求，见 DECISIONS §99；2026-12-17 起 QQ 音乐也是，见 DECISIONS §112）：
 * 换浏览器时在旧浏览器导出、在新浏览器导入，和那边已有的收藏合并去重。
 */
export const FAVORITES = {
  /** 文件格式版本：改了文件结构就加一，旧版本的 TubeMuse 读到新格式时照实说"先更新扩展" */
  formatVersion: 1,
  /** 导入的文件最大多少字节（"导出全部数据"的文件也认，里面可能带着字幕，所以放宽） */
  maxFileBytes: 100 * 1024 * 1024,
} as const;

/** 观看追踪的内部参数 */
export const WATCH = {
  tickMs: 1000,
  /** 向后台汇报进度的间隔 */
  flushEveryMs: 15_000,
  /** 后台标签页定时器会被节流：两次采样间隔超过该秒数就不计入（可能是休眠/挂起） */
  maxTickGapSec: 75,
  /** 播放进度比墙钟多走超过该秒数，视为拖动进度条 */
  seekToleranceSec: 1.5,
  /** 原始观看会话保留天数（之后只保留按天汇总的记录） */
  sessionRetentionDays: 3,
  /** 一次补全元数据最多花多少 units（videos.list 每 50 个 1 unit） */
  metadataUnitBudget: 20,
  /** 补全元数据只看最近几天的记录 */
  metadataLookbackDays: 8,
} as const;

/** 没有 SDK 超时的外部请求最多等多久：挂住的请求会一直占着后台任务的锁 */
export const HTTP_TIMEOUT_MS = 30_000;

/** 例行任务失败后的重试节奏（DECISIONS §48）。服务方已经计费的失败（输出坏了、被截断）重试也要花钱，所以次数有限 */
export const JOB_RETRY = {
  /** 已计费的失败：自动试几次后停下，等你手动重试 */
  maxBilledAttempts: 2,
  /** 没计费的失败（断网、限流、服务方出错）：第一次隔这么久，之后翻倍，最多 maxDelayMs */
  baseDelayMs: 2 * 3_600_000,
  maxDelayMs: 24 * 3_600_000,
} as const;

export const SUMMARY = {
  /** 生成每日总结时参考的前几天总结 */
  contextDays: 7,
  /** 浏览器没开错过的总结，最多补算几天 */
  catchUpMaxDays: 7,
  /** 每日总结里给 LLM 的观看条目上限 */
  maxRecords: 80,
  /** 例行检查间隔（分钟）：补元数据、补算总结、评估提醒 */
  tickMinutes: 30,
} as const;

/**
 * YouTube 标准视频分类（videos.list 的 snippet.categoryId）→ 中文名与学习/娱乐倾向。
 * 只是判定学习/娱乐的信号之一，用户的纠正永远优先。
 */
export const YOUTUBE_CATEGORIES: Record<string, { name: string; lean: 'learning' | 'entertainment' | 'neutral' }> = {
  '1': { name: '电影和动画', lean: 'entertainment' },
  '2': { name: '汽车', lean: 'neutral' },
  '10': { name: '音乐', lean: 'entertainment' },
  '15': { name: '宠物和动物', lean: 'entertainment' },
  '17': { name: '体育', lean: 'entertainment' },
  '18': { name: '短片', lean: 'entertainment' },
  '19': { name: '旅游和活动', lean: 'neutral' },
  '20': { name: '游戏', lean: 'entertainment' },
  '21': { name: '视频博客', lean: 'entertainment' },
  '22': { name: '人物和博客', lean: 'neutral' },
  '23': { name: '喜剧', lean: 'entertainment' },
  '24': { name: '娱乐', lean: 'entertainment' },
  '25': { name: '新闻和政治', lean: 'neutral' },
  '26': { name: 'DIY 和生活百科', lean: 'learning' },
  '27': { name: '教育', lean: 'learning' },
  '28': { name: '科学和技术', lean: 'learning' },
  '29': { name: '公益与社会活动', lean: 'neutral' },
  '35': { name: '纪录片', lean: 'learning' },
};

/** 学习/娱乐判定：各信号的分值（总分 ≥ +1 判学习，≤ −1 判娱乐，其余为"其他"） */
export const NATURE = {
  userVideo: 100,
  userChannel: 50,
  cluster: 2,
  category: 1.5,
  keyword: 1,
  shorts: -1,
  threshold: 1,
  learningKeywords: ['教程', '讲解', '科普', '原理', '课程', '入门', '公开课', '讲座', '学习', '解读', '深度', 'tutorial', 'lecture', 'explained', 'explainer', 'course', 'how to', 'guide', 'introduction', 'deep dive'],
  entertainmentKeywords: ['搞笑', '鬼畜', '整蛊', '名场面', '游戏实况', '直播回放', '吃播', '盘点', '恶搞', 'vlog', 'reaction', 'funny', 'prank', 'meme', 'gameplay', "let's play", 'compilation', 'highlights'],
} as const;

/** 排序因子的初始权重（和为 1）。评分学习会在 [min,max] 内调整并重新归一化。 */
export const DEFAULT_FACTOR_WEIGHTS: Record<FactorKey, number> = {
  relevance: 0.25,
  topic: 0.2,
  taste: 0.2,
  quality: 0.12,
  freshness: 0.1,
  format: 0.05,
  channelPref: 0.08,
};

export const RANKING = {
  weightMin: 0.02,
  weightMax: 0.6,
  /** 意图里出现"最新"等时，新鲜度权重放大倍数 */
  freshnessBoost: 2.5,
  popularityBoost: 2,
  formatBoost: 3,
  /** 新鲜度衰减时间常数（天）：强调时效 / 一般 */
  freshnessTauDaysRecent: 3,
  freshnessTauDaysDefault: 60,
  /** RRF 融合常数 */
  rrfK: 10,
  /** 软约束满足时的加分上限 */
  softCheckBonus: 0.08,
  /** 之前打过低分（≤ lowRating）的视频得分乘数 */
  previouslyLowRatedPenalty: 0.3,
  /** 偏好频道加成 */
  preferChannelBonus: 0.1,
  maxReasons: 4,
} as const;

export const LEARNING = {
  /** ≤ 该分数视为低分，需要归因 */
  lowRatingMax: 5,
  /** 频道偏好每次调整的最大幅度 */
  channelPrefStep: 0.4,
  /** 因子权重学习率 */
  weightLearningRate: 0.15,
  /** 兴趣簇权重每次调整的最大幅度 */
  clusterWeightStep: 0.15,
  clusterWeightMin: 0.2,
  clusterWeightMax: 2,
  /** 视频与兴趣簇匹配强度达到该值才调整该簇 */
  clusterMatchThreshold: 0.5,
  /** 小于该值的权重变化不列入调整记录（仍然生效） */
  minVisibleWeightDelta: 0.003,
  /** 发给 LLM 的理解纠正最多几条 */
  maxCorrectionsInPrompt: 15,
  maxAdjustmentsKept: 200,
} as const;

export const SHORTS = {
  /** ≤ 该秒数一律视为 Shorts */
  alwaysShortsMaxSeconds: 60,
  /** ≤ 该秒数且带 #shorts 标记视为 Shorts（Shorts 最长 3 分钟） */
  taggedShortsMaxSeconds: 180,
} as const;

export const STORAGE_LIMITS = {
  searchSessionsKept: 10,
  quotaDaysKept: 7,
  /** 花费账本保留几天 */
  spendDaysKept: 7,
  /** 理解结果缓存多少句 */
  intentCacheKept: 30,
} as const;

/** X 帖子悬停翻译的内部参数（DECISIONS §134） */
export const X_TRANSLATE = {
  /**
   * Chrome 的 Translator API 支持的语言（https://developer.chrome.com/docs/ai/translator-api 的名单，2026-12-24 核对；Chrome 说会变）。
   * 设置页的"译成"从这里选；真正能不能译以浏览器自己答的为准，这份名单只用来把"不支持这种语言"和"这台电脑现在用不了"分开说
   */
  languages: ['zh', 'zh-Hant', 'en', 'ja', 'ko', 'es', 'fr', 'de', 'pt', 'it', 'ru', 'ar', 'nl', 'pl', 'tr', 'vi', 'id', 'th', 'hi', 'uk', 'sv', 'da', 'fi', 'no', 'cs', 'sk', 'sl', 'hu', 'ro', 'bg', 'hr', 'el', 'he', 'lt', 'bn', 'kn', 'mr', 'ta', 'te'],
  /** 设置页默认列出的原文语言：时间线上最常见的几种，第一个是"一键启用"下载的那个；别的语言碰到时由浮层带过去 */
  packSources: ['en', 'ja', 'ko', 'es', 'fr', 'de'],
  /** 设置页"停多久才弹"给的选项（毫秒），和存着的值允许的范围 */
  delayChoices: [300, 400, 600, 800, 1_000, 1_500, 2_000],
  minDelayMs: 200,
  maxDelayMs: 5_000,
  /** 移开之后稍等一下再收（来得及移进浮层）：要点「去设置页」、要滚动着看时都等；只有「加术语」可点时，往浮层那边移才等，往别处移开立刻收 */
  leaveMs: 250,
  /** 徽章还没跟上（X 刚换了卡片）时再等几轮扫描 */
  maxRetries: 4,
  /** 一条帖子（正文 + 引用）最多译多少字；超出的不译并注明 */
  maxChars: 4_000,
  /** 一条帖子最多切成多少小段（链接、@提及、话题标签各算一段）：防着构造出来的正文 */
  maxRuns: 400,
  /** 浮层里最多提几个术语（换上的、没换成的各算） */
  maxTermNotes: 30,
  /** 一块译文里最多给几处术语加底色 */
  maxMarks: 300,
  /** 术语底色（浅色主题 / 深色主题）：浮层和「存为 PNG」用同一份。深色用半透明的黄，不然浅黄底配浅色字看不清 */
  markColor: { light: '#fff3a3', dark: 'rgba(255, 214, 51, .3)' },
  /** 大模型译回来的一块最多收多少字；没译成的原因最多显示多少字 */
  maxLlmChars: 12_000,
  maxWhyChars: 400,
  /** 译文在那个标签页的内存里最多留多少条 */
  maxCached: 200,
  /** 移开时鼠标离浮层多近（像素）算是要移进去点「加术语」：近的稍等一下再收，别的方向移开立刻收 */
  nearPx: 24,
  /** 浮层（DECISIONS §149）：放在卡片左右时平常最宽多少；至少要有多宽；全文放不下时每次加宽多少倍、先加到多宽（一行再长就不好读，别处都放不下才超过它）；离卡片和屏幕边多远 */
  maxWidthPx: 380,
  minSideWidthPx: 240,
  widenBy: 1.25,
  readableWidthPx: 760,
  gapPx: 8,
  /** 语言包下载多久没有动静就算没成（有些浏览器会一直不应答） */
  downloadStallMs: 180_000,
  /** 用大模型译（只有 Firefox 版，DECISIONS §142）：思考强度（译一条短帖，要快）；最多等多久——后面那一条等着它，等太久不如照实说没译成 */
  llm: { effort: 'low', timeoutMs: 30_000 },
} as const;

/** 预置术语的一条。not：前后文是这样的不算（只管没动过的预置条目；你改过或自己加的词一律套用） */
export interface XSeedTerm {
  source: string;
  target: string;
  not?: { before?: RegExp; after?: RegExp };
}

/** 设置页的置顶（DECISIONS §154、§155）：写的是各节的锚点 id；术语表平时在第 25 节里面，能单独置顶，也有自己的 id。没选过时置顶「26. 跨浏览器同步」和术语表 */
export const OPTION_PINS = { glossary: 'xglossary', glossaryHome: 'xcontext', defaults: ['cloud', 'xglossary'] } as const;

/** 悬停翻译的术语表（DECISIONS §135） */
export const X_GLOSSARY = {
  /** 预置的 AI 圈术语是简体中文的译法，只在"译成简体中文"时用 */
  seedTo: 'zh',
  /**
   * 预置的种子表。取舍：只收机器常译错、圈子里译法又基本统一的；译法有争议的不收（你自己加）。译法和原文一样的 = 保留英文。
   * agent、prompt、inference、token 平常也有别的意思：not 里列着最常见的几种不算（房产经纪、FBI 探员、"prompt 某人去做"、因果推断…），
   * 列不全的照样会误套，删掉那一条就行。
   */
  seeds: [
    { source: 'LLM', target: '大语言模型' },
    { source: 'large language model', target: '大语言模型' },
    { source: 'RAG', target: '检索增强生成' },
    { source: 'retrieval-augmented generation', target: '检索增强生成' },
    {
      source: 'agent',
      target: '智能体',
      not: {
        before: /\b(?:real[- ]estate|estate|travel|insurance|secret|special|federal|fbi|cia|dea|atf|ice|border(?: patrol)?|customs|immigration|undercover|foreign|double|free|sports|player['’]?s?|talent|literary|booking|leasing|ticket|press|patent|cleaning|nerve|chemical|biological)\s+$/i,
        after: /^\s+orange\b/i,
      },
    },
    { source: 'AI agent', target: 'AI 智能体' },
    { source: 'agentic', target: '智能体式' },
    {
      source: 'prompt',
      target: '提示词',
      not: {
        before: /\b(?:to|will|would|can|could|may|might|must|shall|should|did|does|didn['’]t|doesn['’]t|don['’]t|won['’]t|can['’]t|be|very|so)\s+$/i,
        after: /^\s+(?:me|us|you|him|her|them|response|reply|attention|action|payment|delivery|return|service|apology|treatment)\b/i,
      },
    },
    { source: 'prompt engineering', target: '提示词工程' },
    { source: 'prompt injection', target: '提示词注入' },
    { source: 'system prompt', target: '系统提示词' },
    { source: 'fine-tuning', target: '微调' },
    { source: 'fine-tune', target: '微调' },
    { source: 'fine-tuned', target: '微调' },
    { source: 'inference', target: '推理', not: { before: /\b(?:causal|statistical|bayesian|logical|by)\s+$/i } },
    { source: 'token', target: 'token', not: { before: /\bsame\s+$/i, after: /^\s+(?:of\s+(?:my|our|his|her|their|appreciation|gratitude|thanks)|gesture|effort)\b/i } },
    { source: 'tokenizer', target: '分词器' },
    { source: 'context window', target: '上下文窗口' },
    { source: 'embedding', target: '嵌入向量' },
    { source: 'chain of thought', target: '思维链' },
    { source: 'reasoning model', target: '推理模型' },
    { source: 'frontier model', target: '前沿模型' },
    { source: 'RLHF', target: 'RLHF' },
    { source: 'pre-training', target: '预训练' },
    { source: 'post-training', target: '后训练' },
    { source: 'open weights', target: '开放权重' },
    { source: 'open-weight', target: '开放权重' },
    { source: 'mixture of experts', target: '混合专家' },
    { source: 'zero-shot', target: '零样本' },
    { source: 'few-shot', target: '少样本' },
    { source: 'guardrail', target: '护栏' },
    { source: 'eval', target: '评测' },
    { source: 'vibe coding', target: '氛围编程' },
    { source: 'MCP', target: 'MCP' },
  ] satisfies XSeedTerm[] as readonly XSeedTerm[],
  /** 一个词最长多少字（原文、译法各算） */
  maxTermChars: 60,
  /** 浮层里填的译法多长算"像一整句"（DECISIONS §136）：这个数 + 原文词长度的两倍；一个英文词算两个字。最长的正经译法如 RLHF = 基于人类反馈的强化学习（11 字）要过得去 */
  sentenceBase: 10,
  /** 提醒之后过多久再点才算"确定要这样"：连击、按住回车不算 */
  confirmAfterMs: 500,
  /** 浮层的「加术语」一次最多填几条（DECISIONS §150） */
  maxTipRows: 20,
  /** 你加的和改过的一共最多几条（浏览器的同步存储最多 512 项、约 100 KB，留出余地给"删掉了"的记号） */
  maxTerms: 400,
  /** 自己加的词删掉后留一个记号，别的电脑才知道是删了、不是没有；最多留几个，旧的先扔 */
  maxGone: 60,
  /** 同步存储（chrome.storage.sync）：每个词一项。官方上限 102,400 字节、512 项，按 JSON 的长度加键名算；留点余地 */
  syncPrefix: 'xg:',
  syncMaxBytes: 96_000,
  syncMaxItems: 500,
  /** 导入的文件：最大多少字节、最多看多少条 */
  maxFileBytes: 1_000_000,
  maxImport: 5_000,
  formatVersion: 1,
  /** 从浮层的「现有术语」过来：标题离吸顶的标题栏留多少像素；刚打开的多少毫秒里，页面别处的高度还在变就重新对齐 */
  landGapPx: 8,
  landMs: 4_000,
} as const;

/** 俚语种子名单的一条（DECISIONS §138） */
export interface XSlangSeed {
  /** 查 Urban Dictionary 时用的词条 */
  term: string;
  /**
   * 怎样才算这个词的俚语用法。不写 = 出现这个词（含复数）就算。写了的是正则，圆括号里是要列给你看的那个词；可以用这几个记号：
   * {IT} 说的是某样东西（this、it、这首歌…）；{WHO} 说的是人；{BE} is / 's / were…；{VERY} so、absolutely… 可有可无；{END} 说到这里就停了（句末、标点、表情）
   */
  in?: string;
  /** 整条帖子只有这一个词时也算；only = 只有这样才算 */
  alone?: true | 'only';
  /** 原文标成别的（用拉丁字母的）语言时也认：X 常把一个词的英语帖标成别的语言。只给不会和别的语言撞上的词 */
  any?: true;
  /** 分大小写（GOAT 是俚语，goat 是羊） */
  caps?: true;
  /** 词是现拼的（looksmaxxing、AGI-pilled）：查词条时用帖子里的写法 */
  open?: true;
}

/** 悬停翻译的疑似俚语提醒（DECISIONS §138）。名单另放在下面三个常量里：页面脚本用不着，打包时就不带进去 */
export const X_SLANG = {
  /** 查词条的网址，后面接编过码的词。只在你点「查 UD」时由浏览器在新标签页打开；扩展自己不向它发请求，所以不在网络出口（ENDPOINTS）里 */
  lookupUrl: 'https://www.urbandictionary.com/define.php?term=',
  /** 一张卡片最多列几个可疑词：宁可少报 */
  maxWords: 3,
  /** 一个词最多多少字（和术语表的上限一样：要能存进去） */
  maxWordChars: 60,
  /** 「解释」的思考强度：只解释一个词，要快 */
  effort: 'low',
  /** 解释最多显示多少字；发给大模型的机器译文最多多少字 */
  maxMeaningChars: 400,
  maxTranslationChars: 1_000,
  /** 解释过的在那个标签页的内存里最多留多少个（花过钱的，留着不重复花） */
  maxCached: 200,
  /** "很短的帖子"最多几个词 */
  shortWords: 3,
  /** 很短的帖子，译文超过 base + 每个词 perWord 个字就算长度对不上（一个汉字算一个字，别的文字一个词算两个；日文字多，放宽一倍） */
  shortLimit: { base: 6, perWord: 4 },
  /** "原样没译"的词最多几个：再多就是代码、命令，或整句没译，不是俚语 */
  maxKept: 2,
} as const;

/**
 * 种子名单，英语。取舍：只收机器翻译常译错、而且非母语读者多半看不出是俚语的。fire、mid、cooked 这些平常有本义的词，只认俚语才有的句式
 * （"this is fire"算，"on fire""fire hazard"不算），认不准的宁可漏掉。
 */
export const X_SLANG_SEEDS: readonly XSlangSeed[] = [
  { term: 'banger', in: '\\b(bangers?)\\b(?! and mash| rac(?:ing|es?)\\b)', any: true },
  { term: 'bussin', any: true },
  { term: 'rizz', in: '\\b(rizz(?:ler|ed)?)\\b', any: true },
  { term: 'goated', any: true },
  { term: 'lowkey', any: true },
  { term: 'no cap', in: '\\b(no cap)\\b(?! (?:on|to|for|space|at|yet)\\b)' },
  { term: 'ngl', any: true },
  { term: 'iykyk', any: true },
  { term: 'LFG', any: true },
  { term: 'delulu', any: true },
  { term: 'copium', any: true },
  { term: 'wagmi', any: true },
  { term: 'ngmi', any: true },
  { term: 'yeet', in: '\\b(yeet(?:ed|ing|s)?)\\b', any: true },
  { term: 'skibidi', any: true },
  { term: 'ragebait', in: '\\b(rage[- ]?bait(?:ing|ed|er|ers)?)\\b', any: true },
  { term: 'brainrot', in: '\\b(brain[- ]?rot)\\b', any: true },
  { term: 'rug pull', in: '\\b(rug[- ]?pull(?:s|ed|ing)?)\\b', any: true },
  { term: 'maxxing', in: '\\b(\\p{L}+[- ]?maxx(?:ing|ed))\\b', any: true, open: true },
  { term: 'pilled', in: '\\b((?:red|black|blue|white|[\\p{L}\\p{N}]+-)pilled)\\b', any: true, open: true },
  { term: 'aura farming', in: '\\b(aura[- ]farm(?:ing|er|ers)?)\\b', any: true },
  { term: 'degen', in: '\\b(degens?)\\b' },
  { term: 'mogged', in: '\\b(mogged|mogging|mogs)\\b' },
  { term: 'deadass' },
  { term: 'simp', in: '\\b(simp|simps|simping)\\b' },
  { term: 'sus', in: '\\b([Ss]us)\\b', caps: true },
  { term: 'ratioed', in: "\\b(ratioed|ratio'd)\\b" },
  { term: 'glow up', in: '\\b(glow[- ]?up)\\b(?! (?:at|in|when|the|under|like)\\b)' },
  { term: 'crash out', in: '\\b(crash(?:ing|ed|es)? out)\\b(?! of\\b)' },
  { term: 'goes hard', in: '\\b((?:goes|go|went|going) (?:(?:so|this|that|too|way too|kinda|insanely|absolutely|extremely|pretty) )?hard)\\b(?! (?:on|at|against|for|into|to|or)\\b)' },
  { term: 'hits different', in: '\\b((?:hits|hit|hitting) different)\\b(?:{END}|(?= (?:when|after|at|in|on|now|with)\\b))' },
  { term: 'touch grass', in: '\\b((?:touch|touching|touched) (?:some )?grass)\\b' },
  { term: 'rent free', in: "\\b(rent[- ]free) in (?:my|your|his|her|their|our|\\p{L}+'s) (?:heads?|minds?|brains?)\\b" },
  { term: 'spill the tea', in: '\\b(spill(?:ing|ed|s)? the tea)\\b' },
  { term: 'left no crumbs', in: '\\b((?:left|leaves|leaving) no crumbs)\\b' },
  { term: 'let him cook', in: '\\b(let \\p{L}+ cook){END}' },
  { term: 'cooked', in: '\\b{WHO}{BE}{VERY} (cooked){END}|\\bso (cooked){END}', alone: true },
  { term: 'cracked', in: '\\b(cracked) (?:engineers?|devs?|developers?|teams?|founders?|researchers?|coders?|programmers?|builders?|hackers?|kids?)\\b|\\b{WHO}{BE}{VERY} (cracked){END}' },
  {
    term: 'fire',
    in: '\\b{IT}{BE}{VERY} (fire){END}|(?<!\\bon )\\b(?:straight|pure|absolute|so|fucking|lowkey) (fire){END}|\\b(fire) (?:tracks?|beats?|songs?|albums?|verses?|mixtapes?|outfits?|fits?|playlists?|lyrics|memes?|edits?)\\b',
    alone: true,
  },
  { term: 'slaps', in: '\\b{IT}(?: (?:still|really|absolutely|actually|just|lowkey|always|truly))? (slaps|slapped)(?:{END}|(?= (?:so )?hard\\b))', alone: true },
  { term: 'mid', in: '\\b(?:{IT}|{WHO}){BE}{VERY} (mid){END}|\\b(?:so|kinda|pretty|super) (mid){END}|\\b(mid) (?:af|at best)\\b', alone: true },
  { term: 'cap', in: "\\b(?:this|that|it){BE}(?: all| pure| straight)? (cap){END}|\\bstop (?:the )?(cap|capping){END}", alone: true },
  { term: 'based', in: '(?<!\\bwhere )\\b(?:this|that|{WHO}){BE}{VERY} (based){END}|\\b(?:so|incredibly|extremely|insanely|unbelievably|absolutely) (based){END}|\\b(based) and \\p{L}+[- ]?pilled\\b', alone: true },
  { term: 'bet', alone: 'only' },
  { term: 'GOAT', in: "\\b(GOATs?|GOATED)\\b|(?:\\bis|'s|\\bwas|\\bare) the (goat){END}", caps: true },
  { term: 'slay', in: '\\b(slay),? (?:queen|girl|bestie|mama)\\b|\\b(?:she|they|you|he)(?: absolutely| really)? (slayed|slays){END}', alone: true },
  { term: 'weird flex', in: '\\b(weird flex)\\b' },
  { term: 'W', in: '\\b((?:[Hh]uge|[Mm]assive|[Bb]ig|[Aa]bsolute|[Ee]asy|[Cc]ommon|[Aa]nother) W)\\b(?![.-]\\p{L})|\\b(W (?:take|post|tweet|thread|move))\\b', caps: true },
  { term: 'L', in: '\\b((?:[Hh]uge|[Mm]assive|[Bb]ig|[Aa]bsolute|[Tt]ake the|[Tt]ook the|[Tt]aking the|[Hh]old this|[Tt]ake this) L)\\b(?![.-]\\p{L}| train\\b)|\\b(L (?:take|post|tweet))\\b', caps: true },
  { term: 'cope', in: '\\b(?:pure|massive|absolute|total|peak) (cope){END}|\\b(cope) (?:harder|and seethe)\\b', alone: true },
  { term: 'slop', in: '\\bAI (slop)\\b|\\b(slop) (?:posts?|content|accounts?|farms?)\\b' },
  { term: 'glazing', in: "\\b(?:stop|quit|you're|they're|he's|she's|everyone's) (glazing)\\b(?! (?:the |a )?(?:windows?|donuts?|doughnuts?|ham|pots?|bowls?|cakes?)\\b)" },
  { term: 'stan', in: '\\b(?:we|i) (stan)\\b' },
  { term: 'locked in', in: '\\b(?:i|we|he|she|they|you|bro){BE}{VERY} (locked in){END}|\\btime to (lock in){END}' },
  { term: 'crashout', in: '\\b(crashouts?)\\b', any: true },
];

/** 平常就写小写英文、翻译也常原样留着的词（技术词、单位、外来词）：留着不算"没译" */
export const X_SLANG_KEPT_OK: readonly string[] = [
  ...['json', 'yaml', 'toml', 'html', 'bash', 'curl', 'grep', 'sudo', 'node', 'rust', 'deno', 'react', 'docker', 'tmux', 'nginx', 'redis', 'linux', 'ubuntu', 'python', 'java', 'golang', 'swift', 'kubernetes', 'kubectl', 'localhost', 'async', 'await', 'regex', 'webhook', 'token', 'tokens', 'tokenizer', 'prompt', 'prompts', 'agent', 'agents', 'cache', 'repo', 'repos', 'commit', 'commits', 'diff', 'merge', 'rebase', 'branch', 'pull', 'push', 'main', 'master', 'root', 'boolean', 'string', 'null', 'true', 'false', 'undefined', 'void', 'const', 'import', 'export', 'class', 'function', 'array', 'float', 'debug', 'config', 'plugin', 'widget', 'server', 'kernel', 'shell', 'embedding', 'embeddings', 'transformer', 'transformers', 'softmax', 'dropout', 'logits', 'loss', 'batch', 'epoch', 'benchmark', 'evals', 'eval', 'harness', 'scaffold'],
  ...['claude', 'chatgpt', 'openai', 'codex', 'gemini', 'grok', 'llama', 'mistral', 'cursor', 'github', 'google', 'twitter', 'youtube', 'tiktok', 'reddit', 'discord', 'slack', 'notion', 'figma', 'vercel', 'supabase', 'spotify', 'iphone', 'android', 'windows', 'bitcoin', 'crypto', 'solana'],
  ...['email', 'emoji', 'blog', 'blogs', 'vlog', 'podcast', 'podcasts', 'newsletter', 'demo', 'demos', 'beta', 'alpha', 'cosplay', 'anime', 'manga', 'remix', 'karaoke', 'wifi', 'http', 'https', 'vibe', 'vibes', 'offer', 'case', 'live', 'show', 'party', 'fans'],
];

/** 本来就是音译的正经中文词：译文里有它不算生造 */
export const X_SLANG_LOANWORDS: readonly string[] = [
  ...['咖啡', '巧克力', '沙发', '披萨', '比萨', '吉他', '逻辑', '幽默', '雷达', '坦克', '卡路里', '马拉松', '萨拉米', '拿铁', '摩卡', '布丁', '沙拉', '沙律', '三明治', '汉堡', '巴士', '伏特加', '威士忌', '白兰地', '香槟', '芝士', '派对', '迷你', '克隆', '基因', '维他命', '荷尔蒙', '歇斯底里', '乌托邦', '模特', '麦克风', '高尔夫', '保龄', '探戈', '桑巴', '芭蕾', '爵士', '朋克', '嘻哈', '吉普', '拷贝', '伽马', '贝塔', '阿尔法', '比基尼', '蕾丝', '夹克', '苏打', '可可', '可乐', '休克', '马达', '卡通', '拉力', '贝果', '曲奇', '芒果', '塔罗', '瑜伽', '纳米', '伏特', '瓦特', '焦耳', '安培', '欧姆', '赫兹', '加仑', '品脱', '盎司', '卢布', '卢比', '比索', '法郎', '阿司匹林', '尼古丁', '吗啡', '海洛因', '可卡因', '大麻', '尼龙', '凡士林', '马赛克', '桑拿', '黑客', '极客', '博客', '播客', '脱口秀', '秀', '托福', '雅思', '巴黎', '纽约', '摩托', '卡车', '卡片', '丁克', '粉丝', '罗曼蒂克', '罗曼史', '蒙太奇', '沙龙', '图腾', '费尔', '马克杯', '马克', '史诗', '法西斯', '纳粹', '吉普赛', '卡其', '蒙版', '比特', '费米', '开尔文', '费城', '意大利', '多巴胺', '内啡肽', '胰岛素', '阿片'],
  ...['巴士拉', '加密', '加班', '格局', '特色', '特价', '特别', '特定', '多半', '多多', '基本', '里面', '那里', '普通', '普普通通', '万一', '万万', '通通', '同伴', '马上', '明明', '平平', '公平', '和平', '贝壳', '费用', '免费', '法律', '丰富', '丰满', '安全', '安静', '索要', '里程', '里程碑', '基金', '杰出', '奇特', '奇怪', '新奇'],
];

/** X 时间线「上下文解读」的内部参数（DECISIONS §118） */
export const X_CONTEXT = {
  /**
   * 哪些页面算时间线（X 站点前缀后面的路径）：只认首页时间线，里面的"为你推荐 / 正在关注 / 置顶的列表"都是这一个网址。
   * 另外工作的一种是帖子页（<用户>/status/<ID>，见 core/x-context.ts 的 xPageOf，DECISIONS §133）
   */
  timelinePaths: ['home'],
  /** 页面有变化后隔多久重新看一遍卡片（毫秒）：时间线一直在变，合并着看 */
  scanDelayMs: 250,
  /** 发给大模型的正文上限（字）：你点的那一条 */
  maxTextChars: 4_000,
  /** 引用的原帖、回复的那一条、串帖里相邻的每一条的上限（字） */
  contextTextChars: 1_500,
  maxNameChars: 80,
  /** 回复对象行里最多带几个用户名 */
  maxReplyHandles: 6,
  /** 串帖里同一作者相邻的帖子，上下各最多带几条 */
  maxThreadEachSide: 3,
  /**
   * 解读结果每一项写多长（DECISIONS §123）：提示词里要的是 targetChars 这个范围；lineMaxChars 是解析时的硬上限，
   * 留足余量（模型会略微写超，中英文夹着时字数也多），不把写深的内容截掉
   */
  targetChars: { min: 120, max: 180 },
  lineMaxChars: 600,
  /** 思考强度：第一次点「解读」用 first；点「重新解读」是深挖，同一个模型用 deep */
  effort: { first: 'medium', deep: 'high' },
  /**
   * 一次解读最长等多久（比 LLM_LIMITS.timeoutMs 宽）：思考算在输出里，high 强度写满 8,000 token 可能要两分多钟；
   * 超时不重发（可能已经计费），所以宁可多等
   */
  timeoutMs: 180_000,
  /** 设置页"专用模型"那一栏给的现成选项（第一个是默认值）；别的模型名可以手动填 */
  modelChoices: { anthropic: ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5'], openai: [] as string[] },
  /**
   * 作者背景（第四项，DECISIONS §124）：联网搜索这条帖子的作者是谁、什么来头、公开的口碑如何。
   * 只把作者的显示名和 @用户名交给大模型自带的联网搜索；查到的按 @用户名 存在本机，cacheDays 天内不再搜索、不再收费
   */
  author: {
    /** 一次最多搜几次（每次另收费，见 WEB_SEARCH_USD_PER_CALL）：先对上身份，再查身份和口碑 */
    maxSearches: 3,
    /**
     * 作者背景的搜索直接调用，不走"动态过滤"（DECISIONS §125）：web_search_20260209 默认让大模型在代码执行里调搜索，
     * 搜索结果先进代码、不直接进大模型的上下文——回答里带不上可以核对的引用，而"必须有引用"是这一项的底线。
     * 直接调用时搜索结果原样进上下文，引用照文档"总是开着"；代价是进上下文的网页内容多一些
     */
    directSearch: true,
    /** 同一个 @用户名 多少天内直接用本机存着的结果（只对"查到"的） */
    cacheDays: 7,
    /**
     * "公开资料不足"只在本机记这么多小时（DECISIONS §125，用户要求：不缓存或最多 1 天，免得一次误判锁死一周）：
     * 这期间再点这位作者的帖子不重复花搜索的钱；结果下面有"重查作者背景"，随时可以不等
     */
    insufficientCacheHours: 24,
    /** 诊断里每条搜索词最多留多少字、最多留几条（搜索词是大模型照显示名和 @用户名 拟的，不含帖子内容） */
    diagQueryMaxChars: 80,
    diagMaxQueries: 6,
    /** 结果下面最多列几条来源 */
    maxSources: 3,
    /** 提示词里要的长度（比前三项略长，但不是人物小传）；summaryMaxChars 是解析时的硬上限 */
    targetChars: { min: 150, max: 260 },
    summaryMaxChars: 900,
    /** 来源的标题最多显示多少字 */
    titleMaxChars: 80,
    effort: 'medium',
    /** 这一次请求最长等多久（要搜几次，比一般调用慢）；服务方说"这一轮还没做完"时最多接着做几次 */
    timeoutMs: 180_000,
    maxContinuations: 1,
    /**
     * 用户名至少这么长，才把"作为完整的词出现在搜到的网址、标题或引用的原文里"算作对上了（短用户名太容易撞上普通单词，
     * 只认它在 X 上的主页网址和写着 @用户名 的地方）
     */
    bareHandleMinChars: 6,
    /** 本机最多存多少位作者（超过时去掉最早查的） */
    maxKept: 300,
    /** 那个标签页的内存里最多留多少位作者的结果 */
    maxInTab: 200,
    /** 设置页"专用模型"那一栏给的现成选项（第一个是默认值） */
    modelChoices: { anthropic: ['claude-sonnet-5-6', 'claude-opus-5-6', 'claude-haiku-5-5'], openai: [] as string[] },
  },
  /**
   * 串帖连接线怎么认：头像正上方 / 正下方的一条竖着的细线（宽不超过 maxWidthPx，高至少 minHeightPx；和头像之间允许差 slackPx）。
   * 同一个位置上有画出来的、又窄又高（宽不超过 suspectMaxWidthPx、高至少是宽的两倍）但认不出是不是线的东西（图标画的线、只有阴影的块）时，
   * 算"看不出来"，不算"没有"（DECISIONS §122）。从头像后面穿过去的线，露在头像上面 / 下面的那一段至少 spanMinPx 才算那一边有
   * （头像外面套的一圈边框、头像角上的小圆点只比头像大出一点，不是连接线）
   */
  connector: { maxWidthPx: 4, minHeightPx: 2, slackPx: 3, suspectMaxWidthPx: 12, spanMinPx: 6 },
  /** 两张卡片算不算紧挨着：两张之间的空当（像素）不超过这么多；中间隔着的块得是空的（没有文字、链接、按钮、图） */
  adjacentGapMaxPx: 32,
  /** 找卡片"那一格"（只包着这一张卡片的最外层，连接线可能画在这一层上）时最多往外走几层 */
  cellClimbMax: 8,
  /** 那个标签页的内存里最多记多少条打开过的帖子的主帖在哪儿（DECISIONS §133） */
  maxFocals: 100,
  /** 隐藏广告帖（DECISIONS §131）：「检查 X 页面」里"一共藏过几张"最多数到多少 */
  maxAdsCounted: 500,
  /** 读到新卡片、或卡片的大小位置变了之后，隔多久再看一遍（毫秒）：连接线可能比卡片晚一步画出来 */
  settleMs: 1500,
  /** 回复徽章的悬停预览（DECISIONS §128） */
  peek: {
    /** 鼠标在「回复」徽章上停多久才算要看（毫秒）；没满就移开的什么都不做 */
    hoverMs: 400,
    /** 移开之后留多久才收起（毫秒）：来得及把鼠标移进预览里点链接 */
    leaveMs: 180,
    /** 正文最多显示多少字 */
    maxChars: 280,
    /** 去 x.com 取会话最长等多久（毫秒）；没取成（断网、X 报错）的，隔 retryMs 再悬停才会重新取 */
    timeoutMs: 10_000,
    retryMs: 30_000,
    /** 帖子页最多读多少个字符（2026-12-24 实测一页 20–45 万）、里面的数据最多看多少个节点 */
    maxPageChars: 6_000_000,
    maxNodes: 300_000,
    /** 那个标签页的内存里最多留多少条看过的帖子、多少条回复的结果 */
    maxPosts: 400,
    maxResults: 200,
  },
  /** 解读过的结果在那个标签页的内存里最多留多少条（时间线往回滚、卡片重新出现时不用再花钱；刷新页面就没了） */
  maxCachedResults: 200,
  /** 「检查 X 页面」里的卡片结构摘要：最多给几张（读不出来的、结构不一样的、屏幕上看得见的优先）、每张最多写多少个元素、一共多少字 */
  diagSamples: 8,
  /** 其中至少留几张给屏幕上看得见的卡片（标错的那几张多半就在眼前） */
  diagScreenSamples: 3,
  diagSampleNodes: 180,
  /** 每张卡片外面（那一格的包装层、和上一张之间隔着的块）最多写多少个元素 */
  diagOuterNodes: 40,
  diagSampleChars: 80_000,
  /** 头像栏里的方块算不算头像：至少这么大（像素），长宽最多差这么多 */
  avatarBox: { minPx: 24, maxSkewPx: 2 },
  /** 图片至少这么大（像素）才算帖子带的图（头像、表情、认证标记都比它小） */
  mediaMinPx: 64,
} as const;

/** X 解读「存为 PNG」的卡片（2026-12-25 新增，见 DECISIONS §139）。单位都是图片上的像素 */
export const X_SAVE = {
  /** 图片宽度固定这么宽：手机上看正好铺满 */
  width: 1080,
  /** 图片四周、里面那几块四周的留白 */
  pad: 56,
  boxPad: 40,
  /** 各种字的大小和行高（行高是字号的倍数） */
  type: {
    name: { px: 46, weight: 700, line: 1.35 },
    body: { px: 42, weight: 400, line: 1.55 },
    heading: { px: 38, weight: 700, line: 1.5 },
    text: { px: 38, weight: 400, line: 1.62 },
    meta: { px: 30, weight: 400, line: 1.5 },
    note: { px: 28, weight: 400, line: 1.5 },
    badge: { px: 28, weight: 500, line: 1.5 },
  },
  /** 太长、按原来的字号放不下时，依次缩到这么大再排一次；都放不下就不存，照实说 */
  scales: [1, 0.8, 0.65, 0.55],
  /** 图片最高多少：Firefox 的画布边长上限是 32,767，Chrome 是 65,535；取两边都画得出来的 */
  maxHeight: 32_000,
  /** 那个标签页的内存里最多记多少条"存过了、存成什么名字" */
  maxKept: 200,
} as const;

/** 故事（2026-11-18 新增，见 DECISIONS §88）的内部参数 */
export const STORY = {
  /** 从页面上最多读多少字的正文（读到的留在本机；发给大模型的见 promptTextChars） */
  maxTextChars: 12_000,
  /** 一条帖子的正文最多读多少字 */
  maxPostChars: 4_000,
  /** 你选中的文字最多读多少字 */
  maxSelectionChars: 2_000,
  /** 发给大模型的正文最多多少字（数据最小化） */
  promptTextChars: 6_000,
  /** 标题、作者、站点名之类最多多少字 */
  titleMaxChars: 300,
  nameMaxChars: 120,
  /** 一次调研最多留多少个来源 */
  maxSources: 24,
  /** 每个来源最多留几句被引用的原文、每句多少字 */
  quotesPerSource: 2,
  quoteMaxChars: 220,
  /** 调研笔记最多交多少字给"整理"这一步 */
  notesMaxChars: 14_000,
  /** 预扣预算时，每次搜索带回来的网页内容按多少输入 token 估（实际按服务方报告的用量结算） */
  searchInputTokens: 10_000,
  /** 服务方说"这一轮还没做完"（pause_turn）时，最多接着做几次 */
  maxContinuations: 2,
  /** 调研这一次请求最多等多久（要搜索好几次，比一般调用慢得多） */
  researchTimeoutMs: 240_000,
  /** 整理结果里各部分最多几条、每条最多多少字 */
  limits: { claims: 8, timeline: 14, perspectives: 8, context: 8, analysis: 5, openQuestions: 6, textChars: 500, shortChars: 120 },
  /** 本机最多留多少个调研过的故事 */
  maxKept: 30,
  /** 页面上的右键菜单项 */
  menuId: 'tubemuse-story',
} as const;

/** 英文视频学习包的内部参数（DECISIONS §164） */
export const STUDY = {
  /** 侧边栏多久问一次页面（播放到哪了、是不是换了视频） */
  pollMs: 700,
  /** 取整条字幕最多等多久 */
  captionFetchMs: 40_000,
  /** 字幕不到这么多词就不做：没什么可学的 */
  minWords: 20,
  /** 超过这么多词（约 6 小时）不做：通读那一次会超出大模型一次能看的量 */
  maxWords: 60_000,
  /** 字幕切成一小块一小块（章节从哪一块开始、一段取哪几块都按它）：目标多少词，最少、最多多少词 */
  block: { target: 40, min: 22, max: 64 },
  /** 一次交给大模型做双语对照的目标词数；前后各带多少词只作上下文 */
  chunkWords: 420,
  contextWords: 30,
  /** 同时做几段 */
  concurrency: 3,
  /** 连着这么多段没成就停下，不再往下花钱 */
  maxStrikes: 3,
  /** 服务方限流时最多等多久再接着做、最多等几次 */
  rateWaitMaxMs: 65_000,
  rateWaits: 2,
  outlineTimeoutMs: 180_000,
  chunkTimeoutMs: 120_000,
  /** 章节：每章大约多少分钟、最少和最多几章 */
  chapterMin: 5,
  maxChapters: 14,
  /** 词汇总量 = base + perMin × 分钟，封顶 max；短片再按词数封顶（每 wordsPer 个词最多收一个） */
  vocab: { base: 26, perMin: 0.4, max: 50, wordsPer: 25 },
  /** 大模型的一句和字幕原词至少要对上这么多，才用它的中文；对不上的当缺译文 */
  minMatch: 0.6,
  /** 两句之间落下的原词不超过这么多个就并进前一句，再多的单独成一句、标明缺译文 */
  maxLooseWords: 4,
  /** 前 600 个词里英文常用词占不到这个比例，就不像英文，不发给大模型 */
  englishRatio: 0.15,
  /** 本机转写盖住全片不到这个比例时，界面说清楚只有一部分 */
  fullCoverage: 0.9,
  /** 还没取到字幕时按每分钟多少词估花费（英文访谈的常见语速） */
  wordsPerMin: 150,
  /** 估花费用的用量（token）：outline、chunk 里的 in / out 是固定部分，perWord 是每个英文词。
   * 每词输出 14 是照第一次真实生成校准的（2027-01-02，67 分钟的访谈实际约 $0.091，按原来的 5.5 只估到约 $0.04） */
  estimate: { outlineIn: 1_200, outlineInPerWord: 1.5, outlineOut: 2_500, chunkIn: 1_500, chunkInPerWord: 1.4, chunkOut: 600, chunkOutPerWord: 14 },
  /** 各种文字最多多少字 */
  limits: { title: 200, chapterTitle: 120, gist: 600, point: 300, question: 300, en: 1_200, zh: 800, term: 80, ipa: 80, pos: 20, gloss: 80, name: 80, role: 80, points: 8, speakers: 8 },
  /** 本机最多留多少个视频的学习包 */
  maxKept: 60,
  /** 历史学习包（DECISIONS §167）：一次列出几条；同时读几份内容 */
  historyPage: 20,
  historyReads: 4,
} as const;

/** 大模型任务的档位：economy 用省钱模型，main 用主模型，dedicated 用这个任务自己的专用模型（DEFAULT_SETTINGS.llm.taskModels） */
export type LlmTier = 'economy' | 'main' | 'dedicated';

/**
 * 每类大模型调用：默认档位、输出上限、典型用量（设置页估算用）。
 * 输出上限同时是花费的硬边界：调用前按它预扣预算，所以留够余量（Claude 5.5 / 5.6 的思考也算输出），不会把正常结果截断。
 * main 档只留给决定后续一切的两步：理解口令、归纳兴趣簇。切换档位在设置页。
 */
export const LLM_TASKS = {
  intent: { label: '理解口令', tier: 'main', maxOutputTokens: 4_000, typical: { inputTokens: 2_200, outputTokens: 700, perDay: 5 } },
  clusters: { label: '归纳兴趣簇', tier: 'main', maxOutputTokens: 12_000, typical: { inputTokens: 25_000, outputTokens: 4_000, perDay: 0.03 } },
  daily: { label: '每日总结', tier: 'economy', maxOutputTokens: 6_000, typical: { inputTokens: 3_000, outputTokens: 1_500, perDay: 1 } },
  weekly: { label: '每周自省', tier: 'economy', maxOutputTokens: 4_000, typical: { inputTokens: 1_500, outputTokens: 800, perDay: 0.14 } },
  hotspots: { label: 'X 热点整理', tier: 'economy', maxOutputTokens: 4_000, typical: { inputTokens: 5_000, outputTokens: 1_500, perDay: 1 } },
  emailScore: { label: '文章打分', tier: 'economy', maxOutputTokens: 4_000, typical: { inputTokens: 1_500, outputTokens: 1_200, perDay: 1 } },
  emailVerdict: { label: '文章总体结论', tier: 'economy', maxOutputTokens: 2_000, typical: { inputTokens: 1_500, outputTokens: 500, perDay: 1 } },
  // 文章标题翻译（DECISIONS §157）：HN 的一页 30 条标题一次译完。典型：提示词加 30 条标题约 1,500 输入，30 条译名加一点思考约 1,800 输出
  articleTitles: { label: '文章标题翻译（Hacker News）', tier: 'economy', maxOutputTokens: 6_000, typical: { inputTokens: 1_500, outputTokens: 1_800, perDay: 1 } },
  // 故事（DECISIONS §88）：调研这一步带着联网搜索，typical.searches 是典型的搜索次数（另收费）；输入里大半是搜到的网页内容
  storyResearch: { label: '故事调研（联网搜索）', tier: 'economy', maxOutputTokens: 8_000, typical: { inputTokens: 30_000, outputTokens: 2_500, perDay: 1, searches: 4 } },
  storyBrief: { label: '故事整理', tier: 'economy', maxOutputTokens: 6_000, typical: { inputTokens: 6_000, outputTokens: 2_000, perDay: 1 } },
  // X 上下文解读（DECISIONS §118、§123）：只在你点某一条帖子的「解读」时调一次，输入是那一条和页面上读得到的上下文。
  // 手动点、低频、要深度：不走省钱档，用专用模型（默认 Opus 5.6）。典型用量按写深后的量级：提示词加帖子约 2,000 输入，
  // 三项各 120–180 字加上 medium 强度的思考约 1,300 输出；输出上限按「重新解读」（high 强度）的思考留余量。
  xContext: { label: 'X 帖子解读', tier: 'dedicated', maxOutputTokens: 8_000, typical: { inputTokens: 2_000, outputTokens: 1_300, perDay: 5 } },
  // X 作者背景（DECISIONS §124）：解读时另外联网搜索作者是谁、口碑如何，最多搜 3 次；查过的作者 7 天内不再搜，所以按一天 3 位新作者估。
  // 输入里大半是搜到的网页内容（和故事调研同一个量级：一次搜索带回几千 token）；输出是一段约 200 字的话加上 medium 强度的思考。
  // 默认专用模型 Sonnet 5.6：照着搜到的网页写、不凭记忆写，贵在输入量；这样一次点击（解读 + 作者背景）典型约 $0.12
  xAuthor: { label: 'X 作者背景（联网搜索）', tier: 'dedicated', maxOutputTokens: 6_000, typical: { inputTokens: 30_000, outputTokens: 1_500, perDay: 3, searches: 2 } },
  // X 悬停翻译（DECISIONS §142）：只有 Firefox 版、你打开「用大模型译」之后才会调用，一条帖子一次。高频、简单，走省钱模型。
  // 典型：提示词加一条帖子约 800 输入，译文加一点思考约 300 输出；输出上限按最长的正文（4000 字，日文译成中文差不多一字一 token）留余量
  xTranslate: { label: 'X 悬停翻译（Firefox）', tier: 'economy', maxOutputTokens: 8_000, typical: { inputTokens: 800, outputTokens: 300, perDay: 100 } },
  // 英文视频学习包（DECISIONS §164）：只在你点「生成学习包」之后调用。先把整条字幕通读一遍、分章（一个视频一次），再一段一段做双语对照和词汇。
  // 典型按隔天一个 45 分钟的访谈估：通读约 11,000 输入；每段约 400 个英文词，输出是断好句的英文、中文和两三个词，所以走省钱模型
  studyOutline: { label: '学习包：通读分章', tier: 'economy', maxOutputTokens: 8_000, typical: { inputTokens: 11_000, outputTokens: 2_500, perDay: 0.5 } },
  studyChunk: { label: '学习包：双语与词汇（每段）', tier: 'economy', maxOutputTokens: 8_000, typical: { inputTokens: 2_000, outputTokens: 2_800, perDay: 9 } },
  ping: { label: '测试连接', tier: 'main', maxOutputTokens: 500, typical: { inputTokens: 40, outputTokens: 20, perDay: 0 } },
} as const satisfies Record<string, { label: string; tier: LlmTier; maxOutputTokens: number; typical: { inputTokens: number; outputTokens: number; perDay: number; searches?: number } }>;

export type LlmTask = keyof typeof LLM_TASKS;

/** 设置页"每日上限够不够"的估算（DECISIONS §123）：建议的上限 =（典型的一天 + 最大的一笔预扣）× headroom，向上取整到 suggestStepUsd */
export const LLM_BUDGET_OUTLOOK = { headroom: 1.5, suggestStepUsd: 0.5 } as const;

export const LLM_LIMITS = {
  timeoutMs: 90_000,
  /** 一段字幕音频的转写请求最长等待（太久的字幕已经没意义） */
  transcribeTimeoutMs: 30_000,
  /** SDK 不自动重试：超时后重发可能付两次钱。只有服务方明确拒绝（没有计费）时自己重试一次 */
  maxRetries: 0,
  /** 服务方说要等这么久以上就不重试了，直接告诉你 */
  maxRetryWaitMs: 5_000,
  retryDelayMs: 1_500,
  /** 估算输入 token：每个字符按这么多 token 算（中文约 1 字 0.7–1 token，取保守值） */
  tokensPerChar: 0.8,
  /** 发给 LLM 做聚类的条目上限（数据最小化 + 控制 token） */
  clusterMaxChannels: 300,
  clusterMaxLikedTitles: 300,
  /** Takeout 常看频道最多补充多少个进聚类输入（只有频道名） */
  clusterMaxWatchedChannels: 50,
  channelDescriptionChars: 120,
  utteranceMaxChars: 500,
} as const;

/** 中文配音的内部参数（DECISIONS §74） */
export const DUB = {
  /**
   * 配音开启时原声降多少（百分比）能选的范围与步长（用户 2026-11-13 指定降 20%；2026-11-29 要求改成 20%–40% 可选，见 DECISIONS §93）。
   * 默认值在 DEFAULT_SETTINGS.dub.originalDuckPct；配音本身保持正常音量（1）
   */
  duck: { minPct: 20, maxPct: 40, stepPct: 5 },
  /** 两边位置差超过这么多秒才把配音拉回来（每次拉回会有一下极短的停顿；同一速度下两个播放器的走时差得很慢） */
  resyncSec: 0.3,
  /** 从暂停开始播放时，差这么多就先对齐再放 */
  startAlignSec: 0.08,
  /** 偏移的步长（秒） */
  delayStepSec: 0.1,
  /**
   * 偏移最多能设到多少秒（正负对称）。2026-11-13 手测：中文常比原视频短很多（46:02 对 1:01:43），
   * 后面几段的偏移要到十几分钟，原来的 ±600 秒不够；放宽到 6 小时，实际由对齐点算出来
   */
  maxDelaySec: 6 * 3600,
  /** 对齐点最多几个（DECISIONS §75） */
  maxAnchors: 200,
  /** 新对齐点离已有的不到这么多秒（视频时间）时，替换那一个而不是再加一个 */
  anchorMergeSec: 1,
  /** 对齐点的时间精度（秒） */
  anchorPrecisionSec: 0.01,
  /** 跟随的检查间隔（毫秒）；视频的播放、暂停、跳转、倍速事件到来时立刻检查 */
  tickMs: 200,
  /** 后台把本机的音频文件分块交给 YouTube 页面里的配音脚本：每块多少字节（base64 后约 1.33 倍） */
  chunkBytes: 4 * 1024 * 1024,
  /** 文件大小上限（字节）：开启时整份载入那个标签页的内存 */
  maxFileBytes: 500 * 1024 * 1024,
  /** m4a 的索引（moov）最多读多少字节 */
  maxMoovBytes: 32 * 1024 * 1024,
  /** 音量比较的容差 */
  volumeEps: 0.002,
  /** 原声音量被改回原值这么多次（在 revertWindowMs 内）：判定 YouTube 不让改，停手并说明，不跟它来回抢 */
  maxVolumeReverts: 5,
  revertWindowMs: 3_000,
  /** 浏览器拦下自动出声后，隔多久再试一次播放（毫秒） */
  playRetryMs: 2_000,
  /** 列表里显示的标题最多多少字 */
  titleMaxChars: 200,
  fileNameMaxChars: 200,
  /**
   * 片段录制里混入配音时的软限幅（DECISIONS §76）：原声（降过的，60%–80%）加中文 100% 的峰值可能超过满幅，编码时会削波失真。
   * 混音后过一条固定的曲线：|x| ≤ knee 时原样不动（音量比例严格是你选的那个，例如 80% : 100%），超过 knee 的峰值平滑压到 1 以内，
   * 最多接得住 headroom 倍满幅。不用 DynamicsCompressor：它会自动加补偿增益（阈值 −3 dB 时整体抬高约 1.7 dB，Chromium 实测 ×1.22），
   * 混出来的比例就不是你听到的了。不混配音的录音不经过它，和以前一样
   */
  mixLimiter: { knee: 0.9, headroom: 2, points: 8193 },
  /**
   * 保存完整双语视频（用户 2026-11-16 选定：你提供原视频文件，本机离线合成，见 DECISIONS §83）。
   * 画面原样照搬；声音解码、混音后重新编码成一条音轨
   */
  export: {
    /** 新音轨的码率（bps）。AAC：Windows 自带的编码器只认 96 / 128 / 160 / 192 kbps 这几档 */
    aacBitrate: 160_000,
    opusBitrate: 128_000,
    /** 一次混多长的声音（秒）：进度按它走，内存也只占这么多 */
    blockSec: 1,
    /** 你选的文件和 YouTube 上这个视频的时长差超过这么多秒：先问你是不是选错了文件（对齐点是按 YouTube 上的时间标的） */
    durationToleranceSec: 2,
    /** 读原视频的声音时一次读多大一窗（字节）：声音和画面在文件里交错着放，一帧一帧读要读几万次 */
    readWindowBytes: 4 * 1024 * 1024,
    /** 每一段中文从它前面多少帧开始解码（解码器要先"热身"，这几帧的输出不用） */
    prerollFrames: 3,
    /** AAC 编码器的起始延迟量不出来时按这么多个样本算（多数编码器是 1024） */
    defaultAacPriming: 1024,
    /** 带上原声字幕时，从 YouTube 页面取这个视频的字幕最多等多久（毫秒）：长视频的字幕文件有几百 KB，接口慢起来要十来秒 */
    captionFetchMs: 25_000,
    /** 字幕文件（.srt / .vtt）最大多少字节 */
    maxSubtitleFileBytes: 5 * 1024 * 1024,
  },
  /** 原声混音倍数变化时的平滑时间常数（秒）：配音开 / 关、广告前后不咔哒一下 */
  mixRampSec: 0.02,
  /**
   * 对齐图（DECISIONS §77）：「附近」可选的窗口宽度（秒）与默认值；两次读到播放位置之间（侧边栏每秒问一次）
   * 播放头按视频的倍速往前推，最多推这么久（页面没回话时停住，不乱跑）；刻度之间至少这么宽（像素）；
   * 色块比这窄时不写字
   */
  map: { zoomsSec: [30, 120, 600], defaultZoomSec: 120, extrapolateMaxSec: 1.5, minTickPx: 56, labelMinPx: 44 },
  /**
   * 快速对齐（DECISIONS §82，用户 2026-11-16 要求）：中文整段按"中文时长 ÷ 视频时长"的倍速放，和视频同时开始、同时结束。
   * 加快英文（DECISIONS §87，用户 2026-11-18 要求）用同一组范围与精度：中文原速，英文原声（连同画面）整段按"视频时长 ÷ 中文时长"的倍速放。
   * minRate / maxRate：建议倍速只在这个范围内才提供——再慢 / 再快，变速不变调的声音失真得厉害（这时说明原因，仍用手动对齐点）；
   * decimals：存下的倍速保留几位小数（6 位：一小时的视频上误差不到 4 毫秒）；
   * sameSec：两边时长差不到这么多秒时不用变速；
   * staleRate：开着的倍速和按现在的时长算出的建议差过这么多（设好之后换过文件），就给出新的建议
   */
  quick: { minRate: 0.5, maxRate: 2, decimals: 6, sameSec: 0.5, staleRate: 0.0005 },
  /**
   * 整体变速（用户 2026-11-18 要求，见 DECISIONS §87）：对齐之后两条音轨一起加速 / 减速，对齐关系不变。
   * presets：一排按键；step：−/+ 每次改多少；min / max：范围（再慢 / 再快，变速不变调的声音失真得厉害，和快速对齐同一个理由）
   */
  overall: { presets: [0.75, 1, 1.25, 1.5, 1.75, 2], step: 0.05, min: 0.5, max: 2 },
  /**
   * 改 <video> 的倍速（加快英文、整体变速，DECISIONS §87）：只在配音开着、不是广告时改，关闭、换视频、离开页面时恢复你的倍速。
   * eps：比较的容差；YouTube 在 revertWindowMs 内把倍速改回去 maxReverts 次：判定它不让改，停手并说明，不跟它来回抢；
   * min / max：HTML 规定 <video> 能设的倍速范围（超出时浏览器报错）
   */
  videoRate: { eps: 0.001, maxReverts: 5, revertWindowMs: 3_000, min: 0.0625, max: 16 },
  /**
   * 视频控制键（用户 2026-11-18 要求，见 DECISIONS §85）：「配音」页对齐图下面的一排按键，控制 YouTube 页面里的视频。
   * backSec / forwardSec：后退、前进各有哪几档（秒，用户指定）；maxSeekSec：一次最多跳多远（收到别的数不理）
   */
  transport: { backSec: [5, 10, 30, 60], forwardSec: [5, 10, 15, 30, 60], maxSeekSec: 3600 },
  /**
   * 配音字幕（用户 2026-11-18 要求，见 DECISIONS §86）。
   * lang：配音的语言（这个功能就是"中文配音"）——双语字幕文件里只显示这种语言的那几行；
   * bilingualRatio：至少这么大比例的句子里同时有配音语言的行和别的语言的行，才当成双语文件；
   * maxCues / maxCueChars：最多存多少句、一句最多多少字（超出的截掉并说明）；
   * lingerSec：一句结束后再留多久（下一句开始了就换）；
   * base：字号 = 播放器高度 × ratio，夹在 minPx–maxPx 之间，再乘你设的倍数（和另两层字幕同一个基准）；
   * scale / raisePct：字号倍数、抬高百分比的范围与步长；lineMaxWidthRatio：一行最多占播放器宽度的多少；
   * shortsBottomRatio：Shorts 的标题、进度条叠在画面底部，字幕放在它们上面（占高度的比例）
   */
  subs: {
    lang: 'zh',
    bilingualRatio: 0.5,
    maxCues: 20_000,
    maxCueChars: 400,
    lingerSec: 0.25,
    base: { ratio: 0.042, minPx: 13, maxPx: 38 },
    scale: { min: 0.5, max: 3, step: 0.05 },
    raisePct: { min: 0, max: 80, step: 1 },
    lineMaxWidthRatio: 0.92,
    shortsBottomRatio: 0.2,
  },
  /**
   * 从配音音频识别字幕（用户 2026-11-24 要求，见 DECISIONS §91）：没有字幕文件时，把这段配音按停顿切成一句一句，
   * 发往 OpenAI 转写、再由大模型校对，存成这个配音的字幕。花费记在"字幕 $"里，和自动字幕、小宇宙字幕共用每日预算。
   * windowSec：一次解码多长的音频（内存只占这么多）；
   * segmenter：切句参数，沿用小宇宙字幕的（同一类音频：播客式的连续讲话，停顿 0.5 秒算一句说完，一句最长 12 秒）；
   * maxSegmentSec：一句最长多少秒（发出去之前按它截）；minSegmentSec：短于这么多秒的不发（咔哒声）；
   * maxInFlight：同时在途的转写请求；promptChars：转写提示词（配音文件名、前几句）最多多少字；promptCues：带前面几句；
   * proofBatch / proofContextCues / proofMaxOutputTokens：校对一次多少句、带前面几句作上下文、输出上限；
   * proofEstimate：预算护栏按它预留（偏保守）；proofTypical：给你看的预计花费按它算（每 proofBatch 句一次）；typicalCueSec：平均几秒一句；
   * proofMinRatio / proofMaxRatio：校对后的字数和原文差出这个范围就不采用（校对只该改错字、补标点，不该增删内容）；
   * saveEvery：每识别完多少句把进度存一次（侧边栏中途被关掉时最多丢这么多句）；
   * retries / retryBaseMs：网络出错时一句最多再试几次、从等多久开始；rateRetries / rateWaitMaxMs：被限流时最多等几次、一次最多等多久
   */
  asr: {
    windowSec: 60,
    segmenter: { pauseSec: 0.5, minSegmentSec: 2, longPauseSec: 1.0, maxSegmentSec: 12 },
    maxSegmentSec: 13,
    minSegmentSec: 0.3,
    maxInFlight: 6,
    promptChars: 300,
    promptCues: 4,
    proofBatch: 24,
    proofContextCues: 3,
    proofMaxOutputTokens: 4000,
    proofEstimate: { inputTokens: 2500 },
    proofTypical: { inputTokens: 1500, outputTokens: 900 },
    typicalCueSec: 5,
    proofMinRatio: 0.5,
    proofMaxRatio: 2,
    saveEvery: 8,
    retries: 2,
    retryBaseMs: 2_000,
    rateRetries: 12,
    rateWaitMaxMs: 120_000,
  },
} as const;

/** Anthropic 服务端拒答回退：'default' 在不支持的模型上等于不回退，安全。 */
export const ANTHROPIC_FALLBACK = {
  beta: 'server-side-fallback-2026-07-01',
  fallbacks: 'default',
} as const;

export const GOOGLE_OAUTH_SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';

/**
 * YouTube 授权：launchWebAuthFlow + Google 授权码 + PKCE，拿刷新令牌在后台续期（DECISIONS §53）。
 * 访问令牌约 1 小时有效；过期后用刷新令牌向 oauth2.googleapis.com/token 换新的，不弹窗、不依赖浏览器里的 Google 登录。
 */
export const GOOGLE_OAUTH = {
  /** 提前这么久视为过期，避免请求途中失效 */
  expiryMarginMs: 2 * 60_000,
  /** 响应里没带 expires_in 时按此估算（Google 惯例 3599 秒） */
  defaultExpiresInSec: 3599,
  /**
   * 交互授权的 prompt：consent 保证每次都发刷新令牌（Google 只在"同意"那一步发，以前授过权时不加就拿不到），
   * select_account 让浏览器里登录了多个 Google 账号时挑账号。Google 允许用空格连写多个值。
   */
  interactivePrompt: 'consent select_account',
  /** 续期请求（令牌端点）最长等待 */
  tokenTimeoutMs: 15_000,
  /** 续期被 Google 拒绝（不是网络问题）后，这段时间内不再重试，直接说原因 */
  renewRetryAfterMs: 15 * 60_000,
  /**
   * Google 的规定（外部事实，2026-11-07 核实）：OAuth 同意屏幕为"外部"、发布状态为"测试"的项目，
   * 申请 youtube.readonly 这类范围时，刷新令牌 7 天后失效；发布为"正式版"后没有这个期限（半年不用、被你移除授权时仍会失效）。
   */
  testingRefreshTtlDays: 7,
  /** 交互授权窗口最多等这么久（在窗口里登录、选账号）；超过后后台不再保活，界面说明"窗口没有交回结果" */
  interactiveMaxMs: 10 * 60_000,
} as const;

/**
 * 跨浏览器同步（用户 2026-12-26 要求，见 DECISIONS §146）：记录存进你自己 Google Drive 里只有 TubeMuse 看得见的应用数据文件夹。
 * drive.appdata 只够读写这个文件夹，看不到你 Drive 里别的文件（Google 列为"非敏感"范围，2026-12-25 核实）。只在你开启同步时才申请。
 */
export const DRIVE_APPDATA_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
export const CLOUD_SYNC = {
  /** 云端文件的格式版本：比这里新的不读，请你先更新这个浏览器里的 TubeMuse */
  formatVersion: 1,
  filePrefix: 'tubemuse-sync.',
  /** 学习包的内容：一版一个文件，写好就不再改（DECISIONS §165）。开头和上面的不一样，旧版本的 TubeMuse 不会把它当成记录文件 */
  packPrefix: 'tubemuse-study.',
  /** 同时下载几个学习包 */
  packConcurrency: 3,
  /** 你改了东西以后等这么久再传（连着改几下只传一次） */
  pushDelayMs: 4_000,
  /** 没有改动时，隔这么久看一次另一个浏览器有没有新的（分钟） */
  pullMinutes: 5,
  /** 打开侧边栏、设置页时顺便看一次；离上次不到这么久就不看 */
  openPullMs: 20_000,
  /** 失败后等多久再自动试：第 n 次失败等 n 档，之后都按最后一档 */
  retryMinutes: [1, 5, 15, 30],
  requestTimeoutMs: 30_000,
  /** Google 的简单 / 分段上传最大约 5 MB（2026-12-25 核实），留点余地 */
  maxFileBytes: 4_800_000,
  /** 一次找片的结果只带走排在前面的这么多个候选（展开也只看得到 20 条） */
  sessionCandidates: 30,
} as const;

/**
 * 换声（用户 2026-12-07 要求，见 DECISIONS §103）。
 * 声音格式、帧移是伴随服务里换声模型定的（companion/tubemuse_voice/__init__.py），两边必须一致；别的是扩展这边的取舍。
 */
export const VOICE_SWAP = {
  /** 与伴随服务约定的协议版本；对不上时明说要更新哪一边 */
  protocol: 1,
  /** 送去识别 / 换声的声音：单声道 16 位，这个采样率 */
  sampleRate: 22050,
  /** 换声模型的帧移（样本）。切块的边界都是它的整数倍：相邻两块重叠的部分才能算出同样的波形，接缝听不出来 */
  hop: 256,
  /** 一块多少帧（86 × 256 ÷ 22050 ≈ 1.0 秒）：认人、换声都以块为单位 */
  chunkHops: 86,
  /** 每块前后各带多少帧的上下文（43 帧 ≈ 0.5 秒；2026-12-07 实测：有这么多时，分块换出来的波形和整段换的只差峰值的千分之三左右，companion/selftest.py 每次都量） */
  contextHops: 43,
  /** 换好的声音与原声（或上一块）交叠多少帧（2 帧 ≈ 23 毫秒） */
  fadeHops: 2,
  /** 延后多少秒：默认、范围、步长。太短来不及换（那一块就放原声），太长拖动后等得久 */
  delay: { defaultSec: 4, minSec: 3, maxSec: 6, stepSec: 0.5 },
  /** 换好的声音至少提前这么多秒排进播放；来不及的那一块放原声（不硬塞，免得错位） */
  scheduleMarginSec: 0.08,
  /** 取声音的缓冲（样本，按音频上下文的采样率）：越大越不怕页面卡顿，多出来的延迟由"延后"吸收 */
  tapBuffer: 8192,
  /** 取声音时缺的样本不超过这么多就补上接着用（主线程忙时 Chromium 一次丢 128 个）；再多就把这一段作废、另起一段 */
  tapPatchFrames: 2048,
  /** 认人的阈值（余弦相似度，0–1）：window = 这一块连同前后文，chunk = 只看这一块。两个都过才换 */
  thresholds: {
    strict: { window: 0.62, chunk: 0.5 },
    normal: { window: 0.55, chunk: 0.42 },
    loose: { window: 0.48, chunk: 0.36 },
  },
  /** 上一块已经在换同一个人时，阈值放宽这么多（免得一句话中间忽换忽不换） */
  hysteresis: 0.06,
  /**
   * 说话人交替处收边：要换的这一块紧挨着"有人说话、但没认成黑名单里的人"的一块（是别人，或拿不准）时，别人的话可能有零点几秒落在这一块里。
   * 这一块靠那一侧有停顿的话，换声只换到停顿为止（停顿另一侧放原声）；找不到停顿就整块照换。
   * frameMs = 量响度的帧长；一帧的响度低于 max(quietFloor, 这一块最响那帧 × quietRatio) 算安静，连着安静 minPauseMs 以上算停顿；
   * 只看靠边 maxFrac 以内的停顿
   */
  turn: { frameMs: 10, quietRatio: 0.1, quietFloor: 0.003, minPauseMs: 120, maxFrac: 0.45 },
  /** 黑名单最多几个人 */
  maxSpeakers: 12,
  /** 名字最长多少字 */
  maxNameLength: 24,
  /** 登记样本：最少、建议、最多多少秒（用户要求"20–30 秒的样本"） */
  enroll: { minSec: 12, targetSec: 25, maxSec: 40 },
  /** 登记时样本自己和自己比的相似度低于这个值：多半混进了别人的声音或音乐，提醒重采 */
  enrollWarnBelow: 0.5,
  /** 试听：取样本开头这么多秒换一遍 */
  previewSec: 6,
  /** 各个请求最长等多久（毫秒）。认人 / 换声超时就放原声 */
  timeouts: { healthMs: 1500, scoreMs: 1500, convertMs: 3000, enrollMs: 60_000 },
  /**
   * 和后台的连接：每隔这么久发一条空消息（MV3 的后台 30 秒收不到消息就休眠，暂停、静音时没有声音可送）；
   * 连接还是断了（标签页在后台时定时器被浏览器放慢）就重新连，短时间内连着断这么多次才放弃
   */
  port: { pingMs: 20_000, maxReconnects: 3, reconnectWindowMs: 10_000 },
  /**
   * 音量：低于 min 当静音（不送去认人，延后的原声也不出）；音量变了之后，延后线里那几秒原声的补偿在变化点前后各留 marginSec 的余量（只会偏轻）；
   * 最近的音量变化最多记 maxHistory 条（拖着音量条不放时），再多就把最早的并掉
   */
  volume: { min: 0.02, marginSec: 0.08, maxHistory: 240 },
  /** 循环播放：播放位置从离结尾不到这么多秒跳到开头这么多秒之内，算是"绕回开头"（声音是接着来的，不清延后线），不算拖动 */
  loopSlackSec: 0.5,
  /**
   * 伴随服务连不上、连续出错这么多次（failures）后，停这么久（coolMs）再试（期间全部放原声，不每块都去撞）。
   * lateTimeouts：认人的请求连着这么多块都没等到（时限是按剩下的时间卡短了的，单看一块只算"来不及"）——它是真的没在回话，也歇一歇并明说。
   * 换声的请求等到超时没回来：coolMs 之内，剩的时间不比那次等的久就不再发；过后照常再试。
   * convertNoteScores：换声那一步出了错之后，连着这么多块认人成功、又没再换失败，那句出错的话就不再挂着
   */
  breaker: { failures: 2, coolMs: 5000, lateTimeouts: 4, convertNoteScores: 15 },
  /** 延后的画面：可选的最高线数、最高帧率、最多占多少内存（超了就降帧率，不撑爆标签页） */
  frame: { heights: [480, 720, 1080], maxFps: 30, maxBytes: 480 * 1024 * 1024 },
  /** 例行检查的间隔（毫秒） */
  tickMs: 250,
  /** 等音频上下文启动最多多久（毫秒）：页面还没被点过时 resume() 一直不返回 */
  resumeTimeoutMs: 1500,
} as const;

