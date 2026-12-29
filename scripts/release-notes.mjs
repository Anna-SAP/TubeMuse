// @ts-check
// 发布页上的安装说明（release/release-notes.md，DECISIONS §70）。scripts/package.mjs 打包时调用。
// Firefox 那两行跟着这次发布交不交 Mozilla 签名走（DECISIONS §101：2026-12-06 起默认不交，仓库变量 FIREFOX_SIGNING=on 恢复）。
// 换声的伴随服务单独一个 zip（DECISIONS §105）：Windows 上的命令是 py、路径写反斜杠，和 macOS / Linux 的分开写。
import { FIREFOX_ADDON_ID, firefoxRedirectUrl } from './firefox.mjs';

/**
 * @param {{
 *   version: string;
 *   sha: string;
 *   repo: string;
 *   zipName: string;
 *   crxName: string;
 *   xpiName: string;
 *   companionName: string;
 *   extensionId: string;
 *   clientId: string;
 *   firefoxSigning: boolean;
 * }} o
 * @returns {string}
 */
export function releaseNotes(o) {
  const signedName = o.xpiName.replace(/\.xpi$/, '-signed.xpi');
  const firefoxRows = o.firefoxSigning
    ? [
        `| **\`${signedName}\`** | Firefox 149 及以上（**推荐**，永久安装） | Mozilla 签过名的版本，发布后几分钟内追加到这里（没有出现就是签名没成功，看这次 Release 工作流的运行摘要）。打开 \`about:addons\` → 齿轮 →「从文件安装附加组件…」选它，或者直接拖进 Firefox 窗口；装好后一直保留。以前临时载入过的，先在 \`about:debugging\` 里移除 |`,
        `| \`${o.xpiName}\` | Firefox 149 及以上 | 未签名的同一份内容：只能在 \`about:debugging#/runtime/this-firefox\` →「临时载入附加组件…」载入，重启 Firefox 后要重新载入（本机数据还在） |`,
      ]
    : [
        `| **\`${o.xpiName}\`** | Firefox 149 及以上 | **这一版没有交 Mozilla 签名**（签名暂停中，见 DECISIONS.md §101），只有这个未签名的包。Firefox 正式版 / Beta：在 \`about:debugging#/runtime/this-firefox\` →「临时载入附加组件…」载入，重启 Firefox 后要重新载入（本机数据还在）。想一直装着：用 Firefox Developer Edition 或 Nightly，在 \`about:config\` 把 \`xpinstall.signatures.required\` 设为 \`false\`，再从 \`about:addons\` → 齿轮 →「从文件安装附加组件…」装它 |`,
      ];
  return [
    `**TubeMuse ${o.version}**${o.sha ? ` · 来自 \`main\` 的提交 [${o.sha.slice(0, 7)}](${o.repo}/commit/${o.sha})` : ''}`,
    '',
    '### 下载哪个',
    '',
    '| 文件 | 浏览器 | 怎么装 |',
    '|---|---|---|',
    `| **\`${o.zipName}\`** | Chrome 或其他 Chromium 内核浏览器（**推荐**） | 解压到一个固定的文件夹 → 打开 \`chrome://extensions\` → 右上角打开「开发者模式」→「加载已解压的扩展程序」→ 选解压出来的文件夹（里面直接就是 \`manifest.json\`）。装好后不要移动或删除这个文件夹 |`,
    `| \`${o.crxName}\` | Chrome（签过名的安装包） | **Windows / macOS 上的正式版 Chrome 不允许安装 Chrome 应用商店以外的 .crx**（拖进 \`chrome://extensions\` 会被拒绝或装上后被停用，常见报错 \`CRX_REQUIRED_PROOF_MISSING\`），请用上面的 .zip。用企业策略（ExtensionInstallForcelist）部署时可以用它（发布前的自动化测试走的就是这条路） |`,
    ...firefoxRows,
    `| \`${o.companionName}\` | 换声的本机伴随服务（只在 Chrome 版用；不用换声就不用下） | 解压到一个固定的文件夹，**不要放进上面扩展的那个文件夹**（里面有 \`__init__.py\` 这类下划线开头的文件，Chrome 会拒绝载入那个扩展文件夹）。解压出来是一个 \`companion\` 文件夹；在它的上一层打开命令提示符 / 终端，第一次运行 \`py companion\\install.py\`（macOS / Linux：\`python3 companion/install.py\`；要 Python 3.10 或更新），以后每次用换声前运行 \`py companion\\run.py\`（macOS / Linux：\`python3 companion/run.py\`）并保持那个窗口开着。详见 README 的 [换声](${o.repo}#voice-swap) |`,
    '',
    '### 装好以后',
    '',
    `- **Chrome 扩展 ID**：\`${o.extensionId}\`，授权回跳地址 \`https://${o.extensionId}.chromiumapp.org/\`。和你本机 \`npm run setup\` 打印的一样时，Google Cloud 里什么都不用改。`,
    `- **Firefox 扩展 ID**：\`${FIREFOX_ADDON_ID}\`，授权回跳地址 \`${firefoxRedirectUrl(FIREFOX_ADDON_ID)}\`。`,
    o.clientId
      ? `- 安装包里带着 OAuth Client ID \`${o.clientId}\`。`
      : '- 安装包里**没有带 OAuth Client ID**：第一次装好后，在设置页「2. YouTube 账号」的 **OAuth Client ID** 框里填一次（和 Client Secret 一样只存在本机），再点"连接 YouTube"。',
    '- **Firefox 安装时会列出数据收集声明**：搜索词、浏览活动、网站内容、个人通信——对应找片口令、观看记录、文章（邮件、Hacker News）与自动字幕发给你选的大模型 / OpenAI / YouTube 的那些数据，见 README「隐私与数据」。',
    o.firefoxSigning
      ? '- **更新**：Chrome 把新的 .zip 解压**覆盖到同一个文件夹**，再在 `chrome://extensions` 点 TubeMuse 卡片上的刷新按钮，本机数据保留；Firefox 安装新版本的 signed .xpi，原地升级。'
      : '- **更新**：Chrome 把新的 .zip 解压**覆盖到同一个文件夹**，再在 `chrome://extensions` 点 TubeMuse 卡片上的刷新按钮，本机数据保留；Firefox 临时载入的重新载入新的 .xpi，Developer Edition / Nightly 里从文件安装新的 .xpi 原地升级，本机数据保留。',
    '- **换声的伴随服务**：新的 companion.zip 解压覆盖到原来的地方（`companion` 的上一层），本机建的 `.venv` 和下好的 `models` 留着；再运行一次 install 那条命令就行（装好的不会重装，下好的不会重下）。伴随服务和扩展的版本对不上时，换声页会明说。',
    '',
    `完整说明见 README 的 [安装](${o.repo}#install) 与 [在 Firefox 里使用](${o.repo}#firefox)。`,
    '',
  ].join('\n');
}
