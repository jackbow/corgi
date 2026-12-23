# Corgi <picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/tals/corgi/3a9d723dc864fc924d23c960d920c449313c3716/corgi-dark.svg"><img src="https://raw.githubusercontent.com/tals/corgi/3a9d723dc864fc924d23c960d920c449313c3716/corgi-light.svg" alt="Corgi's corgi, wagging its tail"></picture>

**English** · [简体中文](README.zh.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Русский](README.ru.md)

Terminal multiplexer for humans (and agents). Powered by
[Ghostty](https://github.com/ghostty-org/ghostty), inspired by
[herdr](https://github.com/herdrdev/herdr).

[![Corgi with Claude Code and Codex running side by side](https://corgi.computer/images/hero.gif)](https://corgi.computer)

## How this fork differs from upstream

Review recent work with `corgi inbox [--workspace ID] [--limit N] [--json]` or press I in Automations (Cmd+Option+A). The inbox shows tracked outcomes and recent chats, elapsed task time, available evidence and conversation usage. Cold input estimates exclude output and discounts. Enter resumes the selected chat without sending a prompt. Commands are never replayed.

`corgi message --fork pane:ID "question" --wait` asks in a separate conversation and reports its pane for follow-ups.

This fork extends [tals/corgi:main](https://github.com/tals/corgi/tree/main)
with the workflows below. See [corgi-changes.md](corgi-changes.md) for the detailed
feature list and behavior changes.

- **GitHub PR viewer:** click PR links for details or Option-click for a direct
  diff. The header shows the author beside the PR status. Esc closes the PR viewer. Chat links prefetch basic metadata; the overview shows merge blockers,
  and the Stack tab shows the current PR’s position, counting from the base.
  Discussion and individual CI checks load when opened. Use the viewer to
  inspect checks, reviews, discussions, and stacked PRs, retry failed checks,
  and mark ready, approve (Shift+A), or merge. Reviewers shows your GitHub review first and
  disables approval once approved. Reply to review threads, post PR comments, and send
  comments to the agent with file, line, and code context.
  Detaching cancels pending GitHub requests so they do not hold up the shell.
- **Conversation PR lists and search:** collect links from user and agent
  messages, including later mentions by number. Cmd+Ctrl+G toggles a resizable
  list between workspace navigation and the conversation, with repository
  grouping, sorting, cached titles and relative timestamps, and folded merged PRs. Visibility
  is saved per conversation. Cmd+K searches chat history across workspaces, with working chats first, open chats sorted by last activity, and closed chats in gray. Ctrl+R lists each open chat once, most recently viewed first. Cmd+Left/Right goes back or forward across workspaces, skipping closed, sleeping and archived chats.
- **Code colors:** diffs, file panes, and chat code blocks share Shiki highlighting, with
  VS Code Dark+ (default), VS Code Light+, and Terminal palettes in Settings.
  Preview both backgrounds, save or cancel, and recolor open views immediately.
- **Diff viewing:** local and PR diffs open fullscreen, with Cmd+Shift+Enter
  switching to pane mode. Choose a repo or subfolder on the selected machine.
  Resize, hide, search, expand, or collapse the file
  tree; use the draggable change minimap in full-file views. Fullscreen views capture
  mouse input, disable hidden workspace and agent hit targets, and suppress background hover cards. Tests start hidden
  (`t` toggles them). **My files** (`m`) filters to your team. Both controls show
  counts and **All files** shows how many files remain visible. Set
  `~/.config/corgi/review-team.json` to
  `{"team":"@org/team","workspace":"/path/to/checkouts"}` for local ownership
  and PR diffs. `Z` toggles full-file context. PR diffs support refresh,
  stale indicators, and reopening with Cmd+Shift+B, retaining navigation and notes.
- **CLI and task orchestration:** compact `list`/`ls` output, detailed
  `list --tree` and `get`, consistent session-name targeting, tracked command
  and helper-agent runs, task-aware waits, and queued or steering messages.
  `run --hidden` creates helpers outside the desktop and phone views, with
  the same CLI controls and parent completion notifications. Codex helper tasks
  track the first turn across session-title discovery. Child waits return when
  there is no pending work. Foreground waits retain command results through pane
  cleanup and reconnect after live reload. Interrupting a wait leaves work running.
- **Compact viewer:** conversations start directly beside or below the sidebar
  without a tab bar. Switch through the sidebar or existing keyboard shortcuts.
- The clickable bottom ribbon opens viewer tools. Cmd+Shift+/ toggles it. Cmd+Option+A opens **Automations** anywhere to check schedules or open a brief. The popup fits the available jobs, including the Friday wiki cleanup. Standalone Codex tasks such as automated PR reviews default to “Approve for me” unless their launcher selects a permission mode or profile.
- **Codex titles:** Corgi supports renaming from an empty composer with a wrapped status line.
- **Conversation handoffs:** Claude and Codex save a side-chat recap with decisions, rationale, verification and next steps before idle cache expiry. Opening an expired chat with a summary shows a wider Markdown dialog with conversation token counts and estimated input costs beside the footer actions. The conversation hover also shows its cold input cost. Enter or Esc dismisses it for this visit. C clears that summary permanently. F starts fresh with the summary. Click another sidebar chat to switch, or click the conversation behind the dialog to read it. Excerpt-only chats open directly.
- **Conversation search:** `corgi rg --tools -F 'bun test'` searches messages
  and tool history. `rg` and `grep` share the same options and private cache.
- **Resume search:** agent-launched helpers are hidden by default. In the
  expanded Cmd+T Resume list, press Ctrl+G to include or hide them.
- **Workspace and agent navigation:** move tabs between workspaces, keep tab
  and agent ordering aligned, and switch agent scope within Dual or Unified View with Cmd+Shift+A.
  Workspace status and unlabeled CPU and memory readings share one line.
  Cmd+Shift+E toggles recent activity sorting with working agents first.
  Drag conversations or group headers using stationary drop highlights:
  white separators move, conversation names group, and release snaps into place.
  Hidden helpers stay out of the list while conversations move.
  Named subgroups use rounded boxes with instant folding and the same age colors
  as conversations. Their context menu can move the whole subgroup to another
  workspace.
  Live and Archive tabs switch the chat list; archive or restore chats from
  their menus. Archives stay within the workspace and survive closed panes.
  Terminal splits reuse their source's group. Group timestamps follow the newest
  child message. The CLI manages groups and launches helpers into them.
  Archived conversations restore at a clean prompt with a resume hint.
  Sleeping agents show their last chat message's age, fading from green to gray.
  New Claude Code tabs open directly into a fresh conversation even when
  Claude's agent view is set as the default.
- **Phone access and notifications:** a paired Tailscale phone app with
  conversation history, terminal control, agent management, launch profiles,
  separate chat/workspace archives, status sorting, collapsible subgroups, one stale-time list ranking subgroups by their newest chat,
  and web push. macOS alerts show conversation titles and previews
  and open the originating conversation when clicked.
- **Recovery and development polish:** ordered asynchronous recovery saves,
  retained local task and notification state across upstream migrations,
  portable development helpers with explicit SSH destinations, and fixes for
  resource-history and native-buffer crashes.

To use these additions, build this checkout via [Development](#development).
The installer below installs upstream releases.

## Install

macOS (Apple Silicon) or Linux (amd64 or arm64):

```sh
curl -fsSL https://corgi.computer/install.sh | bash
```

Run `corgi` in your project directory, choose a shortcut preset, and click
**New** to start an agent.

Press your prefix (Ctrl+B by default), then `?` for shortcuts. Choose
**Detach** in that menu to leave agents running; run `corgi` to reconnect.

See the [documentation](docs/reference.md) for setup, workspaces and troubleshooting.

Corgi and its installer support English, 简体中文, 日本語, 한국어 and русский.
Change the language in **Corgi setup → Language**.

## Agents

Run `agy`, `claude`, `codex`, `pi`, `opencode` or `omp` in any pane. Corgi detects them automatically. It installs reporting hooks for Google Antigravity, Claude Code and Codex, and an extension for Pi and Oh My Pi. OpenCode needs no setup. Codex asks you to trust the hooks once, in `/hooks`.

|                                      | Claude Code | Codex | Pi  | OpenCode | Oh My Pi | Google Antigravity |
| ------------------------------------ | :---------: | :---: | :-: | :------: | :------: | :----------------: |
| Status: ▶ working ● needs you ● done |      ✓      |   ✓   |  ✓  |    ✓     |    ✓     |         ✓          |
| Activity summaries                   |      ✓      |   ✓   |  ✓  |    ✓     |    ✓     |         ✓          |
| Subagents                            |      ✓      |   ✓   |  ✓  |    ✓     |    ✓     |  Direct children   |
| Context, tokens and rate limits      |      ✓      |   ✓   |  ✓  |    ✓     |    ✓     |    Tokens only     |
| Rename and fork                      |      ✓      |   ✓   |  ✓  |    ✓     |    ✓     |         ✓          |
| Resume after a crash or reboot       |      ✓      |   ✓   |  ✓  |    ✓     |    ✓     |         ✓          |
| Multiple accounts                    |      ✓      |   ✓   |  ✓  | Built-in | Built-in |         —          |

## Scripting

Control the running session from any shell. Use `--json` for JSON output,
IDs from `corgi list` to target panes, or `current` for the pane you're in.

```sh
corgi list
corgi tab new --workspace 1 --command 'bun run dev'
corgi pane split current --right --command codex
corgi message 3 'run the tests'
corgi pane read 3 --lines 50
```

`corgi --help` lists the common commands and `corgi help --all` every one;
`corgi --skill` prints instructions for agents.

## Uninstall

```sh
curl -fsSL https://corgi.computer/install.sh | bash -s uninstall
```

## Development

Install [Bun](https://bun.sh), then run:

```sh
./go.ts
```

`go.ts` downloads the [pinned Zig toolchain](AGENTS.md#zig-toolchain), builds
and starts Corgi. Later runs reload changed builds while preserving panes.
See [HACKING.md](HACKING.md) for the development workflow and architecture.

## Acknowledgements

- [Ghostty](https://ghostty.org) and [Kitty](https://sw.kovidgoyal.net/kitty/):
  for their terminal emulation and graphics work.
- [herdr](https://github.com/herdrdev/herdr): Corgi's main inspiration. We
  borrow many of their ideas.
- [Pi](https://github.com/earendil-works/pi): we use its
  [pi-tui](https://github.com/earendil-works/pi/tree/main/packages/tui) library.
- [Bun](https://bun.sh): Corgi's TypeScript runtime.

Corgi would not have been possible without the support of our early testers and
contributors:
[Max Bittker](https://x.com/MaxBittker),
[Aaron Blakeman](https://github.com/ablakeman),
[Kai Johnson](https://github.com/sirkaiserkai),
[Luke Alonso](https://github.com/lukealonso),
[Keith Adams](https://pebblebed.com/team/keith-adams) and
[Roland Huß](https://ro14nd.de).

## License

Corgi is released under the [MIT License](LICENSE).

The notification sounds in [`assets/sounds/`](assets/sounds/) come unchanged
from herdr and stay under herdr's
[Apache License 2.0](assets/sounds/LICENSE); see
[their README](assets/sounds/README.md).

`corgi licenses` prints these together with the licenses of the other
software Corgi includes, listed in [`assets/licenses.txt`](assets/licenses.txt).
