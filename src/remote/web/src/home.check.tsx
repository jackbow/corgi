import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Home } from "./ui";
import * as fixtures from "./fixtures";

const props = () => ({ data: fixtures.snapshot, open: vi.fn(), create: vi.fn(), settings: vi.fn() });
beforeEach(() => sessionStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("keeps workspace toggles independent when several groups change together", () => {
  render(<Home {...props()} />);
  act(() => {
    screen.getByRole("button", { name: "Collapse corgi" }).click();
    screen.getByRole("button", { name: "Collapse acme-ios" }).click();
  });
  expect(screen.getByRole("button", { name: "Expand corgi" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Expand acme-ios" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Collapse Experiments" })).toBeTruthy();
});

it("keeps workspace overview visible when collapsed and remembers the choice across refresh and navigation", async () => {
  const p = props(),
    { rerender, unmount } = render(<Home {...p} />);
  await userEvent.click(screen.getByRole("button", { name: "Collapse corgi" }));
  const workspace = screen.getByRole("region", { name: "corgi" });
  expect(screen.getByRole("button", { name: "Expand corgi" }).getAttribute("aria-expanded")).toBe("false");
  expect(within(workspace).queryByRole("button", { name: /Tidy up/ })).toBeNull();
  for (const text of ["3 agents", "1 needs input", "1 working", "1 ready"])
    expect(within(workspace).getByText(text)).toBeTruthy();
  const toggle = within(workspace).getByRole("button");
  expect(within(toggle).queryByRole("img", { name: "Claude" })).toBeNull();
  expect(within(toggle).queryByRole("img", { name: "Codex" })).toBeNull();
  const updated = {
    ...fixtures.snapshot,
    panes: fixtures.snapshot.panes.map(pane => (pane.id === 1 ? { ...pane, exited: true } : pane)),
  };
  rerender(<Home {...p} data={updated} />);
  expect(within(workspace).getByText("1 ended")).toBeTruthy();
  expect(within(workspace).queryByText("1 working")).toBeNull();
  expect(screen.getByRole("button", { name: "Expand corgi" })).toBeTruthy();
  unmount();
  render(<Home {...p} />);
  expect(screen.getByRole("button", { name: "Expand corgi" })).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Expand corgi" }));
  expect(screen.getByRole("button", { name: /Tidy up empty states/ })).toBeTruthy();
});

it("reveals matching agents while searching and restores collapsed groups when cleared", async () => {
  render(<Home {...props()} />);
  await userEvent.click(screen.getByRole("button", { name: "Collapse corgi" }));
  const search = screen.getByRole("textbox", { name: "Search agents" });
  await userEvent.type(search, "tidy-empty");
  expect(screen.getByRole("button", { name: /Tidy up empty states/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Collapse corgi" })).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Collapse corgi" }));
  expect(screen.queryByRole("button", { name: /Tidy up empty states/ })).toBeNull();
  await userEvent.clear(search);
  expect(screen.getByRole("button", { name: "Expand corgi" })).toBeTruthy();
  await userEvent.type(search, "Experiments");
  expect(screen.getByRole("region", { name: "Experiments" })).toBeTruthy();
  expect(screen.getByText("No agents in this workspace.")).toBeTruthy();
  expect(screen.queryByText("No matching agents")).toBeNull();
});

it("omits provider icons and keeps agent navigation", async () => {
  const p = props();
  render(<Home {...p} />);
  expect(screen.queryByRole("img", { name: "Claude" })).toBeNull();
  expect(screen.queryByRole("img", { name: "Codex" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: /Tidy up empty states/ }));
  expect(p.open).toHaveBeenCalledWith(2);
});

it("leads each agent with its current status", () => {
  const p = props(),
    { rerender } = render(<Home {...p} />);
  const working = screen.getByRole("button", { name: /Fix input overflow/ });
  const waiting = screen.getByRole("button", { name: /Tidy up empty states/ });
  const ready = screen.getByRole("button", { name: /Update icon size/ });
  expect(working.firstElementChild).toBe(within(working).getByRole("img", { name: "Working" }));
  expect(waiting.firstElementChild).toBe(within(waiting).getByRole("img", { name: "Needs input" }));
  expect(ready.firstElementChild).toBe(within(ready).getByRole("img", { name: "Ready" }));
  rerender(
    <Home
      {...p}
      data={{
        ...p.data,
        panes: p.data.panes.map(pane => (pane.id === 1 ? { ...pane, exited: true, attention: "needs_input" } : pane)),
      }}
    />,
  );
  expect(working.firstElementChild).toBe(within(working).getByRole("img", { name: "Ended" }));
});

it("collapses groups even when stored preferences are malformed or unavailable", async () => {
  sessionStorage.setItem("corgi-collapsed-workspaces", "not json");
  render(<Home {...props()} />);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw Error("Unavailable");
  });
  await userEvent.click(screen.getByRole("button", { name: "Collapse corgi" }));
  expect(screen.getByRole("button", { name: "Expand corgi" })).toBeTruthy();
});

it("keeps the latest response on the second line and restores status and activity below", () => {
  const p = props(),
    { rerender } = render(<Home {...p} />);
  const row = screen.getByRole("button", { name: /Fix input overflow/ });
  const body = row.querySelector(".row-body")!;
  expect(body.children[0].textContent).toContain("Fix input overflow");
  expect(body.children[1].textContent).toBe(p.data.panes[0].lastResponse!.text);
  expect(body.children[1].classList.contains("truncate")).toBe(true);
  expect(body.children[2].classList.contains("activity")).toBe(true);
  expect(body.children[2].firstElementChild!.textContent).toContain("Working");
  expect(body.children[2].textContent).toContain(p.data.panes[0].activity);
  expect(within(row).queryByText("fix-input-overflow")).toBeNull();
  expect(screen.getByText("No response yet")).toBeTruthy();
  expect(screen.getByText("Loading last response…")).toBeTruthy();
  rerender(
    <Home
      {...p}
      data={{
        ...p.data,
        panes: p.data.panes.map(pane => ({ ...pane, lastResponse: { availability: "unavailable", text: "" } })),
      }}
    />,
  );
  expect(within(row).getByText("Response unavailable")).toBeTruthy();
  expect(within(row).queryByText(p.data.panes[0].lastResponse!.text)).toBeNull();
});

it("separates archived workspaces and chats, retaining closed and sleeping chats without duplicates", async () => {
  const p = props();
  const data = {
    ...p.data,
    workspaces: p.data.workspaces.map(w => ({
      ...w,
      archived: w.id === 2,
      archivedChats:
        w.id === 1
          ? [
              { provider: "claude" as const, conversation: "thread-2", name: "Tidy up empty states" },
              { provider: "codex" as const, conversation: "closed", name: "Closed archived task" },
            ]
          : [],
    })),
    panes: p.data.panes.map(pane => ({ ...pane, archived: pane.id === 2, dormant: pane.id === 4 })),
  };
  render(<Home {...p} data={data} />);
  expect(screen.queryByText("Tidy up empty states")).toBeNull();
  expect(screen.queryByRole("region", { name: "acme-ios" })).toBeNull();
  expect(screen.getByLabelText("Agent overview").textContent).toBe("1 working1 ready");
  await userEvent.click(screen.getByRole("button", { name: "Archived chats" }));
  expect(screen.getAllByText("Tidy up empty states")).toHaveLength(1);
  expect(screen.getByText("Closed archived task")).toBeTruthy();
  expect(screen.queryByText(/Fix input overflow/)).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: /Tidy up empty states/ }));
  expect(p.open).toHaveBeenCalledWith(2);
  await userEvent.type(screen.getByRole("textbox", { name: "Search agents" }), "closed archived");
  expect(screen.getByText("Closed archived task")).toBeTruthy();
  expect(screen.queryByText("Tidy up empty states")).toBeNull();
  await userEvent.clear(screen.getByRole("textbox", { name: "Search agents" }));
  await userEvent.click(screen.getByRole("button", { name: "Archived workspaces" }));
  expect(screen.getByRole("region", { name: "acme-ios" })).toBeTruthy();
  expect(screen.getByText(/Add transcription demo/)).toBeTruthy();
  expect(screen.getByText("Resume on your Mac to open this chat.")).toBeTruthy();
  expect(screen.queryByText("Closed archived task")).toBeNull();
  expect(screen.queryByRole("button", { name: /Add transcription demo/ })).toBeNull();
});

it("sorts within workspaces by status and updates the order as agents change status", async () => {
  const p = props(),
    { rerender } = render(<Home {...p} />);
  await userEvent.click(screen.getByRole("checkbox", { name: "Sort by status" }));
  const names = () =>
    within(screen.getByRole("region", { name: "corgi" }))
      .getAllByRole("button")
      .slice(1)
      .map(button => button.querySelector(".agent-name")?.textContent);
  expect(names()).toEqual([p.data.panes[1].name, p.data.panes[0].name, p.data.panes[2].name]);
  rerender(
    <Home
      {...p}
      data={{
        ...p.data,
        panes: p.data.panes.map(pane => (pane.id === 2 ? { ...pane, state: "idle", attention: "none" } : pane)),
      }}
    />,
  );
  expect(names()).toEqual([p.data.panes[0].name, p.data.panes[1].name, p.data.panes[2].name]);
});

it("groups by status across workspaces, keeps workspace context and remembers the layout", async () => {
  const p = props(),
    { unmount } = render(<Home {...p} />);
  await userEvent.click(screen.getByRole("checkbox", { name: "Group by workspace" }));
  expect(screen.queryByRole("region", { name: "corgi" })).toBeNull();
  expect(screen.getAllByRole("region").map(section => section.getAttribute("aria-label"))).toEqual([
    "Needs input",
    "Working",
    "Ready",
  ]);
  const working = within(screen.getByRole("region", { name: "Working" }));
  expect(working.getAllByRole("button")).toHaveLength(2);
  expect(working.getByText("corgi")).toBeTruthy();
  expect(working.getByText("acme-ios")).toBeTruthy();
  await userEvent.click(working.getByRole("button", { name: /Add transcription demo/ }));
  expect(p.open).toHaveBeenCalledWith(4);
  unmount();
  render(<Home {...p} />);
  expect((screen.getByRole("checkbox", { name: "Group by workspace" }) as HTMLInputElement).checked).toBe(false);
  await userEvent.type(screen.getByRole("textbox", { name: "Search agents" }), "acme-ios");
  expect(screen.getAllByRole("region")).toHaveLength(1);
  expect(screen.getByRole("button", { name: /Add transcription demo/ })).toBeTruthy();
});

it("shows one oldest-first list across workspaces and statuses, then updates as messages arrive", async () => {
  const p = props(),
    times = [200, 300, undefined, 100];
  const data = {
    ...p.data,
    panes: p.data.panes.map((pane, i) => ({
      ...pane,
      lastMessageAt: times[i],
      subgroup: i === 0 ? { id: 1, name: "Inbox", folded: true } : undefined,
    })),
  };
  const { rerender, unmount } = render(<Home {...p} data={data} />);
  await userEvent.click(screen.getByRole("checkbox", { name: "Sort by stale time" }));
  const ordered = () => Array.from(document.querySelectorAll(".agent-name"), el => el.textContent);
  const names = data.panes.map(pane => pane.name);
  expect(ordered()).toEqual([names[3], names[0], names[1], names[2]]);
  expect(screen.queryByRole("region")).toBeNull();
  expect(screen.getByText("corgi / Inbox")).toBeTruthy();
  expect(screen.getByText("Message age unknown")).toBeTruthy();
  rerender(
    <Home
      {...p}
      data={{ ...data, panes: data.panes.map(pane => (pane.id === 4 ? { ...pane, lastMessageAt: 400 } : pane)) }}
    />,
  );
  expect(ordered()).toEqual([names[0], names[1], names[3], names[2]]);
  unmount();
  render(<Home {...p} data={data} />);
  expect(ordered()).toEqual([names[3], names[0], names[1], names[2]]);
});

it("keeps subgroup members together and reveals matches in folded groups", async () => {
  const p = props(),
    subgroup = { id: 1, name: "Inbox", folded: true };
  render(
    <Home
      {...p}
      data={{
        ...p.data,
        panes: p.data.panes.map(pane => (pane.id === 1 || pane.id === 3 ? { ...pane, subgroup } : pane)),
      }}
    />,
  );
  const details = screen.getByText(/Inbox/, { selector: "summary" }).closest("details")!;
  expect(details.open).toBe(false);
  expect(Array.from(details.querySelectorAll(".agent-name"), el => el.textContent)).toEqual([
    p.data.panes[0].name,
    p.data.panes[2].name,
  ]);
  await userEvent.type(screen.getByRole("textbox", { name: "Search agents" }), "Inbox");
  expect(screen.getByText(/Inbox/, { selector: "summary" }).closest("details")!.open).toBe(true);
  expect(screen.queryByText(p.data.panes[1].name)).toBeNull();
});

it("places each subgroup at its newest chat, followed by its other members oldest first", async () => {
  const p = props(),
    group = { id: 1, name: "Inbox", folded: false };
  const panes = [
    [1, "Middle member", 20, group],
    [1, "Newest member", 80, group],
    [1, "Unknown member", undefined, group],
    [1, "Oldest member", 10, group],
    [2, "Other workspace group", 50, group],
    [2, "Older single", 30, undefined],
    [2, "Newer single", 90, undefined],
  ] as const;
  const data = {
    ...p.data,
    panes: panes.map(([workspace, name, lastMessageAt, subgroup], i) => ({
      ...p.data.panes[0],
      id: i + 1,
      workspace,
      name,
      lastMessageAt,
      subgroup,
    })),
  };
  const { rerender } = render(<Home {...p} data={data} />);
  await userEvent.click(screen.getByRole("checkbox", { name: "Sort by stale time" }));
  const ordered = () => Array.from(document.querySelectorAll(".agent-name"), el => el.textContent);
  expect(ordered()).toEqual([
    "Older single",
    "Other workspace group",
    "Newest member",
    "Oldest member",
    "Middle member",
    "Unknown member",
    "Newer single",
  ]);
  rerender(
    <Home
      {...p}
      data={{
        ...data,
        panes: data.panes.map(pane => (pane.name === "Middle member" ? { ...pane, lastMessageAt: 100 } : pane)),
      }}
    />,
  );
  expect(ordered()).toEqual([
    "Older single",
    "Other workspace group",
    "Newer single",
    "Middle member",
    "Oldest member",
    "Newest member",
    "Unknown member",
  ]);
});
