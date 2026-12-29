// 设置页的外框：把置顶的节挪到最上面（DECISIONS §154），第 25 节里的术语表也能单独置顶（§155）。挪的是同一节，不是另画一份：里面填到一半的字、正在跑的同步、打开着的面板都还在。
// 各节照旧在 main.tsx 里按编号写；带 id 的就是一节，标题栏、提示条没有 id，一直在最前面。
// 置顶单独存一个键，不放进 settings：点图钉只重画各节的标题，不会让整页跟着重画一遍。

import { createContext, Fragment, isValidElement, render, type ComponentChild, type ComponentChildren } from 'preact';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { OPTION_PINS } from '../../config/defaults';
import { orderSections, setOptionPin } from '../../core/option-pins';
import { stores } from '../../services/repo';
import { appCtx } from '../shared/app';
import { PinIcon } from '../shared/components';
import { XGlossary } from './XGlossary';

interface Pins {
  pins: readonly string[];
  /** follow：视线跟着这一节走（键盘按的），不然停在原处 */
  setPin: (id: string, on: boolean, follow: boolean) => Promise<void>;
}
const PinsContext = createContext<Pins>({ pins: [], setPin: async () => undefined });

const idOf = (c: ComponentChild): string | undefined => (isValidElement(c) ? (c.props as { id?: string }).id : undefined);

/**
 * 术语表画在它自己的一块里，不跟着哪一节走：平时放在第 25 节里（GlossaryHome），单独置顶时搬到最上面自己的那一节（DECISIONS §155）。
 * 只有这一块，搬的是它本身，所以打到一半的字、排法、滚到哪儿都还在。
 */
const glossary = document.createElement('div');
glossary.className = 'xglossary';

/**
 * 挪之前记下眼前的样子，返回"挪完照着摆回去"。浏览器挪一块内容时会丢掉它里面的光标和各个小框滚到哪儿，整页也会跟着跳。
 * 视线停在原处：这一节原来的地方由它下面那一节接上（它是最后一节时，上面那一节不动）；从第 25 节里搬走的术语表，它留下的那一行不动。
 */
function keepView(root: HTMLElement, moving: HTMLElement, follow: boolean): () => void {
  const focused = document.activeElement;
  const scrolled = [...root.querySelectorAll('*')].filter((el) => el.scrollTop || el.scrollLeft).map((el) => ({ el, top: el.scrollTop, left: el.scrollLeft }));
  const top = (el: Element) => el.getBoundingClientRect().top;
  /** 占着地方的那一节：单独置顶的术语表外面还有一层 */
  const box = moving.parentElement?.parentElement === root ? moving.parentElement : moving;
  const home = box.parentElement === root ? undefined : box.parentElement;
  const next = box.nextElementSibling;
  const near = home ?? next ?? box.previousElementSibling;
  const nearWas = home || next || !near ? top(box) : top(near);
  const was = top(moving);
  // 浏览器自己也会为"内容变了"补滚动，补的那一下会跟着这一节跑掉：先关掉，摆好了再还给它
  root.style.setProperty('overflow-anchor', 'none');
  return () => {
    for (const { el, top: y, left } of scrolled) el.scrollTo({ top: y, left, behavior: 'instant' });
    if (focused instanceof HTMLElement && document.activeElement !== focused) focused.focus({ preventScroll: true });
    const stayed = !home && near === (next ? box.nextElementSibling : box.previousElementSibling);
    window.scrollBy({ top: follow || stayed || !near ? top(moving) - was : top(near) - nearWas, behavior: 'instant' });
    requestAnimationFrame(() => requestAnimationFrame(() => root.style.removeProperty('overflow-anchor')));
  };
}

export function OptionsPage({ children }: { children: ComponentChildren }) {
  const [pins, setPins] = useState<string[]>();
  const root = useRef<HTMLDivElement>(null);
  const home = useRef<HTMLElement>(null);
  const restore = useRef<() => void>();
  // 只在打开时读一次。别的设置页里改了置顶，这一页不跟着挪（你可能正填到一半），刷新、或在这一页点一次图钉就一致；清空全部数据时回到默认
  useEffect(() => {
    const load = () => void stores.optionPins.read(appCtx().kv).then((p) => setPins(p.ids));
    load();
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      const mine = changes[stores.optionPins.key];
      if (area === 'local' && (mine ? mine.newValue === undefined : Object.keys(changes).length === 0)) load();
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, []);
  useLayoutEffect(() => {
    if (!pins) return;
    // 术语表搬到它现在该在的地方：单独置顶的那一节，或者第 25 节里
    const place = pins.includes(OPTION_PINS.glossary) ? home.current : root.current?.querySelector('.xglossary-home');
    if (place && glossary.parentElement !== place) place.append(glossary);
    restore.current?.();
    restore.current = undefined;
  }, [pins]);
  if (!pins) return null;

  const setPin: Pins['setPin'] = async (id, on, follow) => {
    const { kv, locker } = appCtx();
    const next = await stores.optionPins.update(kv, locker, (p) => ({ ids: setOptionPin(p.ids, id, on) }));
    const moving = id === OPTION_PINS.glossary ? glossary : document.getElementById(id);
    if (root.current && moving) restore.current = keepView(root.current, moving, follow);
    setPins(next.ids);
  };
  const all: ComponentChild[] = Array.isArray(children) ? children : [children];
  const sections = all.filter(idOf);
  if (pins.includes(OPTION_PINS.glossary)) sections.push(<section class="panel" id={OPTION_PINS.glossary} ref={home} />);
  return (
    <PinsContext.Provider value={{ pins, setPin }}>
      <div class="options" ref={root}>
        {all.filter((c) => !idOf(c))}
        {orderSections(sections, idOf, pins).map((c) => (
          <Fragment key={idOf(c)}>{c}</Fragment>
        ))}
      </div>
    </PinsContext.Provider>
  );
}

/** 标题旁的图钉。back：取消后放回哪儿 */
function PinButton({ id, name, back, pins, setPin }: Pins & { id: string; name: string; back: string }) {
  const [problem, setProblem] = useState<string>();
  const on = pins.includes(id);
  return (
    <>
      <button
        type="button"
        class={`icon-btn pin-btn${on ? ' on' : ''}`}
        aria-pressed={on}
        aria-label={`置顶「${name}」`}
        title={on ? `已置顶。点一下取消，放回${back}` : '置顶：移到页面最上面'}
        data-testid={`pin-${id}`}
        onClick={(e) => {
          setProblem(undefined);
          // 键盘按出来的点击，次数是 0
          setPin(id, !on, e.detail === 0).catch((err: unknown) => setProblem(`没存成：${err instanceof Error ? err.message : String(err)}`));
        }}
      >
        <PinIcon on={on} />
      </button>
      {problem && (
        <span class="warn-text small" role="alert">
          {problem}
        </span>
      )}
    </>
  );
}

/** 术语表平时待的地方，在第 25 节里。这里空着，就是它单独置顶了 */
export function GlossaryHome({ to }: { to: string }) {
  const ctx = useContext(PinsContext);
  useLayoutEffect(() => render(<XGlossary to={to} pin={<PinButton id={OPTION_PINS.glossary} name="术语表" back="第 25 节里原来的位置" {...ctx} />} />, glossary));
  return <div class="xglossary-home" />;
}

/** 设置页的一节。id 是锚点，也是置顶时认它的依据：改 id 等于换了一节，存着的置顶就认不出来了 */
export function Section({ title, children, id }: { title: string; children: ComponentChildren; id: string }) {
  const ctx = useContext(PinsContext);
  return (
    <section class="panel" id={id}>
      <div class="section-head">
        <h2>{title}</h2>
        <PinButton id={id} name={title} back="原来的位置" {...ctx} />
      </div>
      {children}
    </section>
  );
}
