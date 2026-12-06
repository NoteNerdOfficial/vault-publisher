/**
 * Extra publishes: one vault folder, sent as it is, to one folder of the site.
 *
 * The main publish is the rendered vault. An extra publish is the other
 * thing people put on the same site -- a prototype, a built app, a slide
 * deck -- and the point of it is that it goes out on its own: updating the
 * prototype's link does not rebuild the vault, and publishing the vault does
 * not touch the prototype. The branch keeps the two apart through the
 * manifest each one writes into its own folder (see `github/treePlan.ts`).
 *
 * **It renders nothing.** Every file in the folder is sent byte for byte,
 * through the same rules as "Publish folders whole", because that setting
 * already answered what may leave a vault without being referenced:
 * excluded folders still win, hidden paths and installed dependencies are
 * still skipped, the size ceiling still applies, and `.md`, `.canvas` and
 * `.base` are never sent as source. Reusing it is also why this is a list
 * of folders rather than a list of whole profiles: there is no second copy
 * of the theme, the scope, the password and the comment settings to keep
 * in step.
 *
 * **It is not locked.** A password on the main site encrypts the main site.
 * An extra publish goes out in the clear, and both the settings and the
 * publish say so.
 */

import { MANIFEST_PATH } from "./incremental";
import { ownerOf } from "./ownedElsewhere";

export { ownerOf };
import { normalizeArea } from "../github/treePlan";
import { planWholeFolders, tidyPath, type WholeFolderPlan } from "./wholeFolders";
import { DEFAULT_OUTPUT_FOLDERS } from "./outputFolders";
import { DEFAULT_MAX_ASSET_BYTES, assetSkipReason } from "./assets";

/** One extra publish, as stored. */
export interface ExtraPublish {
  /** What the command and the log call it. */
  name: string;
  /** Vault path of the folder sent. */
  folder: string;
  /** Folder of the site it lands in; `""` is the root. */
  at: string;
}

/** The stored setting, read into rows. Anything unreadable becomes nothing. */
export function parseExtraPublishes(value: unknown): ExtraPublish[] {
  if (!Array.isArray(value)) return [];
  const rows: ExtraPublish[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    rows.push({
      name: typeof row.name === "string" ? row.name.trim() : "",
      folder: typeof row.folder === "string" ? tidyPath(row.folder) : "",
      at: typeof row.at === "string" ? row.at.trim() : "",
    });
  }
  return rows;
}

/**
 * The id a row's command is registered under.
 *
 * From the name, so a hotkey bound to it survives the list being reordered.
 * Renaming a row is a new command, which is what renaming means.
 */
export function commandIdFor(row: ExtraPublish): string {
  const slug = row.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `publish-extra-${slug || "unnamed"}`;
}

/**
 * Everything wrong with a row, worded for the person who typed it, or an
 * empty list when it can be published.
 *
 * Two publishes at the same site folder are refused, the main site
 * included: they would each own the folder, and each would delete the
 * other's files. Nesting is allowed -- the outer one leaves the inner one's
 * folder alone, by its manifest -- and so is an extra publish at the root
 * while the main site is in a folder.
 */
export function problemsWith(
  row: ExtraPublish,
  all: readonly ExtraPublish[],
  mainSiteFolder: string,
): string[] {
  const problems: string[] = [];
  if (!row.name) problems.push("It needs a name, which its command is called by.");
  if (!row.folder) problems.push("It needs a vault folder to publish.");

  let at: string;
  try {
    at = normalizeArea(row.at);
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
    return problems;
  }

  let main: string | null;
  try {
    main = normalizeArea(mainSiteFolder);
  } catch {
    // The main site's own field reports its own mistake.
    main = null;
  }
  if (main !== null && at === main) {
    problems.push(
      at
        ? `The main site is published at ${at}/ already; choose another site folder.`
        : "The main site is published at the root already; give this a site folder.",
    );
  }

  const others = all.filter((other) => other !== row);
  if (row.name && others.some((other) => commandIdFor(other) === commandIdFor(row))) {
    problems.push(`Another extra publish is called "${row.name}" too.`);
  }
  // One vault folder, one owner: links to its pages can only go to one
  // address, and the main site has to know whose folder it left out.
  const mine = row.folder.toLowerCase();
  const sharing = others.find((other) => {
    const theirs = other.folder.toLowerCase();
    return (
      mine &&
      theirs &&
      (mine === theirs || mine.startsWith(`${theirs}/`) || theirs.startsWith(`${mine}/`))
    );
  });
  if (sharing) {
    problems.push(
      `"${sharing.name || "Another extra publish"}" sends ${sharing.folder} already, ` +
        "which overlaps this folder.",
    );
  }
  if (
    others.some((other) => {
      try {
        return normalizeArea(other.at) === at;
      } catch {
        return false;
      }
    })
  ) {
    problems.push(`Another extra publish goes to ${at ? `${at}/` : "the root"} too.`);
  }
  return problems;
}

/**
 * The files one extra publish sends, at paths relative to its site folder.
 *
 * `planWholeFolders` with one entry published at `""`: the folder's own
 * layout, from its top. The site folder is applied when the commit is made,
 * like the main site's.
 */
export function planExtraFiles(
  files: readonly { path: string; size: number }[],
  row: ExtraPublish,
  options: {
    excluded: readonly string[];
    outputFolders?: readonly string[];
    maxBytes?: number;
  },
): WholeFolderPlan {
  return planWholeFolders(files, {
    entries: [{ folder: row.folder, at: "" }],
    // The whole vault: an extra publish names its folder outright, so the
    // main site's scope has no say in it.
    folder: "",
    excluded: options.excluded,
    outputFolders: options.outputFolders ?? DEFAULT_OUTPUT_FOLDERS,
    maxBytes: options.maxBytes ?? DEFAULT_MAX_ASSET_BYTES,
    tooBigReason: assetSkipReason,
    claimedBy: () => null,
    // None of the main build's own paths are this publish's concern; only
    // its own manifest is.
    reserved: (url) =>
      url.toLowerCase() === MANIFEST_PATH
        ? `${url} is where a publish keeps its record of what it sent`
        : null,
  });
}

/**
 * Where a file of an extra publish is, as a url relative to the root of the
 * main site -- which is what every other link target in the build is.
 *
 * The two are folders of one branch, so the way there is up out of the main
 * site's folder to the root of the branch, then down into the extra
 * publish's: from a main site at `notes/`, `checkout/index.html` is
 * `../checkout/index.html`. `relativeUrl` then makes it relative to the page
 * the link is on, as it does for everything else.
 */
export function urlFromMainSite(
  row: ExtraPublish,
  path: string,
  mainSiteFolder: string,
): string {
  const inside = path.slice(tidyPath(row.folder).length + 1);
  const at = normalizeArea(row.at);
  const main = normalizeArea(mainSiteFolder);
  const up = main ? main.split("/").map(() => "..") : [];
  return [...up, ...(at ? [at] : []), inside].join("/");
}
