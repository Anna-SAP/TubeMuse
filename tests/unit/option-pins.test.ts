// 设置页的置顶（DECISIONS §154、§155）：默认两节、先后、取消回原处、每节只出现一次；存在本机、进导出、不进跨浏览器同步。
import { describe, expect, it } from 'vitest';
import { orderSections, sanitizeOptionPins, setOptionPin } from '../../src/core/option-pins';
import { CLOUD_COLLECTIONS } from '../../src/core/cloud-records';
import { isExported, stores } from '../../src/services/repo';
import { memoryKV } from '../../src/services/storage';

const PAGE = ['llm', 'x', 'data', 'xcontext', 'cloud', 'egress'];
const order = (pins: readonly string[]): string[] => orderSections(PAGE, (id) => id, pins);

describe('从上到下怎么排', () => {
  it('置顶的在最前、按置顶的先后，其余照原来的先后', () => {
    expect(order(['cloud', 'x'])).toEqual(['cloud', 'x', 'llm', 'data', 'xcontext', 'egress']);
    expect(order(['x', 'cloud'])).toEqual(['x', 'cloud', 'llm', 'data', 'xcontext', 'egress']);
    expect(order([])).toEqual(PAGE);
  });
  it('怎么置顶、取消，每一节都恰好出现一次；取消一节，它回到原来的位置，别的置顶先后不变', () => {
    let pins = ['cloud', 'xcontext'];
    for (const [id, on] of [['egress', true], ['x', true], ['cloud', false], ['llm', true], ['cloud', true], ['egress', false]] as const) {
      pins = setOptionPin(pins, id, on);
      expect([...order(pins)].sort()).toEqual([...PAGE].sort());
    }
    expect(pins).toEqual(['xcontext', 'x', 'llm', 'cloud']);
    expect(order(['x'])).toEqual(['x', 'llm', 'data', 'xcontext', 'cloud', 'egress']);
    expect(order(setOptionPin(['x'], 'x', false))).toEqual(PAGE);
  });
  it('存着的有这一页没有的、有重复的：跳过、只算一次', () => {
    expect(order(['gone', 'data', 'data'])).toEqual(['data', 'llm', 'x', 'xcontext', 'cloud', 'egress']);
  });
});

describe('存着的置顶', () => {
  it('从没选过：默认是跨浏览器同步和术语表', () => {
    expect(sanitizeOptionPins(undefined)).toEqual({ ids: ['cloud', 'xglossary'] });
    expect(sanitizeOptionPins({ cloud: true })).toEqual({ ids: ['cloud', 'xglossary'] });
  });
  it('0.1.0.138 存的（直接是数组）：代替术语表置顶的第 25 节换成术语表自己，别的照旧；之后再置顶第 25 节就是第 25 节', () => {
    expect(sanitizeOptionPins(['cloud', 'xcontext', 'x'])).toEqual({ ids: ['cloud', 'xglossary', 'x'] });
    expect(sanitizeOptionPins(['x'])).toEqual({ ids: ['x'] });
    expect(sanitizeOptionPins([])).toEqual({ ids: [] });
    expect(sanitizeOptionPins({ ids: ['xcontext', 'xglossary'] })).toEqual({ ids: ['xcontext', 'xglossary'] });
  });
  it('全取消了就是空的，不把默认的补回来', async () => {
    const kv = memoryKV();
    for (const id of (await stores.optionPins.read(kv)).ids) await stores.optionPins.write(kv, { ids: setOptionPin((await stores.optionPins.read(kv)).ids, id, false) });
    expect(await stores.optionPins.read(kv)).toEqual({ ids: [] });
  });
  it('重复置顶同一节不改先后；坏的值去掉', () => {
    expect(setOptionPin(['a', 'b'], 'a', true)).toEqual(['a', 'b']);
    expect(sanitizeOptionPins({ ids: ['x', 3, '', null, 'x', 'llm'] })).toEqual({ ids: ['x', 'llm'] });
  });
  it('和别的本机设置一样进导出；不在跨浏览器同步的清单里', () => {
    expect(isExported(stores.optionPins.key)).toBe(true);
    expect(CLOUD_COLLECTIONS.flatMap((c) => [...c.keys] as string[])).not.toContain(stores.optionPins.key);
  });
});
