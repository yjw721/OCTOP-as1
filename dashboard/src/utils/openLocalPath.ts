/**
 * Browser-side entry point for opening an arbitrary host path in Windows
 * Explorer via the Octop host bridge.
 *
 * The Octop backend runs in a Linux container and cannot call Win32 APIs.
 * It forwards the path through the shared ``octop-data/host-bridge`` mount to
 * a user-level daemon on the host (``octop-local-open/install-host-bridge.ps1``),
 * which launches Explorer directly — no browser external-protocol prompt.
 *
 * The path is never mapped or restricted by the container.
 */

import { request } from "../api/request";

export interface HostOpenLocalPathResult {
  ok: boolean;
  kind?: "directory" | "file";
  path?: string;
  message?: string;
}

/**
 * Normalize user-pasted input: strip surrounding quotes and whitespace,
 * reject empty / control-character strings. Path shape itself is not
 * restricted — host paths (drive letters, UNC, POSIX) are all allowed.
 */
export function normalizeLocalPathInput(raw: string): string {
  let value = raw.trim();
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    value = value.slice(1, -1).trim();
  }
  if (!value) return "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return "";
  }
  return value;
}

/** Ask the backend to have the host bridge open *raw* in Windows Explorer. */
export async function requestHostOpenLocalPath(
  raw: string,
): Promise<HostOpenLocalPathResult> {
  const path = normalizeLocalPathInput(raw);
  if (!path) throw new Error("empty local path");
  return request<HostOpenLocalPathResult>("/api/workspace/open-local-path", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path }),
  });
}
