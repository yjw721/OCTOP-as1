import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, vi } from "vitest";

vi.mock("../../Experts/components/EditAgentDrawer", () => ({
  default: () => null,
}));
vi.mock("../../Experts/components/TeamDrawer", () => ({
  default: ({ open }: { open: boolean }) =>
    open ? <div role="dialog" aria-label="team-drawer" /> : null,
}));
vi.mock("../../Experts/components/CreateFromExpertDrawer", () => ({
  default: () => null,
}));
vi.mock("../../Settings/AdvancedSettings/BridgeSettings", () => ({
  default: ({ createOnly }: { createOnly?: boolean }) =>
    createOnly ? <div role="dialog" aria-label="cloud-drawer" /> : null,
}));
import type { OctopAgent } from "../../../context/AgentContext";
import { octopThreadsApi } from "../../../api/modules/octopThreads";
import { chatProjectApi } from "../../../api/modules/chatProject";
import MinimalAgentSessionNav from "./MinimalAgentSessionNav";
import SessionList from "./SessionList";

function agent(
  partial: Pick<OctopAgent, "agent_id" | "name"> &
    Partial<Pick<OctopAgent, "kind" | "bridge">>,
): OctopAgent {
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

const agents = [
  agent({ agent_id: "local-expert", name: "本地专家" }),
  {
    ...agent({
      agent_id: "bridge:c1:expert",
      name: "云端专家",
      bridge: true,
    }),
    bridge_connection_name: "对端实验室",
  },
  agent({ agent_id: "local-team", name: "本地团队", kind: "team" }),
];

const today = new Date().toISOString();
const yesterday = new Date(Date.now() - 86400000).toISOString();

const sessions = [
  {
    id: "thread-1",
    name: "检查报告低级错误",
    threadId: "thread-1",
    updatedAt: today,
    channelType: "dashboard",
    projectId: "proj-a",
    hasActivity: true,
  },
  {
    id: "thread-2",
    name: "资产准则检索",
    threadId: "thread-2",
    updatedAt: yesterday,
    channelType: "dashboard",
    hasActivity: true,
  },
];

function renderList() {
  render(
    <MemoryRouter>
      <SessionList
        agents={agents}
        sessions={sessions}
        activeId={null}
        activeAgentId="local-expert"
        hasMore={false}
        loadingMore={false}
        onLoadMore={() => undefined}
        onFetchAllSessions={() => undefined}
        onSelect={() => undefined}
        onAgentSelect={() => undefined}
        onNewChat={() => undefined}
        onDelete={() => undefined}
        onRename={() => undefined}
        onPin={() => undefined}
        onFork={() => undefined}
      />
    </MemoryRouter>,
  );
}

describe("Chat nav recent / grouped views", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(octopThreadsApi, "list").mockResolvedValue([]);
    vi.spyOn(chatProjectApi, "list").mockResolvedValue({
      projects: [
        {
          project_id: "proj-a",
          name: "资产评估项目",
          description: "",
          color: "",
          created_at: 0,
          updated_at: 0,
          thread_count: 1,
        },
      ],
      ungrouped_count: 1,
    });
  });

  it("shows the recent / grouped tabs instead of expert / team / cloud", () => {
    renderList();
    expect(screen.getByRole("tab", { name: "最近" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("tab", { name: "分组" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "专家" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "团队" })).not.toBeInTheDocument();
  });

  it("lists recent conversations with their expert label", () => {
    renderList();
    expect(screen.getByText("检查报告低级错误")).toBeInTheDocument();
    expect(screen.getByText("资产准则检索")).toBeInTheDocument();
    expect(screen.getByText("今天")).toBeInTheDocument();
    expect(screen.getByText("昨天")).toBeInTheDocument();
    expect(screen.getAllByText("本地专家").length).toBeGreaterThan(0);
  });

  it("groups conversations by user-created project", async () => {
    const user = userEvent.setup();
    renderList();
    await user.click(screen.getByRole("tab", { name: "分组" }));
    expect(screen.getByText("资产评估项目")).toBeInTheDocument();
    expect(screen.getByText("未分组")).toBeInTheDocument();
    expect(screen.getByText("检查报告低级错误")).toBeInTheDocument();
  });

  it("filters conversations by search query", async () => {
    const user = userEvent.setup();
    renderList();
    const search = screen.getByRole("searchbox");
    await user.type(search, "准则");
    expect(screen.queryByText("检查报告低级错误")).not.toBeInTheDocument();
    expect(screen.getByText("资产准则检索")).toBeInTheDocument();
  });

  it("opens create drawers from the nav overflow menu", async () => {
    const user = userEvent.setup();
    renderList();
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    expect(await screen.findByText("创建专家")).toBeInTheDocument();
    expect(screen.getByText("创建团队")).toBeInTheDocument();
    expect(screen.getByText("添加云端")).toBeInTheDocument();
  });

  it("exposes a new-conversation primary action", () => {
    renderList();
    expect(
      screen.getByRole("button", { name: "新建对话" }),
    ).toBeInTheDocument();
  });

  it("renders both views in the minimal nav too", () => {
    render(
      <MemoryRouter>
        <MinimalAgentSessionNav
          agents={agents}
          activeId={null}
          activeAgentId="local-expert"
          activeSessions={sessions}
          onSelect={() => undefined}
          onAgentSelect={() => undefined}
          onNewChat={() => undefined}
          onDeleteActive={() => undefined}
          onRenameActive={() => undefined}
          onPinActive={() => undefined}
          onFork={() => undefined}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole("tab", { name: "最近" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "分组" })).toBeInTheDocument();
    expect(screen.getByRole("searchbox")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "新建对话" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "更多操作" }),
    ).toBeInTheDocument();
  });

  it("hides aborted label in session rows while keeping failed label", () => {
    render(
      <MemoryRouter initialEntries={["/chat"]}>
        <SessionList
          agents={[agent({ agent_id: "local-expert", name: "本地专家" })]}
          sessions={[
            {
              id: "thr_aborted",
              threadId: "thr_aborted",
              name: "已中止的对话",
              updatedAt: null,
              channelType: "dashboard",
              lastTurn: {
                id: "t1",
                status: "aborted",
                phase: "ended",
                resume_count: 0,
              },
            },
            {
              id: "thr_failed",
              threadId: "thr_failed",
              name: "失败的对话",
              updatedAt: null,
              channelType: "dashboard",
              lastTurn: {
                id: "t2",
                status: "failed",
                phase: "ended",
                resume_count: 0,
              },
            },
          ]}
          activeId={null}
          activeAgentId="local-expert"
          hasMore={false}
          loadingMore={false}
          onLoadMore={() => undefined}
          onFetchAllSessions={() => undefined}
          onSelect={() => undefined}
          onAgentSelect={() => undefined}
          onNewChat={() => undefined}
          onDelete={() => undefined}
          onRename={() => undefined}
          onPin={() => undefined}
          onFork={() => undefined}
        />
      </MemoryRouter>,
    );

    expect(screen.queryByText("chat.turn.aborted")).toBeNull();
    expect(screen.getByText("chat.turn.failed")).toBeInTheDocument();
  });
});
