import { Provider } from "./providers";

export interface Key {
  provider: Provider;
  session: string;
}
export interface Chat extends Key {
  name: string;
  cwd: string;
  account: string;
  archived_at: number;
  last_message_at: number;
}
export const same = (a: Key, b: Key): boolean => a.provider === b.provider && a.session === b.session;
const validSession = (session: unknown): session is string =>
  typeof session === "string" &&
  session.length > 0 &&
  Buffer.byteLength(session) <= 256 &&
  !/[\x00-\x1f\x7f]/.test(session);

/** Workspace archives retain conversations after their terminals close. */
export class Archive {
  items: Chat[] = [];
  slice(): Chat[] {
    return this.items.map(chat => ({ ...chat }));
  }
  has(key: Key): boolean {
    return this.items.some(chat => same(chat, key));
  }
  add(chat: Chat): void {
    if (!validSession(chat.session)) throw Error("InvalidAgentArchive");
    const previous = this.items.find(item => same(item, chat));
    if (previous) Object.assign(previous, chat, { archived_at: previous.archived_at });
    else this.items.push({ ...chat });
  }
  remove(key: Key): void {
    this.items = this.items.filter(chat => !same(chat, key));
  }
  static restore(value: unknown): Archive {
    if (!Array.isArray(value)) throw Error("InvalidAgentArchive");
    const archive = new Archive();
    for (const chat of value) {
      if (
        !chat ||
        typeof chat !== "object" ||
        typeof chat.provider !== "string" ||
        !validSession(chat.session) ||
        !["name", "cwd", "account"].every(field => typeof chat[field] === "string") ||
        !["archived_at", "last_message_at"].every(field => Number.isSafeInteger(chat[field]) && chat[field] >= 0)
      )
        throw Error("InvalidAgentArchive");
      const provider = Provider.parse(chat.provider);
      if (provider)
        archive.add({
          provider,
          session: chat.session,
          name: chat.name,
          cwd: chat.cwd,
          account: chat.account,
          archived_at: chat.archived_at,
          last_message_at: chat.last_message_at,
        });
    }
    return archive;
  }
}
