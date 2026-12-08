"""伴随服务的协议与把关（只用标准库，不需要装 torch / 模型：引擎是假的）。

    python3 -m unittest discover -s companion/tests -t companion

只连本机回环地址上系统挑的临时端口，不发任何对外的网络请求。
"""

from __future__ import annotations

import base64
import contextlib
import http.client
import io
import json
import socket
import struct
import threading
import time
import unittest

from tubemuse_voice import HOP, PROTOCOL, SAMPLE_RATE
from tubemuse_voice.protocol import BadRequest, ConvertRequest, ScoreRequest, decode_pcm, integer, parse_convert, parse_enroll, parse_score, vector
from tubemuse_voice.server import EngineHolder, host_allowed, make_server, origin_allowed

EXT = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"


def pcm(sec: float, value: int = 1000) -> str:
    n = int(sec * SAMPLE_RATE)
    return base64.b64encode(struct.pack(f"<{n}h", *([value] * n))).decode("ascii")


class FakeEngine:
    def __init__(self) -> None:
        self.calls: list[tuple[str, object]] = []
        self.fail = False

    def info(self):
        return {"device": "cpu", "threads": 1, "model": "fake"}

    def voices(self):
        return [{"id": "zh", "label": "中文女声"}]

    def enroll(self, raw: bytes):
        self.calls.append(("enroll", raw))
        return {"embedding": [0.5, 0.25], "tone": [0.125], "speechSec": len(raw) / 2 / SAMPLE_RATE, "selfSimilarity": 0.9}

    def score(self, req: ScoreRequest):
        self.calls.append(("score", req))
        return {"speech": True, "scores": [{"id": s.id, "window": 0.8, "chunk": 0.7} for s in req.speakers]}

    def convert(self, req: ConvertRequest) -> bytes:
        self.calls.append(("convert", req))
        if self.fail:
            raise RuntimeError("boom")
        return b"\x01\x00" * req.keep_len


class ServerCase(unittest.TestCase):
    allow: tuple[str, ...] = ()

    def setUp(self) -> None:
        self.engine = FakeEngine()
        self.release = threading.Event()

        def factory():
            self.release.wait(5)
            return self.engine

        self.holder = EngineHolder(factory)
        self.log = io.StringIO()
        self.server = make_server(self.holder, port=0, allow=self.allow, quiet=False)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def ready(self) -> None:
        self.release.set()
        self.holder.load()

    def call(self, method: str, path: str, body: object = None, *, origin: str | None = None, host: str | None = None, raw: bytes | None = None, headers: dict[str, str] | None = None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        h = {"Host": host or f"127.0.0.1:{self.port}", **(headers or {})}
        if origin:
            h["Origin"] = origin
        if data is not None:
            h.setdefault("Content-Type", "application/json")
        with contextlib.redirect_stderr(self.log):
            conn.request(method, path, body=data, headers=h)
            res = conn.getresponse()
            text = res.read().decode("utf-8")
        conn.close()
        return res.status, (json.loads(text) if text else None), dict(res.getheaders())


class Loading(ServerCase):
    def test_binds_loopback_only(self):
        self.assertEqual(self.server.server_address[0], "127.0.0.1")

    def test_health_says_loading_and_posts_get_503(self):
        status, body, _ = self.call("GET", "/v1/health")
        self.assertEqual(status, 200)
        self.assertEqual((body["app"], body["protocol"], body["sampleRate"], body["hop"]), ("tubemuse-voice", PROTOCOL, SAMPLE_RATE, HOP))
        self.assertIs(body["ready"], False)
        self.assertIs(body["loading"], True)
        self.assertNotIn("voices", body)
        status, body, _ = self.call("POST", "/v1/score", {"pcm": pcm(1), "chunkStart": 0, "chunkLen": 10, "speakers": [{"id": "a", "embedding": [1]}]})
        self.assertEqual((status, body["error"]["code"]), (503, "loading"))
        self.release.set()

    def test_load_failure_is_reported_not_hidden(self):
        holder = EngineHolder(lambda: (_ for _ in ()).throw(FileNotFoundError("缺模型文件")))
        holder.load()
        server = make_server(holder, port=0, quiet=True)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.server, self.port = server, server.server_address[1]
        status, body, _ = self.call("GET", "/v1/health")
        self.assertEqual(status, 200)
        self.assertIs(body["ready"], False)
        self.assertIn("缺模型文件", body["error"])
        status, body, _ = self.call("POST", "/v1/convert", {"pcm": pcm(1), "keepStart": 0, "keepLen": 10, "tone": [1], "voice": "zh"})
        self.assertEqual((status, body["error"]["code"]), (503, "engine_failed"))
        self.release.set()


class Gate(ServerCase):
    def test_no_origin_and_extension_origin_are_accepted(self):
        self.ready()
        status, body, headers = self.call("GET", "/v1/health")
        self.assertEqual(status, 200)
        self.assertIs(body["ready"], True)
        self.assertEqual(body["voices"], [{"id": "zh", "label": "中文女声"}])
        self.assertNotIn("Access-Control-Allow-Origin", headers)
        status, _, headers = self.call("GET", "/v1/health", origin=EXT)
        self.assertEqual(status, 200)
        self.assertEqual(headers["Access-Control-Allow-Origin"], EXT)

    def test_web_pages_are_refused_and_get_no_cors_header(self):
        self.ready()
        for origin in ("https://www.youtube.com", "http://localhost:3000", "null", f"http://127.0.0.1:{self.port}"):
            for method, path, body in (("GET", "/v1/health", None), ("POST", "/v1/convert", {"pcm": pcm(1), "keepStart": 0, "keepLen": 10, "tone": [1], "voice": "zh"}), ("OPTIONS", "/v1/convert", None)):
                status, payload, headers = self.call(method, path, body, origin=origin)
                self.assertEqual(status, 403, (origin, method))
                self.assertEqual(payload["error"]["code"], "bad_origin")
                self.assertNotIn("Access-Control-Allow-Origin", headers)
        self.assertEqual(self.engine.calls, [])

    def test_dns_rebinding_host_is_refused(self):
        self.ready()
        for host in ("evil.example", f"evil.example:{self.port}", "127.0.0.1:1", f"127.0.0.1.evil.example:{self.port}"):
            status, payload, _ = self.call("GET", "/v1/health", host=host)
            self.assertEqual((status, payload["error"]["code"]), (403, "bad_host"), host)
        status, _, _ = self.call("GET", "/v1/health", host=f"localhost:{self.port}")
        self.assertEqual(status, 200)

    def test_a_refused_request_cannot_smuggle_a_second_one_in_its_body(self):
        # 被拒绝的请求的请求体没人读：连接要是不关，请求体里藏的那个"请求"（不带 Origin、Host 写成本机）就会被当成下一个请求放行
        self.ready()
        inner_body = json.dumps({"pcm": pcm(1), "keepStart": 0, "keepLen": 10, "tone": [1], "voice": "zh"}).encode()
        inner = b"POST /v1/convert HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nContent-Type: application/json\r\nContent-Length: %d\r\n\r\n%s" % (self.port, len(inner_body), inner_body)
        outers = (
            ("POST /v1/convert", f"127.0.0.1:{self.port}", "https://evil.example"),  # 网页来源 → 403
            ("POST /v1/convert", f"evil.example:{self.port}", None),  # DNS 重绑定的 Host → 403
            ("POST /v1/nope", f"127.0.0.1:{self.port}", None),  # 没有这个接口 → 404（请求体同样没读）
            ("GET /v1/health", f"127.0.0.1:{self.port}", None),  # 放行的 GET 带着请求体
        )
        for line, host, origin in outers:
            head = f"{line} HTTP/1.1\r\nHost: {host}\r\n" + (f"Origin: {origin}\r\n" if origin else "") + f"Content-Type: text/plain\r\nContent-Length: {len(inner)}\r\n\r\n"
            with contextlib.redirect_stderr(self.log), socket.create_connection(("127.0.0.1", self.port), timeout=5) as sock:
                sock.sendall(head.encode() + inner)
                data = b""
                with contextlib.suppress(ConnectionError):
                    while chunk := sock.recv(65536):
                        data += chunk
            self.assertEqual(data.count(b"HTTP/1.1 "), 1, (line, host, origin))
            self.assertIn(b"Connection: close", data)
        self.assertEqual(self.engine.calls, [])

    def test_a_refused_request_is_closed_cleanly_not_reset(self):
        # 请求体没读就直接关连接的话，对方收到的是"连接被重置"：Windows 上连已经发出去的 403 都可能读不到。
        # 回完之后要先把对方发来的东西收完（只丢不读）再关——对方看到的是正常结束，回应完整，而且头和正文是一起到的
        self.ready()
        body = json.dumps({"pcm": pcm(1), "keepStart": 0, "keepLen": 10, "tone": [1], "voice": "zh"}).encode()
        for line, origin in (("POST /v1/convert", "https://evil.example"), ("POST /v1/nope", None)):
            for _ in range(30):
                head = f"{line} HTTP/1.1\r\nHost: 127.0.0.1:{self.port}\r\n" + (f"Origin: {origin}\r\n" if origin else "") + f"Content-Type: application/json\r\nContent-Length: {len(body)}\r\n\r\n"
                with contextlib.redirect_stderr(self.log), socket.create_connection(("127.0.0.1", self.port), timeout=5) as sock:
                    sock.sendall(head.encode() + body)
                    data = b""
                    while chunk := sock.recv(65536):
                        data += chunk
                    # 对方已经正常结束；这时再发东西也不该撞上"连接被重置"
                    self.assertEqual(sock.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR), 0, line)
                    sock.sendall(b"x")
                    time.sleep(0.01)
                    self.assertEqual(sock.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR), 0, line)
                head_part, _, payload = data.partition(b"\r\n\r\n")
                self.assertIn(b" 403 " if origin else b" 404 ", head_part.split(b"\r\n")[0])
                self.assertFalse(json.loads(payload)["ok"])
        self.assertEqual(self.engine.calls, [])

    def test_a_client_that_never_closes_does_not_hold_the_connection_open(self):
        # 回完之后等对方关连接，但只等一小会儿：对方一直不关、一直发，也到点就关
        self.ready()
        with contextlib.redirect_stderr(self.log), socket.create_connection(("127.0.0.1", self.port), timeout=5) as sock:
            sock.sendall(f"GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1:{self.port}\r\n\r\n".encode())
            started = time.monotonic()
            data = b""
            while chunk := sock.recv(65536):
                data += chunk
            self.assertIn(b" 200 ", data.split(b"\r\n")[0])
            # 服务器那一半已经关了（上面读到了结束）；它自己这边最多再等 LINGER_SECONDS
            self.assertLess(time.monotonic() - started, 0.5)
        status, _, _ = self.call("GET", "/v1/health")
        self.assertEqual(status, 200)

    def test_expect_100_continue_is_answered_before_the_body(self):
        # 回应是攒在缓冲里一起发的；"可以发请求体了"这一句不能也攒着（curl 发大请求体时会先问）
        self.ready()
        body = json.dumps({"pcm": pcm(9)}).encode()
        with contextlib.redirect_stderr(self.log), socket.create_connection(("127.0.0.1", self.port), timeout=2) as sock:
            sock.sendall(f"POST /v1/enroll HTTP/1.1\r\nHost: 127.0.0.1:{self.port}\r\nExpect: 100-continue\r\nContent-Type: application/json\r\nContent-Length: {len(body)}\r\n\r\n".encode())
            self.assertTrue(sock.recv(65536).startswith(b"HTTP/1.1 100 "))
            sock.sendall(body)
            data = b""
            while chunk := sock.recv(65536):
                data += chunk
        self.assertIn(b" 200 ", data.split(b"\r\n")[0])

    def test_preflight_from_extension(self):
        status, _, headers = self.call("OPTIONS", "/v1/score", origin=EXT, headers={"Access-Control-Request-Method": "POST", "Access-Control-Request-Private-Network": "true"})
        self.assertEqual(status, 204)
        self.assertEqual(headers["Access-Control-Allow-Origin"], EXT)
        self.assertIn("POST", headers["Access-Control-Allow-Methods"])
        self.assertEqual(headers["Access-Control-Allow-Private-Network"], "true")
        self.release.set()

    def test_helpers(self):
        self.assertTrue(origin_allowed(None, ()))
        self.assertTrue(origin_allowed(EXT, ()))
        self.assertFalse(origin_allowed("https://chrome-extension.example", ()))
        self.assertFalse(origin_allowed(EXT, ("chrome-extension://other",)))
        self.assertTrue(origin_allowed(EXT, (EXT,)))
        self.assertTrue(host_allowed("127.0.0.1:47800", 47800))
        self.assertFalse(host_allowed("127.0.0.1:47801", 47800))
        self.assertFalse(host_allowed(None, 47800))
        self.release.set()


class OnlyOneExtension(ServerCase):
    allow = (EXT,)

    def test_other_extensions_are_refused_when_pinned(self):
        self.ready()
        self.assertEqual(self.call("GET", "/v1/health", origin=EXT)[0], 200)
        self.assertEqual(self.call("GET", "/v1/health", origin="chrome-extension://someoneelse")[0], 403)


class Endpoints(ServerCase):
    def setUp(self) -> None:
        super().setUp()
        self.ready()

    def test_enroll(self):
        status, body, _ = self.call("POST", "/v1/enroll", {"pcm": pcm(9)}, origin=EXT)
        self.assertEqual(status, 200)
        self.assertEqual(body["embedding"], [0.5, 0.25])
        self.assertEqual(body["tone"], [0.125])
        self.assertIsInstance(body["ms"], int)
        status, body, _ = self.call("POST", "/v1/enroll", {"pcm": pcm(3)})
        self.assertEqual((status, body["error"]["code"]), (400, "too_short"))
        self.assertEqual(len(self.engine.calls), 1)

    def test_score_passes_the_piece_and_bounds(self):
        n = int(2 * SAMPLE_RATE)
        status, body, _ = self.call("POST", "/v1/score", {"pcm": pcm(2), "chunkStart": 100, "chunkLen": 5000, "speakers": [{"id": "vs_1", "embedding": [0.1, 0.2]}]})
        self.assertEqual(status, 200)
        self.assertEqual(body["scores"], [{"id": "vs_1", "window": 0.8, "chunk": 0.7}])
        kind, req = self.engine.calls[-1]
        self.assertEqual(kind, "score")
        self.assertEqual((len(req.pcm), req.chunk_start, req.chunk_len, req.speakers[0].id), (n * 2, 100, 5000, "vs_1"))
        for bad in (
            {"pcm": pcm(2), "chunkStart": 0, "chunkLen": n + 1, "speakers": [{"id": "a", "embedding": [1]}]},
            {"pcm": pcm(2), "chunkStart": -1, "chunkLen": 5000, "speakers": [{"id": "a", "embedding": [1]}]},
            {"pcm": pcm(2), "chunkStart": 0, "chunkLen": 5000, "speakers": []},
            {"pcm": pcm(2), "chunkStart": 0, "chunkLen": 5000, "speakers": [{"id": "a", "embedding": ["x"]}]},
            {"pcm": pcm(2), "chunkStart": 0, "chunkLen": 5000, "speakers": [{"id": "a", "embedding": [1]}] * 17},
            {"pcm": "@@@", "chunkStart": 0, "chunkLen": 5000, "speakers": [{"id": "a", "embedding": [1]}]},
            {"pcm": pcm(25), "chunkStart": 0, "chunkLen": 5000, "speakers": [{"id": "a", "embedding": [1]}]},
        ):
            status, body, _ = self.call("POST", "/v1/score", bad)
            self.assertEqual(status, 400, body)
        self.assertEqual(len(self.engine.calls), 1)

    def test_a_chunk_too_short_to_score_is_a_400_not_a_nan(self):
        # 声纹模型在不到 0.1 秒的声音上一帧都凑不出来：挡在门口，不让它算出 NaN 或报错
        for short in (1, 200, SAMPLE_RATE // 10 - 1):
            status, body, _ = self.call("POST", "/v1/score", {"pcm": pcm(2), "chunkStart": 0, "chunkLen": short, "speakers": [{"id": "a", "embedding": [1]}]})
            self.assertEqual((status, body["error"]["code"]), (400, "too_short"), short)
        self.assertEqual(self.engine.calls, [])
        self.assertEqual(self.call("POST", "/v1/score", {"pcm": pcm(2), "chunkStart": 0, "chunkLen": SAMPLE_RATE // 10, "speakers": [{"id": "a", "embedding": [1]}]})[0], 200)

    def test_a_nan_result_is_a_500_never_invalid_json_with_a_200(self):
        self.engine.score = lambda req: {"speech": True, "scores": [{"id": "a", "window": float("nan"), "chunk": float("inf")}]}
        status, body, _ = self.call("POST", "/v1/score", {"pcm": pcm(2), "chunkStart": 0, "chunkLen": 5000, "speakers": [{"id": "a", "embedding": [1]}]})
        self.assertEqual((status, body["error"]["code"]), (500, "engine_error"))

    def test_convert_returns_exactly_the_kept_part(self):
        status, body, _ = self.call("POST", "/v1/convert", {"pcm": pcm(2), "keepStart": HOP * 4, "keepLen": HOP * 10, "tone": [0.1] * 4, "voice": "zh"})
        self.assertEqual(status, 200)
        self.assertEqual(len(base64.b64decode(body["pcm"])), HOP * 10 * 2)
        status, body, _ = self.call("POST", "/v1/convert", {"pcm": pcm(2), "keepStart": 0, "keepLen": 10, "tone": [0.1], "voice": ""})
        self.assertEqual((status, body["error"]["code"]), (400, "bad_voice"))

    def test_engine_errors_come_back_as_500_and_the_server_keeps_running(self):
        self.engine.fail = True
        status, body, _ = self.call("POST", "/v1/convert", {"pcm": pcm(1), "keepStart": 0, "keepLen": 10, "tone": [0.1], "voice": "zh"})
        self.assertEqual((status, body["error"]["code"]), (500, "engine_error"))
        self.engine.fail = False
        self.assertEqual(self.call("POST", "/v1/convert", {"pcm": pcm(1), "keepStart": 0, "keepLen": 10, "tone": [0.1], "voice": "zh"})[0], 200)

    def test_bad_requests(self):
        self.assertEqual(self.call("GET", "/v1/nope")[0], 404)
        self.assertEqual(self.call("POST", "/v1/nope", {})[0], 404)
        self.assertEqual(self.call("POST", "/v1/score", raw=b"{not json")[1]["error"]["code"], "bad_json")
        self.assertEqual(self.call("POST", "/v1/score", raw=b"[1,2]")[1]["error"]["code"], "bad_json")
        status, body, _ = self.call("POST", "/v1/score", raw=b"", headers={"Content-Length": str(13 * 1024 * 1024)})
        self.assertEqual((status, body["error"]["code"]), (413, "too_large"))

    def test_log_has_no_audio_and_no_vectors(self):
        secret = pcm(1, value=12345)
        self.call("POST", "/v1/score", {"pcm": secret, "chunkStart": 0, "chunkLen": 5000, "speakers": [{"id": "vs_secret", "embedding": [0.987654321]}]})
        self.call("POST", "/v1/convert", {"pcm": secret, "keepStart": 0, "keepLen": 10, "tone": [0.123456789], "voice": "zh"})
        self.call("POST", "/v1/score", {"pcm": "@@@"})
        text = self.log.getvalue()
        self.assertIn("/v1/score", text)
        self.assertIn("/v1/convert", text)
        for leaked in (secret[:40], "0.987654321", "0.123456789", "vs_secret"):
            self.assertNotIn(leaked, text)


class Protocol(unittest.TestCase):
    def test_decode_pcm(self):
        self.assertEqual(len(decode_pcm(pcm(1))), SAMPLE_RATE * 2)
        for bad in (None, "", 5, "@@", base64.b64encode(b"abc").decode()):
            with self.assertRaises(BadRequest):
                decode_pcm(bad)
        with self.assertRaises(BadRequest) as too_long:
            decode_pcm(pcm(21))
        self.assertEqual(too_long.exception.code, "too_long")

    def test_vector_and_integer(self):
        self.assertEqual(vector([1, 2.5], "x"), [1.0, 2.5])
        for bad in ([], "abc", [True], [float("nan")], [float("inf")], [0.0] * 1025, None):
            with self.assertRaises(BadRequest):
                vector(bad, "x")
        self.assertEqual(integer(3, "n", low=0, high=3), 3)
        for bad in (True, 1.5, -1, 4, "3", None):
            with self.assertRaises(BadRequest):
                integer(bad, "n", low=0, high=3)

    def test_parsers(self):
        self.assertEqual(len(parse_enroll({"pcm": pcm(8)})), 8 * SAMPLE_RATE * 2)
        with self.assertRaises(BadRequest):
            parse_enroll({"pcm": pcm(121)})
        s = parse_score({"pcm": pcm(1), "chunkStart": 0, "chunkLen": SAMPLE_RATE, "speakers": [{"id": "a", "embedding": [1]}]})
        self.assertEqual((s.chunk_start, s.chunk_len), (0, SAMPLE_RATE))
        c = parse_convert({"pcm": pcm(1), "keepStart": 5, "keepLen": 7, "tone": [1, 2], "voice": "en-us"})
        self.assertEqual((c.keep_start, c.keep_len, c.tone, c.voice), (5, 7, [1.0, 2.0], "en-us"))
        with self.assertRaises(BadRequest):
            parse_convert({"pcm": pcm(1), "keepStart": 5, "keepLen": SAMPLE_RATE, "tone": [1], "voice": "zh"})


if __name__ == "__main__":
    unittest.main()
