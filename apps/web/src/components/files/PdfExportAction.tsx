import { DownloadIcon } from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { FileSurfaceAction } from "./fileSurfaceChrome";
import { embedPdfComments, savePdf } from "./pdfExport";
import type { PdfComment } from "./pdfReview";

/**
 * Saves the PDF as loaded. With saved comments, it first asks whether to embed them as standard
 * PDF annotations, so other readers show them; the file beside the PDF is left unchanged.
 */
export function PdfExportAction(props: {
  pdf: PDFDocumentProxy | null;
  title: string;
  comments: readonly PdfComment[];
}) {
  const [open, setOpen] = useState(false);
  const [embed, setEmbed] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = props.title.split(/[\\/]/).at(-1) || "document.pdf";
  const base = name.replace(/\.pdf$/i, "");
  const count = props.comments.length;

  const save = async (withComments: boolean) => {
    if (!props.pdf || busy) return;
    setBusy(true);
    setError(null);
    try {
      const bytes = withComments
        ? await embedPdfComments(props.pdf, props.comments)
        : await props.pdf.getData();
      savePdf(bytes, withComments ? `${base}-commented.pdf` : `${base}.pdf`);
      setOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
    setBusy(false);
  };

  if (!count) {
    return (
      <FileSurfaceAction
        label="Export PDF"
        disabled={!props.pdf || busy}
        onPress={() => void save(false)}
      >
        <DownloadIcon className="size-3.5" />
      </FileSurfaceAction>
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            className="shrink-0"
            variant="ghost"
            size="icon-sm"
            aria-label="Export PDF"
            disabled={!props.pdf}
          />
        }
      >
        <DownloadIcon className="size-3.5" />
      </PopoverTrigger>
      <PopoverPopup width="sm" padding="compact" side="bottom" align="end">
        <div className="flex flex-col gap-3">
          <p className="text-sm font-medium">Export PDF</p>
          <label className="flex cursor-pointer items-center gap-2 text-xs">
            <Checkbox
              checked={embed}
              onCheckedChange={(checked) => setEmbed(checked === true)}
              aria-label="Embed comments as PDF annotations"
            />
            Embed {count} {count === 1 ? "comment" : "comments"} as PDF annotations
          </label>
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button size="xs" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button size="xs" disabled={busy} onClick={() => void save(embed)}>
              {busy ? "Exporting…" : "Download"}
            </Button>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
