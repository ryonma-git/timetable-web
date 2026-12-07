import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({
  requireDriveToken: vi.fn(), uploadToDrive: vi.fn(), findDriveFile: vi.fn(),
  downloadFromDrive: vi.fn(), backupToDrive: vi.fn(),
}));
vi.mock("@/lib/googleDrive", () => ({ ...api, DriveConflictError: class extends Error {} }));
vi.mock("@/lib/timetableFile", () => ({
  serializeTimetableFile: (value: unknown) => JSON.stringify(value),
  deserializeTimetableFile: (value: string) => ({ file: JSON.parse(value), warnings: [] }),
}));
import { GoogleDriveProvider, useGoogleDrive, type GoogleDriveContextValue } from "../GoogleDriveContext";
import type { TimetableFile } from "@/lib/timetableFile";

let context: GoogleDriveContextValue;
function Capture() { context = useGoogleDrive(); return null; }
const fixture = { meta: { title: "Synthetic", updatedAt: "2026-01-01T00:00:00Z" }, ops: [] } as unknown as TimetableFile;
beforeEach(() => {
  vi.stubGlobal("localStorage", { getItem: () => null });
  Object.values(api).forEach(fn => fn.mockReset());
  api.requireDriveToken.mockResolvedValue(undefined);
  renderToStaticMarkup(createElement(GoogleDriveProvider, null, createElement(Capture)));
});
afterEach(() => vi.unstubAllGlobals());

describe("Drive operations expose their actual outcome to the UI", () => {
  it("rejects when token recovery fails, instead of resolving as a successful save", async () => {
    api.requireDriveToken.mockRejectedValue(new Error("Synthetic authentication failure"));
    await expect(context.syncToDrive(fixture, [])).rejects.toThrow("authentication failure");
    expect(api.uploadToDrive).not.toHaveBeenCalled();
  });
  it("propagates upload failure to the save handler", async () => {
    api.uploadToDrive.mockRejectedValue(new Error("Synthetic upload failure"));
    await expect(context.syncToDrive(fixture, [])).rejects.toThrow("upload failure");
  });
  it("resolves save only after upload completed", async () => {
    api.uploadToDrive.mockResolvedValue("synthetic-file");
    await expect(context.syncToDrive(fixture, [{ synthetic: true }])).resolves.toBeUndefined();
    expect(JSON.parse(api.uploadToDrive.mock.calls[0][0]).ops).toEqual([{ synthetic: true }]);
  });
  it("distinguishes no stored file from network failure", async () => {
    api.findDriveFile.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("Synthetic network failure"));
    await expect(context.loadFromDrive()).resolves.toBeNull();
    await expect(context.loadFromDrive()).rejects.toThrow("network failure");
  });
  it("propagates backup failure rather than publishing a success result", async () => {
    api.backupToDrive.mockRejectedValue(new Error("Synthetic backup failure"));
    await expect(context.backupToMyDrive(fixture, [])).rejects.toThrow("backup failure");
  });
});
