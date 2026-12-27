import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));

vi.mock("../../../api/request", () => ({ request: requestMock }));

import { ApiResponseError } from "../../../api/responseError";
import { useThreadExecution } from "./useThreadExecution";

describe("useThreadExecution", () => {
  beforeEach(() => {
    requestMock.mockReset();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("stops polling when the thread returns 404", async () => {
    requestMock.mockRejectedValue(new ApiResponseError(404, null, null));

    const hook = renderHook(() => useThreadExecution("ag1", "deleted-thread"));
    await waitFor(() => expect(requestMock).toHaveBeenCalledTimes(1));
    expect(hook.result.current.phase).toBe("idle");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
    });
    expect(requestMock).toHaveBeenCalledTimes(1);
  });

  it("keeps polling after transient errors", async () => {
    requestMock
      .mockRejectedValueOnce(new Error("network blip"))
      .mockResolvedValue({ phase: "running", blocks_input: true, partial_text: "" });

    const hook = renderHook(() => useThreadExecution("ag1", "thr1"));
    await waitFor(() => expect(requestMock).toHaveBeenCalledTimes(1));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    await waitFor(() => expect(hook.result.current.phase).toBe("running"));
    expect(requestMock).toHaveBeenCalledTimes(2);
  });

  it("resumes polling when the thread id changes", async () => {
    requestMock.mockImplementation(async (_path: string) =>
      _path.includes("stale")
        ? Promise.reject(new ApiResponseError(404, null, null))
        : { phase: "idle", blocks_input: false, partial_text: "" },
    );

    const hook = renderHook(
      ({ threadId }: { threadId: string }) => useThreadExecution("ag1", threadId),
      { initialProps: { threadId: "stale" } },
    );
    await waitFor(() => expect(requestMock).toHaveBeenCalledTimes(1));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(requestMock).toHaveBeenCalledTimes(1);

    hook.rerender({ threadId: "fresh" });
    await waitFor(() => expect(requestMock).toHaveBeenCalledTimes(2));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(requestMock).toHaveBeenCalledTimes(3);
  });
});
