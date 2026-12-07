#!/usr/bin/env python3
"""一次性安装：建虚拟环境、装依赖、下载模型（约 160 MB）并核对校验和。

    python3 companion/install.py

只在这一步联网（PyPI、PyTorch 的下载站、Hugging Face、GitHub Releases），下载的是程序和模型，不上传任何东西。
重复运行是安全的：已经装好、下好的不重来。
"""

from __future__ import annotations

import shutil
import subprocess
import sys
import venv
from pathlib import Path

HERE = Path(__file__).resolve().parent
VENV = HERE / ".venv"


def venv_python() -> Path:
    return VENV / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")


def has_pip(py: Path) -> bool:
    try:
        return subprocess.call([str(py), "-m", "pip", "--version"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) == 0
    except OSError:
        return False


def main() -> int:
    if sys.version_info < (3, 10):
        print(f"需要 Python 3.10 或更新（现在是 {sys.version.split()[0]}）。", file=sys.stderr)
        return 1
    py = venv_python()
    # 上一次建到一半就失败了的虚拟环境（有 python、没有 pip）不能接着用：重建
    if not py.exists() or not has_pip(py):
        print(f"建虚拟环境 {VENV} …", file=sys.stderr)
        try:
            venv.create(VENV, with_pip=True, clear=True)
        except (subprocess.CalledProcessError, OSError) as e:
            shutil.rmtree(VENV, ignore_errors=True)
            print(f"虚拟环境没建成（{type(e).__name__}）。", file=sys.stderr)
            if sys.platform.startswith("linux"):
                print("Debian / Ubuntu 上多半是缺 venv 组件：先运行 sudo apt install python3-venv，再重新运行这个脚本。", file=sys.stderr)
            return 1
        if not has_pip(py):
            shutil.rmtree(VENV, ignore_errors=True)
            print("虚拟环境里没有 pip：这个 Python 不带 ensurepip。换一个从 python.org 装的 Python 3.10 或更新，再重新运行这个脚本。", file=sys.stderr)
            return 1
    pip = [str(py), "-m", "pip", "install", "--disable-pip-version-check"]
    # 没有 NVIDIA 显卡的电脑（含所有 Mac）装 CPU 版 torch 就够，体积小得多；Linux / Windows 上默认的包带着 CUDA（2 GB 以上）
    torch_cmd = [*pip, "torch>=2.2"]
    if sys.platform != "darwin" and "--cuda" not in sys.argv:
        torch_cmd += ["--index-url", "https://download.pytorch.org/whl/cpu"]
    print("装依赖（torch、numpy、sherpa-onnx）…", file=sys.stderr, flush=True)
    for cmd in (torch_cmd, [*pip, "-r", str(HERE / "requirements.txt")]):
        if subprocess.call(cmd) != 0:
            print(
                "依赖没装上：看上面 pip 的报错。连接超时 / 断开是网络问题；"
                '"No matching distribution" 是这个 Python 版本在这台电脑上没有现成的包'
                f"（现在是 Python {sys.version_info.major}.{sys.version_info.minor}；Intel 芯片的 Mac 要用 3.10–3.12）。修好后重新运行这个脚本。",
                file=sys.stderr,
            )
            return 1
    # 装上了不等于能用（torch 和 numpy 版本不配时，要到载入模型才报错）：现在就试一下
    if subprocess.call([str(py), "-c", "import numpy, torch; torch.from_numpy(numpy.zeros(2, dtype=numpy.float32)).numpy()"]) != 0:
        print("torch 和 numpy 装上了但配不到一起（看上面的报错）。删掉 companion/.venv 后重新运行这个脚本；还不行就换 Python 3.10–3.12。", file=sys.stderr)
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
