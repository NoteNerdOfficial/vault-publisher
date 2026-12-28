// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureCanvases } from "../publish/canvasImages";
import { DEFAULT_TILES, DrawnDesign, tileDesigns, tilesOf } from "./designTiles";

const PNG = `data:image/png;base64,${btoa("x".repeat(300))}`;
const ENLARGE = { maxSide: 8192, maxArea: 24_000_000, timeoutMs: 100, pollMs: 5 };

/** What each canvas had drawn on it, since jsdom draws nothing. */
let drawn: Array<{ scale: number; x: number; y: number; width: number; height: number }>;
let blankAt: (x: number, y: number) => boolean;

beforeEach(() => {
  drawn = [];
  blankAt = () => false;
  const proto = HTMLCanvasElement.prototype;
  vi.spyOn(proto, "getContext").mockImplementation((() => ({
    getImageData: () => {
      const last = drawn[drawn.length - 1];
      return { data: [0, 0, 0, last && blankAt(last.x, last.y) ? 0 : 255] };
    },
  })) as never);
  vi.spyOn(proto, "toDataURL").mockImplementation(() => PNG);
});
afterEach(() => vi.restoreAllMocks());

function embed(width: number, height: number, opts: { hook?: boolean; prototype?: boolean } = {}) {
  const root = document.createElement("div");
  const el = root.appendChild(document.createElement("span"));
  el.className = "dc-embed" + (opts.prototype ? " is-prototype" : "");
  el.setAttribute("aria-label", "Shop");
  const own = el.appendChild(document.createElement("canvas"));
  own.className = "dc-embed-canvas";
  if (opts.prototype) {
    const stage = el.appendChild(document.createElement("div"));
    stage.className = "dc-embed-proto";
    stage.style.width = "700px";
    stage.appendChild(document.createElement("canvas"));
  } else {
    const shown = Math.min(700, width);
    own.style.width = `${shown}px`;
    own.style.height = `${(shown * height) / width}px`;
  }
  const design: DrawnDesign = {
    width,
    height,
    draw: (c, scale, x, y) => void drawn.push({ scale, x, y, width: c.width, height: c.height }),
  };
  if (opts.hook ?? true) Object.assign(el, { drawDesign: () => design });
  return { root, canvas: own };
}

const cut = (root: HTMLElement, options = {}) => tileDesigns(root, { ...DEFAULT_TILES, ...options }, ENLARGE);

describe("tileDesigns", () => {
  it("covers a very large design at life size or better, with no gaps", async () => {
    const { root, canvas } = embed(15_000, 15_000);
    expect(await cut(root)).toBe(1);
    const { width, height, size, life, tiles } = tilesOf(canvas)!;
    expect(width).toBeGreaterThanOrEqual(15_000);
    expect(width * height).toBeLessThanOrEqual(DEFAULT_TILES.maxArea * 1.001);
    expect(life).toBe(15_000);
    expect(tiles).toHaveLength(Math.ceil(width / size) * Math.ceil(height / size));
    expect(drawn.reduce((sum, d) => sum + d.width * d.height, 0)).toBe(width * height);
    expect(canvas.hasAttribute("data-osp-zoomable")).toBe(true);
  });

  it("leaves a design one picture holds at life size", async () => {
    expect(await cut(embed(3500, 500).root)).toBe(0);
    expect(await cut(embed(300, 200).root)).toBe(0);
    expect(drawn).toHaveLength(0);
  });

  it("leaves a design whose plugin cannot draw a part of it", async () => {
    expect(await cut(embed(15_000, 15_000, { hook: false }).root)).toBe(0);
  });

  it("publishes a large frame that plays a prototype as one picture with tiles", async () => {
    const { root } = embed(15_000, 7500, { prototype: true });
    expect(await cut(root)).toBe(1);
    expect(root.querySelector(".dc-embed-proto")).toBeNull();
    const still = root.querySelector<HTMLCanvasElement>("canvas:not(.dc-embed-canvas)")!;
    expect(tilesOf(still)).toBeDefined();
    expect(still.getAttribute("data-osp-shown-width")).toBe("700");
    expect(still.getAttribute("data-osp-shown-height")).toBe("350");
  });

  it("leaves an ordinary prototype playing in its own layers", async () => {
    const { root } = embed(1440, 900, { prototype: true });
    expect(await cut(root)).toBe(0);
    expect(root.querySelector(".dc-embed-proto")).not.toBeNull();
  });

  it("cuts a design too tall for one picture to be any wider", async () => {
    const { root, canvas } = embed(1440, 48_000);
    expect(await cut(root)).toBe(1);
    expect(tilesOf(canvas)!.width).toBe(2880);
  });

  it("draws smaller when the tiles weigh too much, and gives up in the end", async () => {
    const first = embed(15_000, 15_000);
    await cut(first.root, { maxBytes: 300 * 30 });
    expect(tilesOf(first.canvas)!.width).toBeLessThan(15_000);

    const second = embed(15_000, 15_000);
    expect(await cut(second.root, { maxBytes: 1 })).toBe(0);
    expect(tilesOf(second.canvas)).toBeUndefined();
  });

  it("publishes the tiles beside the picture, leaving out empty ones", async () => {
    const { root, canvas } = embed(15_000, 15_000);
    blankAt = (x, y) => x === 0 && y === 0;
    await cut(root);
    blankAt = () => false;
    const count = tilesOf(canvas)!.tiles.length;
    canvas.width = canvas.height = 10;
    const wanted = new Set<string>();
    captureCanvases(root, "notes/page.html", { want: (image) => wanted.add(image.path) });

    const info = JSON.parse(root.querySelector("img")!.getAttribute("data-osp-tiles")!);
    expect(info.folder).toBe("../assets/generated/");
    expect(info.life).toBe(15_000);
    expect(info.files).toHaveLength(count);
    expect(info.files[0]).toBe(0);
    expect(wanted.has(`assets/generated/${info.files[1]}`)).toBe(true);
  });
});
