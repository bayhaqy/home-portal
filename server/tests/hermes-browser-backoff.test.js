'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('pollDelay backs off exponentially and caps', () => {
  const { _test } = require('../hermes-browser');
  assert.equal(_test.pollDelay(0), 1500);
  assert.equal(_test.pollDelay(1), 3000);
  assert.equal(_test.pollDelay(2), 6000);
  assert.equal(_test.pollDelay(50), 30000);
});
