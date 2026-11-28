export interface PdfcraftGeometry {
  window: { width: number; height: number };
  active: null | {
    viewport: readonly number[];
    pages_on_screen: readonly { page: number; rect: readonly number[] }[];
  };
}

export function pdfcraftClickLocation(
  state: PdfcraftGeometry,
  canvas: { left: number; top: number; width: number; height: number },
  clientX: number,
  clientY: number,
) {
  if (!state.active || canvas.width <= 0 || canvas.height <= 0) return null;
  const x = ((clientX - canvas.left) * state.window.width) / canvas.width;
  const y = ((clientY - canvas.top) * state.window.height) / canvas.height;
  const within = (r: readonly number[]) =>
    r.length === 4 && x >= r[0]! && x <= r[2]! && y >= r[1]! && y <= r[3]!;
  if (!within(state.active.viewport)) return null;
  const page = state.active.pages_on_screen.find((page) => within(page.rect));
  if (!page || page.rect[2]! <= page.rect[0]! || page.rect[3]! <= page.rect[1]!) return null;
  return {
    page: page.page,
    fx: (x - page.rect[0]!) / (page.rect[2]! - page.rect[0]!),
    fy: (y - page.rect[1]!) / (page.rect[3]! - page.rect[1]!),
  };
}
