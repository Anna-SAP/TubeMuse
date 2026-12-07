// 换声的本机伴随服务（companion/，Python）自己的测试：协议校验、来源把关（只认扩展、拒绝网页、防 DNS 重绑定）、
// 模型载入中 / 载入失败时怎么回、日志里没有声音和声纹。只用 Python 标准库和一个假引擎，不需要装 torch 和模型，
// 只连本机回环地址上的临时端口。放进 npm test 是为了 CI 上也跑；这台机器上没有 Python 3.10+ 时跳过并明说。
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));

function findPython(): string[] | undefined {
  for (const cmd of [['python3'], ['python'], ['py', '-3']]) {
    const r = spawnSync(cmd[0]!, [...cmd.slice(1), '-c', 'import sys; print(sys.version_info >= (3, 10))'], { encoding: 'utf8', timeout: 20_000 });
    if (r.status === 0 && r.stdout.trim() === 'True') return cmd;
  }
  return undefined;
}

const python = findPython();

describe('换声伴随服务（Python）', () => {
  it.skipIf(!python)('companion/tests 全部通过（这台机器上没有 Python 3.10+ 时跳过；装了再跑 npm run test:companion）', () => {
    const [cmd, ...pre] = python!;
    const r = spawnSync(cmd!, [...pre, '-m', 'unittest', 'discover', '-s', 'companion/tests', '-t', 'companion'], { cwd: root, encoding: 'utf8', timeout: 120_000, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
    expect(`${r.stdout}\n${r.stderr}`).toMatch(/\nOK\s*$/);
    expect(r.status).toBe(0);
  }, 130_000);
});
