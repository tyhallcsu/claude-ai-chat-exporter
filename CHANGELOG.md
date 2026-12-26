# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions use the
script's `YYYY.MM.DD.N` scheme and are tagged as `vYYYY.MM.DD.N`.

## [Unreleased]

### Fixed
- A project or batch ZIP also stops after 10 chats in a row were skipped for size. A project with one tiny chat almost never hit the old "under both 64 KB and the smallest chat" rule, so every later chat was fetched only to be skipped. A smaller chat that still fits within those 10 is added and starts the count again; the chats not fetched are listed as `skipped` with "Archive size limit reached.", and the manifest has `"archive_full": true`.
- A ZIP that leaves out attachments for lack of space no longer reports plain success. A project or batch export ends in the error state with the number of attachments left out, and its manifest has `"archive_full": true`; a single-chat ZIP ends in the warning state with the same count and `archive_full` in its manifest. Attachments the API gave no contents for (`not downloadable`) don't count.
- An export no longer silently cuts a chat to its last messages when the thread walk stops on a parent message that isn't in the API response (for example a partial RPC answer). The file says so: Markdown gets a `Thread:` header line, HTML a `Thread:` note, and JSON `"thread_incomplete": true`; the status ends in the warning state with `(thread incomplete: earlier messages may be missing)`, and the preview shows it. In a project or batch export the chat's manifest entry has `thread_incomplete`, and the summary counts those chats. A first message whose parent is claude.ai's root id, empty or missing, and ordinary branches from edited messages, are not flagged.

## [2026.12.26.1] - 2026-12-26

### Added
- Markdown and HTML exports list the sources cited in a message's text under it as **Sources** (links only for `http`/`https` URLs), and a tool-result item keeps its title and URL. Chats read through the RPC route keep their citations too.

### Changed
- HTML export renders thinking as a styled quote, tool calls, tool results and attachments as collapsible `<details>` blocks, and images as a placeholder, instead of showing the exporter's own Markdown markup (`**`, `>`, backticks). Every value stays HTML-escaped; message text keeps the minimal paragraph and code-fence rendering.
- Markdown and HTML show artifact code and other multi-line tool input fields as their own code blocks, with a language when the input names one, instead of one long JSON string. Single-line inputs and JSON exports are unchanged, and **Include tool use / results** still hides artifacts. The live artifact input shape is unconfirmed.
- A single export of a chat retries the conversation API once, about 3 s later, after a 429 (also an RPC 429 after a REST 403/404), a 5xx or a network error, before using the copy buttons. Other 401, 403 and 404 answers are not retried. If the page has moved to another chat by then, the export stops with an error instead of copying the other chat's messages.
- An export made through the copy-button fallback is labelled: the status ends in `(copy-button fallback: no thinking, tools, attachments or timestamps)`, Markdown gets a `Read from:` header line, the HTML header a note, and JSON an `extraction` field. The export preview shows the same label, and a single-chat ZIP's `manifest.json` has `extraction` and `missed_messages`.
- An export read through the RPC route (scheduled-task chats) is labelled too: Markdown gets `Read from: RPC route (response shape unconfirmed)`, the HTML header the same note, and JSON `"extraction": "RPC route"`. This holds for project and batch exports too, whose manifest gives each such chat an `extraction` field. API exports are unchanged.
- A warning about lost or uncopied content (the copy-button fallback, or messages that could not be copied) stays on screen until you close it with its × button, like errors, and the system notification includes it. A clean export keeps the short success message.

### Fixed
- Phone redaction no longer eats decimals (`3.1415926535`) and unix timestamps (`1735084800`): a bare digit run after a decimal point is left alone, and a bare 10-digit run is redacted only when its area code starts with 2-9. Numbers with separators, 11-digit numbers with a leading `1`, and every number in a comma-separated list are redacted as before.
- File names cut at 120 characters no longer end in half an emoji (a lone surrogate that showed up as a broken character in ZIP entry and download names).
- A ZIP can no longer hold more than 65535 files, which used to write a wrapped file count. A project or batch ZIP stops at the limit like a full archive: the ZIP and manifest still download, and the chats left out are listed as `skipped` with "Archive file limit reached." A single-chat ZIP over the limit fails with a clear error.
- Base64 images and files inside tool results are no longer dumped into Markdown and HTML: they render as `[image]` or `[<type> data omitted]`. JSON still keeps the raw data.
- HTML rendering no longer slows down quadratically on messages with many unclosed code fences: fences are tokenized line by line in one pass (20,000 unclosed openers now render in milliseconds). Output for every other input is unchanged.
- Tool names with backticks and attachment names with `*`, `_`, backticks, brackets or `~` no longer break the Markdown: tool names get a longer code span and attachment names have Markdown punctuation escaped.
- Error messages (export, preview, selection, batch and project export failures) now stay on screen until you close them with their labelled × button, and screen readers announce them as alerts (`role="alert"`). Success and progress messages still go away on their own.
- The Alt+Shift+E shortcut also matches the physical E key (`e.code === 'KeyE'`), so Option+Shift+E works on macOS, where that key types `´`.
- The export preview waits for a pause in typing (250 ms) before re-rendering custom redaction patterns, and shows at most the first 200,000 characters of a large export with a note; the size, Download and Copy still use the whole export.
- Only one of the options panel, Select, Batch and Preview dialogs is open at a time, so one Escape closes the open one. Closing a dialog returns focus to the control that opened it (or the ⚙ button when that control is gone), and the ⚙ button reports `aria-expanded`.
- Project export says when its chat list is incomplete. A failed later page of `conversations_v2`, or the 40-page (2000-chat) cap, used to export what was read as if it were the whole project. The manifest now has `"incomplete": true` and an `incomplete_reason`, and the status ends in the error state with the reason.
- Batch and project exports back off when the RPC route is throttled: a REST 404 followed by an RPC 429 now counts as a 429, so the existing retry limits apply.
- Chats with branches and no current leaf pick the same branch every time when timestamps are missing or invalid: the latest valid `created_at` wins, then the highest message index.
- The DOM fallback now puts back the page's exact `navigator.clipboard.writeText` after an export, including when it throws. Before, it left a bound copy as an own property over `Clipboard.prototype.writeText`; now it restores the original own descriptor, or deletes the own property when there wasn't one.
- The DOM fallback no longer drops a message whose copy times out. It stays in the thread as `*[message N could not be copied]*`, the status toast ends with "(N messages could not be copied)", Markdown gets a `Missed:` header line, and JSON gets `missed_messages` plus `"missed": true` on the message. The export still fails when every copy times out.
- A chat API response that is 200 but not JSON (for example a bot-check page) is now reported as `200 non-JSON` in the fallback status, the no-copy-buttons error and batch errors, instead of plain "API unavailable".
- Project export no longer trusts an empty or partly paged answer from the first list endpoint: it goes on to `conversations_v2` and merges the results. When `conversations_v2` fails, a full page from the first endpoint is kept and the list is marked incomplete with the reason; an empty answer is reported as an error naming the failure (for example `conversations_v2 500`), and is "no chats" only when `conversations_v2` answers 404.
- The batch picker shows "List incomplete: <reason>" when some chats could not be listed, and the batch manifest carries `incomplete` and `incomplete_reason`. A batch of some of the listed chats that all export still ends in success; picking every listed chat ends in the error state with the reason, like a project export. A list endpoint that keeps returning the same page stops after 2 requests instead of 40.
- Project and batch exports retry a chat twice after a 5xx answer or a network failure. A network failure is reported as `API network error` instead of "No messages returned".
- ZIP exports use less memory: the archive is no longer copied into one large buffer. A chat too big for the space left is listed in the manifest as `skipped` and smaller later chats are still tried; once the space left is under both 64 KB and the smallest chat added so far, the remaining chats are not fetched and are listed as `skipped`. The manifest has `"archive_full": true` in both cases.
- The DOM fallback keeps a placeholder for a message that has no copy button when a later message has one, and counts it as missed. Before, it was dropped without a note.
- Content types the exporter doesn't know render as `[unsupported content: <type>]` in Markdown and HTML instead of disappearing. JSON still keeps the raw block.
- A timestamp that can't be parsed no longer shows as "Invalid Date".
- On a Mac, typing `´` (Option+Shift+E) in the chat box or another text field no longer starts an export or swallows the character.
- A new status message replaces a finished one that is still showing, instead of stacking on top of it.
- In project and batch exports, a chat whose connection drops mid-download is retried and reported as `API network error`, not `200 non-JSON`.
- Pressing Cancel during a rate-limit backoff in a project or batch export no longer fetches that chat again once the wait ends; it is listed as `skipped`, not `failed`.
- HTML exports carry a Content-Security-Policy that blocks scripts and remote loads, and their header says how many messages could not be copied.

### Development
- `npm run release:dryrun` (`scripts/release-dryrun.mjs`) and [docs/release-checklist.md](docs/release-checklist.md): a no-network, no-write dry run of a release candidate (header, version vs CHANGELOG, header permission diff vs the last release, greasyfork.md coverage, size delta, `npm test`), and the manual release steps with the ones that need Tyler's OK. Userscript unchanged.
- Browser end-to-end tests for HTML export, the keyboard shortcut (including the key event macOS sends for Option+Shift+E), shared chats and the copy-button fallback. `E2E_CHANNEL=chrome` runs the suite in an installed Google Chrome. Userscript unchanged.
- Browser end-to-end tests for failure paths: an error toast that stays until closed, Cancel during a project export, a 429 then 200 in a batch export, and focus returning to ⚙ after Escape. Userscript unchanged.
- Tests no longer depend on the machine's timezone: the test harness pins `TZ=America/Denver`, which the golden Markdown files were written in, so `npm test` passes in UTC (CI), Denver and Tokyo. Userscript output is unchanged.

## [2026.12.15.1] - 2026-12-15

### Added
- ZIP export with attachments (#24). The **Download as ZIP with attachments** option saves one `.zip` with the export file, each attachment's extracted text under `attachments/`, and a `manifest.json` listing every attachment as `included`, `not downloadable` (no contents in the API response, such as images) or `skipped` (over the 256 MB archive limit). Nothing extra is fetched and no file URLs are stored. Entry names are sanitized (no `../`, separators or control characters) and duplicates get ` (2)`, ` (3)`.
- Project bulk export (#39) has a **Download as one ZIP** option: every chat, its attachment text and the manifest in a single `.zip`, so the browser doesn't ask to allow multiple downloads.
- A small built-in STORE (uncompressed) ZIP writer with CRC32; no new `@grant`, `@connect` or `@require`.
- Offline tests: ZIP structure parsed back (local headers, central directory, CRCs), CRC32 known vectors, entry-name sanitizing, the attachment manifest and both download paths.
- Batch export of picked chats (#25). "Batch export…" in the options panel (or the userscript menu) lists your recent chats, or the open project's chats on a `/project/<id>` page, with checkboxes, a title filter, Select all / Select none (on the shown chats) and a live "N of M chats selected" count. Export selected runs the checked chats through the project-export batch runner (one file per chat, progress, Cancel, HTTP 429 backoff, per-chat errors) and downloads a JSON manifest with `"source": "selection"`. The recent-chat list uses read-only GETs of `chat_conversations_v2` (limit/offset pages), falling back to `chat_conversations`; both shapes are unconfirmed. Native controls; Escape closes the dialog and returns focus to the ⚙ button.
- The batch dialog has the same **Download as one ZIP** option as project export (#24, shared preference): the picked chats, their attachment text and `manifest.json` land in one `claude_chats_<date>.zip`.
- Export preview with redaction and JSON field filtering (#22). **⚙ → Preview…** (or the **Preview export…** menu command) loads the chat and shows the export in the current format in a read-only text area, with the format, message count, size and source (conversation API, RPC route, shared-chat API or copy-button fallback); **Download** and **Copy** export exactly what is shown without fetching again. Redaction (off by default) replaces emails, North American phone numbers, URLs and a custom list of words or `/regex/flags` with `[redacted]`; invalid patterns are skipped and named. JSON field checkboxes leave out ids, timestamps, model, source URL, attachments, thinking or tool use. Both are saved preferences and run in one step before rendering, so Markdown, HTML, JSON, single-chat ZIPs (export file, attachment text, manifest) and project/batch exports (files, file names, manifest) all get the same result. Redacted files carry a `Redacted:` line or a `redaction` list, filtered JSON a `json_fields.omitted` list, and the options panel says when either is on. Ids, timestamps and sender fields are never redacted. Native controls; Escape closes the dialog. With the defaults, Markdown and JSON are byte-identical to before (golden-file tests).
- `npm run e2e`: Playwright end-to-end harness (dev dependency only; the userscript is unchanged). It loads the userscript on a fake claude.ai page served from `127.0.0.1`, clicks through range export, ZIP output, preview with redaction, project bulk export and the batch chat picker, and checks the downloaded files. Requests outside the local server are blocked, and every API call is checked to be a read. `npm test` is unchanged. See README "Testing".
- Phone redaction also catches international numbers (E.164 and spaced, dotted or dashed groups, such as `+44 20 7946 0958` or `+49 30 901820`). A leading `+` and 8-15 digits are required, so dates, times, version numbers, ids and long digit runs in code blocks are left alone. Table-driven tests cover both sides.

### Fixed
- Batch and project export file names are built from the unredacted title, redacted, then sanitized, and always end with the chat id prefix; a per-run unique-name pass covers any remaining clash. Two chats whose titles redact to the same text no longer share a file name.

### Changed
- Project and recent-chat lists share one reader (pagination, dedupe, 401/403 handling). Chat list entries keep `updated_at` for display. The project export manifest adds `"source": "project"`.

## [2026.12.10.1] - 2026-12-10

### Added
- Usage bar shows every organization on the account (active org first, compact rows under an org-name header); the org list is cached for the page session.
- Usage rows with an unknown percent show "—" instead of 0%. `utilization` values in `limits[]` given as 0-1 fractions are read as percentages; the legacy `five_hour`/`seven_day` buckets stay 0-100. If the active org's usage can't be read, no other org's usage is shown in its place.
- Scheduled-task chats: when the conversation API returns 404 (or 403), the exporter tries claude.ai's ConversationService RPC route (`/claudeai-rpc/…ConversationService/<Method>`, Connect JSON) before the copy-button fallback, so thinking, tool use and attachments can be exported. Method names are read from the page's own scripts, with `GetConversationTree` / `GetConversation` as fallbacks; only read-style methods are called. The request/response shape is unconfirmed (see `docs/notes/rpc-route.md`).
- When both API routes fail, the status toast and final error name the failed routes (for example "the RPC route failed (GetConversationTree 404, GetConversation 404)").
- Offline tests for RPC method discovery, route selection and response mapping.
- Project bulk export (#39): on a `/project/<id>` page, "Export all chats in this project" (options panel or menu command) lists the project's chats and exports each one to its own file in the current format, then downloads a JSON manifest (exported / failed with reason / skipped). Read-only GETs: `projects/<id>/conversations`, falling back to the paginated `conversations_v2` (both shapes unconfirmed), then the usual per-chat conversation API with the RPC fallback. File names add the chat id prefix so same-title chats don't overwrite each other.
- Batch runner (#25 groundwork): sequential, 1.2 s between items, HTTP 429 retried up to 3 times with exponential backoff, per-item errors recorded without stopping the batch, and a Cancel button on the status toast that stops before the next item.
- Export selected messages or a range (#23). "Select messages to export…" in the options panel (or the userscript menu) loads the active thread and lists each message with a checkbox, plus a range box (`1-3, 5`), Select all, Reset and a live "N of M selected · K omitted" count. Markdown, HTML and JSON keep the selected messages in order with their speaker and thread position, and replace each skipped run with an omitted-messages marker (JSON adds `selection` and inline `{ omitted, count, from, to }` entries). The normal Export button still exports the whole active thread unchanged. All controls are native buttons, checkboxes and inputs; Enter applies a range and Escape closes the dialog.
- Opt-in usage bridge to the local Mac tracker (off by default; needs a pasted token). Posts the active org's usage, redacted to a hashed org id plus limit windows (kind, model, percent, reset), to `127.0.0.1:47613` at most once a minute and fails silently. Windows with an unknown percent are skipped, never sent as 0. See `docs/usage-bridge.md`.

## [2026.12.04.1] - 2026-12-04

### Fixed
- DOM fallback finds claude.ai's current transcript markup. Action bars are now matched by `data-testid` (`user-message-actions` for your messages, `message-actions` for Claude's), with the old `role="group"` "Message actions" bars kept as a legacy fallback. Bars without a copy button, such as a still-streaming turn, are skipped.
- Scheduled-task chats, whose conversation API call returns 404, export through the copy-button fallback instead of failing with "API unavailable and no copy buttons found on page."
- When the API fails and no copy buttons are found, the error now includes the HTTP status (for example "API returned 404 for this chat (scheduled-task chats use a newer API) and no copy buttons were found.").

### Added
- Offline DOM-fallback tests against HTML fixtures of the current and legacy markup.

## [2026.09.30.1] - 2026-09-30

### Added
- Usage tracker (#31).
  - Shows session and weekly usage limits (including model-specific weekly limits), with the percent used and time until reset.
  - Appears inline under the chat composer and in the options panel. It's on by default, and each placement can be turned off.
  - Refreshes on load, when the tab becomes visible, every 5 minutes and after each export; a manual refresh button is included.
  - A failed usage lookup hides the tracker and never affects exports.
- Regression tests for the usage tracker (38 tests total).

## [2026.09.29.3] - 2026-09-29

### Added
- Options panel credits the author (by sharmanhall, linking to the Greasy Fork profile) and links to Greasy Fork, GitHub and the issue tracker (#8).
- Greasy Fork listing text kept in the repo as `greasyfork.md` (#7).

### Changed
- Refreshed Export button, options panel and status toast.
  - Segmented format picker, toggle switches, and a close button.
  - Escape or an outside click closes the panel.
  - Busy state while exporting, and a light theme.
  - Focus outlines and ARIA roles; reduced-motion support.

## [2026.09.29.2] - 2026-09-29

### Fixed
- HTML export escapes all message text; raw HTML can no longer pass through into the exported page (#9).
- HTML export keeps fenced code blocks intact when they contain blank lines (#10).
- Clipboard mode reports an error when the copy fails instead of claiming success (#11).
- DOM fallback maps copied text to the right message when a copy times out (#12).
- Attachment names are no longer HTML-escaped in Markdown output (#13).
- Project and other non-chat pages show "Open a chat or shared chat to export" instead of a misleading API error (#14).
- Messages that carry only a top-level `text` field are exported instead of showing as empty (#15).
- Code fences grow to fit content that itself contains triple backticks (#16).

### Added
- `CHANGELOG.md`, version tags and GitHub Releases (#17).
- Node regression tests (`npm test`).

## [2026.09.29.1] - 2026-09-29

### Added
- Export shared chats (`claude.ai/share/<id>`) via the snapshot API, with a clear error when your account has no access (#2).

## [2026.04.22.1] - 2026-04-22

### Changed
- Rewrite: API-first extraction with DOM fallback.

### Added
- JSON and HTML export formats.
- `thinking`, `tool_use`, `tool_result` and attachment support.
- Branched threads followed via `current_leaf_message_uuid`.
- Settings panel and `Alt+Shift+E` shortcut.

### Fixed
- Clipboard patch is always restored on failure.

[2026.12.04.1]: https://github.com/tyhallcsu/claude-ai-chat-exporter/compare/v2026.09.30.1...v2026.12.04.1
[2026.09.30.1]: https://github.com/tyhallcsu/claude-ai-chat-exporter/compare/v2026.09.29.3...v2026.09.30.1
[2026.09.29.3]: https://github.com/tyhallcsu/claude-ai-chat-exporter/compare/v2026.09.29.2...v2026.09.29.3
[2026.09.29.2]: https://github.com/tyhallcsu/claude-ai-chat-exporter/compare/v2026.09.29.1...v2026.09.29.2
[2026.09.29.1]: https://github.com/tyhallcsu/claude-ai-chat-exporter/compare/v2026.04.22.1...v2026.09.29.1
[2026.04.22.1]: https://github.com/tyhallcsu/claude-ai-chat-exporter/releases/tag/v2026.04.22.1
