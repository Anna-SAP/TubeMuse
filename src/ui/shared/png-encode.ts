// 把一帧没压缩的像素编成 PNG（Capture，见 DECISIONS §159）。只用浏览器自带的编码器，和以前 canvas.toBlob() 出来的是同一种无损 PNG。
import { base64ToBytes } from '../../core/clips';

/** 送来的像素：RGBA、每样 8 位，按顺序切成几块、各自转成 base64 */
export interface RawFrame {
  parts: string[];
  width: number;
  height: number;
}

/**
 * 编成 PNG。要在 Worker 里跑才快：Chrome 在 Worker 里直接编；在页面主线程上（哪怕是扩展自己的页面）只用空闲时间慢慢编，
 * 忙的时候要等好几秒。
 */
export async function encodeRgbaPng(f: RawFrame): Promise<Blob> {
  const pixels = new Uint8ClampedArray(f.width * f.height * 4);
  let at = 0;
  for (const part of f.parts) {
    const bytes = base64ToBytes(part);
    if (at + bytes.length > pixels.length) throw new Error('像素比画面多');
    pixels.set(bytes, at);
    at += bytes.length;
  }
  if (at !== pixels.length) throw new Error('像素没有送全');
  const canvas = new OffscreenCanvas(f.width, f.height);
  // alpha: false：和以前一样，PNG 里没有透明通道
  const g = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  if (!g) throw new Error('浏览器没能创建画布');
  g.putImageData(new ImageData(pixels, f.width, f.height), 0, 0);
  return canvas.convertToBlob({ type: 'image/png' });
}
