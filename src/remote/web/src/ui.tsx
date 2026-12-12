import { forwardRef, useEffect, useState, type ButtonHTMLAttributes } from "react";
import {
  ChevronLeft,
  TerminalSquare,
  Plus,
  Settings,
  Search,
  ChevronRight,
  ChevronDown,
  CirclePlay,
  CircleAlert,
  CircleCheck,
  CircleStop,
} from "lucide-react";
import type { Pane, Snapshot } from "./types";

export const Button = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "ghost" | "primary" | "secondary" }
>(({ className = "", variant = "secondary", ...props }, ref) => (
  <button ref={ref} className={`button ${variant} ${className}`} {...props} />
));
export function Back({ go }: { go: () => void }) {
  return (
    <Button variant="ghost" aria-label="Back to agents" onClick={go}>
      <ChevronLeft size={22} />
    </Button>
  );
}
type State = "waiting" | "working" | "ready" | "sleeping" | "ended";
const labels: Record<State, string> = {
  waiting: "Needs input",
  working: "Working",
  ready: "Ready",
  sleeping: "Sleeping",
  ended: "Ended",
};
const icons = {
  waiting: CircleAlert,
  working: CirclePlay,
  ready: CircleCheck,
  sleeping: CircleStop,
  ended: CircleStop,
};
const states = Object.keys(labels) as State[];
function state(pane: Pane): State {
  if (pane.dormant) return "sleeping";
  if (pane.exited) return "ended";
  if (pane.attention === "needs_input" || pane.state === "blocked") return "waiting";
  return pane.state === "working" ? "working" : "ready";
}
export function Status({ pane }: { pane: Pane }) {
  const value = state(pane);
  return (
    <span className={`status ${value}`}>
      <span aria-hidden="true">{value === "waiting" ? "●" : value === "working" ? "▶" : "○"}</span> {labels[value]}
    </span>
  );
}
function StatusIcon({ pane }: { pane: Pane }) {
  const value = state(pane),
    Icon = icons[value];
  return <Icon className={`status status-icon ${value}`} size={22} role="img" aria-label={labels[value]} />;
}
function Overview({ panes }: { panes: Pane[] }) {
  const counts = { waiting: 0, working: 0, ready: 0, sleeping: 0, ended: 0 };
  for (const pane of panes) counts[state(pane)]++;
  return (
    <>
      {(Object.keys(counts) as State[])
        .filter(s => counts[s])
        .map(s => (
          <span className={`status ${s}`} key={s}>
            {counts[s]} {labels[s].toLowerCase()}
          </span>
        ))}
    </>
  );
}
function rememberedCollapsed(): Set<number> {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem("corgi-collapsed-workspaces") ?? "[]");
    return new Set(Array.isArray(value) ? value.filter((v): v is number => Number.isSafeInteger(v)) : []);
  } catch {
    return new Set();
  }
}
type HomeView = "live" | "chats" | "workspaces";
function rememberedHome() {
  try {
    const value = JSON.parse(sessionStorage.getItem("corgi-home-view") ?? "null");
    return { stale: value?.stale === true, status: value?.status === true, grouped: value?.grouped !== false };
  } catch {
    return { stale: false, status: false, grouped: true };
  }
}
function messageAge(stamp?: number) {
  if (!stamp) return "Message age unknown";
  const minutes = Math.max(0, Math.floor((Date.now() - stamp) / 60000));
  if (!minutes) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / 1440)}d ago`;
}
function AgentRow({
  pane: p,
  open,
  workspace,
  showAge,
}: {
  pane: Pane;
  open: (id: number) => void;
  workspace?: string;
  showAge?: boolean;
}) {
  const body = (
    <>
      <StatusIcon pane={p} />
      <div className="row-body">
        <div className="agent-name">{p.name}</div>
        <div className="response-preview truncate">
          {p.lastResponse?.availability === "available"
            ? p.lastResponse.text || "No response yet"
            : p.lastResponse?.availability === "indexing"
              ? "Loading last response…"
              : "Response unavailable"}
        </div>
        <div className="activity">
          <Status pane={p} />
          {workspace && <span className="truncate">{[workspace, p.subgroup?.name].filter(Boolean).join(" / ")}</span>}
          {showAge && <span>{messageAge(p.lastMessageAt)}</span>}
          <span className="truncate">{p.activity}</span>
        </div>
        {p.dormant && <p className="muted">Resume on your Mac to open this chat.</p>}
      </div>
    </>
  );
  return p.dormant ? (
    <div className="agent-row">{body}</div>
  ) : (
    <button className="agent-row" onClick={() => open(p.id)}>
      {body}
      <ChevronRight size={16} className="row-chevron" />
    </button>
  );
}
function workspaceBlocks(panes: Pane[]): Pane[][] {
  const blocks: Pane[][] = [],
    groups = new Map<number, Pane[]>();
  for (const pane of panes) {
    const members = pane.subgroup && groups.get(pane.subgroup.id);
    if (members) members.push(pane);
    else {
      const block = [pane];
      blocks.push(block);
      if (pane.subgroup) groups.set(pane.subgroup.id, block);
    }
  }
  return blocks;
}
function staleBlock(members: Pane[], workspace: string, open: (id: number) => void) {
  const newest = members.reduce((a, b) => ((b.lastMessageAt ?? 0) > (a.lastMessageAt ?? 0) ? b : a));
  const group = newest.subgroup;
  if (!group)
    return {
      stamp: newest.lastMessageAt,
      row: <AgentRow key={newest.id} pane={newest} open={open} workspace={workspace} showAge />,
    };
  const rest = members
    .filter(p => p !== newest)
    .sort((a, b) => (a.lastMessageAt ?? Infinity) - (b.lastMessageAt ?? Infinity));
  return {
    stamp: newest.lastMessageAt,
    row: (
      <details key={`group-${newest.workspace}-${group.id}`} open>
        <summary className="status-heading">
          {workspace} / {group.name}
        </summary>
        {[newest, ...rest].map(pane => (
          <AgentRow key={pane.id} pane={pane} open={open} showAge />
        ))}
      </details>
    ),
  };
}
function WorkspaceAgents({
  panes,
  open,
  searching,
}: {
  panes: Pane[];
  open: (id: number) => void;
  searching: boolean;
}) {
  return workspaceBlocks(panes).map(children => {
    const pane = children[0],
      group = pane.subgroup;
    if (!group) return <AgentRow key={pane.id} pane={pane} open={open} />;
    return (
      <details key={`group-${group.id}-${searching}`} open={searching || !group.folded}>
        <summary className="status-heading">
          {group.name} <span className="muted">{children.length}</span>
        </summary>
        {children.map(child => (
          <AgentRow key={child.id} pane={child} open={open} />
        ))}
      </details>
    );
  });
}
export function Home({
  data,
  open,
  create,
  settings,
  readOnly = false,
}: {
  data: Snapshot;
  open: (id: number) => void;
  create: () => void;
  settings: () => void;
  readOnly?: boolean;
}) {
  const [search, setSearch] = useState(""),
    [view, setView] = useState<HomeView>("live"),
    [options, setOptions] = useState(rememberedHome),
    [collapsed, setCollapsed] = useState(rememberedCollapsed),
    [searchCollapsed, setSearchCollapsed] = useState(new Set<number>());
  useEffect(() => {
    try {
      sessionStorage.setItem("corgi-collapsed-workspaces", JSON.stringify([...collapsed]));
      sessionStorage.setItem("corgi-home-view", JSON.stringify(options));
    } catch {
      /* Tab preferences are optional. */
    }
  }, [collapsed, options]);
  const matches = (value: string) => value.toLowerCase().includes(search.toLowerCase());
  const groups = [...data.workspaces]
    .sort((a, b) => a.order - b.order)
    .filter(w => (view === "workspaces" ? w.archived : !w.archived))
    .map(w => ({
      ...w,
      panes: data.panes
        .filter(
          p =>
            p.workspace === w.id &&
            p.provider !== null &&
            (view === "workspaces" || (view === "chats" ? p.archived : !p.archived)) &&
            matches(`${w.name} ${p.name} ${p.branch} ${p.provider} ${p.subgroup?.name ?? ""}`),
        )
        .sort(
          (a, b) => (options.status ? states.indexOf(state(a)) - states.indexOf(state(b)) : 0) || a.order - b.order,
        ),
      closed:
        view === "live"
          ? []
          : (w.archivedChats ?? []).filter(
              chat =>
                !data.panes.some(
                  p => p.workspace === w.id && p.provider === chat.provider && p.conversation === chat.conversation,
                ) && matches(`${w.name} ${chat.name} ${chat.provider}`),
            ),
    }))
    .filter(
      w =>
        (view !== "chats" || w.panes.length || w.closed.length) &&
        (!search || w.panes.length || w.closed.length || matches(w.name)),
    );
  const panes = groups.flatMap(w => w.panes),
    count = panes.length + groups.reduce((n, w) => n + w.closed.length, 0),
    titles = { live: "Your workspaces", chats: "Archived chats", workspaces: "Archived workspaces" };
  const closedRow = (
    chat: NonNullable<Snapshot["workspaces"][number]["archivedChats"]>[number],
    workspace?: string,
    showAge = false,
  ) => (
    <div className="agent-row" key={`${chat.provider}:${chat.conversation}`}>
      <CircleStop className="status status-icon" size={22} aria-hidden="true" />
      <div className="row-body">
        <div className="agent-name">{chat.name || "Untitled chat"}</div>
        <div className="activity">
          Closed chat{workspace && ` · ${workspace}`}
          {showAge && ` · ${messageAge(chat.lastMessageAt)}`}
        </div>
        <p className="response-preview">Open in Corgi on your Mac to resume.</p>
      </div>
    </div>
  );
  return (
    <>
      <header className="header">
        <div className="brand">
          <TerminalSquare size={22} />
          <h1>Agents</h1>
        </div>
        <div className="flex">
          <Button variant="ghost" aria-label="Settings" onClick={settings}>
            <Settings size={20} />
          </Button>
          {!readOnly && (
            <Button variant="ghost" aria-label="New agent" onClick={create}>
              <Plus size={22} />
            </Button>
          )}
        </div>
      </header>
      <main className="home scroll" data-scroll-restoration-id="home">
        <search>
          <label className="search">
            <Search size={18} aria-hidden="true" />
            <input
              aria-label="Search agents"
              placeholder="Search agents or workspaces"
              value={search}
              onChange={e => {
                setSearch(e.target.value);
                setSearchCollapsed(new Set());
              }}
            />
          </label>
          <div className="home-views" role="group" aria-label="Chat view">
            {(
              [
                ["live", "Live"],
                ["chats", "Archived chats"],
                ["workspaces", "Archived workspaces"],
              ] as const
            ).map(([value, label]) => (
              <Button key={value} aria-pressed={view === value} onClick={() => setView(value)}>
                {label}
              </Button>
            ))}
          </div>
          <div className="home-options">
            <label>
              <input
                type="checkbox"
                checked={options.stale}
                onChange={e => setOptions({ ...options, stale: e.target.checked })}
              />
              Sort by stale time
            </label>
            <label>
              <input
                type="checkbox"
                checked={!options.stale && (options.status || !options.grouped)}
                disabled={options.stale || !options.grouped}
                onChange={e => setOptions({ ...options, status: e.target.checked })}
              />
              Sort by status
            </label>
            <label>
              <input
                type="checkbox"
                checked={!options.stale && options.grouped}
                disabled={options.stale}
                onChange={e => setOptions({ ...options, grouped: e.target.checked })}
              />
              Group by workspace
            </label>
          </div>
        </search>
        <div className="eyebrow">
          {view === "live" && options.stale ? "Oldest message first" : titles[view]} <span>{count} agents</span>
        </div>
        <div className="home-overview" aria-label="Agent overview">
          <Overview panes={panes} />
        </div>
        {options.stale ? (
          <div className="workspace-agents">
            {groups
              .flatMap(w => [
                ...workspaceBlocks(w.panes).map(members => staleBlock(members, w.name, open)),
                ...w.closed.map(chat => ({
                  stamp: chat.lastMessageAt,
                  row: <div key={`${w.id}:${chat.provider}:${chat.conversation}`}>{closedRow(chat, w.name, true)}</div>,
                })),
              ])
              .sort((a, b) => (a.stamp ?? Infinity) - (b.stamp ?? Infinity))
              .map(item => item.row)}
          </div>
        ) : options.grouped ? (
          groups.map(w => {
            const expanded = !(search ? searchCollapsed : collapsed).has(w.id),
              contentId = `workspace-agents-${w.id}`;
            return (
              <section className="workspace" key={w.id} aria-label={w.name}>
                <h2>
                  <button
                    className="workspace-toggle"
                    aria-label={`${expanded ? "Collapse" : "Expand"} ${w.name}`}
                    aria-expanded={expanded}
                    aria-controls={contentId}
                    aria-describedby={`workspace-overview-${w.id}`}
                    onClick={() => {
                      const toggle = (prior: Set<number>) => {
                        const next = new Set(prior);
                        if (next.has(w.id)) next.delete(w.id);
                        else next.add(w.id);
                        return next;
                      };
                      (search ? setSearchCollapsed : setCollapsed)(toggle);
                    }}
                  >
                    <span className="workspace-body">
                      <span className="workspace-name" title={w.name}>
                        {w.name}
                        {w.archived && " · Archived"}
                      </span>
                      <span className="workspace-overview" id={`workspace-overview-${w.id}`}>
                        <span>
                          {w.panes.length + w.closed.length}{" "}
                          {w.panes.length + w.closed.length === 1 ? "agent" : "agents"}
                        </span>
                        <Overview panes={w.panes} />
                        {!!w.closed.length && <span>{w.closed.length} closed</span>}
                      </span>
                    </span>
                    <ChevronDown size={16} className={`workspace-chevron ${expanded ? "expanded" : ""}`} />
                  </button>
                </h2>
                <div id={contentId} hidden={!expanded} className="workspace-agents">
                  <WorkspaceAgents panes={w.panes} open={open} searching={!!search} />
                  {w.closed.map(chat => closedRow(chat))}
                  {!w.panes.length && !w.closed.length && (
                    <p className="muted empty-workspace">No agents in this workspace.</p>
                  )}
                </div>
              </section>
            );
          })
        ) : (
          states.map(status => {
            const matching = panes.filter(p => state(p) === status);
            const closed =
              status === "ended"
                ? groups.flatMap(w => w.closed.map(chat => ({ chat, workspace: w.name, id: w.id })))
                : [];
            if (!matching.length && !closed.length) return null;
            return (
              <section className="workspace" key={status} aria-label={labels[status]}>
                <h2 className="status-heading">
                  {labels[status]} <span className="muted">{matching.length + closed.length}</span>
                </h2>
                <div className="workspace-agents">
                  {matching.map(p => (
                    <AgentRow
                      key={p.id}
                      pane={p}
                      open={open}
                      workspace={groups.find(w => w.id === p.workspace)?.name}
                    />
                  ))}
                  {closed.map(({ chat, workspace, id }) => (
                    <div key={`${id}:${chat.provider}:${chat.conversation}`}>{closedRow(chat, workspace)}</div>
                  ))}
                </div>
              </section>
            );
          })
        )}
        {!groups.length && (
          <Empty
            title={
              search ? "No matching agents" : view === "live" ? "No workspaces" : `No ${titles[view].toLowerCase()}`
            }
            text={
              search
                ? "Try another name or branch."
                : view === "live"
                  ? "Open a workspace in Corgi on your Mac to get started."
                  : "Archived items will appear here."
            }
          />
        )}
        {(options.stale || !options.grouped) && groups.length > 0 && !count && (
          <Empty title="No agents" text="No chats in this view." />
        )}
      </main>
      <footer className="home-footer">
        {!readOnly && (
          <Button variant="primary" onClick={create}>
            <Plus size={18} />
            New agent
          </Button>
        )}
        <span className="muted">{readOnly ? "Read only · Connected to your Mac" : "Connected to your Mac"}</span>
      </footer>
    </>
  );
}
export function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="empty">
      <TerminalSquare size={28} aria-hidden="true" />
      <h2>{title}</h2>
      <p>{text}</p>
    </div>
  );
}
