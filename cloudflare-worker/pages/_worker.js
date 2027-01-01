// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 ChingYangcloud & ChingYangAgent Contributors

/**
 * Page Sync Hub - Cloudflare Pages Function (_worker.js)
 *
 * Forwards /, /sync, /events, /api/* directly to the SyncHub Durable Object hosted by
 * Worker "your-sync-hub" (single source of truth for dashboard HTML and relay APIs).
 */

export default {
  async fetch(request, env) {
    try {
      if (!env.SYNC_HUB) {
        return new Response(JSON.stringify({ success: false, error: "SYNC_HUB binding not configured" }), {
          status: 500,
          headers: { "Content-Type": "application/json; charset=utf-8" },
        });
      }

      const id = env.SYNC_HUB.idFromName("global-sync-hub");
      const stub = env.SYNC_HUB.get(id);
      return await stub.fetch(request);
    } catch (err) {
      return new Response(JSON.stringify({ success: false, error: err?.message || String(err) }), {
        status: 500,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    }
  },
};
