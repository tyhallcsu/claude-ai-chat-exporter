'use strict';

// Reviewer proof for PR 49 (#23). Synthetic fixtures only.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, jsonRes } = require('./helpers/harness');

const CHAT_A = '00000000-0000-4000-8000-00000000000a';
const CHAT_B = '00000000-0000-4000-8000-00000000000b';
const SELECT_ID = 'tyhallcsu-claude-exporter-select';

const chat = (id) => ({
  uuid: id,
  name: `Chat ${id.slice(-1)}`,
  chat_messages: [1, 2, 3].map((n) => ({
    uuid: `${id.slice(-1)}${n}`, index: n - 1, sender: n % 2 ? 'human' : 'assistant',
    created_at: `2030-01-0${n}T00:00:00Z`, content: [{ type: 'text', text: `chat ${id.slice(-1)} msg ${n}` }],
  })),
});

// D1: the selection dialog is non-modal and stays open across claude.ai's
// client-side navigation. Exporting after switching chats writes chat A's
// messages and conversation_id under chat B's source URL.
test('PR49 D1: selected export keeps the source URL of the loaded chat', async () => {
  const e = load({
    pathname: `/chat/${CHAT_A}`,
    gmStore: { includeTimestamps: false, format: 'json' },
    fetch: async (url) => {
      if (url.endsWith('/usage')) return jsonRes(500, {});
      if (url.includes(CHAT_A)) return jsonRes(200, chat(CHAT_A));
      if (url.includes(CHAT_B)) return jsonRes(200, chat(CHAT_B));
      throw new Error(`unexpected url ${url}`);
    },
  });
  await e.api.openSelectDialog();
  const dlg = e.ctx.document.getElementById(SELECT_ID);
  assert.ok(dlg, 'dialog open');

  // SPA navigation to another chat while the dialog stays open.
  e.ctx.window.location.pathname = `/chat/${CHAT_B}`;
  e.ctx.window.location.href = `https://claude.ai/chat/${CHAT_B}`;

  const btn = e.walk(dlg).find((n) => n.tagName === 'BUTTON' && n.textContent === 'Export selected');
  btn.dispatch('click');
  await new Promise((r) => setImmediate(r));

  const json = JSON.parse(e.blobs[e.blobs.length - 1].parts.join(''));
  assert.equal(json.conversation_id, CHAT_A);
  assert.ok(json.source_url.includes(CHAT_A),
    `export of chat A labelled with source ${json.source_url}`);
});
