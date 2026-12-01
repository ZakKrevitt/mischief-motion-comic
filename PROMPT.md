# Copy for AI

Paste this into your coding agent.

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
