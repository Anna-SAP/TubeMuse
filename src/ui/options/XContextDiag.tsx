// 设置页"25. X 上下文解读"里的「检查 X 页面」（2026-12-22 新增，见 DECISIONS §120）。
// 徽章不出现时页面上是静默的（用户定的），登录后的 X 页面开发时又打不开：这里问一下开着 X 的标签页里的页面脚本，
// 它数一遍"找到几张卡片、每一步认出几张、各样结构信号出现在几张上"，这里用人话说卡在哪一步。结果只显示在这里，由你自己复制，不存、不发给任何地方。

import { useState } from 'preact/hooks';
import { X_CONTEXT_MSG, sanitizeXDiagReport, xDiagSummary, xDiagText, type XDiagReport } from '../../core/x-context';
import { IS_FIREFOX } from '../../platform';
import { Notice } from '../shared/components';

type Result = { kind: 'none' } | { kind: 'broken' } | { kind: 'report'; report: XDiagReport; tabs: number };

/** 问每个标签页：只有开着 X、里面有 TubeMuse 的页面脚本的才会应答（别的标签页没有人接这条消息） */
async function ask(): Promise<Result> {
  const tabs = await chrome.tabs.query({});
  const answers = await Promise.all(
    tabs.map(async (tab) => {
      if (tab.id === undefined) return undefined;
      try {
        const reply = (await chrome.tabs.sendMessage(tab.id, { type: X_CONTEXT_MSG.diag })) as { report?: unknown } | undefined;
        if (reply === undefined || reply === null) return undefined;
        return { report: sanitizeXDiagReport(reply.report), at: tab.lastAccessed ?? 0 };
      } catch {
        return undefined;
      }
    }),
  );
  const got = answers.filter((a) => a !== undefined);
  if (!got.length) return { kind: 'none' };
  // 开着好几个 X 的标签页时：先看在首页时间线或帖子页上的，再看最近用过的
  const best = got.filter((a) => a.report).sort((a, b) => Number(b.report!.timeline) - Number(a.report!.timeline) || b.at - a.at)[0];
  return best?.report ? { kind: 'report', report: best.report, tabs: got.length } : { kind: 'broken' };
}

const NO_ANSWER = IS_FIREFOX
  ? '没有哪个标签页里的 TubeMuse 页面脚本应答。先打开 x.com/home 或一条帖子；扩展更新或重新载入之前就开着的页面要刷新一次。刷新后还是这样，就是 Firefox 没让 TubeMuse 在 x.com 上运行：到"附加组件和主题"里打开 TubeMuse 的"权限"，允许它访问 x.com，再刷新 X 的页面。'
  : '没有哪个标签页里的 TubeMuse 页面脚本应答。先打开 x.com/home 或一条帖子；扩展更新之前就开着的页面要刷新一次。刷新后还是这样，就是浏览器没让 TubeMuse 在 x.com 上运行：到扩展管理页打开 TubeMuse 的"详情"，把"网站访问权限"设成"在所有网站上"，再刷新 X 的页面。';

export function XContextDiag() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>();
  const [copied, setCopied] = useState<'yes' | 'failed'>();

  const run = async () => {
    setBusy(true);
    setCopied(undefined);
    try {
      setResult(await ask());
    } catch {
      setResult({ kind: 'none' });
    }
    setBusy(false);
  };

  const text = result?.kind === 'report' ? xDiagText(result.report, chrome.runtime.getManifest().version) : '';
  const summary = result?.kind === 'report' ? xDiagSummary(result.report) : undefined;
  return (
    <div class="xcontext-diag">
      <p class="muted small">
        时间线或帖子页上没有徽章？X 的页面结构认不出来时，页面上是不提示的。点下面的按钮，让开着 X 的那个标签页里的脚本数一遍：找到几张帖子卡片、每一步认出了几张、徽章放上去了几个。徽章的类型和你看到的对不上时（比如回复、转发的标成了独立帖）也点它——先把标错的那几张（回复标错时连同它上面那一条）留在 X 的屏幕上。结果里只有个数和几张卡片（最多 8 张，读不出来的、结构不一样的、屏幕上看得见的优先）的结构摘要——标签、属性名、几样结构标记，和量出来的大小位置（头像、连接线、卡片外面的包装层）；帖子的文字只写字数，用户名和链接不写——只显示在这里，不保存、不发给任何地方。
      </p>
      <button class="btn small" data-testid="xcontext-diag" disabled={busy} onClick={() => void run()}>
        {busy ? '正在检查…' : '检查 X 页面'}
      </button>
      {result?.kind === 'none' && (
        <Notice kind="warn">
          <span data-testid="xcontext-diag-verdict">{NO_ANSWER}</span>
        </Notice>
      )}
      {result?.kind === 'broken' && (
        <Notice kind="warn">
          <span data-testid="xcontext-diag-verdict">X 页面里的脚本应答了，但检查的时候出错了：刷新 X 的页面后再点一次；还是这样就告诉开发者。</span>
        </Notice>
      )}
      {result?.kind === 'report' && summary && (
        <>
          <Notice kind={summary.ok ? 'ok' : 'warn'}>
            <span data-testid="xcontext-diag-verdict">
              {summary.verdict}
              {result.tabs > 1 ? `（开着 ${result.tabs} 个 X 的标签页，这里说的是${result.report.timeline ? '在首页时间线或帖子页上、最近用过的' : '最近用过的'}那一个）` : ''}
            </span>
          </Notice>
          <textarea class="input" data-testid="xcontext-diag-text" readOnly rows={10} value={text} />
          <button
            class="btn small"
            data-testid="xcontext-diag-copy"
            onClick={() =>
              void navigator.clipboard.writeText(text).then(
                () => setCopied('yes'),
                () => setCopied('failed'),
              )
            }
          >
            {copied === 'yes' ? '已复制' : '复制检查结果'}
          </button>
          {copied === 'failed' && <span class="muted small"> 没能放进剪贴板：在上面的框里全选后自己复制</span>}
        </>
      )}
    </div>
  );
}
