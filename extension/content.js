// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 ChingYangcloud & ChingYangAgent Contributors

/**
 * ChingYangAgent - Content Script
 * Executes DOM operations, React/Vue input events, Shadow DOM lookup, MutationObserver wait_for,
 * DataTransfer file injection, and visual debugging markers.
 */

(() => {
  // Prevent duplicate injection per frame
  if (window.__agentBrowserBridgeInjected) return;
  window.__agentBrowserBridgeInjected = true;

  // Listen for messages from background script
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    handleAction(request)
      .then(result => sendResponse({ success: true, result }))
      .catch(err => sendResponse({ success: false, error: err.message || String(err) }));
    return true;
  });

  async function handleAction({ action, params = {} }) {
    switch (action) {
      case 'content_click':
        return doClick(params);
      case 'content_type':
        return doType(params);
      case 'content_scroll':
        return doScroll(params);
      case 'content_get_text':
        return doGetText(params);
      case 'content_highlight':
        return doHighlight(params);
      case 'content_query_elements':
        return doQueryElements(params);
      case 'content_get_html':
        return doGetHtml(params);
      case 'content_wait_for':
        return doWaitFor(params);
      case 'content_probe_upload_target':
        return doProbeUploadTarget(params);
      case 'content_upload_begin':
        return doUploadBegin(params);
      case 'content_upload_chunk':
        return doUploadChunk(params);
      case 'content_upload_commit':
        return doUploadCommit(params);
      default:
        throw new Error(`Unknown content action: ${action}`);
    }
  }

  // Recursively traverse open Shadow DOM roots when querying CSS selectors
  function querySelectorAllDeep(selector, root = document, limit = Infinity) {
    const results = [];
    const seen = new Set();

    function walk(node) {
      if (results.length >= limit) return;
      try {
        const direct = node.querySelectorAll(selector);
        for (const el of direct) {
          if (!seen.has(el)) {
            seen.add(el);
            results.push(el);
            if (results.length >= limit) return;
          }
        }
      } catch (e) {}

      // Recurse into open shadowRoots inside this subtree
      let allNodes;
      try {
        allNodes = node.querySelectorAll('*');
      } catch (e) {
        return;
      }
      for (const el of allNodes) {
        if (el.shadowRoot) {
          walk(el.shadowRoot);
          if (results.length >= limit) return;
        }
      }
    }

    walk(root);
    return results;
  }

  function querySelectorDeep(selector, root = document) {
    try {
      const fast = root.querySelector(selector);
      if (fast) return fast;
    } catch (e) {}
    const list = querySelectorAllDeep(selector, root, 1);
    return list[0] || null;
  }

  function findElement(selector, xpath) {
    if (selector) {
      const el = querySelectorDeep(selector, document);
      if (el) return el;
    }
    if (xpath) {
      const result = document.evaluate(xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
      if (result.singleNodeValue) return result.singleNodeValue;
    }
    return null;
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  // Visual ripple/highlight when an agent interacts with an element
  function showVisualIndicator(rect, color = '#2563eb') {
    const indicator = document.createElement('div');
    indicator.style.position = 'fixed';
    indicator.style.left = `${rect.left}px`;
    indicator.style.top = `${rect.top}px`;
    indicator.style.width = `${rect.width}px`;
    indicator.style.height = `${rect.height}px`;
    indicator.style.border = `2px solid ${color}`;
    indicator.style.borderRadius = '4px';
    indicator.style.backgroundColor = `${color}22`;
    indicator.style.pointerEvents = 'none';
    indicator.style.zIndex = '2147483647';
    indicator.style.transition = 'all 0.5s ease-out';
    indicator.style.boxShadow = `0 0 10px ${color}88`;

    (document.documentElement || document.body).appendChild(indicator);
    setTimeout(() => {
      indicator.style.opacity = '0';
      indicator.style.transform = 'scale(1.05)';
      setTimeout(() => indicator.remove(), 500);
    }, 400);
  }

  function setNativeInputValue(el, value) {
    const tag = el.tagName;
    const proto = tag === 'TEXTAREA'
      ? HTMLTextAreaElement.prototype
      : tag === 'SELECT'
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    if (descriptor && descriptor.set) {
      descriptor.set.call(el, value);
    } else {
      el.value = value;
    }
  }

  async function doClick({ selector, xpath, x, y }) {
    let target = null;
    let clickX = x;
    let clickY = y;

    if (selector || xpath) {
      target = findElement(selector, xpath);
      if (!target) throw new Error(`Element not found for click: ${selector || xpath}`);
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      await new Promise(r => setTimeout(r, 200));
      const rect = target.getBoundingClientRect();
      showVisualIndicator(rect, '#10b981');
      clickX = rect.left + rect.width / 2;
      clickY = rect.top + rect.height / 2;
    } else if (x !== undefined && y !== undefined) {
      target = document.elementFromPoint(x, y);
      showVisualIndicator({ left: x - 15, top: y - 15, width: 30, height: 30 }, '#10b981');
    } else {
      throw new Error('Click requires selector, xpath, or x,y coordinates');
    }

    if (!target) {
      throw new Error('No target element found to click');
    }

    if (target.tagName === 'INPUT' && target.type === 'file') {
      throw new Error('Blocked click on <input type="file"> to prevent OS file picker popup; use upload_file / cagent upload instead.');
    }

    const mouseOpts = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: clickX,
      clientY: clickY
    };

    target.dispatchEvent(new MouseEvent('pointerdown', mouseOpts));
    target.dispatchEvent(new MouseEvent('mousedown', mouseOpts));
    target.focus({ preventScroll: true });
    target.dispatchEvent(new MouseEvent('pointerup', mouseOpts));
    target.dispatchEvent(new MouseEvent('mouseup', mouseOpts));
    target.click();

    return {
      clicked: true,
      tagName: target.tagName,
      id: target.id,
      className: typeof target.className === 'string' ? target.className : ''
    };
  }

  async function doType({ selector, xpath, text, clear = true }) {
    const el = findElement(selector, xpath);
    if (!el) throw new Error(`Element not found for typing: ${selector || xpath}`);

    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    await new Promise(r => setTimeout(r, 150));
    const rect = el.getBoundingClientRect();
    showVisualIndicator(rect, '#3b82f6');

    el.focus({ preventScroll: true });

    if (el.isContentEditable) {
      if (clear) {
        try {
          const sel = window.getSelection();
          const range = document.createRange();
          range.selectNodeContents(el);
          sel.removeAllRanges();
          sel.addRange(range);
          document.execCommand('delete', false);
        } catch (e) {
          el.innerText = '';
        }
        el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'deleteContentBackward' }));
      }

      let inserted = false;
      try {
        // Place caret at end if appending
        const sel = window.getSelection();
        if (sel && !clear) {
          const range = document.createRange();
          range.selectNodeContents(el);
          range.collapse(false);
          sel.removeAllRanges();
          sel.addRange(range);
        }
        inserted = document.execCommand('insertText', false, text);
      } catch (e) {}

      if (!inserted) {
        el.innerText = (clear ? '' : el.innerText) + text;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text }));
      }
      el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      return { typed: true, mode: 'contenteditable', length: text.length, currentVal: el.innerText };
    }

    if ('value' in el) {
      if (clear) {
        setNativeInputValue(el, '');
        el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'deleteContentBackward' }));
      }
      const nextVal = (clear ? '' : (el.value || '')) + text;
      setNativeInputValue(el, nextVal);
      el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text }));
      el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      return { typed: true, mode: 'native_setter', length: text.length, currentVal: el.value };
    }

    throw new Error(`Element <${el.tagName.toLowerCase()}> is not editable`);
  }

  async function doScroll({ deltaX = 0, deltaY = 0, selector, block = 'center' }) {
    if (selector) {
      const el = querySelectorDeep(selector, document);
      if (!el) throw new Error(`Element not found for scroll: ${selector}`);
      el.scrollIntoView({ behavior: 'smooth', block });
    } else {
      window.scrollBy({ left: deltaX, top: deltaY, behavior: 'smooth' });
    }
    await new Promise(r => setTimeout(r, 300));
    return {
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      maxScrollY: document.documentElement.scrollHeight - window.innerHeight
    };
  }

  function doGetText({ selector, maxLength = 50000 }) {
    let target = document.body;
    if (selector) {
      target = querySelectorDeep(selector, document);
      if (!target) throw new Error(`Element not found: ${selector}`);
    }

    const clone = target.cloneNode(true);
    const removeSelectors = ['script', 'style', 'noscript', 'svg'];
    removeSelectors.forEach(s => {
      clone.querySelectorAll(s).forEach(el => el.remove());
    });

    const text = clone.innerText || clone.textContent || '';
    const cleanText = text.replace(/\n\s*\n\s*\n/g, '\n\n').trim();

    return {
      title: document.title,
      url: window.location.href,
      text: cleanText.slice(0, maxLength),
      totalLength: cleanText.length,
      truncated: cleanText.length > maxLength
    };
  }

  function doHighlight({ selector, color = '#f59e0b' }) {
    const el = querySelectorDeep(selector, document);
    if (!el) throw new Error(`Element not found: ${selector}`);
    const rect = el.getBoundingClientRect();
    showVisualIndicator(rect, color);
    return { highlighted: true, rect };
  }

  function buildCssHint(el) {
    if (el.id) return `#${CSS.escape(el.id)}`;
    const tag = el.tagName.toLowerCase();
    const parts = [tag];
    if (el.getAttribute('type')) parts.push(`[type="${el.getAttribute('type')}"]`);
    if (el.getAttribute('name')) parts.push(`[name="${el.getAttribute('name')}"]`);
    if (el.getAttribute('data-testid')) parts.push(`[data-testid="${el.getAttribute('data-testid')}"]`);
    return parts.join('');
  }

  function doQueryElements({ selector = 'button, a, input, textarea, select, file-attachment', limit = 60, include_hidden = true }) {
    const all = querySelectorAllDeep(selector, document, limit * 3);
    const filtered = include_hidden
      ? all
      : all.filter(el => isElementVisible(el));

    return filtered.slice(0, limit).map((el, i) => {
      const rect = el.getBoundingClientRect();
      return {
        index: i,
        tagName: el.tagName.toLowerCase(),
        type: el.getAttribute('type') || undefined,
        name: el.getAttribute('name') || undefined,
        id: el.id || undefined,
        className: typeof el.className === 'string' ? el.className : undefined,
        accept: el.getAttribute('accept') || undefined,
        multiple: el.multiple || undefined,
        disabled: el.disabled || undefined,
        ariaLabel: el.getAttribute('aria-label') || undefined,
        selectorHint: buildCssHint(el),
        text: (el.innerText || el.value || el.placeholder || el.getAttribute('aria-label') || '').slice(0, 100).trim(),
        href: el.getAttribute('href') || undefined,
        inShadowDom: el.getRootNode() instanceof ShadowRoot || undefined,
        visible: rect.width > 0 && rect.height > 0 && rect.top < window.innerHeight && rect.bottom > 0
      };
    });
  }

  function doGetHtml({ selector, outer = true, maxLength = 50000 }) {
    let target = document.documentElement;
    if (selector) {
      target = querySelectorDeep(selector, document);
      if (!target) throw new Error(`Element not found for html: ${selector}`);
    }
    const raw = outer ? target.outerHTML : target.innerHTML;
    return {
      title: document.title,
      url: window.location.href,
      html: raw.slice(0, maxLength),
      totalLength: raw.length,
      truncated: raw.length > maxLength
    };
  }

  // Conditional MutationObserver wait (avoids blind sleep polling)
  function doWaitFor({ selector, xpath, text, state = 'visible', timeoutMs = 10000 }) {
    const start = Date.now();

    function checkCondition() {
      if (selector || xpath) {
        const el = findElement(selector, xpath);
        if (state === 'detached') {
          return el ? null : { matched: true, state: 'detached' };
        }
        if (state === 'hidden') {
          return (!el || !isElementVisible(el)) ? { matched: true, state: 'hidden' } : null;
        }
        if (!el) return null;
        if (state === 'attached') {
          return { matched: true, state: 'attached', tagName: el.tagName.toLowerCase(), text: (el.innerText || el.value || '').slice(0, 120).trim() };
        }
        // Default: visible
        if (isElementVisible(el)) {
          return { matched: true, state: 'visible', tagName: el.tagName.toLowerCase(), text: (el.innerText || el.value || '').slice(0, 120).trim() };
        }
        return null;
      }

      if (text) {
        const bodyText = (document.body && (document.body.innerText || document.body.textContent)) || '';
        const found = bodyText.includes(text);
        if (state === 'hidden' || state === 'detached') {
          return !found ? { matched: true, state, textMissing: text } : null;
        }
        if (found) {
          return { matched: true, state: 'text_found', text };
        }
        return null;
      }

      throw new Error('wait_for requires selector, xpath, or text');
    }

    const immediate = checkCondition();
    if (immediate) {
      return Promise.resolve({ ...immediate, elapsedMs: 0 });
    }

    return new Promise((resolve, reject) => {
      let finished = false;
      let observer = null;
      let intervalId = null;
      let timeoutId = null;

      function cleanup() {
        if (observer) observer.disconnect();
        if (intervalId) clearInterval(intervalId);
        if (timeoutId) clearTimeout(timeoutId);
      }

      function evaluate() {
        if (finished) return;
        try {
          const hit = checkCondition();
          if (hit) {
            finished = true;
            cleanup();
            resolve({ ...hit, elapsedMs: Date.now() - start });
          }
        } catch (err) {
          finished = true;
          cleanup();
          reject(err);
        }
      }

      observer = new MutationObserver(evaluate);
      observer.observe(document.documentElement || document, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true
      });

      // Light safety check for CSS transitions / Shadow DOM internals
      intervalId = setInterval(evaluate, 250);

      timeoutId = setTimeout(() => {
        if (finished) return;
        finished = true;
        cleanup();
        reject(new Error(`wait_for 超时 (${timeoutMs}ms): target=${selector || xpath || text}, state=${state}`));
      }, timeoutMs);
    });
  }

  function doProbeUploadTarget({ selector, xpath }) {
    if (selector || xpath) {
      return { found: Boolean(findElement(selector, xpath)) };
    }
    const found = Boolean(querySelectorDeep('input[type="file"]', document) || querySelectorDeep('file-attachment', document));
    return { found };
  }

  // === Chunked Local File Injection via DataTransfer ===
  const uploadBuffers = new Map();

  function base64ToUint8Array(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  }

  function doUploadBegin({ uploadId, files }) {
    uploadBuffers.set(uploadId, {
      files: (files || []).map(f => ({
        filename: f.filename,
        mimeType: f.mimeType || 'application/octet-stream',
        size: f.size || 0,
        chunks: []
      }))
    });
    return { ready: true, uploadId };
  }

  function doUploadChunk({ uploadId, fileIndex = 0, chunkBase64 }) {
    const entry = uploadBuffers.get(uploadId);
    if (!entry) throw new Error(`Upload buffer not found: ${uploadId}`);
    const fileEntry = entry.files[fileIndex];
    if (!fileEntry) throw new Error(`Invalid fileIndex ${fileIndex} for uploadId ${uploadId}`);
    fileEntry.chunks.push(base64ToUint8Array(chunkBase64));
    return { received: true, chunkCount: fileEntry.chunks.length };
  }

  async function doUploadCommit({ uploadId, selector, xpath, drop = false }) {
    const entry = uploadBuffers.get(uploadId);
    if (!entry) throw new Error(`Upload buffer not found: ${uploadId}`);
    uploadBuffers.delete(uploadId);

    const dt = new DataTransfer();
    const injectedFiles = [];
    for (const f of entry.files) {
      const fileObj = new File(f.chunks, f.filename, {
        type: f.mimeType,
        lastModified: Date.now()
      });
      dt.items.add(fileObj);
      injectedFiles.push({
        name: fileObj.name,
        size: fileObj.size,
        type: fileObj.type
      });
    }

    let target = null;
    if (selector || xpath) {
      target = findElement(selector, xpath);
      if (!target) throw new Error(`Upload target element not found: ${selector || xpath}`);
    } else {
      target = querySelectorDeep('input[type="file"]', document) || querySelectorDeep('file-attachment', document);
      if (!target) throw new Error('No <input type="file"> or <file-attachment> found on page; specify selector/xpath');
    }

    let fileInput = (target.tagName === 'INPUT' && target.type === 'file')
      ? target
      : querySelectorDeep('input[type="file"]', target);

    const rect = (fileInput && fileInput.getBoundingClientRect().width > 0 ? fileInput : target).getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      showVisualIndicator(rect, '#8b5cf6');
    }

    if (fileInput && !drop) {
      fileInput.files = dt.files;
      fileInput.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      fileInput.dispatchEvent(new Event('change', { bubbles: true, composed: true }));

      return {
        injected: true,
        method: 'input_files',
        targetTag: fileInput.tagName.toLowerCase(),
        targetId: fileInput.id || undefined,
        files: injectedFiles
      };
    }

    const dropTarget = target;
    const dragOpts = { bubbles: true, cancelable: true, dataTransfer: dt };
    dropTarget.dispatchEvent(new DragEvent('dragenter', dragOpts));
    dropTarget.dispatchEvent(new DragEvent('dragover', dragOpts));
    dropTarget.dispatchEvent(new DragEvent('drop', dragOpts));

    return {
      injected: true,
      method: 'drag_drop',
      targetTag: dropTarget.tagName.toLowerCase(),
      targetId: dropTarget.id || undefined,
      files: injectedFiles
    };
  }
})();
