'use strict';

// PR #87 review D2 siblings: with redaction on, source de-dup must neither
// merge distinct sources nor list one source twice, whatever part of the
// source the redaction hit, and Markdown keeps the marker as "[redacted]".

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, jsonRes } = require('../helpers/harness');

const exportWith = async (gmStore, format, citations) => {
  const chat = {
    uuid: '11111111-1111-4111-8111-111111111111', name: 'c', current_leaf_message_uuid: 'm1',
    chat_messages: [{ uuid: 'm1', parent_message_uuid: '00000000-0000-4000-8000-000000000000', sender: 'assistant',
      created_at: '2030-01-01T00:00:00Z', content: citations.map((c, i) => ({ type: 'text', text: `T${i}.`, citations: [c] })) }],
  };
  const env = load({
    pathname: `/chat/${chat.uuid}`, gmStore,
    fetch: async (url) => (url.endsWith('/usage') ? jsonRes(500, {}) : jsonRes(200, structuredClone(chat))),
  });
  await env.api.startExport(format);
  return env.blobs[0].parts.join('');
};

test('pr87 D2: a title-only source whose title is redacted is listed once when cited twice', async () => {
  const cite = { title: 'Mail ann@ex.org' };
  const page = await exportWith({ redactEmails: true }, 'html', [cite, cite]);
  assert.equal((page.match(/<li>Mail \[redacted\]<\/li>/g) ?? []).length, 1, page);
});

test('pr87 D2: distinct titles behind redacted urls stay listed, repeats of each are merged', async () => {
  const a = { url: 'https://ex.org/a', title: 'Alpha' };
  const b = { url: 'https://ex.org/b', title: 'Beta' };
  const page = await exportWith({ redactUrls: true }, 'html', [a, b, a, b]);
  assert.equal((page.match(/<li>Alpha: \[redacted\]<\/li>/g) ?? []).length, 1, page);
  assert.equal((page.match(/<li>Beta: \[redacted\]<\/li>/g) ?? []).length, 1, page);
});

test('pr87 D2: Markdown sources keep "[redacted]" but it never becomes a link or definition', async () => {
  const md = await exportWith({ redactEmails: true }, 'md', [{ title: 'ann@ex.org: x' }, { title: 'bob@ex.org(y)' }]);
  assert.ok(md.includes('1. [redacted]\\: x'), md);
  assert.ok(md.includes('2. [redacted]\\(y)'), md);
});
