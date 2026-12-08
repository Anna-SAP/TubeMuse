#!/usr/bin/env python3
"""派生音色是怎么算出来的（DECISIONS §106）。开发时跑一次，把结果抄进 tubemuse_voice/derived.py；
伴随服务运行时不用这个脚本，也不需要它额外的依赖。

    companion/.venv/bin/pip install pyworld          # 只有这个脚本要用的声码器（WORLD），不进 requirements.txt
    companion/.venv/bin/python companion/tools/derive_voice.py --base zh --pitch 0.55 --tract 1.18 载体1.wav 载体2.wav …

做的事（全在本机，不联网）：
1. 把每段"载体"语音换成自带的那个音色（--base）。载体只贡献"说了什么"，它自己的音色在这一步被换掉了。
2. 用声码器把换好的声音拆成音高、频谱包络、气声三部分，再合成两遍：
   一遍原样（对照），一遍把音高乘上 --pitch、把频谱包络沿频率轴压低 --tract 倍（相当于声道变长）。
3. 两遍各取音色向量（换声模型自己的参考编码器）、对所有载体求平均，相减。
   对照那一遍也过了声码器，所以声码器带来的失真和载体残留的东西在相减时抵消，剩下的只是"降调 + 拉长声道"这一个变化。
结果是一个 256 维的偏移量：派生音色 = 自带音色 + 偏移量。没有用到任何别的说话人的音色，也没有从谁的录音里取目标音色。

输出（标准输出，JSON）：偏移量（保留 5 位小数）和几项核对数字。
"""

from __future__ import annotations

import argparse
import json
import sys
import wave
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))


def read_wav(path: str, np, rate: int, resample):
    with wave.open(path) as w:
        if w.getsampwidth() != 2:
            raise SystemExit(f"{path}：只认 16 位的 WAV")
        x = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype(np.float32) / 32768.0
        if w.getnchannels() > 1:
            x = x.reshape(-1, w.getnchannels()).mean(1)
        return resample(x, w.getframerate(), rate)


def main() -> int:
    ap = argparse.ArgumentParser(description="由自带音色算出一个派生音色的偏移量")
    ap.add_argument("--base", default="zh", help="自带音色的 id")
    ap.add_argument("--pitch", type=float, default=0.55, help="音高乘以多少（小于 1 是降低）")
    ap.add_argument("--tract", type=float, default=1.18, help="声道拉长多少倍（频谱包络沿频率轴压低这么多倍）")
    ap.add_argument("carriers", nargs="+", help="载体语音（WAV，随便谁说的什么，只用它说的内容）")
    args = ap.parse_args()

    import numpy as np
    import pyworld
    import torch

    from tubemuse_voice import SAMPLE_RATE
    from tubemuse_voice.engine import TONE_SEGMENT_SEC, OpenVoiceEngine, resample_fft

    engine = OpenVoiceEngine()
    base = engine._voices.get(args.base)  # noqa: SLF001 — 开发工具，直接用引擎内部的张量
    if base is None or args.base not in {Path(f.path).stem for f in __import__("tubemuse_voice.models", fromlist=["FILES"]).FILES if f.path.startswith("voices/")}:
        raise SystemExit(f"没有叫「{args.base}」的自带音色")
    seg = int(TONE_SEGMENT_SEC * SAMPLE_RATE)

    def tone_of(x):
        parts = [engine._tone(x[s : s + seg]) for s in range(0, x.size, seg) if x[s : s + seg].size >= 2 * SAMPLE_RATE]  # noqa: SLF001
        return torch.stack(parts).mean(0).cpu().numpy().astype(np.float64)

    def warp(m):
        """新的包络在频率 k 处取原来在 k × tract 处的值：整条包络向低频压。"""
        n = m.shape[1]
        src = np.arange(n) * args.tract
        return np.stack([np.interp(src, np.arange(n), row, right=row[-1]) for row in m])

    plain: list = []
    lowered: list = []
    f0_before: list[float] = []
    f0_after: list[float] = []
    for path in args.carriers:
        x = read_wav(path, np, SAMPLE_RATE, resample_fft)
        source = torch.tensor(tone_of(x), dtype=torch.float32, device=engine.device).reshape(1, engine.tone_dim, 1)
        y = engine._convert(x, source, base).astype(np.float64)  # noqa: SLF001
        f0, t = pyworld.harvest(y, SAMPLE_RATE)
        sp = pyworld.cheaptrick(y, f0, t, SAMPLE_RATE)
        aper = pyworld.d4c(y, f0, t, SAMPLE_RATE)
        plain.append(tone_of(pyworld.synthesize(f0, sp, aper, SAMPLE_RATE).astype(np.float32)))
        lowered.append(tone_of(pyworld.synthesize(f0 * args.pitch, warp(sp), warp(aper), SAMPLE_RATE).astype(np.float32)))
        voiced = f0[f0 > 0]
        f0_before.append(float(np.median(voiced)))
        f0_after.append(float(np.median(voiced)) * args.pitch)
        print(f"{Path(path).name}：换成 {args.base} 后的音高 {f0_before[-1]:.0f} Hz → {f0_after[-1]:.0f} Hz", file=sys.stderr, flush=True)

    plain_a, lowered_a = np.stack(plain), np.stack(lowered)
    offset = lowered_a.mean(0) - plain_a.mean(0)
    half = len(plain) // 2

    def cos(a, b):
        return float(a @ b / (np.linalg.norm(a) * np.linalg.norm(b) + 1e-12))

    base_v = base.reshape(-1).cpu().numpy().astype(np.float64)
    out = {
        "base": args.base,
        "pitch": args.pitch,
        "tract": args.tract,
        "carriers": len(plain),
        "medianF0Before": round(float(np.mean(f0_before)), 1),
        "medianF0After": round(float(np.mean(f0_after)), 1),
        "offsetNorm": round(float(np.linalg.norm(offset)), 3),
        "baseNorm": round(float(np.linalg.norm(base_v)), 3),
        "derivedNorm": round(float(np.linalg.norm(base_v + offset)), 3),
        # 载体换一半，偏移量变不变：越接近 1 越说明它只取决于"降调 + 拉长声道"，不取决于载体是谁
        "splitHalfCosine": round(cos(lowered_a[:half].mean(0) - plain_a[:half].mean(0), lowered_a[half:].mean(0) - plain_a[half:].mean(0)), 4) if half else None,
        # 对照那一遍（换成自带音色、过声码器、不改动）量回来的音色和自带音色本身有多像
        "controlCosineToBase": round(cos(plain_a.mean(0), base_v), 4),
        "offset": [round(float(v), 5) for v in offset],
    }
    json.dump(out, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
