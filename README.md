# ChingYangAgent (輕颺)

> *"The boat drifts lightly in the breeze; the wind blows gently upon my robes."*  
> *「舟遙遙以輕颺，風飄飄而吹衣。」*

[![Extension](https://img.shields.io/badge/Extension-Chromium%20MV3-blue.svg?style=flat-square)](https://developer.chrome.com/docs/extensions/mv3/intro/)
[![Protocol](https://img.shields.io/badge/Protocol-MCP%202.x%20%2B%20CF%20DO-green.svg?style=flat-square)](https://modelcontextprotocol.io/)
[![Userscripts](https://img.shields.io/badge/Userscripts-Tampermonkey%20API-purple.svg?style=flat-square)](https://developer.chrome.com/docs/extensions/reference/api/userScripts)
[![License](https://img.shields.io/badge/License-GPL--3.0--or--later-orange.svg?style=flat-square)](LICENSE)
[![Release](https://img.shields.io/badge/Release-v1.0.0-brightgreen.svg?style=flat-square)](https://github.com/ChingYangcloud/ChingYangAgent/releases/tag/v1.0.0)

**Language / 语言**: [English](#english) | [简体中文](#简体中文)

---

## English

### 💡 About This Project

Maintained independently by **Chingyang (輕颺)**, **ChingYangAgent** is a silent, security-hardened **Chromium Manifest V3 Extension + Local MCP 2.x Server + Cloudflare Pages/Durable Objects Dual-Channel Relay** with a native **Tampermonkey-compatible Userscript Engine**.

Instead of launching a separate detectable automation browser, **ChingYangAgent** runs silently inside your everyday logged-in Chrome / Edge / Brave profiles—**zero CDP debugging banners, zero OS window focus stealing, zero accidental file-picker popups**—with multi-browser routing, 24/7 background keepalive, mandatory Bearer Token authentication, and strict Origin/Host protection.

#### 🎯 Who Is This For? (vs. Existing Tools)

There are already great browser MCP tools out there such as [Playwright MCP](https://github.com/microsoft/playwright-mcp), [BrowserMCP](https://browsermcp.io/), and [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp). Here is a quick, honest breakdown of when **ChingYangAgent** fits best:

- **Great fit if you want to**:
  - Let AI agents or scripts work silently inside your **everyday logged-in Chrome / Edge / Brave** without spinning up a separate automation browser, without the annoying *"Chrome is being controlled by automated test software"* / debugging banner, and without windows popping up to steal OS focus.
  - Run **24/7 background workflows** that need Chrome Memory Saver tab locking (`autoDiscardable: false`), per-domain visibility spoofing to prevent background throttling, or simultaneous control of multiple browser profiles.
  - Self-host a free-tier **Cloudflare Pages + Durable Objects** relay (zero-wake edge heartbeats) to control your home browser remotely and hot-install/toggle Tampermonkey-compatible userscripts on the fly.
- **Not the right tool if you need**:
  - Deep frontend debugging, full raw network interception/HAR capture, or strict `isTrusted` hardware-level input events on anti-bot sites—for those use cases, stick with [Playwright MCP](https://github.com/microsoft/playwright-mcp) or the official [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp), as a pure MV3 extension architecture intentionally avoids CDP.

> Remote relay is **disabled by default** with mandatory Bearer Token auth (self-host on your own Cloudflare account if needed). Remote script execution and the native userscript engine require **Chrome 135+** with **Allow User Scripts** enabled in extension details.

---

### 🌟 Core Capabilities

| Pillar | Capabilities |
| :--- | :--- |
| **Security & Auth** | Mandatory Bearer Token (`.bridge_token` / `CHINGYANG_AGENT_TOKEN`), isolatable `localToken` & `remoteToken`, strict Origin/Host validation (no wildcard CORS `*`), RFC 6455 `Sec-WebSocket-Protocol` echo, 5s unauthenticated WS timeout, DOM-XSS-free remote console |
| **100% Silent Control** | No `chrome.debugger` / CDP banner; never elevates OS window focus or switches virtual desktops; blocks accidental `<input type="file">` clicks; `screenshot` defaults to `allow_switch=False` |
| **24/7 Keepalive** | Zero-wake Cloudflare DO edge heartbeats (`setWebSocketAutoResponse("ping", "pong")`), 20s heartbeat + exponential backoff (`3s → 6s → 15s → 30s`) + `chrome.alarms`, `autoDiscardable: false` tab lock, `keep_visible_main.js` visibility guard (blocks `visibilitychange`/`blur`/`pagehide` & direct `on*` assignments) |
| **Reliable DOM Ops** | React/Vue native prototype setter typing, `contenteditable` support, open Shadow DOM & cross-origin `iframe` traversal, `MutationObserver`-based `wait_for`, silent chunked file upload |
| **Dual-Channel Sync** | Local-only by default (`ws://127.0.0.1:18800/ws`, never phones home); optionally enable self-hosted Cloudflare Pages/DO relay (`wss://<your-relay>.pages.dev/sync`) concurrently (`L+R` / `LOC` / `REM` badge) |
| **Userscript Engine** | Native `chrome.userScripts` + `configureWorld({ messaging: true })` (`USER_SCRIPT` world, zero `window.postMessage` exposure), `==UserScript==` parser, `GM_addStyle`, `GM_getValue`/`GM_setValue`, SSRF-hardened `GM_xmlhttpRequest` (private/loopback/obfuscated IPv4/IPv6 + cross-origin redirect credential stripping), `GM_openInTab`, `unsafeWindow`, `GM_info` |
| **MCP 2.x + CLI** | **40 MCP tools** (full `browser_*` suite, 5 userscript tools, `chrome-devtools` compatible aliases) + `cagent` CLI + standalone [`remote-browser-control` Skill](skills/remote-browser-control/SKILL.md) |

---

### 📂 Project Structure

```text
ChingYangAgent/
├── bin/                           # CLI tool (cagent / chrome-agent)
│   ├── cagent.cmd                 # Windows launcher
│   ├── chrome-agent.cmd           # Alias launcher
│   └── cagent.py                  # CLI implementation (auto-reads .bridge_token)
├── extension/                     # Chromium Manifest V3 Extension (load this folder, v1.0.0)
│   ├── manifest.json              # Extension manifest (MV3 ES module SW + userScripts permission)
│   ├── background.js              # Service Worker entrypoint: command routing, lifecycle & popup IPC
│   ├── bg/                        # Modular Service Worker subsystems (ES modules)
│   │   ├── auth.js                # Browser identity, token storage, mutual HMAC-SHA256 & SSRF URL guard
│   │   ├── relay.js               # Dual-channel WS relay, handshake, backoff reconnect, badge & logs
│   │   ├── actions.js             # Tabs, keepalive, visibility whitelist, nav, eval, upload & DOM bridge
│   │   └── userscripts.js         # Tampermonkey-compatible userscript engine & GM_* bridge
│   ├── content.js                 # DOM ops, React setter, Shadow DOM, MutationObserver wait_for, upload
│   ├── keep_visible_main.js       # Whitelist-only document_start visibility guard
│   ├── popup/                     # Popup UI (local + remote dual channels, isolated tokens, labels, logs)
│   └── icons/                     # Extension icons (16 / 48 / 128)
├── cloudflare-worker/             # Self-hostable Cloudflare remote relay (Pages + SQLite DO SyncHub)
│   ├── wrangler.toml              # Worker & Durable Object config (your-sync-hub / SyncHub)
│   ├── src/worker.js              # SyncHub Durable Object backend (mutual HMAC + Bearer Token + Origin)
│   ├── pages/_worker.js           # Cloudflare Pages entry (https://<your-relay>.pages.dev)
│   └── DEPLOY_PROMPT.md           # Battle-tested pure-English autonomous AI Agent deployment prompt
├── server/                        # Local relay & MCP Server (modular architecture)
│   ├── server.py                  # CLI & MCP 2.x stdio / uvicorn entrypoint
│   ├── auth.py                    # Token management, mutual HMAC-SHA256, Host/Origin/CORS & path guards
│   ├── bridge.py                  # BrowserSession & BridgeManager (multi-browser routing + file staging)
│   ├── http_app.py                # Starlette WS/REST APIs & DOM-XSS-free local console
│   ├── mcp_tools.py               # 40 MCP tool definitions (browser_*, userscripts, devtools aliases)
│   └── mcp_shim.js                # Node.js stdio launcher wrapper
├── requirements.txt               # Python dependencies
├── LICENSE                        # GNU General Public License v3.0 (GPL-3.0-or-later)
├── SECURITY.md                    # Security policy & vulnerability disclosure
├── start_bridge.bat               # Windows quick-start script
└── README.md                      # Documentation
```

---

### 🚀 Quick Start

#### 1. Install Dependencies & Start Local Server

```bash
pip install -r requirements.txt
python server/server.py --port 18800
```

On first launch, a persistent random token is generated in `.bridge_token` (view with `cagent server token`, or set via `CHINGYANG_AGENT_TOKEN`).

#### 2. Load the Extension & Configure Token

1. Open `chrome://extensions` (or `edge://extensions`) and enable **Developer mode**.
2. Click **Load unpacked** and select `ChingYangAgent/extension`.
3. *(Optional for Userscripts)* Open **Details** on **ChingYangAgent** and enable **Allow User Scripts**.
4. Copy your token from `cagent server token` or `http://127.0.0.1:18800`, paste it into **Local Token** in the extension popup, and click **Connect**.

#### 3. Common CLI Examples (`cagent`)

```bash
# Status, token & multi-browser management
cagent server token
cagent status
cagent browsers
cagent browser use Edge
cagent browser label MainChrome

# 24/7 background keepalive & visibility guard
cagent open -b --keepalive https://example.com
cagent lock --tab-id <TAB_ID>
cagent keepvisible example.com app.site.com

# Condition waiting, DOM interaction & silent file upload
cagent wait "#submit-btn" --tab-id <TAB_ID>
cagent type "input[name='q']" "hello" --tab-id <TAB_ID>
cagent eval --tab-id <TAB_ID> "document.title"
cagent upload "/path/to/asset.zip" --tab-id <TAB_ID>
cagent screenshot shot.png --tab-id <TAB_ID>
```

---

### ☁️ Self-Host Cloudflare Remote Relay (Optional)

Deploy to your own Cloudflare account on the free tier (zero-wake edge heartbeats):

```bash
cd cloudflare-worker
npx wrangler deploy
npx wrangler secret put SYNC_TOKEN
```

> **Warning**: Cloudflare Worker / Pages names are **globally unique**. Change `name` in `cloudflare-worker/wrangler.toml` to your own neutral name before deploying, and never point your extension to any relay you do not own.

Then enter `wss://<your-relay>.pages.dev/sync` and your `SYNC_TOKEN` in the extension popup and enable **Simultaneous Remote Channel**.

#### One-Click Autonomous AI Agent Prompt (Copy & Paste)

Want your AI coding agent (Antigravity, Cursor, Claude Code, Codex, etc.) to autonomously deploy and verify the Cloudflare relay—with all real-world Cloudflare pitfalls (SQLite DO free-tier migration, zero-wake `setWebSocketAutoResponse`, `*.workers.dev` Error 1101 -> `*.pages.dev` binding, propagation retries, bot-filter UA, and security checks) built in? Copy the prompt below (full version in [cloudflare-worker/DEPLOY_PROMPT.md](cloudflare-worker/DEPLOY_PROMPT.md)):

```text
You are an autonomous deployment agent. Self-host the ChingYangAgent remote relay on my Cloudflare account using `cloudflare-worker/` and verify it end-to-end, following these strict rules and pitfall guards:

1. Free-Tier SQLite DO: Use `new_sqlite_classes: ["SyncHub"]` (never legacy `new_classes`). Keep `SyncHub` free of `import { DurableObject } from "cloudflare:workers"` and keep `this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"))` for zero-wake heartbeats.
2. Neutral Naming: Avoid sensitive keywords (`ws`, `proxy`, `tunnel`, `bridge`, `agent`) in Worker/Pages names and paths; use `your-sync-hub` and `/sync`.
3. Deploy Order (Bypass `*.workers.dev` Error 1101 / DNS Poisoning):
   a) First deploy `cloudflare-worker/src/worker.js` + `wrangler.toml` (`npx wrangler deploy`) to create the `SYNC_HUB` (`SyncHub`) SQLite Durable Object namespace and record its `namespace_id`.
   b) Generate a strong 32-byte random `SYNC_TOKEN` (separate from local `.bridge_token` for isolation unless I ask to share) and save via `npx wrangler secret put SYNC_TOKEN` without printing or committing secrets.
   c) Deploy `cloudflare-worker/pages/_worker.js` as a Cloudflare Pages project (`<your-project>.pages.dev`) with `durable_object_namespaces.SYNC_HUB.namespace_id` bound to the Worker's `SyncHub` namespace. Retry 5x (3-4s apart) on initial `404 (1042)` / `522` propagation errors.
4. Security & Verification (always use a browser `User-Agent` to avoid CF 403 bot filters, and respect `HTTPS_PROXY` if set):
   - `GET https://<RELAY_HOST>/` -> 200 HTML console (no `innerHTML` XSS)
   - `GET https://<RELAY_HOST>/api/status` (no token) -> 401
   - `GET https://<RELAY_HOST>/api/status` (`Origin: https://evil.example.com`) -> 403
   - `GET https://<RELAY_HOST>/api/status` (`Authorization: Bearer <SYNC_TOKEN>`) -> 200 JSON from `SyncHub`
   - `wss://<RELAY_HOST>/sync` -> wrong token closes with `4001`; valid `register` succeeds, plain-text `"ping"` returns `"pong"`, and live `POST /api/action` (`list_tabs`) round-trips HTTP 200.
5. Never write my token or personal domain into tracked repo files. Hand back my `https://<RELAY_HOST>/` console URL, `wss://<RELAY_HOST>/sync` extension URL, and verification summary.
```

---

### 🛠️ MCP Tools Reference (40 Tools)

| Category | Tools |
| :--- | :--- |
| **Browsers & Keepalive (6)** | `browser_list_browsers`, `browser_select_browser`, `browser_set_label`, `browser_lock_tab`, `browser_set_visibility_whitelist`, `browser_get_visibility_whitelist` |
| **Tabs, DOM, Wait & Upload (16)** | `browser_list_tabs`, `browser_get_active_tab`, `browser_open_tab`, `browser_switch_tab`, `browser_close_tab`, `browser_navigate`, `browser_get_content`, `browser_get_html`, `browser_query_elements`, `browser_wait_for`, `browser_click`, `browser_type`, `browser_scroll`, `browser_screenshot`, `browser_execute_script`, `browser_upload_file` |
| **Userscript Engine (5)** | `browser_run_userscript`, `browser_install_userscript`, `browser_list_userscripts`, `browser_toggle_userscript`, `browser_remove_userscript` |
| **`chrome-devtools` Aliases (13)** | `list_pages`, `new_page`, `navigate_page`, `select_page`, `close_page`, `click`, `type_text`, `fill`, `take_screenshot`, `wait_for`, `take_snapshot`, `evaluate_script`, `upload_file` |

---

### 📄 License

This project is licensed under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)** — see [LICENSE](LICENSE) for the full text.

Copyright (C) 2026 ChingYangcloud & ChingYangAgent Contributors.

---

## 简体中文

### 💡 项目简介

由 **Chingyang (輕颺)** 独立维护，**ChingYangAgent** 是一套面向 AI 智能体的静默多浏览器接管系统，基于 **Chromium Manifest V3 扩展 + 本地 MCP 2.x 服务端 + Cloudflare Pages/Durable Objects 双通道中继**，并内置原生 **Tampermonkey 兼容油猴脚本引擎**。

无需启动独立易被检测的受控调试浏览器，**直接在日常已登录各种账号的真实 Chrome / Edge / Brave 中静默运行**——**无 CDP 调试横幅、绝不抢占系统焦点、拦截误点文件选择弹窗**，支持多浏览器路由、7×24 后台挂机保活、强制鉴权与严格跨域防护。

#### 🎯 适用与不适用场景（与同类工具定位对比）

市面上同类工具已经不少（如 [Playwright MCP](https://github.com/microsoft/playwright-mcp)、[BrowserMCP](https://browsermcp.io/)、[Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp)），简单说明一下什么场景适合用本项目，省得白折腾：

- **适合使用**：
  - 懒得另起独立调试浏览器，想直接在**日常已登录各种账号的主力 Chrome / Edge / Brave** 里让 AI 或脚本静默干活，又受不了顶部“正在调试此浏览器”横幅和弹窗抢焦点的；
  - 有 **7×24 后台挂机**需求，需要防 Chrome 内存节省程序卸载后台标签页、需要按域名伪装页面可见性防暂停、或者需要同时挂多个浏览器/账号配置的；
  - 想用自己的 **Cloudflare Pages + Durable Objects**（边缘零唤醒心跳，免费额度即可跑）出门在外远程控家里电脑浏览器，顺便远程热装/启停油猴脚本的。
- **不适合使用**：
  - 需要做前端深度调试、全量底层网络抓包，或者目标站强校验 `isTrusted` 真实键鼠事件的——这类场景建议直接使用 [Playwright MCP](https://github.com/microsoft/playwright-mcp) 或官方 [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp)，纯扩展路线天生不碰 CDP。

> 代码默认**关闭远程通道**并强制 Token 鉴权，公网中继需自行部署到自己的 Cloudflare 账号；远程脚本执行与油猴功能需要 **Chrome 135+** 并在扩展详情页开启一次「**允许用户脚本 (Allow User Scripts)**」。欢迎提 Issue 交流反馈。

---

### 🌟 核心特性

| 模块 | 核心能力 |
| :--- | :--- |
| **安全与鉴权** | 强制 Bearer Token（`.bridge_token` / `CHINGYANG_AGENT_TOKEN`）、支持本地 `localToken` 与远程 `remoteToken` 独立隔离、严格 Origin/Host 校验（无通配符 CORS `*`）、RFC 6455 `Sec-WebSocket-Protocol` 回传、未鉴权 WS 5 秒自动踢断、无 DOM XSS 远程控制台 |
| **100% 静默接管** | 不使用 `chrome.debugger` / CDP，无调试横幅；绝不抢占系统窗口焦点或切桌面；拦截 `<input type="file">` 误点；后台截图默认 `allow_switch=False` 不打断浏览 |
| **7×24 挂机保活** | Cloudflare DO 边缘零唤醒心跳（`setWebSocketAutoResponse("ping", "pong")`）、20s 心跳 + 指数退避重连（`3s → 6s → 15s → 30s`）+ `chrome.alarms`、`autoDiscardable: false` 防休眠锁定、`keep_visible_main.js` 后台防检测（含 `onvisibilitychange`/`onblur` 属性拦截） |
| **高成功率交互** | React/Vue 原生原型链 setter 赋值、`contenteditable` 富文本输入、开放 Shadow DOM 与跨域 `iframe` 穿透、`MutationObserver` 条件等待 `wait_for`、大文件静默分块上传 |
| **本地 + 远程双通道** | 默认仅连本地（`ws://127.0.0.1:18800/ws`，绝不外连任何第三方服务器）；按需自建 Cloudflare Pages/DO 中继（`wss://<your-relay>.pages.dev/sync`）并在弹窗开启即可双端并发在线（图标徽标 `L+R` / `LOC` / `REM`） |
| **原生油猴引擎** | 基于 Chrome 原生 `chrome.userScripts` + `configureWorld({ messaging: true })`（`USER_SCRIPT` 隔离世界，零 `window.postMessage` 暴露），自动解析 `==UserScript==` 头，内置 `GM_addStyle`、`GM_getValue`/`GM_setValue`、全段私网/跨源重定向 SSRF 防护的 `GM_xmlhttpRequest`、`GM_openInTab`、`unsafeWindow`、`GM_info` |
| **MCP 2.x + CLI** | 原生暴露 **40 个 MCP 工具**（完整 `browser_*` 工具集、5 个油猴脚本工具、`chrome-devtools` 兼容别名）+ `cagent` CLI + 独立 [`remote-browser-control` Skill](skills/remote-browser-control/SKILL.md) |

---

### 🚀 快速部署

#### 1. 安装依赖并启动本地服务

```powershell
pip install -r requirements.txt
python server/server.py --port 18800
```

（Windows 也可直接双击 `start_bridge.bat`。）首次启动会自动生成随机访问令牌至 `.bridge_token`（可通过 `cagent server token` 查看）。

#### 2. 加载扩展与配置

1. 打开 `chrome://extensions`（Edge 为 `edge://extensions`），开启右上角 **「开发者模式」**。
2. 点击 **「加载已解压的扩展程序」**，选择 `ChingYangAgent/extension` 目录。
3. *（如需油猴脚本能力）* 点击 **ChingYangAgent** → **「详情」** → 打开一次 **「允许用户脚本 (Allow User Scripts)」**。
4. 复制 Token（运行 `cagent server token` 或打开 `http://127.0.0.1:18800`），粘贴进扩展弹窗的 **Local Token** 并点击 **连接服务** 即可。

#### 3. 自建 Cloudflare 远程中继（可选）

```bash
cd cloudflare-worker
npx wrangler deploy
npx wrangler secret put SYNC_TOKEN
```

也可直接复制上方英文区或 [cloudflare-worker/DEPLOY_PROMPT.md](cloudflare-worker/DEPLOY_PROMPT.md) 中的**实战防坑版 Agent 提示词**交给任意 AI 编程助手自动完成部署与端到端验证。

---

### 🛠️ MCP 工具参考（共 40 个）

| 分类 | 工具列表 |
| :--- | :--- |
| **多浏览器与保活 (6)** | `browser_list_browsers`、`browser_select_browser`、`browser_set_label`、`browser_lock_tab`、`browser_set_visibility_whitelist`、`browser_get_visibility_whitelist` |
| **标签页、DOM、等待与上传 (16)** | `browser_list_tabs`、`browser_get_active_tab`、`browser_open_tab`、`browser_switch_tab`、`browser_close_tab`、`browser_navigate`、`browser_get_content`、`browser_get_html`、`browser_query_elements`、`browser_wait_for`、`browser_click`、`browser_type`、`browser_scroll`、`browser_screenshot`、`browser_execute_script`、`browser_upload_file` |
| **油猴脚本引擎 (5)** | `browser_run_userscript`、`browser_install_userscript`、`browser_list_userscripts`、`browser_toggle_userscript`、`browser_remove_userscript` |
| **`chrome-devtools` 兼容别名 (13)** | `list_pages`、`new_page`、`navigate_page`、`select_page`、`close_page`、`click`、`type_text`、`fill`、`take_screenshot`、`wait_for`、`take_snapshot`、`evaluate_script`、`upload_file` |

---

### 📄 开源协议

本项目采用 **GNU General Public License v3.0 或更高版本（`GPL-3.0-or-later`）** 开源，完整协议正文请参阅 [LICENSE](LICENSE)。

Copyright (C) 2026 ChingYangcloud & ChingYangAgent Contributors.
