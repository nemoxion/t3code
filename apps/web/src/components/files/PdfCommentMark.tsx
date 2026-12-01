import { useState } from "react";
import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import type { PdfNote } from "./pdfReview";

export function PdfCommentMark(props: {
  note: PdfNote;
  active: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const rects = props.note.rects?.length
    ? props.note.rects
    : [{ x: props.note.fx, y: props.note.fy, width: 0.025, height: 0.02 }];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      {rects.map((rect) => (
        <PopoverTrigger
          key={JSON.stringify(rect)}
          render={
            <button type="button" data-pdf-comment-mark data-active={props.active || undefined} />
          }
          aria-label={"Comment: " + props.note.comment}
          style={{
            left: rect.x * 100 + "%",
            top: rect.y * 100 + "%",
            width: rect.width * 100 + "%",
            height: rect.height * 100 + "%",
          }}
        />
      ))}
      <PopoverPopup
        width="sm"
        padding="compact"
        side="bottom"
        align="start"
        collisionAvoidance={{ side: "none", align: "none" }}
        initialFocus={false}
        finalFocus={false}
      >
        <div data-pdf-comment-mark onPointerUp={(event) => event.stopPropagation()}>
          <p className="whitespace-pre-wrap text-sm">{props.note.comment}</p>
          <p className="my-2 text-xs text-muted-foreground">
            {props.note.sent ? "Sent to agent" : "Not sent yet"}
          </p>
          <div className="flex gap-2">
            <Button
              size="xs"
              onClick={() => {
                props.onEdit();
                setOpen(false);
              }}
            >
              Edit comment
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                props.onDelete();
                setOpen(false);
              }}
            >
              Delete comment
            </Button>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
