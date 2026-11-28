import type { PdfReviewComment } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { changedPdfComments, deliverPdfComments } from "./pdfCommentDelivery";

const first: PdfReviewComment = {
  id: "annotation-1",
  page: 1,
  index: 1,
  type: "Highlight",
  author: "Reviewer",
  comment: "Clarify this claim",
  text: "the marked claim",
};
it("compares annotation identities and content, ignoring PDF index shifts and deletions", () => {
  expect(changedPdfComments([first], [{ ...first, index: 9 }])).toEqual([]);
  expect(changedPdfComments([first], [])).toEqual([]);
  expect(changedPdfComments([first], [{ ...first, comment: "Updated request" }])).toHaveLength(1);
  expect(changedPdfComments([first], [first, { ...first, id: "reply-1" }])).toHaveLength(1);
});

it("baselines existing comments, sends only changes, and retries a failed chat submission", async () => {
  const send = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
  const key = "delivery-test";
  const result = {
    path: "/work/main_2026-11-16.pdf",
    originalPath: "/work/main.pdf",
    comments: [first],
  };
  expect(await deliverPdfComments({ key, result, send })).toBe("baseline");
  expect(await deliverPdfComments({ key, result, send })).toBe(0);
  expect(send).not.toHaveBeenCalled();
  const edited = {
    ...result,
    comments: [{ ...first, comment: "Please explain the marked claim" }],
  };
  send.mockRejectedValueOnce(new Error("Disconnected"));
  await expect(deliverPdfComments({ key, result: edited, send })).rejects.toThrow("Disconnected");
  expect(await deliverPdfComments({ key, result: edited, send })).toBe(1);
  expect(send).toHaveBeenCalledTimes(2);
  const message = send.mock.calls[1]![0];
  expect(message).toContain(result.path);
  expect(message).toContain(first.text);
  expect(message).toContain(first.id);
  expect(message).toContain(edited.comments[0]!.comment);
  expect(await deliverPdfComments({ key, result: edited, send })).toBe(0);
  await expect(
    deliverPdfComments({ key, result: { ...result, commentsError: "Reader unavailable" }, send }),
  ).rejects.toThrow("Reader unavailable");
  expect(send).toHaveBeenCalledTimes(2);
});
