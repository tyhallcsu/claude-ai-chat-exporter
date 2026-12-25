'use strict';

// cut31-exredact: phone redaction vs decimals and timestamps (audit item 3),
// title truncation vs surrogate pairs (item 14) and the ZIP entry-count limit
// (item 15). Synthetic data only.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/harness');

const phoneRules = (api) => api.redactionRules({ redactEmails: false, redactPhones: true, redactUrls: false, redactCustom: '' });

test('phone redaction: decimals and unix timestamps are left alone (table)', () => {
  const { api } = load();
  const rules = phoneRules(api);
  for (const input of [
    '3.1415926535', 'pi = 3.1415926535; ts=1735084800', '1735084800', 'ts=1735084800', '"created": 1735084800,',
    '0.5552100100', '2.7182818284', '3.14159265358', 'id 0123456789',
  ]) assert.equal(api.redactText(input, rules), input, input);
});

test('phone redaction: North American numbers are still redacted (table)', () => {
  const { api } = load();
  const rules = phoneRules(api);
  for (const [input, want] of [
    ['5552100100', '[redacted]'],
    ['5550100100', '[redacted]'],
    // A comma after a digit is a list separator, not a decimal point.
    ['5552100100,5552100199', '[redacted],[redacted]'],
    ['555-210-0100,555-210-0199', '[redacted],[redacted]'],
    ['42,(555) 210-0199', '42,[redacted]'],
    ['id 7,18005550199', 'id 7,[redacted]'],
    ['row 3,8005550199,x', 'row 3,[redacted],x'],
    // Nor is a dot after another phone number, or before a separated one.
    ['5552100100.5552100199', '[redacted].[redacted]'],
    ['no. 2.555-210-0199', 'no. 2.[redacted]'],
    ['1.5552100100', '[redacted]'],
    ['call 8005550199 now', 'call [redacted] now'],
    ['ts=8005550199', 'ts=[redacted]'],
    ['18005550199', '[redacted]'],
    ['15550100100', '[redacted]'],
    ['+15550100100', '[redacted]'],
    ['+1 5550100100', '[redacted]'],
    ['555-010-0199', '[redacted]'],
    ['(555) 010-0199', '[redacted]'],
    ['+1 555.010.0199', '[redacted]'],
    ['1-800-555-0199', '[redacted]'],
    ['555 0100100', '[redacted]'],
    ['a, 555-010-0199', 'a, [redacted]'],
    ['end. 555-010-0199', 'end. [redacted]'],
    ['(555) 010-0199, +1 555.010.0142', '[redacted], [redacted]'],
  ]) assert.equal(api.redactText(input, rules), want, input);
});

test('sanitizeFilename never ends in a lone high surrogate', () => {
  const { api } = load();
  const out = api.sanitizeFilename(`${'a'.repeat(119)}😀tail`);
  assert.equal(out, 'a'.repeat(119));
  assert.doesNotMatch(out, /[\uD800-\uDBFF]$/);
  // A pair that fits whole is kept, and short titles are unchanged.
  assert.equal(api.sanitizeFilename(`${'a'.repeat(118)}😀tail`), `${'a'.repeat(118)}😀`);
  assert.equal(api.sanitizeFilename('Hi 😀 there'), 'Hi_😀_there');
  assert.equal(api.sanitizeFilename('a'.repeat(130)), 'a'.repeat(120));
});

test('buildZip refuses more than 65535 entries instead of wrapping the count', () => {
  const { api } = load();
  const entry = { name: 'a.txt', data: new Uint8Array(0) };
  const many = new Array(65536).fill(entry);
  assert.throws(() => api.buildZip(many), /65536 files.*65535/);
  const max = Buffer.concat(api.buildZip(new Array(65535).fill(entry)));
  const end = Buffer.from(max.buffer, max.byteOffset + max.length - 22, 22);
  assert.equal(end.readUInt16LE(10), 65535);
});
