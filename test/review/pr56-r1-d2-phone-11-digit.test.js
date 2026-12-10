'use strict';

// PR 56 R1-D2 (reviewer proof): with "Phone numbers" redaction on, a North
// American number written as 11 digits with the leading 1 and no separators
// (15550100199, the E.164 form without "+") is left in the export, although
// the 10-digit form (5550100199) and "+15550100199" are both redacted.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('../helpers/harness');

test('PR 56 R1-D2: phone redaction covers 1NXXNXXXXXX', () => {
  const { api } = load();
  const rules = api.redactionRules({ redactEmails: false, redactPhones: true, redactUrls: false, redactCustom: '' });
  assert.equal(api.redactText('call 5550100199 now', rules), 'call [redacted] now');
  assert.equal(api.redactText('call +15550100199 now', rules), 'call [redacted] now');
  assert.equal(api.redactText('call 15550100199 now', rules), 'call [redacted] now');
});
