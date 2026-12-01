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

/**
 * The chat message for notes sent to the agent: pending messages, and saved comments sent along
 * (which stay in the PDF's notes file).
 */
export function pdfReviewMessage(
  document: string,
  messages: readonly PdfNote[],
  comments: readonly PdfNote[] = [],
  files?: { readonly pdf: string; readonly notes: string },
) {
  const item =
    (type: "message" | "comment") =>
    ({ sent: _, ...note }: PdfNote) => ({ type, ...note });
  return [
    "PDF review comments",
    JSON.stringify(
      {
        document,
        ...(files ? { path: files.pdf, notesFile: files.notes } : {}),
        pageNumbering: "1-based",
        comments: [...messages.map(item("message")), ...comments.map(item("comment"))],
      },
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

const PdfRect = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
});
type PdfRect = typeof PdfRect.Type;

/**
 * A comment kept with the PDF, in `<file>.pdf.notes.json` beside it, so every thread and other
 * tools (such as a literature library) see the same comments. Pages are 1-based; positions are
 * fractions of the page from its top-left corner.
 */
export const PdfComment = Schema.Struct({
  id: Schema.String,
  page: Schema.Number,
  quote: Schema.String,
  comment: Schema.String,
  anchor: Schema.Struct({ x: Schema.Number, y: Schema.Number }),
  rects: Schema.optional(Schema.Array(PdfRect)),
  /** Who wrote it, kept for comments imported from the PDF. */
  author: Schema.optional(Schema.String),
  created: Schema.String,
  updated: Schema.String,
});
export type PdfComment = typeof PdfComment.Type;

const PdfNotesFile = Schema.Struct({
  format: Schema.Literal("pdf-notes"),
  version: Schema.Literal(1),
  notes: Schema.Array(PdfComment),
});
const decodeNotesFile = Schema.decodeUnknownSync(Schema.fromJsonString(PdfNotesFile));

/** Reads and writes a PDF's notes file; `read` gives null while the file does not exist. */
export interface PdfNotesStore {
  readonly key: string;
  /** Absolute paths of the PDF and its notes file, named in messages to the agent. */
  readonly pdfPath: string;
  readonly notesPath: string;
  readonly read: () => Promise<string | null>;
  readonly write: (contents: string) => Promise<void>;
  /** Deletes the notes file once its last comment is gone; a missing file is fine. */
  readonly remove: () => Promise<void>;
}

export function pdfNotesFileName(pdfName: string) {
  return `${pdfName}.notes.json`;
}

export function parsePdfNotesFile(contents: string | null): readonly PdfComment[] {
  return contents === null || !contents.trim() ? [] : decodeNotesFile(contents).notes;
}

export function serializePdfNotesFile(comments: readonly PdfComment[]) {
  const notes = [...comments].sort(
    (a, b) => a.page - b.page || a.anchor.y - b.anchor.y || a.anchor.x - b.anchor.x,
  );
  return `${JSON.stringify({ format: "pdf-notes", version: 1, notes }, null, 2)}\n`;
}

/** Merges the overlapping boxes a text selection reports for each line into one box per line. */
export function mergePdfRects(rects: readonly PdfRect[]): PdfRect[] {
  const merged: { x: number; y: number; width: number; height: number }[] = [];
  const sorted = [...rects].sort((a, b) => a.y - b.y || a.x - b.x);
  for (const rect of sorted) {
    const line = merged.find((box) => {
      const overlap = Math.min(box.y + box.height, rect.y + rect.height) - Math.max(box.y, rect.y);
      const gap = Math.max(box.x, rect.x) - Math.min(box.x + box.width, rect.x + rect.width);
      return overlap >= Math.min(box.height, rect.height) / 2 && gap <= 0.01;
    });
    if (!line) {
      merged.push({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
      continue;
    }
    const right = Math.max(line.x + line.width, rect.x + rect.width);
    const bottom = Math.max(line.y + line.height, rect.y + rect.height);
    line.x = Math.min(line.x, rect.x);
    line.y = Math.min(line.y, rect.y);
    line.width = right - line.x;
    line.height = bottom - line.y;
  }
  return merged;
}

export function pdfCommentFromNote(note: PdfNote, now = new Date().toISOString()): PdfComment {
  return {
    id: note.id,
    page: note.page,
    quote: note.text,
    comment: note.comment,
    anchor: { x: note.fx, y: note.fy },
    ...(note.rects?.length ? { rects: mergePdfRects(note.rects) } : {}),
    created: now,
    updated: now,
  };
}

/** The mark and panel shape of a comment, so both kinds share one editor. */
export function pdfNoteFromComment(comment: PdfComment): PdfNote {
  return {
    id: comment.id,
    page: comment.page,
    fx: comment.anchor.x,
    fy: comment.anchor.y,
    text: comment.quote,
    comment: comment.comment,
    sent: false,
    ...(comment.rects ? { rects: comment.rects } : {}),
  };
}
