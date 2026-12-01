# mischief-motion-comic

A comic page becomes a motion comic: the page is split into panels along its gutters, each panel becomes a 3 second clip, and a static reader plays them in reading order, each clip cropped back to its panel's shape, with the speech balloons drawn on top as text. Click, tap, swipe or use the arrow keys to turn. Built on [tbc/mischief-1](https://openrouter.ai/tbc/mischief-1) through OpenRouter.

![Panel 3 of a full-colour manga page: an otter courier in a yellow raincoat stands under a striped awning with a red umbrella while rain falls and steam rises from a cup of tea](media/otter-courier/p3.gif)

The sample: one generated three-panel page ([page](samples/otter-courier.jpg), [the split](media/otter-courier/panels.jpg)), with panel 3 animated as one 3 s 480p clip for $0.015 and 22 s of wall time (`media/runs.jsonl`). The page and the clip came to $0.154 together. Panel 3 asked for a still camera and named the moving parts, the rain and the steam, and that is what moved: the otter stays in place. Panels 1 and 2 were left as still art to keep the demo cheap. The splitter found all three panels on the first try. Open [the reader](media/otter-courier/reader/index.html) from a clone to page through it with the balloons.

![The reader on a dark screen: panel 3 at its own shape, a speech balloon reading "Just in time for tea.", and Previous, 3 of 3, From the start below](media/otter-courier/reader.jpg)

What the clip shows about mischief on line art: the ink lines and flat colours held up well, but the action ("the cloak flaps in the wind") became the wanderer walking toward the camera and out of the frame, so the held last frame is a close-up of the cloak. For panels where the figure must stay put, use `"camera": "still"` and an action that names a part, not the person (for example "the cloak's hem flaps").

## Copy for AI

```text
Build a motion comic maker in this project using tbc/mischief-1 on OpenRouter: the user gives
a comic page or a set of panels, each panel becomes a short clip, and a static HTML reader
plays them in order with click, swipe or arrow keys to advance.
Use https://github.com/ZakKrevitt/mischief-motion-comic as the reference implementation,
especially src/mischief.ts (copy it in as-is), src/app/panels.ts, src/app/comic.ts,
src/app/reader.ts and AGENTS.md.
Steps: split a page into panels with an automatic guess from the gutters (rows and columns of
plain paper, cut recursively), drawn on a preview so the user can check it, and boxes the
user can fix by hand in a JSON file. For each panel the user can give the lettering as text,
and should animate clean art: remove balloons and captions first (an image model edit, or
clean art the user uploads), because a video model warps lettering. Pad each panel to 16:9
(mischief center-crops other shapes) and remember where the panel sits on that canvas.
Animate it with a short prompt for that panel (default: a gentle push in plus one small
action, and "keep the ink linework and flat colours"). In the reader, show each clip at the
panel's own shape by cropping back to that spot, play it once and hold the last frame, and
draw the balloons and captions as HTML on top, each after a short delay.
Default 3 s at 480p. Run at most 3 clips at once, and let the user animate only some panels.
Save each job id as soon as it is submitted, so a rerun polls instead of paying.
mischief limits: image to video only, every clip needs a start image AND a prompt. 16:9 only,
3 or 5 s, 480p (832x480) or 720p (1280x720), 16 fps, no audio, seed not repeatable.
The API is async: POST /api/v1/videos, poll the polling_url until completed, then download
/api/v1/videos/{id}/content?index=0 within 24 hours. Read the key from OPENROUTER_API_KEY in
.env and never hardcode it. Show the cost and wall time of every clip and the total. Never
retry a submit automatically: each submit is a paid generation.
```

## Quickstart

Needs Node 20.12 or newer and ffmpeg (to split the page, make the 16:9 canvases and build the reader).

```bash
git clone https://github.com/ZakKrevitt/mischief-motion-comic && cd mischief-motion-comic
npm install
cp .env.example .env                              # then paste your key from openrouter.ai/settings/keys
npm run comic -- path/to/page.png --dry-run       # split the page, list the panels and the price, nothing sent
npm run comic -- path/to/page.png                 # one 3 s 480p clip per panel ($0.015 each), then the reader
open media/comics/page/reader/index.html          # or double-click it
```

No key yet? Add `--offline`: every step runs with free placeholder clips (a slow zoom on each panel), marked offline in the reader, so you can check the split and the reader. Nothing is sent to OpenRouter.

No page yet? `npm run still -- --name otter-courier --prompt-file prompts/otter-courier.txt` draws a three-panel page with an image model (one paid call, roughly $0.15), saved in `samples/` as whatever format the model returns. Use only comics you made or have rights to.

## Fix the split, set the motion, add the lettering

The first run (or `--dry-run`) writes `media/comics/<name>/comic.json` and `panels.jpg`, the page with every detected box drawn on it. Check `panels.jpg`, then edit `comic.json`:

```json
{
  "id": "p2",
  "box": { "x": 40, "y": 580, "w": 390, "h": 580 },
  "camera": "still",
  "action": "sand drifts over the robot's feet, one antenna twitches",
  "balloons": [
    { "text": "Is that the old tower?", "x": 8, "y": 6, "w": 60 },
    { "text": "Day forty.", "x": 4, "y": 80, "kind": "caption" }
  ]
}
```

- `box` is the panel on the page, in pixels. Fix it, or split a panel the guess merged: shrink its box and add a panel with just an `id` and a `box`. The reader plays panels in the order they appear in the file.
- `camera` is `push` (default), `still`, `pan-left` or `pan-right`. `action` is the one thing that moves.
- `balloons` are drawn by the reader, never by the video model. `x`, `y` and `w` are percents of the panel. `kind` is `speech` (default), `thought` or `caption`; `tail` is `left`, `right` or `none`; `delay` is seconds after the panel appears.

Run the same command again: panels that have a clip are kept as they are, and the rest pick up your edits. `npm run reader -- <name>` rebuilds just the reader after you change balloons (free).

Lettering already on the art? `npm run clean -- <name> --panels 2,3` asks an image model to paint it out (one paid call per panel, roughly $0.15) and uses that clean art for the clip. Retype the text as balloons.

More options:

```bash
npm run comic -- --name page --panels 1,3           # animate only panels 1 and 3 (the rest show as still art)
npm run comic -- p1.png p2.png p3.png --name ep1    # separate panel images instead of a page
npm run comic -- page.png --fill "#101114"          # pad with a flat colour instead of blurred art
npm run comic -- page.png --duration 5 --resolution 720p
npm run comic -- --name page --retry-failed         # resubmit failed panels (each is a new paid clip)
```

## What you get

```text
media/comics/<name>/
  page.<ext>          your page, untouched
  panels.jpg          the page with the detected boxes
  comic.json          every panel: box, camera, action, balloons, state, job id, cost, wall time
  panels/<id>.png     each panel cut out (or its clean art)
  canvas/<id>.png     the panel on a 1280x720 canvas: what mischief sees
  clips/<id>.mp4      raw mischief clips
  reader/             index.html, reader.css, reader.js, art/, clips/: put this folder anywhere
```

The reader is plain files with no server and no build step. It works from disk and on any static host.

## What it costs

| Comic | Clips | Cost |
| --- | --- | --- |
| A 3-panel page, defaults (3 s, 480p) | 3 | $0.045 |
| A 6-panel page | 6 | $0.09 |
| A 6-panel page, 5 s at 720p | 6 | $0.30 |
| Lettering removed from 6 panels (`npm run clean`) | 6 images | about $0.90 |

Every clip shows the cost OpenRouter reported and its wall time; the run prints the total, and `media/runs.jsonl` keeps a line per run.

## How it works

1. The splitter reads the page in grayscale, takes the paper colour from the page's edge, and cuts along full-width rows of paper, then full-height columns inside each strip, then again inside those (`src/app/panels.ts`). A gutter has to be at least 0.8% of the page's shorter side thick, so a thin highlight inside the art does not split a panel.
2. Each panel is scaled to fit a 1280x720 canvas and centred, with the sides filled by a blurred copy of the panel or a flat colour. Where the panel sits on that canvas is saved as its `fit`.
3. Panels run three at a time. Each job id is saved the moment it is submitted, and the run stops early on a bad key, no credits or an outage (`src/app/jobs.ts`).
4. The reader shows each clip inside a box of the panel's shape, scaled and offset by `fit` so only the panel shows: the clip is never re-encoded. It plays once and holds the last frame, and the balloons fade in on their delays.

[AGENTS.md](AGENTS.md) has the details and the API facts.

## When not to use it

mischief makes fast, cheap drafts: 16:9 only, 3 or 5 s, 480p or 720p, no audio, and line art drifts a little in motion (lines wobble, flat colour picks up shading). Very tall or very wide panels use only part of the 16:9 frame, so they come out softer. Borderless panels, art that bleeds into the gutters and slanted gutters defeat the splitter: set those boxes by hand. For a finished motion comic, use these clips as an animatic and keep the motion small.

## Layout

```text
src/mischief.ts        the shared mischief client (from mischief-template, unchanged)
src/app/jobs.ts        resumable jobs: planned, submitted, done, failed; batch guard; totals
src/app/panels.ts      the gutter splitter and panel geometry
src/app/comic.ts       one comic: comic.json, crops, canvases, prompts, runs
src/app/reader.ts      builds the static reader; src/app/reader/ holds its HTML, CSS and JS
src/app/media.ts       ffmpeg: 16:9 canvas, offline placeholders
src/app/still.ts       a page from a prompt, or lettering removed from a panel (image model on OpenRouter)
scripts/               comic, reader, clean, still and sample commands
prompts/               the prompt for the sample page
AGENTS.md              for coding agents: API facts, states, rules, how to extend
DESIGN.md              the reader's design brief
```

## Keys

The key lives only in `.env`, which git ignores. `npm install` turns on a pre-push hook that refuses to push anything that looks like a key, in the files or in history. Run it by hand with `npm run check-keys`.

## License

MIT. The reader font in `assets/fonts/` is Bricolage Grotesque under the SIL Open Font License (`assets/fonts/OFL.txt`).
