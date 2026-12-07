// @ts-check
// 生成农历与节气的数据表（DECISIONS §102）：src/core/lunar-table.ts 和单元测试核对用的 tests/fixtures/lunar-hko.txt。
// 平时不用跑（表已经入库，构建和测试都不联网）；只有想换数据来源、扩大年份范围时才重新生成：
//
//   1. 把香港天文台的"公历与农历日期对照表"逐年下载到一个目录里，文件名 T<年>.txt（1901–2100 共 200 个）：
//      https://www.hko.gov.hk/tc/gts/time/calendar/text/files/T<年>c.txt
//   2. node scripts/gen-lunar-table.mjs <那个目录>
//   3. npm run test（tests/unit/lunar.test.ts 会拿夹具逐日核对解出来的表）
//
// 对照表每行：公历日期、农历日（初一那天写的是月名，闰月写"閏X月"）、星期、节气（当天是节气才有）。
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = process.argv[2];
if (!dir) {
  console.error('用法：node scripts/gen-lunar-table.mjs <放着 T1901.txt … T2100.txt 的目录>');
  process.exit(2);
}

const FIRST = 1901;
const LAST = 2100;
const DAY_MS = 86_400_000;
const MONTHS = ['正月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'];
const DAYS = ['初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十', '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十', '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十'];
// 一年里的顺序：1 月的小寒、大寒 … 12 月的大雪、冬至
const TERMS = ['小寒', '大寒', '立春', '雨水', '惊蛰', '春分', '清明', '谷雨', '立夏', '小满', '芒种', '夏至', '小暑', '大暑', '立秋', '处暑', '白露', '秋分', '寒露', '霜降', '立冬', '小雪', '大雪', '冬至'];
/** @type {Record<string, string>} 对照表用繁体 */
const SIMPLIFIED = { 驚蟄: '惊蛰', 穀雨: '谷雨', 小滿: '小满', 芒種: '芒种', 處暑: '处暑' };

/** @typedef {{ t: number; y: number; m: number; d: number }} Day */
/** @type {(Day & { month: number; leap: boolean })[]} 每个农历月的初一 */
const monthStarts = [];
/** @type {(Day & { index: number })[]} 每个节气日 */
const termDays = [];
let lines = 0;
let expectDay = 0;
for (let year = FIRST; year <= LAST; year++) {
  for (const line of readFileSync(join(dir, `T${year}.txt`), 'utf8').split(/\r?\n/)) {
    const hit = /^(\d{4})年(\d{1,2})月(\d{1,2})日\s+(\S+)\s+(\S+)(?:\s+(\S+))?/.exec(line);
    if (!hit) continue;
    const [y, m, d] = [Number(hit[1]), Number(hit[2]), Number(hit[3])];
    const day = { t: Date.UTC(y, m - 1, d), y, m, d };
    const lunar = /** @type {string} */ (hit[4]);
    lines++;
    if (lunar.endsWith('月')) {
      const leap = lunar.startsWith('閏');
      const month = MONTHS.indexOf(leap ? lunar.slice(1) : lunar) + 1;
      if (!month) throw new Error(`认不出的农历月名：${line}`);
      monthStarts.push({ ...day, month, leap });
      expectDay = 2;
    } else {
      // 初一以外的每一天也核对：必须正好是上一天的后一天（表里没有跳日、重日）
      const n = DAYS.indexOf(lunar) + 1;
      if (!n) throw new Error(`认不出的农历日：${line}`);
      if (expectDay && n !== expectDay) throw new Error(`农历日不连续：${line}（应为 ${DAYS[expectDay - 1]}）`);
      if (expectDay) expectDay++;
    }
    if (hit[6]) {
      const index = TERMS.indexOf(SIMPLIFIED[hit[6]] ?? hit[6]);
      if (index < 0) throw new Error(`认不出的节气：${line}`);
      termDays.push({ ...day, index });
    }
  }
}
const totalDays = (Date.UTC(LAST, 11, 31) - Date.UTC(FIRST, 0, 1)) / DAY_MS + 1;
if (lines !== totalDays) throw new Error(`对照表共 ${lines} 天，应为 ${totalDays} 天`);

// ── 农历年：正月初一是公历那一年的第几天（0 起）、闰几月（0 = 无）、各月大小（第 i 位 = 这一年第 i 个月是大月 30 天） ──
/** @type {Map<number, { offset: number; leap: number; bits: number; months: number }>} */
const years = new Map();
let current = 0;
monthStarts.forEach((s, i) => {
  if (s.month === 1 && !s.leap) {
    current = s.y;
    years.set(current, { offset: (s.t - Date.UTC(s.y, 0, 1)) / DAY_MS, leap: 0, bits: 0, months: 0 });
  }
  const year = years.get(current);
  if (!year) return; // 1901 年春节之前的那两个月属于农历 1900 年，表里不收
  if (s.leap) year.leap = s.month;
  const next = monthStarts[i + 1];
  if (next) {
    const length = (next.t - s.t) / DAY_MS;
    if (length !== 29 && length !== 30) throw new Error(`${s.y}-${s.m}-${s.d} 起的农历月有 ${length} 天`);
    if (length === 30) year.bits |= 1 << year.months;
  }
  // 最后一个月（2100 年腊月）到表尾还没完：大小不知道，那一位留 0，范围内用不到
  year.months++;
});
let lunarYears = '';
for (let y = FIRST; y <= LAST; y++) {
  const year = years.get(y);
  if (!year) throw new Error(`缺农历 ${y} 年`);
  if (year.months !== (year.leap ? 13 : 12)) throw new Error(`农历 ${y} 年有 ${year.months} 个月`);
  lunarYears += ((year.offset << 17) | (year.leap << 13) | year.bits).toString(36).padStart(5, '0');
}

// ── 节气：每年 24 个，各在固定的月份；日 = 这个节气 200 年里最早的那一天 + 0–3 ──
/** @type {number[]} */
const base = Array(24).fill(99);
/** @type {Map<number, number[]>} */
const termsOf = new Map();
for (const t of termDays) {
  if (t.m !== (t.index >> 1) + 1) throw new Error(`${TERMS[t.index]} 不在预期的月份：${t.y}-${t.m}-${t.d}`);
  const list = termsOf.get(t.y) ?? [];
  if (list.length !== t.index) throw new Error(`${t.y} 年的节气顺序不对：${TERMS[t.index]}`);
  list.push(t.d);
  termsOf.set(t.y, list);
  base[t.index] = Math.min(/** @type {number} */ (base[t.index]), t.d);
}
let terms = '';
for (let y = FIRST; y <= LAST; y++) {
  const list = termsOf.get(y);
  if (list?.length !== 24) throw new Error(`${y} 年的节气不是 24 个`);
  const digits = list.map((d, i) => {
    const off = d - /** @type {number} */ (base[i]);
    if (off > 3) throw new Error(`${y} 年${TERMS[i]}超出 2 位能放下的范围`);
    return off.toString(4);
  });
  // 24 个 4 进制位分两半（各 24 bit），各写成 5 位 36 进制
  terms += [digits.slice(0, 12), digits.slice(12)].map((half) => parseInt(half.join(''), 4).toString(36).padStart(5, '0')).join('');
}

writeFileSync(
  join(root, 'src', 'core', 'lunar-table.ts'),
  `// 由 scripts/gen-lunar-table.mjs 生成，不要手改（DECISIONS §102）。
// 来源：香港天文台"公历与农历日期对照表"${FIRST}–${LAST}（逐日 ${lines} 天）。怎么解见 core/lunar.ts。

/** 表里第一个、最后一个农历年（公历范围：${FIRST} 年春节到 ${LAST} 年 12 月 31 日） */
export const LUNAR_FIRST_YEAR = ${FIRST};
export const LUNAR_LAST_YEAR = ${LAST};

/** 每个农历年 5 位 36 进制：正月初一是公历那一年的第几天（0 起）<< 17 | 闰几月（0 = 无）<< 13 | 各月大小（第 i 位 = 第 i 个月 30 天） */
export const LUNAR_YEARS =
  '${lunarYears}';

/** 24 个节气（小寒 … 冬至）各自在这 ${LAST - FIRST + 1} 年里最早落在当月的哪一天 */
export const TERM_BASE_DAYS: readonly number[] = [${base.join(', ')}];

/** 每个公历年 10 位 36 进制（前后各 5 位 = 12 个节气）：每个节气 2 bit，是它比上面的最早日晚几天 */
export const TERM_DAYS =
  '${terms}';
`,
);

// ── 夹具：对照表里的事实原样写出来（每个农历月的初一、每个节气日），单元测试拿它逐日核对上面那张表 ──
const stamp = (/** @type {Day} */ d) => `${d.y}${String(d.m).padStart(2, '0')}${String(d.d).padStart(2, '0')}`;
const facts = [
  ...monthStarts.map((s) => ({ t: s.t, line: `${stamp(s)} ${s.leap ? '闰' : ''}${MONTHS[s.month - 1]}` })),
  ...termDays.map((t) => ({ t: t.t, line: `${stamp(t)} ${TERMS[t.index]}` })),
].sort((a, b) => a.t - b.t || a.line.localeCompare(b.line));
writeFileSync(
  join(root, 'tests', 'fixtures', 'lunar-hko.txt'),
  `# 香港天文台"公历与农历日期对照表"${FIRST}–${LAST} 里的事实，由 scripts/gen-lunar-table.mjs 写出：\n# 每个农历月的初一（公历日期 + 月名）和每个节气日（公历日期 + 节气名）。tests/unit/lunar.test.ts 拿它逐日核对。\n${facts.map((f) => f.line).join('\n')}\n`,
);
console.log(`✔ 已生成 src/core/lunar-table.ts 与 tests/fixtures/lunar-hko.txt：${lines} 天，${monthStarts.length} 个农历月，${termDays.length} 个节气日`);
