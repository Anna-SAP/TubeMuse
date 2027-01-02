// 「历史学习包」（2027-01-02 新增，用户要求，见 DECISIONS §167）：本机存着的、同步过来的学习包都在这里，不必先打开对应的视频。
// 直接读学习包的内容和目录，不另存清单；列出来不调大模型，也不向 YouTube 要任何信息。点一条在新标签页打开视频，学习包用本机存的。

import { useEffect, useState } from 'preact/hooks';
import { STUDY } from '../../config/defaults';
import { searchStudyHistory, type StudyHistoryRow, type StudyPlace } from '../../core/study-history';
import { formatDuration } from '../../core/time';
import { sendCloudOp } from '../../services/cloud-sync-service';
import type { AppError } from '../../services/errors';
import { deleteStudy } from '../../services/study-service';
import { appCtx, asAppError } from '../shared/app';
import { ErrorBox, Spinner } from '../shared/components';
import { openInNewTab } from '../shared/download';
import { useStudyHistory } from './study-briefs';
import { studyJob, useStudyJob } from './study-job';

const PLACES: Record<StudyPlace, { label: string; title: string }> = {
  synced: { label: '已同步', title: '云端也有这一份：别的浏览器同步后也能看' },
  waiting: { label: '等待同步', title: '几秒后自动传，也可以点顶上的「立即同步」' },
  newer: { label: '有更新的一份，等待同步', title: '别的浏览器里重新生成过，新的那份还没下载到这里' },
  paused: { label: '同步已断开', title: '以前同步过，云端可能还有一份；跨浏览器同步现在没有开' },
  local: { label: '仅在本机', title: '只存在这个浏览器里' },
};

interface Props {
  currentId: string | undefined;
  query: string;
  onQuery: (q: string) => void;
  /** 给了 onOpen 才能收起（当前视频的学习包就在这一页时） */
  open?: boolean;
  onOpen?: (open: boolean) => void;
}

export function StudyHistory({ currentId, query, onQuery, open = true, onOpen }: Props) {
  const { rows, ready, cloudOn, problem } = useStudyHistory();
  const job = useStudyJob();
  const [limit, setLimit] = useState<number>(STUDY.historyPage);
  useEffect(() => setLimit(STUDY.historyPage), [query]);
  const found = searchStudyHistory(rows, query);
  const searching = query.trim() !== '';
  const left = found.length - limit;
  return (
    <section class="panel study-history" data-testid="study-history">
      <div class="study-history-head">
        <h2>历史学习包</h2>
        <span class="muted small" data-testid="study-history-total">
          {ready ? `共 ${rows.length} 个` : problem ? '' : '正在读…'}
        </span>
        {onOpen && (
          <button class="btn link small" aria-expanded={open} data-testid="study-history-fold" onClick={() => onOpen(!open)}>
            {open ? '收起' : '展开'}
          </button>
        )}
      </div>
      {open && (
        <>
          {problem && <ErrorBox error={problem} />}
          {!ready && !problem && !rows.length && <Spinner label="正在看本机有哪些学习包…" />}
          {ready && !rows.length && (
            <div data-testid="study-history-empty">
              <p>还没有学习包。</p>
              <p class="muted small">
                打开一个英文的 YouTube 视频、点「生成学习包」，生成过的都会出现在这里，以后在哪个页面都能找回来。{cloudOn && '别的浏览器里做完的，同步后也会出现。'}
              </p>
            </div>
          )}
          {rows.length > 0 && (
            <input class="input study-history-search" type="search" placeholder="搜标题、频道" aria-label="搜索历史学习包" data-testid="study-history-search" value={query} onInput={(e) => onQuery(e.currentTarget.value)} />
          )}
          {searching && rows.length > 0 && (
            <p class="muted small" role="status" data-testid="study-history-found">
              {found.length ? `找到 ${found.length} 个` : `标题和频道里都没有「${query.trim()}」`}
            </p>
          )}
          <ul class="study-history-list">
            {found.slice(0, limit).map((r) => (
              <Row key={r.videoId} r={r} current={r.videoId === currentId} mine={job?.videoId === r.videoId} cloudOn={cloudOn} />
            ))}
          </ul>
          {left > 0 && (
            <button class="btn small wide" data-testid="study-history-more" onClick={() => setLimit(limit + STUDY.historyPage)}>
              再显示 {Math.min(left, STUDY.historyPage)} 个（还有 {left} 个）
            </button>
          )}
        </>
      )}
    </section>
  );
}

const day = (at: number): string => new Date(at).toLocaleDateString('zh-CN');

function stateOf(r: StudyHistoryRow, working: boolean): { label: string; kind: string } {
  if (working) return { label: '生成中', kind: 'approx' };
  if (r.state === 'done') return { label: '已缓存在本机', kind: 'cache' };
  if (r.state === 'elsewhere') return { label: '内容还没下载到这里', kind: 'approx' };
  return { label: `${r.redo ? '重新生成没做完' : '没做完'} · ${r.state === 'outline' ? '还没分好章' : `${r.ok}/${r.total} 段`}`, kind: 'approx' };
}

/** 打开之前该知道的一句；做完的不用说 */
function noteOf(r: StudyHistoryRow, cloudOn: boolean): string | undefined {
  if (r.state === 'done') return undefined;
  if (r.state === 'elsewhere') return cloudOn ? '点开时会先同步一次，下载好就直接出现，不用再花钱生成。' : '跨浏览器同步没有开，下载不了：先在设置页「26. 跨浏览器同步」开启，再打开。';
  return r.redo ? '打开后可以接着生成，只补没做的；也可以换回上一份。' : '打开后点「接着生成」，只补没做的。';
}

function Row({ r, current, mine, cloudOn }: { r: StudyHistoryRow; current: boolean; /** 这个侧边栏里最近一次生成的就是它 */ mine: boolean; cloudOn: boolean }) {
  const working = mine && studyJob.busy();
  const [ask, setAsk] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<AppError>();
  const state = stateOf(r, working);
  const place = !working && r.place ? PLACES[r.place] : undefined;
  const note = working || current ? undefined : noteOf(r, cloudOn);
  const open = () => {
    if (!current) {
      openInNewTab(r.videoId);
      if (r.state === 'elsewhere' && cloudOn) void sendCloudOp({ op: 'sync' }).catch(() => undefined);
    }
    // 打开的那一个显示在最上面
    window.scrollTo({ top: 0 });
  };
  const remove = async () => {
    setDeleting(true);
    try {
      await deleteStudy(appCtx(), r.videoId);
      if (mine) studyJob.clear();
    } catch (e) {
      setError(await asAppError(e));
      setDeleting(false);
    }
  };
  // 做完过的才会在别的浏览器里有
  const shared = r.state === 'elsewhere' || (r.place !== undefined && r.place !== 'local');
  return (
    <li class={`study-history-row${current ? ' now' : ''}`} data-testid="study-history-row" data-video-id={r.videoId} data-state={r.state} data-place={r.place}>
      <a
        class="title"
        href={`https://www.youtube.com/watch?v=${encodeURIComponent(r.videoId)}`}
        title={current ? '就是现在打开的这个视频，学习包在上面' : '在新标签页打开这个视频'}
        data-testid="study-history-open"
        onClick={(e) => {
          e.preventDefault();
          open();
        }}
      >
        {r.title || `没有存下标题（视频 ${r.videoId}）`}
      </a>
      <div class="muted small" data-testid="study-history-meta">
        {[r.channel, r.durationSec > 0 && formatDuration(r.durationSec), r.createdAt > 0 && `${day(r.createdAt)} 生成`, `词汇 ${r.terms}`].filter(Boolean).join(' · ')}
      </div>
      <div class="study-badges">
        {current && (
          <span class="badge ok" data-testid="study-history-current">
            当前视频
          </span>
        )}
        <span class={`badge ${state.kind}`} data-testid="study-history-state">
          {state.label}
        </span>
        {place && (
          <span class="badge" title={place.title} data-testid="study-history-place">
            {r.redo && r.place !== 'local' ? `上一份${place.label}` : place.label}
          </span>
        )}
        <button class="btn link small study-history-delete" disabled={working || deleting} data-testid="study-history-delete" aria-label={`删除学习包：${r.title || r.videoId}`} onClick={() => setAsk(!ask)}>
          删除…
        </button>
      </div>
      {note && <p class="muted small">{note}</p>}
      {error && <ErrorBox error={error} onClose={() => setError(undefined)} />}
      {ask && !working && (
        <div class="study-ask-box" data-testid="study-history-ask">
          <p>
            删掉这个视频的学习包？删了就没有了，再要得重新花钱生成。{r.redo && '重新生成到一半的和上一份都会删掉。'}
            {shared && (cloudOn ? '别的浏览器里的也会一起删掉。' : '跨浏览器同步现在没开；以后再开启，别的浏览器里的也会一起删掉。')}
            已经存进术语表的词不受影响。
          </p>
          <div class="row wrap">
            <button class="btn small danger" disabled={deleting} data-testid="study-history-delete-ok" onClick={() => void remove()}>
              {deleting ? '正在删除…' : '确认删除'}
            </button>
            <button class="btn small" disabled={deleting} onClick={() => setAsk(false)}>
              不了
            </button>
          </div>
        </div>
      )}
    </li>
  );
}
