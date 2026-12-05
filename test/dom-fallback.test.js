'use strict';

// DOM fallback against HTML fixtures of the current (data-testid) and legacy
// (role="group") claude.ai transcript markup.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { load, jsonRes } = require('./helpers/harness');
const { parseHtml, queryAll } = require('./helpers/mini-dom');

const CHAT_PATH = '/chat/0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b';

// Each copy button writes the text of the message in its own row.
function domEnv(fixtureName, extra = {}) {
  const root = parseHtml(fs.readFileSync(path.join(__dirname, 'fixtures', fixtureName), 'utf8'));
  const clipboard = { async writeText() {} };
  const rowText = (btn) => {
    let row = btn;
    while (row && row.getAttribute('data-testid') !== 'transcript-row' && row.getAttribute('class') !== 'row') row = row.parent;
    const msg = queryAll(row, '[data-testid="user-message"], [data-testid="assistant-message"], [class="msg"]')[0];
    return msg.textContent;
  };
  for (const btn of queryAll(root, 'button[data-testid="action-bar-copy"]')) {
    btn.onclick = () => clipboard.writeText(rowText(btn));
  }
  const env = load({
    pathname: CHAT_PATH, fakeClock: true, clipboard,
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    ...extra,
  });
  return env;
}

const pairs = (msgs) => [...msgs].map((m) => [m.sender, m.content[0].text]);
const statusText = (env) => env.created.find((n) => n.id === 'tyhallcsu-claude-exporter-status')?.textContent;

test('dom fixture (data-testid markup): messages in order with roles from testids', async () => {
  const env = domEnv('dom-testids.html');
  const msgs = await env.api.extractViaDomFallback({ textContent: '' });
  assert.deepEqual(pairs(msgs), [
    ['human', 'Run the morning report'],
    ['assistant', 'Here is the morning report.'],
    ['human', 'Add the totals'],
    ['assistant', 'Totals added.'],
  ]);
});

test('dom fixture (legacy role=group markup): feedback heuristic still assigns roles', async () => {
  const env = domEnv('dom-legacy.html');
  const msgs = await env.api.extractViaDomFallback({ textContent: '' });
  assert.deepEqual(pairs(msgs), [
    ['human', 'Legacy question'],
    ['assistant', 'Legacy answer'],
    ['human', 'Legacy follow-up'],
  ]);
});

test('scheduled-task chat: API 404 falls back to testid copy buttons and exports', async () => {
  const env = domEnv('dom-testids.html', { fetch: async () => jsonRes(404, { type: 'error' }) });
  await env.api.startExport('markdown');
  assert.match(statusText(env), /^Done\. Downloaded /);
  const md = env.blobs.map((b) => b.parts.join('')).find((t) => t.includes('Totals added.'));
  assert.ok(md, 'markdown blob not found');
  const order = ['Run the morning report', 'Here is the morning report.', 'Add the totals', 'Totals added.'].map((t) => md.indexOf(t));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
});

test('scheduled-task chat: API 404 and only copy-less bars surfaces the HTTP status', async () => {
  const env = domEnv('dom-testids.html', { fetch: async () => jsonRes(404, {}) });
  const root = parseHtml('<div data-testid="message-actions"><button data-testid="action-bar-retry">Retry</button></div>');
  env.ctx.document.querySelectorAll = (sel) => root.querySelectorAll(sel);
  await env.api.startExport('markdown');
  assert.equal(statusText(env),
    'Export failed: API returned 404 for this chat, the RPC route failed (GetConversationTree 404, GetConversation 404) and no copy buttons were found.');
});
