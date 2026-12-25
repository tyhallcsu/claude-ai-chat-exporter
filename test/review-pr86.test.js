'use strict';

// Review of PR #86: a single-chat export retries a brief 429 once before the
// copy-button fallback. A scheduled-task chat (REST 404) gets its 429 from the
// RPC route; the batch path already treats that as a 429 and backs off
// (fetchProjectChat), so the single export must retry it too. Synthetic data only.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, jsonRes, fixture } = require('./helpers/harness');

const CHAT_PATH = '/chat/0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b';
const RPC = '/claudeai-rpc/anthropic.bard.api.v1alpha.ConversationService/';

test('single export: REST 404 then RPC 429 is retried once, like the batch path', async () => {
  let rest = 0;
  const env = load({
    pathname: CHAT_PATH, fakeClock: true,
    fetch: async (url) => {
      if (url.startsWith(RPC)) return jsonRes(429, { code: 'resource_exhausted' });
      if (/chat_conversations\//.test(url)) return ++rest === 1 ? jsonRes(404, {}) : jsonRes(200, fixture('owned-branched.json'));
      return jsonRes(404, {});
    },
  });
  const loaded = await env.api.loadThread({ textContent: '' });
  assert.equal(rest, 2, 'the RPC 429 was not retried');
  assert.notEqual(loaded.source, 'copy-button fallback');
});
