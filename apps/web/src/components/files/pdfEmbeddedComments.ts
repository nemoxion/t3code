import { PDFDateString, type PDFDocumentProxy } from "pdfjs-dist";
import { mergePdfRects, type PdfComment } from "./pdfReview";

/** Comments other PDF readers embed: markup over text, and notes placed on the page. */
const MARKUP = new Set(["Highlight", "Underline", "StrikeOut", "Squiggly"]);
const NOTES = new Set(["Text", "FreeText"]);
const SAME_PLACE = 0.01;

interface PdfAnnotationData {
  readonly id: string;
  readonly subtype?: string;
  readonly rect?: readonly number[];
  readonly quadPoints?: ArrayLike<number> | null;
  readonly contentsObj?: { readonly str?: string };
  readonly titleObj?: { readonly str?: string };
  readonly creationDate?: string | null;
  readonly modificationDate?: string | null;
}

interface PdfTextItem {
  readonly str?: string;
  readonly transform?: readonly number[];
  readonly width?: number;
  readonly height?: number;
}

const isoDate = (value: string | null | undefined) =>
  (value ? PDFDateString.toDateObject(value) : null)?.toISOString();

/**
 * The comments embedded in the PDF with text, as comments of the notes file would record them:
 * page fractions from the top-left, the quoted text under a markup, and the author when known.
 * Highlights without a comment are left out; the page shows them anyway.
 */
export async function readEmbeddedPdfComments(
  pdf: PDFDocumentProxy,
  signal?: AbortSignal,
): Promise<PdfComment[]> {
  const comments: PdfComment[] = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    signal?.throwIfAborted();
    const page = await pdf.getPage(number);
    const annotations = (await page.getAnnotations({ intent: "display" })) as PdfAnnotationData[];
    const found = annotations.filter(
      (annotation) =>
        (MARKUP.has(annotation.subtype ?? "") || NOTES.has(annotation.subtype ?? "")) &&
        annotation.contentsObj?.str?.trim(),
    );
    if (!found.length) continue;
    const viewport = page.getViewport({ scale: 1 });
    const fraction = (x: number, y: number) => {
      const [left, top] = viewport.convertToViewportPoint(x, y) as [number, number];
      return [left / viewport.width, top / viewport.height] as const;
    };
    const box = (points: readonly (readonly [number, number])[]) => {
      const xs = points.map(([x]) => x);
      const ys = points.map(([, y]) => y);
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
    };
    let words: { x: number; y: number; text: string }[] | null = null;
    const textUnder = async (
      rects: readonly { x: number; y: number; width: number; height: number }[],
    ) => {
      words ??= ((await page.getTextContent()).items as PdfTextItem[]).flatMap((item) => {
        if (!item.str?.trim() || !item.transform) return [];
        const [, , , , x, y] = item.transform as [number, number, number, number, number, number];
        const [left, top] = fraction(x + (item.width ?? 0) / 2, y + (item.height ?? 0) / 2);
        return [{ x: left, y: top, text: item.str }];
      });
      return words
        .filter((word) =>
          rects.some(
            (rect) =>
              word.x >= rect.x - SAME_PLACE &&
              word.x <= rect.x + rect.width + SAME_PLACE &&
              word.y >= rect.y - SAME_PLACE &&
              word.y <= rect.y + rect.height + SAME_PLACE,
          ),
        )
        .map((word) => word.text)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
    };
    for (const annotation of found) {
      const quads = annotation.quadPoints ? Array.from(annotation.quadPoints) : [];
      const rects = mergePdfRects(
        Array.from({ length: Math.floor(quads.length / 8) }, (_, index) => {
          const quad = quads.slice(index * 8, index * 8 + 8);
          return box([0, 2, 4, 6].map((offset) => fraction(quad[offset]!, quad[offset + 1]!)));
        }),
      );
      const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = annotation.rect ?? [];
      const outline = box([fraction(x1, y1), fraction(x2, y2)]);
      const anchor = rects[0] ?? outline;
      const updated =
        isoDate(annotation.modificationDate) ??
        isoDate(annotation.creationDate) ??
        new Date(0).toISOString();
      const author = annotation.titleObj?.str?.trim();
      comments.push({
        id: `pdf-annotation:${number}:${annotation.id}`,
        page: number,
        quote: rects.length ? await textUnder(rects) : "",
        comment: annotation.contentsObj!.str!.trim(),
        anchor: { x: anchor.x, y: anchor.y },
        ...(rects.length ? { rects } : {}),
        ...(author ? { author } : {}),
        created: isoDate(annotation.creationDate) ?? updated,
        updated,
      });
    }
  }
  return comments;
}

function outline(comment: PdfComment) {
  const rects = comment.rects ?? [];
  if (!rects.length) return { x: comment.anchor.x, y: comment.anchor.y, right: 0, bottom: 0 };
  return {
    x: Math.min(...rects.map((rect) => rect.x)),
    y: Math.min(...rects.map((rect) => rect.y)),
    right: Math.max(...rects.map((rect) => rect.x + rect.width)),
    bottom: Math.max(...rects.map((rect) => rect.y + rect.height)),
  };
}

/**
 * Whether two comments are the same one: the same text at the same place on the same page. An
 * export embeds comments, and an import reads them back, without a shared id (pdf.js does not
 * expose an annotation's name), so this keeps round trips from duplicating them.
 */
export function isSamePdfComment(a: PdfComment, b: PdfComment) {
  if (a.page !== b.page || a.comment.trim() !== b.comment.trim()) return false;
  if (!!a.rects?.length !== !!b.rects?.length) return false;
  const first = outline(a);
  const second = outline(b);
  return (
    Math.abs(first.x - second.x) <= SAME_PLACE &&
    Math.abs(first.y - second.y) <= SAME_PLACE &&
    Math.abs(first.right - second.right) <= SAME_PLACE &&
    Math.abs(first.bottom - second.bottom) <= SAME_PLACE
  );
}
