import type { PDFDocumentProxy } from "pdfjs-dist";
import type { PdfComment } from "./pdfReview";

/** Light green, like the comment marks in the viewer; readers blend highlights over the text. */
const COMMENT_COLOR = [0.56, 0.87, 0.6];
const NOTE_ICON_SIZE = 18;

/**
 * Returns the PDF with its comments embedded as standard annotations: a highlight with the
 * comment as its text over a selection, or a note icon at the anchor of a comment without one.
 * pdf.js maps the page fractions to PDF space, so cropped and rotated pages come out right;
 * pdf-lib, loaded only here, writes the annotations.
 */
export async function embedPdfComments(
  pdf: PDFDocumentProxy,
  comments: readonly PdfComment[],
): Promise<Uint8Array> {
  const { PDFDocument, PDFHexString, PDFString, EncryptedPDFError } = await import("pdf-lib");
  let output;
  try {
    output = await PDFDocument.load(await pdf.getData(), { updateMetadata: false });
  } catch (cause) {
    if (cause instanceof EncryptedPDFError) {
      throw new Error("This PDF is encrypted, so comments cannot be embedded in it.", { cause });
    }
    throw cause;
  }
  const pages = output.getPages();
  for (const comment of comments) {
    const page = pages[comment.page - 1];
    if (!page) continue;
    const viewport = (await pdf.getPage(comment.page)).getViewport({ scale: 1 });
    const point = (fx: number, fy: number) =>
      viewport.convertToPdfPoint(fx * viewport.width, fy * viewport.height) as [number, number];
    const quads = (comment.rects ?? []).map((rect) => [
      ...point(rect.x, rect.y),
      ...point(rect.x + rect.width, rect.y),
      ...point(rect.x, rect.y + rect.height),
      ...point(rect.x + rect.width, rect.y + rect.height),
    ]);
    const corners = quads.length
      ? quads.flat()
      : (() => {
          const [x, y] = point(comment.anchor.x, comment.anchor.y);
          return [x, y - NOTE_ICON_SIZE, x + NOTE_ICON_SIZE, y];
        })();
    const xs = corners.filter((_, index) => index % 2 === 0);
    const ys = corners.filter((_, index) => index % 2 === 1);
    const annotation = output.context.obj({
      Type: "Annot",
      Subtype: quads.length ? "Highlight" : "Text",
      Rect: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
      Contents: PDFHexString.fromText(comment.comment),
      NM: PDFHexString.fromText(comment.id),
      M: PDFString.fromDate(new Date(comment.updated)),
      CreationDate: PDFString.fromDate(new Date(comment.created)),
      F: 4,
      C: COMMENT_COLOR,
      ...(quads.length ? { QuadPoints: quads.flat() } : { Name: "Comment" }),
    });
    page.node.addAnnot(output.context.register(annotation));
  }
  return output.save();
}

export function savePdf(bytes: Uint8Array, name: string) {
  const url = URL.createObjectURL(new Blob([bytes.slice()], { type: "application/pdf" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // Browsers may start downloading after the click's task; defer revocation.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
