/**
 * Added folders: more of the vault, each published as a site of its own in
 * its own folder of the same Pages site.
 *
 * Only when the scope is one folder. A site that publishes the whole vault
 * has nothing left to add, so the rows are kept in settings and ignored
 * until the scope is a folder again.
 *
 * **Each one is built exactly like the main site**: its notes rendered, its
 * own search, file tree and front page, and the prototypes inside it as
 * they are, through the same settings -- theme, password, comments and the
 * rest. One set of settings, so there is no second copy to keep in step.
 * Only the vault folder and where it lands differ.
 *
 * **One publish sends them all.** The branch keeps them apart through the
 * manifest each one writes into its own folder (see `github/treePlan.ts`),
 * so each site's commit replaces its own folder and nothing else.
 *
 * **Nesting is allowed.** An added folder may sit inside the main folder,
 * or the other way round: a note belongs to the site whose vault folder is
 * the deepest one holding it, and every other site leaves it out and links
 * to it where that site published it.
 */

import { normalizeArea } from "../github/treePlan";
import { tidyPath } from "./wholeFolders";

/** One added folder, as stored. */
export interface ExtraPublish {
  /** Vault path of the folder published. */
  folder: string;
  /** Folder of the site it lands in; `""` is the root. */
  at: string;
}

/**
 * One site of a publish, the main one or an added folder: what of the vault
 * it builds and where on the branch it goes.
 */
export interface SiteSpec {
  /** Vault folder; the main site's is the scope. */
  folder: string;
  /** Folder of the branch, normalized; `""` is the root. */
  at: string;
  /** Written into its manifest, so its folder is known to be its own. */
  owner: string;
  /** Whether this is the main site, which alone has a named home note. */
  main: boolean;
}

/** The stored setting, read into rows. Anything unreadable becomes nothing. */
export function parseExtraPublishes(value: unknown): ExtraPublish[] {
  if (!Array.isArray(value)) return [];
  const rows: ExtraPublish[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    rows.push({
      folder: typeof row.folder === "string" ? tidyPath(row.folder) : "",
      at: typeof row.at === "string" ? row.at.trim() : "",
    });
  }
  return rows;
}

/**
 * The owner an added folder writes into its manifest.
 *
 * From its vault folder, which is what the row is: a change of site path is
 * the same site moving, and is offered the removal of its old copy. Hashed,
 * so the vault folder's name is not written onto the branch.
 */
export function ownerIdFor(row: Pick<ExtraPublish, "folder">): string {
  return `folder:${shortHash(tidyPath(row.folder).toLowerCase())}`;
}

/**
 * Sixteen hex digits standing for a vault path. The manifest is on the
 * branch, which is often public, and a vault's folder names are not the
 * site's business: the id only has to tell one added folder from another.
 * FNV-1a twice, from two starting points.
 */
export function shortHash(text: string): string {
  const fnv = (seed: number) => {
    let hash = seed >>> 0;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, "0");
  };
  return fnv(0x811c9dc5) + fnv(0x01234567);
}

/**
 * Whether a manifest's owner is this added folder's.
 *
 * 0.4.0 named an extra publish by a slug of its name, which rows no longer
 * have. Such a manifest in the row's own site folder is taken as its own,
 * which it almost always is, rather than asked about as somebody else's.
 */
export function isOwnManifest(
  holder: string | undefined,
  row: ExtraPublish,
  area: string,
): boolean {
  if (holder === ownerIdFor(row)) return true;
  if (holder === undefined || !holder.startsWith("publish-extra-")) return false;
  try {
    return normalizeArea(row.at) === area;
  } catch {
    return false;
  }
}

/**
 * Everything wrong with a row, worded for the person who typed it, or an
 * empty list when it can be published.
 *
 * Two sites at the same site folder are refused, the main site included:
 * each would own the folder and delete the other's files. Two sites of the
 * same vault folder are refused too. Nesting is allowed, in both senses.
 */
export function problemsWith(
  row: ExtraPublish,
  all: readonly ExtraPublish[],
  main: { folder: string; siteFolder: string },
): string[] {
  const problems: string[] = [];
  if (!row.folder) problems.push("Choose a vault folder to publish.");

  let at: string;
  try {
    at = normalizeArea(row.at);
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
    return problems;
  }

  let mainAt: string | null;
  try {
    mainAt = normalizeArea(main.siteFolder);
  } catch {
    // The main site's own field reports its own mistake.
    mainAt = null;
  }
  if (mainAt !== null && at === mainAt) {
    problems.push(
      at
        ? `The main site is published at ${at}/ already; choose another site path.`
        : "The main site is published at the root already; give this a site path.",
    );
  }

  const mine = tidyPath(row.folder).toLowerCase();
  if (mine && mine === tidyPath(main.folder).toLowerCase()) {
    problems.push("This is the main site's folder already.");
  }

  const others = all.filter((other) => other !== row);
  if (mine && others.some((other) => tidyPath(other.folder).toLowerCase() === mine)) {
    problems.push(`${row.folder} is added twice.`);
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
    problems.push(`Another added folder goes to ${at ? `${at}/` : "the root"} too.`);
  }
  return problems;
}

/**
 * Every site one publish sends: the main one first, then each added folder
 * settings would let through. Added folders only with a one-folder scope.
 */
export function sitesToPublish(options: {
  /** The scope: a folder, `""` for the whole vault, null for unchosen. */
  scope: string | null;
  siteFolder: string;
  rows: readonly ExtraPublish[];
  mainOwner: string;
}): SiteSpec[] {
  const main: SiteSpec = {
    folder: options.scope ?? "",
    at: safeArea(options.siteFolder),
    owner: options.mainOwner,
    main: true,
  };
  if (!options.scope) return [main];
  const added = options.rows
    .filter(
      (row) =>
        problemsWith(row, options.rows, {
          folder: options.scope ?? "",
          siteFolder: options.siteFolder,
        }).length === 0,
    )
    .map((row) => ({
      folder: tidyPath(row.folder),
      at: normalizeArea(row.at),
      owner: ownerIdFor(row),
      main: false,
    }));
  return [main, ...added];
}

function safeArea(value: string): string {
  try {
    return normalizeArea(value);
  } catch {
    return "";
  }
}

/**
 * The sites whose notes one site leaves out: every other site whose vault
 * folder is inside this one's. A site never leaves out its own notes on
 * account of a site whose folder holds it, which is what lets an added
 * folder sit inside the main one.
 */
export function nestedSites<T extends { folder: string }>(site: T, all: readonly T[]): T[] {
  const mine = tidyPath(site.folder).toLowerCase();
  return all.filter((other) => {
    if (other === site) return false;
    const theirs = tidyPath(other.folder).toLowerCase();
    if (!theirs || theirs === mine) return false;
    return !mine || theirs.startsWith(`${mine}/`);
  });
}

/**
 * A url of one site, as a link from another: up out of the linking site's
 * folder to the root of the branch, then down into the other's. From a site
 * at `notes/`, `checkout/index.html` is `../checkout/index.html`.
 * `relativeUrl` then makes it relative to the page the link is on, as it
 * does for everything else.
 */
export function urlBetweenSites(fromAt: string, toAt: string, url: string): string {
  const up = fromAt ? fromAt.split("/").map(() => "..") : [];
  return [...up, ...(toAt ? [toAt] : []), url].join("/");
}

/** One site of a publish, as the file tree of another lists it. */
export interface SiteLink {
  /** The main site's name, or an added folder's last site-path segment. */
  label: string;
  /** Its front page, relative to the root of the site doing the linking. */
  url: string;
  /** Whether this is the site the list is on. */
  current: boolean;
}

/**
 * The sites one site's tree lists at its top: every site of the publish,
 * the main one first, with the one being read marked. Empty for a publish
 * of one site, which has nowhere else to go.
 *
 * An added folder is labelled by its site path rather than its vault
 * folder: the path is in the address already, and the vault folder's name
 * is kept off the site (see `ownerIdFor`).
 */
export function siteLinks<T extends Pick<SiteSpec, "at" | "main">>(
  site: T,
  all: readonly T[],
  placed: (site: T) => string,
  mainName: string,
): SiteLink[] {
  if (all.length < 2) return [];
  return all.map((other) => ({
    label: other.main
      ? mainName.trim() || "Main site"
      : other.at.split("/").pop() || "Home",
    url: other === site ? "index.html" : urlBetweenSites(placed(site), placed(other), "index.html"),
    current: other === site,
  }));
}

/**
 * Whether a folder setting's entry has anything to say about a site of
 * `folder`: it is inside the site's folder, or holds it. An added folder
 * shares the main site's "Excluded folders" and "Publish folders whole",
 * and the entries elsewhere in the vault are the main site's business: left
 * in, each added folder would report them as missing or out of reach.
 */
export function concernsFolder(entry: string, folder: string): boolean {
  const a = tidyPath(entry).toLowerCase();
  const b = tidyPath(folder).toLowerCase();
  if (!a || !b) return true;
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}
