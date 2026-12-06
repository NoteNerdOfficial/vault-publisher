/**
 * Publishing the vault into a folder of its site rather than at the root.
 *
 * The build does not change for it. Every link it writes is relative to the
 * site's own root -- a project site already lives at `/<repo>/`, so it has
 * to be -- and a site built for the root works unchanged one folder down.
 * The folder is applied when the files are committed (see `commitFiles`).
 *
 * What does change is the handful of files that only mean something at the
 * root of a Pages site. Those are taken out here and handled by the publish
 * instead, because a copy inside a folder is at best ignored and at worst
 * fights whatever is at the root.
 */

import { GITHUB_COM_API } from "../github/client";

/**
 * Files Pages reads only at the root of the branch.
 *
 * `CNAME` sets the custom domain for the whole repository; one in a folder is
 * ignored, and the domain is the root's to choose. `.nojekyll` switches
 * Jekyll off for the whole branch and only at the root; the publish puts one
 * there when it safely can (see `ensureRootNojekyll`).
 */
const ROOT_ONLY = new Set(["CNAME", ".nojekyll"]);

/**
 * Takes the root-only files out of a build that is going into a folder.
 *
 * In place, like the password lock beside it in the publish, so that every
 * count after this point is about what is actually sent. Returns the paths
 * removed, so the publish can say what it did not write.
 */
export function dropRootOnlyFiles(files: { path: string }[]): string[] {
  const dropped: string[] = [];
  for (let i = files.length - 1; i >= 0; i--) {
    if (ROOT_ONLY.has(files[i].path)) dropped.unshift(...files.splice(i, 1).map((f) => f.path));
  }
  return dropped;
}

/**
 * Where a site folder will be served, or null when that cannot be known
 * from settings alone -- an Enterprise Server's Pages host is its own.
 *
 * Shown under the setting so the address is read before it is published to,
 * not discovered after. The publish itself reports the address Pages gives
 * back, which is the authoritative one.
 */
export function pagesAddress(options: {
  apiBase: string;
  owner: string;
  repo: string;
  domain?: string;
  folder: string;
}): string | null {
  const { owner, repo, folder } = options;
  const tail = folder ? `${folder}/` : "";
  const domain = options.domain?.trim();
  if (domain) return `https://${domain}/${tail}`;
  if (options.apiBase.replace(/\/+$/, "") !== GITHUB_COM_API) return null;
  if (!owner || !repo) return null;
  const host = `${owner.toLowerCase()}.github.io`;
  // The repository named after the host is the user site, served at the
  // root of the host rather than under its own name.
  if (repo.toLowerCase() === host) return `https://${host}/${tail}`;
  return `https://${host}/${repo}/${tail}`;
}
