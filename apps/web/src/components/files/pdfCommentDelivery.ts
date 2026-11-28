import { PdfReviewComment, type PdfReviewSaveResult } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { getLocalStorageItem, setLocalStorageItem } from "~/hooks/useLocalStorage";

const Baseline = Schema.Array(PdfReviewComment);
export function changedPdfComments(
  previous: readonly PdfReviewComment[],
  current: readonly PdfReviewComment[],
) {
  const fingerprint = (c: PdfReviewComment) =>
    JSON.stringify([c.page, c.type, c.author, c.comment, c.text]);
  const old = new Map(previous.map((c) => [c.id, fingerprint(c)]));
  return current.filter((c) => old.get(c.id) !== fingerprint(c));
}

export async function deliverPdfComments(input: {
  key: string;
  result: typeof PdfReviewSaveResult.Type;
  send: (text: string) => Promise<void>;
}) {
  const { result } = input;
  if (result.commentsError) throw new Error(result.commentsError);
  if (!result.comments || !result.originalPath)
    throw new Error("The server did not return PDF comments.");
  const key = `t3code:pdf-comment-baseline:v1:${input.key}:${result.originalPath}`;
  const previous = getLocalStorageItem(key, Baseline);
  if (previous === null) {
    setLocalStorageItem(key, result.comments, Baseline);
    return "baseline" as const;
  }
  const changed = changedPdfComments(previous, result.comments);
  if (changed.length > 0) {
    await input.send(
      [
        "Please address these new or edited PDF review comments.",
        `Original compiled PDF: ${JSON.stringify(result.originalPath)}`,
        `Saved review snapshot: ${JSON.stringify(result.path)}`,
        "Use PDFCraft comment_list to inspect the annotation IDs in the saved snapshot and text_extract for surrounding context. Marked-area text below was extracted from each annotation's bounding rectangle. Use SyncTeX against the original compiled PDF to locate the LaTeX source where available.",
        "Review comments (PDF page numbers are 1-based):",
        JSON.stringify(changed, null, 2),
      ].join("\n\n"),
    );
  }
  setLocalStorageItem(key, result.comments, Baseline);
  return changed.length;
}
