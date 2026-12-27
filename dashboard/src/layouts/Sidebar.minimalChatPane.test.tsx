import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Sidebar's import graph reaches pdfjs, which reads DOMMatrix at load time.
vi.hoisted(() => {
  if (typeof globalThis.DOMMatrix === "undefined") {
    globalThis.DOMMatrix = class DOMMatrix {} as unknown as typeof DOMMatrix;
  }
});
import { LayoutModeProvider } from "../context/LayoutModeContext";
import {
  LAYOUT_MODE_KEY,
  MINIMAL_NAV_PANE_KEY,
} from "./layoutModeStorage";
import Sidebar from "./Sidebar";
import styles from "./Sidebar.module.less";

vi.mock("../components/AvatarDropdown", () => ({ default: () => null }));
vi.mock("../components/AppVersionBadge", () => ({ default: () => null }));
vi.mock("../components/CurrentVersionBadge", () => ({ default: () => null }));
vi.mock("../hooks/useUpdateStatus", () => ({
  useUpdateStatus: () => ({ hasUpdate: false }),
}));
vi.mock("../hooks/useServerCapabilities", () => ({
  useServerCapabilities: () => ({ mobileEnabled: false, loading: false }),
}));
// Keep the settings groups in the catalog so Sidebar keeps minimalPane="settings".
vi.mock("../utils/permissions", () => ({
  navAllowed: () => true,
  userCan: () => true,
}));

function renderMinimalSidebar(initialPath = "/chat/agent-1/thread-1") {
  return render(
    <LayoutModeProvider>
      <MemoryRouter initialEntries={[initialPath]}>
        <Sidebar
          selectedKey="chat"
          collapsed={false}
          onToggle={() => undefined}
          isMobile={false}
        />
      </MemoryRouter>
    </LayoutModeProvider>,
  );
}

describe("minimal layout — clicking 对话 shows the conversation list", () => {
  beforeEach(() => {
    localStorage.setItem(LAYOUT_MODE_KEY, "minimal");
    localStorage.setItem(MINIMAL_NAV_PANE_KEY, "settings");
  });

  it("switches from the settings pane to the records pane when 对话 is clicked", async () => {
    const { container } = renderMinimalSidebar();
    const settingsPane = container.querySelector<HTMLElement>(
      `.${styles.minimalSettingsPane}`,
    );
    const recordsPane = container.querySelector<HTMLElement>(
      `.${styles.minimalRecordsPane}`,
    );
    expect(settingsPane?.hidden).toBe(false);
    expect(recordsPane?.hidden).toBe(true);

    await userEvent.setup().click(
      container.querySelector<HTMLButtonElement>('[data-nav-key="chat"] button')!,
    );

    expect(localStorage.getItem(MINIMAL_NAV_PANE_KEY)).toBe("records");
    expect(settingsPane?.hidden).toBe(true);
    expect(recordsPane?.hidden).toBe(false);
  });

  it("also opens the conversation list when already on /chat with a thread open", async () => {
    localStorage.setItem(MINIMAL_NAV_PANE_KEY, "settings");
    const { container } = renderMinimalSidebar("/chat/agent-1/thread-1");
    const recordsPane = container.querySelector<HTMLElement>(
      `.${styles.minimalRecordsPane}`,
    );
    expect(recordsPane?.hidden).toBe(true);

    await userEvent.setup().click(
      container.querySelector<HTMLButtonElement>('[data-nav-key="chat"] button')!,
    );

    expect(recordsPane?.hidden).toBe(false);
  });
});
