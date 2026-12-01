// Offline tests for the resumable job runner: no submit is ever paid for twice.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MischiefError, type VideoJob } from "../src/mischief.ts";
import { isTerminal, runCells, totals, type Engine, type JobCell } from "../src/app/jobs.ts";

const settings = { duration: 3 as const, resolution: "480p" as const };
const job = (id: string, extra: Partial<VideoJob> = {}): VideoJob => ({ id, polling_url: `https://openrouter.ai/api/v1/videos/${id}`, status: "pending", ...extra });

/** Reported cost for j1, none for the rest. */
const n2 = (j: VideoJob) => (j.id === "j1" ? { cost: 0.015 } : undefined);

function cells(n: number): JobCell[] {
  return Array.from({ length: n }, (_, i) => ({ id: `c${i + 1}`, prompt: "breathe", status: "planned" as const }));
}

/** A fake engine. submitFn decides what each submit does; poll completes the job with a cost. */
function engine(submitFn: (n: number) => VideoJob | Error, pollFn?: (j: VideoJob) => VideoJob | Error, downloadFn?: () => Error) {
  const calls = { submits: 0, polls: [] as string[] };
  const e: Engine = {
    async submit() {
      calls.submits += 1;
      const r = submitFn(calls.submits);
      if (r instanceof Error) throw r;
      return r;
    },
    async poll(j) {
      calls.polls.push(j.id);
      const r = pollFn ? pollFn(j) : { ...j, status: "completed" as const, usage: { cost: 0.015 } };
      if (r instanceof Error) throw r;
      return r;
    },
    async download() {
      if (downloadFn) throw downloadFn();
      return new Uint8Array([0, 0, 0, 24]);
    },
  };
  return { e, calls };
}

async function run(list: JobCell[], e: Engine, retryFailed = false) {
  const dir = await mkdtemp(join(tmpdir(), "jobs-"));
  let saves = 0;
  const result = await runCells(list, { dir, settings, imageFor: () => "start.png", save: async () => void saves++, engine: e, retryFailed });
  return { ...result, dir, saves };
}

test("every cell is submitted once, saved and costed", async () => {
  const list = cells(4);
  const { e, calls } = engine((n) => job(`j${n}`));
  const { stopped, dir, saves } = await run(list, e);
  assert.equal(stopped, null);
  assert.equal(calls.submits, 4);
  assert.ok(list.every((c) => c.status === "done" && c.cost_usd === 0.015 && c.clip === `clips/${c.id}.mp4`));
  assert.ok(saves >= 8, "saved after submit and after done");
  assert.deepEqual([...(await readFile(join(dir, "clips", "c1.mp4")))], [0, 0, 0, 24]);
  assert.equal(totals(list, settings).spentUsd, 0.06);
});

test("a submitted cell is polled on the next run, never submitted again", async () => {
  const list = cells(2);
  list[0]!.status = "submitted";
  Object.assign(list[0]!, { job_id: "old", polling_url: "https://openrouter.ai/api/v1/videos/old" });
  const { e, calls } = engine((n) => job(`new${n}`));
  await run(list, e);
  assert.equal(calls.submits, 1, "only the planned cell is submitted");
  assert.ok(calls.polls.includes("old"));
  assert.equal(list[0]!.status, "done");
});

test("a poll timeout leaves the cell submitted with its job id", async () => {
  const list = cells(1);
  const { e } = engine(() => job("slow"), (j) => new MischiefError("Timed out", undefined, undefined, j, "poll"));
  await run(list, e);
  assert.equal(list[0]!.status, "submitted");
  assert.equal(list[0]!.job_id, "slow");
  assert.equal(totals(list, settings).inFlightUsd, 0.015);
});

test("a job that ends failed is free and terminal", async () => {
  const list = cells(1);
  const { e } = engine(() => job("bad"), (j) => new MischiefError("Job bad failed: blocked", undefined, undefined, { ...j, status: "failed" }, "job"));
  await run(list, e);
  assert.equal(list[0]!.status, "failed");
  assert.equal(list[0]!.cost_usd, 0);
});

test("a completed job whose download is gone is failed but still counted as spent", async () => {
  const list = cells(2);
  const { e } = engine((n) => job(`j${n}`), (j) => ({ ...j, status: "completed", usage: n2(j) }), () => new MischiefError("Gone", 410, undefined, undefined, "download"));
  await run(list, e);
  assert.ok(list.every((c) => c.status === "failed" && /billed/.test(c.error ?? "")));
  assert.equal(list[0]!.cost_usd, 0.015);
  assert.equal(list[0]!.cost_estimated, false);
  assert.equal(list[1]!.cost_usd, 0.015, "no reported cost: counted at the estimate");
  assert.equal(list[1]!.cost_estimated, true);
  assert.equal(totals(list, settings).spentUsd, 0.03);
});

test("a download network error after completion stays submitted and is collected next run", async () => {
  const list = cells(1);
  const { e } = engine(() => job("j1"), undefined, () => new MischiefError("fetch failed", undefined, undefined, undefined, "download"));
  await run(list, e);
  assert.equal(list[0]!.status, "submitted");
  const again = engine(() => job("never"));
  await run(list, again.e);
  assert.equal(again.calls.submits, 0);
  assert.equal(list[0]!.status, "done");
});

test("a 4xx at submit leaves the cell planned and free", async () => {
  const list = cells(1);
  const { e } = engine(() => new MischiefError("OpenRouter 400: bad", 400, "", undefined, "submit"));
  await run(list, e);
  assert.equal(list[0]!.status, "planned");
  assert.equal(list[0]!.cost_usd, undefined);
  assert.match(list[0]!.error!, /400/);
});

test("a 5xx at submit is failed, counted at the estimate, and says to check activity", async () => {
  const list = cells(1);
  const { e } = engine(() => new MischiefError("OpenRouter 502", 502, "", undefined, "submit"));
  await run(list, e);
  assert.equal(list[0]!.status, "failed");
  assert.equal(list[0]!.cost_usd, 0.015);
  assert.equal(list[0]!.cost_estimated, true);
  assert.match(list[0]!.error!, /openrouter\.ai\/activity/);
  assert.equal(totals(list, settings).spentUsd, 0.015);
});

test("a bad key stops the batch: the rest stay planned", async () => {
  const list = cells(9);
  const { e, calls } = engine(() => new MischiefError("OpenRouter 401: bad key", 401, "", undefined, "submit"));
  const { stopped } = await run(list, e);
  assert.ok(stopped && /key and credits/.test(stopped));
  assert.ok(calls.submits <= 3, `at most one submit per worker, got ${calls.submits}`);
  assert.ok(list.every((c) => c.status === "planned"));
});

test("repeated server errors stop the batch", async () => {
  const list = cells(12);
  const { e, calls } = engine(() => new MischiefError("OpenRouter 503", 503, "", undefined, "submit"));
  const { stopped } = await run(list, e);
  assert.ok(stopped && /kept failing/.test(stopped));
  assert.ok(calls.submits < 12 && calls.submits <= 5, `stopped early, got ${calls.submits}`);
});

test("failed cells are skipped unless retryFailed", async () => {
  const list = cells(2);
  list[1]!.status = "failed";
  const first = engine((n) => job(`a${n}`));
  await run(list, first.e);
  assert.equal(first.calls.submits, 1);
  const second = engine((n) => job(`b${n}`));
  await run(list, second.e, true);
  assert.equal(second.calls.submits, 1);
  assert.equal(list[1]!.status, "done");
});

test("a download error after the job's expires_at is terminal, so the cell is not retried forever", () => {
  const job = { id: "j1", polling_url: "/api/v1/videos/j1", status: "completed" as const, usage: { cost: 0.025 } };
  const after = new MischiefError("OpenRouter 403 on GET /content", 403, undefined, { ...job, expires_at: 1 }, "download");
  const before = new MischiefError("OpenRouter 403 on GET /content", 403, undefined, { ...job, expires_at: Date.now() / 1000 + 3600 }, "download");
  assert.equal(isTerminal(after), true, "past expires_at: the output is gone");
  assert.equal(isTerminal(before), false, "still within expires_at: resume it");
  assert.equal(isTerminal(new MischiefError("Not found", 404, undefined, job, "download")), false, "a bare 404 stays resumable");
});
