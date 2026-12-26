# Handoff — claude-ai-chat-exporter (updated 2026-12-26)

Machine-readable state: [`progress.json`](progress.json). History: [`CHANGELOG.md`](CHANGELOG.md), [Releases](https://github.com/tyhallcsu/claude-ai-chat-exporter/releases).
Worker findings, the Node harness and its fixture: [`docs/notes/`](docs/notes/).

## Resume point
**Released 2026-12-26 as v2026.12.26.1** (release PR #93, which carries the fixes from #92; also #91): fixes from the [2026-12-24 audit](docs/audits/2026-12-24-next-work.md): #72 (project list and retry), #73 (DOM fallback keeps messages it could not copy), #74 (phone redaction, file names, ZIP limit), #77 (readable HTML export, panel accessibility); from the [second audit](docs/audits/2026-12-24-next-work-2.md): #79 (skipped messages, unknown content, bad dates, HTML content policy), #80 (incomplete chat lists, retries), #81 (ZIP memory and size limit), #82 (browser tests, no userscript change); and from the [third audit](docs/audits/2026-12-25-next-work-3.md) (all nine items done): #84 (local CI script `scripts/ci_local.sh`), #85 (shortcut skips `´` typed in a text field, a new status replaces a finished one), #86 (brief API failures retried once, single-export retry, copy-button fallback labelled in the file), #87 (artifact code as real code blocks, cited sources kept), #88 (browser tests for failed exports, cancel, 429 and focus; no userscript change), #89 (README, CHANGELOG and greasyfork.md match the exporter). See `CHANGELOG.md` "Unreleased". Greasy Fork reads raw `main`, so it can pick up this code on its own, but users get it as an update only when `@version` changes on `main`, which needs the maintainer's OK. Option+Shift+E on macOS passes with a simulated key event but still needs a check on a real Mac keyboard.

Everything is merged to `main`; there's no half-finished code. The latest release is **v2026.12.26.1**; before it, **v2026.12.15.1** (ZIP export #24, chat picker #25, preview + redaction #22, international phone redaction; PRs #53 #55 #56 #58 #59 #60), released 2026-12-15; Greasy Fork auto-syncs from raw `main` (it synced 2026.12.10.1 on its own after several hours).

- Repo path: `~/Documents/GitHub/claude-ai-chat-exporter` (a normal clone, not a worktree). Remote `tyhallcsu/claude-ai-chat-exporter` (public).
- Branch: `main`.
- Background commands: none are running. Workers W1–W5 all finished (exit 0).

## Completed
| Item | Issue(s) | PR | Version |
|---|---|---|---|
| Shared-chat export (`/share/<id>` → `chat_snapshots` API) | #2 | #3 | 2026.09.29.1 |
| Handoff cleaned; `progress.json` added | #5 | #28 | — |
| HTML escaping (script injection), code blocks with blank lines, clipboard failure reporting, DOM-fallback alignment, attachment names, non-chat routes, text-only messages, backtick-safe fences; `npm test` | #9–#16 | #28 | 2026.09.29.2 |
| Options panel: "by sharmanhall" credit, links, UI refresh | #8 | #29 | 2026.09.29.3 |
| `CHANGELOG.md`, tags and releases v2026.04.22.1, v2026.09.29.1, .2, .3 (each with its `.user.js`) | #17 | #28 | — |
| Greasy Fork serves 2026.12.04.1 (code auto-syncs from raw `main`; "Update and sync now" on the admin page forces it) | #7 | — | — |
| Tip commit on `main` re-authored with the maintainer's public identity (force-with-lease, approved) | #4 | — | — |
| Handoff/progress docs, #31 decisions | — | #30, #34 | — |
| Screenshots (parallel session; privacy-checked: pixelated URL and title, clean metadata) | — | #33 | — |
| Usage tracker (inline under the composer and in the panel, on by default; clean-room) | #31 | #36 | 2026.09.30.1 |
| Docs/roadmap README (parallel Codex session) | #18–#21 closed as duplicates | #27 | — |

## Tests and reviews
- Live API check, 2026-12-26 (read-only, structure only, 24 chats): no unknown content types; citations carry `url` and `title` strings; the chat lists and conversation reads answered 200. v2026.12.26.1 has not yet been run as an installed userscript on live claude.ai.
- `npm test`: 373 tests, all pass, 0 todo (run 2026-12-26 at #93); the browser e2e runs in CI (node:test, no dependencies). The writeText-restore bug is fixed (cut18-clip).
- `node docs/notes/node-harness.js`, run from the repo root: shared export (5 msgs), 403 error, and the `/chat` route all pass.
- Live in-page run on claude.ai, v2026.09.29.3, loaded with a GM API shim:
  - **Shared chat:** Markdown, HTML and JSON all have 5 messages in order; the HTML has no `<script>`.
  - **Owned chat after SPA navigation:** calls `chat_conversations`; 8 messages.
  - **UI:** credit and links render; Escape closes the panel.
- Usage tracker, checked live in-page on claude.ai:
  - **`/new`:** the strip sits directly under the composer, showing Session, Weekly and Weekly·model rows with percentages and reset times.
  - **Toggles:** turning a placement off removes it and turning it on restores it.
  - **Owned chat after SPA navigation:** the strip re-attaches, and export still gives 8 messages.
  - **`/share/`:** no strip (the page has no composer).
- Verified `/usage` shape:
  - `limits[]` entries: `{kind: session|weekly_all|weekly_scoped, percent 0-100, resets_at, scope.model.display_name, severity, is_active}`.
  - Legacy fallback: `five_hour` / `seven_day` / `seven_day_*` = `{utilization 0-100, resets_at}`.
- Reviews: W2 (PR #3) and W3 (all of `main`); findings in `docs/notes/review-findings.md`. Every W3 finding was fixed in #28.

## DOM fallback for current markup (v2026.12.04.1, merged in #42)
- Scheduled-task chats (`/chat/<uuid>`, title starts with a lightning bolt) used to fail with "API unavailable and no copy buttons found on page."
- The DOM fallback now matches `[data-testid="user-message-actions"]` / `[data-testid="message-actions"]` (role from the testid), falling back to the legacy `[role="group"][aria-label="Message actions"]` + feedback-button heuristic. A non-ok chat API status is surfaced in the final error.
- Offline coverage: `test/dom-fallback.test.js` with `test/fixtures/dom-testids.html` and `dom-legacy.html`, parsed by `test/helpers/mini-dom.js`.
- Not recorded as verified live on claude.ai after the change.

## Partially completed / pending
- **#6: GitHub Support purge.** Waiting on the maintainer's private request to GitHub Support.
- **Tampermonkey-installed end-to-end test:** not run, because the Chrome extension wasn't connected. The in-page run above covers the same code.
- **The live no-access error on a share link:** covered by unit tests only.

## To do
All roadmap items #22–#26 and every item of the third audit have shipped. The fixes were released as v2026.12.26.1; check that Greasy Fork shows it (it still served 2026.12.15.1 minutes after the merge) and paste the new `greasyfork.md` as the description. The rest needs a live claude.ai session:
- **ConversationService RPC route (#45, merged):** built against guessed shapes. A live capture has to confirm the method and the request and response shapes; see [`docs/notes/rpc-route.md`](docs/notes/rpc-route.md).
- **Plain project list (#80):** the response shape of `projects/<id>/conversations` is unconfirmed. A full page without `has_more: false` is treated as possibly incomplete.
- **Copy-button fallback (#79):** which turns have no copy button is inferred from the fixtures.
- **Artifact and citation shapes (#87):** the artifact `tool_use` input and the text-block `citations` / web-search result fields are coded tolerantly from guessed shapes; one live capture should confirm them.
- **Mid-body network drop (#86):** how a dropped `res.json()` surfaces in Chrome, Firefox and Safari is unconfirmed.
- **Option+Shift+E** on a real Mac keyboard.

## Conventions (public repo)
- Every commit, PR and issue uses the `tyhallcsu` identity. Commits use the author `tyhallcsu <16804423+tyhallcsu@users.noreply.github.com>`; gh runs per command with `GH_TOKEN="$(gh auth token --user tyhallcsu)"`.
- PII-scan every staged diff, issue body and PR body before publishing. No emails, account names or local config paths.
- Open an issue first, then fix. Use a branch, then a PR, then rebase-and-merge. For a release (needs the maintainer's OK), bump `@version` and `VERSION`, add a CHANGELOG entry, and create a release for each shipped version.
- Workers were run using isolated local Claude Code configurations. Account/config details are intentionally excluded from the public repository.

## Resume commands
```bash
cd ~/Documents/GitHub/claude-ai-chat-exporter
git fetch --prune && git checkout main && git pull --ff-only
git log --oneline -5 && npm test
GH_TOKEN="$(gh auth token --user tyhallcsu)" gh issue view 31 --repo tyhallcsu/claude-ai-chat-exporter
```
Then pick from the To do list above. Open or confirm an issue first, then branch, PR, and rebase-and-merge. A release is a separate step.
