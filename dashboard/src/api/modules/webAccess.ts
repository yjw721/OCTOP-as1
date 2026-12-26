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

export const webAccessApi = {
  get: () => request<WebAccessPolicy>("/web-access"),

  update: (body: WebAccessUpdate) =>
    request<WebAccessPolicy>("/web-access", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
};
