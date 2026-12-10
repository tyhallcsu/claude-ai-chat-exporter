'use strict';

// #23 selected export and #39 project bulk export live side by side after the
// replay onto main. Synthetic fixtures only.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, jsonRes, fixture } = require('./helpers/harness');

const PROJECT = '11111111-2222-4333-8444-555555555555';
const PANEL_ID = 'tyhallcsu-claude-exporter-panel';

test('#23 + #39 project page panel offers both Select messages and project export', () => {
  const e = load({ pathname: `/project/${PROJECT}` });
  e.api.togglePanel();
  const panel = e.ctx.document.getElementById(PANEL_ID);
  const nodes = e.walk(panel);
  assert.ok(nodes.some((n) => n.className?.includes('tce-select-open')), 'select button');
  assert.ok(nodes.some((n) => n.className === 'tce-project'), 'project button');
});

test('#23 + #39 project JSON export carries no selection field', async () => {
  const list = fixture('project-conversations.json');
  const e = load({
    pathname: `/project/${PROJECT}`, fakeClock: true,
    fetch: async (url) => {
      if (url.endsWith(`/projects/${PROJECT}/conversations`)) return jsonRes(200, list);
      const m = url.match(/chat_conversations\/([^?]+)\?/);
      if (!m) return jsonRes(404, {});
      return jsonRes(200, {
        uuid: m[1], name: 'Synthetic', current_leaf_message_uuid: 'm2',
        chat_messages: [
          { uuid: 'm1', parent_message_uuid: null, sender: 'human', index: 0, content: [{ type: 'text', text: 'Q' }] },
          { uuid: 'm2', parent_message_uuid: 'm1', sender: 'assistant', index: 1, content: [{ type: 'text', text: 'A' }] },
        ],
      });
    },
  });
  const manifest = await e.api.startProjectExport('json');
  assert.equal(manifest.failed, 0);
  const first = JSON.parse(e.blobs[0].parts.join(''));
  assert.equal('selection' in first, false);
  assert.equal(first.messages.length, 2);
});
