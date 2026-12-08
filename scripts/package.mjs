// @ts-check
// 打发布用的安装包（DECISIONS §70）。发布工作流（.github/workflows/release.yml）和 CI 都跑它，本机也能跑。
//   npm run package                   → 版本号用 package.json 的
//   npm run package -- --build=137    → 版本号 <package.json 的版本>.137（发布时第四段是 main 上的提交数）
//   npm run package -- --version=1.2.3.4
// 产物都在 release/：
//   tubemuse-<版本>-chrome.zip   Chrome：解压后"加载已解压的扩展程序"（Windows / macOS 上装 Chrome 版走这条）
//   tubemuse-<版本>-chrome.crx   Chrome：同一个 zip，用 local/extension-key.pem 签名（CRX3）
//   tubemuse-<版本>-firefox.xpi  Firefox：about:debugging 临时载入（仓库变量 FIREFOX_SIGNING=on 时，发布后由 scripts/sign-firefox.mjs 另交 Mozilla 签名、
//                                追加 -signed.xpi，DECISIONS §71；2026-12-06 起默认不交，§101）
//   tubemuse-<版本>-companion.zip 换声的本机伴随服务（companion/，只在 Chrome 版用；DECISIONS §103、§105）：解压出来是 companion 文件夹
//   release-notes.md             发布页上的安装说明（不是下载文件；scripts/release-notes.mjs）
// 需要 local/manifest-key.txt 与 local/extension-key.pem 是同一对密钥（npm run setup 生成；发布时由 scripts/release-key.mjs 从 Secret 写出）。
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipCompanion } from './companion.mjs';
import { manifestKeyOf, packCrx, readCrx } from './crx.mjs';
import { FIREFOX_ADDON_ID } from './firefox.mjs';
import { extensionIdFromPublicKey } from './gen-key.mjs';
import { releaseNotes } from './release-notes.mjs';
import { isManifestVersion, releaseVersion } from './version.mjs';
import { zipDirectory } from './zip.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const releaseDir = join(root, 'release');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

/** @param {string} msg @returns {never} */
function fail(msg) {
  console.error(`\n打包失败：${msg}\n`);
  process.exit(1);
}

/** @param {string} name */
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

let version = String(pkg.version);
const buildArg = arg('build');
const versionArg = arg('version');
if (buildArg !== undefined && versionArg !== undefined) fail('--build 和 --version 只能给一个');
try {
  if (buildArg !== undefined) version = releaseVersion(version, Number(buildArg));
} catch (e) {
  fail(/** @type {Error} */ (e).message);
}
if (versionArg !== undefined) version = versionArg;
if (!isManifestVersion(version)) fail(`版本号 ${version} 不能用作扩展版本（1–4 段整数，每段 0–65535，不带前导 0）`);

// ── 密钥：签名用的私钥必须和 manifest 里的 key 是同一对，否则 .crx 装上后的扩展 ID 和 .zip 的不一样 ──
const pubPath = join(root, 'local', 'manifest-key.txt');
const pemPath = join(root, 'local', 'extension-key.pem');
if (!existsSync(pubPath) || !existsSync(pemPath)) fail('缺少 local/manifest-key.txt 或 local/extension-key.pem。先运行 npm run setup（发布工作流里由 scripts/release-key.mjs 从 Secret 写出）。');
const manifestKey = readFileSync(pubPath, 'utf8').trim();
const pem = readFileSync(pemPath, 'utf8');
let pemKey;
try {
  pemKey = manifestKeyOf(pem);
} catch {
  fail('local/extension-key.pem 读不出私钥。');
}
if (pemKey !== manifestKey) fail('local/extension-key.pem 和 local/manifest-key.txt 不是同一对密钥：签出来的 .crx 会和 manifest 里的扩展 ID 对不上。');
const extensionId = extensionIdFromPublicKey(manifestKey);

// ── 清掉上一次的产物（只删本脚本会生成的文件），免得旧版本被一起发布 ──
mkdirSync(releaseDir, { recursive: true });
for (const f of readdirSync(releaseDir)) {
  if (/^tubemuse-.*\.(zip|crx|xpi)$/.test(f) || f === 'release-notes.md') rmSync(join(releaseDir, f));
}

/** @param {string[]} args */
function build(args) {
  try {
    execFileSync(process.execPath, [join(root, 'scripts', 'build.mjs'), ...args, `--version=${version}`], { stdio: 'inherit', cwd: root });
  } catch {
    fail(`构建没有成功（node scripts/build.mjs ${args.join(' ')} --version=${version}），原因见上面的输出。`);
  }
}

// ── Chrome：dist/ → zip → crx ──
build([]);
const dist = join(root, 'dist');
const chromeManifest = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'));
if (chromeManifest.version !== version) fail(`dist/manifest.json 的版本是 ${chromeManifest.version}，不是 ${version}`);
if (chromeManifest.key !== manifestKey) fail('dist/manifest.json 的 key 不是 local/manifest-key.txt 里的公钥');
const zipPath = join(releaseDir, `tubemuse-${version}-chrome.zip`);
zipDirectory(dist, zipPath);
const zip = readFileSync(zipPath);
const crxPath = join(releaseDir, `tubemuse-${version}-chrome.crx`);
writeFileSync(crxPath, packCrx(zip, pem));

// 按 Chrome 的规则把刚打的 .crx 读回来校验一遍：签名对、扩展 ID 和 manifest 的 key 算出来的一样、里面就是那个 zip
let crx;
try {
  crx = readCrx(readFileSync(crxPath));
} catch (e) {
  fail(`刚打的 .crx 校验不通过：${/** @type {Error} */ (e).message}`);
}
if (crx.id !== extensionId) fail(`.crx 的扩展 ID 是 ${crx.id}，manifest 的 key 对应的是 ${extensionId}`);
if (crx.publicKey !== manifestKey) fail('.crx 的签名公钥和 manifest 的 key 不一样');
if (!crx.zip.equals(zip)) fail('.crx 里的内容和 .zip 不一样');

// ── Firefox：dist-firefox/ → xpi（build.mjs 自己打包） ──
build(['--firefox']);
const ffManifest = JSON.parse(readFileSync(join(root, 'dist-firefox', 'manifest.json'), 'utf8'));
if (ffManifest.version !== version) fail(`dist-firefox/manifest.json 的版本是 ${ffManifest.version}，不是 ${version}`);
const xpiPath = join(releaseDir, `tubemuse-${version}-firefox.xpi`);
if (!existsSync(xpiPath)) fail(`没有生成 ${relative(root, xpiPath)}`);

// ── 换声的伴随服务：companion/ → zip（扩展的安装包里没有它，DECISIONS §105） ──
const companionPath = join(releaseDir, `tubemuse-${version}-companion.zip`);
try {
  zipCompanion(join(root, 'companion'), companionPath);
} catch (e) {
  fail(/** @type {Error} */ (e).message);
}

// ── 发布页上的说明 ──
const config = join(root, 'local', 'config.json');
const clientId = existsSync(config) ? String(JSON.parse(readFileSync(config, 'utf8')).oauthClientId ?? '').trim() : '';
const repo = process.env.GITHUB_REPOSITORY ? `${process.env.GITHUB_SERVER_URL ?? 'https://github.com'}/${process.env.GITHUB_REPOSITORY}` : 'https://github.com/Anna-SAP/TubeMuse';
let sha = process.env.RELEASE_SHA ?? '';
if (!sha) {
  try {
    sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  } catch {
    sha = '';
  }
}
const zipName = relative(releaseDir, zipPath);
const crxName = relative(releaseDir, crxPath);
const xpiName = relative(releaseDir, xpiPath);
const companionName = relative(releaseDir, companionPath);
// 这次发布交不交 Mozilla 签名：发布工作流按仓库变量 FIREFOX_SIGNING 设这个环境变量（DECISIONS §101，默认不交）
const firefoxSigning = process.env.FIREFOX_SIGNING === 'on';
const notes = releaseNotes({ version, sha, repo, zipName, crxName, xpiName, companionName, extensionId, clientId, firefoxSigning });
writeFileSync(join(releaseDir, 'release-notes.md'), notes);

// 在 GitHub Actions 里把版本号交给后面的步骤（发布时用它起标签名）
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\n`);

console.log(`\n✔ 已打包 TubeMuse ${version}（release/）`);
for (const p of [zipPath, crxPath, xpiPath, companionPath]) console.log(`  ${relative(root, p)}（${(statSync(p).size / 1024).toFixed(0)} KB）`);
console.log(`  Chrome 扩展 ID：${extensionId}（.crx 的签名与 .zip 里 manifest 的 key 是同一把密钥）`);
console.log(`  Firefox 扩展 ID：${FIREFOX_ADDON_ID}`);
