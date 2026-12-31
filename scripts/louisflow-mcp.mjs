#!/usr/bin/env node
/**
 * LouisFlow 零依赖 stdio MCP Server 包装脚本
 * 将标准 MCP JSON-RPC 2.0（tools/list、tools/call）转发至本地桥接服务 http://127.0.0.1:47321
 *
 * 使用示例（Codex / Claude Code / Cursor）：
 *   { "command": "node", "args": ["scripts/louisflow-mcp.mjs"] }
 */

import readline from 'node:readline';

const BRIDGE_URL = process.env.LOUISFLOW_BRIDGE_URL || 'http://127.0.0.1:47321';

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleRequest(req) {
  const { id, method, params } = req;

  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'louisflow-mcp', version: '0.1.0' },
      },
    });
    return;
  }

  if (method === 'notifications/initialized') {
    return;
  }

  if (method === 'tools/list') {
    try {
      const resp = await fetch(`${BRIDGE_URL}/tools`);
      const data = await resp.json();
      const tools = (data.tools || []).map((t) => ({
        name: t.name,
        description: t.description || '',
        inputSchema: t.inputSchema || {
          type: 'object',
          properties: Object.fromEntries(
            Object.entries(t.args || {}).map(([k, v]) => {
              const s = String(v);
              const type = s.startsWith('number')
                ? 'number'
                : s.startsWith('boolean')
                  ? 'boolean'
                  : 'string';
              return [k, { type }];
            })
          ),
        },
      }));
      send({ jsonrpc: '2.0', id, result: { tools } });
    } catch (err) {
      send({
        jsonrpc: '2.0',
        id,
        error: { code: -32000, message: `LouisFlow MCP bridge unavailable at ${BRIDGE_URL}: ${err.message}` },
      });
    }
    return;
  }

  if (method === 'tools/call') {
    const tool = params?.name;
    const args = params?.arguments || {};
    try {
      const resp = await fetch(`${BRIDGE_URL}/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool, args }),
      });
      const result = await resp.json();
      const content = [];
      const frames = Array.isArray(result?.data?.frames) ? result.data.frames : null;
      if (frames && frames.length > 0) {
        const summary = {
          ...result,
          data: {
            ...result.data,
            frames: frames.map((f) => ({ timeMs: f.timeMs, attachedAsImage: true })),
          },
        };
        content.push({ type: 'text', text: JSON.stringify(summary, null, 2) });
        for (const f of frames) {
          const raw = String(f.dataUrl || '');
          const m = raw.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
          if (m) {
            content.push({ type: 'image', mimeType: m[1], data: m[2] });
          }
        }
      } else {
        content.push({ type: 'text', text: JSON.stringify(result, null, 2) });
      }
      send({
        jsonrpc: '2.0',
        id,
        result: {
          content,
          isError: !result.ok,
        },
      });
    } catch (err) {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: `Bridge call failed: ${err.message}` }],
          isError: true,
        },
      });
    }
    return;
  }

  if (id !== undefined) {
    send({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const req = JSON.parse(trimmed);
    handleRequest(req);
  } catch {
    // ignore malformed input
  }
});
