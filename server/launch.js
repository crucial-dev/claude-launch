'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');

const run = promisify(execFile);

// Claude installs extensions in <its data folder>/Claude Extensions/<extension>.
const DATA_DIR = path.resolve(__dirname, '..', '..', '..');

// The same links Claude Desktop's own menus use.
const LINKS = {
  chat: 'claude://claude.ai/new?surface=chat',
  code: 'claude://code/new',
};

// Extensions also start when they are installed, reconfigured or reloaded.
// Only a start this soon after the app's own launch counts as "opening Claude".
const LAUNCH_WINDOW_MS = 60_000;

const STATE_PREFIX = 'claude-launch.';
const POWERSHELL = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];

const mac = {
  isApp: (command) => /\/Contents\/MacOS\/Claude$/.test(command),

  async listProcesses() {
    const { stdout } = await run('/bin/ps', ['-axo', 'pid=,ppid=,lstart=,comm='], {
      env: { LC_ALL: 'C' }, // keeps lstart in a format Date.parse understands
      maxBuffer: 16 * 1024 * 1024,
    });
    return parseProcesses(stdout, /^\s*(\d+)\s+(\d+)\s+(\w+\s+\w+\s+\d+\s+[\d:]+\s+\d{4})\s+(.+?)\s*$/, Date.parse);
  },

  // The shell sleeps on a pipe this process holds open, so it wakes when this
  // process ends for any reason, and costs nothing until then.
  startHelper({ app, preferred, stateFile, dataDir }) {
    const script = path.join(__dirname, 'after-quit.jxa.js');
    const wait = 'read -r _; exec /usr/bin/osascript -l JavaScript "$@"';
    const helper = spawn('/bin/sh', ['-c', wait, 'sh', script, app.pid, preferred, stateFile, dataDir].map(String), {
      detached: true,
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    helper.on('error', () => {});
    helper.stdin.on('error', () => {});
    helper.stdin.unref();
    helper.unref();
  },

  openLink: (url) => run('/usr/bin/open', [url]),
};

const windows = {
  isApp: (command) => /^claude\.exe$/i.test(command),

  async listProcesses() {
    const query =
      'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,Name | Where-Object CreationDate | ' +
      "ForEach-Object { '{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(), $_.Name }";
    const { stdout } = await run('powershell.exe', [...POWERSHELL, '-Command', query], {
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
    return parseProcesses(stdout, /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/, Number);
  },

  // Windows ends a Node process's children along with it, so the script starts
  // itself again as an independent, hidden process.
  async startHelper({ app, preferred, stateFile, dataDir }) {
    const script = path.join(__dirname, 'after-quit.ps1');
    const args = ['-AppPid', app.pid, '-ServerPid', process.pid, '-Mode', preferred, '-StateFile', stateFile, '-DataDir', dataDir];
    await run('powershell.exe', [...POWERSHELL, '-File', script, ...args].map(String), { windowsHide: true });
  },

  openLink: (url) => run('powershell.exe', [...POWERSHELL, '-Command', `Start-Process '${url}'`], { windowsHide: true }),
};

const PLATFORMS = { darwin: mac, win32: windows };

function parseProcesses(output, pattern, parseTime) {
  const processes = new Map();
  for (const line of output.split('\n')) {
    const m = pattern.exec(line);
    if (m) processes.set(Number(m[1]), { ppid: Number(m[2]), startedAt: parseTime(m[3]), command: m[4] });
  }
  return processes;
}

/**
 * Walks up from `pid` to the Claude Desktop process that started it. On Windows
 * Claude's child processes share its name, so the highest one in a row is the app.
 */
function findApp(processes, pid, isApp) {
  let app = null;
  let childStartedAt = Infinity;
  const seen = new Set();
  while (processes.has(pid) && !seen.has(pid)) {
    seen.add(pid);
    const { ppid, startedAt, command } = processes.get(pid);
    if (startedAt > childStartedAt) break; // a reused process id, not the real parent
    if (isApp(command)) app = { pid, startedAt };
    else if (app) break;
    childStartedAt = startedAt;
    pid = ppid;
  }
  return app;
}

/**
 * Notes the preferred mode for this run of the app, where helpers look it up.
 * `first` is true only for the first call since the app started.
 */
function recordLaunch(app, preferred, dir = os.tmpdir()) {
  const name = `${STATE_PREFIX}${app.pid}.${app.startedAt}`;
  const stateFile = path.join(dir, name);
  let first = true;
  try {
    fs.writeFileSync(stateFile, preferred, { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    first = false;
    fs.writeFileSync(stateFile, preferred);
  }
  for (const other of fs.readdirSync(dir)) {
    if (other.startsWith(STATE_PREFIX) && other !== name) fs.rmSync(path.join(dir, other), { force: true });
  }
  return { first, stateFile };
}

/** The mode Claude is showing: 'chat', 'code', 'other', or null if unknown. */
function readCurrentMode(dataDir) {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(dataDir, 'claude_desktop_config.json'), 'utf8'));
    const mode = config.preferences?.sidebarMode;
    if (mode === undefined) return null;
    if (mode === 'chat') return 'chat';
    return mode === 'code' || mode === 'epitaxy' ? 'code' : 'other';
  } catch {
    return null;
  }
}

/**
 * Starts the helper that sets the mode for the next launch once Claude quits.
 * If this launch still came up in the wrong mode (the first one after
 * installing, or after a power cut), switches it now.
 */
async function keepStartMode(preferred, deps = {}) {
  const platform = { ...PLATFORMS[process.platform], ...deps.platform };
  const { pid = process.pid, now = Date.now, dataDir = DATA_DIR, stateDir = os.tmpdir() } = deps;

  const app = findApp(await platform.listProcesses(), pid, platform.isApp);
  if (!app) return 'skipped: not started by Claude Desktop';

  const { first, stateFile } = recordLaunch(app, preferred, stateDir);
  await platform.startHelper({ app, preferred, stateFile, dataDir });

  const ready = `next start is set to ${preferred}`;
  const justOpened = first && now() - app.startedAt <= LAUNCH_WINDOW_MS;
  if (!justOpened || readCurrentMode(dataDir) === preferred) return ready;
  await platform.openLink(LINKS[preferred]);
  return `${ready}; switched this one too`;
}

module.exports = { LINKS, LAUNCH_WINDOW_MS, findApp, keepStartMode, mac, parseProcesses, readCurrentMode, recordLaunch, windows };
