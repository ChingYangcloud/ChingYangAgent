# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 ChingYangcloud & ChingYangAgent Contributors
"""
ChingYangAgent - Local MCP 2.x & WebSocket Relay Entrypoint.
Modularized into:
  - auth.py      : Token management, HMAC-SHA256, Host/Origin/CORS & path guards
  - bridge.py    : Multi-browser session routing, staged uploads & CSP eval wrapper
  - http_app.py  : Starlette WS/REST endpoints & local web dashboard
  - mcp_tools.py : 40 MCP 2.x tool definitions
"""

import argparse
import asyncio
import logging
import os
import sys

# Ensure sibling modules resolve regardless of working directory
_SERVER_DIR = os.path.dirname(os.path.abspath(__file__))
if _SERVER_DIR not in sys.path:
    sys.path.insert(0, _SERVER_DIR)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    stream=sys.stderr,
)
logger = logging.getLogger("chingyang-agent")

import uvicorn

import auth
from auth import BRIDGE_TOKEN, DEFAULT_HOST, DEFAULT_PORT, TOKEN_FILE
from bridge import STAGED_FILES, BridgeManager, BrowserSession, bridge, is_port_in_use
from http_app import starlette_app
from mcp_tools import mcp


def run_uvicorn_server(host: str = DEFAULT_HOST, port: int = DEFAULT_PORT):
    bridge.is_server_instance = True
    config = uvicorn.Config(starlette_app, host=host, port=port, log_level="warning")
    server = uvicorn.Server(config)
    server.run()


async def run_stdio_with_relay(host: str = DEFAULT_HOST, port: int = DEFAULT_PORT):
    """Run embedded uvicorn relay and MCP stdio server on the SAME asyncio event loop."""
    uv_server = None
    server_task = None
    if not is_port_in_use(port, host):
        bridge.is_server_instance = True
        config = uvicorn.Config(starlette_app, host=host, port=port, log_level="warning")
        uv_server = uvicorn.Server(config)
        # Prevent uvicorn from overriding stdio signal handlers in embedded mode
        uv_server.install_signal_handlers = lambda: None
        server_task = asyncio.create_task(uv_server.serve())
        logger.info(f"后台中继端口 {port} 已在同一事件循环中启动")
    else:
        logger.info(f"检测到端口 {port} 已有中继服务在运行，stdio 模式将自动桥接")

    try:
        await mcp.run_stdio_async()
    finally:
        if uv_server is not None:
            uv_server.should_exit = True
        if server_task is not None:
            try:
                await asyncio.wait_for(server_task, timeout=3.0)
            except Exception:
                server_task.cancel()


def main():
    parser = argparse.ArgumentParser(description="ChingYangAgent - 本地 MCP 与浏览器接管中继服务")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"本地服务端口（默认 {DEFAULT_PORT}）")
    parser.add_argument("--host", type=str, default=DEFAULT_HOST, help=f"绑定地址（默认 {DEFAULT_HOST}）")
    parser.add_argument("--allow-public", action="store_true", help="显式确认允许绑定非回环地址（需配合 CHINGYANG_AGENT_ALLOWED_HOSTS 使用）")
    parser.add_argument("--allow-any-path", action="store_true", help="显式放开 upload_file 与 screenshot save_path 的目录白名单限制")
    parser.add_argument("--mcp", "--stdio", dest="stdio", action="store_true", help="以 MCP stdio 模式启动（供 Claude/Cursor/Antigravity 等直接接入）")
    args = parser.parse_args()

    if args.allow_any_path:
        auth.set_runtime_flags(allow_any_path=True)
    if args.host not in ("127.0.0.1", "localhost", "::1"):
        if not args.allow_public:
            raise SystemExit(
                f"ERROR: 拒绝绑定非回环地址 {args.host}。如确认需要对外监听，请显式传入 --allow-public。"
            )
        auth.set_runtime_flags(is_public_bind=True)

    bridge.port = args.port

    if args.stdio:
        asyncio.run(run_stdio_with_relay(args.host, args.port))
    else:
        logger.info("==================================================")
        logger.info(" ChingYangAgent 已启动!")
        logger.info(f" Web 控制台地址: http://{args.host}:{args.port}")
        logger.info(f" 插件连接端点:  ws://{args.host}:{args.port}/ws")
        logger.info(f" REST API 接口: http://{args.host}:{args.port}/api/action")
        logger.info("==================================================")
        logger.info("提示: 打开浏览器扩展页 (chrome://extensions)，开启开发者模式，加载 extension 目录即可！")
        run_uvicorn_server(args.host, args.port)


if __name__ == "__main__":
    main()
