'use strict';

// cut31-expanel: lasting error messages (audit item 7), the macOS shortcut
// (8), the debounced and capped preview (11) and one-dialog-at-a-time panel
// semantics (13). All chats are synthetic; fetch is stubbed.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { load, jsonRes } = require('./helpers/harness');

const STATUS_ID = 'tyhallcsu-claude-exporter-status';
const PANEL_ID = 'tyhallcsu-claude-exporter-panel';
const SELECT_ID = 'tyhallcsu-claude-exporter-select';
const BATCH_ID = 'tyhallcsu-claude-exporter-batch';
const PREVIEW_ID = 'tyhallcsu-claude-exporter-preview';
const CHAT = '00000000-0000-4000-8000-0000000000ee';

// init() isn't in the harness exports; expose it the same way the harness
// exposes the rest (only for loads made inside withInit).
const SRC = path.join(__dirname, '..', 'claude-ai-chat-exporter.user.js');
function withInit(fn) {
  const real = fs.readFileSync;
  fs.readFileSync = function (file, ...rest) {
    const out = real.call(this, file, ...rest);
    return file === SRC ? out.replace('setTimeout(init, 600);', 'globalThis.__init = init; setTimeout(init, 600);') : out;
  };
  try { return fn(); } finally { fs.readFileSync = real; }
}

function chatData(text = 'Hello there.') {
  return {
    uuid: CHAT, name: 'Synthetic chat', model: 'example-model',
    current_leaf_message_uuid: 'm2',
    chat_messages: [
      { uuid: 'm1', parent_message_uuid: null, sender: 'human', index: 0, created_at: '2030-01-01T10:00:00Z',
        content: [{ type: 'text', text: 'Question?' }] },
      { uuid: 'm2', parent_message_uuid: 'm1', sender: 'assistant', index: 1, created_at: '2030-01-01T10:01:00Z',
        content: [{ type: 'text', text }] },
    ],
  };
}

// Records document keydown listeners and dispatches like the DOM: a listener
// removed during dispatch is not called.
function recordDocListeners(env) {
  const listeners = [];
  env.ctx.document.addEventListener = (type, fn) => listeners.push([type, fn]);
  env.ctx.document.removeEventListener = (type, fn) => {
    const i = listeners.findIndex(([t, f]) => t === type && f === fn);
    if (i >= 0) listeners.splice(i, 1);
  };
  const press = (key) => {
    for (const entry of [...listeners]) {
      if (entry[0] === 'keydown' && listeners.includes(entry)) entry[1]({ key, stopPropagation() {}, preventDefault() {} });
    }
  };
  return { listeners, press };
}

const byId = (env, id) => env.ctx.document.getElementById(id);
const statuses = (env) => env.walk(env.body).filter((n) => n.id === STATUS_ID);
const gearOf = (env) => env.walk(byId(env, 'tyhallcsu-claude-exporter-button')).find((n) => n.className === 'tce-fab tce-gear');

// ---------- 7: error messages ----------

test('error toast: role=alert, still there after 10 s, labelled close button removes it', async () => {
  const env = load({ fakeClock: true, pathname: `/chat/${CHAT}`, fetch: async () => jsonRes(500, {}),
    querySelectorAll: () => [] });
  await env.api.startExport('markdown');
  await new Promise((r) => env.clock.setTimeout(r, 10000));
  const [st] = statuses(env);
  assert.ok(st, 'error toast still attached after 10 s');
  assert.equal(st.getAttribute('data-state'), 'error');
  assert.equal(st.getAttribute('role'), 'alert');
  assert.equal(st.getAttribute('aria-live'), 'assertive');
  assert.match(st.textContent, /^Export failed: /);
  const close = st.children.find((n) => n.tagName === 'BUTTON');
  assert.equal(close.getAttribute('aria-label'), 'Dismiss error message');
  close.dispatch('click');
  assert.equal(statuses(env).length, 0);
});

test('error toast: the dialog openers and project export keep their errors too', async () => {
  const env = load({ fakeClock: true, pathname: `/chat/${CHAT}`, fetch: async () => jsonRes(500, {}),
    querySelectorAll: () => [] });
  await env.api.openPreviewDialog();
  await new Promise((r) => env.clock.setTimeout(r, 10000));
  assert.equal(statuses(env).length, 1);
  assert.match(statuses(env)[0].textContent, /^Preview failed: /);
  assert.equal(statuses(env)[0].getAttribute('role'), 'alert');

  // A new status replaces the error that wasn't dismissed.
  await env.api.openSelectDialog();
  await new Promise((r) => env.clock.setTimeout(r, 10000));
  assert.equal(statuses(env).length, 1);

  const proj = load({ fakeClock: true, pathname: '/project/p1', fetch: async () => jsonRes(500, {}) });
  await proj.api.startProjectExport('markdown');
  await new Promise((r) => proj.clock.setTimeout(r, 20000));
  const [st] = statuses(proj);
  assert.equal(st?.getAttribute('data-state'), 'error');
  assert.ok(st.children.some((n) => n.getAttribute('aria-label') === 'Dismiss error message'));
});

test('success toast is unchanged: role=status, removed after 3.5 s, no close button', async () => {
  const env = load({ fakeClock: true, pathname: `/chat/${CHAT}`, fetch: async () => jsonRes(200, chatData()) });
  await env.api.startExport('markdown');
  const [st] = statuses(env);
  assert.equal(st.getAttribute('data-state'), 'success');
  assert.equal(st.getAttribute('role'), 'status');
  assert.equal(st.getAttribute('aria-live'), 'polite');
  assert.equal(st.children.length, 0);
  await new Promise((r) => env.clock.setTimeout(r, 3600));
  assert.equal(statuses(env).length, 0);
});

// ---------- 8: shortcut ----------

test('Alt+Shift+E matches e.code KeyE (macOS types ´) and still matches e.key', async () => {
  for (const evt of [{ key: '´', code: 'KeyE' }, { key: 'E', code: 'KeyE' }, { key: 'e', code: 'Unidentified' }]) {
    const env = withInit(() => load({ pathname: `/chat/${CHAT}`, fetch: async () => jsonRes(200, chatData()) }));
    const keys = [];
    env.ctx.window.addEventListener = (type, fn) => { if (type === 'keydown') keys.push(fn); };
    env.ctx.__init();
    assert.equal(keys.length, 1);
    let prevented = false;
    keys[0]({ altKey: true, shiftKey: true, ...evt, preventDefault() { prevented = true; } });
    assert.ok(prevented, `${evt.key}/${evt.code} handled`);
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(env.fetchCalls.length > 0, true, 'an export started');
  }
  const env = withInit(() => load({ pathname: `/chat/${CHAT}` }));
  const keys = [];
  env.ctx.window.addEventListener = (type, fn) => { if (type === 'keydown') keys.push(fn); };
  env.ctx.__init();
  let prevented = false;
  keys[0]({ altKey: true, shiftKey: false, key: 'e', code: 'KeyE', preventDefault() { prevented = true; } });
  keys[0]({ altKey: false, shiftKey: true, key: 'E', code: 'KeyE', preventDefault() { prevented = true; } });
  assert.equal(prevented, false);
});

// ---------- 11: preview ----------

function previewEnv(text) {
  const env = load({ fakeClock: true, pathname: `/chat/${CHAT}` });
  const data = chatData(text);
  const thread = env.api.buildActiveThread(data);
  env.api.buildPreviewDialog({ data, thread, url: `https://claude.ai/chat/${CHAT}`, title: 'Synthetic chat', source: 'conversation API' });
  const all = env.walk(byId(env, PREVIEW_ID));
  return {
    env, data, thread,
    text: all.find((n) => n.className === 'tce-preview'),
    info: all.find((n) => n.className === 'tce-info'),
    custom: all.find((n) => n.className === 'tce-custom'),
    btn: (t) => all.find((n) => n.tagName === 'BUTTON' && n.textContent === t),
  };
}

test('preview: a burst of five keystrokes renders once, after the pause', async () => {
  const p = previewEnv('Project Bluebird is on.');
  let renders = 0;
  let value = p.text.value;
  Object.defineProperty(p.text, 'value', { get: () => value, set: (v) => { renders++; value = v; } });
  for (const s of ['b', 'bl', 'blu', 'blue', 'bluebird']) {
    p.custom.value = s;
    p.custom.dispatch('input');
  }
  assert.equal(renders, 0, 'nothing rendered while typing');
  assert.equal(p.env.store.get('redactCustom'), 'bluebird', 'the pref is saved at once');
  await new Promise((r) => p.env.clock.setTimeout(r, 1000));
  assert.equal(renders, 1);
  assert.ok(!/bluebird/i.test(value));
});

test('preview: a big export is capped in the text area; size and Download use the full output', async () => {
  const big = '🙂'.repeat(150000); // 300000 UTF-16 units, 600 KB
  const p = previewEnv(big);
  assert.ok(p.text.value.length <= 200000);
  assert.ok(!/[\uD800-\uDBFF]$/.test(p.text.value), 'no split surrogate pair');
  const full = p.env.api.renderExport(p.thread, { title: 'Synthetic chat', url: `https://claude.ai/chat/${CHAT}` }, p.data, 'markdown').content;
  assert.ok(full.startsWith(p.text.value));
  const size = p.env.api.formatBytes(Buffer.byteLength(full));
  assert.match(p.info.textContent, new RegExp(`^Markdown · 2 messages · ${size.replace('.', '\\.')} · source: conversation API · preview truncated to the first `));
  assert.match(p.info.textContent, /Download and Copy export everything$/);

  p.btn('Download').dispatch('click');
  await new Promise((r) => p.env.clock.setTimeout(r, 0));
  const blob = p.env.blobs.at(-1);
  assert.ok(blob.parts.join('').includes(big), 'download has the whole chat');
});

test('preview: a small export is shown whole with no truncation note', () => {
  const p = previewEnv('Short.');
  assert.ok(p.text.value.includes('Short.'));
  assert.doesNotMatch(p.info.textContent, /truncated/);
});

// ---------- 13: panel and dialogs ----------

function dialogEnv() {
  const env = load({ pathname: `/chat/${CHAT}` });
  env.api.createButton();
  const gear = gearOf(env);
  let gearFocus = 0;
  gear.focus = () => { gearFocus++; };
  const docs = recordDocListeners(env);
  const data = chatData();
  const loaded = { data, thread: env.api.buildActiveThread(data), url: `https://claude.ai/chat/${CHAT}`, title: 'Synthetic chat' };
  const chats = [{ uuid: CHAT, name: 'Synthetic chat', updated_at: '2030-01-01T10:00:00Z' }];
  return {
    env, gear, docs, loaded, gearFocus: () => gearFocus,
    open: {
      panel: () => env.api.togglePanel(),
      select: () => env.api.buildSelectDialog(loaded),
      batch: () => env.api.buildBatchDialog({ chats, projectId: null, label: null }),
      preview: () => env.api.buildPreviewDialog({ ...loaded, source: 'conversation API' }),
    },
    shown: () => [PANEL_ID, SELECT_ID, BATCH_ID, PREVIEW_ID].filter((id) => byId(env, id)),
  };
}

test('gear toggles aria-expanded with the panel', () => {
  const d = dialogEnv();
  assert.equal(d.gear.getAttribute('aria-expanded'), 'false');
  d.open.panel();
  assert.equal(d.gear.getAttribute('aria-expanded'), 'true');
  d.open.panel();
  assert.equal(d.gear.getAttribute('aria-expanded'), 'false');
  d.open.panel();
  d.docs.press('Escape');
  assert.equal(d.gear.getAttribute('aria-expanded'), 'false');
  assert.deepEqual(d.shown(), []);
});

test('opening any dialog closes the others; one Escape closes only the open one', () => {
  const d = dialogEnv();
  d.open.panel();
  d.open.select();
  assert.deepEqual(d.shown(), [SELECT_ID]);
  assert.equal(d.gear.getAttribute('aria-expanded'), 'false');
  d.open.batch();
  assert.deepEqual(d.shown(), [BATCH_ID]);
  d.open.preview();
  assert.deepEqual(d.shown(), [PREVIEW_ID]);
  d.open.select();
  assert.deepEqual(d.shown(), [SELECT_ID]);
  d.open.panel();
  assert.deepEqual(d.shown(), [PANEL_ID]);
  d.open.preview();
  assert.equal(d.docs.listeners.filter(([t]) => t === 'keydown').length, 1, 'one Escape handler');
  d.docs.press('Escape');
  assert.deepEqual(d.shown(), []);
  assert.equal(d.docs.listeners.filter(([t]) => t === 'keydown').length, 0);
});

test('closing a dialog returns focus to its opener, or the gear when the opener is gone', () => {
  for (const kind of ['select', 'batch', 'preview']) {
    const d = dialogEnv();
    let openerFocus = 0;
    const opener = { isConnected: true, focus() { openerFocus++; } };
    d.env.ctx.document.activeElement = opener;
    d.open[kind]();
    d.env.ctx.document.activeElement = undefined;
    d.docs.press('Escape');
    assert.equal(openerFocus, 1, `${kind}: focus back to the opener`);
    assert.equal(d.gearFocus(), 0);

    // Opened from a panel button: the panel (and the button) is gone.
    opener.isConnected = false;
    d.env.ctx.document.activeElement = opener;
    d.open[kind]();
    d.docs.press('Escape');
    assert.equal(openerFocus, 1);
    assert.equal(d.gearFocus(), 1, `${kind}: focus falls back to the gear`);

    // Replaced by another dialog: no focus move.
    d.open[kind]();
    d.open.panel();
    assert.equal(d.gearFocus(), 1);
  }
});

test('preview: leaving the custom box renders at once, and only when something is pending', async () => {
  const p = previewEnv('Project Bluebird is on.');
  p.custom.value = 'bluebird';
  p.custom.dispatch('input');
  assert.match(p.text.value, /bluebird/i, 'still waiting for the pause');
  p.custom.dispatch('change');
  assert.ok(!/bluebird/i.test(p.text.value));
  p.text.value = 'unchanged';
  p.custom.dispatch('change');
  await new Promise((r) => p.env.clock.setTimeout(r, 1000));
  assert.equal(p.text.value, 'unchanged');
});

// ---------- cut56: shortcut in a text field, one status at a time ----------

test('Option+Shift+E typing ´ in a text field is left alone; a real E still exports there', async () => {
  const fields = [{ tagName: 'TEXTAREA' }, { tagName: 'INPUT' }, { tagName: 'DIV', isContentEditable: true }];
  const fire = async (evt) => {
    const env = withInit(() => load({ pathname: `/chat/${CHAT}`, fetch: async () => jsonRes(200, chatData()) }));
    const keys = [];
    env.ctx.window.addEventListener = (type, fn) => { if (type === 'keydown') keys.push(fn); };
    env.ctx.__init();
    await new Promise((r) => setTimeout(r, 0));
    const before = env.fetchCalls.length;
    let prevented = false;
    keys[0]({ altKey: true, shiftKey: true, ...evt, preventDefault() { prevented = true; } });
    await new Promise((r) => setTimeout(r, 0));
    return { prevented, exported: env.fetchCalls.length > before };
  };
  for (const target of fields) {
    const typed = await fire({ key: '´', code: 'KeyE', target });
    assert.deepEqual(typed, { prevented: false, exported: false }, `´ in ${target.tagName}`);
    const real = await fire({ key: 'E', code: 'KeyE', target });
    assert.deepEqual(real, { prevented: true, exported: true }, `E in ${target.tagName}`);
  }
  assert.deepEqual(await fire({ key: '´', code: 'KeyE', target: { tagName: 'BODY' } }), { prevented: true, exported: true });
});

test('a success toast still showing is replaced by the next export, not stacked', async () => {
  const env = load({ fakeClock: true, pathname: `/chat/${CHAT}`, fetch: async () => jsonRes(200, chatData()) });
  await env.api.startExport('markdown');
  assert.equal(statuses(env)[0].getAttribute('data-state'), 'success');
  await env.api.startExport('markdown');
  assert.equal(statuses(env).length, 1);

  const proj = load({ fakeClock: true, pathname: '/project/p1', fetch: async (url) => {
    if (url.endsWith('/projects/p1/conversations')) return jsonRes(200, { data: [{ uuid: CHAT, name: 'Synthetic chat' }] });
    return url.includes(`chat_conversations/${CHAT}?`) ? jsonRes(200, chatData()) : jsonRes(404, {});
  } });
  await proj.api.startProjectExport('markdown');
  assert.equal(statuses(proj)[0].getAttribute('data-state'), 'success');
  await proj.api.startExport('markdown');
  assert.equal(statuses(proj).length, 1, 'project export toasts (8 s) do not stack either');
});
