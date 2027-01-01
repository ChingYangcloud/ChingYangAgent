# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in **ChingYangAgent** (for example: authentication bypass, CORS/Origin bypass, SSRF in `GM_xmlhttpRequest`, or XSS in the local/remote console), please **do not** open a public issue with exploit details.

Instead, please report it privately via **GitHub Security Advisories** (`Security` → `Advisories` → `Report a vulnerability` on this repository).

## Security Best Practices for Users

1. **Never commit or share `.bridge_token` or `SYNC_TOKEN`**: Keep local and remote tokens private. Use separate `localToken` and `remoteToken` values in the extension popup when running a public Cloudflare relay.
2. **Self-host your own remote relay**: Do not point the extension to untrusted third-party relays.
3. **Review Userscripts before installing**: Persistent userscripts installed via `install_userscript` run automatically on matched origins with `GM_*` permissions.
4. **Keep local port `18800` bound to `127.0.0.1`**: Never expose the local MCP relay directly to the public internet without TLS and authentication.

## Model-Side Authorization & Threat Model

Connecting an LLM agent to your everyday logged-in browser carries inherent prompt-injection risks:

1. **File System Boundaries (Enforced by Default)**:
   - `browser_upload_file` is restricted by default to `./uploads` (override via `CHINGYANG_AGENT_UPLOAD_DIRS`).
   - `browser_screenshot(save_path=...)` is restricted by default to `./shots` (override via `CHINGYANG_AGENT_SCREENSHOT_DIR`).
   - Pass `--allow-any-path` only if you explicitly understand and accept arbitrary local path access.
2. **Public Binding Guard**:
   - The local server binds to `127.0.0.1` by default. Binding a non-loopback `--host` requires `--allow-public` and disables embedding the Bearer token in the HTML dashboard.
3. **Self-Hosted Relay Ownership**:
   - Cloudflare Pages/Worker subdomains are globally unique. Always deploy under your own Cloudflare account with a unique neutral name in `cloudflare-worker/wrangler.toml`, and never point your extension to an unowned relay URL.
4. **Visibility Spoofing & Third-Party ToS**:
   - `keep_visible_main.js` is injected **only** on domains explicitly added to your visibility whitelist. Spoofing visibility/focus may violate the Terms of Service of strict anti-bot or financial sites; use at your own discretion.

## Mutual HMAC-SHA256 Handshake (Anti-Port-Squatting)

When the extension connects to `ws://127.0.0.1:18800/ws` or `wss://<relay>/sync`, it **never sends the plaintext token**:

1. Extension sends `hello` with a random 16-byte `client_nonce`.
2. Server responds with `challenge` containing `server_nonce` and `server_proof = HMAC-SHA256(token, "chingyang:server:<client_nonce>:<server_nonce>")`.
3. Extension verifies `server_proof` in constant time before setting `serverVerified = true`. Any rogue local process squatting on port `18800` cannot forge `server_proof`, receives no token, and is disconnected (`4002`); all `action` frames from unverified servers are rejected.
4. Extension replies with `register` carrying `client_proof = HMAC-SHA256(token, "chingyang:client:<server_nonce>:<client_nonce>")` for server verification.
