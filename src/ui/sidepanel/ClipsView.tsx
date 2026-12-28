// 片段录制：当前标签页这个视频的录制控制（自由录制 / 按时间段截取；录制中可暂停、停止或取消）、Capture 截图、
// 没在录时的快进 / 后退（5–30 秒、1–10 分钟或自定义，见 ClipJump.tsx 与 DECISIONS §110、§126）、
// 视频的播放 / 暂停（见 ClipPlay.tsx 与 DECISIONS §129；录制中也在）、录好的片段（保存 / 丢弃）、最近录过的片段。
// 录制在 YouTube 播放页（含 Shorts）、小红书笔记详情、X 帖子页（或首页信息流）、酷播播放页、Instagram 首页信息流、抖音精选页、搜索结果页、B 站播放页、优酷播放页、腾讯视频播放页、爱奇艺播放页或芒果TV播放页里的录制脚本完成，这里只经消息控制它；录过的片段记录来自本机存储（只有元数据）。
// Capture 的 PNG 由录制脚本截好传回，在这里交给浏览器保存：下载要算在你刚点过的这个页面上，Chrome 才不会拦（见 DECISIONS §50）。
// 同一张图同时放进系统剪贴板，切到别的应用可以直接粘贴（见 DECISIONS §62）。

import { useEffect, useState } from 'preact/hooks';
import {
  CLIP_MSG,
  CLIP_STOP_LABELS,
  base64ToBytes,
  captureFileName,
  checkRange,
  clipJumpClampText,
  clipWatchUrl,
  formatBytes,
  formatTimecode,
  parseTimecode,
  type ClipCaptureReply,
  type ClipJumpReply,
  type ClipMode,
  type ClipSite,
  type ClipTabState,
} from '../../core/clips';
import { CLIPS } from '../../config/defaults';
import { formatClock, formatRelative } from '../../core/time';
import { stores } from '../../services/repo';
import { clearClipLog } from '../../services/clip-service';
import { appCtx, useStore } from '../shared/app';
import { copyPngToClipboard } from '../shared/clipboard';
import { Notice } from '../shared/components';
import { downloadBlob } from '../shared/download';
import { useActiveTabState } from '../shared/tab-state';
import { ClipJump, useClipJump } from './ClipJump';
import { ClipPlayButton, useClipPlay } from './ClipPlay';
import { IS_FIREFOX, SHORTCUTS_PAGE } from '../../platform';

/** 想每次自己选保存位置时去哪里改 */
const DOWNLOAD_ASK_HINT = IS_FIREFOX ? 'Firefox 设置 → 常规 → 下载 → "总是询问您要将文件存到何处"' : 'Chrome 设置 → 下载内容 → "下载前询问每个文件的保存位置"';

const NO_RESPONSE = '这个标签页没有响应：刷新一下那个页面再试（扩展安装或更新之前打开的页面里还没有录制脚本）';

const CAPTURE_HINT = 'Capture 把当前这一帧直接存成无损 PNG，同时放进剪贴板（切到别的应用可以直接粘贴）：不带字幕和播放器控件，分辨率是视频当前解码出的真实尺寸';

/** 片段页上各站的说法。noBurn：这个站为什么没有"把字幕烧进画面"；capture：Capture 的说明；logTag："最近录过的片段"里标在前面的站名 */
const SITE_TEXT: Record<ClipSite, { item: string; noBurn?: string; capture: string; logTag: string; open: string }> = {
  youtube: { item: '视频', capture: `${CAPTURE_HINT}（要最高清，先在播放器里把清晰度调到最高）。`, logTag: '', open: '在当前标签页打开视频的这一段' },
  xhs: { item: '笔记', noBurn: '小红书的视频没有单独的字幕层：字幕如果有，是做在画面里的，会原样录下。', capture: `${CAPTURE_HINT}。`, logTag: '小红书 · ', open: '在当前标签页打开这篇小红书笔记' },
  x: {
    item: '帖子',
    noBurn: 'X 播放器里的字幕（CC）不会录进去，做在画面里的字幕会原样录下。片头广告认不出来：等广告放完再开始录。在首页信息流里，录的是正在播放、开着声音的那个视频。',
    capture: `${CAPTURE_HINT}。`,
    logTag: 'X · ',
    open: '在当前标签页打开这条 X 帖子',
  },
  kubb: {
    item: '影片',
    noBurn: '酷播的弹幕和播放器另外显示的字幕不会录进去，做在画面里的字幕会原样录下。片头广告只认得出一种：播放器里放的不是正片、又不到 2 分钟的短片，这时自动暂停不录；别的广告认不出来，等它放完再开始录。',
    capture: `${CAPTURE_HINT}（要更清晰，先在播放器里把清晰度调高）。`,
    logTag: '酷播 · ',
    open: '在当前标签页打开酷播的这部影片（这一集）',
  },
  ig: {
    item: '帖子',
    noBurn: '录的是首页信息流里正在播放、开着声音的那个视频。做在画面里的字幕会原样录下。视频放到结尾会自己从头再放，这一段录到结尾就自动结束。广告帖子录不了。',
    capture: `${CAPTURE_HINT}。`,
    logTag: 'Instagram · ',
    open: '在当前标签页打开这条 Instagram 帖子',
  },
  douyin: {
    item: '视频',
    noBurn: '抖音的弹幕和播放器另外显示的字幕不会录进去，做在画面里的字幕会原样录下。划到下一条（包括开着"连播"时放完自动跳到下一条）或关掉这条视频时，这一段自动结束。',
    capture: `${CAPTURE_HINT}（要更清晰，先在播放器里把清晰度调高）。`,
    logTag: '抖音 · ',
    open: '在当前标签页打开抖音的这条视频',
  },
  bilibili: {
    item: '视频',
    noBurn:
      '录的是页面主播放器里的视频（封面上悬停时的小预览不算）。B 站的弹幕和播放器另外显示的字幕（CC）不会录进去，做在画面里的字幕会原样录下。换一集、换一 P、连播到下一个视频时，这一段自动结束。片头广告认不出来：碰到的话等它放完再开始录。',
    capture: `${CAPTURE_HINT}（要更清晰，先在播放器里把清晰度调高）。`,
    logTag: 'B 站 · ',
    open: '在当前标签页打开 B 站的这个视频',
  },
  youku: {
    item: '视频',
    noBurn:
      '优酷的弹幕和播放器另外显示的字幕不会录进去，做在画面里的字幕会原样录下。片头的贴片广告和正片开头的品牌头条认得出，这时自动暂停不录；别的广告认不出来，碰到的话等它放完再开始录。换一集或放完自动播下一集时，这一段自动结束。注意：在带 DRM 模块的浏览器里（Firefox、Chrome 默认都带），优酷的剧集是加密播放的，录不了、也截不了图（2026-11-18 实测，免费集和会员集都是）。',
    capture: `${CAPTURE_HINT}（要更清晰，先在播放器里把清晰度调高）。`,
    logTag: '优酷 · ',
    open: '在当前标签页打开优酷的这个视频',
  },
  qq: {
    item: '视频',
    noBurn:
      '腾讯视频的弹幕、播放器另外显示的字幕和角上的台标不会录进去，做在画面里的字幕会原样录下。片头广告认得出，这时自动暂停不录；别的广告认不出来，碰到的话等它放完再开始录。换一集或放完自动播下一集时，这一段自动结束。受版权保护（DRM）的片子浏览器不让录，这里会直接写明；2026-12-02 实测的剧集没有加密，在 Firefox 里录得了（那次没有登录，清晰度 480P / 720P；登录后会员的 1080P 没有核实）。',
    capture: `${CAPTURE_HINT}（要更清晰，先在播放器里把清晰度调高）。`,
    logTag: '腾讯视频 · ',
    open: '在当前标签页打开腾讯视频的这个视频',
  },
  iqiyi: {
    item: '视频',
    noBurn:
      '爱奇艺的弹幕和播放器另外显示的字幕不会录进去，做在画面里的字幕会原样录下。片头的贴片广告（右上角带倒计时的那种）认得出，这时自动暂停不录；别的广告认不出来，碰到的话等它放完再开始录。换一集或放完自动播下一集时，这一段自动结束。受版权保护（DRM）的片子浏览器不让录，这里会直接写明；2026-12-12 实测的一部剧集（免费集）没有加密，在 Firefox 里录得了（那次没有登录，画面 1280×544；别的片子、登录后会员的清晰度没有核实）。',
    capture: `${CAPTURE_HINT}（要更清晰，先在播放器里把清晰度调高）。`,
    logTag: '爱奇艺 · ',
    open: '在当前标签页打开爱奇艺的这个视频',
  },
  mgtv: {
    item: '视频',
    noBurn:
      '芒果TV的弹幕和播放器另外显示的字幕不会录进去，做在画面里的字幕会原样录下。片头、片中的贴片广告是播放器另外放的，认得出，这时自动暂停不录；片头广告放着时正片还没出来，等广告放完才能开始录。别的广告认不出来，碰到的话等它放完再开始录。换一集或放完自动播下一集时，这一段自动结束。受版权保护（DRM）的片子浏览器不让录，这里会直接写明；2026-12-28 实测的免费短片和一期综艺没有加密，会员内容没有核实。',
    capture: `${CAPTURE_HINT}（要更清晰，先在播放器里把清晰度调高）。`,
    logTag: '芒果TV · ',
    open: '在当前标签页打开芒果TV的这个视频',
  },
};

export function ClipsView() {
  const settings = useStore(stores.settings);
  const log = useStore(stores.clipLog);
  // 推送里不含播放位置：打开这一页时每秒问一次
  const { tabId, state, refresh } = useActiveTabState<ClipTabState>(CLIP_MSG.getState, CLIP_MSG.state, 1000);
  const [mode, setMode] = useState<ClipMode>('free');
  const [startText, setStartText] = useState('');
  const [endText, setEndText] = useState('');
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string>();
  const [capturing, setCapturing] = useState(false);
  /** clipboardError：这张图没能放进剪贴板的原因（文件照常存下了）；放进去了就没有这一项 */
  const [shot, setShot] = useState<{ fileName: string; width: number; height: number; bytes: number; clipboardError?: string }>();
  /** 快进 / 后退没跳满（停在了开头 / 结尾）时的那句话 */
  const [jumpNote, setJumpNote] = useState<string>();
  const jumpChoice = useClipJump(settings?.clips.jumpSec, settings?.clips.jumpUnit);
  const play = useClipPlay(tabId, state, {
    refresh,
    onStart: () => {
      setLocalError(undefined);
      setJumpNote(undefined);
    },
    noResponse: NO_RESPONSE,
  });
  const videoId = state?.videoId;
  // 换了视频：时间段清空，免得拿上一个视频的时间去截
  useEffect(() => {
    setStartText('');
    setEndText('');
    setLocalError(undefined);
    setShot(undefined);
    setJumpNote(undefined);
  }, [videoId]);
  if (!settings) return null;

  async function send<T = ClipTabState>(msg: Record<string, unknown>): Promise<T | undefined> {
    if (tabId === undefined) return undefined;
    setBusy(true);
    try {
      return (await chrome.tabs.sendMessage(tabId, msg)) as T | undefined;
    } catch {
      setLocalError(NO_RESPONSE);
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  /** 让录制脚本截下这一帧，把 PNG 取回来，编号、起名，交给浏览器存进下载文件夹，同时放进系统剪贴板 */
  const capture = async () => {
    setLocalError(undefined);
    play.clear();
    setShot(undefined);
    setCapturing(true);
    // 剪贴板要在点击的这一刻就向浏览器登记，图稍后再给：等图传回来再写的话，你已经切到别的窗口时会被浏览器拒绝
    let give!: (png: Blob) => void;
    let giveUp!: () => void;
    const copied = copyPngToClipboard(
      new Promise<Blob>((resolve, reject) => {
        give = resolve;
        giveUp = () => reject(new Error('截图没成'));
      }),
      CLIPS.captureClipboardTimeoutMs,
    );
    try {
      const r = await send<ClipCaptureReply>({ type: CLIP_MSG.capture });
      if (!r) return setLocalError(NO_RESPONSE);
      if (!r.ok) return setLocalError(r.message);
      const parts: Uint8Array<ArrayBuffer>[] = [];
      for (let index = 0; index < r.chunks; index++) {
        const part = await send<string>({ type: CLIP_MSG.captureChunk, id: r.id, index });
        if (!part) return setLocalError('截图没能传回侧边栏：再点一次 Capture');
        parts.push(base64ToBytes(part));
      }
      // 截成了才取序号：广告、缓冲时点了不占号
      const seq = await stores.captureSeq.update(appCtx().kv, appCtx().locker, (n) => n + 1);
      const fileName = captureFileName(r.title, r.videoId, r.time, seq, state?.site);
      const png = new Blob(parts, { type: 'image/png' });
      downloadBlob(fileName, png);
      give(png);
      const clip = await copied;
      setShot({ fileName, width: r.width, height: r.height, bytes: r.bytes, ...(clip.ok ? {} : { clipboardError: clip.skipped ? '原因不明' : clip.message }) });
    } finally {
      // 截图没成：告诉剪贴板这次不写了（图已经给出去时这一句不起作用）
      giveUp();
      setCapturing(false);
    }
  };

  /** 快进 / 后退：让录制脚本把视频往前 / 往后跳 by 秒，跳完马上再要一次状态（"当前位置"不用等每秒一次的轮询） */
  const jump = async (by: number) => {
    setLocalError(undefined);
    play.clear();
    setJumpNote(undefined);
    const r = await send<ClipJumpReply>({ type: CLIP_MSG.jump, by });
    if (!r) return setLocalError(NO_RESPONSE);
    if (!r.ok) return setLocalError(r.message);
    if (r.clamped) setJumpNote(clipJumpClampText(by, r.to, r.clamped));
    refresh();
  };

  /** 取视频当前位置填进起点 / 终点（精确到 0.1 秒） */
  const grab = async (which: 'start' | 'end') => {
    const s = await send({ type: CLIP_MSG.getState, precise: true });
    if (!s) return;
    const t = formatTimecode(s.position);
    if (which === 'start') setStartText(t);
    else setEndText(t);
  };

  const chooseMode = (m: ClipMode) => {
    setMode(m);
    setLocalError(undefined);
    // 第一次切到时间段：起点填当前位置，终点往后 30 秒
    if (m === 'range' && state && !startText && !endText) {
      const start = state.position;
      const end = state.duration > 0 ? Math.min(state.duration, start + 30) : start + 30;
      setStartText(formatTimecode(start));
      setEndText(formatTimecode(end));
    }
  };

  const start = async () => {
    setLocalError(undefined);
    play.clear();
    setJumpNote(undefined);
    if (!state) return;
    if (mode === 'free') return void send({ type: CLIP_MSG.start, mode: 'free' });
    const a = parseTimecode(startText);
    const b = parseTimecode(endText);
    const problem = checkRange(a, b, state.duration, state.maxSec);
    if (problem) return setLocalError(problem);
    await send({ type: CLIP_MSG.start, mode: 'range', start: a, end: b });
  };

  const setBurn = (on: boolean) => void stores.settings.update(appCtx().kv, appCtx().locker, (s) => ({ ...s, clips: { ...s.clips, burnSubtitles: on } }));

  const recording = state?.phase === 'recording' || state?.phase === 'finishing';
  const siteText = SITE_TEXT[state?.site ?? 'youtube'];
  const ready = state?.ready;
  const error = play.problem ? { message: play.problem } : localError ? { message: localError } : state?.error;
  const rangeLen = (() => {
    const a = parseTimecode(startText);
    const b = parseTimecode(endText);
    return a !== null && b !== null && b > a ? b - a : undefined;
  })();
  // 录制中也能截，不影响正在录的这一段
  const captureButton = (
    <button class="btn" data-testid="clip-capture" disabled={busy || capturing || tabId === undefined} title="把当前这一帧存成无损 PNG，同时放进剪贴板" onClick={() => void capture()}>
      {capturing ? '截图中…' : 'Capture'}
    </button>
  );

  const playBuffering = play.buffering && (
    <p class="muted small" data-testid="clip-play-note">
      已经让视频开始放了，还在缓冲：载入好就接着放。
    </p>
  );

  return (
    <div class="clips">
      {!settings.clips.enabled && (
        <Notice kind="warn">
          片段录制已在设置中关闭。
          <button class="btn link small" onClick={() => chrome.runtime.openOptionsPage()}>
            打开设置
          </button>
        </Notice>
      )}

      <section class="panel" data-testid="clip-tab">
        <h2>录制片段</h2>
        {state ? (
          <>
            <dl class="kv">
              <dt>{siteText.item}</dt>
              <dd data-testid="clip-title">{state.title ?? state.videoId ?? '—'}</dd>
              {state.videoId && (
                <>
                  <dt>当前位置</dt>
                  <dd class="num-inline" data-testid="clip-position">
                    {formatTimecode(state.position)}
                    {state.duration > 0 ? ` / ${formatTimecode(state.duration)}` : ''}
                  </dd>
                </>
              )}
              <dt>状态</dt>
              <dd data-testid="clip-status">{state.status}</dd>
              {state.dub && (
                <>
                  <dt>声音</dt>
                  <dd data-testid="clip-dub">
                    {state.dub === 'mixing'
                      ? `正在录双语混音：原声（降 ${settings.dub.originalDuckPct}%）+ 中文配音`
                      : `中文配音开着：录下的片段是双语混音（原声降 ${settings.dub.originalDuckPct}% + 中文配音），和你听到的一样`}
                  </dd>
                </>
              )}
            </dl>

            {!state.unavailable && !recording && (
              <>
                <div class="seg" role="radiogroup" aria-label="录制方式">
                  <button role="radio" aria-checked={mode === 'free'} class={`seg-btn${mode === 'free' ? ' on' : ''}`} onClick={() => chooseMode('free')}>
                    自由录制
                  </button>
                  <button role="radio" aria-checked={mode === 'range'} class={`seg-btn${mode === 'range' ? ' on' : ''}`} data-testid="clip-mode-range" onClick={() => chooseMode('range')}>
                    按时间段截取
                  </button>
                </div>
                {mode === 'free' ? (
                  <p class="muted small">从现在的位置开始录，你点"停止"时结束；随时可以暂停。</p>
                ) : (
                  <>
                    <div class="clip-range">
                      <label class="field">
                        <span>起点</span>
                        <span class="row">
                          <input class="input" data-testid="clip-start-at" value={startText} placeholder="12:03" onInput={(e) => setStartText(e.currentTarget.value)} />
                          <button class="btn small" disabled={busy} title="用视频当前的位置" onClick={() => void grab('start')}>
                            取当前
                          </button>
                        </span>
                      </label>
                      <label class="field">
                        <span>终点</span>
                        <span class="row">
                          <input class="input" data-testid="clip-end-at" value={endText} placeholder="13:10" onInput={(e) => setEndText(e.currentTarget.value)} />
                          <button class="btn small" disabled={busy} title="用视频当前的位置" onClick={() => void grab('end')}>
                            取当前
                          </button>
                        </span>
                      </label>
                    </div>
                    <p class="muted small">
                      {rangeLen !== undefined ? `片段长 ${formatTimecode(rangeLen)}。` : ''}开始后自动跳到起点播放，到终点自动停；按 1 倍速实时录，要花和片段一样长的时间。
                    </p>
                  </>
                )}
                {siteText.noBurn ? (
                  <p class="muted small" data-testid="clip-no-burn">
                    {siteText.noBurn}
                  </p>
                ) : (
                  <label class="inline">
                    <input type="checkbox" data-testid="clip-burn" checked={settings.clips.burnSubtitles} onChange={(e) => setBurn(e.currentTarget.checked)} />
                    {state.shorts
                      ? '把字幕烧进画面（录的是 Shorts 播放器里当时显示的字幕：TubeMuse 多语字幕或 YouTube 原生字幕；自动字幕不在 Shorts 上显示；更费电脑）'
                      : '把字幕烧进画面（录的是播放器里当时显示的字幕：TubeMuse 自动字幕、配音字幕或 YouTube 原生字幕；更费电脑）'}
                  </label>
                )}
                {state.shorts && (
                  <p class="muted small" data-testid="clip-shorts-note">
                    Shorts 放到结尾会自己从头再放：这一段录到结尾就自动结束，不把第二遍接着录进去；划到下一条 Short 时这一段也结束。
                  </p>
                )}
                {/* 快进 / 后退在 Capture 右边（用户截图指定的位置）；侧边栏窄时整组折到下一行 */}
                <div class="row wrap">
                  <button class="btn primary" data-testid="clip-start" disabled={busy || tabId === undefined} onClick={() => void start()}>
                    ● {mode === 'range' ? '开始截取' : '开始录制'}
                  </button>
                  {captureButton}
                  <ClipJump choice={jumpChoice} disabled={busy || tabId === undefined} onJump={(by) => void jump(by)} play={<ClipPlayButton play={play} disabled={busy || tabId === undefined} />} />
                </div>
                {jumpChoice.problem && (
                  <p class="small warn-text" data-testid="clip-jump-problem" role="alert">
                    {jumpChoice.problem}
                  </p>
                )}
                {playBuffering}
                {jumpNote && (
                  <p class="muted small" data-testid="clip-jump-note">
                    {jumpNote}
                  </p>
                )}
                <p class="muted small">{siteText.capture}</p>
              </>
            )}

            {recording && (
              <div class="clip-live" data-testid="clip-live">
                <div class="clip-timer">
                  <span class={`rec-dot${state.waiting || state.phase === 'finishing' ? ' paused' : ''}`} aria-hidden="true" />
                  <span data-testid="clip-recorded">{formatTimecode(state.recordedSec)}</span>
                  {state.range && <span class="muted"> / {formatTimecode(state.range.end - state.range.start)}</span>}
                  <span class="muted"> · {formatBytes(state.bytes)}</span>
                </div>
                {state.range && <progress class="clip-progress" max={state.range.end - state.range.start} value={Math.min(state.recordedSec, state.range.end - state.range.start)} />}
                <div class="muted small">
                  {state.format}
                  {state.burn ? ' · 带字幕' : ''} · 单段上限 {formatTimecode(state.maxSec)}
                </div>
                {/* 四个按钮：侧边栏拉得很窄时折到下一行，不挤出面板 */}
                <div class="row wrap">
                  {state.waiting === 'user' ? (
                    <button class="btn" disabled={busy || state.phase === 'finishing'} onClick={() => void send({ type: CLIP_MSG.resume })}>
                      继续
                    </button>
                  ) : (
                    <button class="btn" disabled={busy || state.phase === 'finishing'} onClick={() => void send({ type: CLIP_MSG.pause })}>
                      暂停
                    </button>
                  )}
                  <button class="btn primary" data-testid="clip-stop" disabled={busy || state.phase === 'finishing'} onClick={() => void send({ type: CLIP_MSG.stop })}>
                    ■ {state.autoSave ? '停止并保存' : '停止'}
                  </button>
                  {captureButton}
                  {/* 取消（DECISIONS §108）：录制中、暂停着都能点；这一段直接丢掉，不保存、不下载，回到开始录制之前 */}
                  <button
                    class="btn"
                    data-testid="clip-cancel"
                    disabled={busy || state.phase === 'finishing'}
                    title="放弃这一段：录到的内容直接丢掉，不保存、不下载"
                    onClick={() => void send({ type: CLIP_MSG.cancel })}
                  >
                    取消
                  </button>
                </div>
                {/* 控制的是视频，不是录制：单独一行，和上面录制的"暂停 / 继续"分开（DECISIONS §129） */}
                <div>
                  <ClipPlayButton play={play} recording disabled={tabId === undefined || state.phase === 'finishing'} />
                </div>
                {playBuffering}
              </div>
            )}

            {error && (
              <div class="notice notice-error" role="alert">
                <div class="notice-body">
                  <strong>{error.message}</strong>
                  {'hint' in error && error.hint && <div class="muted">{error.hint}</div>}
                </div>
              </div>
            )}

            {shot && (
              <>
                <p class="small clip-file" data-testid="clip-capture-saved">
                  截图已交给浏览器存进下载文件夹{shot.clipboardError ? '' : '，也已放进剪贴板（到别的应用里直接粘贴）'}：{shot.fileName}（{shot.width}×{shot.height} · {formatBytes(shot.bytes)}）
                </p>
                {shot.clipboardError && (
                  <p class="small warn-text" data-testid="clip-capture-clipboard-error">
                    这张图没能放进剪贴板：{shot.clipboardError}。文件照常存下了；要粘贴的话保持侧边栏在最前面，再点一次 Capture。
                  </p>
                )}
              </>
            )}

            {ready && (
              <div class="clip-ready" data-testid="clip-ready">
                <strong class="clip-file">{ready.fileName}</strong>
                <div class="muted small">
                  {formatTimecode(ready.durationSec)} · {formatBytes(ready.bytes)} · {ready.format}
                  {ready.burned ? ' · 带字幕' : ''}
                  {ready.dubbed ? ' · 双语混音' : ''} · {CLIP_STOP_LABELS[ready.endedBy]}
                </div>
                {ready.savedAt ? (
                  <p class="small" data-testid="clip-saved">
                    已在 {formatClock(ready.savedAt)} 交给浏览器存进下载文件夹。没看到文件？浏览器可能拦下了"自动下载多个文件"：在地址栏右侧允许后点"再存一次"。
                  </p>
                ) : (
                  <p class="small warn-text">还没保存：片段只在那个标签页的内存里，关掉或刷新页面就没了。</p>
                )}
                <div class="row">
                  <button class={`btn${ready.savedAt ? '' : ' primary'}`} data-testid="clip-save" disabled={busy} onClick={() => void send({ type: CLIP_MSG.save })}>
                    {ready.savedAt ? '再存一次' : '保存到本地'}
                  </button>
                  <button class="btn" disabled={busy} onClick={() => void send({ type: CLIP_MSG.discard })}>
                    {ready.savedAt ? '释放内存' : '丢弃'}
                  </button>
                </div>
              </div>
            )}
          </>
        ) : (
          <p class="muted small" data-testid="clip-unsupported">
            当前标签页不是 YouTube 视频页（含 Shorts）、小红书网页版、X 网页版、酷播（www.kubb.tv）、Instagram 网页版、抖音网页版、B 站网页版（www.bilibili.com）、优酷网页版（v.youku.com）、腾讯视频网页版（v.qq.com）、爱奇艺网页版（www.iqiyi.com）或芒果TV网页版（www.mgtv.com）。如果是，刷新一下那个页面（扩展安装或更新之前打开的页面里还没有录制脚本）。
          </p>
        )}
        <p class="muted small">快捷键 Alt+Shift+R 开始 / 停止（可在 {SHORTCUTS_PAGE} 修改）；录制中工具栏图标上显示 REC。</p>
      </section>

      {log && log.length > 0 && (
        <section class="panel" data-testid="clip-log">
          <h2>最近录过的片段（{log.length}）</h2>
          <ul class="clip-log">
            {log.slice(0, 30).map((r) => (
              <li>
                <button class="btn link" title={SITE_TEXT[r.site ?? 'youtube'].open} onClick={() => void chrome.tabs.update({ url: clipWatchUrl(r) })}>
                  {r.title ?? r.videoId}
                </button>
                <span class="muted small">
                  {SITE_TEXT[r.site ?? 'youtube'].logTag}
                  {formatTimecode(r.start)}–{formatTimecode(r.end)} · {formatBytes(r.bytes)}
                  {r.burned ? ' · 带字幕' : ''}
                  {r.dubbed ? ' · 双语混音' : ''} · {formatRelative(r.savedAt, Date.now())}
                </span>
                <span class="muted small clip-file">{r.fileName}</span>
              </li>
            ))}
          </ul>
          <div class="row">
            <button class="btn small" onClick={() => void clearClipLog(appCtx())}>
              清除记录
            </button>
            <span class="muted small">只清这份清单，下载文件夹里的文件不受影响。</span>
          </div>
        </section>
      )}

      <section class="panel">
        <p class="muted small">
          可以录 YouTube 播放页和 Shorts、小红书笔记详情、X 帖子（帖子页，或首页信息流里正在播放、开着声音的那个）、酷播（www.kubb.tv）播放页、Instagram 首页信息流里正在播放、开着声音的视频，抖音精选页（www.douyin.com/jingxuan）、抖音搜索结果里点开的视频，B 站（www.bilibili.com）播放器里的视频（普通视频、番剧影视、课程、播放列表、活动页），优酷（v.youku.com）播放页里的视频（电视剧、电影、综艺、动漫等），腾讯视频（v.qq.com）播放页里的视频（电视剧、电影、综艺、动漫等），爱奇艺（www.iqiyi.com）播放页里的视频（电视剧、电影、综艺、动漫、纪录片等），以及芒果TV（www.mgtv.com）播放页里的视频（电视剧、电影、综艺、短片等）。录制只在本机进行：画面和声音来自正在播放的这个视频（不是麦克风，也不是整个屏幕），不经过网络；广告（X 和 B 站的片头广告，酷播、优酷、腾讯视频、爱奇艺和芒果TV上认不出来的广告除外）、暂停、缓冲、切到别的标签页时自动暂停，换视频时自动结束。按当前倍速录。片段由浏览器存进下载文件夹（想每次自己选位置：{DOWNLOAD_ASK_HINT}），TubeMuse 只记文件名、时间段和大小。受版权保护（DRM）的视频浏览器不允许录。录下的片段和截图仅供个人学习，请勿传播。
        </p>
      </section>
    </div>
  );
}
