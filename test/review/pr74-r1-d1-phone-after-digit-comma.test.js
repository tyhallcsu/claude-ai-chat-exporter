'use strict';

// PR 74 R1-D1: the new (?<!\d[.,]) lookbehind stops phone numbers that follow
// a digit and a comma, so CSV rows and comma-joined lists leak numbers that
// main redacted. Synthetic data only.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('../helpers/harness');

test('PR 74 R1-D1: phones after "<digit>," are still redacted', () => {
  const { api } = load();
  const rules = api.redactionRules({ redactEmails: false, redactPhones: true, redactUrls: false, redactCustom: '' });
  assert.equal(api.redactText('id,phone\n42,555-010-0199', rules), 'id,phone\n42,[redacted]');
  assert.equal(api.redactText('555-010-0199,555-010-0142', rules), '[redacted],[redacted]');
  assert.equal(api.redactText('5552100100,8005550199', rules), '[redacted],[redacted]');
});
