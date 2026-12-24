'use strict';

// #22 export preview, redaction and the JSON field filter. Every name,
// address, number and URL below is made up; fetch is stubbed.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { load, jsonRes, fixture } = require('./helpers/harness');

const PREVIEW_ID = 'tyhallcsu-claude-exporter-preview';
const CHAT = '00000000-0000-4000-8000-0000000000aa';
const plain = (v) => JSON.parse(JSON.stringify(v));
const golden = (name, version) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8')
  .split('<VERSION>').join(version);

// Synthetic chat with things worth redacting. 555-01xx numbers are reserved
// for fiction; example.com/.org are reserved domains.
const SENSITIVE = {
  uuid: CHAT,
  name: 'Notes for ada@example.com',
  model: 'example-model',
  current_leaf_message_uuid: '00000000-0000-4000-8000-000000005551',
  chat_messages: [
    { uuid: '00000000-0000-4000-8000-000000005550', parent_message_uuid: null, sender: 'human', index: 0,
      created_at: '2030-01-01T10:00:00Z',
      content: [{ type: 'text', text: 'Mail ada@example.com or call (555) 010-0199. Project Bluebird, see https://example.com/private?x=1.' }],
      attachments: [{ file_name: 'contacts.txt', extracted_content: 'bob@example.org, +1 555-010-0142, bluebird' }] },
    { uuid: '00000000-0000-4000-8000-000000005551', parent_message_uuid: '00000000-0000-4000-8000-000000005550',
      sender: 'assistant', index: 1, created_at: '2030-01-01T10:01:00Z',
      content: [
        { type: 'thinking', thinking: 'The user mentioned Bluebird and www.example.org/page.' },
        { type: 'tool_use', id: 'toolu_01', name: 'lookup', input: { email: 'ada@example.com' } },
        { type: 'tool_result', tool_use_id: 'toolu_01', content: [{ type: 'text', text: 'found 555.010.0177' }] },
        { type: 'text', text: 'Done. Nothing else to share.' },
      ] },
  ],
};

function chatEnv(opts = {}) {
  const methods = [];
  const env = load({
    pathname: `/chat/${CHAT}`, fakeClock: true,
    fetch: async (url, init) => {
      methods.push(String(init?.method ?? 'GET').toUpperCase());
      if (url.endsWith('/usage')) return jsonRes(500, {});
      return url.includes(`chat_conversations/${CHAT}`) ? jsonRes(200, structuredClone(opts.body ?? SENSITIVE)) : jsonRes(404, {});
    },
    ...opts,
  });
  return { ...env, methods };
}

const blobText = (env, i = 0) => {
  const part = env.blobs[i].parts[0];
  return typeof part === 'string' ? part : Buffer.from(part).toString('utf8');
};
const LEAKS = ['ada@example.com', 'bob@example.org', '010-0199', '555-010-0142', '555.010.0177',
  'https://example.com', 'www.example.org'];
const assertNoLeaks = (text) => { for (const s of LEAKS) assert.ok(!text.includes(s), `leaked ${s}`); };
const ALL_ON = { redactEmails: true, redactPhones: true, redactUrls: true, redactCustom: 'bluebird' };

// ---------- defaults stay byte-identical ----------

test('#22 defaults: JSON and Markdown are byte-identical to the pre-#22 output', () => {
  const env = load({ fakeClock: true });
  const data = fixture('owned-branched.json');
  const thread = env.api.buildActiveThread(data);
  const meta = { title: 'Synthetic branched chat', url: `https://claude.ai/chat/${data.uuid}` };
  const version = JSON.parse(env.api.buildJson(thread, meta, data)).exporter.version;
  // Golden files were written by the code before #22 (version masked).
  const wantJson = golden('golden-owned-branched.json.txt', version);
  const wantMd = golden('golden-owned-branched.md.txt', version);
  assert.equal(env.api.buildJson(thread, meta, data), wantJson);
  assert.equal(env.api.buildMarkdown(thread, meta), wantMd);
  // The full pipeline with default prefs changes nothing either.
  const prep = env.api.prepareExport(thread, meta);
  assert.equal(prep.thread, thread);
  assert.equal(prep.meta, meta);
  assert.equal(env.api.renderExport(prep.thread, prep.meta, data, 'json').content, wantJson);
  assert.equal(env.api.renderExport(prep.thread, prep.meta, data, 'markdown').content, wantMd);
  // An explicitly saved empty filter and empty custom list are also raw.
  const saved = load({ fakeClock: true, gmStore: { jsonOmit: [], redactCustom: '  \n ', redactEmails: false } });
  const p2 = saved.api.prepareExport(thread, meta);
  assert.equal(saved.api.renderExport(p2.thread, p2.meta, data, 'json').content, wantJson);
  assert.equal(saved.api.exportModeText(), '');
});

test('#22 defaults: a full export download matches the golden JSON', async () => {
  const env = load({
    pathname: '/chat/00000000-0000-4000-8000-000000000001', fakeClock: true, gmStore: { format: 'json' },
    fetch: async (url) => (url.endsWith('/usage') ? jsonRes(500, {}) : jsonRes(200, fixture('owned-branched.json'))),
  });
  await env.api.startExport();
  const got = blobText(env);
  const version = JSON.parse(got).exporter.version;
  // source_url is the page URL here, the same as the golden's.
  assert.equal(got, golden('golden-owned-branched.json.txt', version));
});

// ---------- redaction ----------

test('#22 redactText: emails, phones, URLs; ids and dates untouched', () => {
  const { api } = load();
  const rules = (p) => api.redactionRules({ redactEmails: false, redactPhones: false, redactUrls: false, redactCustom: '', ...p });
  const s = 'a.b+c@mail.example.com, (555) 010-0199, +1 555.010.0142, 5550100100, see https://example.com/x?y=1. and www.example.org';
  assert.equal(api.redactText(s, rules({ redactEmails: true })),
    '[redacted], (555) 010-0199, +1 555.010.0142, 5550100100, see https://example.com/x?y=1. and www.example.org');
  assert.equal(api.redactText(s, rules({ redactPhones: true })),
    'a.b+c@mail.example.com, [redacted], [redacted], [redacted], see https://example.com/x?y=1. and www.example.org');
  assert.equal(api.redactText(s, rules({ redactUrls: true })),
    'a.b+c@mail.example.com, (555) 010-0199, +1 555.010.0142, 5550100100, see [redacted]. and [redacted]');
  // Dates, times and uuid segments are not phone numbers.
  const keep = '2030-01-01T10:00:00Z 00000000-0000-4000-8000-000000005550 v2026.12.10.1 1,234,567';
  assert.equal(api.redactText(keep, rules({ redactPhones: true })), keep);
  assert.equal(api.redactText('nothing here', rules({})), 'nothing here');
});

test('#22 custom list: words any case at word edges, /regex/flags, invalid patterns reported', () => {
  const { api } = load();
  const parsed = api.parseCustomRedactions('Bluebird\n\n  /proj-\\d+/  \n/(/\n@corp\n/x*/');
  assert.deepEqual(plain(parsed.invalid), ['/(/']);
  const rules = { patterns: parsed.patterns };
  assert.equal(api.redactText('bluebird BLUEBIRD bluebirds proj-12 a@corp b', rules),
    '[redacted] [redacted] bluebirds [redacted] a[redacted] b');
  // A pattern that can match nothing does not sprinkle markers everywhere.
  assert.equal(api.redactText('xx y', { patterns: api.parseCustomRedactions('/x*/').patterns }), '[redacted] y');
  const r = api.redactionRules({ redactEmails: true, redactCustom: 'a\n/(/' });
  assert.deepEqual(plain(r.labels), ['emails', 'custom (1)']);
  assert.deepEqual(plain(r.invalid), ['/(/']);
});

test('#22 redactValue: string values only, structural keys kept', () => {
  const { api } = load();
  const rules = api.redactionRules({ redactCustom: '/\\d+/\nhuman\ntext' });
  const out = plain(api.redactValue({
    uuid: 'm-123', sender: 'human', created_at: '2030-01-01', index: 3, type: 'text',
    text: 'human 42', tool_use_id: 't-9', nested: [{ file_name: 'n 7.txt', ok: true }],
  }, rules));
  assert.deepEqual(out, {
    uuid: 'm-123', sender: 'human', created_at: '2030-01-01', index: 3, type: 'text',
    text: '[redacted] [redacted]', tool_use_id: 't-9', nested: [{ file_name: 'n [redacted].txt', ok: true }],
  });
});

for (const format of ['markdown', 'html', 'json']) {
  test(`#22 ${format} export is redacted everywhere, marked, and still well formed`, async () => {
    const env = chatEnv({ gmStore: { ...ALL_ON, format } });
    await env.api.startExport();
    const text = blobText(env);
    assertNoLeaks(text);
    assert.ok(!/bluebird/i.test(text));
    assert.ok(text.includes('[redacted]'));
    assert.match(env.downloads[0].filename, /^Notes_for_\[redacted\]_/);
    const labels = 'emails, URLs, phone numbers, custom (1)';
    if (format === 'json') {
      const doc = JSON.parse(text);
      assert.deepEqual(doc.redaction, labels.split(', '));
      assert.equal(doc.conversation_id, CHAT);
      assert.equal(doc.messages[0].uuid, SENSITIVE.chat_messages[0].uuid);
      assert.equal(doc.messages[0].created_at, '2030-01-01T10:00:00Z');
      assert.equal(doc.messages[1].content[1].input.email, '[redacted]');
      assert.equal(doc.messages[1].content[2].tool_use_id, 'toolu_01');
      assert.equal(doc.messages[0].attachments[0].extracted_content, '[redacted], [redacted], [redacted]');
    } else if (format === 'markdown') {
      assert.ok(text.includes(`- **Redacted:** ${labels}`));
      assert.ok(text.includes('- **Source:** [redacted]'));
    } else {
      assert.ok(text.includes(`redacted: ${labels}`));
      assert.ok(!text.includes('<script'));
      assert.match(text, /<title>Notes for \[redacted\]<\/title>/);
    }
    assert.ok(env.methods.every((m) => m === 'GET'));
  });
}

test('#22 ZIP export: the export file, attachment text and manifest are redacted', async () => {
  const env = chatEnv({ gmStore: { ...ALL_ON, zipArchive: true } });
  await env.api.startExport();
  assert.equal(env.blobs[0].type, 'application/zip');
  const bytes = Buffer.from(env.blobs[0].parts[0]);
  // STORE entries are uncompressed, so the archive bytes are searchable.
  const all = bytes.toString('utf8');
  assertNoLeaks(all);
  assert.ok(!/bluebird/i.test(all));
  assert.ok(all.includes('[redacted], [redacted], [redacted]'));
});

test('#22 batch export: chat files, names and the manifest are redacted', async () => {
  const id = '00000000-0000-4000-8000-0000000000bb';
  const env = load({
    pathname: '/new', fakeClock: true, gmStore: ALL_ON,
    fetch: async (url) => {
      if (url.endsWith('/usage')) return jsonRes(500, {});
      return jsonRes(200, { ...structuredClone(SENSITIVE), uuid: id, name: 'Call 555-010-0100 re Bluebird' });
    },
  });
  await env.api.startProjectExport('markdown', { chats: [{ id, name: 'Call 555-010-0100 re Bluebird' }], projectId: null, label: 'claude_chats' });
  assert.equal(env.downloads.length, 2);
  assert.match(env.downloads[0].filename, /^Call_\[redacted\]_re_\[redacted\]_00000000_/);
  for (let i = 0; i < env.blobs.length; i++) {
    const t = blobText(env, i);
    assertNoLeaks(t);
    assert.ok(!/bluebird|555-010-0100/i.test(t));
  }
  const manifest = JSON.parse(blobText(env, 1));
  assert.equal(manifest.chats[0].name, 'Call [redacted] re [redacted]');
  assert.deepEqual(manifest.redaction, ['emails', 'URLs', 'phone numbers', 'custom (1)']);
});

// ---------- JSON field filter ----------

test('#22 filterJson: each field can be left out; the file says what was omitted', () => {
  const env = load({ fakeClock: true });
  const { api } = env;
  const data = structuredClone(SENSITIVE);
  const thread = api.buildActiveThread(data);
  const meta = { title: 't', url: 'https://claude.ai/chat/x' };
  const build = (omit) => JSON.parse(api.buildJson(thread, meta, data, { omit }));
  const raw = build([]);
  assert.equal(raw.json_fields, undefined);

  const noIds = build(['ids']);
  assert.equal(noIds.conversation_id, undefined);
  assert.equal(noIds.messages[0].uuid, undefined);
  assert.equal(noIds.messages[1].content[1].id, undefined);
  assert.equal(noIds.messages[1].content[2].tool_use_id, undefined);
  assert.equal(noIds.messages[0].created_at, '2030-01-01T10:00:00Z');
  assert.deepEqual(noIds.json_fields, { omitted: ['ids'] });

  const noTime = build(['timestamps']);
  assert.equal(noTime.exported_at, undefined);
  assert.equal(noTime.messages[0].created_at, undefined);
  assert.equal(noTime.messages[0].uuid, raw.messages[0].uuid);

  const lean = build(['tools', 'model', 'thinking', 'source', 'attachments', 'bogus']);
  assert.equal(lean.model, undefined);
  assert.equal(lean.source_url, undefined);
  assert.equal(lean.messages[0].attachments, undefined);
  assert.equal(lean.messages[0].files, undefined);
  assert.deepEqual(lean.messages[1].content.map((b) => b.type), ['text']);
  assert.deepEqual(lean.json_fields.omitted, ['model', 'source', 'attachments', 'thinking', 'tools']);
  assert.equal(lean.title, 't');

  // Omitted-message markers from a selection pass through untouched.
  const sel = api.applySelection(thread, new Set([1]));
  const doc = JSON.parse(api.buildJson(sel, { ...meta, selection: { selected: 1, total: 2 } }, data, { omit: ['ids'] }));
  assert.deepEqual(doc.messages[0], { omitted: true, count: 1, from: 1, to: 1 });
});

test('#22 JSON filter only touches JSON; Markdown ignores it', async () => {
  const env = chatEnv({ gmStore: { jsonOmit: ['thinking', 'model'], format: 'markdown' } });
  await env.api.startExport();
  assert.ok(blobText(env).includes('[thinking]'));
  const json = chatEnv({ gmStore: { jsonOmit: ['thinking', 'model'], format: 'json' } });
  await json.api.startExport();
  const doc = JSON.parse(blobText(json));
  assert.equal(doc.model, undefined);
  assert.ok(!doc.messages[1].content.some((b) => b.type === 'thinking'));
});

// ---------- preview dialog ----------

async function openPreview(opts = {}) {
  const env = chatEnv(opts);
  await env.api.openPreviewDialog();
  const dlg = env.ctx.document.getElementById(PREVIEW_ID);
  assert.ok(dlg, 'preview dialog rendered');
  const all = env.walk(dlg);
  const find = (pred) => all.find(pred);
  return {
    env, dlg,
    text: find((n) => n.className === 'tce-preview'),
    info: find((n) => n.className === 'tce-info'),
    mode: find((n) => n.id === `${PREVIEW_ID}-mode`),
    fmt: find((n) => n.tagName === 'SELECT'),
    custom: find((n) => n.className === 'tce-custom'),
    fieldsets: all.filter((n) => n.tagName === 'FIELDSET'),
    box: (label) => find((n) => n.className === 'tce-check' && n.children[1].textContent === label)?.children[0],
    btn: (t) => find((n) => n.tagName === 'BUTTON' && n.textContent === t),
  };
}
const check = (cb, on) => { cb.checked = on; cb.dispatch('change'); };

test('#22 preview shows the export read-only with format, count, size and source', async () => {
  const p = await openPreview();
  assert.equal(p.dlg.attrs.role, 'dialog');
  assert.equal(p.text.tagName, 'TEXTAREA');
  assert.equal(p.text.readOnly, true);
  assert.match(p.text.value, /^# Notes for ada@example\.com\n/);
  const bytes = Buffer.byteLength(p.text.value);
  assert.equal(p.info.textContent, `Markdown · 2 messages · ${p.env.api.formatBytes(bytes)} · source: conversation API`);
  assert.equal(p.mode.textContent, 'Redaction: off');
  assert.equal(p.fieldsets[1].hidden, true, 'JSON fields hidden for Markdown');
  // Native controls, all labelled.
  assert.ok(p.box('Emails') && p.box('URLs') && p.box('Phone numbers'));
  assert.ok(p.custom.attrs['aria-label']);
  assert.ok(p.fmt.attrs['aria-label']);
  assert.ok(p.env.methods.every((m) => m === 'GET'));
});

test('#22 preview: redaction toggles re-render live and persist', async () => {
  const p = await openPreview();
  check(p.box('Emails'), true);
  assert.ok(!p.text.value.includes('ada@example.com'));
  assert.ok(p.text.value.includes('(555) 010-0199'));
  assert.equal(p.env.store.get('redactEmails'), true);
  assert.equal(p.mode.textContent, 'Redaction: emails');
  p.custom.value = 'bluebird\n/[/';
  p.custom.dispatch('input');
  await new Promise((r) => setTimeout(r, 300)); // typing is debounced (250 ms)
  assert.ok(!/bluebird/i.test(p.text.value));
  assert.equal(p.env.store.get('redactCustom'), 'bluebird\n/[/');
  assert.equal(p.mode.textContent, 'Redaction: emails, custom (1) · Skipped invalid pattern: /[/');
  assert.equal(p.mode.attrs['data-invalid'], 'true');
});

test('#22 preview: JSON fields checkboxes filter the JSON and show the mode', async () => {
  const p = await openPreview();
  p.fmt.value = 'json';
  p.fmt.dispatch('change');
  assert.equal(p.env.store.get('format'), 'json');
  assert.equal(p.fieldsets[1].hidden, false);
  assert.match(p.info.textContent, /^JSON · 2 messages · /);
  assert.equal(p.mode.textContent, 'Redaction: off · JSON: raw, all fields');
  const modelBox = p.box('Model');
  assert.equal(modelBox.checked, true);
  check(modelBox, false);
  check(p.box('Thinking blocks'), false);
  const doc = JSON.parse(p.text.value);
  assert.equal(doc.model, undefined);
  assert.deepEqual(doc.json_fields.omitted, ['model', 'thinking']);
  assert.deepEqual(plain(p.env.store.get('jsonOmit')), ['model', 'thinking']);
  assert.equal(p.mode.textContent, 'Redaction: off · JSON: filtered, omits model, thinking');
  check(modelBox, true);
  assert.deepEqual(plain(p.env.store.get('jsonOmit')), ['thinking']);
});

test('#22 preview Download and Copy export exactly what was previewed', async () => {
  const p = await openPreview({ gmStore: { ...ALL_ON, format: 'json' } });
  const shown = p.text.value;
  const convFetches = () => p.env.fetchCalls.filter((u) => u.includes('/chat_conversations/')).length;
  assert.equal(convFetches(), 1);
  p.btn('Download').dispatch('click');
  while (p.env.downloads.length < 1) await new Promise((r) => setImmediate(r));
  assert.equal(p.env.ctx.document.getElementById(PREVIEW_ID), null, 'dialog closed');
  assert.equal(blobText(p.env), shown);
  assert.equal(convFetches(), 1, 'the previewed thread is reused, not fetched again');

  let copied = null;
  const c = await openPreview({ gmStore: { format: 'markdown' }, GM_setClipboard: (t) => { copied = t; } });
  const md = c.text.value;
  c.btn('Copy').dispatch('click');
  while (copied === null) await new Promise((r) => setImmediate(r));
  assert.equal(copied, md);
  assert.equal(c.env.downloads.length, 0);
});

test('#22 preview: Escape and Close close the dialog; reopening toggles', async () => {
  const p = await openPreview();
  let onKey = null;
  p.env.ctx.document.addEventListener = (t, fn) => { if (t === 'keydown') onKey = fn; };
  p.btn('Close').dispatch('click');
  assert.equal(p.env.ctx.document.getElementById(PREVIEW_ID), null);
  await p.env.api.openPreviewDialog();
  assert.ok(p.env.ctx.document.getElementById(PREVIEW_ID));
  onKey({ key: 'Escape', stopPropagation() {} });
  assert.equal(p.env.ctx.document.getElementById(PREVIEW_ID), null);
});

test('#22 preview off a chat page shows an error and no dialog', async () => {
  const env = load({ pathname: '/new', fakeClock: true });
  await env.api.openPreviewDialog();
  assert.equal(env.ctx.document.getElementById(PREVIEW_ID), null);
  assert.ok(env.notifications.some((n) => /^Preview failed: Open a chat/.test(n.text)));
});

test('#22 options panel has Preview… and names an active redaction / JSON filter', () => {
  const off = load({ pathname: `/chat/${CHAT}` });
  off.api.togglePanel();
  const panel = off.ctx.document.getElementById('tyhallcsu-claude-exporter-panel');
  const nodes = off.walk(panel);
  assert.ok(nodes.some((n) => n.tagName === 'BUTTON' && n.textContent === 'Preview…'));
  assert.equal(nodes.find((n) => /tce-mode/.test(n.className)).hidden, true);

  const on = load({ pathname: `/chat/${CHAT}`, gmStore: { redactUrls: true, jsonOmit: ['ids'] } });
  on.api.togglePanel();
  const mode = on.walk(on.ctx.document.getElementById('tyhallcsu-claude-exporter-panel')).find((n) => /tce-mode/.test(n.className));
  assert.equal(mode.hidden, false);
  assert.equal(mode.textContent, 'Redacting URLs · JSON omits ids');
});

test('#22 formatBytes', () => {
  const { api } = load();
  assert.equal(api.formatBytes(10), '10 B');
  assert.equal(api.formatBytes(2048), '2.0 KB');
  assert.equal(api.formatBytes(3 * 1024 * 1024), '3.0 MB');
});

// ---------- international phones and collision-safe names (follow-ups of #56) ----------

const phoneRules = (api) => api.redactionRules({ redactEmails: false, redactPhones: true, redactUrls: false, redactCustom: '' });

test('phone redaction: international formats are redacted (table)', () => {
  const { api } = load();
  const rules = phoneRules(api);
  const positives = [
    ['call +44 20 7946 0958 today', 'call [redacted] today'],
    ['+49 30 901820', '[redacted]'],
    ['+49 30 901820.', '[redacted].'],
    ['(+33.1.23.45.67.89)', '([redacted])'],
    ['+33.1.23.45.67.89', '[redacted]'],
    ['+81-3-1234-5678', '[redacted]'],
    ['+442079460958', '[redacted]'],
    ['+61 (2) 5550 1234', '[redacted]'],
    ['a: +34 91 555 01 23, b: +1 555-010-0142', 'a: [redacted], b: [redacted]'],
  ];
  for (const [input, want] of positives) assert.equal(api.redactText(input, rules), want, input);
});

test('phone redaction: dates, times, versions, ids and digit runs are kept (table)', () => {
  const { api } = load();
  const rules = phoneRules(api);
  const negatives = [
    '2030-01-01', '2030-01-01T10:00:00+0200', '2030-01-01T10:00:00+02:00', '10:30:45', 'v2026.12.10.1', '1.2.3.4',
    '12.34.56.78', '00000000-0000-4000-8000-000000005550', '+5', '+12 34', 'C++ 11 and +1 2 3',
    '1234567890123456789', '3.14159265358979', '1,234,567', 'x = 123456789012',
    'build 20261210', 'ver 1.20.300.4000',
  ];
  for (const input of negatives) assert.equal(api.redactText(input, rules), input, input);
  // Long digit runs inside a code block are left alone.
  const code = '```\nconst id = 123456789012345678;\nlet t = "2030-01-01 10:00:00";\n```';
  assert.equal(api.redactText(code, rules), code);
});

test('redacted file names keep the chat id prefix, so colliding redacted titles stay distinct', () => {
  const { api } = load();
  const rules = api.redactionRules({ redactEmails: true, redactPhones: true, redactUrls: false, redactCustom: '' });
  const a = api.redactedFileBase('ada@example.com', 'aaaaaaaa-0000-4000-8000-000000000001', rules);
  const b = api.redactedFileBase('bob@example.org', 'bbbbbbbb-0000-4000-8000-000000000002', rules);
  assert.equal(a, '[redacted]_aaaaaaaa');
  assert.equal(b, '[redacted]_bbbbbbbb');
  assert.notEqual(a, b);
  // Phone titles are redacted from the raw text, not the sanitized one.
  assert.equal(api.redactedFileBase('Call +44 20 7946 0958', 'cccccccc-0', rules), 'Call_[redacted]_cccccccc');
  // Raw (no redaction) keeps the title; a missing title still gets a name.
  const off = api.redactionRules({ redactEmails: false, redactPhones: false, redactUrls: false, redactCustom: '' });
  assert.equal(api.redactedFileBase('Plain title', 'dddddddd-0', off), 'Plain_title_dddddddd');
  assert.equal(api.redactedFileBase('', 'eeeeeeee-0', rules), 'claude_conversation_eeeeeeee');
});

test('batch names for two titles that redact identically stay distinct (also case-insensitively)', () => {
  const { api } = load();
  const ids = ['aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000002'];
  const chats = ids.map((id, i) => ({ id, name: i ? 'bob@example.org' : 'ada@example.com' }));
  const rules = api.redactionRules({ redactEmails: true, redactPhones: false, redactUrls: false, redactCustom: '' });
  const bases = chats.map((c) => api.redactedFileBase(c.name, c.id, rules));
  assert.equal(new Set(bases.map((b) => b.toLowerCase())).size, 2);
  const unique = api.uniqueNamer();
  const same = ['x_1.md', 'X_1.md'].map(unique);
  assert.notEqual(same[0].toLowerCase(), same[1].toLowerCase());
});
