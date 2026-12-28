// 「Muse」页（2026-12-21 新增，见 DECISIONS §115）：一眼看清 Muse（muse.ai）里的主聊天和全部旁聊。
// 顶端是旁聊总数；下面全部聊天（含主聊天）按更新时间从新到旧，每条带更新日期和时刻（YYYY/MM/DD HH:MM，2026-12-21 起，见 DECISIONS §117；
// 只知道是哪一天时只写日期，不编时刻）和一行最后一条消息——
// 一行放不下时鼠标停上去看全文；今天更新过的整条显示为宝蓝色（"今天"就是顶部日期栏的那个本机日期）。
// 数据是页面脚本在你开着 muse.ai 时从页面上读到、记在本机的（左侧栏的列表和日期、打开过的聊天的最后一条）；这里不向 Muse 发任何请求。
// 「逐个读一遍」是你点了才做的：让这个标签页依次打开还没读到最后一条的聊天，读完回到原来那一页。

import { useEffect, useRef, useState } from 'preact/hooks';
import { MUSE_CHATS } from '../../config/defaults';
import { civilDayKey } from '../../core/lunar';
import {
  MUSE_CHATS_MSG,
  MUSE_PIN_MSG,
  MUSE_ROLE_TEXT,
  museChatList,
  museChatUrl,
  museChatsToRead,
  museDateText,
  museOneLine,
  sanitizeMusePinState,
  sanitizeMuseTabState,
  type MuseChatRow,
  type MusePinState,
  type MuseTabState,
} from '../../core/muse-chats';
import { dayKey, formatClockIn, formatDateTime, formatRelative } from '../../core/time';
import { forgetMuse } from '../../services/muse-chats-service';
import { stores } from '../../services/repo';
import { appCtx, useStore } from '../shared/app';
import { Notice } from '../shared/components';
import { useActiveTabState } from '../shared/tab-state';
import { useToday } from './today';

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 更新日期是怎么知道的（鼠标停在日期上时显示） */
function sourceText(r: MuseChatRow, timeZone: string): string {
  const u = r.updated;
  if (!u) {
    return r.main
      ? '还不知道：Muse 的左侧栏不显示主聊天的日期。在 muse.ai 上打开主聊天：页面上有日期标记时会读到，之后有新消息时 TubeMuse 也会记下'
      : '还不知道：Muse 只在鼠标停在左侧栏那一行上时显示日期。在 muse.ai 的左侧栏里划过这个旁聊一次，这里就会记下';
  }
  if (u.from === 'sidebar') {
    const head = `${r.today ? '今天更新：' : ''}Muse 左侧栏这一行上显示的日期`;
    if (r.time === undefined) return `${head}（那一行上只有日期，没有几点，所以这里不写时刻）`;
    if (r.timeFrom === undefined) return `${head}和时刻`;
    return `${head}；时刻是按那一行上的"1h"这类相对时间推算的：读到的时候它写着多少小时前，就按整小时往回推，实际大约在 ${formatClockIn(r.timeFrom, timeZone)}–${r.time} 之间`;
  }
  if (u.from === 'message') return `最后一条消息上的时间：${formatDateTime(u.at ?? 0, timeZone)}`;
  if (u.from === 'mark') return '打开这个聊天时，消息之间最后一个日期标记写的日子（只有日期，没有几点，所以这里不写时刻）';
  return `TubeMuse 在 ${formatDateTime(u.at ?? 0, timeZone)} 看到这个聊天里多了新消息`;
}

/** 最后一条消息：一行；放不下时鼠标停上去（或用键盘移到它上面）看全文 */
function Last({ r, timeZone }: { r: MuseChatRow; timeZone: string }) {
  const line = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(false);
  const last = r.chat.last;
  const measure = () => {
    const el = line.current;
    if (el) setOverflow(el.scrollWidth > el.clientWidth + 1);
  };
  // 文字换了、侧边栏变宽变窄后，下一次停上去重新量
  useEffect(() => setOverflow(false), [last?.text]);
  if (!last && r.unlinked) {
    return (
      <div class="muse-last muse-last-none" data-testid="muse-last" data-read="false" title="Muse 的左侧栏里只有标题，没有这个旁聊的网址：在 muse.ai 里点开它一次，TubeMuse 就能把它和网址对上，并读到最后一条">
        （在 Muse 里点开一次，才读得到最后一条）
      </div>
    );
  }
  if (!last) {
    return (
      <div class="muse-last muse-last-none" data-testid="muse-last" data-read="false" title="最后一条消息只有打开过这个聊天才读得到：在 muse.ai 打开它一次，或点上面的“逐个读一遍”">
        （最后一条还没读到）
      </div>
    );
  }
  const who = last.role ? `${MUSE_ROLE_TEXT[last.role]}：` : '';
  if (last.blank) {
    return (
      <div
        class="muse-last muse-last-none"
        data-testid="muse-last"
        data-read="true"
        data-blank="true"
        title="认出了最后一条消息，但它里面没有读得到的文字：多半是语音、图片或文件。播放器上的时间（0:00 这种）不算消息的内容；TubeMuse 也不把它上一条当成最后一条。"
      >
        <span class="muse-last-line" data-testid="muse-last-line">
          {who}（这一条没有读到文字：可能是语音、图片或文件）
        </span>
        {r.stale && (
          <span class="muse-stale" data-testid="muse-stale" title="这一条是在最近一次更新之前读到的，可能已经不是最后一条了：在 muse.ai 打开它，或点上面的“逐个读一遍”">
            读于 {museDateText(dayKey(last.readAt, timeZone)).slice(5)}，之后有更新
          </span>
        )}
      </div>
    );
  }
  return (
    <div class="muse-last" data-testid="muse-last" data-read="true" tabIndex={0} onMouseEnter={measure} onFocus={measure}>
      <span class="muse-last-line" ref={line} data-testid="muse-last-line">
        {who}
        {museOneLine(last.text)}
      </span>
      {r.stale && (
        <span class="muse-stale" data-testid="muse-stale" title="这一条是在最近一次更新之前读到的，可能已经不是最后一条了：在 muse.ai 打开它，或点上面的“逐个读一遍”">
          读于 {museDateText(dayKey(last.readAt, timeZone)).slice(5)}，之后有更新
        </span>
      )}
      {overflow && (
        <div class="muse-full" role="tooltip" data-testid="muse-full">
          {who}
          {last.text}
          {last.cut ? `\n…（太长，只存了前 ${MUSE_CHATS.lastMaxChars} 字）` : ''}
        </div>
      )}
    </div>
  );
}

function Row({ r, timeZone, current, onOpen, onForget }: { r: MuseChatRow; timeZone: string; current: boolean; onOpen: () => void; onForget?: () => void }) {
  return (
    <li
      class={`muse-row${r.today ? ' muse-today' : ''}`}
      data-testid="muse-chat"
      data-id={r.chat.id}
      data-today={r.today ? 'true' : undefined}
      data-main={r.main ? 'true' : undefined}
      data-unlinked={r.unlinked ? 'true' : undefined}
    >
      <div class="muse-row-head">
        <time class="muse-date" data-testid="muse-date" {...(r.updated?.at !== undefined ? { dateTime: new Date(r.updated.at).toISOString() } : {})} title={sourceText(r, timeZone)}>
          {r.date ?? '日期未知'}
          {r.time !== undefined && (
            <>
              {' '}
              <span class={r.timeFrom !== undefined ? 'muse-time muse-time-approx' : 'muse-time'} data-testid="muse-time" data-approx={r.timeFrom !== undefined ? 'true' : undefined}>
                {r.time}
              </span>
            </>
          )}
        </time>
        {r.unlinked ? (
          <span class="muse-title muse-title-plain" data-testid="muse-title" title="还不知道这个旁聊的网址（Muse 的左侧栏里只有标题）：在 muse.ai 里点开它一次就对上了，之后可以从这里打开">
            {r.title}
          </span>
        ) : (
          <a
            class="muse-title"
            data-testid="muse-title"
            href={museChatUrl(r.chat.id)}
            title="在 Muse 里打开这个聊天"
            onClick={(e) => {
              e.preventDefault();
              onOpen();
            }}
          >
            {r.title}
          </a>
        )}
        {current && (
          <span class="badge ok" data-testid="muse-current">
            当前页
          </span>
        )}
        {onForget && (
          <button class="btn link small" data-testid="muse-forget" title="从 TubeMuse 的这份列表里拿掉（不影响 Muse 上的聊天）" onClick={onForget}>
            移除
          </button>
        )}
      </div>
      <Last r={r} timeZone={timeZone} />
    </li>
  );
}

/** 当前标签页的情况（"不静默"：不是 Muse、没读到列表、消息没认出来都说清楚） */
function TabStatus({ tab }: { tab: MuseTabState | null | undefined }) {
  if (tab === undefined) return null;
  if (tab === null) {
    return (
      <p class="muted small" data-testid="muse-tab-status">
        当前标签页不是 Muse（muse.ai）的页面（如果是，刷新一下那个页面）。下面是之前读到、记在本机的。
      </p>
    );
  }
  if (!tab.enabled) return null;
  const conv = tab.conversation;
  const hint = '点下面"读不到，或读得不对？"里的按钮生成一份页面结构摘要，发给开发者排查。';
  if (tab.error && tab.rows === 0 && !conv) {
    return (
      <p class="muted small" data-testid="muse-tab-status" data-error="true">
        这一页：读页面时出错了（{tab.error}）。什么都没记；{hint}
      </p>
    );
  }
  return (
    <p class="muted small" data-testid="muse-tab-status" data-error={tab.error ? 'true' : 'false'}>
      {tab.rows > 0 ? `这一页：左侧栏里读到 ${tab.rows} 个旁聊` : tab.error ? '这一页：旁聊列表没读到' : '这一页：没找到旁聊列表（让 Muse 的左侧栏显示出来；要先登录）'}
      {tab.unlinked ? `（其中 ${tab.unlinked} 个只读到标题：Muse 的左侧栏里没有它们的网址，在 Muse 里点开哪个，哪个就对上）` : ''}
      {tab.more ? '，列表下面还有"显示更多"没展开——在 Muse 里点开它，这里的总数才完整' : ''}
      {tab.current === undefined ? '；这一页不是聊天页。' : conv ? (conv.blank ? (conv.settled ? '；当前聊天的最后一条认出来了，但没读到文字（多半是语音、图片或文件）' : '；当前聊天的最后一条正在读…') : conv.settled ? '；当前聊天的最后一条已读到' : '；当前聊天的最后一条正在读…') : tab.error ? '；当前聊天的最后一条没读到。' : '；当前聊天的最后一条没认出来。'}
      {conv?.how === 'layout' ? '（没认出消息的标记，取的是输入框上面的最后一块，可能不准）。' : conv ? '。' : ''}
      {tab.error ? ` 读页面时有一部分出错了（${tab.error}）：出错的那部分没记。${hint}` : ''}
    </p>
  );
}

/** 选了「固定」之后，当前这个标签页里固定住了没有（没固定住时说清楚为什么、怎么办） */
function pinText(pin: MusePinState | null | undefined, onMuse: boolean): string {
  if (!onMuse) return '已选固定：打开 muse.ai 的标签页就会生效；它要是在扩展更新之前就开着，刷新一下。';
  if (!pin) return '这一页还没固定住：刷新一下 muse.ai 的页面。';
  switch (pin.status) {
    case 'pinned':
      return `已固定：主聊天和 ${pin.count} 个旁聊一直列在页面左侧，对话区往右让开了。`;
    case 'cover':
      return `已固定，但没能让对话区让开：列表盖住了它左边一部分。把窗口拉宽试试；还是盖着，就点最下面的"生成页面结构摘要"发给开发者。`;
    case 'empty':
      return '已固定，但还没读到过会话：在 muse.ai 上点一次 Chats，读到后会一直列在左侧。';
    case 'native':
      return 'Muse 自己的会话列表现在就常驻在页面上，没有另放一份。';
    case 'off':
      return '正在生效…';
  }
}

/** 单选：muse.ai 左侧的会话列表要不要固定（2026-12-28，用户要求，DECISIONS §148） */
function PinChoice({ enabled, pinned, pin, onMuse }: { enabled: boolean; pinned: boolean; pin: MusePinState | null | undefined; onMuse: boolean }) {
  const set = (pinList: boolean) => void stores.settings.update(appCtx().kv, appCtx().locker, (s) => ({ ...s, museChats: { ...s.museChats, pinList } }));
  return (
    <fieldset class="muse-pin" data-testid="muse-pin" disabled={!enabled}>
      <legend>muse.ai 左侧的会话列表</legend>
      <label class="inline">
        <input type="radio" name="muse-pin" data-testid="muse-pin-off" checked={!pinned} onChange={() => set(false)} />
        不固定（点 Chats 才出现）
      </label>
      <label class="inline">
        <input type="radio" name="muse-pin" data-testid="muse-pin-on" checked={pinned} onChange={() => set(true)} />
        固定，一直显示
      </label>
      {enabled && pinned && (
        <p class="muted small" data-testid="muse-pin-status" data-status={onMuse ? (pin?.status ?? 'none') : 'away'}>
          {pinText(pin, onMuse)}
          搜索、新建、改名还在 Muse 自己的列表里（点 Chats）；新开的旁聊，等那个列表再打开一次就会补进来。
        </p>
      )}
    </fieldset>
  );
}

interface Walk {
  running: boolean;
  done: number;
  total: number;
  missed: number;
  note?: string;
}

export function MuseView() {
  const ctx = appCtx();
  const settings = useStore(stores.settings);
  const state = useStore(stores.museChats);
  const { tabId, state: rawTab } = useActiveTabState<unknown>(MUSE_CHATS_MSG.getState, MUSE_CHATS_MSG.state);
  const tab = rawTab === undefined || rawTab === null ? rawTab : (sanitizeMuseTabState(rawTab) ?? null);
  const { state: rawPin } = useActiveTabState<unknown>(MUSE_PIN_MSG.getState, MUSE_PIN_MSG.state);
  const pin = rawPin === undefined || rawPin === null ? rawPin : (sanitizeMusePinState(rawPin) ?? null);
  const todayKey = civilDayKey(useToday());
  const [walk, setWalk] = useState<Walk>();
  const stop = useRef(false);
  const [diag, setDiag] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => () => void (stop.current = true), []);
  if (!settings || !state) return null;

  const enabled = settings.museChats.enabled;
  const list = museChatList(state, ctx.timeZone, todayKey);
  const toRead = museChatsToRead(list);
  const onMuse = enabled && !!tab?.enabled && tabId !== undefined;
  const todayCount = list.rows.filter((r) => r.today).length;
  const known = Object.keys(state.chats).length > 0;

  const open = (id: string) => {
    const url = museChatUrl(id);
    // 当前标签页就是 Muse：在这一页里换过去；否则开一个新标签页
    if (onMuse && tabId !== undefined) void chrome.tabs.update(tabId, { url });
    else void chrome.tabs.create({ url });
  };

  const readAll = async () => {
    if (!onMuse || tabId === undefined || walk?.running) return;
    const ids = toRead;
    const back = tab?.current;
    stop.current = false;
    let missed = 0;
    let done = 0;
    let note: string | undefined;
    setWalk({ running: true, done, total: ids.length, missed });
    try {
      for (const id of ids) {
        if (stop.current) break;
        const t0 = Date.now();
        await chrome.tabs.update(tabId, { url: museChatUrl(id) });
        let ok = false;
        while (Date.now() - t0 < MUSE_CHATS.walkPerChatMs && !stop.current) {
          await sleep(MUSE_CHATS.walkPollMs);
          if (((await stores.museChats.read(ctx.kv)).chats[id]?.last?.readAt ?? 0) >= t0) {
            ok = true;
            break;
          }
        }
        if (stop.current && !ok) break;
        if (!ok) missed++;
        done++;
        setWalk({ running: true, done, total: ids.length, missed });
      }
      if (back !== undefined) await chrome.tabs.update(tabId, { url: museChatUrl(back) });
    } catch (e) {
      note = `中途停下了：那个标签页已经关掉或打不开（${e instanceof Error ? e.message : String(e)}）`;
    }
    if (stop.current && !note && done < ids.length) note = '已停止';
    setWalk({ running: false, done, total: ids.length, missed, ...(note ? { note } : {}) });
  };

  const makeDiag = async () => {
    setCopied(false);
    if (tabId === undefined) return setDiag('当前标签页不是 Muse 的页面：先切到 muse.ai 的标签页。');
    try {
      const r = (await chrome.tabs.sendMessage(tabId, { type: MUSE_CHATS_MSG.diag })) as { text?: unknown } | undefined;
      setDiag(typeof r?.text === 'string' ? r.text.slice(0, 20_000) : '页面脚本没有应答：刷新一下 muse.ai 的页面再试。');
    } catch {
      setDiag('页面脚本没有应答：当前标签页不是 Muse 的页面，或页面是在扩展更新之前打开的（刷新一下再试）。');
    }
  };

  return (
    <div class="bili muse-chats" data-testid="muse-view">
      <p class="muted small">
        Muse（muse.ai）里的主聊天和全部旁聊，按更新时间从新到旧；今天更新过的显示为蓝色。内容是你开着 muse.ai 时 TubeMuse 从页面上读到、记在本机的：左侧栏里的列表和日期，以及你打开过的聊天的最后一条消息。不向 Muse 发任何请求，不会替你发消息、新建或删除聊天。
      </p>
      {!enabled && <Notice kind="warn">Muse 聊天列表已在设置里关闭（设置页"24. Muse 聊天列表"）。打开后才会在 muse.ai 上读列表；下面是之前记下的。</Notice>}
      <PinChoice enabled={enabled} pinned={settings.museChats.pinList} pin={pin} onMuse={!!tab} />
      {enabled && <TabStatus tab={tab} />}

      <h3 class="bili-heading" data-testid="muse-count" data-count={list.sideCount}>
        旁聊 {list.sideCount} 个
      </h3>
      <p class="muted small" data-testid="muse-summary">
        {known
          ? `连主聊天共 ${list.sideCount + 1} 个聊天，今天更新的 ${todayCount} 个${list.unlinked ? `；${list.unlinked} 个旁聊只读到了标题（在 Muse 里点开一次，才读得到最后一条）` : ''}。${state.sidebarAt !== undefined ? `左侧栏的列表读于 ${formatRelative(state.sidebarAt, ctx.now())}` : '还没读到过左侧栏的列表（下面只有你打开过的聊天）'}${state.more ? '；当时列表下面还有"显示更多"没展开，总数可能不全' : ''}。`
          : '还没有读到任何聊天：在浏览器里打开 muse.ai（已登录），让左侧栏的聊天列表显示出来，这里就会出现。'}
      </p>

      {enabled && known && (
        <div class="muse-tools">
          <button class="btn small" data-testid="muse-read-all" disabled={!onMuse || toRead.length === 0 || !!walk?.running} onClick={() => void readAll()}>
            逐个读一遍（{toRead.length} 个）
          </button>
          {walk?.running && (
            <button class="btn small" data-testid="muse-read-stop" onClick={() => (stop.current = true)}>
              停止
            </button>
          )}
          {walk && (
            <span class="muted small" data-testid="muse-read-progress" data-running={walk.running ? 'true' : 'false'}>
              {walk.running ? `正在读 ${Math.min(walk.done + 1, walk.total)} / ${walk.total}…` : `读完 ${walk.done - walk.missed} 个${walk.missed ? `，${walk.missed} 个没读到（那一页上没认出消息）` : ''}${walk.note ? `；${walk.note}` : ''}`}
            </span>
          )}
          <p class="muted small">
            {toRead.length === 0
              ? '每个聊天的最后一条都读到了。'
              : onMuse
                ? '会让 Muse 这个标签页依次打开还没读到最后一条的聊天（每个停几秒），读完回到现在这一页。打开过的旁聊在 Muse 里会变成已读；输入框里没发出去的字会丢。随时可以停。'
                : '切到 muse.ai 的标签页后可以用：让那个标签页依次打开还没读到最后一条的聊天，把最后一条记下来。'}
          </p>
        </div>
      )}
      {error && (
        <Notice kind="warn" onClose={() => setError(undefined)}>
          {error}
        </Notice>
      )}

      {list.rows.length > 0 && (
        <ol class="muse-list" data-testid="muse-list">
          {list.rows.map((r) => (
            <Row key={r.chat.id} r={r} timeZone={ctx.timeZone} current={onMuse && tab?.current === r.chat.id} onOpen={() => open(r.chat.id)} />
          ))}
        </ol>
      )}

      {list.gone.length > 0 && (
        <details class="muse-gone" data-testid="muse-gone">
          <summary>
            左侧栏里现在没有的 {list.gone.length} 个{state.more ? '（列表没展开完，可能只是没显示出来）' : '（可能已删除或归档）'}
          </summary>
          <button class="btn link small" data-testid="muse-forget-gone" onClick={() => void forgetMuse(ctx, 'gone').catch(() => setError('没有移除：本机存储出错，稍后再试'))}>
            全部从这份列表里移除
          </button>
          <ol class="muse-list">
            {list.gone.map((r) => (
              <Row key={r.chat.id} r={r} timeZone={ctx.timeZone} current={false} onOpen={() => open(r.chat.id)} onForget={() => void forgetMuse(ctx, [r.chat.id]).catch(() => setError('没有移除：本机存储出错，稍后再试'))} />
            ))}
          </ol>
        </details>
      )}

      <details class="muse-help" data-testid="muse-help">
        <summary>读不到，或读得不对？</summary>
        <p class="muted small">
          更新日期来自 Muse 左侧栏那一行上的日期（Muse 只在鼠标停上去时显示它：页面里读得到就直接读，读不到时在左侧栏里划过那一行就会记下），以及 TubeMuse 在页面上亲眼看到新消息的那一刻。日期后面的时刻（HH:MM）只在读得到时才有：那一行上写着“1h”“5 分钟前”这类相对时间（按读到的那一刻往回推；按小时推出来的下面有一道虚线，鼠标停上去写着可能的范围），或消息上带着时间；Muse 只写“12月14日”这样的日期时没有几点，这里就只写日期，不编一个时刻。不知道日期的旁聊按 Muse
          左侧栏里的顺序排。最后一条消息只有打开过那个聊天才读得到。Muse 的左侧栏里旁聊那几行不带网址，TubeMuse 是在你打开某个旁聊时，把左侧栏里选中的那一行和网址对上的：没对上的只有标题，没法从这里打开，「逐个读一遍」也读不到它。Muse
          登录后的页面结构没法在开发时实测，如果列表一直是空的、标题或日期不对，点下面的按钮生成一份页面结构摘要发给开发者：里面只有标签和属性的名字，聊天的标题和内容一律只写字数。
        </p>
        <button class="btn small" data-testid="muse-diag" onClick={() => void makeDiag()}>
          生成页面结构摘要
        </button>
        {diag !== undefined && (
          <>
            <textarea class="input muse-diag" data-testid="muse-diag-text" readOnly rows={8} value={diag} />
            <button
              class="btn small"
              data-testid="muse-diag-copy"
              onClick={() =>
                void navigator.clipboard.writeText(diag).then(
                  () => setCopied(true),
                  () => setError('没能放进剪贴板：在上面的框里全选后自己复制'),
                )
              }
            >
              {copied ? '已复制' : '复制'}
            </button>
          </>
        )}
        {known && (
          <p class="small">
            {confirmClear ? (
              <>
                确定清空 TubeMuse 记下的这份 Muse 聊天列表？（Muse 上的聊天不受影响；之后在 muse.ai 上会重新读到。）
                <button
                  class="btn link small"
                  data-testid="muse-clear-yes"
                  onClick={() => {
                    setConfirmClear(false);
                    void forgetMuse(ctx, 'all').catch(() => setError('没有清空：本机存储出错，稍后再试'));
                  }}
                >
                  确定清空
                </button>
                <button class="btn link small" onClick={() => setConfirmClear(false)}>
                  取消
                </button>
              </>
            ) : (
              <button class="btn link small" data-testid="muse-clear" onClick={() => setConfirmClear(true)}>
                清空这份列表
              </button>
            )}
          </p>
        )}
      </details>
    </div>
  );
}
