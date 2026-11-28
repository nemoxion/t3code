export interface PdfcraftState {
  documents: readonly { dirty: boolean; pages: number }[];
  active: { page: number } | null;
}

export interface PdfcraftBridge {
  state: () => Promise<PdfcraftState>;
  close: () => Promise<unknown>;
  open: (name: string, bytes: ArrayBuffer) => void;
  page: (page: number) => Promise<unknown>;
  activate: (name: string) => Promise<unknown>;
}

async function waitForState(
  bridge: PdfcraftBridge,
  ready: (state: PdfcraftState) => boolean,
  signal: AbortSignal,
  activate?: () => Promise<unknown>,
) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const state = await bridge.state();
    if (ready(state)) return state;
    if (activate) {
      try {
        await activate();
        continue;
      } catch {
        // The tab can arrive before PDFCraft has exposed it to its control API.
      }
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("PDFCraft did not finish opening the document.");
}

export async function replacePdfcraftDocument(
  bridge: PdfcraftBridge,
  name: string,
  bytes: ArrayBuffer,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const fileName = name.split(/[\\/]/).at(-1) || "document.pdf";
  const previous = await bridge.state();
  if (previous.documents.some((document) => document.dirty)) {
    throw new Error("PDF changed on disk. Save your PDFCraft edits before reloading.");
  }
  const page = previous.active?.page ?? 1;
  if (previous.documents.length > 0) {
    await bridge.close();
    await waitForState(bridge, (state) => state.documents.length === 0, signal);
  }
  signal.throwIfAborted();
  bridge.open(fileName, bytes);
  const opened = await waitForState(bridge, (state) => state.documents.length > 0, signal);
  if (opened.active === null) {
    await waitForState(
      bridge,
      (state) => state.active !== null,
      signal,
      () => bridge.activate(fileName),
    );
  }
  signal.throwIfAborted();
  const restoredPage = Math.min(page, opened.documents[0]?.pages ?? 1);
  await bridge.page(restoredPage);
  await waitForState(bridge, (state) => state.active?.page === restoredPage, signal);
}
