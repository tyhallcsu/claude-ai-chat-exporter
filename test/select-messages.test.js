'use strict';

// Issue #23: export selected messages or a range from the active thread.
// Synthetic fixtures only; fetch, clipboard and GM_* are stubbed.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, jsonRes } = require('./helpers/harness');

const CHAT_PATH = '/chat/00000000-0000-4000-8000-000000000023';
const SELECT_ID = 'tyhallcsu-claude-exporter-select';

// Six alternating turns, flat (no parent links), so thread order = index order.
const CHAT = {
  uuid: '00000000-0000-4000-8000-000000000023',
  name: 'Synthetic selection chat',
  chat_messages: [1, 2, 3, 4, 5, 6].map((n) => ({
    uuid: `m${n}`,
    index: n - 1,
    sender: n % 2 ? 'human' : 'assistant',
    created_at: `2030-01-0${n}T00:00:00Z`,
    content: [{ type: 'text', text: `synthetic message ${n}` }],
  })),
};

function env(opts = {}) {
  return load({
    pathname: CHAT_PATH,
    gmStore: { includeTimestamps: false, ...opts.gmStore },
    fetch: async (url) => {
      if (url.endsWith('/usage')) return jsonRes(500, {});
      if (!url.includes('/chat_conversations/')) throw new Error(`unexpected url ${url}`);
      return jsonRes(200, structuredClone(CHAT));
    },
  });
}

const blobText = (e) => e.blobs[e.blobs.length - 1].parts.join('');
const find = (e, root, pred) => e.walk(root).find(pred);
const byText = (e, root, text) => find(e, root, (n) => n.tagName === 'BUTTON' && n.textContent === text);

async function openDialog(opts) {
  const e = env(opts);
  await e.api.openSelectDialog();
  const dlg = e.ctx.document.getElementById(SELECT_ID);
  assert.ok(dlg, 'selection dialog rendered');
  const boxes = e.walk(dlg).filter((n) => n.tagName === 'INPUT' && n.type === 'checkbox');
  const range = find(e, dlg, (n) => n.className === 'tce-range');
  const count = find(e, dlg, (n) => n.className === 'tce-count');
  return { e, dlg, boxes, range, count };
}

// ---------- pure helpers ----------

test('#23 parseRange: positions and contiguous ranges, 1-based', () => {
  const { api } = load();
  assert.deepEqual([...api.parseRange('1-3, 5', 6)], [0, 1, 2, 4]);
  assert.deepEqual([...api.parseRange(' 4 ', 6)], [3]);
  assert.deepEqual([...api.parseRange('5-2', 6)].sort(), [1, 2, 3, 4], 'reversed range is normalized');
  assert.deepEqual([...api.parseRange('2–4', 6)], [1, 2, 3], 'en dash accepted');
  for (const bad of ['', '0', '7', '1-7', 'a', '1,,x', '2-', '-3']) {
    assert.equal(api.parseRange(bad, 6), null, bad);
  }
});

test('#23 applySelection keeps order and marks each omitted run once', () => {
  const { api } = load();
  const thread = CHAT.chat_messages;
  assert.equal(api.applySelection(thread, null), thread, 'no selection: unchanged thread');
  const out = api.applySelection(thread, new Set([4, 1]));
  assert.deepEqual([...out].map((m) => (m.omitted ? `-${m.from}..${m.to}(${m.count})` : m.uuid)),
    ['-1..1(1)', 'm2', '-3..4(2)', 'm5', '-6..6(1)']);
  assert.equal(out[1].position, 2);
  assert.equal(out[1].sender, 'assistant');
  assert.equal(thread[1].position, undefined, 'source messages not mutated');
});

// ---------- formats ----------

const PICK = new Set([1, 2, 4]); // #2 Claude, #3 Human, #5 Human

async function exportPicked(format) {
  const e = env();
  const { data, thread } = await e.api.loadThread({ textContent: '' });
  await e.api.startExport(format, { data, thread, selected: PICK });
  return e;
}

test('#23 markdown: selected messages in order, speakers kept, omitted markers', async () => {
  const e = await exportPicked('markdown');
  const md = blobText(e);
  assert.match(md, /- \*\*Selection:\*\* 3 of 6 messages/);
  const order = [...md.matchAll(/^## (.+)$|^\*\[(.+)\]\*$/gm)].map((m) => m[1] ?? m[2]);
  assert.deepEqual(order, [
    '1 message omitted (#1)', 'Claude (#2)', 'Human (#3)',
    '1 message omitted (#4)', 'Human (#5)', '1 message omitted (#6)',
  ]);
  assert.ok(!md.includes('synthetic message 1') && !md.includes('synthetic message 4'));
  assert.match(md, /synthetic message 2[\s\S]*synthetic message 3[\s\S]*synthetic message 5/);
});

test('#23 html: omitted markers and attributed speakers', async () => {
  const html = blobText(await exportPicked('html'));
  assert.equal((html.match(/<p class="omitted" role="note">/g) ?? []).length, 3);
  assert.match(html, /<span class="who">Claude \(#2\)<\/span>[\s\S]*<span class="who">Human \(#3\)<\/span>[\s\S]*1 message omitted \(#4\)[\s\S]*<span class="who">Human \(#5\)<\/span>/);
  assert.match(html, /3 of 6 messages/);
  assert.ok(!html.includes('synthetic message 6'));
});

test('#23 json: selection summary, positions and inline omitted markers', async () => {
  const json = JSON.parse(blobText(await exportPicked('json')));
  assert.deepEqual(json.selection, { selected: 3, total: 6 });
  assert.deepEqual(json.messages.map((m) => (m.omitted ? `omit ${m.from}-${m.to}` : `${m.position} ${m.sender} ${m.uuid}`)),
    ['omit 1-1', '2 assistant m2', '3 human m3', 'omit 4-4', '5 human m5', 'omit 6-6']);
});

test('#23 default export is the whole thread, no selection metadata', async () => {
  const e = env();
  await e.api.startExport('json');
  const json = JSON.parse(blobText(e));
  assert.equal(json.selection, undefined);
  assert.deepEqual(json.messages.map((m) => m.uuid), ['m1', 'm2', 'm3', 'm4', 'm5', 'm6']);
  assert.ok(json.messages.every((m) => !('position' in m) && !m.omitted));
});

test('#23 clipboard export counts only selected messages', async () => {
  const e = env({ gmStore: { copyInsteadOfDownload: true } });
  const { data, thread } = await e.api.loadThread({ textContent: '' });
  await e.api.startExport('markdown', { data, thread, selected: PICK });
  assert.ok(e.created.some((n) => n.textContent === 'Copied markdown to clipboard (3 messages)'));
});

test('#23 empty selection is refused', async () => {
  const e = env();
  const { data, thread } = await e.api.loadThread({ textContent: '' });
  await e.api.startExport('markdown', { data, thread, selected: new Set() });
  assert.equal(e.blobs.length, 0);
  assert.ok(e.created.some((n) => n.textContent === 'Export failed: No messages selected.'));
});

// ---------- dialog ----------

test('#23 dialog: one labelled checkbox per message, all selected, live count', async () => {
  const { dlg, boxes, count } = await openDialog();
  assert.equal(dlg.getAttribute('role'), 'dialog');
  assert.equal(boxes.length, 6);
  assert.ok(boxes.every((b) => b.checked));
  assert.equal(boxes[1].getAttribute('aria-label'), '#2 Claude: synthetic message 2');
  assert.equal(count.getAttribute('role'), 'status');
  assert.equal(count.textContent, '6 of 6 messages selected');
});

test('#23 dialog: toggle, range, reset and select all update the preview count', async () => {
  const { e, dlg, boxes, range, count } = await openDialog();
  const exportBtn = byText(e, dlg, 'Export selected');

  boxes[0].checked = false;
  boxes[0].dispatch('change');
  assert.equal(count.textContent, '5 of 6 messages selected · 1 omitted');

  range.value = '2-4';
  let prevented = false;
  range.dispatch('keydown', { key: 'Enter', preventDefault() { prevented = true; } });
  assert.ok(prevented, 'Enter applies the range from the keyboard');
  assert.deepEqual(boxes.map((b) => b.checked), [false, true, true, true, false, false]);
  assert.equal(count.textContent, '3 of 6 messages selected · 3 omitted');

  range.value = '9';
  byText(e, dlg, 'Apply range').dispatch('click');
  assert.match(count.textContent, /between 1 and 6/);
  assert.equal(count.getAttribute('data-invalid'), 'true');
  assert.deepEqual(boxes.map((b) => b.checked), [false, true, true, true, false, false], 'bad range keeps selection');

  byText(e, dlg, 'Reset').dispatch('click');
  assert.ok(boxes.every((b) => !b.checked));
  assert.equal(count.textContent, '0 of 6 messages selected · 6 omitted');
  assert.equal(exportBtn.disabled, true);

  byText(e, dlg, 'Select all').dispatch('click');
  assert.ok(boxes.every((b) => b.checked));
  assert.equal(exportBtn.disabled, false);
});

test('#23 dialog: Export selected reuses the loaded thread and closes', async () => {
  const { e, dlg, range } = await openDialog({ gmStore: { format: 'markdown' } });
  const fetchesBefore = e.fetchCalls.filter((u) => u.includes('/chat_conversations/')).length;
  range.value = '3, 5';
  byText(e, dlg, 'Apply range').dispatch('click');
  byText(e, dlg, 'Export selected').dispatch('click');
  await new Promise((r) => setImmediate(r));
  assert.equal(e.ctx.document.getElementById(SELECT_ID), null, 'dialog closed');
  assert.equal(e.fetchCalls.filter((u) => u.includes('/chat_conversations/')).length, fetchesBefore, 'no refetch');
  const md = blobText(e);
  assert.match(md, /Selection:\*\* 2 of 6/);
  assert.match(md, /2 messages omitted \(#1–#2\)[\s\S]*## Human \(#3\)[\s\S]*1 message omitted \(#4\)[\s\S]*## Human \(#5\)[\s\S]*1 message omitted \(#6\)/);
});

test('#23 dialog: Cancel closes without exporting', async () => {
  const { e, dlg } = await openDialog();
  byText(e, dlg, 'Cancel').dispatch('click');
  assert.equal(e.ctx.document.getElementById(SELECT_ID), null);
  assert.equal(e.blobs.length, 0);
});

test('#23 options panel offers a keyboard-reachable "Select messages" button', () => {
  const e = env();
  e.api.togglePanel();
  const panel = e.ctx.document.getElementById('tyhallcsu-claude-exporter-panel');
  const btn = byText(e, panel, 'Select messages to export…');
  assert.ok(btn, 'button rendered');
  assert.equal(btn.type, 'button');
  assert.equal(btn.getAttribute('aria-haspopup'), 'dialog');
});

test('#23 dialog on a non-chat page reports the error and opens nothing', async () => {
  const e = load({ pathname: '/new' });
  await e.api.openSelectDialog();
  assert.equal(e.ctx.document.getElementById(SELECT_ID), null);
  assert.ok(e.created.some((n) => n.textContent === 'Export failed: Open a chat or shared chat to export.'));
  assert.equal(e.api.STATE.isExporting, false);
});
