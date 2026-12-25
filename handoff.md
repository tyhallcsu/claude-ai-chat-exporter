# Handoff — claude-ai-chat-exporter (updated 2026-12-24)

Machine-readable state: [`progress.json`](progress.json). History: [`CHANGELOG.md`](CHANGELOG.md), [Releases](https://github.com/tyhallcsu/claude-ai-chat-exporter/releases).
Worker findings, the Node harness and its fixture: [`docs/notes/`](docs/notes/).

## Resume point
**Unreleased on `main` (2026-12-24):** fixes from the [2026-12-24 audit](docs/audits/2026-12-24-next-work.md): #72 (project list and retry), #73 (DOM fallback keeps messages it could not copy), #74 (phone redaction, file names, ZIP limit), #77 (readable HTML export, panel accessibility). See `CHANGELOG.md` "Unreleased". They reach Greasy Fork only with a `@version` bump on `main`, which needs the maintainer's OK. Option+Shift+E on macOS still needs a check in a live browser.

Everything is merged to `main`; there's no half-finished code. The latest release is **v2026.12.15.1** (ZIP export #24, chat picker #25, preview + redaction #22, international phone redaction; PRs #53 #55 #56 #58 #59 #60), released 2026-12-15; Greasy Fork auto-syncs from raw `main` (it synced 2026.12.10.1 on its own after several hours).

- Repo path: `~/Documents/GitHub/claude-ai-chat-exporter` (a normal clone, not a worktree). Remote `tyhallcsu/claude-ai-chat-exporter` (public).
- Branch: `main`. This checkpoint was made on `chore/checkpoint-2026-09-29` and squash-merged (PR #35).
- Last confirmed `origin/main` before this checkpoint: `f56398c80c91f51adab3bc8f9f4d46e101f7424e`. The checkpoint squash commit comes after it (`git log -1 origin/main`).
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
- `npm test`: 282 tests, all pass, 0 todo; the browser e2e runs in CI (node:test, no dependencies). The writeText-restore bug is fixed (cut18-clip).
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

## In review: DOM fallback for current markup (v2026.12.04.1)
- Branch `fix/dom-fallback-testids`, PR open, not merged. Scheduled-task chats (`/chat/<uuid>`, title starts with a lightning bolt) failed with "API unavailable and no copy buttons found on page."
- The DOM fallback now matches `[data-testid="user-message-actions"]` / `[data-testid="message-actions"]` (role from the testid), falling back to the legacy `[role="group"][aria-label="Message actions"]` + feedback-button heuristic. A non-ok chat API status is surfaced in the final error.
- Offline coverage: `test/dom-fallback.test.js` with `test/fixtures/dom-testids.html` and `dom-legacy.html`, parsed by `test/helpers/mini-dom.js`.
- Not yet verified live on claude.ai after the change; the release/tag is created after merge.

## Partially completed / pending
- **#6: GitHub Support purge.** Waiting on the maintainer's private request to GitHub Support.
- **Tampermonkey-installed end-to-end test:** not run, because the Chrome extension wasn't connected. The in-page run above covers the same code.
- **The live no-access error on a share link:** covered by unit tests only.

## To do
- **In review (lane rpc, task 88): ConversationService RPC route implemented against guessed shapes** — see [`docs/notes/rpc-route.md`](docs/notes/rpc-route.md); the live capture (task 157) still has to confirm the method and shapes. Original note: On 2026-12-04 the REST call `GET /api/organizations/{org}/chat_conversations/{id}?tree=true&rendering_mode=messages&render_all_tools=true` returned 404 for a scheduled-task chat (another org gave 403). claude.ai's own page also gets that 404 and loads the chat through Connect-RPC at `claude.ai/claudeai-rpc/anthropic.bard.api.v1alpha.ConversationService/<Method>`. Which method fetches the transcript, and its request/response shape, is unknown; capture it from a live session (method name, request body, response JSON) before adding an API path. Until then these chats export only through the copy-button fallback, without thinking/tool/attachment detail.
- #22–#26: feature proposals (the roadmap in the README). #26 is partly covered by `npm test`.

## Conventions (public repo)
- Every commit, PR and issue uses the `tyhallcsu` identity. Commits use the author `tyhallcsu <16804423+tyhallcsu@users.noreply.github.com>`; gh runs per command with `GH_TOKEN="$(gh auth token --user tyhallcsu)"`.
- PII-scan every staged diff, issue body and PR body before publishing. No emails, account names or local config paths.
- Open an issue first, then fix. Use a branch, then a PR, then a squash-merge. Bump `@version` and `VERSION`, add a CHANGELOG entry, and create a release for each shipped version.
- Workers were run using isolated local Claude Code configurations. Account/config details are intentionally excluded from the public repository.

## Resume commands
```bash
cd ~/Documents/GitHub/claude-ai-chat-exporter
git fetch --prune && git checkout main && git pull --ff-only
git log --oneline -5 && npm test
GH_TOKEN="$(gh auth token --user tyhallcsu)" gh issue view 31 --repo tyhallcsu/claude-ai-chat-exporter
```
Then pick the next roadmap item (#22–#26). Open or confirm its issue first, then branch, PR, squash-merge and release.
