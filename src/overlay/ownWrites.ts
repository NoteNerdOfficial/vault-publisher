/**
 * What Edit mode last wrote to each vault file, so Terminus can be told a
 * page already shows its own edit.
 *
 * Terminus reloads a page when a file behind it changes, which is how an
 * agent's edits show up. Edit mode writes the file too, but its page has
 * already changed itself in place (see `remap` in the edit script), so a
 * reload only throws away where the user was: the slide of a deck, the
 * scroll of a long page. Terminus asks first (its `shouldReload`), and the
 * answer comes from here.
 *
 * Matched by content, not by time: the file is what Edit mode wrote, or it
 * isn't. However the change events arrive, early, late or merged, a page is
 * never left showing text it doesn't have, and an agent's write in between
 * (a different hash) still reloads it.
 */

import { hashText } from "./edit";

export class OwnWrites {
  private written = new Map<string, string>();

  /** Called with what Edit mode is about to write to a vault file. */
  note(vaultPath: string, text: string): void {
    this.written.set(vaultPath, hashText(text));
  }

  /**
   * Whether the file is still what Edit mode last wrote to it. A file that
   * has changed since is forgotten: what it holds now came from elsewhere.
   */
  async isOwn(vaultPath: string, read: () => Promise<string | null>): Promise<boolean> {
    const expected = this.written.get(vaultPath);
    if (expected === undefined) return false;
    const text = await read();
    if (text !== null && hashText(text) === expected) return true;
    this.written.delete(vaultPath);
    return false;
  }
}
