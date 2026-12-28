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

**HTML safety:** since v2026.09.29.2 ([#9](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/9), fixed) every piece of conversation text in an HTML export (message text, code, thinking, tool input and output, attachment names and text, the title and the source link) is HTML-escaped, and the file contains no scripts. Offline tests feed hostile markup through it. The page is still a local file built from conversation text, so treat exports of untrusted chats with the usual care.

**One conversation by default.** A normal export follows the active branch of an owned chat, or the available shared-chat snapshot. Project export and batch export (below) save several chats you choose, one file each. This is not an account-wide backup or an original-attachment downloader: attachments are saved as their extracted text only.

## Install

**Choose a revision.** The [release archive](https://github.com/tyhallcsu/claude-ai-chat-exporter/releases) holds fixed downloads. The raw link below follows the latest commit on `main`. A version label alone may not distinguish the files. For example, [commit 3c21ece](https://github.com/tyhallcsu/claude-ai-chat-exporter/commit/3c21ece) adds a warning about missing earlier messages after the [2026.12.26.1 release](https://github.com/tyhallcsu/claude-ai-chat-exporter/releases/tag/v2026.12.26.1), while both files declare the same version.

When reporting a missing message, include the install source and revision. Use an invented example and keep real conversations, attachments and account details private.

- **Greasy Fork:** <https://greasyfork.org/en/scripts/574914-claude-ai-chat-exporter>
- **GitHub raw (direct):** [claude-ai-chat-exporter.user.js](https://github.com/tyhallcsu/claude-ai-chat-exporter/raw/main/claude-ai-chat-exporter.user.js)

**Recommended source for the current GitHub code:** [Install the userscript](https://github.com/tyhallcsu/claude-ai-chat-exporter/raw/main/claude-ai-chat-exporter.user.js). Check the version shown by your manager before replacing an existing install. Greasy Fork syncs from GitHub `main` on its own and can lag it by a few hours ([#7](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/7), resolved).

Open either link in a browser with [Tampermonkey](https://www.tampermonkey.net/) (or Violentmonkey / Greasemonkey) installed and confirm the install prompt.

## Features

- **API-first extraction** — reads the conversation directly from Claude's internal API instead of clicking each copy button. This avoids one copy-button operation per message when the API path succeeds.
- **DOM fallback** — if the API call fails (auth change, new endpoint), falls back to the classic copy-button + clipboard interception flow (chat pages only; shared chats have no copy buttons). After a 429 (also an RPC 429 after a REST 403/404), a 5xx or a network error, a single export of a chat first waits about 3 s and tries the API once more; other 401, 403 and 404 answers are not retried. A fallback export says so: the status ends in `(copy-button fallback: no thinking, tools, attachments or timestamps)`, Markdown gets a `Read from:` header line, HTML a note in its header, and JSON an `"extraction": "copy-button fallback"` field.
- **Branched threads** — walks from the current leaf through `parent_message_uuid` so you get only the active thread, not every branch from edited messages.
- **Rich content types** — renders `text`, `thinking`, `tool_use`, `tool_result`, and attachments. Images show as `[image]`, and block types the exporter doesn't know show as `[unsupported content: <type>]` (JSON keeps the raw data). In Markdown and HTML, a multi-line string in a tool input (artifact code, `file_text`, `new_str` and similar) is shown as its own code block, with a language when the input names one; the rest of the input stays JSON. Sources cited in a message's text are listed under it as **Sources**, with links for `http`/`https` URLs, and a tool-result item keeps its title and URL. The live artifact and citation shapes are unconfirmed, so these fields are read tolerantly.
- **Three formats** — Markdown (default), JSON (full structured dump), HTML (standalone styled page).
- **Range export** — **⚙ → Select messages to export…** (or the menu command) lists the active thread's messages with checkboxes and a range box (`1-3, 5`), plus Select all, Reset and a live "N of M selected · K omitted" count. Skipped runs are replaced by an omitted-messages marker (JSON adds `selection` and `{ omitted, count, from, to }` entries). The plain **Export** button still exports the whole thread. Native controls; Enter applies a range, Escape closes the dialog.
- **ZIP with attachments** — turn on **Download as ZIP with attachments** and the export is one `.zip`: the export file, each attachment's extracted text under `attachments/`, and a `manifest.json` (`included`, `not downloadable` or `skipped`). Nothing extra is fetched, file URLs are never stored, and entry names are sanitized. Project and batch export have a **Download as one ZIP** option.
- **Settings panel** — toggle thinking blocks, tool calls, attachments, timestamps, and clipboard-vs-download.
- **Usage tracker** — shows your Claude session and weekly usage limits (percent used and time until reset) under the chat composer and in the options panel. It's on by default and each placement can be turned off. It reads the same usage data as Claude's own settings page, and a failed usage lookup never affects exports. The idea was inspired by [Claude Inline Usage Tracker](https://greasyfork.org/en/scripts/567949-claude-inline-usage-tracker) by LMFuture; this is an independent implementation.
- **Project bulk export** — on a project page (`https://claude.ai/project/<id>`), **⚙ → Export all chats in this project** (or the menu command) downloads every chat in the project, one file per chat, in the current format, plus a JSON manifest that lists each chat with `status` `ok`, `failed` (with the error) or `skipped`. Chats are fetched one at a time with a pause between them. A rate-limit response (HTTP 429) is retried up to 3 times with backoff starting at 5 s, and a 5xx answer or a network failure up to 2 times; one chat failing doesn't stop the rest. If you press Cancel during a backoff, that chat is not fetched again and is listed as skipped. If the chat list could not be read in full, the manifest has `"incomplete": true` and an `incomplete_reason`; a chat that doesn't fit in the one ZIP (256 MB or 65535 files) is listed as skipped, and the manifest has `"archive_full": true`. Once the ZIP is full (the file limit, less space left than both 64 KB and the smallest chat added, or 10 chats in a row too big for the space left), the remaining chats are not fetched and are listed as skipped. The status toast shows progress with a **Cancel** button. Your browser may ask once to allow multiple downloads (or tick **Download as one ZIP** to get a single file and avoid the prompt). Bulk export always downloads; the clipboard option doesn't apply.
- **Batch export of picked chats** — **⚙ → Batch export…** (or the menu command) lists your recent chats, or on a project page that project's chats, with a checkbox per chat, a title filter, **Select all** / **Select none** (acting on the chats the filter shows) and a live count. **Export selected** runs the checked chats through the same batch runner as project export: one file per chat, a JSON manifest (`"source": "selection"`), progress, **Cancel**, the same retries and per-chat errors. The list comes from read-only GETs (`chat_conversations_v2`, paginated, falling back to `chat_conversations`; the shapes are unconfirmed). The dialog uses native checkboxes and buttons; Escape closes it and returns focus to the ⚙ button.
- **Preview, redaction and JSON fields** — **⚙ → Preview…** (or the **Preview export…** menu command) shows the export in the current format, read-only, before you download or copy it, with the message count, size and where the messages came from (conversation API, RPC route, shared-chat API or copy-button fallback). In the same dialog you can turn on redaction of emails, phone numbers and URLs and add your own words or `/regex/flags` (one per line); every match becomes `[redacted]`. For JSON, checkboxes pick which fields to include: ids, timestamps, model, source URL, attachments, thinking blocks and tool use. Both settings are saved and apply to every export (single, ZIP, project and batch), and the options panel says when either is on. Redaction runs on the conversation text, title, source URL, attachment names and text, and JSON string values; ids, timestamps and sender fields are left alone. A redacted file says so (`Redacted:` line in Markdown and HTML, a `redaction` list in JSON), and a filtered JSON file has a `json_fields.omitted` list. Automatic redaction can miss things, so read the preview before you share. With **Download as ZIP with attachments** on, the JSON inside the ZIP leaves out attachment URL fields (keys ending in `url`), so it differs from the preview there. Everything happens in the page; nothing is uploaded.
- **Multi-org usage bar** — the usage tracker lists every organization on your account (active org first, compact rows under an org-name header). A row whose percent can't be read shows "—", never 0%, and if the active org's usage can't be read no other org's usage is shown in its place.
- **RPC route for scheduled-task chats** — when the conversation API answers 404 or 403 (scheduled-task chats), the exporter tries claude.ai's own ConversationService RPC route (read-style methods only, names read from the page's scripts, with `GetConversationTree` / `GetConversation` as fallbacks) before the copy-button fallback, so thinking, tool use and attachments can come through. The request and response shapes are **unconfirmed** against a live session ([notes](docs/notes/rpc-route.md)), so a file read this way is labelled `Read from: RPC route (response shape unconfirmed)` (JSON: `"extraction": "RPC route"`; project and batch manifests: the chat's `extraction` field). If the thread can't be followed back to its first message, the file gets a `Thread:` warning line (JSON: `"thread_incomplete": true`). If both routes fail, the error names them.
- **Opt-in tracker bridge** — off by default. With **Send usage to the Mac tracker** on and a token pasted from the tracker's Settings, the script posts your active org's usage (hashed org id plus limit windows) to `127.0.0.1:47613` at most once a minute and fails silently. See [docs/usage-bridge.md](docs/usage-bridge.md).
- **Keyboard shortcut** — `Alt+Shift+E` triggers an export with the current format (Option+Shift+E on macOS). In a text field, such as the chat box, Option+Shift+E types `´` as usual and doesn't export.
- **Menu commands** — the userscript manager menu has Export (current format, Markdown, JSON or HTML), Export all chats in this project, Preview export…, Export selected messages…, Batch export chats… and Toggle options panel.
- **Safe clipboard patching** — the DOM fallback always restores the page's exact `navigator.clipboard.writeText` (its own property, or none so the prototype method shows through) in `finally`, after the capture attempt, including when that attempt throws. This does not guarantee a complete fallback export.

## Usage

1. Open any conversation at `https://claude.ai/chat/<id>`. Shared chats at `https://claude.ai/share/<id>` are also supported when your signed-in account has access to them.
2. Click the **Export** button in the bottom-right corner, or press `Alt+Shift+E`.
3. Click the **⚙** gear to open the options panel and change format / toggles.
4. Optional extras in the same panel:
   - **Preview…** to read (and redact or filter) the export before saving it.
   - **Select messages to export…** to export a range of the active thread.
   - **Batch export…** to tick several chats (your recent chats, or the project's on a project page) and export them together.
   - On a `/project/<id>` page, **Export all chats in this project**.
   - **Download as ZIP with attachments** to get one archive instead of a single file.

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
> The user is asking...

Here's my response.

**→ tool_use: `web_search`**

```json
{ "query": "..." }
```
````

### JSON
Full structured dump including message UUIDs, timestamps, and raw `content` parts — useful for downstream processing.

### HTML
Standalone single-file HTML page with light/dark styling. Thinking is a styled quote, tool calls, tool results and attachments are collapsible `<details>` blocks, multi-line tool input fields are `<pre>` blocks, cited sources are a numbered list, and images are `[image]` placeholders; message text gets the minimal renderer (paragraphs and fenced code).

## Options

| Option | Default | Description |
| --- | --- | --- |
| Format | Markdown | Output format |
| Include thinking blocks | ✅ | Extended thinking content |
| Include tool use / results | ✅ | `tool_use` and `tool_result` blocks. Artifacts are `tool_use` blocks, so turning this off hides them too |
| Include attachments | ✅ | Attachment names and available extracted text; no original-file download |
| Include timestamps | ✅ | Show `created_at` in message headings |
| Copy to clipboard | ❌ | Skip the download and copy the output instead |
| Download as ZIP with attachments | ❌ | Download one `.zip` holding the export file, each attachment's extracted text (`attachments/`) and a `manifest.json`. Attachments with no contents in the API response (images, most uploaded files) are listed as "not downloadable". Ignored when **Copy to clipboard** is on |
| Download as one ZIP (project and batch export) | ❌ | Project bulk export and batch export save every chat, its attachment text and the manifest in a single `.zip`, so the browser doesn't ask about multiple downloads |
| Redact emails / phone numbers / URLs (Preview…) | ❌ | Replace each match with `[redacted]` in every format. Phone numbers are North American style (`555-010-0199`, `(555) 010-0199`, `+1 555.010.0199`) or international with a leading `+` country code (`+44 20 7946 0958`, `+49 30 901820`). A bare 10-digit run counts only when its area code starts with 2-9 (`8005550199`), so unix timestamps (`1735084800`) stay, and so do the digits after a decimal point (`3.1415926535`) |
| Custom redaction list (Preview…) | empty | One entry per line: a word or phrase (any case, whole word) or `/regex/flags`. Invalid patterns are skipped and named in the preview |
| Show usage under chat composer | ✅ | Usage strip under the chat box |
| Show usage in options panel | ✅ | Usage section in this panel |
| Send usage to the Mac tracker | ❌ | Opt-in bridge to `127.0.0.1:47613`; also needs the token below |
| Tracker token | empty | Token pasted from the tracker's Settings; stored locally with `GM_setValue`, sent only to the tracker |
| JSON fields to include (Preview…) | all | Uncheck ids, timestamps, model, source URL, attachments, thinking or tool use to leave them out of JSON. With everything checked, JSON is the unchanged raw export |

Options persist across sessions via `GM_setValue`.

ZIP archives are written in the browser with no compression and no extra network requests: they contain only what the conversation API already returned. Attachment text is saved as `<message number>_<file name>` (with `.txt` added when the original wasn't a text file); duplicate names get ` (2)`, ` (3)` and so on. The manifest lists every attachment as `included`, `not downloadable` or `skipped` (over the 256 MB archive limit) and never contains file URLs. When attachments are skipped for space, the manifest has `"archive_full": true` and the status says how many were left out.

The thinking, tool, and attachment toggles affect Markdown and HTML rendering. **JSON retains the active thread's raw content and attachment fields even when those toggles are off.** Its structured timestamps are retained too. To leave fields out of JSON, uncheck them under **JSON fields to include** in **⚙ → Preview…**; the raw output stays the default.

## Limitations and privacy

- **Where requests go.** All requests use your existing signed-in browser session and go only to claude.ai (and `app.claude.ai`). The script has no external upload endpoint; output is downloaded locally or copied to the clipboard. Treat exported files as private conversation data.
- **Read-only.** Every request is a GET or a read-style RPC call. The script never edits, deletes or creates conversations, or changes settings.
- **What each feature requests.**
  - Single export: that conversation (`chat_conversations/<id>`, or `chat_snapshots/<id>` for shared chats); on a 404/403 the RPC route's read methods.
  - Range, Preview and ZIP: the same conversation request; ZIP and Preview add nothing, and attachment text comes from that response.
  - Project export: `projects/<id>/conversations` (or paginated `conversations_v2`), then each chat.
  - Batch export: `chat_conversations_v2` (or `chat_conversations`) for the list, then each chosen chat.
  - Usage bar: claude.ai's usage and organization endpoints, the same data as Claude's settings page.
- **The one exception: the opt-in tracker bridge.** Off by default. When you turn it on and paste a token, the script sends redacted usage numbers (hashed org id, limit kind, model, percent, reset time; no cookies, emails, org names or conversation text) to `127.0.0.1:47613` on your own machine, via `GM_xmlhttpRequest` with `@connect 127.0.0.1`. Nothing leaves your computer.
- **Redaction is best-effort.** It runs in the page and catches emails, North American and `+`-prefixed international phone numbers, URLs and your custom list; read the preview before sharing.
- Claude's internal API, organization cookie, and page selectors may change. An API-first implementation is not a guarantee of compatibility with every current account or interface.
- The DOM fallback captures copyable messages present on the page. Unloaded messages and rich API metadata (thinking, tools, attachments, timestamps) are missing, and the export is labelled as a copy-button fallback. A message whose copy times out, or that has no copy button, stays in place as `*[message N could not be copied]*`; the status and the file header give the count. Review the exported text and sender order before relying on the result.
- Attachments are represented by names and available extracted content. Image content, including base64 images and files inside tool results, becomes a placeholder in Markdown and HTML (JSON keeps the raw data); original images and uploaded files are not bundled, even in a ZIP (they appear in its manifest as "not downloadable").
- HTML is a standalone styled document with a minimal renderer, not a full Markdown engine or a reproduction of Claude's interface.
- If export fails, confirm you are on a conversation page, signed in, and the userscript is enabled for the page. If clipboard output is unavailable, turn off **Copy to clipboard** and try downloading. Since v2026.09.29.2 a failed browser clipboard write is reported as an error, but when your userscript manager's `GM_setClipboard` is used it gives no confirmation, so verify the actual paste.

This is an independent userscript, not an official Anthropic export tool. No private account access is needed to inspect the source or view the synthetic preview.

## Troubleshooting

| Symptom | What to check |
|---|---|
| No Export button | Enable the script for `claude.ai` / `app.claude.ai`, reload the page, and check the userscript manager's site permissions |
| Shared chat says no access | Sign in to an account allowed to view it, open the share URL, and reload. The snapshot path needs the organization cookie; it cannot bypass access restrictions |
| “API unavailable and no copy buttons found” | Confirm the installed version and route. Shared-chat support was added in v2026.09.29.1; owned-chat fallback requires matching copy controls on the page |
| “API returned 404 for this chat (scheduled-task chats use a newer API) and no copy buttons were found” | This version didn't try the RPC route. Update to v2026.12.10.1 or later, which tries claude.ai's read-only RPC route on a 404 or 403 and then the current copy buttons; scroll so every message has loaded, then export again |
| Browser asks to allow multiple downloads | Project and batch export save one file per chat, which browsers treat as multiple downloads. Allow it once for claude.ai, or turn on **Download as one ZIP** in the project panel or batch dialog to get a single `.zip` |
| Project or batch list is empty, or “could not list chats” | The chat-list endpoints (`projects/<id>/conversations`, `conversations_v2`, `chat_conversations_v2`) and their response shapes are unconfirmed against live claude.ai and may differ for your account. Check you are signed in and on the right project page, then report the script version and status text in an issue |
| “the RPC route failed (… 404, … 404)” on a scheduled-task chat | The RPC route's method names and shapes are unconfirmed. The exporter then falls back to the copy buttons (no thinking or tool detail); scroll so every message has loaded and export again |
| Usage shows “—” | The percent couldn't be read for that limit; it is shown as unknown rather than 0% |
| Tracker bridge sends nothing | It needs both the toggle and the token from the tracker's Settings, the tracker listening on `127.0.0.1:47613`, and your manager allowing `127.0.0.1` connections. Failures are silent by design |
| “Copied” but nothing pastes | Update to v2026.09.29.2 or later, which reports failed clipboard writes as errors. Otherwise, turn off clipboard output and download instead |
| Missing messages or wrong speaker | Compare against the conversation, particularly after fallback timeouts; do not rely on a partial export as a complete record |
| Code formatting looks wrong | Update to v2026.09.29.2 or later (safe HTML escaping, blank lines in code, collision-safe fences). If it persists, open an issue with a synthetic example |

For a bug report, include the script version, browser, userscript manager, `/chat/` versus `/share/` route type, output format, and a **synthetic** example if possible. Remove private conversation text, account IDs, cookies, tokens, and signed attachment links from screenshots and logs before posting.

## Roadmap

Each item has its own issue so scope, discussion, and progress stay separate. Items marked implemented or fixed have shipped; the rest are proposals, not shipped capabilities.

### Feature proposals

- [Add an export preview with redaction and explicit JSON filtering](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/22) (implemented: ⚙ → Preview…, see Features)
- [Export selected messages or a range from the active thread](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/23) (implemented: ⚙ → Select messages to export…, see Features)
- [Offer an optional ZIP archive with accessible original attachments](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/24) (implemented as attachment text, see Features; original files are not downloaded)
- [Add user-selected batch exports with progress and cancellation](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/25) (implemented: ⚙ → Batch export…, see Features)
- [Add an offline regression suite for export fidelity and browser failures](https://github.com/tyhallcsu/claude-ai-chat-exporter/issues/26) (implemented: `npm test`, see [Testing](#testing))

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

The suite loads the userscript in a Node `vm` context with stubbed `fetch`, clipboard, DOM, timers and `GM_*` APIs, and uses synthetic fixtures in `test/fixtures/`. It makes no network requests and uses no real conversations. It covers owned and shared response shapes, flat and branched threads, all three formats, hostile-text escaping, attachment fences, preferences, clipboard failures, DOM-fallback timeouts and restoration, and the usage tracker. Known bugs, when there are any, are kept as `todo` tests with a note (there are none at the moment). It does not prove live Claude compatibility; see [Testing](#testing) for the browser harness.

## Testing

- `npm test`: the offline suite above. Node only, no install, no browser, no network.
- `npm run release:dryrun`: checks a release candidate without changing anything (header, version vs CHANGELOG, `@match`/`@grant`/`@connect`/`@require` diff vs the last release, greasyfork.md coverage, size, `npm test`). See [docs/release-checklist.md](docs/release-checklist.md).
- `npm run e2e`: an end-to-end harness in headless Chromium ([Playwright](https://playwright.dev), a dev dependency). Run `npm install` once, and `npx playwright install chromium` if no Chromium for that Playwright version is cached.

`e2e/server.mjs` serves a fake claude.ai on `127.0.0.1`: one stand-in chat page for every route and made-up JSON for the endpoints the script reads (`chat_conversations/<id>`, the paginated `chat_conversations_v2` list, the plain-array `projects/<id>/conversations` list; one chat returns 404 on both the REST and RPC routes). The page loads `e2e/gm-shim.js` (`GM_getValue`/`GM_setValue` on `localStorage`, and recorders for notifications, menu commands and the clipboard), then the unmodified userscript. The tests in `e2e/exporter.e2e.mjs` click through range export (#23), ZIP output (#24), preview with redaction and the JSON field filter (#22), project bulk export (#39) and the batch chat picker with one ZIP (#25), and check the downloaded files through Playwright's download events. Failure paths are covered too: a failed export's error toast stays until its × is pressed, Cancel during a project export, a 429 followed by a 200, and focus returning to ⚙ after Escape. After each test they also check:

- No page threw an error.
- No request went anywhere but the local server. Everything else is blocked.
- Every API call was a GET. The only POSTs allowed are read-style `ConversationService` RPC methods.

If Playwright or its browser isn't installed, the e2e tests are skipped with the reason shown. Set `E2E_REQUIRE=1` to make that a failure. Like `npm test`, this harness doesn't prove live claude.ai compatibility, because the endpoint shapes are the same guesses the fixtures use.

## Changelog

See [CHANGELOG.md](CHANGELOG.md) and [Releases](https://github.com/tyhallcsu/claude-ai-chat-exporter/releases).

## License

MIT — see [LICENSE](LICENSE).

Originally based on v2026.04.21.2 by [sharmanhall](https://greasyfork.org/en/users/866731-sharmanhall).
