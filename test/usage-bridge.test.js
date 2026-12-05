'use strict';

// Usage bridge: payload builder, throttle, opt-in gating. Synthetic data only.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { load } = require('./helpers/harness');

const ORG = '00000000-0000-4000-8000-0000000000bb';
const HASH = crypto.createHash('sha256').update(ORG).digest('hex').slice(0, 12);
const RAW = {
  limits: [
    { kind: 'session', percent: 41.6, resets_at: '2030-01-08T15:00:00Z', severity: 'normal' },
    { kind: 'weekly_scoped', percent: 12, resets_at: '2030-01-12T00:00:00Z', scope: { model: { id: 'm1', display_name: 'Sonnet' } } },
  ],
};
const sleep = () => new Promise((r) => setTimeout(r, 10));

function bridgeEnv(extra = {}) {
  const posts = [];
  const env = load({
    cookie: `lastActiveOrg=${ORG}`,
    gmStore: { sendUsageToTracker: true, trackerToken: ' tok-123 ', ...extra },
    GM_xmlhttpRequest: (req) => { posts.push(req); },
  });
  return { env, posts };
}

test('payload has only v, sentAt, orgId hash and windows', () => {
  const { env } = bridgeEnv();
  const rows = env.api.normalizeUsage(RAW);
  const p = env.api.buildBridgePayload(rows, HASH, Date.parse('2030-01-08T12:00:00Z'));
  assert.deepEqual(JSON.parse(JSON.stringify(p)), {
    v: 1, sentAt: '2030-01-08T12:00:00.000Z', orgId: HASH,
    windows: [
      { kind: 'session', model: null, percent: 42, resetsAt: '2030-01-08T15:00:00.000Z' },
      { kind: 'weekly_scoped', model: 'Sonnet', percent: 12, resetsAt: '2030-01-12T00:00:00.000Z' },
    ],
  });
});

test('legacy buckets map to kind/model', () => {
  const { env } = bridgeEnv();
  const rows = env.api.normalizeUsage({
    five_hour: { utilization: 5, resets_at: '2030-01-08T15:00:00Z' },
    seven_day: { utilization: 6, resets_at: null },
    seven_day_opus: { utilization: 7, resets_at: null },
  });
  const w = JSON.parse(JSON.stringify(env.api.buildBridgePayload(rows, HASH))).windows;
  assert.deepEqual(w.map((x) => [x.kind, x.model, x.resetsAt === null]),
    [['session', null, false], ['weekly_all', null, true], ['weekly_scoped', 'opus', true]]);
});

test('unknown percent is skipped, never sent as 0; 0-1 utilization is read as percent', () => {
  const { env } = bridgeEnv();
  const rows = env.api.normalizeUsage({
    limits: [
      { kind: 'session', utilization: 0.25, resets_at: '2030-01-08T15:00:00Z' },
      { kind: 'weekly_all', resets_at: '2030-01-12T00:00:00Z' },
    ],
  });
  assert.equal(rows.find((r) => r.kind === 'weekly_all').percent, null);
  const w = JSON.parse(JSON.stringify(env.api.buildBridgePayload(rows, HASH))).windows;
  assert.deepEqual(w.map((x) => [x.kind, x.percent]), [['session', 25]]);
  const unknownOnly = rows.filter((r) => r.percent === null);
  assert.equal(env.api.buildBridgePayload(unknownOnly, HASH), null);
});

test('payload builder rejects empty rows and bad hashes', () => {
  const { env } = bridgeEnv();
  const rows = env.api.normalizeUsage(RAW);
  assert.equal(env.api.buildBridgePayload([], HASH), null);
  assert.equal(env.api.buildBridgePayload(rows, null), null);
  assert.equal(env.api.buildBridgePayload(rows, ORG), null);
});

test('org hash is first 12 hex of SHA-256', async () => {
  const { env } = bridgeEnv();
  assert.equal(await env.api.hashOrgId(ORG), HASH);
});

test('throttle allows one post per 60 s', () => {
  const { env } = bridgeEnv();
  assert.equal(env.api.bridgeThrottleOk(60000, 0), true);
  assert.equal(env.api.bridgeThrottleOk(60999, 1000), false);
  assert.equal(env.api.bridgeThrottleOk(61000, 1000), true);
});

test('sends POST with token header and redacted body, then throttles', async () => {
  const { env, posts } = bridgeEnv();
  const rows = env.api.normalizeUsage(RAW);
  assert.equal(await env.api.sendUsageToTracker(rows), true);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].method, 'POST');
  assert.equal(posts[0].url, 'http://127.0.0.1:47613/v1/usage');
  assert.equal(posts[0].headers['X-Tracker-Token'], 'tok-123');
  const body = JSON.parse(posts[0].data);
  assert.deepEqual(Object.keys(body), ['v', 'sentAt', 'orgId', 'windows']);
  assert.equal(body.orgId, HASH);
  assert.ok(!posts[0].data.includes(ORG));
  assert.equal(await env.api.sendUsageToTracker(rows), false);
  assert.equal(posts.length, 1);
});

test('off by default and without a token: nothing is sent', async () => {
  for (const store of [{ sendUsageToTracker: false }, { trackerToken: '  ' }]) {
    const { env, posts } = bridgeEnv(store);
    assert.equal(await env.api.sendUsageToTracker(env.api.normalizeUsage(RAW)), false);
    assert.equal(posts.length, 0);
  }
  const { api } = load({ cookie: `lastActiveOrg=${ORG}` });
  assert.equal(api.prefs.sendUsageToTracker, false);
});

test('network failure is silent and never throws', async () => {
  const { env } = bridgeEnv();
  env.ctx.GM_xmlhttpRequest = (r) => { r.onerror(); r.ontimeout(); };
  assert.equal(await env.api.sendUsageToTracker(env.api.normalizeUsage(RAW)), true);
  env.ctx.GM_xmlhttpRequest = () => { throw new Error('boom'); };
  env.api.BRIDGE.lastPost = 0;
  assert.equal(await env.api.sendUsageToTracker(env.api.normalizeUsage(RAW)), false);
});

test('userscript metadata adds only GM_xmlhttpRequest and @connect 127.0.0.1', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'claude-ai-chat-exporter.user.js'), 'utf8');
  assert.deepEqual(src.match(/^\/\/ @connect .*$/gm), ['// @connect      127.0.0.1']);
  assert.ok(/^\/\/ @grant\s+GM_xmlhttpRequest$/m.test(src));
});
