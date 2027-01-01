# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 ChingYangcloud & ChingYangAgent Contributors
"""
Starlette HTTP/WebSocket relay endpoints and DOM-XSS-free local dashboard.
"""

import asyncio
import json
import logging
import os
import secrets
import time
from typing import Optional

from starlette.applications import Starlette
from starlette.responses import FileResponse, HTMLResponse, JSONResponse, Response
from starlette.routing import Route, WebSocketRoute
from starlette.websockets import WebSocket, WebSocketDisconnect

import auth
from bridge import STAGED_FILES, bridge

logger = logging.getLogger("chingyang-agent")


async def ws_endpoint(websocket: WebSocket):
    if not auth.is_allowed_host(websocket.headers.get("host")):
        await websocket.close(code=4003)
        return
    origin = websocket.headers.get("origin")
    if origin and not auth.is_allowed_origin(origin, bridge.port):
        logger.warning(f"拦截未授权跨域 WebSocket 连接: origin={origin}")
        await websocket.close(code=4003)
        return

    # Strict zero-plaintext mutual HMAC-SHA256 handshake (hello -> challenge -> register with client_proof)
    await websocket.accept()
    session_browser_id: Optional[str] = None
    authenticated = False
    pending_client_nonce: Optional[str] = None
    pending_server_nonce: Optional[str] = None
    auth_deadline = time.monotonic() + 10.0
    ping_task = None
    try:
        async def keepalive():
            try:
                while True:
                    await asyncio.sleep(20)
                    await websocket.send_text(json.dumps({"type": "ping", "time": time.time()}))
            except Exception:
                pass

        ping_task = asyncio.create_task(keepalive())

        while True:
            # Enforce absolute 10s auth deadline (cannot be extended by unauthenticated ping/hello frames)
            if not authenticated:
                remaining = auth_deadline - time.monotonic()
                if remaining <= 0:
                    await websocket.close(code=4001)
                    return
                text = await asyncio.wait_for(websocket.receive_text(), timeout=remaining)
            else:
                text = await websocket.receive_text()

            if text == "ping":
                await websocket.send_text("pong")
                continue
            if text == "pong":
                continue

            data = json.loads(text)
            msg_type = data.get("type")
            if msg_type == "hello":
                c_nonce = str(data.get("client_nonce") or "").strip()
                if not c_nonce or len(c_nonce) < 16:
                    await websocket.close(code=4001)
                    return
                pending_client_nonce = c_nonce
                pending_server_nonce = secrets.token_hex(16)
                server_proof = auth.compute_hmac_hex(auth.BRIDGE_TOKEN, f"chingyang:server:{pending_client_nonce}:{pending_server_nonce}")
                await websocket.send_text(json.dumps({
                    "type": "challenge",
                    "server_nonce": pending_server_nonce,
                    "server_proof": server_proof,
                }))
                continue

            if msg_type == "register":
                client_proof = str(data.get("client_proof") or "").strip().lower()
                if not authenticated:
                    proof_ok = False
                    if client_proof and pending_client_nonce and pending_server_nonce:
                        expected_cp = auth.compute_hmac_hex(auth.BRIDGE_TOKEN, f"chingyang:client:{pending_server_nonce}:{pending_client_nonce}")
                        proof_ok = secrets.compare_digest(client_proof, expected_cp)
                    if not proof_ok:
                        logger.warning("WebSocket register 双向 HMAC 鉴权失败")
                        await websocket.send_text(json.dumps({
                            "type": "auth_error",
                            "error": "双向 HMAC 鉴权失败，请检查扩展弹窗中的 Auth Token"
                        }))
                        await websocket.close(code=4001)
                        return
                    authenticated = True
                    pending_client_nonce = None
                    pending_server_nonce = None

                data.pop("token", None)
                data.pop("auth_token", None)
                data.pop("client_proof", None)
                sess = await bridge.register(websocket, data)
                session_browser_id = sess.browser_id
                await websocket.send_text(json.dumps({
                    "type": "registered",
                    "port": bridge.port,
                    "server_script_path": auth.SERVER_SCRIPT_PATH,
                    "browser_id": sess.browser_id,
                    "index": sess.index
                }))
            elif not authenticated:
                await websocket.send_text(json.dumps({
                    "type": "auth_error",
                    "error": "必须先完成 hello -> challenge -> register 双向 HMAC 握手"
                }))
                await websocket.close(code=4001)
                return
            elif msg_type == "ping":
                await websocket.send_text(json.dumps({"type": "pong", "time": time.time()}))
            else:
                bridge.handle_incoming_message(text)
    except asyncio.TimeoutError:
        logger.warning("WebSocket 未在 10s 内完成鉴权握手，已断开")
        try:
            await websocket.close(code=4001)
        except Exception:
            pass
    except (WebSocketDisconnect, Exception) as e:
        logger.info(f"WebSocket client disconnected ({session_browser_id}): {e}")
    finally:
        if ping_task:
            ping_task.cancel()
        if session_browser_id:
            bridge.unregister(session_browser_id, websocket)


async def api_status(request):
    if request.method == "OPTIONS":
        err = auth.check_http_security(request, bridge.port, require_auth=False)
        return err or Response(headers=auth.get_cors_headers(request, bridge.port))
    err = auth.check_http_security(request, bridge.port, require_auth=True)
    if err:
        return err
    browsers = bridge.list_browsers_info()
    return JSONResponse({
        "connected": bridge.is_connected,
        "browser_count": len(browsers),
        "active_browser_id": bridge.active_browser_id,
        "browsers": browsers,
        "client_info": bridge.client_info,
        "connected_at": bridge.connected_at,
        "port": bridge.port
    }, headers=auth.get_cors_headers(request, bridge.port))


async def api_browsers(request):
    if request.method == "OPTIONS":
        err = auth.check_http_security(request, bridge.port, require_auth=False)
        return err or Response(headers=auth.get_cors_headers(request, bridge.port))
    err = auth.check_http_security(request, bridge.port, require_auth=True)
    if err:
        return err
    browsers = bridge.list_browsers_info()
    return JSONResponse({
        "success": True,
        "active_browser_id": bridge.active_browser_id,
        "browsers": browsers
    }, headers=auth.get_cors_headers(request, bridge.port))


async def api_action(request):
    if request.method == "OPTIONS":
        err = auth.check_http_security(request, bridge.port, require_auth=False)
        return err or Response(headers=auth.get_cors_headers(request, bridge.port))
    err = auth.check_http_security(request, bridge.port, require_auth=True)
    if err:
        return err
    cors = auth.get_cors_headers(request, bridge.port)
    try:
        body = await request.json()
        action = body.get("action")
        if not action:
            return JSONResponse({"success": False, "error": "缺少 action 参数"}, status_code=400, headers=cors)
        params = body.get("params", {})
        timeout = float(body.get("timeout", 30.0))

        result = await bridge.send_command(action, params, timeout=timeout)
        return JSONResponse({"success": True, "data": result}, headers=cors)
    except Exception as e:
        return JSONResponse({"success": False, "error": str(e)}, status_code=500, headers=cors)


async def dashboard_html(request):
    sec_err = auth.check_http_security(request, bridge.port, require_auth=False)
    if sec_err:
        return sec_err
    token_json = json.dumps("" if auth.IS_PUBLIC_BIND else auth.BRIDGE_TOKEN)
    html_content = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <title>ChingYangAgent 控制台</title>
  <style>
    body {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 0; padding: 24px; background: #0f172a; color: #f8fafc; }}
    .card {{ background: #1e293b; border-radius: 12px; padding: 20px; margin-bottom: 20px; border: 1px solid #334155; }}
    h1 {{ font-size: 20px; margin-top: 0; color: #38bdf8; display: flex; align-items: center; gap: 8px; }}
    .status-badge {{ display: inline-block; padding: 4px 12px; border-radius: 9999px; font-size: 13px; font-weight: 600; }}
    .connected {{ background: #065f46; color: #34d399; }}
    .disconnected {{ background: #991b1b; color: #f87171; }}
    button {{ background: #2563eb; color: white; border: none; padding: 8px 16px; border-radius: 6px; cursor: pointer; font-size: 13px; font-weight: 500; }}
    button:hover {{ background: #1d4ed8; }}
    button.secondary {{ background: #334155; }}
    button.secondary:hover {{ background: #475569; }}
    select {{ background: #0f172a; color: #f8fafc; border: 1px solid #334155; padding: 7px 10px; border-radius: 6px; font-size: 13px; }}
    pre {{ background: #090d16; padding: 12px; border-radius: 6px; overflow-x: auto; font-size: 12px; color: #a5f3fc; }}
    .grid {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px; }}
    .browser-list {{ display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px; }}
    .browser-chip {{ background: #0f172a; border: 1px solid #334155; border-radius: 8px; padding: 8px 12px; display: flex; align-items: center; gap: 10px; font-size: 13px; }}
    .browser-chip.active {{ border-color: #38bdf8; box-shadow: 0 0 0 1px #38bdf8; }}
  </style>
</head>
<body>
  <h1>🌐 ChingYangAgent 本地中继控制台（鉴权保护 · 多浏览器协同）</h1>
  <div class="card">
    <p>服务运行端口: <strong>{bridge.port}</strong> | 在线状态: <span id="extStatus" class="status-badge disconnected">检测中...</span> | <button class="secondary" style="padding:4px 10px;font-size:12px;" onclick="copyToken()">🔑 复制 Auth Token（填到扩展弹窗）</button></p>
    <div id="browsersList" class="browser-list"></div>
    <div style="margin-top: 14px; display: flex; gap: 10px; flex-wrap: wrap; align-items: center;">
      <select id="targetBrowserSelect"><option value="">默认浏览器</option></select>
      <button onclick="testAction('list_tabs')">📋 列出所有标签</button>
      <button onclick="testAction('screenshot')">📸 截取当前页面</button>
      <button onclick="testAction('get_content')">📄 提取页面文本</button>
      <button onclick="testOpenBaidu()">🔗 打开测试网页 (百度)</button>
    </div>
  </div>

  <div class="grid">
    <div class="card">
      <h3>🤖 MCP 客户端配置 (Claude Desktop / Antigravity / Cursor)</h3>
      <pre><code>{{
  "mcpServers": {{
    "browser-bridge": {{
      "command": "python",
      "args": ["{auth.SERVER_SCRIPT_PATH}", "--stdio"]
    }}
  }}
}}</code></pre>
    </div>
    <div class="card">
      <h3>⚡ 多浏览器 REST API / CLI</h3>
      <pre><code># 查看令牌并列出全部在线浏览器
cagent server token
cagent browsers
# 指定浏览器 / 锁定后台防休眠 / 条件等待
cagent -B Edge tabs
cagent lock --tab-id &lt;TAB_ID&gt;
cagent wait "#submit-btn" --tab-id &lt;TAB_ID&gt;</code></pre>
    </div>
  </div>

  <div class="card">
    <h3>执行输出结果</h3>
    <pre id="output">点击上方按钮执行测试指令...</pre>
  </div>

  <script>
    const BRIDGE_TOKEN = {token_json};

    function copyToken() {{
      navigator.clipboard.writeText(BRIDGE_TOKEN).then(() => {{
        document.getElementById('output').textContent = '已复制 Auth Token 到剪贴板，请粘贴到浏览器扩展弹窗「Auth Token」输入框并点击连接。';
      }});
    }}

    function renderBrowsers(browsers, activeId) {{
      const box = document.getElementById('browsersList');
      const sel = document.getElementById('targetBrowserSelect');
      const prev = sel.value;
      box.textContent = '';
      sel.textContent = '';
      if (!browsers || !browsers.length) {{
        const empty = document.createElement('span');
        empty.style.color = '#94a3b8';
        empty.style.fontSize = '12px';
        empty.textContent = '暂无浏览器插件接入...';
        box.appendChild(empty);
        const defOpt = document.createElement('option');
        defOpt.value = '';
        defOpt.textContent = '默认浏览器';
        sel.appendChild(defOpt);
        return;
      }}
      const defOpt = document.createElement('option');
      defOpt.value = '';
      defOpt.textContent = '默认目标浏览器';
      sel.appendChild(defOpt);

      for (const b of browsers) {{
        const chip = document.createElement('div');
        chip.className = 'browser-chip' + (b.active ? ' active' : '');

        const infoSpan = document.createElement('span');
        const strong = document.createElement('strong');
        strong.textContent = '#' + b.index + ' ' + (b.label || '');
        infoSpan.appendChild(strong);
        infoSpan.appendChild(document.createTextNode(' (' + (b.browser_name || '') + ' · ' + (b.browser_id || '') + ')'));
        chip.appendChild(infoSpan);

        if (b.active) {{
          const star = document.createElement('span');
          star.style.color = '#34d399';
          star.style.fontSize = '12px';
          star.textContent = '★ 默认';
          chip.appendChild(star);
        }} else {{
          const btn = document.createElement('button');
          btn.className = 'secondary';
          btn.style.padding = '4px 8px';
          btn.style.fontSize = '11px';
          btn.textContent = '设为默认';
          btn.addEventListener('click', () => selectBrowser(b.browser_id));
          chip.appendChild(btn);
        }}
        box.appendChild(chip);

        const opt = document.createElement('option');
        opt.value = b.browser_id || '';
        opt.textContent = '#' + b.index + ' ' + (b.label || '') + ' (' + (b.browser_id || '') + ')';
        sel.appendChild(opt);
      }}
      if (prev && browsers.some(b => b.browser_id === prev)) sel.value = prev;
    }}

    async function selectBrowser(bid) {{
      await testAction('select_browser', {{ browser_id: bid }});
      checkStatus();
    }}

    async function checkStatus() {{
      try {{
        const res = await fetch('/api/status', {{
          headers: {{ 'Authorization': 'Bearer ' + BRIDGE_TOKEN }}
        }});
        const data = await res.json();
        const badge = document.getElementById('extStatus');
        if (data.connected) {{
          badge.className = 'status-badge connected';
          badge.textContent = '🟢 已接入 ' + (data.browser_count || 1) + ' 个浏览器';
        }} else {{
          badge.className = 'status-badge disconnected';
          badge.textContent = '🔴 暂无插件连接 (等待连接 ws://127.0.0.1:{bridge.port}/ws)';
        }}
        renderBrowsers(data.browsers || [], data.active_browser_id);
      }} catch (e) {{
        document.getElementById('extStatus').textContent = '⚠️ 服务连接异常';
      }}
    }}
    setInterval(checkStatus, 2000);
    checkStatus();

    async function testAction(action, params = {{}}) {{
      const out = document.getElementById('output');
      const selBid = document.getElementById('targetBrowserSelect').value;
      if (selBid && !params.browser_id && action !== 'select_browser') {{
        params.browser_id = selBid;
      }}
      out.textContent = '正在执行 [' + action + ']...';
      try {{
        const res = await fetch('/api/action', {{
          method: 'POST',
          headers: {{
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + BRIDGE_TOKEN
          }},
          body: JSON.stringify({{ action, params }})
        }});
        const json = await res.json();
        out.textContent = JSON.stringify(json, null, 2);
      }} catch (err) {{
        out.textContent = '错误: ' + err.message;
      }}
    }}

    function testOpenBaidu() {{
      testAction('open_tab', {{ url: 'https://www.baidu.com' }});
    }}
  </script>
</body>
</html>"""
    return HTMLResponse(html_content)


async def api_staged_file(request):
    if request.method == "OPTIONS":
        err = auth.check_http_security(request, bridge.port, require_auth=False)
        return err or Response(headers=auth.get_cors_headers(request, bridge.port))
    err = auth.check_http_security(request, bridge.port, require_auth=True)
    if err:
        return err
    cors = auth.get_cors_headers(request, bridge.port)
    token = request.path_params.get("token")
    info = STAGED_FILES.get(token)
    if not info or not os.path.isfile(info["path"]):
        return JSONResponse({"success": False, "error": "Staged file not found or expired"}, status_code=404, headers=cors)
    return FileResponse(info["path"], media_type=info["mimeType"], headers=cors)


routes = [
    Route("/", dashboard_html),
    Route("/api/status", api_status, methods=["GET", "OPTIONS"]),
    Route("/api/browsers", api_browsers, methods=["GET", "OPTIONS"]),
    Route("/api/action", api_action, methods=["POST", "OPTIONS"]),
    Route("/api/staged_file/{token}", api_staged_file, methods=["GET", "OPTIONS"]),
    WebSocketRoute("/ws", ws_endpoint),
]

starlette_app = Starlette(routes=routes)
