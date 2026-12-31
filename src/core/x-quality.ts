// X 播放器的清晰度档位（DECISIONS §162）：认菜单里的文字、比大小、没切到最高档时怎么说。只有纯逻辑，操作页面的在 content/x-quality.ts。

/** 菜单里的一档。level：数字档位（1080p → 1080）；"Auto / 自动"这种不是数字的是 0 */
export interface XQualityLevel {
  label: string;
  level: number;
  checked: boolean;
}

/** 档位的文字 → 数字："1080p" → 1080，"1080p60" → 1080；"Auto"、"1x"（播放速度）都是 0 */
export function xQualityLevel(label: string): number {
  const m = /^(\d{3,4})p(?:\d{2,3})?$/i.exec(label.trim());
  return m ? Number(m[1]) : 0;
}

/**
 * 齿轮菜单里的这一项是不是"Quality"：它后面写着现在的档位（"QualityAuto (1080p)""质量自动 (1080p)""Quality720p"，2026-12-31 实测），什么界面语言都认得出。
 * 档位还没写出来时退回认名字。同一个菜单里另有"播放速度"和"下载视频"，都不会认成它
 */
export function isXQualityItem(text: string): boolean {
  const t = text.replace(/\s+/g, ' ').trim();
  return /(?:^|\D)\d{3,4}p(?:\d{2,3})?\)?$/i.test(t) || /^(?:Quality|质量|画质|清晰度|畫質|品質|画質|화질)/i.test(t);
}

/** 菜单里实际列出的最高一档；一个数字档位都没有时 undefined（不凭空假设） */
export function topXQuality(levels: readonly XQualityLevel[]): number | undefined {
  const top = Math.max(0, ...levels.map((l) => l.level));
  return top > 0 ? top : undefined;
}

/** 画面到没到这一档：X 的档位数字就是解码画面的短边（横屏 1920×1080、竖屏 1080×1920 都是 1080p，2900×1556 是 1556p，2026-12-31 实测）。差一两个像素是编码取整 */
export function reachesXQuality(width: number, height: number, level: number): boolean {
  return Math.min(width, height) >= level - 2;
}

/** 没能切到最高档的原因 */
export type XQualityMiss = 'no-menu' | 'timeout' | 'interrupted';

export interface XQualityNote {
  /** 为了这一帧切过档：晚的那一点是在等切档，不是页面忙 */
  switched?: true;
  missed?: XQualityMiss;
  /** 菜单里列出的最高一档（读到了才有） */
  top?: number;
  /** 截完没能把 Quality 调回去：原来是哪一档 */
  stuck?: string;
}

/** 截图结果里关于清晰度的那句话；截到的就是最高档、也恢复好了时没有 */
export function xQualityNotes(q: XQualityNote | undefined, width: number, height: number): string[] {
  const out: string[] = [];
  if (q?.missed) {
    const why = {
      'no-menu': '没能从 X 播放器的设置里读到清晰度列表',
      timeout: `等了一会儿，画面还没升到 ${q.top ?? ''}p，多半是网络慢`,
      interrupted: '切换途中视频被换掉或停止加载了',
    }[q.missed];
    out.push(`未能切到最高档：这张是 ${width}×${height}，按当时实际的画面存的，没有放大。原因：${why}。`);
  }
  if (q?.stuck) out.push(`没能把播放器的清晰度调回原来的「${q.stuck}」，要的话请在播放器的设置里自己选回来。`);
  return out;
}
