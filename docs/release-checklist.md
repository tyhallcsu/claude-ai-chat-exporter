# Greasy Fork release checklist

How a new version of `claude-ai-chat-exporter.user.js` goes out. Greasy Fork syncs the
script from raw `main`, so **merging a version bump to `main` is publishing**. Steps marked
**Tyler's OK** don't happen until Tyler has approved them for this release. Lane workers
never bump `@version`, tag, release or touch Greasy Fork; the coordinator does that.

## 1. Prepare the release candidate (coordinator, on a branch)

1. Branch from an up-to-date `main` (`git fetch origin && git switch -c release/vYYYY.MM.DD.N origin/main`).
2. Set the new version in both places in `claude-ai-chat-exporter.user.js`: the `@version`
   header line and `const VERSION`. Format `YYYY.MM.DD.N`, newer than the last release.
3. In `CHANGELOG.md`, rename `## [Unreleased]` entries into a new
   `## [YYYY.MM.DD.N] - YYYY-MM-DD` section at the top (leave an empty `## [Unreleased]` above it).
4. In `greasyfork.md`, add a Features bullet for each user-facing `### Added` line and a
   `- **YYYY.MM.DD.N**: ...` line under Changelog.

Nothing here is pushed to `main`. The branch can be thrown away.

## 2. Run the dry run

```sh
npm run release:dryrun          # or: node scripts/release-dryrun.mjs
```

It changes nothing (no network, no writes, no tag, no publish) and prints one line per check:

| Check | FAIL (blocks) when | Notes |
|---|---|---|
| `header` | the `// ==UserScript==` block is missing, lacks `@name`/`@namespace`/`@version`/`@match`, `@version` isn't `YYYY.MM.DD.N`, or `const VERSION` differs | |
| `version` | `@version` isn't the top `CHANGELOG.md` entry, isn't newer than the previous CHANGELOG release, or `v<version>` is already tagged | |
| `header-diff` | never | lists every added/removed `@match`, `@grant`, `@connect`, `@require` vs the last release (tag `v<last>`, else the commit that set `@version <last>`, else the previous header change) |
| `greasyfork` | never (WARN) | `### Added` lines of the new version that the `greasyfork.md` Features list doesn't seem to mention, and a missing changelog line. Internal lines (tests, tooling) can be ignored |
| `size` | never | file size and line count change vs the same baseline |
| `npm test` | the suite fails | `--skip-tests` skips it (SKIP, not PASS) |

Exit 0 means ready (`READY`), exit 1 means at least one FAIL (`NOT READY`). Fix FAILs on the
branch and run it again. `--baseline <file>` diffs against a specific older `.user.js` instead.

## 3. Review (Tyler)

Send Tyler the dry-run output. Tyler reviews:

- **The `header-diff` list.** Any new `@grant`, `@connect` or `@require` changes what the
  script may do and is shown to every user on update; a new `@match` widens where it runs.
- The WARN lines and the CHANGELOG section that will become the release notes.
- The size delta, if it's unexpectedly large.

## 4. Approve — **Tyler's OK**

Tyler says go for this exact version and commit. No approval, no release.

## 5. Bump on `main` — **Tyler's OK**

Open the release PR from the branch (`release: vYYYY.MM.DD.N`), re-run the dry run on the
final head, and merge it. This is the step that publishes: Greasy Fork picks up raw `main`.

## 6. Tag and GitHub release — **Tyler's OK**

```sh
git fetch origin && git tag vYYYY.MM.DD.N origin/main && git push origin vYYYY.MM.DD.N
gh release create vYYYY.MM.DD.N -R tyhallcsu/claude-ai-chat-exporter --notes-file <section> claude-ai-chat-exporter.user.js
```

Notes are the new CHANGELOG section. After tagging, the dry run on `main` reports
`already tagged`; that is expected.

## 7. Greasy Fork sync — **Tyler's OK**

Greasy Fork syncs from raw `main` on its own, usually within a few hours. To force it, Tyler
uses **Update and sync now** on the script's admin page; paste `greasyfork.md` as the
description if it changed. Then check the public script page shows the new version.

## 8. Wrap up

Update `handoff.md` and `progress.json` with the released version, tag and PRs.
