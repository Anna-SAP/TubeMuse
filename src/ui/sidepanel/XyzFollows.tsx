// 小宇宙"关注的节目"（DECISIONS §94）：名单里每个节目最新的几集（标题 + 发布日期），打开「小宇宙」页就能看到，不用先打开小宇宙。
// 内容来自小宇宙的公开节目页（services/xyz-follow-service.ts 读，不带 Cookie）；名单和读到的内容只存在本机。
// 只展示取出来的标题和时间（文字），不渲染节目页里的任何 HTML。
// 今天发布的单集整行（日期 + 标题）显示为宝蓝色（DECISIONS §109）："今天"就是顶部日期栏的那个本机日期，开着过了零点跟着换。

import { useEffect, useRef, useState } from 'preact/hooks';
import { XYZ_FOLLOW } from '../../config/defaults';
import { civilDayKey } from '../../core/lunar';
import { dayKey, formatDateTime, formatRelative } from '../../core/time';
import { episodeUrl, podcastUrl } from '../../core/xyz';
import { followDue, followLabel, latestFetchedAt, type XyzFollow, type XyzFollowFailure, type XyzFollowFeed } from '../../core/xyz-follow';
import { stores } from '../../services/repo';
import { addXyzFollow, refreshXyzFollows, removeXyzFollow, type XyzFollowRefreshOptions } from '../../services/xyz-follow-service';
import { appCtx, asAppError, useStore } from '../shared/app';
import { Notice } from '../shared/components';
import { useToday } from './today';

type Note = { kind: 'warn' | 'ok'; text: string; hint?: string };

function FollowItem({
  p,
  feed,
  failure,
  busy,
  manage,
  todayKey,
  onRemove,
}: {
  p: XyzFollow;
  feed: XyzFollowFeed | undefined;
  failure: XyzFollowFailure | undefined;
  busy: boolean;
  manage: boolean;
  /** 本机的今天（YYYY-MM-DD），和顶部日期栏是同一天 */
  todayKey: string;
  onRemove: () => void;
}) {
  const ctx = appCtx();
  const label = followLabel(p, feed);
  return (
    <li class="xyz-follow" data-testid="xyz-follow" data-pid={p.pid}>
      <div class="xyz-follow-head">
        <a class="xyz-follow-name" href={podcastUrl(p.pid)} target="_blank" rel="noopener noreferrer" title="在小宇宙打开节目页" data-testid="xyz-follow-name">
          {label}
        </a>
        {feed?.title && feed.title !== label && <span class="muted small xyz-follow-title">{feed.title}</span>}
        {manage && (
          <button class="btn link small" data-testid="xyz-follow-remove" onClick={onRemove}>
            移除
          </button>
        )}
      </div>
      {failure && (
        <p class="warn-text small" data-testid="xyz-follow-error">
          没有更新{feed ? `（下面是${formatRelative(feed.fetchedAt, ctx.now())}读到的）` : ''}：{failure.message}
          {failure.hint ? `。${failure.hint}` : ''}
        </p>
      )}
      {feed ? (
        feed.episodes.length ? (
          <ol class="xyz-follow-eps">
            {feed.episodes.map((e) => {
              const date = dayKey(e.pubAt, ctx.timeZone);
              // 比的就是这一行显示出来的日期：和顶部的日期是同一天才算今天发布
              const today = date === todayKey;
              return (
                <li class={today ? 'xyz-follow-today' : undefined} data-testid="xyz-follow-episode" data-today={today ? 'true' : undefined}>
                  <time class="xyz-follow-date" dateTime={new Date(e.pubAt).toISOString()} title={`${today ? '今天发布：' : '发布于 '}${formatDateTime(e.pubAt, ctx.timeZone)}（${formatRelative(e.pubAt, ctx.now())}）`}>
                    {date}
                  </time>
                  {/* 退到结构化摘要时没有单集 ID：只能链到节目页 */}
                  <a class="xyz-follow-ep" href={e.eid ? episodeUrl(e.eid) : podcastUrl(p.pid)} target="_blank" rel="noopener noreferrer">
                    {e.title}
                  </a>
                </li>
              );
            })}
          </ol>
        ) : (
          <p class="muted small">这个节目的节目页上还没有单集。</p>
        )
      ) : (
        !failure && <p class="muted small">{busy ? '读取中…' : '还没有读取：点"刷新"。'}</p>
      )}
    </li>
  );
}

export function XyzFollowsPanel() {
  const ctx = appCtx();
  const settings = useStore(stores.settings);
  const state = useStore(stores.xyzFollows);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>();
  const [manage, setManage] = useState(false);
  const [link, setLink] = useState('');
  const [name, setName] = useState('');
  const autoTried = useRef(false);
  const todayKey = civilDayKey(useToday());

  const enabled = !!settings?.xyz.enabled;
  const auto = enabled && !!settings?.xyz.followAutoRefresh;
  const loaded = !!state && !!settings;

  const refresh = async (opts: XyzFollowRefreshOptions, quiet: boolean) => {
    setBusy(true);
    if (!quiet) setNote(undefined);
    try {
      const r = await refreshXyzFollows(ctx, opts);
      if (r.stopped) setNote({ kind: 'warn', text: `这一轮没有读完：${r.stopped}。${r.skipped ? `还有 ${r.skipped} 个节目没读，` : ''}过一会儿再点"刷新"。` });
      else if (!quiet && !opts.only) setNote(r.failed ? { kind: 'warn', text: `更新了 ${r.updated} 个节目，${r.failed} 个没读到（原因写在各自下面）。` } : { kind: 'ok', text: `已更新 ${r.updated} 个节目。` });
    } catch (e) {
      const err = await asAppError(e);
      setNote({ kind: 'warn', text: err.message, ...(err.hint ? { hint: err.hint } : {}) });
    } finally {
      setBusy(false);
    }
  };

  // 打开这一页时自动更新一次：只读该读的（过了缓存时间的、还没读过的），都新鲜就一个请求都不发
  useEffect(() => {
    if (!loaded || !auto || autoTried.current) return;
    autoTried.current = true;
    if (state.podcasts.some((p) => followDue(state, p.pid, ctx.now()))) void refresh({}, true);
  }, [loaded, auto]);

  if (!state || !settings) return null;

  const add = async (ev: Event) => {
    ev.preventDefault();
    setNote(undefined);
    try {
      const pid = await addXyzFollow(ctx, link, name);
      setLink('');
      setName('');
      if (enabled) await refresh({ only: pid, force: true }, false);
    } catch (e) {
      const err = await asAppError(e);
      setNote({ kind: 'warn', text: err.message, ...(err.hint ? { hint: err.hint } : {}) });
    }
  };

  const setAuto = (on: boolean) => void stores.settings.update(ctx.kv, ctx.locker, (s) => ({ ...s, xyz: { ...s.xyz, followAutoRefresh: on } }));
  const latest = latestFetchedAt(state);
  const host = new URL(ctx.endpoints.xyzWeb).host;

  return (
    <section class="panel xyz-follows" data-testid="xyz-follows">
      <div class="xyz-follows-head">
        <h2>关注的节目</h2>
        <span class="muted small" data-testid="xyz-follows-updated">
          {busy ? '正在更新…' : latest ? `更新于 ${formatRelative(latest, ctx.now())}` : ''}
        </span>
        <button class="btn small" data-testid="xyz-follows-refresh" disabled={busy || !enabled || !state.podcasts.length} onClick={() => void refresh({ force: true }, false)}>
          刷新
        </button>
        <button class="btn link small" aria-expanded={manage} data-testid="xyz-follows-manage" onClick={() => setManage(!manage)}>
          {manage ? '完成' : '管理'}
        </button>
      </div>
      {!enabled && <p class="muted small">小宇宙功能已在设置中关闭：不再更新，下面是之前读到的。</p>}
      {note && (
        <Notice kind={note.kind} onClose={() => setNote(undefined)}>
          <span data-testid="xyz-follows-note">{note.text}</span>
          {note.hint && <div class="muted small">{note.hint}</div>}
        </Notice>
      )}
      {manage && (
        <form class="xyz-follow-add" onSubmit={(e) => void add(e)}>
          <input class="input" data-testid="xyz-follow-link" placeholder="粘贴节目页链接（…/podcast/…）" aria-label="节目页链接" value={link} onInput={(e) => setLink(e.currentTarget.value)} />
          <input
            class="input xyz-follow-name-input"
            data-testid="xyz-follow-newname"
            placeholder="显示的名称（可不填）"
            aria-label="显示的名称"
            maxLength={XYZ_FOLLOW.nameMaxChars}
            value={name}
            onInput={(e) => setName(e.currentTarget.value)}
          />
          <button class="btn primary small" type="submit" data-testid="xyz-follow-add" disabled={busy || !link.trim()}>
            添加
          </button>
        </form>
      )}
      {state.podcasts.length ? (
        <ul class="xyz-follow-list" data-testid="xyz-follow-list">
          {state.podcasts.map((p) => (
            <FollowItem key={p.pid} p={p} feed={state.feeds[p.pid]} failure={state.failures[p.pid]} busy={busy} manage={manage} todayKey={todayKey} onRemove={() => void removeXyzFollow(ctx, p.pid)} />
          ))}
        </ul>
      ) : (
        <p class="muted small">名单是空的：点"管理"，粘贴小宇宙节目页的链接添加。</p>
      )}
      <label class="inline small xyz-follows-auto">
        <input type="checkbox" checked={!!settings.xyz.followAutoRefresh} disabled={!enabled} data-testid="xyz-follows-auto" onChange={(e) => setAuto(e.currentTarget.checked)} />
        打开这一页时自动更新（{XYZ_FOLLOW.cacheMinutes} 分钟内读过的不再读）
      </label>
      <p class="muted small" data-testid="xyz-follows-source">
        每个节目列最新 {XYZ_FOLLOW.episodesShown} 集，日期是发布日期；今天发布的显示为宝蓝色。内容来自小宇宙的公开节目页（{host}/podcast/…）：每个节目一次请求，只发节目 ID，不带 Cookie、不用你的小宇宙账号；读到的只存在本机。这份名单只在 TubeMuse
        里，和你在小宇宙 App 里的订阅互不相干——TubeMuse 不会替你在小宇宙上订阅或取消订阅。
      </p>
    </section>
  );
}
