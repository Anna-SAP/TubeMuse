// 设置页"25. X 上下文解读"→「悬停翻译帖子」下面的术语表（2026-12-24 新增，见 DECISIONS §135）：加、改、删、导入导出、恢复预置。
// 只存你的改动；存本机，后台再放一份进浏览器的同步存储。每次改动都从存储里现读再写，别的页面、别的电脑刚改的不会被盖掉。

import { useRef, useState } from 'preact/hooks';
import { X_GLOSSARY } from '../../config/defaults';
import { buildGlossaryFile, effectiveTerms, importGlossary, removeTerm, restoreSeeds, setTerm, termKey, touchedSeeds, type XTerm } from '../../core/x-glossary';
import { dayKey } from '../../core/time';
import { xLangName } from '../../core/x-translate';
import { stores } from '../../services/repo';
import { updateGlossary } from '../../services/x-glossary-service';
import { appCtx, useStore } from '../shared/app';
import { Notice } from '../shared/components';
import { downloadText } from '../shared/download';

const ORIGIN = { seed: '预置', edited: '预置，你改过', own: '你加的' } as const;

export function XGlossary({ to }: { to: string }) {
  const state = useStore(stores.xGlossary);
  const sync = useStore(stores.xGlossarySync);
  const [source, setSource] = useState('');
  const [target, setTarget] = useState('');
  const [note, setNote] = useState<{ kind: 'ok' | 'warn'; text: string }>();
  const fileRef = useRef<HTMLInputElement>(null);
  if (!state) return null;
  const terms = effectiveTerms(state, to);
  const touched = touchedSeeds(state);
  const lang = xLangName(to, true);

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
  const add = async () => {
    if (await change((s, now) => setTerm(s, { source, target, to }, now), `已存「${source.trim()}」`)) {
      setSource('');
      setTarget('');
    }
  };
  const edit = async (t: XTerm, input: HTMLInputElement, field: 'source' | 'target') => {
    const ok = await change((s, now) => setTerm(s, { source: t.source, target: t.target, [field]: input.value, to, was: t.source }, now));
    // 没存成：格子里恢复原来的
    if (!ok) input.value = t[field];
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
        says = [`新加 ${r.added} 条`, `改了 ${r.changed} 条`, `本来就一样 ${r.same} 条`, r.invalid && `${r.invalid} 条不能用、跳过了`, r.full && `表满了，${r.full} 条没收`].filter(Boolean).join('，');
      }
      return r;
    });
    if (ok) setNote({ kind: 'ok', text: `已从「${f.name}」导入：${says}` });
  };

  return (
    <div data-testid="xglossary">
      <h4>术语表</h4>
      <p class="muted small" data-testid="xglossary-note">
        帖子里出现左边的词，译文就用右边的译法；译法填得和原文一样，就是保留原文不译。整词匹配，不分大小写，英文复数也认（填 agent，agents 也算，management 不算）；几个词叠在一起时长的优先。填 US 这样的词会连 us 一起套上，要留意。链接、@提及、话题标签里的字不碰。译完核对不过时，那一行用普通译文，浮层里会写明哪个词没换成。只用在悬停翻译上，「解读」和「作者背景」不受影响。
        {to !== X_GLOSSARY.seedTo && `预置术语是简体中文的译法，译成${lang}时不用；`}
        这里列的是译成<strong>{lang}</strong>时用的，换了"译成"就是另一张表。
      </p>
      <div class="row wrap">
        <input class="input" aria-label="原文词" placeholder="原文词，例如 LLM" maxLength={X_GLOSSARY.maxTermChars} data-testid="xglossary-source" value={source} onInput={(e) => setSource(e.currentTarget.value)} />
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
      <div class="xglossary-list" data-testid="xglossary-list">
        {terms.map((t) => (
          <div class="row" key={termKey(t.source, to)} data-testid="xglossary-row" data-origin={t.origin} data-source={t.source}>
            <input class="input" aria-label="原文词" maxLength={X_GLOSSARY.maxTermChars} value={t.source} onChange={(e) => void edit(t, e.currentTarget, 'source')} />
            <input class="input" aria-label={`${t.source} 的译法`} maxLength={X_GLOSSARY.maxTermChars} value={t.target} onChange={(e) => void edit(t, e.currentTarget, 'target')} />
            <span class="muted small">{ORIGIN[t.origin]}</span>
            <button class="btn small" aria-label={`删除 ${t.source}`} data-testid="xglossary-remove" onClick={() => void change((s, now) => ({ state: removeTerm(s, t.source, to, now) }), `已删「${t.source}」`)}>
              删除
            </button>
          </div>
        ))}
        {!terms.length && <p class="muted small">还没有术语。</p>}
      </div>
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
        存在本机，另放一份在浏览器的同步存储里：别的电脑上用同一个账号登录 Chrome、开着扩展程序的同步，那边的 TubeMuse 就会收到。两台电脑改了同一个词，以改得晚的为准；删掉的不会自己回来。
        {sync?.ok === false && (
          <strong class="warn-text">
            {sync.left ? `同步存储放不下了：有 ${sync.left} 条只在这台电脑上，别的电脑收不到。删掉一些就会接着同步。` : `上次没写进同步存储（${sync.why ?? '原因不明'}），都还在本机，过一会儿会自动再试。`}
          </strong>
        )}
      </p>
    </div>
  );
}
