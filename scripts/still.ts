/**
 * Makes a comic page from a prompt and saves it to samples/, with the prompt beside it.
 *
 *   npm run still -- --name otter-courier --prompt-file prompts/otter-courier.txt
 *   npm run still -- --name my-page --prompt "A comic page with three panels ..." --aspect 2:3
 *
 * One paid image call (google/gemini-3-pro-image-preview by default, roughly $0.15). Check
 * the result before spending on clips. Use only art you own or have rights to.
 */

import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ASPECT_RATIOS, makeStill, type AspectRatio } from "../src/app/still.ts";

if (existsSync(".env")) process.loadEnvFile(".env");

const { values } = parseArgs({
  options: {
    name: { type: "string", default: "page" },
    prompt: { type: "string" },
    "prompt-file": { type: "string" },
    model: { type: "string" },
    aspect: { type: "string", default: "3:4" },
  },
});
const prompt = values.prompt ?? (values["prompt-file"] ? (await readFile(values["prompt-file"], "utf8")).trim() : undefined);
if (!prompt) {
  console.error('Usage: npm run still -- --name otter-courier --prompt "..."  (or --prompt-file path.txt)');
  process.exit(1);
}
if (!ASPECT_RATIOS.includes(values.aspect as AspectRatio)) {
  console.error(`--aspect must be one of ${ASPECT_RATIOS.join(", ")}.`);
  process.exit(1);
}

const started = Date.now();
const still = await makeStill(prompt, { model: values.model, aspectRatio: values.aspect as AspectRatio, fullBleed: false });
const ext = still.mime === "image/jpeg" ? "jpg" : still.mime === "image/webp" ? "webp" : "png";
await mkdir("samples", { recursive: true });
const out = join("samples", `${values.name}.${ext}`);
await writeFile(out, still.bytes);
await writeFile(join("samples", `${values.name}.prompt.txt`), `${still.model}, aspect ${values.aspect}\n\n${prompt}\n`);
console.log(`saved ${out} (${still.model}), cost ${still.costUsd === null ? "not reported" : `$${still.costUsd}`}, ${((Date.now() - started) / 1000).toFixed(1)} s`);
