'use strict';
// Pure validators for server/hermes-browser.js (no I/O, unit-tested).

const TARGET_ID = /^[A-Za-z0-9_-]{1,64}$/;

function validTargetId(id) {
  return typeof id === 'string' && TARGET_ID.test(id);
}

/** Emulated viewport from the client: ints, bounded. null = no emulation. */
function parseViewport(vp) {
  if (!vp || typeof vp !== 'object') return null;
  const w = Math.round(Number(vp.w));
  const h = Math.round(Number(vp.h));
  if (!Number.isFinite(w) || !Number.isFinite(h)) return null;
  if (w < 240 || w > 2560 || h < 240 || h > 2560) return null;
  const d = Number(vp.dsf);
  const dsf = Number.isFinite(d) ? Math.round(Math.min(2, Math.max(1, d)) * 100) / 100 : 1;
  return { w, h, mobile: vp.mobile === true, dsf };
}

/** Screencast frame cap requested by a viewer: ints in [320..2560] x [240..2560]. */
function parseFrameCap(w, h) {
  const cl = (v, lo, hi, def) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
  };
  return { w: cl(w, 320, 2560, 1280), h: cl(h, 240, 2560, 800) };
}

/** Only http/https; returns the normalised URL or null. */
function parseHttpUrl(s) {
  if (typeof s !== 'string' || s.length > 2000) return null;
  let u;
  try { u = new URL(s); } catch (_) { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  return u.toString();
}

/** Host only (never path/query) for audit lines. */
function auditHost(s) {
  try { return new URL(s).host.slice(0, 120) || '-'; } catch (_) { return '-'; }
}

module.exports = { validTargetId, parseViewport, parseFrameCap, parseHttpUrl, auditHost };
