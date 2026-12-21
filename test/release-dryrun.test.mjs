import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  SCRIPT_FILE, parseHeader, compareVersions, parseChangelog, featureLines, mentioned, headerDiff, dryRun, format,
} from '../scripts/release-dryrun.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(root, 'scripts', 'release-dryrun.mjs');

// Synthetic userscript: the real header shape, a stub body.
function script(version, { grants = ['GM_getValue', 'GM_setValue'], connects = [], body = '' } = {}) {
  return [
    '// ==UserScript==',
    '// @name         Claude AI Chat Exporter',
    '// @namespace    https://github.com/tyhallcsu/claude-ai-chat-exporter',
    `// @version      ${version}`,
    '// @match        https://claude.ai/*',
    ...grants.map((g) => `// @grant        ${g}`),
    ...connects.map((c) => `// @connect      ${c}`),
    '// @license      MIT',
    '// ==/UserScript==',
    '',
    '(function () {',
    `  const VERSION = '${version}';`,
    body,
    '})();',
    '',
  ].join('\n');
}

function changelog(sections) {
  return ['# Changelog', '', '## [Unreleased]', '',
    ...sections.map(([v, added]) => `## [${v}] - 2026-12-20\n\n### Added\n${added.map((a) => `- ${a}`).join('\n')}\n`),
  ].join('\n');
}

const GF = '# Title\n\n## Features\n\n- **ZIP with attachments.** One zip with attachment text.\n\n## Changelog\n\n- **2026.12.20.1**: zip.\n';

function tmpRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-dryrun-'));
  for (const [f, s] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), s);
  return dir;
}

const cli = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
const byName = (res, n) => res.results.find((r) => r.name === n);

function gitIn(dir, ...args) {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false',
    '-c', 'tag.gpgsign=false', ...args], { cwd: dir, stdio: 'ignore' });
}

test('parseHeader reads repeated keys and rejects a missing block', () => {
  const h = parseHeader(script('2026.12.20.1', { grants: ['A', 'B'], connects: ['127.0.0.1'] }));
  assert.equal(h.one('@version'), '2026.12.20.1');
  assert.deepEqual(h.all('@grant'), ['A', 'B']);
  assert.deepEqual(h.all('@connect'), ['127.0.0.1']);
  assert.equal(parseHeader('// no header here\n'), null);
  // The real script's header parses too.
  const real = parseHeader(fs.readFileSync(path.join(root, SCRIPT_FILE), 'utf8'));
  assert.ok(real.all('@match').length >= 1);
});

test('compareVersions orders YYYY.MM.DD.N numerically', () => {
  assert.equal(compareVersions('2026.12.15.10', '2026.12.15.9'), 1);
  assert.equal(compareVersions('2026.12.15.1', '2026.12.15.1'), 0);
  assert.equal(compareVersions('2026.09.30.1', '2026.12.04.1'), -1);
});

test('parseChangelog skips Unreleased and featureLines reads ### Added only', () => {
  const md = changelog([['2026.12.20.1', ['New thing (#1).']], ['2026.12.15.1', ['Old thing.']]])
    + '\n### Fixed\n- not a feature\n';
  const s = parseChangelog(md);
  assert.deepEqual(s.map((x) => x.version), ['2026.12.20.1', '2026.12.15.1']);
  assert.deepEqual(featureLines(s[0].body), ['New thing (#1).']);
  assert.deepEqual(featureLines(s[1].body), ['Old thing.']);
});

test('mentioned matches on the significant words of the first sentence', () => {
  assert.ok(mentioned('ZIP export with attachments (#24). Long details here.', GF));
  assert.ok(!mentioned('Keyboard shortcut remapping for power users.', GF));
});

test('headerDiff lists added and removed @match/@grant/@connect/@require only', () => {
  const a = parseHeader(script('1.1.1.1', { grants: ['A', 'B'] }));
  const b = parseHeader(script('1.1.1.2', { grants: ['B', 'C'], connects: ['example.com'] })
    .replace('// @license      MIT', '// @require      https://cdn.example/x.js\n// @license      Apache'));
  assert.deepEqual(headerDiff(a, b), [
    '+ @grant C', '- @grant A', '+ @connect example.com', '+ @require https://cdn.example/x.js',
  ]);
});

test('ready candidate (no git): passes, prints the header diff and size delta', () => {
  const prev = script('2026.12.15.1');
  const dir = tmpRepo({
    [SCRIPT_FILE]: script('2026.12.20.1', { grants: ['GM_getValue', 'GM_setValue', 'GM_download'], connects: ['127.0.0.1'], body: '  // more\n' }),
    'CHANGELOG.md': changelog([['2026.12.20.1', ['ZIP export with attachments (#24).']], ['2026.12.15.1', ['x']]]),
    'greasyfork.md': GF,
    'prev.user.js': prev,
  });
  const res = dryRun({ root: dir, baseline: path.join(dir, 'prev.user.js'), skipTests: true });
  assert.equal(res.ok, true, format(res));
  assert.equal(byName(res, 'header').status, 'PASS');
  assert.match(byName(res, 'version').msg, /newer than last release 2026\.12\.15\.1/);
  const diff = byName(res, 'header-diff');
  assert.equal(diff.status, 'INFO');
  assert.deepEqual(diff.details, ['+ @grant GM_download', '+ @connect 127.0.0.1']);
  assert.equal(byName(res, 'greasyfork').status, 'PASS');
  assert.match(byName(res, 'size').msg, /bytes \(\+\d+\), \d+ lines \(\+3\)/);
  assert.equal(byName(res, 'npm test').status, 'SKIP');
  const out = format(res);
  assert.match(out, /^INFO header-diff: 2 change\(s\)/m);
  assert.match(out, /^ {7}\+ @grant GM_download$/m);
  assert.match(out, /^READY/m);
});

test('CLI exits 1 when @version is not the top CHANGELOG entry', () => {
  const dir = tmpRepo({
    [SCRIPT_FILE]: script('2026.12.20.1'),
    'CHANGELOG.md': changelog([['2026.12.15.1', ['x']]]),
    'greasyfork.md': GF,
  });
  const r = cli(['--root', dir, '--skip-tests']);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /^FAIL version: @version 2026\.12\.20\.1 != top CHANGELOG entry 2026\.12\.15\.1$/m);
  assert.match(r.stdout, /^WARN header-diff: no previous release header/m);
  assert.match(r.stdout, /^NOT READY/m);
});

test('fails when @version is not newer than the last release', () => {
  const dir = tmpRepo({
    [SCRIPT_FILE]: script('2026.12.01.1'),
    'CHANGELOG.md': changelog([['2026.12.01.1', ['x']], ['2026.12.15.1', ['y']]]),
  });
  const res = dryRun({ root: dir, skipTests: true });
  assert.equal(res.ok, false);
  assert.match(byName(res, 'version').msg, /not newer than last release 2026\.12\.15\.1/);
});

test('fails on a broken header or a VERSION constant mismatch', () => {
  let dir = tmpRepo({ [SCRIPT_FILE]: '(function(){})();\n', 'CHANGELOG.md': changelog([['2026.12.20.1', []]]) });
  let res = dryRun({ root: dir, skipTests: true });
  assert.equal(byName(res, 'header').status, 'FAIL');
  assert.equal(res.ok, false);
  dir = tmpRepo({
    [SCRIPT_FILE]: script('2026.12.20.1').replace("VERSION = '2026.12.20.1'", "VERSION = '2026.12.15.1'"),
    'CHANGELOG.md': changelog([['2026.12.20.1', []]]),
  });
  res = dryRun({ root: dir, skipTests: true });
  assert.match(byName(res, 'header').msg, /const VERSION '2026\.12\.15\.1' != @version 2026\.12\.20\.1/);
});

test('a feature missing from greasyfork.md is a WARN, not a failure', () => {
  const dir = tmpRepo({
    [SCRIPT_FILE]: script('2026.12.21.1'),
    'CHANGELOG.md': changelog([['2026.12.21.1', ['Keyboard shortcut remapping for power users.', 'ZIP export with attachments.']]]),
    'greasyfork.md': GF,
  });
  const res = dryRun({ root: dir, skipTests: true });
  const gf = byName(res, 'greasyfork');
  assert.equal(gf.status, 'WARN');
  assert.match(gf.msg, /^1 of 2 Added line\(s\) not found in Features; changelog line missing$/);
  assert.match(gf.details[0], /Keyboard shortcut remapping/);
  assert.match(gf.details[1], /no \*\*2026\.12\.21\.1\*\* line/);
  assert.equal(res.ok, true);
});

test('git repo: baseline from the release tag, and an already-tagged @version fails', () => {
  const dir = tmpRepo({
    [SCRIPT_FILE]: script('2026.12.15.1'),
    'CHANGELOG.md': changelog([['2026.12.15.1', ['x']]]),
  });
  gitIn(dir, 'init', '-q');
  gitIn(dir, 'add', '.');
  gitIn(dir, 'commit', '-qm', 'release');
  gitIn(dir, 'tag', 'v2026.12.15.1');

  let res = dryRun({ root: dir, skipTests: true });
  assert.match(byName(res, 'version').msg, /v2026\.12\.15\.1 is already tagged/);
  assert.equal(res.ok, false);

  fs.writeFileSync(path.join(dir, SCRIPT_FILE), script('2026.12.20.1', { connects: ['api.example'] }));
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), changelog([['2026.12.20.1', ['y']], ['2026.12.15.1', ['x']]]));
  res = dryRun({ root: dir, skipTests: true });
  assert.equal(res.ok, true, format(res));
  const diff = byName(res, 'header-diff');
  assert.match(diff.msg, /vs tag v2026\.12\.15\.1/);
  assert.deepEqual(diff.details, ['+ @connect api.example']);
});

test('git repo without tags: baseline is the commit that set the last @version', () => {
  const dir = tmpRepo({ [SCRIPT_FILE]: script('2026.12.10.1', { grants: ['OLD'] }), 'CHANGELOG.md': '' });
  gitIn(dir, 'init', '-q');
  gitIn(dir, 'add', '.');
  gitIn(dir, 'commit', '-qm', 'one');
  fs.writeFileSync(path.join(dir, SCRIPT_FILE), script('2026.12.15.1', { grants: ['MID'] }));
  gitIn(dir, 'commit', '-qam', 'release 15');
  fs.writeFileSync(path.join(dir, SCRIPT_FILE), script('2026.12.15.1', { grants: ['MID'], body: '// fix' }));
  gitIn(dir, 'commit', '-qam', 'body only');
  fs.writeFileSync(path.join(dir, SCRIPT_FILE), script('2026.12.20.1', { grants: ['NEW'] }));
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), changelog([['2026.12.20.1', ['y']], ['2026.12.15.1', ['x']]]));

  let res = dryRun({ root: dir, skipTests: true });
  let diff = byName(res, 'header-diff');
  assert.match(diff.msg, /set @version 2026\.12\.15\.1/);
  assert.deepEqual(diff.details, ['+ @grant NEW', '- @grant MID']);

  // CHANGELOG has no earlier release: fall back to the previous header change.
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), changelog([['2026.12.20.1', ['y']]]));
  res = dryRun({ root: dir, skipTests: true });
  diff = byName(res, 'header-diff');
  assert.match(diff.msg, /previous header change/);
  assert.deepEqual(diff.details, ['+ @grant NEW', '- @grant MID']);
});

test('npm test result is a blocking check', () => {
  const nested = process.env.RELEASE_DRYRUN_NESTED;
  delete process.env.RELEASE_DRYRUN_NESTED;
  try {
    const files = (code) => ({
      [SCRIPT_FILE]: script('2026.12.20.1'),
      'CHANGELOG.md': changelog([['2026.12.20.1', []]]),
      'package.json': JSON.stringify({ scripts: { test: `node -e "process.exit(${code})"` } }),
    });
    let res = dryRun({ root: tmpRepo(files(0)), skipTests: false });
    assert.equal(byName(res, 'npm test').status, 'PASS');
    assert.equal(res.ok, true, format(res));
    res = dryRun({ root: tmpRepo(files(1)), skipTests: false });
    assert.equal(byName(res, 'npm test').status, 'FAIL');
    assert.match(byName(res, 'npm test').msg, /^exit 1/);
    assert.equal(res.ok, false);
  } finally {
    if (nested !== undefined) process.env.RELEASE_DRYRUN_NESTED = nested;
  }
});

test('dry run changes nothing in the checked repo', () => {
  const files = {
    [SCRIPT_FILE]: script('2026.12.20.1'),
    'CHANGELOG.md': changelog([['2026.12.20.1', ['x']], ['2026.12.15.1', ['y']]]),
    'greasyfork.md': GF,
  };
  const dir = tmpRepo(files);
  cli(['--root', dir, '--skip-tests']);
  assert.deepEqual(fs.readdirSync(dir).sort(), Object.keys(files).sort());
  for (const [f, s] of Object.entries(files)) assert.equal(fs.readFileSync(path.join(dir, f), 'utf8'), s);
});
