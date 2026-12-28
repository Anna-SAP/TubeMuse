// X 帖子悬停翻译（DECISIONS §134）：哪些帖子要译、哪些字原样留着、浮层放哪儿、后台怎么答。全部用假的翻译接口，不联网。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, X_TRANSLATE } from '../../src/config/defaults';
import { ENDPOINTS } from '../../src/config/endpoints';
import {
  detectXLang,
  keepsAll,
  normalizeXRuns,
  growXTranslation,
  placeXTranslation,
  planXTranslation,
  sameXLang,
  sanitizeXSegments,
  sanitizeXTranslateDelay,
  sanitizeXTranslateReply,
  sanitizeXTranslateTo,
  translateBlock,
  xLangCode,
  xLangName,
  xSourceCode,
  xTranslateProblem,
  type XRun,
} from '../../src/core/x-translate';
import type { AppContext } from '../../src/services/context';
import { LocalTranslateError, chromeLocalTranslator, downloadLanguagePack, type LocalTranslator } from '../../src/services/local-translator';
import { mergeSettings } from '../../src/services/repo';
import { translateXPost } from '../../src/services/x-translate-service';

/** 不带术语表译一块，只看译文 */
const translateRuns = async (runs: XRun[], translate: (t: string) => Promise<string>, goOn?: () => boolean) => (await translateBlock(runs, translate, { goOn }))?.text;

const t = (text: string): XRun => ({ text, keep: false });
const k = (text: string): XRun => ({ text, keep: true });

describe('正文是什么语言', () => {
  it('页面上写的 lang → 语言代码；X 的"没认出来 / 只有链接 / 只有话题"不算语言', () => {
    expect(['en', 'EN-us', 'in', 'iw', 'nb', 'zh', 'zh-CN', 'zh-TW', 'zh-Hant', 'zh_hk', 'ja'].map(xLangCode)).toEqual(['en', 'en', 'id', 'he', 'no', 'zh', 'zh', 'zh-Hant', 'zh-Hant', 'zh-Hant', 'ja']);
    for (const none of ['', undefined, null, 'und', 'qme', 'qht', 'zxx', 'art', '<b>', 'en"onload=']) expect(xLangCode(none), String(none)).toBeUndefined();
  });

  it('X 标了就按标的；没标的按文字猜，注明是猜的', () => {
    expect(detectXLang('Hola a todos', 'es')).toEqual({ lang: 'es', guessed: false });
    expect(detectXLang('LFG', undefined)).toEqual({ lang: 'en', guessed: true });
    expect(detectXLang('これはテストです', 'und')).toEqual({ lang: 'ja', guessed: true });
    expect(detectXLang('안녕하세요', undefined)).toEqual({ lang: 'ko', guessed: true });
    expect(detectXLang('Привет, мир', undefined)).toEqual({ lang: 'ru', guessed: true });
    expect(detectXLang('Привіт, як справи', undefined)).toEqual({ lang: 'uk', guessed: true });
    expect(detectXLang('مرحبا بالعالم', undefined)).toEqual({ lang: 'ar', guessed: true });
    expect(detectXLang('会的', undefined)).toEqual({ lang: 'zh', guessed: true });
  });

  it('明显标错的：其实是中文的不当外文；标成中文却一个汉字都没有的按文字认', () => {
    expect(detectXLang('今天發布了新版本', 'ja')?.lang).toBe('zh');
    expect(detectXLang('用 Claude 写了一个小工具，真香', 'en')?.lang).toBe('zh');
    expect(detectXLang('東京', 'ja')?.lang).toBe('ja');
    expect(detectXLang('The word 道 means "way" in Chinese philosophy', 'en')?.lang).toBe('en');
    expect(detectXLang('ship it', 'zh')).toEqual({ lang: 'en', guessed: true });
  });

  it('没有字母的没有可译的', () => {
    for (const s of ['', '🔥🔥', '100% !!!', '…']) expect(detectXLang(s, 'en'), s).toBeUndefined();
  });

  it('语言的中文名；目标语言、停多久只认范围里的', () => {
    expect([xLangName('en'), xLangName('ja'), xLangName('zh'), xLangName('zh', true), xLangName('zh-Hant')]).toEqual(['英语', '日语', '中文', '简体中文', '繁体中文']);
    expect(X_TRANSLATE.languages).toHaveLength(39);
    expect(new Set(X_TRANSLATE.languages.map((l) => xLangName(l, true))).size).toBe(39);
    expect([sanitizeXTranslateTo('ja'), sanitizeXTranslateTo('xx'), sanitizeXTranslateTo(undefined)]).toEqual(['ja', 'zh', 'zh']);
    expect([sanitizeXTranslateDelay(800), sanitizeXTranslateDelay(0), sanitizeXTranslateDelay(1e9), sanitizeXTranslateDelay('600'), sanitizeXTranslateDelay(NaN)]).toEqual([800, 200, 5000, 600, 600]);
    expect([xSourceCode('ja'), xSourceCode('zh-Hant'), xSourceCode('ja&x=1'), xSourceCode(3)]).toEqual(['ja', 'zh-Hant', undefined, undefined]);
    expect(sameXLang('zh-Hant', 'zh')).toBe(true);
  });
});

describe('这条帖子要不要弹、译哪几块', () => {
  const en = { runs: [t('Hello world')], lang: 'en' };
  const zh = { runs: [t('你好，世界')], lang: 'zh' };

  it('目标是中文：外文的弹，中文的不弹——引用的是外文也不弹', () => {
    expect(planXTranslation(en, undefined, 'zh')?.map((p) => [p.role, p.source])).toEqual([['post', 'en']]);
    expect(planXTranslation(zh, undefined, 'zh')).toBeUndefined();
    expect(planXTranslation(zh, en, 'zh')).toBeUndefined();
    expect(planXTranslation({ runs: [t('繁體中文的帖子')], lang: 'zh-TW' }, undefined, 'zh')).toBeUndefined();
  });

  it('引用的正文一起译；引用本来就是中文的写明没有译', () => {
    expect(planXTranslation(en, { runs: [t('こんにちは')], lang: 'ja' }, 'zh')?.map((p) => p.segment?.source)).toEqual(['en', 'ja']);
    expect(planXTranslation(en, zh, 'zh')?.map((p) => [p.role, !!p.segment])).toEqual([['post', true], ['quote', false]]);
  });

  it('自己没有可译的正文（只有图、链接、话题）：引用的是外文才弹', () => {
    const only = { runs: [k('https://example.com'), t(' '), k('#AI')], lang: 'zxx' };
    expect(planXTranslation(only, undefined, 'zh')).toBeUndefined();
    expect(planXTranslation(undefined, undefined, 'zh')).toBeUndefined();
    expect(planXTranslation(only, en, 'zh')?.map((p) => p.role)).toEqual(['quote']);
    expect(planXTranslation(undefined, zh, 'zh')).toBeUndefined();
  });

  it('目标改成英语：英语的不弹，中文的弹', () => {
    expect(planXTranslation(en, undefined, 'en')).toBeUndefined();
    expect(planXTranslation(zh, undefined, 'en')?.[0]?.segment?.source).toBe('zh');
  });
});

describe('原样留着的几处', () => {
  it('没做成链接的正文里也按写法认；邮箱、编号里的 @ 和 # 不算', () => {
    expect(normalizeXRuns([t('Hi @sama see https://x.ai/a?b=1 #AI2027 now, a@b.com')]).runs).toEqual([t('Hi '), k('@sama'), t(' see '), k('https://x.ai/a?b=1'), t(' '), k('#AI2027'), t(' now, a@b.com')]);
  });

  it('太长的截断并注明；半个表情不留下', () => {
    const long = normalizeXRuns([t('a'.repeat(X_TRANSLATE.maxChars - 1)), t('😀😀')]);
    expect(long.cut).toBe(true);
    expect(long.runs.map((r) => r.text).join('')).toBe('a'.repeat(X_TRANSLATE.maxChars - 1));
    expect(normalizeXRuns(Array.from({ length: 5000 }, () => k('#a'))).runs.length).toBeLessThanOrEqual(X_TRANSLATE.maxRuns);
  });

  it('核对译文里一处不少：长的不顶短的数', () => {
    expect(keepsAll('你好 @ab 和 @a', ['@a', '@ab'])).toBe(true);
    expect(keepsAll('你好 @ab', ['@a', '@ab'])).toBe(false);
    expect(keepsAll('#AI', ['#AI', '#AI'])).toBe(false);
  });

  it('开头的提及、末尾的话题和链接不交给翻译；中间的连着整句译，译完都还在', async () => {
    const asked: string[] = [];
    const out = await translateRuns([k('@bob'), t(' I think '), k('@sama'), t(' is right. '), k('#AI'), t(' '), k('https://t.co/x')], async (s) => {
      asked.push(s);
      return '我觉得 @sama 是对的。';
    });
    expect(asked).toEqual(['I think @sama is right.']);
    expect(out).toBe('@bob 我觉得 @sama 是对的。 #AI https://t.co/x');
  });

  it('翻译把话题标签也译了：改成按它切开、分段译，标签原样', async () => {
    const out = await translateRuns([t('The '), k('#OpenSource'), t(' movement wins')], async (s) => (s.includes('#') ? '#开源运动赢了' : `[${s}]`));
    expect(out).toBe('[The] #OpenSource [movement wins]');
  });

  it('一行一行译，分段不乱；没有字母的行不交给翻译；中途喊停就停', async () => {
    const asked: string[] = [];
    const tr = async (s: string) => (asked.push(s), `译:${s}`);
    expect(await translateRuns([t('One\n\n🔥\nTwo')], tr)).toBe('译:One\n\n🔥\n译:Two');
    expect(asked).toEqual(['One', 'Two']);
    expect(await translateRuns([t('One\nTwo\nThree')], tr, () => asked.length < 3)).toBeUndefined();
    expect(asked).toEqual(['One', 'Two', 'One']);
  });
});

describe('页面和后台之间的消息：不可信', () => {
  it('形状不对的不收，多出来的不要', () => {
    for (const bad of [undefined, 'x', [], [{}], [{ role: 'author', source: 'en', runs: [] }], [{ role: 'post', source: 'en; x', runs: [] }], [1, 2, 3]]) expect(sanitizeXSegments(bad)).toBeUndefined();
    expect(sanitizeXSegments([{ role: 'post', source: 'en', runs: [{ text: 'Hi', keep: 'yes' }, null, { text: 5 }], extra: 1 }])).toEqual([{ role: 'post', source: 'en', runs: [t('Hi')] }]);
  });

  it('回答对不上的当没译成', () => {
    expect(sanitizeXTranslateReply({ parts: [{ ok: true, text: '好' }, { ok: false, reason: 'evil' }] }, 3)).toEqual({ parts: [{ ok: true, text: '好' }, { ok: false, reason: 'failed' }, { ok: false, reason: 'failed' }] });
    expect(sanitizeXTranslateReply({ dropped: 'superseded' }, 1)).toEqual({ dropped: 'superseded' });
    expect(sanitizeXTranslateReply(undefined, 1)).toEqual({ parts: [{ ok: false, reason: 'failed' }] });
  });
});

describe('浮层放哪儿（DECISIONS §149）：放得下全文就不滚动', () => {
  const view = { width: 1280, height: 800 };
  const card = { left: 300, top: 100, right: 900, bottom: 400 };
  const text = [{ left: 360, top: 140, right: 880, bottom: 260 }];
  const pointer = { x: 500, y: 200 };
  type Rect = typeof card;
  /** 这么多字（14 像素一个、一行 22）排成这么宽时多高，另加 60 的小字和按钮；lines = 本来就断开的短句，加宽也不会变矮 */
  const chars = (n: number, lines = 0) => (w: number) => 60 + 22 * Math.max(lines, Math.ceil(n / Math.floor((w - 26) / 14)));
  const fixed = (h: number) => () => h;
  const put = (heightAt: (w: number) => number, o: { card?: Rect; view?: typeof view; text?: Rect[]; pointer?: typeof pointer } = {}) => {
    const v = o.view ?? view;
    const texts = o.text ?? text;
    const at = o.pointer ?? pointer;
    const s = placeXTranslation({ heightAt, card: o.card ?? card, text: texts, pointer: at, view: v });
    const [right, bottom] = [s.left + s.width, s.top + s.height];
    expect(s.left).toBeGreaterThanOrEqual(8);
    expect(s.top).toBeGreaterThanOrEqual(8);
    expect(right).toBeLessThanOrEqual(v.width - 8);
    expect(bottom).toBeLessThanOrEqual(v.height - 8);
    expect(s.scrolls).toBe(heightAt(s.width) > s.height);
    return { ...s, right, bottom, onText: texts.some((r) => s.left < r.right && right > r.left && s.top < r.bottom && bottom > r.top), onPointer: at.x >= s.left && at.x <= right && at.y >= s.top && at.y <= bottom };
  };
  /** 用户截图里的样子：中间一栏 600 宽，右边剩得不多；卡片从 180 开始、比屏幕还高，正文到 410 */
  const x = { view: { width: 930, height: 814 }, card: { left: 88, top: 180, right: 688, bottom: 900 }, text: [{ left: 152, top: 212, right: 672, bottom: 412 }], pointer: { x: 213, y: 224 } };

  it('短的和以前一样：右边放得下就放右边，和正文顶端对齐；右边不够放左边', () => {
    expect(put(fixed(200))).toMatchObject({ left: 908, top: 140, width: 364, beside: true });
    expect(put(fixed(200), { card: { ...card, left: 600, right: 1200 } })).toMatchObject({ right: 592, beside: true });
  });

  it('放左右时太靠下的往上挪，整个在屏幕里', () => {
    expect(put(fixed(300), { card: { ...card, top: 600, bottom: 900 }, text: [{ ...text[0]!, top: 640, bottom: 760 }] })).toMatchObject({ bottom: 792, scrolls: false });
  });

  it('窄屏：贴着卡片下面；下面不够就贴着上面', () => {
    const narrow = { width: 640, height: 800 };
    const c = { left: 20, top: 100, right: 620, bottom: 400 };
    expect(put(fixed(200), { card: c, view: narrow })).toMatchObject({ left: 20, top: 408, width: 600, beside: false, up: false });
    expect(put(fixed(200), { card: { ...c, top: 500, bottom: 780 }, view: narrow, text: [{ left: 60, top: 540, right: 600, bottom: 640 }], pointer: { x: 300, y: 560 } })).toMatchObject({ bottom: 492, up: true });
  });

  it('用户截图那一条：上面只剩一窄条放不下 → 不挤在那里滚动，换到正文下面，全文露着', () => {
    const s = put(chars(150, 10), x);
    expect(s).toMatchObject({ scrolls: false, width: 600, top: 420 });
    expect(s.onText || s.onPointer).toBe(false);
  });

  it('平常的宽度放不下就加宽：够了就不再宽', () => {
    // 右边有 700 宽，380 宽时要 1000 多高
    const wide = { width: 1500, height: 800 };
    const c = { left: 100, top: 100, right: 784, bottom: 400 };
    const s = put(chars(1100), { view: wide, card: c });
    expect(s).toMatchObject({ scrolls: false, beside: true });
    expect(s.width).toBeGreaterThan(380);
    expect(chars(1100)(s.width / 1.25)).toBeGreaterThan(784);
  });

  it('不盖正文放不下、盖着放得下：宁可盖着也不滚动，盖得最少，不压着鼠标', () => {
    const s = put(chars(900), { ...x, card: { ...x.card, bottom: 3000 }, text: [{ left: 152, top: 212, right: 672, bottom: 2900 }] });
    expect(s).toMatchObject({ scrolls: false, onText: true, onPointer: false });
  });

  it('只有铺满屏幕才放得下：也不滚动', () => {
    const v = { width: 700, height: 800 };
    const s = put(fixed(700), { view: v, card: { left: 20, top: -50, right: 620, bottom: 2000 }, text: [{ left: 60, top: 0, right: 600, bottom: 1900 }], pointer: { x: 345, y: 392 } });
    expect(s).toMatchObject({ scrolls: false, height: 700 });
  });

  it('比整个屏幕还长：才滚动，高度用满，不压着鼠标', () => {
    expect(put(chars(9000))).toMatchObject({ scrolls: true, top: 8, height: 784, onPointer: false });
    // 卡片旁边够宽就放旁边，不盖正文
    expect(put(chars(9000), { view: { width: 1500, height: 800 } })).toMatchObject({ scrolls: true, height: 784, left: 908, right: 1492, beside: true, onText: false });
    expect(put(chars(9000), { ...x, pointer: { x: 600, y: 300 } })).toMatchObject({ scrolls: true, height: 798, onPointer: false });
    // 又窄又矮（放大了页面）
    expect(put(chars(9000), { view: { width: 420, height: 300 }, card: { left: 0, top: 60, right: 420, bottom: 900 }, text: [{ left: 60, top: 90, right: 400, bottom: 500 }], pointer: { x: 210, y: 150 } })).toMatchObject({ scrolls: true, onPointer: false });
  });

  it('各种卡片、鼠标、窗口、长度：只要有哪个宽度整个屏幕放得下，就不滚动', () => {
    for (const width of [360, 520, 700, 930, 1280, 1920]) {
      for (const height of [320, 600, 814, 1100]) {
        for (const top of [-400, 20, 180, height - 120]) {
          for (const n of [20, 200, 700, 1500, 4000]) {
            const v = { width, height };
            const left = Math.max(0, (width - 600) / 2);
            const right = Math.min(width, left + 600);
            const c = { left, top, right, bottom: top + 700 };
            const h = chars(n);
            const s = put(h, { view: v, card: c, text: [{ left: left + 60, top: top + 30, right: right - 16, bottom: top + 330 }], pointer: { x: left + 90, y: clampIn(top + 60, height) } });
            const fits = h(width - 16) <= height - 16;
            expect(s.scrolls, JSON.stringify({ width, height, top, n })).toBe(!fits);
          }
        }
      }
    }
  });
  const clampIn = (y: number, height: number) => Math.max(10, Math.min(height - 10, y));

  describe('点过之后不搬家', () => {
    const grow = (home: ReturnType<typeof placeXTranslation>, h: number | ((w: number) => number), v = view) => growXTranslation({ home, heightAt: typeof h === 'number' ? fixed(h) : h, view: v });
    const home = { left: 88, top: 420, width: 600, height: 278, scrolls: false, beside: false, up: false };

    it('变高往下长；到头了往回挪；变回来位置也回来', () => {
      expect(grow(home, 358)).toMatchObject({ left: 88, top: 420, height: 358 });
      expect(grow(home, 500)).toMatchObject({ left: 88, top: 292, height: 500, scrolls: false });
      expect(grow(home, 278)).toEqual(home);
    });

    it('放在上面的往上长，下沿不动', () => {
      expect(grow({ ...home, top: 200, up: true }, 358)).toMatchObject({ top: 120, height: 358 });
      expect(grow({ ...home, top: 200, up: true }, 100)).toMatchObject({ top: 378, height: 100 });
    });

    it('比屏幕还高：先加宽，再不行才滚动，高度用满', () => {
      const s = grow(home, chars(1500));
      expect(s).toMatchObject({ scrolls: false });
      expect(s.width).toBeGreaterThan(600);
      expect(grow(home, 2000)).toMatchObject({ width: 600, top: 8, height: 784, scrolls: true });
    });

    it('窗口变小：跟着收进屏幕里', () => {
      expect(grow(home, 358, { width: 500, height: 400 })).toMatchObject({ left: 8, width: 484, top: 34, height: 358 });
    });
  });
});

describe('后台：只用本机翻译', () => {
  const ctxWith = (translator: LocalTranslator | undefined, xContext: object = {}) =>
    ({
      kv: { get: async (key: string) => (key === 'settings' ? { xContext } : undefined), set: async () => undefined },
      http: () => Promise.reject(new Error('不许联网')),
      ...(translator ? { translator } : {}),
    }) as unknown as AppContext;
  const local = (translate: LocalTranslator['translate']): LocalTranslator => ({ availability: async () => 'available', translate, prepare: async () => ({ ready: 0, failed: [] }) });
  const ask = (source = 'en', text = 'Hello') => ({ segments: [{ role: 'post', source, runs: [t(text)] }], to: 'zh' });
  const always = () => true;

  it('译好交回；语言对是这条帖子的语言 → 目标语言', async () => {
    const translate = vi.fn(async () => '你好');
    expect(await translateXPost(ctxWith(local(translate)), ask(), always)).toEqual({ parts: [{ ok: true, text: '你好' }] });
    expect(translate).toHaveBeenCalledWith({ source: 'en', target: 'zh' }, 'Hello');
  });

  it('没有本机翻译、语言包没下载、不支持、出错：各说各的，每一块单独答', async () => {
    expect(await translateXPost(ctxWith(undefined), ask(), always)).toEqual({ parts: [{ ok: false, reason: 'no_api' }] });
    const mixed = local(async ({ source }) => {
      if (source === 'ja') throw new LocalTranslateError('need_download', 'x');
      if (source === 'tl') throw new LocalTranslateError('unsupported', 'x');
      if (source === 'fr') throw new Error('boom');
      return '好';
    });
    const two = { segments: [...ask('en').segments, { role: 'quote', source: 'ja', runs: [t('テスト')] }], to: 'zh' };
    expect(await translateXPost(ctxWith(mixed), two, always)).toEqual({ parts: [{ ok: true, text: '好' }, { ok: false, reason: 'need_download' }] });
    expect(await translateXPost(ctxWith(mixed), ask('tl'), always)).toEqual({ parts: [{ ok: false, reason: 'unsupported' }] });
    expect(await translateXPost(ctxWith(mixed), ask('fr'), always)).toEqual({ parts: [{ ok: false, reason: 'failed' }] });
  });

  it('设置里关着：一个字都不译；又要译别的帖子了：停下', async () => {
    const translate = vi.fn(async () => 'x');
    expect(await translateXPost(ctxWith(local(translate), { hoverTranslate: false }), ask(), always)).toEqual({ dropped: 'off' });
    expect(await translateXPost(ctxWith(local(translate), { enabled: false }), ask(), always)).toEqual({ dropped: 'off' });
    expect(await translateXPost(ctxWith(local(translate)), ask(), () => false)).toEqual({ dropped: 'superseded' });
    expect(translate).not.toHaveBeenCalled();
  });

  it('没有新的网络出口：没有任何翻译网站的地址', () => {
    expect(JSON.stringify(ENDPOINTS)).not.toMatch(/translate/i);
  });
});

describe('Chrome 的接口', () => {
  const g = globalThis as { Translator?: unknown };
  afterEach(() => {
    delete g.Translator;
  });

  it('语言包没下载：不创建（创建就会触发下载）', async () => {
    const create = vi.fn();
    g.Translator = { availability: async () => 'downloadable', create };
    await expect(chromeLocalTranslator()!.translate({ source: 'en', target: 'zh' }, 'hi')).rejects.toMatchObject({ reason: 'need_download' });
    expect(create).not.toHaveBeenCalled();
  });

  it('设置页下载：点一下就创建一次，报进度，完了放掉', async () => {
    const destroy = vi.fn();
    const seen: number[] = [];
    const create = vi.fn(async (o: { monitor: (m: object) => void }) => {
      o.monitor({ addEventListener: (_: string, fn: (e: { loaded: number }) => void) => [0, 0.5, 1].forEach((loaded) => fn({ loaded })) });
      return { translate: async (s: string) => s, destroy };
    });
    g.Translator = { create };
    const work = downloadLanguagePack({ source: 'ja', target: 'zh' }, (r) => seen.push(r), 1000);
    // 点击事件里同步发起：晚一拍 Chrome 就不认这次点击了
    expect(create).toHaveBeenCalledTimes(1);
    await work;
    expect(create.mock.calls[0]![0]).toMatchObject({ sourceLanguage: 'ja', targetLanguage: 'zh' });
    expect(seen).toEqual([0, 0.5, 1]);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('下载失败、一直没有动静：说得出原因，不会一直转', async () => {
    g.Translator = { create: async () => Promise.reject(Object.assign(new Error('x'), { name: 'NetworkError' })) };
    await expect(downloadLanguagePack({ source: 'en', target: 'zh' }, () => undefined, 1000)).rejects.toThrow('下载中断');
    g.Translator = { create: () => new Promise(() => undefined) };
    await expect(downloadLanguagePack({ source: 'en', target: 'zh' }, () => undefined, 20)).rejects.toThrow('没有动静');
    delete g.Translator;
    await expect(downloadLanguagePack({ source: 'en', target: 'zh' }, () => undefined, 20)).rejects.toMatchObject({ reason: 'unsupported' });
  });
});

describe('设置和说法', () => {
  it('默认开、译成简体中文、停 0.6 秒；旧设置补默认值，存坏了的纠正', () => {
    expect(DEFAULT_SETTINGS.xContext).toMatchObject({ hoverTranslate: true, translateTo: 'zh', translateDelayMs: 600, highlightTerms: true });
    expect(mergeSettings({ xContext: { enabled: true } }).xContext).toMatchObject({ hoverTranslate: true, translateTo: 'zh', translateDelayMs: 600 });
    expect(mergeSettings({ xContext: { hoverTranslate: false, translateTo: 'ja', translateDelayMs: 1000, highlightTerms: false } }).xContext).toMatchObject({ hoverTranslate: false, translateTo: 'ja', translateDelayMs: 1000, highlightTerms: false });
    expect(mergeSettings({ xContext: { translateTo: '<b>', translateDelayMs: -5 } }).xContext).toMatchObject({ translateTo: 'zh', translateDelayMs: 200 });
  });

  it('用不了的时候照实说是哪一种', () => {
    expect(xTranslateProblem('no_api', 'en', 'zh')).toContain('Chrome 138');
    expect(xTranslateProblem('need_download', 'ja', 'zh')).toContain('日语 → 简体中文');
    expect(xTranslateProblem('unsupported', 'tl', 'zh')).toContain('不支持');
    expect(xTranslateProblem('unsupported', 'en', 'zh')).toContain('现在用不了');
  });
});
