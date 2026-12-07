"""本机 HTTP 服务。只用标准库（http.server）。

谁能调：
- 浏览器扩展：请求带 Origin: chrome-extension://… 或 moz-extension://…（网页伪造不了这个头）。用 --allow-origin 可以只认某一个扩展。
- 本机的非浏览器程序（自检脚本、curl）：不带 Origin。
- 网页：带的是它自己的 Origin（https://…），一律 403——任何网站都不能借这个服务处理声音。
另外核对 Host 头只能是 127.0.0.1 / localhost（防 DNS 重绑定）。

日志：只记"哪个接口、多久、多长的声音"，不记声音内容、声纹和音色向量。
"""

from __future__ import annotations

import json
import socket
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable, Protocol

from . import DEFAULT_PORT, HOP, PROTOCOL, SAMPLE_RATE, __version__
from .protocol import MAX_BODY_BYTES, BadRequest, ConvertRequest, ScoreRequest, encode_pcm, parse_convert, parse_enroll, parse_score

EXTENSION_SCHEMES = ("chrome-extension://", "moz-extension://")

#: 回完之后等对方把连接关上，最多等这么久（秒）；期间对方还在发的东西只丢不读
LINGER_SECONDS = 1.0


class Engine(Protocol):
    """换声引擎。声音一律是 16 位小端单声道 PCM 的 bytes（22050 Hz）。"""

    def info(self) -> dict[str, Any]: ...

    def voices(self) -> list[dict[str, str]]: ...

    def enroll(self, pcm: bytes) -> dict[str, Any]: ...

    def score(self, req: ScoreRequest) -> dict[str, Any]: ...

    def convert(self, req: ConvertRequest) -> bytes: ...


class EngineHolder:
    """引擎在后台线程里载入（模型要读几秒）：载入期间 /v1/health 如实说"还在载入"，别的接口回 503。"""

    def __init__(self, factory: Callable[[], Engine]):
        self._factory = factory
        self.engine: Engine | None = None
        self.error: str | None = None
        #: 模型不是线程安全的，CPU 也只有那么多：一次只算一个请求
        self.lock = threading.Lock()

    def load(self) -> None:
        try:
            self.engine = self._factory()
        except Exception as e:  # noqa: BLE001 — 任何载入失败都要让 /v1/health 说得出原因
            self.error = f"{type(e).__name__}: {e}"

    def load_in_background(self) -> None:
        threading.Thread(target=self.load, name="load-models", daemon=True).start()


def origin_allowed(origin: str | None, allow: tuple[str, ...]) -> bool:
    """不带 Origin 的是本机的非浏览器程序；带了就必须是扩展（或 --allow-origin 点名的那个）。"""
    if origin is None:
        return True
    if allow:
        return origin in allow
    return origin.startswith(EXTENSION_SCHEMES)


def host_allowed(host: str | None, port: int) -> bool:
    return host in (f"127.0.0.1:{port}", f"localhost:{port}")


def make_handler(holder: EngineHolder, port: int, allow: tuple[str, ...], quiet: bool) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        server_version = f"tubemuse-voice/{__version__}"
        protocol_version = "HTTP/1.1"
        #: 回应先攒在缓冲里，头和正文一起发出去（不分成两截）
        wbufsize = -1

        def setup(self) -> None:
            super().setup()
            # 一个连接只处理一个请求，回完就关（每个回应都带 Connection: close）。不这样的话，被拒绝的请求（403 等）的请求体
            # 没人读，会留在连接上被当成"下一个请求"解析——网页可以把一个不带 Origin 的请求藏在请求体里绕过把关。
            # 本机回环上每块声音新开一个连接只多几十微秒。
            self.close_connection = True

        def handle_one_request(self) -> None:
            super().handle_one_request()
            self.close_connection = True

        def handle_expect_100(self) -> bool:
            # 回应是攒着发的：对方先问"可以发请求体了吗"（Expect: 100-continue）时，这一句要马上发出去，不然两边互相等
            ok = super().handle_expect_100()
            self.wfile.flush()
            return ok

        def finish(self) -> None:
            super().finish()
            # 被拒绝的请求（403、404、411、413）的请求体没人读。这时直接关连接，系统会给对方发"连接被重置"而不是正常结束，
            # 对方（尤其在 Windows 上）可能连已经发出去的回应都读不到——扩展就会把"拒绝了"误报成"没有启动"。
            # 所以先只关掉"发"的那一半，把对方还在发的东西丢掉（只丢、不解析——里面藏的东西照样不会被当成请求），等对方关了再关。
            sock = self.connection
            try:
                sock.shutdown(socket.SHUT_WR)
                deadline = time.monotonic() + LINGER_SECONDS
                left = MAX_BODY_BYTES + 65536
                while left > 0:
                    wait = deadline - time.monotonic()
                    if wait <= 0:
                        break
                    sock.settimeout(wait)
                    chunk = sock.recv(65536)
                    if not chunk:
                        break
                    left -= len(chunk)
            except OSError:
                pass

        # ── 输出 ──
        def _send(self, status: int, payload: dict[str, Any]) -> None:
            # allow_nan=False：算出 NaN / 无穷大时宁可报错（调用方回 500），不回一段不是 JSON 的 200
            data = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Connection", "close")
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            origin = self.headers.get("Origin")
            # 只对放行的扩展回 CORS 头：网页即使发得出请求也读不到回应
            if origin and origin_allowed(origin, allow):
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
            self.end_headers()
            self.wfile.write(data)
            self.wfile.flush()

        def _fail(self, status: int, code: str, message: str) -> None:
            self._send(status, {"ok": False, "error": {"code": code, "message": message}})

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002 — 基类的签名
            # 基类会把请求行打到 stderr；这里自己记（见 _note），不重复
            return

        def _note(self, text: str) -> None:
            if not quiet:
                print(f"[{time.strftime('%H:%M:%S')}] {text}", file=sys.stderr, flush=True)

        # ── 把关 ──
        def _gate(self) -> bool:
            if not host_allowed(self.headers.get("Host"), port):
                self._fail(403, "bad_host", "只接受发往 127.0.0.1 的请求")
                return False
            if not origin_allowed(self.headers.get("Origin"), allow):
                self._fail(403, "bad_origin", "只接受 TubeMuse 扩展的请求")
                return False
            return True

        def _body(self) -> dict[str, Any]:
            try:
                length = int(self.headers.get("Content-Length") or "")
            except ValueError:
                raise BadRequest("no_length", "请求没有 Content-Length", 411) from None
            if length <= 0 or length > MAX_BODY_BYTES:
                raise BadRequest("too_large", "请求体太大或为空", 413)
            raw = self.rfile.read(length)
            try:
                body = json.loads(raw)
            except (ValueError, UnicodeDecodeError):
                raise BadRequest("bad_json", "请求体不是合法的 JSON") from None
            if not isinstance(body, dict):
                raise BadRequest("bad_json", "请求体应是一个 JSON 对象")
            return body

        # ── 接口 ──
        def do_OPTIONS(self) -> None:  # noqa: N802 — 基类约定的名字
            if not self._gate():
                return
            self.send_response(204)
            origin = self.headers.get("Origin")
            if origin:
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Content-Type")
                self.send_header("Access-Control-Max-Age", "600")
                if self.headers.get("Access-Control-Request-Private-Network"):
                    self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Content-Length", "0")
            self.send_header("Connection", "close")
            self.end_headers()

        def do_GET(self) -> None:  # noqa: N802
            if not self._gate():
                return
            if self.path != "/v1/health":
                return self._fail(404, "not_found", "没有这个接口")
            engine = holder.engine
            payload: dict[str, Any] = {
                "ok": True,
                "app": "tubemuse-voice",
                "version": __version__,
                "protocol": PROTOCOL,
                "sampleRate": SAMPLE_RATE,
                "hop": HOP,
                "ready": engine is not None,
            }
            if engine is not None:
                payload.update(engine.info())
                payload["voices"] = engine.voices()
            elif holder.error:
                payload["error"] = holder.error
            else:
                payload["loading"] = True
            self._send(200, payload)

        def do_POST(self) -> None:  # noqa: N802
            if not self._gate():
                return
            started = time.perf_counter()
            try:
                if self.path not in ("/v1/enroll", "/v1/score", "/v1/convert"):
                    raise BadRequest("not_found", "没有这个接口", 404)
                body = self._body()
                engine = holder.engine
                if engine is None:
                    if holder.error:
                        raise BadRequest("engine_failed", f"模型没能载入：{holder.error}", 503)
                    raise BadRequest("loading", "模型还在载入，稍等几秒", 503)
                if self.path == "/v1/enroll":
                    pcm = parse_enroll(body)
                    with holder.lock:
                        result = engine.enroll(pcm)
                    sec = len(pcm) / 2 / SAMPLE_RATE
                elif self.path == "/v1/score":
                    score_req = parse_score(body)
                    with holder.lock:
                        result = engine.score(score_req)
                    sec = len(score_req.pcm) / 2 / SAMPLE_RATE
                else:
                    convert_req = parse_convert(body)
                    with holder.lock:
                        out = engine.convert(convert_req)
                    result = {"pcm": encode_pcm(out)}
                    sec = convert_req.keep_len / SAMPLE_RATE
                ms = round((time.perf_counter() - started) * 1000)
                self._note(f"{self.path} {sec:.2f}s 的声音，用时 {ms} ms")
                self._send(200, {"ok": True, **result, "ms": ms})
            except BadRequest as e:
                self._note(f"{self.path} 拒绝：{e.code}")
                self._fail(e.status, e.code, e.message)
            except Exception as e:  # noqa: BLE001 — 引擎里的任何错都回给扩展（扩展这时放原声），服务不退出
                self._note(f"{self.path} 出错：{type(e).__name__}: {e}")
                self._fail(500, "engine_error", f"处理失败：{type(e).__name__}: {e}")

    return Handler


class _Server(ThreadingHTTPServer):
    # Windows 上"允许重用地址"的意思是两个程序可以同时占同一个端口：第二个 run.py 不会报"端口被占用"，两边抢着应答。那里关掉。
    allow_reuse_address = sys.platform != "win32"


def make_server(holder: EngineHolder, *, port: int = DEFAULT_PORT, allow: tuple[str, ...] = (), quiet: bool = False) -> ThreadingHTTPServer:
    """只绑 127.0.0.1：别的机器连不上。port=0 时由系统挑端口（测试用），Host 核对用实际端口。"""
    server = _Server(("127.0.0.1", port), BaseHTTPRequestHandler)
    actual = server.server_address[1]
    server.RequestHandlerClass = make_handler(holder, actual, allow, quiet)
    server.daemon_threads = True
    return server
