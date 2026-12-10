'use strict';

// PR 56 D1 (reviewer proof): with "Phone numbers" redaction on, a North
// American number written with the common leading "1-" trunk prefix
// (1-555-010-0199, 1-800-555-0199) is left in the export untouched. The
// lookbehind (?<![\w+-]) rejects the match because the area code follows "-",
// and the optional prefix group only accepts "+<digits>".

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('../helpers/harness');

test('PR 56 D1: phone redaction covers the 1-NXX-NXX-XXXX format', () => {
  const { api } = load();
  const rules = api.redactionRules({ redactEmails: false, redactPhones: true, redactUrls: false, redactCustom: '' });
  for (const phone of ['1-555-010-0199', '1-800-555-0199']) {
    const out = api.redactText(`Call me at ${phone} tomorrow`, rules);
    assert.ok(!/\d{3}-\d{4}/.test(out), `phone number leaked: ${out}`);
  }
});
