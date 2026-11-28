import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import * as PdfCopies from "./PdfCopies.ts";

const testLayer = PdfCopies.layer.pipe(Layer.provideMerge(NodeServices.layer));
it.layer(testLayer)("PdfCopies", (it) => {
  it.effect("saves dated siblings without overwriting originals, earlier saves, or symlinks", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const copies = yield* PdfCopies.PdfCopies;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pdf-copy-" });
      yield* TestClock.setTime(Date.UTC(2026, 10, 16, 12));
      const original = path.join(dir, "main.pdf");
      yield* fs.writeFileString(original, "%PDF-original");
      const bytes = new TextEncoder().encode("%PDF-edited");
      const first = yield* copies.save(original, bytes);
      expect(first.path).toBe(path.join(dir, "main_2026-11-16.pdf"));
      yield* fs.symlink(original, path.join(dir, "main_2026-11-16_2.pdf"));
      const second = yield* copies.save(original, new TextEncoder().encode("%PDF-edited-again"));
      expect(second.path).toBe(path.join(dir, "main_2026-11-16_3.pdf"));
      expect(yield* fs.readFileString(original)).toBe("%PDF-original");
      expect(yield* fs.readFileString(first.path)).toBe("%PDF-edited");
      expect(yield* fs.readFileString(second.path)).toBe("%PDF-edited-again");
      const invalid = yield* copies
        .save(original, new TextEncoder().encode("not a PDF"))
        .pipe(Effect.flip);
      expect(invalid._tag).toBe("PdfCopyError");
      expect(yield* fs.readDirectory(dir)).toHaveLength(4);
    }),
  );
});
