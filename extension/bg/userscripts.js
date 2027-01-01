// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 ChingYangcloud & ChingYangAgent Contributors

/**
 * ChingYangAgent - Tampermonkey-compatible Userscript Engine & GM_* Bridge
 */

import { assertSafeExternalUrl } from './auth.js';
import { resolveTabId } from './actions.js';

const USERSCRIPTS_STORAGE_KEY = 'installedUserscripts';
const USERSCRIPT_VALUES_KEY = 'userscriptGmValues';

async function loadAllGmValues() {
  const stored = await chrome.storage.local.get(USERSCRIPT_VALUES_KEY);
  const all = stored[USERSCRIPT_VALUES_KEY];
  return (all && typeof all === 'object' && !Array.isArray(all)) ? all : {};
}

async function getScriptGmValues(scriptId) {
  const all = await loadAllGmValues();
  const bucket = all[scriptId];
  return (bucket && typeof bucket === 'object' && !Array.isArray(bucket)) ? bucket : {};
}

function isUserScriptsApiAvailable() {
  try {
    return Boolean(chrome.userScripts && typeof chrome.userScripts.register === 'function');
  } catch (e) {
    return false;
  }
}

async function ensureUserScriptWorldMessaging() {
  if (!isUserScriptsApiAvailable()) return;
  if (typeof chrome.userScripts.configureWorld === 'function') {
    try {
      await chrome.userScripts.configureWorld({ messaging: true });
    } catch (e) {
      console.warn('[ChingYangAgent] configureWorld({ messaging: true }) failed:', e);
    }
  }
}

function assertUserScriptsApi() {
  if (!isUserScriptsApiAvailable()) {
    throw new Error(
      'Chrome userScripts API 未开启！请打开 chrome://extensions -> 找到 ChingYangAgent -> 点击「详情」-> 打开「允许用户脚本 (Allow User Scripts)」开关后重试。'
    );
  }
}

function normalizeUserscriptMatch(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (s === '*' || s === '*://*/*' || s === '<all_urls>') return '<all_urls>';
  if (/^(https?|file|ftp|\*):\/\//i.test(s)) {
    const idx = s.indexOf('://');
    const rest = s.slice(idx + 3);
    if (!rest.includes('/')) return s + '/*';
    return s;
  }
  const host = s.replace(/^\.+/, '');
  return `*://${host}/*`;
}

function normalizeRunAt(raw) {
  const v = String(raw || 'document_idle').trim().toLowerCase().replace(/-/g, '_');
  if (v === 'document_start') return 'document_start';
  if (v === 'document_end' || v === 'document_body') return 'document_end';
  return 'document_idle';
}

export function parseUserscriptHeader(code) {
  const meta = {
    name: '',
    namespace: 'chingyang-agent',
    version: '1.0.0',
    description: '',
    matches: [],
    excludes: [],
    grants: [],
    runAt: 'document_idle'
  };
  const m = String(code || '').match(/\/\/\s*==UserScript==([\s\S]*?)\/\/\s*==\/UserScript==/i);
  if (!m) return meta;

  const lines = m[1].split(/\r?\n/);
  for (const line of lines) {
    const lm = line.match(/^\s*\/\/\s*@([\w-]+)\s*(.*)$/);
    if (!lm) continue;
    const key = lm[1].toLowerCase();
    const val = (lm[2] || '').trim();
    if (!val) continue;
    if (key === 'name') meta.name = val;
    else if (key === 'namespace') meta.namespace = val;
    else if (key === 'version') meta.version = val;
    else if (key === 'description') meta.description = val;
    else if (key === 'match' || key === 'include') {
      const norm = normalizeUserscriptMatch(val);
      if (norm) meta.matches.push(norm);
    } else if (key === 'exclude' || key === 'exclude-match') {
      const norm = normalizeUserscriptMatch(val);
      if (norm) meta.excludes.push(norm);
    } else if (key === 'grant') meta.grants.push(val);
    else if (key === 'run-at') meta.runAt = normalizeRunAt(val);
  }
  meta.matches = Array.from(new Set(meta.matches));
  meta.excludes = Array.from(new Set(meta.excludes));
  meta.grants = Array.from(new Set(meta.grants));
  return meta;
}

function buildUserscriptBundle(scriptId, code, meta = {}, returnResult = false, targetWorld = 'USER_SCRIPT', initialValues = {}) {
  const infoObj = {
    script: {
      id: scriptId,
      name: meta.name || scriptId,
      namespace: meta.namespace || 'chingyang-agent',
      version: meta.version || '1.0.0',
      description: meta.description || '',
      matches: meta.matches || [],
      grants: meta.grants || []
    },
    scriptHandler: 'ChingYangAgent',
    version: '1.0.0'
  };
  const gmPrelude = `
  const unsafeWindow = window;
  const GM_info = ${JSON.stringify(infoObj)};
  const __GM_SCRIPT_ID = ${JSON.stringify(scriptId)};
  const __GM_WORLD = ${JSON.stringify(targetWorld)};
  // Isolated per-script store hydrated from chrome.storage.local (never touches page localStorage)
  const __GM_CACHE = Object.assign(Object.create(null), ${JSON.stringify(initialValues || {})});
  function GM_addStyle(css) {
    const el = document.createElement('style');
    el.setAttribute('data-abb-userscript', ${JSON.stringify(scriptId)});
    el.textContent = String(css || '');
    (document.head || document.documentElement).appendChild(el);
    return el;
  }
  function GM_getValue(key, defaultValue) {
    const k = String(key);
    return Object.prototype.hasOwnProperty.call(__GM_CACHE, k) ? __GM_CACHE[k] : defaultValue;
  }
  function GM_setValue(key, value) {
    const k = String(key);
    __GM_CACHE[k] = value;
    __abbBridgeCall('gmSetValue', { scriptId: __GM_SCRIPT_ID, key: k, value }).catch(() => {});
  }
  function GM_deleteValue(key) {
    const k = String(key);
    delete __GM_CACHE[k];
    __abbBridgeCall('gmDeleteValue', { scriptId: __GM_SCRIPT_ID, key: k }).catch(() => {});
  }
  function GM_listValues() {
    return Object.keys(__GM_CACHE);
  }
  function __abbBridgeCall(method, payload) {
    return new Promise((resolve, reject) => {
      if (__GM_WORLD === 'MAIN' || typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
        reject(new Error('GM_' + method + ' 仅在默认 USER_SCRIPT 隔离世界可用（当前为 ' + __GM_WORLD + ' 世界，已禁止通过网页 window 桥接）；如需使用请将 world 设为 USER_SCRIPT'));
        return;
      }
      chrome.runtime.sendMessage({ action: 'gm_bridge_call', method, payload }, (resp) => {
        const err = chrome.runtime.lastError ? chrome.runtime.lastError.message : (resp && resp.error);
        if (!err && resp && resp.ok) resolve(resp.data);
        else reject(new Error(err || 'GM bridge call failed'));
      });
    });
  }
  function GM_xmlhttpRequest(details) {
    const d = details || {};
    const p = __abbBridgeCall('xmlhttpRequest', {
      method: (d.method || 'GET').toUpperCase(),
      url: d.url,
      headers: d.headers || {},
      data: d.data !== undefined ? String(d.data) : undefined,
      responseType: d.responseType || 'text',
      timeout: d.timeout || 25000
    }).then((res) => {
      if (typeof d.onreadystatechange === 'function') {
        try { d.onreadystatechange({ ...res, readyState: 4 }); } catch (e) {}
      }
      if (typeof d.onload === 'function') {
        try { d.onload(res); } catch (e) {}
      }
      return res;
    }).catch((err) => {
      if (typeof d.onerror === 'function') {
        try { d.onerror({ error: err && err.message ? err.message : String(err) }); } catch (e) {}
      }
      throw err;
    });
    return { abort: () => {}, then: p.then.bind(p), catch: p.catch.bind(p) };
  }
  function GM_openInTab(url, options) {
    const active = typeof options === 'boolean' ? !options : Boolean(options && options.active);
    return __abbBridgeCall('openInTab', { url, active });
  }
  function GM_setClipboard(text) {
    try { return navigator.clipboard.writeText(String(text || '')); } catch (e) {}
  }
  function GM_notification(textOrOpts, title) {
    const msg = typeof textOrOpts === 'string' ? textOrOpts : (textOrOpts && textOrOpts.text) || '';
    const t = typeof textOrOpts === 'string' ? (title || GM_info.script.name) : ((textOrOpts && textOrOpts.title) || GM_info.script.name);
    console.info('[GM_notification]', t, msg);
  }
  function GM_registerMenuCommand(name, fn) {
    window.__abbMenuCommands = window.__abbMenuCommands || {};
    window.__abbMenuCommands[name] = fn;
    return name;
  }
  const GM = {
    info: GM_info,
    addStyle: async (css) => GM_addStyle(css),
    getValue: async (k, d) => GM_getValue(k, d),
    setValue: async (k, v) => GM_setValue(k, v),
    deleteValue: async (k) => GM_deleteValue(k),
    listValues: async () => GM_listValues(),
    xmlHttpRequest: (details) => GM_xmlhttpRequest(details),
    openInTab: (url, opts) => GM_openInTab(url, opts),
    setClipboard: (text) => GM_setClipboard(text),
    notification: (a, b) => GM_notification(a, b),
    registerMenuCommand: (n, fn) => GM_registerMenuCommand(n, fn)
  };
`;

  if (returnResult) {
    return `(async () => {\n${gmPrelude}\n${code}\n})()`;
  }
  return `(() => {\n${gmPrelude}\n${code}\n})();`;
}

async function loadStoredUserscripts() {
  const stored = await chrome.storage.local.get(USERSCRIPTS_STORAGE_KEY);
  const map = stored[USERSCRIPTS_STORAGE_KEY];
  return (map && typeof map === 'object' && !Array.isArray(map)) ? map : {};
}

async function saveStoredUserscripts(map) {
  await chrome.storage.local.set({ [USERSCRIPTS_STORAGE_KEY]: map });
}

export async function syncInstalledUserscripts() {
  if (!isUserScriptsApiAvailable()) return { available: false, registered: 0 };
  await ensureUserScriptWorldMessaging();
  const map = await loadStoredUserscripts();
  const allGmValues = await loadAllGmValues();
  try {
    await chrome.userScripts.unregister();
  } catch (e) {}

  const toRegister = [];
  for (const item of Object.values(map)) {
    if (!item || !item.enabled) continue;
    const matches = (item.matches && item.matches.length > 0) ? item.matches : ['<all_urls>'];
    const targetWorld = item.world === 'MAIN' ? 'MAIN' : 'USER_SCRIPT';
    const initialVals = (allGmValues[item.id] && typeof allGmValues[item.id] === 'object') ? allGmValues[item.id] : {};
    const reg = {
      id: item.id,
      matches,
      js: [{ code: buildUserscriptBundle(item.id, item.code, item, false, targetWorld, initialVals) }],
      runAt: normalizeRunAt(item.runAt),
      world: targetWorld,
      allFrames: Boolean(item.allFrames)
    };
    if (item.excludes && item.excludes.length > 0) {
      reg.excludeMatches = item.excludes;
    }
    toRegister.push(reg);
  }

  if (toRegister.length > 0) {
    await chrome.userScripts.register(toRegister);
  }
  return { available: true, registered: toRegister.length };
}

export async function handleRunUserscript({ tab_id, code, world = 'USER_SCRIPT', all_frames = false }) {
  if (!code || !String(code).trim()) {
    throw new Error('缺少油猴脚本代码 (code)');
  }
  assertUserScriptsApi();
  if (typeof chrome.userScripts.execute !== 'function') {
    throw new Error('当前 Chrome 版本不支持 chrome.userScripts.execute（需 Chrome 135+）');
  }
  await ensureUserScriptWorldMessaging();
  const id = await resolveTabId(tab_id);

  const targetWorld = world === 'MAIN' ? 'MAIN' : 'USER_SCRIPT';
  const meta = parseUserscriptHeader(code);
  const scriptId = `oneshot_${Date.now().toString(36)}`;
  const initialVals = await getScriptGmValues(scriptId);
  const bundled = buildUserscriptBundle(scriptId, code, meta, true, targetWorld, initialVals);

  const results = await chrome.userScripts.execute({
    target: { tabId: id, allFrames: Boolean(all_frames) },
    world: targetWorld,
    js: [{ code: bundled }]
  });

  if (all_frames) {
    return {
      tabId: id,
      name: meta.name || scriptId,
      frames: (results || []).map(r => ({ frameId: r.frameId, result: r.result, error: r.error || null }))
    };
  }
  const first = results && results[0];
  if (first && first.error) {
    throw new Error(String(first.error));
  }
  return {
    tabId: id,
    name: meta.name || scriptId,
    result: first ? first.result : null
  };
}

export async function handleInstallUserscript({
  id,
  name,
  code,
  matches,
  excludes,
  run_at,
  world = 'USER_SCRIPT',
  all_frames = false,
  enabled = true,
  run_now = false,
  tab_id = null
}) {
  if (!code || !String(code).trim()) {
    throw new Error('缺少油猴脚本代码 (code)');
  }
  assertUserScriptsApi();

  const parsed = parseUserscriptHeader(code);
  const finalName = String(name || parsed.name || 'Unnamed Userscript').trim();
  const rawId = String(id || finalName)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48) || `us_${Date.now().toString(36)}`;
  const scriptId = rawId.startsWith('us_') ? rawId : `us_${rawId}`;

  const finalMatches = (Array.isArray(matches) && matches.length > 0)
    ? matches.map(normalizeUserscriptMatch).filter(Boolean)
    : (parsed.matches.length > 0 ? parsed.matches : ['<all_urls>']);
  const finalExcludes = (Array.isArray(excludes) && excludes.length > 0)
    ? excludes.map(normalizeUserscriptMatch).filter(Boolean)
    : parsed.excludes;
  const finalRunAt = normalizeRunAt(run_at || parsed.runAt);

  const map = await loadStoredUserscripts();
  const entry = {
    id: scriptId,
    name: finalName,
    namespace: parsed.namespace,
    version: parsed.version,
    description: parsed.description,
    matches: finalMatches,
    excludes: finalExcludes,
    grants: parsed.grants,
    runAt: finalRunAt,
    world: world === 'MAIN' ? 'MAIN' : 'USER_SCRIPT',
    allFrames: Boolean(all_frames),
    enabled: Boolean(enabled),
    code: String(code),
    updatedAt: Date.now()
  };

  map[scriptId] = entry;
  await saveStoredUserscripts(map);
  const syncRes = await syncInstalledUserscripts();

  let runNowResult = null;
  if (run_now && entry.enabled && typeof chrome.userScripts.execute === 'function') {
    runNowResult = await handleRunUserscript({
      tab_id,
      code: entry.code,
      world: entry.world,
      all_frames: entry.allFrames
    });
  }

  return {
    installed: true,
    id: entry.id,
    name: entry.name,
    version: entry.version,
    matches: entry.matches,
    excludes: entry.excludes,
    runAt: entry.runAt,
    world: entry.world,
    enabled: entry.enabled,
    registeredCount: syncRes.registered,
    runNowResult
  };
}

export async function handleListUserscripts({ include_code = false } = {}) {
  const map = await loadStoredUserscripts();
  const scripts = Object.values(map).map(item => {
    const out = {
      id: item.id,
      name: item.name,
      version: item.version,
      description: item.description,
      matches: item.matches,
      excludes: item.excludes,
      runAt: item.runAt,
      world: item.world,
      allFrames: item.allFrames,
      enabled: item.enabled,
      updatedAt: item.updatedAt,
      codeLength: (item.code || '').length
    };
    if (include_code) out.code = item.code;
    return out;
  });
  return {
    userScriptsApiAvailable: isUserScriptsApiAvailable(),
    count: scripts.length,
    scripts
  };
}

export async function handleToggleUserscript({ id, enabled }) {
  if (!id) throw new Error('缺少油猴脚本 id');
  assertUserScriptsApi();
  const map = await loadStoredUserscripts();
  const entry = map[id] || map[`us_${id}`];
  if (!entry) throw new Error(`未找到已安装的油猴脚本: ${id}`);
  entry.enabled = enabled !== undefined ? Boolean(enabled) : !entry.enabled;
  entry.updatedAt = Date.now();
  await saveStoredUserscripts(map);
  const syncRes = await syncInstalledUserscripts();
  return { id: entry.id, name: entry.name, enabled: entry.enabled, registeredCount: syncRes.registered };
}

export async function handleRemoveUserscript({ id, all = false }) {
  const map = await loadStoredUserscripts();
  if (all) {
    await saveStoredUserscripts({});
    await syncInstalledUserscripts().catch(() => {});
    return { removedAll: true, remaining: 0 };
  }
  if (!id) throw new Error('缺少油猴脚本 id（或传 all=true 清空全部）');
  const key = map[id] ? id : (map[`us_${id}`] ? `us_${id}` : null);
  if (!key) throw new Error(`未找到已安装的油猴脚本: ${id}`);
  const removedName = map[key].name;
  delete map[key];
  await saveStoredUserscripts(map);
  const syncRes = await syncInstalledUserscripts().catch(() => ({ registered: 0 }));
  return { removed: true, id: key, name: removedName, registeredCount: syncRes.registered };
}

export async function handleGmBridgeCall(method, payload = {}) {
  if (method === 'xmlhttpRequest') {
    let currentUrl = assertSafeExternalUrl(payload.url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(Number(payload.timeout || 25000), 60000));
    try {
      let currentMethod = (payload.method || 'GET').toUpperCase();
      let currentHeaders = { ...(payload.headers || {}) };
      let currentBody = (payload.data !== undefined && currentMethod !== 'GET' && currentMethod !== 'HEAD')
        ? payload.data
        : undefined;
      let resp = null;
      const MAX_REDIRECTS = 5;

      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const fetchOpts = {
          method: currentMethod,
          headers: currentHeaders,
          credentials: 'omit',
          redirect: 'manual',
          signal: controller.signal
        };
        if (currentBody !== undefined) fetchOpts.body = currentBody;

        resp = await fetch(currentUrl, fetchOpts);
        if ([301, 302, 303, 307, 308].includes(resp.status)) {
          const loc = resp.headers.get('location');
          if (!loc) break;
          if (hop === MAX_REDIRECTS) {
            throw new Error('GM_xmlhttpRequest 重定向次数超过上限 (5)');
          }
          const prevOrigin = new URL(currentUrl).origin;
          const nextUrl = new URL(loc, currentUrl).href;
          currentUrl = assertSafeExternalUrl(nextUrl);
          // Strip sensitive credentials when redirecting across origins
          if (new URL(currentUrl).origin !== prevOrigin) {
            const stripped = {};
            for (const [hk, hv] of Object.entries(currentHeaders)) {
              const low = hk.toLowerCase();
              if (low === 'authorization' || low === 'cookie' || low === 'proxy-authorization') continue;
              stripped[hk] = hv;
            }
            currentHeaders = stripped;
          }
          if (resp.status === 303 || ((resp.status === 301 || resp.status === 302) && currentMethod === 'POST')) {
            currentMethod = 'GET';
            currentBody = undefined;
          }
          continue;
        }
        break;
      }

      const text = await resp.text();
      const hdrLines = [];
      resp.headers.forEach((v, k) => hdrLines.push(`${k}: ${v}`));
      let responseVal = text;
      if (payload.responseType === 'json') {
        try { responseVal = JSON.parse(text); } catch (e) { responseVal = null; }
      }
      return {
        status: resp.status,
        statusText: resp.statusText,
        finalUrl: currentUrl,
        responseHeaders: hdrLines.join('\r\n'),
        responseText: text,
        response: responseVal
      };
    } finally {
      clearTimeout(timer);
    }
  }
  if (method === 'gmSetValue') {
    const scriptId = String(payload.scriptId || '').trim();
    const key = String(payload.key || '');
    if (!scriptId || !key) throw new Error('Invalid GM_setValue arguments');
    const all = await loadAllGmValues();
    if (!all[scriptId] || typeof all[scriptId] !== 'object') all[scriptId] = {};
    all[scriptId][key] = payload.value;
    await chrome.storage.local.set({ [USERSCRIPT_VALUES_KEY]: all });
    return { ok: true };
  }
  if (method === 'gmDeleteValue') {
    const scriptId = String(payload.scriptId || '').trim();
    const key = String(payload.key || '');
    if (!scriptId || !key) throw new Error('Invalid GM_deleteValue arguments');
    const all = await loadAllGmValues();
    if (all[scriptId] && typeof all[scriptId] === 'object') {
      delete all[scriptId][key];
      await chrome.storage.local.set({ [USERSCRIPT_VALUES_KEY]: all });
    }
    return { ok: true };
  }
  if (method === 'openInTab') {
    const url = String(payload.url || '').trim();
    if (!/^https?:\/\//i.test(url)) throw new Error('GM_openInTab 仅支持 http/https URL');
    const tab = await chrome.tabs.create({ url, active: Boolean(payload.active) });
    return { tabId: tab.id, url: tab.url };
  }
  throw new Error(`Unsupported GM bridge method: ${method}`);
}

export function registerUserScriptMessageListener() {
  // Native Chrome MV3 USER_SCRIPT world messaging listener (zero page window exposure)
  if (chrome.runtime && chrome.runtime.onUserScriptMessage) {
    chrome.runtime.onUserScriptMessage.addListener((request, sender, sendResponse) => {
      if (!request || request.action !== 'gm_bridge_call') return false;
      (async () => {
        try {
          const data = await handleGmBridgeCall(request.method, request.payload || {});
          sendResponse({ ok: true, data });
        } catch (err) {
          sendResponse({ ok: false, error: err && err.message ? err.message : String(err) });
        }
      })();
      return true;
    });
  }
}
