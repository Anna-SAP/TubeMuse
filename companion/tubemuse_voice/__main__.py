"""启动本机伴随服务：python -m tubemuse_voice（通常由 companion/run.py 代劳）。"""

from __future__ import annotations

import argparse
import sys

from . import DEFAULT_PORT, __version__
from . import models as model_files
from .server import EngineHolder, make_server


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="tubemuse_voice", description="TubeMuse 换声的本机伴随服务（只监听 127.0.0.1，声音不出这台电脑）")
    ap.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"端口（默认 {DEFAULT_PORT}；扩展只认这个端口，改了扩展就连不上）")
    ap.add_argument("--device", default="auto", help="auto（有 NVIDIA 显卡用 cuda，否则 cpu）/ cpu / cuda / mps（Apple 芯片，未实测）")
    ap.add_argument("--threads", type=int, default=None, help="CPU 线程数（默认：核心数，最多 8）")
    ap.add_argument("--models", default=None, help="模型目录（默认 companion/models）")
    ap.add_argument("--allow-origin", action="append", default=[], help="只接受这个扩展的请求，例如 chrome-extension://<扩展 ID>（可重复；默认接受任何浏览器扩展，拒绝一切网页）")
    ap.add_argument("--quiet", action="store_true", help="不打每个请求的日志")
    args = ap.parse_args(argv)

    from pathlib import Path

    root = Path(args.models) if args.models else model_files.default_dir()

    def factory():
        from .engine import OpenVoiceEngine

        return OpenVoiceEngine(root, device=args.device, threads=args.threads)

    holder = EngineHolder(factory)
    try:
        server = make_server(holder, port=args.port, allow=tuple(args.allow_origin), quiet=args.quiet)
    except OSError as e:
        print(f"端口 {args.port} 用不了（{e}）：多半是已经有一个伴随服务在运行。", file=sys.stderr)
        return 1
    print(f"TubeMuse 换声伴随服务 {__version__}：http://127.0.0.1:{args.port}（只有这台电脑上的浏览器扩展连得上）", file=sys.stderr)
    # 先开始应答再载入模型：载入的那几秒里扩展问 /v1/health 得到的是"还在载入"，不是连不上
    import threading

    threading.Thread(target=server.serve_forever, name="http", daemon=True).start()
    print("正在载入模型…", file=sys.stderr, flush=True)
    holder.load()
    if holder.error:
        print(f"模型没能载入：{holder.error}", file=sys.stderr)
        server.shutdown()
        server.server_close()
        return 1
    info = holder.engine.info() if holder.engine else {}
    print(f"就绪（{info.get('device')}，{info.get('threads')} 线程）。保持这个窗口开着；按 Ctrl+C 退出。", file=sys.stderr, flush=True)
    try:
        # 一小段一小段地等：Windows 上（Python 3.13 及更早）不带时限的等待收不到 Ctrl+C
        forever = threading.Event()
        while not forever.wait(0.5):
            pass
    except KeyboardInterrupt:
        print("\n已退出。", file=sys.stderr)
    finally:
        server.shutdown()
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
