// Google Drive 的应用数据文件夹（appDataFolder）：跨浏览器同步放文件的地方（DECISIONS §146）。
// 只有 TubeMuse 自己（同一个 Google Cloud 项目）看得见这个文件夹；drive.appdata 这个授权范围也读不到你 Drive 里别的文件。
// 这里只管收发和把错误说成人话，不知道文件里是什么。文档：developers.google.com/workspace/drive/api/guides/appdata

import { CLOUD_SYNC } from '../config/defaults';
import type { Endpoints } from '../config/endpoints';
import { AppError } from './errors';

export interface DriveAccount {
  /** Google 给这个账号的固定编号（换了邮箱也不变），凭它认账号 */
  id: string;
  email: string;
  name: string;
}

export interface DriveFile {
  id: string;
  name: string;
  /** 内容变了它就变：有校验和用校验和，没有就用修改时间 */
  ver: string;
}

export interface Drive {
  about(): Promise<DriveAccount>;
  list(): Promise<DriveFile[]>;
  /** 文件已经不在了返回 undefined */
  read(id: string): Promise<string | undefined>;
  create(name: string, text: string): Promise<DriveFile>;
  /** 文件已经不在了返回 undefined */
  update(id: string, text: string): Promise<DriveFile | undefined>;
  /** 删掉一个自己传的文件；已经不在了也算成 */
  remove(id: string): Promise<void>;
}

/** 界面上除了说原因，还给什么按钮 */
export type DriveFix = 'connect' | 'enable_api' | 'update' | 'storage';

export class DriveError extends AppError {
  constructor(
    kind: AppError['kind'],
    message: string,
    hint: string,
    readonly fix?: DriveFix,
    /** 令牌不被接受（401）：换一个新的再试一次 */
    readonly stale = false,
  ) {
    super(kind, message, hint);
    this.name = 'DriveError';
  }
}

const RETRY = '本机的记录都在。联网后会自动再试，也可以点"立即同步"';

/** 出错的响应 → 人话。reason 是 Google 错误里的代码，原样带上方便查 */
export function driveError(status: number, body: unknown): DriveError {
  const err = (body as { error?: { message?: unknown; status?: unknown; errors?: { reason?: unknown }[]; details?: { reason?: unknown }[] } } | undefined)?.error;
  const reasons = [...(Array.isArray(err?.errors) ? err.errors : []), ...(Array.isArray(err?.details) ? err.details : [])].map((e) => e?.reason).filter((r): r is string => typeof r === 'string');
  const has = (...names: string[]): boolean => reasons.some((r) => names.includes(r));
  const code = `${status}${reasons[0] ? ` ${reasons[0].slice(0, 60)}` : ''}`;
  if (status === 401) return new DriveError('auth', `Google 不接受现在的授权（${code}）`, '点"重新授权"', 'connect', true);
  if (has('accessNotConfigured', 'SERVICE_DISABLED')) {
    return new DriveError('cloud', `你的 Google Cloud 项目还没有启用 Google Drive API（${code}）`, '到 Google Cloud 的「API 和服务」→「库」搜 Google Drive API，点"启用"，等几分钟后点"立即同步"', 'enable_api');
  }
  if (has('insufficientPermissions', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT', 'insufficientScopes')) {
    return new DriveError('auth', `现在的授权里没有 Google Drive 应用数据这一项（${code}）`, '点"重新授权"，在 Google 的授权页把"查看和管理自己在 Google 云端硬盘中的配置数据"这一项勾上', 'connect');
  }
  if (has('storageQuotaExceeded')) return new DriveError('cloud', `你的 Google 空间满了，传不上去（${code}）`, `在 Google One 里清一些空间再点"立即同步"。${RETRY}`, 'storage');
  if (status === 429 || has('rateLimitExceeded', 'userRateLimitExceeded', 'dailyLimitExceeded')) return new DriveError('cloud', `Google Drive 暂时限流（${code}）`, RETRY);
  if (has('domainPolicy')) return new DriveError('cloud', `这个 Google 账号的管理员不允许应用使用 Drive（${code}）`, '换一个个人账号，或请管理员放行');
  if (status >= 500) return new DriveError('cloud', `Google Drive 暂时不可用（${code}）`, RETRY);
  return new DriveError('cloud', `Google Drive 没有接受这次请求（${code}）`, RETRY);
}

const FIELDS = 'id,name,md5Checksum,modifiedTime';

function toFile(raw: unknown): DriveFile | undefined {
  const f = raw as { id?: unknown; name?: unknown; md5Checksum?: unknown; modifiedTime?: unknown } | undefined;
  const ver = f?.md5Checksum ?? f?.modifiedTime;
  return typeof f?.id === 'string' && typeof f.name === 'string' && typeof ver === 'string' ? { id: f.id, name: f.name, ver } : undefined;
}

/** 一次同步从头到尾用同一个令牌：核对账号和读写用的必然是同一个账号 */
export function googleDrive(d: { http: typeof fetch; endpoints: Pick<Endpoints, 'drive' | 'driveUpload'>; token: string }): Drive {
  async function call(url: string, init: RequestInit = {}): Promise<Response> {
    let res: Response;
    try {
      res = await d.http(url, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${d.token}` }, cache: 'no-store', signal: AbortSignal.timeout(CLOUD_SYNC.requestTimeoutMs) });
    } catch {
      throw new DriveError('network', '连不上 Google Drive（断网或超时）', RETRY);
    }
    return res;
  }
  const bad = async (res: Response): Promise<DriveError> => driveError(res.status, await res.json().catch(() => undefined));
  const json = async (res: Response): Promise<unknown> => {
    if (!res.ok) throw await bad(res);
    return res.json().catch(() => {
      throw new DriveError('network', 'Google Drive 的回答没有读完整', RETRY);
    });
  };
  const written = async (res: Response): Promise<DriveFile> => {
    const file = toFile(await json(res));
    if (!file) throw new DriveError('cloud', 'Google Drive 没有说文件存好了没有', RETRY);
    return file;
  };

  return {
    async about() {
      const { user } = ((await json(await call(`${d.endpoints.drive}/about?fields=${encodeURIComponent('user(permissionId,emailAddress,displayName)')}`))) ?? {}) as { user?: { permissionId?: unknown; emailAddress?: unknown; displayName?: unknown } };
      // 认不出是哪个账号就停下：宁可不同步，不能传错人
      if (typeof user?.permissionId !== 'string' || !user.permissionId) throw new DriveError('cloud', 'Google 没有说现在是哪个账号，先不同步', RETRY);
      return { id: user.permissionId, email: String(user.emailAddress ?? '').slice(0, 200), name: String(user.displayName ?? '').slice(0, 100) };
    },
    async list() {
      const out: DriveFile[] = [];
      let page = '';
      do {
        const q = new URLSearchParams({ spaces: 'appDataFolder', pageSize: '1000', fields: `nextPageToken,files(${FIELDS})`, ...(page ? { pageToken: page } : {}) });
        const body = (await json(await call(`${d.endpoints.drive}/files?${q.toString()}`))) as { files?: unknown; nextPageToken?: unknown };
        // 名单读不出来 ≠ 云端是空的
        if (!Array.isArray(body?.files)) throw new DriveError('cloud', 'Google Drive 没有给出文件名单', RETRY);
        out.push(...body.files.map(toFile).filter((f): f is DriveFile => !!f));
        page = typeof body.nextPageToken === 'string' ? body.nextPageToken : '';
      } while (page);
      return out;
    },
    async read(id) {
      const res = await call(`${d.endpoints.drive}/files/${encodeURIComponent(id)}?alt=media`);
      if (res.status === 404) return undefined;
      if (!res.ok) throw await bad(res);
      return res.text().catch(() => {
        throw new DriveError('network', '从 Google Drive 下载到一半断了', RETRY);
      });
    },
    async create(name, text) {
      const cut = `tubemuse-${crypto.randomUUID()}`;
      const part = (body: string): string => `--${cut}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${body}\r\n`;
      return written(
        await call(`${d.endpoints.driveUpload}/files?uploadType=multipart&fields=${FIELDS}`, {
          method: 'POST',
          headers: { 'Content-Type': `multipart/related; boundary=${cut}` },
          body: `${part(JSON.stringify({ name, parents: ['appDataFolder'], mimeType: 'application/json' }))}${part(text)}--${cut}--`,
        }),
      );
    },
    async update(id, text) {
      const res = await call(`${d.endpoints.driveUpload}/files/${encodeURIComponent(id)}?uploadType=media&fields=${FIELDS}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body: text });
      return res.status === 404 ? undefined : written(res);
    },
    async remove(id) {
      const res = await call(`${d.endpoints.drive}/files/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 404) throw await bad(res);
    },
  };
}
