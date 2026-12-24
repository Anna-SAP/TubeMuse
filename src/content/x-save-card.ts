// X 解读「存为 PNG」的页面部分（2026-12-25 新增，见 DECISIONS §139）：把 core/x-save-card.ts 排好的版画到一张不放进页面的画布上，
// 在本机编成 PNG，由浏览器存进下载文件夹。
// - 只画文字、色块和线：不截 X 的页面，不画头像和图片（那要另发请求，画进来画布也就导不出来了），不发网络请求，不经过扩展后台。
// - 帖子、译文、大模型写的都用 fillText 一行一行当文字画，没有 HTML。
// - 下载链接也不放进页面；整个脚本只有这一处 .click()（点的是我们自己的下载链接）和一处 .download（构建时检查）。

import { X_TRANSLATE } from '../config/defaults';
import { fitXCard, xSaveSections, type XDraw, type XSaveInput } from '../core/x-save-card';

const FONT = 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';

type Palette = Record<'bg' | 'panel' | 'line' | 'mark' | Extract<XDraw, { kind: 'text' }>['tone'], string>;
/** 和解读区同一套颜色（见 x-context.ts 的 CSS）；底色跟 X 现在是深是浅 */
const LIGHT: Palette = { bg: '#ffffff', panel: '#f1f4f6', line: '#d5dde3', mark: X_TRANSLATE.markColor.light, text: '#0f1419', muted: '#536471', standalone: '#536471', unknown: '#536471', reply: '#1a8cd8', quote: '#7856ff', repost: '#008f5f', 'thread-middle': '#b5650b', 'thread-tail': '#b5650b' };
const DARK: Palette = { bg: '#15181c', panel: '#1f2429', line: '#39424a', mark: X_TRANSLATE.markColor.dark, text: '#e7e9ea', muted: '#8b98a5', standalone: '#8b98a5', unknown: '#8b98a5', reply: '#1d9bf0', quote: '#a08bff', repost: '#00ba7c', 'thread-middle': '#e8a13a', 'thread-tail': '#e8a13a' };

function draw(ctx: CanvasRenderingContext2D, items: readonly XDraw[], c: Palette): void {
  ctx.textBaseline = 'alphabetic';
  for (const it of items) {
    if (it.kind === 'text') {
      ctx.font = `${it.weight} ${it.px}px ${FONT}`;
      ctx.direction = it.rtl ? 'rtl' : 'ltr';
      ctx.textAlign = it.rtl ? 'right' : 'left';
      ctx.fillStyle = c[it.tone];
      ctx.fillText(it.text, it.x, it.y);
      continue;
    }
    ctx.beginPath();
    ctx.roundRect(it.x, it.y, it.w, it.h, it.r);
    if (it.paint === 'panel' || it.paint === 'mark' || it.r === 0) {
      ctx.fillStyle = it.paint === 'badge' ? c.line : c[it.paint];
      ctx.fill();
      continue;
    }
    ctx.lineWidth = 2;
    ctx.strokeStyle = it.paint === 'badge' ? c[it.badge ?? 'unknown'] : c.line;
    // 判定不了的是虚线框，和页面上一样
    ctx.setLineDash(it.badge === 'unknown' ? [8, 6] : []);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

/** 画好、编成 PNG。做不成时返回给用户看的原因 */
export async function renderXCard(input: XSaveInput, dark: boolean): Promise<Blob | string> {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return '浏览器没有给出画布，刷新页面后再试';
  const measure = (text: string, px: number, weight: number): number => {
    ctx.font = `${weight} ${px}px ${FONT}`;
    return ctx.measureText(text).width;
  };
  const card = fitXCard(xSaveSections(input), measure);
  if (!card) return '这一条太长，一张图放不下；没有存，免得只存下一半';
  canvas.width = card.width;
  canvas.height = card.height;
  const palette = dark ? DARK : LIGHT;
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, card.width, card.height);
  draw(ctx, card.items, palette);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
  return blob ?? '图画好了，但浏览器没能把它编成 PNG；关掉几个标签页再试';
}

/** 交给浏览器存进下载文件夹（不经过网络；这个地址只在这个页面里有效） */
export function savePng(blob: Blob, fileName: string): void {
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
