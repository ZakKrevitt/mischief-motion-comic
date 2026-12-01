// The gutter splitter, on synthetic pages drawn into a grayscale buffer. No ffmpeg needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkBox, fitIn169, paperLevel, shape, splitPanels, type Box, type Gray } from "../src/app/panels.ts";

/** A page of paper (240) with panels drawn as ink frames (20) around mid-grey art (120). */
function page(width: number, height: number, panels: Box[], paper = 240): Gray {
  const data = new Uint8Array(width * height).fill(paper);
  for (const b of panels) {
    for (let y = b.y; y < b.y + b.h; y++) {
      for (let x = b.x; x < b.x + b.w; x++) {
        const edge = x < b.x + 3 || x >= b.x + b.w - 3 || y < b.y + 3 || y >= b.y + b.h - 3;
        data[y * width + x] = edge ? 20 : 120;
      }
    }
  }
  return { width, height, data };
}

test("a wide panel over two side-by-side panels splits into three, in reading order", () => {
  const panels = [
    { x: 40, y: 40, w: 820, h: 500 },
    { x: 40, y: 580, w: 390, h: 580 },
    { x: 470, y: 580, w: 390, h: 580 },
  ];
  assert.deepEqual(splitPanels(page(900, 1200, panels)), panels);
});

test("a classic 2x3 grid reads left to right, top to bottom", () => {
  const panels: Box[] = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 2; c++) panels.push({ x: 30 + c * 430, y: 30 + r * 390, w: 400, h: 360 });
  assert.deepEqual(splitPanels(page(890, 1200, panels)), panels);
});

test("a column split inside a row split comes apart (nested gutters)", () => {
  // Top: one wide panel. Bottom: a tall panel on the left, two stacked on the right.
  const panels = [
    { x: 20, y: 20, w: 760, h: 300 },
    { x: 20, y: 350, w: 360, h: 630 },
    { x: 410, y: 350, w: 370, h: 300 },
    { x: 410, y: 680, w: 370, h: 300 },
  ];
  assert.deepEqual(splitPanels(page(800, 1000, panels)), panels);
});

test("a page with no gutters is one panel, trimmed to its ink", () => {
  const boxes = splitPanels(page(600, 800, [{ x: 10, y: 12, w: 580, h: 770 }]));
  assert.deepEqual(boxes, [{ x: 10, y: 12, w: 580, h: 770 }]);
});

test("specks in a gutter do not split a panel or become one", () => {
  const g = page(900, 1200, [
    { x: 40, y: 40, w: 820, h: 500 },
    { x: 40, y: 580, w: 820, h: 580 },
  ]);
  // A few dark dots in the gutter: under 2% of the row, so it still counts as paper.
  for (const x of [100, 400, 700]) g.data[560 * 900 + x] = 0;
  assert.equal(splitPanels(g).length, 2);
});

test("a thin hairline gap inside the art is not a gutter", () => {
  const g = page(900, 1200, [{ x: 40, y: 40, w: 820, h: 1120 }]);
  // A 2 px paper-coloured line across the art, thinner than the minimum gutter.
  for (let y = 600; y < 602; y++) for (let x = 40; x < 860; x++) g.data[y * 900 + x] = 240;
  assert.equal(splitPanels(g).length, 1);
});

test("dark paper works too: the paper level comes from the page edge", () => {
  const panels = [
    { x: 40, y: 40, w: 820, h: 540 },
    { x: 40, y: 620, w: 820, h: 540 },
  ];
  const g = page(900, 1200, panels, 30);
  assert.equal(paperLevel(g), 30);
  // Ink frames at 20 are within tolerance of paper at 30, so the frames merge with the
  // paper and the boxes are the art inside them.
  assert.deepEqual(splitPanels(g), panels.map((b) => ({ x: b.x + 3, y: b.y + 3, w: b.w - 6, h: b.h - 6 })));
});

test("fitIn169 centres a panel's shape on the 1280x720 canvas", () => {
  assert.deepEqual(fitIn169({ w: 390, h: 580 }), { x: 398, y: 0, w: 484, h: 720 });
  assert.deepEqual(fitIn169({ w: 1600, h: 900 }), { x: 0, y: 0, w: 1280, h: 720 });
  assert.deepEqual(fitIn169({ w: 2000, h: 500 }), { x: 0, y: 200, w: 1280, h: 320 });
});

test("shape names the panels that lose the most on a 16:9 canvas", () => {
  assert.equal(shape({ w: 2000, h: 500 }), "very wide");
  assert.equal(shape({ w: 300, h: 900 }), "very tall");
  assert.equal(shape({ w: 500, h: 500 }), "square-ish");
});

test("checkBox refuses boxes off the page or not in whole pixels", () => {
  const pageSize = { width: 900, height: 1200 };
  assert.deepEqual(checkBox({ x: 0, y: 0, w: 900, h: 1200 }, pageSize, "p1"), { x: 0, y: 0, w: 900, h: 1200 });
  assert.throws(() => checkBox({ x: 100, y: 0, w: 900, h: 100 }, pageSize, "p1"), /runs off/);
  assert.throws(() => checkBox({ x: 0.5, y: 0, w: 100, h: 100 }, pageSize, "p1"), /whole pixels/);
  assert.throws(() => checkBox({ x: 0, y: 0, w: 8, h: 100 }, pageSize, "p1"), /16x16/);
});
