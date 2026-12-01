import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useWorkspaceFileSaved } from "./workspaceFileSaved";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";

vi.mock(import("./readBoundedDocument"), () => ({
  readBoundedDocument: () => new Promise<ArrayBuffer>(() => {}),
}));

import PdfcraftViewer from "./PdfcraftViewer";

it("sends Save to the server and Save As to a browser download, accepting only its own frame", async () => {
  using request = vi
    .spyOn(window, "fetch")
    .mockResolvedValue(new Response(JSON.stringify({ path: "/work/main_2026-11-16.pdf" })));
  let downloadedName: string | undefined;
  using download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloadedName = this.download;
  });
  const environmentId = EnvironmentId.make("hydra");
  const refresh = vi.fn();
  function FileTree() {
    useWorkspaceFileSaved(environmentId, "/work", refresh);
    return null;
  }
  await using screen = await render(
    <>
      <FileTree />
      <PdfcraftViewer
        threadRef={{ environmentId, threadId: ThreadId.make("pdf-test") }}
        src={`${location.origin}/api/assets/signed/main.pdf`}
        title="main.pdf"
        documentKey="1"
      />
    </>,
  );
  const frame = screen.container.querySelector("iframe")!;
  frame.removeAttribute("src");
  const bytes = new TextEncoder().encode("%PDF-test").buffer;
  const save = async (
    saveAs: boolean,
    origin = location.origin,
    source: Window | null = frame.contentWindow,
  ) => {
    await act(async () =>
      window.dispatchEvent(
        new MessageEvent("message", {
          origin,
          source,
          data: { type: "pdfcraft:save", name: "main.pdf", saveAs, bytes },
        }),
      ),
    );
  };
  await save(false, "https://other.example");
  await save(false, location.origin, window);
  expect(request).not.toHaveBeenCalled();
  expect(download).not.toHaveBeenCalled();
  await save(false);
  await expect.poll(() => request.mock.calls.length).toBe(1);
  const [url, options] = request.mock.calls[0]!;
  expect(new URL(String(url)).pathname).toBe("/api/pdfcraft/save");
  expect(new URL(String(url)).searchParams.get("assetUrl")).toBe(
    `${location.origin}/api/assets/signed/main.pdf`,
  );
  expect(options?.credentials).toBe("include");
  expect(options?.body).toBe(bytes);
  expect(download).not.toHaveBeenCalled();
  await expect.poll(() => refresh.mock.calls.length).toBe(1);
  await save(true);
  expect(request).toHaveBeenCalledTimes(1);
  expect(download).toHaveBeenCalledTimes(1);
  expect(downloadedName).toBe("main.pdf");
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("keeps a cross-origin viewer load from crashing the thread", async () => {
  await using screen = await render(
    <PdfcraftViewer
      threadRef={{
        environmentId: EnvironmentId.make("hydra"),
        threadId: ThreadId.make("pdf-test"),
      }}
      src={`${location.origin}/api/assets/signed/main.pdf`}
      title="main.pdf"
      documentKey="1"
    />,
  );
  const frame = screen.container.querySelector("iframe")!;
  using _blocked = vi.spyOn(frame, "contentWindow", "get").mockReturnValue(
    new Proxy({} as Window, {
      get() {
        throw new DOMException("Blocked cross-origin frame", "SecurityError");
      },
    }),
  );
  await act(async () => {
    frame.dispatchEvent(new Event("load"));
  });
  expect(screen.container.querySelector('[role="alert"]')?.textContent).toContain(
    "PDFCraft could not load on this origin",
  );
});
