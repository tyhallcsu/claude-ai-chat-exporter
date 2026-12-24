'use strict';

// Lane cut31-exlist: incomplete chat lists (audit item 2), RPC 429 backoff in
// batch exports and the branch-leaf tie-break (audit item 15). Synthetic
// fixtures only; fetch is stubbed and the clock is virtual.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, jsonRes } = require('./helpers/harness');

const PROJECT = '11111111-2222-4333-8444-555555555555';
const RPC = '/claudeai-rpc/anthropic.bard.api.v1alpha.ConversationService/';

const page = (from, n) => Array.from({ length: n }, (_, k) => ({ uuid: `id-${from + k}`, name: `c${from + k}` }));

// projects/<id>/conversations 404s, so conversations_v2 pages are read.
// v2(offset) returns a response, or a status number to fail that page.
function listFetch(v2, extra = () => null) {
  const urls = [];
  const fn = async (url) => {
    urls.push(url);
    if (url.endsWith('/conversations')) return jsonRes(404, {});
    const m = url.match(/conversations_v2\?limit=50&offset=(\d+)$/);
    if (m) {
      const r = v2(Number(m[1]));
      return typeof r === 'number' ? jsonRes(r, {}) : jsonRes(200, r);
    }
    return extra(url) ?? jsonRes(404, {});
  };
  return { fn, urls };
}

const chatData = (id) => ({
  uuid: id, name: `Chat ${id}`, current_leaf_message_uuid: 'm2',
  chat_messages: [
    { uuid: 'm1', parent_message_uuid: null, sender: 'human', index: 0, content: [{ type: 'text', text: 'Q' }] },
    { uuid: 'm2', parent_message_uuid: 'm1', sender: 'assistant', index: 1, content: [{ type: 'text', text: 'A' }] },
  ],
});

const statusEl = (env) => env.created.find((n) => n.id === 'tyhallcsu-claude-exporter-status');

// ---------- item 2: incomplete chat lists ----------

test('exlist: a failed later page marks the project list incomplete with the reason', async () => {
  const { fn } = listFetch((offset) => (offset === 0 ? { data: page(0, 50) } : 500));
  const chats = await load({ fetch: fn }).api.listProjectChats('org-1', 'p-1');
  assert.equal(chats.length, 50);
  assert.equal(chats.incomplete, true);
  assert.equal(chats.incompleteReason, 'conversations_v2 500 on page 2');
});

test('exlist: the page cap marks the list incomplete', async () => {
  const { fn, urls } = listFetch((offset) => ({ data: page(offset, 50), has_more: true }));
  const chats = await load({ fetch: fn }).api.listProjectChats('org-1', 'p-1');
  assert.equal(chats.length, 2000);
  assert.equal(urls.length, 41); // plain route + 40 pages
  assert.equal(chats.incomplete, true);
  assert.equal(chats.incompleteReason, 'stopped at the 40-page limit (2000 chats)');
});

test('exlist: complete lists carry no incomplete flag', async () => {
  const { fn } = listFetch((offset) => (offset === 0 ? { data: page(0, 50) } : { data: page(50, 3) }));
  const chats = await load({ fetch: fn }).api.listProjectChats('org-1', 'p-1');
  assert.equal(chats.length, 53);
  assert.equal('incomplete' in chats, false);
  const exact = listFetch((offset) => ({ data: page(offset, 50), has_more: offset < 50 }));
  const two = await load({ fetch: exact.fn }).api.listProjectChats('org-1', 'p-1');
  assert.equal(two.length, 100);
  assert.equal('incomplete' in two, false);
});

test('exlist: recent chats share the paged reader and its flag', async () => {
  const fn = async (url) => {
    const m = url.match(/chat_conversations_v2\?limit=50&offset=(\d+)$/);
    if (m) return Number(m[1]) === 0 ? jsonRes(200, { data: page(0, 50) }) : jsonRes(502, {});
    return jsonRes(404, {});
  };
  const chats = await load({ fetch: fn }).api.listRecentChats('org-1');
  assert.equal(chats.length, 50);
  assert.equal(chats.incompleteReason, 'chat_conversations_v2 502 on page 2');
});

test('exlist: project export records an incomplete list in the manifest and ends in error', async () => {
  const { fn } = listFetch((offset) => (offset === 0 ? { data: page(0, 50) } : 500), (url) => {
    const m = url.match(/chat_conversations\/([^?]+)\?/);
    return m ? jsonRes(200, chatData(m[1])) : null;
  });
  const env = load({ pathname: `/project/${PROJECT}`, fakeClock: true, fetch: fn });
  const manifest = await env.api.startProjectExport('json');
  assert.equal(manifest.total, 50);
  assert.equal(manifest.failed, 0);
  assert.equal(manifest.incomplete, true);
  assert.equal(manifest.incomplete_reason, 'conversations_v2 500 on page 2');
  assert.equal(statusEl(env).getAttribute('data-state'), 'error');
  assert.equal(statusEl(env).children[0].textContent,
    'Exported 50 of 50 chats; the chat list is incomplete (conversations_v2 500 on page 2). See the manifest file.');
});

// ---------- item 15: REST 404 then RPC 429 ----------

function rpcFetch(rpcStatus) {
  const seen = {};
  const fn = async (url) => {
    if (url.startsWith(RPC)) return jsonRes(rpcStatus(), { code: 'resource_exhausted' });
    const m = url.match(/chat_conversations\/([^?]+)\?/);
    if (m) {
      seen[m[1]] = (seen[m[1]] ?? 0) + 1;
      return seen[m[1]] === 1 ? jsonRes(404, {}) : jsonRes(200, chatData(m[1]));
    }
    return jsonRes(404, {});
  };
  return { fn, seen };
}

test('exlist: REST 404 then RPC 429 throws a 429 so the batch backs off', async () => {
  const { fn } = rpcFetch(() => 429);
  const env = load({ fetch: fn, fakeClock: true });
  const err = await env.api.fetchProjectChat('chat-1').then(() => null, (e) => e);
  assert.equal(err.status, 429);
  assert.match(err.message, /^API returned 404; RPC: .*429 resource_exhausted/);
});

test('exlist: REST 404 then RPC 429 is retried by the batch runner', async () => {
  const { fn, seen } = rpcFetch(() => 429);
  const list = { data: [{ uuid: 'chat-1', name: 'One' }] };
  const env = load({
    pathname: `/project/${PROJECT}`, fakeClock: true,
    fetch: async (url) => (url.endsWith('/conversations') ? jsonRes(200, list) : fn(url)),
  });
  const manifest = await env.api.startProjectExport('markdown');
  assert.equal(seen['chat-1'], 2);
  assert.equal(manifest.exported, 1);
});

test('exlist: REST 404 with a non-429 RPC failure keeps the REST status', async () => {
  const { fn } = rpcFetch(() => 500);
  const env = load({ fetch: fn, fakeClock: true });
  const err = await env.api.fetchProjectChat('chat-1').then(() => null, (e) => e);
  assert.equal(err.status, 404);
});

// ---------- item 15: branch leaf tie-break ----------

function branchy(created) {
  // m1 -> m2 (leaf a) and m1 -> m3 (leaf b); no current_leaf_message_uuid.
  return [
    { uuid: 'm1', parent_message_uuid: null, index: 0, sender: 'human', content: [], created_at: '2030-01-01T00:00:00Z' },
    { uuid: 'm2', parent_message_uuid: 'm1', index: 1, sender: 'assistant', content: [], created_at: created[0] },
    { uuid: 'm3', parent_message_uuid: 'm1', index: 2, sender: 'assistant', content: [], created_at: created[1] },
  ];
}

const leafOf = (api, messages) => api.buildActiveThread({ chat_messages: messages }).at(-1).uuid;

test('exlist: findLeafByLatest prefers the latest valid timestamp over missing or invalid ones', () => {
  const { api } = load();
  for (const bad of [undefined, null, '', 'not a date']) {
    const msgs = branchy(['2030-01-02T00:00:00Z', bad]);
    assert.equal(leafOf(api, msgs), 'm2', String(bad));
    assert.equal(leafOf(api, [...msgs].reverse()), 'm2', `${bad} reversed`);
  }
});

test('exlist: findLeafByLatest falls back to the highest index, in any order', () => {
  const { api } = load();
  for (const pair of [[undefined, undefined], ['bad', null], ['2030-01-02T00:00:00Z', '2030-01-02T00:00:00Z']]) {
    const msgs = branchy(pair);
    assert.equal(leafOf(api, msgs), 'm3', String(pair));
    assert.equal(leafOf(api, [...msgs].reverse()), 'm3', `${pair} reversed`);
  }
  assert.equal(leafOf(api, branchy(['2030-01-03T00:00:00Z', '2030-01-02T00:00:00Z'])), 'm2');
});
