// X 时间线「隐藏广告帖」（DECISIONS §131）：两个信号都在才藏；标记只认整段文字、只认有依据的几种写法；检查结果报张数。
// 标记在卡片的哪个位置才算、整卡折叠、元素复用时恢复，见 e2e 的 x-ads。
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/config/defaults';
import { NO_X_ADS, X_AD_LABELS, isXAdLabel, xAdLine, xAdVerdict } from '../../src/core/x-ads';
import { sanitizeXDiagReport, xDiagSummary, type XDiagReport } from '../../src/core/x-context';
import { mergeSettings } from '../../src/services/repo';

describe('隐藏广告帖：双信号', () => {
  it('没有帖子链接 + 有标记才是广告；只满足一条的都不藏', () => {
    expect(xAdVerdict({ permalink: false, label: true })).toBe('ad');
    expect(xAdVerdict({ permalink: false, label: false })).toBe('linkless');
    expect(xAdVerdict({ permalink: true, label: true })).toBe('labelled');
    expect(xAdVerdict({ permalink: true, label: false })).toBe('post');
  });

  it('标记：整段文字正好是那个词，前后空白不算', () => {
    for (const t of ['广告', 'Ad', 'Promoted', '広告', 'プロモーション', ' 广告\n']) expect(isXAdLabel(t)).toBe(true);
  });

  it('只是带着这个词的、大小写不对的、空的都不算', () => {
    for (const t of ['', '广告主', '这是广告', 'ad', 'AD', 'Ads', 'Adobe', 'promoted', 'Promoted by X', 'Not an Ad']) expect(isXAdLabel(t)).toBe(false);
  });

  it('没有依据的界面语言不收：宁可不藏', () => {
    expect(Object.keys(X_AD_LABELS)).toEqual(['zh-CN', 'en', 'ja']);
    for (const t of ['廣告', '推廣', '推广', '광고', 'Anzeige', 'Publicité', 'Anuncio', 'Реклама']) expect(isXAdLabel(t)).toBe(false);
  });
});

describe('隐藏广告帖：设置', () => {
  it('默认开；以前存下的设置里没有这一项时也是开；关掉的留着', () => {
    expect(DEFAULT_SETTINGS.xContext.hideAds).toBe(true);
    expect(mergeSettings({ xContext: { enabled: true, authorBackground: true, replyPreview: false } } as never).xContext).toEqual({ enabled: true, authorBackground: true, replyPreview: false, hideAds: true, hoverTranslate: true, translateTo: 'zh', translateDelayMs: 600, highlightTerms: true, slangHint: true, translateLlm: false });
    expect(mergeSettings({ xContext: { hideAds: false } } as never).xContext.hideAds).toBe(false);
  });
});

describe('隐藏广告帖：检查 X 页面', () => {
  const report = (over: Partial<XDiagReport>): XDiagReport => {
    const base = sanitizeXDiagReport({ enabled: true, timeline: true, articles: 8, read: 6, badges: 6, author: { link: 6 }, anchor: { group: 6 }, kinds: { standalone: 6 } });
    if (!base) throw new Error('样本不成形');
    return { ...base, ...over };
  };

  it('结论和明细都写着藏了几张', () => {
    const s = xDiagSummary(report({ ads: { on: true, hidden: 2, total: 5, shown: 0, linkless: 1, labelled: 0 } }));
    expect(s.ok).toBe(true);
    expect(s.verdict).toContain('藏了 2 张广告帖');
    expect(s.lines.join('\n')).toContain('隐藏广告帖：开着，这一页现在藏着 2 张（这个标签页打开以来一共藏过 5 张）；只满足一条、没藏的：没有帖子链接但没认出广告标记 1 张、有广告标记但带着帖子链接 0 张');
  });

  it('一张都没藏时结论里不提；关着时说关着、认得出几张', () => {
    expect(xDiagSummary(report({ ads: { ...NO_X_ADS, on: true } })).verdict).not.toContain('广告帖');
    expect(xAdLine({ ...NO_X_ADS, shown: 3 })).toContain('隐藏广告帖：关着，一张都没藏；这一页认得出的广告 3 张');
  });

  it('页面上的卡片全是广告、都藏了：不当成"读不出骨架"', () => {
    const s = xDiagSummary(report({ articles: 2, read: 0, badges: 0, ads: { ...NO_X_ADS, on: true, hidden: 2, total: 2 } }));
    expect(s.ok).toBe(true);
    expect(s.verdict).toContain('都是广告帖');
  });

  it('页面交来的张数当不可信输入校验', () => {
    const d = sanitizeXDiagReport({ enabled: true, timeline: true, ads: { on: 'yes', hidden: 2.9, total: -1, shown: '3', linkless: 1e9, extra: 1 } });
    expect(d?.ads).toEqual({ on: false, hidden: 2, total: 0, shown: 0, linkless: 9999, labelled: 0 });
  });
});
