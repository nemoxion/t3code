const PDF_PAGE_GAP = 16;
export const PDF_MIN_ZOOM = 0.25;
export const PDF_MAX_ZOOM = 3;
const PDF_ZOOM_STEP = 0.25;

export function pdfPageWidth(viewportWidth: number, pageWidth: number, zoom: number | null) {
  const fitWidth = Math.max(1, viewportWidth - 2 * PDF_PAGE_GAP);
  return {
    scale: zoom ?? fitWidth / pageWidth,
    width: zoom === null ? fitWidth : pageWidth * zoom,
  };
}

export function stepPdfZoom(scale: number, direction: 1 | -1) {
  return direction > 0
    ? Math.min(PDF_MAX_ZOOM, scale + PDF_ZOOM_STEP)
    : Math.max(PDF_MIN_ZOOM, scale - PDF_ZOOM_STEP);
}

/** Top offset of each page plus the end of the last one; ratios are height / width. */
export function pdfPageOffsets(ratios: readonly number[], width: number) {
  const result = [PDF_PAGE_GAP];
  for (const ratio of ratios)
    result.push(result[result.length - 1]! + width * ratio + PDF_PAGE_GAP);
  return result;
}

export function currentPdfPage(offsets: readonly number[], pageCount: number, scrollTop: number) {
  for (let index = 0; index < pageCount; index++)
    if (offsets[index + 1]! > scrollTop + PDF_PAGE_GAP + 1) return index;
  return 0;
}

/** Pages within one viewport above and two below the visible area stay mounted. */
export function visiblePdfPages(
  ratios: readonly number[],
  offsets: readonly number[],
  scrollTop: number,
  viewportHeight: number,
) {
  return ratios.flatMap((ratio, index) =>
    offsets[index + 1]! >= scrollTop - viewportHeight &&
    offsets[index]! <= scrollTop + viewportHeight * 3
      ? [{ index, ratio }]
      : [],
  );
}

export function pdfPageScrollTop(offsets: readonly number[], index: number) {
  return Math.max(0, (offsets[index] ?? PDF_PAGE_GAP) - PDF_PAGE_GAP);
}

/** A saved offset was taken at `savedWidth`; a reloaded document can have fewer or shorter pages. */
export function pdfRestoredScrollTop(
  ratios: readonly number[],
  width: number,
  view: { page: number; offset: number },
  savedWidth = width,
) {
  const page = Math.min(view.page, ratios.length - 1);
  const offsets = pdfPageOffsets(ratios, width);
  return (
    offsets[page]! -
    PDF_PAGE_GAP +
    Math.min((view.offset * width) / savedWidth, Math.max(0, width * ratios[page]! - 1))
  );
}

export function pdfPageText(
  items: readonly ({ str: string; hasEOL: boolean } | { type: string })[],
) {
  return items.map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : "")).join("");
}

// A typed straight quote finds a typeset curly one, as pdf.js's own find does.
function foldQuotes(text: string) {
  return text.replace(/[\u2018-\u201b]/g, "'").replace(/[\u201c-\u201f]/g, '"');
}

/**
 * Lowercased search text with each whitespace run, line ends included, read as one space, and a
 * hyphen that ends a line between letters dropped, as pdf.js's own find does. `owner` and `offset`
 * map each character back to its run and its position in that run.
 */
function pdfFindText(runs: readonly string[]) {
  const chars = runs.flatMap((run, index) => {
    let pos = 0;
    return Array.from(foldQuotes(run.toLowerCase()), (char) => {
      const entry = { char, run: index, pos };
      pos += char.length;
      return entry;
    });
  });
  let text = "";
  let last = "";
  const owner: number[] = [];
  const offset: number[] = [];
  for (let index = 0; index < chars.length; index++) {
    const { char, run, pos } = chars[index]!;
    if (/\s/.test(char)) {
      if (!text.endsWith(" ")) {
        text += " ";
        last = " ";
        owner.push(run);
        offset.push(pos);
      }
    } else if (
      char === "-" &&
      chars[index + 1]?.char === "\n" &&
      /\p{L}/u.test(last) &&
      /\p{L}/u.test(chars[index + 2]?.char ?? "")
    ) {
      index++;
    } else {
      text += char;
      last = char;
      for (let unit = 0; unit < char.length; unit++) {
        owner.push(run);
        offset.push(pos + unit);
      }
    }
  }
  return { text, owner, offset };
}

/** Whether a page's text holds the query, under the same rules as `pdfFindMatchRuns`, without
 * mapping characters back to runs: the page scan checks every page on each query. */
export function pdfFindIncludes(text: string, query: string) {
  const needle = foldQuotes(query.toLowerCase()).replace(/\s+/g, " ");
  if (!needle.trim()) return false;
  return foldQuotes(text.toLowerCase())
    .replace(/(\p{L})-\n(?=\p{L})/gu, "$1")
    .replace(/\s+/g, " ")
    .includes(needle);
}

/** The character range of each text run covered by a case-insensitive match, when pdf.js splits words across spans. */
export function pdfFindMatchRanges(runs: readonly string[], query: string) {
  const { text, owner, offset } = pdfFindText(runs);
  const needle = foldQuotes(query.toLowerCase()).replace(/\s+/g, " ");
  const ranges: { run: number; start: number; end: number }[] = [];
  if (!needle.trim()) return ranges;
  for (
    let match = text.indexOf(needle);
    match !== -1;
    match = text.indexOf(needle, match + needle.length)
  ) {
    const spans = new Map<number, { start: number; end: number }>();
    for (let index = match; index < match + needle.length; index++) {
      const span = spans.get(owner[index]!);
      const at = offset[index]!;
      if (span) span.end = at + 1;
      else spans.set(owner[index]!, { start: at, end: at + 1 });
    }
    for (const [run, span] of spans) ranges.push({ run, ...span });
  }
  return ranges;
}
