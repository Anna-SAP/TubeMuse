"""真正的换声引擎：OpenVoice V2 音色转换器（零样本换声）+ 3D-Speaker CAM++（说话人识别）。

- 换声：把一段声音的"音色"换成目标音色，说的内容、节奏、语调照旧；输出和输入一样长、逐样本对齐。
- 替换音只能从 models/voices/ 里那几个随模型发布的合成音色、以及由它们加上固定偏移量派生出来的音色（derived.py，如"中文男声"）里选
  （voice 是它们的 id）。这里故意没有"从任意录音提取目标音色"的接口：不克隆任何真人，也不克隆被拉黑的人。被拉黑的人只留两个向量（识别用的声纹、换声用的源音色），都由扩展存在浏览器本地，服务不落盘。
- 说话人识别只回相似度，要不要换由扩展按阈值决定（拿不准就放原声）。

numpy / torch / sherpa-onnx 只在这个文件里用；服务与协议（server.py、protocol.py）只用标准库。
"""

from __future__ import annotations

import json
import os
import warnings
from pathlib import Path
from typing import Any

import numpy as np
import torch

from . import HOP, SAMPLE_RATE, command, derived
from . import models as model_files
from .protocol import BadRequest, ConvertRequest, ScoreRequest

#: 说话人识别模型的采样率
SV_RATE = 16000
#: 低于这个响度的块当作没人说话（dBFS）
SILENCE_DB = -50.0
#: 登记：有效说话时长至少这么多秒
ENROLL_MIN_SPEECH_SEC = 6.0
#: 登记：声纹按这么长的窗、这么大的步子取，再求平均
ENROLL_WINDOW_SEC = 3.0
ENROLL_HOP_SEC = 1.5
#: 登记：源音色按不超过这么长的段取，再求平均（与 OpenVoice 自己的做法一致）
TONE_SEGMENT_SEC = 10.0

#: 自带替换音的说明。它们是 OpenVoice V2 随模型发布的基础说话人音色（MeloTTS 的合成声音，MIT），不是从哪个真人录音克隆的。
#: 音色不绑定语言：用哪个都能换中文。2026-12-08 实测（DECISIONS §106）：这 11 个全在女声音域，所以另有派生的"中文男声"（derived.py）。
VOICE_LABELS: dict[str, str] = {
    "zh": "中文女声",
    "en-us": "英语 · 美式",
    "en-br": "英语 · 英式",
    "en-au": "英语 · 澳式",
    "en-india": "英语 · 印度",
    "en-default": "英语 · 默认",
    "en-newest": "英语 · 新版",
    "es": "西班牙语",
    "fr": "法语",
    "jp": "日语",
    "kr": "韩语",
}


def pcm_to_float(raw: bytes) -> np.ndarray:
    return np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0


def float_to_pcm(x: np.ndarray) -> bytes:
    return (np.clip(x, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()


def rms_db(x: np.ndarray) -> float:
    if x.size == 0:
        return -120.0
    return float(20.0 * np.log10(max(float(np.sqrt(np.mean(np.square(x, dtype=np.float64)))), 1e-6)))


def resample_fft(x: np.ndarray, rate_in: int, rate_out: int) -> np.ndarray:
    """整段重采样（频域截断）。只用于给识别模型降到 16 kHz：一次一小段，不需要流式。"""
    if rate_in == rate_out or x.size == 0:
        return x.astype(np.float32)
    n_out = int(round(x.size * rate_out / rate_in))
    spectrum = np.fft.rfft(x)
    keep = n_out // 2 + 1
    out = np.zeros(keep, dtype=np.complex128)
    m = min(keep, spectrum.size)
    out[:m] = spectrum[:m]
    return (np.fft.irfft(out, n_out) * (n_out / x.size)).astype(np.float32)


def speech_only(x: np.ndarray, rate: int = SAMPLE_RATE) -> np.ndarray:
    """去掉停顿：按 20 毫秒一帧的响度留下有人说话的部分（比最响的那些帧低 30 dB 以内、且不低于 -55 dBFS），前后各留 0.1 秒。"""
    frame = int(rate * 0.02)
    n = x.size // frame
    if n < 5:
        return x
    frames = x[: n * frame].reshape(n, frame)
    db = 20.0 * np.log10(np.maximum(np.sqrt(np.mean(np.square(frames, dtype=np.float64), axis=1)), 1e-6))
    loud = float(np.percentile(db, 95))
    keep = (db > loud - 30.0) & (db > -55.0)
    pad = 5
    padded = np.convolve(keep.astype(np.int32), np.ones(2 * pad + 1, dtype=np.int32), mode="same") > 0
    return frames[padded].reshape(-1)


class OpenVoiceEngine:
    def __init__(self, models_dir: Path | None = None, device: str = "auto", threads: int | None = None):
        root = models_dir or model_files.default_dir()
        bad = model_files.problems(root)
        if bad:
            raise RuntimeError("模型文件不全：" + "；".join(bad) + f"。先运行 {command('install')}")

        if device == "auto":
            device = "cuda" if torch.cuda.is_available() else "cpu"
        self.device = torch.device(device)
        self.threads = threads or min(8, os.cpu_count() or 4)
        torch.set_num_threads(self.threads)

        from .third_party.openvoice_vc import SynthesizerTrn, spectrogram_torch

        self._spectrogram = spectrogram_torch
        config = json.loads((root / "converter" / "config.json").read_text("utf-8"))
        data = config["data"]
        if data["sampling_rate"] != SAMPLE_RATE or data["hop_length"] != HOP:
            raise RuntimeError("换声模型的采样率 / 帧移和服务约定的不一样，不能用")
        self.n_fft = int(data["filter_length"])
        self.win = int(data["win_length"])
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", FutureWarning)  # weight_norm 的弃用提示
            model = SynthesizerTrn(self.n_fft // 2 + 1, **config["model"])
        # weights_only：只读张量，不执行检查点里可能带的任意代码
        state = torch.load(root / "converter" / "checkpoint.pth", map_location="cpu", weights_only=True)
        model.load_state_dict(state["model"], strict=True)
        model.dec.remove_weight_norm()
        model.enc_q.enc.remove_weight_norm()
        for flow in model.flow.flows:
            if hasattr(flow, "enc"):
                flow.enc.remove_weight_norm()
        self.model = model.eval().to(self.device)
        self.tone_dim = int(config["model"]["gin_channels"])

        shipped: dict[str, torch.Tensor] = {}
        for f in model_files.FILES:
            if f.path.startswith("voices/"):
                vid = Path(f.path).stem
                shipped[vid] = torch.load(root / f.path, map_location="cpu", weights_only=True).float().reshape(1, self.tone_dim, 1)
        # 派生音色（derived.py）：自带音色 + 固定的偏移量。清单写错了就不启动，不悄悄少一个
        wrong = derived.problems(shipped) + ([] if self.tone_dim == derived.TONE_DIM else [f"换声模型的音色向量是 {self.tone_dim} 维，派生音色是按 {derived.TONE_DIM} 维算的"])
        if wrong:
            raise RuntimeError("派生音色的清单有问题：" + "；".join(wrong))
        self._voices: dict[str, torch.Tensor] = {}
        self._labels: dict[str, str] = {}
        for vid, d in derived.ordered(shipped):
            if d is None:
                tone = shipped[vid]
                self._labels[vid] = VOICE_LABELS.get(vid, vid)
            else:
                tone = torch.tensor(derived.apply(shipped[d.base].reshape(-1).tolist(), d), dtype=torch.float32).reshape(1, self.tone_dim, 1)
                self._labels[vid] = d.label
            self._voices[vid] = tone.to(self.device)

        import sherpa_onnx

        self._sv = sherpa_onnx.SpeakerEmbeddingExtractor(
            sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(root / "speaker" / "campplus_zh_en.onnx"), num_threads=min(2, self.threads))
        )
        self.embedding_dim = int(self._sv.dim)

        # 预热：第一次推理要分配内存、建卷积计划，别让它落在你的第一句话上
        silence = np.zeros(HOP * 86, dtype=np.float32)
        self._convert(silence, next(iter(self._voices.values())), next(iter(self._voices.values())))
        self._embed(np.zeros(SAMPLE_RATE, dtype=np.float32))

    # ── 对外 ──
    def info(self) -> dict[str, Any]:
        return {
            "device": str(self.device),
            "threads": self.threads,
            "embeddingDim": self.embedding_dim,
            "toneDim": self.tone_dim,
            "engine": {"converter": "OpenVoice V2 tone color converter", "speaker": "3D-Speaker CAM++ zh_en (sherpa-onnx)"},
        }

    def voices(self) -> list[dict[str, str]]:
        return [{"id": vid, "label": self._labels[vid]} for vid in self._voices]

    def enroll(self, pcm: bytes) -> dict[str, Any]:
        speech = speech_only(pcm_to_float(pcm))
        speech_sec = speech.size / SAMPLE_RATE
        if speech_sec < ENROLL_MIN_SPEECH_SEC:
            raise BadRequest("too_little_speech", f"样本里说话的时间太少（{speech_sec:.1f} 秒，至少要 {ENROLL_MIN_SPEECH_SEC:g} 秒）：换一段这个人连续说话的地方再采")
        win = int(ENROLL_WINDOW_SEC * SAMPLE_RATE)
        hop = int(ENROLL_HOP_SEC * SAMPLE_RATE)
        starts = list(range(0, max(1, speech.size - win + 1), hop))
        windows = np.stack([self._embed(speech[s : s + win]) for s in starts])
        centroid = windows.mean(axis=0)
        centroid /= float(np.linalg.norm(centroid)) + 1e-9
        sims = windows @ centroid

        seg = int(TONE_SEGMENT_SEC * SAMPLE_RATE)
        tones = []
        for s in range(0, speech.size, seg):
            part = speech[s : s + seg]
            if part.size >= 2 * SAMPLE_RATE:
                tones.append(self._tone(part))
        tone = torch.stack(tones).mean(0).reshape(-1).cpu().numpy()
        return {
            "embedding": [round(float(v), 5) for v in centroid],
            "tone": [round(float(v), 5) for v in tone],
            "speechSec": round(speech_sec, 1),
            "windows": len(starts),
            "selfMin": round(float(sims.min()), 3),
            "selfMean": round(float(sims.mean()), 3),
        }

    def score(self, req: ScoreRequest) -> dict[str, Any]:
        x = pcm_to_float(req.pcm)
        chunk = x[req.chunk_start : req.chunk_start + req.chunk_len]
        level = rms_db(chunk)
        for sp in req.speakers:
            if len(sp.embedding) != self.embedding_dim:
                raise BadRequest("bad_vector", f"声纹的维数不对（{len(sp.embedding)}，应为 {self.embedding_dim}）：这个说话人是用别的模型登记的，重新登记一次")
        if level < SILENCE_DB:
            return {"speech": False, "rmsDb": round(level, 1), "scores": [{"id": sp.id, "window": 0.0, "chunk": 0.0} for sp in req.speakers]}
        e_window = self._embed(x)
        e_chunk = self._embed(chunk)
        scores = []
        for sp in req.speakers:
            ref = np.asarray(sp.embedding, dtype=np.float32)
            ref = ref / (float(np.linalg.norm(ref)) + 1e-9)
            scores.append({"id": sp.id, "window": round(float(e_window @ ref), 3), "chunk": round(float(e_chunk @ ref), 3)})
        return {"speech": True, "rmsDb": round(level, 1), "scores": scores}

    def convert(self, req: ConvertRequest) -> bytes:
        target = self._voices.get(req.voice)
        if target is None:
            raise BadRequest("unknown_voice", f"没有叫「{req.voice}」的替换音")
        if len(req.tone) != self.tone_dim:
            raise BadRequest("bad_vector", f"音色向量的维数不对（{len(req.tone)}，应为 {self.tone_dim}）：重新登记这个说话人")
        x = pcm_to_float(req.pcm)
        source = torch.tensor(req.tone, dtype=torch.float32, device=self.device).reshape(1, self.tone_dim, 1)
        y = self._convert(x, source, target)
        # 响度对齐：按整段（含前后文）的响度比。相邻两块的前后文大半重合，增益变化就慢，不会一块响一块轻
        gain = float(np.clip(10.0 ** ((rms_db(x) - rms_db(y)) / 20.0), 0.25, 4.0)) if rms_db(x) > SILENCE_DB else 1.0
        out = np.zeros(req.keep_len, dtype=np.float32)
        got = y[req.keep_start : req.keep_start + req.keep_len]
        out[: got.size] = got * gain
        return float_to_pcm(out)

    # ── 模型 ──
    def _spec(self, x: np.ndarray) -> torch.Tensor:
        # 频谱在 CPU 上算（个别设备后端不支持复数 STFT），再搬到模型所在的设备
        return self._spectrogram(torch.from_numpy(np.ascontiguousarray(x)).unsqueeze(0), self.n_fft, HOP, self.win).to(self.device)

    # inference_mode 写在方法上而不是载入时设一次："不算梯度"是按线程的，模型在主线程载入，请求却在服务的工作线程里算
    @torch.inference_mode()
    def _convert(self, x: np.ndarray, source: torch.Tensor, target: torch.Tensor) -> np.ndarray:
        """整段换声。输出长度是输入向下取整到帧移的整数倍；tau=0：不加随机噪声，同样的输入永远得到同样的波形（块与块才接得上）。"""
        if x.size < self.n_fft:
            x = np.pad(x, (0, self.n_fft - x.size))
        spec = self._spec(x)
        lengths = torch.tensor([spec.size(-1)], dtype=torch.long, device=self.device)
        y = self.model.voice_conversion(spec, lengths, source, target, tau=0.0)
        return y[0, 0].float().cpu().numpy()

    @torch.inference_mode()
    def _tone(self, x: np.ndarray) -> torch.Tensor:
        return self.model.ref_enc(self._spec(x).transpose(1, 2)).reshape(-1)

    def _embed(self, x: np.ndarray) -> np.ndarray:
        stream = self._sv.create_stream()
        stream.accept_waveform(SV_RATE, resample_fft(x, SAMPLE_RATE, SV_RATE))
        stream.input_finished()
        e = np.asarray(self._sv.compute(stream), dtype=np.float32)
        return e / (float(np.linalg.norm(e)) + 1e-9)
