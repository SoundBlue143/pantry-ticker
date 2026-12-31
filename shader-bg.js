/* Dot-grid background — adapted from the Paper Shaders dot-grid concept
   (Apache-2.0, via the 21st.dev ShaderBackground component the user supplied).
   Reimplemented as a lightweight 2D canvas instead of WebGL: same calm dot
   wave, far cheaper on phones. Monochrome green only — the base fills the
   page, dots are a lighter tint of the dark green, intensity kept low.
   Fallbacks: status under prefers-reduced-motion (one static frame), pauses
   when the tab is hidden or an opaque overlay (camera/sheets) covers the
   page, DPR and pixel load are capped, and if canvas is unavailable the
   body's matte --bg shows through. */
(() => {
  "use strict";
  const canvas = document.getElementById("shader-bg");
  if (!canvas || !canvas.getContext) return;
  let ctx;
  try {
    ctx = canvas.getContext("2d");
  } catch (_) {
    return;
  }
  if (!ctx) return;

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let raf = 0;
  let retry = 0;
  let lastDraw = 0;
  let startTime = performance.now();

  function palette() {
    const dark = document.documentElement.dataset.theme === "dark";
    return dark
      ? { base: "#0b1c13", dot: "126,165,140" }
      : { base: "#edf2ec", dot: "104,138,116" };
  }

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.max(1, Math.round(window.innerWidth * dpr));
    canvas.height = Math.max(1, Math.round(window.innerHeight * dpr));
  }

  function overlayOpen() {
    return Boolean(document.querySelector(".overlay:not([hidden])"));
  }

  function draw(now) {
    const { base, dot } = palette();
    const W = canvas.width;
    const H = canvas.height;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, W, H);
    // Phone-friendly grid: wider spacing, small radii, low alpha. The wave
    // is slow so the page feels like matte paper, not a screensaver.
    const spacing = (window.innerWidth < 600 ? 26 : 30) * dpr;
    const t = reduced ? 0 : (now - startTime) * 0.001;
    let row = 0;
    for (let y = spacing * 0.5; y < H; y += spacing, row++) {
      let col = 0;
      for (let x = spacing * 0.5; x < W; x += spacing, col++) {
        const wave = 0.5 + 0.5 * Math.sin(col * 0.35 + row * 0.22 - t * 0.7);
        const jitter = 0.85 + 0.3 * Math.abs(Math.sin(col * 12.9898 + row * 78.233));
        const radius = (0.7 + wave * 1.15) * jitter * dpr;
        const alpha = 0.10 + wave * 0.16;
        ctx.fillStyle = `rgba(${dot},${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  function frame(now) {
    raf = 0;
    if (document.visibilityState !== "visible") return;
    if (overlayOpen()) {
      // Camera/sheet overlays are opaque: stop painting underneath them.
      retry = window.setTimeout(() => { retry = 0; raf = requestAnimationFrame(frame); }, 450);
      return;
    }
    if (now - lastDraw < 33) { // ~30fps is plenty for a slow wave
      raf = requestAnimationFrame(frame);
      return;
    }
    lastDraw = now;
    draw(now);
    raf = requestAnimationFrame(frame);
  }

  function kick() {
    startTime = performance.now() - (lastDraw ? 0 : 0);
    if (!raf && !retry && !reduced && document.visibilityState === "visible") {
      raf = requestAnimationFrame(frame);
    }
  }

  let resizeTimer = 0;
  window.addEventListener("resize", () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      resize();
      if (reduced) draw(0);
    }, 120);
  }, { passive: true });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      if (reduced) draw(0);
      else kick();
    } else {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      if (retry) window.clearTimeout(retry);
      retry = 0;
    }
  });

  resize();
  draw(0);
  if (!reduced) kick();
})();
