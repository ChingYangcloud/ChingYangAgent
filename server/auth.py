# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 ChingYangcloud & ChingYangAgent Contributors
"""
Authentication, Host/Origin/CORS protection, HMAC-SHA256 helpers, and safe path guards.
"""

import hashlib
import hmac
import logging
import os
import secrets
from typing import Dict, Optional, Set

from starlette.responses import JSONResponse

logger = logging.getLogger("chingyang-agent")

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 18800
BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EXTENSION_DIR = os.path.join(BASE_DIR, "extension")
TMP_EVAL_DIR = os.path.join(EXTENSION_DIR, "tmp_eval")
TOKEN_FILE = os.path.join(BASE_DIR, ".bridge_token")

SERVER_SCRIPT_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "server.py").replace("\\", "/")
DEFAULT_UPLOAD_DIR = os.path.realpath(os.path.join(BASE_DIR, "uploads"))
DEFAULT_SHOTS_DIR = os.path.realpath(os.path.join(BASE_DIR, "shots"))

ALLOW_ANY_PATH = os.environ.get("CHINGYANG_AGENT_ALLOW_ANY_PATH", "").strip().lower() in ("1", "true", "yes")
IS_PUBLIC_BIND = False


def set_runtime_flags(allow_any_path: Optional[bool] = None, is_public_bind: Optional[bool] = None):
    global ALLOW_ANY_PATH, IS_PUBLIC_BIND
    if allow_any_path is not None:
        ALLOW_ANY_PATH = bool(allow_any_path)
    if is_public_bind is not None:
        IS_PUBLIC_BIND = bool(is_public_bind)


def _is_within_dirs(target_real: str, allowed_dirs: list) -> bool:
    for d in allowed_dirs:
        if not d:
            continue
        base = os.path.realpath(os.path.expanduser(d))
        try:
            if os.path.commonpath([target_real, base]) == base:
                return True
        except ValueError:
            continue
    return False


def assert_upload_path_allowed(abs_path: str) -> str:
    real_p = os.path.realpath(abs_path)
    if ALLOW_ANY_PATH:
        return real_p
    env_dirs = [x.strip() for x in os.environ.get("CHINGYANG_AGENT_UPLOAD_DIRS", "").split(",") if x.strip()]
    allowed = env_dirs if env_dirs else [DEFAULT_UPLOAD_DIR]
    os.makedirs(DEFAULT_UPLOAD_DIR, exist_ok=True)
    if not _is_within_dirs(real_p, allowed):
        raise PermissionError(
            f"出于安全策略，upload_file 默认仅允许读取白名单目录内文件 ({', '.join(allowed)})；"
            f"如需放开任意路径请配置 CHINGYANG_AGENT_UPLOAD_DIRS 或启动时加 --allow-any-path"
        )
    return real_p


def assert_screenshot_path_allowed(save_path: str) -> str:
    abs_p = os.path.abspath(os.path.expanduser(save_path))
    # Resolve symlinks on the full path (including the final target file if it is a symlink)
    real_p = os.path.realpath(abs_p)
    if ALLOW_ANY_PATH:
        return real_p
    env_dir = os.environ.get("CHINGYANG_AGENT_SCREENSHOT_DIR", "").strip()
    allowed = [env_dir] if env_dir else [DEFAULT_SHOTS_DIR]
    os.makedirs(DEFAULT_SHOTS_DIR, exist_ok=True)
    if not _is_within_dirs(real_p, allowed):
        raise PermissionError(
            f"出于安全策略，screenshot save_path 默认仅允许写入白名单目录 ({', '.join(allowed)})；"
            f"如需放开请配置 CHINGYANG_AGENT_SCREENSHOT_DIR 或启动时加 --allow-any-path"
        )
    return real_p


def load_or_create_bridge_token() -> str:
    env_tok = (os.environ.get("CHINGYANG_AGENT_TOKEN") or os.environ.get("CHROME_AGENT_BRIDGE_TOKEN", "")).strip()
    if env_tok:
        return env_tok
    if os.path.isfile(TOKEN_FILE):
        try:
            with open(TOKEN_FILE, "r", encoding="utf-8") as f:
                tok = f.read().strip()
                if tok:
                    return tok
        except Exception:
            pass
    tok = secrets.token_urlsafe(32)
    try:
        with open(TOKEN_FILE, "w", encoding="utf-8") as f:
            f.write(tok)
        try:
            os.chmod(TOKEN_FILE, 0o600)
        except Exception:
            pass
    except Exception as e:
        logger.warning(f"写入令牌文件失败: {e}")
    return tok


BRIDGE_TOKEN = load_or_create_bridge_token()


def compute_hmac_hex(secret: str, message: str) -> str:
    return hmac.new(secret.encode("utf-8"), message.encode("utf-8"), hashlib.sha256).hexdigest()


def _extract_host_name(host_header: Optional[str]) -> str:
    if not host_header:
        return ""
    h = host_header.strip().lower()
    if h.startswith("["):
        end = h.find("]")
        return h[1:end] if end != -1 else h
    return h.split(":", 1)[0]


def _get_extra_allowed_hosts() -> Set[str]:
    if not IS_PUBLIC_BIND:
        return set()
    raw = os.environ.get("CHINGYANG_AGENT_ALLOWED_HOSTS", "")
    return {_extract_host_name(x) for x in raw.split(",") if x.strip()}


def _get_extra_allowed_origins() -> Set[str]:
    if not IS_PUBLIC_BIND:
        return set()
    raw = os.environ.get("CHINGYANG_AGENT_ALLOWED_ORIGINS", "")
    return {x.strip().rstrip("/").lower() for x in raw.split(",") if x.strip()}


def is_allowed_host(host_header: Optional[str]) -> bool:
    if not host_header or not host_header.strip():
        return False
    host = _extract_host_name(host_header)
    if host in ("127.0.0.1", "localhost", "::1"):
        return True
    if IS_PUBLIC_BIND:
        return host in _get_extra_allowed_hosts()
    return False


def is_allowed_origin(origin: Optional[str], port: int) -> bool:
    if not origin:
        return True
    o = origin.strip().rstrip("/").lower()
    if o.startswith("chrome-extension://") or o.startswith("extension://"):
        return True
    allowed_origins = {
        f"http://127.0.0.1:{port}",
        f"http://localhost:{port}",
        f"http://[::1]:{port}",
        f"https://127.0.0.1:{port}",
        f"https://localhost:{port}",
    }
    if o in allowed_origins:
        return True
    if IS_PUBLIC_BIND:
        if o in _get_extra_allowed_origins():
            return True
        for h in _get_extra_allowed_hosts():
            if o in (f"http://{h}:{port}", f"https://{h}:{port}", f"http://{h}", f"https://{h}"):
                return True
    return False


def get_cors_headers(request, port: int) -> Dict[str, str]:
    origin = request.headers.get("origin")
    headers = {
        "Vary": "Origin",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Bridge-Token",
    }
    if origin and is_allowed_origin(origin, port):
        headers["Access-Control-Allow-Origin"] = origin
    return headers


def extract_http_token(request) -> str:
    auth_hdr = request.headers.get("authorization", "")
    if auth_hdr.lower().startswith("bearer "):
        return auth_hdr[7:].strip()
    x_tok = request.headers.get("x-bridge-token", "").strip()
    if x_tok:
        return x_tok
    return ""


def check_http_security(request, port: int, require_auth: bool = True) -> Optional[JSONResponse]:
    headers = get_cors_headers(request, port)
    if not is_allowed_host(request.headers.get("host")):
        return JSONResponse({"success": False, "error": "Forbidden Host header"}, status_code=403, headers=headers)
    origin = request.headers.get("origin")
    if origin and not is_allowed_origin(origin, port):
        return JSONResponse({"success": False, "error": "Forbidden cross-origin request"}, status_code=403, headers=headers)
    if require_auth:
        tok = extract_http_token(request)
        if not tok or not secrets.compare_digest(tok, BRIDGE_TOKEN):
            return JSONResponse(
                {"success": False, "error": "Unauthorized: Invalid or missing Bearer token"},
                status_code=401,
                headers=headers,
            )
    return None
