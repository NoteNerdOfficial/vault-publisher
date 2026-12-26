// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { canvasImageUrl, captureCanvases } from "./canvasImages";

/** A one-pixel PNG, as a canvas would hand it back. */
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==";

/** A canvas jsdom can answer for: its pixels, and what it reads back as. */
function canvas(root: HTMLElement, opts: { drawn?: boolean; tainted?: boolean; width?: number; height?: number } = {}): HTMLCanvasElement {
  const c = root.ownerDocument.createElement("canvas");
  c.width = opts.width ?? 200;
  c.height = opts.height ?? 100;
  const data = new Uint8ClampedArray(c.width * c.height * 4);
  if (opts.drawn ?? true) data[3] = 255;
  Object.defineProperty(c, "getContext", { value: () => ({ getImageData: () => ({ data }) }) });
  Object.defineProperty(c, "toDataURL", {
    value: () => {
      if (opts.tainted) throw new Error("The canvas has been tainted by cross-origin data.");
      return PNG;
    },
  });
  root.appendChild(c);
  return c;
}

function container(): HTMLElement {
  const root = document.createElement("div");
  document.body.appendChild(root);
  return root;
}

describe("captureCanvases", () => {
  it("replaces a drawn canvas with a published image at the size it was shown", () => {
    const root = container();
    const embed = root.appendChild(document.createElement("span"));
    embed.setAttribute("aria-label", "App › Sign in");
    const c = canvas(embed, { width: 800, height: 400 });
    c.style.width = "400px";
    c.style.height = "200px";
    const wanted: string[] = [];

    const stats = captureCanvases(root, "notes/page.html", { want: (image) => wanted.push(image.path) });

    expect(stats.captured).toBe(1);
    expect(root.querySelector("canvas")).toBeNull();
    const img = root.querySelector("img")!;
    expect(img.getAttribute("src")).toBe(`../${wanted[0]}`);
    expect(wanted[0]).toMatch(/^assets\/generated\/canvas-[0-9a-f]+-[0-9a-f]+\.png$/);
    expect(img.getAttribute("width")).toBe("400");
    expect(img.getAttribute("height")).toBe("200");
    expect(img.getAttribute("alt")).toBe("App › Sign in");
  });

  it("shows a design redrawn for zooming at the note's size, and marks it", () => {
    const root = container();
    const c = canvas(root, { width: 800, height: 400 });
    c.style.width = "4000px";
    c.style.height = "2000px";
    c.setAttribute("data-osp-shown-width", "700");
    c.setAttribute("data-osp-shown-height", "350");
    c.setAttribute("data-osp-zoomable", "");
    canvas(root);
    captureCanvases(root, "page.html", { want: () => undefined });

    const [large, plain] = Array.from(root.querySelectorAll("img"));
    expect(large.getAttribute("width")).toBe("700");
    expect(large.getAttribute("height")).toBe("350");
    expect(large.className).toBe("osp-canvas-image osp-zoomable");
    expect(plain.className).toBe("osp-canvas-image");
  });

  it("names a picture by its content, so the same picture is one file", () => {
    const root = container();
    canvas(root);
    canvas(root);
    const wanted = new Set<string>();
    captureCanvases(root, "page.html", { want: (image) => wanted.add(image.path) });
    expect(wanted.size).toBe(1);
    const bytes = Uint8Array.from(atob(PNG.split(",")[1]), (ch) => ch.charCodeAt(0)).buffer;
    expect([...wanted][0]).toBe(canvasImageUrl(bytes));
  });

  it("leaves a canvas with nothing drawn on it", () => {
    const root = container();
    canvas(root, { drawn: false });
    const stats = captureCanvases(root, "page.html", { want: () => expect.fail("nothing to publish") });
    expect(stats).toMatchObject({ captured: 0, blank: 1 });
    expect(root.querySelector("canvas")).not.toBeNull();
  });

  it("reports a canvas that refuses to be read, and leaves it", () => {
    const root = container();
    const embed = root.appendChild(document.createElement("span"));
    embed.setAttribute("aria-label", "Chart");
    canvas(embed, { tainted: true });
    const stats = captureCanvases(root, "page.html", { want: () => expect.fail("nothing to publish") });
    expect(stats.failed).toEqual(["Chart: The canvas has been tainted by cross-origin data."]);
    expect(root.querySelector("canvas")).not.toBeNull();
  });
});
