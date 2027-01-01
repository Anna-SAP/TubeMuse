// @ts-check
// 模拟 Google Drive 的应用数据文件夹（跨浏览器同步，DECISIONS §146）：几个账号各有各的文件，令牌认人。
// 只实现扩展用到的几个请求；/e2e/drive?… 由测试脚本调，浏览器不会访问。
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
export const YT_SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';

/** 令牌 → 账号。默认账号沿用原来的假令牌，别的测试不受影响 @type {Record<string, { id: string; email: string; token: string }>} */
export const GOOGLE_ACCOUNTS = {
  anna: { id: 'perm-anna', email: 'anna@example.com', token: 'e2e-fake-token' },
  other: { id: 'perm-other', email: 'other@example.com', token: 'e2e-other-token' },
};
/** 下一次在授权窗口里选哪个账号；Drive API 有没有启用 */
export const driveMode = { account: 'anna', api: 'on' };
/** @type {Map<string, Map<string, { id: string; name: string; text: string; rev: number }>>} */
const folders = new Map(Object.values(GOOGLE_ACCOUNTS).map((a) => [a.token, new Map()]));
let n = 0;

/** @param {string} account */
export const driveFiles = (account) => [...(folders.get(GOOGLE_ACCOUNTS[account]?.token ?? '')?.values() ?? [])];
/** 另一个浏览器传上来的一份 @param {string} account @param {string} name @param {unknown} content */
export function putDriveFile(account, name, content) {
  const id = `drive-${++n}`;
  folders.get(GOOGLE_ACCOUNTS[account]?.token ?? '')?.set(id, { id, name, text: JSON.stringify(content), rev: 1 });
}

/**
 * @param {string} method @param {URL} url @param {import('node:http').IncomingHttpHeaders} headers @param {string} body
 * @returns {{ status: number; json?: unknown; text?: string } | undefined}
 */
export function driveMock(method, url, headers, body) {
  const p = url.pathname;
  if (!p.startsWith('/drive/v3/') && !p.startsWith('/upload/drive/v3/')) return undefined;
  const files = folders.get(String(headers.authorization ?? '').replace('Bearer ', ''));
  if (!files) return { status: 401, json: { error: { code: 401, message: 'Invalid Credentials', errors: [{ reason: 'authError' }] } } };
  if (driveMode.api === 'off') return { status: 403, json: { error: { code: 403, message: 'Google Drive API has not been used in project 123 before or it is disabled.', errors: [{ reason: 'accessNotConfigured' }] } } };
  const meta = (/** @type {{ id: string; name: string; rev: number }} */ f) => ({ id: f.id, name: f.name, modifiedTime: `2026-12-26T00:00:${String(f.rev).padStart(2, '0')}.000Z` });
  if (p === '/drive/v3/about') {
    const a = Object.values(GOOGLE_ACCOUNTS).find((x) => folders.get(x.token) === files);
    // 真的接口不带 fields 会报错
    return url.searchParams.get('fields') ? { status: 200, json: { user: { permissionId: a?.id, emailAddress: a?.email, displayName: a?.email } } } : { status: 400, json: {} };
  }
  if (p === '/drive/v3/files' && method === 'GET') return url.searchParams.get('spaces') === 'appDataFolder' ? { status: 200, json: { files: [...files.values()].map(meta) } } : { status: 403, json: {} };
  const old = files.get(p.split('/').at(-1) ?? '');
  if (p.startsWith('/drive/v3/files/') && method === 'GET') return old ? { status: 200, text: old.text } : { status: 404, json: {} };
  if (p.startsWith('/drive/v3/files/') && method === 'DELETE') {
    if (!old) return { status: 404, json: {} };
    files.delete(old.id);
    return { status: 200, text: '' };
  }
  if (p === '/upload/drive/v3/files' && method === 'POST') {
    const cut = /boundary=(.+)$/.exec(String(headers['content-type']))?.[1];
    const [head = '{}', text = ''] = body
      .split(`--${cut}`)
      .slice(1, 3)
      .map((x) => x.slice(x.indexOf('\r\n\r\n') + 4, -2));
    const m = JSON.parse(head);
    if (m.parents?.[0] !== 'appDataFolder') return { status: 403, json: {} };
    const f = { id: `drive-${++n}`, name: String(m.name), text, rev: 1 };
    files.set(f.id, f);
    return { status: 200, json: meta(f) };
  }
  if (p.startsWith('/upload/drive/v3/files/') && method === 'PATCH') {
    if (!old) return { status: 404, json: {} };
    old.text = body;
    old.rev++;
    return { status: 200, json: meta(old) };
  }
  return { status: 400, json: {} };
}
