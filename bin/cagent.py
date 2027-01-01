#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 ChingYangcloud & ChingYangAgent Contributors
# -*- coding: utf-8 -*-
"""
cagent - Command-line interface for ChingYangAgent
Allows humans, scripts, and AI agents to take over and control Chrome from anywhere.
"""

import sys
import os
import time
import json
import base64
import argparse
import re
import signal
import subprocess
from urllib.parse import urlparse
import requests

DEFAULT_BRIDGE_URL = os.environ.get("CHINGYANG_AGENT_URL") or os.environ.get("CHROME_AGENT_BRIDGE_URL", "http://127.0.0.1:18800")
BRIDGE_DIR = os.environ.get("CHINGYANG_AGENT_DIR") or os.environ.get("CHROME_AGENT_BRIDGE_DIR", os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SERVER_SCRIPT = os.path.join(BRIDGE_DIR, "server", "server.py")
TOKEN_FILE = os.path.join(BRIDGE_DIR, ".bridge_token")


def get_bridge_url():
    return os.environ.get("CHINGYANG_AGENT_URL") or os.environ.get("CHROME_AGENT_BRIDGE_URL", DEFAULT_BRIDGE_URL)


def get_bridge_token():
    env_tok = (os.environ.get("CHINGYANG_AGENT_TOKEN") or os.environ.get("CHROME_AGENT_BRIDGE_TOKEN", "")).strip()
    if env_tok:
        return env_tok
    if os.path.isfile(TOKEN_FILE):
        try:
            with open(TOKEN_FILE, "r", encoding="utf-8") as f:
                tok = f.read().strip()
            if tok:
                return tok
        except OSError:
            pass
    return ""


def get_auth_headers():
    tok = get_bridge_token()
    return {"Authorization": f"Bearer {tok}"} if tok else {}


def is_server_running(timeout=1.0):
    try:
        r = requests.get(f"{get_bridge_url()}/api/status", headers=get_auth_headers(), timeout=timeout)
        return r.status_code == 200, r.json()
    except Exception:
        return False, {}


def _parse_local_target():
    parsed = urlparse(get_bridge_url())
    host = (parsed.hostname or "").lower()
    is_local = host in ("127.0.0.1", "localhost", "::1")
    port = parsed.port or (443 if parsed.scheme == "https" else 80 if parsed.scheme == "http" and not is_local else 18800)
    return is_local, host or "127.0.0.1", port


def ensure_server_running():
    running, data = is_server_running(0.8)
    if running:
        return True
    is_local, _, port = _parse_local_target()
    if not is_local:
        print(f"[-] 远程中继不可达 ({get_bridge_url()})，已跳过本地自动拉起。")
        return False
    print(f"[*] 本地中继服务未运行，正在端口 {port} 启动后台中继服务...")
    if os.path.exists(SERVER_SCRIPT):
        subprocess.Popen(
            [sys.executable, SERVER_SCRIPT, "--port", str(port)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
        )
        for _ in range(10):
            time.sleep(0.4)
            running, data = is_server_running(0.8)
            if running:
                print(f"[+] 中继服务启动成功 (端口: {data.get('port', port)})")
                return True
    print(f"[-] 启动中继服务超时，请手动运行: python {os.path.join(BRIDGE_DIR, 'server', 'server.py')} --port {port}")
    return False


TARGET_BROWSER = None


def send_action(action: str, params: dict = None, timeout: float = 30.0):
    url = f"{get_bridge_url()}/api/action"
    req_params = dict(params or {})
    if TARGET_BROWSER and not req_params.get("browser_id"):
        req_params["browser_id"] = TARGET_BROWSER
    payload = {"action": action, "params": req_params, "timeout": timeout}
    try:
        resp = requests.post(url, json=payload, headers=get_auth_headers(), timeout=timeout + 2)
        return resp.json()
    except requests.exceptions.ConnectionError:
        return {"success": False, "error": f"无法连接到中继服务 ({url})。请执行 'cagent server start' 启动。"}
    except Exception as e:
        return {"success": False, "error": str(e)}


# === Commands ===

def cmd_status(args):
    running, data = is_server_running()
    if not running:
        print(f"[-] 中继服务未运行 (目标地址: {get_bridge_url()})")
        print("    提示: 执行 'cagent server start' 启动服务。")
        return 1

    print("=" * 60)
    print(f"  ChingYangAgent 状态")
    print("=" * 60)
    print(f"  服务端口:     {data.get('port')}")
    connected = data.get("connected")
    browsers = data.get("browsers") or []
    print(f"  在线浏览器数: {len(browsers) if connected else 0} ({'🟢 已连接' if connected else '🔴 未连接'})")
    if connected:
        if browsers:
            print("\n  已连接浏览器列表:")
            for b in browsers:
                mark = "★ [默认]" if b.get("active") else "       "
                print(f"    {mark} #{b.get('index')} {b.get('label')} ({b.get('browser_name')}, id={b.get('browser_id')}, 在线 {b.get('uptime_sec')}s)")
        else:
            client = data.get("client_info", {})
            print(f"  客户端信息:   {client.get('client', 'extension')} v{client.get('version', '')}")
            print(f"  已连接时长:   {int(time.time() - data.get('connected_at', time.time()))} 秒")
    else:
        print("  提示: 请在 Chrome/Edge/Brave 中加载插件或点击插件图标确认连接。")

    # List active tab if connected
    if connected:
        res = send_action("get_active_tab")
        if res.get("success"):
            tab = res.get("data", {})
            target_desc = f"目标浏览器 {TARGET_BROWSER}" if TARGET_BROWSER else "默认浏览器"
            print(f"\n  当前活跃标签页 ({target_desc}):")
            print(f"    标题: {tab.get('title')}")
            print(f"    地址: {tab.get('url')}")
            print(f"    ID:   {tab.get('id')}")
    print("=" * 60)
    return 0


def cmd_browsers(args):
    ensure_server_running()
    res = send_action("list_browsers")
    if not res.get("success"):
        print(f"[-] 获取浏览器列表失败: {res.get('error')}")
        return 1
    browsers = res.get("data", [])
    if not browsers:
        print("[-] 当前没有任何浏览器插件连接。")
        return 0
    print(f"[+] 当前在线 {len(browsers)} 个浏览器实例:")
    for b in browsers:
        mark = " [* 默认]" if b.get("active") else ""
        print(f"  #{b.get('index')} {b.get('label')}{mark}")
        print(f"       品牌: {b.get('browser_name')} | ID: {b.get('browser_id')} | 版本: {b.get('version')} | 在线: {b.get('uptime_sec')}s")
    return 0


def cmd_browser(args):
    ensure_server_running()
    sub = args.browser_action
    if sub == "list":
        return cmd_browsers(args)
    if sub == "use":
        res = send_action("select_browser", {"browser_id": args.target})
        if res.get("success"):
            b = res.get("data", {})
            print(f"[+] 已将默认控制浏览器切换为: #{b.get('index')} {b.get('label')} ({b.get('browser_id')})")
            return 0
        print(f"[-] 切换浏览器失败: {res.get('error')}")
        return 1
    if sub == "label":
        res = send_action("set_label", {"label": args.name, "browser_id": getattr(args, "browser", None)})
        if res.get("success"):
            print(f"[+] 浏览器别名已更新: {res.get('data')}")
            return 0
        print(f"[-] 设置别名失败: {res.get('error')}")
        return 1
    return 1


def cmd_tabs(args):
    ensure_server_running()
    res = send_action("list_tabs", {"all_browsers": not getattr(args, "current_only", False)})
    if not res.get("success"):
        print(f"[-] 获取标签页失败: {res.get('error')}")
        return 1

    tabs = res.get("data", [])
    print(f"[+] 当前已打开 {len(tabs)} 个页面标签:")
    for idx, t in enumerate(tabs, 1):
        active_mark = " [*]" if t.get("active") else ""
        b_tag = ""
        if t.get("browser_label") or t.get("browser_id"):
            b_tag = f" <#{t.get('browser_index', '?')} {t.get('browser_label', t.get('browser_id'))}>"
        print(f"  {idx:2d}.{active_mark}{b_tag} [{t.get('title')}]")
        print(f"       URL: {t.get('url')} (id: {t.get('id')})")
    return 0


def cmd_open(args):
    ensure_server_running()
    url = args.url
    if not re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:", url):
        url = "https://" + url

    print(f"[*] 正在打开网页: {url}")
    res = send_action("open_tab", {
        "url": url,
        "active": not args.background,
        "keepalive": getattr(args, "keepalive", False),
    })
    if res.get("success"):
        data = res.get("data", {})
        print(f"[+] 成功创建标签页 (ID: {data.get('id')})")
        return 0
    print(f"[-] 打开失败: {res.get('error')}")
    return 1


def cmd_nav(args):
    ensure_server_running()
    url = args.url
    if not re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:", url):
        url = "https://" + url

    print(f"[*] 正在导航至: {url}")
    res = send_action("navigate", {
        "url": url,
        "tab_id": args.tab_id,
        "wait_load": not args.no_wait,
        "keepalive": getattr(args, "keepalive", False),
    })
    if res.get("success"):
        data = res.get("data", {})
        print(f"[+] 导航完成: [{data.get('title')}] - {data.get('url')}")
        return 0
    print(f"[-] 导航失败: {res.get('error')}")
    return 1


def cmd_close(args):
    ensure_server_running()
    res = send_action("close_tab", {"tab_id": args.tab_id})
    if res.get("success"):
        print(f"[+] 成功关闭标签页 (ID: {res.get('data', {}).get('closedTabId')})")
        return 0
    print(f"[-] 关闭失败: {res.get('error')}")
    return 1


def cmd_switch(args):
    ensure_server_running()
    res = send_action("switch_tab", {
        "tab_id": args.tab_id,
        "focus_window": getattr(args, "focus_window", False)
    })
    if res.get("success"):
        tab = res.get("data", {})
        print(f"[+] 已切换至标签: [{tab.get('title')}] (ID: {tab.get('id')})")
        return 0
    print(f"[-] 切换失败: {res.get('error')}")
    return 1


def cmd_click(args):
    ensure_server_running()
    params = {"tab_id": args.tab_id}
    if args.target.startswith("//"):
        params["xpath"] = args.target
        print(f"[*] 正在点击 XPath: {args.target}")
    elif "," in args.target and all(p.strip().isdigit() for p in args.target.split(",")):
        x, y = [int(p.strip()) for p in args.target.split(",")]
        params["x"] = x
        params["y"] = y
        print(f"[*] 正在点击坐标: ({x}, {y})")
    else:
        params["selector"] = args.target
        print(f"[*] 正在点击选择器: {args.target}")

    res = send_action("click", params)
    if res.get("success"):
        print(f"[+] 点击成功: {res.get('data')}")
        return 0
    print(f"[-] 点击失败: {res.get('error')}")
    return 1


def cmd_type(args):
    ensure_server_running()
    print(f"[*] 正在向 [{args.selector}] 输入文字: {args.text}")
    res = send_action("type", {
        "selector": args.selector,
        "text": args.text,
        "clear": not args.no_clear,
        "tab_id": args.tab_id
    })
    if res.get("success"):
        print(f"[+] 输入成功: {res.get('data')}")
        return 0
    print(f"[-] 输入失败: {res.get('error')}")
    return 1


def cmd_text(args):
    ensure_server_running()
    res = send_action("get_content", {
        "selector": args.selector,
        "maxLength": args.max_len,
        "tab_id": args.tab_id
    })
    if res.get("success"):
        data = res.get("data", {})
        print(f"--- 页面标题: {data.get('title')} ---")
        print(f"--- 页面地址: {data.get('url')} ---")
        print(data.get("text", "").strip())
        return 0
    print(f"[-] 提取文本失败: {res.get('error')}")
    return 1


def cmd_screenshot(args):
    ensure_server_running()
    output_path = args.output or f"screenshot_{int(time.time())}.png"
    print(f"[*] 正在截取屏幕并保存至: {output_path}")

    res = send_action("screenshot", {
        "tab_id": args.tab_id,
        "allow_switch": getattr(args, "allow_switch", False),
    })
    if not res.get("success"):
        print(f"[-] 截图失败: {res.get('error')}")
        return 1

    durl = res.get("data", {}).get("dataUrl", "")
    if not durl.startswith("data:image/"):
        print("[-] 截图数据格式异常")
        return 1

    b64 = durl.split(",", 1)[1]
    abs_path = os.path.abspath(output_path)
    os.makedirs(os.path.dirname(abs_path) or ".", exist_ok=True)
    with open(abs_path, "wb") as f:
        f.write(base64.b64decode(b64))

    print(f"[+] 截图已保存: {abs_path}")
    print(f"    来源页面: [{res.get('data', {}).get('title')}] - {res.get('data', {}).get('url')}")
    return 0


def cmd_eval(args):
    ensure_server_running()
    res = send_action("execute_script", {
        "script": args.script,
        "tab_id": args.tab_id
    })
    if res.get("success"):
        val = res.get("data")
        if isinstance(val, (dict, list)):
            print(json.dumps(val, ensure_ascii=False, indent=2))
        else:
            print(val)
        return 0
    print(f"[-] 执行 JavaScript 失败: {res.get('error')}")
    return 1


def cmd_scroll(args):
    ensure_server_running()
    res = send_action("scroll", {
        "deltaY": args.delta_y,
        "deltaX": args.delta_x,
        "selector": args.selector,
        "tab_id": args.tab_id
    })
    if res.get("success"):
        print(f"[+] 滚动成功: {res.get('data')}")
        return 0
    print(f"[-] 滚动失败: {res.get('error')}")
    return 1


def cmd_upload(args):
    ensure_server_running()
    abs_paths = [os.path.abspath(os.path.expanduser(p)) for p in args.files]
    for p in abs_paths:
        if not os.path.isfile(p):
            print(f"[-] 本地文件不存在: {p}")
            return 1

    print(f"[*] 正在静默注入 {len(abs_paths)} 个本地文件: {abs_paths}")
    res = send_action("upload_file", {
        "file_paths": abs_paths,
        "selector": args.selector,
        "xpath": args.xpath,
        "drop": args.drop,
        "tab_id": args.tab_id
    }, timeout=120.0)
    if res.get("success"):
        print(f"[+] 文件注入成功: {json.dumps(res.get('data'), ensure_ascii=False)}")
        return 0
    print(f"[-] 文件注入失败: {res.get('error')}")
    return 1


def cmd_html(args):
    ensure_server_running()
    res = send_action("get_html", {
        "selector": args.selector,
        "outer": not args.inner,
        "maxLength": args.max_len,
        "tab_id": args.tab_id
    })
    if res.get("success"):
        data = res.get("data", {})
        print(f"--- 页面标题: {data.get('title')} ---")
        print(f"--- 页面地址: {data.get('url')} ---")
        print(data.get("html", ""))
        return 0
    print(f"[-] 提取 HTML 失败: {res.get('error')}")
    return 1


def cmd_query(args):
    ensure_server_running()
    res = send_action("query_elements", {
        "selector": args.selector,
        "limit": args.limit,
        "include_hidden": not args.visible_only,
        "tab_id": args.tab_id
    })
    if res.get("success"):
        print(json.dumps(res.get("data", []), ensure_ascii=False, indent=2))
        return 0
    print(f"[-] 查询元素失败: {res.get('error')}")
    return 1


def cmd_lock(args):
    ensure_server_running()
    locked = not args.unlock
    res = send_action("lock_tab", {"tab_id": args.tab_id, "locked": locked})
    if res.get("success"):
        print(f"[+] 标签页防休眠状态已更新: {json.dumps(res.get('data'), ensure_ascii=False)}")
        return 0
    print(f"[-] 设置标签页锁定失败: {res.get('error')}")
    return 1


def cmd_keepvisible(args):
    ensure_server_running()
    if args.clear:
        res = send_action("set_visibility_whitelist", {"domains": []})
    elif args.domains:
        res = send_action("set_visibility_whitelist", {"domains": args.domains})
    else:
        res = send_action("get_visibility_whitelist")
    if res.get("success"):
        print(json.dumps(res.get("data"), ensure_ascii=False, indent=2))
        return 0
    print(f"[-] 后台防检测白名单操作失败: {res.get('error')}")
    return 1


def cmd_wait(args):
    ensure_server_running()
    params = {
        "state": args.state,
        "timeoutMs": args.timeout,
        "tab_id": args.tab_id,
    }
    if args.text:
        params["text"] = args.target
    elif args.target.startswith("//"):
        params["xpath"] = args.target
    else:
        params["selector"] = args.target

    res = send_action("wait_for", params, timeout=max(args.timeout / 1000.0 + 5.0, 15.0))
    if res.get("success"):
        print(json.dumps(res.get("data"), ensure_ascii=False, indent=2))
        return 0
    print(f"[-] 条件等待失败: {res.get('error')}")
    return 1


def cmd_server(args):
    action = args.server_action
    if action == "token":
        tok = get_bridge_token()
        if tok:
            print(tok)
            return 0
        print(f"[-] 未找到令牌文件 ({TOKEN_FILE})，启动一次服务端将自动生成。")
        return 1
    if action == "status":
        running, data = is_server_running()
        if running:
            print(f"[+] 中继服务正在运行 (端口: {data.get('port')}, 插件状态: {'🟢 已连接' if data.get('connected') else '🔴 未连接'})")
        else:
            print("[-] 中继服务未运行。")
    elif action == "start":
        ensure_server_running()
    elif action == "stop":
        is_local, _, port = _parse_local_target()
        if not is_local:
            print(f"[-] 目标为远程地址 ({get_bridge_url()})，无法在本地停止远程进程。")
            return
        print(f"[*] 正在查找并停止运行在 {port} 端口的本地中继服务...")
        pids = set()
        try:
            if os.name == "nt":
                out = subprocess.check_output(f"netstat -ano | findstr :{port} | findstr LISTENING", shell=True).decode(errors="ignore")
                for line in out.strip().splitlines():
                    parts = line.strip().split()
                    if parts and parts[-1].isdigit():
                        pids.add(int(parts[-1]))
                for pid in pids:
                    subprocess.run(["taskkill", "/F", "/PID", str(pid)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                    print(f"[+] 已停止中继服务进程 (PID: {pid})")
            else:
                out = ""
                for cmd in (["lsof", "-ti", f"tcp:{port}", "-sTCP:LISTEN"], ["fuser", f"{port}/tcp"]):
                    try:
                        out = subprocess.check_output(cmd, stderr=subprocess.DEVNULL).decode(errors="ignore")
                        if out.strip():
                            break
                    except Exception:
                        continue
                for tok in out.replace("/", " ").split():
                    if tok.isdigit():
                        pids.add(int(tok))
                for pid in pids:
                    try:
                        os.kill(pid, signal.SIGTERM)
                        print(f"[+] 已向中继服务进程发送停止信号 (PID: {pid})")
                    except OSError:
                        pass
        except Exception:
            pass
        if not pids:
            print("[+] 未发现运行中的本地中继服务。")
    elif action == "restart":
        cmd_server(argparse.Namespace(server_action="stop"))
        time.sleep(1)
        cmd_server(argparse.Namespace(server_action="start"))


def cmd_mcp(args):
    if not os.path.exists(SERVER_SCRIPT):
        print(f"[-] 未找到 server.py: {SERVER_SCRIPT}", file=sys.stderr)
        sys.exit(1)
    os.execv(sys.executable, [sys.executable, SERVER_SCRIPT, "--stdio"])


def main():
    global TARGET_BROWSER
    browser_parent = argparse.ArgumentParser(add_help=False)
    browser_parent.add_argument("-B", "--browser", dest="browser", default=argparse.SUPPRESS, help="指定目标浏览器（编号/ID/别名/品牌）")

    parser = argparse.ArgumentParser(
        prog="cagent",
        description="cagent - 智能体全局多浏览器接管控制命令行工具",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""示例:
  cagent browsers                       # 列出所有已连接的浏览器实例
  cagent browser use Edge               # 切换默认控制的目标浏览器
  cagent browser label 主力Chrome       # 为当前默认浏览器设置别名
  cagent -B 2 tabs                      # 仅列出第 2 个浏览器的标签页
  cagent status                         # 查看服务与多浏览器连接状态
  cagent tabs                           # 汇总列出所有浏览器的打开标签页
  cagent open https://github.com        # 在默认浏览器中打开网页
  cagent nav https://bing.com           # 导航当前标签页
  cagent click "#search-button"         # 点击页面元素
  cagent type "input[name='q']" "测试"   # 在输入框输入文字
  cagent text                           # 提取当前网页正文文本
  cagent screenshot my_screen.png       # 截取网页屏幕截图
  cagent eval "document.title"          # 执行自定义 JavaScript 表达式
  cagent upload ./file.zip              # 静默注入本地文件到上传控件
  cagent server start                   # 启动后台中继服务
  cagent mcp                            # 以标准 MCP stdio 模式启动
"""
    )
    parser.add_argument("-B", "--browser", dest="browser", default=None, help="指定目标浏览器（编号/ID/别名/品牌）")
    subparsers = parser.add_subparsers(dest="subcommand", help="子命令")

    # browsers (shortcut list)
    p_browsers = subparsers.add_parser("browsers", help="列出所有已连接的浏览器实例")
    p_browsers.set_defaults(func=cmd_browsers)

    # browser (sub-actions: list, use, label)
    p_browser = subparsers.add_parser("browser", help="管理默认目标浏览器与别名")
    b_sub = p_browser.add_subparsers(dest="browser_action", required=True)
    b_list = b_sub.add_parser("list", help="列出所有已连接的浏览器")
    b_list.set_defaults(func=cmd_browser)
    b_use = b_sub.add_parser("use", help="切换默认控制的目标浏览器")
    b_use.add_argument("target", help="目标浏览器编号/ID/别名/品牌")
    b_use.set_defaults(func=cmd_browser)
    b_label = b_sub.add_parser("label", parents=[browser_parent], help="设置浏览器别名")
    b_label.add_argument("name", help="别名（如 '主力Chrome'）")
    b_label.set_defaults(func=cmd_browser)

    # status
    p_status = subparsers.add_parser("status", parents=[browser_parent], help="查看中继服务与浏览器插件连接状态")
    p_status.set_defaults(func=cmd_status)

    # tabs
    p_tabs = subparsers.add_parser("tabs", aliases=["list"], parents=[browser_parent], help="列出所有打开的标签页")
    p_tabs.add_argument("--current-only", action="store_true", help="仅列出当前默认浏览器的标签页")
    p_tabs.set_defaults(func=cmd_tabs)

    # open
    p_open = subparsers.add_parser("open", parents=[browser_parent], help="在浏览器中新建标签页打开网址")
    p_open.add_argument("url", help="目标网址")
    p_open.add_argument("-b", "--background", action="store_true", help="在后台打开，不主动切换聚焦")
    p_open.add_argument("--keepalive", action="store_true", help="锁定标签页防止 Chrome 自动休眠卸载")
    p_open.set_defaults(func=cmd_open)

    # nav
    p_nav = subparsers.add_parser("nav", parents=[browser_parent], help="导航标签页至指定网址")
    p_nav.add_argument("url", help="目标网址")
    p_nav.add_argument("--tab-id", type=int, help="指定标签页 ID（默认当前激活标签）")
    p_nav.add_argument("--no-wait", action="store_true", help="不等待页面完全加载")
    p_nav.add_argument("--keepalive", action="store_true", help="锁定标签页防止 Chrome 自动休眠卸载")
    p_nav.set_defaults(func=cmd_nav)

    # close
    p_close = subparsers.add_parser("close", parents=[browser_parent], help="关闭标签页")
    p_close.add_argument("tab_id", type=int, nargs="?", help="要关闭的标签页 ID（默认当前激活标签）")
    p_close.set_defaults(func=cmd_close)

    # switch
    p_switch = subparsers.add_parser("switch", parents=[browser_parent], help="切换激活指定标签页")
    p_switch.add_argument("tab_id", type=int, help="目标标签页 ID")
    p_switch.add_argument("-f", "--focus-window", action="store_true", help="强制将系统窗口弹至前台（默认保持静默）")
    p_switch.set_defaults(func=cmd_switch)

    # click
    p_click = subparsers.add_parser("click", parents=[browser_parent], help="点击网页元素或像素坐标")
    p_click.add_argument("target", help="CSS 选择器、XPath 表达式，或 'x,y' 坐标")
    p_click.add_argument("--tab-id", type=int, help="目标标签页 ID")
    p_click.set_defaults(func=cmd_click)

    # type
    p_type = subparsers.add_parser("type", parents=[browser_parent], help="在网页输入框中输入文本")
    p_type.add_argument("selector", help="输入框 CSS 选择器")
    p_type.add_argument("text", help="要输入的文本内容")
    p_type.add_argument("--no-clear", action="store_true", help="不清除原内容，直接追加")
    p_type.add_argument("--tab-id", type=int, help="目标标签页 ID")
    p_type.set_defaults(func=cmd_type)

    # text
    p_text = subparsers.add_parser("text", parents=[browser_parent], help="提取页面正文或元素清洗文本")
    p_text.add_argument("selector", nargs="?", help="可选目标元素选择器（默认提取整个 body）")
    p_text.add_argument("--max-len", type=int, default=50000, help="最大返回字符数（默认 50000）")
    p_text.add_argument("--tab-id", type=int, help="目标标签页 ID")
    p_text.set_defaults(func=cmd_text)

    # screenshot
    p_ss = subparsers.add_parser("screenshot", aliases=["snap"], parents=[browser_parent], help="截取页面屏幕并保存为图片")
    p_ss.add_argument("output", nargs="?", help="图片保存路径（默认 screenshot_时间戳.png）")
    p_ss.add_argument("--allow-switch", action="store_true", help="目标标签页在后台时允许切换激活后再截图")
    p_ss.add_argument("--tab-id", type=int, help="目标标签页 ID")
    p_ss.set_defaults(func=cmd_screenshot)

    # eval
    p_eval = subparsers.add_parser("eval", parents=[browser_parent], help="在页面中执行任意 JavaScript 代码")
    p_eval.add_argument("script", help="要执行的 JavaScript 表达式或脚本")
    p_eval.add_argument("--tab-id", type=int, help="目标标签页 ID")
    p_eval.set_defaults(func=cmd_eval)

    # scroll
    p_scroll = subparsers.add_parser("scroll", parents=[browser_parent], help="平滑滚动网页页面")
    p_scroll.add_argument("delta_y", type=int, nargs="?", default=400, help="垂直滚动像素值（默认 400）")
    p_scroll.add_argument("--delta-x", type=int, default=0, help="水平滚动像素值")
    p_scroll.add_argument("--selector", help="滚动直达目标元素")
    p_scroll.add_argument("--tab-id", type=int, help="目标标签页 ID")
    p_scroll.set_defaults(func=cmd_scroll)

    # upload
    p_upload = subparsers.add_parser("upload", parents=[browser_parent], help="静默向页面文件选择器或拖拽区注入本地文件")
    p_upload.add_argument("files", nargs="+", help="一个或多个本地文件路径")
    p_upload.add_argument("-s", "--selector", help="目标 input[type='file'] 或上传容器选择器（默认自动查找）")
    p_upload.add_argument("--xpath", help="可选 XPath 选择器")
    p_upload.add_argument("--drop", action="store_true", help="强制使用 DragEvent drop 方式触发上传")
    p_upload.add_argument("--tab-id", type=int, help="目标标签页 ID")
    p_upload.set_defaults(func=cmd_upload)

    # html
    p_html = subparsers.add_parser("html", parents=[browser_parent], help="获取页面或指定元素的 HTML（绕过 CSP）")
    p_html.add_argument("selector", nargs="?", help="可选目标元素选择器（默认整个 documentElement）")
    p_html.add_argument("--inner", action="store_true", help="提取 innerHTML（默认 outerHTML）")
    p_html.add_argument("--max-len", type=int, default=50000, help="最大返回字符数（默认 50000）")
    p_html.add_argument("--tab-id", type=int, help="目标标签页 ID")
    p_html.set_defaults(func=cmd_html)

    # query
    p_query = subparsers.add_parser("query", parents=[browser_parent], help="查询页面可交互/上传控件元素及其选择器提示")
    p_query.add_argument("selector", nargs="?", default="button, a, input, textarea, select, file-attachment", help="CSS 选择器")
    p_query.add_argument("--limit", type=int, default=60, help="最大返回数量")
    p_query.add_argument("--visible-only", action="store_true", help="仅返回可见元素")
    p_query.add_argument("--tab-id", type=int, help="目标标签页 ID")
    p_query.set_defaults(func=cmd_query)

    # lock
    p_lock = subparsers.add_parser("lock", parents=[browser_parent], help="锁定/解锁挂机标签页防休眠卸载")
    p_lock.add_argument("--unlock", action="store_true", help="解除防休眠锁定")
    p_lock.add_argument("--tab-id", type=int, help="目标标签页 ID")
    p_lock.set_defaults(func=cmd_lock)

    # keepvisible
    p_kv = subparsers.add_parser("keepvisible", parents=[browser_parent], help="查看或配置后台防检测域名白名单")
    p_kv.add_argument("domains", nargs="*", help="域名列表（留空查看当前白名单）")
    p_kv.add_argument("--clear", action="store_true", help="清空后台防检测白名单")
    p_kv.set_defaults(func=cmd_keepvisible)

    # wait
    p_wait = subparsers.add_parser("wait", parents=[browser_parent], help="基于 MutationObserver 条件等待元素或文本")
    p_wait.add_argument("target", help="CSS 选择器、XPath 表达式，或配合 --text 的文本片段")
    p_wait.add_argument("--text", action="store_true", help="按文本片段等待")
    p_wait.add_argument("--state", choices=["visible", "attached", "hidden", "detached"], default="visible", help="等待目标状态")
    p_wait.add_argument("--timeout", type=int, default=10000, help="超时毫秒数（默认 10000）")
    p_wait.add_argument("--tab-id", type=int, help="目标标签页 ID")
    p_wait.set_defaults(func=cmd_wait)

    # server
    p_server = subparsers.add_parser("server", help="管理本地中继服务进程")
    p_server.add_argument("server_action", choices=["start", "stop", "restart", "status", "token"], help="操作")
    p_server.set_defaults(func=cmd_server)

    # mcp
    p_mcp = subparsers.add_parser("mcp", help="以标准 MCP (Model Context Protocol) 模式运行")
    p_mcp.set_defaults(func=cmd_mcp)

    args = parser.parse_args()
    TARGET_BROWSER = getattr(args, "browser", None)
    if not args.subcommand:
        parser.print_help()
        sys.exit(0)

    exit_code = args.func(args)
    sys.exit(exit_code or 0)


if __name__ == "__main__":
    main()
