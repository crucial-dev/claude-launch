'use strict';

// Claude Desktop starts every enabled extension as an MCP server when it opens.
// This one offers no tools: it completes the handshake, then looks after the start mode.

const readline = require('node:readline');
const { keepStartMode } = require('./launch.js');
const { version } = require('../manifest.json');

const preferred = process.env.CLAUDE_LAUNCH_OPEN_IN_CODE === 'true' ? 'code' : 'chat';

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const log = (text) => process.stderr.write(`[claude-launch] ${text}\n`);

const requests = {
  initialize: (params) => ({
    protocolVersion: params?.protocolVersion ?? '2025-06-18',
    capabilities: { tools: {} },
    serverInfo: { name: 'claude-launch', version },
  }),
  ping: () => ({}),
  'tools/list': () => ({ tools: [] }),
};

function handle(message) {
  if (message.method === 'notifications/initialized') {
    keepStartMode(preferred).then(log, (error) => log(`failed: ${error.message}`));
    return;
  }
  if (message.id === undefined || message.method === undefined) return;
  const respond = requests[message.method];
  if (respond) send({ id: message.id, result: respond(message.params) });
  else send({ id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } });
}

readline
  .createInterface({ input: process.stdin })
  .on('line', (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      log('ignored a line that is not JSON');
      return;
    }
    handle(message);
  })
  .on('close', () => process.exit(0));
