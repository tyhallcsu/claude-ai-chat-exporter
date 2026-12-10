'use strict';

// PR 53 review D1: issue #24 requires the ZIP to avoid storing signed URLs.
// With format=json the export file inside the ZIP carries raw files_v2
// objects, so a signed preview/thumbnail URL from the API ends up in the archive.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, jsonRes, fixture } = require('../helpers/harness');

test('PR53 D1: JSON-format ZIP contains no signed attachment URLs', async () => {
  const conv = fixture('owned-branched.json');
  for (const m of conv.chat_messages) {
    if (m.files_v2) m.files_v2 = m.files_v2.map((f) => ({
      ...f,
      preview_url: 'https://files.example.invalid/preview?X-Amz-Signature=SIGNEDSECRET',
      thumbnail_url: 'https://files.example.invalid/thumb?sig=SIGNEDSECRET',
    }));
  }
  const env = load({
    pathname: '/chat/conv-1', gmStore: { zipArchive: true, format: 'json' },
    fetch: async (url) => (url.includes('chat_conversations/conv-1') ? jsonRes(200, conv) : jsonRes(404, {})),
  });
  await env.api.startExport();
  assert.equal(env.downloads.length, 1);
  assert.match(env.downloads[0].filename, /\.zip$/);
  const bytes = Buffer.from(env.blobs[0].parts[0]);
  const archive = bytes.toString('latin1');
  assert.doesNotMatch(archive, /SIGNEDSECRET|https?:\/\/files\.example/, 'signed URL stored in the ZIP');
});
