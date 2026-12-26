import { request } from "../request";

/**
 * Host-wide networking (联网) policy.
 *
 * Every network capability is governed from Settings → Models → 联网 so the
 * chat surface never exposes scattered networking toggles. The policy is
 * persisted server-side and applies to every expert and team on this host.
 */
export interface WebAccessPolicy {
  /** Master switch for every network capability. */
  enabled: boolean;
  /** Web-search tools are available. */
  search_enabled: boolean;
  /** Page fetch / browser automation / desktop capture are available. */
  browser_enabled: boolean;
  /** Where the policy applies: ``host`` covers every expert and team. */
  scope: string;
  /** Tool names the policy currently keeps away from the model. */
  blocked_tools: string[];
  search_tools: string[];
  browser_tools: string[];
}

export interface WebAccessUpdate {
  enabled: boolean;
  search_enabled: boolean;
  browser_enabled: boolean;
}

/**
 * Per-endpoint connectivity verdict from the outbound probe.
 *
 * ``blocked_by_firewall`` means the host is allowed to leave but the egress
 * allow list rejects it — a different fix from a dead network.
 */
export type OutboundStatus =
  | "reachable"
  | "blocked_by_firewall"
  | "dns_failure"
  | "timed_out"
  | "unreachable"
  | "invalid_url";

export interface OutboundProbeResult {
  label: string;
  url: string;
  host: string;
  port: number;
  status: OutboundStatus;
  latency_ms?: number | null;
  detail: string;
  resolved_ips: string[];
}

export interface OutboundProbeReport {
  ok: boolean;
  checked: number;
  reachable: number;
  blocked: number;
  results: OutboundProbeResult[];
}

export const webAccessApi = {
  get: () => request<WebAccessPolicy>("/web-access"),

  update: (body: WebAccessUpdate) =>
    request<WebAccessPolicy>("/web-access", {
      method: "PUT",
      body: JSON.stringify(body),
    }),

  /** Probe every configured provider's base URL and classify the outcome. */
  diagnostics: () => request<OutboundProbeReport>("/web-access/diagnostics"),
};
