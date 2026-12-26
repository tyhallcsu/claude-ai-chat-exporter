'use strict';

// A thread walk that ends on a parent missing from the response is flagged,
// and every output says so. Normal trees are not. Synthetic data only.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, jsonRes, fixture } = require('./helpers/harness');

const ROOT = '00000000-0000-4000-8000-000000000000';

// n messages in one chain; message `brokenAt` (1-based) points to a parent
// that is not in the list.
function chain(n, brokenAt = 0, rootParent = ROOT) {
  const messages = [];
  for (let k = 1; k <= n; k++) {
    let parent = k === 1 ? rootParent : `m${k - 1}`;
    if (k === brokenAt) parent = 'not-in-response';
    messages.push({ uuid: `m${k}`, parent_message_uuid: parent, sender: k % 2 ? 'human' : 'assistant',
      index: k - 1, content: [{ type: 'text', text: `T${k}` }] });
  }
  // Message brokenAt - 1 and earlier are left in, as a partial page might.
  return { uuid: 'conv-1', name: 'Gap chat', current_leaf_message_uuid: `m${n}`, chat_messages: messages };
}

test('a walk that stops on a missing parent is flagged and keeps only the tail', () => {
  const { api } = load();
  const thread = api.buildActiveThread(chain(200, 121));
  assert.equal(thread.length, 80);
  assert.equal(thread[0].uuid, 'm121');
  assert.equal(thread.incomplete, true);
});

test('no false alarms: root sentinel, null and empty parents, branches, flat lists, cycles', () => {
  const { api } = load();
  assert.equal(api.buildActiveThread(chain(5)).incomplete, undefined);
  assert.equal(api.buildActiveThread(chain(5, 0, null)).incomplete, undefined);
  assert.equal(api.buildActiveThread(chain(5, 0, '')).incomplete, undefined);
  // Branched fixture (edited messages) whose root uses the sentinel.
  const owned = api.buildActiveThread(fixture('owned-branched.json'));
  assert.ok(owned.length > 1);
  assert.equal(owned.incomplete, undefined);
  // The RPC fixture, mapped onto the REST shape.
  const rpc = api.normalizeRpcConversation(fixture('rpc-conversation.json'), 'rpc-1');
  const rpcThread = api.buildActiveThread(rpc);
  assert.ok(rpcThread.length > 1);
  assert.equal(rpcThread.incomplete, undefined);
  // Missing leaf, other branches present: still no gap.
  const branched = chain(4);
  branched.chat_messages.push({ uuid: 'alt', parent_message_uuid: 'm2', sender: 'assistant', index: 9, content: [] });
  assert.equal(api.buildActiveThread(branched).incomplete, undefined);
  const flat = { chat_messages: [{ uuid: 'a', index: 0 }, { uuid: 'b', index: 1 }] };
  assert.equal(api.buildActiveThread(flat).incomplete, undefined);
  const cycle = { chat_messages: [{ uuid: 'a', parent_message_uuid: 'b' }, { uuid: 'b', parent_message_uuid: 'a' }] };
  assert.equal(api.buildActiveThread(cycle).incomplete, undefined);
});

test('Markdown, HTML and JSON carry the gap only when flagged', () => {
  const { api } = load();
  const thread = [{ uuid: 'm1', sender: 'human', content: [{ type: 'text', text: 'Hi' }] }];
  const meta = { title: 'T', url: 'https://claude.ai/chat/x', threadIncomplete: true };
  assert.match(api.buildMarkdown(thread, meta), /^- \*\*Thread:\*\* incomplete: the oldest message's parent is not in the API response/m);
  assert.match(api.buildHtml(thread, meta), /<div class="meta">Thread: incomplete: the oldest message&#39;s parent/);
  assert.equal(JSON.parse(api.buildJson(thread, meta, {})).thread_incomplete, true);
  const clean = { title: 'T', url: 'https://claude.ai/chat/x' };
  assert.doesNotMatch(api.buildMarkdown(thread, clean), /Thread:/);
  assert.doesNotMatch(api.buildHtml(thread, clean), /Thread:/);
  assert.equal('thread_incomplete' in JSON.parse(api.buildJson(thread, clean, {})), false);
});

const statusEl = (env) => env.created.findLast((n) => n.id === 'tyhallcsu-claude-exporter-status');
const blobText = (b) => b.parts.map(String).join('');

function chatEnv(format, data) {
  return load({
    pathname: '/chat/conv-1', gmStore: { format },
    fetch: async (url) => (url.includes('chat_conversations/conv-1') ? jsonRes(200, data) : jsonRes(404, {})),
  });
}

test('a single export of a broken thread ends in a warning and the file says so', async () => {
  const env = chatEnv('markdown', chain(200, 121));
  await env.api.startExport();
  assert.match(blobText(env.blobs[0]), /- \*\*Thread:\*\* incomplete/);
  assert.equal(statusEl(env).getAttribute('data-state'), 'warning');
  assert.match(statusEl(env).textContent, /\(thread incomplete: earlier messages may be missing\)$/);
  const note = env.notifications.at(-1);
  assert.match(note.text ?? String(note), /thread incomplete/);

  const json = chatEnv('json', chain(200, 121));
  await json.api.startExport();
  assert.equal(JSON.parse(blobText(json.blobs[0])).thread_incomplete, true);

  const ok = chatEnv('markdown', chain(5));
  await ok.api.startExport();
  assert.doesNotMatch(blobText(ok.blobs[0]), /Thread:/);
  assert.equal(statusEl(ok).getAttribute('data-state'), 'success');
});

test('a batch flags the chat in its manifest and ends in a warning', async () => {
  const env = load({
    pathname: '/recents', fakeClock: true, gmStore: { format: 'markdown' },
    fetch: async (url) => {
      const m = url.match(/chat_conversations\/(c\d)\?/);
      if (!m) return jsonRes(404, {});
      return jsonRes(200, { ...chain(4, m[1] === 'c1' ? 3 : 0), uuid: m[1], name: m[1] });
    },
  });
  const picked = { chats: [{ id: 'c0', name: 'c0' }, { id: 'c1', name: 'c1' }], label: 'Picked' };
  const manifest = await env.api.startProjectExport(null, picked);
  assert.equal(manifest.exported, 2);
  assert.equal('thread_incomplete' in manifest.chats[0], false);
  assert.equal(manifest.chats[1].thread_incomplete, true);
  assert.equal(manifest.chats[1].messages, 2);
  assert.equal(statusEl(env).getAttribute('data-state'), 'warning');
  assert.match(statusEl(env).children[0].textContent, /1 chat with an incomplete thread/);
});
