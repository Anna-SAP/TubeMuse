import { IS_FIREFOX } from '../../platform';

/**
 * Chrome 的下载限流（DownloadRequestLimiter，见 DECISIONS §50、§159）：一个页面每被你点一下（或按一下键）只放行一个下载，
 * 没有新的点击又来第二个就拦下，而且页面收不到任何消息——文件就这么没了。这里照它的规矩记账，轮不到就先等着。
 */
export class DownloadGate {
  /** 页面刚打开时本来就放行一个 */
  private open = true;
  private lastAt = Number.NEGATIVE_INFINITY;
  private readonly waiting: (() => void)[] = [];

  /** graceMs：下载刚发出去、浏览器那边可能还没记上账，这时点的那一下不算数（宁可多等一下，不冒险丢文件） */
  constructor(
    private readonly limited: boolean,
    private readonly graceMs = 30,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** 你点了一下或按了一下键 */
  gesture(): void {
    if (this.now() - this.lastAt < this.graceMs) return;
    this.open = true;
    this.waiting.shift()?.();
  }

  /** 发出了一个下载 */
  used(): void {
    this.open = false;
    this.lastAt = this.now();
  }

  /** 现在就能存时立刻执行 save；轮不到时排队，等你下一次点击。返回要不要等 */
  run(save: () => void): 'now' | 'waiting' {
    if (!this.limited || (this.open && this.waiting.length === 0)) {
      save();
      return 'now';
    }
    this.waiting.push(save);
    return 'waiting';
  }
}

export const downloadGate = new DownloadGate(!IS_FIREFOX);
if (typeof window !== 'undefined' && !IS_FIREFOX) {
  for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, (e) => e.isTrusted && downloadGate.gesture(), { capture: true });
}

/** 在扩展页面里把数据存成文件（浏览器下载，不经过网络） */
export function downloadBlob(filename: string, blob: Blob): void {
  downloadGate.used();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/** 在扩展页面里把文本存成文件 */
export function downloadText(filename: string, text: string, mime = 'text/markdown;charset=utf-8'): void {
  downloadBlob(filename, new Blob([text], { type: mime }));
}

export function openInCurrentTab(videoId: string): void {
  void chrome.tabs.update({ url: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}` });
}
