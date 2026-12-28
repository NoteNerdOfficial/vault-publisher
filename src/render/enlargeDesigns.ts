/**
 * Redraws a shrunk design embed at a size worth zooming into.
 *
 * Design Canvas draws an embed to fit the note, so a user flow several
 * screens wide becomes a picture a column wide, and no amount of zooming on
 * the published page brings back labels that were never drawn. It draws at
 * the design's natural size when there is room for it, so for the moment
 * before the picture is read the embed is given that room, and the size it
 * had in the note is written down for the page to show it at.
 *
 * Nothing is asked of the other plugin: a canvas that does not redraw is
 * published as it always was.
 */

/** Set on a canvas that was redrawn larger: the size it had in the note. */
export const SHOWN_WIDTH = "data-osp-shown-width";
export const SHOWN_HEIGHT = "data-osp-shown-height";

/** Set on a canvas with enough in it that the page should offer zooming. */
export const ZOOMABLE = "data-osp-zoomable";

/** How much larger than shown a design has to be before zooming is offered. */
export const ZOOM_WORTH = 1.5;

export interface EnlargeOptions {
  /** Longest side of the redrawn picture, in its own pixels. */
  maxSide: number;
  /** Total pixels in the redrawn picture. Bounds memory, and the PNG. */
  maxArea: number;
  /** How long to wait for the redraw before publishing what is there. */
  timeoutMs: number;
  pollMs: number;
}

export const DEFAULT_ENLARGE: EnlargeOptions = {
  maxSide: 8192,
  maxArea: 24_000_000,
  timeoutMs: 1_500,
  pollMs: 25,
};

/** The widest a picture of this shape may be drawn, in CSS pixels. */
export function roomFor(aspect: number, options: EnlargeOptions, dpr: number): number {
  return Math.floor(
    Math.min(
      options.maxSide,
      options.maxSide / aspect,
      Math.sqrt(options.maxArea / aspect),
    ) / dpr,
  );
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/**
 * Enlarges every shrunk design under `root`, and returns how many redrew.
 *
 * The caller must read the canvases straight after this resolves: the embeds
 * have their own width back by then, and will redraw to it on a later frame.
 */
export async function enlargeDesigns(
  root: HTMLElement,
  options: EnlargeOptions = DEFAULT_ENLARGE,
): Promise<number> {
  const dpr = window.devicePixelRatio || 1;
  const waiting: Array<{
    canvas: HTMLCanvasElement;
    width: number;
    height: number;
    restore: () => void;
  }> = [];

  // An embed playing a prototype hides this canvas and draws in its own.
  const canvases = root.querySelectorAll<HTMLCanvasElement>(
    ".dc-embed:not(.is-prototype) > canvas.dc-embed-canvas",
  );
  for (const canvas of Array.from(canvases)) {
    const embed = canvas.parentElement;
    const width = parseFloat(canvas.style.width);
    const height = parseFloat(canvas.style.height);
    if (!embed || !(width > 0) || !(height > 0)) continue;

    // Narrower than the note without having been asked to be: this is the
    // design's natural size, and there is nothing more to draw.
    const asked = embed.getAttribute("width");
    if (asked === null && width < embed.clientWidth - 1) continue;

    const room = roomFor(height / width, options, dpr);
    if (room < width * ZOOM_WORTH) {
      // Already about as large as a picture may be, as a very tall design is
      // at the width of a column. No sharper, but still worth a closer look.
      canvas.setAttribute(ZOOMABLE, "");
      continue;
    }

    const style = embed.getAttribute("style");
    embed.removeAttribute("width");
    embed.setAttribute("style", `${style ?? ""}; width: ${room}px; max-width: none`);
    waiting.push({
      canvas,
      width,
      height,
      restore: () => {
        if (style === null) embed.removeAttribute("style");
        else embed.setAttribute("style", style);
        if (asked !== null) embed.setAttribute("width", asked);
      },
    });
  }
  if (!waiting.length) return 0;

  const redrawn = (w: (typeof waiting)[number]) =>
    parseFloat(w.canvas.style.width) !== w.width;
  const deadline = performance.now() + options.timeoutMs;
  while (!waiting.every(redrawn) && performance.now() < deadline) {
    await sleep(options.pollMs);
  }

  let count = 0;
  for (const w of waiting) {
    if (redrawn(w)) {
      w.canvas.setAttribute(SHOWN_WIDTH, String(w.width));
      w.canvas.setAttribute(SHOWN_HEIGHT, String(w.height));
      if (parseFloat(w.canvas.style.width) >= w.width * ZOOM_WORTH) {
        w.canvas.setAttribute(ZOOMABLE, "");
      }
      count++;
    }
    w.restore();
  }
  return count;
}
