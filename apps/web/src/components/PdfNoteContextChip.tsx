import type { PdfNoteContextRecord } from "@t3tools/contracts";
import { BotIcon, StickyNoteIcon } from "lucide-react";

import { ContextChipPopover } from "./contextChipParts";
import { Button } from "./ui/button";

/**
 * A note on a PDF selection, in the composer and in sent messages: the page and the quoted text
 * on the chip, the note and where it lives in its details.
 */
export function PdfNoteContextChip(props: {
  record: PdfNoteContextRecord;
  copyMarkdown?: string | undefined;
  onOpen?: ((path: string) => void) | undefined;
}) {
  const { record } = props;
  const comment = record.note === "comment";
  const name = record.path.split(/[\\/]/).at(-1) || record.path;
  return (
    <ContextChipPopover
      kind="doc-pdf"
      icon={comment ? <StickyNoteIcon /> : <BotIcon />}
      label={record.label}
      copyMarkdown={props.copyMarkdown}
      accessibleLabel={`PDF ${comment ? "comment" : "message"}, ${record.label}`}
    >
      <div className="flex flex-col gap-2 text-sm">
        <p className="text-xs text-muted-foreground">
          {comment ? "Comment saved with the PDF" : "Message about the PDF"}
          {record.author ? ` by ${record.author}` : ""} · {name}, page {record.page}
        </p>
        {record.quote.trim() ? (
          <blockquote className="line-clamp-6 border-l-2 border-border pl-2 text-xs italic text-muted-foreground">
            {record.quote.trim()}
          </blockquote>
        ) : null}
        {record.text.trim() ? <p className="whitespace-pre-wrap">{record.text.trim()}</p> : null}
        {props.onOpen ? (
          <div>
            <Button size="xs" variant="outline" onClick={() => props.onOpen?.(record.path)}>
              Open PDF
            </Button>
          </div>
        ) : null}
      </div>
    </ContextChipPopover>
  );
}
