// 本地存储抽象：生产用 chrome.storage.local（unlimitedStorage），测试用内存实现。
// 跨上下文（侧边栏 / 设置页 / service worker）的读改写用 Web Locks 串行化——它们同属扩展 origin。

export interface KV {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  /** 几个键一次写完（浏览器一次调用一起落盘）：中途被打断时不会只写了一半 */
  setAll(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
  getAll(): Promise<Record<string, unknown>>;
  /** 有哪些键，不读内容 */
  keys(): Promise<string[]>;
  clear(): Promise<void>;
}

/** 浏览器的同步存储（chrome.storage.sync）：一次写很多项只算一次写入（官方限每分钟 120 次、每小时 1800 次） */
export interface SyncArea {
  getAll(): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string[]): Promise<void>;
}

export interface Locker {
  withLock<T>(name: string, fn: () => Promise<T>): Promise<T>;
  /** 现在没人占着才做，返回做了没有；占着就不等 */
  tryLock(name: string, fn: () => Promise<void>): Promise<boolean>;
}

export function chromeKV(area: chrome.storage.StorageArea = chrome.storage.local): KV {
  return {
    async get<T>(key: string) {
      const r = await area.get(key);
      return r[key] as T | undefined;
    },
    async set(key, value) {
      await area.set({ [key]: value });
    },
    async setAll(items) {
      await area.set(items);
    },
    async remove(key) {
      await area.remove(key);
    },
    async getAll() {
      return (await area.get(null)) as Record<string, unknown>;
    },
    async keys() {
      // getKeys 从 Chrome 130、Firefox 143 起才有；更旧的 Chrome 只好整个读一遍
      const a = area as unknown as { getKeys?: () => Promise<string[]> };
      return a.getKeys ? a.getKeys() : Object.keys(await area.get(null));
    },
    async clear() {
      await area.clear();
    },
  };
}

export function chromeSyncArea(area: chrome.storage.StorageArea = chrome.storage.sync): SyncArea {
  return {
    getAll: async () => (await area.get(null)) as Record<string, unknown>,
    set: (items) => area.set(items),
    remove: (keys) => area.remove(keys),
  };
}

export function webLocker(): Locker {
  return {
    withLock: (name, fn) => navigator.locks.request(`tubemuse:${name}`, fn),
    tryLock: (name, fn) => navigator.locks.request(`tubemuse:${name}`, { ifAvailable: true }, async (lock) => (lock ? (await fn(), true) : false)),
  };
}

export function memoryKV(initial: Record<string, unknown> = {}): KV & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>(Object.entries(structuredClone(initial)));
  return {
    data,
    async get<T>(key: string) {
      const v = data.get(key);
      return v === undefined ? undefined : (structuredClone(v) as T);
    },
    async set(key, value) {
      data.set(key, structuredClone(value));
    },
    async setAll(items) {
      for (const [key, value] of Object.entries(items)) data.set(key, structuredClone(value));
    },
    async remove(key) {
      data.delete(key);
    },
    async getAll() {
      return structuredClone(Object.fromEntries(data));
    },
    async keys() {
      return [...data.keys()];
    },
    async clear() {
      data.clear();
    },
  };
}

export function memoryLocker(): Locker {
  const tails = new Map<string, Promise<unknown>>();
  const held = new Map<string, number>();
  const locker: Locker = {
    withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
      held.set(name, (held.get(name) ?? 0) + 1);
      const prev = tails.get(name) ?? Promise.resolve();
      const run = prev.then(fn, fn).finally(() => held.set(name, held.get(name)! - 1));
      tails.set(
        name,
        run.catch(() => undefined),
      );
      return run;
    },
    tryLock: async (name, fn) => (held.get(name) ? false : locker.withLock(name, async () => (await fn(), true))),
  };
  return locker;
}
