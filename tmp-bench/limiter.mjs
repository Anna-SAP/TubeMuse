// 不经 Playwright 接管下载：原始 CDP，看真实的下载限流下文件存没存下
import { chromium } from 'playwright'; import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join, resolve } from 'node:path';
import { startMockServer, PORT } from '../tests/e2e/mock-server.mjs'; import { makeVideo, setBusy } from './common.mjs';
const ext = resolve(process.argv[2]); const { server } = await startMockServer(); const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ud = mkdtempSync(join(tmpdir(), 'lim-')), dl = mkdtempSync(join(tmpdir(), 'dl-')); mkdirSync(join(ud, 'Default')); writeFileSync(join(ud, 'Default', 'Preferences'), JSON.stringify({ download: { default_directory: dl, prompt_for_download: false }, extensions: { ui: { developer_mode: true } } }));
const proc = spawn(chromium.executablePath(), ['--headless=new', '--no-sandbox', '--remote-debugging-port=9333', `--user-data-dir=${ud}`, `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--no-first-run', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
let v; for (let i = 0; i < 60 && !v; i++) { await sleep(250); v = await fetch('http://127.0.0.1:9333/json/version').then((r) => r.json()).catch(() => 0); }
const ws = new WebSocket(v.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r)); let id = 0; const pend = new Map(); ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p[1](new Error(m.error.message)) : p[0](m.result); } };
const send = (method, params = {}, sessionId) => new Promise((a, b) => { pend.set(++id, [a, b]); ws.send(JSON.stringify({ id, method, params, sessionId })); });
await sleep(2500); const targets = (await send('Target.getTargets')).targetInfos; const open = async (url) => { const { targetId } = await send('Target.createTarget', { url }); const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }); await sleep(1500); const ev = async (x) => { const r = await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true, userGesture: false }, sessionId); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result.value; }; return { ev, s: sessionId }; };
const ids = [...new Set(targets.map((t) => t.url).filter((u) => u.startsWith('chrome-extension://')).map((u) => new URL(u).host))]; console.log('ids', ids.length);
let panel; for (const x of ids) { const p = await open(`chrome-extension://${x}/sidepanel.html`); let ok = false; for (let i = 0; i < 20 && !ok; i++) { ok = await p.ev(`[...document.querySelectorAll('[role=tab]')].some((x) => x.textContent.trim() === '片段')`); await sleep(200); } if (ok) { panel = p; break; } }
await panel.ev(`[...document.querySelectorAll('[role=tab]')].find((x) => x.textContent.trim() === '片段').click()`);
const page = await open(`http://127.0.0.1:${PORT}/watch?v=clipShot0001`); console.log('size', await page.ev(`(${makeVideo})(1920,1080,15,2)`)); await sleep(2000);
const at = (sel) => panel.ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.scrollIntoView({block:'center'}); const r = e.getBoundingClientRect(); return [r.x + 12, r.y + 12]; })()`);
const mouse = async (sel, hold = 60) => { const [x, y] = await at(sel); for (const type of ['mousePressed', 'mouseReleased']) { await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }, panel.s); if (type === 'mousePressed') await sleep(hold); } };
const files = () => readdirSync(dl).filter((f) => f.endsWith('.png')).length; const seq = () => panel.ev(`chrome.storage.local.get('captureSeq').then((r) => r.captureSeq || 0)`); const held = () => panel.ev(`document.querySelector('[data-testid=clip-capture-held]')?.textContent || ''`);
const C = '[data-testid=clip-capture]';
const run = async (name, n, hold, gap, wait) => { const f0 = files(), s0 = await seq(); for (let i = 0; i < n; i++) { await mouse(C, hold); await sleep(gap); } await sleep(wait); console.log(`LIMITER|${name}: files=${files() - f0} seq=${(await seq()) - s0}`); };
await run('6 clicks, 200ms apart', 6, 60, 200, 2500);
await run('6 clicks, 40ms apart', 6, 20, 20, 2500);
await page.ev(`(${setBusy})([60], 4)`); await run('6 clicks, 90ms apart, busy page', 6, 30, 60, 3500); await page.ev(`(${setBusy})(null)`);
const three = `(() => { for (const n of ['x1.png','x2.png','x3.png']) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([n])); a.download = n; a.click(); } })()`;
let f0 = files(); await panel.ev(three); await sleep(1500); console.log(`LIMITER|panel, 3 downloads, no click at all: files=${files() - f0}`);
f0 = files(); const web = await open(`http://127.0.0.1:${PORT}/watch?v=clipShot0001`); await web.ev(three.replaceAll("'x", "'w")); await sleep(1500); console.log(`LIMITER|control web page, 3 downloads, no click: files=${files() - f0}`);
proc.kill(); server.close(); process.exit(0);
