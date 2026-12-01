import * as Schema from "effect/Schema";

export const PdfNote = Schema.Struct({
  id: Schema.String,
  page: Schema.Number,
  fx: Schema.Number,
  fy: Schema.Number,
  text: Schema.String,
  comment: Schema.String,
  sent: Schema.Boolean,
  rects: Schema.optional(
    Schema.Array(
      Schema.Struct({
        x: Schema.Number,
        y: Schema.Number,
        width: Schema.Number,
        height: Schema.Number,
      }),
    ),
  ),
});
export const PdfNotes = Schema.Array(PdfNote);
export type PdfNote = typeof PdfNote.Type;
export type PdfAnchor = Pick<PdfNote, "page" | "fx" | "fy" | "text" | "rects">;

export function pdfReviewMessage(document: string, notes: readonly PdfNote[]) {
  return [
    "PDF review comments",
    JSON.stringify(
      { document, pageNumbering: "1-based", comments: notes.map(({ sent: _, ...note }) => note) },
      null,
      2,
    ),
  ].join("\n\n");
}

export function removeDeliveredPdfNotes(
  current: readonly PdfNote[],
  delivered: readonly PdfNote[],
) {
  const sent = new Map(delivered.map((note) => [note.id, note.comment]));
  return current.filter((note) => sent.get(note.id) !== note.comment);
}
