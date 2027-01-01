// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 ChingYangcloud & ChingYangAgent Contributors

/**
 * ChingYangAgent - Tab, Visibility Whitelist, Navigation, Eval, Upload & Content Script Actions
 */

import { DEFAULT_SERVER_URL, getAuthToken } from './auth.js';

const KEEP_VISIBLE_SCRIPT_ID = 'agent_keep_visible';

export function normalizeMatchPatterns(domains) {
  const patterns = new Set();
  for (const raw of (domains || [])) {
    const item = String(raw || '').trim();
    if (!item) continue;
    if (item.includes('://')) {
      patterns.add(item);
    } else {
      const host = item.replace(/^\.+/, '');
      patterns.add(`*://${host}/*`);
      if (!host.startsWith('*.')) {
        patterns.add(`*://*.${host}/*`);
      }
    }
  }
  return Array.from(patterns);
}

export async function syncVisibilityWhitelist(domains = null) {
  if (domains === null) {
    const stored = await chrome.storage.local.get('visibilityWhitelist');
    domains = Array.isArray(stored.visibilityWhitelist) ? stored.visibilityWhitelist : [];
  } else {
    domains = Array.from(new Set((domains || []).map(d => String(d || '').trim()).filter(Boolean)));
    await chrome.storage.local.set({ visibilityWhitelist: domains });
  }

  try {
    const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [KEEP_VISIBLE_SCRIPT_ID] });
    if (existing && existing.length > 0) {
      await chrome.scripting.unregisterContentScripts({ ids: [KEEP_VISIBLE_SCRIPT_ID] });
    }
  } catch (e) {}

  const matches = normalizeMatchPatterns(domains);
  if (matches.length > 0) {
    await chrome.scripting.registerContentScripts([{
      id: KEEP_VISIBLE_SCRIPT_ID,
      matches,
      js: ['keep_visible_main.js'],
      runAt: 'document_start',
      world: 'MAIN',
      allFrames: true
    }]);
  }
  return { domains, matches };
}

export async function resolveTabId(tabId) {
  if (tabId !== undefined && tabId !== null) {
    return Number(tabId);
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) {
    const allTabs = await chrome.tabs.query({});
    if (allTabs.length > 0) return allTabs[0].id;
    throw new Error('未找到可用标签页');
  }
  return tab.id;
}

export async function handleListTabs(params = {}) {
  const tabs = await chrome.tabs.query({});
  return tabs.map(t => ({
    id: t.id,
    windowId: t.windowId,
    index: t.index,
    title: t.title,
    url: t.url,
    active: t.active,
    status: t.status,
    pinned: t.pinned,
    autoDiscardable: t.autoDiscardable,
    favIconUrl: t.favIconUrl
  }));
}

export async function handleGetActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) throw new Error('当前没有处于激活状态的标签页');
  return {
    id: tab.id,
    windowId: tab.windowId,
    title: tab.title,
    url: tab.url,
    status: tab.status,
    autoDiscardable: tab.autoDiscardable
  };
}

export async function handleOpenTab({ url = 'about:blank', active = false, keepalive = false }) {
  const tab = await chrome.tabs.create({ url, active: Boolean(active) });
  if (keepalive && tab.id) {
    await chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
  }
  return { id: tab.id, url: tab.url, status: tab.status, keepalive: Boolean(keepalive) };
}

export async function handleSwitchTab({ tab_id }) {
  const id = Number(tab_id);
  const tab = await chrome.tabs.update(id, { active: true });
  // Never call chrome.windows.update({ focused: true }) so OS window focus / virtual desktops are never stolen
  return { id: tab.id, title: tab.title, url: tab.url, active: true };
}

export async function handleCloseTab({ tab_id }) {
  const id = await resolveTabId(tab_id);
  await chrome.tabs.remove(id);
  return { closedTabId: id };
}

export async function handleReloadTab({ tab_id }) {
  const id = await resolveTabId(tab_id);
  await chrome.tabs.reload(id);
  return { reloadedTabId: id };
}

export async function handleLockTab({ tab_id, locked = true }) {
  const id = await resolveTabId(tab_id);
  const tab = await chrome.tabs.update(id, { autoDiscardable: !locked });
  return {
    tabId: tab.id,
    title: tab.title,
    url: tab.url,
    locked: Boolean(locked),
    autoDiscardable: tab.autoDiscardable
  };
}

export async function handleNavigate({ tab_id, url, wait_load = true, keepalive = false, timeout_ms = 15000 }) {
  const id = await resolveTabId(tab_id);
  const updateProps = { url };
  if (keepalive) updateProps.autoDiscardable = false;
  await chrome.tabs.update(id, updateProps);

  if (wait_load) {
    await new Promise((resolve) => {
      let timeoutId = null;
      const listener = (updatedId, changeInfo) => {
        if (updatedId === id && changeInfo.status === 'complete') {
          chrome.tabs.onUpdated.removeListener(listener);
          clearTimeout(timeoutId);
          resolve();
        }
      };
      chrome.tabs.onUpdated.addListener(listener);
      timeoutId = setTimeout(() => {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }, timeout_ms);
    });
  }

  const updatedTab = await chrome.tabs.get(id);
  return {
    id: updatedTab.id,
    title: updatedTab.title,
    url: updatedTab.url,
    status: updatedTab.status,
    autoDiscardable: updatedTab.autoDiscardable
  };
}

export async function handleScreenshot({ tab_id, format = 'png', quality = 90, allow_switch = false }) {
  const id = await resolveTabId(tab_id);
  const targetTab = await chrome.tabs.get(id);

  if (!targetTab.active) {
    if (!allow_switch) {
      throw new Error('目标标签页当前处于后台未激活状态；为避免打断当前浏览，已禁止自动切走标签页。请改用 get_content/get_html 巡检，或显式传 allow_switch=true');
    }
    await chrome.tabs.update(id, { active: true });
    await new Promise(r => setTimeout(r, 120));
  }

  const dataUrl = await chrome.tabs.captureVisibleTab(targetTab.windowId, {
    format: format === 'jpeg' ? 'jpeg' : 'png',
    quality: format === 'jpeg' ? quality : undefined
  });

  return {
    tabId: id,
    url: targetTab.url,
    title: targetTab.title,
    dataUrl
  };
}

export async function handleExecuteScript({ tab_id, script, script_file, result_attr, started_attr, timeout_ms = 12000 }) {
  const id = await resolveTabId(tab_id);

  // Fast-path trivial expressions without file injection or eval
  if (!script_file) {
    if (script === 'document.title' || script === 'window.location.href' || script === 'location.href' || script === 'document.readyState') {
      const results = await chrome.scripting.executeScript({
        target: { tabId: id },
        world: 'MAIN',
        func: (code) => {
          if (code === 'document.title') return document.title;
          if (code === 'window.location.href' || code === 'location.href') return window.location.href;
          if (code === 'document.readyState') return document.readyState;
        },
        args: [script]
      });
      return results && results[0] ? results[0].result : null;
    }
  }

  // CSP-safe file-based injection in MAIN world (used by local server.py)
  if (script_file && result_attr) {
    await chrome.scripting.executeScript({
      target: { tabId: id },
      world: 'MAIN',
      files: [script_file]
    });

    // Distinguish top-level SyntaxError (IIFE never started) from slow async execution timeout
    if (started_attr) {
      const startProbe = await chrome.scripting.executeScript({
        target: { tabId: id },
        world: 'ISOLATED',
        func: (sAttr, rAttr) => {
          const started = document.documentElement.getAttribute(sAttr);
          if (started !== null) document.documentElement.removeAttribute(sAttr);
          const hasResult = document.documentElement.getAttribute(rAttr) !== null;
          return started !== null || hasResult;
        },
        args: [started_attr, result_attr]
      });
      const didStart = Boolean(startProbe && startProbe[0] && startProbe[0].result);
      if (!didStart) {
        throw new Error('__EVAL_SYNTAX_ERROR__: Wrapper script failed to parse/start');
      }
    }

    const deadline = Date.now() + timeout_ms;
    while (Date.now() < deadline) {
      const readRes = await chrome.scripting.executeScript({
        target: { tabId: id },
        world: 'ISOLATED',
        func: (attr) => {
          const val = document.documentElement.getAttribute(attr);
          if (val !== null) {
            document.documentElement.removeAttribute(attr);
            return val;
          }
          return null;
        },
        args: [result_attr]
      });

      const raw = readRes && readRes[0] ? readRes[0].result : null;
      if (raw !== null && raw !== undefined) {
        const parsed = JSON.parse(raw);
        if (parsed.ok) return parsed.value;
        throw new Error(parsed.error || 'Script execution error');
      }
      await new Promise(r => setTimeout(r, 25));
    }
    throw new Error('Script execution timed out');
  }

  // Remote-friendly fallback via chrome.userScripts.execute (async-safe, no duplicate retry on runtime errors)
  if (chrome.userScripts && typeof chrome.userScripts.execute === 'function') {
    const trimmed = String(script || '').trim();
    const looksLikeStatements = /(^|\n)\s*(const|let|var|if|for|while|switch|try|function|class|return|throw)\b|;/.test(trimmed);
    const wrapped = looksLikeStatements
      ? `(async () => {\n${trimmed}\n})()`
      : `(async () => { return (${trimmed}); })()`;

    const usRes = await chrome.userScripts.execute({
      target: { tabId: id },
      world: 'MAIN',
      js: [{ code: wrapped }]
    });
    const first = usRes && usRes[0];
    if (first && first.error) {
      const errStr = String(first.error);
      // Only retry as statement block if expression wrapper failed with a SyntaxError (never on runtime errors!)
      if (!looksLikeStatements && /SyntaxError/i.test(errStr)) {
        const usRes2 = await chrome.userScripts.execute({
          target: { tabId: id },
          world: 'MAIN',
          js: [{ code: `(async () => {\n${trimmed}\n})()` }]
        });
        const second = usRes2 && usRes2[0];
        if (second && second.error) throw new Error(String(second.error));
        return second ? second.result : null;
      }
      throw new Error(errStr);
    }
    return first ? first.result : null;
  }

  // Fallback for non-CSP pages
  const results = await chrome.scripting.executeScript({
    target: { tabId: id },
    world: 'MAIN',
    func: (code) => {
      try {
        const fn = new Function(`return (${code})`);
        return fn();
      } catch (err) {
        try {
          const res = window.eval ? window.eval(code) : undefined;
          if (res !== undefined) return res;
        } catch (e2) {}
        throw new Error((err && err.message ? err.message : String(err)) + ' (若直连远程中继且目标站点禁用 eval，请在扩展详情开启 userScripts 权限或通过本地 server.py 桥接)');
      }
    },
    args: [script]
  });

  if (results && results[0]) {
    return results[0].result;
  }
  return null;
}

async function getHttpBaseUrl() {
  const { serverUrl = DEFAULT_SERVER_URL } = await chrome.storage.local.get('serverUrl');
  return serverUrl
    .replace(/^ws:/i, 'http:')
    .replace(/^wss:/i, 'https:')
    .replace(/\/ws\/?$/i, '');
}

function uint8ArrayToBase64(bytes) {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function base64ToUint8Array(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

async function ensureAllFramesInjected(tabId) {
  const probe = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => Boolean(window.__agentBrowserBridgeInjected)
  });
  const missingFrames = (probe || []).filter(r => !r.result).map(r => r.frameId);
  if (missingFrames.length > 0) {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: missingFrames },
      files: ['content.js']
    });
    await new Promise(r => setTimeout(r, 80));
  }
  return (probe || []).map(r => r.frameId);
}

async function sendToSingleFrame(tabId, frameId, action, params) {
  try {
    const res = await chrome.tabs.sendMessage(tabId, { action, params }, { frameId });
    if (res && res.success) return res.result;
    if (res && res.error) throw new Error(res.error);
    return res;
  } catch (err) {
    const msg = String(err.message || err);
    if (msg.includes('Receiving end does not exist') || msg.includes('Could not establish connection')) {
      await chrome.scripting.executeScript({
        target: { tabId, frameIds: [frameId] },
        files: ['content.js']
      });
      await new Promise(r => setTimeout(r, 80));
      const res = await chrome.tabs.sendMessage(tabId, { action, params }, { frameId });
      if (res && res.success) return res.result;
      if (res && res.error) throw new Error(res.error);
      return res;
    }
    throw err;
  }
}

async function sendTabContentCommand(tabId, action, params = {}) {
  const frameIdOpt = params.frame_id !== undefined && params.frame_id !== null ? Number(params.frame_id) : null;
  if (frameIdOpt !== null) {
    return await sendToSingleFrame(tabId, frameIdOpt, action, params);
  }

  // Aggregate query_elements across all frames when all_frames !== false
  if (action === 'content_query_elements' && params.all_frames !== false) {
    const frameIds = await ensureAllFramesInjected(tabId);
    const merged = [];
    for (const fid of frameIds) {
      try {
        const items = await sendToSingleFrame(tabId, fid, action, params);
        if (Array.isArray(items)) {
          for (const it of items) {
            merged.push({ ...it, frameId: fid });
          }
        }
      } catch (e) {}
    }
    return merged.slice(0, params.limit || 60);
  }

  // Fast path: try main frame (frameId 0)
  try {
    return await sendToSingleFrame(tabId, 0, action, params);
  } catch (mainErr) {
    const multiFrameActions = new Set([
      'content_click',
      'content_type',
      'content_highlight',
      'content_wait_for',
      'content_get_html'
    ]);
    if (!multiFrameActions.has(action) || params.all_frames === false) {
      throw mainErr;
    }

    // Probe subframes automatically
    const frameIds = await ensureAllFramesInjected(tabId);
    const subFrames = frameIds.filter(fid => fid !== 0);
    for (const fid of subFrames) {
      try {
        const res = await sendToSingleFrame(tabId, fid, action, params);
        if (res && typeof res === 'object') {
          return { ...res, frameId: fid };
        }
        return res;
      } catch (subErr) {}
    }
    throw mainErr;
  }
}

async function resolveUploadFrame(tabId, selector, xpath) {
  const frameIds = await ensureAllFramesInjected(tabId);
  for (const fid of frameIds) {
    try {
      const check = await sendToSingleFrame(tabId, fid, 'content_probe_upload_target', { selector, xpath });
      if (check && check.found) return fid;
    } catch (e) {}
  }
  return 0;
}

export async function handleUploadFile({ tab_id, staged_files = [], inline_files = [], selector, xpath, drop = false, frame_id = null }, channelName = 'local') {
  const id = await resolveTabId(tab_id);
  const useInline = (!staged_files || staged_files.length === 0) && Array.isArray(inline_files) && inline_files.length > 0;
  if ((!staged_files || staged_files.length === 0) && !useInline) {
    throw new Error('未提供要上传的文件列表 (staged_files / inline_files)');
  }
  if (!useInline && channelName === 'remote') {
    throw new Error('远程中继模式下不支持本地 staged_files 拉取，请通过 inline_files (base64) 传递文件内容');
  }

  const targetFrameId = frame_id !== null && frame_id !== undefined
    ? Number(frame_id)
    : await resolveUploadFrame(id, selector, xpath);

  const fileList = useInline ? inline_files : staged_files;
  const baseUrl = useInline ? '' : await getHttpBaseUrl();
  const token = useInline ? '' : await getAuthToken('local');
  const uploadId = `up_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  await sendToSingleFrame(id, targetFrameId, 'content_upload_begin', {
    uploadId,
    files: fileList.map(f => ({
      filename: f.filename,
      mimeType: f.mimeType || 'application/octet-stream',
      size: f.size || 0
    }))
  });

  const CHUNK_BYTES = 1024 * 1024; // 1 MiB per IPC chunk
  for (let fileIndex = 0; fileIndex < fileList.length; fileIndex++) {
    const f = fileList[fileIndex];
    let bytes;
    if (useInline) {
      bytes = base64ToUint8Array(f.base64Data || f.data || '');
    } else {
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      const resp = await fetch(`${baseUrl}/api/staged_file/${encodeURIComponent(f.token)}`, { headers });
      if (!resp.ok) {
        throw new Error(`从本地中继拉取文件失败 (${resp.status}): ${f.filename}`);
      }
      bytes = new Uint8Array(await resp.arrayBuffer());
    }

    if (bytes.length === 0) {
      await sendToSingleFrame(id, targetFrameId, 'content_upload_chunk', {
        uploadId,
        fileIndex,
        chunkBase64: ''
      });
    } else {
      for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
        const slice = bytes.subarray(offset, Math.min(offset + CHUNK_BYTES, bytes.length));
        await sendToSingleFrame(id, targetFrameId, 'content_upload_chunk', {
          uploadId,
          fileIndex,
          chunkBase64: uint8ArrayToBase64(slice)
        });
      }
    }
  }

  return await sendToSingleFrame(id, targetFrameId, 'content_upload_commit', {
    uploadId,
    selector,
    xpath,
    drop
  });
}

// Inject content script if necessary, then forward action to content script
export async function handleContentScriptAction(action, params) {
  const id = await resolveTabId(params.tab_id);

  const contentActionMap = {
    click: 'content_click',
    type: 'content_type',
    scroll: 'content_scroll',
    get_content: 'content_get_text',
    get_html: 'content_get_html',
    highlight: 'content_highlight',
    query_elements: 'content_query_elements',
    wait_for: 'content_wait_for'
  };
  const cAction = contentActionMap[action] || action;

  return await sendTabContentCommand(id, cAction, params);
}
