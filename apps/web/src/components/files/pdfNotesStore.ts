import type { EnvironmentId } from "@t3tools/contracts";
import {
  executeAtomQuery,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { projectEnvironment } from "~/state/projects";
import { pdfNotesFileName, type PdfNotesStore } from "./pdfReview";

function failureMessage(result: Parameters<typeof squashAtomCommandFailure>[0], fallback: string) {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error ? error.message : fallback;
}

/** The notes file beside a PDF on an environment's host, as `<name>.pdf.notes.json`. */
export function projectPdfNotesStore(environmentId: EnvironmentId, pdfPath: string): PdfNotesStore {
  const cut = Math.max(pdfPath.lastIndexOf("/"), pdfPath.lastIndexOf("\\"));
  const cwd = cut > 0 ? pdfPath.slice(0, cut) : pdfPath.slice(0, cut + 1);
  const relativePath = pdfNotesFileName(pdfPath.slice(cut + 1));
  const notesPath = `${pdfPath.slice(0, cut + 1)}${relativePath}`;
  return {
    key: `${environmentId}\u0000${notesPath}`,
    pdfPath,
    notesPath,
    read: async () => {
      const result = await executeAtomQuery(
        appAtomRegistry,
        projectEnvironment.readFile({
          environmentId,
          input: { cwd, relativePath, allowMissing: true },
        }),
        { label: "Read PDF comments", reportFailure: false, refresh: true },
      );
      if (result._tag === "Failure") {
        throw new Error(failureMessage(result, "Unable to read the PDF's comments."));
      }
      if (result.value.exists === false) return null;
      if (result.value.truncated) throw new Error("The PDF's notes file is too large to read.");
      return result.value.contents;
    },
    write: async (contents) => {
      const result = await runAtomCommand(
        appAtomRegistry,
        projectEnvironment.writeFile,
        { environmentId, input: { cwd, relativePath, contents } },
        { label: "Save PDF comments", reportFailure: false },
      );
      if (result._tag === "Failure") {
        throw new Error(failureMessage(result, "Unable to save the PDF's comments."));
      }
    },
    remove: async () => {
      const result = await runAtomCommand(
        appAtomRegistry,
        projectEnvironment.deleteFile,
        { environmentId, input: { cwd, relativePath } },
        { label: "Delete PDF notes file", reportFailure: false },
      );
      if (result._tag === "Failure") {
        throw new Error(failureMessage(result, "Unable to delete the PDF's notes file."));
      }
    },
  };
}
