'use strict';

// Reviewer proofs for PR 48 (usage bridge).

const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/harness');

const PANEL_ID = 'tyhallcsu-claude-exporter-panel';

// D1: the tracker token is saved only on 'change'. Typing or pasting fires
// 'input'; closing the panel with Escape or an outside click removes the
// focused input, and a removed element never fires 'change'. The pasted
// token is lost and the bridge silently stays off.
test('D1 tracker token pasted then panel closed (Escape / outside click) is saved', () => {
  const env = load({ gmStore: { sendUsageToTracker: true } });
  env.api.togglePanel();
  const panel = env.ctx.document.getElementById(PANEL_ID);
  const input = env.walk(panel).find((n) => n.tagName === 'INPUT' && n.className === 'tce-token');
  assert.ok(input, 'token input rendered');
  input.value = 'tok-123';
  input.dispatch('input');
  env.api.togglePanel(); // panel removed while the input still has focus: no 'change'
  assert.equal(env.api.prefs.trackerToken, 'tok-123', 'pasted token was dropped on close');
  assert.equal(env.store.get('trackerToken'), 'tok-123');
});
