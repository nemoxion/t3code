import { expect, it } from "vite-plus/test";
import { removeDeliveredPdfNotes, pdfReviewMessage, type PdfNote } from "./pdfReview";

it("removes only the delivered version and preserves notes added while sending", () => {
  const note: PdfNote = {
    id: "a",
    page: 2,
    fx: 0.2,
    fy: 0.4,
    text: "Claim",
    comment: "Explain",
    sent: false,
  };
  const added = { ...note, id: "b" };
  expect(removeDeliveredPdfNotes([note, added], [note])).toEqual([added]);
  const edited = { ...note, comment: "Revised" };
  expect(removeDeliveredPdfNotes([edited], [note])).toEqual([edited]);
  expect(removeDeliveredPdfNotes([], [note])).toEqual([]);
  const message = pdfReviewMessage("/work/paper.pdf", [note]);
  expect(message).toContain("/work/paper.pdf");
  expect(message).toContain('"page": 2');
  expect(message).toContain('"text": "Claim"');
  expect(message).not.toContain('"sent"');
});
