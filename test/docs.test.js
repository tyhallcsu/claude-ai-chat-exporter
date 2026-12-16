'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('greasyfork.md stays small and uses no tables or raw HTML', () => {
  const s = read('greasyfork.md');
  assert.ok(s.length < 20000, `description is ${s.length} chars`);
  assert.ok(!/^\s*\|.*\|\s*$/m.test(s), 'no Markdown tables');
  assert.ok(!/<\/?[a-z][^>]*>/i.test(s.replace(/`[^`]*`/g, '')), 'no raw HTML');
});

test('README Options table lists every default preference', () => {
  const script = read('claude-ai-chat-exporter.user.js');
  const readme = read('README.md');
  const block = script.match(/const DEFAULTS = \{([\s\S]*?)\n  \};/)[1];
  const keys = [...block.matchAll(/^\s{4}(\w+):/gm)].map((m) => m[1]);
  assert.ok(keys.length >= 15);
  // Label per key, as shown in the options panel or Preview dialog.
  const label = {
    format: 'Format', includeThinking: 'Include thinking blocks', includeToolUse: 'Include tool use',
    includeAttachments: 'Include attachments', includeTimestamps: 'Include timestamps',
    copyInsteadOfDownload: 'Copy to clipboard', zipArchive: 'Download as ZIP with attachments',
    projectZip: 'Download as one ZIP', showUsageInline: 'Show usage under chat composer',
    showUsageInPanel: 'Show usage in options panel', sendUsageToTracker: 'Send usage to the Mac tracker',
    trackerToken: 'Tracker token', redactEmails: 'Redact emails', redactPhones: 'phone numbers',
    redactUrls: 'URLs', redactCustom: 'Custom redaction list', jsonOmit: 'JSON fields to include',
  };
  for (const k of keys) {
    assert.ok(label[k], `no doc label mapped for ${k}`);
    assert.ok(readme.includes(label[k]), `README is missing ${k} (${label[k]})`);
  }
});

test('@version, VERSION and the newest CHANGELOG release agree', () => {
  const src = read('claude-ai-chat-exporter.user.js');
  const meta = src.match(/@version\s+(\S+)/)[1];
  const constant = src.match(/const VERSION = '([^']+)'/)[1];
  const latest = read('CHANGELOG.md').match(/^## \[(\d{4}\.\d{2}\.\d{2}\.\d+)\]/m)[1];
  assert.equal(constant, meta);
  assert.equal(latest, meta);
});
