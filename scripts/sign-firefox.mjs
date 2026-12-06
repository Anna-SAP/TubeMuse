// @ts-check
// 让 Mozilla 给 Firefox 版签名（自行分发 / unlisted，DECISIONS §71）：签过名的 .xpi 在 Firefox 正式版、Beta 里能永久安装。
// 发布工作流在发布之后跑它：
//   node scripts/sign-firefox.mjs --version=0.1.0.51
// 前提：npm run package 已经打好 dist-firefox/ 和 release/tubemuse-<版本>-firefox.xpi；npm ci --prefix tools/amo 装好了 web-ext。
// 凭据来自环境变量 AMO_JWT_ISSUER / AMO_JWT_SECRET（仓库 Secret），只交给 web-ext 子进程（它自己的 WEB_EXT_API_KEY / WEB_EXT_API_SECRET），
// 不写进命令行、不写进文件、不打印。
// 做的事：
//   1. 把这个提交的源码打成 zip（我们的代码是 esbuild 打包过的，Mozilla 要求附上原始源码），附上给审核员的构建说明；
//   2. web-ext sign --channel=unlisted：上传、等校验、等签名、下载签好的文件（不公开上架）；
//   3. 核对签好的文件：有 Mozilla 的签名文件，除签名文件外和我们打的 .xpi 逐个文件一模一样，扩展 ID、版本号对得上；
//   4. 存成 release/tubemuse-<版本>-firefox-signed.xpi，由工作流上传到这一版的 Release。
// 失败时从 web-ext 的输出里认出是哪一种情况（diagnoseSignFailure），报错的第一句就是这一种的原因和该做什么；认不出时列出常见情况。
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { FIREFOX_ADDON_ID } from './firefox.mjs';
import { isManifestVersion } from './version.mjs';
import { listZipEntries, readZipEntry } from './zip.mjs';

/** 等 Mozilla 签名的最长时间。自行分发的一般几分钟；Mozilla 说最长可能 24 小时，等不到时说明去哪里手动下载 */
export const APPROVAL_TIMEOUT_MS = 25 * 60_000;
/** AMO 的开发者中心：等不到签名、或这个版本已经提交过时，签好的文件在这里下载 */
export const AMO_DEVELOPER_HUB = 'https://addons.mozilla.org/developers/addons';
/** 拿 API 凭据的那一页：Mozilla 更新分发协议后，也是在这里用同一个账号重新接受 */
export const AMO_API_KEY_PAGE = 'https://addons.mozilla.org/developers/addon/api/key/';

/**
 * 给 Mozilla 审核员的说明：怎样从源码包构建出一模一样的 .xpi。
 * @param {string} version
 * @param {string} sha 这个版本对应的提交
 * @param {string} repo 仓库地址
 */
export function approvalNotes(version, sha, repo) {
  return [
    `TubeMuse ${version} — personal-use extension, self-distributed (unlisted). Source: ${repo} (commit ${sha}); the uploaded source archive is that commit.`,
    'The code is bundled (not minified) with esbuild. To reproduce the submitted package from the source archive:',
    '  1. Node.js 20 or newer',
    '  2. npm ci',
    `  3. node scripts/build.mjs --firefox --version=${version}`,
    `  4. The extension is in dist-firefox/ (the same build also writes release/tubemuse-${version}-firefox.xpi).`,
    'No OAuth client ID is injected in this build (local/config.json is absent), so the output is deterministic.',
    'The extension only talks to the services listed in the manifest (host_permissions / CSP connect-src); API keys are entered by the user and stored locally.',
  ].join('\n');
}

/**
 * 从 web-ext sign 的输出里认出签名失败是哪一种情况，给出原因和该做什么（一段中文）；认不出时返回 undefined，由调用方列出常见情况。
 * 认的都是 web-ext 自己的报错（`Upload failed: Forbidden`、`Approval: timeout exceeded.`、`Validation failed:`…）和 Mozilla 回的原话。
 * @param {string} output web-ext 的输出（stdout + stderr）
 * @param {string} version 这一版的版本号
 * @returns {string | undefined}
 */
export function diagnoseSignFailure(output, version) {
  // 2026-12-02 起真的碰到过（0.1.0.80–0.1.0.84）：Mozilla 更新了分发协议，账号重新接受之前上传一律回 403 和这句话（§96、§100）
  if (/Firefox Add-on Distribution Agreement|Review Policies and Rules/i.test(output)) {
    return (
      `Mozilla 拒收了上传（403）：拿这组凭据（AMO_JWT_ISSUER / AMO_JWT_SECRET）的那个 Mozilla 账号还没有接受最新的分发协议和审核政策（Firefox Add-on Distribution Agreement、Review Policies and Rules）。` +
      `用这个账号登录 ${AMO_API_KEY_PAGE} 接受协议——那一页显示出 JWT issuer 和 JWT secret 才算接受了——再到 Actions 里对这次发布点 "Re-run failed jobs"（${version} 还没被 Mozilla 收下，可以重交），或者等下一次合并出的新版本。` +
      `已经接受过、重新运行还是这句话：多半是接受协议的账号和这组凭据不是同一个——那一页上的 JWT issuer 要和仓库 Secret AMO_JWT_ISSUER 一模一样；不一样就用那一页的 JWT issuer、JWT secret 更新这两个 Secret（GitHub 仓库 Settings → Secrets and variables → Actions），再重新运行。`
    );
  }
  if (/failed: (?:Unauthorized|401)\b|authentication credentials|Signature has expired|Invalid JWT/i.test(output)) {
    return (
      `Mozilla 不认这组凭据（401）：AMO_JWT_ISSUER / AMO_JWT_SECRET 不对、被重新生成过或被吊销了。` +
      `到 ${AMO_API_KEY_PAGE} 看 JWT issuer（需要时重新生成一组），更新仓库 Secret AMO_JWT_ISSUER、AMO_JWT_SECRET 后，对这次发布点 "Re-run failed jobs"（${version} 还没被 Mozilla 收下，可以重交）。`
    );
  }
  if (/already exists|already been (?:submitted|uploaded)|Duplicate version/i.test(output)) {
    return (
      `${version} 这个版本号 Mozilla 已经收下过（同一个版本号只能提交一次，例如重新运行了这一步）。` +
      `到 ${AMO_DEVELOPER_HUB} 找到 TubeMuse 的 ${version} 版：已经签好就下载，以 tubemuse-${version}-firefox-signed.xpi 手动上传到这一版的 Release；还在审就等它签完再下载。不要再重新运行这一步。`
    );
  }
  if (/Approval: timeout exceeded/i.test(output)) {
    return (
      `已经交给 Mozilla、校验也过了，但 ${APPROVAL_TIMEOUT_MS / 60_000} 分钟内没签完（Mozilla 说最长可能 24 小时）。` +
      `签完后到 ${AMO_DEVELOPER_HUB} 找到 TubeMuse 的 ${version} 版，下载签好的文件，以 tubemuse-${version}-firefox-signed.xpi 手动上传到这一版的 Release；或者等下一次合并出的新版本。不要重新运行这一步：同一个版本号只能提交一次。`
    );
  }
  if (/Validation: timeout exceeded/i.test(output)) {
    return `Mozilla 的校验 10 分钟内没出结果（多半是 Mozilla 那边排队）。${version} 还没提交成版本，可以对这次发布点 "Re-run failed jobs" 重交，或者等下一次合并出的新版本。`;
  }
  if (/Validation failed/i.test(output)) {
    return `Mozilla 的校验没通过：问题见上面 "Validation failed" 后面列出的 messages。按列出的问题改（本机 npm run lint:firefox 跑的是同一套检查），下一次合并出的新版本会重新提交。`;
  }
  return undefined;
}

/** Mozilla 在应答里写的原话（"detail" 字段），放进运行摘要，不用翻日志 @param {string} output */
function mozillaDetail(output) {
  return /"detail":\s*"((?:[^"\\]|\\.)*)"/.exec(output)?.[1];
}

/**
 * 核对 Mozilla 签好的 .xpi：
 * - 有签名文件（META-INF/mozilla.rsa 或 META-INF/cose.sig）；
 * - 除 META-INF/ 外的文件和我们打的 .xpi 一一对应、内容一模一样（Mozilla 只加签名，不改内容；manifest.json 会被它重新序列化，按解析后的内容比）；
 * - manifest 里的扩展 ID、版本号是这一版的。
 * 不通过时抛错说明哪里不对。
 * @param {Buffer} signed Mozilla 签好的 .xpi
 * @param {Buffer} unsigned 我们自己打的 .xpi
 * @param {{ version: string; id: string }} expected
 * @returns {{ signatureFiles: string[] }}
 */
export function verifySignedXpi(signed, unsigned, expected) {
  const signedNames = listZipEntries(signed).filter((n) => !n.endsWith('/'));
  const signatureFiles = signedNames.filter((n) => n.startsWith('META-INF/'));
  if (!signatureFiles.some((n) => n === 'META-INF/mozilla.rsa' || n === 'META-INF/cose.sig')) {
    throw new Error(`签好的文件里没有 Mozilla 的签名（META-INF/mozilla.rsa 或 META-INF/cose.sig）：${signatureFiles.join(', ') || '没有 META-INF'}`);
  }
  const content = signedNames.filter((n) => !n.startsWith('META-INF/')).sort();
  const ours = listZipEntries(unsigned)
    .filter((n) => !n.endsWith('/'))
    .sort();
  const missing = ours.filter((n) => !content.includes(n));
  const extra = content.filter((n) => !ours.includes(n));
  if (missing.length || extra.length) {
    throw new Error(`签好的文件和我们打的 .xpi 文件不一样：${missing.length ? `少了 ${missing.join(', ')}` : ''}${missing.length && extra.length ? '；' : ''}${extra.length ? `多了 ${extra.join(', ')}` : ''}`);
  }
  // manifest.json 例外：Mozilla 签名时会把它重新序列化（2026-11-12 第一次真签名实测：只有它字节不同；外部报告是去掉了末尾的换行），
  // 所以按解析后的内容比，必须完全相同；其余文件逐字节比
  const changed = ours.filter((n) => n !== 'manifest.json' && !(/** @type {Buffer} */ (readZipEntry(signed, n)).equals(/** @type {Buffer} */ (readZipEntry(unsigned, n)))));
  if (changed.length) throw new Error(`签好的文件里这些文件的内容和我们打的不一样：${changed.join(', ')}`);
  /** @type {any} */
  let manifest;
  try {
    manifest = JSON.parse(String(readZipEntry(signed, 'manifest.json')));
  } catch {
    throw new Error('签好的文件里的 manifest.json 不是合法的 JSON');
  }
  const ourManifest = JSON.parse(String(readZipEntry(unsigned, 'manifest.json')));
  if (!isDeepStrictEqual(manifest, ourManifest)) {
    const keys = [...new Set([...Object.keys(manifest), ...Object.keys(ourManifest)])].filter((k) => !isDeepStrictEqual(manifest[k], ourManifest[k]));
    throw new Error(`签好的文件里 manifest.json 的内容和我们打的不一样（不只是格式）：${keys.join(', ')}`);
  }
  if (manifest.version !== expected.version) throw new Error(`签好的文件版本是 ${manifest.version}，不是 ${expected.version}`);
  const id = manifest.browser_specific_settings?.gecko?.id;
  if (id !== expected.id) throw new Error(`签好的文件扩展 ID 是 ${id}，不是 ${expected.id}`);
  return { signatureFiles };
}

/** @param {string} msg */
function summary(msg) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${msg}\n`);
}

/** @param {string} msg @param {string} [more] 只写进运行摘要的补充（例如 Mozilla 的原话） @returns {never} */
function fail(msg, more) {
  console.error(`::error::${msg.replace(/\n/g, ' ')}`);
  summary(`### Firefox 版没有签名成功\n\n${msg}\n${more ? `\n${more}\n` : ''}`);
  process.exit(1);
}

async function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const version = process.argv.find((a) => a.startsWith('--version='))?.slice('--version='.length) ?? '';
  if (!isManifestVersion(version)) fail(`版本号 ${version || '（没给）'} 不对：用 --version=0.1.0.51 这样的写法`);

  const issuer = (process.env.AMO_JWT_ISSUER ?? '').trim();
  const secret = (process.env.AMO_JWT_SECRET ?? '').trim();
  if (!issuer || !secret) {
    fail(
      `仓库还没有配置 ${!issuer ? 'AMO_JWT_ISSUER' : ''}${!issuer && !secret ? ' 和 ' : ''}${!secret ? 'AMO_JWT_SECRET' : ''}：` +
        `到 ${AMO_API_KEY_PAGE} 拿 JWT issuer 和 JWT secret，` +
        '填进 GitHub 仓库 Settings → Secrets and variables → Actions（名字分别是 AMO_JWT_ISSUER、AMO_JWT_SECRET）。这一版的 Chrome 包和未签名的 .xpi 已经照常发布。',
    );
  }

  const dist = join(root, 'dist-firefox');
  const unsignedPath = join(root, 'release', `tubemuse-${version}-firefox.xpi`);
  if (!existsSync(join(dist, 'manifest.json')) || !existsSync(unsignedPath)) fail(`没有 dist-firefox/ 或 release/tubemuse-${version}-firefox.xpi：先运行 npm run package -- --version=${version}`);
  const manifest = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'));
  if (manifest.version !== version) fail(`dist-firefox/manifest.json 的版本是 ${manifest.version}，不是 ${version}`);
  const webExt = join(root, 'tools', 'amo', 'node_modules', 'web-ext', 'bin', 'web-ext.js');
  if (!existsSync(webExt)) fail('没有装 web-ext：先运行 npm ci --prefix tools/amo');

  // 测试用：tests/e2e/sign-firefox-mock.mjs 把 web-ext 指向本机的假 AMO。只允许本机回环地址，凭据不会因此被发到别处
  const amoBase = process.env.TUBEMUSE_AMO_BASE_URL;
  if (amoBase && !/^http:\/\/127\.0\.0\.1:\d+\//.test(amoBase)) fail(`TUBEMUSE_AMO_BASE_URL 只能指向本机测试服务（http://127.0.0.1:端口/），拿到的是 ${amoBase}`);

  // web-ext 会在 --source-dir 里记下上一次的上传（.amo-upload-uuid）和自动生成的 ID（.web-extension-id），内容没变时直接沿用旧的上传。
  // 每次都交一份新的：签名前后都清掉，也免得它们留在 dist-firefox/ 里
  const webExtState = ['.amo-upload-uuid', '.web-extension-id'].map((f) => join(dist, f));
  for (const f of webExtState) rmSync(f, { force: true });

  const work = mkdtempSync(join(tmpdir(), 'tubemuse-amo-'));
  try {
    const sha = process.env.RELEASE_SHA || execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    const repo = process.env.GITHUB_REPOSITORY ? `${process.env.GITHUB_SERVER_URL ?? 'https://github.com'}/${process.env.GITHUB_REPOSITORY}` : 'https://github.com/Anna-SAP/TubeMuse';
    const source = join(work, `tubemuse-${version}-source.zip`);
    execFileSync('git', ['archive', '--format=zip', '-o', source, sha], { cwd: root });
    const metadata = join(work, 'amo-metadata.json');
    writeFileSync(metadata, JSON.stringify({ version: { approval_notes: approvalNotes(version, sha, repo) } }, null, 2));
    const artifacts = join(work, 'signed');

    console.log(`把 TubeMuse ${version}（Firefox 版）交给 Mozilla 签名（自行分发，不公开上架），最多等 ${APPROVAL_TIMEOUT_MS / 60_000} 分钟…`);
    // 输出边收边转到终端（等签名的二十几分钟里看得到进度），同时留一份给 diagnoseSignFailure 认原因（§100）
    let output = '';
    /** @param {Buffer} chunk */
    const keep = (chunk) => {
      output = (output + chunk.toString()).slice(-200_000);
    };
    const status = await new Promise((done) => {
      const child = spawn(
        process.execPath,
        [
          webExt,
          'sign',
          '--channel=unlisted',
          `--source-dir=${dist}`,
          `--artifacts-dir=${artifacts}`,
          `--upload-source-code=${source}`,
          `--amo-metadata=${metadata}`,
          `--approval-timeout=${APPROVAL_TIMEOUT_MS}`,
          '--timeout=600000',
          '--no-input',
          '--no-config-discovery',
          ...(amoBase ? [`--amo-base-url=${amoBase}`] : []),
        ],
        { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WEB_EXT_API_KEY: issuer, WEB_EXT_API_SECRET: secret } },
      );
      child.stdout.on('data', (/** @type {Buffer} */ d) => {
        process.stdout.write(d);
        keep(d);
      });
      child.stderr.on('data', (/** @type {Buffer} */ d) => {
        process.stderr.write(d);
        keep(d);
      });
      child.on('error', (e) => {
        keep(Buffer.from(String(e)));
        done(-1);
      });
      child.on('close', (code) => done(code));
    });
    if (status !== 0) {
      const said = mozillaDetail(output);
      const more = said ? `Mozilla 的原话："${said}"` : undefined;
      const diagnosis = diagnoseSignFailure(output, version);
      if (diagnosis) fail(`web-ext sign 没有成功：${diagnosis}这一版的 Chrome 包和未签名的 .xpi 已经照常发布。`, more);
      fail(
        `web-ext sign 没有成功（退出码 ${status}），原因见上面的输出。常见情况：` +
          `① 等签名超时——Mozilla 签完后到 ${AMO_DEVELOPER_HUB} 找到 TubeMuse 的 ${version} 版下载签好的文件，手动上传到这一版的 Release，或者等下一次合并出的新版本；` +
          '② 这个版本号已经提交过（同一版本号在 Mozilla 那边只能提交一次，例如重新运行了这一步）——同样去开发者中心下载；' +
          '③ 校验没通过——按输出里列的问题改，下一版会重新提交；④ 凭据不对——检查 AMO_JWT_ISSUER / AMO_JWT_SECRET；' +
          // 2026-12-02 真的碰到过（v0.1.0.80）：上传被拒（403 Forbidden），不是代码的问题，只有账号的主人能处理
          `⑤ 输出里写着 "Please read and accept our Firefox Add-on Distribution Agreement"——Mozilla 要求（重新）接受分发协议：用拿这组凭据的那个账号登录 ${AMO_API_KEY_PAGE} 接受协议，` +
          '再重新运行这一步（这个版本号还没被 Mozilla 收下，可以重交），或者等下一次合并出的新版本。' +
          '这一版的 Chrome 包和未签名的 .xpi 已经照常发布。',
        more,
      );
    }
    const files = existsSync(artifacts) ? readdirSync(artifacts).filter((f) => f.endsWith('.xpi')) : [];
    if (files.length !== 1) fail(`web-ext 说签好了，但下载目录里有 ${files.length} 个 .xpi（应该正好 1 个）`);
    const signedPath = join(artifacts, /** @type {string} */ (files[0]));
    let check;
    try {
      check = verifySignedXpi(readFileSync(signedPath), readFileSync(unsignedPath), { version, id: FIREFOX_ADDON_ID });
    } catch (e) {
      fail(`签好的文件没通过核对：${/** @type {Error} */ (e).message}`);
    }
    const out = join(root, 'release', `tubemuse-${version}-firefox-signed.xpi`);
    copyFileSync(signedPath, out);
    console.log(`✔ Mozilla 已签名：release/tubemuse-${version}-firefox-signed.xpi（签名文件：${check.signatureFiles.join(', ')}；其余文件与未签名的 .xpi 逐个相同）`);
    summary(`Firefox 版已由 Mozilla 签名：\`tubemuse-${version}-firefox-signed.xpi\`（可在 Firefox 正式版 / Beta 里永久安装）`);
  } finally {
    rmSync(work, { recursive: true, force: true });
    for (const f of webExtState) rmSync(f, { force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main().catch((e) => fail(`签名脚本出错：${e instanceof Error ? e.message : String(e)}`));
}
