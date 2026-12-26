// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { DEFAULT_ENLARGE, enlargeDesigns } from "./enlargeDesigns";

const COLUMN = 700;
const OPTIONS = { ...DEFAULT_ENLARGE, timeoutMs: 100, pollMs: 5 };

/**
 * An embed that draws as Design Canvas does: at the design's natural size,
 * or the width asked for, up to the room it has. `redraws: false` is one
 * that never notices the room it was given.
 */
function embed(natural: { width: number; height: number }, opts: { asked?: number; redraws?: boolean; prototype?: boolean } = {}) {
  const root = document.createElement("div");
  const el = root.appendChild(document.createElement("span"));
  el.className = "dc-embed" + (opts.prototype ? " is-prototype" : "");
  if (opts.asked) el.setAttribute("width", String(opts.asked));
  Object.defineProperty(el, "clientWidth", { get: () => parseFloat(el.style.width) || COLUMN });
  const canvas = el.appendChild(document.createElement("canvas"));
  canvas.className = "dc-embed-canvas";
  const draw = () => {
    const width = Math.min(parseFloat(el.getAttribute("width") ?? "") || natural.width, el.clientWidth);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${(natural.height * width) / natural.width}px`;
  };
  draw();
  if (opts.redraws ?? true) new MutationObserver(() => setTimeout(draw, 20)).observe(el, { attributes: true });
  return { root, el, canvas };
}

describe("enlargeDesigns", () => {
  it("draws a shrunk flow at its natural size and remembers the size shown", async () => {
    const { root, el, canvas } = embed({ width: 3500, height: 500 });
    const done = enlargeDesigns(root, OPTIONS);
    expect(await done).toBe(1);
    expect(canvas.getAttribute("data-osp-shown-width")).toBe("700");
    expect(canvas.getAttribute("data-osp-shown-height")).toBe("100");
    expect(canvas.style.width).toBe("3500px");
    expect(canvas.hasAttribute("data-osp-zoomable")).toBe(true);
    expect(el.hasAttribute("style")).toBe(false);
  });

  it("sees past a width the note asked for, and puts it back", async () => {
    const { root, el, canvas } = embed({ width: 3500, height: 500 }, { asked: 350 });
    expect(await enlargeDesigns(root, OPTIONS)).toBe(1);
    expect(canvas.getAttribute("data-osp-shown-width")).toBe("350");
    expect(el.getAttribute("width")).toBe("350");
  });

  it("keeps a very large design within the limits", async () => {
    const { root, canvas } = embed({ width: 60_000, height: 30_000 });
    await enlargeDesigns(root, OPTIONS);
    const w = parseFloat(canvas.style.width);
    const h = parseFloat(canvas.style.height);
    expect(w).toBeGreaterThan(COLUMN);
    expect(w).toBeLessThanOrEqual(OPTIONS.maxSide);
    expect(w * h).toBeLessThanOrEqual(OPTIONS.maxArea);
  });

  it("offers zooming on a design too tall to draw any larger", async () => {
    const { root, canvas } = embed({ width: 1440, height: 48_000 });
    expect(await enlargeDesigns(root, OPTIONS)).toBe(0);
    expect(canvas.hasAttribute("data-osp-zoomable")).toBe(true);
    expect(canvas.style.width).toBe("700px");
  });

  it("leaves a design that already fits, and a prototype", async () => {
    expect(await enlargeDesigns(embed({ width: 300, height: 200 }).root, OPTIONS)).toBe(0);
    expect(await enlargeDesigns(embed({ width: 3500, height: 500 }, { prototype: true }).root, OPTIONS)).toBe(0);
  });

  it("gives up on an embed that does not redraw, and leaves it as it was", async () => {
    const { root, el, canvas } = embed({ width: 3500, height: 500 }, { redraws: false });
    expect(await enlargeDesigns(root, OPTIONS)).toBe(0);
    expect(canvas.hasAttribute("data-osp-shown-width")).toBe(false);
    expect(el.hasAttribute("style")).toBe(false);
  });
});
