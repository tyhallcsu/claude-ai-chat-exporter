// End-to-end harness: loads the userscript into headless Chromium on a fake
// claude.ai page (server.mjs), clicks through each export flow and checks
// the downloaded files. Run with `npm run e2e`. Skips, rather than fails,
// when Playwright or its browser isn't installed (E2E_REQUIRE=1 makes that
// a failure). Every request outside the local server is blocked.
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { startServer } from './server.mjs';
import { readZip } from './zip.mjs';
import { ORG, PROJECT, CHAT_A, CHAT_B, CHAT_C, CHAT_GONE } from './fixtures.mjs';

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
  browser = await chromium.launch();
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
