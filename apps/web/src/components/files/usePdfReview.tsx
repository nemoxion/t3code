import * as Schema from "effect/Schema";
import { randomUUID } from "~/lib/utils";
import { use, useRef, useState } from "react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { ArrowUpIcon } from "lucide-react";
import { ComposerSurface } from "~/components/chat/ComposerSurface";
import { Textarea } from "~/components/ui/textarea";
import {
  SpeechTextField,
  TextFieldSpeechControls,
  type TextFieldSpeech,
} from "~/speech/useTextFieldSpeech";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { PdfCommentChatContext } from "./PdfCommentChatContext";
import { PdfNotes, removeDeliveredPdfNotes, pdfReviewMessage, type PdfAnchor } from "./pdfReview";

export function usePdfReview(documentId: string, threadRef?: ScopedThreadRef) {
  const chat = use(PdfCommentChatContext);
  const [notes, setNotes] = useLocalStorage(
    `t3code:pdfjs-notes:v1:${JSON.stringify([threadRef?.environmentId, threadRef?.threadId, documentId])}`,
    [],
    PdfNotes,
  );
  const [open, setOpen] = useLocalStorage("t3code:pdfjs-comment-panel:v1", false, Schema.Boolean);
  const [anchor, setAnchor] = useState<PdfAnchor | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftActive, setDraftActive] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const canSend =
    chat &&
    threadRef &&
    chat.threadRef.environmentId === threadRef.environmentId &&
    chat.threadRef.threadId === threadRef.threadId;
  const editing = notes.find((note) => note.id === editingId);
  const pending = notes.filter((note) => !note.sent);
  const send = async (text?: string) => {
    const outgoing =
      text === undefined
        ? pending
        : pending.flatMap((note) =>
            note.id !== editingId ? [note] : text.trim() ? [{ ...note, comment: text }] : [],
          );
    if (!canSend || busy.current || !outgoing.length) return;
    busy.current = true;
    setSending(true);
    setError(null);
    try {
      await chat.send(pdfReviewMessage(documentId, outgoing));
      setNotes((current) => removeDeliveredPdfNotes(current, outgoing));
      setDraftActive(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
    busy.current = false;
    setSending(false);
  };
  const updateComment = (comment: string) => {
    if (!anchor) return;
    const id = editingId ?? randomUUID();
    setEditingId(id);
    setNotes((current) => {
      const remaining = current.filter((note) => note.id !== id);
      return comment.trim() ? [...remaining, { ...anchor, id, comment, sent: false }] : remaining;
    });
  };
  const renderPanel = (speech?: TextFieldSpeech) => (
    <section
      aria-label="PDF comments"
      data-pdf-comment-panel
      className="max-h-[40%] shrink-0 overflow-auto border-b border-border p-3 text-xs"
    >
      <ComposerSurface.Shell>
        <ComposerSurface.Host className="flex flex-wrap items-center gap-1.5 pr-2">
          <Textarea
            unstyled
            rows={1}
            className="min-w-0 flex-1"
            aria-label="PDF comment"
            ref={input}
            onFocus={() => setDraftActive(true)}
            onClick={() => setDraftActive(true)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              if (speech) speech.submitAfterDictation((text) => void send(text));
              else void send();
            }}
            placeholder="Message the agent about this selection…"
            disabled={!anchor}
            value={editing?.comment ?? ""}
            maxLength={8000}
            readOnly={speech?.freezesEditor}
            onChange={(event) => updateComment(event.target.value)}
          />
          <>
            {speech ? <TextFieldSpeechControls speech={speech} /> : null}
            {pending.length ? (
              <span
                aria-label={`${pending.length} pending comment(s)`}
                className="rounded-full bg-muted px-1.5 text-2xs leading-5 text-muted-foreground tabular-nums"
              >
                {pending.length}
              </span>
            ) : null}
            <button
              type="button"
              className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-message-action text-message-action-foreground shadow-xs shadow-message-action/24 outline-none transition-[scale] hover:bg-message-action-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:bg-foreground/12 disabled:text-muted-foreground disabled:shadow-none"
              aria-label={`Send ${pending.length} comment(s) to agent`}
              disabled={
                !canSend ||
                (!pending.length && !speech?.blocksSubmission) ||
                sending ||
                speech?.preparing
              }
              onClick={() =>
                speech ? speech.submitAfterDictation((text) => void send(text)) : void send()
              }
            >
              <ArrowUpIcon className="size-4" />
            </button>
          </>
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
      {!canSend ? <p>Open this PDF in a thread to send comments to its agent.</p> : null}
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
  return {
    open,
    toggle: () => setOpen((value) => !value),
    notes,
    activeNoteId: open ? editingId : null,
    draftAnchor: open && draftActive && !editing ? anchor : null,
    select: (value: PdfAnchor) => {
      setAnchor(value);
      setDraftActive(false);
      setEditingId(null);
    },
    edit: (note: (typeof notes)[number]) => {
      setAnchor(note);
      setEditingId(note.id);
      setOpen(true);
      input.current?.focus({ preventScroll: true });
    },
    remove: (id: string) => {
      setNotes((current) => current.filter((note) => note.id !== id));
      if (editingId === id) {
        setEditingId(null);
        setDraftActive(false);
      }
    },
    panel: open ? (
      threadRef ? (
        <SpeechTextField
          environmentId={threadRef.environmentId}
          ownerKey={JSON.stringify(["pdf-comment", threadRef.threadId, documentId])}
          text={editing?.comment ?? ""}
          textareaRef={input}
          onTextChange={updateComment}
          disabled={!anchor}
        >
          {renderPanel}
        </SpeechTextField>
      ) : (
        renderPanel()
      )
    ) : null,
  };
}
