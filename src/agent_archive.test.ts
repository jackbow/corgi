import { expect, test } from "bun:test";
import { Archive, type Chat } from "./agent_archive";
import * as mirror from "./mirror";
import * as agentRows from "./agent_rows";

const chat: Chat = {
  provider: "claude",
  session: "saved-chat",
  name: "Feature",
  cwd: "/repo",
  account: "work",
  archived_at: 100,
  last_message_at: 50,
};

test("archive keys follow conversations and duplicate archives retain their original time", () => {
  const archive = new Archive();
  expect(() => archive.add({ ...chat, session: "" })).toThrow("InvalidAgentArchive");
  archive.add(chat);
  archive.add({ ...chat, name: "Renamed", archived_at: 200 });
  expect(archive.items).toEqual([{ ...chat, name: "Renamed" }]);
  expect(archive.has(chat)).toBe(true);
  expect(archive.has({ ...chat, provider: "codex" })).toBe(false);
  const saved = archive.slice(),
    restored = Archive.restore(saved);
  saved[0].name = "Other";
  expect(restored.items[0].name).toBe("Renamed");
  restored.remove(chat);
  expect(restored.items).toEqual([]);
});

test("archive restoration rejects invalid records and ignores unknown providers", () => {
  for (const value of [null, {}, [{ ...chat, session: "" }], [{ ...chat, archived_at: -1 }], [{ ...chat, name: null }]])
    expect(() => Archive.restore(value)).toThrow("InvalidAgentArchive");
  expect(Archive.restore([{ ...chat, provider: "future" }]).items).toEqual([]);
});

test("live rows exclude all bindings of archived chats while other workspaces stay independent", () => {
  const runtime = new mirror.Runtime();
  try {
    runtime.receive(null as any, {
      workspaces: [1, 2].map(id => ({
        id,
        archived_chats: id === 1 ? [chat] : [],
        model: {
          nodes: [1, 2, 3].map(pane => ({ pane: pane + (id - 1) * 3 })),
          tabs: [0, 1, 2].map(root => ({ id: root + 1 + (id - 1) * 3, root, title: "" })),
          revision: 0,
        },
      })),
      panes: [1, 2, 3, 4, 5, 6].map(id => ({
        id,
        workspace: id > 3 ? 2 : 1,
        agent: { provider: "claude", session: id === 3 ? "other-chat" : chat.session },
      })),
      headless_sessions: [{ id: 10, workspace: 1, provider: "claude", session: chat.session }],
    });
    expect(agentRows.rows(runtime, runtime.workspaces.items[0], 100).map(row => row.entry.target)).toEqual([
      { pane: 3 },
    ]);
    expect(agentRows.rows(runtime, runtime.workspaces.items[0], 100, true)).toHaveLength(4);
    expect(agentRows.rows(runtime, runtime.workspaces.items[1], 100)).toHaveLength(3);
  } finally {
    runtime.destroy();
  }
});
