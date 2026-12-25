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

// ---------- cut41 item 1: the plain project list is not trusted blindly ----------

// projects/<id>/conversations returns `plain`; conversations_v2 pages come
// from v2(offset) (a response, or a status number).
function plainFetch(plain, v2) {
  const urls = [];
  const fn = async (url) => {
    urls.push(url);
    if (url.endsWith('/conversations')) return jsonRes(200, plain);
    const m = url.match(/conversations_v2\?limit=50&offset=(\d+)$/);
    if (m) {
      const r = v2(Number(m[1]));
      return typeof r === 'number' ? jsonRes(r, {}) : jsonRes(200, r);
    }
    return jsonRes(404, {});
  };
  return { fn, urls };
}

test('exlist: a plain list with has_more: true is completed from conversations_v2', async () => {
  const { fn, urls } = plainFetch({ data: page(0, 50), has_more: true },
    (offset) => (offset === 0 ? { data: page(0, 50) } : { data: page(50, 20) }));
  const chats = await load({ fetch: fn }).api.listProjectChats('org-1', 'p-1');
  assert.equal(chats.length, 70);
  assert.equal('incomplete' in chats, false);
  assert.equal(urls.length, 3);
});

test('exlist: a plain list with has_more: true and no v2 is flagged incomplete', async () => {
  const { fn } = plainFetch({ data: page(0, 50), has_more: true }, () => 404);
  const chats = await load({ fetch: fn }).api.listProjectChats('org-1', 'p-1');
  assert.equal(chats.length, 50);
  assert.equal(chats.incomplete, true);
  assert.equal(chats.incompleteReason, 'conversations has more pages; conversations_v2 404');
});

test('exlist: an empty plain list falls through to conversations_v2', async () => {
  const { fn } = plainFetch([], (offset) => (offset === 0 ? { data: page(0, 30) } : { data: [] }));
  const chats = await load({ fetch: fn }).api.listProjectChats('org-1', 'p-1');
  assert.equal(chats.length, 30);
  const none = plainFetch([], () => 404);
  assert.equal((await load({ fetch: none.fn }).api.listProjectChats('org-1', 'p-1')).length, 0);
});

test('exlist: a full-page wrapped plain list is merged with conversations_v2', async () => {
  const { fn } = plainFetch({ data: page(0, 50) }, (offset) => (offset === 0 ? { data: page(0, 50) } : { data: page(50, 5) }));
  const chats = await load({ fetch: fn }).api.listProjectChats('org-1', 'p-1');
  assert.equal(chats.length, 55);
  // A bare array, or a short wrapped list, is still the whole answer.
  for (const plain of [page(0, 60), { data: page(0, 3) }, { data: page(0, 50), has_more: false }]) {
    const one = plainFetch(plain, () => { throw new Error('v2 should not be read'); });
    const got = await load({ fetch: one.fn }).api.listProjectChats('org-1', 'p-1');
    assert.equal(got.length, Array.isArray(plain) ? 60 : plain.data.length);
    assert.equal(one.urls.length, 1);
  }
});

// ---------- cut41 item 2: pages that add nothing stop the reader ----------

test('exlist: an endpoint that ignores offset stops after 2 requests, flagged', async () => {
  const urls = [];
  const fn = async (url) => {
    urls.push(url);
    return url.includes('chat_conversations_v2?') ? jsonRes(200, { data: page(0, 50) }) : jsonRes(404, {});
  };
  const chats = await load({ fetch: fn }).api.listRecentChats('org-1');
  assert.equal(urls.length, 2);
  assert.equal(chats.length, 50);
  assert.equal(chats.incomplete, true);
  assert.equal(chats.incompleteReason, 'page 2 added no new chats');
});

// ---------- cut41 item 3: transient chat failures are retried ----------

test('exlist: a rejected fetch is reported as an API network error', async () => {
  const env = load({ fetch: async () => { throw new TypeError('Failed to fetch'); } });
  const err = await env.api.fetchProjectChat('chat-1').then(() => null, (e) => e);
  assert.equal(err.message, 'API network error');
  assert.equal(err.network, true);
  assert.equal(err.status, null);
});

function flakyProject(chatAnswer) {
  const seen = {};
  const list = { data: [{ uuid: 'chat-1', name: 'One' }, { uuid: 'chat-2', name: 'Two' }] };
  const env = load({
    pathname: `/project/${PROJECT}`, fakeClock: true,
    fetch: async (url) => {
      if (url.endsWith('/conversations')) return jsonRes(200, list);
      const m = url.match(/chat_conversations\/([^?]+)\?/);
      if (m) {
        seen[m[1]] = (seen[m[1]] ?? 0) + 1;
        const r = chatAnswer(m[1], seen[m[1]]);
        if (r === 'reject') throw new TypeError('Failed to fetch');
        if (typeof r === 'object') return r;
        return r ? jsonRes(r, {}) : jsonRes(200, chatData(m[1]));
      }
      return jsonRes(404, {});
    },
  });
  return { env, seen };
}

test('exlist: a 503 then 200 exports the chat after one retry', async () => {
  const { env, seen } = flakyProject((id, n) => (id === 'chat-1' && n === 1 ? 503 : 0));
  const t0 = env.clock.now();
  const manifest = await env.api.startProjectExport('markdown');
  assert.equal(seen['chat-1'], 2);
  assert.equal(manifest.exported, 2);
  assert.equal(manifest.failed, 0);
  assert.ok(env.clock.now() - t0 >= 5000, 'the retry waited');
});

test('exlist: a network error is retried, then reported as API network error', async () => {
  const { env, seen } = flakyProject((id) => (id === 'chat-1' ? 'reject' : 0));
  const manifest = await env.api.startProjectExport('markdown');
  assert.equal(seen['chat-1'], 3); // first try + 2 retries
  assert.equal(manifest.chats[0].status, 'failed');
  assert.equal(manifest.chats[0].error, 'API network error');
  assert.equal(manifest.chats[1].status, 'ok');
});

test('exlist: 401, 403 and 404 are never retried', async () => {
  for (const code of [401, 403, 404]) {
    const { env, seen } = flakyProject((id) => (id === 'chat-1' ? code : 0));
    const manifest = await env.api.startProjectExport('markdown');
    // 403/404 also try the RPC route once, but the REST GET runs once.
    assert.equal(seen['chat-1'], 1, String(code));
    assert.equal(manifest.chats[0].status, 'failed');
  }
});

// ---------- cut56 item 4: a body that fails mid-read is a network error ----------

const bodyFails = (err) => ({ status: 200, ok: true, json: async () => { throw err; } });

test('exlist: a body read that rejects with TypeError is an API network error, and retried', async () => {
  const env = load({ fetch: async () => bodyFails(new TypeError('network error')) });
  const err = await env.api.fetchProjectChat('chat-1').then(() => null, (e) => e);
  assert.equal(err.message, 'API network error');
  assert.equal(err.network, true);

  const { env: env2, seen } = flakyProject((id, n) => (id === 'chat-1' && n === 1 ? bodyFails(new TypeError('network error')) : 0));
  const manifest = await env2.api.startProjectExport('markdown');
  assert.equal(seen['chat-1'], 2);
  assert.equal(manifest.chats[0].status, 'ok');
  assert.equal(manifest.failed, 0);
});

test('exlist: a body that is not JSON (SyntaxError) is still 200 non-JSON and not retried', async () => {
  const env = load({ fetch: async () => bodyFails(new SyntaxError('Unexpected token <')) });
  const err = await env.api.fetchProjectChat('chat-1').then(() => null, (e) => e);
  assert.equal(err.message, 'API returned 200 non-JSON');
  assert.notEqual(err.network, true);

  const { env: env2, seen } = flakyProject((id) => (id === 'chat-1' ? bodyFails(new SyntaxError('Unexpected token <')) : 0));
  const manifest = await env2.api.startProjectExport('markdown');
  assert.equal(seen['chat-1'], 1);
  assert.equal(manifest.chats[0].error, 'API returned 200 non-JSON');
});

// ---------- cut70 item 1: a failed second read never looks empty or complete ----------

test('exlist: an empty plain list plus a conversations_v2 server error is an error naming it', async () => {
  for (const [plain, v2, named] of [
    [[], () => 500, 'conversations_v2 500'],
    [{ data: [] }, () => 503, 'conversations_v2 503'],
  ]) {
    const { fn } = plainFetch(plain, v2);
    await assert.rejects(load({ fetch: fn }).api.listProjectChats('org-1', 'p-1'),
      (e) => e.message.includes(named) && !/no chats/i.test(e.message));
  }
  // A network error or a non-JSON answer from v2 is no proof of an empty project either.
  const net = async (url) => {
    if (url.endsWith('/conversations')) return jsonRes(200, []);
    throw new TypeError('Failed to fetch');
  };
  await assert.rejects(load({ fetch: net }).api.listProjectChats('org-1', 'p-1'), /conversations_v2 network error/);
});

test('exlist: an empty plain list plus a conversations_v2 404 is still "no chats"', async () => {
  for (const plain of [[], { data: [] }]) {
    const { fn } = plainFetch(plain, () => 404);
    const chats = await load({ fetch: fn }).api.listProjectChats('org-1', 'p-1');
    assert.equal(chats.length, 0);
    assert.equal('incomplete' in chats, false);
  }
});

test('exlist: a full wrapped plain page plus a conversations_v2 failure is marked incomplete', async () => {
  for (const [status, why] of [[500, 'conversations_v2 500'], [404, 'conversations_v2 404']]) {
    const { fn } = plainFetch({ data: page(0, 50) }, () => status);
    const chats = await load({ fetch: fn }).api.listProjectChats('org-1', 'p-1');
    assert.equal(chats.length, 50);
    assert.equal(chats.incomplete, true);
    assert.equal(chats.incompleteReason, `conversations returned a full page; ${why}`);
  }
});

test('exlist: project export of an empty plain list plus a v2 500 shows the v2 failure', async () => {
  const { fn } = plainFetch([], () => 500);
  const env = load({ fetch: fn, pathname: `/project/${PROJECT}`, fakeClock: true });
  const manifest = await env.api.startProjectExport();
  assert.equal(manifest, null);
  const s = statusEl(env);
  assert.equal(s.getAttribute('data-state'), 'error');
  assert.match(s.children[0].textContent, /conversations_v2 500/);
  assert.doesNotMatch(s.children[0].textContent, /no chats/);
});
