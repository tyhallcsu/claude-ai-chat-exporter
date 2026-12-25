'use strict';

// Review of PR #81: one chat too large for the remaining ZIP budget must not
// stop smaller later chats that still fit. Synthetic data only.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, jsonRes, fixture } = require('./helpers/harness');

const PROJECT = '11111111-2222-3333-4444-555555555555';

test('an oversize chat does not stop later chats that still fit in the ZIP', async () => {
  const list = fixture('project-conversations.json');
  const big = list.data[0].uuid;
  const env = load({
    pathname: `/project/${PROJECT}`, fakeClock: true, title: 'Synthetic Project - Claude',
    gmStore: { projectZip: true, format: 'markdown' },
    fetch: async (url) => {
      if (url.endsWith(`/projects/${PROJECT}/conversations`)) return jsonRes(200, list);
      const m = url.match(/chat_conversations\/([^?]+)\?/);
      if (!m) return jsonRes(404, {});
      const entry = list.data.find((c) => c.uuid === m[1]);
      const body = m[1] === big ? 'x'.repeat(100000) : `Q ${entry.name}`;
      return jsonRes(200, {
        uuid: m[1], name: entry.name, current_leaf_message_uuid: 'm1',
        chat_messages: [{
          uuid: 'm1', parent_message_uuid: null, sender: 'human', index: 0,
          content: [{ type: 'text', text: body }],
        }],
      });
    },
  });
  const manifest = await env.api.startProjectExport(null, null, { zipBudget: 50000 });
  const statuses = manifest.chats.map((c) => c.status);
  assert.equal(statuses[0] === 'ok', false, 'the oversize chat is not exported');
  // Before this PR the oversize chat failed and the batch carried on.
  assert.deepEqual(statuses.slice(1), statuses.slice(1).map(() => 'ok'), JSON.stringify(manifest.chats));
  assert.equal(manifest.exported, manifest.chats.length - 1);
});
