// 设置页"25. X 上下文解读"→「悬停翻译帖子」下面的术语表（2026-12-24 新增，见 DECISIONS §135）：加、改、删、导入导出、恢复预置。
// 只存你的改动；存本机，后台再放一份进浏览器的同步存储。每次改动都从存储里现读再写，别的页面、别的电脑刚改的不会被盖掉。
// 点列名换排法（DECISIONS §151）：只换这里显示的先后，不写存储；怎么排在 x-glossary-sort.ts。
// 格子里正在打、还没存的字，表怎么重画都留着；这时那个词在别处删掉了，那一行也先留着（DECISIONS §152）。
// 从浮层的「现有术语」过来时（网址 # 后面是 x-glossary-open，见 DECISIONS §141），打开就停在这里，光标在"原文词"格子里。

import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { X_GLOSSARY } from '../../config/defaults';
import { X_GLOSSARY_MSG, buildGlossaryFile, effectiveTerms, importGlossary, removeTerm, restoreSeeds, setTerm, termKey, touchedSeeds, type XGlossaryState, type XTerm } from '../../core/x-glossary';
import { IS_FIREFOX } from '../../platform';
import { dayKey, formatDateTime } from '../../core/time';
import { xLangName } from '../../core/x-translate';
import { stores } from '../../services/repo';
import { updateGlossary } from '../../services/x-glossary-service';
import { appCtx, useStore } from '../shared/app';
import { Notice } from '../shared/components';
import { downloadText } from '../shared/download';
import { DEFAULT_SORT, keepPlaces, nextSort, sortTerms, type XGlossarySort } from './x-glossary-sort';

/** 每条的创建、更新日期（DECISIONS §145），鼠标停上去看几点几分；没动过的预置不是你加的，不写 */
function Times({ t, timeZone }: { t: XTerm; timeZone: string }) {
  if (t.created === undefined || t.updated === undefined) return <span class="xglossary-times" data-testid="xglossary-times" />;
  return (
    <span class="xglossary-times muted small" data-testid="xglossary-times" title={`创建 ${formatDateTime(t.created, timeZone)}，更新 ${formatDateTime(t.updated, timeZone)}`}>
      <span data-testid="xglossary-created">创建 {dayKey(t.created, timeZone)}</span>
      <span data-testid="xglossary-updated">更新 {dayKey(t.updated, timeZone)}</span>
    </span>
  );
}

const ORIGIN = { seed: '预置', edited: '预置，你改过', own: '你加的' } as const;

const SORT_HEADS = {
  source: { name: '原文词', cls: 'xglossary-word', how: '', asc: '从 A 到 Z', desc: '从 Z 到 A' },
  updated: { name: '创建、更新', cls: 'xglossary-times', how: '按更新时间', asc: '从旧到新', desc: '从新到旧' },
} as const;

/** 能点的列名。▲ ▼ 只画在正按它排的那一列；读屏念的是整句：现在怎么排、点一下变成什么 */
function SortHead({ by, sort, onSort }: { by: XGlossarySort['by']; sort: XGlossarySort; onSort: (next: XGlossarySort) => void }) {
  const head = SORT_HEADS[by];
  const on = sort.by === by;
  const next = nextSort(sort, by);
  const then = head[next.desc ? 'desc' : 'asc'];
  const says = `${head.name}：${on ? `现在${head.how}${head[sort.desc ? 'desc' : 'asc']}排，点一下改成${then}` : `点一下${head.how}${then}排`}`;
  return (
    <span class={head.cls}>
      <button type="button" class={`xglossary-sort${on ? ' on' : ''}`} aria-label={says} title={says} data-testid={`xglossary-sort-${by}`} data-dir={on ? (sort.desc ? 'desc' : 'asc') : undefined} onClick={() => onSort(next)}>
        {head.name}
        <span class="xglossary-dir" aria-hidden="true">
          {on ? (sort.desc ? '▼' : '▲') : '⇅'}
        </span>
      </button>
    </span>
  );
}

/** 光标在表里某一行（格子或「删除」）上 */
const inRow = (el: EventTarget | null): boolean => el instanceof Element && !!el.closest('.xglossary-item');

type Field = 'source' | 'target';

/** 格子里和存着的不一样的字：光标还没离开，或者正在存。同时最多一格 */
interface Draft {
  to: string;
  row: number;
  field: Field;
  text: string;
  /** 这一行最后一次在表里的样子：在别处删掉了还能照着画 */
  term: XTerm;
  /** 已经拿去存了：存的那一刻看到的表。表一变就照表里的显示 */
  saving?: XGlossaryState;
}

/** 从浮层的「现有术语」过来的 */
const FROM_TIP = location.hash === `#${X_GLOSSARY_MSG.open}`;

/**
 * 把标题停在吸顶的标题栏下面。标题栏的配额条、上面各节的内容是陆续读出来的，高度会再变：你还没动手的头几秒里，变一次就重新对齐一次；
 * 你一滚、一点、一打字就不再管
 */
function landOn(title: HTMLElement): () => void {
  const top = document.querySelector<HTMLElement>('.options > .top');
  const align = () => {
    title.style.scrollMarginTop = `${(top?.offsetHeight ?? 0) + X_GLOSSARY.landGapPx}px`;
    title.scrollIntoView();
  };
  align();
  const watch = new ResizeObserver(align);
  for (const el of [top, document.body]) if (el) watch.observe(el);
  const acts = ['wheel', 'pointerdown', 'touchstart', 'keydown'] as const;
  const stop = () => {
    clearTimeout(timer);
    watch.disconnect();
    for (const a of acts) window.removeEventListener(a, stop, true);
  };
  const timer = setTimeout(stop, X_GLOSSARY.landMs);
  for (const a of acts) window.addEventListener(a, stop, { capture: true, passive: true });
  return stop;
}

/** pin：标题旁的图钉。它能单独移到页面最上面（DECISIONS §155），挪的办法在 OptionsPage.tsx */
export function XGlossary({ to, pin }: { to: string; pin?: ComponentChildren }) {
  const state = useStore(stores.xGlossary);
  const sync = useStore(stores.xGlossarySync);
  const cloud = useStore(stores.cloudSync);
  const [source, setSource] = useState('');
  const [target, setTarget] = useState('');
  const [note, setNote] = useState<{ kind: 'ok' | 'warn'; text: string }>();
  const fileRef = useRef<HTMLInputElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const sourceRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // 排法只活在这个页面里：不存，重新打开又是 A–Z
  const [sort, setSort] = useState(DEFAULT_SORT);
  /** 眼前这张表从上到下是哪几条 */
  const shown = useRef<number[]>([]);
  /** 每条术语（termKey）在表里的行号：改了原文词还是同一行，光标和正在打的字才不会丢 */
  const rowIds = useRef({ of: new Map<string, number>(), next: 1, renamed: undefined as { from: string; to: string } | undefined });
  const draft = useRef<Draft>();
  const [, settle] = useState(0);
  /** 正在存的改动有几处：存完表会自己重画，这之前不要补排——那会先把格子写回旧的字 */
  const saving = useRef(0);
  const holding = inRow(document.activeElement);
  // 光标所在的那一行没了（删了、改成了表里另一条）：这时没有"离开"可等，补排一次
  useEffect(() => {
    if (holding && !inRow(document.activeElement)) settle((n) => n + 1);
  });
  const ready = !!state;
  useEffect(() => {
    if (!FROM_TIP || !ready || !titleRef.current) return;
    sourceRef.current?.focus({ preventScroll: true });
    return landOn(titleRef.current);
  }, [ready]);
  if (!state) return null;
  const live = effectiveTerms(state, to);
  const ids = rowIds.current;
  const of = new Map<string, number>();
  for (const t of live) {
    const key = termKey(t.source, to);
    const renamed = ids.renamed?.to === key ? ids.of.get(ids.renamed.from) : undefined;
    if (renamed !== undefined) ids.renamed = undefined;
    of.set(key, ids.of.get(key) ?? renamed ?? ids.next++);
  }
  const idOf = (t: XTerm): number => of.get(termKey(t.source, to)) ?? 0;
  // 存好了，或者换成了另一种语言的表
  if (draft.current && ((draft.current.saving && draft.current.saving !== state) || draft.current.to !== to)) draft.current = undefined;
  const typing = draft.current;
  /** 正在改的词在别处删掉了：那一行先留着，等你改完存下，或者没改就离开 */
  let gone: XTerm | undefined;
  if (typing) {
    const now = live.find((t) => idOf(t) === typing.row);
    if (now) typing.term = now;
    else if (holding || typing.saving) {
      gone = typing.term;
      of.set(termKey(gone.source, to), typing.row);
    }
  }
  ids.of = of;
  const sorted = sortTerms(gone ? [...live, gone] : live, sort);
  // 光标还在表里时各行不挪地方，离开了再排
  const terms = holding ? keepPlaces(sorted, shown.current, idOf) : sorted;
  shown.current = terms.map(idOf);
  /** 格子里该写什么：正在打的字优先 */
  const cell = (t: XTerm, field: Field): string => (typing?.row === idOf(t) && typing.field === field ? typing.text : t[field]);
  const touched = touchedSeeds(state);
  const lang = xLangName(to, true);
  const { timeZone } = appCtx();

  /** 改一次；不行的话说为什么。返回成没成 */
  const change = async (fn: Parameters<typeof updateGlossary>[1], done?: string): Promise<boolean> => {
    try {
      const r = await updateGlossary(appCtx(), fn);
      setNote('problem' in r ? { kind: 'warn', text: r.problem } : done ? { kind: 'ok', text: done } : undefined);
      return !('problem' in r);
    } catch (e) {
      setNote({ kind: 'warn', text: `没存成：${e instanceof Error ? e.message : String(e)}` });
      return false;
    }
  };
  const resort = (next: XGlossarySort) => {
    shown.current = [];
    setSort(next);
    if (listRef.current) listRef.current.scrollTop = 0;
  };
  const add = async () => {
    if (await change((s, now) => setTerm(s, { source, target, to }, now), `已存「${source.trim()}」`)) {
      setSource('');
      setTarget('');
    }
  };
  const type = (t: XTerm, field: Field, text: string) => {
    draft.current = { to, row: idOf(t), field, text, term: t };
  };
  const edit = async (t: XTerm, input: HTMLInputElement, field: Field) => {
    const text = input.value;
    const mine: Draft = { to, row: idOf(t), field, text, term: t, saving: state };
    draft.current = mine;
    saving.current++;
    const ok = await change((s, now) => {
      const r = setTerm(s, { source: t.source, target: t.target, [field]: text, to, was: t.source }, now);
      if (!('problem' in r) && field === 'source') ids.renamed = { from: termKey(t.source, to), to: termKey(text, to) };
      return r;
    });
    saving.current--;
    if (ok) return;
    // 没存成：格子里恢复原来的
    if (draft.current === mine) draft.current = undefined;
    input.value = t[field];
    settle((n) => n + 1);
  };
  /** 光标离开一格。改过的这时已经拿去存了；还留着的草稿是改来改去又变回原样的，不用再留 */
  const leave = (e: FocusEvent) => {
    // 只是切到别的窗口：光标还在这一格，打到一半的字不动
    if (!inRow(e.target) || document.activeElement === e.target) return;
    const idle = !!draft.current && !draft.current.saving;
    if (idle) draft.current = undefined;
    if (idle || (!saving.current && !inRow(e.relatedTarget))) settle((n) => n + 1);
  };
  const doExport = () => {
    const ctx = appCtx();
    const { filename, text } = buildGlossaryFile(state, ctx.now(), dayKey(ctx.now(), ctx.timeZone));
    downloadText(filename, text, 'application/json;charset=utf-8');
    setNote({ kind: 'ok', text: `已导出：「${filename}」在浏览器的下载文件夹里` });
  };
  const onFile = async (input: HTMLInputElement) => {
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    if (f.size > X_GLOSSARY.maxFileBytes) return setNote({ kind: 'warn', text: `「${f.name}」太大了，不像术语表，没有读` });
    const text = await f.text();
    let says = '';
    const ok = await change((s, now) => {
      const r = importGlossary(s, text, to, now);
      if (!('problem' in r)) {
        says = [`新加 ${r.added} 条`, `改了 ${r.changed} 条`, `本来就一样 ${r.same} 条`, r.dated && `其中 ${r.dated} 条改成了更早的创建时间`, r.invalid && `${r.invalid} 条不能用、跳过了`, r.full && `表满了，${r.full} 条没收`].filter(Boolean).join('，');
      }
      return r;
    });
    if (ok) setNote({ kind: 'ok', text: `已从「${f.name}」导入：${says}` });
  };

  return (
    <div data-testid="xglossary">
      <div class="section-head">
        <h4 ref={titleRef}>
          术语表{' '}
          <span class="muted small" data-testid="xglossary-count">
            共 {terms.length} 条
          </span>
        </h4>
        {pin}
      </div>
      <p class="muted small" data-testid="xglossary-note">
        帖子里出现左边的词，译文就用右边的译法；译法填得和原文一样，就是保留原文不译。整词匹配，不分大小写，英文复数也认（填 agent，agents 也算，management 不算）；几个词叠在一起时长的优先。填 US 这样的词会连 us 一起套上，要留意。链接、@提及、话题标签里的字不碰。译完核对不过时，那一行用普通译文，浮层里会写明哪个词没换成。只用在悬停翻译上，「解读」和「作者背景」不受影响。
        {to !== X_GLOSSARY.seedTo && `预置术语是简体中文的译法，译成${lang}时不用；`}
        这里列的是译成<strong>{lang}</strong>时用的，换了第 25 节的"译成"就是另一张表。
      </p>
      <div class="row wrap">
        <input class="input" aria-label="原文词" placeholder="原文词，例如 LLM" maxLength={X_GLOSSARY.maxTermChars} data-testid="xglossary-source" ref={sourceRef} value={source} onInput={(e) => setSource(e.currentTarget.value)} />
        <input
          class="input"
          aria-label="译法"
          placeholder="译法，例如 大语言模型"
          maxLength={X_GLOSSARY.maxTermChars}
          data-testid="xglossary-target"
          value={target}
          onInput={(e) => setTarget(e.currentTarget.value)}
          onKeyDown={(e) => e.key === 'Enter' && !e.isComposing && void add()}
        />
        <button class="btn small" data-testid="xglossary-add" onClick={() => void add()}>
          添加
        </button>
      </div>
      {note && (
        <Notice kind={note.kind} onClose={() => setNote(undefined)}>
          <span data-testid="xglossary-result">{note.text}</span>
        </Notice>
      )}
      <div class="xglossary-list" data-testid="xglossary-list" ref={listRef} onFocusOut={leave}>
        {!!terms.length && (
          <div class="row xglossary-head muted small" data-testid="xglossary-head">
            <span class="xglossary-no">#</span>
            <SortHead by="source" sort={sort} onSort={resort} />
            <span class="xglossary-word">译法</span>
            <span class="xglossary-from">来源</span>
            <SortHead by="updated" sort={sort} onSort={resort} />
            <span class="xglossary-end" />
          </div>
        )}
        {terms.map((t, i) => (
          <div class="row xglossary-item" key={idOf(t)} data-testid="xglossary-row" data-origin={t === gone ? 'gone' : t.origin} data-source={t.source}>
            <span class="xglossary-no muted small" data-testid="xglossary-no">
              {i + 1}
            </span>
            <input class="input" aria-label="原文词" maxLength={X_GLOSSARY.maxTermChars} value={cell(t, 'source')} onInput={(e) => type(t, 'source', e.currentTarget.value)} onChange={(e) => void edit(t, e.currentTarget, 'source')} />
            <input class="input" aria-label={`${t.source} 的译法`} maxLength={X_GLOSSARY.maxTermChars} value={cell(t, 'target')} onInput={(e) => type(t, 'target', e.currentTarget.value)} onChange={(e) => void edit(t, e.currentTarget, 'target')} />
            {t === gone ? (
              <span class="xglossary-from small warn-text" title="这个词刚在别处删掉了。改完照样存下来；不改就离开，这一行会收走">
                别处已删
              </span>
            ) : (
              <span class="xglossary-from muted small">{ORIGIN[t.origin]}</span>
            )}
            <Times t={t} timeZone={timeZone} />
            <button class="btn small xglossary-end" aria-label={`删除 ${t.source}`} data-testid="xglossary-remove" onClick={() => void change((s, now) => ({ state: removeTerm(s, t.source, to, now) }), `已删「${t.source}」`)}>
              删除
            </button>
          </div>
        ))}
        {!terms.length && <p class="muted small">还没有术语。</p>}
      </div>
      <p class="muted small" data-testid="xglossary-dates">
        “创建”是这个词第一次进你的术语表的时间：之后改译法、改原文词、删了再加回来都不变。“更新”是最近一次修改的时间。导出、导入、同步都带着，两边不一样时创建取较早的。早先加的没存过创建时间，用当时最近一次改动的时间补上。没动过的预置术语不是你加的，不写时间。点列名“原文词”“创建、更新”可以换排法，再点一次倒过来，后一个按更新时间排；没动过的预置总在最后。只换这里显示的先后，不影响译文，重新打开又是 A–Z。
      </p>
      <div class="row wrap">
        <button class="btn small" data-testid="xglossary-export" onClick={doExport}>
          导出 JSON
        </button>
        <button class="btn small" data-testid="xglossary-import" onClick={() => fileRef.current?.click()}>
          导入 JSON…
        </button>
        <input type="file" accept=".json,application/json" hidden ref={fileRef} data-testid="xglossary-file" onChange={(e) => void onFile(e.currentTarget)} />
        <button class="btn small" data-testid="xglossary-restore" disabled={!touched} onClick={() => void change((s, now) => ({ state: restoreSeeds(s, now) }), '预置术语已恢复，你自己加的没有动')}>
          恢复预置术语{touched ? `（${touched} 条改过或删掉的）` : ''}
        </button>
      </div>
      <p class="muted small" data-testid="xglossary-sync">
        {IS_FIREFOX
          ? `存在本机。${cloud?.enabled ? '跨浏览器同步开着：登录同一个 Google 账号的浏览器（包括 Chrome、Comet）会用同一张表。' : 'Firefox 版不用浏览器自带的同步。要和 Chrome、Comet 用同一张表，开启「26. 跨浏览器同步」；或在那边点「导出 JSON」，在这里点「导入 JSON…」。'}`
          : '存在本机，另放一份在浏览器的同步存储里：别的电脑上用同一个账号登录 Chrome、开着扩展程序的同步，那边的 TubeMuse 就会收到。两台电脑改了同一个词，以改得晚的为准；删掉的不会自己回来。Firefox 收不到这一份，要和它也用同一张表，开启「26. 跨浏览器同步」。'}
        {sync?.ok === false && (
          <strong class="warn-text">
            {sync.left ? `同步存储放不下了：有 ${sync.left} 条只在这台电脑上，别的电脑收不到。删掉一些就会接着同步。` : `上次没写进同步存储（${sync.why ?? '原因不明'}），都还在本机，过一会儿会自动再试。`}
          </strong>
        )}
      </p>
    </div>
  );
}
