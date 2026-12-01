# DESIGN.md

## Surface brief: the reader

- Visitor mode: Experience. The visitor is inside the comic; the interface recedes.
- Visual direction: a guided-view reading room. A near-black ground, one panel at a time as large as it fits at its own shape, a thin black frame, and lettering on white balloons with ink borders, like a printed page.
- Intensity: restrained. The panel is the only colour on screen.
- Signature move: each clip plays once inside the panel's exact shape and holds its last frame, then the balloons settle in one after another.

These were chosen by the builder from the brief, not picked by the owner. Change them here first if the direction changes.

## System

| Token | Value | Use |
| --- | --- | --- |
| `--room` | `#121316` | Page ground |
| `--text` | `#ecebe6` | Controls, focus ring |
| `--text-2` | `#a3a29c` | Panel count, offline note |
| `--ink` | `#16171a` | Balloon text, borders and tails |
| `--balloon` | `#fffefa` | Balloon fill |
| caption | `#f6e7b8` | Caption box fill |

- Type: Bricolage Grotesque, bundled (400 and 600), upright only, sentence case. Balloon text scales with the panel (`cqi`), 13 to 22 px.
- Components: native buttons and a figure. No framework and no dependencies, so the reader runs from disk.

## Screen spec

- Goal: read the comic panel by panel.
- Primary action: Next (the button, a tap on the panel, a swipe, or the right arrow). On the last panel it reads "From the start".
- Decision order: the panel, then Previous, the count, Next, under it.
- States:
  - Loading a panel: its still art shows until the clip can play.
  - Playing: the clip plays once and holds; balloons fade in on their delays.
  - No clip: the panel's art, with balloons.
  - First panel: Previous is disabled.
  - Offline comic: a note under the controls says the clips are placeholders.
  - Reduced motion: balloons show at once, clips wait for "Play this panel".
  - Narrow screens: the panel fills the width; controls stay at 44 px tall.
