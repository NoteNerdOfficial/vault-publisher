import { describe, expect, it } from "vitest";
import { MAIN_PUBLISH, manifestOwner, parseManifest } from "./incremental";

describe("manifestOwner", () => {
  it("reads the publish a manifest names", () => {
    expect(manifestOwner(JSON.stringify({ version: 1, files: {}, publish: "publish-extra-x" }))).toBe(
      "publish-extra-x",
    );
  });

  it("gives a manifest from before publishes were named to the main site", () => {
    expect(manifestOwner(JSON.stringify({ version: 1, files: {} }))).toBe(MAIN_PUBLISH);
  });

  it("knows nothing of a missing or damaged manifest", () => {
    expect(manifestOwner(null)).toBeUndefined();
    expect(manifestOwner("{not json")).toBeUndefined();
    expect(manifestOwner(JSON.stringify({ version: 2, files: {} }))).toBeUndefined();
  });
});

describe("parseManifest", () => {
  it("keeps the publish's name", () => {
    expect(parseManifest(JSON.stringify({ version: 1, files: { a: "h" }, publish: "main" }))).toEqual({
      version: 1,
      files: { a: "h" },
      publish: "main",
    });
  });
});
