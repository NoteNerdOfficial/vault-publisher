/**
 * Which extra publish owns a vault path.
 *
 * On its own, with no imports, because both note selection and HTML
 * selection ask it, and `extraPublish.ts` sits on top of the whole-folders
 * plan that those modules feed: asking from there would be an import cycle.
 */

/** As much of an extra publish as ownership needs. */
export interface OwnedFolder {
  name: string;
  folder: string;
}

/**
 * The extra publish that owns a vault path, or null.
 *
 * Case-insensitive, like every other folder rule here: `Proto/dist` and
 * `proto/dist` are one folder on the filesystems most vaults sit on.
 */
export function ownerOf<T extends OwnedFolder>(path: string, rows: readonly T[]): T | null {
  const target = path.toLowerCase();
  for (const row of rows) {
    const folder = row.folder.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase();
    if (!folder) continue;
    if (target === folder || target.startsWith(`${folder}/`)) return row;
  }
  return null;
}
