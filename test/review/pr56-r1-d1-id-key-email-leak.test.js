'use strict';

// PR 56 R1-D1 (reviewer proof): with "Emails" redaction on, an email stored
// under an *_id key inside tool input survives into the export. Google
// Calendar ids are email addresses (tool_use input { calendar_id: "a@b" }),
// but REDACT_SKIP_KEY skips any key ending in _id at any depth, including
// arbitrary tool input, so the address is printed verbatim in Markdown/JSON.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('../helpers/harness');

test('PR 56 R1-D1: emails under *_id keys in tool input are redacted', () => {
  const { api } = load({ fakeClock: true });
  const rules = api.redactionRules({ redactEmails: true, redactPhones: false, redactUrls: false, redactCustom: '' });
  const thread = [{
    uuid: '00000000-0000-4000-8000-000000000001', sender: 'assistant', created_at: '2030-01-01T10:00:00Z',
    content: [{ type: 'tool_use', id: 'toolu_01', name: 'list_events', input: { calendar_id: 'ada@example.com' } }],
  }];
  const { thread: t, meta } = api.prepareExport(thread, { title: 'x', url: null }, rules);
  for (const format of ['markdown', 'json']) {
    const out = api.renderExport(t, meta, {}, format).content;
    assert.ok(!out.includes('ada@example.com'), `${format} leaked the email`);
  }
});
