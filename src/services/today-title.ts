// 当日日期（DECISIONS §102）在 Firefox 上写进浏览器的侧边栏标题栏（ui/sidepanel/today.tsx）。这里是侧边栏页面和后台共用的那一小块：
// 侧边栏关上之后，带日期的标题还留在 Firefox 的「查看 → 侧栏」菜单里——页面卸载时发出的接口调用 Firefox 不处理（161 实测），
// 页面自己改不回去，所以由后台来：过了零点（侧边栏页面订的一次性闹钟）和每次例行检查时，把侧边栏关着的窗口的标题改回原样。
// 这样关着的时候菜单里最多留着当天的日期，不会留到第二天；下次打开也不会先闪一下昨天的。

/** 零点改回标题的闹钟（一次性；每次写标题时由侧边栏页面重订） */
export const TODAY_TITLE_ALARM = 'tubemuse-today-title';

export interface SidebarAction {
  /** title 为 null = 去掉这个窗口的标题，回到 manifest 里的默认标题 */
  setTitle(details: { title: string | null; windowId?: number }): Promise<void>;
  isOpen(details: { windowId?: number }): Promise<boolean>;
}

/** Firefox 的侧边栏接口；Chrome 没有 */
export const sidebarAction = (): SidebarAction | undefined => (chrome as unknown as { sidebarAction?: SidebarAction }).sidebarAction;

/** 侧边栏关着的窗口：标题改回默认。开着的不动（它的页面自己会按当天的日期写） */
export async function resetClosedSidebarTitles(): Promise<void> {
  const sidebar = sidebarAction();
  if (!sidebar) return;
  for (const w of await chrome.windows.getAll()) {
    if (w.id === undefined) continue;
    if (!(await sidebar.isOpen({ windowId: w.id }))) await sidebar.setTitle({ title: null, windowId: w.id });
  }
}
