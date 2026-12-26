import type { SharedConfig } from "../overlay/shared";
import type { SiteLink } from "./extraPublish";
import { App, TFile } from "obsidian";
import { createRenderHost, renderFile } from "../render/renderNote";
import { waitForDataviewIndex } from "../render/settle";
import { withDataviewRefreshSuspended } from "../render/dataviewRefresh";
import { LinkResolver, LinkTarget, rewriteLinks } from "./links";
import { ownerOf } from "./ownedElsewhere";
import { armFrames, frameHtmlEmbeds } from "./htmlEmbed";
import { captureCanvases } from "./canvasImages";
import { hashContent } from "./incremental";

/** Where the build writes each page's content fingerprint. */
export const CHANGES_PATH = "assets/changes.json";
import {
  addHeadingAnchors,
  assignHeadingIds,
  buildPage,
  PageMeta,
  dropRedundantTitleHeading,
  pathToRoot,
  neutralizeMermaidColours,
  prepareCodeBlocks,
  prepareCollapsibleCallouts,
  prepareTables,
  prepareTaskStatuses,
  reviewOverlayAppendix,
  stripFrontmatter,
  OVERLAY_SCRIPT_PATH,
  SITE_SCRIPT_PATH,
} from "./page";
import { CLIENT_SCRIPT } from "./clientScript";
import { overlayBundle } from "../overlay/overlayScript";
import {
  harvestCss,
  harvestToStylesheet,
  materializeMathJaxFonts,
} from "./harvestCss";
import { BasesStats, emptyBasesStats, reemitBases } from "./bases";
import {
  DriftReport,
  DriftSample,
  heapBytes,
  isControlNote,
  summarizeDrift,
} from "./drift";
import {
  countInvalidNesting,
  countLoadingPlaceholders,
  normalizeStaticPluginOutput,
} from "./normalize";
import {
  Leak,
  PrivacyReport,
  emptyPrivacyReport,
  indexUnpublished,
  scanForLeaks,
} from "./privacy";
import {
  AssetStats,
  DEFAULT_MAX_ASSET_BYTES,
  assetSkipReason,
  assetUrl,
  collectAssets,
  emptyAssetStats,
} from "./assets";
import { stabilizeIds, stripDebugAttributes } from "./stableIds";
import {
  Mention,
  OutgoingLinks,
  buildBacklinkIndex,
  relatedNotes,
} from "./backlinks";
import { buildLocalGraph } from "./graph";
import {
  NavNote,
  buildNavTree,
  collectTags,
  formatDay,
  readPin,
  recencyBuckets,
  sortPinned,
} from "./nav";
import { SitePaths, folderSlug } from "./shell";
import {
  LandingInput,
  LandingNote,
  TagLink,
  browseContent,
  exploreContent,
  noteExcerpt,
  overviewContent,
  sitePaths,
  tagPageContent,
  prototypesContent,
  PrototypeCard,
  tagUrls,
  tagsIndexContent,
} from "./landing";
import { noteSource } from "./source";
import {
  DEFAULT_OUTPUT_FOLDERS,
  dependencyRoot,
  isBuildOutput,
  isDependencyPath,
  isHiddenPath,
} from "./outputFolders";
import {
  ExcludeTally,
  excludeTallies,
  isExcluded,
  parseExcludeFolders,
} from "./excludeFolders";
import {
  WholeFolderPlan,
  WholeFolderTally,
  claimsSiteRoot,
  entryFor,
  parseWholeFolders,
  planWholeFolders,
  wholeFolderUrl,
} from "./wholeFolders";
import {
  CompanionContext,
  CompanionRef,
  HtmlFileStats,
  appShellNotice,
  appShellWithoutCode,
  baseHref,
  baseHrefHazard,
  countHtmlFilesBlockedByFlag,
  countHtmlFilesAvailable,
  emptyHtmlFileStats,
  findUnreferencedFiles,
  rootReferenceTargets,
  hasLocalResourceUrl,
  pageTitle,
  planCompanions,
  planHtmlFiles,
  planStylesheetTree,
  selectHtmlFiles,
  urlForVaultFile,
} from "./htmlFiles";
import { stampBlockIds } from "../overlay/anchor";
import { siteCss } from "./theme";
import { readCustomCss, withCustomCss } from "./customCss";
import { PublishFile } from "../github/client";
import { basesCaptureAvailable, basesSourceDeps } from "../render/basesCaptureView";
import { rewriteBasesForCapture } from "./basesSource";

/**
 * Turning a vault into a set of files ready to commit.
 *
 * The order of operations here is the part that matters. Every page must be
 * known before any page is rendered, because link rewriting needs to decide
 * whether a wikilink's target is being published -- and that decision is what
 * separates a working link from a 404, and a private note from a leaked one.
 * So selection happens first and completely, then rendering.
 */

/**
 * What a page's comments are grouped under, which is not the same question
 * in a preview as in a publish.
 *
 * A preview uses the vault path of the note behind the page. That is what
 * lets `importReview` put a comment back beside the writing it is about,
 * and a preview is served from the vault to the person who owns it.
 *
 * A publish uses the page's own URL. The overlay needs a key that is stable
 * across builds and unique per page, and the URL is both -- while a vault
 * path in a published page would hand every reader of the site the vault's
 * folder names, which is the class of leak `privacy.ts` exists to prevent
 * and the reason the overlay was preview-only until now.
 *
 * A function, and exported, so the guarantee has a test of its own rather
 * than living in a ternary inside a loop no test reaches.
 */
export function overlayKey(
  overlay: { published?: boolean; keyPrefix?: string },
  url: string,
  sourcePath: string,
): string {
  return overlay.published ? `${overlay.keyPrefix ?? ""}${url}` : sourcePath;
}

/**
 * What an as-is page is published as: the author's file, plus whatever of
 * ours was asked for, appended after it.
 *
 * Two things can be appended, each between `osp-review` comments so a diff
 * shows exactly what was added:
 *
 *   - **The review overlay**, whenever the build carries `reviewOverlay`.
 *     That is every preview with the overlay on, *and* every publish with
 *     "Include in the published site" on: a prototype is reviewed like any
 *     other page, which is most of why anyone publishes one. On a publish
 *     the comment key is the page's URL (`overlayKey`), because the meta
 *     is readable by every visitor and the vault path must not be in it.
 *     `stamp` is set because no render pass stamped this document's
 *     blocks, so the overlay does it in the browser from the same
 *     content-derived hash.
 *   - **The blank-app explanation**, on a preview only (`previewBuild`),
 *     for a framework shell with no script. A publish never gets it.
 *
 * So "byte for byte" means: with the published overlay off, the file is
 * the vault's file exactly; with it on, the file is the vault's file
 * followed by one delimited block. Nothing is ever inserted *into* the
 * author's markup -- see `reviewOverlayAppendix` for why appending is the
 * only safe place.
 */
export function asIsPageContent(
  html: string,
  target: { url: string; sourcePath: string },
  config: Pick<SiteConfig, "reviewOverlay" | "previewBuild" | "siteName">,
): string {
  const overlay = config.reviewOverlay;
  const withOverlay = overlay
    ? html +
      reviewOverlayAppendix({
        sourcePath: overlayKey(overlay, target.url, target.sourcePath),
        url: target.url,
        siteName: config.siteName,
        reviewer: overlay.reviewer,
        tracker: overlay.tracker,
        stamp: true,
        comments: overlay.comments !== false,
        published: overlay.published,
        contact: overlay.contact,
        autoReopen: overlay.autoReopen,
        shared: overlay.shared,
      })
    : html;

  const shellRoot = appShellWithoutCode(html);
  return config.previewBuild && shellRoot
    ? withOverlay +
        `\n<!-- osp-review:start -- added by the publisher; not in the source file -->\n` +
        appShellNotice(shellRoot, target.sourcePath) +
        `\n<!-- osp-review:end -->\n`
    : withOverlay;
}

export interface SiteConfig {
  siteName: string;
  /**
   * Which notes to publish: a folder path, `""` for the whole vault, or
   * `null` for "the user has not chosen yet".
   *
   * The three-way distinction is the point. A publisher whose scope defaults
   * to a folder name publishes nothing when that folder does not exist, and
   * one that defaults to the whole vault publishes every private note in it
   * on the first run. Neither default is safe, so there is no default: `null`
   * means unchosen, and `isScopeChosen` is what the callers and the first-run
   * checklist both ask before anything is built.
   */
  folder: string | null;
  /** When set, a note must also have this frontmatter key set to true. */
  requireFrontmatterFlag: string | null;
  /**
   * Folders to leave out of whatever the scope took in, as vault paths.
   *
   * The subtraction the scope cannot express: publish the whole vault except
   * these three folders. Applied at every scope rather than only to a vault
   * published whole, because a folder with a private subfolder in it is the
   * same problem one level down.
   *
   * Applied after the scope and before anything else, and it beats the scope
   * where the two contradict each other -- an entry that contains the scope
   * publishes nothing, which is what it says. See `excludeFolders.ts`, and
   * note that this is a blacklist: `requireFrontmatterFlag` is the setting
   * that fails safe.
   */
  excludeFolders?: string[];
  /**
   * Publish the vault's own `.html` files, exactly as they are.
   *
   * Off by default, and that default is the point rather than caution. A
   * vault scoped to the whole vault is a common setup, and vaults are full
   * of HTML nobody wrote as a web page: saved articles, a plugin's bundled
   * help, an export somebody made once. Selection has never looked at
   * anything but Markdown, so turning this on silently would publish all of
   * it on the next build, and the user would find out from the live site.
   *
   * On, an HTML file in scope publishes byte for byte at its own path, with
   * the files it references carried beside it. See `htmlFiles.ts`.
   */
  publishHtmlFiles?: boolean;
  /**
   * Folders to publish entire, as vault paths, one per line in the setting.
   *
   * The answer to a built application, whose lazily loaded chunks are named
   * nowhere a build can read them. Everything else here travels because
   * something referenced it; a folder named here travels because it was
   * named. See `wholeFolders.ts` for what that does and does not relax --
   * in short, it changes what is found, never what is refused.
   *
   * Empty or unset means none, which is every site built before this
   * existed.
   */
  publishWholeFolders?: { folder: string; at?: string }[];
  /**
   * Folders holding this build's own output, which are never its input.
   *
   * The preview is written into the vault as HTML, so without this the next
   * build selects the last preview and publishes it inside the new site.
   * Notes were immune by accident -- `getMarkdownFiles()` cannot see an HTML
   * file -- and `publishHtmlFiles` is what removes that immunity.
   *
   * The caller owns these names because the caller is what writes to them.
   * `DEFAULT_OUTPUT_FOLDERS` covers a caller that forgets.
   */
  outputFolders?: string[];
  /**
   * Vault folders inside this site's that another site of the same publish
   * builds. Left out of this site whatever the scope says; see
   * `extraPublish.ts`. `at` is where that site lands, for the report.
   */
  publishedElsewhere?: Array<{ folder: string; at: string }>;
  /**
   * The pages other sites of the same publish put on the branch, at URLs
   * already relative to the root of this one (`urlBetweenSites`). A link
   * from a note here to a note there goes to it; `asIs` marks a page
   * published as it is, which an embed frames.
   */
  elsewhereTargets?: Array<LinkTarget & { asIs: boolean }>;
  /**
   * Every site of the same preview, this one included, for the top of the
   * file tree. Absent for a publish, and for a preview of one site, which
   * list none. See `siteLinks`.
   */
  sites?: SiteLink[];
  /** Theme name from themes.ts. Falls back to the default when unknown. */
  theme?: string;
  /**
   * Which mode the site opens in: "light", "dark", or absent to follow the
   * visitor's own system preference, which is what every site did before
   * this setting existed and is still the default.
   *
   * Emitted as `data-theme` on `<html>` by `buildPage`, so it holds with
   * scripting off as well as on, and a reader who works the switch still
   * wins -- `THEME_BOOT` overwrites the attribute from `localStorage`
   * before the first paint, and only a reader can put anything there.
   */
  startTheme?: "light" | "dark";
  /**
   * A stylesheet of the author's own, as a vault path, appended to the
   * site's.
   *
   * Unset means none, which is what every site built before this existed
   * had. The whole mechanism is one join in `customCss.ts`: the file's
   * contents go on the end of `assets/site.css`, so a `:root` block in it
   * redeclaring `--osp-link` or `--osp-font-body` beats the theme's, and no
   * rule anywhere else has to know the file exists.
   *
   * Read through the vault adapter rather than the file index, so a
   * stylesheet kept in a hidden folder -- `.obsidian/snippets/`, where
   * somebody who already writes CSS for Obsidian would reasonably put it --
   * is reachable too.
   */
  customCssPath?: string;
  /**
   * Address of the repository the site came from, for a link in the bar.
   *
   * Absent means no link, which is the default. It arrives resolved: the
   * switch, the typed address and the fall back to the repository the site
   * publishes to are all settled by `sourceLink.ts` before a build starts,
   * because two of the three are questions about settings this module is
   * deliberately not given -- the publish target and its API host.
   */
  sourceUrl?: string;
  /**
   * The note to publish as the homepage, as a vault path.
   *
   * Empty or unset means: the vault's own `README.md` if it is being
   * published, then `index.md`, then `Home.md`, and failing all three a
   * generated overview. A note used as the homepage is published *at*
   * `index.html` rather than at its own URL, so every link to it -- wikilinks,
   * backlinks, the tree, the graph -- points at the front page rather than at
   * a second copy of it.
   */
  homeNote?: string;
  /** Frontmatter key holding a note's own edit date. Defaults to `updated`. */
  updatedProperty?: string;
  /**
   * Frontmatter key marking a note as one to start from, and optionally
   * where it goes. Defaults to `pinned`. See `readPin` for what the value
   * may say: `true` for a place in the list, a positive number for a place
   * in the running order.
   *
   * Deliberately not Obsidian's bookmarks: those are reached through an
   * internal API, they hold folders and saved searches as well as notes, and
   * they can name notes that are not being published -- which would put a
   * private note's title on a public page, the leak `privacy.ts` exists to
   * catch.
   */
  pinnedProperty?: string;
  /** Now, injectable so a build is reproducible in a test. */
  now?: Date;
  /**
   * Custom domain for the published site, written to a CNAME file.
   *
   * GitHub Pages reads the domain from a file in the branch, not from the
   * repository settings alone, and a publish that sends a complete tree
   * without it would silently un-set a domain the user had configured in the
   * web UI. So once it is set here it is written on every publish.
   */
  customDomain?: string;
  /**
   * Refuse to publish when a page contains content from an unpublished note.
   *
   * Off by default, and that default is a judgement call rather than an
   * obvious one. A query that reaches across the whole vault is a normal and
   * wanted thing -- an index page is exactly that -- so refusing by default
   * would block the first publish of many ordinary vaults with an error the
   * user cannot act on. Instead the leak is always reported, by note, and a
   * vault that holds anything genuinely private can turn this on.
   */
  failOnPrivacyLeak?: boolean;
  /**
   * Refuse to publish when a Bases view is showing fewer rows than it found.
   *
   * Off by default, and for the same reason as the setting above: Bases only
   * builds the rows it is currently showing, so a view of any length arrives
   * short, and refusing by default meant one long base blocked an entire
   * site. The gap is now stated on the page itself, which is the honest
   * minimum. Turn this on to go back to refusing.
   */
  failOnTruncatedBase?: boolean;
  /**
   * Add the review overlay to every note page, and stamp block anchors.
   *
   * A preview-only setting, and the only one here whose default being wrong
   * would leak rather than merely annoy: the overlay carries each page's
   * vault path so an imported comment can find the note it is about, and a
   * published page carrying that would hand a reader the vault's folder
   * structure.
   *
   * So `publish()` does not thread this through at all rather than passing it
   * as false, `buildToPreview()` is the only caller that sets it, and
   * `page.test.ts` holds the test that a page built without it carries no
   * trace of either the overlay or the path.
   */
  /**
   * This build is going to the preview folder rather than to a publish.
   *
   * Separate from `reviewOverlay` on purpose, though both are preview-only
   * and both are set by the same caller. The overlay is a *feature* the user
   * switches off when they do not want to leave comments; whether a build is
   * a preview is a fact about the build. Folding the first into the second
   * would mean a preview with commenting turned off quietly lost the
   * diagnostics below, which is the configuration somebody reading their own
   * site is most likely to be in.
   *
   * It must never be set by `publish()`. What it gates is content added to a
   * page that as-is publishing otherwise copies byte for byte.
   */
  previewBuild?: boolean;
  reviewOverlay?: {
    /** Prefills the comment author in the overlay. */
    reviewer?: string;
    /**
     * Name of the tracker a comment can be filed in, e.g. "GitHub".
     *
     * Absent means no Send action at all, which is the normal case. It is a
     * name rather than a flag because the only thing the page does with it is
     * put it in a menu label, and a page that knew which provider it was
     * talking to would be a page that had to be taught about the next one.
     */
    tracker?: string;
    /**
     * This is a published build, not a preview.
     *
     * It changes one thing and it matters: the key a comment is grouped
     * under becomes the page's own public URL instead of the vault path of
     * the note behind it. A published page carrying `notes/Clients/Acme Q3.md`
     * would hand every reader of the site the vault's folder structure,
     * which is the reason the overlay was preview-only until now.
     *
     * The cost is that a review exported from a published page names pages
     * rather than notes, so `importReview` links it to the page it was left
     * on rather than to the note that produced it.
     */
    published?: boolean;
    /**
     * Put before a published page's URL in its comment key: an added
     * folder's site path and a slash, so its `index.html` and the main
     * site's are two pages to the overlay, not one. Empty for the main site,
     * whose keys stay what they were.
     */
    keyPrefix?: string;
    /**
     * Whether a reader of this build may write comments.
     *
     * Defaults to true, which is what a preview is. A published build sets
     * it from a setting that is off until somebody turns it on.
     */
    comments?: boolean;
    /**
     * Where a reader should send a review they exported.
     *
     * Only useful on a published build, where there is no plugin to sync
     * to and a file is the only way back to whoever owns the site.
     */
    contact?: string;
    /**
     * Make the tap that opened a shut sheet or popup when its comment is
     * opened, instead of offering it as a Reopen button. A setting.
     */
    autoReopen?: boolean;
    /**
     * The public repository whose issues hold this site's shared comments,
     * when sharing is on. A reader posts through GitHub's own form and every
     * visitor's overlay reads the issues back. See `overlay/shared.ts`.
     */
    shared?: SharedConfig;
  };
  /**
   * Largest single attachment to publish, in bytes. Defaults to 25 MiB.
   *
   * A vault can hold a 4 GB screen recording, and nothing stopped one from
   * being read into memory, base64-encoded and pushed at the Git Data API --
   * which would fail the whole publish slowly and opaquely, after everything
   * else had succeeded. Over the ceiling the file is skipped and reported, so
   * the rest of the site still publishes.
   */
  maxAssetBytes?: number;
  /**
   * Suspend Dataview's periodic refresh while rendering.
   *
   * Measured on 300 notes and the result is: no detectable effect. The run
   * with it on fell between two runs with it off (125s, against 58s and
   * 135s with identical configuration), and every per-type number did the
   * same. An earlier reading of this as "a clear loss" was wrong: it came
   * from one sample each side, and run-to-run variance here is larger than
   * the effect being measured. Bases alone moved 20x between two runs that
   * changed nothing.
   *
   * Left off. Two attempts to make Dataview more convenient to photograph by
   * reaching into its scheduling have now produced one clear loss (a 300ms
   * inter-note delay, 49.7s to 283s) and one result indistinguishable from
   * noise. What actually worked was leaving other plugins alone and getting
   * better at recognising when their output is finished.
   */
  suspendDataviewRefresh?: boolean;
  /**
   * Pause between notes, in ms. Defaults to none.
   *
   * This exists as a monument to a wrong answer. Rendering back to back
   * appeared to break dataviewjs: the same note built in 989ms alone and
   * timed out at 21s with 13 unfilled cells as one of seven. An idle pause
   * was the obvious fix and it made things worse -- 49.7s to 283s, with a
   * second note failing too.
   *
   * Neither number meant anything. In a clean vault the same seven notes
   * build in 1,690ms and dataviewjs renders in 24ms with nothing pending.
   * The failure was never batching; it was a vault degraded by roughly
   * fifteen plugin reloads, which slowed a plain prose note from 886ms to
   * 6,989ms in the same run.
   *
   * Kept, set to zero, because a 500-note publish is itself a long session
   * and may yet reproduce the degradation honestly.
   */
  interNoteDelayMs?: number;
}

export interface PageResult {
  sourcePath: string;
  url: string;
  title: string;
  /** Links pointing at notes that are not published. */
  unresolvedTargets: string[];
  /** Blocks that rendered a permission prompt instead of content. */
  guarded: number;
  /** Blocks that rendered an error instead of content. */
  errored: number;
  renderMs: number;
  totalMs: number;
  /** Elements still unfilled when the page was serialized. Informative on its
   * own: Bases renders a genuinely empty property value as an empty span, so
   * a non-zero count is not by itself a fault. */
  pending: number;
  /**
   * True only when the wait *ran out* with placeholders outstanding.
   *
   * The distinction matters. A settle that ended because the placeholder
   * count stopped changing has found elements that are legitimately empty and
   * will never fill. A settle that ended at the timeout with placeholders
   * left has given up on content that was still arriving, which is the case
   * that must not publish.
   */
  incomplete: boolean;
  /** What was still unfinished when an incomplete page gave up, else null. */
  incompleteReason: string | null;
  /** What re-emitting the note's Bases views did. */
  bases: BasesStats;
  /** Content from unpublished notes found on this page. */
  privacy: PrivacyReport;
  /** Images and other media the page referenced. */
  assets: AssetStats;
  /** How the settle wait ended. "timeout" and "quiet" are the slow paths. */
  settleReason: string;
}

/** One added folder inside this site's, as one build saw it. */
export interface ElsewhereTally {
  folder: string;
  /** Its site folder, `""` for the root. */
  at: string;
  /** Vault files in its folder, all of them left out of this site. */
  leftOut: number;
}

export interface BuildResult {
  files: PublishFile[];
  pages: PageResult[];
  /** Notes selected but skipped, with the reason. */
  skipped: { path: string; reason: string }[];
  totalMs: number;
  /** Serialized output a browser would rearrange. Must be zero. */
  invalidNesting: number;
  /**
   * Blocks that serialized still showing a plugin's loading placeholder.
   * Must be zero: three of these reached a live site as "Loading...".
   */
  loadingPlaceholders: number;
  /** Pages that serialized with unfilled content. Must be zero. */
  incompletePages: number;
  /**
   * The pages behind each of the three counts above, so an abort can name
   * them rather than give only a count.
   * Incomplete pages carry the reason as "path: reason".
   */
  culprits: {
    invalidNesting: string[];
    loadingPlaceholders: string[];
    incomplete: string[];
  };
  /**
   * Bases views whose rows did not all reach the page, as "name: emitted/total".
   *
   * Bases virtualizes its grid, so a base with more rows than the render host
   * is tall can have only the visible ones in the DOM. Publishing that would
   * silently truncate a table, which is why it is counted at the top level
   * rather than left in a per-page field.
   */
  basesTruncated: string[];
  /**
   * Bases views of a type we do not re-emit, as "path name (type)". Each is
   * published as a note saying it cannot be shown, not as raw app DOM.
   */
  basesUnhandled: string[];
  /** Every unpublished note whose content reached a page, with where. */
  privacyLeaks: (Leak & { page: string })[];
  /**
   * The author's own stylesheet, when one was named and read.
   *
   * Null covers both "none configured" and "configured but unreadable", and
   * the second of those also puts a line in `skipped` -- a stylesheet that
   * did not load looks exactly like one whose rules do not work, and the
   * difference is not something anyone should have to guess at.
   */
  customCss: { path: string; bytes: number } | null;
  /** Media files copied into the site. */
  assetsPublished: number;
  /** Total bytes of media, so a publish can say what it is uploading. */
  assetBytes: number;
  /** References that looked like vault media but could not be resolved. */
  assetsUnresolved: string[];
  /** What publishing the vault's own HTML files did. */
  htmlFiles: HtmlFileStats;
  /**
   * HTML files the scope matched that a frontmatter flag excluded.
   *
   * Zero unless `publishHtmlFiles` is on with a flag set, which is the one
   * configuration where the toggle is on and publishes nothing. An HTML file
   * cannot carry frontmatter, so it cannot pass the gate; saying so is the
   * difference between a rule and a bug.
   */
  htmlFilesBlockedByFlag: number;
  /**
   * HTML files the scope holds while `publishHtmlFiles` is off.
   *
   * Zero when the toggle is on. Non-zero means the vault has pages that
   * would publish and a setting is the only reason they did not.
   */
  htmlFilesNotEnabled: number;
  /**
   * Each added folder inside this site's, which another site of the same
   * publish builds: what of the vault it kept out of this one.
   */
  elsewhere: ElsewhereTally[];
  /**
   * What each excluded folder kept out of this build, in the order written.
   *
   * Empty when nothing is excluded. An entry with a count of zero is the one
   * worth reading: it is a path that excluded nothing, which is usually a
   * typo in a setting whose whole job is keeping things out, and which has
   * no other way of announcing itself.
   */
  excluded: ExcludeTally[];
  /**
   * Installed dependencies the build skipped, as folders and a file count.
   *
   * Zero files on every vault that has none, which is most of them. The
   * report says it when there is something to say and nothing when there is
   * not -- but it has to be able to say it, because this is the one rule
   * here that keeps out files somebody put in the vault on purpose.
   */
  dependencies: DependencyTally;
  /**
   * What each folder published whole came to, and what that weighed.
   *
   * An empty list on every site that names none. An entry with a count of
   * zero is the one worth reading: it is a path that matched nothing, which
   * is a typo that would otherwise look exactly like a folder that was
   * published and happened to be empty.
   */
  wholeFolders: WholeFolderTally[];
  /**
   * Files carried because their folder was published whole.
   *
   * The non-page files only, and counted as they were read rather than as
   * they were planned. A page in one of these folders is published through
   * the as-is path like any other, so it is in `htmlFiles.published`; each
   * entry's own tally counts both, which is why this number is smaller than
   * the tallies add up to.
   */
  wholeFolderFiles: number;
  /** What those weighed, which is the number to know before a push. */
  wholeFolderBytes: number;
  /**
   * Whether the build got slower as it ran, measured from control notes.
   *
   * Null when the vault has none. A build without controls is not proof that
   * nothing degraded, only that nothing was watching.
   */
  drift: DriftReport | null;
  /**
   * How many notes the scope matched, before any of them were rendered.
   *
   * Separate from `pages.length`, which counts what survived rendering. The
   * difference is the whole question when a build comes back empty: a filter
   * that matched nothing is a misconfiguration, while a filter that matched
   * three hundred notes that all failed to render is a fault. A publish
   * sends a complete tree, so publishing an empty build would not publish
   * nothing -- it would delete the site.
   */
  selectedCount: number;
}

/**
 * True once the user has said what to publish.
 *
 * A frontmatter flag is a scope in its own right -- "every note marked
 * `publish: true`, wherever it lives" is a complete answer -- so it satisfies
 * this on its own even while the folder is unchosen.
 */
export function isScopeChosen(
  site: Pick<SiteConfig, "folder" | "requireFrontmatterFlag">,
): boolean {
  return site.folder !== null || Boolean(site.requireFrontmatterFlag);
}

/** Vault path to published URL. Keeps folder structure, swaps the extension. */
export function urlForNote(sourcePath: string, folder: string | null): string {
  const relative =
    folder && sourcePath.startsWith(`${folder}/`)
      ? sourcePath.slice(folder.length + 1)
      : sourcePath;
  return relative.replace(/\.md$/i, ".html");
}

/**
 * Names a vault will have used for its front page, in the order a reader
 * would expect them to win. Matched case-insensitively, since a vault may
 * hold `readme.md` or `README.md` and neither is more correct.
 */
const HOME_CANDIDATES = ["readme.md", "index.md", "home.md"];

export interface HomeNote {
  /** Vault path of the note to publish as the homepage, or null. */
  path: string | null;
  /**
   * A homepage the user named that no published note matches.
   *
   * Reported rather than ignored: a typo here is silent otherwise -- the
   * build falls back to the README and the user is left looking at a page
   * they thought they had replaced.
   */
  unresolved: string | null;
}

/**
 * Which note is the homepage.
 *
 * The setting wins, then the vault's own front page by convention, and a
 * vault with neither gets the generated overview. Only notes being published
 * are considered: a README outside the scope is not the site's homepage, and
 * publishing it because it is called README would publish a note the user
 * excluded.
 */
export function resolveHomeNote(
  selected: Array<{ path: string }>,
  config: Pick<SiteConfig, "folder" | "homeNote">,
): HomeNote {
  const scope = config.folder ?? "";
  const named = config.homeNote?.trim().replace(/^\/+|\/+$/g, "");

  if (named) {
    const forms = [named, /\.md$/i.test(named) ? named : `${named}.md`];
    const keys = new Set(
      [...forms, ...(scope ? forms.map((form) => `${scope}/${form}`) : [])].map(
        (form) => form.toLowerCase(),
      ),
    );
    const hit = selected.find((file) => keys.has(file.path.toLowerCase()));
    if (hit) return { path: hit.path, unresolved: null };
  }

  // A front page is one at the top of what is being published. A `README.md`
  // three folders down is documentation for that folder, not for the site.
  const top = selected.filter((file) => {
    const relative =
      scope && file.path.startsWith(`${scope}/`)
        ? file.path.slice(scope.length + 1)
        : file.path;
    return !relative.includes("/");
  });

  for (const candidate of HOME_CANDIDATES) {
    const hit = top.find(
      (file) => (file.path.split("/").pop() ?? "").toLowerCase() === candidate,
    );
    if (hit) return { path: hit.path, unresolved: named ?? null };
  }

  return { path: null, unresolved: named ?? null };
}

/**
 * Which notes and pages a site publishes, and at which URLs, without
 * rendering anything.
 *
 * The first half of `buildSite`, on its own so that one site of a publish
 * can learn where another site's pages are -- its links into the other
 * go there -- without building it. One function, so the answer here and
 * the one the build acts on cannot drift apart.
 */
export function planSite(app: App, config: SiteConfig) {
  const selected = selectNotes(app, config);
  const home = resolveHomeNote(selected, config);
  // The vault's own pages, which take no part in rendering: they are already
  // pages. Selected here so their URLs are known before anything claims one.
  const htmlByToggle = selectHtmlFiles(app, config);

  /**
   * Where a note is published.
   *
   * The homepage note goes to `index.html` and nowhere else, so there is one
   * copy of it and every link to it -- wikilink, backlink, tree row, graph
   * node -- resolves to the front page.
   *
   * The second branch is a collision that used to be a silent overwrite: a
   * vault holding `index.md` at its root published it to `index.html` and then
   * wrote the generated index over the top of it. Now `index.md` is a
   * homepage candidate, and when something else has already claimed the front
   * page it keeps its content at a name that is still its own.
   */
  const urlFor = (path: string): string => {
    // A folder published *at the root of the site* is somebody saying what
    // the front page is, in the most explicit way the settings allow, so it
    // takes `index.html` and the note that would have had it keeps its
    // content at the name a non-home note landing there has always been
    // given. This is the one place a note does not win a collision, and it
    // loses to an instruction rather than to another file that happened to
    // be there.
    if (home.path === path) return appClaimsHome ? "index-note.html" : "index.html";
    const url = urlForNote(path, config.folder);
    return url.toLowerCase() === "index.html" ? "index-note.html" : url;
  };

  /*
   * The folders published whole, read before the notes are given their
   * URLs: one published at the root of the site takes `index.html`, and
   * `urlFor` has to know that while it is deciding where the homepage note
   * goes.
   */
  const wholeEntries = parseWholeFolders(config.publishWholeFolders);
  const elsewhere = config.publishedElsewhere ?? [];
  const vaultFiles = wholeEntries.length || elsewhere.length
    ? app.vault
        .getFiles()
        .map((file) => ({ path: file.path, size: file.stat?.size ?? 0 }))
    : [];
  const appClaimsHome = claimsSiteRoot(vaultFiles, wholeEntries, config.folder);

  const targets: LinkTarget[] = selected.map((file) => ({
    sourcePath: file.path,
    url: urlFor(file.path),
  }));
  /**
   * What those folders actually publish, now that the notes have URLs.
   *
   * Planned here because a file in one can lose a collision to a note's
   * page, which is what `targets` has just settled, and because its own
   * pages have to join the as-is selection before anything is planned
   * against a URL.
   *
   * Without a destination, a file here cannot collide with an as-is page or
   * a companion: all three derive their URL from the vault path the same
   * way, so two of them at one URL are one file, deduplicated rather than
   * refused. A destination is what makes that collidable, which is why
   * `claimedBy` is given the notes and why `planHtmlFiles` is given the
   * overrides below.
   */
  const noteUrls = new Map(
    targets.map((target) => [target.url.toLowerCase(), target.sourcePath]),
  );
  const wholePlan: WholeFolderPlan = planWholeFolders(vaultFiles, {
    entries: wholeEntries,
    folder: config.folder,
    excluded: parseExcludeFolders(config.excludeFolders),
    outputFolders: config.outputFolders ?? DEFAULT_OUTPUT_FOLDERS,
    maxBytes: config.maxAssetBytes ?? DEFAULT_MAX_ASSET_BYTES,
    tooBigReason: assetSkipReason,
    claimedBy: (url) => noteUrls.get(url.toLowerCase()) ?? null,
    ownedElsewhere: (path) => ownerOf(path, elsewhere) !== null,
  });
  /**
   * Every page going out as-is: the ones the toggle selected, and the ones
   * that are in a folder published whole.
   *
   * Unioned rather than handled separately so that one plan decides every
   * URL. A page is a page however it was found, and a collision between two
   * of them has to be settled in one place.
   */
  const htmlSelected = [...htmlByToggle];
  const seenHtml = new Set(htmlByToggle.map((file) => file.path));
  for (const path of wholePlan.pages) {
    if (seenHtml.has(path)) continue;
    const file = app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) continue;
    seenHtml.add(path);
    htmlSelected.push(file);
  }
  htmlSelected.sort((a, b) => a.path.localeCompare(b.path));

  /**
   * The vault's HTML files, and where each one lands.
   *
   * Planned against the notes' URLs rather than beside them, because a
   * collision has to be decided by something: a note's page wins, and the
   * HTML file is reported rather than published over it.
   */
  /*
   * Where a page in a folder published whole lands, when that folder was
   * given a destination. Keyed by vault path, and empty for every site that
   * names no destination -- in which case the planner works it out from the
   * vault path exactly as it always has.
   */
  const wholeUrls = new Map<string, string>();
  for (const page of wholePlan.pages) {
    const entry = entryFor(page, wholeEntries);
    if (!entry || entry.at === null) continue;
    wholeUrls.set(page, wholeFolderUrl(page, entry, config.folder));
  }

  const htmlPlan = planHtmlFiles(
    htmlSelected,
    config.folder,
    targets.map((t) => t.url),
    wholeUrls,
  );
  const htmlByPath = new Map(htmlSelected.map((file) => [file.path, file]));
  return { selected, home, htmlByToggle, urlFor, wholeEntries, elsewhere, vaultFiles, appClaimsHome, targets, noteUrls, wholePlan, htmlSelected, wholeUrls, htmlPlan, htmlByPath };
}

/**
 * The pages a site publishes, with the vault file behind each and its URL
 * from the root of that site: what another site of the same publish links
 * to. Notes and as-is pages both, told apart by `asIs`.
 */
export function siteLinkTargets(
  app: App,
  config: SiteConfig,
): Array<LinkTarget & { asIs: boolean }> {
  const { targets, htmlPlan } = planSite(app, config);
  return [
    ...targets.map((target) => ({ ...target, asIs: false })),
    ...htmlPlan.targets.map((target) => ({
      sourcePath: target.sourcePath,
      url: target.url,
      asIs: true,
    })),
  ];
}

export async function buildSite(
  app: App,
  config: SiteConfig,
  onProgress?: (done: number, total: number, path: string) => void,
): Promise<BuildResult> {
  const started = performance.now();

  // Dataview answers from its own index. Rendering before it is ready yields
  // empty tables that look like legitimately empty results, which would
  // publish over good content without any error to notice.
  await waitForDataviewIndex(app as never);

  const { selected, home, htmlByToggle, urlFor, wholeEntries, elsewhere, vaultFiles, appClaimsHome, targets, noteUrls, wholePlan, htmlSelected, wholeUrls, htmlPlan, htmlByPath } = planSite(app, config);

  /**
   * Each as-is page's text, read before anything needs it.
   *
   * Read here rather than in the publishing loop further down, for two
   * reasons that both come back to the vault panel. The tree is built before
   * that loop runs and it needs every row's label, which for one of these
   * pages is its own `<title>`. And a page that cannot be read must not get
   * a row: the loop reports the failure and publishes nothing, so a row
   * written in advance would point at a file that was never written -- a
   * dead link in the one place that is meant to prove the page is there.
   *
   * So the read happens once, up front, and a page that fails it is out of
   * both the tree and the site. `cachedRead` means the text is the vault's
   * own copy rather than a fresh read per use.
   */
  const htmlContent = new Map<string, string>();
  // Held separately only because `skipped` is declared below this: folded
  // into it where it is built, so a read failure is reported identically to
  // one the loop itself would have caught.
  const skippedHtmlReads: { path: string; reason: string }[] = [];
  for (const target of htmlPlan.targets) {
    const file = htmlByPath.get(target.sourcePath);
    if (!file) continue;
    try {
      htmlContent.set(target.sourcePath, await app.vault.cachedRead(file));
    } catch (error) {
      skippedHtmlReads.push({
        path: target.sourcePath,
        reason: `could not read HTML file: ${error instanceof Error ? error.message : error}`,
      });
    }
  }

  /**
   * The vault's own pages, as the file tree sees them.
   *
   * Only the tree: `navNotes` below stays the rendered notes alone, because
   * every other thing built from it -- recency, the pinned list, the note
   * count, the tag pages, the graph -- is a claim about a note. See `asIs`
   * on `NavNote`.
   */
  // Every page that was read, listed or not: an unlisted page is still
  // embedded and linked by title. The tree, search and the prototypes page
  // take only the listed ones, below.
  const asIsPages: NavNote[] = htmlPlan.targets
    .filter((target) => htmlContent.has(target.sourcePath))
    .map((target) => {
      const slash = target.url.lastIndexOf("/");
      return {
        url: target.url,
        title: pageTitle(
          htmlContent.get(target.sourcePath) ?? "",
          target.sourcePath,
        ),
        folder: slash === -1 ? "" : target.url.slice(0, slash),
        updated: null,
        pinned: false,
        asIs: true,
      };
    });
  const unlistedPages = new Set(
    htmlPlan.targets
      .filter((target) => entryFor(target.sourcePath, wholeEntries)?.unlisted)
      .map((target) => target.url),
  );
  const htmlNavNotes = asIsPages.filter((page) => !unlistedPages.has(page.url));

  // Both kinds of page go into the resolver, so `[[chart.html]]` in a note
  // becomes a working link instead of the dead span it used to be. Nothing
  // in `LinkResolver` needed teaching: it strips `.md` and nothing else, so
  // an HTML file's key is its name with the extension still on it, which is
  // exactly how Obsidian writes a link to a file that is not a note.
  //
  // The pages other sites of the same publish put on the branch go in too,
  // at their addresses there, so a note linking to a note in an added folder
  // still links to it once that folder is a site of its own.
  const elsewhereTargets = new Map(
    (config.elsewhereTargets ?? []).map((target) => [target.url, target]),
  );
  const resolver = new LinkResolver([
    ...targets,
    ...htmlPlan.targets,
    ...elsewhereTargets.values(),
  ]);
  // What `frameHtmlEmbeds` asks of a resolved embed: is it a page published
  // as-is, and what is it called. Only pages whose file was read are here,
  // which is the same test that put them in the tree. Another site's as-is
  // page is framed too, titled by its file name: it is not read here.
  const asIsTitles = new Map(asIsPages.map((page) => [page.url, page.title]));
  const isFramable = (url: string) =>
    asIsTitles.has(url) || elsewhereTargets.get(url)?.asIs === true;

  // Everything in the vault that is *not* being published, by name, so a
  // query result can be recognised as belonging to a note the reader was
  // never meant to see.
  // Notes another site of the same publish puts out are published too, so
  // a query listing one is no leak.
  const published = new Set([
    ...selected.map((file) => file.path),
    ...[...elsewhereTargets.values()].map((target) => target.sourcePath),
  ]);
  const unpublishedByName = new Map<string, string>();
  for (const file of app.vault.getMarkdownFiles()) {
    if (published.has(file.path)) continue;
    /*
     * A package's `README` is not a private note, and this index is a list
     * of names that must not leak. Left in, `node_modules` filled it with
     * hundreds of entries -- `readme`, `changelog`, `license`, and every
     * package name -- and the privacy scan then flagged any page that
     * happened to use one of those words as having leaked an unpublished
     * note. A check that cries wolf a hundred times is a check nobody
     * reads, which is the real cost.
     */
    if (isDependencyPath(file.path, config.folder)) continue;
    unpublishedByName.set(file.basename.toLowerCase(), file.path);
  }
  // Compiled once here, not once per page: see `indexUnpublished`.
  const unpublished = indexUnpublished(unpublishedByName);

  const files: PublishFile[] = [];
  const pages: PageResult[] = [];
  const skipped: { path: string; reason: string }[] = [
    ...htmlPlan.collisions,
    ...skippedHtmlReads,
    // Reported file by file, because a folder published *whole* that quietly
    // left something out would be the worst of both arrangements.
    ...wholePlan.skipped,
  ];

  /**
   * Rendered notes, held until the whole site is known.
   *
   * A page cannot be assembled while it is being rendered any more: its rail
   * shows what links *to* it, and that is only knowable once every other note
   * has been through the rewriter. So rendering fills this, and the pages are
   * built afterwards, in one pass.
   */
  const rendered: Array<{
    url: string;
    title: string;
    html: string;
    headings: ReturnType<typeof assignHeadingIds>;
    outgoing: Array<{ url: string; context: string }>;
    nav: NavNote;
    tags: string[];
    /** The note's Markdown, as markdown mode is allowed to show it. */
    source: string;
    /** Vault path, for the review overlay. Never reaches a published page. */
    sourcePath: string;
  }> = [];
  const driftSamples: DriftSample[] = [];

  // Media is deduplicated across the whole site: one picture used by forty
  // notes is uploaded once.
  const wantedAssets = new Map<string, TFile>();
  const oversizedAssets = new Map<string, string>();
  // Pictures plugins drew into a canvas, by published path. Named by content,
  // so the same picture on two pages is one file.
  const generatedImages = new Map<string, ArrayBuffer>();

  const host = createRenderHost();
  // Built once: it resolves `.base` links and parses YAML for every note.
  const basesDeps = basesSourceDeps(app);
  try {
    const renderAll = async () => {
      for (const [index, file] of selected.entries()) {
        onProgress?.(index, selected.length, file.path);

        // Let the event loop turn over before the next note, so work queued
        // by the previous one can finish rather than being left behind it.
        if (index > 0 && config.interNoteDelayMs) {
          await new Promise((resolve) =>
            window.setTimeout(resolve, config.interNoteDelayMs),
          );
        }

        const url = urlFor(file.path);
        let headings: ReturnType<typeof assignHeadingIds> = [];
        let unresolvedTargets: string[] = [];
        let outgoing: Array<{ url: string; context: string }> = [];

        const title = titleFor(app, file);
        // Read before rendering rather than returned from it: `renderFile`
        // does its own `cachedRead`, so this is a cache hit, and the render
        // path stays about rendering.
        const source = noteSource(await app.vault.cachedRead(file));
        // Started here and handed to the render, which converts each Bases
        // view while it is in view and counts it; the transform adds the rest.
        const bases = emptyBasesStats();
        let privacy = emptyPrivacyReport();
        let assets = emptyAssetStats();
        const renderedNote = await renderFile(app, file, host, {
          bases,
          enlargeDesigns: true,
          // Tables read from Bases' data get every row; without the API the
          // grid is read instead, which holds only what fits in the window.
          prepareMarkdown: basesCaptureAvailable()
            ? async (markdown, sourcePath) =>
                (await rewriteBasesForCapture(markdown, sourcePath, basesDeps)).markdown
            : undefined,
          transform: (container) => {
            // First, before anything else reads the tree: the frontmatter is
            // not content, and nothing downstream should be deciding what to
            // do about it.
            stripFrontmatter(container);
            prepareCollapsibleCallouts(container);
            dropRedundantTitleHeading(container, title);
            // Before link rewriting: re-emitting moves cell nodes rather than
            // flattening them to text, so the `.internal-link` elements a
            // Bases cell contains are still there for the rewriter to find.
            reemitBases(container, bases);
            // After the Bases re-emitter, so its tables are wrapped and its
            // numeric columns found by the same pass as everyone else's.
            prepareCodeBlocks(container);
            prepareTables(container);
            prepareTaskStatuses(container);
            neutralizeMermaidColours(container);
            headings = assignHeadingIds(container);
            // Straight after the ids, which is what it points at. Anything
            // later renaming one -- `stabilizeIds` does, for a slug that
            // looks machine-made -- rewrites every attribute pointing at
            // it, this href included.
            addHeadingAnchors(container);
            // Before the links, which resolve the frame's "Open full page"
            // anchor like any other; the frame's own src is already relative.
            frameHtmlEmbeds(
              container,
              resolver,
              url,
              isFramable,
              (page) => asIsTitles.get(page),
            );
            const rewritten = rewriteLinks(container, resolver, url);
            unresolvedTargets = rewritten.unresolvedTargets;
            outgoing = rewritten.resolvedTargets;
            assets = collectAssets(
              app,
              container,
              file.path,
              url,
              { want: (asset) => wantedAssets.set(asset.path, asset) },
              config.maxAssetBytes ?? DEFAULT_MAX_ASSET_BYTES,
            );
            // After the assets, which would otherwise try to resolve the new
            // image through its embed wrapper -- the design file, say -- and
            // publish that instead.
            const canvases = captureCanvases(container, url, {
              want: (image) => generatedImages.set(image.path, image.content),
            });
            for (const reason of canvases.failed) {
              skipped.push({ path: file.path, reason: `a drawn picture could not be read: ${reason}` });
            }
            normalizeStaticPluginOutput(container);
            for (const item of assets.oversized) {
              oversizedAssets.set(item.path, item.reason);
            }
            // After rewriting, so downgraded links are visible as such.
            privacy = scanForLeaks(container, unpublished);
            // Last, so nothing downstream is holding a reference to an id
            // that is about to change.
            stabilizeIds(container);
            stripDebugAttributes(container);
            // Last of all, and only in a preview: the anchors are derived
            // from each block's final text, so nothing may rewrite the text
            // after this runs.
            if (config.reviewOverlay) stampBlockIds(container);
          },
        });

        if (renderedNote.error) {
          skipped.push({
            path: file.path,
            reason: renderedNote.error.split("\n")[0],
          });
          continue;
        }

        rendered.push({
          url,
          title,
          // The frames get their addresses only now, as text: in the live
          // document they would have loaded. See FRAME_SRC_ATTR.
          html: armFrames(renderedNote.html),
          headings,
          outgoing,
          nav: navNoteFor(app, file, url, title, config),
          tags: tagsFor(app, file),
          source,
          sourcePath: file.path,
        });

        pages.push({
          sourcePath: file.path,
          url,
          title,
          unresolvedTargets,
          guarded: countMatches(renderedNote.html, "mermaid-guard-title"),
          errored: countMatches(renderedNote.html, "dataview-error"),
          renderMs: renderedNote.renderMs,
          totalMs: renderedNote.totalMs,
          pending: renderedNote.settle.pendingAtEnd,
          incomplete:
            !renderedNote.settle.settled &&
            renderedNote.settle.pendingAtEnd > 0,
          incompleteReason:
            !renderedNote.settle.settled && renderedNote.settle.pendingAtEnd > 0
              ? (renderedNote.settle.pendingReason ??
                `${renderedNote.settle.pendingAtEnd} unfilled placeholders`)
              : null,
          bases,
          privacy,
          assets,
          settleReason: renderedNote.settle.reason,
        });

        // Control notes are identical and contain nothing asynchronous, so
        // their render time tracks the environment rather than the content.
        if (isControlNote(file.path)) {
          driftSamples.push({
            path: file.path,
            index,
            renderMs: renderedNote.renderMs,
            heapBytes: heapBytes(),
          });
        }
      }
    };

    if (config.suspendDataviewRefresh) {
      await withDataviewRefreshSuspended(app as never, renderAll);
    } else {
      await renderAll();
    }
  } finally {
    host.remove();
  }

  // Every note is rendered, so what links to what is finally knowable. The
  // shell is built once and the pages are assembled around it.
  const navNotes = rendered.map((page) => page.nav);
  // The tree is the whole published vault, notes and the vault's own pages
  // together. Everything below it is notes alone -- see `htmlNavNotes`.
  const navTree = buildNavTree([...navNotes, ...htmlNavNotes]);
  // The author's running order, not the path sort `selectNotes` returns.
  const pinned = sortPinned(navNotes.filter((note) => note.pinned));
  const recency = recencyBuckets(navNotes, config.now ?? new Date());
  const titles = new Map(rendered.map((page) => [page.url, page.title]));
  const today = config.now ?? new Date();

  const outgoing: OutgoingLinks[] = rendered.map((page) => ({
    url: page.url,
    title: page.title,
    links: page.outgoing,
  }));
  const backlinks = buildBacklinkIndex(outgoing);
  const outgoingByUrl = new Map(outgoing.map((page) => [page.url, page]));

  // The pages the build invents, named around what is published rather than
  // over it, and every tag's own page. The vault's own HTML counts as
  // published here: a `browse.html` in the vault keeps its name, and our
  // listing becomes `all-notes.html`.
  const paths: SitePaths = sitePaths(
    [...rendered.map((page) => page.url), ...htmlPlan.targets.map((target) => target.url)],
    htmlNavNotes.length > 0,
  );
  const counted = collectTags(
    rendered.map((page) => ({ url: page.url, tags: page.tags })),
  );
  const tagUrlByName = tagUrls(counted, paths);
  const tags: TagLink[] = counted.map((tag) => ({
    ...tag,
    url: tagUrlByName.get(tag.name) ?? paths.tags,
  }));

  /** Every published page, as the homepage, the browse page and a tag page see it. */
  const landingNotes: LandingNote[] = rendered.map((page) => ({
    url: page.url,
    title: page.title,
    folder: page.nav.folder,
    updated: page.nav.updated,
    pinned: page.nav.pinned,
    pinOrder: page.nav.pinOrder,
    tags: page.tags,
    excerpt: noteExcerpt(page.html),
    incoming: backlinks.get(page.url)?.length ?? 0,
  }));

  const landing = (url: string): LandingInput => ({
    siteName: config.siteName,
    notes: landingNotes,
    tags,
    recency,
    paths,
    today,
    root: pathToRoot(url),
    prototypeCount: htmlNavNotes.length,
  });

  /**
   * The shell for a page the build wrote rather than rendered.
   *
   * No backlinks, no related notes, no graph: those are claims about a note,
   * and these pages are not notes. The vault panel, the search and the tags
   * are the same everywhere, which is the point of them.
   */
  /**
   * A page's metadata, with the parts that are the *site's* filled in.
   *
   * `siteName` was already repeated at all five `buildPage` calls and got
   * away with it, because leaving it out is a type error. `startTheme` is
   * optional, so leaving it out is silent -- and the symptom would be one
   * page of a site opening in a different mode from the other four, which
   * is the kind of thing that ships. One place to add the next site-wide
   * field, rather than five that have to agree.
   */
  const pageMeta = (
    title: string,
    url: string,
    rest: Omit<PageMeta, "title" | "url" | "siteName" | "startTheme"> = {},
  ): PageMeta => ({
    title,
    url,
    siteName: config.siteName,
    startTheme: config.startTheme,
    ...rest,
  });

  const sitePageShell = (
    crumbs?: Array<{ label: string; url?: string }>,
  ): NonNullable<Parameters<typeof buildPage>[0]["shell"]> => ({
    nav: navTree,
    pinned,
    recency,
    tags,
    paths,
    crumbs,
    backlinks: [],
    related: [],
    graph: {
      nodes: [],
      edges: [],
      centre: { title: config.siteName, x: 0, y: 0 },
      width: 0,
      height: 0,
    },
    stats: { words: 0, readingMinutes: 1, sections: 0 },
    today,
    noteCount: navNotes.length,
    sourceUrl: config.sourceUrl,
    sites: config.sites,
  });

  if (home.unresolved) {
    skipped.push({
      path: home.unresolved,
      reason: home.path
        ? `set as the homepage, but no published note matches it; using ${home.path} instead`
        : "set as the homepage, but no published note matches it",
    });
  }

  for (const page of rendered) {
    const mentions: Mention[] = backlinks.get(page.url) ?? [];
    const related = relatedNotes(
      page.url,
      outgoingByUrl.get(page.url),
      mentions,
      titles,
    );
    const words = countWords(page.html);

    files.push({
      path: page.url,
      content: buildPage({
        meta: pageMeta(page.title, page.url, {
          properties: noteHeader(page, mentions.length, tagUrlByName),
        }),
        // The homepage note is somebody's README, so it says nothing about
        // where the rest of the vault is. Below 56rem the panel is gone too,
        // which would leave a short README with no way onward at all.
        content:
          page.url === "index.html"
            ? `${page.html}\n${exploreContent(landing(page.url))}`
            : page.html,
        headings: page.headings,
        source: page.source,
        // Only in a preview, and only here: the generated pages below have no
        // note behind them, so a comment on one could not be filed against
        // anything.
        overlay: config.reviewOverlay
          ? {
              sourcePath: overlayKey(
                config.reviewOverlay,
                page.url,
                page.sourcePath,
              ),
              reviewer: config.reviewOverlay.reviewer,
              tracker: config.reviewOverlay.tracker,
              comments: config.reviewOverlay.comments !== false,
              published: config.reviewOverlay.published,
              contact: config.reviewOverlay.contact,
              autoReopen: config.reviewOverlay.autoReopen,
              shared: config.reviewOverlay.shared,
            }
          : undefined,
        shell: {
          nav: navTree,
          pinned,
          recency,
          tags,
          paths,
          backlinks: mentions,
          related,
          graph: buildLocalGraph({
            url: page.url,
            title: page.title,
            out: page.outgoing.map((link) => link.url),
            in: mentions.map((mention) => mention.url),
            titles,
          }),
          stats: {
            words,
            readingMinutes: Math.max(1, Math.round(words / 220)),
            sections: page.headings.filter((heading) => heading.level === 2)
              .length,
          },
          today,
          noteCount: navNotes.length,
          sourceUrl: config.sourceUrl,
          sites: config.sites,
        },
      }),
    });
  }

  // Attachments `collectAssets` refused, reported once however many pages
  // referenced them.
  for (const [path, reason] of oversizedAssets) skipped.push({ path, reason });

  // Media the pages referenced, read once each and carried as binary.
  let assetBytes = 0;
  for (const [path, content] of generatedImages) {
    assetBytes += content.byteLength;
    files.push({ path, content });
  }
  for (const [path, file] of wantedAssets) {
    try {
      const data = await app.vault.readBinary(file);
      assetBytes += data.byteLength;
      files.push({ path: assetUrl(path), content: data });
    } catch (error) {
      skipped.push({
        path,
        reason: `could not read media: ${error instanceof Error ? error.message : error}`,
      });
    }
  }

  /**
   * The vault's own HTML files, published as they are.
   *
   * Read as text and pushed unchanged. Nothing here parses the markup,
   * rewrites a reference or links a stylesheet of ours into it -- the whole
   * contract of this path is that the file a reader gets is the file the
   * author wrote. What it does do is work out which files travel with it,
   * and refuse the handful of references that cannot honestly be carried.
   */
  const htmlStats = emptyHtmlFileStats();
  // Counted as they are read rather than taken from the plan, so the report
  // says what was published rather than what was intended.
  let wholeCarried = 0;
  let wholeBytes = 0;
  const wantedCompanions = new Map<string, CompanionRef>();
  // Reported once per file rather than once per page that referenced it: one
  // shared stylesheet outside the scope would otherwise fill the report.
  const refusedCompanions = new Set<string>();

  // Which HTML files are going out, so a link from one to another is
  // recognised as the working link it is rather than reported as broken --
  // and, for one that is not going out, why, so the report says what the
  // link will actually open.
  const publishedHtml = new Set(
    htmlPlan.targets.map((target) => target.sourcePath),
  );
  const refusedPages = new Map(
    htmlPlan.collisions.map((collision) => [collision.path, collision.reason]),
  );

  /**
   * What the companion rules have to ask about the vault, built once.
   *
   * Page-independent -- every answer is about the vault and the
   * configuration rather than about one page -- and it has to be, now that
   * a stylesheet's own references go through the same rules after the page
   * loop has finished with it.
   */
  const companionContext: CompanionContext = {
    folder: config.folder,
    statFile: (path) => {
      const referenced = app.vault.getAbstractFileByPath(path);
      // `?? 0` publishes when the size is unknown rather than refusing on
      // a guess, exactly as `collectAssets` does for an attachment.
      return referenced instanceof TFile ? (referenced.stat?.size ?? 0) : null;
    },
    isPublishedPage: (path) => publishedHtml.has(path),
    pageRefused: (path) => refusedPages.get(path) ?? null,
    publishedNoteUrl: (path) => (published.has(path) ? urlFor(path) : null),
    maxBytes: config.maxAssetBytes ?? DEFAULT_MAX_ASSET_BYTES,
    tooBigReason: assetSkipReason,
    // A companion of a page in a folder with a destination moves with the
    // page. Without this the page arrives at its new address still asking
    // for its script at the old one.
    urlForFile: (path) => {
      const entry = entryFor(path, wholeEntries);
      return entry && entry.at !== null
        ? wholeFolderUrl(path, entry, config.folder)
        : urlForVaultFile(path, config.folder);
    },
  };

  for (const target of htmlPlan.targets) {
    // Read and reported much earlier, because the file tree needed the
    // titles: a page missing from `htmlContent` is one whose read failed and
    // is already in `skipped`.
    const html = htmlContent.get(target.sourcePath);
    if (html === undefined) continue;

    const content = asIsPageContent(html, target, config);

    // The scans below read `html`, never `content`: what the report says
    // about a page is about the author's file, not about anything of ours
    // that the build added to it.
    files.push({ path: target.url, content });
    htmlStats.published++;
    htmlStats.publishedPages.push(`${target.sourcePath} -> ${target.url}`);
    htmlStats.sources.push({ url: target.url, sourcePath: target.sourcePath });

    // An `app://` URL carries the vault's absolute path, so the author's
    // home directory. The note pipeline strips those; this one may not touch
    // the file, so the only honest thing left is to say so.
    if (hasLocalResourceUrl(html)) htmlStats.localResourceUrls.push(target.url);

    // One attribute that moves every reference on the page, so it is read
    // once for the page rather than found among the references.
    const hazard = baseHrefHazard(baseHref(html));
    if (hazard) htmlStats.baseHrefs.push(`${target.url}: ${hazard}`);

    // A framework's unbuilt `index.html`, which publishes perfectly and
    // cannot run. What is wrong with it is what it does not contain, so
    // nothing else in this report can see it.
    const shellRoot = appShellWithoutCode(html);
    if (shellRoot) htmlStats.appShells.push(`${target.url}: ${shellRoot}`);

    const companions = planCompanions(target, html, companionContext);

    htmlStats.unresolved.push(...companions.broken);
    for (const refusal of companions.refused) {
      // One shared stylesheet outside the scope would otherwise be reported
      // once per page that referenced it.
      if (refusedCompanions.has(refusal.path)) continue;
      refusedCompanions.add(refusal.path);
      skipped.push(refusal);
    }
    for (const companion of companions.carry) {
      wantedCompanions.set(companion.sourcePath, companion);
    }
  }

  /*
   * And what the carried stylesheets themselves ask for: fonts, background
   * images, and whatever they `@import`. Those references live inside the
   * CSS, where the scan over a page's markup never reached them -- so a
   * built application's stylesheet used to travel and apply while its
   * webfont silently did not.
   *
   * Run after every page is planned, so a sheet shared by forty pages is
   * read once rather than forty times.
   */
  const nested = await planStylesheetTree(
    [...wantedCompanions.values()],
    companionContext,
    async (path) => {
      const file = app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) return null;
      try {
        return await app.vault.read(file);
      } catch {
        return null;
      }
    },
  );
  htmlStats.unresolved.push(...nested.broken);
  for (const refusal of nested.refused) {
    if (refusedCompanions.has(refusal.path)) continue;
    refusedCompanions.add(refusal.path);
    skipped.push(refusal);
  }
  for (const companion of nested.carry) {
    wantedCompanions.set(companion.sourcePath, companion);
  }

  // Deduplicated across every page, like media: one stylesheet shared by
  // forty pages is carried once.
  for (const [path, companion] of wantedCompanions) {
    const referenced = app.vault.getAbstractFileByPath(path);
    if (!(referenced instanceof TFile)) continue;
    try {
      const data = await app.vault.readBinary(referenced);
      htmlStats.companions++;
      htmlStats.companionBytes += data.byteLength;
      files.push({ path: companion.url, content: data });
      // A copy byte for byte, so the edit notch can write to the vault file
      // and the preview copy alike.
      if (/\.css$/i.test(path)) htmlStats.stylesheets.push({ url: companion.url, sourcePath: path });
      // Scripts too, read-only: the Code section looks in them for what a
      // page's script made.
      if (/\.m?js$/i.test(path)) htmlStats.scripts.push({ url: companion.url, sourcePath: path });
    } catch (error) {
      skipped.push({
        path,
        reason: `could not read referenced file: ${error instanceof Error ? error.message : error}`,
      });
    }
  }

  /*
   * And the folders published whole.
   *
   * After the companions, so a file that is both -- the stylesheet a page
   * links to, sitting in the folder -- is carried once, by whichever got
   * there first. They are the same bytes at the same URL either way; what
   * would be wrong is counting it twice and reporting a site larger than
   * the one that went out.
   */
  for (const file of wholePlan.carry) {
    if (wantedCompanions.has(file.sourcePath)) continue;
    const found = app.vault.getAbstractFileByPath(file.sourcePath);
    if (!(found instanceof TFile)) continue;
    try {
      const data = await app.vault.readBinary(found);
      wholeBytes += data.byteLength;
      wholeCarried++;
      files.push({ path: file.url, content: data });
    } catch (error) {
      skipped.push({
        path: file.sourcePath,
        reason: `could not read file in a folder published whole: ${
          error instanceof Error ? error.message : error
        }`,
      });
    }
  }

  /*
   * And what the pages did not take with them.
   *
   * A page's companions are whatever its markup names, so a file its script
   * reaches by a path it builds at runtime was never found -- and a file
   * never found is never reported as broken either. The page published, the
   * picture did not, and nothing said so. Listed here so the report can.
   *
   * After every route that carries a file has run, so "published" means
   * published. A file a folder published whole left behind, or a companion
   * that was refused, is already in `skipped` with its reason; it is not
   * unreferenced and is not listed twice.
   */
  if (htmlPlan.targets.length) {
    const leftOutFolders = parseExcludeFolders(config.excludeFolders);
    const outputs = config.outputFolders ?? DEFAULT_OUTPUT_FOLDERS;
    const carriedWhole = new Set(wholePlan.carry.map((file) => file.sourcePath));
    // Meant by a root path, which is reported already with its own fix.
    const namedFromRoot = new Set(
      htmlPlan.targets.flatMap((target) =>
        rootReferenceTargets(target.sourcePath, htmlContent.get(target.sourcePath) ?? ""),
      ),
    );
    htmlStats.unreferenced = findUnreferencedFiles(
      htmlPlan.targets.map((target) => target.sourcePath),
      app.vault.getFiles().map((file) => file.path),
      {
        folder: config.folder,
        published: (path) =>
          wantedCompanions.has(path) ||
          carriedWhole.has(path) ||
          publishedHtml.has(path) ||
          refusedCompanions.has(path) ||
          namedFromRoot.has(path),
        leftOut: (path) =>
          isExcluded(path, leftOutFolders) ||
          isBuildOutput(path, outputs, config.folder) ||
          isHiddenPath(path, config.folder) ||
          isDependencyPath(path, config.folder) ||
          entryFor(path, wholeEntries) !== null ||
          ownerOf(path, elsewhere) !== null,
      },
    );
  }

  // Harvested first, site.css second: ours must win where both have an
  // opinion, since the harvest is for layout we cannot re-author, not for
  // Obsidian's typography or colours.
  const harvested = await materializeMathJaxFonts(harvestCss());
  files.push(...harvested.assets);
  files.push({
    path: "assets/obsidian.css",
    content: harvestToStylesheet(harvested.rules),
  });
  // The author's own rules go last of all, which is the whole of how they
  // win: the theme's tokens are declared above them, inside a cascade layer.
  const authored = await readCustomCss(
    app.vault.adapter,
    config.customCssPath,
    config.outputFolders ?? DEFAULT_OUTPUT_FOLDERS,
    isBuildOutput,
  );
  let customCss: BuildResult["customCss"] = null;
  let siteStylesheet = siteCss(config.theme);
  if (authored.css !== null && authored.path) {
    siteStylesheet = withCustomCss(siteStylesheet, authored.css);
    customCss = { path: authored.path, bytes: authored.css.length };
  }
  if (authored.problem && authored.path) {
    skipped.push({ path: authored.path, reason: authored.problem });
  }
  files.push({ path: "assets/site.css", content: siteStylesheet });

  // One copy for the site, linked by every page, rather than a copy inside
  // each one. See `SITE_SCRIPT_PATH`.
  files.push({ path: SITE_SCRIPT_PATH, content: CLIENT_SCRIPT });

  // Wherever the overlay is on. A published build links it too now, when
  // the vault's owner asked for that; without the flag no page references
  // it and the file would be served to nobody.
  if (config.reviewOverlay) {
    files.push({ path: OVERLAY_SCRIPT_PATH, content: overlayBundle() });
  }

  /**
   * The homepage, when nothing else is standing in for it.
   *
   * A note that is -- the vault's README, or whatever the user chose -- was
   * published at `index.html` by the loop above. So was a vault's own
   * `index.html` file, and that counts for the same reason: somebody who
   * writes a front page by hand and calls it `index.html` has said what they
   * want the front page to be about as plainly as it can be said. Writing
   * the generated overview over the top of it would be the silent overwrite
   * this logic exists to prevent, one path along.
   */
  const htmlClaimsHome = htmlPlan.targets.some(
    (target) => target.url.toLowerCase() === "index.html",
  );
  if (!home.path && !htmlClaimsHome) {
    files.push({
      path: "index.html",
      content: buildPage({
        meta: pageMeta(config.siteName, "index.html"),
        content: overviewContent(landing("index.html")),
        headings: [],
        shell: sitePageShell(),
      }),
    });
  }

  files.push({
    path: paths.browse,
    content: buildPage({
      meta: pageMeta("Browse", paths.browse),
      content: browseContent(landing(paths.browse), folderSlug),
      headings: [],
      shell: sitePageShell(),
    }),
  });

  /*
   * Every page published as-is, in one place. Only on a site that has any;
   * `paths.prototypes` is unset otherwise, and so is every link to it.
   * Dated by the file's own modification time, since an HTML file has no
   * frontmatter to say otherwise.
   */
  if (paths.prototypes) {
    const cards: PrototypeCard[] = htmlNavNotes.map((page) => {
      const target = htmlPlan.targets.find((t) => t.url === page.url);
      const file = target ? app.vault.getAbstractFileByPath(target.sourcePath) : null;
      const mtime = file instanceof TFile ? file.stat?.mtime : undefined;
      return {
        url: page.url,
        title: page.title,
        folder: page.folder,
        updated: mtime ? new Date(mtime).toISOString().slice(0, 10) : null,
      };
    });
    files.push({
      path: paths.prototypes,
      content: buildPage({
        meta: pageMeta("Prototypes", paths.prototypes),
        content: prototypesContent(cards, pathToRoot(paths.prototypes)),
        headings: [],
        shell: sitePageShell([{ label: "Prototypes" }]),
      }),
    });
  }

  files.push({
    path: paths.tags,
    content: buildPage({
      meta: pageMeta("Tags", paths.tags),
      content: tagsIndexContent(landing(paths.tags)),
      headings: [],
      shell: sitePageShell(),
    }),
  });

  // A tag is a page: it has a title, a count, the notes carrying it, a URL
  // worth sending someone, and a way back. An anchor in a list of hundreds
  // had none of that.
  for (const tag of tags) {
    files.push({
      path: tag.url,
      content: buildPage({
        meta: pageMeta(`#${tag.name}`, tag.url),
        content: tagPageContent(tag, landing(tag.url)),
        headings: [],
        shell: sitePageShell([
          { label: "Tags", url: paths.tags },
          { label: `#${tag.name}` },
        ]),
      }),
    });
  }
  /*
   * What each page is now, so a returning reader can be told what changed.
   *
   * A fingerprint of the page's *content* -- the note's body, or a page
   * published as-is byte for byte -- and not of the file, because every
   * file carries the navigation, so publishing one new note changed every
   * page on the site and "changed since your last visit" would mark them
   * all. The comparison is made in the reader's browser against what it
   * saw last time (see "what changed" in clientScript.ts); nothing about a
   * reader is sent anywhere, and nothing here knows about the last publish.
   */
  const changes: Record<string, string> = {};
  for (const page of rendered) changes[page.url] = hashContent(page.html);
  for (const target of htmlPlan.targets) {
    // An unlisted page is not named anywhere a visitor could read a list,
    // and this file is one.
    if (unlistedPages.has(target.url)) continue;
    const html = htmlContent.get(target.sourcePath);
    if (html !== undefined) changes[target.url] = hashContent(html);
  }
  files.push({ path: CHANGES_PATH, content: JSON.stringify({ v: 1, pages: changes }) });

  // Pages would otherwise run the committed HTML through Jekyll, which
  // ignores files and folders whose names begin with an underscore -- and
  // Obsidian attachment folders are commonly named `_attachments`.
  files.push({ path: ".nojekyll", content: "" });

  // Pages takes the custom domain from this file. Writing a full tree every
  // time means omitting it would remove a domain the user had already set,
  // so it goes in whenever one is configured.
  const domain = config.customDomain?.trim();
  if (domain) files.push({ path: "CNAME", content: `${domain}\n` });

  /**
   * The two standing assertions, over our own pages only.
   *
   * A file published as-is is not ours to assert about. Its markup was
   * written by hand, so an empty `.internal-embed` in it means nothing, and
   * counting one would fail a build over a page this plugin deliberately
   * does not touch.
   */
  const publishedAsIs = new Set(htmlPlan.targets.map((target) => target.url));
  const ourPages = files.filter(
    (f) => f.path.endsWith(".html") && !publishedAsIs.has(f.path),
  );
  const nestingByPage = ourPages.map((f) => ({
    path: f.path,
    count: countInvalidNesting(f.content as string),
  }));
  const loadingByPage = ourPages.map((f) => ({
    path: f.path,
    count: countLoadingPlaceholders(f.content as string),
  }));
  const invalidNesting = nestingByPage.reduce((sum, p) => sum + p.count, 0);
  const loadingPlaceholders = loadingByPage.reduce((sum, p) => sum + p.count, 0);

  return {
    files,
    pages,
    skipped,
    totalMs: performance.now() - started,
    invalidNesting,
    loadingPlaceholders,
    incompletePages: pages.filter((p) => p.incomplete).length,
    culprits: {
      invalidNesting: nestingByPage
        .filter((p) => p.count > 0)
        .map((p) => `${p.path} (${p.count})`),
      loadingPlaceholders: loadingByPage
        .filter((p) => p.count > 0)
        .map((p) => `${p.path} (${p.count})`),
      incomplete: pages
        .filter((p) => p.incomplete)
        .map((p) => `${p.sourcePath}: ${p.incompleteReason ?? "unknown"}`),
    },
    basesTruncated: pages.flatMap((p) =>
      p.bases.truncated.map((t) => `${p.sourcePath} ${t}`),
    ),
    basesUnhandled: pages.flatMap((p) =>
      p.bases.unhandled.map((u) => `${p.sourcePath} ${u}`),
    ),
    privacyLeaks: pages.flatMap((p) =>
      p.privacy.leaks.map((leak) => ({ ...leak, page: p.url })),
    ),
    customCss,
    assetsPublished: wantedAssets.size + generatedImages.size,
    assetBytes,
    assetsUnresolved: Array.from(
      new Set(pages.flatMap((p) => p.assets.unresolved)),
    ),
    htmlFiles: htmlStats,
    htmlFilesNotEnabled: countHtmlFilesAvailable(app, config),
    elsewhere: elsewhere.map((row) => ({
      folder: row.folder,
      at: row.at,
      leftOut: vaultFiles.filter((file) => ownerOf(file.path, [row])).length,
    })),
    htmlFilesBlockedByFlag: countHtmlFilesBlockedByFlag(app, config),
    excluded: excludedTally(app, config),
    dependencies: dependencyTally(app, config),
    wholeFolders: wholePlan.tallies,
    wholeFolderFiles: wholeCarried,
    wholeFolderBytes: wholeBytes,
    drift: driftSamples.length ? summarizeDrift(driftSamples) : null,
    selectedCount: selected.length,
  };
}

/**
 * What the author's excluded folders cost this build, per entry.
 *
 * Counted against what the build *would* have taken with the setting empty,
 * rather than against the vault: a folder outside the scope excludes nothing,
 * and reporting it as having done work would send somebody looking for pages
 * that were never going to be published.
 *
 * Both selectors, because both publish: a folder kept out of the site has to
 * be kept out of it whether it holds notes or the vault's own HTML.
 */
/** Installed dependencies inside the scope, as the report says them. */
export interface DependencyTally {
  /** The dependency folders found, as vault paths, in path order. */
  folders: string[];
  /** How many files are inside them, of any kind. */
  files: number;
}

/**
 * What installed dependencies inside the scope came to, so the report can
 * say the build skipped them.
 *
 * Silence would be the wrong answer twice over. Somebody whose prototype's
 * README is not on the site needs to know it was a rule rather than a
 * failure -- and somebody whose build used to take twenty minutes needs to
 * know what changed, which is the same sentence read the other way.
 *
 * Counted over every file rather than only the ones a selector would have
 * taken, because the number that means something here is how much of the
 * vault is somebody else's code.
 */
export function dependencyTally(app: App, config: SiteConfig): DependencyTally {
  const folders: string[] = [];
  const seen = new Set<string>();
  let files = 0;

  for (const file of app.vault.getFiles()) {
    if (config.folder && !file.path.startsWith(`${config.folder}/`)) continue;
    if (!isDependencyPath(file.path, config.folder)) continue;
    files++;
    const root = dependencyRoot(file.path);
    if (root && !seen.has(root)) {
      seen.add(root);
      folders.push(root);
    }
  }

  folders.sort();
  return { folders, files };
}

export function excludedTally(app: App, config: SiteConfig): ExcludeTally[] {
  const entries = parseExcludeFolders(config.excludeFolders);
  if (!entries.length) return [];

  const everything = { ...config, excludeFolders: [] };
  const paths = [
    ...selectNotes(app, everything),
    ...selectHtmlFiles(app, everything),
  ].map((file) => file.path);

  /*
   * And what a folder published whole would have taken, since the exclude
   * list beats that setting too. Counted here or this report would say an
   * entry kept nothing out while it was quietly keeping a private subfolder
   * out of a published build folder.
   */
  const wholeEntries = parseWholeFolders(config.publishWholeFolders);
  if (wholeEntries.length) {
    const plan = planWholeFolders(
      app.vault
        .getFiles()
        .map((file) => ({ path: file.path, size: file.stat?.size ?? 0 })),
      {
        entries: wholeEntries,
        folder: config.folder,
        excluded: [],
        outputFolders: config.outputFolders ?? DEFAULT_OUTPUT_FOLDERS,
        maxBytes: config.maxAssetBytes ?? DEFAULT_MAX_ASSET_BYTES,
        tooBigReason: () => null,
        claimedBy: () => null,
      },
    );
    for (const file of plan.carry) paths.push(file.sourcePath);
    for (const page of plan.pages) paths.push(page);
  }

  return excludeTallies(paths, entries);
}

export function selectNotes(app: App, config: SiteConfig): TFile[] {
  const excluded = config.outputFolders ?? DEFAULT_OUTPUT_FOLDERS;
  const leftOut = parseExcludeFolders(config.excludeFolders);

  return app.vault
    .getMarkdownFiles()
    .filter((file) => {
      if (config.folder && !file.path.startsWith(`${config.folder}/`))
        return false;
      // The author's own list, which beats the scope where they disagree:
      // both are things somebody typed, and the more specific of the two is
      // the one that says "not this".
      if (isExcluded(file.path, leftOut)) return false;
      // An added folder inside this one is a site of its own, which renders
      // these notes; this one links to them there.
      if (ownerOf(file.path, config.publishedElsewhere ?? [])) return false;
      // The build's own folders are output, not input. A vault published
      // whole otherwise publishes `_vault-publisher/build-report.md` as a
      // page of the site that build just made, along with the publish log
      // and every imported review -- none of which anyone chose to publish.
      // A scope aimed inside one of those folders is exempt, which is the
      // one case where somebody asked for it by name.
      if (isBuildOutput(file.path, excluded, config.folder)) return false;
      // Obsidian hides a dot-folder and indexes it anyway, so a note in
      // `.archive` or `.trash` was invisible in the app and published by a
      // vault published whole. HTML selection has always skipped these;
      // notes never did, which was an asymmetry rather than a decision.
      if (isHiddenPath(file.path, config.folder)) return false;
      // Every package ships a README, so a vault with a prototype in it has
      // hundreds of Markdown files nobody wrote and nobody wants rendered.
      // `node_modules` has no leading dot, so the rule above cannot see it.
      // See `isDependencyPath`.
      if (isDependencyPath(file.path, config.folder)) return false;
      if (!config.requireFrontmatterFlag) return true;
      const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter;
      return frontmatter?.[config.requireFrontmatterFlag] === true;
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}

/** Frontmatter title wins over the filename, matching Obsidian's own habit. */
function titleFor(app: App, file: TFile): string {
  const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter;
  // Obsidian types frontmatter as `any`, so this is the boundary where that
  // stops: `unknown` forces the check below to be the thing that decides.
  const title: unknown = frontmatter?.title;
  return typeof title === "string" && title.trim()
    ? title.trim()
    : file.basename;
}

/**
 * A note as navigation sees it.
 *
 * `updated` prefers a frontmatter date over the file's own mtime, and the
 * reason is that mtime is not a record of editing: sync, a plugin rewriting
 * frontmatter, or a vault copied to a new machine all touch it. A date the
 * author wrote is a claim about the note; an mtime is a claim about the
 * filesystem.
 */
/**
 * A published note, as navigation sees it, read off its frontmatter.
 *
 * Exported for its tests: this is where the "start here" key is turned into
 * a place in the list and a place in the running order, and that rule is
 * worth holding somewhere a change has to walk past.
 */
export function navNoteFor(
  app: App,
  file: TFile,
  url: string,
  title: string,
  config: SiteConfig,
): NavNote {
  const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter;
  const slash = url.lastIndexOf("/");

  return {
    url,
    title,
    folder: slash === -1 ? "" : url.slice(0, slash),
    updated: stampFor(frontmatter?.[config.updatedProperty ?? "updated"], file),
    // Both halves of the key -- whether it is pinned and where it goes --
    // come back from one place. See `readPin`.
    ...readPin(frontmatter?.[config.pinnedProperty ?? "pinned"]),
  };
}

/** `YYYY-MM-DDTHH:MM`, which is the resolution batch detection needs. */
function stampFor(value: unknown, file: TFile): string | null {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) {
    return value.length >= 16
      ? value.slice(0, 16)
      : `${value.slice(0, 10)}T12:00`;
  }
  const mtime = file.stat?.mtime;
  if (!mtime) return null;
  return new Date(mtime).toISOString().slice(0, 16);
}

function tagsFor(app: App, file: TFile): string[] {
  const cache = app.metadataCache.getFileCache(file);
  const inline = (cache?.tags ?? []).map((tag) => tag.tag.replace(/^#/, ""));
  const front: unknown = cache?.frontmatter?.tags;
  const declared = Array.isArray(front)
    ? front.map(String)
    : typeof front === "string"
      ? front.split(/[,\s]+/).filter(Boolean)
      : [];
  return Array.from(
    new Set([...inline, ...declared].map((tag) => tag.replace(/^#/, ""))),
  ).filter(Boolean);
}

/** Words in the rendered note, for the rail's one line of fact. */
export function countWords(html: string): number {
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ");
  return text.split(/\s+/).filter(Boolean).length;
}

function countMatches(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

/**
 * The few facts a note carries about itself.
 *
 * Only what the build was asked for: the date key the user named, the links
 * it actually resolved, and the tags already in the vault. Everything else in
 * the frontmatter was removed before this ran, which is the half that
 * matters -- see `stripFrontmatter`.
 */
function noteHeader(
  page: { nav: NavNote; tags: string[]; outgoing: Array<{ url: string }> },
  incoming: number,
  tagUrlByName: Map<string, string>,
): Array<{
  label: string;
  value: string;
  tags?: Array<{ name: string; url: string }>;
}> {
  const header: Array<{
    label: string;
    value: string;
    tags?: Array<{ name: string; url: string }>;
  }> = [];

  if (page.nav.updated) {
    const day = formatDay(page.nav.updated);
    if (day) header.push({ label: "Updated", value: day });
  }

  const outgoing = new Set(page.outgoing.map((link) => link.url)).size;
  if (incoming || outgoing) {
    header.push({
      label: "Links",
      value: `${incoming} in \u00b7 ${outgoing} out`,
    });
  }

  // A tag with no page is one no published note carries, which cannot happen
  // -- the counts are built from these same notes. Dropped rather than linked
  // nowhere, because "cannot happen" is not a reason to emit a broken link.
  const tags = page.tags
    .map((name) => ({ name, url: tagUrlByName.get(name) }))
    .filter((tag): tag is { name: string; url: string } => Boolean(tag.url));
  if (tags.length) header.push({ label: "", value: "", tags });

  return header;
}
