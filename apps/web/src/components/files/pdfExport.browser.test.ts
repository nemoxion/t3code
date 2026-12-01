import { PDFDocument, StandardFonts } from "pdf-lib";
import { expect, it, vi } from "vite-plus/test";
import { openPdf } from "./pdfDocument";
import { embedPdfComments } from "./pdfExport";
import type { PdfComment } from "./pdfReview";

// The raw worker file instead of Vite's transformed copy, as in the viewer tests.
vi.mock(import("pdfjs-dist/build/pdf.worker.min.mjs?url"), async () => {
  const { default: source } = await import("pdfjs-dist/build/pdf.worker.min.mjs?raw");
  return {
    default: URL.createObjectURL(new Blob([source], { type: "text/javascript" })),
  };
});

it("embeds comments as highlight and note annotations placed on their page", async () => {
  const source = await PDFDocument.create();
  const font = await source.embedFont(StandardFonts.Helvetica);
  for (const text of ["First page", "Second page"]) {
    source.addPage([600, 800]).drawText(text, { x: 60, y: 700, size: 24, font });
  }
  const task = openPdf((await source.save()).buffer as ArrayBuffer);
  const pdf = await task.promise;
  const comment = (overrides: Partial<PdfComment>): PdfComment => ({
    id: "a",
    page: 1,
    quote: "First page",
    comment: "Check this",
    anchor: { x: 0.1, y: 0.1 },
    created: "2026-12-01T00:00:00.000Z",
    updated: "2026-12-01T00:00:00.000Z",
    ...overrides,
  });
  const bytes = await embedPdfComments(pdf, [
    comment({ rects: [{ x: 0.1, y: 0.1, width: 0.5, height: 0.05 }] }),
    comment({ id: "b", page: 2, comment: "Ünïcode note", anchor: { x: 0.5, y: 0.5 } }),
  ]);
  await task.destroy();

  const exportedTask = openPdf(bytes.buffer as ArrayBuffer);
  const exported = await exportedTask.promise;
  const [first] = await (await exported.getPage(1)).getAnnotations();
  expect(first).toMatchObject({ subtype: "Highlight", contentsObj: { str: "Check this" } });
  // Top-left page fractions become PDF points from the bottom-left: x 60–360, y 680–720.
  expect(first.rect.map(Math.round)).toEqual([60, 680, 360, 720]);
  const [second] = await (await exported.getPage(2)).getAnnotations();
  expect(second).toMatchObject({ subtype: "Text", contentsObj: { str: "Ünïcode note" } });
  await exportedTask.destroy();
});
