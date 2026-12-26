import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../Experts/components/EditAgentDrawer", () => ({
  default: () => null,
}));
vi.mock("../../Experts/components/TeamDrawer", () => ({
  default: () => null,
}));
vi.mock("../../Experts/components/CreateFromExpertDrawer", () => ({
  default: () => null,
}));
vi.mock("../../Settings/AdvancedSettings/BridgeSettings", () => ({
  default: () => null,
}));
import {
  octopThreadsApi,
  type OctopThread,
} from "../../../api/modules/octopThreads";
import type { OctopAgent } from "../../../context/AgentContext";
import { emitSessionEvent } from "../hooks/chatStore";
import type { Session } from "../hooks/useSessions";
import MinimalAgentSessionNav from "./MinimalAgentSessionNav";

function agent(
  partial: Pick<OctopAgent, "id" | "agent_id" | "name">,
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
  agent({ id: 2, agent_id: "shared", name: "共享专家" }),
  agent({ id: 1, agent_id: "other", name: "其他专家" }),
];

function threads(agentId: string, count: number): OctopThread[] {
  return Array.from({ length: count }, (_, index) => ({
    thread_id: `${agentId}-${index + 1}`,
    title: `${agentId} 会话 ${index + 1}`,
    channel_type: "dashboard",
    session_key: `${agentId}:dash`,
    last_active: 1000 - index,
    created_at: 1000 - index,
    has_messages: true,
  }));
}

function pageFor(agentId: string): OctopThread[] {
  return threads(agentId, agentId === "other" ? 10 : 23);
}

function asSession(row: OctopThread): Session {
  return {
    id: row.thread_id,
    threadId: row.thread_id,
    name: row.title ?? "",
    updatedAt: new Date(row.last_active * 1000).toISOString(),
    channelType: "dashboard",
  };
}

function renderNav(
  extra?: Partial<ComponentProps<typeof MinimalAgentSessionNav>>,
) {
  const onSelect = extra?.onSelect ?? vi.fn();
  const view = render(
    <MemoryRouter>
      <MinimalAgentSessionNav
        agents={agents}
        activeId={null}
        activeAgentId={null}
        activeSessions={[]}
        onSelect={onSelect}
        onAgentSelect={vi.fn()}
        onNewChat={vi.fn()}
        onDeleteActive={vi.fn()}
        onRenameActive={vi.fn()}
        onPinActive={vi.fn()}
        onFork={vi.fn()}
        {...extra}
      />
    </MemoryRouter>,
  );
  return { ...view, onSelect };
}

/**
 * The recent/grouped navigation loads the full cross-expert session catalog
 * instead of paginating one expert section at a time. These tests cover the
 * catalog behaviour that replaced the old per-expert "展开更多" button.
 */
describe("minimal expert conversation catalog", () => {
  const list = vi.spyOn(octopThreadsApi, "list");

  beforeEach(() => {
    localStorage.clear();
    list.mockReset();
    list.mockImplementation(async (id: string, limit = 50) =>
      pageFor(id).slice(0, limit),
    );
  });

  it("reloads expert sessions from the refresh button", async () => {
    renderNav();
    await screen.findByText("shared 会话 10");
    const callsBefore = list.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "刷新会话" }));
    await waitFor(() => {
      expect(list.mock.calls.length).toBeGreaterThan(callsBefore);
    });
  });

  it("lists sessions across experts and keeps them when the live page is shorter", async () => {
    const { onSelect, rerender } = renderNav();
    await screen.findByText("shared 会话 10");
    expect(screen.getByText("shared 会话 23")).toBeInTheDocument();
    expect(screen.getByText("other 会话 10")).toBeInTheDocument();
    expect(screen.queryByText("展开更多")).toBeNull();

    fireEvent.click(screen.getByText("shared 会话 11"));
    expect(onSelect).toHaveBeenCalledWith("shared-11", "shared");

    rerender(
      <MemoryRouter>
        <MinimalAgentSessionNav
          agents={agents}
          activeId="shared-11"
          activeAgentId="shared"
          activeSessions={pageFor("shared").slice(0, 10).map(asSession)}
          onSelect={onSelect}
          onAgentSelect={vi.fn()}
          onNewChat={vi.fn()}
          onDeleteActive={vi.fn()}
          onRenameActive={vi.fn()}
          onPinActive={vi.fn()}
          onFork={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText("shared 会话 11")).toBeInTheDocument();
    expect(screen.getByText("shared 会话 23")).toBeInTheDocument();
  });

  it("recovers from a catalog request failure on refresh", async () => {
    renderNav();
    await screen.findByText("shared 会话 10");
    list.mockRejectedValueOnce(new Error("network"));
    fireEvent.click(screen.getByRole("button", { name: "刷新会话" }));
    await waitFor(() => {
      expect(list.mock.calls.length).toBeGreaterThan(2);
    });
    fireEvent.click(screen.getByRole("button", { name: "刷新会话" }));
    await screen.findByText("shared 会话 23");
  });

  it("keeps the catalog consistent when a session event fires during loading", async () => {
    let resolveOlder: (value: OctopThread[]) => void = () => {};
    renderNav();
    await screen.findByText("shared 会话 10");
    list.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOlder = resolve;
        }),
    );
    fireEvent.click(screen.getByRole("button", { name: "刷新会话" }));
    act(() => {
      emitSessionEvent({
        kind: "sessionsChanged",
        sessionId: "shared-1",
        agentId: "shared",
      });
    });
    await act(async () => {
      resolveOlder(pageFor("shared"));
    });
    await screen.findByText("shared 会话 23");
    expect(list).toHaveBeenCalledWith("shared", 100);
  });

  it("searches the full session catalog without the legacy expand button", async () => {
    renderNav();
    await screen.findByText("shared 会话 10");
    expect(screen.queryByText("展开更多")).toBeNull();

    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "会话 23" },
    });
    await screen.findByText("shared 会话 23");
    expect(screen.queryByText("shared 会话 10")).toBeNull();

    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "" },
    });
    await screen.findByText("shared 会话 10");
  });

  it("clears the working spinner in place on turnSettled without refetching", async () => {
    list.mockImplementation(async (id: string, limit = 50) => {
      const rows = pageFor(id).slice(0, limit);
      if (id === "shared") {
        return rows.map((row) =>
          row.thread_id === "shared-1" ? { ...row, turn_active: true } : row,
        );
      }
      return rows;
    });

    renderNav();
    // This fork renders the expert name once per session row inside the
    // recent/grouped buckets, so the expert label alone is not unique.
    // Anchor the section on the working session row instead.
    const shared = (await screen.findByText("shared 会话 1")).closest("section")!;
    await within(shared).findByLabelText("chat.sessionWorking");
    const callsBefore = list.mock.calls.length;

    act(() => {
      emitSessionEvent({
        kind: "turnSettled",
        sessionId: "shared-1",
        agentId: "shared",
        lastTurn: {
          id: "turn-1",
          status: "aborted",
          phase: "done",
          updated_at: 1,
        },
      });
    });

    await waitFor(() => {
      expect(within(shared).queryByLabelText("chat.sessionWorking")).toBeNull();
    });
    expect(list.mock.calls.length).toBe(callsBefore);
  });
});
