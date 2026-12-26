# Claude AI Chat Exporter

Export Claude conversations, including **chats shared with you**, to **Markdown, JSON, or HTML** with one click.

by [sharmanhall](https://greasyfork.org/en/users/866731-sharmanhall) · Source and issues: [GitHub](https://github.com/tyhallcsu/claude-ai-chat-exporter)

## Features

- **Your chats and shared chats.** Works on `claude.ai/chat/<id>` and on `claude.ai/share/<id>` links that were shared with your account.
- **API-first extraction.** Reads the same conversation data the Claude web app uses, so the export includes the full active thread rather than just what's visible on screen.
- **Three formats:** Markdown (`.md`), JSON (`.json`) and standalone HTML (`.html`, with all message text safely escaped).
- **Rich content:** thinking blocks, tool calls and results, attachments, and timestamps. Each one can be switched on or off.
- **Readable artifacts and sources.** Artifact code and other multi-line tool inputs come out as real code blocks. Sources cited in a reply are listed under it.
- **Branched threads.** Follows the branch you're currently viewing.
- **Usage tracker.** Shows your session and weekly usage limits for every organization on your account, under the chat box and in the options panel (on by default; each can be turned off). Inspired by [Claude Inline Usage Tracker](https://greasyfork.org/en/scripts/567949-claude-inline-usage-tracker); independent implementation.
- **Export a range.** **⚙ → Select messages to export…** lets you tick messages or type a range like `1-3, 5`; skipped messages are marked as omitted.
- **ZIP with attachments.** One `.zip` with the export, each attachment's extracted text and a `manifest.json`. Images and files with no text in the API response are listed as "not downloadable"; original files are not downloaded.
- **Project export.** On a Project page, **Export all chats in this project** saves one file per chat plus a manifest, with progress, Cancel, and retries after rate limits or brief server and network errors. Tick **Download as one ZIP** to avoid your browser's multiple-downloads prompt.
- **Batch export.** **⚙ → Batch export…** lists your recent chats (or the project's) with checkboxes, a title filter and Select all / none, then exports the ones you pick.
- **Preview, redaction and JSON fields.** **⚙ → Preview…** shows the export before you save it. Optionally redact emails, phone numbers, URLs and your own words or `/regex/`, and choose which fields JSON keeps. Redaction is best-effort, so read the preview before sharing.
- **Copy instead of download.** Optionally puts the export on your clipboard.
- **Scheduled-task chats.** If the normal API says 404 or 403, the script tries claude.ai's own read-only RPC route first (response shape not yet confirmed), then Claude's copy buttons.
- **Fallback.** On your own chats, falls back to Claude's copy buttons if the API is unavailable. A brief API failure is retried once first, and a fallback export is labelled as such (it has no thinking, tools, attachments or timestamps).

## Usage

1. Open a Claude chat or a shared chat link.
2. Click **Export** (bottom-right), press **Alt+Shift+E** (not while typing in a text field on a Mac), or use the userscript menu.
3. Click **⚙** to choose the format and options (including ZIP, Preview, range and batch export).

Shared chats export only when your signed-in account has access to them. Otherwise the script says so clearly.

## Privacy

Everything runs in your browser. The script only calls claude.ai's own API with your existing session, using read-only requests (it never changes your chats or settings), and uploads nothing. Each export feature uses only the conversation and chat-list requests it needs; ZIP, Preview and redaction add no requests.

The one exception is an optional, **off-by-default** usage bridge. If you turn it on and paste a token, it sends redacted usage numbers (hashed org id, limit kind, percent, reset time; no cookies, emails or conversation text) to `127.0.0.1` on your own computer, at most once a minute. Nothing leaves your machine.

## Troubleshooting

- **Browser asks to allow multiple downloads:** project and batch export save one file per chat. Allow it once, or tick **Download as one ZIP**.
- **Chat list empty or "could not list chats":** the chat-list endpoints are unconfirmed against live claude.ai and may differ for your account. Report your version in a GitHub issue.
- **Scheduled-task chat exports without thinking or tools:** the RPC route is unconfirmed, so the script fell back to the copy buttons. Scroll so every message has loaded, then export again.

## Changelog

Full history: [CHANGELOG.md](https://github.com/tyhallcsu/claude-ai-chat-exporter/blob/main/CHANGELOG.md) · [Releases](https://github.com/tyhallcsu/claude-ai-chat-exporter/releases)

- **2026.12.26.1**: cited sources listed under each reply; artifact code as real code blocks; cleaner HTML export with scripts and remote loads blocked; brief server and network errors are retried; incomplete lists, full ZIPs and copy-button fallbacks are labelled clearly; safer redaction and file names; Option+Shift+E works on a Mac.
- **2026.12.15.1**: ZIP export with attachments; pick chats for batch export; export preview with redaction (emails, phones incl. international, URLs, custom words) and JSON field filter; safer batch file names.
- **2026.12.10.1**: export selected messages or a range; export every chat in a Project (with progress and cancel); usage bar for every org, "—" for unknown percent; scheduled-task chats try claude.ai's RPC route; opt-in bridge to a local Mac usage tracker (off by default).
- **2026.12.04.1**: the copy-button fallback works with claude.ai's current page layout, so scheduled-task chats export again; clearer error when it can't.
- **2026.09.30.1**: usage tracker (session and weekly limits) under the composer and in the options panel.
- **2026.09.29.3**: refreshed options panel with author credit and links.
- **2026.09.29.2**: safer HTML export, plus fixes for code blocks, clipboard reporting, the DOM fallback, attachment names and non-chat pages.
- **2026.09.29.1**: export shared chats (`claude.ai/share/<id>`).
- **2026.04.22.1**: rewrite with API-first extraction, JSON/HTML formats, thinking/tool/attachment support, and an options panel.
