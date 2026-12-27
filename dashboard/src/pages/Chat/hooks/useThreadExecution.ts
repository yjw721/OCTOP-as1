import { useEffect, useState } from "react";
import { request } from "../../../api/request";
import { ApiResponseError } from "../../../api/responseError";
import type { HitlActionRequest } from "../../../api/types/hitl";

export interface ThreadExecution {
  phase: "idle" | "queued" | "running" | "waiting_approval";
  blocks_input: boolean;
  partial_text: string;
  pending_id?: string;
  action_requests?: HitlActionRequest[];
  run_id?: string;
  cron_id?: string;
}

const IDLE: ThreadExecution = {
  phase: "idle",
  blocks_input: false,
  partial_text: "",
  action_requests: [],
};

export function useThreadExecution(
  agentId: string | null,
  threadId: string | null,
): ThreadExecution {
  const [execution, setExecution] = useState<ThreadExecution>(IDLE);

  useEffect(() => {
    if (!agentId || !threadId) {
      setExecution(IDLE);
      return;
    }
    let cancelled = false;
    let stopped = false;
    let timer: number | null = null;
    const stopPolling = () => {
      stopped = true;
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const load = async () => {
      if (stopped) return;
      try {
        const row = await request<ThreadExecution>(
          `/agents/${encodeURIComponent(agentId)}/threads/${encodeURIComponent(
            threadId,
          )}/execution`,
        );
        if (!cancelled) setExecution(row);
      } catch (err) {
        if (cancelled) return;
        // A 404 means the thread no longer exists (deleted or stale tab):
        // keep polling it every 3s forever only produces endless 404s.
        if (err instanceof ApiResponseError && err.status === 404) stopPolling();
        setExecution(IDLE);
      }
    };
    void load();
    timer = window.setInterval(() => {
      void load();
    }, 3000);
    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [agentId, threadId]);

  return execution;
}
