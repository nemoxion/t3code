import * as Schema from "effect/Schema";
import { cn, randomUUID } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { type ReactNode, use, useRef, useState } from "react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { ArrowUpIcon, BotIcon, StickyNoteIcon } from "lucide-react";
import { ComposerSurface } from "~/components/chat/ComposerSurface";
import { Textarea } from "~/components/ui/textarea";
import {
  SpeechTextField,
  TextFieldSpeechControls,
  type TextFieldSpeech,
} from "~/speech/useTextFieldSpeech";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { PdfCommentChatContext } from "./PdfCommentChatContext";
import {
  PdfNotes,
  pdfCommentFromNote,
  pdfNoteFromComment,
  removeDeliveredPdfNotes,
  pdfReviewMessage,
  type PdfAnchor,
  type PdfNote,
  type PdfNotesStore,
} from "./pdfReview";
import { usePdfComments } from "./usePdfComments";

export type PdfNoteKind = "message" | "comment";

/** A highlighted note on the page: a pending message for the agent, or a saved comment. */
export interface PdfNoteMark {
  readonly kind: PdfNoteKind;
  readonly note: PdfNote;
  /** A comment that also goes to the agent with the next send. */
  readonly queued: boolean;
}

/** Where a note goes: saved as a comment, sent to the agent, or both. At least one is on. */
const NoteTargets = Schema.Struct({ comment: Schema.Boolean, agent: Schema.Boolean });
type NoteTargets = typeof NoteTargets.Type;
const QueuedIds = Schema.Array(Schema.String);

const toggleColors = {
  comment:
    "aria-pressed:bg-green-500/15 aria-pressed:text-green-700 dark:aria-pressed:text-green-400",
  agent:
    "aria-pressed:bg-amber-500/20 aria-pressed:text-amber-700 dark:aria-pressed:text-amber-400",
} as const;

/** An icon toggle for where a note goes, colored like that kind's marks when on. */
function TargetToggle(props: {
  label: string;
  hint: string;
  kind: keyof typeof toggleColors;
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
              toggleColors[props.kind],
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
 * A note on a selection is saved as a comment in the PDF's notes file (for every thread and
 * tool), goes to the agent with the next send, or both. Notes only for the agent are kept in this
 * browser per thread until sent; a comment for the agent stays saved once sent. Two toggles set
 * where the note being written goes, so switching them converts a note from one kind to the other.
 */
export function usePdfReview(
  documentId: string,
  threadRef?: ScopedThreadRef,
  notesStore?: PdfNotesStore,
) {
  const chat = use(PdfCommentChatContext);
  const scope = JSON.stringify([threadRef?.environmentId, threadRef?.threadId, documentId]);
  const [notes, setNotes] = useLocalStorage(`t3code:pdfjs-notes:v1:${scope}`, [], PdfNotes);
  const [queued, setQueued] = useLocalStorage(
    `t3code:pdfjs-queued-comments:v1:${scope}`,
    [],
    QueuedIds,
  );
  const [defaults, setDefaults] = useLocalStorage(
    "t3code:pdfjs-note-targets:v1",
    { comment: false, agent: true },
    NoteTargets,
  );
  const saved = usePdfComments(notesStore);
  const [open, setOpen] = useLocalStorage("t3code:pdfjs-comment-panel:v1", false, Schema.Boolean);
  const [anchor, setAnchor] = useState<PdfAnchor | null>(null);
  const [editing, setEditing] = useState<{ kind: PdfNoteKind; id: string } | null>(null);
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
  const canComment = saved.status === "ready";
  const editingMessage =
    editing?.kind === "message" ? notes.find((note) => note.id === editing.id) : undefined;
  const editingComment =
    editing?.kind === "comment"
      ? saved.comments.find((comment) => comment.id === editing.id)
      : undefined;
  const editorText = editingMessage?.comment ?? editingComment?.comment ?? "";
  const targets: NoteTargets = editingMessage
    ? { comment: false, agent: true }
    : editingComment
      ? { comment: true, agent: queued.includes(editingComment.id) }
      : { comment: defaults.comment && canComment, agent: defaults.agent || !canComment };
  const pending = notes.filter((note) => !note.sent);
  const queuedComments = saved.comments.filter((comment) => queued.includes(comment.id));
  const outgoingCount = pending.length + queuedComments.length;

  const queue = (id: string, on: boolean) =>
    setQueued((current) =>
      on
        ? current.includes(id)
          ? current
          : [...current, id]
        : current.filter((entry) => entry !== id),
    );

  const send = async (text?: string) => {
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
    const comments = queuedComments
      .map((comment) =>
        pdfNoteFromComment(
          comment.id === editingComment?.id && text !== undefined
            ? { ...comment, comment: text }
            : comment,
        ),
      )
      .filter((note) => note.comment.trim());
    if (!canSend || busy.current || (!messages.length && !comments.length)) return;
    busy.current = true;
    setSending(true);
    setError(null);
    try {
      await chat.send(
        pdfReviewMessage(
          documentId,
          messages,
          comments,
          notesStore ? { pdf: notesStore.pdfPath, notes: notesStore.notesPath } : undefined,
        ),
      );
      setNotes((current) => removeDeliveredPdfNotes(current, messages));
      const sentIds = new Set(comments.map((note) => note.id));
      setQueued((current) => current.filter((id) => !sentIds.has(id)));
      setDraftActive(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
    busy.current = false;
    setSending(false);
  };

  const updateText = (text: string) => {
    if (editingComment) {
      saved.changeText(editingComment.id, text);
      return;
    }
    if (!anchor) return;
    if (!editingMessage && targets.comment) {
      // A new note with Comment on is saved as a comment from its first character.
      if (!text.trim()) return;
      const id = randomUUID();
      saved.add(pdfCommentFromNote({ ...anchor, id, comment: text, sent: false }));
      if (targets.agent) queue(id, true);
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

  /** Turns a target on or off for the note being written, converting it when its kind changes. */
  const setTarget = (target: keyof NoteTargets, on: boolean) => {
    // Turning off the only target turns on the other, so one click switches a note's kind.
    const next =
      !on && !(target === "comment" ? targets.agent : targets.comment)
        ? { comment: target === "agent", agent: target === "comment" }
        : { ...targets, [target]: on };
    if (next.comment && !canComment) return;
    setDefaults(next);
    if (editingMessage && next.comment) {
      saved.add(pdfCommentFromNote(editingMessage));
      setNotes((current) => current.filter((note) => note.id !== editingMessage.id));
      queue(editingMessage.id, next.agent);
      setEditing({ kind: "comment", id: editingMessage.id });
    } else if (editingComment && !next.comment) {
      const message = { ...pdfNoteFromComment(editingComment), id: randomUUID() };
      saved.remove(editingComment.id);
      queue(editingComment.id, false);
      setNotes((current) => [...current, message]);
      setEditing({ kind: "message", id: message.id });
    } else if (editingComment) {
      queue(editingComment.id, next.agent);
    }
  };

  const marks: PdfNoteMark[] = [
    ...notes.map((note) => ({ kind: "message" as const, note, queued: false })),
    ...saved.comments.map((comment) => ({
      kind: "comment" as const,
      note: pdfNoteFromComment(comment),
      queued: queued.includes(comment.id),
    })),
  ];

  const status = !canSend
    ? "Open this PDF in a thread to send notes to its agent."
    : saved.status === "unavailable"
      ? "Comments can be saved only for files in a workspace."
      : null;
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
            aria-label="PDF note"
            ref={input}
            onFocus={() => setDraftActive(true)}
            onClick={() => setDraftActive(true)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              if (speech) speech.submitAfterDictation((text) => void send(text));
              else void send();
            }}
            placeholder={
              targets.comment && targets.agent
                ? "Comment, also sent to the agent…"
                : targets.comment
                  ? "Comment on this selection…"
                  : "Message the agent about this selection…"
            }
            disabled={!anchor && !editingComment}
            value={editorText}
            maxLength={8000}
            readOnly={speech?.freezesEditor}
            onChange={(event) => updateText(event.target.value)}
          />
          <>
            {speech ? <TextFieldSpeechControls speech={speech} /> : null}
            <TargetToggle
              label="Save as comment"
              hint="Comment: saved in the PDF's notes file"
              kind="comment"
              pressed={targets.comment}
              disabled={!canComment}
              onToggle={() => setTarget("comment", !targets.comment)}
            >
              <StickyNoteIcon className="size-4" />
            </TargetToggle>
            <TargetToggle
              label="For the agent"
              hint="Agent: sent with the next message to the agent"
              kind="agent"
              pressed={targets.agent}
              onToggle={() => setTarget("agent", !targets.agent)}
            >
              <BotIcon className="size-4" />
            </TargetToggle>
            {outgoingCount ? (
              <span
                aria-label={`${outgoingCount} note(s) for the agent`}
                className="rounded-full bg-muted px-1.5 text-2xs leading-5 text-muted-foreground tabular-nums"
              >
                {outgoingCount}
              </span>
            ) : null}
            <button
              type="button"
              className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-message-action text-message-action-foreground shadow-xs shadow-message-action/24 outline-none transition-[scale] hover:bg-message-action-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:bg-foreground/12 disabled:text-muted-foreground disabled:shadow-none"
              aria-label={`Send ${outgoingCount} note(s) to agent`}
              disabled={
                !canSend ||
                (!outgoingCount && !speech?.blocksSubmission) ||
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
    edit: (mark: PdfNoteMark) => {
      setAnchor(mark.note);
      setEditing({ kind: mark.kind, id: mark.note.id });
      setOpen(true);
      input.current?.focus({ preventScroll: true });
    },
    remove: (mark: PdfNoteMark) => {
      const id = mark.note.id;
      if (mark.kind === "comment") {
        saved.remove(id);
        queue(id, false);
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
