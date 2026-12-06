import { App, Modal, Setting } from "obsidian";

/**
 * Asking before a publish replaces files in a folder it does not own yet.
 *
 * The usual case is a move: a prototype the main site used to publish at
 * `checkout/` is now an extra publish aimed at the same folder, so the
 * address people already have keeps working. The files in the way are the
 * main site's old copy. That is a fine thing to replace and a bad thing to
 * replace without saying so, because it deletes files from a live site.
 *
 * Resolves true only for an explicit yes. Closing the dialog any other way
 * -- Escape, clicking outside -- is a no.
 */
export function confirmTakeover(app: App, area: string, files: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    new TakeoverModal(app, area, files, resolve).open();
  });
}

class TakeoverModal extends Modal {
  private answered = false;

  constructor(
    app: App,
    private readonly area: string,
    private readonly files: string[],
    private readonly resolve: (yes: boolean) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.titleEl.setText(`Replace what is in ${this.area}/?`);
    contentEl.createEl("p", {
      text:
        `${this.area}/ on the site already holds ${this.files.length} file(s) that ` +
        "were not published to it from here. Most often they are the main " +
        "site's old copy of what this publishes now. Replacing them deletes " +
        "them from the site; nothing in your vault is touched.",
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
