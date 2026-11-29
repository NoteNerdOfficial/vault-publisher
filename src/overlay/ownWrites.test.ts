import { describe, expect, it } from "vitest";
import { OwnWrites } from "./ownWrites";

const reads = (text: string | null) => async () => text;

describe("OwnWrites", () => {
  it("knows a file Edit mode wrote, while it still holds that text", async () => {
    const own = new OwnWrites();
    own.note("Site/deck.html", "<h1>New title</h1>");
    expect(await own.isOwn("Site/deck.html", reads("<h1>New title</h1>"))).toBe(true);
    // Asked again, for a change event that came twice: still the same text.
    expect(await own.isOwn("Site/deck.html", reads("<h1>New title</h1>"))).toBe(true);
  });

  it("doesn't claim a file it never wrote, and doesn't read it", async () => {
    const own = new OwnWrites();
    let read = false;
    expect(
      await own.isOwn("Site/other.html", async () => {
        read = true;
        return "x";
      }),
    ).toBe(false);
    expect(read).toBe(false);
  });

  it("lets go of a file that changed after it wrote it", async () => {
    const own = new OwnWrites();
    own.note("Site/deck.html", "edit-mode text");
    expect(await own.isOwn("Site/deck.html", reads("an agent's text"))).toBe(false);
    // Even if the file later holds Edit mode's text again, that came from elsewhere.
    expect(await own.isOwn("Site/deck.html", reads("edit-mode text"))).toBe(false);
  });

  it("goes by the last write", async () => {
    const own = new OwnWrites();
    own.note("Site/deck.html", "first");
    own.note("Site/deck.html", "second");
    expect(await own.isOwn("Site/deck.html", reads("first"))).toBe(false);
  });

  it("treats a file that's gone as not its own", async () => {
    const own = new OwnWrites();
    own.note("Site/deck.html", "x");
    expect(await own.isOwn("Site/deck.html", reads(null))).toBe(false);
  });
});
