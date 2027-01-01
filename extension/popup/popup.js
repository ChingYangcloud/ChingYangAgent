// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 ChingYangcloud & ChingYangAgent Contributors

/**
 * ChingYangAgent - Popup Script
 */

document.addEventListener('DOMContentLoaded', async () => {
  const statusBadge = document.getElementById('statusBadge');
  const serverUrlInput = document.getElementById('serverUrl');
  const remoteUrlInput = document.getElementById('remoteUrl');
  const remoteEnabledCheck = document.getElementById('remoteEnabled');
  const authTokenInput = document.getElementById('authToken');
  const btnToggleToken = document.getElementById('btnToggleToken');
  const remoteTokenInput = document.getElementById('remoteToken');
  const btnToggleRemoteToken = document.getElementById('btnToggleRemoteToken');
  const browserLabelInput = document.getElementById('browserLabel');
  const browserIdHint = document.getElementById('browserIdHint');
  const btnSaveLabel = document.getElementById('btnSaveLabel');
  const autoConnectCheck = document.getElementById('autoConnect');
  const btnConnect = document.getElementById('btnConnect');
  const btnDisconnect = document.getElementById('btnDisconnect');
  const tabTitle = document.getElementById('tabTitle');
  const tabUrl = document.getElementById('tabUrl');
  const btnCopyMcp = document.getElementById('btnCopyMcp');
  const btnRefreshTabs = document.getElementById('btnRefreshTabs');
  const btnClearLogs = document.getElementById('btnClearLogs');
  const logsList = document.getElementById('logsList');

  // Load saved settings
  const stored = await chrome.storage.local.get([
    'serverUrl',
    'remoteUrl',
    'remoteEnabled',
    'localToken',
    'remoteToken',
    'authToken',
    'autoConnect'
  ]);
  serverUrlInput.value = stored.serverUrl !== undefined ? stored.serverUrl : 'ws://127.0.0.1:18800/ws';
  remoteUrlInput.value = stored.remoteUrl !== undefined ? stored.remoteUrl : '';
  remoteEnabledCheck.checked = stored.remoteEnabled !== undefined ? Boolean(stored.remoteEnabled) : false;
  authTokenInput.value = stored.localToken || stored.authToken || '';
  remoteTokenInput.value = stored.remoteToken || '';
  autoConnectCheck.checked = stored.autoConnect !== undefined ? Boolean(stored.autoConnect) : true;

  btnToggleToken.addEventListener('click', () => {
    authTokenInput.type = authTokenInput.type === 'password' ? 'text' : 'password';
  });
  btnToggleRemoteToken.addEventListener('click', () => {
    remoteTokenInput.type = remoteTokenInput.type === 'password' ? 'text' : 'password';
  });

  // Update status from background
  async function refreshStatus() {
    try {
      const response = await chrome.runtime.sendMessage({ action: 'get_status' });
      if (response) {
        updateBadgeState(response);
        if (response.browserId) {
          browserIdHint.textContent = `${response.browserName || 'Browser'} · ${response.browserId}`;
        }
        if (document.activeElement !== browserLabelInput && response.browserLabel) {
          browserLabelInput.value = response.browserLabel;
        }
      }
    } catch (e) {
      updateBadgeState({ localConnected: false, remoteConnected: false });
    }
    await refreshActiveTab();
    await renderLogs();
  }

  function updateBadgeState(status) {
    const loc = Boolean(status && status.localConnected);
    const rem = Boolean(status && status.remoteConnected);
    if (loc && rem) {
      statusBadge.className = 'badge connected';
      statusBadge.textContent = '本地+远程';
    } else if (loc) {
      statusBadge.className = 'badge connected';
      statusBadge.textContent = '仅本地在线';
    } else if (rem) {
      statusBadge.className = 'badge connected';
      statusBadge.textContent = '仅远程在线';
    } else if (status && (status.localAuthFailed || status.remoteAuthFailed)) {
      statusBadge.className = 'badge disconnected';
      statusBadge.textContent = 'Token 失败';
    } else {
      statusBadge.className = 'badge disconnected';
      statusBadge.textContent = '未连接';
    }
  }

  async function refreshActiveTab() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab) {
        tabTitle.textContent = tab.title || '无标题标签';
        tabUrl.textContent = tab.url || '-';
      } else {
        tabTitle.textContent = '未找到激活标签';
        tabUrl.textContent = '-';
      }
    } catch (err) {
      tabTitle.textContent = '读取标签失败';
      tabUrl.textContent = err.message || '';
    }
  }

  async function renderLogs() {
    let logs = [];
    try {
      const resp = await chrome.runtime.sendMessage({ action: 'get_logs' });
      logs = (resp && resp.logs) || [];
    } catch (e) {
      const stored = await chrome.storage.local.get('logs');
      logs = stored.logs || [];
    }
    logsList.textContent = '';
    if (!logs.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-logs';
      empty.textContent = '等待智能体指令连接...';
      logsList.appendChild(empty);
      return;
    }
    const allowedTypes = new Set(['info', 'warning', 'error', 'command']);
    for (const log of logs) {
      const item = document.createElement('div');
      const safeType = allowedTypes.has(String(log.type || '')) ? String(log.type) : 'info';
      item.className = 'log-item ' + safeType;

      const timeSpan = document.createElement('span');
      timeSpan.className = 'log-time';
      timeSpan.textContent = '[' + String(log.time || '') + ']';
      item.appendChild(timeSpan);

      const textSpan = document.createElement('span');
      textSpan.className = 'log-text';
      textSpan.textContent = String(log.message || '');
      item.appendChild(textSpan);

      logsList.appendChild(item);
    }
  }

  // Connect button
  btnConnect.addEventListener('click', async () => {
    const newUrl = serverUrlInput.value.trim();
    const newRemoteUrl = remoteUrlInput.value.trim();
    const newLocalToken = authTokenInput.value.trim();
    const newRemoteToken = remoteTokenInput.value.trim();
    await chrome.storage.local.set({
      serverUrl: newUrl,
      remoteUrl: newRemoteUrl,
      remoteEnabled: remoteEnabledCheck.checked,
      localToken: newLocalToken,
      remoteToken: newRemoteToken,
      authToken: newLocalToken
    });
    statusBadge.className = 'badge reconnecting';
    statusBadge.textContent = '连接中...';
    try {
      await chrome.runtime.sendMessage({ action: 'reconnect' });
    } catch (err) {
      console.warn('Reconnect message error:', err);
    }
    setTimeout(refreshStatus, 1000);
  });

  // Disconnect button
  btnDisconnect.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ action: 'disconnect' });
    updateBadgeState({ localConnected: false, remoteConnected: false });
  });

  // Auto connect toggle
  autoConnectCheck.addEventListener('change', async (e) => {
    await chrome.storage.local.set({ autoConnect: e.target.checked });
  });

  // Remote channel toggle
  remoteEnabledCheck.addEventListener('change', async (e) => {
    await chrome.storage.local.set({
      remoteEnabled: e.target.checked,
      remoteUrl: remoteUrlInput.value.trim()
    });
    await chrome.runtime.sendMessage({ action: 'reconnect' }).catch(() => {});
    setTimeout(refreshStatus, 1000);
  });

  // Save browser label
  btnSaveLabel.addEventListener('click', async () => {
    const label = browserLabelInput.value.trim();
    try {
      const res = await chrome.runtime.sendMessage({ action: 'set_label', label });
      if (res && res.browserLabel) {
        browserLabelInput.value = res.browserLabel;
      }
      btnSaveLabel.textContent = '✅ 已保存';
      setTimeout(() => {
        btnSaveLabel.textContent = '保存别名';
      }, 1500);
    } catch (err) {
      console.warn('Set label failed:', err);
    }
  });

  // Clear logs
  btnClearLogs.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ action: 'clear_logs' }).catch(() => {});
    await chrome.storage.local.set({ logs: [] });
    await renderLogs();
  });

  // Refresh tabs
  btnRefreshTabs.addEventListener('click', async () => {
    await refreshActiveTab();
    await refreshStatus();
  });

  // Copy MCP Config button (uses live serverScriptPath reported by local server.py when connected)
  btnCopyMcp.addEventListener('click', async () => {
    let scriptPath = '/path/to/ChingYangAgent/server/server.py';
    try {
      const st = await chrome.runtime.sendMessage({ action: 'get_status' });
      if (st && st.serverScriptPath) {
        scriptPath = st.serverScriptPath;
      }
    } catch (e) {}
    const config = {
      mcpServers: {
        "chingyang-agent": {
          "command": "python",
          "args": [scriptPath, "--stdio"]
        }
      }
    };
    const text = JSON.stringify(config, null, 2);
    await navigator.clipboard.writeText(text);
    btnCopyMcp.textContent = '✅ 已复制配置';
    setTimeout(() => {
      btnCopyMcp.textContent = '📋 复制 MCP 配置';
    }, 2000);
  });

  // Listen for realtime log pushes from background
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.action === 'log_updated') {
      renderLogs();
    }
  });

  // Initial load
  await refreshStatus();
});
