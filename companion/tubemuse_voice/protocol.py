"""请求的校验与编解码。只用标准库：服务的测试不需要装 numpy / torch。

声音在 JSON 里是 base64 的 16 位小端单声道 PCM（22050 Hz）；声纹是浮点数组。
"""

from __future__ import annotations

import base64
import binascii
import math
from dataclasses import dataclass

from . import SAMPLE_RATE

#: 单个请求体上限（字节）。登记样本最长 120 秒 ≈ 5.3 MB 的 PCM，base64 后约 7 MB
MAX_BODY_BYTES = 12 * 1024 * 1024
#: 登记样本的长度范围（秒）
ENROLL_MIN_SEC = 8.0
ENROLL_MAX_SEC = 120.0
#: 打分 / 换声一次最多多长（秒）：扩展一次只送几秒
PIECE_MAX_SEC = 20.0
#: 一次最多拿几个黑名单说话人来比
MAX_SPEAKERS = 16
#: 向量长度上限（声纹 192 维、音色 256 维；留余量给以后换模型）
MAX_VECTOR = 1024


class BadRequest(Exception):
    """请求不对：code 给扩展判断，message 是给人看的中文。"""

    def __init__(self, code: str, message: str, status: int = 400):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


def decode_pcm(value: object, *, min_sec: float = 0.0, max_sec: float = PIECE_MAX_SEC, what: str = "声音") -> bytes:
    if not isinstance(value, str) or not value:
        raise BadRequest("bad_pcm", f"请求里没有{what}")
    try:
        raw = base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError):
        raise BadRequest("bad_pcm", f"{what}不是合法的 base64") from None
    if len(raw) % 2:
        raise BadRequest("bad_pcm", f"{what}的字节数不是偶数（应为 16 位 PCM）")
    sec = len(raw) / 2 / SAMPLE_RATE
    if sec < min_sec:
        raise BadRequest("too_short", f"{what}太短：{sec:.1f} 秒，至少要 {min_sec:g} 秒")
    if sec > max_sec:
        raise BadRequest("too_long", f"{what}太长：{sec:.1f} 秒，最多 {max_sec:g} 秒")
    return raw


def encode_pcm(raw: bytes) -> str:
    return base64.b64encode(raw).decode("ascii")


def vector(value: object, what: str) -> list[float]:
    if not isinstance(value, list) or not value or len(value) > MAX_VECTOR:
        raise BadRequest("bad_vector", f"{what}不是合法的向量")
    out: list[float] = []
    for v in value:
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
            raise BadRequest("bad_vector", f"{what}里有不是数字的项")
        out.append(float(v))
    return out


def integer(value: object, what: str, *, low: int, high: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < low or value > high:
        raise BadRequest("bad_number", f"{what}不对")
    return value


@dataclass(frozen=True)
class ScoreSpeaker:
    id: str
    embedding: list[float]


@dataclass(frozen=True)
class ScoreRequest:
    pcm: bytes
    chunk_start: int
    chunk_len: int
    speakers: list[ScoreSpeaker]


@dataclass(frozen=True)
class ConvertRequest:
    pcm: bytes
    keep_start: int
    keep_len: int
    tone: list[float]
    voice: str


#: /v1/score 里要认的那一块最短多少个样本（0.1 秒）
MIN_SCORE_SAMPLES = SAMPLE_RATE // 10


def parse_enroll(body: dict) -> bytes:
    return decode_pcm(body.get("pcm"), min_sec=ENROLL_MIN_SEC, max_sec=ENROLL_MAX_SEC, what="样本")


def parse_score(body: dict) -> ScoreRequest:
    pcm = decode_pcm(body.get("pcm"), min_sec=0.2)
    n = len(pcm) // 2
    start = integer(body.get("chunkStart"), "chunkStart", low=0, high=n)
    length = integer(body.get("chunkLen"), "chunkLen", low=1, high=n - start)
    if length < MIN_SCORE_SAMPLES:
        # 再短，声纹模型一帧都凑不出来（算出来的是 NaN 或直接报错）
        raise BadRequest("too_short", "要认的这一块太短")
    raw = body.get("speakers")
    if not isinstance(raw, list) or not raw or len(raw) > MAX_SPEAKERS:
        raise BadRequest("bad_speakers", "speakers 应是 1 到 16 个说话人")
    speakers: list[ScoreSpeaker] = []
    for item in raw:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not item["id"] or len(item["id"]) > 64:
            raise BadRequest("bad_speakers", "说话人缺少 id")
        speakers.append(ScoreSpeaker(item["id"], vector(item.get("embedding"), "声纹")))
    return ScoreRequest(pcm, start, length, speakers)


def parse_convert(body: dict) -> ConvertRequest:
    pcm = decode_pcm(body.get("pcm"), min_sec=0.2)
    n = len(pcm) // 2
    start = integer(body.get("keepStart"), "keepStart", low=0, high=n)
    length = integer(body.get("keepLen"), "keepLen", low=1, high=n - start)
    voice = body.get("voice")
    if not isinstance(voice, str) or not voice or len(voice) > 64:
        raise BadRequest("bad_voice", "没有指定替换音")
    return ConvertRequest(pcm, start, length, vector(body.get("tone"), "音色向量"), voice)
