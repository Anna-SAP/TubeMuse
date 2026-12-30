// Suno「下载 Style」（2026-12-31 新增，用户要求，见 DECISIONS §160）：把当前 Suno 歌曲页上"Styles"那一栏的全文存成"歌名 Style.txt"。纯逻辑，侧边栏用。
// 页面脚本只在侧边栏要的时候读一次这个歌曲页主区的歌名和 Styles 栏（不读右边详情栏里的）；Styles 栏在页面上截断着时，先替用户点一下
// Styles 自己末尾的"… More"展开（只点这一个，不点歌词的）。这里把它当不可信输入校验：不像一段 Style 的、没展开全的一概不存，给出说给用户听的原因。
// 内容是 Style 原文：词序、逗号、大小写不动，不做歌词那样的整理。不涉及音频；不存本机、不发给大模型、不联网。

import { SUNO } from '../config/defaults';
import { safeFileTitle } from './clips';
import { cleanText } from './collection';
import { isSunoId, shortSunoId } from './suno';

/** 读不到完整 Style 的原因（页面脚本报来的） */
export type SunoStyleProblem =
  /** 设置里关掉了 Suno 功能 */
  | 'disabled'
  /** 当前标签页不是一首歌自己的页面（/song/<ID>） */
  | 'not-song-page'
  /** 页面还在变（站内刚换了歌、Styles 正在展开）：隔一会儿读的两遍不一样，或读到一半换了歌 */
  | 'loading'
  /** Styles 栏截断着，又认不出它自己末尾那个"… More"按钮（Suno 改版了）：没有点 */
  | 'collapsed'
  /** 替用户点了 Styles 末尾的"… More"，等了一会儿还是没展开 */
  | 'expand-failed'
  /** 页面上没有 Styles 那一栏（或还没加载出来） */
  | 'no-styles'
  /** 有 Styles 那一栏，却认不出里面的正文（Suno 改版了） */
  | 'unrecognized';

const PROBLEMS: readonly SunoStyleProblem[] = ['disabled', 'not-song-page', 'loading', 'collapsed', 'expand-failed', 'no-styles', 'unrecognized'];

/** 页面脚本交来的（不可信） */
export interface SunoStyleRaw {
  /** 歌曲页网址里的歌曲 ID */
  id?: string;
  /** 主区顶上的歌名 */
  title?: string;
  /** Styles 栏的全文（"Styles"标题、复制按钮、"… More"、"Less"的字不在里面）。读不全时没有这一项：半截的不交出来 */
  text?: string;
  /** 这一次是先替用户点了"… More"展开再读的 */
  expanded?: boolean;
  problem?: SunoStyleProblem;
}

export type SunoStyleResult = { ok: true; id: string; title: string; style: string; chars: number; fileName: string; expanded: boolean } | {
      ok: false;
      message: string;
      /** 页面脚本说话时那一页是哪首（读到一半换了歌时是新的那首：侧边栏换到新的那首之后，这句话还留着） */
      id?: string;
    };

/**
 * 文件里的样子：原文，末尾一个换行。只去掉看不见的东西（控制字符、零宽字符、首尾空白），换行统一成 \n，不换行空格变普通空格；
 * 词序、逗号、分号、大小写、连字符都不动，也不做歌词的段落标记整理。没有字时 ''
 */
export function cleanSunoStyle(raw: string): string {
  const text = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u00a0\u2007\u202f]/g, ' ')
    .replace(/[\u200b\u2060\ufeff]/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim();
  return text ? `${text}\n` : '';
}

/** 末尾还带着"… More"：展开按钮换了写法、混进了正文，读到的是截断的 */
const TRUNCATED = /(…|\.{3})\s*(show\s+)?(more|更多|展开(全部|全文)?)$/i;
/** 整段只是页面上的字，不是 Style */
const UI_ONLY = /^(styles?|copy|copy styles?( to clipboard)?|(show\s+)?(more|less)|loading|更多|收起|复制|加载中)?[\s.…]*$/i;
/** 单独占一行的歌词段落标记：读成歌词了 */
const LYRIC_MARKER = /^\[(intro|verse|pre-?chorus|chorus|post-?chorus|hook|refrain|bridge|outro|interlude|end|fade out)\b[^[\]\n]{0,80}\]$/i;

/** 读到的长得不像一段 Style 时，说出哪里不像；像的返回 undefined */
function notStyle(style: string): string | undefined {
  const text = style.trim();
  if (text.length > SUNO.styleMaxChars) return `超过 ${SUNO.styleMaxChars.toLocaleString('zh-CN')} 个字`;
  if (UI_ONLY.test(text) || !/[\p{L}\p{N}]/u.test(text)) return '里面没有描述曲风的文字';
  if (text.split('\n').some((l) => LYRIC_MARKER.test(l.trim()))) return '里面有 [Verse] 这样的歌词段落标记';
  return undefined;
}

/** 下载的文件名："歌名 Style.txt"（清洗规则和歌词的一样）；没有歌名时用歌曲 ID 的前几位 */
export function sunoStyleFileName(title: string, id: string): string {
  return `${safeFileTitle(title) || `Suno ${shortSunoId(id)}`} Style.txt`;
}

function problemMessage(problem: SunoStyleProblem): string {
  switch (problem) {
    case 'disabled':
      return 'Suno 功能已在设置里关闭（设置页"22. Suno"）。';
    case 'not-song-page':
      return '当前标签页不是一首歌自己的页面（suno.com/song/…）：打开那首歌的页面再点。';
    case 'loading':
      return '页面还在变（刚换了歌，或 Styles 正在展开）：等它停下来再点一次。没有下载。';
    case 'collapsed':
      return (
        'Styles 在页面上还没展开全，但没认出它末尾那个"… More"按钮（Suno 可能改版了），所以没有替你点：' +
        '在 Suno 页面上手动展开 Styles，再点一次下载。不存半截的 Style。'
      );
    case 'expand-failed':
      return (
        `替你点了 Styles 末尾的"… More"，但 ${SUNO.styleExpandTimeoutMs / 1000} 秒内没展开：` +
        '在 Suno 页面上看看，展开后再点一次下载。不存半截的 Style。'
      );
    case 'no-styles':
      return '这个歌曲页上没有 Styles 那一栏（这首歌没写 Style，或页面还没加载出来）：没有下载。';
    case 'unrecognized':
      return '页面上有 Styles 那一栏，但认不出里面的正文（Suno 可能改版了）：没有下载。';
  }
}

/** 页面脚本交来的回答 → 可以下载的 Style，或说给用户听的原因（"不静默"：读不全、不像的就不存，说清楚为什么） */
export function parseSunoStyleReply(raw: unknown): SunoStyleResult {
  const at = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).id : undefined;
  const id = typeof at === 'string' && isSunoId(at.toLowerCase()) ? at.toLowerCase() : undefined;
  const no = (message: string): SunoStyleResult => ({ ok: false, message, ...(id ? { id } : {}) });
  if (!raw || typeof raw !== 'object') return no('没连上 Suno 的页面：刷新一下那个标签页（更新过扩展的话也要刷新），再点一次。');
  const r = raw as Record<string, unknown>;
  const problem = PROBLEMS.find((p) => p === r.problem);
  if (problem) return no(problemMessage(problem));
  if (!id) return no(problemMessage('not-song-page'));
  const style = cleanSunoStyle(typeof r.text === 'string' ? r.text : '');
  if (!style) return no(problemMessage('unrecognized'));
  if (TRUNCATED.test(style.trim())) return no(problemMessage('collapsed'));
  const odd = notStyle(style);
  if (odd) return no(`从 Styles 那一栏读到的文字不像一段 Style（${odd}），Suno 可能改版了：没有下载。`);
  const title = cleanText(r.title, SUNO.titleMaxChars);
  return { ok: true, id, title, style, chars: [...style.trim()].length, fileName: sunoStyleFileName(title, id), expanded: r.expanded === true };
}
