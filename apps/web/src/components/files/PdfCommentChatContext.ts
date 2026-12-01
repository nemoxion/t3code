import type { PdfNoteContextRecord, ScopedThreadRef } from "@t3tools/contracts";
import { createContext } from "react";

/**
 * The chat a PDF viewer hands its notes to, as chips: added to the thread's prompt, or sent as a
 * message at once (only in a started thread, so `sendNotes` may be missing).
 */
export const PdfCommentChatContext = createContext<{
  threadRef: ScopedThreadRef;
  addNotes: (records: ReadonlyArray<PdfNoteContextRecord>) => void;
  sendNotes?: ((records: ReadonlyArray<PdfNoteContextRecord>) => Promise<void>) | undefined;
} | null>(null);
