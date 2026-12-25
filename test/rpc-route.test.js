'use strict';

// ConversationService RPC route for scheduled-task chats: method discovery,
// route selection with a stubbed fetch, and response mapping. The real
// response shape is unconfirmed (docs/notes/rpc-route.md); these fixtures
// are synthetic.

const test = require('node:test');
const assert = require('node:assert/strict');
const { load, jsonRes, fixture } = require('./helpers/harness');
const { parseHtml } = require('./helpers/mini-dom');

const CHAT_ID = '00000000-0000-4000-8000-0000000000aa';
const CHAT_PATH = `/chat/${CHAT_ID}`;
const REST_URL = `/api/organizations/org-1/chat_conversations/${CHAT_ID}?tree=true&rendering_mode=messages&render_all_tools=true`;
const RPC = '/claudeai-rpc/anthropic.bard.api.v1alpha.ConversationService/';
const RPC_BODY = fixture('rpc-conversation.json');

const statusText = (env) => env.created.find((n) => n.id === 'tyhallcsu-claude-exporter-status')?.textContent;
const blobText = (env) => env.blobs[0].parts.join('');

// REST answer, per-RPC-method handler(body) -> response, and script texts.
function routeFetch({ rest = jsonRes(404, {}), rpc = {}, scripts = {} } = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET', headers: init.headers, credentials: init.credentials,
      body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/usage')) return jsonRes(500, {});
    if (url.includes('/chat_conversations/')) return rest;
    if (url.startsWith(RPC)) {
      const handler = rpc[url.slice(RPC.length)];
      return handler ? handler(calls.at(-1).body) : jsonRes(404, {});
    }
    if (url in scripts) return { ok: true, status: 200, text: async () => scripts[url] };
    throw new Error(`unexpected url ${url}`);
  };
  return { fn, calls };
}

const rpcCalls = (calls) => calls.filter((c) => c.url.startsWith(RPC));

// ---------- discovery ----------

test('parseRpcMethods reads method paths and connect-es service tables', () => {
  const { api } = load();
  const bundle = [
    'x="/claudeai-rpc/anthropic.bard.api.v1alpha.ConversationService/GetConversationTree";',
    'const S={typeName:"anthropic.bard.api.v1alpha.ConversationService",methods:{getConversation:{name:"GetConversation",I:a,O:b,kind:0},',
    'deleteConversation:{name:"DeleteConversation",I:c,O:d,kind:0}}};',
    'const T={typeName:"anthropic.bard.api.v1alpha.OtherService",methods:{x:{name:"GetOtherThing"}}};',
  ].join('');
  assert.deepEqual([...api.parseRpcMethods(bundle)].sort(),
    ['DeleteConversation', 'GetConversation', 'GetConversationTree']);
});

test('rankRpcMethods keeps read-only transcript methods, best first', () => {
  const { api } = load();
  const ranked = api.rankRpcMethods([
    'GetConversation', 'UpdateConversation', 'DeleteConversation', 'ListConversations',
    'GetConversationTree', 'SendMessage', 'ListMessages', 'GetSettings', 'GetConversationTree',
  ]);
  assert.deepEqual([...ranked], ['GetConversationTree', 'GetConversation', 'ListMessages']);
  for (const bad of ['UpdateConversation', 'DeleteConversation', 'SendMessage', 'StarConversation',
    'GetOrCreateConversation', 'RenameConversation', 'RetryMessage']) {
    assert.equal(api.isReadOnlyRpcMethod(bad), false, bad);
  }
});

test('discovery scans same-site scripts, skips third-party, stops when found, caches', async () => {
  const root = parseHtml([
    '<script src="https://cdn.example.com/lib.js"></script>',
    '<script src="/_next/static/a.js"></script>',
    '<script src="/_next/static/b.js"></script>',
    '<script src="/_next/static/c.js"></script>',
  ].join(''));
  const { fn, calls } = routeFetch({ scripts: {
    '/_next/static/a.js': 'nothing here',
    '/_next/static/b.js': 'p="anthropic.bard.api.v1alpha.ConversationService/GetConversationMessages"',
    '/_next/static/c.js': 'p="anthropic.bard.api.v1alpha.ConversationService/GetNeverReached"',
  } });
  const env = load({ fetch: fn, querySelectorAll: (sel) => root.querySelectorAll(sel) });
  const methods = await env.api.discoverRpcMethods();
  assert.deepEqual([...methods], ['GetConversationMessages', 'GetConversationTree', 'GetConversation']);
  assert.deepEqual(calls.map((c) => c.url), ['/_next/static/a.js', '/_next/static/b.js']);
  await env.api.discoverRpcMethods();
  assert.equal(calls.length, 2, 'second discovery uses the cache');
});

test('discovery falls back to the hardcoded candidates when the page has none', async () => {
  const { api } = load();
  assert.deepEqual([...await api.discoverRpcMethods()], ['GetConversationTree', 'GetConversation']);
});

// ---------- route selection ----------

test('REST 404 -> RPC: Connect JSON POST, read-only method, exports the active branch', async () => {
  const { fn, calls } = routeFetch({ rpc: {
    GetConversationTree: () => jsonRes(200, structuredClone(RPC_BODY)),
  } });
  const env = load({ pathname: CHAT_PATH, fetch: fn });
  await env.api.startExport('json');
  assert.match(statusText(env), /^Done\. Downloaded /);
  assert.equal(calls[0].url, REST_URL);
  const [call, ...others] = rpcCalls(calls);
  assert.equal(others.length, 0);
  assert.equal(call.method, 'POST');
  assert.equal(call.credentials, 'same-origin');
  assert.equal(call.headers['Content-Type'], 'application/json');
  assert.equal(call.headers['Connect-Protocol-Version'], '1');
  assert.deepEqual(call.body, { organizationUuid: 'org-1', conversationUuid: CHAT_ID });
  const out = JSON.parse(blobText(env));
  assert.equal(out.title, '⚡ Synthetic scheduled task');
  assert.equal(out.conversation_id, CHAT_ID);
  assert.equal(out.model, 'example-model');
  assert.deepEqual(out.messages.map((m) => [m.uuid, m.sender]),
    [['r1', 'human'], ['r2', 'assistant'], ['r3', 'human'], ['r4', 'assistant']]);
});

test('REST 403 also tries RPC; REST 500 does not', async () => {
  for (const [rest, expectRpc] of [[jsonRes(403, {}), true], [jsonRes(500, {}), false]]) {
    const { fn, calls } = routeFetch({ rest, rpc: { GetConversationTree: () => jsonRes(200, structuredClone(RPC_BODY)) } });
    const env = load({ pathname: CHAT_PATH, fetch: fn });
    await env.api.startExport('markdown');
    assert.equal(rpcCalls(calls).length > 0, expectRpc, `REST ${rest.status}`);
  }
});

test('REST 200 never touches RPC', async () => {
  const { fn, calls } = routeFetch({ rest: jsonRes(200, fixture('owned-branched.json')) });
  const env = load({ pathname: CHAT_PATH, fetch: fn });
  await env.api.startExport('markdown');
  assert.match(statusText(env), /^Done\. Downloaded /);
  assert.equal(rpcCalls(calls).length, 0);
});

test('invalid_argument tries the next request shape; unimplemented skips the method', async () => {
  const { fn, calls } = routeFetch({ rpc: {
    GetConversationTree: () => jsonRes(501, { code: 'unimplemented', message: 'no such method' }),
    GetConversation: (body) => (body.conversationId
      ? jsonRes(200, structuredClone(RPC_BODY))
      : jsonRes(400, { code: 'invalid_argument', message: 'unknown field' })),
  } });
  const env = load({ pathname: CHAT_PATH, fetch: fn });
  await env.api.startExport('markdown');
  assert.match(statusText(env), /^Done\. Downloaded /);
  assert.deepEqual(rpcCalls(calls).map((c) => [c.url.slice(RPC.length), Object.keys(c.body).join('+')]), [
    ['GetConversationTree', 'organizationUuid+conversationUuid'],
    ['GetConversation', 'organizationUuid+conversationUuid'],
    ['GetConversation', 'organizationId+conversationId'],
  ]);
});

test('unauthenticated stops the RPC route', async () => {
  const { fn, calls } = routeFetch({ rpc: {
    GetConversationTree: () => jsonRes(401, { code: 'unauthenticated' }),
  } });
  const env = load({ pathname: CHAT_PATH, fetch: fn });
  await env.api.startExport('markdown');
  assert.equal(rpcCalls(calls).length, 1);
  assert.equal(statusText(env), 'Export failed: API returned 404 for this chat, the RPC route failed '
    + '(GetConversationTree 401 unauthenticated) and no copy buttons were found.');
});

test('both routes fail: outcomes recorded, DOM fallback still exports', async () => {
  const { fn } = routeFetch({ rpc: {
    GetConversationTree: () => jsonRes(200, { conversation: { uuid: CHAT_ID } }),
    GetConversation: () => { throw new TypeError('offline'); },
  } });
  const clipboard = { async writeText() {} };
  const copyBtn = { scrollIntoView() {}, click() { clipboard.writeText('fallback text'); } };
  const bar = {
    getAttribute: (k) => (k === 'data-testid' ? 'message-actions' : null),
    querySelector: () => copyBtn,
  };
  const env = load({
    pathname: CHAT_PATH, fetch: fn, clipboard, fakeClock: true,
    querySelectorAll: (sel) => (sel.includes('message-actions') ? [bar] : []),
  });
  env.api.STATE.rpcFailures = [];
  assert.equal(await env.api.fetchChatViaRpc('org-1', CHAT_ID), null);
  assert.deepEqual([...env.api.STATE.rpcFailures],
    ['GetConversationTree no messages', 'GetConversation network error']);
  await env.api.startExport('markdown');
  assert.match(statusText(env), /^Done\. Downloaded /);
  assert.ok(blobText(env).includes('fallback text'));
});

test('both routes fail with no copy buttons: error lists each RPC method outcome', async () => {
  const { fn } = routeFetch({ rpc: {
    GetConversationTree: () => jsonRes(404, { code: 'not_found', message: 'x' }),
  } });
  const env = load({ pathname: CHAT_PATH, fetch: fn });
  await env.api.startExport('markdown');
  assert.equal(statusText(env), 'Export failed: API returned 404 for this chat, the RPC route failed '
    + '(GetConversationTree 404 not_found, GetConversation 404) and no copy buttons were found.');
});

test('RPC requests are bounded and only hit read-only methods', async () => {
  const { fn, calls } = routeFetch({ rpc: {
    GetConversationTree: () => jsonRes(400, { code: 'invalid_argument' }),
    GetConversation: () => jsonRes(400, { code: 'invalid_argument' }),
  } });
  const env = load({ pathname: CHAT_PATH, fetch: fn });
  await env.api.startExport('markdown');
  assert.equal(rpcCalls(calls).length, 8, 'two methods x four request shapes');
  assert.ok(rpcCalls(calls).every((c) => c.method === 'POST' && /\/Get/.test(c.url)));
});

// ---------- mapping ----------

test('mapper: proto-JSON oneof blocks become the internal content model', () => {
  const { api } = load();
  const data = api.normalizeRpcConversation(structuredClone(RPC_BODY), 'fallback-id');
  assert.equal(data.uuid, CHAT_ID);
  assert.equal(data.current_leaf_message_uuid, 'r4');
  const r2 = data.chat_messages.find((m) => m.uuid === 'r2');
  assert.equal(r2.parent_message_uuid, 'r1');
  assert.equal(r2.created_at, '2030-01-01T09:01:00.000Z');
  assert.deepEqual(JSON.parse(JSON.stringify(r2.content)), [
    { type: 'thinking', thinking: 'Plan the report.' },
    { type: 'tool_use', id: 'tu1', name: 'web_search', input: { query: 'synthetic' } },
    { type: 'tool_result', tool_use_id: 'tu1', is_error: false, content: [{ type: 'text', text: 'result line' }] },
    { type: 'text', text: 'Here is the synthetic report.' },
  ]);
  const r1 = data.chat_messages[0];
  assert.equal(r1.attachments[0].file_name, 'notes.txt');
  assert.equal(r1.attachments[0].extracted_content, 'alpha beta');
});

test('mapper: markdown from an RPC response has thinking, tools, attachments, active branch only', async () => {
  const { fn } = routeFetch({ rpc: { GetConversationTree: () => jsonRes(200, structuredClone(RPC_BODY)) } });
  const env = load({ pathname: CHAT_PATH, fetch: fn });
  await env.api.startExport('markdown');
  const md = blobText(env);
  for (const s of ['Run the synthetic report', '[thinking]', 'tool_use: `web_search`', '"query": "synthetic"',
    'tool_result', 'result line', 'Here is the synthetic report.', 'attachment: notes.txt', 'Totals added.']) {
    assert.ok(md.includes(s), `missing ${s}`);
  }
  assert.ok(!md.includes('Abandoned branch'));
});

test('mapper: role-based, flat and wrapped shapes', () => {
  const { api } = load();
  const flat = api.normalizeRpcConversation({
    title: 'Flat',
    transcript: { items: [
      { role: 'ROLE_USER', text: 'hi', createTime: 1893488400 },
      { role: 'ROLE_MODEL', contentBlocks: [{ type: 'textBlock', text: 'hello' }] },
    ] },
  }, 'id-1');
  assert.equal(flat.uuid, 'id-1');
  assert.equal(flat.name, 'Flat');
  assert.deepEqual(flat.chat_messages.map((m) => [m.sender, m.content[0]?.text]), [['human', 'hi'], ['assistant', 'hello']]);
  assert.equal(flat.chat_messages[0].created_at, '2030-01-01T09:00:00.000Z');

  const wrapped = api.normalizeRpcConversation({ nodes: [
    { message: { uuid: 'w1', sender: 'human', content: [{ type: 'text', text: 'q' }] }, children: ['w2'] },
    { message: { uuid: 'w2', sender: 'assistant', parentMessageUuid: 'w1', content: [{ type: 'text', text: 'a' }] } },
  ] }, 'id-2');
  assert.deepEqual(wrapped.chat_messages.map((m) => [m.uuid, m.parent_message_uuid]), [['w1', null], ['w2', 'w1']]);

  assert.equal(api.normalizeRpcConversation({ conversation: { name: 'empty' } }, 'x').chat_messages.length, 0);
  assert.equal(api.normalizeRpcConversation(null, 'x'), null);
});

test('mapper: unknown block kinds pass through and are ignored by the renderer', () => {
  const { api } = load();
  assert.deepEqual({ ...api.normalizeRpcBlock({ type: 'CONTENT_TYPE_CITATION', url: 'u' }) }, { type: 'citation', url: 'u' });
  assert.deepEqual({ ...api.normalizeRpcBlock('plain') }, { type: 'text', text: 'plain' });
  assert.deepEqual({ ...api.normalizeRpcBlock({ image: { mediaType: 'image/png' } }) }, { type: 'image' });
});

// ---------- cut70 items 7 and 8: RPC citations, RPC exports labelled ----------

const RPC_NOTE = 'RPC route (response shape unconfirmed)';
const rpcEnv = (extra = {}) => {
  const { fn } = routeFetch({ rpc: { GetConversationTree: () => jsonRes(200, structuredClone(RPC_BODY)) } });
  return load({ pathname: CHAT_PATH, fetch: fn, ...extra });
};

test('cut70 item 8: an RPC export says so in Markdown, HTML and JSON', async () => {
  const md = rpcEnv();
  await md.api.startExport('markdown');
  assert.ok(blobText(md).includes(`\n- **Read from:** ${RPC_NOTE}\n`), blobText(md));
  assert.match(statusText(md), /^Done\. Downloaded [^ ]+\.md$/, 'no warning: nothing was lost');

  const html = rpcEnv();
  await html.api.startExport('html');
  assert.match(blobText(html), /<div class="meta">[^\n]* · read from the RPC route \(response shape unconfirmed\)/);

  const json = rpcEnv();
  await json.api.startExport('json');
  assert.equal(JSON.parse(blobText(json)).extraction, 'RPC route');
});

test('cut70 item 8: preview and selection of an RPC chat are labelled; a REST export is not', async () => {
  const env = rpcEnv();
  const loaded = await env.api.loadThread({ textContent: '' });
  assert.equal(loaded.source, 'RPC route');
  env.api.buildPreviewDialog(loaded);
  const dlg = env.ctx.document.getElementById('tyhallcsu-claude-exporter-preview');
  assert.ok(env.walk(dlg).find((n) => n.className === 'tce-preview').value.includes(`\n- **Read from:** ${RPC_NOTE}\n`));

  const sel = rpcEnv();
  const picked = await sel.api.loadThread({ textContent: '' });
  sel.api.buildSelectDialog(picked);
  const sdlg = sel.ctx.document.getElementById('tyhallcsu-claude-exporter-select');
  const btn = (t) => sel.walk(sdlg).find((n) => n.tagName === 'BUTTON' && n.textContent === t);
  btn('Select all').dispatch('click');
  sel.api.savePref('format', 'json');
  btn('Export selected').dispatch('click');
  await new Promise((r) => setImmediate(r));
  assert.equal(JSON.parse(sel.blobs.at(-1).parts.join('')).extraction, 'RPC route');

  const { fn } = routeFetch({ rest: jsonRes(200, fixture('owned-branched.json')) });
  const rest = load({ pathname: CHAT_PATH, fetch: fn });
  await rest.api.startExport('json');
  assert.equal('extraction' in JSON.parse(blobText(rest)), false);
});

test('cut70 item 7: RPC text blocks keep their citations, so sources are listed', async () => {
  const { api } = load();
  const cites = [{ url: 'https://ex.org/a', title: 'A' }];
  const norm = (b) => JSON.parse(JSON.stringify(api.normalizeRpcBlock(b)));
  assert.deepEqual(norm({ type: 'text', text: 'X', citations: cites }), { type: 'text', text: 'X', citations: cites });
  assert.deepEqual(norm({ text: { text: 'X', citations: cites } }), { type: 'text', text: 'X', citations: cites });
  assert.deepEqual(norm({ type: 'text', text: 'X' }), { type: 'text', text: 'X' });

  const body = structuredClone(RPC_BODY);
  body.conversation.chatMessages[4].content[0].citations = cites;
  const { fn } = routeFetch({ rpc: { GetConversationTree: () => jsonRes(200, body) } });
  const env = load({ pathname: CHAT_PATH, fetch: fn });
  await env.api.startExport('markdown');
  assert.ok(blobText(env).includes('Totals added.\n\n**Sources**\n\n1. [A](<https://ex.org/a>)'), blobText(env));
});

// Review of PR #91: every export read through the RPC route is labelled,
// including a scheduled-task chat exported in a project batch.
test('review #91: a project export of a chat read through the RPC route is labelled', async () => {
  const PROJECT = '11111111-2222-4333-8444-555555555555';
  const env = load({
    pathname: `/project/${PROJECT}`, fakeClock: true, title: 'Synthetic Project - Claude',
    fetch: async (url) => {
      if (url.endsWith('/usage')) return jsonRes(500, {});
      if (url.endsWith(`/projects/${PROJECT}/conversations`)) return jsonRes(200, { data: [{ uuid: CHAT_ID, name: 'Scheduled' }] });
      if (url.includes('/chat_conversations/')) return jsonRes(404, {});
      if (url === `${RPC}GetConversationTree`) return jsonRes(200, structuredClone(RPC_BODY));
      return jsonRes(404, {});
    },
  });
  const manifest = await env.api.startProjectExport('markdown');
  assert.equal(manifest.exported, 1, JSON.stringify(manifest));
  const md = env.blobs[0].parts.join('');
  assert.ok(md.includes(`\n- **Read from:** ${RPC_NOTE}\n`), md);
});

// A batch mixes chats read over REST and over RPC: only the RPC ones are
// labelled, in their files and in the manifest, whatever the format.
test('review #91: a batch export labels each RPC-read chat, in its file and the manifest, and no REST chat', async () => {
  const RPC_CHAT = CHAT_ID;
  const REST_CHAT = '00000000-0000-4000-8000-0000000000bb';
  const env = load({
    pathname: CHAT_PATH, fakeClock: true,
    fetch: async (url) => {
      if (url.endsWith('/usage')) return jsonRes(500, {});
      if (url.includes(`/chat_conversations/${REST_CHAT}`)) return jsonRes(200, fixture('owned-branched.json'));
      if (url.includes('/chat_conversations/')) return jsonRes(404, {});
      if (url === `${RPC}GetConversationTree`) return jsonRes(200, structuredClone(RPC_BODY));
      return jsonRes(404, {});
    },
  });
  const manifest = await env.api.startProjectExport('json', {
    chats: [{ id: RPC_CHAT, name: 'Scheduled' }, { id: REST_CHAT, name: 'Plain' }], projectId: null, label: 'Picked',
  });
  assert.equal(manifest.exported, 2, JSON.stringify(manifest));
  const files = env.blobs.slice(0, 2).map((b) => JSON.parse(b.parts.join('')));
  assert.equal(files[0].extraction, 'RPC route');
  assert.equal('extraction' in files[1], false);
  assert.equal(manifest.chats[0].extraction, 'RPC route');
  assert.equal('extraction' in manifest.chats[1], false);
});

test('review #91: a project ZIP manifest labels an RPC-read chat', async () => {
  const PROJECT = '11111111-2222-4333-8444-555555555555';
  const env = load({
    pathname: `/project/${PROJECT}`, fakeClock: true, title: 'Synthetic Project - Claude',
    gmStore: { projectZip: true },
    fetch: async (url) => {
      if (url.endsWith('/usage')) return jsonRes(500, {});
      if (url.endsWith(`/projects/${PROJECT}/conversations`)) return jsonRes(200, { data: [{ uuid: CHAT_ID, name: 'Scheduled' }] });
      if (url.includes('/chat_conversations/')) return jsonRes(404, {});
      if (url === `${RPC}GetConversationTree`) return jsonRes(200, structuredClone(RPC_BODY));
      return jsonRes(404, {});
    },
  });
  const manifest = await env.api.startProjectExport('markdown');
  assert.equal(manifest.archive, 'zip');
  assert.equal(manifest.chats[0].status, 'ok', JSON.stringify(manifest));
  assert.equal(manifest.chats[0].extraction, 'RPC route');
});
