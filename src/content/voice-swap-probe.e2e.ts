// 只在 e2e 构建里：量这个视频实际出去的声音（主频与响度），连同当时的视频位置写到页面根元素的 data-voice-probe 上，供测试核对
// "换没换、换成了什么、晚了多少"。正式版用的是 voice-swap-probe.ts（空的）。

export function attachVoiceProbe(ctx: AudioContext, out: AudioNode, video: HTMLVideoElement): void {
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  out.connect(analyser);
  const buf = new Float32Array(analyser.fftSize);
  const log: [number, number, number, number, number][] = [];
  // 延后的那张画布此刻画的是什么（中间偏下一小块的灰度；测试片源的灰度随时间线性变亮）：拿它和此刻出去的声音对，
  // 量的才是"看到的"和"听到的"差多少——video.currentTime 在机器很忙时和真正送进来的声音能差出零点几秒，不能当尺子
  // 用不属于页面的离屏画布读（换声脚本往页面里只许创建那一张画布，构建时检查）
  const g = new OffscreenCanvas(4, 4).getContext('2d', { willReadFrequently: true });
  const shownGray = (): number => {
    const c = document.querySelector<HTMLCanvasElement>('canvas[data-tubemuse="voice-swap"]');
    if (!c || !g || !c.width || !c.height) return -1;
    g.drawImage(c, c.width * 0.45, c.height * 0.6, c.width * 0.1, c.height * 0.1, 0, 0, 4, 4);
    const d = g.getImageData(0, 0, 4, 4).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += d[i]!;
    return Math.round((sum / 16) * 10) / 10;
  };
  setInterval(() => {
    if (ctx.state !== 'running') return;
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    let first = -1;
    let last = -1;
    let crossings = 0;
    for (let i = 0; i < buf.length; i++) {
      sum += buf[i]! * buf[i]!;
      if (i > 0 && buf[i - 1]! < 0 && buf[i]! >= 0) {
        // 过零点的位置插值到小数样本：两千来个样本也能把频率量准
        const at = i - buf[i]! / (buf[i]! - buf[i - 1]!);
        if (first < 0) first = at;
        else crossings++;
        last = at;
      }
    }
    const rms = Math.sqrt(sum / buf.length);
    const hz = crossings > 0 ? (crossings * ctx.sampleRate) / (last - first) : 0;
    log.push([Math.round(ctx.currentTime * 1000) / 1000, Math.round(video.currentTime * 1000) / 1000, Math.round(hz), Math.round(rms * 10000) / 10000, shownGray()]);
    if (log.length > 900) log.shift();
    document.documentElement.setAttribute('data-voice-probe', JSON.stringify(log));
  }, 50);
}
