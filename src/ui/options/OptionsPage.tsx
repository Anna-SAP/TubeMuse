// 设置页的外框：把置顶的节挪到最上面（DECISIONS §154）。挪的是同一节，不是另画一份：里面填到一半的字、正在跑的同步、打开着的面板都还在。
// 各节照旧在 main.tsx 里按编号写；带 id 的就是一节，标题栏、提示条没有 id，一直在最前面。
// 置顶单独存一个键，不放进 settings：点图钉只重画各节的标题，不会让整页跟着重画一遍。

import { createContext, Fragment, isValidElement, type ComponentChild, type ComponentChildren } from 'preact';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { orderSections, setOptionPin } from '../../core/option-pins';
import { stores } from '../../services/repo';
import { appCtx } from '../shared/app';
import { PinIcon } from '../shared/components';

interface Pins {
  pins: readonly string[];
  /** follow：视线跟着这一节走（键盘按的），不然停在原处 */
  setPin: (id: string, on: boolean, follow: boolean) => Promise<void>;
}
const PinsContext = createContext<Pins>({ pins: [], setPin: async () => undefined });

const idOf = (c: ComponentChild): string | undefined => (isValidElement(c) ? (c.props as { id?: string }).id : undefined);

/**
 * 挪之前记下眼前的样子，返回"挪完照着摆回去"。浏览器挪一块内容时会丢掉它里面的光标和各个小框滚到哪儿，整页也会跟着跳。
 * 视线停在原处：这一节原来的地方由它下面那一节接上（它是最后一节时，上面那一节不动）。
 */
function keepView(root: HTMLElement, section: Element, follow: boolean): () => void {
  const focused = document.activeElement;
  const scrolled = [...root.querySelectorAll('*')].filter((el) => el.scrollTop || el.scrollLeft).map((el) => ({ el, top: el.scrollTop, left: el.scrollLeft }));
  const top = (el: Element) => el.getBoundingClientRect().top;
  const was = top(section);
  const next = section.nextElementSibling;
  const near = next ?? section.previousElementSibling;
  const nearWas = near && !next ? top(near) : was;
  // 浏览器自己也会为"内容变了"补滚动，补的那一下会跟着这一节跑掉：先关掉，摆好了再还给它
  root.style.setProperty('overflow-anchor', 'none');
  return () => {
    for (const { el, top: y, left } of scrolled) el.scrollTo({ top: y, left, behavior: 'instant' });
    if (focused instanceof HTMLElement && document.activeElement !== focused) focused.focus({ preventScroll: true });
    const stayed = near === (next ? section.nextElementSibling : section.previousElementSibling);
    window.scrollBy({ top: follow || stayed || !near ? top(section) - was : top(near) - nearWas, behavior: 'instant' });
    requestAnimationFrame(() => requestAnimationFrame(() => root.style.removeProperty('overflow-anchor')));
  };
}

export function OptionsPage({ children }: { children: ComponentChildren }) {
  const [pins, setPins] = useState<string[]>();
  const root = useRef<HTMLDivElement>(null);
  const restore = useRef<() => void>();
  // 只在打开时读一次。别的设置页里改了置顶，这一页不跟着挪（你可能正填到一半），刷新、或在这一页点一次图钉就一致；清空全部数据时回到默认
  useEffect(() => {
    const load = () => void stores.optionPins.read(appCtx().kv).then(setPins);
    load();
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      const mine = changes[stores.optionPins.key];
      if (area === 'local' && (mine ? mine.newValue === undefined : Object.keys(changes).length === 0)) load();
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, []);
  useLayoutEffect(() => {
    restore.current?.();
    restore.current = undefined;
  }, [pins]);
  if (!pins) return null;

  const setPin: Pins['setPin'] = async (id, on, follow) => {
    const { kv, locker } = appCtx();
    const next = await stores.optionPins.update(kv, locker, (p) => setOptionPin(p, id, on));
    const section = document.getElementById(id);
    if (root.current && section) restore.current = keepView(root.current, section, follow);
    setPins(next);
  };
  const all: ComponentChild[] = Array.isArray(children) ? children : [children];
  return (
    <PinsContext.Provider value={{ pins, setPin }}>
      <div class="options" ref={root}>
        {all.filter((c) => !idOf(c))}
        {orderSections(all.filter(idOf), idOf, pins).map((c) => (
          <Fragment key={idOf(c)}>{c}</Fragment>
        ))}
      </div>
    </PinsContext.Provider>
  );
}

/** 设置页的一节。id 是锚点，也是置顶时认它的依据：改 id 等于换了一节，存着的置顶就认不出来了 */
export function Section({ title, children, id }: { title: string; children: ComponentChildren; id: string }) {
  const { pins, setPin } = useContext(PinsContext);
  const [problem, setProblem] = useState<string>();
  const on = pins.includes(id);
  return (
    <section class="panel" id={id}>
      <div class="section-head">
        <h2>{title}</h2>
        <button
          type="button"
          class={`icon-btn pin-btn${on ? ' on' : ''}`}
          aria-pressed={on}
          aria-label={`置顶「${title}」`}
          title={on ? '已置顶。点一下取消，放回原来的位置' : '置顶：移到页面最上面'}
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
      </div>
      {children}
    </section>
  );
}
