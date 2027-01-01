// 单测用的 Google Drive：几个账号各有自己的应用数据文件夹，令牌认人。只实现同步用到的几个请求。

import { ENDPOINTS } from '../../src/config/endpoints';

interface Stored {
  id: string;
  name: string;
  text: string;
  rev: number;
}

export class FakeDrive {
  /** 账号 → 它的应用数据文件夹 */
  readonly folders: Record<string, Map<string, Stored>> = {};
  /** 令牌 → 账号；不在里面的回 401 */
  readonly tokens: Record<string, string> = {};
  /** 收到的请求："令牌 方法 路径" */
  readonly log: string[] = [];
  offline = false;
  /** 下一次请求照常处理、但回话丢了 / 直接回这个错 */
  loseNextWrite = false;
  fail?: { status: number; body: unknown } | undefined;
  private n = 0;

  folder(account: string): Map<string, Stored> {
    return (this.folders[account] ??= new Map());
  }

  readonly http = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    if (this.offline) throw new TypeError('Failed to fetch');
    const token = new Headers(init.headers).get('Authorization')?.replace('Bearer ', '') ?? '';
    this.log.push(`${token} ${method} ${url.pathname}`);
    const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status });
    if (this.fail) return json(this.fail.status, this.fail.body);
    const account = this.tokens[token];
    if (!account) return json(401, { error: { code: 401, errors: [{ reason: 'authError' }] } });
    const files = this.folder(account);
    const meta = (f: Stored): object => ({ id: f.id, name: f.name, modifiedTime: `r${f.rev}` });
    const api = new URL(ENDPOINTS.drive).pathname;
    const upload = new URL(ENDPOINTS.driveUpload).pathname;
    if (url.pathname === `${api}/about`) return json(200, { user: { permissionId: account, emailAddress: `${account}@example.com`, displayName: account } });
    if (url.pathname === `${api}/files` && method === 'GET') {
      if (url.searchParams.get('spaces') !== 'appDataFolder') return json(403, { error: { errors: [{ reason: 'insufficientPermissions' }] } });
      // 分页：一次只给两个
      const from = Number(url.searchParams.get('pageToken') ?? 0);
      const all = [...files.values()];
      return json(200, { files: all.slice(from, from + 2).map(meta), ...(from + 2 < all.length ? { nextPageToken: String(from + 2) } : {}) });
    }
    if (url.pathname.startsWith(`${api}/files/`)) {
      const f = files.get(url.pathname.slice(`${api}/files/`.length));
      if (f && method === 'DELETE') {
        files.delete(f.id);
        return new Response(null, { status: 204 });
      }
      return f ? new Response(f.text) : json(404, {});
    }
    let saved: Stored | undefined;
    if (url.pathname === `${upload}/files` && method === 'POST') {
      const cut = /boundary=(.+)$/.exec(new Headers(init.headers).get('Content-Type') ?? '')![1]!;
      const [head, body] = String(init.body)
        .split(`--${cut}`)
        .slice(1, 3)
        .map((p) => p.slice(p.indexOf('\r\n\r\n') + 4, -2));
      const m = JSON.parse(head!) as { name: string; parents: string[] };
      if (m.parents[0] !== 'appDataFolder') return json(403, {});
      saved = { id: `file${++this.n}`, name: m.name, text: body!, rev: 1 };
    } else if (url.pathname.startsWith(`${upload}/files/`) && method === 'PATCH') {
      const f = files.get(url.pathname.slice(`${upload}/files/`.length));
      if (!f) return json(404, {});
      saved = { ...f, text: String(init.body), rev: f.rev + 1 };
    }
    if (!saved) return json(400, {});
    files.set(saved.id, saved);
    if (this.loseNextWrite) {
      this.loseNextWrite = false;
      throw new TypeError('Failed to fetch');
    }
    return json(200, meta(saved));
  }) as typeof fetch;
}
