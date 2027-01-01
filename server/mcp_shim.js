#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 ChingYangcloud & ChingYangAgent Contributors

/**
 * MCP Shim for ChingYangAgent
 * Bridges Node.js MCP invocations directly to Python MCP stdio server.
 */

const { spawn } = require('child_process');
const path = require('path');

const serverPy = path.join(__dirname, 'server.py');

const child = spawn('python', [serverPy, '--stdio'], {
  stdio: ['inherit', 'inherit', 'inherit'],
  windowsHide: true
});

child.on('error', (err) => {
  console.error('[mcp_shim] Failed to spawn python:', err);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  process.exit(code !== null ? code : (signal ? 1 : 0));
});
