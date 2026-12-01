/**
 * Removes the lettering from panels with an image model, so the video model animates clean
 * art (it warps text). Writes panels/<id>-clean.<ext> and points the panel's `clean` at it.
 * Retype the text as balloons in comic.json; the reader draws them on top.
 *
 *   npm run clean -- otter-courier --panels 2,3
 *
 * One paid image call per panel (google/gemini-3-pro-image-preview by default, roughly $0.15
 * each); the reported cost is printed. Panels that already have a clip are skipped: their
 * clip was made from the old art. Check each result before animating.
 */

import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { CLEAN_PROMPT, comicName, loadComic, saveComic, selectPanels } from "../src/app/comic.ts";
import { makeStill } from "../src/app/still.ts";

if (existsSync(".env")) process.loadEnvFile(".env");

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { panels: { type: "string" }, model: { type: "string" } },
});
if (!positionals[0] || !values.panels) fail("Usage: npm run clean -- <comic name> --panels 2,3");
if (!process.env.OPENROUTER_API_KEY) fail("OPENROUTER_API_KEY is not set. Copy .env.example to .env and add your key.");
let dir = "";
try {
  dir = join("media", "comics", comicName(positionals[0]!));
} catch (err) {
  fail((err as Error).message);
}
if (!existsSync(join(dir, "comic.json"))) fail(`No comic at ${dir}. Run npm run comic first.`);
const c = await loadComic(dir);
let panels;
try {
  panels = selectPanels(c, values.panels);
} catch (err) {
  fail((err as Error).message);
}
let spent = 0;
for (const p of panels) {
  if (p.status === "submitted" || p.status === "done") {
    console.log(`  ${p.id}: skipped, it already has a clip made from the current art.`);
    continue;
  }
  if (!p.art) {
    console.log(`  ${p.id}: skipped, run npm run comic first so the panel is cut out.`);
    continue;
  }
  const started = Date.now();
  try {
    // One paid call per panel. Not retried automatically.
    const r = await makeStill(CLEAN_PROMPT, { edit: join(dir, p.art), model: values.model });
    const ext = r.mime === "image/jpeg" ? "jpg" : r.mime === "image/webp" ? "webp" : "png";
    const out = join("panels", `${p.id}-clean.${ext}`);
    await writeFile(join(dir, out), r.bytes);
    p.clean = out;
    await saveComic(dir, c);
    spent += r.costUsd ?? 0;
    console.log(`  ${p.id}: ${join(dir, out)}, ${r.costUsd === null ? "cost not reported" : `$${r.costUsd}`}, ${((Date.now() - started) / 1000).toFixed(1)} s`);
  } catch (err) {
    console.log(`  ${p.id}: failed, ${(err as Error).message.slice(0, 300)}`);
  }
}
console.log(`Spent $${spent.toFixed(3)} on clean art. Check it, add balloons in comic.json, then run npm run comic -- --name ${c.name}.`);

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
