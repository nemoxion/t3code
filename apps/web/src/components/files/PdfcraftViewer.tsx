import { PdfReviewSaveResult } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { PdfCommentChatContext } from "./PdfCommentChatContext";
import { usePdfCommentSending } from "./PdfViewerToggle";
import { deliverPdfComments } from "./pdfCommentDelivery";
import { notifyWorkspaceFileSaved } from "./workspaceFileSaved";
import { toastManager } from "~/components/ui/toast";
import { use, useEffect, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { replacePdfcraftDocument, type PdfcraftState } from "./pdfcraftBridge";
import { readBoundedDocument } from "./readBoundedDocument";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useRightPanelStore } from "~/rightPanelStore";
import { pdfcraftClickLocation, type PdfcraftGeometry } from "./pdfcraftSynctex";

const decodeSaveResult = Schema.decodeUnknownSync(PdfReviewSaveResult);

interface CraftWindow extends Window {
  pdfcraft?: { request: (method: string, params: object) => Promise<unknown> };
}

export default function PdfcraftViewer(props: {
  src: string;
  title: string;
  documentKey: string;
  threadRef?: ScopedThreadRef | undefined;
}) {
  const chat = use(PdfCommentChatContext);
  const sendComments = usePdfCommentSending();
  const saves = useRef<Promise<void>>(Promise.resolve());
  const frame = useRef<HTMLIFrameElement>(null);
  const pending = useRef<Promise<void>>(Promise.resolve());
  const loadedKey = useRef<string | null>(null);
  const configured = useRef(false);
  const saveFailed = useRef(false);
  const [ready, setReady] = useState(false);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Capture Ctrl-clicks in the same-origin canvas and open the server's SyncTeX source result in this thread.
  useEffect(() => {
    if (!ready || !props.threadRef) return;
    const window = frame.current?.contentWindow as CraftWindow | null;
    if (!window) return;
    let document: Document;
    try {
      document = window.document;
    } catch {
      return;
    }
    let disposed = false;
    let searching = false;
    const click = (event: PointerEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.button !== 0 || searching) return;
      const canvas = document.querySelector("canvas");
      if (!canvas || event.target !== canvas) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      searching = true;
      setSourceError(null);
      void (async () => {
        const api = window.pdfcraft;
        if (!api) throw new Error("PDFCraft is still loading.");
        const state = (await api.request("ui.state", {})) as PdfcraftGeometry;
        const point = pdfcraftClickLocation(
          state,
          canvas.getBoundingClientRect(),
          event.clientX,
          event.clientY,
        );
        if (!point) return;
        const response = await fetch(new URL("/api/synctex/inverse", props.src), {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ assetUrl: props.src, ...point }),
        });
        if (!response.ok) throw new Error(await response.text());
        const result = (await response.json()) as { path: string; line: number };
        if (disposed) return;
        useRightPanelStore.getState().openFile(props.threadRef!, result.path, result.line);
      })()
        .catch((cause: unknown) => {
          if (!disposed) setSourceError(cause instanceof Error ? cause.message : String(cause));
        })
        .finally(() => {
          searching = false;
        });
    };
    document.addEventListener("pointerdown", click, true);
    return () => {
      disposed = true;
      document.removeEventListener("pointerdown", click, true);
    };
  }, [ready, props.src, props.threadRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Send revised PDF bytes to the embedded app and serialize replacement against pending control calls.
  useEffect(() => {
    const key = `${props.documentKey}:${retry}`;
    if (!ready || loadedKey.current === key) return;
    const controller = new AbortController();
    const { signal } = controller;
    const bytes = readBoundedDocument(props.src, signal, 50 * 1024 * 1024, "no-store");
    void bytes.catch(() => undefined);
    pending.current = pending.current
      .catch(() => undefined)
      .then(async () => {
        const data = await bytes;
        if (saveFailed.current)
          throw new Error("PDF save failed. Save again or use Save As before refreshing.");
        const deadline = Date.now() + 30_000;
        let api: CraftWindow["pdfcraft"];
        while (Date.now() < deadline) {
          signal.throwIfAborted();
          api = (frame.current?.contentWindow as CraftWindow | null)?.pdfcraft;
          if (typeof api?.request === "function") break;
          await new Promise<void>((resolve) => setTimeout(resolve, 50));
        }
        if (!api?.request)
          throw new Error("PDFCraft could not start. Switch to PDF.js to read this file.");
        const client = api;
        if (!configured.current) {
          await client.request("ui.set", { key: "mode", value: "read" });
          await client.request("ui.set", { key: "left", value: "closed" });
          await client.request("ui.set", { key: "panel", value: "none" });
          configured.current = true;
        }
        await replacePdfcraftDocument(
          {
            state: async () => (await client.request("ui.state", {})) as PdfcraftState,
            close: () => client.request("ui.command", { id: "file.close" }),
            page: async (page) => {
              await client.request("ui.set", { key: "panel", value: "none" });
              return client.request("ui.set", { key: "page", value: String(page) });
            },
            activate: (name) => client.request("ui.click", { label: name }),
            open: (name, document) =>
              frame.current?.contentWindow?.postMessage(
                { type: "pdfcraft:open", name, bytes: document },
                window.location.origin,
                [document],
              ),
          },
          props.title,
          data,
          signal,
        );
        loadedKey.current = key;
        setError(null);
      })
      .catch((cause: unknown) => {
        if (!signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => controller.abort();
  }, [ready, props.src, props.title, props.documentKey, retry]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Hosted Save writes a dated server copy; Save As downloads the bytes to the viewing machine.
  useEffect(() => {
    const save = (event: MessageEvent<unknown>) => {
      if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow)
        return;
      const data = event.data;
      if (
        typeof data !== "object" ||
        data === null ||
        !("type" in data) ||
        data.type !== "pdfcraft:save" ||
        !("bytes" in data) ||
        !(data.bytes instanceof ArrayBuffer)
      )
        return;
      if (!("saveAs" in data) || typeof data.saveAs !== "boolean") return;
      if (!data.saveAs) {
        const url = new URL("/api/pdfcraft/save", props.src);
        url.searchParams.set("assetUrl", props.src);
        const delivery =
          sendComments &&
          chat &&
          props.threadRef &&
          chat.threadRef.environmentId === props.threadRef.environmentId &&
          chat.threadRef.threadId === props.threadRef.threadId
            ? chat
            : null;
        if (delivery) url.searchParams.set("comments", "1");
        const bytes = data.bytes;
        saves.current = saves.current
          .then(async () => {
            const response = await fetch(url, {
              method: "POST",
              credentials: "include",
              headers: { "Content-Type": "application/pdf" },
              body: bytes,
            });
            if (!response.ok) throw new Error(await response.text());
            const result = decodeSaveResult(await response.json());
            saveFailed.current = false;
            if (props.threadRef)
              notifyWorkspaceFileSaved(props.threadRef.environmentId, result.path);
            toastManager.add({
              type: "success",
              title: "PDF saved on server",
              description: result.path,
            });
            if (delivery) {
              try {
                const sent = await deliverPdfComments({
                  key: `${delivery.threadRef.environmentId}:${delivery.threadRef.threadId}`,
                  result,
                  send: delivery.send,
                });
                if (sent === "baseline")
                  toastManager.add({
                    type: "info",
                    title: "PDF comment baseline recorded",
                    description: "Future saves send new or edited comments to this chat.",
                  });
                else if (sent > 0)
                  toastManager.add({
                    type: "success",
                    title: `${sent} PDF comment(s) queued for the agent`,
                  });
              } catch (cause) {
                toastManager.add({
                  type: "error",
                  title: "PDF saved; comments were not sent",
                  description: cause instanceof Error ? cause.message : String(cause),
                });
              }
            }
          })
          .catch((cause: unknown) => {
            saveFailed.current = true;
            toastManager.add({
              type: "error",
              title: "Could not save PDF on server",
              description: cause instanceof Error ? cause.message : String(cause),
            });
          });
        return;
      }
      saveFailed.current = false;
      const url = URL.createObjectURL(new Blob([data.bytes], { type: "application/pdf" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "name" in data && typeof data.name === "string" ? data.name : props.title;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    window.addEventListener("message", save);
    return () => window.removeEventListener("message", save);
  }, [props.src, props.title, props.threadRef, chat, sendComments]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {sourceError ? (
        <div role="alert" className="shrink-0 truncate px-3 py-1 text-xs">
          {sourceError}
        </div>
      ) : null}
      {error ? (
        <div role="alert" className="flex items-center gap-2 px-3 py-2 text-xs">
          <span>{error}</span>
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              if (!ready && frame.current) {
                frame.current.src = "/pdfcraft/index.html?host=parent&control";
              } else {
                setRetry((value) => value + 1);
              }
            }}
          >
            Retry
          </Button>
        </div>
      ) : null}
      {/* oxlint-disable-next-line react/iframe-missing-sandbox -- The bundled PDFCraft app needs same-origin host messaging and WebAssembly; only trusted packaged assets load here. */}
      <iframe
        ref={frame}
        src="/pdfcraft/index.html?host=parent&control"
        title={`${props.title} (PDFCraft)`}
        onLoad={() => {
          configured.current = false;
          loadedKey.current = null;
          try {
            const document = frame.current?.contentWindow?.document;
            if (!document) return;
            setError(null);
            setReady(true);
            setRetry((value) => value + 1);
          } catch {
            setReady(false);
            setError("PDFCraft could not load on this origin. Switch to PDF.js to read this file.");
          }
        }}
        className="min-h-0 w-full flex-1 border-0"
      />
    </div>
  );
}
