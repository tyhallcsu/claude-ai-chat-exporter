'use strict';

// DOM fallback against HTML fixtures of the current (data-testid) and legacy
// (role="group") claude.ai transcript markup.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { load, jsonRes, fixture } = require('./helpers/harness');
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

// ---------- cut56 item 1: brief API failures are retried; the fallback is labelled ----------

const FALLBACK_NOTE = '(copy-button fallback: no thinking, tools, attachments or timestamps)';
const chatUrls = (env) => env.fetchCalls.filter((u) => /chat_conversations\//.test(u));

test('single export: a 503 then 200 exports through the API after one spaced retry', async () => {
  let n = 0;
  const env = domEnv('dom-testids.html', {
    fetch: async (url) => (/chat_conversations\//.test(url) && ++n === 1 ? jsonRes(503, {}) : jsonRes(200, fixture('owned-branched.json'))),
  });
  const t0 = env.clock.now();
  await env.api.startExport('markdown');
  assert.equal(chatUrls(env).length, 2);
  assert.ok(env.clock.now() - t0 >= 2000, 'the retry waited');
  assert.match(statusText(env), /^Done\. Downloaded [^ ]+\.md$/);
  const md = env.blobs.map((b) => b.parts.join('')).at(-1);
  assert.ok(!md.includes('Read from:'));
  assert.ok(!md.includes('Totals added.'), 'the copy buttons were not used');
});

test('single export: a 429 and a network error are retried once each', async () => {
  for (const fail of [() => jsonRes(429, {}), () => { throw new TypeError('Failed to fetch'); }]) {
    let n = 0;
    const env = domEnv('dom-testids.html', {
      fetch: async (url) => (/chat_conversations\//.test(url) && ++n === 1 ? fail() : jsonRes(200, fixture('owned-branched.json'))),
    });
    await env.api.startExport('json');
    assert.equal(chatUrls(env).length, 2);
    assert.equal('extraction' in JSON.parse(env.blobs.at(-1).parts.join('')), false);
  }
});

test('single export: 401, 403 and 404 are not retried', async () => {
  for (const code of [401, 403, 404]) {
    const env = domEnv('dom-testids.html', { fetch: async () => jsonRes(code, {}) });
    await env.api.startExport('markdown');
    assert.equal(chatUrls(env).length, 1, String(code));
  }
});

test('single export: a lasting 500 retries once, then the fallback is labelled in status, Markdown, HTML and JSON', async () => {
  const env = domEnv('dom-testids.html', { fetch: async () => jsonRes(500, {}) });
  await env.api.startExport('markdown');
  assert.equal(chatUrls(env).length, 2);
  assert.ok(statusText(env).endsWith(` ${FALLBACK_NOTE}`), statusText(env));
  const md = env.blobs.at(-1).parts.join('');
  assert.ok(md.includes('\n- **Read from:** copy-button fallback (no thinking, tools, attachments or timestamps)\n'));

  const envJ = domEnv('dom-testids.html', { fetch: async () => jsonRes(500, {}) });
  await envJ.api.startExport('json');
  assert.equal(JSON.parse(envJ.blobs.at(-1).parts.join('')).extraction, 'copy-button fallback');

  const envH = domEnv('dom-testids.html', { fetch: async () => jsonRes(500, {}) });
  await envH.api.startExport('html');
  assert.match(envH.blobs.at(-1).parts.join(''),
    /<div class="meta">[^\n]* · read from the copy-button fallback \(no thinking, tools, attachments or timestamps\)/);
});

test('fallback label: an export from the selection dialog or preview of a fallback thread is labelled too', async () => {
  const env = domEnv('dom-testids.html', { fetch: async () => jsonRes(404, {}) });
  const loaded = await env.api.loadThread({ textContent: '' });
  assert.equal(loaded.source, 'copy-button fallback');
  await env.api.startExport('json', { data: loaded.data, thread: loaded.thread, url: loaded.url, title: loaded.title });
  assert.equal(JSON.parse(env.blobs.at(-1).parts.join('')).extraction, 'copy-button fallback');
});
