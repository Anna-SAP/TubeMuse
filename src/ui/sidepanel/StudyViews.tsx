// 学习包的四个视图（DECISIONS §164）：概览、章节、双语、词汇。没做完时也能看：做好的部分照常能点，没做好的照实写着。

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { X_GLOSSARY } from '../../config/defaults';
import { chunkGaps, firstGloss, markTerms, packTerms, sentenceAt, speakerName, stamp, type PackTerm, type StudyChunk, type StudyPack } from '../../core/study';
import { effectiveTerms, setTerm, termKey } from '../../core/x-glossary';
import { stores } from '../../services/repo';
import { updateGlossary } from '../../services/x-glossary-service';
import { appCtx, useStore } from '../shared/app';
import { Notice } from '../shared/components';

export type Seek = (t: number) => void;

function TimeButton({ t, seek, label }: { t: number; seek: Seek; label?: string }) {
  return (
    <button class="study-time" title="跳到这里" aria-label={`跳到 ${stamp(t)}`} data-testid="study-time" onClick={() => seek(t)}>
      {label ?? stamp(t)}
    </button>
  );
}

/** 点一整行就跳过去；选中文字、点里面的按钮时不跳 */
const rowSeek = (seek: Seek, t: number) => (e: MouseEvent) => {
  if ((e.target as Element).closest('button, a, input, form') || !getSelection()?.isCollapsed) return;
  seek(t);
};

/** 一段还没做好时写什么 */
function ChunkPending({ c, running }: { c: StudyChunk; running: boolean }) {
  return (
    <p class={`study-pending muted small${c.state === 'failed' ? ' failed' : ''}`} data-testid="study-pending">
      {stamp(c.t)} – {stamp(c.end)}：{running ? '正在生成…' : c.state === 'failed' ? `没做成（${c.error ?? '原因不明'}）` : '还没生成'}
    </p>
  );
}

export function Overview({ pack, seek }: { pack: StudyPack; seek: Seek }) {
  const o = pack.outline!;
  return (
    <div data-testid="study-overview">
      <section class="panel">
        <h3>内容主旨</h3>
        <p>{o.gist || '大模型没有给出主旨。'}</p>
      </section>
      {o.points.length > 0 && (
        <section class="panel">
          <h3>观点结构</h3>
          <ol class="study-points">
            {o.points.map((p) => (
              <li>
                <strong>{p.claim}</strong> <TimeButton t={p.t} seek={seek} />
                {p.support && <div class="muted">{p.support}</div>}
              </li>
            ))}
          </ol>
        </section>
      )}
      <section class="panel">
        <h3>说话人</h3>
        {o.speakers.length ? (
          <ul class="study-speakers">
            {o.speakers.map((s) => (
              <li>
                <strong>{s.name}</strong>
                {s.role && <span class="muted"> · {s.role}</span>}
              </li>
            ))}
          </ul>
        ) : (
          <p class="muted">从标题、频道和字幕里认不出是谁在说话，没有标注。</p>
        )}
        <p class="muted small">大模型从标题、频道名和字幕里推断的，不是 YouTube 提供的。</p>
      </section>
    </div>
  );
}

export function Chapters({ pack, seek, now, open, running }: { pack: StudyPack; seek: Seek; now: number | undefined; open: (chapter: number) => void; running: readonly number[] }) {
  const { chapters } = pack.outline!;
  return (
    <ol class="study-chapters" data-testid="study-chapters">
      {chapters.map((c, i) => {
        const mine = pack.chunks.flatMap((k, n) => (k.ch === i ? [{ k, n }] : []));
        const ok = mine.filter((x) => x.k.state === 'ok').length;
        const failed = mine.some((x) => x.k.state === 'failed');
        return (
          <li class={`panel study-chapter${now === i ? ' now' : ''}`} data-testid="study-chapter" onClick={rowSeek(seek, c.t)}>
            <div class="study-chapter-head">
              <span class="muted small">
                第 {i + 1} 章 / 共 {chapters.length} 章
              </span>
              <TimeButton t={c.t} seek={seek} label={`${stamp(c.t)} – ${stamp(c.end)}`} />
            </div>
            <h3 lang="en">{c.en}</h3>
            {c.zh && <div class="study-chapter-zh">{c.zh}</div>}
            {c.gist && <p>{c.gist}</p>}
            {c.ask && (
              <div class="study-ask">
                <span class="badge">复述</span> <span lang="en">{c.ask}</span>
                {c.askZh && <div class="muted small">{c.askZh}</div>}
              </div>
            )}
            {ok > 0 && (
              <button class="btn link small" onClick={() => open(i)}>
                看这一章的双语{ok < mine.length ? `（${ok}/${mine.length} 段）` : ''}
              </button>
            )}
            {ok < mine.length && <span class="muted small">{mine.some((x) => running.includes(x.n)) ? '正在做双语…' : failed ? '有一段没做成' : ok ? '' : '双语还没生成'}</span>}
          </li>
        );
      })}
    </ol>
  );
}

/** 一段的双语句子。当前句没变、内容没变时返回同一份，播放时不用把几千行重画一遍 */
function ChunkRows({ pack, index, current, zh, seek }: { pack: StudyPack; index: number; current: number | undefined; zh: boolean; seek: Seek }) {
  const c = pack.chunks[index]!;
  return useMemo(
    () => (
      <ol class="study-rows">
        {(c.sents ?? []).map((s, i) => {
          const name = speakerName(pack, s);
          const prev = i ? speakerName(pack, c.sents![i - 1]!) : undefined;
          const said = (c.terms ?? []).filter((t) => t.s === i).map((t) => t.said);
          return (
            <li class={`study-row${i === current ? ' now' : ''}`} data-testid="study-sentence" data-at={`${index}/${i}`} {...(i === current ? { 'aria-current': 'true' as const } : {})} onClick={rowSeek(seek, s.t)}>
              <TimeButton t={s.t} seek={seek} />
              <div class="study-line">
                {name && name !== prev && (
                  <span class="study-speaker" title={s.maybe ? '大模型拿不准是不是这个人' : '大模型推断的说话人'}>
                    {name}
                  </span>
                )}
                <div lang="en" class="study-en">
                  {markTerms(s.en, said).map((x) => (x.term === undefined ? x.text : <mark>{x.text}</mark>))}
                </div>
                {zh && (s.zh ? <div class="study-zh">{s.zh}</div> : <div class="study-gap small">缺译文</div>)}
              </div>
            </li>
          );
        })}
      </ol>
    ),
    [c, pack.outline, current, zh, seek],
  );
}

export function Bilingual({ pack, seek, t, videoOn, running, jump }: { pack: StudyPack; seek: Seek; t: number; videoOn: boolean; running: readonly number[]; jump: { chapter: number } | undefined }) {
  const [zh, setZh] = useState(showZh);
  const [follow, setFollow] = useState(!jump);
  const box = useRef<HTMLDivElement>(null);
  const at = videoOn ? sentenceAt(pack, t) : undefined;
  const { chapters } = pack.outline!;
  const key = at && at[1] >= 0 ? `${at[0]}/${at[1]}` : undefined;
  const show = (sel: string, block: ScrollLogicalPosition) => box.current?.querySelector(sel)?.scrollIntoView({ block, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  useEffect(() => {
    if (follow && key && getSelection()?.isCollapsed !== false) show(`[data-at="${key}"]`, 'center');
  }, [key, follow]);
  useEffect(() => {
    if (jump) show(`[data-chapter="${jump.chapter}"]`, 'start');
  }, [jump]);
  const toggleZh = () => {
    showZh = !zh;
    setZh(!zh);
  };
  const ch = at ? pack.chunks[at[0]]!.ch : undefined;
  const gaps = pack.chunks.reduce((n, c) => n + chunkGaps(c), 0);
  // 你自己滚动去看别处：先不跟随，免得被拉回来
  const release = () => follow && setFollow(false);
  return (
    <div ref={box} data-testid="study-bilingual" onWheel={release} onTouchMove={release}>
      <div class="study-bar">
        <label class="inline">
          <input type="checkbox" checked={zh} onChange={toggleZh} data-testid="study-zh" /> 中文
        </label>
        <label class="inline">
          <input type="checkbox" checked={follow} onChange={() => setFollow(!follow)} data-testid="study-follow" /> 跟随播放
        </label>
        {ch !== undefined && (
          <div class="study-nowch" data-testid="study-nowch">
            <span class="muted small">
              第 {ch + 1} 章 / 共 {chapters.length} 章
            </span>
            <span class="study-dots" aria-hidden="true">
              {chapters.map((_, i) => (
                <i class={i <= ch ? 'on' : ''} />
              ))}
            </span>
          </div>
        )}
      </div>
      {gaps > 0 && <p class="muted small">有 {gaps} 句没有译文：大模型漏译了，或者交回的英文和字幕对不上，没有采用。原文照字幕写着。</p>}
      {chapters.map((c, i) => (
        <section class="panel study-section" data-chapter={i}>
          <h3>
            <TimeButton t={c.t} seek={seek} /> <span lang="en">{c.en}</span>
            {zh && c.zh && <span class="muted"> {c.zh}</span>}
          </h3>
          {pack.chunks.map((k, n) => (k.ch !== i ? null : k.state === 'ok' ? <ChunkRows key={n} pack={pack} index={n} current={at?.[0] === n ? at[1] : undefined} zh={zh} seek={seek} /> : <ChunkPending key={n} c={k} running={running.includes(n)} />))}
        </section>
      ))}
    </div>
  );
}
/** 中文显隐：换视图、换视频都记着，关掉侧边栏才忘 */
let showZh = true;

/** 把一个词存进悬停翻译的术语表：先打开小表单，译法你看过、点了确认才存 */
function SaveTerm({ term, saved }: { term: PackTerm; saved: string | undefined }) {
  const [form, setForm] = useState<{ source: string; target: string }>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  if (!form) {
    return saved !== undefined ? (
      <span class="badge ok" data-testid="study-saved" title="悬停翻译遇到它时按这个译法译；在设置页「25. X 上下文解读」的术语表里改">
        已在术语表：{saved}
      </span>
    ) : (
      <button class="btn link small" data-testid="study-save" onClick={() => setForm({ source: term.term, target: firstGloss(term.gloss) })}>
        存进术语表…
      </button>
    );
  }
  const save = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    const r = await updateGlossary(appCtx(), (s, now) => setTerm(s, { ...form, to: X_GLOSSARY.seedTo }, now)).catch((err: unknown) => ({ problem: err instanceof Error ? err.message : String(err) }));
    setBusy(false);
    if ('problem' in r) return setProblem(r.problem);
    setForm(undefined);
    setProblem(undefined);
  };
  return (
    <form class="study-save" data-testid="study-save-form" onSubmit={(e) => void save(e)}>
      <input class="input" aria-label="原文" value={form.source} maxLength={X_GLOSSARY.maxTermChars} onInput={(e) => setForm({ ...form, source: e.currentTarget.value })} />
      <input class="input" aria-label="译法" value={form.target} maxLength={X_GLOSSARY.maxTermChars} onInput={(e) => setForm({ ...form, target: e.currentTarget.value })} />
      <div class="row wrap">
        <button class="btn small primary" type="submit" disabled={busy} data-testid="study-save-ok">
          确认存入
        </button>
        <button class="btn small" type="button" onClick={() => (setForm(undefined), setProblem(undefined))}>
          取消
        </button>
        <span class="muted small">存进后，悬停翻译遇到它就按这个译法译。</span>
      </div>
      {problem && <Notice kind="warn">{problem}</Notice>}
    </form>
  );
}

export function Vocabulary({ pack, seek, t, videoOn, done }: { pack: StudyPack; seek: Seek; t: number; videoOn: boolean; done: boolean }) {
  const terms = useMemo(() => packTerms(pack), [pack]);
  const glossary = useStore(stores.xGlossary);
  const saved = useMemo(() => new Map(glossary ? effectiveTerms(glossary, X_GLOSSARY.seedTo).map((x) => [termKey(x.source, X_GLOSSARY.seedTo), x.target]) : []), [glossary]);
  const heard = videoOn ? terms.filter((x) => x.t <= t + 0.05).length : 0;
  const at = videoOn ? sentenceAt(pack, t) : undefined;
  return (
    <div data-testid="study-vocab">
      <p class="study-count muted small">
        <span>
          {videoOn ? '播放到这里出现了 ' : '共 '}
          <strong data-testid="study-heard">{videoOn ? `${heard} / ${terms.length}` : terms.length}</strong> 个{done ? '' : '（还在增加）'}
        </span>
        <span>音标、词性和等级由大模型给出，等级是估计</span>
      </p>
      {terms.length === 0 && <p class="muted">还没有收集到词汇。</p>}
      <ul class="study-terms">
        {terms.map((x) => {
          const now = at?.[0] === x.chunk && at[1] === x.s;
          return (
            <li key={`${x.chunk}/${x.term}`} class={`panel study-term${now ? ' now' : ''}`} data-testid="study-term" onClick={rowSeek(seek, x.t)}>
              <div class="study-term-head">
                <strong lang="en">{x.term}</strong>
                {x.ipa && <span class="muted">/{x.ipa}/</span>}
                {x.pos && <span class="muted small">{x.pos}</span>}
                {x.level && (
                  <span class="badge" title="CEFR 等级，大模型估计的">
                    约 {x.level}
                  </span>
                )}
                <TimeButton t={x.t} seek={seek} />
              </div>
              <div class="study-gloss">{x.gloss}</div>
              <div class="study-quote small" lang="en">
                {markTerms(x.sent.en, [x.said]).map((m) => (m.term === undefined ? m.text : <mark>{m.text}</mark>))}
              </div>
              <SaveTerm term={x} saved={saved.get(termKey(x.term, X_GLOSSARY.seedTo))} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}
