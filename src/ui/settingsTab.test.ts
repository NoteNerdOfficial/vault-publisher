// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { installObsidianDom } from "../../test/obsidian-stub";
import { RELATED_PLUGINS, SettingsHost, VaultPublisherSettingsTab } from "./settingsTab";
import type { App } from "obsidian";

/**
 * The settings panel is the only screen this plugin has, and the part of it
 * worth testing is not how a row looks but what the panel decides: which
 * sections exist and in what order, which of the three actions is live, and
 * what a dead one says instead.
 *
 * That last one is the reason this file exists. `previewBlocked` and
 * `publishBlocked` restate the preconditions `main.ts` checks before it runs
 * either command. Two copies of the same rule drift, and when they do the
 * panel offers a button that fails or refuses one that would have worked --
 * neither of which anything else here would notice.
 *
 * Obsidian's `Setting` and its `HTMLElement` extensions live inside the app,
 * so the stub next door stands in for both. It is close enough to read a
 * rendered panel back: one `.setting-item` per row, `.setting-item-heading`
 * on the section headings.
 */

beforeAll(() => {
  installObsidianDom();
});

/** A host whose settings are complete, which any test can then break. */
function host(over: {
  site?: Partial<SettingsHost["settings"]["site"]>;
  github?: Partial<SettingsHost["settings"]["github"]>;
  overlay?: Partial<SettingsHost["settings"]["commentOverlay"]>;
  sourceLink?: Partial<SettingsHost["settings"]["sourceLink"]>;
  tokenState?: SettingsHost["tokenState"];
  serving?: boolean;
} = {}): SettingsHost & { app: App } {
  return {
    progress: null,
    legacyFolder: null,
    removeLegacyFolder: async () => true,
    tokenState: over.tokenState ?? "ready",
    setToken: () => {},
    relayTokenState: "none",
    setRelayToken: () => {},
    settings: {
      autoRun: "none",
      site: {
        siteName: "Handbook",
        folder: "",
        requireFrontmatterFlag: null,
        ...over.site,
      },
      commentOverlay: {
        enabled: false,
        reviewer: "",
        reviewFolder: "_vault-publisher/review",
        ...over.overlay,
      },
      sourceLink: { enabled: false, url: "", ...over.sourceLink },
      relay: {
        provider: "off" as never,
        sync: false,
        labels: "",
        github: { owner: "", repo: "" },
        jira: {
          site: "",
          browseUrl: "",
          project: "",
          issueType: "",
          auth: "cloud",
          email: "",
          username: "",
        },
        asana: { project: "", workspace: "" },
        token: "",
      },
      github: {
        apiBase: "https://api.github.com",
        owner: "acme",
        repo: "handbook",
        branch: "gh-pages",
        token: "github_pat_example",
        private: false,
        ...over.github,
      },
    },
    saveSettings: async () => {},
    verifyToken: async () => "acme",
    publish: async () => {},
    buildToPreview: async () => {},
    importReview: async () => {},
    relayOpenComments: async () => {},
    syncWithTracker: async () => {},
    openPreview: async () => {},
    terminusAvailable: () => false,
    openPreviewInTerminus: async () => false,
    reviewServerAddress: over.serving
      ? { url: "http://127.0.0.1:7331/?t=abc", port: 7331 }
      : null,
    stopReviewServer: async () => {},
  } as unknown as SettingsHost & { app: App };
}

/**
 * Enough of an app for the one question the panel asks of the vault: which
 * note the front page resolves to. An empty vault answers it honestly.
 */
function app(files: string[] = []): App {
  return {
    vault: {
      getMarkdownFiles: () => [],
      // The same list, as files: the whole-folder row counts what a path
      // holds, and a stub without this would make that row throw rather
      // than report.
      getFiles: () => files.map((path) => ({ path })),
      // The custom stylesheet is looked for through the adapter, so that one
      // kept in a hidden folder is found as readily as one beside the notes.
      adapter: { exists: async (path: string) => files.includes(path) },
    },
    metadataCache: { getFileCache: () => null },
  } as unknown as App;
}

function render(
  over: Parameters<typeof host>[0] = {},
  files: string[] = [],
): HTMLElement {
  const tab = new VaultPublisherSettingsTab(app(files), host(over));
  tab.display();
  return tab.containerEl;
}

/** Lets a row that asks the vault a question finish asking it. */
function settle(): Promise<void> {
  return new Promise((done) => setTimeout(done, 0));
}

/**
 * The section headings, in the order they are drawn. Only the ones that
 * open and close a section: a section may have headings of its own inside.
 */
function sections(root: HTMLElement): string[] {
  return Array.from(root.querySelectorAll("summary .setting-item-heading")).map(
    (node) => node.querySelector(".setting-item-name")?.textContent ?? "",
  );
}

/** One row by its name, whatever section it is in. */
function row(root: HTMLElement, name: string): HTMLElement | null {
  return (
    Array.from(root.querySelectorAll(".setting-item")).find(
      (node) => node.querySelector(".setting-item-name")?.textContent === name,
    ) as HTMLElement | undefined
  ) ?? null;
}

function desc(root: HTMLElement, name: string): string {
  return row(root, name)?.querySelector(".setting-item-description")?.textContent ?? "";
}

function button(root: HTMLElement, name: string): HTMLButtonElement | null {
  return row(root, name)?.querySelector("button") ?? null;
}

describe("how the panel is ordered", () => {
  // The actions are what a returning reader came for, and the setup under
  // them is in the order that reaches something real fastest: a preview
  // needs no GitHub, so GitHub is the step before publishing and nothing
  // earlier.
  it("leads with the actions, then setup, then the optional parts", () => {
    expect(sections(render())).toEqual([
      "Preview and publish",
      "What to publish",
      "Angular, React and other built apps",
      "Appearance",
      "GitHub",
      "Password",
      "On startup",
      "Support",
      "Related plugins",
    ]);
    // Review appears below GitHub once there is an overlay to configure.
    expect(sections(render({ overlay: { enabled: true } }))).toEqual([
      "Preview and publish",
      "What to publish",
      "Angular, React and other built apps",
      "Appearance",
      "GitHub",
      "Password",
      "Comments and editing",
      "Issue tracker (preview builds only)",
      "On startup",
      "Support",
      "Related plugins",
    ]);
  });

  // Not reordered by state: a panel that rearranges itself costs a returning
  // reader more than it saves a new one, and the state can go backwards.
  it("keeps every section in the same place before setup is finished", () => {
    const fresh = sections(render({ site: { siteName: "", folder: null }, github: { token: "", owner: "", repo: "" } }));
    expect(fresh).toEqual([
      "Get started",
      "What to publish",
      "Angular, React and other built apps",
      "Appearance",
      "GitHub",
      // Always shown, like every other section: the panel does not
      // rearrange itself as setup progresses.
      "Password",
      "On startup",
      "Support",
      "Related plugins",
    ]);
  });

  it("names the top section for what it is doing", () => {
    expect(sections(render())[0]).toBe("Preview and publish");
    expect(sections(render({ site: { siteName: "" } }))[0]).toBe("Get started");
  });

  // Issue tracker used to be drawn from inside the review section, which put
  // a dozen Jira fields in the middle of it.
  it("shows the issue tracker after review, and only with review on", () => {
    expect(sections(render())).not.toContain("Issue tracker (preview builds only)");
    const on = sections(render({ overlay: { enabled: true } }));
    expect(on.indexOf("Issue tracker (preview builds only)")).toBe(
      on.indexOf("Comments and editing") + 1,
    );
  });
});

/**
 * The overlay switch is an argument to the build, not a feature of its own:
 * `buildToPreview` reads it on the way past and hands the build a review
 * layer or nothing. These are the three things that has to mean.
 */
describe("the review overlay, as a build option", () => {
  /** Every row in the panel, by name, in the order it is drawn. */
  function rows(root: HTMLElement): string[] {
    return Array.from(root.querySelectorAll(".setting-item")).map(
      (node) => node.querySelector(".setting-item-name")?.textContent ?? "",
    );
  }

  it("sits with the build button, not in a section of its own", () => {
    const names = rows(render());
    expect(names.indexOf("Include comment and edit tools")).toBe(
      names.indexOf("Build a preview") + 1,
    );
    // And is no longer anywhere near the review settings.
    expect(names).not.toContain("Add a review overlay to previews");
  });

  // A button whose row describes a build it is not about to make is the
  // thing that put the switch three sections away in the first place.
  it("changes what the build row says it will build", () => {
    expect(desc(render(), "Build a preview")).toBe(
      "Renders the site into a folder in this vault. Nothing is sent to GitHub.",
    );
    expect(desc(render({ overlay: { enabled: true } }), "Build a preview")).toContain(
      "with comment and edit tools on it",
    );
  });

  // Turning it on is what brings the review settings into existence; off,
  // there is no section standing empty behind one switch.
  it("is the only trace of reviewing until it is on", () => {
    const off = render();
    expect(row(off, "Review folder")).toBeNull();
    expect(row(off, "Import review comments")).toBeNull();

    const on = render({ overlay: { enabled: true } });
    expect(row(on, "Review folder")).not.toBeNull();
    expect(row(on, "Import review comments")).not.toBeNull();
  });
});

/**
 * Comments and editing: comments in the preview, where the plugin is behind the
 * page, and the published site, where how a reader's comment reaches you is
 * one choice rather than two settings that each looked like the answer.
 */
describe("the Comments and editing section", () => {
  function names(root: HTMLElement): string[] {
    const section = Array.from(root.querySelectorAll("details.osp-section")).find(
      (node) => node.querySelector("summary .setting-item-name")?.textContent === "Comments and editing",
    );
    const body = section?.querySelector(".osp-section-body");
    return Array.from(body?.querySelectorAll(".setting-item-name") ?? []).map(
      (node) => node.textContent ?? "",
    );
  }

  function options(root: HTMLElement): string[] {
    const select = row(root, "How readers' comments reach you")?.querySelector("select");
    return Array.from(select?.options ?? []).map((option) => option.value);
  }

  it("splits the preview from the published site", () => {
    const list = names(render({ overlay: { enabled: true, onPublish: true } }));
    const preview = list.indexOf("Comments in your preview");
    const published = list.indexOf("Comments on the published site");
    expect(preview).toBe(0);
    expect(published).toBeGreaterThan(list.indexOf("Import review comments"));
    expect(list.indexOf("Your name")).toBeLessThan(published);
    expect(list.indexOf("Review folder")).toBeLessThan(published);
    expect(list.indexOf("Let readers write comments")).toBeGreaterThan(published);
  });

  // Editing changes the page's file rather than reviewing it, so it has a
  // heading of its own between the two comment halves.
  it("gives Edit mode its own heading, before the published site", () => {
    const list = names(render({ overlay: { enabled: true } }));
    const edit = list.indexOf("Edit mode");
    expect(edit).toBeGreaterThan(list.indexOf("Import review comments"));
    expect(list.indexOf("Open code in")).toBe(edit + 1);
    expect(edit).toBeLessThan(list.indexOf("Comments on the published site"));
  });

  it("says the name stays out of the published site", () => {
    expect(desc(render({ overlay: { enabled: true } }), "Your name")).toContain(
      "Never written into the published site",
    );
  });

  it("asks nothing about the published site until the overlay goes there", () => {
    const root = render({ overlay: { enabled: true } });
    expect(row(root, "Include in the published site")).not.toBeNull();
    expect(row(root, "How readers' comments reach you")).toBeNull();
  });

  it("shows the export address only for the file route", () => {
    const root = render({ overlay: { enabled: true, onPublish: true } });
    expect(options(root)).toEqual(["file", "issues"]);
    expect(row(root, "Address shown when a reader exports")).not.toBeNull();
    expect(row(root, "Sign-in service (optional)")).toBeNull();
  });

  it("shows the sign-in service, and no address, for GitHub issues", () => {
    const root = render({
      overlay: { enabled: true, onPublish: true, shareThroughIssues: true },
    });
    expect(row(root, "How readers' comments reach you")?.querySelector("select")?.value).toBe(
      "issues",
    );
    expect(row(root, "Address shown when a reader exports")).toBeNull();
    expect(row(root, "Sign-in service (optional)")).not.toBeNull();
  });

  it("does not offer GitHub issues that cannot work, and says why", () => {
    const root = render({
      overlay: { enabled: true, onPublish: true, shareThroughIssues: true },
      github: { owner: "", repo: "" },
    });
    expect(options(root)).toEqual(["file"]);
    expect(root.textContent).toContain("Posting comments as GitHub issues is not available");
  });

  it("offers the sign-in service that unlocks a private repository", () => {
    const root = render({
      overlay: { enabled: true, onPublish: true },
      github: { private: true },
    });
    expect(options(root)).toEqual(["file"]);
    expect(row(root, "Sign-in service (optional)")).not.toBeNull();

    const unlocked = render({
      overlay: { enabled: true, onPublish: true, signinUrl: "https://signin.example.test" },
      github: { private: true },
    });
    expect(options(unlocked)).toEqual(["file", "issues"]);
  });
});

/**
 * The link out to the source repository.
 *
 * Two settings for what reads as one feature, because the address is a guess
 * the user has to be able to correct: the repository a site is pushed to is
 * often not the one its source is in.
 */
/**
 * The folders left out of whatever the scope took in. The second half of the
 * Scope sentence, and the first setting that lets a vault be published whole
 * without publishing all of it.
 */
describe("excluded folders", () => {
  function field(root: HTMLElement): HTMLTextAreaElement | null {
    return row(root, "Exclude folders")?.querySelector("textarea") ?? null;
  }

  it("is offered at every scope, not only for a vault published whole", () => {
    expect(field(render({ site: { folder: "" } }))).not.toBeNull();
    expect(field(render({ site: { folder: "notes" } }))).not.toBeNull();
  });

  it("shows the stored list one path per line", () => {
    const panel = render({ site: { folder: "", excludeFolders: ["Journal", "People"] } });
    expect(field(panel)?.value).toBe("Journal\nPeople");
  });

  // A list of paths is written one per line, and a folder is allowed a
  // comma in its name -- so what is typed is split on lines and tidied.
  it("stores what was typed as a clean list", async () => {
    const target = host({ site: { folder: "" } });
    const tab = new VaultPublisherSettingsTab(app(), target);
    tab.display();

    const input = field(tab.containerEl);
    if (!input) throw new Error("no field");
    input.value = " Journal/ \n\n/People\n";
    input.dispatchEvent(new Event("input"));

    expect(target.settings.site.excludeFolders).toEqual(["Journal", "People"]);
  });

  // "Publish notes, except notes." The build's honest answer is an empty
  // site, and this is the only place where saying so is free.
  it("warns when an entry takes out the whole scope", () => {
    const panel = render({ site: { folder: "notes", excludeFolders: ["notes"] } });
    expect(panel.querySelector(".osp-settings-warning")?.textContent).toContain(
      "contains everything you are publishing",
    );
  });

  it("says nothing about a subtraction inside the scope", () => {
    const panel = render({
      site: { folder: "notes", excludeFolders: ["notes/private"] },
    });
    // Named, rather than "no warnings at all": the panel warns about other
    // things, and a test that forbade all of them would fail for reasons
    // that have nothing to do with this row.
    expect(panel.textContent).not.toContain("contains everything you are publishing");
  });

  // The honest half of the feature: this is a list of what to leave out, so
  // a folder added tomorrow is published unless somebody remembers.
  it("says which of the two settings fails safe", () => {
    expect(desc(render(), "Exclude folders")).toContain("fails safe");
  });
});

/**
 * Folders published entire, for a built application whose chunks nothing
 * references. The counterpart to the exclude list: one says what comes out
 * of the scope, this says what goes in regardless of being asked for -- and
 * a destination says where it lands once it is in.
 */
describe("folders published whole", () => {
  /** The rows, which are one per folder rather than lines in a field. */
  function rows(root: HTMLElement): HTMLElement[] {
    return Array.from(root.querySelectorAll(".osp-whole-folder"));
  }

  function fields(row: HTMLElement): HTMLInputElement[] {
    return Array.from(row.querySelectorAll("input"));
  }

  function type(input: HTMLInputElement, value: string): void {
    input.value = value;
    input.dispatchEvent(new Event("input"));
  }

  it("offers the row whether or not as-is HTML is switched on", () => {
    expect(row(render({ site: { folder: "", publishHtmlFiles: false } }), "Publish folders whole"))
      .not.toBeNull();
    expect(row(render({ site: { folder: "", publishHtmlFiles: true } }), "Publish folders whole"))
      .not.toBeNull();
  });

  it("shows nothing but the heading until a folder is added", () => {
    const panel = render({ site: { folder: "" } });
    expect(rows(panel)).toHaveLength(0);
    expect(button(panel, "Publish folders whole")?.textContent).toBe("Add a folder");
  });

  it("adds an empty row when asked, and keeps it", async () => {
    const target = host({ site: { folder: "" } });
    const tab = new VaultPublisherSettingsTab(app(), target);
    tab.display();

    button(tab.containerEl, "Publish folders whole")?.click();
    await settle();

    expect(target.settings.site.publishWholeFolders).toEqual([{ folder: "" }]);
  });

  it("gives each folder a row of its own", () => {
    const panel = render({
      site: {
        folder: "",
        publishWholeFolders: [{ folder: "app/dist", at: "app" }, { folder: "docs/site" }],
      },
    });
    expect(rows(panel)).toHaveLength(2);
    expect(fields(rows(panel)[0]).map((input) => input.value)).toEqual(["app/dist", "app"]);
    expect(fields(rows(panel)[1]).map((input) => input.value)).toEqual(["docs/site", ""]);
  });

  it("stores the folder typed into a row", async () => {
    const target = host({ site: { folder: "", publishWholeFolders: [{ folder: "" }] } });
    const tab = new VaultPublisherSettingsTab(app(), target);
    tab.display();

    type(fields(rows(tab.containerEl)[0])[0], " app/dist/ ");
    await settle();

    expect(target.settings.site.publishWholeFolders).toEqual([{ folder: "app/dist" }]);
  });

  it("stores a destination, and drops it again when the field is cleared", async () => {
    const target = host({ site: { folder: "", publishWholeFolders: [{ folder: "app/dist" }] } });
    const tab = new VaultPublisherSettingsTab(app(), target);
    tab.display();

    const where = fields(rows(tab.containerEl)[0])[1];
    type(where, "app");
    await settle();
    expect(target.settings.site.publishWholeFolders).toEqual([
      { folder: "app/dist", at: "app" },
    ]);

    type(where, "");
    await settle();
    expect(target.settings.site.publishWholeFolders).toEqual([{ folder: "app/dist" }]);
  });

  /**
   * A row has two fields and nothing redraws between them.
   *
   * Building the new list from the one the panel was drawn with meant the
   * second edit wrote the first one back as it used to be -- type a path,
   * type a destination, and the path was gone. Found by typing into both
   * fields of a real row in Obsidian, which is the only reason this test
   * exists: every test here had set one field at a time.
   */
  it("keeps the folder when the destination is typed next", async () => {
    const target = host({ site: { folder: "", publishWholeFolders: [{ folder: "" }] } });
    const tab = new VaultPublisherSettingsTab(app(), target);
    tab.display();

    const [folder, where] = fields(rows(tab.containerEl)[0]);
    type(folder, "react-relative");
    await settle();
    type(where, "app");
    await settle();

    expect(target.settings.site.publishWholeFolders).toEqual([
      { folder: "react-relative", at: "app" },
    ]);
  });

  it("keeps a half-typed row when another folder is added", async () => {
    const target = host({ site: { folder: "", publishWholeFolders: [{ folder: "" }] } });
    const tab = new VaultPublisherSettingsTab(app(), target);
    tab.display();

    type(fields(rows(tab.containerEl)[0])[0], "app/dist");
    await settle();
    button(tab.containerEl, "Publish folders whole")?.click();
    await settle();

    expect(target.settings.site.publishWholeFolders).toEqual([
      { folder: "app/dist" },
      { folder: "" },
    ]);
  });

  /**
   * The difference the field has to carry: blank leaves a folder at its
   * vault path, and `/` takes over the front page.
   */
  it("stores the root as a destination of its own", async () => {
    const target = host({ site: { folder: "", publishWholeFolders: [{ folder: "app/dist" }] } });
    const tab = new VaultPublisherSettingsTab(app(), target);
    tab.display();

    type(fields(rows(tab.containerEl)[0])[1], "/");
    await settle();

    expect(target.settings.site.publishWholeFolders).toEqual([{ folder: "app/dist", at: "" }]);
  });

  it("removes a row when asked", async () => {
    const target = host({
      site: { folder: "", publishWholeFolders: [{ folder: "a/dist" }, { folder: "b/dist" }] },
    });
    const tab = new VaultPublisherSettingsTab(app(), target);
    tab.display();

    // The last of the row's buttons: listed/unlisted comes before it.
    const buttons = rows(tab.containerEl)[0].querySelectorAll("button");
    buttons[buttons.length - 1]?.click();
    await settle();

    expect(target.settings.site.publishWholeFolders).toEqual([{ folder: "b/dist" }]);
  });

  it("unlists a folder and lists it again", async () => {
    const target = host({
      site: { folder: "", publishWholeFolders: [{ folder: "a/dist" }] },
    });
    const tab = new VaultPublisherSettingsTab(app(), target);
    tab.display();

    rows(tab.containerEl)[0].querySelector("button")?.click();
    await settle();
    expect(target.settings.site.publishWholeFolders).toEqual([
      { folder: "a/dist", unlisted: true },
    ]);

    rows(tab.containerEl)[0].querySelector("button")?.click();
    await settle();
    expect(target.settings.site.publishWholeFolders).toEqual([{ folder: "a/dist" }]);
  });

  it("says what each folder holds and where it lands", () => {
    const panel = render(
      { site: { folder: "", publishWholeFolders: [{ folder: "app/dist", at: "app" }] } },
      ["app/dist/index.html", "app/dist/assets/a.js", "notes/Plan.md"],
    );
    expect(rows(panel)[0].querySelector(".setting-item-description")?.textContent).toBe(
      "2 files -> /app/",
    );
  });

  it("names the front page rather than printing an empty address", () => {
    const panel = render(
      { site: { folder: "", publishWholeFolders: [{ folder: "app/dist", at: "" }] } },
      ["app/dist/index.html"],
    );
    expect(rows(panel)[0].querySelector(".setting-item-description")?.textContent).toContain(
      "the front page",
    );
  });

  /**
   * The failure this row exists to make visible: a path that matched
   * nothing looks exactly like a folder that is empty, and in both cases
   * the application does not go out.
   */
  it("warns about an entry that matches nothing in the vault", () => {
    const panel = render(
      { site: { folder: "", publishWholeFolders: [{ folder: "app/disp" }] } },
      ["app/dist/index.html"],
    );
    expect(panel.textContent).toContain("check the path");
    expect(panel.textContent).toContain("matched no files");
  });

  it("warns when two folders are sent to the same place", () => {
    const panel = render(
      {
        site: {
          folder: "",
          publishWholeFolders: [
            { folder: "a/dist", at: "app" },
            { folder: "b/dist", at: "app" },
          ],
        },
      },
      ["a/dist/index.html", "b/dist/index.html"],
    );
    expect(panel.textContent).toContain("Two folders cannot be the same place");
  });

  /** The one case where this setting moves something that was already there. */
  it("says what publishing at the root does to the homepage", () => {
    const panel = render(
      { site: { folder: "", publishWholeFolders: [{ folder: "app/dist", at: "" }] } },
      ["app/dist/index.html"],
    );
    expect(panel.textContent).toContain("becomes the site's homepage");
  });

  it("says nothing at all when no folder is named", () => {
    const panel = render({ site: { folder: "" } });
    expect(panel.textContent).not.toContain("matched no files");
    expect(panel.textContent).not.toContain("becomes the site's homepage");
  });

  // The two things people get wrong: pointing it at a project root, and
  // expecting it to override the privacy settings.
  it("says what to point it at, and what it still leaves out", () => {
    const description = desc(render(), "Publish folders whole");
    expect(description).toContain("not at a project root");
    expect(description).toContain("node_modules");
  });
});

describe("the source repository link", () => {
  /** The panel's notes and warnings, which is where the answer is printed. */
  function notes(root: HTMLElement): string {
    return Array.from(root.querySelectorAll(".osp-settings-note"))
      .map((node) => node.textContent ?? "")
      .join("\n");
  }

  it("is one row until it is switched on", () => {
    const off = render();
    expect(row(off, "Link to the source repository")).not.toBeNull();
    expect(row(off, "Repository address")).toBeNull();

    expect(row(render({ sourceLink: { enabled: true } }), "Repository address")).not.toBeNull();
  });

  // The common case: a vault published to the repository its source is in,
  // where the address is already known and should not have to be typed.
  it("says it will use the repository the site publishes to", () => {
    expect(notes(render({ sourceLink: { enabled: true } }))).toContain(
      "https://github.com/acme/handbook, the repository you publish to",
    );
  });

  it("says where a typed address leads instead", () => {
    const panel = render({
      sourceLink: { enabled: true, url: "https://gitlab.com/team/vault" },
    });
    expect(notes(panel)).toContain("https://gitlab.com/team/vault");
    expect(notes(panel)).not.toContain("the repository you publish to");
  });

  /*
   * The value is written into an href on every page of the site, so this is
   * the row where a scheme a browser would *run* has to be refused -- and
   * refused out loud, since the build's answer is to leave the button out
   * and say nothing.
   */
  it("warns about an address no browser should follow", () => {
    const panel = render({
      sourceLink: { enabled: true, url: "javascript:alert(1)" },
    });
    expect(panel.querySelector(".osp-settings-warning")).not.toBeNull();
    expect(notes(panel)).toContain("http");
  });

  it("warns about a full address that is not one", () => {
    expect(notes(render({ sourceLink: { enabled: true, url: "github.com/a/b" } }))).toContain(
      "https://",
    );
  });

  // Switched on with nothing to point at. No address means no button, so the
  // panel is the only place that can say why.
  it("says no button will be built when there is no address at all", () => {
    const panel = render({
      sourceLink: { enabled: true },
      github: { owner: "", repo: "" },
    });
    expect(notes(panel)).toContain("no button is built");
  });
});

describe("the checklist", () => {
  it("is gone once nothing is missing", () => {
    expect(render().querySelector("ol")).toBeNull();
  });

  it("asks for a name and a scope before it asks for a token", () => {
    const root = render({ site: { siteName: "", folder: null }, github: { token: "", owner: "", repo: "" } });
    expect(Array.from(root.querySelectorAll("ol li")).map((node) => node.textContent)).toEqual([
      "Give the site a name",
      "Choose what to publish",
      "Add a GitHub token",
      "Name the repository to publish to",
    ]);
  });

  // A finished step stays on the list struck through, so the list says how
  // far along you are and not only how much is left. The strike itself is a
  // rule in styles.css now; what the panel decides is which items carry the
  // class, and that is what this asserts.
  it("keeps the steps already done, marked", () => {
    const root = render({ github: { token: "", owner: "", repo: "" } });
    const items = Array.from(root.querySelectorAll("ol li")) as HTMLElement[];
    expect(items[0].textContent).toBe("Give the site a name — done");
    expect(items[0].classList.contains("osp-done")).toBe(true);
    expect(items[2].textContent).toBe("Add a GitHub token");
    expect(items[2].classList.contains("osp-done")).toBe(false);
  });
});

/**
 * A text field cannot redraw the panel, so whatever reads what it holds has
 * to be brought up to date in place. The folder field did not, and Build
 * preview stayed refused after a folder was typed until the panel reopened.
 */
describe("fields that change what other rows say", () => {
  function type(root: HTMLElement, name: string, value: string): void {
    const input = row(root, name)?.querySelector("input, textarea") as
      | HTMLInputElement
      | HTMLTextAreaElement
      | null;
    if (!input) throw new Error(`no field for ${name}`);
    input.value = value;
    input.dispatchEvent(new Event("input"));
  }

  async function panel(over: Parameters<typeof host>[0]) {
    const target = host(over);
    const tab = new VaultPublisherSettingsTab(app(), target);
    tab.display();
    return { root: tab.containerEl, tab };
  }

  it("ticks the scope off and allows a preview as soon as a folder is typed", async () => {
    // No token, so the checklist is still on screen once the scope is done.
    const { root, tab } = await panel({ site: { folder: null }, github: { token: "" } });
    // The dropdown's own redraw, as picking "One folder" does.
    (tab as unknown as { folderMode: boolean }).folderMode = true;
    tab.display();
    expect(button(root, "Build a preview")?.disabled).toBe(true);

    type(root, "Folder", "notes");
    await settle();

    const items = Array.from(root.querySelectorAll("ol li")) as HTMLElement[];
    const scope = items.find((item) => item.textContent?.startsWith("Choose what to publish"));
    expect(scope?.classList.contains("osp-done")).toBe(true);
    expect(button(root, "Build a preview")?.disabled).toBe(false);
  });

  it("says HTML files publish nothing once a flag is typed", async () => {
    const { root } = await panel({});
    expect(desc(root, "Publish HTML files as-is")).not.toContain("publishes nothing");
    type(root, "Require a frontmatter flag", "publish");
    await settle();
    expect(desc(root, "Publish HTML files as-is")).toContain("publishes nothing");
  });

  /** The two fields of a whole-folder row: the path, then where it lands. */
  function wholeFolderFields(root: HTMLElement, index: number): HTMLInputElement[] {
    const rows = root.querySelectorAll(".osp-whole-folder");
    return Array.from(rows[index]?.querySelectorAll("input") ?? []) as HTMLInputElement[];
  }

  function typeInto(input: HTMLInputElement | undefined, value: string): void {
    if (!input) throw new Error("no field");
    input.value = value;
    input.dispatchEvent(new Event("input"));
  }

  async function wholeFolders(entries: Array<{ folder: string; at?: string }>, files: string[]) {
    const target = host({ site: { folder: "", publishWholeFolders: entries } });
    const tab = new VaultPublisherSettingsTab(app(files), target);
    tab.display();
    return tab.containerEl;
  }

  it("warns about a whole folder that matches nothing as the path is typed, and stops", async () => {
    const root = await wholeFolders([{ folder: "app/dist" }], ["app/dist/index.html"]);
    expect(root.textContent).not.toContain("matched no files");

    typeInto(wholeFolderFields(root, 0)[0], "app/disp");
    await settle();
    expect(root.textContent).toContain("matched no files");

    typeInto(wholeFolderFields(root, 0)[0], "app/dist");
    await settle();
    expect(root.textContent).not.toContain("matched no files");
  });

  it("warns as soon as two folders are sent to the same place", async () => {
    const root = await wholeFolders(
      [{ folder: "a/dist", at: "app" }, { folder: "b/dist" }],
      ["a/dist/index.html", "b/dist/index.html"],
    );
    expect(root.textContent).not.toContain("Two folders cannot be the same place");

    typeInto(wholeFolderFields(root, 1)[1], "app");
    await settle();
    expect(root.textContent).toContain("Two folders cannot be the same place");
  });

  it("says what publishing at the root does as soon as / is typed", async () => {
    const root = await wholeFolders([{ folder: "app/dist" }], ["app/dist/index.html"]);
    expect(root.textContent).not.toContain("becomes the site's homepage");

    typeInto(wholeFolderFields(root, 0)[1], "/");
    await settle();
    expect(root.textContent).toContain("becomes the site's homepage");
  });

  it("warns as soon as an exclude takes out the whole scope, and stops when it does not", async () => {
    const { root } = await panel({ site: { folder: "notes" } });
    type(root, "Exclude folders", "notes");
    await settle();
    expect(root.textContent).toContain("contains everything you are publishing");
    type(root, "Exclude folders", "notes/private");
    await settle();
    expect(root.textContent).not.toContain("contains everything you are publishing");
  });
});

describe("what each action is allowed to do", () => {
  // The whole reason the panel no longer leads with a live Publish button.
  it("offers a preview with no GitHub at all, and says so", () => {
    const root = render({ github: { token: "", owner: "", repo: "" } });

    expect(button(root, "Build a preview")?.disabled).toBe(false);
    expect(desc(root, "Build a preview")).toContain("Nothing is sent to GitHub");
    expect(button(root, "Publish to GitHub")?.disabled).toBe(true);
    expect(desc(root, "Publish to GitHub")).toBe(
      "Add a GitHub token, below, and this will publish.",
    );
  });

  it("refuses a preview with no scope, and names the fix", () => {
    const root = render({ site: { folder: null } });

    expect(button(root, "Build a preview")?.disabled).toBe(true);
    expect(desc(root, "Build a preview")).toBe(
      "Choose what to publish, below, and this will build.",
    );
  });

  // The same conditions `publish` itself checks, in the same order, so the
  // row and the Notice can never disagree about what is wrong.
  it("names the first thing stopping a publish", () => {
    expect(desc(render({ github: { owner: "" } }), "Publish to GitHub")).toBe(
      "Name the repository to publish to, below, and this will publish.",
    );
    expect(desc(render({ site: { folder: null } }), "Publish to GitHub")).toBe(
      "Choose what to publish, below, and this will publish.",
    );
  });

  // A token that is there but unreadable calls for restarting Obsidian, not
  // for pasting a new one, and must not be reported as a missing token.
  it("reports an unreadable token as itself", () => {
    const root = render({ github: { token: "" }, tokenState: "locked" });

    expect(button(root, "Publish to GitHub")?.disabled).toBe(true);
    expect(desc(root, "Publish to GitHub")).toContain("could not be read");
  });

  it("lets everything run once setup is finished", () => {
    const root = render();

    expect(button(root, "Build a preview")?.disabled).toBe(false);
    expect(button(root, "Publish to GitHub")?.disabled).toBe(false);
    expect(desc(root, "Publish to GitHub")).toContain("commits the result");
  });
});

describe("opening the preview", () => {
  // It never needed the overlay -- it serves the preview folder and opens it
  // -- but it was only drawn when the overlay was on, so anyone who had not
  // turned on commenting could not open their own preview from here.
  it("is offered whether or not the review overlay is on", () => {
    expect(button(render(), "Open the preview")).not.toBeNull();
    expect(button(render({ overlay: { enabled: true } }), "Open the preview")).not.toBeNull();
  });

  // The state belongs to the row, so it is said in the row's own
  // description rather than in a bare line underneath it: a paragraph
  // outside a settings row sits outside the inset every other piece of text
  // in the panel lines up with, and under a card-drawing theme it collides
  // with the card above.
  it("says where it is serving, and offers to stop, only while it is", () => {
    const quiet = render();
    expect(desc(quiet, "Open the preview")).toContain("Nothing outside this machine");
    expect(row(quiet, "Stop serving")).toBeNull();

    const live = render({ serving: true });
    expect(desc(live, "Open the preview")).toContain("Serving on http://127.0.0.1:7331/");
    expect(row(live, "Stop serving")).not.toBeNull();
  });

  // The token the server hands out on the first request is not a thing to
  // print back at the reader.
  it("keeps the server's token out of what it prints", () => {
    expect(render({ serving: true }).textContent).not.toContain("t=abc");
  });
});

/**
 * The panel is drawn with Obsidian's own `Setting` rows and some prose
 * between them, and the prose is the part that can be got wrong: it is
 * hand-styled, and what it has to sit against is the theme's business.
 *
 * Default Obsidian separates rows with a rule. Plenty of themes draw each
 * row as a card instead. A negative top margin closes the gap under a rule
 * and drives the paragraph into the bottom edge of a card, so there is no
 * value that works for both -- only zero or more does.
 */
describe("the spacing between rows", () => {
  /** Everything in the panel carrying a hand-written style. */
  function styled(root: HTMLElement): HTMLElement[] {
    return Array.from(root.querySelectorAll("[style]")) as HTMLElement[];
  }

  it("never pulls a block up into whatever is above it", () => {
    // Drawn with everything turned on, so every optional block is present.
    const root = render({
      overlay: { enabled: true },
      site: { siteName: "", folder: null },
      github: { token: "", owner: "", repo: "" },
      tokenState: "locked",
      serving: true,
    });

    const pulled = styled(root)
      .map((node) => node.style.marginTop)
      .filter((value) => value.startsWith("-"));

    expect(pulled).toEqual([]);
  });

  /*
   * The alignment guarantee, and the reason it is structural rather than a
   * number. A div dropped into the container sits at the outer edge of a
   * settings row, while a row insets its own text by whatever padding the
   * theme gives it -- so prose written as a bare div lines up with the
   * row's edge and with none of the words in it. Assembling it out of the
   * elements the theme already styles is what makes the inset the theme's
   * to decide.
   */
  it("builds its prose out of the parts the theme indents", () => {
    const root = render({ overlay: { enabled: true } });
    const notes = Array.from(root.querySelectorAll(".osp-settings-note"));

    expect(notes.length).toBeGreaterThan(0);
    for (const note of notes) {
      expect(note.classList.contains("setting-item")).toBe(true);
      expect(note.querySelector(".setting-item-info > .setting-item-description"))
        .not.toBeNull();
    }

    // And nothing is left putting prose straight into a container. The
    // theme specimen is exempt and says so by name: it is a card of its
    // own, so it lines up with the edges of the rows and not with the text
    // inside them.
    //
    // Every section's body is checked as well as the panel itself, since
    // the rows live one level down now that the sections collapse. A
    // `<details>` is structure rather than prose, so the wrapper is
    // exempt and what it holds is not -- which keeps this checking the
    // thing it was written to check.
    const holders = [root, ...Array.from(root.querySelectorAll(".osp-section-body"))];
    const bare = holders.flatMap((holder) =>
      Array.from(holder.children).filter(
        (node) =>
          !node.classList.contains("setting-item") &&
          !node.classList.contains("osp-section") &&
          !node.classList.contains("osp-theme-specimen") &&
          (node.textContent ?? "").length > 40,
      ),
    );
    expect(bare).toEqual([]);
  });

  // A 2px coloured rule reads as a decorated card of its own; the colour is
  // already saying this one is different.
  it("marks a warning with a hairline, not a bar", () => {
    const root = render({ github: { token: "" }, tokenState: "locked" });
    const warning = root.querySelector(
      ".osp-settings-warning .setting-item-description",
    ) as HTMLElement;

    expect(warning).not.toBeNull();
    expect(warning.classList.contains("osp-warning-note")).toBe(true);
  });

  // The width the test above used to assert, where it lives now. Worth
  // keeping as its own check: the class moving to styles.css is what stopped
  // the panel being able to state its own border, so without this the "not a
  // bar" decision is recorded nowhere that fails.
  it("declares that hairline as 1px in the stylesheet", () => {
    // process.cwd() rather than import.meta.url: Vitest serves transformed
    // modules, so a module-relative URL here is not a file: one.
    const css = readFileSync(join(process.cwd(), "styles.css"), "utf8");
    const rule = /\.osp-warning-note\s*\{([^}]*)\}/.exec(css);
    expect(rule).not.toBeNull();
    expect(rule?.[1]).toContain("border-left: 1px solid var(--text-warning)");
  });

  // An empty progress line and an empty 4px track, drawn under the heading
  // before anything has been built, read as a stray section divider over a
  // band of dead space.
  it("shows nothing of the progress readout until there is progress", () => {
    const fake = host();
    const tab = new VaultPublisherSettingsTab(app(), fake);
    tab.display();

    const bar = tab.containerEl.querySelector(".osp-progress-bar") as HTMLElement;
    expect(bar).not.toBeNull();
    const readout = bar.parentElement?.parentElement as HTMLElement;
    expect(readout.classList.contains("osp-hidden")).toBe(true);

    fake.progress?.("Rendering 3 of 40", 3, 40);
    expect(readout.classList.contains("osp-hidden")).toBe(false);
    expect(readout.textContent).toContain("Rendering 3 of 40");
    expect(bar.style.width).toBe("8%");
  });
});

/**
 * The only section that is not about this plugin. It is last on purpose,
 * and it is a list of links rather than anything that acts: nothing here
 * reaches the network, reads which plugins are installed, or reports that
 * it was shown.
 */
describe("related plugins", () => {
  it("comes last, after even the startup behaviour", () => {
    const order = sections(render());
    expect(order[order.length - 1]).toBe("Related plugins");
  });

  it("offers each one as a link out to its community listing", () => {
    const root = render();
    const rows = Array.from(root.querySelectorAll(".osp-related-plugin"));

    expect(rows.map((node) => node.querySelector(".setting-item-name")?.textContent)).toEqual([
      "Convert to Markdown",
      "Terminus",
      "AI Skills Manager",
      "Browser Bookmark",
      "Working tabs",
      "Unhidden",
    ]);
    for (const node of rows) {
      expect(node.querySelector("button")?.textContent).toBe("View plugin");
    }
  });

  // The mark a plugin carries on its own ribbon, ahead of its name, where a
  // reader looks for what a row is about. The name is already there for
  // anything that cannot see it, so the tile is hidden from assistive tech.
  it("leads each row with an icon tile that is not read aloud", () => {
    const tiles = Array.from(
      render().querySelectorAll(".osp-related-plugin-icon"),
    ) as HTMLElement[];

    expect(tiles.map((node) => node.getAttribute("data-icon"))).toEqual([
      "file-text",
      "square-terminal",
      "shapes",
      "bookmark",
      "layout-panel-left",
      "eye",
    ]);
    for (const tile of tiles) {
      expect(tile.getAttribute("aria-hidden")).toBe("true");
      // First child of the row, before the name.
      expect(tile.parentElement?.firstElementChild).toBe(tile);
    }
  });

  // Every URL is a community listing, so a typo cannot send someone
  // somewhere else entirely.
  it("points only at community.obsidian.md", () => {
    for (const plugin of RELATED_PLUGINS) {
      expect(plugin.url).toMatch(/^https:\/\/community\.obsidian\.md\/plugins\/[a-z0-9-]+$/);
    }
  });
});

describe("redrawing the panel", () => {
  // Every toggle in here calls `display`, which empties the container. That
  // collapses its height, and the scroll position goes with it unless it is
  // taken first and put back.
  /**
   * jsdom lays nothing out: it has no scroll box to collapse, so it never
   * drops the offset and a test against it would pass with the fix taken
   * out. The browser's behaviour is the part that matters, so it is the part
   * standing in here -- emptying the container zeroes its offset, exactly as
   * it does when the content it was scrolled through stops existing.
   */
  function scrollable(root: HTMLElement): { at: () => number; to: (value: number) => void } {
    let at = 0;
    Object.defineProperty(root, "scrollTop", {
      get: () => at,
      set: (value: number) => {
        at = value;
      },
      configurable: true,
    });
    const empty = root.empty.bind(root);
    root.empty = () => {
      empty();
      at = 0;
    };
    return { at: () => at, to: (value) => (at = value) };
  }

  it("keeps the scroll position", () => {
    const tab = new VaultPublisherSettingsTab(app(), host());
    tab.display();
    const box = scrollable(tab.containerEl);
    box.to(900);

    tab.display();

    expect(box.at()).toBe(900);
  });

  // The guard on the guard: with the offset not put back, the redraw leaves
  // the reader at the top, which is the bug this is here about.
  it("would land back at the top without it", () => {
    const tab = new VaultPublisherSettingsTab(app(), host());
    tab.display();
    const box = scrollable(tab.containerEl);
    box.to(900);

    tab.containerEl.empty();

    expect(box.at()).toBe(0);
  });
});

/**
 * The escape hatch from the curated themes.
 *
 * Worth testing for the same reason the excluded-folders warning is: every
 * part of it is a path somebody typed, and a typo in a path whose only job
 * is to be read produces a site that looks exactly as it did before, with
 * nothing on screen to say why.
 */
describe("the custom stylesheet", () => {
  it("is offered without explaining itself at everyone", () => {
    const root = render();
    expect(row(root, "Custom stylesheet")).not.toBeNull();
    // The example belongs to the person who has named a file, not to the
    // person scrolling past on their way to GitHub.
    expect(root.textContent).not.toContain("--osp-link");
  });

  it("shows what to write in the file once one is named", async () => {
    const root = render({ site: { customCssPath: "design/site.css" } }, [
      "design/site.css",
    ]);
    await settle();

    expect(root.textContent).toContain("--osp-link");
    expect(root.textContent).toContain("Found design/site.css");
  });

  // The failure this whole row exists to make visible.
  it("says so when the named file is not in the vault", async () => {
    const root = render({ site: { customCssPath: "design/typo.css" } });
    await settle();

    expect(root.textContent).toContain("No file at design/typo.css");
    expect(root.querySelector(".osp-settings-warning")).not.toBeNull();
  });

  /*
   * The obvious mistake after reading the built stylesheet to find the token
   * names: point at that file. The build refuses it, because appended to
   * itself it would double on every build, and the panel says so first.
   */
  it("refuses a path inside the folders the plugin writes", () => {
    const root = render({ site: { customCssPath: "_site-preview/assets/site.css" } });

    expect(root.textContent).toContain("writes rather than reads");
    expect(root.textContent).not.toContain("--osp-link");
  });

  it("reads a path typed with a leading slash as the vault path it means", async () => {
    const root = render({ site: { customCssPath: "/design/site.css" } }, [
      "design/site.css",
    ]);
    await settle();

    expect(root.textContent).toContain("Found design/site.css");
  });
});

describe("the issue tracker section", () => {
  /*
   * The one fact about filing that the rows themselves cannot show, and the
   * one whose discovery is expensive and backwards: you configure a tracker,
   * publish, and find the Send action missing from the site you configured
   * it for. Twice over -- a published page is never given the tracker's
   * name, and there is no plugin behind a static host to file through.
   */
  it("says that filing needs a served preview, not a published site", () => {
    const root = render({ overlay: { enabled: true } });
    const text = root.textContent ?? "";

    expect(text).toContain("Open preview in browser");
    expect(text).toContain("Published pages carry no Send action");
  });

  it("says it where the tracker is configured, not somewhere else", () => {
    const root = render({ overlay: { enabled: true } });
    const headings = Array.from(root.querySelectorAll(".setting-item"));
    const at = (needle: string) =>
      headings.findIndex((node) => (node.textContent ?? "").includes(needle));

    const heading = at("Issue tracker");
    const note = at("Published pages carry no Send action");
    const firstRow = at("File comments as issues");

    expect(heading).toBeGreaterThan(-1);
    expect(note).toBe(heading + 1);
    expect(firstRow).toBe(note + 1);
  });
});

/**
 * Collapsing, and what stays open.
 *
 * The panel outgrew a single scroll. What decides which sections stay open
 * is `setupSteps`: it names the four things that must be set before
 * anything works -- a site name and a scope, both in "What to publish",
 * and a token and a repository, both in "GitHub". Those two sections plus
 * the actions at the top are the plugin working; the rest are things you
 * configure once and then never look at again.
 */
describe("how the panel collapses", () => {
  function sectionNode(root: HTMLElement, name: string): HTMLDetailsElement | null {
    return (
      (Array.from(root.querySelectorAll("details.osp-section")).find(
        (node) => node.querySelector(".setting-item-name")?.textContent === name,
      ) as HTMLDetailsElement | undefined) ?? null
    );
  }

  const openNames = (root: HTMLElement) =>
    Array.from(root.querySelectorAll("details.osp-section"))
      .filter((node) => node.hasAttribute("open"))
      .map((node) => node.querySelector(".setting-item-name")?.textContent ?? "");

  it("opens the working loop, the two sections setup needs, support and related plugins", () => {
    expect(openNames(render())).toEqual([
      "Preview and publish",
      "What to publish",
      "GitHub",
      "Support",
      "Related plugins",
    ]);
  });

  it("collapses everything that is configured once and forgotten", () => {
    const root = render({ overlay: { enabled: true } });
    for (const name of [
      "Angular, React and other built apps",
      "Appearance",
      "Password",
      "Comments and editing",
      "On startup",
    ]) {
      expect(sectionNode(root, name)?.hasAttribute("open")).toBe(false);
    }
  });

  /*
   * Before setup is done the first section is called something else, and
   * it is the one place a reader has to start -- so it is open under
   * either name.
   */
  it("opens the checklist while setup is unfinished", () => {
    const root = render({
      site: { siteName: "", folder: null },
      github: { token: "", owner: "", repo: "" },
    });
    expect(sectionNode(root, "Get started")?.hasAttribute("open")).toBe(true);
  });

  // Every section is collapsible: a heading outside one would be a row
  // nobody can fold away, and the panel's length is the whole problem.
  it("leaves no heading outside a collapsible section", () => {
    const root = render({ overlay: { enabled: true } });
    for (const heading of Array.from(root.querySelectorAll(".setting-item-heading"))) {
      expect(heading.closest("details.osp-section")).not.toBeNull();
    }
  });
});

/**
 * Where the four settings that describe a *note* live.
 *
 * Homepage, the two frontmatter property names and the two refusals are
 * all answers to "which of my notes, and read how" -- the same question
 * the scope and the flag answer. They are not about a built application,
 * and when the apps section was introduced above them they silently became
 * part of it, which is the arrangement this pins down.
 */
describe("what sits under What to publish", () => {
  function sectionOf(root: HTMLElement, rowName: string): string | null {
    const found = row(root, rowName);
    const details = found?.closest("details.osp-section") ?? null;
    return details?.querySelector(".setting-item-name")?.textContent ?? null;
  }

  it("keeps the note settings with the scope that selects them", () => {
    const root = render();
    for (const name of [
      "Site name",
      "Scope",
      "Exclude folders",
      "Homepage",
      "Date property",
      "Start here property",
      "Refuse to publish if private notes are exposed",
      "Refuse to publish a shortened Bases view",
    ]) {
      expect(sectionOf(root, name)).toBe("What to publish");
    }
  });

  // And the apps section is a sibling of it, not a part of it.
  it("keeps the built-app settings in their own section", () => {
    const root = render();
    for (const name of ["Publish folders whole", "Find a built app"]) {
      expect(sectionOf(root, name)).toBe("Angular, React and other built apps");
    }
  });
});

/**
 * The action block reads on settings that are edited below it, so it has to
 * notice when they change.
 *
 * Reported from a real vault: a token pasted and verified left the Publish
 * button dead, with the row under it still naming the missing token as the
 * reason, until the settings tab was closed and reopened. The block was
 * computed once per `display()` and the token field only saved.
 *
 * The scope dropdown already called `display()` for this reason. A text
 * field cannot: `display()` empties the container, and the caret would go
 * with it on the first keystroke. So the block is swapped on its own.
 */
describe("keeping the actions in step with the setup below them", () => {
  /** A host whose `setToken` writes through, the way the plugin's does. */
  function live(over: Parameters<typeof host>[0] = {}) {
    const h = host(over);
    h.setToken = (value: string) => {
      h.settings.github.token = value;
    };
    return h;
  }

  function type(root: HTMLElement, rowName: string, value: string, which = 0): void {
    const input = Array.from(
      row(root, rowName)?.querySelectorAll("input") ?? [],
    )[which] as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event("input"));
  }

  it("wakes the publish button when a token is pasted", async () => {
    const tab = new VaultPublisherSettingsTab(
      app(),
      live({ github: { token: "", owner: "acme", repo: "handbook" } }),
    );
    tab.display();
    const root = tab.containerEl;

    expect(button(root, "Publish to GitHub")?.disabled).toBe(true);

    type(root, "Personal access token", "github_pat_example");
    await settle();

    expect(button(root, "Publish to GitHub")?.disabled).toBe(false);
    expect(desc(root, "Publish to GitHub")).toContain("Renders every selected note");
  });

  it("wakes it when the repository is named", async () => {
    const tab = new VaultPublisherSettingsTab(
      app(),
      live({ github: { token: "t", owner: "", repo: "" } }),
    );
    tab.display();
    const root = tab.containerEl;

    expect(button(root, "Publish to GitHub")?.disabled).toBe(true);

    type(root, "Repository", "acme", 0);
    type(root, "Repository", "handbook", 1);
    await settle();

    expect(button(root, "Publish to GitHub")?.disabled).toBe(false);
  });

  it("keeps the block where it was, rather than moving it to the end", async () => {
    // Redrawing by appending would put the actions below every other
    // section, which is the one thing the block's own comment says must
    // never happen: it never moves, so nobody has to relearn where it is.
    const tab = new VaultPublisherSettingsTab(
      app(),
      live({ github: { token: "", owner: "acme", repo: "handbook" } }),
    );
    tab.display();

    type(tab.containerEl, "Personal access token", "github_pat_example");
    await settle();

    expect(sections(tab.containerEl)[0]).toBe("Preview and publish");
    // And exactly one of it, so the old block was removed rather than left.
    expect(sections(tab.containerEl).filter((n) => n === "Preview and publish")).toHaveLength(1);
  });

  it("redraws nothing when a keystroke changes no decision", async () => {
    const tab = new VaultPublisherSettingsTab(
      app(),
      live({ github: { token: "t", owner: "acme", repo: "handbook" } }),
    );
    tab.display();
    const root = tab.containerEl;
    const before = row(root, "Publish to GitHub");

    // Already publishable; editing the owner leaves it publishable. A
    // rebuild here would be wasted, and mid-publish it would replace the
    // progress readout and re-enable a button the run had disabled.
    type(root, "Repository", "acme-team", 0);
    await settle();

    expect(row(root, "Publish to GitHub")).toBe(before);
  });

  it("still leaves the preview alone, which never needed GitHub", async () => {
    const tab = new VaultPublisherSettingsTab(
      app(),
      live({ github: { token: "", owner: "", repo: "" } }),
    );
    tab.display();
    const root = tab.containerEl;

    expect(button(root, "Build a preview")?.disabled).toBe(false);
    type(root, "Personal access token", "github_pat_example");
    await settle();
    expect(button(root, "Build a preview")?.disabled).toBe(false);
  });
});

/**
 * The same overlay has one switch for the preview and one for the published
 * site, and a row publishing one folder is where mixing them up shows.
 */
describe("the comments status on an added folder", () => {
  type Overlay = Parameters<typeof host>[0] extends infer O | undefined
    ? O extends { overlay?: infer V } ? V : never
    : never;

  function panel(overlay: Overlay, github = {}): HTMLElement {
    const settings = host({ site: { folder: "notes" }, overlay, github });
    settings.settings.extraPublishes = [{ folder: "deck", at: "deck" }];
    const tab = new VaultPublisherSettingsTab(app(), settings);
    tab.display();
    return tab.containerEl;
  }
  const status = (root: HTMLElement) =>
    root.querySelector<HTMLButtonElement>(".osp-extra-publish .osp-comments-status");

  it("says what a publish does, not what the preview does", () => {
    const says = (overlay: Overlay, github = {}) => status(panel(overlay, github))?.textContent;
    expect(says({ enabled: false })).toBe("Comments: off");
    expect(says({ enabled: true })).toBe("Comments: preview only");
    expect(says({ enabled: true, onPublish: true })).toBe("Comments: read only");
    expect(says({ enabled: true, onPublish: true, publishComments: true })).toBe("Comments: on");
    expect(says({ enabled: true, onPublish: true, shareThroughIssues: true })).toBe("Comments: on");
    // Sharing that cannot work leaves the site read only.
    expect(
      says({ enabled: true, onPublish: true, shareThroughIssues: true }, { private: true }),
    ).toBe("Comments: read only");
    // The preview's switch hides the published one without turning it off.
    expect(says({ enabled: false, onPublish: true })).toBe("Comments: read only");
  });

  // A password on a public repository stops sharing, and typing one does not
  // redraw the panel.
  it("follows a password as it is typed", async () => {
    const settings = host({
      site: { folder: "notes" },
      overlay: { enabled: true, onPublish: true, shareThroughIssues: true },
    });
    settings.settings.extraPublishes = [{ folder: "deck", at: "deck" }];
    settings.setPublishPassword = (value) => {
      settings.settings.publishPassword = value;
    };
    const tab = new VaultPublisherSettingsTab(app(), settings);
    tab.display();
    expect(status(tab.containerEl)?.textContent).toBe("Comments: on");
    const field = row(tab.containerEl, "Password for the published site")?.querySelector("input");
    if (!field) throw new Error("no password field");
    field.value = "example";
    field.dispatchEvent(new Event("input"));
    field.dispatchEvent(new Event("change"));
    await settle();
    expect(status(tab.containerEl)?.textContent).toBe("Comments: read only");
  });

  it("goes to the switch that is there to be changed", () => {
    const seen: string[] = [];
    const before = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      seen.push(this.querySelector(".setting-item-name")?.textContent ?? "");
    };
    try {
      const root = panel({ enabled: true });
      status(root)?.click();
      expect(row(root, "Include in the published site")?.closest("details")?.hasAttribute("open")).toBe(true);
      status(panel({ enabled: false }))?.click();
    } finally {
      Element.prototype.scrollIntoView = before;
    }
    expect(seen).toEqual(["Include in the published site", "Include comment and edit tools"]);
  });
});
