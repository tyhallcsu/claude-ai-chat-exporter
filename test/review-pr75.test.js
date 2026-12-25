'use strict';

// Review of PR #75: matching e.code === 'KeyE' for Alt+Shift+E also catches
// keys that type a real letter. On the Polish layouts (macOS Polish Pro
// Option+Shift+E, Windows Polish Programmers AltGr+Shift+E) that key types
// 'Ę'; the handler now swallows it (preventDefault) and starts an export.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { load, jsonRes } = require('./helpers/harness');

const CHAT = '00000000-0000-4000-8000-0000000000ee';
const SRC = path.join(__dirname, '..', 'claude-ai-chat-exporter.user.js');
function withInit(fn) {
  const real = fs.readFileSync;
  fs.readFileSync = function (file, ...rest) {
    const out = real.call(this, file, ...rest);
    return file === SRC ? out.replace('setTimeout(init, 600);', 'globalThis.__init = init; setTimeout(init, 600);') : out;
  };
  try { return fn(); } finally { fs.readFileSync = real; }
}

test('PR75: typing capital Ę (Polish layouts, KeyE with Alt/AltGr+Shift) is not swallowed as the export shortcut', async () => {
  for (const evt of [
    { altKey: true, shiftKey: true, ctrlKey: false, key: 'Ę', code: 'KeyE' }, // macOS Polish Pro
    { altKey: true, shiftKey: true, ctrlKey: true, key: 'Ę', code: 'KeyE' },  // Windows AltGr
  ]) {
    const env = withInit(() => load({ pathname: `/chat/${CHAT}`, fetch: async () => jsonRes(200, {}) }));
    const keys = [];
    env.ctx.window.addEventListener = (type, fn) => { if (type === 'keydown') keys.push(fn); };
    env.ctx.__init();
    await new Promise((r) => setTimeout(r, 0));
    const before = env.fetchCalls.length;
    let prevented = false;
    keys[0]({ ...evt, preventDefault() { prevented = true; } });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(prevented, false, `typing ${evt.key} (ctrl=${evt.ctrlKey}) was blocked`);
    assert.equal(env.fetchCalls.length, before, `typing ${evt.key} (ctrl=${evt.ctrlKey}) started an export`);
  }
});
