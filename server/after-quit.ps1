# Windows helper. Waits for Claude to quit, then sets the mode it will start in
# next time. after-quit.jxa.js is the macOS version: keep the two in step.
# Must run in Windows PowerShell 5.1, which every supported Windows has.

param(
  [Parameter(Mandatory = $true)][int]$AppPid,
  [Parameter(Mandatory = $true)][int]$ServerPid,
  [Parameter(Mandatory = $true)][ValidateSet('chat', 'code')][string]$Mode,
  [Parameter(Mandatory = $true)][string]$StateFile,
  [Parameter(Mandatory = $true)][string]$DataDir,
  [switch]$Background
)

$ErrorActionPreference = 'Stop'

if (-not $Background) {
  Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList @(
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"",
    '-AppPid', $AppPid, '-ServerPid', $ServerPid, '-Mode', $Mode,
    '-StateFile', "`"$StateFile`"", '-DataDir', "`"$DataDir`"", '-Background'
  )
  exit
}

$GraceSeconds = 120
$TenYearsMs = 10 * 365 * 24 * 60 * 60 * 1000
$StartPage = '"navEntries":[{"url":"https://claude.ai/new?mode=chat&surface=chat","title":""}],"navIndex":0'
$SidebarMode = [regex]'("sidebarMode"\s*:\s*")([^"]*)"'

function Get-SettingMode([string]$Value) {
  if ($Value -ceq 'chat') { return 'chat' }
  if ($Value -ceq 'code' -or $Value -ceq 'epitaxy') { return 'code' }
  return 'other'
}

function Get-PageMode([string]$Url) {
  $path = $Url -replace '^https://[^/]+', '' -replace '[?#].*$', ''
  if ($path -cmatch '^/(epitaxy|code|claude-code-desktop)(/|$)') { return 'code' }
  if ($path -cmatch '^/((new|chat|chats|recents|project|projects)(/|$))?$' -or $path -cmatch '^/(chat|project)/') { return 'chat' }
  return 'other'
}

function Read-Text([string]$Path) {
  if (Test-Path -LiteralPath $Path) { return [IO.File]::ReadAllText($Path) }
  return ''
}

function Save-Text([string]$Path, [string]$Text) {
  $temp = "$Path.$PID.tmp"
  [IO.File]::WriteAllText($temp, $Text, (New-Object Text.UTF8Encoding $false))
  try {
    if (Test-Path -LiteralPath $Path) { [IO.File]::Replace($temp, $Path, [NullString]::Value) }
    else { [IO.File]::Move($temp, $Path) }
  } finally {
    if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp }
  }
}

$app = Get-Process -Id $AppPid -ErrorAction SilentlyContinue
$server = Get-Process -Id $ServerPid -ErrorAction SilentlyContinue
if ($server) { $server.WaitForExit() }
# Still open after this long: the extension was turned off or restarted, not Claude.
if ($app -and -not $app.WaitForExit($GraceSeconds * 1000)) { exit }

$latest = (Read-Text $StateFile).Trim()
if ($latest -ceq 'chat' -or $latest -ceq 'code') { $Mode = $latest }

# Change only the one value, so the rest of the file stays exactly as Claude wrote it.
$settingsFile = Join-Path $DataDir 'claude_desktop_config.json'
$settings = Read-Text $settingsFile
$found = $SidebarMode.Matches($settings)
$lastMode = $null
if ($found.Count -eq 1) {
  $lastMode = Get-SettingMode $found[0].Groups[2].Value
  if ($lastMode -ne $Mode) {
    $value = if ($Mode -eq 'code') { 'epitaxy' } else { 'chat' }
    Save-Text $settingsFile ($SidebarMode.Replace($settings, ('${1}' + $value + '"')))
  }
}

# Claude saves the page to reopen in this file when it quits, and deletes the file when it starts.
$startPageFile = Join-Path $DataDir 'stealth-relaunch'
$saved = $null
try { $saved = Read-Text $startPageFile | ConvertFrom-Json } catch { }
$page = $null
if ($saved -and $saved.navEntries -and $null -ne $saved.navIndex) { $page = @($saved.navEntries)[$saved.navIndex].url }
if ($page -and (Get-PageMode $page) -eq $Mode) { exit }

if ($saved) {
  $saved.PSObject.Properties.Remove('navEntries')
  $saved.PSObject.Properties.Remove('navIndex')
}

if ($Mode -eq 'code') {
  if ($page) { Save-Text $startPageFile ($saved | ConvertTo-Json -Depth 20 -Compress) }
  exit
}

# Claude's page remembers its last mode by itself and would return to Code from
# the default start page. An address with mode=chat prevents that.
if (-not $page -and $lastMode -eq 'chat') { exit }
if ($saved -and -not $saved.userQuit) {
  # Restarting for an update: keep the window details Claude saved.
  $json = $saved | ConvertTo-Json -Depth 20 -Compress
  Save-Text $startPageFile ($json.Substring(0, $json.Length - 1) + ',' + $StartPage + '}')
} else {
  # Claude ignores a saved page older than 10 minutes, hence the date in the future.
  $ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + $TenYearsMs
  Save-Text $startPageFile ('{"ts":' + $ts + ',"navOnly":true,"userQuit":true,"reopenAfterQuit":true,' + $StartPage + '}')
}
