import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ProcessRunner from "./processRunner.ts";

export class SynctexError extends Schema.TaggedError<SynctexError>()("SynctexError", {
  message: Schema.String,
}) {}

export function parseSynctexResult(output: string) {
  const block = output.split("SyncTeX result begin")[1]?.split("SyncTeX result end")[0];
  const path = block?.match(/^Input:(.+)$/m)?.[1]?.trim();
  const line = Number(block?.match(/^Line:(\d+)$/m)?.[1]);
  return path && Number.isSafeInteger(line) && line > 0 ? { path, line } : null;
}

export function parseSynctexPageSize(output: string) {
  const size = output.match(/^Page\s+\d+\s+size:\s+([\d.]+)\s+x\s+([\d.]+)/m);
  const rotation = output.match(/^Page\s+\d+\s+rot:\s+(-?\d+)/m);
  const crop = output.match(/^Page\s+\d+\s+CropBox:\s+(-?[\d.]+)\s+(-?[\d.]+)/m);
  if (
    !size ||
    !rotation ||
    Number(rotation[1]) !== 0 ||
    !crop ||
    Number(crop[1]) !== 0 ||
    Number(crop[2]) !== 0
  )
    return null;
  const width = Number(size[1]);
  const height = Number(size[2]);
  return width > 0 && height > 0 ? { width, height } : null;
}

export const inverseSearch = Effect.fn("Synctex.inverseSearch")(function* (input: {
  pdf: string;
  page: number;
  fx: number;
  fy: number;
}) {
  const runner = yield* ProcessRunner.ProcessRunner;
  const path = yield* Path.Path;
  const environment = yield* HostProcess.Environment;
  const run = (command: string, args: readonly string[]) =>
    runner
      .run({
        command,
        args,
        cwd: path.dirname(input.pdf),
        timeout: "5 seconds",
        maxOutputBytes: 64 * 1024,
        // An inherited editor command would turn an inverse lookup into an external program launch.
        env: { ...environment, LC_ALL: "C", SYNCTEX_EDITOR: "" },
      })
      .pipe(
        Effect.mapError(
          () =>
            new SynctexError({
              message: `Could not run ${command}. Check that it is installed on the server.`,
            }),
        ),
      );
  const info = yield* run("pdfinfo", [
    "-f",
    String(input.page),
    "-l",
    String(input.page),
    "-box",
    input.pdf,
  ]);
  const size = info.code === 0 ? parseSynctexPageSize(info.stdout) : null;
  if (!size)
    return yield* new SynctexError({
      message: "This prototype supports unrotated PDF pages with a zero-origin crop box.",
    });
  const output = yield* run("synctex", [
    "edit",
    "-o",
    `${input.page}:${(input.fx * size.width).toFixed(3)}:${(input.fy * size.height).toFixed(3)}:${input.pdf}`,
  ]);
  const result = output.code === 0 ? parseSynctexResult(output.stdout) : null;
  if (!result)
    return yield* new SynctexError({
      message:
        "No SyncTeX match. Compile this PDF with -synctex=1 and keep its .synctex.gz beside it.",
    });
  return { path: path.resolve(path.dirname(input.pdf), result.path), line: result.line };
});
