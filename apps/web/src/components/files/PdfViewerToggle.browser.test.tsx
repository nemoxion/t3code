import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import "~/index.css";
import {
  PdfViewerToggle,
  PdfViewerSelectionProvider,
  usePdfViewerSelection,
} from "./PdfViewerToggle";

function Selection(props: { revision: number }) {
  const viewer = usePdfViewerSelection();
  return (
    <output aria-label="Selected PDF viewer">
      {viewer}:{props.revision}
    </output>
  );
}

it("defaults to the browser and retains a PDFCraft selection across document updates", async () => {
  const view = (revision: number) => (
    <PdfViewerSelectionProvider>
      <PdfViewerToggle />
      <Selection revision={revision} />
    </PdfViewerSelectionProvider>
  );
  await using screen = await render(view(1));
  await expect
    .element(screen.getByRole("status", { name: "Selected PDF viewer" }))
    .toHaveTextContent("browser:1");
  await expect
    .element(screen.getByRole("button", { name: "PDFCraft viewer" }))
    .toHaveAttribute("aria-pressed", "false");
  await screen.getByRole("button", { name: "PDFCraft viewer" }).click();
  await screen.rerender(view(2));
  await expect
    .element(screen.getByRole("status", { name: "Selected PDF viewer" }))
    .toHaveTextContent("pdfcraft:2");
  await expect
    .element(screen.getByRole("button", { name: "PDFCraft viewer" }))
    .toHaveAttribute("aria-pressed", "true");
  await screen.getByRole("button", { name: "PDFCraft viewer" }).click();
  await expect
    .element(screen.getByRole("status", { name: "Selected PDF viewer" }))
    .toHaveTextContent("browser:2");
});
