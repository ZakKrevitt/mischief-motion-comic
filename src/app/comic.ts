/**
 * One comic: a page (or a set of panel images) -> panels -> 16:9 canvases -> clips -> reader.
 *
 * Everything lives in media/comics/<name>/:
 *   comic.json          the comic: settings, every panel's box, motion, balloons, state and cost
 *   page.<ext>          the page, untouched (or sources/<id>.<ext> for separate panel images)
 *   panels.jpg          the page with the detected boxes drawn on it, to check the split
 *   panels/<id>.png     each panel cut from the page (or the clean art you gave it)
 *   canvas/<id>.png     the panel on a 1280x720 canvas: what mischief sees
 *   clips/<id>.mp4      raw mischief clips
 *   reader/             the static reader (see reader.ts)
 *
 * Panels go through the states in jobs.ts (planned, submitted, done, failed). comic.json is
 * written after every change, so an interrupted run resumes: submitted panels are polled,
 * never paid for again. Edit boxes, motion and balloons in comic.json by hand; a panel that
 * has no clip yet picks up the edit on the next run.
 */

import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { MISCHIEF_MODEL, type ClientOptions, type Duration, type Resolution } from "../mischief.ts";
import { assertCellIds, pendingCells, runCells, totals, type Engine, type JobCell } from "./jobs.ts";
import { ffmpeg, padTo169, probeSize, trimBars, type PadFill } from "./media.ts";
import { checkBox, fitIn169, readGray, splitPanels, type Box, type SplitOptions } from "./panels.ts";

export const MANIFEST = "comic.json";

export const CAMERAS = {
  push: "The camera pushes in slowly and gently.",
  still: "The camera stays completely still.",
  "pan-left": "The camera pans slowly to the left.",
  "pan-right": "The camera pans slowly to the right.",
} as const;
export type Camera = keyof typeof CAMERAS;

export const DEFAULT_ACTION = "One small motion: cloth and hair stir in a light wind.";
/** For scripts/clean.ts: an image edit that takes the lettering off a panel. */
export const CLEAN_PROMPT =
  "Edit this comic panel: remove every speech balloon, thought balloon, caption box, sound effect and piece of lettering, and paint in the art that would be behind them so it matches the rest of the panel. Change nothing else: same drawing, same line weight, same colours, same framing and size.";

/** Ends every prompt: video models redraw line art loosely and invent lettering. */
export const KEEP_STYLE = "Keep the drawing's ink linework and flat colours as they are. No new characters, no text.";

export interface Balloon {
  text: string;
  /** Top-left corner, in percent of the panel's width and height. */
  x: number;
  y: number;
  /** Width in percent of the panel. Default 40. */
  w?: number;
  /** speech (rounded, with a tail), thought (rounded, dotted border) or caption (square box). Default speech. */
  kind?: "speech" | "thought" | "caption";
  /** Which side of the bottom edge the tail leaves from (speech only). Default left. */
  tail?: "left" | "right" | "none";
  /** Seconds after the panel appears. Default 0.8, then each balloon 0.9 s after the one before. */
  delay?: number;
}

export interface Panel extends JobCell {
  /** The image this panel comes from, relative to the comic folder. */
  source: string;
  /** The panel's box on that image, in pixels. Absent when the image is the panel. */
  box?: Box;
  /** Clean art (lettering removed) to animate instead of the crop, relative to the folder. */
  clean?: string;
  camera: Camera;
  action: string;
  balloons: Balloon[];
  /** The panel cut out (or the clean art), and its size. */
  art?: string;
  size?: { width: number; height: number };
  /** The 16:9 canvas sent to mischief, and where the panel sits inside it (in 1280x720 pixels). */
  canvas?: string;
  fit?: Box;
}

export interface Comic {
  model: string;
  name: string;
  duration: Duration;
  resolution: Resolution;
  fill: PadFill;
  /** True when the clips are free offline placeholders, not mischief output. */
  offline: boolean;
  created_at: string;
  panels: Panel[];
}

export interface ComicOptions {
  name: string;
  duration: Duration;
  resolution: Resolution;
  fill?: PadFill;
  offline?: boolean;
  split?: SplitOptions;
}

export function promptFor(p: Pick<Panel, "camera" | "action">): string {
  const camera = CAMERAS[p.camera];
  if (!camera) throw new Error(`camera must be one of ${Object.keys(CAMERAS).join(", ")}, got "${p.camera}".`);
  const raw = p.action.trim() || DEFAULT_ACTION;
  const action = raw.charAt(0).toUpperCase() + raw.slice(1);
  return `${camera} ${/[.!?]$/.test(action) ? action : `${action}.`} ${KEEP_STYLE}`;
}

function newPanel(id: string, source: string, box?: Box): Panel {
  const p: Panel = { id, source, camera: "push", action: "", balloons: [], prompt: "", status: "planned" };
  if (box) p.box = box;
  p.prompt = promptFor(p);
  return p;
}

/**
 * Creates the comic folder from one page (split into panels by its gutters) or from several
 * images (one panel each). With an existing comic.json, loads it instead so a run resumes.
 */
export async function openComic(dir: string, images: string[], opts: ComicOptions): Promise<Comic> {
  if (existsSync(join(dir, MANIFEST))) {
    const existing = await loadComic(dir);
    if (existing.offline !== (opts.offline ?? false)) {
      throw new Error(`${dir} was made ${existing.offline ? "offline" : "with mischief"}. Use --name to start a separate comic.`);
    }
    if (images.length > 0) throw new Error(`${dir} already exists. Run without images to resume it, or use another --name.`);
    return existing;
  }
  if (images.length === 0) throw new Error("Give a comic page, or one image per panel.");
  for (const img of images) if (!existsSync(img)) throw new Error(`No such image: ${img}`);
  await mkdir(dir, { recursive: true });
  let panels: Panel[];
  if (images.length === 1) {
    let page = `page${extname(images[0]!).toLowerCase()}`;
    await copyFile(images[0]!, join(dir, page));
    // Image models sometimes paint black bars inside the frame; they would read as one big panel.
    if (trimBars(join(dir, page), join(dir, "page-trimmed.png"))) page = "page-trimmed.png";
    const boxes = splitPanels(readGray(join(dir, page)), opts.split);
    panels = boxes.map((b, i) => newPanel(`p${i + 1}`, page, b));
  } else {
    await mkdir(join(dir, "sources"), { recursive: true });
    panels = [];
    for (const [i, img] of images.entries()) {
      const source = join("sources", `p${i + 1}${extname(img).toLowerCase()}`);
      await copyFile(img, join(dir, source));
      panels.push(newPanel(`p${i + 1}`, source));
    }
  }
  const comic: Comic = {
    model: MISCHIEF_MODEL,
    name: opts.name,
    duration: opts.duration,
    resolution: opts.resolution,
    fill: opts.fill ?? "blur",
    offline: opts.offline ?? false,
    created_at: new Date().toISOString(),
    panels,
  };
  await saveComic(dir, comic);
  return comic;
}

export async function loadComic(dir: string): Promise<Comic> {
  const c = JSON.parse(await readFile(join(dir, MANIFEST), "utf8")) as Comic;
  // Panels added by hand need only an id and a box: fill in the rest.
  for (const p of c.panels) {
    p.balloons ??= [];
    p.status ??= "planned";
    p.camera ??= "push";
    p.action ??= "";
    p.source ??= c.panels[0]!.source;
    p.prompt ??= "";
  }
  return c;
}

/** Atomic write: temp file, then rename, so a crash never leaves half a manifest. */
export async function saveComic(dir: string, c: Comic): Promise<void> {
  const tmp = join(dir, `${MANIFEST}.${process.pid}.tmp`);
  await writeFile(tmp, JSON.stringify(c, null, 2) + "\n");
  await rename(tmp, join(dir, MANIFEST));
}

/** A panel's clip, once paid for, belongs to the art and prompt it was made from. */
function locked(p: Panel): boolean {
  return p.status === "submitted" || p.status === "done";
}

/**
 * Cuts each panel out, puts it on a 16:9 canvas and rebuilds its prompt. Panels with a clip
 * (or a job in flight) are left alone, so editing comic.json never changes what was paid for.
 * Also draws panels.jpg. Needs ffmpeg.
 */
export async function preparePanels(dir: string, c: Comic): Promise<void> {
  assertCellIds(c.panels.map((p) => ({ id: p.id, prompt: "x" })));
  await mkdir(join(dir, "panels"), { recursive: true });
  await mkdir(join(dir, "canvas"), { recursive: true });
  for (const p of c.panels) {
    if (locked(p)) continue;
    const src = join(dir, p.source);
    const page = probeSize(src);
    const art = join("panels", `${p.id}.png`);
    if (p.clean) {
      if (!existsSync(join(dir, p.clean))) throw new Error(`${p.id}: clean art ${p.clean} is missing.`);
      ffmpeg(["-i", join(dir, p.clean), "-frames:v", "1", join(dir, art)]);
    } else if (p.box) {
      const b = checkBox(p.box, page, p.id);
      ffmpeg(["-i", src, "-vf", `crop=${b.w}:${b.h}:${b.x}:${b.y}`, "-frames:v", "1", join(dir, art)]);
    } else {
      ffmpeg(["-i", src, "-frames:v", "1", join(dir, art)]);
    }
    const size = probeSize(join(dir, art));
    const canvas = join("canvas", `${p.id}.png`);
    padTo169(join(dir, art), join(dir, canvas), c.fill);
    Object.assign(p, { art, size, canvas, fit: fitIn169({ w: size.width, h: size.height }), prompt: promptFor(p) });
  }
  drawBoxes(dir, c);
  await saveComic(dir, c);
}

/** panels.jpg: the page with each detected box outlined, to check the split. */
function drawBoxes(dir: string, c: Comic): void {
  const onPage = c.panels.filter((p) => p.box);
  if (onPage.length === 0) return;
  const source = onPage[0]!.source;
  const { width } = probeSize(join(dir, source));
  const t = Math.max(3, Math.round(width / 250));
  const boxes = onPage.map((p) => `drawbox=x=${p.box!.x}:y=${p.box!.y}:w=${p.box!.w}:h=${p.box!.h}:color=0xd2452b@0.95:t=${t}`).join(",");
  ffmpeg(["-i", join(dir, source), "-vf", `${boxes},scale='min(1200,iw)':-2`, "-q:v", "3", "-frames:v", "1", join(dir, "panels.jpg")]);
}

/** Panel numbers ("1,3") to ids, checked against the comic. */
export function selectPanels(c: Comic, list?: string): Panel[] {
  if (!list) return c.panels;
  const ids = list.split(",").map((s) => s.trim()).filter(Boolean).map((s) => (/^\d+$/.test(s) ? `p${s}` : s));
  const picked = ids.map((id) => c.panels.find((p) => p.id === id) ?? fail(`No panel ${id}. This comic has ${c.panels.map((p) => p.id).join(", ")}.`));
  return [...new Set(picked)];
}

export function plan(c: Comic, panels: Panel[] = c.panels, retryFailed = false) {
  return pendingCells(panels, c, retryFailed);
}

export interface RunOptions {
  panels?: Panel[];
  engine?: Engine;
  client?: ClientOptions;
  retryFailed?: boolean;
  onPanel?: (p: Panel) => void;
}

/** Generates every pending panel (or the chosen ones), three at a time. Returns why the batch stopped early, or null. */
export async function runComic(dir: string, c: Comic, opts: RunOptions = {}): Promise<string | null> {
  const panels = opts.panels ?? c.panels;
  for (const p of panels) if (!p.canvas) throw new Error(`${p.id} has no canvas yet: prepare the panels first.`);
  const { stopped } = await runCells(panels, {
    dir,
    settings: c,
    imageFor: (cell) => join(dir, (cell as Panel).canvas!),
    save: () => saveComic(dir, c),
    engine: opts.engine,
    client: opts.client,
    retryFailed: opts.retryFailed,
    onCell: (cell) => opts.onPanel?.(cell as Panel),
  });
  return stopped;
}

/** Crops a clip back to the panel's own shape (for a GIF or a file to share). */
export function cropToPanel(clip: string, output: string, fit: Box, gifWidth?: number): void {
  const { width, height } = probeSize(clip);
  const sx = width / 1280, sy = height / 720;
  const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
  const crop = `crop=${even(fit.w * sx)}:${even(fit.h * sy)}:${Math.round(fit.x * sx)}:${Math.round(fit.y * sy)}`;
  if (gifWidth) {
    ffmpeg(["-i", clip, "-filter_complex", `${crop},fps=10,scale=${gifWidth}:-2:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`, "-loop", "0", output]);
  } else {
    ffmpeg(["-i", clip, "-vf", crop, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", output]);
  }
}

/** Checks hand-edited balloons so the reader never shows a broken one. */
export function checkBalloons(p: Panel): void {
  for (const [i, b] of p.balloons.entries()) {
    const where = `${p.id} balloon ${i + 1}`;
    if (typeof b.text !== "string" || !b.text.trim()) throw new Error(`${where}: text is empty.`);
    for (const k of ["x", "y"] as const) if (typeof b[k] !== "number" || b[k] < 0 || b[k] > 100) throw new Error(`${where}: ${k} must be a percent from 0 to 100.`);
    if (b.w !== undefined && (typeof b.w !== "number" || b.w < 5 || b.w > 100)) throw new Error(`${where}: w must be a percent from 5 to 100.`);
    if (b.kind !== undefined && !["speech", "thought", "caption"].includes(b.kind)) throw new Error(`${where}: kind must be speech, thought or caption.`);
    if (b.tail !== undefined && !["left", "right", "none"].includes(b.tail)) throw new Error(`${where}: tail must be left, right or none.`);
    if (b.delay !== undefined && (typeof b.delay !== "number" || b.delay < 0 || b.delay > 10)) throw new Error(`${where}: delay must be 0 to 10 seconds.`);
  }
}

export function summary(c: Comic) {
  return totals(c.panels, c);
}

export function comicName(name: string): string {
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(name)) throw new Error(`--name must be lowercase letters, digits and dashes, got "${name}".`);
  return name;
}

export function defaultName(image: string): string {
  return basename(image, extname(image)).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "comic";
}

function fail(message: string): never {
  throw new Error(message);
}
