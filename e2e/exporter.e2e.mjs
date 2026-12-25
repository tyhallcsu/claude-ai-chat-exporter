// End-to-end harness: loads the userscript into headless Chromium on a fake
// claude.ai page (server.mjs), clicks through each export flow and checks
// the downloaded files. Run with `npm run e2e`. Skips, rather than fails,
// when Playwright or its browser isn't installed (E2E_REQUIRE=1 makes that
// a failure). E2E_CHANNEL=chrome uses an installed Google Chrome instead of
// Playwright's Chromium. Every request outside the local server is blocked.
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { startServer } from './server.mjs';
import { readZip } from './zip.mjs';
import { ORG, PROJECT, CHAT_A, CHAT_B, CHAT_C, CHAT_GONE, CHAT_XSS, SHARE, CHAT_DOM, domTurns } from './fixtures.mjs';

const BUTTON = '#tyhallcsu-claude-exporter-button';
const PANEL = '#tyhallcsu-claude-exporter-panel';
const SELECT = '#tyhallcsu-claude-exporter-select';
const BATCH = '#tyhallcsu-claude-exporter-batch';
const PREVIEW = '#tyhallcsu-claude-exporter-preview';
const STATUS = '#tyhallcsu-claude-exporter-status';

let browser = null;
let skip = false;
try {
  const { chromium } = await import('playwright');
  browser = await chromium.launch(process.env.E2E_CHANNEL ? { channel: process.env.E2E_CHANNEL } : {});
} catch (e) {
  if (process.env.E2E_REQUIRE === '1') throw e;
  skip = `Playwright/Chromium not available (npm install && npx playwright install chromium): ${String(e?.message ?? e).split('\n')[0]}`;
}

let server;
let context;
let page;
let blocked;
let pageErrors;

before(async () => { if (!skip) server = await startServer(); });
after(async () => {
  await browser?.close();
  await server?.close();
});

beforeEach(async () => {
  if (skip) return;
  server.requests.length = 0;
  server.files.clear();
  server.faults.clear();
  blocked = [];
  pageErrors = [];
  context = await browser.newContext({ acceptDownloads: true });
  // Nothing may leave the machine: only the local fake is reachable.
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(server.base + '/')) return route.continue();
    blocked.push(url);
    return route.abort();
  });
  await context.addCookies([{ name: 'lastActiveOrg', value: ORG, url: server.base }]);
  page = await context.newPage();
  page.on('pageerror', (e) => pageErrors.push(e.message));
});

afterEach(async () => {
  if (skip) return;
  await context.close();
  assert.deepEqual(pageErrors, [], 'no uncaught page errors');
  assert.deepEqual(blocked, [], 'no request left the local fake');
  // Read-only toward claude.ai: GETs everywhere, except Connect RPC POSTs,
  // which must be read-style methods.
  for (const r of server.requests) {
    if (r.method === 'GET') continue;
    assert.equal(r.method, 'POST', `${r.method} ${r.path}`);
    assert.match(r.path, /^\/claudeai-rpc\/[\w.]+\/(Get|BatchGet|List|Read|Fetch|Load)[A-Z]\w*$/, `non-read RPC ${r.path}`);
  }
});

async function open(path) {
  await page.goto(server.base + path);
  await page.locator(`${BUTTON} .tce-fab:not(.tce-gear)`).waitFor();
}

async function openPanelAction(name) {
  await page.locator(`${BUTTON} .tce-gear`).click();
  await page.locator(PANEL).getByRole('button', { name }).click();
}

async function readDownload(download) {
  return fs.readFile(await download.path());
}

const apiGets = (pathPart) => server.requests.filter((r) => r.method === 'GET' && r.path.includes(pathPart));

test('range export (#23): picked messages in order, gaps marked', { skip }, async () => {
  await open(`/chat/${CHAT_A}`);
  await openPanelAction('Select messages to export…');
  const dlg = page.locator(SELECT);
  await dlg.waitFor();
  await dlg.getByText('4 of 4 messages selected').waitFor();
  await dlg.getByRole('textbox').fill('1, 4');
  await dlg.getByRole('textbox').press('Enter');
  await dlg.getByText('2 of 4 messages selected · 2 omitted').waitFor();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dlg.getByRole('button', { name: 'Export selected' }).click(),
  ]);
  assert.match(download.suggestedFilename(), /^E2E_alpha_chat_\d{4}-\d{2}-\d{2}.*\.md$/);
  const md = (await readDownload(download)).toString('utf8');
  assert.match(md, /Hello, reach me at/);
  assert.match(md, /Summary: the notes describe a synthetic plan\./);
  assert.match(md, /2 messages omitted \(#2–#3\)/);
  assert.doesNotMatch(md, /Noted your contact|Please read the attached|ABANDONED BRANCH/);
  assert.ok(md.indexOf('Hello, reach me') < md.indexOf('Summary:'), 'order kept');
  assert.equal(apiGets(`/chat_conversations/${CHAT_A}`).length, 1, 'fetched once for dialog + export');
});

test('ZIP output (#24): export file, attachment text and manifest in one .zip', { skip }, async () => {
  await open(`/chat/${CHAT_A}`);
  await page.locator(`${BUTTON} .tce-gear`).click();
  await page.locator(`${PANEL} input[data-k="zipArchive"]`).check();
  await page.keyboard.press('Escape');
  await page.locator(PANEL).waitFor({ state: 'detached' });

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator(`${BUTTON} .tce-fab:not(.tce-gear)`).click(),
  ]);
  assert.match(download.suggestedFilename(), /^E2E_alpha_chat_.*\.zip$/);
  const zip = readZip(await readDownload(download));
  const names = [...zip.keys()];
  const exportName = names.find((n) => /^E2E_alpha_chat_.*\.md$/.test(n));
  assert.ok(exportName, `export file in ${names.join(', ')}`);
  assert.match(zip.get(exportName), /Noted your contact details/);
  assert.equal(zip.get('attachments/003_notes.md'), '# Notes\nThe plan is synthetic.');
  const manifest = JSON.parse(zip.get('manifest.json'));
  assert.equal(manifest.conversation_id, CHAT_A);
  assert.equal(manifest.export_file, exportName);
  assert.deepEqual(manifest.attachments.map((a) => [a.message, a.file_name, a.status, a.path]), [
    [3, 'notes.md', 'included', 'attachments/003_notes.md'],
    [3, 'diagram.png', 'not downloadable', undefined],
  ]);
  assert.equal(names.length, 3, names.join(', '));
});

test('preview + redaction (#22): what is shown is what downloads', { skip }, async () => {
  await open(`/chat/${CHAT_A}`);
  await openPanelAction('Preview…');
  const dlg = page.locator(PREVIEW);
  await dlg.waitFor();
  const info = dlg.locator(`${PREVIEW}-info`);
  await info.getByText(/Markdown · 4 messages · .* · source: conversation API/).waitFor();
  const area = dlg.getByRole('textbox', { name: 'Export preview (read-only)' });
  assert.match(await area.inputValue(), /alice\.e2e@example\.com/);

  await dlg.getByRole('checkbox', { name: 'Emails' }).check();
  await dlg.getByRole('checkbox', { name: 'Phone numbers' }).check();
  await dlg.getByRole('textbox', { name: /Custom words/ }).fill('synthetic plan');
  // Typing re-renders after a short pause; the mode line changes with it.
  await dlg.locator(`${PREVIEW}-mode`).getByText(/custom \(1\)/).waitFor();
  let shown = await area.inputValue();
  assert.doesNotMatch(shown, /alice\.e2e@example\.com|555-123-4567|synthetic plan/);
  assert.match(shown, /\[redacted\]/);

  await dlg.getByRole('combobox', { name: 'Export format' }).selectOption('json');
  await dlg.getByRole('checkbox', { name: 'Timestamps' }).uncheck();
  shown = await area.inputValue();
  assert.match(await dlg.locator(`${PREVIEW}-mode`).textContent(), /JSON: filtered, omits timestamps/);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dlg.getByRole('button', { name: 'Download' }).click(),
  ]);
  assert.match(download.suggestedFilename(), /^E2E_alpha_chat_.*\.json$/);
  const raw = (await readDownload(download)).toString('utf8');
  assert.doesNotMatch(raw, /alice\.e2e@example\.com|555-123-4567|synthetic plan/);
  const doc = JSON.parse(raw);
  assert.deepEqual(doc.json_fields, { omitted: ['timestamps'] });
  assert.ok(Array.isArray(doc.redaction) && doc.redaction.length >= 3, JSON.stringify(doc.redaction));
  assert.equal(doc.exported_at, undefined);
  assert.equal(doc.messages.length, 4);
  assert.equal(doc.messages[0].uuid, 'a1', 'ids are never redacted');
  // The preview equals the file, bar nothing (exported_at is filtered out).
  assert.equal(raw, shown);
});

test('project bulk export (#39): one file per chat plus a manifest with the failure', { skip }, async () => {
  await open(`/project/${PROJECT}`);
  const downloads = [];
  page.on('download', (d) => downloads.push(d));
  await openPanelAction('Export all chats in this project');
  await page.locator(STATUS).getByText(/Exported 2 of 3 chats, 1 failed/).waitFor({ timeout: 20_000 });
  for (let i = 0; downloads.length < 3 && i < 100; i++) await page.waitForTimeout(50);

  const names = downloads.map((d) => d.suggestedFilename());
  assert.equal(downloads.length, 3, names.join(', '));
  assert.ok(names.some((n) => /^E2E_beta_chat_bbbbbbbb_.*\.md$/.test(n)), names.join(', '));
  assert.ok(names.some((n) => /^E2E_gamma_chat_cccccccc_.*\.md$/.test(n)), names.join(', '));
  const manifestDl = downloads.find((d) => /^E2E_Project_manifest_.*\.json$/.test(d.suggestedFilename()));
  assert.ok(manifestDl, names.join(', '));
  const manifest = JSON.parse(await readDownload(manifestDl));
  assert.equal(manifest.source, 'project');
  assert.equal(manifest.project_uuid, PROJECT);
  assert.deepEqual([manifest.total, manifest.exported, manifest.failed, manifest.cancelled], [3, 2, 1, false]);
  assert.deepEqual(manifest.chats.map((c) => [c.uuid, c.status]),
    [[CHAT_B, 'ok'], [CHAT_GONE, 'failed'], [CHAT_C, 'ok']]);
  assert.match(manifest.chats[1].error, /API returned 404/);

  const beta = downloads.find((d) => d.suggestedFilename().startsWith('E2E_beta_chat'));
  assert.match((await readDownload(beta)).toString('utf8'), /Beta question[\s\S]*Beta answer/);
  assert.equal(apiGets(`/projects/${PROJECT}/conversations`).length, 1);
});

test('chat picker batch export (#25) as one ZIP (#24)', { skip }, async () => {
  await open(`/chat/${CHAT_A}`);
  await openPanelAction('Batch export…');
  const dlg = page.locator(BATCH);
  await dlg.waitFor();
  await dlg.getByText('0 of 3 chats selected').waitFor();
  assert.equal(apiGets('/chat_conversations_v2').length, 1);
  assert.match(apiGets('/chat_conversations_v2')[0].search, /limit=50&offset=0/);

  const filter = dlg.getByRole('searchbox', { name: 'Filter chats by title' });
  await filter.fill('beta');
  await dlg.getByText('0 of 3 chats selected · 1 shown').waitFor();
  await dlg.getByRole('button', { name: 'Select all shown chats' }).click();
  await dlg.getByText('1 of 3 chats selected · 1 shown').waitFor();
  await filter.fill('');
  await dlg.getByRole('checkbox', { name: /^E2E gamma chat/ }).check();
  await dlg.getByText('2 of 3 chats selected').waitFor();
  await dlg.getByRole('combobox', { name: 'Export format' }).selectOption('json');
  await dlg.getByRole('checkbox', { name: 'Download as one ZIP' }).check();

  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 20_000 }),
    dlg.getByRole('button', { name: 'Export selected' }).click(),
  ]);
  assert.match(download.suggestedFilename(), /^claude_chats_\d{4}-\d{2}-\d{2}.*\.zip$/);
  const zip = readZip(await readDownload(download));
  const names = [...zip.keys()];
  const beta = names.find((n) => /^E2E_beta_chat_bbbbbbbb\.json$/.test(n));
  const gamma = names.find((n) => /^E2E_gamma_chat_cccccccc\.json$/.test(n));
  assert.ok(beta && gamma, names.join(', '));
  assert.equal(JSON.parse(zip.get(beta)).messages[1].content[0].text, 'Beta answer');
  const manifest = JSON.parse(zip.get('manifest.json'));
  assert.equal(manifest.source, 'selection');
  assert.equal(manifest.format, 'json');
  assert.equal(manifest.archive, 'zip');
  assert.deepEqual(manifest.chats.map((c) => [c.uuid, c.status]), [[CHAT_B, 'ok'], [CHAT_C, 'ok']]);
  assert.equal(apiGets(`/chat_conversations/${CHAT_A}`).length, 0, 'unpicked chat not fetched');
});

const FAB = `${BUTTON} .tce-fab:not(.tce-gear)`;

test('HTML export: message markup is shown as text, never run or fetched', { skip }, async () => {
  await open(`/chat/${CHAT_XSS}`);
  await page.locator(`${BUTTON} .tce-gear`).click();
  await page.locator(PANEL).getByRole('radio', { name: 'HTML' }).click();
  await page.keyboard.press('Escape');
  await page.locator(PANEL).waitFor({ state: 'detached' });

  const [download] = await Promise.all([page.waitForEvent('download'), page.locator(FAB).click()]);
  assert.match(download.suggestedFilename(), /\.html$/);
  const html = (await readDownload(download)).toString('utf8');
  assert.doesNotMatch(html, /<script|<img|<iframe|href="javascript:/i);

  // Open the file from the local origin, so anything it tried to load or
  // run would show up as a request, a dialog or a console message.
  server.files.set('/e2e/export.html', { body: html, type: 'text/html' });
  const seen = [];
  const viewer = await context.newPage();
  viewer.on('dialog', (d) => { seen.push(`dialog ${d.message()}`); void d.dismiss(); });
  viewer.on('console', (m) => seen.push(`console ${m.type()} ${m.text()}`));
  viewer.on('pageerror', (e) => seen.push(`pageerror ${e.message}`));
  const start = server.requests.length;
  await viewer.goto(server.base + '/e2e/export.html');
  await viewer.waitForLoadState('networkidle');
  await viewer.waitForTimeout(300);

  assert.deepEqual(seen, []);
  const loaded = server.requests.slice(start).map((r) => r.path).filter((p) => p !== '/favicon.ico');
  assert.deepEqual(loaded, ['/e2e/export.html'], 'the export loads nothing else');
  assert.equal(await viewer.locator('script, img, iframe, a[href^="javascript:"]').count(), 0);
  const body = await viewer.locator('body').innerText();
  assert.match(body, /<script>alert\("e2e-script"\)<\/script>/);
  assert.match(body, /<img src="\/e2e\/xss\.png" onerror=/);
  assert.match(body, /<iframe src="\/e2e\/xss-frame"><\/iframe>/);
  assert.match(await viewer.title(), /E2E <b>markup<\/b> chat/);
  await viewer.close();
});

test('keyboard shortcut: Alt+Shift+E, and Option+Shift+E as macOS reports it', { skip }, async () => {
  await open(`/chat/${CHAT_B}`);
  let [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Alt+Shift+E')]);
  assert.match(download.suggestedFilename(), /^E2E_beta_chat_.*\.md$/);
  assert.match((await readDownload(download)).toString('utf8'), /Beta question[\s\S]*Beta answer/);

  // macOS Option+Shift+E types an acute accent: key '´', code 'KeyE'.
  // A real (trusted) key event through CDP; modifiers: Alt 1 | Shift 8.
  await open(`/chat/${CHAT_B}`);
  const cdp = await context.newCDPSession(page);
  const key = { modifiers: 1 | 8, key: '´', code: 'KeyE', windowsVirtualKeyCode: 69 };
  [download] = await Promise.all([
    page.waitForEvent('download'),
    (async () => {
      await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
    })(),
  ]);
  assert.match(download.suggestedFilename(), /^E2E_beta_chat_.*\.md$/);
  await cdp.detach();
});

test('shared chat (/share/<id>): exports the snapshot\'s 5 messages', { skip }, async () => {
  await open(`/share/${SHARE}`);
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator(FAB).click()]);
  assert.match(download.suggestedFilename(), /^E2E_shared_chat_.*\.md$/);
  const md = (await readDownload(download)).toString('utf8');
  const order = [1, 2, 3, 4, 5].map((n) => md.indexOf(`Shared message ${n}`));
  assert.ok(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])), `in order: ${order}`);
  assert.equal(md.match(/Shared message \d/g).length, 5);
  assert.equal(apiGets(`/chat_snapshots/${SHARE}`).length, 1);
  assert.equal(apiGets('/chat_conversations/').length, 0, 'a share is not fetched as an owned chat');
});

test('copy-button fallback: REST and RPC 404, turns read via the copy buttons, clipboard restored', { skip }, async () => {
  await open(`/chat/${CHAT_DOM}`);
  await page.evaluate(() => { window.__e2eWrite = navigator.clipboard.writeText; });
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 20_000 }),
    page.locator(FAB).click(),
  ]);
  const md = (await readDownload(download)).toString('utf8');
  const order = domTurns.map((t) => md.indexOf(t.text));
  assert.ok(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])), `in order: ${order}`);
  assert.doesNotMatch(md, /could not be copied|messages? (were )?missed/i);
  assert.equal(apiGets(`/chat_conversations/${CHAT_DOM}`).length, 1);
  assert.ok(server.requests.some((r) => r.method === 'POST' && r.path.startsWith('/claudeai-rpc/')), 'RPC route tried');

  const restored = await page.evaluate(() => ({
    same: navigator.clipboard.writeText === window.__e2eWrite,
    own: Object.hasOwn(navigator.clipboard, 'writeText'),
    proto: navigator.clipboard.writeText === Clipboard.prototype.writeText,
  }));
  assert.deepEqual(restored, { same: true, own: false, proto: true });
});

// ---------- failure paths: error toast, Cancel, 429 backoff, focus ----------

const chatApi = (id) => `/api/organizations/${ORG}/chat_conversations/${id}`;

test('failed single export: role="alert" toast stays past 10 s and its × removes it', { skip }, async () => {
  // REST and RPC 404 and the page has no copy buttons: nothing can read it.
  await open(`/chat/${CHAT_GONE}`);
  await page.locator(FAB).click();
  const toast = page.locator(`${STATUS}[role="alert"]`);
  await toast.getByText(/^Export failed: /).waitFor({ timeout: 20_000 });
  assert.equal(await toast.getAttribute('data-state'), 'error');
  assert.equal(await toast.getAttribute('aria-live'), 'assertive');
  // Success toasts go after 3.5 s; an error waits for the user.
  await page.waitForTimeout(10_500);
  assert.equal(await toast.count(), 1, 'error toast still shown after 10 s');
  await toast.getByRole('button', { name: 'Dismiss error message' }).click();
  await page.locator(STATUS).waitFor({ state: 'detached' });
});

test('Cancel during a 3-chat project export: manifest says cancelled', { skip }, async () => {
  await open(`/project/${PROJECT}`);
  const downloads = [];
  page.on('download', (d) => downloads.push(d));
  await openPanelAction('Export all chats in this project');
  // Chat 1 starts at once; the next waits out the 1.2 s pause, so a click
  // now lands before chat 2 begins.
  await page.locator(STATUS).getByText(/Exporting chat 1 of 3/).waitFor();
  await page.locator(STATUS).getByRole('button', { name: 'Cancel project export' }).click();
  await page.locator(STATUS).getByText(/, cancelled\./).waitFor({ timeout: 20_000 });
  for (let i = 0; downloads.length < 2 && i < 100; i++) await page.waitForTimeout(50);

  const manifestDl = downloads.find((d) => /^E2E_Project_manifest_.*\.json$/.test(d.suggestedFilename()));
  assert.ok(manifestDl, downloads.map((d) => d.suggestedFilename()).join(', '));
  const manifest = JSON.parse(await readDownload(manifestDl));
  assert.equal(manifest.cancelled, true);
  assert.deepEqual([manifest.total, manifest.exported, manifest.failed], [3, 1, 0]);
  assert.deepEqual(manifest.chats.map((c) => [c.uuid, c.status]),
    [[CHAT_B, 'ok'], [CHAT_GONE, 'skipped'], [CHAT_C, 'skipped']]);
  assert.equal(downloads.length, 2, 'one chat file plus the manifest');
  assert.equal(apiGets(`/chat_conversations/${CHAT_GONE}`).length, 0, 'chat 2 never fetched');
  assert.equal(apiGets(`/chat_conversations/${CHAT_C}`).length, 0, 'chat 3 never fetched');
  // The batch status ends in the error state, so it waits to be dismissed.
  assert.equal(await page.locator(STATUS).getAttribute('role'), 'alert');
});

test('batch export: a 429 then 200 on one chat backs off, retries and exports it', { skip }, async () => {
  server.faults.set(chatApi(CHAT_B), [429]);
  await open(`/chat/${CHAT_A}`);
  const downloads = [];
  page.on('download', (d) => downloads.push(d));
  await openPanelAction('Batch export…');
  const dlg = page.locator(BATCH);
  await dlg.getByText('0 of 3 chats selected').waitFor();
  await dlg.getByRole('checkbox', { name: /^E2E beta chat/ }).check();
  await dlg.getByRole('button', { name: 'Export selected' }).click();
  // First backoff is 5 s.
  await page.locator(STATUS).getByText(/Exported 1 of 1 chats\./).waitFor({ timeout: 30_000 });
  for (let i = 0; downloads.length < 2 && i < 100; i++) await page.waitForTimeout(50);

  const names = downloads.map((d) => d.suggestedFilename());
  const beta = downloads.find((d) => /^E2E_beta_chat_bbbbbbbb_.*\.md$/.test(d.suggestedFilename()));
  assert.ok(beta, names.join(', '));
  assert.match((await readDownload(beta)).toString('utf8'), /Beta question[\s\S]*Beta answer/);
  const manifestDl = downloads.find((d) => /_manifest_.*\.json$/.test(d.suggestedFilename()));
  assert.ok(manifestDl, names.join(', '));
  const manifest = JSON.parse(await readDownload(manifestDl));
  assert.deepEqual([manifest.total, manifest.exported, manifest.failed, manifest.cancelled], [1, 1, 0, false]);
  assert.deepEqual(manifest.chats.map((c) => [c.uuid, c.status]), [[CHAT_B, 'ok']]);
  assert.equal(server.faults.get(chatApi(CHAT_B)).length, 0, 'the 429 was served');
  assert.equal(apiGets(`/chat_conversations/${CHAT_B}`).length, 2, 'one 429, one retry');
});

test('Escape in the Select dialog returns focus to the gear button', { skip }, async () => {
  await open(`/chat/${CHAT_A}`);
  await openPanelAction('Select messages to export…');
  const dlg = page.locator(SELECT);
  await dlg.getByText('4 of 4 messages selected').waitFor();
  await page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });
  const onGear = await page.evaluate((sel) => document.activeElement === document.querySelector(sel), `${BUTTON} .tce-gear`);
  assert.equal(onGear, true, 'focus is back on the gear');
});
