// 换声的测量口：正式版里什么都不做。e2e 构建时整个模块换成 voice-swap-probe.e2e.ts（量实际出去的声音，供测试核对），
// 正式版的产物里不含那份代码（构建脚本会查）。

export function attachVoiceProbe(_ctx: AudioContext, _out: AudioNode, _video: HTMLVideoElement): void {
  // 正式版：不测量
}
