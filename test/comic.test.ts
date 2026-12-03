// The comic pipeline with a fake OpenRouter: split, canvases, runs, resume, reader.
// Uses ffmpeg (to draw a test page and cut panels); no network, no key.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { VideoJob } from "../src/mischief.ts";
import type { Engine } from "../src/app/jobs.ts";
import { CAMERAS, DEFAULT_ACTION, KEEP_STYLE, checkBalloons, loadComic, openComic, preparePanels, promptFor, runComic, saveComic, selectPanels, summary, type Panel } from "../src/app/comic.ts";
import { buildReader, readerData } from "../src/app/reader.ts";
import { ffmpeg, probeSize } from "../src/app/media.ts";

let PAGE = "";
const settings = { name: "test", duration: 3 as const, resolution: "480p" as const };

before(async () => {
  const dir = await mkdtemp(join(tmpdir(), "comic-page-"));
  PAGE = join(dir, "page.png");
  // A 900x1200 page: one wide panel over two tall ones, black frames, off-white paper.
  ffmpeg([
    "-f", "lavfi", "-i", "color=c=0xf4f1ea:s=900x1200",
    "-f", "lavfi", "-i", "testsrc2=s=820x500",
    "-f", "lavfi", "-i", "testsrc2=s=390x580",
    "-f", "lavfi", "-i", "smptebars=s=390x580",
    "-filter_complex",
    "[0][1]overlay=40:40[a];[a][2]overlay=40:580[b];[b][3]overlay=470:580," +
      "drawbox=x=40:y=40:w=820:h=500:color=black:t=4,drawbox=x=40:y=580:w=390:h=580:color=black:t=4,drawbox=x=470:y=580:w=390:h=580:color=black:t=4",
    "-frames:v", "1", PAGE,
  ]);
});

function engine() {
  const calls = { submits: 0, images: [] as string[] };
  const e: Engine = {
    async submit(req) {
      calls.submits += 1;
      calls.images.push(String(req.image));
      return { id: `j${calls.submits}`, polling_url: `https://openrouter.ai/api/v1/videos/j${calls.submits}`, status: "pending" } as VideoJob;
    },
    async poll(j) {
      return { ...j, status: "completed", usage: { cost: 0.015 } };
    },
    async download() {
      return new Uint8Array([0, 0, 0, 24]);
    },
  };
  return { e, calls };
}

async function fresh() {
  const dir = join(await mkdtemp(join(tmpdir(), "comic-")), "c");
  const c = await openComic(dir, [PAGE], settings);
  await preparePanels(dir, c);
  return { dir, c };
}

test("the prompt is camera + action + keep the line art, with a default action", () => {
  assert.equal(promptFor({ camera: "still", action: "dust blows across the dunes" }), `${CAMERAS.still} Dust blows across the dunes. ${KEEP_STYLE}`);
  assert.equal(promptFor({ camera: "push", action: "" }), `${CAMERAS.push} ${DEFAULT_ACTION} ${KEEP_STYLE}`);
  assert.throws(() => promptFor({ camera: "zoom" as never, action: "" }), /camera must be/);
});

test("a page becomes three panels with crops, canvases and fits", async () => {
  const { dir, c } = await fresh();
  assert.deepEqual(c.panels.map((p) => p.id), ["p1", "p2", "p3"]);
  assert.deepEqual(c.panels[0]!.box, { x: 40, y: 40, w: 820, h: 500 });
  const p2 = c.panels[1]!;
  assert.deepEqual(p2.size, { width: 390, height: 580 });
  assert.deepEqual(probeSize(join(dir, p2.canvas!)), { width: 1280, height: 720 });
  assert.deepEqual(p2.fit, { x: 398, y: 0, w: 484, h: 720 });
  assert.ok(existsSync(join(dir, "panels.jpg")));
  const saved = await loadComic(dir);
  assert.equal(saved.panels[2]!.canvas, "canvas/p3.png");
});

test("--panels sends only the chosen panels; a rerun never pays twice", async () => {
  const { dir, c } = await fresh();
  const { e, calls } = engine();
  await runComic(dir, c, { panels: selectPanels(c, "2"), engine: e });
  assert.equal(calls.submits, 1);
  assert.ok(calls.images[0]!.endsWith(join("canvas", "p2.png")));
  assert.deepEqual(c.panels.map((p) => p.status), ["planned", "done", "planned"]);
  assert.equal(summary(c).spentUsd, 0.015);

  const again = await loadComic(dir);
  await preparePanels(dir, again);
  const second = engine();
  await runComic(dir, again, { engine: second.e });
  assert.equal(second.calls.submits, 2, "only the two panels without a clip");
  assert.equal(summary(again).spentUsd, 0.045);
});

test("editing comic.json changes panels without clips, never a panel already paid for", async () => {
  const { dir, c } = await fresh();
  const { e } = engine();
  await runComic(dir, c, { panels: selectPanels(c, "p1"), engine: e });
  const edited = await loadComic(dir);
  edited.panels[0]!.action = "the banners flap";
  edited.panels[0]!.box = { x: 0, y: 0, w: 100, h: 100 };
  edited.panels[1]!.action = "sand blows past";
  edited.panels[1]!.camera = "pan-left";
  await saveComic(dir, edited);
  await preparePanels(dir, edited);
  assert.match(edited.panels[1]!.prompt, /pans slowly to the left\. Sand blows past\./);
  assert.deepEqual(edited.panels[0]!.size, { width: 820, height: 500 }, "the done panel keeps its art and fit");
  assert.equal(edited.panels[0]!.prompt, c.panels[0]!.prompt);
});

test("separate images are one panel each, in the order given", async () => {
  const dir = join(await mkdtemp(join(tmpdir(), "comic-")), "c");
  const c = await openComic(dir, [PAGE, PAGE], settings);
  await preparePanels(dir, c);
  assert.deepEqual(c.panels.map((p) => [p.id, p.source, p.box]), [["p1", "sources/p1.png", undefined], ["p2", "sources/p2.png", undefined]]);
  assert.deepEqual(c.panels[0]!.size, { width: 900, height: 1200 });
});

test("an existing comic resumes, and offline and real comics never share a folder", async () => {
  const { dir } = await fresh();
  await assert.rejects(openComic(dir, [PAGE], settings), /already exists/);
  await assert.rejects(openComic(dir, [], { ...settings, offline: true }), /made with mischief/);
  const resumed = await openComic(dir, [], settings);
  assert.equal(resumed.panels.length, 3);
});

test("selectPanels takes numbers or ids and refuses unknown ones", async () => {
  const { c } = await fresh();
  assert.deepEqual(selectPanels(c, "1, p3").map((p) => p.id), ["p1", "p3"]);
  assert.throws(() => selectPanels(c, "9"), /No panel p9/);
});

test("balloons are checked before the reader is built", () => {
  const p = { id: "p1", balloons: [{ text: "Hi", x: 10, y: 10 }] } as unknown as Panel;
  assert.doesNotThrow(() => checkBalloons(p));
  for (const bad of [{ text: " ", x: 1, y: 1 }, { text: "a", x: 120, y: 1 }, { text: "a", x: 1, y: 1, kind: "shout" }, { text: "a", x: 1, y: 1, delay: 30 }]) {
    assert.throws(() => checkBalloons({ ...p, balloons: [bad] } as unknown as Panel));
  }
});

test("the reader crops each clip back to its panel and shows art where there is no clip", async () => {
  const { dir, c } = await fresh();
  const { e } = engine();
  await runComic(dir, c, { panels: selectPanels(c, "2"), engine: e });
  c.panels[1]!.balloons = [{ text: "Is that </script><b>the tower?", x: 8, y: 6 }, { text: "Yes.", x: 50, y: 70, delay: 3 }, { text: "Go. That's $& and $' now.", x: 50, y: 80 }];
  const data = readerData(c);
  assert.equal(data.panels[0]!.clip, null);
  const p2 = data.panels[1]!;
  assert.equal(p2.clip, "clips/p2.mp4");
  // fit is 484x720 at 398,0: the 16:9 video is 1280/484 of the panel's width, shifted left by 398/484.
  assert.deepEqual(p2.video, { width: 264.463, height: 100, left: -82.231, top: -0 });
  assert.deepEqual(p2.balloons.map((b) => b.delay), [0.8, 3, 3.9]);

  const out = await buildReader(dir, c);
  const html = await readFile(join(out, "index.html"), "utf8");
  assert.ok(!html.includes("</script><b>"), "balloon text cannot close the data script");
  assert.ok(html.includes("\\u003c/script>"));
  assert.ok(!html.includes("{{title}}"), "every title placeholder is filled");
  assert.ok(html.includes("That's $& and $' now."), "a $ pattern in a balloon stays as text");
  for (const f of ["reader.js", "reader.css", "fonts/bricolage-600.woff2", "art/p1.jpg", "art/p3.jpg", "clips/p2.mp4"]) assert.ok(existsSync(join(out, f)), f);
  assert.ok(!existsSync(join(out, "clips", "p1.mp4")));
});

test("a panel added by hand needs only an id and a box", async () => {
  const { dir, c } = await fresh();
  c.panels.push({ id: "p4", box: { x: 40, y: 40, w: 400, h: 250 } } as unknown as Panel);
  await saveComic(dir, c);
  const again = await loadComic(dir);
  await preparePanels(dir, again);
  const p4 = again.panels[3]!;
  assert.equal(p4.status, "planned");
  assert.equal(p4.source, "page.png");
  assert.deepEqual(p4.size, { width: 400, height: 250 });
  assert.match(p4.prompt, /pushes in/);
});


test("repeated numeric and named panel selections submit each panel once", async () => {
  const { dir, c } = await fresh();
  const selected = selectPanels(c, "1,1,p1,2,p2");
  assert.deepEqual(selected.map((p) => p.id), ["p1", "p2"]);
});
