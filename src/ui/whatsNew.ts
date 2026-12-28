import { App, Modal } from "obsidian";
import { openExternal } from "../platform/openExternal";
import editModeShot from "./whats-new/edit-mode.jpg";
import insertShot from "./whats-new/insert.jpg";

/**
 * What's new: a popup shown once after an update that has something worth
 * telling, and on demand from the command.
 *
 * Only versions listed here get one. A release that only fixes things passes
 * quietly, and a fresh install never sees it: someone who has just installed
 * the plugin has not been missing anything.
 *
 * The screenshot is bundled into `main.js` as a data URL, since a release
 * ships `main.js`, `manifest.json` and `styles.css` and nothing else.
 */
export interface Release {
  version: string;
  title: string;
  lede: string;
  image?: { src: string; alt: string };
  points: Array<{ title: string; text: string }>;
  link?: { text: string; url: string };
}

export const RELEASES: Release[] = [
  {
    version: "0.4.8",
    title: "Very large designs stay sharp",
    lede: "A Design Canvas design too big for one picture, such as one 15,000 pixels square, can now be zoomed on the published page without going blurry.",
    points: [
      {
        title: "Detail where you look",
        text: "The page opens with one picture of the whole design, and fetches sharp pieces of the part in view as you zoom in.",
      },
      {
        title: "Large prototype frames zoom too",
        text: "A very large frame that plays a prototype is published as a picture with the zoom controls. Smaller ones publish as before.",
      },
      {
        title: "Longer builds, larger sites",
        text: "Expect around ten more seconds and up to 60 MB for each very large design. Other designs are not affected.",
      },
      {
        title: "Needs Design Canvas 0.8.2",
        text: "Update both plugins, then publish again. With an earlier Design Canvas, designs publish as they did.",
      },
    ],
    link: {
      text: "Read about pictures other plugins draw",
      url: "https://github.com/NoteNerdOfficial/vault-publisher#pictures-other-plugins-draw",
    },
  },
  {
    version: "0.4.7",
    title: "Comments stay put on designs",
    lede: "A comment on a published design now stays on the spot it was left on, however the design is zoomed.",
    points: [
      {
        title: "Pins follow the design",
        text: "Zoom in, drag or open a design full screen and its pins move with it. They land on the same spot for someone who imports your comments, whatever size their window is.",
      },
      {
        title: "See what the reviewer saw",
        text: "Click a comment in the review panel and the design zooms to the part its author was looking at.",
      },
      {
        title: "Edit the design, keep the comments",
        text: "Comments keep their places when the design changes. Rename the design, or the page or frame shown, and they are listed as having lost theirs.",
      },
      {
        title: "Older comments stay as they are",
        text: "Comments already left on a design were saved as a spot on the page, so they do not follow it.",
      },
    ],
    link: {
      text: "Read about reviewing a site",
      url: "https://github.com/NoteNerdOfficial/vault-publisher#reviewing-a-built-site",
    },
  },
  {
    version: "0.4.6",
    title: "Zoom and pan large designs",
    lede: "A Design Canvas design that is much larger than the note, such as a user flow, can now be zoomed and dragged on the published page.",
    points: [
      {
        title: "The same controls as diagrams",
        text: "Zoom in, zoom out, reset and full screen appear on hover. Ctrl or Cmd with the scroll wheel zooms in place, and a zoomed design can be dragged.",
      },
      {
        title: "Pinch to zoom on touch screens",
        text: "Two fingers now zoom a design or a diagram from its normal size. One finger still scrolls the page.",
      },
      {
        title: "Sharp enough to read",
        text: "A large design is saved at a higher resolution than it is shown at, up to 8192 pixels on its longest side. Expect a file of several megabytes for a large one.",
      },
      {
        title: "Everything else is as it was",
        text: "Small designs, and embeds that play a prototype, publish as before, without the controls.",
      },
    ],
    link: {
      text: "Read about pictures other plugins draw",
      url: "https://github.com/NoteNerdOfficial/vault-publisher#pictures-other-plugins-draw",
    },
  },
  {
    version: "0.4.5",
    title: "Pictures other plugins draw now publish",
    lede: "A frame embedded from a design, a chart, or anything else a plugin draws into a canvas now appears on the published page instead of an empty box.",
    points: [
      {
        title: "Saved as pictures",
        text: "Each drawn canvas is saved as a PNG while the note is rendered and shown at the size it had in the note, labelled with the embed's name.",
      },
      {
        title: "Uploaded once",
        text: "A picture is named after its content, so one that did not change is not uploaded again, and the same picture on two pages is one file.",
      },
      {
        title: "Reported when it can't be read",
        text: "A canvas that refuses to be read back, such as one that drew an image from another site, stays as it is and is listed in the build report.",
      },
    ],
    link: {
      text: "Read about pictures other plugins draw",
      url: "https://github.com/NoteNerdOfficial/vault-publisher#pictures-other-plugins-draw",
    },
  },
  {
    version: "0.4.4",
    title: "Move between sites in a preview",
    lede: "With added folders, a preview now links every site from the top of its file tree, so you can check them all from one place.",
    points: [
      {
        title: "Sites, at the top of the tree",
        text: "Each site of the preview lists the main site and every added folder above Browse, with the one you are in marked.",
      },
      {
        title: "Published sites are unchanged",
        text: "The list is only in the preview. A published site keeps its own file tree and nothing more, as before.",
      },
      {
        title: "Notes in added folders, in Terminus",
        text: "A comment left in Terminus on a page of an added folder now names the note behind it, and a reload rebuilds the page after the note changes.",
      },
    ],
    link: {
      text: "Read about added folders",
      url: "https://github.com/NoteNerdOfficial/vault-publisher#publishing-more-than-one-thing-to-one-site",
    },
  },
  {
    version: "0.4.3",
    title: "An edit panel that gets out of the way",
    lede: "Edit mode's panel can now be minimised or hidden while you work, and the bar centres again once it is out of the way.",
    points: [
      {
        title: "Minimise",
        text: "The arrow in the panel's header folds it to its tabs. A tab, or the arrow again, opens it out.",
      },
      {
        title: "Hide",
        text: "The X hides the panel even while layers are selected, until Panel on the bar or Cmd+\\ brings it back.",
      },
      {
        title: "Cmd+\\",
        text: "Brings back a hidden panel first. Once everything is showing, it puts the panel and the bar away together, and brings them back.",
      },
    ],
    link: {
      text: "Read how it works",
      url: "https://github.com/NoteNerdOfficial/vault-publisher#editing-a-prototype-from-its-preview",
    },
  },
  {
    version: "0.4.2",
    title: "Components, and dragging like a design tool",
    lede:
      "Edit mode's components now work as in Figma: change the main and every instance follows. " +
      "Layers lift as you drag them, and can be placed anywhere.",
    points: [
      {
        title: "Components and instances",
        text: "Create component makes a layer a main. Copies of it are instances that follow its styles, layers and words, and each keeps its own words, images and styles.",
      },
      {
        title: "Drag anywhere",
        text: "A dragged layer follows the pointer. Hold Cmd to place it freely, even beside your screens, and keep its look when it lands in a screen that styles it differently.",
      },
      {
        title: "More in the panel",
        text: "Alignment and distribute, rotate and flip, Space around, a visibility eye, and Copy or Export HTML. The panel opens once something is selected.",
      },
      {
        title: "To try it",
        text: "Open a prototype's preview, press E, select a card and press Create component at the top of the Design tab.",
      },
    ],
    link: {
      text: "Read how it works",
      url: "https://github.com/NoteNerdOfficial/vault-publisher#editing-a-prototype-from-its-preview",
    },
  },
  {
    version: "0.4.1",
    title: "More folders, each a site of its own",
    lede:
      "With one folder chosen to publish, you can add more, each published at its own path " +
      "of the same site and built just like the main one.",
    points: [
      {
        title: "Built like the main site",
        text: "Each added folder gets its notes as pages, its own search, file tree and front page, and the prototypes inside it, with the same theme, password and comments.",
      },
      {
        title: "One publish, every site",
        text: "Publish sends them all, after checking each one first. The upload button on a row sends that folder alone, and Build preview shows every site.",
      },
      {
        title: "Extra publishes became added folders",
        text: "A folder you added in 0.4.0 now publishes its notes too, at the same path. Only a one-folder scope offers more folders: the whole vault is published already.",
      },
      {
        title: "To try it",
        text: "Open Settings, set Scope to One folder, and use Add folder under More folders.",
      },
    ],
    link: {
      text: "Read how it works",
      url: "https://github.com/NoteNerdOfficial/vault-publisher#publishing-more-than-one-thing-to-one-site",
    },
  },
  {
    version: "0.4.0",
    title: "Publish more than one thing to one site",
    lede:
      "Your vault and your prototypes can share one GitHub Pages site, each in its own folder, " +
      "and each published on its own: updating a prototype no longer rebuilds the vault.",
    points: [
      {
        title: "Site folder",
        text: "Put the vault in a folder of its site, such as notes, instead of at the root. The address it will have is shown as you type.",
      },
      {
        title: "Extra publishes",
        text: "Send a vault folder, such as a prototype's build, as it is to its own folder of the site. Each one gets a command and an upload button, and the vault's own build leaves it out and links to it there.",
      },
      {
        title: "Nothing replaced without asking",
        text: "A publish only changes its own folder. Move one, and it asks before replacing files another publish put there, and offers to remove the copy it left behind.",
      },
      {
        title: "To try it",
        text: "Open Settings, then GitHub, and add a row under Extra publishes. To keep a prototype's current address, give it the folder it is published at now.",
      },
    ],
    link: {
      text: "Read how it works",
      url: "https://github.com/NoteNerdOfficial/vault-publisher#publishing-more-than-one-thing-to-one-site",
    },
  },
  {
    version: "0.3.0",
    title: "Build with your page's own pieces",
    lede:
      "Edit mode's Insert offers what your page is already made of: its text styles and components, " +
      "with what's used where you are first. And its variables are one click from every field.",
    image: {
      src: insertShot,
      alt:
        "Insert open above the bar on a pricing page: In Plan card lists the badge, title, price, list, button and note " +
        "as previews in the page's own styles, with the page's other text styles and components in categories down the side.",
    },
    points: [
      {
        title: "Insert",
        text: "Click to add a copy by the selection, or drag it onto the page. Headings, buttons, cards and form fields are sorted for you, and search covers the lot.",
      },
      {
        title: "Variables",
        text: "A ◇ on padding, gap, radius and type lists the variables that fit, or makes one from the value. The new Variables tab shows them all: drag one onto a layer.",
      },
      {
        title: "Describe",
        text: "Press / and say what should change, clicking layers to point at them. Copy for AI (⌘Enter) hands it to Claude Code or Cursor with the code behind every layer.",
      },
      {
        title: "Code you can edit",
        text: "The Code section lists the rules that style a layer, strongest first, each value a field. Attributes edits links, alt text and placeholders, and Changes shows the diff.",
      },
      {
        title: "Open in Terminus",
        text: "With the Terminus plugin installed, Open in Terminus shows your preview in a tab inside Obsidian, where you can leave comments for Claude and it can open the preview to check its own changes.",
      },
    ],
    link: {
      text: "Read how it works",
      url: "https://github.com/NoteNerdOfficial/vault-publisher#editing-a-prototype-from-its-preview",
    },
  },
  {
    version: "0.2.0",
    title: "Edit your prototypes like in Figma",
    lede:
      "Edit mode joins the notch in your preview. Select anything on an HTML page published as-is and change it: " +
      "the change is written straight into the page's file in your vault.",
    image: {
      src: editModeShot,
      alt:
        "Edit mode on a pricing page: a card selected, the Rectangle tool out on the bar under the page, " +
        "and the Design panel on the right showing the card's auto layout, sizing, fill and stroke.",
    },
    points: [
      {
        title: "A Design panel in Figma's words",
        text: "Auto layout, sizing, fill, stroke, effects, text and hover states, plus a Layers tab. Select several layers to change them all at once.",
      },
      {
        title: "Insert tools",
        text: "Frame (F), Rectangle (R), Text (T) and Image. Click to place, drag to size. A new button or heading takes the look of one already on the page.",
      },
      {
        title: "Straight to the code",
        text: "The Code section shows the file and line of a layer and its CSS rules, and opens them in VS Code, Cursor or the editor you choose.",
      },
      {
        title: "To try it",
        text: "Turn on Include comment and edit tools and Publish HTML files as-is, build a preview, open a prototype and press E.",
      },
    ],
    link: {
      text: "Read how it works",
      url: "https://github.com/NoteNerdOfficial/vault-publisher#editing-a-prototype-from-its-preview",
    },
  },
];

/** -1, 0 or 1, comparing dotted version numbers part by part. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * The release to show on start-up, or null. The newest one with notes that
 * came out after the version last seen, up to the one running now, so
 * skipping a version still shows what it brought.
 */
export function releaseToShow(
  current: string,
  lastSeen: string | undefined,
  freshInstall: boolean,
  releases: Release[] = RELEASES,
): Release | null {
  if (freshInstall) return null;
  return (
    releases
      .filter((r) => compareVersions(r.version, current) <= 0)
      .filter((r) => !lastSeen || compareVersions(r.version, lastSeen) > 0)
      .sort((a, b) => compareVersions(b.version, a.version))[0] ?? null
  );
}

/** The newest release with notes, for the command. */
export function latestRelease(current: string, releases: Release[] = RELEASES): Release | null {
  return releaseToShow(current, undefined, false, releases);
}

export class WhatsNewModal extends Modal {
  constructor(
    app: App,
    private readonly release: Release,
    private readonly openSettings: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl, modalEl } = this;
    modalEl.addClass("osp-whats-new");
    contentEl.empty();
    contentEl.createDiv({ cls: "osp-whats-new-kicker", text: `What's new in Vault Publisher ${this.release.version}` });
    contentEl.createEl("h2", { cls: "osp-whats-new-title", text: this.release.title });
    contentEl.createEl("p", { cls: "osp-whats-new-lede", text: this.release.lede });
    if (this.release.image) {
      const img = contentEl.createEl("img", { cls: "osp-whats-new-shot" });
      img.src = this.release.image.src;
      img.alt = this.release.image.alt;
    }
    const list = contentEl.createEl("ul", { cls: "osp-whats-new-points" });
    for (const point of this.release.points) {
      const item = list.createEl("li");
      item.createEl("strong", { text: point.title });
      item.createSpan({ text: point.text });
    }
    const buttons = contentEl.createDiv({ cls: "osp-whats-new-buttons" });
    if (this.release.link) {
      const link = this.release.link;
      buttons.createEl("button", { text: link.text }).addEventListener("click", () => {
        openExternal(link.url);
      });
    }
    buttons.createEl("button", { text: "Open settings" }).addEventListener("click", () => {
      this.close();
      this.openSettings();
    });
    const done = buttons.createEl("button", { cls: "mod-cta", text: "Got it" });
    done.addEventListener("click", () => this.close());
    window.setTimeout(() => done.focus(), 0);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
