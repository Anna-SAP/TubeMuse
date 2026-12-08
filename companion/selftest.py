#!/usr/bin/env python3
"""装好之后的自检：模型载得起来吗、这台电脑换声够不够快、延后该设几秒。

    python3 companion/selftest.py      （Windows：py companion\\selftest.py）

不联网、不需要浏览器、不需要伴随服务开着（它自己载入模型）。用的是一段合成的测试声音，不读你的任何文件。
"""

from __future__ import annotations

import os
import statistics
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
PY = HERE / ".venv" / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")
sys.path.insert(0, str(HERE))

from tubemuse_voice import command  # noqa: E402 — 只用标准库

#: 扩展那边的切块方式（src/config/defaults.ts 的 VOICE_SWAP）：一块 86 帧 ≈ 1 秒，前后各带 43 帧前后文
CHUNK_HOPS = 86
CONTEXT_HOPS = 43
#: 一块从说出来到能送出去要等多久：它自己 1 秒 + 后文 0.5 秒 + 浏览器取声音的缓冲约 0.35 秒
WAIT_BEFORE_SEND_SEC = 1.0 + 0.5 + 0.35
#: 扩展留的余量：换好的声音至少提前这么久排进去
MARGIN_SEC = 0.08 + 0.06


def test_signal(np, seconds: float, rate: int):
    """像人声的合成音：基频带一点颤动的谐波串，加一点气声。只用来计时和核对拼接，不代表任何人。"""
    t = np.arange(int(seconds * rate)) / rate
    f0 = 140 + 25 * np.sin(2 * np.pi * 0.7 * t) + 6 * np.sin(2 * np.pi * 5.1 * t)
    phase = 2 * np.pi * np.cumsum(f0) / rate
    x = sum(np.sin(k * phase) / k**1.2 for k in range(1, 24))
    x = x * (0.6 + 0.4 * np.sin(2 * np.pi * 3.1 * t) ** 2)
    x = x + 0.02 * np.random.default_rng(7).standard_normal(t.size)
    return (0.2 * x / np.max(np.abs(x))).astype(np.float32)


def median_pitch(np, x, rate: int) -> float:
    """有声帧基频的中位数（逐帧自相关，60–420 Hz）。只用来看"换成男声确实比换成女声低"，不是精确的测量。"""
    n, hop = 1024, 256
    if x.size < 4 * n:
        return 0.0
    frames = np.stack([x[i : i + n] for i in range(0, x.size - n, hop)]).astype(np.float64)
    frames -= frames.mean(1, keepdims=True)
    energy = np.sqrt((frames**2).mean(1))
    window = np.hanning(n)
    ac = np.fft.irfft(np.abs(np.fft.rfft(frames * window, 2 * n)) ** 2)[:, :n]
    ac /= np.fft.irfft(np.abs(np.fft.rfft(window, 2 * n)) ** 2)[:n] + 1e-9
    ac /= ac[:, :1] + 1e-12
    lo, hi = int(rate / 420), int(rate / 60)
    part = ac[:, lo:hi]
    peak = part.max(1)
    voiced = (peak > 0.55) & (energy > max(float(np.percentile(energy, 95)) * 0.1, 1e-4))
    if int(voiced.sum()) < 20:
        return 0.0
    # 每帧取"够高的峰里周期最短的那个"（免得认成低八度），再爬到它所在的峰顶
    lags = []
    for row, top in zip(part[voiced], peak[voiced]):
        j = int(np.argmax(row > 0.9 * top))
        while j + 1 < row.size and row[j + 1] > row[j]:
            j += 1
        lags.append(j + lo)
    return float(np.median(rate / np.asarray(lags)))


def main() -> int:
    if Path(sys.prefix).resolve() != (HERE / ".venv").resolve() and "--here" not in sys.argv:
        if not PY.exists():
            print(f"还没安装：先运行 {command('install')}", file=sys.stderr)
            return 1
        return subprocess.call([str(PY), str(Path(__file__).resolve()), "--here", *sys.argv[1:]], env={**os.environ, "PYTHONPATH": str(HERE)}, cwd=str(HERE))

    import numpy as np

    from tubemuse_voice import HOP, SAMPLE_RATE, derived
    from tubemuse_voice.engine import OpenVoiceEngine, float_to_pcm, pcm_to_float
    from tubemuse_voice.protocol import ConvertRequest, ScoreRequest, ScoreSpeaker

    print("载入模型…", flush=True)
    started = time.perf_counter()
    try:
        engine = OpenVoiceEngine()
    except Exception as e:  # noqa: BLE001
        print(f"✘ 模型没能载入：{e}")
        return 1
    info = engine.info()
    voices = [v["id"] for v in engine.voices()]
    labels = {v["id"]: v["label"] for v in engine.voices()}
    print(f"✔ 模型载入用了 {time.perf_counter() - started:.1f} 秒（{info['device']}，{info['threads']} 线程）；替换音 {len(voices)} 个：{'、'.join(voices)}")

    chunk = CHUNK_HOPS * HOP
    context = CONTEXT_HOPS * HOP
    x = test_signal(np, 14.0, SAMPLE_RATE)

    # 和服务一样：模型在这个线程载入，计算放在另一个线程里（服务的每个请求都在工作线程里算）
    result: dict = {}

    def work() -> None:
        enrolled = engine.enroll(float_to_pcm(x[: 12 * SAMPLE_RATE]))
        tone = enrolled["tone"]
        speaker = ScoreSpeaker("selftest", enrolled["embedding"])
        print(f"✔ 登记：声纹 {len(enrolled['embedding'])} 维，音色 {len(tone)} 维")

        score_ms: list[float] = []
        convert_ms: list[float] = []
        for seq in range(1, 9):
            start = seq * chunk
            piece = float_to_pcm(x[start - context : start + chunk + context])
            t0 = time.perf_counter()
            engine.score(ScoreRequest(piece, context, chunk, [speaker]))
            t1 = time.perf_counter()
            engine.convert(ConvertRequest(piece, context, chunk, tone, voices[0]))
            t2 = time.perf_counter()
            score_ms.append((t1 - t0) * 1000)
            convert_ms.append((t2 - t1) * 1000)
        s = statistics.median(score_ms)
        c = statistics.median(convert_ms)
        print(f"✔ 一块（约 1 秒的声音）：认人 {s:.0f} ms + 换声 {c:.0f} ms（8 块的中位数；最慢的一块 {max(score_ms) + max(convert_ms):.0f} ms）")

        # 拼接：分块换出来的和整段一起换出来的应当是同一个波形，块与块之间才没有接缝。
        # 比的是响度校正之前的波形（校正是每块按自己那一段算的一个系数，相邻两块差得很小，交叉淡化会带过去）
        import torch

        source = torch.tensor(tone, dtype=torch.float32, device=engine.device).reshape(1, engine.tone_dim, 1)
        target = engine._voices[voices[0]]  # noqa: SLF001 — 自检要看校正前的原始输出
        whole = engine._convert(x[chunk - context : 9 * chunk + context], source, target)[context : context + 8 * chunk]  # noqa: SLF001
        joined = np.concatenate([engine._convert(x[seq * chunk - context : (seq + 1) * chunk + context], source, target)[context : context + chunk] for seq in range(1, 9)])  # noqa: SLF001
        diff = float(np.max(np.abs(joined - whole)) / (np.max(np.abs(whole)) + 1e-9))
        seam_ok = diff < 0.01
        print(f"{'✔' if seam_ok else '✘'} 分块换和整段换出来的波形相差 {diff:.5f}（相对最大振幅；小于 0.01 算接得上）")

        again = pcm_to_float(engine.convert(ConvertRequest(float_to_pcm(x[: chunk + 2 * context]), context, chunk, tone, voices[0])))
        again2 = pcm_to_float(engine.convert(ConvertRequest(float_to_pcm(x[: chunk + 2 * context]), context, chunk, tone, voices[0])))
        same = bool(np.array_equal(again, again2))
        print(f"{'✔' if same else '✘'} 同样的输入两次换出同样的波形")

        # 派生音色（derived.py，如"中文男声"）：同一段测试声音，换成它应当比换成它的来源低得多，分块换也一样接得上
        derived_ok = True
        for d in derived.DERIVED:
            hz = {}
            for vid in (d.base, d.id):
                hz[vid] = median_pitch(np, engine._convert(x[: 8 * SAMPLE_RATE], source, engine._voices[vid]), SAMPLE_RATE)  # noqa: SLF001
            whole_d = engine._convert(x[chunk - context : 5 * chunk + context], source, engine._voices[d.id])[context : context + 4 * chunk]  # noqa: SLF001
            joined_d = np.concatenate([engine._convert(x[seq * chunk - context : (seq + 1) * chunk + context], source, engine._voices[d.id])[context : context + chunk] for seq in range(1, 5)])  # noqa: SLF001
            diff_d = float(np.max(np.abs(joined_d - whole_d)) / (np.max(np.abs(whole_d)) + 1e-9))
            lower = 0 < hz[d.id] < 0.75 * hz[d.base]
            ok = lower and diff_d < 0.01
            derived_ok = derived_ok and ok
            print(f"{'✔' if ok else '✘'} 「{d.label}」：同一段测试声音换成「{labels[d.base]}」音高约 {hz[d.base]:.0f} Hz，换成「{d.label}」约 {hz[d.id]:.0f} Hz（应当低四分之一以上）；分块换与整段换相差 {diff_d:.5f}")
        result.update(s=s, c=c, seam_ok=seam_ok, same=same, derived_ok=derived_ok)

    import threading

    worker = threading.Thread(target=work)
    worker.start()
    worker.join()
    if not result:
        print("✘ 计算出错（上面有报错）")
        return 1
    s, c, seam_ok, same = result["s"], result["c"], result["seam_ok"], result["same"]

    # 延后至少要多少：等这一块凑齐 + 认人 + 换声（扩展按 1.25 倍留余量）+ 排进去的余量
    need = WAIT_BEFORE_SEND_SEC + s / 1000 + 1.25 * c / 1000 + MARGIN_SEC
    steps = [3.0, 3.5, 4.0, 4.5, 5.0, 5.5, 6.0]
    fit = next((d for d in steps if d >= need + 0.3), None)
    print(f"\n这台电脑上，延后至少要 {need:.1f} 秒才来得及。")
    if fit is None:
        print("✘ 最长的 6 秒也不够：这台电脑换声太慢（换一台有显卡的，或者关掉别的占 CPU 的程序再试）。来不及换的块会照放原声。")
        return 2
    print(f"✔ 建议在侧边栏「换声」页的设置里把延后设成 {fit:g} 秒{'（默认就是 4 秒，不用改）' if fit <= 4 else ''}。")
    return 0 if seam_ok and same and result["derived_ok"] else 2


if __name__ == "__main__":
    raise SystemExit(main())
