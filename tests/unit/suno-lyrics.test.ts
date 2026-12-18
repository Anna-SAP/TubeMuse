// Suno「下载歌词」（DECISIONS §113）：歌词整理成文件里的样子、文件名、页面脚本交来的回答的校验与说给用户听的原因。
import { describe, expect, it } from 'vitest';
import { SUNO } from '../../src/config/defaults';
import { formatSunoLyrics, parseSunoLyricsReply, sunoLyricsFileName } from '../../src/core/suno-lyrics';

const ID = '006ff4e7-b766-4e26-90cc-8fcd084537a9';

// 用户截图里的 "Paper Margins"：2026-12-18 实测，展开后的歌词栏 <p> 里是这段原文（弯引号原样），后面跟着一个空格和"Less"按钮（按钮的字页面脚本不取）
const PAGE_TEXT =
  '[Intro]\n\n[Chorus]\nYou said the road would make us different\nI said the miles would make us brave\nNow every town has your old number\n' +
  'And every turn recalls the way\nWe kept our names in paper margins\nWe made a promise we could hold\nIf all the plans we drew get scattered\n' +
  'I’ll still be there when morning calls\n\n[Verse 1]\nYour blue coat hung behind the kitchen door\nThe rent was due, the kettle wouldn’t sing\n' +
  'You wrote a list on the back of a receipt\nMilk, a lamp, and one more chance at things\n\n[Outro] ';

// 用户给的文件开头的样子
const EXPECTED =
  '[Intro]\n\n[Chorus]\nYou said the road would make us different\nI said the miles would make us brave\nNow every town has your old number\n' +
  'And every turn recalls the way\nWe kept our names in paper margins\nWe made a promise we could hold\nIf all the plans we drew get scattered\n' +
  'I’ll still be there when morning calls\n\n[Verse 1]\nYour blue coat hung behind the kitchen door\nThe rent was due, the kettle wouldn’t sing\n' +
  'You wrote a list on the back of a receipt\nMilk, a lamp, and one more chance at things\n\n[Outro]\n';

describe('Suno 歌词：整理成文件里的样子', () => {
  it('页面上的原文：每句一行、段落标记独占一行、段落之间空一行，文字（弯引号）原样，末尾一个换行', () => {
    expect(formatSunoLyrics(PAGE_TEXT)).toBe(EXPECTED);
  });

  it('右边详情栏的结构（标记是单独的标题元素，读出来标记后面多了换行）整理出来一模一样', () => {
    const details = PAGE_TEXT.replace(/\n\n\[/g, '\n\n\n[').replace(/^\[Intro\]/, '[Intro]\n');
    expect(formatSunoLyrics(details)).toBe(EXPECTED);
  });

  it('Windows 换行、不换行空格、零宽字符、制表符、控制字符、行首行尾的空白都整理掉；emoji 的连接符留着', () => {
    const raw = '\r\n  [Verse 1]\r\n\tline one\u00a0 \r\nline\u200b two\u0007\r\n👩‍💻 coder\r\n\r\n\r\n';
    expect(formatSunoLyrics(raw)).toBe('[Verse 1]\nline one\nline two\n👩‍💻 coder\n');
  });

  it('标记和歌词挤在一行时拆开；标记前没空行的补一个；多个空行并成一个；行中间的方括号不动', () => {
    const raw = '[Verse 1] First line\nsecond [softly] line\n[Chorus][Male]\nHook line\n\n\n\n[Bridge]\nlast';
    expect(formatSunoLyrics(raw)).toBe('[Verse 1]\nFirst line\nsecond [softly] line\n\n[Chorus]\n[Male]\nHook line\n\n[Bridge]\nlast\n');
  });

  it('没有歌词（全是空白）时是空的', () => {
    expect(formatSunoLyrics('')).toBe('');
    expect(formatSunoLyrics(' \n\n \u00a0\n')).toBe('');
  });
});

describe('Suno 歌词：文件名', () => {
  it('"歌名 lyrics.txt"；去掉文件名里不允许的字符；没有歌名时用歌曲 ID 前几位', () => {
    expect(sunoLyricsFileName('Paper Margins', ID)).toBe('Paper Margins lyrics.txt');
    expect(sunoLyricsFileName('往北的窗 Mandarin pop rock', ID)).toBe('往北的窗 Mandarin pop rock lyrics.txt');
    expect(sunoLyricsFileName('AC/DC: "Live"?', ID)).toBe('AC DC Live lyrics.txt');
    expect(sunoLyricsFileName('', ID)).toBe('Suno 006ff4e7 lyrics.txt');
    expect(sunoLyricsFileName('CON', ID)).toBe('_CON lyrics.txt');
  });
});

describe('Suno 歌词：页面脚本交来的回答', () => {
  it('读到了：整理好的歌词、行数、文件名、从哪读的', () => {
    const r = parseSunoLyricsReply({ id: ID.toUpperCase(), title: '  Paper\nMargins ', text: PAGE_TEXT, source: 'page' });
    expect(r).toEqual({ ok: true, id: ID, title: 'Paper Margins', lyrics: EXPECTED, lines: 16, fileName: 'Paper Margins lyrics.txt', source: 'page', expanded: false });
    const d = parseSunoLyricsReply({ id: ID, title: 'Paper Margins', text: PAGE_TEXT, source: 'details' });
    expect(d.ok && d.source).toBe('details');
    // 先替用户点了"… More"展开、再从主区读的：界面上要说一声；从详情栏读的不可能是展开出来的
    const e = parseSunoLyricsReply({ id: ID, title: 'Paper Margins', text: PAGE_TEXT, source: 'page', expanded: true });
    expect(e.ok && e.expanded).toBe(true);
    const de = parseSunoLyricsReply({ id: ID, title: 'Paper Margins', text: PAGE_TEXT, source: 'details', expanded: true });
    expect(de.ok && de.expanded).toBe(false);
    const odd = parseSunoLyricsReply({ id: ID, title: 'Paper Margins', text: PAGE_TEXT, source: 'page', expanded: 'yes' });
    expect(odd.ok && odd.expanded).toBe(false);
    const other = parseSunoLyricsReply({ id: ID, title: 'Paper Margins', text: PAGE_TEXT, source: 'elsewhere' });
    expect(other.ok && other.source).toBe('page');
  });

  const SHOWN = PAGE_TEXT.slice(0, PAGE_TEXT.indexOf('\n\n[Verse 1]'));

  it('歌词折叠着、又认不出"… More"按钮（没有点）：不下载，说清楚露出了几行、要在页面上手动展开', () => {
    const r = parseSunoLyricsReply({ id: ID, title: 'Paper Margins', text: SHOWN, problem: 'collapsed' });
    expect(r.ok).toBe(false);
    const m = r.ok ? '' : r.message;
    expect(m).toContain('只露出前 10 行');
    expect(m).toContain('没认出');
    expect(m).toContain('没有替你点');
    expect(m).toContain('手动展开');
    expect(m).toContain('不存半截');
  });

  it('替用户点了"… More"却没展开：不下载，说清楚点过了、等了几秒、还露出几行', () => {
    const r = parseSunoLyricsReply({ id: ID, title: 'Paper Margins', text: SHOWN, problem: 'expand-failed' });
    expect(r.ok).toBe(false);
    const m = r.ok ? '' : r.message;
    expect(m).toContain('替你点了');
    expect(m).toContain(`${SUNO.lyricsExpandTimeoutMs / 1000} 秒内没展开`);
    expect(m).toContain('还是只露出前 10 行');
    expect(m).toContain('不存半截');
  });

  it('别的原因都用人话说明，不下载', () => {
    const msg = (raw: unknown) => {
      const r = parseSunoLyricsReply(raw);
      return r.ok ? '' : r.message;
    };
    expect(msg(undefined)).toContain('不是 Suno 的页面');
    expect(msg(null)).toContain('刷新');
    expect(msg({ problem: 'disabled' })).toContain('已在设置里关闭');
    expect(msg({ problem: 'not-song-page' })).toContain('suno.com/song/');
    expect(msg({ id: ID, problem: 'loading' })).toContain('页面还在变');
    expect(msg({ id: ID, problem: 'no-lyrics' })).toContain('没有歌词');
    expect(msg({ id: ID, problem: 'unrecognized' })).toContain('改版');
    expect(msg({ id: ID, title: 'x', text: ' \n ' })).toContain('没有歌词');
    expect(msg({ id: 'not-an-id', title: 'x', text: PAGE_TEXT })).toContain('suno.com/song/');
    expect(msg({ id: ID, title: 'x', text: 'a'.repeat(SUNO.lyricsMaxChars + 1) })).toContain('不像是一首歌的歌词');
  });
});
