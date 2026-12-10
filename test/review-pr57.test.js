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

// R57-D3 (round 3): the 8-15 digit lookahead counts digits across [ .()-]*,
// so it also counts digits AFTER the number when only a full stop, space,
// dash or bracket separates them. A sentence that ends with the number and
// goes on with a figure ("... 0958. 2026 rates apply.") pushes the count past
// 15, the lookahead fails and the whole phone number is exported unredacted.
test('PR57 D3: a number followed by ". 2026" (or ") 2026") is still redacted', () => {
  const { api } = load();
  const rules = api.redactionRules({ redactEmails: false, redactPhones: true, redactUrls: false, redactCustom: '' });
  for (const input of [
    'Call +44 20 7946 0958. 2026 rates apply.',
    'My number is +44 7700 900123. 1500 people saw it',
    '(tel +44 20 7946 0958) 2026',
  ]) {
    const out = api.redactText(input, rules);
    assert.doesNotMatch(out, /7946|900123/, `${input} -> ${out}`);
  }
});

// R57-D4 (round 4): the body allows at most 5 digit groups after the country
// code. The common "(0)" trunk-prefix notation adds a group, so a French or
// German number written "+33 (0)1 23 45 67 89" has 6 groups: the match
// backtracks to 5 groups, ends at a space, and the last group ("89") stays in
// the export next to "[redacted]".
test('PR57 D4: a "(0)" trunk prefix with five more groups redacts the whole number', () => {
  const { api } = load();
  const rules = api.redactionRules({ redactEmails: false, redactPhones: true, redactUrls: false, redactCustom: '' });
  for (const [input, want] of [
    ['+33 (0)1 23 45 67 89', '[redacted]'],
    ['Tel: +33 (0)6 12 34 56 78.', 'Tel: [redacted].'],
    ['+49 (0)30 12 34 56 78', '[redacted]'],
  ]) {
    assert.equal(api.redactText(input, rules), want, input);
  }
});
