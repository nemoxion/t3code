import { expect, it } from "vite-plus/test";
import {
  parsePdfNotesFile,
  pdfCommentFromNote,
  pdfNoteFromComment,
  pdfReviewMessage,
  removeDeliveredPdfNotes,
  serializePdfNotesFile,
  type PdfNote,
} from "./pdfReview";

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

it("names messages and queued comments apart, with the PDF and notes file", () => {
  const note: PdfNote = { id: "a", page: 1, fx: 0, fy: 0, text: "Q", comment: "Ask", sent: false };
  const saved = { ...note, id: "b", comment: "Keep" };
  const message = pdfReviewMessage("doc", [note], [saved], {
    pdf: "/lib/paper.pdf",
    notes: "/lib/paper.pdf.notes.json",
  });
  expect(message).toContain('"type": "message"');
  expect(message).toContain('"type": "comment"');
  expect(message).toContain('"notesFile": "/lib/paper.pdf.notes.json"');
});

it("round-trips the notes file, sorted by position, and merges a line's selection boxes", () => {
  const note: PdfNote = {
    id: "a",
    page: 2,
    fx: 0.5,
    fy: 0.4,
    text: "Claim",
    comment: "Check",
    sent: false,
    rects: [
      { x: 0.2, y: 0.3738, width: 0.58, height: 0.0154 },
      { x: 0.2, y: 0.3925, width: 0.58, height: 0.0138 },
      { x: 0.2, y: 0.391, width: 0.58, height: 0.0154 },
    ],
  };
  const comment = pdfCommentFromNote(note, "2026-12-01T00:00:00.000Z");
  expect(comment.rects).toHaveLength(2);
  expect(comment.quote).toBe("Claim");
  expect(comment.anchor).toEqual({ x: 0.5, y: 0.4 });
  const first = { ...comment, id: "z", page: 1 };
  const file = serializePdfNotesFile([comment, first]);
  expect(JSON.parse(file)).toMatchObject({ format: "pdf-notes", version: 1 });
  expect(parsePdfNotesFile(file).map((entry) => entry.id)).toEqual(["z", "a"]);
  expect(pdfNoteFromComment(comment)).toMatchObject({ id: "a", fx: 0.5, text: "Claim" });
  expect(parsePdfNotesFile(null)).toEqual([]);
  expect(() => parsePdfNotesFile('{"format":"other"}')).toThrow();
});
