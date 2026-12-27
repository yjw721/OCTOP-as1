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

function entry(
  id: string,
  name: string,
  projectId: string | null,
  pinned = false,
): NavSessionEntry {
  return {
    agent: agent1,
    session: {
      id,
      threadId: id,
      name,
      updatedAt: today,
      channelType: "dashboard",
      projectId,
      pinned,
      hasActivity: true,
    } as NavSessionEntry["session"],
  };
}

const entries: NavSessionEntry[] = [
  entry("thread-1", "检查报告低级错误", "proj-a"),
  entry("thread-2", "资产准则检索", "proj-a"),
  entry("thread-3", "税务政策对比", null, true),
];

const projectA = {
  project_id: "proj-a",
  name: "资产评估项目",
  description: "",
  color: "",
  created_at: 0,
  updated_at: 0,
  thread_count: 2,
};

const projectB = {
  ...projectA,
  project_id: "proj-b",
  name: "税务项目",
  thread_count: 0,
};

/** Locate the checkbox of the conversation row that shows ``name``. */
function checkboxFor(name: string): HTMLElement {
  const row = screen.getByText(name).closest("div[role='button']");
  const box = row?.querySelector("input[type='checkbox']") as HTMLElement | null;
  if (!box) throw new Error(`no checkbox for conversation "${name}"`);
  return box;
}

function renderNav(
  props: Partial<React.ComponentProps<typeof RecentGroupedNav>> = {},
) {
  return render(
    <MemoryRouter>
      <RecentGroupedNav
        view="grouped"
        entries={entries}
        projects={[projectA, projectB]}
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
        {...props}
      />
    </MemoryRouter>,
  );
}

describe("Recent grouped nav — batch management", () => {
  beforeEach(() => {
    vi.spyOn(octopThreadsApi, "list").mockResolvedValue([]);
    vi.spyOn(chatProjectApi, "list").mockResolvedValue({
      projects: [projectA, projectB],
      ungrouped_count: 1,
    });
  });

  it("enters batch mode and shows a checkbox per conversation", async () => {
    const user = userEvent.setup();
    renderNav();
    await user.click(screen.getByRole("button", { name: /批量管理/ }));
    expect(
      await screen.findByRole("button", { name: /退出批量管理/ }),
    ).toBeInTheDocument();
    expect(screen.getAllByLabelText("选择对话")).toHaveLength(3);
    // The per-row overflow menu is hidden while selecting.
    expect(screen.queryAllByLabelText("More")).toHaveLength(0);
    // No selection yet → only a quiet "select all" entry is shown, not the full action bar.
    expect(screen.queryByRole("button", { name: /对话\s*·\s*已选/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^置顶$/ })).toBeNull();
  });

  it("counts the selected conversations and pins them all at once", async () => {
    const user = userEvent.setup();
    const onPin = vi.fn();
    renderNav({ onPin });
    await user.click(screen.getByRole("button", { name: /批量管理/ }));
    await screen.findAllByLabelText("选择对话");
    await user.click(checkboxFor("检查报告低级错误"));
    await user.click(checkboxFor("资产准则检索"));
    expect(screen.getByRole("button", { name: /对话\s*·\s*已选\s*2/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^置顶$/ }));
    await waitFor(() => {
      expect(onPin).toHaveBeenCalledTimes(2);
    });
    expect(onPin).toHaveBeenCalledWith("local-expert", "thread-1", true);
    expect(onPin).toHaveBeenCalledWith("local-expert", "thread-2", true);
  });

  it("stays in batch mode after an action so the next batch can follow", async () => {
    const user = userEvent.setup();
    const onPin = vi.fn();
    renderNav({ onPin });
    await user.click(screen.getByRole("button", { name: /批量管理/ }));
    await screen.findAllByLabelText("选择对话");
    await user.click(checkboxFor("检查报告低级错误"));
    await user.click(screen.getByRole("button", { name: /^置顶$/ }));
    await waitFor(() => {
      expect(onPin).toHaveBeenCalledTimes(1);
    });
    // Batch mode stays active, but the action bar hides once the selection is cleared.
    expect(screen.getByRole("button", { name: /退出批量管理/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /对话\s*·\s*已选/ })).toBeNull();
  });

  it("unpins a selected conversation that was already pinned", async () => {
    const user = userEvent.setup();
    const onPin = vi.fn();
    renderNav({ onPin });
    await user.click(screen.getByRole("button", { name: /批量管理/ }));
    await screen.findAllByLabelText("选择对话");
    await user.click(checkboxFor("税务政策对比"));
    await user.click(screen.getByRole("button", { name: /取消置顶/ }));
    await waitFor(() => {
      expect(onPin).toHaveBeenCalledWith("local-expert", "thread-3", false);
    });
  });

  it("selects every visible conversation with the select-all button", async () => {
    const user = userEvent.setup();
    const onPin = vi.fn();
    renderNav({ onPin });
    await user.click(screen.getByRole("button", { name: /批量管理/ }));
    await user.click(await screen.findByRole("button", { name: /^全选/ }));
    expect(screen.getByRole("button", { name: /对话\s*·\s*已选\s*3/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^置顶$/ }));
    await waitFor(() => {
      expect(onPin).toHaveBeenCalledTimes(3);
    });
  });

  it("moves every selected conversation into one group", async () => {
    const user = userEvent.setup();
    const assign = vi.spyOn(chatProjectApi, "assignThread").mockResolvedValue({
      thread_id: "thread-1",
      project_id: "proj-b",
    });
    const unassign = vi
      .spyOn(chatProjectApi, "unassignThread")
      .mockResolvedValue({ thread_id: "thread-1", project_id: null });
    renderNav();
    await user.click(screen.getByRole("button", { name: /批量管理/ }));
    // Pick the conversation by name so the assertion does not depend on the
    // order the rows happen to be rendered in.
    await user.click(checkboxFor("检查报告低级错误"));
    await user.click(screen.getByRole("button", { name: /^移动到$/ }));
    // The drop-down lists the group names; the nav rows carry them too, so
    // the menu entry has to be picked explicitly.
    await user.click(await screen.findByRole("menuitem", { name: "税务项目" }));
    await waitFor(() => {
      expect(assign).toHaveBeenCalledTimes(1);
    });
    // The conversation leaves its old group first, then joins the new one.
    expect(unassign).toHaveBeenCalledWith("proj-a", "thread-1");
    expect(assign).toHaveBeenCalledWith("proj-b", "thread-1");
  });

  it("deletes every selected conversation after confirmation", async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();
    renderNav({ onDelete });
    await user.click(screen.getByRole("button", { name: /批量管理/ }));
    await screen.findAllByLabelText("选择对话");
    await user.click(checkboxFor("检查报告低级错误"));
    await user.click(checkboxFor("资产准则检索"));
    await user.click(screen.getByRole("button", { name: /^删除$/ }));
    // antd inserts a space between two CJK characters in button labels.
    await user.click(await screen.findByRole("button", { name: /确\s*认/ }));
    await waitFor(() => {
      expect(onDelete).toHaveBeenCalledTimes(2);
    });
    expect(onDelete).toHaveBeenCalledWith("local-expert", "thread-1", false);
  });

  it("selects groups and deletes them after confirmation", async () => {
    const user = userEvent.setup();
    const remove = vi.spyOn(chatProjectApi, "remove").mockResolvedValue({
      deleted: true,
      project_id: "proj-a",
      unlinked_threads: 2,
    });
    renderNav();
    await user.click(screen.getByRole("button", { name: /批量管理/ }));
    // Both groups are selectable in batch mode; pick the first one.
    await user.click((await screen.findAllByLabelText("选择分组"))[0]);
    expect(screen.getByRole("button", { name: /分组\s*·\s*已选\s*1/ })).toBeInTheDocument();
    // Switch the toolbar to the group target.
    await user.click(screen.getByRole("button", { name: /分组\s*·\s*已选\s*1/ }));
    await user.click(screen.getByRole("button", { name: /删除/ }));
    await user.click(await screen.findByRole("button", { name: /确\s*认/ }));
    await waitFor(() => {
      expect(remove).toHaveBeenCalledWith("proj-a");
    });
  });

  it("moves the conversations of the selected group into another group", async () => {
    const user = userEvent.setup();
    const assign = vi.spyOn(chatProjectApi, "assignThread").mockResolvedValue({
      thread_id: "thread-1",
      project_id: "proj-b",
    });
    const unassign = vi
      .spyOn(chatProjectApi, "unassignThread")
      .mockResolvedValue({ thread_id: "thread-1", project_id: null });
    renderNav();
    await user.click(screen.getByRole("button", { name: /批量管理/ }));
    await user.click((await screen.findAllByLabelText("选择分组"))[0]);
    await user.click(screen.getByRole("button", { name: /分组\s*·\s*已选\s*1/ }));
    await user.click(screen.getByRole("button", { name: /移动组内对话/ }));
    await user.click(await screen.findByRole("menuitem", { name: "税务项目" }));
    await waitFor(() => {
      expect(assign).toHaveBeenCalledWith("proj-b", "thread-1");
    });
    expect(unassign).toHaveBeenCalledWith("proj-a", "thread-1");
    expect(unassign).toHaveBeenCalledWith("proj-a", "thread-2");
  });

  it("keeps empty groups visible so they can be selected in bulk", async () => {
    const user = userEvent.setup();
    renderNav();
    // An empty group is visible in the normal view too — otherwise a freshly
    // created group would look like it was never created.
    expect(screen.getByText("税务项目")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /批量管理/ }));
    // In batch mode it stays visible, otherwise it could never be bulk-managed.
    expect(await screen.findByText("税务项目")).toBeInTheDocument();
    const checkboxes = screen.getAllByLabelText("选择分组");
    expect(checkboxes).toHaveLength(2);
    await user.click(checkboxes[1]);
    expect(screen.getByRole("button", { name: /分组\s*·\s*已选\s*1/ })).toBeInTheDocument();
  });

  it("shows a newly created group in the grouped view", async () => {
    const user = userEvent.setup();
    const created = vi.spyOn(chatProjectApi, "create").mockResolvedValue({
      project_id: "proj-new",
      name: "新项目组",
      description: "",
      color: "",
      created_at: 0,
      updated_at: 0,
      thread_count: 0,
    });
    const onProjectsChanged = vi.fn();
    renderNav({ onProjectsChanged });
    // Open the project menu of the nav header and pick "new group".
    await user.click(screen.getByRole("button", { name: /新建分组/ }));
    await user.click(await screen.findByRole("menuitem", { name: /新建分组/ }));
    await user.type(screen.getByPlaceholderText("输入分组名称"), "新项目组");
    await user.click(screen.getByRole("button", { name: /确\s*认/ }));
    await waitFor(() => {
      expect(created).toHaveBeenCalledWith({ name: "新项目组" });
    });
    expect(onProjectsChanged).toHaveBeenCalled();
  });

  it("lists a group with no conversations even when nothing else exists", () => {
    renderNav({
      entries: [],
      projects: [{ ...projectA, thread_count: 0 }],
    });
    // The group header survives the "no conversations" state.
    expect(screen.getByText("资产评估项目")).toBeInTheDocument();
    expect(screen.getByText("还没有对话，选择一个专家开始聊天。")).toBeInTheDocument();
  });

  it("clears the selection when batch mode is exited", async () => {
    const user = userEvent.setup();
    renderNav();
    await user.click(screen.getByRole("button", { name: /批量管理/ }));
    await screen.findAllByLabelText("选择对话");
    await user.click(checkboxFor("检查报告低级错误"));
    expect(screen.getByRole("button", { name: /对话\s*·\s*已选\s*1/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /退出批量管理/ }));
    expect(screen.queryByLabelText("选择对话")).toBeNull();
    expect(screen.getByRole("button", { name: /批量管理/ })).toBeInTheDocument();
  });
});
