# Autonomous AI Agent Prompt — Self-Host Cloudflare Remote Relay

Copy and paste the entire prompt below into any AI coding agent (Antigravity, Cursor, Claude Code, Codex, etc.). It contains step-by-step execution rules and every real-world Cloudflare pitfall already solved so the agent can deploy and verify your private remote relay in one shot.

```text
You are an autonomous deployment agent. Your job is to self-host the remote relay for ChingYangAgent on MY Cloudflare account using the files in `cloudflare-worker/`, and verify it end-to-end (HTTP, CORS, Auth, WebSocket Hibernation, and `/api/action` round-trip).

Follow these exact rules and avoid every known Cloudflare pitfall below:

### Critical Pitfalls & Mandatory Constraints
1. **Free-Tier Durable Objects MUST use SQLite**:
   - Cloudflare Free Tier only supports SQLite-backed Durable Objects. Always use `new_sqlite_classes: ["SyncHub"]` (NEVER legacy `new_classes`).
   - Do NOT add `import { DurableObject } from "cloudflare:workers"` if it breaks compatibility; keep `export class SyncHub { constructor(ctx, env) { ... } }` with `ctx.acceptWebSocket(server)` and `serializeAttachment()` / `deserializeAttachment()`.
2. **Avoid Sensitive Keywords in Names & Paths**:
   - Do NOT name the Worker, Pages project, or WebSocket path with words like `ws`, `proxy`, `tunnel`, `bridge`, or `agent`.
   - Use neutral names such as `your-sync-hub` and paths `/sync` (or `/events`).
3. **Zero-Wakeup Heartbeats (Cost Control)**:
   - Ensure `SyncHub` calls `this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"))` in its constructor so 20-second extension heartbeats (`"ping"`) are answered at Cloudflare's edge with ZERO Durable Object wakeups and ZERO CPU billing.
4. **If `*.workers.dev` Returns `Error 1101` or Is DNS-Poisoned, Use Cloudflare Pages (`*.pages.dev`)**:
   - In some networks or accounts, `*.workers.dev` is DNS-poisoned or silently returns `HTTP 500 / error code: 1101` with 0 Observability logs even for a 1-line Worker, while `*.pages.dev` works cleanly (`HTTP 200`).
   - **Solution (Recommended Architecture)**:
     a) First deploy the Worker (`cloudflare-worker/src/worker.js` + `wrangler.toml`) so Cloudflare creates the SQLite Durable Object namespace `SYNC_HUB` (`class_name: "SyncHub"`) and records its `namespace_id`.
     b) Bind `SYNC_TOKEN` as an encrypted Worker secret (`secret_text`).
     c) Then create a Cloudflare Pages project (e.g., `your-sync-hub` -> `https://<your-project>.pages.dev`), bind its production & preview `durable_object_namespaces.SYNC_HUB` to the Worker's `namespace_id`, and Direct-Upload `cloudflare-worker/pages/_worker.js` (with `manifest: "{}"`).
     d) Note: Newly deployed `*.workers.dev` / `*.pages.dev` routes may return `HTTP 404 (error code: 1042)` or `HTTP 522` for 5–15 seconds during edge propagation. Retry up to 5 times with a 3–4s delay before treating it as a failure.
5. **Security Non-Negotiables**:
   - NEVER use `Access-Control-Allow-Origin: *`. Only echo `Origin` for same-origin or `chrome-extension://` / `extension://`.
   - NEVER render browser labels/IDs with `innerHTML` or inline `onclick` in the web console (use `document.createElement` + `textContent` + `addEventListener` to prevent DOM XSS).
   - Keep the 5-second unauthenticated WebSocket timeout (`close(4001, "Auth timeout")`) and RFC 6455 `Sec-WebSocket-Protocol` echo for `bearer.<token>`.
   - NEVER commit or hardcode my `SYNC_TOKEN`, `.bridge_token`, or personal relay URL into repository files (`DEFAULT_REMOTE_URL` in the extension must stay `''` and `remoteEnabled` default `false`).
6. **Verification Client Pitfalls**:
   - Always send a standard browser `User-Agent` (e.g., `Mozilla/5.0 ...`) in Python/curl verification scripts—default `Python-urllib` User-Agents can trigger Cloudflare `403` bot filtering on `*.pages.dev`.
   - Respect `HTTPS_PROXY` / system proxy if my network requires a proxy to reach Cloudflare.

### Execution Steps
1. **Choose Deployment Channel**:
   - Prefer `npx wrangler` CLI (`npx wrangler whoami`; if unauthenticated, run `npx wrangler login` and wait for me).
2. **Deploy Worker (`your-sync-hub`) + SQLite DO (`SyncHub`) + Secret (`SYNC_TOKEN`)**:
   - Generate a strong 32-byte URL-safe random token (or reuse `.bridge_token` if I explicitly ask to share local and remote tokens; for maximum security, prefer a separate `SYNC_TOKEN`).
   - Upload `cloudflare-worker/src/worker.js` with `compatibility_date: "2025-03-01"`, `observability.enabled: true`, `SYNC_HUB` Durable Object binding, `new_sqlite_classes: ["SyncHub"]`, and `SYNC_TOKEN` secret.
   - Retrieve and record the created `SYNC_HUB` `namespace_id`.
3. **Deploy Cloudflare Pages Entry (`<your-project>.pages.dev`)**:
   - Create/update Pages project `your-sync-hub` with `durable_object_namespaces: { SYNC_HUB: { namespace_id: "<recorded_id>" } }` and upload `cloudflare-worker/pages/_worker.js`.
   - Wait for propagation and verify the production URL (`https://<project>.pages.dev`).
4. **Run Full End-to-End Automated Verification** (stop and fix if any check fails):
   - `GET https://<RELAY_HOST>/` -> `HTTP 200` with console HTML (verify no `box.innerHTML` XSS).
   - `GET https://<RELAY_HOST>/api/status` (no token) -> `HTTP 401`.
   - `GET https://<RELAY_HOST>/api/status` (`Origin: https://evil.example.com`) -> `HTTP 403`.
   - `GET https://<RELAY_HOST>/api/status` (`Authorization: Bearer <SYNC_TOKEN>`) -> `HTTP 200` JSON from `SyncHub`.
   - WebSocket `wss://<RELAY_HOST>/sync` with wrong token -> receives `auth_error` and closes with code `4001`.
   - WebSocket `wss://<RELAY_HOST>/sync` with valid token -> receives `registered`, replies `"pong"` to plain-text `"ping"`, and completes a live `POST https://<RELAY_HOST>/api/action` (`list_tabs`) round-trip returning `HTTP 200`.
5. **Final Handoff**:
   - Output ONLY:
     1) My live console URL (`https://<RELAY_HOST>/`)
     2) My extension Remote Sync URL (`wss://<RELAY_HOST>/sync`)
     3) Where my `SYNC_TOKEN` was saved (never print the raw secret in logs if avoidable)
     4) Confirmation of all 6 verification checks passing and how to enable the remote channel in the ChingYangAgent popup.
```
