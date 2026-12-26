import { useCallback, useEffect, useState } from "react";
import {
  webAccessApi,
  type WebAccessPolicy,
} from "../../../api/modules/webAccess";

/**
 * Host-wide networking policy, read by the chat surface.
 *
 * The policy itself is managed in Settings (Models → 联网); the chat side
 * only consumes it so it can hide the web entry points instead of exposing
 * scattered networking toggles. A short-lived cache keeps navigation cheap
 * while still picking up a change made in Settings moments earlier.
 */
const CACHE_TTL_MS = 20_000;

let cached: { policy: WebAccessPolicy; at: number } | null = null;
let inflight: Promise<WebAccessPolicy | null> | null = null;

function fetchPolicy(): Promise<WebAccessPolicy | null> {
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return Promise.resolve(cached.policy);
  }
  if (!inflight) {
    inflight = webAccessApi
      .get()
      .then((policy) => {
        cached = { policy, at: Date.now() };
        return policy;
      })
      .catch(() => null)
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

/** Drop the cached policy so the next read hits the server. */
export function invalidateWebAccessPolicy(): void {
  cached = null;
}

export function useWebAccessPolicy(): {
  policy: WebAccessPolicy | null;
  refresh: () => Promise<void>;
} {
  const [policy, setPolicy] = useState<WebAccessPolicy | null>(
    cached?.policy ?? null,
  );

  const refresh = useCallback(async () => {
    const next = await fetchPolicy();
    if (next) setPolicy(next);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchPolicy().then((next) => {
      if (!cancelled && next) setPolicy(next);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // The policy usually changes in Settings, in another tab or route — pick it
  // up when the user comes back to the chat.
  useEffect(() => {
    const onFocus = () => {
      if (cached && Date.now() - cached.at < CACHE_TTL_MS) return;
      void refresh();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  return { policy, refresh };
}
