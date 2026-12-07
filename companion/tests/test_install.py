"""安装脚本里不联网的那一段：建到一半就失败的虚拟环境不能留着（留着的话以后每次运行都接着用这个坏的）。"""

from __future__ import annotations

import contextlib
import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import install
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
