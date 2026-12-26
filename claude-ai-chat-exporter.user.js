// ==UserScript==
// @name         Claude AI Chat Exporter
// @namespace    https://github.com/tyhallcsu/claude-ai-chat-exporter
// @version      2026.12.26.1
// @description  Export Claude AI conversations to Markdown, JSON, or HTML. API-first with DOM fallback; supports thinking blocks, tool use, attachments, and branched threads.
// @author       sharmanhall
// @homepageURL  https://github.com/tyhallcsu/claude-ai-chat-exporter
// @supportURL   https://github.com/tyhallcsu/claude-ai-chat-exporter/issues
// @match        https://claude.ai/*
// @match        https://app.claude.ai/*
// @icon         https://claude.ai/favicon.ico
// @grant        GM_registerMenuCommand
// @grant        GM_notification
// @grant        GM_setClipboard
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// @run-at       document-idle
// @license      MIT
// ==/UserScript==

(function () {
  'use strict';

  const VERSION = '2026.12.26.1';

  const DEFAULTS = {
    format: 'markdown',      // 'markdown' | 'json' | 'html'
    includeThinking: true,
    includeToolUse: true,
    includeAttachments: true,
    includeTimestamps: true,
    copyInsteadOfDownload: false,
    zipArchive: false,       // download one .zip: export file + attachment text + manifest (#24)
    projectZip: false,       // project bulk export as one .zip instead of many downloads (#24)
    showUsageInline: true,   // usage strip under the chat composer
    showUsageInPanel: true,  // usage section in the options panel
    sendUsageToTracker: false, // opt-in: POST redacted usage to the local Mac tracker
    trackerToken: '',        // X-Tracker-Token pasted from the tracker's Settings
    redactEmails: false,     // redaction (#22): replace matches with "[redacted]"
    redactPhones: false,
    redactUrls: false,
    redactCustom: '',        // one word or /regex/flags per line
    jsonOmit: [],            // JSON fields left out (#22); empty = raw output
  };

  const SELECTORS = {
    copyButton: 'button[data-testid="action-bar-copy"]',
    conversationTitle:
      '[data-testid="chat-title-button"] .truncate, button[data-testid="chat-title-button"] div.truncate',
    // Tried in order; the first selector that matches anything wins. Each
    // selector is a single query so user and assistant bars keep DOM order.
    messageActionsGroups: [
      '[data-testid="user-message-actions"], [data-testid="message-actions"]',
      '[role="group"][aria-label="Message actions"]', // legacy markup
    ],
    feedbackButton: 'button[aria-label="Give positive feedback"]',
    chatInput: '[data-testid="chat-input"]',
  };

  // chatApiStatus: HTTP status of the last non-ok chat API response, or
  // '200 non-JSON' when an ok response could not be parsed, or null.
  // chatApiNetworkError: the chat API fetch itself rejected (batch exports
  // report and retry it).
  // rpcFailures: '<Method> <outcome>' for each RPC method tried this export.
  // rpcMethods: cached promise of the RPC method names to try.
  const STATE = { isExporting: false, chatApiStatus: null, chatApiNetworkError: false, rpcFailures: [], rpcMethods: null };

  // Usage-limit cache: rows is null until a fetch succeeds (and after a failure).
  const USAGE = { rows: null, groups: null, orgs: null, fetchedAt: 0, lastAttempt: 0, inflight: null };
  const USAGE_MIN_INTERVAL_MS = 60 * 1000;
  const USAGE_REFRESH_MS = 5 * 60 * 1000;
  const USAGE_TICK_MS = 60 * 1000;
  const USAGE_REATTACH_MS = 500;

  // Usage bridge (docs/usage-bridge.md): opt-in POST to a tracker on this Mac.
  const BRIDGE_URL = 'http://127.0.0.1:47613/v1/usage';
  const BRIDGE_MIN_INTERVAL_MS = 60 * 1000;
  const BRIDGE = { lastPost: 0, warned: false };

  const prefs = loadPrefs();

  // ---------- storage ----------

  function loadPrefs() {
    const out = { ...DEFAULTS };
    try {
      for (const key of Object.keys(DEFAULTS)) {
        const v = GM_getValue(key, undefined);
        if (v !== undefined) out[key] = v;
      }
    } catch {}
    return out;
  }

  function savePref(key, value) {
    prefs[key] = value;
    try { GM_setValue(key, value); } catch {}
  }

  // ---------- utilities ----------

  const delay = (ms) => new Promise((r) => setTimeout(r, ms));

  function sanitizeFilename(name) {
    return (name || 'claude_conversation')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(/\s+/g, '_')
      .replace(/_{2,}/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 120)
      .replace(/[\uD800-\uDBFF]$/, '') || 'claude_conversation';
  }

  function escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatTimestamp(iso) {
    if (!iso) return null;
    try {
      // An unparseable value gives an Invalid Date, which doesn't throw.
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return null;
      return d.toLocaleString(undefined, {
        year: 'numeric', month: 'short', day: 'numeric',
        hour: 'numeric', minute: '2-digit',
      });
    } catch { return null; }
  }

  function datestamp() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function notify(text, title = 'Claude Exporter') {
    try {
      if (typeof GM_notification === 'function') {
        GM_notification({ title, text, timeout: 3500 });
      }
    } catch {}
    console.log(`[Claude Exporter] ${text}`);
  }

  function debug(...args) {
    try { console.debug('[Claude Exporter]', ...args); } catch {}
  }

  // ---------- API fetch ----------

  // Returns { kind: 'chat' | 'share', id } or null.
  function getRouteFromUrl() {
    const parts = window.location.pathname.split('/').filter(Boolean);
    const shareIdx = parts.indexOf('share');
    if (shareIdx >= 0 && parts[shareIdx + 1]) return { kind: 'share', id: parts[shareIdx + 1] };
    const idx = parts.indexOf('chat');
    if (idx >= 0 && parts[idx + 1]) return { kind: 'chat', id: parts[idx + 1] };
    // Bare /<uuid> only; /project/<uuid> etc. are not chats.
    return parts.length === 1 && /^[0-9a-f-]{16,}$/i.test(parts[0])
      ? { kind: 'chat', id: parts[0] } : null;
  }

  // True while the page still shows the chat or share route.
  function isRouteOpen(route) {
    const now = getRouteFromUrl();
    return !!route && now?.kind === route.kind && now.id === route.id;
  }

  function getOrgIdFromCookie() {
    return document.cookie.match(/lastActiveOrg=([^;]+)/)?.[1] ?? null;
  }

  async function fetchConversationData(route = getRouteFromUrl()) {
    if (!route) return null;
    return route.kind === 'share' ? fetchShareData(route.id) : fetchChatData(route.id);
  }

  async function apiFetch(url) {
    return fetch(url, {
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
    });
  }

  async function fetchChatData(conversationId) {
    const orgId = getOrgIdFromCookie();
    if (!orgId) return null;

    const url = `/api/organizations/${orgId}/chat_conversations/${conversationId}` +
      `?tree=true&rendering_mode=messages&render_all_tools=true`;

    try {
      const res = await apiFetch(url);
      if (!res.ok) {
        STATE.chatApiStatus = res.status;
        return RPC_RETRY_STATUSES.includes(res.status) ? await fetchChatViaRpc(orgId, conversationId) : null;
      }
      try {
        return await res.json();
      } catch (e) {
        // Only a parse error means the body was not JSON; any other
        // rejection (a TypeError in browsers) is a connection lost mid-body.
        if (e?.name !== 'SyntaxError') throw e;
        STATE.chatApiStatus = `${res.status} non-JSON`;
        console.warn('[Claude Exporter] API response was not JSON:', e);
        return null;
      }
    } catch (e) {
      STATE.chatApiNetworkError = true;
      console.warn('[Claude Exporter] API fetch failed:', e);
      return null;
    }
  }

  // ---------- ConversationService RPC (scheduled-task chats) ----------

  // Scheduled-task chats 404 on the REST endpoint; claude.ai's own page loads
  // them over Connect RPC. The method name and message shapes are unconfirmed
  // (docs/notes/rpc-route.md), so method names are read from the page's own
  // bundles, a few request shapes are tried, and the response is mapped
  // tolerantly. Only read-style method names are ever called.
  const RPC_SERVICE = 'anthropic.bard.api.v1alpha.ConversationService';
  const RPC_BASE = `/claudeai-rpc/${RPC_SERVICE}/`;
  const RPC_FALLBACK_METHODS = ['GetConversationTree', 'GetConversation'];
  const RPC_RETRY_STATUSES = [403, 404];
  const RPC_MAX_METHODS = 4;
  const RPC_MAX_CALLS = 12;
  const RPC_MAX_SCRIPTS = 40;
  const RPC_READ_VERB = /^(Get|BatchGet|List|Read|Fetch|Load)(?=[A-Z])/;
  const RPC_WRITE_WORD = /Create|Update|Delete|Set|Send|Rename|Move|Star|Archive|Share|Append|Write|Edit|Retry|Cancel|Stop|Mark|Patch|Put|Upsert|Remove|Add|Restore|Submit|Run|Start|Pin|Hide|Report/;

  function isReadOnlyRpcMethod(name) {
    return RPC_READ_VERB.test(name) && !RPC_WRITE_WORD.test(name.replace(RPC_READ_VERB, ''));
  }

  // Method names for ConversationService found in bundle text, either as a
  // "…ConversationService/<Method>" path or in a connect-es service table
  // (typeName:"…ConversationService",methods:{…:{name:"<Method>",…}}).
  function parseRpcMethods(text) {
    const src = String(text ?? '');
    const found = new Set();
    for (const m of src.matchAll(/ConversationService\/([A-Z][A-Za-z0-9]*)/g)) found.add(m[1]);
    const needle = `"${RPC_SERVICE}"`;
    for (let at = src.indexOf(needle); at >= 0; at = src.indexOf(needle, at + 1)) {
      let chunk = src.slice(at + needle.length, at + 20000);
      const next = chunk.indexOf('typeName');
      if (next >= 0) chunk = chunk.slice(0, next);
      for (const m of chunk.matchAll(/name:\s*["']([A-Z][A-Za-z0-9]*)["']/g)) found.add(m[1]);
    }
    return [...found];
  }

  // Read-only, transcript-shaped names first; list-of-conversations methods
  // can't return a transcript and are dropped.
  function rankRpcMethods(names) {
    const score = (n) => (/Tree/.test(n) ? 4 : 0) + (/Messages|Transcript/.test(n) ? 3 : 0)
      + (n === 'GetConversation' ? 2 : 0) + (n.startsWith('Get') ? 1 : 0);
    return [...new Set(names)]
      .filter((n) => isReadOnlyRpcMethod(n) && /Conversation|Message|Transcript|Tree|Chat/.test(n)
        && !/^List\w*Conversations$/.test(n))
      .sort((a, b) => score(b) - score(a));
  }

  function isSameSiteScript(src) {
    if (/^\/(?!\/)/.test(src)) return true;
    const host = src.match(/^https:\/\/([^/]+)\//)?.[1];
    return !!host && (host === window.location.host || /(^|\.)claude\.ai$/.test(host));
  }

  // Scans inline scripts and same-site bundles already loaded by the page
  // (usually served from cache). The result is cached for the page's lifetime.
  function discoverRpcMethods() {
    STATE.rpcMethods ??= (async () => {
      let found = [];
      try {
        const scripts = [...document.querySelectorAll('script')];
        for (const s of scripts) {
          if (!s.getAttribute('src')) found.push(...parseRpcMethods(s.textContent));
        }
        const srcs = scripts.map((s) => s.getAttribute('src')).filter((s) => s && isSameSiteScript(s));
        for (const src of srcs.slice(0, RPC_MAX_SCRIPTS)) {
          if (rankRpcMethods(found).length) break;
          try {
            const res = await fetch(src, { credentials: 'same-origin' });
            if (!res.ok) continue;
            const text = await res.text();
            if (text.includes('ConversationService')) found.push(...parseRpcMethods(text));
          } catch (e) {
            debug('bundle scan failed:', src, e?.message ?? e);
          }
        }
      } catch (e) {
        debug('rpc discovery failed:', e?.message ?? e);
      }
      // Names seen in the page's code outrank the hardcoded guesses.
      const discovered = rankRpcMethods(found);
      return [...discovered, ...RPC_FALLBACK_METHODS.filter((m) => !discovered.includes(m))]
        .slice(0, RPC_MAX_METHODS);
    })();
    return STATE.rpcMethods;
  }

  // Request field names are unconfirmed; Connect JSON uses lowerCamelCase.
  function rpcRequestBodies(orgId, conversationId) {
    return [
      { organizationUuid: orgId, conversationUuid: conversationId },
      { organizationId: orgId, conversationId },
      { conversationUuid: conversationId },
      { conversationId },
    ];
  }

  async function rpcCall(method, body) {
    const res = await fetch(RPC_BASE + method, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1' },
      body: JSON.stringify(body),
    });
    let json = null;
    try { json = await res.json(); } catch { /* non-JSON body */ }
    return { status: res.status, ok: res.ok, json };
  }

  // Tries each candidate method with each request shape. A Connect
  // "unimplemented" (or a plain 404/501 without a Connect error body) means
  // the method doesn't exist, so its other shapes are skipped; other errors
  // try the next shape. Each method's last outcome goes to STATE.rpcFailures.
  async function fetchChatViaRpc(orgId, conversationId) {
    let calls = 0;
    for (const method of await discoverRpcMethods()) {
      let outcome = 'not tried';
      for (const body of rpcRequestBodies(orgId, conversationId)) {
        if (calls++ >= RPC_MAX_CALLS) break;
        let r;
        try {
          r = await rpcCall(method, body);
        } catch (e) {
          outcome = 'network error';
          break;
        }
        if (r.ok) {
          const data = r.json ? normalizeRpcConversation(r.json, conversationId) : null;
          if (data?.chat_messages.length) return data;
          outcome = r.json ? 'no messages' : 'non-JSON';
          continue;
        }
        const code = typeof r.json?.code === 'string' ? r.json.code : null;
        outcome = code ? `${r.status} ${code}` : String(r.status);
        if (r.status === 401 || code === 'unauthenticated') {
          STATE.rpcFailures.push(`${method} ${outcome}`);
          return null;
        }
        if (code === 'unimplemented' || (!code && [404, 405, 415, 501].includes(r.status))) break;
      }
      STATE.rpcFailures.push(`${method} ${outcome}`);
    }
    return null;
  }

  // ---------- RPC response mapping ----------

  const RPC_BLOCK_KINDS = ['text', 'thinking', 'tool_use', 'tool_result', 'image'];

  // 'toolUse' / 'CONTENT_TYPE_TOOL_USE' / 'tool_use' -> 'tool_use'
  function rpcKind(t) {
    return String(t ?? '').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
      .replace(/^(content_(block_)?type_|block_type_|type_)/, '');
  }

  function rpcSender(v) {
    const s = String(v ?? '').toLowerCase();
    if (/human|user/.test(s)) return 'human';
    if (/assistant|model|claude/.test(s)) return 'assistant';
    return s || 'unknown';
  }

  // RFC 3339 string (proto JSON), {seconds,nanos}, or epoch seconds/ms.
  function rpcTime(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'string' && !/^\d+$/.test(v)) return v;
    const n = typeof v === 'object' ? Number(v.seconds ?? 0) * 1000 + Math.floor(Number(v.nanos ?? 0) / 1e6) : Number(v);
    if (!Number.isFinite(n) || n <= 0) return null;
    return new Date(n < 1e12 ? n * 1000 : n).toISOString();
  }

  function parseMaybeJson(v) {
    if (typeof v !== 'string') return v ?? null;
    try { return JSON.parse(v); } catch { return v; }
  }

  // Accepts {type, ...fields} blocks and proto oneof blocks ({toolUse: {...}}).
  function normalizeRpcBlock(b) {
    if (typeof b === 'string') return { type: 'text', text: b };
    if (!b || typeof b !== 'object') return null;
    let type = b.type != null ? rpcKind(b.type) : null;
    let body = b;
    if (!RPC_BLOCK_KINDS.includes(type)) {
      const key = Object.keys(b).find((k) => k !== 'type' && RPC_BLOCK_KINDS.includes(rpcKind(k))
        && b[k] && typeof b[k] === 'object');
      if (key) {
        type = rpcKind(key);
        body = b[key];
      } else if (typeof b.text === 'string') {
        type = 'text';
      }
    }
    switch (type) {
      // Citations are kept as given, so sources list the same as for the API.
      case 'text': return {
        type, text: body.text ?? '', ...(Array.isArray(body.citations) ? { citations: body.citations } : {}),
      };
      case 'thinking': return { type, thinking: body.thinking ?? body.text ?? '' };
      case 'tool_use': return {
        type, id: body.id ?? null, name: body.name ?? body.toolName ?? 'tool',
        input: parseMaybeJson(body.input ?? body.inputJson ?? body.arguments),
      };
      case 'tool_result': {
        const content = body.content ?? body.output ?? body.text ?? '';
        return {
          type, tool_use_id: body.toolUseId ?? body.tool_use_id ?? null,
          is_error: !!(body.isError ?? body.is_error),
          content: Array.isArray(content) ? content.map((c) => normalizeRpcBlock(c) ?? c) : content,
        };
      }
      case 'image': return { type };
      default: return { ...body, type: type || 'unknown' };
    }
  }

  function normalizeRpcAttachment(a) {
    return {
      ...a,
      file_name: a?.fileName ?? a?.file_name ?? a?.name ?? 'attachment',
      extracted_content: a?.extractedContent ?? a?.extracted_content ?? a?.content ?? '',
    };
  }

  // Tree responses may wrap each message as {message: {...}, ...}.
  function unwrapRpcMessage(raw) {
    return raw && (raw.sender ?? raw.role) == null && raw.message && typeof raw.message === 'object'
      ? { ...raw, ...raw.message } : raw;
  }

  // Connect JSON omits empty repeated fields, so a message with no content
  // blocks has no content key at all; only the sender is required per item.
  function looksLikeRpcMessage(raw) {
    const m = unwrapRpcMessage(raw);
    return !!m && typeof m === 'object' && (m.sender ?? m.role ?? m.author) != null;
  }

  function hasRpcContent(raw) {
    const m = unwrapRpcMessage(raw);
    return (m.content ?? m.contentBlocks ?? m.text) != null;
  }

  function isRpcMessageList(v) {
    return Array.isArray(v) && v.length > 0 && v.every(looksLikeRpcMessage) && v.some(hasRpcContent);
  }

  function rpcUuid(m) {
    return m.uuid ?? m.messageUuid ?? m.id ?? null;
  }

  // Flattens nested {message, children} nodes depth-first. Children given as
  // uuid strings are skipped (their nodes appear elsewhere in the list); a
  // message seen twice is kept once; a missing parent uuid is filled in from
  // the enclosing node. The output is seeded from the input array (slice) so
  // it shares the response's realm.
  function flattenRpcTree(nodes, parentUuid = null, out = nodes.slice(0, 0), seen = new Set()) {
    for (const node of nodes) {
      if (!looksLikeRpcMessage(node)) continue;
      const m = unwrapRpcMessage(node);
      const uuid = rpcUuid(m);
      if (uuid != null && seen.has(uuid)) continue;
      if (uuid != null) seen.add(uuid);
      const hasParent = (m.parentMessageUuid ?? m.parent_message_uuid ?? m.parentUuid ?? m.parentId) != null;
      out.push(parentUuid != null && !hasParent ? { ...m, parentMessageUuid: parentUuid } : node);
      if (Array.isArray(node.children)) flattenRpcTree(node.children, uuid, out, seen);
    }
    return out;
  }

  // First message list (or tree root node), breadth-first.
  function findRpcMessages(root) {
    const queue = [[root, 0]];
    while (queue.length) {
      const [node, depth] = queue.shift();
      if (!node || typeof node !== 'object' || depth > 5) continue;
      if (!Array.isArray(node) && Array.isArray(node.children) && looksLikeRpcMessage(node)
        && hasRpcContent(node)) return flattenRpcTree([node], null, node.children.slice(0, 0));
      for (const v of Object.values(node)) {
        if (isRpcMessageList(v)) return flattenRpcTree(v);
      }
      for (const v of Object.values(node)) {
        if (v && typeof v === 'object' && !Array.isArray(v)) queue.push([v, depth + 1]);
      }
    }
    return null;
  }

  function normalizeRpcMessage(raw, i) {
    const m = unwrapRpcMessage(raw);
    const blocks = [m.content, m.contentBlocks].find(Array.isArray)
      ?? [m.text, m.content].filter((t) => typeof t === 'string').slice(0, 1);
    const files = [m.filesV2, m.files_v2, m.files].find(Array.isArray) ?? [];
    return {
      uuid: m.uuid ?? m.messageUuid ?? m.id ?? `rpc-${i}`,
      parent_message_uuid: m.parentMessageUuid ?? m.parent_message_uuid ?? m.parentUuid ?? m.parentId ?? null,
      sender: rpcSender(m.sender ?? m.role ?? m.author),
      index: m.index ?? i,
      created_at: rpcTime(m.createdAt ?? m.created_at ?? m.createTime),
      content: blocks.map(normalizeRpcBlock).filter(Boolean),
      attachments: (Array.isArray(m.attachments) ? m.attachments : []).map(normalizeRpcAttachment),
      files_v2: files.map(normalizeRpcAttachment),
    };
  }

  // Maps a ConversationService response onto the REST conversation shape
  // used by buildActiveThread / resolveTitle / buildJson.
  function normalizeRpcConversation(raw, conversationId) {
    if (!raw || typeof raw !== 'object') return null;
    const conv = [raw.conversation, raw.chatConversation, raw.conversationTree, raw.tree]
      .find((c) => c && typeof c === 'object' && !Array.isArray(c)) ?? raw;
    const msgs = findRpcMessages(conv) ?? findRpcMessages(raw) ?? [];
    return {
      uuid: conv.uuid ?? conv.conversationUuid ?? conversationId,
      name: conv.name ?? conv.title ?? raw.name ?? null,
      model: conv.model ?? raw.model ?? null,
      chat_messages: msgs.map(normalizeRpcMessage),
      current_leaf_message_uuid: conv.currentLeafMessageUuid ?? conv.current_leaf_message_uuid
        ?? raw.currentLeafMessageUuid ?? null,
    };
  }

  // Shared chats (claude.ai/share/<id>) are served as snapshots. Errors are
  // thrown rather than returned as null: share pages have no copy buttons, so
  // the DOM fallback cannot help.
  async function fetchShareData(shareId) {
    const orgId = getOrgIdFromCookie();
    if (!orgId) {
      throw new Error('No Claude organization found (lastActiveOrg cookie missing). Sign in to claude.ai and reload this shared chat.');
    }

    const url = `/api/organizations/${orgId}/chat_snapshots/${shareId}` +
      `?rendering_mode=messages&render_all_tools=true`;

    let res;
    try {
      res = await apiFetch(url);
    } catch (e) {
      throw new Error(`Could not reach the Claude API for this shared chat (${e.message}).`);
    }
    if ([401, 403, 404].includes(res.status)) {
      throw new Error(`No access to this shared chat (HTTP ${res.status}). Open it while signed in to an account it was shared with.`);
    }
    if (!res.ok) throw new Error(`Shared chat request failed (HTTP ${res.status}).`);

    let raw;
    try {
      raw = await res.json();
    } catch {
      throw new Error('Shared chat response was not JSON (possibly a login or bot check). Reload and try again.');
    }
    const data = normalizeSnapshot(raw, shareId);
    if (!data.chat_messages.length) throw new Error('Shared chat returned no messages.');
    return data;
  }

  // Snapshot response shape is not documented; map it onto the conversation
  // shape used by buildActiveThread / resolveTitle / buildJson.
  function normalizeSnapshot(raw, shareId) {
    const snap = raw?.snapshot ?? {};
    return {
      ...raw,
      uuid: raw?.uuid ?? snap.uuid ?? shareId,
      name: raw?.name ?? raw?.snapshot_name ?? raw?.conversation?.name ?? snap.name ?? null,
      model: raw?.model ?? snap.model ?? raw?.conversation?.model ?? null,
      chat_messages: [raw?.chat_messages, snap.chat_messages, raw?.conversation?.chat_messages,
        snap.messages, raw?.messages].find(Array.isArray) ?? [],
      current_leaf_message_uuid: raw?.current_leaf_message_uuid
        ?? snap.current_leaf_message_uuid ?? null,
    };
  }

  // ---------- project chats (#39) ----------

  // Returns the project uuid on /project/<uuid> (or /projects/<uuid>), else null.
  function getProjectIdFromUrl() {
    const parts = window.location.pathname.split('/').filter(Boolean);
    const i = parts.findIndex((p) => p === 'project' || p === 'projects');
    return i >= 0 && parts[i + 1] ? parts[i + 1] : null;
  }

  const PROJECT_PAGE_SIZE = 50;
  const PROJECT_MAX_PAGES = 40;

  function projectChatEntries(json) {
    const list = [json, json?.data, json?.conversations, json?.chat_conversations, json?.items]
      .find(Array.isArray) ?? [];
    return list
      .map((c) => {
        const entry = { id: c?.uuid ?? c?.id, name: typeof c?.name === 'string' ? c.name.trim() : '' };
        const updated = c?.updated_at ?? c?.created_at;
        if (typeof updated === 'string' && updated) entry.updated = updated;
        return entry;
      })
      .filter((c) => typeof c.id === 'string' && c.id);
  }

  // Shared by the project and recent-chat lists (#39, #25). get(url, label)
  // returns parsed JSON or null, recording the failure; 401/403 throws, since
  // no other route will do better. Duplicate ids are dropped, order is kept.
  function chatListReader(what) {
    const failures = [];
    const seen = new Set();
    const keep = (entries) => entries.filter((c) => !seen.has(c.id) && seen.add(c.id));
    const get = async (url, label) => {
      let res;
      try { res = await apiFetch(url); } catch { failures.push(`${label} network error`); return null; }
      if ([401, 403].includes(res.status)) {
        throw new Error(`No access to ${what} (HTTP ${res.status}). Reload claude.ai while signed in.`);
      }
      if (!res.ok) { failures.push(`${label} ${res.status}`); return null; }
      try { return await res.json(); } catch { failures.push(`${label} non-JSON`); return null; }
    };
    // Reads limit/offset pages until a short page or has_more: false. Null
    // when the first page fails; a later failure, a full page with no new
    // ids (an endpoint that ignores offset), or the page cap keeps what was
    // read and sets out.incomplete and out.incompleteReason.
    const paged = async (url, label) => {
      const out = [];
      const partial = (reason) => Object.assign(out, { incomplete: true, incompleteReason: reason });
      for (let page = 0; page < PROJECT_MAX_PAGES; page++) {
        const json = await get(`${url}?limit=${PROJECT_PAGE_SIZE}&offset=${page * PROJECT_PAGE_SIZE}`, label);
        if (!json) return page === 0 ? null : partial(`${failures.at(-1)} on page ${page + 1}`);
        const entries = projectChatEntries(json);
        const added = keep(entries);
        out.push(...added);
        if (json.has_more === false || entries.length < PROJECT_PAGE_SIZE) return out;
        if (!added.length) return partial(`page ${page + 1} added no new chats`);
      }
      return partial(`stopped at the ${PROJECT_MAX_PAGES}-page limit (${PROJECT_MAX_PAGES * PROJECT_PAGE_SIZE} chats)`);
    };
    return { failures, keep, get, paged };
  }

  // Lists a project's chats with GETs only. The endpoint isn't documented:
  // projects/<id>/conversations (a plain array) is tried first, then the
  // paginated conversations_v2 (limit/offset). Both responses are read
  // tolerantly. The plain answer is the whole list only when it's a non-empty
  // bare array, or a wrapped list that says has_more: false or is shorter
  // than a page; otherwise v2 is read and the plain entries are merged in.
  async function listProjectChats(orgId, projectId) {
    const base = `/api/organizations/${orgId}/projects/${projectId}`;
    const { failures, keep, get, paged } = chatListReader("this project's chats");

    const plain = await get(`${base}/conversations`, 'conversations');
    const entries = plain ? projectChatEntries(plain) : [];
    const more = plain?.has_more === true;
    const whole = entries.length && !more && (Array.isArray(plain) || plain.has_more === false
      || entries.length < PROJECT_PAGE_SIZE);
    if (whole) return keep(entries);

    const out = await paged(`${base}/conversations_v2`, 'conversations_v2');
    if (out) { out.push(...keep(entries)); return out; }
    if (!plain) throw new Error(`Could not list this project's chats (${failures.join(', ')}).`);
    // v2 failed. An empty plain answer is "no chats" only when v2 is missing
    // (404); any other failure is reported, never shown as an empty project.
    // Plain entries that weren't the whole answer are kept, flagged.
    const v2Failure = failures.at(-1);
    if (!entries.length) {
      if (/ 404$/.test(v2Failure)) return [];
      throw new Error(`Could not list this project's chats (${failures.join(', ')}).`);
    }
    const why = more ? 'conversations has more pages' : 'conversations returned a full page';
    return Object.assign(keep(entries), { incomplete: true, incompleteReason: `${why}; ${v2Failure}` });
  }

  // Lists the account's recent chats (#25) with GETs only, through the same
  // reader and limit/offset pagination as the project list: the paginated
  // chat_conversations_v2 first, then chat_conversations. Shapes unconfirmed.
  async function listRecentChats(orgId) {
    const base = `/api/organizations/${orgId}`;
    const { failures, paged } = chatListReader('your chats');
    for (const name of ['chat_conversations_v2', 'chat_conversations']) {
      const out = await paged(`${base}/${name}`, name);
      if (out) return out;
    }
    throw new Error(`Could not list your chats (${failures.join(', ')}).`);
  }

  // Classifies the last failed chat fetch from STATE: status is the REST
  // status, or 429 when the RPC route (after a REST 404) was throttled, so
  // single and batch exports retry the same failures.
  function chatFetchFailure() {
    const network = !STATE.chatApiStatus && STATE.chatApiNetworkError;
    const throttled = STATE.rpcFailures.some((f) => /^\S+ 429(?: |$)/.test(f));
    return { status: throttled ? 429 : network ? null : STATE.chatApiStatus, network };
  }

  // Fetches one chat for a batch export. Throws (with .status) when neither
  // the REST nor the RPC route gives messages; the batch runner records it.
  // An RPC 429 after a REST 404 throws status 429, so the runner backs off.
  async function fetchProjectChat(conversationId) {
    STATE.chatApiStatus = null;
    STATE.chatApiNetworkError = false;
    STATE.rpcFailures = [];
    const data = await fetchChatData(conversationId);
    if (data?.chat_messages?.length) return data;
    const status = STATE.chatApiStatus;
    const rpc = STATE.rpcFailures.length ? `; RPC: ${STATE.rpcFailures.join(', ')}` : '';
    const failure = chatFetchFailure();
    const err = new Error(failure.network ? `API network error${rpc}`
      : status ? `API returned ${status}${rpc}` : `No messages returned${rpc}`);
    err.status = failure.status;
    if (failure.network) err.network = true;
    throw err;
  }

  // ---------- batch runner (#25) ----------

  const BATCH_DELAY_MS = 1200;   // pause between chats
  const BATCH_RETRIES = 3;       // retries per item after HTTP 429
  const BATCH_BACKOFF_MS = 5000; // first 429 backoff; doubles each retry
  const BATCH_TRANSIENT_RETRIES = 2; // retries per item after a 5xx or network error

  // A 5xx or a network error is worth a retry; 401/403/404 never are.
  const isTransient = (e) => e?.network === true || (e?.status >= 500 && e?.status < 600);

  // Runs worker(item, i) on each item, one at a time, pausing delayMs between
  // items. A thrown error marks that item failed and the batch continues; an
  // error with status 429 is retried with exponential backoff, and a 5xx or
  // network error the same way but fewer times. Setting ctl.cancelled stops
  // the batch before the next item starts.
  // onProgress(results, total) runs after each item.
  async function runBatch(items, worker, opts = {}) {
    const {
      delayMs = BATCH_DELAY_MS, retries = BATCH_RETRIES, backoffMs = BATCH_BACKOFF_MS,
      transientRetries = BATCH_TRANSIENT_RETRIES, ctl = {}, onProgress,
    } = opts;
    const results = [];
    for (let i = 0; i < items.length && !ctl.cancelled; i++) {
      if (i > 0) await delay(delayMs);
      if (ctl.cancelled) break;
      let result;
      for (let attempt = 0; ; attempt++) {
        try {
          result = { item: items[i], ok: true, value: await worker(items[i], i) };
        } catch (e) {
          const limit = e?.status === 429 ? retries : isTransient(e) ? transientRetries : 0;
          if (attempt < limit && !ctl.cancelled) {
            await delay(backoffMs * 2 ** attempt);
            // Cancelled during the backoff: the item is not run again, and
            // the manifest lists it as skipped.
            if (ctl.cancelled) break;
            continue;
          }
          result = { item: items[i], ok: false, error: e?.message ?? String(e) };
        }
        break;
      }
      if (!result) break;
      results.push(result);
      try { onProgress?.(results, items.length); } catch {}
    }
    return { results, cancelled: results.length < items.length };
  }

  // ---------- usage limits ----------

  const USAGE_KIND_LABELS = { session: 'Session', weekly_all: 'Weekly' };
  const USAGE_LEVELS = ['normal', 'warn', 'danger'];

  // 'monthly_extra_pool' -> 'Monthly extra pool'
  function humanizeKey(key) {
    const words = String(key ?? '').replace(/[_-]+/g, ' ').trim();
    return words ? words[0].toUpperCase() + words.slice(1) : 'Limit';
  }

  function clampPercent(n) {
    return Math.min(100, Math.max(0, Math.round(n)));
  }

  function parseResetDate(iso) {
    if (typeof iso !== 'string' || !iso) return null;
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  // percent is null when unknown (rendered as "—", never as 0).
  function usageRow(key, label, percent, resetsAt, severity, kind = null, model = null) {
    return {
      key, label,
      percent: typeof percent === 'number' && Number.isFinite(percent) ? clampPercent(percent) : null,
      resetsAt: parseResetDate(resetsAt),
      severity: typeof severity === 'string' ? severity : 'normal', kind, model,
    };
  }

  // `percent` is 0-100. In limits[], `utilization` is 0-100 or, in some
  // payloads, a 0-1 fraction; it is read as a fraction only when every value is
  // <= 1 and at least one is fractional (so a lone "1" stays 1%). The legacy
  // buckets are always 0-100: early in a window they are all below 1 (0, 0.4).
  function utilizationIsFraction(values) {
    const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
    return nums.length > 0 && nums.every((v) => v <= 1) && nums.some((v) => v > 0 && v < 1);
  }

  function limitLabel(kind, model) {
    if (kind === 'weekly_scoped') {
      return typeof model?.display_name === 'string' && model.display_name.trim()
        ? `Weekly · ${model.display_name.trim()}` : 'Weekly (scoped)';
    }
    return USAGE_KIND_LABELS[kind] ?? humanizeKey(kind);
  }

  function limitToRow(limit, fraction) {
    if (!limit || typeof limit !== 'object') return null;
    if (typeof limit.kind !== 'string' || !limit.kind) return null;
    const kind = limit.kind;
    const model = limit.scope?.model;
    const key = [kind, model?.id ?? model?.display_name].filter(Boolean).join(':');
    const percent = typeof limit.percent === 'number' ? limit.percent
      : typeof limit.utilization === 'number' ? limit.utilization * (fraction ? 100 : 1) : null;
    const modelName = typeof model?.display_name === 'string' && model.display_name.trim()
      ? model.display_name.trim() : null;
    return usageRow(key, limitLabel(kind, model), percent, limit.resets_at, limit.severity, kind, modelName);
  }

  // Duplicate keys collapse to one row, preferring the one with a known percent.
  function dedupeUsageRows(rows) {
    const byKey = new Map();
    for (const r of rows) {
      const prev = byKey.get(r.key);
      if (!prev || (prev.percent === null && r.percent !== null)) byKey.set(r.key, r);
    }
    return [...byKey.values()];
  }

  // Older response shape: five_hour / seven_day / seven_day_<model> buckets.
  function legacyUsageRows(raw) {
    if (!raw || typeof raw !== 'object') return [];
    const scoped = Object.keys(raw).filter((k) => /^seven_day_./.test(k));
    const keys = ['five_hour', 'seven_day', ...scoped].filter((k) => raw[k] && typeof raw[k] === 'object' && !Array.isArray(raw[k])
      && (raw[k].utilization == null || typeof raw[k].utilization === 'number'));
    return keys.map((key) => {
      const bucket = raw[key];
      const label = key === 'five_hour' ? 'Session' : key === 'seven_day' ? 'Weekly'
        : `Weekly · ${humanizeKey(key.slice('seven_day_'.length))}`;
      const scopedModel = key.startsWith('seven_day_') ? key.slice('seven_day_'.length) : null;
      const kind = key === 'five_hour' ? 'session' : scopedModel ? 'weekly_scoped' : 'weekly_all';
      return usageRow(key, label, bucket.utilization, bucket.resets_at, 'normal', kind, scopedModel);
    });
  }

  // Maps a /usage response onto [{ key, label, percent|null, resetsAt, severity }].
  // limits[] is read first, then the legacy buckets; legacy also wins when it
  // has a known percent and limits[] has none. Never throws: anything
  // unrecognised yields [].
  function normalizeUsage(raw) {
    try {
      const list = Array.isArray(raw?.limits) ? raw.limits : [];
      const fraction = utilizationIsFraction(list.map((l) => (typeof l?.percent === 'number' ? NaN : l?.utilization)));
      const limits = dedupeUsageRows(list.map((l) => limitToRow(l, fraction)).filter(Boolean));
      const legacy = dedupeUsageRows(legacyUsageRows(raw));
      const known = (rows) => rows.some((r) => r.percent !== null);
      if (!known(limits) && known(legacy)) return legacy;
      return limits.length ? limits : legacy;
    } catch {
      return [];
    }
  }

  // <70 normal, 70-89 warn, >=90 danger; an API severity can only raise the level.
  function usageLevel(percent, severity) {
    const byPercent = percent >= 90 ? 2 : percent >= 70 ? 1 : 0;
    const s = String(severity ?? '').toLowerCase();
    const bySeverity = /crit|danger|exceed|block|error/.test(s) ? 2 : /warn|high|elevat/.test(s) ? 1 : 0;
    return USAGE_LEVELS[Math.max(byPercent, bySeverity)];
  }

  // "resets in 3h 12m" under 24h, otherwise "resets Tue 4:00 PM".
  function formatReset(resetsAt, now = Date.now()) {
    if (!(resetsAt instanceof Date) || Number.isNaN(resetsAt.getTime())) return '';
    if (resetsAt.getTime() <= now) return 'resets now';
    const mins = Math.floor((resetsAt.getTime() - now) / 60000);
    if (mins < 1) return 'resets in <1m';
    if (mins < 24 * 60) {
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      return `resets in ${[h ? `${h}h` : '', m ? `${m}m` : ''].filter(Boolean).join(' ')}`;
    }
    try {
      return `resets ${resetsAt.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`;
    } catch { return ''; }
  }

  function formatAgo(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s}s ago`;
    return s < 3600 ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 3600)}h ago`;
  }

  function bridgeEnabled() {
    return prefs.sendUsageToTracker === true && typeof prefs.trackerToken === 'string' && !!prefs.trackerToken.trim();
  }

  function usageEnabled() {
    return !!(prefs.showUsageInline || prefs.showUsageInPanel) || bridgeEnabled();
  }

  // ---------- usage bridge ----------

  // First 12 hex chars of SHA-256(org uuid); null if hashing is unavailable.
  async function hashOrgId(orgId) {
    try {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(orgId)));
      return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 12);
    } catch { return null; }
  }

  // Redacted payload: only the hashed org id and the limit windows. No cookies,
  // emails or org names. Returns null if there is nothing valid to send.
  function buildBridgePayload(rows, orgHash, now = Date.now()) {
    if (!Array.isArray(rows) || !/^[0-9a-f]{12}$/.test(orgHash ?? '')) return null;
    // Unknown percent (null) is skipped, never sent as 0.
    const known = rows.filter((r) => r && typeof r.percent === 'number' && Number.isFinite(r.percent));
    if (!known.length) return null;
    const windows = known.map((r) => ({
      kind: r.kind ?? 'limit',
      model: r.model ?? null,
      percent: r.percent,
      resetsAt: r.resetsAt instanceof Date && !Number.isNaN(r.resetsAt.getTime()) ? r.resetsAt.toISOString() : null,
    }));
    return { v: 1, sentAt: new Date(now).toISOString(), orgId: orgHash, windows };
  }

  // At most one post per BRIDGE_MIN_INTERVAL_MS.
  function bridgeThrottleOk(now, lastPost) {
    return !(now - lastPost < BRIDGE_MIN_INTERVAL_MS);
  }

  // Fire-and-forget; every failure is silent apart from one debug line.
  async function sendUsageToTracker(rows) {
    try {
      if (!bridgeEnabled() || typeof GM_xmlhttpRequest !== 'function') return false;
      const now = Date.now();
      if (!bridgeThrottleOk(now, BRIDGE.lastPost)) return false;
      const orgId = getOrgIdFromCookie();
      const payload = orgId ? buildBridgePayload(rows, await hashOrgId(orgId), now) : null;
      if (!payload) return false;
      BRIDGE.lastPost = now;
      const fail = (why) => {
        if (BRIDGE.warned) return;
        BRIDGE.warned = true;
        debug('usage bridge unavailable:', why);
      };
      GM_xmlhttpRequest({
        method: 'POST', url: BRIDGE_URL, timeout: 5000,
        headers: { 'Content-Type': 'application/json', 'X-Tracker-Token': prefs.trackerToken.trim() },
        data: JSON.stringify(payload),
        onload: (r) => { if (r.status < 200 || r.status >= 300) fail(`HTTP ${r.status}`); },
        onerror: () => fail('connection failed'),
        ontimeout: () => fail('timeout'),
      });
      return true;
    } catch (e) {
      try { debug('usage bridge failed:', e?.message ?? e); } catch {}
      return false;
    }
  }

  const USAGE_MAX_ORGS = 6;

  // Resolves to usage rows for one org, or null on any failure. Never throws.
  async function fetchOrgUsage(orgId) {
    try {
      const res = await apiFetch(`/api/organizations/${orgId}/usage`);
      if (!res.ok) {
        debug(`usage request failed (HTTP ${res.status})`);
        return null;
      }
      const rows = normalizeUsage(await res.json());
      return rows.length ? rows : null;
    } catch (e) {
      debug('usage fetch failed:', e?.message ?? e);
      return null;
    }
  }

  // Resolves to usage rows for the active org, or null on any failure.
  async function fetchUsage() {
    const orgId = getOrgIdFromCookie();
    return orgId ? fetchOrgUsage(orgId) : null;
  }

  // Organizations on the account, cached for the page session (a failed lookup
  // is not cached). [{ id, name }]; read-only GET.
  async function listOrganizations() {
    if (USAGE.orgs) return USAGE.orgs;
    try {
      const res = await apiFetch('/api/organizations');
      if (!res.ok) return null;
      const data = await res.json();
      const orgs = (Array.isArray(data) ? data : [])
        .filter((o) => o && typeof o.uuid === 'string' && o.uuid)
        .map((o) => ({ id: o.uuid, name: typeof o.name === 'string' ? o.name.trim() : '' }));
      USAGE.orgs = orgs;
      return orgs;
    } catch (e) {
      debug('organization list failed:', e?.message ?? e);
      return null;
    }
  }

  // [{ orgId, name, rows }], active org first, or null when the active org's
  // usage can't be read (another org's rows must never stand in for it). Other
  // orgs whose usage can't be read are skipped.
  async function fetchAllUsage() {
    const activeId = getOrgIdFromCookie();
    if (!activeId) return null;
    // The active org's usage starts right away; the org list loads alongside.
    const activeP = fetchOrgUsage(activeId);
    const orgs = (await listOrganizations()) ?? [];
    const others = orgs.filter((o) => o.id !== activeId).slice(0, USAGE_MAX_ORGS - 1);
    const results = await Promise.all([activeP, ...others.map((o) => fetchOrgUsage(o.id))]);
    if (!results[0]) return null;
    const heads = [{ id: activeId, name: orgs.find((o) => o.id === activeId)?.name ?? '' }, ...others];
    const groups = heads.map((o, i) => (results[i] ? { orgId: o.id, name: o.name, rows: results[i] } : null))
      .filter(Boolean);
    return groups.length ? groups : null;
  }

  // Automatic refreshes are rate-limited; pass force for a manual refresh.
  function refreshUsage(force = false) {
    if (!usageEnabled()) return Promise.resolve(null);
    if (USAGE.inflight) return USAGE.inflight;
    if (!force && Date.now() - USAGE.lastAttempt < USAGE_MIN_INTERVAL_MS) {
      return Promise.resolve(USAGE.rows);
    }
    USAGE.lastAttempt = Date.now();
    USAGE.inflight = fetchAllUsage().then((groups) => {
      USAGE.inflight = null;
      USAGE.groups = groups;
      USAGE.rows = groups ? groups[0].rows : null;
      USAGE.fetchedAt = groups ? Date.now() : 0;
      renderUsage();
      // The bridge reports the active org only (sendUsageToTracker hashes the cookie org).
      if (USAGE.rows) void sendUsageToTracker(USAGE.rows);
      return USAGE.rows;
    });
    return USAGE.inflight;
  }

  // ---------- thread walk ----------

  // claude.ai's parent_message_uuid for the first message of a chat.
  const ROOT_PARENT_UUID = '00000000-0000-4000-8000-000000000000';
  const THREAD_GAP = "incomplete: the oldest message's parent is not in the API response, so earlier messages may be missing";
  const THREAD_GAP_SHORT = 'thread incomplete: earlier messages may be missing';

  // Claude conversations are trees (editing a message creates a new branch).
  // Walk from the current leaf back through parent_message_uuid to get the
  // active thread only, then reverse for chronological order. A walk that
  // ends on a parent that is neither in the response nor the root sentinel
  // lost the start of the thread: the result gets incomplete: true.
  function buildActiveThread(data) {
    const messages = data?.chat_messages ?? [];
    if (!messages.length) return [];

    // Flat lists (no parent links) have no branches to resolve; keep order.
    if (!messages.some((m) => m.parent_message_uuid)) {
      return [...messages].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    }

    const byUuid = new Map(messages.map((m) => [m.uuid, m]));
    const leafId = data.current_leaf_message_uuid
      ?? findLeafByLatest(messages);

    const ordered = [];
    const seen = new Set();
    let cursor = byUuid.get(leafId) ?? messages[messages.length - 1];

    while (cursor && !seen.has(cursor.uuid)) {
      seen.add(cursor.uuid);
      ordered.push(cursor);
      cursor = cursor.parent_message_uuid ? byUuid.get(cursor.parent_message_uuid) : null;
    }
    const parent = ordered.at(-1)?.parent_message_uuid;
    if (parent && parent !== ROOT_PARENT_UUID && !byUuid.has(parent)) ordered.incomplete = true;
    return ordered.reverse();
  }

  // The latest valid created_at wins; missing or invalid ones sort last, and
  // ties go to the highest index, so the pick doesn't depend on array order.
  function findLeafByLatest(messages) {
    const parented = new Set(
      messages.map((m) => m.parent_message_uuid).filter(Boolean),
    );
    const leaves = messages.filter((m) => !parented.has(m.uuid));
    const time = (m) => {
      const t = m.created_at == null || m.created_at === '' ? NaN : new Date(m.created_at).getTime();
      return Number.isNaN(t) ? -Infinity : t;
    };
    leaves.sort((a, b) => (time(b) - time(a)) || ((b.index ?? 0) - (a.index ?? 0)));
    return leaves[0]?.uuid ?? messages[messages.length - 1]?.uuid;
  }

  // ---------- message selection (#23) ----------

  // Parses '1-3, 5' (1-based, inclusive) into a Set of 0-based thread indexes.
  // Returns null when any part is malformed or outside 1..total.
  function parseRange(spec, total) {
    const picked = new Set();
    const parts = String(spec ?? '').split(',').map((p) => p.trim()).filter(Boolean);
    if (!parts.length) return null;
    for (const part of parts) {
      const m = part.match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/);
      if (!m) return null;
      let a = Number(m[1]);
      let b = m[2] ? Number(m[2]) : a;
      if (a > b) [a, b] = [b, a];
      if (a < 1 || b > total) return null;
      for (let i = a; i <= b; i++) picked.add(i - 1);
    }
    return picked;
  }

  // Keeps the selected messages in thread order and replaces each run of
  // skipped messages with one marker: { omitted: true, count, from, to }
  // (1-based positions). No selection means the whole thread, unchanged.
  function applySelection(thread, selected) {
    if (!selected) return thread;
    const out = [];
    let gap = null;
    thread.forEach((msg, i) => {
      if (selected.has(i)) {
        if (gap) { out.push(gap); gap = null; }
        out.push({ ...msg, position: i + 1 });
      } else if (gap) {
        gap.to = i + 1;
        gap.count++;
      } else {
        gap = { omitted: true, count: 1, from: i + 1, to: i + 1 };
      }
    });
    if (gap) out.push(gap);
    return out;
  }

  function missedText(n) {
    return `${n} message${n === 1 ? '' : 's'} could not be copied`;
  }

  function omittedText(gap) {
    const span = gap.from === gap.to ? `#${gap.from}` : `#${gap.from}–#${gap.to}`;
    return `${gap.count} message${gap.count === 1 ? '' : 's'} omitted (${span})`;
  }

  function senderLabel(msg) {
    const who = msg.sender === 'human' ? 'Human' : 'Claude';
    return msg.position ? `${who} (#${msg.position})` : who;
  }

  function messagePreview(msg, max = 90) {
    const text = renderMessageToMarkdown(msg).replace(/\s+/g, ' ').trim();
    return text.length > max ? `${text.slice(0, max - 1)}…` : text || '[empty]';
  }

  // ---------- content rendering ----------

  // Fence longer than any backtick run inside body, so content can't close it early.
  function fence(body, lang = '') {
    const runs = String(body).match(/`+/g) ?? [];
    const marker = '`'.repeat(Math.max(3, ...runs.map((r) => r.length + 1)));
    return `${marker}${lang}\n${body}\n${marker}`;
  }

  // Inline code span that survives backticks in the value (a longer run, padded
  // when the value starts or ends with a backtick, as CommonMark strips one space).
  function inlineCode(value) {
    const s = String(value).replace(/\s*\n\s*/g, ' ');
    const runs = s.match(/`+/g) ?? [];
    const marker = '`'.repeat(Math.max(1, ...runs.map((r) => r.length + 1)));
    const pad = /^`|`$/.test(s) ? ' ' : '';
    return `${marker}${pad}${s}${pad}${marker}`;
  }

  // Backslash-escapes Markdown emphasis, code and link punctuation in plain text.
  function escapeMarkdownInline(value) {
    return String(value).replace(/[\\`*_[\]~]/g, '\\$&');
  }

  const KNOWN_BLOCKS = new Set(['text', 'thinking', 'tool_use', 'tool_result', 'image']);

  // A block type the renderers don't know shows as a short note with its type
  // name cut down to safe characters; its data is never written out.
  function unsupportedBlockType(p) {
    return String(p?.type ?? '').replace(/[^\w.-]/g, '').slice(0, 40) || 'unknown';
  }

  function stringifyToolInput(input) {
    if (input == null) return '';
    try { return JSON.stringify(input, null, 2); } catch { return String(input); }
  }

  // Tool input split for display: string fields with a newline (artifact code,
  // file_text, new_str...) come out as their own code blocks, and the rest stays
  // JSON. Anything else (single-line, arrays, nested) renders whole as before.
  // The live artifact input shape is unconfirmed, so fields are read tolerantly.
  const CODE_LANG_BY_TYPE = {
    'application/vnd.ant.react': 'jsx', 'text/html': 'html', 'text/markdown': 'markdown',
    'image/svg+xml': 'svg', 'application/vnd.ant.mermaid': 'mermaid',
  };

  function codeLang(input) {
    const str = (v) => (typeof v === 'string' ? v : '');
    const path = str(input.path) || str(input.file_path) || str(input.filename) || str(input.file_name);
    const lang = str(input.language) || CODE_LANG_BY_TYPE[str(input.type)]
      || (path.match(/\.([\w+#-]{1,10})$/)?.[1] ?? '');
    return lang.replace(/[^\w+#.-]/g, '').slice(0, 20);
  }

  function splitToolInput(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return { json: stringifyToolInput(input), code: [] };
    const rest = {};
    const code = [];
    for (const [key, value] of Object.entries(input)) {
      if (typeof value === 'string' && value.includes('\n')) code.push({ key, body: value });
      else rest[key] = value;
    }
    if (!code.length) return { json: stringifyToolInput(input), code };
    const lang = codeLang(input);
    return { json: Object.keys(rest).length ? stringifyToolInput(rest) : '', code: code.map((c) => ({ ...c, lang })) };
  }

  // Sources cited by a message's text blocks, de-duplicated by URL (or title).
  // Live citations carry url and title as strings; those (or document_title)
  // are read when they are strings, and anything else is skipped as before.
  // Redaction runs before rendering, so a key with "[redacted]" in it no longer
  // tells sources apart: such sources are keyed by url and title together, so
  // distinct ones are kept and only entries that render the same are merged.
  function messageSources(parts) {
    const seen = new Set();
    const out = [];
    for (const p of parts) {
      if (p?.type !== 'text' || !Array.isArray(p.citations)) continue;
      for (const c of p.citations) {
        if (!c || typeof c !== 'object') continue;
        const url = typeof c.url === 'string' ? c.url.trim() : '';
        const rawTitle = typeof c.title === 'string' ? c.title : typeof c.document_title === 'string' ? c.document_title : '';
        const title = rawTitle.replace(/\s*\n\s*/g, ' ').trim();
        if (!url && !title) continue;
        const key = (url || title).includes(REDACTED) ? `${url}\n${title}` : url || title;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ url, title, link: /^https?:\/\/\S/i.test(url) });
      }
    }
    return out;
  }

  // Plain-text label for a source that isn't a link.
  function sourceText(s) {
    return s.title && s.url ? `${s.title}: ${s.url}` : s.title || s.url;
  }

  // Source labels keep the redaction marker as "[redacted]", the same text as
  // everywhere else in the export; a "(" or ":" right after it is escaped so
  // it can't become a link or a link reference definition.
  function escapeSourceMarkdown(value) {
    return String(value).split(REDACTED).map(escapeMarkdownInline).join(REDACTED)
      .replace(/\[redacted\](?=[(:])/g, `${REDACTED}\\`);
  }

  function sourcesMarkdown(sources) {
    const items = sources.map((s, i) => {
      if (!s.link) return `${i + 1}. ${escapeSourceMarkdown(sourceText(s))}`;
      const dest = s.url.replace(/[\s<>"\\]/g, (c) => encodeURIComponent(c));
      return `${i + 1}. [${escapeSourceMarkdown(s.title || s.url)}](<${dest}>)`;
    });
    return `**Sources**\n\n${items.join('\n')}`;
  }

  function sourcesHtml(sources) {
    const items = sources.map((s) => (s.link
      ? `<li><a href="${escapeHtml(s.url)}" rel="noopener noreferrer">${escapeHtml(s.title || s.url)}</a></li>`
      : `<li>${escapeHtml(sourceText(s))}</li>`));
    return `<p class="label">Sources</p>\n<ol class="sources">${items.join('')}</ol>`;
  }

  function toolResultText(result) {
    if (result == null) return '';
    if (typeof result === 'string') return result;
    if (Array.isArray(result)) {
      return result.map((p) => {
        // Base64 payloads (tool screenshots, files) are unreadable here; JSON keeps them.
        if (p?.type === 'image') return '[image]';
        if (p?.source?.type === 'base64') return `[${p.type ?? 'file'} data omitted]`;
        if (p?.text == null) return stringifyToolInput(p);
        // Search results keep their source: "title — url" above the text.
        const head = [p.title, p.url].filter((v) => typeof v === 'string' && v.trim()).join(' — ');
        return head ? `${head}\n${p.text}` : p.text;
      }).join('\n').trim();
    }
    return stringifyToolInput(result);
  }

  function renderMessageToMarkdown(msg) {
    const parts = Array.isArray(msg.content) ? msg.content
      : typeof msg.text === 'string' ? [{ type: 'text', text: msg.text }] : [];
    const out = [];

    for (const p of parts) {
      const type = p?.type;

      if (type === 'text' && p.text) {
        out.push(p.text.trim());
      } else if (type === 'thinking' && prefs.includeThinking) {
        const t = (p.thinking ?? p.text ?? '').trim();
        if (t) out.push(`> **[thinking]**\n>\n${t.split('\n').map((l) => `> ${l}`).join('\n')}`);
      } else if (type === 'tool_use' && prefs.includeToolUse) {
        const name = p.name ?? 'tool';
        const { json, code } = splitToolInput(p.input);
        const blocks = [`**→ tool_use: ${inlineCode(name)}**`];
        if (json || !code.length) blocks.push(fence(json, 'json'));
        for (const c of code) blocks.push(`${inlineCode(c.key)}:`, fence(c.body, c.lang));
        out.push(blocks.join('\n\n'));
      } else if (type === 'tool_result' && prefs.includeToolUse) {
        const body = toolResultText(p.content ?? p.text);
        if (body) out.push(`**← tool_result${p.is_error ? ' (error)' : ''}**\n\n${fence(body)}`);
      } else if (type === 'image') {
        out.push('*[image]*');
      } else if (p && typeof p === 'object' && !KNOWN_BLOCKS.has(type)) {
        out.push(`*[unsupported content: ${escapeMarkdownInline(unsupportedBlockType(p))}]*`);
      }
    }

    const sources = messageSources(parts);
    if (sources.length) out.push(sourcesMarkdown(sources));

    if (prefs.includeAttachments) {
      const atts = [...(msg.attachments ?? []), ...(msg.files_v2 ?? [])];
      for (const att of atts) {
        const name = escapeMarkdownInline(att.file_name ?? att.name ?? 'attachment');
        const content = att.extracted_content ?? att.content ?? '';
        if (content) {
          out.push(`**📎 attachment: ${name}**\n\n${fence(content)}`);
        } else {
          out.push(`**📎 attachment: ${name}**`);
        }
      }
    }

    return out.join('\n\n').trim();
  }

  function buildMarkdown(thread, meta) {
    const header = [
      `# ${meta.title}`,
      '',
      `- **Exported:** ${new Date().toISOString()}`,
      `- **Exporter:** Claude AI Chat Exporter v${VERSION}`,
      meta.url ? `- **Source:** ${meta.url}` : null,
      meta.selection ? `- **Selection:** ${meta.selection.selected} of ${meta.selection.total} messages` : null,
      meta.redaction ? `- **Redacted:** ${meta.redaction.join(', ')}` : null,
      meta.missed ? `- **Missed:** ${missedText(meta.missed)}` : null,
      meta.extraction ? `- **Read from:** ${meta.extraction} (${extractionNote(meta.extraction)})` : null,
      meta.threadIncomplete ? `- **Thread:** ${THREAD_GAP}` : null,
      '',
      '---',
      '',
    ].filter((l) => l !== null).join('\n');

    const body = thread.map((msg) => {
      if (msg.omitted) return `*[${omittedText(msg)}]*\n`;
      const sender = senderLabel(msg);
      const ts = prefs.includeTimestamps ? formatTimestamp(msg.created_at) : null;
      const heading = ts ? `## ${sender} — ${ts}` : `## ${sender}`;
      const content = renderMessageToMarkdown(msg);
      return `${heading}\n\n${content || '*[empty]*'}\n`;
    }).join('\n---\n\n');

    return `${header}${body}`;
  }

  // Drops every *url / *_url key (preview, thumbnail, signed download URLs)
  // from attachment objects, so a ZIP never stores them (#24).
  function stripUrls(value) {
    if (Array.isArray(value)) return value.map(stripUrls);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value)
      .filter(([k]) => !/url$/i.test(k))
      .map(([k, v]) => [k, stripUrls(v)]));
  }

  // archive: the file goes into a ZIP, so attachment URLs are left out.
  // omit: JSON_FIELDS keys to leave out (#22); empty keeps the raw output.
  function buildJson(thread, meta, data, { archive = false, omit = [] } = {}) {
    const clean = archive ? stripUrls : (v) => v;
    return JSON.stringify(filterJson({
      exporter: { name: 'claude-ai-chat-exporter', version: VERSION },
      exported_at: new Date().toISOString(),
      source_url: meta.url,
      title: meta.title,
      conversation_id: data?.uuid ?? null,
      model: data?.model ?? null,
      ...(meta.selection ? { selection: meta.selection } : {}),
      ...(meta.redaction ? { redaction: meta.redaction } : {}),
      ...(meta.missed ? { missed_messages: meta.missed } : {}),
      ...(meta.extraction ? { extraction: meta.extraction } : {}),
      ...(meta.threadIncomplete ? { thread_incomplete: true } : {}),
      messages: thread.map((m) => (m.omitted ? { omitted: true, count: m.count, from: m.from, to: m.to } : {
        ...(m.position ? { position: m.position } : {}),
        ...(m.missed ? { missed: true } : {}),
        uuid: m.uuid,
        sender: m.sender,
        created_at: m.created_at,
        content: m.content,
        attachments: clean(m.attachments ?? []),
        files: clean(m.files_v2 ?? []),
      })),
    }, omit), null, 2);
  }

  // ---------- redaction and JSON field filter (#22) ----------

  const REDACTED = '[redacted]';
  const REDACT_PATTERNS = [
    ['redactEmails', 'emails', /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g],
    ['redactUrls', 'URLs', /\b(?:https?:\/\/|www\.)[^\s<>"'`]*[^\s<>"'`.,;:!?)\]]/g],
    // North American style: 555-123-4567, (555) 123 4567, +1 555.123.4567,
    // 1-800-555-0199, 18005550199. International: a "+" country code followed
    // by 6-12 digits in 2-5 groups (+44 20 7946 0958, +49 30 901820,
    // +33.1.23.45.67.89, (+44) 20 7946 0958, +44 20 - 7946 0958). An optional "(0)" trunk
    // prefix (+33 (0)1 23 45 67 89) is not counted as a group. Groups may
    // be split by any run of separators. The 8-15 digit count is checked
    // behind the end of the match, so digits after the number ("0958. 2026")
    // just end it early. Requiring the "+" keeps dates, times, versions and
    // bare digit runs out; the lookarounds keep it out of longer tokens.
    // Bare digit runs need care. After a decimal point (2.7182818284) they are
    // left alone, and a bare 10-digit run counts only when its area code
    // starts 2-9, so unix timestamps (1735084800) stay. A comma is no reason to
    // skip: numbers in a comma-separated list are all redacted. Forms with
    // separators, and 11 digits with a leading 1, are always redacted.
    ['redactPhones', 'phone numbers', new RegExp(
      '(?<![\\w+-])(?:(?<!(?<!\\d)\\d{1,9}\\.)|(?!1?\\d{10}(?!\\d)))(?:(?:\\+\\d{1,3}[ .-]?|1[ .-]?)(?:\\(\\d{3}\\)|\\d{3})[ .-]?\\d{3}[ .-]?\\d{4}' +
      '|(?!\\d{10})(?:\\(\\d{3}\\)|\\d{3})[ .-]?\\d{3}[ .-]?\\d{4}|[2-9]\\d{9})(?![\\w-])' +
      '|(?<![\\w+-])(?:\\(\\+[1-9]\\d{0,2}\\)|\\+[1-9]\\d{0,2})(?:[ .-]*\\(0\\))?(?:[ .-]*(?:\\(\\d{1,5}\\)|\\d{1,5})){1,5}' +
      '(?<=\\+(?:[ .()-]*\\d){8,15})(?![\\w-])', 'g')],
  ];

  // One entry per line: /pattern/flags is a regular expression, anything else
  // a literal word or phrase matched in any case. Bad patterns are reported.
  function parseCustomRedactions(text) {
    const patterns = [];
    const invalid = [];
    for (const line of String(text ?? '').split(/\r?\n/)) {
      const entry = line.trim();
      if (!entry) continue;
      const m = entry.match(/^\/(.+)\/([a-z]*)$/);
      try {
        if (m) {
          patterns.push(new RegExp(m[1], `${m[2].replace(/[gy]/g, '')}g`));
        } else {
          const esc = entry.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const pre = /^\w/.test(entry) ? '(?<!\\w)' : '';
          const post = /\w$/.test(entry) ? '(?!\\w)' : '';
          patterns.push(new RegExp(`${pre}${esc}${post}`, 'gi'));
        }
      } catch {
        invalid.push(entry);
      }
    }
    return { patterns, invalid };
  }

  function redactionRules(p = prefs) {
    const builtIn = REDACT_PATTERNS.filter(([key]) => p[key]);
    const custom = parseCustomRedactions(p.redactCustom);
    return {
      patterns: [...builtIn.map(([, , re]) => re), ...custom.patterns],
      labels: [...builtIn.map(([, label]) => label), ...(custom.patterns.length ? [`custom (${custom.patterns.length})`] : [])],
      invalid: custom.invalid,
    };
  }

  // Batch/ZIP file base: redact the unredacted title (before sanitizing, so
  // "+44 20 7946 0958" still matches), sanitize, then always append the chat
  // id prefix so chats whose titles redact to the same text can't collide.
  function redactedFileBase(rawTitle, chatId, rules) {
    const title = rawTitle == null || !rules.patterns.length ? rawTitle : redactText(rawTitle, rules);
    return `${sanitizeFilename(title)}_${String(chatId ?? '').slice(0, 8) || 'chat'}`;
  }

  function redactText(s, rules) {
    let out = String(s);
    for (const re of rules.patterns) {
      re.lastIndex = 0;
      out = out.replace(re, (m) => (m ? REDACTED : m));
    }
    return out;
  }

  // Ids, dates and structural fields are not conversation text; a phone or
  // custom pattern must not turn a uuid or a timestamp into "[redacted]".
  // Tool input is arbitrary user data (a calendar_id can be an email), so
  // nothing under an "input" key is skipped.
  const REDACT_SKIP_KEY = /^(uuid|id|type|sender|version)$|_(uuid|id|at)$|timestamp$/;

  // Redacts every string value (JSON-safe: keys and non-strings untouched).
  function redactValue(v, rules, key = '', free = false) {
    if (typeof v === 'string') return !free && REDACT_SKIP_KEY.test(key) ? v : redactText(v, rules);
    if (Array.isArray(v)) return v.map((x) => redactValue(x, rules, '', free));
    if (!v || typeof v !== 'object') return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactValue(x, rules, k, free || k === 'input')]));
  }

  // Redacts the thread (text, thinking, tool input/output, attachment names
  // and text) and the title/URL once, before any format is rendered, so
  // Markdown, HTML, JSON and ZIP entries all carry the same redacted text.
  // With redaction off the inputs come back unchanged.
  function prepareExport(thread, meta, rules = redactionRules()) {
    if (!rules.patterns.length) return { thread, meta };
    return {
      thread: thread.map((m) => redactValue(m, rules)),
      meta: {
        ...meta,
        title: meta.title == null ? meta.title : redactText(meta.title, rules),
        url: meta.url ? redactText(meta.url, rules) : meta.url,
        redaction: rules.labels,
      },
    };
  }

  // Optional JSON fields. Nothing is omitted by default, which keeps the raw
  // JSON byte-identical to earlier versions (the archival mode).
  const JSON_FIELDS = [
    ['ids', 'IDs (conversation, message, tool)'],
    ['timestamps', 'Timestamps'],
    ['model', 'Model'],
    ['source', 'Source URL'],
    ['attachments', 'Attachments and files'],
    ['thinking', 'Thinking blocks'],
    ['tools', 'Tool use / results'],
  ];
  const ID_KEY = /^(uuid|id)$|_(uuid|id)$/;
  const TIME_KEY = /_at$|timestamp$/;

  function dropKeys(v, re) {
    if (Array.isArray(v)) return v.map((x) => dropKeys(x, re));
    if (!v || typeof v !== 'object') return v;
    return Object.fromEntries(Object.entries(v).filter(([k]) => !re.test(k)).map(([k, x]) => [k, dropKeys(x, re)]));
  }

  function filterJson(doc, omit) {
    const off = new Set((omit ?? []).filter((k) => JSON_FIELDS.some(([f]) => f === k)));
    if (!off.size) return doc;
    const out = { ...doc };
    if (off.has('ids')) delete out.conversation_id;
    if (off.has('timestamps')) delete out.exported_at;
    if (off.has('model')) delete out.model;
    if (off.has('source')) delete out.source_url;
    out.messages = doc.messages.map((m) => {
      if (m.omitted) return m;
      let msg = { ...m };
      if (Array.isArray(msg.content)) {
        msg.content = msg.content.filter((b) => !(off.has('thinking') && b?.type === 'thinking') &&
          !(off.has('tools') && (b?.type === 'tool_use' || b?.type === 'tool_result')));
      }
      if (off.has('attachments')) { delete msg.attachments; delete msg.files; }
      if (off.has('ids')) msg = dropKeys(msg, ID_KEY);
      if (off.has('timestamps')) msg = dropKeys(msg, TIME_KEY);
      return msg;
    });
    // The file says it was filtered, so nobody mistakes it for a raw export.
    out.json_fields = { omitted: JSON_FIELDS.map(([k]) => k).filter((k) => off.has(k)) };
    return out;
  }

  // Minimal md→html: fenced code + paragraphs. Code blocks become placeholder
  // tokens first so blank lines inside them survive the paragraph split; all
  // remaining text goes through escapeHtml.
  // Fences are tokenized line by line in one pass: an opener is a backtick run
  // (3+) plus a backtick-free info string, its closer is the next line equal to
  // that run (with at least one line between); an opener with no closer is text.
  function markdownToHtml(md) {
    const blocks = [];
    const lines = String(md).replace(/\u0000/g, '').split('\n');
    const closers = new Map(); // marker -> { at: line indexes equal to it, next }
    lines.forEach((l, i) => {
      if (!/^`{3,}$/.test(l)) return;
      if (!closers.has(l)) closers.set(l, { at: [], next: 0 });
      closers.get(l).at.push(i);
    });
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^(`{3,})([^`]*)$/);
      const c = m && closers.get(m[1]);
      if (c) {
        while (c.next < c.at.length && c.at[c.next] < i + 2) c.next++;
        if (c.next < c.at.length) {
          const end = c.at[c.next];
          const code = lines.slice(i + 1, end).join('\n');
          blocks.push(`<pre class="code" data-lang="${escapeHtml(m[2].trim())}"><code>${escapeHtml(code)}</code></pre>`);
          out.push(`\n\n\u0000CODE${blocks.length - 1}\u0000\n\n`);
          i = end;
          continue;
        }
      }
      out.push(lines[i]);
    }
    return out.join('\n')
      .split(/\n{2,}/)
      .filter((b) => b.trim())
      .map((b) => {
        const m = b.trim().match(/^\u0000CODE(\d+)\u0000$/);
        return m ? blocks[Number(m[1])] : `<p>${escapeHtml(b).replace(/\n/g, '<br>')}</p>`;
      })
      .join('\n');
  }

  function codeHtml(body, lang = '') {
    return `<pre class="code" data-lang="${escapeHtml(lang)}"><code>${escapeHtml(body)}</code></pre>`;
  }

  // Same blocks and prefs as renderMessageToMarkdown, written as HTML so the
  // export doesn't show the Markdown markup. Message text keeps markdownToHtml.
  function renderMessageToHtml(msg) {
    const parts = Array.isArray(msg.content) ? msg.content
      : typeof msg.text === 'string' ? [{ type: 'text', text: msg.text }] : [];
    const out = [];

    for (const p of parts) {
      const type = p?.type;

      if (msg.missed && type === 'text') {
        // The "could not be copied" note is ours, written as Markdown emphasis.
        out.push(`<p class="placeholder">${escapeHtml(String(p.text ?? '').replace(/^\*|\*$/g, ''))}</p>`);
      } else if (type === 'text' && p.text) {
        out.push(markdownToHtml(p.text.trim()));
      } else if (type === 'thinking' && prefs.includeThinking) {
        const t = (p.thinking ?? p.text ?? '').trim();
        if (t) out.push(`<blockquote class="thinking"><p class="label">Thinking</p>\n${markdownToHtml(t)}</blockquote>`);
      } else if (type === 'tool_use' && prefs.includeToolUse) {
        const name = escapeHtml(p.name ?? 'tool');
        const { json, code } = splitToolInput(p.input);
        const blocks = json || !code.length ? [codeHtml(json, 'json')] : [];
        for (const c of code) blocks.push(`<p class="label"><code>${escapeHtml(c.key)}</code></p>\n${codeHtml(c.body, c.lang)}`);
        out.push(`<details class="tool"><summary>Tool use: <code>${name}</code></summary>\n${blocks.join('\n')}</details>`);
      } else if (type === 'tool_result' && prefs.includeToolUse) {
        const body = toolResultText(p.content ?? p.text);
        const err = p.is_error ? ' error' : '';
        if (body) out.push(`<details class="tool${err}"><summary>Tool result${err ? ' (error)' : ''}</summary>\n${codeHtml(body)}</details>`);
      } else if (type === 'image') {
        out.push('<p class="placeholder">[image]</p>');
      } else if (p && typeof p === 'object' && !KNOWN_BLOCKS.has(type)) {
        out.push(`<p class="placeholder">[unsupported content: ${escapeHtml(unsupportedBlockType(p))}]</p>`);
      }
    }

    const sources = msg.missed ? [] : messageSources(parts);
    if (sources.length) out.push(sourcesHtml(sources));

    if (prefs.includeAttachments) {
      const atts = [...(msg.attachments ?? []), ...(msg.files_v2 ?? [])];
      for (const att of atts) {
        const label = `📎 Attachment: <code>${escapeHtml(att.file_name ?? att.name ?? 'attachment')}</code>`;
        const content = att.extracted_content ?? att.content ?? '';
        if (content) {
          out.push(`<details class="attachment"><summary>${label}</summary>\n${codeHtml(content)}</details>`);
        } else {
          out.push(`<p class="attachment">${label}</p>`);
        }
      }
    }

    return out.filter(Boolean).join('\n');
  }

  function buildHtml(thread, meta) {
    const rows = thread.map((msg) => {
      if (msg.omitted) return `<p class="omitted" role="note">${escapeHtml(omittedText(msg))}</p>`;
      const sender = msg.sender === 'human' ? 'Human' : 'Claude';
      const ts = prefs.includeTimestamps ? formatTimestamp(msg.created_at) : '';
      const html = renderMessageToHtml(msg);
      return `<section class="msg ${sender.toLowerCase()}">
  <header><span class="who">${escapeHtml(senderLabel(msg))}</span>${ts ? `<span class="ts">${escapeHtml(ts)}</span>` : ''}</header>
  <div class="body">${html}</div>
</section>`;
    }).join('\n');

    return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escapeHtml(meta.title)}</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; max-width: 820px; margin: 2rem auto; padding: 0 1rem; }
  h1 { margin: 0 0 .25rem; }
  .meta { color: #888; font-size: 13px; margin-bottom: 2rem; }
  .msg { border: 1px solid color-mix(in srgb, currentColor 15%, transparent); border-radius: 12px; padding: 1rem 1.25rem; margin: 0 0 1rem; }
  .msg.human { background: color-mix(in srgb, currentColor 4%, transparent); }
  .msg header { display: flex; justify-content: space-between; font-weight: 600; margin-bottom: .5rem; }
  .msg .ts { font-weight: 400; color: #888; font-size: 12px; }
  .msg p { margin: 0 0 .75rem; white-space: pre-wrap; }
  .omitted { margin: 0 0 1rem; padding: .4rem 1rem; border: 1px dashed color-mix(in srgb, currentColor 30%, transparent); border-radius: 8px; color: #888; font-style: italic; text-align: center; }
  blockquote.thinking { margin: 0 0 .75rem; padding: .25rem 0 .25rem 1rem; border-left: 3px solid color-mix(in srgb, currentColor 25%, transparent); color: color-mix(in srgb, currentColor 75%, transparent); }
  blockquote.thinking .label, .msg .placeholder { font-style: italic; color: #888; }
  details.tool, details.attachment { margin: 0 0 .75rem; }
  details summary { cursor: pointer; font-weight: 600; }
  details.tool.error summary { color: #c0392b; }
  pre.code { background: #0b1020; color: #d6deeb; padding: .9rem 1rem; border-radius: 8px; overflow-x: auto; font: 12.5px/1.5 ui-monospace,Menlo,monospace; }
  @media (prefers-color-scheme: dark) { body { background: #0f1115; color: #e6e6e6; } }
</style>
<h1>${escapeHtml(meta.title)}</h1>
<div class="meta">Exported ${escapeHtml(new Date().toLocaleString())} · Claude AI Chat Exporter v${VERSION}${meta.selection ? ` · ${meta.selection.selected} of ${meta.selection.total} messages` : ''}${meta.redaction ? ` · redacted: ${escapeHtml(meta.redaction.join(', '))}` : ''}${meta.missed ? ` · ${missedText(meta.missed)}` : ''}${meta.extraction ? ` · read from the ${escapeHtml(meta.extraction)} (${extractionNote(meta.extraction)})` : ''}${meta.url ? ` · <a href="${escapeHtml(meta.url)}">source</a>` : ''}</div>
${meta.threadIncomplete ? `<div class="meta">Thread: ${escapeHtml(THREAD_GAP)}</div>\n` : ''}${rows}
`;
  }

  // ---------- DOM fallback (clipboard interception) ----------

  function groupRole(group) {
    const testId = group.getAttribute?.('data-testid');
    if (testId === 'user-message-actions') return 'human';
    if (testId === 'message-actions') return 'assistant';
    // Legacy markup: only assistant bars carry a feedback button.
    return group.querySelector(SELECTORS.feedbackButton) ? 'assistant' : 'human';
  }

  function getDomMessageGroups() {
    for (const sel of SELECTORS.messageActionsGroups) {
      const groups = Array.from(document.querySelectorAll(sel));
      if (!groups.length) continue;
      // A bar without a copy button that sits before a copyable one is a
      // turn we can't copy: it stays (copyBtn null) and becomes a missed
      // placeholder. Copy-less bars after the last copyable one (e.g. a
      // still-streaming turn) are dropped.
      const items = groups
        .map((group, index) => ({ index, type: groupRole(group), copyBtn: group.querySelector(SELECTORS.copyButton) }));
      let last = items.length - 1;
      while (last >= 0 && !items[last].copyBtn) last--;
      return items.slice(0, last + 1);
    }
    return [];
  }

  function noCopyButtonsMessage(apiStatus, rpcFailures = []) {
    if (!apiStatus) return 'API unavailable and no copy buttons found on page.';
    const hint = apiStatus === 404 && !rpcFailures.length ? ' (scheduled-task chats use a newer API)' : '';
    const rpc = rpcFailures.length ? `, the RPC route failed (${rpcFailures.join(', ')})` : '';
    return `API returned ${apiStatus} for this chat${hint}${rpc} and no copy buttons were found.`;
  }

  function fallbackStatusText(apiStatus, rpcFailures = []) {
    if (!apiStatus) return 'API unavailable — using DOM fallback...';
    return `REST ${apiStatus}${rpcFailures.length ? ', RPC failed' : ''} — using DOM fallback...`;
  }

  async function extractViaDomFallback(statusDiv, apiStatus = null, rpcFailures = []) {
    const items = getDomMessageGroups();
    if (!items.length) throw new Error(noCopyButtonsMessage(apiStatus, rpcFailures));

    if (!navigator.clipboard?.writeText) {
      throw new Error('Clipboard API unavailable — cannot use DOM fallback.');
    }

    // Captures are keyed by item index; writes outside the active item's
    // window are dropped, so a missed copy can't shift later messages.
    const captures = new Array(items.length).fill('');
    let active = -1;
    // Save the page's own writeText descriptor (usually none: the method lives
    // on Clipboard.prototype) so the finally block can put back exactly that.
    const clipboard = navigator.clipboard;
    const ownWrite = Object.getOwnPropertyDescriptor(clipboard, 'writeText');
    clipboard.writeText = async (text) => {
      if (active >= 0 && !captures[active] && typeof text === 'string' && text.trim()) {
        captures[active] = text;
      }
    };

    try {
      for (let i = 0; i < items.length; i++) {
        statusDiv.textContent = `Fallback export ${i + 1}/${items.length}...`;
        if (!items[i].copyBtn) continue;
        active = i;
        items[i].copyBtn.scrollIntoView({ behavior: 'instant', block: 'center' });
        items[i].copyBtn.click();
        const deadline = Date.now() + 1800;
        while (!captures[i] && Date.now() < deadline) await delay(60);
        active = -1;
      }
    } finally {
      active = -1;
      if (ownWrite) Object.defineProperty(clipboard, 'writeText', ownWrite);
      else delete clipboard.writeText;
    }

    // A copy that timed out, or a bar with no copy button, stays in the
    // thread as a placeholder, flagged missed, so the turn order survives and
    // the export can say what is gone.
    return items.map((it, i) => ({
      sender: it.type === 'assistant' ? 'assistant' : 'human',
      created_at: null,
      content: [{ type: 'text', text: captures[i] || `*[message ${i + 1} could not be copied]*` }],
      ...(captures[i] ? {} : { missed: true }),
    }));
  }

  // ---------- title resolution ----------

  // route: the chat the title is for; the page title and heading are only
  // read while the page still shows that chat.
  function resolveTitle(data, route = getRouteFromUrl()) {
    const apiTitle = data?.name?.trim();
    if (apiTitle && !/^new conversation$/i.test(apiTitle)) return apiTitle;
    if (!isRouteOpen(route)) return 'Claude conversation';

    const el = document.querySelector(SELECTORS.conversationTitle);
    const dom = el?.textContent?.trim();
    if (dom && dom !== 'Claude' && !/new conversation/i.test(dom)) return dom;

    if (route?.kind === 'share') {
      const docTitle = document.title.replace(/\s*[-|]\s*Claude\s*$/i, '').trim();
      if (docTitle && docTitle !== 'Claude') return docTitle;
    }

    return 'Claude conversation';
  }

  // ---------- output ----------

  // content: a string, bytes, or an array of Blob parts (buildZip's output).
  function downloadFile(content, filename, mime) {
    const type = typeof content === 'string' ? `${mime};charset=utf-8` : mime;
    const blob = new Blob(Array.isArray(content) ? content : [content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function copyToClipboard(text) {
    try { GM_setClipboard(text, 'text'); return true; }
    catch { /* no-op */ }
    try { return navigator.clipboard.writeText(text).then(() => true).catch(() => false); }
    catch { return false; }
  }

  // ---------- ZIP archive (#24) ----------

  // Dependency-free STORE (no compression) ZIP writer. Entry names are UTF-8
  // (general-purpose flag bit 11). No ZIP64, so the archive is capped well
  // under 4 GB by ZIP_MAX_BYTES.
  const ZIP_MAX_BYTES = 256 * 1024 * 1024;
  const ZIP_FULL_REASON = 'Archive size limit reached.';
  const ZIP_MAX_ENTRIES = 0xffff;
  const ZIP_FILES_REASON = 'Archive file limit reached.';
  // A batch ZIP with less than this left and less than its smallest chat so
  // far counts as full: later chats would only be fetched to be skipped.
  const ZIP_NEARLY_FULL = 64 * 1024;
  // So does one that has skipped this many chats in a row for size: a tiny
  // chat early on can keep the rule above from ever firing.
  const ZIP_SKIP_STREAK = 10;
  const TEXT_EXTS = /\.(txt|md|markdown|csv|tsv|json|jsonl|xml|html?|css|js|ts|py|rb|go|rs|java|c|cpp|h|sh|ya?ml|toml|ini|log|sql)$/i;

  let crcTable = null;
  function crc32(bytes) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
        crcTable[n] = c >>> 0;
      }
    }
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  const utf8 = (s) => new TextEncoder().encode(String(s ?? ''));

  function dosDateTime(d) {
    const year = Math.max(1980, d.getFullYear());
    return {
      time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
      date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
    };
  }

  // entries: [{ name, data: string | Uint8Array }] -> the .zip as an array of
  // Uint8Array parts, in order, for new Blob(parts). Entry bytes are passed
  // through rather than copied into one archive-sized buffer.
  function buildZip(entries, when = new Date()) {
    // The end record keeps the count in 16 bits; more would wrap silently.
    if (entries.length > 0xffff) {
      throw new Error(`ZIP would hold ${entries.length} files; the limit is 65535. Export fewer chats per ZIP.`);
    }
    const { time, date } = dosDateTime(when);
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const entry of entries) {
      const name = utf8(entry.name);
      const data = typeof entry.data === 'string' ? utf8(entry.data) : entry.data;
      const crc = crc32(data);
      const local = new Uint8Array(30 + name.length);
      const lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);       // version needed
      lv.setUint16(6, 0x0800, true);   // UTF-8 names
      lv.setUint16(8, 0, true);        // STORE
      lv.setUint16(10, time, true);
      lv.setUint16(12, date, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, name.length, true);
      lv.setUint16(28, 0, true);
      local.set(name, 30);
      const central = new Uint8Array(46 + name.length);
      const cv = new DataView(central.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);       // version made by
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, time, true);
      cv.setUint16(14, date, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, name.length, true);
      cv.setUint32(42, offset, true);  // extra, comment, disk, attrs stay 0
      central.set(name, 46);
      locals.push(local, data);
      centrals.push(central);
      offset += local.length + data.length;
    }
    const cdSize = centrals.reduce((n, c) => n + c.length, 0);
    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    return [...locals, ...centrals, end];
  }

  // One path segment: no separators, control characters or leading dots, so
  // an entry can't climb out of its folder ("../x") or hide itself.
  function zipEntryName(name, fallback = 'attachment') {
    const raw = String(name ?? '');
    if (!/[^.\s_/\\]/.test(raw)) return fallback;
    const clean = sanitizeFilename(raw).replace(/^[.\s_]+/, '');
    return clean || fallback;
  }

  // Returns a function that makes each full path unique: "a.txt", "a (2).txt".
  function uniqueNamer() {
    const used = new Set();
    return (path) => {
      let candidate = path;
      for (let n = 2; used.has(candidate.toLowerCase()); n++) {
        const m = path.match(/^(.*?)(\.[^./]+)?$/);
        candidate = `${m[1]} (${n})${m[2] ?? ''}`;
      }
      used.add(candidate.toLowerCase());
      return candidate;
    };
  }

  // Attachment files for the exported messages, from what the conversation
  // API already returned. Only inline extracted text can be archived; files
  // without it (images, PDFs without extracted text) are listed as not
  // downloadable. Nothing is fetched, and no URL is copied into the manifest.
  // dir: folder inside the zip; unique: shared uniqueNamer; budget: { left }.
  function collectAttachments(thread, { dir = 'attachments', unique = uniqueNamer(), budget = { left: ZIP_MAX_BYTES } } = {}) {
    const files = [];
    const manifest = [];
    thread.forEach((msg, i) => {
      if (msg.omitted) return;
      const position = msg.position ?? i + 1;
      const atts = [...(msg.attachments ?? []), ...(msg.files_v2 ?? [])];
      for (const att of atts) {
        const original = String(att?.file_name ?? att?.name ?? 'attachment');
        const content = att?.extracted_content ?? att?.content ?? '';
        const item = {
          message: position,
          sender: msg.sender ?? null,
          file_name: original,
          ...(att?.file_type ?? att?.file_kind ? { file_type: att.file_type ?? att.file_kind } : {}),
          ...(Number.isFinite(att?.file_size) ? { file_size: att.file_size } : {}),
        };
        if (typeof content !== 'string' || !content) {
          manifest.push({ ...item, status: 'not downloadable', reason: 'The API response has no file contents for this attachment.' });
          continue;
        }
        const data = utf8(content);
        if (data.length > budget.left) {
          manifest.push({ ...item, status: 'skipped', reason: ZIP_FULL_REASON });
          continue;
        }
        budget.left -= data.length;
        let base = zipEntryName(original);
        if (!TEXT_EXTS.test(base)) base += '.txt';
        const path = unique(`${dir}/${String(position).padStart(3, '0')}_${base}`);
        files.push({ name: path, data });
        manifest.push({ ...item, status: 'included', path, content: 'extracted_text', bytes: data.length });
      }
    });
    return { files, manifest };
  }

  // Attachments a ZIP left out for lack of space (not those it never had).
  function attachmentsLeftOut(manifest) {
    return (manifest ?? []).filter((a) => a.status === 'skipped' && a.reason === ZIP_FULL_REASON).length;
  }

  function attachmentsLeftOutText(n) {
    return `${n} attachment${n === 1 ? '' : 's'} left out for the archive size limit`;
  }

  // A single chat's archive: the export file, its attachments and manifest.json.
  // Returns { parts, leftOut }: the Blob parts and how many attachments did
  // not fit.
  function buildChatZip({ content, filename, thread, meta, data, format }, maxBytes = ZIP_MAX_BYTES) {
    const unique = uniqueNamer();
    const exportName = unique(filename);
    const exportBytes = utf8(content);
    const budget = { left: maxBytes - exportBytes.length };
    const atts = collectAttachments(thread, { unique, budget });
    const leftOut = attachmentsLeftOut(atts.manifest);
    const manifest = {
      exporter: 'claude-ai-chat-exporter',
      version: VERSION,
      exported_at: new Date().toISOString(),
      title: meta.title,
      conversation_id: data?.uuid ?? null,
      source_url: meta.url ?? null,
      ...(meta.extraction ? { extraction: meta.extraction } : {}),
      ...(meta.missed ? { missed_messages: meta.missed } : {}),
      format,
      export_file: exportName,
      ...(leftOut ? { archive_full: true } : {}),
      attachments: atts.manifest,
      note: 'Only attachment text the conversation API returned is included. Entries marked "not downloadable" or "skipped" are not in this archive.',
    };
    const parts = buildZip([
      { name: exportName, data: exportBytes },
      ...atts.files,
      { name: unique('manifest.json'), data: JSON.stringify(manifest, null, 2) },
    ]);
    return { parts, leftOut };
  }

  // ---------- UI ----------

  const IDS = {
    button: 'tyhallcsu-claude-exporter-button',
    panel: 'tyhallcsu-claude-exporter-panel',
    status: 'tyhallcsu-claude-exporter-status',
    usage: 'tyhallcsu-claude-exporter-usage',
    style: 'tyhallcsu-claude-exporter-style',
    select: 'tyhallcsu-claude-exporter-select',
  };

  const LINKS = {
    author: 'https://greasyfork.org/en/users/866731-sharmanhall',
    greasyFork: 'https://greasyfork.org/en/scripts/574914-claude-ai-chat-exporter',
    github: 'https://github.com/tyhallcsu/claude-ai-chat-exporter',
    issues: 'https://github.com/tyhallcsu/claude-ai-chat-exporter/issues',
  };

  const FORMATS = [
    { value: 'markdown', label: 'Markdown' },
    { value: 'json', label: 'JSON' },
    { value: 'html', label: 'HTML' },
  ];

  const TOGGLES = [
    ['includeThinking', 'Include thinking blocks'],
    ['includeToolUse', 'Include tool use / results'],
    ['includeAttachments', 'Include attachments'],
    ['includeTimestamps', 'Include timestamps'],
    ['copyInsteadOfDownload', 'Copy to clipboard (no download)'],
    ['zipArchive', 'Download as ZIP with attachments'],
  ];

  const USAGE_TOGGLES = [
    ['showUsageInline', 'Show under chat composer'],
    ['showUsageInPanel', 'Show in this panel'],
  ];

  // Static stylesheet: no interpolated values. Scoped under our element ids.
  const CSS = `
#tyhallcsu-claude-exporter-button, #tyhallcsu-claude-exporter-panel, #tyhallcsu-claude-exporter-status,
#tyhallcsu-claude-exporter-usage, #tyhallcsu-claude-exporter-select {
  --tce-bg: #0f172a; --tce-fg: #e2e8f0; --tce-muted: #94a3b8; --tce-border: rgba(148,163,184,.22);
  --tce-surface: #1e293b; --tce-accent: #d97757; --tce-accent-fg: #fff; --tce-focus: #60a5fa;
  --tce-ok: #15803d; --tce-err: #b91c1c; --tce-warn: #b45309; --tce-info: #1d4ed8;
  --tce-use-ok: #3b82f6; --tce-use-warn: #d97706; --tce-use-danger: #dc2626;
  font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; box-sizing: border-box;
}
#tyhallcsu-claude-exporter-button *, #tyhallcsu-claude-exporter-panel *, #tyhallcsu-claude-exporter-select * { box-sizing: border-box; }
#tyhallcsu-claude-exporter-button {
  position: fixed; bottom: 18px; right: 18px; z-index: 2147483647; display: flex; gap: 6px;
}
#tyhallcsu-claude-exporter-button .tce-fab {
  display: inline-flex; align-items: center; gap: 7px; padding: 10px 16px; border: 1px solid var(--tce-border);
  border-radius: 999px; background: var(--tce-bg); color: var(--tce-fg); font: 600 13px system-ui, sans-serif;
  cursor: pointer; box-shadow: 0 10px 25px rgba(0,0,0,.25); transition: background .15s, transform .15s, opacity .15s;
}
#tyhallcsu-claude-exporter-button .tce-fab:hover:not(:disabled) { background: var(--tce-surface); transform: translateY(-1px); }
#tyhallcsu-claude-exporter-button .tce-fab:disabled { opacity: .7; cursor: progress; }
#tyhallcsu-claude-exporter-button .tce-fab svg { width: 15px; height: 15px; flex: none; }
#tyhallcsu-claude-exporter-button .tce-gear { padding: 10px 12px; }
#tyhallcsu-claude-exporter-panel {
  position: fixed; bottom: 70px; right: 18px; z-index: 2147483647; width: 290px; max-width: calc(100vw - 36px);
  background: var(--tce-bg); color: var(--tce-fg); border: 1px solid var(--tce-border); border-radius: 14px;
  box-shadow: 0 18px 48px rgba(0,0,0,.4); padding: 14px 16px 12px; animation: tce-in .14s ease-out;
}
#tyhallcsu-claude-exporter-panel .tce-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
#tyhallcsu-claude-exporter-panel .tce-title { margin: 0; font-size: 14px; font-weight: 700; }
#tyhallcsu-claude-exporter-panel .tce-ver { margin-left: 6px; font-size: 11px; font-weight: 500; color: var(--tce-muted); }
#tyhallcsu-claude-exporter-panel .tce-sub { margin-top: 2px; font-size: 12px; color: var(--tce-muted); }
#tyhallcsu-claude-exporter-panel a { color: var(--tce-accent); text-decoration: none; border-radius: 3px; }
#tyhallcsu-claude-exporter-panel a:hover { text-decoration: underline; }
#tyhallcsu-claude-exporter-panel .tce-close {
  width: 26px; height: 26px; border: none; border-radius: 6px; background: transparent; color: var(--tce-muted);
  font-size: 18px; line-height: 1; cursor: pointer;
}
#tyhallcsu-claude-exporter-panel .tce-close:hover { background: var(--tce-surface); color: var(--tce-fg); }
#tyhallcsu-claude-exporter-panel .tce-label { margin: 14px 0 6px; font-size: 11px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; color: var(--tce-muted); }
#tyhallcsu-claude-exporter-panel .tce-seg { display: flex; padding: 3px; gap: 3px; border: 1px solid var(--tce-border); border-radius: 9px; background: var(--tce-surface); }
#tyhallcsu-claude-exporter-panel .tce-seg button {
  flex: 1; padding: 6px 0; border: none; border-radius: 6px; background: transparent; color: var(--tce-fg);
  font: 600 12px system-ui, sans-serif; cursor: pointer; transition: background .15s;
}
#tyhallcsu-claude-exporter-panel .tce-seg button[aria-checked="true"] { background: var(--tce-accent); color: var(--tce-accent-fg); }
#tyhallcsu-claude-exporter-panel .tce-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 5px 0; cursor: pointer; }
#tyhallcsu-claude-exporter-panel .tce-switch {
  appearance: none; -webkit-appearance: none; position: relative; flex: none; width: 32px; height: 18px; margin: 0;
  border-radius: 999px; background: #475569; cursor: pointer; transition: background .15s;
}
#tyhallcsu-claude-exporter-panel .tce-switch::after {
  content: ""; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%;
  background: #fff; transition: transform .15s;
}
#tyhallcsu-claude-exporter-panel .tce-switch:checked { background: var(--tce-accent); }
#tyhallcsu-claude-exporter-panel .tce-switch:checked::after { transform: translateX(14px); }
#tyhallcsu-claude-exporter-panel .tce-foot {
  display: flex; flex-wrap: wrap; gap: 4px 12px; margin-top: 12px; padding-top: 10px;
  border-top: 1px solid var(--tce-border); font-size: 12px;
}
#tyhallcsu-claude-exporter-panel .tce-hint { margin-left: auto; color: var(--tce-muted); font-size: 11px; }
#tyhallcsu-claude-exporter-select {
  position: fixed; bottom: 70px; right: 18px; z-index: 2147483647; width: 420px; max-width: calc(100vw - 36px);
  max-height: calc(100vh - 100px); display: flex; flex-direction: column; gap: 8px;
  background: var(--tce-bg); color: var(--tce-fg); border: 1px solid var(--tce-border); border-radius: 14px;
  box-shadow: 0 18px 48px rgba(0,0,0,.4); padding: 14px 16px 12px; animation: tce-in .14s ease-out;
}
#tyhallcsu-claude-exporter-select .tce-title { margin: 0; font-size: 14px; font-weight: 700; }
:is(#tyhallcsu-claude-exporter-panel, #tyhallcsu-claude-exporter-select) .tce-btn {
  padding: 6px 10px; border: 1px solid var(--tce-border); border-radius: 8px; background: var(--tce-surface);
  color: var(--tce-fg); font: 600 12px system-ui, sans-serif; cursor: pointer;
}
:is(#tyhallcsu-claude-exporter-panel, #tyhallcsu-claude-exporter-select) .tce-btn:disabled { opacity: .5; cursor: not-allowed; }
#tyhallcsu-claude-exporter-select .tce-btn.tce-primary { background: var(--tce-accent); color: var(--tce-accent-fg); border-color: transparent; }
#tyhallcsu-claude-exporter-panel .tce-select-open { width: 100%; margin-top: 8px; }
#tyhallcsu-claude-exporter-select .tce-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
#tyhallcsu-claude-exporter-select .tce-range { flex: 1; min-width: 0; padding: 5px 8px; font: inherit; font-size: 12px; color: inherit; background: transparent; border: 1px solid var(--tce-border); border-radius: 6px; }
#tyhallcsu-claude-exporter-select .tce-list { overflow-y: auto; min-height: 60px; border: 1px solid var(--tce-border); border-radius: 8px; }
#tyhallcsu-claude-exporter-select .tce-msg { display: flex; align-items: flex-start; gap: 8px; padding: 6px 8px; cursor: pointer; border-bottom: 1px solid var(--tce-border); }
#tyhallcsu-claude-exporter-select .tce-msg:last-child { border-bottom: none; }
#tyhallcsu-claude-exporter-select .tce-msg input { margin-top: 2px; flex: none; }
#tyhallcsu-claude-exporter-select .tce-who { flex: none; font-weight: 600; }
#tyhallcsu-claude-exporter-select .tce-snip { min-width: 0; color: var(--tce-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#tyhallcsu-claude-exporter-select .tce-count { color: var(--tce-muted); font-size: 12px; }
#tyhallcsu-claude-exporter-select .tce-count[data-invalid="true"] { color: var(--tce-use-danger); }
#tyhallcsu-claude-exporter-usage {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 2px 14px;
  width: 100%; max-width: 100%; margin: 6px 0 0; padding: 0 10px;
  font: 11px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
  color: color-mix(in srgb, currentColor 65%, transparent);
}
#tyhallcsu-claude-exporter-usage * { box-sizing: border-box; }
:is(#tyhallcsu-claude-exporter-usage, #tyhallcsu-claude-exporter-panel) .tce-u-row {
  display: inline-flex; align-items: center; gap: 6px; white-space: nowrap;
}
:is(#tyhallcsu-claude-exporter-usage, #tyhallcsu-claude-exporter-panel) .tce-u-bar {
  flex: none; width: 56px; height: 4px; border-radius: 999px; overflow: hidden;
  background: color-mix(in srgb, currentColor 22%, transparent);
}
:is(#tyhallcsu-claude-exporter-usage, #tyhallcsu-claude-exporter-panel) .tce-u-fill {
  display: block; height: 100%; border-radius: inherit; background: var(--tce-use-ok);
}
:is(#tyhallcsu-claude-exporter-usage, #tyhallcsu-claude-exporter-panel) .tce-u-pct { font-weight: 600; font-variant-numeric: tabular-nums; }
:is(#tyhallcsu-claude-exporter-usage, #tyhallcsu-claude-exporter-panel) [data-level="warn"] .tce-u-fill { background: var(--tce-use-warn); }
:is(#tyhallcsu-claude-exporter-usage, #tyhallcsu-claude-exporter-panel) [data-level="warn"] .tce-u-pct { color: var(--tce-use-warn); }
:is(#tyhallcsu-claude-exporter-usage, #tyhallcsu-claude-exporter-panel) [data-level="danger"] .tce-u-fill { background: var(--tce-use-danger); }
:is(#tyhallcsu-claude-exporter-usage, #tyhallcsu-claude-exporter-panel) [data-level="danger"] .tce-u-pct { color: var(--tce-use-danger); }
:is(#tyhallcsu-claude-exporter-usage, #tyhallcsu-claude-exporter-panel) .tce-u-org {
  font-weight: 600; max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
:is(#tyhallcsu-claude-exporter-usage, #tyhallcsu-claude-exporter-panel) .tce-u-refresh {
  flex: none; padding: 0 4px; border: none; border-radius: 4px; background: transparent; color: inherit;
  font: inherit; line-height: 1; cursor: pointer;
}
:is(#tyhallcsu-claude-exporter-usage, #tyhallcsu-claude-exporter-panel) .tce-u-refresh:hover:not(:disabled) { color: var(--tce-use-ok); }
:is(#tyhallcsu-claude-exporter-usage, #tyhallcsu-claude-exporter-panel) .tce-u-refresh:disabled { opacity: .5; cursor: progress; }
#tyhallcsu-claude-exporter-panel .tce-token { width: 100%; box-sizing: border-box; margin: 2px 0 6px; padding: 5px 8px; font: inherit; font-size: 12px; color: inherit; background: transparent; border: 1px solid currentColor; border-radius: 6px; opacity: .8; }
#tyhallcsu-claude-exporter-panel .tce-usage { display: grid; gap: 7px; margin-bottom: 6px; }
#tyhallcsu-claude-exporter-panel .tce-usage[hidden] { display: none; }
#tyhallcsu-claude-exporter-panel .tce-u-row { display: grid; grid-template-columns: 1fr auto auto; gap: 3px 6px; font-size: 12px; }
#tyhallcsu-claude-exporter-panel .tce-u-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
#tyhallcsu-claude-exporter-panel .tce-u-bar { grid-row: 2; grid-column: 1 / -1; width: 100%; }
#tyhallcsu-claude-exporter-panel .tce-u-reset, #tyhallcsu-claude-exporter-panel .tce-u-meta { color: var(--tce-muted); font-size: 11px; }
#tyhallcsu-claude-exporter-panel .tce-u-meta { display: flex; align-items: center; justify-content: space-between; }
#tyhallcsu-claude-exporter-button :focus-visible, #tyhallcsu-claude-exporter-panel :focus-visible,
#tyhallcsu-claude-exporter-usage :focus-visible, #tyhallcsu-claude-exporter-select :focus-visible {
  outline: 2px solid var(--tce-focus); outline-offset: 2px;
}
#tyhallcsu-claude-exporter-status {
  position: fixed; top: 12px; right: 12px; z-index: 2147483647; max-width: 360px; padding: 10px 14px;
  border-radius: 10px; background: var(--tce-info); color: #fff; font: 12px/1.45 ui-monospace, Menlo, monospace;
  box-shadow: 0 10px 30px rgba(0,0,0,.25); animation: tce-in .14s ease-out;
}
#tyhallcsu-claude-exporter-status[data-state="success"] { background: var(--tce-ok); }
#tyhallcsu-claude-exporter-status[data-state="error"] { background: var(--tce-err); }
#tyhallcsu-claude-exporter-status[data-state="warning"] { background: var(--tce-warn); }
#tyhallcsu-claude-exporter-status .tce-dismiss { padding: 0 7px; font-size: 14px; line-height: 1.3; }
#tyhallcsu-claude-exporter-status .tce-cancel { margin-left: 10px; padding: 2px 8px; font: inherit; color: inherit; background: rgba(255,255,255,.18); border: 1px solid rgba(255,255,255,.6); border-radius: 6px; cursor: pointer; }
#tyhallcsu-claude-exporter-panel .tce-project { width: 100%; margin: 2px 0 6px; padding: 6px 8px; font: inherit; font-size: 12px; color: inherit; background: var(--tce-surface); border: 1px solid var(--tce-border); border-radius: 6px; cursor: pointer; }
@keyframes tce-in { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
@media (prefers-color-scheme: light) {
  #tyhallcsu-claude-exporter-button, #tyhallcsu-claude-exporter-panel, #tyhallcsu-claude-exporter-select {
    --tce-bg: #ffffff; --tce-fg: #0f172a; --tce-muted: #64748b; --tce-border: rgba(15,23,42,.14);
    --tce-surface: #f1f5f9; --tce-accent: #c15f3c; --tce-focus: #2563eb;
  }
  #tyhallcsu-claude-exporter-panel .tce-switch { background: #cbd5e1; }
  #tyhallcsu-claude-exporter-panel .tce-switch:checked { background: var(--tce-accent); }
}
@media (prefers-reduced-motion: reduce) {
  #tyhallcsu-claude-exporter-button *, #tyhallcsu-claude-exporter-panel, #tyhallcsu-claude-exporter-panel *,
  #tyhallcsu-claude-exporter-status, #tyhallcsu-claude-exporter-panel .tce-switch::after, #tyhallcsu-claude-exporter-select {
    transition: none !important; animation: none !important;
  }
  #tyhallcsu-claude-exporter-button .tce-fab:hover:not(:disabled) { transform: none; }
}
`;

  const EXPORT_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>';

  const ui = { exportBtn: null, exportLabel: null, gear: null, closePanel: null, closeSelect: null, usageBox: null };

  function ensureStyles() {
    if (document.getElementById(IDS.style)) return;
    const style = document.createElement('style');
    style.id = IDS.style;
    style.textContent = CSS;
    (document.head || document.documentElement || document.body).appendChild(style);
  }

  function el(tag, props = {}, attrs = {}) {
    const node = document.createElement(tag);
    Object.assign(node, props);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
  }

  function link(text, href, ariaLabel) {
    return el('a', { textContent: text, href, target: '_blank', rel: 'noopener noreferrer' },
      ariaLabel ? { 'aria-label': ariaLabel } : {});
  }

  function createStatus() {
    // A new status replaces a finished one (an error not dismissed yet, or a
    // success still fading out), so two never stack at the same spot.
    for (let old; (old = document.getElementById(IDS.status)) && old.getAttribute('data-state') != null;) old.remove();
    const status = document.createElement('div');
    status.id = IDS.status;
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    ensureStyles();
    document.body.appendChild(status);
    return status;
  }

  function setStatusState(status, state) {
    status.setAttribute('data-state', state);
    if (state === 'error') {
      status.setAttribute('role', 'alert');
      status.setAttribute('aria-live', 'assertive');
    }
  }

  // Success and progress messages go away after ms. Errors, and warnings
  // about lost or uncopied content, stay until the close button is pressed,
  // so the detail can be read.
  function settleStatus(status, ms) {
    const state = status.getAttribute('data-state');
    if (state !== 'error' && state !== 'warning') { setTimeout(() => status.remove(), ms); return; }
    const dismiss = el('button', { type: 'button', className: 'tce-cancel tce-dismiss', textContent: '×', title: 'Dismiss' },
      { 'aria-label': `Dismiss ${state} message` });
    dismiss.addEventListener('click', () => status.remove());
    status.append(dismiss);
  }

  // One panel or dialog at a time: opening one closes the others.
  function closeOthers(keep) {
    for (const k of ['closePanel', 'closeSelect', 'closeBatch', 'closePreview']) if (k !== keep) ui[k]?.(false);
  }

  // Focus goes back to the control that opened a dialog, or to the gear when
  // that control is gone (the panel's buttons close the panel first).
  function focusOpener(opener) {
    const back = opener && opener !== document.body && opener.isConnected ? opener
      : ui.gear ?? document.getElementById(IDS.button)?.querySelector('.tce-gear');
    back?.focus();
  }

  function setExportingUI(busy) {
    if (!ui.exportBtn) return;
    ui.exportBtn.disabled = busy;
    ui.exportBtn.setAttribute('aria-busy', String(busy));
    ui.exportLabel.textContent = busy ? 'Exporting…' : 'Export';
  }

  function createButton() {
    if (document.getElementById(IDS.button)) return;
    ensureStyles();

    const wrap = el('div', { id: IDS.button });

    const main = el('button', { type: 'button', className: 'tce-fab', title: 'Export Claude Chat (Alt+Shift+E)' },
      { 'aria-label': 'Export chat (Alt+Shift+E)', 'aria-keyshortcuts': 'Alt+Shift+E' });
    const icon = el('span', { innerHTML: EXPORT_ICON }, { 'aria-hidden': 'true' });
    const label = el('span', { textContent: 'Export' });
    main.append(icon, label);
    main.addEventListener('click', () => void startExport());

    const gear = el('button', { type: 'button', className: 'tce-fab tce-gear', textContent: '⚙', title: 'Export options' },
      { 'aria-label': 'Export options', 'aria-haspopup': 'dialog', 'aria-controls': IDS.panel, 'aria-expanded': 'false' });
    gear.addEventListener('click', () => togglePanel());

    ui.gear = gear;
    ui.exportBtn = main;
    ui.exportLabel = label;
    setExportingUI(STATE.isExporting);

    wrap.append(main, gear);
    document.body.appendChild(wrap);
  }

  function togglePanel() {
    const existing = document.getElementById(IDS.panel);
    if (existing) {
      if (ui.closePanel) ui.closePanel();
      else existing.remove();
      return;
    }
    ensureStyles();
    closeOthers('closePanel');

    const panel = el('div', { id: IDS.panel }, {
      role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'tyhallcsu-claude-exporter-title',
    });

    // Header: title + version, author credit, close button.
    const head = el('div', { className: 'tce-head' });
    const headText = el('div');
    const title = el('h2', { className: 'tce-title', id: 'tyhallcsu-claude-exporter-title', textContent: 'Claude Chat Exporter' });
    title.appendChild(el('span', { className: 'tce-ver', textContent: `v${VERSION}` }));
    const sub = el('div', { className: 'tce-sub', textContent: 'by ' });
    sub.appendChild(link('sharmanhall', LINKS.author, 'sharmanhall on Greasy Fork'));
    headText.append(title, sub);
    const closeBtn = el('button', { type: 'button', className: 'tce-close', textContent: '×', title: 'Close' },
      { 'aria-label': 'Close export options' });
    head.append(headText, closeBtn);

    // Format: segmented radio buttons.
    const fmtLabel = el('div', { className: 'tce-label', id: 'tyhallcsu-claude-exporter-fmt', textContent: 'Format' });
    const seg = el('div', { className: 'tce-seg' }, { role: 'radiogroup', 'aria-labelledby': 'tyhallcsu-claude-exporter-fmt' });
    const segBtns = FORMATS.map(({ value, label }) => {
      const b = el('button', { type: 'button', textContent: label }, { role: 'radio', 'data-k': value });
      b.addEventListener('click', () => { savePref('format', value); syncFormat(); });
      return b;
    });
    function syncFormat() {
      for (const b of segBtns) {
        const on = b.getAttribute('data-k') === prefs.format;
        b.setAttribute('aria-checked', String(on));
        b.tabIndex = on ? 0 : -1;
      }
    }
    seg.addEventListener('keydown', (e) => {
      const dir = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!dir) return;
      e.preventDefault();
      const i = FORMATS.findIndex((f) => f.value === prefs.format);
      const next = FORMATS[(i + dir + FORMATS.length) % FORMATS.length].value;
      savePref('format', next);
      syncFormat();
      segBtns.find((b) => b.getAttribute('data-k') === next).focus();
    });
    seg.append(...segBtns);
    syncFormat();

    // Options: toggle switches.
    const optLabel = el('div', { className: 'tce-label', textContent: 'Include' });
    const toggleRow = ([key, text], onChange) => {
      const row = el('label', { className: 'tce-row' });
      const cb = el('input', { type: 'checkbox', className: 'tce-switch', checked: !!prefs[key] },
        { role: 'switch', 'data-k': key, 'aria-label': text });
      cb.addEventListener('change', (e) => { savePref(key, e.target.checked); onChange?.(); });
      row.append(el('span', { textContent: text }), cb);
      return row;
    };
    const opts = el('div');
    opts.append(...TOGGLES.map((t) => toggleRow(t)));

    // Usage: live limits (when enabled and available) + placement toggles.
    const usageLabel = el('div', { className: 'tce-label', textContent: 'Usage' });
    const usageBox = el('div', { className: 'tce-usage', hidden: true },
      { role: 'group', 'aria-label': 'Claude usage limits' });
    const usageOpts = el('div');
    usageOpts.append(...USAGE_TOGGLES.map((t) => toggleRow(t, onUsagePrefChange)));
    ui.usageBox = usageBox;
    syncUsagePanel();

    // Bridge: opt-in, off by default; token comes from the tracker's Settings.
    const bridgeOpts = el('div');
    bridgeOpts.append(toggleRow(['sendUsageToTracker', 'Send usage to the Mac tracker'], onUsagePrefChange));
    const tokenInput = el('input', {
      type: 'password', className: 'tce-token', value: prefs.trackerToken || '',
      placeholder: 'Tracker token (from its Settings)', autocomplete: 'off',
    }, { 'aria-label': 'Tracker token' });
    // Save on every 'input': closing the panel (Escape / outside click) removes
    // the focused input before 'change' can fire, which would drop a paste.
    const saveToken = () => savePref('trackerToken', String(tokenInput.value ?? '').trim());
    tokenInput.addEventListener('input', saveToken);
    tokenInput.addEventListener('change', () => { saveToken(); onUsagePrefChange(); });
    bridgeOpts.append(tokenInput);

    // Footer links.
    const foot = el('div', { className: 'tce-foot' });
    foot.append(
      link('Greasy Fork', LINKS.greasyFork),
      link('GitHub', LINKS.github),
      link('Report issue', LINKS.issues),
      el('span', { className: 'tce-hint', textContent: 'Alt+Shift+E' }),
    );

    const selectBtn = el('button', { type: 'button', className: 'tce-btn tce-select-open', textContent: 'Select messages to export…' },
      { 'aria-haspopup': 'dialog', 'aria-controls': IDS.select });
    selectBtn.addEventListener('click', () => { close(false); void openSelectDialog(); });
    const previewBtn = el('button', { type: 'button', className: 'tce-btn tce-select-open', textContent: 'Preview…' },
      { 'aria-haspopup': 'dialog', 'aria-controls': PREVIEW_ID });
    previewBtn.addEventListener('click', () => { close(false); void openPreviewDialog(); });
    // Redaction and JSON filtering apply to every export, so say when they're on.
    const modeLine = el('div', { className: 'tce-sub tce-mode', textContent: exportModeText(), hidden: !exportModeText() });
    const batchBtn = el('button', { type: 'button', className: 'tce-btn tce-select-open', textContent: 'Batch export…' },
      { 'aria-haspopup': 'dialog', 'aria-controls': BATCH_ID });
    batchBtn.addEventListener('click', () => { close(false); void openBatchDialog(); });

    // Project pages: bulk export every chat in the project (#39).
    const projectBox = el('div');
    if (getProjectIdFromUrl()) {
      const projectBtn = el('button', { type: 'button', className: 'tce-project', textContent: 'Export all chats in this project' });
      projectBtn.addEventListener('click', () => { close(false); void startProjectExport(); });
      projectBox.append(el('div', { className: 'tce-label', textContent: 'Project' }), projectBtn,
        toggleRow(['projectZip', 'Download as one ZIP']));
    }

    panel.append(head, fmtLabel, seg, previewBtn, modeLine, selectBtn, batchBtn, optLabel, opts, projectBox, usageLabel, usageBox, usageOpts, bridgeOpts, foot);

    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(true); }
    };
    const onPointer = (e) => {
      const btnWrap = document.getElementById(IDS.button);
      if (panel.contains(e.target) || btnWrap?.contains(e.target)) return;
      close(false);
    };
    function close(restoreFocus) {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('mousedown', onPointer, true);
      panel.remove();
      ui.closePanel = null;
      ui.usageBox = null;
      ui.gear?.setAttribute('aria-expanded', 'false');
      if (restoreFocus) document.getElementById(IDS.button)?.querySelector('.tce-gear')?.focus();
    }
    closeBtn.addEventListener('click', () => close(true));
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onPointer, true);
    ui.closePanel = () => close(false);

    document.body.appendChild(panel);
    ui.gear?.setAttribute('aria-expanded', 'true');
    (segBtns.find((b) => b.tabIndex === 0) || closeBtn).focus();
  }

  // ---------- selection dialog (#23) ----------

  // Loads the active thread, then lists its messages with checkboxes, a
  // range box, select all / reset and a live count. Export reuses startExport
  // with the already-loaded thread, so nothing is fetched twice.
  async function openSelectDialog() {
    if (document.getElementById(IDS.select)) { ui.closeSelect?.(true); return; }
    if (STATE.isExporting) { notify('An export is already running.'); return; }
    STATE.isExporting = true;
    setExportingUI(true);
    const statusDiv = createStatus();
    let loaded;
    try {
      loaded = await loadThread(statusDiv);
      statusDiv.remove();
    } catch (error) {
      setStatusState(statusDiv, 'error');
      statusDiv.textContent = `Export failed: ${error.message}`;
      notify(`Export failed: ${error.message}`);
      settleStatus(statusDiv, 3500);
      return;
    } finally {
      STATE.isExporting = false;
      setExportingUI(false);
    }
    buildSelectDialog(loaded);
  }

  function buildSelectDialog({ data, thread, url, title: chatTitle, source }) {
    ensureStyles();
    const opener = document.activeElement;
    closeOthers('closeSelect');
    const total = thread.length;
    const selected = new Set(thread.map((_, i) => i));

    const dlg = el('div', { id: IDS.select }, {
      role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'tyhallcsu-claude-exporter-select-title',
    });
    const title = el('h2', { className: 'tce-title', id: 'tyhallcsu-claude-exporter-select-title', textContent: 'Select messages to export' });

    const range = el('input', { type: 'text', className: 'tce-range', placeholder: `Range, e.g. 1-${Math.min(3, total)}, ${total}`, autocomplete: 'off' },
      { 'aria-label': `Message range, 1 to ${total}`, 'aria-describedby': 'tyhallcsu-claude-exporter-select-count' });
    const applyBtn = el('button', { type: 'button', className: 'tce-btn', textContent: 'Apply range' });
    const allBtn = el('button', { type: 'button', className: 'tce-btn', textContent: 'Select all' });
    const resetBtn = el('button', { type: 'button', className: 'tce-btn', textContent: 'Reset' },
      { 'aria-label': 'Reset: clear the selection' });
    const bar = el('div', { className: 'tce-bar' });
    bar.append(range, applyBtn, allBtn, resetBtn);

    const list = el('div', { className: 'tce-list' }, { role: 'group', 'aria-label': 'Messages in the active thread' });
    const boxes = thread.map((msg, i) => {
      const row = el('label', { className: 'tce-msg' });
      const who = `#${i + 1} ${msg.sender === 'human' ? 'Human' : 'Claude'}`;
      const snip = messagePreview(msg);
      const cb = el('input', { type: 'checkbox', checked: true }, { 'aria-label': `${who}: ${snip}` });
      cb.addEventListener('change', () => {
        if (cb.checked) selected.add(i); else selected.delete(i);
        sync();
      });
      row.append(cb, el('span', { className: 'tce-who', textContent: who }), el('span', { className: 'tce-snip', textContent: snip }));
      list.appendChild(row);
      return cb;
    });

    const count = el('div', { className: 'tce-count', id: 'tyhallcsu-claude-exporter-select-count' },
      { role: 'status', 'aria-live': 'polite' });
    const exportBtn = el('button', { type: 'button', className: 'tce-btn tce-primary', textContent: 'Export selected' });
    const cancelBtn = el('button', { type: 'button', className: 'tce-btn', textContent: 'Cancel' });
    const actions = el('div', { className: 'tce-bar' });
    actions.append(exportBtn, cancelBtn);

    function sync(note = '') {
      boxes.forEach((cb, i) => { cb.checked = selected.has(i); });
      const omitted = total - selected.size;
      count.textContent = note || `${selected.size} of ${total} messages selected${omitted ? ` · ${omitted} omitted` : ''}`;
      count.setAttribute('data-invalid', String(!!note));
      exportBtn.disabled = !selected.size;
    }
    function setAll(on) {
      selected.clear();
      if (on) thread.forEach((_, i) => selected.add(i));
      sync();
    }
    function applyRange() {
      const picked = parseRange(range.value, total);
      if (!picked) { sync(`Enter positions or ranges between 1 and ${total}, e.g. 2-5, 8.`); return; }
      selected.clear();
      picked.forEach((i) => selected.add(i));
      sync();
    }

    applyBtn.addEventListener('click', applyRange);
    range.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); applyRange(); }
    });
    allBtn.addEventListener('click', () => setAll(true));
    resetBtn.addEventListener('click', () => { range.value = ''; setAll(false); });
    exportBtn.addEventListener('click', () => {
      if (!selected.size) return;
      const picks = new Set(selected);
      close(true);
      void startExport(undefined, { data, thread, url, title: chatTitle, source, selected: picks });
    });
    cancelBtn.addEventListener('click', () => close(true));

    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(true); }
    };
    function close(restoreFocus) {
      document.removeEventListener('keydown', onKey, true);
      dlg.remove();
      ui.closeSelect = null;
      if (restoreFocus) focusOpener(opener);
    }
    document.addEventListener('keydown', onKey, true);
    ui.closeSelect = close;

    dlg.append(title, bar, list, count, actions);
    sync();
    document.body.appendChild(dlg);
    range.focus();
    return dlg;
  }

  // ---------- batch export dialog (#25) ----------

  const BATCH_ID = 'tyhallcsu-claude-exporter-batch';
  const BATCH_STYLE_ID = 'tyhallcsu-claude-exporter-batch-style';
  const B = `#${BATCH_ID}`;
  const PREVIEW_ID = 'tyhallcsu-claude-exporter-preview';
  const PREVIEW_MAX_CHARS = 200000;
  const PREVIEW_DEBOUNCE_MS = 250;
  const P = `#${PREVIEW_ID}`;
  // Shared by the batch and preview dialogs; the selector is our own constant.
  const dialogCss = (B) => `
${B} {
  --tce-bg: #0f172a; --tce-fg: #e2e8f0; --tce-muted: #94a3b8; --tce-border: rgba(148,163,184,.22);
  --tce-surface: #1e293b; --tce-accent: #d97757; --tce-accent-fg: #fff; --tce-focus: #60a5fa;
  position: fixed; bottom: 70px; right: 18px; z-index: 2147483647; width: 440px; max-width: calc(100vw - 36px);
  max-height: calc(100vh - 100px); display: flex; flex-direction: column; gap: 8px; box-sizing: border-box;
  background: var(--tce-bg); color: var(--tce-fg); border: 1px solid var(--tce-border); border-radius: 14px;
  box-shadow: 0 18px 48px rgba(0,0,0,.4); padding: 14px 16px 12px;
  font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
}
${B} * { box-sizing: border-box; }
${B} .tce-title { margin: 0; font-size: 14px; font-weight: 700; }
${B} .tce-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
${B} .tce-btn { padding: 6px 10px; border: 1px solid var(--tce-border); border-radius: 8px; background: var(--tce-surface); color: var(--tce-fg); font: 600 12px system-ui, sans-serif; cursor: pointer; }
${B} .tce-btn:disabled { opacity: .5; cursor: not-allowed; }
${B} .tce-btn.tce-primary { background: var(--tce-accent); color: var(--tce-accent-fg); border-color: transparent; }
${B} .tce-filter { flex: 1; min-width: 0; padding: 5px 8px; font: inherit; font-size: 12px; color: inherit; background: transparent; border: 1px solid var(--tce-border); border-radius: 6px; }
${B} .tce-list { overflow-y: auto; min-height: 60px; border: 1px solid var(--tce-border); border-radius: 8px; }
${B} .tce-msg { display: flex; align-items: flex-start; gap: 8px; padding: 6px 8px; cursor: pointer; border-bottom: 1px solid var(--tce-border); }
${B} .tce-msg[hidden] { display: none; }
${B} .tce-msg input { margin-top: 2px; flex: none; }
${B} .tce-who { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
${B} .tce-snip { flex: none; color: var(--tce-muted); font-size: 11px; }
${B} .tce-count { color: var(--tce-muted); font-size: 12px; }
${B} .tce-zip-row { display: inline-flex; align-items: center; gap: 6px; margin-left: auto; font-size: 12px; cursor: pointer; }
${B} .tce-zip-row + .tce-zip-row { margin-left: 0; }
${B} .tce-fmt { flex: none; width: auto; padding: 4px 6px; }
${B} .tce-fmt option { color: #0f172a; }
${B} .tce-note { margin: 0; color: #ef4444; font-size: 12px; }
${B} :focus-visible { outline: 2px solid var(--tce-focus); outline-offset: 2px; }
@media (prefers-color-scheme: light) {
  ${B} { --tce-bg: #ffffff; --tce-fg: #0f172a; --tce-muted: #64748b; --tce-border: rgba(15,23,42,.14); --tce-surface: #f1f5f9; --tce-accent: #c15f3c; --tce-focus: #2563eb; }
}
`;
  const BATCH_CSS = dialogCss(B) + dialogCss(P) + `
${P} { width: 560px; }
${P} .tce-info { font-weight: 600; }
${P} .tce-preview { width: 100%; min-height: 180px; flex: 1; resize: vertical; padding: 8px; font: 11.5px/1.45 ui-monospace, Menlo, monospace; color: inherit; background: var(--tce-surface); border: 1px solid var(--tce-border); border-radius: 8px; white-space: pre; }
${P} fieldset { margin: 0; padding: 6px 8px 8px; border: 1px solid var(--tce-border); border-radius: 8px; display: flex; flex-wrap: wrap; gap: 4px 12px; }
${P} fieldset[hidden] { display: none; }
${P} legend { padding: 0 4px; color: var(--tce-muted); font-size: 12px; }
${P} .tce-check { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; cursor: pointer; }
${P} .tce-custom { width: 100%; min-height: 38px; padding: 5px 8px; font: 12px/1.4 ui-monospace, Menlo, monospace; color: inherit; background: transparent; border: 1px solid var(--tce-border); border-radius: 6px; resize: vertical; }
${P} .tce-count[data-invalid="true"] { color: #ef4444; }
`;

  function ensureBatchStyles() {
    ensureStyles();
    if (document.getElementById(BATCH_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = BATCH_STYLE_ID;
    style.textContent = BATCH_CSS;
    (document.head || document.documentElement || document.body).appendChild(style);
  }

  // Lists the open project's chats on /project/<id>, else the recent chats.
  async function listBatchChats() {
    const orgId = getOrgIdFromCookie();
    if (!orgId) throw new Error('No Claude organization found (lastActiveOrg cookie missing). Sign in to claude.ai and reload.');
    const projectId = getProjectIdFromUrl();
    const chats = projectId ? await listProjectChats(orgId, projectId) : await listRecentChats(orgId);
    return { chats, projectId, label: projectId ? projectLabel(projectId) : 'claude_chats' };
  }

  // Indexes of chats whose title contains every word of the query, any case.
  function filterChats(chats, query) {
    const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    return chats.flatMap((c, i) => {
      const name = (c.name || 'Untitled').toLowerCase();
      return words.every((w) => name.includes(w)) ? [i] : [];
    });
  }

  // Lists the chats (read-only GETs), then shows the picker. Export runs on
  // startProjectExport's batch runner with only the checked chats.
  async function openBatchDialog() {
    if (document.getElementById(BATCH_ID)) { ui.closeBatch?.(true); return; }
    if (STATE.isExporting) { notify('An export is already running.'); return; }
    STATE.isExporting = true;
    setExportingUI(true);
    const statusDiv = createStatus();
    statusDiv.textContent = getProjectIdFromUrl() ? 'Listing project chats...' : 'Listing recent chats...';
    let listed;
    try {
      listed = await listBatchChats();
      if (!listed.chats.length) throw new Error('No chats found.');
      statusDiv.remove();
    } catch (error) {
      setStatusState(statusDiv, 'error');
      statusDiv.textContent = `Batch export failed: ${error.message}`;
      notify(`Batch export failed: ${error.message}`);
      settleStatus(statusDiv, 3500);
      return;
    } finally {
      STATE.isExporting = false;
      setExportingUI(false);
    }
    buildBatchDialog(listed);
  }

  function buildBatchDialog({ chats, projectId, label }) {
    ensureBatchStyles();
    const opener = document.activeElement;
    closeOthers('closeBatch');
    const total = chats.length;
    const selected = new Set();
    let shown = chats.map((_, i) => i);

    const dlg = el('div', { id: BATCH_ID }, {
      role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': `${BATCH_ID}-title`,
    });
    const title = el('h2', { className: 'tce-title', id: `${BATCH_ID}-title`,
      textContent: projectId ? `Batch export: ${label}` : 'Batch export recent chats' });

    const filter = el('input', { type: 'search', className: 'tce-filter', placeholder: 'Filter by title', autocomplete: 'off' },
      { 'aria-label': 'Filter chats by title', 'aria-controls': `${BATCH_ID}-list`, 'aria-describedby': `${BATCH_ID}-count` });
    const allBtn = el('button', { type: 'button', className: 'tce-btn', textContent: 'Select all' },
      { 'aria-label': 'Select all shown chats' });
    const noneBtn = el('button', { type: 'button', className: 'tce-btn', textContent: 'Select none' },
      { 'aria-label': 'Clear the shown chats' });
    const bar = el('div', { className: 'tce-bar' });
    bar.append(filter, allBtn, noneBtn);

    // A list cut short (a failed page, the page cap) says so above the list.
    const gap = chats.incomplete ? chats.incompleteReason : null;
    const note = gap && el('p', { className: 'tce-note', id: `${BATCH_ID}-note`, textContent: `List incomplete: ${gap}` });
    const list = el('div', { className: 'tce-list', id: `${BATCH_ID}-list` },
      { role: 'group', 'aria-label': projectId ? 'Chats in this project' : 'Recent chats',
        ...(note ? { 'aria-describedby': note.id } : {}) });
    const rows = chats.map((chat, i) => {
      const row = el('label', { className: 'tce-msg' });
      const name = chat.name || 'Untitled';
      const when = formatTimestamp(chat.updated) ?? '';
      const cb = el('input', { type: 'checkbox', checked: false },
        { 'aria-label': when ? `${name}, ${when}` : name });
      cb.addEventListener('change', () => {
        if (cb.checked) selected.add(i); else selected.delete(i);
        sync();
      });
      row.append(cb, el('span', { className: 'tce-who', textContent: name }), el('span', { className: 'tce-snip', textContent: when }));
      list.appendChild(row);
      return { row, cb };
    });

    const count = el('div', { className: 'tce-count', id: `${BATCH_ID}-count` },
      { role: 'status', 'aria-live': 'polite' });
    const exportBtn = el('button', { type: 'button', className: 'tce-btn tce-primary', textContent: 'Export selected' });
    const cancelBtn = el('button', { type: 'button', className: 'tce-btn', textContent: 'Cancel' });
    // Same preference as project export's "Download as one ZIP" (#24).
    const zipBox = el('input', { type: 'checkbox', className: 'tce-zip', checked: !!prefs.projectZip });
    zipBox.addEventListener('change', () => savePref('projectZip', zipBox.checked));
    const zipRow = el('label', { className: 'tce-zip-row' });
    zipRow.append(zipBox, el('span', { textContent: 'Download as one ZIP' }));
    // Destination format, shared with the panel's Format pref (#25).
    const fmtSelect = el('select', { className: 'tce-filter tce-fmt' }, { 'aria-label': 'Export format' });
    for (const { value, label: text } of FORMATS) {
      fmtSelect.appendChild(el('option', { value, textContent: text, selected: value === prefs.format }));
    }
    fmtSelect.value = prefs.format;
    fmtSelect.addEventListener('change', () => savePref('format', fmtSelect.value));
    const fmtRow = el('label', { className: 'tce-zip-row' });
    fmtRow.append(el('span', { textContent: 'Format' }), fmtSelect);
    const actions = el('div', { className: 'tce-bar' });
    actions.append(exportBtn, cancelBtn, fmtRow, zipRow);

    function sync() {
      const visible = new Set(shown);
      rows.forEach(({ row, cb }, i) => { cb.checked = selected.has(i); row.hidden = !visible.has(i); });
      count.textContent = `${selected.size} of ${total} chats selected` +
        (shown.length < total ? ` · ${shown.length} shown` : '');
      exportBtn.disabled = !selected.size;
    }
    function setShown(on) {
      for (const i of shown) { if (on) selected.add(i); else selected.delete(i); }
      sync();
    }

    filter.addEventListener('input', () => { shown = filterChats(chats, filter.value); sync(); });
    filter.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
    allBtn.addEventListener('click', () => setShown(true));
    noneBtn.addEventListener('click', () => setShown(false));
    exportBtn.addEventListener('click', () => {
      if (!selected.size) return;
      const picks = chats.filter((_, i) => selected.has(i));
      // startProjectExport reads the flag off the chat list for the manifest.
      if (gap) Object.assign(picks, { incomplete: true, incompleteReason: gap });
      close(true);
      void startProjectExport(fmtSelect.value || prefs.format,
        { chats: picks, projectId, label, all: picks.length === chats.length });
    });
    cancelBtn.addEventListener('click', () => close(true));

    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(true); }
    };
    function close(restoreFocus) {
      document.removeEventListener('keydown', onKey, true);
      dlg.remove();
      ui.closeBatch = null;
      if (restoreFocus) focusOpener(opener);
    }
    document.addEventListener('keydown', onKey, true);
    ui.closeBatch = close;

    dlg.append(title, bar, ...(note ? [note] : []), list, count, actions);
    sync();
    document.body.appendChild(dlg);
    filter.focus();
    return dlg;
  }

  // ---------- export preview (#22) ----------

  function formatBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  }

  // '' when every export is raw; otherwise which redaction / JSON filter is on.
  function exportModeText(p = prefs) {
    const rules = redactionRules(p);
    const omit = (p.jsonOmit ?? []).filter((k) => JSON_FIELDS.some(([f]) => f === k));
    return [
      rules.labels.length ? `Redacting ${rules.labels.join(', ')}` : '',
      omit.length ? `JSON omits ${omit.join(', ')}` : '',
    ].filter(Boolean).join(' · ');
  }

  // Loads the active thread (same routes as Export), then shows the export
  // in the chosen format, read-only, with redaction and JSON field controls.
  // Nothing leaves the page; Download / Copy run the normal export.
  async function openPreviewDialog() {
    if (document.getElementById(PREVIEW_ID)) { ui.closePreview?.(true); return; }
    if (STATE.isExporting) { notify('An export is already running.'); return; }
    STATE.isExporting = true;
    setExportingUI(true);
    const statusDiv = createStatus();
    let loaded;
    try {
      loaded = await loadThread(statusDiv);
      statusDiv.remove();
    } catch (error) {
      setStatusState(statusDiv, 'error');
      statusDiv.textContent = `Preview failed: ${error.message}`;
      notify(`Preview failed: ${error.message}`);
      settleStatus(statusDiv, 3500);
      return;
    } finally {
      STATE.isExporting = false;
      setExportingUI(false);
    }
    buildPreviewDialog(loaded);
  }

  function buildPreviewDialog({ data, thread, url, title: chatTitle, source }) {
    ensureBatchStyles();
    const opener = document.activeElement;
    closeOthers('closePreview');
    const dlg = el('div', { id: PREVIEW_ID }, {
      role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': `${PREVIEW_ID}-title`,
    });
    const title = el('h2', { className: 'tce-title', id: `${PREVIEW_ID}-title`, textContent: 'Export preview' });
    const info = el('div', { className: 'tce-info', id: `${PREVIEW_ID}-info` }, { role: 'status', 'aria-live': 'polite' });
    const mode = el('div', { className: 'tce-count', id: `${PREVIEW_ID}-mode` });

    const fmtSelect = el('select', { className: 'tce-filter tce-fmt' }, { 'aria-label': 'Export format' });
    for (const { value, label: text } of FORMATS) {
      fmtSelect.appendChild(el('option', { value, textContent: text, selected: value === prefs.format }));
    }
    fmtSelect.value = prefs.format;
    fmtSelect.addEventListener('change', () => { savePref('format', fmtSelect.value); render(); });
    const fmtRow = el('label', { className: 'tce-zip-row' });
    fmtRow.append(el('span', { textContent: 'Format' }), fmtSelect);

    const text = el('textarea', { className: 'tce-preview', readOnly: true, rows: 14, spellcheck: false },
      { 'aria-label': 'Export preview (read-only)', 'aria-describedby': `${PREVIEW_ID}-info ${PREVIEW_ID}-mode` });

    const check = (label, on, onChange) => {
      const row = el('label', { className: 'tce-check' });
      const cb = el('input', { type: 'checkbox', checked: !!on });
      cb.addEventListener('change', () => { onChange(cb.checked); render(); });
      row.append(cb, el('span', { textContent: label }));
      return row;
    };

    const redact = el('fieldset');
    redact.append(el('legend', { textContent: 'Redact (replaced with [redacted])' }),
      ...REDACT_PATTERNS.map(([key, label]) => check(label[0].toUpperCase() + label.slice(1), prefs[key], (v) => savePref(key, v))));
    const custom = el('textarea', { className: 'tce-custom', value: prefs.redactCustom || '', rows: 2, spellcheck: false,
      placeholder: 'Custom words, or /regex/flags, one per line' }, { 'aria-label': 'Custom words or regular expressions to redact, one per line' });
    // Typing re-renders once it pauses; the whole chat is redacted each time.
    let renderTimer = null;
    custom.addEventListener('input', () => {
      savePref('redactCustom', String(custom.value ?? ''));
      clearTimeout(renderTimer);
      renderTimer = setTimeout(render, PREVIEW_DEBOUNCE_MS);
    });
    // Leaving the box doesn't wait for the pause: no unredacted text lingers.
    custom.addEventListener('change', () => { if (renderTimer != null) render(); });
    redact.append(custom);

    const fields = el('fieldset');
    fields.append(el('legend', { textContent: 'JSON fields to include' }),
      ...JSON_FIELDS.map(([key, label]) => check(label, !(prefs.jsonOmit ?? []).includes(key), (on) => {
        const rest = (prefs.jsonOmit ?? []).filter((k) => k !== key);
        savePref('jsonOmit', on ? rest : [...rest, key]);
      })));

    const note = el('div', { className: 'tce-count',
      textContent: 'Automatic redaction can miss things. Check the preview before you share it.' });
    const downloadBtn = el('button', { type: 'button', className: 'tce-btn tce-primary', textContent: 'Download' });
    const copyBtn = el('button', { type: 'button', className: 'tce-btn', textContent: 'Copy' });
    const closeBtn = el('button', { type: 'button', className: 'tce-btn', textContent: 'Close' });
    const actions = el('div', { className: 'tce-bar' });
    actions.append(downloadBtn, copyBtn, closeBtn, fmtRow);

    // Same steps as startExport, so the preview is the file (bar the export time).
    function render() {
      clearTimeout(renderTimer);
      renderTimer = null;
      const format = fmtSelect.value || prefs.format;
      const rules = redactionRules();
      const missed = thread.filter((m) => m.missed).length;
      const prepared = prepareExport(thread, {
        title: chatTitle, url, ...(missed ? { missed } : {}),
        ...(thread.incomplete ? { threadIncomplete: true } : {}),
        ...extractionMeta(data, source),
      }, rules);
      const { content } = renderExport(prepared.thread, prepared.meta, data, format);
      // A multi-MB textarea is slow to lay out, so only the start is shown.
      // Download and Copy render the full export again.
      let shown = content;
      if (content.length > PREVIEW_MAX_CHARS) {
        const cut = PREVIEW_MAX_CHARS - (/[\uD800-\uDBFF]/.test(content[PREVIEW_MAX_CHARS - 1]) ? 1 : 0);
        shown = content.slice(0, cut);
      }
      text.value = shown;
      const name = FORMATS.find((f) => f.value === format)?.label ?? format;
      const n = thread.length;
      info.textContent = `${name} · ${n} message${n === 1 ? '' : 's'} · ${formatBytes(utf8(content).length)}` +
        (source ? ` · source: ${source}` : '') + (missed ? ` · ${missedText(missed)}` : '') +
        (thread.incomplete ? ` · ${THREAD_GAP_SHORT}` : '') +
        (shown === content ? '' : ` · preview truncated to the first ${formatBytes(utf8(shown).length)}; Download and Copy export everything`);
      const omit = (prefs.jsonOmit ?? []).filter((k) => JSON_FIELDS.some(([f]) => f === k));
      mode.textContent = [
        rules.labels.length ? `Redaction: ${rules.labels.join(', ')}` : 'Redaction: off',
        format === 'json' ? (omit.length ? `JSON: filtered, omits ${omit.join(', ')}` : 'JSON: raw, all fields') : '',
        rules.invalid.length ? `Skipped invalid pattern${rules.invalid.length === 1 ? '' : 's'}: ${rules.invalid.join(', ')}` : '',
      ].filter(Boolean).join(' · ');
      mode.setAttribute('data-invalid', String(!!rules.invalid.length));
      fields.hidden = format !== 'json';
    }

    const run = (action) => {
      const format = fmtSelect.value || prefs.format;
      close(true);
      void startExport(format, { data, thread, url, title: chatTitle, source }, { action });
    };
    downloadBtn.addEventListener('click', () => run('download'));
    copyBtn.addEventListener('click', () => run('copy'));
    closeBtn.addEventListener('click', () => close(true));

    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(true); }
    };
    function close(restoreFocus) {
      clearTimeout(renderTimer);
      document.removeEventListener('keydown', onKey, true);
      dlg.remove();
      ui.closePreview = null;
      if (restoreFocus) focusOpener(opener);
    }
    document.addEventListener('keydown', onKey, true);
    ui.closePreview = close;

    dlg.append(title, info, mode, text, redact, fields, note, actions);
    render();
    document.body.appendChild(dlg);
    text.focus();
    return dlg;
  }

  // ---------- usage UI ----------

  function usageRefreshButton() {
    const btn = el('button', { type: 'button', className: 'tce-u-refresh', textContent: '↻', title: 'Refresh usage' },
      { 'aria-label': 'Refresh usage limits' });
    btn.addEventListener('click', () => {
      btn.disabled = true;
      void refreshUsage(true);
    });
    return btn;
  }

  function buildUsageRow(row) {
    const reset = formatReset(row.resetsAt);
    const known = row.percent !== null;
    const title = `${row.label}: ${known ? `${row.percent}% used` : 'usage unknown'}${row.resetsAt ? ` · resets ${formatTimestamp(row.resetsAt)}` : ''}`;
    const node = el('span', { className: 'tce-u-row', title },
      { 'data-limit': row.key, 'data-level': known ? usageLevel(row.percent, row.severity) : 'normal' });
    const bar = el('span', { className: 'tce-u-bar' }, {
      role: 'progressbar', 'aria-label': `${row.label} usage`,
      'aria-valuemin': '0', 'aria-valuemax': '100',
      ...(known ? { 'aria-valuenow': String(row.percent) } : {}),
    });
    const fill = el('span', { className: 'tce-u-fill' });
    fill.style.width = `${known ? row.percent : 0}%`;
    bar.appendChild(fill);
    node.append(
      el('span', { className: 'tce-u-label', textContent: row.label }), bar,
      el('span', { className: 'tce-u-pct', textContent: known ? `${row.percent}%` : '—' }),
    );
    if (reset) node.appendChild(el('span', { className: 'tce-u-reset', textContent: reset }));
    return node;
  }

  // Rows for every org: with 2+ orgs each block gets a compact name header.
  function buildUsageNodes() {
    const groups = USAGE.groups ?? [];
    if (groups.length < 2) return (USAGE.rows ?? []).map(buildUsageRow);
    return groups.flatMap((g, i) => [
      el('span', { className: 'tce-u-org', textContent: g.name || `Organization ${i + 1}`, title: g.name || g.orgId }),
      ...g.rows.map(buildUsageRow),
    ]);
  }

  // The strip goes right after the composer's fieldset.
  function findComposerAnchor() {
    const input = document.querySelector(SELECTORS.chatInput);
    if (!input) return null;
    return input.closest?.('fieldset') ?? input.parentElement ?? null;
  }

  // Keeps at most one strip, attached after the composer. With refill=false
  // (the re-attach path) an already placed strip is left untouched.
  function syncUsageStrip(refill = true) {
    const existing = document.getElementById(IDS.usage);
    const anchor = prefs.showUsageInline && USAGE.rows?.length ? findComposerAnchor() : null;
    if (!anchor) {
      existing?.remove();
      return null;
    }
    ensureStyles();
    const strip = existing ?? el('div', { id: IDS.usage }, { role: 'group', 'aria-label': 'Claude usage limits' });
    if (refill || !existing) {
      strip.title = `Claude usage limits · updated ${formatAgo(Date.now() - USAGE.fetchedAt)}`;
      strip.replaceChildren(...buildUsageNodes(), usageRefreshButton());
    }
    if (anchor.nextElementSibling !== strip) anchor.after(strip);
    return strip;
  }

  function syncUsagePanel() {
    const box = ui.usageBox;
    if (!box) return;
    const rows = prefs.showUsageInPanel && USAGE.rows?.length ? USAGE.rows : [];
    box.hidden = !rows.length;
    if (!rows.length) { box.replaceChildren(); return; }
    const meta = el('div', { className: 'tce-u-meta' });
    meta.append(
      el('span', { textContent: `updated ${formatAgo(Date.now() - USAGE.fetchedAt)}` }),
      usageRefreshButton(),
    );
    box.replaceChildren(...buildUsageNodes(), meta);
  }

  // Usage UI is best-effort: a render failure must never reach the exporter.
  function renderUsage() {
    try {
      syncUsageStrip();
      syncUsagePanel();
    } catch (e) {
      debug('usage render failed:', e?.message ?? e);
    }
  }

  function onUsagePrefChange() {
    renderUsage();
    if (usageEnabled() && !USAGE.rows) void refreshUsage();
  }

  function usageTick() {
    if (document.visibilityState === 'hidden') return;
    if (Date.now() - USAGE.lastAttempt >= USAGE_REFRESH_MS) void refreshUsage();
    else renderUsage(); // keeps "resets in" / "updated" text current
  }

  // The SPA re-renders the composer on navigation; re-attach the strip.
  function observeComposer() {
    if (typeof MutationObserver !== 'function') return;
    let timer = null;
    new MutationObserver(() => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        try { syncUsageStrip(false); } catch (e) { debug('usage re-attach failed:', e?.message ?? e); }
      }, USAGE_REATTACH_MS);
    }).observe(document.body, { childList: true, subtree: true });
  }

  function initUsage() {
    void refreshUsage();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'hidden') void refreshUsage();
    });
    setInterval(usageTick, USAGE_TICK_MS);
    observeComposer();
  }

  // ---------- main ----------

  // Callers pass the thread and meta through prepareExport first (#22).
  function renderExport(thread, meta, data, format, { archive = false, omit = prefs.jsonOmit } = {}) {
    if (format === 'json') return { content: buildJson(thread, meta, data, { archive, omit }), ext: 'json', mime: 'application/json' };
    if (format === 'html') return { content: buildHtml(thread, meta), ext: 'html', mime: 'text/html' };
    return { content: buildMarkdown(thread, meta), ext: 'md', mime: 'text/markdown' };
  }

  function projectLabel(projectId) {
    const docTitle = String(document.title ?? '').replace(/\s*[-|]\s*Claude\s*$/i, '').trim();
    return docTitle && docTitle !== 'Claude' ? docTitle : `claude_project_${projectId.slice(0, 8)}`;
  }

  // Bulk export of every chat in the open project (#39), on the batch runner
  // (#25): sequential, rate-limited GETs, one file per chat plus a JSON
  // manifest, a Cancel button, and per-chat errors that don't stop the batch.
  // Always downloads; the clipboard option doesn't apply to many files.
  // picked: { chats, projectId, label, all } from the batch dialog (#25);
  // all: every listed chat was picked. Without it the open project's chats
  // are listed and all of them exported.
  // zipBudget, zipEntryLimit: archive byte and file limits (tests pass small ones).
  async function startProjectExport(formatOverride, picked = null,
    { zipBudget = ZIP_MAX_BYTES, zipEntryLimit = ZIP_MAX_ENTRIES } = {}) {
    if (STATE.isExporting) { notify('An export is already running.'); return null; }
    STATE.isExporting = true;
    const kind = picked ? 'Batch' : 'Project';
    const statusDiv = createStatus();
    const text = el('span', { textContent: picked ? 'Starting batch export...' : 'Listing project chats...' });
    const ctl = { cancelled: false };
    const cancelBtn = el('button', { type: 'button', className: 'tce-cancel', textContent: 'Cancel' },
      { 'aria-label': `Cancel ${kind.toLowerCase()} export` });
    cancelBtn.addEventListener('click', () => {
      ctl.cancelled = true;
      cancelBtn.disabled = true;
      text.textContent = 'Cancelling after the current chat...';
    });
    statusDiv.append(text, cancelBtn);
    setExportingUI(true);
    const format = formatOverride ?? prefs.format;
    const rules = redactionRules();
    const redactName = (n) => (n == null || !rules.patterns.length ? n : redactText(n, rules));
    let manifest = null;

    try {
      const projectId = picked ? (picked.projectId ?? null) : getProjectIdFromUrl();
      let chats = picked?.chats;
      if (!chats) {
        if (!projectId) throw new Error('Open a project to export its chats.');
        const orgId = getOrgIdFromCookie();
        if (!orgId) throw new Error('No Claude organization found (lastActiveOrg cookie missing). Sign in to claude.ai and reload.');
        chats = await listProjectChats(orgId, projectId);
        if (!chats.length) throw new Error('This project has no chats to export.');
      }
      const listGap = chats.incomplete ? chats.incompleteReason : null;
      // A gap in the list only matters to the status when the batch meant
      // the whole list; chats the user picked are all there. The manifest
      // always records it.
      const listWarn = picked && !picked.all ? null : listGap;
      if (!chats.length) throw new Error('No chats selected.');
      const stamp = datestamp();
      const total = chats.length;
      let failed = 0;
      // One ZIP (#24): files are collected here and downloaded once at the end.
      const names = uniqueNamer();
      // full: the reason the archive stopped the batch, or null; smallest:
      // the smallest chat file added so far; streak: chats skipped for size
      // in a row.
      const zip = prefs.projectZip
        ? { entries: [], unique: uniqueNamer(), budget: { left: zipBudget }, full: null, smallest: Infinity, streak: 0 }
        : null;
      // Stops the batch: later chats stay unfetched and are listed skipped.
      const fillZip = (reason) => { zip.full = reason; ctl.cancelled = true; };

      const { results, cancelled } = await runBatch(chats, async (chat, i) => {
        if (!ctl.cancelled) {
          text.textContent = `Exporting chat ${i + 1} of ${total}${failed ? ` (${failed} failed)` : ''}...`;
        }
        const data = await fetchProjectChat(chat.id);
        // A REST failure that still gave messages was read over RPC, so the
        // file is labelled like a single export of that chat.
        const extraction = extractionMeta(data, STATE.chatApiStatus ? RPC_SOURCE : null);
        const rawThread = buildActiveThread(data);
        if (!rawThread.length) throw new Error('No messages were captured.');
        const rawTitle = (data.name?.trim() && !/^new conversation$/i.test(data.name.trim()))
          ? data.name.trim() : (chat.name || 'Claude conversation');
        const gap = rawThread.incomplete ? { threadIncomplete: true } : {};
        const { thread, meta } = prepareExport(rawThread, {
          title: rawTitle, url: `https://claude.ai/chat/${chat.id}`, ...extraction, ...gap,
        }, rules);
        const { content, ext, mime } = renderExport(thread, meta, data, format, { archive: !!zip });
        // The id prefix keeps same-title chats from overwriting each other.
        const base = redactedFileBase(rawTitle, chat.id, rules);
        if (zip) {
          const bytes = new TextEncoder().encode(content);
          // A chat too big for what is left is skipped alone; smaller later
          // chats may still fit, unless ZIP_SKIP_STREAK chats in a row didn't.
          if (bytes.length > zip.budget.left) {
            if (++zip.streak >= ZIP_SKIP_STREAK && i + 1 < total) fillZip(ZIP_FULL_REASON);
            return { skipped: ZIP_FULL_REASON };
          }
          const filename = zip.unique(`${base}.${ext}`);
          const budget = { left: zip.budget.left - bytes.length };
          const atts = collectAttachments(thread, { dir: `${base}_attachments`, unique: zip.unique, budget });
          // One entry stays free for manifest.json. A chat whose files don't
          // fit is left out, and nothing later can fit either.
          if (zip.entries.length + 1 + atts.files.length + 1 > zipEntryLimit) {
            fillZip(ZIP_FILES_REASON);
            return { skipped: ZIP_FILES_REASON };
          }
          zip.budget.left = budget.left;
          zip.streak = 0;
          zip.smallest = Math.min(zip.smallest, bytes.length);
          zip.entries.push({ name: filename, data: bytes }, ...atts.files);
          // Only a chat left out makes the archive full: after the last chat
          // there is nothing left to stop.
          const more = i + 1 < total;
          if (more && zip.entries.length + 1 >= zipEntryLimit) fillZip(ZIP_FILES_REASON);
          else if (more && zip.budget.left < Math.min(ZIP_NEARLY_FULL, zip.smallest)) fillZip(ZIP_FULL_REASON);
          return { filename, messages: thread.length, attachments: atts.manifest, ...extraction, ...gap };
        }
        const filename = names(`${base}_${stamp}.${ext}`);
        downloadFile(content, filename, mime);
        return { filename, messages: thread.length, ...extraction, ...gap };
      }, {
        ctl,
        onProgress: (rs) => { failed = rs.filter((r) => !r.ok).length; },
      });

      // stopped: the archive filled up and ended the batch; full: at least
      // one chat was left out for size.
      const stopped = !!zip?.full;
      // chatsFull: a chat was left out; attachments left out for space make
      // the archive full too.
      const chatsFull = stopped || results.some((r) => r.ok && r.value.skipped);
      const leftOut = results.reduce((n, r) => n + (r.ok ? attachmentsLeftOut(r.value.attachments) : 0), 0);
      const full = chatsFull || leftOut > 0;
      const exported = results.filter((r) => r.ok && !r.value.skipped).length;
      const gaps = results.filter((r) => r.ok && r.value.threadIncomplete).length;
      manifest = {
        exporter: 'claude-ai-chat-exporter',
        version: VERSION,
        project_uuid: projectId,
        source: picked ? 'selection' : 'project',
        exported_at: new Date().toISOString(),
        format,
        total,
        exported,
        failed,
        cancelled: cancelled && !stopped,
        ...(full ? { archive_full: true } : {}),
        ...(listGap ? { incomplete: true, incomplete_reason: listGap } : {}),
        ...(rules.patterns.length ? { redaction: rules.labels } : {}),
        chats: chats.map((chat, i) => {
          const r = results[i];
          const name = redactName(chat.name);
          if (!r) return { uuid: chat.id, name, status: 'skipped', ...(stopped ? { reason: zip.full } : {}) };
          if (r.ok && r.value.skipped) return { uuid: chat.id, name, status: 'skipped', reason: r.value.skipped };
          if (!r.ok) return { uuid: chat.id, name, status: 'failed', error: r.error };
          return {
            uuid: chat.id, name, status: 'ok', filename: r.value.filename, messages: r.value.messages,
            ...(r.value.attachments ? { attachments: r.value.attachments } : {}),
            ...(r.value.extraction ? { extraction: r.value.extraction } : {}),
            ...(r.value.threadIncomplete ? { thread_incomplete: true } : {}),
          };
        }),
      };
      const label = sanitizeFilename(redactName(picked?.label ?? projectLabel(projectId)));
      if (zip) {
        manifest.archive = 'zip';
        zip.entries.push({ name: zip.unique('manifest.json'), data: JSON.stringify(manifest, null, 2) });
        downloadFile(buildZip(zip.entries), `${label}_${stamp}.zip`, 'application/zip');
      } else {
        downloadFile(JSON.stringify(manifest, null, 2), `${label}_manifest_${stamp}.json`, 'application/json');
      }

      const summary = `Exported ${exported} of ${total} chats` +
        (failed ? `, ${failed} failed` : '') + (chatsFull ? `; the archive ${zip.full === ZIP_FILES_REASON ? 'file' : 'size'} limit was reached` : '') +
        (leftOut ? `; ${attachmentsLeftOutText(leftOut)}` : '') +
        (gaps ? `; ${gaps} chat${gaps === 1 ? '' : 's'} with an incomplete thread` : '') + (cancelled && !stopped ? ', cancelled' : '') +
        (listWarn ? `; the chat list is incomplete (${listWarn})` : '') +
        (zip ? '. See manifest.json in the ZIP.' : '. See the manifest file.');
      setStatusState(statusDiv, failed || cancelled || full || listWarn ? 'error' : gaps ? 'warning' : 'success');
      text.textContent = summary;
      notify(summary);
      void refreshUsage();
    } catch (error) {
      setStatusState(statusDiv, 'error');
      text.textContent = `${kind} export failed: ${error.message}`;
      console.error('[Claude Exporter]', error);
      notify(`${kind} export failed: ${error.message}`);
    } finally {
      cancelBtn.remove();
      STATE.isExporting = false;
      setExportingUI(false);
      settleStatus(statusDiv, 8000);
    }
    return manifest;
  }

  const SINGLE_RETRY_MS = 3000;
  const FALLBACK_SOURCE = 'copy-button fallback';
  const FALLBACK_LOST = 'no thinking, tools, attachments or timestamps';
  const RPC_SOURCE = 'RPC route';

  // What a file says about how it was read. The RPC mapping is built on
  // guessed field names (docs/notes/rpc-route.md), so its files say so.
  function extractionNote(extraction) {
    return extraction === RPC_SOURCE ? 'response shape unconfirmed' : FALLBACK_LOST;
  }

  // The extraction label for an export's meta: the copy-button fallback
  // (only it leaves the thread without API data) or the RPC route. API
  // exports get none, so their files are unchanged.
  function extractionMeta(data, source) {
    if (!data?.chat_messages?.length) return { extraction: FALLBACK_SOURCE };
    return source === RPC_SOURCE ? { extraction: RPC_SOURCE } : {};
  }

  // Fetches the conversation and resolves the active thread (API, RPC, then
  // the copy-button fallback). Shared by full and selected exports. A 429
  // (REST, or RPC after a REST 403/404), 5xx or network error on a chat is
  // retried once, SINGLE_RETRY_MS later, before the fallback; 401, 403 and
  // 404 otherwise never are. The URL is captured before any await and the
  // title right after loading, so an export from the non-modal selection
  // dialog keeps describing the chat that was loaded even if claude.ai
  // navigates elsewhere meanwhile. The route is captured with the URL, so
  // the retry, the copy-button fallback and the title all read that chat:
  // the fallback refuses to run once the page shows another chat.
  async function loadThread(statusDiv) {
    const route = getRouteFromUrl();
    if (!route) throw new Error('Open a chat or shared chat to export.');
    const url = window.location.href;
    const fetchOnce = () => {
      STATE.chatApiStatus = null;
      STATE.chatApiNetworkError = false;
      STATE.rpcFailures = [];
      return fetchConversationData(route);
    };
    statusDiv.textContent = 'Fetching conversation...';
    let data = await fetchOnce();
    const { status, network } = chatFetchFailure();
    if (!data?.chat_messages?.length && (status === 429 || isTransient({ status, network }))) {
      const why = network ? 'API network error'
        : status === STATE.chatApiStatus ? `API returned ${status}` : `RPC returned ${status}`;
      statusDiv.textContent = `${why} — retrying in ${SINGLE_RETRY_MS / 1000} s...`;
      await delay(SINGLE_RETRY_MS);
      statusDiv.textContent = 'Fetching conversation...';
      data = await fetchOnce();
    }
    let thread;

    // Share routes throw from fetchConversationData on failure, so only
    // chat routes reach the copy-button fallback.
    let source;
    if (data?.chat_messages?.length) {
      thread = buildActiveThread(data);
      source = route.kind === 'share' ? 'shared chat API'
        : STATE.chatApiStatus ? RPC_SOURCE : 'conversation API';
    } else {
      if (!isRouteOpen(route)) {
        throw new Error('The page moved to another chat before the copy-button fallback could run; reopen the chat and export again.');
      }
      statusDiv.textContent = fallbackStatusText(STATE.chatApiStatus, STATE.rpcFailures);
      thread = await extractViaDomFallback(statusDiv, STATE.chatApiStatus, STATE.rpcFailures);
      source = FALLBACK_SOURCE;
    }

    if (!thread.some((m) => !m.missed)) throw new Error('No messages were captured.');
    return { data, thread, url, title: resolveTitle(data, route), source };
  }

  // picked: { data, thread, source, selected } from the selection dialog
  // (#23) or the preview (#22); without it the whole active thread is fetched and
  // exported. action: 'copy' or 'download' overrides the clipboard pref.
  // zipBudget: the archive byte limit (tests pass small ones).
  async function startExport(formatOverride, picked = null, { action = null, zipBudget = ZIP_MAX_BYTES } = {}) {
    if (STATE.isExporting) { notify('An export is already running.'); return; }
    STATE.isExporting = true;
    const statusDiv = createStatus();
    setExportingUI(true);
    const format = formatOverride ?? prefs.format;

    try {
      const { data, thread: fullThread, url, title, source } = picked ?? await loadThread(statusDiv);
      // Only a chat route reaches the copy-button fallback, and only it
      // leaves the thread without API data, so a picked thread is judged
      // the same way.
      const fallback = !data?.chat_messages?.length;
      const selected = picked?.selected ?? null;
      if (selected && !selected.size) throw new Error('No messages selected.');
      const picks = applySelection(fullThread, selected);
      const count = picks.filter((m) => !m.omitted).length;
      const missed = picks.filter((m) => m.missed).length;
      const { thread, meta } = prepareExport(picks, {
        title,
        url,
        selection: selected ? { selected: count, total: fullThread.length } : null,
        ...(missed ? { missed } : {}),
        ...(fullThread.incomplete ? { threadIncomplete: true } : {}),
        ...extractionMeta(data, source),
      });
      const copy = action ? action === 'copy' : prefs.copyInsteadOfDownload;
      const archive = prefs.zipArchive && !copy;
      const { content, ext, mime } = renderExport(thread, meta, data, format, { archive });
      const filename = `${sanitizeFilename(meta.title)}_${datestamp()}.${ext}`;
      const chatZip = archive ? buildChatZip({ content, filename, thread, meta, data, format }, zipBudget) : null;
      const warn = (missed ? ` (${missedText(missed)})` : '') +
        (fullThread.incomplete ? ` (${THREAD_GAP_SHORT})` : '') +
        (chatZip?.leftOut ? ` (${attachmentsLeftOutText(chatZip.leftOut)})` : '') +
        (fallback ? ` (${FALLBACK_SOURCE}: ${FALLBACK_LOST})` : '');
      // A warning stays on screen like an error; a clean export fades out.
      const done = warn ? 'warning' : 'success';

      if (copy) {
        const copied = await Promise.resolve(copyToClipboard(content));
        if (!copied) throw new Error('Clipboard write failed');
        setStatusState(statusDiv, done);
        statusDiv.textContent = `Copied ${format} to clipboard (${count} messages)${warn}`;
        notify(`Copied ${format} to clipboard${warn}`);
      } else if (archive) {
        const zipName = `${sanitizeFilename(meta.title)}_${datestamp()}.zip`;
        downloadFile(chatZip.parts, zipName, 'application/zip');
        setStatusState(statusDiv, done);
        statusDiv.textContent = `Done. Downloaded ${zipName}${warn}`;
        notify(`Downloaded ${zipName}${warn}`);
      } else {
        downloadFile(content, filename, mime);
        setStatusState(statusDiv, done);
        statusDiv.textContent = `Done. Downloaded ${filename}${warn}`;
        notify(`Downloaded ${filename}${warn}`);
      }
      void refreshUsage();
    } catch (error) {
      setStatusState(statusDiv, 'error');
      statusDiv.textContent = `Export failed: ${error.message}`;
      console.error('[Claude Exporter]', error);
      notify(`Export failed: ${error.message}`);
    } finally {
      STATE.isExporting = false;
      setExportingUI(false);
      settleStatus(statusDiv, 3500);
    }
  }

  // ---------- init ----------

  function init() {
    createButton();
    try { initUsage(); } catch (e) { debug('usage init failed:', e?.message ?? e); }

    if (typeof GM_registerMenuCommand === 'function') {
      GM_registerMenuCommand('Export chat (current format)', () => void startExport());
      GM_registerMenuCommand('Export chat as Markdown', () => void startExport('markdown'));
      GM_registerMenuCommand('Export chat as JSON', () => void startExport('json'));
      GM_registerMenuCommand('Export chat as HTML', () => void startExport('html'));
      GM_registerMenuCommand('Export all chats in this project', () => void startProjectExport());
      GM_registerMenuCommand('Preview export…', () => void openPreviewDialog());
      GM_registerMenuCommand('Export selected messages…', () => void openSelectDialog());
      GM_registerMenuCommand('Batch export chats…', () => void openBatchDialog());
      GM_registerMenuCommand('Toggle options panel', () => togglePanel());
    }

    window.addEventListener('keydown', (e) => {
      // e.code too: on macOS Option+Shift+E types '´', so e.key isn't 'E'.
      // But not when the key types another letter (Polish layouts: 'Ę').
      // And not in a text field, where that '´' is text being typed.
      const typesLetter = /^\p{L}$/u.test(e.key ?? '');
      const t = e.target;
      const editable = !!t && (t.isContentEditable === true || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA');
      if (e.altKey && e.shiftKey && (e.key === 'E' || e.key === 'e' || (e.code === 'KeyE' && !typesLetter && !editable))) {
        e.preventDefault();
        void startExport();
      }
    });
  }

  setTimeout(init, 600);
})();
