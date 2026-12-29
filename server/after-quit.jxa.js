// macOS helper, run by osascript once the extension has stopped.
// Waits for Claude to quit, then sets the mode it will start in next time.
// after-quit.ps1 is the Windows version: keep the two in step.
//
// Arguments: app process id, preferred mode, state file, Claude's data folder.

const GRACE_SECONDS = 120;
const CHAT_PAGE = 'https://claude.ai/new?mode=chat&surface=chat';
const TEN_YEARS_MS = 10 * 365 * 24 * 60 * 60 * 1000;
const SIDEBAR_MODE = /("sidebarMode"\s*:\s*")([^"]*)"/g;

function modeOfSetting(value) {
  if (value === 'chat') return 'chat';
  return value === 'code' || value === 'epitaxy' ? 'code' : 'other';
}

function modeOfPage(url) {
  const path = String(url).replace(/^https:\/\/[^/]+/, '').replace(/[?#].*$/, '');
  if (/^\/(epitaxy|code|claude-code-desktop)(\/|$)/.test(path)) return 'code';
  return /^\/((new|chat|chats|recents|project|projects)(\/|$))?$/.test(path) || /^\/(chat|project)\//.test(path) ? 'chat' : 'other';
}

// Changes only the one value, so the rest of the file stays exactly as Claude wrote it.
function updateSettings(text, preferred) {
  const found = [...text.matchAll(SIDEBAR_MODE)];
  if (found.length !== 1) return { lastMode: null, text: null };
  const lastMode = modeOfSetting(found[0][2]);
  if (lastMode === preferred) return { lastMode, text: null };
  return { lastMode, text: text.replace(SIDEBAR_MODE, `$1${preferred === 'code' ? 'epitaxy' : 'chat'}"`) };
}

// Claude saves the page to reopen in this file when it quits, and deletes the file
// when it starts. Returns the new contents, or null to leave the file as it is.
function updateStartPage(text, preferred, lastMode, now) {
  let saved = null;
  try {
    saved = JSON.parse(text);
  } catch (error) {}
  const entry = saved && saved.navEntries && saved.navEntries[saved.navIndex];
  if (entry && modeOfPage(entry.url) === preferred) return null;

  if (preferred === 'code') {
    if (!entry) return null;
    delete saved.navEntries;
    delete saved.navIndex;
    return JSON.stringify(saved);
  }

  // Claude's page remembers its last mode by itself and would return to Code
  // from the default start page. An address with mode=chat prevents that.
  if (!entry && lastMode === 'chat') return null;
  const startPage = { navEntries: [{ url: CHAT_PAGE, title: '' }], navIndex: 0 };
  if (saved && !saved.userQuit) return JSON.stringify(Object.assign(saved, startPage)); // restarting for an update
  // Claude ignores a saved page older than 10 minutes, hence the date in the future.
  return JSON.stringify(Object.assign({ ts: now + TEN_YEARS_MS, navOnly: true, userQuit: true, reopenAfterQuit: true }, startPage));
}

function run([appPid, mode, stateFile, dataDir]) {
  ObjC.import('Foundation');
  ObjC.bindFunction('kill', ['int', ['int', 'int']]);
  const read = (file) => ObjC.unwrap($.NSString.stringWithContentsOfFileEncodingError(file, $.NSUTF8StringEncoding, null)) ?? null;
  const write = (file, text) => $(text).writeToFileAtomicallyEncodingError(file, true, $.NSUTF8StringEncoding, null);

  // Still open after this long: the extension was turned off or restarted, not Claude.
  const deadline = Date.now() + GRACE_SECONDS * 1000;
  while ($.kill(Number(appPid), 0) === 0) {
    if (Date.now() > deadline) return;
    delay(0.05);
  }

  const latest = (read(stateFile) || '').trim();
  const preferred = latest === 'chat' || latest === 'code' ? latest : mode;

  const settingsFile = `${dataDir}/claude_desktop_config.json`;
  const settings = updateSettings(read(settingsFile) || '', preferred);
  if (settings.text !== null) write(settingsFile, settings.text);

  const startPageFile = `${dataDir}/stealth-relaunch`;
  const startPage = updateStartPage(read(startPageFile), preferred, settings.lastMode, Date.now());
  if (startPage !== null) write(startPageFile, startPage);
}
