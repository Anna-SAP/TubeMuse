#!/usr/bin/env python3
"""一次性安装：建虚拟环境、装依赖、下载模型（约 160 MB）并核对校验和。

    python3 companion/install.py

只在这一步联网（PyPI、PyTorch 的下载站、Hugging Face、GitHub Releases），下载的是程序和模型，不上传任何东西。
重复运行是安全的：已经装好、下好的不重来。
"""

from __future__ import annotations

import subprocess
import sys
import venv
from pathlib import Path

HERE = Path(__file__).resolve().parent
VENV = HERE / ".venv"


def venv_python() -> Path:
    return VENV / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")


def main() -> int:
    if sys.version_info < (3, 10):
        print(f"需要 Python 3.10 或更新（现在是 {sys.version.split()[0]}）。", file=sys.stderr)
        return 1
    py = venv_python()
    if not py.exists():
        print(f"建虚拟环境 {VENV} …", file=sys.stderr)
        venv.create(VENV, with_pip=True)
    pip = [str(py), "-m", "pip", "install", "--disable-pip-version-check"]
    # 没有 NVIDIA 显卡的电脑（含所有 Mac）装 CPU 版 torch 就够，体积小得多；Linux / Windows 上默认的包带着 CUDA（2 GB 以上）
    torch_cmd = [*pip, "torch>=2.2"]
    if sys.platform != "darwin" and "--cuda" not in sys.argv:
        torch_cmd += ["--index-url", "https://download.pytorch.org/whl/cpu"]
    print("装依赖（torch、numpy、sherpa-onnx）…", file=sys.stderr, flush=True)
    for cmd in (torch_cmd, [*pip, "-r", str(HERE / "requirements.txt")]):
        if subprocess.call(cmd) != 0:
            print("依赖没装上：看上面 pip 的报错（多半是网络）。修好后重新运行这个脚本。", file=sys.stderr)
            return 1
    sys.path.insert(0, str(HERE))
    from tubemuse_voice import models

    try:
        models.download_all(models.default_dir())
    except Exception as e:  # noqa: BLE001
        print(f"模型没下全：{e}", file=sys.stderr)
        return 1
    bad = models.problems(models.default_dir())
    if bad:
        print("模型文件有问题：" + "；".join(bad), file=sys.stderr)
        return 1
    print("\n装好了。启动：python3 companion/run.py", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
