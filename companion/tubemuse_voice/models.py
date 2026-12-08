"""模型清单：从哪里下、多大、校验和。只用标准库。

下载只在你运行 install.py 时发生（下载的是模型文件，不上传任何东西）；服务本身不联网。
校验和对不上的文件不用——直接报错，不悄悄换一个。
"""

from __future__ import annotations

import hashlib
import os
import sys
import urllib.request
from dataclasses import dataclass
from pathlib import Path

_HF = "https://huggingface.co/myshell-ai/OpenVoiceV2/resolve/main"
_SHERPA = "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models"


@dataclass(frozen=True)
class ModelFile:
    path: str
    url: str
    sha256: str
    size: int


#: 换声模型：OpenVoice V2 的音色转换器（MIT）。说话人识别：3D-Speaker CAM++ 中英通用版（Apache-2.0，sherpa-onnx 转好的 ONNX）
FILES: tuple[ModelFile, ...] = (
    ModelFile("converter/config.json", f"{_HF}/converter/config.json", "9dfff60350b8c63f2c664efd92a61b2516efb22671466960f0e5dfebd881fa47", 838),
    ModelFile("converter/checkpoint.pth", f"{_HF}/converter/checkpoint.pth", "9652c27e92b6b2a91632590ac9962ef7ae2b712e5c5b7f4c34ec55ee2b37ab9e", 131320490),
    ModelFile("speaker/campplus_zh_en.onnx", f"{_SHERPA}/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx", "53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b", 28281165),
    ModelFile("voices/zh.pth", f"{_HF}/base_speakers/ses/zh.pth", "2b353de562700c13faacf096ecfc0adcafd26e6704a9feef572be1279714e031", 1692),
    ModelFile("voices/en-us.pth", f"{_HF}/base_speakers/ses/en-us.pth", "0d092d4af0815a4bfbc6105b65621ab68dc4c61b2f55044d8a66968a34947c32", 1701),
    ModelFile("voices/en-br.pth", f"{_HF}/base_speakers/ses/en-br.pth", "2bf5a88025cfd10473b25d65d5c0e608338ce4533059c5f9a3383e69c812d389", 1701),
    ModelFile("voices/en-au.pth", f"{_HF}/base_speakers/ses/en-au.pth", "5e9782233deef51fc5289d05ad4dd4ce12b196e282eccf6b6db6256bbd02daaa", 1701),
    ModelFile("voices/en-india.pth", f"{_HF}/base_speakers/ses/en-india.pth", "ad03d946757e95fe9e13239aa4b11071d98f22316f604f34b1a0b4bdf41cda48", 1701),
    ModelFile("voices/en-default.pth", f"{_HF}/base_speakers/ses/en-default.pth", "e4139de3bc2ea162f45a5a5f9559b710686c9689749b5ab8945ee5e2a082d154", 1783),
    ModelFile("voices/en-newest.pth", f"{_HF}/base_speakers/ses/en-newest.pth", "6a3798229b1114f0e9cc137b33211809def7dda5a8a9398d5a112c0b42699177", 1692),
    ModelFile("voices/es.pth", f"{_HF}/base_speakers/ses/es.pth", "b8cece8853fb75b9f5217a1f5cda9807bac92a3e4c4547fc651e404d05deff63", 1692),
    ModelFile("voices/fr.pth", f"{_HF}/base_speakers/ses/fr.pth", "8a01f6d30a73efa368c288a542a522a2bcdd4e2ec5589d8646b307cf8e2ad9ae", 1692),
    ModelFile("voices/jp.pth", f"{_HF}/base_speakers/ses/jp.pth", "7b645ff428de4a57a22122318968f1e6127ac81fda2e2aa66062deccd3864416", 1692),
    ModelFile("voices/kr.pth", f"{_HF}/base_speakers/ses/kr.pth", "f501479d6072741a396725bec79144653e9f4a5381b85901e29683aa169795df", 1692),
)


def default_dir() -> Path:
    return Path(os.environ.get("TUBEMUSE_VOICE_MODELS") or Path(__file__).resolve().parent.parent / "models")


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def problems(root: Path) -> list[str]:
    """哪些文件缺了或校验和不对（空 = 都在、都对）。"""
    out: list[str] = []
    for f in FILES:
        p = root / f.path
        if not p.is_file():
            out.append(f"缺少 {f.path}")
        elif sha256_of(p) != f.sha256:
            out.append(f"{f.path} 的校验和不对（文件损坏或被换过）")
    return out


def download_all(root: Path) -> None:
    """下载缺的文件并核对校验和。已经在、校验和也对的不重下。"""
    for f in FILES:
        p = root / f.path
        if p.is_file() and sha256_of(p) == f.sha256:
            continue
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_suffix(p.suffix + ".part")
        print(f"下载 {f.path}（{f.size / 1e6:.1f} MB）…", file=sys.stderr, flush=True)
        req = urllib.request.Request(f.url, headers={"User-Agent": "tubemuse-voice-install"})
        with urllib.request.urlopen(req, timeout=60) as r, tmp.open("wb") as w:  # noqa: S310 — 地址写死在上面的清单里
            while True:
                block = r.read(1 << 20)
                if not block:
                    break
                w.write(block)
        got = sha256_of(tmp)
        if got != f.sha256:
            tmp.unlink(missing_ok=True)
            raise RuntimeError(f"{f.path} 下载下来的校验和不对（{got[:12]}…），没有保存。重新运行一次；一直不对就是来源变了，不要用。")
        tmp.replace(p)
