/**
 * Rebuilds a comic's reader from comic.json, without generating anything. Free.
 * Run it after editing balloons, or to pick up clips from a run that was interrupted.
 *
 *   npm run reader -- otter-courier
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { comicName, loadComic } from "../src/app/comic.ts";
import { buildReader } from "../src/app/reader.ts";

const arg = process.argv[2];
if (!arg) fail("Usage: npm run reader -- <comic name>   (a folder in media/comics/)");
let name: string;
try {
  name = comicName(arg);
} catch (err) {
  fail((err as Error).message);
}
const dir = join("media", "comics", name);
if (!existsSync(join(dir, "comic.json"))) fail(`No comic at ${dir}. Make one with npm run comic.`);
const c = await loadComic(dir);
const out = await buildReader(dir, c).catch((err: Error) => fail(err.message));
const animated = c.panels.filter((p) => p.status === "done").length;
console.log(`Reader: ${join(out, "index.html")} (${c.panels.length} panels, ${animated} animated).`);

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
