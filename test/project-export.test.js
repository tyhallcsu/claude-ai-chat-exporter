'use strict';

// #39 bulk export of project chats, on the #25 batch runner. Synthetic
// fixtures only; fetch is stubbed and the clock is virtual.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, jsonRes, fixture } = require('./helpers/harness');

const PROJECT = '11111111-2222-4333-8444-555555555555';
const PATH = `/project/${PROJECT}`;
const IDS = ['aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000002',
  'cccccccc-0000-4000-8000-000000000003'];

const chatData = (id, name) => ({
  uuid: id, name, current_leaf_message_uuid: 'm2',
  chat_messages: [
    { uuid: 'm1', parent_message_uuid: null, sender: 'human', index: 0, content: [{ type: 'text', text: `Q ${name}` }] },
    { uuid: 'm2', parent_message_uuid: 'm1', sender: 'assistant', index: 1, content: [{ type: 'text', text: `A ${name}` }] },
  ],
});

// Routes the project list and per-chat GETs. chatStatus(id, n) may return an
// HTTP status to fail the nth request for that chat.
function projectEnv({ list = fixture('project-conversations.json'), listStatus = 200, chatStatus, ...rest } = {}) {
  const seen = {};
  const inits = [];
  const env = load({
    pathname: PATH, fakeClock: true, title: 'Synthetic Project - Claude',
    fetch: async (url, init) => {
      inits.push(init ?? {});
      if (url.endsWith(`/projects/${PROJECT}/conversations`)) return jsonRes(listStatus, list);
      const m = url.match(/chat_conversations\/([^?]+)\?/);
      if (m) {
        const id = m[1];
        seen[id] = (seen[id] ?? 0) + 1;
        const status = chatStatus?.(id, seen[id]);
        if (status) return jsonRes(status, {});
        const entry = list.data.find((c) => c.uuid === id);
        return jsonRes(200, chatData(id, entry.name));
      }
      return jsonRes(404, {});
    },
    ...rest,
  });
  return { ...env, seen, inits };
}

const statusEl = (env) => env.created.find((n) => n.id === 'tyhallcsu-claude-exporter-status');
const statusText = (env) => statusEl(env).children[0].textContent;
const statusState = (env) => statusEl(env).getAttribute('data-state');

const manifestOf = (env) => {
  const blob = env.blobs.at(-1);
  return JSON.parse(blob.parts.join(''));
};

test('#39 project route detection', () => {
  assert.equal(load({ pathname: PATH }).api.getProjectIdFromUrl(), PROJECT);
  assert.equal(load({ pathname: `/projects/${PROJECT}` }).api.getProjectIdFromUrl(), PROJECT);
  for (const p of ['/new', `/chat/${PROJECT}`, '/project', '/recents']) {
    assert.equal(load({ pathname: p }).api.getProjectIdFromUrl(), null, p);
  }
});

test('#39 project chat list: tolerant shapes, dedupe, id required', () => {
  const { api } = load();
  const shapes = [
    [{ uuid: 'x1', name: ' One ' }],
    { data: [{ uuid: 'x1', name: ' One ' }] },
    { conversations: [{ id: 'x1', name: ' One ' }] },
    { chat_conversations: [{ uuid: 'x1', name: ' One ' }, { name: 'no id' }] },
  ];
  for (const s of shapes) {
    assert.deepEqual(api.projectChatEntries(s).map((c) => ({ ...c })), [{ id: 'x1', name: 'One' }]);
  }
  assert.deepEqual([...api.projectChatEntries(null)], []);
});

test('#39 listProjectChats falls back to paginated conversations_v2', async () => {
  const urls = [];
  const page = (from, n) => Array.from({ length: n }, (_, k) => ({ uuid: `id-${from + k}`, name: `c${from + k}` }));
  const { api } = load({
    fetch: async (url) => {
      urls.push(url);
      if (url.endsWith('/conversations')) return jsonRes(404, {});
      const offset = Number(url.match(/offset=(\d+)/)[1]);
      return jsonRes(200, offset === 0 ? { data: page(0, 50) } : { data: page(50, 3) });
    },
  });
  const chats = await api.listProjectChats('org-1', 'p-1');
  assert.equal(chats.length, 53);
  assert.deepEqual(urls, [
    '/api/organizations/org-1/projects/p-1/conversations',
    '/api/organizations/org-1/projects/p-1/conversations_v2?limit=50&offset=0',
    '/api/organizations/org-1/projects/p-1/conversations_v2?limit=50&offset=50',
  ]);
});

test('#39 listProjectChats: 403 is a clear error; both routes failing names them', async () => {
  const denied = load({ fetch: async () => jsonRes(403, {}) }).api;
  await assert.rejects(denied.listProjectChats('org-1', 'p-1'), /No access to this project's chats \(HTTP 403\)/);
  const missing = load({ fetch: async () => jsonRes(404, {}) }).api;
  await assert.rejects(missing.listProjectChats('org-1', 'p-1'),
    /Could not list this project's chats \(conversations 404, conversations_v2 404\)/);
});

test('#25 runBatch: sequential, errors do not abort, 429 retried with backoff', async () => {
  const { api, clock } = load({ fakeClock: true });
  const starts = [];
  let active = 0;
  let maxActive = 0;
  const attempts = {};
  const { results, cancelled } = await api.runBatch(['a', 'b', 'c'], async (item) => {
    starts.push([item, clock.now()]);
    active++; maxActive = Math.max(maxActive, active);
    await Promise.resolve();
    active--;
    attempts[item] = (attempts[item] ?? 0) + 1;
    if (item === 'b') throw new Error('boom');
    if (item === 'c' && attempts.c < 3) throw Object.assign(new Error('slow down'), { status: 429 });
    return item.toUpperCase();
  }, { delayMs: 1000, backoffMs: 100 });
  assert.equal(maxActive, 1);
  assert.equal(cancelled, false);
  assert.deepEqual(JSON.parse(JSON.stringify(results.map((r) => [r.item, r.ok, r.value ?? r.error]))),
    [['a', true, 'A'], ['b', false, 'boom'], ['c', true, 'C']]);
  const t0 = starts[0][1];
  // a at 0, b after 1000ms delay, c after another 1000, then backoff 100 and 200.
  assert.deepEqual(starts.map(([i, t]) => [i, t - t0]), [['a', 0], ['b', 1000], ['c', 2000], ['c', 2100], ['c', 2300]]);
});

test('#25 runBatch: 429 gives up after retries; cancel stops before the next item', async () => {
  const { api } = load({ fakeClock: true });
  const limited = await api.runBatch(['x'], async () => {
    throw Object.assign(new Error('HTTP 429'), { status: 429 });
  }, { retries: 2, backoffMs: 10 });
  assert.equal(limited.results[0].ok, false);
  assert.equal(limited.results[0].error, 'HTTP 429');

  const ctl = { cancelled: false };
  const ran = [];
  const out = await api.runBatch([1, 2, 3], async (n) => { ran.push(n); if (n === 1) ctl.cancelled = true; return n; },
    { ctl, delayMs: 10 });
  assert.deepEqual(ran, [1]);
  assert.equal(out.cancelled, true);
  assert.equal(out.results.length, 1);
});

test('#39 project export: one file per chat, unique names, manifest, GET only', async () => {
  const env = projectEnv();
  const manifest = await env.api.startProjectExport('markdown');
  const names = env.downloads.map((d) => d.filename);
  assert.equal(names.length, 4);
  assert.match(names[0], /^Alpha_chat_aaaaaaaa_\d{4}-\d\d-\d\d\.md$/);
  assert.match(names[1], /^Same_title_bbbbbbbb_/);
  assert.match(names[2], /^Same_title_cccccccc_/);
  assert.match(names[3], /^Synthetic_Project_manifest_\d{4}-\d\d-\d\d\.json$/);
  assert.equal(new Set(names).size, 4);
  assert.match(env.blobs[0].parts.join(''), /A Alpha chat/);
  assert.deepEqual({ total: manifest.total, exported: manifest.exported, failed: manifest.failed, cancelled: manifest.cancelled },
    { total: 3, exported: 3, failed: 0, cancelled: false });
  assert.deepEqual(manifestOf(env).chats.map((c) => c.status), ['ok', 'ok', 'ok']);
  // Read-only: every request is a default (GET) fetch.
  for (const init of env.inits) assert.ok(!init.method || init.method === 'GET', init.method);
  assert.match(statusText(env), /^Exported 3 of 3 chats\. See the manifest file\.$/);
  assert.equal(statusState(env), 'success');
  assert.equal(env.api.STATE.isExporting, false);
});

test('#39 project export: a failing chat is recorded and the batch continues', async () => {
  const env = projectEnv({ chatStatus: (id) => (id === IDS[1] ? 500 : 0) });
  const manifest = await env.api.startProjectExport('json');
  assert.equal(env.downloads.length, 3); // 2 chats + manifest
  assert.deepEqual(manifest.chats.map((c) => c.status), ['ok', 'failed', 'ok']);
  assert.equal(manifest.chats[1].error, 'API returned 500');
  assert.match(statusText(env), /^Exported 2 of 3 chats, 1 failed\. See the manifest file\.$/);
  assert.equal(statusState(env), 'error');
  assert.match(env.downloads[0].filename, /\.json$/);
});

test('#39 project export: 429 is retried, then succeeds', async () => {
  const env = projectEnv({ chatStatus: (id, n) => (id === IDS[0] && n === 1 ? 429 : 0) });
  const manifest = await env.api.startProjectExport('markdown');
  assert.equal(env.seen[IDS[0]], 2);
  assert.equal(manifest.exported, 3);
});

test('#39 project export: Cancel stops after the current chat and lists the rest as skipped', async () => {
  const env = projectEnv();
  const run = env.api.startProjectExport('markdown');
  // Click Cancel once the first chat has downloaded.
  const cancelBtn = () => env.created.find((n) => n.className === 'tce-cancel');
  while (!env.downloads.length) await new Promise((r) => setImmediate(r));
  cancelBtn().dispatch('click');
  const manifest = await run;
  assert.equal(manifest.cancelled, true);
  assert.deepEqual(manifest.chats.map((c) => c.status), ['ok', 'skipped', 'skipped']);
  assert.match(statusText(env), /^Exported 1 of 3 chats, cancelled\./);
  assert.equal(cancelBtn().parent, null); // removed when done
});

test('#39 project export: not a project page / empty project / no list access', async () => {
  const off = load({ pathname: '/new', fakeClock: true });
  assert.equal(await off.api.startProjectExport(), null);
  assert.match(statusText(off), /Open a project to export its chats\./);
  assert.equal(off.fetchCalls.length, 0);

  const empty = projectEnv({ list: { data: [] } });
  await empty.api.startProjectExport();
  assert.match(statusText(empty), /This project has no chats to export\./);
  assert.equal(empty.downloads.length, 0);

  const denied = projectEnv({ listStatus: 403 });
  await denied.api.startProjectExport();
  assert.match(statusText(denied), /No access to this project's chats \(HTTP 403\)/);
});

test('#39 a second export while one runs is refused', async () => {
  const env = projectEnv();
  const first = env.api.startProjectExport();
  assert.equal(await env.api.startProjectExport(), null);
  await first;
});

test('#39 options panel shows the project button only on project pages', () => {
  const find = (env) => env.walk(env.body).find((n) => n.className === 'tce-project');
  const proj = load({ pathname: PATH });
  proj.api.togglePanel();
  assert.equal(find(proj)?.textContent, 'Export all chats in this project');
  const chat = load({ pathname: '/chat/abc-def-0123456789' });
  chat.api.togglePanel();
  assert.equal(find(chat), undefined);
});

// ---------- cut56 item 5: Cancel during a backoff stops the retry ----------

test('runBatch: Cancel during a 429 backoff makes no second call and skips the chat', async () => {
  const { api, ctx } = load({ fakeClock: true });
  const ctl = { cancelled: false };
  let calls = 0;
  // Cancel lands 1 s into the 5 s backoff.
  const out = await api.runBatch(['x', 'y'], async () => {
    calls++;
    ctx.setTimeout(() => { ctl.cancelled = true; }, 1000);
    throw Object.assign(new Error('HTTP 429'), { status: 429 });
  }, { ctl });
  assert.equal(calls, 1);
  assert.equal(out.cancelled, true);
  assert.equal(out.results.length, 0);
});

test('project export: Cancel during a 429 backoff lists that chat as skipped', async () => {
  let chatCalls = 0;
  let ctl;
  const list = { data: [{ uuid: 'chat-1', name: 'One' }] };
  const env = load({
    pathname: '/project/11111111-2222-4333-8444-555555555555', fakeClock: true,
    fetch: async (url) => {
      if (url.endsWith('/conversations')) return jsonRes(200, list);
      if (/chat_conversations\//.test(url)) {
        chatCalls++;
        env.ctx.setTimeout(() => ctl.dispatch('click'), 1000);
        return jsonRes(429, {});
      }
      return jsonRes(404, {});
    },
  });
  const run = env.api.startProjectExport('markdown');
  ctl = env.created.find((n) => n.className === 'tce-cancel');
  const manifest = await run;
  assert.equal(chatCalls, 1);
  assert.equal(manifest.cancelled, true);
  assert.equal(manifest.chats[0].status, 'skipped');
});
