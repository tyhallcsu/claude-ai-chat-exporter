'use strict';

// Review of PR #86: a single-chat export retries a brief 429 once before the
// copy-button fallback. A scheduled-task chat (REST 404) gets its 429 from the
// RPC route; the batch path already treats that as a 429 and backs off
// (fetchProjectChat), so the single export must retry it too. Synthetic data only.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, jsonRes, fixture } = require('./helpers/harness');

const CHAT_PATH = '/chat/0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b';
const RPC = '/claudeai-rpc/anthropic.bard.api.v1alpha.ConversationService/';

test('single export: REST 404 then RPC 429 is retried once, like the batch path', async () => {
  let rest = 0;
  const env = load({
    pathname: CHAT_PATH, fakeClock: true,
    fetch: async (url) => {
      if (url.startsWith(RPC)) return jsonRes(429, { code: 'resource_exhausted' });
      if (/chat_conversations\//.test(url)) return ++rest === 1 ? jsonRes(404, {}) : jsonRes(200, fixture('owned-branched.json'));
      return jsonRes(404, {});
    },
  });
  const loaded = await env.api.loadThread({ textContent: '' });
  assert.equal(rest, 2, 'the RPC 429 was not retried');
  assert.notEqual(loaded.source, 'copy-button fallback');
});

// The same rule on the sibling routes: the RPC route also follows a REST 403,
// and both export paths classify the failure through chatFetchFailure.
function rpcEnv(restStatus, rpcStatus) {
  const calls = { rest: 0 };
  const env = load({
    pathname: CHAT_PATH, fakeClock: true,
    fetch: async (url) => {
      if (url.startsWith(RPC)) return jsonRes(rpcStatus, { code: rpcStatus === 429 ? 'resource_exhausted' : 'internal' });
      if (/chat_conversations\//.test(url)) return ++calls.rest === 1 ? jsonRes(restStatus, {}) : jsonRes(200, fixture('owned-branched.json'));
      return jsonRes(404, {});
    },
  });
  return { env, calls };
}

test('single export: REST 403 then RPC 429 is retried once, and the status names the RPC 429', async () => {
  const { env, calls } = rpcEnv(403, 429);
  const status = { set textContent(v) { this.seen.push(v); }, seen: [] };
  const loaded = await env.api.loadThread(status);
  assert.equal(calls.rest, 2, 'the RPC 429 was not retried');
  assert.notEqual(loaded.source, 'copy-button fallback');
  assert.ok(status.seen.some((t) => t.startsWith('RPC returned 429 — retrying')), status.seen.join(' | '));
});

test('batch export: REST 403 then RPC 429 throws a 429 so the batch backs off', async () => {
  const { env } = rpcEnv(403, 429);
  const err = await env.api.fetchProjectChat('chat-1').then(() => null, (e) => e);
  assert.equal(err.status, 429);
});

test('single export: REST 404 with a non-429 RPC failure is not retried, like the batch path', async () => {
  const { env, calls } = rpcEnv(404, 500);
  await env.api.loadThread({ textContent: '' }).catch(() => {});
  assert.equal(calls.rest, 1);
});
