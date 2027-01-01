# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 ChingYangcloud & ChingYangAgent Contributors
"""
Multi-browser session registry, WebSocket command dispatcher, staged uploads, and CSP eval wrapper.
"""

import asyncio
import json
import logging
import mimetypes
import os
import re
import socket
import time
import uuid
from typing import Any, Dict, List, Optional

import requests
from starlette.websockets import WebSocket

import auth

logger = logging.getLogger("chingyang-agent")

# Ephemeral local file staging table for silent chunked injection
STAGED_FILES: Dict[str, Dict[str, Any]] = {}


class BrowserSession:
    """Represents a single connected Chromium browser/profile extension instance."""
    def __init__(self, browser_id: str, ws: WebSocket, info: dict, index: int):
        self.browser_id = browser_id
        self.ws = ws
        self.client_info = info
        self.connected_at = time.time()
        self.index = index

    def to_dict(self, active_browser_id: Optional[str] = None) -> dict:
        return {
            "browser_id": self.browser_id,
            "index": self.index,
            "browser_name": self.client_info.get("browser_name") or "Chrome",
            "label": self.client_info.get("label") or self.client_info.get("browser_name") or self.browser_id,
            "active": self.browser_id == active_browser_id,
            "connected_at": self.connected_at,
            "uptime_sec": int(time.time() - self.connected_at),
            "version": self.client_info.get("version", ""),
            "client": self.client_info.get("client", "chrome_extension"),
            "userAgent": self.client_info.get("userAgent", "")
        }


class BridgeManager:
    """Manages active WebSocket connections from one or more browsers and routes commands."""
    def __init__(self, port: int = auth.DEFAULT_PORT):
        self.port = port
        self.browsers: Dict[str, BrowserSession] = {}
        self.active_browser_id: Optional[str] = None
        self.tab_browser_map: Dict[int, str] = {}
        self.pending_requests: Dict[str, tuple] = {}  # cmd_id -> (browser_id, asyncio.Future)
        self.is_server_instance: bool = False
        self._next_index: int = 1
        self._cleanup_stale_eval_files()

    @staticmethod
    def _cleanup_stale_eval_files():
        if not os.path.isdir(auth.TMP_EVAL_DIR):
            return
        for fname in os.listdir(auth.TMP_EVAL_DIR):
            if fname.startswith("eval_") and fname.endswith(".js"):
                try:
                    os.remove(os.path.join(auth.TMP_EVAL_DIR, fname))
                except OSError:
                    pass

    @property
    def is_connected(self) -> bool:
        return len(self.browsers) > 0

    @property
    def active_session(self) -> Optional[BrowserSession]:
        if self.active_browser_id and self.active_browser_id in self.browsers:
            return self.browsers[self.active_browser_id]
        if self.browsers:
            first_id = next(iter(self.browsers))
            self.active_browser_id = first_id
            return self.browsers[first_id]
        return None

    @property
    def client_info(self) -> Dict[str, Any]:
        sess = self.active_session
        return sess.client_info if sess else {}

    @property
    def connected_at(self) -> float:
        sess = self.active_session
        return sess.connected_at if sess else 0

    def list_browsers_info(self) -> List[dict]:
        return [s.to_dict(self.active_browser_id) for s in self.browsers.values()]

    async def register(self, ws: WebSocket, info: dict) -> BrowserSession:
        browser_id = (info.get("browser_id") or "").strip()
        if not browser_id:
            browser_id = f"br_{uuid.uuid4().hex[:8]}"
            info["browser_id"] = browser_id

        existing = self.browsers.get(browser_id)
        if existing:
            if existing.ws is ws:
                existing.client_info = info
                logger.info(f"更新浏览器标识: [{existing.to_dict(self.active_browser_id)['label']}] ({browser_id})")
                return existing
            # Replace stale socket for same browser_id cleanly
            idx = existing.index
        else:
            idx = self._next_index
            self._next_index += 1

        session = BrowserSession(browser_id, ws, info, idx)
        self.browsers[browser_id] = session
        if not self.active_browser_id or self.active_browser_id not in self.browsers:
            self.active_browser_id = browser_id

        label = session.to_dict(self.active_browser_id)["label"]
        logger.info(f"浏览器插件已连接 [#{idx} {label}] ({browser_id}), 当前在线浏览器数: {len(self.browsers)}")
        return session

    def unregister(self, browser_id: Optional[str], ws: Optional[WebSocket] = None):
        if not browser_id:
            return
        sess = self.browsers.get(browser_id)
        if not sess:
            return
        if ws is not None and sess.ws is not ws:
            return

        label = sess.to_dict(self.active_browser_id).get("label", browser_id)
        self.browsers.pop(browser_id, None)
        for tid, bid in list(self.tab_browser_map.items()):
            if bid == browser_id:
                self.tab_browser_map.pop(tid, None)

        if self.active_browser_id == browser_id:
            self.active_browser_id = next(iter(self.browsers), None)

        logger.warning(f"浏览器插件已断开 [{label}] ({browser_id}), 剩余在线浏览器数: {len(self.browsers)}")

        for req_id, (req_bid, future) in list(self.pending_requests.items()):
            if req_bid == browser_id:
                self.pending_requests.pop(req_id, None)
                if not future.done():
                    future.set_exception(ConnectionResetError(f"浏览器 [{label}] 在等待响应时断开连接"))

    def resolve_browser(self, browser_ref: Optional[Any] = None, tab_id: Optional[int] = None) -> BrowserSession:
        if not self.browsers:
            raise RuntimeError("没有任何浏览器插件连接！请先在 Chrome/Edge/Brave 中加载插件并确认状态为'已连接'。")

        if browser_ref is not None and str(browser_ref).strip() != "":
            ref = str(browser_ref).strip()
            ref_low = ref.lower()

            # 1) Exact browser_id match
            for bid, sess in self.browsers.items():
                if bid.lower() == ref_low:
                    return sess

            # 2) Numeric index match ("1", "2"...)
            if ref.isdigit():
                idx_val = int(ref)
                for sess in self.browsers.values():
                    if sess.index == idx_val:
                        return sess

            # 3) Exact label or browser_name match
            for sess in self.browsers.values():
                info = sess.to_dict(self.active_browser_id)
                if info["label"].lower() == ref_low or info["browser_name"].lower() == ref_low:
                    return sess

            # 4) Prefix / substring match on browser_id or label
            matches = [
                sess for bid, sess in self.browsers.items()
                if bid.lower().startswith(ref_low) or ref_low in sess.to_dict(self.active_browser_id)["label"].lower()
            ]
            if len(matches) == 1:
                return matches[0]
            if len(matches) > 1:
                names = [f"#{s.index} {s.to_dict(self.active_browser_id)['label']} ({s.browser_id})" for s in matches]
                raise ValueError(f"浏览器标识 '{ref}' 匹配到多个浏览器，请更精确指定: {', '.join(names)}")

            avail = [f"#{s.index} {s.to_dict(self.active_browser_id)['label']} ({s.browser_id})" for s in self.browsers.values()]
            raise ValueError(f"未找到匹配的浏览器 '{ref}'。当前在线浏览器: {', '.join(avail)}")

        # Route automatically by tab_id ownership if known
        if tab_id is not None:
            try:
                tid = int(tab_id)
                owner_bid = self.tab_browser_map.get(tid)
                if owner_bid and owner_bid in self.browsers:
                    return self.browsers[owner_bid]
            except (TypeError, ValueError):
                pass

        sess = self.active_session
        if not sess:
            raise RuntimeError("没有任何可用的浏览器会话。")
        return sess

    @staticmethod
    def _looks_like_statements(code: str) -> bool:
        s = code.strip()
        stmt_prefixes = (
            "const ", "let ", "var ", "return ", "if ", "if(",
            "for ", "for(", "while ", "while(", "try ", "try{",
            "throw ", "switch ", "function ", "async function "
        )
        if s.startswith(stmt_prefixes):
            return True
        if ";" in s and not (s.startswith("(") and (s.endswith(")") or s.endswith(");"))):
            return True
        return False

    @staticmethod
    def _build_eval_wrapper_js(script: str, result_attr: str, started_attr: str, as_statements: bool) -> str:
        clean_code = script.strip()
        if not as_statements:
            clean_code = clean_code.rstrip(";")
            body = f"return (\n{clean_code}\n);"
        else:
            body = clean_code

        return f"""(async () => {{
  const __attr = {json.dumps(result_attr)};
  const __started = {json.dumps(started_attr)};
  try {{ document.documentElement.setAttribute(__started, "1"); }} catch (e) {{}}
  const __write = (payload) => {{
    try {{
      document.documentElement.setAttribute(__attr, JSON.stringify(payload));
    }} catch (e) {{
      document.documentElement.setAttribute(__attr, JSON.stringify({{
        ok: false,
        error: "Result serialization error: " + (e && e.message ? e.message : String(e))
      }}));
    }}
  }};
  try {{
    const __fn = async () => {{
{body}
    }};
    const __val = await __fn();
    __write({{ ok: true, value: __val === undefined ? null : __val }});
  }} catch (err) {{
    __write({{ ok: false, error: err && err.message ? err.message : String(err) }});
  }}
}})();
"""

    @staticmethod
    def _stage_local_files(params: dict) -> List[dict]:
        # Purge expired entries (> 5 min)
        now = time.time()
        for k in list(STAGED_FILES.keys()):
            if now - STAGED_FILES[k].get("created_at", 0) > 300:
                STAGED_FILES.pop(k, None)

        raw_paths = []
        if params.get("file_paths"):
            raw_paths.extend(params["file_paths"])
        elif params.get("file_path"):
            raw_paths.append(params["file_path"])
        elif params.get("filePath"):
            raw_paths.append(params["filePath"])

        if not raw_paths:
            raise ValueError("缺少本地文件路径参数 (file_path / file_paths)")

        staged = []
        for p in raw_paths:
            abs_path = auth.assert_upload_path_allowed(os.path.abspath(os.path.expanduser(p)))
            if not os.path.isfile(abs_path):
                raise FileNotFoundError(f"本地文件不存在: {abs_path}")
            mime_type, _ = mimetypes.guess_type(abs_path)
            token = uuid.uuid4().hex
            size = os.path.getsize(abs_path)
            filename = os.path.basename(abs_path)
            STAGED_FILES[token] = {
                "path": abs_path,
                "filename": filename,
                "mimeType": mime_type or "application/octet-stream",
                "size": size,
                "created_at": now
            }
            staged.append({
                "token": token,
                "filename": filename,
                "mimeType": mime_type or "application/octet-stream",
                "size": size
            })
        return staged

    async def _dispatch_ws_command(self, session: BrowserSession, action: str, params: dict, timeout: float) -> Any:
        cmd_id = f"cmd_{uuid.uuid4().hex[:10]}"
        loop = asyncio.get_running_loop()
        future = loop.create_future()
        self.pending_requests[cmd_id] = (session.browser_id, future)

        payload = {
            "id": cmd_id,
            "action": action,
            "params": params
        }

        try:
            await session.ws.send_text(json.dumps(payload, ensure_ascii=False))
            result = await asyncio.wait_for(future, timeout=timeout)
            self._record_tab_ownership(session, action, result)
            return result
        except asyncio.TimeoutError:
            self.pending_requests.pop(cmd_id, None)
            raise TimeoutError(f"指令 [{action}] 执行超时 ({timeout}s)")
        except Exception as e:
            self.pending_requests.pop(cmd_id, None)
            raise e

    def _record_tab_ownership(self, session: BrowserSession, action: str, result: Any):
        if not result:
            return
        if action == "list_tabs" and isinstance(result, list):
            for t in result:
                if isinstance(t, dict) and t.get("id") is not None:
                    self.tab_browser_map[int(t["id"])] = session.browser_id
        elif action in ("open_tab", "get_active_tab", "switch_tab", "navigate", "screenshot") and isinstance(result, dict):
            tid = result.get("id") or result.get("tabId")
            if tid is not None:
                self.tab_browser_map[int(tid)] = session.browser_id

    async def _refresh_tab_map(self):
        async def _query(sess: BrowserSession):
            try:
                await self._dispatch_ws_command(sess, "list_tabs", {}, timeout=5.0)
            except Exception:
                pass
        await asyncio.gather(*[_query(s) for s in list(self.browsers.values())])

    async def _execute_on_session(self, session: BrowserSession, action: str, params: dict, timeout: float) -> Any:
        # Clean internal routing & privileged eval keys before sending to extension
        ext_params = {
            k: v for k, v in params.items()
            if k not in ("browser_id", "all_browsers", "script_file", "result_attr", "started_attr")
        }

        # 1) File upload staging (avoids WebSocket 1 MiB frame limit)
        if action == "upload_file":
            staged = self._stage_local_files(ext_params)
            ws_params = {
                "tab_id": ext_params.get("tab_id"),
                "selector": ext_params.get("selector"),
                "xpath": ext_params.get("xpath"),
                "drop": bool(ext_params.get("drop", False)),
                "staged_files": staged
            }
            try:
                return await self._dispatch_ws_command(session, action, ws_params, timeout=max(timeout, 60.0))
            finally:
                for item in staged:
                    STAGED_FILES.pop(item["token"], None)

        # 2) CSP-bypassing file-backed script execution
        if action == "execute_script":
            script = (ext_params.get("script") or "").strip()
            trivial = ("document.title", "window.location.href", "location.href", "document.readyState")
            if script and script not in trivial:
                os.makedirs(auth.TMP_EVAL_DIR, exist_ok=True)
                as_stmt = self._looks_like_statements(script)
                for attempt, mode_stmt in enumerate((as_stmt, not as_stmt)):
                    eval_id = uuid.uuid4().hex[:12]
                    fname = f"eval_{eval_id}.js"
                    fpath = os.path.join(auth.TMP_EVAL_DIR, fname)
                    result_attr = f"data-__agent_eval_{eval_id}"
                    started_attr = f"data-__agent_eval_started_{eval_id}"
                    wrapper = self._build_eval_wrapper_js(script, result_attr, started_attr, mode_stmt)
                    with open(fpath, "w", encoding="utf-8") as f:
                        f.write(wrapper)
                    try:
                        ws_params = {
                            **ext_params,
                            "script_file": f"tmp_eval/{fname}",
                            "result_attr": result_attr,
                            "started_attr": started_attr,
                            "timeout_ms": int(timeout * 1000)
                        }
                        return await self._dispatch_ws_command(session, action, ws_params, timeout=timeout + 2.0)
                    except Exception as e:
                        # Retry alternate mode ONLY on top-level SyntaxError (never on execution timeout!)
                        if attempt == 0 and "__EVAL_SYNTAX_ERROR__" in str(e):
                            continue
                        raise
                    finally:
                        try:
                            os.remove(fpath)
                        except OSError:
                            pass

        return await self._dispatch_ws_command(session, action, ext_params, timeout=timeout)

    async def send_command(self, action: str, params: Optional[dict] = None, timeout: float = 30.0) -> Any:
        params = dict(params or {})

        # Check if local extensions are connected directly to this server instance
        if self.is_connected:
            # Multi-browser management meta actions
            if action == "list_browsers":
                return self.list_browsers_info()

            if action in ("select_browser", "switch_browser"):
                target = params.get("browser_id") or params.get("target")
                sess = self.resolve_browser(target)
                self.active_browser_id = sess.browser_id
                return sess.to_dict(self.active_browser_id)

            browser_ref = params.get("browser_id")

            # Aggregate tabs across all connected browsers unless browser_id or all_browsers=False is specified
            if action == "list_tabs" and not browser_ref and params.get("all_browsers", True):
                sessions = list(self.browsers.values())

                async def _fetch_tabs(sess: BrowserSession):
                    try:
                        tabs = await self._dispatch_ws_command(sess, "list_tabs", {}, timeout=timeout)
                        b_info = sess.to_dict(self.active_browser_id)
                        out = []
                        for t in (tabs or []):
                            t_copy = dict(t)
                            t_copy["browser_id"] = sess.browser_id
                            t_copy["browser_index"] = sess.index
                            t_copy["browser_label"] = b_info["label"]
                            t_copy["browser_name"] = b_info["browser_name"]
                            t_copy["is_active_browser"] = (sess.browser_id == self.active_browser_id)
                            out.append(t_copy)
                        return out
                    except Exception as e:
                        logger.warning(f"获取浏览器 [{sess.browser_id}] 标签失败: {e}")
                        return []

                results = await asyncio.gather(*[_fetch_tabs(s) for s in sessions])
                merged = []
                for chunk in results:
                    merged.extend(chunk)
                return merged

            tab_id = params.get("tab_id")
            if not browser_ref and tab_id is not None and len(self.browsers) > 1:
                try:
                    tid = int(tab_id)
                    if tid not in self.tab_browser_map:
                        await self._refresh_tab_map()
                except (TypeError, ValueError):
                    pass

            session = self.resolve_browser(browser_ref, tab_id=tab_id)
            res = await self._execute_on_session(session, action, params, timeout)

            if action == "list_tabs" and isinstance(res, list):
                b_info = session.to_dict(self.active_browser_id)
                annotated = []
                for t in res:
                    t_copy = dict(t)
                    t_copy["browser_id"] = session.browser_id
                    t_copy["browser_index"] = session.index
                    t_copy["browser_label"] = b_info["label"]
                    t_copy["browser_name"] = b_info["browser_name"]
                    t_copy["is_active_browser"] = (session.browser_id == self.active_browser_id)
                    annotated.append(t_copy)
                return annotated

            return res

        # If extension not directly connected to this instance, check if an existing bridge server is running on the port
        if not self.is_server_instance and is_port_in_use(self.port):
            try:
                effective_timeout = max(timeout, 60.0) if action == "upload_file" else timeout
                resp = await asyncio.to_thread(
                    requests.post,
                    f"http://127.0.0.1:{self.port}/api/action",
                    json={"action": action, "params": params, "timeout": effective_timeout},
                    headers={"Authorization": f"Bearer {auth.BRIDGE_TOKEN}"},
                    timeout=effective_timeout + 5.0
                )
                data = resp.json()
                if data.get("success"):
                    return data.get("data")
                raise RuntimeError(data.get("error", "未知错误"))
            except Exception as e:
                raise RuntimeError(f"转发指令到已运行的中继服务失败: {e}")

        raise RuntimeError("没有任何浏览器插件连接！请先在 Chrome/Edge/Brave 中加载插件并在扩展面板确认状态为'已连接'。")

    def handle_incoming_message(self, text: str):
        try:
            msg = json.loads(text)
            msg_type = msg.get("type")
            if msg_type == "register":
                return
            if msg_type in ("ping", "pong"):
                return

            cmd_id = msg.get("id")
            if cmd_id and cmd_id in self.pending_requests:
                _, future = self.pending_requests.pop(cmd_id)
                if not future.done():
                    if msg.get("success"):
                        future.set_result(msg.get("data"))
                    else:
                        err = msg.get("error", "指令执行失败")
                        future.set_exception(RuntimeError(err))
        except Exception as e:
            logger.error(f"处理插件返回消息失败: {e}")


bridge = BridgeManager(auth.DEFAULT_PORT)


def is_port_in_use(port: int, host: str = auth.DEFAULT_HOST) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.5)
        return s.connect_ex((host, port)) == 0


