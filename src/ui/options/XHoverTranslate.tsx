// 设置页"25. X 上下文解读"里的「悬停翻译帖子」（2026-12-24 新增，见 DECISIONS §134）：开关、译成哪种语言、停多久才弹，和语言包。
// 语言包只从这里的按钮下载，由 Chrome 存到本机：Chrome 要求每下载一对都有一次点击，所以一个按钮只下载一对。
// 浮层里点"去设置页"会带上缺的是哪种原文（网址里 # 后面那一段），排在最前面。

import { useEffect, useRef, useState } from 'preact/hooks';
import { X_SLANG_SEEDS, X_TRANSLATE } from '../../config/defaults';
import { X_TRANSLATE_MSG, sameXLang, xLangName, xSourceCode } from '../../core/x-translate';
import { IS_FIREFOX } from '../../platform';
import { downloadLanguagePack, type LocalAvailability } from '../../services/local-translator';
import type { Settings } from '../../services/repo';
import { appCtx } from '../shared/app';
import { XGlossary } from './XGlossary';

type XContextSettings = Settings['xContext'];

/** 浮层带过来的：缺的是哪种原文（# 后面是 x-translate-settings=ja） */
const [HASH, WANTED] = location.hash.slice(1).split('=');
const FROM_TIP = HASH === X_TRANSLATE_MSG.settings;

export function XHoverTranslate({ settings, update }: { settings: XContextSettings; update: (patch: Partial<XContextSettings>) => void }) {
  const top = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (FROM_TIP) top.current?.scrollIntoView();
  }, []);
  const delays = [...new Set([...X_TRANSLATE.delayChoices, settings.translateDelayMs])].sort((a, b) => a - b);
  const off = !settings.enabled || !settings.hoverTranslate;
  return (
    <div data-testid="xtranslate">
      <h3 ref={top}>悬停翻译帖子</h3>
      <label class="inline">
        <input
          type="checkbox"
          data-testid="xtranslate-enabled"
          checked={settings.hoverTranslate}
          disabled={!settings.enabled}
          onChange={(e) => update({ hoverTranslate: e.currentTarget.checked })}
        />
        悬停翻译帖子（鼠标在一张外文帖子上停一会儿，旁边弹出正文的译文；移开就收，不改动页面）
      </label>
      <div class="grid">
        <label class="field">
          <span>译成</span>
          <select class="input" data-testid="xtranslate-to" value={settings.translateTo} disabled={off} onChange={(e) => update({ translateTo: e.currentTarget.value })}>
            {X_TRANSLATE.languages.map((l) => (
              <option value={l}>{xLangName(l, true)}</option>
            ))}
          </select>
        </label>
        <label class="field">
          <span>停多久才弹</span>
          <select class="input" data-testid="xtranslate-delay" value={String(settings.translateDelayMs)} disabled={off} onChange={(e) => update({ translateDelayMs: Number(e.currentTarget.value) })}>
            {delays.map((ms) => (
              <option value={String(ms)}>{ms / 1000} 秒</option>
            ))}
          </select>
        </label>
      </div>
      <p class="muted small" data-testid="xtranslate-note">
        在首页时间线和帖子页上工作。正文已经是{sameXLang(settings.translateTo, 'zh') ? '中文' : xLangName(settings.translateTo, true)}的帖子不弹（X 没标语言时按文字猜）。只译正文和它引用的那条帖子的正文，链接、@提及、话题标签原样留着；作者名、时间、互动数字不译。译文只在那个标签页的内存里，同一条再停上去不重译。
        翻译用的是 Chrome 自带的本机翻译：免费，译的时候不联网，帖子的文字不离开这台电脑，不发给大模型，也不发给任何翻译网站（只有你点下面说的「解释」时，那一条才会发给大模型）。
      </p>
      {appCtx().translator ? (
        !off && <Packs key={settings.translateTo} target={settings.translateTo} />
      ) : (
        <p class="warn-text small" data-testid="xtranslate-missing">
          {IS_FIREFOX ? 'Firefox 没有给扩展用的本机翻译接口（术语表也因此用不上，这里不显示）' : '这个浏览器没有自带的本机翻译（要电脑版 Chrome 138 或更新的版本）'}：停在外文帖子上时，浮层只会说明用不了。不想看到它就取消上面的勾选。
        </p>
      )}
      {!IS_FIREFOX && (
        <label class="inline">
          <input type="checkbox" data-testid="xtranslate-highlight" checked={settings.highlightTerms} disabled={off} onChange={(e) => update({ highlightTerms: e.currentTarget.checked })} />
          高亮术语（译文里按下面的术语表换上的译法加浅黄底色；没换成的不加，照旧在浮层下面写明；「存为 PNG」存下来的图也跟着这个开关）
        </label>
      )}
      {!IS_FIREFOX && (
        <>
          <label class="inline">
            <input type="checkbox" data-testid="xtranslate-slang" checked={settings.slangHint} disabled={off} onChange={(e) => update({ slangHint: e.currentTarget.checked })} />
            疑似俚语提醒（原文里有像俚语、机器多半译不准的词时，在译文下面提醒一行；译文本身不改）
          </label>
          <p class="muted small" data-testid="xtranslate-slang-note">
            看三样：原文里有没有常见英语俚语（约 {X_SLANG_SEEDS.length} 个，banger、slaps、goes hard 之类；fire、mid 这种平常有本义的词，前后文像俚语才算）；普通词是不是原样没译、或被按发音译成了生造的词；很短的帖子译得是不是离谱。宁可漏掉也不乱报，已经在术语表里的词不提醒。判定在本机，不发请求。
            每个可疑词有两个按钮：「查 UD」在新标签页打开 Urban Dictionary 的词条，网址里只有这个词；「解释」把这条帖子和页面上读得到的上下文（和「解读」同一份）发给解读用的大模型（现在是上面写着的那个），花费记在"AI $"里，受每日预算约束，浮层里写明这次花了多少。都只在你点的时候才发生。解释里的推荐译法点「存进术语表」才会存。
          </p>
        </>
      )}
      {!IS_FIREFOX && <XGlossary to={settings.translateTo} />}
    </div>
  );
}

type Row = { state: 'checking' | LocalAvailability } | { state: 'loading'; ratio: number } | { state: 'failed'; why: string };

const STATE_TEXT = { checking: '正在查…', available: '已启用', downloadable: '还没下载', downloading: '浏览器正在下载', unavailable: '这台电脑上用不了' } as const;

function Packs({ target }: { target: string }) {
  const wanted = FROM_TIP ? xSourceCode(WANTED) : undefined;
  const sources = [...new Set([...(wanted ? [wanted] : []), ...X_TRANSLATE.packSources, 'zh'])].filter((s) => !sameXLang(s, target));
  const [rows, setRows] = useState<Record<string, Row>>({});
  const set = (source: string, row: Row) => setRows((r) => ({ ...r, [source]: row }));

  const check = (source: string) =>
    void appCtx()
      .translator!.availability({ source, target })
      .then(
        (state) => set(source, { state }),
        () => set(source, { state: 'unavailable' }),
      );
  useEffect(() => sources.forEach(check), []);

  // 下载要在点击事件里直接发起（Chrome 认的是这一次点击）
  const download = (source: string) => {
    set(source, { state: 'loading', ratio: 0 });
    downloadLanguagePack({ source, target }, (ratio) => set(source, { state: 'loading', ratio }), X_TRANSLATE.downloadStallMs).then(
      () => sources.forEach(check),
      (e: unknown) => set(source, { state: 'failed', why: e instanceof Error ? e.message : String(e) }),
    );
  };

  return (
    <div data-testid="xtranslate-packs">
      <p class="small">
        <strong>语言包</strong>（每种原文第一次用之前点一下，由 Chrome 下载到本机；悬停时不会自动下载）
      </p>
      {sources.map((source, i) => {
        const row: Row = rows[source] ?? { state: 'checking' };
        const pair = `${xLangName(source)} → ${xLangName(target, true)}`;
        const can = row.state === 'downloadable' || row.state === 'downloading' || row.state === 'failed';
        return (
          <div class="row wrap" data-testid={`xtranslate-pack-${source}`} data-state={row.state}>
            <span class="small">{pair}</span>
            {can && (
              <button class={i === 0 ? 'btn' : 'btn small'} data-testid={`xtranslate-download-${source}`} onClick={() => download(source)}>
                {i === 0 ? '一键启用' : '下载'}
              </button>
            )}
            {row.state === 'loading' && <progress class="clip-progress" max={1} value={row.ratio} />}
            <span class="muted small">{row.state === 'loading' ? `正在下载 ${Math.round(row.ratio * 100)}%` : row.state === 'failed' ? `没下载成：${row.why}` : STATE_TEXT[row.state]}</span>
          </div>
        );
      })}
    </div>
  );
}
