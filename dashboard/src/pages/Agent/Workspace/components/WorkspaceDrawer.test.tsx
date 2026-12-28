import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "antd";

const TREE_COLLAPSED_KEY = "octop:workspace-drawer-tree-collapsed";

vi.mock("../../../../api/request", () => ({
  request: vi.fn(async () => ({ ok: true })),
  requestBlob: vi.fn(),
  requestUpload: vi.fn(),
}));

vi.mock("../../../../api/modules/workspace", () => ({
  workspaceApi: {
    deleteWorkspaceFile: vi.fn(),
    mkdirWorkspaceDir: vi.fn(),
    createWorkspaceFile: vi.fn(),
    moveWorkspaceFile: vi.fn(),
    downloadWorkspaceArchive: vi.fn(),
    importWorkspaceArchive: vi.fn(),
  },
}));

vi.mock("../../../../context/AgentContext", () => ({
  useAgent: () => ({
    agents: [{ agent_id: "agent-1", name: "Demo", state: "running" }],
  }),
}));

vi.mock("../../../../hooks/useIsMobile", () => ({
  useIsMobile: () => false,
}));

vi.mock("../../../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "UTC",
}));

vi.mock("./FileViewer", () => ({
  default: () => <div data-testid="file-viewer" />,
}));

import { request } from "../../../../api/request";
import WorkspaceDrawer from "./WorkspaceDrawer";

function renderEmbedded() {
  return render(
    <App>
      <WorkspaceDrawer
        agentId="agent-1"
        open
        onClose={() => undefined}
        embedded
      />
    </App>,
  );
}

describe("WorkspaceDrawer embedded tree", () => {
  beforeEach(() => {
    localStorage.removeItem(TREE_COLLAPSED_KEY);
    vi.mocked(request).mockClear();
    vi.mocked(request).mockResolvedValue({ ok: true });
  });

  it("hides the folder tree by default in the chat dock", async () => {
    renderEmbedded();

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "显示目录树" }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("tree")).not.toBeInTheDocument();
  });

  it("keeps the folder tree visible when the user last expanded it", async () => {
    localStorage.setItem(TREE_COLLAPSED_KEY, "0");
    renderEmbedded();

    await waitFor(() => {
      expect(screen.getByRole("tree")).toBeInTheDocument();
    });
    expect(
      screen.getByRole("button", { name: "收起目录树" }),
    ).toBeInTheDocument();
  });

  it("uses explicit agent prop when agentId is not in current user's AgentContext", async () => {
    render(
      <App>
        <WorkspaceDrawer
          agentId="other-user-agent"
          agent={{
            agent_id: "other-user-agent",
            name: "Other User Expert",
            state: "running",
          }}
          open
          onClose={() => undefined}
          embedded
        />
      </App>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "显示目录树" }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByText("chat.pickAgent")).not.toBeInTheDocument();
  });

  it("opens an arbitrary host path through the host bridge API", async () => {
    renderEmbedded();
    const toolbarBtn = await screen.findByRole("button", {
      name: "打开本地路径",
    });
    await userEvent.click(toolbarBtn);

    const dialog = await screen.findByRole("dialog");
    const input = within(dialog).getByPlaceholderText(
      /输入或粘贴本地目录或文件路径/,
    );
    await userEvent.type(input, "E:\\AIsoftware\\demo");
    await userEvent.click(
      within(dialog).getByRole("button", { name: /打\s*开/ }),
    );

    await waitFor(() => {
      expect(request).toHaveBeenCalledWith(
        "/api/workspace/open-local-path",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ path: "E:\\AIsoftware\\demo" }),
        }),
      );
    });
  });
});
