'use strict';

// #25 batch export of picked chats: the "Batch export…" dialog lists recent
// chats (or the open project's chats) and exports the checked ones through
// the #39 batch runner. Synthetic fixtures only; fetch is stubbed and the
// clock is virtual.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, jsonRes, fixture } = require('./helpers/harness');

const BATCH_ID = 'tyhallcsu-claude-exporter-batch';
const PROJECT = '11111111-2222-4333-8444-555555555555';
const uuid = (n) => `dddddddd-0000-4000-8000-${String(n).padStart(12, '0')}`;
const RECENT = [
  { uuid: uuid(1), name: 'Synthetic recipe notes', updated_at: '2030-01-05T10:00:00Z' },
  { uuid: uuid(2), name: 'Fake travel plan', updated_at: '2030-01-04T10:00:00Z' },
  { uuid: uuid(3), name: 'Synthetic travel budget', updated_at: '2030-01-03T10:00:00Z' },
  { uuid: uuid(4), name: '', updated_at: '2030-01-02T10:00:00Z' },
];

const chatData = (id, name) => ({
  uuid: id, name, current_leaf_message_uuid: 'm2',
  chat_messages: [
    { uuid: 'm1', parent_message_uuid: null, sender: 'human', index: 0, content: [{ type: 'text', text: `Q ${name}` }] },
    { uuid: 'm2', parent_message_uuid: 'm1', sender: 'assistant', index: 1, content: [{ type: 'text', text: `A ${name}` }] },
  ],
});

// Routes the recent-chat list (chat_conversations_v2, paginated), the
// project list and per-chat GETs.
function batchEnv({ pathname = '/new', recent = RECENT, v2Status = 200, chatStatus, ...rest } = {}) {
  const urls = [];
  const inits = [];
  const project = fixture('project-conversations.json');
  const env = load({
    pathname, fakeClock: true, title: 'Synthetic Project - Claude',
    fetch: async (url, init) => {
      urls.push(url);
      inits.push(init ?? {});
      if (url.endsWith('/usage')) return jsonRes(500, {});
      if (url.includes('/chat_conversations_v2?')) {
        const offset = Number(url.match(/offset=(\d+)/)[1]);
        const code = typeof v2Status === 'function' ? v2Status(offset) : v2Status;
        if (code !== 200) return jsonRes(code, {});
        return jsonRes(200, { data: recent.slice(offset, offset + 50) });
      }
      if (url.endsWith(`/projects/${PROJECT}/conversations`)) return jsonRes(200, project);
      const m = url.match(/chat_conversations\/([^?]+)\?/);
      if (m) {
        const status = chatStatus?.(m[1]);
        if (status) return jsonRes(status, {});
        const all = [...recent, ...project.data];
        return jsonRes(200, chatData(m[1], all.find((c) => c.uuid === m[1])?.name || 'Untitled'));
      }
      return jsonRes(404, {});
    },
    ...rest,
  });
  return { ...env, urls, inits };
}

async function openDialog(opts) {
  const e = batchEnv(opts);
  await e.api.openBatchDialog();
  const dlg = e.ctx.document.getElementById(BATCH_ID);
  assert.ok(dlg, 'batch dialog rendered');
  const find = (pred) => e.walk(dlg).find(pred);
  return {
    e, dlg,
    boxes: e.walk(dlg).filter((n) => n.tagName === 'INPUT' && n.type === 'checkbox' && n.className !== 'tce-zip'),
    rows: e.walk(dlg).filter((n) => n.className === 'tce-msg'),
    filter: find((n) => n.className === 'tce-filter'),
    count: find((n) => n.className === 'tce-count'),
    btn: (text) => find((n) => n.tagName === 'BUTTON' && n.textContent === text),
  };
}

const check = (cb, on = true) => { cb.checked = on; cb.dispatch('change'); };
const typeFilter = (filter, value) => { filter.value = value; filter.dispatch('input'); };
const statusEl = (env) => env.created.findLast((n) => n.id === 'tyhallcsu-claude-exporter-status');
const settle = async (env) => {
  while (env.api.STATE.isExporting || !env.downloads.some((d) => /_manifest_/.test(d.filename))) {
    await new Promise((r) => setImmediate(r));
  }
};

test('#25 listRecentChats: paginated chat_conversations_v2, dedupe, dates kept', async () => {
  const many = Array.from({ length: 53 }, (_, k) => ({ uuid: `id-${k}`, name: `c${k}`, updated_at: '2030-01-01T00:00:00Z' }));
  const env = batchEnv({ recent: [...many, { uuid: 'id-0', name: 'dup' }] });
  const chats = await env.api.listRecentChats('org-1');
  assert.equal(chats.length, 53);
  assert.equal(chats[0].updated, '2030-01-01T00:00:00Z');
  assert.deepEqual(env.urls, [
    '/api/organizations/org-1/chat_conversations_v2?limit=50&offset=0',
    '/api/organizations/org-1/chat_conversations_v2?limit=50&offset=50',
  ]);
});

test('#25 listRecentChats falls back to chat_conversations; 403 and double failure are clear', async () => {
  const urls = [];
  const fallback = load({
    fetch: async (url) => {
      urls.push(url);
      if (url.includes('_v2')) return jsonRes(404, {});
      return jsonRes(200, [{ uuid: 'x1', name: 'One' }]);
    },
  }).api;
  assert.deepEqual([...(await fallback.listRecentChats('org-1')).map((c) => c.id)], ['x1']);
  assert.equal(urls[1], '/api/organizations/org-1/chat_conversations?limit=50&offset=0');

  const denied = load({ fetch: async () => jsonRes(403, {}) }).api;
  await assert.rejects(denied.listRecentChats('org-1'), /No access to your chats \(HTTP 403\)/);
  const missing = load({ fetch: async () => jsonRes(404, {}) }).api;
  await assert.rejects(missing.listRecentChats('org-1'),
    /Could not list your chats \(chat_conversations_v2 404, chat_conversations 404\)/);
});

test('#25 filterChats: every word, any case, untitled matches "untitled"', () => {
  const { api } = load();
  const chats = api.projectChatEntries(RECENT);
  assert.deepEqual([...api.filterChats(chats, '')], [0, 1, 2, 3]);
  assert.deepEqual([...api.filterChats(chats, 'TRAVEL')], [1, 2]);
  assert.deepEqual([...api.filterChats(chats, 'synthetic travel')], [2]);
  assert.deepEqual([...api.filterChats(chats, 'untitled')], [3]);
  assert.deepEqual([...api.filterChats(chats, 'nothing here')], []);
});

test('#25 dialog lists recent chats unchecked, with a count and disabled export', async () => {
  const { e, dlg, boxes, rows, count, btn } = await openDialog();
  assert.equal(dlg.getAttribute('role'), 'dialog');
  assert.equal(boxes.length, 4);
  assert.ok(boxes.every((b) => !b.checked));
  assert.equal(e.walk(rows[3]).find((n) => n.className === 'tce-who').textContent, 'Untitled');
  assert.match(boxes[0].getAttribute('aria-label'), /^Synthetic recipe notes, /);
  assert.equal(count.textContent, '0 of 4 chats selected');
  assert.equal(count.getAttribute('role'), 'status');
  assert.equal(btn('Export selected').disabled, true);
  assert.equal(e.walk(dlg).find((n) => n.tagName === 'H2').textContent, 'Batch export recent chats');
  assert.equal(e.api.STATE.isExporting, false, 'listing does not hold the export lock');
});

test('#25 filter, Select all / none act on the shown chats', async () => {
  const { boxes, rows, filter, count, btn } = await openDialog();
  typeFilter(filter, 'travel');
  assert.deepEqual(rows.map((r) => !!r.hidden), [true, false, false, true]);
  btn('Select all').dispatch('click');
  assert.deepEqual(boxes.map((b) => b.checked), [false, true, true, false]);
  assert.equal(count.textContent, '2 of 4 chats selected · 2 shown');
  typeFilter(filter, '');
  check(boxes[0]);
  assert.equal(count.textContent, '3 of 4 chats selected');
  typeFilter(filter, 'fake');
  btn('Select none').dispatch('click');
  typeFilter(filter, '');
  assert.deepEqual(boxes.map((b) => b.checked), [true, false, true, false]);
  assert.equal(btn('Export selected').disabled, false);
  btn('Select all').dispatch('click');
  assert.equal(count.textContent, '4 of 4 chats selected');
});

test('#25 export runs the batch runner on the checked chats only, GET only', async () => {
  const { e, boxes, btn } = await openDialog();
  check(boxes[0]);
  check(boxes[2]);
  btn('Export selected').dispatch('click');
  assert.equal(e.ctx.document.getElementById(BATCH_ID), null, 'dialog closes');
  await settle(e);
  const names = e.downloads.map((d) => d.filename);
  assert.equal(names.length, 3);
  assert.match(names[0], /^Synthetic_recipe_notes_dddddddd_\d{4}-\d\d-\d\d\.md$/);
  assert.match(names[1], /^Synthetic_travel_budget_dddddddd_/);
  assert.match(names[2], /^claude_chats_manifest_\d{4}-\d\d-\d\d\.json$/);
  const manifest = JSON.parse(e.blobs.at(-1).parts.join(''));
  assert.equal(manifest.source, 'selection');
  assert.equal(manifest.project_uuid, null);
  assert.deepEqual({ total: manifest.total, exported: manifest.exported, failed: manifest.failed },
    { total: 2, exported: 2, failed: 0 });
  assert.deepEqual(manifest.chats.map((c) => c.uuid), [uuid(1), uuid(3)]);
  // Only the two checked chats were fetched.
  assert.equal(e.urls.filter((u) => /chat_conversations\/[^?]+\?/.test(u)).length, 2);
  for (const init of e.inits) assert.ok(!init.method || init.method === 'GET', init.method);
  assert.match(statusEl(e).children[0].textContent, /^Exported 2 of 2 chats\. See the manifest file\.$/);
});

test('#25 a failing chat is recorded in the manifest and the batch continues', async () => {
  const { e, boxes, btn } = await openDialog({ chatStatus: (id) => (id === uuid(2) ? 500 : 0) });
  boxes.slice(0, 3).forEach((b) => check(b));
  btn('Export selected').dispatch('click');
  await settle(e);
  const manifest = JSON.parse(e.blobs.at(-1).parts.join(''));
  assert.deepEqual(manifest.chats.map((c) => c.status), ['ok', 'failed', 'ok']);
  assert.equal(manifest.chats[1].error, 'API returned 500');
});

test('#25 on a project page the dialog lists that project\'s chats', async () => {
  const { e, boxes, dlg, btn } = await openDialog({ pathname: `/project/${PROJECT}` });
  assert.equal(boxes.length, 3); // fixture has a duplicate and an id-less row
  assert.equal(e.walk(dlg).find((n) => n.tagName === 'H2').textContent, 'Batch export: Synthetic Project');
  assert.ok(e.urls.some((u) => u.endsWith(`/projects/${PROJECT}/conversations`)));
  assert.ok(!e.urls.some((u) => u.includes('chat_conversations_v2')));
  check(boxes[1]);
  btn('Export selected').dispatch('click');
  await settle(e);
  const manifest = JSON.parse(e.blobs.at(-1).parts.join(''));
  assert.equal(manifest.project_uuid, PROJECT);
  assert.equal(manifest.total, 1);
  assert.match(e.downloads.at(-1).filename, /^Synthetic_Project_manifest_/);
});

test('#25 Escape and Cancel close the dialog and return focus to the gear', async () => {
  const e = batchEnv();
  e.api.createButton();
  const wrap = e.ctx.document.getElementById('tyhallcsu-claude-exporter-button');
  const gear = e.walk(wrap).find((n) => n.className === 'tce-fab tce-gear');
  wrap.querySelector = (sel) => (sel === '.tce-gear' ? gear : null);
  let focused = 0;
  gear.focus = () => { focused++; };
  // Escape goes through the capturing document keydown listener.
  const listeners = [];
  e.ctx.document.addEventListener = (type, fn) => listeners.push([type, fn]);
  e.ctx.document.removeEventListener = (type, fn) => {
    const i = listeners.findIndex(([t, f]) => t === type && f === fn);
    if (i >= 0) listeners.splice(i, 1);
  };
  await e.api.openBatchDialog();
  const onKey = listeners.find(([t]) => t === 'keydown')[1];
  let stopped = false;
  onKey({ key: 'Escape', stopPropagation: () => { stopped = true; } });
  assert.ok(stopped);
  assert.equal(e.ctx.document.getElementById(BATCH_ID), null);
  assert.equal(focused, 1);
  assert.equal(listeners.length, 0, 'keydown listener removed');

  await e.api.openBatchDialog();
  const cancel = e.walk(e.ctx.document.getElementById(BATCH_ID)).find((n) => n.textContent === 'Cancel');
  cancel.dispatch('click');
  assert.equal(e.ctx.document.getElementById(BATCH_ID), null);
  assert.equal(focused, 2);
});

test('#25 listing failures and empty lists show an error and no dialog', async () => {
  const denied = batchEnv({ v2Status: 403 });
  await denied.api.openBatchDialog();
  assert.equal(denied.ctx.document.getElementById(BATCH_ID), null);
  assert.match(statusEl(denied).textContent, /^Batch export failed: No access to your chats \(HTTP 403\)/);

  const empty = batchEnv({ recent: [] });
  await empty.api.openBatchDialog();
  assert.equal(empty.ctx.document.getElementById(BATCH_ID), null);
  assert.match(statusEl(empty).textContent, /No chats found\./);

  const noOrg = batchEnv({ cookie: '' });
  await noOrg.api.openBatchDialog();
  assert.match(statusEl(noOrg).textContent, /lastActiveOrg cookie missing/);
  assert.equal(noOrg.urls.length, 0);
});

test('#25 options panel has a Batch export… button that opens the dialog', async () => {
  const e = batchEnv();
  e.api.togglePanel();
  const btn = e.walk(e.body).find((n) => n.tagName === 'BUTTON' && n.textContent === 'Batch export…');
  assert.ok(btn);
  assert.equal(btn.getAttribute('aria-haspopup'), 'dialog');
  btn.dispatch('click');
  while (!e.ctx.document.getElementById(BATCH_ID)) await new Promise((r) => setImmediate(r));
  assert.equal(e.ctx.document.getElementById('tyhallcsu-claude-exporter-panel'), null, 'panel closed');
});

test('#25 + #24 the dialog offers "Download as one ZIP" and the batch lands in one zip', async () => {
  const { e, dlg, boxes: chatBoxes, btn } = await openDialog();
  const zipBox = e.walk(dlg).find((n) => n.className === 'tce-zip');
  assert.ok(zipBox, 'ZIP checkbox rendered');
  assert.equal(zipBox.checked, false, 'off by default, like project export');
  assert.ok(e.walk(dlg).some((n) => n.tagName === 'SPAN' && n.textContent === 'Download as one ZIP'));
  assert.ok(!chatBoxes.includes(zipBox));
  assert.equal(chatBoxes.length, 4);
  check(zipBox);
  assert.equal(e.store.get('projectZip'), true, 'shared projectZip preference saved');
  check(chatBoxes[0]);
  check(chatBoxes[2]);
  btn('Export selected').dispatch('click');
  while (e.api.STATE.isExporting || !e.downloads.length) await new Promise((r) => setImmediate(r));
  assert.equal(e.downloads.length, 1, 'one download');
  assert.match(e.downloads[0].filename, /^claude_chats_\d{4}-\d\d-\d\d\.zip$/);
  const text = Buffer.concat(e.blobs[0].parts).toString('utf8');
  assert.match(text, /Synthetic_recipe_notes_dddddddd\.md/);
  assert.match(text, /Synthetic_travel_budget_dddddddd\.md/);
  assert.match(text, /manifest\.json/);
  assert.match(text, /"source": "selection"/);
  assert.match(text, /"archive": "zip"/);
  assert.match(statusEl(e).children[0].textContent, /^Exported 2 of 2 chats\. See manifest\.json in the ZIP\.$/);
});

test('#25 the dialog ZIP checkbox reflects a saved projectZip preference', async () => {
  const { e, dlg } = await openDialog({ gmStore: { projectZip: true } });
  assert.equal(e.walk(dlg).find((n) => n.className === 'tce-zip').checked, true);
});

test('cut41 an incomplete list is announced in the dialog and carried into the manifest', async () => {
  const many = Array.from({ length: 50 }, (_, k) => ({ uuid: uuid(100 + k), name: `Synthetic ${k}` }));
  const { e, dlg, boxes, btn } = await openDialog({ recent: [...many, ...RECENT], v2Status: (o) => (o ? 500 : 200) });
  assert.equal(boxes.length, 50);
  const note = e.walk(dlg).find((n) => n.className === 'tce-note');
  assert.ok(note, 'notice rendered');
  assert.equal(note.textContent, 'List incomplete: chat_conversations_v2 500 on page 2');
  const list = e.walk(dlg).find((n) => n.className === 'tce-list');
  assert.ok(note.id);
  assert.equal(list.getAttribute('aria-describedby'), note.id);
  check(boxes[0]);
  btn('Export selected').dispatch('click');
  await settle(e);
  const manifest = JSON.parse(e.blobs.at(-1).parts.join(''));
  assert.equal(manifest.incomplete, true);
  assert.equal(manifest.incomplete_reason, 'chat_conversations_v2 500 on page 2');
  assert.equal(manifest.total, 1);
});

test('cut41 a complete list shows no notice and no incomplete flag', async () => {
  const { e, dlg, boxes, btn } = await openDialog();
  assert.equal(e.walk(dlg).find((n) => n.className === 'tce-note'), undefined);
  assert.equal(e.walk(dlg).find((n) => n.className === 'tce-list').getAttribute('aria-describedby'), null);
  check(boxes[0]);
  btn('Export selected').dispatch('click');
  await settle(e);
  assert.equal('incomplete' in JSON.parse(e.blobs.at(-1).parts.join('')), false);
});

// ---------- cut70 item 3: picks from an incomplete list that all export ----------

test('cut70 picked chats from an incomplete list that all export end in success', async () => {
  const many = Array.from({ length: 50 }, (_, k) => ({ uuid: uuid(100 + k), name: `Synthetic ${k}` }));
  const { e, boxes, btn } = await openDialog({ recent: [...many, ...RECENT], v2Status: (o) => (o ? 500 : 200) });
  check(boxes[0]);
  check(boxes[1]);
  btn('Export selected').dispatch('click');
  await settle(e);
  const s = statusEl(e);
  assert.equal(s.getAttribute('data-state'), 'success');
  assert.equal(s.getAttribute('role'), 'status');
  assert.match(s.children[0].textContent, /^Exported 2 of 2 chats\. See the manifest file\.$/);
  const manifest = JSON.parse(e.blobs.at(-1).parts.join(''));
  assert.equal(manifest.incomplete, true);
  assert.equal(manifest.incomplete_reason, 'chat_conversations_v2 500 on page 2');
});

test('cut70 picking every chat of an incomplete list keeps the warning', async () => {
  const many = Array.from({ length: 50 }, (_, k) => ({ uuid: uuid(100 + k), name: `Synthetic ${k}` }));
  const { e, btn } = await openDialog({ recent: [...many, ...RECENT], v2Status: (o) => (o ? 500 : 200) });
  btn('Select all').dispatch('click');
  btn('Export selected').dispatch('click');
  await settle(e);
  const s = statusEl(e);
  assert.equal(s.getAttribute('data-state'), 'error');
  assert.match(s.children[0].textContent, /; the chat list is incomplete \(chat_conversations_v2 500 on page 2\)/);
  assert.equal(JSON.parse(e.blobs.at(-1).parts.join('')).incomplete, true);
});
