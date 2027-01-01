// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 ChingYangcloud & ChingYangAgent Contributors

/**
 * ChingYangAgent - Dual-Channel WebSocket Relay, Mutual HMAC Handshake, Badge & Buffered Logs
 */

import {
  DEFAULT_SERVER_URL,
  DEFAULT_REMOTE_URL,
  getOrCreateBrowserIdentity,
  getAuthToken,
  generateRandomHex,
  computeHmacHex,
  timingSafeEqualStr
} from './auth.js';

const HEARTBEAT_INTERVAL_MS = 20000;
const RECONNECT_BACKOFF_MS = [3000, 6000, 15000, 30000];

let localServerScriptPath = '';
let manualDisconnect = false;
let commandHandler = null;

// In-memory ring buffer + throttled disk persistence for logs
let memoryLogs = null;
let logsLoaded = false;
let logFlushTimer = null;

function createChannelState(name, label) {
  return {
    name,
    label,
    ws: null,
    url: '',
    reconnectTimer: null,
    heartbeatTimer: null,
    isConnecting: false,
    reconnectAttempts: 0,
    authFailed: false,
    serverVerified: false,
    pendingClientNonce: ''
  };
}

export const channels = {
  local: createChannelState('local', '本地'),
  remote: createChannelState('remote', '远程')
};

export function getLocalServerScriptPath() {
  return localServerScriptPath;
}

export function setCommandHandler(fn) {
  commandHandler = fn;
}

function updateBadge(text, color) {
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color });
}

export function updateAggregateBadge() {
  const localOpen = Boolean(channels.local.ws && channels.local.ws.readyState === WebSocket.OPEN && channels.local.serverVerified);
  const remoteOpen = Boolean(channels.remote.ws && channels.remote.ws.readyState === WebSocket.OPEN && channels.remote.serverVerified);
  const localHandshaking = Boolean(channels.local.ws && channels.local.ws.readyState === WebSocket.OPEN && !channels.local.serverVerified);
  const remoteHandshaking = Boolean(channels.remote.ws && channels.remote.ws.readyState === WebSocket.OPEN && !channels.remote.serverVerified);
  const anyConnecting = channels.local.isConnecting || channels.remote.isConnecting || localHandshaking || remoteHandshaking;
  const anyAuthFailed = channels.local.authFailed || channels.remote.authFailed;

  if (localOpen && remoteOpen) {
    updateBadge('L+R', '#10b981');
  } else if (localOpen) {
    updateBadge('LOC', '#10b981');
  } else if (remoteOpen) {
    updateBadge('REM', '#2563eb');
  } else if (anyAuthFailed) {
    updateBadge('AUTH', '#dc2626');
  } else if (anyConnecting) {
    updateBadge('...', '#eab308');
  } else {
    updateBadge('OFF', manualDisconnect ? '#6b7280' : '#ef4444');
  }
}

export async function ensureLogsLoaded() {
  if (logsLoaded && Array.isArray(memoryLogs)) return memoryLogs;
  try {
    const { logs = [] } = await chrome.storage.local.get('logs');
    memoryLogs = Array.isArray(logs) ? logs.slice(0, 50) : [];
  } catch (err) {
    memoryLogs = [];
  }
  logsLoaded = true;
  return memoryLogs;
}

export async function flushLogsToStorage() {
  if (logFlushTimer) {
    clearTimeout(logFlushTimer);
    logFlushTimer = null;
  }
  if (!Array.isArray(memoryLogs)) return;
  try {
    await chrome.storage.local.set({ logs: memoryLogs.slice(0, 50) });
  } catch (err) {
    console.error('Failed to flush logs:', err);
  }
}

export async function clearLogs() {
  memoryLogs = [];
  logsLoaded = true;
  await flushLogsToStorage();
}

export async function addLog(type, message, details = null) {
  const list = await ensureLogsLoaded();
  const logItem = {
    id: Date.now() + Math.random().toString(36).slice(2, 6),
    time: new Date().toLocaleTimeString(),
    type,
    message,
    details
  };
  list.unshift(logItem);
  if (list.length > 50) list.length = 50;

  chrome.runtime.sendMessage({ action: 'log_updated', log: logItem }).catch(() => {});

  // Immediate flush for error/warning; throttle routine command logs to cut disk I/O
  if (type === 'error' || type === 'warning') {
    await flushLogsToStorage();
  } else if (!logFlushTimer) {
    logFlushTimer = setTimeout(() => {
      flushLogsToStorage();
    }, 2000);
  }
}

export async function sendHelloPayload(ch) {
  if (!ch || !ch.ws || ch.ws.readyState !== WebSocket.OPEN) return null;
  const identity = await getOrCreateBrowserIdentity();
  const clientNonce = generateRandomHex(16);
  ch.pendingClientNonce = clientNonce;
  ch.serverVerified = false;
  // Never send plaintext token on connect: server must first prove knowledge of token via HMAC challenge
  ch.ws.send(JSON.stringify({
    type: 'hello',
    client_nonce: clientNonce,
    browser_id: identity.browserId,
    browser_name: identity.browserName,
    label: identity.browserLabel,
    client: 'chrome_extension',
    version: '1.0.0',
    userAgent: navigator.userAgent
  }));
  return identity;
}

export async function sendRegistrationPayload(ch = null, clientProof = null) {
  const targets = ch ? [ch] : Object.values(channels);
  const identity = await getOrCreateBrowserIdentity();
  let sentAny = false;
  for (const c of targets) {
    if (c && c.ws && c.ws.readyState === WebSocket.OPEN && c.serverVerified) {
      const payload = {
        type: 'register',
        browser_id: identity.browserId,
        browser_name: identity.browserName,
        label: identity.browserLabel,
        client: 'chrome_extension',
        version: '1.0.0',
        userAgent: navigator.userAgent
      };
      if (clientProof) {
        payload.client_proof = clientProof;
      }
      c.ws.send(JSON.stringify(payload));
      sentAny = true;
    }
  }
  return sentAny ? identity : null;
}

function startHeartbeat(ch) {
  stopHeartbeat(ch);
  ch.heartbeatTimer = setInterval(() => {
    if (ch.ws && ch.ws.readyState === WebSocket.OPEN) {
      try {
        // Plain-text "ping" is handled at Cloudflare edge via setWebSocketAutoResponse (0 DO wakeups)
        ch.ws.send('ping');
      } catch (e) {
        console.warn(`[ChingYangAgent:${ch.name}] 20s heartbeat ping failed:`, e);
      }
    }
  }, HEARTBEAT_INTERVAL_MS);
}

function stopHeartbeat(ch) {
  if (ch.heartbeatTimer) {
    clearInterval(ch.heartbeatTimer);
    ch.heartbeatTimer = null;
  }
}

export function disconnectChannel(ch) {
  stopHeartbeat(ch);
  if (ch.reconnectTimer) {
    clearTimeout(ch.reconnectTimer);
    ch.reconnectTimer = null;
  }
  ch.isConnecting = false;
  ch.authFailed = false;
  ch.serverVerified = false;
  if (ch.ws) {
    const old = ch.ws;
    ch.ws = null;
    try { old.close(1000, 'Client disconnect'); } catch (e) {}
  }
}

function scheduleReconnect(ch, url) {
  if (manualDisconnect || !url) return;
  if (ch.reconnectTimer) {
    clearTimeout(ch.reconnectTimer);
    ch.reconnectTimer = null;
  }
  const idx = Math.min(ch.reconnectAttempts, RECONNECT_BACKOFF_MS.length - 1);
  const delay = RECONNECT_BACKOFF_MS[idx];
  ch.reconnectAttempts += 1;
  ch.reconnectTimer = setTimeout(() => connectChannel(ch, url), delay);
}

export async function connectAllChannels() {
  if (manualDisconnect) return;
  const stored = await chrome.storage.local.get(['serverUrl', 'remoteUrl', 'remoteEnabled']);
  const localUrl = String(stored.serverUrl !== undefined ? stored.serverUrl : DEFAULT_SERVER_URL).trim();
  const remoteEnabled = stored.remoteEnabled !== undefined ? Boolean(stored.remoteEnabled) : false;
  const remoteUrl = remoteEnabled
    ? String(stored.remoteUrl !== undefined ? stored.remoteUrl : DEFAULT_REMOTE_URL).trim()
    : '';

  if (localUrl) {
    connectChannel(channels.local, localUrl);
  } else {
    disconnectChannel(channels.local);
  }

  // Avoid duplicate connection if user set remoteUrl identical to localUrl
  if (remoteUrl && remoteUrl !== localUrl) {
    connectChannel(channels.remote, remoteUrl);
  } else {
    disconnectChannel(channels.remote);
  }
  updateAggregateBadge();
}

export function reconnectAllChannels() {
  manualDisconnect = false;
  for (const ch of Object.values(channels)) {
    ch.reconnectAttempts = 0;
    disconnectChannel(ch);
  }
  connectAllChannels();
}

export function disconnectAllChannels() {
  manualDisconnect = true;
  for (const ch of Object.values(channels)) {
    disconnectChannel(ch);
  }
  updateAggregateBadge();
}

export function ensureAnyDisconnectedReconnected() {
  if (manualDisconnect) return;
  const anyClosed = Object.values(channels).some(ch => !ch.ws || ch.ws.readyState !== WebSocket.OPEN);
  if (anyClosed) connectAllChannels();
}

export function setupHeartbeatAlarm() {
  if (!chrome.alarms) return;
  try {
    chrome.alarms.create('agent_bridge_heartbeat', { periodInMinutes: 1 });
    chrome.alarms.onAlarm.addListener(async (alarm) => {
      if (alarm.name === 'agent_bridge_heartbeat') {
        if (manualDisconnect) return;
        const stored = await chrome.storage.local.get(['autoConnect']);
        if (stored.autoConnect === false) return;
        for (const ch of Object.values(channels)) {
          if (ch.ws && ch.ws.readyState === WebSocket.OPEN) {
            try {
              ch.ws.send('ping');
            } catch (e) {
              console.warn(`[ChingYangAgent:${ch.name}] Alarm ping failed:`, e);
            }
          }
        }
        connectAllChannels();
      }
    });
  } catch (err) {
    console.warn('[ChingYangAgent] Alarms setup failed:', err);
  }
}

async function connectChannel(ch, url) {
  if (manualDisconnect || !url) return;
  if (ch.isConnecting || (ch.ws && ch.ws.readyState === WebSocket.OPEN && ch.url === url)) return;

  if (ch.ws && ch.url !== url) {
    disconnectChannel(ch);
  }

  ch.isConnecting = true;
  ch.authFailed = false;
  ch.url = url;

  if (ch.reconnectTimer) {
    clearTimeout(ch.reconnectTimer);
    ch.reconnectTimer = null;
  }

  updateAggregateBadge();

  try {
    const sock = new WebSocket(url);
    ch.ws = sock;

    sock.onopen = async () => {
      if (ch.ws !== sock) return;
      ch.isConnecting = false;
      ch.reconnectAttempts = 0;
      ch.authFailed = false;
      ch.serverVerified = false;
      console.log(`[ChingYangAgent:${ch.name}] Connected, initiating mutual HMAC handshake:`, url);
      updateAggregateBadge();
      startHeartbeat(ch);
      await sendHelloPayload(ch);
      // Enforce server authentication within 8s (blocks local port squatters that cannot answer challenge)
      setTimeout(() => {
        if (ch.ws === sock && !ch.serverVerified) {
          try { sock.close(4002, 'Server handshake timeout'); } catch (e) {}
        }
      }, 8000);
    };

    sock.onmessage = async (event) => {
      if (ch.ws !== sock) return;
      if (event.data === 'pong') return;
      if (event.data === 'ping') {
        try { sock.send('pong'); } catch (e) {}
        return;
      }
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'ping') {
          sock.send(JSON.stringify({ type: 'pong', timestamp: Date.now() }));
          return;
        }
        if (msg.type === 'pong') return;

        if (msg.type === 'challenge') {
          const token = await getAuthToken(ch.name);
          const serverNonce = String(msg.server_nonce || '').trim();
          const serverProof = String(msg.server_proof || '').trim().toLowerCase();
          const clientNonce = String(ch.pendingClientNonce || '').trim();
          if (!token || !serverNonce || !serverProof || !clientNonce) {
            ch.serverVerified = false;
            ch.authFailed = true;
            stopHeartbeat(ch);
            updateAggregateBadge();
            await addLog('error', `[${ch.label}] 服务端身份校验失败：缺少 Token 或挑战参数`, url);
            try { sock.close(4002, 'Server auth failed'); } catch (e) {}
            return;
          }
          const expectedServerProof = await computeHmacHex(token, `chingyang:server:${clientNonce}:${serverNonce}`);
          if (!timingSafeEqualStr(serverProof, expectedServerProof)) {
            ch.serverVerified = false;
            ch.authFailed = true;
            stopHeartbeat(ch);
            updateAggregateBadge();
            await addLog('error', `[${ch.label}] 服务端 HMAC 校验失败（端口可能被未知程序占用或 Token 不一致）`, url);
            try { sock.close(4002, 'Server proof mismatch'); } catch (e) {}
            return;
          }
          // Server proved possession of token; now send client HMAC proof (still zero plaintext token on wire)
          ch.serverVerified = true;
          updateAggregateBadge();
          const clientProof = await computeHmacHex(token, `chingyang:client:${serverNonce}:${clientNonce}`);
          const identity = await sendRegistrationPayload(ch, clientProof);
          await addLog('info', `[${ch.label}] 双向鉴权通过 (${identity ? identity.browserLabel : ''})`, url);
          return;
        }

        if (msg.type === 'registered') {
          if (ch.name === 'local' && msg.server_script_path) {
            localServerScriptPath = String(msg.server_script_path);
          }
          return;
        }

        if (msg.type === 'auth_error') {
          stopHeartbeat(ch);
          ch.serverVerified = false;
          ch.authFailed = true;
          updateAggregateBadge();
          await addLog('error', `[${ch.label}] 鉴权失败: ${msg.error || 'Token 无效'}`, '请在扩展弹窗填入正确的 Auth Token');
          return;
        }

        if (msg.action) {
          if (!ch.serverVerified) {
            await addLog('warning', `[${ch.label}] 拦截来自未通过双向鉴权服务端的指令: ${msg.action}`, url);
            try { sock.close(4002, 'Unverified server sent action'); } catch (e) {}
            return;
          }
          if (typeof commandHandler === 'function') {
            commandHandler(msg, ch);
          }
        }
      } catch (err) {
        console.error(`[ChingYangAgent:${ch.name}] Message error:`, err);
      }
    };

    sock.onclose = async (event) => {
      if (ch.ws !== sock) return;
      ch.isConnecting = false;
      stopHeartbeat(ch);
      ch.ws = null;
      ch.serverVerified = false;

      if (event.code === 4001 || event.code === 4002) {
        ch.authFailed = true;
        updateAggregateBadge();
        await addLog('error', `[${ch.label}] 中继拒绝连接：Token 鉴权未通过`, '请在弹窗设置 Auth Token 后点击连接');
        return;
      }

      updateAggregateBadge();
      console.log(`[ChingYangAgent:${ch.name}] Disconnected. Scheduling backoff reconnect...`);
      await addLog('warning', `[${ch.label}] 连接已断开`, `Code: ${event.code}`);

      const { autoConnect = true } = await chrome.storage.local.get('autoConnect');
      if (autoConnect && !manualDisconnect) {
        scheduleReconnect(ch, url);
      }
    };

    sock.onerror = (err) => {
      if (ch.ws !== sock) return;
      ch.isConnecting = false;
      stopHeartbeat(ch);
      console.warn(`[ChingYangAgent:${ch.name}] Socket error:`, err);
      addLog('error', `[${ch.label}] 连接失败，请检查服务与网络`, url);
    };
  } catch (err) {
    ch.isConnecting = false;
    stopHeartbeat(ch);
    updateAggregateBadge();
    scheduleReconnect(ch, url);
  }
}
