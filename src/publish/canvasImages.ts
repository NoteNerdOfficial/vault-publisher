import { relativeTo } from "./assets";
import { hashContent } from "./incremental";
import { SHOWN_HEIGHT, SHOWN_WIDTH, ZOOMABLE } from "../render/enlargeDesigns";
import { TiledDesign, dataUrlBytes, tilesOf } from "../render/designTiles";

/**
 * Pictures that plugins draw into a `<canvas>`.
 *
 * A canvas keeps its pixels in memory, not in the markup, so a page
 * serialized with one has an empty box where the picture was. Plugins that
 * draw this way -- a design embedded from Design Canvas, a chart -- render
 * into the note like any other output and then vanish on publish.
 *
 * So each drawn canvas is read back as a PNG while the rendered note is still
 * live, published as a file of its own, and replaced with an `<img>` at the
 * size it was shown. Named by its content, so a picture that did not change
 * keeps its URL and an incremental publish has nothing new to upload.
 */

export interface CanvasImage {
  /** Where the picture goes in the published site. */
  path: string;
  content: ArrayBuffer;
}

export interface CanvasImageStats {
  /** Canvases replaced with a published image. */
  captured: number;
  /** Canvases with nothing drawn on them, left as they were. */
  blank: number;
  /** Canvases that could not be read back, with why, for the build report. */
  failed: string[];
}

export function emptyCanvasImageStats(): CanvasImageStats {
  return { captured: 0, blank: 0, failed: [] };
}

const FOLDER = "assets/generated/";

/** Set on the picture of a very large design: its tiles, for the site script. */
export const TILES = "data-osp-tiles";

/** Where a picture read from a canvas lives in the published site. */
export function canvasImageUrl(content: ArrayBuffer, extension = "png"): string {
  return `${FOLDER}canvas-${hashContent(content).replace(":", "-")}.${extension}`;
}

interface CanvasImageHost {
  /** Queues a generated image for publishing. Deduplicated by the caller. */
  want(image: CanvasImage): void;
}

/**
 * Replaces every drawn `<canvas>` under `root` with a published image.
 *
 * Must run on the live tree, after the note has settled and before it is
 * serialized: once serialized, the pixels are gone. `fromUrl` is the page's
 * own published URL, so the image reference is relative.
 */
export function captureCanvases(
  root: HTMLElement,
  fromUrl: string,
  host: CanvasImageHost,
): CanvasImageStats {
  const stats = emptyCanvasImageStats();
  for (const canvas of Array.from(root.querySelectorAll("canvas"))) {
    if (canvas.width < 2 || canvas.height < 2 || isBlank(canvas)) {
      stats.blank++;
      continue;
    }
    let content: ArrayBuffer;
    try {
      content = dataUrlBytes(canvas.toDataURL("image/png"));
    } catch (error) {
      // A canvas that drew a cross-origin image is "tainted" and refuses to
      // be read. It stays as it is, and the report says why it is empty.
      stats.failed.push(
        `${describe(canvas)}: ${error instanceof Error ? error.message : String(error)}`,
      );
      continue;
    }
    if (!content.byteLength) {
      stats.blank++;
      continue;
    }
    const path = canvasImageUrl(content);
    host.want({ path, content });

    const img = root.ownerDocument.createElement("img");
    img.className = "osp-canvas-image";
    img.setAttribute("src", relativeTo(fromUrl, path));
    img.setAttribute("alt", describe(canvas));
    const { width, height } = shownSize(canvas);
    // The site script gives these the controls a diagram has.
    if (canvas.hasAttribute(ZOOMABLE)) img.classList.add("osp-zoomable");
    img.setAttribute("width", String(width));
    img.setAttribute("height", String(height));
    img.setAttribute("loading", "lazy");
    const tiles = tilesOf(canvas);
    if (tiles) img.setAttribute(TILES, publishTiles(tiles, fromUrl, host));
    canvas.replaceWith(img);
    stats.captured++;
  }
  return stats;
}

/** Queues a design's tiles, and describes them for the page that shows them. */
function publishTiles(design: TiledDesign, fromUrl: string, host: CanvasImageHost): string {
  const files = design.tiles.map((tile) => {
    if (!tile) return 0;
    const path = canvasImageUrl(tile.content, tile.extension);
    host.want({ path, content: tile.content });
    return path.slice(FOLDER.length);
  });
  const { width, height, size, life } = design;
  // The folder on its own, since every tile is in it.
  const folder = relativeTo(fromUrl, `${FOLDER}x`).slice(0, -1);
  return JSON.stringify({ width, height, size, life: Math.round(life), folder, files });
}

/**
 * Whether nothing has been drawn. Only a 2D canvas can be asked; any other
 * kind is read back as it is, which for WebGL without a preserved buffer
 * gives an empty picture that the caller then counts as blank.
 */
function isBlank(canvas: HTMLCanvasElement): boolean {
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext("2d");
  } catch {
    return false;
  }
  if (!ctx) return false;
  let data: Uint8ClampedArray;
  try {
    data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  } catch {
    // Tainted: it has pixels, it just will not show them. Let the read-back
    // fail and be reported.
    return false;
  }
  for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) return false;
  return true;
}

/** The size the canvas was shown at, in CSS pixels, which is what the image should take. */
function shownSize(canvas: HTMLCanvasElement): { width: number; height: number } {
  const css = (value: string) => {
    const n = parseFloat(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  // A design redrawn larger for zooming is still shown at the note's size.
  let width = css(canvas.getAttribute(SHOWN_WIDTH) ?? "") || css(canvas.style.width) || canvas.clientWidth;
  let height = css(canvas.getAttribute(SHOWN_HEIGHT) ?? "") || css(canvas.style.height) || canvas.clientHeight;
  if (!width || !height) {
    // Not laid out and not sized by style: assume the backing store is at
    // the screen's density, as a plugin that draws sharply sets it up.
    const dpr = canvas.ownerDocument.defaultView?.devicePixelRatio || 1;
    width = canvas.width / dpr;
    height = canvas.height / dpr;
  }
  return { width: Math.round(width), height: Math.round(height) };
}

/** A label for the picture: the nearest accessible name, as the plugin gave it. */
function describe(canvas: HTMLCanvasElement): string {
  const own = canvas.getAttribute("aria-label");
  if (own) return own;
  const labelled = canvas.closest("[aria-label]");
  return labelled?.getAttribute("aria-label") ?? "";
}
