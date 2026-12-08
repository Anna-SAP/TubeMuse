#!/usr/bin/env python3
"""启动伴随服务（用 install.py 建好的虚拟环境）。

    python3 companion/run.py            # 启动，保持窗口开着（Windows：py companion\\run.py）
    python3 companion/run.py --help     # 可选项（设备、线程数、只认某个扩展）
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
PY = HERE / ".venv" / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")
sys.path.insert(0, str(HERE))

from tubemuse_voice import command  # noqa: E402 — 只用标准库


def main() -> int:
    if not PY.exists():
        print(f"还没安装：先运行 {command('install')}", file=sys.stderr)
        return 1
    env = {**os.environ, "PYTHONPATH": str(HERE)}
    try:
        return subprocess.call([str(PY), "-m", "tubemuse_voice", *sys.argv[1:]], env=env, cwd=str(HERE))
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
