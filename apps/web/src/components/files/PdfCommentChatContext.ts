import type { PdfNoteContextRecord, ScopedThreadRef } from "@t3tools/contracts";
import { createContext } from "react";

/** The chat a PDF viewer hands its notes to: they become chips in that thread's composer. */
export const PdfCommentChatContext = createContext<{
  threadRef: ScopedThreadRef;
  addNotes: (records: ReadonlyArray<PdfNoteContextRecord>) => void;
} | null>(null);
