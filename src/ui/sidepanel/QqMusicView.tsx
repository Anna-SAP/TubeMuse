// QQ 音乐（2026-12-17 新增，见 DECISIONS §111）：
// 当前标签页是 QQ 音乐网页版（y.qq.com）的单曲页时，上面显示这首歌（歌名、歌手、专辑），一键"收藏这首"（收藏时就能打标签）；
// 收藏按网址里的歌曲 ID 记。下面是收藏的歌：按标签、关键词筛选，加减标签，改名 / 删除标签，移出（可撤销），
// 点歌名或"在 QQ 音乐打开"在新标签页打开这首歌的单曲页。
// 最下面是收藏的导出 / 导入（FavoritesBackup.tsx，DECISIONS §99、§112）：换浏览器时把收藏带过去。
// 只读写本机存储，不联网，不显示封面；不会在 QQ 音乐上收藏、点赞或下载。

import { useEffect, useState } from 'preact/hooks';
import {
  QQ_MUSIC_MSG,
  filterQqMusic,
  parseQqMusicOp,
  qqMusicInfoChanged,
  qqMusicSongUrl,
  qqMusicTagCounts,
  qqSingersText,
  sanitizeQqMusicTabState,
  type QqSavedSong,
  type QqSongInput,
} from '../../core/qqmusic';
import { applyQqMusic } from '../../services/qqmusic-service';
import { stores } from '../../services/repo';
import { appCtx, useStore } from '../shared/app';
import { Notice } from '../shared/components';
import { useActiveTabState } from '../shared/tab-state';
import { TagChips, TagEditor, TagFilterBar, TagManager } from '../shared/tags';
import { FavoritesBackup } from './FavoritesBackup';

async function run(raw: Record<string, unknown>): Promise<string | undefined> {
  const op = parseQqMusicOp(raw);
  if (!op) return raw.op === 'save' ? '这首歌的信息认不出来：刷新 QQ 音乐的页面后再试' : '这个标签名不能用：去掉 # 和空白后是空的';
  const r = await applyQqMusic(appCtx(), op);
  return r.ok ? undefined : r.error;
}

/** 歌名：没读到时用歌曲 ID 代替 */
const titleOf = (s: QqSongInput): string => s.title || `单曲 ${s.id}`;

/** 歌手、专辑 */
function Meta({ s }: { s: QqSongInput }) {
  return (
    <>
      {s.singers.length > 0 && <span data-testid="qqmusic-singers">{qqSingersText(s.singers)}</span>}
      {s.album && <span data-testid="qqmusic-album">专辑：{s.album}</span>}
    </>
  );
}

/** 当前标签页是 QQ 音乐的单曲页：这首歌，一键收藏 */
function Current({ s, onTag }: { s: QqSongInput; onTag: (t: string) => void }) {
  const state = useStore(stores.qqMusic);
  const [error, setError] = useState<string>();
  const item = state?.songs[s.id];
  // 收藏过的这首、页面上读到的信息和收藏里的不一样（收藏时歌名还没显示出来，或 QQ 音乐改了）：更新歌名、歌手、专辑，标签和收藏时间不动
  const changed = !!item && qqMusicInfoChanged(item, s);
  useEffect(() => {
    if (!changed) return;
    void run({ op: 'save', song: s, tags: [] }).then((e) => e && setError(e));
  }, [changed, s.id, s.title, qqSingersText(s.singers), s.album]);
  if (!state) return null;
  const save = async (tags: string[] = []) => {
    const e = await run({ op: 'save', song: s, tags });
    setError(e);
    return e;
  };
  return (
    <section class="panel bili-current" data-testid="qqmusic-current" data-id={s.id}>
      <div class="muted small">当前单曲页</div>
      <span class="xhs-title" data-testid="qqmusic-current-title">
        {s.title || '（歌名还没读到）'}
      </span>
      <div class="muted small xhs-meta">
        <Meta s={s} />
      </div>
      {!s.title && (
        <p class="muted small" data-testid="qqmusic-current-pending">
          页面上还没显示这首歌的信息（还在加载）；一直这样的话刷新一下这一页。也可以先收藏：链接按网址里的歌曲 ID（{s.id}）记，歌名等读到后自动补上。
        </p>
      )}
      <div class="xhs-tags">
        {item ? (
          <>
            <button class="btn small" data-testid="qqmusic-unsave" title="移出 TubeMuse 收藏（不影响 QQ 音乐上的任何东西）" onClick={() => void run({ op: 'remove', id: s.id }).then(setError)}>
              ★ 已收藏
            </button>
            <TagChips tags={item.tags} onPick={onTag} onRemove={(t) => void run({ op: 'tags', id: s.id, add: [], remove: [t] }).then(setError)} />
            <TagEditor onAdd={(add) => run({ op: 'tags', id: s.id, add, remove: [] })} />
          </>
        ) : (
          <>
            <button class="btn small primary" data-testid="qqmusic-save" title="收进 TubeMuse（不会在 QQ 音乐上收藏）" onClick={() => void save()}>
              ☆ 收藏这首
            </button>
            <TagEditor onAdd={(tags) => save(tags)} />
          </>
        )}
      </div>
      {error && <div class="xhs-warn small">{error}</div>}
    </section>
  );
}

function Item({ s, now, onTag, onRemove }: { s: QqSavedSong; now: boolean; onTag: (t: string) => void; onRemove: () => void }) {
  return (
    <li class="card xhs-item" data-testid="qqmusic-item" data-id={s.id}>
      <div class="xhs-item-head">
        <a class="xhs-title" href={qqMusicSongUrl(s.id)} target="_blank" rel="noopener noreferrer" title="在新标签页打开这首歌的 QQ 音乐单曲页" data-testid="qqmusic-item-link">
          {titleOf(s)} ↗
        </a>
      </div>
      <div class="muted small xhs-meta">
        <Meta s={s} />
        <span>收藏于 {new Date(s.savedAt).toLocaleDateString('zh-CN')}</span>
      </div>
      {now && (
        <div class="suno-badges">
          <span class="badge ok" data-testid="qqmusic-item-now">
            当前页
          </span>
        </div>
      )}
      <div class="xhs-tags">
        <TagChips tags={s.tags} onPick={onTag} onRemove={(t) => void run({ op: 'tags', id: s.id, add: [], remove: [t] })} />
        <TagEditor onAdd={(add) => run({ op: 'tags', id: s.id, add, remove: [] })} />
      </div>
      <div class="xhs-actions">
        <a class="btn small" href={qqMusicSongUrl(s.id)} target="_blank" rel="noopener noreferrer" data-testid="qqmusic-open">
          ▶ 在 QQ 音乐打开
        </a>
        <button class="btn small" data-testid="qqmusic-remove" onClick={onRemove}>
          移出收藏
        </button>
      </div>
    </li>
  );
}

/** 当前标签页的情况（"不静默"：不是 QQ 音乐、不是单曲页都说清楚） */
function TabStatus({ tab }: { tab: ReturnType<typeof sanitizeQqMusicTabState> | null | undefined }) {
  if (tab === undefined) return null;
  if (tab === null) return <p class="muted small" data-testid="qqmusic-tab-status">当前标签页不是 QQ 音乐（y.qq.com）的页面（如果是，刷新一下那个页面）。</p>;
  if (!tab.enabled) return <Notice kind="warn">QQ 音乐功能已在设置里关闭（设置页"23. QQ 音乐"）。</Notice>;
  if (!tab.current) {
    return (
      <p class="muted small" data-testid="qqmusic-tab-status">
        这一页不是单曲页：点进一首歌（网址是 y.qq.com/n/ryqq_v2/songDetail/…），这里就会出现它。
      </p>
    );
  }
  return null;
}

export function QqMusicView() {
  const settings = useStore(stores.settings);
  const state = useStore(stores.qqMusic);
  const { state: rawTab } = useActiveTabState<unknown>(QQ_MUSIC_MSG.getState, QQ_MUSIC_MSG.state);
  const tab = rawTab === undefined || rawTab === null ? rawTab : (sanitizeQqMusicTabState(rawTab) ?? null);
  const [tag, setTag] = useState<string>();
  const [q, setQ] = useState('');
  const [manage, setManage] = useState(false);
  const [removed, setRemoved] = useState<QqSavedSong>();
  const [error, setError] = useState<string>();
  if (!settings || !state) return null;
  const total = Object.keys(state.songs).length;
  const tags = qqMusicTagCounts(state);
  const list = filterQqMusic(state, { ...(tag ? { tag } : {}), q });
  const nowId = tab?.enabled ? tab.current?.id : undefined;
  const remove = async (s: QqSavedSong) => {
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
    <div class="bili qqmusic" data-testid="qqmusic-view">
      <p class="muted small">
        在 QQ 音乐网页版（y.qq.com）打开一首歌的单曲页时用：一键把这首收进 TubeMuse、打标签，日后在这里点一下就在新标签页打开它的单曲页。收藏按网址里的歌曲 ID 记，列表里显示歌名、歌手和专辑。收藏只存在本机（开着跨浏览器同步时，另存一份在你自己的 Google Drive），不会在 QQ 音乐上收藏、点赞或下载。
      </p>
      {!settings.qqMusic.enabled && <Notice kind="warn">QQ 音乐功能已在设置里关闭（设置页"23. QQ 音乐"）。打开后才认得出 QQ 音乐单曲页上的歌。</Notice>}

      {settings.qqMusic.enabled && <TabStatus tab={tab} />}
      {settings.qqMusic.enabled && tab?.enabled && tab.current && <Current s={tab.current} onTag={setTag} />}

      <h3 class="bili-heading">收藏 {total}</h3>
      <div class="xhs-filters">
        <input class="input xhs-search" type="search" placeholder="搜歌名、歌手、专辑、标签" aria-label="搜索收藏的单曲" value={q} onInput={(e) => setQ(e.currentTarget.value)} />
      </div>
      {tags.length > 0 && <TagFilterBar tags={tags} active={tag} onPick={setTag} manage={manage} onToggleManage={() => setManage(!manage)} testId="qqmusic-tag-filter" />}
      {manage && (
        <section class="panel">
          <TagManager
            tags={tags}
            empty="还没有标签：收藏时加，或在下面的收藏里加。"
            testId="qqmusic-tag-manager"
            onRename={(from, to) => run({ op: 'renameTag', from, to })}
            onDelete={(t) => run({ op: 'deleteTag', tag: t })}
            onRenamed={(from, to) => tag === from && setTag(to)}
          />
        </section>
      )}
      {removed && (
        <Notice kind="info" onClose={() => setRemoved(undefined)}>
          已移出"{titleOf(removed)}"。
          <button class="btn link small" data-testid="qqmusic-undo" onClick={() => void restore()}>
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
        <ul class="cards" data-testid="qqmusic-list">
          {list.map((s) => (
            <Item key={s.id} s={s} now={s.id === nowId} onTag={setTag} onRemove={() => void remove(s)} />
          ))}
        </ul>
      ) : (
        <p class="muted small" data-testid="qqmusic-empty">
          {total === 0 ? '还没有收藏。在 QQ 音乐网页版打开一首歌的单曲页，上面会出现它，点"收藏这首"。' : '没有符合筛选条件的收藏。'}
        </p>
      )}
      <FavoritesBackup platform="qqMusic" />
    </div>
  );
}
