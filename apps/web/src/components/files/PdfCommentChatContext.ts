import type { ScopedThreadRef } from "@t3tools/contracts";
import { createContext } from "react";

export const PdfCommentChatContext = createContext<{
  threadRef: ScopedThreadRef;
  send: (text: string) => Promise<void>;
} | null>(null);
