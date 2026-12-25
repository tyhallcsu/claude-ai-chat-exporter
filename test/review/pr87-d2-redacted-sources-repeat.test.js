'use strict';

// PR #87 review D2: the D1 fix skips de-duplication for every source whose key
// contains "[redacted]", so with URL redaction on, one source cited several
// times (the usual web-search answer) is listed once per citation, while the
// same chat exported without redaction lists it once.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, jsonRes } = require('../helpers/harness');

const exportWith = async (gmStore, format) => {
  const cite = { url: 'https://ex.org/a', title: 'Alpha' };
  const chat = {
    uuid: '11111111-1111-4111-8111-111111111111', name: 'c', current_leaf_message_uuid: 'm1',
    chat_messages: [{ uuid: 'm1', parent_message_uuid: '00000000-0000-4000-8000-000000000000', sender: 'assistant',
      created_at: '2030-01-01T00:00:00Z', content: [
        { type: 'text', text: 'One.', citations: [cite] },
        { type: 'text', text: 'Two.', citations: [cite] },
        { type: 'text', text: 'Three.', citations: [cite] }] }],
  };
  const env = load({
    pathname: `/chat/${chat.uuid}`, gmStore,
    fetch: async (url) => (url.endsWith('/usage') ? jsonRes(500, {}) : jsonRes(200, structuredClone(chat))),
  });
  await env.api.startExport(format);
  return env.blobs[0].parts.join('');
};

test('pr87 D2: one source cited three times is listed once without redaction (baseline)', async () => {
  const page = await exportWith({}, 'html');
  assert.equal((page.match(/<li>/g) ?? []).length, 1, page);
});

test('pr87 D2: one source cited three times is still listed once with URL redaction on (HTML)', async () => {
  const page = await exportWith({ redactUrls: true }, 'html');
  assert.doesNotMatch(page, /ex\.org/);
  assert.equal((page.match(/<li>Alpha: \[redacted\]<\/li>/g) ?? []).length, 1, page);
});

test('pr87 D2: one source cited three times is still listed once with URL redaction on (Markdown)', async () => {
  const md = await exportWith({ redactUrls: true }, 'md');
  assert.ok(md.includes('1. Alpha: [redacted]'), md);
  assert.doesNotMatch(md, /\n2\. /, md);
});
