// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 ChingYangcloud & ChingYangAgent Contributors

/**
 * ChingYangAgent - Auth, Browser Identity & SSRF URL Guards
 */

export const DEFAULT_SERVER_URL = 'ws://127.0.0.1:18800/ws';
export const DEFAULT_REMOTE_URL = '';

export async function detectBrowserName() {
  const ua = navigator.userAgent || '';
  if (ua.includes('Edg/')) return 'Edge';
  if (ua.includes('OPR/') || ua.includes('Opera/')) return 'Opera';
  if (ua.includes('Vivaldi/')) return 'Vivaldi';
  try {
    if (navigator.brave && typeof navigator.brave.isBrave === 'function' && await navigator.brave.isBrave()) {
      return 'Brave';
    }
  } catch (e) {}
  if (ua.includes('Chrome/')) return 'Chrome';
  return 'Chromium';
}

export async function getOrCreateBrowserIdentity() {
  const stored = await chrome.storage.local.get(['browserId', 'browserLabel']);
  let browserId = stored.browserId;
  if (!browserId) {
    const rand = (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
    browserId = `br_${rand}`;
    await chrome.storage.local.set({ browserId });
  }
  const browserName = await detectBrowserName();
  const browserLabel = (stored.browserLabel || '').trim() || browserName;
  return { browserId, browserName, browserLabel };
}

export async function getAuthToken(channelName = 'local') {
  const stored = await chrome.storage.local.get(['localToken', 'remoteToken', 'authToken']);
  const fallback = String(stored.authToken || '').trim();
  const localTok = String(stored.localToken || '').trim() || fallback;
  if (channelName === 'remote') {
    return String(stored.remoteToken || '').trim() || localTok;
  }
  return localTok;
}

export function generateRandomHex(byteLen = 16) {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

export async function computeHmacHex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(String(secret || '')),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(String(message || '')));
  return Array.from(new Uint8Array(sig), b => b.toString(16).padStart(2, '0')).join('');
}

export function timingSafeEqualStr(a, b) {
  const s1 = String(a || '');
  const s2 = String(b || '');
  const len = Math.max(s1.length, s2.length);
  let diff = s1.length ^ s2.length;
  for (let i = 0; i < len; i++) {
    diff |= (s1.charCodeAt(i) || 0) ^ (s2.charCodeAt(i) || 0);
  }
  return diff === 0 && s1.length > 0;
}

export function assertSafeExternalUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch (e) {
    throw new Error('GM_xmlhttpRequest URL 格式无效');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('GM_xmlhttpRequest 仅支持 http/https URL');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '::1' ||
    host === '::' ||
    host === '0:0:0:0:0:0:0:1' ||
    host === '0:0:0:0:0:0:0:0'
  ) {
    throw new Error(`GM_xmlhttpRequest 已拦截本机/内网域名: ${host}`);
  }
  // Parse & block all numeric/shorthand/octal/hex IPv4 forms (e.g. 127.1, 0177.0.0.1, 0x7f000001, 2130706433)
  const rawParts = host.split('.');
  const isAllNumericParts = rawParts.length >= 1 && rawParts.length <= 4 && rawParts.every(p => /^(0x[0-9a-f]+|0[0-7]*|[1-9]\d*)$/i.test(p));
  if (isAllNumericParts) {
    const parsePart = (p) => {
      if (/^0x/i.test(p)) return parseInt(p, 16);
      if (p.length > 1 && p.startsWith('0')) return parseInt(p, 8);
      return parseInt(p, 10);
    };
    const nums = rawParts.map(parsePart);
    if (nums.some(n => Number.isNaN(n) || n < 0)) {
      throw new Error(`GM_xmlhttpRequest 已拦截异常数字主机名: ${host}`);
    }
    let ipInt = 0;
    if (nums.length === 1) {
      ipInt = nums[0] >>> 0;
    } else if (nums.length === 2) {
      ipInt = (((nums[0] & 0xff) << 24) | (nums[1] & 0xffffff)) >>> 0;
    } else if (nums.length === 3) {
      ipInt = (((nums[0] & 0xff) << 24) | ((nums[1] & 0xff) << 16) | (nums[2] & 0xffff)) >>> 0;
    } else {
      ipInt = (((nums[0] & 0xff) << 24) | ((nums[1] & 0xff) << 16) | ((nums[2] & 0xff) << 8) | (nums[3] & 0xff)) >>> 0;
    }
    const a = (ipInt >>> 24) & 0xff;
    const b = (ipInt >>> 16) & 0xff;
    const blocked =
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168);
    if (blocked || nums.length < 4 || rawParts.some(p => /^0x/i.test(p) || (p.length > 1 && p.startsWith('0')))) {
      throw new Error(`GM_xmlhttpRequest 已拦截私网/环回/混淆 IPv4: ${host}`);
    }
  }
  // Full IPv6 normalization & blocking (loopback, unspecified, ULA fc00::/7, link-local fe80::/10,
  // IPv4-mapped ::ffff:*, IPv4-compatible ::w.x.y.z, NAT64 64:ff9b::/96, zero-padded forms)
  if (host.includes(':')) {
    const cleanV6 = host.split('%')[0];
    let v6Str = cleanV6;
    // Convert embedded dotted-quad IPv4 suffix (e.g. ::ffff:127.0.0.1 or ::127.0.0.1) to two 16-bit hex groups
    const v4Suffix = v6Str.match(/:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    let hasEmbeddedV4 = false;
    if (v4Suffix) {
      hasEmbeddedV4 = true;
      const o = [Number(v4Suffix[1]), Number(v4Suffix[2]), Number(v4Suffix[3]), Number(v4Suffix[4])];
      if (o.some(n => Number.isNaN(n) || n < 0 || n > 255)) {
        throw new Error(`GM_xmlhttpRequest 已拦截无效 IPv6: ${host}`);
      }
      const hi = ((o[0] << 8) | o[1]).toString(16);
      const lo = ((o[2] << 8) | o[3]).toString(16);
      v6Str = v6Str.slice(0, v4Suffix.index) + `:${hi}:${lo}`;
    }
    const halves = v6Str.split('::');
    if (halves.length > 2) {
      throw new Error(`GM_xmlhttpRequest 已拦截无效 IPv6: ${host}`);
    }
    const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
    const right = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
    const missing = 8 - (left.length + right.length);
    if ((halves.length === 1 && left.length !== 8) || (halves.length === 2 && missing < 0)) {
      throw new Error(`GM_xmlhttpRequest 已拦截无效 IPv6: ${host}`);
    }
    const fullGroups = halves.length === 2
      ? [...left, ...Array(missing).fill('0'), ...right]
      : left;
    const g = fullGroups.map(grp => parseInt(grp, 16));
    if (g.length !== 8 || g.some(n => Number.isNaN(n) || n < 0 || n > 0xffff)) {
      throw new Error(`GM_xmlhttpRequest 已拦截无效 IPv6: ${host}`);
    }
    const isUnspecified = g.every(n => n === 0);
    const isLoopback = g.slice(0, 7).every(n => n === 0) && g[7] === 1;
    const isUla = (g[0] & 0xfe00) === 0xfc00;
    const isLinkLocal = (g[0] & 0xffc0) === 0xfe80;
    const isSiteLocal = (g[0] & 0xffc0) === 0xfec0;
    const isIpv4Mapped = g.slice(0, 5).every(n => n === 0) && g[5] === 0xffff;
    const isIpv4Compat = g.slice(0, 6).every(n => n === 0) && (g[6] !== 0 || g[7] > 1);
    const isNat64 = g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
    if (hasEmbeddedV4 || isUnspecified || isLoopback || isUla || isLinkLocal || isSiteLocal || isIpv4Mapped || isIpv4Compat || isNat64) {
      throw new Error(`GM_xmlhttpRequest 已拦截私网/环回/映射 IPv6: ${host}`);
    }
  }
  return parsed.href;
}
