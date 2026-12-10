'use strict';

// PR 55 D1 (reviewer proof): issue #25 requires an explicit destination
// format for a batch export. The "Batch export…" dialog (also opened straight
// from the userscript menu) shows no format at all and exports silently in
// whatever format pref was saved last (here JSON).

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, jsonRes } = require('../helpers/harness');

const BATCH_ID = 'tyhallcsu-claude-exporter-batch';

test('PR 55 D1: batch dialog lets the user see/choose the destination format', async () => {
  const env = load({
    pathname: '/new', fakeClock: true, gmStore: { format: 'json' },
    fetch: async (url) => {
      if (url.includes('/chat_conversations_v2?')) return jsonRes(200, { data: [{ uuid: 'aaaaaaaa-1', name: 'One' }] });
      return jsonRes(404, {});
    },
  });
  await env.api.openBatchDialog();
  const dlg = env.ctx.document.getElementById(BATCH_ID);
  assert.ok(dlg, 'dialog rendered');
  const nodes = env.walk(dlg);
  const formatControl = nodes.some((n) => n.tagName === 'SELECT' ||
    (n.tagName === 'INPUT' && n.type === 'radio') ||
    (n.getAttribute?.('role') === 'radiogroup'));
  const formatNamed = nodes.some((n) => /\b(json|markdown|html)\b/i.test(String(n.textContent ?? '')) &&
    !/\.(md|json|html)\b/.test(String(n.textContent ?? '')));
  assert.ok(formatControl || formatNamed,
    'batch dialog neither offers nor names the export format; export silently uses the saved pref');
});
