/**
 * Finds the panels on a comic page from its gutters: the bands of plain paper between panels.
 *
 * Recursive XY-cut on a grayscale copy of the page:
 *   1. Trim the paper margin around the page.
 *   2. Look for rows that are all paper (98% of pixels within 24 levels of the paper's grey)
 *      and that form a band at least `minGutter` thick. Cut the page into strips there.
 *   3. In each strip, look for paper columns the same way and cut it into panels.
 *   4. Repeat on each piece (up to `depth` times), so a strip split into two columns that are
 *      themselves stacked still comes apart.
 * Pieces smaller than `minPanel` of the page are dropped (stray marks in a gutter).
 *
 * Reading order is the order the cuts produce: top to bottom, then left to right inside a
 * strip, which is how most Western comics read. Boxes are in page pixels.
 *
 * It is a guess. Borderless panels, art that bleeds into the gutter, or slanted gutters
 * defeat it: check panels.jpg and fix the boxes in comic.json by hand.
 */

import { execFileSync } from "node:child_process";
import { probeSize } from "./media.ts";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Gray {
  width: number;
  height: number;
  /** One byte per pixel, row by row. */
  data: Uint8Array;
}

export interface SplitOptions {
  /** Thinnest gutter, as a fraction of the page's shorter side. Default 0.008. */
  minGutter?: number;
  /** Smallest panel, as a fraction of the page's width and of its height. Default 0.08. */
  minPanel?: number;
  /** How many times to alternate rows and columns. Default 3. */
  depth?: number;
  /** How far a pixel may be from the paper's grey and still count as paper. Default 24. */
  tolerance?: number;
  /** Share of a row or column that must be paper. Default 0.98. */
  share?: number;
}

/** Reads an image as 8-bit grayscale with ffmpeg. */
export function readGray(file: string): Gray {
  const { width, height } = probeSize(file);
  const data = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", "-"], { maxBuffer: 1 << 28 });
  if (data.length !== width * height) throw new Error(`Could not read ${file} as ${width}x${height} grayscale.`);
  return { width, height, data: new Uint8Array(data) };
}

/** The paper's grey: the most common value along the page's outer edge. */
export function paperLevel(g: Gray): number {
  const counts = new Uint32Array(256);
  for (let x = 0; x < g.width; x++) {
    counts[g.data[x]!]! += 1;
    counts[g.data[(g.height - 1) * g.width + x]!]! += 1;
  }
  for (let y = 0; y < g.height; y++) {
    counts[g.data[y * g.width]!]! += 1;
    counts[g.data[y * g.width + g.width - 1]!]! += 1;
  }
  let best = 0;
  for (let v = 1; v < 256; v++) if (counts[v]! > counts[best]!) best = v;
  return best;
}

/** Splits a page into panels. Returns the whole page as one panel when it finds no gutters. */
export function splitPanels(g: Gray, opts: SplitOptions = {}): Box[] {
  const minGutter = Math.max(2, Math.round(Math.min(g.width, g.height) * (opts.minGutter ?? 0.008)));
  const minW = g.width * (opts.minPanel ?? 0.08);
  const minH = g.height * (opts.minPanel ?? 0.08);
  const depth = opts.depth ?? 3;
  const paper = paperLevel(g);
  const tol = opts.tolerance ?? 24;
  const share = opts.share ?? 0.98;
  const isPaper = (v: number) => Math.abs(v - paper) <= tol;

  const rowIsPaper = (b: Box, y: number) => {
    let n = 0;
    const row = y * g.width;
    for (let x = b.x; x < b.x + b.w; x++) if (isPaper(g.data[row + x]!)) n++;
    return n >= b.w * share;
  };
  const colIsPaper = (b: Box, x: number) => {
    let n = 0;
    for (let y = b.y; y < b.y + b.h; y++) if (isPaper(g.data[y * g.width + x]!)) n++;
    return n >= b.h * share;
  };

  /** Shrinks a box to its ink: drops paper rows and columns at its edges. */
  const trim = (b: Box): Box | null => {
    let { x, y, w, h } = b;
    while (h > 0 && rowIsPaper({ x, y, w, h }, y)) (y++, h--);
    while (h > 0 && rowIsPaper({ x, y, w, h }, y + h - 1)) h--;
    while (w > 0 && colIsPaper({ x, y, w, h }, x)) (x++, w--);
    while (w > 0 && colIsPaper({ x, y, w, h }, x + w - 1)) w--;
    return w > 0 && h > 0 ? { x, y, w, h } : null;
  };

  /** Cuts a box along paper bands in one direction. */
  const cut = (b: Box, horizontal: boolean): Box[] => {
    const len = horizontal ? b.h : b.w;
    const paperAt = (i: number) => (horizontal ? rowIsPaper(b, b.y + i) : colIsPaper(b, b.x + i));
    const pieces: Box[] = [];
    let start = 0;
    let i = 0;
    while (i < len) {
      if (!paperAt(i)) {
        i++;
        continue;
      }
      let j = i;
      while (j < len && paperAt(j)) j++;
      if (j - i >= minGutter) {
        if (i > start) pieces.push(horizontal ? { x: b.x, y: b.y + start, w: b.w, h: i - start } : { x: b.x + start, y: b.y, w: i - start, h: b.h });
        start = j;
      }
      i = j;
    }
    if (len > start) pieces.push(horizontal ? { x: b.x, y: b.y + start, w: b.w, h: len - start } : { x: b.x + start, y: b.y, w: len - start, h: b.h });
    return pieces;
  };

  const split = (b: Box, horizontal: boolean, level: number): Box[] => {
    const pieces = cut(b, horizontal)
      .map(trim)
      .filter((p): p is Box => !!p && p.w >= minW && p.h >= minH);
    if (pieces.length === 0) return [];
    if (level >= depth) return pieces;
    // A piece that the other direction cannot cut is a panel; otherwise recurse.
    return pieces.flatMap((p) => {
      const inner = split(p, !horizontal, level + 1);
      return inner.length > 1 ? inner : [p];
    });
  };

  const page = trim({ x: 0, y: 0, w: g.width, h: g.height });
  if (!page) return [];
  const rows = split(page, true, 1);
  if (rows.length > 1) return rows;
  // No full-width gutter: try columns first (a page of side-by-side panels).
  const cols = split(page, false, 1);
  return cols.length > 0 ? cols : [page];
}

/** A short, printable description of each box, for the dry run. */
export function describeBoxes(boxes: Box[]): string[] {
  return boxes.map((b, i) => `p${i + 1}: ${b.w}x${b.h} at ${b.x},${b.y} (${shape(b)})`);
}

export function shape(b: Pick<Box, "w" | "h">): string {
  const r = b.w / b.h;
  if (r > 1.9) return "very wide";
  if (r > 1.25) return "wide";
  if (r >= 0.8) return "square-ish";
  if (r >= 0.55) return "tall";
  return "very tall";
}

/** Where a box of this shape lands inside the 1280x720 canvas when scaled to fit and centred. */
export function fitIn169(b: Pick<Box, "w" | "h">): Box {
  const W = 1280, H = 720;
  const s = Math.min(W / b.w, H / b.h);
  const w = Math.round(b.w * s);
  const h = Math.round(b.h * s);
  return { x: Math.round((W - w) / 2), y: Math.round((H - h) / 2), w, h };
}

/** Checks a hand-edited box against the page. */
export function checkBox(b: unknown, page: { width: number; height: number }, label: string): Box {
  const box = b as Box;
  const ok = !!box && ["x", "y", "w", "h"].every((k) => Number.isInteger((box as any)[k]) && (box as any)[k] >= 0);
  if (!ok || box.w < 16 || box.h < 16) throw new Error(`${label}: box must be { "x", "y", "w", "h" } in whole pixels, at least 16x16.`);
  if (box.x + box.w > page.width || box.y + box.h > page.height) {
    throw new Error(`${label}: box ${box.w}x${box.h} at ${box.x},${box.y} runs off the ${page.width}x${page.height} page.`);
  }
  return box;
}
