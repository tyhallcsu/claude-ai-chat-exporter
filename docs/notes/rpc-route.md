# ConversationService RPC route (scheduled-task chats)

Status: implemented against **guessed** shapes; not yet confirmed live. The one-time live capture (task 157) should fill in the "Unknowns" table below and, if needed, adjust the request bodies or mapper.

## Why
Scheduled-task chats (title starts with ⚡) return 404 on
`GET /api/organizations/{org}/chat_conversations/{id}?tree=true&rendering_mode=messages&render_all_tools=true`
(403 was seen from another org). claude.ai's own page loads them with Connect RPC:

```
POST https://claude.ai/claudeai-rpc/anthropic.bard.api.v1alpha.ConversationService/<Method>
```

## What the userscript does
`fetchChatData` → on REST **403 or 404** → `fetchChatViaRpc` → on failure, the existing copy-button DOM fallback.

1. **Method discovery** (`discoverRpcMethods`, cached per page load):
   - Scans inline `<script>` text, then same-site `<script src>` bundles (relative URLs, the page's host, `*.claude.ai`; at most 40), stopping at the first bundle that yields a usable name.
   - Recognises `ConversationService/<Method>` path strings and connect-es v1 service tables (`typeName:"anthropic.bard.api.v1alpha.ConversationService",methods:{…:{name:"<Method>"}}`).
   - Hardcoded fallback candidates: `GetConversationTree`, `GetConversation`. Discovered names go first; at most 4 methods are tried.
2. **Read-only guard** (`isReadOnlyRpcMethod`): a method must start with `Get|BatchGet|List|Read|Fetch|Load` and contain no write word (Create, Update, Delete, Set, Send, Rename, Move, Star, Archive, Share, Retry, Run, …). It must also mention Conversation/Message/Transcript/Tree/Chat, and `List…Conversations` is dropped.
3. **Request** (Connect unary, JSON): `POST`, `Content-Type: application/json`, `Connect-Protocol-Version: 1`, `credentials: 'same-origin'`. Bodies tried in order:
   1. `{ organizationUuid, conversationUuid }`
   2. `{ organizationId, conversationId }`
   3. `{ conversationUuid }`
   4. `{ conversationId }`
4. **Outcome handling**: 200 with messages wins. Connect `unimplemented`, or a 404/405/415/501 without a Connect error body, skips the method. `invalid_argument`, `not_found` and similar errors try the next body. 401/`unauthenticated` stops the RPC route. At most 12 RPC calls per export.
5. **Mapping** (`normalizeRpcConversation`) onto the REST conversation shape:
   - Conversation object: `conversation` | `chatConversation` | `conversationTree` | `tree` | the root. Uses `uuid`, `name`/`title`, `model` and `currentLeafMessageUuid`.
   - Messages: the first array (breadth-first, depth ≤ 5) whose items all have a sender/role/author and content/contentBlocks/text. `{message: {...}}` wrappers are unwrapped.
   - Per message: `uuid|messageUuid|id`, `parentMessageUuid|parentUuid|parentId`, `createdAt|createTime` (RFC 3339, `{seconds,nanos}` or epoch), and `attachments`/`filesV2`. Sender enums such as `SENDER_HUMAN` or `ROLE_USER` map to `human`/`assistant`.
   - Blocks: `{type, …}` with `type` in any case or with a `CONTENT_TYPE_` prefix, or proto oneof objects (`{text:{text}}`, `{thinking:{…}}`, `{toolUse:{name, input|inputJson}}`, `{toolResult:{toolUseId, isError, content}}`, `{image:{…}}`). Unknown kinds pass through and the renderer ignores them.
6. **Reporting**: each tried method's last outcome is kept in `STATE.rpcFailures`. The toast reads `REST 404, RPC failed — using DOM fallback...`, and if the fallback also finds nothing the error reads e.g. `API returned 404 for this chat, the RPC route failed (GetConversationTree 404 not_found, GetConversation 404) and no copy buttons were found.`

No `@grant` or `@connect` changes: all requests are same-origin page `fetch` calls.

## Unknowns (to confirm in the live capture, task 157)
| Question | Current guess |
|---|---|
| Which method returns the transcript | `GetConversationTree`, then `GetConversation` (or whatever the bundle names) |
| Request field names | `organizationUuid` + `conversationUuid`, then `…Id` variants |
| Does the server reject unknown JSON fields (`invalid_argument`)? | Assumed yes, so bodies are tried one shape at a time |
| Response envelope key | `conversation` (others tolerated) |
| Message list key and tree representation | `chatMessages` with `parentMessageUuid`; `{message, children}` nodes tolerated |
| Sender encoding | string or enum name (`SENDER_HUMAN`, `ROLE_USER`); numeric enums are not mapped |
| Content block encoding | `{type,…}` or proto oneof; tool input as object or JSON string |
| Are method names visible in plain text in the bundle? | Unknown. protobuf-es v2 embeds them in a base64 file descriptor, which discovery cannot read; the hardcoded candidates cover that case |
| Extra headers the page sends (e.g. org or anthropic-client headers) | None sent; add one if the capture shows the server requires it |
| Is a Connect GET (idempotent) variant used? | Not used; POST only |

## Capture checklist (no cookies or session values in the repo)
1. Open a ⚡ scheduled-task chat with DevTools → Network, filter `claudeai-rpc`.
2. Record for the transcript call: the method name from the URL, the request headers (names only), and the request JSON (with ids replaced by placeholders).
3. Save a redacted response body (keep the structure, replace the text) as `test/fixtures/rpc-conversation.live.json` and add a mapper test against it.
4. Adjust `RPC_FALLBACK_METHODS`, `rpcRequestBodies` and the mapper's key lists to match, then drop the variants that turned out to be wrong.
