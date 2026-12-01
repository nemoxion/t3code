import { useEffect, useRef, useState } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import {
  parsePdfNotesFile,
  serializePdfNotesFile,
  type PdfComment,
  type PdfNotesStore,
} from "./pdfReview";

const TEXT_SAVE_DELAY_MS = 500;

/** What is known of one notes file, by its store key. */
type Loaded =
  | { readonly key: string; readonly comments: readonly PdfComment[]; readonly error?: never }
  | { readonly key: string; readonly comments?: never; readonly error: string };

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

function applyEdits(
  comments: readonly PdfComment[],
  edits: ReadonlyMap<string, string>,
  now: string,
): readonly PdfComment[] {
  return comments.flatMap((comment) => {
    const text = edits.get(comment.id);
    if (text === undefined || text === comment.comment) return [comment];
    return text.trim() ? [{ ...comment, comment: text, updated: now }] : [];
  });
}

/**
 * The comments in a PDF's notes file. Each change re-reads the file and applies itself to what
 * is there, so comments written meanwhile by another thread or tool are kept; typing is saved
 * after a short pause, and when the viewer closes or moves to another file.
 */
export function usePdfComments(store: PdfNotesStore | undefined) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [saveError, setSaveError] = useState<{ key: string; message: string } | null>(null);
  const writes = useRef<Promise<void>>(Promise.resolve());
  // Text edits not yet written, by comment id; empty text deletes the comment once written.
  const edits = useRef(new Map<string, string>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const write = (
    target: PdfNotesStore,
    change: (comments: readonly PdfComment[]) => readonly PdfComment[],
  ) => {
    const run = async () => {
      const next = change(parsePdfNotesFile(await target.read()));
      // The last comment gone, the notes file goes too.
      if (next.length) await target.write(serializePdfNotesFile(next));
      else await target.remove();
      setSaveError(null);
      setLoaded({
        key: target.key,
        comments: applyEdits(next, edits.current, new Date().toISOString()),
      });
    };
    writes.current = writes.current
      .then(run)
      .catch((cause: unknown) => setSaveError({ key: target.key, message: messageOf(cause) }));
    return writes.current;
  };

  const flushTo = useStableCallback((target: PdfNotesStore) => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    if (!edits.current.size) return Promise.resolve();
    const pending = new Map(edits.current);
    return write(target, (comments) => {
      for (const [id, text] of pending) {
        if (edits.current.get(id) === text) edits.current.delete(id);
      }
      return applyEdits(comments, pending, new Date().toISOString());
    });
  });

  const currentStore = useStableCallback(() => store);
  const key = store?.key;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the notes file beside the PDF, which lives outside React, and writes pending typing when the viewer closes or switches file.
  useEffect(() => {
    const target = currentStore();
    if (!target || key === undefined) return;
    let cancelled = false;
    target.read().then(
      (contents) => {
        if (!cancelled) setLoaded({ key, comments: parsePdfNotesFile(contents) });
      },
      (cause: unknown) => {
        if (!cancelled) setLoaded({ key, error: messageOf(cause) });
      },
    );
    return () => {
      cancelled = true;
      void flushTo(target);
    };
  }, [key, currentStore, flushTo]);

  const current = loaded && store && loaded.key === store.key ? loaded : null;
  const status = !store
    ? ("unavailable" as const)
    : !current
      ? ("loading" as const)
      : current.comments
        ? ("ready" as const)
        : ("error" as const);
  const update = (change: (comments: readonly PdfComment[]) => readonly PdfComment[]) =>
    setLoaded((value) =>
      value?.comments ? { key: value.key, comments: change(value.comments) } : value,
    );

  return {
    comments: current?.comments ?? [],
    status,
    error: current?.error ?? (saveError && saveError.key === key ? saveError.message : null),
    add: (comment: PdfComment) => {
      if (!store) return;
      update((comments) => [...comments.filter((entry) => entry.id !== comment.id), comment]);
      void write(store, (comments) => [
        ...comments.filter((entry) => entry.id !== comment.id),
        comment,
      ]);
    },
    /** Adds several comments in one write, keeping any already saved under the same id. */
    addMany: (added: readonly PdfComment[]) => {
      if (!store || !added.length) return;
      const merge = (comments: readonly PdfComment[]) => {
        const ids = new Set(comments.map((comment) => comment.id));
        return [...comments, ...added.filter((comment) => !ids.has(comment.id))];
      };
      update(merge);
      void write(store, merge);
    },
    changeText: (id: string, text: string) => {
      if (!store) return;
      edits.current.set(id, text);
      update((comments) =>
        comments.map((comment) => (comment.id === id ? { ...comment, comment: text } : comment)),
      );
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flushTo(store), TEXT_SAVE_DELAY_MS);
    },
    remove: (id: string) => {
      if (!store) return;
      edits.current.delete(id);
      update((comments) => comments.filter((comment) => comment.id !== id));
      void write(store, (comments) => comments.filter((comment) => comment.id !== id));
    },
    flush: () => (store ? flushTo(store) : Promise.resolve()),
  };
}
