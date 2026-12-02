'use strict';
// Run: node --test server/tests/hermes-browser.test.js
// Pure logic of the Hermes browser panel: zoom/pan/pinch, coordinate mapping,
// viewport selection, URL normalisation and the server-side validators.
const test = require('node:test');
const assert = require('node:assert/strict');
const v = require('../../src/lib/browser-view.ts');
const u = require('../hermes-browser-util');

const box = { w: 400, h: 600 };
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('clampZoom bounds and NaN', () => {
  assert.equal(v.clampZoom(0.2), 1);
  assert.equal(v.clampZoom(99), v.ZOOM_MAX);
  assert.equal(v.clampZoom(NaN), 1);
  assert.equal(v.clampZoom(2.5), 2.5);
});

test('fitSize contains the frame', () => {
  const f = v.fitSize(400, 600, 390, 844);
  close(f.h, 600);
  assert.ok(f.w < 400);
  const g = v.fitSize(400, 600, 1280, 720);
  close(g.w, 400);
  assert.deepEqual(v.fitSize(0, 600, 10, 10), { w: 0, h: 0 });
});

test('clampView centres when smaller and bounds when larger', () => {
  const fit = v.fitSize(box.w, box.h, 1280, 720); // 400 x 225
  const c = v.clampView({ z: 1, tx: 50, ty: 50 }, box, fit);
  close(c.tx, 0);
  close(c.ty, (600 - 225) / 2);
  const big = v.clampView({ z: 3, tx: 100, ty: 100 }, box, fit);
  close(big.tx, 0); // cannot pan past left edge
  const far = v.clampView({ z: 3, tx: -9999, ty: 0 }, box, fit);
  close(far.tx, 400 - 1200);
});

test('zoomAround keeps the anchor point fixed', () => {
  const fit = { w: 400, h: 600 };
  const start = v.fitView(box, fit);
  const ax = 300;
  const ay = 200;
  const next = v.zoomAround(start, 2, ax, ay, box, fit);
  // content point under the anchor before: (300,200) at z=1; after must be the same
  close((ax - next.tx) / next.z, 300);
  close((ay - next.ty) / next.z, 200);
  assert.equal(next.z, 2);
  const back = v.zoomAround(next, 1, ax, ay, box, fit);
  close(back.tx, 0);
  close(back.ty, 0);
});

test('zoomAround clamps at the limits', () => {
  const fit = { w: 400, h: 600 };
  const start = v.fitView(box, fit);
  assert.equal(v.zoomAround(start, 50, 10, 10, box, fit).z, v.ZOOM_MAX);
  assert.equal(v.zoomAround(start, 0.1, 10, 10, box, fit).z, 1);
});

test('pinch scales by ratio and follows the midpoint', () => {
  const fit = { w: 400, h: 600 };
  const startView = v.fitView(box, fit);
  const start = { dist: 100, mx: 200, my: 300, view: startView };
  const same = v.pinchView(start, 100, 200, 300, box, fit);
  close(same.z, 1);
  const out = v.pinchView(start, 250, 200, 300, box, fit);
  close(out.z, 2.5);
  close((200 - out.tx) / out.z, 200); // anchor stays under the fingers
  const panned = v.pinchView(start, 200, 150, 300, box, fit); // z=2, midpoint moved left 50
  close(panned.z, 2);
  close((150 - panned.tx) / panned.z, 200);
});

test('actualZoom gives 1:1 and is clamped', () => {
  close(v.actualZoom({ w: 300, h: 600 }, 390), 1.3);
  assert.equal(v.actualZoom({ w: 100, h: 100 }, 1280), v.ZOOM_MAX);
  assert.equal(v.actualZoom({ w: 0, h: 0 }, 1280), 1);
});

test('clientToPage maps through zoom/pan (rect already transformed)', () => {
  const meta = { w: 390, h: 844 };
  // unzoomed canvas 195x422 at (10, 20): centre -> (195, 422)
  assert.deepEqual(v.clientToPage(10 + 97.5, 20 + 211, { left: 10, top: 20, width: 195, height: 422 }, meta), { x: 195, y: 422 });
  // zoomed 3x, panned: rect left=-100 top=-50 width 585 height 1266; point (95, 583) -> page (130, 422)
  const p = v.clientToPage(95, 583, { left: -100, top: -50, width: 585, height: 1266 }, meta);
  assert.deepEqual(p, { x: 130, y: 422 });
  assert.equal(v.clientToPage(5, 5, { left: 10, top: 20, width: 195, height: 422 }, meta), null);
  assert.deepEqual(v.clientToPage(5, 5, { left: 10, top: 20, width: 195, height: 422 }, meta, true), { x: -10, y: -30 });
  assert.equal(v.clientToPage(1, 1, { left: 0, top: 0, width: 0, height: 0 }, meta), null);
});

test('zoom + mapping end to end hits the same page point', () => {
  const frame = { w: 390, h: 844 };
  const fit = v.fitSize(box.w, box.h, frame.w, frame.h);
  const view = v.zoomAround(v.fitView(box, fit), 3, 200, 300, box, fit);
  const rect = { left: view.tx, top: view.ty, width: fit.w * view.z, height: fit.h * view.z };
  const page = v.clientToPage(200, 300, rect, frame);
  const unzoomedRect = { left: (box.w - fit.w) / 2, top: 0, width: fit.w, height: fit.h };
  const before = v.clientToPage(200, 300, unzoomedRect, frame);
  assert.ok(Math.abs(page.x - before.x) <= 1 && Math.abs(page.y - before.y) <= 1);
});

test('viewportFor: modes', () => {
  assert.equal(v.viewportFor('native', 400, 600), null);
  assert.deepEqual(v.viewportFor('portrait', 1200, 600), { w: 390, h: 844, mobile: true });
  assert.deepEqual(v.viewportFor('landscape', 400, 600), { w: 1280, h: 720, mobile: false });
  // "Isi panel": page css size follows the panel (1 page px ~ 1 screen px), aspect preserved
  const a = v.viewportFor('auto', 400, 600);
  assert.deepEqual(a, { w: 400, h: 600, mobile: true });
  const b = v.viewportFor('auto', 1000, 500);
  assert.deepEqual(b, { w: 1000, h: 504, mobile: false });
  // big overlay => desktop layout, capped
  const big = v.viewportFor('auto', 2400, 1200);
  assert.equal(big.w, 1600);
  assert.equal(big.mobile, false);
  assert.ok(Math.abs(big.w / big.h - 2) < 0.02);
  // very narrow panel keeps a sane minimum width
  assert.equal(v.viewportFor('auto', 200, 500).w, 360);
  // degenerate box falls back to the preset
  assert.deepEqual(v.viewportFor('auto', 0, 0), { w: 1280, h: 720, mobile: false });
  // extreme aspect is clamped
  assert.equal(v.viewportFor('auto', 100, 3000).h, 2400);
  // tiny resizes do not change the emulated size (no relayout storm)
  const q1 = v.viewportFor('auto', 452, 603);
  const q2 = v.viewportFor('auto', 454, 601);
  assert.equal(q1.w, q2.w);
  assert.ok(Math.abs(q1.h - q2.h) <= 8);
});

test('auto viewport has the same aspect as the panel (no letterbox)', () => {
  for (const [w, h] of [[450, 700], [380, 640], [900, 500], [1500, 800], [820, 1100]]) {
    const vp = v.viewportFor('auto', w, h);
    const fit = v.fitSize(w, h, vp.w, vp.h);
    assert.ok(fit.w / w > 0.97 && fit.h / h > 0.97, w + 'x' + h + ' fit ' + fit.w + 'x' + fit.h);
  }
});

test('dsfFor: crisp when upscaled, bounded 1..2', () => {
  assert.equal(v.dsfFor(null, 400, 600, 2), 1);
  assert.equal(v.dsfFor({ w: 400, h: 600, mobile: true }, 400, 600, 1), 1);
  assert.equal(v.dsfFor({ w: 400, h: 600, mobile: true }, 400, 600, 2), 2);
  assert.equal(v.dsfFor({ w: 1280, h: 720, mobile: false }, 640, 360, 2), 1); // shown smaller: no benefit
  assert.equal(v.dsfFor({ w: 390, h: 844, mobile: true }, 1000, 1000, 3), 2); // dpr capped
  assert.equal(v.dsfFor({ w: 0, h: 0, mobile: false }, 400, 600, 2), 1);
});

test('frameRequest: panel physical pixels, bounded', () => {
  assert.deepEqual(v.frameRequest(450, 700, 1.25), { w: 563, h: 875 });
  assert.deepEqual(v.frameRequest(450, 700, 3), { w: 900, h: 1400 }); // dpr capped at 2
  assert.deepEqual(v.frameRequest(450, 700, 2, 2), { w: 1800, h: 2560 }); // zoom quality, capped
  assert.deepEqual(v.frameRequest(3000, 2000, 2), { w: 2560, h: 2560 });
  assert.deepEqual(v.frameRequest(0, 0, 1), { w: 800, h: 600 });
  assert.deepEqual(v.frameRequest(100, 100, 1), { w: 320, h: 240 });
});

test('fillRatio / shownScale describe the laptop screen in a narrow panel', () => {
  const laptop = { w: 2048, h: 1163.2 };
  const narrow = { w: 450, h: 700 };
  assert.ok(v.fillRatio(narrow, laptop) < 0.4);
  assert.ok(v.shownScale(narrow, laptop) < 0.25);
  const wide = { w: 1500, h: 860 };
  assert.ok(v.fillRatio(wide, laptop) > 0.95);
  assert.ok(Math.abs(v.shownScale({ w: 2048, h: 1200 }, laptop) - 1) < 1e-9);
  assert.equal(v.fillRatio({ w: 0, h: 0 }, laptop), 1);
});

test('mapping is exact for a fractional native frame letterboxed in a tall panel', () => {
  const frame = { w: 2048, h: 1163.2 };
  const b = { w: 450, h: 700 };
  const fit = v.fitSize(b.w, b.h, frame.w, frame.h);
  const view = v.fitView(b, fit);
  const rect = { left: 100 + view.tx, top: 50 + view.ty, width: fit.w, height: fit.h }; // panel at (100,50)
  // centre of the frame -> centre of the page
  const c = v.clientToPage(rect.left + rect.width / 2, rect.top + rect.height / 2, rect, frame);
  assert.deepEqual(c, { x: 1024, y: 582 });
  // top-left / bottom-right corners
  assert.deepEqual(v.clientToPage(rect.left, rect.top, rect, frame), { x: 0, y: 0 });
  assert.deepEqual(v.clientToPage(rect.left + rect.width, rect.top + rect.height, rect, frame), { x: 2048, y: 1163 });
  // the letterbox bars are outside the page
  assert.equal(v.clientToPage(rect.left + 10, rect.top - 5, rect, frame), null);
});

test('mapping stays exact after zoom in every mode (native, fill, presets)', () => {
  const b = { w: 450, h: 700 };
  const cases = [
    v.viewportFor('auto', b.w, b.h),
    v.viewportFor('portrait', b.w, b.h),
    v.viewportFor('landscape', b.w, b.h),
    { w: 2048, h: 1163.2 }, // native
  ];
  for (const frame of cases) {
    const fit = v.fitSize(b.w, b.h, frame.w, frame.h);
    const start = v.fitView(b, fit);
    // page point under a fixed screen point before zoom
    const ax = 225;
    const ay = 350;
    const r0 = { left: start.tx, top: start.ty, width: fit.w, height: fit.h };
    const before = v.clientToPage(ax, ay, r0, frame, true);
    const z = v.zoomAround(start, 3, ax, ay, b, fit);
    const r1 = { left: z.tx, top: z.ty, width: fit.w * z.z, height: fit.h * z.z };
    const after = v.clientToPage(ax, ay, r1, frame, true);
    assert.ok(Math.abs(before.x - after.x) <= 1 && Math.abs(before.y - after.y) <= 1, JSON.stringify(frame));
  }
});

test('resolveOrientation', () => {
  assert.equal(v.resolveOrientation('auto', 300, 500), 'portrait');
  assert.equal(v.resolveOrientation('auto', 500, 300), 'landscape');
  assert.equal(v.resolveOrientation('portrait', 500, 300), 'portrait');
});

test('normalizeUrlInput', () => {
  assert.equal(v.normalizeUrlInput('example.com/a'), 'https://example.com/a');
  assert.equal(v.normalizeUrlInput('http://x.test'), 'http://x.test');
  assert.equal(v.normalizeUrlInput('localhost:3000'), 'https://localhost:3000');
  assert.equal(v.normalizeUrlInput('javascript:alert(1)'), null);
  assert.equal(v.normalizeUrlInput('file:///c:/x'), null);
  assert.equal(v.normalizeUrlInput('  '), null);
  assert.equal(v.normalizeUrlInput('harga emas'), 'https://www.google.com/search?q=harga%20emas');
  assert.equal(v.normalizeUrlInput('kucing'), 'https://www.google.com/search?q=kucing');
});

test('tabLabel', () => {
  assert.equal(v.tabLabel({ title: ' Hai ', url: 'https://a.b' }), 'Hai');
  assert.equal(v.tabLabel({ title: '', url: 'about:blank' }), 'Tab baru');
  assert.equal(v.tabLabel({ title: '', url: 'https://www.canva.com/x?y=1' }), 'www.canva.com');
});

test('server validators: viewport', () => {
  assert.deepEqual(u.parseViewport({ w: 390.4, h: 844, mobile: true }), { w: 390, h: 844, mobile: true, dsf: 1 });
  assert.equal(u.parseViewport({ w: 400, h: 600, dsf: 1.25 }).dsf, 1.25);
  assert.equal(u.parseViewport({ w: 400, h: 600, dsf: 9 }).dsf, 2);
  assert.equal(u.parseViewport({ w: 400, h: 600, dsf: 0.2 }).dsf, 1);
  assert.equal(u.parseViewport({ w: 400, h: 600, dsf: 'x' }).dsf, 1);
  assert.equal(u.parseViewport({ w: 2560, h: 2560 }).w, 2560);
  assert.equal(u.parseViewport({ w: 10, h: 844 }), null);
  assert.equal(u.parseViewport({ w: 390, h: 99999 }), null);
  assert.equal(u.parseViewport({ w: 'a', h: 500 }), null);
  assert.equal(u.parseViewport(null), null);
  assert.equal(u.parseViewport({ w: 800, h: 600, mobile: 'yes' }).mobile, false);
});

test('server validators: frame cap', () => {
  assert.deepEqual(u.parseFrameCap(900, 700), { w: 900, h: 700 });
  assert.deepEqual(u.parseFrameCap(99999, 99999), { w: 2560, h: 2560 });
  assert.deepEqual(u.parseFrameCap(1, 1), { w: 320, h: 240 });
  assert.deepEqual(u.parseFrameCap('x', undefined), { w: 1280, h: 800 });
});

test('server validators: url is http(s) only', () => {
  assert.ok(u.parseHttpUrl('https://example.com/a?b=1'));
  assert.ok(u.parseHttpUrl('http://example.com'));
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'chrome://settings', 'data:text/html,hi', 'ftp://x', 'about:blank', '', 'not a url', 5, null]) {
    assert.equal(u.parseHttpUrl(bad), null, String(bad));
  }
  assert.equal(u.parseHttpUrl('https://a.b/' + 'x'.repeat(2100)), null);
});

test('server validators: target id and audit host', () => {
  assert.equal(u.validTargetId('ABC-123_x'), true);
  for (const bad of ['', '../x', 'a/b', 'a b', 'x'.repeat(65), 5, null]) assert.equal(u.validTargetId(bad), false);
  assert.equal(u.auditHost('https://user:pw@example.com:8080/secret?token=1'), 'example.com:8080');
  assert.equal(u.auditHost('nope'), '-');
});

test('blank-tab sweeper: closes stale blank tabs, keeps real pages and the last tab', () => {
  const { pickBlankTabsToClose } = require('../hermes-browser')._test;
  const seen = new Map();
  const tabs = [
    { id: 'A', url: 'https://example.com/' },
    { id: 'B', url: 'chrome://newtab/' },
    { id: 'C', url: 'about:blank' },
  ];
  assert.deepEqual(pickBlankTabsToClose(tabs, seen), []); // first sweep: nothing yet (might be about to navigate)
  assert.deepEqual(pickBlankTabsToClose(tabs, seen).sort(), ['B', 'C']); // second sweep: both are stale
  const onlyBlank = [{ id: 'X', url: 'chrome://newtab/' }, { id: 'Y', url: 'chrome://newtab/' }, { id: 'Z', url: 'chrome://newtab/' }];
  const s2 = new Map();
  pickBlankTabsToClose(onlyBlank, s2);
  assert.equal(pickBlankTabsToClose(onlyBlank, s2).length, 2); // one blank tab is always kept
  assert.deepEqual(pickBlankTabsToClose([{ id: 'X', url: 'chrome://newtab/' }], new Map(), 1), []);
});
