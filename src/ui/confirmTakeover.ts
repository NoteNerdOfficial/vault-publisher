import { App, Modal, Setting } from "obsidian";

/**
 * Asking before a publish replaces files in a folder it does not own yet.
 *
 * The usual case is a move: a prototype the main site used to publish at
 * `checkout/` is now an added folder published at the same path, so the
 * address people already have keeps working. The files in the way are the
 * main site's old copy. That is a fine thing to replace and a bad thing to
 * replace without saying so, because it deletes files from a live site.
 *
 * Resolves true only for an explicit yes. Closing the dialog any other way
 * -- Escape, clicking outside -- is a no.
 */
export function confirmTakeover(
  app: App,
  area: string,
  files: string[],
  /** Who published them, when their manifest says: "the main site", `"Checkout"`. */
  by?: string,
): Promise<boolean> {
  return new Promise((resolve) => {
    new TakeoverModal(app, area, files, by, resolve).open();
  });
}

/**
 * Asking before the copy a publish left at its old site folder is deleted.
 *
 * Kept by default: it is a live address, and someone may have it. The
 * question is the only way it ever goes, because a folder with a manifest is
 * left alone by every publish.
 */
export function confirmRemoveOldCopy(app: App, folder: string): Promise<boolean> {
  return new Promise((resolve) => {
    new RemoveOldCopyModal(app, folder, resolve).open();
  });
}

const where = (folder: string) => (folder ? `${folder}/` : "the root of the site");

class TakeoverModal extends Modal {
  private answered = false;

  constructor(
    app: App,
    private readonly area: string,
    private readonly files: string[],
    private readonly by: string | undefined,
    private readonly resolve: (yes: boolean) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.titleEl.setText(`Replace what is in ${where(this.area)}?`);
    const holds = `${where(this.area)} already holds ${this.files.length} file(s)`;
    contentEl.createEl("p", {
      text:
        (this.by
          ? `${holds} that ${this.by} published there. Replacing them takes the ` +
            `folder over: ${this.by} will no longer be at this address. `
          : `${holds} that were not published to it from here. Most often they ` +
            "are the main site's old copy of what this publishes now. ") +
        "Replacing them deletes them from the site; nothing in your vault is touched.",
    });
    const list = contentEl.createEl("ul");
    for (const path of this.files.slice(0, 8)) list.createEl("li", { text: path });
    if (this.files.length > 8) {
      list.createEl("li", { text: `and ${this.files.length - 8} more` });
    }

    new Setting(contentEl)
      .addButton((button) =>
        button.setButtonText("Cancel").onClick(() => this.answer(false)),
      )
      .addButton((button) =>
        button
          .setButtonText("Replace them")
          .setWarning()
          .onClick(() => this.answer(true)),
      );
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.answered) this.resolve(false);
  }

  private answer(yes: boolean): void {
    this.answered = true;
    this.resolve(yes);
    this.close();
  }
}

class RemoveOldCopyModal extends Modal {
  private answered = false;

  constructor(
    app: App,
    private readonly folder: string,
    private readonly resolve: (yes: boolean) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.titleEl.setText(`Remove the old copy at ${where(this.folder)}?`);
    contentEl.createEl("p", {
      text:
        `This publish used to go to ${where(this.folder)}, and its last copy is ` +
        "still there. No publish will touch it again. Remove it from the site, " +
        "or keep it so the old address goes on working; nothing in your vault " +
        "is touched either way.",
    });
    new Setting(contentEl)
      .addButton((button) => button.setButtonText("Keep it").onClick(() => this.answer(false)))
      .addButton((button) =>
        button
          .setButtonText("Remove it")
          .setWarning()
          .onClick(() => this.answer(true)),
      );
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.answered) this.resolve(false);
  }

  private answer(yes: boolean): void {
    this.answered = true;
    this.resolve(yes);
    this.close();
  }
}
