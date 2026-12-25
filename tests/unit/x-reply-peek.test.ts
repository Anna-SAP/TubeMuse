// 回复徽章的悬停预览（DECISIONS §128）：从 X 帖子页的 HTML 里找出它接的那一条。样本照真实页面的写法（2026-12-24 实测：会话数据是 <script> 里
// 一段 JSON 字符串）编的，文字和名字都不是真实用户的。
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, X_CONTEXT } from '../../src/config/defaults';
import { X_MEDIA_ORIGINS } from '../../src/config/endpoints';
import { parseXReplyParent, xPeekImage, xPeekText, xPostedAt } from '../../src/core/x-reply-peek';
import { mergeSettings } from '../../src/services/repo';

const REPLY = '2135795523479302383';
const PARENT = '2135604133994610773';
type Obj = Record<string, unknown>;

const tweet = (id: string, handle: string, name: string, text: string, more: Obj = {}, details: Obj = {}): Obj => ({
  __typename: 'Tweet',
  rest_id: id,
  core: { user_results: { result: { __typename: 'User', rest_id: '7', core: { name, screen_name: handle } } } },
  details: { full_text: text, display_text_range: [0, [...text].length], ...details },
  media_entities2: [],
  url_entities: [],
  ...more,
});
/** 脚本里的写法：JSON 再包一层字符串，"<" 写成 \x3C */
const literal = (data: unknown): string => JSON.stringify(JSON.stringify(data)).replace(/</g, '\\x3C');
const page = (...datas: unknown[]): string =>
  `<!doctype html><html><head><title>"引号" 'x'</title></head><body><article>别的</article>${datas.map((d, i) => `<script>($R=>$R[${i}]={kind:1,key:"k{\\"a\\":false}",data:${literal(d)}})</script>`).join('')}</body></html>`;
const conversation = (...results: Obj[]): Obj => ({ data: { threaded_conversation_with_injections_v2: { instructions: [{ type: 'x' }, { entries: results.map((result) => ({ content: { itemContent: { tweet_results: { rest_id: result.rest_id, result } } } })) }] } } });
const reply = (to: Obj | null | undefined) => tweet(REPLY, 'answerer', '回话的人', '会的', to === undefined ? {} : { reply_to_results: to });
const parse = (html: string) => parseXReplyParent(html, REPLY, X_MEDIA_ORIGINS);

describe('帖子页 → 它回复的那一条', () => {
  it('按 X 写明的 ID 找，取作者、正文、第一张图、发布时间', () => {
    const parent = tweet(PARENT, 'asker', ' 提问的\n人 ', '@someone 我真的希望它很强 😀 https://t.co/abc https://t.co/pic', {
      media_entities2: [{ type: 'photo', media_url_https: 'https://pbs.twimg.com/media/AbC_1.jpg' }, { type: 'photo', media_url_https: 'https://pbs.twimg.com/media/Second.jpg' }],
      url_entities: [{ url: 'https://t.co/abc', display_url: 'example.com/a' }],
    }, { created_at_ms: 1_798_002_677_000 });
    const text = String((parent.details as Obj).full_text);
    (parent.details as Obj).display_text_range = [9, [...text].length - ' https://t.co/pic'.length];
    // 只有壳的那一份在前面（真实页面就是这样）：不当成内容
    const shell = { data: { tweet_result_by_rest_id: { result: reply({ rest_id: PARENT, result: { __typename: 'Tweet', details: { display_text_range: [0, 5] } } }) } } };
    expect(parse(page(shell, conversation(parent, reply({ rest_id: PARENT }))))).toEqual({
      status: 'found',
      post: { id: PARENT, name: '提问的 人', handle: 'asker', text: '我真的希望它很强 😀 example.com/a', image: 'https://pbs.twimg.com/media/AbC_1.jpg?name=small', at: 1_798_002_677_000 },
    });
  });

  it('会话里别的帖子不会被当成原帖：前面隔着一条、或原帖不在数据里，都不猜', () => {
    const other = tweet('2135604133994610000', 'other', '别人', '隔着的一条');
    const root = tweet(PARENT, 'asker', '提问的人', '原帖');
    expect(parse(page(conversation(root, other, reply({ rest_id: PARENT }))))).toMatchObject({ status: 'found', post: { id: PARENT } });
    expect(parse(page(conversation(other, reply({ rest_id: PARENT }))))).toEqual({ status: 'gone' });
  });

  it('已删除 / 受保护 / 没写接的是哪一条：gone；没有这条回复的数据、不是 JSON、空页面：unparsed', () => {
    expect(parse(page(conversation(reply({ rest_id: PARENT, result: { __typename: 'TweetTombstone' } }))))).toEqual({ status: 'gone' });
    expect(parse(page(conversation(reply(null))))).toEqual({ status: 'gone' });
    expect(parse(page(conversation(reply(undefined))))).toEqual({ status: 'gone' });
    expect(parse(page(conversation(reply({ rest_id: REPLY }))))).toEqual({ status: 'gone' });
    expect(parse(page(conversation(tweet(PARENT, 'asker', 'A', '只有别的帖子'))))).toEqual({ status: 'unparsed' });
    for (const html of ['', '<html>登录</html>', '"{\\"data\\"', '"{\\"data\\":oops}" "{\\"data\\":{"', `x${'"{\\"data\\"'.repeat(5)}`]) expect(parse(html), html).toEqual({ status: 'unparsed' });
  });

  it('不可信输入：HTML 写法原样当文字，用户名不合法的不要，图片只认 X 的媒体域名，超长的截断', () => {
    const evil = tweet(PARENT, 'asker', '名'.repeat(500), '&lt;img src=x onerror=alert(1)&gt; &amp;lt; </script>', { media_entities2: [{ media_url_https: 'https://evil.example/media/a.jpg' }, { media_url_https: 'javascript:alert(1)' }, null, 5] });
    const r = parse(page(conversation(evil, reply({ rest_id: PARENT }))));
    expect(r).toMatchObject({ status: 'found', post: { text: '<img src=x onerror=alert(1)> &lt; </script>', image: '' } });
    expect(r.status === 'found' && r.post.name.length).toBe(X_CONTEXT.maxNameChars);
    expect(r.status === 'found' && r.post.at).toBe(xPostedAt(PARENT));
    expect(parse(page(conversation(tweet(PARENT, 'bad handle/..', 'x', 'y'), reply({ rest_id: PARENT }))))).toEqual({ status: 'gone' });
    const long = parse(page(conversation(tweet(PARENT, 'asker', 'A', '😀'.repeat(400)), reply({ rest_id: PARENT }))));
    expect(long.status === 'found' && long.post.text).toBe(`${'😀'.repeat(280)}…`);
  });

  it('很深、很大的数据不出错', () => {
    // 样本用拼字符串的办法造：JSON.stringify 自己碰到太深的对象会栈溢出
    const nested = (depth: number, inner: Obj) => `{"data":{"deep":${'{"a":'.repeat(depth)}${JSON.stringify(inner)}${'}'.repeat(depth)},"x":${JSON.stringify(reply({ rest_id: PARENT }))}}}`;
    const html = (json: string) => `<script>f(${JSON.stringify(json)})</script>`;
    const parent = tweet(PARENT, 'asker', 'A', 'deep');
    expect(parse(html(nested(300, parent)))).toMatchObject({ status: 'found', post: { text: 'deep' } });
    // 深得离谱的：解析得了就照常，解析不了就说没认出来，都不抛错
    expect(['found', 'unparsed']).toContain(parse(html(nested(200_000, parent))).status);
  });
});

describe('预览里的几样', () => {
  it('帖子 ID 里的发布时间', () => {
    // 1 秒内对得上 X 写的时间
    expect(Math.abs(xPostedAt(PARENT) - Date.UTC(2026, 11, 23, 5, 11, 17))).toBeLessThan(1_000);
    for (const id of ['', 'abc', '12345', '20', '99999999999999999999999']) expect(xPostedAt(id), id).toBe(0);
  });

  it('图片：帖子图片和视频封面，统一要小图；头像、表情、别的域名、带路径花样的不要', () => {
    const img = (u: unknown) => xPeekImage(u, X_MEDIA_ORIGINS);
    expect(X_MEDIA_ORIGINS).toEqual(['https://pbs.twimg.com']);
    expect(img('https://pbs.twimg.com/media/AbC.jpg')).toBe('https://pbs.twimg.com/media/AbC.jpg?name=small');
    expect(img('https://pbs.twimg.com/media/AbC?format=jpg&name=900x900')).toBe('https://pbs.twimg.com/media/AbC?format=jpg&name=small');
    expect(img('https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/x.jpg')).toBe('https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/x.jpg?name=small');
    for (const u of ['https://pbs.twimg.com/profile_images/1/a.jpg', 'https://abs.twimg.com/emoji/v2/x.svg', 'http://pbs.twimg.com/media/a.jpg', 'https://pbs.twimg.com.evil.example/media/a.jpg', 'https://evil.example/media/a.jpg', 'data:image/png;base64,AAAA', '', undefined, 3])
      expect(img(u), String(u)).toBe('');
  });

  it('正文：去掉多余空白和空行，正好 280 字不加省略号', () => {
    expect(xPeekText('  第一行 \n\n\n 第二行\t\t末尾  ')).toBe('第一行\n第二行 末尾');
    expect(xPeekText('a'.repeat(280))).toBe('a'.repeat(280));
    expect(xPeekText('a'.repeat(281))).toBe(`${'a'.repeat(280)}…`);
  });

  it('开关默认开；已经存过设置的人也默认开，关过的保持关着；停 400 毫秒才算', () => {
    expect(DEFAULT_SETTINGS.xContext.replyPreview).toBe(true);
    expect(mergeSettings({ xContext: { enabled: true, authorBackground: false } } as never).xContext).toEqual({ enabled: true, authorBackground: false, replyPreview: true, hideAds: true, hoverTranslate: true, translateTo: 'zh', translateDelayMs: 600, highlightTerms: true, slangHint: true, translateLlm: false });
    expect(mergeSettings({ xContext: { replyPreview: false } } as never).xContext.replyPreview).toBe(false);
    expect(X_CONTEXT.peek.hoverMs).toBe(400);
    expect(X_CONTEXT.peek.maxChars).toBe(280);
  });
});
