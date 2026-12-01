# AGENTS.md

Notes for coding agents working in this repo or copying the motion comic maker into another project.

## What this repo is

A command line pipeline on [tbc/mischief-1](https://openrouter.ai/tbc/mischief-1) plus a static reader: a comic page is split into panels along its gutters, each panel goes onto a 16:9 canvas and becomes a short clip, and the reader plays the clips in reading order, cropped back to each panel's shape, with balloons drawn as HTML on top. No framework and no runtime dependencies: plain HTML, CSS and browser JavaScript for the reader, and ffmpeg for images and media.

```text
src/mischief.ts        shared client, copied unchanged from mischief-template
src/app/jobs.ts        processCell / runCells: the explicit job states, resume, batch guard, totals
src/app/panels.ts      splitPanels (recursive XY-cut on gutters), fitIn169, checkBox, readGray
src/app/comic.ts       Comic and Panel types, comic.json on disk, crops, canvases, prompts, runComic, cropToPanel
src/app/reader.ts      readerData and buildReader; src/app/reader/ is the reader's HTML, CSS and JS
src/app/media.ts       ffmpeg helpers and the offline engine
src/app/still.ts       image model calls: a page from a prompt, or an edit (lettering removal)
scripts/comic.ts       the run: split, plan, price, generate, build the reader, print the bill
scripts/reader.ts      rebuild the reader only
scripts/clean.ts       remove lettering from chosen panels (paid image edits)
scripts/sample.ts      copy a finished comic into media/<name>/ for the README
```

## The model, in short

The full table with sources is in [mischief-template's AGENTS.md](https://github.com/ZakKrevitt/mischief-template/blob/main/AGENTS.md). What matters here:

- Image and prompt are both required. Every panel sends its canvas and its prompt.
- 16:9 only: 480p is 832x480, 720p is 1280x720, 16 fps. Anything else is center-cropped by the model, which would cut a tall panel in half. That is why the canvas step exists.
- 3 or 5 s, no audio. Default here: 3 s at 480p.
- $0.005 per second at 480p, $0.01 at 720p. One panel is $0.015 (3 s, 480p) to $0.05 (5 s, 720p).
- 16 to 27 s per clip in our runs. Three in flight.
- The seed is not deterministic. No `last_frame`.
- Outputs expire after about 24 hours; each clip is downloaded as soon as it finishes.
- Line art drifts: lines wobble and flat colour picks up shading. Every prompt ends with a line asking to keep the ink linework and flat colours, and no new characters or text.

## Prices for your own estimate

| What | Price |
| --- | --- |
| mischief clip, 480p | $0.005 per second |
| mischief clip, 720p | $0.01 per second |
| A page from `npm run still`, or one panel cleaned by `npm run clean` | about $0.15 per image on google/gemini-3-pro-image-preview (the reported cost is printed) |

## How a run works

Every panel has one explicit state, saved in `comic.json` after every change (temp file, then rename):

| State | Meaning | What a rerun does |
| --- | --- | --- |
| `planned` | nothing sent | submits it (if chosen with `--panels`, or no `--panels` given) |
| `submitted` | a paid job exists; `job_id` and `polling_url` saved | polls it, never resubmits |
| `done` | clip saved under `clips/`, cost and wall time recorded | skips it |
| `failed` | the job failed, or a submit got no answer | skips it, unless `--retry-failed` |

- A submit rejected with a 4xx is free: the panel stays `planned` with the error.
- A submit that got a 5xx or network error may have started a job with no id we know, so the panel is `failed` with the price-table estimate as its cost and a pointer to https://openrouter.ai/activity. The total counts it.
- After submit, only a terminal job state (failed, cancelled, expired, or a 410 or a download error after the job's `expires_at`) fails a panel. A job that failed before completing costs nothing; one that completed and then could not be downloaded was billed, so it keeps its reported cost (or the estimate, marked estimated). Any other error (timeout, 429, 5xx) leaves it `submitted` for the next run to poll.
- `runCells` runs three at a time and feeds every outcome to the client's `createBatchGuard()`. It stops at the first 401, 402, 403 or missing key, after 3 submits in a row that failed with a 5xx, network error or 429, or after 5 submits that may have been billed.
- `preparePanels` rebuilds the crop, canvas, fit and prompt of every panel that is `planned` or `failed`, so hand edits to `comic.json` apply. It never touches a `submitted` or `done` panel: its clip belongs to the art and prompt it was made from.
- The CLI prints each panel's cost (reported, or the estimate marked "estimated") and wall time, then the comic's total. Real runs append a line to `media/runs.jsonl`.

## The splitter

`splitPanels` in `src/app/panels.ts`, on a grayscale copy of the page:

- Paper is the most common grey along the page's outer edge, so white, cream and dark pages all work.
- A row or column is paper when 98% of its pixels are within 24 levels of that grey. A band of paper rows at least 0.8% of the page's shorter side thick is a gutter; thinner bands (a highlight in the art) are not.
- It cuts full-width gutters into strips, then full-height gutters inside each strip, then rows again, up to three levels, trimming paper off every piece. Pieces under 8% of the page's width or height are dropped. If no row gutter exists, it tries columns first.
- Reading order is the order of the cuts: top to bottom, left to right inside a strip. Manga (right to left) needs the column order reversed; add an option rather than changing the default.
- Black bars painted inside a generated page are trimmed first (`trimBars`), or they would read as one big panel.

## The reader

- `buildReader` writes `reader/index.html` with the comic embedded as JSON (every `<` escaped, so balloon text cannot close the script), plus `reader.css`, `reader.js`, the fonts, `art/<id>.jpg` and `clips/<id>.mp4`.
- The crop: the panel's box keeps its own aspect ratio, and the 16:9 video inside it is sized `1280 / fit.w` by `720 / fit.h` of the box and offset by `-fit.x / fit.w` and `-fit.y / fit.h`, so only the panel's part of the canvas shows. Nothing is re-encoded. `cropToPanel` does the same crop with ffmpeg for GIFs and files.
- The panel's still art sits under the video and shows until the clip can play, and for panels with no clip.
- Each clip plays once and holds its last frame. Balloons fade in on their delays (the first at 0.8 s, then 0.9 s apart, unless set). With reduced motion, balloons show at once and clips wait for "Play this panel".
- Navigation: Next and Previous buttons, a click or tap on the panel, swipe, arrow keys, space, Page Up and Down, Home and End. The panel number is kept in the URL hash (`#p=2`).

## Rules

- Every submit is a paid generation. Never retry a submit automatically.
- Save the job id before doing anything else after a submit. Resuming never pays twice.
- Show the cost and wall time of every clip and the total. Offline runs say "offline" wherever a cost would show, and the reader says so too.
- The key comes from `OPENROUTER_API_KEY` in `.env`. Offline mode and the reader need no key.
- Lettering never goes through the video model: clean art in, balloons drawn by the reader.
- `src/mischief.ts` is shared. Change it in mischief-template first, then copy it here byte for byte.
- Use only comics the user made or has rights to.

## Extending

- More camera moves: add to `CAMERAS` in `src/app/comic.ts`. Keep them slow; fast moves smear line art.
- Page mode (every panel playing in place on the page): position each panel's box in percent of the page and reuse the same video crop inside each.
- Outpainting instead of padding: write a function with `padTo169`'s shape that calls an image model, and use it in `preparePanels`. Keep `fit` pointing at the original panel.
- Run `npm test` (offline: a fake engine; ffmpeg draws a test page) and `npm run typecheck` before pushing.

## What broke or surprised

- The first sample (a desert page, since replaced) had panel 1 ask for "push" and "the cloak flaps in the wind". mischief walked the wanderer toward the camera and out of the frame instead, so the reader holds a last frame that is mostly cloak. The line art itself held in the frames checked (start, middle, end): lines stayed clean and the flat colour stayed flat. Name the moving part, not the person, and use `still` when the figure must stay in place.
- The second sample (the otter courier) applied that: panel 3 used `still` and named the rain and the steam. Both moved and the otter held still, at the same $0.015.

- The first reader design used a cream page, which the Impeccable detector flagged as a reflex choice. A dark reading room suits a guided view better: the panel is the only colour on screen.
- A generated still from the living-portraits kit came back with black letterbox bars painted inside the frame. A comic page with bars would split as one big panel, so pages are trimmed first, and page prompts ask for no bars without the full-bleed line (which would fight the gutters).
- Panels added to `comic.json` by hand with only an id and a box had no state, so the run skipped them. `loadComic` now fills in the rest.
