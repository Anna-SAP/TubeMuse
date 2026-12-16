import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  calendarDay,
  civilDayKey,
  civilDayOf,
  dateHint,
  dateLine,
  dateParts,
  ganzhiOf,
  isCivilDay,
  LUNAR_OUT_OF_RANGE,
  lunarDayName,
  lunarMonthName,
  lunarOf,
  msUntilNextDay,
  sameCivilDay,
  SOLAR_TERMS,
  solarTermsOf,
  termInfoOf,
  termText,
  zodiacOf,
  type CivilDay,
} from '../../src/core/lunar';
import { dayKey } from '../../src/core/time';

const day = (y: number, m: number, d: number): CivilDay => ({ y, m, d });
const line = (y: number, m: number, d: number) => dateLine(calendarDay(day(y, m, d)));

describe('当日日期：用户给的例子', () => {
  it('2026 年 12 月 7 日 → 农历十月廿九，丙午年，马年，节气大雪', () => {
    const c = calendarDay(day(2026, 12, 7));
    expect(c.lunar).toEqual({ year: 2026, month: 10, leap: false, day: 29 });
    expect(c.term.today).toBe('大雪');
    expect(dateParts(c)).toEqual(['2026年12月7日', '农历十月廿九', '丙午年', '马年', '今日大雪']);
    expect(dateLine(c)).toBe('2026年12月7日 · 农历十月廿九 · 丙午年 · 马年 · 今日大雪');
  });

  it('不是节气日：写离下一个节气还有几天；前一天写"明日"', () => {
    expect(line(2026, 12, 8)).toBe('2026年12月8日 · 农历十月三十 · 丙午年 · 马年 · 14天后冬至');
    expect(line(2026, 12, 9)).toBe('2026年12月9日 · 农历冬月初一 · 丙午年 · 马年 · 13天后冬至');
    expect(line(2026, 12, 21)).toBe('2026年12月21日 · 农历冬月十三 · 丙午年 · 马年 · 明日冬至');
    expect(line(2026, 12, 22)).toBe('2026年12月22日 · 农历冬月十四 · 丙午年 · 马年 · 今日冬至');
    expect(dateHint(calendarDay(day(2026, 12, 8)))).toBe('下一个节气：冬至（12月22日）；干支年、生肖年按农历新年（正月初一）换年');
    expect(dateHint(calendarDay(day(2026, 12, 7)))).toContain('今天是节气日：大雪；下一个节气：冬至（12月22日）');
  });

  it('跨公历年：冬至之后的下一个节气是明年的小寒', () => {
    expect(termInfoOf(day(2026, 12, 31)).next).toEqual({ name: '小寒', y: 2027, m: 1, d: 5, daysAway: 5 });
    expect(dateHint(calendarDay(day(2026, 12, 31)))).toContain('下一个节气：小寒（2027年1月5日）');
  });
});

describe('农历：换年、闰月、月名日名', () => {
  it('干支和生肖按正月初一换年（不按公历元旦，也不按立春）', () => {
    // 2027 年春节是 2 月 6 日（立春是 2 月 4 日）
    expect(line(2027, 1, 1)).toBe('2027年1月1日 · 农历冬月廿四 · 丙午年 · 马年 · 4天后小寒');
    expect(line(2027, 2, 4)).toBe('2027年2月4日 · 农历腊月廿八 · 丙午年 · 马年 · 今日立春');
    expect(line(2027, 2, 5)).toBe('2027年2月5日 · 农历腊月廿九 · 丙午年 · 马年 · 14天后雨水');
    expect(line(2027, 2, 6)).toBe('2027年2月6日 · 农历正月初一 · 丁未年 · 羊年 · 13天后雨水');
  });

  it('春节的日期（公开资料里查得到的）', () => {
    const newYear: [number, number, number][] = [
      [2000, 2, 5], [2008, 2, 7], [2019, 2, 5], [2020, 1, 25], [2021, 2, 12], [2022, 2, 1], [2023, 1, 22], [2024, 2, 10], [2025, 1, 29],
      [2026, 2, 17], [2027, 2, 6], [2028, 1, 26], [2029, 2, 13], [2030, 2, 3], [2031, 1, 23], [2032, 2, 11], [2033, 1, 31], [2034, 2, 19], [2035, 2, 8],
    ];
    for (const [y, m, d] of newYear) expect(lunarOf(day(y, m, d)), `${y} 年春节`).toEqual({ year: y, month: 1, leap: false, day: 1 });
  });

  it('闰月：2025 年闰六月、2023 年闰二月、2033 年闰冬月', () => {
    expect(lunarOf(day(2025, 7, 24))).toEqual({ year: 2025, month: 6, leap: false, day: 30 });
    expect(lunarOf(day(2025, 7, 25))).toEqual({ year: 2025, month: 6, leap: true, day: 1 });
    expect(lunarOf(day(2025, 8, 23))).toEqual({ year: 2025, month: 7, leap: false, day: 1 });
    expect(line(2025, 7, 25)).toContain('农历闰六月初一 · 乙巳年 · 蛇年');
    expect(lunarOf(day(2023, 3, 22))).toEqual({ year: 2023, month: 2, leap: true, day: 1 });
    expect(lunarOf(day(2033, 12, 22))).toEqual({ year: 2033, month: 11, leap: true, day: 1 });
    expect(lunarMonthName({ month: 11, leap: true })).toBe('闰冬月');
  });

  it('传统节日落在该落的日子', () => {
    expect(lunarOf(day(2026, 6, 19))).toMatchObject({ month: 5, day: 5 }); // 端午
    expect(lunarOf(day(2026, 9, 25))).toMatchObject({ month: 8, day: 15 }); // 中秋
    expect(lunarOf(day(2027, 2, 20))).toMatchObject({ month: 1, day: 15 }); // 元宵
  });

  it('月名和日名', () => {
    expect([1, 2, 10, 11, 12].map((month) => lunarMonthName({ month, leap: false }))).toEqual(['正月', '二月', '十月', '冬月', '腊月']);
    expect([1, 9, 10, 11, 15, 19, 20, 21, 29, 30].map(lunarDayName)).toEqual(['初一', '初九', '初十', '十一', '十五', '十九', '二十', '廿一', '廿九', '三十']);
  });

  it('干支与生肖：60 年一轮', () => {
    expect([1984, 2024, 2025, 2026, 2027, 2044].map(ganzhiOf)).toEqual(['甲子', '甲辰', '乙巳', '丙午', '丁未', '甲子']);
    expect([2020, 2024, 2025, 2026, 2027, 2031].map(zodiacOf)).toEqual(['鼠', '龙', '蛇', '马', '羊', '猪']);
    expect(ganzhiOf(2026 + 60)).toBe(ganzhiOf(2026));
  });
});

describe('数据表：拿香港天文台对照表里的事实逐日核对（1901 年春节 – 2100 年底）', () => {
  const MONTHS = ['正月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'];
  const facts = readFileSync(join(__dirname, '..', 'fixtures', 'lunar-hko.txt'), 'utf8')
    .split('\n')
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => ({ y: Number(l.slice(0, 4)), m: Number(l.slice(4, 6)), d: Number(l.slice(6, 8)), what: l.slice(9) }));
  const key = (c: CivilDay) => c.y * 10000 + c.m * 100 + c.d;
  const monthStart = new Map<number, { month: number; leap: boolean }>();
  const termOn = new Map<number, string>();
  for (const f of facts) {
    if (f.what.endsWith('月')) {
      const leap = f.what.startsWith('闰');
      monthStart.set(key(f), { month: MONTHS.indexOf(leap ? f.what.slice(1) : f.what) + 1, leap });
    } else termOn.set(key(f), f.what);
  }

  it('夹具本身完整：200 年 × 24 个节气，2474 个农历月', () => {
    expect(termOn.size).toBe(4800);
    expect(monthStart.size).toBe(2474);
    expect([...monthStart.values()].every((v) => v.month >= 1)).toBe(true);
    expect([...termOn.values()].every((t) => SOLAR_TERMS.includes(t))).toBe(true);
  });

  it('每一天的农历年、月、闰、日都和对照表一致', () => {
    let year = 0;
    let cur: { month: number; leap: boolean } | undefined;
    let dayOfMonth = 0;
    let checked = 0;
    const wrong: string[] = [];
    for (let t = Date.UTC(1901, 0, 1); t <= Date.UTC(2100, 11, 31); t += 86_400_000) {
      const u = new Date(t);
      const c = day(u.getUTCFullYear(), u.getUTCMonth() + 1, u.getUTCDate());
      const start = monthStart.get(key(c));
      if (start) {
        cur = start;
        dayOfMonth = 1;
        if (start.month === 1 && !start.leap) year = c.y;
      } else dayOfMonth++;
      const got = lunarOf(c);
      if (!year) {
        // 1901 年春节（2 月 19 日）之前属于农历 1900 年，表里没有
        if (got) wrong.push(`${key(c)} 应在范围之外`);
        continue;
      }
      checked++;
      const want = { year, month: cur!.month, leap: cur!.leap, day: dayOfMonth };
      if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${key(c)} 得到 ${JSON.stringify(got)}，应为 ${JSON.stringify(want)}`);
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(checked).toBe(73_000);
  });

  it('每一年的 24 个节气日都和对照表一致，别的日子不是节气日', () => {
    const wrong: string[] = [];
    let termDays = 0;
    for (let t = Date.UTC(1901, 0, 1); t <= Date.UTC(2100, 11, 31); t += 86_400_000) {
      const u = new Date(t);
      const c = day(u.getUTCFullYear(), u.getUTCMonth() + 1, u.getUTCDate());
      const got = termInfoOf(c).today;
      if (got) termDays++;
      if (got !== termOn.get(key(c))) wrong.push(`${key(c)} 得到 ${got ?? '无'}，应为 ${termOn.get(key(c)) ?? '无'}`);
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(termDays).toBe(4800);
    expect(solarTermsOf(2026)!.map((x) => `${x.m}/${x.d}`)).toEqual(
      ['1/5', '1/20', '2/4', '2/18', '3/5', '3/20', '4/5', '4/20', '5/5', '5/21', '6/5', '6/21', '7/7', '7/23', '8/7', '8/23', '9/7', '9/23', '10/8', '10/23', '11/7', '11/22', '12/7', '12/22'],
    );
  });

  it('下一个节气：范围内的每一天都有（最后一个冬至之后除外），而且在 1–17 天之内', () => {
    for (let t = Date.UTC(1901, 0, 1); t <= Date.UTC(2100, 11, 21); t += 86_400_000) {
      const u = new Date(t);
      const next = termInfoOf(day(u.getUTCFullYear(), u.getUTCMonth() + 1, u.getUTCDate())).next;
      if (!next || next.daysAway < 1 || next.daysAway > 17) throw new Error(`${u.toISOString().slice(0, 10)} 的下一个节气不对：${JSON.stringify(next)}`);
    }
  });
});

describe('表的范围之外：如实说，不凑数', () => {
  it('1901 年春节之前、2100 年之后：只写公历，注明农历超出数据范围', () => {
    expect(lunarOf(day(1901, 2, 18))).toBeUndefined();
    expect(lunarOf(day(1901, 2, 19))).toEqual({ year: 1901, month: 1, leap: false, day: 1 });
    expect(lunarOf(day(2100, 12, 31))).toEqual({ year: 2100, month: 12, leap: false, day: 1 });
    expect(lunarOf(day(2101, 1, 1))).toBeUndefined();
    expect(line(2101, 1, 1)).toBe(`2101年1月1日 · ${LUNAR_OUT_OF_RANGE}`);
    expect(line(1900, 6, 1)).toBe(`1900年6月1日 · ${LUNAR_OUT_OF_RANGE}`);
    expect(LUNAR_OUT_OF_RANGE).toBe('农历超出数据范围（1901–2100 年）');
  });

  it('2100 年最后一个冬至之后没有"下一个节气"：那一段不写', () => {
    expect(termInfoOf(day(2100, 12, 31))).toEqual({});
    expect(termText({})).toBe('');
    expect(line(2100, 12, 31)).toBe('2100年12月31日 · 农历腊月初一 · 庚申年 · 猴年');
  });

  it('不存在的日期不算', () => {
    expect(isCivilDay(day(2026, 2, 29))).toBe(false);
    expect(isCivilDay(day(2028, 2, 29))).toBe(true);
    expect(lunarOf(day(2026, 2, 30))).toBeUndefined();
    expect(termInfoOf(day(2026, 13, 1))).toEqual({});
  });
});

describe('今天是哪一天：按本机时间，过零点换', () => {
  it('取本机时区的年月日', () => {
    expect(civilDayOf(new Date(2026, 11, 7, 23, 59, 59))).toEqual({ y: 2026, m: 12, d: 7 });
    expect(civilDayOf(new Date(2026, 11, 8, 0, 0, 0))).toEqual({ y: 2026, m: 12, d: 8 });
    expect(sameCivilDay(day(2026, 12, 7), civilDayOf(new Date(2026, 11, 7, 0, 0, 1)))).toBe(true);
    expect(sameCivilDay(day(2026, 12, 7), day(2026, 12, 8))).toBe(false);
  });

  it('离下一个零点还有多久', () => {
    expect(msUntilNextDay(new Date(2026, 11, 7, 23, 59, 30))).toBe(30_000);
    expect(msUntilNextDay(new Date(2026, 11, 7, 0, 0, 0))).toBe(86_400_000);
    expect(msUntilNextDay(new Date(2026, 11, 31, 12, 0, 0))).toBe(43_200_000);
  });

  // 小宇宙"关注的节目"里今天发布的单集标成宝蓝色（DECISIONS §109）：拿这一天的 YYYY-MM-DD 和每一行显示的发布日期比
  it('今天写成 YYYY-MM-DD，月和日补零', () => {
    expect(civilDayKey(day(2026, 12, 16))).toBe('2026-12-16');
    expect(civilDayKey(day(2027, 2, 6))).toBe('2027-02-06');
    expect(civilDayKey(day(1901, 2, 19))).toBe('1901-02-19');
  });

  it('和列表里显示的发布日期（本机时区的 dayKey）是同一种写法、同一条日界：当天发布的对得上，前一天、后一天的对不上', () => {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const today = civilDayKey(civilDayOf(new Date(2026, 11, 16, 10, 30)));
    expect(today).toBe('2026-12-16');
    // 用户的例子：当天是 2026-12-16 时，#870、#871（12-16 发布）算今天，#869、#868（12-15）不算
    expect(dayKey(new Date(2026, 11, 16, 0, 0, 0).getTime(), timeZone)).toBe(today);
    expect(dayKey(new Date(2026, 11, 16, 8, 0, 0).getTime(), timeZone)).toBe(today);
    expect(dayKey(new Date(2026, 11, 16, 23, 59, 59).getTime(), timeZone)).toBe(today);
    expect(dayKey(new Date(2026, 11, 15, 23, 59, 59).getTime(), timeZone)).not.toBe(today);
    expect(dayKey(new Date(2026, 11, 17, 0, 0, 0).getTime(), timeZone)).not.toBe(today);
    // 一年里每一天的几个时刻都一致（含月初、月末、夏令时切换的日子）
    for (let i = 0; i < 366; i++) {
      for (const h of [0, 3, 12, 23]) {
        const at = new Date(2026, 0, 1 + i, h, 30);
        expect(dayKey(at.getTime(), timeZone)).toBe(civilDayKey(civilDayOf(at)));
      }
    }
  });
});
