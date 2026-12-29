// 设置页「26. 跨浏览器同步」（2026-12-26 新增，用户要求，见 DECISIONS §146）：连的是哪个 Google 账号、同步到哪一步、上次成功、为什么没成，
// 开启 / 立即同步 / 断开；换了账号时请你选；两边改得不一样的请你挑。
// 这一页只显示状态、发一条消息，活都在后台做：中途关掉页面也不影响。

import { useEffect, useState } from 'preact/hooks';
import type { AppError } from '../../services/errors';
import { formatDateTime } from '../../core/time';
import { sendCloudOp, type CloudOp } from '../../services/cloud-sync-service';
import { stores, type CloudSyncState } from '../../services/repo';
import { appCtx, asAppError, requestYouTubeConnect, useStore } from '../shared/app';
import { ErrorBox, Notice, Spinner } from '../shared/components';

/** 正在同步的标记最多信这么久：后台中途被关掉时它不会自己清 */
const RUNNING_MAX_MS = 180_000;
const isRunning = (st: CloudSyncState): boolean => st.runningAt !== undefined && Date.now() - st.runningAt < RUNNING_MAX_MS;

/** 做完以后按钮上写"已同步"写多久 */
const DONE_MS = 2500;

/**
 * 标题栏里的「立即同步」（DECISIONS §155）：和下面那一节里的按钮发同一条消息、看同一份状态，标题栏吸顶，翻到哪儿都点得到。
 * 没开启同步时不出现；没成功、或停下来等你选时，旁边写一句，点了到那一节看原因。
 */
export function CloudNow({ onError }: { onError: (e: AppError | undefined) => void }) {
  const st = useStore(stores.cloudSync);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), DONE_MS);
    return () => clearTimeout(timer);
  }, [done]);
  // 后来又同步成了（自动的，或者在下面那一节里点的）：不再写着"没同步成"
  useEffect(() => setFailed(false), [st?.lastOkAt]);
  if (!st?.enabled) return null;
  const running = busy || isRunning(st);
  const problem = st.other ? '同步停下了' : !running && (failed || st.error) ? '没同步成' : undefined;
  const sync = async (): Promise<void> => {
    setBusy(true);
    setDone(false);
    setFailed(false);
    onError(undefined);
    try {
      await sendCloudOp({ op: 'sync' });
      setDone(true);
    } catch (e) {
      setFailed(true);
      onError(await asAppError(e));
    } finally {
      setBusy(false);
    }
  };
  /** 后台没应答的，原因写在页顶；别的都在「跨浏览器同步」那一节里 */
  const why = (): void => {
    const section = document.getElementById('cloud');
    const bar = document.querySelector<HTMLElement>('.options > .top');
    window.scrollTo({ top: failed && !st.error ? 0 : window.scrollY + (section?.getBoundingClientRect().top ?? 0) - (bar?.offsetHeight ?? 0) - 8 });
  };
  return (
    <div class="top-sync">
      {problem && (
        <button class="btn link small warn-text" title="点一下，看原因和怎么办" data-testid="cloud-top-why" onClick={why}>
          {problem}
        </button>
      )}
      <button class="btn" disabled={running || !!st.other} data-testid="cloud-now-top" onClick={() => void sync()}>
        {running ? '正在同步…' : done && !problem ? '已同步' : '立即同步'}
      </button>
    </div>
  );
}

export function CloudSync() {
  const st = useStore(stores.cloudSync);
  const notes = useStore(stores.cloudNotes);
  const auth = useStore(stores.youtubeAuth);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppError>();
  const [confirmMerge, setConfirmMerge] = useState(false);
  const [name, setName] = useState<string>();
  useEffect(() => {
    void sendCloudOp({ op: 'open' }).catch(() => undefined);
  }, []);
  if (!st) return null;
  const { timeZone } = appCtx();
  const at = (t: number): string => formatDateTime(t, timeZone);
  const act = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
    } catch (e) {
      setError(await asAppError(e));
    } finally {
      setBusy(false);
    }
  };
  const send = (op: CloudOp): Promise<void> => act(() => sendCloudOp(op));
  const running = busy || isRunning(st);
  const who = (a: { email: string; name: string } | undefined): string => (a ? a.email || a.name || '（Google 没有给出邮箱）' : '');
  const clashes = Object.values(notes ?? {}).flatMap((n) => n?.clashes ?? []);
  const hidden = Object.values(notes ?? {}).reduce((n, x) => n + (x?.hidden ?? 0), 0);
  const browsers = Object.entries(st.devices ?? {}).sort(([, a], [, b]) => b.at - a.at);
  const browser = (dev: string): string => (dev === st.dev ? `这个浏览器（${st.label || '没有起名'}）` : st.devices?.[dev]?.label || '另一个浏览器');

  const status = !st.enabled
    ? '没有开启'
    : st.other
      ? '停下了，等你选'
      : running
        ? '正在同步…'
        : st.error
          ? '上次没有成功'
          : st.lastOkAt
            ? '已同步'
            : '还没同步过';

  return (
    <div data-testid="cloud-sync">
      <p class="muted small">
        开启后，找片、豆瓣、小红书、B 站、小宇宙、Suno、QQ 音乐和术语表的记录，在登录同一个 Google 账号的各个浏览器里自动保持一致：新增、修改、删除都会传过去。数据放在<strong>你自己的 Google Drive</strong>里一个只有 TubeMuse 看得见的应用数据文件夹，不经过别的服务器；本机的一份仍是主的，断网、没登录都照常用，联网后再补上。
        不同步的：Muse、API Key 和各种令牌、设置、观看记录、字幕与转写、缓存、花费记录。
      </p>
      <dl class="kv">
        <dt>Google 账号</dt>
        <dd data-testid="cloud-account">{st.account ? who(st.account) : <span class="muted">还没有连接</span>}</dd>
        <dt>状态</dt>
        <dd data-testid="cloud-status">{status}</dd>
        <dt>最近成功</dt>
        <dd data-testid="cloud-last-ok">{st.lastOkAt ? at(st.lastOkAt) : <span class="muted">还没有</span>}</dd>
        {st.enabled && (
          <>
            <dt>这个浏览器叫</dt>
            <dd>
              <input
                class="input"
                aria-label="这个浏览器叫什么"
                maxLength={40}
                data-testid="cloud-label"
                value={name ?? st.label ?? ''}
                onInput={(e) => setName(e.currentTarget.value)}
                onChange={(e) => void send({ op: 'rename', label: e.currentTarget.value }).then(() => setName(undefined))}
              />
            </dd>
          </>
        )}
        {st.enabled && browsers.length > 0 && (
          <>
            <dt>一起同步的</dt>
            <dd data-testid="cloud-browsers">
              {browsers.map(([dev, d]) => (
                <div key={dev}>
                  {d.label || '没有起名的浏览器'} <span class="muted small">最近上传 {at(d.at)}</span>
                </div>
              ))}
            </dd>
          </>
        )}
      </dl>

      {running && <Spinner label="正在和 Google Drive 同步…" />}
      {error && <ErrorBox error={error} onClose={() => setError(undefined)} />}
      {st.enabled && !st.other && st.error && !running && (
        <Notice kind="warn">
          <div data-testid="cloud-error">
            <strong>{st.error.message}</strong>
            {st.error.hint && <div class="muted">{st.error.hint}</div>}
            <div class="muted small">
              {at(st.error.at)}
              {st.nextAt && !st.error.fix ? `，${at(st.nextAt)} 以后自动再试` : ''}。本机的记录都在，照常用。
            </div>
          </div>
        </Notice>
      )}
      {st.enabled &&
        st.problems?.map((p) => (
          <Notice kind="warn" key={p}>
            <span data-testid="cloud-problem">{p}</span>
          </Notice>
        ))}

      {st.enabled && st.other && (
        <div class="danger-zone" data-testid="cloud-switch">
          <p>
            现在授权的是 <strong data-testid="cloud-other">{who(st.other)}</strong>，这个浏览器里的记录是和 <strong>{who(st.account)}</strong> 同步的。<strong>先停下了，两边都没有传任何东西。</strong>要怎么办？
          </p>
          <div class="row wrap">
            <button class="btn primary" disabled={busy} data-testid="cloud-back" onClick={() => void act(requestYouTubeConnect)}>
              换回 {who(st.account)}
            </button>
            <button class="btn" disabled={busy} data-testid="cloud-separate" onClick={() => void send({ op: 'account', choice: 'separate', to: st.other!.id })}>
              两个账号各存各的
            </button>
            <button class="btn" disabled={busy} data-testid="cloud-merge" onClick={() => setConfirmMerge(true)}>
              并进新账号…
            </button>
          </div>
          <p class="muted small">
            <strong>各存各的：</strong>现在这些记录先收在本机（换回来时原样拿出来），这里换成新账号自己的，新账号没有就从空的开始。
            <br />
            <strong>并进新账号：</strong>现在这些记录会上传到新账号的 Google Drive，和那边已有的合在一起。原来账号里的那份不动。
          </p>
          {confirmMerge && (
            <div class="row wrap">
              <span>把这个浏览器里的全部记录传给 {who(st.other)}，确定吗？</span>
              <button
                class="btn danger"
                disabled={busy}
                data-testid="cloud-merge-yes"
                onClick={() => {
                  setConfirmMerge(false);
                  void send({ op: 'account', choice: 'merge', to: st.other!.id });
                }}
              >
                确定并入
              </button>
              <button class="btn" onClick={() => setConfirmMerge(false)}>
                取消
              </button>
            </div>
          )}
        </div>
      )}

      <div class="row wrap">
        {!st.enabled ? (
          <button class="btn primary" disabled={busy} data-testid="cloud-enable" onClick={() => void send({ op: 'enable' })}>
            {st.account ? '重新开启同步' : '开启同步'}
          </button>
        ) : (
          <>
            {st.error?.fix === 'connect' && !st.other && (
              <button class="btn primary" disabled={busy} data-testid="cloud-reconnect" onClick={() => void act(requestYouTubeConnect)}>
                重新授权
              </button>
            )}
            <button class="btn" disabled={running || !!st.other} data-testid="cloud-now" onClick={() => void send({ op: 'sync' })}>
              立即同步
            </button>
            <button class="btn" disabled={busy} data-testid="cloud-disable" onClick={() => void send({ op: 'disable' })}>
              断开同步
            </button>
          </>
        )}
      </div>
      {!st.enabled && (
        <p class="muted small">
          第一次开启时两边现有的记录会合在一起，不会互相覆盖；开启前可以先在「17. 数据」导出一份备份。会弹出 Google 的授权窗口，多要一项权限："查看和管理自己在 Google 云端硬盘中的配置数据"（只够读写 TubeMuse 自己的文件夹，看不到你 Drive 里别的文件），要勾上。
          同步和 YouTube 用的是同一份授权：选你平时连接 YouTube 的那个账号，两个浏览器选同一个；设置页「2. YouTube 账号」里也要填同一个 Google Cloud 项目的 Client ID。
        </p>
      )}
      <p class="muted small">
        断开同步只是停下：本机的记录和 Drive 里的那份都留着，Google 授权也不收回。
        {auth?.refreshExpiresAt || (st.enabled && auth?.refreshToken) ? ' Google Cloud 里的应用如果还是"测试"状态，授权 7 天到期，同步会停到你在这个浏览器里重新授权；发布成"正式版"就没有这个限制（见 README）。' : ''}
      </p>

      {clashes.length > 0 && (
        <div data-testid="cloud-clashes">
          <h4>两边改得不一样的（{clashes.length}）</h4>
          <p class="muted small">两个浏览器在还没互相同步时改了同一条。现在用的是标着"在用"的那一份，另一份没有丢；想换就点它，两边都会跟着变。</p>
          {clashes.map((c) => (
            <div class="card" key={`${c.collection}/${c.key}`} data-testid="cloud-clash">
              <strong>{c.title || '（没有标题）'}</strong> <span class="muted small">{c.label}</span>
              {c.sides.map((s) => (
                <div class="row wrap" key={s.id}>
                  <button class={`btn small${s.current ? ' primary' : ''}`} disabled={busy} data-testid="cloud-side" onClick={() => void send({ op: 'settle', collection: c.collection, key: c.key, side: s.id })}>
                    {s.current ? '保持' : '改用'}：{s.text}
                  </button>
                  <span class="muted small">
                    {s.current ? '在用，' : ''}
                    {browser(s.dev)}
                    {s.at > 0 ? `，${at(s.at)}` : ''}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
      {hidden > 0 && <p class="muted small">有 {hidden} 条因为超过了这一类的上限，只留在 Google Drive 里，这里没有显示；删掉一些旧的就会出现。</p>}
    </div>
  );
}
