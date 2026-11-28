import type { PdfReviewComment } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ProcessRunner from "../processRunner.ts";

const Comment = Schema.Struct({
  id: Schema.NullOr(Schema.String),
  page: Schema.Number,
  index: Schema.Number,
  type: Schema.String,
  author: Schema.NullOr(Schema.String),
  contents: Schema.NullOr(Schema.String),
  rect: Schema.Array(Schema.Number),
});
const Comments = Schema.Struct({
  comments: Schema.Array(
    Schema.Struct({ ...Comment.fields, replies: Schema.optionalKey(Schema.Array(Comment)) }),
  ),
});
const Report = Schema.Struct({
  ok: Schema.Boolean,
  steps: Schema.Array(
    Schema.Struct({
      status: Schema.String,
      result: Schema.optionalKey(Schema.Array(Schema.Unknown)),
    }),
  ),
});
const Text = Schema.Struct({ pages: Schema.Array(Schema.Struct({ text: Schema.String })) });
export class PdfCommentsError extends Schema.TaggedError<PdfCommentsError>()("PdfCommentsError", {
  message: Schema.String,
}) {}
export class PdfComments extends Context.Service<
  PdfComments,
  {
    readonly read: (
      pdf: string,
    ) => Effect.Effect<ReadonlyArray<PdfReviewComment>, PdfCommentsError>;
  }
>()("t3/workspace/PdfComments") {}

const isPdfCommentsError = Schema.is(PdfCommentsError);
const decodeReport = Schema.decodeUnknownEffect(Schema.fromJsonString(Report));
const decodeComments = Schema.decodeUnknownEffect(Comments);
const decodeText = Schema.decodeUnknownEffect(Text);
const encodeScript = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const env = yield* HostProcess.Environment;
  const read = Effect.fn("PdfComments.read")(function* (pdf: string) {
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pdf-comments-" });
        const script = path.join(dir, "inspect.json");
        const open = { tool: "doc_open", args: { path: pdf } };
        const run = Effect.fn("PdfComments.inspect")(function* (steps: ReadonlyArray<unknown>) {
          yield* fs.writeFileString(script, yield* encodeScript([open, ...steps]));
          const result = yield* runner.run({
            command: env.T3CODE_PDFCRAFT_CLI || "pdfcraft-cli",
            args: ["run", "--script", script, "--root", path.dirname(pdf), "--report"],
            cwd: path.dirname(pdf),
            timeout: "30 seconds",
            maxOutputBytes: 2 * 1024 * 1024,
          });
          const report = yield* decodeReport(result.stdout);
          if (!report.ok || report.steps.some((step) => step.status !== "ok"))
            return yield* new PdfCommentsError({ message: "PDFCraft inspection failed." });
          return report.steps;
        });
        const report = yield* run([{ tool: "comment_list", args: { doc: 1 } }]);
        const listed = yield* decodeComments(report[1]?.result?.[0]);
        const comments = listed.comments
          .flatMap((c) => [c, ...(c.replies ?? [])])
          .filter((c) => c.contents?.trim());
        if (comments.length > 200)
          return yield* new PdfCommentsError({
            message: "More than 200 comments; comment submission was skipped.",
          });
        if (comments.length === 0) return [];
        const texts = yield* run(
          comments.map((c) => ({
            tool: "text_extract",
            args: { doc: 1, pages: [c.page], rect: c.rect },
          })),
        );
        return yield* Effect.forEach(comments, (c, index) =>
          decodeText(texts[index + 1]?.result?.[0]).pipe(
            Effect.map((text) => ({
              id: c.id || `${c.page}:${c.type}:${c.rect.join(",")}:${c.index}`,
              page: c.page,
              index: c.index,
              type: c.type,
              author: c.author || "",
              comment: c.contents || "",
              text: text.pages
                .map((p) => p.text)
                .join("\n")
                .trim(),
            })),
          ),
        );
      }),
    ).pipe(
      Effect.mapError((cause) =>
        isPdfCommentsError(cause)
          ? cause
          : new PdfCommentsError({
              message:
                "PDFCraft comment extraction failed. Check T3CODE_PDFCRAFT_CLI on the server.",
            }),
      ),
    );
  });
  return PdfComments.of({ read });
});
export const layer = Layer.effect(PdfComments, make);
