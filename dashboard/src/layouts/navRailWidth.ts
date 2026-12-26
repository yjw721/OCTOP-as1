import {
  useCallback,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import { beginPointerDragSession } from "../hooks/usePointerDragSession";
import { EXPANDED_WIDTH } from "./sidebarNav";

/** Persisted width of the desktop left nav rail. */
export const NAV_RAIL_WIDTH_KEY = "octop:nav-rail:width";

/** Narrowest the rail may get — the nav labels still need room. */
export const NAV_RAIL_WIDTH_MIN = 180;
/** Widest the rail may get before it starts eating the workspace. */
export const NAV_RAIL_WIDTH_MAX = 420;
/** Restored by double-clicking the resize grip. */
export const NAV_RAIL_WIDTH_DEFAULT = EXPANDED_WIDTH;

/** Pixels per arrow-key press on the focused resize grip. */
export const NAV_RAIL_KEYBOARD_STEP = 16;

export function clampNavRailWidth(n: number): number {
  return Math.min(NAV_RAIL_WIDTH_MAX, Math.max(NAV_RAIL_WIDTH_MIN, n));
}

/** Read the persisted rail width, ignoring out-of-range or corrupt values. */
export function readNavRailWidth(): number {
  try {
    const raw = localStorage.getItem(NAV_RAIL_WIDTH_KEY);
    if (!raw) return NAV_RAIL_WIDTH_DEFAULT;
    const n = Number.parseInt(raw, 10);
    if (
      Number.isFinite(n) &&
      n >= NAV_RAIL_WIDTH_MIN &&
      n <= NAV_RAIL_WIDTH_MAX
    ) {
      return n;
    }
  } catch {
    /* ignore */
  }
  return NAV_RAIL_WIDTH_DEFAULT;
}

export function writeNavRailWidth(width: number): void {
  try {
    localStorage.setItem(NAV_RAIL_WIDTH_KEY, String(clampNavRailWidth(width)));
  } catch {
    /* ignore */
  }
}

/**
 * Width style for the rail element.
 *
 * The ``max()`` keeps the macOS traffic-light inset visible even if the user
 * shrinks the rail below it — same expression the collapsed rail uses.
 */
export function navRailWidthVars(width: number): {
  width: string;
  minWidth: string;
} {
  return {
    width: `${width}px`,
    minWidth: `max(${width}px, var(--window-controls-inset-start, 0px))`,
  };
}

function applyNavRailWidth(el: HTMLElement | null, width: number) {
  if (!el) return;
  const vars = navRailWidthVars(width);
  el.style.width = vars.width;
  el.style.minWidth = vars.minWidth;
}

/**
 * Desktop nav rail width with a drag-to-resize handle.
 *
 * During the drag the width is written straight to the rail DOM (rAF-batched
 * by ``beginPointerDragSession``) so React does not re-render the whole nav
 * tree on every pointermove. React state and localStorage commit on
 * pointerup only.
 */
export function useNavRailWidth(): {
  width: number;
  isResizing: boolean;
  railElRef: RefObject<HTMLDivElement>;
  handleResizeStart: (event: PointerEvent<HTMLDivElement>) => void;
  handleResizeKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  resetWidth: () => void;
} {
  const [width, setWidth] = useState(readNavRailWidth);
  const [isResizing, setIsResizing] = useState(false);
  const widthRef = useRef(width);
  widthRef.current = width;
  const railElRef = useRef<HTMLDivElement>(null);
  const startRef = useRef({ x: 0, width: 0 });
  const pendingRef = useRef<number | null>(null);

  const commit = useCallback((next: number) => {
    const clamped = clampNavRailWidth(next);
    widthRef.current = clamped;
    applyNavRailWidth(railElRef.current, clamped);
    setWidth(clamped);
    writeNavRailWidth(clamped);
  }, []);

  const handleResizeStart = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();

      const handle = event.currentTarget as HTMLElement;
      setIsResizing(true);
      startRef.current = { x: event.clientX, width: widthRef.current };
      pendingRef.current = widthRef.current;

      beginPointerDragSession({
        pointerId: event.pointerId,
        target: handle,
        cursor: "col-resize",
        onMove: (clientX) => {
          const next = clampNavRailWidth(
            startRef.current.width + clientX - startRef.current.x,
          );
          pendingRef.current = next;
          widthRef.current = next;
          applyNavRailWidth(railElRef.current, next);
        },
        onEnd: () => {
          const finalWidth = pendingRef.current ?? widthRef.current;
          pendingRef.current = null;
          setIsResizing(false);
          widthRef.current = finalWidth;
          applyNavRailWidth(railElRef.current, finalWidth);
          setWidth(finalWidth);
          writeNavRailWidth(finalWidth);
        },
      });
    },
    [],
  );

  const handleResizeKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const current = widthRef.current;
      let next: number | null = null;
      switch (event.key) {
        case "ArrowLeft":
          next = current - NAV_RAIL_KEYBOARD_STEP;
          break;
        case "ArrowRight":
          next = current + NAV_RAIL_KEYBOARD_STEP;
          break;
        case "Home":
          next = NAV_RAIL_WIDTH_MIN;
          break;
        case "End":
          next = NAV_RAIL_WIDTH_MAX;
          break;
        case "Enter":
        case " ":
          next = NAV_RAIL_WIDTH_DEFAULT;
          break;
        default:
          return;
      }
      event.preventDefault();
      event.stopPropagation();
      commit(next);
    },
    [commit],
  );

  const resetWidth = useCallback(() => {
    commit(NAV_RAIL_WIDTH_DEFAULT);
  }, [commit]);

  return {
    width,
    isResizing,
    railElRef,
    handleResizeStart,
    handleResizeKeyDown,
    resetWidth,
  };
}
