'use strict';

// Review of PR #86 round 2: the single-export retry must fetch the chat the
// export started on. loadThread captures the URL before any await, but the
// retry re-reads the route from window.location after a 3 s wait, so a user
// who navigates to another chat during the wait gets chat B's messages and
// title under chat A's source URL. Synthetic data only.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, jsonRes, fixture } = require('./helpers/harness');

const CHAT_A = '/chat/aaaaaaaa-0000-4000-8000-00000000000a';
const CHAT_B = '/chat/bbbbbbbb-0000-4000-8000-00000000000b';

test('single export: the retry after a 503 fetches the chat the export started on', async () => {
  const urls = [];
  const env = load({
    pathname: CHAT_A, fakeClock: true,
    fetch: async (url) => {
      if (/chat_conversations\//.test(url)) {
        urls.push(url);
        if (urls.length === 1) {
          // The user moves to another chat while the retry waits.
          env.ctx.setTimeout(() => {
            env.ctx.window.location.pathname = CHAT_B;
            env.ctx.window.location.href = `https://claude.ai${CHAT_B}`;
          }, 1000);
          return jsonRes(503, {});
        }
        return jsonRes(200, fixture('owned-branched.json'));
      }
      return jsonRes(404, {});
    },
  });
  const loaded = await env.api.loadThread({ textContent: '' });
  assert.equal(urls.length, 2);
  assert.match(urls[1], /aaaaaaaa-0000-4000-8000-00000000000a/, `retry fetched ${urls[1]} for an export of ${loaded.url}`);
});

// Siblings of the same rule: after the retry wait, nothing else in the
// export may read the chat the page has moved to.

const moveDuringWait = (getEnv, to) => () => getEnv().ctx.setTimeout(() => {
  getEnv().ctx.window.location.pathname = to;
  getEnv().ctx.window.location.href = `https://claude.ai${to}`;
}, 1000);

test('single export: the copy-button fallback does not run once the page shows another chat', async () => {
  let n = 0;
  let env;
  const move = moveDuringWait(() => env, CHAT_B);
  env = load({
    pathname: CHAT_A, fakeClock: true,
    fetch: async (url) => {
      if (/chat_conversations\//.test(url) && ++n === 1) move();
      return jsonRes(503, {});
    },
  });
  await assert.rejects(env.api.loadThread({ textContent: '' }), /moved to another chat/);
});

test('single export: the title is not read from the page once it shows another chat', async () => {
  let n = 0;
  let env;
  const move = moveDuringWait(() => env, CHAT_B);
  const data = { ...fixture('owned-branched.json'), name: '' };
  env = load({
    pathname: CHAT_A, fakeClock: true,
    querySelector: () => ({ textContent: 'Chat B title' }),
    fetch: async (url) => {
      if (!/chat_conversations\//.test(url)) return jsonRes(404, {});
      if (++n === 1) { move(); return jsonRes(503, {}); }
      return jsonRes(200, data);
    },
  });
  const loaded = await env.api.loadThread({ textContent: '' });
  assert.equal(loaded.title, 'Claude conversation');
});

test('single export: the source label describes the chat the export started on', async () => {
  let n = 0;
  let env;
  const move = moveDuringWait(() => env, '/share/cccccccc-0000-4000-8000-00000000000c');
  env = load({
    pathname: CHAT_A, fakeClock: true,
    fetch: async (url) => {
      if (!/chat_conversations\//.test(url)) return jsonRes(404, {});
      if (++n === 1) { move(); return jsonRes(503, {}); }
      return jsonRes(200, fixture('owned-branched.json'));
    },
  });
  const loaded = await env.api.loadThread({ textContent: '' });
  assert.equal(loaded.source, 'conversation API');
});
