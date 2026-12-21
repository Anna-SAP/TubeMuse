// 当日日期（用户 2026-12-07 要求，见 DECISIONS §102）：公历 + 农历月日、干支年、生肖年、节气，放在侧边栏最顶部。
// 版本号（用户 2026-12-21 要求，见 DECISIONS §114）也在标题栏里，紧跟在"TubeMuse"后面、日期前面。
// - Firefox：写进浏览器自己的侧边栏标题栏（"TubeMuse 版本号"右边）——那一栏是浏览器的界面，扩展唯一能动的是标题文字（sidebarAction.setTitle）。
//   只改这一个窗口的；侧边栏关上之后由后台在零点和例行检查时改回去（services/today-title.ts），免得第二天还留着旧日期。
//   标题栏放不下（侧边栏窄）时浏览器用省略号截断，这时页面顶部补一行完整的。
// - Chrome：侧边栏标题栏的文字取自 manifest（short_name，构建时写成"TubeMuse 版本号"），扩展运行时改不了——日期写在页面最顶部（标题栏正下方）、吸顶的头部里，和标题栏一样一直看得见。
// 每次打开侧边栏按当时的本机日期现算，不存；开着过了零点自己换。纯逻辑在 core/lunar.ts。
import { useEffect, useState } from 'preact/hooks';
import { TODAY_BAR } from '../../config/defaults';
import { calendarDay, civilDayOf, DATE_SEPARATOR, dateHint, dateLine, dateParts, msUntilNextDay, sameCivilDay, type CivilDay } from '../../core/lunar';
import { IS_FIREFOX } from '../../platform';
import { sidebarAction, TODAY_TITLE_ALARM } from '../../services/today-title';

/** 本机时区的今天；过了零点（或电脑睡过零点、换了时区）自己更新 */
export function useToday(): CivilDay {
  const [day, setDay] = useState(() => civilDayOf(new Date()));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      const now = new Date();
      const next = civilDayOf(now);
      setDay((prev) => (sameCivilDay(prev, next) ? prev : next));
      clearTimeout(timer);
      // 零点一过就换；另外每隔一会儿看一眼：电脑睡过零点时定时器会晚到
      timer = setTimeout(refresh, Math.min(msUntilNextDay(now) + 200, TODAY_BAR.recheckMs));
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);
  return day;
}

/** 这个页面是不是真的装在 Firefox 的侧边栏里（不是被当成普通标签页打开） */
function inFirefoxSidebar(): boolean {
  if (!IS_FIREFOX || !sidebarAction()) return false;
  try {
    return chrome.extension.getViews({ type: 'sidebar' } as unknown as chrome.extension.FetchProperties).includes(window);
  } catch {
    return false;
  }
}

/** 标题栏原来的标题（manifest 里的 sidebar_action.default_title） */
function baseTitle(): string {
  const m = chrome.runtime.getManifest() as unknown as { sidebar_action?: { default_title?: string } };
  return m.sidebar_action?.default_title ?? 'TubeMuse';
}

/**
 * 版本号（用户 2026-12-21 要求，见 DECISIONS §114）：标题栏里紧跟在"TubeMuse"后面，写法和扩展管理页一样（名字、空格、版本号）。
 * 每次从 manifest 现读（chrome.runtime.getManifest().version），和扩展管理页显示的是同一个值，升级后不用改任何地方。
 * 这里只管 Firefox（标题文字由扩展写）；Chrome 的标题栏取的是 manifest 的 short_name，构建时写好（scripts/build.mjs）。
 */
export const titleWithVersion = (base: string, version: string): string => (version ? `${base} ${version}` : base);

/** "TubeMuse 版本号"和日期之间隔一个全角空格（标题栏里只能是一段纯文字） */
export const titleWithDate = (base: string, line: string): string => `${base}\u3000${line}`;

/** 估一下标题栏放不放得下：量出标题的宽度，加上标题以外占掉的那一截，和侧边栏的宽度比 */
function titleFits(title: string): boolean {
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return true;
  ctx.font = TODAY_BAR.firefoxTitleFont;
  return ctx.measureText(title).width + TODAY_BAR.firefoxTitleChromePx <= window.innerWidth;
}

/**
 * 把日期写进 Firefox 的侧边栏标题栏。返回这一行现在在哪儿看得全：
 * 'titlebar' = 标题栏里；'page' = 要在页面顶部显示（Chrome、写不进标题栏、或标题栏太窄被截断）；'pending' = 还在写。
 */
function useTitleBar(line: string): 'titlebar' | 'page' | 'pending' {
  const [sidebar] = useState(inFirefoxSidebar);
  const [windowId, setWindowId] = useState<number>();
  const [written, setWritten] = useState<'pending' | 'ok' | 'failed'>('pending');
  const [fits, setFits] = useState(true);
  const title = titleWithDate(titleWithVersion(baseTitle(), chrome.runtime.getManifest().version), line);

  useEffect(() => {
    if (!sidebar) return;
    void chrome.windows.getCurrent().then(
      (w) => setWindowId(w.id),
      () => setWritten('failed'),
    );
  }, [sidebar]);

  useEffect(() => {
    if (!sidebar || windowId === undefined) return;
    let stale = false;
    void sidebarAction()!
      .setTitle({ title, windowId })
      .then(
        () => {
          if (!stale) setWritten('ok');
          // 侧边栏关上之后页面改不回标题（见 services/today-title.ts）：订一个零点的闹钟，让后台把关着的窗口的标题改回去
          void chrome.alarms.create(TODAY_TITLE_ALARM, { when: Date.now() + msUntilNextDay(new Date()) + 1000 }).catch(() => undefined);
        },
        () => !stale && setWritten('failed'),
      );
    return () => {
      stale = true;
    };
  }, [sidebar, windowId, title]);

  useEffect(() => {
    if (!sidebar) return;
    const measure = () => setFits(titleFits(title));
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [sidebar, title]);

  if (!sidebar || written === 'failed') return 'page';
  if (written === 'pending') return 'pending';
  return fits ? 'titlebar' : 'page';
}

/** 页面最顶部（吸顶头部的第一行）的日期行；Firefox 上标题栏里看得全时不显示（不重复） */
export function TodayBar() {
  const day = calendarDay(useToday());
  const where = useTitleBar(dateLine(day));
  if (where !== 'page') return null;
  const parts = dateParts(day);
  return (
    <div class="today" data-testid="today" title={dateHint(day)}>
      {parts.map((p, i) => (
        <>
          {i > 0 && DATE_SEPARATOR}
          <span class="today-part">{p}</span>
        </>
      ))}
    </div>
  );
}
