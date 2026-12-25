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
