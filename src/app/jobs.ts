/**
 * Resumable clip jobs: the part of every run that talks to OpenRouter.
 *
 * Every clip is a cell with one explicit state:
 *   planned   -> nothing sent yet
 *   submitted -> a paid job exists at OpenRouter (job id saved); never submitted again
 *   done      -> clip saved
 *   failed    -> OpenRouter says the job failed, was cancelled or expired, or a submit
 *                ended with no answer (5xx or network) so a job may exist without an id;
 *                only an explicit retry submits it again
 *
 * A submit rejected with a 4xx leaves the cell planned (nothing was billed). Any error after
 * submit that is not terminal (timeout, 429, 5xx, network) leaves it submitted, so the next
 * run polls the same job instead of paying for a new one. A job that completed but whose clip
 * can no longer be downloaded (410) is failed and still counted as spent: it was billed.
 *
 * The caller owns where cells are stored: pass a save() that writes them, and it is called
 * after every state change, before anything else happens.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  downloadExpired,
  MischiefError,
  billingOutcome,
  createBatchGuard,
  download,
  estimateCostUsd,
  mapWithConcurrency,
  poll,
  resumableJob,
  shouldStopBatch,
  submit,
  type ClientOptions,
  type Duration,
  type Resolution,
  type VideoJob,
} from "../mischief.ts";

export type CellStatus = "planned" | "submitted" | "done" | "failed";

export interface JobCell {
  /** Stable id: lowercase letters, digits and dashes. Used in file names. */
  id: string;
  prompt: string;
  status: CellStatus;
  job_id?: string;
  polling_url?: string;
  /** Path of the MP4, relative to the run folder. */
  clip?: string;
  /**
   * What this cell cost: the reported cost when done, 0 when nothing was billed, or the
   * price-table estimate (cost_estimated true) when OpenRouter reported none or a failure
   * may have been billed.
   */
  cost_usd?: number;
  cost_estimated?: boolean;
  wall_time_s?: number;
  error?: string;
}

export interface ClipSettings {
  duration: Duration;
  resolution: Resolution;
  /** Sent as a label only: mischief does not promise the same clip for the same seed. */
  seed?: number;
}

/** The parts of the mischief client a run needs. Tests and offline mode swap these out. */
export interface Engine {
  submit: typeof submit;
  poll: typeof poll;
  download: typeof download;
}

export const mischiefEngine: Engine = { submit, poll, download };

export type BatchGuard = ReturnType<typeof createBatchGuard>;

export interface CellOptions {
  /** The run folder. Clips are written to clips/<id>.mp4 inside it. */
  dir: string;
  /** The start image for this cell, as a path the engine can read. */
  image: string;
  settings: ClipSettings;
  save: () => Promise<void>;
  engine?: Engine;
  client?: ClientOptions;
  guard?: BatchGuard;
}

/** Sends one cell (or polls it if it was already submitted) and records the outcome. Never throws for API errors. */
export async function processCell(cell: JobCell, opts: CellOptions): Promise<void> {
  const engine = opts.engine ?? mischiefEngine;
  const perClip = estimateCostUsd(opts.settings.duration, opts.settings.resolution);
  const started = Date.now();
  let job: VideoJob;
  if (cell.status !== "submitted") {
    try {
      job = await engine.submit(
        { image: opts.image, prompt: cell.prompt, duration: opts.settings.duration, resolution: opts.settings.resolution, seed: opts.settings.seed },
        opts.client,
      );
    } catch (err) {
      opts.guard?.failed(err);
      if (billingOutcome(err) === "not_billed") {
        Object.assign(cell, { status: "planned", error: message(err), cost_usd: undefined, cost_estimated: undefined });
      } else {
        // A 5xx or network error may have started a job we have no id for.
        Object.assign(cell, {
          status: "failed",
          cost_usd: perClip,
          cost_estimated: true,
          error: `${message(err).replace(/ The job may have started.*$/, "")} The submit got no answer, so a job may exist and may be billed: check https://openrouter.ai/activity before sending it again.`,
        });
      }
      await opts.save();
      return;
    }
    opts.guard?.succeeded();
    Object.assign(cell, { status: "submitted", job_id: job.id, polling_url: job.polling_url, error: undefined, cost_usd: undefined, cost_estimated: undefined });
    await opts.save();
  } else {
    job = { id: cell.job_id!, polling_url: cell.polling_url!, status: "pending" };
  }
  // Set once the job reports completed: from then on it is billed, even if the download fails.
  let completed: VideoJob | undefined;
  try {
    const done = await engine.poll(job, opts.client);
    completed = done;
    const video = await engine.download(done, opts.client);
    const clip = join("clips", `${cell.id}.mp4`);
    await mkdir(dirname(join(opts.dir, clip)), { recursive: true });
    await writeFile(join(opts.dir, clip), video);
    const cost = typeof done.usage?.cost === "number" ? done.usage.cost : null;
    Object.assign(cell, { status: "done", clip, cost_usd: cost ?? perClip, cost_estimated: cost === null, wall_time_s: seconds(started), error: undefined });
  } catch (err) {
    const terminal = isTerminal(err);
    const resumable = resumableJob(err);
    if (resumable && !terminal) Object.assign(cell, { job_id: resumable.id, polling_url: resumable.polling_url });
    // A job that failed, was cancelled or expired before completing is not billed. A job that
    // completed and then could not be downloaded (410: the output expired) was billed.
    const billed = completed ? (typeof completed.usage?.cost === "number" ? completed.usage.cost : null) : 0;
    Object.assign(cell, terminal
      ? { status: "failed", cost_usd: billed ?? perClip, cost_estimated: billed === null, error: completed ? `${message(err)} The job finished and was billed, but its clip could not be downloaded.` : message(err), wall_time_s: seconds(started) }
      : { status: "submitted", error: `${message(err)} Still at OpenRouter: run again to collect it without paying again.`, wall_time_s: seconds(started) });
  }
  await opts.save();
}

export interface RunOptions {
  dir: string;
  settings: ClipSettings;
  /** The start image for each cell. */
  imageFor: (cell: JobCell) => string;
  save: () => Promise<void>;
  engine?: Engine;
  client?: ClientOptions;
  concurrency?: number;
  retryFailed?: boolean;
  onCell?: (cell: JobCell) => void;
}

/** Which cells a run works on, and what the new submits will cost. Polling a submitted job is free. */
export function pendingCells<C extends JobCell>(cells: C[], settings: ClipSettings, retryFailed = false) {
  const todo = cells.filter((c) => c.status === "planned" || c.status === "submitted" || (retryFailed && c.status === "failed"));
  const toSubmit = todo.filter((c) => c.status !== "submitted").length;
  const perClip = estimateCostUsd(settings.duration, settings.resolution);
  return { cells: todo, toSubmit, perClip, plannedUsd: round(toSubmit * perClip) };
}

/**
 * Runs every pending cell, three at a time, and stops early when the batch guard says so
 * (bad key, no credits, or repeated server errors at submit). Cells already in flight finish;
 * the rest stay planned. Returns why it stopped, or null.
 */
export async function runCells(cells: JobCell[], opts: RunOptions): Promise<{ stopped: string | null }> {
  const { cells: todo } = pendingCells(cells, opts.settings, opts.retryFailed);
  // One writer at a time: saves are chained so concurrent cells never interleave writes.
  let saving = Promise.resolve();
  const save = () => (saving = saving.then(opts.save));
  const guard = createBatchGuard();
  let cause: unknown;
  const watched: BatchGuard = {
    succeeded: () => guard.succeeded(),
    failed: (err) => {
      const stop = guard.failed(err);
      if (stop) cause ??= err;
      return stop;
    },
    get stopped() {
      return guard.stopped;
    },
  };
  await mapWithConcurrency(todo, opts.concurrency ?? 3, async (cell) => {
    if (guard.stopped) return;
    await processCell(cell, { dir: opts.dir, image: opts.imageFor(cell), settings: opts.settings, save, engine: opts.engine, client: opts.client, guard: watched });
    opts.onCell?.(cell);
  });
  await saving;
  return { stopped: guard.stopped ? stopReason(cause) : null };
}

/** A sentence for the person running the batch. */
export function stopReason(cause: unknown): string {
  return shouldStopBatch(cause)
    ? `OpenRouter refused the submit (${message(cause)}). Check the key and credits; the clips not sent are still planned.`
    : `Submits kept failing (${message(cause)}), so OpenRouter may be down or rate limiting. Check https://openrouter.ai/activity for failed submits that were billed, then run again later.`;
}

/**
 * True only when OpenRouter says the job is over: failed, cancelled or expired, or its output is
 * gone (a 410, or a download error after the job's expires_at). Resuming such a job can never work.
 */
export function isTerminal(err: unknown): boolean {
  if (!(err instanceof MischiefError)) return false;
  if (err.phase === "job") return true;
  const status = err.job?.status;
  if (status === "failed" || status === "cancelled" || status === "expired") return true;
  return err.status === 410 || downloadExpired(err);
}

/** Counts and money over a set of cells. Spent counts done and failed cells; in flight is what submitted jobs will cost. */
export function totals(cells: JobCell[], settings: ClipSettings) {
  const perClip = estimateCostUsd(settings.duration, settings.resolution);
  const count = (s: CellStatus) => cells.filter((c) => c.status === s).length;
  const spent = cells.reduce((sum, c) => sum + (c.status === "done" || c.status === "failed" ? c.cost_usd ?? 0 : 0), 0);
  return {
    done: count("done"),
    failed: count("failed"),
    planned: count("planned"),
    submitted: count("submitted"),
    spentUsd: round(spent),
    inFlightUsd: round(count("submitted") * perClip),
    estimated: cells.some((c) => c.cost_estimated && (c.status === "done" || c.status === "failed")),
    wallTimeS: Math.round(cells.reduce((sum, c) => sum + (c.wall_time_s ?? 0), 0)),
  };
}

export function assertCellIds(cells: { id: string; prompt: string }[]): void {
  const seen = new Set<string>();
  for (const c of cells) {
    if (!/^[a-z0-9-]+$/.test(c.id)) throw new Error(`Id "${c.id}" must be lowercase letters, digits and dashes.`);
    if (seen.has(c.id)) throw new Error(`Id "${c.id}" appears twice.`);
    if (!c.prompt?.trim()) throw new Error(`"${c.id}" has no prompt; mischief needs one.`);
    seen.add(c.id);
  }
}

export function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function seconds(since: number): number {
  return Math.round((Date.now() - since) / 100) / 10;
}

export function round(usd: number): number {
  return Math.round(usd * 10_000) / 10_000;
}
