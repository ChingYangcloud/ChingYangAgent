---
name: remote-browser-control
description: Remotely controls live Chrome/Edge/Brave browsers connected to a self-hosted ChingYangAgent Cloudflare Pages/Worker relay via pure HTTPS REST API (/api/status, /api/browsers, /api/action with Bearer Token authentication). Use when an AI agent needs to inspect tabs, navigate, click, type (React/Vue/contenteditable), extract page text/HTML, query Shadow DOM/iframe elements, wait for selectors/text, lock keepalive tabs, manage visibility-guard whitelists, execute CSP-safe JS via chrome.userScripts, manage persistent Tampermonkey-compatible userscripts, or take silent screenshots on a remote user browser without CDP debugging banners or OS focus stealing.
---
# Remote Browser Control (ChingYangAgent Relay)

Controls one or more remote browsers connected via the **ChingYangAgent (v1.0.0+)** extension (`wss://<your-relay>/sync`) through your self-hosted **Cloudflare Pages + SQLite Durable Object (`SyncHub`)** HTTPS REST API (with edge-handled zero-wakeup `"ping"`/`"pong"` heartbeats).

This skill is pure protocol documentation with **no bundled executable scripts**; invoke your relay directly with standard HTTP requests (`curl` or any HTTP client).

## Endpoint & Authentication

- **Base URL**: `https://<your-relay-domain>` (set via `REMOTE_BRIDGE_URL`).
- **Headers**:
  - `Authorization: Bearer <token>` (mandatory on all `/api/*` endpoints; never echo, log, or commit raw tokens).
  - `Content-Type: application/json` (for `POST /api/action`).
  - `User-Agent`: Use a standard browser or agent User-Agent header to avoid Cloudflare bot filters on `*.pages.dev`.
- **Silent-First Rules**:
  - Never steal OS window focus.
  - Keep `allow_switch: false` (default) on `screenshot` so background tabs do not hijack the user's active tab.
  - Never click `<input type="file">` (triggers OS file picker).

## HTTPS API Endpoints

1. **`GET /api/status`** — Check relay status, connected browser count, active browser, and session metadata.
2. **`GET /api/browsers`** — List all connected remote browsers (`browser_id`, `index`, `label`, `browser_name`, `active`, `version`, `uptime_sec`).
3. **`POST /api/action`** — Dispatch a command to a remote browser:
   ```json
   {
     "action": "<action_name>",
     "params": { ... },
     "timeout": 35
   }
   ```

### Quick `curl` Patterns

```bash
# Check status
curl -sS "$REMOTE_BRIDGE_URL/api/status" \
  -H "Authorization: Bearer $REMOTE_BRIDGE_TOKEN" \
  -H "User-Agent: Mozilla/5.0"

# List all open tabs across all connected browsers
curl -sS -X POST "$REMOTE_BRIDGE_URL/api/action" \
  -H "Authorization: Bearer $REMOTE_BRIDGE_TOKEN" \
  -H "Content-Type: application/json" \
  -H "User-Agent: Mozilla/5.0" \
  -d '{"action":"list_tabs","params":{}}'

# Extract text from a specific tab / CSS selector
curl -sS -X POST "$REMOTE_BRIDGE_URL/api/action" \
  -H "Authorization: Bearer $REMOTE_BRIDGE_TOKEN" \
  -H "Content-Type: application/json" \
  -H "User-Agent: Mozilla/5.0" \
  -d '{"action":"get_content","params":{"tab_id":123456,"selector":"main","maxLength":8000}}'
```

## Multi-Browser Targeting

- Include `"browser_id": "<browser_id|index|label>"` inside `params` to target a specific browser (e.g., `"1"` or `"Chrome"`).
- Or switch the default browser via `{"action":"select_browser","params":{"browser_id":"br_xxxxxxxx"}}`.
- When `"tab_id"` is supplied, `SyncHub` automatically routes the action to the browser owning that tab.

## Supported Remote Actions (`POST /api/action`)

| Category | Actions | Key Parameters |
|---|---|---|
| **Browsers** | `list_browsers`, `select_browser`, `set_label` | `browser_id`, `label` |
| **Tabs & Keepalive** | `list_tabs`, `get_active_tab`, `open_tab`, `switch_tab`, `close_tab`, `reload_tab`, `lock_tab` | `tab_id`, `url`, `active`, `keepalive`, `locked` |
| **Navigation** | `navigate`, `scroll` | `tab_id`, `url`, `wait_load`, `deltaX`, `deltaY`, `selector`, `block` |
| **DOM & Waiting** | `get_content`, `get_html`, `query_elements`, `click`, `type`, `wait_for`, `highlight` | `tab_id`, `selector`, `xpath`, `text`, `clear`, `state` (`visible`/`present`/`hidden`), `timeoutMs`, `maxLength`, `outer`, `include_hidden` |
| **Anti-Throttle** | `get_visibility_whitelist`, `set_visibility_whitelist` | `domains: ["example.com"]` |
| **JS & Userscripts** | `execute_script`, `run_userscript`, `install_userscript`, `list_userscripts`, `toggle_userscript`, `remove_userscript` | `tab_id`, `script`, `code`, `id`, `name`, `matches`, `excludes`, `run_at`, `world` (`USER_SCRIPT`/`MAIN`), `all_frames`, `enabled`, `run_now`, `include_code`, `all` |
| **Visual / Logs** | `screenshot`, `get_logs` | `tab_id`, `allow_switch` (default `false`), `format`, `quality` |

## Remote Capabilities & Constraints

- **CSP-safe remote `execute_script` & Userscripts**: Supported directly over the pure Cloudflare remote relay without local `server.py`, provided the target browser is **Chrome 135+** with **Allow User Scripts** enabled in `chrome://extensions` -> **ChingYangAgent** -> **Details**.
- **`GM_xmlhttpRequest` & `GM_openInTab`**: Use native MV3 `USER_SCRIPT` world messaging (`chrome.runtime.onUserScriptMessage`, zero page `window` exposure, loopback/private-IP SSRF protection, cross-origin redirect credential stripping). Only available in the default `world: "USER_SCRIPT"`.
- **`upload_file`**: Requires local `server.py` disk staging and is not available over a pure remote-only relay.
