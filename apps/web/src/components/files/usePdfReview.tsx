import * as Schema from "effect/Schema";
import { cn, randomUUID } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { type ReactNode, type RefObject, use, useEffect, useRef, useState } from "react";
import { isCommandPaletteOpen } from "~/commandPaletteBus";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { BotIcon, StickyNoteIcon } from "lucide-react";
import { ComposerSurface } from "~/components/chat/ComposerSurface";
import { Textarea } from "~/components/ui/textarea";
import {
  SpeechTextField,
  TextFieldSpeechControls,
  type TextFieldSpeech,
} from "~/speech/useTextFieldSpeech";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useStableCallback } from "~/hooks/useStableCallback";
import { PdfCommentChatContext } from "./PdfCommentChatContext";
import {
  PdfNotes,
  pdfCommentFromNote,
  pdfNoteFromComment,
  removeDeliveredPdfNotes,
  type PdfAnchor,
  type PdfComment,
  type PdfNote,
  type PdfNotesStore,
} from "./pdfReview";
import { usePdfComments } from "./usePdfComments";
import { pdfNoteContextRecord } from "~/lib/composerContextRecords";
import { isSamePdfComment } from "./pdfEmbeddedComments";

/** A message for the agent, a saved comment, or a comment embedded in the PDF not yet imported. */
export type PdfNoteKind = "message" | "comment" | "embedded";

/** A highlighted note on the page: a pending message for the agent, or a saved comment. */
export interface PdfNoteMark {
  readonly kind: PdfNoteKind;
  readonly note: PdfNote;
  /** Who wrote it, for embedded and imported comments. */
  readonly author?: string | undefined;
}

/**
 * While dictating, Enter ends the recording and sends the note to the chat, as in the composer,
 * wherever the focus is in the panel (the text field handles its own Enter).
 */
function DictationEnter(props: {
  speech: TextFieldSpeech;
  panel: RefObject<HTMLElement | null>;
  onSend: (text: string) => void;
}) {
  const latest = useRef(props);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the committed speech state and handler to the window keydown listener
  useEffect(() => {
    latest.current = props;
  });
  const active = props.speech.blocksSubmission && !props.speech.preparing;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window keydown while dictation owns submission
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
      if (event.defaultPrevented || isCommandPaletteOpen()) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const outside = target === document.body || target === document.documentElement;
      if (!outside && !latest.current.panel.current?.contains(target)) return;
      if (target.closest("textarea, input")) return;
      event.preventDefault();
      event.stopPropagation();
      latest.current.speech.submitAfterDictation(latest.current.onSend);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [active]);
  return null;
}

/** An icon toggle, colored when on: yellow like comment marks, or green like the send button. */
function NoteToggle(props: {
  label: string;
  hint: string;
  color: "comment" | "send";
  pressed: boolean;
  disabled?: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            className={cn(
              "flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
              props.color === "comment"
                ? "aria-pressed:bg-warning/20 aria-pressed:text-warning-foreground"
                : "aria-pressed:bg-success/15 aria-pressed:text-success-foreground",
            )}
            aria-pressed={props.pressed}
            aria-label={props.label}
            disabled={props.disabled}
            onClick={props.onToggle}
          />
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipPopup side="top">{props.hint}</TooltipPopup>
    </Tooltip>
  );
}

/**
 * A note on a selection is a comment saved in the PDF's notes file (for every thread and tool),
 * or a message for the agent, kept in this browser per thread until sent. The Comment toggle sets
 * which, converting the note being written. Send gives the agent the collected messages and the
 * comment being edited, which stays saved.
 */
export function usePdfReview(
  documentId: string,
  threadRef?: ScopedThreadRef,
  notesStore?: PdfNotesStore,
  embedded: readonly PdfComment[] = [],
) {
  const chat = use(PdfCommentChatContext);
  const scope = JSON.stringify([threadRef?.environmentId, threadRef?.threadId, documentId]);
  const [notes, setNotes] = useLocalStorage(`t3code:pdfjs-notes:v1:${scope}`, [], PdfNotes);
  const [commentByDefault, setCommentByDefault] = useLocalStorage(
    "t3code:pdfjs-note-comment:v1",
    false,
    Schema.Boolean,
  );
  const saved = usePdfComments(notesStore);
  const [open, setOpen] = useLocalStorage("t3code:pdfjs-comment-panel:v1", false, Schema.Boolean);
  const [anchor, setAnchor] = useState<PdfAnchor | null>(null);
  const [editing, setEditing] = useState<{ kind: PdfNoteKind; id: string } | null>(null);
  const [draftActive, setDraftActive] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const panel = useRef<HTMLElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const canSend =
    chat &&
    threadRef &&
    chat.threadRef.environmentId === threadRef.environmentId &&
    chat.threadRef.threadId === threadRef.threadId;
  const canComment = saved.status === "ready";
  const editingMessage =
    editing?.kind === "message" ? notes.find((note) => note.id === editing.id) : undefined;
  const editingComment =
    editing?.kind === "comment"
      ? saved.comments.find((comment) => comment.id === editing.id)
      : undefined;
  const editorText = editingMessage?.comment ?? editingComment?.comment ?? "";
  const isComment = editingMessage ? false : editingComment ? true : commentByDefault && canComment;
  const pending = notes.filter((note) => !note.sent);
  const outgoingCount = pending.length + (editingComment?.comment.trim() ? 1 : 0);

  /**
   * Hands the collected messages and the comment being edited to the chat as chips: Enter sends
   * them at once, the button adds them to the prompt to send with a question. Messages leave the PDF; comments stay.
   */
  const send = async (text?: string, to: "chat" | "prompt" = "prompt") => {
    const messages =
      text === undefined || !editingMessage
        ? pending
        : pending.flatMap((note) =>
            note.id !== editingMessage.id
              ? [note]
              : text.trim()
                ? [{ ...note, comment: text }]
                : [],
          );
    if (editingComment && text !== undefined) saved.changeText(editingComment.id, text);
    const comment = editingComment
      ? text === undefined
        ? editingComment
        : { ...editingComment, comment: text }
      : undefined;
    const comments = comment?.comment.trim() ? [comment] : [];
    if (!canSend || busy.current || (!messages.length && !comments.length)) return;
    const path = notesStore?.pdfPath ?? documentId;
    const deliver = to === "chat" && chat.sendNotes ? chat.sendNotes : chat.addNotes;
    busy.current = true;
    setSending(true);
    try {
      await deliver([
        ...messages.map((note) =>
          pdfNoteContextRecord({
            id: note.id,
            path,
            page: note.page,
            note: "message",
            quote: note.text,
            text: note.comment,
            anchor: { x: note.fx, y: note.fy },
          }),
        ),
        ...comments.map((entry) =>
          pdfNoteContextRecord({
            id: entry.id,
            path,
            page: entry.page,
            note: "comment",
            quote: entry.quote,
            text: entry.comment,
            notesFile: notesStore?.notesPath,
            author: entry.author,
            anchor: entry.anchor,
          }),
        ),
      ]);
      setNotes((current) => removeDeliveredPdfNotes(current, messages));
      setDraftActive(false);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
    busy.current = false;
    setSending(false);
  };

  // Dictation hands over its text only after the transcript has become the note, so the send that
  // follows must see that render's notes, not the ones from when Enter was pressed.
  const sendLatest = useStableCallback(send);

  const updateText = (text: string) => {
    if (editingComment) {
      saved.changeText(editingComment.id, text);
      return;
    }
    if (!anchor) return;
    if (!editingMessage && isComment) {
      // A new note with Comment on is saved as a comment from its first character.
      if (!text.trim()) return;
      const id = randomUUID();
      saved.add(pdfCommentFromNote({ ...anchor, id, comment: text, sent: false }));
      setEditing({ kind: "comment", id });
      return;
    }
    const id = editingMessage?.id ?? randomUUID();
    setEditing({ kind: "message", id });
    setNotes((current) => {
      const remaining = current.filter((note) => note.id !== id);
      return text.trim()
        ? [...remaining, { ...anchor, id, comment: text, sent: false }]
        : remaining;
    });
  };

  /** Makes the note being written a comment or a message, converting it. */
  const setComment = (on: boolean) => {
    if (on && !canComment) return;
    setCommentByDefault(on);
    if (editingMessage && on) {
      saved.add(pdfCommentFromNote(editingMessage));
      setNotes((current) => current.filter((note) => note.id !== editingMessage.id));
      setEditing({ kind: "comment", id: editingMessage.id });
    } else if (editingComment && !on) {
      const message = { ...pdfNoteFromComment(editingComment), id: randomUUID() };
      saved.remove(editingComment.id);
      setNotes((current) => [...current, message]);
      setEditing({ kind: "message", id: message.id });
    }
  };

  // Embedded comments not yet imported: an import (or an earlier export) matches by place and text.
  const importable = embedded.filter(
    (comment) =>
      !saved.comments.some((entry) => entry.id === comment.id || isSamePdfComment(entry, comment)),
  );
  const importComments = (comments: readonly PdfComment[]) => {
    if (canComment) saved.addMany(comments);
  };

  const marks: PdfNoteMark[] = [
    ...notes.map((note) => ({ kind: "message" as const, note })),
    ...saved.comments.map((comment) => ({
      kind: "comment" as const,
      note: pdfNoteFromComment(comment),
      author: comment.author,
    })),
    ...importable.map((comment) => ({
      kind: "embedded" as const,
      note: pdfNoteFromComment(comment),
      author: comment.author,
    })),
  ];

  const status = !canSend
    ? "Open this PDF in a thread to add notes to its chat."
    : saved.status === "unavailable"
      ? "Comments can be saved only for files in a workspace."
      : null;
  const renderPanel = (speech?: TextFieldSpeech) => (
    <section
      ref={panel}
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
            aria-label="PDF note"
            ref={input}
            onFocus={() => setDraftActive(true)}
            onClick={() => setDraftActive(true)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              if (speech) speech.submitAfterDictation((text) => void sendLatest(text, "chat"));
              else void send(undefined, "chat");
            }}
            placeholder={
              isComment ? "Comment on this selection…" : "Message the agent about this selection…"
            }
            disabled={!anchor && !editingComment}
            value={editorText}
            maxLength={8000}
            readOnly={speech?.freezesEditor}
            onChange={(event) => updateText(event.target.value)}
          />
          <>
            {speech ? (
              <>
                <DictationEnter
                  speech={speech}
                  panel={panel}
                  onSend={(text) => void sendLatest(text, "chat")}
                />
                <TextFieldSpeechControls speech={speech} />
              </>
            ) : null}
            <NoteToggle
              label="Save as comment"
              hint="Comment: saved in the PDF's notes file. Off: a message for the agent only."
              color="comment"
              pressed={isComment}
              disabled={!canComment}
              onToggle={() => setComment(!isComment)}
            >
              <StickyNoteIcon className="size-4" />
            </NoteToggle>
            {outgoingCount ? (
              <span
                aria-label={`${outgoingCount} note(s) for the agent`}
                className="rounded-full bg-muted px-1.5 text-2xs leading-5 text-muted-foreground tabular-nums"
              >
                {outgoingCount}
              </span>
            ) : null}
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-success text-white shadow-xs shadow-success/24 outline-none transition-[scale] hover:bg-success/85 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:bg-foreground/12 disabled:text-muted-foreground disabled:shadow-none"
                    aria-label={`Add ${outgoingCount} note(s) to the prompt`}
                    disabled={
                      !canSend ||
                      (!outgoingCount && !speech?.blocksSubmission) ||
                      sending ||
                      speech?.preparing
                    }
                    onClick={() =>
                      speech
                        ? speech.submitAfterDictation((text) => void sendLatest(text, "prompt"))
                        : void send(undefined, "prompt")
                    }
                  />
                }
              >
                <BotIcon className="size-4" />
              </TooltipTrigger>
              <TooltipPopup side="top">
                Add the notes to the prompt, to send with your question. Enter sends them to the
                chat now.
              </TooltipPopup>
            </Tooltip>
          </>
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
      {status ? <p>{status}</p> : null}
      {saved.error ? <p role="alert">Comments: {saved.error}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
  return {
    open,
    toggle: () => setOpen((value) => !value),
    marks,
    /** Saved comments, with typing not yet written. */
    comments: saved.comments,
    activeNoteId: open ? (editing?.id ?? null) : null,
    draftAnchor: open && draftActive && !editing ? anchor : null,
    select: (value: PdfAnchor) => {
      void saved.flush();
      setAnchor(value);
      setDraftActive(false);
      setEditing(null);
    },
    /** Imports one embedded comment into the notes file. */
    importComment: (id: string) => {
      const comment = importable.find((entry) => entry.id === id);
      if (comment) importComments([comment]);
    },
    canImport: canComment,
    /** Embedded comments not yet in the notes file. */
    importableCount: importable.length,
    importAll: () => importComments(importable),
    edit: (mark: PdfNoteMark) => {
      if (mark.kind === "embedded") return;
      setAnchor(mark.note);
      setEditing({ kind: mark.kind, id: mark.note.id });
      setOpen(true);
      input.current?.focus({ preventScroll: true });
    },
    remove: (mark: PdfNoteMark) => {
      if (mark.kind === "embedded") return;
      const id = mark.note.id;
      if (mark.kind === "comment") {
        saved.remove(id);
      } else {
        setNotes((current) => current.filter((note) => note.id !== id));
      }
      if (editing?.id === id) {
        setEditing(null);
        setDraftActive(false);
      }
    },
    panel: open ? (
      threadRef ? (
        <SpeechTextField
          environmentId={threadRef.environmentId}
          ownerKey={JSON.stringify(["pdf-comment", threadRef.threadId, documentId])}
          text={editorText}
          textareaRef={input}
          onTextChange={updateText}
          disabled={!anchor && !editingComment}
        >
          {renderPanel}
        </SpeechTextField>
      ) : (
        renderPanel()
      )
    ) : null,
  };
}
