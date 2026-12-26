import { useCallback, useEffect, useState } from "react";
import {
  chatProjectApi,
  type ChatProject,
} from "../../../api/modules/chatProject";

/** User-created conversation groups, shared by the recent / grouped nav views. */
export function useChatProjects() {
  const [projects, setProjects] = useState<ChatProject[]>([]);
  const [loading, setLoading] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const data = await chatProjectApi.list();
      setProjects(data.projects);
    } catch {
      // keep last known groups; the create/rename controls still work
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { projects, loading, reload };
}
