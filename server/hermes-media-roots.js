'use strict';
// Single source of truth for WHERE Hermes writes media the portal may serve (and now delete) and
// WHICH extensions count as media. Used by src/app/api/hermes/media/route.ts (serve + DELETE) and by
// server/hermes-media-cleanup.js (auto cleanup). Paths are relative to the Hermes home.
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOTS = [
  'image_cache',
  'audio_cache',
  'video_cache',
  'images',
  'browser_screenshots',
  'temp_vision_images',
  path.join('cache', 'images'),
  path.join('cache', 'audio'),
  path.join('cache', 'videos'),
  path.join('cache', 'screenshots'),
  path.join('cache', 'computer_use'),
  path.join('cache', 'vision'),
  path.join('cache', 'scratch'),
  path.join('cache', 'documents'),
];

// extension -> content type (no SVG/HTML: never anything a browser can execute)
const TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.bmp': 'image/bmp', '.avif': 'image/avif', '.pdf': 'application/pdf', '.csv': 'text/csv; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.markdown': 'text/markdown; charset=utf-8',
  '.ogv': 'video/ogg', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.oga': 'audio/ogg',
  '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac', '.mp4': 'video/mp4', '.webm': 'video/webm',
};

/** Real (realpath'ed) absolute roots that currently exist. */
function allowedRoots(home, { browserHarness = true } = {}) {
  const out = [];
  for (const r of ROOTS) {
    try { out.push(fs.realpathSync.native(path.join(home, r))); } catch (_) { /* root does not exist */ }
  }
  if (browserHarness) {
    try { out.push(fs.realpathSync.native(path.join(os.homedir(), '.config', 'browser-harness', 'tmp'))); } catch (_) { /* absent */ }
  }
  return out;
}

module.exports = { ROOTS, TYPES, allowedRoots };
