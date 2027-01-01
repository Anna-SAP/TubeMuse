// @ts-check
// e2e 用的本机 mock 服务：模拟 Google 授权页、YouTube Data API v3、Anthropic、OpenAI（含语音转写）、X、豆瓣评论 RSS，以及 YouTube 播放页、小红书网页版（/xhs/）、X 网页版（/xpage/）、酷播（/kubb/）、B 站（/bili/）、优酷（/youku/）、腾讯视频（/qq/）、爱奇艺（/iqiyi/）、芒果TV（/mgtv/）、得到（/dedao/）、Suno（/suno/）、QQ 音乐（/qqmusic/）、Gmail（/gmail/）与 Hacker News（/hn/）。
// 只监听 127.0.0.1，记录每个请求供断言（例如 Key 只发往 LLM、令牌只发往 YouTube）。
import { driveMock, driveMode, GOOGLE_ACCOUNTS, YT_SCOPE } from './drive-mock.mjs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { biliCardsReply, biliMediaSeconds, biliPage, biliPagelistReply } from './bili-pages.mjs';
import { douyinMediaSeconds, douyinPage } from './douyin-pages.mjs';
import { igMediaSeconds, igPage } from './ig-pages.mjs';
import { kubbMediaSeconds, kubbPage } from './kubb-pages.mjs';
import { shortsMediaSeconds, shortsPage } from './shorts-pages.mjs';
import { xMediaSeconds, xPage } from './x-pages.mjs';
import { xAdsPage } from './x-ads-page.mjs';
import { xPostPage } from './x-post-pages.mjs';
import { X_SV, X_TF, X_TG, X_TS, xAuthorGate, xSlangAnswer, xSlangGate, xTranslateAnswer, xTranslatePage, xTranslateStatusPage } from './x-translate-page.mjs';
import { xAuthorResearch, xContextAnswer, xPeekStatusPage, xTimelinePage } from './x-timeline-pages.mjs';
import { xhsMediaSeconds, xhsPage } from './xhs-pages.mjs';
import { gmailPage } from './email-pages.mjs';
import { hnAnswer, hnPage } from './hn-pages.mjs';
import { storyBriefAnswer, storyPage, storyResearchContent } from './story-pages.mjs';
import { STUDY_VIDEO, studyAnswer, studyPace } from './study-pages.mjs';
import { xyzImage, xyzMedia, xyzPage, xyzToneIndex } from './xyz-pages.mjs';
import { youkuMediaSeconds, youkuPage } from './youku-pages.mjs';
import { qqMediaSeconds, qqPage } from './qq-pages.mjs';
import { iqiyiMediaSeconds, iqiyiPage } from './iqiyi-pages.mjs';
import { mgtvMediaSeconds, mgtvPage } from './mgtv-pages.mjs';
import { dedaoMediaSeconds, dedaoPage } from './dedao-pages.mjs';
import { isSunoCover, sunoMediaSeconds, sunoPage } from './suno-pages.mjs';
import { qqMusicPage } from './qqmusic-pages.mjs';
import { musePage } from './muse-pages.mjs';
import { VOICE_SWAP_VIDEO, VOICE_TURNS_VIDEO, voiceCompanionMock, voiceCompanionState, voiceMedia, voiceSwapWatchPage } from './voice-companion-mock.mjs';

export const PORT = 47321;
/** e2e 用的假 Client Secret：只有 mock 令牌端点认它 */
export const E2E_CLIENT_SECRET = 'e2e-client-secret-not-real';
const ORIGIN = `http://127.0.0.1:${PORT}`;
const HOUR = 3_600_000;

/** 豆瓣评论 RSS：35299923 用单测同一份夹具；1084336 是没有评论的图书；37322586 用于"跟随当前标签页"；其他 ID 返回 404 */
const DOUBAN_FEEDS = {
  35299923: readFileSync(new URL('../fixtures/douban-reviews.xml', import.meta.url), 'utf8'),
  1084336: '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>关于某书的最新评论</title><link>https://book.douban.com/subject/1084336/reviews</link></channel></rss>',
  37322586:
    '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>关于生日快乐的最新评论</title><link>https://movie.douban.com/subject/37322586/reviews</link>' +
    '<item><title>一场生日派对 (评论: 生日快乐)</title><link>https://movie.douban.com/review/17573365/</link><description><![CDATA[测试用户己评论: 生日快乐 (https://movie.douban.com/subject/37322586/)\n评价: 推荐\n\n撕开整座城市的缝隙...]]></description><dc:creator>测试用户己</dc:creator><pubDate>Mon, 27 Apr 2026 14:24:35 GMT</pubDate></item>' +
    '</channel></rss>',
};

/** @param {number} hoursAgo */
const ago = (hoursAgo) => new Date(Date.now() - hoursAgo * HOUR).toISOString();

/**
 * @typedef {{ id: string; title: string; channelId: string; channelTitle: string; hoursAgo: number; duration: string; views: number; likes: number; lang?: string; caption?: boolean; description?: string; tags?: string[] }} MockVideo
 */

/** @type {MockVideo[]} */
const AI_VIDEOS = [
  { id: 'ai01', title: 'AI 技术科普：大模型到底是怎么"思考"的', channelId: 'UCsciA', channelTitle: '科普星球', hoursAgo: 5, duration: 'PT18M20S', views: 386000, likes: 21000, lang: 'zh', description: '用 15 分钟讲清楚大模型的原理，适合入门。' },
  { id: 'ai02', title: 'AI explained: how transformers actually work', channelId: 'UCexplain', channelTitle: 'Explain Lab', hoursAgo: 20, duration: 'PT14M02S', views: 120000, likes: 7400, lang: 'en', description: 'A visual explainer of attention and transformers.' },
  { id: 'ai03', title: '【震惊】AI 一夜之间改变世界？？', channelId: 'UCclick', channelTitle: '流量快报', hoursAgo: 3, duration: 'PT6M10S', views: 2400000, likes: 9000, lang: 'zh', description: '点赞关注' },
  { id: 'ai04', title: 'AI 技术周报：本周最值得关注的 5 个进展', channelId: 'UCweekly', channelTitle: 'AI 周报台', hoursAgo: 30, duration: 'PT22M', views: 18000, likes: 1300, lang: 'zh' },
  { id: 'ai05', title: 'AI #shorts 一分钟看懂 GPU', channelId: 'UCshort', channelTitle: '短知识', hoursAgo: 8, duration: 'PT45S', views: 90000, likes: 5000, lang: 'zh' },
  { id: 'ai06', title: '图解 AI：从神经网络到大模型（科普讲解）', channelId: 'UCsciA', channelTitle: '科普星球', hoursAgo: 40, duration: 'PT25M', views: 210000, likes: 15000, lang: 'zh' },
  { id: 'ai07', title: 'Large language models explained for beginners', channelId: 'UCedu', channelTitle: 'EduMinute', hoursAgo: 12, duration: 'PT11M', views: 56000, likes: 3100, lang: 'en' },
  { id: 'ai08', title: 'AI 芯片科普：为什么 GPU 这么重要', channelId: 'UChw', channelTitle: '硬件研究所', hoursAgo: 26, duration: 'PT16M', views: 74000, likes: 4200, lang: 'zh' },
  { id: 'ai09', title: '一周前的 AI 新闻回顾', channelId: 'UCnews', channelTitle: '科技新闻', hoursAgo: 150, duration: 'PT9M', views: 30000, likes: 900, lang: 'zh' },
  { id: 'ai10', title: 'What is AI alignment? (explained)', channelId: 'UCexplain', channelTitle: 'Explain Lab', hoursAgo: 44, duration: 'PT19M', views: 98000, likes: 6100, lang: 'en' },
  { id: 'ai11', title: 'AI 技术入门：机器学习的三种范式', channelId: 'UCedu2', channelTitle: '学点技术', hoursAgo: 16, duration: 'PT13M', views: 22000, likes: 1900, lang: 'zh' },
  { id: 'ai12', title: 'AI 视频生成技术科普', channelId: 'UCvideo', channelTitle: '影像实验室', hoursAgo: 35, duration: 'PT10M30S', views: 47000, likes: 2600, lang: 'zh' },
];

/** @type {MockVideo[]} */
const SAFETY_VIDEOS = [
  { id: 'sf01', title: 'AI safety interview: a conversation with an alignment researcher', channelId: 'UCpod', channelTitle: 'Frontier Pod', hoursAgo: 60, duration: 'PT1H32M', views: 150000, likes: 8800, lang: 'en', caption: true },
  { id: 'sf02', title: 'Interview: how labs think about AI risk', channelId: 'UCtalk', channelTitle: 'Deep Talks', hoursAgo: 100, duration: 'PT1H05M', views: 64000, likes: 3900, lang: 'en', caption: true },
  { id: 'sf03', title: 'AI safety in 60 seconds #shorts', channelId: 'UCquick', channelTitle: 'Quick Takes', hoursAgo: 30, duration: 'PT50S', views: 12000, likes: 400, lang: 'en', caption: true },
  { id: 'sf04', title: 'AI safety interview (no subtitles)', channelId: 'UCraw', channelTitle: 'Raw Audio', hoursAgo: 70, duration: 'PT1H10M', views: 8000, likes: 300, lang: 'en', caption: false },
  { id: 'sf05', title: 'AI 安全访谈（中文）', channelId: 'UCzh', channelTitle: '中文播客', hoursAgo: 50, duration: 'PT1H20M', views: 30000, likes: 2000, lang: 'zh', caption: true },
  { id: 'sf06', title: 'Short AI safety interview', channelId: 'UCshort2', channelTitle: 'Brief', hoursAgo: 40, duration: 'PT25M', views: 20000, likes: 900, lang: 'en', caption: true },
];

/** Phase 2：在 mock 播放页上真正"看"的视频（时长单位：秒） */
export const WATCH_VIDEOS = [
  { id: 'p2Complete01', seconds: 720, title: '机器学习入门：梯度下降讲解', channelId: 'UCp2learn', channelTitle: '机器学习课堂', categoryId: '27' },
  { id: 'p2Glance0002', seconds: 900, title: '搞笑合集 第 8 期', channelId: 'UCp2fun', channelTitle: '快乐每一天', categoryId: '24' },
  { id: 'p2Half000003', seconds: 1200, title: '神经网络课程 第 2 讲', channelId: 'UCp2learn', channelTitle: '机器学习课堂', categoryId: '27' },
];
/**
 * 中文配音（DECISIONS §74）用的播放页：两分钟的视频，配音用 tests/fixtures/xyz-tones.m4a（约 92 秒）。
 * 原声是一个固定的 200 Hz 单音（振幅 0.2）：录片段时按这个频率单独量原声，看它在双语混音里是不是按 80% 混进去的（DECISIONS §76）
 */
export const DUB_VIDEO = { id: 'dubVideo0001', seconds: 120, toneHz: 200, toneAmp: 0.2 };
/** "保存完整双语视频"（DECISIONS §83）用的播放页：16 秒，和测试用的原视频文件 tests/fixtures/dub-source.mp4 一样长；原声同样是 200 Hz 的单音 */
export const DUB_FULL_VIDEO = { id: 'dubFull00001', seconds: 16, toneHz: 200, toneAmp: 0.2 };

/** 16-bit 单声道 16 kHz 的单音 WAV */
function toneWav(/** @type {number} */ seconds, /** @type {number} */ hz, /** @type {number} */ amp) {
  const rate = 16000;
  const n = rate * seconds;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * amp * 32767), 44 + i * 2);
  return buf;
}
let dubToneWav;
let dubFullToneWav;
/**
 * 自动字幕用的播放页：captions 决定播放器字幕按钮的样子（属性取自 2026-11 实测的 YouTube 播放器）。
 * 音频是"说话"的模拟：一段一段带谐波的声音，中间有停顿。
 */
export const SUBTITLE_VIDEOS = [
  { id: 'subNoCC00001', seconds: 14, captions: 'none' },
  { id: 'subHasCC0002', seconds: 10, captions: 'yes' },
  { id: 'subNoCC00003', seconds: 10, captions: 'none' },
  { id: 'subNoCC00004', seconds: 10, captions: 'none' },
  { id: 'subNoCC00005', seconds: 14, captions: 'none' },
  // 浏览器识别（e2e 里是按脚本出字的假识别器）；speech: 'network' 时它模拟"连不上语音服务"
  { id: 'subBrowse001', seconds: 14, captions: 'none' },
  { id: 'subBrowseNet', seconds: 10, captions: 'none', speech: 'network' },
  // 片段录制：有原生字幕（自动字幕不会自己开启，互不干扰）；带人声，便于检查录到的声音
  { id: 'clipFree0001', seconds: 20, captions: 'yes' },
  { id: 'clipRange001', seconds: 14, captions: 'yes' },
  { id: 'clipManual01', seconds: 14, captions: 'yes' },
  { id: 'clipSpa00001', seconds: 20, captions: 'yes' },
  { id: 'clipPreroll1', seconds: 30, captions: 'yes' },
  { id: 'clipShot0001', seconds: 14, captions: 'yes' },
  // 取消：录制中、暂停着各取消一次，再照常录一段（够长，中途不会放完）
  { id: 'clipCancel01', seconds: 40, captions: 'yes' },
  // 快进 / 后退（DECISIONS §110）：25 分钟，1–10 分钟各档都跳得开；只用来跳、不录声音，用安静的 8 kHz 声音（约 12 MB）
  { id: 'clipJump0001', seconds: 1500, captions: 'yes', silent: true },
];

/**
 * 多语字幕用的播放页：带假播放器（接口照 2026-11-02 实测的 YouTube 播放器）与字幕轨。
 * cues：[开始秒, 结束秒, 文字]；三种语言故意断句、起止时间都不同。empty：字幕接口对这条轨返回空；
 * stale：这个视频的字幕接口一律返回空（模拟播放器的令牌失效）；initial：页面打开时原生字幕已开着的语言。
 * sticky：你在 YouTube 保存的字幕偏好（开着 + 这种语言）——像真播放器一样，正片开始（页面打开或广告结束）后
 * 过一会儿（STICKY_DELAY_MS）自动打开它（2026-11-02 实测约 0.8 秒；这里放慢一点，稳定复现竞态）；adMs：先放这么久的广告。
 * replies：TubeMuse（不是播放器）第 1、2、3…次取这条轨时字幕接口怎么回——'ok'、HTTP 状态码、或 'slow:毫秒'（等这么久再正常回）；
 * 用完后一律 'ok'（模拟 2026-11-03 实测的 YouTube 字幕接口：慢、时不时 502）。
 * @typedef {{ lang: string; kind?: 'asr'; label: string; cues: [number, number, string][]; empty?: boolean; replies?: (string | number)[] }} MockCcTrack
 * @type {{ id: string; title?: string; author?: string; audioTracks?: string[]; seconds: number; lang?: string; initial?: string; sticky?: string; adMs?: number; stale?: boolean; shorts?: boolean; tracks: MockCcTrack[]; translationLangs: string[] }[]}
 */
export const CC_VIDEOS = [
  {
    // 像用户截图里的 MV：中文（简体）、English、Korean、Indonesian，没有自动生成的字幕；原声语言要查 YouTube 数据（ko）
    id: 'ccMulti0001',
    seconds: 16,
    lang: 'ko',
    tracks: [
      // 9 秒起的一句像真实歌词字幕那样在句中手动断成两行；13.3 秒有一句特别长的英文（测试"一种语言一行"的排版）
      { lang: 'zh-Hans', label: 'Chinese (Simplified)', cues: [[0.5, 4.0, '叫我的名字'], [4.2, 8.6, '循着彼此相连的脉络'], [9.0, 13.0, '哪怕双脚触不到底\n(diving for, diving for)']] },
      {
        lang: 'en',
        label: 'English',
        cues: [
          [0.5, 2.2, 'Call my name'],
          [2.3, 4.0, 'Lead me'],
          [4.2, 8.6, 'Along the lines that connect us'],
          [9.0, 13.0, "Even if my feet don't touch the ground\n(diving for, diving for)"],
          [13.3, 14.3, "Even if my feet don't touch the ground, I'm diving for it, diving for it, with every breath I take and every step I make, I keep on running through the night until the morning light, calling out your name again and again across the city streets"],
        ],
      },
      { lang: 'ko', label: 'Korean', cues: [[0.8, 4.3, '내 이름을 불러줘'], [4.5, 8.8, '서로 이어진 결을 따라'], [9.2, 13.2, "그거면 돼\nI'm diving for"]] },
      { lang: 'id', label: 'Indonesian', cues: [], empty: true },
    ],
    translationLangs: ['zh-Hans', 'zh-Hant', 'ja', 'fr'],
  },
  {
    // 像一场英文演讲：人工英文、自动生成英文、韩文；页面打开时原生英文字幕已开着
    id: 'ccNative0002',
    seconds: 16,
    lang: 'en',
    initial: 'en',
    tracks: [
      { lang: 'en', label: 'English', cues: [[0.5, 3.0, 'So in college,'], [3.1, 6.0, 'I was a government major,'], [6.2, 10.0, 'which means I had to write a lot of papers.']] },
      { lang: 'en', kind: 'asr', label: 'English (auto-generated)', cues: [[0.5, 3.0, 'so in college'], [3.1, 6.0, 'i was a government major']] },
      { lang: 'ko', label: 'Korean', cues: [[0.8, 3.4, '대학에 다닐 때'], [3.6, 6.2, '정치학을 전공했어요']] },
    ],
    translationLangs: ['zh-Hans', 'ja'],
  },
  { id: 'ccNoTrack003', seconds: 10, tracks: [], translationLangs: [] },
  // "保存完整双语视频"带上原声字幕（DECISIONS §84）：一场英文演讲，只有自动生成的英文字幕和作者上传的中文字幕；原生字幕关着。
  // 16 秒，和测试用的原视频文件 tests/fixtures/dub-source.mp4 一样长
  {
    id: 'ccDubSubs007',
    seconds: 16,
    lang: 'en',
    tracks: [
      { lang: 'zh-Hans', label: 'Chinese (Simplified)', cues: [[0.5, 3.0, '上大学的时候'], [3.1, 6.0, '我学的是政治学']] },
      { lang: 'en', kind: 'asr', label: 'English (auto-generated)', cues: [[0.5, 3.0, 'so in college'], [3.1, 6.0, 'i was a government major'], [6.2, 10.0, 'which means i had to write a lot of papers'], [12.0, 15.0, 'thank you']] },
    ],
    translationLangs: ['zh-Hans', 'ja'],
  },
  // 用户报告的 bug（2026-11-02）：你保存的偏好是"字幕开、中文（简体）"，播放器在正片开始后自动打开它。
  // 0006：没有广告，页面一打开（勾选了"自动显示"）；0005：先放 2.5 秒广告，你在广告期间点了"显示多语字幕"
  {
    id: 'ccSticky0006',
    seconds: 16,
    lang: 'ko',
    sticky: 'zh-Hans',
    tracks: [
      { lang: 'zh-Hans', label: 'Chinese (Simplified)', cues: [[0.5, 4.0, '叫我的名字'], [4.2, 8.6, '循着彼此相连的脉络']] },
      { lang: 'en', label: 'English', cues: [[0.5, 2.2, 'Call my name'], [2.3, 4.0, 'Lead me'], [4.2, 8.6, 'Along the lines that connect us']] },
      { lang: 'ko', label: 'Korean', cues: [[0.8, 4.3, '내 이름을 불러줘'], [4.5, 8.8, '서로 이어진 결을 따라']] },
    ],
    translationLangs: ['zh-Hans', 'ja'],
  },
  {
    id: 'ccSticky0005',
    seconds: 16,
    lang: 'ko',
    sticky: 'zh-Hans',
    adMs: 2500,
    tracks: [
      { lang: 'zh-Hans', label: 'Chinese (Simplified)', cues: [[0.5, 4.0, '叫我的名字'], [4.2, 8.6, '循着彼此相连的脉络']] },
      { lang: 'en', label: 'English', cues: [[0.5, 2.2, 'Call my name'], [2.3, 4.0, 'Lead me'], [4.2, 8.6, 'Along the lines that connect us']] },
      { lang: 'ko', label: 'Korean', cues: [[0.8, 4.3, '내 이름을 불러줘'], [4.5, 8.8, '서로 이어진 결을 따라']] },
    ],
    translationLangs: ['zh-Hans', 'ja'],
  },
  // 用户报告（2026-11-03）：一直"正在读取字幕…"。韩文第一次 9 秒才回；英文先 502 两次；中文先 404（关掉再打开后才好）
  {
    id: 'ccFlaky00007',
    seconds: 16,
    lang: 'ko',
    tracks: [
      { lang: 'ko', label: 'Korean', cues: [[0.8, 4.3, '내 이름을 불러줘']], replies: ['slow:9000'] },
      { lang: 'en', label: 'English', cues: [[0.5, 4.0, 'Call my name']], replies: [502, 502] },
      { lang: 'zh-Hans', label: 'Chinese (Simplified)', cues: [[0.5, 4.0, '叫我的名字']], replies: [404] },
    ],
    translationLangs: ['ja'],
  },
  // 2026-11-11：多语字幕也支持 Shorts（DECISIONS §67）。页面是 /shorts/ccShorts0008，假播放器挂在 #shorts-player 上，
  // 同一页面里藏着一个播放页的 #movie_player（另一个视频的字幕轨，见 ccShortsPage），多语字幕不应碰它
  {
    id: 'ccShorts0008',
    shorts: true,
    seconds: 12,
    lang: 'ko',
    tracks: [
      { lang: 'ko', label: 'Korean', cues: [[0.5, 4.0, '쇼츠 자막 테스트'], [4.2, 8.0, '두 번째 문장']] },
      { lang: 'en', label: 'English', cues: [[0.5, 4.0, 'Shorts caption test'], [4.2, 8.0, 'Second line']] },
      { lang: 'zh-Hans', label: 'Chinese (Simplified)', cues: [[0.5, 4.0, 'Shorts 字幕测试'], [4.2, 8.0, '第二句']] },
    ],
    translationLangs: ['ja'],
  },
  {
    id: 'ccStale00004',
    seconds: 10,
    stale: true,
    tracks: [
      { lang: 'en', label: 'English', cues: [[0.5, 3, 'never shown']] },
      { lang: 'ko', label: 'Korean', cues: [[0.5, 3, 'never shown']] },
      { lang: 'ja', label: 'Japanese', cues: [[0.5, 3, 'never shown']] },
    ],
    translationLangs: ['zh-Hans'],
  },
  // 英文视频学习包（DECISIONS §164）：一段约 4000 词的英文访谈
  STUDY_VIDEO,
];

/**
 * 假播放器（在播放页里运行）：getPlayerResponse / getOption / setOption / loadModule 与真播放器同名同形；
 * 选了字幕轨就像真播放器一样自己用 XHR 发出带 pot 令牌的字幕请求（加 x-mock-player 头，便于区分谁发的），
 * 并把字幕画进自己的 .ytp-caption-window-container。
 * window.__playerCalls：改动性调用（setOption / loadModule / unloadModule）；
 * window.__foreign：播放器自己的字幕窗口、字幕按钮的 aria-pressed、本扩展的 [data-tubemuse] 层以外的任何 DOM 变化
 * （放广告的页面里播放器自己切换 ad-showing 也除外）。
 * 播放器按 sticky 自动打开字幕走内部路径，不记进 __playerCalls（真播放器也不经过公开的 setOption）。
 * @param {(typeof CC_VIDEOS)[number]} cfg
 * @param {number} stickyDelayMs
 */
function mockPlayer(cfg, stickyDelayMs) {
  // Shorts 的播放器是 #shorts-player（真实页面里的播放器配置写明的根元素），播放页的是 #movie_player
  const p = /** @type {any} */ (document.getElementById(cfg.shorts ? 'shorts-player' : 'movie_player'));
  const video = /** @type {HTMLVideoElement} */ (p.querySelector('video'));
  const box = /** @type {HTMLElement} */ (p.querySelector('.ytp-caption-window-container'));
  const btn = p.querySelector('.ytp-subtitles-button');
  const w = /** @type {any} */ (window);
  const calls = (w.__playerCalls = /** @type {unknown[]} */ ([]));
  w.__foreign = [];
  let n = 0;
  /** @type {Record<string, unknown>} */
  let track = {};
  /** @type {{ tStartMs: number; dDurationMs: number; segs: { utf8: string }[] }[]} */
  let cues = [];
  const base = (/** @type {MockCcTrack} */ t) =>
    `${location.origin}/api/timedtext?v=${cfg.id}&ei=mock&caps=asr&opi=1&xoaf=5&hl=en&ip=0.0.0.0&ipbits=0&expire=9999999999&sparams=ip,ipbits,expire,v,ei,caps,opi,xoaf&signature=MOCKSIG&key=yt8&lang=${t.lang}${t.kind ? '&kind=asr' : ''}`;
  const captionTracks = cfg.tracks.map((t) => ({ baseUrl: base(t), name: { simpleText: t.label }, vssId: `${t.kind ? 'a' : ''}.${t.lang}`, languageCode: t.lang, ...(t.kind ? { kind: 'asr' } : {}), isTranslatable: true }));
  const response = {
    videoDetails: { videoId: cfg.id, ...(cfg.title ? { title: cfg.title, author: cfg.author, lengthSeconds: String(cfg.seconds) } : {}) },
    ...(cfg.tracks.length ? { captions: { playerCaptionsTracklistRenderer: { captionTracks, ...(cfg.audioTracks ? { audioTracks: cfg.audioTracks.map((audioTrackId) => ({ audioTrackId })) } : {}), translationLanguages: cfg.translationLangs.map((c) => ({ languageCode: c, languageName: { simpleText: `lang:${c}` } })) } } } : {}),
  };
  const draw = () => {
    const t = video.currentTime * 1000;
    const c = track.languageCode ? cues.find((e) => e.tStartMs <= t && t < e.tStartMs + e.dDurationMs) : undefined;
    const text = c ? c.segs.map((s) => s.utf8).join('') : '';
    if (box.dataset.text === text) return;
    box.dataset.text = text;
    box.replaceChildren();
    if (!text) return;
    const win = document.createElement('div');
    win.className = 'caption-window';
    const line = document.createElement('span');
    line.className = 'caption-visual-line';
    line.textContent = text;
    win.append(line);
    box.append(win);
  };
  p.getPlayerResponse = () => response;
  p.getOption = (/** @type {string} */ m, /** @type {string} */ o) => (m === 'captions' && o === 'track' ? track : undefined);
  p.loadModule = (/** @type {string} */ m) => calls.push(['loadModule', m]);
  p.unloadModule = (/** @type {string} */ m) => calls.push(['unloadModule', m]);
  p.setOption = (/** @type {string} */ m, /** @type {string} */ o, /** @type {any} */ v) => {
    calls.push(['setOption', m, o, JSON.stringify(v)]);
    if (m === 'captions' && o === 'track') select(v);
  };
  /** 你保存的字幕偏好：像真播放器一样，选了轨就记成"开着"，关掉就记成"关着"（实测 yt-player-caption-persistence） */
  let persisted = !!cfg.sticky;
  /** 正片开始时读一次保存的偏好，过一会儿照它打开字幕（不管这期间别人选过什么——用户截图里正是这样） */
  const contentStart = () => {
    const want = persisted ? cfg.sticky : undefined;
    if (want) setTimeout(() => select({ languageCode: want }), stickyDelayMs);
  };
  function select(/** @type {any} */ v) {
    const t = v?.languageCode ? (cfg.tracks.find((x) => x.lang === v.languageCode && (x.kind ?? '') === (v.kind ?? '')) ?? cfg.tracks.find((x) => x.lang === v.languageCode)) : undefined;
    persisted = !!t;
    if (!t) {
      track = {};
      cues = [];
      btn?.setAttribute('aria-pressed', 'false');
      return draw();
    }
    track = { languageCode: t.lang, languageName: t.label, displayName: t.label, kind: t.kind ?? '', name: '', id: null, is_translateable: true, vss_id: `${t.kind ? 'a' : ''}.${t.lang}` };
    btn?.setAttribute('aria-pressed', 'true');
    const xhr = new XMLHttpRequest();
    xhr.open('GET', `${base(t)}&potc=1&pot=MOCKPOT-${cfg.id}-${++n}&fmt=json3&c=WEB&cver=2.20261030`);
    xhr.setRequestHeader('x-mock-player', '1');
    xhr.onload = () => {
      try {
        cues = (JSON.parse(xhr.responseText || '{}').events ?? []).filter((/** @type {any} */ e) => e.segs);
      } catch {
        cues = [];
      }
      draw();
    };
    xhr.send();
  };
  video.addEventListener('timeupdate', draw);
  video.addEventListener('seeked', draw);
  new MutationObserver((ms) => {
    for (const m of ms) {
      const el = /** @type {Element} */ (m.target.nodeType === 1 ? m.target : m.target.parentElement);
      if (el.closest('.ytp-caption-window-container') || el.closest('[data-tubemuse]')) continue;
      if (m.type === 'attributes' && m.attributeName === 'aria-pressed' && el === btn) continue;
      if (m.type === 'attributes' && m.attributeName === 'class' && el === p && cfg.adMs) continue;
      if (m.type === 'childList' && el === p && [...m.addedNodes, ...m.removedNodes].every((x) => x.nodeType === 1 && /** @type {Element} */ (x).hasAttribute('data-tubemuse'))) continue;
      w.__foreign.push(`${m.type}:${el.tagName}.${el.className}:${m.attributeName ?? ''}`);
    }
  }).observe(p, { subtree: true, childList: true, attributes: true, characterData: true });
  if (cfg.initial) p.setOption('captions', 'track', { languageCode: cfg.initial });
  // 先放广告（同一个播放器，加 ad-showing），广告结束正片开始；没有广告时页面打开即正片开始
  if (cfg.adMs) {
    p.classList.add('ad-showing');
    setTimeout(() => {
      p.classList.remove('ad-showing');
      contentStart();
    }, cfg.adMs);
  } else contentStart();
}

/**
 * Shorts 页面上藏着的播放页播放器（YouTube 站内跳转后留下的，里面是上一个视频）：有播放器的接口、另一个视频的字幕轨，
 * 被调用时记进 window.__staleCalls（多语字幕不应碰它）。
 */
function staleWatchPlayer() {
  const p = /** @type {any} */ (document.getElementById('movie_player'));
  const w = /** @type {any} */ (window);
  const calls = (w.__staleCalls = /** @type {unknown[]} */ ([]));
  const response = {
    videoDetails: { videoId: 'ccMulti0001' },
    captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ baseUrl: '/api/timedtext?v=ccMulti0001&lang=fr', name: { simpleText: 'French' }, vssId: '.fr', languageCode: 'fr', isTranslatable: true }], translationLanguages: [] } },
  };
  p.getPlayerResponse = () => (calls.push(['getPlayerResponse']), response);
  p.getOption = (/** @type {string} */ m, /** @type {string} */ o) => (calls.push(['getOption', m, o]), {});
  p.setOption = (/** @type {string} */ m, /** @type {string} */ o, /** @type {unknown} */ v) => calls.push(['setOption', m, o, JSON.stringify(v)]);
  p.loadModule = (/** @type {string} */ m) => calls.push(['loadModule', m]);
}

/** 仿 Shorts 的多语字幕页面：结构同 shorts-pages.mjs（只有当前这一格里有播放器，另藏着一个播放页的 #movie_player） */
function ccShortsPage(/** @type {(typeof CC_VIDEOS)[number]} */ cv) {
  return (
    `<!doctype html><html><head><meta charset="utf-8"><title>Shorts 多语字幕测试 #shorts - YouTube</title><style>body{margin:0}` +
    `#shorts-player{position:relative;width:315px;height:560px;background:#000;overflow:hidden}#shorts-player video{width:100%;height:100%}` +
    `.ytp-caption-window-container{position:absolute;left:0;right:0;bottom:140px;text-align:center;color:#fff;font:16px sans-serif}` +
    `#movie_player{position:relative;width:640px;height:360px}</style></head><body><ytd-app id="app"><ytd-page-manager>` +
    `<ytd-shorts><div id="shorts-container"><div id="shorts-inner-container"><div id="0" class="reel-video-in-sequence-new"><div id="reel-overlay-container">` +
    `<ytd-reel-video-renderer id="reel-video-renderer"><div id="short-video-container"><div class="player-wrapper"><div id="player-container"><ytd-player id="player"><div id="container">` +
    `<div id="shorts-player" class="html5-video-player"><div class="html5-video-container"><video class="video-stream html5-main-video" preload="auto" loop src="/media/${cv.id}.wav"></video></div>` +
    `<div class="ytp-caption-window-container"></div></div>` +
    `</div></ytd-player></div></div></div><div id="experiment-overlay"><div class="meta">频道名 · 标题</div></div></ytd-reel-video-renderer></div></div>` +
    `<div id="1" class="reel-video-in-sequence-new"><div class="reel-video-in-sequence-thumbnail"></div></div></div></div></ytd-shorts>` +
    `<ytd-watch-flexy hidden><div id="movie_player" class="html5-video-player ytp-autohide"><video preload="auto"></video><div class="ytp-caption-window-container"></div></div></ytd-watch-flexy>` +
    `</ytd-page-manager></ytd-app><script>(${staleWatchPlayer.toString()})();(${mockPlayer.toString()})(${JSON.stringify(cv)}, ${STICKY_DELAY_MS})</script></body></html>`
  );
}

/** 播放器在正片开始后多久按你保存的偏好打开字幕（实测约 0.8 秒；放慢到 1 秒，让内容脚本稳定地先于它完成第一次检查） */
const STICKY_DELAY_MS = 1_000;

const WATCH_AS_MOCK = WATCH_VIDEOS.map((w) => ({ id: w.id, title: w.title, channelId: w.channelId, channelTitle: w.channelTitle, hoursAgo: 200, duration: `PT${w.seconds}S`, views: 1000, likes: 10, lang: 'zh', categoryId: w.categoryId }));

/** Phase 3：新博主发现的候选（都未订阅；UCold 不活跃，不应被推荐） */
const NEW_CREATOR_VIDEOS = ['UCnewA', 'UCnewB', 'UCnewC', 'UCnewD', 'UCnewE', 'UCnewF', 'UCnewG'].flatMap((ch, i) =>
  [0, 1, 2, 3].map((j) => ({ id: `${ch.slice(2)}v${j}xxxxx`, title: `${ch.slice(-1)} 频道：AI 进阶第 ${j + 1} 课`, channelId: ch, channelTitle: `新锐频道 ${ch.slice(-1)}`, hoursAgo: 24 * (i + j + 1), duration: 'PT15M', views: 20000, likes: 900, lang: 'zh' })),
).concat([{ id: 'oldv0xxxxxxx', title: '很久以前的视频', channelId: 'UCold', channelTitle: '停更频道', hoursAgo: 24 * 300, duration: 'PT15M', views: 1, likes: 1, lang: 'zh' }]);

/** 多语字幕的播放页也能被 videos.list 查到（原声语言） */
/** ccMulti0001 的简介里带章节列表（「问 muse」从官方 videos.list 给的简介里认章节） */
export const CC_MULTI_DESCRIPTION = '多语字幕测试用的视频。\n\n0:00 开场\n0:05 第二段\n0:10 结尾';
const CC_AS_MOCK = CC_VIDEOS.filter((c) => c.lang).map((c) => ({
  id: c.id,
  title: `多语字幕测试 ${c.id}`,
  channelId: 'UCccmock',
  channelTitle: 'CC Mock',
  hoursAgo: 300,
  duration: `PT${c.seconds}S`,
  views: 1000,
  likes: 10,
  lang: c.lang,
  ...(c.id === 'ccMulti0001' ? { description: CC_MULTI_DESCRIPTION } : {}),
}));

const ALL = [...AI_VIDEOS, ...SAFETY_VIDEOS, ...WATCH_AS_MOCK, ...NEW_CREATOR_VIDEOS, ...CC_AS_MOCK];
const SUBSCRIPTIONS = [
  { id: 'UCsciA', title: '科普星球', description: '用动画讲科学与技术' },
  { id: 'UCexplain', title: 'Explain Lab', description: 'Visual explainers about AI and computing' },
  { id: 'UCcook', title: '深夜食堂', description: '家常菜教程' },
];
const LIKED = [AI_VIDEOS[0], AI_VIDEOS[1], AI_VIDEOS[5]];

/** @param {MockVideo} v */
function videoResource(v) {
  return {
    kind: 'youtube#video',
    id: v.id,
    snippet: {
      publishedAt: ago(v.hoursAgo),
      channelId: v.channelId,
      title: v.title,
      description: v.description ?? '',
      channelTitle: v.channelTitle,
      tags: v.tags ?? [],
      defaultAudioLanguage: v.lang,
      categoryId: /** @type {any} */ (v).categoryId,
      liveBroadcastContent: 'none',
      thumbnails: { medium: { url: `${ORIGIN}/thumb/${v.id}.png` } },
    },
    contentDetails: { duration: v.duration, caption: v.caption ? 'true' : 'false', definition: 'hd' },
    statistics: { viewCount: String(v.views), likeCount: String(v.likes) },
  };
}

const empty = (/** @type {Partial<Record<string, unknown>>} */ c) => ({
  label: '', importance: 'hard', terms: [], language: '', withinHours: 0, minMinutes: 0, maxMinutes: 0, format: 'none', aspect: 'none',
  channelNames: [], mode: 'none', minViews: 0, count: 0, sortBy: 'none', eventType: 'none', regionCode: '', description: '', ...c,
});

/** 假 LLM：按任务与口令返回固定的结构化结果（真实 LLM 的解析质量需手测） */
/** 小宇宙：收到的转写（认出的段号与提示词）与校对请求，供断言 @type {{ k: number | undefined; prompt: string }[]} */
export const xyzTranscribes = [];
/** @type {string[]} */
export const xyzPolishes = [];
/** 从配音音频识别字幕（DECISIONS §91）：收到的转写（认出的段号与提示词）与校对请求，供断言 @type {{ k: number | undefined; prompt: string }[]} */
export const dubTranscribes = [];
/** @type {string[]} */
export const dubProofs = [];

function llmAnswer(/** @type {string} */ system, /** @type {string} */ user) {
  if (system.includes('兴趣画像')) {
    return {
      clusters: [
        { name: 'AI 与计算科普', description: '人工智能原理与技术讲解', keywords: ['AI', '大模型', 'transformer', '机器学习', 'GPU'], channelRefs: ['c1', 'c2'], nature: 'learning' },
        { name: '做饭', description: '家常菜', keywords: ['菜谱', '做饭'], channelRefs: ['c3'], nature: 'other' },
      ],
    };
  }
  if (system.includes('汇总邮件总评员')) {
    const { counts } = /** @type {{ counts: { read: number } }} */ (JSON.parse(user.slice(user.indexOf('\n') + 1)));
    return counts.read > 0
      ? { summary: '这一封以数据库和智能体的实战复盘为主，先看 Postgres 迁移那篇。', whyNone: '' }
      : { summary: '这一封全是工具清单和入门介绍，没有实战内容。', whyNone: '这些文章都没有一手经验或数据，分数最高的那篇也只是常见的入门介绍。' };
  }
  if (system.includes('文章价值评估员')) {
    const items = /** @type {{ id: string; title: string }[]} */ (JSON.parse(user.slice(user.indexOf('\n') + 1)));
    return {
      items: items.map((i) => {
        const score = /Postmortem|Benchmark/.test(i.title) ? 9 : /Replayed Traces/.test(i.title) ? 8 : /Introduction/.test(i.title) ? 5 : /Best AI Tools/.test(i.title) ? 2 : 0;
        return { id: i.id, score, reason: score >= 7 ? '有具体的一手数据' : score === 0 ? '典型的标题党' : '常见的入门内容' };
      }),
    };
  }
  const hn = hnAnswer(system, user);
  if (hn) return hn;
  const study = studyAnswer(system, user);
  if (study) return study;
  if (system.includes('故事整理员')) return storyBriefAnswer();
  if (system.includes('X 帖子解读员')) return xContextAnswer(user);
  if (system.includes('X 俚语解释员')) return xSlangAnswer(user);
  if (system.includes('X 帖子翻译员')) return xTranslateAnswer(user);
  if (system.includes('只回复')) return { ok: true };
  if (system.includes('你是字幕校对。输入是一段中文配音音频')) {
    // 配音字幕校对：每句末尾加一个"（校）"标记，便于断言校对过没有、哪句对哪句
    dubProofs.push(user);
    const items = /** @type {{ id: string; text: string }[]} */ (JSON.parse(user.slice(user.indexOf('待校对（JSON）：\n') + '待校对（JSON）：\n'.length)));
    return { items: items.map((i) => ({ id: i.id, text: `${i.text}（校）` })) };
  }
  if (system.includes('播客字幕的校对兼翻译')) {
    // 小宇宙：中文加一个"（校）"标记，英文带上同一个编号，便于断言哪句对哪句、校对过没有
    xyzPolishes.push(user);
    const items = /** @type {{ id: string; text: string }[]} */ (JSON.parse(user.slice(user.indexOf('待处理（JSON）：\n') + '待处理（JSON）：\n'.length)));
    return { items: items.map((i) => ({ id: i.id, zh: `${i.text}（校）`, en: `This is segment ${/第(\d+)段/.exec(i.text)?.[1] ?? '?'}` })) };
  }
  if (system.includes('视频字幕翻译')) {
    // 当前这句形如"第 N 句：……"：译文带上同一个编号，便于断言哪句对哪句
    const n = /当前字幕：\n第 (\d+) 句/.exec(user)?.[1] ?? '?';
    return { translation: `Where was I? (${n})` };
  }
  if (system.includes('学习记录助手')) {
    // 像真 LLM 一样按观看程度挑：看完的进"学了什么"，部分观看的进"值得回看"
    const lines = user.split('\n');
    const refOf = (/** @type {string} */ status) => lines.find((l) => /^v\d+ \|/.test(l) && l.includes(`| ${status}`))?.split(' |')[0];
    const done = refOf('看完');
    const half = refOf('部分观看');
    return {
      headline: '今天主要在补机器学习基础',
      learned: done ? [{ ref: done, takeaway: '弄清了梯度下降的直觉' }] : [],
      revisit: half ? [{ ref: half, reason: '只看了一半，后半段是重点' }] : [],
      goalLink: '和"把大模型原理补上"的目标一致：今天打了基础。',
    };
  }
  if (system.includes('热点编辑')) {
    const refs = [...user.matchAll(/^(p\d+) \|/gm)].map((m) => m[1]);
    const names = ['智能体框架发布', '开源模型更新', '推理加速新方法', '多模态评测', '编程助手对比', '本地部署实践'];
    return {
      hotspots: refs.slice(0, 6).map((r, i) => ({ title: names[i % names.length], summary: '多位开发者在讨论这次发布的实测表现。', refs: [r], utterance: `找最近两天讲解${names[i % names.length]}的视频` })),
    };
  }
  if (system.includes('自省助手')) {
    const refs = [...user.matchAll(/^(r\d+) \|/gm)].map((m) => m[1]);
    return { overview: '低分主要来自英文速览和标题党。', patterns: [{ pattern: '标题党视频排得太靠前', suggestion: '继续给这类视频打低分，或在回显里加"排除词"', refs }] };
  }
  if (/Shorts/i.test(user)) {
    return {
      interpretation: '找近一周发布、一小时以上、带字幕的英文 AI 安全访谈，排除 Shorts',
      topic: 'AI 安全',
      queries: [{ q: 'AI safety interview', language: 'en' }],
      constraints: [
        empty({ kind: 'language', span: '英文', language: 'en' }),
        empty({ kind: 'duration', span: '一小时以上', minMinutes: 60 }),
        empty({ kind: 'recency', span: '近一周', withinHours: 168 }),
        empty({ kind: 'caption', span: '带字幕' }),
        empty({ kind: 'exclude_shorts', span: '不要 Shorts' }),
        empty({ kind: 'topic', span: 'AI 安全', terms: ['AI safety', 'AI 安全', 'alignment'] }),
        empty({ kind: 'format', span: '访谈', format: 'interview', terms: ['interview', '访谈', 'conversation'] }),
      ],
    };
  }
  return {
    interpretation: '找两天内发布的、讲解 AI 技术的科普视频，越新越好',
    topic: 'AI 技术',
    queries: [
      { q: 'AI 技术 科普', language: 'zh' },
      { q: 'AI explained', language: 'en' },
    ],
    constraints: [
      empty({ kind: 'recency', span: '两天内', withinHours: 48 }),
      empty({ kind: 'sort', span: '最新', sortBy: 'recency' }),
      empty({ kind: 'topic', span: 'AI 技术', terms: ['AI 技术', 'AI', '人工智能'] }),
      empty({ kind: 'format', span: '科普', format: 'explainer', terms: ['科普', '讲解', 'explained', 'explainer'] }),
    ],
  };
}

/** 8kHz、8 位单声道的静音 WAV（真实可播放，让内容脚本读到真实的播放器状态） */
const wavCache = new Map();
/** @param {number} seconds */
function silentWav(seconds) {
  if (wavCache.has(seconds)) return wavCache.get(seconds);
  const rate = 8000;
  const n = rate * seconds;
  const buf = Buffer.alloc(44 + n, 128);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate, 28);
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n, 40);
  wavCache.set(seconds, buf);
  return buf;
}

/** 16kHz、16 位单声道的"说话"WAV：0.5 秒静音后，1.6 秒声音 + 0.8 秒停顿反复 */
const speechCache = new Map();
/** @param {number} seconds */
function speechWav(seconds) {
  if (speechCache.has(seconds)) return speechCache.get(seconds);
  const rate = 16000;
  const n = rate * seconds;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const inBurst = t >= 0.5 && (t - 0.5) % 2.4 < 1.6;
    const v = inBurst ? 0.3 * (0.7 * Math.sin(2 * Math.PI * 220 * t) + 0.3 * Math.sin(2 * Math.PI * 660 * t)) : 0;
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  speechCache.set(seconds, buf);
  return buf;
}

let transcribeCounter = 0;
/**
 * 语音转写的模拟故障（只有测试脚本经 /e2e/transcribe-mode 设置，浏览器不会访问）：
 * ok = 正常；quota = 一直 429 credit_balance_exhausted；slowdown = 接下来 N 次 429 slow_down（带 Retry-After），之后正常；
 * slow = 照常回答，但每个请求晚 delayMs 毫秒才回（测试来得及在识别到一半时点"停止"）
 */
/** @type {{ mode: 'ok' | 'quota' | 'slowdown' | 'slow'; remaining: number; retryAfter: number; delayMs: number }} */
const transcribeFault = { mode: 'ok', remaining: 0, retryAfter: 0, delayMs: 0 };

/**
 * 模拟授权页的节奏（只有测试脚本经 /e2e/authorize-mode 设置）：
 * instant = 直接 302 回跳；slow = 像真实的 Google 一样先显示页面，过 delayMs 才回跳（用户在窗口里登录、选账号的时间）
 */
/** @type {{ mode: 'instant' | 'slow'; delayMs: number }} */
const authorizePace = { mode: 'instant', delayMs: 0 };

/**
 * 模拟 Google 令牌端点（授权码 + PKCE + 刷新令牌）。
 * 授权页发的授权码 → 记下 code_challenge 与回跳地址；换令牌时校验 Client Secret、回跳地址与 PKCE verifier。
 * /e2e/token-mode?mode=revoked 让现有刷新令牌全部失效（模拟测试状态 7 天到期、或你在 Google 账号里移除了授权）。
 */
/** @type {Map<string, { challenge: string; redirect: string; scope: string; account: string }>} */
const oauthCodes = new Map();
/** 刷新令牌 → 授了哪些范围、哪个账号 @type {Map<string, { scope: string; account: string }>} */
const liveRefresh = new Map();
let oauthCounter = 0;

// 1×1 PNG（缩略图占位）
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mN8+P9/PQAJ1wN/0KxJWAAAAABJRU5ErkJggg==', 'base64');

/**
 * @typedef {{ method: string; path: string; query: Record<string, string>; headers: Record<string, string | string[] | undefined>; body: string }} Recorded
 */

let xCounter = 0;
/** 多语字幕：TubeMuse 第几次取某条轨（视频|语言|kind → 次数），按 MockCcTrack.replies 决定怎么回 */
const ccAttempts = new Map();

export function startMockServer() {
  /** @type {Recorded[]} */
  const requests = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', ORIGIN);
    let body = '';
    /** @type {Buffer[]} */
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      body = raw.toString('utf8');
      requests.push({ method: req.method ?? 'GET', path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body });
      const cors = {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET,POST,PATCH,OPTIONS',
      };
      const send = (/** @type {number} */ status, /** @type {unknown} */ data) => {
        res.writeHead(status, { 'content-type': 'application/json', ...cors });
        res.end(JSON.stringify(data));
      };
      if (req.method === 'OPTIONS') {
        res.writeHead(204, cors);
        return res.end();
      }
      const p = url.pathname;
      // Google Drive 的应用数据文件夹（跨浏览器同步，DECISIONS §146）
      const drive = driveMock(req.method ?? 'GET', url, req.headers, body);
      if (drive) {
        res.writeHead(drive.status, { 'content-type': 'application/json', ...cors });
        return res.end(drive.text ?? JSON.stringify(drive.json));
      }
      // 仿小红书、X 网页版、酷播、YouTube Shorts 等的视频：一段有声音的 WAV（同源，与真实页面的 blob: 流一样读得到）
      const mediaSeconds = xhsMediaSeconds(p) ?? xMediaSeconds(p) ?? kubbMediaSeconds(p) ?? igMediaSeconds(p) ?? douyinMediaSeconds(p) ?? biliMediaSeconds(p) ?? youkuMediaSeconds(p) ?? qqMediaSeconds(p) ?? iqiyiMediaSeconds(p) ?? mgtvMediaSeconds(p) ?? dedaoMediaSeconds(p) ?? shortsMediaSeconds(p) ?? sunoMediaSeconds(p);
      if (mediaSeconds !== undefined) {
        const wav = speechWav(mediaSeconds);
        res.writeHead(200, { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': wav.length });
        return res.end(wav);
      }
      // 仿小宇宙的单集页（/xyz/episode/<ID>）与它的音频 CDN（/xyzmedia/…，带分段读取）
      if (p.startsWith('/xyzmedia/')) {
        const r = xyzMedia(p, req.headers.range);
        if (!r) return send(404, {});
        res.writeHead(r.status, r.headers);
        return res.end(r.body);
      }
      if (p.startsWith('/xyzimg/')) {
        const r = /** @type {NonNullable<ReturnType<typeof xyzImage>>} */ (xyzImage(p));
        res.writeHead(r.status, r.headers);
        return res.end(r.body);
      }
      if (p.startsWith('/xyz/')) {
        const html = xyzPage(p);
        if (!html) return send(404, {});
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      // 「问 muse」的"打开 muse.ai"在 e2e 里打开的页面：一个空壳，扩展不往这里发任何东西
      if (p === '/muse/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end('<!doctype html><html><head><meta charset="utf-8"><title>mock muse</title></head><body>mock muse</body></html>');
      }
      // 仿 Muse 网页版（主聊天 /mchat/，旁聊 /mchat/thread/<会话 ID>；「Muse」页读聊天列表，DECISIONS §115）。和上面 /muse/ 那个空壳是两回事
      if (p === '/mchat' || p.startsWith('/mchat/')) {
        const html = musePage(p);
        if (!html) return send(404, {});
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      // 仿 Gmail（邮件脚本只注入 /gmail/ 下的页面）
      if (p.startsWith('/gmail/')) {
        const html = gmailPage(p);
        if (!html) return send(404, {});
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      // 仿 Hacker News（HN 脚本只注入 /hn/ 下的页面）
      if (p.startsWith('/hn/')) {
        const html = hnPage(p, url.searchParams);
        if (!html) return send(404, {});
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      // 故事：仿新闻页（/news/<slug>）和仿 X 帖子页（用户给的例子）
      const story = storyPage(p);
      if (story) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(story);
      }
      // 仿 X 网页版（/x/ 是 X 官方 API 的 mock）
      if (p.startsWith('/xpage/media/')) {
        res.writeHead(200, { 'content-type': 'image/png' });
        return res.end(PNG);
      }
      if (p.startsWith('/xpage/')) {
        // ?tl=ctx / ?tl=alt / ?tl=bare / ?tl=conv：「X 上下文解读」用的时间线（x-timeline-pages.mjs；alt 是 X 改了标记之后的，bare 是真实页面那种不带任何标记的，
        // conv 是分组对话——父帖在上、回复紧挨在下，nested 是转帖、引用套着两层 <article> 的，ads 是带广告、虚拟滚动的，见 x-ads-page.mjs，post 是从首页点进帖子页的，见 x-post-pages.mjs，tr 是悬停翻译用的，见 x-translate-page.mjs）；不带的是片段录制用的那一页
        const tl = p === '/xpage/home' ? url.searchParams.get('tl') : null;
        const html = tl === 'ads' ? xAdsPage() : tl === 'post' ? xPostPage(p) : tl === 'tr' ? xTranslatePage() : tl === 'tg' ? xTranslatePage(X_TG) : tl === 'ts' ? xTranslatePage(X_TS) : tl === 'tf' ? xTranslatePage(X_TF) : tl === 'sv' ? xTranslatePage(X_SV) : tl === 'ctx' || tl === 'alt' || tl === 'bare' || tl === 'conv' || tl === 'nested' ? xTimelinePage(tl) : ((p === '/xpage/home' ? undefined : xPostPage(p)) ?? xPeekStatusPage(p, ORIGIN) ?? xTranslateStatusPage(p) ?? xPage(p));
        if (!html) return send(404, {});
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      // 仿 Instagram 网页版（首页信息流就是 /igpage/ 本身）
      if (p.startsWith('/igpage/')) {
        const html = igPage(p);
        if (!html) return send(404, {});
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      // 仿抖音网页版（精选页 /douyin/jingxuan 及其类目、搜索结果页 /douyin/search/<搜索词>、/douyin/jingxuan/search/<搜索词>）
      if (p.startsWith('/douyin/')) {
        const html = douyinPage(p);
        if (!html) return send(404, {});
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      // B 站的公开接口（DECISIONS §92）：x/article/cards?ids=…，只回发布时间那几项
      if (p === '/biliapi/x/article/cards') return send(200, biliCardsReply(url.searchParams.get('ids') ?? '', Date.now()));
      // 分 P 视频每一 P 的上传时间：x/player/pagelist?bvid=…
      if (p === '/biliapi/x/player/pagelist') return send(200, biliPagelistReply(url.searchParams.get('bvid') ?? ''));
      // 仿 B 站网页版（首页是 /bili/ 本身，播放页由页面里的站内跳转进入）
      if (p.startsWith('/bili/')) {
        const html = biliPage(p);
        if (!html) return send(404, {});
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      // 仿 Suno 网页版（创作页 /suno/create，歌曲页 /suno/song/<ID>）与它的封面图（/sunoimg/<ID>.jpeg，DECISIONS §98）
      if (p.startsWith('/suno/')) {
        const html = sunoPage(p);
        if (!html) return send(404, {});
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      // 仿 QQ 音乐网页版（单曲页 /qqmusic/n/ryqq_v2/songDetail/<歌曲 ID>，排行榜 /qqmusic/n/ryqq_v2/toplist/4；DECISIONS §111）
      if (p.startsWith('/qqmusic/')) {
        const html = qqMusicPage(p);
        if (!html) return send(404, {});
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      if (p.startsWith('/sunoimg/')) {
        if (!isSunoCover(p)) return send(404, {});
        res.writeHead(200, { 'content-type': 'image/png' });
        return res.end(PNG);
      }
      // 仿优酷网页版（播放页 /youku/v_show/id_<视频ID>.html；整部剧的链接 /youku/video?s=… 是跳转前的页面）
      if (p.startsWith('/youku/')) {
        const html = youkuPage(p, url.searchParams);
        if (!html) return send(404, {});
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      // 仿腾讯视频网页版（播放页 /qq/x/cover/<专辑ID>/<视频ID>.html；整部剧的链接 /qq/x/cover/<专辑ID>.html 是网址还没换成某一集时的页面）
      if (p.startsWith('/qq/')) {
        const html = qqPage(p);
        if (!html) return send(404, {});
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      // 仿爱奇艺网页版（播放页 /iqiyi/v_<视频ID>.html；/iqiyi/ 是首页，顶上有自动播放的预览）
      if (p.startsWith('/iqiyi/')) {
        const html = iqiyiPage(p);
        if (!html) return send(404, {});
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      // 仿芒果TV网页版（播放页 /mgtv/b/<专辑ID>/<视频ID>.html；/mgtv/ 是首页，顶上有自动播放的预览）
      if (p.startsWith('/mgtv/')) {
        const html = mgtvPage(p);
        if (!html) return send(404, {});
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      // 仿得到网页版（直播间 /dedao/live/detail?id=…、课节页 /dedao/course/article?id=…、活动页 /dedao/activity）
      if (p.startsWith('/dedao/')) {
        const html = dedaoPage(p, url.searchParams.get('id'));
        if (!html) return send(404, {});
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      // 仿酷播（www.kubb.tv）
      if (p.startsWith('/kubb/')) {
        const html = kubbPage(p);
        if (!html) return send(404, {});
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      // 仿小红书网页版（小红书脚本只注入 /xhs/ 下的页面）
      if (p.startsWith('/xhs/')) {
        const html = xhsPage(p);
        if (!html) return send(404, {});
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      // 仿 YouTube Shorts（/shorts/<ID>，和 /watch 一样在"YouTube"这个站上）
      if (p.startsWith('/shorts/')) {
        const ccShort = CC_VIDEOS.find((x) => x.shorts && p === `/shorts/${x.id}`);
        if (ccShort) {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          return res.end(ccShortsPage(ccShort));
        }
        const html = shortsPage(p);
        if (!html) return send(404, {});
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      // 换声（DECISIONS §103）：仿伴随服务（/voice/v1/…，/e2e/voice-mode 切换"没启动 / 还在载入"）与测试片源
      if (p === '/e2e/voice-mode') {
        const mode = url.searchParams.get('mode');
        const scoring = url.searchParams.get('scoring');
        if (mode) voiceCompanionState.mode = mode === 'down' || mode === 'loading' ? mode : 'ok';
        if (scoring) voiceCompanionState.scoring = scoring === 'majority' ? 'majority' : 'strict';
        return send(200, { ok: true });
      }
      if (p.startsWith('/voice/')) {
        // 没启动：连接直接断掉（扩展那边 fetch 失败），和真的连不上 127.0.0.1:47800 一样
        if (voiceCompanionState.mode === 'down') return void req.socket.destroy();
        const r = voiceCompanionMock(req.method ?? 'GET', p.slice('/voice'.length), body);
        return send(r.status, r.json);
      }
      const voiceFile = p === `/media/${VOICE_SWAP_VIDEO.id}.webm` || p === `/media/${VOICE_TURNS_VIDEO.id}.webm` ? voiceMedia(p.slice('/media/'.length, -'.webm'.length)) : undefined;
      if (voiceFile) {
        const file = voiceFile;
        const range = /bytes=(\d+)-(\d*)/.exec(String(req.headers.range ?? ''));
        if (range) {
          const start = Number(range[1]);
          const end = range[2] ? Math.min(Number(range[2]), file.length - 1) : file.length - 1;
          res.writeHead(206, { 'content-type': 'video/webm', 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${file.length}`, 'content-length': end - start + 1 });
          return res.end(file.subarray(start, end + 1));
        }
        res.writeHead(200, { 'content-type': 'video/webm', 'accept-ranges': 'bytes', 'content-length': file.length });
        return res.end(file);
      }
      if (p === '/watch') {
        const id = url.searchParams.get('v') ?? '';
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        if (id === VOICE_SWAP_VIDEO.id || id === VOICE_TURNS_VIDEO.id) return res.end(voiceSwapWatchPage(id));
        const cv = CC_VIDEOS.find((x) => x.id === id);
        if (cv) {
          // 有字幕轨时字幕按钮是"有字幕"的样子；没有字幕轨时不放按钮（自动字幕不会因此自己开启）
          const ccButton = cv.tracks.length
            ? '<button class="ytp-subtitles-button ytp-button" aria-keyshortcuts="c" data-tooltip-title="Subtitles/closed captions (c)" data-title-no-tooltip="Subtitles/closed captions" aria-pressed="false" aria-label="Subtitles/closed captions">CC</button>'
            : '';
          return res.end(
            `<!doctype html><html><head><meta charset="utf-8"><title>多语字幕测试 - YouTube</title><style>#movie_player{position:relative;width:640px;height:360px;background:#000;overflow:hidden}#player{width:100%;height:100%}.ytp-chrome-bottom{position:absolute;left:12px;right:12px;bottom:0;height:48px}.ytp-caption-window-container{position:absolute;left:0;right:0;bottom:60px;text-align:center;color:#fff;font:20px sans-serif}</style></head>` +
              `<body><div id="movie_player" class="html5-video-player ytp-autohide"><video id="player" preload="auto" src="/media/${id}.wav"></video><div class="ytp-caption-window-container"></div>` +
              `<div class="ytp-chrome-bottom">${ccButton}</div></div><script>(${mockPlayer.toString()})(${JSON.stringify(cv)}, ${STICKY_DELAY_MS})</script></body></html>`,
          );
        }
        const sv = SUBTITLE_VIDEOS.find((x) => x.id === id);
        if (sv) {
          const label = sv.captions === 'yes' ? 'Subtitles/closed captions' : 'Subtitles/closed captions unavailable';
          const tooltip = sv.captions === 'yes' ? 'Subtitles/closed captions (c)' : label;
          return res.end(
            `<!doctype html><html${/** @type {any} */ (sv).speech ? ` data-fake-speech="${/** @type {any} */ (sv).speech}"` : ''}><head><meta charset="utf-8"><title>mock watch</title><style>#movie_player{position:relative;width:640px;height:360px;background:#000}#player{width:100%;height:100%}.ytp-chrome-bottom{position:absolute;left:12px;right:12px;bottom:0;height:48px}</style></head>` +
              `<body><div id="movie_player" class="html5-video-player ytp-autohide"><video id="player" preload="auto" src="/media/${id}.wav"></video>` +
              `<div class="ytp-chrome-bottom"><button class="ytp-subtitles-button ytp-button" aria-keyshortcuts="c" data-tooltip-title="${tooltip}" data-title-no-tooltip="${label}" aria-pressed="false" aria-label="${label}">CC</button></div></div></body></html>`,
          );
        }
        return res.end(`<!doctype html><html><head><meta charset="utf-8"><title>mock watch</title></head><body><div id="movie_player"><video id="player" preload="auto" src="/media/${id}.wav"></video></div></body></html>`);
      }
      if (p.startsWith('/media/')) {
        const id = p.slice('/media/'.length).replace(/.wav$/, '');
        const w = WATCH_VIDEOS.find((x) => x.id === id) ?? SUBTITLE_VIDEOS.find((x) => x.id === id) ?? CC_VIDEOS.find((x) => x.id === id) ?? (id === DUB_VIDEO.id ? DUB_VIDEO : id === DUB_FULL_VIDEO.id ? DUB_FULL_VIDEO : undefined);
        if (!w) return send(404, {});
        const wav =
          w === DUB_VIDEO
            ? (dubToneWav ??= toneWav(DUB_VIDEO.seconds, DUB_VIDEO.toneHz, DUB_VIDEO.toneAmp))
            : w === DUB_FULL_VIDEO
              ? (dubFullToneWav ??= toneWav(DUB_FULL_VIDEO.seconds, DUB_FULL_VIDEO.toneHz, DUB_FULL_VIDEO.toneAmp))
              : WATCH_VIDEOS.includes(/** @type {any} */ (w)) || /** @type {any} */ (w).silent
              ? silentWav(w.seconds)
              : speechWav(w.seconds);
        const range = /bytes=(d+)-(d*)/.exec(String(req.headers.range ?? ''));
        if (range) {
          const start = Number(range[1]);
          const end = range[2] ? Math.min(Number(range[2]), wav.length - 1) : wav.length - 1;
          res.writeHead(206, { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${wav.length}`, 'content-length': end - start + 1 });
          return res.end(wav.subarray(start, end + 1));
        }
        res.writeHead(200, { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': wav.length });
        return res.end(wav);
      }
      // 播放页自己的字幕接口（多语字幕复用播放器的这个请求）：没有 pot 令牌、令牌失效、没有这条轨时，像真接口一样回 200 空响应
      if (p === '/api/timedtext') {
        const cv = CC_VIDEOS.find((x) => x.id === url.searchParams.get('v'));
        const t = cv?.tracks.find((x) => x.lang === url.searchParams.get('lang') && (x.kind ?? '') === (url.searchParams.get('kind') ?? ''));
        const tlang = url.searchParams.get('tlang');
        const reply = () => {
          res.writeHead(200, { 'content-type': 'application/json; charset=UTF-8' });
          if (!cv || cv.stale || !url.searchParams.get('pot') || !t || t.empty) return res.end('');
          const events = t.cues.map(([s, e, text]) => ({ tStartMs: Math.round(s * 1000), dDurationMs: Math.round((e - s) * 1000), segs: [{ utf8: tlang ? `[${tlang}] ${text}` : text }] }));
          return res.end(JSON.stringify({ wireMagic: 'pb3', events: [{ tStartMs: 0, dDurationMs: cv.seconds * 1000, id: 1, wpWinPosId: 1, wsWinStyleId: 1 }, ...events] }));
        };
        if (!t?.replies || req.headers['x-mock-player'] === '1') return reply();
        const key = `${cv?.id}|${t.lang}|${t.kind ?? ''}`;
        const n = (ccAttempts.get(key) ?? 0) + 1;
        ccAttempts.set(key, n);
        const r = t.replies[n - 1] ?? 'ok';
        if (typeof r === 'number') {
          // 像 Google 前端的错误页
          res.writeHead(r, { 'content-type': 'text/html; charset=UTF-8' });
          return res.end(`<!DOCTYPE html><html lang=en><title>Error ${r} (Server Error)!!1</title><p><b>${r}.</b> That’s an error.`);
        }
        if (r.startsWith('slow:')) return void setTimeout(reply, Number(r.slice(5)));
        return reply();
      }
      if (p === '/youtube/v3/playlistItems') {
        const ch = 'UC' + (url.searchParams.get('playlistId') ?? '').slice(2);
        return send(200, {
          items: ALL.filter((v) => v.channelId === ch).map((v) => ({ snippet: { title: v.title, videoOwnerChannelTitle: v.channelTitle, resourceId: { videoId: v.id } }, contentDetails: { videoId: v.id, videoPublishedAt: ago(v.hoursAgo) } })),
        });
      }
      if (p.startsWith('/thumb/')) {
        res.writeHead(200, { 'content-type': 'image/png' });
        return res.end(PNG);
      }
      if (p === '/youtube/v3/search') {
        const q = url.searchParams.get('q') ?? '';
        // 新博主发现用"|"连接关键词
        const pool = q.includes('|') ? [...NEW_CREATOR_VIDEOS, ...AI_VIDEOS.slice(0, 3)] : /safety/i.test(q) ? SAFETY_VIDEOS : AI_VIDEOS;
        const after = url.searchParams.get('publishedAfter');
        const items = pool.filter((v) => !after || Date.now() - v.hoursAgo * HOUR >= Date.parse(after));
        const page = url.searchParams.get('pageToken') ? [] : items;
        return send(200, {
          items: page.map((v) => ({ id: { kind: 'youtube#video', videoId: v.id }, snippet: { channelId: v.channelId, channelTitle: v.channelTitle, title: v.title } })),
          ...(url.searchParams.get('pageToken') ? {} : { nextPageToken: 'P2' }),
        });
      }
      if (p === '/youtube/v3/videos') {
        if (url.searchParams.get('myRating') === 'like') return send(200, { items: LIKED.map(videoResource) });
        const ids = (url.searchParams.get('id') ?? '').split(',');
        return send(200, { items: ALL.filter((v) => ids.includes(v.id)).map(videoResource) });
      }
      if (p === '/youtube/v3/channels') {
        const ids = (url.searchParams.get('id') ?? '').split(',');
        return send(200, {
          items: ids.map((id) => ({
            id,
            snippet: { title: SUBSCRIPTIONS.find((s) => s.id === id)?.title ?? ALL.find((v) => v.channelId === id)?.channelTitle ?? id, description: '' },
            statistics: { subscriberCount: String(10000 + id.length * 37000) },
            topicDetails: { topicCategories: ['https://en.wikipedia.org/wiki/Technology', 'https://en.wikipedia.org/wiki/Knowledge'] },
            contentDetails: { relatedPlaylists: { uploads: 'UU' + id.slice(2) } },
          })),
        });
      }
      if (p === '/youtube/v3/subscriptions') {
        return send(200, {
          pageInfo: { totalResults: SUBSCRIPTIONS.length },
          items: SUBSCRIPTIONS.map((s) => ({ snippet: { title: s.title, description: s.description, resourceId: { kind: 'youtube#channel', channelId: s.id } } })),
        });
      }
      if (p === '/anthropic/v1/messages' && req.method === 'POST') {
        const b = JSON.parse(body || '{}');
        // 故事的联网调研：带着 web search 工具。照文档的响应结构回一段带搜索结果和引用的笔记，用量里带搜索次数
        if (Array.isArray(b.tools) && b.tools.some((/** @type {{ type?: string }} */ t) => String(t.type ?? '').startsWith('web_search'))) {
          // X 作者背景（DECISIONS §124）：同一条联网搜索通道，另一种答法
          if (String(b.system ?? '').includes('X 作者背景核查员')) {
            const a = xAuthorResearch(String(b.messages?.[0]?.content ?? ''));
            return void xAuthorGate.ready.then(() => send(200, { id: 'msg_e2e_xauthor', type: 'message', role: 'assistant', model: b.model, content: a.content, stop_reason: 'end_turn', stop_sequence: null, container: null, usage: a.usage }));
          }
          return send(200, {
            id: 'msg_e2e_research',
            type: 'message',
            role: 'assistant',
            model: b.model,
            content: storyResearchContent(),
            stop_reason: 'end_turn',
            stop_sequence: null,
            container: null,
            usage: { input_tokens: 20000, output_tokens: 1500, server_tool_use: { web_search_requests: 1 } },
          });
        }
        const out = llmAnswer(String(b.system ?? ''), String(b.messages?.[0]?.content ?? ''));
        const reply = () => send(200, {
          id: 'msg_e2e',
          type: 'message',
          role: 'assistant',
          model: b.model,
          content: [{ type: 'text', text: JSON.stringify(out) }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 100, output_tokens: 100 },
        });
        // 俚语的「解释」：测试放行了才答
        if (String(b.system ?? '').includes('X 俚语解释员')) return void xSlangGate.ready.then(reply);
        // 学习包的每一段：测试可以让它慢一点，好看清"生成中"
        return studyPace.delayMs && String(b.system ?? '').includes('英文视频学习助手') ? void setTimeout(reply, studyPace.delayMs) : reply();
      }
      if (p === '/e2e/token-mode') {
        if (url.searchParams.get('mode') === 'revoked') liveRefresh.clear();
        return send(200, { ok: true });
      }
      if (p === '/e2e/authorize-mode') {
        authorizePace.mode = /** @type {any} */ (url.searchParams.get('mode') ?? 'instant');
        authorizePace.delayMs = Number(url.searchParams.get('delayMs') ?? 0);
        return send(200, { ok: true });
      }
      if (p === '/e2e/transcribe-mode') {
        transcribeFault.mode = /** @type {any} */ (url.searchParams.get('mode') ?? 'ok');
        transcribeFault.remaining = Number(url.searchParams.get('times') ?? 1);
        transcribeFault.retryAfter = Number(url.searchParams.get('retryAfter') ?? 0);
        transcribeFault.delayMs = Number(url.searchParams.get('delayMs') ?? 0);
        return send(200, { ok: true });
      }
      if (p === '/openai/v1/audio/transcriptions' && req.method === 'POST') {
        // 错误体与官方 error-codes 页一致：额度 / 账单类也是 429，靠 error.code 区分
        if (transcribeFault.mode === 'quota') {
          return send(429, { error: { message: 'Your organization has no prepaid credits remaining.', type: 'insufficient_quota', code: 'credit_balance_exhausted', param: null } });
        }
        if (transcribeFault.mode === 'slowdown' && transcribeFault.remaining > 0) {
          transcribeFault.remaining--;
          res.writeHead(429, { 'content-type': 'application/json', 'retry-after': String(transcribeFault.retryAfter), ...cors });
          return res.end(JSON.stringify({ error: { message: 'Your request rate increased too quickly.', type: 'rate_limit_error', code: 'slow_down', param: null } }));
        }
        transcribeCounter++;
        // 小宇宙：提示词里带着节目名；从音频里认出是第几段音，回一句带编号的话（e2e 据此核对字幕的时间）
        if (body.includes('测试节目串门儿')) {
          const k = xyzToneIndex(raw);
          xyzTranscribes.push({ k, prompt: /name="prompt"\r\n\r\n([^\r]*)/.exec(body)?.[1] ?? '' });
          return send(200, { text: k === undefined ? '' : `这是第${k}段音频的内容`, languages: [{ code: 'zh' }], usage: { type: 'duration', seconds: 2 } });
        }
        // 从配音音频识别字幕：提示词以配音文件名（去掉扩展名）开头；从音频里认出是第几段音，回一句带编号的话
        const prompt = /name="prompt"\r\n\r\n([^\r]*)/.exec(body)?.[1] ?? '';
        if (prompt.startsWith('xyz-tones')) {
          const k = xyzToneIndex(raw);
          dubTranscribes.push({ k, prompt });
          const answer = () => send(200, { text: k === undefined ? '' : `配音第${k}段说的话`, languages: [{ code: 'zh' }], usage: { type: 'duration', seconds: 2 } });
          return transcribeFault.mode === 'slow' ? void setTimeout(answer, transcribeFault.delayMs) : answer();
        }
        return send(200, { text: `第 ${transcribeCounter} 句：我说到哪里了`, languages: [{ code: 'zh' }], usage: { type: 'duration', seconds: 2 } });
      }
      if (p === '/openai/v1/responses' && req.method === 'POST') {
        const b = JSON.parse(body || '{}');
        const out = llmAnswer(String(b.instructions ?? ''), String(b.input ?? ''));
        return send(200, {
          id: 'resp_e2e',
          object: 'response',
          created_at: 0,
          status: 'completed',
          model: b.model,
          output: [{ type: 'message', id: 'm', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(out), annotations: [] }] }],
        });
      }
      if (p === '/x/2/tweets/search/recent') {
        const max = Number(url.searchParams.get('max_results') ?? 10);
        const query = url.searchParams.get('query') ?? '';
        xCounter++;
        // 每次请求返回新的帖子 ID（模拟不断出现的新帖子，不触发当天去重）
        const data = Array.from({ length: max }, (_, i) => ({
          id: String(1_900_000_000_000_000_000n + BigInt(xCounter * 1000 + i)),
          text: `关于 ${query.replace(/[()]/g, '').split(' OR ')[0]} 的讨论 #${i + 1}：最新的智能体框架发布了，大家都在测评`,
          created_at: ago(1 + (i % 5)),
          lang: 'zh',
          public_metrics: { like_count: 500 - i * 10, repost_count: 80 - i, reply_count: 12, quote_count: 3 },
        }));
        return send(200, { data, meta: { result_count: data.length } });
      }
      const douban = /^\/douban\/feed\/subject\/(\d+)\/reviews$/.exec(p);
      if (douban) {
        const xml = /** @type {Record<string, string>} */ (DOUBAN_FEEDS)[douban[1] ?? ''];
        // 真实的豆瓣 RSS 不带 CORS 头：扩展靠 host_permissions 读取，这里也不给
        res.writeHead(xml ? 200 : 404, { 'content-type': 'text/xml; charset=utf-8' });
        return res.end(xml ?? '');
      }
      if (p === '/oauth/revoke') return send(200, {});
      // 模拟 Google 授权页（授权码 + PKCE）：校验后直接 302 回跳 https://<扩展ID>.chromiumapp.org/?code=…&state=…
      if (p === '/oauth/authorize') {
        const q = url.searchParams;
        const redirect = q.get('redirect_uri') ?? '';
        const challenge = q.get('code_challenge') ?? '';
        // Chrome：https://<扩展ID>.chromiumapp.org/；Firefox：https://<扩展 ID 的 SHA-1>.extensions.allizom.org/（DECISIONS §69）
        if (!/^https:\/\/([a-p]{32}\.chromiumapp\.org|[0-9a-f]{40}\.extensions\.allizom\.org)\/$/.test(redirect) || q.get('response_type') !== 'code' || q.get('access_type') !== 'offline' || q.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
          return send(400, { error: 'invalid_request' });
        }
        const code = `e2e-code-${++oauthCounter}`;
        oauthCodes.set(code, { challenge, redirect, scope: q.get('scope') ?? YT_SCOPE, account: driveMode.account });
        const target = `${redirect}?${new URLSearchParams({ state: q.get('state') ?? '', code, scope: q.get('scope') ?? '' }).toString()}`;
        if (authorizePace.mode === 'slow') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          return res.end(`<!doctype html><title>mock Google</title><p>mock sign-in</p><script>setTimeout(() => location.replace(${JSON.stringify(target)}), ${authorizePace.delayMs});</script>`);
        }
        res.writeHead(302, { location: target });
        return res.end();
      }
      // 模拟 Google 令牌端点：换授权码（发访问令牌 + 刷新令牌）、用刷新令牌续期
      if (p === '/oauth/token' && req.method === 'POST') {
        const f = new URLSearchParams(body);
        if (f.get('client_secret') !== E2E_CLIENT_SECRET) return send(401, { error: 'invalid_client', error_description: 'Unauthorized' });
        if (f.get('grant_type') === 'authorization_code') {
          const c = oauthCodes.get(f.get('code') ?? '');
          oauthCodes.delete(f.get('code') ?? '');
          const verified = !!c && c.redirect === f.get('redirect_uri') && createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') === c.challenge;
          if (!verified) return send(400, { error: 'invalid_grant', error_description: 'Malformed auth code.' });
          const refresh = `e2e-refresh-${++oauthCounter}`;
          liveRefresh.set(refresh, { scope: c.scope, account: c.account });
          return send(200, { access_token: GOOGLE_ACCOUNTS[c.account]?.token, expires_in: 3599, refresh_token: refresh, scope: c.scope, token_type: 'Bearer' });
        }
        if (f.get('grant_type') === 'refresh_token') {
          const live = liveRefresh.get(f.get('refresh_token') ?? '');
          if (!live) return send(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
          return send(200, { access_token: GOOGLE_ACCOUNTS[live.account]?.token, expires_in: 3599, scope: live.scope, token_type: 'Bearer' });
        }
        return send(400, { error: 'unsupported_grant_type' });
      }
      send(404, { error: { code: 404, message: `mock: no route ${p}` } });
    });
  });
  return new Promise((resolve) => {
    server.listen(PORT, '127.0.0.1', () => resolve({ server, requests }));
  });
}
