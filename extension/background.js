// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 ChingYangcloud & ChingYangAgent Contributors

/**
 * ChingYangAgent - Service Worker Entrypoint (MV3 ES Module)
 * Wires dual-channel WS relay, command dispatcher, userscript engine, and popup IPC.
 */

import {
  DEFAULT_SERVER_URL,
  DEFAULT_REMOTE_URL,
  getOrCreateBrowserIdentity,
  getAuthToken
} from './bg/auth.js';
import {
  syncVisibilityWhitelist,
  handleListTabs,
  handleGetActiveTab,
  handleOpenTab,
  handleSwitchTab,
  handleCloseTab,
  handleReloadTab,
  handleLockTab,
  handleNavigate,
  handleScreenshot,
  handleExecuteScript,
  handleUploadFile,
  handleContentScriptAction
} from './bg/actions.js';
import {
  syncInstalledUserscripts,
  handleRunUserscript,
  handleInstallUserscript,
  handleListUserscripts,
  handleToggleUserscript,
  handleRemoveUserscript,
  registerUserScriptMessageListener
} from './bg/userscripts.js';
import {
  channels,
  getLocalServerScriptPath,
  setCommandHandler,
  updateAggregateBadge,
  ensureLogsLoaded,
  flushLogsToStorage,
  clearLogs,
  addLog,
  sendRegistrationPayload,
  connectAllChannels,
  reconnectAllChannels,
  disconnectAllChannels,
  ensureAnyDisconnectedReconnected,
  setupHeartbeatAlarm
} from './bg/relay.js';

// Route and execute commands received from AI Agent (local or remote channel)
async function handleAgentCommand(msg, ch) {
  const { id, action, params = {} } = msg;
  const tag = ch ? `[${ch.label}] ` : '';
  console.log(`[ChingYangAgent] ${tag}Executing [${action}]:`, params);
  await addLog('command', `${tag}执行指令: ${action}`, params);

  let result = null;
  let error = null;

  try {
    switch (action) {
      // Tab & Keepalive management
      case 'list_tabs':
        result = await handleListTabs(params);
        break;
      case 'get_active_tab':
        result = await handleGetActiveTab();
        break;
      case 'open_tab':
        result = await handleOpenTab(params);
        break;
      case 'switch_tab':
        result = await handleSwitchTab(params);
        break;
      case 'close_tab':
        result = await handleCloseTab(params);
        break;
      case 'reload_tab':
        result = await handleReloadTab(params);
        break;
      case 'lock_tab':
        result = await handleLockTab(params);
        break;
      case 'reload_extension':
        await flushLogsToStorage();
        setTimeout(() => chrome.runtime.reload(), 150);
        result = { reloaded: true };
        break;
      case 'get_logs':
        result = { logs: await ensureLogsLoaded() };
        break;
      case 'get_windows':
        result = await chrome.windows.getAll({ populate: true });
        break;
      case 'set_label':
        await chrome.storage.local.set({ browserLabel: String(params.label || '').trim() });
        result = await sendRegistrationPayload();
        if (!result) result = await getOrCreateBrowserIdentity();
        break;
      case 'set_visibility_whitelist':
        result = await syncVisibilityWhitelist(params.domains || []);
        break;
      case 'get_visibility_whitelist': {
        const stored = await chrome.storage.local.get('visibilityWhitelist');
        result = { domains: Array.isArray(stored.visibilityWhitelist) ? stored.visibilityWhitelist : [] };
        break;
      }

      // Page Navigation & Inspection
      case 'navigate':
        result = await handleNavigate(params);
        break;
      case 'screenshot':
        result = await handleScreenshot(params);
        break;
      case 'execute_script':
        result = await handleExecuteScript(params);
        break;
      case 'upload_file':
        result = await handleUploadFile(params, ch ? ch.name : 'local');
        break;

      // Userscript (Tampermonkey-compatible) Engine
      case 'run_userscript':
        result = await handleRunUserscript(params);
        break;
      case 'install_userscript':
        result = await handleInstallUserscript(params);
        break;
      case 'list_userscripts':
        result = await handleListUserscripts(params);
        break;
      case 'toggle_userscript':
        result = await handleToggleUserscript(params);
        break;
      case 'remove_userscript':
        result = await handleRemoveUserscript(params);
        break;

      // DOM Operations via Content Script (supports Shadow DOM & allFrames)
      case 'click':
      case 'type':
      case 'scroll':
      case 'get_content':
      case 'get_html':
      case 'highlight':
      case 'query_elements':
      case 'wait_for':
        result = await handleContentScriptAction(action, params);
        break;

      default:
        throw new Error(`未知的动作指令: ${action}`);
    }
  } catch (err) {
    error = err.message || String(err);
    console.error(`[ChingYangAgent] Action [${action}] failed:`, error);
    await addLog('error', `指令失败: ${action}`, error);
  }

  // Reply back to the originating channel (local or remote)
  const targetSock = ch && ch.ws;
  if (targetSock && targetSock.readyState === WebSocket.OPEN) {
    targetSock.send(JSON.stringify({
      id,
      action,
      success: !error,
      data: result,
      error
    }));
  }
}

setCommandHandler(handleAgentCommand);
registerUserScriptMessageListener();
setupHeartbeatAlarm();

// Initialize extension on startup or install
chrome.runtime.onInstalled.addListener(async () => {
  console.log('[ChingYangAgent] Extension installed/updated');
  const stored = await chrome.storage.local.get(['serverUrl', 'remoteUrl', 'remoteEnabled', 'autoConnect']);
  const patch = {};
  if (stored.serverUrl === undefined) patch.serverUrl = DEFAULT_SERVER_URL;
  if (stored.remoteUrl === undefined) patch.remoteUrl = DEFAULT_REMOTE_URL;
  if (stored.remoteEnabled === undefined) patch.remoteEnabled = false;
  if (stored.autoConnect === undefined) patch.autoConnect = true;
  if (Object.keys(patch).length > 0) {
    await chrome.storage.local.set(patch);
  }
  await getOrCreateBrowserIdentity();
  await syncVisibilityWhitelist(null);
  await syncInstalledUserscripts().catch(e => console.warn('[ChingYangAgent] Userscripts sync on install:', e));
  updateAggregateBadge();
  connectAllChannels();
});

chrome.runtime.onStartup.addListener(async () => {
  await syncVisibilityWhitelist(null);
  await syncInstalledUserscripts().catch(e => console.warn('[ChingYangAgent] Userscripts sync on startup:', e));
  connectAllChannels();
});

// Auto connect on service worker execution
syncInstalledUserscripts().catch(() => {});
connectAllChannels();

// Any user navigation or tab switch automatically checks and re-establishes connections
chrome.tabs.onActivated.addListener(ensureAnyDisconnectedReconnected);
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading') ensureAnyDisconnectedReconnected();
});

// Popup Message Listener (strictly restricted to extension pages, rejects content scripts / web tabs)
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (!sender || sender.tab || sender.id !== chrome.runtime.id) {
    return false;
  }
  (async () => {
    if (request.action === 'get_status') {
      const stored = await chrome.storage.local.get([
        'serverUrl',
        'remoteUrl',
        'remoteEnabled',
        'autoConnect',
        'visibilityWhitelist'
      ]);
      const serverUrl = stored.serverUrl !== undefined ? stored.serverUrl : DEFAULT_SERVER_URL;
      const remoteUrl = stored.remoteUrl !== undefined ? stored.remoteUrl : DEFAULT_REMOTE_URL;
      const remoteEnabled = stored.remoteEnabled !== undefined ? Boolean(stored.remoteEnabled) : false;
      const autoConnect = stored.autoConnect !== undefined ? Boolean(stored.autoConnect) : true;
      const visibilityWhitelist = Array.isArray(stored.visibilityWhitelist) ? stored.visibilityWhitelist : [];
      const identity = await getOrCreateBrowserIdentity();
      const localToken = await getAuthToken('local');
      const remoteStored = await chrome.storage.local.get('remoteToken');
      const remoteToken = String(remoteStored.remoteToken || '').trim();
      const localConnected = Boolean(channels.local.ws && channels.local.ws.readyState === WebSocket.OPEN && channels.local.serverVerified);
      const remoteConnected = Boolean(channels.remote.ws && channels.remote.ws.readyState === WebSocket.OPEN && channels.remote.serverVerified);
      sendResponse({
        connected: localConnected || remoteConnected,
        localConnected,
        remoteConnected,
        localAuthFailed: channels.local.authFailed,
        remoteAuthFailed: channels.remote.authFailed,
        serverUrl,
        remoteUrl,
        remoteEnabled,
        authToken: localToken,
        localToken,
        remoteToken,
        autoConnect,
        visibilityWhitelist,
        browserId: identity.browserId,
        browserName: identity.browserName,
        browserLabel: identity.browserLabel,
        serverScriptPath: getLocalServerScriptPath()
      });
    } else if (request.action === 'get_logs') {
      sendResponse({ logs: await ensureLogsLoaded() });
    } else if (request.action === 'clear_logs') {
      await clearLogs();
      sendResponse({ ok: true });
    } else if (request.action === 'set_label') {
      await chrome.storage.local.set({ browserLabel: String(request.label || '').trim() });
      const identity = await sendRegistrationPayload(null) || await getOrCreateBrowserIdentity();
      sendResponse({ ok: true, ...identity });
    } else if (request.action === 'reconnect') {
      reconnectAllChannels();
      sendResponse({ status: 'reconnecting' });
    } else if (request.action === 'disconnect') {
      disconnectAllChannels();
      sendResponse({ status: 'disconnected' });
    }
  })();
  return true;
});
