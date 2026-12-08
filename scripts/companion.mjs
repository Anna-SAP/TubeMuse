// @ts-check
// 换声的伴随服务（companion/，DECISIONS §103）打成发布页上单独的一个 zip（DECISIONS §104）：扩展的安装包里没有它，
// 只下了 .zip / .crx 的人原来找不到 companion（2026-12-08 在 Windows 上手测时碰到，只好去下整份源码）。
// 只打运行要用的：三个脚本、依赖清单、tubemuse_voice 包（含第三方代码和它的许可证）；不打测试、开发时用的工具（tools/）、本机建的虚拟环境、下好的模型、缓存。
// 解压出来是一个 companion 文件夹，在它的上一层运行 py companion\install.py（macOS / Linux：python3 companion/install.py），和 README 的写法一样。
import { readFileSync } from 'node:fs';
import { readZipEntry, zipDirectory } from './zip.mjs';

/** companion/ 最上层要打进去的文件 */
export const COMPANION_TOP_FILES = ['install.py', 'run.py', 'selftest.py', 'requirements.txt'];

/** 少了哪个都跑不起来、或不该发出去的（第三方代码的许可证） */
export const COMPANION_REQUIRED = [...COMPANION_TOP_FILES, 'tubemuse_voice/__init__.py', 'tubemuse_voice/__main__.py', 'tubemuse_voice/server.py', 'tubemuse_voice/engine.py', 'tubemuse_voice/derived.py', 'tubemuse_voice/models.py', 'tubemuse_voice/protocol.py', 'tubemuse_voice/third_party/openvoice_vc.py', 'tubemuse_voice/third_party/LICENSE.openvoice'];

/**
 * 打不打这一项。rel 是相对 companion/ 的路径（/ 分隔）；以 / 结尾的是文件夹。
 * @param {string} rel
 */
export function companionIncluded(rel) {
  const folder = rel.endsWith('/');
  const segments = rel.split('/').filter(Boolean);
  if (segments.length === 1 && !folder) return COMPANION_TOP_FILES.includes(rel);
  if (segments[0] !== 'tubemuse_voice') return false;
  if (segments.some((s) => s === '__pycache__' || s.startsWith('.'))) return false;
  return folder || !/\.py[co]$/.test(rel);
}

/**
 * 打 companion 的 zip，打完读回来核对必需的文件都在。
 * @param {string} dir companion/ 的路径
 * @param {string} out 输出文件
 * @returns {{ files: number; bytes: number; names: string[] }}
 */
export function zipCompanion(dir, out) {
  const result = zipDirectory(dir, out, { prefix: 'companion/', include: companionIncluded });
  const zip = readFileSync(out);
  const missing = COMPANION_REQUIRED.filter((f) => !readZipEntry(zip, `companion/${f}`));
  if (missing.length) throw new Error(`伴随服务的 zip 里缺了：${missing.join('、')}`);
  return result;
}
