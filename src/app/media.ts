/**
 * ffmpeg helpers: put art on a 16:9 canvas, turn a clip into a seamless loop, export
 * MP4, WebM and PNG frames, and make free offline placeholder clips.
 *
 * mischief has no last_frame, so a clip never ends where it started. Two ways to loop it:
 *   pingpong   play forward, then backward. Always seamless; motion reverses halfway.
 *   crossfade  fade the last 0.5 s into the first 0.5 s. Motion keeps going one way; the
 *              loop is 0.5 s shorter and a fast move can ghost during the fade.
 */

import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Engine } from "./jobs.ts";

export type LoopMode = "pingpong" | "crossfade";
export const LOOP_MODES: readonly LoopMode[] = ["pingpong", "crossfade"];
export const CROSSFADE_S = 0.5;

export function hasFfmpeg(): boolean {
  try {
    execFileSync("ffmpeg", ["-hide_banner", "-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export function ffmpeg(args: string[]): void {
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: ["ignore", "ignore", "pipe"] });
}

/** Width and height of an image or video. */
export function probeSize(file: string): { width: number; height: number } {
  const out = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0:s=x", file], { encoding: "utf8" }).trim();
  const [width, height] = out.split("x").map(Number);
  if (!width || !height) throw new Error(`Could not read the size of ${file}.`);
  return { width, height };
}

/** Length of a video in seconds. */
export function probeDuration(file: string): number {
  const out = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file], { encoding: "utf8" }).trim();
  const s = Number(out);
  if (!Number.isFinite(s) || s <= 0) throw new Error(`Could not read the length of ${file}.`);
  return s;
}

/** Number of video frames (decodes the file, so use it on short clips). */
export function probeFrames(file: string): number {
  const out = execFileSync("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", file], { encoding: "utf8" }).trim();
  const n = Number(out);
  if (!Number.isInteger(n) || n < 2) throw new Error(`Could not count the frames of ${file}.`);
  return n;
}

/** Edges of solid black bars painted into an image, in pixels, or null when there are none. */
export interface Bars {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * Finds letterbox or pillarbox bars that an image model painted inside the frame. A row or
 * column counts as a bar only when nearly every pixel in it is near black, so a dark night
 * sky is not mistaken for one. Bands thinner than 1% of the side are ignored.
 */
export function findBars(file: string): Bars | null {
  const { width, height } = probeSize(file);
  const gray = execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", file, "-frames:v", "1", "-vf", "format=gray", "-f", "rawvideo", "-"], { maxBuffer: width * height + 1024 });
  const dark = (i: number) => gray[i]! < 18;
  const rowIsBar = (y: number) => {
    let n = 0;
    for (let x = 0; x < width; x++) if (dark(y * width + x)) n++;
    return n >= width * 0.98;
  };
  const colIsBar = (x: number, y0: number, y1: number) => {
    let n = 0;
    for (let y = y0; y < y1; y++) if (dark(y * width + x)) n++;
    return n >= (y1 - y0) * 0.98;
  };
  let top = 0;
  while (top < height / 3 && rowIsBar(top)) top++;
  let bottom = 0;
  while (bottom < height / 3 && rowIsBar(height - 1 - bottom)) bottom++;
  let left = 0;
  while (left < width / 3 && colIsBar(left, top, height - bottom)) left++;
  let right = 0;
  while (right < width / 3 && colIsBar(width - 1 - right, top, height - bottom)) right++;
  const bars = {
    top: top >= height * 0.01 ? top : 0,
    bottom: bottom >= height * 0.01 ? bottom : 0,
    left: left >= width * 0.01 ? left : 0,
    right: right >= width * 0.01 ? right : 0,
  };
  return bars.top || bars.bottom || bars.left || bars.right ? bars : null;
}

/** Crops painted-in bars off an image. Returns the bars it removed, or null (and writes nothing) when there were none. */
export function trimBars(input: string, output: string): Bars | null {
  const bars = findBars(input);
  if (!bars) return null;
  const { width, height } = probeSize(input);
  ffmpeg(["-i", input, "-vf", `crop=${width - bars.left - bars.right}:${height - bars.top - bars.bottom}:${bars.left}:${bars.top}`, "-frames:v", "1", output]);
  return bars;
}

export type PadFill = "blur" | `#${string}`;

/**
 * Places art on a 1280x720 canvas without cropping it: the art is scaled to fit and
 * centred, and the sides are filled with a blurred, dimmed copy of the art ("blur") or a
 * flat colour ("#rrggbb"). mischief center-crops anything that is not 16:9, which cuts
 * the top and bottom off portrait art; this keeps all of it.
 */
export function padTo169(input: string, output: string, fill: PadFill = "blur"): void {
  const W = 1280, H = 720;
  if (fill === "blur") {
    ffmpeg([
      "-i", input,
      "-filter_complex",
      `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},gblur=sigma=30,eq=brightness=-0.08:saturation=0.85[bg];` +
        `[0:v]scale=${W}:${H}:force_original_aspect_ratio=decrease[fg];` +
        `[bg][fg]overlay=(W-w)/2:(H-h)/2,format=rgb24`,
      "-frames:v", "1", output,
    ]);
    return;
  }
  if (!/^#[0-9a-fA-F]{6}$/.test(fill)) throw new Error(`Fill must be "blur" or a colour like #20242c, got ${fill}.`);
  ffmpeg([
    "-i", input,
    "-vf", `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=0x${fill.slice(1)},format=rgb24`,
    "-frames:v", "1", output,
  ]);
}

/**
 * Turns a clip into a seamless loop (see the top of this file). Output is H.264 MP4.
 * Ping-pong drops the repeated frame at each turn, so nothing stutters at the seam.
 */
export function makeLoop(input: string, output: string, mode: LoopMode = "pingpong"): void {
  if (mode === "pingpong") {
    const n = probeFrames(input);
    ffmpeg([
      "-i", input, "-an",
      "-filter_complex",
      `[0:v]split[f][r];[r]reverse,trim=start_frame=1:end_frame=${n - 1},setpts=PTS-STARTPTS[b];[f][b]concat=n=2:v=1:a=0,format=yuv420p[out]`,
      "-map", "[out]", "-c:v", "libx264", "-crf", "20", "-preset", "medium", "-movflags", "+faststart", output,
    ]);
    return;
  }
  const d = probeDuration(input);
  const f = CROSSFADE_S;
  if (d <= f * 3) throw new Error(`The clip is ${d.toFixed(2)} s, too short for a ${f} s crossfade.`);
  // Body: f..d. Head: 0..f. Fading the end of the body into the head makes the loop end
  // on the frame at f, which is where the body starts again.
  ffmpeg([
    "-i", input, "-an",
    "-filter_complex",
    `[0:v]split[a][b];[a]trim=start=${f},setpts=PTS-STARTPTS[body];[b]trim=end=${f},setpts=PTS-STARTPTS[head];` +
      `[body][head]xfade=transition=fade:duration=${f}:offset=${(d - 2 * f).toFixed(3)},format=yuv420p[out]`,
    "-map", "[out]", "-c:v", "libx264", "-crf", "20", "-preset", "medium", "-movflags", "+faststart", output,
  ]);
}

/** A VP9 WebM copy, for engines and browsers that prefer it. */
export function toWebm(input: string, output: string): void {
  ffmpeg(["-i", input, "-an", "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "34", "-row-mt", "1", "-pix_fmt", "yuv420p", output]);
}

/** Every frame as a numbered PNG (frame_0001.png ...), for sprite sheets and game engines. */
export async function toPngFrames(input: string, dir: string): Promise<number> {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  ffmpeg(["-i", input, "-start_number", "1", join(dir, "frame_%04d.png")]);
  return probeFrames(input);
}

/** One frame as a JPEG poster. */
export function poster(input: string, output: string, atS = 0, width = 640): void {
  ffmpeg(["-ss", String(atS), "-i", input, "-frames:v", "1", "-vf", `scale=${width}:-2:flags=lanczos`, "-q:v", "4", output]);
}

/** A looping GIF for READMEs. */
export function gif(input: string, output: string, width = 480, fps = 12): void {
  ffmpeg([
    "-i", input,
    "-vf", `fps=${fps},scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=sierra2_4a`,
    "-loop", "0", output,
  ]);
}

/**
 * A free stand-in for mischief, for trying the whole pipeline without a key. It makes a
 * slow "breathing" zoom on the start image with a small sway. Runs made with it are marked
 * offline everywhere they show, so nobody mistakes them for real output. Nothing is sent anywhere.
 */
export function offlineEngine(scratch: string, duration: number): Engine {
  let n = 0;
  return {
    async submit(req) {
      n += 1;
      const id = `offline-${n}`;
      const out = join(scratch, `${id}.mp4`);
      await mkdir(dirname(out), { recursive: true });
      const frames = Math.round(duration * 16);
      const phase = (n % 5) * 0.7;
      ffmpeg([
        "-loop", "1", "-i", String(req.image),
        "-vf",
        `scale=1664:960,zoompan=z='1.06+0.03*sin(2*PI*on/${frames}+${phase})':x='iw/2-(iw/zoom/2)+8*sin(2*PI*on/${frames})':y='ih/2-(ih/zoom/2)':d=${frames}:s=832x480:fps=16,format=yuv420p`,
        "-frames:v", String(frames), "-c:v", "libx264", "-preset", "veryfast", out,
      ]);
      return { id, polling_url: out, status: "completed", usage: { cost: 0 } };
    },
    async poll(job) {
      return job;
    },
    async download(job) {
      return new Uint8Array(await readFile(job.polling_url));
    },
  };
}
