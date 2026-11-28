import { expect, it, vi } from "vite-plus/test";
import { replacePdfcraftDocument, type PdfcraftState } from "./pdfcraftBridge";

it.each([12, 3])("replaces the old tab and restores page 7 within %s new pages", async (pages) => {
  let state: PdfcraftState = { documents: [{ dirty: false, pages: 12 }], active: { page: 7 } };
  const bytes = new ArrayBuffer(4);
  const bridge = {
    state: async () => state,
    close: vi.fn(async () => {
      state = { documents: [], active: null };
    }),
    open: vi.fn(() => {
      state = { documents: [{ dirty: false, pages }], active: null };
    }),
    page: vi.fn(async (page: number) => {
      state = { ...state, active: { page } };
    }),
    activate: vi.fn(async () => {
      state = { ...state, active: { page: 1 } };
    }),
  };
  await replacePdfcraftDocument(bridge, "/repo/paper.pdf", bytes, new AbortController().signal);
  expect(bridge.close).toHaveBeenCalledOnce();
  expect(bridge.open).toHaveBeenCalledWith("paper.pdf", bytes);
  expect(state.documents).toHaveLength(1);
  expect(state.active?.page).toBe(Math.min(7, pages));
});

it("leaves unsaved annotations open when the file changes", async () => {
  const close = vi.fn();
  const open = vi.fn();
  const bridge = {
    state: async () => ({ documents: [{ dirty: true, pages: 12 }], active: { page: 7 } }),
    close,
    activate: vi.fn(),
    open,
    page: vi.fn(),
  };
  await expect(
    replacePdfcraftDocument(bridge, "paper.pdf", new ArrayBuffer(0), new AbortController().signal),
  ).rejects.toThrow("Save your PDFCraft edits");
  expect(close).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});
