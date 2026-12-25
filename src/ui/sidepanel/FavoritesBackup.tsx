// 收藏的导出 / 导入（DECISIONS §99）：「小红书」「小宇宙」「Suno」「QQ」（2026-12-17 起，DECISIONS §112）页最下面一块，各页一样。
// 导出：这一页的收藏存成一个 JSON 文件，由浏览器存进下载文件夹。导入：选文件 → 先说清楚会怎样（新增几条、几条本机已有要合并、
// 跳过几条）→ 你点"确认导入"才写入，和本机已有的收藏合并去重，什么都不删。只在本机读写，不联网。

import { useRef, useState } from 'preact/hooks';
import { FAVORITES } from '../../config/defaults';
import {
  FAVORITES_PLATFORM_LABELS,
  FAVORITES_PLATFORM_TABS,
  PLATFORM_KEYS,
  describeFile,
  describeReport,
  favoritesCountText,
  favoritesTotal,
  parseFavoritesFile,
  type FavoritesImportReport,
  type FavoritesPayload,
  type FavoritesPlatform,
  type ParsedFavorites,
} from '../../core/favorites-file';
import { exportFavorites, importFavorites, previewFavoritesImport } from '../../services/favorites-service';
import { stores } from '../../services/repo';
import { appCtx, useStore } from '../shared/app';
import { Notice } from '../shared/components';
import { downloadText } from '../shared/download';

const WHAT: Record<FavoritesPlatform, string> = {
  xhs: '文件里是收藏的笔记和博主：标签、收藏时间、发布时间、链接，以及博主卡片下记下的最新笔记。',
  xyz: '文件里是「收藏」里的单集和节目（标签、收藏时间），以及「关注的节目」名单（你起的名称、各节目最近读到的几集）。',
  suno: '文件里是收藏的全部歌：歌曲 ID、标题、作者、时长、封面地址、标签、收藏时间（没有音频）。',
  qqMusic: '文件里是收藏的全部单曲：歌曲 ID、歌名、歌手、专辑、标签、收藏时间（没有音频）。',
};

type Pending = { name: string; parsed: ParsedFavorites; report: FavoritesImportReport };
type Note = { kind: 'ok' | 'warn'; title: string; lines?: string[] };

export function FavoritesBackup({ platform }: { platform: FavoritesPlatform }) {
  const ctx = appCtx();
  const keys = PLATFORM_KEYS[platform];
  // 每一页只订阅自己的那几块（hook 的个数不变，用不到的传 undefined）
  const xhs = useStore(keys.includes('xhs') ? stores.xhs : undefined);
  const xyzSaved = useStore(keys.includes('xyzSaved') ? stores.xyzSaved : undefined);
  const xyzFollows = useStore(keys.includes('xyzFollows') ? stores.xyzFollows : undefined);
  const suno = useStore(keys.includes('suno') ? stores.suno : undefined);
  const qqMusic = useStore(keys.includes('qqMusic') ? stores.qqMusic : undefined);
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Pending>();
  const [note, setNote] = useState<Note>();
  const label = FAVORITES_PLATFORM_LABELS[platform];
  const tab = FAVORITES_PLATFORM_TABS[platform];
  const data: FavoritesPayload = {
    ...(xhs ? { xhs } : {}),
    ...(xyzSaved ? { xyzSaved } : {}),
    ...(xyzFollows ? { xyzFollows } : {}),
    ...(suno ? { suno } : {}),
    ...(qqMusic ? { qqMusic } : {}),
  };
  const total = favoritesTotal(platform, data);

  const step = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setNote({ kind: 'warn', title: `没有完成：${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setBusy(false);
    }
  };

  const doExport = () =>
    step(async () => {
      setPending(undefined);
      const { file, filename, text } = await exportFavorites(ctx, platform);
      downloadText(filename, text, 'application/json;charset=utf-8');
      setNote({ kind: 'ok', title: `已导出 ${file.summary}：文件「${filename}」存在浏览器的下载文件夹里。` });
    });

  const onFile = (input: HTMLInputElement) => {
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    void step(async () => {
      setNote(undefined);
      setPending(undefined);
      if (f.size > FAVORITES.maxFileBytes) {
        setNote({ kind: 'warn', title: `「${f.name}」太大了（${Math.round(f.size / 1024 / 1024)} MB），不像 TubeMuse 导出的收藏文件，没有读。` });
        return;
      }
      const parsed = parseFavoritesFile(await f.text(), platform, ctx.now());
      if ('problem' in parsed) {
        setNote({ kind: 'warn', title: `「${f.name}」没法导入：${parsed.problem}。` });
        return;
      }
      setPending({ name: f.name, parsed, report: await previewFavoritesImport(ctx, parsed) });
    });
  };

  const confirm = () =>
    step(async () => {
      if (!pending) return;
      const report = await importFavorites(ctx, pending.parsed);
      setPending(undefined);
      setNote({ kind: 'ok', title: `已从「${pending.name}」导入：`, lines: describeReport(report, false) });
    });

  return (
    <section class="panel fav-backup" data-testid="fav-backup" data-platform={platform}>
      <h2>导出 / 导入收藏</h2>
      <p class="muted small">
        换浏览器时用（想让两个浏览器自动一致，用设置页「26. 跨浏览器同步」）。在这里导出成一个文件（存进下载文件夹），到另一个浏览器的 TubeMuse 侧边栏「{tab}」页点"导入收藏"选它，和那边已有的收藏合并去重——同一条只留一条，标签合在一起，收藏时间取最早的，什么都不删。
        {WHAT[platform]}设置页"导出全部数据"的文件也能在这里导入（只取{label}这一部分）。只在本机读写文件，不联网。
      </p>
      <div class="row wrap">
        <button class="btn small" data-testid="fav-export" disabled={busy || !total} title={total ? undefined : '还没有收藏'} onClick={() => void doExport()}>
          导出收藏（{favoritesCountText(platform, data)}）
        </button>
        <button class="btn small" data-testid="fav-import" disabled={busy} onClick={() => fileRef.current?.click()}>
          导入收藏…
        </button>
        <input type="file" accept=".json,application/json" hidden ref={fileRef} data-testid="fav-import-file" onChange={(e) => onFile(e.currentTarget)} />
      </div>
      {pending && (
        <div class="fav-preview" data-testid="fav-preview">
          <p class="small">
            「{pending.name}」：{describeFile(pending.parsed, ctx.timeZone)}导入后：
          </p>
          <ul class="small fav-lines">
            {describeReport(pending.report, true).map((l) => (
              <li>{l}</li>
            ))}
          </ul>
          <div class="row">
            <button class="btn small primary" data-testid="fav-confirm" disabled={busy} onClick={() => void confirm()}>
              确认导入
            </button>
            <button class="btn small" data-testid="fav-cancel" disabled={busy} onClick={() => setPending(undefined)}>
              取消
            </button>
          </div>
        </div>
      )}
      {note && (
        <Notice kind={note.kind} onClose={() => setNote(undefined)}>
          <span data-testid="fav-note">{note.title}</span>
          {note.lines && (
            <ul class="small fav-lines" data-testid="fav-result">
              {note.lines.map((l) => (
                <li>{l}</li>
              ))}
            </ul>
          )}
        </Notice>
      )}
    </section>
  );
}
