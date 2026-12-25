'use strict';

// Offline harness: loads the userscript into a fresh vm context with stubbed
// browser and GM_* APIs. Nothing here touches the network or real data.

// The Markdown/HTML headings and golden files use local time; pin one zone so
// every machine and CI render the same text (goldens were written in Denver).
process.env.TZ = 'America/Denver';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC_PATH = path.join(__dirname, '..', '..', 'claude-ai-chat-exporter.user.js');
const HOOK = 'setTimeout(init, 600);';
const EXPORTS = [
  'getRouteFromUrl', 'fetchShareData', 'normalizeSnapshot', 'buildActiveThread',
  'renderMessageToMarkdown', 'markdownToHtml', 'buildHtml', 'buildMarkdown', 'buildJson', 'fence',
  'extractViaDomFallback', 'copyToClipboard', 'startExport', 'prefs', 'savePref',
  'sanitizeFilename', 'resolveTitle',
  'createButton', 'togglePanel',
  'parseRange', 'applySelection', 'openSelectDialog', 'buildSelectDialog', 'loadThread',
  'parseRpcMethods', 'rankRpcMethods', 'isReadOnlyRpcMethod', 'discoverRpcMethods', 'fetchChatViaRpc',
  'normalizeRpcConversation', 'normalizeRpcBlock', 'STATE',
  'getProjectIdFromUrl', 'projectChatEntries', 'listProjectChats', 'fetchProjectChat', 'runBatch', 'startProjectExport',
  'crc32', 'buildZip', 'zipEntryName', 'uniqueNamer', 'collectAttachments', 'buildChatZip', 'ZIP_MAX_BYTES',
  'listRecentChats', 'listBatchChats', 'filterChats', 'openBatchDialog', 'buildBatchDialog',
  'redactText', 'redactedFileBase', 'redactValue', 'redactionRules', 'parseCustomRedactions', 'prepareExport', 'filterJson',
  'renderExport', 'openPreviewDialog', 'buildPreviewDialog', 'exportModeText', 'formatBytes', 'JSON_FIELDS',
  'normalizeUsage', 'usageLevel', 'buildBridgePayload', 'bridgeThrottleOk', 'hashOrgId', 'sendUsageToTracker', 'BRIDGE', 'formatReset', 'fetchUsage', 'fetchAllUsage', 'listOrganizations', 'refreshUsage', 'renderUsage', 'USAGE',
];

// Virtual clock: setTimeout callbacks run in due order on the macrotask queue,
// and Date.now() jumps to each callback's due time. Long waits finish at once.
function makeFakeClock(start = Date.parse('2030-01-08T12:00:00Z')) {
  let now = start;
  let seq = 0;
  const queue = [];
  let pumping = false;
  const pump = () => {
    if (pumping) return;
    pumping = true;
    setImmediate(() => {
      pumping = false;
      queue.sort((a, b) => a.at - b.at || a.seq - b.seq);
      const next = queue.shift();
      if (!next) return;
      now = Math.max(now, next.at);
      next.fn();
      if (queue.length) pump();
    });
  };
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...args) { if (args.length) super(...args); else super(now); }
    static now() { return now; }
  }
  return {
    Date: FakeDate,
    now: () => now,
    setTimeout(fn, ms = 0) {
      const t = { at: now + Math.max(0, ms), seq: seq++, fn };
      queue.push(t);
      pump();
      return t;
    },
    clearTimeout(t) {
      const i = queue.indexOf(t);
      if (i >= 0) queue.splice(i, 1);
    },
  };
}

function load(opts = {}) {
  const src = fs.readFileSync(SRC_PATH, 'utf8');
  assert.ok(src.includes(HOOK), 'init hook not found in userscript');
  const patched = src.replace(HOOK, `globalThis.__exporter = { ${EXPORTS.join(', ')} };`);

  const created = [];
  const makeEl = (tag) => {
    const listeners = {};
    const el = {
      tagName: String(tag).toUpperCase(), style: {}, textContent: '', children: [], parent: null, attrs: {},
      listeners,
      appendChild(c) { c.parent = this; this.children.push(c); return c; },
      append(...cs) { cs.forEach((c) => this.appendChild(c)); },
      remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; },
      contains(n) { return n === this || this.children.some((c) => c.contains(n)); },
      replaceChildren(...cs) { this.children.forEach((c) => { c.parent = null; }); this.children = []; this.append(...cs); },
      after(n) { n.remove(); n.parent = this.parent; this.parent.children.splice(this.parent.children.indexOf(this) + 1, 0, n); },
      get nextElementSibling() { return this.parent?.children[this.parent.children.indexOf(this) + 1] ?? null; },
      get parentElement() { return this.parent; },
      closest(sel) { for (let n = this; n; n = n.parent) if (n.tagName === sel.toUpperCase()) return n; return null; },
      setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k] ?? null; },
      click() {}, focus() {},
      addEventListener(type, fn) { (listeners[type] ??= []).push(fn); },
      dispatch(type, evt = {}) { for (const fn of listeners[type] ?? []) fn({ target: this, ...evt }); },
      querySelector: () => null, querySelectorAll: () => [],
    };
    created.push(el);
    return el;
  };
  const walk = (n) => [n, ...n.children.flatMap(walk)];
  const body = makeEl('body');
  created.length = 0;

  const clock = opts.fakeClock ? makeFakeClock() : null;
  const store = new Map(Object.entries(opts.gmStore ?? {}));
  const notifications = [];
  const downloads = [];
  const fetchCalls = [];
  const ctx = {
    console: { log() {}, warn() {}, error() {}, debug() {} },
    // Real timers are unref'd so fire-and-forget UI cleanup (3.5s status
    // removal etc.) cannot hold the test process open after the tests finish.
    // The single-export retry wait (SINGLE_RETRY_MS) is awaited, so it must
    // hold the process: Node 22 otherwise ends the file and cancels its tests.
    setTimeout: clock ? clock.setTimeout : (fn, ms) => {
      const timer = setTimeout(fn, ms);
      return ms === 3000 ? timer : timer.unref();
    },
    clearTimeout: clock ? clock.clearTimeout : clearTimeout,
    Promise, Date: clock ? clock.Date : Date, JSON, Map, Set, Array, Object, String, Number, Math, RegExp, Error,
    Blob: class { constructor(parts, init) { this.parts = parts; this.type = init?.type; } },
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    window: {
      location: { pathname: opts.pathname ?? '/', href: opts.href ?? `https://claude.ai${opts.pathname ?? '/'}` },
      addEventListener() {},
    },
    document: {
      cookie: opts.cookie ?? 'lastActiveOrg=org-1',
      title: opts.title ?? 'Claude',
      body,
      createElement: (tag) => {
        const el = makeEl(tag);
        if (String(tag).toLowerCase() === 'a') {
          el.click = () => { if (el.download) downloads.push({ filename: el.download, href: el.href }); };
        }
        return el;
      },
      getElementById: (id) => walk(body).find((n) => n.id === id) ?? null,
      addEventListener() {}, removeEventListener() {},
      querySelector: opts.querySelector ?? (() => null),
      querySelectorAll: opts.querySelectorAll ?? (() => []),
    },
    crypto: require('node:crypto').webcrypto,
    TextEncoder, Uint8Array,
    navigator: { clipboard: opts.clipboard },
    fetch: async (url, init) => {
      fetchCalls.push(url);
      if (!opts.fetch) throw new Error('fetch not stubbed');
      return opts.fetch(url, init);
    },
    GM_getValue: opts.GM_getValue ?? ((k, d) => (store.has(k) ? store.get(k) : d)),
    GM_setValue: opts.GM_setValue ?? ((k, v) => { store.set(k, v); }),
    GM_notification: (n) => { notifications.push(n); },
    GM_registerMenuCommand() {},
    ...(opts.GM_xmlhttpRequest ? { GM_xmlhttpRequest: opts.GM_xmlhttpRequest } : {}),
    GM_setClipboard: 'GM_setClipboard' in opts ? opts.GM_setClipboard : () => {},
  };
  // Capture Blob payloads handed to URL.createObjectURL for download checks.
  const blobs = [];
  ctx.URL.createObjectURL = (b) => { blobs.push(b); return `blob:${blobs.length}`; };
  vm.createContext(ctx);
  vm.runInContext(patched, ctx, { filename: 'claude-ai-chat-exporter.user.js' });
  return { api: ctx.__exporter, ctx, created, fetchCalls, body, walk, store, notifications, downloads, blobs, clock };
}

const jsonRes = (status, body) => ({
  status, ok: status >= 200 && status < 300, json: async () => body,
});

const fixture = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', name), 'utf8'));

module.exports = { load, jsonRes, fixture, makeFakeClock };
