/**
 * Copies a finished comic into media/<name>/ for the README: the reader, the page with its
 * boxes, comic.json, and each animated panel as a GIF cropped to the panel's shape.
 *
 *   npm run sample -- otter-courier
 */

import { existsSync } from "node:fs";
import { cp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { comicName, cropToPanel, loadComic } from "../src/app/comic.ts";
import { buildReader } from "../src/app/reader.ts";

const arg = process.argv[2];
if (!arg) fail("Usage: npm run sample -- <comic name>");
const name = comicName(arg);
const dir = join("media", "comics", name);
if (!existsSync(join(dir, "comic.json"))) fail(`No comic at ${dir}.`);
const c = await loadComic(dir);
if (c.offline) fail("This comic was made offline; samples are for real runs only.");
const out = join("media", name);
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await buildReader(dir, c);
await cp(join(dir, "reader"), join(out, "reader"), { recursive: true });
if (existsSync(join(dir, "panels.jpg"))) await cp(join(dir, "panels.jpg"), join(out, "panels.jpg"));
await cp(join(dir, "comic.json"), join(out, "comic.json"));
for (const p of c.panels) {
  if (p.status !== "done" || !p.clip || !p.fit) continue;
  cropToPanel(join(dir, p.clip), join(out, `${p.id}.gif`), p.fit, 360);
  console.log(`  ${join(out, `${p.id}.gif`)}`);
}
console.log(`Sample in ${out}/: open reader/index.html.`);

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
