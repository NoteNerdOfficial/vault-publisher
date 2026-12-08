import { describe, expect, it } from "vitest";
import {
  isOwnManifest,
  nestedSites,
  ownerIdFor,
  parseExtraPublishes,
  problemsWith,
  shortHash,
  siteLinks,
  sitesToPublish,
  urlBetweenSites,
  type ExtraPublish,
} from "./extraPublish";

const row = (folder: string, at: string): ExtraPublish => ({ folder, at });
const MAIN = { folder: "notes", siteFolder: "" };

describe("parseExtraPublishes", () => {
  it("reads rows, tidies their paths, and drops 0.4.0's name", () => {
    expect(
      parseExtraPublishes([{ name: "Checkout", folder: "/proto/dist/", at: " checkout " }]),
    ).toEqual([row("proto/dist", "checkout")]);
  });

  it("reads anything else as nothing", () => {
    expect(parseExtraPublishes(undefined)).toEqual([]);
    expect(parseExtraPublishes("x")).toEqual([]);
    expect(parseExtraPublishes([null, 3])).toEqual([]);
  });
});

describe("ownerIdFor", () => {
  it("is the same for one folder whatever its case or slashes", () => {
    expect(ownerIdFor(row("Design/Deck/", "a"))).toBe(ownerIdFor(row("design/deck", "b")));
  });

  it("does not put the vault folder's name on the branch", () => {
    const id = ownerIdFor(row("private/clients/acme", "x"));
    expect(id).not.toContain("acme");
    expect(id).toMatch(/^folder:[0-9a-f]{16}$/);
  });

  it("tells folders apart", () => {
    expect(shortHash("a/b")).not.toBe(shortHash("a/c"));
  });
});

describe("isOwnManifest", () => {
  const deck = row("design/deck", "deck");

  it("knows its own id", () => {
    expect(isOwnManifest(ownerIdFor(deck), deck, "deck")).toBe(true);
  });

  it("takes a 0.4.0 manifest in its own folder as its own", () => {
    expect(isOwnManifest("publish-extra-deck", deck, "deck")).toBe(true);
    expect(isOwnManifest("publish-extra-deck", deck, "other")).toBe(false);
  });

  it("does not take the main site's, or another folder's", () => {
    expect(isOwnManifest("main", deck, "deck")).toBe(false);
    expect(isOwnManifest(ownerIdFor(row("x", "deck")), deck, "deck")).toBe(false);
    expect(isOwnManifest(undefined, deck, "deck")).toBe(false);
  });
});

describe("problemsWith", () => {
  it("accepts a complete row", () => {
    const r = row("design/deck", "deck");
    expect(problemsWith(r, [r], MAIN)).toEqual([]);
  });

  it("asks for a folder", () => {
    const r = row("", "x");
    expect(problemsWith(r, [r], MAIN)[0]).toContain("Choose a vault folder");
  });

  it("refuses the main site's own site path, root or not", () => {
    const atRoot = row("f", "");
    expect(problemsWith(atRoot, [atRoot], MAIN)[0]).toContain("root already");
    const atNotes = row("f", "/site/");
    expect(problemsWith(atNotes, [atNotes], { folder: "notes", siteFolder: "site" })[0]).toContain(
      "site/ already",
    );
  });

  it("allows the root while the main site is in a folder", () => {
    const r = row("f", "");
    expect(problemsWith(r, [r], { folder: "notes", siteFolder: "site" })).toEqual([]);
  });

  it("refuses the main site's own vault folder", () => {
    const r = row("Notes/", "x");
    expect(problemsWith(r, [r], MAIN)[0]).toContain("main site's folder");
  });

  it("allows a folder inside the main one, and folders inside each other", () => {
    const inner = row("notes/deck", "deck");
    const innermost = row("notes/deck/v2", "v2");
    expect(problemsWith(inner, [inner, innermost], MAIN)).toEqual([]);
    expect(problemsWith(innermost, [inner, innermost], MAIN)).toEqual([]);
  });

  it("refuses one folder twice, and two folders at one site path", () => {
    const a = row("proto", "a");
    const twice = row("Proto", "b");
    expect(problemsWith(twice, [a, twice], MAIN)[0]).toContain("added twice");
    const b = row("other", "/a/");
    expect(problemsWith(b, [a, b], MAIN)[0]).toContain("goes to a/ too");
  });

  it("refuses a site path that climbs out", () => {
    const r = row("f", "../x");
    expect(problemsWith(r, [r], MAIN)[0]).toContain("not a folder path");
  });
});

describe("sitesToPublish", () => {
  const rows = [row("design/deck", "deck"), row("", "broken")];

  it("is the main site alone for the whole vault, whatever rows are saved", () => {
    const sites = sitesToPublish({ scope: "", siteFolder: "", rows, mainOwner: "main" });
    expect(sites).toEqual([{ folder: "", at: "", owner: "main", main: true }]);
  });

  it("adds each row that can be published to a one-folder scope", () => {
    const sites = sitesToPublish({ scope: "design", siteFolder: "", rows, mainOwner: "main" });
    expect(sites.map((s) => [s.folder, s.at, s.main])).toEqual([
      ["design", "", true],
      ["design/deck", "deck", false],
    ]);
    expect(sites[1].owner).toBe(ownerIdFor(rows[0]));
  });
});

describe("nestedSites", () => {
  const main = { folder: "design" };
  const deck = { folder: "design/deck" };
  const v2 = { folder: "design/deck/v2" };
  const apart = { folder: "elsewhere" };
  const all = [main, deck, v2, apart];

  it("is every other site inside this one", () => {
    expect(nestedSites(main, all)).toEqual([deck, v2]);
    expect(nestedSites(deck, all)).toEqual([v2]);
  });

  it("never the site holding this one, so a nested site keeps its notes", () => {
    expect(nestedSites(v2, all)).toEqual([]);
    expect(nestedSites(apart, all)).toEqual([]);
  });
});

describe("urlBetweenSites", () => {
  it("goes straight down from a site at the root", () => {
    expect(urlBetweenSites("", "deck", "index.html")).toBe("deck/index.html");
  });

  it("goes up out of the linking site's folder first", () => {
    expect(urlBetweenSites("docs/notes", "deck", "a/b.html")).toBe("../../deck/a/b.html");
  });

  it("reaches a site at the root", () => {
    expect(urlBetweenSites("deck", "", "index.html")).toBe("../index.html");
  });
});

describe("siteLinks", () => {
  const main = { at: "", main: true };
  const deck = { at: "work/deck", main: false };
  const notes = { at: "notes", main: false };
  const all = [main, deck, notes];
  const placed = (site: { at: string }) => site.at;

  it("lists nothing for a publish of one site", () => {
    expect(siteLinks(main, [main], placed, "Garden")).toEqual([]);
  });

  it("lists every site, main first, from the main site", () => {
    expect(siteLinks(main, all, placed, "Garden")).toEqual([
      { label: "Garden", url: "index.html", current: true },
      { label: "deck", url: "work/deck/index.html", current: false },
      { label: "notes", url: "notes/index.html", current: false },
    ]);
  });

  it("goes up out of an added folder to reach the others", () => {
    expect(siteLinks(deck, all, placed, "Garden")).toEqual([
      { label: "Garden", url: "../../index.html", current: false },
      { label: "deck", url: "index.html", current: true },
      { label: "notes", url: "../../notes/index.html", current: false },
    ]);
  });

  it("follows where each site is placed, as a preview moves the main one", () => {
    const moved = { at: "site", main: true };
    const preview = (site: { at: string; main: boolean }) => (site.main ? "" : site.at);
    expect(siteLinks(notes, [moved, notes], preview, "")[0]).toEqual({
      label: "Main site",
      url: "../index.html",
      current: false,
    });
  });
});
