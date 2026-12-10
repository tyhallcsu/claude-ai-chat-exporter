'use strict';

// Reviewer proofs for PR 57. Numbers are made up (Ofcom drama range etc.).

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/harness');

// R57-D1: a country code in parentheses, "(+44) 20 7946 0958", matches only
// "+44" and leaves the rest of the number in the export.
test('PR57 D1: parenthesised country code redacts the whole number', () => {
  const { api } = load();
  const rules = api.redactionRules({ redactEmails: false, redactPhones: true, redactUrls: false, redactCustom: '' });
  for (const input of ['(+44) 20 7946 0958', '(+33) 1 23 45 67 89', 'Call (+91) 98765 43210 now']) {
    const out = api.redactText(input, rules);
    assert.doesNotMatch(out, /\d{2,}/, `${input} -> ${out}`);
  }
});

// R57-D2 (round 2): the digit-count lookahead accepts runs of separators
// ([ .()-]*), but the match body allows only one separator character between
// groups, so a double space or " - " ends the match early and the remaining
// digits of the number stay in the export.
test('PR57 D2: multi-character separators redact the whole number', () => {
  const { api } = load();
  const rules = api.redactionRules({ redactEmails: false, redactPhones: true, redactUrls: false, redactCustom: '' });
  for (const input of ['+44 20  7946 0958', '+44 20 - 7946 0958', '+44 20 7946 - 0958', '+44 (0) 20  7946 0958']) {
    const out = api.redactText(input, rules);
    assert.doesNotMatch(out, /\d{2,}/, `${input} -> ${out}`);
  }
});
