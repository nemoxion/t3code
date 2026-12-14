import { PdfCommentMark } from "./PdfCommentMark";
import { PdfExportAction } from "./PdfExportAction";
import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useAtomValue } from "@effect/atom-react";
import { resolveShortcutCommand, shortcutLabelForCommand } from "~/keybindings";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useRightPanelStore } from "~/rightPanelStore";
import { usePdfReview } from "./usePdfReview";
import { mergePdfRects, type PdfAnchor, type PdfComment, type PdfNotesStore } from "./pdfReview";
import { isSamePdfComment, readEmbeddedPdfComments } from "./pdfEmbeddedComments";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { TextLayer, type PDFDocumentProxy } from "pdfjs-dist";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  MinusIcon,
  PlusIcon,
  ScanIcon,
  MoonIcon,
  MessageSquareIcon,
  ImportIcon,
  ArrowLeftIcon,
} from "lucide-react";
import { Input } from "~/components/ui/input";
import { observeResize } from "~/lib/observeResize";
import { FileSurfaceAction, FileSurfaceFailure, FileSurfaceLoading } from "./fileSurfaceChrome";
import { readBoundedDocument } from "./readBoundedDocument";
import { openPdf } from "./pdfDocument";
import { readPdfLinks, resolvePdfDestination, type PdfLink, type PdfTarget } from "./pdfLinks";
import {
  currentPdfPage,
  pdfFindIncludes,
  pdfFindMatchRanges,
  pdfPageOffsets,
  pdfPageScrollTop,
  pdfPageText,
  pdfPageWidth,
  pdfRestoredScrollTop,
  PDF_MAX_ZOOM,
  PDF_MIN_ZOOM,
  stepPdfZoom,
  visiblePdfPages,
} from "./pdfLayout";
import "./pdfViewer.css";

const decodeSource = Schema.decodeUnknownSync(
  Schema.Struct({ path: Schema.String, line: Schema.Number }),
);

const MAX_PAGES = 2000;
const MAX_FIND_TEXT = 4 * 1024 * 1024;

const MAX_POSITIONS = 50;
const MAX_HISTORY = 50;
type PdfPosition = PdfViewState & { width: number };
// Thread switches unmount the preview; retain only the most recent documents.
const positions = new Map<string, PdfPosition>();

export type PdfViewState = {
  page: number;
  offset: number;
  zoom: number | null;
  left: number;
};

/** A selection's text within one page, with its boxes as fractions of the page; empty unless both ends lie on it. */
function pageSelection(page: Element, selection: Selection | null) {
  const box = page.getBoundingClientRect();
  const text =
    selection?.anchorNode &&
    selection.focusNode &&
    page.contains(selection.anchorNode) &&
    page.contains(selection.focusNode)
      ? selection.toString().slice(0, 8000)
      : "";
  const rects =
    text && selection?.rangeCount
      ? Array.from(selection.getRangeAt(0).getClientRects())
          .filter((rect) => rect.width > 0 && rect.height > 0)
          .map((rect) => ({
            x: (rect.left - box.left) / box.width,
            y: (rect.top - box.top) / box.height,
            width: rect.width / box.width,
            height: rect.height / box.height,
          }))
      : [];
  return { text, rects: mergePdfRects(rects) };
}

function PdfPage(props: {
  document: PDFDocumentProxy;
  index: number;
  width: number;
  query: string;
  dark: boolean;
  onSize: (index: number, ratio: number) => void;
  onError: (error: string) => void;
  onLink: (link: PdfLink) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const { document: pdf, index, width, onSize, onError } = props;
  const [links, setLinks] = useState<{ pdf: PDFDocumentProxy; links: readonly PdfLink[] } | null>(
    null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reads the page's link annotations from the pdf.js document, which lives outside React.
  useEffect(() => {
    let cancelled = false;
    void pdf
      .getPage(index + 1)
      .then(readPdfLinks)
      .then(
        (found) => {
          if (!cancelled) setLinks({ pdf, links: found });
        },
        () => {},
      );
    return () => {
      cancelled = true;
    };
  }, [pdf, index]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Render the PDF page canvas and text layer, cancelling tasks and releasing pdf.js page resources on cleanup.
  useEffect(() => {
    let cancelled = false;
    let paint: ReturnType<Awaited<ReturnType<PDFDocumentProxy["getPage"]>>["render"]> | undefined;
    let layer: TextLayer | undefined;
    let buffer: HTMLCanvasElement | undefined;
    let loadedPage: Awaited<ReturnType<PDFDocumentProxy["getPage"]>> | undefined;
    void (async () => {
      const page = await pdf.getPage(index + 1);
      loadedPage = page;
      if (cancelled || !canvas.current || !text.current) {
        page.cleanup();
        return;
      }
      const natural = page.getViewport({ scale: 1 });
      onSize(index, natural.height / natural.width);
      const viewport = page.getViewport({ scale: width / natural.width });
      const ratio = Math.min(
        2,
        window.devicePixelRatio || 1,
        Math.sqrt((8 * 1024 * 1024) / (viewport.width * viewport.height)),
      );
      // Resizing a canvas clears it, so the page paints offscreen and is copied over in one step.
      buffer = document.createElement("canvas");
      buffer.width = Math.ceil(viewport.width * ratio);
      buffer.height = Math.ceil(viewport.height * ratio);
      paint = page.render({
        canvas: buffer,
        viewport,
        transform: [ratio, 0, 0, ratio, 0, 0],
        background: "white",
      });
      text.current.replaceChildren();
      text.current.style.setProperty("--total-scale-factor", String(viewport.scale));
      layer = new TextLayer({
        container: text.current,
        viewport,
        textContentSource: page.streamTextContent(),
      });
      await Promise.all([paint.promise, layer.render()]);
      if (!cancelled && text.current) {
        // As in pdf.js's viewer: while a selection is dragged, this block covers the layer, so
        // the gaps between columns and lines don't make the selection jump or leave stray bars.
        const end = document.createElement("div");
        end.className = "endOfContent";
        text.current.append(end);
      }
      const visible = canvas.current;
      if (!cancelled && visible) {
        visible.width = buffer.width;
        visible.height = buffer.height;
        visible.getContext("2d")?.drawImage(buffer, 0, 0);
      }
      buffer.width = 0;
    })().catch((cause: unknown) => {
      if (!cancelled)
        onError(cause instanceof Error ? cause.message : "This PDF page could not render.");
    });
    return () => {
      cancelled = true;
      paint?.cancel();
      layer?.cancel();
      if (buffer) buffer.width = 0;
      // Release operator lists when virtual pages leave the viewport.
      void Promise.allSettled([paint?.promise]).then(() => loadedPage?.cleanup());
    };
  }, [pdf, index, width, onSize, onError]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Marks the text layer as selecting while a selection runs through it, for the end-of-content block; set only once the selection exists, since the block would take the press itself.
  useEffect(() => {
    const node = text.current;
    if (!node) return;
    const update = () => {
      const selection = document.getSelection();
      const inside =
        !!selection &&
        !selection.isCollapsed &&
        selection.rangeCount > 0 &&
        selection.getRangeAt(0).intersectsNode(node);
      if (inside) node.setAttribute("data-selecting", "");
      else node.removeAttribute("data-selecting");
    };
    const stop = () => node.removeAttribute("data-selecting");
    document.addEventListener("selectionchange", update);
    document.addEventListener("pointerup", stop);
    window.addEventListener("blur", stop);
    return () => {
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("pointerup", stop);
      window.removeEventListener("blur", stop);
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Highlight pdf.js-owned text nodes and observe asynchronous text layer mutations for the current search query.
  useEffect(() => {
    const node = text.current;
    if (!node) return;
    const highlights = CSS.highlights;
    if (!highlights) return;
    const painted: Range[] = [];
    const clear = () => {
      for (const range of painted.splice(0)) highlights.get("pdf-find")?.delete(range);
    };
    const mark = () => {
      clear();
      const elements = Array.from(node.querySelectorAll('span[role="presentation"], br'));
      const ranges = pdfFindMatchRanges(
        elements.map((element) => (element.tagName === "BR" ? "\n" : (element.textContent ?? ""))),
        props.query,
      );
      if (!ranges.length) return;
      const set = highlights.get("pdf-find") ?? new Highlight();
      highlights.set("pdf-find", set);
      for (const { run, start, end } of ranges) {
        const text = elements[run]?.firstChild;
        if (!(text instanceof Text)) continue;
        const range = new Range();
        range.setStart(text, Math.min(start, text.length));
        range.setEnd(text, Math.min(end, text.length));
        set.add(range);
        painted.push(range);
      }
    };
    mark();
    const observer = new MutationObserver(mark);
    observer.observe(node, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      clear();
    };
  }, [props.query]);
  return (
    <>
      <canvas
        style={{ filter: props.dark ? DARK_PAGE_FILTER : undefined }}
        ref={canvas}
        aria-label={`Page ${index + 1}`}
        className="block h-full w-full"
      />
      <div ref={text} data-pdf-text-layer />
      {links?.pdf === pdf
        ? links.links.map((link) => {
            const style = {
              left: `${link.rect.x * 100}%`,
              top: `${link.rect.y * 100}%`,
              width: `${link.rect.width * 100}%`,
              height: `${link.rect.height * 100}%`,
            };
            return link.url ? (
              <a
                key={link.id}
                data-pdf-link
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={link.url}
                style={style}
              />
            ) : (
              <button
                key={link.id}
                type="button"
                data-pdf-link
                aria-label="Go to linked place"
                style={style}
                onClick={() => props.onLink(link)}
              />
            );
          })
        : null}
    </>
  );
}

// Soft dark reading: a partial inversion turns white pages dark gray (#1f1f1f) and black text
// light gray (#e0e0e0), easier on the eyes than pure black and white; hues keep their color.
const DARK_PAGE_FILTER = "invert(0.88) hue-rotate(180deg)";
const DARK_PAGE_BACKGROUND = "#1f1f1f";

export default function PdfViewer(props: {
  src: string;
  title: string;
  positionKey?: string;
  documentId?: string;
  threadRef?: ScopedThreadRef | undefined;
  /** The PDF's notes file, where saved comments live; without it only messages are possible. */
  notesStore?: PdfNotesStore | undefined;
  initialView?: PdfViewState;
  onViewChange?: (view: PdfViewState) => void;
}) {
  const [dark, setDark] = useLocalStorage("t3code:pdfjs-dark:v1", false, Schema.Boolean);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const searchingSource = useRef(false);
  const [savedPosition] = useState(() =>
    props.positionKey === undefined ? undefined : positions.get(props.positionKey),
  );
  const [initialView] = useState<PdfViewState>(
    () => savedPosition ?? props.initialView ?? { page: 0, offset: 0, zoom: null, left: 0 },
  );
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [embedded, setEmbedded] = useState<{
    pdf: PDFDocumentProxy;
    comments: readonly PdfComment[];
  } | null>(null);
  const embeddedComments = embedded && embedded.pdf === pdf ? embedded.comments : [];
  const review = usePdfReview(
    props.documentId ?? props.positionKey ?? props.title,
    props.threadRef,
    props.notesStore,
    embeddedComments,
  );
  const selectAnchor = useEffectEvent((anchor: PdfAnchor) => review.select(anchor));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- On touch, the system's selection handles extend a selection without sending the page pointer events, so the note follows the selection itself.
  useEffect(() => {
    if (!review.open) return;
    let touch = false;
    const press = (event: PointerEvent) => {
      touch = event.pointerType !== "mouse";
    };
    const change = () => {
      const selection = document.getSelection();
      const node = selection?.focusNode;
      const page = (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>(
        "[data-pdf-page]",
      );
      if (!touch || !selection || selection.isCollapsed || !page) return;
      const { text, rects } = pageSelection(page, selection);
      const end = rects.at(-1);
      if (!end) return;
      selectAnchor({
        page: Number(page.dataset.pdfPage),
        fx: end.x + end.width,
        fy: end.y + end.height / 2,
        text,
        rects,
      });
    };
    document.addEventListener("pointerdown", press, true);
    document.addEventListener("selectionchange", change);
    return () => {
      document.removeEventListener("pointerdown", press, true);
      document.removeEventListener("selectionchange", change);
    };
  }, [review.open]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the comments other readers embedded in the loaded pdf.js document, which lives outside React.
  useEffect(() => {
    if (!pdf) return;
    const controller = new AbortController();
    readEmbeddedPdfComments(pdf, controller.signal).then(
      (comments) => {
        if (!controller.signal.aborted) setEmbedded({ pdf, comments });
      },
      () => {},
    );
    return () => controller.abort();
  }, [pdf]);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [ratios, setRatios] = useState<readonly number[]>([]);
  const [zoom, setZoom] = useState(initialView.zoom);
  const [pageWidth, setPageWidth] = useState(612);
  const [viewport, setViewport] = useState({ width: 600, height: 800 });
  const [scrollTop, setScrollTop] = useState(0);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<number[]>([]);
  const [finding, setFinding] = useState(false);
  const [findError, setFindError] = useState<string | null>(null);
  const [match, setMatch] = useState(0);
  const scroll = useRef<HTMLDivElement>(null);
  const find = useRef<HTMLInputElement>(null);
  const zoomAnchor = useRef<{ page: number; offset: number; width: number } | null>(null);
  const initialPage = initialView.page;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own the PDF fetch, load timeout, and pdf.js document task across source changes, retries, and unmounts.
  useEffect(() => {
    const controller = new AbortController();
    let disposed = false;
    let task: ReturnType<typeof openPdf> | undefined;
    const timeout = setTimeout(() => {
      setError("This PDF took too long to load. Try again.");
      controller.abort();
      void task?.destroy();
    }, 30_000);
    void readBoundedDocument(
      props.src,
      controller.signal,
      50 * 1024 * 1024,
      revision > 0 ? "reload" : "default",
    )
      .then(async (bytes) => {
        controller.signal.throwIfAborted();
        task = openPdf(bytes);
        const document = await task.promise;
        if (document.numPages > MAX_PAGES)
          throw new Error("Preview limited to 2,000 pages. Save this PDF to read it in full.");
        const first = (await document.getPage(1)).getViewport({ scale: 1 });
        const sizes = await Promise.all(
          Array.from({ length: Math.min(initialPage + 1, document.numPages) }, async (_, index) => {
            const size = (await document.getPage(index + 1)).getViewport({ scale: 1 });
            return size.height / size.width;
          }),
        );
        if (controller.signal.aborted) return;
        setPageWidth(first.width);
        setRatios(
          Array.from(
            { length: document.numPages },
            (_, index) => sizes[index] ?? first.height / first.width,
          ),
        );
        setPdf(document);
      })
      .catch((cause: unknown) => {
        if (!disposed && !controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : "Unable to open PDF.");
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      disposed = true;
      controller.abort();
      clearTimeout(timeout);
      void task?.destroy();
    };
  }, [props.src, revision, initialPage]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Measure the PDF viewport before paint and observe resizes for fit-width sizing and visible-page selection.
  useLayoutEffect(() => {
    const node = scroll.current;
    if (!node) return;
    const update = () => {
      // Background tabs have no layout; retain their last visible page geometry.
      if (node.clientWidth === 0 || node.clientHeight === 0) return;
      setViewport({ width: node.clientWidth, height: node.clientHeight });
    };
    update();
    return observeResize(node, update);
  }, []);
  const { scale, width } = pdfPageWidth(viewport.width, pageWidth, zoom);
  const offsets = pdfPageOffsets(ratios, width);
  const current = currentPdfPage(offsets, ratios.length, scrollTop);
  const visible = visiblePdfPages(ratios, offsets, scrollTop, viewport.height);
  // Stable callbacks let page canvases survive scroll and find updates.
  const [onSize] = useState(
    () => (index: number, ratio: number) =>
      setRatios((old) =>
        old[index] === ratio ? old : old.map((value, i) => (i === index ? ratio : value)),
      ),
  );
  const jumpToPage = useEffectEvent((index: number) => {
    scroll.current?.scrollTo({ top: pdfPageScrollTop(offsets, index) });
  });
  const saveView = (node: HTMLDivElement, notify = true) => {
    const page = currentPdfPage(offsets, ratios.length, node.scrollTop);
    if (!pdf || node.clientWidth === 0 || node.clientHeight === 0) return;
    const view = {
      page,
      offset: Math.max(0, node.scrollTop - (offsets[page]! - 16)),
      zoom,
      left: node.scrollLeft,
    };
    if (notify) props.onViewChange?.(view);
    if (props.positionKey !== undefined) {
      positions.delete(props.positionKey);
      positions.set(props.positionKey, { ...view, width });
      const oldest = positions.keys().next();
      if (positions.size > MAX_POSITIONS && !oldest.done) positions.delete(oldest.value);
    }
  };
  const restoreView = useEffectEvent(() => {
    const node = scroll.current;
    if (!pdf || !node) return;
    node.scrollTo({
      top: pdfRestoredScrollTop(ratios, width, initialView, savedPosition?.width),
      left: initialView.left,
    });
    setScrollTop(node.scrollTop);
    saveView(node);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Restore the saved PDF scroll position after the loaded document's page layout commits.
  useLayoutEffect(() => {
    if (pdf) restoreView();
  }, [pdf]);
  const showPage = (index: number) => {
    scroll.current?.scrollTo({ top: pdfPageScrollTop(offsets, index) });
  };
  // Places left by following links, newest last; offsets are per pixel of page width, so they
  // survive zoom changes.
  const [history, setHistory] = useState<readonly { page: number; offset: number; left: number }[]>(
    [],
  );
  const goTo = (target: PdfTarget) => {
    const node = scroll.current;
    if (!node || target.page >= ratios.length) return;
    const page = currentPdfPage(offsets, ratios.length, node.scrollTop);
    const here = {
      page,
      offset: (node.scrollTop - (offsets[page]! - 16)) / width,
      left: node.scrollLeft,
    };
    setHistory((old) => [...old.slice(-(MAX_HISTORY - 1)), here]);
    node.scrollTo({
      top: Math.max(0, offsets[target.page]! + (target.y ?? 0) * width * ratios[target.page]! - 16),
    });
  };
  const goBack = () => {
    const place = history.at(-1);
    if (!place) return;
    setHistory(history.slice(0, -1));
    scroll.current?.scrollTo({
      top: offsets[place.page]! - 16 + place.offset * width,
      left: place.left,
    });
  };
  // T3's own Back (its shortcut, a mouse's thumb button) goes back in the PDF first while it
  // has link jumps to undo; after that, they reach T3's history as usual.
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const backShortcut = shortcutLabelForCommand(keybindings, "navigation.back", {
    platform: navigator.platform,
  });
  const isBack = (event: KeyboardEvent) =>
    (event.altKey && !event.ctrlKey && !event.metaKey && event.key === "ArrowLeft") ||
    resolveShortcutCommand(event, keybindings, { platform: navigator.platform }) ===
      "navigation.back";
  const followLink = (link: PdfLink) => {
    if (!pdf) return;
    if (link.dest) {
      void resolvePdfDestination(pdf, link.dest).then(
        (target) => {
          if (target) goTo(target);
        },
        () => {},
      );
      return;
    }
    const pages = pdf.numPages;
    switch (link.action) {
      case "GoBack":
        goBack();
        return;
      case "FirstPage":
        goTo({ page: 0, y: null });
        return;
      case "LastPage":
        goTo({ page: pages - 1, y: null });
        return;
      case "NextPage":
        if (current + 1 < pages) goTo({ page: current + 1, y: null });
        return;
      case "PrevPage":
        if (current > 0) goTo({ page: current - 1, y: null });
        return;
    }
  };
  // Pages keep their canvases while the layout changes, so they get one stable link handler.
  const onLink = useStableCallback(followLink);
  const changeZoom = (value: number | null) => {
    zoomAnchor.current = {
      page: current,
      offset: (scroll.current?.scrollTop ?? 0) - (offsets[current]! - 16),
      width,
    };
    setZoom(value);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Restore the DOM scroll anchor after the new zoom width has committed to page layout.
  useLayoutEffect(() => {
    const anchor = zoomAnchor.current;
    zoomAnchor.current = null;
    const node = scroll.current;
    if (!node || !pdf) return;
    if (anchor && anchor.width !== width) {
      node.scrollTo({
        top: offsets[anchor.page]! - 16 + (anchor.offset * width) / anchor.width,
      });
    }
    saveView(node, anchor !== null);
  });
  const zoomGesture = useRef({ scale, changeZoom });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Hands the committed zoom and handler to native pinch listeners that outlive a render.
  useEffect(() => {
    zoomGesture.current = { scale, changeZoom };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Touch pinch and ctrl+wheel (trackpad pinch) need non-passive native listeners to stop the browser zooming the page.
  useEffect(() => {
    const node = scroll.current;
    if (!node) return;
    const clamp = (value: number) => Math.min(PDF_MAX_ZOOM, Math.max(PDF_MIN_ZOOM, value));
    const spread = (touches: TouchList) =>
      Math.hypot(
        touches[0]!.clientX - touches[1]!.clientX,
        touches[0]!.clientY - touches[1]!.clientY,
      );
    let start: { distance: number; scale: number } | null = null;
    const onTouchStart = (event: TouchEvent) => {
      start =
        event.touches.length === 2
          ? { distance: spread(event.touches), scale: zoomGesture.current.scale }
          : null;
    };
    const onTouchMove = (event: TouchEvent) => {
      if (!start || event.touches.length !== 2 || start.distance === 0) return;
      event.preventDefault();
      zoomGesture.current.changeZoom(clamp(start.scale * (spread(event.touches) / start.distance)));
    };
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const { scale: current, changeZoom: apply } = zoomGesture.current;
      apply(clamp(current * Math.exp(-event.deltaY * 0.01)));
    };
    const end = () => {
      start = null;
    };
    node.addEventListener("touchstart", onTouchStart, { passive: true });
    node.addEventListener("touchmove", onTouchMove, { passive: false });
    node.addEventListener("touchend", end);
    node.addEventListener("touchcancel", end);
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      node.removeEventListener("touchstart", onTouchStart);
      node.removeEventListener("touchmove", onTouchMove);
      node.removeEventListener("touchend", end);
      node.removeEventListener("touchcancel", end);
      node.removeEventListener("wheel", onWheel);
    };
  }, [scroll, zoomGesture]);
  const firstMatch = matches[0];
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scroll to the first asynchronous search result after its measured page offsets have committed.
  useLayoutEffect(() => {
    if (firstMatch !== undefined) jumpToPage(firstMatch);
  }, [firstMatch]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Debounce pdf.js text extraction and cancel obsolete searches when the query or document changes.
  useEffect(() => {
    if (!pdf || !query.trim()) {
      // oxlint-disable-next-line react/set-state-in-effect -- A blank query cancels the previous search.
      setFinding(false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setFinding(true);
      setFindError(null);
      setMatches([]);
      setMatch(0);
      void (async () => {
        const found: number[] = [];
        const sizes: number[] = [];
        let size = 0;
        for (let index = 0; index < pdf.numPages; index++) {
          const page = await pdf.getPage(index + 1);
          const pageSize = page.getViewport({ scale: 1 });
          sizes.push(pageSize.height / pageSize.width);
          const content = await page.getTextContent();
          if (cancelled) return;
          const text = pdfPageText(content.items);
          size += text.length;
          if (size > MAX_FIND_TEXT)
            throw new Error(
              "This PDF has too much text to search. Save it to search in another app.",
            );
          if (!pdfFindIncludes(text, query)) continue;
          found.push(index);
          if (found.length > 1) continue;
          // Pages up to the first hit are measured, so its jump lands before the scan finishes.
          setRatios((old) => [...sizes, ...old.slice(sizes.length)]);
          setMatches([index]);
        }
        if (cancelled) return;
        setRatios(sizes);
        setMatches(found);
      })()
        .catch((cause: unknown) => {
          if (!cancelled)
            setFindError(cause instanceof Error ? cause.message : "Could not search this PDF.");
        })
        .finally(() => {
          if (!cancelled) setFinding(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [pdf, query]);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-1 border-b border-border/60 px-2 py-1 text-xs">
        <FileSurfaceAction
          label="Previous page"
          disabled={!pdf || current === 0}
          onPress={() => showPage(current - 1)}
        >
          <ChevronUpIcon className="size-3.5" />
        </FileSurfaceAction>
        <FileSurfaceAction
          label="Next page"
          disabled={!pdf || current + 1 >= pdf.numPages}
          onPress={() => showPage(current + 1)}
        >
          <ChevronDownIcon className="size-3.5" />
        </FileSurfaceAction>
        <span className="px-1 tabular-nums" aria-live="polite">
          {pdf ? `${current + 1} / ${pdf.numPages} page${pdf.numPages === 1 ? "" : "s"}` : "PDF"}
        </span>
        <FileSurfaceAction
          label={
            history.length
              ? `Back to where you followed the link (${backShortcut ? `${backShortcut}, ` : ""}Alt+Left or the mouse's back button)`
              : "Back"
          }
          disabled={!history.length}
          onPress={goBack}
        >
          <ArrowLeftIcon className="size-3.5" />
        </FileSurfaceAction>
        <span aria-hidden="true" className="mx-1 h-4 w-px bg-border" />
        <FileSurfaceAction
          label="Zoom out"
          disabled={scale <= PDF_MIN_ZOOM}
          onPress={() => changeZoom(stepPdfZoom(scale, -1))}
        >
          <MinusIcon className="size-3.5" />
        </FileSurfaceAction>
        <span className="min-w-14 text-center tabular-nums">
          {zoom === null ? "Fit width" : `${Math.round(scale * 100)}%`}
        </span>
        <FileSurfaceAction
          label="Zoom in"
          disabled={scale >= PDF_MAX_ZOOM}
          onPress={() => changeZoom(stepPdfZoom(scale, 1))}
        >
          <PlusIcon className="size-3.5" />
        </FileSurfaceAction>
        <FileSurfaceAction
          label="Fit width"
          onPress={() => {
            changeZoom(null);
            scroll.current?.scrollTo({ left: 0 });
          }}
        >
          <ScanIcon className="size-3.5" />
        </FileSurfaceAction>
        <span aria-hidden="true" className="mx-1 h-4 w-px bg-border" />
        <div className="w-28">
          <Input
            ref={find}
            size="compact"
            type="search"
            aria-label="Find in PDF"
            placeholder="Find in PDF"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setMatches([]);
              setFindError(null);
            }}
          />
        </div>
        {query ? (
          <>
            <span role="status">
              {finding
                ? "Searching…"
                : (findError ?? `${matches.length ? match + 1 : 0}/${matches.length}`)}
            </span>
            <FileSurfaceAction
              label="Next matching page"
              disabled={!matches.length}
              onPress={() => {
                const next = (match + 1) % matches.length;
                setMatch(next);
                showPage(matches[next]!);
              }}
            >
              <ChevronDownIcon className="size-3.5" />
            </FileSurfaceAction>
          </>
        ) : null}
        <span className="ml-auto" />
        <FileSurfaceAction
          label={
            review.importableCount
              ? `Import ${review.importableCount} embedded PDF ${review.importableCount === 1 ? "comment" : "comments"}`
              : "No embedded PDF comments to import"
          }
          disabled={!review.importableCount || !review.canImport}
          onPress={review.importAll}
        >
          <ImportIcon className="size-3.5" />
        </FileSurfaceAction>
        <PdfExportAction
          pdf={pdf}
          title={props.title}
          comments={review.comments.filter(
            (comment) => !embeddedComments.some((entry) => isSamePdfComment(entry, comment)),
          )}
        />
        <FileSurfaceAction label="Dark reading mode" pressed={dark} onPress={() => setDark(!dark)}>
          <MoonIcon className="size-3.5" />
        </FileSurfaceAction>
        <FileSurfaceAction label="PDF comments" pressed={review.open} onPress={review.toggle}>
          <MessageSquareIcon className="size-3.5" />
        </FileSurfaceAction>
      </div>
      {review.panel}
      {sourceError ? (
        <p role="alert" className="px-3 py-1 text-xs">
          {sourceError}
        </p>
      ) : null}
      <div
        ref={scroll}
        role="region"
        aria-label={props.title}
        tabIndex={0}
        className="relative min-h-0 min-w-0 w-full flex-1 touch-pan-x touch-pan-y overflow-auto scrollbar-gutter-stable bg-muted/40"
        onScroll={(event) => {
          if (event.currentTarget.clientWidth === 0 || event.currentTarget.clientHeight === 0)
            return;
          const top = event.currentTarget.scrollTop;
          setScrollTop(top);
          saveView(event.currentTarget);
        }}
        // Chromium turns a thumb button's release into history navigation unless it is cancelled.
        onMouseDown={(event) => {
          if (event.button === 3 && history.length) event.preventDefault();
        }}
        onMouseUp={(event) => {
          if (event.button !== 3 || !history.length) return;
          event.preventDefault();
          goBack();
        }}
        onKeyDown={(event) => {
          if (history.length && isBack(event.nativeEvent)) {
            event.preventDefault();
            goBack();
            return;
          }
          if ((event.ctrlKey || event.metaKey) && event.key === "f") {
            event.preventDefault();
            event.stopPropagation();
            find.current?.focus();
          }
        }}
      >
        {error ? (
          <FileSurfaceFailure
            message={error}
            onRetry={() => {
              setError(null);
              setPdf(null);
              setRevision((value) => value + 1);
            }}
          />
        ) : !pdf ? (
          <FileSurfaceLoading />
        ) : (
          <div
            className="relative"
            style={{
              height: `max(${offsets.at(-1) ?? 0}px, calc(100% + ${(offsets.at(-2) ?? 16) - 16}px))`,
              minWidth: width + 32,
            }}
          >
            {visible.map(({ index, ratio }) => (
              <div
                key={index}
                data-pdf-page={index + 1}
                onPointerUp={(event) => {
                  if (
                    event.button !== 0 ||
                    (event.target instanceof Element &&
                      event.target.closest("[data-pdf-comment-mark], [data-pdf-link]"))
                  )
                    return;
                  const rect = event.currentTarget.getBoundingClientRect();
                  const point = {
                    page: index + 1,
                    fx: (event.clientX - rect.left) / rect.width,
                    fy: (event.clientY - rect.top) / rect.height,
                  };
                  if (event.ctrlKey || event.metaKey) {
                    if (!props.threadRef || searchingSource.current) return;
                    searchingSource.current = true;
                    setSourceError(null);
                    const thread = props.threadRef;
                    void (async () => {
                      const response = await fetch(new URL("/api/synctex/inverse", props.src), {
                        method: "POST",
                        credentials: "include",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ assetUrl: props.src, ...point }),
                      });
                      if (!response.ok) throw new Error(await response.text());
                      const result = decodeSource(await response.json());
                      useRightPanelStore.getState().openFile(thread, result.path, result.line);
                    })()
                      .catch((cause: unknown) =>
                        setSourceError(cause instanceof Error ? cause.message : String(cause)),
                      )
                      .finally(() => {
                        searchingSource.current = false;
                      });
                    return;
                  }
                  if (!review.open) return;
                  review.select({
                    ...point,
                    ...pageSelection(event.currentTarget, window.getSelection()),
                  });
                }}
                className="absolute bg-white shadow-sm"
                style={
                  {
                    ...(dark ? { backgroundColor: DARK_PAGE_BACKGROUND } : null),
                    top: offsets[index],
                    left: Math.max(16, (viewport.width - width) / 2),
                    width,
                    height: width * ratio,
                    "--total-scale-factor": 1,
                  } as CSSProperties
                }
              >
                {review.draftAnchor?.page === index + 1 &&
                  (review.draftAnchor.rects?.length
                    ? review.draftAnchor.rects
                    : [
                        {
                          x: review.draftAnchor.fx,
                          y: review.draftAnchor.fy,
                          width: 0.025,
                          height: 0.02,
                        },
                      ]
                  ).map((rect) => (
                    <span
                      key={JSON.stringify(rect)}
                      data-pdf-comment-selection
                      style={{
                        left: rect.x * 100 + "%",
                        top: rect.y * 100 + "%",
                        width: rect.width * 100 + "%",
                        height: rect.height * 100 + "%",
                      }}
                    />
                  ))}
                {review.marks
                  .filter((mark) => mark.note.page === index + 1)
                  .map((mark) => (
                    <PdfCommentMark
                      key={`${mark.kind}:${mark.note.id}`}
                      mark={mark}
                      active={review.activeNoteId === mark.note.id}
                      onEdit={() => review.edit(mark)}
                      onDelete={() => review.remove(mark)}
                      onImport={
                        review.canImport ? () => review.importComment(mark.note.id) : undefined
                      }
                    />
                  ))}
                <PdfPage
                  document={pdf}
                  index={index}
                  width={width}
                  query={query}
                  dark={dark}
                  onSize={onSize}
                  onError={setError}
                  onLink={onLink}
                />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
