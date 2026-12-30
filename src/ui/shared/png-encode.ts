// 把一帧没压缩的像素编成 PNG（Capture，见 DECISIONS §159）。只用浏览器自带的编码器，和以前 canvas.toBlob() 出来的是同一种无损 PNG。
import { base64ToBytes } from '../../core/clips';

/** 送来的像素：RGB、每样 8 位，按顺序切成几块、各自转成 base64 */
export interface RawFrame {
  parts: string[];
  width: number;
  height: number;
}

/** 按顺序拼回来，补上不透明的 A。一块可以从一个点的中间切开 */
export function rgbaFromParts(f: RawFrame): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(f.width * f.height * 4).fill(255);
  let at = 0;
  for (const part of f.parts) {
    const bytes = base64ToBytes(part);
    if (at + bytes.length > f.width * f.height * 3) throw new Error('像素比画面多');
    // at 是第几个颜色分量；每 3 个分量跳过一个 A
    let o = Math.floor(at / 3) * 4 + (at % 3);
    let c = at % 3;
    for (let i = 0; i < bytes.length; i++) {
      out[o++] = bytes[i]!;
      if (++c === 3) {
        c = 0;
        o++;
      }
    }
    at += bytes.length;
  }
  if (at !== f.width * f.height * 3) throw new Error('像素没有送全');
  return out;
}

/**
 * 编成 PNG。要在 Worker 里跑才快：Chrome 在 Worker 里直接编；在页面主线程上（哪怕是扩展自己的页面）只用空闲时间慢慢编，
 * 忙的时候要等好几秒。
 */
export async function encodeRgbPng(f: RawFrame): Promise<Blob> {
  const pixels = rgbaFromParts(f);
  const canvas = new OffscreenCanvas(f.width, f.height);
  // alpha: false：有显卡加速时，和以前一样 PNG 里没有透明通道。没有显卡加速、或者加了 willReadFrequently 时，Chrome 编出来的多一条全不透明的
  // 透明通道，文件大两成，像素一样（158 实测）：所以不加它
  const g = canvas.getContext('2d', { alpha: false });
  if (!g) throw new Error('浏览器没能创建画布');
  g.putImageData(new ImageData(pixels, f.width, f.height), 0, 0);
  return canvas.convertToBlob({ type: 'image/png' });
}
