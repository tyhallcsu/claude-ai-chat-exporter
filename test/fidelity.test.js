'use strict';

// Issue #26: export fidelity and browser-failure regression suite.
// Synthetic fixtures only; fetch, clipboard, GM_* and timers are stubbed.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { load, jsonRes, fixture } = require('./helpers/harness');

const OWNED = fixture('owned-branched.json');
const SHARE = fixture('share-flat.json');
const CHAT_ID = '00000000-0000-4000-8000-000000000001';
const CHAT_PATH = `/chat/${CHAT_ID}`;
const SRC = fs.readFileSync(path.join(__dirname, '..', 'claude-ai-chat-exporter.user.js'), 'utf8');
const VERSION = SRC.match(/@version\s+(\S+)/)[1];
const STATUS_ID = 'tyhallcsu-claude-exporter-status';
const PANEL_ID = 'tyhallcsu-claude-exporter-panel';
const BUTTON_ID = 'tyhallcsu-claude-exporter-button';

const statusEl = (env) => env.created.find((n) => n.id === STATUS_ID);
const statusText = (env) => statusEl(env)?.textContent ?? '';
const blobText = (env, i = 0) => env.blobs[i].parts.join('');
const uuids = (thread) => [...thread].map((m) => m.uuid);

// Owned chat: /usage is answered with 500 so export output is isolated.
function apiFetch(conversationBody, { share = false } = {}) {
  return async (url) => {
    if (url.endsWith('/usage')) return jsonRes(500, {});
    const want = share ? '/chat_snapshots/' : '/chat_conversations/';
    if (!url.includes(want)) throw new Error(`unexpected url ${url}`);
    return jsonRes(200, structuredClone(conversationBody));
  };
}

async function exportOwned(format, opts = {}) {
  const env = load({ pathname: CHAT_PATH, fetch: apiFetch(opts.body ?? OWNED), ...opts });
  await env.api.startExport(format);
  return env;
}

// ---------- owned and shared response shapes ----------

test('owned chat: fetches the tree endpoint and exports the active branch', async () => {
  const env = await exportOwned('json');
  assert.equal(env.fetchCalls[0],
    `/api/organizations/org-1/chat_conversations/${CHAT_ID}?tree=true&rendering_mode=messages&render_all_tools=true`);
  const out = JSON.parse(blobText(env));
  assert.equal(out.title, 'Synthetic branched chat');
  assert.equal(out.conversation_id, CHAT_ID);
  assert.equal(out.model, 'example-model');
  assert.deepEqual(out.messages.map((m) => m.uuid), ['m1', 'm2', 'm3', 'm4']);
});

test('shared chat: fetches the snapshot endpoint, title from snapshot_name', async () => {
  const env = load({ pathname: '/share/share-0001', fetch: apiFetch(SHARE, { share: true }) });
  await env.api.startExport('json');
  assert.equal(env.fetchCalls[0],
    '/api/organizations/org-1/chat_snapshots/share-0001?rendering_mode=messages&render_all_tools=true');
  const out = JSON.parse(blobText(env));
  assert.equal(out.title, 'Synthetic shared chat');
  assert.equal(out.conversation_id, 'share-0001');
  assert.deepEqual(out.messages.map((m) => m.uuid), ['s1', 's2', 's3']);
});

test('shared chat: every known snapshot nesting yields the messages', async () => {
  const msgs = [{ uuid: 'n1', sender: 'human', content: [{ type: 'text', text: 'x' }] }];
  const shapes = {
    top: { chat_messages: msgs },
    snapshot: { snapshot: { name: 'S', chat_messages: msgs } },
    conversation: { conversation: { name: 'C', chat_messages: msgs } },
    'snapshot.messages': { snapshot: { messages: msgs } },
    messages: { messages: msgs },
    'non-array chat_messages falls through': { chat_messages: { n1: msgs[0] }, messages: msgs },
  };
  for (const [name, body] of Object.entries(shapes)) {
    const { api } = load({ pathname: '/share/s', fetch: async () => jsonRes(200, body) });
    const data = await api.fetchShareData('s');
    assert.deepEqual(uuids(data.chat_messages), ['n1'], name);
  }
});

test('shared chat: failures surface specific errors and never use the DOM fallback', async () => {
  const cases = [
    [{ fetch: async () => jsonRes(401, {}) }, /^Export failed: No access to this shared chat \(HTTP 401\)/],
    [{ fetch: async () => jsonRes(404, {}) }, /^Export failed: No access to this shared chat \(HTTP 404\)/],
    [{ fetch: async () => jsonRes(500, {}) }, /^Export failed: Shared chat request failed \(HTTP 500\)\.$/],
    [{ fetch: async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('<html>'); } }) },
      /^Export failed: Shared chat response was not JSON/],
    [{ fetch: async () => { throw new TypeError('offline'); } },
      /^Export failed: Could not reach the Claude API for this shared chat \(offline\)\.$/],
    [{ fetch: async () => jsonRes(200, { snapshot_name: 'empty' }) }, /^Export failed: Shared chat returned no messages\.$/],
    [{ cookie: '' }, /^Export failed: No Claude organization found/],
  ];
  for (const [opts, re] of cases) {
    let domQueried = false;
    const env = load({ pathname: '/share/s', querySelectorAll: () => { domQueried = true; return []; }, ...opts });
    await env.api.startExport('markdown');
    assert.match(statusText(env), re);
    assert.equal(statusEl(env).getAttribute('data-state'), 'error');
    assert.equal(domQueried, false);
    assert.equal(env.blobs.length, 0);
  }
});

test('owned chat: API failure without copy buttons reports a clear error', async () => {
  const cases = [
    [{ fetch: async () => jsonRes(404, {}) },
      'API returned 404 for this chat, the RPC route failed (GetConversationTree 404, GetConversation 404) and no copy buttons were found.'],
    [{ fetch: async () => jsonRes(500, {}) }, 'API returned 500 for this chat and no copy buttons were found.'],
    [{ cookie: '' }, 'API unavailable and no copy buttons found on page.'],
    [{ fetch: async () => { throw new TypeError('offline'); } }, 'API unavailable and no copy buttons found on page.'],
  ];
  for (const [opts, msg] of cases) {
    const env = load({ pathname: CHAT_PATH, ...opts });
    await env.api.startExport('markdown');
    assert.equal(statusText(env), `Export failed: ${msg}`);
  }
});

// ---------- flat and branched threads ----------

test('branched thread: follows current_leaf_message_uuid and drops other branches', () => {
  const { api } = load();
  assert.deepEqual(uuids(api.buildActiveThread(OWNED)), ['m1', 'm2', 'm3', 'm4']);
});

test('branched thread: without a leaf id, the newest leaf wins', () => {
  const { api } = load();
  const data = { ...OWNED, current_leaf_message_uuid: null };
  assert.deepEqual(uuids(api.buildActiveThread(data)), ['m1', 'm2', 'm3-alt']);
});

test('branched thread: a parent cycle terminates', () => {
  const { api } = load();
  const data = {
    current_leaf_message_uuid: 'b',
    chat_messages: [{ uuid: 'a', parent_message_uuid: 'b' }, { uuid: 'b', parent_message_uuid: 'a' }],
  };
  assert.deepEqual(uuids(api.buildActiveThread(data)), ['a', 'b']);
});

test('flat thread: sorted by index; missing index keeps input order', () => {
  const { api } = load();
  assert.deepEqual(uuids(api.buildActiveThread(SHARE)), ['s1', 's2', 's3']);
  const noIndex = { chat_messages: [{ uuid: 'q' }, { uuid: 'p' }, { uuid: 'r' }] };
  assert.deepEqual(uuids(api.buildActiveThread(noIndex)), ['q', 'p', 'r']);
  assert.deepEqual(uuids(api.buildActiveThread({})), []);
  assert.deepEqual(uuids(api.buildActiveThread(null)), []);
});

// ---------- all formats ----------

test('markdown export: file, headings and every content type', async () => {
  const env = await exportOwned('markdown');
  const date = new Date();
  const stamp = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  assert.deepEqual(env.downloads.map((d) => d.filename), [`Synthetic_branched_chat_${stamp}.md`]);
  assert.equal(env.blobs[0].type, 'text/markdown;charset=utf-8');
  assert.equal(statusText(env), `Done. Downloaded Synthetic_branched_chat_${stamp}.md`);
  assert.equal(statusEl(env).getAttribute('data-state'), 'success');

  const md = blobText(env);
  assert.match(md, /^# Synthetic branched chat\n/);
  assert.match(md, new RegExp(`Exporter:\\*\\* Claude AI Chat Exporter v${VERSION.replace(/\./g, '\\.')}`));
  assert.match(md, new RegExp(`Source:\\*\\* https://claude\\.ai${CHAT_PATH}`));
  assert.equal(md.match(/^## Human — /gm).length, 2);
  assert.equal(md.match(/^## Claude — /gm).length, 2);
  assert.match(md, /> \*\*\[thinking\]\*\*\n>\n> Considering the question\.\n> Second line\./);
  assert.match(md, /\*\*→ tool_use: `calculator`\*\*\n\n```json\n\{\n {2}"expr": "1\+1"\n\}\n```/);
  assert.match(md, /\*\*← tool_result\*\*\n\n```\n2\n```/);
  assert.match(md, /\*\*← tool_result \(error\)\*\*\n\n```\nboom\n```/);
  assert.match(md, /\*\[image\]\*\n\nFollow-up/);
  assert.match(md, /\*\*📎 attachment: notes\.md\*\*\n\n````\n# Notes\n```js\nlet x = 1;\n```\n````/);
  assert.match(md, /\*\*📎 attachment: diagram\.png\*\*/);
  assert.doesNotMatch(md, /ABANDONED/);
});

test('json export: raw thread fields, documented to ignore inclusion toggles', async () => {
  const env = await exportOwned('json', {
    gmStore: { includeThinking: false, includeToolUse: false, includeAttachments: false },
  });
  assert.equal(env.blobs[0].type, 'application/json;charset=utf-8');
  assert.match(env.downloads[0].filename, /^Synthetic_branched_chat_\d{4}-\d{2}-\d{2}\.json$/);
  const out = JSON.parse(blobText(env));
  assert.deepEqual(out.exporter, { name: 'claude-ai-chat-exporter', version: VERSION });
  assert.equal(out.source_url, `https://claude.ai${CHAT_PATH}`);
  assert.ok(!Number.isNaN(Date.parse(out.exported_at)));
  const [m1, m2] = out.messages;
  assert.deepEqual(Object.keys(m1), ['uuid', 'sender', 'created_at', 'content', 'attachments', 'files']);
  assert.equal(m1.attachments[0].file_name, 'notes.md');
  assert.equal(m1.files[0].file_name, 'diagram.png');
  assert.deepEqual(m2.content.map((p) => p.type), ['thinking', 'tool_use', 'tool_result', 'tool_result', 'text']);
  assert.deepEqual(out.messages.at(-1).attachments, []);
  assert.deepEqual(out.messages.at(-1).files, []);
});

test('html export: standalone page, one section per message', async () => {
  const env = await exportOwned('html');
  assert.equal(env.blobs[0].type, 'text/html;charset=utf-8');
  assert.match(env.downloads[0].filename, /\.html$/);
  const html = blobText(env);
  assert.match(html, /^<!doctype html>\n<html lang="en">\n<meta charset="utf-8">/);
  assert.match(html, /<title>Synthetic branched chat<\/title>/);
  assert.match(html, /<h1>Synthetic branched chat<\/h1>/);
  assert.deepEqual([...html.matchAll(/<section class="msg (\w+)">/g)].map((m) => m[1]),
    ['human', 'claude', 'human', 'claude']);
  assert.match(html, /<pre class="code" data-lang="json"><code>\{\n {2}&quot;expr&quot;: &quot;1\+1&quot;\n\}<\/code><\/pre>/);
  assert.match(html, /<pre class="code" data-lang=""><code># Notes\n```js\nlet x = 1;\n```<\/code><\/pre>/);
  assert.match(html, new RegExp(`<a href="https://claude\\.ai${CHAT_PATH}">source</a>`));
  assert.doesNotMatch(html, /ABANDONED/);
  assert.doesNotMatch(html, /<script/i);
});

test('format pref drives exports without an override; unknown formats fall back to markdown', async () => {
  for (const [format, ext] of [['json', 'json'], ['html', 'html'], ['markdown', 'md'], ['pdf', 'md']]) {
    const env = load({ pathname: CHAT_PATH, fetch: apiFetch(OWNED), gmStore: { format } });
    await env.api.startExport();
    assert.match(env.downloads[0].filename, new RegExp(`\\.${ext}$`), format);
  }
});

// ---------- hostile text escaping ----------

const HOSTILE_TITLE = '<script>alert(1)</script> & "q" \'s';

test('hostile title and URL are escaped in HTML and sanitized in filenames', async () => {
  const body = { ...OWNED, name: HOSTILE_TITLE };
  const env = await exportOwned('html', {
    body, href: `https://claude.ai${CHAT_PATH}?q="><script>alert(2)</script>`,
  });
  const html = blobText(env);
  assert.doesNotMatch(html, /<script/i);
  assert.match(html, /<title>&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; &quot;q&quot; &#39;s<\/title>/);
  assert.match(html, /<a href="https:\/\/claude\.ai[^"]*\?q=&quot;&gt;&lt;script&gt;alert\(2\)&lt;\/script&gt;">source<\/a>/);
  const name = env.downloads[0].filename;
  assert.doesNotMatch(name, /[<>:"/\\|?*\x00-\x1f\s]/);
  assert.match(name, /^script_alert\(1\)_script_&_q_'s_\d{4}-\d{2}-\d{2}\.html$/);
});

test('sanitizeFilename strips separators and control characters and caps length', () => {
  const { api } = load();
  assert.equal(api.sanitizeFilename('../../etc/passwd'), '.._.._etc_passwd');
  assert.equal(api.sanitizeFilename('a\u0000b\nc\td'), 'a_b_c_d');
  assert.equal(api.sanitizeFilename('<>:"/\\|?*'), 'claude_conversation');
  assert.equal(api.sanitizeFilename(''), 'claude_conversation');
  assert.equal(api.sanitizeFilename(null), 'claude_conversation');
  assert.equal(api.sanitizeFilename('x'.repeat(500)).length, 120);
});

test('hostile message parts stay inert in HTML', () => {
  const { api } = load();
  const html = api.buildHtml([{
    sender: '"><script>alert(3)</script>',
    content: [
      { type: 'text', text: '```"><img src=x onerror=alert(4)>\nbody\n```' },
      { type: 'text', text: 'spoof \u0000CODE0\u0000 token <svg onload=alert(5)>' },
      { type: 'tool_use', name: '<b onclick=alert(6)>', input: { html: '</code></pre><script>alert(7)</script>' } },
      { type: 'thinking', thinking: '<iframe src=javascript:alert(8)>' },
    ],
    attachments: [{ file_name: '<img src=x onerror=alert(9)>.txt', extracted_content: '</pre><script>alert(10)</script>' }],
  }], { title: 't', url: null });
  for (const tag of ['<script', '<img', '<svg', '<iframe', '<b ', '\u0000']) {
    assert.ok(!html.includes(tag), `${JSON.stringify(tag)} leaked:\n${html}`);
  }
  assert.match(html, /<section class="msg claude">/);
  assert.match(html, /data-lang="&quot;&gt;&lt;img src=x onerror=alert\(4\)&gt;"/);
  assert.match(html, /<p>spoof CODE0 token &lt;svg onload=alert\(5\)&gt;<\/p>/);
  // Every <pre> that opens also closes, so no content escapes a code block.
  assert.equal(html.match(/<pre /g).length, html.match(/<\/pre>/g).length);
});

test('hostile text survives JSON export byte-for-byte', async () => {
  const text = '</script><script>alert(1)</script> \u0000"\\`';
  const body = { ...OWNED, chat_messages: [{ uuid: 'h', sender: 'human', content: [{ type: 'text', text }] }] };
  const env = await exportOwned('json', { body });
  assert.equal(JSON.parse(blobText(env)).messages[0].content[0].text, text);
});

// ---------- attachment fences ----------

test('attachment fences outgrow any backtick run and round-trip into one <pre>', () => {
  const { api } = load();
  const content = 'a\n`````\nb\n```py\nc\n```';
  const md = api.renderMessageToMarkdown({ content: [], attachments: [{ file_name: 'x.md', extracted_content: content }] });
  assert.equal(md, `**📎 attachment: x.md**\n\n\`\`\`\`\`\`\n${content}\n\`\`\`\`\`\``);
  const html = api.markdownToHtml(md);
  assert.equal(html.match(/<pre /g).length, 1);
  assert.ok(html.includes('<code>a\n`````\nb\n```py\nc\n```</code>'), html);
});

test('attachments: files_v2 and alternate keys, empty content, and the toggle', () => {
  const { api } = load();
  const msg = {
    content: [{ type: 'text', text: 'body' }],
    attachments: [{ name: 'alt-key.txt', content: 'alt body' }, { file_name: 'empty.txt', extracted_content: '' }],
    files_v2: [{ file_name: 'f.pdf' }, {}],
  };
  assert.equal(api.renderMessageToMarkdown(msg), [
    'body',
    '**📎 attachment: alt-key.txt**\n\n```\nalt body\n```',
    '**📎 attachment: empty.txt**',
    '**📎 attachment: f.pdf**',
    '**📎 attachment: attachment**',
  ].join('\n\n'));
  api.prefs.includeAttachments = false;
  assert.equal(api.renderMessageToMarkdown(msg), 'body');
});

test('tool_result array parts: text joined, other parts as JSON', () => {
  const { api } = load();
  const md = api.renderMessageToMarkdown({
    content: [{ type: 'tool_result', content: [{ type: 'text', text: 'line' }, { type: 'chart', id: 1 }, { type: 'image', id: 2 }] }],
  });
  assert.equal(md, '**← tool_result**\n\n```\nline\n{\n  "type": "chart",\n  "id": 1\n}\n[image]\n```');
});

// ---------- preferences ----------

test('prefs: stored GM values load at startup and change rendering', async () => {
  const env = await exportOwned('markdown', {
    gmStore: { includeThinking: false, includeToolUse: false, includeAttachments: false, includeTimestamps: false },
  });
  const md = blobText(env);
  assert.deepEqual(md.match(/^## .*/gm), ['## Human', '## Claude', '## Human', '## Claude']);
  for (const gone of ['[thinking]', 'tool_use', 'tool_result', 'attachment']) {
    assert.ok(!md.includes(gone), gone);
  }
  assert.match(md, /## Claude\n\nAnswer: 2\n/);
});

test('prefs: defaults when GM storage is empty or throws', () => {
  const defaults = {
    format: 'markdown', includeThinking: true, includeToolUse: true, includeAttachments: true,
    includeTimestamps: true, copyInsteadOfDownload: false, zipArchive: false, projectZip: false, showUsageInline: true, showUsageInPanel: true,
    sendUsageToTracker: false, trackerToken: '',
    redactEmails: false, redactPhones: false, redactUrls: false, redactCustom: '', jsonOmit: [],
  };
  // JSON round trip: jsonOmit is an array from the script's own realm.
  const plain = (p) => JSON.parse(JSON.stringify(p));
  assert.deepEqual(plain(load().api.prefs), defaults);
  const env = load({ GM_getValue: () => { throw new Error('storage unavailable'); } });
  assert.deepEqual(plain(env.api.prefs), defaults);
});

test('prefs: savePref persists, and still updates memory when GM_setValue throws', () => {
  const env = load();
  env.api.savePref('includeThinking', false);
  assert.equal(env.store.get('includeThinking'), false);
  assert.equal(env.api.prefs.includeThinking, false);

  const broken = load({ GM_setValue: () => { throw new Error('quota'); } });
  broken.api.savePref('format', 'html');
  assert.equal(broken.api.prefs.format, 'html');
});

test('prefs: panel format buttons, arrow keys and switches persist choices', () => {
  const env = load();
  env.api.togglePanel();
  const nodes = env.walk(env.ctx.document.getElementById(PANEL_ID));
  const radio = (k) => nodes.find((n) => n.getAttribute('role') === 'radio' && n.getAttribute('data-k') === k);
  assert.equal(radio('markdown').getAttribute('aria-checked'), 'true');

  radio('json').dispatch('click');
  assert.equal(env.store.get('format'), 'json');
  assert.equal(radio('json').getAttribute('aria-checked'), 'true');
  assert.equal(radio('markdown').getAttribute('aria-checked'), 'false');

  const seg = radio('json').parent;
  seg.dispatch('keydown', { key: 'ArrowRight', preventDefault() {} });
  assert.equal(env.store.get('format'), 'html');
  seg.dispatch('keydown', { key: 'ArrowRight', preventDefault() {} });
  assert.equal(env.store.get('format'), 'markdown', 'wraps around');

  for (const key of ['includeThinking', 'includeToolUse', 'includeAttachments', 'includeTimestamps', 'copyInsteadOfDownload']) {
    const sw = nodes.find((n) => n.getAttribute('role') === 'switch' && n.getAttribute('data-k') === key);
    assert.ok(sw, key);
    sw.checked = !sw.checked;
    sw.dispatch('change');
    assert.equal(env.store.get(key), sw.checked, key);
  }
});

// ---------- clipboard failure ----------

test('clipboard: GM_setClipboard is used first with the full export', async () => {
  const writes = [];
  const env = await exportOwned('html', {
    gmStore: { copyInsteadOfDownload: true },
    GM_setClipboard: (text, type) => { writes.push([text, type]); },
    clipboard: { writeText: () => { throw new Error('should not be called'); } },
  });
  assert.equal(writes.length, 1);
  assert.equal(writes[0][1], 'text');
  assert.match(writes[0][0], /^<!doctype html>/);
  assert.equal(env.downloads.length, 0);
  assert.equal(statusText(env), 'Copied html to clipboard (4 messages)');
});

test('clipboard: navigator fallback succeeds when GM_setClipboard is missing', async () => {
  const writes = [];
  const env = await exportOwned('markdown', {
    gmStore: { copyInsteadOfDownload: true },
    GM_setClipboard: undefined,
    clipboard: { writeText: async (t) => { writes.push(t); } },
  });
  assert.equal(writes.length, 1);
  assert.match(writes[0], /^# Synthetic branched chat/);
  assert.equal(statusText(env), 'Copied markdown to clipboard (4 messages)');
});

test('clipboard: failure keeps the status as an error and skips the download', async () => {
  const env = load({
    pathname: CHAT_PATH, fetch: apiFetch(OWNED), gmStore: { copyInsteadOfDownload: true },
    GM_setClipboard: () => { throw new Error('no GM'); },
    clipboard: { writeText: () => Promise.reject(new Error('NotAllowedError')) },
  });
  await env.api.startExport('json');
  assert.equal(statusText(env), 'Export failed: Clipboard write failed');
  assert.equal(statusEl(env).getAttribute('data-state'), 'error');
  assert.equal(env.downloads.length, 0);
  assert.ok(env.notifications.some((n) => n.text === 'Export failed: Clipboard write failed'));
});

// ---------- DOM fallback: timeouts and restoration ----------

// A message-actions group whose copy button runs onClick(clipboard).
function group(isAssistant, onClick) {
  return {
    querySelector(sel) {
      if (sel.includes('feedback')) return isAssistant ? {} : null;
      if (sel.includes('action-bar-copy')) return { scrollIntoView() {}, click: onClick };
      return null;
    },
  };
}

function fallbackEnv(groups, extra = {}) {
  const calls = [];
  const clipboard = {
    id: 'page-clipboard',
    writeText(t) { calls.push({ self: this, t }); return Promise.resolve(); },
  };
  const original = clipboard.writeText;
  const env = load({
    pathname: CHAT_PATH, fakeClock: true, cookie: '', clipboard,
    querySelectorAll: () => groups(clipboard), ...extra,
  });
  return { env, clipboard, original, calls };
}

test('fallback: each copy waits at most 1.8 s, then all-missed exports fail cleanly', async () => {
  const { env, clipboard, calls } = fallbackEnv(() => [group(false, () => {}), group(true, () => {})]);
  const t0 = env.clock.now();
  await env.api.startExport('markdown');
  const waited = env.clock.now() - t0;
  assert.ok(waited >= 3600 && waited < 3800, `waited ${waited} ms`);
  assert.equal(statusText(env), 'Export failed: No messages were captured.');
  // writeText behaves like the page's original again.
  await clipboard.writeText('after');
  assert.deepEqual(calls.map((c) => [c.self, c.t]), [[clipboard, 'after']]);
});

test('fallback: captures the first non-empty string per message and labels senders', async () => {
  const { env } = fallbackEnv((clip) => [
    group(false, () => { clip.writeText(''); clip.writeText('   '); clip.writeText(42); clip.writeText('Q'); clip.writeText('dup'); }),
    group(true, () => { clip.writeText('A'); }),
  ]);
  const msgs = await env.api.extractViaDomFallback({ textContent: '' });
  assert.deepEqual([...msgs].map((m) => [m.sender, m.content[0].text]), [['human', 'Q'], ['assistant', 'A']]);
});

test('fallback: a throwing copy button still restores writeText and unlocks export', async () => {
  const { env, clipboard, calls } = fallbackEnv(() => [group(false, () => { throw new Error('detached node'); })]);
  await env.api.startExport('markdown');
  assert.equal(statusText(env), 'Export failed: detached node');
  await clipboard.writeText('after');
  assert.deepEqual(calls.map((c) => c.t), ['after']);

  // isExporting was reset: a second export runs instead of being refused.
  env.created.length = 0;
  await env.api.startExport('markdown');
  assert.equal(statusText(env), 'Export failed: detached node');
  assert.ok(!env.notifications.some((n) => /already running/.test(n.text)));
});

test('fallback: no clipboard API gives a clear error', async () => {
  const env = load({ pathname: CHAT_PATH, cookie: '', clipboard: undefined, querySelectorAll: () => [group(false, () => {})] });
  await env.api.startExport('markdown');
  assert.equal(statusText(env), 'Export failed: Clipboard API unavailable — cannot use DOM fallback.');
});

test('fallback: restores the exact original writeText function', async () => {
  const { env, clipboard, original } = fallbackEnv((clip) => [group(false, () => { clip.writeText('x'); })]);
  const before = Object.getOwnPropertyDescriptor(clipboard, 'writeText');
  await env.api.extractViaDomFallback({ textContent: '' });
  assert.equal(clipboard.writeText, original);
  assert.deepEqual(Object.getOwnPropertyDescriptor(clipboard, 'writeText'), before);
});

test('fallback: a prototype-only writeText is left with no own property afterwards', async () => {
  const proto = { writeText() { return Promise.resolve(); } };
  const clipboard = Object.create(proto);
  const env = load({
    pathname: CHAT_PATH, fakeClock: true, cookie: '', clipboard,
    querySelectorAll: () => [group(false, () => { clipboard.writeText('x'); })],
  });
  await env.api.extractViaDomFallback({ textContent: '' });
  assert.equal(Object.hasOwn(clipboard, 'writeText'), false);
  assert.equal(clipboard.writeText, proto.writeText);
});

test('fallback: writeText is restored exactly when the export throws', async () => {
  const { env, clipboard, original } = fallbackEnv(() => [group(false, () => { throw new Error('detached node'); })]);
  await assert.rejects(env.api.extractViaDomFallback({ textContent: '' }), /detached node/);
  assert.equal(clipboard.writeText, original);

  const proto = { writeText() { return Promise.resolve(); } };
  const protoClip = Object.create(proto);
  const env2 = load({
    pathname: CHAT_PATH, fakeClock: true, cookie: '', clipboard: protoClip,
    querySelectorAll: () => [group(false, () => { throw new Error('detached node'); })],
  });
  await assert.rejects(env2.api.extractViaDomFallback({ textContent: '' }), /detached node/);
  assert.equal(Object.hasOwn(protoClip, 'writeText'), false);
});

// ---------- UI restoration around exports ----------

test('export UI: button is busy during export and restored after; status removed after 3.5 s', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const env = load({
    pathname: CHAT_PATH, fakeClock: true,
    fetch: async (url) => (url.endsWith('/usage') ? jsonRes(500, {}) : (await gate, jsonRes(200, structuredClone(OWNED)))),
  });
  env.api.createButton();
  const btn = env.walk(env.body).find((n) => n.className === 'tce-fab' && n.getAttribute('aria-keyshortcuts'));
  const label = btn.children[1];

  const running = env.api.startExport('markdown');
  assert.equal(btn.disabled, true);
  assert.equal(btn.getAttribute('aria-busy'), 'true');
  assert.equal(label.textContent, 'Exporting…');

  // A second export while one runs is refused without a second fetch.
  await env.api.startExport('markdown');
  assert.ok(env.notifications.some((n) => n.text === 'An export is already running.'));
  assert.equal(env.fetchCalls.filter((u) => u.includes('chat_conversations')).length, 1);

  release();
  await running;
  assert.equal(btn.disabled, false);
  assert.equal(btn.getAttribute('aria-busy'), 'false');
  assert.equal(label.textContent, 'Export');
  assert.ok(env.ctx.document.getElementById(STATUS_ID), 'status visible right after export');

  const t0 = env.clock.now();
  while (env.ctx.document.getElementById(STATUS_ID) && env.clock.now() - t0 < 10000) {
    await new Promise((r) => setImmediate(r));
  }
  assert.equal(env.ctx.document.getElementById(STATUS_ID), null);
  assert.ok(env.clock.now() - t0 >= 3500);
  assert.ok(env.ctx.document.getElementById(BUTTON_ID));
});
