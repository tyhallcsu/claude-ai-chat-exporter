'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const wf = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'e2e.yml'), 'utf8');

test('e2e workflow runs on PRs and pushes to main only', () => {
  assert.match(wf, /^on:\n {2}pull_request:\n {2}push:\n {4}branches: \[main\]/m);
});

test('e2e workflow installs cached Chromium and requires the suite to run', () => {
  assert.match(wf, /npx playwright install --with-deps chromium/);
  assert.match(wf, /actions\/cache@v4/);
  assert.match(wf, /E2E_REQUIRE: '1'/);
  assert.match(wf, /npm run e2e/);
});

test('e2e workflow uploads the report as an artifact only on failure', () => {
  assert.match(wf, /if: failure\(\)\n\s+uses: actions\/upload-artifact@v4/);
});
