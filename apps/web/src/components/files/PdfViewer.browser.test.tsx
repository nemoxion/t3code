import { useRightPanelStore } from "~/rightPanelStore";
import { randomUUID } from "~/lib/utils";
import { EnvironmentId, ThreadId, type PdfNoteContextRecord } from "@t3tools/contracts";
import { PdfCommentChatContext } from "./PdfCommentChatContext";
import { expect, it, vi } from "vite-plus/test";
import { cdp, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import "~/index.css";

// Vite serves the worker module through its transform with an inline source map (6.8 MB for
// a 1.3 MB file), which dominated this test under CPU contention. A blob of the raw file is the
// same code without the dev-server cost.
vi.mock(import("pdfjs-dist/build/pdf.worker.min.mjs?url"), async () => {
  const { default: source } = await import("pdfjs-dist/build/pdf.worker.min.mjs?raw");
  return {
    default: URL.createObjectURL(new Blob([source], { type: "text/javascript" })),
  };
});

// Holds one page's Find text until the test opens it, so a scan can be observed mid-flight.
const findGate = vi.hoisted(() => ({ page: 0, open: () => {}, opened: Promise.resolve() }));
function setup(page: number) {
  findGate.page = page;
  findGate.opened = new Promise((resolve) => (findGate.open = resolve));
}
vi.mock(import("./pdfDocument"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    openPdf: (bytes) => {
      const task = actual.openPdf(bytes);
      const promise = task.promise.then((document) => {
        const getPage = document.getPage.bind(document);
        document.getPage = async (number) => {
          const page = await getPage(number);
          const getTextContent = page.getTextContent.bind(page);
          page.getTextContent = async (params) => {
            if (number === findGate.page) await findGate.opened;
            return getTextContent(params);
          };
          return page;
        };
        return document;
      });
      return Object.defineProperty(task, "promise", { value: promise });
    },
  };
});

import PdfViewer from "./PdfViewer";
import { BrowserDocumentFrame } from "./BrowserDocumentFrame";

// Page 1 is a short banner whose title is drawn in two runs with a font change, so pdf.js
// splits it into two text spans. Page 2 is a letter page rotated a quarter turn.
function testPdf(
  pages = [
    {
      box: "0 0 612 140",
      rotate: 0,
      text: "BT /F1 24 Tf 30 70 Td (Quarter) Tj /F2 24 Tf (ly outlook) Tj ET",
    },
    { box: "0 0 612 792", rotate: 90, text: "BT /F1 24 Tf 30 700 Td (Budget and risks) Tj ET" },
  ],
) {
  const fonts = 3 + pages.length * 2;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, index) => `${3 + index * 2} 0 R`).join(" ")}] >>`,
    ...pages.flatMap(({ box, rotate, text }, index) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [${box}] /Rotate ${rotate} /Resources << /Font << /F1 ${fonts} 0 R /F2 ${fonts + 1} 0 R >> >> /Contents ${4 + index * 2} 0 R >>`,
      `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    ]),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
  ];
  let source = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(source.length);
    source += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = source.length;
  source += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new Blob([source], { type: "application/pdf" });
}

it("fits the width, then finds split and rotated text and jumps to its page", async () => {
  const url = URL.createObjectURL(testPdf());
  try {
    const container = document.createElement("div");
    container.style.cssText = "display:flex;width:500px;height:600px";
    await using screen = await render(<PdfViewer src={url} title="Planning PDF" />, {
      container,
    });
    // The milestone is pdf.js booting its worker and parsing the document, not a frame count.
    await expect.element(screen.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
    const region = screen.container.querySelector<HTMLElement>('[role="region"]')!;
    // Fit width follows the measured viewport, which settles once the scrollbar appears.
    await vi.waitFor(() => {
      const canvas = region.querySelector('canvas[aria-label="Page 1"]')!;
      expect(canvas.getBoundingClientRect().width).toBe(region.clientWidth - 32);
      expect(region.scrollWidth).toBe(region.clientWidth);
    });

    const find = screen.getByRole("searchbox", { name: "Find in PDF" });
    await find.fill("quarterly outlook");
    await expect.element(screen.getByRole("status")).toHaveTextContent("1/1");
    await vi.waitFor(() =>
      expect(Array.from(CSS.highlights.get("pdf-find") ?? [], (range) => range.toString())).toEqual(
        ["Quarter", "ly outlook"],
      ),
    );

    await find.fill("budget");
    await expect.element(screen.getByText("2 / 2 pages")).toBeVisible();
    await expect.element(screen.getByRole("status")).toHaveTextContent("1/1");
    const rotated = await vi.waitFor(() => {
      const span = Array.from(region.querySelectorAll("[data-pdf-text-layer] span")).find(
        (node) => node.textContent === "Budget and risks",
      );
      expect(span).toBeDefined();
      return span!;
    });
    // The rotated page's text runs top to bottom inside the page, so a selection lands on it.
    const textBounds = rotated.getBoundingClientRect();
    const pageBounds = rotated.closest("[data-pdf-text-layer]")!.getBoundingClientRect();
    expect(textBounds.height).toBeGreaterThan(textBounds.width);
    expect(textBounds.width).toBeGreaterThan(0);
    expect(textBounds.left).toBeGreaterThanOrEqual(pageBounds.left - 1);
    expect(textBounds.top).toBeGreaterThanOrEqual(pageBounds.top - 1);
    expect(textBounds.right).toBeLessThanOrEqual(pageBounds.right + 1);
    expect(textBounds.bottom).toBeLessThanOrEqual(pageBounds.bottom + 1);
    expect(getComputedStyle(rotated).userSelect).toBe("text");
    const range = document.createRange();
    range.selectNodeContents(rotated);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(selection.toString()).toBe("Budget and risks");
    selection.removeAllRanges();

    await find.fill(" ");
    await expect.element(screen.getByRole("status")).toHaveTextContent("0/0");
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("jumps to the first hit while still counting and keeps later manual navigation", async () => {
  setup(4);
  const page = (text: string) => ({
    box: "0 0 612 792",
    rotate: 0,
    text: `BT /F1 24 Tf 30 700 Td (${text}) Tj ET`,
  });
  const url = URL.createObjectURL(
    testPdf([page("Intro"), page("Needle one"), page("Needle two"), page("Closing")]),
  );
  try {
    await using screen = await render(
      <div className="flex h-[300px] w-[320px]">
        <PdfViewer src={url} title="Searched PDF" />
      </div>,
    );
    await expect.element(screen.getByText("1 / 4 pages")).toBeVisible();
    await screen.getByRole("searchbox", { name: "Find in PDF" }).fill("needle");
    await expect.element(screen.getByText("2 / 4 pages")).toBeVisible();
    await expect.element(screen.getByRole("status")).toHaveTextContent("Searching…");

    await screen.getByRole("button", { name: "Next page", exact: true }).click();
    await expect.element(screen.getByText("3 / 4 pages")).toBeVisible();
    findGate.open();
    await expect.element(screen.getByRole("status")).toHaveTextContent("1/2");
    await expect.element(screen.getByText("3 / 4 pages")).toBeVisible();
  } finally {
    findGate.open();
    URL.revokeObjectURL(url);
  }
});

it("restores page, within-page offset and zoom after a document revision", async () => {
  const url = URL.createObjectURL(testPdf());
  const viewer = (mount: number, positionKey: string, src = url) => (
    <div className="flex h-[300px] w-[320px]">
      <BrowserDocumentFrame
        src={src}
        title="Restored PDF"
        pdf
        documentKey={`${positionKey}:${mount}`}
        documentId={positionKey}
      />
    </div>
  );
  try {
    await using screen = await render(viewer(1, "restore:a"));
    await expect.element(screen.getByText("1 / 2 pages")).toBeVisible();
    await screen.getByRole("button", { name: "Zoom in", exact: true }).click();
    await screen.getByRole("button", { name: "Next page", exact: true }).click();
    await expect.element(screen.getByText("2 / 2 pages")).toBeVisible();
    const region = () => screen.getByRole("region", { name: "Restored PDF" }).element();
    const top = region().scrollTop + 40;
    const scrolled = new Promise((resolve) =>
      region().addEventListener("scroll", resolve, { once: true }),
    );
    region().scrollTop = top;
    await scrolled;
    await vi.waitFor(() => expect(region().scrollTop).toBeCloseTo(top, 0));
    const zoom = screen.container.textContent!.match(/\d+%/)![0];

    await screen.rerender(<div>Rebuilding PDF…</div>);
    await screen.rerender(viewer(2, "restore:a"));
    await expect.element(screen.getByText("2 / 2 pages")).toBeVisible();
    await vi.waitFor(() => expect(region().scrollTop).toBeCloseTo(top, 0));
    await vi.waitFor(() => expect(screen.container.textContent).toContain(zoom));

    await screen.getByRole("button", { name: "Fit width", exact: true }).click();
    await vi.waitFor(() => {
      const canvas = region().querySelector("canvas")!;
      expect(canvas.getBoundingClientRect().width).toBe(region().clientWidth - 32);
    });
    const fitTop = region().scrollTop;
    await screen.rerender(viewer(3, "restore:a"));
    await expect.element(screen.getByText("2 / 2 pages")).toBeVisible();
    await vi.waitFor(() => {
      expect(region().querySelector("canvas")!.getBoundingClientRect().width).toBe(
        region().clientWidth - 32,
      );
      expect(region().scrollTop).toBeCloseTo(fitTop, 0);
    });

    const shorter = URL.createObjectURL(
      testPdf([{ box: "0 0 612 792", rotate: 0, text: "BT /F1 24 Tf 30 700 Td (Rebuilt) Tj ET" }]),
    );
    try {
      await screen.rerender(viewer(4, "restore:a", shorter));
      await expect.element(screen.getByText("1 / 1 page")).toBeVisible();
      await vi.waitFor(() => expect(region().scrollTop).toBeGreaterThan(0));
    } finally {
      URL.revokeObjectURL(shorter);
    }

    await screen.rerender(viewer(4, "restore:b"));
    await expect.element(screen.getByText("1 / 2 pages")).toBeVisible();
    await expect.element(screen.getByText("Fit width")).toBeVisible();
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("collects PDF messages and hands them to the chat as notes", async () => {
  setup(0);
  const url = URL.createObjectURL(testPdf());
  const addNotes = vi.fn<(records: ReadonlyArray<PdfNoteContextRecord>) => void>();
  const sendNotes = vi
    .fn<(records: ReadonlyArray<PdfNoteContextRecord>) => Promise<void>>()
    .mockResolvedValue();
  const threadRef = {
    environmentId: EnvironmentId.make("review-test"),
    threadId: ThreadId.make(randomUUID()),
  };
  try {
    await using screen = await render(
      <PdfCommentChatContext value={{ threadRef, addNotes, sendNotes }}>
        <div style={{ width: 700, height: 600, display: "flex" }}>
          <PdfViewer
            src={url}
            title="paper.pdf"
            documentId="/work/paper.pdf"
            threadRef={threadRef}
          />
        </div>
      </PdfCommentChatContext>,
    );
    await vi.waitFor(() => expect(screen.container.querySelector("canvas")).not.toBeNull());
    if (
      screen
        .getByRole("button", { name: "PDF comments", exact: true })
        .element()
        .getAttribute("aria-pressed") !== "true"
    ) {
      await screen.getByRole("button", { name: "PDF comments", exact: true }).click();
    }
    const canvas = screen.container.querySelector("canvas")!;
    await vi.waitFor(() =>
      expect(screen.container.querySelector("[data-pdf-text-layer] span")).not.toBeNull(),
    );
    await act(async () => {
      const text = screen.container.querySelector("[data-pdf-text-layer] span")!;
      const range = document.createRange();
      range.selectNodeContents(text);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
      const rect = canvas.getBoundingClientRect();
      canvas.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          button: 0,
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2,
        }),
      );
    });
    await screen.getByRole("textbox", { name: "PDF note", exact: true }).click();
    expect(screen.container.querySelector("[data-pdf-comment-selection]")).not.toBeNull();
    expect(screen.container.querySelector("button[data-pdf-comment-mark]")).toBeNull();
    await screen
      .getByRole("textbox", { name: "PDF note", exact: true })
      .fill("Explain this result");
    expect(screen.container.querySelector("[data-pdf-comment-selection]")).toBeNull();

    const addButton = (count: number) =>
      screen.getByRole("button", { name: `Add ${count} note(s) to the prompt`, exact: true });
    await screen.getByRole("button", { name: "Message: Explain this result", exact: true }).click();
    await expect
      .element(screen.getByRole("button", { name: "Edit message", exact: true }))
      .toBeVisible();
    await screen.getByRole("textbox", { name: "PDF note", exact: true }).click();
    await expect
      .element(screen.getByRole("button", { name: "Edit message", exact: true }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Message: Explain this result", exact: true }).click();
    await screen.getByRole("button", { name: "Edit message", exact: true }).click();
    await screen.getByRole("textbox", { name: "PDF note", exact: true }).fill("Revised feedback");
    await expect.element(addButton(1)).toBeEnabled();
    await screen.getByRole("button", { name: "Message: Revised feedback", exact: true }).click();
    await screen.getByRole("button", { name: "Delete message", exact: true }).click();
    await expect.element(addButton(0)).toBeDisabled();
    await screen.getByRole("textbox", { name: "PDF note", exact: true }).fill("Final feedback");
    await addButton(1).click();
    await expect.element(addButton(0)).toBeDisabled();
    expect(screen.container.querySelector("button[data-pdf-comment-mark]")).toBeNull();
    expect(addNotes).toHaveBeenCalledTimes(1);
    expect(addNotes.mock.calls[0]![0]).toEqual([
      expect.objectContaining({
        kind: "pdf-note",
        note: "message",
        path: "/work/paper.pdf",
        page: 1,
        text: "Final feedback",
        label: "p. 1: Final feedback",
      }),
    ]);

    // Enter sends the next note to the chat at once, as a message.
    await screen.getByRole("textbox", { name: "PDF note", exact: true }).fill("Send this now");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(sendNotes).toHaveBeenCalledTimes(1));
    expect(sendNotes.mock.calls[0]![0]).toEqual([
      expect.objectContaining({ note: "message", text: "Send this now" }),
    ]);
    expect(addNotes).toHaveBeenCalledTimes(1);
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("quotes a touch selection as far as its handles extended it", async () => {
  setup(0);
  const url = URL.createObjectURL(testPdf());
  const addNotes = vi.fn<(records: ReadonlyArray<PdfNoteContextRecord>) => void>();
  const threadRef = {
    environmentId: EnvironmentId.make("review-test"),
    threadId: ThreadId.make(randomUUID()),
  };
  try {
    await using screen = await render(
      <PdfCommentChatContext value={{ threadRef, addNotes }}>
        <div style={{ width: 700, height: 600, display: "flex" }}>
          <PdfViewer
            src={url}
            title="paper.pdf"
            documentId="/work/paper.pdf"
            threadRef={threadRef}
          />
        </div>
      </PdfCommentChatContext>,
    );
    await vi.waitFor(() => expect(screen.container.querySelector("canvas")).not.toBeNull());
    if (
      screen
        .getByRole("button", { name: "PDF comments", exact: true })
        .element()
        .getAttribute("aria-pressed") !== "true"
    ) {
      await screen.getByRole("button", { name: "PDF comments", exact: true }).click();
    }
    const canvas = screen.container.querySelector("canvas")!;
    const spans = await vi.waitFor(() => {
      const found = screen.container.querySelectorAll(
        '[data-pdf-page="1"] [data-pdf-text-layer] span',
      );
      expect(found.length).toBeGreaterThan(1);
      return found;
    });
    // A long press selects one word and ends with a pointerup on the page.
    await act(async () => {
      const rect = canvas.getBoundingClientRect();
      const touch = { bubbles: true, button: 0, pointerType: "touch" };
      canvas.dispatchEvent(new PointerEvent("pointerdown", touch));
      const range = document.createRange();
      range.selectNodeContents(spans[0]!);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
      canvas.dispatchEvent(
        new PointerEvent("pointerup", {
          ...touch,
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2,
        }),
      );
    });
    // The selection handles then extend it, which sends the page no pointer events.
    await act(async () => {
      window.getSelection()!.extend(spans[1]!.firstChild!, spans[1]!.textContent!.length);
    });
    await vi.waitFor(() => expect(window.getSelection()!.toString()).toBe("Quarterly outlook"));
    await screen.getByRole("textbox", { name: "PDF note", exact: true }).fill("Whole title");
    await screen.getByRole("button", { name: "Add 1 note(s) to the prompt", exact: true }).click();
    await vi.waitFor(() => expect(addNotes).toHaveBeenCalledTimes(1));
    expect(addNotes.mock.calls[0]![0]).toEqual([
      expect.objectContaining({ quote: "Quarterly outlook", text: "Whole title" }),
    ]);
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("saves comments in the notes file, sends the edited one to the agent, and converts kinds", async () => {
  setup(0);
  const url = URL.createObjectURL(testPdf());
  const addNotes = vi.fn<(records: ReadonlyArray<PdfNoteContextRecord>) => void>();
  const threadRef = {
    environmentId: EnvironmentId.make("comment-test"),
    threadId: ThreadId.make(randomUUID()),
  };
  let file: string | null = null;
  const notesStore = {
    key: `notes:${randomUUID()}`,
    pdfPath: "/work/paper.pdf",
    notesPath: "/work/paper.pdf.notes.json",
    read: async () => file,
    write: vi.fn(async (contents: string) => {
      file = contents;
    }),
    remove: vi.fn(async () => {
      file = null;
    }),
  };
  const savedComments = () =>
    (JSON.parse(file ?? '{"notes":[]}') as { notes: { comment: string }[] }).notes.map(
      (note) => note.comment,
    );
  try {
    await using screen = await render(
      <PdfCommentChatContext value={{ threadRef, addNotes }}>
        <div style={{ width: 700, height: 600, display: "flex" }}>
          <PdfViewer
            src={url}
            title="paper.pdf"
            documentId="/work/paper.pdf"
            threadRef={threadRef}
            notesStore={notesStore}
          />
        </div>
      </PdfCommentChatContext>,
    );
    await vi.waitFor(() => expect(screen.container.querySelector("canvas")).not.toBeNull());
    if (
      screen
        .getByRole("button", { name: "PDF comments", exact: true })
        .element()
        .getAttribute("aria-pressed") !== "true"
    ) {
      await screen.getByRole("button", { name: "PDF comments", exact: true }).click();
    }
    const canvas = screen.container.querySelector("canvas")!;
    await vi.waitFor(() =>
      expect(screen.container.querySelector("[data-pdf-text-layer] span")).not.toBeNull(),
    );
    await act(async () => {
      const text = screen.container.querySelector("[data-pdf-text-layer] span")!;
      const range = document.createRange();
      range.selectNodeContents(text);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
      const rect = canvas.getBoundingClientRect();
      canvas.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          button: 0,
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2,
        }),
      );
    });
    const sendButton = (count: number) =>
      screen.getByRole("button", { name: `Add ${count} note(s) to the prompt`, exact: true });
    const commentToggle = () =>
      screen.getByRole("button", { name: "Save as comment", exact: true });
    await screen.getByRole("textbox", { name: "PDF note", exact: true }).fill("Keep this");
    // A message turned into a comment is saved; the comment being edited goes with Send.
    await commentToggle().click();
    await vi.waitFor(() => expect(savedComments()).toEqual(["Keep this"]));
    await expect.element(commentToggle()).toHaveAttribute("aria-pressed", "true");
    await expect.element(sendButton(1)).toBeEnabled();
    expect(
      screen.container.querySelector('button[data-pdf-comment-mark][data-kind="comment"]'),
    ).not.toBeNull();
    // With a saved comment, Export asks whether to embed it as a PDF annotation.
    await screen.getByRole("button", { name: "Export PDF", exact: true }).click();
    await expect
      .element(screen.getByRole("checkbox", { name: "Embed comments as PDF annotations" }))
      .toBeChecked();
    await expect.element(screen.getByText("Embed 1 comment as PDF annotations")).toBeVisible();
    await screen.getByRole("button", { name: "Cancel", exact: true }).click();

    await screen.getByRole("textbox", { name: "PDF note", exact: true }).fill("Keep this, revised");
    await vi.waitFor(() => expect(savedComments()).toEqual(["Keep this, revised"]));

    await sendButton(1).click();
    expect(addNotes).toHaveBeenCalledTimes(1);
    expect(addNotes.mock.calls[0]![0]).toEqual([
      expect.objectContaining({
        note: "comment",
        notesFile: "/work/paper.pdf.notes.json",
        text: "Keep this, revised",
      }),
    ]);
    expect(savedComments()).toEqual(["Keep this, revised"]);

    // Turning Comment off makes it a message again, gone from the notes file.
    await commentToggle().click();
    await expect.element(commentToggle()).toHaveAttribute("aria-pressed", "false");
    await vi.waitFor(() => expect(file).toBeNull());
    await expect.element(sendButton(1)).toBeEnabled();
    await screen.getByRole("button", { name: "Message: Keep this, revised", exact: true }).click();
    await screen.getByRole("button", { name: "Delete message", exact: true }).click();
    await expect.element(sendButton(0)).toBeDisabled();
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("shows comments other readers embedded and imports them into the notes file", async () => {
  setup(0);
  const { PDFDocument, PDFHexString, StandardFonts } = await import("pdf-lib");
  const source = await PDFDocument.create();
  const page = source.addPage([600, 800]);
  page.drawText("Reviewed claim", {
    x: 60,
    y: 700,
    size: 24,
    font: await source.embedFont(StandardFonts.Helvetica),
  });
  page.node.addAnnot(
    source.context.register(
      source.context.obj({
        Type: "Annot",
        Subtype: "Highlight",
        Rect: [60, 690, 300, 725],
        QuadPoints: [60, 725, 300, 725, 60, 690, 300, 690],
        Contents: PDFHexString.fromText("Needs a citation"),
        T: PDFHexString.fromText("Reviewer 2"),
        C: [1, 1, 0],
      }),
    ),
  );
  const url = URL.createObjectURL(
    new Blob([(await source.save()).slice()], { type: "application/pdf" }),
  );
  const threadRef = {
    environmentId: EnvironmentId.make("import-test"),
    threadId: ThreadId.make(randomUUID()),
  };
  let file: string | null = null;
  const notesStore = {
    key: `notes:${randomUUID()}`,
    pdfPath: "/work/reviewed.pdf",
    notesPath: "/work/reviewed.pdf.notes.json",
    read: async () => file,
    write: async (contents: string) => {
      file = contents;
    },
    remove: async () => {
      file = null;
    },
  };
  try {
    await using screen = await render(
      <PdfCommentChatContext value={{ threadRef, addNotes: () => {} }}>
        <div style={{ width: 700, height: 600, display: "flex" }}>
          <PdfViewer
            src={url}
            title="reviewed.pdf"
            documentId="/work/reviewed.pdf"
            threadRef={threadRef}
            notesStore={notesStore}
          />
        </div>
      </PdfCommentChatContext>,
    );
    await vi.waitFor(() => expect(screen.container.querySelector("canvas")).not.toBeNull());
    if (
      screen
        .getByRole("button", { name: "PDF comments", exact: true })
        .element()
        .getAttribute("aria-pressed") !== "true"
    ) {
      await screen.getByRole("button", { name: "PDF comments", exact: true }).click();
    }
    await expect
      .element(screen.getByRole("button", { name: "Import 1 embedded PDF comment", exact: true }))
      .toBeEnabled();
    await screen
      .getByRole("button", { name: "PDF comment: Needs a citation", exact: true })
      .click();
    await expect
      .element(screen.getByText("Embedded in the PDF by Reviewer 2, not imported"))
      .toBeVisible();
    await screen.getByRole("button", { name: "Import comment", exact: true }).click();
    await vi.waitFor(() =>
      expect(JSON.parse(file ?? "{}").notes).toEqual([
        expect.objectContaining({
          page: 1,
          comment: "Needs a citation",
          quote: "Reviewed claim",
          author: "Reviewer 2",
        }),
      ]),
    );
    await expect
      .element(screen.getByRole("button", { name: "Comment: Needs a citation", exact: true }))
      .toBeInTheDocument();
    expect(
      screen.container.querySelector('button[data-pdf-comment-mark][data-kind="embedded"]'),
    ).toBeNull();
    await expect
      .element(
        screen.getByRole("button", { name: "No embedded PDF comments to import", exact: true }),
      )
      .toBeDisabled();
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("resolves a Ctrl-click through SyncTeX using page coordinates at the displayed zoom", async () => {
  setup(0);
  const bytes = await testPdf().arrayBuffer();
  using request = vi
    .spyOn(window, "fetch")
    .mockImplementation(async (url) =>
      String(url).includes("/api/synctex/inverse")
        ? new Response(JSON.stringify({ path: "/work/paper.tex", line: 42 }))
        : new Response(bytes),
    );
  using open = vi.spyOn(useRightPanelStore.getState(), "openFile").mockImplementation(() => {});
  const threadRef = {
    environmentId: EnvironmentId.make("synctex-test"),
    threadId: ThreadId.make("source"),
  };
  await using screen = await render(
    <div style={{ width: 700, height: 600, display: "flex" }}>
      <PdfViewer
        src={`${location.origin}/api/assets/paper.pdf`}
        title="source.pdf"
        threadRef={threadRef}
      />
    </div>,
  );
  await vi.waitFor(() => expect(screen.container.querySelector("canvas")).not.toBeNull());
  const canvas = screen.container.querySelector("canvas")!;
  await act(async () => {
    const rect = canvas.getBoundingClientRect();
    canvas.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        button: 0,
        ctrlKey: true,
        clientX: rect.left + rect.width / 4,
        clientY: rect.top + rect.height / 2,
      }),
    );
  });
  await vi.waitFor(() => expect(open).toHaveBeenCalledWith(threadRef, "/work/paper.tex", 42));
  const call = request.mock.calls.find(([url]) => String(url).includes("/api/synctex/inverse"))!;
  expect(JSON.parse(String(call[1]?.body))).toEqual({
    assetUrl: `${location.origin}/api/assets/paper.pdf`,
    page: 1,
    fx: 0.25,
    fy: 0.5,
  });
});

it("retains the reading position while its mounted PDF tab is hidden", async () => {
  setup(0);
  const url = URL.createObjectURL(testPdf());
  const view = (hidden: boolean) => (
    <div style={{ display: hidden ? "none" : "flex", width: 500, height: 300 }}>
      <PdfViewer src={url} title="Background PDF" />
    </div>
  );
  try {
    await using screen = await render(view(false));
    await expect.element(screen.getByText("1 / 2 pages")).toBeVisible();
    await screen.getByRole("button", { name: "Next page", exact: true }).click();
    await expect.element(screen.getByText("2 / 2 pages")).toBeVisible();
    const region = screen.getByRole("region", { name: "Background PDF" }).element();
    const top = region.scrollTop;
    const canvas = region.querySelector("canvas")!;
    const canvasWidth = canvas.width;
    let hidden!: () => void;
    const observed = new Promise<void>((resolve) => {
      hidden = resolve;
    });
    const observer = new ResizeObserver((entries) => {
      if (entries.some((entry) => entry.contentRect.width === 0)) hidden();
    });
    observer.observe(region);
    try {
      await screen.rerender(view(true));
      await act(async () => {
        await observed;
      });
      expect(canvas.width).toBe(canvasWidth);
      await screen.rerender(view(false));
      await expect.element(screen.getByText("2 / 2 pages")).toBeVisible();
      await vi.waitFor(() => expect(region.scrollTop).toBeCloseTo(top, 0));
    } finally {
      observer.disconnect();
    }
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("zooms with a trackpad pinch and a two-finger touch pinch", async () => {
  const url = URL.createObjectURL(testPdf());
  try {
    const container = document.createElement("div");
    container.style.cssText = "display:flex;width:500px;height:600px";
    await using screen = await render(<PdfViewer src={url} title="Planning PDF" />, {
      container,
    });
    await expect.element(screen.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
    const region = screen.container.querySelector<HTMLElement>('[role="region"]')!;
    await expect.element(screen.getByText("Fit width")).toBeVisible();

    const wheel = new WheelEvent("wheel", {
      ctrlKey: true,
      deltaY: -30,
      bubbles: true,
      cancelable: true,
    });
    region.dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(screen.container.textContent).not.toContain("Fit width"));
    const percent = () => Number(/(\d+)%/.exec(screen.container.textContent ?? "")?.[1]);
    const afterWheel = percent();
    expect(afterWheel).toBeGreaterThan(100);

    const touch = (x: number, y: number, id: number) =>
      new Touch({ identifier: id, target: region, clientX: x, clientY: y });
    const send = (type: string, fingers: number) =>
      region.dispatchEvent(
        new TouchEvent(type, {
          touches: [touch(100, 100, 1), touch(100 + fingers, 100, 2)],
          bubbles: true,
          cancelable: true,
        }),
      );
    send("touchstart", 100);
    send("touchmove", 50);
    await vi.waitFor(() => expect(percent()).toBeLessThan(afterWheel));
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("follows links inside the PDF and goes back to where the reader was", async () => {
  const { PDFDocument, PDFName, PDFString } = await import("pdf-lib");
  const source = await PDFDocument.create();
  const pages = [0, 1, 2].map(() => source.addPage([600, 800]));
  const target = pages[2]!.ref;
  source.catalog.set(
    PDFName.of("Dests"),
    source.context.obj({ figure: [target, PDFName.of("XYZ"), 0, 400, null] }),
  );
  const link = (rect: number[], extra: Record<string, unknown>) =>
    source.context.register(
      source.context.obj({
        Type: "Annot",
        Subtype: "Link",
        Rect: rect,
        Border: [0, 0, 0],
        ...extra,
      }),
    );
  pages[0]!.node.addAnnot(link([50, 700, 250, 750], { Dest: [target, PDFName.of("Fit")] }));
  pages[0]!.node.addAnnot(link([50, 600, 250, 650], { Dest: PDFString.of("figure") }));
  pages[0]!.node.addAnnot(
    link([50, 500, 250, 550], {
      A: source.context.obj({ S: "URI", URI: PDFString.of("https://example.org/paper") }),
    }),
  );
  const url = URL.createObjectURL(
    new Blob([(await source.save()).slice()], { type: "application/pdf" }),
  );
  try {
    await using screen = await render(
      <div className="flex h-[400px] w-[320px]">
        <PdfViewer src={url} title="Linked PDF" />
      </div>,
    );
    await expect.element(screen.getByText("1 / 3 pages"), { timeout: 10_000 }).toBeVisible();
    const back = screen.getByRole("button", { name: "Back", exact: true });
    await expect.element(back).toBeDisabled();
    await expect
      .element(screen.getByRole("link", { name: "https://example.org/paper" }))
      .toHaveAttribute("target", "_blank");
    const region = screen.container.querySelector<HTMLElement>('[role="region"]')!;

    // Pages remount as they scroll in and out, so the links are looked up each time.
    const links = () =>
      vi.waitFor(() => {
        const found = region.querySelectorAll<HTMLButtonElement>(
          '[data-pdf-page="1"] button[data-pdf-link]',
        );
        expect(found).toHaveLength(2);
        return Array.from(found).sort(
          (a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top,
        );
      });
    (await links())[0]!.click();
    await expect.element(screen.getByText("3 / 3 pages")).toBeVisible();
    const pageTop = region.scrollTop;
    await screen.getByRole("button", { name: /^Back to where you followed the link/ }).click();
    await expect.element(screen.getByText("1 / 3 pages")).toBeVisible();
    expect(region.scrollTop).toBe(0);

    // The named destination lands halfway down the last page, below its top.
    (await links())[1]!.click();
    await expect.element(screen.getByText("3 / 3 pages")).toBeVisible();
    expect(region.scrollTop).toBeGreaterThan(pageTop);
    // A mouse's thumb Back button goes back in the PDF, not in T3's history, while there is
    // a jump to undo; then it is left to T3.
    const thumb = (type: string) => {
      const event = new MouseEvent(type, { button: 3, bubbles: true, cancelable: true });
      region.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(thumb("mousedown")).toBe(true);
    expect(thumb("mouseup")).toBe(true);
    await expect.element(screen.getByText("1 / 3 pages")).toBeVisible();
    await expect.element(back).toBeDisabled();
    expect(thumb("mouseup")).toBe(false);

    (await links())[0]!.click();
    await expect.element(screen.getByText("3 / 3 pages")).toBeVisible();
    const key = (init: KeyboardEventInit) => {
      const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
      region.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(key({ key: "ArrowLeft", altKey: true })).toBe(true);
    await expect.element(screen.getByText("1 / 3 pages")).toBeVisible();
    expect(key({ key: "ArrowLeft", altKey: true })).toBe(false);
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("covers the text layer with an end-of-content block only while a selection is dragged", async () => {
  const url = URL.createObjectURL(testPdf());
  try {
    await using screen = await render(
      <div className="flex h-[400px] w-[500px]">
        <PdfViewer src={url} title="Selected PDF" />
      </div>,
    );
    await expect.element(screen.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
    const layer = await vi.waitFor(() => {
      const found = screen.container.querySelector<HTMLElement>("[data-pdf-text-layer]");
      expect(found?.lastElementChild?.className).toBe("endOfContent");
      return found!;
    });
    const end = layer.lastElementChild as HTMLElement;
    const page = layer.getBoundingClientRect();
    // Resting below the page, it takes no hits; pressed, it spans the layer.
    expect(end.getBoundingClientRect().top).toBeGreaterThanOrEqual(page.bottom - 1);
    const range = document.createRange();
    range.selectNodeContents(layer.querySelector("span")!);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    await vi.waitFor(() => expect(layer.hasAttribute("data-selecting")).toBe(true));
    expect(end.getBoundingClientRect().top).toBeCloseTo(page.top, 0);
    expect(end.getBoundingClientRect().height).toBeCloseTo(page.height, 0);
    document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    expect(layer.hasAttribute("data-selecting")).toBe(false);
    window.getSelection()!.removeAllRanges();
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("selects text by dragging across it, also into the gap beside it", async () => {
  const url = URL.createObjectURL(testPdf());
  try {
    await using screen = await render(
      <div className="flex h-[400px] w-[500px]">
        <PdfViewer src={url} title="Dragged PDF" />
      </div>,
    );
    await expect.element(screen.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
    const spans = await vi.waitFor(() => {
      const found = Array.from(
        screen.container.querySelectorAll<HTMLElement>(
          '[data-pdf-page="1"] [data-pdf-text-layer] span',
        ),
      ).filter((node) => node.textContent?.trim());
      expect(found.length).toBeGreaterThan(1);
      return found;
    });
    const first = spans[0]!.getBoundingClientRect();
    const last = spans.at(-1)!.getBoundingClientRect();
    const frame = window.frameElement?.getBoundingClientRect();
    const mouse = (type: "mousePressed" | "mouseMoved" | "mouseReleased", x: number, y: number) =>
      cdp().send("Input.dispatchMouseEvent", {
        type,
        x: x + (frame?.left ?? 0),
        y: y + (frame?.top ?? 0),
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
        clickCount: 1,
      });
    const y = first.top + first.height / 2;
    await mouse("mousePressed", first.left + 1, y);
    await mouse("mouseMoved", last.right - 5, y);
    // Mid-drag, the text still takes the pointer; only the empty page falls to the block.
    expect(document.elementFromPoint(first.left + 5, y)?.tagName).toBe("SPAN");
    expect(document.elementFromPoint(last.right + 30, y)?.className).toBe("endOfContent");
    // Past the end of the line, in the empty page beside the text.
    await mouse("mouseMoved", last.right + 30, y);
    await mouse("mouseReleased", last.right + 30, y);
    // The drag keeps its selection while the pointer is over the empty page beside the text.
    expect(window.getSelection()!.toString()).toMatch(/^Quarterly outloo/);
  } finally {
    URL.revokeObjectURL(url);
  }
});
