import { useState } from "react";
import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import type { PdfNoteMark } from "./usePdfReview";

export function PdfCommentMark(props: {
  mark: PdfNoteMark;
  active: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { kind, note, queued } = props.mark;
  const rects = note.rects?.length
    ? note.rects
    : [{ x: note.fx, y: note.fy, width: 0.025, height: 0.02 }];
  const label = kind === "comment" ? "Comment" : "Message";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      {rects.map((rect) => (
        <PopoverTrigger
          key={JSON.stringify(rect)}
          render={
            <button
              type="button"
              data-pdf-comment-mark
              data-kind={kind}
              data-queued={queued || undefined}
              data-active={props.active || undefined}
            />
          }
          aria-label={`${label}: ${note.comment}`}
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
          <p className="whitespace-pre-wrap text-sm">{note.comment}</p>
          <p className="my-2 text-xs text-muted-foreground">
            {kind === "message"
              ? "Message for the agent, not sent yet"
              : queued
                ? "Saved comment, also goes to the agent"
                : "Saved comment"}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="xs"
              onClick={() => {
                props.onEdit();
                setOpen(false);
              }}
            >
              Edit {label.toLowerCase()}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                props.onDelete();
                setOpen(false);
              }}
            >
              Delete {label.toLowerCase()}
            </Button>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
