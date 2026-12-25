'use strict';

// PR #87 review D1: with URL redaction on, every cited URL becomes
// "[redacted]", and the de-dup key then merges distinct sources into one,
// so later sources (their titles) vanish from the export.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, jsonRes } = require('../helpers/harness');

test('pr87 D1: redacted urls do not collapse distinct cited sources', async () => {
  const chat = {
    uuid: '11111111-1111-4111-8111-111111111111', name: 'c', current_leaf_message_uuid: 'm1',
    chat_messages: [{ uuid: 'm1', parent_message_uuid: '00000000-0000-4000-8000-000000000000', sender: 'assistant',
      created_at: '2030-01-01T00:00:00Z', content: [{ type: 'text', text: 'X and Y.', citations: [
        { url: 'https://ex.org/a', title: 'Alpha' }, { url: 'https://ex.org/b', title: 'Beta' }] }] }],
  };
  const env = load({
    pathname: `/chat/${chat.uuid}`, gmStore: { redactUrls: true },
    fetch: async (url) => (url.endsWith('/usage') ? jsonRes(500, {}) : jsonRes(200, structuredClone(chat))),
  });
  await env.api.startExport('html');
  const page = env.blobs[0].parts.join('');
  assert.doesNotMatch(page, /ex\.org/);
  assert.ok(page.includes('<li>Alpha: [redacted]</li>'), page);
  assert.ok(page.includes('<li>Beta: [redacted]</li>'), 'second source "Beta" was dropped by de-dup');
});
