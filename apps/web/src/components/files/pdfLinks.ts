import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";

/** A link on a page: a box in page fractions from the top-left, and where it leads. */
export type PdfLink = {
  readonly id: string;
  readonly rect: { x: number; y: number; width: number; height: number };
  /** A web or mail address; pdf.js only passes on safe schemes (http, https, ftp, mailto, tel). */
  readonly url?: string;
  /** A place in this document: a named destination or an explicit one. */
  readonly dest?: string | readonly unknown[];
  /** A named action, such as NextPage or GoBack. */
  readonly action?: string;
};

/** A place in the document: a 0-based page and, when the destination gives one, a fraction from its top. */
export type PdfTarget = { page: number; y: number | null };

interface PdfLinkData {
  readonly id: string;
  readonly subtype?: string;
  readonly rect?: readonly number[];
  readonly url?: string;
  readonly dest?: string | readonly unknown[];
  readonly action?: string;
}

/** The page's link annotations that lead somewhere this viewer can follow. */
export async function readPdfLinks(page: PDFPageProxy): Promise<PdfLink[]> {
  const annotations = (await page.getAnnotations({ intent: "display" })) as PdfLinkData[];
  const viewport = page.getViewport({ scale: 1 });
  return annotations.flatMap((annotation) => {
    if (annotation.subtype !== "Link" || annotation.rect?.length !== 4) return [];
    if (!annotation.url && !annotation.dest && !annotation.action) return [];
    const [r1, r2, r3, r4] = annotation.rect as [number, number, number, number];
    const [x1, y1] = viewport.convertToViewportPoint(r1, r2) as [number, number];
    const [x2, y2] = viewport.convertToViewportPoint(r3, r4) as [number, number];
    const left = Math.min(x1, x2);
    const top = Math.min(y1, y2);
    return [
      {
        id: annotation.id,
        rect: {
          x: left / viewport.width,
          y: top / viewport.height,
          width: Math.abs(x2 - x1) / viewport.width,
          height: Math.abs(y2 - y1) / viewport.height,
        },
        ...(annotation.url ? { url: annotation.url } : {}),
        ...(annotation.dest ? { dest: annotation.dest } : {}),
        ...(annotation.action ? { action: annotation.action } : {}),
      },
    ];
  });
}

const isRef = (value: unknown): value is { num: number; gen: number } =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { num?: unknown }).num === "number" &&
  typeof (value as { gen?: unknown }).gen === "number";

/**
 * Where a destination leads: its page and, for the kinds that name a vertical position (XYZ,
 * FitH, FitBH, FitR), how far down that page. Unknown or broken destinations resolve to null.
 */
export async function resolvePdfDestination(
  pdf: PDFDocumentProxy,
  dest: string | readonly unknown[],
): Promise<PdfTarget | null> {
  const explicit = typeof dest === "string" ? await pdf.getDestination(dest) : dest;
  if (!Array.isArray(explicit) || explicit.length < 2) return null;
  const [ref, kind, ...args] = explicit as [unknown, { name?: string } | null, ...unknown[]];
  let page: number;
  if (isRef(ref)) page = await pdf.getPageIndex(ref);
  else if (Number.isInteger(ref)) page = ref as number;
  else return null;
  if (page < 0 || page >= pdf.numPages) return null;
  const name = kind?.name;
  const top =
    name === "XYZ"
      ? args[1]
      : name === "FitH" || name === "FitBH"
        ? args[0]
        : name === "FitR"
          ? args[3]
          : null;
  if (typeof top !== "number") return { page, y: null };
  const left = name === "XYZ" || name === "FitR" ? args[0] : 0;
  const viewport = (await pdf.getPage(page + 1)).getViewport({ scale: 1 });
  const [, y] = viewport.convertToViewportPoint(typeof left === "number" ? left : 0, top) as [
    number,
    number,
  ];
  return { page, y: Math.min(1, Math.max(0, y / viewport.height)) };
}
