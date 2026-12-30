// Capture 的编码 Worker：收一帧像素，回一张 PNG。只算，不碰网络、存储和页面（见 DECISIONS §159）。
import { encodeRgbaPng, type RawFrame } from '../shared/png-encode';

export type EncodeJob = RawFrame & { id: number };
export type EncodeResult = { id: number; png: Blob } | { id: number; error: string };

const scope = globalThis as unknown as { onmessage: ((e: MessageEvent<EncodeJob>) => void) | null; postMessage(m: EncodeResult): void };

scope.onmessage = ({ data }) => {
  encodeRgbaPng(data).then(
    (png) => scope.postMessage({ id: data.id, png }),
    (e: unknown) => scope.postMessage({ id: data.id, error: e instanceof Error ? e.message : String(e) }),
  );
};
