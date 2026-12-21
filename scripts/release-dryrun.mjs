#!/usr/bin/env node
// Greasy Fork release dry run. Checks a release candidate and changes nothing:
// no network, no writes, no tags, no publishing. See docs/release-checklist.md.
//
//   node scripts/release-dryrun.mjs [--root DIR] [--baseline FILE] [--skip-tests]
//
// --root      repo to check (default: the repo this script lives in)
// --baseline  previous .user.js to diff against instead of looking it up in git
// --skip-tests  don't run `npm test` (reported as SKIP)
//
// Prints one line per check (PASS / FAIL / WARN / INFO / SKIP). Exit 0 = ready,
// 1 = at least one FAIL.

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SCRIPT_FILE = 'claude-ai-chat-exporter.user.js';
export const DIFF_KEYS = ['@match', '@grant', '@connect', '@require'];
const VERSION_RE = /^\d{4}\.\d{2}\.\d{2}\.\d+$/;

export function parseHeader(src) {
  const m = src.match(/^\/\/ ==UserScript==\r?\n([\s\S]*?)^\/\/ ==\/UserScript==/m);
  if (!m) return null;
  const entries = [];
  for (const line of m[1].split(/\r?\n/)) {
    const e = line.match(/^\/\/\s*(@[\w:-]+)(?:\s+(.*?))?\s*$/);
    if (e) entries.push([e[1], e[2] || '']);
  }
  const all = (k) => entries.filter(([key]) => key === k).map(([, v]) => v);
  const one = (k) => all(k)[0];
  return { text: m[0], entries, all, one };
}

export function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

// Released sections of CHANGELOG.md, newest first: [{ version, date, body }].
export function parseChangelog(md) {
  const out = [];
  const re = /^## \[(\d{4}\.\d{2}\.\d{2}\.\d+)\](?: - (\S+))?[^\n]*\n([\s\S]*?)(?=^## \[|(?![\s\S]))/gm;
  for (const m of md.matchAll(re)) out.push({ version: m[1], date: m[2] || '', body: m[3] });
  return out;
}

// Bullets under "### Added" in one CHANGELOG section (the feature lines).
export function featureLines(body) {
  const sec = body.match(/^### Added\n([\s\S]*?)(?=^### |(?![\s\S]))/m);
  if (!sec) return [];
  return [...sec[1].matchAll(/^- (.+)$/gm)].map((m) => m[1].trim());
}

const STOP = new Set(('the and for with from into that this then than when each every their your '
  + 'only also have has are was were not but its own one two all any can now just more less '
  + 'same such which what while them they there here over under about after before list lists '
  + 'option options export exports exported exporter chat chats file files script userscript').split(' '));

const words = (s) => (s.toLowerCase().match(/[a-z0-9]+/g) || [])
  .filter((w) => w.length >= 3 && !STOP.has(w))
  .map((w) => w.replace(/(?:ies|es|s)$/, (x) => (x === 'ies' ? 'y' : '')));

// A feature counts as mentioned when at least half of the significant words of
// its first sentence (up to 8) appear in the Greasy Fork description.
export function mentioned(feature, gfText) {
  const plain = feature.replace(/\(#\d+\)/g, '').replace(/`/g, '');
  const first = plain.split(/(?<=[a-z0-9)*])\.(?:\s|$)|:\s/i)[0];
  const want = [...new Set(words(first))].slice(0, 8);
  if (!want.length) return true;
  const have = new Set(words(gfText));
  const hits = want.filter((w) => have.has(w)).length;
  return hits * 2 >= want.length;
}

// Only use git when ROOT is itself the top of a work tree, so a temp copy
// inside some other repo never picks up that repo's tags or history.
function isRepoRoot(root) {
  const top = git(root, ['rev-parse', '--show-toplevel'], true);
  return top !== null && fs.realpathSync(top.trim()) === fs.realpathSync(root);
}

function git(root, args, raw = false) {
  if (!raw && !isRepoRoot(root)) return null;
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

// Previous released .user.js: tag v<last>, else the commit that set
// @version <last>, else the newest earlier commit whose header differs.
export function findBaseline(root, lastReleased, currentHeaderText) {
  if (!isRepoRoot(root)) return null;
  if (lastReleased) {
    const tag = `v${lastReleased}`;
    const src = git(root, ['show', `refs/tags/${tag}:${SCRIPT_FILE}`]);
    if (src !== null) return { src, from: `tag ${tag}` };
    const pat = `@version +${lastReleased.replace(/\./g, '\\.')}$`;
    const hits = (git(root, ['log', '--format=%H', '-G', pat, '--', SCRIPT_FILE]) || '').trim().split('\n').filter(Boolean);
    const sha = hits[hits.length - 1];
    if (sha) {
      const s = git(root, ['show', `${sha}:${SCRIPT_FILE}`]);
      if (s !== null) return { src: s, from: `commit ${sha.slice(0, 7)} (set @version ${lastReleased})` };
    }
  }
  const shas = (git(root, ['log', '--format=%H', '--', SCRIPT_FILE]) || '').trim().split('\n').filter(Boolean);
  for (const sha of shas) {
    const s = git(root, ['show', `${sha}:${SCRIPT_FILE}`]);
    const h = s && parseHeader(s);
    if (h && h.text !== currentHeaderText) return { src: s, from: `commit ${sha.slice(0, 7)} (previous header change)` };
  }
  return null;
}

export function headerDiff(oldH, newH) {
  const lines = [];
  for (const k of DIFF_KEYS) {
    const before = new Set(oldH.all(k));
    const after = new Set(newH.all(k));
    for (const v of after) if (!before.has(v)) lines.push(`+ ${k} ${v}`);
    for (const v of before) if (!after.has(v)) lines.push(`- ${k} ${v}`);
  }
  return lines;
}

const fmtDelta = (n) => (n > 0 ? `+${n}` : `${n}`);

export function dryRun(opts = {}) {
  const root = path.resolve(opts.root || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
  const results = [];
  const add = (status, name, msg, details = []) => results.push({ status, name, msg, details });
  const read = (f) => {
    try { return fs.readFileSync(path.join(root, f), 'utf8'); } catch { return null; }
  };

  const src = read(SCRIPT_FILE);
  const header = src && parseHeader(src);
  const version = header && header.one('@version');
  if (!src) add('FAIL', 'header', `${SCRIPT_FILE} not found`);
  else if (!header) add('FAIL', 'header', 'no // ==UserScript== ... // ==/UserScript== block');
  else {
    const missing = ['@name', '@namespace', '@version', '@match'].filter((k) => !header.one(k));
    const constant = (src.match(/const VERSION = '([^']+)'/) || [])[1];
    if (missing.length) add('FAIL', 'header', `missing ${missing.join(', ')}`);
    else if (!VERSION_RE.test(version)) add('FAIL', 'header', `@version ${version} is not YYYY.MM.DD.N`);
    else if (constant !== version) add('FAIL', 'header', `const VERSION '${constant}' != @version ${version}`);
    else add('PASS', 'header', `parses; @version ${version} (${header.entries.length} entries)`);
  }

  const changelog = read('CHANGELOG.md');
  const sections = changelog ? parseChangelog(changelog) : [];
  const top = sections[0];
  let lastReleased = null;
  if (!changelog) add('FAIL', 'version', 'CHANGELOG.md not found');
  else if (!top) add('FAIL', 'version', 'CHANGELOG.md has no released ## [YYYY.MM.DD.N] section');
  else if (version && VERSION_RE.test(version)) {
    lastReleased = top.version === version ? (sections[1] && sections[1].version) : top.version;
    const tagged = git(root, ['rev-parse', '-q', '--verify', `refs/tags/v${version}`]);
    if (top.version !== version) {
      add('FAIL', 'version', `@version ${version} != top CHANGELOG entry ${top.version}`);
    } else if (tagged) {
      add('FAIL', 'version', `v${version} is already tagged (released); bump @version for a new release`);
    } else if (lastReleased && compareVersions(version, lastReleased) <= 0) {
      add('FAIL', 'version', `@version ${version} is not newer than last release ${lastReleased}`);
    } else {
      add('PASS', 'version', `${version} = top CHANGELOG entry, newer than last release ${lastReleased || '(none)'}`);
    }
  }

  let baseline = null;
  if (opts.baseline) {
    const s = fs.readFileSync(path.resolve(opts.baseline), 'utf8');
    baseline = { src: s, from: `file ${opts.baseline}` };
  } else if (header) {
    baseline = findBaseline(root, lastReleased, header.text);
  }
  const baseHeader = baseline && parseHeader(baseline.src);
  if (!header) add('SKIP', 'header-diff', 'no header to compare');
  else if (!baseHeader) add('WARN', 'header-diff', 'no previous release header found; review the whole header by hand');
  else {
    const diff = headerDiff(baseHeader, header);
    if (diff.length) add('INFO', 'header-diff', `${diff.length} change(s) vs ${baseline.from}; Tyler reviews:`, diff);
    else add('PASS', 'header-diff', `no @match/@grant/@connect/@require changes vs ${baseline.from}`);
  }

  const gf = read('greasyfork.md');
  if (!top || !version || top.version !== version) add('SKIP', 'greasyfork', 'no CHANGELOG section for this @version');
  else if (!gf) add('WARN', 'greasyfork', 'greasyfork.md not found');
  else {
    const feats = featureLines(top.body);
    const featText = (gf.match(/^## Features\n([\s\S]*?)(?=^## |(?![\s\S]))/m) || [, gf])[1];
    const missing = feats.filter((f) => !mentioned(f, featText));
    const noLog = !gf.includes(`**${version}**`);
    const details = missing.map((f) => `not in Features: ${f.length > 100 ? `${f.slice(0, 97)}...` : f}`);
    if (noLog) details.push(`greasyfork.md Changelog has no **${version}** line`);
    if (!feats.length && !noLog) add('PASS', 'greasyfork', 'no ### Added lines in this release');
    else if (!details.length) add('PASS', 'greasyfork', `Features covers all ${feats.length} Added line(s)`);
    else add('WARN', 'greasyfork', `${missing.length} of ${feats.length} Added line(s) not found in Features${noLog ? '; changelog line missing' : ''}`, details);
  }

  if (src) {
    const lines = src.split('\n').length;
    const bytes = Buffer.byteLength(src);
    if (baseline) {
      const bLines = baseline.src.split('\n').length;
      const bBytes = Buffer.byteLength(baseline.src);
      add('INFO', 'size', `${bytes} bytes (${fmtDelta(bytes - bBytes)}), ${lines} lines (${fmtDelta(lines - bLines)}) vs ${baseline.from}`);
    } else {
      add('INFO', 'size', `${bytes} bytes, ${lines} lines (no baseline)`);
    }
  }

  if (opts.skipTests || process.env.RELEASE_DRYRUN_NESTED) add('SKIP', 'npm test', 'not run');
  else {
    const r = spawnSync('npm', ['test'], {
      cwd: root, encoding: 'utf8', env: { ...process.env, RELEASE_DRYRUN_NESTED: '1' },
    });
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    const pick = (k) => (out.match(new RegExp(`^ℹ ${k} (\\d+)`, 'm')) || [])[1];
    const summary = pick('tests') ? `${pick('tests')} tests, ${pick('pass')} pass, ${pick('fail')} fail` : 'no summary';
    if (r.status === 0) add('PASS', 'npm test', summary);
    else add('FAIL', 'npm test', `exit ${r.status === null ? r.signal : r.status}; ${summary}`);
  }

  const ok = !results.some((r) => r.status === 'FAIL');
  return { ok, results };
}

export function format({ ok, results }) {
  const out = [];
  for (const r of results) {
    out.push(`${r.status.padEnd(4)} ${r.name}: ${r.msg}`);
    for (const d of r.details) out.push(`       ${d}`);
  }
  out.push(ok ? 'READY: no blocking problems (nothing was changed or published)' : 'NOT READY: fix the FAIL lines above');
  return out.join('\n');
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--skip-tests') opts.skipTests = true;
    else if (a === '--root' || a === '--baseline') opts[a.slice(2)] = argv[++i];
    else if (a === '-h' || a === '--help') opts.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  if (opts.help) {
    console.log('usage: node scripts/release-dryrun.mjs [--root DIR] [--baseline FILE] [--skip-tests]');
    process.exit(0);
  }
  const res = dryRun(opts);
  console.log(format(res));
  process.exit(res.ok ? 0 : 1);
}
