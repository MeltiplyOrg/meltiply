import { describe, expect, it } from "vite-plus/test";
import {
  assetIdsOf,
  attachmentPhase,
  movedAttachment,
  restoredAttachmentRows,
  selectedAttachments,
  selectionPositions,
  toggledSelection,
  withReplacementAsset,
  withoutSelectedAsset,
} from "./attachment-state";
import { attachmentEntry, translate } from "./composer-test-fixtures";

const rows = [attachmentEntry("first"), attachmentEntry("second"), attachmentEntry(null)];

describe("attachment phase", () => {
  it("reports an upload failure ahead of the processing status", () => {
    const failed = attachmentEntry("first", { uploadStatus: "failed", assetStatus: "processing" });
    expect(attachmentPhase(failed, translate)).toEqual({
      failed: true,
      label: "Failed",
      message: "Upload failed. Retry or remove this attachment.",
      ready: false,
    });
  });

  it("is ready only once processing has finished", () => {
    const processing = attachmentEntry("first", { assetStatus: "processing" });
    expect(attachmentPhase(processing, translate).ready).toBe(false);
    expect(attachmentPhase(attachmentEntry("first"), translate).ready).toBe(true);
  });
});

describe("attachment order and Channel selections", () => {
  it("inherits every attachment until a Channel selects its own", () => {
    expect(selectedAttachments(rows, undefined)).toBe(rows);
    expect(assetIdsOf(selectedAttachments(rows, ["second", "missing"]))).toEqual(["second"]);
    expect(selectedAttachments(rows, [])).toEqual([]);
  });

  it("toggles a selection while keeping the Post's attachment order", () => {
    const removed = toggledSelection({}, rows, "channel", "first");
    expect(removed.channel).toEqual(["second"]);
    expect(toggledSelection(removed, rows, "channel", "first").channel).toEqual([
      "first",
      "second",
    ]);
  });

  it("puts a replacement where the replaced asset was selected", () => {
    const selections = { a: ["first", "second"], b: ["second"] };
    const positions = selectionPositions(selections, "first");
    expect(positions).toEqual([["a", 0]]);
    const detached = withoutSelectedAsset(selections, "first");
    expect(withReplacementAsset(detached, positions, "next")).toEqual({
      a: ["next", "second"],
      b: ["second"],
    });
    expect(withoutSelectedAsset(selections, "missing")).toBe(selections);
  });

  it("ignores a move past either end", () => {
    expect(movedAttachment(rows, 0, -1)).toBe(rows);
    expect(assetIdsOf(movedAttachment(rows, 0, 1))).toEqual(["second", "first"]);
  });

  it("restores saved rows without reviving removed assets or dropping local uploads", () => {
    const saved = ["first", "gone"].map((assetId) => ({
      assetId,
      assetType: "image" as const,
      mimeType: "image/png",
      name: assetId,
    }));
    const restored = restoredAttachmentRows([attachmentEntry(null)], saved, new Set(["gone"]));
    expect(restored.map((row) => row.key)).toEqual(["restored-first", "key-null"]);
  });
});
