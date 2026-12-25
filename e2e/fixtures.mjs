// Made-up claude.ai data for the e2e harness. No real conversations,
// accounts or ids; every uuid below is synthetic.

export const ORG = 'e2e00000-0000-4000-8000-00000000org1';
export const PROJECT = 'e2e00000-0000-4000-8000-0000000proj1';

export const CHAT_A = 'aaaaaaaa-e2e0-4000-8000-000000000001';
export const CHAT_B = 'bbbbbbbb-e2e0-4000-8000-000000000002';
export const CHAT_C = 'cccccccc-e2e0-4000-8000-000000000003';
export const CHAT_GONE = 'dddddddd-e2e0-4000-8000-000000000004'; // API 404, RPC 404

const ROOT = '00000000-0000-4000-8000-000000000000';
const text = (t) => [{ type: 'text', text: t }];

// Owned chat (chat_conversations?tree=true shape) with a parent chain,
// an abandoned branch, PII to redact and one text attachment.
export const chats = {
  [CHAT_A]: {
    uuid: CHAT_A,
    name: 'E2E alpha chat',
    model: 'example-model',
    current_leaf_message_uuid: 'a4',
    chat_messages: [
      { uuid: 'a1', parent_message_uuid: ROOT, sender: 'human', index: 0, created_at: '2030-01-01T10:00:00Z',
        content: text('Hello, reach me at alice.e2e@example.com or 555-123-4567.') },
      { uuid: 'a2', parent_message_uuid: 'a1', sender: 'assistant', index: 1, created_at: '2030-01-01T10:00:05Z',
        content: text('Hi! Noted your contact details.') },
      { uuid: 'a2-old', parent_message_uuid: 'a1', sender: 'assistant', index: 1, created_at: '2030-01-01T09:59:00Z',
        content: text('ABANDONED BRANCH reply') },
      { uuid: 'a3', parent_message_uuid: 'a2', sender: 'human', index: 2, created_at: '2030-01-01T10:01:00Z',
        content: text('Please read the attached notes.'),
        attachments: [{ file_name: 'notes.md', extracted_content: '# Notes\nThe plan is synthetic.' }],
        files_v2: [{ file_name: 'diagram.png' }] },
      { uuid: 'a4', parent_message_uuid: 'a3', sender: 'assistant', index: 3, created_at: '2030-01-01T10:01:30Z',
        content: text('Summary: the notes describe a synthetic plan.') },
    ],
  },
  // Flat lists (no parent links), as some older chats return.
  [CHAT_B]: {
    uuid: CHAT_B,
    name: 'E2E beta chat',
    model: 'example-model',
    chat_messages: [
      { uuid: 'b1', sender: 'human', index: 0, created_at: '2030-01-02T10:00:00Z', content: text('Beta question') },
      { uuid: 'b2', sender: 'assistant', index: 1, created_at: '2030-01-02T10:00:10Z', content: text('Beta answer') },
    ],
  },
  [CHAT_C]: {
    uuid: CHAT_C,
    name: 'E2E gamma chat',
    model: 'example-model',
    chat_messages: [
      { uuid: 'c1', sender: 'human', index: 0, created_at: '2030-01-03T10:00:00Z', content: text('Gamma question') },
      { uuid: 'c2', sender: 'assistant', index: 1, created_at: '2030-01-03T10:00:10Z', content: text('Gamma answer') },
    ],
  },
};

const entry = (uuid, updated_at) => ({ uuid, name: chats[uuid]?.name ?? 'E2E missing chat', updated_at });

// GET /api/organizations/<org>/chat_conversations_v2?limit&offset (#25):
// a { data, has_more } page.
export const recentChats = {
  data: [entry(CHAT_A, '2030-01-01T10:01:30Z'), entry(CHAT_B, '2030-01-02T10:00:10Z'), entry(CHAT_C, '2030-01-03T10:00:10Z')],
  has_more: false,
};

// GET /api/organizations/<org>/projects/<id>/conversations (#39): a plain array.
export const projectChats = [
  entry(CHAT_B, '2030-01-02T10:00:10Z'),
  entry(CHAT_GONE, '2030-01-04T10:00:00Z'),
  entry(CHAT_C, '2030-01-03T10:00:10Z'),
];

// Owned chat whose text is markup: the HTML export must show it, not run it.
export const CHAT_XSS = 'eeeeeeee-e2e0-4000-8000-000000000005';
chats[CHAT_XSS] = {
  uuid: CHAT_XSS,
  name: 'E2E <b>markup</b> chat',
  model: 'example-model',
  chat_messages: [
    { uuid: 'x1', sender: 'human', index: 0, created_at: '2030-01-05T10:00:00Z',
      content: text('Try <script>alert("e2e-script")</script> and <img src="/e2e/xss.png" onerror="alert(\'e2e-img\')">') },
    { uuid: 'x2', sender: 'assistant', index: 1, created_at: '2030-01-05T10:00:10Z',
      content: text('Raw tags: <iframe src="/e2e/xss-frame"></iframe> <a href="javascript:alert(3)">link</a>') },
  ],
};

// Shared chat (claude.ai/share/<id>): GET chat_snapshots/<id> returns a
// snapshot whose messages sit at the top level.
export const SHARE = 'ffffffff-e2e0-4000-8000-000000000006';
export const snapshots = {
  [SHARE]: {
    uuid: SHARE,
    snapshot_name: 'E2E shared chat',
    chat_messages: [1, 2, 3, 4, 5].map((n) => ({
      uuid: `s${n}`, sender: n % 2 ? 'human' : 'assistant', index: n - 1,
      created_at: `2030-01-06T10:00:0${n}Z`, content: text(`Shared message ${n}`),
    })),
  },
};

// Chat the REST API and the RPC route both 404 on; its page carries
// message action bars whose copy buttons write to the clipboard, so only
// the copy-button fallback can export it.
export const CHAT_DOM = '99999999-e2e0-4000-8000-000000000007';
export const domTurns = [
  { role: 'human', text: 'DOM question one' },
  { role: 'assistant', text: 'DOM answer one' },
  { role: 'human', text: 'DOM question two' },
  { role: 'assistant', text: 'DOM answer two' },
];
