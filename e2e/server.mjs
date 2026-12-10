// Local stand-in for claude.ai: one fake chat page for every route plus the
// JSON endpoints the userscript reads. Binds 127.0.0.1 on a free port and
// records every request so tests can check the script stayed read-only.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ORG, PROJECT, chats, recentChats, projectChats } from './fixtures.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const USERSCRIPT = path.join(here, '..', 'claude-ai-chat-exporter.user.js');
const SHIM = path.join(here, 'gm-shim.js');

const page = (title) => `<!doctype html>
<html><head><meta charset="utf-8"><title>${title}</title></head>
<body>
<main><h1 data-testid="chat-title-button"><div class="truncate">${title}</div></h1>
<div data-testid="chat-input" contenteditable="true"></div></main>
<script src="/e2e/gm-shim.js"></script>
<script src="/e2e/claude-ai-chat-exporter.user.js"></script>
</body></html>`;

export function startServer() {
  const requests = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    requests.push({ method: req.method, path: url.pathname, search: url.search });
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    const p = url.pathname;

    if (p === '/e2e/gm-shim.js') return send(200, fs.readFileSync(SHIM, 'utf8'), 'text/javascript');
    if (p === '/e2e/claude-ai-chat-exporter.user.js') return send(200, fs.readFileSync(USERSCRIPT, 'utf8'), 'text/javascript');
    if (p === '/favicon.ico') return send(404, '', 'text/plain');

    if (p.startsWith('/api/')) {
      if (req.method !== 'GET') return send(405, { error: 'read-only fake' });
      const api = p.match(/^\/api\/organizations\/([^/]+)\/(.+)$/);
      if (!api) return send(404, { error: 'not found' });
      if (api[1] !== ORG) return send(403, { error: 'wrong org' });
      const rest = api[2];
      let m;
      if ((m = rest.match(/^chat_conversations\/([^/]+)$/))) {
        return chats[m[1]] ? send(200, chats[m[1]]) : send(404, { error: 'not found' });
      }
      if (rest === 'chat_conversations_v2') return send(200, recentChats);
      if (rest === `projects/${PROJECT}/conversations`) return send(200, projectChats);
      return send(404, { error: 'not found' }); // usage etc.: the script hides what it can't read
    }
    // ConversationService RPC (only reached for CHAT_GONE): no such method.
    if (p.startsWith('/claudeai-rpc/')) return send(404, { code: 'unimplemented', message: 'fake' });

    if (req.method !== 'GET') return send(405, { error: 'read-only fake' });
    const title = p.startsWith('/project/') ? 'E2E Project - Claude' : 'Claude';
    return send(200, page(title), 'text/html');
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ base: `http://127.0.0.1:${port}`, requests, close: () => new Promise((r) => server.close(r)) });
    });
  });
}
