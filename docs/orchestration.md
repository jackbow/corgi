# Tasks and helper agents

Corgi tracks command runs and submitted agent assignments without replacing its
terminal runtime. Helpers use the usual terminal and provider integration.
By default they appear in ordinary tabs; `--hidden` keeps them out of the
desktop and phone views, including their standalone desktop notifications.

```sh
corgi run --name tests -- bun test
corgi run --bg --hidden --agent codex --name reviewer "Review this branch"
corgi message reviewer "Check error handling" --busy queue --wait
corgi wait --children all
corgi task list
corgi task get task:123
```

See the bundled `corgi --skill` instructions for the full workflow and `corgi
help --all` for syntax. Commands require a running daemon. `task list` shows all
tracked tasks on that daemon; `--workspace ID` filters it. Outside a managed
pane, launching work requires `--workspace ID`. Names resolve in the caller's
workspace or, outside a managed pane, across workspaces when unique. Use
`--workspace ID` or a canonical ID to disambiguate; task IDs can be collected anywhere.
Hidden helpers keep the same task IDs, messaging, waits, and parent notifications.
Use `task get NAME` for task status and `pane read PANE` for agent output; `list`
and `get` still expose them for CLI inspection. They remain hidden across live
reload and recovery. `--bg` controls waiting independently of visibility.
Choose any configured launcher (including model-specific clones) with `--agent`
to delegate across providers.

Helpers inherit their parent's workspace and cwd. Names are aliases within that
workspace and do not follow mutable tab titles. Explicit parent links stay on
one daemon, including when that daemon is selected through an existing remote
machine connection.

## Delivery and completion

`run --agent AGENT PROMPT` resolves existing launcher configuration, opens a
tab, and waits for readiness before sending the prompt. A trust/approval dialog
is attention, not readiness. The launch task remains inspectable if startup
fails. Agent tasks complete from Corgi's existing lifecycle receipts, with their
evidence source included; process exit is interruption, not successful work.

`corgi message --fork TARGET "question" --wait` opens a separate conversation and prints its `pane:ID`. Send follow-ups with `corgi message pane:ID "follow-up"`. The question waits until the fork has its own provider session. A `PROVIDER:SESSION` from `corgi grep` can identify a saved conversation. If the source is closed and appears in provider history, Corgi opens its pane asleep and starts only the fork.

Tracked messaging defaults to rejecting busy targets. `--busy queue` stores a
FIFO in the daemon, independent of the caller connection. `--busy steer`
requires provider support for the current turn and reports `joined: true`;
it shares that turn's result. Codex and updated OMP extensions support steering;
Claude's existing inbox queues, so it cannot fulfill that policy. Unknown
delivery never retries or releases subsequent queued prompts automatically.
Inspect the session, cancel unsent prompts, and close/replace the helper if its
delivery state cannot be established. `task cancel` does not kill running work.

`wait NAME` selects its latest tracked assignment at registration. `wait
--children any` returns the parent's oldest unseen child news first, including
errors and attention. With no unseen news, it waits while a child assignment is
starting, queued, or running. Otherwise it returns `reason: "children"`, no task
records, and exit 0. An empty result means there was no pending work. `all` waits
on a snapshot of accepted assignments taken when the wait starts. Child news
is acknowledged after the waiter writes the result. Viewer unread indicators
are independent.

Command `--output TEXT` waits match new plain output only, across PTY reads and
terminal escape boundaries. They do not search historic output. A truncated
interval is reported rather than treated as readiness. Command output merges
stdout/stderr because it comes from the terminal.
Exiting without a fresh match returns `output_not_found` and a nonzero status.

Waits default to 180 seconds. Timeout (exit 124), Ctrl+C (130), and caller
termination release the wait and leave accepted commands, helpers, and queued
prompts in place. Foreground command runs return the command's exit status and
captured output after automatic pane cleanup. Unsuccessful agent or aggregate
waits return 1. `--json` includes the reason, task records, and output truncation flag.

## Notifications and lifetime

Automatic notes report completed, blocked, failed, and exited child work through
the existing messaging path, waiting around busy parents and recognized drafts
or approval dialogs. Notes identify a task to collect; they do not invent a
summary of its results. `--no-notify` opts a helper out. Automatic notes never
create another orchestration task. Explicit reports use `message parent`.

Orchestration links are separate from native subagents and may cross providers.
They bind to the parent's conversation/generation. Closing or replacing a parent
suppresses delivery to it and leaves its helpers running. Automatic helper
cleanup and cross-daemon parentage are outside this version.

## Retention and reload

Each task retains a valid UTF-8 output tail of at most 256 KiB. At most 256 settled
records are retained in addition to pending work and live helpers' latest
assignments. A targeted waiter protects its result during collection and has a
short window to reconnect with the same task ID and deadline after a disconnect.
During live handoff, that window starts when the new daemon listens. Protection
is released when the caller exits. Pruned IDs return
`TaskExpired`. There are at most 1024 pending assignments and 1024 recent parent
events.

Live handoff preserves task records, FIFO prompts, links, output decoding state,
and notification progress. CLI subscriptions reconnect without repeating a
launch or send. A small private command exit receipt preserves the shell's exit
status even after its original daemon has gone. Missing exit evidence returns
unknown. In-flight delivery during handoff is uncertain and never retried.
Cold recovery marks unfinished tasks unknown and clears their unsent prompts;
it does not automatically resume an old assignment.
