<div align="center">

<img src="assets/repository-banner.jpg" alt="Claude AI Chat Exporter — layered message cards flowing into Markdown, JSON, and HTML files" width="1200">

# Claude AI Chat Exporter

**Keep a readable copy of the conversation. Choose the format that fits your next step.**

[![JavaScript](https://img.shields.io/badge/JavaScript-Userscript-f7df1e?style=flat-square&logo=javascript&logoColor=black)](claude-ai-chat-exporter.user.js) [![Formats](https://img.shields.io/badge/Export-MD_·_JSON_·_HTML-c56b45?style=flat-square)](#output-format) [![License: MIT](https://img.shields.io/badge/License-MIT-48443e?style=flat-square)](LICENSE)

[Install](#install) · [Choose a format](#choose-your-format) · [Screenshots](#screenshots) · [Export preview](#export-preview) · [Troubleshooting](#troubleshooting) · [Roadmap](#roadmap)

</div>

A Tampermonkey / Violentmonkey / Greasemonkey userscript that exports Claude AI conversations from [claude.ai](https://claude.ai) to **Markdown**, **JSON**, or **HTML**.

Author: [sharmanhall](https://greasyfork.org/en/users/866731-sharmanhall). Mirrors and source live in this GitHub repo; the script is published on Greasy Fork at [claude-ai-chat-exporter](https://greasyfork.org/en/scripts/574914-claude-ai-chat-exporter).

## Choose your format

| Format | Use it for |
|---|---|
| **Markdown** | Notes and handoffs: readable headings with optional thinking, tools, and attachment text |
| **JSON** | Analysis: structured messages and raw metadata; inclusion toggles do not filter it |
| **HTML** | Browser reading: styled cards with light/dark support and a minimal renderer |

**HTML safety:** raw-content injection is tracked in [#9](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/9). Prefer JSON or Markdown viewed as plain text for untrusted conversations until this is fixed.

**One conversation at a time.** Exports follow the active branch of an owned chat, or the available shared-chat snapshot. This is not an account-wide backup or an original-attachment downloader.

## Install

- **Greasy Fork:** <https://greasyfork.org/en/scripts/574914-claude-ai-chat-exporter>
- **GitHub raw (direct):** [claude-ai-chat-exporter.user.js](https://github.com/tyhallcsu/claude-ai-chat-exporter/raw/main/claude-ai-chat-exporter.user.js)

**Recommended source for the current GitHub code:** [Install the userscript](https://github.com/tyhallcsu/claude-ai-chat-exporter/raw/main/claude-ai-chat-exporter.user.js). Check the version shown by your manager before replacing an existing install. The Greasy Fork listing may lag GitHub; publication parity is tracked in [#7](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/7).

Open either link in a browser with [Tampermonkey](https://www.tampermonkey.net/) (or Violentmonkey / Greasemonkey) installed and confirm the install prompt.

## Features

- **API-first extraction** — reads the conversation directly from Claude's internal API instead of clicking each copy button. This avoids one copy-button operation per message when the API path succeeds.
- **DOM fallback** — if the API call fails (auth change, new endpoint), falls back to the classic copy-button + clipboard interception flow (chat pages only; shared chats have no copy buttons).
- **Branched threads** — walks from the current leaf through `parent_message_uuid` so you get only the active thread, not every branch from edited messages.
- **Rich content types** — renders `text`, `thinking`, `tool_use`, `tool_result`, and attachments.
- **Three formats** — Markdown (default), JSON (full structured dump), HTML (standalone styled page).
- **Settings panel** — toggle thinking blocks, tool calls, attachments, timestamps, and clipboard-vs-download.
- **Usage tracker** — shows your Claude session and weekly usage limits (percent used and time until reset) under the chat composer and in the options panel. It's on by default and each placement can be turned off. It reads the same usage data as Claude's own settings page, and a failed usage lookup never affects exports. The idea was inspired by [Claude Inline Usage Tracker](https://greasyfork.org/en/scripts/567949-claude-inline-usage-tracker) by LMFuture; this is an independent implementation.
- **Project bulk export** — on a project page (`https://claude.ai/project/<id>`), **⚙ → Export all chats in this project** (or the menu command) downloads every chat in the project, one file per chat, in the current format, plus a JSON manifest that lists each chat as exported, failed (with the reason) or skipped. Chats are fetched one at a time with a pause between them, rate-limit responses (HTTP 429) are retried with backoff, one chat failing doesn't stop the rest, and the status toast shows progress with a **Cancel** button. Your browser may ask once to allow multiple downloads. Bulk export always downloads; the clipboard option doesn't apply.
- **Batch export of picked chats** — **⚙ → Batch export…** (or the menu command) lists your recent chats, or on a project page that project's chats, with a checkbox per chat, a title filter, **Select all** / **Select none** (acting on the chats the filter shows) and a live count. **Export selected** runs the checked chats through the same batch runner as project export: one file per chat, a JSON manifest (`"source": "selection"`), progress, **Cancel**, 429 backoff and per-chat errors. The list comes from read-only GETs (`chat_conversations_v2`, paginated, falling back to `chat_conversations`; the shapes are unconfirmed). The dialog uses native checkboxes and buttons; Escape closes it and returns focus to the ⚙ button.
- **Preview, redaction and JSON fields** — **⚙ → Preview…** (or the **Preview export…** menu command) shows the export in the current format, read-only, before you download or copy it, with the message count, size and where the messages came from (conversation API, RPC route, shared-chat API or copy-button fallback). In the same dialog you can turn on redaction of emails, phone numbers and URLs and add your own words or `/regex/flags` (one per line); every match becomes `[redacted]`. For JSON, checkboxes pick which fields to include: ids, timestamps, model, source URL, attachments, thinking blocks and tool use. Both settings are saved and apply to every export (single, ZIP, project and batch), and the options panel says when either is on. Redaction runs on the conversation text, title, source URL, attachment names and text, and JSON string values; ids, timestamps and sender fields are left alone. A redacted file says so (`Redacted:` line in Markdown and HTML, a `redaction` list in JSON), and a filtered JSON file has a `json_fields.omitted` list. Automatic redaction can miss things, so read the preview before you share. Everything happens in the page; nothing is uploaded.
- **Keyboard shortcut** — `Alt+Shift+E` triggers an export with the current format.
- **Menu commands** — per-format export entries in the userscript manager menu.
- **Safe clipboard patching** — the DOM fallback always restores `navigator.clipboard.writeText` in `finally`, after the capture attempt, including when that attempt throws. This does not guarantee a complete fallback export.

## Usage

1. Open any conversation at `https://claude.ai/chat/<id>`. Shared chats at `https://claude.ai/share/<id>` are also supported when your signed-in account has access to them.
2. Click the **Export** button in the bottom-right corner, or press `Alt+Shift+E`.
3. Click the **⚙** gear to open the options panel and change format / toggles.

**Quick start:** install → reload Claude → open an owned or accessible shared conversation → choose options with **⚙** → click **Export**. Downloads are the default; clipboard output is optional.

Files use the conversation title and export date, such as `Weekend_plan_2026-09-29.md`. Review the saved file before sharing it, especially when the exporter reports a fallback.

## Screenshots

### Export options at a glance

Choose Markdown, JSON, or HTML, select which content to include, and switch between a download and clipboard output.

<p align="center">
  <img src="assets/screenshots/export-options-v2026.09.29.3.png" alt="Claude Chat Exporter v2026.09.29.3 options panel with format tabs, inclusion toggles, clipboard setting, author credit, and project links" width="420">
</p>

*Maintainer-supplied screenshot of v2026.09.29.3. Markdown is selected, all inclusion switches are on, and clipboard output is off. JSON retains raw fields as explained in [Options](#options).*

### Where to find it in Claude

![Annotated browser screenshot highlighting the exporter options panel, Export button, and settings gear in the bottom-right corner of Claude](assets/screenshots/exporter-in-claude-v2026.09.29.3.png)

*The red arrow and outline identify the exporter controls. The supplied image already obscures account and conversation identifiers; those redactions are preserved. These screenshots show the interface, not proof of a completed export.*

## Export preview

![Actual HTML export from two synthetic messages about a balcony herb garden](assets/demo-export.png)

**Demonstration:** this is HTML output from v2026.04.22.1, rendered from two synthetic messages. The sample is a format preview, not a current-version compatibility test. It is not a screenshot of a real Claude conversation. [Open the generated HTML source](assets/demo-export.html).

## Output format

### Markdown
````markdown
# My Conversation Title

- **Exported:** 2026-04-22T...
- **Exporter:** Claude AI Chat Exporter v2026.04.22.1
- **Source:** https://claude.ai/chat/...

---

## Human — Apr 22, 2026, 9:15 PM

Hello Claude...

---

## Claude — Apr 22, 2026, 9:15 PM

> **[thinking]**
>
> > The user is asking...

Here's my response.

**→ tool_use: `web_search`**

```json
{ "query": "..." }
```
````

### JSON
Full structured dump including message UUIDs, timestamps, and raw `content` parts — useful for downstream processing.

### HTML
Standalone single-file HTML page with light/dark styling.

## Options

| Option | Default | Description |
| --- | --- | --- |
| Format | Markdown | Output format |
| Include thinking blocks | ✅ | Extended thinking content |
| Include tool use / results | ✅ | `tool_use` and `tool_result` blocks |
| Include attachments | ✅ | Attachment names and available extracted text; no original-file download |
| Include timestamps | ✅ | Show `created_at` in message headings |
| Copy to clipboard | ❌ | Skip the download and copy the output instead |
| Download as ZIP with attachments | ❌ | Download one `.zip` holding the export file, each attachment's extracted text (`attachments/`) and a `manifest.json`. Attachments with no contents in the API response (images, most uploaded files) are listed as "not downloadable". Ignored when **Copy to clipboard** is on |
| Download as one ZIP (project pages) | ❌ | Project bulk export saves every chat, its attachment text and the manifest in a single `.zip`, so the browser doesn't ask about multiple downloads |
| Redact emails / phone numbers / URLs (Preview…) | ❌ | Replace each match with `[redacted]` in every format. Phone numbers are North American style (`555-010-0199`, `(555) 010-0199`, `+1 555.010.0199`) |
| Custom redaction list (Preview…) | empty | One entry per line: a word or phrase (any case, whole word) or `/regex/flags`. Invalid patterns are skipped and named in the preview |
| JSON fields to include (Preview…) | all | Uncheck ids, timestamps, model, source URL, attachments, thinking or tool use to leave them out of JSON. With everything checked, JSON is the unchanged raw export |

Options persist across sessions via `GM_setValue`.

ZIP archives are written in the browser with no compression and no extra network requests: they contain only what the conversation API already returned. Attachment text is saved as `<message number>_<file name>` (with `.txt` added when the original wasn't a text file); duplicate names get ` (2)`, ` (3)` and so on. The manifest lists every attachment as `included`, `not downloadable` or `skipped` (over the 256 MB archive limit) and never contains file URLs.

The thinking, tool, and attachment toggles affect Markdown and HTML rendering. **JSON retains the active thread's raw content and attachment fields even when those toggles are off.** Its structured timestamps are retained too. To leave fields out of JSON, uncheck them under **JSON fields to include** in **⚙ → Preview…**; the raw output stays the default.

## Limitations and privacy

- The API request uses your existing signed-in browser session on the current Claude origin. This script contains no external upload endpoint; output is downloaded locally or copied to the clipboard. Treat exported files as private conversation data.
- Claude's internal API, organization cookie, and page selectors may change. An API-first implementation is not a guarantee of compatibility with every current account or interface.
- The DOM fallback captures copyable messages present on the page. Unloaded messages and rich API metadata may be missing. If a copy action times out, review the exported text and sender order before relying on the result.
- Attachments are represented by names and available extracted content. Image content becomes an `[image]` placeholder; original images and uploaded files are not bundled, even in a ZIP (they appear in its manifest as "not downloadable").
- HTML is a standalone styled document with a minimal renderer, not a full Markdown engine or a reproduction of Claude's interface.
- If export fails, confirm you are on a conversation page, signed in, and the userscript is enabled for the page. If clipboard output is unavailable, turn off **Copy to clipboard** and try downloading. The current clipboard path may report success even when a browser write fails; verify the actual paste.

This is an independent userscript, not an official Anthropic export tool. No private account access is needed to inspect the source or view the synthetic preview.

## Troubleshooting

| Symptom | What to check |
|---|---|
| No Export button | Enable the script for `claude.ai` / `app.claude.ai`, reload the page, and check the userscript manager's site permissions |
| Shared chat says no access | Sign in to an account allowed to view it, open the share URL, and reload. The snapshot path needs the organization cookie; it cannot bypass access restrictions |
| “API unavailable and no copy buttons found” | Confirm the installed version and route. Shared-chat support was added in v2026.09.29.1; owned-chat fallback requires matching copy controls on the page |
| “API returned 404 for this chat … no copy buttons were found” | Scheduled-task chats load through a newer claude.ai API the exporter doesn't call yet. Update to v2026.12.04.1 or later, which finds the current copy buttons; scroll so every message has loaded, then export again |
| “Copied” but nothing pastes | Update to v2026.09.29.2 or later, which reports failed clipboard writes as errors. Otherwise, turn off clipboard output and download instead |
| Missing messages or wrong speaker | Compare against the conversation, particularly after fallback timeouts; do not rely on a partial export as a complete record |
| Code formatting looks wrong | Update to v2026.09.29.2 or later (safe HTML escaping, blank lines in code, collision-safe fences). If it persists, open an issue with a synthetic example |

For a bug report, include the script version, browser, userscript manager, `/chat/` versus `/share/` route type, output format, and a **synthetic** example if possible. Remove private conversation text, account IDs, cookies, tokens, and signed attachment links from screenshots and logs before posting.

## Roadmap

The following are **proposals and known issues, not shipped capabilities**. Each has its own issue so scope, discussion, and progress stay separate.

### Feature proposals

- [Add an export preview with redaction and explicit JSON filtering](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/22) (implemented: ⚙ → Preview…, see Features)
- [Export selected messages or a range from the active thread](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/23)
- [Offer an optional ZIP archive with accessible original attachments](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/24)
- [Add user-selected batch exports with progress and cancellation](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/25) (implemented: ⚙ → Batch export…, see Features)
- [Add an offline regression suite for export fidelity and browser failures](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/26)

### Fixed in v2026.09.29.2

- [HTML export passes raw HTML through (#9)](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/9)
- [HTML code blocks with blank lines (#10)](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/10)
- [Clipboard failures reported as success (#11)](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/11)
- [DOM fallback text shifting to the wrong message (#12)](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/12)
- [Attachment names escaped in Markdown (#13)](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/13)
- [Non-chat pages treated as chats (#14)](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/14)
- [Text-only messages exported as empty (#15)](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/15)
- [Triple backticks breaking code fences (#16)](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/16)

Shipped in v2026.09.29.3: [options-panel author credit and UI refresh (#8)](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/8), and [Greasy Fork parity (#7)](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/7) is confirmed.

## Contributing

Start with an existing issue or [open a focused issue](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/new). Use synthetic fixtures when working on extraction and formatting. Keep changes small and include reproduction steps and validation results in the PR. Do not attach real chat exports or authentication material.

Run `npm test` (Node 22+, no dependencies) for the offline regression suite, and `node --check claude-ai-chat-exporter.user.js` for a syntax check. CI runs both on every push and pull request.

The suite loads the userscript in a Node `vm` context with stubbed `fetch`, clipboard, DOM, timers and `GM_*` APIs, and uses synthetic fixtures in `test/fixtures/`. It makes no network requests and uses no real conversations. It covers owned and shared response shapes, flat and branched threads, all three formats, hostile-text escaping, attachment fences, preferences, clipboard failures, DOM-fallback timeouts and restoration, and the usage tracker. Known bugs are kept as `todo` tests with a note. It does not prove live Claude compatibility; see [Testing](#testing) for the browser harness.

## Testing

- `npm test`: the offline suite above. Node only, no install, no browser, no network.
- `npm run e2e`: an end-to-end harness in headless Chromium ([Playwright](https://playwright.dev), a dev dependency). Run `npm install` once, and `npx playwright install chromium` if no Chromium for that Playwright version is cached.

`e2e/server.mjs` serves a fake claude.ai on `127.0.0.1`: one stand-in chat page for every route and made-up JSON for the endpoints the script reads (`chat_conversations/<id>`, the paginated `chat_conversations_v2` list, the plain-array `projects/<id>/conversations` list; one chat returns 404 on both the REST and RPC routes). The page loads `e2e/gm-shim.js` (`GM_getValue`/`GM_setValue` on `localStorage`, and recorders for notifications, menu commands and the clipboard), then the unmodified userscript. The tests in `e2e/exporter.e2e.mjs` click through range export (#23), ZIP output (#24), preview with redaction and the JSON field filter (#22), project bulk export (#39) and the batch chat picker with one ZIP (#25), and check the downloaded files through Playwright's download events. After each test they also check:

- No page threw an error.
- No request went anywhere but the local server. Everything else is blocked.
- Every API call was a GET. The only POSTs allowed are read-style `ConversationService` RPC methods.

If Playwright or its browser isn't installed, the e2e tests are skipped with the reason shown. Set `E2E_REQUIRE=1` to make that a failure. Like `npm test`, this harness doesn't prove live claude.ai compatibility, because the endpoint shapes are the same guesses the fixtures use.

## Changelog

See [CHANGELOG.md](CHANGELOG.md) and [Releases](https://github.com/tyhallcsu/claude-ai-chat-exporter/releases).

## License

MIT — see [LICENSE](LICENSE).

Originally based on v2026.04.21.2 by [sharmanhall](https://greasyfork.org/en/users/866731-sharmanhall).
