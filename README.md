# Claude launch

Claude Desktop reopens in whichever mode you used last. This extension makes it always start in the mode you choose: Chat or Code. It works on macOS and Windows.

This is an unofficial project. It is not made or endorsed by Anthropic.

## Install

1. Download [claude-launch.mcpb](https://github.com/crucial-dev/claude-launch/releases/latest/download/claude-launch.mcpb). Double-click it, or drag it onto **Settings → Extensions** in Claude Desktop.
2. Set **Open in Code**: on starts Claude in Code, off starts it in Chat.
3. Make sure the extension is enabled, then quit Claude completely and reopen it. On a Mac, use Cmd+Q. On Windows, right-click the Claude icon near the clock and choose Quit.

To go back to Claude's normal behaviour, disable the extension.

## How it works

While Claude is open, a small helper waits in the background. When Claude quits, the helper sets the mode for the next start and then stops. Claude then opens in that mode straight away.

The helper changes two files in Claude's data folder, and only when they would open the wrong mode:

- `claude_desktop_config.json`: only the `sidebarMode` value.
- `stealth-relaunch`: the page Claude reopens. For Chat, the helper points it at a new chat. A Code session that Claude would reopen is kept if you chose Code.

The extension adds no tools to your chats.

## Limitations

- Claude has to quit for this to work. Closing the window leaves Claude running, so it comes back as you left it.
- In a few cases Claude can still open in the old mode and switch a moment later: if the computer lost power or shut down before the helper finished, and, for Chat, if Claude opens at login or while offline.
- These two files are not a documented part of Claude, so an update could change them. The extension then falls back to switching modes just after Claude opens.
- On Windows the helper is a hidden PowerShell process. Work computers that block PowerShell scripts will block it.

## Develop

    node --test
    npx @anthropic-ai/mcpb pack . claude-launch.mcpb

`server/after-quit.jxa.js` (macOS) and `server/after-quit.ps1` (Windows) do the same job and share one set of tests. To test the Windows one on a Mac, set `PWSH` to the path of a PowerShell 7 program.

## License

[MIT](LICENSE)
