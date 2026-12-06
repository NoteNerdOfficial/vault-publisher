import { describe, expect, it } from "vitest";
import { dropRootOnlyFiles, pagesAddress } from "./siteFolder";

describe("dropRootOnlyFiles", () => {
  it("takes out CNAME and .nojekyll at the top, and nothing else", () => {
    const files = [
      { path: "index.html" },
      { path: "CNAME" },
      { path: ".nojekyll" },
      { path: "notes/CNAME" },
    ];
    expect(dropRootOnlyFiles(files)).toEqual(["CNAME", ".nojekyll"]);
    expect(files.map((f) => f.path)).toEqual(["index.html", "notes/CNAME"]);
  });
});

describe("pagesAddress", () => {
  const base = { apiBase: "https://api.github.com", owner: "Acme", repo: "handbook" };

  it("puts a project site under its repository", () => {
    expect(pagesAddress({ ...base, folder: "" })).toBe("https://acme.github.io/handbook/");
    expect(pagesAddress({ ...base, folder: "notes" })).toBe(
      "https://acme.github.io/handbook/notes/",
    );
  });

  it("serves the user site at the root of its host", () => {
    expect(pagesAddress({ ...base, repo: "acme.github.io", folder: "notes" })).toBe(
      "https://acme.github.io/notes/",
    );
  });

  it("uses the custom domain when there is one", () => {
    expect(pagesAddress({ ...base, domain: "docs.example.com", folder: "notes" })).toBe(
      "https://docs.example.com/notes/",
    );
  });

  it("does not guess an Enterprise address", () => {
    expect(
      pagesAddress({ ...base, apiBase: "https://github.example.com/api/v3", folder: "" }),
    ).toBeNull();
  });
});
