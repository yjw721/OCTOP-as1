import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OctopAgent } from "../../../context/AgentContext";
import { chatProjectApi } from "../../../api/modules/chatProject";
import { octopThreadsApi } from "../../../api/modules/octopThreads";
import RecentGroupedNav, { type NavSessionEntry } from "./RecentGroupedNav";

function agent(partial: Pick<OctopAgent, "agent_id" | "name">): OctopAgent {
  return {
    description: null,
    persona_mbti: null,
    default_model: null,
    system_prompt: null,
    template_name: null,
    state: "running",
    last_error: null,
    icon: null,
    icon_name: null,
    icon_url: null,
    color: null,
    config: {},
    ...partial,
  };
}

const agent1 = agent({ agent_id: "local-expert", name: "本地专家" });
const today = new Date().toISOString();

function entry(id: string, name: string, projectId: string | null): NavSessionEntry {
  return {
    agent: agent1,
    session: {
      id,
      threadId: id,
      name,
      updatedAt: today,
      channelType: "dashboard",
      projectId,
      hasActivity: true,
    } as NavSessionEntry["session"],
  };
}

const entries: NavSessionEntry[] = [
  entry("thread-1", "检查报告低级错误", "proj-a"),
  entry("thread-2", "资产准则检索", null),
];

const projectA = {
  project_id: "proj-a",
  name: "资产评估项目",
  description: "",
  color: "",
  created_at: 0,
  updated_at: 0,
  thread_count: 1,
};

const projectB = {
  ...projectA,
  project_id: "proj-b",
  name: "税务项目",
  thread_count: 0,
};

function renderNav(projects = [projectA, projectB]) {
  return render(
    <MemoryRouter>
      <RecentGroupedNav
        view="grouped"
        entries={entries}
        projects={projects}
        activeId={null}
        activeAgentId="local-expert"
        searchQuery=""
        liveWorkingIds={new Set<string>()}
        onSelect={() => undefined}
        onDelete={() => undefined}
        onRename={() => undefined}
        onPin={() => undefined}
        onFork={() => undefined}
        onContribute={() => undefined}
      />
    </MemoryRouter>,
  );
}

describe("Recent grouped nav — group management", () => {
  beforeEach(() => {
    vi.spyOn(octopThreadsApi, "list").mockResolvedValue([]);
    vi.spyOn(chatProjectApi, "list").mockResolvedValue({
      projects: [projectA, projectB],
      ungrouped_count: 1,
    });
  });

  it("exposes a per-group overflow menu with rename and delete", async () => {
    const user = userEvent.setup();
    renderNav();
    await user.click(screen.getAllByLabelText("管理分组")[0]);
    expect(await screen.findByText("重命名")).toBeInTheDocument();
    expect(screen.getByText("删除")).toBeInTheDocument();
  });

  it("deletes a group after confirmation and reports the moved conversations", async () => {
    const user = userEvent.setup();
    const remove = vi
      .spyOn(chatProjectApi, "remove")
      .mockResolvedValue({
        deleted: true,
        project_id: "proj-a",
        unlinked_threads: 1,
      });
    renderNav();
    await user.click(screen.getAllByLabelText("管理分组")[0]);
    await user.click(await screen.findByText("删除"));
    // antd inserts a space between two CJK characters in button labels.
    await user.click(
      await screen.findByRole("button", { name: /确\s*认/ }),
    );
    await waitFor(() => {
      expect(remove).toHaveBeenCalledWith("proj-a");
    });
  });

  it("moves a conversation into another group", async () => {
    const user = userEvent.setup();
    const assign = vi.spyOn(chatProjectApi, "assignThread").mockResolvedValue({
      thread_id: "thread-2",
      project_id: "proj-b",
    });
    const unassign = vi
      .spyOn(chatProjectApi, "unassignThread")
      .mockResolvedValue({ thread_id: "thread-2", project_id: null });
    renderNav();
    // Open the row menu of the ungrouped conversation.
    const rows = screen.getAllByText("资产准则检索");
    const row = rows[rows.length - 1].closest("div[role='button']");
    expect(row).not.toBeNull();
    await user.click(row as HTMLElement);
    await user.click(
      row?.parentElement?.querySelector("button[aria-label='More']") as HTMLElement,
    );
    await user.click(await screen.findByText("移动到分组"));
    // The group name also appears in the nav itself, so the menu entry has to
    // be picked explicitly.
    await user.click(await screen.findByRole("menuitem", { name: "税务项目" }));
    await waitFor(() => {
      expect(assign).toHaveBeenCalledWith("proj-b", "thread-2");
    });
    expect(unassign).not.toHaveBeenCalled();
  });
});
