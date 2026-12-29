'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const { LINKS, LAUNCH_WINDOW_MS, findApp, keepStartMode, mac, readCurrentMode, recordLaunch, windows } = require('../server/launch.js');

const tempDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude launch test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const processes = (rows) => new Map(rows.map(([pid, ppid, startedAt, command]) => [pid, { pid, ppid, startedAt, command }]));

const MAC = processes([
  [1, 0, 0, '/sbin/launchd'],
  [100, 1, 1000, '/Applications/Claude.app/Contents/MacOS/Claude'],
  [200, 100, 2000, '/Applications/Claude.app/Contents/Frameworks/Claude Helper.app/Contents/MacOS/Claude Helper'],
  [300, 1, 1000, '/bin/zsh'],
]);

async function start(t, preferred, { mode, pid = 200, now = 6000, stateDir = tempDir(t) } = {}) {
  const dataDir = tempDir(t);
  if (mode) fs.writeFileSync(path.join(dataDir, 'claude_desktop_config.json'), JSON.stringify({ preferences: { sidebarMode: mode } }));
  const opened = [];
  const helpers = [];
  const platform = {
    isApp: mac.isApp,
    listProcesses: async () => MAC,
    startHelper: (options) => helpers.push(options),
    openLink: (url) => opened.push(url),
  };
  await keepStartMode(preferred, { platform, pid, now: () => now, dataDir, stateDir });
  return { opened, helpers, stateDir };
}

test('starts the helper and leaves a launch in the right mode alone', async (t) => {
  const { opened, helpers } = await start(t, 'chat', { mode: 'chat' });
  assert.deepEqual(opened, []);
  assert.equal(helpers.length, 1);
  assert.equal(helpers[0].app.pid, 100);
  assert.equal(fs.readFileSync(helpers[0].stateFile, 'utf8'), 'chat');
});

test('switches a launch that came up in the wrong mode', async (t) => {
  assert.deepEqual((await start(t, 'chat', { mode: 'epitaxy' })).opened, [LINKS.chat]);
  assert.deepEqual((await start(t, 'code', { mode: 'task' })).opened, [LINKS.code]);
  assert.deepEqual((await start(t, 'code')).opened, [LINKS.code]);
});

test('never switches an app that was already open', async (t) => {
  const late = await start(t, 'chat', { mode: 'epitaxy', now: 1000 + LAUNCH_WINDOW_MS + 1 });
  assert.deepEqual(late.opened, []);
  assert.equal(late.helpers.length, 1);
});

test('switches once per launch, and passes a changed preference on to helpers', async (t) => {
  const { opened, stateDir, helpers } = await start(t, 'chat', { mode: 'epitaxy' });
  const again = await start(t, 'code', { mode: 'chat', stateDir });
  assert.equal(opened.length, 1);
  assert.equal(again.opened.length, 0);
  assert.equal(fs.readFileSync(helpers[0].stateFile, 'utf8'), 'code');
});

test('does nothing outside Claude Desktop', async (t) => {
  const { opened, helpers } = await start(t, 'chat', { pid: 300 });
  assert.deepEqual([opened, helpers], [[], []]);
});

test('finds the app on Windows, where its child processes share its name', () => {
  const list = processes([
    [10, 4, 0, 'explorer.exe'],
    [20, 10, 1000, 'Claude.exe'],
    [30, 20, 2000, 'claude.exe'],
    [40, 30, 3000, 'node.exe'],
    [50, 60, 1000, 'node.exe'],
    [60, 1, 5000, 'claude.exe'], // reuses the id of a parent that has ended
  ]);
  assert.equal(findApp(list, 30, windows.isApp).pid, 20);
  assert.equal(findApp(list, 40, windows.isApp).pid, 20);
  assert.equal(findApp(list, 50, windows.isApp), null);
});

test('forgets earlier launches', (t) => {
  const dir = tempDir(t);
  assert.equal(recordLaunch({ pid: 1, startedAt: 10 }, 'chat', dir).first, true);
  assert.equal(recordLaunch({ pid: 1, startedAt: 10 }, 'chat', dir).first, false);
  assert.equal(recordLaunch({ pid: 1, startedAt: 20 }, 'chat', dir).first, true);
  assert.equal(fs.readdirSync(dir).length, 1);
});

test('copes with missing and broken settings', (t) => {
  const dir = tempDir(t);
  assert.equal(readCurrentMode(dir), null);
  fs.writeFileSync(path.join(dir, 'claude_desktop_config.json'), '{ broken');
  assert.equal(readCurrentMode(dir), null);
});

const HANDSHAKE = [
  { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
  { jsonrpc: '2.0', method: 'notifications/initialized' },
  { jsonrpc: '2.0', id: 1, method: 'tools/list' },
  { jsonrpc: '2.0', id: 2, method: 'resources/list' },
].map((message) => JSON.stringify(message) + '\n').join('');

test('completes the MCP handshake', () => {
  const { status, stdout } = spawnSync(process.execPath, [path.join(__dirname, '../server/index.js')], { input: HANDSHAKE, encoding: 'utf8' });
  const replies = stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(status, 0);
  assert.equal(replies[0].result.serverInfo.name, 'claude-launch');
  assert.deepEqual(replies[1].result, { tools: [] });
  assert.equal(replies[2].error.code, -32601);
});

// The whole path with real processes: a stand-in Claude app starts the installed
// extension, the person ends up in Code, and the app quits or is killed.
for (const signal of ['SIGTERM', 'SIGKILL']) {
  test(`sets the next start after the app ends with ${signal}`, { skip: process.platform !== 'darwin' }, async (t) => {
    const dir = tempDir(t);
    const exe = path.join(dir, 'Claude.app/Contents/MacOS/Claude');
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    fs.copyFileSync(process.execPath, exe); // macOS kills copies of its own binaries, such as /bin/sh
    fs.chmodSync(exe, 0o755);
    const dataDir = path.join(dir, 'data');
    const extension = path.join(dataDir, 'Claude Extensions', 'claude-launch');
    for (const part of ['server', 'manifest.json']) fs.cpSync(path.join(__dirname, '..', part), path.join(extension, part), { recursive: true });
    const settings = path.join(dataDir, 'claude_desktop_config.json');
    const saveMode = (mode) => fs.writeFileSync(settings, JSON.stringify({ preferences: { sidebarMode: mode } }), { mode: 0o600 });
    saveMode('chat'); // the launch itself is fine, so no real link is opened

    const app = spawn(exe, ['-e', `
      const server = require('node:child_process').spawn(${JSON.stringify(process.execPath)}, [${JSON.stringify(path.join(extension, 'server/index.js'))}], { stdio: ['pipe', 'ignore', 'inherit'] });
      server.stdin.write(${JSON.stringify(HANDSHAKE)});
    `], { env: { ...process.env, TMPDIR: dir }, stdio: ['ignore', 'ignore', 'pipe'] });
    let log = '';
    for await (const chunk of app.stderr) if ((log += chunk).includes('\n')) break;
    assert.match(log, /next start is set to chat\n/);

    saveMode('epitaxy');
    await sleep(300);
    assert.equal(readCurrentMode(dataDir), 'code'); // untouched while Claude is open
    app.kill(signal);
    const startPage = path.join(dataDir, 'stealth-relaunch');
    for (let i = 0; i < 100 && !fs.existsSync(startPage); i++) await sleep(50);
    assert.equal(readCurrentMode(dataDir), 'chat');
    assert.match(JSON.parse(fs.readFileSync(startPage, 'utf8')).navEntries[0].url, /mode=chat/);
    assert.equal(fs.statSync(settings).mode & 0o777, 0o600);
  });
}
