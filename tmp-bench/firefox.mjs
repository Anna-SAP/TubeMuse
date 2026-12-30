import { mkdtempSync, mkdirSync } from 'node:fs'; import { tmpdir, cpus } from 'node:os'; import { join } from 'node:path';
import { startMockServer, PORT } from '../tests/e2e/mock-server.mjs';
import { findFirefox } from '../tests/e2e/firefox/find-firefox.mjs'; import { Browser, Marionette, launchFirefox } from '../tests/e2e/firefox/marionette.mjs';
import { FIREFOX_E2E_ADDON_ID } from '../scripts/firefox.mjs';
import { instrument, makeVideo, setBusy, YT_LOAD, panelHooks, summarize } from './common.mjs';
const [, , label, dir] = process.argv; const MOCK = `http://127.0.0.1:${PORT}`; const UUID = '7e57f1fe-0000-4000-8000-00000000e2e0'; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { server } = await startMockServer(); const ext = instrument(dir, join(tmpdir(), 'bench-ff-' + label)); let port = 28400 + (label === 'old' ? 0 : 50);
console.log(`== ${label} firefox ${cpus()[0].model} x${cpus().length} ${process.platform}`);
async function session(w, h, plan) {
  const dl = mkdtempSync(join(tmpdir(), 'dl-')); port++;
  const { proc } = launchFirefox({ binary: findFirefox(process.cwd()), profileDir: mkdtempSync(join(tmpdir(), 'ff-')), port, prefs: { 'extensions.webextensions.uuids': JSON.stringify({ [FIREFOX_E2E_ADDON_ID]: UUID }), 'browser.download.folderList': 2, 'browser.download.dir': dl, 'browser.download.useDownloadDir': true, 'browser.download.always_ask_before_handling_new_types': false, 'browser.download.alwaysOpenPanel': false, 'dom.events.testing.asyncClipboard': true, 'media.autoplay.default': 0, 'media.autoplay.blocking_policy': 0, 'browser.startup.page': 0, 'datareporting.policy.dataSubmissionEnabled': false, 'network.proxy.type': 1, 'network.proxy.http': '127.0.0.1', 'network.proxy.http_port': 9, 'network.proxy.ssl': '127.0.0.1', 'network.proxy.ssl_port': 9, 'dom.max_script_run_time': 0 } });
  const m = await Marionette.connect(port); const b = new Browser(m); await b.start(); await b.installTemporary(ext); await sleep(2500);
  const ph = await b.newTab(); await b.goto(`moz-extension://${UUID}/sidepanel.html`); await b.waitFor(`document.querySelector('[role=tab]')`); await b.exec(`(${panelHooks})(); [...document.querySelectorAll('[role=tab]')].find((x) => x.textContent.trim() === '片段').click(); return true;`);
  const before = await b.handles(); await b.run(`await browser.tabs.create({ url: args[0], active: true });`, [`${MOCK}/watch?v=clipShot0001`]);
  let wh; while (!(wh = (await b.handles()).find((x) => !before.includes(x)))) await sleep(100);
  await b.switchTo(wh); await b.waitFor(`(document.querySelector('video')?.readyState ?? 0) >= 2`, { timeout: 30000 });
  const size = await b.run(`return (${makeVideo})(${w}, ${h}, ${w > 2000 ? 6 : 15}, 12);`);
  await b.switchTo(ph); await b.waitFor(`document.querySelector('[data-testid=clip-capture]') && !document.querySelector('[data-testid=clip-capture]').disabled`); await sleep(1200);
  for (const [name, pattern, gap, n, slowClip] of plan) {
    await b.switchTo(wh); await b.exec(`(${setBusy})(${JSON.stringify(pattern)}, ${gap}); return true;`); await b.switchTo(ph); await b.exec(`window.__slowClip = arguments[0]; return true;`, [slowClip ?? 0]); await sleep(300);
    const rows = [];
    for (let i = 0; i < n; i++) {
      await b.switchTo(wh); await b.exec(`document.documentElement.removeAttribute('data-cap'); return true;`); await b.switchTo(ph); await b.exec(`window.__log.length = 0; return true;`); if (!pattern) await sleep(300);
      await b.exec(`document.querySelector('[data-testid=clip-capture]').click(); return true;`);
      await b.waitFor(`const k = window.__log.map((x) => x[0]); return k.includes('saved') && (k.includes('clip') || k.includes('clipfail')) && window.__ui;`, { timeout: 25000 }).catch((e) => console.log('timeout', name)); await sleep(150);
      const log = await b.exec(`return window.__log;`); await b.switchTo(wh); const cap = await b.exec(`return document.documentElement.getAttribute('data-cap');`); await b.switchTo(ph);
      rows.push(summarize(log, cap, 'click'));
    }
    console.log(`BENCH|${label}|firefox|${size.join('x')}|${name}|${JSON.stringify(rows)}`);
  }
  m.close(); proc.kill('SIGKILL'); await sleep(500);
}
const B = [['repeat-idle', null, 0, 5], ['busy30/2', [30], 2, 3], ['busy60/4', [60], 4, 3], ['yt-load', YT_LOAD, 5, 3], ['slow-clipboard-sim', null, 0, 2, 4500]];
for (let i = 0; i < 2; i++) await session(1920, 1080, [['first-idle', null, 0, 1]]); for (let i = 0; i < 2; i++) await session(1920, 1080, [['first-load', YT_LOAD, 5, 1]]); await session(1920, 1080, B);
await session(3840, 2160, [['first-idle', null, 0, 1], ['repeat-idle', null, 0, 3], ['busy60/4', [60], 4, 2], ['yt-load', YT_LOAD, 5, 2]]);
server.close(); process.exit(0);
