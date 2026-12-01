// The motion comic reader: one panel at a time, in reading order.
// Next: the Next button, a click or tap on the panel, the right arrow, space, or a swipe left.
// Previous: the Previous button, the left arrow, or a swipe right. Home and End jump.
// Each clip plays once and holds its last frame; balloons appear on their delays.

(function () {
  const comic = JSON.parse(document.getElementById("comic").textContent);
  const stage = document.getElementById("stage");
  const count = document.getElementById("count");
  const prev = document.getElementById("prev");
  const next = document.getElementById("next");
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const panels = comic.panels;
  let index = Math.min(Math.max(Number(new URLSearchParams(location.hash.slice(1)).get("p") || 1) - 1, 0), panels.length - 1);

  document.getElementById("offline").hidden = !comic.offline;

  function build(p) {
    const frame = document.createElement("figure");
    frame.className = "panel";
    frame.style.setProperty("--aspect", String(p.aspect));

    const art = document.createElement("img");
    art.className = "art";
    art.src = p.art;
    art.alt = "";
    frame.append(art);

    if (p.clip) {
      const v = document.createElement("video");
      v.className = "clip";
      v.src = p.clip;
      v.muted = true;
      v.playsInline = true;
      v.preload = "auto";
      v.setAttribute("aria-hidden", "true");
      v.style.width = p.video.width + "%";
      v.style.height = p.video.height + "%";
      v.style.left = p.video.left + "%";
      v.style.top = p.video.top + "%";
      frame.append(v);
    }

    for (const b of p.balloons) {
      const el = document.createElement("p");
      el.className = "balloon " + b.kind + (b.kind === "speech" && b.tail !== "none" ? " tail-" + b.tail : "");
      el.textContent = b.text;
      el.style.left = b.x + "%";
      el.style.top = b.y + "%";
      el.style.width = b.w + "%";
      el.style.setProperty("--delay", reduceMotion ? "0s" : b.delay + "s");
      frame.append(el);
    }
    return frame;
  }

  function show(i) {
    index = (i + panels.length) % panels.length;
    const p = panels[index];
    const frame = build(p);
    stage.replaceChildren(frame);
    count.textContent = index + 1 + " of " + panels.length;
    prev.disabled = index === 0;
    next.textContent = index === panels.length - 1 ? "From the start" : "Next";
    history.replaceState(null, "", "#p=" + (index + 1));
    const v = frame.querySelector("video");
    if (v && !reduceMotion) {
      v.addEventListener("canplay", () => frame.classList.add("playing"), { once: true });
      v.play().catch(() => frame.classList.add("playing"));
    } else if (v) {
      // Reduced motion: the art stays; the clip plays only when asked.
      frame.classList.add("still");
      const play = document.createElement("button");
      play.type = "button";
      play.className = "play";
      play.textContent = "Play this panel";
      play.addEventListener("click", (e) => {
        e.stopPropagation();
        frame.classList.add("playing");
        v.play();
        play.remove();
      });
      frame.append(play);
    }
    frame.addEventListener("click", () => show(index + 1));
    // Warm the next clip so it starts without a gap.
    const after = panels[(index + 1) % panels.length];
    if (after.clip) {
      const link = document.createElement("link");
      link.rel = "preload";
      link.as = "video";
      link.href = after.clip;
      document.head.append(link);
    }
  }

  prev.addEventListener("click", () => show(index - 1));
  next.addEventListener("click", () => show(index + 1));
  addEventListener("keydown", (e) => {
    if (e.target.closest && e.target.closest("button") && (e.key === " " || e.key === "Enter")) return;
    if (e.key === "ArrowRight" || e.key === " " || e.key === "PageDown") (e.preventDefault(), show(index + 1));
    else if (e.key === "ArrowLeft" || e.key === "PageUp") (e.preventDefault(), index > 0 && show(index - 1));
    else if (e.key === "Home") show(0);
    else if (e.key === "End") show(panels.length - 1);
  });

  let startX = null;
  stage.addEventListener("pointerdown", (e) => (startX = e.clientX));
  stage.addEventListener("pointerup", (e) => {
    if (startX === null) return;
    const dx = e.clientX - startX;
    startX = null;
    if (Math.abs(dx) > 50) {
      e.stopPropagation();
      if (dx < 0) show(index + 1);
      else if (index > 0) show(index - 1);
      stage.dataset.swiped = "1";
    }
  });
  // A swipe also ends in a click on the panel; swallow that one.
  stage.addEventListener("click", (e) => {
    if (stage.dataset.swiped) {
      delete stage.dataset.swiped;
      e.stopPropagation();
    }
  }, true);

  show(index);
})();
