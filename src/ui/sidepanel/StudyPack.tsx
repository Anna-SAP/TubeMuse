// 「字幕」页里的「学习包」（2026-12-31 新增，用户要求，见 DECISIONS §164）：为当前 YouTube 英文视频生成概览、章节、双语对照、词汇。
// 四个状态：初始（认出视频和字幕来源、说清要花多少，不调大模型）→ 生成中（做好的部分随时能看、能点，能取消）→ 完成（四个视图、导出）
// → 再打开（直接用本机存的，不再花钱）。做不了的时候说清为什么、下一步怎么办。
// 当前视频的卡片下面是「历史学习包」（DECISIONS §167，见 StudyHistory.tsx）：不管当前标签页是不是视频页都在。

import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useMemo, useState } from 'preact/hooks';
import { STUDY } from '../../config/defaults';
import { MULTICC_MSG } from '../../core/multi-captions';
import { SOURCE_NAMES, chapterTarget, sentenceAt, stamp, studyFit, studyMarkdown, studyProgress, vocabTarget, type StudyCaptionReply, type StudyPack as Pack, type StudyPage, type StudySource } from '../../core/study';
import { asrPrice, formatUsd, type SubtitleTabState } from '../../core/subtitles';
import { formatDuration } from '../../core/time';
import { sendCloudOp } from '../../services/cloud-sync-service';
import { AppError } from '../../services/errors';
import { taskModel } from '../../services/llm-factory';
import { cloudDocStore, stores, studyPackStore, subtitleTrackStore, type Settings } from '../../services/repo';
import { deleteStudy, estimateStudy, localTranscript, restoreStudy, type StudyMaterial } from '../../services/study-service';
import { appCtx, useLlmSpend, useStore } from '../shared/app';
import { ErrorBox, Notice, Spinner } from '../shared/components';
import { downloadText } from '../shared/download';
import { useActiveTabState } from '../shared/tab-state';
import { studyJob, useStudyJob, type StudyJob } from './study-job';
import { StudyHistory } from './StudyHistory';
import { Bilingual, Chapters, Overview, Vocabulary } from './StudyViews';

const PROVIDERS = { anthropic: 'Anthropic', openai: 'OpenAI' } as const;
const langName = (code: string): string => {
  try {
    return new Intl.DisplayNames(['zh-CN'], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
};
/** 带自动配音的视频能有二十来种字幕：只列前几种 */
const labelList = (labels: readonly string[]): string => (labels.length > 4 ? `${labels.slice(0, 3).join('、')}等 ${labels.length} 种` : labels.join('、'));
const openSettings = () => chrome.runtime.openOptionsPage();

const studyDoc = cloudDocStore('study');
/** 这个视频的学习包同步到哪一步（DECISIONS §165）。没开同步时 undefined：界面和没有这个功能时一样 */
function useStudySync(videoId: string): 'synced' | 'waiting' | 'elsewhere' | 'on' | undefined {
  const cloud = useStore(stores.cloudSync);
  const entry = useStore(stores.studyIndex)?.[videoId];
  const packs = useStore(studyDoc)?.packs;
  if (!cloud?.enabled) return undefined;
  if (!entry?.rev || entry.gone) return 'on';
  if (entry.here !== entry.rev) return 'elsewhere';
  return packs?.[entry.rev] ? 'synced' : 'waiting';
}

/** 你确认过"原声是英文"的视频（看不出原声时）；关掉侧边栏就忘 */
const confirmed = new Set<string>();

/** 当前视频有学习包时，历史先收成一行，免得把四个视图挤到下面；你展开过就一直展开，关掉侧边栏才忘 */
let historyOpen = false;

export function StudyPack() {
  const settings = useStore(stores.settings);
  const secrets = useStore(stores.secrets);
  const { tabId, state: page } = useActiveTabState<StudyPage>(MULTICC_MSG.studyState, `${MULTICC_MSG.studyState}:push`, STUDY.pollMs);
  const videoId = page?.videoId ?? undefined;
  const store = useMemo(() => (videoId ? studyPackStore(videoId) : undefined), [videoId]);
  const pack = useStore(store);
  const job = useStudyJob();
  const [seekProblem, setSeekProblem] = useState<string>();
  const [query, setQuery] = useState('');
  const [unfolded, setUnfolded] = useState(historyOpen);
  const seek = useCallback(
    (t: number) => {
      if (tabId === undefined || !videoId) return;
      chrome.tabs.sendMessage(tabId, { type: MULTICC_MSG.studySeek, videoId, t }).then(
        (r: { ok?: boolean; problem?: string } | undefined) => setSeekProblem(r?.ok ? undefined : (r?.problem ?? '没跳过去：页面没有回应')),
        () => setSeekProblem('没跳过去：那个页面关掉了'),
      );
    },
    [tabId, videoId],
  );
  useEffect(() => setSeekProblem(undefined), [videoId]);
  // 搜索词放在这一层：切标签页、换视频时历史区跟着挪位置，打到一半的字还在。
  // 播放位置每隔一会儿就变一次，历史区用不着跟着重画：元素不变，Preact 就跳过它
  const history = useMemo(
    () => ({
      full: <StudyHistory currentId={videoId} query={query} onQuery={setQuery} />,
      folding: <StudyHistory currentId={videoId} query={query} onQuery={setQuery} open={unfolded} onOpen={(v) => setUnfolded((historyOpen = v))} />,
    }),
    [videoId, query, unfolded],
  );
  if (!settings || !secrets) return <Spinner label="正在读设置…" />;
  if (page === undefined) {
    return (
      <div class="study">
        <Spinner label="正在看当前标签页…" />
        {history.full}
      </div>
    );
  }
  if (!page || !page.videoId || tabId === undefined) {
    return (
      <div class="study" data-testid="study-nopage">
        <OtherJob job={job} videoId={undefined} />
        <p class="muted small">打开一个英文的 YouTube 视频，就能在这里为它生成学习包。</p>
        {history.full}
        <p class="muted small">已经在 YouTube 视频页上的话，刷新一下那个页面：扩展安装或更新之前打开的页面里还没有新的字幕脚本。</p>
      </div>
    );
  }
  // pack 还在读（undefined），或者读到的是上一个视频的
  if (pack === undefined || (pack && pack.videoId !== videoId)) {
    return (
      <div class="study">
        <Spinner label="正在看本机有没有这个视频的学习包…" />
        {history.full}
      </div>
    );
  }
  const provider = settings.llm.provider;
  const noKey = !(provider === 'anthropic' ? secrets.anthropicApiKey : secrets.openaiApiKey);
  const mine = job?.videoId === page.videoId ? job : undefined;
  const shared = { page, tabId, settings, noKey, job: mine, busyElsewhere: !mine && studyJob.busy() };
  return (
    <div class="study" data-testid="study">
      <OtherJob job={job} videoId={page.videoId} />
      {seekProblem && (
        <Notice kind="warn" onClose={() => setSeekProblem(undefined)}>
          {seekProblem}
        </Notice>
      )}
      {pack ? (
        <Ready key={pack.videoId} {...shared} pack={pack} seek={seek} history={history.folding} />
      ) : (
        <>
          <Start key={page.videoId} {...shared} />
          {history.full}
        </>
      )}
    </div>
  );
}

interface Shared {
  page: StudyPage;
  tabId: number;
  settings: Settings;
  noKey: boolean;
  job: StudyJob | undefined;
  /** 正在为别的视频生成 */
  busyElsewhere: boolean;
}

/** 正在为另一个视频生成：说一声，能取消 */
function OtherJob({ job, videoId }: { job: StudyJob | undefined; videoId: string | undefined }) {
  if (!job || job.videoId === videoId || !studyJob.busy()) return null;
  return (
    <Notice>
      正在为另一个视频《{job.title}》生成学习包，做完再开始这一个。
      {job.phase === 'running' ? (
        <button class="btn link small" onClick={() => studyJob.stop()}>
          取消那一个
        </button>
      ) : (
        '（正在停下）'
      )}
    </Notice>
  );
}

/** 生成要用的字幕：YouTube 的英文字幕；没有时用本机转写过的 */
function materialOf(tabId: number, page: StudyPage, local: boolean): () => Promise<StudyMaterial> {
  const info = { title: page.title || page.videoId!, channel: page.channel, durationSec: page.durationSec };
  return async () => {
    if (local) {
      const got = await localTranscript(appCtx(), page.videoId!, page.durationSec);
      if (!got) throw new AppError('subtitles', '本机没有这个视频的英文转写', '先用自动字幕转写，再来生成');
      return { ...info, ...got };
    }
    const r = (await chrome.tabs.sendMessage(tabId, { type: MULTICC_MSG.studyCaptions, videoId: page.videoId }).catch(() => undefined)) as StudyCaptionReply | undefined;
    if (!r) throw new AppError('subtitles', '没取到字幕：那个页面关掉了，或者换了视频', '回到这个视频的页面再点一次；没有调用大模型，没有花钱');
    if (!r.ok) throw new AppError('subtitles', r.problem, '没有调用大模型，没有花钱');
    return { ...info, source: { kind: r.kind, label: r.label }, cues: r.cues };
  };
}

function VideoCard({ page }: { page: StudyPage }) {
  return (
    <div class="study-video" data-testid="study-video">
      <strong>{page.title || page.videoId}</strong>
      <div class="muted small">
        {page.channel || '频道还没读到'} · {page.durationSec ? formatDuration(page.durationSec) : page.live ? '直播中' : '时长还没读到'}
      </div>
    </div>
  );
}

function NoKey({ settings }: { settings: Settings }) {
  return (
    <Notice kind="warn">
      <span data-testid="study-nokey">还没有填写 {PROVIDERS[settings.llm.provider]} 的 API Key，不能生成：学习包要用你自己的大模型。</span>{' '}
      <button class="btn link small" onClick={openSettings}>
        去设置页「1. 大模型」填写
      </button>
    </Notice>
  );
}

/** 预计花费：按仓库一贯的写法，估算、不是账单；和今天还剩多少放在一起 */
function Cost({ settings, src }: { settings: Settings; src: { durationSec: number } | Pack }) {
  const spend = useLlmSpend();
  const e = estimateStudy(settings, src);
  const short = spend && e.usd > spend.remainingUsd;
  return (
    <p class="small" data-testid="study-cost">
      预计花费约 <strong>{formatUsd(e.usd)}</strong>
      <span class="muted">
        （{e.model}，约 {e.calls} 次调用；按{'chunks' in src ? '字幕长度' : '时长'}估算{e.estimatedPrice ? '，模型不在价目表里，按保守单价算' : ''}，以账单为准）
        {spend && `。今天的大模型预算还剩 ${formatUsd(spend.remainingUsd)}`}
      </span>
      {short && <span class="warn-text">，可能做到一半就停：做好的会留着，可以在设置页「1. 大模型」调高每日上限。</span>}
    </p>
  );
}

/** 初始状态：还没有学习包 */
function Start({ page, tabId, settings, noKey, job, busyElsewhere }: Shared) {
  const [, again] = useState(0);
  const videoId = page.videoId!;
  const sync = useStudySync(videoId);
  let fit = studyFit(page);
  if (fit === 'unsure' && confirmed.has(videoId)) fit = 'ok';
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 8_000);
    return () => clearTimeout(t);
  }, []);
  const working = job?.phase === 'running' || job?.phase === 'stopping';
  const start = (local: boolean) => void studyJob.start(appCtx(), videoId, page.title || videoId, materialOf(tabId, page, local));
  const disabled = noKey || working || busyElsewhere;
  return (
    <section class="panel" data-testid="study-start">
      <h2>为当前视频生成学习包</h2>
      <VideoCard page={page} />
      {sync === 'elsewhere' && (
        <Notice>
          <strong data-testid="study-elsewhere">这个视频在另一个浏览器里已经有学习包，内容还没下载到这里。</strong>
          <div>同步好了会直接出现，不用再花钱生成。</div>
          <button class="btn small" onClick={() => void sendCloudOp({ op: 'sync' }).catch(() => undefined)}>
            立即同步
          </button>
        </Notice>
      )}
      {fit === 'loading' &&
        (slow ? (
          <Notice kind="warn">
            <strong data-testid="study-problem">还没读到播放器的字幕列表。</strong>
            <div>播放器可能还没准备好：让视频播放一下；还不行就刷新那个页面。</div>
          </Notice>
        ) : (
          <Spinner label="正在看这个视频有哪些字幕…" />
        ))}
      {fit === 'live' && (
        <Notice kind="warn">
          <strong data-testid="study-problem">正在直播，还没有整条字幕。</strong>
          <div>等直播结束、YouTube 生成回放字幕以后再来。</div>
        </Notice>
      )}
      {fit === 'foreign' && (
        <Notice kind="warn">
          <strong data-testid="study-problem">这个视频的原声是{langName(page.original!)}，不是英文。</strong>
          <div>
            第一版只支持英文原声：{page.track ? '它的英文字幕是译文，不是说话人的原话，' : ''}拿翻译再翻译学不到真实的英文，所以不做。看内容可以用左边的「字幕显示」叠加中文字幕。
          </div>
        </Notice>
      )}
      {fit === 'unsure' && (
        <Notice kind="warn">
          <strong data-testid="study-problem">看不出这个视频的原声是不是英文。</strong>
          <div>它有{labelList(page.labels)}的字幕，YouTube 没有标明哪种是原声。你听到的是英文，就可以继续。</div>
          <button class="btn small" data-testid="study-confirm" onClick={() => (confirmed.add(videoId), again((n) => n + 1))}>
            原声是英文，继续
          </button>
        </Notice>
      )}
      {fit === 'none' && <NoCaptions page={page} tabId={tabId} settings={settings} disabled={disabled} noKey={noKey} start={() => start(true)} />}
      {fit === 'ok' && (
        <>
          <dl class="kv">
            <dt>字幕来源</dt>
            <dd data-testid="study-source">
              {SOURCE_NAMES[page.track!.kind]}
              {page.track!.kind === 'manual' && `（${page.track!.label}）`}
              {page.track!.kind === 'auto' && <div class="muted small">没有人工英文字幕。自动字幕可能有听错的词，学习包会照原样写。</div>}
            </dd>
          </dl>
          <Plan durationSec={page.durationSec} />
          <Cost settings={settings} src={page} />
          <Disclosure settings={settings} />
          {noKey && <NoKey settings={settings} />}
          <div class="row wrap">
            <button class="btn primary" data-testid="study-generate" disabled={disabled} onClick={() => start(false)}>
              生成学习包
            </button>
            {working && <Spinner label="正在取字幕…" />}
            {working && (
              <button class="btn small" disabled={job!.phase === 'stopping'} onClick={() => studyJob.stop()}>
                取消
              </button>
            )}
          </div>
        </>
      )}
      {job?.phase === 'error' && job.error && <ErrorBox error={job.error} onClose={() => studyJob.clear()} />}
    </section>
  );
}

function Plan({ durationSec }: { durationSec: number }) {
  const min = durationSec / 60;
  return (
    <>
      <h3>会生成</h3>
      <ul class="study-plan" data-testid="study-plan">
        <li>
          <strong>概览</strong>：内容主旨和观点结构
        </li>
        <li>
          <strong>章节</strong>：约 {chapterTarget(durationSec)} 章，中英标题、主旨、复述问题
        </li>
        <li>
          <strong>双语</strong>：整期逐句中英对照，点一句跳回原片
        </li>
        <li>
          <strong>词汇</strong>：约 {vocabTarget(durationSec, min * STUDY.wordsPerMin)} 个值得学的词和表达，带音标、语境义和原句
        </li>
      </ul>
    </>
  );
}

function Disclosure({ settings }: { settings: Settings }) {
  const cloud = useStore(stores.cloudSync);
  const { provider, model } = taskModel(settings, 'studyChunk');
  return (
    <p class="muted small" data-testid="study-disclosure">
      点「生成学习包」之前不调用大模型、不花钱。点了之后，这个视频的英文字幕、标题和频道名会发送给你配置的大模型（{PROVIDERS[provider]} · {model}）；{cloud?.enabled ? '结果存在这个浏览器里，做完后随跨浏览器同步另存一份在你自己的 Google Drive，别的浏览器同步后也能看' : '结果只存在这个浏览器里'}。
    </p>
  );
}

/** 没有英文字幕：说明原因；本机转写过就用它，没有就由你决定要不要用自动字幕转写 */
function NoCaptions({ page, tabId, settings, disabled, noKey, start }: { page: StudyPage; tabId: number; settings: Settings; disabled: boolean; noKey: boolean; start: () => void }) {
  const { state } = useActiveTabState<SubtitleTabState>('tubemuse:subtitles:get-state', 'tubemuse:subtitles:state');
  const videoId = page.videoId!;
  const trackStore = useMemo(() => subtitleTrackStore(videoId), [videoId]);
  const track = useStore(trackStore);
  const [local, setLocal] = useState<Omit<StudySource, 'words'>>();
  useEffect(() => {
    let alive = true;
    void localTranscript(appCtx(), videoId, page.durationSec).then((r) => alive && setLocal(r?.source));
    return () => void (alive = false);
  }, [track, videoId, page.durationSec]);
  const openai = (state?.engine ?? settings.subtitles.asrEngine) === 'openai';
  const price = asrPrice(settings.subtitles.asrModel).perMinute;
  const on = state?.active === true;
  const toggle = async (next: boolean) => {
    try {
      // 浏览器识别要先知道是哪种语言；这里只做英文
      if (next && !openai) await chrome.tabs.sendMessage(tabId, { type: 'tubemuse:subtitles:set-lang', lang: 'en-US' });
      await chrome.tabs.sendMessage(tabId, { type: 'tubemuse:subtitles:toggle', on: next });
    } catch {
      // 页面已关闭或换走：状态会随标签页事件刷新
    }
  };
  const partial = local && (local.coverage ?? 1) < STUDY.fullCoverage;
  return (
    <>
      <Notice kind="warn">
        <strong data-testid="study-problem">{page.labels.length ? `这个视频没有英文字幕，只有${labelList(page.labels)}的。` : '这个视频在 YouTube 上没有字幕。'}</strong>
        <div>学习包要用说话人的英文原话。{page.labels.length ? '别的语言的字幕是译文，不能拿来用。' : ''}如果你听到的是英文，可以先用本机的自动字幕把它转写出来。</div>
      </Notice>
      {local && (
        <div class="study-local" data-testid="study-local">
          <p>
            本机已有这个视频的英文转写{partial ? `：到 ${stamp(local.upTo ?? 0)}，约占全片 ${Math.round((local.coverage ?? 0) * 100)}%。现在生成只包含转写过的部分。` : '，盖住了几乎全片。'}
          </p>
          <Plan durationSec={page.durationSec * (local.coverage ?? 1)} />
          <Cost settings={settings} src={{ durationSec: page.durationSec * (local.coverage ?? 1) }} />
          <Disclosure settings={settings} />
          {noKey && <NoKey settings={settings} />}
          <button class="btn primary" data-testid="study-generate-local" disabled={disabled} onClick={start}>
            用本机转写生成学习包
          </button>
        </div>
      )}
      <div class="study-asr">
        <h3>{local ? '转写更多' : '用自动字幕转写'}</h3>
        <p class="muted small">
          跟着播放一边听一边转写：要把视频从头播到尾，转写到哪就能做到哪，不会下载视频。
          {openai ? `声音会发往 OpenAI 转写，约 ${formatUsd(price)}/分钟，整片约 ${formatUsd((price * page.durationSec) / 60)}，算在字幕的每日预算里。` : '转写方式是浏览器识别，不收费。'}
        </p>
        {!settings.subtitles.enabled ? (
          <Notice kind="warn">
            自动字幕在设置里关着。
            <button class="btn link small" onClick={openSettings}>
              打开设置
            </button>
          </Notice>
        ) : on ? (
          <div class="row wrap">
            <span data-testid="study-asr-on">
              正在转写：{state!.status}（{state!.cues} 句）
            </span>
            <button class="btn small" onClick={() => void toggle(false)}>
              停止转写
            </button>
          </div>
        ) : (
          <button class="btn" data-testid="study-asr" disabled={!state} onClick={() => void toggle(true)}>
            开始用自动字幕转写
          </button>
        )}
        {state?.error && <Notice kind="warn">{state.error.message}</Notice>}
      </div>
    </>
  );
}

const TABS = [
  ['overview', '概览'],
  ['chapters', '章节'],
  ['bilingual', '双语'],
  ['vocab', '词汇'],
] as const;
type Tab = (typeof TABS)[number][0];

/** 本机有这个视频的学习包：生成中、没做完、做完了都在这里 */
function Ready({ page, tabId, settings, noKey, job, busyElsewhere, pack, seek, history }: Shared & { pack: Pack; seek: (t: number) => void; history: ComponentChildren }) {
  const [tab, setTab] = useState<Tab>('overview');
  const [jump, setJump] = useState<{ chapter: number }>();
  const [ask, setAsk] = useState<'again' | 'delete'>();
  const g = studyProgress(pack);
  const sync = useStudySync(pack.videoId);
  const working = job?.phase === 'running' || job?.phase === 'stopping';
  const running = working && job.step?.at === 'chunks' ? job.step.running : [];
  const local = pack.source.kind === 'local';
  // 重新生成优先用 YouTube 的英文字幕；这个视频没有（上次用的是本机转写）就还用本机转写
  const go = (force: boolean) => {
    setAsk(undefined);
    void studyJob.start(appCtx(), pack.videoId, pack.title, materialOf(tabId, page, !page.track && local), force);
  };
  const open = (chapter: number) => {
    setJump({ chapter });
    setTab('bilingual');
  };
  const canRun = !noKey && !working && !busyElsewhere;
  const ch = sentenceAt(pack, page.t);
  const exportMd = () => {
    const f = studyMarkdown(pack, Date.now());
    downloadText(f.filename, f.text);
  };
  return (
    <>
      <section class="panel" data-testid="study-head">
        <div class="study-video">
          <strong>{pack.title}</strong>
          <div class="muted small">
            {pack.channel} · {formatDuration(pack.durationSec)}
          </div>
        </div>
        <div class="study-badges">
          {working ? (
            <span class="badge approx" data-testid="study-state">
              {job.phase === 'stopping' ? '正在停下' : '生成中'}
            </span>
          ) : g.phase === 'done' ? (
            <span class="badge cache" data-testid="study-state" title="直接用本机存的，没有调用大模型">
              已缓存在本机
            </span>
          ) : (
            <span class="badge approx" data-testid="study-state">
              没做完，已缓存做好的部分
            </span>
          )}
          {!working && g.phase === 'done' && sync && (
            <span class="badge" data-testid="study-sync" title={sync === 'synced' ? '云端也有这一份：别的浏览器同步后打开这个视频，看到的是同样的学习包' : '几秒后自动传，也可以点顶上的「立即同步」'}>
              {sync === 'synced' ? '已同步' : sync === 'elsewhere' ? '有更新的一份，等待同步' : '等待同步'}
            </span>
          )}
          <span class="badge" data-testid="study-source">
            {SOURCE_NAMES[pack.source.kind]}
          </span>
        </div>
        <p class="muted small">
          {new Date(pack.createdAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 用 {pack.model} 生成{pack.usd > 0 ? `，已花约 ${formatUsd(pack.usd)}` : ''}
          {pack.estimatedPrice ? '（按保守单价估）' : ''}。章节、主旨、说话人、译文和等级由大模型生成或估计，英文是字幕原文。
          {local && (pack.source.coverage ?? 1) < STUDY.fullCoverage && ` 只包含转写到 ${stamp(pack.source.upTo ?? 0)} 的部分。`}
        </p>
        {working && <Progress job={job} pack={pack} />}
        {job?.phase === 'error' && job.error && <ErrorBox error={job.error} onClose={() => studyJob.clear()} />}
        {!working && g.phase !== 'done' && (
          <div data-testid="study-partial">
            <Notice kind="warn">
              {g.phase === 'outline' ? '还没分好章就停下了。' : `${g.total} 段里做好了 ${g.ok} 段${g.failed ? `，${g.failed} 段没做成` : ''}。做好的照常能用，接着生成只补没做的。`}
              {sync && '没做完的只在这个浏览器里，做完才同步。'}
            </Notice>
            <Cost settings={settings} src={pack} />
            {noKey && <NoKey settings={settings} />}
            <div class="row wrap">
              <button class="btn primary" data-testid="study-continue" disabled={!canRun} onClick={() => go(false)}>
                接着生成
              </button>
              {pack.prev && (
                <button class="btn" data-testid="study-restore" onClick={() => void restoreStudy(appCtx(), pack.videoId).then(() => studyJob.clear())}>
                  换回上一份
                </button>
              )}
            </div>
          </div>
        )}
        <div class="row wrap">
          <button class="btn small" data-testid="study-export" disabled={!pack.outline} onClick={exportMd}>
            导出 Markdown
          </button>
          <button class="btn small" data-testid="study-again" disabled={working} onClick={() => setAsk(ask === 'again' ? undefined : 'again')}>
            重新生成…
          </button>
          <button class="btn link small" disabled={working} onClick={() => setAsk(ask === 'delete' ? undefined : 'delete')}>
            删除…
          </button>
        </div>
        {ask === 'again' && !working && (
          <div class="study-ask-box" data-testid="study-again-box">
            <p>从头再做一份，会再花一次钱。现在这份留到新的做完；没做完可以换回来。{sync && '做完以后，别的浏览器里的也会换成新的。'}</p>
            <Cost settings={settings} src={{ durationSec: pack.durationSec }} />
            {noKey && <NoKey settings={settings} />}
            <div class="row wrap">
              <button class="btn small primary" data-testid="study-again-ok" disabled={!canRun} onClick={() => go(true)}>
                确认重新生成
              </button>
              <button class="btn small" onClick={() => setAsk(undefined)}>
                不了
              </button>
            </div>
          </div>
        )}
        {ask === 'delete' && !working && (
          <div class="study-ask-box">
            <p>删掉这个视频的学习包？删了就没有了，再要得重新花钱生成。{sync && '别的浏览器里同步过去的也会一起删掉。'}已经存进术语表的词不受影响。</p>
            <div class="row wrap">
              <button class="btn small danger" data-testid="study-delete-ok" onClick={() => void deleteStudy(appCtx(), pack.videoId).then(() => studyJob.clear())}>
                确认删除
              </button>
              <button class="btn small" onClick={() => setAsk(undefined)}>
                不了
              </button>
            </div>
          </div>
        )}
      </section>
      {history}
      {pack.outline && (
        <>
          <div class="study-tabs-box">
            <div class="seg study-tabs" role="group" aria-label="学习包的视图">
              {TABS.map(([k, label]) => (
                <button class={`seg-btn${tab === k ? ' on' : ''}`} aria-pressed={tab === k} data-testid={`study-tab-${k}`} onClick={() => (setJump(undefined), setTab(k))}>
                  {label}
                  {k === 'vocab' && g.terms > 0 ? ` ${g.terms}` : ''}
                </button>
              ))}
            </div>
          </div>
          {tab === 'overview' && <Overview pack={pack} seek={seek} />}
          {tab === 'chapters' && <Chapters pack={pack} seek={seek} now={page.ad || !ch ? undefined : pack.chunks[ch[0]]!.ch} open={open} running={running} />}
          {tab === 'bilingual' && <Bilingual pack={pack} seek={seek} t={page.t} videoOn={!page.ad} running={running} jump={jump} />}
          {tab === 'vocab' && <Vocabulary pack={pack} seek={seek} t={page.t} videoOn={!page.ad} done={g.phase === 'done' || !working} />}
        </>
      )}
    </>
  );
}

/** 真实进度：取字幕 → 通读分章 → 做到第几章、几段、收集了多少词 */
function Progress({ job, pack }: { job: StudyJob; pack: Pack }) {
  const g = studyProgress(pack);
  const s = job.step;
  const chapters = [...new Set((s?.running ?? []).map((i) => pack.chunks[i]?.ch).filter((c) => c !== undefined))].sort((a, b) => a - b).map((c) => c + 1);
  const doing =
    job.phase === 'stopping'
      ? '不再发新的，等已经发出去的几段回来（它们已经在计费）…'
      : s?.at === 'outline'
        ? `正在通读整条字幕（${pack.source.words.toLocaleString('en-US')} 个词）、分章…`
        : s?.at === 'wait'
          ? '大模型服务方限流，等一会儿接着做…'
          : s?.at === 'chunks'
            ? chapters.length
              ? `正在做第 ${chapters.join('、')} 章（共 ${pack.outline?.chapters.length ?? 0} 章）…`
              : '正在收尾…'
            : '正在取字幕…';
  return (
    <div class="study-progress" data-testid="study-progress">
      <div role="status">{doing}</div>
      <progress max={g.total + 1} value={pack.outline ? g.ok + 1 : 0} aria-label="学习包生成进度" />
      <div class="row wrap">
        <span class="muted small" data-testid="study-progress-count">
          {pack.outline ? `双语 ${g.ok}/${g.total} 段 · 已收集 ${g.terms} 个词` : '分好章就能先看概览和章节'}
          {g.failed ? ` · ${g.failed} 段没做成` : ''}
        </span>
        <button class="btn small" data-testid="study-cancel" disabled={job.phase === 'stopping'} onClick={() => studyJob.stop()}>
          取消
        </button>
      </div>
      <p class="muted small">可以切到别的页面，生成不会停；关掉侧边栏会中断，做好的都留着。</p>
    </div>
  );
}
