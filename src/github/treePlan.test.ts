import { describe, expect, it } from "vitest";
import { findClaims, normalizeArea, planArea } from "./treePlan";

const M = ".vault-publisher-manifest.json";

describe("normalizeArea", () => {
  it("reads blank and a slash as the root", () => {
    expect(normalizeArea(undefined)).toBe("");
    expect(normalizeArea("")).toBe("");
    expect(normalizeArea(" / ")).toBe("");
  });

  it("strips the slashes around a folder", () => {
    expect(normalizeArea("/checkout/")).toBe("checkout");
    expect(normalizeArea("a/b")).toBe("a/b");
  });

  it("refuses a path that climbs out or doubles a slash", () => {
    expect(() => normalizeArea("../x")).toThrow();
    expect(() => normalizeArea("a/./b")).toThrow();
    expect(() => normalizeArea("a//b")).toThrow();
  });
});

describe("findClaims", () => {
  it("does not count the area's own manifest as a claim", () => {
    expect(findClaims([M, "index.html"], "")).toEqual([]);
    expect(findClaims([`co/${M}`], "co")).toEqual([]);
  });

  it("finds another publish's folder inside the area", () => {
    expect(findClaims([M, `co/${M}`, `deep/er/${M}`], "")).toEqual(["co", "deep/er"]);
  });

  it("keeps only the outermost of nested claims", () => {
    expect(findClaims([`co/${M}`, `co/v2/${M}`], "")).toEqual(["co"]);
  });

  it("ignores claims outside the area, including the root's", () => {
    expect(findClaims([M, `other/${M}`], "co")).toEqual([]);
  });

  it("does not mistake a file that only ends like a manifest", () => {
    expect(findClaims([`co/x${M}`], "")).toEqual([]);
  });
});

describe("planArea", () => {
  it("claims by the file being there, whatever it holds", () => {
    // A damaged manifest is still a manifest: its owner's next publish
    // re-uploads, and nobody else's publish deletes the folder.
    const plan = planArea(["index.html", `co/${M}`, "co/a.js"], "", ["index.html"]);
    expect(plan.deletions).toEqual([]);
    expect(plan.claims).toEqual(["co"]);
  });

  it("keeps a nested claim inside a folder publish", () => {
    const plan = planArea(
      ["co/a.js", "co/old.js", `co/v2/${M}`, "co/v2/b.js"],
      "co",
      ["co/a.js"],
    );
    expect(plan.deletions).toEqual(["co/old.js"]);
    expect(plan.claims).toEqual(["co/v2"]);
  });

  it("reports what it would write into a claimed folder", () => {
    const plan = planArea([`co/${M}`, "co/a.js"], "", ["co/a.js", "co/new.js", "x.html"]);
    expect(plan.intrusions).toEqual(["co/a.js", "co/new.js"]);
  });

  it("does not treat a sibling folder with a shared prefix as inside", () => {
    const plan = planArea(["co/a.js", "cool/b.js"], "co", []);
    expect(plan.deletions).toEqual(["co/a.js"]);
  });
});
