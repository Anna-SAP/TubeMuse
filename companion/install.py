#!/usr/bin/env python3
"""一次性安装：建虚拟环境、装依赖、下载模型（约 160 MB）并核对校验和。

    python3 companion/install.py      （Windows：py companion\\install.py）

只在这一步联网（PyPI、PyTorch 的下载站、Hugging Face、GitHub Releases），下载的是程序和模型，不上传任何东西。
重复运行是安全的：已经装好、下好的不重来。
"""

from __future__ import annotations

import platform
import shutil
import subprocess
import sys
import venv
from pathlib import Path

HERE = Path(__file__).resolve().parent
VENV = HERE / ".venv"
sys.path.insert(0, str(HERE))

from tubemuse_voice import command  # noqa: E402 — 只用标准库；先把 companion 放进 sys.path

#: 装上了不等于能用：在虚拟环境里试一下 torch 和 numpy。载不进 DLL（Windows 上缺 VC++ 运行库）时退出码是 3，好和"版本配不到一起"分开说
TORCH_CHECK = """
import sys, traceback
try:
    import numpy, torch
    torch.from_numpy(numpy.zeros(2, dtype=numpy.float32)).numpy()
except Exception as e:
    traceback.print_exc()
    text = str(e).lower()
    dll = (isinstance(e, OSError) and getattr(e, "winerror", None) in (126, 127, 1114)) or "dll load failed" in text or ".dll" in text
    sys.exit(3 if dll else 2)
"""


def vc_redist_url() -> str:
    """微软的 Visual C++ 运行库（"最新受支持的 VC++ 可再发行程序包"）。ARM 的 Windows 电脑要 arm64 的那个。"""
    arch = "arm64" if platform.machine().lower() in ("arm64", "aarch64") else "x64"
    return f"https://aka.ms/vc14/vc_redist.{arch}.exe"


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
    check = subprocess.call([str(py), "-c", TORCH_CHECK])
    if check == 3 and sys.platform == "win32":
        # 2026-12-08：Windows 上 torch 载不进它的 DLL（WinError 126 / 1114，fbgemm.dll、c10.dll 之类）几乎都是缺微软的 VC++ 运行库，
        # 原来的提示说成"torch 和 numpy 配不到一起"，照着删 .venv 重装也没用
        print(
            "torch 装上了，但它要的系统组件（DLL）载不进来（看上面的报错）：这台电脑多半缺微软的 Visual C++ 运行库。\n"
            f"下载安装 {vc_redist_url()}（微软官方的\"Visual C++ 可再发行程序包\"），装完重新运行 {command('install')}（装好的不会重装）。",
            file=sys.stderr,
        )
        return 1
    if check != 0:
        print(f"torch 和 numpy 装上了但配不到一起（看上面的报错）。删掉 {VENV} 后重新运行这个脚本；还不行就换 Python 3.10–3.12。", file=sys.stderr)
        return 1
    from tubemuse_voice import models

    try:
        models.download_all(models.default_dir())
    except models.DownloadError as e:
        print(f"模型没下全。{e}", file=sys.stderr)
        return 1
    except Exception as e:  # noqa: BLE001
        print(f"模型没下全：{e}", file=sys.stderr)
        return 1
    bad = models.problems(models.default_dir())
    if bad:
        print("模型文件有问题：" + "；".join(bad), file=sys.stderr)
        return 1
    print(f"\n装好了。启动：{command('run')}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
