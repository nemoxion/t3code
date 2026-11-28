import { expect, it } from "vite-plus/test";
import { parseSynctexPageSize, parseSynctexResult } from "./synctex.ts";

it("reads the first SyncTeX source location, including spaces and colons in paths", () => {
  expect(
    parseSynctexResult(
      "SyncTeX result begin\nInput:/paper/response letter:2.tex\nLine:19\nColumn:-1\nSyncTeX result end\nSyncTeX result begin\nInput:other.tex\nLine:30\nSyncTeX result end",
    ),
  ).toEqual({ path: "/paper/response letter:2.tex", line: 19 });
  expect(parseSynctexResult("No matching location")).toBeNull();
  expect(
    parseSynctexResult("SyncTeX result begin\nInput:main.tex\nLine:0\nSyncTeX result end"),
  ).toBeNull();
});

it("accepts normal TeX pages and refuses unsupported rotated or cropped coordinates", () => {
  const info =
    "Page    1 size: 612 x 792 pts\nPage    1 rot: 0\nPage    1 CropBox: 0.00 0.00 612.00 792.00\n";
  expect(parseSynctexPageSize(info)).toEqual({ width: 612, height: 792 });
  expect(parseSynctexPageSize(info.replace("rot: 0", "rot: 90"))).toBeNull();
  expect(parseSynctexPageSize(info.replace("CropBox: 0.00", "CropBox: 10.00"))).toBeNull();
});
