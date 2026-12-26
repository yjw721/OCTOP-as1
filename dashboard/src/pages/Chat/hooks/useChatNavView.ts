import { useCallback, useEffect, useState } from "react";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import {
  readChatNavView,
  writeChatNavView,
  type ChatNavView,
} from "../utils/chatNavView";

/** Per-user chat nav view (recent / grouped), shared by both nav layouts. */
export function useChatNavView() {
  const userId = useCurrentUser()?.id ?? null;
  const [view, setViewState] = useState<ChatNavView>(() =>
    readChatNavView(userId),
  );

  useEffect(() => {
    setViewState(readChatNavView(userId));
  }, [userId]);

  const setView = useCallback(
    (next: ChatNavView) => {
      setViewState(writeChatNavView(next, userId));
    },
    [userId],
  );

  return { view, setView };
}
