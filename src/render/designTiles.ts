/**
 * Cuts a very large design into tiles, so it stays sharp when zoomed.
 *
 * One picture can only be so big: a design 15,000 pixels square would take
 * 900 MB of memory, on the machine that draws it and on every reader's. So
 * `enlargeDesigns` stops well short of that, and a design past its limits
 * goes blurry as soon as it is looked at closely.
 *
 * Such a design is also drawn in squares at life size or better. The page
 * shows the one picture as before, and fetches the squares in view once a
 * reader zooms past what that picture holds (see `clientScript.ts`).
 *
 * This asks Design Canvas to draw one part at a time, which versions before
 * 0.8.2 cannot. Their designs publish as the one picture.
 */
import { DEFAULT_ENLARGE, EnlargeOptions, SHOWN_HEIGHT, SHOWN_WIDTH, ZOOMABLE, ZOOM_WORTH, roomFor } from "./enlargeDesigns";

/** What Design Canvas offers on an embed. The same shape as its `DrawnDesign`. */
export interface DrawnDesign {
  width: number;
  height: number;
  draw(canvas: HTMLCanvasElement, scale: number, x: number, y: number): void;
}

type DesignElement = HTMLElement & { drawDesign?: () => DrawnDesign | null };

export interface Tile {
  content: ArrayBuffer;
  extension: "png" | "webp";
}

export interface TiledDesign {
  /** The whole design in the tiles' own pixels. */
  width: number;
  height: number;
  /** The side of a tile. The last in a row or column is cut short. */
  size: number;
  /** The design's own width, which is what life size means. */
  life: number;
  /** Row by row. Null where nothing is drawn. */
  tiles: Array<Tile | null>;
}

export interface TileOptions {
  size: number;
  /** Most tile pixels to a design pixel. */
  maxScale: number;
  /** Total pixels over every tile. Bounds the time a build takes. */
  maxArea: number;
  /** Total bytes over every tile. Past it, the design is drawn smaller. */
  maxBytes: number;
  /** A PNG larger than this is a photograph, and saved as WebP. */
  photoBytes: number;
}

export const DEFAULT_TILES: TileOptions = {
  // Large, because each tile is a request to GitHub when publishing.
  size: 3072,
  maxScale: 2,
  maxArea: 400_000_000,
  maxBytes: 60_000_000,
  photoBytes: 3_000_000,
};

/** WebP encodes slowly, so a few are left to run beside the drawing. */
const ENCODING_AT_ONCE = 4;

const tiled = new WeakMap<HTMLCanvasElement, TiledDesign>();

/** The tiles cut for a canvas by `tileDesigns`, if it needed any. */
export function tilesOf(canvas: HTMLCanvasElement): TiledDesign | undefined {
  return tiled.get(canvas);
}

/**
 * Cuts tiles for every design under `root` that one picture cannot hold at
 * life size, and returns how many did. Must run before `enlargeDesigns`,
 * whose work has to be read straight after it.
 */
export async function tileDesigns(
  root: HTMLElement,
  options: TileOptions = DEFAULT_TILES,
  enlarge: EnlargeOptions = DEFAULT_ENLARGE,
): Promise<number> {
  const dpr = window.devicePixelRatio || 1;
  let count = 0;
  for (const embed of Array.from(root.querySelectorAll<DesignElement>(".dc-embed"))) {
    const design = embed.drawDesign?.();
    // A prototype hides the embed's own canvas and plays in another.
    const playing = embed.classList.contains("is-prototype");
    const stage = embed.querySelector<HTMLElement>(
      playing ? ".dc-embed-proto" : "canvas.dc-embed-canvas",
    );
    if (!design || !stage) continue;
    const shown = parseFloat(stage.style.width) || stage.clientWidth;
    if (!(shown > 0) || design.width < shown * ZOOM_WORTH) continue;

    // What the one picture can hold.
    const room = roomFor(design.height / design.width, enlarge, dpr);
    const held = (Math.min(design.width, Math.max(shown, room)) * dpr) / design.width;
    if (held >= 1) continue;

    const area = design.width * design.height;
    let scale = Math.min(options.maxScale, Math.sqrt(options.maxArea / area));
    let result: TiledDesign | null = null;
    while (!result && scale > held * 1.25) {
      const made = await cut(design, scale, options);
      if (typeof made === "number") scale *= made;
      else result = made;
    }
    if (!result) continue;
    const canvas = playing ? still(design, held, shown) : (stage as HTMLCanvasElement);
    // A prototype cannot be played on the page, and its picture would be cut
    // off there: it is made of layers sized for the note.
    if (playing) stage.replaceWith(canvas);
    tiled.set(canvas, result);
    canvas.setAttribute(ZOOMABLE, "");
    count++;
  }
  return count;
}

/** The whole of a design as one picture, for a prototype, which has none. */
function still(design: DrawnDesign, scale: number, shown: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(design.width * scale));
  canvas.height = Math.max(1, Math.round(design.height * scale));
  canvas.setAttribute(SHOWN_WIDTH, String(shown));
  canvas.setAttribute(SHOWN_HEIGHT, String((shown * design.height) / design.width));
  design.draw(canvas, scale, 0, 0);
  return canvas;
}

/**
 * Draws every tile at one scale. Once they weigh too much it stops, and
 * returns how much smaller to draw them, going by the ones it has.
 */
async function cut(design: DrawnDesign, scale: number, options: TileOptions): Promise<TiledDesign | number> {
  const { size } = options;
  const width = Math.max(1, Math.round(design.width * scale));
  const height = Math.max(1, Math.round(design.height * scale));
  const tiles: Array<Tile | null> = [];
  const encoding = new Set<Promise<void>>();
  let bytes = 0;
  let done = 0;
  const smaller = () =>
    Math.min(0.8, 0.9 * Math.sqrt((options.maxBytes / bytes) * (done / (width * height))));

  const canvas = document.createElement("canvas");
  for (let y = 0; y < height; y += size) {
    for (let x = 0; x < width; x += size) {
      canvas.width = Math.min(size, width - x);
      canvas.height = Math.min(size, height - y);
      done += canvas.width * canvas.height;
      design.draw(canvas, scale, x, y);
      const index = tiles.push(null) - 1;
      if (!isEmpty(canvas)) {
        const png = dataUrlBytes(canvas.toDataURL("image/png"));
        if (png.byteLength <= options.photoBytes) {
          tiles[index] = { content: png, extension: "png" };
          bytes += png.byteLength;
        } else {
          const job = photo(canvas, png).then((tile) => {
            tiles[index] = tile;
            bytes += tile.content.byteLength;
            encoding.delete(job);
          });
          encoding.add(job);
          if (encoding.size >= ENCODING_AT_ONCE) await Promise.race(encoding);
        }
      }
      if (bytes > options.maxBytes) {
        await Promise.all(encoding);
        return smaller();
      }
      // Lets Obsidian answer clicks between tiles.
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    }
  }
  await Promise.all(encoding);
  if (bytes > options.maxBytes) return smaller();
  return { width, height, size, life: design.width, tiles };
}

/** A photograph as WebP, or the PNG it came with where that is no smaller. */
async function photo(canvas: HTMLCanvasElement, png: ArrayBuffer): Promise<Tile> {
  // Copied, since the canvas is drawn on again while this encodes.
  const copy = new OffscreenCanvas(canvas.width, canvas.height);
  copy.getContext("2d")?.drawImage(canvas, 0, 0);
  const blob = await copy.convertToBlob({ type: "image/webp", quality: 0.9 });
  if (blob.type !== "image/webp" || blob.size >= png.byteLength) {
    return { content: png, extension: "png" };
  }
  return { content: await blob.arrayBuffer(), extension: "webp" };
}

function isEmpty(canvas: HTMLCanvasElement): boolean {
  const data = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data;
  if (!data) return true;
  for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) return false;
  return true;
}

/** The bytes of a PNG data URL, or none if it is not one. */
export function dataUrlBytes(url: string): ArrayBuffer {
  const comma = url.indexOf(",");
  if (!url.startsWith("data:image/png") || comma < 0) return new ArrayBuffer(0);
  const binary = atob(url.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}
