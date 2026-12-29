'use strict';

// Runs the same cases through both helpers: the macOS one with osascript, and the
// Windows one with PowerShell. Set PWSH to a PowerShell path to run it off Windows.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const MISSING_PID = 99999999;
const server = (file) => path.join(__dirname, '../server', file);
const powershell = process.env.PWSH || (process.platform === 'win32' && 'powershell.exe');
const HELPERS = {
  macOS: process.platform === 'darwin' && ((mode, state, dir) =>
    spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', server('after-quit.jxa.js'), MISSING_PID, mode, state, dir].map(String), { encoding: 'utf8' })),
  Windows: powershell && ((mode, state, dir) =>
    spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', server('after-quit.ps1'),
      '-AppPid', MISSING_PID, '-ServerPid', MISSING_PID, '-Mode', mode, '-StateFile', state, '-DataDir', dir, '-Background'].map(String), { encoding: 'utf8' })),
};

const settingsWith = (mode) => `{\n  "note": "caf\u00e9 \\"sidebarMode\\" 1.0",\n  "preferences": {\n    "a": 1.50,\n    "sidebarMode": "${mode}",\n    "when": "2026-11-05T16:10:48.609Z"\n  }\n}\n`;
const CHAT = 'https://claude.ai/chat/0b1c';
const CODE = 'https://claude.ai/epitaxy/local_1';
const START = 'https://claude.ai/new?mode=chat&surface=chat';
const quitOn = (url) => ({ ts: 1, navOnly: true, userQuit: true, reopenAfterQuit: true, navEntries: [{ url, title: '' }], navIndex: 0 });
const updateOn = (...urls) => ({ ts: 5, windowVisible: false, windowSpaceId: 'x', navEntries: urls.map((url) => ({ url, title: 't' })), navIndex: urls.length - 1 });

// `page` is the start page file after the helper ran: undefined for none, 'same' for untouched.
const CASES = [
  { name: 'Chat: was in Code', mode: 'chat', was: 'epitaxy', now: 'chat', page: START },
  { name: 'Chat: quit from a Code session', mode: 'chat', was: 'epitaxy', saved: quitOn(CODE), now: 'chat', page: START },
  { name: 'Chat: was in Cowork', mode: 'chat', was: 'task', now: 'chat', page: START },
  { name: 'Chat: was in Chat', mode: 'chat', was: 'chat', now: 'chat', page: undefined },
  { name: 'Chat: update restart from Code', mode: 'chat', was: 'epitaxy', saved: updateOn(CHAT, CODE), now: 'chat', page: START, keeps: { ts: 5, windowVisible: false, windowSpaceId: 'x' } },
  { name: 'Chat: update restart from a chat', mode: 'chat', was: 'chat', saved: updateOn(CODE, CHAT), now: 'chat', page: 'same' },
  { name: 'Code: was in Chat', mode: 'code', was: 'chat', now: 'epitaxy', page: undefined },
  { name: 'Code: quit from a Code session', mode: 'code', was: 'epitaxy', saved: quitOn(CODE), now: 'epitaxy', page: 'same' },
  { name: 'Code: older name for Code', mode: 'code', was: 'code', now: 'code', page: undefined },
  { name: 'Code: update restart from a chat', mode: 'code', was: 'chat', saved: updateOn(CHAT), now: 'epitaxy', page: null, keeps: { ts: 5, windowVisible: false, windowSpaceId: 'x' } },
  { name: 'a preference changed later wins', mode: 'code', latest: 'chat', was: 'epitaxy', now: 'chat', page: START },
  { name: 'broken start page file', mode: 'chat', was: 'epitaxy', saved: '{ broken', now: 'chat', page: START },
];

for (const [platform, helper] of Object.entries(HELPERS)) {
  const sandbox = (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude launch test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return { dir, settings: path.join(dir, 'claude_desktop_config.json'), startPage: path.join(dir, 'stealth-relaunch'), state: path.join(dir, 'state') };
  };
  const run = (...args) => {
    const { status, stderr } = helper(...args);
    assert.equal(stderr, '');
    assert.equal(status, 0);
  };

  for (const c of CASES) {
    test(`${platform}: ${c.name}`, { skip: !helper }, (t) => {
      const { dir, settings, startPage, state } = sandbox(t);
      const saved = typeof c.saved === 'object' ? JSON.stringify(c.saved) : c.saved;
      fs.writeFileSync(settings, settingsWith(c.was));
      if (saved) fs.writeFileSync(startPage, saved);
      if (c.latest) fs.writeFileSync(state, c.latest);
      const before = Date.now();
      run(c.mode, state, dir);

      assert.equal(fs.readFileSync(settings, 'utf8'), settingsWith(c.now)); // nothing else changed
      const after = fs.existsSync(startPage) ? fs.readFileSync(startPage, 'utf8') : undefined;
      if (c.page === undefined || c.page === 'same') return assert.equal(after, saved);
      const page = JSON.parse(after);
      if (c.page === null) assert.equal('navEntries' in page || 'navIndex' in page, false);
      else assert.deepEqual([page.navEntries, page.navIndex], [[{ url: c.page, title: '' }], 0]);
      if (c.keeps) for (const [key, value] of Object.entries(c.keeps)) assert.deepEqual(page[key], value);
      else assert.ok(page.userQuit && page.reopenAfterQuit && page.navOnly && page.ts > before);
      assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
    });
  }

  test(`${platform}: leaves settings it does not recognise alone`, { skip: !helper }, (t) => {
    const { dir, settings, state } = sandbox(t);
    run('code', state, dir);
    assert.deepEqual(fs.readdirSync(dir), []);
    for (const text of ['{ "preferences": {} }', '{ broken', '{"a":{"sidebarMode":"chat"},"preferences":{"sidebarMode":"chat"}}']) {
      fs.writeFileSync(settings, text);
      run('code', state, dir);
      assert.equal(fs.readFileSync(settings, 'utf8'), text);
    }
  });
}
