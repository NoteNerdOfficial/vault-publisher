import { MANIFEST_PATH } from "../publish/incremental";

/**
 * What one publish may change on a branch that more than one publish shares.
 *
 * A publish used to own the whole branch: its tree was built from scratch,
 * so whatever the build did not produce was deleted. That is the right rule
 * for a site that is one publish, and the wrong one the moment a second
 * publish puts something in a folder of the same site -- the next publish of
 * the first deletes it.
 *
 * So each publish now has an **area**, the folder of the site it publishes
 * to (`""` for the root), and within that area the old rule still holds:
 * whatever it did not produce is deleted, hand-added files included, exactly
 * as before. The one exception is a folder **claimed** by another publish,
 * which is left alone entirely.
 *
 * **A claim is a manifest.** Every publish writes
 * `.vault-publisher-manifest.json` at the top of its own area, so a manifest
 * anywhere else inside this area is another publish's, and its folder is
 * theirs. The claim is read from the file being there, never from what it
 * says: a manifest that is damaged or empty still claims its folder. That is
 * what keeps the failure mode of a damaged manifest where it has always been
 * -- the owner's next publish re-uploads everything -- instead of letting
 * somebody else's publish delete the folder.
 *
 * Everything here is pure, over the paths a tree listing returned, so the
 * rules can be tested without a fake GitHub behind them.
 */

/**
 * The area as a bare folder path: no leading or trailing slash, `""` for the
 * root, which is what both `"/"` and an empty field mean.
 *
 * Refuses `..` and `.` segments. They come from settings rather than from an
 * attacker, but a path that climbs out of the area is a path whose deletions
 * land somewhere nobody chose.
 */
export function normalizeArea(area: string | undefined): string {
  const trimmed = (area ?? "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!trimmed) return "";
  const segments = trimmed.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new Error(`"${area}" is not a folder path a site can publish to.`);
  }
  return segments.join("/");
}

/** Whether a branch path lies inside a folder. `""` holds everything. */
export function isWithin(path: string, folder: string): boolean {
  return folder === "" || path === folder || path.startsWith(`${folder}/`);
}

/** A site-relative path placed inside the area. */
export function inArea(area: string, path: string): string {
  return area ? `${area}/${path}` : path;
}

/**
 * The folders inside `area` that another publish has claimed, outermost
 * only: a claim inside a claim is already covered by the outer one.
 *
 * The area's own manifest is not a claim, it is this publish's record.
 */
export function findClaims(paths: Iterable<string>, area: string): string[] {
  const claims: string[] = [];
  for (const path of paths) {
    const folder = manifestFolder(path);
    if (folder === null || folder === area || !isWithin(folder, area)) continue;
    claims.push(folder);
  }
  return outermost(claims);
}

/** The folder a manifest path claims, or null when it is not a manifest. */
function manifestFolder(path: string): string | null {
  if (path === MANIFEST_PATH) return "";
  if (!path.endsWith(`/${MANIFEST_PATH}`)) return null;
  return path.slice(0, -(MANIFEST_PATH.length + 1));
}

function outermost(folders: string[]): string[] {
  const sorted = [...new Set(folders)].sort((a, b) => a.length - b.length);
  const kept: string[] = [];
  for (const folder of sorted) {
    if (!kept.some((outer) => isWithin(folder, outer))) kept.push(folder);
  }
  return kept.sort();
}

/**
 * Every folder on the branch that a publish has claimed, `""` for the root,
 * sorted. Used to say what else lives on a branch, not to decide anything.
 */
export function findPublishes(paths: Iterable<string>): string[] {
  const folders = new Set<string>();
  for (const path of paths) {
    const folder = manifestFolder(path);
    if (folder !== null) folders.add(folder);
  }
  return [...folders].sort();
}

export interface AreaPlan {
  /** Branch paths to delete: in the area, unclaimed, and not in this build. */
  deletions: string[];
  /** Folders inside the area that belong to another publish, left alone. */
  claims: string[];
  /**
   * Files already in the area that this publish did not put there: a folder
   * area holding files but no manifest, or any area whose manifest names
   * another publish. Not empty means the
   * commit must not happen, because those files are somebody else's -- most
   * often the root site's own, when the folder is one the root publishes
   * into, like `assets`. Empty for a root without another publish's
   * manifest, whose rule has not changed: it owns whatever is not claimed.
   */
  foreign: string[];
  /**
   * Branch paths this build would write inside another publish's folder.
   * Not empty means the commit must not happen: writing them would replace
   * that publish's files with this one's.
   */
  intrusions: string[];
}

/**
 * Plans one publish's changes against what the branch holds.
 *
 * `existing` is every file on the branch, as a full recursive listing gives
 * it. `written` is every branch path this publish produces, already placed
 * in its area. Paths outside the area appear in neither result: the commit
 * is made on top of the current tree, so anything not named is kept.
 */
export function planArea(
  existing: Iterable<string>,
  area: string,
  written: Iterable<string>,
  /**
   * The area's manifest is another publish's, so everything in it is that
   * publish's: a publish moved to where another one was.
   */
  ownedByAnother = false,
): AreaPlan {
  const existingPaths = [...existing];
  const claims = findClaims(existingPaths, area);
  const claimed = (path: string) => claims.some((folder) => isWithin(path, folder));

  const writtenSet = new Set(written);
  const intrusions = [...writtenSet].filter(claimed).sort();

  const deletions = existingPaths
    .filter((path) => isWithin(path, area) && !claimed(path) && !writtenSet.has(path))
    .sort();

  const ownManifest = inArea(area, MANIFEST_PATH);
  const foreign =
    ownedByAnother || (area && !existingPaths.includes(ownManifest))
      ? existingPaths.filter((path) => isWithin(path, area) && !claimed(path)).sort()
      : [];

  return { deletions, claims, intrusions, foreign };
}
