import { expect, it } from "vite-plus/test";
import { pdfcraftClickLocation } from "./pdfcraftSynctex";

it("maps scaled canvas clicks to a scrolled PDF page rather than screen pixels", () => {
  const state = {
    window: { width: 1000, height: 800 },
    active: {
      viewport: [100, 100, 900, 800],
      pages_on_screen: [{ page: 4, rect: [200, -200, 800, 600] }],
    },
  };
  const canvas = { left: 10, top: 20, width: 500, height: 400 };
  expect(pdfcraftClickLocation(state, canvas, 260, 120)).toEqual({ page: 4, fx: 0.5, fy: 0.5 });
  expect(pdfcraftClickLocation(state, canvas, 260, 40)).toBeNull();
  expect(pdfcraftClickLocation(state, canvas, 80, 120)).toBeNull();
});
