/**
 * A comic page (or one image per panel) -> one short clip per panel -> a static reader.
 *
 *   npm run comic -- samples/otter-courier.jpg --dry-run       split the page, show the panels and the price, nothing sent
 *   npm run comic -- samples/otter-courier.jpg                 one 3 s 480p clip per panel ($0.015 each), then the reader
 *   npm run comic -- --name otter-courier --panels 1           resume, and send only panel 1
 *   npm run comic -- p1.png p2.png p3.png --name my-comic    separate panel images, in reading order
 *   npm run comic -- samples/otter-courier.jpg --offline       free placeholders, no key needed
 *
 * Options: --name (folder name, default from the file), --panels 1,3 (only these panels),
 * --fill blur|#rrggbb (how the 16:9 canvas is filled), --duration 3|5, --resolution 480p|720p,
 * --retry-failed (resubmit failed panels: each is a new paid clip).
 *
 * The first run (or --dry-run) writes media/comics/<name>/comic.json and panels.jpg. Check
 * the boxes, then edit comic.json: fix a box, set each panel's camera and action, add
 * balloons. Rerun to resume: finished panels are skipped and submitted jobs are polled, never
 * paid for twice. npm run reader rebuilds the reader alone after editing balloons.
 */

import { existsSync } from "node:fs";
import { appendFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { DURATIONS, RESOLUTIONS, type Duration, type Resolution } from "../src/mischief.ts";
import { comicName, defaultName, openComic, plan, preparePanels, runComic, selectPanels, summary } from "../src/app/comic.ts";
import { describeBoxes, shape } from "../src/app/panels.ts";
import { buildReader } from "../src/app/reader.ts";
import { hasFfmpeg, offlineEngine, type PadFill } from "../src/app/media.ts";

if (existsSync(".env")) process.loadEnvFile(".env");

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: "string" },
    panels: { type: "string" },
    fill: { type: "string", default: "blur" },
    duration: { type: "string", default: "3" },
    resolution: { type: "string", default: "480p" },
    "dry-run": { type: "boolean", default: false },
    offline: { type: "boolean", default: false },
    "retry-failed": { type: "boolean", default: false },
  },
});

const duration = Number(values.duration) as Duration;
const resolution = values.resolution as Resolution;
if (!DURATIONS.includes(duration)) fail(`--duration must be ${DURATIONS.join(" or ")}.`);
if (!RESOLUTIONS.includes(resolution)) fail(`--resolution must be ${RESOLUTIONS.join(" or ")}.`);
const fill = values.fill as PadFill;
if (fill !== "blur" && !/^#[0-9a-fA-F]{6}$/.test(fill)) fail('--fill must be "blur" or a colour like "#efe6d3".');
if (!hasFfmpeg()) fail("ffmpeg is needed to split the page, make the 16:9 canvases and build the reader. Install it (brew install ffmpeg, apt install ffmpeg).");

const images = positionals.length ? positionals : values.name ? [] : [await firstSample()];
let name: string;
try {
  name = comicName((values.name ?? defaultName(images[0]!)) + (values.offline && !values.name?.endsWith("-offline") ? "-offline" : ""));
} catch (err) {
  fail((err as Error).message);
}
const dir = join("media", "comics", name);

const c = await openComic(dir, existsSync(join(dir, "comic.json")) ? [] : images, { name, duration, resolution, fill, offline: values.offline }).catch((err: Error) => fail(err.message));
if (c.duration !== duration || c.resolution !== resolution) console.log(`Resuming ${dir}: it was started at ${c.duration} s ${c.resolution}, so it stays that way.`);
await preparePanels(dir, c).catch((err: Error) => fail(err.message));

const boxes = c.panels.filter((p) => p.box).map((p) => p.box!);
if (boxes.length) console.log(`${c.panels.length} panels on the page (check ${join(dir, "panels.jpg")}):\n  ${describeBoxes(boxes).join("\n  ")}`);
for (const p of c.panels) if (p.size && /very/.test(shape({ w: p.size.width, h: p.size.height }))) console.log(`  ${p.id} is ${shape({ w: p.size.width, h: p.size.height })}: on a 16:9 canvas the clip uses only part of the frame. Split it in comic.json for more detail.`);

let chosen;
try {
  chosen = selectPanels(c, values.panels);
} catch (err) {
  fail((err as Error).message);
}
const p = plan(c, chosen, values["retry-failed"]);

if (values["dry-run"]) {
  for (const cell of p.cells) console.log(`  ${cell.id.padEnd(4)} ${cell.status === "submitted" ? "(submitted, will be polled) " : ""}${cell.prompt}`);
  console.log(`Would cost about $${p.plannedUsd.toFixed(3)} ($${p.perClip} per new clip, ${c.duration} s at ${c.resolution}). Nothing was sent.`);
  console.log(`Edit ${join(dir, "comic.json")} to fix boxes, set camera and action per panel, and add balloons. Then run without --dry-run.`);
  process.exit(0);
}

if (!c.offline && !process.env.OPENROUTER_API_KEY) {
  fail("OPENROUTER_API_KEY is not set. Copy .env.example to .env and add your key, or try --offline for a free preview.");
}
const price = c.offline ? "free (offline)" : `about $${p.plannedUsd.toFixed(3)}`;
console.log(p.cells.length ? `${dir}: ${p.cells.length} panels to animate (${p.toSubmit} new submits), ${price}. Three at a time.` : `Nothing to generate in ${dir}.`);

const started = Date.now();
let n = 0;
const stopped = await runComic(dir, c, {
  panels: chosen,
  engine: c.offline ? offlineEngine(join(dir, ".offline"), c.duration) : undefined,
  retryFailed: values["retry-failed"],
  onPanel: (panel) => {
    n += 1;
    const what = panel.status === "done"
      ? `$${(panel.cost_usd ?? 0).toFixed(3)}${panel.cost_estimated ? " (estimated, not reported)" : ""}, ${panel.wall_time_s} s`
      : panel.status === "planned" ? `not sent: ${panel.error}` : panel.status === "submitted" ? `still at OpenRouter, rerun to collect it: ${panel.error}` : `failed: ${panel.error}`;
    console.log(`  [${n}/${p.cells.length}] ${panel.id.padEnd(4)} ${what}`);
  },
});
if (stopped) console.error(`Stopped: ${stopped}`);

const reader = await buildReader(dir, c).catch((err: Error) => fail(err.message));
const t = summary(c);
const wall = Math.round((Date.now() - started) / 1000);
console.log(`Panels: ${t.done} animated, ${t.failed} failed, ${t.planned + t.submitted} still art. Spent $${t.spentUsd.toFixed(3)}${t.estimated ? " (partly estimated)" : ""}${c.offline ? " (offline, nothing billed)" : ""}; this run took ${wall} s.`);
if (t.submitted) console.log("Some jobs are still at OpenRouter. Run the same command again: they are polled, not paid for again.");
if (t.failed) console.log("Some panels failed. Rerun with --retry-failed to resubmit them (each is a new paid clip).");
console.log(`Reader: open ${join(reader, "index.html")} in a browser.`);

if (!c.offline && p.cells.length) {
  await appendFile(join("media", "runs.jsonl"), JSON.stringify({
    at: new Date().toISOString(), comic: name, panels: p.cells.length, done: t.done, failed: t.failed,
    duration: c.duration, resolution: c.resolution, comic_spent_usd: t.spentUsd, cost_estimated: t.estimated, wall_time_s: wall,
  }) + "\n");
}
if (stopped) process.exit(1);

async function firstSample(): Promise<string> {
  const files = existsSync("samples") ? await readdir("samples") : [];
  const found = files.sort().find((f) => /\.(jpe?g|png|webp)$/i.test(f));
  if (!found) fail("No page in samples/. Pass a path to your comic page, or make one with npm run still.");
  return join("samples", found!);
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
