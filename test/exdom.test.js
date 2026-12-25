'use strict';

// Audit 2026-12-24 items 1 and 12: a copy that times out in the DOM fallback
// stays as a placeholder and is counted, and a 200 response that is not JSON
// is reported with a reason.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { load, jsonRes } = require('./helpers/harness');
const { parseHtml, queryAll } = require('./helpers/mini-dom');

const CHAT_PATH = '/chat/0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b';
const PLACEHOLDER = '*[message 2 could not be copied]*';
// Every export in this file goes through the copy-button fallback (cut56 item 1).
const NOTE = ' \\(copy-button fallback: no thinking, tools, attachments or timestamps\\)';

// dom-testids.html has four rows; the copy button of row `silent` writes
// nothing, so its capture times out.
function domEnv({ silent = 1, ...extra } = {}) {
  const root = parseHtml(fs.readFileSync(path.join(__dirname, 'fixtures', 'dom-testids.html'), 'utf8'));
  const clipboard = { async writeText() {} };
  const rowText = (btn) => {
    let row = btn;
    while (row && row.getAttribute('data-testid') !== 'transcript-row') row = row.parent;
    return queryAll(row, '[data-testid="user-message"], [data-testid="assistant-message"]')[0].textContent;
  };
  queryAll(root, 'button[data-testid="action-bar-copy"]').forEach((btn, i) => {
    btn.onclick = () => (i === silent ? undefined : clipboard.writeText(rowText(btn)));
  });
  return load({
    pathname: CHAT_PATH, fakeClock: true, clipboard,
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    fetch: async () => jsonRes(404, {}),
    ...extra,
  });
}

const statusText = (env) => env.created.find((n) => n.id === 'tyhallcsu-claude-exporter-status')?.textContent;
const blobText = (env) => env.blobs.map((b) => b.parts.join('')).at(-1);

test('item 1: a silent copy button leaves a placeholder in place, flagged missed', async () => {
  const env = domEnv();
  const msgs = await env.api.extractViaDomFallback({ textContent: '' });
  assert.equal(msgs.length, 4);
  assert.deepEqual([...msgs].map((m) => [m.sender, m.content[0].text]), [
    ['human', 'Run the morning report'],
    ['assistant', PLACEHOLDER],
    ['human', 'Add the totals'],
    ['assistant', 'Totals added.'],
  ]);
  assert.deepEqual([...msgs].map((m) => !!m.missed), [false, true, false, false]);
});

test('item 1: markdown export keeps the turn, counts it in the header, warns in the toast', async () => {
  const env = domEnv();
  await env.api.startExport('markdown');
  assert.match(statusText(env), new RegExp(`^Done\\. Downloaded .*\\.md \\(1 message could not be copied\\)${NOTE}$`));
  const md = blobText(env);
  assert.ok(md.includes('- **Missed:** 1 message could not be copied\n' +
    '- **Read from:** copy-button fallback (no thinking, tools, attachments or timestamps)\n'));
  assert.ok(md.includes(`## Claude\n\n${PLACEHOLDER}\n`));
  assert.equal((md.match(/^## /gm) || []).length, 4);
});

test('item 1: JSON export says how many were missed and flags the message', async () => {
  const env = domEnv();
  await env.api.startExport('json');
  const json = JSON.parse(blobText(env));
  assert.equal(json.missed_messages, 1);
  assert.equal(json.messages.length, 4);
  assert.deepEqual(json.messages.map((m) => m.missed ?? false), [false, true, false, false]);
  assert.equal(json.messages[1].content[0].text, PLACEHOLDER);
  assert.match(statusText(env), new RegExp(`\\(1 message could not be copied\\)${NOTE}$`));
});

test('item 1: a full capture adds no missed fields or warning', async () => {
  const env = domEnv({ silent: -1 });
  await env.api.startExport('json');
  const json = JSON.parse(blobText(env));
  assert.equal('missed_messages' in json, false);
  assert.ok(json.messages.every((m) => !('missed' in m)));
  assert.match(statusText(env), new RegExp(`^Done\\. Downloaded [^ ]+\\.json${NOTE}$`));
  assert.equal(json.extraction, 'copy-button fallback');
});

test('item 1: when every copy times out the export still fails', async () => {
  const env = domEnv();
  env.ctx.navigator.clipboard.writeText = async () => {};
  const root = parseHtml(fs.readFileSync(path.join(__dirname, 'fixtures', 'dom-testids.html'), 'utf8'));
  for (const btn of queryAll(root, 'button[data-testid="action-bar-copy"]')) btn.onclick = () => {};
  env.ctx.document.querySelectorAll = (sel) => root.querySelectorAll(sel);
  await env.api.startExport('markdown');
  assert.equal(statusText(env), 'Export failed: No messages were captured.');
});

const notJson = () => ({ status: 200, ok: true, json: async () => { throw new SyntaxError('Unexpected token <'); } });

test('item 12: a 200 non-JSON response is named in the fallback status', async () => {
  const env = domEnv({ silent: -1, fetch: async () => notJson() });
  const seen = [];
  const statusDiv = {};
  Object.defineProperty(statusDiv, 'textContent', { set: (v) => seen.push(v), get: () => seen.at(-1) });
  const loaded = await env.api.loadThread(statusDiv);
  assert.equal(env.api.STATE.chatApiStatus, '200 non-JSON');
  assert.ok(seen.includes('REST 200 non-JSON — using DOM fallback...'), seen.join(' | '));
  assert.equal(loaded.source, 'copy-button fallback');
  assert.equal(loaded.thread.length, 4);
});

test('item 12: a 200 non-JSON response with no copy buttons says why', async () => {
  const env = domEnv({ fetch: async () => notJson() });
  env.ctx.document.querySelectorAll = () => [];
  await env.api.startExport('markdown');
  assert.equal(statusText(env),
    'Export failed: API returned 200 non-JSON for this chat and no copy buttons were found.');
});

test('item 12: a batch chat that returns non-JSON reports the reason', async () => {
  const env = load({ fetch: async () => notJson() });
  await assert.rejects(env.api.fetchProjectChat('c-1'), /API returned 200 non-JSON/);
});

// Audit 2026-12-24 (cut40) item 5: a message bar with no copy button between
// copied turns is kept as a missed placeholder instead of vanishing.
const SKIPPED_BAR = `
<div data-testid="transcript-row"><div data-testid="user-message"><p>First question</p></div>
  <div data-testid="user-message-actions"><button data-testid="action-bar-copy">Copy</button></div></div>
<div data-testid="transcript-row"><div data-testid="assistant-message"><p>Answer with no copy button</p></div>
  <div data-testid="message-actions"><button data-testid="action-bar-retry">Retry</button></div></div>
<div data-testid="transcript-row"><div data-testid="user-message"><p>Second question</p></div>
  <div data-testid="user-message-actions"><button data-testid="action-bar-copy">Copy</button></div></div>
<div data-testid="transcript-row"><div data-testid="assistant-message"></div>
  <div data-testid="message-actions"><button data-testid="action-bar-read-aloud">Read aloud</button></div></div>`;

function skippedBarEnv() {
  const root = parseHtml(SKIPPED_BAR);
  const clipboard = { async writeText() {} };
  for (const btn of queryAll(root, 'button[data-testid="action-bar-copy"]')) {
    let row = btn;
    while (row.getAttribute('data-testid') !== 'transcript-row') row = row.parent;
    const text = queryAll(row, '[data-testid="user-message"]')[0].textContent;
    btn.onclick = () => clipboard.writeText(text);
  }
  return load({
    pathname: CHAT_PATH, fakeClock: true, clipboard,
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    fetch: async () => jsonRes(404, {}),
  });
}

test('item 5: a bar with no copy button between turns becomes a missed placeholder', async () => {
  const env = skippedBarEnv();
  const msgs = await env.api.extractViaDomFallback({ textContent: '' });
  // The trailing copy-less bar (a turn still streaming) is not counted.
  assert.deepEqual([...msgs].map((m) => [m.sender, m.content[0].text, !!m.missed]), [
    ['human', 'First question', false],
    ['assistant', PLACEHOLDER, true],
    ['human', 'Second question', false],
  ]);
});

test('item 5: the skipped bar is counted in the status, Markdown and JSON', async () => {
  const env = skippedBarEnv();
  await env.api.startExport('markdown');
  assert.match(statusText(env), new RegExp(`^Done\\. Downloaded .*\\.md \\(1 message could not be copied\\)${NOTE}$`));
  const md = blobText(env);
  assert.ok(md.includes('- **Missed:** 1 message could not be copied\n'));
  assert.equal((md.match(/^## /gm) || []).length, 3);

  const env2 = skippedBarEnv();
  await env2.api.startExport('json');
  const json = JSON.parse(blobText(env2));
  assert.equal(json.missed_messages, 1);
  assert.deepEqual(json.messages.map((m) => m.missed ?? false), [false, true, false]);
});
