"""TubeMuse 换声的本机伴随服务（DECISIONS §103）。

只监听 127.0.0.1，只接受浏览器扩展（chrome-extension:// / moz-extension://）和本机非浏览器程序的请求。
声音只在这台电脑上处理：服务不发任何网络请求（模型由 install.py 事先下载好），不把声音、声纹写进磁盘或日志。
"""

import sys

__version__ = "0.2.0"

#: 协议版本：扩展和服务对不上时两边都明说，不硬凑
PROTOCOL = 1
#: 默认端口（扩展的网络出口白名单里写的就是它：src/config/endpoints.ts 的 voiceCompanion）
DEFAULT_PORT = 47800
#: 全程用的声音格式：单声道、16 位、22050 Hz（换声模型的采样率）
SAMPLE_RATE = 22050
#: 换声模型的帧移。扩展按它的整数倍切块，块与块重叠的部分才能算出一模一样的波形
HOP = 256


def command(script: str) -> str:
    """运行 companion 里某个脚本的命令（在 companion 的上一层运行），写在提示里给人照着敲。

    Windows 上通常没有 python3 这个命令（python.org 装的是 py 启动器），路径写反斜杠——2026-12-08 在 Windows 上手测时
    照着 python3 敲，报"不是内部或外部命令"。和扩展侧边栏里的写法一致（src/core/voice-swap.ts 的 companionCommand）。
    """
    return f"py companion\\{script}.py" if sys.platform == "win32" else f"python3 companion/{script}.py"
