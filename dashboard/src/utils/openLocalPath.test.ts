import { beforeEach, describe, expect, it, vi } from "vitest";
import { request } from "../api/request";
import {
  normalizeLocalPathInput,
  requestHostOpenLocalPath,
} from "./openLocalPath";

vi.mock("../api/request", () => ({
  request: vi.fn(async () => ({ ok: true })),
}));

describe("openLocalPath", () => {
  beforeEach(() => {
    vi.mocked(request).mockClear();
    vi.mocked(request).mockResolvedValue({ ok: true });
  });

  it("normalizes quoted and whitespace-padded paths", () => {
    expect(
      normalizeLocalPathInput('  "E:\\AIsoftware\\Octop开源工作台\\octop-data"  '),
    ).toBe("E:\\AIsoftware\\Octop开源工作台\\octop-data");
    expect(normalizeLocalPathInput("  /tmp/report.docx  ")).toBe(
      "/tmp/report.docx",
    );
  });

  it("rejects empty and control-character input", () => {
    expect(normalizeLocalPathInput("")).toBe("");
    expect(normalizeLocalPathInput('""')).toBe("");
    expect(normalizeLocalPathInput("C:\\foo\u0000bar")).toBe("");
  });

  it("posts the normalized path to the host bridge endpoint", async () => {
    const result = await requestHostOpenLocalPath(
      '  "E:\\AIsoftware\\Octop开源工作台\\a b.docx"  ',
    );
    expect(result).toEqual({ ok: true });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("/api/workspace/open-local-path", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "E:\\AIsoftware\\Octop开源工作台\\a b.docx" }),
    });
  });

  it("does not call the API for invalid input", async () => {
    await expect(requestHostOpenLocalPath("   ")).rejects.toThrow(
      "empty local path",
    );
    expect(request).not.toHaveBeenCalled();
  });
});
