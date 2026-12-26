/** Chat nav view: chronological recent conversations vs user-created project groups. */

export type ChatNavView = "recent" | "grouped";

const STORAGE_KEY = "octop:chat-nav-view";

export function chatNavViewKey(userId?: number | null): string {
  return userId == null || userId <= 0
    ? STORAGE_KEY
    : `${STORAGE_KEY}:${userId}`;
}

export function readChatNavView(userId?: number | null): ChatNavView {
  try {
    const raw = localStorage.getItem(chatNavViewKey(userId));
    if (raw === "recent" || raw === "grouped") return raw;
  } catch {
    // private mode / quota
  }
  return "recent";
}

export function writeChatNavView(
  view: ChatNavView,
  userId?: number | null,
): ChatNavView {
  try {
    localStorage.setItem(chatNavViewKey(userId), view);
  } catch {
    // private mode / quota
  }
  return view;
}
