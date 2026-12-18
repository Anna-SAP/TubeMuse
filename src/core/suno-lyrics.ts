// Suno「下载歌词」（2026-12-18 新增，用户要求，见 DECISIONS §113）：把当前 Suno 歌曲页上的歌词存成"歌名 lyrics.txt"。纯逻辑，侧边栏用。
// 页面脚本只在侧边栏要的时候读一次这个歌曲页主区的歌名和歌词（不读右边详情栏里别的歌），原样交来；歌词在页面上折叠着、详情栏里
// 也没有这一首的全文时，先替用户点一下歌词栏末尾的"… More"展开（只点这一个，2026-12-18 用户同意的）。
// 这里把它当不可信输入校验、整理成每句一行、段落标记独占一行、段落之间空一行的纯文本，并给出文件名和说给用户听的原因。
// 只取歌词文字，不涉及音频；不存本机、不发给大模型、不联网。

import { SUNO } from '../config/defaults';
import { safeFileTitle } from './clips';
import { cleanText } from './collection';
import { isSunoId, shortSunoId } from './suno';

/** 读不到完整歌词的原因（页面脚本报来的） */
export type SunoLyricsProblem =
  /** 设置里关掉了 Suno 功能 */
  | 'disabled'
  /** 当前标签页不是一首歌自己的页面（/song/<ID>） */
  | 'not-song-page'
  /** 页面还在变（站内刚换了歌、歌词正在展开）：隔一会儿读的两遍不一样 */
  | 'loading'
  /** 歌词在页面上折叠着、详情栏里也没有这一首，又认不出歌词末尾那个"… More"按钮（Suno 改版了）：没有点 */
  | 'collapsed'
  /** 替用户点了歌词末尾的"… More"，等了一会儿还是没展开 */
  | 'expand-failed'
  /** 页面上没有歌词那一栏（纯音乐，或还没加载出来） */
  | 'no-lyrics'
  /** 有歌词那一栏，却认不出里面的正文（Suno 改版了） */
  | 'unrecognized';

const PROBLEMS: readonly SunoLyricsProblem[] = ['disabled', 'not-song-page', 'loading', 'collapsed', 'expand-failed', 'no-lyrics', 'unrecognized'];

/** 页面脚本交来的（不可信） */
export interface SunoLyricsRaw {
  /** 歌曲页网址里的歌曲 ID */
  id?: string;
  /** 主区顶上的歌名 */
  title?: string;
  /** 歌词原文（保留换行；"… More"、"Less"、复制按钮上的字不在里面）。折叠着时是露出来的那几行，只用来数行数 */
  text?: string;
  /** 从哪读的：页面主区的歌词栏，还是右边的歌曲详情栏（显示的是同一首时） */
  source?: 'page' | 'details';
  /** 这一次是先替用户点了"… More"展开、再从主区读的 */
  expanded?: boolean;
  problem?: SunoLyricsProblem;
}

export type SunoLyricsResult =
  | { ok: true; id: string; title: string; lyrics: string; lines: number; fileName: string; source: 'page' | 'details'; expanded: boolean }
  | { ok: false; message: string };

/** 段落标记：一整行都是 [Intro]、[Chorus]、[Verse 1] 这样方括号括起来的 */
const MARKER = /^\[[^[\]\n]{1,80}\]$/;
/** 行首的段落标记后面紧跟着歌词（"[Chorus] You said…"）：拆成两行 */
const LEADING_MARKER = /^(\[[^[\]\n]{1,80}\])\s*(\S.*)$/;

/**
 * 整理成文件里的样子：每句歌词一行；段落标记独占一行；段落之间空一行（多个空行并成一个，标记前没空行的补上一个）；
 * 每行去掉首尾空白，整段去掉首尾空行，末尾一个换行。歌词本身的文字（弯引号、标点、大小写）原样不动。没有歌词时 ''
 */
export function formatSunoLyrics(raw: string): string {
  const lines = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u00a0\u2007\u202f]/g, ' ')
    .replace(/[\u200b\u2060\ufeff]/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\t/g, ' ')
    .split('\n')
    .flatMap((line) => {
      // 同一行里拆出来的几段：第一段照常；后面的紧跟着它（"[Chorus][Male]" 拆成上下两行，中间不空行）
      const out: { text: string; joined: boolean }[] = [];
      let rest = line.trim();
      for (let m = LEADING_MARKER.exec(rest); m; m = LEADING_MARKER.exec(rest)) {
        out.push({ text: m[1]!, joined: out.length > 0 });
        rest = m[2]!.trim();
      }
      out.push({ text: rest, joined: out.length > 0 });
      return out;
    });
  const out: string[] = [];
  for (const { text, joined } of lines) {
    const prevBlank = out.length === 0 || out[out.length - 1] === '';
    if (!text) {
      if (!prevBlank) out.push('');
      continue;
    }
    if (MARKER.test(text) && !prevBlank && !joined) out.push('');
    out.push(text);
  }
  while (out[out.length - 1] === '') out.pop();
  return out.length ? `${out.join('\n')}\n` : '';
}

/** 下载的文件名："歌名 lyrics.txt"（去掉文件名里不允许的字符）；没有歌名时用歌曲 ID 的前几位 */
export function sunoLyricsFileName(title: string, id: string): string {
  return `${safeFileTitle(title) || `Suno ${shortSunoId(id)}`} lyrics.txt`;
}

/** 有字的行有几行 */
const countLines = (text: string): number => text.split('\n').filter((l) => l.trim()).length;

function problemMessage(problem: SunoLyricsProblem, shown: number): string {
  switch (problem) {
    case 'disabled':
      return 'Suno 功能已在设置里关闭（设置页"22. Suno"）。';
    case 'not-song-page':
      return '当前标签页不是一首歌自己的页面（suno.com/song/…）：打开那首歌的页面再点。';
    case 'loading':
      return '页面还在变（刚换了歌，或歌词正在展开）：等它停下来再点一次。';
    case 'collapsed':
      return (
        `歌词在页面上还折叠着${shown ? `（只露出前 ${shown} 行）` : ''}，但没认出歌词末尾那个"… More"按钮（Suno 可能改版了），所以没有替你点：` +
        '在 Suno 页面上手动展开全文，再点一次下载。不存半截的歌词。'
      );
    case 'expand-failed':
      return (
        `替你点了歌词末尾的"… More"，但 ${SUNO.lyricsExpandTimeoutMs / 1000} 秒内没展开${shown ? `（还是只露出前 ${shown} 行）` : ''}：` +
        '在 Suno 页面上看看，展开后再点一次下载。不存半截的歌词。'
      );
    case 'no-lyrics':
      return '这个歌曲页上没有歌词（纯音乐，或歌词还没加载出来）。';
    case 'unrecognized':
      return '页面上有歌词那一栏，但认不出里面的歌词（Suno 可能改版了）：没有下载。';
  }
}

/** 页面脚本交来的回答 → 可以下载的歌词，或说给用户听的原因（"不静默"：读不全就不存，说清楚为什么） */
export function parseSunoLyricsReply(raw: unknown): SunoLyricsResult {
  if (!raw || typeof raw !== 'object') return { ok: false, message: '当前标签页不是 Suno 的页面（如果是，刷新一下那个页面）。' };
  const r = raw as Record<string, unknown>;
  const text = typeof r.text === 'string' ? r.text : '';
  if (text.length > SUNO.lyricsMaxChars) {
    return { ok: false, message: `读到的歌词超过 ${SUNO.lyricsMaxChars.toLocaleString('zh-CN')} 个字，不像是一首歌的歌词（Suno 可能改版了）：没有下载。` };
  }
  const lyrics = formatSunoLyrics(text);
  const problem = PROBLEMS.find((p) => p === r.problem);
  if (problem) return { ok: false, message: problemMessage(problem, countLines(lyrics)) };
  const id = typeof r.id === 'string' ? r.id.toLowerCase() : undefined;
  if (!isSunoId(id)) return { ok: false, message: problemMessage('not-song-page', 0) };
  if (!lyrics) return { ok: false, message: problemMessage('no-lyrics', 0) };
  const title = cleanText(r.title, SUNO.titleMaxChars);
  const source = r.source === 'details' ? 'details' : 'page';
  return { ok: true, id, title, lyrics, lines: countLines(lyrics), fileName: sunoLyricsFileName(title, id), source, expanded: source === 'page' && r.expanded === true };
}
