// 设置页：LLM Key、YouTube 授权、配额与找片偏好、语音、学习开关、自动字幕、数据导出与清空。

import { requestedOrigins } from '../shared/host-access';
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { BROWSER_SPEECH_LANGS, DEFAULT_SETTINGS, DRIVE_APPDATA_SCOPE, GOOGLE_OAUTH, GOOGLE_OAUTH_SCOPE, LLM_TASKS, MULTI_CC, MULTI_CC_LANGS, SUBTITLE_LANGS, WEB_SEARCH_USD_PER_CALL, XHS, XYZ_FOLLOW, X_CONTEXT, X_SLANG, type BrowserSpeechLang, type LlmTask, type LlmTier, type SubtitleLang } from '../../config/defaults';
import { ORIGINAL } from '../../core/multi-captions';
import { asrPrice, formatUsd, hourlyEstimateUsd, llmPrice, localPreparePairs } from '../../core/subtitles';
import { estimateXyzUsd } from '../../core/xyz';
import { xyzPolishModel } from '../../services/xyz-service';
import { subtitleTranslationModel } from '../../services/subtitle-service';
import { browserSpeechEnv, detectLocal, installLocal, type LocalAvailability } from '../../services/speech';
import { ENDPOINTS, SUNO_IMAGE_ORIGINS, X_MEDIA_ORIGINS } from '../../config/endpoints';
import { BROWSER_NAME, IS_FIREFOX, SHORTCUTS_PAGE, SPEECH_PLATFORM } from '../../platform';
import { authProblem, clearSecretFailure, oauthClientId, oauthRedirectUrl, type AuthStatus } from '../../services/auth';
import { attemptView } from '../../services/auth-service';
import { clearAll, exportAll } from '../../services/data-service';
import type { AppError } from '../../services/errors';
import { isAnthropicWorkspaceId } from '../../services/llm';
import { hasDedicatedModel, listedTasks, llmBudgetOutlook, pingLlm, taskHoldUsd, taskModel, taskMonthlyUsd, taskTier, taskTypicalUsd, worstCaseResearchUsd } from '../../services/llm-factory';
import { mutedDaysLeft, reminderActions } from '../../services/reminder-service';
import { reclassifyRecords } from '../../services/watch-service';
import { stores, type Secrets, type Settings } from '../../services/repo';
import { clearXAuthors } from '../../services/x-author-service';
import type { LlmProvider } from '../../services/llm';
import { appCtx, asAppError, requestYouTubeConnect, useLlmSpend, useQuota, useStore } from '../shared/app';
import { AuthAttemptNote, ErrorBox, Notice, QuotaMeter } from '../shared/components';
import { HostAccessBanner } from '../shared/host-access';
import { CloudSync } from './CloudSync';
import { OptionsPage, Section } from './OptionsPage';
import { XContextDiag } from './XContextDiag';
import { XHoverTranslate } from './XHoverTranslate';

function NumField({ label, value, min, max, step = 1, onChange, hint }: { label: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void; hint?: string }) {
  return (
    <label class="field">
      <span>{label}</span>
      <input
        class="input num"
        type="number"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => {
          const v = Number(e.currentTarget.value);
          if (Number.isFinite(v) && v >= min && v <= max) onChange(v);
        }}
      />
      {hint && <span class="muted small">{hint}</span>}
    </label>
  );
}

function KeyField({ label, saved, onSave, onClear, testid, placeholder = '粘贴 API Key' }: { label: string; saved: boolean; onSave: (v: string) => void; onClear: () => void; testid: string; placeholder?: string }) {
  const [draft, setDraft] = useState('');
  return (
    <div class="field">
      <span>{label}</span>
      <div class="row">
        <input
          class="input"
          type="password"
          autocomplete="off"
          data-testid={testid}
          placeholder={saved ? '已保存（出于安全不回显）' : placeholder}
          value={draft}
          onInput={(e) => setDraft(e.currentTarget.value)}
        />
        <button
          class="btn"
          disabled={!draft.trim()}
          onClick={() => {
            onSave(draft.trim());
            setDraft('');
          }}
        >
          保存
        </button>
        {saved && (
          <button class="btn link" onClick={onClear}>
            删除
          </button>
        )}
      </div>
    </div>
  );
}

/** 工作区 ID 不是密钥，保存后照常显示；只有 Key 没绑定工作区时才需要。 */
function WorkspaceField({ saved, onSave, onClear }: { saved?: string; onSave: (v: string) => void; onClear: () => void }) {
  const [draft, setDraft] = useState('');
  const value = draft.trim();
  const invalid = !!value && !isAnthropicWorkspaceId(value);
  return (
    <div class="field">
      <span>Anthropic 工作区 ID（可选）</span>
      <div class="row">
        <input
          class="input"
          autocomplete="off"
          data-testid="anthropic-workspace"
          placeholder={saved ?? 'wrkspc_…'}
          value={draft}
          onInput={(e) => setDraft(e.currentTarget.value)}
        />
        <button
          class="btn"
          disabled={!value || invalid}
          onClick={() => {
            onSave(value);
            setDraft('');
          }}
        >
          保存
        </button>
        {saved && (
          <button class="btn link" onClick={onClear}>
            删除
          </button>
        )}
      </div>
      {invalid && <span class="warn-text small">应以 wrkspc_ 开头，从 Anthropic Console → Settings → Workspaces 的 ID 列整段复制</span>}
      <span class="muted small">
        {saved ? <>已保存：<code>{saved}</code>。</> : null}
        只有报错"Key 没有绑定工作区"时才需要填写；限定到某个工作区的 Key 留空即可。只随请求头发往 {new URL(ENDPOINTS.anthropic).host}。
      </span>
    </div>
  );
}

/** Google OAuth 客户端的形如 xxxx.apps.googleusercontent.com 的 Client ID（与构建脚本的校验一致） */
const CLIENT_ID_RE = /^[\w.-]+\.apps\.googleusercontent\.com$/;

/**
 * 构建时没注入 Client ID 的安装包（例如别处打好的 Firefox 安装包）：在这里填（DECISIONS §69）。
 * Client ID 不是机密，保存后照常显示；和 Client Secret 一起只存本机、不进导出。
 */
function ClientIdField({ saved, onSave, onClear }: { saved?: string; onSave: (v: string) => void; onClear: () => void }) {
  const [draft, setDraft] = useState('');
  const value = draft.trim();
  const invalid = !!value && !CLIENT_ID_RE.test(value);
  return (
    <div class="field">
      <span>OAuth Client ID</span>
      <div class="row">
        <input class="input" autocomplete="off" data-testid="google-client-id" placeholder={saved ?? 'xxxx.apps.googleusercontent.com'} value={draft} onInput={(e) => setDraft(e.currentTarget.value)} />
        <button
          class="btn"
          disabled={!value || invalid}
          onClick={() => {
            onSave(value);
            setDraft('');
          }}
        >
          保存
        </button>
        {saved && (
          <button class="btn link" onClick={onClear}>
            删除
          </button>
        )}
      </div>
      {invalid && <span class="warn-text small">应形如 xxxx.apps.googleusercontent.com：从 Google Cloud 里那个"Web 应用"客户端的页面整段复制</span>}
      <span class="muted small">这个安装包构建时没有带上 Client ID，在这里填同一个客户端的 Client ID 即可（不是机密，只存本机）。</span>
    </div>
  );
}

function App() {
  const ctx = appCtx();
  const settings = useStore(stores.settings);
  const secrets = useStore(stores.secrets);
  const reminder = useStore(stores.reminderState);
  const cloud = useStore(stores.cloudSync);
  const ytAuth = useStore(stores.youtubeAuth);
  const authAttempt = useStore(stores.authAttempt);
  const quota = useQuota();
  const [auth, setAuth] = useState<AuthStatus>();
  const [error, setError] = useState<AppError>();
  const [ok, setOk] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [clearStep, setClearStep] = useState(0);
  const [clearText, setClearText] = useState('');

  const refreshAuth = () => void ctx.auth.status().then(setAuth);
  useEffect(refreshAuth, [ytAuth, secrets?.googleClientId]);

  if (!settings || !secrets) return null;

  const updateSettings = (fn: (s: Settings) => Settings) => void stores.settings.update(ctx.kv, ctx.locker, fn);
  /**
   * 改设置里的一节。事件处理函数里一律用它：参数在调用时就算好。
   * 不要在 updateSettings 的回调里读 e.currentTarget：回调要等拿到锁才运行，那时事件已经派发完，currentTarget 是 null，
   * 设置存不上，错误还被 void 吞掉，界面上什么也看不出来（DECISIONS §45）。
   */
  const updateSection = <K extends keyof Settings>(key: K, patch: Partial<Settings[K]>) => updateSettings((s) => ({ ...s, [key]: { ...s[key], ...patch } }));
  /** 模型名：清空时回到默认模型 */
  const updateModel = (provider: LlmProvider, raw: string) => {
    const model = raw.trim() || DEFAULT_SETTINGS.llm.models[provider];
    updateSettings((s) => ({ ...s, llm: { ...s.llm, models: { ...s.llm.models, [provider]: model } } }));
  };
  const updateTracking = (patch: Partial<Settings['tracking']>) =>
    void stores.settings
      .update(ctx.kv, ctx.locker, (s) => ({ ...s, tracking: { ...s.tracking, ...patch } }))
      .then(() => reclassifyRecords(ctx));
  const updateSecrets = (patch: Partial<Secrets>) =>
    void stores.secrets.update(ctx.kv, ctx.locker, (s) => {
      const next = { ...s, ...patch };
      for (const k of Object.keys(next) as (keyof Secrets)[]) if (!next[k]) delete next[k];
      return next;
    });

  const act = async (fn: () => Promise<string | void>) => {
    setBusy(true);
    setError(undefined);
    setOk(undefined);
    try {
      const msg = await fn();
      if (msg) setOk(msg);
    } catch (e) {
      setError(await asAppError(e));
    } finally {
      setBusy(false);
      refreshAuth();
    }
  };

  const extId = chrome.runtime.id;
  const builtInClientId = oauthClientId();
  const clientId = builtInClientId ?? secrets.googleClientId;
  const redirectUrl = oauthRedirectUrl();
  const hhmm = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const day = (t: number) => new Date(t).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  /** 旧版（隐式授权）记录：没有刷新令牌，过期后不能自动续期 */
  const legacy = !!ytAuth && !ytAuth.refreshToken;
  const authText =
    auth === 'not_configured'
      ? '未配置 OAuth 客户端'
      : auth === 'expired'
        ? `需要你处理一次：${authProblem(ytAuth) ?? '自动续期没有成功'}`
        : auth === 'connected'
          ? legacy
            ? `已连接（旧版授权：访问令牌${ytAuth?.expiresAt ? ` ${hhmm(ytAuth.expiresAt)} ` : ''}过期后不能自动续期。填好下面的 Client Secret 后点"重新授权"一次，之后会一直自动续期）`
            : `已连接，自动续期已开启（${ytAuth?.expiresAt && ytAuth.expiresAt > Date.now() ? `当前访问令牌有效至 ${hhmm(ytAuth.expiresAt)}，` : ''}过期后在后台用刷新令牌换新的，不弹窗）`
          : '未连接';
  /** 刷新令牌什么时候会被 Google 作废（给了期限就照实说；没给就说明"测试"状态的 7 天规定） */
  const refreshNote =
    auth === 'connected' && ytAuth?.refreshToken
      ? ytAuth.refreshExpiresAt
        ? `刷新令牌获得于 ${day(ytAuth.refreshIssuedAt ?? ytAuth.connectedAt)}，Google 规定它在 ${day(ytAuth.refreshExpiresAt)} 失效，届时需要重新授权一次。`
        : `刷新令牌获得于 ${day(ytAuth.refreshIssuedAt ?? ytAuth.connectedAt)}。若 Google Cloud 里的应用仍是"测试"状态，Google 会在 ${GOOGLE_OAUTH.testingRefreshTtlDays} 天后（约 ${day((ytAuth.refreshIssuedAt ?? ytAuth.connectedAt) + GOOGLE_OAUTH.testingRefreshTtlDays * 86_400_000)}）让它失效，届时需要重新授权一次；把应用发布为"正式版"可去掉这个期限（见 README）。`
      : undefined;
  const provider = settings.llm.provider;

  return (
    <OptionsPage>
      <header class="top">
        <div class="brand">
          <img src="icons/icon-32.png" alt="" width={20} height={20} /> TubeMuse 设置
        </div>
        <QuotaMeter snap={quota} />
      </header>
      <HostAccessBanner />
      {error && <ErrorBox error={error} onClose={() => setError(undefined)} />}
      {ok && (
        <Notice kind="ok" onClose={() => setOk(undefined)}>
          {ok}
        </Notice>
      )}

      <Section title="1. 大模型（LLM）" id="llm">
        <p class="muted small">用于理解口令、归纳兴趣簇、写总结、整理热点、给邮件打分。Key 只保存在本机浏览器，只随请求发往对应服务（{new URL(ENDPOINTS.anthropic).host} / {new URL(ENDPOINTS.openai).host}）。</p>
        <div class="field">
          <span>当前使用</span>
          <div class="row">
            {(['anthropic', 'openai'] as const).map((p) => (
              <label class="inline">
                <input type="radio" name="provider" checked={provider === p} onChange={() => updateSettings((s) => ({ ...s, llm: { ...s.llm, provider: p } }))} />
                {p === 'anthropic' ? 'Anthropic' : 'OpenAI'}
              </label>
            ))}
          </div>
        </div>
        <KeyField label="Anthropic API Key" testid="anthropic-key" saved={!!secrets.anthropicApiKey} onSave={(v) => updateSecrets({ anthropicApiKey: v })} onClear={() => updateSecrets({ anthropicApiKey: '' })} />
        <WorkspaceField saved={secrets.anthropicWorkspaceId} onSave={(v) => updateSecrets({ anthropicWorkspaceId: v })} onClear={() => updateSecrets({ anthropicWorkspaceId: '' })} />
        <label class="field">
          <span>Anthropic 模型名</span>
          <input
            class="input"
            value={settings.llm.models.anthropic}
            data-testid="model-anthropic"
            onChange={(e) => updateModel('anthropic', e.currentTarget.value)}
          />
        </label>
        <KeyField label="OpenAI API Key" testid="openai-key" saved={!!secrets.openaiApiKey} onSave={(v) => updateSecrets({ openaiApiKey: v })} onClear={() => updateSecrets({ openaiApiKey: '' })} />
        <label class="field">
          <span>OpenAI 模型名</span>
          <input
            class="input"
            value={settings.llm.models.openai}
            data-testid="model-openai"
            onChange={(e) => updateModel('openai', e.currentTarget.value)}
          />
        </label>
        <LlmCostSection settings={settings} update={updateSettings} />
        <button class="btn" disabled={busy} onClick={() => act(() => pingLlm(ctx))}>
          测试连接（会产生一次极小的真实调用）
        </button>
      </Section>

      <Section title="2. YouTube 账号（只读授权）" id="youtube">
        <dl class="kv">
          <dt>扩展 ID</dt>
          <dd>
            <code data-testid="extension-id">{extId}</code>
          </dd>
          <dt>授权回跳地址</dt>
          <dd>
            <code data-testid="redirect-url">{redirectUrl}</code>
          </dd>
          <dt>OAuth Client ID</dt>
          <dd data-testid="client-id">
            {clientId ? <code>{clientId}</code> : <span class="warn-text">未配置（见 README「Google Cloud 配置」；可以填在下面）</span>}
            {!builtInClientId && clientId && <span class="muted small">（在本页填写）</span>}
          </dd>
          <dt>申请的权限</dt>
          <dd>
            <code>{GOOGLE_OAUTH_SCOPE}</code>（只读：订阅、喜欢的视频、搜索）
            {cloud?.enabled && (
              <div data-testid="scope-drive">
                <code>{DRIVE_APPDATA_SCOPE}</code>（你开了跨浏览器同步：只够读写 TubeMuse 自己的应用数据文件夹）
              </div>
            )}
          </dd>
          <dt>状态</dt>
          <dd data-testid="auth-status">
            {authText}
            {refreshNote && (
              <div class="muted small" data-testid="refresh-note">
                {refreshNote}
              </div>
            )}
          </dd>
        </dl>
        {!builtInClientId && <ClientIdField saved={secrets.googleClientId} onSave={(v) => updateSecrets({ googleClientId: v })} onClear={() => updateSecrets({ googleClientId: '' })} />}
        <KeyField
          label="OAuth Client Secret"
          testid="google-client-secret"
          placeholder="粘贴 Client Secret（多以 GOCSPX- 开头）"
          saved={!!secrets.googleClientSecret}
          onSave={(v) => void stores.secrets.update(ctx.kv, ctx.locker, (s) => ({ ...s, googleClientSecret: v })).then(() => clearSecretFailure(ctx.kv, ctx.locker))}
          onClear={() => updateSecrets({ googleClientSecret: '' })}
        />
        <p class="muted small">
          在 Google Cloud 创建"Web 应用"类型的 OAuth 客户端，"已获授权的重定向 URI"填上面的回跳地址（整段复制，含结尾的 /）；创建时把 Client Secret 复制到上面（Google 只显示这一次，丢了就在该客户端页面点"Add secret"新建一个）。点"连接 YouTube"会弹出 Google 登录窗口，在窗口里登录你加进测试用户的 Google 账号即可，不需要登录浏览器本身。
          授权一次后拿到刷新令牌：访问令牌每小时过期，后台自动换新，不弹窗，扩展重新加载、浏览器重启后照样有效。Client Secret 与刷新令牌只存在本机，只随请求体发往 {new URL(ENDPOINTS.googleOAuthToken).host}。
        </p>
        <AuthAttemptNote attempt={authAttempt} hideFailure={!!error} />
        <div class="row">
          <button
            class="btn primary"
            disabled={busy || auth === 'not_configured' || attemptView(authAttempt, Date.now()).state === 'pending'}
            onClick={() => act(async () => (await requestYouTubeConnect(), 'YouTube 已连接'))}
          >
            {auth === 'expired' || (auth === 'connected' && legacy) ? '重新授权' : '连接 YouTube'}
          </button>
          {(auth === 'connected' || auth === 'expired') && (
            <button
              class="btn"
              disabled={busy}
              onClick={() =>
                act(async () =>
                  (await ctx.auth.disconnect()).revoked ? '已断开，并已向 Google 吊销授权' : '已断开（本地令牌已删除）。如需彻底撤销，到 Google 账号「第三方应用和服务」里移除 TubeMuse',
                )
              }
            >
              断开
            </button>
          )}
        </div>
        {cloud?.enabled && (auth === 'connected' || auth === 'expired') && (
          <p class="muted small" data-testid="disconnect-note">
            跨浏览器同步用的是同一份授权。"断开"会向 Google 吊销，另一个浏览器里的授权也一起失效，两边都要重新授权才能接着同步；只想停掉同步，用「26. 跨浏览器同步」里的"断开同步"。
          </p>
        )}
      </Section>

      <Section title="3. 配额与找片" id="quota">
        <p class="muted small">
          YouTube 自 2026-06-01 起分桶计配额：search.list 单独计"次数"（默认每天 100 次），其他接口共用 units（默认每天 10,000）。都在美国太平洋时间零点重置。下面的上限请与你 GCP 项目「配额」页面的实际值保持一致。
        </p>
        <div class="grid">
          <NumField label="search 每日次数上限" value={settings.quota.searchDailyCalls} min={1} max={100000} onChange={(v) => updateSettings((s) => ({ ...s, quota: { ...s.quota, searchDailyCalls: v } }))} />
          <NumField label="其他接口每日 units 上限" value={settings.quota.generalDailyUnits} min={1} max={10000000} onChange={(v) => updateSettings((s) => ({ ...s, quota: { ...s.quota, generalDailyUnits: v } }))} />
          <NumField label="单次口令最多 search 次数" value={settings.quota.searchCallsPerQuery} min={1} max={10} onChange={(v) => updateSettings((s) => ({ ...s, quota: { ...s.quota, searchCallsPerQuery: v } }))} />
          <NumField label="单次口令最多 units" value={settings.quota.generalUnitsPerQuery} min={2} max={1000} onChange={(v) => updateSettings((s) => ({ ...s, quota: { ...s.quota, generalUnitsPerQuery: v } }))} />
          <NumField label="提示阈值（已用比例）" value={settings.quota.warnRatio} min={0.1} max={1} step={0.05} onChange={(v) => updateSettings((s) => ({ ...s, quota: { ...s.quota, warnRatio: v } }))} />
          <NumField label="结果缓存（分钟）" value={settings.search.cacheTtlMinutes} min={0} max={1440} onChange={(v) => updateSettings((s) => ({ ...s, search: { ...s.search, cacheTtlMinutes: v } }))} />
          <NumField label="默认显示条数" value={settings.search.defaultResults} min={1} max={50} onChange={(v) => updateSettings((s) => ({ ...s, search: { ...s.search, defaultResults: v } }))} />
          <NumField label="展开后条数" value={settings.search.expandedResults} min={1} max={50} onChange={(v) => updateSettings((s) => ({ ...s, search: { ...s.search, expandedResults: v } }))} />
          <label class="field">
            <span>默认地区（可空）</span>
            <input
              class="input"
              maxLength={2}
              placeholder="如 US、JP；空 = 不限定"
              value={settings.search.regionCode}
              onChange={(e) => {
                const v = e.currentTarget.value.trim().toUpperCase();
                if (!v || /^[A-Z]{2}$/.test(v)) updateSettings((s) => ({ ...s, search: { ...s.search, regionCode: v } }));
              }}
            />
          </label>
          <NumField label="同步「喜欢的视频」条数" value={settings.profile.likedVideosMax} min={50} max={1000} step={50} hint="官方最多返回最近 1000 条" onChange={(v) => updateSettings((s) => ({ ...s, profile: { ...s.profile, likedVideosMax: v } }))} />
        </div>
      </Section>

      <Section title="4. 语音" id="voice">
        <label class="field">
          <span>默认识别语言</span>
          <select class="input" data-testid="voice-lang" value={settings.voice.lang} onChange={(e) => updateSection('voice', { lang: e.currentTarget.value as Settings['voice']['lang'] })}>
            <option value="zh-CN">中文（zh-CN）</option>
            <option value="en-US">English（en-US）</option>
          </select>
        </label>
        {SPEECH_PLATFORM.hasCloud ? (
          <label class="inline">
            <input type="checkbox" checked={settings.voice.preferLocal} onChange={(e) => updateSection('voice', { preferLocal: e.currentTarget.checked })} />
            优先本地识别（浏览器支持且已下载语音包时，音频不离开本机；否则使用浏览器的云端语音服务，侧边栏会明示）
          </label>
        ) : (
          <>
            <p class="muted small" data-testid="voice-local-only">
              {BROWSER_NAME} 的语音识别只在本机进行（用 {SPEECH_PLATFORM.packSource} 的语音模型，音频不离开这台电脑），没有云端识别：这个语言的本机模型下载好之前，语音输入用不了，可以打字。
            </p>
            <LocalSpeechPack lang={settings.voice.lang} />
          </>
        )}
        <p class="muted small">
          侧边栏无法直接弹出麦克风授权框。第一次使用语音前，请
          <button class="btn link small" onClick={() => void chrome.tabs.create({ url: chrome.runtime.getURL('mic-permission.html') })}>
            打开麦克风授权页
          </button>
          授权一次。
        </p>
      </Section>

      <Section title="5. 评分学习" id="learning">
        <label class="inline">
          <input type="checkbox" checked={settings.learning.autoAdjustRanking} onChange={(e) => updateSection('learning', { autoAdjustRanking: e.currentTarget.checked })} />
          根据评分自动调整排序参数（频道偏好、因子权重、兴趣簇权重）
        </label>
        <label class="inline">
          <input type="checkbox" checked={settings.learning.useUnderstandingCorrections} onChange={(e) => updateSection('learning', { useUnderstandingCorrections: e.currentTarget.checked })} />
          解析口令时参考我记下的"理解纠正"
        </label>
      </Section>

      <Section title="6. 观看追踪" id="tracking">
        <label class="inline">
          <input
            type="checkbox"
            data-testid="tracking-enabled"
            checked={settings.tracking.enabled}
            onChange={(e) => updateSection('tracking', { enabled: e.currentTarget.checked })}
          />
          记录我在 YouTube 上真正看了什么（只在 youtube.com 读取播放器状态；暂停、广告、拖动进度条不计；后台标签页的播放计入并标为"后台收听"）
        </label>
        <div class="grid">
          <NumField
            label="瞥一眼：完成率低于（%）"
            value={Math.round(settings.tracking.glanceCompletion * 100)}
            min={0}
            max={100}
            onChange={(v) => updateTracking({ glanceCompletion: v / 100 })}
          />
          <NumField label="瞥一眼：有效观看少于（秒）" value={settings.tracking.glanceSeconds} min={0} max={600} onChange={(v) => updateTracking({ glanceSeconds: v })} />
          <NumField
            label="看完：完成率至少（%）"
            value={Math.round(settings.tracking.completeCompletion * 100)}
            min={1}
            max={100}
            onChange={(v) => updateTracking({ completeCompletion: v / 100 })}
          />
        </div>
        <p class="muted small">改了阈值后，已有记录会按新阈值重新判定。</p>
      </Section>

      <Section title="7. 每日总结与每周自省" id="summary">
        <label class="inline">
          <input type="checkbox" checked={settings.summary.enabled} onChange={(e) => updateSection('summary', { enabled: e.currentTarget.checked })} />
          每天自动生成学习总结（今日学了什么 / 值得回看 / 只是路过 / 与近期目标的关联）
        </label>
        <label class="field">
          <span>生成时间（本地时间）</span>
          <input
            class="input num"
            type="time"
            value={settings.summary.time}
            onChange={(e) => {
              const v = e.currentTarget.value;
              if (/^\d{2}:\d{2}$/.test(v)) updateSettings((s) => ({ ...s, summary: { ...s.summary, time: v } }));
            }}
          />
          <span class="muted small">到点时浏览器没开的话，下次打开时补上（最多补 7 天）。</span>
        </label>
        <label class="field">
          <span>近期学习目标（总结会写"与近期目标的关联"）</span>
          <textarea
            class="input"
            rows={3}
            placeholder="例如：这个月把大模型的基本原理补上，能看懂论文里的注意力机制"
            value={settings.summary.goals}
            onChange={(e) => {
              const goals = e.currentTarget.value.slice(0, 500);
              updateSettings((s) => ({ ...s, summary: { ...s.summary, goals } }));
            }}
          />
        </label>
        <label class="inline">
          <input type="checkbox" checked={settings.weekly.enabled} onChange={(e) => updateSection('weekly', { enabled: e.currentTarget.checked })} />
          每周生成自省报告（低分案例的共性 + 本周已自动调整了什么），在每周
          <select
            class="input small"
            value={settings.weekly.weekday}
            onChange={(e) => {
              const weekday = Number(e.currentTarget.value);
              updateSettings((s) => ({ ...s, weekly: { ...s.weekly, weekday } }));
            }}
          >
            {'日一二三四五六'.split('').map((d, i) => (
              <option value={i}>{d}</option>
            ))}
          </select>
          的总结时间
        </label>
      </Section>

      <Section title="8. 导师提醒" id="reminder">
        <label class="inline">
          <input type="checkbox" checked={settings.reminder.enabled} onChange={(e) => updateSection('reminder', { enabled: e.currentTarget.checked })} />
          娱乐过多时在侧边栏顶部轻声提醒（一条可关闭的横幅，附一个具体的学习视频；不弹窗）
        </label>
        <div class="grid">
          <NumField
            label="娱乐占比超过（%）"
            value={Math.round(settings.reminder.entertainmentRatio * 100)}
            min={1}
            max={100}
            onChange={(v) => updateSettings((s) => ({ ...s, reminder: { ...s.reminder, entertainmentRatio: v / 100 } }))}
          />
          <NumField
            label="且学习占比低于（%）"
            value={Math.round(settings.reminder.learningRatio * 100)}
            min={0}
            max={100}
            onChange={(v) => updateSettings((s) => ({ ...s, reminder: { ...s.reminder, learningRatio: v / 100 } }))}
          />
          <NumField label="统计最近几天" value={settings.reminder.windowDays} min={1} max={30} onChange={(v) => updateSettings((s) => ({ ...s, reminder: { ...s.reminder, windowDays: v } }))} />
          <NumField label="两次提醒至少间隔（天）" value={settings.reminder.minGapDays} min={1} max={30} onChange={(v) => updateSettings((s) => ({ ...s, reminder: { ...s.reminder, minGapDays: v } }))} />
          <NumField
            label="观看少于多少分钟不评估"
            value={settings.reminder.minTotalMinutes}
            min={0}
            max={600}
            onChange={(v) => updateSettings((s) => ({ ...s, reminder: { ...s.reminder, minTotalMinutes: v } }))}
          />
        </div>
        {reminder && (reminder.disabled || mutedDaysLeft(reminder, ctx.now()) > 0) && (
          <p class="small">
            {reminder.disabled ? '你选择了"不再提醒"。' : `静音中，还剩 ${mutedDaysLeft(reminder, ctx.now())} 天。`}
            <button class="btn link small" onClick={() => void reminderActions.enable(ctx)}>
              恢复提醒
            </button>
          </p>
        )}
        <p class="muted small">学习/娱乐的判定依据可以在侧边栏"记录"页逐条查看和纠正。</p>
      </Section>

      <Section title="9. X 热点" id="x">
        <p class="muted small">
          用你的兴趣簇关键词检索 X 上最近 24 小时的高互动帖子，整理成每日 5–8 条热点（每条附原文链接，一键转成找片口令）。只读、只用 X 官方 API，永远不会发帖、点赞或关注。
          X 按读到的帖子条数收费（$0.005/条，同一条帖子在同一 UTC 日内重复读取不再收费）。Token 只保存在本机，只随请求发往 <code>{new URL(ENDPOINTS.x).host}</code>。
        </p>
        <label class="inline">
          <input type="checkbox" checked={settings.x.enabled} onChange={(e) => updateSection('x', { enabled: e.currentTarget.checked })} />
          启用 X 热点
        </label>
        <KeyField label="X Bearer Token（App-only）" testid="x-token" saved={!!secrets.xBearerToken} onSave={(v) => updateSecrets({ xBearerToken: v })} onClear={() => updateSecrets({ xBearerToken: '' })} />
        <div class="grid">
          <NumField
            label="每日预算（美元，按 UTC 日）"
            value={settings.x.dailyBudgetUsd}
            min={0.05}
            max={20}
            step={0.05}
            onChange={(v) => updateSettings((s) => ({ ...s, x: { ...s.x, dailyBudgetUsd: v } }))}
          />
          <NumField label="缓存（小时）" value={settings.x.cacheHours} min={1} max={48} onChange={(v) => updateSettings((s) => ({ ...s, x: { ...s.x, cacheHours: v } }))} />
          <NumField label="最多查几个兴趣主题" value={settings.x.maxTopics} min={1} max={8} onChange={(v) => updateSettings((s) => ({ ...s, x: { ...s.x, maxTopics: v } }))} />
          <NumField
            label="每个主题读几条帖子（10–100）"
            value={settings.x.postsPerTopic}
            min={10}
            max={100}
            hint={`一次刷新最多约 ${(settings.x.maxTopics * settings.x.postsPerTopic * 0.005).toFixed(2)}`}
            onChange={(v) => updateSettings((s) => ({ ...s, x: { ...s.x, postsPerTopic: v } }))}
          />
          <NumField label="每次最少几条热点" value={settings.x.minItems} min={1} max={settings.x.maxItems} onChange={(v) => updateSettings((s) => ({ ...s, x: { ...s.x, minItems: v } }))} />
          <NumField label="每次最多几条热点" value={settings.x.maxItems} min={settings.x.minItems} max={12} onChange={(v) => updateSettings((s) => ({ ...s, x: { ...s.x, maxItems: v } }))} />
        </div>
        <label class="inline">
          <input type="checkbox" checked={settings.x.autoRefresh} onChange={(e) => updateSection('x', { autoRefresh: e.currentTarget.checked })} />
          打开侧边栏"发现"页、且缓存已过期时自动刷新（默认关闭。打开后每次打开这一页都可能花钱，最多到每日预算；关着时只在你点"刷新"时读取）
        </label>
        <p class="muted small">建议同时在 X 开发者后台设置花费上限，作为双重保险。达到 TubeMuse 的每日预算时会立即停止调用并提示；X 那边返回余额不足或达到上限时，当天也不再尝试。</p>
      </Section>

      <Section title="10. 新博主发现" id="discovery">
        <label class="inline">
          <input type="checkbox" checked={settings.discovery.enabled} onChange={(e) => updateSection('discovery', { enabled: e.currentTarget.checked })} />
          每周推荐值得关注的新博主（在"每周自省"的同一周期里自动运行一次；只推荐，不订阅）
        </label>
        <div class="grid">
          <NumField label="每周最多推荐几个" value={settings.discovery.maxChannels} min={1} max={5} onChange={(v) => updateSettings((s) => ({ ...s, discovery: { ...s.discovery, maxChannels: v } }))} />
          <NumField
            label="每周最多用几次 search"
            value={settings.discovery.weeklySearchCalls}
            min={1}
            max={8}
            onChange={(v) => updateSettings((s) => ({ ...s, discovery: { ...s.discovery, weeklySearchCalls: v } }))}
          />
        </div>
      </Section>

      <Section title="11. 豆瓣评论" id="douban">
        <p class="muted small">
          侧边栏"豆瓣"页读取你订阅的条目的公开评论 RSS。只向 <code>{new URL(ENDPOINTS.douban).host}</code> 发 GET 请求：不登录、不带你的豆瓣 Cookie、不带来源页；海报直接从豆瓣图片服务器加载，被防盗链拒绝时换成本地生成的封面。
        </p>
        <label class="inline">
          <input type="checkbox" checked={settings.douban.enabled} onChange={(e) => updateSection('douban', { enabled: e.currentTarget.checked })} />
          启用豆瓣评论
        </label>
        <div class="grid">
          <NumField label="缓存（分钟）" value={settings.douban.cacheMinutes} min={5} max={1440} onChange={(v) => updateSettings((s) => ({ ...s, douban: { ...s.douban, cacheMinutes: v } }))} />
        </div>
        <label class="inline">
          <input type="checkbox" checked={settings.douban.autoRefresh} onChange={(e) => updateSection('douban', { autoRefresh: e.currentTarget.checked })} />
          打开"豆瓣"页、且当前条目的缓存已过期时自动读取（关掉后只在你点"刷新"时读取）
        </label>
        <label class="inline">
          <input type="checkbox" checked={settings.douban.followActiveTab} onChange={(e) => updateSection('douban', { followActiveTab: e.currentTarget.checked })} />
          跟随当前标签页：浏览 www.douban.com 上的条目或它的评论 RSS 时，"豆瓣"页自动切到该条目（只读标签页地址，不读页面内容，不会自动订阅）
        </label>
      </Section>

      <SubtitleSection id="subtitles" settings={settings} hasOpenAiKey={!!secrets.openaiApiKey} update={updateSettings} />

      <MultiCaptionSection id="multicc" settings={settings} update={updateSettings} />

      <Section title="14. 片段录制" id="clips">
        <p class="muted small">
          在侧边栏"片段"页（或按 Alt+Shift+R）录下正在看的 YouTube 视频、小红书视频笔记、X 帖子里的视频和直播/回放页（x.com/i/broadcasts/…）里的视频、酷播（www.kubb.tv）播放页里的视频、Instagram 首页信息流里正在播放、开着声音的视频、抖音精选页、搜索结果里点开的视频、B 站（www.bilibili.com）播放器里的视频、优酷（v.youku.com）播放页里的视频、腾讯视频（v.qq.com）播放页里的视频、爱奇艺（www.iqiyi.com）播放页里的视频、芒果TV（www.mgtv.com）播放页里的视频，或得到（www.dedao.cn）网页直播间里正在直播的画面的一段：画面和声音都来自这个视频本身，在本机编码，由浏览器存进下载文件夹。不经过网络，TubeMuse 不保留视频副本，只记文件名、时间段和大小。受版权保护（DRM）的视频浏览器不允许录。录下的片段仅供个人学习，请勿传播。
        </p>
        <label class="inline">
          <input type="checkbox" data-testid="clips-enabled" checked={settings.clips.enabled} onChange={(e) => updateSection('clips', { enabled: e.currentTarget.checked })} />
          启用片段录制
        </label>
        <label class="inline">
          <input type="checkbox" checked={settings.clips.autoSave} onChange={(e) => updateSection('clips', { autoSave: e.currentTarget.checked })} />
          停止后直接保存到下载文件夹（关掉后，停止时先留在内存里，由你点"保存"或"丢弃"）
        </label>
        <label class="inline">
          <input type="checkbox" checked={settings.clips.burnSubtitles} onChange={(e) => updateSection('clips', { burnSubtitles: e.currentTarget.checked })} />
          把字幕烧进画面：录的是播放器里当时显示的字幕（YouTube 原生字幕、TubeMuse 多语字幕或自动字幕），字号跟"12. 自动字幕"的字号倍数；更费电脑。小红书的视频没有单独的字幕层，不适用
        </label>
        <div class="grid">
          <NumField
            label="单段时长上限（分钟）"
            value={settings.clips.maxMinutes}
            min={1}
            max={60}
            hint="保存前片段全部在内存里：1080p 约每分钟 60 MB，720p 约 40 MB"
            onChange={(v) => updateSettings((s) => ({ ...s, clips: { ...s.clips, maxMinutes: v } }))}
          />
        </div>
      </Section>

      <Section title="15. 小红书" id="xhs">
        <p class="muted small">
          在小红书网页版（www.xiaohongshu.com，及其国际域名 www.rednote.com）上：笔记卡片作者那一行显示发布时间，笔记详情的日期旁显示精确到分钟的发布时间；页面上的"收藏"按钮把笔记 / 博主收进 TubeMuse 并打标签，在侧边栏"小红书"页管理。发布时间读自页面里已有的数据（个人主页、笔记详情），没有时由笔记 ID 推算（标"≈"，定时发布的笔记实际发布时间会晚一些）。不向小红书发任何请求，不会在小红书上收藏、点赞或关注；收藏只存在本机（开着跨浏览器同步时，另存一份在你自己的 Google Drive）。
        </p>
        <label class="inline">
          <input type="checkbox" data-testid="xhs-enabled" checked={settings.xhs.enabled} onChange={(e) => updateSection('xhs', { enabled: e.currentTarget.checked })} />
          启用小红书功能（关掉后页面上不再出现 TubeMuse 的时间与按钮，已有收藏保留）
        </label>
        <label class="inline">
          <input type="checkbox" data-testid="xhs-show-time" checked={settings.xhs.showTime} onChange={(e) => updateSection('xhs', { showTime: e.currentTarget.checked })} />
          显示笔记发布时间
        </label>
        <label class="inline">
          <input type="checkbox" data-testid="xhs-show-save" checked={settings.xhs.showSave} onChange={(e) => updateSection('xhs', { showSave: e.currentTarget.checked })} />
          显示"收藏"按钮
        </label>
        <label class="inline">
          <input type="checkbox" data-testid="xhs-record-latest" checked={settings.xhs.recordLatest} onChange={(e) => updateSection('xhs', { recordLatest: e.currentTarget.checked })} />
          收藏的博主：打开 TA 的主页时记下 TA 最新 {XHS.latestShown} 条笔记，列在侧边栏的博主卡片下（只用那一页已有的数据，不另外发请求；关掉后不再记，也不显示）
        </label>
      </Section>

      <Section title="16. 文章" id="email">
        <p class="muted small">
          在侧边栏"文章"页列出 Gmail（mail.google.com）里当前打开的文章汇总邮件中的文章，用大模型给每篇打 0–10 分，并一键收藏、打标签。只有这一页开着时才读邮件，只读打开的这一封；只有点"评估"才把文章的标题、摘要、作者、刊物、站点名、阅读时长和互动数发给你选的大模型（不发邮件主题、发件人、收件人和链接）。大模型没有读正文，分数只是预判。不向 Gmail 发任何请求，不改动邮箱里的任何东西，不用 Gmail API；<span data-testid="email-where">{cloud?.enabled ? '收藏（邮件文章和 Hacker News 条目）存在本机，并随「26. 跨浏览器同步」另存一份在你自己的 Google Drive，摘要不带' : '收藏只存在本机'}</span>。
        </p>
        <p class="muted small" data-testid="hn-about">
          当前标签页是 Hacker News（news.ycombinator.com）的条目列表时（首页、new、show、ask 等），同一页列出这一页的条目：标题、来源域名、点数、评论数、发帖人和时间，都是页面上已经写着的。点"只翻译标题"才把标题发给你选的大模型译成简体中文；点"翻译并评估"才把标题和这些信息发过去打分、写总体结论和精读建议。大模型没有读正文和评论，分数只是预判。不向 Hacker News 发任何请求，不用它的接口，不打开条目，不改动页面；收藏和邮件文章放在一起。
        </p>
        <label class="inline">
          <input
            type="checkbox"
            data-testid="email-enabled"
            checked={settings.email.enabled}
            onChange={(e) => updateSection('email', { enabled: e.currentTarget.checked })}
          />
          启用「文章」（关掉后不再读邮件和 Hacker News 页面，已有收藏保留）
        </label>
      </Section>

      <Section title="17. 数据" id="data">
        <p class="muted small">所有数据只保存在这个浏览器里，除非你开了「26. 跨浏览器同步」（那九类记录另存一份在你自己的 Google Drive）{IS_FIREFOX ? '' : '；另外，悬停翻译的术语表另放一份在浏览器的同步存储里，开着浏览器同步时会带到你别的电脑上（清空时也一并删掉这一份；别的电脑上的 TubeMuse 还留着术语表的话，会再同步回来）'}。导出文件包含全部本地数据（含观看记录、每日总结、周报、X 热点与花费记录、新博主推荐、豆瓣订阅与读到的评论、自动字幕与字幕花费、录过的片段清单、小红书收藏与标签、B 站收藏的视频与标签和查过的发布时间、收藏的文章（邮件、Hacker News）与评分、标题译名、小宇宙的字幕、收藏、收听记录与快照清单、中文配音的视频与文件对应关系、悬停翻译的术语表里你改过的条目），但不含 API Key、X Token 与授权令牌，也不含中文配音的音频文件本身（那是你自己选的本地文件，只存在这个浏览器里；除此之外从不保存任何音频或视频）。清空时一并删除这些配音音频。换浏览器时，小红书、小宇宙、Suno 的收藏可以在侧边栏各自那一页最下面单独导出、在新浏览器里导入（和那边已有的收藏合并去重）；这里导出的文件也能在那三页导入。想让两个浏览器自动一致，用「26. 跨浏览器同步」。</p>
        <div class="row">
          <button
            class="btn"
            onClick={() =>
              act(async () => {
                const file = await exportAll(ctx);
                const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
                const a = document.createElement('a');
                a.href = URL.createObjectURL(blob);
                a.download = `tubemuse-export-${file.exportedAt.slice(0, 10)}.json`;
                a.click();
                setTimeout(() => URL.revokeObjectURL(a.href), 5000);
                return '已导出';
              })
            }
          >
            导出全部数据（JSON）
          </button>
          {clearStep === 0 && (
            <button class="btn danger" onClick={() => setClearStep(1)}>
              清空全部数据…
            </button>
          )}
        </div>
        {clearStep === 1 && (
          <div class="danger-zone">
            <p>
              这会删除本机上 TubeMuse 的全部数据（API Key、画像、兴趣簇、评分、改进记录、缓存、配额计数），并删除 YouTube 访问令牌（令牌仍有效时先向 Google 吊销）。{cloud?.enabled ? '跨浏览器同步会一起关掉：别的浏览器和 Google Drive 里的记录不会被删（以后在这里重新开启同步，它们会回来），但因为授权被吊销，别的浏览器要重新授权一次才能接着同步。' : ''}<strong>无法恢复。</strong>建议先导出。
            </p>
            <label class="field">
              <span>请输入"清空"二字确认</span>
              <input class="input" value={clearText} onInput={(e) => setClearText(e.currentTarget.value)} />
            </label>
            <div class="row">
              <button
                class="btn danger"
                disabled={clearText.trim() !== '清空'}
                onClick={() =>
                  act(async () => {
                    await clearAll(ctx);
                    setClearStep(0);
                    setClearText('');
                    return '已清空全部数据';
                  })
                }
              >
                确认清空
              </button>
              <button
                class="btn"
                onClick={() => {
                  setClearStep(0);
                  setClearText('');
                }}
              >
                取消
              </button>
            </div>
          </div>
        )}
      </Section>

      <Section title="18. 小宇宙" id="xyz">
        <p class="muted small">
          在小宇宙网页版（www.xiaoyuzhoufm.com）的单集页上：中英字幕（叠在页面底部播放器上方）、字幕下载、单集 / 节目收藏、收听记录、音频片段 + 字幕的分享快照，都在侧边栏"小宇宙"页。
          字幕要读这一集的公开音频文件（只读 media.xyzcdn.net 上你打开的那一集，分段读，不保存音频），转写与校对 / 翻译的花费记在"字幕 $"里，与"12. 自动字幕"共用每日预算和转写模型、字幕翻译模型。
          收藏和收听记录只存在本机（开着跨浏览器同步时，另存一份在你自己的 Google Drive），不会在小宇宙上订阅、收藏或评论。
        </p>
        <p class="muted small">
          "小宇宙"页最下面的<b>关注的节目</b>列出名单里每个节目最新的 {XYZ_FOLLOW.episodesShown} 集（标题 + 发布日期），不用先打开小宇宙：内容读自小宇宙的公开节目页（{new URL(ENDPOINTS.xyzWeb).host}/podcast/…），
          每个节目一次请求，只发节目 ID，不带 Cookie、不用你的小宇宙账号；{XYZ_FOLLOW.cacheMinutes} 分钟内读过的不再读。名单在那一页点"管理"增删，存在本机（跨浏览器同步也带上它），和你在小宇宙 App 里的订阅互不相干。
        </p>
        <label class="inline">
          <input type="checkbox" data-testid="xyz-enabled" checked={settings.xyz.enabled} onChange={(e) => updateSection('xyz', { enabled: e.currentTarget.checked })} />
          启用小宇宙功能（关掉后页面上不再出现字幕层、不再记收听，已有收藏、记录和字幕保留）
        </label>
        <div class="grid">
          <label class="field">
            <span>转写方式</span>
            <select class="input" data-testid="xyz-asr" value={settings.xyz.asrEngine} onChange={(e) => updateSection('xyz', { asrEngine: e.currentTarget.value as Settings['xyz']['asrEngine'] })}>
              <option value="openai">OpenAI（{settings.subtitles.asrModel || 'gpt-transcribe'}，质量最好，按分钟计费）</option>
              <option value="browser">浏览器自带的语音识别（免费，只能按 1 倍速边放边认）</option>
            </select>
            <span class="muted small">
              {settings.xyz.asrEngine === 'openai'
                ? `需要 OpenAI API Key。一小时的节目约 ${formatUsd(estimateXyzUsd(3600, settings.subtitles.asrModel || 'gpt-transcribe', xyzPolishModel(settings)))}（含校对 / 翻译）。`
                : `${SPEECH_PLATFORM.hasCloud ? '装了本地语音包时在本机识别，否则声音由浏览器发往 Google。' : `只在本机用 ${SPEECH_PLATFORM.packSource} 的语音模型识别。`}质量接近系统自带的实时字幕，靠大模型校对补标点、改错字。`}
            </span>
          </label>
          <label class="field">
            <span>页面上的字幕层</span>
            <select class="input" value={settings.xyz.display} onChange={(e) => updateSection('xyz', { display: e.currentTarget.value as Settings['xyz']['display'] })}>
              <option value="bilingual">中英双语</option>
              <option value="zh">只看中文</option>
              <option value="en">只看英文</option>
              <option value="off">不在页面上显示</option>
            </select>
          </label>
          <NumField label="提前转写（秒）" value={settings.xyz.lookaheadSec} min={30} max={600} step={10} hint="边听边转写时最多提前这么多；暂停时转写到这里就停" onChange={(v) => updateSection('xyz', { lookaheadSec: v })} />
          <NumField label="字号倍数" value={settings.xyz.fontScale} min={0.6} max={2} step={0.1} onChange={(v) => updateSection('xyz', { fontScale: v })} />
        </div>
        <label class="inline">
          <input type="checkbox" data-testid="xyz-polish" checked={settings.xyz.polish} onChange={(e) => updateSection('xyz', { polish: e.currentTarget.checked })} />
          用大模型校对转写（改错字和同音字、补标点、按节目简介统一人名和术语）并译出另一种语言（中文节目出英文，英文节目出中文）：用"12. 自动字幕"里的字幕翻译模型
        </label>
        <label class="inline">
          <input type="checkbox" data-testid="xyz-auto" checked={settings.xyz.autoStart} onChange={(e) => updateSection('xyz', { autoStart: e.currentTarget.checked })} />
          打开单集页就开始字幕（默认关：花钱的转写由你点"开始字幕"或按 Alt+Shift+S 开始）
        </label>
        <label class="inline">
          <input type="checkbox" data-testid="xyz-tracking" checked={settings.xyz.tracking} onChange={(e) => updateSection('xyz', { tracking: e.currentTarget.checked })} />
          记下在小宇宙上听了什么（收听记录，存在本机；开着跨浏览器同步时也同步）
        </label>
        <label class="inline">
          <input type="checkbox" data-testid="xyz-follow-auto" checked={settings.xyz.followAutoRefresh} onChange={(e) => updateSection('xyz', { followAutoRefresh: e.currentTarget.checked })} />
          打开侧边栏"小宇宙"页时自动更新关注的节目（关掉后一个请求都不发，只在你点"刷新"时读；已经读到的照样显示）
        </label>
      </Section>

      <Section title="19. 中文配音" id="dub">
        <p class="muted small">
          在侧边栏"配音"页给 YouTube 视频关联一个本地中文配音（.m4a），开启后在播放页叠加播放：跟随视频的播放、暂停、拖动进度和倍速，加上你手动设的偏移和对齐点，或者用快速对齐让中文整段按一个倍速放满全片（都不做逐句对齐）；配音开着时原声降 20%（降多少在侧边栏「配音」页「原声」一行选，20%–40%）。
          音频文件只存在这个浏览器里（扩展自己的 IndexedDB）；播放、对齐、保存双语视频都不上传、不发网络请求、不花钱。唯一的例外是你在"配音"页点"从配音音频识别字幕"并确认开始的时候：这段配音会一句一句发往 OpenAI 转写。导出数据时只导出视频与文件名、偏移的对应关系和字幕文字。
        </p>
        <label class="inline">
          <input type="checkbox" data-testid="dub-enabled" checked={settings.dub.enabled} onChange={(e) => updateSection('dub', { enabled: e.currentTarget.checked })} />
          启用中文配音（关掉后不再播放、不再提示，已关联的文件保留）
        </label>
        <label class="inline">
          <input type="checkbox" data-testid="dub-prompt-setting" checked={settings.dub.prompt} onChange={(e) => updateSection('dub', { prompt: e.currentTarget.checked })} />
          打开有中文配音的视频时提示（工具栏图标上的"中"、侧边栏顶部一行；配音仍要你点"开启"）
        </label>
        <label class="inline">
          <input type="checkbox" data-testid="dub-export-subtitles-setting" checked={settings.dub.exportSubtitles} onChange={(e) => updateSection('dub', { exportSubtitles: e.currentTarget.checked })} />
          保存完整双语视频时带上原声字幕（英文原文），写成视频里一条可以开关的字幕轨。字幕按这个顺序找：你选的字幕文件 → 原视频文件里嵌着的字幕 → 开着的 YouTube
          页面上这个视频自带的字幕（取的时候播放器的字幕可能闪一下）；都没有时会问你
        </label>
        <label class="inline">
          <input
            type="checkbox"
            data-testid="dub-subtitles-setting"
            checked={settings.dub.subtitles.show}
            onChange={(e) => updateSection('dub', { subtitles: { ...settings.dub.subtitles, show: e.currentTarget.checked } })}
          />
          配音开着时在视频画面底部显示配音的字幕（配音这段音频自己的字幕，在侧边栏"配音"页给它弄一份：选字幕文件；没有字幕文件时从配音音频识别——发往 OpenAI 转写、大模型校对，花费记在"字幕 $"里，受「12. 自动字幕」的每日预算约束；或用小宇宙里已经生成的那一集。按配音实际放到的位置显示。字体、字号、颜色、背景、位置也在那里调）
        </label>
      </Section>

      <Section title="20. 故事" id="story">
        <p class="muted small">
          在侧边栏"故事"页读你停留的新闻或帖子页面，用你选的大模型自带的联网搜索调研它的来龙去脉，分清已证实的事实、某一方的说法和推测，每一条都标着可以点开核对的来源。
          只在你点"读这个页面"（或在网页上右键「TubeMuse：讲讲这个故事」、按快捷键）时读，读一次就走，不常驻页面；X 帖子只读那一条帖子和它引用的那一条；YouTube、小红书、Gmail、Instagram、抖音、B 站、小宇宙、酷播不读。
          只有点"调研"才把读到的内容发给大模型（要花钱：token 加每次 $0.01 的搜索费，记在"AI $"里）。调研结果存在本机。
        </p>
        <label class="inline">
          <input type="checkbox" data-testid="story-enabled" checked={settings.story.enabled} onChange={(e) => updateSection('story', { enabled: e.currentTarget.checked })} />
          启用故事（关掉后不读页面、不调研，网页右键菜单里的那一项也拿掉；已有的调研记录保留）
        </label>
        <NumField
          label="一次调研最多搜索几次"
          value={settings.story.maxSearches}
          min={1}
          max={10}
          onChange={(v) => updateSection('story', { maxSearches: v })}
          hint="每次 $0.01，另加搜到的网页内容按输入 token 计费。搜得越多越全，也越贵、越慢。OpenAI 没有硬上限，次数只在提示词里限定"
        />
        <NumField
          label="同一个页面多少小时内不再重新调研"
          value={settings.story.cacheHours}
          min={0}
          max={168}
          onChange={(v) => updateSection('story', { cacheHours: v })}
          hint="这段时间内再打开同一个页面直接显示上次的结果、不花钱；随时可以点「重新调研」"
        />
        <StorySites />
      </Section>

      <Section title="21. B 站" id="bili">
        <p class="muted small">
          在 B 站网页版（www.bilibili.com）的视频页上：右侧"接下来播放"列表里每条视频的播放量后面显示发布时间，合集 / 分 P 列表里每个视频 / 每一 P 也显示（在侧边栏「B站」页勾选"显示发布时间"）；每条视频封面左上角的"收藏"按钮、侧边栏「B站」页的"收藏这个视频"把视频收进 TubeMuse 并打标签，在「B站」页查看和管理。
          B 站页面上没有发布时间，"显示发布时间"勾着时（默认勾着）TubeMuse 向 B 站的公开接口（{new URL(ENDPOINTS.biliApi).host}）查：只发这些视频的 BV 号，不带 Cookie，查过的记在本机不再查；取消勾选就不查。页面上的脚本本身不发任何请求，不会在 B 站上收藏、点赞、投币或关注；收藏只存在本机（开着跨浏览器同步时，另存一份在你自己的 Google Drive）。
        </p>
        <label class="inline">
          <input type="checkbox" data-testid="bili-enabled" checked={settings.bili.enabled} onChange={(e) => updateSection('bili', { enabled: e.currentTarget.checked })} />
          启用 B 站功能（关掉后页面上不再出现 TubeMuse 的发布时间与按钮，也不再查发布时间，已有收藏保留）
        </label>
        <label class="inline">
          <input type="checkbox" data-testid="bili-show-pubdate-opt" checked={settings.bili.showPubdate} onChange={(e) => updateSection('bili', { showPubdate: e.currentTarget.checked })} />
          显示发布时间（默认勾着；会向 {new URL(ENDPOINTS.biliApi).host} 查）
        </label>
        <label class="inline">
          <input type="checkbox" data-testid="bili-show-save" checked={settings.bili.showSave} onChange={(e) => updateSection('bili', { showSave: e.currentTarget.checked })} />
          "接下来播放"列表里显示"收藏"按钮
        </label>
      </Section>

      <Section title="22. Suno" id="suno">
        <p class="muted small">
          在 Suno 网页版（suno.com）上：侧边栏「Suno」页显示页面底部播放条上的这首歌，"收藏这首"把它收进 TubeMuse、打标签；收藏按歌曲 ID 记，同名的不同版本分开收。日后在「Suno」页找到它，点"在 Suno 播放"在新标签页打开这首歌的 Suno 页面。
          页面上的脚本只读播放条（歌曲 ID、标题、作者、封面地址）和播放器的时长、在不在放：不发任何网络请求、不往页面加东西、不点击 Suno 的任何按钮，不会在 Suno 上点赞、收藏或下载。收藏只存在本机（开着跨浏览器同步时，另存一份在你自己的 Google Drive），不存音频。
        </p>
        <p class="muted small">
          mp3：Suno 从 2026 年 8 月底起不再公开 mp3，网页上放的是加密过的音频，下载只能用 Suno 自己的"⋯ → Download"（计入你的下载次数）。TubeMuse 不代为下载，也不绕过这些限制。
        </p>
        <label class="inline">
          <input type="checkbox" data-testid="suno-enabled" checked={settings.suno.enabled} onChange={(e) => updateSection('suno', { enabled: e.currentTarget.checked })} />
          启用 Suno 功能（关掉后页面脚本不再告诉侧边栏正在放哪首，已有收藏保留）
        </label>
      </Section>

      <Section title="23. QQ 音乐" id="qqmusic">
        <p class="muted small">
          在 QQ 音乐网页版（y.qq.com）打开一首歌的单曲页时：侧边栏「QQ」页显示这首歌（歌名、歌手、专辑），"收藏这首"把它收进 TubeMuse、打标签；收藏按网址里的歌曲 ID 记。日后在「QQ」页点一下，就在新标签页打开它的单曲页。
          页面上的脚本只读网址和单曲页顶上的歌名、歌手、专辑名：不发任何网络请求、不往页面加东西、不点击 QQ 音乐的任何按钮，不会在 QQ 音乐上收藏、点赞或下载。收藏只存在本机（开着跨浏览器同步时，另存一份在你自己的 Google Drive），不存音频，也不显示封面（不向 QQ 音乐的图片服务器取图）。
        </p>
        <label class="inline">
          <input type="checkbox" data-testid="qqmusic-enabled" checked={settings.qqMusic.enabled} onChange={(e) => updateSection('qqMusic', { enabled: e.currentTarget.checked })} />
          启用 QQ 音乐功能（关掉后页面脚本不再告诉侧边栏这一页是哪首歌，已有收藏保留）
        </label>
      </Section>

      <Section title="24. Muse 聊天列表" id="musechats">
        <p class="muted small">
          在 Muse 网页版（muse.ai）开着时：页面上的脚本读左侧栏里的主聊天和各个旁聊（会话 ID、标题、鼠标停上去时显示的日期），以及当前打开的这个聊天的最后一条消息，交给扩展记在本机；侧边栏「Muse」页据此列出全部聊天——旁聊总数、按更新时间从新到旧、每条的更新日期和最后一条消息，今天更新过的显示为蓝色。
          脚本不发任何网络请求（不调 Muse 的接口）、不往页面加东西、不点击 Muse 的任何按钮，不会替你发消息、新建、删除或归档聊天。读到的内容只存在本机（随"导出全部数据"和"清空"），不发给任何地方。「逐个读一遍」只在你点的时候让 Muse 那个标签页依次打开各个聊天。
        </p>
        <p class="muted small" data-testid="musechats-pin-help">
          「Muse」页里可以选把会话列表固定在 muse.ai 页面左侧（默认不固定）。选了固定，另一个脚本才工作：在页面左侧放一列会话，让对话区往右让开；你点这一列里的某个会话时，替你点一下 Muse 的 Chats 按钮和它列表里的同一行，点不成就按网址打开。改回不固定，页面马上还原。
        </p>
        <label class="inline">
          <input type="checkbox" data-testid="musechats-enabled" checked={settings.museChats.enabled} onChange={(e) => updateSection('museChats', { enabled: e.currentTarget.checked })} />
          启用 Muse 聊天列表（关掉后页面脚本不再读 muse.ai 上的任何东西，固定的会话列表也收起来，已经记下的列表保留，可在「Muse」页清空）
        </label>
      </Section>

      <Section title="25. X 上下文解读" id="xcontext">
        <p class="muted small">
          在 X 网页版（x.com）的首页时间线和帖子页（点开一条帖子，包括点开它的图片时右边那一栏）上：每张帖子卡片的操作栏上方贴一个类型徽章——独立帖 / 回复 / 引用 / 转帖 / 串帖中段 / 串帖续帖（作者接着自己上一条写、下面没有再连着的）。能同时成立的并排标：例如「转帖」「回复」、「串帖续帖」「引用」，最多三个。判定只看页面结构（转发提示行、回复对象行、内嵌的引用卡片、头像上下的串帖连接线、上面连着的那一条是不是同一作者发的），不看正文；结构信号不够时标"未知"，页面结构认不出来时什么都不显示。帖子页上规则一样，另外：主帖下面没有连接线的，按它的位置算直接回复主帖。搜索、个人主页、书签上不工作。
          徽章旁边有一个「解读」按钮：只有你点某一条时，才把那一条的正文、作者，和页面上读得到的引用原帖、回复对象、同一作者相邻的帖子发给大模型（花费记在"AI $"里，受每日预算约束），在那条帖子下面显示三项：在回应什么、梗或背景是什么（术语和机制讲清楚）、作者立场是什么（分主张、证据、未经核实的部分）。页面上没有的上下文会注明缺了什么。不随滚动自动解读，不批量解读。解读结果只留在那个标签页里，刷新就没了；想留着就点结果最下面的「存为 PNG」，连同原帖、作者背景和译好的译文存成一张图。
        </p>
        <p class="muted small" data-testid="xcontext-model">
          解读现在用的模型：<code>{taskModel(settings, 'xContext').model}</code>（在"1. 大模型"的"X 帖子解读"那一项里改，可以换成 claude-sonnet-5-6 或 claude-haiku-5-5）。第一次点「解读」思考强度 {X_CONTEXT.effort.first}；结果下面的「重新解读」是深挖：同一个模型、思考强度升到 {X_CONTEXT.effort.deep}，慢一些、贵一些。都不联网核实，结果下面会注明。悬停翻译里疑似俚语的「解释」也用它（思考强度 {X_SLANG.effort}）。
        </p>
        <p class="muted small">
          页面上的脚本除了下面的"悬停预览原帖"那一种，不发任何网络请求；不点击 X 的任何按钮（不点赞、不关注、不发帖、不点"显示更多"、不展开串帖），不滚动页面，不碰登录状态。帖子链接、互动数据、图片和视频不发给大模型；前三项的解读结果只留在那个标签页的内存里，刷新就没了，不存本机。
        </p>
        <label class="inline">
          <input type="checkbox" data-testid="xcontext-enabled" checked={settings.xContext.enabled} onChange={(e) => updateSection('xContext', { enabled: e.currentTarget.checked })} />
          启用 X 上下文解读（关掉后页面上的徽章和「解读」按钮都拿掉，藏起来的广告帖恢复显示，悬停翻译也停下，脚本不再读时间线和帖子页）
        </label>
        <label class="inline">
          <input
            type="checkbox"
            data-testid="xcontext-preview"
            checked={settings.xContext.replyPreview}
            disabled={!settings.xContext.enabled}
            onChange={(e) => updateSection('xContext', { replyPreview: e.currentTarget.checked })}
          />
          悬停预览原帖（鼠标在「回复」徽章上停 {X_CONTEXT.peek.hoverMs / 1000} 秒，弹出它回复的那一条；关掉后页面脚本一个请求都不发）
        </label>
        <p class="muted small" data-testid="xcontext-preview-note">
          预览里有原帖的作者、正文前 {X_CONTEXT.peek.maxChars} 字、第一张图和发布时间。原帖在这一页上显示过、并且和这条回复用竖线连着的（帖子页上直接回复主帖的不用有竖线），直接用，不发请求；否则由页面脚本向 x.com 取一次这条回复自己的帖子页（和你点开它时浏览器取的是同一个网址，用的是你在 X 的登录状态），从里面找出原帖。只在你停上去的时候取那一条，不预取、不批量；同一条只取一次，结果只在那个标签页的内存里。不带帖子内容出去，不用 Key，不调用付费的 X API，不花钱。取不到（已删除、受保护、认不出来）时写"原帖取不到"，给一个打开会话的链接，不猜。
        </p>
        <label class="inline">
          <input
            type="checkbox"
            data-testid="xcontext-hide-ads"
            checked={settings.xContext.hideAds}
            disabled={!settings.xContext.enabled}
            onChange={(e) => updateSection('xContext', { hideAds: e.currentTarget.checked })}
          />
          隐藏广告帖（时间线上、帖子页回复区里的广告整张收起，不留空白；关掉后立即恢复）
        </label>
        <p class="muted small" data-testid="xcontext-hide-ads-note">
          两条都满足才藏：卡片里没有带发布时间的帖子链接，而且作者栏右边、"…"按钮旁边写着「广告」（英文界面是 Ad 或 Promoted，日文界面是 広告 或 プロモーション）。只满足一条的不藏，也不加徽章；别的界面语言还没有把握，广告照旧显示。帖子的名字、正文、引用、链接卡片里出现"广告"不算。只是在你的页面上收起来，不点 X 的任何东西，不发请求。藏了几张，点下面的「检查 X 页面」看。
        </p>
        <XHoverTranslate settings={settings} update={(patch) => updateSection('xContext', patch)} />
        <h3>作者背景（第四项，联网搜索）</h3>
        <p class="muted small" data-testid="xcontext-author-note">
          点「解读」时另外查这条帖子的作者：这个人是谁（公开的职业身份、所属机构或代表作）、在 X 上主要以什么出名、口碑如何（只写有出处的公开评价和有可靠报道的争议），作为第四项「作者背景」显示在三项解读下面，附最多 {X_CONTEXT.author.maxSources}{' '}
          条来源链接。转发的帖子查原作者，引用的帖子查引用者。这一项必须联网：由大模型用服务方自带的联网搜索去查（最多搜 {X_CONTEXT.author.maxSearches} 次，每次另收 ${WEB_SEARCH_USD_PER_CALL[settings.llm.provider].toFixed(2)}
          ，搜到的网页内容按输入计费），发出去的只有作者的显示名和 @用户名——帖子的正文、链接、互动数据和你的账号都不发。搜到的、引用的网页里没有一条对得上这个 @用户名，或者整次回答里没有一处可以核对的引用时，写"公开资料不足，无法确认其身份与口碑"，不猜；下面附一行诊断（搜了几次和搜索词、返回几个网页、带了几处引用、卡在哪一道），旁边有"重查作者背景"。前三项仍然不联网，两处的小字分开标注。
        </p>
        <p class="muted small" data-testid="xcontext-author-model">
          作者背景现在用的模型：<code>{taskModel(settings, 'xAuthor').model}</code>（在"1. 大模型"的"X 作者背景"那一项里改）。新查一位作者通常约 ${taskTypicalUsd(settings, 'xAuthor').toFixed(3)}（多数账号搜两次；搜满 {X_CONTEXT.author.maxSearches} 次时更贵，实际花费写在每次结果下面），调用前按最坏情况（搜满 {X_CONTEXT.author.maxSearches}{' '}
          次、输出写满）预扣，预算不够时这一项不查并说明，前三项照常。
        </p>
        <label class="inline">
          <input
            type="checkbox"
            data-testid="xcontext-author"
            checked={settings.xContext.authorBackground}
            disabled={!settings.xContext.enabled}
            onChange={(e) => updateSection('xContext', { authorBackground: e.currentTarget.checked })}
          />
          解读时联网查作者背景（关掉后回到三项解读，不联网、不产生搜索费用）
        </label>
        <XAuthorCache />
        <XContextDiag />
      </Section>

      <Section title="26. 跨浏览器同步" id="cloud">
        <CloudSync />
      </Section>

      <Section title="网络出口" id="egress">
        <p class="muted small">本扩展只会连接以下地址（由内容安全策略强制限制）：</p>
        <ul class="small">
          <li>
            <code>{ENDPOINTS.youtubeApi}</code>（YouTube Data API v3，只读）
          </li>
          <li>
            <code>{ENDPOINTS.googleOAuthToken}</code>（连接时换令牌、之后用刷新令牌自动续期；Client Secret 与刷新令牌只发往这里）
          </li>
          <li>
            <code>{ENDPOINTS.googleOAuthRevoke}</code>（断开时吊销授权）
          </li>
          <li data-testid="egress-drive">
            <code>{ENDPOINTS.drive}</code> / <code>{ENDPOINTS.driveUpload}</code>（Google Drive：只在你开了「26. 跨浏览器同步」时，读写你自己 Drive 里 TubeMuse 的应用数据文件夹，并核对连的是哪个 Google 账号；没开时一个请求都不发）
          </li>
          <li>
            <code>{ENDPOINTS.anthropic}</code> / <code>{ENDPOINTS.openai}</code>（你选定的 LLM）
          </li>
          <li>
            <code>{ENDPOINTS.x}</code>（X 官方 API，只读，填写 Token 后才会连接）
          </li>
          <li>
            <code>{ENDPOINTS.douban}</code>（豆瓣条目评论的公开 RSS，只读，不带 Cookie）
          </li>
          <li>
            <code>https://i.ytimg.com</code>（结果卡缩略图，图片地址来自 API 返回）
          </li>
          <li>
            <code>https://img1–9.doubanio.com</code>（豆瓣条目海报，只作图片加载，地址来自 RSS）
          </li>
          <li>
            <code>{ENDPOINTS.xyzMedia}</code>（小宇宙的音频 CDN：只读你打开的那一集的公开音频，分段读，用来出字幕、画快照波形、导出音频片段；不带 Cookie、不保存音频）
          </li>
          <li>
            <code>https://image.xyzcdn.net</code>（小宇宙的单集 / 节目封面，只作图片加载，画进快照卡片）
          </li>
          <li>
            <code>{SUNO_IMAGE_ORIGINS.join(' ')}</code>（Suno 收藏的歌的封面，只作图片加载，地址是播放条上读到的）
          </li>
          <li>
            <code>{ENDPOINTS.xyzWeb}</code>（小宇宙的公开节目页：只在侧边栏"小宇宙"页列"关注的节目"的最新单集时读 /podcast/&lt;节目 ID&gt;，每个节目一次，只发节目 ID，不带 Cookie、不带 Referer；读到的记在本机，{XYZ_FOLLOW.cacheMinutes} 分钟内不再读）
          </li>
          <li>
            <code>{ENDPOINTS.biliApi}</code>（B 站的公开接口：只在你勾选「B站」页的"显示发布时间"后，查"接下来播放"、合集等列表里那些视频的发布时间，以及分 P 视频每一 P 的上传时间；只发 BV 号，不带 Cookie、不带 Referer，查过的记在本机）
          </li>
          {!IS_FIREFOX && (
            <li data-testid="egress-voice">
              <code>{ENDPOINTS.voiceCompanion}</code>（这台电脑自己：换声的伴随服务。只在侧边栏「换声」页开着或换声开着时连接；发过去的只有声音片段、声纹和音色向量、替换音的名字，不带 Cookie、不带页面地址；声音不出这台电脑。没启动时连不上，视频照常放原声）
            </li>
          )}
        </ul>
        <p class="muted small">
          Google 登录 / 授权窗口（accounts.google.com）由浏览器自己打开，授权结果回跳到 {new URL(redirectUrl).hostname.split('.').slice(1).join('.')} 由浏览器直接截获；
          {SPEECH_PLATFORM.hasCloud ? '云端语音识别由浏览器自己连接 Google 语音服务（侧边栏会明示）。' : `${BROWSER_NAME} 的语音识别只在本机进行，本机语音模型由浏览器从 ${SPEECH_PLATFORM.packSource} 下载（只在你点下载时）。`}
        </p>
        <p class="muted small">注入 youtube.com 的观看追踪脚本只读取本地播放器状态（进度、时长、暂停、倍速、是否广告、标签页是否可见），不读取页面内容、不改动页面、不发任何网络请求。</p>
        <p class="muted small">
          注入 youtube.com 的自动字幕脚本在视频播放时拿到这个视频的声音（不下载、不保存）：转写方式是"浏览器识别"时交给浏览器自带的语音识别（{SPEECH_PLATFORM.hasCloud ? '装了本地语音包时在本机识别，否则由 Chrome 自己连接 Google 的语音服务' : `只在本机用 ${SPEECH_PLATFORM.packSource} 的语音模型识别`}）；是"OpenAI"时交给扩展后台发往 <code>{new URL(ENDPOINTS.openai).host}</code>。它在播放器里加一层只读字幕，不改动 YouTube 自己的元素，本身不发任何网络请求。
        </p>
        <p class="muted small">
          注入 youtube.com 的多语字幕脚本只在你开启后工作：页面内助手读取播放器的字幕轨列表、开关播放器自己的字幕（为拿到播放器的字幕请求短暂打开一次；显示期间关掉原生字幕，关闭时恢复）；另一个脚本复用播放器自己的字幕请求，只换语言，向同源的 <code>www.youtube.com/api/timedtext</code> 取你选的语言（与你在字幕菜单里换语言时播放器发的请求相同），字幕只存在这个标签页的内存里。它在播放器里加一层只读字幕，不改动 YouTube 自己的元素。偏好里有"视频原声语言"而字幕轨看不出时，后台用 YouTube Data API 查一次视频语言（1 unit，有缓存）。
        </p>
        <p class="muted small">
          注入小红书网页版（www.xiaohongshu.com、www.rednote.com）的脚本不发任何网络请求：页面内助手只读页面数据里各笔记的发布时间；另一个脚本在笔记卡片作者那一行、笔记详情的日期旁写上发布时间，放"收藏"按钮和弹窗（只用文字写入，不改动小红书自己的元素，不点击小红书的任何按钮）。收藏经扩展后台校验后存在本机。
        </p>
        <p class="muted small">
          注入小宇宙网页版（www.xiaoyuzhoufm.com）的脚本只在单集页上工作：读这一集的标题、节目名、封面、音频地址、时长、发布时间和节目简介（简介只用来让大模型校对人名和术语），看页面上 &lt;audio&gt; 的播放状态（收听记录、字幕对时），不读评论和别的单集。你开启字幕后，它向扩展后台要这一集音频的一段一段，在本机解码、切句，交给后台转写和校对 / 翻译，并在播放器上方叠一层只读字幕；做快照时在进度条上方标出片段起止，你点"试听"或点一句字幕时把播放位置跳过去。它本身不发任何网络请求，不点击小宇宙的任何按钮，不改动小宇宙自己的元素。
        </p>
        <p class="muted small">
          注入 B 站网页版（www.bilibili.com）的另一个脚本不发任何网络请求：它在视频页右侧"接下来播放"列表、合集 / 分 P 列表（以及播放列表页右侧的列表）里，只读每条视频的链接（BV 号；分 P 是每一 P 的编号）、标题、UP 主名和时长，在播放量（合集 / 分 P 是时长）那一行后面写上发布时间（发布时间由扩展后台向 {new URL(ENDPOINTS.biliApi).host} 查，勾选"显示发布时间"后才查），在封面左上角放"收藏"按钮和弹窗（只用文字写入，不改动、不隐藏 B 站自己的元素，不点击 B 站的任何按钮）；侧边栏「B站」页要当前视频时，读页面自己声明的标题、UP 主、发布时间和时长。评论、弹幕、简介不读。收藏经扩展后台校验后存在本机。
        </p>
        <p class="muted small">
          注入 Suno 网页版（suno.com）的脚本只读页面底部播放条上的这首歌：歌曲链接里的歌曲 ID、标题、作者名和主页链接、封面图的地址，以及 Suno 播放器的时长和在不在放，交给侧边栏「Suno」页收藏；你点「下载歌词」或「下载 Style」时，另外读一次这个歌曲页主区的歌名和歌词栏或 Styles 栏，存成 txt。列表里别的歌、评论和页面数据不读。它不发任何网络请求，不往页面写任何东西；除了下载时那一栏还没展开、替你点一下那一栏自己末尾的"… More"，不点击 Suno 的任何按钮，不碰播放器（不播放、不暂停、不跳转），不碰 Cookie、本地存储和你的登录状态。
        </p>
        <p class="muted small" data-testid="egress-qqmusic-script">
          注入 QQ 音乐网页版（y.qq.com）的脚本只认单曲页：读网址里的歌曲 ID、页面头上的 canonical 链接（认页面是不是按这一首出的），以及单曲页顶上的歌名、歌手名和专辑名，交给侧边栏「QQ」页收藏；歌词、评论、别的歌和页面数据不读。它不发任何网络请求，不往页面写任何东西，不点击 QQ 音乐的任何按钮，不碰播放器，不碰 Cookie、本地存储和你的登录状态。
        </p>
        <p class="muted small" data-testid="egress-musechats-script">
          注入 Muse 网页版（muse.ai）的脚本只读：网址（这一页是主聊天还是哪个旁聊）、左侧栏里各个旁聊的链接、标题和那一行上的日期，以及当前打开的这个聊天里最后一条消息的文字，交给扩展后台记在本机，供侧边栏「Muse」页列出来；别的消息、资源库、设置等页面不读。它不发任何网络请求，不往页面写任何东西，不点击 Muse 的任何按钮，不碰输入框，不碰 Cookie、本地存储和你的登录状态。扩展也不向 muse.ai 发任何请求。
        </p>
        <p class="muted small" data-testid="egress-musepin-script">
          muse.ai 上另有一个固定会话列表的脚本，只在你于「Muse」页选了「固定」时工作：往页面里放一列会话（用本机记着的标题），给对话区加几项让位的样式；你点了这一列里的会话才替你点 Muse 的 Chats 按钮和对应的那一行，或按网址打开它。它也不发任何网络请求，不发消息，不新建、改名、归档或删除聊天，不碰输入框、Cookie、本地存储和你的登录状态。
        </p>
        {!IS_FIREFOX && (
          <p class="muted small" data-testid="egress-voice-script">
            注入 YouTube 和片段录制支持的那些视频站的换声脚本只在你从侧边栏「换声」页开启（或点"开始采样"）后工作：把正在看的这个视频的声音接进浏览器的音频处理（接上后这个页面上它的声音一直经过这里，关掉换声时原样直通，刷新页面才完全复原），原声和画面一起延后几秒；画面靠一张盖在视频上的画布显示几秒前的帧——这是它往页面里放的唯一一个元素，不挡点击。没延后的声音一小块一小块经扩展后台交给这台电脑上的伴随服务（{new URL(ENDPOINTS.voiceCompanion).host}），认出是黑名单里的人才换成你选的合成音色；认不准、来不及、伴随服务没应答，这一块照放原声。脚本自己不发任何网络请求，不保存声音和画面，不暂停、不跳转、不改音量和倍速，不点任何按钮，不读页面上的文字。
          </p>
        )}
        <p class="muted small">
          注入 Gmail（mail.google.com）的脚本只在侧边栏「文章」页开着时回答"当前打开的邮件里有哪些文章"：只读打开的这一封的主题、发件人名字和正文，不读发件人地址、收件人和邮件列表；不发任何网络请求，不往 Gmail 页面写任何东西，不点击任何按钮，不碰 Cookie 与本地存储。
        </p>
        <p class="muted small" data-testid="egress-hn-script">
          注入 Hacker News（news.ycombinator.com）的脚本也只在侧边栏「文章」页开着时回答"这一页有哪些条目"：只读条目列表上写着的标题、链接、来源域名、点数、发帖人、时间和评论数，不读你的用户名，也不读评论；不发任何网络请求，不往页面写任何东西，不点击任何按钮（不投票、不隐藏、不翻页），不碰 Cookie 与本地存储。扩展也不向 Hacker News 发任何请求。
        </p>
        <p class="muted small" data-testid="egress-xcontext-script">
          注入 X 网页版（x.com）的上下文解读脚本只在首页时间线和帖子页上工作：看每张帖子卡片的结构（有没有转发提示行、回复对象行、内嵌的引用卡片、头像上下的串帖连接线、上面连着的那一条是不是同一作者发的；帖子页上还看它在主帖的上面还是下面）来贴类型徽章，在卡片的操作栏上方放徽章和「解读」按钮。
          你点某一条的「解读」时，它读那一条的作者和正文，以及页面上已经有的引用原帖、回复对象、同一作者相邻的帖子，经扩展内部消息交给后台，由后台发给你选的大模型（{new URL(ENDPOINTS.anthropic).host} / {new URL(ENDPOINTS.openai).host}）。
          开着"作者背景"时，它另外把这条帖子作者的显示名和 @用户名交给后台，由大模型用服务方自带的联网搜索去查（搜索是服务方做的，扩展自己不连别的地址）；来源链接只在你点的时候由浏览器在新标签页打开。
          开着"悬停预览原帖"时，你的鼠标在「回复」徽章上停一会儿、而原帖没在这一页上显示过，它会向 x.com 同源取一次这条回复的帖子页（只有这一种请求，不带任何内容；原帖的第一张图由页面从 {X_MEDIA_ORIGINS[0]} 加载）。
          开着"悬停翻译帖子"时，你的鼠标在一张外文帖子上停满时间，它读那一条的正文和引用的原文，经扩展内部消息交给后台，{IS_FIREFOX ? '「用大模型译」打开了才由后台发给你选的大模型去译（Firefox 没有本机翻译；默认关，没打开时一个字都不发），没有新的网络出口。' : '由后台用浏览器自带的本机翻译译好：文字不离开这台电脑，没有新的网络出口（语言包由 Chrome 自己下载，只在你点设置页的按钮时）。'}
          译文下面提醒了疑似俚语、你点某个词的"解释"时，它把那个词、译文、这条帖子和页面上读得到的上下文（和"解读"同一份）交给后台，由后台发给你选的大模型；你点"查 UD"时，由浏览器在新标签页打开 {new URL(X_SLANG.lookupUrl).host} 的词条，扩展自己不连那个网站，网址里只有那个词。
          你在译文下面点"加术语"时，它把你填的原文词和译法交给后台存进术语表：{IS_FIREFOX ? '存在本机，不发请求（开着跨浏览器同步时，后台随后把它同步到你自己的 Google Drive）。' : '存在本机和浏览器的同步存储里，扩展自己不发请求（开着跨浏览器同步时除外：后台随后把它同步到你自己的 Google Drive）；开着浏览器同步的话，由浏览器把术语表带到你别的电脑上。'}点"现有术语"只是打开本扩展的设置页，不带帖子内容。
          你点解读区里的「存为 PNG」时，它把那条帖子和屏幕上显示的解读在本机画成一张图，由浏览器存进下载文件夹：不上传，不经过后台，不截 X 的页面。
          除此之外它自己不发任何网络请求，不点击 X 的任何按钮，不滚动页面，不读写 Cookie 与本地存储；扩展的后台和侧边栏不向 x.com 发任何请求（X 的数据仍只走官方 API）。
        </p>
        <p class="muted small">
          故事不往任何网站常驻脚本：你点"读这个页面"（或在网页上右键「TubeMuse：讲讲这个故事」、按快捷键）时，把一个只读的读取函数放进当前标签页跑一次，读完就走。
          它读页面自己声明的标题、作者、发布时间、简介和正文段落，以及你选中的文字；在 X 帖子页只读那一条帖子和它引用的那一条（作者、正文、时间、页面上显示的互动数据、媒体类型），回复和信息流不读；
          YouTube、小红书、Gmail、Instagram、抖音、B 站、小宇宙、酷播、Suno 一个字都不读。它不发任何网络请求、不改动页面、不点击任何东西、不碰 Cookie 与本地存储。
          联网调研由你选的大模型服务方（{new URL(ENDPOINTS.anthropic).host} / {new URL(ENDPOINTS.openai).host}）自带的搜索完成，扩展自己不连接任何新的地址。
        </p>
        <p class="muted small">
          注入 youtube.com、小红书网页版、X 网页版、酷播（www.kubb.tv）、Instagram 网页版、抖音网页版、B 站网页版（www.bilibili.com）、优酷网页版（v.youku.com）、腾讯视频网页版（v.qq.com）、爱奇艺网页版（www.iqiyi.com）、芒果TV网页版（www.mgtv.com）与得到网页版（www.dedao.cn）的片段录制脚本只在你开始录制后才录：把这个视频的画面画到一块不放进页面的画布上（开启字幕烧录时叠加当时显示的字幕，只限 YouTube），声音取自这个视频的音轨，在本机编码；保存时由浏览器存进下载文件夹。它不改动页面、不点击页面上的任何东西（只有一个例外：在 X 上点 Capture 时，它替你在 X 播放器自己的齿轮菜单里把 Quality 切到最高一档，截完切回来，别的都不点）、本身不发任何网络请求，读取的页面信息只有播放器状态、页面标题（用来起文件名）和开启烧录时显示的字幕文字；按时间段截取时会把这个视频跳到起点并播放。在 X 和 Instagram 的首页信息流上，为了知道录哪个，它会一直看页面上各个视频在不在播、有没有声音，并且只读正在播放、开着声音的那个视频所在那一条帖子的链接、作者名和正文（用来显示、起文件名、记下回到帖子的链接），别的帖子不读。在 X 的直播/回放页上，它只认主播放器里的视频，读的是播放器状态、页面标题和网址；页面标题认不出来时，另读播放器下面这一场自己的标题和作者名（用来显示和起文件名）：聊天、观看数和别的内容都不读。在抖音精选页打开的视频上，它另读这一条视频的作者昵称和描述（用来显示和起文件名；页面标题在划到下一条时不更新，不能用），别的视频不读。在 B 站上它只认页面的主播放器，读的只有播放器状态、页面标题和网址：UP 主、简介、评论、弹幕和推荐列表都不读（推荐列表由下面另一个脚本读）。在优酷上它只认播放页的播放器，读的是播放器状态、页面标题和网址，另看播放器的广告层里有没有广告在放（用来在广告时自动暂停，不读广告内容）：简介、评论和弹幕都不读。在腾讯视频上也一样：只认播放页的播放器，读的是播放器状态、页面标题和网址，另看播放器的广告层里有没有广告的视频在放（不读广告内容）：简介、评论和弹幕都不读。在爱奇艺上：只认播放页的播放器，读的是播放器状态、页面标题和网址，外加页面自己声明的关键词（只用来给标题补上这一集的名字：电视剧的页面标题只有剧名、没有集数），另看播放器的广告层里有没有广告的倒计时（不读广告内容）：简介、评论和弹幕都不读。在芒果TV上：只认播放页的播放器，读的是播放器状态、页面标题和网址，另看播放器的广告层里有没有广告的视频在放（不读广告内容）：简介、评论和弹幕都不读。在得到上：只认直播间和课节页的主播放器，读的是播放器状态、网址和标题（直播间读页面上这场直播自己的标题行，课节页读页面标题）：聊天、主讲人介绍、大纲、课程目录、文稿和留言都不读。
        </p>
      </Section>
    </OptionsPage>
  );
}

/**
 * 故事：你允许 TubeMuse 直接读的网站（在故事页点「以后在 xxx 上直接读」、浏览器弹窗时同意的那些），可以在这里收回。
 * manifest 里本来就要的网站（各官方 API、各内容脚本的站）不在这里列。
 */
function StorySites() {
  const [sites, setSites] = useState<string[]>();
  useEffect(() => {
    const declared = new Set(requestedOrigins(chrome.runtime.getManifest() as Parameters<typeof requestedOrigins>[0]));
    const load = () =>
      void chrome.permissions.getAll().then(
        (p) => setSites((p.origins ?? []).filter((o) => !declared.has(o)).sort()),
        () => setSites([]),
      );
    load();
    chrome.permissions.onAdded.addListener(load);
    chrome.permissions.onRemoved.addListener(load);
    return () => {
      chrome.permissions.onAdded.removeListener(load);
      chrome.permissions.onRemoved.removeListener(load);
    };
  }, []);
  if (!sites) return null;
  return (
    <div class="field" data-testid="story-sites">
      <span>允许直接读的网站</span>
      {sites.length ? (
        <ul class="small">
          {sites.map((o) => (
            <li>
              <code>{o.replace(/\/\*$/, '')}</code>{' '}
              <button class="btn link small" onClick={() => void chrome.permissions.remove({ origins: [o] }).catch(() => undefined)}>
                收回
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <span class="muted small">还没有。在没给过权限的网站上，在页面上右键「TubeMuse：讲讲这个故事」或按快捷键读一次；读过之后可以让浏览器记住那个网站。</span>
      )}
    </div>
  );
}

/** 浏览器本地语音包：查询是否已装；没装时可以点按钮让浏览器下载（只在你点击时下载） */
function LocalSpeechPack({ lang }: { lang: string }) {
  const [state, setState] = useState<LocalAvailability | 'checking'>('checking');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const env = browserSpeechEnv();
  const name = (BROWSER_SPEECH_LANGS as Record<string, string>)[lang] ?? lang;
  useEffect(() => {
    setState('checking');
    void detectLocal(env, lang).then(setState);
  }, [lang]);
  const install = async () => {
    setBusy(true);
    setFailed(false);
    const ok = await installLocal(env, lang);
    setFailed(!ok);
    setState(await detectLocal(env, lang));
    setBusy(false);
  };
  // 没装时会怎样：Chrome 改用云端（声音发往 Google）；Firefox 没有云端，识别不了（DECISIONS §69）
  const fallback = SPEECH_PLATFORM.hasCloud ? '会用 Chrome 云端识别（声音发往 Google）' : `${BROWSER_NAME} 没有云端识别，这个语言暂时识别不了`;
  let text: string;
  switch (state) {
    case 'checking':
      text = '正在查询…';
      break;
    case 'available':
      text = `「${name}」本地语音包已安装：在本机识别，声音不离开电脑`;
      break;
    case 'downloadable':
      text = SPEECH_PLATFORM.hasCloud ? `「${name}」本地语音包还没安装，现在${fallback}` : `「${name}」本机语音模型还没下载：${fallback}`;
      break;
    case 'downloading':
      text = `「${name}」本地语音包正在下载…`;
      break;
    case 'unavailable':
      text = `这个浏览器没有「${name}」的本地语音包，${fallback}`;
      break;
    default:
      text = `这个浏览器不支持本地识别，${fallback}`;
  }
  return (
    <div class="field" data-testid="local-speech-pack">
      <span>本地语音包</span>
      <span class="small">{text}</span>
      {state === 'downloadable' && (
        <div class="row">
          <button class="btn" disabled={busy} onClick={() => void install()}>
            {busy ? '下载中…' : `下载「${name}」本地语音包`}
          </button>
          <span class="muted small">由浏览器从 {SPEECH_PLATFORM.packSource} 下载一次（{SPEECH_PLATFORM.hasCloud ? '约几十 MB' : '几百 MB，浏览器可能先问你一次'}），之后识别在本机完成</span>
        </div>
      )}
      {failed && <span class="warn-text small">没能下载本地语音包（浏览器拒绝或网络问题），{SPEECH_PLATFORM.hasCloud ? '仍会用 Chrome 云端识别' : '语音识别暂时用不了'}</span>}
    </div>
  );
}

/** 作者背景调用一次之前最多预扣多少：搜满次数的网页内容和搜索费、输出写满（和 getLlm 的预扣同一个算法，提示词按 2,000 字估） */
function xAuthorHoldUsd(settings: Settings): number {
  const { provider, model } = taskModel(settings, 'xAuthor');
  return worstCaseResearchUsd(provider, model, 'xAuthor', 'x'.repeat(2_000), '', X_CONTEXT.author.maxSearches);
}

/** 本机存着多少位作者的背景，和清除它们的按钮（DECISIONS §124、§125） */
function XAuthorCache() {
  const state = useStore(stores.xAuthors);
  const [note, setNote] = useState<string>();
  const n = state?.items.length ?? 0;
  const clear = () => {
    setNote(undefined);
    clearXAuthors(appCtx()).then(
      () => setNote('已清除。下次解读时会重新联网搜索（重新收费）。'),
      (e: unknown) => setNote(`没有清除成功：${e instanceof Error ? e.message : String(e)}`),
    );
  };
  return (
    <div class="row wrap">
      <button class="btn" data-testid="xcontext-author-clear" disabled={!n} onClick={clear}>
        清除作者背景缓存
      </button>
      <span class="muted small" data-testid="xcontext-author-cache">
        {note ??
          `本机存着 ${n} 位作者的背景（按 @用户名，只有背景摘要、来源、检索日期和那次检索的诊断，没有帖子内容）。查到的同一位作者 ${X_CONTEXT.author.cacheDays} 天内再解读直接用，不再搜索、不再收费，结果下面注明是哪天的缓存；"公开资料不足"的只记 ${X_CONTEXT.author.insufficientCacheHours} 小时，结果下面可以直接重查；随"导出全部数据"和"清空"。`}
      </span>
    </div>
  );
}

/** 每日上限、省钱模型、每个任务用哪一档（有专用模型的任务另有一栏选模型） */
function LlmCostSection({ settings, update }: { settings: Settings; update: (fn: (s: Settings) => Settings) => void }) {
  const spend = useLlmSpend();
  const provider = settings.llm.provider;
  const providerName = provider === 'anthropic' ? 'Anthropic' : 'OpenAI';
  const tasks = listedTasks(settings);
  const setTier = (task: LlmTask, tier: LlmTier) => update((s) => ({ ...s, llm: { ...s.llm, taskTiers: { ...s.llm.taskTiers, [task]: tier } } }));
  const setTaskModel = (task: LlmTask, model: string) =>
    update((s) => ({ ...s, llm: { ...s.llm, taskModels: { ...s.llm.taskModels, [task]: { anthropic: '', openai: '', ...s.llm.taskModels[task], [provider]: model } } } }));
  const monthly = tasks.reduce((sum, t) => sum + taskMonthlyUsd(settings, t), 0);
  const outlook = llmBudgetOutlook(settings);
  return (
    <>
      <h3>花费</h3>
      <div class="grid">
        <NumField
          label="每日大模型花费上限（美元，不含自动字幕）"
          value={settings.llm.dailyBudgetUsd}
          min={0.01}
          max={20}
          step={0.05}
          hint={spend ? `今天已用 $${spend.spentUsd.toFixed(3)}${spend.unconfirmedUsd > 0 ? `，另有 $${spend.unconfirmedUsd.toFixed(3)} 请求中断、按花了算` : ''}` : undefined}
          onChange={(v) => update((s) => ({ ...s, llm: { ...s.llm, dailyBudgetUsd: v } }))}
        />
      </div>
      {outlook.tight && (
        <p class="warn-text small" data-testid="llm-budget-tight">
          每日上限可能不够用：按典型用量一天约 ${outlook.dailyTypicalUsd.toFixed(2)}，而「{LLM_TASKS[outlook.biggest.task].label}」每次调用前要按最坏情况预扣 ${outlook.biggest.holdUsd.toFixed(2)}（实际通常约 ${outlook.biggest.typicalUsd.toFixed(3)}，多扣的调用完就退回）。照现在的上限 ${settings.llm.dailyBudgetUsd.toFixed(2)}，一天里靠后的几次调用会被拦下——那时会在原处明说"预算不够"、停止调用，不会悄悄换模型或跳过。想放开用，把上面的上限调高（比如 ${outlook.suggestUsd.toFixed(2)}）。这只是 TubeMuse 自己的上限；账户层面的总闸在服务方的控制台（Anthropic Console 的 spend limit）。
        </p>
      )}
      <label class="field">
        <span>省钱模型（{providerName}，留空 = 全部用上面的主模型）</span>
        <input
          class="input"
          data-testid="model-economy"
          value={settings.llm.economyModels[provider]}
          onChange={(e) => {
            const value = e.currentTarget.value.trim();
            update((s) => ({ ...s, llm: { ...s.llm, economyModels: { ...s.llm.economyModels, [provider]: value } } }));
          }}
        />
      </label>
      <div class="grid">
        {tasks.flatMap((task) => {
          const tier = taskTier(settings, task);
          const own = hasDedicatedModel(task);
          const tierField = (
            <label class="field">
              <span>{LLM_TASKS[task].label}</span>
              <select class="input" data-testid={`tier-${task}`} value={tier} onChange={(e) => setTier(task, e.currentTarget.value as LlmTier)}>
                {own && <option value="dedicated">专用模型（在旁边选）</option>}
                <option value="economy">省钱模型</option>
                <option value="main">主模型</option>
              </select>
              <span class="muted small" data-testid={`tier-note-${task}`}>
                {taskModel(settings, task).model}，每月约 ${taskMonthlyUsd(settings, task).toFixed(2)}
              </span>
            </label>
          );
          if (!own || tier !== 'dedicated') return [tierField];
          const current = (settings.llm.taskModels[task]?.[provider] ?? '').trim();
          const choices: readonly string[] = task === 'xContext' ? X_CONTEXT.modelChoices[provider] : task === 'xAuthor' ? X_CONTEXT.author.modelChoices[provider] : [];
          const fallback = DEFAULT_SETTINGS.llm.taskModels[task]?.[provider] ?? '';
          return [
            tierField,
            <label class="field">
              <span>
                {LLM_TASKS[task].label}的专用模型（{providerName}）
              </span>
              <select class="input" data-testid={`task-model-${task}`} value={current} onChange={(e) => setTaskModel(task, e.currentTarget.value)}>
                {choices.map((m) => (
                  <option value={m}>
                    {m}
                    {m === fallback ? '（默认）' : ''}
                  </option>
                ))}
                {current && !choices.includes(current) && <option value={current}>{current}</option>}
                <option value="">跟随主模型（{settings.llm.models[provider]}）</option>
              </select>
              <span class="muted small">
                {task === 'xContext'
                  ? `只有这一项用它，不影响别的任务。第一次点「解读」思考强度 ${X_CONTEXT.effort.first}；「重新解读」是深挖，同一个模型升到 ${X_CONTEXT.effort.deep}，不换更贵的模型。一次通常约 $${taskTypicalUsd(settings, task).toFixed(3)}，调用前最多预扣 $${taskHoldUsd(settings, task).toFixed(2)}。`
                  : task === 'xAuthor'
                    ? `只有这一项用它，不影响别的任务。它带着联网搜索：最多搜 ${X_CONTEXT.author.maxSearches} 次，每次另收 $${WEB_SEARCH_USD_PER_CALL[provider].toFixed(2)}，搜到的网页内容按输入计费。新查一位作者通常约 $${taskTypicalUsd(settings, task).toFixed(3)}，调用前最多预扣 $${xAuthorHoldUsd(settings).toFixed(2)}；${X_CONTEXT.author.cacheDays} 天内查过的作者不再搜、不再收费。`
                    : '只有这一项用它，不影响别的任务。'}
              </span>
            </label>,
          ];
        })}
      </div>
      <p class="muted small" data-testid="llm-monthly">
        按典型用量估算，这些任务每月约 ${monthly.toFixed(2)}（一天理解 5 句口令、写 1 份总结、整理 1 次热点、评 1 封 15 篇的邮件、调研 1 个故事、解读 5 条 X 帖子并新查 3 位作者的背景；实际花费看侧边栏顶部"AI $"）。每次调用前先按最坏情况预扣，超过上限就不发请求并告诉你。
      </p>
    </>
  );
}

/** Chrome 本地翻译的语言包：Chrome 要求第一次下载时有用户操作，所以放在这里让你点一下 */
function LocalTranslateSetup({ settings }: { settings: Settings }) {
  const translator = appCtx().translator;
  const [status, setStatus] = useState<string>();
  if (!translator)
    return (
      <p class="warn-text small" data-testid="local-translate-missing">
        {IS_FIREFOX ? 'Firefox 没有给扩展用的本地翻译接口' : '这个浏览器没有本地翻译（需要 Chrome 138 或更新版本）'}：第二行不会显示。想要译文的话改用大模型翻译。
      </p>
    );
  const s = settings.subtitles;
  const prepare = () => {
    setStatus('正在下载语言包，由 Chrome 存到本机…');
    translator.prepare(localPreparePairs(s.targetLang, s.altTargetLang)).then(
      (r) => setStatus(r.failed.length ? `准备好 ${r.ready} 组，这些没成功：${r.failed.join('、')}` : `准备好了 ${r.ready} 组语言`),
      (e: unknown) => setStatus(`没有下载成功：${e instanceof Error ? e.message : String(e)}`),
    );
  };
  return (
    <div class="row wrap">
      <button class="btn" data-testid="local-translate-prepare" onClick={prepare}>
        下载本地翻译语言包
      </button>
      <span class="muted small" data-testid="local-translate-status">
        {status ?? '第一次用之前点一下（Chrome 要求下载前由你确认），之后不用再管。Comet 等其他浏览器可能下载不了，那样请改用大模型翻译。'}
      </span>
    </div>
  );
}

function SubtitleSection({ id, settings, hasOpenAiKey, update }: { id: string; settings: Settings; hasOpenAiKey: boolean; update: (fn: (s: Settings) => Settings) => void }) {
  const s = settings.subtitles;
  const set = (patch: Partial<Settings['subtitles']>) => update((x) => ({ ...x, subtitles: { ...x.subtitles, ...patch } }));
  const { provider, model } = subtitleTranslationModel(settings);
  const fast = DEFAULT_SETTINGS.subtitles.translationModels[provider];
  const openai = s.asrEngine === 'openai';
  const llmTranslate = s.translate && s.translationEngine === 'llm';
  const perHour = hourlyEstimateUsd(openai ? s.asrModel : undefined, llmTranslate ? model : undefined);
  const priceKnown = (!openai || asrPrice(s.asrModel).known) && (!llmTranslate || llmPrice(model).known);
  const speechLangs = Object.entries(BROWSER_SPEECH_LANGS) as [BrowserSpeechLang, string][];
  const langOptions = Object.entries(SUBTITLE_LANGS) as [SubtitleLang, string][];
  return (
    <Section title="12. 自动字幕" id={id}>
      <p class="muted small">
        为没有原生字幕的 YouTube 视频生成双语字幕：播放时把这个视频的声音转成文字（音频不保存），再把每句译成第二语言，叠加显示在播放器里。字幕按视频时间存在本机，回看或拖回去时就是对齐的，也不会再花钱。
      </p>
      <label class="inline">
        <input type="checkbox" checked={s.enabled} onChange={(e) => set({ enabled: e.currentTarget.checked })} />
        启用自动字幕
      </label>
      <label class="inline">
        <input type="checkbox" data-testid="subtitle-autostart" checked={s.autoStartNoCaptions} onChange={(e) => set({ autoStartNoCaptions: e.currentTarget.checked })} />
        播放器显示"字幕不可用"时自动开始（默认关闭：字幕只在你从侧边栏"字幕"页或按 Alt+Shift+S 开启时生成）
      </label>
      <p class="small">
        <strong>转写方式（声音 → 文字）</strong>
      </p>
      <label class="inline">
        <input type="radio" name="asr-engine" checked={!openai} onChange={() => set({ asrEngine: 'browser' })} />
        {SPEECH_PLATFORM.hasCloud ? '浏览器识别（免费；边说边出字；只有 Google Chrome 能用）' : `浏览器识别（免费；边说边出字；${BROWSER_NAME} 只在本机识别，要先下载这个语言的本机语音模型，没有的语言用不了）`}
      </label>
      <label class="inline">
        <input type="radio" name="asr-engine" checked={openai} onChange={() => set({ asrEngine: 'openai' })} />
        OpenAI 转写（{s.asrModel}，约 ${asrPrice(s.asrModel).perMinute}/分钟；需要 OpenAI Key 与预付额度；字幕比说话晚几秒）
      </label>
      {openai && !hasOpenAiKey && <p class="warn-text small">需要 OpenAI API Key（在「1. 大模型」填写）：Anthropic 没有语音转文字接口。找片等其他功能可以继续用 Anthropic。</p>}
      {!openai && (
        <>
          <label class="field">
            <span>识别语言</span>
            <select class="input" data-testid="speech-lang" value={s.browserLang} onChange={(e) => set({ browserLang: e.currentTarget.value as BrowserSpeechLang })}>
              {speechLangs.map(([code, name]) => (
                <option value={code}>{name}</option>
              ))}
            </select>
            <span class="muted small">浏览器识别不能自动判断语言。"自动"时按视频的语言（YouTube 数据，每个新视频查一次，1 unit），中文按简体字识别；判断不了时用简体中文。在侧边栏"字幕"页可以给单个视频换语言。</span>
          </label>
          {SPEECH_PLATFORM.hasCloud && (
            <label class="inline">
              <input type="checkbox" checked={s.browserPreferLocal} onChange={(e) => set({ browserPreferLocal: e.currentTarget.checked })} />
              装了本地语音包时在本机识别（声音不离开电脑）；没装时用 Chrome 云端识别（声音由 Chrome 发往 Google）
            </label>
          )}
          {(s.browserPreferLocal || !SPEECH_PLATFORM.hasCloud) && <LocalSpeechPack lang={s.browserLang === 'auto' ? 'zh-CN' : s.browserLang} />}
        </>
      )}
      <div class="grid">
        <NumField
          label="每日预算（美元，按本地日）"
          value={s.dailyBudgetUsd}
          min={0.05}
          max={50}
          step={0.05}
          hint={`按当前设置，一小时连续说话的视频约 $${perHour.toFixed(2)}${priceKnown ? '' : '（有模型不在价目表里，按保守单价估算）'}`}
          onChange={(v) => set({ dailyBudgetUsd: v })}
        />
        {openai && (
          <label class="field">
            <span>语音转写模型（OpenAI）</span>
            <input class="input" value={s.asrModel} onChange={(e) => set({ asrModel: e.currentTarget.value.trim() || DEFAULT_SETTINGS.subtitles.asrModel })} />
            <span class="muted small">${asrPrice(s.asrModel).perMinute}/分钟{asrPrice(s.asrModel).known ? '' : '（未知模型，按保守单价估算）'}</span>
          </label>
        )}
      </div>
      <label class="inline">
        <input type="checkbox" checked={s.translate} onChange={(e) => set({ translate: e.currentTarget.checked })} />
        翻译成第二语言（双语字幕）
      </label>
      <div class="grid">
        <label class="field">
          <span>第二行译成</span>
          <select class="input" value={s.targetLang} onChange={(e) => set({ targetLang: e.currentTarget.value as SubtitleLang })}>
            {langOptions.map(([code, name]) => (
              <option value={code}>{name}</option>
            ))}
          </select>
        </label>
        <label class="field">
          <span>原文已是这种语言时改译成</span>
          <select class="input" value={s.altTargetLang} onChange={(e) => set({ altTargetLang: e.currentTarget.value as SubtitleLang })}>
            {langOptions.map(([code, name]) => (
              <option value={code}>{name}</option>
            ))}
          </select>
        </label>
      </div>
      <p class="small">
        <strong>翻译方式（第二行）</strong>
      </p>
      <label class="inline">
        <input type="radio" name="translate-engine" data-testid="subtitle-engine-local" checked={s.translationEngine === 'local'} onChange={() => set({ translationEngine: 'local' })} />
        {IS_FIREFOX ? '浏览器本地翻译（只有 Chrome 有；Firefox 没有给扩展用的接口，选了第二行也不会显示）' : 'Chrome 本地翻译（免费；字幕文字不离开电脑；质量一般，语言包由 Chrome 下载）'}
      </label>
      <label class="inline">
        <input type="radio" name="translate-engine" data-testid="subtitle-engine-llm" checked={s.translationEngine === 'llm'} onChange={() => set({ translationEngine: 'llm' })} />
        大模型翻译（按量计费，算进上面的字幕预算；带上下文，质量更好）
      </label>
      {s.translationEngine === 'local' && <LocalTranslateSetup settings={settings} />}
      {s.translationEngine === 'llm' && (<label class="field">
        <span>字幕翻译模型（{provider === 'anthropic' ? 'Anthropic' : 'OpenAI'}，跟随「1. 大模型」当前选择的提供商）</span>
        <input
          class="input"
          data-testid="subtitle-model"
          placeholder={`留空 = 用 ${settings.llm.models[provider]}`}
          value={s.translationModels[provider]}
          onChange={(e) => set({ translationModels: { ...s.translationModels, [provider]: e.currentTarget.value.trim() } })}
        />
        <span class="muted small">
          当前：{model}（${llmPrice(model).input}/${llmPrice(model).output} 每百万 token 输入/输出{llmPrice(model).known ? '' : '，未知模型按保守单价估算'}）。每句字幕都要调用一次，模型越快字幕出得越早。
          {model !== fast && (
            <>
              {' '}
              <button class="btn link small" onClick={() => set({ translationModels: { ...s.translationModels, [provider]: fast } })}>
                改回默认的 {fast}（更快、更省：一小时约 ${hourlyEstimateUsd(s.asrModel, fast).toFixed(2)}）
              </button>
            </>
          )}
        </span>
      </label>)}
      <div class="grid">
        <NumField label="字号倍数" value={s.fontScale} min={0.6} max={2} step={0.1} onChange={(v) => set({ fontScale: v })} />
      </div>
      <label class="inline">
        <input type="checkbox" checked={s.showSource} onChange={(e) => set({ showSource: e.currentTarget.checked })} />
        显示原文（关掉后只显示译文；没有译文时仍显示原文）
      </label>
      <p class="muted small">
        浏览器识别：声音交给浏览器自带的语音识别，扩展自己不发送音频。OpenAI 转写：发给 OpenAI 的只有这几秒音频与前几句转写文字（帮助连贯）。选大模型翻译时，发给翻译模型的只有当前这句和前三句的文字与目标语言；本地翻译不发送任何内容。都不含视频 ID、标题、频道或你的账号信息。花费在侧边栏顶部"字幕 $"实时显示，到每日预算立即停止并提示。
      </p>
    </Section>
  );
}

/** 从侧边栏存成默认的语言可能不在 MULTI_CC_LANGS 里（例如菲律宾语 fil）：用浏览器自带的语言名 */
function ccLangName(code: string): string {
  const known = (MULTI_CC_LANGS as Record<string, string>)[code];
  if (known) return known;
  try {
    return new Intl.DisplayNames(['zh-CN'], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

function MultiCaptionSection({ id, settings, update }: { id: string; settings: Settings; update: (fn: (s: Settings) => Settings) => void }) {
  const s = settings.multiCaptions;
  const set = (patch: Partial<Settings['multiCaptions']>) => update((x) => ({ ...x, multiCaptions: { ...x.multiCaptions, ...patch } }));
  const langs = s.langs;
  const move = (i: number, d: number) => {
    const next = [...langs];
    [next[i], next[i + d]] = [next[i + d]!, next[i]!];
    set({ langs: next });
  };
  const addable = Object.keys(MULTI_CC_LANGS).filter((c) => !langs.includes(c));
  return (
    <Section title="13. 多语字幕" id={id}>
      <p class="muted small">
        把视频自带的几种 YouTube 字幕（CC）同时叠在播放器里，一种语言一行，各按自己的时间轴对准播放进度；全屏、剧场模式自动放大。显示期间暂时关掉 YouTube 原生字幕，关闭时恢复。免费，不经过大模型。
      </p>
      <label class="inline">
        <input type="checkbox" checked={s.enabled} onChange={(e) => set({ enabled: e.currentTarget.checked })} />
        启用多语字幕
      </label>
      <label class="inline">
        <input type="checkbox" data-testid="multicc-autoshow" checked={s.autoShow} onChange={(e) => set({ autoShow: e.currentTarget.checked })} />
        有 YouTube 字幕的视频自动显示（默认关闭：只在你从侧边栏"字幕"页或按 Alt+Shift+C 开启时显示）
      </label>
      <label class="inline">
        <input type="checkbox" data-testid="multicc-autotranslate" checked={s.autoTranslate} onChange={(e) => set({ autoTranslate: e.currentTarget.checked })} />
        视频没有你选的语言时，用 YouTube 自带的自动翻译补上（行首标"机翻"；"视频原声语言"不用翻译补）
      </label>
      <p class="small">
        <strong>显示的语言（从上到下，最多 {MULTI_CC.maxLines} 种）</strong>
      </p>
      <ol class="cc-order" data-testid="multicc-lang-order">
        {langs.map((code, i) => (
          <li>
            <div class="row">
              <span>{ccLangName(code)}</span>
              <span class="muted small">{code === ORIGINAL ? '按 YouTube 自动生成字幕的语言判断；没有时查 YouTube 数据里写的原声语言' : code}</span>
              <button class="icon-btn" aria-label={`上移 ${ccLangName(code)}`} disabled={i === 0} onClick={() => move(i, -1)}>
                ↑
              </button>
              <button class="icon-btn" aria-label={`下移 ${ccLangName(code)}`} disabled={i === langs.length - 1} onClick={() => move(i, 1)}>
                ↓
              </button>
              <button class="icon-btn" aria-label={`去掉 ${ccLangName(code)}`} disabled={langs.length <= 1} onClick={() => set({ langs: langs.filter((_, j) => j !== i) })}>
                ✕
              </button>
            </div>
          </li>
        ))}
      </ol>
      {langs.length < MULTI_CC.maxLines && (
        <label class="field">
          <span>添加一种语言</span>
          <select class="input" data-testid="multicc-add-lang" value="" onChange={(e) => e.currentTarget.value && set({ langs: [...langs, e.currentTarget.value] })}>
            <option value="">选择…</option>
            {addable.map((c) => (
              <option value={c}>{ccLangName(c)}</option>
            ))}
          </select>
        </label>
      )}
      <div class="grid">
        <NumField label="字号倍数" value={s.fontScale} min={0.6} max={2} step={0.1} onChange={(v) => set({ fontScale: v })} />
      </div>
      <p class="muted small">
        字幕来自 YouTube 播放页自己的字幕接口（复用播放器的请求，只换语言参数），只存在那个标签页的内存里；不经过 TubeMuse 后台、不发给大模型、不进导出。侧边栏"字幕"页可以给单个视频另选语言、调顺序，调好后可以一键存成这里的默认。
      </p>
    </Section>
  );
}

render(<App />, document.getElementById('app')!);
