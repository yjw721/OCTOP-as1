import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { KeyboardEvent, PointerEvent } from "react";
import {
  NAV_RAIL_KEYBOARD_STEP,
  NAV_RAIL_WIDTH_DEFAULT,
  NAV_RAIL_WIDTH_KEY,
  NAV_RAIL_WIDTH_MAX,
  NAV_RAIL_WIDTH_MIN,
  clampNavRailWidth,
  navRailWidthVars,
  readNavRailWidth,
  useNavRailWidth,
  writeNavRailWidth,
} from "./navRailWidth";

/** jsdom has no PointerEvent — plain Event + a clientX property works. */
function firePointer(target: EventTarget, type: string, clientX: number) {
  const ev = new Event(type, { bubbles: true }) as Event & { clientX: number };
  Object.defineProperty(ev, "clientX", { value: clientX });
  target.dispatchEvent(ev);
}

function makeGrip() {
  const grip = document.createElement("div");
  grip.setPointerCapture = vi.fn();
  grip.releasePointerCapture = vi.fn();
  grip.hasPointerCapture = vi.fn(() => true);
  return grip;
}

function pointerDownEvent(grip: HTMLElement, clientX: number) {
  return {
    button: 0,
    pointerId: 1,
    clientX,
    clientY: 0,
    currentTarget: grip,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  } as unknown as PointerEvent<HTMLDivElement>;
}

function keyEvent(key: string) {
  return {
    key,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  } as unknown as KeyboardEvent<HTMLDivElement>;
}

/** Attach a rail element to the hook's ref so width writes are observable. */
function attachRail(ref: React.RefObject<HTMLDivElement>) {
  const rail = document.createElement("div");
  (ref as { current: HTMLDivElement | null }).current = rail;
  return rail;
}

describe("nav rail width helpers", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("clamps the width into the allowed range", () => {
    expect(clampNavRailWidth(NAV_RAIL_WIDTH_MIN - 50)).toBe(NAV_RAIL_WIDTH_MIN);
    expect(clampNavRailWidth(NAV_RAIL_WIDTH_MAX + 50)).toBe(NAV_RAIL_WIDTH_MAX);
    expect(clampNavRailWidth(300)).toBe(300);
  });

  it("falls back to the default when nothing is stored", () => {
    expect(readNavRailWidth()).toBe(NAV_RAIL_WIDTH_DEFAULT);
  });

  it("ignores corrupt or out-of-range stored values", () => {
    localStorage.setItem(NAV_RAIL_WIDTH_KEY, "not-a-number");
    expect(readNavRailWidth()).toBe(NAV_RAIL_WIDTH_DEFAULT);

    localStorage.setItem(NAV_RAIL_WIDTH_KEY, "12");
    expect(readNavRailWidth()).toBe(NAV_RAIL_WIDTH_DEFAULT);

    localStorage.setItem(NAV_RAIL_WIDTH_KEY, "99999");
    expect(readNavRailWidth()).toBe(NAV_RAIL_WIDTH_DEFAULT);
  });

  it("round-trips the width through localStorage", () => {
    writeNavRailWidth(300);
    expect(localStorage.getItem(NAV_RAIL_WIDTH_KEY)).toBe("300");
    expect(readNavRailWidth()).toBe(300);
  });

  it("clamps the value it persists", () => {
    writeNavRailWidth(NAV_RAIL_WIDTH_MAX + 100);
    expect(localStorage.getItem(NAV_RAIL_WIDTH_KEY)).toBe(
      String(NAV_RAIL_WIDTH_MAX),
    );
  });

  it("keeps the macOS traffic-light inset in the min width", () => {
    const vars = navRailWidthVars(260);
    expect(vars.width).toBe("260px");
    expect(vars.minWidth).toBe(
      "max(260px, var(--window-controls-inset-start, 0px))",
    );
  });
});

describe("useNavRailWidth", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("starts from the default width", () => {
    const { result } = renderHook(() => useNavRailWidth());
    expect(result.current.width).toBe(NAV_RAIL_WIDTH_DEFAULT);
    expect(result.current.isResizing).toBe(false);
  });

  it("starts from the persisted width", () => {
    localStorage.setItem(NAV_RAIL_WIDTH_KEY, "300");
    const { result } = renderHook(() => useNavRailWidth());
    expect(result.current.width).toBe(300);
  });

  it("resizes the rail while dragging and persists on pointerup", async () => {
    const { result } = renderHook(() => useNavRailWidth());
    const rail = attachRail(result.current.railElRef);
    const grip = makeGrip();

    act(() => {
      result.current.handleResizeStart(pointerDownEvent(grip, 100));
    });
    expect(result.current.isResizing).toBe(true);

    act(() => {
      firePointer(document, "pointermove", 180);
    });
    // Moves are rAF-batched, so the DOM width lands on the next frame.
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(rail.style.width).toBe("300px");

    act(() => {
      firePointer(document, "pointerup", 180);
    });

    expect(result.current.isResizing).toBe(false);
    expect(result.current.width).toBe(300);
    expect(localStorage.getItem(NAV_RAIL_WIDTH_KEY)).toBe("300");
    expect(rail.style.width).toBe("300px");
  });

  it("drags in both directions", () => {
    const { result } = renderHook(() => useNavRailWidth());
    const rail = attachRail(result.current.railElRef);
    const grip = makeGrip();

    act(() => {
      result.current.handleResizeStart(pointerDownEvent(grip, 200));
    });
    act(() => {
      firePointer(document, "pointermove", 170);
    });
    act(() => {
      firePointer(document, "pointerup", 170);
    });

    expect(result.current.width).toBe(NAV_RAIL_WIDTH_DEFAULT - 30);
    expect(rail.style.width).toBe(`${NAV_RAIL_WIDTH_DEFAULT - 30}px`);
  });

  it("clamps the drag to the allowed range", () => {
    const { result } = renderHook(() => useNavRailWidth());
    const grip = makeGrip();

    act(() => {
      result.current.handleResizeStart(pointerDownEvent(grip, 100));
    });
    act(() => {
      firePointer(document, "pointermove", 5000);
    });
    act(() => {
      firePointer(document, "pointerup", 5000);
    });

    expect(result.current.width).toBe(NAV_RAIL_WIDTH_MAX);
  });

  it("ignores non-primary buttons", () => {
    const { result } = renderHook(() => useNavRailWidth());
    const grip = makeGrip();

    const event = pointerDownEvent(grip, 100);
    (event as unknown as { button: number }).button = 2;

    act(() => {
      result.current.handleResizeStart(event);
    });
    expect(result.current.isResizing).toBe(false);

    act(() => {
      firePointer(document, "pointermove", 300);
    });
    expect(result.current.width).toBe(NAV_RAIL_WIDTH_DEFAULT);
  });

  it("resizes with the arrow keys", () => {
    const { result } = renderHook(() => useNavRailWidth());

    act(() => {
      result.current.handleResizeKeyDown(keyEvent("ArrowRight"));
    });
    expect(result.current.width).toBe(NAV_RAIL_WIDTH_DEFAULT + NAV_RAIL_KEYBOARD_STEP);

    act(() => {
      result.current.handleResizeKeyDown(keyEvent("ArrowLeft"));
    });
    expect(result.current.width).toBe(NAV_RAIL_WIDTH_DEFAULT);
  });

  it("jumps to the bounds with Home and End", () => {
    const { result } = renderHook(() => useNavRailWidth());

    act(() => {
      result.current.handleResizeKeyDown(keyEvent("End"));
    });
    expect(result.current.width).toBe(NAV_RAIL_WIDTH_MAX);

    act(() => {
      result.current.handleResizeKeyDown(keyEvent("Home"));
    });
    expect(result.current.width).toBe(NAV_RAIL_WIDTH_MIN);
  });

  it("restores the default width with Enter", () => {
    localStorage.setItem(NAV_RAIL_WIDTH_KEY, "340");
    const { result } = renderHook(() => useNavRailWidth());

    act(() => {
      result.current.handleResizeKeyDown(keyEvent("Enter"));
    });
    expect(result.current.width).toBe(NAV_RAIL_WIDTH_DEFAULT);
    expect(localStorage.getItem(NAV_RAIL_WIDTH_KEY)).toBe(
      String(NAV_RAIL_WIDTH_DEFAULT),
    );
  });

  it("ignores keys it does not handle", () => {
    const { result } = renderHook(() => useNavRailWidth());
    const ev = keyEvent("a");
    act(() => {
      result.current.handleResizeKeyDown(ev);
    });
    expect(result.current.width).toBe(NAV_RAIL_WIDTH_DEFAULT);
    expect(ev.preventDefault).not.toHaveBeenCalled();
  });

  it("resets the width on double-click", () => {
    localStorage.setItem(NAV_RAIL_WIDTH_KEY, "360");
    const { result } = renderHook(() => useNavRailWidth());
    const rail = attachRail(result.current.railElRef);

    act(() => {
      result.current.resetWidth();
    });

    expect(result.current.width).toBe(NAV_RAIL_WIDTH_DEFAULT);
    expect(localStorage.getItem(NAV_RAIL_WIDTH_KEY)).toBe(
      String(NAV_RAIL_WIDTH_DEFAULT),
    );
    expect(rail.style.width).toBe(`${NAV_RAIL_WIDTH_DEFAULT}px`);
  });
});
