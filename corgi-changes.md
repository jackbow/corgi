# Corgi changes

Review recent work with `corgi inbox [--workspace ID] [--limit N] [--json]` or press I in Automations (Cmd+Option+A). The inbox shows tracked outcomes and recent chats, elapsed task time, available evidence and conversation usage. Cold input estimates exclude output and discounts. Enter resumes the selected chat without sending a prompt. Commands are never replayed.

- `corgi rg` is an alias for `corgi grep`. Both skip decoding cached messages and tool output when a case-sensitive literal is absent.

- `corgi message --fork TARGET "question"` forks an agent pane, waits for a distinct provider session before delivering the first question, and reports the child pane for ordinary follow-ups. Add `--wait` to collect the response.

Application changes added during development.

## Compact viewer

- The tab bar and its add button are removed. Panes start directly below a top-docked sidebar, or at the first row with a left sidebar. Use the sidebar or existing keyboard shortcuts to select conversations and create tabs. Split docking continues to use pane edges.
- Cmd+T Resume hides helpers Corgi knows were launched by another agent. Ctrl+G in the expanded Resume list toggles their inclusion for that launcher session.
- Workspace rows show CPU and memory values beside agent status, without letter prefixes or tool totals.
- Cmd+Shift+E toggles recent activity ordering in the sidebar. Working agents come first, followed by the most recent conversations. Toggling again restores the previous ordering.

## Code colors

- Diffs, file panes, and chat code blocks share bundled Shiki grammars and VS Code Dark+ (the default), VS Code Light+, and Terminal palettes. Settings previews the same diff and chat sample on palette and Corgi backgrounds; Enter/Save confirms, Cancel/Escape restores the saved choice. `code_palette` and `code_background` live in `config.json`, independently of the application theme.
- Highlighting runs in one lazy worker per viewer, leaving pending code readable as plain text. Separate diff-side grammar states include folded lines and reset at missing remote context; loading full context rebuilds colors. Existing size and line-length limits remain. Terminal uses yellow functions and readable italic comments.
- Diff word highlights remain visible on the focused row; selection and search take precedence. Token colors and bold, italic and underline styles survive terminal rendering.
- Viewer revision `2de8732b5be8` adds the preferences; older readers ignore the config keys and missing or unknown values default to Dark+ with its background enabled.
- [Verification notes](docs/code-highlighting.md) record latency, scrolling, memory and binary-size measurements, offline checks, and outstanding visual checks.

The bottom ribbon shows tool shortcuts and opens each tool on click. Cmd+Shift+/ toggles the ribbon. Cmd+Option+A opens a centered Automations popup with upcoming runs, recent results, and the latest conversations in briefs. The popup fits the available jobs, including the Friday wiki cleanup. Standalone Codex tasks such as automated PR reviews default to “Approve for me” unless their launcher selects a permission mode or profile.

## Conversation archive

- Codex typed rename recognizes an empty composer above a wrapped status line.
- Selecting an expired Claude or Codex chat in the sidebar or Resume shows its saved summary as Markdown in a dialog about two-thirds of the pane width. The Resume and Start fresh footer buttons show their conversation tokens above baseline and their estimated standard uncached input costs, including the baseline (33,000 Claude or 21,200 Codex). Fresh assumes the same model and estimates one token per four summary bytes. The hover also shows the conversation tokens and cold cost. Estimates exclude output and billing discounts. Click the footer actions or use Enter or Esc to dismiss for this visit, C to permanently clear this summary, or F to start fresh with it. New summaries still appear. R resumes the original chat when it needs opening or waking. Clicking a different sidebar chat switches immediately. Clicking or scrolling the pane outside the dialog uncovers the conversation. A dormant pane with a handoff waits for Resume chat before waking. Detailed handoffs preserve decisions, rationale, verification, exact references, and outstanding work. Visible idle agents request it in a separate fork at minute 59 or 29, or earlier at high context pressure. Chats with only a transcript excerpt open directly.

- Each workspace has Live and Archive tabs above the conversation list. Archive replaces the live list with that workspace's archived chats, including closed sessions; switching workspaces shows the selected workspace's archive.
- A chat's menu offers Archive chat or Restore chat. Archiving preserves its terminal, running process, and subgroup membership. Opening a closed archived chat resumes it with its saved account. Restoring a closed chat brings it back asleep in the live list.
- State revision `b6541d23de07` persists archive identities, names, folders, accounts, and timestamps through recovery and live handoff. Older state starts with an empty archive.

## Conversation subgroups

- Right-click a subgroup and choose **Move subgroup to workspace…** to move its conversations together. The subgroup keeps its name and fold state. Split panes outside the subgroup stay in the source workspace.

- Moving a conversation keeps hidden helpers out of the list while the viewer refreshes.

- Subgroups use rounded boxes with the name, fold chevron, and newest message age in the top border, matching the repository groups in Conversation PRs. The age follows the same color scale as individual conversations. Folding and unfolding update immediately without fading or sliding the list.
- Dragging keeps conversations stationary: a white highlighted bottom separator marks a move, and a highlighted conversation name or subgroup header marks grouping. Release snaps into place without a hover delay. Group headers can be dragged to move the whole group, folded or expanded; clicking still folds. Members of the same subgroup always reorder. Right-click subgroup headers to rename, fold, or ungroup them without stopping processes.
- Conversation order within a split tab persists after a drop without rearranging the terminal splits.
- Terminal splits, including Cmd+D, automatically group the source and new pane, reusing the source's existing subgroup. New shells appear in the agent list once they start an agent. Groups retain names, membership, and folded state across recovery and live handoff, and show the newest child message's age.
- `corgi group list/create/add/remove/rename/move/fold/unfold/ungroup` manages workspace-scoped groups. `group move ID --before PANE` or `--before-group ID` moves a whole group; omit the destination to put it last. `corgi run` inherits its caller's subgroup; `--group ID|NAME` selects an existing ID or finds/creates a named group, so agents can organize their own helpers. `corgi --skill` documents the workflow.
- Saved-state revision `13f9ef8ac71a` retains empty groups' positions; older readers ignore the position and keep the groups.

## Archived workspace restore

- Restoring an archived pane moves its saved screen into scrollback and opens a clean shell prompt, so the resume command no longer overlaps the old agent UI. Staged commands show a **Press Enter to resume** hint.

## Diff viewer defaults

- Drag the fullscreen file tree's vertical divider to resize it. The tree toolbar can expand or collapse every directory.
- PR diffs remain the conversation's active diff when hidden, so Cmd+Shift+B closes and reopens the same view. **Refresh** (`r`) loads the latest revisions while retaining navigation and notes; failed refreshes retain the displayed diff. Open PR diffs check their head and base once a minute and show **stale** when either changes.
- `z` or the clickable **files** hint hides and shows the file tree. With the tree focused, `/` filters file paths; Up/Down choose a match, Enter opens it, and Escape clears the filter. `/` in the diff still searches its contents.
- Full-file views show a clickable, draggable minimap with red deletion marks, green addition marks, and a viewport indicator. Grabbing the viewport preserves its position under the pointer; dragging beyond either end clamps to the file's bounds. The map follows wrapped rows, comments, and unified or split layouts.
- Local and PR diffs open fullscreen. Cmd+Shift+Enter toggles between fullscreen and a pane beside the agent. Fullscreen diffs and PR details capture mouse input, preventing hidden workspace/agent navigation and background hover cards. Hidden sidebar rows have no hit targets; a leftover sidebar cursor or drawer yields to file selection, while dialogs above the diff keep their mouse input.
- Fullscreen diffs show a full-height file tree on the left; pane mode keeps the resizable tree above the diff. Narrow fullscreen windows also stack the tree to leave room for code.
- Test files start hidden. Click their count or press `t` to toggle them. Click **My files** or press `m` to filter by team. Both counts include hidden files. **All files (shown of total)** reflects the combined filters. Both choices are saved per conversation.
- Configure `~/.config/corgi/review-team.json` with `{"team":"@org/team","workspace":"/path/to/checkouts"}`. The diff viewer matches team reviewers in root and nested CODEREVIEW.toml path scopes, falling back to CODEOWNERS when the root config is absent. PR views read the local workspace’s repo by name. Ownership is path-based and independent of whether approval is required.
- The bottom hint ribbon shows the clickable `Z` shortcut for switching between hunks and full-file context, including PR diffs.

## Task waits

- `wait --children any` returns unseen child news first and exits immediately with an empty result when there is no pending work.
- Foreground commands retain the exit status and UTF-8 output tail after automatic pane cleanup, including while an active wait reconnects after live handoff. The reconnect window begins when the new daemon listens.
- Timeout, Ctrl+C, and caller termination release wait resources and leave accepted commands, helpers, and queued messages in place. Child news is acknowledged after collection.

## Compact CLI discovery

- `list` and its new `ls` alias show one row per live pane or headless agent, with pane/tab/workspace IDs, provider, separate workspace/session names and status. Piped text keeps full names. Inactive sessions are counted; `--all` includes them.
- `list --tree` preserves the full workspace/tab/pane outline, split positions, activity, directories and viewer IDs. `--workspace ID` filters text and JSON; default JSON keeps the full snapshot.
- `get TARGET` shows session location, cwd, activity, latest task and parent/helper links, including sessions without tracked tasks.
- Pane commands, focus and task commands resolve exact session/helper names consistently, with workspace scoping and ambiguity errors. Numeric pane IDs, `pane:ID`, `current` and canonical task IDs remain available; closed command tasks can still be collected.

## Task orchestration

- `corgi run --hidden` launches commands or cross-provider helpers without desktop/phone rows or standalone desktop alerts. Task status, CLI inspection, messages, waits, and parent notifications remain available; visibility survives live handoff and cold recovery. Combine with `--bg` to return immediately.
- Codex helper tasks keep tracking the first turn as the session title appears and the conversation attaches, avoiding false interruption notifications during startup.

- `task list` works without caller or workspace context, lists all daemon tasks by default, and supports an explicit workspace filter. Text rows identify their workspace; empty results print `no tasks`.
- `run` launches commands or configured agent helpers in ordinary tabs, with retained task IDs, workspace names, output tails, and exit results.
- Task-aware `wait` supports completion, fresh command output, child any/all waits, timeout without cancellation, and reconnecting across live reloads.
- Tracked messages support reject, FIFO queue, and provider-supported steering. Helper links and deferred parent notifications remain separate from native subagents; helpers survive parent closure.
- Task records and queues survive live handoff; cold recovery never replays assignments. Existing plain messaging and viewer behavior are retained.

## Portable development helpers

- macOS probe and signing-key transfer scripts require explicit SSH host settings (`CORGI_PROBE_HOST` and `CORGI_RELEASE_HOST`); the probe also requires `CORGI_PROBE_REMOTE` for the remote checkout path.

## GitHub PR viewer

- The header shows the author’s GitHub handle between the PR status and branches.

- Esc closes the focused PR viewer and returns to the pane. In a comment editor or confirmation, Esc cancels that action first.

- Choose **Approve** or press Shift+A on an open, ready PR. Confirm the repository, PR number and revision with Enter, or cancel with Esc. Approval is bound to the displayed commit. Reviewers lists your signed-in account first. An existing GitHub approval disables both the button and shortcut.

- Option-click a GitHub PR link in chat to open its diff directly. Plain clicks open details; Cmd-click stays with the terminal’s browser handler. `corgi action pull-request-diff URL` also opens a linked diff directly.
- Detected chat PR links prefetch basic metadata with two background requests at a time, sharing reads with the conversation list and viewer. Repeated mentions are deduplicated; open PR metadata is refreshed on access after one minute. Older cached entries are upgraded on demand to retain creation and update dates in the PR list.
- Detaching cancels the viewer's GitHub requests and clears queued PR metadata reads, so background prefetches do not delay returning to the shell.
- The overview displays metadata immediately, then adds aggregate CI state and unresolved-thread counts independently. The Stack tab shows the current PR’s base-first position as **Stack (1)**, **Stack (2)** and so on once background discovery finishes. Standalone PRs show **Stack**. Discussion bodies and reviews and individual CI checks load only when their tab or check expansion opens, with separate loading and error states.
- Diff loading needs only metadata and pinned base/head revisions. Pressing `d` during initial loading queues it; closing or leaving the viewer cancels its pending navigation. Patches share in-flight reads and a viewer-local cache bounded to 32 MiB, keyed by repository and both revisions.

- Discussion comments can be sent to the conversation's agent input with the PR link, author, file/line range, old-side/outdated markers, and GitHub's saved code context. Sending pastes without submitting; shell panes copy the comment instead.
- Review threads show numbered diff previews where GitHub provides them. **Reply to thread** posts a native review reply; **New comment** (`c`) posts a PR-wide comment. The multiline composer uses Enter for a new line and Tab to select **Post to GitHub** or **Cancel**. Failed posts retain the draft; a successful post clears it even if refreshing fails.

- PR links mentioned by either the user or assistant are collected per conversation, ordered by latest mention. Later `#123` or bare `123` mentions raise an already linked PR when its number is unambiguous in that conversation. The Conversation PRs panel opens between the workspace/agent sidebar and the conversation, leaving navigation visible and clickable; the GitHub PR viewer stays on the right.
- Drag the PR list's right divider to resize it; the width is shared and remembered across viewer restarts. List visibility is retained per conversation, including when resuming a conversation or restarting the viewer.
- Cmd+Ctrl+G directly toggles the visibility of the **Conversation PRs** list without taking keyboard focus. Opening it brings a fullscreen viewer back into pane mode without taking its keyboard focus. The list stays open while different PRs open in the GitHub PR viewer. Repositories use rounded group boxes by default (`g` toggles grouping), with bold PR numbers, owner-free labels, fully wrapped titles, and created/updated ages on one line. `s` cycles latest mention, PR number, created, and updated sorting; `n`/`c`/`u` select number/created/updated directly. Merged PRs live in a collapsed section at the bottom (`m` toggles it). Enter opens the selected PR and `r` refreshes metadata.
- Cmd+K focuses Resume search across workspaces. Working chats are marked and appear first, followed by other open chats in last-activity order and closed chats in gray. Ctrl+R lists each viewed open chat once, most recent first. Revisiting a chat moves it to the top. Cmd+Left/Right navigates that order across workspaces, including through handoff previews. History skips closed, sleeping and archived chats. Enter in regular search can still resume a closed conversation.
- The Find conversation by PR action opens a PR conversation search popup across tracked workspaces. Type a PR number or paste its GitHub link for inline results showing workspace and agent title; Up/Down select and Enter switches to the conversation. Links disambiguate repositories, and merged PR mentions remain searchable. Esc closes the popup.
- Opening PR details does not change mention order; transcript rebuilds publish only complete lists so older mentions do not temporarily reorder links.

- PR and local/remote diff views survive viewer restarts and conversation resumes, including navigation and diff layout, keyed by provider session identity.
- Readiness shows unresolved comments, compact **Mark ready** and **Merge** buttons, and a **Resolve conflicts with Codex** button that launches a background `gpt-6.1-sol` agent at medium effort to resolve in an isolated worktree and push the fix.
- **Merge** uses `gh pr merge --auto` with the displayed head: merge immediately when allowed or wait for requirements. A popup warns about stacked dependents before confirming.
- `s` refreshes metadata and the lightweight readiness summary; expanded details reload on demand. `r` refreshes metadata, readiness, and the currently opened details. The Stack tab is always available and shows the current position after loading, such as **Stack (2/3)**.
- Cmd+Shift+G toggles the conversation’s PR viewer, preserving its navigation; the shortcut is customizable.
- Merge readiness, checks, reviewers, labels, discussion entries, stack, and merge confirmations use the description-style rounded cards.
- Framed, theme-aware pi-tui panel with Overview, Discussion, and Stack tabs, rendered Markdown, mouse hover/click/scroll interactions, fixed navigation controls, and readiness actions.

- Clicking a GitHub PR link in chat opens a panel with its description, status, merge conflicts, approval requirements, requested reviewers, labels, discussion, and review comments.
- Clicking the check summary expands failed and pending check titles inline. Clicking a failed check retries it; `R` retries all failed checks that GitHub can rerun. Actions retries target individual jobs, with live head/status checks before submitting.
- Discussion shows newest comments first, with unresolved review threads expanded and resolved threads folded. Toggle all discussion/unresolved-only with `u` or a click; inline code uses the syntax blue rather than warning orange.
- The Discussion tab shows the unresolved count, such as **Discussion (2)**, and hides the count when none remain.
- Stack views follow branch dependencies from base PRs to dependents, with titles, a current-PR marker, and separate sibling branches.
- PR details and remote diffs stay with their conversation, retaining tabs, scroll, and thread filters when switching chats.
- Draft status is orange, with an inline **Draft [ Mark ready - v ]** control in merge readiness; the clickable PR-number header and bottom **Open** control open GitHub (`o`); the diff control is labeled **Diff** (`d`).
- PullApprove approval summaries published as GitHub statuses appear after expanding CI checks, using the existing `gh` login.
- Description content has its own framed heading. Draft and closed PRs explain why merge controls are disabled, and unavailable mergeability is labeled explicitly.
- Merge controls use GitHub's branch rules; merging asks for a method before submitting.
- **Open diff** displays the PR's pinned revisions in the existing diff viewer without changing the checkout. `Z` loads missing context from GitHub on demand and toggles whole files/hunks, reusing loaded content. Failed loads preserve readable hunks and can be retried. **PR details** or `P` returns to the PR panel.
- PR diff comments send to the associated conversation instead of the internal diff pane. Comment and search fields accept reserved shortcut letters normally, including `r` and `P`.
- Views use a 100-entry memory/disk cache with least-recently-used eviction and no expiry. Opening renders cached data first; unmerged PRs older than two days refresh in the background. Merged PRs stay fresh until evicted. `r` always refreshes manually; `o` opens GitHub in the browser.
- `corgi action pull-request <GitHub PR URL>` also opens the panel. It uses the viewer machine's existing `gh` login.

## Diff viewer

- Pasting a directory path into the diff viewer opens it immediately, replacing the path editor’s current value. Note and search-field paste remain normal text input.
- Each conversation has its own diff visibility and selected repo/subfolder, remembered for the lifetime of the viewer.
- Repo/subfolder selection supports fuzzy suggestions, Up/Down selection, Tab/Right completion, and initially unselected text. It reads the selected machine's folders. Outside a Git checkout, the empty state explains that `r` opens another repo by path.
- `C` adds a whole-file review comment for the associated conversation.
- Cmd+Shift+B opens, focuses, or closes the diff viewer.
- Cmd+Shift+Enter toggles fullscreen; leaving fullscreen reveals the conversation panes again.
- `Z` switches between folded hunks and full-file context.
- `t` hides/shows files matching `*.test.*` or located in `test/` or `tests/` folders. The filter stays with each conversation.
- Shift+S switches unified/split diff mode, with the shortcut shown in the bottom band and help panel. The mode stays with each conversation.
- Split diffs support side-by-side line alignment, navigation, wrapping, and comments on either side.

## Workspaces and agents

- Sleeping agents show the time since their last user or assistant message beside the dog. Eight colors fade from green to readable dim gray at 15, 45, 90, 180 and 360 minutes, then 1 and 2 days. Older chats use hours or days; tool output does not reset the age.
- New workspaces are created with a single press, without a countdown or holding Enter.
- Right-clicking a tab or agent offers **Move tab to workspace…**, preserving the tab's splits and running processes and following it to the destination.
- Cmd+Shift+A toggles between the workspace-specific agent list and all agents within Dual or Unified View. Each view remembers its own sort order.
- The top-left bitmap icon is replaced with a themed `>_` terminal mark.
- Agent rows and tabs share their visual order. Reordering either updates the other; docking, moving, and restoring tabs preserve that order.
- Ctrl+Tab and Ctrl+Shift+Tab cycle through agents in visual order.

## Phone controls and notifications

- The embedded phone app provides paired, authenticated access over Tailscale, with collapsible workspaces, conversation reading, terminal interaction, and Codex/Claude launches.
- The phone home separates Live, Archived chats, and Archived workspaces. Archives retain closed and sleeping chats; those chats resume from the Mac. Sort by status within workspaces, or turn off Group by workspace for top-level Needs input, Working, Ready, Sleeping, and Ended sections with workspace names on each chat. Workspaces show collapsible subgroups. Sort by stale time shows one list across workspaces, oldest first. Each subgroup takes its newest chat's position and shows that chat first, followed by its other chats from oldest to newest. Unknown times sort last. Layout preferences persist for the browser tab.
- Conversations read a bounded recent window (20 messages), reuse cached reads, and process appended records without indexing the full transcript. Drafts survive navigation and failed sends.
- Home Screen support includes a local app icon, an OLED black setting, and integrated web push for completion and permission requests. Permission notifications open the conversation needing attention.
- Phone controls also include agent management, saved launch profiles, slash commands, conversation archives, and local build updates.
- macOS notifications show the conversation and latest response or permission request; clicking focuses the originating conversation. The bundled notification helper preserves this behavior across the upstream multi-machine viewer.
- Fresh Claude Code launches from Corgi pass `--session-id` so new tabs open directly into an interactive conversation rather than Claude Code's agent view when `defaultToAgentsView` is enabled, preserving pane hooks, titles, and notification previews.
- Phone background services restart automatically when their daemon transport becomes incompatible, retaining paired devices and Tailscale routes.


## Compatibility and validation

- Integrated upstream saved-state revisions and config-file settings while retaining local task state and notification targets. Recovery keeps asynchronous, ordered writes with the new versioned envelope.

- Cancelling or completing sign-in can clean up a staged account even when the system denies process listing; the sign-in process itself is still stopped.
- Tests isolate managed provider settings and avoid requiring directory-watch events or external account-database commands. Hook assertions use bounded waits so missing events fail without hanging.

- Ignore retained resource-history process entries missing a valid identity, fixing a viewer crash (`Invalid argument type in ToBigInt operation`) when opening resource details or navigating diffs.

- Added translations, refreshed site recordings, and regression tests for the diff changes.
- Fixed two Bun 1.3.9 crashes using pointer-sized native arguments on macOS ARM64 and copied buffers during garbage collection.

- Integrated the PR viewer and persistent diff views with phone controls, multi-machine connections, upstream prompt/agent tools, and cursor-style support.
- Failed asynchronous recovery saves clean up temporary files and allow later saves to proceed.
