// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 ChingYangcloud & ChingYangAgent Contributors

/**
 * Page Sync Hub - Cloudflare Worker + Durable Object Remote Console
 *
 * Endpoints:
 *   - Realtime channel: wss://<worker>.workers.dev/sync
 *   - REST API:         GET /api/status, GET /api/browsers, POST /api/action
 *   - Web Console:      GET /
 *
 * Security:
 *   - Mandatory Bearer Token (stored in env.SYNC_TOKEN secret)
 *   - Strict Origin checking (no wildcard Access-Control-Allow-Origin)
 *   - Hibernation-safe Durable Object state via serializeAttachment()
 */


function randomHex(byteLen = 16) {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

async function computeHmacHex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(String(secret || "")),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(String(message || "")));
  return Array.from(new Uint8Array(sig), b => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a, b) {
  const s1 = String(a || "");
  const s2 = String(b || "");
  const len = Math.max(s1.length, s2.length);
  let diff = s1.length ^ s2.length;
  for (let i = 0; i < len; i++) {
    diff |= (s1.charCodeAt(i) || 0) ^ (s2.charCodeAt(i) || 0);
  }
  return diff === 0 && s1.length > 0;
}

function isAllowedOrigin(origin, requestUrl) {
  if (!origin) return true;
  const o = origin.trim().toLowerCase();
  if (o.startsWith("chrome-extension://") || o.startsWith("extension://")) return true;
  try {
    const selfOrigin = new URL(requestUrl).origin.toLowerCase();
    if (o === selfOrigin) return true;
  } catch (e) {}
  return false;
}

function getCorsHeaders(request) {
  const origin = request.headers.get("Origin");
  const headers = {
    "Vary": "Origin",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Sync-Token",
  };
  if (origin && isAllowedOrigin(origin, request.url)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function extractHttpToken(request) {
  const auth = request.headers.get("Authorization") || "";
  if (auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  const xTok = (request.headers.get("X-Sync-Token") || "").trim();
  if (xTok) return xTok;
  return "";
}

function extractChannelToken(request) {
  const tok = extractHttpToken(request);
  if (tok) return tok;
  const proto = request.headers.get("Sec-WebSocket-Protocol") || "";
  for (const part of proto.split(",")) {
    const p = part.trim();
    if (p.startsWith("bearer.")) return p.slice(7).trim();
  }
  return "";
}

function jsonResp(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  });
}

function renderDashboardHtml(workerOrigin) {
  const syncUrl = workerOrigin.replace(/^https:/i, "wss:").replace(/^http:/i, "ws:") + "/sync";
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <title>Page Sync Hub · 远程控制台</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 0; padding: 24px; background: #0f172a; color: #f8fafc; }
    .card { background: #1e293b; border-radius: 12px; padding: 20px; margin-bottom: 20px; border: 1px solid #334155; }
    h1 { font-size: 20px; margin-top: 0; color: #38bdf8; }
    .badge { display: inline-block; padding: 4px 12px; border-radius: 9999px; font-size: 13px; font-weight: 600; }
    .connected { background: #065f46; color: #34d399; }
    .disconnected { background: #991b1b; color: #f87171; }
    input, select { background: #0f172a; color: #f8fafc; border: 1px solid #334155; padding: 8px 10px; border-radius: 6px; font-size: 13px; }
    button { background: #2563eb; color: white; border: none; padding: 8px 14px; border-radius: 6px; cursor: pointer; font-size: 13px; font-weight: 500; }
    button:hover { background: #1d4ed8; }
    button.secondary { background: #334155; }
    pre { background: #090d16; padding: 12px; border-radius: 6px; overflow-x: auto; font-size: 12px; color: #a5f3fc; }
    .row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; margin-top: 10px; }
    .chip { background: #0f172a; border: 1px solid #334155; border-radius: 8px; padding: 8px 12px; display: flex; align-items: center; gap: 10px; font-size: 13px; }
    .chip.active { border-color: #38bdf8; }
  </style>
</head>
<body>
  <h1>☁️ Page Sync Hub · 远程控制台</h1>
  <div class="card">
    <p>同步地址: <code>${syncUrl}</code> | 状态: <span id="extStatus" class="badge disconnected">未鉴权</span></p>
    <div class="row">
      <input id="tokenInput" type="password" placeholder="输入 Auth Token (SYNC_TOKEN)" style="min-width:300px;">
      <button onclick="saveToken()">保存并连接</button>
    </div>
    <div id="browsersList" class="row"></div>
    <div class="row">
      <select id="targetBrowserSelect"><option value="">默认浏览器</option></select>
      <button onclick="testAction('list_tabs')">📋 列出所有标签</button>
      <button onclick="testAction('get_active_tab')">🔍 当前激活标签</button>
      <button onclick="testAction('get_content')">📄 提取页面文本</button>
    </div>
  </div>
  <div class="card">
    <h3>执行输出</h3>
    <pre id="output">输入 Auth Token 后即可远程控制在线浏览器...</pre>
  </div>
  <script>
    const tokInput = document.getElementById('tokenInput');
    tokInput.value = localStorage.getItem('cf_sync_token') || '';
    function getTok() { return (localStorage.getItem('cf_sync_token') || '').trim(); }
    function saveToken() {
      localStorage.setItem('cf_sync_token', tokInput.value.trim());
      checkStatus();
    }
    async function checkStatus() {
      const tok = getTok();
      const badge = document.getElementById('extStatus');
      if (!tok) { badge.className = 'badge disconnected'; badge.textContent = '请输入 Auth Token'; return; }
      try {
        const res = await fetch('/api/status', { headers: { Authorization: 'Bearer ' + tok } });
        if (res.status === 401) { badge.className = 'badge disconnected'; badge.textContent = 'Token 无效 (401)'; return; }
        const data = await res.json();
        if (data.connected) {
          badge.className = 'badge connected';
          badge.textContent = '🟢 已在线 ' + data.browser_count + ' 个浏览器';
        } else {
          badge.className = 'badge disconnected';
          badge.textContent = '🔴 暂无扩展接入';
        }
        renderBrowsers(data.browsers || []);
      } catch (e) {
        badge.className = 'badge disconnected';
        badge.textContent = '⚠️ 请求失败';
      }
    }
    function renderBrowsers(list) {
      const box = document.getElementById('browsersList');
      const sel = document.getElementById('targetBrowserSelect');
      const prev = sel.value;
      box.textContent = '';
      sel.textContent = '';
      const defOpt = document.createElement('option');
      defOpt.value = '';
      defOpt.textContent = '默认目标浏览器';
      sel.appendChild(defOpt);

      for (const b of list) {
        const chip = document.createElement('div');
        chip.className = 'chip' + (b.active ? ' active' : '');

        const strong = document.createElement('strong');
        strong.textContent = '#' + b.index + ' ' + (b.label || '');
        chip.appendChild(strong);

        const metaText = document.createTextNode(' (' + (b.browser_name || '') + ' · ' + (b.browser_id || '') + ') ');
        chip.appendChild(metaText);

        if (b.active) {
          const star = document.createElement('span');
          star.style.color = '#34d399';
          star.textContent = '★ 默认';
          chip.appendChild(star);
        } else {
          const btn = document.createElement('button');
          btn.className = 'secondary';
          btn.textContent = '设为默认';
          btn.addEventListener('click', () => {
            testAction('select_browser', { browser_id: b.browser_id }).then(checkStatus);
          });
          chip.appendChild(btn);
        }
        box.appendChild(chip);

        const opt = document.createElement('option');
        opt.value = b.browser_id || '';
        opt.textContent = '#' + b.index + ' ' + (b.label || '');
        sel.appendChild(opt);
      }
      if (prev && list.some(b => b.browser_id === prev)) sel.value = prev;
    }
    async function testAction(action, params = {}) {
      const tok = getTok();
      const out = document.getElementById('output');
      const bid = document.getElementById('targetBrowserSelect').value;
      if (bid && !params.browser_id && action !== 'select_browser') params.browser_id = bid;
      out.textContent = '正在执行 [' + action + ']...';
      try {
        const res = await fetch('/api/action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
          body: JSON.stringify({ action, params })
        });
        out.textContent = JSON.stringify(await res.json(), null, 2);
      } catch (e) {
        out.textContent = '错误: ' + e.message;
      }
    }
    setInterval(checkStatus, 3000);
    checkStatus();
  </script>
</body>
</html>`;
}

export class SyncHub {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.pendingRequests = new Map();
    this.tabBrowserMap = new Map();
    this.activeBrowserId = null;
    this.nextIndex = 1;
    this._stateLoaded = false;
    // Edge-handled heartbeat: replies "pong" to "ping" WITHOUT waking the Durable Object (zero CPU/billing)
    try {
      if (typeof this.ctx.setWebSocketAutoResponse === "function" && typeof WebSocketRequestResponsePair === "function") {
        this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
      }
    } catch (e) {}
  }

  _getExpectedToken() {
    return (this.env.SYNC_TOKEN || this.env.BRIDGE_TOKEN || "").trim();
  }

  async _ensureStateLoaded() {
    if (this._stateLoaded) return;
    this._stateLoaded = true;
    try {
      const savedActive = await this.ctx.storage.get("activeBrowserId");
      if (savedActive && typeof savedActive === "string") {
        this.activeBrowserId = savedActive;
      }
    } catch (e) {}
  }

  _getSessions() {
    const sockets = this.ctx.getWebSockets();
    const sessions = [];
    for (const sock of sockets) {
      let meta = null;
      try {
        meta = sock.deserializeAttachment();
      } catch (e) {}
      if (meta && meta.authenticated && meta.browser_id) {
        sessions.push({ sock, meta });
        if (meta.index >= this.nextIndex) {
          this.nextIndex = meta.index + 1;
        }
      }
    }
    if (sessions.length > 0) {
      if (!this.activeBrowserId || !sessions.some(s => s.meta.browser_id === this.activeBrowserId)) {
        this.activeBrowserId = sessions[0].meta.browser_id;
      }
    } else {
      this.activeBrowserId = null;
    }
    return sessions;
  }

  _formatSession(meta) {
    const now = Date.now() / 1000;
    return {
      browser_id: meta.browser_id,
      index: meta.index,
      browser_name: meta.browser_name || "Chrome",
      label: meta.label || meta.browser_name || meta.browser_id,
      active: meta.browser_id === this.activeBrowserId,
      connected_at: meta.connected_at || now,
      uptime_sec: Math.max(0, Math.floor(now - (meta.connected_at || now))),
      version: meta.version || "",
      client: meta.client || "chrome_extension",
      userAgent: meta.userAgent || "",
    };
  }

  _resolveSession(browserRef, tabId) {
    const sessions = this._getSessions();
    if (sessions.length === 0) {
      throw new Error("没有任何浏览器插件连接到远程服务！请在扩展弹窗配置远程地址与 Auth Token。");
    }

    if (browserRef !== undefined && browserRef !== null && String(browserRef).trim() !== "") {
      const ref = String(browserRef).trim();
      const refLow = ref.toLowerCase();

      let hit = sessions.find(s => s.meta.browser_id.toLowerCase() === refLow);
      if (hit) return hit;

      if (/^\d+$/.test(ref)) {
        const idx = Number(ref);
        hit = sessions.find(s => s.meta.index === idx);
        if (hit) return hit;
      }

      hit = sessions.find(s =>
        (s.meta.label || "").toLowerCase() === refLow ||
        (s.meta.browser_name || "").toLowerCase() === refLow
      );
      if (hit) return hit;

      const matches = sessions.filter(s =>
        s.meta.browser_id.toLowerCase().startsWith(refLow) ||
        (s.meta.label || "").toLowerCase().includes(refLow)
      );
      if (matches.length === 1) return matches[0];
      if (matches.length > 1) {
        throw new Error(`浏览器标识 '${ref}' 匹配到多个实例，请更精确指定`);
      }
      throw new Error(`未找到匹配的在线浏览器 '${ref}'`);
    }

    if (tabId !== undefined && tabId !== null) {
      const ownerBid = this.tabBrowserMap.get(Number(tabId));
      if (ownerBid) {
        const hit = sessions.find(s => s.meta.browser_id === ownerBid);
        if (hit) return hit;
      }
    }

    return sessions.find(s => s.meta.browser_id === this.activeBrowserId) || sessions[0];
  }

  _recordTabOwnership(browserId, action, result) {
    if (!result) return;
    if (action === "list_tabs" && Array.isArray(result)) {
      for (const t of result) {
        if (t && t.id !== undefined && t.id !== null) {
          this.tabBrowserMap.set(Number(t.id), browserId);
        }
      }
    } else if (["open_tab", "get_active_tab", "switch_tab", "navigate", "screenshot"].includes(action) && typeof result === "object") {
      const tid = result.id ?? result.tabId;
      if (tid !== undefined && tid !== null) {
        this.tabBrowserMap.set(Number(tid), browserId);
      }
    }
  }

  _dispatchToSession(session, action, params, timeoutMs = 30000) {
    const cmdId = `cmd_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
    const extParams = {};
    for (const [k, v] of Object.entries(params || {})) {
      if (k !== "browser_id" && k !== "all_browsers") extParams[k] = v;
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(cmdId);
        reject(new Error(`指令 [${action}] 执行超时 (${Math.round(timeoutMs / 1000)}s)`));
      }, timeoutMs);

      this.pendingRequests.set(cmdId, {
        browserId: session.meta.browser_id,
        resolve: (data) => {
          this._recordTabOwnership(session.meta.browser_id, action, data);
          resolve(data);
        },
        reject,
        timer,
      });

      try {
        session.sock.send(JSON.stringify({ id: cmdId, action, params: extParams }));
      } catch (err) {
        clearTimeout(timer);
        this.pendingRequests.delete(cmdId);
        reject(err);
      }
    });
  }

  async _handleAction(action, params = {}, timeoutSec = 30) {
    const timeoutMs = Math.max(3000, Math.min(Number(timeoutSec || 30) * 1000, 120000));
    const sessions = this._getSessions();

    if (action === "list_browsers") {
      return sessions.map(s => this._formatSession(s.meta));
    }

    if (action === "select_browser" || action === "switch_browser") {
      const target = params.browser_id ?? params.target;
      const sess = this._resolveSession(target, null);
      this.activeBrowserId = sess.meta.browser_id;
      try { await this.ctx.storage.put("activeBrowserId", this.activeBrowserId); } catch (e) {}
      return this._formatSession(sess.meta);
    }

    const browserRef = params.browser_id;
    if (action === "list_tabs" && !browserRef && params.all_browsers !== false) {
      if (sessions.length === 0) {
        throw new Error("没有任何浏览器插件连接到远程服务！");
      }
      const chunks = await Promise.all(sessions.map(async (sess) => {
        try {
          const tabs = await this._dispatchToSession(sess, "list_tabs", {}, timeoutMs);
          const info = this._formatSession(sess.meta);
          return (tabs || []).map(t => ({
            ...t,
            browser_id: info.browser_id,
            browser_index: info.index,
            browser_label: info.label,
            browser_name: info.browser_name,
            is_active_browser: info.active,
          }));
        } catch (e) {
          return [];
        }
      }));
      return chunks.flat();
    }

    if (!browserRef && params.tab_id !== undefined && params.tab_id !== null && sessions.length > 1) {
      if (!this.tabBrowserMap.has(Number(params.tab_id))) {
        await Promise.all(sessions.map(s => this._dispatchToSession(s, "list_tabs", {}, 5000).catch(() => [])));
      }
    }

    const session = this._resolveSession(browserRef, params.tab_id);
    const res = await this._dispatchToSession(session, action, params, timeoutMs);

    if (action === "list_tabs" && Array.isArray(res)) {
      const info = this._formatSession(session.meta);
      return res.map(t => ({
        ...t,
        browser_id: info.browser_id,
        browser_index: info.index,
        browser_label: info.label,
        browser_name: info.browser_name,
        is_active_browser: info.active,
      }));
    }
    return res;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/" && request.method === "GET") {
      return new Response(renderDashboardHtml(url.origin), {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    await this._ensureStateLoaded();
    const cors = getCorsHeaders(request);

    // Realtime channel upgrade (/sync or /events)
    if (url.pathname === "/sync" || url.pathname === "/events") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return jsonResp({ success: false, error: "Expected Upgrade header" }, 426, cors);
      }
      const origin = request.headers.get("Origin");
      if (origin && !isAllowedOrigin(origin, request.url)) {
        return jsonResp({ success: false, error: "Forbidden cross-origin connection" }, 403, cors);
      }

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({
        authenticated: false,
        browser_id: null,
        connected_at: Date.now() / 1000,
      });

      // Enforce 10s absolute deadline to complete zero-plaintext mutual HMAC handshake
      setTimeout(() => {
        try {
          const att = server.deserializeAttachment();
          if (!att || !att.authenticated) {
            server.close(4001, "Auth timeout");
          }
        } catch (e) {}
      }, 10000);

      return new Response(null, { status: 101, webSocket: client });
    }

    if (request.method === "OPTIONS") {
      const origin = request.headers.get("Origin");
      if (origin && !isAllowedOrigin(origin, request.url)) {
        return jsonResp({ success: false, error: "Forbidden cross-origin request" }, 403, cors);
      }
      return new Response(null, { status: 204, headers: cors });
    }

    const origin = request.headers.get("Origin");
    if (origin && !isAllowedOrigin(origin, request.url)) {
      return jsonResp({ success: false, error: "Forbidden cross-origin request" }, 403, cors);
    }

    const expectedTok = this._getExpectedToken();
    const providedTok = extractHttpToken(request);
    if (!expectedTok || !timingSafeEqual(providedTok, expectedTok)) {
      return jsonResp({ success: false, error: "Unauthorized: Invalid or missing Bearer token" }, 401, cors);
    }

    if (url.pathname === "/api/status" && request.method === "GET") {
      const sessions = this._getSessions();
      const browsers = sessions.map(s => this._formatSession(s.meta));
      const active = browsers.find(b => b.active) || browsers[0] || null;
      return jsonResp({
        connected: browsers.length > 0,
        browser_count: browsers.length,
        active_browser_id: this.activeBrowserId,
        browsers,
        client_info: active || {},
        connected_at: active ? active.connected_at : 0,
        port: 443,
        mode: "cloudflare_worker",
      }, 200, cors);
    }

    if (url.pathname === "/api/browsers" && request.method === "GET") {
      const sessions = this._getSessions();
      return jsonResp({
        success: true,
        active_browser_id: this.activeBrowserId,
        browsers: sessions.map(s => this._formatSession(s.meta)),
      }, 200, cors);
    }

    if (url.pathname === "/api/action" && request.method === "POST") {
      try {
        const body = await request.json();
        const action = body.action;
        if (!action) {
          return jsonResp({ success: false, error: "缺少 action 参数" }, 400, cors);
        }
        const data = await this._handleAction(action, body.params || {}, body.timeout || 30);
        return jsonResp({ success: true, data }, 200, cors);
      } catch (err) {
        return jsonResp({ success: false, error: err?.message || String(err) }, 500, cors);
      }
    }

    return jsonResp({ success: false, error: "Not found" }, 404, cors);
  }

  async webSocketMessage(sock, message) {
    if (message === "ping") {
      sock.send("pong");
      return;
    }
    if (message === "pong") return;

    let data;
    try {
      data = JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message));
    } catch (e) {
      return;
    }

    let meta = {};
    try {
      meta = sock.deserializeAttachment() || {};
    } catch (e) {}

    const msgType = data.type;
    if (msgType === "ping") {
      sock.send(JSON.stringify({ type: "pong", time: Date.now() }));
      return;
    }
    if (msgType === "pong") return;

    if (msgType === "hello") {
      const expectedTok = this._getExpectedToken();
      const cNonce = String(data.client_nonce || "").trim();
      if (!expectedTok || !cNonce || cNonce.length < 16) {
        sock.close(4001, "Unauthorized");
        return;
      }
      const sNonce = randomHex(16);
      const serverProof = await computeHmacHex(expectedTok, `chingyang:server:${cNonce}:${sNonce}`);
      sock.serializeAttachment({
        ...meta,
        pending_client_nonce: cNonce,
        pending_server_nonce: sNonce,
      });
      sock.send(JSON.stringify({
        type: "challenge",
        server_nonce: sNonce,
        server_proof: serverProof,
      }));
      return;
    }

    if (msgType === "register") {
      const expectedTok = this._getExpectedToken();
      const clientProof = String(data.client_proof || "").trim().toLowerCase();
      if (!meta.authenticated) {
        let proofOk = false;
        if (expectedTok && clientProof && meta.pending_client_nonce && meta.pending_server_nonce) {
          const expectedCp = await computeHmacHex(
            expectedTok,
            `chingyang:client:${meta.pending_server_nonce}:${meta.pending_client_nonce}`
          );
          proofOk = timingSafeEqual(clientProof, expectedCp);
        }
        if (!proofOk) {
          sock.send(JSON.stringify({
            type: "auth_error",
            error: "双向 HMAC 鉴权失败，请检查扩展弹窗中的 Auth Token",
          }));
          sock.close(4001, "Unauthorized");
          return;
        }
      }

      const browserId = String(data.browser_id || "").trim() || `br_${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
      const existingSessions = this._getSessions();
      let assignedIndex = meta.index || null;

      for (const s of existingSessions) {
        if (s.meta.browser_id === browserId && s.sock !== sock) {
          assignedIndex = s.meta.index;
          try { s.sock.close(1000, "Replaced by newer connection"); } catch (e) {}
        }
      }
      if (!assignedIndex) {
        assignedIndex = this.nextIndex++;
      }

      const nextMeta = {
        authenticated: true,
        browser_id: browserId,
        index: assignedIndex,
        browser_name: data.browser_name || "Chrome",
        label: data.label || data.browser_name || browserId,
        version: data.version || "",
        client: data.client || "chrome_extension",
        userAgent: data.userAgent || "",
        connected_at: meta.connected_at || Date.now() / 1000,
      };
      sock.serializeAttachment(nextMeta);
      if (!this.activeBrowserId) {
        this.activeBrowserId = browserId;
      }

      sock.send(JSON.stringify({
        type: "registered",
        port: 443,
        browser_id: browserId,
        index: assignedIndex,
      }));
      return;
    }

    if (!meta.authenticated) {
      sock.send(JSON.stringify({
        type: "auth_error",
        error: "必须先发送携带有效 token 的 register 握手消息",
      }));
      sock.close(4001, "Unauthorized");
      return;
    }

    const cmdId = data.id;
    if (cmdId && this.pendingRequests.has(cmdId)) {
      const pending = this.pendingRequests.get(cmdId);
      this.pendingRequests.delete(cmdId);
      clearTimeout(pending.timer);
      if (data.success) {
        pending.resolve(data.data);
      } else {
        pending.reject(new Error(data.error || "指令执行失败"));
      }
    }
  }

  _cleanupClosedSocket(sock) {
    let meta = null;
    try { meta = sock.deserializeAttachment(); } catch (e) {}
    const bid = meta && meta.browser_id;
    if (!bid) return;

    for (const [cmdId, pending] of this.pendingRequests.entries()) {
      if (pending.browserId === bid) {
        this.pendingRequests.delete(cmdId);
        clearTimeout(pending.timer);
        pending.reject(new Error(`远程浏览器 [${meta.label || bid}] 在等待响应时断开连接`));
      }
    }
    for (const [tid, ownerBid] of this.tabBrowserMap.entries()) {
      if (ownerBid === bid) this.tabBrowserMap.delete(tid);
    }
    if (this.activeBrowserId === bid) {
      const remaining = this._getSessions().filter(s => s.sock !== sock);
      this.activeBrowserId = remaining.length > 0 ? remaining[0].meta.browser_id : null;
    }
  }

  async webSocketClose(sock) {
    this._cleanupClosedSocket(sock);
  }

  async webSocketError(sock) {
    this._cleanupClosedSocket(sock);
  }
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      if (url.pathname === "/" && request.method === "GET") {
        return new Response(renderDashboardHtml(url.origin), {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }

      const id = env.SYNC_HUB.idFromName("global-sync-hub");
      const stub = env.SYNC_HUB.get(id);
      return await stub.fetch(request);
    } catch (err) {
      return jsonResp({ success: false, error: err?.message || String(err) }, 500);
    }
  },
};
