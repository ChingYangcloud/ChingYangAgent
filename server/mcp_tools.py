# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 ChingYangcloud & ChingYangAgent Contributors
"""
MCP 2.x tool definitions (40 tools including multi-browser, keepalive, userscripts, and DevTools aliases).
"""

import base64
import json
import os
from typing import List, Optional

from mcp.server.mcpserver import MCPServer

import auth
from bridge import bridge


# === MCP Server Definition ===

mcp = MCPServer("chingyang-agent")


@mcp.tool()
async def browser_list_browsers() -> str:
    """列出当前所有已接入的浏览器实例/账号配置（包括 browser_id、编号 index、品牌 browser_name、别名 label、是否默认激活 active）。"""
    res = await bridge.send_command("list_browsers")
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_select_browser(browser_id: str) -> str:
    """切换当前默认控制的目标浏览器实例。
    Args:
        browser_id: 目标浏览器标识（支持 browser_id、数字编号如 '1'/'2'、别名 label 或品牌名如 'Edge'/'Chrome'）
    """
    res = await bridge.send_command("select_browser", {"browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_set_label(label: str, browser_id: Optional[str] = None) -> str:
    """为指定（或当前默认）浏览器设置自定义别名（持久化保存在扩展存储中，便于多浏览器区分）。
    Args:
        label: 新的浏览器别名（如 '主力Chrome'、'Edge工作号'）
        browser_id: 目标浏览器标识（不填则修改当前默认浏览器）
    """
    res = await bridge.send_command("set_label", {"label": label, "browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_list_tabs(browser_id: Optional[str] = None, all_browsers: bool = True) -> str:
    """列出已连接浏览器中打开的标签页（默认汇总所有已连接浏览器，也可通过 browser_id 指定某个浏览器）。
    Args:
        browser_id: 可选目标浏览器标识（不填且 all_browsers=True 时列出全部浏览器的标签页）
        all_browsers: 未指定 browser_id 时是否汇总所有在线浏览器（默认为 True）
    """
    res = await bridge.send_command("list_tabs", {"browser_id": browser_id, "all_browsers": all_browsers})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_get_active_tab(browser_id: Optional[str] = None) -> str:
    """获取当前处于激活状态的标签页信息（标题、URL、tabId 等）。
    Args:
        browser_id: 可选目标浏览器标识（不填则使用当前默认浏览器）
    """
    res = await bridge.send_command("get_active_tab", {"browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_open_tab(url: str = "about:blank", active: bool = False, keepalive: bool = False, browser_id: Optional[str] = None) -> str:
    """在指定（或默认）浏览器中打开一个新标签页。
    Args:
        url: 目标网址
        active: 是否立即切换至前台（默认为 False，在后台静默打开，不抢占当前窗口焦点）
        keepalive: 是否锁定防止 Chrome 自动休眠回收内存（autoDiscardable=False，适合 7x24 挂机）
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("open_tab", {"url": url, "active": active, "keepalive": keepalive, "browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_lock_tab(tab_id: Optional[int] = None, locked: bool = True, browser_id: Optional[str] = None) -> str:
    """锁定/解锁标签页，防止 Chrome 内存节省程序自动休眠卸载挂机页面（autoDiscardable）。
    Args:
        tab_id: 目标标签页 ID（不填默认当前激活标签页）
        locked: True 锁定防休眠，False 允许浏览器自动休眠回收
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("lock_tab", {"tab_id": tab_id, "locked": locked, "browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_set_visibility_whitelist(domains: List[str], browser_id: Optional[str] = None) -> str:
    """按域名白名单启用后台防检测补丁（document_start 注入：始终可见 visible、屏蔽 visibilitychange/blur/pagehide）。
    Args:
        domains: 域名列表（如 ['example.com', 'app.site.com']；传空列表 [] 可清空规则）
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("set_visibility_whitelist", {"domains": domains, "browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_get_visibility_whitelist(browser_id: Optional[str] = None) -> str:
    """查看当前已配置的后台防检测域名白名单。
    Args:
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("get_visibility_whitelist", {"browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_run_userscript(
    code: str,
    tab_id: Optional[int] = None,
    world: str = "USER_SCRIPT",
    all_frames: bool = False,
    browser_id: Optional[str] = None
) -> str:
    """立即在指定标签页执行任意油猴脚本（兼容 ==UserScript== 元数据头与 GM_addStyle / GM_getValue / GM_setValue / GM_xmlhttpRequest / GM_openInTab / unsafeWindow）。
    基于 Chrome 原生 userScripts.execute + configureWorld({messaging: true})，彻底绕过页面 CSP 且不经由网页 window.postMessage，同时支持本地与远程中继。
    Args:
        code: 油猴脚本源码（支持标准 // ==UserScript== 头或纯 JS 代码，支持顶层 return / await）
        tab_id: 目标标签页 ID（不填默认操作当前激活标签页）
        world: 执行世界，'USER_SCRIPT'（默认，原生安全隔离且支持 GM_xmlhttpRequest/GM_openInTab）或 'MAIN'（直接访问页面变量）
        all_frames: 是否在所有 iframe 中执行（默认 False）
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("run_userscript", {
        "code": code,
        "tab_id": tab_id,
        "world": world,
        "all_frames": all_frames,
        "browser_id": browser_id
    })
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_install_userscript(
    code: str,
    id: Optional[str] = None,
    name: Optional[str] = None,
    matches: Optional[List[str]] = None,
    excludes: Optional[List[str]] = None,
    run_at: Optional[str] = None,
    world: str = "USER_SCRIPT",
    all_frames: bool = False,
    enabled: bool = True,
    run_now: bool = False,
    tab_id: Optional[int] = None,
    browser_id: Optional[str] = None
) -> str:
    """持久化安装/更新一个油猴脚本（自动解析 ==UserScript== 中的 @name/@match/@exclude/@run-at/@grant，页面刷新与浏览器重启后自动生效）。
    Args:
        code: 完整油猴脚本源码
        id: 可选唯一脚本 ID（不填则由 @name 自动生成；同 ID 重复安装即覆盖更新）
        name: 可选脚本名称（覆盖 @name）
        matches: 可选匹配规则列表（覆盖 @match，如 ['*://github.com/*', '<all_urls>']）
        excludes: 可选排除规则列表（覆盖 @exclude）
        run_at: 注入时机（'document_start' / 'document_end' / 'document_idle'）
        world: 执行世界（'MAIN' 或 'USER_SCRIPT'）
        all_frames: 是否注入到 iframe（默认 False）
        enabled: 是否立即启用（默认 True）
        run_now: 安装后是否立刻在当前/指定标签页执行一次（默认 False）
        tab_id: 当 run_now=True 时的目标标签页 ID
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("install_userscript", {
        "code": code,
        "id": id,
        "name": name,
        "matches": matches,
        "excludes": excludes,
        "run_at": run_at,
        "world": world,
        "all_frames": all_frames,
        "enabled": enabled,
        "run_now": run_now,
        "tab_id": tab_id,
        "browser_id": browser_id
    })
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_list_userscripts(include_code: bool = False, browser_id: Optional[str] = None) -> str:
    """列出已安装的所有持久化油猴脚本，并检查 Chrome userScripts API 是否已启用。
    Args:
        include_code: 是否返回完整源码（默认 False）
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("list_userscripts", {"include_code": include_code, "browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_toggle_userscript(id: str, enabled: Optional[bool] = None, browser_id: Optional[str] = None) -> str:
    """启用或禁用指定已安装的油猴脚本。
    Args:
        id: 脚本 ID
        enabled: True 启用，False 禁用（不填则自动切换）
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("toggle_userscript", {"id": id, "enabled": enabled, "browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_remove_userscript(id: Optional[str] = None, all: bool = False, browser_id: Optional[str] = None) -> str:
    """卸载并注销已安装的油猴脚本。
    Args:
        id: 要卸载的脚本 ID
        all: 设为 True 时清空所有已安装油猴脚本
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("remove_userscript", {"id": id, "all": all, "browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_switch_tab(tab_id: int, focus_window: bool = False, browser_id: Optional[str] = None) -> str:
    """切换指定的标签页（自动路由到该 tab_id 所属的浏览器）。
    Args:
        tab_id: 标签页 ID
        focus_window: 兼容保留参数（系统级弹窗已永久禁用）
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("switch_tab", {"tab_id": tab_id, "focus_window": focus_window, "browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_close_tab(tab_id: Optional[int] = None, browser_id: Optional[str] = None) -> str:
    """关闭指定的标签页（自动路由到 tab_id 所属浏览器）。如果不传 tab_id，则关闭目标浏览器当前激活标签页。
    Args:
        tab_id: 标签页 ID
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("close_tab", {"tab_id": tab_id, "browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_navigate(url: str, tab_id: Optional[int] = None, wait_load: bool = True, keepalive: bool = False, browser_id: Optional[str] = None) -> str:
    """控制标签页跳转导航到指定网址。
    Args:
        url: 目标网址
        tab_id: 目标标签页 ID（不填默认操作目标浏览器当前激活标签页）
        wait_load: 是否等待页面加载完成（默认为 True）
        keepalive: 是否同时锁定该标签页防止休眠（autoDiscardable=False）
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("navigate", {"url": url, "tab_id": tab_id, "wait_load": wait_load, "keepalive": keepalive, "browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_get_content(selector: Optional[str] = None, tab_id: Optional[int] = None, max_length: int = 50000, browser_id: Optional[str] = None) -> str:
    """提取网页的正文文本内容。自动过滤无用 script/style 标签。
    Args:
        selector: 可选的 CSS 选择器（如 'article', '#main'，不传则提取整页 body 文本）
        tab_id: 标签页 ID（不填默认当前激活标签页）
        max_length: 最大文本字符数（默认 50000）
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("get_content", {"selector": selector, "tab_id": tab_id, "maxLength": max_length, "browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_click(selector: Optional[str] = None, xpath: Optional[str] = None, x: Optional[int] = None, y: Optional[int] = None, tab_id: Optional[int] = None, browser_id: Optional[str] = None) -> str:
    """在页面上模拟点击元素或坐标点。支持 CSS 选择器、XPath 或像素坐标 (x, y)。
    带有平滑滚动到元素并呈现视觉光圈反馈。
    Args:
        selector: CSS 选择器（例如 'button.submit', '#login-btn'）
        xpath: XPath 路径表达式（例如 '//button[text()="确定"]'）
        x: 视口水平坐标像素值
        y: 视口垂直坐标像素值
        tab_id: 目标标签页 ID（不填默认当前激活标签页）
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("click", {"selector": selector, "xpath": xpath, "x": x, "y": y, "tab_id": tab_id, "browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_type(text: str, selector: Optional[str] = None, xpath: Optional[str] = None, clear: bool = True, tab_id: Optional[int] = None, browser_id: Optional[str] = None) -> str:
    """在输入框、文本域或可编辑区域输入文字。会自动触发现代前端框架的 input 和 change 事件。
    Args:
        text: 要输入的文本内容
        selector: CSS 选择器（例如 'input[type="search"]'）
        xpath: XPath 表达式
        clear: 是否在输入前清空原内容（默认为 True）
        tab_id: 目标标签页 ID（不填默认当前激活标签页）
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("type", {"text": text, "selector": selector, "xpath": xpath, "clear": clear, "tab_id": tab_id, "browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_scroll(delta_y: int = 400, delta_x: int = 0, selector: Optional[str] = None, tab_id: Optional[int] = None, browser_id: Optional[str] = None) -> str:
    """平滑滚动页面，或滚动直到指定元素可见。
    Args:
        delta_y: 垂直滚动距离（正数向下，负数向上，默认 400）
        delta_x: 水平滚动距离
        selector: 可选元素选择器，直接滚动至该元素居中
        tab_id: 标签页 ID
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("scroll", {"deltaY": delta_y, "deltaX": delta_x, "selector": selector, "tab_id": tab_id, "browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_screenshot(tab_id: Optional[int] = None, save_path: Optional[str] = None, format: str = "png", allow_switch: bool = False, browser_id: Optional[str] = None) -> str:
    """截取标签页视口截图。默认禁止自动切走当前正在浏览的激活标签页。
    Args:
        tab_id: 目标标签页 ID（不填默认当前激活标签页）
        save_path: 本地保存路径（如 '/path/to/screenshot.png'。若指定，则直接将 PNG 写入该文件）
        allow_switch: 目标标签页在后台时是否允许切换为该窗口激活标签（默认 False，防打断浏览）
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("screenshot", {"tab_id": tab_id, "format": format, "allow_switch": allow_switch, "browser_id": browser_id})
    data_url = res.get("dataUrl", "")
    if save_path and data_url.startswith("data:image/"):
        header, b64_str = data_url.split(",", 1)
        raw_bytes = base64.b64decode(b64_str)
        abs_path = auth.assert_screenshot_path_allowed(save_path)
        os.makedirs(os.path.dirname(abs_path), exist_ok=True)
        with open(abs_path, "wb") as f:
            f.write(raw_bytes)
        return json.dumps({
            "saved": True,
            "path": abs_path,
            "url": res.get("url"),
            "title": res.get("title")
        }, ensure_ascii=False, indent=2)

    return json.dumps({
        "url": res.get("url"),
        "title": res.get("title"),
        "dataUrl": data_url[:100] + "... [truncated]",
        "full_length": len(data_url)
    }, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_execute_script(script: str, tab_id: Optional[int] = None, browser_id: Optional[str] = None) -> str:
    """在页面主执行环境（MAIN world）中执行一段任意 JavaScript 代码，并获取返回值。
    Args:
        script: 要执行的 JavaScript 表达式或代码片段（例如 'document.title' 或 '(() => window.location.href)()'）
        tab_id: 目标标签页 ID
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("execute_script", {"script": script, "tab_id": tab_id, "browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_query_elements(
    selector: str = "button, a, input, textarea, select, file-attachment",
    limit: int = 60,
    include_hidden: bool = True,
    tab_id: Optional[int] = None,
    browser_id: Optional[str] = None,
) -> str:
    """查询并分析页面上的可交互元素（按钮、链接、输入框、文件上传控件等），方便智能体定位元素。
    Args:
        selector: CSS 选择器组合（默认 'button, a, input, textarea, select, file-attachment'）
        limit: 最大返回元素数量（默认 60）
        include_hidden: 是否包含视觉隐藏元素如 <input type="file">（默认 True）
        tab_id: 目标标签页 ID
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("query_elements", {
        "selector": selector,
        "limit": limit,
        "include_hidden": include_hidden,
        "tab_id": tab_id,
        "browser_id": browser_id,
    })
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_get_html(
    selector: Optional[str] = None,
    outer: bool = True,
    max_length: int = 50000,
    tab_id: Optional[int] = None,
    browser_id: Optional[str] = None,
) -> str:
    """获取网页或指定元素的原始 HTML 结构（绕过页面 CSP，无需执行脚本）。
    Args:
        selector: 可选 CSS 选择器（默认整页 documentElement）
        outer: True 返回 outerHTML，False 返回 innerHTML
        max_length: 最大返回字符数（默认 50000）
        tab_id: 目标标签页 ID
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("get_html", {
        "selector": selector,
        "outer": outer,
        "maxLength": max_length,
        "tab_id": tab_id,
        "browser_id": browser_id,
    })
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_upload_file(
    file_path: Optional[str] = None,
    file_paths: Optional[List[str]] = None,
    selector: Optional[str] = None,
    xpath: Optional[str] = None,
    tab_id: Optional[int] = None,
    drop: bool = False,
    browser_id: Optional[str] = None,
) -> str:
    """静默向网页的 <input type="file"> 或拖拽上传区（如 GitHub <file-attachment>）注入本地文件，不弹出系统文件选择框。
    支持大文件分块流式传输，且绕过页面 CSP 限制。
    Args:
        file_path: 单个本地文件绝对路径
        file_paths: 多个本地文件路径列表（与 file_path 二选一）
        selector: 目标上传控件或容器选择器（不填自动匹配页面第一个 input[type="file"] 或 file-attachment）
        xpath: 可选 XPath 定位表达式
        tab_id: 目标标签页 ID（不填默认当前激活标签页）
        drop: 是否使用 DragEvent drop 方式触发上传（默认 False，优先注入 input.files 并触发 change/input）
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("upload_file", {
        "file_path": file_path,
        "file_paths": file_paths,
        "selector": selector,
        "xpath": xpath,
        "tab_id": tab_id,
        "drop": drop,
        "browser_id": browser_id,
    }, timeout=120.0)
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def browser_wait_for(
    selector: Optional[str] = None,
    xpath: Optional[str] = None,
    text: Optional[str] = None,
    state: str = "visible",
    timeout_ms: int = 10000,
    tab_id: Optional[int] = None,
    browser_id: Optional[str] = None,
) -> str:
    """基于 MutationObserver 条件等待元素或文本出现/消失，避免外部盲等轮询。支持 Shadow DOM 与 iframe。
    Args:
        selector: 等待的 CSS 选择器
        xpath: 等待的 XPath 表达式
        text: 等待页面包含（或消失）的文本片段
        state: 目标状态（'visible' | 'attached' | 'hidden' | 'detached'，默认 'visible'）
        timeout_ms: 超时时间毫秒（默认 10000）
        tab_id: 目标标签页 ID
        browser_id: 可选目标浏览器标识
    """
    timeout_s = max(timeout_ms / 1000.0 + 5.0, 15.0)
    res = await bridge.send_command("wait_for", {
        "selector": selector,
        "xpath": xpath,
        "text": text,
        "state": state,
        "timeoutMs": timeout_ms,
        "tab_id": tab_id,
        "browser_id": browser_id,
    }, timeout=timeout_s)
    return json.dumps(res, ensure_ascii=False, indent=2)


# Note: browser_cdp_send is intentionally removed to operate in 100% silent DOM/Scripting mode,
# preventing Chrome from displaying the intrusive "browser is being debugged" warning banner.


# === Chrome DevTools MCP Compatibility Aliases ===
# Directly replaces chrome-devtools-mcp so agents can call standard tools without Puppeteer or popup windows!

@mcp.tool()
async def list_pages(browser_id: Optional[str] = None) -> str:
    """获取浏览器中所有打开的标签页列表（兼容 chrome-devtools 接口，支持多浏览器汇总）。"""
    res = await bridge.send_command("list_tabs", {"browser_id": browser_id, "all_browsers": browser_id is None})
    pages = []
    for t in (res or []):
        pages.append({
            "id": t.get("id"),
            "url": t.get("url"),
            "title": t.get("title"),
            "active": t.get("active"),
            "browser_id": t.get("browser_id"),
            "browser_label": t.get("browser_label"),
        })
    return json.dumps(pages, ensure_ascii=False, indent=2)


@mcp.tool()
async def new_page(url: str = "about:blank", background: bool = True, timeout: Optional[int] = None, browser_id: Optional[str] = None) -> str:
    """在浏览器中静默打开一个新页面，绝不弹窗、不抢占操作系统焦点（兼容 chrome-devtools 接口）。
    Args:
        url: 目标网址
        background: 是否在后台静默打开（默认为 True，静默在后台，不跨桌面弹窗）
        timeout: 超时时间（毫秒）
        browser_id: 可选目标浏览器标识
    """
    cmd_timeout = (timeout / 1000.0) if timeout is not None else 30.0
    res = await bridge.send_command("open_tab", {"url": url, "active": not background, "browser_id": browser_id}, timeout=cmd_timeout)
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def navigate_page(url: str, pageId: Optional[int] = None, timeout: Optional[int] = None, type: Optional[str] = "url", browser_id: Optional[str] = None) -> str:
    """将指定页面导航到目标网址（兼容 chrome-devtools 接口）。
    Args:
        url: 目标网址
        pageId: 目标页面 ID
        timeout: 超时时间（毫秒）
        type: 导航类型（url, reload 等）
        browser_id: 可选目标浏览器标识
    """
    cmd_timeout = (timeout / 1000.0) if timeout is not None else 30.0
    if type == "reload":
        res = await bridge.send_command("reload_tab", {"tab_id": pageId, "browser_id": browser_id}, timeout=cmd_timeout)
    else:
        nav_params = {"url": url, "tab_id": pageId, "wait_load": True, "browser_id": browser_id}
        if timeout is not None:
            nav_params["timeout_ms"] = timeout
        res = await bridge.send_command("navigate", nav_params, timeout=cmd_timeout)
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def select_page(pageId: int, browser_id: Optional[str] = None) -> str:
    """切换至指定的标签页（兼容 chrome-devtools 接口，默认不抢占操作系统窗口焦点）。
    Args:
        pageId: 页面 ID
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("switch_tab", {"tab_id": pageId, "focus_window": False, "browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def close_page(pageId: Optional[int] = None, browser_id: Optional[str] = None) -> str:
    """关闭指定的页面（兼容 chrome-devtools 接口）。
    Args:
        pageId: 页面 ID
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("close_tab", {"tab_id": pageId, "browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def click(pageId: Optional[int] = None, uid: Optional[str] = None, selector: Optional[str] = None, x: Optional[int] = None, y: Optional[int] = None, browser_id: Optional[str] = None) -> str:
    """在页面上模拟点击元素（兼容 chrome-devtools 接口）。
    Args:
        pageId: 页面 ID
        uid: 元素标识符
        selector: CSS 选择器
        x: 水平坐标
        y: 垂直坐标
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("click", {"selector": selector or uid, "x": x, "y": y, "tab_id": pageId, "browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def type_text(text: str, pageId: Optional[int] = None, selector: Optional[str] = None, uid: Optional[str] = None, browser_id: Optional[str] = None) -> str:
    """在页面元素中输入文本（兼容 chrome-devtools 接口）。
    Args:
        text: 要输入的文本内容
        pageId: 页面 ID
        selector: CSS 选择器
        uid: 元素标识符
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("type", {"text": text, "selector": selector or uid, "tab_id": pageId, "clear": False, "browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def fill(selector: str, value: str, pageId: Optional[int] = None, browser_id: Optional[str] = None) -> str:
    """清空并填充输入框内容（兼容 chrome-devtools 接口）。
    Args:
        selector: CSS 选择器
        value: 填入的值
        pageId: 页面 ID
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("type", {"text": value, "selector": selector, "tab_id": pageId, "clear": True, "browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def take_screenshot(filePath: Optional[str] = None, pageId: Optional[int] = None, format: str = "png", allow_switch: bool = False, browser_id: Optional[str] = None) -> str:
    """截取页面屏幕截图（兼容 chrome-devtools 接口，默认禁止自动切走当前正在浏览的标签页）。
    Args:
        filePath: 截图保存的本地绝对路径（若提供，直接保存为文件）
        pageId: 页面 ID
        format: 图片格式（png, jpeg）
        allow_switch: 目标标签在后台时是否允许切换（默认 False）
        browser_id: 可选目标浏览器标识
    """
    return await browser_screenshot(tab_id=pageId, save_path=filePath, format=format, allow_switch=allow_switch, browser_id=browser_id)


@mcp.tool()
async def wait_for(
    selector: Optional[str] = None,
    text: Optional[str] = None,
    state: str = "visible",
    timeout: int = 10000,
    pageId: Optional[int] = None,
    browser_id: Optional[str] = None,
) -> str:
    """条件等待元素或文本就绪（兼容 chrome-devtools 接口，内部使用 MutationObserver）。
    Args:
        selector: CSS 选择器
        text: 等待出现的文本
        state: 'visible' | 'attached' | 'hidden' | 'detached'
        timeout: 超时毫秒数（默认 10000）
        pageId: 页面 ID
        browser_id: 可选目标浏览器标识
    """
    return await browser_wait_for(selector=selector, text=text, state=state, timeout_ms=timeout, tab_id=pageId, browser_id=browser_id)


@mcp.tool()
async def take_snapshot(pageId: Optional[int] = None, browser_id: Optional[str] = None) -> str:
    """获取页面的文本快照/正文结构（兼容 chrome-devtools 接口）。
    Args:
        pageId: 页面 ID
        browser_id: 可选目标浏览器标识
    """
    return await browser_get_content(tab_id=pageId, browser_id=browser_id)


@mcp.tool()
async def evaluate_script(script: str, pageId: Optional[int] = None, browser_id: Optional[str] = None) -> str:
    """在页面中执行 JavaScript 脚本代码（兼容 chrome-devtools 接口）。
    Args:
        script: JavaScript 脚本表达式
        pageId: 页面 ID
        browser_id: 可选目标浏览器标识
    """
    res = await bridge.send_command("execute_script", {"script": script, "tab_id": pageId, "browser_id": browser_id})
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
async def upload_file(
    filePath: str,
    pageId: Optional[int] = None,
    selector: Optional[str] = None,
    uid: Optional[str] = None,
    drop: bool = False,
    browser_id: Optional[str] = None,
) -> str:
    """静默上传本地文件到页面控件（兼容 chrome-devtools 接口，不弹出系统对话框）。
    Args:
        filePath: 本地文件绝对路径
        pageId: 页面 ID
        selector: 目标 input[type="file"] 或上传容器的 CSS 选择器
        uid: 兼容保留参数
        drop: 是否模拟 DragEvent drop 上传（默认 False）
        browser_id: 可选目标浏览器标识
    """
    return await browser_upload_file(file_path=filePath, selector=selector, tab_id=pageId, drop=drop, browser_id=browser_id)


