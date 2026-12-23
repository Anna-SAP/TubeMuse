// X 时间线「隐藏广告帖」（2026-12-24 新增，用户要求，见 DECISIONS §131）的纯逻辑：不碰页面，可以脱离浏览器单独测。
// 藏错一张正常帖，用户根本看不见，所以要两个信号都在才藏：卡片里没有帖子链接，而且作者栏右边有「广告」标记。
// 页面脚本（content/x-context.ts）只负责从 DOM 里抓这两个信号；标记在哪个位置才算、怎么藏，也在那边。

/**
 * 「广告」标记的写法，按 X 的界面语言分。只收有依据的（用户定的：没有把握的语言宁可不藏）：
 * - zh-CN：2026-12-24 在用户登录后的真实首页上看到的；
 * - en：X 帮助页写的 Promoted，2023-07 起改成 "Ad"（X Daily News 与 Search Engine Land 的报道，位置也是右上角、紧挨着"…"）；
 * - ja：日文报道里写的「広告」（右上角）和改版前的「プロモーション」。
 * 繁体中文、韩文等没有找到 X 界面上原样的写法：不收，那些语言的界面上广告照旧显示。
 */
export const X_AD_LABELS: Readonly<Record<string, readonly string[]>> = {
  'zh-CN': ['广告'],
  en: ['Ad', 'Promoted'],
  ja: ['広告', 'プロモーション'],
};

const LABELS = new Set(Object.values(X_AD_LABELS).flat());

/** 一段文字整段就是「广告」标记（大小写也要对）：不找"里面有没有这个词" */
export const isXAdLabel = (text: string): boolean => LABELS.has(text.replace(/\s+/g, ' ').trim());

export interface XAdSignals {
  /** 卡片里有帖子链接（网址正好是 /<用户>/status/<ID>；广告没有） */
  permalink: boolean;
  /** 作者栏右边、紧挨着"…"按钮的位置上有「广告」标记 */
  label: boolean;
}

/** ad = 两条都满足，藏；linkless = 只是没有帖子链接；labelled = 只是有标记；后三种都不藏 */
export type XAdVerdict = 'ad' | 'linkless' | 'labelled' | 'post';

export function xAdVerdict(s: XAdSignals): XAdVerdict {
  if (!s.permalink) return s.label ? 'ad' : 'linkless';
  return s.label ? 'labelled' : 'post';
}

/** 「检查 X 页面」里广告那一栏：全是张数 */
export interface XAdCounts {
  /** 设置里开着「隐藏广告帖」 */
  on: boolean;
  /** 这一页上现在藏着几张 */
  hidden: number;
  /** 这个标签页打开以来一共藏过几张（滚出去又滚回来的同一张只算一次） */
  total: number;
  /** 两条都满足、但没藏的（开关关着） */
  shown: number;
  /** 只满足一条、没藏的 */
  linkless: number;
  labelled: number;
}

export const NO_X_ADS: XAdCounts = { on: false, hidden: 0, total: 0, shown: 0, linkless: 0, labelled: 0 };

/** 检查结果里的那一行 */
export function xAdLine(a: XAdCounts): string {
  const half = `只满足一条、没藏的：没有帖子链接但没认出广告标记 ${a.linkless} 张、有广告标记但带着帖子链接 ${a.labelled} 张`;
  return a.on ? `隐藏广告帖：开着，这一页现在藏着 ${a.hidden} 张（这个标签页打开以来一共藏过 ${a.total} 张）；${half}` : `隐藏广告帖：关着，一张都没藏；这一页认得出的广告 ${a.shown} 张；${half}`;
}
