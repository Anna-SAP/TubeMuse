import { describe, expect, it } from 'vitest';
import { CLIPS } from '../../src/config/defaults';
import { isXQualityItem, reachesXQuality, topXQuality, xQualityLevel, xQualityNotes } from '../../src/core/x-quality';

const levels = (...labels: string[]) => labels.map((label) => ({ label, level: xQualityLevel(label), checked: label === labels[0] }));

describe('X 的清晰度档位（DECISIONS §162）', () => {
  it('档位文字 → 数字；Auto 和播放速度不是档位', () => {
    expect(xQualityLevel('1080p')).toBe(1080);
    expect(xQualityLevel(' 270p ')).toBe(270);
    expect(xQualityLevel('1080p60')).toBe(1080);
    for (const t of ['Auto', '自动', '1x', '1.5x', '', '1080', 'Auto (720p)']) expect(xQualityLevel(t)).toBe(0);
  });

  it('齿轮菜单里只认得出 Quality 那一项（真实页面上的文字）', () => {
    for (const t of ['QualityAuto (1080p)', 'QualityAuto (720p)', 'Quality720p', '质量自动 (1080p)', 'QualitätAutomatisch (720p)', 'Quality', '画质']) expect(isXQualityItem(t)).toBe(true);
    for (const t of ['Playback speed1x', '播放速度1x', 'Playback speed1.5x', 'Download video', '下载视频', '']) expect(isXQualityItem(t)).toBe(false);
  });

  it('最高档是菜单里列出的最大数字，不是 Auto；没有数字档位时不猜', () => {
    expect(topXQuality(levels('Auto', '320p', '480p', '720p', '1080p'))).toBe(1080);
    expect(topXQuality(levels('Auto', '1556p', '270p', '1080p'))).toBe(1556);
    expect(topXQuality(levels('Auto', '320p', '720p'))).toBe(720);
    expect(topXQuality(levels('Auto'))).toBeUndefined();
    expect(topXQuality([])).toBeUndefined();
  });

  it('到没到这一档看画面的短边（横屏、竖屏、非标准尺寸，都是真实页面上量到的）', () => {
    expect(reachesXQuality(1920, 1080, 1080)).toBe(true);
    expect(reachesXQuality(1080, 1920, 1080)).toBe(true);
    expect(reachesXQuality(2579, 1080, 1080)).toBe(true);
    expect(reachesXQuality(2900, 1556, 1556)).toBe(true);
    expect(reachesXQuality(320, 569, 320)).toBe(true);
    expect(reachesXQuality(1280, 720, 1080)).toBe(false);
    expect(reachesXQuality(720, 1280, 1080)).toBe(false);
    expect(reachesXQuality(0, 0, 320)).toBe(false);
  });

  it('没切到最高档：写明实际尺寸和原因；切到了、恢复好了就不多说', () => {
    expect(xQualityNotes(undefined, 1920, 1080)).toEqual([]);
    expect(xQualityNotes({ switched: true, top: 1080 }, 1920, 1080)).toEqual([]);
    const timeout = xQualityNotes({ switched: true, missed: 'timeout', top: 1080 }, 1280, 720);
    expect(timeout).toHaveLength(1);
    expect(timeout[0]).toMatch(/^未能切到最高档：这张是 1280×720/);
    expect(timeout[0]).toContain('还没升到 1080p');
    expect(xQualityNotes({ missed: 'no-menu' }, 1280, 720)[0]).toContain('没能从 X 播放器的设置里读到清晰度列表');
    expect(xQualityNotes({ missed: 'interrupted', top: 1080 }, 1280, 720)[0]).toContain('未能切到最高档');
    expect(xQualityNotes({ switched: true, top: 1080, stuck: 'Auto' }, 1920, 1080)).toEqual(['没能把播放器的清晰度调回原来的「Auto」，要的话请在播放器的设置里自己选回来。']);
  });

  it('最慢的情况（打开菜单、等切档、恢复试两次）也赶在侧边栏说"页面没有响应"之前', () => {
    const open = CLIPS.captureMenuTimeoutMs + 2 * CLIPS.captureGearTimeoutMs;
    expect(open + CLIPS.captureGearTimeoutMs + CLIPS.captureQualityTimeoutMs + 2 * (open + 2 * CLIPS.captureGearTimeoutMs)).toBeLessThan(CLIPS.captureReplyTimeoutMs);
  });
});
