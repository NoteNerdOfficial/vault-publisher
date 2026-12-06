import { describe, expect, it } from "vitest";
import {
  commandIdFor,
  ownerOf,
  parseExtraPublishes,
  planExtraFiles,
  problemsWith,
  urlFromMainSite,
  type ExtraPublish,
} from "./extraPublish";

const row = (name: string, folder: string, at: string): ExtraPublish => ({ name, folder, at });

describe("parseExtraPublishes", () => {
  it("reads rows and tidies their paths", () => {
    expect(
      parseExtraPublishes([{ name: " Checkout ", folder: "/proto/dist/", at: " checkout " }]),
    ).toEqual([row("Checkout", "proto/dist", "checkout")]);
  });

  it("reads anything else as nothing", () => {
    expect(parseExtraPublishes(undefined)).toEqual([]);
    expect(parseExtraPublishes("x")).toEqual([]);
    expect(parseExtraPublishes([null, 3])).toEqual([]);
  });
});

describe("commandIdFor", () => {
  it("is a slug of the name", () => {
    expect(commandIdFor(row("Checkout v2!", "f", "a"))).toBe("publish-extra-checkout-v2");
    expect(commandIdFor(row("", "f", "a"))).toBe("publish-extra-unnamed");
  });
});

describe("problemsWith", () => {
  it("accepts a complete row beside a root main site", () => {
    const r = row("Checkout", "proto/dist", "checkout");
    expect(problemsWith(r, [r], "")).toEqual([]);
  });

  it("asks for a name and a folder", () => {
    const r = row("", "", "x");
    expect(problemsWith(r, [r], "")).toHaveLength(2);
  });

  it("refuses the main site's own folder, root or not", () => {
    const atRoot = row("A", "f", "");
    expect(problemsWith(atRoot, [atRoot], "")[0]).toContain("root already");
    const atNotes = row("A", "f", "/notes/");
    expect(problemsWith(atNotes, [atNotes], "notes")[0]).toContain("notes/ already");
  });

  it("allows the root while the main site is in a folder", () => {
    const r = row("A", "f", "");
    expect(problemsWith(r, [r], "notes")).toEqual([]);
  });

  it("allows nesting inside another publish's folder", () => {
    const a = row("A", "f", "proto");
    const b = row("B", "g", "proto/v2");
    expect(problemsWith(b, [a, b], "")).toEqual([]);
  });

  it("refuses two rows at one site folder, or with one name", () => {
    const a = row("Same", "f", "x");
    const b = row("same", "g", "/x/");
    expect(problemsWith(b, [a, b], "")).toHaveLength(2);
  });

  it("refuses two rows sending the same or nested vault folders", () => {
    const a = row("A", "proto/dist", "a");
    const same = row("B", "Proto/Dist", "b");
    const inner = row("C", "proto/dist/sub", "c");
    expect(problemsWith(same, [a, same], "")[0]).toContain("overlaps");
    expect(problemsWith(inner, [a, inner], "")[0]).toContain("overlaps");
    const apart = row("D", "proto/other", "d");
    expect(problemsWith(apart, [a, apart], "")).toEqual([]);
  });

  it("refuses a site folder that climbs out", () => {
    const r = row("A", "f", "../x");
    expect(problemsWith(r, [r], "")[0]).toContain("not a folder path");
  });
});

describe("planExtraFiles", () => {
  const vault = [
    { path: "proto/dist/index.html", size: 10 },
    { path: "proto/dist/assets/site.css", size: 10 },
    { path: "proto/dist/assets/index-abc.js", size: 10 },
    { path: "proto/dist/notes.md", size: 10 },
    { path: "proto/dist/.env", size: 10 },
    { path: "proto/dist/private/key.txt", size: 10 },
    { path: "proto/dist/.vault-publisher-manifest.json", size: 10 },
    { path: "elsewhere/index.html", size: 10 },
  ];

  const plan = planExtraFiles(vault, row("P", "proto/dist", "proto"), {
    excluded: ["proto/dist/private"],
  });

  it("sends the folder from its top, pages and files alike", () => {
    expect(plan.pages).toEqual(["proto/dist/index.html"]);
    expect(plan.carry.map((f) => f.url).sort()).toEqual(["assets/index-abc.js", "assets/site.css"]);
  });

  it("does not hold the main build's own paths against it", () => {
    expect(plan.carry.some((f) => f.url === "assets/site.css")).toBe(true);
  });

  it("keeps the whole-folder refusals, and its own manifest's name", () => {
    const skipped = plan.skipped.map((s) => s.path).sort();
    expect(skipped).toEqual([
      "proto/dist/.env",
      "proto/dist/.vault-publisher-manifest.json",
      "proto/dist/notes.md",
      "proto/dist/private/key.txt",
    ]);
  });

  it("says whether the folder has a front page", () => {
    expect(plan.tallies[0]).toMatchObject({ count: 3, hasIndex: true });
  });
});

describe("ownerOf", () => {
  const rows = [row("A", "proto/dist", "a"), row("B", "Other", "b")];

  it("finds the row whose folder holds the path, whatever the case", () => {
    expect(ownerOf("proto/dist/index.html", rows)?.name).toBe("A");
    expect(ownerOf("other/x.png", rows)?.name).toBe("B");
  });

  it("does not match a sibling that only shares a prefix", () => {
    expect(ownerOf("proto/dist2/index.html", rows)).toBeNull();
    expect(ownerOf("proto/index.html", rows)).toBeNull();
  });
});

describe("urlFromMainSite", () => {
  const r = row("A", "proto/dist", "checkout");

  it("goes straight down from a main site at the root", () => {
    expect(urlFromMainSite(r, "proto/dist/index.html", "")).toBe("checkout/index.html");
  });

  it("goes up out of the main site's folder first", () => {
    expect(urlFromMainSite(r, "proto/dist/a/b.html", "docs/notes")).toBe(
      "../../checkout/a/b.html",
    );
  });

  it("reaches an extra publish at the root", () => {
    expect(urlFromMainSite(row("A", "proto/dist", ""), "proto/dist/index.html", "notes")).toBe(
      "../index.html",
    );
  });
});
