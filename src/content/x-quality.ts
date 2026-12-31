// X 的 Capture 要截最高档（用户 2026-12-31 批准的红线变更，见 DECISIONS §162）：截之前把 X 播放器自己的 Quality 切到菜单里最高的一档，截完切回去。
//
// 只点 X 播放器自己的三种东西，全部经过 pressXQuality 这一处：这个视频的齿轮、齿轮菜单里的"Quality"、Quality 列表里的一档。
// 同一个菜单里的"播放速度""下载视频"，帖子的转帖、分享、更多，都不点。不模拟事件、不发网络请求、不读流地址和 manifest。
// 齿轮只有鼠标停在视频上或视频暂停时才在页面上：不在时把视频暂停几十毫秒让它出来，点开后马上接着放。
import { CLIPS } from '../config/defaults';
import { isXQualityItem, reachesXQuality, topXQuality, xQualityLevel, type XQualityLevel, type XQualityMiss } from '../core/x-quality';

const GEAR = 'button[aria-haspopup="menu"]';
const POLL_MS = 16;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function until<T>(read: () => T | null | undefined | false, deadline: number): Promise<T | undefined> {
  for (;;) {
    const got = read();
    if (got) return got;
    if (performance.now() >= deadline) return undefined;
    await sleep(POLL_MS);
  }
}

/**
 * 这个视频的播放器里的齿轮。从 <video> 往上，第一个带进度条的盒子就是播放器：里面正好有这一个视频、正好一个会弹菜单的按钮，才算认出来。
 * 再往上就是帖子了（转帖、分享、更多也是会弹菜单的按钮；全屏视图里它们和播放器在同一个弹层里），所以到这一层为止，认不准就当没有
 */
function xGear(video: HTMLVideoElement): HTMLElement | null {
  for (let box = video.parentElement; box && box !== document.body && box.tagName !== 'ARTICLE'; box = box.parentElement) {
    if (box.querySelectorAll('video').length !== 1) return null;
    if (!box.querySelector('[role="slider"]')) continue;
    const gears = box.querySelectorAll<HTMLElement>(GEAR);
    return gears.length === 1 ? gears[0]! : null;
  }
  return null;
}

const textOf = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();
const isOpen = (gear: Element) => gear.getAttribute('aria-expanded') === 'true';
const menuNode = (gear: Element) => document.getElementById(gear.getAttribute('aria-controls') || ' ');

/** 齿轮现在开着的菜单。菜单不在播放器里，靠齿轮的 aria-controls 找；关掉后它还会留一小会儿（收起的动画），所以要先看齿轮是不是开着 */
function openMenu(gear: Element): HTMLElement | null {
  const menu = isOpen(gear) ? menuNode(gear) : null;
  return menu?.getAttribute('role') === 'menu' ? menu : null;
}

/** 列着数字档位的那一组单选项；播放速度那一组（1x、1.5x）没有数字档位，不算 */
function qualityRadios(menu: Element): HTMLElement[] {
  const radios = [...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  return radios.some((r) => xQualityLevel(textOf(r)) > 0) ? radios : [];
}

/**
 * 唯一点击 X 页面的地方。点之前再认一遍：只能是这个视频的齿轮、它菜单里的"Quality"，或 Quality 列表里的一档；别的一律不点
 */
function pressXQuality(video: HTMLVideoElement, target: HTMLElement): boolean {
  const gear = xGear(video);
  const menu = gear && openMenu(gear);
  const ours = target === gear || (!!menu && menu.contains(target) && (qualityRadios(menu).includes(target) || (target.getAttribute('role') === 'menuitem' && isXQualityItem(textOf(target)))));
  if (!ours) return false;
  target.click();
  return true;
}

/** 选一档。选完菜单自己会关：等它关，免得接着点齿轮时又把它点开 */
async function pickLevel(video: HTMLVideoElement, menu: Menu, el: HTMLElement): Promise<boolean> {
  if (!pressXQuality(video, el)) return false;
  await until(() => !menu.gear.isConnected || !isOpen(menu.gear), performance.now() + CLIPS.captureGearTimeoutMs);
  return true;
}

interface Menu {
  gear: HTMLElement;
  options: (XQualityLevel & { el: HTMLElement })[];
}

async function closeMenu(video: HTMLVideoElement, gear: HTMLElement, deadline: number): Promise<boolean> {
  if (isOpen(gear)) pressXQuality(video, gear);
  return !!(await until(() => !gear.isConnected || (!isOpen(gear) && !menuNode(gear)), deadline));
}

/** 打开齿轮 → Quality，读出档位列表。读不到时把打开的菜单关掉，返回 undefined。放着的视频全程接着放（最多为了让齿轮出来停几十毫秒） */
async function openQuality(video: HTMLVideoElement): Promise<Menu | undefined> {
  const deadline = performance.now() + CLIPS.captureMenuTimeoutMs;
  let resume = false;
  const playOn = () => {
    if (!resume) return;
    resume = false;
    if (video.isConnected && video.paused) video.play().catch(() => undefined);
  };
  try {
    let gear = xGear(video);
    if (!gear) {
      if (!video.paused && !video.ended) {
        resume = true;
        video.pause();
      }
      gear = (await until(() => xGear(video), performance.now() + CLIPS.captureGearTimeoutMs)) ?? null;
      if (!gear) return undefined;
    }
    // 你自己开着菜单，或者上一次的还在收起：先等它关掉，再从头打开
    if (!(await closeMenu(video, gear, deadline))) return undefined;
    if (!pressXQuality(video, gear)) return undefined;
    playOn();
    const found = await until(() => {
      const menu = openMenu(gear);
      const items = menu ? [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].filter((i) => isXQualityItem(textOf(i))) : [];
      return items.length === 1 && items[0];
    }, deadline);
    const radios =
      found && pressXQuality(video, found)
        ? await until(() => {
            const menu = openMenu(gear);
            const list = menu ? qualityRadios(menu) : [];
            return list.length > 0 && list;
          }, deadline)
        : undefined;
    const options = (radios ?? []).map((el) => ({ el, label: textOf(el), level: xQualityLevel(textOf(el)), checked: el.getAttribute('aria-checked') === 'true' }));
    // 认不出现在选着哪一档：切过去就没法恢复，不动它
    if (options.filter((o) => o.checked).length === 1) return { gear, options };
    await closeMenu(video, gear, performance.now() + CLIPS.captureGearTimeoutMs);
    return undefined;
  } finally {
    playOn();
  }
}

/** 等画面真正升到这一档 */
async function waitForLevel(video: HTMLVideoElement, level: number, wanted: () => boolean): Promise<'reached' | XQualityMiss> {
  const src = video.currentSrc;
  const deadline = performance.now() + CLIPS.captureQualityTimeoutMs;
  let resyncAt = performance.now() + CLIPS.captureResyncMs;
  for (;;) {
    if (!video.isConnected || video.currentSrc !== src || !wanted()) return 'interrupted';
    if (reachesXQuality(video.videoWidth, video.videoHeight, level) && video.readyState >= 2 && !video.seeking) return 'reached';
    if (performance.now() >= deadline) return 'timeout';
    // 暂停着时，换了档画面也不会自己重画：跳到同一个时间点，让播放器按新的一档重新解码这一帧（位置不变）
    if (video.paused && !video.seeking && performance.now() >= resyncAt) {
      const at = video.currentTime;
      video.currentTime = at;
      resyncAt = performance.now() + CLIPS.captureResyncMs;
    }
    await sleep(POLL_MS);
  }
}

/** 把 Quality 调回 label 那一档。你在这期间自己改过档的话，听你的，不动 */
async function restoreQuality(video: HTMLVideoElement, src: string, switchedTo: number, label: string): Promise<boolean> {
  for (let tries = 0; tries < 2; tries++) {
    // 视频已经换掉：X 的档位只管那一个视频，不用恢复
    if (!video.isConnected || video.currentSrc !== src) return true;
    const menu = await openQuality(video);
    if (!menu) continue;
    const back = menu.options.find((o) => o.label === label);
    const byUser = menu.options.find((o) => o.checked)!.level !== switchedTo;
    const pressed = !byUser && !!back && (await pickLevel(video, menu, back.el));
    await closeMenu(video, menu.gear, performance.now() + CLIPS.captureGearTimeoutMs);
    if (byUser || pressed) return true;
  }
  return !video.isConnected;
}

/** 每个视频的最高档，读过一次就记住：之后已经在最高档时，不用再打开菜单 */
const tops = new WeakMap<HTMLVideoElement, { src: string; top: number }>();

const knownTop = (video: HTMLVideoElement) => {
  const t = tops.get(video);
  return t && t.src === video.currentSrc ? t.top : undefined;
};

/** 已经知道这个视频的最高档，而且现在的画面就是它 */
export function atKnownTop(video: HTMLVideoElement): boolean {
  const top = knownTop(video);
  return top !== undefined && reachesXQuality(video.videoWidth, video.videoHeight, top);
}

export interface TopQualityResult<T> {
  /** 切好之后截的；没有这一项 = 用按下去那一刻先截的那一张（它已经是最高档，或者没能切） */
  shot?: T;
  top?: number;
  missed?: XQualityMiss;
  stuck?: string;
}

/** 同一时间只有一次在操作菜单：后面的等前面的恢复完再开始 */
let last: Promise<unknown> = Promise.resolve();

/**
 * 切到最高档，在画面真正升上去的那一刻调 draw()，再把档位、播放 / 暂停恢复成原来的样子。
 * width、height 是按下去那一刻的画面：读到列表后发现它已经是最高档，就什么都不切。
 * wanted() 变成 false（这一张不要了）时不再等，照样恢复。
 */
export function withTopQuality<T>(video: HTMLVideoElement, width: number, height: number, wanted: () => boolean, draw: () => T | undefined): Promise<TopQualityResult<T>> {
  const run = last.then(() => switchAndDraw(video, width, height, wanted, draw));
  last = run.catch(() => undefined);
  return run;
}

async function switchAndDraw<T>(video: HTMLVideoElement, width: number, height: number, wanted: () => boolean, draw: () => T | undefined): Promise<TopQualityResult<T>> {
  if (!wanted() || !video.isConnected) return { missed: 'interrupted' };
  const src = video.currentSrc;
  const focused = document.activeElement;
  const menu = await openQuality(video);
  if (!menu) return { missed: 'no-menu' };
  try {
    const top = topXQuality(menu.options)!;
    tops.set(video, { src, top });
    if (reachesXQuality(width, height, top) || !wanted()) {
      await closeMenu(video, menu.gear, performance.now() + CLIPS.captureGearTimeoutMs);
      return { top };
    }
    const before = menu.options.find((o) => o.checked)!;
    const best = menu.options.find((o) => o.level === top)!;
    // 已经选着最高档、只是画面还没跟上（刚切过来）：点它等于关上菜单，之后也不用恢复
    if (!(await pickLevel(video, menu, best.el))) return { top, missed: 'no-menu' };
    const waited = await waitForLevel(video, top, wanted);
    // 没升上去也按现在的画面截；画面正好出不来（缓冲）时 draw() 给不出，用按下去那一刻的
    const shot = waited === 'interrupted' ? undefined : draw();
    const ok = before.level === top ? true : await restoreQuality(video, src, top, before.label);
    return { top, ...(shot !== undefined ? { shot } : {}), ...(waited !== 'reached' || shot === undefined ? { missed: waited === 'reached' ? 'interrupted' : waited } : {}), ...(ok ? {} : { stuck: before.label }) };
  } finally {
    // 打开菜单会把焦点带到播放器的齿轮上：还回去，免得你回到页面按空格变成打开菜单
    if (document.activeElement === menu.gear) {
      if (focused instanceof HTMLElement && focused !== document.body && focused !== menu.gear && focused.isConnected) focused.focus({ preventScroll: true });
      else menu.gear.blur();
    }
  }
}
