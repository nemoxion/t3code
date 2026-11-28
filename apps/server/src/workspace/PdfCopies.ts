import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

export const MAX_PDF_BYTES = 50 * 1024 * 1024;

export class PdfCopyError extends Schema.TaggedError<PdfCopyError>()("PdfCopyError", {
  message: Schema.String,
}) {}

export class PdfCopies extends Context.Service<
  PdfCopies,
  {
    readonly save: (
      original: string,
      bytes: Uint8Array,
    ) => Effect.Effect<{ path: string }, PdfCopyError>;
  }
>()("t3/workspace/PdfCopies") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const save = Effect.fn("PdfCopies.save")(function* (original: string, bytes: Uint8Array) {
    if (
      !original.toLowerCase().endsWith(".pdf") ||
      bytes.length > MAX_PDF_BYTES ||
      new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-"
    ) {
      return yield* new PdfCopyError({ message: "A PDF of at most 50 MiB is required." });
    }
    const date = DateTime.formatIsoDateUtc(yield* DateTime.now);
    const basename = path.basename(original).slice(0, -4);
    for (let index = 1; index <= 1000; index++) {
      const target = path.join(
        path.dirname(original),
        `${basename}_${date}${index === 1 ? "" : `_${index}`}.pdf`,
      );
      const written = yield* fs.writeFile(target, bytes, { flag: "wx" }).pipe(
        Effect.as(true),
        Effect.catch((cause) =>
          cause.reason._tag === "AlreadyExists"
            ? Effect.succeed(false)
            : Effect.fail(
                new PdfCopyError({ message: `Could not save PDF copy: ${cause.message}` }),
              ),
        ),
      );
      if (written) return { path: target };
    }
    return yield* new PdfCopyError({ message: "Too many PDF copies for today." });
  });
  return PdfCopies.of({ save });
});

export const layer = Layer.effect(PdfCopies, make);
