// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { overlayBundle } from "./overlayScript";
import { EDIT_CSS, EDIT_SCRIPT } from "./editScript";
import { largeDeck, tinyDeck } from "../../scripts/make-deck-fixture.mjs";

/**
 * The edit notch in the browser, against the real overlay. jsdom has no
 * layout, so every box is zero-sized: nothing is "page-sized", and a click
 * selects the outermost element under body that holds the target, which is
 * the rule with the sizes taken out.
 */

function meta(): string {
  return `<meta name="osp-review" content='${JSON.stringify({
    sourcePath: "Protos/deck.html",
    page: "proto/index.html",
    site: "Deck",
    reviewer: "Reviewer",
    stamp: true,
  })}'>`;
}

type Call = { url: string; body: Record<string, unknown> };
let calls: Call[];
let answers: Array<{ status: number; body: unknown }>;

function boot(ok = true): void {
  (window as unknown as { __ospEditBoot: unknown }).__ospEditBoot = {
    page: "proto/index.html",
    hash: "h0",
    ok,
    reason: ok ? undefined : "The file has changed since this preview was built.",
  };
  new Function("EDIT_CSS", EDIT_SCRIPT)(EDIT_CSS);
  new Function(overlayBundle())();
}

function shadow(): ShadowRoot {
  const host = document.getElementById("osp-overlay-host");
  if (!host?.shadowRoot) throw new Error("the overlay did not mount");
  return host.shadowRoot;
}

function click(target: Element | null, init: MouseEventInit = {}): void {
  if (!target) throw new Error("nothing to click");
  target.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true, cancelable: true, ...init }));
}

function key(name: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init });
  document.body.dispatchEvent(event);
  return event;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/*
 * By the mode button, not the E key: every earlier test's overlay is still
 * listening on the document, and a key would wake their edit modes too.
 */
function enter(): void {
  click(shadow().querySelector('.co-mode[data-mode="edit"]'));
}

function status(): string {
  return shadow().querySelector(".ed-status")?.textContent ?? "";
}

beforeEach(() => {
  calls = [];
  answers = [];
  sessionStorage.clear();
  localStorage.clear();
  window.requestAnimationFrame = ((fn: FrameRequestCallback) => setTimeout(() => fn(0), 1000) as unknown as number);
  window.cancelAnimationFrame = (id: number) => clearTimeout(id);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url === "/api/edit") {
        calls.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
        const answer = answers.shift() ?? { status: 500, body: { error: "no answer queued" } };
        return new Response(JSON.stringify(answer.body), { status: answer.status });
      }
      return new Response("{}", { status: 404 });
    }),
  );
  document.head.innerHTML = meta();
  document.body.innerHTML = [
    '<section data-osp-src="100" class="slide">',
    '<h1 data-osp-src="130">Title</h1>',
    '<p data-osp-src="160" id="lede">Words</p>',
    '<a data-osp-src="190" href="#next">Next</a>',
    "</section>",
  ].join("");
});

afterEach(() => {
  (window as unknown as { __ospEdit?: { exit(): void } }).__ospEdit?.exit();
  delete (window as unknown as { __ospEdit?: unknown }).__ospEdit;
  delete (window as unknown as { __ospEditBoot?: unknown }).__ospEditBoot;
  document.getElementById("osp-overlay-host")?.remove();
  vi.unstubAllGlobals();
});

describe("the edit mode", () => {
  it("joins the notch as a fourth mode, and only when the server sent it", () => {
    boot();
    const modes = shadow().querySelectorAll(".co-mode");
    expect(modes).toHaveLength(4);
    expect(modes[3].getAttribute("data-mode")).toBe("edit");
  });

  it("is not there on a page without the edit script", () => {
    new Function(overlayBundle())();
    expect(shadow().querySelectorAll(".co-mode")).toHaveLength(3);
    expect(shadow().querySelector('.co-mode[data-mode="edit"]')).toBeNull();
  });

  it("takes clicks away from the page and selects instead", () => {
    boot();
    enter();
    const followed = vi.fn();
    document.querySelector("a")!.addEventListener("click", followed);
    click(document.querySelector("a"));
    expect(followed).not.toHaveBeenCalled();
    expect(shadow().querySelector(".ed-crumb[data-current]")?.textContent).toBe("section.slide");
  });

  it("goes inside on a double-click, and back up with Esc", () => {
    boot();
    enter();
    const h1 = document.querySelector("h1")!;
    click(h1);
    h1.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    expect(shadow().querySelector(".ed-crumb[data-current]")?.textContent).toBe("h1");
    // Siblings at that depth are now one click away.
    click(document.querySelector("p"));
    expect(shadow().querySelector(".ed-crumb[data-current]")?.textContent).toBe("p#lede");
    key("Escape");
    expect(shadow().querySelector(".ed-crumb[data-current]")?.textContent).toBe("section.slide");
  });

  it("selects the card beside the one being worked in, not the whole page", () => {
    document.body.innerHTML =
      '<main data-osp-src="10"><section data-osp-src="20" class="pay"><button data-osp-src="30">Pay</button></section>' +
      '<section data-osp-src="60" class="order"><h2 data-osp-src="70">Order</h2></section></main>';
    boot();
    enter();
    const button = document.querySelector("button")!;
    click(button);
    button.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    button.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    expect(shadow().querySelector(".ed-crumb[data-current]")?.textContent).toBe("button");
    click(document.querySelector("h2"));
    expect(shadow().querySelector(".ed-crumb[data-current]")?.textContent).toBe("section.order");
  });

  it("keeps the page's own keys from running, and lets the overlay's through", () => {
    boot();
    enter();
    const turned = vi.fn();
    document.addEventListener("keydown", turned);
    key("ArrowRight");
    expect(turned).not.toHaveBeenCalled();
    key("v");
    expect(shadow().querySelector('.co-mode[data-mode="view"]')?.hasAttribute("data-active")).toBe(true);
    document.removeEventListener("keydown", turned);
  });

  it("deletes through the plugin, moves the stamps, and undoes", async () => {
    boot();
    enter();
    const h1 = document.querySelector("h1")!;
    click(h1);
    h1.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));

    answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [{ start: 125, end: 155, length: 0 }] } });
    key("Delete");
    await settle();

    expect(calls[0].body).toMatchObject({ page: "proto/index.html", hash: "h0", op: "delete", at: 130 });
    expect(document.querySelector("h1")).toBeNull();
    expect(document.querySelector("p")!.getAttribute("data-osp-src")).toBe("130");
    expect(status()).toContain("Deleted h1");

    answers.push({ status: 200, body: { hash: "h0", edits: [{ start: 125, end: 125, length: 30 }] } });
    key("z", { metaKey: true });
    await settle();

    expect(calls[1].body).toMatchObject({ op: "undo", id: "e1", hash: "h1" });
    const restored = document.querySelector("h1")!;
    expect(restored.nextElementSibling?.tagName).toBe("P");
    expect(restored.getAttribute("data-osp-src")).toBe("130");
    expect(document.querySelector("p")!.getAttribute("data-osp-src")).toBe("160");
  });

  it("asks twice before deleting something the page's script names", async () => {
    document.body.insertAdjacentHTML("beforeend", `<script>document.getElementById("lede")</script>`);
    boot();
    enter();
    const p = document.querySelector("p")!;
    click(p);
    p.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    key("Delete");
    await settle();
    expect(calls).toHaveLength(0);
    expect(status()).toContain("#lede");

    answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [{ start: 160, end: 190, length: 0 }] } });
    key("Delete");
    await settle();
    expect(calls).toHaveLength(1);
  });

  it("will not edit an element a script made, and says so", () => {
    document.querySelector("section")!.insertAdjacentHTML("beforeend", "<div class=made>Made</div>");
    boot();
    enter();
    const made = document.querySelector(".made")!;
    click(made, { altKey: true });
    expect(status()).toContain("Made by the page's script");
    expect(status()).toContain("rule for div.made");
    expect((shadow().querySelector(".ed-danger") as HTMLButtonElement).disabled).toBe(true);
  });

  it("stops at a conflict and offers a reload", async () => {
    boot();
    enter();
    click(document.querySelector("h1"), { altKey: true });
    answers.push({ status: 409, body: { conflict: true, error: "The file has changed since this page loaded." } });
    key("Delete");
    await settle();
    expect(document.querySelector("h1")).not.toBeNull();
    expect(status()).toContain("changed since this page loaded");
    expect((shadow().querySelector(".ed-danger") as HTMLButtonElement).disabled).toBe(true);
  });

  it("explains a page it cannot edit, and edits nothing", async () => {
    boot(false);
    enter();
    click(document.querySelector("h1"), { altKey: true });
    key("Delete");
    await settle();
    expect(calls).toHaveLength(0);
    expect(status()).toContain("changed since this preview was built");
  });

  it("duplicates the selection, re-stamps the copy, and undoes", async () => {
    boot();
    enter();
    click(document.querySelector("p"), { altKey: true });
    answers.push({
      status: 200,
      body: { id: "e1", hash: "h1", edits: [{ start: 190, end: 190, length: 30 }], relocated: [[160, 190]] },
    });
    key("d", { metaKey: true });
    await settle();

    expect(calls[0].body).toMatchObject({ op: "duplicate", at: 160 });
    const ps = document.querySelectorAll("p");
    expect(ps).toHaveLength(2);
    expect(ps[1].getAttribute("data-osp-src")).toBe("190");
    expect(document.querySelector("a")!.getAttribute("data-osp-src")).toBe("220");
    expect(status()).toContain("repeats the original's id");
    expect(shadow().querySelector(".ed-crumb[data-current]")?.textContent).toBe("p#lede");

    answers.push({ status: 200, body: { hash: "h0", edits: [{ start: 190, end: 220, length: 0 }] } });
    key("z", { metaKey: true });
    await settle();
    expect(document.querySelectorAll("p")).toHaveLength(1);
    expect(document.querySelector("a")!.getAttribute("data-osp-src")).toBe("190");
  });

  it("moves the selection one place with an arrow key, and undoes it", async () => {
    boot();
    enter();
    click(document.querySelector("h1"), { altKey: true });
    // h1 [130,160) goes after p [160,190): removed, then put back at 190.
    answers.push({
      status: 200,
      body: {
        id: "e1",
        hash: "h1",
        edits: [
          { start: 130, end: 160, length: 0 },
          { start: 190, end: 190, length: 30 },
        ],
        relocated: [[130, 160]],
      },
    });
    key("ArrowDown");
    await settle();

    expect(calls[0].body).toMatchObject({ op: "move", at: 130, target: 160, place: "after" });
    const order = () => Array.from(document.querySelectorAll("section > *")).map((n) => n.tagName);
    expect(order()).toEqual(["P", "H1", "A"]);
    expect(document.querySelector("p")!.getAttribute("data-osp-src")).toBe("130");
    expect(document.querySelector("h1")!.getAttribute("data-osp-src")).toBe("160");
    expect(document.querySelector("a")!.getAttribute("data-osp-src")).toBe("190");

    answers.push({
      status: 200,
      body: {
        hash: "h0",
        edits: [
          { start: 130, end: 130, length: 30 },
          { start: 160, end: 190, length: 0 },
        ],
      },
    });
    key("z", { metaKey: true });
    await settle();
    expect(order()).toEqual(["H1", "P", "A"]);
    expect(document.querySelector("h1")!.getAttribute("data-osp-src")).toBe("130");
    expect(document.querySelector("p")!.getAttribute("data-osp-src")).toBe("160");
  });

  it("says so rather than moving past the end", () => {
    boot();
    enter();
    click(document.querySelector("a"), { altKey: true });
    key("ArrowRight");
    expect(calls).toHaveLength(0);
    expect(status()).toContain("already last");
  });

  it("retypes an element's words, and puts them back on undo", async () => {
    boot();
    enter();
    const h1 = document.querySelector("h1")!;
    click(h1, { altKey: true });
    key("Enter");
    expect(h1.getAttribute("contenteditable")).toBeTruthy();
    h1.textContent = "New title";
    answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [{ start: 134, end: 139, length: 9 }] } });
    h1.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle();

    expect(calls[0].body).toMatchObject({ op: "text", at: 130, text: "New title" });
    expect(h1.hasAttribute("contenteditable")).toBe(false);
    expect(h1.textContent).toBe("New title");
    expect(document.querySelector("p")!.getAttribute("data-osp-src")).toBe("164");

    answers.push({ status: 200, body: { hash: "h0", edits: [{ start: 134, end: 143, length: 5 }] } });
    key("z", { metaKey: true });
    await settle();
    expect(h1.textContent).toBe("Title");
    expect(document.querySelector("p")!.getAttribute("data-osp-src")).toBe("160");
  });

  it("keeps the page's keys and the overlay's letters out of the words being typed", () => {
    boot();
    enter();
    const h1 = document.querySelector("h1")!;
    click(h1, { altKey: true });
    key("Enter");
    const page = vi.fn();
    document.addEventListener("keydown", page);
    h1.dispatchEvent(new KeyboardEvent("keydown", { key: "v", bubbles: true, cancelable: true }));
    expect(page).not.toHaveBeenCalled();
    expect(shadow().querySelector('.co-mode[data-mode="edit"]')?.hasAttribute("data-active")).toBe(true);
    document.removeEventListener("keydown", page);
  });

  it("types a space into a button instead of pressing it", () => {
    document.querySelector("section")!.insertAdjacentHTML("beforeend", '<button data-osp-src="300">Pay</button>');
    boot();
    enter();
    const button = document.querySelector("button[data-osp-src]")!;
    click(button, { altKey: true });
    key("Enter");
    const pressed = vi.fn();
    button.addEventListener("click", pressed);
    const space = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
    button.dispatchEvent(space);
    expect(space.defaultPrevented).toBe(true);
    // And a click inside the words being typed does not press it either.
    const inside = new MouseEvent("click", { bubbles: true, cancelable: true });
    button.dispatchEvent(inside);
    expect(inside.defaultPrevented).toBe(true);
    expect(pressed).not.toHaveBeenCalled();
  });

  it("cancels typing with Esc and sends nothing", async () => {
    boot();
    enter();
    const h1 = document.querySelector("h1")!;
    click(h1, { altKey: true });
    key("Enter");
    h1.textContent = "Scrap that";
    h1.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await settle();
    expect(calls).toHaveLength(0);
    expect(h1.textContent).toBe("Title");
  });

  it("puts the words back when the file refuses them", async () => {
    boot();
    enter();
    const h1 = document.querySelector("h1")!;
    click(h1, { altKey: true });
    key("Enter");
    h1.textContent = "Refused";
    answers.push({ status: 422, body: { error: "This holds more than plain text." } });
    h1.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle();
    expect(h1.textContent).toBe("Title");
    expect(status()).toContain("more than plain text");
  });

  it("will not retype an element that holds other elements", () => {
    boot();
    enter();
    click(document.querySelector("section"));
    expect((shadow().querySelectorAll(".ed-btn")[0] as HTMLButtonElement).textContent).toBe("Edit text");
    expect((shadow().querySelectorAll(".ed-btn")[0] as HTMLButtonElement).disabled).toBe(true);
  });

  it("drags the selection to a new place and shows where it will land", async () => {
    boot();
    enter();
    const h1 = document.querySelector("h1")!;
    const a = document.querySelector("a")!;
    click(h1, { altKey: true });
    // No layout in jsdom: the link is stood up as a box, and hit-testing
    // answers with it.
    a.getBoundingClientRect = () =>
      ({ left: 0, top: 100, width: 200, height: 40, right: 200, bottom: 140, x: 0, y: 100, toJSON: () => ({}) }) as DOMRect;
    document.elementsFromPoint = () => [a];

    const at = (type: string, x: number, y: number) =>
      h1.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }));
    at("pointerdown", 10, 10);
    // The link is inline, so its right half means "after it".
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 150, clientY: 130 }));
    expect(shadow().querySelector(".ed-drop")?.hasAttribute("hidden")).toBe(false);

    answers.push({
      status: 200,
      body: {
        id: "e1",
        hash: "h1",
        edits: [
          { start: 130, end: 160, length: 0 },
          { start: 220, end: 220, length: 30 },
        ],
        relocated: [[130, 190]],
      },
    });
    at("pointerup", 150, 130);
    at("click", 150, 130);
    await settle();

    expect(calls[0].body).toMatchObject({ op: "move", at: 130, target: 190, place: "after" });
    expect(Array.from(document.querySelectorAll("section > *")).map((n) => n.tagName)).toEqual(["P", "A", "H1"]);
    // The click that ended the drag did not change the selection.
    expect(shadow().querySelector(".ed-crumb[data-current]")?.textContent).toBe("h1");
  });

  /* --- moving like a design tool ---------------------------------------- */

  function box(n: Element, left: number, top: number, width: number, height: number): void {
    (n as HTMLElement).getBoundingClientRect = () =>
      ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
  }

  function dragOn(n: Element) {
    return (type: string, x: number, y: number, init: MouseEventInit = {}) => {
      const target = type === "pointermove" ? window : n;
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...init }));
    };
  }

  it("lifts a copy of the dragged layer that follows the pointer, and dims the layer", async () => {
    boot();
    enter();
    const h1 = document.querySelector("h1")!;
    const a = document.querySelector("a")!;
    click(h1, { altKey: true });
    box(h1, 0, 0, 200, 40);
    box(a, 0, 100, 200, 40);
    document.elementsFromPoint = () => [a];
    const at = dragOn(h1);
    at("pointerdown", 10, 10);
    at("pointermove", 60, 130);
    const lifted = shadow().querySelector(".ed-lift") as HTMLElement;
    expect(lifted).not.toBeNull();
    expect(lifted.style.left).toBe("50px");
    expect(lifted.style.top).toBe("120px");
    expect(lifted.textContent).toBe("Title");
    // The copy is the page's look written down: no stamp, nothing the page would find.
    expect(lifted.querySelector("[data-osp-src]")).toBeNull();
    expect(h1.style.opacity).toBe("0.3");
    expect(status()).toContain("Hold");
    answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [], relocated: [] } });
    at("pointerup", 60, 130);
    expect(shadow().querySelector(".ed-lift")).toBeNull();
    expect(h1.getAttribute("style")).toBeNull();
    await settle();
    expect(calls[0].body).toMatchObject({ op: "move", at: 130, target: 190, place: "before" });
  });

  it("ends a drag let go over the panel or the bar", async () => {
    boot();
    enter();
    const h1 = document.querySelector("h1")!;
    const a = document.querySelector("a")!;
    click(h1, { altKey: true });
    box(h1, 0, 0, 200, 40);
    box(a, 0, 100, 200, 40);
    document.elementsFromPoint = () => [a];
    const at = dragOn(h1);
    at("pointerdown", 10, 10);
    at("pointermove", 60, 130);
    answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [], relocated: [] } });
    shadow().querySelector(".ed-bar")!.dispatchEvent(
      new MouseEvent("pointerup", { bubbles: true, composed: true, cancelable: true, clientX: 60, clientY: 130, button: 0 }),
    );
    expect(shadow().querySelector(".ed-lift")).toBeNull();
    await settle();
    expect(calls[0].body).toMatchObject({ op: "move", at: 130 });
  });

  it("places a layout layer freely where it is let go while Cmd is held", async () => {
    boot();
    enter();
    const h1 = document.querySelector("h1")!;
    click(h1, { altKey: true });
    box(h1, 0, 0, 200, 40);
    document.elementsFromPoint = () => [h1];
    const at = dragOn(h1);
    at("pointerdown", 10, 10);
    at("pointermove", 40, 60, { metaKey: true });
    expect(status()).toContain("out of the layout");
    answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
    at("pointerup", 40, 60, { metaKey: true });
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toMatchObject({ op: "inline-style", at: 130 });
    const props = calls[0].body.props as string[][];
    expect(props).toContainEqual(["position", "absolute"]);
    expect(props).toContainEqual(["left", "30px"]);
    expect(props).toContainEqual(["top", "50px"]);
  });

  it("takes a layer out of one screen and places it freely in another, as one step", async () => {
    document.body.innerHTML = [
      '<div data-osp-src="100" id="one"><p data-osp-src="120">Card</p></div>',
      '<div data-osp-src="200" id="two"></div>',
    ].join("");
    boot();
    enter();
    const p = document.querySelector("p")!;
    const two = document.getElementById("two")!;
    click(p, { altKey: true });
    box(document.getElementById("one")!, 0, 0, 300, 600);
    box(p, 10, 10, 100, 40);
    box(two, 400, 0, 300, 600);
    document.elementsFromPoint = () => [two];
    const at = dragOn(p);
    at("pointerdown", 20, 20);
    at("pointermove", 520, 120, { metaKey: true });
    expect(status()).toContain("freely in");
    answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
    answers.push({ status: 200, body: { id: "e2", hash: "h2", edits: [], relocated: [] } });
    answers.push({ status: 200, body: { id: "e3", hash: "h3", edits: [] } });
    at("pointerup", 520, 120, { metaKey: true });
    await settle();
    await settle();
    expect(calls.map((c) => c.body.op)).toEqual(["inline-style", "move", "inline-style"]);
    expect(calls[0].body).toMatchObject({ at: 200, props: [["position", "relative"]] });
    expect(calls[1].body).toMatchObject({ at: 120, target: 200, place: "inside" });
    expect(p.parentElement).toBe(two);
    expect(calls[2].body.props).toContainEqual(["position", "absolute"]);
    // One step of the history: the three parts carry the same group.
    expect(new Set(calls.map((c) => c.body.group)).size).toBe(1);
  });

  it("asks to keep a moved layer's look when its old place gave it, and writes it back", async () => {
    document.head.innerHTML = meta() + '<style data-osp-src="10">#one p { color: rgb(255, 0, 0); } #one { --accent: blue; }</style>';
    document.body.innerHTML = [
      '<div data-osp-src="100" id="one"><p data-osp-src="120">Card</p></div>',
      '<div data-osp-src="200" id="two"><h2 data-osp-src="220">Other</h2></div>',
    ].join("");
    boot();
    enter();
    const p = document.querySelector("p")!;
    const h2 = document.querySelector("h2")!;
    click(p, { altKey: true });
    box(p, 10, 10, 100, 40);
    box(h2, 400, 0, 200, 40);
    document.elementsFromPoint = () => [h2];
    const at = dragOn(p);
    at("pointerdown", 20, 20);
    at("pointermove", 450, 30);
    answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [], relocated: [] } });
    at("pointerup", 450, 30);
    await settle();
    expect(p.parentElement?.id).toBe("two");
    expect(shadow().querySelector(".ep-ask")?.textContent).toContain("came from where it was");
    answers.push({ status: 200, body: { id: "e2", hash: "h2", edits: [] } });
    answers.push({ status: 200, body: { id: "e3", hash: "h3", edits: [] } });
    const keep = Array.from(shadow().querySelectorAll(".ep-ask button")).find((b) => b.textContent === "Keep its look");
    click(keep!);
    await settle();
    await settle();
    const writes = calls.slice(1).map((c) => c.body.props as string[][]);
    expect(writes.flat()).toContainEqual(["color", "#ff0000"]);
  });

  /* --- the panel ------------------------------------------------------ */

  function page(css: string, body: string): void {
    document.head.innerHTML = meta() + `<style data-osp-src="10">${css}</style>`;
    document.body.innerHTML = body;
    window.matchMedia = ((q: string) => ({ matches: true, media: q })) as unknown as typeof window.matchMedia;
  }

  /** A section of the Design tab, by its title. */
  function section(title: string): Element {
    const found = Array.from(shadow().querySelectorAll(".ep-sec")).find(
      (s) => s.querySelector(".ep-sec-toggle span")?.textContent === title,
    );
    if (!found) throw new Error(`no ${title} section`);
    return found;
  }

  /** Opens a section's colour palette and picks any colour from it. */
  function pickIn(title: string, value: string): void {
    click(section(title).querySelector(".ep-swatch"));
    const input = section(title).querySelector(".ep-custom") as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function answer(label: string): void {
    const b = Array.from(shadow().querySelectorAll(".ep-ask button")).find((x) => x.textContent === label);
    if (!b) throw new Error(`no ${label}: ${shadow().querySelector(".ep-ask")?.textContent}`);
    click(b);
  }

  function choose(label: string, value: string): void {
    const select = shadow().querySelector(`.ep-select[aria-label="${label}"]`) as HTMLSelectElement;
    if (!select) throw new Error(`no ${label}`);
    select.value = value;
    select.dispatchEvent(new Event("change"));
  }

  function typeInto(label: string, value: string): void {
    const input = shadow().querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
    if (!input) throw new Error(`no ${label}`);
    input.value = value;
    input.dispatchEvent(new Event("change"));
  }

  function panelButton(text: string): HTMLElement {
    const b = Array.from(shadow().querySelectorAll(".ep-root button")).find(
      (x) => x.textContent === text || x.getAttribute("aria-label") === text,
    );
    if (!b) throw new Error(`no ${text} in the panel`);
    return b as HTMLElement;
  }

  function actionButton(text: string): HTMLButtonElement {
    return Array.from(shadow().querySelectorAll(".ed-actions .ed-btn")).find(
      (b) => b.textContent === text,
    ) as HTMLButtonElement;
  }

  function hideButton(): HTMLElement {
    const b = shadow().querySelector('.ep-root button[aria-label^="Hide the panel"]');
    if (!b) throw new Error("no Hide in the panel");
    return b as HTMLElement;
  }

  function open(target: Element): void {
    boot();
    enter();
    click(target, { altKey: true });
  }

  describe("the panel", () => {
    it("sits in the comment panel's shell, with Design and Layers tabs", () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110">a</p></main>');
      boot();
      enter();
      const shell = shadow().querySelector(".co-panel") as HTMLElement;
      // Entering shows the bar alone; the Panel button opens it with nothing selected.
      expect(shell.hidden).toBe(true);
      click(actionButton("Panel"));
      expect(shell.hidden).toBe(false);
      expect(shell.getAttribute("data-content")).toBe("edit");
      expect(shell.querySelector(".co-edit-slot .ep-root")).not.toBeNull();
      // Nothing selected: the page itself.
      expect(section("Page")).toBeTruthy();
      expect(section("History").textContent).toContain("Nothing changed yet");
      click(panelButton("Layers"));
      const names = Array.from(shadow().querySelectorAll(".ep-layer-name")).map((n) => n.textContent);
      expect(names).toEqual(["main", "a"]);
    });

    it("stays out of the way until something is selected, and goes when nothing is", () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110">a</p></main>');
      boot();
      enter();
      const shell = shadow().querySelector(".co-panel") as HTMLElement;
      expect(shell.hidden).toBe(true);
      expect(shadow().querySelector(".ed-bar")?.hasAttribute("hidden")).toBe(false);
      click(document.querySelector("p") as Element, { altKey: true });
      expect(shell.hidden).toBe(false);
      key("Escape");
      key("Escape");
      expect(shell.hidden).toBe(true);
    });

    it("is kept open by the Panel button, and closed by it again", () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110">a</p></main>');
      boot();
      enter();
      const shell = shadow().querySelector(".co-panel") as HTMLElement;
      const btn = actionButton("Panel");
      click(btn);
      expect(shell.hidden).toBe(false);
      expect(btn.getAttribute("aria-pressed")).toBe("true");
      click(document.querySelector("p") as Element, { altKey: true });
      key("Escape");
      key("Escape");
      expect(shell.hidden).toBe(false);
      click(btn);
      expect(shell.hidden).toBe(true);
      expect(btn.getAttribute("aria-pressed")).toBe("false");
    });

    it("is hidden by its X even with a layer selected, until Panel brings it back", () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110">a</p><p data-osp-src="130">b</p></main>');
      boot();
      enter();
      const shell = shadow().querySelector(".co-panel") as HTMLElement;
      const btn = actionButton("Panel");
      const [a, b] = Array.from(document.querySelectorAll("p"));
      click(a, { altKey: true });
      expect(shell.hidden).toBe(false);
      expect(btn.getAttribute("aria-pressed")).toBe("true");
      click(hideButton());
      expect(shell.hidden).toBe(true);
      expect(btn.getAttribute("aria-pressed")).toBe("false");
      // Another selection does not bring it back.
      click(b, { altKey: true });
      expect(shell.hidden).toBe(true);
      click(btn);
      expect(shell.hidden).toBe(false);
      // Panel with a layer selected hides it again.
      click(btn);
      expect(shell.hidden).toBe(true);
    });

    it("is brought back by Cmd-backslash first, and the next press puts everything away", () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110">a</p></main>');
      boot();
      enter();
      const shell = shadow().querySelector(".co-panel") as HTMLElement;
      const bare = () => shadow().querySelector(".osp-overlay")!.hasAttribute("data-bare");
      const cmdBackslash = () => key("\\", { code: "Backslash", metaKey: true });
      click(document.querySelector("p") as Element, { altKey: true });
      click(hideButton());
      expect(shell.hidden).toBe(true);
      cmdBackslash();
      expect(shell.hidden).toBe(false);
      expect(bare()).toBe(false);
      cmdBackslash();
      expect(bare()).toBe(true);
      // Back from bare, the panel is back too, even if it was hidden before.
      click(hideButton());
      cmdBackslash();
      expect(bare()).toBe(false);
      expect(shell.hidden).toBe(false);
    });

    it("is brought back open by Cmd-backslash even when nothing is selected any more", () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110">a</p></main>');
      boot();
      enter();
      const shell = shadow().querySelector(".co-panel") as HTMLElement;
      const bare = () => shadow().querySelector(".osp-overlay")!.hasAttribute("data-bare");
      click(document.querySelector("p") as Element, { altKey: true });
      click(hideButton());
      key("Escape");
      key("Escape");
      expect(shell.hidden).toBe(true);
      key("\\", { code: "Backslash", metaKey: true });
      expect(bare()).toBe(false);
      expect(shell.hidden).toBe(false);
      key("\\", { code: "Backslash", metaKey: true });
      expect(bare()).toBe(true);
    });

    it("minimises to its tabs, and a tab opens it out again", () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110">a</p></main>');
      boot();
      enter();
      const shell = shadow().querySelector(".co-panel") as HTMLElement;
      click(document.querySelector("p") as Element, { altKey: true });
      click(panelButton("Minimise the panel"));
      expect(shell.hasAttribute("data-min")).toBe(true);
      expect(shadow().querySelector(".ep-root")?.hasAttribute("data-min")).toBe(true);
      expect(shell.hidden).toBe(false);
      // Still minimised for the next selection.
      key("Escape");
      key("Escape");
      click(document.querySelector("p") as Element, { altKey: true });
      expect(shell.hasAttribute("data-min")).toBe(true);
      click(panelButton("Layers"));
      expect(shell.hasAttribute("data-min")).toBe(false);
      click(panelButton("Minimise the panel"));
      click(panelButton("Open the panel out"));
      expect(shell.hasAttribute("data-min")).toBe(false);
    });

    it("selects from the Layers tab, and adds to the selection with shift", () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110">a</p><p data-osp-src="130">b</p></main>');
      boot();
      enter();
      click(panelButton("Layers"));
      const rows = () => Array.from(shadow().querySelectorAll(".ep-layer"));
      click(rows()[1]);
      click(rows()[2], { shiftKey: true });
      expect(rows().filter((r) => r.hasAttribute("data-selected"))).toHaveLength(2);
      expect(status()).toContain("2 layers selected");
    });

    function check(label: string): HTMLInputElement {
      const box = shadow().querySelector(`.ep-root input[aria-label="${label}"]`) as HTMLInputElement;
      if (!box) throw new Error(`no ${label} in the panel`);
      return box;
    }

    function toggle(box: HTMLInputElement): void {
      box.checked = !box.checked;
      box.dispatchEvent(new Event("change", { bubbles: true }));
    }

    it("takes a layer out of the layout with Absolute position, and writes the position", async () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110">a</p></main>');
      open(document.querySelector("p")!);
      const abs = check("Absolute position");
      expect(abs.checked).toBe(false);
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      toggle(abs);
      await settle();
      const props = (calls[0].body.props as string[][]).map((pair) => pair[0]);
      expect(props).toEqual(["position", "left", "top", "width"]);
    });

    it("puts a positioned layer back by taking its position off", async () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110" style="position: absolute; left: 4px; top: 4px">a</p></main>');
      open(document.querySelector("p")!);
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      const abs = check("Absolute position");
      expect(abs.checked).toBe(true);
      toggle(abs);
      await settle();
      expect(calls[0].body).toMatchObject({ op: "inline-style", props: [["position", ""], ["left", ""], ["top", ""]] });
    });

    it("shows a button to detach from the layout, and writes the position", async () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110">a</p></main>');
      open(document.querySelector("p")!);
      const detach = panelButton("Detach from the flow");
      expect(detach.classList.contains("ep-action")).toBe(true);
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      click(detach);
      await settle();
      const props = (calls[0].body.props as string[][]).map((pair) => pair[0]);
      expect(props).toEqual(["position", "left", "top", "width"]);
    });

    it("puts a positioned layer back with its button by taking its position off", async () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110" style="position: absolute; left: 4px; top: 4px">a</p></main>');
      open(document.querySelector("p")!);
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      click(panelButton("Put back in the layout"));
      await settle();
      expect(calls[0].body).toMatchObject({ op: "inline-style", props: [["position", ""], ["left", ""], ["top", ""]] });
    });

    it("aligns a layer in an auto layout across it, and greys the axis the auto layout owns", async () => {
      page("main { display: flex; flex-direction: row; }", '<main data-osp-src="100"><p data-osp-src="110">a</p><p data-osp-src="130">b</p></main>');
      open(document.querySelector("p")!);
      expect((panelButton("Align left") as HTMLButtonElement).disabled).toBe(true);
      expect(panelButton("Align left").title).toContain("auto layout");
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      click(panelButton("Align bottom"));
      await settle();
      expect(calls[0].body).toMatchObject({ op: "inline-style", at: 110, props: [["align-self", "flex-end"]] });
    });

    it("centres a block in the flow with its side margins", async () => {
      page("", '<main data-osp-src="100"><div data-osp-src="110">a</div></main>');
      open(document.querySelector("div")!);
      expect((panelButton("Align top") as HTMLButtonElement).disabled).toBe(true);
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      click(panelButton("Align horizontal centres"));
      await settle();
      expect(calls[0].body).toMatchObject({ props: [["margin-left", "auto"], ["margin-right", "auto"]] });
    });

    it("flips and turns a layer", async () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110">a</p></main>');
      open(document.querySelector("p")!);
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      click(panelButton("Flip horizontal"));
      await settle();
      expect(calls[0].body).toMatchObject({ props: [["scale", "-1 1"]] });
      answers.push({ status: 200, body: { id: "e2", hash: "h2", edits: [] } });
      click(panelButton("Rotate 90°"));
      await settle();
      expect(calls[1].body).toMatchObject({ props: [["rotate", "90deg"]] });
    });

    it("shares the room out with Space around", async () => {
      page("main { display: flex; }", '<main data-osp-src="100"><p data-osp-src="110">a</p></main>');
      open(document.querySelector("main")!);
      const around = Array.from(shadow().querySelectorAll(".ep-radio")).find((l) => l.textContent === "Space around")!;
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      const input = around.querySelector("input")!;
      input.checked = true;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await settle();
      expect(calls[0].body).toMatchObject({ at: 100, props: [["justify-content", "space-around"]] });
    });

    it("hides a layer from the eye in Appearance, and clips from there too", async () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110">a</p></main>');
      open(document.querySelector("p")!);
      expect(section("Appearance").textContent).toContain("Clip content");
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      click(section("Appearance").querySelector('button[aria-label="Hide (display: none)"]'));
      await settle();
      expect(calls[0].body).toMatchObject({ op: "hide", at: 110 });
    });

    it("makes a component, named, and copies the layer's HTML", async () => {
      page("", '<main data-osp-src="100"><div class="card" data-osp-src="110">a</div></main>');
      open(document.querySelector(".card")!);
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      click(panelButton("Create component"));
      await settle();
      expect(calls[0].body).toMatchObject({ op: "attr", at: 110, name: "data-component" });
      expect(document.querySelector(".card")!.getAttribute("data-component")).toBeTruthy();
      expect((shadow().querySelector('input[aria-label="Component name"]') as HTMLInputElement).value).toBe(
        document.querySelector(".card")!.getAttribute("data-component"),
      );
      const writes: string[] = [];
      Object.defineProperty(window.navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => { writes.push(t); } } });
      click(section("Code").querySelector(".ep-sec-toggle"));
      click(panelButton("Copy HTML"));
      await settle();
      expect(writes[0]).toContain('class="card"');
      expect(writes[0]).not.toContain("data-osp-src");
    });
  });

  describe("components and instances", () => {
    const CARDS =
      '<main data-osp-src="100">' +
      '<div class="card" data-component="Card" style="opacity: 1" data-osp-src="110"><b data-osp-src="140">a</b></div>' +
      '<div class="card" data-instance-of="Card" style="opacity: 1" data-osp-src="210"><b data-osp-src="240">b</b></div>' +
      '<div class="card" data-instance-of="Card" style="opacity: 0.8" data-osp-src="310"><b data-osp-src="340">c</b></div>' +
      "</main>";

    function opacity(): HTMLInputElement {
      const found = Array.from(section("Appearance").querySelectorAll("input")).find((i) => i.getAttribute("aria-label")?.startsWith("Opacity"));
      if (!found) throw new Error("no Opacity field");
      return found;
    }

    function setOpacity(v: string): void {
      const f = opacity();
      f.focus();
      f.value = v;
      f.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      f.dispatchEvent(new Event("change", { bubbles: true }));
    }

    it("makes a duplicate of a main an instance, in the same undo step", async () => {
      page("", CARDS);
      open(document.querySelector("[data-component]")!);
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [], relocated: [[110, 410], [140, 440]] } });
      answers.push({ status: 200, body: { id: "e2", hash: "h2", edits: [] } });
      answers.push({ status: 200, body: { id: "e3", hash: "h3", edits: [] } });
      key("d", { metaKey: true, ctrlKey: true });
      await settle();
      await settle();
      expect(calls.map((c) => c.body.op)).toEqual(["duplicate", "attr", "attr"]);
      expect(calls[1].body).toMatchObject({ name: "data-component", value: null });
      expect(calls[2].body).toMatchObject({ name: "data-instance-of", value: "Card" });
      expect(document.querySelectorAll("[data-component]")).toHaveLength(1);
      expect(document.querySelectorAll('[data-instance-of="Card"]')).toHaveLength(3);
      // One Undo takes back all three.
      answers.push({ status: 200, body: { id: "u", hash: "h4", edits: [] } }, { status: 200, body: { id: "u", hash: "h5", edits: [] } }, { status: 200, body: { id: "u", hash: "h6", edits: [] } });
      key("z", { metaKey: true, ctrlKey: true });
      await settle();
      await settle();
      expect(calls.slice(3).map((c) => c.body.op)).toEqual(["undo", "undo", "undo"]);
    });

    it("hands a style change on the main to its instances, and leaves an override alone", async () => {
      page("", CARDS);
      open(document.querySelector("[data-component]")!);
      for (let i = 0; i < 3; i++) answers.push({ status: 200, body: { id: "e" + i, hash: "h" + i, edits: [] } });
      setOpacity("50");
      await settle();
      await settle();
      await settle();
      expect(calls[0].body).toMatchObject({ op: "inline-style", at: 110, props: [["opacity", "0.5"]] });
      // The first instance followed; the second has its own opacity, which stays.
      expect(calls.slice(1).map((c) => [c.body.at, c.body.props])).toEqual([[210, [["opacity", "0.5"]]]]);
      expect(status()).toContain("Changed 1 instance");
      // One Undo takes back the main's change and the instance's.
      answers.push({ status: 200, body: { id: "u", hash: "h4", edits: [] } }, { status: 200, body: { id: "u", hash: "h5", edits: [] } });
      key("z", { metaKey: true, ctrlKey: true });
      await settle();
      await settle();
      expect(calls.slice(2).map((c) => c.body.op)).toEqual(["undo", "undo"]);
    });

    it("tells an instance what it is, resets its overrides and detaches it", async () => {
      page("", CARDS);
      open(document.querySelectorAll("[data-instance-of]")[1]!);
      expect(shadow().querySelector(".ep-instance")!.textContent).toContain("Card");
      click(panelButton("Go to main"));
      expect(shadow().querySelector('input[aria-label="Component name"]')).not.toBeNull();
      open(document.querySelectorAll("[data-instance-of]")[1]!);
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      click(panelButton("Reset overrides"));
      await settle();
      expect(calls[0].body).toMatchObject({ op: "inline-style", at: 310, props: [["opacity", "1"]] });
      answers.push({ status: 200, body: { id: "e2", hash: "h2", edits: [] } });
      click(shadow().querySelector('.ep-instance button[aria-label^="Detach instance"]'));
      await settle();
      expect(calls[1].body).toMatchObject({ op: "attr", at: 310, name: "data-instance-of", value: null });
      expect(shadow().querySelector(".ep-instance")).toBeNull();
    });

    it("makes each instance again when the main's layers change, keeping an instance's own words", async () => {
      page(
        "",
        '<main data-osp-src="100">' +
          '<div class="card" data-component="Card" data-osp-src="110"><strong data-osp-src="140">Plan</strong><p data-osp-src="170">x</p></div>' +
          '<div class="card" data-instance-of="Card" data-osp-src="210"><strong data-osp-src="240">Plan</strong><p data-osp-src="270">x</p></div>' +
          '<div class="card" data-instance-of="Card" data-osp-src="310"><strong data-osp-src="340">Mine</strong><p data-osp-src="370">x</p></div>' +
          "</main>",
      );
      open(document.querySelector("[data-component] p")!);
      const ok = (id: string, extra: Record<string, unknown> = {}) => ({ status: 200, body: { id, hash: "h" + id, edits: [], ...extra } });
      answers.push(ok("del"));
      answers.push(ok("cA", { relocated: [[110, 410], [140, 440]] }), ok("a1"), ok("a2"), ok("dA"));
      answers.push(ok("cB", { relocated: [[110, 510], [140, 540]] }), ok("b1"), ok("b2"), ok("tB"), ok("dB"));
      key("Delete");
      for (let i = 0; i < 12; i++) await settle();
      expect(calls.map((c) => [c.body.op, c.body.at])).toEqual([
        ["delete", 170],
        ["copy", 110], ["attr", 410], ["attr", 410], ["delete", 210],
        ["copy", 110], ["attr", 510], ["attr", 510], ["texts", 540], ["delete", 310],
      ]);
      expect(calls[8].body.texts).toEqual(["Mine"]);
      const cards = Array.from(document.querySelectorAll(".card"));
      expect(cards.map((c) => [c.getAttribute("data-component"), c.getAttribute("data-instance-of"), c.textContent])).toEqual([
        ["Card", null, "Plan"],
        [null, "Card", "Plan"],
        [null, "Card", "Mine"],
      ]);
      expect(status()).toContain("Changed 2 instances");
      // One Undo takes it all back.
      for (let i = 0; i < 10; i++) answers.push(ok("u" + i));
      key("z", { metaKey: true, ctrlKey: true });
      for (let i = 0; i < 12; i++) await settle();
      expect(calls.slice(10).every((c) => c.body.op === "undo")).toBe(true);
      expect(calls.slice(10)).toHaveLength(10);
      expect(document.querySelectorAll(".card p")).toHaveLength(3);
    });

    it("offers to link look-alikes as instances when a component is made", async () => {
      page("", '<main data-osp-src="100"><div class="tile" data-osp-src="110">a</div><div class="tile" data-osp-src="210">b</div></main>');
      open(document.querySelector(".tile")!);
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      click(panelButton("Create component"));
      await settle();
      answers.push({ status: 200, body: { id: "e2", hash: "h2", edits: [] } });
      click(Array.from(shadow().querySelectorAll(".ep-ask button")).find((b) => b.textContent === "Link 1")!);
      await settle();
      expect(calls[1].body).toMatchObject({ op: "attr", at: 210, name: "data-instance-of", value: "Tile card" });
      expect(document.querySelectorAll(".tile")[1].getAttribute("data-instance-of")).toBe("Tile card");
    });
  });

  describe("where it is", () => {
    it("shows the layer's file and line, and each rule's, in Code, with a link to the editor", async () => {
      page(".lede { color: red; }", '<p class="lede" data-osp-src="100">a</p>');
      const where = {
        layer: { file: "Protos/deck.html", line: 9, column: 3, editor: "cursor://file/vault/Protos/deck.html:9:3", editorName: "Cursor" },
        rules: [{ file: "Protos/deck.html", line: 4, column: 1, editor: null, editorName: null }],
      };
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init: RequestInit = {}) => {
          if (url === "/api/where") {
            calls.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
            return new Response(JSON.stringify(where), { status: 200 });
          }
          return new Response("{}", { status: 404 });
        }),
      );
      open(document.querySelector("p")!);
      await settle();
      // Only in Code, not at the top of the panel; asked for when Code opens.
      expect(shadow().querySelector(".ep-top .ep-where")).toBeNull();
      expect(calls).toHaveLength(0);
      click(section("Code").querySelector(".ep-sec-toggle"));
      await settle();
      expect(calls[0].body).toMatchObject({ at: 100, rules: [{ sheet: 10, path: [0], selector: ".lede" }] });
      const chips = Array.from(section("Code").querySelectorAll(".ep-where-name")).map((c) => c.textContent);
      expect(chips).toEqual(["deck.html \u00b7 line 9", "deck.html \u00b7 line 4"]);
      const link = section("Code").querySelector(".ep-where-open")!;
      expect(link.textContent).toBe("Open in Cursor");
      expect(link.getAttribute("href")).toBe("cursor://file/vault/Protos/deck.html:9:3");
    });
  });

  describe("the Code section", () => {
    function openCode(): Element {
      click(section("Code").querySelector(".ep-sec-toggle"));
      return section("Code");
    }

    function field(box: Element, name: string): HTMLInputElement {
      const found = Array.from(box.querySelectorAll("input")).find((i) => i.getAttribute("aria-label")?.startsWith(name));
      if (!found) throw new Error(`no ${name} field`);
      return found;
    }

    it("lists the rules strongest first, strikes out what loses, and writes a changed value to its rule", async () => {
      page(".card { color: red; padding: 4px; } .card.big { color: blue; }", '<div class="card big" data-osp-src="100">a</div>');
      open(document.querySelector("div")!);
      const code = openCode();
      const rules = Array.from(code.querySelectorAll(".ep-rule"));
      expect(rules.map((r) => r.querySelector(".ep-rule-sel")!.textContent)).toEqual([".card.big {", ".card {", "On the layer (style) {"]);
      const color = rules[1].querySelector(".ep-decl")!;
      expect(color.hasAttribute("data-over")).toBe(true);
      expect(color.getAttribute("title")).toBe("Overridden by .card.big");
      expect(rules[0].querySelector(".ep-decl")!.hasAttribute("data-over")).toBe(false);

      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      const padding = field(rules[1], "padding");
      padding.focus();
      padding.value = "8px";
      padding.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await settle();
      expect(calls[0].body).toMatchObject({ op: "rule-style", sheet: 10, path: [0], selector: ".card", props: [["padding", "8px"]] });
    });

    const VARS_CSS = ":root { --brand: #2f5bea; --space-6: 24px; --font-heading: Georgia, serif; } .card { padding: var(--space-6); }";

    function varsTab(): void {
      click(Array.from(shadow().querySelectorAll(".ep-tab")).find((t) => t.textContent === "Variables")!);
    }

    it("lists the page's variables by kind in a Variables tab, with their uses", () => {
      page(VARS_CSS, '<div class="card" data-osp-src="100">a</div>');
      boot();
      enter();
      varsTab();
      expect(Array.from(shadow().querySelectorAll(".ep-vars-head span")).map((x) => x.textContent)).toEqual(["Colours", "Sizes", "Fonts"]);
      expect(shadow().querySelector('.ep-var-row[data-var="--space-6"] .ep-var-uses')!.textContent).toBe("1 rule");
      expect(shadow().querySelector('.ep-var-row[data-var="--brand"] .ep-var-uses')!.textContent).toBe("unused");
      const search = shadow().querySelector(".ep-vars-search") as HTMLInputElement;
      search.value = "font";
      search.dispatchEvent(new Event("input", { bubbles: true }));
      expect(Array.from(shadow().querySelectorAll(".ep-var-row")).map((r) => r.getAttribute("data-var"))).toEqual(["--font-heading"]);
    });

    it("folds a kind of variable away from its heading, and shows every match while searching", () => {
      page(VARS_CSS, '<div class="card" data-osp-src="100">a</div>');
      boot();
      enter();
      varsTab();
      const head = () => shadow().querySelector<HTMLButtonElement>('.ep-vars-head[data-fold="vars:colour"]')!;
      const names = () => Array.from(shadow().querySelectorAll(".ep-var-row")).map((r) => r.getAttribute("data-var"));
      click(head());
      expect(head().getAttribute("aria-expanded")).toBe("false");
      expect(names()).toEqual(["--space-6", "--font-heading"]);
      expect(JSON.parse(localStorage.getItem("osp-edit-folded")!)["vars:colour"]).toBe(true);
      // A search is never hidden by a fold, and the heading does not fold while it is typed.
      const search = shadow().querySelector(".ep-vars-search") as HTMLInputElement;
      search.value = "brand";
      search.dispatchEvent(new Event("input", { bubbles: true }));
      expect(names()).toEqual(["--brand"]);
      expect(head().disabled).toBe(true);
      search.value = "";
      search.dispatchEvent(new Event("input", { bubbles: true }));
      expect(names()).toEqual(["--space-6", "--font-heading"]);
      // Alt-click folds every kind at once.
      head().dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true, altKey: true }));
      expect(names()).toEqual(["--brand", "--space-6", "--font-heading"]);
      shadow().querySelector<HTMLElement>('.ep-vars-head[data-fold="vars:size"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true, altKey: true }));
      expect(names()).toEqual([]);
    });

    it("makes a new variable from a pop-up that says what it fits", async () => {
      page(VARS_CSS, '<div class="card" data-osp-src="100">a</div>');
      boot();
      enter();
      varsTab();
      click(shadow().querySelector("[data-new-var]"));
      const pop = shadow().querySelector(".ed-newvar") as HTMLElement;
      const [name, value] = Array.from(pop.querySelectorAll("input"));
      const create = pop.querySelector(".ed-nv-create") as HTMLButtonElement;
      expect(create.disabled).toBe(true);
      name.value = "space-6";
      value.value = "20px";
      value.dispatchEvent(new Event("input", { bubbles: true }));
      expect(pop.querySelector(".ed-nv-says")!.textContent).toContain("A size");
      click(create);
      expect(pop.querySelector(".ed-nv-error")!.textContent).toContain("--space-6 is already on this page");
      name.value = "Space 8";
      name.dispatchEvent(new Event("input", { bubbles: true }));
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      click(create);
      await settle();
      expect(calls[0].body).toMatchObject({ op: "add-rule", selector: ":root", props: [["--space-8", "20px"]] });
      expect(shadow().querySelector(".ed-newvar")).toBeNull();
    });

    it("shows the variable a field takes in place of its number", () => {
      page(VARS_CSS + " .card { display: flex; }", '<div class="card" data-osp-src="100">a</div>');
      open(document.querySelector("div")!);
      const chips = Array.from(shadow().querySelectorAll(".ep-var-chip")).map((c) => c.textContent);
      expect(chips).toEqual(["space-6", "space-6"]);
    });

    it("puts a size variable on a field from its \u25c7, or makes one from the value", async () => {
      page(VARS_CSS, '<p data-osp-src="100" style="font-size: 18px">a</p>');
      open(document.querySelector("p")!);
      click(shadow().querySelector('[data-var-btn="font-size"]'));
      const items = Array.from(shadow().querySelectorAll(".ed-var-item"));
      expect(items.map((x) => x.querySelector("span:nth-child(2)")!.textContent)).toEqual(["space-6"]);
      expect(shadow().querySelector(".ed-var-pop")!.textContent).toContain("Create variable from 18px");
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      click(items[0]);
      await settle();
      expect(calls[0].body).toMatchObject({ op: "inline-style", at: 100, props: [["font-size", "var(--space-6)"]] });
      expect(shadow().querySelector(".ed-var-pop")!.hasAttribute("hidden")).toBe(true);
    });

    it("uses a colour variable from the tab on the selected layer, asking where", async () => {
      page(VARS_CSS, '<div data-osp-src="100" style="border: 1px solid #000"><p data-osp-src="110">a</p></div>');
      open(document.querySelector("div")!);
      varsTab();
      click(shadow().querySelector('.ep-var-row[data-var="--brand"]'));
      const menu = shadow().querySelector(".ed-context") as HTMLElement;
      expect(menu.hidden).toBe(false);
      const labels = Array.from(menu.querySelectorAll(".ed-menu-item span")).map((x) => x.textContent);
      expect(labels[0]).toBe("Fill");
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      click(Array.from(menu.querySelectorAll(".ed-menu-item")).find((b) => b.textContent!.startsWith("Fill"))!);
      await settle();
      expect(calls[0].body).toMatchObject({ op: "inline-style", at: 100, props: [["background-color", "var(--brand)"]] });
    });

    it("adds a property to a rule, or to the layer itself", async () => {
      page(".card { color: red; }", '<div class="card" data-osp-src="100">a</div>');
      open(document.querySelector("div")!);
      const code = openCode();
      const [rule, own] = Array.from(code.querySelectorAll(".ep-decl-add")) as HTMLInputElement[];
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      rule.value = "gap: 12px";
      rule.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await settle();
      expect(calls[0].body).toMatchObject({ op: "rule-style", selector: ".card", props: [["gap", "12px"]] });
      answers.push({ status: 200, body: { id: "e2", hash: "h2", edits: [] } });
      const own2 = Array.from(section("Code").querySelectorAll(".ep-decl-add")).pop() as HTMLInputElement;
      own2.value = "Opacity: 0.5;";
      own2.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await settle();
      expect(calls[1].body).toMatchObject({ op: "inline-style", at: 100, props: [["opacity", "0.5"]] });
      expect(own).toBeTruthy();
    });

  });

  describe("describing a change", () => {
    const shadowOf = (sel: string) => shadow().querySelector(sel) as HTMLElement;
    const typeInto = (ed: HTMLElement, text: string) => {
      ed.appendChild(document.createTextNode(text));
      ed.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const enter = (ed: HTMLElement, init: KeyboardEventInit = {}) =>
      ed.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }));

    function twoCards(): [HTMLElement, HTMLElement] {
      page("", '<main data-osp-src="100"><div class="plan" data-osp-src="110">Team</div><button class="cta" data-osp-src="140">Go</button></main>');
      return [document.querySelector(".plan") as HTMLElement, document.querySelector(".cta") as HTMLElement];
    }

    it("turns the bar into a prompt on /, takes a clicked layer as a numbered reference, and stacks the change", async () => {
      const [plan, cta] = twoCards();
      open(plan);
      key("/");
      const ed = shadowOf(".ed-describe-input");
      expect(ed).toBeTruthy();
      expect(shadowOf(".ed-status").hidden).toBe(true);
      expect(shadowOf(".ed-describe-subject").textContent).toBe("1div.plan");
      typeInto(ed, "Give it the colour of");
      click(cta);
      // The click points at the layer; it does not select it.
      expect(shadow().querySelector(".ed-tag")?.textContent ?? "").not.toContain("button.cta");
      const after = shadowOf(".ed-describe-input");
      expect(after.querySelector(".ed-chip")!.textContent).toBe("2button.cta");
      typeInto(after, "please");
      enter(after);
      await settle();
      const items = Array.from(shadow().querySelectorAll(".ed-stack-item"));
      expect(items).toHaveLength(1);
      expect(items[0].querySelector(".ed-stack-words")!.textContent!.replace(/\u00a0/g, " ")).toBe("Give it the colour of 2button.cta please");
      expect(Array.from(shadow().querySelectorAll(".ed-mark")).map((m) => m.getAttribute("data-n"))).toEqual(["1", "2"]);
      // Still open for the next one, and empty.
      expect(shadowOf(".ed-describe-input").textContent).toBe("");
    });

    it("loads a change back into the bar to edit it, and saves it in place", async () => {
      const [plan] = twoCards();
      open(plan);
      key("/");
      typeInto(shadowOf(".ed-describe-input"), "Bigger");
      enter(shadowOf(".ed-describe-input"));
      key("Escape");
      click(shadow().querySelector(".ed-stack-item"));
      expect(shadowOf(".ed-describe-note").textContent).toContain("Editing change 1");
      const ed = shadowOf(".ed-describe-input");
      expect(ed.textContent).toBe("Bigger");
      ed.textContent = "Much bigger";
      ed.dispatchEvent(new Event("input", { bubbles: true }));
      enter(ed);
      await settle();
      expect(shadow().querySelectorAll(".ed-stack-item")).toHaveLength(1);
      expect(shadow().querySelector(".ed-stack-words")!.textContent).toBe("Much bigger");
      expect(shadowOf(".ed-describe-box").hidden).toBe(true);
    });

    it("shows what would be copied, copies it with Cmd+Enter, and saves it as a note", async () => {
      const [plan, cta] = twoCards();
      const copied: string[] = [];
      Object.defineProperty(window.navigator, "clipboard", {
        configurable: true,
        value: { writeText: async (t: string) => void copied.push(t) },
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init: RequestInit = {}) => {
          if (url === "/api/describe-note") {
            calls.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
            return new Response(JSON.stringify({ path: "Change requests/deck 2026-11-24.md", open: "obsidian://open?vault=V&file=x" }), { status: 200 });
          }
          return new Response("{}", { status: 404 });
        }),
      );
      open(plan);
      key("/");
      typeInto(shadowOf(".ed-describe-input"), "Match");
      click(cta);
      enter(shadowOf(".ed-describe-input"));
      await settle();
      click(Array.from(shadow().querySelectorAll(".ed-seg button"))[1]);
      const text = shadowOf(".ed-stack-copied").textContent!;
      expect(text).toContain("1. In [1] div.plan: Match [2]");
      expect(text).toContain("The layers, by number:");
      expect(text).toContain('2. button.cta “Go”');
      expect(text).toContain('<button class="cta">Go</button>');

      key("Escape");
      key("Enter", { metaKey: true });
      await new Promise((r) => setTimeout(r, 150));
      expect(copied[0]).toBe(text);
      // Said in the stack, where the eye is: the bar's message line is the prompt.
      const footButton = (words: string) => Array.from(shadow().querySelectorAll(".ed-stack-foot button")).find((b) => b.textContent === words);
      expect(footButton("Copied")!.hasAttribute("data-done")).toBe(true);
      expect(shadowOf(".ed-stack-hint").textContent).toContain("Copied 1 change.");

      click(footButton("Save as note")!);
      await new Promise((r) => setTimeout(r, 150));
      expect(calls[0].body).toMatchObject({ text });
      expect(footButton("Saved")!.hasAttribute("data-done")).toBe(true);
      const hint = shadowOf(".ed-stack-hint");
      expect(hint.getAttribute("role")).toBe("status");
      expect(hint.textContent).toContain("Saved as Change requests/deck 2026-11-24.md");
      expect(hint.querySelector("a")!.getAttribute("href")).toBe("obsidian://open?vault=V&file=x");

      // The same request again is not a second note.
      click(footButton("Saved")!);
      await new Promise((r) => setTimeout(r, 150));
      expect(calls).toHaveLength(1);
      expect(shadowOf(".ed-stack-hint").textContent).toContain("Already saved as Change requests/deck 2026-11-24.md");
    });
  });

  describe("attributes", () => {
    it("changes a link's address, and takes an emptied attribute away", async () => {
      page("", '<main data-osp-src="100"><a data-osp-src="110" href="#old" title="Old">Go</a></main>');
      open(document.querySelector("a")!);
      click(section("Attributes").querySelector(".ep-sec-toggle"));
      const box = section("Attributes");
      const input = (name: string) => box.querySelector(`input[aria-label="${name}"]`) as HTMLInputElement;
      expect(input("href").value).toBe("#old");
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      input("href").focus();
      input("href").value = "/pricing";
      input("href").blur();
      await settle();
      expect(calls[0].body).toMatchObject({ op: "attr", at: 110, name: "href", value: "/pricing" });
      expect(document.querySelector("a")!.getAttribute("href")).toBe("/pricing");
      answers.push({ status: 200, body: { id: "e2", hash: "h2", edits: [] } });
      const title = section("Attributes").querySelector('input[aria-label="title"]') as HTMLInputElement;
      title.focus();
      title.value = "";
      title.blur();
      await settle();
      expect(calls[1].body).toMatchObject({ op: "attr", name: "title", value: null });
    });
  });

  describe("changes", () => {
    it("shows this session's changes as a diff, from the server", async () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110">a</p></main>');
      open(document.querySelector("p")!);
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      key("h", { metaKey: true, shiftKey: true, code: "KeyH" } as KeyboardEventInit);
      await settle();
      const diff = { files: [{ file: "Protos/a.html", text: "--- a\n", hunks: [{ header: "@@ -1,1 +1,1 @@", lines: [{ kind: "-", text: "<p>a</p>" }, { kind: "+", text: '<p style="display: none">a</p>' }] }] }] };
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => new Response(JSON.stringify(url === "/api/changes" ? diff : {}), { status: url === "/api/changes" ? 200 : 404 })),
      );
      click(actionButton("History"));
      await settle();
      const changes = section("Changes");
      expect(changes.querySelector(".ep-diff-file")!.textContent).toContain("Protos/a.html");
      expect(Array.from(changes.querySelectorAll(".ep-diff-del, .ep-diff-add")).map((l) => l.textContent)).toEqual([
        "-<p>a</p>",
        '+<p style="display: none">a</p>',
      ]);
    });
  });

  describe("where the page's script made it", () => {
    it("asks for a script-made layer by its text and classes, and shows where it was found", async () => {
      page(".swhy { color: red; }", '<main data-osp-src="100"></main>');
      const made = document.createElement("p");
      made.className = "swhy is-open";
      made.textContent = "Why we ask";
      document.querySelector("main")!.appendChild(made);
      const where = {
        layer: null,
        rules: [null],
        script: [{ file: "Protos/app.js", line: 12, column: 5, editor: null, editorName: null, by: "text", what: "Why we ask" }],
      };
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init: RequestInit = {}) => {
          if (url === "/api/where") {
            calls.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
            return new Response(JSON.stringify(where), { status: 200 });
          }
          return new Response("{}", { status: 404 });
        }),
      );
      open(made);
      await settle();
      click(section("Code").querySelector(".ep-sec-toggle"));
      await settle();
      expect(calls[0].body.at).toBeUndefined();
      expect(calls[0].body.find).toEqual({ text: "Why we ask", classes: ["swhy"], leaf: true });
      const chips = Array.from(section("Code").querySelectorAll(".ep-where-name")).map((c) => c.textContent);
      expect(chips).toEqual(["app.js \u00b7 line 12"]);
      expect(section("Code").textContent).toContain("Found by its text");
    });

    /* A script-made <p> and a server that answers where, then edits. */
    function scriptPage(retype: Record<string, unknown>): HTMLElement {
      page("", '<main data-osp-src="100"></main>');
      const made = document.createElement("p");
      made.className = "swhy";
      made.textContent = "Why we ask";
      document.querySelector("main")!.appendChild(made);
      const where = {
        layer: null,
        rules: [],
        script: [{ file: "Protos/app.js", line: 3, column: 5, editor: null, editorName: null, by: "text", what: "Why we ask" }],
        retype,
      };
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init: RequestInit = {}) => {
          calls.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
          if (url === "/api/where") return new Response(JSON.stringify(where), { status: 200 });
          const answer = answers.shift() ?? { status: 500, body: { error: "no answer queued" } };
          return new Response(JSON.stringify(answer.body), { status: answer.status });
        }),
      );
      return made;
    }

    it("changes a script-made layer's words in the script, when they are there once", async () => {
      const made = scriptPage({ ok: true, file: "Protos/app.js", line: 3, column: 5, editor: null, editorName: null });
      open(made);
      await settle();
      const textBtn = shadow().querySelectorAll(".ed-btn")[0] as HTMLButtonElement;
      expect(textBtn.disabled).toBe(false);
      expect(status()).toContain("Enter or double-click changes its words in the script");
      key("Enter");
      expect(made.getAttribute("contenteditable")).toBeTruthy();
      expect(status()).toContain("app.js line 3");
      made.textContent = "Why we  ask for it";
      answers.push({ status: 200, body: { id: "e1", hash: "h0", edits: [] } });
      made.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await settle();
      const edit = calls.find((c) => c.url === "/api/edit")!;
      expect(edit.body).toMatchObject({ op: "script-text", find: { text: "Why we ask" }, text: "Why we ask for it" });
      expect(made.textContent).toBe("Why we ask for it");
      expect(status()).toContain("Changed the words in app.js at line 3");
    });

    it("says why a script-made layer's words can't be changed, on the button and on Enter", async () => {
      const why = "These words are in the page's scripts 2 times, so which one makes this layer can't be told. Code shows each place.";
      const made = scriptPage({ ok: false, why });
      open(made);
      await settle();
      const textBtn = shadow().querySelectorAll(".ed-btn")[0] as HTMLButtonElement;
      expect(textBtn.disabled).toBe(true);
      expect(textBtn.title).toBe(why);
      key("Enter");
      expect(made.hasAttribute("contenteditable")).toBe(false);
      expect(status()).toBe(why);
      click(section("Code").querySelector(".ep-sec-toggle"));
      await settle();
      expect(section("Code").textContent).toContain(why);
    });

    it("changes words written in several places at the place picked in Code", async () => {
      const made = scriptPage({
        ok: false,
        why: "These words are in the page's scripts 2 times. Pick the place in Code.",
        all: true,
        places: [
          { file: "Protos/app.js", line: 3, column: 5, editor: null, editorName: null, context: "a = 'Why we ask'" },
          { file: "Protos/app.js", line: 9, column: 5, editor: null, editorName: null, context: "b = 'Why we ask'" },
        ],
      });
      open(made);
      await settle();
      expect((shadow().querySelectorAll(".ed-btn")[0] as HTMLButtonElement).disabled).toBe(true);
      click(section("Code").querySelector(".ep-sec-toggle"));
      const second = Array.from(section("Code").querySelectorAll(".ep-place"))[1];
      click(second.querySelector("button.ep-link"));
      expect((shadow().querySelectorAll(".ed-btn")[0] as HTMLButtonElement).disabled).toBe(false);
      key("Enter");
      expect(status()).toContain("app.js line 9");
      made.textContent = "Why we ask you";
      answers.push({ status: 200, body: { id: "e1", hash: "h0", edits: [] } });
      made.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await settle();
      expect(calls.find((c) => c.url === "/api/edit")!.body).toMatchObject({ op: "script-text", pick: 1, text: "Why we ask you" });
    });
  });

  describe("colour", () => {
    it("asks before changing a rule other layers share, then changes the rule", async () => {
      page(
        "button { background-color: #3a5bd9; }",
        '<button data-osp-src="100">Pay</button><button data-osp-src="140">Back</button>',
      );
      open(document.querySelector("button")!);
      pickIn("Fill", "#00aa77");
      expect(calls).toHaveLength(0);
      expect(section("Fill").querySelector(".ep-ask")?.textContent).toContain("of 2 layers");

      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [{ start: 40, end: 47, length: 7 }] } });
      answer("All 2");
      await settle();
      expect(calls[0].body).toMatchObject({
        op: "rule-style",
        sheet: 10,
        path: [0],
        selector: "button",
        props: [["background-color", "#00aa77"]],
      });
      const rule = (document.styleSheets[0].cssRules[0] as CSSStyleRule).style;
      expect(rule.getPropertyValue("background-color")).toMatch(/#00aa77|rgb\(0, 170, 119\)/);

      answers.push({ status: 200, body: { hash: "h0", edits: [{ start: 40, end: 47, length: 7 }] } });
      key("z", { metaKey: true });
      await settle();
      expect(rule.getPropertyValue("background-color")).toMatch(/#3a5bd9|rgb\(58, 91, 217\)/);
    });

    it("sets it on the one layer when asked to", async () => {
      page("button { background-color: #3a5bd9; }", '<button data-osp-src="100">Pay</button><button data-osp-src="140">Back</button>');
      const first = document.querySelector("button")!;
      open(first);
      pickIn("Fill", "#00aa77");
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [{ start: 107, end: 107, length: 30 }] } });
      answer("This one");
      await settle();
      expect(calls[0].body).toMatchObject({ op: "inline-style", at: 100, props: [["background-color", "#00aa77"]] });
      expect(first.style.getPropertyValue("background-color")).toMatch(/#00aa77|rgb\(0, 170, 119\)/);
    });

    it("offers to change the variable a colour comes from", async () => {
      page(
        ":root { --accent: #3a5bd9; } .cta { background-color: var(--accent); }",
        '<a class="cta" data-osp-src="100">Go</a>',
      );
      open(document.querySelector(".cta")!);
      pickIn("Fill", "#e44400");
      expect(shadow().querySelector(".ep-ask")?.textContent).toContain("--accent");
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [{ start: 28, end: 35, length: 7 }] } });
      answer("Change --accent");
      await settle();
      expect(calls[0].body).toMatchObject({ op: "rule-style", path: [0], selector: ":root", props: [["--accent", "#e44400"]] });
    });

    it("changes a rule that styles only this layer without asking", async () => {
      page(".only { color: #111111; }", '<p class="only" data-osp-src="100">Words</p>');
      open(document.querySelector(".only")!);
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [{ start: 30, end: 37, length: 7 }] } });
      pickIn("Text", "#222222");
      await settle();
      expect(calls[0].body).toMatchObject({ op: "rule-style", selector: ".only", props: [["color", "#222222"]] });
    });

    it("offers the page's variables as swatches that write var()", () => {
      page(":root { --accent: #3a5bd9; --gap: 12px; } p { background: #fff; }", '<p data-osp-src="100">Words</p>');
      open(document.querySelector("p")!);
      click(section("Fill").querySelector(".ep-swatch"));
      const titles = Array.from(shadow().querySelectorAll(".ep-swatch-pick")).map((b) => b.getAttribute("title"));
      expect(titles.some((t) => t?.startsWith("--accent"))).toBe(true);
      // A length is not a colour.
      expect(titles.some((t) => t?.startsWith("--gap"))).toBe(false);
    });
  });

  describe("size and layout", () => {
    it("makes an item Fill its flex row with flex, not a width", async () => {
      page(".row { display: flex; }", '<div class="row" data-osp-src="100"><span data-osp-src="120">a</span></div>');
      open(document.querySelector("span")!);
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      choose("Width behaviour", "fill");
      await settle();
      expect(calls[0].body).toMatchObject({ op: "inline-style", at: 120, props: [["width", "auto"], ["flex", "1 1 0%"]] });
    });

    it("makes a grid item Hug with justify-self", async () => {
      page(".g { display: grid; }", '<div class="g" data-osp-src="100"><p data-osp-src="120">a</p></div>');
      open(document.querySelector("p")!);
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      choose("Width behaviour", "hug");
      await settle();
      expect(calls[0].body).toMatchObject({ props: [["width", "auto"], ["justify-self", "start"]] });
    });

    it("fixes a size typed in pixels, taking the item out of flex growth", async () => {
      page(".row { display: flex; }", '<div class="row" data-osp-src="100"><span data-osp-src="120">a</span></div>');
      open(document.querySelector("span")!);
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      typeInto("Width", "240");
      await settle();
      expect(calls[0].body).toMatchObject({ props: [["width", "240px"], ["flex", "0 0 auto"]] });
    });

    it("writes a size to the rule when that rule styles only this layer", async () => {
      page(".hero { width: 300px; }", '<section class="hero" data-osp-src="100"><p data-osp-src="130">x</p></section>');
      open(document.querySelector(".hero")!);
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      choose("Width behaviour", "fill");
      await settle();
      expect(calls[0].body).toMatchObject({ op: "rule-style", selector: ".hero", props: [["width", "auto"]] });
    });

    it("adds auto layout to a frame, turns it horizontal, then sets its gap", async () => {
      page("", '<div data-osp-src="100"><p data-osp-src="110">a</p><p data-osp-src="130">b</p></div>');
      open(document.querySelector("div")!);
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      click(panelButton("Add auto layout"));
      await settle();
      expect(calls[0].body).toMatchObject({ op: "inline-style", at: 100, props: [["display", "flex"], ["flex-direction", "column"], ["gap", "8px"]] });

      answers.push({ status: 200, body: { id: "e2", hash: "h2", edits: [] } });
      click(shadow().querySelector('.ep-seg button[aria-label^="Horizontal"]'));
      await settle();
      expect(calls[1].body).toMatchObject({ props: [["display", "flex"], ["flex-direction", "row"], ["flex-wrap", "nowrap"]] });

      answers.push({ status: 200, body: { id: "e3", hash: "h3", edits: [] } });
      typeInto("Gap between items (gap)", "16");
      await settle();
      expect(calls[2].body).toMatchObject({ props: [["gap", "16px"]] });
    });

    it("resizes by the handle and writes the size it was left at", async () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110">a</p></main>');
      const p = document.querySelector("p") as HTMLElement;
      // The box follows the preview width the handle sets, as layout would.
      p.getBoundingClientRect = () => {
        const w = parseFloat(p.style.width) || 100;
        return { left: 0, top: 0, width: w, height: 40, right: w, bottom: 40, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
      };
      open(p);
      const grip = shadow().querySelector(".ed-handle-e")!;
      grip.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, clientX: 100, clientY: 20 }));
      window.dispatchEvent(new MouseEvent("pointermove", { clientX: 160, clientY: 20 }));
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      window.dispatchEvent(new MouseEvent("pointerup", { clientX: 160, clientY: 20 }));
      await settle();
      expect(calls[0].body).toMatchObject({ op: "inline-style", at: 110, props: [["width", "160px"]] });
      // The preview width came off; the written one went on.
      expect(p.style.width).toBe("160px");
    });
  });

  describe("many layers", () => {
    it("sets one change on every selected layer as one undo step", async () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110">a</p><p data-osp-src="130">b</p></main>');
      const [a, b] = Array.from(document.querySelectorAll("p"));
      open(a);
      click(b, { altKey: true, shiftKey: true });
      expect(section("Fill")).toBeTruthy();
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      answers.push({ status: 200, body: { id: "e2", hash: "h2", edits: [] } });
      click(panelButton("Add a fill"));
      await settle();
      await settle();
      expect(calls.map((c) => c.body.at)).toEqual([110, 130]);
      expect(calls[0].body.group).toBeTruthy();
      expect(calls[1].body.group).toBe(calls[0].body.group);

      answers.push({ status: 200, body: { hash: "h1", edits: [] } });
      answers.push({ status: 200, body: { hash: "h0", edits: [] } });
      key("z", { metaKey: true });
      await settle();
      await settle();
      expect(calls.slice(2).map((c) => [c.body.op, c.body.id])).toEqual([["undo", "e2"], ["undo", "e1"]]);
    });

    it("frames side-by-side layers in auto layout", async () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110">a</p><p data-osp-src="130">b</p></main>');
      const [a, b] = Array.from(document.querySelectorAll("p"));
      open(a);
      click(b, { altKey: true, shiftKey: true });
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [{ start: 110, end: 150, length: 80 }], relocated: [[110, 140], [130, 160]], created: 110 } });
      key("g", { metaKey: true, altKey: true, code: "KeyG" } as KeyboardEventInit);
      await settle();
      expect(calls[0].body).toMatchObject({ op: "wrap", at: 110, last: 130 });
      const wrapper = document.querySelector("main > div")!;
      expect(wrapper.getAttribute("data-osp-src")).toBe("110");
      expect(Array.from(wrapper.children).map((c) => c.getAttribute("data-osp-src"))).toEqual(["140", "160"]);
    });

    it("copies a layer and pastes it after the selection", async () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110">a</p><h2 data-osp-src="130">b</h2></main>');
      const [p, h2] = [document.querySelector("p")!, document.querySelector("h2")!];
      open(p);
      key("c", { metaKey: true, code: "KeyC" } as KeyboardEventInit);
      click(h2, { altKey: true });
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [{ start: 145, end: 145, length: 10 }], relocated: [[110, 145]] } });
      key("v", { metaKey: true, code: "KeyV" } as KeyboardEventInit);
      await settle();
      expect(calls[0].body).toMatchObject({ op: "copy", at: 110, target: 130, place: "after" });
      expect(document.querySelectorAll("p")).toHaveLength(2);
      expect(document.querySelector("h2 + p")!.getAttribute("data-osp-src")).toBe("145");
    });

    function tool(name: string): HTMLButtonElement {
      const b = shadow().querySelector(`.ed-tool[aria-label="${name}"]`) as HTMLButtonElement | null;
      if (!b) throw new Error(`no ${name} tool`);
      return b;
    }

    it("puts a rectangle after the selection with R and Enter, and selects it", async () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110">a</p></main>');
      open(document.querySelector("p")!);
      key("r", { code: "KeyR" } as KeyboardEventInit);
      expect(tool("Rectangle").hasAttribute("data-armed")).toBe(true);
      expect(status()).toContain("Enter puts it after p");
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [{ start: 118, end: 118, length: 70 }], created: 118 } });
      key("Enter");
      await settle();
      expect(calls[0].body).toMatchObject({ op: "insert", at: 110, place: "after", kind: "rect" });
      const made = document.querySelector("p + div") as HTMLElement;
      expect(made.getAttribute("data-osp-src")).toBe("118");
      expect(made.style.width).toBe("100px");
      expect(tool("Rectangle").hasAttribute("data-armed")).toBe(false);
      expect(shadow().querySelector('.ep-sec[data-sec="fill"]')!.hasAttribute("data-flash")).toBe(true);
    });

    it("places text where the page is clicked, and starts typing", async () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110">a</p><p data-osp-src="120">b</p></main>');
      boot();
      enter();
      click(tool("Text"));
      const [, b] = Array.from(document.querySelectorAll("p"));
      document.elementsFromPoint = () => [b];
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [{ start: 128, end: 128, length: 11 }], created: 128 } });
      const at = (type: string) => b.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 1, clientY: 1, button: 0 }));
      at("pointerdown");
      at("pointerup");
      await settle();
      expect(calls[0].body).toMatchObject({ op: "insert", at: 120, place: "after", kind: "text" });
      expect(document.querySelectorAll("p")).toHaveLength(3);
      expect(document.querySelectorAll("p")[2].isContentEditable || document.querySelectorAll("p")[2].getAttribute("contenteditable")).toBeTruthy();
    });

    /* Insert's list and stage. */
    function rows(): string[] {
      return Array.from(shadow().querySelectorAll(".ed-as-list .ed-as-item")).map((b) => b.getAttribute("data-key")!);
    }
    function groups(): string[] {
      return Array.from(shadow().querySelectorAll(".ed-as-list .ed-as-group-name")).map((g) => g.textContent!);
    }
    function row(key: string): HTMLElement {
      const found = shadow().querySelector<HTMLElement>(`.ed-as-item[data-key="${key}"]`);
      if (!found) throw new Error("no row " + key);
      return found;
    }
    function focusRow(key: string): void {
      row(key).dispatchEvent(new PointerEvent("pointerenter"));
    }
    function stageButton(words: string): HTMLElement {
      const found = Array.from(shadow().querySelectorAll<HTMLElement>(".ed-as-stage .ed-as-do")).find((b) => b.textContent!.includes(words));
      if (!found) throw new Error("no stage button " + words);
      return found;
    }
    function insertOpen(): boolean {
      return !shadow().querySelector(".ed-assets")!.hasAttribute("hidden");
    }

    it("drags a component from Insert like a moved layer: lifted, placed freely with Cmd, in one step", async () => {
      document.body.innerHTML = [
        '<div data-osp-src="100" id="one"><div class="card" data-osp-src="120">Card</div><div class="card" data-osp-src="160">Two</div></div>',
        '<div data-osp-src="300" id="two"></div>',
      ].join("");
      boot();
      enter();
      click(shadow().querySelector('.ed-tool[aria-label="Insert"]'));
      const two = document.getElementById("two")!;
      two.getBoundingClientRect = () =>
        ({ left: 400, top: 0, width: 300, height: 600, right: 700, bottom: 600, x: 400, y: 0, toJSON: () => ({}) }) as DOMRect;
      document.elementsFromPoint = () => [two];
      const move = (type: string, x: number, y: number, target: EventTarget = window) =>
        target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, metaKey: true }));
      move("pointerdown", 5, 5, row("div.card"));
      move("pointermove", 500, 200);
      expect(shadow().querySelector(".ed-lift")).not.toBeNull();
      expect(status()).toContain("freely in");
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      answers.push({ status: 200, body: { id: "e2", hash: "h2", edits: [], relocated: [[120, 330]] } });
      answers.push({ status: 200, body: { id: "e3", hash: "h3", edits: [] } });
      move("pointerup", 500, 200);
      expect(shadow().querySelector(".ed-lift")).toBeNull();
      await settle();
      await settle();
      expect(calls.map((c) => c.body.op)).toEqual(["inline-style", "copy", "inline-style"]);
      expect(calls[0].body).toMatchObject({ at: 300, props: [["position", "relative"]] });
      expect(calls[1].body).toMatchObject({ at: 120, target: 300, place: "inside" });
      expect(calls[2].body.props).toContainEqual(["position", "absolute"]);
      expect(new Set(calls.map((c) => c.body.group)).size).toBe(1);
      expect(two.querySelector(".card")).not.toBeNull();
    });

    it("lists words with a component's class as that component, not as a text style", () => {
      page("", '<main data-osp-src="100"><span class="btn" data-osp-src="110">Start</span><p data-osp-src="140">Words</p></main>');
      boot();
      enter();
      click(shadow().querySelector('.ed-tool[aria-label="Insert"]'));
      expect(row("span.btn").querySelector(".ed-as-aa")).toBeNull();
      expect(row("span.btn").textContent).toContain("Button");
      expect(row("p").querySelector(".ed-as-aa")).not.toBeNull();
    });

    it("folds an Insert category from its heading, and the arrow keys pass it by", () => {
      page("", '<main data-osp-src="100"><h2 data-osp-src="110">Hi</h2><button data-osp-src="140" class="btn">a</button><p data-osp-src="170">Words</p></main>');
      boot();
      enter();
      click(shadow().querySelector('.ed-tool[aria-label="Insert"]'));
      const head = (cat: string) => shadow().querySelector<HTMLElement>(`.ed-as-group[data-fold="insert:${cat}"]`)!;
      expect(rows()).toContain("p");
      click(head("body"));
      expect(head("body").getAttribute("aria-expanded")).toBe("false");
      expect(rows()).not.toContain("p");
      expect(groups()).toContain("Body");
      focusRow("h2");
      shadow().querySelector(".ed-as-search")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, composed: true }));
      expect(row("button.btn").hasAttribute("data-on")).toBe(true);
      // Opened again, it remembers the fold.
      click(shadow().querySelector('.ed-tool[aria-label="Insert"]'));
      click(shadow().querySelector('.ed-tool[aria-label="Insert"]'));
      expect(rows()).not.toContain("p");
    });

    const TABLES =
      '<main data-osp-src="100">' +
      '<table class="grid" data-osp-src="110"><tr class="head" data-osp-src="130"><td data-osp-src="150">Ann</td></tr></table>' +
      '<table class="striped" style="width: 100%" data-osp-src="300"><tr class="top" data-osp-src="350"><td class="cell" data-osp-src="370">1</td></tr></table>' +
      '<ul class="links" data-osp-src="500"><li data-osp-src="520">a</li></ul>' +
      "</main>";

    it("swaps a table's look for another's from Insert, keeping its words, and undoes it", async () => {
      page("", TABLES);
      open(document.querySelector("td")!);
      click(shadow().querySelector('.ed-tool[aria-label="Insert"]'));
      focusRow("table.striped");
      const swap = stageButton("Swap style");
      expect(swap.getAttribute("data-swap")).toBe("style");
      answers.push({
        status: 200,
        body: {
          id: "e1",
          hash: "h1",
          edits: [],
          swapped: {
            how: "style",
            parts: [
              { at: 110, add: ["striped"], remove: ["grid"], style: "width: 100%" },
              { at: 130, add: ["top"], remove: ["head"] },
              { at: 150, add: ["cell"], remove: [] },
            ],
          },
        },
      });
      const grid = document.querySelector("table")!;
      grid.classList.add("js-sorted");
      click(swap);
      await settle();
      expect(calls[0].body).toMatchObject({ op: "swap", at: 110, like: 300 });
      expect(grid.className).toBe("js-sorted striped");
      expect(grid.getAttribute("style")).toBe("width: 100%");
      expect(grid.querySelector("tr")!.className).toBe("top");
      expect(grid.querySelector("td")!.className).toBe("cell");
      expect(grid.textContent).toBe("Ann");
      expect(insertOpen()).toBe(false);

      answers.push({ status: 200, body: { hash: "h0", edits: [] } });
      key("z", { metaKey: true });
      await settle();
      expect(grid.className).toBe("js-sorted grid");
      expect(grid.hasAttribute("style")).toBe(false);
      expect(grid.querySelector("tr")!.className).toBe("head");
      expect(grid.querySelector("td")!.hasAttribute("class")).toBe(false);
    });

    it("replaces a component with another of its category and another tag", async () => {
      page("", TABLES);
      open(document.querySelector("li")!);
      click(shadow().querySelector('.ed-tool[aria-label="Insert"]'));
      focusRow("table.striped");
      expect(stageButton("Replace").getAttribute("data-swap")).toBe("replace");
      answers.push({
        status: 200,
        body: { id: "e1", hash: "h1", edits: [{ start: 500, end: 530, length: 120 }], relocated: [[300, 500], [350, 550], [370, 570]], swapped: { how: "replace" } },
      });
      click(stageButton("Replace"));
      await settle();
      expect(calls[0].body).toMatchObject({ op: "swap", at: 500, like: 300 });
      expect(document.querySelector("ul")).toBeNull();
      const tables = document.querySelectorAll("table");
      expect(tables).toHaveLength(3);
      expect(tables[2].getAttribute("data-osp-src")).toBe("500");
      expect(tables[2].querySelector("td")!.getAttribute("data-osp-src")).toBe("570");

      answers.push({ status: 200, body: { hash: "h0", edits: [{ start: 500, end: 620, length: 30 }] } });
      key("z", { metaKey: true });
      await settle();
      expect(document.querySelectorAll("table")).toHaveLength(2);
      expect(document.querySelector("ul")!.getAttribute("data-osp-src")).toBe("500");
    });

    it("offers no swap with nothing selected", () => {
      page("", TABLES);
      boot();
      enter();
      click(shadow().querySelector('.ed-tool[aria-label="Insert"]'));
      focusRow("table.striped");
      expect(shadow().querySelector(".ed-as-stage [data-swap]")).toBeNull();
    });

    it("adds a button in the page's own classes from Insert's basics", async () => {
      page("", '<main data-osp-src="100"><button data-osp-src="110" class="btn">a</button><button data-osp-src="140" class="btn btn-primary">b</button></main>');
      boot();
      enter();
      click(shadow().querySelector('.ed-tool[aria-label="Insert"]'));
      focusRow("basic-button");
      expect(shadow().querySelector(".ed-as-title")!.textContent).toBe("Button");
      expect(shadow().querySelector(".ed-as-basic")!.textContent).toContain("like \u201cb\u201d");
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [{ start: 200, end: 200, length: 60 }], created: 200 } });
      click(stageButton("Add"));
      await settle();
      expect(calls[0].body).toMatchObject({ op: "insert", at: null, place: "inside", kind: "button", like: { cls: "btn btn-primary" } });
      const made = document.querySelectorAll("button")[2];
      expect(made.className).toBe("btn btn-primary");
      expect(made.getAttribute("type")).toBe("button");
      expect(insertOpen()).toBe(false);
    });

    const PLANS =
      '<main data-osp-src="100">' +
      '<div class="plan" data-osp-src="110"><h2 class="title" data-osp-src="120">Starter</h2><p class="price" data-osp-src="140">$0</p><button class="btn" data-osp-src="160">Go</button></div>' +
      '<div class="plan" data-osp-src="210"><h2 class="title" data-osp-src="220">Team</h2><p class="price" data-osp-src="240">$24</p><button class="btn" data-osp-src="260">Go</button></div>' +
      '<p class="lede" data-osp-src="300">Start free.</p>' +
      "</main>";

    it("lists everything once by kind, and opens the stage on what the selection's card uses", () => {
      page("", PLANS);
      open(document.querySelectorAll("h2")[1]);
      click(shadow().querySelector('.ed-tool[aria-label="Insert"]'));
      expect(insertOpen()).toBe(true);
      expect(groups()).toEqual(["Headings", "Body", "Buttons", "Cards", "Basics"]);
      expect(rows().slice(0, 5)).toEqual(["h2.title", "p.price", "p.lede", "button.btn", "div.plan"]);
      expect(new Set(rows()).size).toBe(rows().length);
      // The selection is in a plan card: its first part is on the stage.
      expect(row("h2.title").hasAttribute("data-on")).toBe(true);
      expect(shadow().querySelector(".ed-as-title")!.textContent).toBe("Text like \u201cStarter\u201d");
      expect(shadow().querySelector(".ed-as-stage .ed-as-pv")).not.toBeNull();
      // Pointing at another row puts it on the stage.
      focusRow("div.plan");
      expect(shadow().querySelector(".ed-as-title")!.textContent).toBe("Plan card");
      expect(row("div.plan").querySelector("small")!.textContent).toBe("\u00d72");
      expect(row("h2.title").hasAttribute("data-on")).toBe(false);
      // And the arrow keys move along the list.
      shadow().querySelector(".ed-as-search")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, composed: true }));
      expect(row("button.btn").hasAttribute("data-on")).toBe(true);
    });

    it("adds a card beside its own kind, then gets out of the way and shows it selected", async () => {
      page("", PLANS);
      open(document.querySelectorAll("h2")[1]);
      click(shadow().querySelector('.ed-tool[aria-label="Insert"]'));
      focusRow("div.plan");
      expect(stageButton("Add").textContent).toBe("Add after div.plan, in main");
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [{ start: 280, end: 280, length: 90 }], relocated: [[110, 280], [120, 290], [140, 310], [160, 330]] } });
      click(stageButton("Add"));
      await settle();
      expect(calls[0].body).toMatchObject({ op: "copy", at: 110, target: 210, place: "after" });
      const plans = document.querySelectorAll(".plan");
      expect(plans).toHaveLength(3);
      expect(status()).toContain("Added a plan card like \u201cStarter\u201d after div.plan");
      expect(status()).toContain("Undo");
      // Closed, so the new card can be seen, and it is the selection.
      expect(insertOpen()).toBe(false);
      expect(shadow().querySelector(".ed-crumb[data-current]")?.textContent).toBe("div.plan");
      // Insert opens again on the same thing, which now counts three.
      click(shadow().querySelector('.ed-tool[aria-label="Insert"]'));
      expect(row("div.plan").hasAttribute("data-on")).toBe(true);
      expect(row("div.plan").querySelector("small")!.textContent).toBe("\u00d73");
    });

    it("adds text in a page's style after the selection, ready to type", async () => {
      page("", PLANS);
      open(document.querySelector(".lede")!);
      click(shadow().querySelector('.ed-tool[aria-label="Insert"]'));
      focusRow("h2.title");
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [{ start: 330, end: 330, length: 30 }], relocated: [[120, 330]] } });
      click(stageButton("Add"));
      await settle();
      expect(calls[0].body).toMatchObject({ op: "copy", at: 120, target: 300, place: "after" });
      const made = document.querySelector(".lede + h2")!;
      expect(made.getAttribute("data-osp-src")).toBe("330");
      expect(made.getAttribute("contenteditable")).toBeTruthy();
    });

    it("drags from the stage as well as the list", () => {
      page("", PLANS);
      open(document.querySelectorAll("h2")[1]);
      click(shadow().querySelector('.ed-tool[aria-label="Insert"]'));
      focusRow("div.plan");
      const canvas = shadow().querySelector<HTMLElement>(".ed-as-canvas")!;
      expect(canvas.classList.contains("ed-as-grab")).toBe(true);
      canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 60, clientY: 60 }));
      expect(shadow().querySelector(".ed-assets")!.hasAttribute("data-dragging")).toBe(true);
      window.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true }));
      expect(shadow().querySelector(".ed-assets")!.hasAttribute("data-dragging")).toBe(false);
    });

    it("searches the whole page, grouped by kind, and closes with Esc", () => {
      page("", PLANS);
      open(document.querySelectorAll("h2")[0]);
      click(shadow().querySelector('.ed-tool[aria-label="Insert"]'));
      const search = shadow().querySelector(".ed-as-search") as HTMLInputElement;
      search.value = "price";
      search.dispatchEvent(new Event("input", { bubbles: true }));
      expect(rows()).toEqual(["p.price"]);
      expect(groups()).toEqual(["Body"]);
      expect(shadow().querySelector(".ed-as-title")!.textContent).toBe("Text like \u201c$0\u201d");
      search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));
      expect(insertOpen()).toBe(false);
    });

    it("tells two components of the same name apart by the class the second adds", () => {
      page(
        "",
        '<main data-osp-src="100">' +
          '<div class="plan" data-osp-src="110"><h2 data-osp-src="120">A</h2><p data-osp-src="130">x</p></div>' +
          '<div class="plan" data-osp-src="210"><h2 data-osp-src="220">B</h2><p data-osp-src="230">y</p></div>' +
          '<div class="plan featured" data-osp-src="310"><h2 data-osp-src="320">C</h2><p data-osp-src="330">z</p></div>' +
          "</main>",
      );
      boot();
      enter();
      click(shadow().querySelector('.ed-tool[aria-label="Insert"]'));
      expect(row("div.plan").querySelector(".ed-as-name")!.textContent).toBe("Plan card");
      expect(row("div.plan.featured").querySelector(".ed-as-name")!.textContent).toBe("Plan card, featured");
    });

    it("leaves script-made layers out of Insert", () => {
      page("", '<main data-osp-src="100"><button class="btn" data-osp-src="110">a</button><button class="made">b</button></main>');
      boot();
      enter();
      click(shadow().querySelector('.ed-tool[aria-label="Insert"]'));
      expect(rows()).toContain("button.btn");
      expect(rows()).not.toContain("button.made");
    });

    it("puts a tool down with Esc, without touching the selection", () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110">a</p></main>');
      open(document.querySelector("p")!);
      key("f", { code: "KeyF" } as KeyboardEventInit);
      expect(tool("Frame").hasAttribute("data-armed")).toBe(true);
      expect(document.getElementById("osp-placing")).not.toBeNull();
      key("Escape");
      expect(tool("Frame").hasAttribute("data-armed")).toBe(false);
      expect(document.getElementById("osp-placing")).toBeNull();
      expect(calls).toHaveLength(0);
      expect(shadow().querySelector(".ed-sel")!.hasAttribute("hidden")).toBe(false);
    });

    it("opens History from the bar", async () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110">a</p></main>');
      open(document.querySelector("p")!);
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [{ start: 110, end: 110, length: 22 }] } });
      key("h", { metaKey: true, shiftKey: true, code: "KeyH" } as KeyboardEventInit);
      await settle();
      click(actionButton("History"));
      const history = shadow().querySelector('.ep-sec[data-sec="history"]')!;
      expect(history.hasAttribute("data-flash")).toBe(true);
      expect(history.textContent).toContain("Latest");
    });

    it("copies a layer's look and pastes only what differs", async () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110" style="color: rgb(255, 0, 0)">a</p><p data-osp-src="140">b</p></main>');
      const [a, b] = Array.from(document.querySelectorAll("p"));
      open(a);
      key("c", { metaKey: true, altKey: true, code: "KeyC" } as KeyboardEventInit);
      click(b, { altKey: true });
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      key("v", { metaKey: true, altKey: true, code: "KeyV" } as KeyboardEventInit);
      await settle();
      expect(calls[0].body).toMatchObject({ op: "inline-style", at: 140, props: [["color", "rgb(255, 0, 0)"]] });
    });

    it("opens a right-click menu of what can be done", () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110">a</p></main>');
      boot();
      enter();
      const p = document.querySelector("p")!;
      p.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
      const menu = shadow().querySelector(".ed-context") as HTMLElement;
      expect(menu.hidden).toBe(false);
      const items = Array.from(menu.querySelectorAll(".ed-menu-item span")).map((n) => n.textContent);
      expect(items).toContain("Frame selection");
      expect(items).toContain("Copy properties");
      expect(status()).toContain("p");
    });

    it("shows and edits a hover state through the layer's own :hover rule", async () => {
      page("a:hover { color: #ff0000; }", '<a class="go" data-osp-src="100" href="#">Go</a>');
      open(document.querySelector("a")!);
      click(Array.from(section("State").querySelectorAll("button")).find((b) => b.textContent === "Hover")!);
      expect(document.querySelector("a")!.getAttribute("data-osp-force")).toBe("hover");
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      pickIn("Text", "#00ff00");
      await settle();
      expect(calls[0].body).toMatchObject({ op: "rule-style", selector: "a:hover", props: [["color", "#00ff00"]] });
      key("Escape");
      expect(document.querySelector("a")!.hasAttribute("data-osp-force")).toBe(false);
    });
  });

  describe("script-built layers and widths", () => {
    it("styles a layer the script made through a rule that names every one like it", async () => {
      page(".x { color: red; }", '<ul id="todos" data-osp-src="100"></ul>');
      const list = document.querySelector("ul")!;
      list.innerHTML = '<li class="todo is-done">a</li><li class="todo">b</li>';
      open(list.querySelector("li")!);

      expect(status()).toContain("rule for li.todo");
      expect(status()).toContain("all 2 elements");
      expect(actionButton("Delete").disabled).toBe(true);

      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [{ start: 40, end: 40, length: 20 }] } });
      pickIn("Text", "#00aa77");
      await settle();
      // The state class is left out: the rule is for the kind of thing.
      expect(calls[0].body).toMatchObject({ op: "add-rule", sheet: 10, selector: "li.todo", props: [["color", "#00aa77"]] });
      const rules = document.querySelector("style")!.sheet!.cssRules;
      expect((rules[rules.length - 1] as CSSStyleRule).selectorText).toBe("li.todo");

      answers.push({ status: 200, body: { hash: "h0", edits: [{ start: 40, end: 60, length: 0 }] } });
      key("z", { metaKey: true });
      await settle();
      expect(document.querySelector("style")!.sheet!.cssRules).toHaveLength(1);
    });

    it("changes the file's own rule for script-made layers when it has one", async () => {
      page(".todo { background-color: #fff; }", '<ul id="todos" data-osp-src="100"></ul>');
      const list = document.querySelector("ul")!;
      list.innerHTML = '<li class="todo">a</li><li class="todo">b</li>';
      open(list.querySelector("li")!);
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      pickIn("Fill", "#eeeeee");
      await settle();
      expect(calls[0].body).toMatchObject({ op: "rule-style", selector: ".todo", props: [["background-color", "#eeeeee"]] });
    });

    it("warns when the page's script restyles a layer, and not for the notch's own changes", async () => {
      page("", '<main data-osp-src="100"><p data-osp-src="110">a</p><p data-osp-src="130">b</p></main>');
      boot();
      const [first, second] = Array.from(document.querySelectorAll("p"));
      // The page's script, after the notch's observer started.
      first.classList.add("flash");
      await settle();
      enter();
      click(first, { altKey: true });
      expect(status()).toContain("changes its classes");

      click(second, { altKey: true });
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      pickIn("Text", "#123456");
      await settle();
      click(first, { altKey: true });
      click(second, { altKey: true });
      expect(status()).not.toContain("script changes");
    });

    it("offers a width scope on a page that has width queries, and writes into @media", async () => {
      page("@media (max-width: 600px) { .x { color: red; } }", '<p class="lede" data-osp-src="100">a</p>');
      open(document.querySelector("p")!);
      const scope = Array.from(shadow().querySelectorAll(".ep-top .ep-seg button")).find((b) => b.textContent?.startsWith("Up to"));
      expect(scope).toBeTruthy();
      click(scope!);

      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      pickIn("Text", "#ff0000");
      await settle();
      expect(calls[0].body).toMatchObject({
        op: "add-rule",
        selector: "p.lede",
        media: `(max-width: ${window.innerWidth}px)`,
        props: [["color", "#ff0000"]],
      });

      answers.push({ status: 200, body: { id: "e2", hash: "h2", edits: [] } });
      click(actionButton("Hide"));
      await settle();
      expect(calls[1].body).toMatchObject({ op: "add-rule", props: [["display", "none"]] });
    });

    it("keeps the width scope out of a page that has none", () => {
      page(".x { color: red; }", '<p class="lede" data-osp-src="100">a</p>');
      open(document.querySelector("p")!);
      expect(shadow().querySelector(".ep-top .ep-seg")).toBeNull();
    });
  });

  describe("redo, Space, mixed words, drops", () => {
    it("redoes an undone delete exactly as it happened", async () => {
      boot();
      enter();
      click(document.querySelector("h1"), { altKey: true });
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [{ start: 125, end: 155, length: 0 }], undo: 1, redo: 0 } });
      key("Delete");
      await settle();
      answers.push({ status: 200, body: { id: "e1", hash: "h0", edits: [{ start: 125, end: 125, length: 30 }], undo: 0, redo: 1 } });
      key("z", { metaKey: true });
      await settle();
      expect(document.querySelector("h1")).not.toBeNull();

      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [{ start: 125, end: 155, length: 0 }], undo: 1, redo: 0 } });
      key("z", { metaKey: true, shiftKey: true });
      await settle();
      expect(calls[2].body).toMatchObject({ op: "redo", id: "e1", hash: "h0" });
      expect(document.querySelector("h1")).toBeNull();
      expect(document.querySelector("p")!.getAttribute("data-osp-src")).toBe("130");
      expect(status()).toContain("Redid the delete of h1");
    });

    it("undoes from the server's record on a page that has reloaded since", async () => {
      (window as unknown as { __ospEditBoot: unknown }).__ospEditBoot = { page: "proto/index.html", hash: "h9", ok: true, history: { undo: 2, redo: 0 } };
      new Function("EDIT_CSS", EDIT_SCRIPT)(EDIT_CSS);
      new Function(overlayBundle())();
      enter();
      const undo = Array.from(shadow().querySelectorAll(".ed-actions .ed-btn")).find((b) => b.textContent === "Undo") as HTMLButtonElement;
      expect(undo.disabled).toBe(false);
      answers.push({ status: 200, body: { id: "e7", hash: "h8", edits: [], reload: true, undo: 1, redo: 1 } });
      click(undo);
      await settle();
      expect(calls[0].body).toEqual({ op: "undo", page: "proto/index.html", hash: "h9" });
      expect(status()).toContain("Reloading");
    });

    it("lets the page have the pointer while Space is held", () => {
      boot();
      enter();
      const link = document.querySelector("a")!;
      const followed = vi.fn();
      link.addEventListener("click", followed);
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
      click(link);
      expect(followed).toHaveBeenCalledTimes(1);
      document.body.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true, cancelable: true }));
      click(link);
      expect(followed).toHaveBeenCalledTimes(1);
    });

    it("retypes words among inline markup piece by piece, keeping the markup", async () => {
      document.body.innerHTML = '<p data-osp-src="100">Read <b data-osp-src="108">bold</b> words</p>';
      boot();
      enter();
      const p = document.querySelector("p")!;
      click(p, { altKey: true });
      key("Enter");
      expect(p.getAttribute("contenteditable")).toBeTruthy();
      p.querySelector("b")!.firstChild!.textContent = "brave";
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [{ start: 129, end: 133, length: 5 }] } });
      p.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await settle();
      expect(calls[0].body).toMatchObject({ op: "texts", at: 100, texts: ["Read ", "brave", " words"] });
      expect(p.innerHTML).toBe('Read <b data-osp-src="108">brave</b> words');

      answers.push({ status: 200, body: { id: "e1", hash: "h0", edits: [{ start: 129, end: 134, length: 4 }] } });
      key("z", { metaKey: true });
      await settle();
      expect(p.innerHTML).toBe('Read <b data-osp-src="108">bold</b> words');
    });

    function drag(from: Element, to: { x: number; y: number }): void {
      const at = (type: string, x: number, y: number, on: EventTarget) =>
        on.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }));
      at("pointerdown", 5, 5, from);
      window.dispatchEvent(new MouseEvent("pointermove", { clientX: to.x, clientY: to.y }));
      at("pointerup", to.x, to.y, from);
      at("click", to.x, to.y, from);
    }

    it("drops an element into an empty container", async () => {
      document.body.innerHTML = '<main data-osp-src="10"><h2 data-osp-src="20">T</h2><div class="slot" data-osp-src="40"></div></main>';
      boot();
      enter();
      const h2 = document.querySelector("h2")!;
      const slot = document.querySelector(".slot")!;
      click(h2, { altKey: true });
      document.elementsFromPoint = () => [slot];
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [], relocated: [[20, 40]] } });
      drag(h2, { x: 50, y: 80 });
      await settle();
      expect(calls[0].body).toMatchObject({ op: "move", at: 20, target: 40, place: "inside" });
      expect(slot.firstElementChild).toBe(h2);
    });

    it("places a grid item in the empty cell it is dropped on", async () => {
      document.head.innerHTML = meta() + '<style data-osp-src="5">.g { display: grid; grid-template-columns: 100px 100px; grid-template-rows: 50px 50px; }</style>';
      document.body.innerHTML = '<div class="g" data-osp-src="100"><p data-osp-src="120">a</p><p data-osp-src="140">b</p></div>';
      boot();
      enter();
      const grid = document.querySelector(".g") as HTMLElement;
      grid.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
      const first = document.querySelector("p")!;
      click(first, { altKey: true });
      document.elementsFromPoint = () => [grid];
      answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [] } });
      drag(first, { x: 150, y: 75 });
      await settle();
      expect(calls[0].body).toMatchObject({ op: "inline-style", at: 120, props: [["grid-column", "2"], ["grid-row", "2"]] });
    });
  });

  it("edits a screen inside a phone frame, through the outer page's bar", async () => {
    document.body.innerHTML = '<div class="phone" data-osp-src="50"><iframe id="screen"></iframe></div>';
    boot();
    enter();
    const frame = document.getElementById("screen") as HTMLIFrameElement;
    const win = frame.contentWindow as Window & typeof globalThis;
    const doc = frame.contentDocument!;
    doc.body.innerHTML = '<h2 data-osp-src="300">Cart</h2><p data-osp-src="330">Two items</p>';
    // The frame drawn at half size, 100px in: what toHost has to undo.
    frame.getBoundingClientRect = () => ({ left: 100, top: 40, width: 195, height: 422, right: 295, bottom: 462, x: 100, y: 40, toJSON: () => ({}) }) as DOMRect;
    Object.defineProperty(frame, "offsetWidth", { configurable: true, value: 390 });
    const h2 = doc.querySelector("h2") as HTMLElement;
    h2.getBoundingClientRect = () => ({ left: 20, top: 10, width: 200, height: 30, right: 220, bottom: 40, x: 20, y: 10, toJSON: () => ({}) }) as DOMRect;

    // Under vitest the test's window global and jsdom's real window -- the
    // frame's parent -- are two objects; in a browser they are one.
    (win.parent as unknown as { __ospEdit: unknown }).__ospEdit = (window as unknown as { __ospEdit: unknown }).__ospEdit;
    // The screen's own copy of the script, run in the frame's window.
    (win as unknown as { __ospEditBoot: unknown }).__ospEditBoot = { page: "proto/screens/cart.html", hash: "c0", ok: true };
    new Function(
      "window", "document", "location", "navigator", "sessionStorage", "MutationObserver", "NodeFilter", "EDIT_CSS",
      EDIT_SCRIPT,
    )(win, doc, win.location, win.navigator, win.sessionStorage, win.MutationObserver, win.NodeFilter, EDIT_CSS);

    h2.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true }));
    const bars = Array.from(shadow().querySelectorAll(".ed-bar")) as HTMLElement[];
    expect(bars).toHaveLength(2);
    // The screen holds the selection, so its bar shows and the page's does not.
    expect(bars.filter((b) => !b.hidden)).toHaveLength(1);
    const visible = bars.find((b) => !b.hidden)!;
    expect(visible.querySelector(".ed-crumb[data-current]")?.textContent).toBe("h2");

    // Its box is where the frame shows it: 100 + 20 * 0.5 across, 40 + 10 * 0.5 down.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const boxes = Array.from(shadow().querySelectorAll(".ed-sel")) as HTMLElement[];
    const box = boxes.find((b) => !b.hidden)!;
    expect(box.style.left).toBe("110px");
    expect(box.style.top).toBe("45px");
    expect(box.style.width).toBe("100px");

    // Delete pressed in the outer page reaches the screen, and edits its file.
    answers.push({ status: 200, body: { id: "e1", hash: "c1", edits: [{ start: 300, end: 330, length: 0 }] } });
    key("Delete");
    await settle();
    expect(calls[0].body).toMatchObject({ page: "proto/screens/cart.html", hash: "c0", op: "delete", at: 300 });
    expect(doc.querySelector("h2")).toBeNull();
  });

  it("comes back in edit mode after a reload", () => {
    sessionStorage.setItem("osp-edit-active", "1");
    boot();
    expect(shadow().querySelector('.co-mode[data-mode="edit"]')?.hasAttribute("data-active")).toBe(true);
  });
});

describe("adding a slide", () => {
  function deck(): void {
    document.body.innerHTML = [
      '<main data-osp-src="50" class="deck">',
      '<section data-osp-src="100" id="one" class="slide active"><h1 data-osp-src="130">One</h1></section>',
      '<section data-osp-src="200" class="slide" hidden><h1 data-osp-src="230">Two</h1></section>',
      "</main>",
    ].join("");
  }

  function slideButton(): HTMLButtonElement {
    const found = Array.from(shadow().querySelectorAll<HTMLButtonElement>(".ed-btn")).find((b) =>
      b.textContent?.includes("Add slide"),
    );
    if (!found) throw new Error("no Add slide button");
    return found;
  }

  it("is not offered on a page that is not a deck", () => {
    boot();
    enter();
    click(document.querySelector("h1"));
    expect(slideButton().hidden).toBe(true);
  });

  it("is offered on a deck, writes an empty slide after the one on screen, and turns to it", async () => {
    deck();
    boot();
    enter();
    click(document.querySelector("h1"));
    await new Promise((resolve) => setTimeout(resolve, 450));
    click(document.querySelector("h1"));
    expect(slideButton().hidden).toBe(false);

    answers.push({
      status: 200,
      body: {
        id: "e1",
        hash: "h1",
        edits: [{ start: 175, end: 175, length: 60 }],
        created: 175,
        slide: { cls: "slide", heading: "h1", headingCls: "", headingAt: 198 },
      },
    });
    click(slideButton());
    await settle();

    expect(calls[0].body).toMatchObject({ op: "slide", at: 100 });
    const slides = document.querySelectorAll("section");
    expect(slides).toHaveLength(3);
    const [one, made, two] = Array.from(slides);
    expect(made.getAttribute("data-osp-src")).toBe("175");
    expect(made.querySelector("h1")!.getAttribute("data-osp-src")).toBe("198");
    expect(made.textContent).toBe("New slide");
    expect(two.getAttribute("data-osp-src")).toBe("260");
    // The deck's state moved: the new slide is up, the old one hidden like the rest.
    expect(made.className).toBe("slide active");
    expect(made.hasAttribute("hidden")).toBe(false);
    expect(one.hasAttribute("hidden")).toBe(true);
    expect(one.className).toBe("slide");
    // Its own name stays its own.
    expect(one.id).toBe("one");
    expect(made.id).toBe("");

    answers.push({ status: 200, body: { hash: "h0", edits: [{ start: 175, end: 235, length: 0 }] } });
    key("Escape");
    key("z", { metaKey: true });
    await settle();
    expect(document.querySelectorAll("section")).toHaveLength(2);
    expect(one.hasAttribute("hidden")).toBe(false);
    expect(one.className).toBe("slide active");
    expect(two.getAttribute("data-osp-src")).toBe("200");
  });

  it("turns to the new slide without handing it the old one's own classes", async () => {
    document.body.innerHTML = [
      '<main data-osp-src="50" class="deck">',
      '<section data-osp-src="100" class="slide title active"><h1 data-osp-src="130">One</h1></section>',
      '<section data-osp-src="200" class="slide" hidden><h1 data-osp-src="230">Two</h1></section>',
      "</main>",
    ].join("");
    boot();
    enter();
    click(document.querySelector("h1"));
    answers.push({
      status: 200,
      body: {
        id: "e1",
        hash: "h1",
        edits: [{ start: 175, end: 175, length: 60 }],
        created: 175,
        slide: { cls: "slide", heading: "h1", headingCls: "", headingAt: 198 },
      },
    });
    click(slideButton());
    await settle();
    const [one, made] = Array.from(document.querySelectorAll("section"));
    expect(made.className).toBe("slide active");
    expect(one.className).toBe("slide title");
    expect(one.hasAttribute("hidden")).toBe(true);
  });
});

describe("keys while one of the overlay's own buttons has focus", () => {
  function editButton(): HTMLButtonElement {
    const b = shadow().querySelector<HTMLButtonElement>('.co-mode[data-mode="edit"]');
    if (!b) throw new Error("no edit button");
    return b;
  }

  function pressIn(target: Element, name: string, code: string, init: KeyboardEventInit = {}): void {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: name, code, bubbles: true, composed: true, cancelable: true, ...init }));
  }

  function bare(): boolean {
    return shadow().querySelector(".osp-overlay")!.hasAttribute("data-bare");
  }

  it("gives the keyboard back to the page when the notch's Edit button turns Edit mode on", () => {
    boot();
    // Where a click focuses a button (Obsidian's Electron), the Edit button
    // still has focus when Edit mode starts.
    editButton().focus();
    expect(shadow().activeElement).toBe(editButton());
    enter();
    expect(shadow().activeElement).toBeNull();
  });

  it("still takes Cmd shortcuts when a button of ours has focus", async () => {
    boot();
    enter();
    click(document.querySelector("#lede"));
    editButton().focus();

    pressIn(editButton(), "\\", "Backslash", { metaKey: true });
    expect(bare()).toBe(true);
    pressIn(editButton(), "\\", "Backslash", { metaKey: true });
    expect(bare()).toBe(false);

    // jsdom has no layout, so the click selected the outermost block, the section.
    answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [{ start: 220, end: 220, length: 120 }], relocated: [[100, 220]] } });
    pressIn(editButton(), "d", "KeyD", { metaKey: true });
    await settle();
    expect(calls[0]?.body).toMatchObject({ op: "duplicate", at: 100 });
  });

  it("leaves every key to a text field of ours", () => {
    boot();
    enter();
    const field = document.createElement("input");
    shadow().querySelector(".osp-overlay")!.appendChild(field);
    field.focus();
    pressIn(field, "\\", "Backslash", { metaKey: true });
    expect(bare()).toBe(false);
    field.remove();
  });

  it("keeps a click on one of our buttons from taking focus", () => {
    boot();
    enter();
    const press = new MouseEvent("mousedown", { bubbles: true, composed: true, cancelable: true });
    editButton().dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
  });
});

describe("deleting a slide", () => {
  function deck(slides: number, shown: number): void {
    const parts = ['<main data-osp-src="50" class="deck">'];
    for (let i = 0; i < slides; i++) {
      const at = 100 + i * 100;
      const up = i === shown;
      parts.push(
        `<section data-osp-src="${at}" class="slide${up ? " active" : ""}"${up ? "" : " hidden"}><h1 data-osp-src="${at + 30}">S${i}</h1></section>`,
      );
    }
    parts.push("</main>");
    document.body.innerHTML = parts.join("");
  }

  function button(word: string): HTMLButtonElement {
    const found = Array.from(shadow().querySelectorAll<HTMLButtonElement>(".ed-btn")).find(
      (b) => b.querySelector("span")?.textContent === word,
    );
    if (!found) throw new Error("no " + word + " button");
    return found;
  }

  function shownTitle(): string {
    return Array.from(document.querySelectorAll("section"))
      .filter((s) => !s.hasAttribute("hidden"))
      .map((s) => s.textContent)
      .join(",");
  }

  it("deletes the slide on screen and shows the next one, and Undo puts both back", async () => {
    deck(3, 1);
    boot();
    enter();
    expect(button("Delete slide").hidden).toBe(false);

    answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [{ start: 200, end: 300, length: 0 }] } });
    click(button("Delete slide"));
    await settle();

    expect(calls[0].body).toMatchObject({ op: "delete", at: 200 });
    expect(document.querySelectorAll("section")).toHaveLength(2);
    expect(shownTitle()).toBe("S2");
    expect(document.querySelectorAll("section")[1].getAttribute("data-osp-src")).toBe("200");
    expect(document.querySelectorAll("section")[1].className).toBe("slide active");
    expect(status()).toContain("Deleted slide");

    answers.push({ status: 200, body: { hash: "h0", edits: [{ start: 200, end: 200, length: 100 }] } });
    key("z", { metaKey: true });
    await settle();
    const sections = document.querySelectorAll("section");
    expect(sections).toHaveLength(3);
    expect(shownTitle()).toBe("S1");
    expect(sections[1].className).toBe("slide active");
    expect(sections[2].hasAttribute("hidden")).toBe(true);
    expect(sections[2].getAttribute("data-osp-src")).toBe("300");
  });

  it("shows the one before when the last slide goes", async () => {
    deck(3, 2);
    boot();
    enter();
    answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [{ start: 300, end: 400, length: 0 }] } });
    click(button("Delete slide"));
    await settle();
    expect(calls[0].body).toMatchObject({ op: "delete", at: 300 });
    expect(shownTitle()).toBe("S1");
  });

  it("keeps a deck's last slide", async () => {
    // One shown and one hidden is still a deck; delete one, and the other stays.
    deck(2, 0);
    boot();
    enter();
    answers.push({ status: 200, body: { id: "e1", hash: "h1", edits: [{ start: 100, end: 200, length: 0 }] } });
    click(button("Delete slide"));
    await settle();
    expect(document.querySelectorAll("section")).toHaveLength(1);
    // With one slide left this is no deck any more, so nothing more is sent.
    click(button("Delete slide"));
    await settle();
    expect(calls).toHaveLength(1);
  });
});

describe("slides in Insert", () => {
  function deck(): void {
    document.body.innerHTML = [
      '<main data-osp-src="50" class="deck">',
      '<section data-osp-src="100" id="one" class="slide active"><h1 data-osp-src="130">Title</h1><p data-osp-src="160">Lede</p></section>',
      '<section data-osp-src="200" class="slide" hidden><h2 data-osp-src="230">Shipped</h2><ul data-osp-src="260"><li data-osp-src="270">Edit mode</li></ul></section>',
      '<section data-osp-src="300" class="slide" hidden><h2 data-osp-src="330">Next</h2><ul data-osp-src="360"><li data-osp-src="370">More</li></ul></section>',
      "</main>",
    ].join("");
  }

  function libraryDeck(): void {
    document.body.innerHTML = [
      '<main data-osp-src="50" class="deck">',
      '<section data-osp-src="100" class="slide active" data-layout="Title"><h1 data-osp-src="130">Hi</h1><p data-osp-src="160">Sub</p></section>',
      '<section data-osp-src="200" class="slide" hidden><h2 data-osp-src="230">Plain</h2></section>',
      '<section data-osp-src="250" hidden data-slide-library>',
      '<section data-osp-src="300" class="slide" data-layout="Title"><h1 data-osp-src="330">Title here</h1></section>',
      '<section data-osp-src="400" class="slide quote" data-layout="Quote"><blockquote data-osp-src="430">Words</blockquote><p data-osp-src="460">Name</p></section>',
      "</section>",
      "</main>",
    ].join("");
  }

  function openInsert(): void {
    boot();
    enter();
    click(shadow().querySelector('.ed-tool[aria-label="Insert"]'));
  }

  /* The rows under Slides, by name. */
  function slideRows(): string[] {
    return Array.from(shadow().querySelectorAll('.ed-as-item[data-key^="slide-"] .ed-as-name')).map((n) => n.textContent!);
  }
  function row(key: string): HTMLElement {
    const found = shadow().querySelector<HTMLElement>(`.ed-as-item[data-key="${key}"]`);
    if (!found) throw new Error("no row " + key);
    return found;
  }
  function focusRow(key: string): void {
    row(key).dispatchEvent(new PointerEvent("pointerenter"));
  }
  function stageButton(words: string): HTMLElement {
    const found = Array.from(shadow().querySelectorAll<HTMLElement>(".ed-as-stage .ed-as-do")).find((b) => b.textContent!.includes(words));
    if (!found) throw new Error("no stage button " + words);
    return found;
  }

  it("lists one row per layout the deck uses, first, on a deck only", () => {
    deck();
    openInsert();
    expect(shadow().querySelector(".ed-as-list .ed-as-group-name")!.textContent).toBe("Slides");
    // No blank slide: that is the bar's Add slide.
    expect(slideRows()).toEqual(["Heading + Text", "Heading + List"]);
    expect(row("slide-Heading + List").querySelector("small")!.textContent).toBe("\u00d72");
  });

  it("has no Slides on a page that is not a deck", () => {
    boot();
    enter();
    click(shadow().querySelector('.ed-tool[aria-label="Insert"]'));
    expect(shadow().querySelector('.ed-as-item[data-key^="slide-"]')).toBeNull();
  });

  it("adds a slide laid out like another, words and all, after the one on screen, and turns to it", async () => {
    deck();
    openInsert();
    focusRow("slide-Heading + List");
    expect(stageButton("Add after").textContent).toBe("Add after slide 1");
    // The copy goes in at 175: <section class="slide"> is 23 characters, then
    // the template's contents, which started at 223, in the same order.
    answers.push({
      status: 200,
      body: {
        id: "e1",
        hash: "h1",
        edits: [{ start: 175, end: 175, length: 100 }],
        created: 175,
        relocated: [[230, 198], [260, 228], [270, 238]],
        slide: { cls: "slide", heading: "h2", headingCls: "", headingAt: 198 },
      },
    });
    click(stageButton("Add after"));
    await settle();

    expect(calls[0].body).toMatchObject({ op: "slide", at: 100, like: 200 });
    const sections = Array.from(document.querySelectorAll("section"));
    expect(sections).toHaveLength(4);
    const made = sections[1];
    expect(made.getAttribute("data-osp-src")).toBe("175");
    expect(made.textContent).toBe("ShippedEdit mode");
    expect(made.querySelector("h2")!.getAttribute("data-osp-src")).toBe("198");
    expect(made.querySelector("li")!.getAttribute("data-osp-src")).toBe("238");
    // The template is untouched, and moved along with everything after the insert.
    expect(sections[2].querySelector("h2")!.getAttribute("data-osp-src")).toBe("330");
    expect(made.className).toBe("slide active");
    expect(made.hasAttribute("hidden")).toBe(false);
    expect(sections[0].hasAttribute("hidden")).toBe(true);
    expect(made.id).toBe("");
    expect(shadow().querySelector(".ed-assets")!.hasAttribute("hidden")).toBe(true);
  });

  it("names and groups slides by the deck's own layout label, with shape for the unlabelled", () => {
    document.body.innerHTML = [
      '<main data-osp-src="50" class="deck">',
      '<section data-osp-src="100" class="slide active" data-layout="title"><h1 data-osp-src="130">Hi</h1></section>',
      '<section data-osp-src="200" class="slide" hidden data-layout="title"><h1 data-osp-src="230">Hey</h1><p data-osp-src="260">Sub</p></section>',
      '<section data-osp-src="300" class="slide" hidden data-template="two-column"><h2 data-osp-src="330">A</h2><p data-osp-src="360">B</p></section>',
      '<section data-osp-src="400" class="slide" hidden><h2 data-osp-src="430">C</h2><ul data-osp-src="460"><li data-osp-src="470">D</li></ul></section>',
      "</main>",
    ].join("");
    openInsert();
    // Two Title slides of different shapes are one layout; the label wins over the shape.
    expect(slideRows()).toEqual(["Title", "Two column", "Heading + List"]);
    expect(row("slide-layout:title").querySelector("small")!.textContent).toBe("\u00d72");
  });

  it("offers the layouts of the page's slide library first, and does not count it as a slide", () => {
    libraryDeck();
    openInsert();
    expect(slideRows()).toEqual(["Title", "Quote", "Heading"]);
    // The library's Title stands for the layout; the deck has one slide of it.
    expect(row("slide-layout:title").querySelector("small")!.textContent).toBe("library \u00b7 \u00d71");
    expect(row("slide-layout:quote").querySelector("small")!.textContent).toBe("library");
    // Its layouts are not taken apart into text styles and components.
    expect(shadow().querySelector('.ed-as-item[data-key="blockquote"]')).toBeNull();
  });

  it("adds a slide from the library after the one on screen, labelled as its layout", async () => {
    libraryDeck();
    openInsert();
    focusRow("slide-layout:quote");
    answers.push({
      status: 200,
      body: {
        id: "e1",
        hash: "h1",
        edits: [{ start: 175, end: 175, length: 90 }],
        created: 175,
        relocated: [[430, 230], [460, 260]],
        slide: { cls: "slide quote", layout: ["data-layout", "Quote"], heading: "", headingCls: "", headingAt: -1 },
      },
    });
    click(stageButton("Add after"));
    await settle();

    expect(calls[0].body).toMatchObject({ op: "slide", at: 100, like: 400 });
    const made = document.querySelector('main > section[data-osp-src="175"]')!;
    expect(made).not.toBeNull();
    expect(made.previousElementSibling!.getAttribute("data-osp-src")).toBe("100");
    expect(made.className).toBe("slide quote active");
    expect(made.getAttribute("data-layout")).toBe("Quote");
    expect(made.hasAttribute("hidden")).toBe(false);
    expect(made.querySelector("blockquote")!.getAttribute("data-osp-src")).toBe("230");
    // The library keeps its template.
    expect(document.querySelector('[data-slide-library] [data-layout="Quote"] blockquote')).not.toBeNull();
  });

  it("replaces the slide on screen with a layout, keeping every word, and Undo puts it back", async () => {
    libraryDeck();
    openInsert();
    focusRow("slide-layout:quote");
    expect(stageButton("Replace").textContent).toBe("Replace slide 1");
    // The server put the heading in the quote's place and the subtitle in the
    // paragraph's; the new contents start right after the start tag.
    answers.push({
      status: 200,
      body: {
        id: "e1",
        hash: "h1",
        edits: [{ start: 109, end: 109, length: 6 }, { start: 155, end: 190, length: 44 }],
        replaced: {
          inner: "<blockquote>Hi</blockquote><p>Sub</p><p>Extra</p>",
          stamps: [161, 188, 198],
          addClasses: ["quote"],
          removeClasses: [],
          layout: ["data-layout", "Quote"],
          placed: 2,
          added: 1,
        },
      },
    });
    const slide = document.querySelector('main > section[data-osp-src="100"]')!;
    click(stageButton("Replace"));
    await settle();

    expect(calls[0].body).toMatchObject({ op: "replace-slide", at: 100, like: 400 });
    // The same slide, still on screen, with the new layout's parts and its words.
    expect(document.querySelector('main > section[data-osp-src="100"]')).toBe(slide);
    expect(slide.className).toBe("slide active quote");
    expect(slide.getAttribute("data-layout")).toBe("Quote");
    expect(slide.querySelector("blockquote")!.textContent).toBe("Hi");
    expect(Array.from(slide.querySelectorAll("[data-osp-src]")).map((n) => n.getAttribute("data-osp-src"))).toEqual(["161", "188", "198"]);
    // The deck's other slides moved along.
    expect(document.querySelector("h2")!.getAttribute("data-osp-src")).toBe("245");
    expect(shadow().querySelector(".ed-assets")!.hasAttribute("hidden")).toBe(true);
    expect(status()).toContain("Gave slide 1 the Quote layout");
    expect(status()).toContain("1 part with no place in it is at the end of the slide");

    answers.push({ status: 200, body: { hash: "h0", edits: [{ start: 109, end: 115, length: 0 }, { start: 161, end: 205, length: 35 }] } });
    key("Escape");
    key("z", { metaKey: true });
    await settle();
    expect(slide.className).toBe("slide active");
    expect(slide.getAttribute("data-layout")).toBe("Title");
    expect(slide.querySelector("h1")!.getAttribute("data-osp-src")).toBe("130");
    expect(slide.querySelector("p")!.textContent).toBe("Sub");
    expect(document.querySelector("h2")!.getAttribute("data-osp-src")).toBe("230");
  });

  describe("on a generated deck", () => {
    /* The fixture's deck, every element stamped as the preview would. */
    function generated(html: string): void {
      const parsed = new DOMParser().parseFromString(html, "text/html");
      document.head.innerHTML = meta() + parsed.head.querySelector("style")!.outerHTML;
      document.body.innerHTML = parsed.querySelector("main")!.outerHTML;
      document.body.querySelectorAll("*").forEach((n, i) => n.setAttribute("data-osp-src", String(1000 + i * 10)));
    }
    function keys(): string[] {
      return Array.from(shadow().querySelectorAll(".ed-as-item")).map((n) => n.getAttribute("data-key")!);
    }
    function heads(): string[] {
      return Array.from(shadow().querySelectorAll(".ed-as-group-name")).map((n) => n.textContent!);
    }
    function search(words: string): void {
      const box = shadow().querySelector<HTMLInputElement>(".ed-as-search")!;
      box.value = words;
      box.dispatchEvent(new Event("input"));
    }

    it("reads the whole of a page of 13,000 elements, the shelf's components and the last slide's", () => {
      generated(largeDeck());
      expect(document.body.getElementsByTagName("*").length).toBeGreaterThan(13000);
      openInsert();
      // A long page starts folded: the headings and their counts, one group open.
      const open = Array.from(shadow().querySelectorAll(".ed-as-group")).filter((h) => h.getAttribute("aria-expanded") === "true");
      expect(open).toHaveLength(1);
      const slideCount = Array.from(shadow().querySelectorAll('.ed-as-group[data-fold^="insert:slides"] small'))
        .reduce((sum, n) => sum + Number(n.textContent), 0);
      // Every library layout once, the shelf never.
      expect(slideCount).toBe(80);
      // Searching shows every match, folded or not: the shelf's, first in
      // the page, and a card only the last slide has.
      for (const key of ["div.stat-tile", "div.info-card", "span.status-badge", "div.risk-card"]) {
        search(key);
        expect(keys()).toContain(key);
      }
      search("slide");
      expect(keys().filter((k) => k.startsWith("slide-"))).toHaveLength(80);
      // Nothing named by its shape.
      expect(slideRows().some((n) => /Block|Text/.test(n))).toBe(false);
    }, 30000);

    it("groups the library's layouts by data-tpl-group, with each one's density", () => {
      generated(tinyDeck());
      openInsert();
      expect(heads().slice(0, 5)).toEqual(["Slides · Story", "Slides · Strategy", "Slides · Results", "Slides · Operations", "Slides · Strategy and leadership"]);
      expect(row("slide-layout:decision memo").querySelector(".ed-as-density")!.textContent).toBe("dense");
      expect(row("slide-layout:kpi dashboard").closest("[data-group]")!.getAttribute("data-group")).toBe("insert:slides:Story");
      // Search reads the group's name and the layout's.
      search("leadership");
      expect(slideRows()).toEqual(["Section break", "Team", "Scorecard", "Pricing"]);
      search("decision");
      expect(slideRows()).toEqual(["Decision memo"]);
    });

    it("takes a group and a shelf by their other names", () => {
      generated(
        tinyDeck()
          .replace(/data-tpl-group=/g, "data-chapter=")
          .replace(/data-density=/g, "data-tpl-density=")
          .replace("data-shelf", "data-component-shelf"),
      );
      openInsert();
      expect(heads()[0]).toBe("Slides · Story");
      expect(row("slide-layout:decision memo").querySelector(".ed-as-density")!.textContent).toBe("dense");
      focusRow("div.stat-tile");
      expect(shadow().querySelector(".ed-as-info")!.textContent).toContain("Component shelf");
    });

    it("keeps the flat Slides list when no layout has a group", () => {
      generated(tinyDeck().replace(/ data-tpl-group="[^"]*"/g, ""));
      openInsert();
      expect(heads()[0]).toBe("Slides");
      expect(heads().filter((h) => h.startsWith("Slides"))).toHaveLength(1);
    });

    it("measures a hidden component shown off screen, and leaves the page as it was", async () => {
      generated(tinyDeck());
      // A layout engine's answer: a box only for what is not inside display:none.
      const shown = (n: Element): boolean => {
        for (let a: Element | null = n; a; a = a.parentElement) if (getComputedStyle(a).display === "none") return false;
        return true;
      };
      const seen: string[] = [];
      vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function (this: Element) {
        return (shown(this) ? [{}] : []) as unknown as DOMRectList;
      });
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
        const w = shown(this) && this.classList.contains("stat-tile") ? 160 : 0;
        if (this.classList.contains("stat-tile")) seen.push(this.closest("[data-shelf]") ? "shelf:" + w : "slide:" + w);
        return { x: 0, y: 0, top: 0, left: 0, right: w, bottom: w / 2, width: w, height: w / 2, toJSON() {} } as DOMRect;
      });
      const shelf = document.querySelector("[data-shelf]")!;
      const before = shelf.getAttribute("style");
      openInsert();
      // Row previews are drawn once the list is up.
      await settle();
      await settle();
      vi.restoreAllMocks();
      // The shelf's tile was measured while shown, at its own size.
      expect(seen).toContain("shelf:160");
      const tile = shadow().querySelector('.ed-as-item[data-key="div.stat-tile"] .ed-as-pv > *')!;
      expect(tile.getAttribute("data-w")).toBe("160");
      expect((tile as HTMLElement).style.zoom).not.toBe("");
      // And put back exactly as it was.
      expect(shelf.getAttribute("style")).toBe(before);
      expect(document.querySelector("[data-slide-library]")!.getAttribute("style")).toBe("display:none");
    });

    it("opens a short page's groups, and keeps a fold the user chose on a long one", () => {
      generated(tinyDeck());
      openInsert();
      expect(Array.from(shadow().querySelectorAll(".ed-as-group")).every((h) => h.getAttribute("aria-expanded") === "true")).toBe(true);
    });

    it("says where the one shown is from, the slides it is on, and its words, and turns the deck to one", () => {
      generated(tinyDeck());
      openInsert();
      focusRow("div.stat-tile");
      const info = shadow().querySelector(".ed-as-info")!;
      expect(info.textContent).toContain("Component shelf");
      expect(info.textContent).toContain("On slide");
      // The shelf's tile stands for the rest: its words.
      expect(info.textContent).toContain("\u201c81%\u201d");
      const chips = Array.from(info.querySelectorAll<HTMLElement>(".ed-as-chip"));
      expect(chips.map((c) => c.textContent)).toEqual(["1"]);
      focusRow("div.info-card");
      const two = Array.from(shadow().querySelectorAll<HTMLElement>(".ed-as-info .ed-as-chip")).find((c) => c.textContent === "2")!;
      click(two);
      const slides = Array.from(document.querySelectorAll("main > section"));
      expect(slides[1].classList.contains("is-current")).toBe(true);
      expect(slides[0].classList.contains("is-current")).toBe(false);
      // A library layout says which chapter it is from.
      focusRow("slide-layout:decision memo");
      expect(shadow().querySelector(".ed-as-info")!.textContent).toContain("Slide library · Strategy · dense");
    });

    it("puts white words on a dark stage when what they sit on is light, and lets the ground be chosen", () => {
      document.head.innerHTML = meta() + "<style>.ghost { color: #fff; } </style>";
      document.body.innerHTML = '<div data-osp-src="10"><span data-osp-src="20" class="ghost badge">White</span><span data-osp-src="30" class="ghost badge">Again</span></div>';
      openInsert();
      focusRow("span.ghost.badge");
      const canvas = () => shadow().querySelector<HTMLElement>(".ed-as-canvas")!;
      expect(canvas().style.background).toBe("rgb(28, 29, 33)");
      const tone = () => shadow().querySelector<HTMLElement>(".ed-as-tone")!;
      expect(tone().textContent).toBe("Auto");
      click(tone());
      expect(tone().textContent).toBe("Light");
      expect(canvas().style.background).toBe("rgb(255, 255, 255)");
      click(tone());
      expect(canvas().style.background).toBe("rgb(28, 29, 33)");
    });
  });

  it("is a click, not a drag", () => {
    deck();
    openInsert();
    focusRow("slide-Heading + List");
    expect(row("slide-Heading + List").getAttribute("title")).not.toContain("drag");
    expect(shadow().querySelector(".ed-as-canvas")!.classList.contains("ed-as-grab")).toBe(false);
  });
});
