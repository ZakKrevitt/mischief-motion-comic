/**
 * Builds the static reader for a comic: media/comics/<name>/reader/
 *
 *   index.html     the reader, with the comic's panels and balloons embedded as JSON
 *   reader.css     reader.js     fonts/
 *   art/<id>.jpg   each panel's art: shown before its clip plays, and for panels with no clip
 *   clips/<id>.mp4 each finished clip, as mischief made it (16:9)
 *
 * No server and no build step: open index.html from disk, or put the folder on any static
 * host. The reader shows each clip at the panel's own shape by scaling the 16:9 video inside
 * a box of the panel's shape and offsetting it to the panel's spot on the canvas (`fit`), so
 * the clip is never re-encoded. Balloons are HTML on top, so lettering stays sharp and never
 * goes through the video model.
 */

import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkBalloons, type Comic } from "./comic.ts";
import { ffmpeg } from "./media.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const TEMPLATE = join(HERE, "reader");
const FONTS = resolve(HERE, "../../assets/fonts");

export interface ReaderPanel {
  id: string;
  art: string;
  clip: string | null;
  /** Panel width / height. */
  aspect: number;
  /** Where the panel sits on the 1280x720 canvas, as percents of the panel box, for the CSS crop. */
  video: { width: number; height: number; left: number; top: number } | null;
  balloons: { text: string; x: number; y: number; w: number; kind: string; tail: string; delay: number }[];
}

export function readerData(c: Comic): { title: string; offline: boolean; panels: ReaderPanel[] } {
  return {
    title: c.name,
    offline: c.offline,
    panels: c.panels.map((p) => {
      if (!p.size || !p.fit) throw new Error(`${p.id} has not been prepared yet: run the comic first.`);
      checkBalloons(p);
      const clip = p.status === "done" && p.clip ? `clips/${p.id}.mp4` : null;
      let delay = 0.8;
      return {
        id: p.id,
        art: `art/${p.id}.jpg`,
        clip,
        aspect: round(p.size.width / p.size.height),
        video: clip
          ? { width: round((1280 / p.fit.w) * 100), height: round((720 / p.fit.h) * 100), left: round((-p.fit.x / p.fit.w) * 100), top: round((-p.fit.y / p.fit.h) * 100) }
          : null,
        balloons: p.balloons.map((b, i) => {
          delay = b.delay ?? (i === 0 ? 0.8 : delay + 0.9);
          return { text: b.text.trim(), x: b.x, y: b.y, w: b.w ?? 40, kind: b.kind ?? "speech", tail: b.tail ?? "left", delay };
        }),
      };
    }),
  };
}

/** Writes the reader folder. Free: no calls to OpenRouter. Needs ffmpeg for the art. */
export async function buildReader(dir: string, c: Comic): Promise<string> {
  const out = join(dir, "reader");
  const data = readerData(c);
  await rm(out, { recursive: true, force: true });
  await mkdir(join(out, "art"), { recursive: true });
  await mkdir(join(out, "clips"), { recursive: true });
  await mkdir(join(out, "fonts"), { recursive: true });
  for (const p of c.panels) {
    ffmpeg(["-i", join(dir, p.art!), "-vf", "scale='min(1600,iw)':-2", "-q:v", "3", "-frames:v", "1", join(out, "art", `${p.id}.jpg`)]);
    if (p.status === "done" && p.clip) await copyFile(join(dir, p.clip), join(out, "clips", `${p.id}.mp4`));
  }
  for (const f of ["reader.css", "reader.js"]) await copyFile(join(TEMPLATE, f), join(out, f));
  for (const f of ["bricolage-400.woff2", "bricolage-600.woff2"]) await copyFile(join(FONTS, f), join(out, "fonts", f));
  const html = (await readFile(join(TEMPLATE, "index.html"), "utf8"))
    // Functions, not strings, as replacements: a "$&" or "$'" in a balloon is text, not a pattern.
    .replaceAll("{{title}}", () => escapeHtml(titleCase(c.name)))
    .replace("{{data}}", () => JSON.stringify(data).replace(/</g, "\\u003c"));
  await writeFile(join(out, "index.html"), html);
  return out;
}

function titleCase(name: string): string {
  const words = name.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}
