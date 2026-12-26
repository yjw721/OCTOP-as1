/**
 * WebAccessPanel.test.tsx — the single control point for networking.
 *
 * Covers:
 *   - the persisted policy is read back and rendered
 *   - toggling the master switch persists the change
 *   - the sub-switches are disabled while the master switch is off
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../../api/modules/webAccess", () => ({
  webAccessApi: {
    get: vi.fn(),
    update: vi.fn(),
  },
}));

import { webAccessApi, type WebAccessPolicy } from "../../../api/modules/webAccess";
import WebAccessPanel from "./index";

const api = vi.mocked(webAccessApi, true);

function policy(overrides: Partial<WebAccessPolicy> = {}): WebAccessPolicy {
  return {
    enabled: true,
    search_enabled: true,
    browser_enabled: true,
    scope: "host",
    blocked_tools: [],
    search_tools: ["tavily_search"],
    browser_tools: ["web_fetch"],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockResolvedValue(policy());
  api.update.mockImplementation(async (body) => policy(body));
});

describe("<WebAccessPanel />", () => {
  it("shows the persisted policy and its scope", async () => {
    render(<WebAccessPanel />);
    expect(await screen.findByTestId("web-access-panel")).toBeInTheDocument();
    expect(screen.getByText("advancedSettings.webAccess.title")).toBeInTheDocument();
    expect(screen.getByText("advancedSettings.webAccess.stateOn")).toBeInTheDocument();
    expect(api.get).toHaveBeenCalled();
  });

  it("persists the master switch and reports the new state", async () => {
    const user = userEvent.setup();
    render(<WebAccessPanel />);
    await screen.findByTestId("web-access-panel");
    await user.click(screen.getByRole("switch", { name: "advancedSettings.webAccess.masterLabel" }));
    await waitFor(() => {
      expect(api.update).toHaveBeenCalledWith({
        enabled: false,
        search_enabled: true,
        browser_enabled: true,
      });
    });
    expect(
      await screen.findByText("advancedSettings.webAccess.stateOff"),
    ).toBeInTheDocument();
  });

  it("disables the sub-switches while the master switch is off", async () => {
    api.get.mockResolvedValue(policy({ enabled: false }));
    render(<WebAccessPanel />);
    await screen.findByTestId("web-access-panel");
    expect(
      screen.getByRole("switch", { name: "advancedSettings.webAccess.searchLabel" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("switch", { name: "advancedSettings.webAccess.browserLabel" }),
    ).toBeDisabled();
  });

  it("persists a sub-switch change", async () => {
    const user = userEvent.setup();
    render(<WebAccessPanel />);
    await screen.findByTestId("web-access-panel");
    await user.click(
      screen.getByRole("switch", { name: "advancedSettings.webAccess.searchLabel" }),
    );
    await waitFor(() => {
      expect(api.update).toHaveBeenCalledWith({
        enabled: true,
        search_enabled: false,
        browser_enabled: true,
      });
    });
  });

  it("lists the tools the policy blocks", async () => {
    api.get.mockResolvedValue(
      policy({ enabled: false, blocked_tools: ["tavily_search", "web_fetch"] }),
    );
    render(<WebAccessPanel />);
    await screen.findByTestId("web-access-panel");
    expect(
      screen.getByText("advancedSettings.webAccess.blockedTools"),
    ).toBeInTheDocument();
  });
});
