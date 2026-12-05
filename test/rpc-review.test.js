'use strict';

// Reviewer proofs for PR #45 (ConversationService RPC mapper).

const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/harness');

// D1: docs/notes/rpc-route.md says "{message, children} nodes tolerated", and the
// preferred method is GetConversationTree. A nested tree loses every message
// except one level of children.
test('D1 mapper: nested {message, children} tree keeps every message', () => {
  const { api } = load();
  const data = api.normalizeRpcConversation({ tree: { root: {
    message: { uuid: 'n1', sender: 'human', content: [{ type: 'text', text: 'q1' }] },
    children: [{
      message: { uuid: 'n2', sender: 'assistant', parentMessageUuid: 'n1', content: [{ type: 'text', text: 'a1' }] },
      children: [{
        message: { uuid: 'n3', sender: 'human', parentMessageUuid: 'n2', content: [{ type: 'text', text: 'q2' }] },
        children: [],
      }],
    }],
  } } }, 'id');
  assert.deepEqual(data.chat_messages.map((m) => m.uuid).sort(), ['n1', 'n2', 'n3']);
});

// D2: Connect JSON (protojson) omits empty repeated fields. One message with no
// content blocks (e.g. an interrupted reply) makes the whole list unrecognised,
// so the RPC route returns no messages and the export drops to the DOM fallback.
test('D2 mapper: a message whose empty content was omitted does not drop the transcript', () => {
  const { api } = load();
  const data = api.normalizeRpcConversation({ conversation: { chatMessages: [
    { uuid: 'm1', sender: 'SENDER_HUMAN', content: [{ type: 'text', text: 'hi' }] },
    { uuid: 'm2', sender: 'SENDER_ASSISTANT', parentMessageUuid: 'm1' },
  ] } }, 'id');
  assert.deepEqual(data.chat_messages.map((m) => m.uuid), ['m1', 'm2']);
});
