// 设置页哪几节置顶、按什么先后排（DECISIONS §154、§155）。这里只认每一节的锚点 id，不管那一节里是什么。

import { OPTION_PINS } from '../config/defaults';

export interface OptionPins {
  /** 先置顶的在前 */
  ids: string[];
}

const idList = (list: readonly unknown[]): string[] => [...new Set(list.filter((id): id is string => typeof id === 'string' && !!id))];

/**
 * 存着的置顶。从没选过（包括从旧版升级上来）用默认的两节；存的是空的，就是你全取消了，不再补回来。
 * 直接存成数组的是 0.1.0.138：那时术语表不能单独置顶，默认拿它所在的第 25 节代替，现在换成术语表自己
 */
export function sanitizeOptionPins(stored: unknown): OptionPins {
  if (Array.isArray(stored)) return { ids: idList(stored.map((id) => (id === OPTION_PINS.glossaryHome ? OPTION_PINS.glossary : id))) };
  const ids = stored && typeof stored === 'object' ? (stored as Partial<OptionPins>).ids : undefined;
  return { ids: Array.isArray(ids) ? idList(ids) : [...OPTION_PINS.defaults] };
}

/** 置顶一节：排在已经置顶的后面，本来就置顶着的不动。取消：拿掉这一节，其余的先后不变 */
export function setOptionPin(pins: readonly string[], id: string, on: boolean): string[] {
  if (!on) return pins.filter((p) => p !== id);
  return pins.includes(id) ? [...pins] : [...pins, id];
}

/** 从上到下怎么排：置顶的在前，其余照原来的先后。每一节恰好出现一次；置顶里有这一页没有的（以后某一节改名、去掉了），跳过它 */
export function orderSections<T>(sections: readonly T[], idOf: (section: T) => string | undefined, pins: readonly string[]): T[] {
  const top = [...new Set(pins)].map((id) => sections.find((s) => idOf(s) === id)).filter((s): s is T => s !== undefined);
  return [...top, ...sections.filter((s) => !top.includes(s))];
}
