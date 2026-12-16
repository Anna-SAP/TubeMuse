// 当日日期（用户 2026-12-07 要求，见 DECISIONS §102）的纯逻辑：公历某一天 → 农历月日、干支纪年、生肖、节气，以及拼成侧边栏顶部那一行字。
// 农历和节气靠查表（core/lunar-table.ts，来自香港天文台的对照表），不用浏览器的 Intl 农历（各版本算出来不一样，有的把 2027 年春节算错一天）。
// 这里不碰时钟：今天是哪一天由调用方给（ui/sidepanel/today.tsx 按本机时区取），所以怎么算都能测。

import { LUNAR_FIRST_YEAR, LUNAR_LAST_YEAR, LUNAR_YEARS, TERM_BASE_DAYS, TERM_DAYS } from './lunar-table';

/** 公历的一天（月从 1 起） */
export interface CivilDay {
  y: number;
  m: number;
  d: number;
}

export interface LunarDay {
  /** 农历年（按正月初一换年），写成它大部分落在的那个公历年：2026 = 丙午年 */
  year: number;
  /** 1–12；闰月和它前面那个月同号 */
  month: number;
  leap: boolean;
  /** 1–30 */
  day: number;
}

/** 某个节气落在公历哪一天 */
export interface TermDay extends CivilDay {
  name: string;
}

export interface TermInfo {
  /** 今天正好是节气日时，它的名字 */
  today?: string;
  /** 今天之后最近的一个节气；daysAway ≥ 1 */
  next?: TermDay & { daysAway: number };
}

export interface CalendarDay {
  civil: CivilDay;
  /** 表的范围（1901 年春节 – 2100 年底）之外没有 */
  lunar?: LunarDay;
  term: TermInfo;
}

const DAY_MS = 86_400_000;
const STEMS = '甲乙丙丁戊己庚辛壬癸';
const BRANCHES = '子丑寅卯辰巳午未申酉戌亥';
const ZODIAC = '鼠牛虎兔龙蛇马羊猴鸡狗猪';
const MONTH_NAMES = ['正月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '冬月', '腊月'];
const DAY_TENS = ['初', '十', '廿', '三'];
const DIGITS = '一二三四五六七八九十';
/** 一年里的顺序：1 月的小寒、大寒 … 12 月的大雪、冬至（第 i 个在 i ÷ 2 + 1 月） */
export const SOLAR_TERMS: readonly string[] = ['小寒', '大寒', '立春', '雨水', '惊蛰', '春分', '清明', '谷雨', '立夏', '小满', '芒种', '夏至', '小暑', '大暑', '立秋', '处暑', '白露', '秋分', '寒露', '霜降', '立冬', '小雪', '大雪', '冬至'];

/** 日序号，只用来算两天之间差几天：都按 UTC 零点算，不受时区和夏令时影响 */
const dayNumber = (c: CivilDay): number => Math.round(Date.UTC(c.y, c.m - 1, c.d) / DAY_MS);

const fromDayNumber = (n: number): CivilDay => {
  const t = new Date(n * DAY_MS);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
};

/** 是不是一个真实存在的公历日期（2 月 30 日之类不算） */
export function isCivilDay(c: CivilDay): boolean {
  if (![c.y, c.m, c.d].every(Number.isInteger) || c.y < 1 || c.y > 9999) return false;
  const back = fromDayNumber(dayNumber(c));
  return back.y === c.y && back.m === c.m && back.d === c.d;
}

interface LunarYearRow {
  /** 正月初一是公历这一年的第几天（0 起） */
  offset: number;
  /** 闰几月，0 = 没有 */
  leap: number;
  /** 各月天数，按这一年里的先后（有闰月时 13 个） */
  lengths: number[];
}

function lunarYearRow(year: number): LunarYearRow | undefined {
  if (year < LUNAR_FIRST_YEAR || year > LUNAR_LAST_YEAR) return undefined;
  const at = (year - LUNAR_FIRST_YEAR) * 5;
  const v = parseInt(LUNAR_YEARS.slice(at, at + 5), 36);
  const leap = (v >> 13) & 15;
  const lengths = Array.from({ length: leap ? 13 : 12 }, (_, i) => ((v >> i) & 1 ? 30 : 29));
  return { offset: v >> 17, leap, lengths };
}

/** 公历某一天是农历哪一天；表的范围之外（1901 年春节之前、2100 年之后）返回 undefined */
export function lunarOf(c: CivilDay): LunarDay | undefined {
  // 表到 2100 年 12 月 31 日为止：农历 2100 年的腊月延到 2101 年，那一段表里没有
  if (!isCivilDay(c) || c.y > LUNAR_LAST_YEAR) return undefined;
  const n = dayNumber(c);
  // 春节之前的那一段属于上一个农历年
  for (const year of [c.y, c.y - 1]) {
    const row = lunarYearRow(year);
    if (!row) continue;
    let rest = n - dayNumber({ y: year, m: 1, d: 1 }) - row.offset;
    if (rest < 0) continue;
    for (let i = 0; i < row.lengths.length; i++) {
      const len = row.lengths[i]!;
      if (rest < len) {
        // 有闰月时，第 leap 个之后的那个（下标 leap）是闰月，再往后的月号都要减 1
        const leap = row.leap > 0 && i === row.leap;
        const month = row.leap > 0 && i >= row.leap ? i : i + 1;
        return { year, month, leap, day: rest + 1 };
      }
      rest -= len;
    }
    return undefined;
  }
  return undefined;
}

/** 公历某一年的 24 个节气日（小寒 … 冬至）；表的范围之外返回 undefined */
export function solarTermsOf(year: number): TermDay[] | undefined {
  if (year < LUNAR_FIRST_YEAR || year > LUNAR_LAST_YEAR) return undefined;
  const at = (year - LUNAR_FIRST_YEAR) * 10;
  const half = (s: string) => parseInt(s, 36).toString(4).padStart(12, '0');
  const digits = half(TERM_DAYS.slice(at, at + 5)) + half(TERM_DAYS.slice(at + 5, at + 10));
  return SOLAR_TERMS.map((name, i) => ({ name, y: year, m: (i >> 1) + 1, d: TERM_BASE_DAYS[i]! + Number(digits[i]) }));
}

/** 今天是不是节气日、下一个节气是哪天 */
export function termInfoOf(c: CivilDay): TermInfo {
  if (!isCivilDay(c)) return {};
  const n = dayNumber(c);
  const all = [...(solarTermsOf(c.y) ?? []), ...(solarTermsOf(c.y + 1) ?? [])];
  const today = all.find((t) => dayNumber(t) === n);
  const next = all.find((t) => dayNumber(t) > n);
  return { ...(today ? { today: today.name } : {}), ...(next ? { next: { ...next, daysAway: dayNumber(next) - n } } : {}) };
}

export function calendarDay(c: CivilDay): CalendarDay {
  const lunar = lunarOf(c);
  return { civil: c, ...(lunar ? { lunar } : {}), term: termInfoOf(c) };
}

/** 「十月」「闰六月」「冬月」「腊月」 */
export const lunarMonthName = (l: Pick<LunarDay, 'month' | 'leap'>): string => `${l.leap ? '闰' : ''}${MONTH_NAMES[l.month - 1] ?? ''}`;

/** 「初一」「初十」「十五」「二十」「廿九」「三十」 */
export function lunarDayName(day: number): string {
  if (day === 10) return '初十';
  if (day === 20) return '二十';
  if (day === 30) return '三十';
  return `${DAY_TENS[Math.floor(day / 10)] ?? ''}${DIGITS[(day % 10) - 1] ?? ''}`;
}

/** 干支纪年：按农历年（正月初一换年，和生肖一致；不按立春） */
export const ganzhiOf = (lunarYear: number): string => `${STEMS[(((lunarYear - 4) % 10) + 10) % 10]}${BRANCHES[(((lunarYear - 4) % 12) + 12) % 12]}`;

export const zodiacOf = (lunarYear: number): string => ZODIAC[(((lunarYear - 4) % 12) + 12) % 12]!;

/**
 * 节气那一段怎么写：当天是节气日 →「今日大雪」；不是 → 离下一个节气还有几天（「明日冬至」「15天后冬至」）。
 * 表的范围之外什么都不写。
 */
export function termText(term: TermInfo): string {
  if (term.today) return `今日${term.today}`;
  if (!term.next) return '';
  return term.next.daysAway === 1 ? `明日${term.next.name}` : `${term.next.daysAway}天后${term.next.name}`;
}

/** 表的范围之外：如实说农历查不到，不拿别的算法凑一个 */
export const LUNAR_OUT_OF_RANGE = `农历超出数据范围（${LUNAR_FIRST_YEAR}–${LUNAR_LAST_YEAR} 年）`;

/** 顶部那一行分成几段（公历、农历月日、干支年、生肖年、节气），界面上用间隔号连起来 */
export function dateParts(day: CalendarDay): string[] {
  const civil = `${day.civil.y}年${day.civil.m}月${day.civil.d}日`;
  if (!day.lunar) return [civil, LUNAR_OUT_OF_RANGE];
  const term = termText(day.term);
  return [civil, `农历${lunarMonthName(day.lunar)}${lunarDayName(day.lunar.day)}`, `${ganzhiOf(day.lunar.year)}年`, `${zodiacOf(day.lunar.year)}年`, ...(term ? [term] : [])];
}

export const DATE_SEPARATOR = ' · ';

/** 「2026年12月7日 · 农历十月廿九 · 丙午年 · 马年 · 今日大雪」 */
export const dateLine = (day: CalendarDay): string => dateParts(day).join(DATE_SEPARATOR);

/** 鼠标停在那一行上时的补充说明：节气日期写全 */
export function dateHint(day: CalendarDay): string {
  const next = day.term.next;
  const parts = [day.term.today ? `今天是节气日：${day.term.today}` : '', next ? `下一个节气：${next.name}（${next.y === day.civil.y ? '' : `${next.y}年`}${next.m}月${next.d}日）` : '', '干支年、生肖年按农历新年（正月初一）换年'];
  return parts.filter(Boolean).join('；');
}

/** 从这一天的 0 点起，到下一个 0 点还有多少毫秒（给"过了零点换日期"的定时器用）；now 是本机时间 */
export function msUntilNextDay(now: Date): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return Math.max(0, next.getTime() - now.getTime());
}

/** 本机时区的今天 */
export const civilDayOf = (now: Date): CivilDay => ({ y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate() });

export const sameCivilDay = (a: CivilDay, b: CivilDay): boolean => a.y === b.y && a.m === b.m && a.d === b.d;

/** 这一天写成 YYYY-MM-DD（和 core/time.ts 的 dayKey 同一种写法）：拿来和列表里显示的日期比是不是今天 */
export const civilDayKey = (c: CivilDay): string => `${c.y}-${String(c.m).padStart(2, '0')}-${String(c.d).padStart(2, '0')}`;
