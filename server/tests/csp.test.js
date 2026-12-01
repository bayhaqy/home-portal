'use strict';
// Run: node --test server/tests/csp.test.js  (needs Node type stripping for the .ts import; falls back to skip)
const test = require('node:test');
const assert = require('node:assert/strict');

// Transpile the TS sources (csp.ts + captcha.ts) to CommonJS in a temp dir, then load.
let buildCsp = null;
try {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const ts = require('typescript');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'csp-test-'));
  for (const f of ['csp', 'captcha']) {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'lib', f + '.ts'), 'utf8');
    fs.writeFileSync(path.join(out, f + '.js'), ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText);
  }
  ({ buildCsp } = require(path.join(out, 'csp.js')));
} catch (e) {
  console.error('csp test setup failed:', e.message);
}
const CF = 'https://challenges.cloudflare.com';
const KEYS = ['TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY', 'HOME_CAPTCHA_ENFORCE'];
function withEnv(env, fn) {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, env);
  try { return fn(); } finally { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
}
const dir = (csp, name) => csp.split('; ').find((d) => d.startsWith(name + ' ')) || '';

test('buildCsp: no Cloudflare origin without keys', () => {
  withEnv({}, () => { assert.ok(!buildCsp(undefined, true).includes(CF)); });
  withEnv({ TURNSTILE_SITE_KEY: 's' }, () => { assert.ok(!buildCsp(undefined, true).includes(CF)); });
});

test('buildCsp: keys add Cloudflare to script/frame/connect (legacy + nonce + api)', () => {
  withEnv({ TURNSTILE_SITE_KEY: 's', TURNSTILE_SECRET_KEY: 'k' }, () => {
    for (const csp of [buildCsp(undefined, true), buildCsp('abc'), buildCsp()]) {
      for (const d of ['script-src', 'frame-src', 'connect-src']) assert.ok(dir(csp, d).includes(CF), d);
      assert.ok(!dir(csp, 'img-src').includes(CF));
    }
    assert.ok(dir(buildCsp(undefined, true), 'script-src').includes("'unsafe-inline'"));
    assert.ok(dir(buildCsp('abc'), 'script-src').includes("'nonce-abc'"));
  });
});

test('buildCsp: HOME_CAPTCHA_ENFORCE=0 disables', () => {
  withEnv({ TURNSTILE_SITE_KEY: 's', TURNSTILE_SECRET_KEY: 'k', HOME_CAPTCHA_ENFORCE: '0' }, () => {
    assert.ok(!buildCsp(undefined, true).includes(CF));
  });
});
