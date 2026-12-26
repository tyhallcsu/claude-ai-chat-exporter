'use strict';

// #24 ZIP export: STORE writer, CRC32, entry names, attachment manifest, and
// the single-chat and project ZIP downloads. Synthetic data only.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { load, jsonRes, fixture } = require('./helpers/harness');

// Reads a ZIP back through its end record and central directory, checking
// each local header against its central entry and the stored CRC.
function parseZip(bytes, api) {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
  const eocd = buf.length - 22;
  assert.equal(buf.readUInt32LE(eocd), 0x06054b50, 'end of central directory signature');
  const count = buf.readUInt16LE(eocd + 10);
  assert.equal(buf.readUInt16LE(eocd + 8), count);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  assert.equal(cdOffset + cdSize, eocd, 'central directory ends at the end record');
  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50, 'central header signature');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    assert.equal(flags & 0x0800, 0x0800, 'UTF-8 name flag');
    assert.equal(method, 0, 'STORE');
    assert.equal(csize, usize);

    assert.equal(buf.readUInt32LE(local), 0x04034b50, 'local header signature');
    assert.equal(buf.readUInt16LE(local + 8), 0);
    assert.equal(buf.readUInt32LE(local + 14), crc);
    assert.equal(buf.readUInt32LE(local + 18), csize);
    const lNameLen = buf.readUInt16LE(local + 26);
    const lExtra = buf.readUInt16LE(local + 28);
    assert.equal(buf.toString('utf8', local + 30, local + 30 + lNameLen), name);
    const start = local + 30 + lNameLen + lExtra;
    const data = buf.subarray(start, start + csize);
    assert.equal(zlib.crc32(data), crc, `crc of ${name}`);
    if (api) assert.equal(api.crc32(new Uint8Array(data)), crc);
    entries.push({ name, data, text: data.toString('utf8') });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

// buildZip returns the archive as Blob parts; join them to read it back.
const zipBytes = (parts) => {
  assert.ok(Array.isArray(parts) && parts.every((x) => ArrayBuffer.isView(x)), 'binary parts');
  return new Uint8Array(Buffer.concat(parts));
};
const blobBytes = (blob) => zipBytes(blob.parts);

test('#24 crc32 known vectors', () => {
  const { api } = load();
  const enc = (s) => new TextEncoder().encode(s);
  assert.equal(api.crc32(enc('')), 0);
  assert.equal(api.crc32(enc('a')), 0xE8B7BE43);
  assert.equal(api.crc32(enc('123456789')), 0xCBF43926);
  assert.equal(api.crc32(enc('The quick brown fox jumps over the lazy dog')), 0x414FA339);
  const bin = new Uint8Array(1000).map((_, i) => (i * 7) & 0xff);
  assert.equal(api.crc32(bin), zlib.crc32(Buffer.from(bin)));
});

test('#24 buildZip: local headers and central directory parse back', () => {
  const { api } = load();
  const bin = new Uint8Array([0, 1, 2, 255, 254]);
  const zip = zipBytes(api.buildZip([
    { name: 'a.txt', data: 'hello' },
    { name: 'dir/ünïcode 📎.md', data: '# hi\n' },
    { name: 'empty.txt', data: '' },
    { name: 'bin.dat', data: bin },
  ], new Date(2030, 0, 8, 12, 30, 10)));
  const entries = parseZip(zip, api);
  assert.deepEqual(entries.map((e) => e.name), ['a.txt', 'dir/ünïcode 📎.md', 'empty.txt', 'bin.dat']);
  assert.equal(entries[0].text, 'hello');
  assert.equal(entries[1].text, '# hi\n');
  assert.equal(entries[2].data.length, 0);
  assert.deepEqual([...entries[3].data], [...bin]);
  // DOS date/time in the first local header.
  const buf = Buffer.from(zip);
  assert.equal(buf.readUInt16LE(10), (12 << 11) | (30 << 5) | 5);
  assert.equal(buf.readUInt16LE(12), ((2030 - 1980) << 9) | (1 << 5) | 8);
  // Empty archive is just an end record.
  assert.equal(zipBytes(api.buildZip([])).length, 22);
  assert.deepEqual(parseZip(zipBytes(api.buildZip([]))), []);
});

test('buildZip parts join to the same bytes as the single-buffer writer', () => {
  const { api } = load();
  const bin = new Uint8Array(300).map((_, i) => (i * 13) & 0xff);
  const parts = api.buildZip([
    { name: 'a.txt', data: 'hello' },
    { name: 'dir/ünï 📎.md', data: '# hi\n' },
    { name: 'empty.txt', data: '' },
    { name: 'bin.dat', data: bin },
  ], new Date(2030, 0, 8, 12, 30, 10));
  const bytes = zipBytes(parts);
  assert.equal(bytes.length, 712);
  // sha256 of the archive the pre-parts buildZip wrote for this input.
  assert.equal(require('node:crypto').createHash('sha256').update(bytes).digest('hex'),
    'cfe1e00566066212f928821abfe8ab628f1a03501f0592d376cedb1bd350607f');
  // Entry data is handed through, not copied.
  assert.ok(parts.includes(bin));
});

test('#24 zip entry names: no traversal, separators, control chars or leading dots', () => {
  const { api } = load();
  assert.equal(api.zipEntryName('../../etc/passwd'), 'etc_passwd');
  assert.equal(api.zipEntryName('..\\..\\win.ini'), 'win.ini');
  assert.equal(api.zipEntryName('.hidden'), 'hidden');
  assert.equal(api.zipEntryName('a/b:c*?.txt'), 'a_b_c_.txt');
  assert.equal(api.zipEntryName('tab\there\u0000.md'), 'tab_here_.md');
  assert.equal(api.zipEntryName('my report.pdf'), 'my_report.pdf');
  assert.equal(api.zipEntryName(''), 'attachment');
  assert.equal(api.zipEntryName('..'), 'attachment');
  assert.equal(api.zipEntryName(null), 'attachment');
  for (const n of ['../../x', 'a/b', 'c\\d', '..']) assert.ok(!/[/\\]|^\./.test(api.zipEntryName(n)), n);

  const unique = api.uniqueNamer();
  assert.equal(unique('a/notes.md'), 'a/notes.md');
  assert.equal(unique('a/notes.md'), 'a/notes (2).md');
  assert.equal(unique('a/NOTES.md'), 'a/NOTES (3).md');
  assert.equal(unique('a/noext'), 'a/noext');
  assert.equal(unique('a/noext'), 'a/noext (2)');
});

test('#24 attachment manifest: included, not downloadable, duplicates, no URLs', () => {
  const { api } = load();
  const thread = [
    {
      sender: 'human', uuid: 'm1',
      attachments: [
        { file_name: 'notes.md', extracted_content: '# Notes', file_size: 7, file_type: 'text/markdown' },
        { file_name: 'notes.md', extracted_content: 'second copy' },
        { file_name: 'report.pdf', extracted_content: 'pdf text' },
      ],
      files_v2: [{ file_name: 'diagram.png', file_kind: 'image', preview_url: 'https://example.invalid/signed?sig=SECRET' }],
    },
    { omitted: true, count: 1, from: 2, to: 2 },
    { sender: 'assistant', uuid: 'm3', position: 3, attachments: [{ name: '../evil.txt', content: 'x' }] },
  ];
  const { files, manifest } = api.collectAttachments(thread);
  assert.deepEqual([...files.map((f) => f.name)], [
    'attachments/001_notes.md', 'attachments/001_notes (2).md', 'attachments/001_report.pdf.txt', 'attachments/003_evil.txt',
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(manifest.map((m) => [m.file_name, m.status, m.message]))), [
    ['notes.md', 'included', 1], ['notes.md', 'included', 1], ['report.pdf', 'included', 1],
    ['diagram.png', 'not downloadable', 1], ['../evil.txt', 'included', 3],
  ]);
  assert.equal(manifest[0].file_size, 7);
  assert.equal(manifest[0].file_type, 'text/markdown');
  assert.equal(manifest[3].file_type, 'image');
  assert.equal(manifest[3].path, undefined);
  assert.doesNotMatch(JSON.stringify(manifest), /https?:|SECRET/);

  const tight = api.collectAttachments(thread, { budget: { left: 10 } });
  assert.deepEqual([...tight.manifest.map((m) => m.status)], ['included', 'skipped', 'skipped', 'not downloadable', 'included']);
});

const owned = () => fixture('owned-branched.json');

function chatEnv(gmStore) {
  const methods = [];
  const env = load({
    pathname: '/chat/conv-1', gmStore,
    fetch: async (url, init) => {
      methods.push(String(init?.method ?? 'GET').toUpperCase());
      return url.includes('chat_conversations/conv-1') ? jsonRes(200, owned()) : jsonRes(404, {});
    },
  });
  return { ...env, methods };
}

test('#24 single export with zipArchive downloads one zip with export, attachments, manifest', async () => {
  const env = chatEnv({ zipArchive: true, format: 'markdown' });
  await env.api.startExport();
  assert.equal(env.downloads.length, 1);
  assert.match(env.downloads[0].filename, /^Synthetic_branched_chat_\d{4}-\d{2}-\d{2}\.zip$/);
  assert.equal(env.blobs.length, 1);
  assert.equal(env.blobs[0].type, 'application/zip');
  const entries = parseZip(blobBytes(env.blobs[0]), env.api);
  const names = entries.map((e) => e.name);
  assert.match(names[0], /^Synthetic_branched_chat_\d{4}-\d{2}-\d{2}\.md$/);
  assert.deepEqual(names.slice(1), ['attachments/001_notes.md', 'manifest.json']);
  assert.match(entries[0].text, /^# Synthetic branched chat/);
  assert.equal(entries[1].text, '# Notes\n```js\nlet x = 1;\n```');
  const manifest = JSON.parse(entries[2].text);
  assert.equal(manifest.export_file, names[0]);
  assert.equal(manifest.format, 'markdown');
  assert.deepEqual(manifest.attachments.map((a) => [a.file_name, a.status]), // parsed JSON, same realm
    [['notes.md', 'included'], ['diagram.png', 'not downloadable']]);
  // Read-only: no new endpoints, every request is a GET.
  assert.ok(env.methods.length >= 1);
  assert.ok(env.methods.every((m) => m === 'GET'), env.methods.join());
});

test('#24 zipArchive off keeps the plain download; clipboard mode ignores zip', async () => {
  const plain = chatEnv({ format: 'json' });
  await plain.api.startExport();
  assert.match(plain.downloads[0].filename, /\.json$/);
  assert.equal(typeof plain.blobs[0].parts[0], 'string');

  let copied = null;
  const clip = load({
    pathname: '/chat/conv-1', gmStore: { zipArchive: true, copyInsteadOfDownload: true },
    GM_setClipboard: (t) => { copied = t; },
    fetch: async () => jsonRes(200, owned()),
  });
  await clip.api.startExport();
  assert.equal(clip.downloads.length, 0);
  assert.match(copied, /^# Synthetic branched chat/);
});

const PROJECT = '11111111-2222-4333-8444-555555555555';

function projectEnv(gmStore, chatStatus) {
  const list = fixture('project-conversations.json');
  return load({
    pathname: `/project/${PROJECT}`, fakeClock: true, title: 'Synthetic Project - Claude', gmStore,
    fetch: async (url) => {
      if (url.endsWith(`/projects/${PROJECT}/conversations`)) return jsonRes(200, list);
      const m = url.match(/chat_conversations\/([^?]+)\?/);
      if (!m) return jsonRes(404, {});
      const status = chatStatus?.(m[1]);
      if (status) return jsonRes(status, {});
      const entry = list.data.find((c) => c.uuid === m[1]);
      return jsonRes(200, {
        uuid: m[1], name: entry.name, current_leaf_message_uuid: 'm1',
        chat_messages: [{
          uuid: 'm1', parent_message_uuid: null, sender: 'human', index: 0,
          content: [{ type: 'text', text: `Q ${entry.name}` }],
          attachments: [{ file_name: 'data.csv', extracted_content: 'a,b\n1,2' }],
          files_v2: [{ file_name: 'photo.jpg' }],
        }],
      });
    },
  });
}

test('#24 project export with projectZip downloads exactly one zip', async () => {
  const env = projectEnv({ projectZip: true, format: 'markdown' },
    (id) => (id.startsWith('bbbbbbbb') ? 403 : 0));
  const manifest = await env.api.startProjectExport();
  assert.equal(env.downloads.length, 1, 'one download, no per-chat prompts');
  assert.match(env.downloads[0].filename, /^Synthetic_Project_\d{4}-\d{2}-\d{2}\.zip$/);
  const entries = parseZip(blobBytes(env.blobs[0]), env.api);
  const names = entries.map((e) => e.name);
  assert.equal(names.at(-1), 'manifest.json');
  const zipped = JSON.parse(entries.at(-1).text);
  assert.equal(zipped.archive, 'zip');
  assert.deepEqual(zipped, JSON.parse(JSON.stringify(manifest)));
  const ok = zipped.chats.filter((c) => c.status === 'ok');
  assert.ok(ok.length >= 1);
  assert.ok(zipped.chats.some((c) => c.status === 'failed'));
  for (const chat of ok) {
    assert.ok(names.includes(chat.filename), chat.filename);
    assert.match(chat.filename, /_[0-9a-f]{8}\.md$/);
    const inc = chat.attachments.find((a) => a.status === 'included');
    assert.ok(names.includes(inc.path));
    assert.ok(inc.path.startsWith(chat.filename.replace(/\.md$/, '_attachments/')));
    assert.equal(chat.attachments.find((a) => a.file_name === 'photo.jpg').status, 'not downloadable');
  }
  assert.equal(new Set(names).size, names.length, 'unique entry names');
});

test('#24 project export without projectZip still downloads per-chat files', async () => {
  const env = projectEnv({ format: 'markdown' });
  await env.api.startProjectExport();
  assert.ok(env.downloads.length > 1);
  assert.ok(env.downloads.every((d) => !d.filename.endsWith('.zip')));
});

// Records the length of every Uint8Array the userscript allocates.
function spyUint8(env) {
  const sizes = [];
  const Base = env.ctx.Uint8Array;
  env.ctx.Uint8Array = class extends Base {
    constructor(...args) { super(...args); sizes.push(this.length); }
  };
  return sizes;
}

test('project ZIP is handed to the Blob as parts, never copied into one archive-sized buffer', async () => {
  const env = projectEnv({ projectZip: true, format: 'markdown' });
  const sizes = spyUint8(env);
  await env.api.startProjectExport();
  assert.equal(env.blobs.length, 1);
  assert.equal(env.blobs[0].type, 'application/zip');
  const total = blobBytes(env.blobs[0]).length;
  assert.ok(env.blobs[0].parts.length > 1);
  assert.ok(sizes.length > 0, 'spy saw the writer allocate headers');
  const biggest = Math.max(...sizes);
  assert.ok(biggest < total / 2, `largest allocation ${biggest} of a ${total}-byte archive`);
});

test('single-chat ZIP is handed to the Blob as parts too', async () => {
  const env = chatEnv({ zipArchive: true, format: 'markdown' });
  const sizes = spyUint8(env);
  await env.api.startExport();
  const total = blobBytes(env.blobs[0]).length;
  assert.ok(Math.max(...sizes) < total / 2);
});

test('project ZIP stops fetching once the archive size limit is reached', async () => {
  const full = projectEnv({ projectZip: true, format: 'markdown' });
  const all = await full.api.startProjectExport();
  assert.equal(all.chats.length, 3);
  assert.ok(all.chats.every((c) => c.status === 'ok'));
  const entries = parseZip(blobBytes(full.blobs[0]));
  const size = (name) => entries.find((e) => e.name === name).data.length;
  const first = all.chats[0];
  const firstBytes = size(first.filename) + size(first.attachments.find((a) => a.status === 'included').path);
  const fetched = (env) => env.fetchCalls.filter((u) => /chat_conversations\//.test(u)).length;

  // Chat 1 fills the archive exactly, so chats 2 and 3 are never fetched.
  const env = projectEnv({ projectZip: true, format: 'markdown' });
  const manifest = await env.api.startProjectExport(null, null, { zipBudget: firstBytes });
  assert.equal(fetched(env), 1, env.fetchCalls.join('\n'));
  assert.deepEqual(manifest.chats.map((c) => c.status), ['ok', 'skipped', 'skipped']);
  for (const c of manifest.chats.slice(1)) assert.equal(c.reason, 'Archive size limit reached.');
  assert.equal(manifest.exported, 1);
  assert.equal(manifest.failed, 0);
  assert.equal(manifest.cancelled, false);
  assert.equal(manifest.archive_full, true);
  const names = parseZip(blobBytes(env.blobs[0])).map((e) => e.name);
  assert.deepEqual(names, [first.filename, first.attachments.find((a) => a.status === 'included').path, 'manifest.json']);
  assert.match(env.notifications.at(-1).text ?? String(env.notifications.at(-1)), /size limit/);
});

test('project ZIP with almost no space left stops fetching', async () => {
  const full = projectEnv({ projectZip: true, format: 'markdown' });
  const all = await full.api.startProjectExport();
  const entries = parseZip(blobBytes(full.blobs[0]));
  const size = (name) => entries.find((e) => e.name === name).data.length;
  const first = all.chats[0];
  const firstBytes = size(first.filename) + size(first.attachments.find((a) => a.status === 'included').path);
  const fetched = (env) => env.fetchCalls.filter((u) => /chat_conversations\//.test(u)).length;

  // One byte is left after chat 1: the archive is as good as full, so chats
  // 2 and 3 are not fetched (cut70 item 2).
  const env = projectEnv({ projectZip: true, format: 'markdown' });
  const manifest = await env.api.startProjectExport(null, null, { zipBudget: firstBytes + 1 });
  assert.equal(fetched(env), 1, env.fetchCalls.join('\n'));
  assert.deepEqual(manifest.chats.map((c) => c.status), ['ok', 'skipped', 'skipped']);
  for (const c of manifest.chats.slice(1)) assert.equal(c.reason, 'Archive size limit reached.');
  assert.equal(manifest.exported, 1);
  assert.equal(manifest.cancelled, false);
  assert.equal(manifest.archive_full, true);
});

// ---------- cut70 items 2 and 6: an almost-full archive and the file limit ----------

// Three project chats; chat k's question is `pad[k]` characters long.
function sizedEnv(pad) {
  const list = fixture('project-conversations.json');
  return load({
    pathname: `/project/${PROJECT}`, fakeClock: true, title: 'Synthetic Project - Claude',
    gmStore: { projectZip: true, format: 'markdown' },
    fetch: async (url) => {
      if (url.endsWith(`/projects/${PROJECT}/conversations`)) return jsonRes(200, list);
      const m = url.match(/chat_conversations\/([^?]+)\?/);
      if (!m) return jsonRes(404, {});
      const k = list.data.findIndex((c) => c.uuid === m[1]);
      return jsonRes(200, {
        uuid: m[1], name: list.data[k].name, current_leaf_message_uuid: 'm1',
        chat_messages: [{
          uuid: 'm1', parent_message_uuid: null, sender: 'human', index: 0,
          content: [{ type: 'text', text: `Q ${'x'.repeat(pad[k])}` }],
          attachments: [{ file_name: 'data.csv', extracted_content: 'a,b\n1,2' }],
        }],
      });
    },
  });
}
const statusEl = (env) => env.created.findLast((n) => n.id === 'tyhallcsu-claude-exporter-status');
const chatFetches = (env) => env.fetchCalls.filter((u) => /chat_conversations\//.test(u)).length;

test('cut70 an oversized chat early in a project ZIP does not end the batch', async () => {
  const probe = sizedEnv([0, 0, 0]);
  const all = await probe.api.startProjectExport();
  const entries = parseZip(blobBytes(probe.blobs[0]));
  const used = entries.filter((e) => e.name !== 'manifest.json').reduce((n, e) => n + e.data.length, 0);
  // Room for three small chats, but chat 1 is padded well past it.
  const env = sizedEnv([used * 4, 0, 0]);
  const manifest = await env.api.startProjectExport(null, null, { zipBudget: used });
  assert.equal(chatFetches(env), 3);
  assert.deepEqual(manifest.chats.map((c) => c.status), ['skipped', 'ok', 'ok']);
  assert.equal(manifest.chats[0].reason, 'Archive size limit reached.');
  assert.equal(manifest.exported, 2);
  assert.equal(manifest.archive_full, true);
  assert.equal(all.exported, 3);
});

test('cut70 the ZIP file limit is watched during the batch: the ZIP and manifest still download', async () => {
  // Each chat is 2 entries (the chat and data.csv) and the manifest is 1.
  // A limit of 5 fits chats 1 and 2 and the manifest; chat 3 is not fetched.
  const env = sizedEnv([0, 0, 0]);
  const manifest = await env.api.startProjectExport(null, null, { zipEntryLimit: 5 });
  assert.equal(chatFetches(env), 2);
  assert.equal(env.blobs.length, 1);
  assert.equal(env.blobs[0].type, 'application/zip');
  const names = parseZip(blobBytes(env.blobs[0])).map((e) => e.name);
  assert.equal(names.length, 5);
  assert.equal(names.at(-1), 'manifest.json');
  assert.deepEqual(manifest.chats.map((c) => c.status), ['ok', 'ok', 'skipped']);
  assert.equal(manifest.chats[2].reason, 'Archive file limit reached.');
  assert.equal(manifest.archive_full, true);
  assert.equal(manifest.cancelled, false);
  assert.equal(statusEl(env).getAttribute('data-state'), 'error');
  assert.match(statusEl(env).children[0].textContent, /the archive file limit was reached/);

  // A limit of 4: chat 2 would need entries 3 and 4 plus the manifest, so it
  // is left out and the batch stops there.
  const tight = sizedEnv([0, 0, 0]);
  const m2 = await tight.api.startProjectExport(null, null, { zipEntryLimit: 4 });
  assert.equal(chatFetches(tight), 2);
  assert.deepEqual(m2.chats.map((c) => c.status), ['ok', 'skipped', 'skipped']);
  for (const c of m2.chats.slice(1)) assert.equal(c.reason, 'Archive file limit reached.');
  assert.deepEqual(parseZip(blobBytes(tight.blobs[0])).map((e) => e.name).length, 3);
});

// ---------- review: a ZIP that holds every chat is not reported as full ----------

test('review a project ZIP that fits every chat with a few bytes to spare ends in success', async () => {
  const probe = sizedEnv([0, 0, 0]);
  await probe.api.startProjectExport();
  const used = parseZip(blobBytes(probe.blobs[0])).filter((e) => e.name !== 'manifest.json')
    .reduce((n, e) => n + e.data.length, 0);
  const env = sizedEnv([0, 0, 0]);
  const manifest = await env.api.startProjectExport(null, null, { zipBudget: used + 10 });
  assert.deepEqual(manifest.chats.map((c) => c.status), ['ok', 'ok', 'ok']);
  assert.equal(manifest.exported, 3);
  assert.equal('archive_full' in manifest, false, 'nothing was left out');
  assert.equal(statusEl(env).getAttribute('data-state'), 'success');
  assert.doesNotMatch(statusEl(env).children[0].textContent, /limit was reached/);
});

test('review a project ZIP whose last chat takes the last file slot ends in success', async () => {
  // 3 chats x 2 entries + manifest = 7 entries: exactly the limit.
  const env = sizedEnv([0, 0, 0]);
  const manifest = await env.api.startProjectExport(null, null, { zipEntryLimit: 7 });
  assert.equal(parseZip(blobBytes(env.blobs[0])).length, 7);
  assert.deepEqual(manifest.chats.map((c) => c.status), ['ok', 'ok', 'ok']);
  assert.equal('archive_full' in manifest, false, 'nothing was left out');
  assert.equal(statusEl(env).getAttribute('data-state'), 'success');
  assert.doesNotMatch(statusEl(env).children[0].textContent, /limit was reached/);
});

test('review a picked-chats ZIP whose last chat fills the archive ends in success', async () => {
  const list = fixture('project-conversations.json');
  const picked = { chats: list.data.slice(0, 3).map((c) => ({ id: c.uuid, name: c.name })), label: 'Picked' };
  const probe = sizedEnv([0, 0, 0]);
  await probe.api.startProjectExport(null, picked);
  const used = parseZip(blobBytes(probe.blobs[0])).filter((e) => e.name !== 'manifest.json')
    .reduce((n, e) => n + e.data.length, 0);
  for (const opts of [{ zipBudget: used + 10 }, { zipEntryLimit: 7 }]) {
    const env = sizedEnv([0, 0, 0]);
    const manifest = await env.api.startProjectExport(null, picked, opts);
    assert.deepEqual(manifest.chats.map((c) => c.status), ['ok', 'ok', 'ok']);
    assert.equal('archive_full' in manifest, false, 'nothing was left out');
    assert.equal(statusEl(env).getAttribute('data-state'), 'success');
  }
});

test('review a ZIP that left out an oversized chat is still full when the last chat fits', async () => {
  const probe = sizedEnv([0, 0, 0]);
  await probe.api.startProjectExport();
  const used = parseZip(blobBytes(probe.blobs[0])).filter((e) => e.name !== 'manifest.json')
    .reduce((n, e) => n + e.data.length, 0);
  const env = sizedEnv([used * 4, 0, 0]);
  const manifest = await env.api.startProjectExport(null, null, { zipBudget: used + 10 });
  assert.deepEqual(manifest.chats.map((c) => c.status), ['skipped', 'ok', 'ok']);
  assert.equal(manifest.archive_full, true);
  assert.equal(statusEl(env).getAttribute('data-state'), 'error');
});

// ---------- a run of chats skipped for size ends the batch ----------

// Picked chats c0..cN; chat k's question is `pad[k]` characters long.
function streakEnv(pad) {
  const chats = pad.map((_, k) => ({ id: `c${k}`, name: `Chat ${k}` }));
  const env = load({
    pathname: '/recents', fakeClock: true, gmStore: { projectZip: true, format: 'markdown' },
    fetch: async (url) => {
      const m = url.match(/chat_conversations\/c(\d+)\?/);
      if (!m) return jsonRes(404, {});
      const k = Number(m[1]);
      return jsonRes(200, {
        uuid: `c${k}`, name: `Chat ${k}`, current_leaf_message_uuid: 'm1',
        chat_messages: [{ uuid: 'm1', parent_message_uuid: null, sender: 'human', index: 0,
          content: [{ type: 'text', text: `Q ${'x'.repeat(pad[k])}` }] }],
      });
    },
  });
  return { env, picked: { chats, label: 'Picked' } };
}

async function streakBudget() {
  const probe = streakEnv([0, 2000]);
  await probe.env.api.startProjectExport(null, probe.picked);
  return parseZip(blobBytes(probe.env.blobs[0])).filter((e) => e.name !== 'manifest.json')
    .reduce((n, e) => n + e.data.length, 0) + 1500;
}

test('a ZIP stops after 10 chats in a row are skipped for size, even with a tiny chat in it', async () => {
  const budget = await streakBudget();
  const { env, picked } = streakEnv([0, 2000, ...Array(20).fill(5000)]);
  const manifest = await env.api.startProjectExport(null, picked, { zipBudget: budget });
  assert.equal(chatFetches(env), 12, env.fetchCalls.join('\n'));
  assert.deepEqual(manifest.chats.map((c) => c.status), ['ok', 'ok', ...Array(20).fill('skipped')]);
  for (const c of manifest.chats.slice(2)) assert.equal(c.reason, 'Archive size limit reached.');
  assert.equal(manifest.archive_full, true);
  assert.equal(manifest.cancelled, false);
  assert.equal(statusEl(env).getAttribute('data-state'), 'error');
});

test('a chat that fits inside a run of skips is added and starts the count again', async () => {
  const budget = await streakBudget();
  const pad = [0, 2000, ...Array(5).fill(5000), 0, ...Array(14).fill(5000)];
  const { env, picked } = streakEnv(pad);
  const manifest = await env.api.startProjectExport(null, picked, { zipBudget: budget });
  // 2 + 5 skipped + the small chat + 10 more skipped, then the batch stops.
  assert.equal(chatFetches(env), 18, env.fetchCalls.join('\n'));
  assert.equal(manifest.chats[7].status, 'ok');
  assert.equal(manifest.exported, 3);
  assert.ok(manifest.chats.slice(8).every((c) => c.status === 'skipped'));
  assert.equal(manifest.archive_full, true);
});

test('nine skips in a row do not stop the batch', async () => {
  const budget = await streakBudget();
  const { env, picked } = streakEnv([0, 2000, ...Array(9).fill(5000), 0]);
  const manifest = await env.api.startProjectExport(null, picked, { zipBudget: budget });
  assert.equal(chatFetches(env), 12);
  assert.equal(manifest.chats.at(-1).status, 'ok');
});

// ---------- attachments left out for lack of space ----------

test('a batch ZIP that leaves out an attachment for space is full and names the count', async () => {
  const probe = sizedEnv([0, 0, 0]);
  await probe.api.startProjectExport();
  const used = parseZip(blobBytes(probe.blobs[0])).filter((e) => e.name !== 'manifest.json')
    .reduce((n, e) => n + e.data.length, 0);
  // One byte short: chat 3 fits, its 7-byte data.csv does not.
  const env = sizedEnv([0, 0, 0]);
  const manifest = await env.api.startProjectExport(null, null, { zipBudget: used - 1 });
  assert.deepEqual(manifest.chats.map((c) => c.status), ['ok', 'ok', 'ok']);
  assert.equal(manifest.chats[2].attachments[0].status, 'skipped');
  assert.equal(manifest.chats[2].attachments[0].reason, 'Archive size limit reached.');
  assert.equal(manifest.archive_full, true);
  const zipped = JSON.parse(parseZip(blobBytes(env.blobs[0])).at(-1).text);
  assert.equal(zipped.archive_full, true);
  assert.equal(statusEl(env).getAttribute('data-state'), 'error');
  const summary = statusEl(env).children[0].textContent;
  assert.match(summary, /1 attachment left out for the archive size limit/);
  assert.doesNotMatch(summary, /limit was reached/, 'every chat is in the ZIP');
});

test('attachments with no contents do not make a batch ZIP full', async () => {
  // projectEnv chats carry photo.jpg, which the API gives no contents for.
  const env = projectEnv({ projectZip: true, format: 'markdown' });
  const manifest = await env.api.startProjectExport();
  assert.ok(manifest.chats.every((c) => c.attachments.some((a) => a.status === 'not downloadable')));
  assert.equal('archive_full' in manifest, false);
  assert.equal(statusEl(env).getAttribute('data-state'), 'success');
});

test('a single-chat ZIP that leaves out an attachment for space ends in a warning with the count', async () => {
  const probe = chatEnv({ zipArchive: true, format: 'markdown' });
  await probe.api.startExport();
  const exportBytes = parseZip(blobBytes(probe.blobs[0]))[0].data.length;
  assert.equal(statusEl(probe).getAttribute('data-state'), 'success');

  const env = chatEnv({ zipArchive: true, format: 'markdown' });
  await env.api.startExport(undefined, null, { zipBudget: exportBytes + 1 });
  const entries = parseZip(blobBytes(env.blobs[0]));
  assert.deepEqual(entries.map((e) => e.name).slice(1), ['manifest.json']);
  const manifest = JSON.parse(entries[1].text);
  assert.equal(manifest.archive_full, true);
  assert.equal(manifest.attachments[0].status, 'skipped');
  assert.equal(statusEl(env).getAttribute('data-state'), 'warning');
  assert.match(statusEl(env).textContent, /\(1 attachment left out for the archive size limit\)$/);
  assert.match(env.notifications.at(-1).text ?? String(env.notifications.at(-1)), /1 attachment left out/);
});
