'use strict';

// Audit 2026-12-24 items 4, 5, 6 and 10: Markdown/HTML renderers.
// Synthetic input only.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/harness');

const B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const html = (api, content, extra = {}) =>
  api.buildHtml([{ sender: 'assistant', content, ...extra }], { title: 't', url: null });
const body = (page) => page.match(/<div class="body">([\s\S]*?)<\/div>\n<\/section>/)[1];

// ---------- item 6: one-pass fence tokenizer ----------

// The pre-fix regex tokenizer, kept as the reference for byte-identical output.
function referenceMarkdownToHtml(md, escapeHtml) {
  const blocks = [];
  const tokenized = String(md).replace(/\u0000/g, '')
    .replace(/(^|\n)(`{3,})([^\n`]*)\n([\s\S]*?)\n\2(?=\n|$)/g, (_, lead, _f, lang, code) => {
      blocks.push(`<pre class="code" data-lang="${escapeHtml(lang.trim())}"><code>${escapeHtml(code)}</code></pre>`);
      return `${lead}\n\n\u0000CODE${blocks.length - 1}\u0000\n\n`;
    });
  return tokenized.split(/\n{2,}/).filter((b) => b.trim()).map((b) => {
    const m = b.trim().match(/^\u0000CODE(\d+)\u0000$/);
    return m ? blocks[Number(m[1])] : `<p>${escapeHtml(b).replace(/\n/g, '<br>')}</p>`;
  }).join('\n');
}
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

test('item 6: 20000 unclosed fence openers render in linear time', () => {
  const { api } = load();
  const md = '```js\nfoo\n'.repeat(20000);
  // Best of three, so a busy test runner doesn't fail a linear implementation;
  // the old regex took seconds here.
  let out;
  let ms = Infinity;
  for (let k = 0; k < 3 && ms >= 200; k++) {
    const t0 = process.hrtime.bigint();
    out = api.markdownToHtml(md);
    ms = Math.min(ms, Number(process.hrtime.bigint() - t0) / 1e6);
  }
  assert.ok(ms < 200, `took ${ms.toFixed(0)} ms`);
  assert.ok(!out.includes('<pre'));
  assert.ok(out.startsWith('<p>```js<br>foo<br>```js<br>'));
});

test('item 6: tokenizer output matches the old regex on fence edge cases', () => {
  const { api } = load();
  const cases = [
    '', 'plain', '\nlead', '```\n```', '```\n\n```', '```\n```\nx\n```', '```js\na\n```',
    '````\na\n```\nb\n````', '```\na\n````', '``` py \nx\n```\ny\n```\nz\n```',
    '```a`b\nx\n```', '```\nx\n```\n```\ny\n```', 'a\n```\nx\n```b\n```', '```\r\nx\n```\r',
    'p1\n\n\n```\n\nx\n\n```\n\np2', '\u0000CODE0\u0000\n```\nq\n```', '```\nunclosed\nmore',
    '  ```\nindented\n```', '```\nx\n```\n', '\n\n```\nx\n```\n\n',
  ];
  for (const md of cases) assert.equal(api.markdownToHtml(md), referenceMarkdownToHtml(md, esc), JSON.stringify(md));
});

test('item 6: tokenizer output matches the old regex on random fence soup', () => {
  const { api } = load();
  const pieces = ['```', '````', '```js', '``` x', 'text', '', '`', 'a`b', '<b>&', '\u0000', ' ```'];
  let seed = 7;
  const rand = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let i = 0; i < 2000; i++) {
    const lines = Array.from({ length: 1 + rand(12) }, () => pieces[rand(pieces.length)]);
    const md = lines.join('\n');
    assert.equal(api.markdownToHtml(md), referenceMarkdownToHtml(md, esc), JSON.stringify(md));
  }
});

// ---------- item 4: base64 in tool results ----------

const IMAGE_RESULT = {
  type: 'tool_result',
  content: [
    { type: 'text', text: 'screenshot taken' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: B64 } },
    { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: B64 } },
  ],
};

test('item 4: base64 items in a tool result become placeholders in Markdown', () => {
  const { api } = load();
  const md = api.renderMessageToMarkdown({ content: [IMAGE_RESULT] });
  assert.ok(!md.includes(B64), md);
  assert.ok(!md.includes('"data"'), md);
  assert.match(md, /screenshot taken\n\[image\]\n\[document data omitted\]/);
});

test('item 4: base64 items in a tool result become placeholders in HTML', () => {
  const { api } = load();
  const page = html(api, [IMAGE_RESULT]);
  assert.ok(!page.includes(B64));
  assert.match(page, /screenshot taken\n\[image\]/);
});

test('item 4: an image item without base64 data is still a placeholder; JSON keeps the raw data', async () => {
  const { api } = load();
  const md = api.renderMessageToMarkdown({ content: [{ type: 'tool_result', content: [{ type: 'image', file_uuid: 'f1' }] }] });
  assert.equal(md, '**← tool_result**\n\n```\n[image]\n```');
  const doc = api.buildJson([{ sender: 'assistant', content: [IMAGE_RESULT] }], { title: 't' });
  assert.ok(JSON.stringify(doc).includes(B64));
});

// ---------- item 10: names cannot break the Markdown ----------

test('item 10: tool names with backticks get a longer code span', () => {
  const { api } = load();
  const md = (name) => api.renderMessageToMarkdown({ content: [{ type: 'tool_use', name, input: {} }] }).split('\n')[0];
  assert.equal(md('calc'), '**→ tool_use: `calc`**');
  assert.equal(md(undefined), '**→ tool_use: `tool`**');
  assert.equal(md('a`b'), '**→ tool_use: ``a`b``**');
  assert.equal(md('``x``'), '**→ tool_use: ``` ``x`` ```**');
  assert.equal(md('`edge'), '**→ tool_use: `` `edge ``**');
  assert.equal(md('two\nlines'), '**→ tool_use: `two lines`**');
});

test('item 10: attachment names have Markdown punctuation escaped', () => {
  const { api } = load();
  const md = api.renderMessageToMarkdown({
    content: [],
    attachments: [{ file_name: 'notes*v2*.md' }, { file_name: '_a_ [b](c) `d` ~e~ \\f.txt', extracted_content: 'x' }],
  });
  assert.match(md, /^\*\*📎 attachment: notes\\\*v2\\\*\.md\*\*$/m);
  assert.match(md, /^\*\*📎 attachment: \\_a\\_ \\\[b\\\]\(c\) \\`d\\` \\~e\\~ \\\\f\.txt\*\*$/m);
  assert.equal(api.renderMessageToMarkdown({ content: [], attachments: [{ file_name: 'notes.md' }] }),
    '**📎 attachment: notes.md**');
});

// ---------- item 5: HTML renders blocks as HTML ----------

const ALL_BLOCKS = [
  { type: 'thinking', thinking: 'Weighing **options**.\nSecond `line`.' },
  { type: 'tool_use', name: 'calc', input: { expr: '1+1' } },
  { type: 'tool_result', content: [{ type: 'text', text: '2' }] },
  { type: 'tool_result', is_error: true, content: 'boom' },
  { type: 'image' },
  { type: 'text', text: 'Answer: 2' },
];
const ALL_ATTS = { attachments: [{ file_name: 'notes.md', extracted_content: '# Notes' }], files_v2: [{ file_name: 'pic.png' }] };

test('item 5: golden HTML for a message with every block type', () => {
  const { api } = load();
  assert.equal(body(html(api, ALL_BLOCKS, ALL_ATTS)), [
    '<blockquote class="thinking"><p class="label">Thinking</p>\n<p>Weighing **options**.<br>Second `line`.</p></blockquote>',
    '<details class="tool"><summary>Tool use: <code>calc</code></summary>\n<pre class="code" data-lang="json"><code>{\n  &quot;expr&quot;: &quot;1+1&quot;\n}</code></pre></details>',
    '<details class="tool"><summary>Tool result</summary>\n<pre class="code" data-lang=""><code>2</code></pre></details>',
    '<details class="tool error"><summary>Tool result (error)</summary>\n<pre class="code" data-lang=""><code>boom</code></pre></details>',
    '<p class="placeholder">[image]</p>',
    '<p>Answer: 2</p>',
    '<details class="attachment"><summary>📎 Attachment: <code>notes.md</code></summary>\n<pre class="code" data-lang=""><code># Notes</code></pre></details>',
    '<p class="attachment">📎 Attachment: <code>pic.png</code></p>',
  ].join('\n'));
});

test('item 5: no exporter Markdown markup leaks into HTML', () => {
  const { api } = load();
  const page = html(api, ALL_BLOCKS.filter((b) => b.type !== 'thinking'), ALL_ATTS);
  assert.ok(!page.includes('**'), page);
  assert.ok(!page.includes('*[image]*'));
  assert.ok(!/&gt; /.test(body(page)));
});

test('item 5: prefs still gate thinking, tools and attachments in HTML', () => {
  const { api } = load({ gmStore: { includeThinking: false, includeToolUse: false, includeAttachments: false } });
  assert.equal(body(html(api, ALL_BLOCKS, ALL_ATTS)), '<p class="placeholder">[image]</p>\n<p>Answer: 2</p>');
});

test('item 5: message text keeps the minimal fence + paragraph rendering', () => {
  const { api } = load();
  const text = 'a **b** <i>\n```js\nx\n```';
  assert.equal(body(html(api, [{ type: 'text', text }])), api.markdownToHtml(text));
});

const HOSTILE = '<script>alert(1)</script><img src=x onerror=alert(2)>"\'&</code></pre></details></summary>';
const HOSTILE_RE = /<script|<img|<\/code><\/pre><\/details><\/summary>/;

const hostileCases = {
  thinking: [{ type: 'thinking', thinking: HOSTILE }],
  'thinking via text': [{ type: 'thinking', text: HOSTILE }],
  'tool_use name': [{ type: 'tool_use', name: HOSTILE, input: {} }],
  'tool_use input': [{ type: 'tool_use', name: 't', input: { [HOSTILE]: HOSTILE } }],
  'tool_result string': [{ type: 'tool_result', content: HOSTILE }],
  'tool_result array': [{ type: 'tool_result', content: [{ type: 'text', text: HOSTILE }, { type: HOSTILE, source: { type: 'base64', data: 'x' } }] }],
  'tool_result is_error': [{ type: 'tool_result', is_error: HOSTILE, content: HOSTILE }],
  image: [{ type: 'image', alt: HOSTILE, source: { type: 'url', url: HOSTILE } }],
  text: [{ type: 'text', text: `${HOSTILE}\n\`\`\`${HOSTILE}\n${HOSTILE}\n\`\`\`` }],
};
for (const [name, content] of Object.entries(hostileCases)) {
  test(`item 5: hostile ${name} stays escaped in HTML`, () => {
    const { api } = load();
    const b = body(html(api, content));
    assert.ok(b.length > 0, name);
    assert.doesNotMatch(b, HOSTILE_RE);
    if (name !== 'image') assert.match(b, /&lt;script&gt;/);
  });
}

test('item 5: hostile attachment names and content stay escaped in HTML', () => {
  const { api } = load();
  const b = body(html(api, [], {
    attachments: [{ file_name: HOSTILE, extracted_content: HOSTILE }],
    files_v2: [{ name: HOSTILE }],
  }));
  assert.doesNotMatch(b, HOSTILE_RE);
  assert.equal(b.match(/&lt;script&gt;/g).length, 3);
});

test('item 5: owned-chat HTML export has no raw Markdown markup', async () => {
  const { load: _l, fixture, jsonRes } = require('./helpers/harness');
  const owned = fixture('owned-branched.json');
  const env = _l({
    pathname: `/chat/${owned.uuid}`,
    fetch: async (url) => (url.endsWith('/usage') ? jsonRes(500, {}) : jsonRes(200, structuredClone(owned))),
  });
  await env.api.startExport('html');
  const page = env.blobs[0].parts.join('');
  assert.ok(!page.includes('**'));
  assert.match(page, /<blockquote class="thinking">/);
  assert.match(page, /<details class="tool error"><summary>Tool result \(error\)<\/summary>/);
  assert.match(page, /blockquote\.thinking \{/);
  assert.doesNotMatch(page, /<script/i);
});

test('html: a message that could not be copied renders as a placeholder, not raw Markdown', () => {
  const { api } = load();
  const html = api.buildHtml([
    { sender: 'assistant', created_at: null, missed: true, content: [{ type: 'text', text: '*[message 2 could not be copied]*' }] },
  ], { title: 'T' });
  assert.ok(html.includes('<p class="placeholder">[message 2 could not be copied]</p>'));
  assert.ok(!html.includes('*['));
});

// ---------- audit 2026-12-24 (cut40) item 6: HTML content policy and missed count ----------

const CSP = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">';

test('cut40 item 6: exported HTML carries a CSP before <title>', () => {
  const { api } = load();
  const page = html(api, [{ type: 'text', text: 'hi' }]);
  assert.ok(page.includes(CSP), page.slice(0, 300));
  assert.ok(page.indexOf(CSP) < page.indexOf('<title>'));
  assert.match(page, /^<!doctype html>\n<html lang="en">\n<meta charset="utf-8">\n<meta http-equiv/);
  // The policy leaves room for the export's own inline <style>, and the page
  // loads nothing else (no scripts, external styles or images).
  assert.match(page, /<style>\n/);
  assert.doesNotMatch(page, /<script|<link|<img|src=/i);
});

test('cut40 item 6: the HTML meta line says how many messages were missed', () => {
  const { api } = load();
  const thread = [{ sender: 'human', content: [{ type: 'text', text: 'q' }] }];
  const one = api.buildHtml(thread, { title: 't', missed: 1 });
  assert.match(one, /<div class="meta">[^\n]* · 1 message could not be copied[^\n]*<\/div>/);
  const two = api.buildHtml(thread, { title: 't', missed: 2 });
  assert.match(two, / · 2 messages could not be copied/);
  assert.doesNotMatch(api.buildHtml(thread, { title: 't' }), /could not be copied/);
});

// ---------- unknown content block types (earlier audit #9) ----------

const UNKNOWN = { type: 'document', source: { data: 'SECRET-RAW-DATA' }, text: 'SECRET-RAW-TEXT' };

test('unknown block types show a short placeholder in Markdown, never their data', () => {
  const { api } = load();
  const md = api.renderMessageToMarkdown({ content: [{ type: 'text', text: 'before' }, UNKNOWN, { type: 'text', text: 'after' }] });
  assert.equal(md, 'before\n\n*[unsupported content: document]*\n\nafter');
  assert.doesNotMatch(md, /SECRET/);
});

test('unknown block types show a short placeholder in HTML, never their data', () => {
  const { api } = load();
  const b = body(html(api, [UNKNOWN]));
  assert.equal(b, '<p class="placeholder">[unsupported content: document]</p>');
});

test('unknown block type names are cut down to safe characters', () => {
  const { api } = load();
  const hostile = { type: '<script>x</script>*_`[a](b)', data: 'SECRET' };
  const md = api.renderMessageToMarkdown({ content: [hostile] });
  assert.equal(md, '*[unsupported content: scriptxscript\\_ab]*');
  assert.equal(body(html(api, [hostile])), '<p class="placeholder">[unsupported content: scriptxscript_ab]</p>');
  assert.equal(api.renderMessageToMarkdown({ content: [{ data: 'SECRET' }] }), '*[unsupported content: unknown]*');
  assert.equal(api.renderMessageToMarkdown({ content: [{ type: 'server_tool_use' }] }),
    '*[unsupported content: server\\_tool\\_use]*');
});

test('known block types hidden by prefs or empty are not reported as unsupported', () => {
  const { api } = load({ gmStore: { includeThinking: false, includeToolUse: false } });
  const md = api.renderMessageToMarkdown({ content: [
    { type: 'thinking', thinking: 't' }, { type: 'tool_use', name: 'x', input: {} },
    { type: 'tool_result', content: 'r' }, { type: 'text', text: '' }, null, { type: 'text', text: 'ok' },
  ] });
  assert.equal(md, 'ok');
});

test('a message with only an unknown block exports the placeholder, not *[empty]*', () => {
  const { api } = load();
  const md = api.buildMarkdown([{ sender: 'assistant', content: [UNKNOWN] }], { title: 't' });
  assert.ok(md.includes('## Claude\n\n*[unsupported content: document]*\n'));
  assert.doesNotMatch(md, /SECRET|\*\[empty\]\*/);
});

// ---------- audit 3 (cut55) item 2: multi-line tool inputs (artifacts) ----------
// The live artifact input shape is unconfirmed; these are synthetic inputs.

const CODE = 'import React from "react";\n\nexport default function App() {\n  return <p>```hi```</p>;\n}';
const ARTIFACT = {
  type: 'tool_use', name: 'artifacts',
  input: { command: 'create', type: 'application/vnd.ant.react', title: 'App', content: CODE },
};

test('cut55 item 2: artifact code renders as a real multi-line fence in Markdown', () => {
  const { api } = load();
  const md = api.renderMessageToMarkdown({ content: [ARTIFACT] });
  assert.equal(md, [
    '**→ tool_use: `artifacts`**',
    '',
    '```json\n{\n  "command": "create",\n  "type": "application/vnd.ant.react",\n  "title": "App"\n}\n```',
    '',
    '`content`:',
    '',
    `\`\`\`\`jsx\n${CODE}\n\`\`\`\``,
  ].join('\n'));
});

test('cut55 item 2: artifact code renders as a <pre> with real newlines in HTML', () => {
  const { api } = load();
  const b = body(html(api, [ARTIFACT]));
  assert.ok(b.includes('<pre class="code" data-lang="jsx"><code>import React from &quot;react&quot;;\n\nexport default'), b);
  assert.ok(b.includes('<p class="label"><code>content</code></p>'));
  assert.ok(b.includes('&quot;title&quot;: &quot;App&quot;\n}</code></pre>'));
  assert.doesNotMatch(b, /\\n/);
});

test('cut55 item 2: language comes from language, type or the path extension; unsafe chars dropped', () => {
  const { api } = load();
  const md = (input) => api.renderMessageToMarkdown({ content: [{ type: 'tool_use', name: 't', input }] });
  assert.match(md({ language: 'python', content: 'a\nb' }), /```python\na\nb\n```$/);
  assert.match(md({ path: '/x/main.rs', file_text: 'a\nb' }), /`file_text`:\n\n```rs\na\nb\n```$/);
  assert.match(md({ type: 'text/markdown', content: 'a\nb' }), /```markdown\na\nb\n```$/);
  assert.match(md({ language: 'py <x>`', content: 'a\nb' }), /```pyx\na\nb\n```$/);
  assert.match(md({ language: 7, type: null, content: 'a\nb' }), /\n```\na\nb\n```$/);
  // Every string field with a newline is pulled out; when nothing is left, no JSON block.
  assert.equal(md({ old_str: 'a\nb', new_str: 'c\nd' }),
    '**→ tool_use: `t`**\n\n`old_str`:\n\n```\na\nb\n```\n\n`new_str`:\n\n```\nc\nd\n```');
});

test('cut55 item 2: single-line and non-object inputs render as before', () => {
  const { api } = load();
  const md = (input) => api.renderMessageToMarkdown({ content: [{ type: 'tool_use', name: 'calculator', input }] });
  assert.equal(md({ expr: '1+1' }), '**→ tool_use: `calculator`**\n\n```json\n{\n  "expr": "1+1"\n}\n```');
  assert.equal(md(['a\nb']), '**→ tool_use: `calculator`**\n\n```json\n[\n  "a\\nb"\n]\n```');
  assert.equal(md('a\nb'), '**→ tool_use: `calculator`**\n\n```json\n"a\\nb"\n```');
  assert.equal(md({ nested: { s: 'a\nb' } }), '**→ tool_use: `calculator`**\n\n```json\n{\n  "nested": {\n    "s": "a\\nb"\n  }\n}\n```');
  assert.equal(md(null), '**→ tool_use: `calculator`**\n\n```json\n\n```');
});

test('cut55 item 2: hostile artifact code and keys stay escaped in HTML', () => {
  const { api } = load();
  const b = body(html(api, [{ type: 'tool_use', name: 'artifacts',
    input: { '<b>k</b>': '<script>alert(1)</script>\n</pre>', language: '"><script>' } }]));
  assert.doesNotMatch(b, /<script|<b>|<\/pre>\n<\/code>/);
  assert.ok(b.includes('<code>&lt;b&gt;k&lt;/b&gt;</code>'));
  assert.ok(b.includes('data-lang="script"'));
});

test('cut55 item 2: the tool toggle still hides artifacts', () => {
  const { api } = load({ gmStore: { includeToolUse: false } });
  assert.equal(api.renderMessageToMarkdown({ content: [ARTIFACT, { type: 'text', text: 'ok' }] }), 'ok');
  assert.doesNotMatch(body(html(api, [ARTIFACT, { type: 'text', text: 'ok' }])), /import React/);
});

// ---------- audit 3 (cut55) item 3: citation and search-result sources ----------
// The live citation and search-result shapes are unconfirmed; these are synthetic inputs.

const CITED = { type: 'text', text: 'X is true.', citations: [{ url: 'https://ex.org/a', title: 'A' }] };
const SEARCH = { type: 'tool_result', content: [{ type: 'knowledge', title: 'A', url: 'https://ex.org/a', text: 'snippet' }] };

test('cut55 item 3: text-block citations are listed as sources in Markdown', () => {
  const { api } = load();
  const md = api.renderMessageToMarkdown({ content: [CITED] });
  assert.equal(md, 'X is true.\n\n**Sources**\n\n1. [A](<https://ex.org/a>)');
});

test('cut55 item 3: text-block citations are listed as linked sources in HTML', () => {
  const { api } = load();
  const b = body(html(api, [CITED]));
  assert.equal(b, '<p>X is true.</p>\n<p class="label">Sources</p>\n'
    + '<ol class="sources"><li><a href="https://ex.org/a" rel="noopener noreferrer">A</a></li></ol>');
});

test('cut55 item 3: search-result title and url are kept in tool results', () => {
  const { api } = load();
  const md = api.renderMessageToMarkdown({ content: [SEARCH] });
  assert.equal(md, '**← tool_result**\n\n```\nA — https://ex.org/a\nsnippet\n```');
  const b = body(html(api, [SEARCH]));
  assert.ok(b.includes('<code>A — https://ex.org/a\nsnippet</code>'), b);
  const only = (p) => api.renderMessageToMarkdown({ content: [{ type: 'tool_result', content: [p] }] });
  assert.match(only({ text: 's', url: 'https://ex.org/b' }), /```\nhttps:\/\/ex\.org\/b\ns\n```/);
  assert.match(only({ text: 's', title: 'T', url: 9 }), /```\nT\ns\n```/);
  assert.match(only({ type: 'text', text: 's' }), /```\ns\n```/);
});

test('cut55 item 3: sources are de-duplicated across blocks and tolerate odd shapes', () => {
  const { api } = load();
  const content = [
    { type: 'text', text: 'one', citations: [{ url: 'https://ex.org/a', title: 'A' }, null, 'x', { foo: 1 }] },
    { type: 'text', text: 'two', citations: [{ url: 'https://ex.org/a', title: 'A again' }, { title: 'No URL' },
      { url: 'javascript:alert(1)', title: 'JS' }, { url: 'https://ex.org/b' }] },
    { type: 'text', text: 'three', citations: 'not-an-array' },
    { type: 'text', text: 'four', citations: null },
  ];
  const md = api.renderMessageToMarkdown({ content });
  assert.equal(md, 'one\n\ntwo\n\nthree\n\nfour\n\n**Sources**\n\n'
    + '1. [A](<https://ex.org/a>)\n2. No URL\n3. JS: javascript:alert(1)\n4. [https://ex.org/b](<https://ex.org/b>)');
  const b = body(html(api, content));
  assert.equal((b.match(/<li>/g) ?? []).length, 4);
  assert.ok(b.includes('<li>JS: javascript:alert(1)</li>'));
  assert.ok(b.includes('<li>No URL</li>'));
  assert.doesNotMatch(b, /href="javascript/);
  assert.equal(api.renderMessageToMarkdown({ content: [{ type: 'text', text: 'x', citations: [{}] }] }), 'x');
});

test('cut55 item 3: hostile citation titles and urls stay escaped', () => {
  const { api } = load();
  const c = { type: 'text', text: 'x', citations: [
    { url: 'https://ex.org/"><script>alert(1)</script> )', title: '<img src=x>*[t](u)*\nnext' }] };
  const md = api.renderMessageToMarkdown({ content: [c] });
  assert.equal(md, 'x\n\n**Sources**\n\n1. [<img src=x>\\*\\[t\\](u)\\* next](<https://ex.org/%22%3E%3Cscript%3Ealert(1)%3C/script%3E%20)>)');
  const page = html(api, [c]);
  assert.doesNotMatch(page, /<script|<img/i);
  assert.ok(page.includes('href="https://ex.org/&quot;&gt;&lt;script&gt;'));
  assert.ok(page.includes(CSP));
});

test('cut55 item 3: redacted citation urls are shown as text, not links', async () => {
  const { load: _l, jsonRes } = require('./helpers/harness');
  const chat = {
    uuid: '11111111-1111-4111-8111-111111111111', name: 'c', current_leaf_message_uuid: 'm1',
    chat_messages: [{ uuid: 'm1', parent_message_uuid: '00000000-0000-4000-8000-000000000000', sender: 'assistant',
      created_at: '2030-01-01T00:00:00Z', content: [CITED, SEARCH] }],
  };
  const env = _l({
    pathname: `/chat/${chat.uuid}`, gmStore: { redactUrls: true },
    fetch: async (url) => (url.endsWith('/usage') ? jsonRes(500, {}) : jsonRes(200, structuredClone(chat))),
  });
  await env.api.startExport('html');
  const page = env.blobs[0].parts.join('');
  assert.doesNotMatch(page, /ex\.org/);
  assert.ok(page.includes('<li>A: [redacted]</li>'), page);
  assert.ok(page.includes('A — [redacted]\nsnippet'));
});

// PR #87 review D1 siblings: a de-dup key with "[redacted]" in it no longer
// identifies a source, so those sources are kept apart (both key branches).
const exportRedacted = async (content, gmStore, format) => {
  const { load: _l, jsonRes } = require('./helpers/harness');
  const chat = {
    uuid: '11111111-1111-4111-8111-111111111111', name: 'c', current_leaf_message_uuid: 'm1',
    chat_messages: [{ uuid: 'm1', parent_message_uuid: '00000000-0000-4000-8000-000000000000', sender: 'assistant',
      created_at: '2030-01-01T00:00:00Z', content }],
  };
  const env = _l({
    pathname: `/chat/${chat.uuid}`, gmStore,
    fetch: async (url) => (url.endsWith('/usage') ? jsonRes(500, {}) : jsonRes(200, structuredClone(chat))),
  });
  await env.api.startExport(format);
  return env.blobs[0].parts.join('');
};

test('pr87 D1: url keys that are partly redacted do not merge distinct sources (Markdown)', async () => {
  const md = await exportRedacted([{ type: 'text', text: 'x', citations: [
    { url: 'https://ex.org/a?u=al@x.com', title: 'Alpha' }, { url: 'https://ex.org/a?u=bo@x.com', title: 'Beta' },
    { url: 'https://ex.org/c', title: 'C' }, { url: 'https://ex.org/c', title: 'C again' }] }], { redactEmails: true }, 'md');
  assert.doesNotMatch(md, /al@x|bo@x/);
  assert.ok(md.includes('1. [Alpha](<https://ex.org/a?u=[redacted]>)'), md);
  assert.ok(md.includes('2. [Beta](<https://ex.org/a?u=[redacted]>)'), md);
  assert.ok(md.includes('3. [C](<https://ex.org/c>)'), md);
  assert.doesNotMatch(md, /C again|\n4\. /);
});

test('pr87 D1: title keys (no url) that are redacted do not merge distinct sources', async () => {
  const page = await exportRedacted([{ type: 'text', text: 'x', citations: [
    { title: 'Secret one' }, { title: 'Secret two' }, { title: 'Plain' }, { title: 'Plain' }] }],
  { redactCustom: '/Secret \\w+/' }, 'html');
  assert.doesNotMatch(page, /Secret/);
  assert.equal((page.match(/<li>\[redacted\]<\/li>/g) ?? []).length, 2, page);
  assert.equal((page.match(/<li>Plain<\/li>/g) ?? []).length, 1);
});
