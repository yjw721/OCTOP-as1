import type { ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  pathname: "/chat",
  chatSidebarOpen: true,
  setChatSidebarOpen: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock("react-router-dom", () => ({
  useLocation: () => ({ pathname: state.pathname }),
  useNavigate: () => state.navigate,
  Routes: ({ children }: { children: ReactNode }) => children,
  Route: ({ path, element }: { path: string; element: ReactNode }) =>
    path === state.pathname ? element : null,
}));

vi.mock("../Sidebar", () => ({ default: () => <aside /> }));

vi.mock("../../components/PageLoading", () => ({
  default: () => <div data-testid="page-loading" />,
}));

vi.mock("../../context/ServiceRestartContext", () => ({
  ServiceRestartProvider: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("../../context/BackupOperationContext", () => ({
  BackupOperationProvider: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("../../context/LayoutModeContext", () => ({
  useLayoutMode: () => ({ layoutMode: "classic" }),
}));

vi.mock("../../components/PwaUpdatePrompt", () => ({ default: () => null }));
vi.mock("../../components/PwaInstallPrompt", () => ({
  PwaAutoPrompt: () => null,
}));
vi.mock("../../components/RequirePermission", () => ({
  default: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../utils/permissions", () => ({
  routeNeedsPermission: () => false,
}));

vi.mock("../../routes", () => ({
  routeConfigs: [
    { path: "/chat", useWrapper: true },
    { path: "/tasks", element: <div data-testid="tasks-page" /> },
  ],
  resolveSelectedKey: (path: string) => path.slice(1),
  FULLSCREEN_PATHS: new Set(["/chat"]),
  MOBILE_FULLSCREEN_PATHS: new Set(["/chat"]),
  SELF_HEADER_PATHS: new Set(["/chat"]),
  isWorkbenchPath: () => false,
}));

vi.mock("../../pages/Chat", () => ({
  default: () => <div data-testid="chat-page" />,
}));

vi.mock("../../pages/Control/Workbench", () => ({
  default: () => <div data-testid="workbench-page" />,
}));

vi.mock("../../pages/Chat/hooks/useChatSidebarState", () => ({
  useChatSidebarOpen: () => [state.chatSidebarOpen, state.setChatSidebarOpen],
}));

vi.mock("../../pages/Chat/chatRailEvents", () => ({
  EXPAND_CHAT_RAIL_EVENT: "octop:expand-chat-rail",
}));

vi.mock("../../hooks/useIsMobile", () => ({ useIsMobile: () => false }));
vi.mock("../../hooks/useKeyboardOffset", () => ({
  useKeyboardOffset: () => undefined,
}));
vi.mock("../../hooks/useDashboardPushToast", () => ({
  useDashboardPushToast: () => undefined,
}));
vi.mock("../../hooks/useDesktopChrome", () => ({
  useDesktopChromeStyle: () => null,
}));
vi.mock("../../hooks/useWindowFullscreen", () => ({
  useWindowFullscreen: () => false,
}));
vi.mock("../../hooks/useRailShortcuts", () => ({
  useRailShortcuts: () => undefined,
}));

import styles from "../../components/RailEdgeControl.module.less";
import {
  NAV_RAIL_KEYBOARD_STEP,
  NAV_RAIL_WIDTH_DEFAULT,
  NAV_RAIL_WIDTH_KEY,
  NAV_RAIL_WIDTH_MAX,
  NAV_RAIL_WIDTH_MIN,
} from "../navRailWidth";
import MainLayout from "./index";

beforeEach(() => {
  state.pathname = "/chat";
  state.chatSidebarOpen = true;
  vi.clearAllMocks();
  localStorage.clear();
});

afterEach(cleanup);

describe("左侧导航接缝", () => {
  it("竖线中间保留收起按钮，不提供展开对话历史", () => {
    const { container } = render(<MainLayout />);

    const button = screen.getByRole("button", { name: "收起导航栏" });
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(button.querySelector("svg")?.getAttribute("class")).toContain(
      "chevron-left",
    );
    expect(container.querySelector(`.${styles.line}`)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "展开对话历史" }),
    ).not.toBeInTheDocument();
  });

  it("列表收起时接缝也不提供对话历史按钮", () => {
    state.chatSidebarOpen = false;
    render(<MainLayout />);

    expect(
      screen.getByRole("button", { name: "收起导航栏" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "展开对话历史" }),
    ).not.toBeInTheDocument();
  });

  it("导航收起时竖线中间是展开按钮", () => {
    localStorage.setItem("octop:sidebar:collapsed", "true");
    render(<MainLayout />);
    const button = screen.getByRole("button", { name: "展开导航栏" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button.querySelector("svg")?.getAttribute("class")).toContain(
      "chevron-right",
    );
  });

  it("不在对话路由上时不提供展开对话历史", () => {
    state.pathname = "/tasks";
    state.chatSidebarOpen = false;
    render(<MainLayout />);
    expect(
      screen.queryByRole("button", { name: /展开对话历史|收起对话历史/ }),
    ).toBeNull();
  });
});

describe("导航栏宽度拉伸", () => {
  /**
   * jsdom has no PointerEvent, so `fireEvent.pointerDown` would drop
   * `clientX` / `button` and the drag session would never start.
   */
  function firePointer(
    target: Element | Document,
    type: string,
    clientX: number,
    button = 0,
  ) {
    const ev = new Event(type, { bubbles: true, cancelable: true }) as Event & {
      clientX: number;
      button: number;
      pointerId: number;
    };
    Object.defineProperty(ev, "clientX", { value: clientX });
    Object.defineProperty(ev, "button", { value: button });
    Object.defineProperty(ev, "pointerId", { value: 1 });
    act(() => {
      target.dispatchEvent(ev);
    });
  }

  it("展开时接缝提供可拖拽的宽度调节把手", () => {
    render(<MainLayout />);

    const grip = screen.getByRole("separator", { name: "调整导航栏宽度" });
    expect(grip).toHaveAttribute("aria-orientation", "vertical");
    expect(grip).toHaveAttribute("aria-valuenow", String(NAV_RAIL_WIDTH_DEFAULT));
    expect(grip).toHaveAttribute("aria-valuemin", String(NAV_RAIL_WIDTH_MIN));
    expect(grip).toHaveAttribute("aria-valuemax", String(NAV_RAIL_WIDTH_MAX));
    expect(grip).toHaveAttribute("tabindex", "0");
  });

  it("拖动把手后宽度写入本地存储", () => {
    render(<MainLayout />);

    const grip = screen.getByRole("separator", { name: "调整导航栏宽度" });
    firePointer(grip, "pointerdown", 100);
    firePointer(document, "pointermove", 160);
    firePointer(document, "pointerup", 160);

    expect(localStorage.getItem(NAV_RAIL_WIDTH_KEY)).toBe(
      String(NAV_RAIL_WIDTH_DEFAULT + 60),
    );
    expect(
      screen.getByRole("separator", { name: "调整导航栏宽度" }),
    ).toHaveAttribute("aria-valuenow", String(NAV_RAIL_WIDTH_DEFAULT + 60));
  });

  it("方向键微调宽度", () => {
    render(<MainLayout />);

    const grip = screen.getByRole("separator", { name: "调整导航栏宽度" });
    grip.focus();
    act(() => {
      grip.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    });

    expect(localStorage.getItem(NAV_RAIL_WIDTH_KEY)).toBe(
      String(NAV_RAIL_WIDTH_DEFAULT + NAV_RAIL_KEYBOARD_STEP),
    );
  });

  it("导航栏收起时不提供把手", () => {
    localStorage.setItem("octop:sidebar:collapsed", "true");
    render(<MainLayout />);

    expect(
      screen.queryByRole("separator", { name: "调整导航栏宽度" }),
    ).toBeNull();
  });
});
