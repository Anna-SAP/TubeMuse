"""安装脚本里不联网的那一段：建到一半就失败的虚拟环境不能留着（留着的话以后每次运行都接着用这个坏的）；
出错时的提示要说得出原因和去处（缺 VC++ 运行库、连不上哪个网站、Windows 上的命令怎么写）。下载一律是假的，不发任何网络请求。"""

from __future__ import annotations

import contextlib
import io
import os
import ssl
import subprocess
import sys
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

import install
import tubemuse_voice
from tubemuse_voice import models
from tubemuse_voice.server import EngineHolder, make_server


class Install(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.venv = Path(tmp.name) / ".venv"
        patcher = mock.patch.object(install, "VENV", self.venv)
        patcher.start()
        self.addCleanup(patcher.stop)

    def run_main(self) -> tuple[int, str]:
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            code = install.main()
        return code, err.getvalue()

    def test_has_pip_is_false_for_a_python_that_is_not_there(self):
        self.assertFalse(install.has_pip(self.venv / "bin" / "python"))

    def test_a_half_built_venv_is_removed_and_the_reason_is_said(self):
        def half_built(path, **_):
            # 标准库的顺序：先放好 python，再装 pip——装 pip 这一步失败（Debian / Ubuntu 上没装 python3-venv）
            py = install.venv_python()
            py.parent.mkdir(parents=True)
            py.write_text("")
            raise subprocess.CalledProcessError(1, "ensurepip")

        with mock.patch.object(install.venv, "create", side_effect=half_built), mock.patch.object(install.subprocess, "call") as call:
            code, said = self.run_main()
        self.assertEqual(code, 1)
        self.assertFalse(self.venv.exists())
        self.assertIn("虚拟环境没建成", said)
        call.assert_not_called()

    def test_a_leftover_venv_without_pip_is_rebuilt_not_reused(self):
        py = install.venv_python()
        py.parent.mkdir(parents=True)
        py.write_text("")
        created: list[dict] = []

        def create(path, **kw):
            created.append(kw)

        # pip --version 一直失败：重建之后还是没有 pip，就明说、不往下装
        with mock.patch.object(install.venv, "create", side_effect=create), mock.patch.object(install.subprocess, "call", return_value=1):
            code, said = self.run_main()
        self.assertEqual(code, 1)
        self.assertEqual(created, [{"with_pip": True, "clear": True}])
        self.assertIn("没有 pip", said)
        self.assertFalse(self.venv.exists())


    def ready_venv(self) -> None:
        py = install.venv_python()
        py.parent.mkdir(parents=True)
        py.write_text("")

    def test_torch_dlls_that_do_not_load_on_windows_point_to_the_vc_runtime(self):
        # 2026-12-08：Windows 上 torch 载不进 fbgemm.dll / c10.dll 几乎都是缺 VC++ 运行库，不是"torch 和 numpy 配不到一起"
        with mock.patch.object(install.sys, "platform", "win32"):
            self.ready_venv()
            with mock.patch.object(install, "has_pip", return_value=True), mock.patch.object(install.subprocess, "call", side_effect=[0, 0, 3]) as call:
                code, said = self.run_main()
        self.assertEqual(code, 1)
        self.assertEqual(call.call_count, 3)
        self.assertIn(install.TORCH_CHECK, call.call_args_list[2].args[0])
        self.assertIn("Visual C++ 运行库", said)
        self.assertIn("https://aka.ms/vc14/vc_redist.", said)
        self.assertIn("py companion\\install.py", said)
        self.assertNotIn("配不到一起", said)

    def test_other_torch_failures_keep_the_version_hint(self):
        self.ready_venv()
        with mock.patch.object(install, "has_pip", return_value=True), mock.patch.object(install.subprocess, "call", side_effect=[0, 0, 2]):
            code, said = self.run_main()
        self.assertEqual(code, 1)
        self.assertIn("配不到一起", said)
        self.assertNotIn("vc_redist", said)

    def test_the_torch_check_tells_dll_failures_apart(self):
        # 检查脚本本身：载不进 DLL 退出 3，别的错退出 2，正常退出 0（用假的 torch / numpy 模块跑一遍）
        cases = {
            "raise OSError(22, 'Error loading \"fbgemm.dll\" or one of its dependencies.')": 3,
            "raise ImportError('DLL load failed while importing _C')": 3,
            "raise RuntimeError('Numpy is not available')": 2,
            "pass": 0,
        }
        for body, want in cases.items():
            with self.subTest(body=body), tempfile.TemporaryDirectory() as fake:
                Path(fake, "numpy.py").write_text("float32 = 'f4'\ndef zeros(n, dtype=None):\n    return [0] * n\n")
                Path(fake, "torch.py").write_text(f"{body}\nclass _T:\n    def numpy(self):\n        return []\ndef from_numpy(x):\n    return _T()\n")
                r = subprocess.run([sys.executable, "-c", install.TORCH_CHECK], cwd=fake, env={**os.environ, "PYTHONPATH": fake, "PYTHONDONTWRITEBYTECODE": "1"}, capture_output=True, text=True)
                self.assertEqual(r.returncode, want, r.stderr)

    def test_an_unreachable_download_site_is_named_with_what_to_do(self):
        self.ready_venv()
        hint = "下载 converter/config.json 失败：连不上 huggingface.co"
        with (
            mock.patch.object(install, "has_pip", return_value=True),
            mock.patch.object(install.subprocess, "call", return_value=0),
            mock.patch.object(models, "download_all", side_effect=models.DownloadError(hint)),
        ):
            code, said = self.run_main()
        self.assertEqual(code, 1)
        self.assertIn("模型没下全。" + hint, said)

    def test_the_last_line_names_the_command_for_this_system(self):
        self.ready_venv()
        with (
            mock.patch.object(install, "has_pip", return_value=True),
            mock.patch.object(install.subprocess, "call", return_value=0),
            mock.patch.object(models, "download_all"),
            mock.patch.object(models, "problems", return_value=[]),
        ):
            code, said = self.run_main()
        self.assertEqual(code, 0)
        self.assertIn(f"装好了。启动：{tubemuse_voice.command('run')}", said)


class Commands(unittest.TestCase):
    def test_windows_gets_the_py_launcher_and_backslashes(self):
        # Windows 上通常没有 python3 这个命令（2026-12-08 手测时照着敲，报"不是内部或外部命令"）
        with mock.patch.object(tubemuse_voice.sys, "platform", "win32"):
            self.assertEqual(tubemuse_voice.command("run"), "py companion\\run.py")
            self.assertEqual(tubemuse_voice.command("install"), "py companion\\install.py")
        for other in ("linux", "darwin"):
            with mock.patch.object(tubemuse_voice.sys, "platform", other):
                self.assertEqual(tubemuse_voice.command("selftest"), "python3 companion/selftest.py")


class Downloads(unittest.TestCase):
    URL = "https://huggingface.co/myshell-ai/OpenVoiceV2/resolve/main/converter/config.json"

    def test_no_proxy_explains_how_to_route_this_window_through_one(self):
        err = urllib.error.URLError(TimeoutError(10060, "由于连接方在一段时间后没有正确答复"))
        win = models.network_hint("converter/config.json", self.URL, err, windows=True, proxy=None)
        self.assertIn("连不上 huggingface.co", win)
        self.assertIn("converter/config.json", win)
        self.assertIn("10060", win)
        self.assertIn("set HTTPS_PROXY=http://127.0.0.1:端口", win)
        self.assertIn("不会重下", win)
        other = models.network_hint("converter/config.json", self.URL, err, windows=False, proxy=None)
        self.assertIn("export HTTPS_PROXY=http://127.0.0.1:端口", other)
        self.assertNotIn("set HTTPS_PROXY", other)

    def test_a_proxy_that_is_already_used_is_named_not_suggested_again(self):
        said = models.network_hint("converter/config.json", self.URL, urllib.error.URLError(ConnectionRefusedError()), windows=True, proxy="127.0.0.1:7890")
        self.assertIn("经代理 127.0.0.1:7890", said)
        self.assertNotIn("set HTTPS_PROXY", said)

    def test_a_certificate_problem_is_not_called_unreachable(self):
        err = urllib.error.URLError(ssl.SSLCertVerificationError("certificate verify failed: self-signed certificate in certificate chain"))
        said = models.network_hint("converter/config.json", self.URL, err, windows=True, proxy=None)
        self.assertIn("证书校验没过", said)
        self.assertNotIn("连不上", said)

    def test_the_proxy_is_shown_without_its_password(self):
        with mock.patch.object(models.urllib.request, "getproxies", return_value={"https": "http://me:secret@127.0.0.1:7890"}):
            self.assertEqual(models.proxy_in_use(self.URL), "127.0.0.1:7890")
        with mock.patch.object(models.urllib.request, "getproxies", return_value={"https": "127.0.0.1:7897"}):
            self.assertEqual(models.proxy_in_use(self.URL), "127.0.0.1:7897")
        with mock.patch.object(models.urllib.request, "getproxies", return_value={}):
            self.assertIsNone(models.proxy_in_use(self.URL))

    def test_download_all_names_the_host_and_leaves_no_partial_file(self):
        with tempfile.TemporaryDirectory() as root, contextlib.redirect_stderr(io.StringIO()):
            timeout = urllib.error.URLError(TimeoutError(10060, "timed out"))
            with mock.patch.object(models.urllib.request, "urlopen", side_effect=timeout), mock.patch.object(models.urllib.request, "getproxies", return_value={}):
                with self.assertRaises(models.DownloadError) as caught:
                    models.download_all(Path(root))
            self.assertIn("连不上 huggingface.co", str(caught.exception))
            self.assertEqual([p.name for p in Path(root).rglob("*.part")], [])

            gone = urllib.error.HTTPError(self.URL, 404, "Not Found", {}, None)  # type: ignore[arg-type]
            with mock.patch.object(models.urllib.request, "urlopen", side_effect=gone):
                with self.assertRaises(models.DownloadError) as caught:
                    models.download_all(Path(root))
            self.assertIn("HTTP 404", str(caught.exception))
            self.assertNotIn("代理", str(caught.exception))


class Port(unittest.TestCase):
    def test_address_reuse_is_off_on_windows_only(self):
        # Windows 上开着的话，第二个 run.py 能占上同一个端口，不报"端口被占用"
        server = make_server(EngineHolder(lambda: None), port=0, quiet=True)
        try:
            self.assertEqual(bool(server.allow_reuse_address), sys.platform != "win32")
        finally:
            server.server_close()


if __name__ == "__main__":
    unittest.main()
