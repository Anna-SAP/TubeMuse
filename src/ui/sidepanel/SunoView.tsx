// Suno（2026-12-05 新增，见 DECISIONS §98）：
// 当前标签页是 Suno（suno.com）时，上面显示播放条上的这首歌（封面、标题、作者、时长、歌曲 ID 前几位，在放还是停着），
// 一键"收藏这首"；收藏按歌曲 ID 记，同名的几个版本分开收、分开显示。下面是收藏的歌：按标签、关键词筛选，加减标签，
// 改名 / 删除标签，移出（可撤销），点标题在新标签页打开这首歌的 Suno 页面播放。
// 当前标签页是一首歌自己的页面（/song/<ID>）时，卡片下面有「⬇ 下载歌词（.txt）」：把这个歌曲页上的歌词存成"歌名 lyrics.txt"
// （2026-12-18 新增，DECISIONS §113；只取歌词文字，不涉及音频；歌词在页面上折叠着时页面脚本替你点一下"… More"展开，展不开就照实说，不存半截）。
// 旁边是「⬇ 下载 Style（.txt）」：把这一页"Styles"那一栏的全文原样存成"歌名 Style.txt"（2026-12-31 新增，DECISIONS §160；截断着时
// 替你点一下 Styles 自己末尾的"… More"，展不开、认不出就照实说，不存半截）。
// 最下面是收藏的导出 / 导入（FavoritesBackup.tsx，DECISIONS §99）：换浏览器时把收藏带过去。
// 只读写本机存储，不联网（封面是 <img> 从 Suno 的图片 CDN 加载）；不会在 Suno 上点赞、收藏或下载。

import { useEffect, useState } from 'preact/hooks';
import {
  SUNO_MSG,
  filterSuno,
  parseSunoOp,
  sanitizeSunoTabState,
  shortSunoId,
  sunoCoverThumb,
  sunoHandleUrl,
  sunoMissingInfo,
  sunoSongUrl,
  sunoTagCounts,
  sunoTitleCounts,
  sunoVersions,
  type SunoNowPlaying,
  type SunoSavedSong,
  type SunoSongInput,
} from '../../core/suno';
import { parseSunoLyricsReply, type SunoLyricsResult } from '../../core/suno-lyrics';
import { parseSunoStyleReply, type SunoStyleResult } from '../../core/suno-style';
import { formatDuration } from '../../core/time';
import { applySuno } from '../../services/suno-service';
import { stores } from '../../services/repo';
import { appCtx, useStore } from '../shared/app';
import { Notice } from '../shared/components';
import { downloadText } from '../shared/download';
import { useActiveTabState } from '../shared/tab-state';
import { TagChips, TagEditor, TagFilterBar, TagManager } from '../shared/tags';
import { FavoritesBackup } from './FavoritesBackup';

async function run(raw: Record<string, unknown>): Promise<string | undefined> {
  const op = parseSunoOp(raw);
  if (!op) return raw.op === 'save' ? '这首歌的信息认不出来：刷新 Suno 页面后再试' : '这个标签名不能用：去掉 # 和空白后是空的';
  const r = await applySuno(appCtx(), op);
  return r.ok ? undefined : r.error;
}

function Cover({ s }: { s: SunoSongInput }) {
  const [failed, setFailed] = useState(false);
  if (!s.cover || failed) return <div class="suno-cover suno-cover-empty" aria-hidden="true">♪</div>;
  return <img class="suno-cover" src={sunoCoverThumb(s.cover)} alt="" width={48} height={48} loading="lazy" referrerpolicy="no-referrer" onError={() => setFailed(true)} />;
}

/** 作者、时长、歌曲 ID 前几位：同名的几个版本靠时长、ID（和封面）分开 */
function Meta({ s }: { s: SunoSongInput }) {
  return (
    <>
      {s.author &&
        (s.handle ? (
          <a href={sunoHandleUrl(s.handle)} target="_blank" rel="noopener noreferrer" class="bili-up" data-testid="suno-author">
            {s.author}
          </a>
        ) : (
          <span data-testid="suno-author">{s.author}</span>
        ))}
      {s.duration !== undefined && <span data-testid="suno-duration">时长 {formatDuration(Math.round(s.duration))}</span>}
      <span class="suno-id" title={`歌曲 ID：${s.id}`} data-testid="suno-id">
        ID {shortSunoId(s.id)}
      </span>
    </>
  );
}

/** 当前标签页是 Suno：播放条上的这首，一键收藏 */
function Current({ s, onTag }: { s: SunoNowPlaying; onTag: (t: string) => void }) {
  const state = useStore(stores.suno);
  const [error, setError] = useState<string>();
  const item = state?.songs[s.id];
  const { playing: _playing, ...song } = s;
  // 收藏时缺的（多半是时长：音频还没载入）这次读到了：补上，标题、标签、收藏时间不动
  const fill = !!item && sunoMissingInfo(item, song);
  useEffect(() => {
    if (!fill || !item) return;
    void run({ op: 'save', song: { ...song, title: item.title }, tags: [] }).then((e) => e && setError(e));
  }, [fill, s.id]);
  if (!state) return null;
  const others = sunoVersions(sunoTitleCounts(state), s.title) - (item ? 1 : 0);
  const save = async (tags: string[] = []) => {
    const e = await run({ op: 'save', song, tags });
    setError(e);
    return e;
  };
  return (
    <section class="panel bili-current" data-testid="suno-current" data-id={s.id}>
      <div class="muted small">{s.playing ? '▶ 正在播放' : '播放条上（没在放）'}</div>
      <div class="suno-row">
        <Cover s={s} />
        <div class="suno-body">
          <span class="xhs-title" data-testid="suno-current-title">
            {s.title || '（标题还没读到）'}
          </span>
          <div class="muted small xhs-meta">
            <Meta s={s} />
          </div>
        </div>
      </div>
      <div class="xhs-tags">
        {item ? (
          <>
            <button class="btn small" data-testid="suno-unsave" title="移出 TubeMuse 收藏（不影响 Suno 上的任何东西）" onClick={() => void run({ op: 'remove', id: s.id }).then(setError)}>
              ★ 已收藏
            </button>
            <TagChips tags={item.tags} onPick={onTag} onRemove={(t) => void run({ op: 'tags', id: s.id, add: [], remove: [t] }).then(setError)} />
            <TagEditor onAdd={(add) => run({ op: 'tags', id: s.id, add, remove: [] })} />
          </>
        ) : (
          <>
            <button class="btn small primary" data-testid="suno-save" title="收进 TubeMuse（不会在 Suno 上点赞或收藏）" onClick={() => void save()}>
              ☆ 收藏这首
            </button>
            <TagEditor onAdd={(tags) => save(tags)} />
          </>
        )}
      </div>
      {others > 0 && (
        <p class="muted small" data-testid="suno-current-versions">
          收藏里还有 {others} 首同名的（别的版本）：按 ID 和时长区分。
        </p>
      )}
      {error && <div class="xhs-warn small">{error}</div>}
    </section>
  );
}

/**
 * 「下载 Style」的结果，和它说的是哪一页。放在 SunoView 里、不放在按钮那一块：读到一半页面换成另一首歌时，那一块跟着换成新的，
 * 但"页面还在变，没有下载"这句话要留得住
 */
interface StyleNote {
  pages: string[];
  result: SunoStyleResult;
}

/**
 * 当前标签页是一首歌自己的页面时：把这一页上的歌词存成"歌名 lyrics.txt"（进下载文件夹）。歌名、歌词由页面脚本在点的这一刻读
 * （页面主区的歌词栏；折叠着时取右边详情栏里同一首的全文，详情栏里没有就替你点一下"… More"展开），读不全就说清楚为什么、不下载。
 * 歌词不存本机、不发给任何地方。旁边的「下载 Style」照同一个办法：点的这一刻读主区 Styles 栏的全文，原样存成"歌名 Style.txt"
 */
function SongPageLyrics({
  tabId,
  songPage,
  playbarId,
  styleNote,
  onStyleNote,
}: {
  tabId: number | undefined;
  songPage: string;
  playbarId: string | undefined;
  styleNote: StyleNote | undefined;
  onStyleNote: (n: StyleNote | undefined) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SunoLyricsResult>();
  const download = async () => {
    setBusy(true);
    setResult(undefined);
    let raw: unknown;
    try {
      raw = tabId === undefined ? undefined : await chrome.tabs.sendMessage(tabId, { type: SUNO_MSG.getLyrics });
    } catch {
      raw = undefined;
    }
    const r = parseSunoLyricsReply(raw);
    if (r.ok) downloadText(r.fileName, r.lyrics, 'text/plain;charset=utf-8');
    setResult(r);
    setBusy(false);
  };
  const [styleBusy, setStyleBusy] = useState(false);
  const downloadStyle = async () => {
    setStyleBusy(true);
    onStyleNote(undefined);
    let raw: unknown;
    try {
      raw = tabId === undefined ? undefined : await chrome.tabs.sendMessage(tabId, { type: SUNO_MSG.getStyle });
    } catch {
      raw = undefined;
    }
    const r = parseSunoStyleReply(raw);
    if (r.ok) downloadText(r.fileName, r.style, 'text/plain;charset=utf-8');
    onStyleNote({ pages: [songPage, ...(!r.ok && r.id ? [r.id] : [])], result: r });
    setStyleBusy(false);
  };
  const styleResult = styleNote?.pages.includes(songPage) ? styleNote.result : undefined;
  // 说的是别的歌：换了页面就丢掉，免得回来时又冒出来
  useEffect(() => {
    if (styleNote && !styleResult) onStyleNote(undefined);
  }, [styleNote, styleResult]);
  return (
    <section class="panel" data-testid="suno-lyrics" data-id={songPage}>
      <div class="muted small">
        这一页的歌词和 Style
        {songPage !== playbarId && (
          <span data-testid="suno-lyrics-other">
            {' '}
            · 歌曲页 <span class="suno-id">ID {shortSunoId(songPage)}</span>（不是播放条上那首）
          </span>
        )}
      </div>
      <div class="xhs-actions suno-lyrics-actions">
        <button class="btn small" data-testid="suno-lyrics-download" disabled={busy} title="把这个 Suno 歌曲页上的歌词存成纯文本文件（只取歌词文字，不涉及音频）。歌词在页面上折叠着时，会替你点一下歌词末尾的“… More”展开" onClick={() => void download()}>
          {busy ? '正在读歌词…' : '⬇ 下载歌词（.txt）'}
        </button>
        <button class="btn small" data-testid="suno-style-download" disabled={styleBusy} title="把这个 Suno 歌曲页上 Styles 那一栏的全文原样存成纯文本文件（不涉及音频）。Styles 在页面上截断着时，会替你点一下它自己末尾的“… More”展开" onClick={() => void downloadStyle()}>
          {styleBusy ? '正在读 Style…' : '⬇ 下载 Style（.txt）'}
        </button>
      </div>
      {result?.ok && (
        <p class="muted small" data-testid="suno-lyrics-done">
          已存成"{result.fileName}"（{result.lines} 行{result.source === 'details' ? '，取自右边歌曲详情栏里的全文' : result.expanded ? '，先替你点了页面上歌词末尾的"… More"展开全文' : ''}），在浏览器的下载文件夹里。
        </p>
      )}
      {result && !result.ok && (
        <p class="xhs-warn small" data-testid="suno-lyrics-error">
          {result.message}
        </p>
      )}
      {styleResult?.ok && (
        <p class="muted small" data-testid="suno-style-done">
          已存成"{styleResult.fileName}"（{styleResult.chars} 个字符{styleResult.expanded ? '，先替你点了页面上 Styles 末尾的"… More"展开全文' : ''}），在浏览器的下载文件夹里。
        </p>
      )}
      {styleResult && !styleResult.ok && (
        <p class="xhs-warn small" data-testid="suno-style-error">
          {styleResult.message}
        </p>
      )}
    </section>
  );
}

function Item({ s, versions, now, onTag, onRemove }: { s: SunoSavedSong; versions: number; now: boolean; onTag: (t: string) => void; onRemove: () => void }) {
  return (
    <li class="card xhs-item" data-testid="suno-item" data-id={s.id}>
      <div class="suno-row">
        <Cover s={s} />
        <div class="suno-body">
          <div class="xhs-item-head">
            <a class="xhs-title" href={sunoSongUrl(s.id)} target="_blank" rel="noopener noreferrer" title="在新标签页打开这首歌的 Suno 页面播放" data-testid="suno-item-link">
              {s.title || shortSunoId(s.id)} ↗
            </a>
          </div>
          <div class="muted small xhs-meta">
            <Meta s={s} />
            <span>收藏于 {new Date(s.savedAt).toLocaleDateString('zh-CN')}</span>
          </div>
          {(versions > 1 || now) && (
            <div class="suno-badges">
              {now && (
                <span class="badge ok" data-testid="suno-item-now">
                  播放条上
                </span>
              )}
              {versions > 1 && (
                <span class="badge approx" data-testid="suno-item-versions" title="收藏里有同名的几首（同一首歌的不同版本），按 ID 和时长区分">
                  同名 {versions} 首
                </span>
              )}
            </div>
          )}
        </div>
      </div>
      <div class="xhs-tags">
        <TagChips tags={s.tags} onPick={onTag} onRemove={(t) => void run({ op: 'tags', id: s.id, add: [], remove: [t] })} />
        <TagEditor onAdd={(add) => run({ op: 'tags', id: s.id, add, remove: [] })} />
      </div>
      <div class="xhs-actions">
        <a class="btn small" href={sunoSongUrl(s.id)} target="_blank" rel="noopener noreferrer" data-testid="suno-play">
          ▶ 在 Suno 播放
        </a>
        <button class="btn small" data-testid="suno-remove" onClick={onRemove}>
          移出收藏
        </button>
      </div>
    </li>
  );
}

/** 当前标签页的情况（"不静默"：不是 Suno、没有歌、认不出播放条都说清楚） */
function TabStatus({ tab }: { tab: ReturnType<typeof sanitizeSunoTabState> | null | undefined }) {
  if (tab === undefined) return null;
  if (tab === null) return <p class="muted small" data-testid="suno-tab-status">当前标签页不是 Suno（suno.com）的页面（如果是，刷新一下那个页面）。</p>;
  if (!tab.enabled) return <Notice kind="warn">Suno 功能已在设置里关闭（设置页"22. Suno"）。</Notice>;
  if (tab.problem) {
    return (
      <p class="xhs-warn small" data-testid="suno-tab-status">
        {tab.problem}
      </p>
    );
  }
  if (!tab.current) return <p class="muted small" data-testid="suno-tab-status">Suno 页面底部的播放条上还没有歌：放一首，这里就会出现。</p>;
  return null;
}

export function SunoView() {
  const settings = useStore(stores.settings);
  const state = useStore(stores.suno);
  const { tabId, state: rawTab } = useActiveTabState<unknown>(SUNO_MSG.getState, SUNO_MSG.state);
  const tab = rawTab === undefined || rawTab === null ? rawTab : (sanitizeSunoTabState(rawTab) ?? null);
  const [tag, setTag] = useState<string>();
  const [q, setQ] = useState('');
  const [manage, setManage] = useState(false);
  const [removed, setRemoved] = useState<SunoSavedSong>();
  const [error, setError] = useState<string>();
  const [styleNote, setStyleNote] = useState<StyleNote>();
  if (!settings || !state) return null;
  const total = Object.keys(state.songs).length;
  const tags = sunoTagCounts(state);
  const titles = sunoTitleCounts(state);
  const list = filterSuno(state, { ...(tag ? { tag } : {}), q });
  const nowId = tab?.enabled ? tab.current?.id : undefined;
  const remove = async (s: SunoSavedSong) => {
    const e = await run({ op: 'remove', id: s.id });
    setError(e);
    if (!e) setRemoved(s);
  };
  const restore = async () => {
    if (!removed) return;
    setError(await run({ op: 'restore', item: removed }));
    setRemoved(undefined);
  };
  return (
    <div class="bili suno" data-testid="suno-view">
      <p class="muted small">
        在 Suno（suno.com）听歌时用：一键把页面底部播放条上的这首收进 TubeMuse、打标签，日后在这里找到，点"在 Suno 播放"打开这首歌的页面接着听。收藏按歌曲 ID 记，同名的不同版本分开收，列表里用时长、封面和 ID 区分。收藏只存在本机（开着跨浏览器同步时，另存一份在你自己的 Google Drive），不会在 Suno 上点赞、收藏或下载。在一首歌自己的页面上，还能点"下载歌词"把歌词存成"歌名 lyrics.txt"；歌词在页面上折叠着时，会替你点一下歌词末尾的"… More"展开（只点这一个）。旁边的"下载 Style"把 Styles 那一栏的全文原样存成"歌名 Style.txt"；截断着时，会替你点一下 Styles 自己末尾的"… More"（也只点这一个）。
      </p>
      {!settings.suno.enabled && <Notice kind="warn">Suno 功能已在设置里关闭（设置页"22. Suno"）。打开后才认得出 Suno 页面上正在放的歌。</Notice>}
      <p class="muted small" data-testid="suno-mp3-note">
        关于 mp3：Suno 从 2026 年 8 月底起不再公开 mp3，网页上放的是加密过的音频，下载只能用 Suno 自己的"⋯ → Download"（计入你的下载次数）。TubeMuse 不代为下载，也不绕过这些限制。
      </p>

      {settings.suno.enabled && <TabStatus tab={tab} />}
      {settings.suno.enabled && tab?.enabled && tab.current && <Current s={tab.current} onTag={setTag} />}
      {settings.suno.enabled && tab?.enabled && tab.songPage && <SongPageLyrics key={tab.songPage} tabId={tabId} songPage={tab.songPage} playbarId={tab.current?.id} styleNote={styleNote} onStyleNote={setStyleNote} />}

      <h3 class="bili-heading">收藏 {total}</h3>
      <div class="xhs-filters">
        <input class="input xhs-search" type="search" placeholder="搜标题、作者、标签、ID" aria-label="搜索收藏的歌" value={q} onInput={(e) => setQ(e.currentTarget.value)} />
      </div>
      {tags.length > 0 && <TagFilterBar tags={tags} active={tag} onPick={setTag} manage={manage} onToggleManage={() => setManage(!manage)} testId="suno-tag-filter" />}
      {manage && (
        <section class="panel">
          <TagManager
            tags={tags}
            empty="还没有标签：收藏时加，或在下面的收藏里加。"
            testId="suno-tag-manager"
            onRename={(from, to) => run({ op: 'renameTag', from, to })}
            onDelete={(t) => run({ op: 'deleteTag', tag: t })}
            onRenamed={(from, to) => tag === from && setTag(to)}
          />
        </section>
      )}
      {removed && (
        <Notice kind="info" onClose={() => setRemoved(undefined)}>
          已移出"{removed.title || shortSunoId(removed.id)}"。
          <button class="btn link small" data-testid="suno-undo" onClick={() => void restore()}>
            撤销
          </button>
        </Notice>
      )}
      {error && (
        <Notice kind="warn" onClose={() => setError(undefined)}>
          {error}
        </Notice>
      )}
      {list.length ? (
        <ul class="cards" data-testid="suno-list">
          {list.map((s) => (
            <Item key={s.id} s={s} versions={sunoVersions(titles, s.title)} now={s.id === nowId} onTag={setTag} onRemove={() => void remove(s)} />
          ))}
        </ul>
      ) : (
        <p class="muted small" data-testid="suno-empty">
          {total === 0 ? '还没有收藏。在 Suno 里放一首歌，上面会出现它，点"收藏这首"。' : '没有符合筛选条件的收藏。'}
        </p>
      )}
      <FavoritesBackup platform="suno" />
    </div>
  );
}
