// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 ChingYangcloud & ChingYangAgent Contributors

/**
 * ChingYangAgent - Background Visibility Guard (MAIN world, document_start)
 * Injected only for user-configured whitelist domains via chrome.scripting.registerContentScripts.
 */
(() => {
  if (window.__agentKeepVisiblePatched) return;
  window.__agentKeepVisiblePatched = true;

  try {
    Object.defineProperty(document, 'hidden', { get: () => false, configurable: true });
    Object.defineProperty(document, 'webkitHidden', { get: () => false, configurable: true });
    Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
    Object.defineProperty(document, 'webkitVisibilityState', { get: () => 'visible', configurable: true });
    document.hasFocus = () => true;
  } catch (e) {}

  // Block direct event-handler property assignments (e.g. document.onvisibilitychange = fn, window.onblur = fn)
  const noopProp = { get: () => null, set: () => {}, configurable: true };
  for (const prop of ['onvisibilitychange', 'onwebkitvisibilitychange']) {
    try { Object.defineProperty(document, prop, noopProp); } catch (e) {}
  }
  for (const prop of ['onblur', 'onpagehide']) {
    try { Object.defineProperty(window, prop, noopProp); } catch (e) {}
  }

  const blockedEvents = new Set(['visibilitychange', 'webkitvisibilitychange', 'blur', 'pagehide']);

  const origDocAdd = Document.prototype.addEventListener;
  Document.prototype.addEventListener = function(type, listener, options) {
    if (blockedEvents.has(String(type).toLowerCase())) return;
    return origDocAdd.call(this, type, listener, options);
  };

  const origWinAdd = Window.prototype.addEventListener;
  Window.prototype.addEventListener = function(type, listener, options) {
    if (blockedEvents.has(String(type).toLowerCase())) return;
    return origWinAdd.call(this, type, listener, options);
  };
})();
