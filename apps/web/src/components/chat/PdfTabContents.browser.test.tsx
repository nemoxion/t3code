import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import type { RightPanelSurface } from "../../rightPanelStore";
import { PdfTabContents } from "./PdfTabContents";
import { PdfViewerSelectionProvider, PdfViewerToggle } from "../files/PdfViewerToggle";

it("retains a PDF browsing context and viewer selection across file tab switches, until close", async () => {
  const pdf: RightPanelSurface = {
    kind: "file",
    id: "file:paper.pdf",
    relativePath: "paper.pdf",
    revealLine: null,
    revealRequestId: 0,
  };
  const text: RightPanelSurface = {
    kind: "file",
    id: "file:paper.tex",
    relativePath: "paper.tex",
    revealLine: null,
    revealRequestId: 0,
  };
  const view = (activeSurface: RightPanelSurface, surfaces = [pdf, text]) => (
    <PdfTabContents
      surfaces={surfaces}
      activeSurface={activeSurface}
      visible
      renderContent={(surface) =>
        surface?.id === pdf.id ? (
          <PdfViewerSelectionProvider>
            <PdfViewerToggle />
            <iframe
              sandbox="allow-same-origin"
              title="PDF"
              srcDoc='<div style="height:5000px">PDF pages</div>'
            />
          </PdfViewerSelectionProvider>
        ) : (
          <div>Source file</div>
        )
      }
    />
  );
  await using screen = await render(view(pdf));
  const frame = screen.container.querySelector("iframe")!;
  await expect.poll(() => frame.contentDocument?.body.textContent).toContain("PDF pages");
  frame.contentWindow!.scrollTo(0, 700);
  await expect.poll(() => frame.contentWindow?.scrollY).toBe(700);
  const browsingContext = frame.contentWindow;
  await screen.getByRole("button", { name: "PDFCraft viewer" }).click();
  await screen.rerender(view(text));
  expect(screen.container.querySelector("iframe")).toBe(frame);
  await screen.rerender(view(pdf));
  expect(frame.contentWindow).toBe(browsingContext);
  expect(frame.contentWindow?.scrollY).toBe(700);
  await expect
    .element(screen.getByRole("button", { name: "PDFCraft viewer" }))
    .toHaveAttribute("aria-pressed", "true");
  await screen.rerender(view(text, [text]));
  expect(screen.container.querySelector("iframe")).toBeNull();
  await screen.rerender(view(pdf));
  expect(screen.container.querySelector("iframe")).not.toBe(frame);
  await expect
    .element(screen.getByRole("button", { name: "PDFCraft viewer" }))
    .toHaveAttribute("aria-pressed", "false");
});
