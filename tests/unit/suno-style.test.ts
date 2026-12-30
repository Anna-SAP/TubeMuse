// Suno「下载 Style」（DECISIONS §160）：文件内容原样、文件名、页面脚本交来的回答的校验与说给用户听的原因。
import { describe, expect, it } from 'vitest';
import { SUNO } from '../../src/config/defaults';
import { SUNO_MSG } from '../../src/core/suno';
import { sunoLyricsFileName } from '../../src/core/suno-lyrics';
import { cleanSunoStyle, parseSunoStyleReply, sunoStyleFileName } from '../../src/core/suno-style';

const ID = '7b00a0b1-8b3d-4550-941c-010ccef22f3a';

// 用户截图里的那一首：2026-12-31 在真实页面上展开后读到的样子（末尾的换行和空格是页面结构带来的；"排除"的风格前面是 U+2011）
const STYLE =
  "Dark synthwave ballad, 92 BPM slow pulse; high, light female upper-register talk-sing, hushed and close-mic'd, with breathy harmonies; analog synths, " +
  'pulsing bassline, gated drums, glassy piano, ‑upbeat pop, ‑EDM drop';
const PAGE_TEXT = `${STYLE}\n `;

const msg = (raw: unknown): string => {
  const r = parseSunoStyleReply(raw);
  return r.ok ? '' : r.message;
};

describe('Suno Style：文件内容', () => {
  it('原文一字不改，末尾一个换行', () => {
    expect(cleanSunoStyle(PAGE_TEXT)).toBe(`${STYLE}\n`);
  });

  it('不做歌词那样的整理：方括号、连着的空格、空行都原样', () => {
    const raw = '[Genre: Pop] [Mood: calm],  UPPER lower , trailing,\n\n\nsecond line';
    expect(cleanSunoStyle(raw)).toBe(`${raw}\n`);
  });

  it('只去掉看不见的：控制字符、零宽字符、首尾空白；换行统一，不换行空格变普通空格', () => {
    expect(cleanSunoStyle('\r\n  pop,\u00a0rock\u200b\u0007\r\njazz \t')).toBe('pop, rock\njazz\n');
    expect(cleanSunoStyle(' \n\u00a0 ')).toBe('');
  });
});

describe('Suno Style：文件名', () => {
  it('"歌名 Style.txt"，清洗规则和歌词的一样；没有歌名时用歌曲 ID 前几位', () => {
    expect(sunoStyleFileName('盒子关上了', ID)).toBe('盒子关上了 Style.txt');
    expect(sunoStyleFileName('', ID)).toBe('Suno 7b00a0b1 Style.txt');
    for (const title of ['AC/DC: "Live"?', 'CON', '...', 'x'.repeat(200)]) {
      expect(sunoStyleFileName(title, ID)).toBe(sunoLyricsFileName(title, ID).replace(/ lyrics\.txt$/, ' Style.txt'));
    }
  });
});

describe('Suno Style：页面脚本交来的回答', () => {
  it('读到了：全文、字数、文件名；展开过时说一声', () => {
    expect(parseSunoStyleReply({ id: ID.toUpperCase(), title: ' 盒子\n关上了 ', text: PAGE_TEXT, expanded: true })).toEqual({
      ok: true,
      id: ID,
      title: '盒子 关上了',
      style: `${STYLE}\n`,
      chars: STYLE.length,
      fileName: '盒子 关上了 Style.txt',
      expanded: true,
    });
    const r = parseSunoStyleReply({ id: ID, title: 'x', text: 'pop', expanded: 'yes' });
    expect(r.ok && r.expanded).toBe(false);
  });

  it('读不全、读不到的各有各的说法，都不下载', () => {
    expect(msg({ id: ID, problem: 'collapsed' })).toMatch(/没认出.*"… More".*没有替你点.*手动展开.*不存半截/);
    expect(msg({ id: ID, problem: 'expand-failed' })).toMatch(new RegExp(`替你点了 Styles.*${SUNO.styleExpandTimeoutMs / 1000} 秒内没展开.*不存半截`));
    expect(msg({ id: ID, problem: 'no-styles' })).toContain('没有 Styles 那一栏');
    expect(msg({ id: ID, problem: 'unrecognized' })).toContain('认不出里面的正文');
    expect(msg({ id: ID, problem: 'loading' })).toContain('页面还在变');
    expect(msg({ problem: 'disabled' })).toContain('已在设置里关闭');
    expect(msg({ problem: 'not-song-page' })).toContain('suno.com/song/');
    expect(msg(undefined)).toContain('刷新');
    expect(msg({ id: ID, title: 'x', text: ' \n ' })).toContain('认不出里面的正文');
    expect(msg({ id: 'not-an-id', title: 'x', text: STYLE })).toContain('suno.com/song/');
  });

  it('报了原因的，就算带着文字也不下载', () => {
    expect(parseSunoStyleReply({ id: ID, title: 'x', text: STYLE, problem: 'collapsed' }).ok).toBe(false);
  });

  it('页面还在变时带上现在是哪首，侧边栏换到那首后这句话还留得住', () => {
    const r = parseSunoStyleReply({ id: ID.toUpperCase(), problem: 'loading' });
    expect(!r.ok && r.id).toBe(ID);
    expect(parseSunoStyleReply({ id: 'nope', problem: 'loading' })).not.toHaveProperty('id');
  });

  it('正文末尾还带着"… More"：是截断的，不存；词里有 more、less 的照常', () => {
    for (const tail of [' ... More', ' … more', '… Show more', '...更多']) expect(msg({ id: ID, title: 'x', text: `synthwave, ballad${tail}` })).toContain('不存半截');
    for (const style of ['less is more', 'more cowbell, more', 'synthwave, ballad...', 'styles of the 80s']) expect(parseSunoStyleReply({ id: ID, title: 'x', text: style }).ok).toBe(true);
  });

  it('不像一段 Style 的不存，说出哪里不像', () => {
    expect(msg({ id: ID, title: 'x', text: 'pop, '.repeat(SUNO.styleMaxChars / 5 + 1) })).toMatch(/不像一段 Style（超过 10,000 个字）/);
    expect(msg({ id: ID, title: 'x', text: '[Verse 1]\nRain on the glass\n[Chorus]\nCountdown' })).toMatch(/不像一段 Style.*歌词段落标记/);
    for (const text of [', , ;', 'More', 'Less', 'Styles', 'Copy styles to clipboard', 'Loading...', '…']) expect(msg({ id: ID, title: 'x', text })).toContain('不像一段 Style');
  });

  it('消息和歌词的是两条', () => {
    expect(SUNO_MSG.getStyle).not.toBe(SUNO_MSG.getLyrics);
  });
});
