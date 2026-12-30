import { copyFileSync, cpSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
/** 复制一份扩展，在录制脚本前面加计时（不改逻辑） */
export function instrument(dir, out) {
  rmSync(out, { recursive: true, force: true });
  cpSync(dir, out, { recursive: true });
  const f = join(out, 'content-clipper.js');
  const pre = `(() => { try {
    const now = () => performance.timeOrigin + performance.now();
    const mark = (k) => { const d = document.documentElement; d.setAttribute('data-cap', (d.getAttribute('data-cap') || '') + k + '=' + now().toFixed(1) + ';'); };
    const P = CanvasRenderingContext2D.prototype, H = HTMLCanvasElement.prototype;
    const di = P.drawImage; P.drawImage = function (...a) { const r = di.apply(this, a); if (this.canvas.width >= 1280) mark('draw'); return r; };
    const gi = P.getImageData; P.getImageData = function (...a) { const r = gi.apply(this, a); if (this.canvas.width >= 1280) mark('read'); return r; };
    const td = H.toDataURL; H.toDataURL = function (...a) { const r = td.apply(this, a); mark('encoded'); return r; };
    const tb = H.toBlob; H.toBlob = function (cb, ...a) { mark('toBlob'); return tb.call(this, (b) => { mark('encoded'); cb(b); }, ...a); };
  } catch (e) { document.documentElement.setAttribute('data-cap-err', String(e)); } })();\n`;
  writeFileSync(f, pre + readFileSync(f, 'utf8'));
  return out;
}
/** 页面里：录一段像真实画面的视频（渐变 + 噪点）当片源，循环播放 */
export const makeVideo = `async (w, h, fps, secs) => {
  const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d');
  const n = document.createElement('canvas'); n.width = n.height = 512; const ng = n.getContext('2d'); const id = ng.createImageData(512, 512);
  for (let i = 0; i < id.data.length; i += 4) { const v = 118 + Math.random() * 20; id.data[i] = v; id.data[i+1] = v + Math.random()*6; id.data[i+2] = v; id.data[i+3] = 60; } ng.putImageData(id, 0, 0);
  let k = 0; const paint = () => { k++; const q = g.createLinearGradient(0, 0, w, h); q.addColorStop(0, 'hsl(' + (k*7%360) + ',60%,40%)'); q.addColorStop(.5, 'hsl(' + (k*7+120)%360 + ',50%,55%)'); q.addColorStop(1, '#101820'); g.fillStyle = q; g.fillRect(0,0,w,h);
    for (let i = 0; i < 40; i++) { g.fillStyle = 'hsla(' + (i*37%360) + ',70%,60%,.5)'; g.beginPath(); g.arc((i*211 + k*9) % w, (i*157) % h, 30 + i*3, 0, 7); g.fill(); }
    g.fillStyle = g.createPattern(n, 'repeat'); g.fillRect(0,0,w,h); g.fillStyle = '#fff'; g.font = (h/12) + 'px sans-serif'; g.fillText('frame ' + k, w/10, h/2); };
  paint(); const rec = new MediaRecorder(c.captureStream(fps), { mimeType: 'video/webm;codecs=vp8', videoBitsPerSecond: 12e6 }); const chunks = []; rec.ondataavailable = (e) => chunks.push(e.data);
  const stopped = new Promise((r) => (rec.onstop = r)); rec.start(); const t = setInterval(paint, 1000 / fps); await new Promise((r) => setTimeout(r, secs * 1000)); clearInterval(t); rec.stop(); await stopped;
  const v = document.querySelector('video'); v.style.cssText = 'width:640px;height:360px'; v.muted = true; v.loop = true;
  const loaded = new Promise((r) => (v.onloadeddata = r)); v.src = URL.createObjectURL(new Blob(chunks, { type: 'video/webm' })); await loaded; await v.play(); await new Promise((r) => setTimeout(r, 300)); return [v.videoWidth, v.videoHeight]; }`;
/** 页面里：让主线程忙。pattern：[占多少毫秒, ...]，gap：歇多少毫秒 */
export const setBusy = `(pattern, gap) => { window.__busy = Symbol(); const me = window.__busy; if (!pattern) return; let i = 0; const w = () => { if (window.__busy !== me) return; const t = performance.now(), d = pattern[i++ % pattern.length]; while (performance.now() - t < d); setTimeout(w, gap); }; setTimeout(w, 0); }`;
/** 2026-12-30 在用户的电脑上打开 YouTube 首页时量到的一串长任务（毫秒） */
export const YT_LOAD = [96, 53, 848, 56, 52, 297, 731, 94, 114, 178, 65, 54, 54, 72, 63];
/** 侧边栏里：装上计时 */
export const panelHooks = `() => { const now = () => performance.timeOrigin + performance.now(); const L = (window.__log = []); const mark = (k) => L.push([k, now()]);
  addEventListener('pointerdown', (e) => e.target.closest?.('[data-testid=clip-capture]') && mark('down'), true);
  addEventListener('click', (e) => e.target.closest?.('[data-testid=clip-capture]') && mark('click'), true);
  const ac = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (/\\.png$/.test(this.download)) mark('saved'); return ac.call(this); };
  const cw = navigator.clipboard.write.bind(navigator.clipboard); navigator.clipboard.write = (items) => { const p = window.__slowClip ? Promise.all([cw(items), items[0].getType?.('image/png').catch(()=>0).then(() => new Promise((r) => setTimeout(r, window.__slowClip)))]) : cw(items); p.then(() => mark('clip'), () => mark('clipfail')); return p.then(() => undefined); };
  const btn = () => document.querySelector('[data-testid=clip-capture]'); let was; const poll = () => { const b = btn(); const s = b ? (b.disabled ? 'off' : 'on') : 'none'; if (s !== was) { mark('btn-' + s); was = s; } if (document.querySelector('[data-testid=clip-capture-saved]')) { if (!window.__ui) { window.__ui = true; mark('ui-saved'); } } else window.__ui = false; }; new MutationObserver(poll).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true }); poll(); }`;
export function summarize(log, cap, t0key) {
  const t0 = log.find(([k]) => k === t0key)?.[1];
  const rel = (k) => { const e = log.find(([x, t]) => x === k && t >= t0); return e ? Math.round(e[1] - t0) : null; };
  const marks = (cap || '').split(';').filter(Boolean).map((x) => x.split('=')).map(([k, t]) => [k, Number(t)]).filter(([, t]) => t >= t0 - 1);
  const m = (k) => { const e = marks.find(([x]) => x === k); return e ? Math.round(e[1] - t0) : null; };
  const lastOff = log.filter(([k, t]) => k === 'btn-off' && t >= t0)[0];
  const on = lastOff ? log.filter(([k, t]) => k === 'btn-on' && t > lastOff[1]).at(-1) : null;
  return { frame: m('draw'), encodeStart: m('toBlob'), encoded: m('encoded'), read: m('read'), saved: rel('saved'), clip: rel('clip'), again: on ? Math.round(on[1] - t0) : lastOff ? null : 0, ui: rel('ui-saved') };
}
