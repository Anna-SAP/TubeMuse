import { chromium } from 'playwright';
import { mkdtempSync } from 'node:fs'; import { tmpdir, cpus } from 'node:os'; import { join } from 'node:path';
import { startMockServer, PORT } from '../tests/e2e/mock-server.mjs';
import { instrument, makeVideo, setBusy, YT_LOAD, panelHooks, summarize } from './common.mjs';
const [, , label, dir, only] = process.argv; const MOCK = `http://127.0.0.1:${PORT}`;
const { server } = await startMockServer();
const ext = instrument(dir, join(tmpdir(), 'bench-ext-' + label));
console.log(`== ${label} chromium ${cpus()[0].model} x${cpus().length} ${process.platform}`);
async function session(w, h, plan) {
  const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'b-')), { channel: 'chromium', headless: true, viewport: { width: 900, height: 900 }, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--no-first-run', '--autoplay-policy=no-user-gesture-required'] });
  let [sw] = ctx.serviceWorkers(); sw ??= await ctx.waitForEvent('serviceworker'); const id = new URL(sw.url()).host;
  await new Promise((r) => setTimeout(r, 1500));
  const panel = await ctx.newPage(); await panel.goto(`chrome-extension://${id}/sidepanel.html`); await panel.evaluate(`(${panelHooks})()`);
  await panel.getByRole('tab', { name: '片段' }).click();
  const [page] = await Promise.all([ctx.waitForEvent('page'), panel.evaluate((url) => chrome.tabs.create({ url, active: true }), `${MOCK}/watch?v=clipShot0001`)]);
  await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2);
  const size = await page.evaluate(`(${makeVideo})(${w}, ${h}, ${w > 2000 ? 6 : 15}, 12)`);
  await panel.locator('[data-testid=clip-capture]:not([disabled])').waitFor();
  await panel.waitForTimeout(1200);
  for (const [name, pattern, gap, n, slowClip] of plan) {
    await page.evaluate(`(${setBusy})(${JSON.stringify(pattern)}, ${gap})`);
    await panel.evaluate((s) => { window.__slowClip = s; }, slowClip ?? 0);
    await panel.waitForTimeout(pattern ? 250 : 100);
    const rows = [];
    for (let i = 0; i < n; i++) {
      await panel.evaluate(() => { window.__log.length = 0; }); page.evaluate(() => document.documentElement.removeAttribute('data-cap')).catch(() => 0);
      if (!pattern) await panel.waitForTimeout(300);
      const b = await panel.getByTestId('clip-capture').boundingBox();
      await panel.mouse.move(b.x + 10, b.y + 10); await panel.mouse.down(); await panel.waitForTimeout(90); await panel.mouse.up();
      await panel.waitForFunction(() => { const k = window.__log.map((x) => x[0]); return k.includes('saved') && (k.includes('clip') || k.includes('clipfail')) && window.__ui; }, null, { timeout: 25000 }).catch(async () => console.log('timeout', name, await panel.evaluate(() => document.querySelector('.clips .notice-error')?.textContent + ' | ' + JSON.stringify(window.__log))));
      await panel.waitForTimeout(150);
      const cap = await page.evaluate(() => document.documentElement.getAttribute('data-cap'));
      rows.push(summarize(await panel.evaluate(() => window.__log), cap, 'down'));
    }
    console.log(`BENCH|${label}|chromium|${size.join('x')}|${name}|${JSON.stringify(rows)}`);
  }
  await ctx.close();
}
const B = [['repeat-idle', null, 0, 5], ['busy30/2', [30], 2, 3], ['busy60/4', [60], 4, 3], ['yt-load', YT_LOAD, 5, 5], ['slow-clipboard-sim', null, 0, 2, 4500]];
if (!only || only === '1080') { for (let i = 0; i < 2; i++) await session(1920, 1080, [['first-idle', null, 0, 1]]); for (let i = 0; i < 3; i++) await session(1920, 1080, [['first-load', YT_LOAD, 5, 1]]); await session(1920, 1080, B); }
if (!only || only === '4k') { await session(3840, 2160, [['first-idle', null, 0, 1], ['repeat-idle', null, 0, 3], ['busy60/4', [60], 4, 2], ['yt-load', YT_LOAD, 5, 2]]); }
server.close(); process.exit(0);
