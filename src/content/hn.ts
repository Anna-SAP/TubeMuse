// Hacker News 的列表脚本（2026-12-30 新增，见 DECISIONS §157）。
// 和邮件脚本（content/email.ts）一样，只回答侧边栏「文章」页的一个问题："这一页有哪些条目"。脚本自己不观察页面、不定时、不主动做任何事：
// 侧边栏没开「文章」页时，它一个字也不读。
// 红线：不发任何网络请求（不向 HN 要东西、不用 HN 的接口、不打开条目的链接）、不往页面写任何东西、不点击（不投票、不隐藏、不翻页）、
// 不碰 Cookie 与本地存储、不用扩展存储；读的只有条目列表上写着的标题、链接、来源、点数、作者、时间和评论数，不读你的用户名，构建时检查。

import { EMAIL_MSG } from '../core/email';
import { hnArticle, hnPage, type HnRow, type HnTabState } from '../core/hn';
import type { EmailArticle } from '../core/email';

/** HN 的元素：改版时改这里（读不到时侧边栏会说明，不静默） */
const SEL = {
  row: 'tr.athing[id]',
  /** 标题的链接。后两个是 2022 年以前的写法，留着兜底 */
  title: '.titleline > a, a.titlelink, a.storylink',
  site: '.sitestr',
  points: '.score',
  author: '.hnuser',
  age: '.age',
} as const;

const text = (el: Element | null | undefined): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

/** 一条是两行表格：标题一行，点数、作者、时间、评论数在下一行 */
function readRow(tr: Element): HnRow | undefined {
  const a = tr.querySelector<HTMLAnchorElement>(SEL.title);
  if (!a) return undefined;
  const sub = tr.nextElementSibling;
  const age = sub?.querySelector(SEL.age);
  const comments = [...(sub?.querySelectorAll('a') ?? [])].map(text).findLast((t) => /^(?:[\d,]+ comments?|discuss)$/i.test(t));
  return {
    id: tr.id,
    title: text(a),
    href: a.href,
    site: text(tr.querySelector(SEL.site)),
    points: text(sub?.querySelector(SEL.points)),
    author: text(sub?.querySelector(SEL.author)),
    age: text(age),
    ageTitle: age?.getAttribute('title') ?? '',
    ...(comments ? { comments } : {}),
  };
}

function readState(): HnTabState {
  const articles: EmailArticle[] = [];
  for (const tr of document.querySelectorAll(SEL.row)) {
    const row = readRow(tr);
    const article = row && hnArticle(row);
    if (article) articles.push(article);
  }
  const page = hnPage(location.pathname, location.search, articles.length);
  return { page: 'hn', ...page, articles: page.kind === 'list' ? articles : [] };
}

chrome.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse: (s: HnTabState) => void) => {
  if ((msg as { type?: string } | undefined)?.type !== EMAIL_MSG.getState) return false;
  sendResponse(readState());
  return false;
});
