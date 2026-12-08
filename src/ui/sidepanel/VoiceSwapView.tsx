// 换声（2026-12-07 新增，见 DECISIONS §103）：
// 1. 伴随服务在不在（它在这台电脑上做认人和换声；没启动就明说，视频照常放原声）；
// 2. 当前标签页：开 / 关，此刻是不是在换、原说话人是谁，最近一块像谁、像几分；
// 3. 黑名单：每个人的替换音、开关、移除；
// 4. 登记说话人：从当前视频采 20–30 秒（或选一段录音文件）→ 伴随服务算出声纹 → 试听替换音 → 加入黑名单。样本不存。
// 声音只在浏览器和 127.0.0.1 之间走，不发往任何云端。

import { useEffect, useRef, useState } from 'preact/hooks';
import { VOICE_SWAP } from '../../config/defaults';
import {
  StreamResampler,
  VOICE_KEEP_LABELS,
  VOICE_SENSITIVITY_LABELS,
  VOICE_SWAP_FIREFOX_NOTE,
  VOICE_SWAP_MSG,
  companionStartHint,
  floatToPcmBase64,
  pcmBase64ToFloat,
  sanitizeVoiceSwapSettings,
  speakerFits,
  type CompanionHealth,
  type EnrollResult,
  type VoiceSensitivity,
  type VoiceSpeaker,
  type VoiceSwapSettings,
  type VoiceTabState,
} from '../../core/voice-swap';
import { IS_FIREFOX } from '../../platform';
import { toAppError, type AppError } from '../../services/errors';
import { stores } from '../../services/repo';
import { addVoiceSpeaker, removeVoiceSpeaker, updateVoiceSpeaker, voiceEnroll, voiceHealth, voicePreview } from '../../services/voice-swap-service';
import { appCtx, useStore } from '../shared/app';
import { ErrorBox, Notice } from '../shared/components';
import { useActiveTabState } from '../shared/tab-state';

const RATE = VOICE_SWAP.sampleRate;

function useCompanion(): { health: CompanionHealth | undefined; refresh: () => void } {
  const [health, setHealth] = useState<CompanionHealth>();
  const again = useRef<() => void>(() => undefined);
  useEffect(() => {
    let alive = true;
    const ask = () => void voiceHealth(appCtx()).then((h) => alive && setHealth(h));
    again.current = ask;
    ask();
    const timer = setInterval(ask, 4000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  return { health, refresh: () => again.current() };
}

/** 一段录音文件 → 22050 Hz 单声道（只在这个页面的内存里；最多取开头 maxSec 秒） */
async function decodeFile(file: File): Promise<Float32Array> {
  const ctx = new AudioContext();
  try {
    const decoded = await ctx.decodeAudioData(await file.arrayBuffer());
    const n = Math.min(decoded.length, Math.round(VOICE_SWAP.enroll.maxSec * decoded.sampleRate));
    const mono = new Float32Array(n);
    for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
      const data = decoded.getChannelData(ch);
      for (let i = 0; i < n; i++) mono[i]! += data[i]! / decoded.numberOfChannels;
    }
    const rs = new StreamResampler(decoded.sampleRate, RATE);
    const head = rs.push(mono);
    // 尾巴：补一小段静音把最后几个样本挤出来
    const tail = rs.push(new Float32Array(Math.ceil(decoded.sampleRate * 0.05)));
    const out = new Float32Array(head.length + tail.length);
    out.set(head);
    out.set(tail, head.length);
    return out;
  } finally {
    void ctx.close().catch(() => undefined);
  }
}

let player: { ctx: AudioContext; node: AudioBufferSourceNode } | undefined;

function stopPlaying(): void {
  if (!player) return;
  try {
    player.node.stop();
  } catch {
    // 已经放完了
  }
  void player.ctx.close().catch(() => undefined);
  player = undefined;
}

function play(samples: Float32Array<ArrayBuffer>, onEnd: () => void): void {
  stopPlaying();
  const ctx = new AudioContext();
  const buffer = ctx.createBuffer(1, samples.length, RATE);
  buffer.copyToChannel(samples, 0);
  const node = ctx.createBufferSource();
  node.buffer = buffer;
  node.connect(ctx.destination);
  const mine = { ctx, node };
  node.onended = () => {
    if (player === mine) stopPlaying();
    onEnd();
  };
  node.start();
  player = mine;
}

/** 试听用的那一小段：跳过开头 1 秒（常是片头 / 吸气），长度取换声模型帧移的整数倍 */
function previewPiece(sample: Float32Array): Float32Array {
  const want = Math.floor((VOICE_SWAP.previewSec * RATE) / VOICE_SWAP.hop) * VOICE_SWAP.hop;
  const from = sample.length > want + RATE ? RATE : 0;
  const len = Math.floor(Math.min(want, sample.length - from) / VOICE_SWAP.hop) * VOICE_SWAP.hop;
  return sample.slice(from, from + len);
}

function CompanionStatus({ health, onRetry }: { health: CompanionHealth | undefined; onRetry: () => void }) {
  if (!health) return <p class="muted small">正在找本机的伴随服务…</p>;
  if (health.state === 'ok') {
    return (
      <p class="muted small" data-testid="voice-companion" data-state="ok">
        ✓ {health.message}
        {health.version ? ` · 版本 ${health.version}` : ''} · {health.voices.length} 个替换音。声音只在这台电脑上处理。
      </p>
    );
  }
  return (
    <Notice kind="warn">
      <span data-testid="voice-companion" data-state={health.state}>
        {health.message}
      </span>
      {health.state === 'down' && (
        <div class="muted small">
          {companionStartHint()}
          换声需要它：它在这台电脑上认人、换声，不联网。
        </div>
      )}
      <button class="btn link small" onClick={onRetry}>
        再找一次
      </button>
    </Notice>
  );
}

function TabPanel({ tab, tabId, health, speakers, onChanged }: { tab: VoiceTabState | null | undefined; tabId: number | undefined; health: CompanionHealth | undefined; speakers: VoiceSpeaker[]; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  if (tab === undefined) return null;
  if (tab === null || tabId === undefined) {
    return (
      <section class="panel" data-testid="voice-tab">
        <h2>当前视频</h2>
        <p class="muted small" data-testid="voice-status">
          当前标签页不是能换声的视频页（YouTube、小红书、X、酷播、Instagram、抖音、B 站、优酷、腾讯视频），或者页面是在扩展安装 / 更新之前打开的——刷新一下那个页面。
        </p>
      </section>
    );
  }
  const toggle = async (on: boolean) => {
    setBusy(true);
    try {
      await chrome.tabs.sendMessage(tabId, { type: VOICE_SWAP_MSG.toggle, on });
    } catch {
      // 页面脚本不在了：下一次问状态时界面会说明
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  const active = speakers.filter((s) => s.enabled).length;
  const cannot = tab.phase === 'disabled' ? '换声已关闭（在下面"设置"里打开）' : tab.phase === 'none' ? '这个页面上没找到正在看的视频' : !active ? '先在下面登记一个说话人' : health && health.state !== 'ok' ? '伴随服务还没就绪' : undefined;
  const st = tab.stats;
  return (
    <section class="panel" data-testid="voice-tab">
      <h2>当前视频</h2>
      <div class="row wrap">
        {tab.on ? (
          <button class="btn on" data-testid="voice-toggle" disabled={busy} onClick={() => void toggle(false)}>
            关闭换声
          </button>
        ) : (
          <button class="btn primary" data-testid="voice-toggle" disabled={busy || !!cannot} title={cannot ?? `开启后画面和声音一起延后 ${tab.delaySec} 秒`} onClick={() => void toggle(true)}>
            开启换声
          </button>
        )}
        <span class={tab.phase === 'error' ? 'xhs-warn' : 'muted small'} data-testid="voice-status" data-phase={tab.phase}>
          {busy ? '正在开启…' : (tab.phase === 'off' || tab.phase === 'none') && cannot ? cannot : tab.status}
        </span>
      </div>
      {tab.hint && <p class="muted small">{tab.hint}</p>}
      {tab.swapping && (
        <p data-testid="voice-swapping">
          <strong>正在换声</strong>：原说话人是 <strong>{tab.swapping.name}</strong>
        </p>
      )}
      {tab.phase === 'on' && (
        <div class="muted small" data-testid="voice-stats">
          {tab.last && (
            <div data-testid="voice-last">
              最近一块最像 {tab.last.name}：相似度 {tab.last.window.toFixed(2)}（连前后文）/ {tab.last.chunk.toFixed(2)}（只这一块）→ {tab.last.matched ? '换' : '放原声'}
            </div>
          )}
          {st && (
            <div>
              已处理 {st.chunks} 块（每块约 1 秒）：换了 <span data-testid="voice-converted">{st.converted}</span> 块 · 放原声 {st.kept} 块 · 来不及换 {st.late} 块
              {st.avgMs !== undefined ? ` · 每块约 ${st.avgMs} ms` : ''}
              {st.avOffsetMs !== undefined && (
                <>
                  {' '}
                  · 画面与声音相差 <span data-testid="voice-av-offset">{st.avOffsetMs}</span> ms
                </>
              )}
              {st.frameDrops ? ` · 画面丢了 ${st.frameDrops} 帧` : ''}
              {st.reconnects ? ` · 和扩展后台重新连了 ${st.reconnects} 次` : ''}
              {st.gaps ? ` · 取声音断了 ${st.gaps} 次（每次前后一两秒放的是原声）` : ''}
              {st.trims ? ` · 说话人交替处收了 ${st.trims} 次边（免得把别人的话连带换掉；停顿另一侧那零点几秒是原声）` : ''}
            </div>
          )}
          <div>开着时画面和声音一起晚 {tab.delaySec} 秒；播放器上的字幕、进度条不延后，会比画面早这么多。</div>
        </div>
      )}
    </section>
  );
}

function SpeakerList({ speakers, health }: { speakers: VoiceSpeaker[]; health: CompanionHealth | undefined }) {
  const [error, setError] = useState<AppError>();
  const [confirm, setConfirm] = useState<string>();
  const voices = health?.voices ?? [];
  const run = (p: Promise<void>) => void p.then(() => setError(undefined), (e) => setError(toAppError(e)));
  if (!speakers.length) {
    return (
      <p class="muted small" data-testid="voice-empty">
        黑名单是空的：在下面登记第一个说话人。
      </p>
    );
  }
  return (
    <>
      <ul class="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {speakers.map((s) => (
          <li class="card" data-testid="voice-speaker" data-id={s.id} key={s.id}>
            <div class="row wrap">
              <label class="inline" title="关着时不认、不换（声纹留着）">
                <input type="checkbox" checked={s.enabled} data-testid="voice-speaker-enabled" onChange={(e) => run(updateVoiceSpeaker(appCtx(), s.id, { enabled: e.currentTarget.checked }))} />
                <strong data-testid="voice-speaker-name">{s.name}</strong>
              </label>
              {!speakerFits(s, health?.dims) && (
                <span class="small warn-text" data-testid="voice-speaker-stale">
                  声纹和现在的伴随服务对不上（换过模型）：不会换，移除后重新登记
                </span>
              )}
              <span class="muted small">→ 替换成</span>
              <select data-testid="voice-speaker-voice" value={s.voice} onChange={(e) => run(updateVoiceSpeaker(appCtx(), s.id, { voice: e.currentTarget.value }))}>
                {!voices.some((v) => v.id === s.voice) && <option value={s.voice}>{s.voice}</option>}
                {voices.map((v) => (
                  <option value={v.id} key={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
              {confirm === s.id ? (
                <>
                  <button class="btn small danger" data-testid="voice-speaker-remove-yes" onClick={() => run(removeVoiceSpeaker(appCtx(), s.id))}>
                    确认移除
                  </button>
                  <button class="btn small" onClick={() => setConfirm(undefined)}>
                    取消
                  </button>
                </>
              ) : (
                <button class="btn small" data-testid="voice-speaker-remove" onClick={() => setConfirm(s.id)}>
                  移除
                </button>
              )}
            </div>
            <div class="muted small">
              登记于 {new Date(s.createdAt).toLocaleDateString('zh-CN')}
              {s.speechSec !== undefined ? ` · 样本里有效说话 ${s.speechSec.toFixed(0)} 秒` : ''}
              {s.selfMin !== undefined ? ` · 样本一致性 ${s.selfMin.toFixed(2)}${s.selfMin < VOICE_SWAP.enrollWarnBelow ? '（偏低：样本里可能混了别人或音乐，认人会不准，建议重新登记）' : ''}` : ''}
            </div>
          </li>
        ))}
      </ul>
      {error && <ErrorBox error={error} onClose={() => setError(undefined)} />}
    </>
  );
}

interface Sample {
  pcm: Float32Array;
  sec: number;
  from: string;
}

function Enroll({ tab, tabId, health, full, enabled }: { tab: VoiceTabState | null | undefined; tabId: number | undefined; health: CompanionHealth | undefined; full: boolean; enabled: boolean }) {
  const [name, setName] = useState('');
  const [voice, setVoice] = useState('');
  const [sample, setSample] = useState<Sample>();
  const [enrolled, setEnrolled] = useState<EnrollResult>();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<AppError>();
  const [playing, setPlaying] = useState<'sample' | 'voice'>();
  const [added, setAdded] = useState<string>();
  const voices = health?.voices ?? [];
  // "启用换声"关着时不向伴随服务发任何声音：登记和试听也不行（设置里那句话说到做到）
  const ready = enabled && health?.state === 'ok';
  const chosen = voice || voices[0]?.id || '';
  const tabRef = useRef(tabId);
  tabRef.current = tabId;

  const enroll = async (s: Sample) => {
    setSample(s);
    setEnrolled(undefined);
    setError(undefined);
    setAdded(undefined);
    setBusy('正在算声纹…');
    try {
      setEnrolled(await voiceEnroll(appCtx(), floatToPcmBase64(s.pcm)));
    } catch (e) {
      setError(toAppError(e));
    } finally {
      setBusy(undefined);
    }
  };
  const enrollRef = useRef(enroll);
  enrollRef.current = enroll;

  // 页面脚本采好了样本：声音在这条扩展内部消息里，直接交给伴随服务，不存
  useEffect(() => {
    const onMessage = (msg: unknown, sender: chrome.runtime.MessageSender) => {
      const m = msg as { type?: string; pcm?: unknown; sec?: unknown } | null;
      if (m?.type !== VOICE_SWAP_MSG.sampleDone || sender.tab?.id !== tabRef.current || typeof m.pcm !== 'string') return false;
      const pcm = pcmBase64ToFloat(m.pcm);
      void enrollRef.current({ pcm, sec: pcm.length / RATE, from: '当前视频' });
      return false;
    };
    chrome.runtime.onMessage.addListener(onMessage);
    return () => {
      chrome.runtime.onMessage.removeListener(onMessage);
      stopPlaying();
    };
  }, []);

  const sampleMsg = (action: 'start' | 'stop' | 'cancel') => {
    if (tabId === undefined) return;
    void chrome.tabs.sendMessage(tabId, { type: VOICE_SWAP_MSG.sample, action }).catch(() => undefined);
  };
  const pickFile = async (file: File | undefined) => {
    if (!file) return;
    setError(undefined);
    setBusy('正在读这段录音…');
    try {
      const pcm = await decodeFile(file);
      if (pcm.length < VOICE_SWAP.enroll.minSec * RATE) throw new Error(`这段录音只有 ${(pcm.length / RATE).toFixed(0)} 秒，至少要 ${VOICE_SWAP.enroll.minSec} 秒`);
      await enroll({ pcm, sec: pcm.length / RATE, from: file.name });
    } catch (e) {
      setBusy(undefined);
      setError(toAppError(e instanceof Error && !/秒/.test(e.message) ? new Error('这个文件浏览器解不开：换成 m4a / mp3 / wav') : e));
    }
  };
  const listen = async (which: 'sample' | 'voice') => {
    if (!sample) return;
    if (playing) {
      stopPlaying();
      setPlaying(undefined);
      if (playing === which) return;
    }
    const piece = previewPiece(sample.pcm);
    if (which === 'sample') {
      setPlaying('sample');
      return play(new Float32Array(piece), () => setPlaying(undefined));
    }
    if (!enrolled) return;
    setBusy('正在换一小段试听…');
    setError(undefined);
    try {
      const out = await voicePreview(appCtx(), { pcm: floatToPcmBase64(piece), keepStart: 0, keepLen: piece.length, tone: enrolled.tone, voice: chosen });
      setPlaying('voice');
      play(pcmBase64ToFloat(out), () => setPlaying(undefined));
    } catch (e) {
      setError(toAppError(e));
    } finally {
      setBusy(undefined);
    }
  };
  const add = async () => {
    if (!enrolled) return;
    setError(undefined);
    try {
      const sp = await addVoiceSpeaker(appCtx(), { name, voice: chosen, enroll: enrolled });
      stopPlaying();
      setPlaying(undefined);
      setAdded(sp.name);
      setName('');
      setSample(undefined);
      setEnrolled(undefined);
      sampleMsg('cancel');
    } catch (e) {
      setError(toAppError(e));
    }
  };

  const rec = tab?.sample;
  const recording = rec?.state === 'recording';
  const canSample = !!tab && tab.phase !== 'none' && tab.phase !== 'disabled';
  return (
    <section class="panel" data-testid="voice-enroll">
      <h2>登记说话人</h2>
      <p class="muted small">
        要一段 {VOICE_SWAP.enroll.targetSec} 秒左右、<strong>只有这个人在说话</strong>的声音（没有别人插话，背景音乐越少越好）。样本只用来算声纹，算完就丢，不保存。
      </p>
      <div class="row wrap">
        {recording ? (
          <>
            <button class="btn on" data-testid="voice-sample-stop" disabled={(rec?.sec ?? 0) < VOICE_SWAP.enroll.minSec} title={`至少 ${VOICE_SWAP.enroll.minSec} 秒`} onClick={() => sampleMsg('stop')}>
              够了，用这段
            </button>
            <button class="btn small" onClick={() => sampleMsg('cancel')}>
              取消
            </button>
            <span class="small" data-testid="voice-sample-progress">
              已采 {(rec?.sec ?? 0).toFixed(0)} / {rec?.targetSec ?? VOICE_SWAP.enroll.targetSec} 秒（视频暂停时不计）
            </span>
          </>
        ) : (
          <>
            <button
              class="btn"
              data-testid="voice-sample-start"
              disabled={!ready || !canSample || !!busy || full}
              title={!enabled ? '换声已关闭（在下面的设置里打开）' : !ready ? '伴随服务还没就绪' : !canSample ? '当前标签页没有正在看的视频' : '让视频放到这个人说话的地方，再点'}
              onClick={() => sampleMsg('start')}
            >
              从当前视频采样
            </button>
            <label class="btn small" title="一段只有这个人说话的录音（m4a / mp3 / wav），只在本机读">
              选一段录音文件
              <input
                type="file"
                accept="audio/*,video/mp4"
                hidden
                data-testid="voice-file"
                disabled={!ready || !!busy || full}
                onChange={(e) => {
                  const f = e.currentTarget.files?.[0];
                  e.currentTarget.value = '';
                  void pickFile(f);
                }}
              />
            </label>
          </>
        )}
      </div>
      {full && <p class="xhs-warn small">黑名单已经有 {VOICE_SWAP.maxSpeakers} 个人：先移除一个不用的。</p>}
      {rec?.state === 'error' && (
        <p class="xhs-warn small" data-testid="voice-sample-error">
          {rec.message}
        </p>
      )}
      {rec?.state === 'done' && !sample && !busy && (
        <p class="xhs-warn small" data-testid="voice-sample-lost">
          这段采样采好了，但当时侧边栏没开在这个标签页的「换声」页上，没收到（样本不保存，所以找不回来）：再采一次，采的时候别切走。
        </p>
      )}
      {busy && (
        <p class="muted small" data-testid="voice-busy">
          {busy}
        </p>
      )}
      {sample && enrolled && (
        <div class="stack" data-testid="voice-enrolled">
          <p class="small">
            样本（{sample.from}，{sample.sec.toFixed(0)} 秒）：有效说话 {(enrolled.speechSec ?? sample.sec).toFixed(0)} 秒
            {enrolled.selfMin !== undefined && (
              <>
                ，一致性 <span data-testid="voice-self">{enrolled.selfMin.toFixed(2)}</span>
                {enrolled.selfMin < VOICE_SWAP.enrollWarnBelow ? (
                  <span class="xhs-warn">——偏低：样本里可能混了别人或音乐，认人会不准。建议换一段只有这个人说话的再采。</span>
                ) : (
                  '（够用）'
                )}
              </>
            )}
          </p>
          <div class="field-row">
            <label class="field">
              <span>名字</span>
              <input type="text" data-testid="voice-name" maxLength={VOICE_SWAP.maxNameLength} placeholder="例如：梁文道" value={name} onInput={(e) => setName(e.currentTarget.value)} />
            </label>
            <label class="field">
              <span>替换成</span>
              <select data-testid="voice-voice" value={chosen} onChange={(e) => setVoice(e.currentTarget.value)}>
                {voices.map((v) => (
                  <option value={v.id} key={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div class="row wrap">
            <button class="btn small" data-testid="voice-listen-sample" onClick={() => void listen('sample')}>
              {playing === 'sample' ? '■ 停' : '▶ 听原样本'}
            </button>
            <button class="btn small" data-testid="voice-preview" disabled={!!busy || !ready} onClick={() => void listen('voice')}>
              {playing === 'voice' ? '■ 停' : '▶ 试听替换音'}
            </button>
            <button class="btn primary" data-testid="voice-add" disabled={!name.trim() || !chosen || !!busy} onClick={() => void add()}>
              加入黑名单
            </button>
          </div>
          <p class="muted small">替换音都是合成音色：换声模型自带的，或由自带音色按固定算法变出来的（"中文男声"是自带的"中文"音色降调得来的）——不是任何真人的声音，也不能用录音另造一个。说的内容、语速、停顿照原样。</p>
        </div>
      )}
      {added && (
        <p class="small" data-testid="voice-added">
          ✓ 已把「{added}」加入黑名单。打开有 TA 的视频，在上面点"开启换声"。
        </p>
      )}
      {error && <ErrorBox error={error} onClose={() => setError(undefined)} />}
    </section>
  );
}

function SettingsPanel({ value }: { value: VoiceSwapSettings }) {
  const set = (patch: Partial<VoiceSwapSettings>) =>
    void stores.settings.update(appCtx().kv, appCtx().locker, (s) => ({ ...s, voiceSwap: sanitizeVoiceSwapSettings({ ...s.voiceSwap, ...patch }) }));
  const { minSec, maxSec, stepSec } = VOICE_SWAP.delay;
  const delays: number[] = [];
  for (let d = minSec; d <= maxSec + 1e-9; d += stepSec) delays.push(Math.round(d * 10) / 10);
  return (
    <details class="panel" data-testid="voice-settings">
      <summary>设置</summary>
      <label class="inline">
        <input type="checkbox" checked={value.enabled} data-testid="voice-enabled" onChange={(e) => set({ enabled: e.currentTarget.checked })} />
        启用换声（关掉后任何页面都不换，也不向伴随服务发声音）
      </label>
      <label class="field">
        <span>延后多少秒（画面和声音一起）</span>
        <select data-testid="voice-delay" value={String(value.delaySec)} onChange={(e) => set({ delaySec: Number(e.currentTarget.value) })}>
          {delays.map((d) => (
            <option value={String(d)} key={d}>
              {d} 秒{d === VOICE_SWAP.delay.defaultSec ? '（默认）' : ''}
            </option>
          ))}
        </select>
      </label>
      <p class="muted small">这几秒是留给认人和换声的时间。电脑慢、"来不及换"的块多，就调大；显卡好可以调小。</p>
      <label class="field">
        <span>认人的严格程度</span>
        <select data-testid="voice-sensitivity" value={value.sensitivity} onChange={(e) => set({ sensitivity: e.currentTarget.value as VoiceSensitivity })}>
          {(Object.keys(VOICE_SENSITIVITY_LABELS) as VoiceSensitivity[]).map((k) => (
            <option value={k} key={k}>
              {VOICE_SENSITIVITY_LABELS[k]}
            </option>
          ))}
        </select>
      </label>
      <p class="muted small">拿不准的一律放原声。别人被换了就调严格；黑名单里的人常漏掉就调宽松（上面"最近一块"的相似度可以参考）。</p>
      <label class="field">
        <span>延后画面的清晰度上限</span>
        <select data-testid="voice-frame-height" value={String(value.frameHeight)} onChange={(e) => set({ frameHeight: Number(e.currentTarget.value) })}>
          {VOICE_SWAP.frame.heights.map((h) => (
            <option value={String(h)} key={h}>
              {h}p
            </option>
          ))}
        </select>
      </label>
      <p class="muted small">延后的那几秒画面存在显存 / 内存里：720p 约占 0.5 GB，1080p 时帧率会降到一半左右。</p>
      <label class="inline">
        <input type="checkbox" checked={value.badge} data-testid="voice-badge" onChange={(e) => set({ badge: e.currentTarget.checked })} />
        换声时在画面左上角写"换声中"（是谁在侧边栏里看：画面在网页里，不往上写名字）
      </label>
    </details>
  );
}

export function VoiceSwapView() {
  // Firefox 版没有换声（没有那个页面脚本，网络出口里也没有本机地址）：只说明，不去问伴随服务、不去问标签页
  if (IS_FIREFOX) {
    return (
      <div class="stack" data-testid="voice-swap-view">
        <Notice kind="info">{VOICE_SWAP_FIREFOX_NOTE}</Notice>
      </div>
    );
  }
  return <VoiceSwapPanel />;
}

function VoiceSwapPanel() {
  const settings = useStore(stores.settings);
  const state = useStore(stores.voiceSwap);
  const { health, refresh } = useCompanion();
  const { tabId, state: tab, refresh: refreshTab } = useActiveTabState<VoiceTabState>(VOICE_SWAP_MSG.getState, VOICE_SWAP_MSG.state, 1000);
  if (!settings || !state) return null;
  return (
    <div class="stack" data-testid="voice-swap-view">
      <p class="muted small">
        把你不想听的说话人的声音换成一个合成音色：内容和语速不变，别人的声音不动。认人和换声都在这台电脑上做（伴随服务），声音不发往任何云端；开着时画面和声音一起延后几秒。
      </p>
      <CompanionStatus health={health} onRetry={refresh} />
      <TabPanel tab={tab} tabId={tabId} health={health} speakers={state.speakers} onChanged={refreshTab} />
      <section class="panel" data-testid="voice-blacklist">
        <h2>黑名单</h2>
        <SpeakerList speakers={state.speakers} health={health} />
        <p class="muted small">这里只存每个人的名字、替换音和两组数字（认人用的声纹、换声用的音色特征），没有录音。随"导出全部数据""清空"一起处理。</p>
      </section>
      <Enroll tab={tab} tabId={tabId} health={health} full={state.speakers.length >= VOICE_SWAP.maxSpeakers} enabled={settings.voiceSwap.enabled} />
      <SettingsPanel value={settings.voiceSwap} />
      <p class="muted small">
        不同时用：开着中文配音的视频不能换声。录"片段"时录下的是原声（没换过的）。{VOICE_KEEP_LABELS.late}的块多时，把延后调大。
      </p>
    </div>
  );
}
