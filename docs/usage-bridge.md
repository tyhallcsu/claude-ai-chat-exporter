# Usage bridge contract

Optional, **off by default**. The userscript pushes the usage limits it has already decoded to a tracker app on the same Mac. This file is the shared contract: the userscript (this repo) is the sender, the Mac tracker implements the receiver.

## Enabling
Options panel → Usage → **Send usage to the Mac tracker**, plus the token pasted from the tracker's Settings (stored with `GM_setValue`, field `trackerToken`). Both are required; with either missing nothing is sent.

## Request
```
POST http://127.0.0.1:47613/v1/usage
Content-Type: application/json
X-Tracker-Token: <token from the tracker's Settings>
```
Sent with `GM_xmlhttpRequest` (`@connect 127.0.0.1` only), after each successful usage-bar refresh, at most **one post per 60 s**. Fire-and-forget: failures are silent (one console debug line per page load).

```json
{
  "v": 1,
  "sentAt": "2030-01-08T12:00:00.000Z",
  "orgId": "a1b2c3d4e5f6",
  "windows": [
    { "kind": "session", "model": null, "percent": 42, "resetsAt": "2030-01-08T15:00:00.000Z" },
    { "kind": "weekly_scoped", "model": "Sonnet", "percent": 12, "resetsAt": "2030-01-12T00:00:00.000Z" }
  ]
}
```

| Field | Type | Notes |
|---|---|---|
| `v` | int | Schema version, currently `1`. Receivers should reject unknown majors. |
| `sentAt` | ISO-8601 UTC | Sender clock. |
| `orgId` | string | First 12 hex chars of SHA-256 of the org UUID. Stable per org; not reversible to the UUID in practice. |
| `windows[].kind` | string | `session`, `weekly_all`, `weekly_scoped`, or another API kind passed through verbatim. |
| `windows[].model` | string \| null | Model display name for `weekly_scoped`, else `null`. |
| `windows[].percent` | int 0-100 | Used share of the window. |
| `windows[].resetsAt` | ISO-8601 UTC \| null | When the window resets. |

Never sent: cookies, session keys, email addresses, org names, conversation content.

## Receiver expectations
- Bind to `127.0.0.1` only. Compare `X-Tracker-Token` in constant time; reply `401` on mismatch.
- Reply `2xx` (e.g. `204`) on success, `400` on a bad body. The sender ignores response bodies.
- Treat `(orgId, kind, model)` as the key of a window; later posts replace earlier ones.
- Sender is read-only toward claude.ai; the bridge only talks to localhost.
